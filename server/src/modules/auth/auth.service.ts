/**
 * LecSSO 认证服务：
 * - JWT 令牌使用 jose 远程 JWKS 验签（自动缓存与轮换）；
 * - Opaque 令牌经 LecSSO /me userinfo 校验并缓存 60 秒；
 * - 与原 Go 版 internal/auth/jwks.go 保持完全一致的身份提取与队长角色判定规则。
 */
import { createHash } from 'node:crypto';
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { PlatformPermission, type AuthUser } from './auth.types.js';

interface CachedOpaqueEntry {
  user: AuthUser;
  expiresAt: number;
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

const rolePermissions = new Map<string, PlatformPermission[]>([
  ['studio-admin', [PlatformPermission.CapsuleRead, PlatformPermission.CapsulePublish, PlatformPermission.CapsuleRollback]],
  ['release-ops', [PlatformPermission.CapsuleRead, PlatformPermission.CapsulePublish, PlatformPermission.CapsuleRollback]],
  ['maintainer', [PlatformPermission.CapsuleRead, PlatformPermission.CapsulePublish]],
]);

/** 仅提取能归属目标组织的授权。多组织且未指定当前组织时必须带组织前缀。 */
export function platformPermissions(
  claims: Record<string, unknown>, cfg: AppConfig, source: 'jwt' | 'userinfo',
): PlatformPermission[] {
  const { ssoOrgId: org, orbitApiResource: resource } = cfg;
  if (source === 'jwt' || claims.aud !== undefined) {
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!resource || !audiences.every(value => typeof value === 'string') || !audiences.includes(resource)) return [];
  }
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
  if (source === 'userinfo' && current === org) {
    for (const value of extractStringArray(claims.permissions)) granted.add(scoped(value));
  }
  const roles = typeof claims.organization_roles === 'string'
    ? claims.organization_roles.split(/\s+/)
    : extractStringArray(claims.organization_roles);
  for (const role of roles) {
    for (const permission of rolePermissions.get(scoped(role)) ?? []) granted.add(permission);
  }
  return Object.values(PlatformPermission).filter(permission => granted.has(permission));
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
  async verifyToken(rawToken: string): Promise<AuthUser> {
    const token = rawToken.trim();
    if (!token) {
      throw new UnauthorizedException('缺少认证令牌');
    }
    if (token.split('.').length === 3) {
      return this.verifyJwt(token);
    }
    return this.verifyOpaqueViaUserinfo(token);
  }

  private async verifyJwt(token: string): Promise<AuthUser> {
    try {
      const { payload } = await jwtVerify(token, this.getJwks(), {
        issuer: this.cfg.ssoIssuer,
      });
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
        permissions: platformPermissions(payload, this.cfg, 'jwt'),
        isStudio: orgId === this.cfg.ssoOrgId || orgs.includes(this.cfg.ssoOrgId),
        isCaptain,
        isTestAccount,
      };
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      throw new UnauthorizedException('JWT 验签失败或已过期');
    }
  }

  private async verifyOpaqueViaUserinfo(token: string): Promise<AuthUser> {
    const cacheKey = createHash('sha256').update(token).digest('hex');
    const now = Date.now();
    const cached = this.opaqueCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return structuredClone(cached.user);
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

    const orgs = extractStringArray(payload.organizations);
    if (typeof payload.organization_id === 'string' && !orgs.includes(payload.organization_id)) {
      orgs.push(payload.organization_id);
    }
    const roles = extractStringArray(payload?.organization_roles);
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
      permissions: platformPermissions(payload, this.cfg, 'userinfo'),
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
    this.opaqueCache.set(cacheKey, { user, expiresAt: now + 60_000 });
    return structuredClone(user);
  }
}
