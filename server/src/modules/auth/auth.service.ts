/**
 * LecSSO 认证服务：
 * - JWT 令牌使用 jose 远程 JWKS 验签（自动缓存与轮换）；
 * - Opaque 令牌经 LecSSO /me userinfo 校验并缓存 60 秒；
 * - 与原 Go 版 internal/auth/jwks.go 保持完全一致的身份提取与队长角色判定规则。
 */
import { createHash } from 'node:crypto';
import { ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { isCapsulePermission, OrbitPermission, type PlatformPermission, PRESERVE_ROSTER_ROLES, type AuthUser } from './auth.types.js';

interface CachedOpaqueEntry {
  user: AuthUser;
  preserveRosterRoles: boolean;
  expiresAt: number;
}

function cloneAuthUser(user: AuthUser, preserveRosterRoles: boolean): AuthUser {
  // structuredClone 会丢弃 Symbol 属性，返回前恢复花名册同步标记。
  return { ...structuredClone(user), [PRESERVE_ROSTER_ROLES]: preserveRosterRoles };
}

/** 判定组织角色列表中是否包含队长/管理员角色。 */
export function isCaptainRole(roles: string[], orgId: string, allowAdmin = true): boolean {
  for (const raw of roles) {
    const value = raw.trim();
    const idx = value.lastIndexOf(':');
    if (idx >= 0 && value.slice(0, idx) !== orgId) continue;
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
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
  private readonly opaqueCache = new Map<string, CachedOpaqueEntry>();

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
    return this.verifyOpaqueViaUserinfo(token);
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
      const isCaptain =
        isCaptainRole(roles, this.cfg.ssoOrgId) || ` ${scopeStr} `.includes(' studio:admin:access ');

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
        organizations: orgs,
        roles,
        // 明确声明空数组表示卸任，缺失或无法完整解析时保留库内角色。
        [PRESERVE_ROSTER_ROLES]: !Array.isArray(payload.organization_roles) ||
          roles.length !== payload.organization_roles.length,
        permissions: orbitPermissions(payload, this.cfg, 'jwt'),
        isStudio: orgId === this.cfg.ssoOrgId || orgs.includes(this.cfg.ssoOrgId),
        isCaptain,
        isTestAccount,
      };
    } catch (err) {
      if (err instanceof UnauthorizedException || err instanceof ForbiddenException) throw err;
      throw new UnauthorizedException('JWT 验签失败或已过期');
    }
  }

  private async verifyOpaqueViaUserinfo(token: string): Promise<AuthUser> {
    const cacheKey = createHash('sha256').update(token).digest('hex');
    const now = Date.now();
    const cached = this.opaqueCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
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

    // 通过不透明令牌登录的公共客户端也必须满足相同的资源受众限制。
    if (isCliClient(payload.client_id, this.cfg)) {
      verifyResourceAudience(payload.aud, payload.client_id, this.cfg);
    }
    const orgs = extractStringArray(payload.organizations);
    if (typeof payload.organization_id === 'string' && !orgs.includes(payload.organization_id)) {
      orgs.push(payload.organization_id);
    }
    const roles = extractStringArray(payload.organization_roles);
    const preserveRosterRoles = !Array.isArray(payload.organization_roles) ||
      roles.length !== payload.organization_roles.length;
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
      isStudio: orgs.includes(this.cfg.ssoOrgId),
      isCaptain: isCaptainRole(roles, this.cfg.ssoOrgId),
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
    this.opaqueCache.set(cacheKey, { user, preserveRosterRoles, expiresAt: now + 60_000 });
    return cloneAuthUser(user, preserveRosterRoles);
  }
}
