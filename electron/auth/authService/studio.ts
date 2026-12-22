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

export const studioRepo = {
  async fetchVerifiedSessionPermissions(
    this: AuthHost,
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
          typeof value === 'string' && ORBIT_PERMISSION_SET.has(value),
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
  },

  async requestStudioInvites<T>(this: AuthHost, method: 'GET' | 'POST', schema: z.ZodType<T>, suffix = '', input?: CreateStudioInvite): Promise<T | null> {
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
  },

  async listStudioInvites(this: AuthHost) {
    return (await this.requestStudioInvites('GET', studioInviteListSchema))?.items ?? null;
  },

  createStudioInvite(this: AuthHost, input: CreateStudioInvite) {
    return this.requestStudioInvites('POST', studioInviteSchema, '', input);
  },

  revokeStudioInvite(this: AuthHost, id: string) {
    return this.requestStudioInvites('POST', studioInviteSchema, `/${encodeURIComponent(id)}/revoke`);
  },

  async fetchMembersFromOrbit(this: AuthHost, token: string): Promise<StudioMembersResult> {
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
  },

  async listStudioMembers(this: AuthHost): Promise<StudioMembersResult> {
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
  },
};

export type StudioRepo = typeof studioRepo;
