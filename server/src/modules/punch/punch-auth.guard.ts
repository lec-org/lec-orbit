import { PunchTeamState } from '../../common/business-enums.js';
import { AttendanceState, PunchMemberState, PunchRole } from '../../common/business-enums.js';
/**
 * LecPunch 统一认证与管理员守卫：
 * - 复用 Orbit 的 AuthService（LecSSO JWKS + Opaque userinfo）；
 * - 将 ssoSub (logtoUserId) 自动映射为 punch_users 中的成员记录，并在首次登录时自动绑定或建档到默认团队；
 * - 同步携带 ssoSub，使考勤签退/卡牌抽卡与 EconomyModule(coin) 实现进程内零延迟互通。
 */
import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ANY_PERMISSION, type StaticPermissionRule } from '../../common/decorators/require-permissions.decorator.js';
import { hasAnyPermission, hasPermission, type OrbitPermission } from '../auth/auth.types.js';
import { AuthService } from '../auth/auth.service.js';
import { EconomyLedgerService } from '../economy/economy-ledger.service.js';
import { OrbitMemberEntity } from '../roster/entities/orbit-member.entity.js';
import { PunchAttendanceSessionEntity } from './entities/punch-attendance.entities.js';
import { PunchTeamEntity, PunchUserEntity } from './entities/punch-core.entities.js';
import { newObjectIdHex } from './punch-shared.util.js';

export const PUNCH_AUTH_USER_KEY = 'punchAuthUser';
export const PUNCH_ADMIN_ONLY_KEY = 'punchAdminOnly';
const PUNCH_PERMISSIONS_KEY = Symbol('考勤管理权限');

export interface PunchAuthUser {
  userId: string; // punch_users.id（兼容原 Mongo ObjectId）
  ssoSub: string; // LecSSO sub（与 Orbit / EconomyAccount userId 一致）
  teamId: string;
  username: string;
  displayName: string;
  role: `${PunchRole}`;
  /** 本次登录的工作室权限，独立于考勤管理员身份。 */
  permissions: OrbitPermission[];
  enrollYear: number;
  avatarUrl?: string;
  /** 是否为受控测试账号（绝不允许对正式成员数据产生写影响或广播）。 */
  isTestAccount?: boolean;
}

export const PunchCurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): PunchAuthUser => {
    const req = ctx.switchToHttp().getRequest<Record<string, unknown>>();
    return req[PUNCH_AUTH_USER_KEY] as PunchAuthUser;
  },
);

export const PunchAdminOnly = () => SetMetadata(PUNCH_ADMIN_ONLY_KEY, true);

/** 同时具备所有指定权限才可访问。 */
export const RequirePunchPermissions = (...permissions: OrbitPermission[]) =>
  SetMetadata(PUNCH_PERMISSIONS_KEY, permissions);

/** 具备任一指定权限即可访问。 */
export const RequireAnyPunchPermission = (...permissions: OrbitPermission[]) =>
  SetMetadata(PUNCH_PERMISSIONS_KEY, { [ANY_PERMISSION]: permissions });

@Injectable()
export class PunchAuthGuard implements CanActivate {
  constructor(
    private readonly authService: AuthService,
    private readonly reflector: Reflector,
    @InjectRepository(PunchUserEntity)
    private readonly userRepo: Repository<PunchUserEntity>,
    @InjectRepository(PunchTeamEntity)
    private readonly teamRepo: Repository<PunchTeamEntity>,
    private readonly economyLedger: EconomyLedgerService,
    @Optional()
    @InjectRepository(OrbitMemberEntity)
    private readonly memberRepo?: Repository<OrbitMemberEntity>,
    @Optional()
    @InjectRepository(PunchAttendanceSessionEntity)
    private readonly sessionRepo?: Repository<PunchAttendanceSessionEntity>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{
      headers?: Record<string, string | string[] | undefined>;
      query?: Record<string, string | string[] | undefined>;
      url?: string;
      method?: string;
      [PUNCH_AUTH_USER_KEY]?: unknown;
    }>();

    const rawAuth = req.headers?.authorization ?? req.headers?.Authorization;
    const authHeader = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
    let token =
      authHeader && authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : '';
    if (!token && typeof req.query?.token === 'string') {
      token = req.query.token.trim();
    }
    if (!token && req.url) {
      try {
        token = new URL(req.url, 'http://localhost').searchParams.get('token')?.trim() ?? '';
      } catch {
        // 忽略
      }
    }

    const ssoUser = await this.authService.verifyToken(token, { requireOrbitRead: true });
    if (!ssoUser.isStudio) {
      throw new ForbiddenException('仅限工作室正式成员访问');
    }

    const member = await this.resolveOrProvisionMember(ssoUser);
    if (member.status === PunchMemberState.Disabled) {
      throw new ForbiddenException('当前账号已被禁用');
    }

    // 兜底合并历史迁移时暂存在 punch_users.id 下的期初乐币账户到当前 ssoSub
    await this.economyLedger.mergeLegacyAccountIfNeeded(member.id, ssoUser.userId);

    const effectiveRole: `${PunchRole}` =
      ssoUser.isCaptain || member.role === PunchRole.Admin ? PunchRole.Admin : PunchRole.Member;

    const punchUser: PunchAuthUser = {
      userId: member.id,
      ssoSub: ssoUser.userId,
      teamId: member.teamId,
      username: member.username,
      displayName: member.displayName,
      role: effectiveRole,
      permissions: ssoUser.permissions,
      enrollYear: member.enrollYear,
      avatarUrl: member.avatarUrl ?? (ssoUser.avatar || undefined),
      isTestAccount: Boolean(ssoUser.isTestAccount || member.status === 'test'),
    };

    const targets = [context.getHandler(), context.getClass()];
    const adminOnly = this.reflector.getAllAndOverride<boolean>(PUNCH_ADMIN_ONLY_KEY, targets);
    const rule = this.reflector.getAllAndOverride<StaticPermissionRule>(PUNCH_PERMISSIONS_KEY, targets);
    // 测试账号只能巡检管理接口，旧管理员与新权限点入口共用同一条写保护。
    const method = String(req.method ?? 'GET').toUpperCase();
    if (
      (adminOnly || rule !== undefined) &&
      punchUser.isTestAccount &&
      (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE')
    ) {
      throw new ForbiddenException('受控测试账号不可执行考勤管理写操作');
    }
    if (adminOnly && punchUser.role !== PunchRole.Admin) {
      throw new ForbiddenException('仅管理员/队长可执行该操作');
    }
    if (rule !== undefined) {
      const allowed = Array.isArray(rule)
        ? rule.length > 0 && rule.every(permission => hasPermission(punchUser, permission))
        : hasAnyPermission(punchUser, rule[ANY_PERMISSION]);
      if (!allowed) throw new ForbiddenException('缺少所需的管理权限');
    }

    req[PUNCH_AUTH_USER_KEY] = punchUser;
    return true;
  }

  /** 将已被降级为 test 的成员名下所有残留活跃打卡会话作废，防止测试号继续挂在正式在岗状态中。 */
  private async invalidateActiveSessionsForDowngradedUser(
    punchUserId: string,
    now: Date,
  ): Promise<void> {
    const repo =
      this.sessionRepo ?? this.userRepo.manager.getRepository(PunchAttendanceSessionEntity);
    await repo
      .createQueryBuilder()
      .update(PunchAttendanceSessionEntity)
      .set({
        status: AttendanceState.Invalidated,
        invalidReason: () => "COALESCE(invalid_reason, 'account_downgraded_to_test')",
        durationSeconds: () => 'COALESCE(duration_seconds, 0)',
        checkOutAt: now,
        updatedAt: now,
      })
      .where('user_id = :userId AND status = :activeStatus', {
        userId: punchUserId,
        activeStatus: 'active',
      })
      .execute();
  }

  private async resolveOrProvisionMember(ssoUser: {
    userId: string;
    username: string;
    displayName: string;
    avatar: string;
    isCaptain: boolean;
    isTestAccount?: boolean;
  }): Promise<PunchUserEntity> {
    // 通过 TypeORM Repository 强类型读取花名册中的真实入学年与测试账号标记，保证测试号建档或登录时状态为 test 而非 active
    const memberRepository =
      this.memberRepo ?? this.userRepo.manager.getRepository(OrbitMemberEntity);
    const rosterMember = await memberRepository.findOne({
      where: { userId: ssoUser.userId },
      select: { enrollYear: true, isTestAccount: true },
    });
    const isTestAccount = Boolean(ssoUser.isTestAccount || rosterMember?.isTestAccount);

    let user = await this.userRepo.findOne({ where: { logtoUserId: ssoUser.userId } });
    if (user) {
      let dirty = false;
      let downgradedToTest = false;
      if (ssoUser.avatar && user.avatarUrl !== ssoUser.avatar) {
        user.avatarUrl = ssoUser.avatar;
        dirty = true;
      }
      if (ssoUser.isCaptain && user.role !== PunchRole.Admin) {
        user.role = PunchRole.Admin;
        dirty = true;
      }
      if (isTestAccount && user.status === PunchMemberState.Active) {
        user.status = PunchMemberState.Test;
        dirty = true;
        downgradedToTest = true;
      }
      if (dirty) {
        const now = new Date();
        user.updatedAt = now;
        await this.userRepo.save(user);
        if (downgradedToTest) {
          await this.invalidateActiveSessionsForDowngradedUser(user.id, now);
        }
      }
      return user;
    }

    // 按 username 兜底绑定历史迁移成员
    if (ssoUser.username) {
      user = await this.userRepo.findOne({ where: { username: ssoUser.username } });
      if (user && !user.logtoUserId) {
        let downgradedToTest = false;
        user.logtoUserId = ssoUser.userId;
        if (ssoUser.avatar) user.avatarUrl = ssoUser.avatar;
        if (ssoUser.isCaptain) user.role = PunchRole.Admin;
        if (isTestAccount && user.status === PunchMemberState.Active) {
          user.status = PunchMemberState.Test;
          downgradedToTest = true;
        }
        const now = new Date();
        user.updatedAt = now;
        await this.userRepo.save(user);
        if (downgradedToTest) {
          await this.invalidateActiveSessionsForDowngradedUser(user.id, now);
        }
        return user;
      }
    }

    // 首次登录自动建档到默认 active 团队
    let team = await this.teamRepo.findOne({ where: { status: PunchTeamState.Active } });
    const now = new Date();
    if (!team) {
      team = this.teamRepo.create({
        id: newObjectIdHex(),
        name: 'LEC 乐程工作室',
        status: PunchTeamState.Active,
        createdAt: now,
        updatedAt: now,
      });
      await this.teamRepo.save(team);
    }

    // 测试账号无入学届别时落 0（非当年 UTC 年份），防止任何路径误把测试号计入最新在读届别
    const getMemberEnrollYear = () => {
      if (typeof rosterMember?.enrollYear === 'number' && rosterMember.enrollYear >= 2015) {
        return rosterMember.enrollYear;
      }
      if (isTestAccount) {
        return 0;
      }
      return new Date().getUTCFullYear();
    };
    const resolvedEnrollYear = getMemberEnrollYear();

    const created = this.userRepo.create({
      id: newObjectIdHex(),
      logtoUserId: ssoUser.userId,
      username: ssoUser.username || `member_${ssoUser.userId.slice(0, 8)}`,
      passwordHash: null,
      displayName: ssoUser.displayName || ssoUser.username || '工作室成员',
      teamId: team.id,
      role: ssoUser.isCaptain ? PunchRole.Admin : PunchRole.Member,
      status: isTestAccount ? PunchMemberState.Test : PunchMemberState.Active,
      enrollYear: resolvedEnrollYear,
      studentId: null,
      realName: ssoUser.displayName || null,
      avatarUrl: ssoUser.avatar || null,
      adminMessageBadgeEnabled: true,
      avatarBase64: null,
      avatarColor: null,
      avatarEmoji: null,
      equippedTitleId: null,
      createdAt: now,
      updatedAt: now,
    });
    await this.userRepo.save(created);
    return created;
  }
}
