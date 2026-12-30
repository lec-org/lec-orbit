import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { describe, it, mock } from 'bun:test';
import {
  assertSameValue,
  normalizeValue,
  type StepOutcome,
} from '../../server/specs/differential/harness';

/**
 * 差分测试（Differential Testing）：MiniAppContainerManager 旧实现 vs 当前实现。
 *
 * 使用 mock Electron + 假 packageManager/localDb，执行实例启动/切换/关闭、
 * SDK IPC 调用与悬浮窗等固定操作序列，对比每步结果、调用轨迹与运行时快照。
 */
type World = {
  trace: unknown[];
  views: FakeView[];
  windows: FakeWindow[];
  nextId: number;
  screens: EventEmitter;
  cursor: { x: number; y: number };
  nativeDark: boolean;
  ipcHandlers: Map<string, (event: any, ...args: any[]) => unknown>;
  sessions: Map<string, any>;
  localDbKv: Map<string, string>;
  localDbPrefs: Map<string, Record<string, unknown>>;
  installed: Record<string, any>;
  localManifests: Record<string, any>;
  snapshots: unknown[];
  fetchCalls: Array<{ url: string; method: string; auth: string | null; body?: string }>;
  userDataDir: string;
};

let world: World;

function serialize(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[depth]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'function') return '[fn]';
  if (typeof value !== 'object') return value;
  if (value instanceof FakeWindow) return `[win:${value.id}]`;
  if (value instanceof FakeContents) return `[wc:${value.id}]`;
  if (value instanceof FakeView) return `[view:${value.webContents.id}]`;
  if (Array.isArray(value)) return value.map((item) => serialize(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    out[key] = serialize((value as Record<string, unknown>)[key], depth + 1);
  }
  return out;
}

class FakeContents extends EventEmitter {
  id = ++world.nextId;
  destroyed = false;
  crashed = false;
  _url = 'about:blank';
  sent: Array<{ channel: string; args: unknown[] }> = [];
  mainFrame = { url: 'about:blank' };
  windowOpenHandler?: (details: { url: string }) => { action: string };
  record(method: string, ...args: unknown[]) {
    world.trace.push(['wc', this.id, method, serialize(args)]);
  }
  isDestroyed() { return this.destroyed; }
  isCrashed() { return this.crashed; }
  send(channel: string, ...args: unknown[]) {
    this.sent.push({ channel, args });
    this.record('send', channel, ...args);
  }
  loadURL(url: string) {
    this.record('loadURL', url);
    this._url = url;
    this.mainFrame.url = url;
    return Promise.resolve();
  }
  getURL() { return this._url; }
  getTitle() { return ''; }
  setWindowOpenHandler(fn: (details: { url: string }) => { action: string }) {
    this.record('setWindowOpenHandler');
    this.windowOpenHandler = fn;
  }
  executeJavaScript(script: string) {
    this.record('executeJavaScript', script);
    return Promise.resolve(null);
  }
  reloadIgnoringCache() { this.record('reloadIgnoringCache'); }
  stop() { this.record('stop'); }
  openDevTools(opts?: unknown) { this.record('openDevTools', opts); }
  close() {
    this.destroyed = true;
    this.emit('destroyed');
  }
}

class FakeView {
  webContents = new FakeContents();
  visible = true;
  bounds = { x: 0, y: 0, width: 0, height: 0 };
  constructor(readonly options: unknown) {
    world.views.push(this);
    world.trace.push(['view.new', this.webContents.id, serialize(options)]);
  }
  record(method: string, ...args: unknown[]) {
    world.trace.push(['view', this.webContents.id, method, serialize(args)]);
  }
  setVisible(value: boolean) { this.visible = value; this.record('setVisible', value); }
  setBounds(bounds: { x: number; y: number; width: number; height: number }) {
    this.bounds = bounds;
    this.record('setBounds', bounds);
  }
  setBorderRadius(radius: number) { this.record('setBorderRadius', radius); }
  setBackgroundColor(color: string) { this.record('setBackgroundColor', color); }
}

class FakeWindow extends EventEmitter {
  id = ++world.nextId;
  options: unknown;
  bounds: { x: number; y: number; width: number; height: number };
  destroyed = false;
  visible = false;
  minimized = false;
  fullScreen = false;
  focused = false;
  webContents = new FakeContents();
  contentView = {
    children: [] as unknown[],
    addChildView: (view: unknown) => {
      this.contentView.children.push(view);
      world.trace.push(['win.addChildView', this.id, serialize(view)]);
    },
    removeChildView: (view: unknown) => {
      const index = this.contentView.children.indexOf(view);
      if (index >= 0) this.contentView.children.splice(index, 1);
      world.trace.push(['win.removeChildView', this.id, serialize(view)]);
    },
  };
  constructor(options: Record<string, unknown>) {
    super();
    this.options = serialize(options);
    this.bounds = {
      x: Number(options.x ?? 0),
      y: Number(options.y ?? 0),
      width: Number(options.width ?? 800),
      height: Number(options.height ?? 600),
    };
    world.windows.push(this);
    world.trace.push(['win.new', this.id, this.options]);
  }
  record(method: string, ...args: unknown[]) {
    world.trace.push(['win', this.id, method, serialize(args)]);
  }
  isDestroyed() { return this.destroyed; }
  destroy() {
    if (this.destroyed) return;
    this.record('destroy');
    this.destroyed = true;
    this.visible = false;
    this.emit('closed');
  }
  close() { this.record('close'); this.destroy(); }
  isMinimized() { return this.minimized; }
  isVisible() { return this.visible; }
  isFocused() { return this.focused; }
  isFullScreen() { return this.fullScreen; }
  show() { this.record('show'); this.visible = true; this.emit('show'); }
  showInactive() { this.record('showInactive'); this.visible = true; this.emit('show'); }
  hide() { this.record('hide'); this.visible = false; this.emit('hide'); }
  focus() { this.record('focus'); this.focused = true; this.emit('focus'); }
  restore() { this.record('restore'); this.minimized = false; }
  loadURL(url: string) { this.record('loadURL', url); return Promise.resolve(); }
  loadFile(file: string, opts?: unknown) { this.record('loadFile', file, opts); return Promise.resolve(); }
  getBounds() { return { ...this.bounds }; }
  setBounds(bounds: Partial<{ x: number; y: number; width: number; height: number }>) {
    this.bounds = { ...this.bounds, ...bounds };
    this.record('setBounds', bounds);
  }
  getContentSize(): [number, number] { return [this.bounds.width, this.bounds.height]; }
  setTitleBarOverlay(opts: unknown) { this.record('setTitleBarOverlay', opts); }
  setFullScreen(flag: boolean) { this.fullScreen = flag; this.record('setFullScreen', flag); }
  setAlwaysOnTop(flag: boolean) { this.record('setAlwaysOnTop', flag); }
  setVisibleOnAllWorkspaces(flag: boolean) { this.record('setVisibleOnAllWorkspaces', flag); }
  setSkipTaskbar(flag: boolean) { this.record('setSkipTaskbar', flag); }
  setIgnoreMouseEvents(flag: boolean, opts?: unknown) { this.record('setIgnoreMouseEvents', flag, opts); }
}

function makeSession(partition: string) {
  if (world.sessions.has(partition)) return world.sessions.get(partition);
  const ses = {
    partition,
    setPermissionRequestHandler: (handler: unknown) => {
      world.trace.push(['session.setPermissionRequestHandler', partition]);
    },
    protocol: {
      handle: (scheme: string, handler: unknown) => {
        world.trace.push(['session.protocol.handle', partition, scheme]);
      },
    },
    webRequest: {
      onHeadersReceived: (filter: unknown, listener: unknown) => {
        world.trace.push(['session.webRequest.onHeadersReceived', partition, serialize(filter)]);
      },
    },
  };
  world.sessions.set(partition, ses);
  return ses;
}

mock.module('electron', () => ({
  app: {
    getPath: (name: string) => {
      world?.trace.push(['app.getPath', name]);
      return world.userDataDir;
    },
    getVersion: () => '0.2.11-test',
    isPackaged: false,
  },
  BrowserWindow: FakeWindow,
  WebContentsView: FakeView,
  ipcMain: {
    handle: (channel: string, handler: (event: any, ...args: any[]) => unknown) => {
      world.trace.push(['ipcMain.handle', channel]);
      world.ipcHandlers.set(channel, handler);
    },
  },
  clipboard: {
    writeText: (text: string) => {
      world.trace.push(['clipboard.writeText', text]);
    },
  },
  dialog: {
    showMessageBox: async (...args: unknown[]) => {
      world.trace.push(['dialog.showMessageBox', serialize(args)]);
      return { response: 1 };
    },
  },
  Notification: class {
    static isSupported() { return true; }
    constructor(options: unknown) { world.trace.push(['new Notification', serialize(options)]); }
    show() { world.trace.push(['notification.show']); }
  },
  nativeTheme: new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'shouldUseDarkColors') return world.nativeDark;
        return undefined;
      },
    },
  ),
  protocol: {
    registerSchemesAsPrivileged: (schemes: unknown) => {
      world.trace.push(['protocol.registerSchemesAsPrivileged', serialize(schemes)]);
    },
  },
  session: {
    fromPartition: (partition: string) => {
      world.trace.push(['session.fromPartition', partition]);
      return makeSession(partition);
    },
  },
  shell: {
    openExternal: async (url: string) => {
      world.trace.push(['shell.openExternal', url]);
    },
  },
  screen: {
    getDisplayNearestPoint: () => world.displays[0],
    getPrimaryDisplay: () => world.displays[0],
    getAllDisplays: () => world.displays,
    getDisplayMatching: () => world.displays[0],
    getCursorScreenPoint: () => ({ ...world.cursor }),
    on: (event: string, listener: (...args: unknown[]) => void) => {
      world.trace.push(['screen.on', event]);
      world.screens.on(event, listener);
    },
    off: (event: string, listener: (...args: unknown[]) => void) => {
      world.trace.push(['screen.off', event]);
      world.screens.off(event, listener);
    },
  },
}));

const { MiniAppContainerManager: CurrentManager, registerMiniAppProtocolScheme: currentRegisterScheme } =
  await import('../../electron/miniapp/containerManager');
const { MiniAppContainerManager: LegacyManager, registerMiniAppProtocolScheme: legacyRegisterScheme } =
  await import('./legacy/containerManager.legacy');

const DEV_MANIFEST_SCOPES = ['user.profile', 'storage.cloud', 'clipboard', 'cloud.functions', 'realtime.room'];

function baseManifest(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    id,
    name,
    version: '1.0.0',
    type: 'miniapp',
    engine: 'web',
    entry: 'index.html',
    runtime: { crossOriginIsolated: false },
    permissions: { scopes: ['user.profile', 'storage.cloud', 'clipboard'], networkDomains: [] },
    window: { defaultMode: 'sidepanel', supportedModes: ['sidepanel', 'workspace', 'standalone'] },
    ...overrides,
  };
}

function resetWorld(userDataDir: string): World {
  return {
    trace: [],
    views: [],
    windows: [],
    nextId: 0,
    screens: new EventEmitter(),
    cursor: { x: 100, y: 120 },
    nativeDark: false,
    ipcHandlers: new Map(),
    sessions: new Map(),
    localDbKv: new Map(),
    localDbPrefs: new Map([
      [
        'scope-A::orbit-floating-ball',
        {
          appId: 'orbit-floating-ball',
          grantedScopes: ['window.overlay', 'reminders.schedule'],
        },
      ],
    ]),
    installed: {},
    localManifests: {},
    snapshots: [],
    fetchCalls: [],
    userDataDir,
    displays: [
      {
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
        scaleFactor: 1,
      },
    ],
  } as World;
}

type Ctx = { manager: any; world: World; mainWin: FakeWindow; module: any };

function makeFetch(): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = String(init?.method ?? 'GET');
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? init.body : undefined;
    world.fetchCalls.push({ url, method, auth: headers.get('authorization'), body });
    world.trace.push(['fetch', method, url, headers.get('authorization'), body]);
    if (url.includes('/overlay-release')) {
      return Response.json({ sha256: 'a'.repeat(64) });
    }
    if (url.includes('/api/v1/apps/')) {
      return Response.json({ ok: true });
    }
    return Response.json({ ok: true });
  }) as typeof fetch;
}

function makeDeps(ctx: Ctx) {
  return {
    packageManager: {
      findBuiltin: (appId: string) => {
        world.trace.push(['packageManager.findBuiltin', appId]);
        return undefined;
      },
      getInstalled: (appId: string) => {
        world.trace.push(['packageManager.getInstalled', appId]);
        return world.installed[appId] ?? null;
      },
      ensureRemoteInstalled: async (request: unknown) => {
        world.trace.push(['packageManager.ensureRemoteInstalled', serialize(request)]);
        return null;
      },
      cancelInstall: (appId: string) => {
        world.trace.push(['packageManager.cancelInstall', appId]);
        return true;
      },
      mountInstalledDir: (appId: string, dir: string) => {
        world.trace.push(['packageManager.mountInstalledDir', appId, dir]);
      },
      releaseInstalledDir: async (appId: string) => {
        world.trace.push(['packageManager.releaseInstalledDir', appId]);
      },
      readLocalDirManifest: (dirPath: string) => {
        world.trace.push(['packageManager.readLocalDirManifest', dirPath]);
        return world.localManifests[dirPath] ?? baseManifest('local-app', '本地应用');
      },
    },
    localDb: {
      getAppPref: (scope: string, appId: string) => {
        world.trace.push(['localDb.getAppPref', scope, appId]);
        return world.localDbPrefs.get(`${scope}::${appId}`) ?? { appId };
      },
      setAppPref: (scope: string, appId: string, patch: Record<string, unknown>) => {
        world.trace.push(['localDb.setAppPref', scope, appId, serialize(patch)]);
        const key = `${scope}::${appId}`;
        world.localDbPrefs.set(key, { ...(world.localDbPrefs.get(key) ?? { appId }), ...patch });
      },
      getMiniAppKv: (scope: string, appId: string, key: string) => {
        world.trace.push(['localDb.getMiniAppKv', scope, appId, key]);
        return world.localDbKv.get(`${scope}::${appId}::${key}`) ?? null;
      },
      setMiniAppKv: (scope: string, appId: string, key: string, value: string) => {
        world.trace.push(['localDb.setMiniAppKv', scope, appId, key, value]);
        world.localDbKv.set(`${scope}::${appId}::${key}`, value);
      },
      deleteMiniAppKv: (scope: string, appId: string, key: string) => {
        world.trace.push(['localDb.deleteMiniAppKv', scope, appId, key]);
        world.localDbKv.delete(`${scope}::${appId}::${key}`);
      },
      listMiniAppKvKeys: (scope: string, appId: string) => {
        world.trace.push(['localDb.listMiniAppKvKeys', scope, appId]);
        const prefix = `${scope}::${appId}::`;
        return [...world.localDbKv.keys()]
          .filter((key) => key.startsWith(prefix))
          .map((key) => key.slice(prefix.length));
      },
    },
    getScopeKey: () => 'scope-A',
    getFloatingState: () => ({
      checkedIn: false,
      elapsedSeconds: 0,
      todaySeconds: 0,
      weekTargetSeconds: 3600,
      networkAllowed: true,
      authenticated: true,
      statusLabel: '未打卡',
    }),
    submitPunch: async () => ({ ok: true, message: 'ok' }),
    getAuthState: () => ({
      authenticated: true,
      profile: { subject: 'user-A', username: 'alice', name: 'Alice', avatar: 'x' },
      isAdmin: false,
      permissions: [],
    }),
    getOrbitApiToken: async () => 'token-A',
    getMainWindow: () => ctx.mainWin,
    showMainWindow: () => {
      world.trace.push(['deps.showMainWindow']);
    },
    mainPreloadPath: '/tmp/main-preload.js',
    miniAppPreloadPath: '/tmp/miniapp-preload.js',
    notifyPetWalletChanged: () => {
      world.trace.push(['deps.notifyPetWalletChanged']);
    },
    rendererEntry: { htmlPath: '/tmp/index.html' },
    onToastRequested: (payload: unknown) => {
      world.trace.push(['deps.onToastRequested', serialize(payload)]);
    },
  };
}

function sdkEvent(wc: FakeContents) {
  return { sender: wc, senderFrame: wc.mainFrame };
}

function buildSteps(): Array<(ctx: Ctx) => unknown> {
  return [
    ({ module }) => {
      module.registerMiniAppProtocolScheme();
      return true;
    },
    ({ manager }) => ({
      snapshot: manager.getRuntimeSnapshot(),
      listener: typeof manager.onRuntimeChanged(() => undefined) === 'function',
    }),
    ({ manager, world }) => {
      const off = manager.onRuntimeChanged((snapshot: unknown) => {
        world.snapshots.push(normalizeValue(snapshot));
      });
      world.trace.push(['runtimeListener.registered', typeof off]);
      return world.snapshots.length;
    },
    ({ manager }) => {
      manager.syncTheme('dark');
      manager.syncTheme('light');
      manager.syncTheme('system');
      return manager.getRuntimeSnapshot();
    },
    ({ manager }) => {
      manager.setOverlayVisible(true);
      manager.setOverlayVisible(false);
      manager.setSidepanelBounds({ x: 10, y: 20, width: 400, height: 600 }, 360);
      manager.setWorkspaceBounds({ x: 0, y: 0, width: 800, height: 600 });
      return manager.getRuntimeSnapshot();
    },
    async ({ manager }) => {
      const state = await manager.launchDevUrl({
        appId: 'dev-app',
        name: '开发应用',
        url: 'http://localhost:5173',
        mode: 'sidepanel',
        type: 'miniapp',
      });
      return { state, snapshot: manager.getRuntimeSnapshot(), views: world.views.length };
    },
    ({ manager }) => {
      const wc = world.views[world.views.length - 1].webContents;
      wc.emit('did-start-loading');
      wc.emit('did-stop-loading');
      manager.dispatchRealtimeEvent({
        appId: 'dev-app',
        roomId: 'room-1',
        event: 'room.message',
        payload: { text: 'hi' },
        ts: 123,
      });
      return manager.getRuntimeSnapshot();
    },
    async ({ manager }) => {
      manager.registerSdkIpcHandlers();
      manager.registerSdkIpcHandlers();
      const channels = [...world.ipcHandlers.keys()].sort();
      const wc = world.views[0].webContents;
      const event = sdkEvent(wc) as never;
      const results: Record<string, unknown> = {};
      const invoke = async (channel: string, ...args: unknown[]) => {
        const handler = world.ipcHandlers.get(channel);
        if (!handler) return { missing: true };
        try {
          return await handler(event, ...args);
        } catch (error) {
          return { error: (error as Error).message };
        }
      };
      results.envInfo = await invoke('orbit:sdk:env:getInfo');
      results.envTheme = await invoke('orbit:sdk:env:getTheme');
      results.userCurrent = await invoke('orbit:sdk:user:getCurrent');
      results.storageSet = await invoke('orbit:sdk:storage:set', { key: 'k1', value: { n: 1 } });
      results.storageGet = await invoke('orbit:sdk:storage:get', 'k1');
      results.storageKeys = await invoke('orbit:sdk:storage:keys');
      results.storageRemove = await invoke('orbit:sdk:storage:remove', 'k1');
      results.storageGetMissing = await invoke('orbit:sdk:storage:get', 'k1');
      results.toast = await invoke('orbit:sdk:ui:toast', { message: 'hello', tone: 'success' });
      results.requestMode = await invoke('orbit:sdk:ui:requestMode', 'workspace');
      results.clipboard = await invoke('orbit:sdk:clipboard:writeText', 'copied');
      results.launchRoom = await invoke('orbit:sdk:multiplayer:getLaunchRoom');
      results.floatingState = await invoke('orbit:sdk:floating:state');
      results.unauthorized = await invoke('orbit:sdk:overlay:close');
      return { channels, results };
    },
    ({ manager }) => {
      const wc = world.views[0].webContents;
      const opened: unknown[] = [];
      // 验证 setWindowOpenHandler / will-navigate 回调
      wc.windowOpenHandler?.({ url: 'https://example.test/outside' });
      const event = { preventDefault: () => opened.push('prevented') };
      wc.emit('will-navigate', event, 'https://example.test/outside');
      wc.emit('will-navigate', event, 'http://localhost:5173/page');
      return { opened, snapshot: manager.getRuntimeSnapshot() };
    },
    async ({ manager }) => {
      const workspace = manager.switchMode('dev-app', 'workspace');
      const standalone = manager.switchMode('dev-app', 'standalone');
      const windows = world.windows.length;
      const standaloneWin = world.windows[world.windows.length - 1];
      standaloneWin.emit('ready-to-show');
      manager.toggleFullscreen('dev-app');
      manager.toggleFullscreen('dev-app');
      const sidepanel = manager.switchMode('dev-app', 'sidepanel');
      // switchMode 会通过 setImmediate 延后销毁旧独立窗，固定冲刷该 tick 避免依赖运行目录的调度差异。
      await new Promise<void>((resolve) => setImmediate(resolve));
      return { workspace, standalone, sidepanel, windows };
    },
    ({ manager }) => {
      manager.setSidepanelBounds({ x: 20, y: 30, width: 420, height: 620 }, 420);
      manager.setWorkspaceBounds({ x: 5, y: 6, width: 900, height: 700 });
      manager.setOverlayVisible(true);
      manager.setOverlayVisible(false);
      manager.syncTheme('dark');
      manager.reload('dev-app');
      manager.openDevTools('dev-app');
      return manager.getRuntimeSnapshot();
    },
    async ({ manager }) => {
      world.localManifests['/tmp/local-app'] = baseManifest('local-app', '本地应用', {
        window: { defaultMode: 'workspace', supportedModes: ['sidepanel', 'workspace', 'standalone'] },
      });
      const state = await manager.launchLocalDir({
        dirPath: '/tmp/local-app',
        mode: 'workspace',
      });
      return { state, snapshot: manager.getRuntimeSnapshot() };
    },
    async ({ manager }) => {
      world.installed['installed-app'] = {
        appId: 'installed-app',
        version: '1.0.0',
        sha256: 'b'.repeat(64),
        sizeBytes: 100,
        installDir: '/tmp/installed-app',
        manifest: baseManifest('installed-app', '已安装应用'),
        installedAt: 1000,
        lastOpenedAt: 2000,
      };
      const state = await manager.launch({ appId: 'installed-app', mode: 'sidepanel' });
      return { state, snapshot: manager.getRuntimeSnapshot() };
    },
    async ({ manager }) => {
      world.installed['orbit-floating-ball'] = {
        appId: 'orbit-floating-ball',
        version: '1.0.0',
        sha256: 'a'.repeat(64),
        sizeBytes: 100,
        installDir: '/tmp/example-ball',
        manifest: baseManifest('orbit-floating-ball', '悬浮球', {
          window: { defaultMode: 'overlay', supportedModes: ['overlay'], width: 240, height: 240 },
          permissions: { scopes: ['window.overlay', 'reminders.schedule'], networkDomains: [] },
        }),
        installedAt: 1000,
        lastOpenedAt: 2000,
      };
      const state = await manager.launch({ appId: 'orbit-floating-ball' });
      return {
        state,
        snapshot: manager.getRuntimeSnapshot(),
        windows: world.windows.length,
        views: world.views.length,
      };
    },
    ({ manager }) => {
      const wc = world.views[0].webContents;
      const event = sdkEvent(wc) as never;
      const handler = world.ipcHandlers.get('orbit:sdk:ui:requestMode');
      const result = handler ? handler(event, 'standalone') : 'missing';
      return { requestMode: result, snapshot: manager.getRuntimeSnapshot() };
    },
    ({ manager }) => {
      // 校验已安装应用关闭结算、悬浮应用关闭与存在实例
      manager.destroyMainWindowHostedApps();
      manager.close('installed-app');
      manager.closeOverlays();
      const after = manager.getRuntimeSnapshot();
      manager.destroyAll();
      return { after, final: manager.getRuntimeSnapshot(), snapshots: world.snapshots.length };
    },
    ({ manager }) => {
      manager.destroyAll();
      return manager.getRuntimeSnapshot();
    },
  ];
}

async function captureStepAsync(fn: () => unknown): Promise<StepOutcome> {
  try {
    return { status: 'ok', value: await fn() };
  } catch (error) {
    const err = error as { name?: string; message?: string };
    return { status: 'error', error: { name: err?.name ?? 'Error', message: err?.message ?? String(error) } };
  }
}

async function runScenario(Engine: any, registerScheme: () => void, seed: number) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-container-diff-'));
  const realNow = Date.now;
  const realRandom = Math.random;
  const realFetch = globalThis.fetch;
  const realPlatform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  let clock = 1_800_000_000_000;
  let rng = (seed >>> 0) || 0x9e3779b9;
  Date.now = () => {
    clock += 1;
    return clock;
  };
  Math.random = () => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    return rng / 4294967296;
  };
  globalThis.fetch = makeFetch();
  world = resetWorld(userDataDir);
  try {
    const mainWin = new FakeWindow({ width: 1200, height: 800 });
    const ctx: Ctx = {
      manager: null,
      world,
      mainWin,
      module: { registerMiniAppProtocolScheme: registerScheme },
    };
    const deps = makeDeps(ctx);
    ctx.manager = new Engine(deps);
    const outcomes: StepOutcome[] = [];
    for (const step of buildSteps()) {
      outcomes.push(await captureStepAsync(() => step(ctx)));
    }
    return {
      outcomes,
      trace: normalizeValue(world.trace),
      snapshots: normalizeValue(world.snapshots),
      fetchCalls: normalizeValue(world.fetchCalls),
      kv: normalizeValue([...world.localDbKv.entries()]),
      prefs: normalizeValue([...world.localDbPrefs.entries()]),
    };
  } finally {
    Date.now = realNow;
    Math.random = realRandom;
    globalThis.fetch = realFetch;
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

/** Step 1 去官方化后错误文案统一为通用扩展调用，仅归一化这一有意变更。 */
function normalizeIntentionalErrorCopy(value: unknown): unknown {
  if (typeof value === 'string') {
    return value === '未授权的官方应用调用' ? '未授权的扩展调用' : value;
  }
  if (Array.isArray(value)) return value.map(normalizeIntentionalErrorCopy);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = normalizeIntentionalErrorCopy(item);
    return out;
  }
  return value;
}

describe('差分：MiniAppContainerManager 固定特征场景', () => {
  it('启动/模式切换/主题与布局/SDK IPC/导航隔离/悬浮窗/关闭清理结果与轨迹一致', async () => {
    const legacyRun = await runScenario(LegacyManager, legacyRegisterScheme, 20261220);
    const currentRun = await runScenario(CurrentManager, currentRegisterScheme, 20261220);
    assertSameValue(
      normalizeIntentionalErrorCopy(legacyRun.outcomes),
      normalizeIntentionalErrorCopy(currentRun.outcomes),
      'ContainerManager 每步结果',
    );
    assertSameValue(legacyRun.fetchCalls, currentRun.fetchCalls, 'ContainerManager 网络请求序列');
    assertSameValue(legacyRun.trace, currentRun.trace, 'ContainerManager 依赖调用轨迹');
    assertSameValue(legacyRun.snapshots, currentRun.snapshots, 'ContainerManager 运行时快照事件');
    assertSameValue(legacyRun.kv, currentRun.kv, 'ContainerManager KV 数据');
    assertSameValue(legacyRun.prefs, currentRun.prefs, 'ContainerManager 偏好数据');
  });
});
