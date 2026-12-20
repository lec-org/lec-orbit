import { MiniAppInstallStage, MiniAppKind } from '../../../../src/shared/business-enums';
import { OfficialFloating } from '../../../officialFloating';
import type { FloatingBallState, QuickPunchRequest, FloatingPunchResult } from '../../../../src/shared/ipc';
import { OfficialPet } from '../../../officialPet';
import { verifyOfficialOverlay } from '../../../officialOverlay';
import { MiniAppReminderScheduler } from '../../../reminders/miniAppReminderScheduler';
import { createOverlay } from '../../overlay';
import { WorkspaceDisplayMode } from '../../../../src/shared/business-enums';
/**
 * Orbit 工坊三态无损容器管理器（MiniAppContainerManager）：
 * - 独立会话分区：每个应用运行在 `persist:orbit-app-<appId>`，绝不共享 Orbit 主认证 Cookie
 * - 引擎级协议宿主：`orbit-app://<appId>/...` 自动处理 Unity `.br/.gz`、Godot 4 `SharedArrayBuffer` (COOP/COEP) 与 Cocos WebGL
 * - 三态无损切换：`sidepanel`（右侧伴随栏）↔ `workspace`（主区全幅）↔ `standalone`（独立窗口）
 *   基于 Electron 40 `WebContentsView` 跨窗迁宿（removeChildView -> addChildView），切换时零刷新、零进度丢失
 * - 基于 `event.sender.id` 的强隔离 SDK IPC 路由（防跨应用伪造 appId）
 */
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Notification,
  nativeTheme,
  protocol,
  session,
  shell,
  WebContentsView,
  type MessageBoxOptions,
} from 'electron';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { getOrbitEndpoints } from '../../../../src/shared/env';
import type { AuthState, ThemePreference } from '../../../../src/shared/ipc';
import {
  MINIAPP_ECONOMY_LIMITS,
  MINIAPP_INSTALL_CANCELLED_MESSAGE,
  MiniAppDisplayModeSchema,
  MiniAppSpendInputSchema,
  MiniAppTipInputSchema,
  MiniAppWagerCreateInputSchema,
  OrbitAppManifestSchema,
  type InstalledMiniAppRecord,
  type MiniAppBounds,
  type MiniAppDisplayMode,
  type MiniAppInstallProgress,
  type MiniAppLaunchDevUrlInput,
  type MiniAppLaunchInput,
  type MiniAppLaunchLocalDirInput,
  type MiniAppLaunchRoomContext,
  type MiniAppLaunchSource,
  type MiniAppRuntimeSnapshot,
  type OrbitAppManifest,
  type RunningMiniAppState,
} from '../../../../src/shared/miniapp';
import type { LocalDB } from '../../../storage/localDb';
import { safeSendToWindow } from '../../../windows/safeSend';
import type { MiniAppPackageManager } from '../../packageManager';
import {
  buildContainerSecurityHeaders,
  resolveAssetHeaders,
  resolveSafeBundleFile,
} from '../../protocolHeaders';
import { MINIAPP_PROTOCOL_SCHEME, STANDALONE_HEADER_HEIGHT, registerMiniAppProtocolScheme, ActiveProtocolTarget, RunningMiniAppInstance, ContainerManagerDeps, isLocalhostDevUrl, ContainerHost } from '../types';
import type { SdkShared } from './index';

export function registerMultiplayerSdkIpc(this: ContainerHost, shared: SdkShared): void {
  const { resolveCaller, officialCaller } = shared;

    ipcMain.handle('orbit:sdk:storage:get', async (event, rawKey) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.manifest.permissions.scopes.includes('storage.cloud')) {
        throw new Error('应用未声明 storage.cloud 权限');
      }
      const key = z.string().trim().min(1).max(128).parse(rawKey);
      if (inst.source === 'installed') {
        const remote = await this.cloudKvGet(inst.appId, key);
        if (remote.ok) {
          if (remote.value !== null) {
            this.deps.localDb.setMiniAppKv(
              this.deps.getScopeKey(),
              inst.appId,
              key,
              JSON.stringify(remote.value),
            );
          }
          return remote.value;
        }
      }
      const cached = this.deps.localDb.getMiniAppKv(this.deps.getScopeKey(), inst.appId, key);
      if (cached === null) return null;
      try {
        return JSON.parse(cached) as unknown;
      } catch {
        return cached;
      }
    });

    ipcMain.handle('orbit:sdk:storage:set', async (event, raw) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.manifest.permissions.scopes.includes('storage.cloud')) {
        throw new Error('应用未声明 storage.cloud 权限');
      }
      const payload = z.object({ key: z.string().trim().min(1).max(128), value: z.unknown() }).parse(raw);
      const serialized = JSON.stringify(payload.value ?? null);
      if (Buffer.byteLength(serialized, 'utf8') > 64 * 1024) {
        throw new Error('单条存档大小不能超过 64 KB');
      }
      this.deps.localDb.setMiniAppKv(this.deps.getScopeKey(), inst.appId, payload.key, serialized);
      if (inst.source === 'installed') {
        await this.cloudKvSet(inst.appId, payload.key, payload.value);
      }
    });

    ipcMain.handle('orbit:sdk:storage:remove', async (event, rawKey) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.manifest.permissions.scopes.includes('storage.cloud')) {
        throw new Error('应用未声明 storage.cloud 权限');
      }
      const key = z.string().trim().min(1).max(128).parse(rawKey);
      this.deps.localDb.deleteMiniAppKv(this.deps.getScopeKey(), inst.appId, key);
      if (inst.source === 'installed') {
        await this.cloudKvDelete(inst.appId, key);
      }
    });

    ipcMain.handle('orbit:sdk:storage:keys', async (event) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.manifest.permissions.scopes.includes('storage.cloud')) {
        throw new Error('应用未声明 storage.cloud 权限');
      }
      if (inst.source === 'installed') {
        const remoteKeys = await this.cloudKvKeys(inst.appId);
        if (remoteKeys !== null) return remoteKeys;
      }
      return this.deps.localDb.listMiniAppKvKeys(this.deps.getScopeKey(), inst.appId);
    });

    ipcMain.handle('orbit:sdk:ui:toast', (event, raw) => {
      const inst = resolveCaller(event.sender.id);
      const payload = z
        .object({
          message: z.string().trim().min(1).max(160),
          tone: z.enum(['info', 'success', 'warning', 'error']).optional(),
        })
        .parse(raw);
      this.deps.onToastRequested({
        appId: inst.appId,
        appName: inst.manifest.name,
        message: payload.message,
        tone: payload.tone ?? 'info',
      });
    });

    ipcMain.handle('orbit:sdk:ui:requestMode', (event, rawMode) => {
      const inst = resolveCaller(event.sender.id);
      const targetMode = MiniAppDisplayModeSchema.parse(rawMode);
      if (!inst.manifest.window.supportedModes.includes(targetMode)) {
        return false;
      }
      this.switchMode(inst.appId, targetMode);
      return true;
    });

    ipcMain.handle('orbit:sdk:clipboard:writeText', (event, rawText) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.manifest.permissions.scopes.includes('clipboard')) {
        throw new Error('应用未在 manifest 中声明 clipboard 权限');
      }
      clipboard.writeText(z.string().max(50_000).parse(rawText));
    });

    // ── Nakama 游戏联机 BaaS 单点换票 IPC（由 Orbit 服务端隔离持有 Server Key）──
    ipcMain.handle('orbit:sdk:multiplayer:getNakamaSession', async (event) => {
      const inst = resolveCaller(event.sender.id);
      const token = await this.deps.getOrbitApiToken();
      if (!token) throw new Error('尚未登录 Orbit，无法获取联机会话');
      const base = getOrbitEndpoints().orbitApiBase;
      const resp = await fetch(`${base}/api/v1/nakama/session`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ appId: inst.appId }),
      });
      if (!resp.ok) {
        const body = (await resp.json().catch(() => null)) as { error?: string; message?: string } | null;
        throw new Error(body?.message || body?.error || `获取 Nakama 联机会话失败（HTTP ${resp.status}）`);
      }
      return resp.json();
    });

    // ── 工坊组队邀请与直达房间 IPC（SDK v1.3.0）──
    ipcMain.handle('orbit:sdk:multiplayer:listStudioMembers', async (event, rawOptions) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.manifest.permissions.scopes.includes('user.profile')) {
        throw new Error('应用未在 manifest 中声明 user.profile 权限，无法读取工作室成员列表');
      }
      const options = z
        .object({ includeSelf: z.boolean().optional() })
        .optional()
        .parse(rawOptions);
      const token = await this.deps.getOrbitApiToken();
      if (!token) throw new Error('尚未登录 Orbit，无法读取工作室成员列表');
      const base = getOrbitEndpoints().orbitApiBase;
      const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
      const [membersResp, presenceResp] = await Promise.all([
        fetch(`${base}/api/v1/members`, { headers }),
        fetch(`${base}/api/v1/apps/presence`, { headers }).catch(() => null),
      ]);
      if (!membersResp.ok) {
        const body = (await membersResp.json().catch(() => null)) as { error?: string; message?: string } | null;
        throw new Error(body?.message || body?.error || `读取工作室成员列表失败（HTTP ${membersResp.status}）`);
      }
      const membersJson = (await membersResp.json()) as {
        items?: Array<{
          userId: string;
          username?: string;
          displayName?: string;
          avatar?: string;
          enrollYear?: number | null;
          isCaptain?: boolean;
        }>;
      };
      const presenceJson =
        presenceResp && presenceResp.ok
          ? ((await presenceResp.json().catch(() => ({}))) as {
              items?: Array<{ userId: string; appId: string; appName?: string }>;
            })
          : { items: [] };

      const playingThisApp = new Set<string>();
      const playingAny = new Map<string, string>();
      for (const p of presenceJson.items ?? []) {
        if (!p?.userId) continue;
        if (p.appId === inst.appId) {
          playingThisApp.add(p.userId);
        }
        if (!playingAny.has(p.userId) && p.appName) {
          playingAny.set(p.userId, p.appName);
        }
      }

      const selfId = this.deps.getAuthState().profile?.subject ?? '';
      const includeSelf = Boolean(options?.includeSelf);
      const items = (membersJson.items ?? [])
        .map((m) => ({
          userId: m.userId,
          username: m.username ?? '',
          displayName: m.displayName || m.username || '工作室成员',
          avatar: m.avatar ?? '',
          enrollYear: typeof m.enrollYear === 'number' ? m.enrollYear : null,
          isCaptain: Boolean(m.isCaptain),
          isPlayingThisApp: playingThisApp.has(m.userId),
          playingAppName: playingAny.get(m.userId) ?? null,
          isSelf: Boolean(selfId && m.userId === selfId),
        }))
        .filter((m) => includeSelf || !m.isSelf);

      items.sort((a, b) => {
        if (a.isPlayingThisApp !== b.isPlayingThisApp) return a.isPlayingThisApp ? -1 : 1;
        if (Boolean(a.playingAppName) !== Boolean(b.playingAppName)) {
          return a.playingAppName ? -1 : 1;
        }
        const yA = a.enrollYear ?? 0;
        const yB = b.enrollYear ?? 0;
        if (yA !== yB) return yB - yA;
        return a.displayName.localeCompare(b.displayName, 'zh-CN');
      });
      return items;
    });

    ipcMain.handle('orbit:sdk:multiplayer:sendRoomInvite', async (event, rawInput) => {
      const inst = resolveCaller(event.sender.id);
      const input = z
        .object({
          toUserIds: z
            .array(z.string().trim().min(1).max(64))
            .min(1, '请至少选择一位队友')
            .max(8, '单次最多同时邀请 8 位队友'),
          roomId: z.string().trim().min(1, '房间号不能为空').max(128),
          roomName: z.string().trim().max(64).optional(),
          message: z.string().trim().max(140).optional(),
          mode: MiniAppDisplayModeSchema.optional(),
          expiresInSeconds: z.number().int().min(60).max(3600).optional(),
          meta: z.record(z.string(), z.unknown()).optional(),
        })
        .parse(rawInput);
      const token = await this.deps.getOrbitApiToken();
      if (!token) throw new Error('尚未登录 Orbit，无法发送组队邀请');
      const base = getOrbitEndpoints().orbitApiBase;
      const resp = await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(inst.appId)}/invites`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            ...input,
            appNameHint: inst.manifest.name,
          }),
        },
      );
      if (!resp.ok) {
        const body = (await resp.json().catch(() => null)) as { error?: string; message?: string } | null;
        throw new Error(body?.message || body?.error || `发送组队邀请失败（HTTP ${resp.status}）`);
      }
      return resp.json();
    });

    ipcMain.handle('orbit:sdk:multiplayer:getLaunchRoom', (event) => {
      const inst = resolveCaller(event.sender.id);
      return inst.launchRoom ?? null;
    });

}
