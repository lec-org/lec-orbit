import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface MockBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

const primaryDisplay = {
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  scaleFactor: 1,
};

const screenEmitter = new EventEmitter();
const createdWindows: FakePetBrowserWindow[] = [];
let tempUserData = '';

class FakeWebContents extends EventEmitter {
  mainFrame = {};
  destroyed = false;
  id = 1;
  sent: Array<{ channel: string; args: unknown[] }> = [];
  isDestroyed() {
    return this.destroyed;
  }
  send(channel: string, ...args: unknown[]) {
    this.sent.push({ channel, args });
  }
  setWindowOpenHandler() {}
}

class FakePetBrowserWindow extends EventEmitter {
  bounds: MockBounds;
  destroyed = false;
  visible = false;
  minimized = false;
  webContents = new FakeWebContents();

  constructor(options: { x?: number; y?: number; width?: number; height?: number }) {
    super();
    this.bounds = {
      x: options.x ?? 0,
      y: options.y ?? 0,
      width: options.width ?? 1920,
      height: options.height ?? 1040,
    };
    createdWindows.push(this);
  }

  isDestroyed() {
    return this.destroyed;
  }
  isVisible() {
    return this.visible;
  }
  isMinimized() {
    return this.minimized;
  }
  showInactive() {
    this.visible = true;
    this.emit('show');
  }
  hide() {
    this.visible = false;
    this.emit('hide');
  }
  setIgnoreMouseEvents() {}
  setSkipTaskbar() {}
  getBounds(): MockBounds {
    if (this.destroyed) {
      throw new Error('Object has been destroyed');
    }
    return { ...this.bounds };
  }
  setBounds(next: MockBounds) {
    if (this.destroyed) {
      throw new Error('Object has been destroyed');
    }
    this.bounds = { ...next };
  }
  async loadURL() {}
  async loadFile() {}
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.visible = false;
    this.emit('closed');
  }
}

type Handler = (event: unknown, raw: unknown) => unknown;
const handlers = new Map<string, Handler>();
mock.module('electron', () => ({
  app: { getPath: () => tempUserData, isPackaged: false },
  BrowserWindow: FakePetBrowserWindow,
  dialog: {},
  ipcMain: {
    handle: (name: string, handler: Handler) => handlers.set(name, handler),
    on: (name: string, handler: Handler) => handlers.set(name, handler),
  },
  powerMonitor: { on: () => undefined, removeListener: () => undefined },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString('utf8'),
  },
  net: { fetch: async () => new Response() },
  screen: {
    getPrimaryDisplay: () => primaryDisplay,
    getAllDisplays: () => [primaryDisplay],
    getDisplayMatching: () => primaryDisplay,
    getCursorScreenPoint: () => ({ x: 100, y: 100 }),
    on: (event: string, listener: (...args: unknown[]) => void) => screenEmitter.on(event, listener),
    off: (event: string, listener: (...args: unknown[]) => void) => screenEmitter.off(event, listener),
  },
  shell: { openExternal: async () => undefined },
  session: {
    fromPartition: () => ({
      setPermissionCheckHandler: () => undefined,
      setPermissionRequestHandler: () => undefined,
      on: () => undefined,
    }),
  },
  WebContentsView: class {},
}));

const { registerLegacyPetIpc } = await import('../electron/pet/legacyPetIpc');
const { LegacyPetWindow } = await import('../electron/pet/legacyPetWindow');

describe('桌宠窗口生命周期、鉴权与跨包导航隔离', () => {
  beforeEach(() => {
    createdWindows.length = 0;
    screenEmitter.removeAllListeners();
    tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-pet-wm-'));
  });

  afterEach(() => {
    screenEmitter.removeAllListeners();
    if (tempUserData) {
      fs.rmSync(tempUserData, { recursive: true, force: true });
    }
  });

  function createManager(getAuthenticated: () => boolean, initialPackId = 'orbit-default') {
    const config: Record<string, unknown> = {
      desktopPetEnabled: true,
      desktopPetDisplayMode: 'always',
      desktopPetPackId: initialPackId,
      desktopPetScale: 1,
      desktopPetTheme: 'auto',
      desktopPetRoamEnabled: true,
      desktopPetAnchorX: 0.85,
      floatingBallEnabled: false,
      theme: 'light' as const,
    };
    const configStore = {
      get: () => config,
      update: (patch: Record<string, unknown>) => {
        Object.assign(config, patch);
        return config;
      },
    };
    const wm = new LegacyPetWindow(configStore as never, getAuthenticated, '/tmp/preload.js',
      { htmlPath: '/tmp/index.html' }, () => null);
    return { wm, config };
  }

  it('仅主窗口主帧可转交机器人消息，静默消息不投递，官方桌宠接管后不再唤起旧窗', () => {
    const { wm } = createManager(() => true);
    const sender = { mainFrame: {} };
    const main = { isDestroyed: () => false, webContents: sender };
    const deliver = mock(() => true);
    registerLegacyPetIpc(wm, { getMainWindow: () => main as never, openMainToTab() {} },
      { deliverBotMessage: deliver, notifyOfficialPetWalletChanged() {} });
    const push = handlers.get('orbit:pet:pushMessage')!;
    const message = { title: '通知' };
    expect(() => push({ sender, senderFrame: {} }, message)).toThrow('未授权');
    const event = { sender, senderFrame: sender.mainFrame };
    push(event, { ...message, silent: true });
    expect(deliver).not.toHaveBeenCalled();
    push(event, message);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(createdWindows).toHaveLength(0);
    deliver.mockReturnValue(false);
    push(event, message);
    expect(createdWindows).toHaveLength(1);
    wm.dispose();
  });

  it('仅推送模式等待桌宠主帧订阅后按序投递，重复就绪不重发，气泡结束后隐藏', () => {
    const { wm, config } = createManager(() => true);
    config.desktopPetDisplayMode = 'on_push';
    const sender = { mainFrame: {} };
    registerLegacyPetIpc(wm, { getMainWindow: () => ({ isDestroyed: () => false, webContents: sender }) as never, openMainToTab() {} },
      { deliverBotMessage: () => false, notifyOfficialPetWalletChanged() {} });
    const push = (title: string) => handlers.get('orbit:pet:pushMessage')!({ sender, senderFrame: sender.mainFrame }, { title });
    const ready = (win: FakePetBrowserWindow, senderFrame = win.webContents.mainFrame) =>
      handlers.get('orbit:pet:messagesReady')!({ sender: win.webContents, senderFrame }, undefined);
    const titles = (win: FakePetBrowserWindow) => win.webContents.sent
      .filter(e => e.channel === 'orbit:pet:message').map(e => (e.args[0] as { title: string }).title);

    push('上一账号');
    const old = createdWindows[0];
    wm.resetDesktopPetSession();
    push('第一条');
    const win = createdWindows[1];
    win.emit('ready-to-show');
    push('第二条');
    expect(titles(win)).toEqual([]);
    ready(old);
    ready(win, {});
    expect(titles(win)).toEqual([]);
    ready(win);
    ready(win);
    push('第三条');
    expect(titles(win)).toEqual(['第一条', '第二条', '第三条']);
    expect(win.isVisible()).toBe(true);
    wm.handlePetBubbleIdle();
    expect(win.isVisible()).toBe(false);
    wm.dispose();
  });

  it('未启用时切换主题不会初始化宠物包或创建窗口', () => {
    const main = new FakePetBrowserWindow({});
    const pet = new LegacyPetWindow({ get: () => ({ desktopPetEnabled: false }) } as never,
      () => true, 'preload.js', { htmlPath: 'index.html' }, () => main as never);
    const before = createdWindows.length;
    pet.syncDesktopPetVisibility();
    pet.onThemeChange();
    expect(createdWindows.length).toBe(before);
    expect(Reflect.get(pet, 'petManager')).toBeUndefined();
    pet.dispose();
  });

  it('退出后即使收到迟到的偏好同步也不会重新显示桌宠', () => {
    const { wm } = createManager(() => true);
    wm.syncDesktopPetVisibility();
    wm.dispose();
    wm.syncDesktopPetVisibility();
    expect(wm.getPetWindow()).toBeNull();
    expect(createdWindows).toHaveLength(1);
  });

  it('旧包没有气泡能力时保留内置桌宠和消息，支持气泡的包关闭后恢复偏好', () => {
    const { wm, config } = createManager(() => true);
    wm.syncDesktopPetVisibility();
    const builtin = createdWindows[0];
    wm.markMessagesReady();
    wm.setOfficialPetActive(false);
    wm.pushDesktopPetMessage({ id: 'legacy', title: '提醒', body: '内容', createdAt: new Date().toISOString(),
      level: 'info', mood: 'talking', silent: false });
    expect(builtin.webContents.sent.some(event => event.channel === 'orbit:pet:message')).toBe(false);
    builtin.emit('ready-to-show');
    expect(builtin.isVisible()).toBe(true);
    expect(builtin.webContents.sent.some(event => event.channel === 'orbit:pet:message')).toBe(true);
    wm.setOfficialPetActive(true);
    expect(builtin.isDestroyed()).toBe(true);
    wm.setOfficialPetActive(false);
    expect(createdWindows).toHaveLength(2);
    expect(config.desktopPetEnabled).toBe(true);
    wm.setOfficialPetActive(true);
  });

  it('未登录或登出后不重建桌宠窗口，并清理 screen 监听器与光标轮询定时器', () => {
    let authenticated = false;
    const { wm } = createManager(() => authenticated);

    // 未登录时 syncDesktopPetVisibility 与 pushDesktopPetMessage 均不得创建窗口
    wm.syncDesktopPetVisibility();
    expect(createdWindows).toHaveLength(0);
    wm.pushDesktopPetMessage({
      id: 'm1',
      title: '提醒',
      body: '内容',
      createdAt: new Date().toISOString(),
      level: 'info',
      mood: 'talking',
      silent: false,
    });
    expect(createdWindows).toHaveLength(0);

    // 登录后应创建并显示桌宠窗口，启动光标轮询并注册 screen 监听器
    authenticated = true;
    wm.syncDesktopPetVisibility();
    expect(createdWindows).toHaveLength(1);
    const win1 = createdWindows[0];
    win1.emit('ready-to-show');
    expect(win1.isVisible()).toBe(true);
    expect(screenEmitter.listenerCount('display-added')).toBe(1);
    expect(screenEmitter.listenerCount('display-removed')).toBe(1);
    expect(screenEmitter.listenerCount('display-metrics-changed')).toBe(1);
    expect((wm as unknown as { petCursorTimer?: ReturnType<typeof setInterval> }).petCursorTimer).toBeDefined();

    // 登出触发 resetDesktopPetSession：销毁窗口、清空光标定时器、解绑全部 screen 监听器且不再重建
    authenticated = false;
    wm.resetDesktopPetSession();
    expect(win1.isDestroyed()).toBe(true);
    expect(createdWindows).toHaveLength(1);
    expect(screenEmitter.listenerCount('display-added')).toBe(0);
    expect(screenEmitter.listenerCount('display-removed')).toBe(0);
    expect(screenEmitter.listenerCount('display-metrics-changed')).toBe(0);
    expect((wm as unknown as { petCursorTimer?: ReturnType<typeof setInterval> }).petCursorTimer).toBeUndefined();
  });

  it('旧桌宠窗口被替换后关闭时同样解绑其 screen 监听器且不会崩溃', () => {
    const { wm } = createManager(() => true);
    wm.syncDesktopPetVisibility();
    const win1 = createdWindows[0];
    expect(screenEmitter.listenerCount('display-metrics-changed')).toBe(1);

    // 模拟旧窗口尚未触发 closed 时已被新窗口替换
    const win2 = new FakePetBrowserWindow({});
    (wm as unknown as { petWindow: FakePetBrowserWindow | null }).petWindow = win2;
    win1.destroyed = true;
    // 在触发 closed 前模拟显示器事件，syncBounds 应安全忽略已销毁窗口
    expect(() => screenEmitter.emit('display-metrics-changed')).not.toThrow();
    // 触发旧窗口 closed：即使 petWindow 已指向 win2，仍应解绑 win1 的 screen 监听器
    win1.emit('closed');
    expect(screenEmitter.listenerCount('display-added')).toBe(0);
    expect(screenEmitter.listenerCount('display-removed')).toBe(0);
    expect(screenEmitter.listenerCount('display-metrics-changed')).toBe(0);
  });

  it('will-frame-navigate 仅放行当前激活桌宠包前缀，拦截跨包导航与路径穿越', () => {
    const { wm } = createManager(() => true);
    (wm as unknown as { getActivePetPackId: () => string }).getActivePetPackId = () => 'momo';

    wm.syncDesktopPetVisibility();
    const win = createdWindows[0];
    const checkNavigate = (url: string, isMainFrame = false) => {
      let prevented = false;
      win.webContents.emit('will-frame-navigate', {
        url,
        isMainFrame,
        preventDefault: () => {
          prevented = true;
        },
      });
      return prevented;
    };

    expect(checkNavigate('orbit-pet://pack/momo/app/index.html?rev=1')).toBe(false);
    expect(checkNavigate('orbit-pet://pack/kiki/app/index.html')).toBe(true);
    expect(checkNavigate('orbit-pet://pack/momo/../kiki/app/index.html')).toBe(true);
    expect(checkNavigate('orbit-pet://pack/momo/%2e%2e/kiki/app/index.html')).toBe(true);
    expect(checkNavigate('https://evil.example.com/')).toBe(true);
  });
});
