import { CalendarSubscriptionSource } from '../../src/shared/business-enums';
import { WorkspaceDisplayMode } from '../../src/shared/business-enums';
/** Orbit（伴程）Electron 主进程入口：单实例锁、协议注册、三层存储、窗口管理与 IPC 编排。 */
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, protocol, session, shell, systemPreferences } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { petAssetResponse } from '../pet/petProtocol';
import { DesktopPetMessageSchema, OrbitPetPackManifestSchema } from '../../src/shared/pet';
import { FloatingPositionSchema } from '../../src/shared/ipc';
import { z } from 'zod';
import { CapsuleUpdateHintSchema } from '../../src/shared/capsule';
import { parseBlogUrl } from '../../src/shared/blogUrl';
import { getOrbitEndpoints } from '../../src/shared/env';
import { GlobalShortcutActionSchema, normalizeShortcut, type GlobalShortcutAction } from '../../src/shared/shortcuts';
import { GlobalShortcutBinding } from '../globalShortcutBinding';
import { ShortcutUnavailableError } from '../shortcutKeyState';
import {
  ChangePasswordInputSchema,
  DocBoundsSchema,
  ExternalSignInOptionsSchema,
  MfaVerifyInputSchema,
  OrbitConfigPatchSchema,
  PasswordSignInInputSchema,
  UpdateAvatarUrlInputSchema,
  type FloatingPunchResult,
  type QuickPunchRequest,
} from '../../src/shared/ipc';
import {
  HubLaunchSchema,
  MiniAppBoundsSchema,
  MiniAppDisplayModeSchema,
  MiniAppEngineSchema,
  MiniAppIdSchema,
  MiniAppPermissionScopeSchema,
  MiniAppTypeSchema,
} from '../../src/shared/miniapp';
import {
  ImportIcsFileInputSchema,
  SaveCalendarCategoryInputSchema,
  SaveCalendarSubscriptionInputSchema,
  UpsertCalendarEventInputSchema,
  UpsertCalendarTaskInputSchema,
} from '../../src/shared/calendar';
import {
  fetchIcsSubscription,
  pickAndParseLocalIcsFile,
  syncCnHolidaysData,
} from '../schedule/calendarSync';
import {
  ApplySwpuImportInputSchema,
  CreateScheduleInputSchema,
  OrbitSharePackageSchema,
  SaveTimetableInputSchema,
  UpdateScheduleInputSchema,
  UpsertCourseInputSchema,
  buildOrbitSharePackage,
  generateScheduleIcs,
} from '../../src/shared/schedule';
import { AuthService, ORBIT_SHARED_PARTITION } from '../auth/authService';
import { parseOrbitProtocolUrl } from '../auth/protocol';
import { resolveAutoLaunch } from '../autoLaunch';
import { CapsuleRegistry } from '../capsules/capsuleRegistry';
import { lecDocChannelConfig } from '../capsules/capsuleSeed';
import { LocalDocHost } from '../doc/localDocHost';
import {
  MiniAppContainerManager,
  registerMiniAppProtocolScheme,
} from '../miniapp/containerManager';
import { MiniAppPackageManager } from '../miniapp/packageManager';
import { requestMacLocationPermission, scanNearbyWifi } from '../network/wifiScanner';
import { SwpuScheduleImporter } from '../schedule/swpuImporter';
import { ConfigStore } from '../storage/configStore';
import { DeviceSessionStore } from '../storage/deviceSessionStore';
import { LocalDB } from '../storage/localDb';
import { SecretStore } from '../storage/secretStore';
import { TrayManager } from '../tray/trayManager';
import { OrbitUpdater } from '../updater/releaseUpdater';
import { safeSendToWindow } from '../windows/safeSend';
import { bindNativeCommandPalette } from '../windows/commandPalette';
import { WindowManager } from '../windows/windowManager';
import {
  capsuleUpdated,
  clearAllPendingQuickPunch,
  resolveAppIconPath,
  currentScopeKey,
  handleProtocolUrl,
  resumeCapsules,
  sendToMainWindow,
  settlePendingQuickPunch,
  state,
  suspendCapsules,
} from './state';
import { cleanupBeforeQuit } from './lifecycle';
import { registerIpcHandlers } from './ipc';
import { submitQuickPunch } from './quickPunch';

export async function startMain(): Promise<void> {
  if (!state.gotLock) return;
  // macOS Dock 图标与原生应用菜单栏（保证 Dock 图标常驻、Cmd+Tab 可见、聚焦窗口时左上角显示 Orbit）
  if (process.platform === 'darwin') {
    if (app.dock) {
      const dockIconPath = resolveAppIconPath('dock-icon.png') ?? resolveAppIconPath('icon.png');
      if (dockIconPath) {
        const dockImage = nativeImage.createFromPath(dockIconPath);
        if (!dockImage.isEmpty()) {
          app.dock.setIcon(dockImage);
        }
      }
      void app.dock.show();
    }
    const macMenu = Menu.buildFromTemplate([
      {
        label: 'Orbit',
        submenu: [
          { role: 'about', label: '关于 Orbit' },
          { type: 'separator' },
          { role: 'services', label: '服务' },
          { type: 'separator' },
          { role: 'hide', label: '隐藏 Orbit' },
          { role: 'hideOthers', label: '隐藏其他' },
          { role: 'unhide', label: '全部显示' },
          { type: 'separator' },
          {
            label: '退出 Orbit',
            accelerator: 'Command+Q',
            click: () => {
              state.windowManager?.markQuitting();
              app.quit();
            },
          },
        ],
      },
      {
        label: '编辑',
        submenu: [
          { role: 'undo', label: '撤销' },
          { role: 'redo', label: '重做' },
          { type: 'separator' },
          { role: 'cut', label: '剪切' },
          { role: 'copy', label: '复制' },
          { role: 'paste', label: '粘贴' },
          { role: 'selectAll', label: '全选' },
        ],
      },
      {
        label: '视图',
        submenu: [
          { role: 'reload', label: '重新加载' },
          { role: 'forceReload', label: '强制重新加载' },
          { type: 'separator' },
          { role: 'resetZoom', label: '实际大小' },
          { role: 'zoomIn', label: '放大' },
          { role: 'zoomOut', label: '缩小' },
          { type: 'separator' },
          { role: 'togglefullscreen', label: '进入全屏幕' },
        ],
      },
      {
        label: '窗口',
        submenu: [
          { role: 'minimize', label: '最小化' },
          { role: 'zoom', label: '缩放' },
          { type: 'separator' },
          { role: 'front', label: '前置全部窗口' },
          { role: 'close', label: '关闭窗口' },
        ],
      },
    ]);
    Menu.setApplicationMenu(macMenu);
  }

  // 博客 API 只向主渲染进程开放配置的源。外部博客视图使用独立 session。
  const isDevRenderer = !app.isPackaged && Boolean(process.env.ELECTRON_RENDERER_URL);
  const blogApiOrigin = new URL(getOrbitEndpoints().blogApiBase).origin;
  const cspHeader = isDevRenderer
    ? `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https://sso.lecspace.top https://punch.lecspace.top https://doc.lecspace.top https://orbit.lecspace.top wss://orbit.lecspace.top ${blogApiOrigin} http://localhost:* ws://localhost:* http://127.0.0.1:* ws://127.0.0.1:*;`
    : `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https://sso.lecspace.top https://punch.lecspace.top https://doc.lecspace.top https://orbit.lecspace.top wss://orbit.lecspace.top ${blogApiOrigin};`;
  protocol.handle('orbit-pet', (request) =>
    petAssetResponse(request.url, state.windowManager, request.headers.get('origin')),
  );
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (details.url.startsWith('orbit-pet:')) return callback({});
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [state.windowManager?.isDesktopPetRenderer(details.webContentsId)
          ? cspHeader + " frame-src 'self' orbit-pet:;" : cspHeader],
      },
    });
  });

  const userDataDir = app.getPath('userData');
  state.configStore = new ConfigStore(userDataDir);
  state.secretStore = new SecretStore(userDataDir);
  state.authService = new AuthService(
    state.secretStore,
    state.configStore,
    new DeviceSessionStore(userDataDir),
    () => state.windowManager.resetDocSession(),
  );
  const sharedAuthSession = state.authService.getSharedSession();
  if (!sharedAuthSession.isPersistent()) {
    // Older versions may still have LecSSO/Doc cookies in the formerly shared partition.
    await session.fromPartition(ORBIT_SHARED_PARTITION).clearStorageData({ storages: ['cookies'] })
      .catch(() => console.warn('[orbit:auth] 无法清理旧共享分区的认证 Cookie'));
  }
  state.localDb = new LocalDB(userDataDir);
  state.localDocHost = new LocalDocHost({ getSession: () => sharedAuthSession, capsuleOnly: app.isPackaged });
  if (app.isPackaged) {
    state.capsuleRegistry = new CapsuleRegistry({
      environment: 'production', persistence: state.localDb, userData: userDataDir,
      resources: process.resourcesPath, orbitVersion: app.getVersion(), online: () => net.isOnline(),
    });
    state.capsuleRegistry.register(lecDocChannelConfig);
    powerMonitor.on('suspend', suspendCapsules);
    powerMonitor.on('resume', resumeCapsules);
  }
  const docCapsule = state.capsuleRegistry?.get(lecDocChannelConfig.channel);
  await state.localDocHost.start().catch(() => console.warn('云文档本地服务启动失败，请稍后重试'));
  state.updater = new OrbitUpdater({
    onBeforeInstall: () => {
      cleanupBeforeQuit();
    },
  });

  // electron-vite 输出结构：out/main/index.js、out/preload/index.js、out/preload/docPreload.js、out/preload/miniAppPreload.js、out/renderer/index.html
  const preloadPath = path.join(__dirname, '../preload/index.js');
  const docPreloadPath = path.join(__dirname, '../preload/docPreload.js');
  const miniAppPreloadPath = path.join(__dirname, '../preload/miniAppPreload.js');
  const htmlPath = path.join(__dirname, '../renderer/index.html');
  const appIconPath = resolveAppIconPath('icon.png');
  const builtinSeedDirs = [
    process.resourcesPath ? path.join(process.resourcesPath, 'seed-apps') : '',
    path.resolve(__dirname, '../../resources/seed-apps'),
    path.resolve(app.getAppPath(), 'resources/seed-apps'),
  ].filter(Boolean);
  state.miniAppPackageManager = new MiniAppPackageManager(userDataDir, state.localDb, builtinSeedDirs);

  state.windowManager = new WindowManager(
    state.configStore,
    state.localDb,
    currentScopeKey,
    () => state.authService.getState().authenticated,
    preloadPath,
    docPreloadPath,
    state.localDocHost,
    {
      devUrl: app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL,
      htmlPath,
      iconPath: appIconPath,
    },
    async (challengeId) => {
      try {
        await state.authService.submitApproveDecision(challengeId, 'approve');
        return true;
      } catch (err) {
        console.error('[orbit:main] silent approveInternalDocSignIn failed:', err);
        return false;
      }
    },
    {
      getSharedSession: () => sharedAuthSession,
      canAutoBridgeDocSignIn: () => state.authService.canAutoBridgeDocSignIn(),
    },
    userDataDir,
    docCapsule?.manager,
    docCapsule?.health,
    (nextState) => state.miniAppContainerManager?.broadcastFloatingState(nextState),
  );
  state.windowManager.onShortcutRecordingChanged = recording => state.shortcutBindings.toggleMainWindow.setRecording(recording);
  state.capsuleRegistry?.start();

  state.trayManager = new TrayManager({
    onShowMain: () => state.windowManager.showMainWindow(),
    onQuickPunch: () => sendToMainWindow('orbit:system:quickPunch'),
    onToggleFloatingBall: () => {
      const next = state.configStore.update({
        floatingBallEnabled: !state.configStore.get().floatingBallEnabled,
      });
      state.windowManager.syncFloatingBallEnabled(next.floatingBallEnabled);
      state.trayManager.setFloatingBallEnabled(next.floatingBallEnabled);
    },
    onQuit: () => {
      state.windowManager.markQuitting();
      app.quit();
    },
  });

  state.miniAppContainerManager = new MiniAppContainerManager({
    packageManager: state.miniAppPackageManager,
    localDb: state.localDb,
    getScopeKey: currentScopeKey,
    getAuthState: () => state.authService.getState(),
    getOrbitApiToken: () => state.authService.getApiToken('orbit'),
    getMainWindow: () => state.windowManager.getMainWindow(),
    getFloatingState: () => state.windowManager.getFloatingState(),
    submitPunch: submitQuickPunch,
    showMainWindow: () => state.windowManager.showMainWindow(),
    mainPreloadPath: preloadPath,
    miniAppPreloadPath,
    notifyPetWalletChanged: () => state.windowManager.notifyPetWalletChanged(),
    rendererEntry: {
      devUrl: app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL,
      htmlPath,
      iconPath: appIconPath,
    },
    onToastRequested: (payload) => {
      sendToMainWindow('orbit:hub:toastRequested', payload);
    },
  });
  state.miniAppContainerManager.registerSdkIpcHandlers();
  state.miniAppContainerManager.reminders.start();
  state.miniAppContainerManager.onRuntimeChanged((snapshot) => {
    state.windowManager.setOfficialBallActive(snapshot.apps.some(item =>
      item.appId === 'orbit-floating-ball' && item.mode === 'overlay' && !item.loading && !item.error));
    sendToMainWindow('orbit:hub:runtimeChanged', snapshot);
  });

  state.swpuScheduleImporter = new SwpuScheduleImporter(
    () => state.windowManager.getMainWindow(),
    (nextState) => {
      sendToMainWindow('orbit:schedule:importStateChanged', nextState);
    },
  );

  registerIpcHandlers();

  let lastAuth = state.authService.getState();
  state.authService.onStateChanged((nextState) => {
    const identityChanged = lastAuth.authenticated !== nextState.authenticated ||
      lastAuth.profile?.subject !== nextState.profile?.subject;
    if (!nextState.authenticated || (lastAuth.authenticated && identityChanged)) {
      state.approvedSwpuTlsCerts.clear();
      void state.swpuScheduleImporter?.resetForSignOut();
    }
    state.windowManager.onAuthSessionUpdated(nextState.authenticated);
    if (identityChanged) {
      state.miniAppContainerManager.closeOverlays();
      state.windowManager.resetDesktopPetSession();
      const summary = state.windowManager.resetFloatingPunchSummary(nextState.authenticated, lastAuth.authenticated);
      state.trayManager.updatePunchSummary(summary);
      clearAllPendingQuickPunch('登录状态已变更，请确认当前账号。');
    }
    lastAuth = nextState;
    sendToMainWindow('orbit:auth:stateChanged', nextState);
  });
  state.windowManager.onDocStateChanged((nextState) => {
    sendToMainWindow('orbit:doc:stateChanged', nextState);
  });
  state.updater.onStateChanged((nextState) => {
    sendToMainWindow('orbit:system:updateState', nextState);
  });

  const initialCfg = state.configStore.get();
  state.windowManager.syncTheme(initialCfg.theme);
  state.miniAppContainerManager.syncTheme(initialCfg.theme);
  nativeTheme.on('updated', () => {
    state.miniAppContainerManager?.syncTheme(state.configStore.get().theme);
  });
  state.windowManager.createMainWindow();
  // 任意主窗口重新聚焦时节流复查更新（15 分钟内不重复请求），避免常驻托盘或重建窗口后错过发版
  app.on('browser-window-focus', () => {
    void state.updater?.checkIfStale(15 * 60 * 1000);
  });
  state.trayManager.init(appIconPath);
  for (const action of GlobalShortcutActionSchema.options) {
    state.shortcutBindings[action].restore(initialCfg.globalShortcuts[action]);
  }
  state.trayManager.setFloatingBallEnabled(initialCfg.floatingBallEnabled);
  state.windowManager.syncDesktopPetVisibility();
  state.windowManager.syncFloatingBallEnabled(initialCfg.floatingBallEnabled);
  state.windowManager.startHealthReminderTimer();
  state.updater.startAutoCheck();
  await state.authService.restoreSession();
}
