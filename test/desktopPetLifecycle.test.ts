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

mock.module('electron', () => ({
  app: { getPath: () => tempUserData, isPackaged: false },
  BrowserWindow: FakePetBrowserWindow,
  nativeTheme: { shouldUseDarkColors: false, themeSource: 'system' },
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

const { WindowManager } = await import('../electron/windows/windowManager');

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
    const wm = new WindowManager(
      configStore as never,
      {} as never,
      () => 'scope-pet',
      getAuthenticated,
      '/tmp/preload.js',
      '/tmp/docPreload.js',
      {
        setTheme: () => undefined,
        toCanonicalUrl: (u: string) => u,
        getMode: () => 'remote',
        invalidateSessionCookies: async () => undefined,
      } as never,
      { htmlPath: '/tmp/index.html' },
    );
    return { wm, config };
  }

  it('旧包没有气泡能力时保留内置桌宠和消息，支持气泡的包关闭后恢复偏好', () => {
    const { wm, config } = createManager(() => true);
    wm.syncDesktopPetVisibility();
    const builtin = createdWindows[0];
    builtin.emit('ready-to-show');
    wm.setOfficialPetActive(false);
    wm.pushDesktopPetMessage({ id: 'legacy', title: '提醒', body: '内容', createdAt: new Date().toISOString(),
      level: 'info', mood: 'talking', silent: false });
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
