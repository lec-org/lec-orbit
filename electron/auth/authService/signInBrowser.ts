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

export const signInBrowserRepo = {
  createLoopbackCallback(this: AuthHost, expectedState: string): Promise<{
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
          `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Orbit 登录</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;background:#f5f7fb;color:#0f172a}.card{background:#fff;border:1px solid rgba(15,23,42,.08);border-radius:18px;padding:28px 34px;box-shadow:0 16px 40px rgba(15,23,42,.08);text-align:center;max-width:360px}h2{margin:0 0 8px;font-size:18px}p{margin:0;font-size:13px;color:#475569;line-height:1.6}</style></head><body><div class="card"><h2>${ok ? 'Orbit 登录已授权' : '授权未完成'}</h2><p>${ok ? '认证已完成，正在自动返回 Orbit 桌面端，可关闭此标签页。' : '授权校验未通过或已取消，请返回 Orbit 客户端重试。'}</p></div></body></html>`,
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
  },

  async signInWithEmbeddedWindow(
    this: AuthHost,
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
          () => rejectWait(new Error('浏览器登录已超时（5 分钟），请重新点击登录。')),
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
  },

  async exchangeCodeAndPersist(
    this: AuthHost,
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

    const nextEpoch = ++this.authEpoch;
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
  },
};

export type SignInBrowserRepo = typeof signInBrowserRepo;
