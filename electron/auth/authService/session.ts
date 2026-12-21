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

export const sessionRepo = {
  persistProfile(this: AuthHost, profile: AuthUserProfile | null, handleOverride?: string): boolean {
    if (!this.configStore) return true;
    const patch: { cachedProfile: AuthUserProfile | null; lastLoginHandle?: string } = {
      cachedProfile: profile,
    };
    const nextHandle = handleOverride || profile?.username;
    if (nextHandle) {
      patch.lastLoginHandle = nextHandle;
    }
    try {
      this.configStore.update(patch);
      return true;
    } catch {
      return false;
    }
  },

  setIgnoreLegacyLogin(this: AuthHost, ignore: boolean): boolean {
    if (this.ignoreLegacyLogin === ignore) return true;
    try {
      if (!this.configStore) return false;
      this.configStore.update({ ignoreUnreadableSavedLogin: ignore });
      this.ignoreLegacyLogin = ignore;
      return true;
    } catch {
      return false;
    }
  },

  clearNativeLogin(this: AuthHost): boolean {
    this.nativePersisted = false;
    try {
      this.secrets.deleteRefreshToken?.(REFRESH_SECRET_KEY);
      return this.setIgnoreLegacyLogin(false);
    } catch {
      // An unreadable encrypted file belongs to the OS keyring. Leave the original untouched.
      this.secureAvailable = false;
      return this.setIgnoreLegacyLogin(true);
    }
  },

  setIgnoreSavedDeviceLogin(this: AuthHost, ignore: boolean): boolean {
    try {
      if ((this.configStore?.get().ignoreSavedDeviceLogin === true) === ignore) return true;
      if (!this.configStore) return false;
      this.configStore.update({ ignoreSavedDeviceLogin: ignore });
      return true;
    } catch {
      return false;
    }
  },

  clearDeviceLogin(this: AuthHost): boolean {
    if (this.deviceDisk !== 'absent') {
      if (!this.deviceStore) return false;
      try {
        this.deviceStore.clear();
        this.deviceDisk = 'absent';
      } catch {
        this.deviceDisk = 'unusable';
        // Do not allow the undeleted credential to sign the user back in on restart.
        this.setIgnoreSavedDeviceLogin(true);
        return false;
      }
    }
    return this.setIgnoreSavedDeviceLogin(false);
  },

  startKeepAlive(this: AuthHost): void {
    if (!this.keepAliveTimer) {
      this.keepAliveTimer = setInterval(() => {
        void this.silentRefreshSession();
      }, 4 * 60 * 60 * 1000);
    }
    if (!this.resumeHandler && powerMonitor) {
      this.resumeHandler = () => {
        void this.silentRefreshSession();
      };
      powerMonitor.on('resume', this.resumeHandler);
    }
  },

  dispose(this: AuthHost): void {
    this.authEpoch += 1;
    this.signInAttempt += 1;
    this.sessionPermissions = null;
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.resumeHandler && powerMonitor) {
      powerMonitor.removeListener('resume', this.resumeHandler);
      this.resumeHandler = null;
    }
    this.pendingExternalCancel?.();
    this.cleanupPendingFlow();
  },

  async silentRefreshSession(this: AuthHost): Promise<void> {
    if (!this.nativeRefreshToken && (!this.deviceRecord || this.restoreStatus === 'invalid')) return;
    if (this.deviceRecord && !this.getState().authenticated) {
      await this.restoreSession();
      return;
    }
    const epoch = this.authEpoch;
    const token = await this.getApiToken('sso', { forceRefresh: true });
    if (token && this.authEpoch === epoch) {
      await this.refreshUserProfile(token, epoch).catch(() => undefined);
      if (this.authEpoch === epoch) {
        // 角色或资料刷新后失效旧 Orbit JWT 缓存，确保渲染层随后换取最新权限点与角色徽标保持同步。
        this.tokenCache.delete('orbit');
        this.sessionPermissions = null;
        this.emit(this.getState());
      }
    }
  },

  getSharedSession(this: AuthHost): Session {
    return this.sharedSession ??= session.fromPartition(this.partition);
  },

  isDeviceMode(this: AuthHost): boolean {
    return this.deviceRecord !== null;
  },

  canAutoBridgeDocSignIn(this: AuthHost): boolean {
    return !this.isDeviceMode() && (this.partition !== ORBIT_SHARED_PARTITION || this.nativePersisted);
  },

  canRememberDevice(this: AuthHost): boolean {
    return Boolean(this.deviceStore && !this.secureAvailable);
  },

  onStateChanged(this: AuthHost, listener: (state: AuthState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  },

  emit(this: AuthHost, state: AuthState): void {
    for (const listener of this.listeners) {
      listener(state);
    }
  },

  isSameSession(this: AuthHost, epoch: number, subject: string | undefined): boolean {
    return this.authEpoch === epoch && this.profile?.subject === subject;
  },

  getValidSessionPermissions(
    this: AuthHost,
    epoch: number,
    subject: string | undefined,
    expectedOrbitToken?: string,
  ): OrbitPermission[] | undefined {
    const snapshot = this.sessionPermissions;
    if (!snapshot || !subject || snapshot.epoch !== epoch || snapshot.subject !== subject) {
      return undefined;
    }
    const now = Date.now();
    if (snapshot.expiresAt <= now) {
      this.sessionPermissions = null;
      return undefined;
    }
    const cachedOrbit = this.tokenCache.get('orbit');
    if (cachedOrbit) {
      if (cachedOrbit.expiresAt <= now || cachedOrbit.accessToken !== snapshot.orbitToken) {
        this.sessionPermissions = null;
        return undefined;
      }
    }
    if (expectedOrbitToken !== undefined && snapshot.orbitToken !== expectedOrbitToken) {
      return undefined;
    }
    return [...snapshot.permissions];
  },

  getState(this: AuthHost): AuthState {
    const cfg = getOrbitEndpoints();
    const hasToken = Boolean(this.nativeRefreshToken) ||
      [...this.tokenCache.values()].some(({ expiresAt }) => expiresAt > Date.now());
    const orgs = this.profile?.organizations ?? [];
    const roles = this.profile?.organizationRoles ?? [];
    const isStudioMember = orgs.includes(cfg.ssoOrganizationId);
    // Logto organization_roles 格式为 "<orgId>:<roleName>"，精确区分 captain 与 senior-captain
    const isAdmin = hasStudioRole(roles, cfg.ssoOrganizationId, [StudioRole.Captain, StudioRole.Admin, StudioRole.LegacyCaptain]);
    const verifiedPermissions = this.getValidSessionPermissions(this.authEpoch, this.profile?.subject);
    return {
      authenticated: hasToken && (!this.deviceRecord || isProviderSubject(this.profile?.subject)),
      profile: this.profile,
      isStudioMember,
      isAdmin,
      ...(verifiedPermissions !== undefined ? { permissions: verifiedPermissions } : {}),
      canRememberDevice: this.canRememberDevice(),
      restoreStatus: this.restoreStatus,
      notice: this.notice,
    };
  },

  updateDeviceRestoreStatus(this: AuthHost): boolean {
    if (!this.deviceRecord) return false;
    const status = this.getState().authenticated ? undefined : 'unavailable';
    if (this.restoreStatus === status) return false;
    this.restoreStatus = status;
    return true;
  },

  restoreSession(this: AuthHost): Promise<AuthState> {
    this.startKeepAlive();
    const epoch = this.authEpoch;
    if (this.restoreFlight?.epoch === epoch) return this.restoreFlight.promise;
    const promise = Promise.resolve().then(async () => {
      if (this.authEpoch !== epoch || this.restoreStatus === 'invalid') return this.getState();
      if (this.restoreStatus === 'legacy-unreadable' && !this.ignoreLegacyLogin &&
        (this.secrets.isAvailable?.() ?? true)) {
        try {
          this.nativeRefreshToken = this.secrets.getRefreshToken(REFRESH_SECRET_KEY);
          this.nativePersisted = Boolean(this.nativeRefreshToken);
          if (this.nativePersisted) this.profile = this.configStore?.get().cachedProfile ?? null;
          this.secureAvailable = true;
          this.restoreStatus = undefined;
        } catch {
          // The keyring may still be locked; keep the original file and retry status.
        }
      }
      if (this.deviceRecord && this.restoreStatus === 'unavailable') {
        this.restoreStatus = 'restoring';
        this.emit(this.getState());
      }
      const token = await this.getApiToken('sso');
      if (token && this.authEpoch === epoch) {
        await this.refreshUserProfile(token, epoch).catch(() => undefined);
      }
      if (this.authEpoch === epoch) this.updateDeviceRestoreStatus();
      const state = this.getState();
      if (this.authEpoch === epoch) this.emit(state);
      return state;
    }).finally(() => {
      if (this.restoreFlight?.promise === promise) this.restoreFlight = null;
    });
    this.restoreFlight = { epoch, promise };
    return promise;
  },

  queueCookieClear(this: AuthHost): Promise<boolean> {
    const clear = this.cookieChain.catch(() => undefined).then(async () => {
      let ok = true;
      try {
        await this.beforeClearCookies?.();
      } catch {
        ok = false;
      }
      try {
        await this.getSharedSession().clearStorageData({ storages: ['cookies'] });
      } catch {
        ok = false;
      }
      return ok;
    });
    this.cookieChain = clear;
    return clear;
  },

  async syncCookiesToSharedSession(this: AuthHost, cookies: Map<string, ParsedSetCookie>, epoch: number): Promise<void> {
    const cfg = getOrbitEndpoints();
    const ses = this.getSharedSession();
    const secure = cfg.ssoEndpoint.startsWith('https://');
    const defaultExp = Math.floor(Date.now() / 1000) + 14 * 24 * 3600;
    for (const cookie of cookies.values()) {
      if (this.authEpoch !== epoch) return;
      // 仅同步 LecSSO 会话 Cookie（_session / _session.sig 等），避免写入 Orbit 专属 _logto 或临时 _interaction
      if (!cookie.value || (cookie.name !== '_session' && !cookie.name.startsWith('_session.'))) {
        continue;
      }
      await ses.cookies
        .set({
          url: cfg.ssoEndpoint,
          name: cookie.name,
          value: cookie.value,
          path: cookie.path || '/',
          secure: cookie.secure ?? secure,
          httpOnly: cookie.httpOnly ?? true,
          sameSite: cookie.sameSite ?? 'lax',
          expirationDate: cookie.expirationDate ?? defaultExp,
        })
        .catch(() => {
          console.warn('[orbit:auth] failed to sync an SSO cookie');
        });
    }
    await ses.cookies.flushStore().catch(() => undefined);
  },

  async finishSignIn(this: AuthHost, epoch: number, cancellationMessage: string): Promise<SignInStepResult> {
    const token = this.tokenCache.get('sso');
    if (this.authEpoch === epoch && token) {
      await this.refreshUserProfile(token.accessToken, epoch).catch(() => undefined);
      if (this.authEpoch === epoch) await this.getApiToken('orbit');
    }
    if (this.authEpoch !== epoch) throw new Error(cancellationMessage);
    this.updateDeviceRestoreStatus();
    const auth = this.getState();
    if (!auth.authenticated) {
      if (this.deviceRecord) {
        this.emit(auth);
        throw new Error('暂时无法确认 LecSSO 登录身份，请重试。');
      }
      throw new Error('登录会话已结束，请重新登录。');
    }
    this.emit(auth);
    return { status: 'authenticated', auth };
  },

  async signOut(this: AuthHost): Promise<AuthState> {
    const epoch = this.advanceSession();
    this.signInAttempt += 1;
    const cancel = this.pendingExternalCancel;
    this.pendingExternalCancel = null;
    cancel?.();
    this.cleanupPendingFlow();
    const device = this.deviceRecord;
    const rotation = this.deviceRefresh?.deviceId === device?.deviceId ? this.deviceRefresh : null;
    const enrollment = this.pendingEnrollment;
    this.pendingEnrollment = null;
    if (enrollment) enrollment.revokeOnLogout = true;
    const nativeToken = this.nativeRefreshToken;
    this.deviceRecord = null;
    this.nativeRefreshToken = null;
    this.tokenCache.clear();
    this.sessionPermissions = null;
    this.profile = null;
    this.restoreStatus = undefined;
    this.notice = undefined;
    const localClears = [this.clearDeviceLogin(), this.clearNativeLogin(), this.persistProfile(null)];

    // Serialize behind any login cookie writes; Doc must drain its own writes before we clear.
    const cookiesCleared = await this.queueCookieClear();
    const localFailed = localClears.includes(false) || !cookiesCleared;
    if (this.authEpoch === epoch) {
      if (localFailed) this.notice = 'local-clear-failed';
      this.emit(this.getState());
    }

    const deviceRevocations: Promise<void>[] = [];
    if (device) deviceRevocations.push(this.revokeDevice(device, rotation?.request));
    if (enrollment) {
      deviceRevocations.push(enrollment.request.catch(() => null).then(async (late) => {
        if (late) await this.revokeDevice(late);
      }));
    }
    const revokeNative = nativeToken ? this.revokeNativeRefreshToken(nativeToken) : undefined;
    const results = await Promise.allSettled(deviceRevocations);
    if (this.authEpoch === epoch && results.some(({ status }) => status === 'rejected')) {
      this.notice = localFailed ? 'local-clear-and-device-revoke-failed' : 'remote-revoke-failed';
      this.emit(this.getState());
    }
    await revokeNative;
    return this.getState();
  },
};

export type SessionRepo = typeof sessionRepo;
