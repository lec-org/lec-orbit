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
  const broadcasts: unknown[] = [];
  const messages: unknown[] = [];
  let walletChanges = 0;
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
    app, ipcMain, powerMonitor, screen: {}, nativeTheme: new EventEmitter(), globalShortcut: {}, session: {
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
        expect(args.at(-2)).toBe(manager);
        expect(args.at(-1)).toBe(health);
        calls.push('接入窗口');
      }
      acceptsMainFrame(event: unknown) { return event === mainFrame; }
      acceptsDocBridge(event: unknown) { return event === docFrame; }
      updateDocPageContext(payload: unknown) { contexts.push(payload); }
      onDocStateChanged() {}
      syncTheme() {}
      createMainWindow() {}
      getMainWindow() { return null; }
      onAuthSessionUpdated() {}
      markQuitting() {}
      blog = { destroy() {} };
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
    ConfigStore: class { get() { return { globalShortcuts: {} }; } },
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
      broadcastFloatingState(state: unknown) { broadcasts.push(state); }
      deliverBotMessage(message: unknown) { messages.push(message); }
      notifyPetWalletChanged() { walletChanges++; }
      reminders = {
        start() {}, stop() {}, refresh() { miniAppLifecycle.push('刷新提醒'); },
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
      getInstalled(id: string) {
        if (id !== 'orbit-floating-ball') return null;
        return {
          appId: id,
          manifest: {
            id,
            version: '1.0.0',
            type: 'miniapp',
            engine: 'web',
            window: { defaultMode: 'overlay', supportedModes: ['overlay'] },
            permissions: { scopes: ['window.overlay', 'reminders.schedule'] },
          },
        };
      }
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
    TrayManager: class { init() {} updatePunchSummary() {} dispose() {} },
  }));
  mock.module('../electron/updater/releaseUpdater', () => ({
    OrbitUpdater: class { onStateChanged() {} startAutoCheck() {} stopAutoCheck() {} },
  }));

  await import('../electron/main');
  await startup;
  expect([...handlers.keys()].filter(key => key.startsWith('orbit:floating:'))).toEqual([]);
  expect([...handlers.keys()].filter(key => key.startsWith('orbit:pet:')).sort()).toEqual([
    'orbit:pet:notifyWalletChanged', 'orbit:pet:pushMessage',
  ]);
  const push = handlers.get('orbit:pet:pushMessage')!;
  const wallet = handlers.get('orbit:pet:notifyWalletChanged')!;
  expect(() => push(docFrame, { title: '消息' })).toThrow();
  expect(() => wallet(docFrame)).toThrow();
  expect(() => push(mainFrame, {})).toThrow();
  push(mainFrame, { title: '静默', silent: true });
  push(mainFrame, { title: '消息' });
  wallet(mainFrame);
  expect(messages).toEqual([expect.objectContaining({ title: '消息' })]);
  expect(walletChanges).toBe(1);
  expect(calls).toEqual(['注册 lec-doc', '启动宿主', '接入窗口', '启动']);
  expect(listeners()).toEqual([1, 1, 1, 1]);
  const context = { pageSlug: 'AbC123xYz9', pageTitle: '中'.repeat(254) + '🌏文档', spaceName: '组'.repeat(140) };
  ipcMain.emit('orbit:doc-bridge:pageContext', mainFrame, context);
  ipcMain.emit('orbit:doc-bridge:pageContext', docFrame, { ...context, pageSlug: 'x'.repeat(257) });
  ipcMain.emit('orbit:doc-bridge:pageContext', docFrame, context);
  expect(contexts).toEqual([{ pageSlug: context.pageSlug, pageTitle: '中'.repeat(254) + '…', spaceName: '组'.repeat(127) + '…' }]);
  // 当前未登录；显式卸载仍使提醒失效，缓存清理和卸载其他应用不会。
  const uninstall = handlers.get('orbit:hub:uninstall')!;
  const clearCache = handlers.get('orbit:hub:clearCache')!;
  await uninstall({}, 'demo-game');
  await uninstall({}, 'orbit-floating-ball');
  expect(await clearCache({})).toEqual({ freedBytes: 1 });
  expect(miniAppLifecycle).toEqual([
    '关窗 demo-game', '卸载 demo-game',
    '关窗 orbit-floating-ball', '提醒换代 orbit-floating-ball', '卸载 orbit-floating-ball',
    '关闭全部', '清缓存', '刷新提醒',
  ]);
  calls.length = 0;
  emitAuth({ authenticated: true, profile: { subject: '甲' } });
  emitAuth({ authenticated: true, profile: { subject: '甲' } });
  emitAuth({ authenticated: true, profile: { subject: '乙' } });
  expect(broadcasts).toHaveLength(2);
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
  expect(calls).toEqual(['销毁注册表', '停止宿主', '关闭数据库']);
});
