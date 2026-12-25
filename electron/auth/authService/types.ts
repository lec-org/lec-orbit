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
import type { AccountRepo } from './account';
import type { SessionRepo } from './session';
import type { SignInBrowserRepo } from './signInBrowser';
import type { SignInExperienceRepo } from './signInExperience';
import type { StudioRepo } from './studio';
import type { TokensRepo } from './tokens';

export const ORBIT_SHARED_PARTITION = 'persist:lec-orbit';
export const MEMORY_SHARED_PARTITION = 'lec-orbit';
export const DEVICE_SESSION_PATH = '/api/lec/orbit-device-sessions';
export const EXTERNAL_CANCELLED = '已取消浏览器登录。';
export const EXPERIENCE_CANCELLED = '登录会话已过期，请重新输入账号和密码。';

export interface OidcDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  revocation_endpoint?: string;
}

export interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  id_token?: string;
  device_credential?: string;
}

export class OAuthTokenError extends Error {
  constructor(readonly status: number, readonly code?: string, readonly description?: string) {
    super(`换取 LecSSO Token 失败（HTTP ${status}）`);
  }
}

export interface ParsedSetCookie {
  name: string;
  value: string;
  path?: string;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
  expirationDate?: number;
}

export interface PendingExperienceFlow {
  attempt: number;
  rememberDevice: boolean;
  redirectUri: string;
  state: string;
  verifier: string;
  cookies: Map<string, ParsedSetCookie>;
  server: http.Server;
}

export interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

export const DEFAULT_SCOPE = [
  'openid',
  'profile',
  'offline_access',
  'custom_data',
  'urn:logto:scope:organizations',
  'urn:logto:scope:organization_roles',
  'orbit:read',
  ...Object.values(OrbitPermission),
].join(' ');
export const REFRESH_SECRET_KEY = 'refresh:campus';

export type TokenSlot = 'sso' | 'orbit';
export type ApiTokenTarget = 'orbit' | 'sso' | 'punch';

/** 将外部令牌目标规范化为两类缓存槽：sso（不透明令牌）与 orbit（Orbit/Punch 统一资源 JWT）。 */
export function normalizeTokenSlot(target: ApiTokenTarget): TokenSlot {
  return target === 'sso' ? 'sso' : 'orbit';
}

export const studioInviteSchema = z.object({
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
export const studioInviteListSchema = z.object({ items: z.array(studioInviteSchema) });

export function decodeJwtPayload(token: string): Record<string, unknown> {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return {};
    const json = Buffer.from(parts[1]!, 'base64url').toString('utf8');
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function isProviderSubject(subject: unknown): subject is string {
  return typeof subject === 'string' && subject.trim().length > 0;
}

export function parseSetCookieHeaders(headers: Headers): ParsedSetCookie[] {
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

export function cookieHeaderFromMap(jar: Map<string, ParsedSetCookie>): string {
  return [...jar.values()].map((c) => `${c.name}=${c.value}`).join('; ');
}


export const ORBIT_PERMISSION_SET = new Set<string>(Object.values(OrbitPermission));

export interface AuthHost
  extends SessionRepo,
    TokensRepo,
    SignInExperienceRepo,
    SignInBrowserRepo,
    AccountRepo,
    StudioRepo {
  profile: AuthUserProfile | null;
  tokenCache: Map<TokenSlot, CachedToken>;
  sessionPermissions: {
    epoch: number;
    subject: string;
    orbitToken: string;
    expiresAt: number;
    permissions: OrbitPermission[];
  } | null;
  discoveryPromise: Promise<OidcDiscovery> | null;
  pendingFlow: PendingExperienceFlow | null;
  refreshChain: Promise<unknown>;
  authEpoch: number;
  signInAttempt: number;
  restoreFlight: { epoch: number; promise: Promise<AuthState> } | null;
  restoreStatus: AuthState['restoreStatus'];
  notice: AuthState['notice'];
  secureAvailable: boolean;
  nativePersisted: boolean;
  ignoreLegacyLogin: boolean;
  nativeRefreshToken: string | null;
  deviceRecord: DeviceSessionRecord | null;
  deviceDisk: 'absent' | 'saved' | 'unusable';
  pendingEnrollment: { request: Promise<DeviceSessionRecord>; revokeOnLogout: boolean } | null;
  deviceRefresh: { deviceId: string; request: Promise<TokenResponse> } | null;
  partition: string;
  sharedSession: Session | null;
  cookieChain: Promise<unknown>;
  keepAliveTimer: NodeJS.Timeout | null;
  pendingExternalCancel: (() => void) | null;
  resumeHandler: (() => void) | null;
  listeners: Set<(state: AuthState) => void>;
  onSessionInvalidated?: () => void;
  advanceSession(): number;
  readonly secrets: SecretStore;
  readonly configStore?: ConfigStore;
  readonly deviceStore?: DeviceSessionStore;
  readonly beforeClearCookies?: () => Promise<void>;
  fetchVerifiedSessionPermissions(epoch: number, subject: string | undefined): Promise<OrbitPermission[] | undefined>;
}
