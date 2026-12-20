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

export const signInExperienceRepo = {
  cleanupPendingFlow(this: AuthHost): void {
    if (!this.pendingFlow) return;
    try {
      this.pendingFlow.server.close();
    } catch {
      // 忽略关闭异常
    }
    this.pendingFlow = null;
  },

  beginSignIn(this: AuthHost): number {
    const attempt = ++this.signInAttempt;
    this.pendingExternalCancel?.();
    this.cleanupPendingFlow();
    return attempt;
  },

  assertSignInAttempt(this: AuthHost, attempt: number, message = EXPERIENCE_CANCELLED): void {
    if (attempt !== this.signInAttempt) throw new Error(message);
  },

  async experienceRequest(
    this: AuthHost,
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
  },

  async signInWithPassword(this: AuthHost, input: PasswordSignInInput): Promise<SignInStepResult> {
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
          message: String(initRes.json.message ?? '无法初始化 LecSSO 登录会话，请尝试浏览器快捷登录。'),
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
          message: String(verifyRes.json.message ?? '账号或密码错误，请核对 Handle 后重试。'),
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
  },

  async verifyMfa(this: AuthHost, input: MfaVerifyInput): Promise<SignInStepResult> {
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
        return 'MFA 校验失败，请重试。';
      };
      return {
        status: 'error',
        message: getMfaErrorMessage(),
        canFallbackWeb: true,
      };
    }
  },

  async submitExperienceFlow(this: AuthHost, flow: PendingExperienceFlow): Promise<SignInStepResult> {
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
        message: String(submitRes.json.message ?? '需要补充额外安全校验，请点击下方使用浏览器快捷登录。'),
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
        message: '未能自动完成授权回调，请重试或点击下方使用浏览器快捷登录。',
        canFallbackWeb: true,
      };
    }

    const epoch = await this.exchangeCodeAndPersist(authCode, flow.redirectUri, flow.verifier, flow, flow.cookies);
    if (this.authEpoch !== epoch) throw new Error(EXPERIENCE_CANCELLED);
    return this.finishSignIn(epoch, EXPERIENCE_CANCELLED);
  },

  cancelExternalSignIn(this: AuthHost): void {
    if (this.pendingExternalCancel) {
      this.signInAttempt += 1;
      const cancel = this.pendingExternalCancel;
      this.pendingExternalCancel = null;
      cancel();
    }
  },
};

export type SignInExperienceRepo = typeof signInExperienceRepo;
