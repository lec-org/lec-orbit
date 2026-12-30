import { MiniAppInstallStage, MiniAppKind } from '../../../src/shared/business-enums';
import type { TrayPunchSummary, QuickPunchRequest, FloatingPunchResult } from '../../../src/shared/ipc';
import { checkOverlayVersion } from '../../extensions/overlayRelease';
import { MiniAppReminderScheduler } from '../../reminders/miniAppReminderScheduler';
import type { OverlaySurfaceFactory } from '../overlaySurface';
import { WorkspaceDisplayMode } from '../../../src/shared/business-enums';
import {
  deriveRuntimeExtensionDescriptor,
  hasExtensionSurface,
  isOverlayExtensionPolicyEligible,
  unauthorizedExtensionScopes,
} from '../../extensions/runtime';
import { findExtensionPolicyDeniedScopes } from '../../../src/shared/extension';
import {
  installPetHostNavigationGuards,
  petHostBeginLoading,
  petHostBlocksWindowOpen,
  petHostShouldIgnoreStopLoading,
} from '../../extensions/petHost';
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
import path from 'node:path';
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
import type { LocalDB } from '../../storage/localDb';
import { safeSendToWindow } from '../../windows/safeSend';
import type { MiniAppPackageManager } from '../packageManager';
import { LocalDirWatcher } from '../localDirWatcher';
import {
  assertLocalDevExtensionAllowed,
  LocalDevExtensionCapabilityError,
} from '../localDevPolicy';
import {
  buildContainerSecurityHeaders,
  resolveAssetHeaders,
  resolveSafeBundleFile,
} from '../protocolHeaders';

import { MINIAPP_PROTOCOL_SCHEME, STANDALONE_HEADER_HEIGHT, registerMiniAppProtocolScheme, overlayPartition, ActiveProtocolTarget, RunningMiniAppInstance, ContainerManagerDeps, isLocalhostDevUrl, ContainerHost } from './types';

export const mountRepo = {
  mountBundle(this: ContainerHost, params: {
    verifiedOverlay?: OverlaySurfaceFactory;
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

    if (params.source === 'local-dir' || params.source === 'dev-url') {
      assertLocalDevExtensionAllowed(manifest, params.source);
    }

    const descriptor = deriveRuntimeExtensionDescriptor(manifest, params.source);
    const policyDeniedScopes = findExtensionPolicyDeniedScopes(descriptor);
    if (policyDeniedScopes.length > 0) {
      throw new Error(`扩展无权申请敏感能力：${policyDeniedScopes.join('、')}`);
    }
    const overlay = hasExtensionSurface(descriptor, WorkspaceDisplayMode.Overlay);
    if (overlay && (!params.verifiedOverlay || params.source !== 'installed' ||
      manifest.window.supportedModes.length !== 1 || !isOverlayExtensionPolicyEligible(descriptor))) {
      throw new Error('悬浮模式仅限经过验证的独占悬浮扩展');
    }

    // 若已在运行且源路径/版本变动，先平滑关闭旧实例再重建
    if (this.instances.has(appId)) {
      this.close(appId);
    }

    const targetMode = this.pickInitialMode(manifest, params.requestedMode);
    this.evictConflictingHostSlot(targetMode, appId);

    const partition = overlay ? overlayPartition(appId, this.deps.getScopeKey()) : `persist:orbit-app-${appId}`;
    this.ensurePartitionProtocol(appId, partition, descriptor);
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

    const scopeKey = this.deps.getScopeKey();
    const pref = this.deps.localDb.getAppPref(scopeKey, appId);
    if (pref.enabled === false) {
      if (!view.webContents.isDestroyed()) view.webContents.close();
      throw new Error('扩展已停用');
    }
    const grantedScopes = pref.grantedScopes ?? [];
    const deniedScopes = unauthorizedExtensionScopes(descriptor, grantedScopes);
    if (deniedScopes.length > 0) {
      if (!view.webContents.isDestroyed()) view.webContents.close();
      throw new Error(`扩展未授权，无权申请敏感能力：${deniedScopes.join('、')}`);
    }
    this.rememberExtensionEnabled(appId, true);
    const sidepanelWidth = pref.sidepanelWidth ?? manifest.window.sidepanelWidth ?? 400;

    const instance: RunningMiniAppInstance = {
      overlayOwner: overlay ? { subject: this.currentUser()!, session: this.overlaySession } : undefined,
      appId,
      manifest,
      extension: descriptor,
      grantScopeKey: scopeKey,
      grantedScopes,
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

    this.deps.localDb.setAppPref(scopeKey, appId, {
      lastOpenedAt: Date.now(),
    });

    // 安全隔离：阻止容器内部跳往未授权外域，外链走系统默认浏览器
    const allowedOrigin = params.devUrl
      ? new URL(params.devUrl).origin
      : `${MINIAPP_PROTOCOL_SCHEME}://${appId}`;

    wc.setWindowOpenHandler(({ url }) => {
      if (petHostBlocksWindowOpen(instance)) return { action: 'deny' };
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
      petHostBeginLoading(instance);
      instance.loading = true;
      instance.error = undefined;
      this.emitRuntimeChanged();
    };
    if (!installPetHostNavigationGuards(instance, startLoading)) {
      wc.on('did-start-loading', startLoading);
    }

    wc.on('did-stop-loading', () => {
      // 子帧也会收到 did-stop-loading，只有主文档导航需要同步壳层。
      if (petHostShouldIgnoreStopLoading(instance)) return;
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
        const { win, dispatch } = params.verifiedOverlay!(descriptor, view);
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
    if (params.source === 'local-dir' && params.localDir) {
      this.startLocalDirWatcher(instance, params.localDir);
    }
    this.emitRuntimeChanged();
    return this.toState(instance);
  },

  switchMode(this: ContainerHost, appId: string, nextMode: MiniAppDisplayMode): RunningMiniAppState | null {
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
  },

  attachToStandaloneWindow(this: ContainerHost, inst: RunningMiniAppInstance): void {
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
  },

  syncMainWindowHostedViews(this: ContainerHost): void {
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
  },

  focusInstance(this: ContainerHost, inst: RunningMiniAppInstance): void {
    if (inst.standaloneWindow && !inst.standaloneWindow.isDestroyed()) {
      if (inst.standaloneWindow.isMinimized()) inst.standaloneWindow.restore();
      inst.standaloneWindow.show();
      inst.standaloneWindow.focus();
    } else {
      this.deps.showMainWindow();
    }
  },

  startLocalDirWatcher(this: ContainerHost, inst: RunningMiniAppInstance, dirPath: string): void {
    const appId = inst.appId;
    const onChange = () => {
      if (this.instances.get(appId) !== inst) return;
      this.reload(appId);
    };
    try {
      const resolvedDir = path.resolve(dirPath);
      if (this.deps.createLocalDirWatcher) {
        inst.localWatcher = this.deps.createLocalDirWatcher(resolvedDir, onChange);
        return;
      }
      const watcher = new LocalDirWatcher(resolvedDir, { onChange });
      watcher.start();
      inst.localWatcher = watcher;
    } catch (error) {
      console.warn('[orbit:hub] local-dir watcher start failed:', error);
    }
  },

  reload(this: ContainerHost, appId: string): void {
    const inst = this.instances.get(appId);
    if (!inst || inst.view.webContents.isDestroyed()) return;
    // 若为本地目录调试，刷新前顺便重读一次 manifest
    if (inst.source === 'local-dir' && inst.localDir) {
      try {
        const refreshed = this.deps.packageManager.readLocalDirManifest(inst.localDir);
        assertLocalDevExtensionAllowed(refreshed, 'local-dir');
        inst.manifest = refreshed;
        this.protocolTargets.set(appId, { rootDir: inst.localDir, manifest: refreshed });
      } catch (error) {
        if (error instanceof LocalDevExtensionCapabilityError) {
          // 拒绝把敏感的清单热应用到本地开发扩展，保留旧清单且不刷新
          console.warn('[orbit:hub] local-dir manifest rejected:', error.message);
          return;
        }
        // 保留旧 manifest
      }
    }
    inst.view.webContents.reloadIgnoringCache();
  },

  openDevTools(this: ContainerHost, appId: string): void {
    const inst = this.instances.get(appId);
    if (!inst || inst.view.webContents.isDestroyed()) return;
    inst.view.webContents.openDevTools({ mode: 'detach' });
  },

  toggleFullscreen(this: ContainerHost, appId: string): void {
    const inst = this.instances.get(appId);
    if (!inst || inst.overlayDispatch || !inst.standaloneWindow || inst.standaloneWindow.isDestroyed()) return;
    inst.standaloneWindow.setFullScreen(!inst.standaloneWindow.isFullScreen());
  },
};

export type MountRepo = typeof mountRepo;
