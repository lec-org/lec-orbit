/**
 * 本地目录工具热刷新与能力边界集成测试：
 * - local-dir 变更只刷新对应容器实例，不影响其他已打开扩展；
 * - 重复 launch / close / destroyAll 正确停止 watcher，不重复挂载；
 * - local-dir 申请敏感 scope 在启动与热重载时被拒绝，普通 scope 正常可用；
 * - dev-url 现有行为不变且不挂载本地目录 watcher。
 */
import { afterAll, describe, expect, spyOn, test, mock } from 'bun:test';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WebContentsViewConstructorOptions } from 'electron';
import { OrbitConfigSchema, AuthStateSchema } from '../src/shared/ipc';
import type { MiniAppLaunchDevUrlInput, MiniAppLaunchLocalDirInput } from '../src/shared/miniapp';

let nextWcId = 500;
const createdViews: FakeWebContentsView[] = [];
const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-local-dir-watch-userdata-'));

class FakeWebContents extends EventEmitter {
  readonly id = nextWcId++;
  destroyed = false;
  reloadCount = 0;
  loadedUrls: string[] = [];

  isDestroyed() { return this.destroyed; }
  isCrashed() { return false; }
  close() {
    this.destroyed = true;
  }
  setWindowOpenHandler() {}
  send() {}
  async loadURL(url: string) {
    this.loadedUrls.push(url);
    this.emit('did-start-loading');
    this.emit('did-stop-loading');
  }
  reloadIgnoringCache() {
    this.reloadCount += 1;
  }
  openDevTools() {}
  stop() {}
}

class FakeWebContentsView {
  readonly webContents = new FakeWebContents();
  visible = false;
  bounds = { x: 0, y: 0, width: 0, height: 0 };
  constructor(readonly options: WebContentsViewConstructorOptions) {
    createdViews.push(this);
  }
  setVisible(visible: boolean) { this.visible = visible; }
  setBounds(bounds: { x: number; y: number; width: number; height: number }) { this.bounds = bounds; }
}

mock.module('electron', () => ({
  Notification: class {
    static isSupported() { return false; }
    show() {}
  },
  app: {
    getPath: () => userDataRoot,
    getVersion: () => '0.2.11-test',
  },
  BrowserWindow: class {},
  WebContentsView: FakeWebContentsView,
  clipboard: { writeText: () => {} },
  dialog: { showMessageBox: async () => ({ response: 0 }) },
  ipcMain: { handle: () => {} },
  nativeTheme: { shouldUseDarkColors: false },
  protocol: { registerSchemesAsPrivileged: () => {} },
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler: () => {},
      protocol: { handle: () => {} },
      webRequest: { onHeadersReceived: () => {} },
    }),
  },
  shell: { openExternal: async () => {} },
}));

const { MiniAppContainerManager } = await import('../electron/miniapp/containerManager');
const { MiniAppPackageManager } = await import('../electron/miniapp/packageManager');
const { LocalDB } = await import('../electron/storage/localDb');
type ContainerManagerDeps = import('../electron/miniapp/containerManager/types').ContainerManagerDeps;

afterAll(() => {
  fs.rmSync(userDataRoot, { recursive: true, force: true });
});

interface WatcherRecord {
  dirPath: string;
  onChange: () => void;
  readonly stopped: boolean;
  stop(): void;
}

function makeManifest(
  id: string,
  name: string,
  overrides: {
    version?: string;
    scopes?: string[];
    window?: Record<string, unknown>;
  } = {},
) {
  return {
    schemaVersion: 1,
    id,
    name,
    version: overrides.version ?? '1.0.0',
    type: 'miniapp',
    engine: 'web',
    entry: 'index.html',
    description: '',
    window: overrides.window ?? {
      defaultMode: 'workspace',
      supportedModes: ['sidepanel', 'workspace', 'standalone'],
    },
    permissions: {
      scopes: overrides.scopes ?? ['user.profile', 'storage.cloud', 'clipboard'],
      networkDomains: [],
    },
  };
}

function writeApp(dirPath: string, manifest: Record<string, unknown>): void {
  fs.mkdirSync(dirPath, { recursive: true });
  fs.writeFileSync(path.join(dirPath, 'orbit.manifest.json'), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dirPath, 'index.html'), '<!-- local app -->');
}

function createManager(overrides: Partial<ContainerManagerDeps> = {}) {
  const watchers: WatcherRecord[] = [];
  const packageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-local-dir-watch-pkg-'));
  const localDb = new LocalDB(packageDir, ':memory:');
  const packageManager = new MiniAppPackageManager(packageDir, localDb, []);
  const legacyConfig = OrbitConfigSchema.parse({});
  const deps: ContainerManagerDeps = {
    packageManager,
    localDb,
    getScopeKey: () => 'campus:test-user',
    getFloatingState: () => ({
      checkedIn: false,
      elapsedSeconds: 0,
      todaySeconds: 0,
      weekTargetSeconds: 3600,
      networkAllowed: true,
      authenticated: false,
      statusLabel: '未打卡',
    }),
    submitPunch: () => ({ ok: true }),
    getAuthState: () => AuthStateSchema.parse({
      authenticated: true,
      profile: { issuer: 'https://sso.test', subject: 'test-user' },
      isStudioMember: false,
      isAdmin: false,
    }),
    getOrbitApiToken: async () => null,
    getMainWindow: () => null,
    showMainWindow: () => {},
    mainPreloadPath: '/tmp/main-preload.js',
    miniAppPreloadPath: '/tmp/miniapp-preload.js',
    getLegacyConfig: () => legacyConfig,
    notifyPetWalletChanged: () => {},
    rendererEntry: { htmlPath: '/tmp/index.html' },
    onToastRequested: () => {},
    createLocalDirWatcher: (dirPath, onChange) => {
      let stopped = false;
      const record: WatcherRecord = {
        dirPath,
        onChange,
        get stopped() { return stopped; },
        stop() { stopped = true; },
      };
      watchers.push(record);
      return record;
    },
    ...overrides,
  };
  const manager = new MiniAppContainerManager(deps);
  const localDirRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-local-dir-watch-apps-'));
  const viewStart = createdViews.length;
  return {
    manager,
    watchers,
    localDirRoot,
    views: createdViews,
    async cleanup() {
      manager.destroyAll();
      localDb.close();
      fs.rmSync(localDirRoot, { recursive: true, force: true });
      fs.rmSync(packageDir, { recursive: true, force: true });
    },
    viewStart,
  };
}

describe('local-dir 热刷新与生命周期', () => {
  test('local-dir 文件变更只刷新目标扩展，并重新读取最新 manifest', async () => {
    const ctx = createManager();
    const dirA = path.join(ctx.localDirRoot, 'app-a');
    const dirB = path.join(ctx.localDirRoot, 'app-b');
    writeApp(dirA, makeManifest('local-app-a', '本地应用 A'));
    writeApp(dirB, makeManifest('local-app-b', '本地应用 B'));
    try {
      await ctx.manager.launchLocalDir({ dirPath: dirA, mode: 'workspace' });
      await ctx.manager.launchLocalDir({ dirPath: dirB, mode: 'sidepanel' });
      expect(ctx.watchers).toHaveLength(2);
      expect(ctx.watchers[0]?.dirPath).toBe(path.resolve(dirA));
      expect(ctx.watchers[1]?.dirPath).toBe(path.resolve(dirB));

      const viewA = ctx.views[ctx.viewStart];
      const viewB = ctx.views[ctx.viewStart + 1];
      expect(viewA).toBeDefined();
      expect(viewB).toBeDefined();

      writeApp(dirA, makeManifest('local-app-a', '本地应用 A v2', { version: '1.0.1' }));
      ctx.watchers[0]?.onChange();
      expect(viewA?.webContents.reloadCount).toBe(1);
      expect(viewB?.webContents.reloadCount).toBe(0);
      expect(ctx.manager.instances.get('local-app-a')?.manifest.version).toBe('1.0.1');

      ctx.watchers[1]?.onChange();
      expect(viewA?.webContents.reloadCount).toBe(1);
      expect(viewB?.webContents.reloadCount).toBe(1);
    } finally {
      await ctx.cleanup();
    }
  });

  test('重复 launch 同一 app 会停止旧 watcher 且只保留一个监听', async () => {
    const ctx = createManager();
    const dir = path.join(ctx.localDirRoot, 'app-repeat');
    writeApp(dir, makeManifest('local-app-repeat', '重复启动'));
    try {
      await ctx.manager.launchLocalDir({ dirPath: dir, mode: 'workspace' });
      await ctx.manager.launchLocalDir({ dirPath: dir, mode: 'workspace' });
      expect(ctx.watchers).toHaveLength(2);
      expect(ctx.watchers[0]?.stopped).toBe(true);
      expect(ctx.watchers[1]?.stopped).toBe(false);
      expect(ctx.manager.getRuntimeSnapshot().apps).toHaveLength(1);

      const oldView = ctx.views[ctx.viewStart];
      const newView = ctx.views[ctx.viewStart + 1];
      ctx.watchers[0]?.onChange();
      expect(oldView?.webContents.reloadCount).toBe(0);
      expect(newView?.webContents.reloadCount).toBe(0);

      ctx.watchers[1]?.onChange();
      expect(newView?.webContents.reloadCount).toBe(1);
    } finally {
      await ctx.cleanup();
    }
  });

  test('close 与 destroyAll 会停止并清理 watcher', async () => {
    const ctx = createManager();
    const dirA = path.join(ctx.localDirRoot, 'app-close-a');
    const dirB = path.join(ctx.localDirRoot, 'app-close-b');
    writeApp(dirA, makeManifest('local-close-a', '关闭 A'));
    writeApp(dirB, makeManifest('local-close-b', '关闭 B'));
    try {
      await ctx.manager.launchLocalDir({ dirPath: dirA, mode: 'workspace' });
      await ctx.manager.launchLocalDir({ dirPath: dirB, mode: 'sidepanel' });
      ctx.manager.close('local-close-a');
      expect(ctx.watchers[0]?.stopped).toBe(true);
      expect(ctx.watchers[1]?.stopped).toBe(false);

      ctx.manager.destroyAll();
      expect(ctx.watchers.every((watcher) => watcher.stopped)).toBe(true);
      expect(ctx.manager.getRuntimeSnapshot().apps).toEqual([]);
    } finally {
      await ctx.cleanup();
    }
  });

  test('local-dir 申请敏感 scope 时拒绝启动，普通 scope 正常加载', async () => {
    const ctx = createManager();
    const dir = path.join(ctx.localDirRoot, 'app-sensitive');
    const sensitiveCases: Array<{ scope: string; window?: Record<string, unknown> }> = [
      { scope: 'window.overlay', window: { defaultMode: 'overlay', supportedModes: ['overlay'], width: 296, height: 300 } },
      { scope: 'attendance.punch' },
      { scope: 'events.bot' },
      { scope: 'pet.feed' },
      { scope: 'reminders.schedule' },
    ];
    try {
      for (const item of sensitiveCases) {
        writeApp(dir, makeManifest('local-app-sensitive', '敏感应用', {
          scopes: [item.scope],
          window: item.window,
        }));
        const input: MiniAppLaunchLocalDirInput = { dirPath: dir, mode: 'workspace' };
        await expect(ctx.manager.launchLocalDir(input)).rejects.toThrow('本地开发扩展不支持敏感能力');
        await expect(ctx.manager.launchLocalDir(input)).rejects.toThrow(item.scope);
      }
      expect(ctx.manager.getRuntimeSnapshot().apps).toEqual([]);
      expect(ctx.watchers).toHaveLength(0);

      writeApp(dir, makeManifest('local-app-sensitive', '普通应用', {
        scopes: ['user.profile', 'storage.cloud', 'clipboard', 'realtime.room'],
      }));
      const state = await ctx.manager.launchLocalDir({ dirPath: dir, mode: 'workspace' });
      expect(state.appId).toBe('local-app-sensitive');
      expect(state.source).toBe('local-dir');
      expect(ctx.watchers).toHaveLength(1);
    } finally {
      await ctx.cleanup();
    }
  });

  test('热刷新时 manifest 新增敏感 scope 会被拒绝且不重载页面', async () => {
    const ctx = createManager();
    const dir = path.join(ctx.localDirRoot, 'app-manifest-edit');
    writeApp(dir, makeManifest('local-app-edit', '清单热更新'));
    try {
      await ctx.manager.launchLocalDir({ dirPath: dir, mode: 'workspace' });
      const view = ctx.views[ctx.viewStart];
      writeApp(dir, makeManifest('local-app-edit', '清单热更新', {
        version: '2.0.0',
        scopes: ['user.profile', 'attendance.punch'],
      }));
      ctx.watchers[0]?.onChange();
      expect(view?.webContents.reloadCount).toBe(0);
      expect(ctx.manager.instances.get('local-app-edit')?.manifest.version).toBe('1.0.0');
    } finally {
      await ctx.cleanup();
    }
  });

  test('dev-url 行为保持不变且不挂载本地目录 watcher', async () => {
    const ctx = createManager();
    try {
      const input: MiniAppLaunchDevUrlInput = {
        appId: 'dev-url-app',
        name: '本地 Dev',
        url: 'http://localhost:5173',
        mode: 'sidepanel',
      };
      const state = await ctx.manager.launchDevUrl(input);
      expect(state.source).toBe('dev-url');
      expect(ctx.watchers).toHaveLength(0);
      const view = ctx.views[ctx.viewStart];
      ctx.manager.reload('dev-url-app');
      expect(view?.webContents.reloadCount).toBe(1);
    } finally {
      await ctx.cleanup();
    }
  });

  test('watcher 启动失败不会阻止 local-dir 启动', async () => {
    const ctx = createManager({
      createLocalDirWatcher: () => {
        throw new Error('watcher init failed');
      },
    });
    const dir = path.join(ctx.localDirRoot, 'app-watch-fail');
    writeApp(dir, makeManifest('local-watch-fail', '监听失败应用'));
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const state = await ctx.manager.launchLocalDir({ dirPath: dir, mode: 'workspace' });
      expect(state.appId).toBe('local-watch-fail');
      expect(ctx.watchers).toHaveLength(0);
      expect(ctx.manager.instances.get('local-watch-fail')?.localWatcher).toBeUndefined();
      expect(warn).toHaveBeenCalledWith('[orbit:hub] local-dir watcher start failed:', expect.any(Error));
    } finally {
      warn.mockRestore();
      await ctx.cleanup();
    }
  });

  test('关闭实例时 webContents.close 异常被隔离', async () => {
    const ctx = createManager();
    const dir = path.join(ctx.localDirRoot, 'app-close-error');
    writeApp(dir, makeManifest('local-close-error', '关闭异常应用'));
    try {
      await ctx.manager.launchLocalDir({ dirPath: dir, mode: 'workspace' });
      const view = ctx.views[ctx.viewStart];
      if (!view) throw new Error('view missing');
      view.webContents.close = () => {
        throw new Error('close failed');
      };
      expect(() => ctx.manager.close('local-close-error')).not.toThrow();
      expect(ctx.manager.instances.has('local-close-error')).toBe(false);
    } finally {
      await ctx.cleanup();
    }
  });
});
