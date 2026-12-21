import { InviteCodeState, StudioRole } from '../../../src/shared/business-enums';
/**
 * LecSSO 桌面原生认证服务：
 * 1. 默认在主进程走 OIDC PKCE + Logto RFC 0004 Experience API v2，支持 Orbit 100% 原生 Liquid Glass 登录弹窗；
 * 2. 登录完成后将 sso.lecspace.top 的服务端会话 Cookie 同步写入 Electron 共享分区，
 *    让内嵌 LecDoc 零二次登录直接进入工作区；
 * 3. 同时提供系统浏览器 OAuth 登录；
 * 4. Stage 2 全机授权模式使用独立 OIDC Opaque Token 调用 /api/lec/orbit-auth/*。
 */
import { BrowserWindow, powerMonitor, session, shell, type Session } from 'electron';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import { hostname } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { getOrbitEndpoints } from '../../../src/shared/env';
import { canManageStudioInvites, OrbitPermission } from '../../../src/shared/permissions';
import { hasStudioRole } from '../../../src/shared/studioRole';
import type {
  AccountActionResult,
  AuthState,
  AuthUserProfile,
  ChangePasswordInput,
  ExternalSignInOptions,
  MfaVerifyInput,
  OrbitChallengeDetail,
  PasswordSignInInput,
  SignInStepResult,
  SocialConnectionItem,
  SocialConnectionsResult,
  CreateStudioInvite,
  StudioInvite,
  StudioMemberCard,
  StudioMembersResult,
} from '../../../src/shared/ipc';
import type { ConfigStore } from '../../storage/configStore';
import { isDeviceCredential, isDeviceId, type DeviceSessionRecord, type DeviceSessionStore } from '../../storage/deviceSessionStore';
import type { SecretStore } from '../../storage/secretStore';

import { ORBIT_SHARED_PARTITION, MEMORY_SHARED_PARTITION, DEVICE_SESSION_PATH, EXTERNAL_CANCELLED, EXPERIENCE_CANCELLED, OidcDiscovery, TokenResponse, OAuthTokenError, ParsedSetCookie, PendingExperienceFlow, CachedToken, DEFAULT_SCOPE, REFRESH_SECRET_KEY, TokenSlot, ApiTokenTarget, normalizeTokenSlot, studioInviteSchema, studioInviteListSchema, decodeJwtPayload, isProviderSubject, parseSetCookieHeaders, cookieHeaderFromMap, ORBIT_PERMISSION_SET } from './types';
import type { AuthHost } from './types';

export const tokensRepo = {
  async getDiscovery(this: AuthHost): Promise<OidcDiscovery> {
    if (!this.discoveryPromise) {
      const cfg = getOrbitEndpoints();
      this.discoveryPromise = fetch(`${cfg.ssoEndpoint}/oidc/.well-known/openid-configuration`, {
        signal: AbortSignal.timeout(12_000),
      })
        .then(async (res) => {
          if (!res.ok) throw new Error(`读取 LecSSO 元数据失败（HTTP ${res.status}）`);
          return (await res.json()) as OidcDiscovery;
        })
        .catch((err) => {
          this.discoveryPromise = null;
          throw err;
        });
    }
    return this.discoveryPromise;
  },

  async requestToken(
    this: AuthHost,
    tokenEndpoint: string,
    params: Record<string, string>,
  ): Promise<TokenResponse> {
    const body = new URLSearchParams(params);
    const res = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) {
      const detail: { error?: string; error_description?: string } | null =
        res.status === 400 ? await res.json().catch(() => null) : null;
      throw new OAuthTokenError(res.status, detail?.error, detail?.error_description);
    }
    const tokens: TokenResponse | null = await res.json();
    if (!tokens || typeof tokens.access_token !== 'string' || !tokens.access_token ||
      typeof tokens.expires_in !== 'number' || !Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0) {
      throw new Error('LecSSO 返回的访问令牌无效。');
    }
    return tokens;
  },

  async getApiToken(
    this: AuthHost,
    target: ApiTokenTarget,
    options?: { forceRefresh?: boolean },
  ): Promise<string | null> {
    const slot = normalizeTokenSlot(target);
    const epoch = this.authEpoch;
    const cached = this.tokenCache.get(slot);
    if (!options?.forceRefresh && cached && cached.expiresAt > Date.now()) {
      return cached.accessToken;
    }

    const run = async (): Promise<string | null> => {
      if (this.authEpoch !== epoch) return null;
      // 进入串行锁后再次查缓存，避免并发请求重复消费同一个轮换中的 refresh_token
      const rechecked = this.tokenCache.get(slot);
      if (!options?.forceRefresh && rechecked && rechecked.expiresAt > Date.now()) {
        return rechecked.accessToken;
      }

      const device = this.deviceRecord;
      if (device && this.restoreStatus === 'invalid') return null;
      const refreshToken = device?.deviceCredential ?? this.nativeRefreshToken;
      if (!refreshToken) return null;

      try {
        const cfg = getOrbitEndpoints();
        const discovery = await this.getDiscovery();
        if (this.authEpoch !== epoch) return null;
        const params: Record<string, string> = {
          grant_type: 'refresh_token',
          client_id: cfg.ssoClientId,
          refresh_token: refreshToken,
        };
        if (device) params.orbit_device_id = device.deviceId;
        if (slot === 'orbit') {
          params.resource = cfg.orbitApiResource;
          params.organization_id = cfg.ssoOrganizationId;
        }
        const request = this.requestToken(discovery.token_endpoint, params);
        const rotation = device ? { deviceId: device.deviceId, request } : null;
        if (rotation) this.deviceRefresh = rotation;
        let tokens: TokenResponse;
        try {
          tokens = await request;
        } finally {
          if (rotation && this.deviceRefresh === rotation) this.deviceRefresh = null;
        }
        if (this.authEpoch !== epoch) return null;

        let stateChanged = false;
        if (device) {
          if (!isDeviceCredential(tokens.device_credential)) throw new Error('LecSSO 未返回新的设备登录凭据。');
          const rotated = { ...device, deviceCredential: tokens.device_credential };
          this.deviceRecord = rotated;
          if (this.deviceDisk === 'saved') {
            try {
              this.deviceStore?.write(rotated);
            } catch {
              this.notice = this.clearDeviceLogin() ? 'save-failed' : 'local-clear-failed';
              stateChanged = true;
            }
          }
          if (!this.profile && tokens.id_token) this.setProfileFromClaims(tokens.id_token, discovery.issuer);
        } else if (tokens.refresh_token) {
          this.nativeRefreshToken = tokens.refresh_token;
          if (this.nativePersisted) {
            try {
              this.secrets.setRefreshToken(REFRESH_SECRET_KEY, tokens.refresh_token);
            } catch {
              this.secureAvailable = false;
              this.notice = this.clearNativeLogin() ? 'save-failed' : 'local-clear-failed';
              stateChanged = true;
            }
          }
        }
        this.cacheToken(slot, tokens);
        if (device && (this.profile || this.restoreFlight?.epoch !== epoch)) {
          stateChanged = this.updateDeviceRestoreStatus() || stateChanged;
        }
        if (stateChanged && this.restoreFlight?.epoch !== epoch) this.emit(this.getState());
        return this.authEpoch === epoch ? tokens.access_token : null;
      } catch (err) {
        if (this.authEpoch !== epoch) return null;
        const invalidGrant = err instanceof OAuthTokenError && err.status === 400 && err.code === 'invalid_grant';
        const staleOrbitGrant =
          slot === 'orbit' &&
          err instanceof OAuthTokenError &&
          err.status === 400 &&
          (err.code === 'invalid_target' || err.code === 'invalid_scope');
        if (invalidGrant && device && [
          'orbit_device_session_revoked', 'orbit_device_session_expired', 'orbit_device_session_ended',
        ].includes(err.description ?? '')) {
          this.deviceRecord = null;
          this.restoreStatus = 'ended';
          if (!this.clearDeviceLogin()) this.notice = 'local-clear-failed';
        } else if (invalidGrant && device && err.description === 'orbit_device_credential_invalid') {
          this.deviceRecord = null;
          this.restoreStatus = 'invalid';
          if (!this.clearDeviceLogin()) this.notice = 'local-clear-failed';
        } else if (staleOrbitGrant && device) {
          this.deviceRecord = null;
          this.restoreStatus = 'ended';
          if (!this.clearDeviceLogin()) this.notice = 'local-clear-failed';
          void this.revokeDevice(device).catch(() => undefined);
        } else if ((invalidGrant || staleOrbitGrant) && !device) {
          const staleNativeToken = staleOrbitGrant ? this.nativeRefreshToken : null;
          this.nativeRefreshToken = null;
          if (!this.clearNativeLogin()) this.notice = 'local-clear-failed';
          if (staleNativeToken) void this.revokeNativeRefreshToken(staleNativeToken);
        } else {
          if (device && !this.getState().authenticated) {
            this.restoreStatus = 'unavailable';
            if (this.restoreFlight?.epoch !== epoch) this.emit(this.getState());
          }
          return null;
        }
        const endedEpoch = this.advanceSession();
        this.tokenCache.clear();
        this.sessionPermissions = null;
        this.profile = null;
        const profileCleared = this.persistProfile(null);
        const cookiesCleared = await this.queueCookieClear();
        if (this.authEpoch === endedEpoch) {
          if (!profileCleared || !cookiesCleared) this.notice = 'local-clear-failed';
          this.emit(this.getState());
        }
        return null;
      }
    };

    const next = this.refreshChain.then(run, run);
    this.refreshChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  },

  cacheToken(this: AuthHost, slot: TokenSlot, tokens: TokenResponse): void {
    const expiresAt = Date.now() + Math.max(0, tokens.expires_in - Math.min(60, tokens.expires_in / 2)) * 1000;
    this.tokenCache.set(slot, { accessToken: tokens.access_token, expiresAt });
    if (slot === 'orbit' && this.sessionPermissions?.orbitToken !== tokens.access_token) {
      this.sessionPermissions = null;
    }
  },

  setProfileFromClaims(this: AuthHost, idToken: string | undefined, issuer: string): void {
    const idClaims = idToken ? decodeJwtPayload(idToken) : {};
    if (this.deviceRecord && !isProviderSubject(idClaims?.sub)) return;
    const cfg = getOrbitEndpoints();
    this.profile = {
      issuer: String(idClaims.iss ?? issuer),
      subject: String(idClaims.sub ?? ''),
      username: typeof idClaims.username === 'string' ? idClaims.username : undefined,
      name: typeof idClaims.name === 'string' ? idClaims.name : undefined,
      avatar: typeof idClaims.picture === 'string' ? idClaims.picture : undefined,
      organizations: Array.isArray(idClaims.organizations)
        ? idClaims.organizations.map(String)
        : [cfg.ssoOrganizationId],
      organizationRoles: Array.isArray(idClaims.organization_roles)
        ? idClaims.organization_roles.map(String)
        : [],
    };
    this.persistProfile(this.profile);
  },

  async refreshUserProfile(this: AuthHost, accessToken: string, expectedEpoch?: number): Promise<void> {
    const epoch = expectedEpoch ?? this.authEpoch;
    const discovery = await this.getDiscovery();
    if (!discovery.userinfo_endpoint || this.authEpoch !== epoch) return;
    const res = await fetch(discovery.userinfo_endpoint, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok || this.authEpoch !== epoch) return;
    const data = (await res.json()) as Record<string, unknown>;
    if (this.authEpoch !== epoch) return;
    if (this.deviceRecord && !isProviderSubject(data?.sub)) return;
    const cfg = getOrbitEndpoints();
    this.profile = {
      issuer: this.profile?.issuer ?? discovery.issuer,
      subject: String(data.sub ?? this.profile?.subject ?? ''),
      username: typeof data.username === 'string' ? data.username : this.profile?.username,
      name: typeof data.name === 'string' ? data.name : this.profile?.name,
      avatar: typeof data.picture === 'string' ? data.picture : this.profile?.avatar,
      organizations: Array.isArray(data.organizations)
        ? data.organizations.map(String)
        : this.profile?.organizations ?? [cfg.ssoOrganizationId],
      organizationRoles: Array.isArray(data.organization_roles)
        ? data.organization_roles.map(String)
        : this.profile?.organizationRoles ?? [],
    };
    this.persistProfile(this.profile);
  },

  async enrollDevice(this: AuthHost, clientId: string, refreshToken: string): Promise<DeviceSessionRecord> {
    const deviceName = hostname().replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 128) || 'Orbit Desktop';
    const res = await fetch(`${getOrbitEndpoints().ssoEndpoint}${DEVICE_SESSION_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId, refreshToken, deviceName }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new Error(`保存设备登录失败（HTTP ${res.status}）`);
    const data: { deviceId?: unknown; deviceCredential?: unknown } | null = await res.json();
    if (!isDeviceId(data?.deviceId) || !isDeviceCredential(data?.deviceCredential)) {
      throw new Error('LecSSO 返回的设备登录凭据无效。');
    }
    return { version: 1, deviceId: data.deviceId, deviceCredential: data.deviceCredential };
  },

  async revokeDevice(
    this: AuthHost,
    { deviceId, deviceCredential }: DeviceSessionRecord,
    rotation?: Promise<TokenResponse>,
  ): Promise<void> {
    // A rotation which arrived after invalidation may be used only for revocation.
    const late = await rotation?.catch(() => null);
    if (isDeviceCredential(late?.device_credential)) deviceCredential = late.device_credential;
    const res = await fetch(`${getOrbitEndpoints().ssoEndpoint}${DEVICE_SESSION_PATH}/${deviceId}/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceCredential }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error(`撤销设备登录失败（HTTP ${res.status}）`);
  },

  async revokeNativeRefreshToken(this: AuthHost, nativeToken: string): Promise<void> {
    try {
      const discovery = await this.getDiscovery();
      if (!discovery.revocation_endpoint) return;
      await fetch(discovery.revocation_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: getOrbitEndpoints().ssoClientId,
          token: nativeToken,
        }).toString(),
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      // 远端吊销失败不阻塞本地会话清理
    }
  },
};

export type TokensRepo = typeof tokensRepo;
