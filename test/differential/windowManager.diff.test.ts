import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { describe, it, mock } from 'bun:test';
import {
  assertSameValue,
  captureStep,
  normalizeValue,
  type StepOutcome,
} from '../../server/specs/differential/harness';

/**
 * 差分测试（Differential Testing）：WindowManager 旧实现 vs 当前实现。
 *
 * 通过 mock electron 与依赖，按同一组操作序列驱动旧/新实现，
 * 对比每步返回值以及 fake Electron / 依赖调用轨迹与最终状态。
 */
type World = {
  trace: unknown[];
  windows: FakeWindow[];
  views: FakeView[];
  nextId: number;
  cursor: { x: number; y: number };
  displays: Array<{ bounds: unknown; workArea: unknown; scaleFactor: number }>;
  screenEmitter: EventEmitter;
  nativeTheme: EventEmitter & { shouldUseDarkColors: boolean; themeSource: string };
  docStates: unknown[];
  config: Record<string, unknown>;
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
  _title = '';
  mainFrame = { url: 'about:blank' };
  navigationHistory = {
    canGoBack: () => false,
    canGoForward: () => false,
    goBack: () => {
      world.trace.push(['wc.goBack', this.id]);
    },
    goForward: () => {
      world.trace.push(['wc.goForward', this.id]);
    },
  };
  windowOpenHandler?: (details: { url: string }) => { action: string };
  constructor(private readonly options?: { destroyOnClose?: boolean }) {
    super();
  }
  record(method: string, ...args: unknown[]) {
    world.trace.push(['wc', this.id, method, serialize(args)]);
  }
  isDestroyed() { return this.destroyed; }
  isCrashed() { return this.crashed; }
  send(channel: string, ...args: unknown[]) { this.record('send', channel, ...args); }
  loadURL(url: string) {
    this.record('loadURL', url);
    this._url = url;
    this.mainFrame.url = url;
    return Promise.resolve();
  }
  loadFile(file: string, opts?: unknown) {
    this.record('loadFile', file, opts);
    return Promise.resolve();
  }
  getURL() { return this._url; }
  getTitle() { return this._title; }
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
  setIgnoreMenuShortcuts(value: boolean) { this.record('setIgnoreMenuShortcuts', value); }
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
  setBorderRadius?(radius: number): void;
}

class FakeWindow extends EventEmitter {
  id = ++world.nextId;
  options: unknown;
  bounds: { x: number; y: number; width: number; height: number };
  normalBounds: { x: number; y: number; width: number; height: number };
  destroyed = false;
  visible = false;
  minimized = false;
  maximized = false;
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
    this.normalBounds = { ...this.bounds };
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
  isMaximized() { return this.maximized; }
  show() { this.record('show'); this.visible = true; this.emit('show'); }
  showInactive() { this.record('showInactive'); this.visible = true; this.emit('show'); }
  hide() { this.record('hide'); this.visible = false; this.emit('hide'); }
  focus() { this.record('focus'); this.focused = true; this.emit('focus'); }
  blur() { this.record('blur'); this.focused = false; this.emit('blur'); }
  maximize() { this.record('maximize'); this.maximized = true; }
  minimize() { this.record('minimize'); this.minimized = true; }
  restore() { this.record('restore'); this.minimized = false; this.maximized = false; }
  loadURL(url: string) { this.record('loadURL', url); return Promise.resolve(); }
  loadFile(file: string, opts?: unknown) { this.record('loadFile', file, opts); return Promise.resolve(); }
  getBounds() { return { ...this.bounds }; }
  getNormalBounds() { return { ...this.normalBounds }; }
  setBounds(bounds: Partial<{ x: number; y: number; width: number; height: number }>) {
    this.bounds = { ...this.bounds, ...bounds };
    this.record('setBounds', bounds);
  }
  setAlwaysOnTop(flag: boolean, ...rest: unknown[]) { this.record('setAlwaysOnTop', flag, ...rest); }
  setBackgroundColor(color: string) { this.record('setBackgroundColor', color); }
  setFocusable(flag: boolean) { this.record('setFocusable', flag); }
  setIgnoreMouseEvents(ignore: boolean, opts?: unknown) { this.record('setIgnoreMouseEvents', ignore, opts); }
  setSkipTaskbar(flag: boolean) { this.record('setSkipTaskbar', flag); }
  setTitleBarOverlay(opts: unknown) { this.record('setTitleBarOverlay', opts); }
  setVisibleOnAllWorkspaces(flag: boolean, opts?: unknown) { this.record('setVisibleOnAllWorkspaces', flag, opts); }
  setMinimumSize(width: number, height: number) { this.record('setMinimumSize', width, height); }
  setMenuBarVisibility(value: boolean) { this.record('setMenuBarVisibility', value); }
  setResizable(value: boolean) { this.record('setResizable', value); }
  setHasShadow(value: boolean) { this.record('setHasShadow', value); }
  setFullScreenable(value: boolean) { this.record('setFullScreenable', value); }
  setFullScreen(value: boolean) { this.record('setFullScreen', value); }
  setOpacity(value: number) { this.record('setOpacity', value); }
  setWindowButtonVisibility(value: boolean) { this.record('setWindowButtonVisibility', value); }
}

const appMock = {
  getPath: (name: string) => {
    world?.trace.push(['app.getPath', name]);
    return world.userDataDir;
  },
  getVersion: () => '0.2.11-test',
  isPackaged: false,
  focus: (opts?: unknown) => {
    world?.trace.push(['app.focus', serialize(opts)]);
  },
  on: () => undefined,
  quit: () => undefined,
};

const shellMock = {
  openExternal: async (url: string) => {
    world.trace.push(['shell.openExternal', url]);
  },
};

mock.module('electron', () => ({
  app: appMock,
  BrowserWindow: FakeWindow,
  WebContentsView: FakeView,
  nativeTheme: new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'on' || prop === 'off' || prop === 'removeListener' || prop === 'once') {
          return (...args: unknown[]) => (world.nativeTheme as any)[prop](...args);
        }
        if (prop === 'themeSource' || prop === 'shouldUseDarkColors') {
          return (world.nativeTheme as any)[prop];
        }
        return undefined;
      },
      set(_target, prop, value) {
        (world.nativeTheme as any)[prop] = value;
        if (prop === 'themeSource') world.trace.push(['nativeTheme.setThemeSource', value]);
        return true;
      },
    },
  ),
  screen: {
    getPrimaryDisplay: () => {
      world.trace.push(['screen.getPrimaryDisplay']);
      return world.displays[0];
    },
    getAllDisplays: () => {
      world.trace.push(['screen.getAllDisplays']);
      return world.displays;
    },
    getDisplayMatching: () => {
      world.trace.push(['screen.getDisplayMatching']);
      return world.displays[0];
    },
    getDisplayNearestPoint: () => {
      world.trace.push(['screen.getDisplayNearestPoint']);
      return world.displays[0];
    },
    getCursorScreenPoint: () => ({ ...world.cursor }),
    on: (event: string, listener: (...args: unknown[]) => void) => {
      world.trace.push(['screen.on', event]);
      world.screenEmitter.on(event, listener);
    },
    off: (event: string, listener: (...args: unknown[]) => void) => {
      world.trace.push(['screen.off', event]);
      world.screenEmitter.off(event, listener);
    },
    removeListener: (event: string, listener: (...args: unknown[]) => void) => {
      world.trace.push(['screen.removeListener', event]);
      world.screenEmitter.removeListener(event, listener);
    },
  },
  session: {
    fromPartition: (partition: string) => {
      world.trace.push(['session.fromPartition', partition]);
      return {
        setPermissionCheckHandler: () => undefined,
        setPermissionRequestHandler: () => undefined,
        setPreloads: () => undefined,
        on: () => undefined,
        webRequest: { onHeadersReceived: () => undefined },
      };
    },
    defaultSession: {
      setPermissionCheckHandler: () => undefined,
      setPermissionRequestHandler: () => undefined,
      on: () => undefined,
      webRequest: { onHeadersReceived: () => undefined },
    },
  },
  shell: shellMock,
  powerMonitor: Object.assign(new EventEmitter(), {
    on: () => undefined,
    removeListener: () => undefined,
  }),
  globalShortcut: { register: () => true, unregister: () => undefined, unregisterAll: () => undefined },
  Notification: class {
    static isSupported() { return false; }
    show() {}
  },
  dialog: { showMessageBox: async () => ({ response: 0 }) },
  clipboard: { writeText: () => undefined },
  protocol: { registerSchemesAsPrivileged: () => undefined, handle: () => undefined },
  Menu: { buildFromTemplate: () => ({}), setApplicationMenu: () => undefined },
  systemPreferences: { getMediaAccessStatus: () => 'granted' },
  net: { fetch: async () => new Response() },
}));

const { WindowManager: CurrentWindowManager } = await import('../../electron/windows/windowManager');
const { WindowManager: LegacyWindowManager } = await import('./legacy/windowManager.legacy');

type ScenarioContext = {
  wm: any;
  world: World;
  config: Record<string, unknown>;
  docStates: unknown[];
};

function resetWorld(userDataDir: string): World {
  const w: World = {
    trace: [],
    windows: [],
    views: [],
    nextId: 0,
    cursor: { x: 100, y: 120 },
    displays: [
      {
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
        scaleFactor: 1,
      },
    ],
    screenEmitter: new EventEmitter(),
    nativeTheme: Object.assign(new EventEmitter(), {
      shouldUseDarkColors: false,
      themeSource: 'system',
    }),
    docStates: [],
    config: {
      theme: 'light',
      docHibernateMinutes: 15,
      closeToTray: false,
      windowBounds: undefined,
      desktopPetEnabled: true,
      desktopPetDisplayMode: 'always',
      desktopPetPackId: 'orbit-default',
      desktopPetScale: 1,
      desktopPetTheme: 'auto',
      desktopPetRoamEnabled: true,
      desktopPetAnchorX: 0.85,
      floatingBallEnabled: true,
      floatingBallAutoHide: true,
      floatingBallVisual: 'companion',
      floatingBallTheme: 'auto',
      hydrationReminderEnabled: true,
      hydrationReminderMinutes: 45,
      hydrationDailyGoalMl: 2000,
      hydrationCupMl: 250,
      sedentaryReminderEnabled: true,
      sedentaryReminderMinutes: 60,
    },
    userDataDir,
  };
  return w;
}

const DOC_ORIGIN = 'http://127.0.0.1:39202';
const DOC_REMOTE = 'https://doc.lecspace.top';

function createDeps(ctx: ScenarioContext) {
  const host = {
    getLocalOrigin: () => DOC_ORIGIN,
    toLocalUrl: (url: string) => {
      world.trace.push(['docHost.toLocalUrl', url]);
      return url.startsWith(DOC_REMOTE) ? DOC_ORIGIN + url.slice(DOC_REMOTE.length) : url;
    },
    toCanonicalUrl: (url: string) => {
      world.trace.push(['docHost.toCanonicalUrl', url]);
      return url.startsWith(DOC_ORIGIN) ? DOC_REMOTE + url.slice(DOC_ORIGIN.length) : url;
    },
    getMode: () => 'remote',
    setTheme: (theme: string) => {
      world.trace.push(['docHost.setTheme', theme]);
    },
    invalidateSessionCookies: async () => {
      world.trace.push(['docHost.invalidateSessionCookies']);
    },
    start: async () => {
      world.trace.push(['docHost.start']);
    },
    mountCapsule: () => undefined,
    unmountCapsule: async () => true,
    pauseCapsule: () => undefined,
  };
  const configStore = {
    get: () => {
      world.trace.push(['config.get']);
      return { ...ctx.config };
    },
    update: (patch: Record<string, unknown>) => {
      world.trace.push(['config.update', serialize(patch)]);
      Object.assign(ctx.config, patch);
      return { ...ctx.config };
    },
  };
  const localDb = {
    recordDocVisit: (...args: unknown[]) => {
      world.trace.push(['localDb.recordDocVisit', serialize(args)]);
    },
  };
  const docAuthOptions = {
    getSharedSession: () => ({ session: 'fake-shared' }),
    canAutoBridgeDocSignIn: () => false,
  };
  return { configStore, localDb, host, docAuthOptions };
}

function buildSteps(): Array<(ctx: ScenarioContext) => unknown> {
  return [
    // ---- 基础 / 主题 / 主窗口 ----
    ({ wm }) => wm.getDocState(),
    ({ wm }) => {
      wm.syncTheme('dark');
      return { themeSource: world.nativeTheme.themeSource };
    },
    ({ wm }) => {
      wm.syncTheme('light');
      return { themeSource: world.nativeTheme.themeSource };
    },
    ({ wm }) => {
      wm.syncTheme('system');
      return { themeSource: world.nativeTheme.themeSource };
    },
    ({ wm }) => {
      wm.createMainWindow();
      return { windows: world.windows.length, hasMain: Boolean(wm.getMainWindow()) };
    },
    () => {
      const win = world.windows[0];
      win.emit('ready-to-show');
      return { visible: win.isVisible(), focused: win.isFocused() };
    },
    ({ wm }) => {
      wm.showMainWindow();
      return { visible: world.windows[0].isVisible() };
    },
    ({ wm }) => {
      wm.toggleMainWindow();
      return { visible: world.windows[0].isVisible() };
    },
    ({ wm }) => {
      wm.toggleMainWindow();
      return { visible: world.windows[0].isVisible() };
    },
    ({ wm }) => {
      wm.setShortcutRecording(true);
      const first = wm.getDocState();
      wm.setShortcutRecording(false);
      return first;
    },
    // ---- 文档状态 / 事件桥 ----
    ({ wm, docStates }) => {
      wm.onDocStateChanged((state: unknown) => {
        docStates.push(normalizeValue(state));
      });
      return docStates.length;
    },
    ({ wm }) => wm.getDocState(),
    ({ wm, docStates }) => {
      wm.updateDocPageContext({ pageSlug: 'AbC123xYz9', pageTitle: '测试文档' } as never);
      return docStates.length;
    },
    ({ wm, docStates }) => {
      wm.reportDocEditorState(true);
      wm.reportDocOverlay(true);
      wm.setOverlayVisible(true);
      wm.reportDocEditorState(false);
      wm.reportDocOverlay(false);
      wm.setOverlayVisible(false);
      return docStates.length;
    },
    ({ wm }) => {
      const win = world.windows[0];
      const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
      return {
        valid: wm.acceptsMainFrame(event as never),
        invalid: wm.acceptsMainFrame({ sender: {}, senderFrame: {} } as never),
      };
    },
    ({ wm }) => {
      const win = world.windows[0];
      const frame = win.webContents.mainFrame;
      return {
        noDoc: wm.acceptsDocBridge({ sender: {}, senderFrame: frame } as never, undefined, {}),
        boot: wm.acceptsDocBridge({ sender: win.webContents, senderFrame: frame } as never, undefined, {}),
      };
    },
    ({ wm }) => {
      wm.reportDocBoot('attempt-1', true);
      return wm.getDocState();
    },
    ({ wm }) => {
      wm.confirmDocReload('reload-1', true);
      return true;
    },
    // ---- 授权浮窗 ----
    ({ wm }) => {
      wm.showApproveChallengeWindow({ challengeId: 'ch-1', receivedAt: 100 });
      const approve = world.windows[world.windows.length - 1];
      approve.emit('ready-to-show');
      return { windows: world.windows.length, visible: approve.isVisible(), focused: approve.isFocused() };
    },
    ({ wm }) => {
      wm.showApproveChallengeWindow({ challengeId: 'ch-2', receivedAt: 200 });
      const approve = world.windows[world.windows.length - 1];
      wm.closeApproveWindow();
      return { destroyed: approve.isDestroyed() };
    },
    // ---- 桌宠 ----
    ({ wm }) => ({
      packs: wm.listPetPacks(),
      active: wm.getActivePetPackId(),
    }),
    ({ wm }) => wm.getDesktopPetState(),
    ({ wm }) => {
      wm.savePetAnchorX(0.3);
      wm.selectPetPack('orbit-default');
      return wm.getDesktopPetState();
    },
    ({ wm }) => {
      wm.syncDesktopPetVisibility();
      const pet = world.windows[world.windows.length - 1];
      pet.emit('ready-to-show');
      return {
        windows: world.windows.length,
        visible: pet.isVisible(),
        isRenderer: wm.isDesktopPetRenderer(pet.webContents.id),
      };
    },
    ({ wm }) => {
      wm.pushDesktopPetMessage({
        id: 'm1',
        title: '提醒',
        body: '内容',
        createdAt: '2026-12-20T00:00:00.000Z',
        level: 'info',
        mood: 'talking',
        silent: false,
      } as never);
      wm.handlePetBubbleIdle();
      wm.notifyPetWalletChanged();
      wm.setPetIgnoreMouseEvents(true);
      wm.openMainToTab('settings');
      return { state: wm.getDesktopPetState(), petWindow: Boolean(wm.getPetWindow()) };
    },
    ({ wm }) => {
      wm.resetDesktopPetSession();
      return { petWindow: Boolean(wm.getPetWindow()) };
    },
    // ---- 悬浮球 ----
    ({ wm }) => wm.getFloatingState(),
    ({ wm }) => {
      wm.updateFloatingPunchSummary({
        checkedIn: true,
        elapsedSeconds: 100,
        todaySeconds: 200,
        weekSeconds: 300,
        weekTargetSeconds: 3600,
        networkAllowed: true,
        authenticated: true,
        statusLabel: '专注中',
      } as never);
      return wm.getFloatingState();
    },
    ({ wm }) => {
      wm.resetFloatingPunchSummary(true, true);
      wm.completeFloatingHealthAction('water');
      wm.dismissFloatingAlert('water');
      return wm.getFloatingState();
    },
    ({ wm }) => {
      wm.syncFloatingConfig();
      return wm.getFloatingState();
    },
    () => {
      // 隐藏主窗后悬浮球允许出现
      world.windows[0].hide();
      return { mainVisible: world.windows[0].isVisible() };
    },
    ({ wm }) => {
      wm.setOfficialBallActive(true);
      wm.setOfficialBallActive(false);
      wm.syncFloatingBallVisibility();
      const floating = world.windows[world.windows.length - 1];
      floating.emit('ready-to-show');
      return { windows: world.windows.length, visible: floating.isVisible() };
    },
    ({ wm }) => {
      wm.setFloatingBallExpanded(true, { immediate: true });
      const expanded = wm.getFloatingState().expanded;
      wm.setFloatingBallExpanded(false, { immediate: true });
      return { expanded, collapsed: wm.getFloatingState().expanded };
    },
    ({ wm }) => {
      wm.startFloatingBallDrag({ x: 200, y: 200 });
      wm.dragFloatingBall({ x: 260, y: 240 });
      wm.endFloatingBallDrag(true, { x: 260, y: 240 });
      wm.moveFloatingBall(300, 300);
      wm.snapFloatingBallToEdge();
      wm.setFloatingIgnoreMouseEvents(true);
      wm.setFloatingIgnoreMouseEvents(false);
      wm.setFloatingTucked(true);
      wm.setFloatingTucked(false);
      return wm.getFloatingState();
    },
    ({ wm }) => {
      wm.destroyFloatingBallWindow();
      wm.syncFloatingBallEnabled(false);
      return { windows: world.windows.length };
    },
    // ---- 文档视图生命周期 ----
    ({ wm }) => {
      wm.activateDoc({ x: 10, y: 20, width: 800, height: 600 }, `${DOC_REMOTE}/wiki/AbC123xYz9`);
      return { views: world.views.length, state: wm.getDocState() };
    },
    ({ wm }) => {
      const view = world.views[world.views.length - 1];
      const wc = view.webContents;
      wc.emit('did-start-loading');
      wc._url = `${DOC_ORIGIN}/wiki/AbC123xYz9`;
      wc.mainFrame.url = wc._url;
      wc._title = '测试文档';
      wc.emit('did-navigate', {}, wc._url, 200);
      wc.emit('did-stop-loading');
      wc.emit('page-title-updated', {}, '测试文档');
      return { state: wm.getDocState(), docStates: world.docStates.length };
    },
    ({ wm }) => {
      wm.updateDocPageContext({ pageSlug: 'AbC123xYz9', pageTitle: '测试文档' } as never);
      return wm.getDocState();
    },
    ({ wm }) => {
      wm.setDocBounds({ x: 20, y: 30, width: 900, height: 650 });
      wm.setOverlayVisible(true);
      wm.setOverlayVisible(false);
      return { state: wm.getDocState(), viewVisible: world.views[world.views.length - 1].visible };
    },
    ({ wm }) => {
      wm.navigateDoc(`${DOC_REMOTE}/wiki/D0cPage002`);
      wm.docGoBack();
      wm.docGoForward();
      wm.openDocExternal();
      wm.docReload();
      return { state: wm.getDocState() };
    },
    ({ wm }) => {
      wm.deactivateDoc();
      const state = wm.getDocState();
      wm.onAuthSessionUpdated(false);
      wm.onAuthSessionUpdated(true);
      return { state, hibernated: wm.getDocState().hibernated };
    },
    ({ wm }) => {
      const promise = wm.resetDocSession();
      return { isPromise: typeof promise?.then === 'function' };
    },
    ({ wm }) => {
      wm.activateDoc({ x: 0, y: 0, width: 640, height: 480 }, `${DOC_REMOTE}/wiki/AbC123xYz9`);
      return { views: world.views.length, state: wm.getDocState() };
    },
    ({ wm }) => {
      wm.markQuitting();
      return { mainVisible: world.windows[0].isVisible() };
    },
  ];
}

function runScenario(Engine: any, seed: number) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-wm-diff-'));
  try {
    const realNow = Date.now;
    const realRandom = Math.random;
    const realUuid = crypto.randomUUID;
    const realPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    let clock = 1_800_000_000_000;
    let rng = (seed >>> 0) || 0x9e3779b9;
    let uuidCounter = 0;
    Date.now = () => clock++;
    Math.random = () => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      return rng / 4294967296;
    };
    (crypto as any).randomUUID = () => {
      uuidCounter += 1;
      return `${String(uuidCounter).padStart(12, '0')}-0000-4000-8000-000000000000`;
    };
    world = resetWorld(userDataDir);
    const ctx: ScenarioContext = { wm: null, world, config: world.config, docStates: world.docStates };
    const outcomes: StepOutcome[] = [];
    try {
      const deps = createDeps(ctx);
      const wm = new Engine(
        deps.configStore,
        deps.localDb,
        () => 'scope-diff',
        () => true,
        '/tmp/preload.js',
        '/tmp/docPreload.js',
        deps.host,
        { htmlPath: '/tmp/index.html' },
        undefined,
        deps.docAuthOptions,
        undefined,
        undefined,
        undefined,
        () => undefined,
      );
      ctx.wm = wm;
      for (const step of buildSteps()) {
        outcomes.push(captureStep(() => step(ctx)));
      }
    } finally {
      Date.now = realNow;
      Math.random = realRandom;
      (crypto as any).randomUUID = realUuid;
      Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
    }
    return {
      outcomes,
      trace: normalizeValue(world.trace),
      docStates: normalizeValue(world.docStates),
      config: normalizeValue(world.config),
    };
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

describe('差分：WindowManager 固定特征场景', () => {
  it('主窗/主题/文档状态/授权浮窗/桌宠/悬浮球/文档视图生命周期结果与调用轨迹一致', () => {
    const legacyRun = runScenario(LegacyWindowManager, 20261220);
    const currentRun = runScenario(CurrentWindowManager, 20261220);
    const failedIndex = legacyRun.outcomes.findIndex((outcome) => outcome.status === 'error');
    if (failedIndex >= 0) {
      throw new Error(`WindowManager 差分场景第 ${failedIndex + 1} 步执行失败：${JSON.stringify(legacyRun.outcomes[failedIndex])}`);
    }
    assertSameValue(legacyRun.outcomes, currentRun.outcomes, 'WindowManager 每步结果');
    assertSameValue(legacyRun.docStates, currentRun.docStates, 'WindowManager 文档状态事件');
    assertSameValue(legacyRun.config, currentRun.config, 'WindowManager 配置写入');
    assertSameValue(legacyRun.trace, currentRun.trace, 'WindowManager Electron/依赖调用轨迹');
  });
});
