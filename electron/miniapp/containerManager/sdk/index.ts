import { MiniAppInstallStage, MiniAppKind } from '../../../../src/shared/business-enums';
import type { OfficialFloating } from '../../../officialFloating';
import type { TrayPunchSummary, QuickPunchRequest, FloatingPunchResult } from '../../../../src/shared/ipc';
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
import { hasExtensionCapability } from '../../../extensions/runtime';
import { registerCoreSdkIpc } from './core';
import { registerMultiplayerSdkIpc } from './multiplayer';
import { registerEconomySdkIpc } from './economy';
import { registerCloudRealtimeSdkIpc } from './cloudRealtime';

export interface SdkShared {
  resolveCaller(senderId: number): RunningMiniAppInstance;
  authorizedCaller(
    event: Electron.IpcMainInvokeEvent,
    scope: import('../../../../src/shared/miniapp').MiniAppPermissionScope,
  ): RunningMiniAppInstance;
}

export function registerSdkIpcHandlers(this: ContainerHost): void {
  if (this.sdkIpcRegistered) return;
  this.sdkIpcRegistered = true;

  const resolveCaller = (senderId: number): RunningMiniAppInstance => {
    const appId = this.webContentsToAppId.get(senderId);
    if (!appId) {
      throw new Error('未授权的容器调用来源');
    }
    const inst = this.instances.get(appId);
    if (!inst || (inst.overlayOwner && !this.ownsOverlay(inst))) {
      throw new Error('容器实例已销毁');
    }
    return inst;
  };

  // 通用宿主能力路由：来源实例的身份、承载面与 scope 统一由描述符 + 注册表策略裁决。
  const authorizedCaller = (event: Electron.IpcMainInvokeEvent, scope: import('../../../../src/shared/miniapp').MiniAppPermissionScope) => {
    const inst = resolveCaller(event.sender.id);
    if (!this.currentUser() || !inst.overlayDispatch ||
        event.senderFrame !== event.sender.mainFrame || event.sender !== inst.view.webContents ||
        !hasExtensionCapability(inst.extension, scope)) throw new Error('未授权的官方应用调用');
    return inst;
  };

  const shared: SdkShared = { resolveCaller, authorizedCaller };
  registerCoreSdkIpc.call(this, shared);
  registerMultiplayerSdkIpc.call(this, shared);
  registerEconomySdkIpc.call(this, shared);
  registerCloudRealtimeSdkIpc.call(this, shared);
}

export const sdkRepo = { registerSdkIpcHandlers };
export type SdkRepo = typeof sdkRepo;
