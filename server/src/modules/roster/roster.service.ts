import { AttendanceState, PunchMemberState, StudioRole } from '../../common/business-enums.js';
/**
 * 工作室成员花名册服务（等价迁移原 Go internal/roster/roster.go）：
 * - 登录活跃自动 Upsert；
 * - 若配置了 LecSSO M2M 凭证，启动时及每 10 分钟定时同步全量 lec-studio 组织成员。
 */
import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, JsonContains, Repository } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { isCaptainRole, isTestAccountIdentity, rolesForPermission } from '../auth/auth.service.js';
import { PRESERVE_ROSTER_ROLES, type AuthUser, type OrbitPermission } from '../auth/auth.types.js';
import { PunchAttendanceSessionEntity } from '../punch/entities/punch-attendance.entities.js';
import { PunchUserEntity } from '../punch/entities/punch-core.entities.js';
import {
  OrbitMemberEntity,
  type OrbitMemberSocialSnapshot,
} from './entities/orbit-member.entity.js';

export interface MemberDTO {
  userId: string;
  username: string;
  displayName: string;
  avatar: string;
  isCaptain: boolean;
  enrollYear: number | null;
  roles: string[];
  social: {
    github: OrbitMemberSocialSnapshot['github'];
    feishu: OrbitMemberSocialSnapshot['feishu'];
  };
}

interface LogtoOrgUser {
  id?: string;
  username?: string;
  name?: string;
  avatar?: string;
  isSuspended?: boolean;
  customData?: Record<string, unknown>;
  identities?: Record<string, { userId?: string; details?: Record<string, unknown> }>;
  organizationRoles?: Array<{ name?: string }>;
}

/** 从 Logto customData 提取脱敏入学年份（仅保留 4 位整数年份，不落库也不下发学号原值）。 */
function extractEnrollYear(customData?: Record<string, unknown>): number | null {
  if (!customData || typeof customData !== 'object') return null;
  const direct = customData.enrollYear ?? customData.enroll_year;
  if (typeof direct === 'number' && direct >= 2015 && direct <= 2099) {
    return Math.floor(direct);
  }
  const rawStudentNo = String(
    customData.studentNumber ?? customData.student_number ?? customData.studentId ?? '',
  ).trim();
  const match = rawStudentNo.match(/^(20\d{2})/);
  if (!match) return null;
  const year = Number(match[1]);
  return year >= 2015 && year <= 2099 ? year : null;
}

/** 从 Logto identities 提炼脱敏公开社交名片（GitHub 与飞书，不包含邮箱/手机号）。 */
function extractPublicSocial(
  identities?: Record<string, { userId?: string; details?: Record<string, unknown> }>,
): OrbitMemberSocialSnapshot {
  if (!identities || typeof identities !== 'object') {
    return { github: null, feishu: null };
  }
  const ghDetails = identities.github?.details;
  const ghRaw =
    ghDetails?.rawData && typeof ghDetails.rawData === 'object'
      ? (ghDetails.rawData as Record<string, unknown>)
      : null;
  const ghUserInfo =
    ghRaw?.userInfo && typeof ghRaw.userInfo === 'object'
      ? (ghRaw.userInfo as Record<string, unknown>)
      : ghRaw;
  const ghLogin =
    typeof ghUserInfo?.login === 'string' && ghUserInfo.login.trim()
      ? ghUserInfo.login.trim()
      : null;
  const ghName =
    (typeof ghDetails?.name === 'string' && ghDetails.name.trim()) ||
    (typeof ghUserInfo?.name === 'string' && ghUserInfo.name.trim()) ||
    null;
  const ghAvatar =
    (typeof ghDetails?.avatar === 'string' && ghDetails.avatar.trim()) ||
    (typeof ghUserInfo?.avatar_url === 'string' && ghUserInfo.avatar_url.trim()) ||
    null;
  const ghProfileUrl =
    (typeof ghUserInfo?.html_url === 'string' && ghUserInfo.html_url.trim()) ||
    (ghLogin ? `https://github.com/${encodeURIComponent(ghLogin)}` : null);

  const github = identities.github
    ? { username: ghLogin, name: ghName, avatar: ghAvatar, profileUrl: ghProfileUrl }
    : null;

  const fsDetails = identities.feishu?.details;
  const fsRaw =
    fsDetails?.rawData && typeof fsDetails.rawData === 'object'
      ? (fsDetails.rawData as Record<string, unknown>)
      : null;
  const resolveFeishu = () => {
    if (identities.feishu) {
      return {
        name:
          (typeof fsDetails?.name === 'string' && fsDetails.name.trim()) ||
          (typeof fsRaw?.name === 'string' && fsRaw.name.trim()) ||
          null,
        enName:
          typeof fsRaw?.en_name === 'string' && fsRaw.en_name.trim()
            ? fsRaw.en_name.trim()
            : null,
        avatar:
          (typeof fsDetails?.avatar === 'string' && fsDetails.avatar.trim()) ||
          (typeof fsRaw?.avatar_url === 'string' && fsRaw.avatar_url.trim()) ||
          (typeof fsRaw?.picture === 'string' && fsRaw.picture.trim()) ||
          null,
        linked: true,
      };
    }
    return null;
  };
  const feishu = resolveFeishu();

  return { github, feishu };
}

@Injectable()
export class RosterService implements OnModuleInit {
  private readonly logger = new Logger(RosterService.name);
  private m2mToken = '';
  private m2mExpiresAt = 0;

  constructor(
    @InjectRepository(OrbitMemberEntity)
    private readonly memberRepo: Repository<OrbitMemberEntity>,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @Optional()
    @InjectRepository(PunchUserEntity)
    private readonly punchUserRepo?: Repository<PunchUserEntity>,
    @Optional()
    @InjectRepository(PunchAttendanceSessionEntity)
    private readonly punchSessionRepo?: Repository<PunchAttendanceSessionEntity>,
  ) {}

  private getPunchUserRepository(): Repository<PunchUserEntity> {
    return this.punchUserRepo ?? this.memberRepo.manager.getRepository(PunchUserEntity);
  }

  private getPunchSessionRepository(): Repository<PunchAttendanceSessionEntity> {
    return (
      this.punchSessionRepo ?? this.memberRepo.manager.getRepository(PunchAttendanceSessionEntity)
    );
  }

  onModuleInit(): void {
    // 无论是否配置 M2M 凭据，启动时均对已配置的测试账号标识执行一次本地花名册与考勤表对账
    void this.reconcileConfiguredTestAccounts().catch((err: unknown) => {
      this.logger.warn(
        `启动对账测试账号隔离状态失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
    if (!this.cfg.ssoM2mClientId || !this.cfg.ssoM2mClientSecret) {
      this.logger.log('LEC_SSO_M2M_CLIENT_ID 未配置，成员列表将按登录活跃自动同步');
      return;
    }
    void this.syncFromLecSso().catch((err: unknown) => {
      this.logger.warn(
        `首次同步 LecSSO 成员失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  /** 30 秒 TTL 的测试账号判定内存缓存，供 SsoAuthGuard 高频鉴权合并 DB 标记。 */
  private readonly testAccountCache = new Map<string, { value: boolean; expiresAt: number }>();

  /** 仅读取内存缓存中的测试账号状态，用于 SsoAuthGuard 判断是否需要同步等待首次测试号落库。 */
  isUserTestAccountCached(userId: string): boolean | undefined {
    if (!userId) return undefined;
    const cached = this.testAccountCache.get(userId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    return undefined;
  }

  /** 仅查询当前成员的展示资料，花名册中的角色不参与本次鉴权。 */
  async getMemberProfile(userId: string): Promise<Pick<AuthUser, 'username' | 'displayName' | 'avatar'> | null> {
    return this.memberRepo.findOne({
      where: { userId },
      select: { username: true, displayName: true, avatar: true },
    });
  }

  async isUserTestAccount(userId: string): Promise<boolean> {
    if (!userId) return false;
    const now = Date.now();
    const cached = this.testAccountCache.get(userId);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
    const row = await this.memberRepo.findOne({
      where: { userId },
      select: { isTestAccount: true },
    });
    const value = Boolean(row?.isTestAccount);
    if (this.testAccountCache.size > 2000) {
      this.testAccountCache.clear();
    }
    this.testAccountCache.set(userId, { value, expiresAt: now + 30_000 });
    return value;
  }

  /** 使用 TypeORM 强类型 Repository QueryBuilder 作废指定成员的活跃打卡会话（静态校验 checkOutAt/invalidReason 等真实列名）。 */
  private async invalidateActivePunchSessions(
    punchUserIds: string[],
    now: Date,
  ): Promise<void> {
    if (punchUserIds.length === 0) return;
    await this.getPunchSessionRepository()
      .createQueryBuilder()
      .update(PunchAttendanceSessionEntity)
      .set({
        status: AttendanceState.Invalidated,
        invalidReason: () => "COALESCE(invalid_reason, 'account_downgraded_to_test')",
        durationSeconds: () => 'COALESCE(duration_seconds, 0)',
        checkOutAt: now,
        updatedAt: now,
      })
      .where('user_id IN (:...userIds) AND status = :activeStatus', {
        userIds: punchUserIds,
        activeStatus: 'active',
      })
      .execute();
  }

  /** 将指定 LecSSO sub 对应的活跃 punch_users 降级为 test，并同步作废其残留活跃打卡会话。 */
  private async downgradePunchUserToTest(logtoUserId: string, username: string, now: Date): Promise<void> {
    const res = await this.getPunchUserRepository()
      .createQueryBuilder()
      .update(PunchUserEntity)
      .set({ status: PunchMemberState.Test, updatedAt: now })
      .where('status = :activeStatus', { activeStatus: 'active' })
      .andWhere(`(logto_user_id = :logtoUserId OR (
        NULLIF(logto_user_id, '') IS NULL AND :username <> '' AND lower(username) = lower(:username)
      ))`, { logtoUserId, username: username.trim() })
      .returning('id')
      .execute();
    const downgradedIds = ((res.raw as Array<{ id?: string }>) ?? [])
      .map((r) => r.id)
      .filter((id): id is string => Boolean(id));
    await this.invalidateActivePunchSessions(downgradedIds, now);
  }

  /** 启动时将 ORBIT_TEST_ACCOUNT_SUBS 及库内已标记测试账号统一归入隔离态，避免窗口期污染。 */
  async reconcileConfiguredTestAccounts(): Promise<void> {
    const ids = this.cfg.testAccountIdentifiers
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const now = new Date();

    if (ids.length > 0) {
      await this.memberRepo
        .createQueryBuilder()
        .update(OrbitMemberEntity)
        .set({ isTestAccount: true, isActive: false, updatedAt: now })
        .where('(lower(user_id) IN (:...ids) OR lower(username) IN (:...ids))', { ids })
        .andWhere('(is_test_account = FALSE OR is_active = TRUE)')
        .execute();
    }

    // 无论环境变量是否为空，均基于 orbit_members.is_test_account = TRUE 对账 punch_users（仅降级 active，不误改 disabled）
    const punchQb = this.getPunchUserRepository()
      .createQueryBuilder()
      .update(PunchUserEntity)
      .set({ status: PunchMemberState.Test, updatedAt: now })
      .where('status = :activeStatus', { activeStatus: 'active' });

    const linkedTestMember = `EXISTS (
      SELECT 1 FROM orbit_members m WHERE m.is_test_account = TRUE AND (
        m.user_id = punch_users.logto_user_id OR (
          NULLIF(punch_users.logto_user_id, '') IS NULL
          AND m.username <> '' AND lower(m.username) = lower(punch_users.username)
        )
      )
    )`;
    if (ids.length > 0) {
      punchQb.andWhere(
        `(${linkedTestMember} OR lower(COALESCE(logto_user_id, '')) IN (:...ids)
          OR (NULLIF(logto_user_id, '') IS NULL AND lower(username) IN (:...ids)))`, { ids },
      );
    } else {
      punchQb.andWhere(linkedTestMember);
    }

    const res = await punchQb.returning('id').execute();
    const downgradedIds = ((res.raw as Array<{ id?: string }>) ?? [])
      .map((r) => r.id)
      .filter((id): id is string => Boolean(id));
    await this.invalidateActivePunchSessions(downgradedIds, now);

    // 额外清扫库内所有已处于 status = 'test' 的成员名下残留活跃会话（防御历史直接改库或中断遗留）
    await this.getPunchSessionRepository()
      .createQueryBuilder()
      .update(PunchAttendanceSessionEntity)
      .set({
        status: AttendanceState.Invalidated,
        invalidReason: () => "COALESCE(invalid_reason, 'account_downgraded_to_test')",
        durationSeconds: () => 'COALESCE(duration_seconds, 0)',
        checkOutAt: now,
        updatedAt: now,
      })
      .where(
        "status = :activeStatus AND user_id IN (SELECT id FROM punch_users WHERE status = 'test')",
        { activeStatus: 'active' },
      )
      .execute();

    // 对账后清空内存缓存，确保新降级/同步的测试标记立即对 SsoAuthGuard 生效
    this.testAccountCache.clear();
  }

  @Cron('*/10 * * * *')
  async handlePeriodicSync(): Promise<void> {
    if (!this.cfg.ssoM2mClientId || !this.cfg.ssoM2mClientSecret) return;
    try {
      await this.syncFromLecSso();
    } catch (err) {
      this.logger.warn(
        `定时同步 LecSSO 成员失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * 成员登录活跃时同步花名册缓存：
   * 若账号已被标记为测试号（来自 JWT/环境变量或历史 M2M 同步的 is_test_account），
   * 则始终保持 is_active=FALSE，防止测试队长调用接口时被误激活进正式花名册与公告未读分母。
   */
  async upsertFromAuth(user: AuthUser): Promise<void> {
    if (!user.userId) return;
    const display = user.displayName || user.username || '';
    const isTest = Boolean(
      user.isTestAccount ||
        isTestAccountIdentity({
          userId: user.userId,
          username: user.username,
          configuredIds: this.cfg.testAccountIdentifiers,
        }),
    );
    const now = new Date();
    const upserted = (await this.memberRepo.query(
      `INSERT INTO orbit_members (user_id, username, display_name, avatar, is_captain, is_active, is_test_account, updated_at, roles_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
       ON CONFLICT (user_id) DO UPDATE SET
         username = CASE WHEN EXCLUDED.username <> '' THEN EXCLUDED.username ELSE orbit_members.username END,
         display_name = CASE WHEN EXCLUDED.display_name <> '' THEN EXCLUDED.display_name ELSE orbit_members.display_name END,
         avatar = CASE WHEN EXCLUDED.avatar <> '' THEN EXCLUDED.avatar ELSE orbit_members.avatar END,
         is_captain = CASE WHEN $10::boolean THEN orbit_members.is_captain ELSE EXCLUDED.is_captain END,
         roles_json = CASE WHEN $10::boolean THEN orbit_members.roles_json ELSE EXCLUDED.roles_json END,
         is_test_account = orbit_members.is_test_account OR EXCLUDED.is_test_account,
         is_active = CASE WHEN (orbit_members.is_test_account OR EXCLUDED.is_test_account) THEN FALSE ELSE TRUE END,
         updated_at = EXCLUDED.updated_at
       RETURNING is_test_account`,
      [
        user.userId, user.username, display, user.avatar, user.isCaptain, !isTest, isTest, now,
        JSON.stringify(user.roles), Boolean(user[PRESERVE_ROSTER_ROLES]),
      ],
    )) as Array<{ is_test_account?: boolean }> | undefined;

    const effectiveIsTest = Boolean(isTest || upserted?.[0]?.is_test_account);

    // 若命中测试账号（含数据库历史已标测试号），先通过 TypeORM 强类型 QueryBuilder 联动降级并作废活跃会话，
    // 确认降级成功后再写入 30 秒缓存，避免降级失败后在缓存期内跳过同步补偿
    if (effectiveIsTest) {
      await this.downgradePunchUserToTest(user.userId, user.username, now);
    }

    this.testAccountCache.set(user.userId, {
      value: effectiveIsTest,
      expiresAt: Date.now() + 30_000,
    });
  }

  /** 组织同步存裸角色名，登录同步也可能存带组织前缀的角色名。 */
  private permissionRoles(permission: OrbitPermission): string[] {
    const org = this.cfg.ssoOrgId;
    if (!org) return [];
    return rolesForPermission(permission).flatMap(role => [role, org + ':' + role]);
  }

  /** 定时任务直接使用事务内读取的角色快照，不能用旧队长标记补权。 */
  hasStoredPermission(roles: string[], permission: OrbitPermission): boolean {
    return Array.isArray(roles) && this.permissionRoles(permission).some(role => roles.includes(role));
  }

  async listActive(manager?: EntityManager, storedRolesOnly = false): Promise<MemberDTO[]> {
    const members = manager?.getRepository(OrbitMemberEntity) ?? this.memberRepo;
    const rows = (await members.query(`
      SELECT
        m.user_id,
        m.username,
        m.display_name,
        m.avatar,
        m.is_captain,
        COALESCE(m.enroll_year, p.enroll_year) AS enroll_year,
        m.roles_json,
        m.social_json
      FROM orbit_members m
      LEFT JOIN LATERAL (
        SELECT pu.enroll_year
        FROM punch_users pu
        WHERE pu.status <> 'test'
          AND (
            pu.logto_user_id = m.user_id
            OR (m.username <> '' AND lower(pu.username) = lower(m.username))
            OR (m.display_name <> '' AND pu.real_name = m.display_name)
          )
        ORDER BY (pu.logto_user_id = m.user_id) DESC NULLS LAST
        LIMIT 1
      ) p ON TRUE
      WHERE m.is_active = TRUE AND m.is_test_account = FALSE
      ORDER BY m.is_captain DESC, COALESCE(m.enroll_year, p.enroll_year) DESC NULLS LAST, m.display_name ASC, m.username ASC
    `)) as Array<{
      user_id: string;
      username: string;
      display_name: string;
      avatar: string;
      is_captain: boolean;
      enroll_year: number | null;
      roles_json: string[] | null;
      social_json: OrbitMemberSocialSnapshot | null;
    }>;

    return rows.map((r) => {
      const resolveRoles = () => {
        if (Array.isArray(r.roles_json) && r.roles_json.length > 0) {
          return r.roles_json;
        }
        if (r.is_captain) {
          return [StudioRole.Captain];
        }
        return [StudioRole.Member];
      };
      const roles = storedRolesOnly ? (r.roles_json ?? []) : resolveRoles();
      const social = r.social_json ?? {};
      return {
        userId: r.user_id,
        username: r.username ?? '',
        displayName: r.display_name ?? '',
        avatar: r.avatar ?? '',
        isCaptain: Boolean(r.is_captain),
        enrollYear: typeof r.enroll_year === 'number' ? r.enroll_year : null,
        roles,
        social: {
          github: social.github ?? null,
          feishu: social.feishu ?? null,
        },
      };
    });
  }

  async countActive(): Promise<number> {
    const cnt = await this.memberRepo.count({ where: { isActive: true } });
    return Math.max(1, cnt);
  }

  async listActiveCaptains(): Promise<OrbitMemberEntity[]> {
    return this.memberRepo.find({ where: { isActive: true, isCaptain: true } });
  }

  async listActiveUserIdsWithPermission(permission: OrbitPermission): Promise<string[]> {
    const roles = this.permissionRoles(permission);
    if (!roles.length) return [];
    const members = await this.memberRepo.find({
      select: { userId: true },
      where: roles.map(role => ({ isActive: true, isTestAccount: false, rolesJson: JsonContains([role]) })),
    });
    return members.map(member => member.userId);
  }

  private async fetchM2mToken(): Promise<string> {
    const now = Date.now();
    if (this.m2mToken && now < this.m2mExpiresAt) {
      return this.m2mToken;
    }
    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      resource: this.cfg.ssoM2mResource,
      scope: 'all',
    });
    const basic = Buffer.from(
      `${this.cfg.ssoM2mClientId}:${this.cfg.ssoM2mClientSecret}`,
      'utf8',
    ).toString('base64');

    const resp = await fetch(`${this.cfg.ssoEndpoint}/oidc/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(12_000),
    });
    if (!resp.ok) {
      const body = (await resp.text().catch(() => '')).slice(0, 512);
      throw new Error(`换取 LecSSO M2M Token 失败（HTTP ${resp.status}）: ${body}`);
    }
    const res = (await resp.json()) as { access_token?: string; expires_in?: number };
    this.m2mToken = res.access_token ?? '';
    const ttlSec = Math.max(60, (res.expires_in ?? 300) - 60);
    this.m2mExpiresAt = now + ttlSec * 1000;
    return this.m2mToken;
  }

  async syncFromLecSso(): Promise<number> {
    const token = await this.fetchM2mToken();
    const pageSize = 100;
    const users: LogtoOrgUser[] = [];

    for (let page = 1; page <= 20; page += 1) {
      const url =
        `${this.cfg.ssoEndpoint}/api/organizations/${encodeURIComponent(this.cfg.ssoOrgId)}/users` +
        `?page=${page}&page_size=${pageSize}`;
      const resp = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(12_000),
      });
      if (!resp.ok) {
        const body = (await resp.text().catch(() => '')).slice(0, 512);
        throw new Error(`拉取 LecSSO 组织成员失败（HTTP ${resp.status}）: ${body}`);
      }
      const batch = (await resp.json()) as LogtoOrgUser[];
      if (!Array.isArray(batch)) break;
      users.push(...batch);
      if (batch.length < pageSize) break;
    }

    const activeIds: string[] = [];
    const namedIds: string[] = [];
    const now = new Date();
    for (const u of users) {
      if (!u.id || u.isSuspended) continue;
      const roleNames = (u.organizationRoles ?? [])
        .map((r) => r.name ?? '')
        .filter((n) => n.length > 0);
      const display = u.name || u.username || '';
      const enrollYear = extractEnrollYear(u.customData);
      const social = extractPublicSocial(u.identities);
      const isTestAccount = isTestAccountIdentity({
        userId: u.id,
        username: u.username,
        customData: u.customData,
        configuredIds: this.cfg.testAccountIdentifiers,
      });
      await this.memberRepo.query(
        `INSERT INTO orbit_members (user_id, username, display_name, avatar, is_captain, enroll_year, roles_json, social_json, is_active, is_test_account, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11)
         ON CONFLICT (user_id) DO UPDATE SET
           username = EXCLUDED.username,
           display_name = EXCLUDED.display_name,
           avatar = EXCLUDED.avatar,
           is_captain = EXCLUDED.is_captain,
           enroll_year = COALESCE(EXCLUDED.enroll_year, orbit_members.enroll_year),
           roles_json = EXCLUDED.roles_json,
           social_json = EXCLUDED.social_json,
           is_active = EXCLUDED.is_active,
           is_test_account = EXCLUDED.is_test_account,
           updated_at = EXCLUDED.updated_at`,
        [
          u.id,
          u.username ?? '',
          display,
          u.avatar ?? '',
          isCaptainRole(roleNames, this.cfg.ssoOrgId),
          enrollYear,
          JSON.stringify(roleNames),
          JSON.stringify(social),
          !isTestAccount,
          isTestAccount,
          now,
        ],
      );
      if (isTestAccount) {
        this.testAccountCache.set(u.id, { value: true, expiresAt: Date.now() + 30_000 });
        await this.downgradePunchUserToTest(u.id, u.username ?? '', now);
        continue;
      }
      this.testAccountCache.set(u.id, { value: false, expiresAt: Date.now() + 30_000 });
      await this.getPunchUserRepository()
        .createQueryBuilder()
        .update(PunchUserEntity)
        .set({ status: PunchMemberState.Active, updatedAt: now })
        .where('logto_user_id = :logtoUserId AND status = :testStatus', {
          logtoUserId: u.id,
          testStatus: 'test',
        })
        .execute();
      activeIds.push(u.id);
      // 花名册可用 username 兜底展示，考勤实名和默认昵称只接受本轮明确提供的姓名。
      if (u.name?.trim()) namedIds.push(u.id);
    }

    if (activeIds.length > 0) {
      await this.memberRepo
        .createQueryBuilder()
        .update(OrbitMemberEntity)
        .set({ isActive: false })
        .where('user_id NOT IN (:...activeIds)', { activeIds })
        .execute();

      // 只按已绑定的 sub 对账。用同一条 UPDATE 的旧值判断默认昵称，避免改名后丢失判断依据。
      const realName = `CASE WHEN m.user_id = ANY($3::text[]) THEN m.display_name ELSE p.real_name END`;
      // 无资料 JWT 首次建档的占位名必须同时匹配 PunchAuthGuard 生成的用户名和空实名。
      const displayName = `CASE
        WHEN m.user_id <> ALL($3::text[]) THEN p.display_name
        WHEN p.display_name = '工作室成员' THEN CASE
          WHEN p.real_name IS NULL AND p.username = 'member_' || left(p.logto_user_id, 8)
          THEN m.display_name ELSE p.display_name END
        WHEN btrim(p.display_name) = ''
          OR p.display_name IN (p.real_name, p.username, regexp_replace(p.username, '[.][0-9]+$', ''))
        THEN m.display_name ELSE p.display_name END`;
      const enrollYear = `CASE WHEN m.enroll_year BETWEEN 2015 AND 2099 THEN m.enroll_year ELSE p.enroll_year END`;
      await this.memberRepo.query(
        `UPDATE punch_users p
         SET real_name = ${realName},
             display_name = ${displayName},
             avatar_url = NULLIF(m.avatar, ''),
             enroll_year = ${enrollYear},
             updated_at = $2
         FROM orbit_members m
         WHERE p.logto_user_id = m.user_id AND m.user_id = ANY($1::text[])
           AND (p.real_name, p.display_name, p.avatar_url, p.enroll_year)
               IS DISTINCT FROM (${realName}, ${displayName}, NULLIF(m.avatar, ''), ${enrollYear})`,
        [activeIds, now, namedIds],
      );
    }
    this.logger.log(`已从 LecSSO 同步 ${activeIds.length} 名在岗成员`);
    return activeIds.length;
  }
}
