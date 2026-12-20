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

export function registerCloudRealtimeSdkIpc(this: ContainerHost, shared: SdkShared): void {
  const { resolveCaller, officialCaller } = shared;
    // ── Orbit 托管云函数 FaaS（方案 E）调用与 SSE 流式转发 IPC ──

    const LOCAL_FN_DEV_URL = 'http://127.0.0.1:8787';
    const FN_NAME_SCHEMA = z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_-]{1,48}$/, '无效的云函数名称');
    const ROOM_ID_SCHEMA = z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9:_-]{1,64}$/, '无效的房间 ID');

    /** 为本地调试请求构造当前真实成员身份头，并自动派发模拟 realtime 事件。 */
    const buildDevUserHeader = (): string => {
      const auth = this.deps.getAuthState();
      const profile = auth.profile;
      const userObj = {
        userId: profile?.subject || 'dev-local-user',
        username: profile?.username || 'dev',
        displayName: profile?.name || profile?.username || '本地调试开发者',
        isCaptain: auth.isAdmin,
      };
      return Buffer.from(JSON.stringify(userObj), 'utf8').toString('base64');
    };

    const forwardLocalDevRealtime = (appId: string, resp: Response) => {
      const raw = resp.headers.get('x-orbit-dev-realtime');
      if (!raw) return;
      try {
        const list = JSON.parse(Buffer.from(raw, 'base64').toString('utf8')) as Array<{
          roomId?: string;
          event?: string;
          payload?: unknown;
        }>;
        if (!Array.isArray(list)) return;
        for (const item of list) {
          if (item?.event) {
            this.dispatchRealtimeEvent({
              appId,
              roomId: item.roomId ?? null,
              event: item.event,
              payload: item.payload ?? null,
              ts: Date.now(),
            });
          }
        }
      } catch {
        // 忽略格式异常
      }
    };

    const fetchCloudFunction = async (
      inst: RunningMiniAppInstance,
      fnName: string,
      payload: unknown,
      accept: string,
      previewVersionId?: string,
    ): Promise<Response> => {
      const isLocalDevMode =
        (inst.source === 'local-dir' || inst.source === 'dev-url') && !previewVersionId;
      if (isLocalDevMode) {
        try {
          const resp = await fetch(`${LOCAL_FN_DEV_URL}/invoke/${encodeURIComponent(fnName)}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: accept,
              'X-Orbit-Dev-User': buildDevUserHeader(),
            },
            body: JSON.stringify(payload ?? {}),
          });
          forwardLocalDevRealtime(inst.appId, resp);
          return resp;
        } catch {
          throw new Error(
            '本地云函数热调试服务未启动：请在终端运行 `bun run fn:dev -- <作品目录>`（监听 127.0.0.1:8787），或在调用 options 中传入 previewVersionId 联调线上预览版',
          );
        }
      }

      const token = await this.deps.getOrbitApiToken();
      if (!token) throw new Error('尚未登录 Orbit，无法调用托管云函数');

      const base = getOrbitEndpoints().orbitApiBase;
      const qs = previewVersionId
        ? `?previewVersionId=${encodeURIComponent(previewVersionId)}`
        : '';
      return fetch(
        `${base}/api/v1/apps/${encodeURIComponent(inst.appId)}/fn/${encodeURIComponent(fnName)}${qs}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: accept,
          },
          body: JSON.stringify(payload ?? {}),
        },
      );
    };

    ipcMain.handle('orbit:sdk:cloud:call', async (event, rawInput) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.manifest.permissions.scopes.includes('cloud.functions')) {
        throw new Error('应用未在 manifest 中声明 cloud.functions 权限');
      }
      const input = z
        .object({
          fnName: FN_NAME_SCHEMA,
          payload: z.unknown().optional(),
          previewVersionId: z.string().uuid().optional(),
        })
        .parse(rawInput);

      const resp = await fetchCloudFunction(
        inst,
        input.fnName,
        input.payload,
        'application/json',
        input.previewVersionId,
      );

      const contentType = resp.headers.get('content-type') || '';
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        try {
          const parsed = JSON.parse(errText) as { error?: string; message?: string };
          throw new Error(parsed.error || parsed.message || `云函数执行失败（HTTP ${resp.status}）`);
        } catch (err) {
          if (err instanceof Error && err.message && !err.message.includes('JSON')) throw err;
          throw new Error(errText || `云函数执行失败（HTTP ${resp.status}）`);
        }
      }
      if (contentType.includes('application/json')) {
        return resp.json();
      }
      return resp.text();
    });

    ipcMain.handle('orbit:sdk:cloud:stream', async (event, rawInput) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.manifest.permissions.scopes.includes('cloud.functions')) {
        throw new Error('应用未在 manifest 中声明 cloud.functions 权限');
      }
      const input = z
        .object({
          streamId: z.string().min(1).max(64),
          fnName: FN_NAME_SCHEMA,
          payload: z.unknown().optional(),
          previewVersionId: z.string().uuid().optional(),
        })
        .parse(rawInput);

      const resp = await fetchCloudFunction(
        inst,
        input.fnName,
        input.payload,
        'text/event-stream, application/json',
        input.previewVersionId,
      );

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        let msg = `流式云函数执行失败（HTTP ${resp.status}）`;
        try {
          const parsed = JSON.parse(errText) as { error?: string; message?: string };
          if (parsed.error || parsed.message) msg = parsed.error || parsed.message || msg;
        } catch {
          if (errText) msg = errText;
        }
        throw new Error(msg);
      }

      const contentType = resp.headers.get('content-type') || '';
      if (!contentType.includes('text/event-stream') || !resp.body) {
        const text = await resp.text();
        let data: unknown = text;
        if (contentType.includes('application/json')) {
          try {
            data = JSON.parse(text);
          } catch {
            // 保持原文本
          }
        }
        if (!event.sender.isDestroyed()) {
          event.sender.send('orbit:sdk:event:cloudStreamChunk', {
            streamId: input.streamId,
            chunk: data,
          });
          event.sender.send('orbit:sdk:event:cloudStreamChunk', {
            streamId: input.streamId,
            done: true,
          });
        }
        return { ok: true };
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            const dataLines = frame
              .split('\n')
              .filter((line) => line.startsWith('data:'))
              .map((line) => line.slice(5).trimStart());
            if (dataLines.length === 0) continue;
            const rawData = dataLines.join('\n');
            if (rawData === '[DONE]') continue;
            let parsedChunk: unknown = rawData;
            try {
              parsedChunk = JSON.parse(rawData);
            } catch {
              // 纯文本分片直接透传
            }
            if (!event.sender.isDestroyed()) {
              event.sender.send('orbit:sdk:event:cloudStreamChunk', {
                streamId: input.streamId,
                chunk: parsedChunk,
              });
            }
          }
        }
        if (!event.sender.isDestroyed()) {
          event.sender.send('orbit:sdk:event:cloudStreamChunk', {
            streamId: input.streamId,
            done: true,
          });
        }
        return { ok: true };
      } finally {
        reader.releaseLock();
      }
    });

    // ── Orbit 房间实时消息通道（复用 /api/v1/ws） ──

    ipcMain.handle('orbit:sdk:realtime:joinRoom', async (event, rawRoomId) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.manifest.permissions.scopes.includes('realtime.room')) {
        throw new Error('应用未在 manifest 中声明 realtime.room 权限');
      }
      const roomId = ROOM_ID_SCHEMA.parse(rawRoomId);
      const token = await this.deps.getOrbitApiToken();
      if (!token) throw new Error('尚未登录 Orbit，无法加入实时房间');
      const base = getOrbitEndpoints().orbitApiBase;
      const resp = await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(inst.appId)}/realtime/rooms/${encodeURIComponent(roomId)}/join`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        },
      );
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `加入实时房间失败（HTTP ${resp.status}）`);
      }
      return resp.json();
    });

    ipcMain.handle('orbit:sdk:realtime:leaveRoom', async (event, rawRoomId) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.manifest.permissions.scopes.includes('realtime.room')) {
        throw new Error('应用未在 manifest 中声明 realtime.room 权限');
      }
      const roomId = ROOM_ID_SCHEMA.parse(rawRoomId);
      const token = await this.deps.getOrbitApiToken();
      if (!token) throw new Error('尚未登录 Orbit，无法离开实时房间');
      const base = getOrbitEndpoints().orbitApiBase;
      const resp = await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(inst.appId)}/realtime/rooms/${encodeURIComponent(roomId)}/leave`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        },
      );
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `离开实时房间失败（HTTP ${resp.status}）`);
      }
      return resp.json();
    });
}
