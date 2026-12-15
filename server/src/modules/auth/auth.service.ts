/**
 * LecSSO 认证服务：
 * - JWT 令牌使用 jose 远程 JWKS 验签（自动缓存与轮换）；
 * - Opaque 令牌经 LecSSO /me userinfo 校验并缓存 60 秒；
 * - 与原 Go 版 internal/auth/jwks.go 保持完全一致的身份提取与队长角色判定规则。
 */
import { createHash } from 'node:crypto';
import { ForbiddenException, Inject, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { isCapsulePermission, OrbitPermission, type PlatformPermission, PRESERVE_ROSTER_ROLES, type AuthUser } from './auth.types.js';

interface CachedOpaqueEntry {
  user: AuthUser;
  preserveRosterRoles: boolean;
  missingCliOrbitRead: boolean;
  expiresAt: number;
}

type OrgRoleLookupResult =
  | { status: 'resolved'; roles: string[] }
  | { status: 'not_member' }
  | { status: 'unavailable' };

interface CachedOrgRoleEntry {
  result: Exclude<OrgRoleLookupResult, { status: 'unavailable' }>;
  expiresAt: number;
}

const ORG_ROLE_CACHE_TTL_MS = 60_000;
const M2M_HTTP_TIMEOUT_MS = 8_000;
const M2M_RETRY_AFTER_DEFAULT_MS = 5_000;
const M2M_RETRY_AFTER_MAX_MS = 60_000;

function parseRetryAfterMs(header: string | null, now = Date.now()): number {
  if (!header) return M2M_RETRY_AFTER_DEFAULT_MS;
  const trimmed = header.trim();
  if (!trimmed) return M2M_RETRY_AFTER_DEFAULT_MS;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(Math.ceil(seconds * 1000), M2M_RETRY_AFTER_MAX_MS);
    }
    return M2M_RETRY_AFTER_DEFAULT_MS;
  }
  const targetMs = Date.parse(trimmed);
  if (Number.isFinite(targetMs) && targetMs > now) {
    return Math.min(targetMs - now, M2M_RETRY_AFTER_MAX_MS);
  }
  return M2M_RETRY_AFTER_DEFAULT_MS;
}

/** 严格校验当前令牌是否归属目标工作室组织：若显式携带其他 organization_id 则直接视为非本组织令牌。 */
function isStudioMembership(
  orgId: unknown,
  orgs: readonly string[],
  targetOrgId: string,
): boolean {
  if (!targetOrgId) return false;
  if (typeof orgId === 'string' && orgId.length > 0 && orgId !== targetOrgId) {
    return false;
  }
  return orgId === targetOrgId || orgs.includes(targetOrgId);
}

function cloneAuthUser(user: AuthUser, preserveRosterRoles: boolean): AuthUser {
  // structuredClone 会丢弃 Symbol 属性，返回前恢复花名册同步标记。
  return { ...structuredClone(user), [PRESERVE_ROSTER_ROLES]: preserveRosterRoles };
}

/** 判定组织角色列表中是否包含队长/管理员角色。 */
export function isCaptainRole(
  roles: string[],
  orgId: string,
  allowAdmin = true,
  allowUnscoped = true,
): boolean {
  for (const raw of roles) {
    const value = raw.trim();
    const idx = value.lastIndexOf(':');
    if (idx >= 0) {
      if (value.slice(0, idx) !== orgId) continue;
    } else if (!allowUnscoped) {
      continue;
    }
    const part = value.slice(idx + 1).trim().toLowerCase();
    if (part === 'captain' || (allowAdmin && part === 'admin') || part === 'lec-captain') {
      return true;
    }
  }
  return false;
}

/**
 * 判断 Logto customData 是否标记为受控测试账号：
 * 支持布尔值 isTestAccount / is_test_account，或 accountType === 'test'。
 */
export function isTestAccountCustomData(customData?: unknown): boolean {
  if (!customData || typeof customData !== 'object') return false;
  const record = customData as Record<string, unknown>;
  const flag = record.isTestAccount ?? record.is_test_account;
  if (flag === true) return true;
  if (typeof flag === 'string' && flag.trim().toLowerCase() === 'true') return true;
  const accountType = record.accountType ?? record.account_type;
  if (typeof accountType === 'string' && accountType.trim().toLowerCase() === 'test') {
    return true;
  }
  return false;
}

/** 结合环境变量 ORBIT_TEST_ACCOUNT_SUBS 与 Logto customData 综合判定测试账号。 */
export function isTestAccountIdentity(params: {
  userId?: string;
  username?: string;
  customData?: unknown;
  configuredIds?: readonly string[];
}): boolean {
  if (isTestAccountCustomData(params.customData)) return true;
  const allow = params.configuredIds ?? [];
  if (allow.length === 0) return false;
  const uid = (params.userId ?? '').trim().toLowerCase();
  const uname = (params.username ?? '').trim().toLowerCase();
  return (Boolean(uid) && allow.includes(uid)) || (Boolean(uname) && allow.includes(uname));
}

function extractStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

function isCliClient(clientId: unknown, cfg: AppConfig): boolean {
  return typeof clientId === 'string' && cfg.cliClientIds.includes(clientId);
}

/** 仅匹配旧桌面端考勤链路使用的 LecPunch 资源受众（不包含 Orbit API 受众）。 */
function isLegacyPunchAudience(aud: unknown, cfg: AppConfig): boolean {
  const punchResource = cfg.punchApiResource;
  if (!punchResource) return false;
  const audiences = Array.isArray(aud) ? aud : [aud];
  if (!audiences.every((value): value is string => typeof value === 'string')) return false;
  if (!audiences.includes(punchResource)) return false;
  if (cfg.orbitApiResource && audiences.includes(cfg.orbitApiResource)) return false;
  return true;
}

/** 解析 LecSSO 组织角色列表并统一规范为 `<orgId>:<roleName>`，忽略异常值与带冒号的非裸角色名。 */
function normalizeOrgRoles(raw: unknown, orgId: string): string[] | null {
  if (!Array.isArray(raw)) return null;
  const unique = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rawName = (item as { name?: unknown }).name;
    if (typeof rawName !== 'string') continue;
    const name = rawName.trim();
    if (!name || name.includes(':')) continue;
    unique.add(`${orgId}:${name}`);
  }
  return [...unique];
}

/**
 * 校验令牌受众边界：
 * - 公共 CLI 仅允许精确指向 Orbit API 资源，禁止混用 LecDoc、LecPunch 或组织令牌。
 * - 非 CLI 客户端（现网 Orbit 桌面端等）除 Orbit API 外，兼容既有 LecPunch 受众与当前工作室组织受众，
 *   仍拒绝 LecDoc 等跨平台资源令牌；胶囊等平台权限仍由 orbitPermissions() 单独要求 Orbit API 受众。
 */
function verifyResourceAudience(aud: unknown, clientId: unknown, cfg: AppConfig): boolean {
  const cli = isCliClient(clientId, cfg);
  if (aud === undefined && !cli) return false;
  const resource = cfg.orbitApiResource;
  const allowedResources = new Set<string>();
  if (resource) allowedResources.add(resource);
  if (!cli) {
    if (cfg.punchApiResource) allowedResources.add(cfg.punchApiResource);
    if (cfg.ssoOrgId) allowedResources.add(`urn:logto:organization:${cfg.ssoOrgId}`);
  }
  const audiences = Array.isArray(aud) ? aud : [aud];
  for (const value of audiences) {
    if (typeof value !== 'string' || !value || value !== value.trim() ||
        (/^[a-z][a-z0-9+.-]*:/i.test(value) && !allowedResources.has(value))) {
      throw new UnauthorizedException('令牌受众与当前服务不匹配');
    }
  }
  const isOrbitResource = Boolean(resource) && audiences.includes(resource);
  if (cli && !isOrbitResource) throw new UnauthorizedException('令牌受众与当前服务不匹配');
  return isOrbitResource;
}

const captainPermissions = [
  OrbitPermission.AnnouncementManage, OrbitPermission.CalendarManage,
  OrbitPermission.DutyManage, OrbitPermission.MailManage,
  OrbitPermission.PunchAttendanceManage, OrbitPermission.PunchMemberManage,
  OrbitPermission.PunchReportManage, OrbitPermission.PunchNoticeSend,
];

const rolePermissions = new Map<string, readonly OrbitPermission[]>([
  ['captain', captainPermissions],
  ['senior-captain', captainPermissions],
  ['maintainer', [
    OrbitPermission.MiniappReview, OrbitPermission.MiniappManage, OrbitPermission.PunchNetworkManage,
    OrbitPermission.CapsuleRead, OrbitPermission.CapsulePublish,
  ]],
  ['release-ops', [
    OrbitPermission.PunchNetworkManage, OrbitPermission.CapsuleRead,
    OrbitPermission.CapsulePublish, OrbitPermission.CapsuleRollback,
  ]],
  ['economy-admin', [OrbitPermission.EconomyAdmin, OrbitPermission.PunchLedgerManage]],
  ['studio-admin', Object.values(OrbitPermission)],
]);

// 花名册按角色选择通知收件人，请求鉴权仍以本次令牌的授权为准。
export function rolesForPermission(permission: OrbitPermission): string[] {
  return [...rolePermissions].filter(([, permissions]) => permissions.includes(permission)).map(([role]) => role);
}

/** 仅提取能归属目标组织的授权。多组织且未指定当前组织时必须带组织前缀。 */
export function orbitPermissions(
  claims: Record<string, unknown>, cfg: AppConfig, source: 'jwt' | 'userinfo',
): OrbitPermission[] {
  const { ssoOrgId: org, orbitApiResource: resource } = cfg;
  const cli = isCliClient(claims.client_id, cfg);
  // 桌面端的旧受众和不透明令牌可承载业务权限，胶囊和公共客户端必须明确指向伴程资源。
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const orbitAudience = Boolean(resource) && audiences.every(value => typeof value === 'string') &&
    audiences.includes(resource);
  // 关闭旧桌面端兼容后，即使 /me 未提供 client_id，也只认明确授予伴程的权限。
  const explicitOnly = cli || (source === 'userinfo' && !cfg.allowOpaqueRolePermissions);
  if (explicitOnly && !orbitAudience) return [];
  const current = claims.organization_id;
  const memberships = extractStringArray(claims.organizations);
  if (!org || (current !== undefined && current !== org)) return [];
  if (claims.organizations !== undefined || current !== org) {
    if (!memberships.includes(org)) return [];
  }
  const unambiguous = current === org || (Array.isArray(claims.organizations) && claims.organizations.length === 1);
  const granted = new Set<string>();
  const scoped = (value: string) => {
    if (value.startsWith(org + ':')) return value.slice(org.length + 1);
    return unambiguous ? value : '';
  };
  const scopes = typeof claims.scope === 'string' ? claims.scope.split(/\s+/) : [];
  for (const value of [...scopes, ...extractStringArray(claims.organization_permissions)]) {
    granted.add(scoped(value));
  }
  // /me 的普通 permissions 只有在响应明确指定组织时才具有组织归属。
  if (!explicitOnly && source === 'userinfo' && current === org) {
    for (const value of extractStringArray(claims.permissions)) granted.add(scoped(value));
  }
  if (!explicitOnly) {
    const roles = typeof claims.organization_roles === 'string'
      ? claims.organization_roles.split(/\s+/)
      : extractStringArray(claims.organization_roles);
    for (const role of roles) {
      for (const permission of rolePermissions.get(scoped(role)) ?? []) granted.add(permission);
    }
  }
  return Object.values(OrbitPermission).filter(permission =>
    granted.has(permission) && (orbitAudience || !isCapsulePermission(permission)),
  );
}

/** 旧调用方只接收满足资源受众限制的胶囊权限。 */
export function platformPermissions(
  claims: Record<string, unknown>, cfg: AppConfig, source: 'jwt' | 'userinfo',
): PlatformPermission[] {
  return orbitPermissions(claims, cfg, source).filter(isCapsulePermission);
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
  private readonly opaqueCache = new Map<string, CachedOpaqueEntry>();
  private readonly orgRolesCache = new Map<string, CachedOrgRoleEntry>();
  private readonly inFlightOrgRoles = new Map<string, Promise<OrgRoleLookupResult>>();
  private m2mToken = '';
  private m2mExpiresAt = 0;
  private m2mBackoffUntil = 0;
  private inFlightM2mToken: Promise<string> | null = null;

  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  private getJwks(): ReturnType<typeof createRemoteJWKSet> {
    if (!this.jwks) {
      const jwksUrl = new URL(`${this.cfg.ssoIssuer}/jwks`);
      this.jwks = createRemoteJWKSet(jwksUrl);
    }
    return this.jwks;
  }

  /** 校验 Bearer Token（自动区分 JWT 与 Opaque Token）。 */
  async verifyToken(rawToken: string, { requireOrbitRead = false } = {}): Promise<AuthUser> {
    const token = rawToken.trim();
    if (!token) {
      throw new UnauthorizedException('缺少认证令牌');
    }
    if (token.split('.').length === 3) {
      return this.verifyJwt(token, requireOrbitRead);
    }
    return this.verifyOpaqueViaUserinfo(token, requireOrbitRead);
  }

  private async verifyJwt(token: string, requireOrbitRead: boolean): Promise<AuthUser> {
    try {
      const { payload } = await jwtVerify(token, this.getJwks(), {
        issuer: this.cfg.ssoIssuer,
      });
      const isOrbitResource = verifyResourceAudience(payload.aud, payload.client_id, this.cfg);
      const sub = typeof payload.sub === 'string' ? payload.sub : '';
      if (!sub) {
        throw new UnauthorizedException('JWT 缺少 sub');
      }
      const orgId = typeof payload.organization_id === 'string' ? payload.organization_id : '';
      const orgs = extractStringArray(payload.organizations);
      if (orgId && !orgs.includes(orgId)) {
        orgs.push(orgId);
      }
      const roles = extractStringArray(payload.organization_roles);
      const scopeStr = typeof payload.scope === 'string' ? payload.scope : '';
      if (requireOrbitRead && isOrbitResource && isCliClient(payload.client_id, this.cfg) &&
          !scopeStr.split(/\s+/).includes('orbit:read')) {
        throw new ForbiddenException('缺少 orbit:read 权限');
      }

      let resolvedOrgs = orgs;
      let resolvedRoles = roles;
      let resolvedPermissions = orbitPermissions(payload, this.cfg, 'jwt');
      let isStudio = isStudioMembership(payload.organization_id, orgs, this.cfg.ssoOrgId);
      let preserveRosterRoles =
        !Array.isArray(payload.organization_roles) ||
        roles.length !== payload.organization_roles.length;

      // 现网与开发版桌面端调用 Punch 接口时携带旧 LecPunch 受众 JWT；
      // Logto 资源访问令牌不会下发 organization_roles，且旧 OIDC scope 仅含 studio:access/studio:admin:access。
      // 仅对非公共 CLI、已绑定目标组织、未带显式组织角色与细粒度权限点的旧 LecPunch JWT，
      // 通过 LecSSO M2M 实时回查本组织角色并按同一套权限表映射（胶囊权限仍被 orbitPermissions 隔离）。
      const shouldLookupLegacyPunchRoles =
        !isCliClient(payload.client_id, this.cfg) &&
        !isOrbitResource &&
        isLegacyPunchAudience(payload.aud, this.cfg) &&
        Boolean(this.cfg.ssoOrgId) &&
        orgId === this.cfg.ssoOrgId &&
        payload.organization_roles === undefined &&
        resolvedPermissions.length === 0 &&
        Boolean(this.cfg.ssoM2mClientId && this.cfg.ssoM2mClientSecret);

      if (shouldLookupLegacyPunchRoles) {
        const lookup = await this.lookupLegacyPunchOrgRoles(sub);
        if (lookup.status === 'resolved') {
          resolvedRoles = lookup.roles;
          preserveRosterRoles = false;
          resolvedPermissions = orbitPermissions(
            { ...payload, organization_roles: lookup.roles },
            this.cfg,
            'jwt',
          );
        } else if (lookup.status === 'not_member') {
          isStudio = false;
          resolvedOrgs = orgs.filter((id) => id !== this.cfg.ssoOrgId);
          resolvedRoles = [];
          resolvedPermissions = [];
          preserveRosterRoles = false;
        }
      }

      // 进入 M2M 回查路径后以 LecSSO 实时角色为唯一权威来源，即使回查暂不可用也不回退信任旧 studio:admin:access。
      // 仅在确认属于工作室成员后才解析队长身份，避免跨组织裸角色绕过成员校验。
      const legacyAdminScope =
        !shouldLookupLegacyPunchRoles && ` ${scopeStr} `.includes(' studio:admin:access ');
      const unambiguousOrg = orgId === this.cfg.ssoOrgId || resolvedOrgs.length === 1;
      const isCaptain =
        isStudio &&
        (isCaptainRole(resolvedRoles, this.cfg.ssoOrgId, true, unambiguousOrg) || legacyAdminScope);

      const username = typeof payload.username === 'string' ? payload.username : '';
      const name = typeof payload.name === 'string' ? payload.name : '';
      const avatar = typeof payload.picture === 'string' ? payload.picture : '';
      const isTestAccount = isTestAccountIdentity({
        userId: sub,
        username,
        customData: payload.custom_data,
        configuredIds: this.cfg.testAccountIdentifiers,
      });

      return {
        userId: sub,
        username,
        displayName: name || username,
        avatar,
        organizations: resolvedOrgs,
        roles: resolvedRoles,
        // 明确声明空数组或 M2M 已权威解析表示以本次角色覆盖花名册，缺失或降级时保留库内角色。
        [PRESERVE_ROSTER_ROLES]: preserveRosterRoles,
        permissions: resolvedPermissions,
        isStudio,
        isCaptain,
        isTestAccount,
      };
    } catch (err) {
      if (err instanceof UnauthorizedException || err instanceof ForbiddenException) throw err;
      throw new UnauthorizedException('JWT 验签失败或已过期');
    }
  }

  /** 使用单飞锁获取并缓存 LecSSO M2M 令牌，用于旧 LecPunch JWT 的组织角色回查。 */
  private async fetchM2mToken(forceRefresh = false): Promise<string> {
    const now = Date.now();
    if (!forceRefresh && this.m2mToken && this.m2mExpiresAt > now) {
      return this.m2mToken;
    }
    if (this.inFlightM2mToken) {
      return this.inFlightM2mToken;
    }

    const request = (async (): Promise<string> => {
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
        signal: AbortSignal.timeout(M2M_HTTP_TIMEOUT_MS),
      });
      if (!resp.ok) {
        if (resp.status === 429) {
          const retryAfterMs = parseRetryAfterMs(resp.headers.get('retry-after'));
          this.m2mBackoffUntil = Math.max(this.m2mBackoffUntil, Date.now() + retryAfterMs);
        }
        await resp.body?.cancel().catch(() => undefined);
        throw new Error(`HTTP ${resp.status}`);
      }
      const res = (await resp.json().catch(() => null)) as
        | { access_token?: unknown; expires_in?: unknown }
        | null;
      const accessToken = typeof res?.access_token === 'string' ? res.access_token.trim() : '';
      if (!accessToken) {
        throw new Error('响应缺少 access_token');
      }
      const expiresIn = typeof res?.expires_in === 'number' && Number.isFinite(res.expires_in)
        ? res.expires_in
        : 300;
      const ttlSec = expiresIn > 60 ? expiresIn - 60 : Math.max(0, Math.floor(expiresIn / 2));
      this.m2mToken = accessToken;
      this.m2mExpiresAt = Date.now() + ttlSec * 1000;
      return accessToken;
    })();

    this.inFlightM2mToken = request;
    try {
      return await request;
    } finally {
      if (this.inFlightM2mToken === request) {
        this.inFlightM2mToken = null;
      }
    }
  }

  /**
   * 通过 LecSSO Management API 回查用户在当前组织的实时角色（60 秒缓存 + 并发单飞去重）。
   * - 422（organization.require_membership）表示已移出组织，返回 not_member 并缓存；
   * - 401 时清空 M2M 令牌并重试一次；
   * - 其他网络或 5xx 异常仅降级返回 unavailable（不写负缓存），确保普通打卡可用且管理接口 fail-closed。
   */
  private async lookupLegacyPunchOrgRoles(userId: string): Promise<OrgRoleLookupResult> {
    const orgId = this.cfg.ssoOrgId;
    const cacheKey = `${orgId}:${userId}`;
    const now = Date.now();
    const cached = this.orgRolesCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      if (cached.result.status === 'resolved') {
        return { status: 'resolved', roles: [...cached.result.roles] };
      }
      return { status: 'not_member' };
    }

    if (this.m2mBackoffUntil > now) {
      return { status: 'unavailable' };
    }

    const existing = this.inFlightOrgRoles.get(cacheKey);
    if (existing) {
      const result = await existing;
      if (result.status === 'resolved') {
        return { status: 'resolved', roles: [...result.roles] };
      }
      return result;
    }

    const request = (async (): Promise<OrgRoleLookupResult> => {
      try {
        const url =
          `${this.cfg.ssoEndpoint}/api/organizations/${encodeURIComponent(orgId)}` +
          `/users/${encodeURIComponent(userId)}/roles?page=1&page_size=100`;
        let token = await this.fetchM2mToken(false);
        let resp = await fetch(url, {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(M2M_HTTP_TIMEOUT_MS),
        });
        if (resp.status === 401) {
          await resp.body?.cancel().catch(() => undefined);
          if (this.m2mToken === token) {
            this.m2mToken = '';
            this.m2mExpiresAt = 0;
          }
          token = await this.fetchM2mToken(this.m2mToken === '');
          resp = await fetch(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: AbortSignal.timeout(M2M_HTTP_TIMEOUT_MS),
          });
        }
        if (resp.status === 422) {
          const errBody = (await resp.json().catch(() => null)) as { code?: unknown } | null;
          if (errBody?.code === 'organization.require_membership') {
            this.cacheOrgRoles(cacheKey, { status: 'not_member' });
            return { status: 'not_member' };
          }
          this.logger.warn('回查旧 LecPunch JWT 组织角色返回非成员校验类 HTTP 422');
          return { status: 'unavailable' };
        }
        if (resp.status === 429) {
          const retryAfterMs = parseRetryAfterMs(resp.headers.get('retry-after'));
          this.m2mBackoffUntil = Math.max(this.m2mBackoffUntil, Date.now() + retryAfterMs);
          await resp.body?.cancel().catch(() => undefined);
          this.logger.warn(`回查旧 LecPunch JWT 组织角色触发限流（HTTP 429），退避 ${retryAfterMs}ms`);
          return { status: 'unavailable' };
        }
        if (!resp.ok) {
          await resp.body?.cancel().catch(() => undefined);
          this.logger.warn(`回查旧 LecPunch JWT 组织角色失败（HTTP ${resp.status}）`);
          return { status: 'unavailable' };
        }
        const payload = (await resp.json().catch(() => null)) as unknown;
        const normalized = normalizeOrgRoles(payload, orgId);
        if (!normalized) {
          this.logger.warn('回查旧 LecPunch JWT 组织角色返回非数组载荷');
          return { status: 'unavailable' };
        }
        const resolved: OrgRoleLookupResult = { status: 'resolved', roles: normalized };
        this.cacheOrgRoles(cacheKey, resolved);
        return resolved;
      } catch (err: unknown) {
        this.logger.warn(
          `回查旧 LecPunch JWT 组织角色异常: ${err instanceof Error ? err.message : String(err)}`,
        );
        return { status: 'unavailable' };
      }
    })();

    this.inFlightOrgRoles.set(cacheKey, request);
    try {
      const result = await request;
      if (result.status === 'resolved') {
        return { status: 'resolved', roles: [...result.roles] };
      }
      return result;
    } finally {
      if (this.inFlightOrgRoles.get(cacheKey) === request) {
        this.inFlightOrgRoles.delete(cacheKey);
      }
    }
  }

  private cacheOrgRoles(
    cacheKey: string,
    result: Exclude<OrgRoleLookupResult, { status: 'unavailable' }>,
  ): void {
    if (this.orgRolesCache.size > 2000) {
      this.orgRolesCache.clear();
    }
    const stored: Exclude<OrgRoleLookupResult, { status: 'unavailable' }> =
      result.status === 'resolved'
        ? { status: 'resolved', roles: [...result.roles] }
        : { status: 'not_member' };
    this.orgRolesCache.set(cacheKey, {
      result: stored,
      expiresAt: Date.now() + ORG_ROLE_CACHE_TTL_MS,
    });
  }

  private async verifyOpaqueViaUserinfo(token: string, requireOrbitRead = false): Promise<AuthUser> {
    const cacheKey = createHash('sha256').update(token).digest('hex');
    const now = Date.now();
    const cached = this.opaqueCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      if (requireOrbitRead && cached.missingCliOrbitRead) {
        throw new ForbiddenException('缺少 orbit:read 权限');
      }
      return cloneAuthUser(cached.user, cached.preserveRosterRoles);
    }

    const resp = await fetch(`${this.cfg.ssoIssuer}/me`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8_000),
    }).catch((err: unknown) => {
      throw new UnauthorizedException(
        `访问 LecSSO userinfo 失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    });

    if (!resp.ok) {
      throw new UnauthorizedException(`LecSSO 令牌无效或已过期（HTTP ${resp.status}）`);
    }

    const payload = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
    const sub = typeof payload?.sub === 'string' ? payload.sub : '';
    if (!payload || !sub) {
      throw new UnauthorizedException('userinfo 缺少 sub');
    }

    // 通过不透明令牌登录的公共客户端也必须满足相同的资源受众与 orbit:read 限制。
    const isCli = isCliClient(payload.client_id, this.cfg);
    const isOrbitResource = isCli
      ? verifyResourceAudience(payload.aud, payload.client_id, this.cfg)
      : false;
    const scopeStr = typeof payload.scope === 'string' ? payload.scope : '';
    const missingCliOrbitRead =
      isCli && isOrbitResource && !scopeStr.split(/\s+/).includes('orbit:read');

    const orgId = typeof payload.organization_id === 'string' ? payload.organization_id : '';
    const orgs = extractStringArray(payload.organizations);
    if (orgId && !orgs.includes(orgId)) {
      orgs.push(orgId);
    }
    const roles = extractStringArray(payload.organization_roles);
    const preserveRosterRoles = !Array.isArray(payload.organization_roles) ||
      roles.length !== payload.organization_roles.length;
    const isStudio = isStudioMembership(payload.organization_id, orgs, this.cfg.ssoOrgId);
    const unambiguousOrg = orgId === this.cfg.ssoOrgId || orgs.length === 1;
    const isCaptain = isStudio && isCaptainRole(roles, this.cfg.ssoOrgId, true, unambiguousOrg);
    const username = typeof payload?.username === 'string' ? payload.username : '';
    const name = typeof payload?.name === 'string' ? payload.name : '';
    const avatar = typeof payload?.picture === 'string' ? payload.picture : '';

    const user: AuthUser = {
      userId: sub,
      username,
      displayName: name || username,
      avatar,
      organizations: orgs,
      roles,
      permissions: orbitPermissions(payload, this.cfg, 'userinfo'),
      isStudio,
      isCaptain,
      isTestAccount: isTestAccountIdentity({
        userId: sub,
        username,
        customData: payload?.custom_data,
        configuredIds: this.cfg.testAccountIdentifiers,
      }),
    };

    if (this.opaqueCache.size > 2000) {
      this.opaqueCache.clear();
    }
    this.opaqueCache.set(cacheKey, {
      user,
      preserveRosterRoles,
      missingCliOrbitRead,
      expiresAt: now + 60_000,
    });
    if (requireOrbitRead && missingCliOrbitRead) {
      throw new ForbiddenException('缺少 orbit:read 权限');
    }
    return cloneAuthUser(user, preserveRosterRoles);
  }
}
