import { expect, mock, test } from 'bun:test';
import { EventEmitter } from 'node:events';

test('主进程注册文档渠道，只转发主窗口合法提示，退出先解绑再销毁注册表、宿主和数据库', async () => {
  const calls: string[] = [];
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipcMain = Object.assign(new EventEmitter(), {
    handle(channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) {
      handlers.set(channel, handler);
    },
  });
  const miniAppLifecycle: string[] = [];
  const shortcuts = new Map<string, () => void>();
  const shortcutsSent: string[] = [];
  const config = { globalShortcuts: { toggleMainWindow: 'Ctrl+Tab', alternate: { openDoc: 'F9' } } };
  const powerMonitor = new EventEmitter();
  const mainFrame = {};
  const docFrame = {};
  const contexts: unknown[] = [];
  const manager = {};
  const health = {};
  const updated = 'orbit:capsule:updated';
  const restored = 'orbit:capsule:networkRestored';
  const listeners = () => [
    ipcMain.listenerCount(updated), ipcMain.listenerCount(restored),
    powerMonitor.listenerCount('suspend'), powerMonitor.listenerCount('resume'),
  ];
  let atDispose: number[] = [];
  let startup!: Promise<void>;
  let emitAuth!: (state: { authenticated: boolean; profile?: { subject: string } }) => void;
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true, setName() {}, setAsDefaultProtocolClient() {}, requestSingleInstanceLock: () => true,
    getPath: () => '.', getAppPath: () => '.', getVersion: () => '0.2.10',
    whenReady: () => ({ then(run: () => Promise<void>) { startup = run(); } }),
  });
  mock.module('electron', () => ({
    app, ipcMain, powerMonitor, nativeTheme: new EventEmitter(),
    globalShortcut: {
      register(key: string, trigger: () => void) {
        if (shortcuts.has(key) || key === 'F12') return false;
        shortcuts.set(key, trigger);
        return true;
      },
      unregister(key: string) { shortcuts.delete(key); },
    }, session: {
      defaultSession: { webRequest: { onHeadersReceived() {} } },
    },
    BrowserWindow: class {}, WebContentsView: class {}, clipboard: {}, dialog: {}, nativeImage: {}, net: {},
    Notification: class {}, protocol: { handle() {}, registerSchemesAsPrivileged() {} }, shell: {}, systemPreferences: {}, Menu: { buildFromTemplate() {}, setApplicationMenu() {} },
  }));
  mock.module('../electron/capsules/capsuleRegistry', () => ({
    CapsuleRegistry: class {
      register({ channel }: { channel: string }) { calls.push('注册 ' + channel); }
      get(channel: string) {
        expect(channel).toBe('lec-doc');
        return { manager, health };
      }
      start() { calls.push('启动'); }
      notifyUpdated(channel: string, seq: number) { calls.push('更新 ' + channel + ' ' + seq); }
      onNetworkRestored() { calls.push('联网'); }
      onSuspend() { calls.push('睡眠'); }
      onResume() { calls.push('唤醒'); }
      dispose() { atDispose = listeners(); calls.push('销毁注册表'); }
    },
  }));
  mock.module('../electron/windows/windowManager', () => ({
    WindowManager: class {
      constructor(...args: unknown[]) {
        expect(args.at(-3)).toBe(manager);
        expect(args.at(-2)).toBe(health);
        expect(args.at(-1)).toBeFunction();
        calls.push('接入窗口');
      }
      acceptsMainFrame(event: unknown) { return event === mainFrame; }
      acceptsDocBridge(event: unknown) { return event === docFrame; }
      updateDocPageContext(payload: unknown) { contexts.push(payload); }
      triggerGlobalShortcut(action: string) { shortcutsSent.push(action); }
      onDocStateChanged() {}
      syncTheme() {}
      createMainWindow() {}
      syncFloatingBallEnabled() {}
      syncDesktopPetVisibility() {}
      startHealthReminderTimer() {}
      getMainWindow() { return null; }
      onAuthSessionUpdated() {}
      resetDesktopPetSession() {}
      resetFloatingPunchSummary() {}
      markQuitting() {}
      blog = { destroy() {} };
      destroyFloatingBallWindow() {}
    },
  }));
  mock.module('../electron/doc/localDocHost', () => ({
    LocalDocHost: class {
      async start() { calls.push('启动宿主'); }
      stop() { calls.push('停止宿主'); }
    },
  }));
  mock.module('../electron/storage/localDb', () => ({
    LocalDB: class { close() { calls.push('关闭数据库'); } },
  }));
  mock.module('../electron/storage/configStore', () => ({
    ConfigStore: class {
      get() { return config; }
      update(patch: object) { return Object.assign(config, patch); }
    },
  }));
  mock.module('../electron/storage/deviceSessionStore', () => ({ DeviceSessionStore: class {} }));
  mock.module('../electron/storage/secretStore', () => ({ SecretStore: class {} }));
  mock.module('../electron/auth/authService', () => ({
    ORBIT_SHARED_PARTITION: '测试',
    AuthService: class {
      getSharedSession() { return { isPersistent: () => true }; }
      getState() { return {}; }
      onStateChanged(listener: typeof emitAuth) { emitAuth = listener; }
      async restoreSession() {}
      dispose() {}
    },
  }));
  mock.module('../electron/miniapp/containerManager', () => ({
    registerMiniAppProtocolScheme() {},
    MiniAppContainerManager: class {
      reminders = {
        start() {}, stop() {},
        invalidateApp(id: string) { miniAppLifecycle.push('提醒换代 ' + id); },
      };
      registerSdkIpcHandlers() {}
      onRuntimeChanged() {}
      syncTheme() {}
      closeOverlays() { calls.push('关闭悬浮窗'); }
      close(id: string) { miniAppLifecycle.push('关窗 ' + id); }
      destroyAll() { miniAppLifecycle.push('关闭全部'); }
    },
  }));
  mock.module('../electron/miniapp/packageManager', () => ({
    MiniAppPackageManager: class {
      async uninstall(id: string, beforeRemoval?: () => void) {
        beforeRemoval?.();
        miniAppLifecycle.push('卸载 ' + id);
      }
      async clearAllCache() {
        miniAppLifecycle.push('清缓存');
        return { freedBytes: 1 };
      }
    },
  }));
  mock.module('../electron/schedule/swpuImporter', () => ({ SwpuScheduleImporter: class { destroy() {} async resetForSignOut() {} } }));
  mock.module('../electron/tray/trayManager', () => ({
    TrayManager: class { init() {} setFloatingBallEnabled() {} updatePunchSummary() {} dispose() {} },
  }));
  mock.module('../electron/updater/releaseUpdater', () => ({
    OrbitUpdater: class { onStateChanged() {} startAutoCheck() {} stopAutoCheck() {} },
  }));

  await import('../electron/main');
  await startup;
  expect(calls).toEqual(['注册 lec-doc', '启动宿主', '接入窗口', '启动']);
  expect(listeners()).toEqual([1, 1, 1, 1]);
  const context = { pageSlug: 'AbC123xYz9', pageTitle: '中'.repeat(254) + '🌏文档', spaceName: '组'.repeat(140) };
  ipcMain.emit('orbit:doc-bridge:pageContext', mainFrame, context);
  ipcMain.emit('orbit:doc-bridge:pageContext', docFrame, { ...context, pageSlug: 'x'.repeat(257) });
  ipcMain.emit('orbit:doc-bridge:pageContext', docFrame, context);
  expect(contexts).toEqual([{ pageSlug: context.pageSlug, pageTitle: '中'.repeat(254) + '…', spaceName: '组'.repeat(127) + '…' }]);
  const setKey = handlers.get('orbit:system:setGlobalShortcut')!;
  const isActive = handlers.get('orbit:system:isGlobalShortcutActive')!;
  expect([...shortcuts.keys()]).toEqual(['Ctrl+Tab', 'F9']);
  expect(setKey({}, 'openDoc', 'F6')).toContain('主窗口');
  expect(setKey(mainFrame, 'openDoc', 'F6')).toBeUndefined();
  expect(setKey(mainFrame, 'openSchedule', 'F9')).toContain('团队文档');
  expect(setKey(mainFrame, 'openDoc', 'F6', 'alternate')).toContain('团队文档');
  expect(setKey(mainFrame, 'openDoc', 'F12', 'alternate')).toContain('占用');
  expect(config.globalShortcuts.alternate.openDoc).toBe('F9');
  expect(isActive(mainFrame, 'openDoc', 'alternate')).toBe(true);
  expect(isActive(mainFrame, 'openSchedule')).toBe(false);
  shortcuts.get('Ctrl+Tab')!();
  shortcuts.get('F6')!();
  shortcuts.get('F9')!();
  expect(shortcutsSent).toEqual(['toggleMainWindow', 'openDoc', 'openDoc']);
  expect(setKey(mainFrame, 'openDoc', '')).toBeUndefined();
  expect(isActive(mainFrame, 'openDoc')).toBe(false);
  expect([...shortcuts.keys()]).toEqual(['Ctrl+Tab', 'F9']);
  // 当前未登录；显式卸载仍使提醒失效，缓存清理和卸载其他应用不会。
  const uninstall = handlers.get('orbit:hub:uninstall')!;
  const clearCache = handlers.get('orbit:hub:clearCache')!;
  await uninstall({}, 'demo-game');
  await uninstall({}, 'orbit-floating-ball');
  expect(await clearCache({})).toEqual({ freedBytes: 1 });
  expect(miniAppLifecycle).toEqual([
    '关窗 demo-game', '卸载 demo-game',
    '关窗 orbit-floating-ball', '提醒换代 orbit-floating-ball', '卸载 orbit-floating-ball',
    '关闭全部', '清缓存',
  ]);
  calls.length = 0;
  emitAuth({ authenticated: true, profile: { subject: '甲' } });
  emitAuth({ authenticated: true, profile: { subject: '甲' } });
  emitAuth({ authenticated: true, profile: { subject: '乙' } });
  emitAuth({ authenticated: false });
  expect(calls).toEqual(Array(3).fill('关闭悬浮窗'));
  const hint = { channel: 'lec-doc', policySeq: 8 };
  calls.length = 0;
  ipcMain.emit(updated, {}, hint);
  ipcMain.emit(restored, {});
  ipcMain.emit(updated, mainFrame, { ...hint, environment: 'staging' });
  ipcMain.emit(updated, mainFrame, { ...hint, policySeq: 0 });
  expect(calls).toEqual([]);
  ipcMain.emit(updated, mainFrame, hint);
  ipcMain.emit(restored, mainFrame);
  powerMonitor.emit('suspend');
  powerMonitor.emit('resume');
  expect(calls).toEqual(['更新 lec-doc 8', '联网', '睡眠', '唤醒']);
  calls.length = 0;
  app.emit('before-quit');
  app.emit('before-quit');
  ipcMain.emit(updated, mainFrame, hint);
  ipcMain.emit(restored, mainFrame);
  expect(atDispose).toEqual([0, 0, 0, 0]);
  expect(shortcuts.size).toBe(0);
  expect(calls).toEqual(['销毁注册表', '停止宿主', '关闭数据库']);
});
