
import { MiniAppInstallStage, MiniAppKind } from '../../src/shared/business-enums';
import type { OfficialFloating } from '../officialFloating';
import type { TrayPunchSummary, QuickPunchRequest, FloatingPunchResult } from '../../src/shared/ipc';
import type { OfficialPet } from '../officialPet';
import { verifyOfficialOverlay } from '../officialOverlay';
import { MiniAppReminderScheduler } from '../reminders/miniAppReminderScheduler';
import { createOverlay } from './overlay';
import { WorkspaceDisplayMode } from '../../src/shared/business-enums';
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
import { getOrbitEndpoints } from '../../src/shared/env';
import type { AuthState, ThemePreference } from '../../src/shared/ipc';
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
} from '../../src/shared/miniapp';
import type { LocalDB } from '../storage/localDb';
import { safeSendToWindow } from '../windows/safeSend';
import type { MiniAppPackageManager } from './packageManager';
import {
  buildContainerSecurityHeaders,
  resolveAssetHeaders,
  resolveSafeBundleFile,
} from './protocolHeaders';
import { MINIAPP_PROTOCOL_SCHEME, STANDALONE_HEADER_HEIGHT, registerMiniAppProtocolScheme, ActiveProtocolTarget, RunningMiniAppInstance, ContainerManagerDeps, isLocalhostDevUrl, ContainerHost } from './containerManager/types';
import { runtimeRepo, type RuntimeRepo } from './containerManager/runtime';
import { launchRepo, type LaunchRepo } from './containerManager/launch';
import { mountRepo, type MountRepo } from './containerManager/mount';
import { lifecycleRepo, type LifecycleRepo } from './containerManager/lifecycle';
import { sdkRepo, type SdkRepo } from './containerManager/sdk';

export { MINIAPP_PROTOCOL_SCHEME, registerMiniAppProtocolScheme, overlayPartition, type ContainerManagerDeps } from './containerManager/types';

/** 拆分后的对外入口：实现位于 ./containerManager/*，对外 API 与行为保持兼容。 */
export class MiniAppContainerManager {
  readonly instances = new Map<string, RunningMiniAppInstance>();
  readonly overlayChecks = new Map<string, AbortController>();
  readonly overlayInstalls = new Map<string, symbol>();
  overlaySession = 0;
  readonly activeInstallProgress = new Map<string, MiniAppInstallProgress>();
  readonly webContentsToAppId = new Map<number, string>();
  readonly protocolTargets = new Map<string, ActiveProtocolTarget>();
  readonly registeredSessions = new Set<string>();
  readonly devHeaderSessions = new Set<string>();
  readonly runtimeListeners = new Set<(snapshot: MiniAppRuntimeSnapshot) => void>();
  readonly closingForReparent = new WeakSet<BrowserWindow>();

  sidepanelBounds: MiniAppBounds = { x: 0, y: 0, width: 0, height: 0 };
  workspaceBounds: MiniAppBounds = { x: 0, y: 0, width: 0, height: 0 };
  overlayHidden = false;
  currentTheme: ThemePreference = 'system';
  sdkIpcRegistered = false;

  currentUser = () => {
    const auth = this.deps.getAuthState();
    return auth.authenticated ? auth.profile?.subject ?? null : null;
  };

  ownsOverlay(inst: RunningMiniAppInstance): boolean {
    return inst.overlayOwner?.session === this.overlaySession &&
      inst.overlayOwner.subject === this.currentUser() && this.instances.get(inst.appId) === inst;
  }

  readonly reminders = new MiniAppReminderScheduler(app.getPath('userData'), this.currentUser, (appId, reminder) => {
    const inst = this.instances.get(appId);
    const win = inst?.standaloneWindow;
    if (inst?.overlayDispatch && this.ownsOverlay(inst) && inst.manifest.permissions.scopes.includes('reminders.schedule') &&
        win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.getBounds().width > 80 &&
        !inst.loading && !inst.error && !inst.view.webContents.isDestroyed() && !inst.view.webContents.isCrashed()) {
      inst.view.webContents.send('orbit:sdk:event:reminder', reminder);
    } else if (Notification.isSupported()) {
      new Notification({ title: 'Orbit · ' + reminder.title, body: reminder.body ?? '' }).show();
    }
  }, Date.now, () => this.deps.onToastRequested({
    appId: 'orbit-floating-ball', appName: '悬浮球', tone: 'warning',
    message: '本地提醒存档损坏，原文件已备份。请重新设置提醒。',
  }), (appId) => appId === 'orbit-floating-ball' &&
    this.deps.packageManager.getInstalled(appId)?.manifest.permissions.scopes.includes('reminders.schedule') === true);

  async confirmOverlay(inst: RunningMiniAppInstance, message: string): Promise<boolean> {
    const win = inst.standaloneWindow;
    if (!win || win.isDestroyed() || this.instances.get(inst.appId) !== inst) return false;
    const result = await dialog.showMessageBox(win, {
      type: 'question', title: 'Orbit', message, buttons: ['取消', '确认'], defaultId: 0, cancelId: 0,
    });
    return result.response === 1 && !win.isDestroyed() && this.instances.get(inst.appId) === inst;
  }

  broadcastFloatingState(state: TrayPunchSummary): void {
    const inst = this.instances.get('orbit-floating-ball');
    if (inst?.floating && this.ownsOverlay(inst) && !inst.view.webContents.isDestroyed()) {
      inst.view.webContents.send('orbit:sdk:event:floating', inst.floating.summarize(state));
    }
  }

  deliverBotMessage(message: import('../../src/shared/pet').DesktopPetMessageEvent): boolean {
    const inst = this.instances.get('orbit-desktop-pet');
    if (message.silent || inst?.botMessages !== true || !this.ownsOverlay(inst) || inst.loading || inst.error) return false;
    const wc = inst.view.webContents;
    if (wc.isDestroyed() || wc.isCrashed()) return false;
    const { title, level, mood } = message;
    const text = message.bubbleText || message.body || title;
    wc.send('orbit:sdk:event:botMessage', { title, level, mood, bubbleText: Array.from(text).slice(0, 120).join('') });
    return true;
  }

  notifyOfficialPetWalletChanged(): void {
    const inst = this.instances.get('orbit-desktop-pet');
    if (!inst?.overlayDispatch || !this.ownsOverlay(inst) || !inst.manifest.permissions.scopes.includes('pet.feed')) return;
    const wc = inst.view.webContents;
    if (!wc.isDestroyed() && !wc.isCrashed()) wc.send('orbit:sdk:event:petWalletChanged');
  }


    constructor(public readonly deps: ContainerManagerDeps) {}
}

export interface MiniAppContainerManager
  extends RuntimeRepo,
    LaunchRepo,
    MountRepo,
    LifecycleRepo,
    SdkRepo {}

Object.assign(
  MiniAppContainerManager.prototype,
  runtimeRepo,
  launchRepo,
  mountRepo,
  lifecycleRepo,
  sdkRepo,
);
