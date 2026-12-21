// AUTO-GENERATED from b221f42:electron/miniapp/containerManager.ts by scripts/materialize-legacy.mjs
// 仅用于差分测试（legacy oracle）；拆分验收通过后请删除本文件。
import { MiniAppInstallStage, MiniAppKind } from '../../../src/shared/business-enums';
import type { OfficialFloating } from '../../../electron/officialFloating';
import type { TrayPunchSummary, QuickPunchRequest, FloatingPunchResult } from '../../../src/shared/ipc';
import type { snapshotPetScript } from '../../../electron/pet/petPackManager';
import { scriptAssetResponse, isAllowedPetFrameNavigation } from '../../../electron/pet/petProtocol';
import type { OfficialPet } from '../../../electron/officialPet';
import { checkOverlayVersion, verifyOfficialOverlay } from '../../../electron/officialOverlay';
import { MiniAppReminderScheduler } from '../../../electron/reminders/miniAppReminderScheduler';
import type { createOverlay } from '../../../electron/miniapp/overlay';
import { WorkspaceDisplayMode } from '../../../src/shared/business-enums';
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
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { getOrbitEndpoints } from '../../../src/shared/env';
import type { AuthState, ThemePreference } from '../../../src/shared/ipc';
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
} from '../../../src/shared/miniapp';
import type { LocalDB } from './localDb.legacy.js';
import { safeSendToWindow } from '../../../electron/windows/safeSend';
import type { MiniAppPackageManager } from '../../../electron/miniapp/packageManager';
import {
  buildContainerSecurityHeaders,
  resolveAssetHeaders,
  resolveSafeBundleFile,
} from '../../../electron/miniapp/protocolHeaders';

export const MINIAPP_PROTOCOL_SCHEME = 'orbit-app';
const STANDALONE_HEADER_HEIGHT = 38;

/** 必须在 app.whenReady() 之前调用，将 orbit-app:// 注册为安全标准协议以启用 WebGL/WASM/Fetch/SharedArrayBuffer。 */
export function registerMiniAppProtocolScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'orbit-pet', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
    {
      scheme: MINIAPP_PROTOCOL_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
        allowServiceWorkers: true,
      },
    },
  ]);
}

interface ActiveProtocolTarget {
  rootDir: string;
  manifest: OrbitAppManifest;
}

interface RunningMiniAppInstance {
  floating?: OfficialFloating;
  scriptPack?: Awaited<ReturnType<typeof snapshotPetScript>>;
  scriptPending?: symbol;
  overlayOwner?: { subject: string; session: number };
  botMessages?: boolean | symbol;
  pet?: OfficialPet;
  overlayDispatch?: ReturnType<typeof createOverlay>['dispatch'];
  appId: string;
  manifest: OrbitAppManifest;
  source: MiniAppLaunchSource;
  bundleSha256?: string;
  mode: MiniAppDisplayMode;
  sidepanelWidth: number;
  iconUrl?: string;
  devUrl?: string;
  localDir?: string;
  view: WebContentsView;
  standaloneWindow: BrowserWindow | null;
  loading: boolean;
  error?: string;
  startedAt: number;
  presenceTimer?: ReturnType<typeof setInterval>;
  /** 通过组队邀请直达房间时的上下文（用于冷启动拉取及热进房推送）。 */
  launchRoom?: MiniAppLaunchRoomContext;
  /** JS 侧缓存的上次应用到主窗的 bounds 与圆角，避免 Windows 125%/150% DPI 下 getBounds() 舍入差异导致重复 setBounds。 */
  lastAppliedBounds?: MiniAppBounds | null;
  lastBorderRadius?: number | null;
}

export interface ContainerManagerDeps {
  packageManager: MiniAppPackageManager;
  localDb: LocalDB;
  getScopeKey: () => string;
  getFloatingState: () => TrayPunchSummary;
  submitPunch: (action: QuickPunchRequest['action']) => Promise<FloatingPunchResult> | FloatingPunchResult;
  getAuthState: () => AuthState;
  getOrbitApiToken: () => Promise<string | null>;
  getMainWindow: () => BrowserWindow | null;
  showMainWindow: () => void;
  mainPreloadPath: string;
  miniAppPreloadPath: string;
  getLegacyConfig: () => import('../../../src/shared/ipc').OrbitConfig;
  notifyPetWalletChanged: () => void;
  rendererEntry: { devUrl?: string; htmlPath: string; iconPath?: string };
  onToastRequested: (payload: {
    appId: string;
    appName: string;
    message: string;
    tone?: 'info' | 'success' | 'warning' | 'error';
  }) => void;
}

function isLocalhostDevUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  } catch {
    return false;
  }
}

// Keep local skins and preferences across updates without sharing a browser profile across accounts.
export function overlayPartition(appId: string, scope: string) {
  return 'persist:orbit-overlay-' + appId + '-' + createHash('sha256').update(scope).digest('hex');
}

export class MiniAppContainerManager {
  private readonly instances = new Map<string, RunningMiniAppInstance>();
  private readonly overlayChecks = new Map<string, AbortController>();
  private readonly overlayInstalls = new Map<string, symbol>();
  private overlaySession = 0;
  private readonly activeInstallProgress = new Map<string, MiniAppInstallProgress>();
  private readonly webContentsToAppId = new Map<number, string>();
  private readonly protocolTargets = new Map<string, ActiveProtocolTarget>();
  private readonly registeredSessions = new Set<string>();
  private readonly devHeaderSessions = new Set<string>();
  private readonly runtimeListeners = new Set<(snapshot: MiniAppRuntimeSnapshot) => void>();
  private readonly closingForReparent = new WeakSet<BrowserWindow>();

  private sidepanelBounds: MiniAppBounds = { x: 0, y: 0, width: 0, height: 0 };
  private workspaceBounds: MiniAppBounds = { x: 0, y: 0, width: 0, height: 0 };
  private overlayHidden = false;
  private currentTheme: ThemePreference = 'system';
  private sdkIpcRegistered = false;

  private currentUser = () => {
    const auth = this.deps.getAuthState();
    return auth.authenticated ? auth.profile?.subject ?? null : null;
  };

  private ownsOverlay(inst: RunningMiniAppInstance): boolean {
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

  private async confirmOverlay(inst: RunningMiniAppInstance, message: string): Promise<boolean> {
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

  deliverBotMessage(message: import('../../../src/shared/pet').DesktopPetMessageEvent): boolean {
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

  constructor(private readonly deps: ContainerManagerDeps) {}

  private resolveEffectiveTheme(): 'light' | 'dark' {
    if (this.currentTheme === 'system') {
      return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    }
    return this.currentTheme;
  }

  onRuntimeChanged(listener: (snapshot: MiniAppRuntimeSnapshot) => void): () => void {
    this.runtimeListeners.add(listener);
    return () => this.runtimeListeners.delete(listener);
  }

  getRuntimeSnapshot(): MiniAppRuntimeSnapshot {
    return {
      apps: [...this.instances.values()].map((inst) => this.toState(inst)),
    };
  }

  private toState(inst: RunningMiniAppInstance): RunningMiniAppState {
    return {
      appId: inst.appId,
      name: inst.manifest.name,
      type: inst.manifest.type,
      engine: inst.manifest.engine,
      version: inst.manifest.version,
      mode: inst.mode,
      supportedModes: inst.manifest.window.supportedModes,
      sidepanelWidth: inst.sidepanelWidth,
      source: inst.source,
      bundleSha256: inst.bundleSha256,
      crossOriginIsolated: inst.manifest.runtime.crossOriginIsolated,
      loading: inst.loading,
      error: inst.error,
      overlayHidden: this.overlayHidden,
      iconUrl: inst.iconUrl,
      devUrl: inst.devUrl,
      localDir: inst.localDir,
    };
  }

  private emitRuntimeChanged(): void {
    const snapshot = this.getRuntimeSnapshot();
    for (const listener of this.runtimeListeners) {
      listener(snapshot);
    }
    for (const inst of this.instances.values()) {
      if (inst.standaloneWindow && !inst.standaloneWindow.isDestroyed()) {
        safeSendToWindow(inst.standaloneWindow, 'orbit:hub:runtimeChanged', snapshot);
      }
    }
  }

  syncTheme(theme: ThemePreference): void {
    this.currentTheme = theme;
    const resolved = this.resolveEffectiveTheme();
    for (const inst of this.instances.values()) {
      if (!inst.view.webContents.isDestroyed()) {
        inst.view.webContents.send('orbit:sdk:event:themeChanged', resolved);
      }
      if (inst.standaloneWindow && !inst.standaloneWindow.isDestroyed()) {
        if (!inst.overlayDispatch && process.platform !== 'darwin' && typeof inst.standaloneWindow.setTitleBarOverlay === 'function') {
          inst.standaloneWindow.setTitleBarOverlay({
            color: '#00000000',
            symbolColor: resolved === 'dark' ? '#e2e8f0' : '#334155',
            height: STANDALONE_HEADER_HEIGHT,
          });
        }
      }
    }
  }

  setOverlayVisible(visible: boolean): void {
    this.overlayHidden = visible;
    this.syncMainWindowHostedViews();
    this.emitRuntimeChanged();
  }

  setSidepanelBounds(bounds: MiniAppBounds, width?: number): void {
    this.sidepanelBounds = bounds;
    if (typeof width === 'number' && width >= 320 && width <= 640) {
      const sideApp = this.findByMode(WorkspaceDisplayMode.Sidepanel);
      if (sideApp) {
        sideApp.sidepanelWidth = Math.round(width);
        this.deps.localDb.setAppPref(this.deps.getScopeKey(), sideApp.appId, {
          sidepanelWidth: sideApp.sidepanelWidth,
        });
      }
    }
    this.syncMainWindowHostedViews();
  }

  setWorkspaceBounds(bounds: MiniAppBounds): void {
    this.workspaceBounds = bounds;
    this.syncMainWindowHostedViews();
  }

  /** 将服务端 /api/v1/ws 推送的 miniapp.realtime 事件精确路由到对应 appId 的沙箱容器。 */
  dispatchRealtimeEvent(payload: {
    appId: string;
    roomId?: string | null;
    event: string;
    payload?: unknown;
    ts?: number;
  }): void {
    const inst = this.instances.get(payload.appId);
    if (!inst || inst.view.webContents.isDestroyed()) return;
    // 平台级组队邀请回执事件（orbit.invite.responded）允许免 realtime.room 声明直接送达房主容器
    if (
      payload.event !== 'orbit.invite.responded' &&
      !inst.manifest.permissions.scopes.includes('realtime.room')
    ) {
      return;
    }
    inst.view.webContents.send('orbit:sdk:event:realtime', {
      roomId: payload.roomId ?? null,
      event: payload.event,
      payload: payload.payload ?? null,
      ts: payload.ts ?? Date.now(),
    });
  }

  /** 在主进程启动后调用一次，注册面向隔离容器的受控 window.orbitSDK IPC。 */
  registerSdkIpcHandlers(): void {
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

    const officialCaller = (event: Electron.IpcMainInvokeEvent, appId: string, scope: import('../../../src/shared/miniapp').MiniAppPermissionScope) => {
      const inst = resolveCaller(event.sender.id);
      if (!this.currentUser() || !inst.overlayDispatch || inst.appId !== appId ||
          event.senderFrame !== event.sender.mainFrame || event.sender !== inst.view.webContents ||
          !inst.manifest.permissions.scopes.includes(scope)) throw new Error('未授权的官方应用调用');
      return inst;
    };

    const floating = async (event: Electron.IpcMainInvokeEvent) => {
      const inst = officialCaller(event, 'orbit-floating-ball', 'attendance.punch');
      if (inst.floating) return inst.floating;
      const { OfficialFloating } = await import('../../../electron/officialFloating');
      officialCaller(event, inst.appId, 'attendance.punch');
      return inst.floating ??= new OfficialFloating({
        getUserId: () => this.ownsOverlay(inst) ? this.currentUser() : null,
        getFloatingState: this.deps.getFloatingState,
        submitPunch: this.deps.submitPunch,
        showMainWindow: this.deps.showMainWindow,
        confirm: message => this.confirmOverlay(inst, message),
      });
    };
    ipcMain.handle('orbit:sdk:floating:legacy', async event => {
      const inst = officialCaller(event, 'orbit-floating-ball', 'reminders.schedule');
      if (!await this.confirmOverlay(inst, '预览这台设备的内置饮水和活动偏好？不导入历史计数，也不会开启提醒。')) return null;
      const { readLegacyHealth } = await import('../../../electron/legacyHealth');
      officialCaller(event, inst.appId, 'reminders.schedule');
      return readLegacyHealth(app.getPath('userData'), this.deps.getLegacyConfig(), this.currentUser()!);
    });
    ipcMain.handle('orbit:sdk:pet:scriptOff', event => {
      const inst = officialCaller(event, 'orbit-desktop-pet', 'pet.feed');
      inst.scriptPack = undefined;
      inst.scriptPending = undefined;
    });
    ipcMain.handle('orbit:sdk:pet:script', async (event, id) => {
      const inst = officialCaller(event, 'orbit-desktop-pet', 'pet.feed');
      if (inst.scriptPending || typeof id !== 'string') return null;
      const pending = Symbol();
      inst.scriptPending = pending;
      try {
        const { snapshotPetScript } = await import('../../../electron/pet/petPackManager');
        if (inst.scriptPending !== pending) return null;
        let pack;
        try {
          pack = await snapshotPetScript(app.getPath('userData'), id);
        } catch {
          throw new Error('旧版交互包不可用');
        }
        if (inst.scriptPending !== pending || !this.ownsOverlay(inst)) return null;
        if (!await this.confirmOverlay(inst, `仅本次运行「${pack.name}」（${id}）的本地脚本？请只启用可信皮肤。`)) return null;
        if (inst.scriptPending !== pending) return null;
        officialCaller(event, inst.appId, 'pet.feed');
        inst.scriptPack = pack;
        return { id, name: pack.name, entryUrl: pack.entryUrl };
      } finally {
        if (inst.scriptPending === pending) inst.scriptPending = undefined;
      }
    });
    ipcMain.handle('orbit:sdk:pet:legacy', async event => {
      const inst = officialCaller(event, 'orbit-desktop-pet', 'pet.feed');
      const { readLegacyPet, listLegacyPets } = await import('../../../electron/legacyPet');
      const root = app.getPath('userData');
      const packs = await listLegacyPets(root);
      const check = () => {
        if (officialCaller(event, inst.appId, 'pet.feed') !== inst || !inst.standaloneWindow ||
            inst.standaloneWindow.isDestroyed()) throw new Error('桌宠窗口已关闭');
        return inst.standaloneWindow;
      };
      check();
      if (!packs.length) throw new Error('未找到可导入的旧版皮肤');
      const config = this.deps.getLegacyConfig();
      let index = Math.max(0, packs.findIndex(pack => pack.id === config.desktopPetPackId));
      if (packs.length > 1) {
        let offset = 0;
        while (true) {
          const page = packs.slice(offset, offset + 4);
          const buttons = ['取消', ...page.map(pack => `${pack.name} (${pack.id})`)];
          if (packs.length > 4) buttons.push(offset + 4 < packs.length ? '下一页' : '回到首页');
          const { response } = await dialog.showMessageBox(check(), {
            title: 'Orbit', message: '选择要复制的旧版皮肤', buttons, cancelId: 0, defaultId: 0,
          });
          if (response <= 0) throw new Error('已取消导入');
          if (response <= page.length) {
            index = offset + response - 1;
            break;
          }
          offset = offset + 4 < packs.length ? offset + 4 : 0;
        }
      }
      check();
      const { name, id } = packs[index];
      if (!await this.confirmOverlay(inst, `将「${name}」（${id}）复制到当前账号？保留原文件，不运行脚本。`)) {
        throw new Error('已取消导入');
      }
      check();
      const result = await readLegacyPet(root, { ...config, desktopPetPackId: id });
      check();
      return result;
    });
    ipcMain.handle('orbit:sdk:floating:state', async event => (await floating(event)).getState());
    ipcMain.handle('orbit:sdk:floating:refresh', async event => (await floating(event)).refreshState());
    ipcMain.handle('orbit:sdk:floating:punch', async (event, action) => (await floating(event)).submitPunch(action));
    ipcMain.handle('orbit:sdk:floating:openMain', async event => (await floating(event)).openMain());

    ipcMain.handle('orbit:sdk:events:bot', async (event, raw) => {
      const inst = officialCaller(event, 'orbit-desktop-pet', 'events.bot');
      if (typeof inst.botMessages === 'symbol') throw new Error('正在确认消息授权');
      if (!z.boolean().parse(raw)) {
        inst.botMessages = false;
        return false;
      }
      if (inst.botMessages) return true;
      const pending = Symbol();
      inst.botMessages = pending;
      try {
        const confirmed = await this.confirmOverlay(inst, '允许官方桌宠在本次运行期间显示机器人消息摘要？');
        if (inst.botMessages !== pending) return false;
        inst.botMessages = confirmed;
        return inst.botMessages;
      } finally {
        if (inst.botMessages === pending) inst.botMessages = false;
      }
    });

    const pet = async (event: Electron.IpcMainInvokeEvent) => {
      const inst = officialCaller(event, 'orbit-desktop-pet', 'pet.feed');
      if (inst.pet) return inst.pet;
      const { OfficialPet } = await import('../../../electron/officialPet');
      officialCaller(event, inst.appId, 'pet.feed');
      return inst.pet ??= new OfficialPet({
        getUserId: () => this.ownsOverlay(inst) ? this.currentUser() : null,
        getOrbitApiToken: this.deps.getOrbitApiToken,
        confirm: message => this.confirmOverlay(inst, message),
        onWalletChanged: (userId) => {
          if (this.currentUser() !== userId) return;
          this.deps.notifyPetWalletChanged();
          // A replacement window may have loaded its profile while the request was still in flight.
          if (this.instances.get(inst.appId) !== inst) this.notifyOfficialPetWalletChanged();
        },
      });
    };
    ipcMain.handle('orbit:sdk:pet:profile', async event => (await pet(event)).getPetProfile());
    ipcMain.handle('orbit:sdk:pet:feed', async (event, food, key, retry) =>
      (await pet(event)).feedPet(food, key, retry === true));
    ipcMain.handle('orbit:sdk:overlay:close', event => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.overlayDispatch || event.senderFrame !== event.sender.mainFrame || event.sender !== inst.view.webContents) {
        throw new Error('无权关闭悬浮窗口');
      }
      this.close(inst.appId);
    });

    ipcMain.handle('orbit:sdk:reminders:schedule', (event, raw) =>
      this.reminders.schedule(officialCaller(event, 'orbit-floating-ball', 'reminders.schedule').appId, raw));
    ipcMain.handle('orbit:sdk:reminders:cancel', (event, id) =>
      this.reminders.cancel(officialCaller(event, 'orbit-floating-ball', 'reminders.schedule').appId, id));

    ipcMain.handle('orbit:sdk:overlay', (event, command) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.overlayDispatch || event.senderFrame !== event.sender.mainFrame || event.sender !== inst.view.webContents) {
        throw new Error('未授权的悬浮窗口调用');
      }
      return inst.overlayDispatch(command);
    });

    ipcMain.handle('orbit:sdk:env:getInfo', (event) => {
      const inst = resolveCaller(event.sender.id);
      return {
        appId: inst.appId,
        name: inst.manifest.name,
        version: inst.manifest.version,
        mode: inst.mode,
        platform: process.platform,
        theme: this.resolveEffectiveTheme(),
        crossOriginIsolated: inst.manifest.runtime.crossOriginIsolated,
        orbitVersion: app.getVersion(),
      };
    });

    ipcMain.handle('orbit:sdk:env:getTheme', (event) => {
      resolveCaller(event.sender.id);
      return this.resolveEffectiveTheme();
    });

    ipcMain.handle('orbit:sdk:user:getCurrent', (event) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.manifest.permissions.scopes.includes('user.profile')) {
        throw new Error('应用未在 manifest 中声明 user.profile 权限');
      }
      const auth = this.deps.getAuthState();
      if (!auth.authenticated || !auth.profile) return null;
      return {
        userId: auth.profile.subject,
        username: auth.profile.username,
        displayName: auth.profile.name || auth.profile.username || '工作室成员',
        avatar: auth.profile.avatar,
        isAdmin: auth.isAdmin,
      };
    });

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

    // ── 通用乐币（coin）与本周打卡时长（punch_minutes）受控交易 IPC ──

    const showConfirmDialog = (
      parentWin: BrowserWindow | undefined,
      options: MessageBoxOptions,
    ) => (parentWin ? dialog.showMessageBox(parentWin, options) : dialog.showMessageBox(options));

    ipcMain.handle('orbit:sdk:economy:getWallet', async (event) => {
      const inst = resolveCaller(event.sender.id);
      const scopes = inst.manifest.permissions.scopes;
      if (
        !scopes.includes('economy.read') &&
        !scopes.includes('economy.wager.coin') &&
        !scopes.includes('economy.wager.punch') &&
        !scopes.includes('economy.tip') &&
        !scopes.includes('economy.spend')
      ) {
        throw new Error('应用未在 manifest 中声明 economy.* 权限');
      }
      const token = await this.deps.getOrbitApiToken();
      if (!token) throw new Error('尚未登录 Orbit，无法读取钱包摘要');
      const base = getOrbitEndpoints().orbitApiBase;
      const resp = await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(inst.appId)}/economy/wallet`,
        { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
      );
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `读取钱包摘要失败（HTTP ${resp.status}）`);
      }
      return resp.json();
    });

    ipcMain.handle('orbit:sdk:economy:wager:create', async (event, rawInput) => {
      const inst = resolveCaller(event.sender.id);
      const input = MiniAppWagerCreateInputSchema.parse(rawInput);
      const requiredScope =
        input.asset === 'coin' ? 'economy.wager.coin' : 'economy.wager.punch';
      if (!inst.manifest.permissions.scopes.includes(requiredScope)) {
        throw new Error(`应用未在 manifest 中声明 ${requiredScope} 权限`);
      }
      const limit = MINIAPP_ECONOMY_LIMITS[input.asset];
      if (input.amount > limit) {
        throw new Error(`单局数额超过平台上限（最大 ${limit}）`);
      }

      const assetLabel =
        input.asset === 'coin'
          ? `${input.amount} 乐币 (coin)`
          : `${input.amount} 分钟本周打卡时长`;
      const parentWin = inst.standaloneWindow ?? this.deps.getMainWindow() ?? undefined;
      const confirm = await showConfirmDialog(parentWin, {
        type: 'question',
        buttons: ['取消', '确认画押发起'],
        defaultId: 1,
        cancelId: 0,
        title: 'Orbit 约战托管授权确认',
        message: `应用「${inst.manifest.name}」请求发起托管赌约`,
        detail: `对局标题：${input.title}\n赌约筹码：${assetLabel}\n\n确认后筹码将由 Orbit 平台托管锁定，若未开局、超时或和棋将自动原路退还。`,
      });
      if (confirm.response !== 1) {
        throw new Error('用户取消了赌约授权');
      }

      const token = await this.deps.getOrbitApiToken();
      if (!token) throw new Error('尚未登录 Orbit，无法创建托管赌约');
      const base = getOrbitEndpoints().orbitApiBase;
      const resp = await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(inst.appId)}/economy/wagers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(input),
        },
      );
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `创建托管赌约失败（HTTP ${resp.status}）`);
      }
      return resp.json();
    });

    ipcMain.handle('orbit:sdk:economy:wager:get', async (event, rawOrderId) => {
      const inst = resolveCaller(event.sender.id);
      const scopes = inst.manifest.permissions.scopes;
      if (
        !scopes.includes('economy.read') &&
        !scopes.includes('economy.wager.coin') &&
        !scopes.includes('economy.wager.punch')
      ) {
        throw new Error('应用未在 manifest 中声明赌约查询权限');
      }
      const orderId = z.string().uuid('无效的订单 ID').parse(rawOrderId);
      const token = await this.deps.getOrbitApiToken();
      if (!token) throw new Error('尚未登录 Orbit，无法查询托管赌约');
      const base = getOrbitEndpoints().orbitApiBase;
      const resp = await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(inst.appId)}/economy/wagers/${encodeURIComponent(orderId)}`,
        { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
      );
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `读取托管赌约失败（HTTP ${resp.status}）`);
      }
      return resp.json();
    });

    ipcMain.handle('orbit:sdk:economy:wager:accept', async (event, rawOrderId) => {
      const inst = resolveCaller(event.sender.id);
      const scopes = inst.manifest.permissions.scopes;
      if (!scopes.includes('economy.wager.coin') && !scopes.includes('economy.wager.punch')) {
        throw new Error('应用未在 manifest 中声明赌约权限');
      }
      const orderId = z.string().uuid('无效的订单 ID').parse(rawOrderId);
      const token = await this.deps.getOrbitApiToken();
      if (!token) throw new Error('尚未登录 Orbit，无法应战托管赌约');

      const base = getOrbitEndpoints().orbitApiBase;
      // 始终由主进程直接从服务端拉取真实订单金额与资产，杜绝小程序前端欺骗弹窗
      const detailResp = await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(inst.appId)}/economy/wagers/${encodeURIComponent(orderId)}`,
        { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
      );
      if (!detailResp.ok) {
        const errBody = (await detailResp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `读取托管赌约详情失败（HTTP ${detailResp.status}）`);
      }
      const ticket = (await detailResp.json()) as {
        asset: 'coin' | 'punch_minutes';
        amount: number;
        title?: string;
      };
      const requiredScope =
        ticket.asset === 'coin' ? 'economy.wager.coin' : 'economy.wager.punch';
      if (!scopes.includes(requiredScope)) {
        throw new Error(`应用未在 manifest 中声明 ${requiredScope} 权限`);
      }

      const assetLabel =
        ticket.asset === 'coin'
          ? `${ticket.amount} 乐币 (coin)`
          : `${ticket.amount} 分钟本周打卡时长`;
      const parentWin = inst.standaloneWindow ?? this.deps.getMainWindow() ?? undefined;
      const confirm = await showConfirmDialog(parentWin, {
        type: 'question',
        buttons: ['婉拒', '画押应战'],
        defaultId: 1,
        cancelId: 0,
        title: 'Orbit 约战赌约应战确认',
        message: `确认接受「${inst.manifest.name}」的约战赌约？`,
        detail: `对局：${ticket.title || inst.manifest.name}\n赌约筹码：${assetLabel}\n\n确认后双方筹码进入 Orbit 托管锁定，对局结束由权威服务端自动结算。`,
      });
      if (confirm.response !== 1) {
        throw new Error('用户婉拒了赌约应战');
      }

      const acceptResp = await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(inst.appId)}/economy/wagers/${encodeURIComponent(orderId)}/accept`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        },
      );
      if (!acceptResp.ok) {
        const errBody = (await acceptResp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `应战托管赌约失败（HTTP ${acceptResp.status}）`);
      }
      return acceptResp.json();
    });

    ipcMain.handle('orbit:sdk:economy:wager:cancel', async (event, rawOrderId) => {
      const inst = resolveCaller(event.sender.id);
      const scopes = inst.manifest.permissions.scopes;
      if (!scopes.includes('economy.wager.coin') && !scopes.includes('economy.wager.punch')) {
        throw new Error('应用未在 manifest 中声明赌约权限');
      }
      const orderId = z.string().uuid('无效的订单 ID').parse(rawOrderId);
      const token = await this.deps.getOrbitApiToken();
      if (!token) throw new Error('尚未登录 Orbit，无法取消托管赌约');
      const base = getOrbitEndpoints().orbitApiBase;
      const resp = await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(inst.appId)}/economy/wagers/${encodeURIComponent(orderId)}/cancel`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        },
      );
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `取消托管赌约失败（HTTP ${resp.status}）`);
      }
    });

    ipcMain.handle('orbit:sdk:economy:tip', async (event, rawInput) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.manifest.permissions.scopes.includes('economy.tip')) {
        throw new Error('应用未在 manifest 中声明 economy.tip 权限');
      }
      const input = MiniAppTipInputSchema.parse(rawInput);
      const parentWin = inst.standaloneWindow ?? this.deps.getMainWindow() ?? undefined;
      const confirm = await showConfirmDialog(parentWin, {
        type: 'question',
        buttons: ['取消', '确认打赏'],
        defaultId: 1,
        cancelId: 0,
        title: 'Orbit 乐币打赏确认',
        message: `应用「${inst.manifest.name}」请求向成员打赏 ${input.amount} 乐币`,
        detail: `收款成员 ID：${input.toUserId}\n打赏留言：${input.note}\n\n确认后将从你的乐币余额实时划转给对方。`,
      });
      if (confirm.response !== 1) {
        throw new Error('用户取消了打赏');
      }

      const token = await this.deps.getOrbitApiToken();
      if (!token) throw new Error('尚未登录 Orbit，无法发起打赏');
      const base = getOrbitEndpoints().orbitApiBase;
      const resp = await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(inst.appId)}/economy/tip`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(input),
        },
      );
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `打赏失败（HTTP ${resp.status}）`);
      }
      return resp.json();
    });

    ipcMain.handle('orbit:sdk:economy:spend', async (event, rawInput) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.manifest.permissions.scopes.includes('economy.spend')) {
        throw new Error('应用未在 manifest 中声明 economy.spend 权限');
      }
      const input = MiniAppSpendInputSchema.parse(rawInput);
      const detailLines = [`商品名称：${input.title}`];
      if (input.itemId) {
        detailLines.push(`商品标识：${input.itemId}`);
      }
      detailLines.push('', '确认后将从你的乐币余额实时扣除并销毁，支付完成后不可撤销。');

      const parentWin = inst.standaloneWindow ?? this.deps.getMainWindow() ?? undefined;
      const confirm = await showConfirmDialog(parentWin, {
        type: 'question',
        buttons: ['取消', '确认支付'],
        defaultId: 1,
        cancelId: 0,
        title: 'Orbit 乐币消费确认',
        message: `应用「${inst.manifest.name}」请求消费 ${input.amount} 乐币`,
        detail: detailLines.join('\n'),
      });
      if (confirm.response !== 1) {
        throw new Error('用户取消了消费支付');
      }

      const token = await this.deps.getOrbitApiToken();
      if (!token) throw new Error('尚未登录 Orbit，无法发起乐币消费');
      const base = getOrbitEndpoints().orbitApiBase;
      const resp = await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(inst.appId)}/economy/spend`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(input),
        },
      );
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => ({}))) as { error?: string; message?: string };
        throw new Error(errBody.message || errBody.error || `乐币消费失败（HTTP ${resp.status}）`);
      }
      return resp.json();
    });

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

  private async cloudKvGet(appId: string, key: string): Promise<{ ok: boolean; value: unknown }> {
    try {
      const token = await this.deps.getOrbitApiToken();
      if (!token) return { ok: false, value: null };
      const base = getOrbitEndpoints().orbitApiBase;
      const resp = await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(appId)}/kv/${encodeURIComponent(key)}`,
        { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
      );
      if (resp.status === 404) return { ok: true, value: null };
      if (!resp.ok) return { ok: false, value: null };
      const data = (await resp.json()) as { value?: unknown };
      return { ok: true, value: data.value ?? null };
    } catch {
      return { ok: false, value: null };
    }
  }

  private async cloudKvSet(appId: string, key: string, value: unknown): Promise<void> {
    try {
      const token = await this.deps.getOrbitApiToken();
      if (!token) return;
      const base = getOrbitEndpoints().orbitApiBase;
      await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(appId)}/kv/${encodeURIComponent(key)}`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ value }),
        },
      );
    } catch {
      // 离线静默降级为本地缓存
    }
  }

  private async cloudKvDelete(appId: string, key: string): Promise<void> {
    try {
      const token = await this.deps.getOrbitApiToken();
      if (!token) return;
      const base = getOrbitEndpoints().orbitApiBase;
      await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(appId)}/kv/${encodeURIComponent(key)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        },
      );
    } catch {
      // 忽略离线异常
    }
  }

  private async cloudKvKeys(appId: string): Promise<string[] | null> {
    try {
      const token = await this.deps.getOrbitApiToken();
      if (!token) return null;
      const base = getOrbitEndpoints().orbitApiBase;
      const resp = await fetch(`${base}/api/v1/apps/${encodeURIComponent(appId)}/kv`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
      if (!resp.ok) return null;
      const data = (await resp.json()) as { keys?: string[] };
      return Array.isArray(data.keys) ? data.keys : [];
    } catch {
      return null;
    }
  }

  private ensurePartitionProtocol(appId: string, partition: string): Electron.Session {
    const ses = session.fromPartition(partition);
    if (!this.registeredSessions.has(partition)) {
      this.registeredSessions.add(partition);

      // 精细化硬件权限：允许小游戏锁鼠标与全屏，默认拒绝麦克风/摄像头/定位等敏感权限
      ses.setPermissionRequestHandler((_wc, permission, callback) => {
        const allowed = permission === 'pointerLock' || permission === 'fullscreen';
        callback(allowed);
      });

      if (appId === 'orbit-desktop-pet' && partition.startsWith('persist:orbit-overlay-')) {
        ses.protocol.handle('orbit-pet', request => {
          const inst = this.instances.get(appId);
          const pack = inst?.scriptPack;
          if (!pack || !inst?.overlayDispatch || inst.view.webContents.session !== ses ||
              !this.ownsOverlay(inst)) {
            return new Response(null, { status: 403 });
          }
          return scriptAssetResponse(request, pack);
        });
      }
      ses.protocol.handle(MINIAPP_PROTOCOL_SCHEME, async (request) => {
        try {
          const url = new URL(request.url);
          if (url.hostname !== appId) {
            return new Response('Forbidden cross-app host', { status: 403 });
          }
          const target = this.protocolTargets.get(appId);
          if (!target) {
            return new Response('Mini-app bundle not mounted', { status: 404 });
          }
          const filePath = resolveSafeBundleFile(target.rootDir, url.pathname, target.manifest.entry);
          if (!filePath) {
            return new Response('Not Found', { status: 404 });
          }

          const assetHeaders = resolveAssetHeaders(filePath);
          const isDocument = assetHeaders.contentType.startsWith('text/html');
          const securityHeaders = buildContainerSecurityHeaders(target.manifest, { isDocument });
          const headers = new Headers(securityHeaders);
          if (isDocument && appId === 'orbit-desktop-pet' && partition.startsWith('persist:orbit-overlay-')) {
            headers.set('Content-Security-Policy', securityHeaders['Content-Security-Policy'] + '; frame-src orbit-pet://pack');
          }
          headers.set('Content-Type', assetHeaders.contentType);
          if (assetHeaders.contentEncoding) {
            headers.set('Content-Encoding', assetHeaders.contentEncoding);
          }
          headers.set('Cache-Control', 'no-cache');

          if (request.method === 'HEAD') {
            return new Response(null, { status: 200, headers });
          }

          const nodeStream = fs.createReadStream(filePath);
          const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream;
          return new Response(webStream, { status: 200, headers });
        } catch (err) {
          console.error(`[orbit:hub:protocol] failed for ${request.url}:`, err);
          return new Response('Internal Mini-App Protocol Error', { status: 500 });
        }
      });
    }
    return ses;
  }

  private ensureDevCrossOriginHeaders(partition: string, devOrigin: string, enabled: boolean): void {
    if (!enabled || this.devHeaderSessions.has(`${partition}::${devOrigin}`)) return;
    this.devHeaderSessions.add(`${partition}::${devOrigin}`);
    const ses = session.fromPartition(partition);
    ses.webRequest.onHeadersReceived({ urls: [`${devOrigin}/*`] }, (details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Cross-Origin-Opener-Policy': ['same-origin'],
          'Cross-Origin-Embedder-Policy': ['credentialless'],
        },
      });
    });
  }

  private findByMode(mode: MiniAppDisplayMode): RunningMiniAppInstance | undefined {
    for (const inst of this.instances.values()) {
      if (inst.mode === mode) return inst;
    }
    return undefined;
  }

  private pickInitialMode(manifest: OrbitAppManifest, requested?: MiniAppDisplayMode): MiniAppDisplayMode {
    const supported = manifest.window.supportedModes;
    if (requested && supported.includes(requested)) return requested;
    const pref = this.deps.localDb.getAppPref(this.deps.getScopeKey(), manifest.id);
    if (pref.preferredMode && supported.includes(pref.preferredMode)) {
      return pref.preferredMode;
    }
    return supported.includes(manifest.window.defaultMode)
      ? manifest.window.defaultMode
      : supported[0] ?? WorkspaceDisplayMode.Workspace;
  }

  async prepareRemoteBundle(input: MiniAppLaunchInput): Promise<InstalledMiniAppRecord | null> {
    const { appId, remoteBundle } = input;
    if (!remoteBundle) return null;
    const install = Symbol(appId);
    const official = appId === 'orbit-desktop-pet' || appId === 'orbit-floating-ball';
    if (official) {
      checkOverlayVersion(app.getVersion(), remoteBundle.manifest?.runtime?.minOrbitVersion);
      this.overlayInstalls.set(appId, install);
    }
    try {
      return await this.deps.packageManager.ensureRemoteInstalled(
        {
          appId,
          version: remoteBundle.version,
          sourceType: remoteBundle.sourceType,
          bundleUrl: remoteBundle.bundleUrl,
          mirrorBundleUrl: remoteBundle.mirrorBundleUrl,
          bundleSha256: remoteBundle.bundleSha256,
          verifyOverlay: official ? async (manifest, digest, signal) => {
            if (manifest.window.defaultMode !== 'overlay' || manifest.version !== remoteBundle.version) {
              throw new Error('官方应用清单与上架版本不一致');
            }
            checkOverlayVersion(app.getVersion(), manifest.runtime.minOrbitVersion);
            await verifyOfficialOverlay(appId, digest, await this.deps.getOrbitApiToken(), signal);
          } : undefined,
        },
        (progress) => this.reportInstallProgress(progress),
      );
    } finally {
      if (this.overlayInstalls.get(appId) === install) this.overlayInstalls.delete(appId);
      if (appId === 'orbit-floating-ball') this.reminders.refresh();
    }
  }

  async cancelLaunch(appId: string): Promise<boolean> {
    const check = this.overlayChecks.get(appId);
    check?.abort(new Error(MINIAPP_INSTALL_CANCELLED_MESSAGE));
    const cancelled = this.deps.packageManager.cancelInstall(appId);
    if (this.instances.get(appId)?.loading) {
      await this.close(appId);
      return true;
    }
    return !!check || cancelled;
  }

  private reportInstallProgress(progress: MiniAppInstallProgress): void {
    const { appId, stage } = progress;
    if (stage === MiniAppInstallStage.Done || stage === 'cancelled' || stage === 'error') {
      this.activeInstallProgress.delete(appId);
    } else {
      this.activeInstallProgress.set(appId, progress);
    }

    const mainWindow = this.deps.getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    safeSendToWindow(mainWindow, 'orbit:hub:installProgress', progress);

    const active = [...this.activeInstallProgress.values()];
    if (active.length === 0) {
      mainWindow.setProgressBar(-1);
    } else if (active.some((item) => item.stage === MiniAppInstallStage.Verifying || item.percent === null)) {
      mainWindow.setProgressBar(2, { mode: 'indeterminate' });
    } else {
      const total = active.reduce((sum, item) => sum + (item.percent ?? 0), 0);
      mainWindow.setProgressBar(total / active.length / 100);
    }
  }

  async launch(input: MiniAppLaunchInput): Promise<RunningMiniAppState> {
    const scope = this.deps.getScopeKey();
    const overlaySession = this.overlaySession;
    let existing = this.instances.get(input.appId);
    if (existing?.overlayDispatch && (existing.view.webContents.isDestroyed() || existing.view.webContents.isCrashed())) {
      this.close(input.appId);
      existing = undefined;
    }
    const sameRunningVersion =
      existing &&
      (!input.remoteBundle ||
        existing.source === 'local-dir' ||
        existing.source === 'dev-url' ||
        (existing.manifest.version === input.remoteBundle.version &&
          (existing.source !== 'installed' ||
            (Boolean(existing.bundleSha256) &&
              existing.bundleSha256!.toLowerCase() === input.remoteBundle.bundleSha256.toLowerCase()))));
    if (existing && sameRunningVersion) {
      if (input.mode && input.mode !== existing.mode) {
        this.switchMode(existing.appId, input.mode);
      } else {
        this.focusInstance(existing);
      }
      // 热进房：容器已在运行同版本时无需刷新，直接把新房间上下文推入容器
      if (input.launchRoom) {
        existing.launchRoom = input.launchRoom;
        if (!existing.view.webContents.isDestroyed()) {
          existing.view.webContents.send('orbit:sdk:event:roomJoin', input.launchRoom);
        }
      }
      return this.toState(existing);
    }

    const builtin = this.deps.packageManager.findBuiltin(input.appId);
    if (builtin && !input.remoteBundle) {
      return this.mountBundle({
        manifest: builtin.manifest,
        rootDir: builtin.dirPath,
        source: 'builtin',
        requestedMode: input.mode,
        launchRoom: input.launchRoom,
      });
    }

    const installed = input.remoteBundle
      ? await this.prepareRemoteBundle(input)
      : this.deps.packageManager.getInstalled(input.appId);
    if (!installed) {
      throw new Error(`未找到已安装的应用：${input.appId}`);
    }
    let verifiedOverlay: typeof createOverlay | undefined;
    if (installed.manifest.window.supportedModes.includes(WorkspaceDisplayMode.Overlay)) {
      checkOverlayVersion(app.getVersion(), installed.manifest.runtime.minOrbitVersion);
      if (input.appId !== installed.manifest.id) throw new Error('悬浮应用 ID 不匹配');
      if (overlaySession !== this.overlaySession || scope !== this.deps.getScopeKey()) {
        throw new Error(MINIAPP_INSTALL_CANCELLED_MESSAGE);
      }
      const check = new AbortController();
      this.overlayChecks.get(input.appId)?.abort(new Error(MINIAPP_INSTALL_CANCELLED_MESSAGE));
      this.overlayChecks.set(input.appId, check);
      try {
        await verifyOfficialOverlay(input.appId, installed.sha256.toLowerCase(), await this.deps.getOrbitApiToken(), check.signal);
        verifiedOverlay = (await import('../../../electron/miniapp/overlay')).createOverlay;
        check.signal.throwIfAborted();
      } finally {
        if (this.overlayChecks.get(input.appId) === check) this.overlayChecks.delete(input.appId);
      }
      if (!this.currentUser() || overlaySession !== this.overlaySession || scope !== this.deps.getScopeKey() || this.deps.packageManager.getInstalled(input.appId)?.installDir !== installed.installDir) {
        throw new Error('账号或应用已变更，请重新打开');
      }
    }
    return this.mountBundle({
      verifiedOverlay,
      manifest: installed.manifest,
      rootDir: installed.installDir,
      source: 'installed',
      bundleSha256: installed.sha256.toLowerCase(),
      requestedMode: input.mode,
      iconUrl: input.remoteBundle?.iconUrl,
      launchRoom: input.launchRoom,
    });
  }

  async launchLocalDir(input: MiniAppLaunchLocalDirInput): Promise<RunningMiniAppState> {
    const manifest = this.deps.packageManager.readLocalDirManifest(input.dirPath);
    return this.mountBundle({
      manifest,
      rootDir: input.dirPath,
      source: 'local-dir',
      requestedMode: input.mode,
      localDir: input.dirPath,
    });
  }

  async launchDevUrl(input: MiniAppLaunchDevUrlInput): Promise<RunningMiniAppState> {
    if (!isLocalhostDevUrl(input.url)) {
      throw new Error('开发热重载仅允许连接本机 localhost / 127.0.0.1 地址');
    }
    const manifest = OrbitAppManifestSchema.parse({
      schemaVersion: 1,
      id: input.appId,
      name: input.name,
      version: '0.0.0-dev',
      type: input.type ?? MiniAppKind.Miniapp,
      engine: input.engine ?? 'web',
      entry: 'index.html',
      description: `本地开发热重载 (${input.url})`,
      window: {
        defaultMode: input.mode ?? WorkspaceDisplayMode.Sidepanel,
        supportedModes: ['sidepanel', 'workspace', 'standalone'],
      },
      runtime: {
        crossOriginIsolated: Boolean(input.crossOriginIsolated),
      },
      permissions: {
        scopes: ['user.profile', 'storage.cloud', 'clipboard', 'cloud.functions', 'realtime.room'],
        networkDomains: [],
      },
    });
    return this.mountBundle({
      manifest,
      devUrl: input.url,
      source: 'dev-url',
      requestedMode: input.mode,
    });
  }

  private mountBundle(params: {
    verifiedOverlay?: typeof createOverlay;
    manifest: OrbitAppManifest;
    rootDir?: string;
    devUrl?: string;
    localDir?: string;
    iconUrl?: string;
    source: MiniAppLaunchSource;
    bundleSha256?: string;
    requestedMode?: MiniAppDisplayMode;
    launchRoom?: MiniAppLaunchRoomContext;
  }): RunningMiniAppState {
    const { manifest } = params;
    const appId = manifest.id;

    const overlay = manifest.window.supportedModes.includes(WorkspaceDisplayMode.Overlay);
    if (overlay && (!params.verifiedOverlay || params.source !== 'installed' ||
      manifest.window.supportedModes.length !== 1 || !manifest.permissions.scopes.includes('window.overlay'))) {
      throw new Error('悬浮模式仅限经过验证的官方独占悬浮应用');
    }

    // 若已在运行且源路径/版本变动，先平滑关闭旧实例再重建
    if (this.instances.has(appId)) {
      this.close(appId);
    }

    const targetMode = this.pickInitialMode(manifest, params.requestedMode);
    this.evictConflictingHostSlot(targetMode, appId);

    const partition = overlay ? overlayPartition(appId, this.deps.getScopeKey()) : `persist:orbit-app-${appId}`;
    this.ensurePartitionProtocol(appId, partition);
    if (params.rootDir) {
      this.protocolTargets.set(appId, { rootDir: params.rootDir, manifest });
    }
    if (params.devUrl && manifest.runtime.crossOriginIsolated) {
      this.ensureDevCrossOriginHeaders(partition, new URL(params.devUrl).origin, true);
    }

    const view = new WebContentsView({
      webPreferences: {
        partition,
        preload: this.deps.miniAppPreloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });

    const pref = this.deps.localDb.getAppPref(this.deps.getScopeKey(), appId);
    const sidepanelWidth = pref.sidepanelWidth ?? manifest.window.sidepanelWidth ?? 400;

    const instance: RunningMiniAppInstance = {
      overlayOwner: overlay ? { subject: this.currentUser()!, session: this.overlaySession } : undefined,
      appId,
      manifest,
      source: params.source,
      bundleSha256: params.bundleSha256,
      mode: targetMode,
      sidepanelWidth,
      iconUrl: params.iconUrl,
      devUrl: params.devUrl,
      localDir: params.localDir,
      view,
      standaloneWindow: null,
      loading: true,
      startedAt: Date.now(),
      launchRoom: params.launchRoom,
    };

    const wc = view.webContents;
    this.instances.set(appId, instance);
    if (params.source === 'installed' && params.rootDir) {
      this.deps.packageManager.mountInstalledDir(appId, params.rootDir);
    }
    this.webContentsToAppId.set(wc.id, appId);

    // 悬浮组件常驻桌面，不计入游玩会话。
    if (!overlay && (params.source === 'installed' || params.source === 'builtin')) {
      void this.reportPresence(appId, manifest.name, manifest.type);
      instance.presenceTimer = setInterval(() => {
        if (!this.instances.has(appId)) return;
        void this.reportPresence(appId, manifest.name, manifest.type);
      }, 30_000);
      instance.presenceTimer.unref?.();
    }

    this.deps.localDb.setAppPref(this.deps.getScopeKey(), appId, {
      lastOpenedAt: Date.now(),
    });

    // 安全隔离：阻止容器内部跳往未授权外域，外链走系统默认浏览器
    const allowedOrigin = params.devUrl
      ? new URL(params.devUrl).origin
      : `${MINIAPP_PROTOCOL_SCHEME}://${appId}`;

    wc.setWindowOpenHandler(({ url }) => {
      if (instance.scriptPack) return { action: 'deny' };
      if (url.startsWith('https://') || url.startsWith('http://')) {
        void shell.openExternal(url);
      }
      return { action: 'deny' };
    });

    wc.on('will-navigate', (event, navUrl) => {
      if (navUrl.startsWith(allowedOrigin + '/')) return;
      event.preventDefault();
      if (navUrl.startsWith('https://') || navUrl.startsWith('http://')) {
        void shell.openExternal(navUrl);
      }
    });

    const startLoading = () => {
      instance.botMessages = false;
      instance.loading = true;
      instance.error = undefined;
      this.emitRuntimeChanged();
    };
    const petOverlay = overlay && appId === 'orbit-desktop-pet';
    if (petOverlay) {
      wc.on('will-frame-navigate', event => {
        if (!event.isMainFrame && !isAllowedPetFrameNavigation(event.url, instance.scriptPack?.id ?? '')) {
          event.preventDefault();
        }
      });
      wc.on('did-start-navigation', event => {
        if (!event.isMainFrame || event.isSameDocument) return;
        instance.scriptPack = undefined;
        instance.scriptPending = undefined;
        startLoading();
      });
    } else {
      wc.on('did-start-loading', startLoading);
    }

    wc.on('did-stop-loading', () => {
      // 子帧也会收到 did-stop-loading，只有主文档导航需要同步壳层。
      if (petOverlay && !instance.loading) return;
      instance.loading = false;
      if (!wc.isDestroyed()) {
        wc.send('orbit:sdk:event:themeChanged', this.resolveEffectiveTheme());
        wc.send('orbit:sdk:event:modeChanged', instance.mode);
        if (instance.launchRoom) {
          wc.send('orbit:sdk:event:roomJoin', instance.launchRoom);
        }
      }
      this.emitRuntimeChanged();
    });

    wc.on('did-fail-load', (_e, errorCode, errorDesc, _url, mainFrame) => {
      if (mainFrame === false) return;
      if (errorCode === -3) return; // 忽略主动取消
      instance.loading = false;
      instance.error = `加载失败 (${errorCode}): ${errorDesc}`;
      this.emitRuntimeChanged();
    });

    const loadTarget =
      params.devUrl ??
      `${MINIAPP_PROTOCOL_SCHEME}://${appId}/${manifest.entry.replace(/^\/+/, '')}`;

    if (overlay) {
      try {
        const { win, dispatch } = params.verifiedOverlay!(view, manifest.window.width, manifest.window.height);
        instance.standaloneWindow = win;
        instance.overlayDispatch = dispatch;
        wc.once('render-process-gone', () => {
          if (this.instances.get(appId) === instance) this.close(appId);
        });
        win.once('closed', () => {
          if (instance.standaloneWindow === win) {
            instance.standaloneWindow = null;
            this.close(appId);
          }
        });
      } catch (error) {
        this.close(appId);
        throw error;
      }
    } else if (targetMode === WorkspaceDisplayMode.Standalone) {
      this.attachToStandaloneWindow(instance);
    } else {
      this.syncMainWindowHostedViews();
    }

    void wc.loadURL(loadTarget);
    this.emitRuntimeChanged();
    return this.toState(instance);
  }

  private evictConflictingHostSlot(targetMode: MiniAppDisplayMode, incomingAppId: string): void {
    if (targetMode === WorkspaceDisplayMode.Standalone || targetMode === WorkspaceDisplayMode.Overlay) return;
    const conflict = this.findByMode(targetMode);
    if (conflict && conflict.appId !== incomingAppId) {
      this.close(conflict.appId);
    }
  }

  /**
   * 核心三态无损切换：同一 WebContentsView 在 主窗右侧栏 / 主窗主区 / 独立窗口 之间直接迁宿，零刷新！
   */
  switchMode(appId: string, nextMode: MiniAppDisplayMode): RunningMiniAppState | null {
    const inst = this.instances.get(appId);
    if (!inst) return null;
    if (inst.mode === nextMode) {
      this.focusInstance(inst);
      return this.toState(inst);
    }

    if (inst.overlayDispatch || nextMode === WorkspaceDisplayMode.Overlay) {
      throw new Error('悬浮窗口不能与普通窗口互相切换');
    }
    this.evictConflictingHostSlot(nextMode, appId);

    const prevMode = inst.mode;
    const mainWin = this.deps.getMainWindow();

    // 1. 从旧宿主摘下 WebContentsView（绝不销毁 webContents！）
    if (prevMode === WorkspaceDisplayMode.Standalone && inst.standaloneWindow && !inst.standaloneWindow.isDestroyed()) {
      const oldWin = inst.standaloneWindow;
      inst.standaloneWindow = null;
      this.closingForReparent.add(oldWin);
      try {
        oldWin.contentView.removeChildView(inst.view);
      } catch {
        // 忽略重复移除
      }
      // 延后到下一个 tick 销毁旧独立窗，保证发起 switchMode 的 IPC 完整返回且不触发 on('closed') 销毁实例
      setImmediate(() => {
        if (!oldWin.isDestroyed()) {
          oldWin.destroy();
        }
      });
    } else if (mainWin && !mainWin.isDestroyed()) {
      try {
        mainWin.contentView.removeChildView(inst.view);
      } catch {
        // 忽略未挂载
      }
    }

    // 2. 更新模式并持久化用户偏好
    inst.mode = nextMode;
    this.deps.localDb.setAppPref(this.deps.getScopeKey(), appId, {
      preferredMode: nextMode,
    });

    // 3. 挂入新宿主
    if (nextMode === WorkspaceDisplayMode.Standalone) {
      this.attachToStandaloneWindow(inst);
    } else {
      this.deps.showMainWindow();
      this.syncMainWindowHostedViews();
    }

    if (!inst.view.webContents.isDestroyed()) {
      inst.view.webContents.send('orbit:sdk:event:modeChanged', nextMode);
    }

    this.emitRuntimeChanged();
    return this.toState(inst);
  }

  private attachToStandaloneWindow(inst: RunningMiniAppInstance): void {
    const isMac = process.platform === 'darwin';
    const resolvedTheme = this.resolveEffectiveTheme();
    const width = Math.max(380, inst.manifest.window.width);
    const height = Math.max(480, inst.manifest.window.height + STANDALONE_HEADER_HEIGHT);

    const resolveTitleBarOverlay = () => {
      if (!isMac) {
        return {
          color: '#00000000',
          symbolColor: resolvedTheme === 'dark' ? '#e2e8f0' : '#334155',
          height: STANDALONE_HEADER_HEIGHT,
        };
      }
      return undefined;
    };
    const win = new BrowserWindow({
      width,
      height,
      minWidth: 360,
      minHeight: 420,
      resizable: inst.manifest.window.resizable,
      fullscreenable: inst.manifest.window.allowFullscreen,
      title: `${inst.manifest.name} · Orbit 工坊`,
      icon: this.deps.rendererEntry.iconPath,
      titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
      trafficLightPosition: isMac ? { x: 14, y: 12 } : undefined,
      titleBarOverlay: resolveTitleBarOverlay(),
      backgroundColor: resolvedTheme === 'dark' ? '#0d1117' : '#f3f6fb',
      webPreferences: {
        preload: this.deps.mainPreloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    inst.standaloneWindow = win;

    const syncStandaloneViewBounds = () => {
      if (win.isDestroyed() || inst.view.webContents.isDestroyed()) return;
      const [cw, ch] = win.getContentSize();
      const topOffset = win.isFullScreen() ? 0 : STANDALONE_HEADER_HEIGHT;
      inst.view.setBounds({
        x: 0,
        y: topOffset,
        width: Math.max(0, cw),
        height: Math.max(0, ch - topOffset),
      });
    };

    const hash = `miniapp-window/${encodeURIComponent(inst.appId)}`;
    if (this.deps.rendererEntry.devUrl) {
      void win.loadURL(`${this.deps.rendererEntry.devUrl}#${hash}`);
    } else {
      void win.loadFile(this.deps.rendererEntry.htmlPath, { hash });
    }

    win.contentView.addChildView(inst.view);
    // 迁往独立窗口时清空主窗缓存并重置圆角为 0，确保先设圆角/尺寸再显示
    inst.lastAppliedBounds = null;
    inst.lastBorderRadius = null;
    if (typeof inst.view.setBorderRadius === 'function') {
      inst.view.setBorderRadius(0);
    }
    syncStandaloneViewBounds();
    inst.view.setVisible(true);

    win.once('ready-to-show', syncStandaloneViewBounds);
    win.on('resize', syncStandaloneViewBounds);
    win.on('enter-full-screen', syncStandaloneViewBounds);
    win.on('leave-full-screen', syncStandaloneViewBounds);

    win.on('minimize', () => {
      if (!inst.view.webContents.isDestroyed()) {
        inst.view.webContents.send('orbit:sdk:event:pause');
      }
    });
    win.on('restore', () => {
      if (!inst.view.webContents.isDestroyed()) {
        inst.view.webContents.send('orbit:sdk:event:resume');
      }
    });

    win.on('closed', () => {
      // 若正在无损迁回主窗口，绝不销毁实例
      if (this.closingForReparent.has(win)) return;
      if (inst.standaloneWindow === win) {
        inst.standaloneWindow = null;
        this.close(inst.appId);
      }
    });
  }

  private syncMainWindowHostedViews(): void {
    const mainWin = this.deps.getMainWindow();
    if (!mainWin || mainWin.isDestroyed()) return;

    for (const inst of this.instances.values()) {
      if (inst.standaloneWindow) continue;
      if (inst.view.webContents.isDestroyed()) continue;

      const targetBounds =
        inst.mode === 'sidepanel' ? this.sidepanelBounds : this.workspaceBounds;
      const shouldShow =
        !this.overlayHidden && targetBounds.width > 0 && targetBounds.height > 0;
      const alreadyAttached = mainWin.contentView.children.includes(inst.view);

      if (shouldShow) {
        if (!alreadyAttached) {
          mainWin.contentView.addChildView(inst.view);
          inst.lastAppliedBounds = null;
          inst.lastBorderRadius = null;
        }
        // 工坊主区与右侧伴随栏顶部均紧贴直边顶栏，保持直角 0 避免出现 13px 三角露缝
        // 严格按 addChildView → setBorderRadius → setBounds → setVisible(true) 顺序执行，并用 JS 侧缓存去重（免疫 Windows 125%/150% DPI 舍入抖动）
        if (typeof inst.view.setBorderRadius === 'function' && inst.lastBorderRadius !== 0) {
          inst.view.setBorderRadius(0);
          inst.lastBorderRadius = 0;
        }
        const prevBounds = inst.lastAppliedBounds;
        if (
          !prevBounds ||
          prevBounds.x !== targetBounds.x ||
          prevBounds.y !== targetBounds.y ||
          prevBounds.width !== targetBounds.width ||
          prevBounds.height !== targetBounds.height
        ) {
          inst.view.setBounds(targetBounds);
          inst.lastAppliedBounds = { ...targetBounds };
        }
        inst.view.setVisible(true);
      } else {
        inst.view.setVisible(false);
        if (alreadyAttached) {
          mainWin.contentView.removeChildView(inst.view);
        }
        inst.lastAppliedBounds = null;
        inst.lastBorderRadius = null;
      }
    }
  }

  private focusInstance(inst: RunningMiniAppInstance): void {
    if (inst.standaloneWindow && !inst.standaloneWindow.isDestroyed()) {
      if (inst.standaloneWindow.isMinimized()) inst.standaloneWindow.restore();
      inst.standaloneWindow.show();
      inst.standaloneWindow.focus();
    } else {
      this.deps.showMainWindow();
    }
  }

  reload(appId: string): void {
    const inst = this.instances.get(appId);
    if (!inst || inst.view.webContents.isDestroyed()) return;
    // 若为本地目录调试，刷新前顺便重读一次 manifest
    if (inst.source === 'local-dir' && inst.localDir) {
      try {
        const refreshed = this.deps.packageManager.readLocalDirManifest(inst.localDir);
        inst.manifest = refreshed;
        this.protocolTargets.set(appId, { rootDir: inst.localDir, manifest: refreshed });
      } catch {
        // 保留旧 manifest
      }
    }
    inst.view.webContents.reloadIgnoringCache();
  }

  openDevTools(appId: string): void {
    const inst = this.instances.get(appId);
    if (!inst || inst.view.webContents.isDestroyed()) return;
    inst.view.webContents.openDevTools({ mode: 'detach' });
  }

  toggleFullscreen(appId: string): void {
    const inst = this.instances.get(appId);
    if (!inst || inst.overlayDispatch || !inst.standaloneWindow || inst.standaloneWindow.isDestroyed()) return;
    inst.standaloneWindow.setFullScreen(!inst.standaloneWindow.isFullScreen());
  }

  private async reportPresence(appId: string, appName: string, appType: string): Promise<void> {
    try {
      const token = await this.deps.getOrbitApiToken();
      if (!token) return;
      const base = getOrbitEndpoints().orbitApiBase;
      await fetch(`${base}/api/v1/apps/${encodeURIComponent(appId)}/presence`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ appName, appType }),
      });
    } catch {
      // 静默忽略网络抖动，不影响本地运行
    }
  }

  private async clearPresence(appId: string): Promise<void> {
    try {
      const token = await this.deps.getOrbitApiToken();
      if (!token) return;
      const base = getOrbitEndpoints().orbitApiBase;
      await fetch(`${base}/api/v1/apps/${encodeURIComponent(appId)}/presence`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      // 静默忽略
    }
  }

  private async endPlaySession(appId: string, durationSeconds: number): Promise<void> {
    try {
      const token = await this.deps.getOrbitApiToken();
      if (!token) return;
      const base = getOrbitEndpoints().orbitApiBase;
      await fetch(`${base}/api/v1/apps/${encodeURIComponent(appId)}/play-session/end`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ durationSeconds }),
      });
    } catch {
      // 静默忽略
    }
  }

  close(appId: string): void {
    const inst = this.instances.get(appId);
    if (!inst) return;
    this.instances.delete(appId);
    this.protocolTargets.delete(appId);

    if (inst.presenceTimer) {
      clearInterval(inst.presenceTimer);
      inst.presenceTimer = undefined;
      // 仅结算启动过在玩心跳的会话。
      if (inst.source === 'installed') {
        const durationSeconds = Math.max(0, Math.round((Date.now() - inst.startedAt) / 1000));
        void this.endPlaySession(appId, durationSeconds);
      } else if (inst.source === 'builtin') {
        void this.clearPresence(appId);
      }
    }

    const wc = inst.view.webContents;
    if (!wc.isDestroyed()) {
      this.webContentsToAppId.delete(wc.id);
    }

    const mainWin = this.deps.getMainWindow();
    if (mainWin && !mainWin.isDestroyed()) {
      try {
        mainWin.contentView.removeChildView(inst.view);
      } catch {
        // 忽略
      }
    }

    const oldWin = inst.standaloneWindow;
    if (oldWin && !oldWin.isDestroyed()) {
      inst.standaloneWindow = null;
      this.closingForReparent.add(oldWin);
      try {
        oldWin.contentView.removeChildView(inst.view);
      } catch {
        // 忽略
      }
      if (!inst.overlayDispatch) oldWin.destroy();
    }

    try {
      if (!wc.isDestroyed()) {
        wc.close();
      }
    } catch {
      // 忽略关闭异常
    }

    if (inst.source === 'installed') {
      void this.deps.packageManager.releaseInstalledDir(appId).catch((error) =>
        console.warn('[orbit:hub] obsolete build cleanup failed', error));
    }
    // 让内置窗口先接回显示，避免最后一个悬浮窗销毁时 Electron 提前退出。
    try {
      this.emitRuntimeChanged();
    } finally {
      if (inst.overlayDispatch && oldWin && !oldWin.isDestroyed()) oldWin.destroy();
    }
  }

  /** 主窗口关闭时回收依附在主窗口上的小程序视图，保留或一并销毁全部容器。 */
  destroyMainWindowHostedApps(): void {
    for (const inst of [...this.instances.values()]) {
      if (!inst.standaloneWindow) {
        this.close(inst.appId);
      }
    }
  }

  closeOverlays(): void {
    this.overlaySession++;
    for (const appId of this.overlayInstalls.keys()) this.deps.packageManager.cancelInstall(appId);
    this.overlayInstalls.clear();
    for (const check of this.overlayChecks.values()) check.abort(new Error(MINIAPP_INSTALL_CANCELLED_MESSAGE));
    for (const inst of this.instances.values()) if (inst.overlayDispatch) this.close(inst.appId);
  }

  destroyAll(): void {
    this.closeOverlays();
    for (const appId of [...this.instances.keys()]) {
      this.close(appId);
    }
  }
}
