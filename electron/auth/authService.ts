
import { InviteCodeState, StudioRole } from '../../src/shared/business-enums';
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
import { getOrbitEndpoints } from '../../src/shared/env';
import { canManageStudioInvites, OrbitPermission } from '../../src/shared/permissions';
import { hasStudioRole } from '../../src/shared/studioRole';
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
} from '../../src/shared/ipc';
import type { ConfigStore } from '../storage/configStore';
import { isDeviceCredential, isDeviceId, type DeviceSessionRecord, type DeviceSessionStore } from '../storage/deviceSessionStore';
import type { SecretStore } from '../storage/secretStore';
import {
  MEMORY_SHARED_PARTITION,
  ORBIT_PERMISSION_SET,
  ORBIT_SHARED_PARTITION,
  REFRESH_SECRET_KEY,
  type AuthHost,
  type TokenSlot,
  type CachedToken,
  type OidcDiscovery,
  type PendingExperienceFlow,
  type TokenResponse,
} from './authService/types';
import { sessionRepo, type SessionRepo } from './authService/session';
import { tokensRepo, type TokensRepo } from './authService/tokens';
import { signInExperienceRepo, type SignInExperienceRepo } from './authService/signInExperience';
import { signInBrowserRepo, type SignInBrowserRepo } from './authService/signInBrowser';
import { accountRepo, type AccountRepo } from './authService/account';
import { studioRepo, type StudioRepo } from './authService/studio';

export { ORBIT_SHARED_PARTITION, type ApiTokenTarget } from './authService/types';

/** 拆分后的对外入口：实现位于 ./authService/*，对外 API 与行为保持兼容。 */
export class AuthService {
  profile: AuthUserProfile | null = null;
  tokenCache = new Map<TokenSlot, CachedToken>();
  sessionPermissions: {
    epoch: number;
    subject: string;
    orbitToken: string;
    expiresAt: number;
    permissions: OrbitPermission[];
  } | null = null;
  discoveryPromise: Promise<OidcDiscovery> | null = null;
  pendingFlow: PendingExperienceFlow | null = null;
  /** 串行化 refresh_token 轮换，防止并发请求触发 Logto 刷新令牌重放保护导致 401。 */
  refreshChain: Promise<unknown> = Promise.resolve();
  /** 会话代际号：登出时递增，防止在途 refresh_token 请求回写已登出会话导致幽灵复活。 */
  authEpoch = 0;
  signInAttempt = 0;
  restoreFlight: { epoch: number; promise: Promise<AuthState> } | null = null;
  restoreStatus: AuthState['restoreStatus'];
  notice: AuthState['notice'];
  secureAvailable: boolean;
  nativePersisted = false;
  ignoreLegacyLogin: boolean;
  nativeRefreshToken: string | null = null;
  deviceRecord: DeviceSessionRecord | null = null;
  deviceDisk: 'absent' | 'saved' | 'unusable' = 'absent';
  pendingEnrollment: { request: Promise<DeviceSessionRecord>; revokeOnLogout: boolean } | null = null;
  deviceRefresh: { deviceId: string; request: Promise<TokenResponse> } | null = null;
  readonly partition: string;
  sharedSession: Session | null = null;
  cookieChain: Promise<unknown> = Promise.resolve();
  keepAliveTimer: NodeJS.Timeout | null = null;
  pendingExternalCancel: (() => void) | null = null;
  resumeHandler: (() => void) | null = null;
  readonly listeners = new Set<(state: AuthState) => void>();
  onSessionInvalidated?: () => void;

  advanceSession(): number {
    const epoch = ++this.authEpoch;
    this.onSessionInvalidated?.();
    return epoch;
  }

  constructor(
    public readonly secrets: SecretStore,
    public readonly configStore?: ConfigStore,
    public readonly deviceStore?: DeviceSessionStore,
    public readonly beforeClearCookies?: () => Promise<void>,
  ) {
    const config = this.configStore?.get();
    this.ignoreLegacyLogin = config?.ignoreUnreadableSavedLogin === true;
    const ignoreSavedDeviceLogin = config?.ignoreSavedDeviceLogin === true;
    this.secureAvailable = this.secrets.isAvailable?.() ?? true;
    if (ignoreSavedDeviceLogin) {
      this.deviceDisk = 'unusable';
    } else {
      try {
        this.deviceRecord = this.deviceStore?.read() ?? null;
        if (this.deviceRecord) {
          this.deviceDisk = 'saved';
          this.restoreStatus = 'restoring';
        }
      } catch {
        this.deviceDisk = 'unusable';
        this.restoreStatus = 'invalid';
      }
    }
    const useNativeLogin = this.deviceDisk === 'absent' || ignoreSavedDeviceLogin;
    try {
      const saved = this.secrets.getRefreshToken(REFRESH_SECRET_KEY);
      if (this.secureAvailable && useNativeLogin && !this.ignoreLegacyLogin) {
        this.nativeRefreshToken = saved;
        this.nativePersisted = Boolean(saved);
        if (saved) this.profile = config?.cachedProfile ?? null;
      }
    } catch {
      this.secureAvailable = false;
      if (useNativeLogin && !this.ignoreLegacyLogin) this.restoreStatus = 'legacy-unreadable';
    }
    this.partition = this.secureAvailable && useNativeLogin ? ORBIT_SHARED_PARTITION : MEMORY_SHARED_PARTITION;
  }
}

export interface AuthService
  extends SessionRepo,
    TokensRepo,
    SignInExperienceRepo,
    SignInBrowserRepo,
    AccountRepo,
    StudioRepo {}

Object.assign(
  AuthService.prototype,
  sessionRepo,
  tokensRepo,
  signInExperienceRepo,
  signInBrowserRepo,
  accountRepo,
  studioRepo,
);
