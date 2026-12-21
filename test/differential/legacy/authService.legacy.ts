// AUTO-GENERATED from b221f42:electron/auth/authService.ts by scripts/materialize-legacy.mjs
// 仅用于差分测试（legacy oracle）；拆分验收通过后请删除本文件。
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
import type { ConfigStore } from '../../../electron/storage/configStore';
import { isDeviceCredential, isDeviceId, type DeviceSessionRecord, type DeviceSessionStore } from '../../../electron/storage/deviceSessionStore';
import type { SecretStore } from '../../../electron/storage/secretStore';

export const ORBIT_SHARED_PARTITION = 'persist:lec-orbit';
const MEMORY_SHARED_PARTITION = 'lec-orbit';
const DEVICE_SESSION_PATH = '/api/lec/orbit-device-sessions';
const EXTERNAL_CANCELLED = '已取消浏览器登录。';
const EXPERIENCE_CANCELLED = '登录会话已过期，请重新输入账号和密码。';

interface OidcDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  revocation_endpoint?: string;
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  id_token?: string;
  device_credential?: string;
}

class OAuthTokenError extends Error {
  constructor(readonly status: number, readonly code?: string, readonly description?: string) {
    super(`换取 LecSSO Token 失败（HTTP ${status}）`);
  }
}

interface ParsedSetCookie {
  name: string;
  value: string;
  path?: string;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
  expirationDate?: number;
}

interface PendingExperienceFlow {
  attempt: number;
  rememberDevice: boolean;
  redirectUri: string;
  state: string;
  verifier: string;
  cookies: Map<string, ParsedSetCookie>;
  server: http.Server;
}

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

const DEFAULT_SCOPE = [
  'openid',
  'profile',
  'offline_access',
  'custom_data',
  'urn:logto:scope:organizations',
  'urn:logto:scope:organization_roles',
  'orbit:read',
  ...Object.values(OrbitPermission),
].join(' ');
const REFRESH_SECRET_KEY = 'refresh:campus';

type TokenSlot = 'sso' | 'orbit';
export type ApiTokenTarget = 'orbit' | 'sso' | 'punch';

/** 将外部令牌目标规范化为两类缓存槽：sso（不透明令牌）与 orbit（Orbit/Punch 统一资源 JWT）。 */
function normalizeTokenSlot(target: ApiTokenTarget): TokenSlot {
  return target === 'sso' ? 'sso' : 'orbit';
}

const studioInviteSchema = z.object({
  id: z.string().min(1), code: z.string().trim().min(1), label: z.string(),
  status: z.enum([
    InviteCodeState.Active,
    InviteCodeState.Expired,
    InviteCodeState.Exhausted,
    InviteCodeState.Revoked,
  ]),
  usedCount: z.number().int(), maxUses: z.number().int().nullable(),
  expiresAt: z.string().nullable(), allowedStudentNumbers: z.array(z.string()),
}) satisfies z.ZodType<StudioInvite>;
const studioInviteListSchema = z.object({ items: z.array(studioInviteSchema) });

function decodeJwtPayload(token: string): Record<string, unknown> {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return {};
    const json = Buffer.from(parts[1]!, 'base64url').toString('utf8');
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function isProviderSubject(subject: unknown): subject is string {
  return typeof subject === 'string' && subject.trim().length > 0;
}

function parseSetCookieHeaders(headers: Headers): ParsedSetCookie[] {
  const anyHeaders = headers as Headers & { getSetCookie?: () => string[] };
  const resolveRawList = () => {
    if (typeof anyHeaders.getSetCookie === 'function') {
      return anyHeaders.getSetCookie();
    }
    if (headers.get('set-cookie')) {
      return [headers.get('set-cookie')!];
    }
    return [];
  };
  const rawList = resolveRawList();
  const parsed: ParsedSetCookie[] = [];
  for (const raw of rawList) {
    const parts = raw
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    const first = parts[0] ?? '';
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const item: ParsedSetCookie = {
      name: first.slice(0, eq).trim(),
      value: first.slice(eq + 1).trim(),
    };
    for (const attr of parts.slice(1)) {
      const [kRaw, ...vParts] = attr.split('=');
      const key = kRaw?.trim().toLowerCase();
      const val = vParts.join('=').trim();
      if (key === 'path' && val) item.path = val;
      else if (key === 'httponly') item.httpOnly = true;
      else if (key === 'secure') item.secure = true;
      else if (key === 'max-age') {
        const secs = Number(val);
        if (Number.isFinite(secs)) {
          item.expirationDate = Math.floor(Date.now() / 1000) + secs;
        }
      } else if (key === 'expires') {
        const ts = Date.parse(val);
        if (!Number.isNaN(ts)) {
          item.expirationDate = Math.floor(ts / 1000);
        }
      } else if (key === 'samesite') {
        const lower = val.toLowerCase();
        if (lower === 'strict') item.sameSite = 'strict';
        else if (lower === 'lax') item.sameSite = 'lax';
        else if (lower === 'none') item.sameSite = 'no_restriction';
      }
    }
    parsed.push(item);
  }
  return parsed;
}

function cookieHeaderFromMap(jar: Map<string, ParsedSetCookie>): string {
  return [...jar.values()].map((c) => `${c.name}=${c.value}`).join('; ');
}

export class AuthService {
  private static readonly ORBIT_PERMISSION_SET = new Set<string>(Object.values(OrbitPermission));
  private profile: AuthUserProfile | null = null;
  private tokenCache = new Map<TokenSlot, CachedToken>();
  private sessionPermissions: {
    epoch: number;
    subject: string;
    orbitToken: string;
    expiresAt: number;
    permissions: OrbitPermission[];
  } | null = null;
  private discoveryPromise: Promise<OidcDiscovery> | null = null;
  private pendingFlow: PendingExperienceFlow | null = null;
  /** 串行化 refresh_token 轮换，防止并发请求触发 Logto 刷新令牌重放保护导致 401。 */
  private refreshChain: Promise<unknown> = Promise.resolve();
  /** 会话代际号：登出时递增，防止在途 refresh_token 请求回写已登出会话导致幽灵复活。 */
  private authEpoch = 0;
  private signInAttempt = 0;
  private restoreFlight: { epoch: number; promise: Promise<AuthState> } | null = null;
  private restoreStatus: AuthState['restoreStatus'];
  private notice: AuthState['notice'];
  private secureAvailable: boolean;
  private nativePersisted = false;
  private ignoreLegacyLogin: boolean;
  private nativeRefreshToken: string | null = null;
  private deviceRecord: DeviceSessionRecord | null = null;
  private deviceDisk: 'absent' | 'saved' | 'unusable' = 'absent';
  private pendingEnrollment: { request: Promise<DeviceSessionRecord>; revokeOnLogout: boolean } | null = null;
  private deviceRefresh: { deviceId: string; request: Promise<TokenResponse> } | null = null;
  private readonly partition: string;
  private sharedSession: Session | null = null;
  private cookieChain: Promise<unknown> = Promise.resolve();
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private resumeHandler: (() => void) | null = null;
  private readonly listeners = new Set<(state: AuthState) => void>();

  constructor(
    private readonly secrets: SecretStore,
    private readonly configStore?: ConfigStore,
    private readonly deviceStore?: DeviceSessionStore,
    private readonly beforeClearCookies?: () => Promise<void>,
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

  private persistProfile(profile: AuthUserProfile | null, handleOverride?: string): boolean {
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
  }

  private setIgnoreLegacyLogin(ignore: boolean): boolean {
    if (this.ignoreLegacyLogin === ignore) return true;
    try {
      if (!this.configStore) return false;
      this.configStore.update({ ignoreUnreadableSavedLogin: ignore });
      this.ignoreLegacyLogin = ignore;
      return true;
    } catch {
      return false;
    }
  }

  private clearNativeLogin(): boolean {
    this.nativePersisted = false;
    try {
      this.secrets.deleteRefreshToken?.(REFRESH_SECRET_KEY);
      return this.setIgnoreLegacyLogin(false);
    } catch {
      // An unreadable encrypted file belongs to the OS keyring. Leave the original untouched.
      this.secureAvailable = false;
      return this.setIgnoreLegacyLogin(true);
    }
  }

  private setIgnoreSavedDeviceLogin(ignore: boolean): boolean {
    try {
      if ((this.configStore?.get().ignoreSavedDeviceLogin === true) === ignore) return true;
      if (!this.configStore) return false;
      this.configStore.update({ ignoreSavedDeviceLogin: ignore });
      return true;
    } catch {
      return false;
    }
  }

  private clearDeviceLogin(): boolean {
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
  }

  /** 启动长效静默保活（每 4 小时 + 系统休眠唤醒），持续滑动续签 Logto refresh_token，减少二次登录。 */
  startKeepAlive(): void {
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
  }

  dispose(): void {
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
  }

  private async silentRefreshSession(): Promise<void> {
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
  }

  getSharedSession(): Session {
    return this.sharedSession ??= session.fromPartition(this.partition);
  }

  private isDeviceMode(): boolean {
    return this.deviceRecord !== null;
  }

  canAutoBridgeDocSignIn(): boolean {
    return !this.isDeviceMode() && (this.partition !== ORBIT_SHARED_PARTITION || this.nativePersisted);
  }

  private canRememberDevice(): boolean {
    return Boolean(this.deviceStore && !this.secureAvailable);
  }

  // 在切换令牌之前同步撤销旧窗口，不能等待新账号资料请求完成。
  onSessionInvalidated?: () => void;

  private advanceSession(): number {
    const epoch = ++this.authEpoch;
    this.onSessionInvalidated?.();
    return epoch;
  }

  onStateChanged(listener: (state: AuthState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(state: AuthState): void {
    for (const listener of this.listeners) {
      listener(state);
    }
  }

  private isSameSession(epoch: number, subject: string | undefined): boolean {
    return this.authEpoch === epoch && this.profile?.subject === subject;
  }

  private getValidSessionPermissions(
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
  }

  getState(): AuthState {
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
  }

  private updateDeviceRestoreStatus(): boolean {
    if (!this.deviceRecord) return false;
    const status = this.getState().authenticated ? undefined : 'unavailable';
    if (this.restoreStatus === status) return false;
    this.restoreStatus = status;
    return true;
  }

  restoreSession(): Promise<AuthState> {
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
  }

  private async getDiscovery(): Promise<OidcDiscovery> {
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
  }

  private createLoopbackCallback(expectedState: string): Promise<{
    server: http.Server;
    redirectUri: string;
    callbackPromise: Promise<string>;
  }> {
    return new Promise((resolveReady, rejectReady) => {
      let resolveCode!: (code: string) => void;
      let rejectCode!: (err: Error) => void;
      const callbackPromise = new Promise<string>((res, rej) => {
        resolveCode = res;
        rejectCode = rej;
      });
      const server = http.createServer((req, res) => {
        const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (reqUrl.pathname !== '/oauth/callback') {
          res.writeHead(404);
          res.end();
          return;
        }
        const error = reqUrl.searchParams.get('error');
        const state = reqUrl.searchParams.get('state');
        const code = reqUrl.searchParams.get('code');
        const ok = !error && state === expectedState && Boolean(code);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Orbit 登录</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;background:#f5f7fb;color:#0f172a}.card{background:#fff;border:1px solid rgba(15,23,42,.08);border-radius:18px;padding:28px 34px;box-shadow:0 16px 40px rgba(15,23,42,.08);text-align:center;max-width:360px}h2{margin:0 0 8px;font-size:18px}p{margin:0;font-size:13px;color:#475569;line-height:1.6}</style></head><body><div class="card"><h2>${ok ? 'Orbit 登录已授权' : '授权未完成'}</h2><p>${ok ? '可以关闭此标签页，返回 Orbit。' : '授权验证失败或已取消，请返回 Orbit 重试。'}</p></div></body></html>`,
        );
        if (error) {
          rejectCode(new Error(`LecSSO 返回认证错误：${error}`));
          return;
        }
        if (state !== expectedState || !code) {
          rejectCode(new Error('OIDC 回调 state 校验失败或缺少授权码。'));
          return;
        }
        resolveCode(code);
      });
      server.on('error', rejectReady);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (!addr || typeof addr === 'string') {
          rejectReady(new Error('无法监听本地 OIDC 回调端口。'));
          return;
        }
        resolveReady({
          server,
          redirectUri: `http://127.0.0.1:${addr.port}/oauth/callback`,
          callbackPromise,
        });
      });
    });
  }

  private cleanupPendingFlow(): void {
    if (!this.pendingFlow) return;
    try {
      this.pendingFlow.server.close();
    } catch {
      // 忽略关闭异常
    }
    this.pendingFlow = null;
  }

  private beginSignIn(): number {
    const attempt = ++this.signInAttempt;
    this.pendingExternalCancel?.();
    this.cleanupPendingFlow();
    return attempt;
  }

  private assertSignInAttempt(attempt: number, message = EXPERIENCE_CANCELLED): void {
    if (attempt !== this.signInAttempt) throw new Error(message);
  }

  private async experienceRequest(
    flow: PendingExperienceFlow,
    pathOrUrl: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<{ status: number; json: Record<string, unknown>; location: string | null }> {
    this.assertSignInAttempt(flow.attempt);
    const cfg = getOrbitEndpoints();
    const url = pathOrUrl.startsWith('http')
      ? pathOrUrl
      : new URL(pathOrUrl, cfg.ssoEndpoint).toString();
    const headers: Record<string, string> = { Accept: 'application/json' };
    const cookie = cookieHeaderFromMap(flow.cookies);
    if (cookie) headers.Cookie = cookie;
    let body: string | undefined;
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(init.body);
    }
    // 必须使用 Node 原生 fetch（undici），避免 Chromium net.fetch 屏蔽 Cookie 请求头与 Set-Cookie 响应头
    const response = await fetch(url, {
      method: init.method ?? 'GET',
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(12_000),
    });
    this.assertSignInAttempt(flow.attempt);
    for (const c of parseSetCookieHeaders(response.headers)) {
      if (c.value && (c.expirationDate === undefined || c.expirationDate > Math.floor(Date.now() / 1000))) {
        flow.cookies.set(c.name, c);
      } else {
        flow.cookies.delete(c.name);
      }
    }
    let json: Record<string, unknown> = {};
    const text = await response.text();
    if (text) {
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // 非 JSON 响应跳过解析
      }
    }
    this.assertSignInAttempt(flow.attempt);
    return { status: response.status, json, location: response.headers.get('location') };
  }

  private queueCookieClear(): Promise<boolean> {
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
  }

  private async syncCookiesToSharedSession(cookies: Map<string, ParsedSetCookie>, epoch: number): Promise<void> {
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
  }

  async signInWithPassword(input: PasswordSignInInput): Promise<SignInStepResult> {
    const rememberDevice = input.rememberDevice === true && this.canRememberDevice();
    const attempt = this.beginSignIn();
    try {
      const cfg = getOrbitEndpoints();
      const discovery = await this.getDiscovery();
      this.assertSignInAttempt(attempt);
      const state = randomBytes(32).toString('base64url');
      const verifier = randomBytes(64).toString('base64url');
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      const { server, redirectUri, callbackPromise } = await this.createLoopbackCallback(state);
      void callbackPromise.catch(() => undefined);
      if (attempt !== this.signInAttempt) {
        server.close();
        this.assertSignInAttempt(attempt);
      }

      const flow: PendingExperienceFlow = {
        attempt,
        rememberDevice,
        redirectUri,
        state,
        verifier,
        cookies: new Map(),
        server,
      };
      this.pendingFlow = flow;

      const authUrl = new URL(discovery.authorization_endpoint);
      authUrl.searchParams.set('client_id', cfg.ssoClientId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', DEFAULT_SCOPE);
      authUrl.searchParams.set('resource', cfg.orbitApiResource);
      authUrl.searchParams.set('organization_id', cfg.ssoOrganizationId);
      authUrl.searchParams.set('code_challenge', challenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      // OIDC Core 1.0：oidc-provider 要求 prompt 含 consent 才保留 offline_access 并签发 refresh_token；
      // 主进程会在 submitExperienceFlow 自动静默完成 /api/interaction/consent，用户侧零跳转。
      authUrl.searchParams.set('prompt', 'login consent');
      authUrl.searchParams.set('state', state);

      await this.experienceRequest(flow, authUrl.toString());

      const initRes = await this.experienceRequest(flow, '/api/experience', {
        method: 'PUT',
        body: { interactionEvent: 'SignIn' },
      });
      if (initRes.status >= 400) {
        this.cleanupPendingFlow();
        return {
          status: 'error',
          message: String(initRes.json.message ?? '无法登录 LecSSO，请尝试浏览器快捷登录。'),
          canFallbackWeb: true,
        };
      }

      const identifierValue = input.handle.trim();
      const identifierType = identifierValue.includes('@') ? 'email' : 'username';
      const verifyRes = await this.experienceRequest(flow, '/api/experience/verification/password', {
        method: 'POST',
        body: {
          identifier: { type: identifierType, value: identifierValue },
          password: input.password,
        },
      });
      if (verifyRes.status >= 400 || typeof verifyRes.json.verificationId !== 'string') {
        this.cleanupPendingFlow();
        const code = typeof verifyRes.json.code === 'string' ? verifyRes.json.code : '';
        if (code === 'user.suspended') {
          return {
            status: 'error',
            message: '该账号已被停用，请联系管理员处理。',
            canFallbackWeb: false,
          };
        }
        return {
          status: 'error',
          message: String(verifyRes.json.message ?? '账号或密码错误，请核对后重试。'),
          canFallbackWeb: true,
        };
      }

      const identifyRes = await this.experienceRequest(flow, '/api/experience/identification', {
        method: 'POST',
        body: { verificationId: verifyRes.json.verificationId },
      });
      if (identifyRes.status >= 400) {
        this.cleanupPendingFlow();
        const code = typeof identifyRes.json.code === 'string' ? identifyRes.json.code : '';
        if (code === 'user.suspended') {
          return {
            status: 'error',
            message: '该账号已被停用，请联系管理员处理。',
            canFallbackWeb: false,
          };
        }
        return {
          status: 'error',
          message: String(identifyRes.json.message ?? '身份绑定失败，请稍后重试。'),
          canFallbackWeb: true,
        };
      }

      return await this.submitExperienceFlow(flow);
    } catch (err) {
      if (this.signInAttempt === attempt) this.cleanupPendingFlow();
      const resolveMessage = () => {
        if (this.signInAttempt !== attempt) {
          return EXPERIENCE_CANCELLED;
        }
        if (err instanceof Error) {
          return err.message;
        }
        return '登录请求失败，请检查网络连接。';
      };
      return {
        status: 'error',
        message: resolveMessage(),
        canFallbackWeb: true,
      };
    }
  }

  async verifyMfa(input: MfaVerifyInput): Promise<SignInStepResult> {
    const pending = this.pendingFlow;
    if (!pending || pending.attempt !== this.signInAttempt) {
      return { status: 'error', message: EXPERIENCE_CANCELLED, canFallbackWeb: true };
    }
    const attempt = ++this.signInAttempt;
    const flow = { ...pending, attempt };
    this.pendingFlow = flow;
    try {
      const endpoint =
        input.method === 'backup_code'
          ? '/api/experience/verification/backup-code/verify'
          : '/api/experience/verification/totp/verify';
      const verifyRes = await this.experienceRequest(flow, endpoint, {
        method: 'POST',
        body: { code: input.code.trim() },
      });
      if (verifyRes.status >= 400) {
        return {
          status: 'error',
          message: String(verifyRes.json.message ?? '两步验证码无效，请核对后重试。'),
          canFallbackWeb: true,
        };
      }
      return await this.submitExperienceFlow(flow);
    } catch (err) {
      const getMfaErrorMessage = () => {
        if (this.signInAttempt !== attempt) {
          return EXPERIENCE_CANCELLED;
        }
        if (err instanceof Error) {
          return err.message;
        }
        return '两步验证失败，请重试。';
      };
      return {
        status: 'error',
        message: getMfaErrorMessage(),
        canFallbackWeb: true,
      };
    }
  }

  private async submitExperienceFlow(flow: PendingExperienceFlow): Promise<SignInStepResult> {
    const submitRes = await this.experienceRequest(flow, '/api/experience/submit', {
      method: 'POST',
      body: {},
    });

    if (submitRes.status === 422) {
      const code = String(submitRes.json.code ?? '');
      if (code.includes('mfa') || code.includes('verification')) {
        return {
          status: 'mfa_required',
          methods: ['totp', 'backup_code'],
          message: '此账号已启用两步验证，请输入 6 位动态验证码。',
        };
      }
      this.cleanupPendingFlow();
      return {
        status: 'error',
        message: String(submitRes.json.message ?? '还需完成安全验证，请改用浏览器快捷登录。'),
        canFallbackWeb: true,
      };
    }

    const redirectTo = typeof submitRes.json.redirectTo === 'string' ? submitRes.json.redirectTo : null;
    if (submitRes.status >= 400 || !redirectTo) {
      this.cleanupPendingFlow();
      const submitCode = typeof submitRes.json.code === 'string' ? submitRes.json.code : '';
      if (submitCode === 'user.suspended') {
        return {
          status: 'error',
          message: '该账号已被停用，请联系管理员处理。',
          canFallbackWeb: false,
        };
      }
      return {
        status: 'error',
        message: String(submitRes.json.message ?? '提交登录失败，请重试或改用浏览器快捷登录。'),
        canFallbackWeb: true,
      };
    }

    const cfg = getOrbitEndpoints();
    let nextUrl: string | null = redirectTo;
    let authCode: string | null = null;
    let consented = false;
    let consentFailure: { code: string; message: string } | null = null;
    for (let step = 0; step < 10 && nextUrl; step += 1) {
      const resolvedUrl = nextUrl.startsWith('http')
        ? nextUrl
        : new URL(nextUrl, cfg.ssoEndpoint).toString();
      if (resolvedUrl.startsWith(flow.redirectUri)) {
        const parsed = new URL(resolvedUrl);
        const oidcError = parsed.searchParams.get('error');
        if (oidcError) {
          throw new Error(
            `LecSSO 授权返回错误：${oidcError}（${parsed.searchParams.get('error_description') ?? ''}）`,
          );
        }
        if (parsed.searchParams.get('state') !== flow.state) {
          throw new Error('OIDC 回调 state 不匹配。');
        }
        authCode = parsed.searchParams.get('code');
        break;
      }

      // 第一方原生应用首次登录触发 /consent 时，在主进程静默完成同源授权确认，全程无弹窗无跳转
      const parsedNext = new URL(resolvedUrl);
      if (parsedNext.pathname.startsWith('/consent') && !consented) {
        consented = true;
        const consentRes = await this.experienceRequest(flow, '/api/interaction/consent', {
          method: 'POST',
          body: { organizationIds: [cfg.ssoOrganizationId] },
        });
        if (consentRes.status < 400 && typeof consentRes.json.redirectTo === 'string') {
          nextUrl = consentRes.json.redirectTo;
          continue;
        }
        console.warn('[orbit:auth] auto-consent failed:', consentRes.status);
        consentFailure = {
          code: typeof consentRes.json.code === 'string' ? consentRes.json.code : '',
          message: typeof consentRes.json.message === 'string' ? consentRes.json.message : '',
        };
        break;
      }

      const hop = await this.experienceRequest(flow, resolvedUrl);
      nextUrl = hop.location;
    }

    if (!authCode) {
      console.warn('[orbit:auth] could not complete the OIDC callback');
      this.cleanupPendingFlow();

      // 将 Logto 常见的组织成员资格 / 账号停用错误翻译为明确中文提示，避免退化为笼统的回调失败
      if (consentFailure?.code === 'organization.require_membership') {
        return {
          status: 'error',
          message: `该账号尚未加入乐程工作室组织（${cfg.ssoOrganizationId}），仅限正式成员登录 Orbit；请联系队长在 LecSSO 控制台添加成员资格后再试。`,
          canFallbackWeb: false,
        };
      }
      if (consentFailure?.code === 'user.suspended') {
        return {
          status: 'error',
          message: '该账号已被停用，请联系管理员处理。',
          canFallbackWeb: false,
        };
      }
      if (consentFailure?.message) {
        return {
          status: 'error',
          message: `自动授权确认失败：${consentFailure.message}`,
          canFallbackWeb: true,
        };
      }

      return {
        status: 'error',
        message: '未能自动完成授权，请重试或改用浏览器快捷登录。',
        canFallbackWeb: true,
      };
    }

    const epoch = await this.exchangeCodeAndPersist(authCode, flow.redirectUri, flow.verifier, flow, flow.cookies);
    if (this.authEpoch !== epoch) throw new Error(EXPERIENCE_CANCELLED);
    return this.finishSignIn(epoch, EXPERIENCE_CANCELLED);
  }

  private pendingExternalCancel: (() => void) | null = null;

  /** 取消正在等待中的系统浏览器 OAuth 登录回调。 */
  cancelExternalSignIn(): void {
    if (this.pendingExternalCancel) {
      this.signInAttempt += 1;
      const cancel = this.pendingExternalCancel;
      this.pendingExternalCancel = null;
      cancel();
    }
  }

  /**
   * 通过系统默认浏览器执行 OAuth 2.0 PKCE 登录（支持按 provider 直达 GitHub / 飞书授权，
   * 或按 firstScreen 直达注册页；复用浏览器内已有登录态，授权回调后自动前置唤醒 Orbit 主窗口）。
   */
  async signInWithEmbeddedWindow(
    parentWindow: BrowserWindow | null,
    options: ExternalSignInOptions,
    onAuthorizationUrl: (url: string) => void,
  ): Promise<SignInStepResult> {
    const rememberDevice = options?.rememberDevice === true && this.canRememberDevice();
    const attempt = this.beginSignIn();
    let cancelError: Error | undefined;
    let rejectWait!: (error: Error) => void;
    const cancelPromise = new Promise<never>((_, reject) => { rejectWait = reject; });
    void cancelPromise.catch(() => undefined);
    const cancel = () => {
      cancelError = new Error(EXTERNAL_CANCELLED);
      rejectWait(cancelError);
    };
    this.pendingExternalCancel = cancel;

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      const cfg = getOrbitEndpoints();
      const discovery = await Promise.race([this.getDiscovery(), cancelPromise]);
      if (cancelError) throw cancelError;
      const state = randomBytes(32).toString('base64url');
      const verifier = randomBytes(64).toString('base64url');
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      const { server, redirectUri, callbackPromise } = await this.createLoopbackCallback(state);
      // 回调可能在取消后才拒绝，避免未处理的 Promise rejection。
      callbackPromise.catch(() => undefined);

      try {
        // 等待监听器完成初始化再退出，确保取消时仍会关闭端口。
        if (cancelError) throw cancelError;
        const authUrl = new URL(discovery.authorization_endpoint);
        authUrl.searchParams.set('client_id', cfg.ssoClientId);
        authUrl.searchParams.set('redirect_uri', redirectUri);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('scope', DEFAULT_SCOPE);
        authUrl.searchParams.set('resource', cfg.orbitApiResource);
        authUrl.searchParams.set('organization_id', cfg.ssoOrganizationId);
        authUrl.searchParams.set('code_challenge', challenge);
        authUrl.searchParams.set('code_challenge_method', 'S256');
        // 指定社交平台直达或注册页时必须携带 prompt=login，避免浏览器已有旧 LecSSO 会话直接跳过跳转；
        // 同时保留 consent 确保 oidc-provider 签发 refresh_token。
        if (options?.provider) {
          authUrl.searchParams.set('direct_sign_in', `social:${options.provider}`);
          authUrl.searchParams.set('prompt', 'login consent');
        } else if (options?.firstScreen === 'register') {
          authUrl.searchParams.set('first_screen', 'register');
          authUrl.searchParams.set('prompt', 'login consent');
        } else {
          authUrl.searchParams.set('prompt', 'consent');
        }
        authUrl.searchParams.set('state', state);

        timeoutHandle = setTimeout(
          () => rejectWait(new Error('浏览器登录已超时（5 分钟），请重新登录。')),
          5 * 60_000,
        );
        const url = authUrl.toString();
        onAuthorizationUrl(url);
        // 系统浏览器启动失败时，用户仍可复制链接并手动完成授权。
        void Promise.resolve().then(() => {
          if (!cancelError) return shell.openExternal(url);
        }).catch(() => undefined);

        const code = await Promise.race([callbackPromise, cancelPromise]);
        clearTimeout(timeoutHandle);
        timeoutHandle = undefined;
        const committedEpoch = await Promise.race([
          this.exchangeCodeAndPersist(code, redirectUri, verifier, {
            attempt, rememberDevice, cancellationMessage: EXTERNAL_CANCELLED,
          }),
          cancelPromise,
        ]);
        if (this.authEpoch !== committedEpoch) throw new Error(EXTERNAL_CANCELLED);
        if (this.pendingExternalCancel === cancel) this.pendingExternalCancel = null;
        const result = await this.finishSignIn(committedEpoch, EXTERNAL_CANCELLED);
        if (parentWindow && !parentWindow.isDestroyed()) {
          if (parentWindow.isMinimized()) parentWindow.restore();
          parentWindow.show();
          parentWindow.focus();
        }
        return result;
      } finally {
        server.close();
      }
    } catch (err) {
      return {
        status: 'error',
        message: err instanceof Error ? err.message : '浏览器快捷登录失败，请稍后重试。',
        canFallbackWeb: true,
      };
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (this.pendingExternalCancel === cancel) this.pendingExternalCancel = null;
    }
  }

  private async exchangeCodeAndPersist(
    code: string,
    redirectUri: string,
    verifier: string,
    { attempt, rememberDevice, cancellationMessage = EXPERIENCE_CANCELLED }: {
      attempt: number;
      rememberDevice: boolean;
      cancellationMessage?: string;
    },
    cookies?: Map<string, ParsedSetCookie>,
  ): Promise<number> {
    const cfg = getOrbitEndpoints();
    const discovery = await this.getDiscovery();
    await this.cookieChain;
    this.assertSignInAttempt(attempt, cancellationMessage);
    const tokens = await this.requestToken(discovery.token_endpoint, {
      grant_type: 'authorization_code',
      client_id: cfg.ssoClientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
    this.assertSignInAttempt(attempt, cancellationMessage);

    let enrolled: DeviceSessionRecord | null = null;
    let enrollment: typeof this.pendingEnrollment = null;
    let cookiesCleared = true;
    try {
      if (rememberDevice && tokens.refresh_token) {
        // LecSSO requires the original, unconsumed authorization-code refresh token.
        const request = this.enrollDevice(cfg.ssoClientId, tokens.refresh_token);
        enrollment = { request, revokeOnLogout: false };
        this.pendingEnrollment = enrollment;
        enrolled = await request.catch(() => null);
      }
      this.assertSignInAttempt(attempt, cancellationMessage);
      if (this.tokenCache.size || this.nativeRefreshToken || this.deviceDisk !== 'absent' || this.deviceRecord) {
        const previousEpoch = this.authEpoch;
        cookiesCleared = await this.queueCookieClear();
        if (this.signInAttempt !== attempt && this.authEpoch === previousEpoch) this.emit(this.getState());
        this.assertSignInAttempt(attempt, cancellationMessage);
      }
    } catch (error) {
      if (enrolled && !enrollment?.revokeOnLogout) {
        void this.revokeDevice(enrolled).catch(() => undefined);
      }
      throw error;
    } finally {
      if (this.pendingEnrollment === enrollment) this.pendingEnrollment = null;
    }

    const nextEpoch = this.advanceSession();
    this.pendingExternalCancel = null;
    this.cleanupPendingFlow();
    this.tokenCache.clear();
    this.sessionPermissions = null;
    this.notice = undefined;
    this.deviceRecord = null;
    if (enrolled && this.deviceStore) {
      try {
        this.deviceStore.write(enrolled);
        this.deviceDisk = 'unusable';
        if (this.setIgnoreSavedDeviceLogin(false)) {
          this.deviceRecord = enrolled;
          this.deviceDisk = 'saved';
          this.notice = 'remembered';
        }
      } catch {
        // Keep the ordinary sign-in if this enrollment could not be saved.
      }
      if (!this.deviceRecord) void this.revokeDevice(enrolled).catch(() => undefined);
    }
    if (rememberDevice && !this.deviceRecord) this.notice = 'save-failed';
    const deviceCleared = this.deviceRecord !== null || this.clearDeviceLogin();

    this.nativeRefreshToken = this.deviceRecord ? null : tokens.refresh_token ?? null;
    if (this.nativeRefreshToken && this.secureAvailable && !rememberDevice) {
      try {
        this.secrets.setRefreshToken(REFRESH_SECRET_KEY, this.nativeRefreshToken);
        this.nativePersisted = true;
        if (!this.setIgnoreLegacyLogin(false)) this.notice = 'local-clear-failed';
      } catch {
        this.secureAvailable = false;
        this.notice = this.clearNativeLogin() ? 'save-failed' : 'local-clear-failed';
      }
    } else if (!this.clearNativeLogin()) {
      this.notice = 'local-clear-failed';
    }
    this.cacheToken('sso', tokens);
    this.profile = null;
    this.setProfileFromClaims(tokens.id_token, discovery.issuer);
    this.restoreStatus = this.deviceRecord && !this.profile ? 'restoring' : undefined;
    if (!cookiesCleared || !deviceCleared) this.notice = 'local-clear-failed';
    if (cookiesCleared && cookies?.size && (this.partition !== ORBIT_SHARED_PARTITION || this.nativePersisted)) {
      this.cookieChain = this.cookieChain.then(() => this.syncCookiesToSharedSession(cookies, nextEpoch)).catch(() => {
        console.warn('[orbit:auth] failed to sync SSO cookies');
      });
      await this.cookieChain;
      if (this.authEpoch !== nextEpoch) throw new Error(cancellationMessage);
    }
    return nextEpoch;
  }

  private async enrollDevice(clientId: string, refreshToken: string): Promise<DeviceSessionRecord> {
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
  }

  private async revokeDevice(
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
  }

  private async finishSignIn(epoch: number, cancellationMessage: string): Promise<SignInStepResult> {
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
  }

  private cacheToken(slot: TokenSlot, tokens: TokenResponse): void {
    const expiresAt = Date.now() + Math.max(0, tokens.expires_in - Math.min(60, tokens.expires_in / 2)) * 1000;
    this.tokenCache.set(slot, { accessToken: tokens.access_token, expiresAt });
    if (slot === 'orbit' && this.sessionPermissions?.orbitToken !== tokens.access_token) {
      this.sessionPermissions = null;
    }
  }

  private setProfileFromClaims(idToken: string | undefined, issuer: string): void {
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
  }

  private async refreshUserProfile(accessToken: string, expectedEpoch?: number): Promise<void> {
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
  }

  private async requestToken(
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
  }

  async getApiToken(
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
  }

  async fetchApproveChallenge(challengeId: string): Promise<OrbitChallengeDetail> {
    const epoch = this.authEpoch;
    const token = await this.getApprovalToken();
    if (!token || this.authEpoch !== epoch || this.isDeviceMode()) {
      throw new Error('请先在 Orbit 完成 LecSSO 登录，再批准外部浏览器登录请求。');
    }
    const cfg = getOrbitEndpoints();
    const res = await fetch(
      `${cfg.ssoEndpoint}/api/lec/orbit-auth/challenges/${encodeURIComponent(challengeId)}`,
      {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(12_000),
      },
    );
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`无法读取授权请求（HTTP ${res.status}）${detail ? `：${detail.slice(0, 120)}` : ''}`);
    }
    return (await res.json()) as OrbitChallengeDetail;
  }

  async submitApproveDecision(
    challengeId: string,
    action: 'approve' | 'deny',
  ): Promise<OrbitChallengeDetail> {
    const epoch = this.authEpoch;
    const token = await this.getApprovalToken();
    if (!token || this.authEpoch !== epoch || this.isDeviceMode()) {
      throw new Error('登录状态已失效，请重新登录 Orbit。');
    }
    const cfg = getOrbitEndpoints();
    const res = await fetch(
      `${cfg.ssoEndpoint}/api/lec/orbit-auth/challenges/${encodeURIComponent(challengeId)}/decision`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ action }),
        signal: AbortSignal.timeout(12_000),
      },
    );
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`提交授权决定失败（HTTP ${res.status}）${detail ? `：${detail.slice(0, 120)}` : ''}`);
    }
    return (await res.json()) as OrbitChallengeDetail;
  }

  private async getApprovalToken(): Promise<string | null> {
    const epoch = this.authEpoch;
    if (this.isDeviceMode()) throw new Error('设备记住登录不能批准外部浏览器登录请求。');
    const token = await this.getApiToken('sso');
    return this.authEpoch === epoch && !this.isDeviceMode() ? token : null;
  }

  private async extractLogtoErrorMessage(res: Response, fallback: string): Promise<string> {
    try {
      const payload = (await res.json()) as { code?: string; message?: string };
      if (payload.code === 'session.invalid_credentials') {
        return '当前密码不正确，请核对后重试。';
      }
      if (payload.code === 'account_center.not_enabled' || payload.code === 'account_center.field_not_editable') {
        return 'LecSSO 账户中心暂未开放该字段编辑权限，请联系管理员开启。';
      }
      if (payload.code === 'storage.not_configured') {
        return 'LecSSO 暂未配置头像存储服务，可改用 HTTPS 头像链接。';
      }
      if (payload.code === 'guard.file_size_exceeded') {
        return '图片体积超过限制，请选择 10MB 以内的图片。';
      }
      if (payload.code === 'guard.mime_type_not_allowed') {
        return '仅支持 PNG / JPG / WEBP / GIF / BMP 格式图片。';
      }
      if (payload.message) return payload.message;
    } catch {
      // 忽略非 JSON 响应
    }
    return `${fallback}（HTTP ${res.status}）`;
  }

  /** 复用 Logto Account API：上传本地头像到 /api/my-account/user-assets/avatar 并写回 /api/my-account。 */
  async uploadAvatarFromFile(filePath: string): Promise<AccountActionResult> {
    const epoch = this.authEpoch;
    const subject = this.profile?.subject;
    const token = await this.getApiToken('sso');
    if (!this.isSameSession(epoch, subject)) {
      return { ok: false, cancelled: true };
    }
    if (!token) {
      return { ok: false, message: '登录状态已失效，请重新登录 LecSSO。' };
    }
    try {
      const stat = await fs.stat(filePath);
      if (stat.size > 10 * 1024 * 1024) {
        return { ok: false, message: '头像图片不能超过 10MB，请压缩后再上传。' };
      }
      const ext = path.extname(filePath).toLowerCase();
      const mimeMap: Record<string, string> = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
        '.bmp': 'image/bmp',
      };
      const mimeType = mimeMap[ext];
      if (!mimeType) {
        return { ok: false, message: '仅支持 PNG / JPG / WEBP / GIF / BMP 格式的图片。' };
      }
      const buf = await fs.readFile(filePath);
      if (!this.isSameSession(epoch, subject)) {
        return { ok: false, cancelled: true };
      }
      const form = new FormData();
      form.append('file', new Blob([buf], { type: mimeType }), path.basename(filePath));

      const cfg = getOrbitEndpoints();
      const uploadRes = await fetch(`${cfg.ssoEndpoint}/api/my-account/user-assets/avatar`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        body: form,
      });
      if (!this.isSameSession(epoch, subject)) {
        return { ok: false, cancelled: true };
      }
      if (!uploadRes.ok) {
        return {
          ok: false,
          message: await this.extractLogtoErrorMessage(uploadRes, '上传头像失败'),
        };
      }
      const uploaded = (await uploadRes.json()) as { url?: string };
      if (!this.isSameSession(epoch, subject)) {
        return { ok: false, cancelled: true };
      }
      if (!uploaded.url) {
        return { ok: false, message: 'LecSSO 未返回有效的头像地址。' };
      }
      const patchToken = await this.getApiToken('sso');
      if (!this.isSameSession(epoch, subject)) {
        return { ok: false, cancelled: true };
      }
      if (!patchToken) {
        return { ok: false, message: '登录状态已失效，请重新登录 LecSSO。' };
      }
      return await this.patchAvatarUrl(uploaded.url, epoch, subject, patchToken);
    } catch (err) {
      if (!this.isSameSession(epoch, subject)) {
        return { ok: false, cancelled: true };
      }
      return {
        ok: false,
        message: err instanceof Error ? err.message : '读取或上传头像文件失败。',
      };
    }
  }

  /** 复用 Logto Account API：PATCH /api/my-account 更新头像并同步本地与业务 JWT 缓存。 */
  async updateAvatarUrl(avatarUrl: string | null): Promise<AccountActionResult> {
    const epoch = this.authEpoch;
    const subject = this.profile?.subject;
    const token = await this.getApiToken('sso');
    if (!this.isSameSession(epoch, subject)) {
      return { ok: false, cancelled: true };
    }
    if (!token) {
      return { ok: false, message: '登录状态已失效，请重新登录 LecSSO。' };
    }
    return this.patchAvatarUrl(avatarUrl, epoch, subject, token);
  }

  private async patchAvatarUrl(
    avatarUrl: string | null,
    epoch: number,
    subject: string | undefined,
    token: string,
  ): Promise<AccountActionResult> {
    if (!this.isSameSession(epoch, subject)) {
      return { ok: false, cancelled: true };
    }
    try {
      const cfg = getOrbitEndpoints();
      const res = await fetch(`${cfg.ssoEndpoint}/api/my-account`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ avatar: avatarUrl }),
      });
      if (!this.isSameSession(epoch, subject)) {
        return { ok: false, cancelled: true };
      }
      if (!res.ok) {
        return {
          ok: false,
          message: await this.extractLogtoErrorMessage(res, '更新头像失败'),
        };
      }
      if (!this.isSameSession(epoch, subject)) {
        return { ok: false, cancelled: true };
      }
      if (this.profile) {
        this.profile = {
          ...this.profile,
          avatar: avatarUrl ?? undefined,
        };
        this.persistProfile(this.profile);
      }
      // 失效旧 Orbit/Punch 业务 JWT 及权限缓存，使后续考勤/周榜刷新拿到最新头像与权限 claim
      this.tokenCache.delete('orbit');
      this.sessionPermissions = null;
      const auth = this.getState();
      this.emit(auth);
      return { ok: true, auth, message: avatarUrl ? '头像已更新并同步至 LecSSO。' : '已恢复默认头像。' };
    } catch (err) {
      if (!this.isSameSession(epoch, subject)) {
        return { ok: false, cancelled: true };
      }
      return {
        ok: false,
        message: err instanceof Error ? err.message : '更新头像失败，请检查网络连接。',
      };
    }
  }

  /** 复用 Logto Account API 两步改密：POST /api/verifications/password -> POST /api/my-account/password。 */
  async changePassword(input: ChangePasswordInput): Promise<AccountActionResult> {
    const epoch = this.authEpoch;
    const subject = this.profile?.subject;
    const token = await this.getApiToken('sso');
    if (!this.isSameSession(epoch, subject)) {
      return { ok: false, cancelled: true };
    }
    if (!token) {
      return { ok: false, message: '登录状态已失效，请重新登录 LecSSO。' };
    }
    try {
      const cfg = getOrbitEndpoints();
      const verifyRes = await fetch(`${cfg.ssoEndpoint}/api/verifications/password`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ password: input.currentPassword }),
      });
      if (!this.isSameSession(epoch, subject)) {
        return { ok: false, cancelled: true };
      }
      if (!verifyRes.ok) {
        return {
          ok: false,
          message: await this.extractLogtoErrorMessage(verifyRes, '校验当前密码失败'),
        };
      }
      const { verificationRecordId } = (await verifyRes.json()) as { verificationRecordId?: string };
      if (!this.isSameSession(epoch, subject)) {
        return { ok: false, cancelled: true };
      }
      if (!verificationRecordId) {
        return { ok: false, message: '未能获取 LecSSO 身份校验凭据，请重试。' };
      }

      const updateRes = await fetch(`${cfg.ssoEndpoint}/api/my-account/password`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'logto-verification-id': verificationRecordId,
        },
        body: JSON.stringify({ password: input.newPassword }),
      });
      if (!this.isSameSession(epoch, subject)) {
        return { ok: false, cancelled: true };
      }
      if (!updateRes.ok) {
        return {
          ok: false,
          message: await this.extractLogtoErrorMessage(updateRes, '修改密码失败'),
        };
      }
      return { ok: true, message: '密码修改成功，已同步至 LecSSO 统一身份中心。' };
    } catch (err) {
      if (!this.isSameSession(epoch, subject)) {
        return { ok: false, cancelled: true };
      }
      return {
        ok: false,
        message: err instanceof Error ? err.message : '修改密码失败，请检查网络连接。',
      };
    }
  }

  private async fetchVerifiedSessionPermissions(
    epoch: number,
    subject: string | undefined,
  ): Promise<OrbitPermission[] | undefined> {
    const orbitToken = await this.getApiToken('orbit');
    if (!this.isSameSession(epoch, subject)) {
      throw new Error('登录状态已失效，请重新登录 LecSSO。');
    }
    if (!orbitToken) {
      return this.getValidSessionPermissions(epoch, subject);
    }
    const cachedOrbit = this.tokenCache.get('orbit');
    const snapshotExpiresAt =
      cachedOrbit && cachedOrbit.accessToken === orbitToken
        ? cachedOrbit.expiresAt
        : Date.now() + 60_000;
    try {
      const cfg = getOrbitEndpoints();
      const res = await fetch(`${cfg.orbitApiBase}/api/v1/me`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${orbitToken}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!this.isSameSession(epoch, subject)) {
        throw new Error('登录状态已失效，请重新登录 LecSSO。');
      }
      if (res.status === 401) {
        throw new Error('登录状态已失效，请重新登录 LecSSO。');
      }
      if (res.status === 403) {
        if (subject) {
          this.sessionPermissions = {
            epoch,
            subject,
            orbitToken,
            expiresAt: snapshotExpiresAt,
            permissions: [],
          };
        }
        return [];
      }
      if (!res.ok) {
        return this.getValidSessionPermissions(epoch, subject, orbitToken);
      }
      const data = (await res.json().catch(() => null)) as { userId?: unknown; permissions?: unknown } | null;
      if (!this.isSameSession(epoch, subject)) {
        throw new Error('登录状态已失效，请重新登录 LecSSO。');
      }
      if (!data || !Array.isArray(data.permissions)) {
        return this.getValidSessionPermissions(epoch, subject, orbitToken);
      }
      if (!subject || typeof data.userId !== 'string' || data.userId !== subject) {
        return [];
      }
      const verified = data.permissions.filter(
        (value): value is OrbitPermission =>
          typeof value === 'string' && AuthService.ORBIT_PERMISSION_SET.has(value),
      );
      this.sessionPermissions = {
        epoch,
        subject,
        orbitToken,
        expiresAt: snapshotExpiresAt,
        permissions: verified,
      };
      return [...verified];
    } catch (err) {
      if (err instanceof Error && err.message === '登录状态已失效，请重新登录 LecSSO。') {
        throw err;
      }
      return this.getValidSessionPermissions(epoch, subject, orbitToken);
    }
  }

  private async requestStudioInvites<T>(method: 'GET' | 'POST', schema: z.ZodType<T>, suffix = '', input?: CreateStudioInvite): Promise<T | null> {
    const epoch = this.authEpoch;
    const state = this.getState();
    const subject = state.profile?.subject;
    if (!state.authenticated || !state.isStudioMember) return null;
    const permissions = await this.fetchVerifiedSessionPermissions(epoch, subject);
    if (!this.isSameSession(epoch, subject)) throw new Error('登录状态已失效，请重新登录 LecSSO。');
    const effectiveState: AuthState = permissions !== undefined ? { ...state, permissions } : state;
    if (!canManageStudioInvites(effectiveState)) return null;
    const token = await this.getApiToken('sso');
    if (!token || !this.isSameSession(epoch, subject)) throw new Error('登录状态已失效，请重新登录 LecSSO。');
    const res = await fetch(`${getOrbitEndpoints().ssoEndpoint}/api/lec/studio-invites${suffix}`, {
      method,
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${token}`, ...(input && { 'Content-Type': 'application/json' }) },
      body: input && JSON.stringify(input),
    });
    if (res.status === 401) throw new Error('登录状态已失效，请重新登录 LecSSO。');
    if (res.status === 403) return null;
    if (!res.ok) throw new Error(await this.extractLogtoErrorMessage(res, '邀请码操作失败'));
    const parsed = schema.safeParse(await res.json());
    if (!parsed.success) throw new Error('LecSSO 返回的邀请码数据格式异常。');
    return parsed.data;
  }

  async listStudioInvites() {
    return (await this.requestStudioInvites('GET', studioInviteListSchema))?.items ?? null;
  }

  createStudioInvite(input: CreateStudioInvite) {
    return this.requestStudioInvites('POST', studioInviteSchema, '', input);
  }

  revokeStudioInvite(id: string) {
    return this.requestStudioInvites('POST', studioInviteSchema, `/${encodeURIComponent(id)}/revoke`);
  }

  /** 查询 LecSSO 当前账号已启用的第三方社交连接器与绑定状态（GitHub / 飞书等）。 */
  async getSocialConnections(): Promise<SocialConnectionsResult> {
    const token = await this.getApiToken('sso');
    if (!token) {
      return { ok: false, items: [], message: '登录状态已失效，请重新登录 LecSSO。' };
    }
    try {
      const cfg = getOrbitEndpoints();
      const res = await fetch(`${cfg.ssoEndpoint}/api/lec/account/me`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      });
      if (!res.ok) {
        return {
          ok: false,
          items: [],
          message: await this.extractLogtoErrorMessage(res, '获取第三方账号绑定状态失败'),
        };
      }
      const data = (await res.json()) as { socialConnections?: unknown };
      const rawItems = Array.isArray(data.socialConnections) ? data.socialConnections : [];
      const items: SocialConnectionItem[] = rawItems
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) &&
            typeof item === 'object' &&
            typeof (item as Record<string, unknown>).connectorId === 'string' &&
            typeof (item as Record<string, unknown>).target === 'string',
        )
        .map((item) => {
          const rawIdentity =
            item.identity && typeof item.identity === 'object'
              ? (item.identity as Record<string, unknown>)
              : null;
          const resolveIdentity = () => {
            if (rawIdentity && typeof rawIdentity.userId === 'string') {
              return {
                userId: rawIdentity.userId,
                username: typeof rawIdentity.username === 'string' ? rawIdentity.username : null,
                name: typeof rawIdentity.name === 'string' ? rawIdentity.name : null,
                email: typeof rawIdentity.email === 'string' ? rawIdentity.email : null,
                avatar: typeof rawIdentity.avatar === 'string' ? rawIdentity.avatar : null,
                profileUrl:
                  typeof rawIdentity.profileUrl === 'string' ? rawIdentity.profileUrl : null,
              };
            }
            return null;
          };
          return {
            connectorId: String(item.connectorId),
            target: String(item.target),
            name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : String(item.target),
            linked: Boolean(item.linked),
            identity: resolveIdentity(),
          };
        });

      return { ok: true, items };
    } catch (err) {
      return {
        ok: false,
        items: [],
        message: err instanceof Error ? err.message : '获取第三方账号绑定状态失败，请检查网络连接。',
      };
    }
  }

  /** 从 Orbit 后端 /api/v1/members 拉取全量已同步的工作室成员公开名片（含届别、角色与 GitHub/飞书公开绑定）。 */
  private async fetchMembersFromOrbit(token: string): Promise<StudioMembersResult> {
    const cfg = getOrbitEndpoints();
    try {
      const res = await fetch(`${cfg.orbitApiBase}/api/v1/members`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        return {
          ok: false,
          items: [],
          message: `获取工作室成员名片失败（HTTP ${res.status}）`,
        };
      }
      const data = (await res.json()) as {
        items?: Array<{
          userId?: string;
          username?: string;
          displayName?: string;
          avatar?: string;
          isCaptain?: boolean;
          enrollYear?: number | null;
          roles?: string[];
          social?: {
            github?: {
              username?: string | null;
              name?: string | null;
              avatar?: string | null;
              profileUrl?: string | null;
            } | null;
            feishu?: {
              name?: string | null;
              enName?: string | null;
              avatar?: string | null;
              linked?: boolean;
            } | null;
          };
        }>;
      };
      const raw = Array.isArray(data.items) ? data.items : [];
      const items: StudioMemberCard[] = raw
        .filter((m) => Boolean(m?.userId))
        .map((m) => ({
          id: String(m.userId),
          username: m.username?.trim() || null,
          name: m.displayName?.trim() || m.username?.trim() || null,
          avatar: m.avatar?.trim() || null,
          enrollYear: typeof m.enrollYear === 'number' ? m.enrollYear : null,
          roles:
            (function resolveRoles() {
              if (Array.isArray(m.roles) && m.roles.length > 0) {
                return m.roles;
              }
              if (m.isCaptain) {
                return [StudioRole.Captain];
              }
              return [StudioRole.Member];
            })(),
          social: {
            github: m.social?.github
              ? {
                  username: m.social.github.username ?? null,
                  name: m.social.github.name ?? null,
                  avatar: m.social.github.avatar ?? null,
                  profileUrl: m.social.github.profileUrl ?? null,
                }
              : null,
            feishu: m.social?.feishu
              ? {
                  name: m.social.feishu.name ?? null,
                  enName: m.social.feishu.enName ?? null,
                  avatar: m.social.feishu.avatar ?? null,
                  linked: Boolean(m.social.feishu.linked),
                }
              : null,
          },
        }));
      return { ok: true, items };
    } catch (err) {
      return {
        ok: false,
        items: [],
        message: err instanceof Error ? err.message : '获取工作室成员列表失败，请检查网络连接。',
      };
    }
  }

  /** 查询 lec-studio 工作室全体正式成员公开名片（优先 Orbit 后端实时花名册，免去多余 404 往返）。 */
  async listStudioMembers(): Promise<StudioMembersResult> {
    const orbitToken = await this.getApiToken('orbit');
    if (!orbitToken) {
      return { ok: false, items: [], message: '登录状态已失效，请重新登录 LecSSO。' };
    }
    const orbitRes = await this.fetchMembersFromOrbit(orbitToken);
    if (orbitRes.ok && orbitRes.items.length > 0) {
      return orbitRes;
    }
    const ssoToken = await this.getApiToken('sso');
    if (!ssoToken) {
      return orbitRes.ok
        ? orbitRes
        : { ok: false, items: [], message: orbitRes.message || '登录状态已失效，请重新登录 LecSSO。' };
    }
    try {
      const cfg = getOrbitEndpoints();
      const res = await fetch(`${cfg.ssoEndpoint}/api/lec/studio/members`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${ssoToken}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        return orbitRes.ok
          ? orbitRes
          : {
              ok: false,
              items: [],
              message: orbitRes.message || (await this.extractLogtoErrorMessage(res, '获取工作室成员列表失败')),
            };
      }
      const data = (await res.json()) as { items?: unknown };
      const rawItems = Array.isArray(data.items) ? data.items : [];
      const items: StudioMemberCard[] = rawItems
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) && typeof item === 'object' && typeof (item as Record<string, unknown>).id === 'string',
        )
        .map((item) => {
          const social =
            item.social && typeof item.social === 'object'
              ? (item.social as Record<string, unknown>)
              : {};
          const rawGh =
            social.github && typeof social.github === 'object'
              ? (social.github as Record<string, unknown>)
              : null;
          const rawFs =
            social.feishu && typeof social.feishu === 'object'
              ? (social.feishu as Record<string, unknown>)
              : null;

          const resolveFeishu = () => {
            if (rawFs) {
              return {
                name: typeof rawFs.name === 'string' ? rawFs.name : null,
                enName: typeof rawFs.enName === 'string' ? rawFs.enName : null,
                avatar: typeof rawFs.avatar === 'string' ? rawFs.avatar : null,
                linked: Boolean(rawFs.linked),
              };
            }
            return null;
          };
          const resolveGithub = () => {
            if (rawGh) {
              return {
                username: typeof rawGh.username === 'string' ? rawGh.username : null,
                name: typeof rawGh.name === 'string' ? rawGh.name : null,
                avatar: typeof rawGh.avatar === 'string' ? rawGh.avatar : null,
                profileUrl: typeof rawGh.profileUrl === 'string' ? rawGh.profileUrl : null,
              };
            }
            return null;
          };
          return {
            id: String(item.id),
            username: typeof item.username === 'string' ? item.username : null,
            name: typeof item.name === 'string' ? item.name : null,
            avatar: typeof item.avatar === 'string' ? item.avatar : null,
            enrollYear: typeof item.enrollYear === 'number' ? item.enrollYear : null,
            roles: Array.isArray(item.roles)
              ? item.roles.filter((r): r is string => typeof r === 'string')
              : [],
            social: {
              github: resolveGithub(),
              feishu: resolveFeishu(),
            },
          };
        });

      return { ok: true, items };
    } catch (err) {
      return {
        ok: false,
        items: [],
        message: err instanceof Error ? err.message : '获取工作室成员列表失败，请检查网络连接。',
      };
    }
  }

  async signOut(): Promise<AuthState> {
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
  }

  private async revokeNativeRefreshToken(nativeToken: string): Promise<void> {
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
  }
}
