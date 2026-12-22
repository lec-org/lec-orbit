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

export const accountRepo = {
  async fetchApproveChallenge(this: AuthHost, challengeId: string): Promise<OrbitChallengeDetail> {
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
  },

  async submitApproveDecision(
    this: AuthHost,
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
  },

  async getApprovalToken(this: AuthHost): Promise<string | null> {
    const epoch = this.authEpoch;
    if (this.isDeviceMode()) throw new Error('设备记住登录不能批准外部浏览器登录请求。');
    const token = await this.getApiToken('sso');
    return this.authEpoch === epoch && !this.isDeviceMode() ? token : null;
  },

  async extractLogtoErrorMessage(this: AuthHost, res: Response, fallback: string): Promise<string> {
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
  },

  async uploadAvatarFromFile(this: AuthHost, filePath: string): Promise<AccountActionResult> {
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
  },

  async updateAvatarUrl(this: AuthHost, avatarUrl: string | null): Promise<AccountActionResult> {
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
  },

  async patchAvatarUrl(
    this: AuthHost,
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
  },

  async changePassword(this: AuthHost, input: ChangePasswordInput): Promise<AccountActionResult> {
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
  },

  async getSocialConnections(this: AuthHost): Promise<SocialConnectionsResult> {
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
  },
};

export type AccountRepo = typeof accountRepo;
