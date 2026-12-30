/**
 * 扩展安装授权、启停与卸载生命周期集成测试（Step 2）：
 * - 敏感能力必须同时满足描述符策略与用户显式授权，未授权挂载/调用被拒；
 * - 授予后可调用，撤销即时生效并关闭被撤销悬浮能力的运行实例；
 * - 授权按 scopeKey/账号隔离，不互相继承；
 * - 停用关闭运行实例与 watcher 且不可再次启动，重新启用恢复；
 * - 卸载清理授权与状态；
 * - 普通工具普通 scope 不受影响，local-dir 仍不能获得敏感能力；
 * - 桌宠投喂与考勤保留宿主确认边界，授权撤销后拒绝在宿主确认前。
 */
import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WebContentsViewConstructorOptions } from 'electron';
import { z } from 'zod';
import { OrbitConfigSchema, AuthStateSchema } from '../src/shared/ipc';
import {
  OrbitAppManifestSchema,
  type InstalledMiniAppRecord,
  type OrbitAppManifest,
} from '../src/shared/miniapp';
import type { ContainerManagerDeps } from '../electron/miniapp/containerManager/types';

let nextWcId = 3000;
const ipcHandlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
const dialogResponses: number[] = [];
let dialogCalls = 0;

class FakeWebContents extends EventEmitter {
  readonly id = nextWcId++;
  destroyed = false;
  mainFrame = { url: 'about:blank' };
  sent: Array<{ channel: string; args: unknown[] }> = [];
  isDestroyed() { return this.destroyed; }
  isCrashed() { return false; }
  close() { this.destroyed = true; }
  reloadIgnoringCache() {}
  openDevTools() {}
  stop() {}
  setWindowOpenHandler() {}
  send(channel: string, ...args: unknown[]) {
    this.sent.push({ channel, args });
  }
  async loadURL() {
    this.emit('did-start-loading');
    this.emit('did-stop-loading');
  }
}

class FakeWebContentsView {
  readonly webContents = new FakeWebContents();
  visible = false;
  bounds = { x: 0, y: 0, width: 0, height: 0 };
  constructor(readonly options: WebContentsViewConstructorOptions) {}
  setVisible(visible: boolean) { this.visible = visible; }
  setBounds(bounds: { x: number; y: number; width: number; height: number }) { this.bounds = bounds; }
  setBackgroundColor() {}
}

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-extension-grants-'));

mock.module('electron', () => ({
  app: {
    getPath: () => userData,
    getVersion: () => '0.2.11-test',
    getAppPath: () => userData,
    isPackaged: false,
    on: () => {},
  },
  BrowserWindow: class {},
  WebContentsView: FakeWebContentsView,
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      ipcHandlers.set(channel, handler);
    },
  },
  clipboard: { writeText: () => {} },
  dialog: {
    showMessageBox: async () => {
      dialogCalls += 1;
      return { response: dialogResponses.shift() ?? 0 };
    },
  },
  Notification: class { static isSupported() { return false; } show() {} },
  nativeTheme: { shouldUseDarkColors: false },
  globalShortcut: { register: () => true, unregister: () => {} },
  Menu: { buildFromTemplate: () => ({}), setApplicationMenu: () => {} },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  net: { isOnline: () => true },
  powerMonitor: { on: () => {}, off: () => {}, removeListener: () => {} },
  protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
  systemPreferences: { canPromptTouchID: () => false, promptTouchID: async () => undefined },
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler: () => {},
      protocol: { handle: () => {} },
      webRequest: { onHeadersReceived: () => {} },
    }),
  },
  shell: { openExternal: async () => {} },
  screen: {
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    on: () => {},
    off: () => {},
  },
}));

mock.module('../electron/miniapp/overlay', () => ({
  createOverlay: () => {
    const win = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      contentView: { removeChildView: () => {} },
      destroy(this: EventEmitter) {
        this.emit('closed');
      },
    });
    return { win, dispatch: () => undefined };
  },
}));

const { MiniAppContainerManager } = await import('../electron/miniapp/containerManager');
const { MiniAppPackageManager } = await import('../electron/miniapp/packageManager');
const { LocalDB } = await import('../electron/storage/localDb');
const { authorizeExtensionCapability, deriveExtensionDescriptor } = await import('../src/shared/extension');
const { deriveRuntimeExtensionDescriptor, hasExtensionCapability } = await import('../electron/extensions/runtime');
const { state } = await import('../electron/main/state');
const { registerHubIpcHandlers } = await import('../electron/main/hubIpc');

function readExtensionManifest(name: string): OrbitAppManifest {
  return OrbitAppManifestSchema.parse(
    JSON.parse(
      fs.readFileSync(
        path.resolve(import.meta.dir, '..', 'example-extensions', name, 'orbit.manifest.json'),
        'utf8',
      ),
    ),
  );
}

const petManifest = readExtensionManifest('desktop-pet');
const ballManifest = readExtensionManifest('floating-ball');
const communityManifest = OrbitAppManifestSchema.parse({
  schemaVersion: 1,
  id: 'community-tool',
  name: '社区工具',
  version: '1.0.1',
  type: 'miniapp',
  engine: 'web',
  entry: 'index.html',
  window: { defaultMode: 'workspace', supportedModes: ['sidepanel', 'workspace', 'standalone'] },
  permissions: { scopes: ['user.profile', 'storage.cloud'], networkDomains: [] },
});

const originalFetch = globalThis.fetch;

function installedRecord(root: string, manifest: OrbitAppManifest): InstalledMiniAppRecord {
  const installDir = path.join(root, 'installs', manifest.id);
  fs.mkdirSync(installDir, { recursive: true });
  fs.writeFileSync(path.join(installDir, 'index.html'), `<h1>${manifest.id}</h1>`);
  return {
    appId: manifest.id,
    version: manifest.version,
    sha256: 'a'.repeat(64),
    sizeBytes: 100,
    installDir,
    manifest,
    installedAt: 1000,
    lastOpenedAt: 2000,
  };
}

interface TestContext {
  manager: InstanceType<typeof MiniAppContainerManager>;
  localDb: InstanceType<typeof LocalDB>;
  packageManager: InstanceType<typeof MiniAppPackageManager>;
  setUser(userId: string): void;
  punchCalls: () => number;
  cleanup(): void;
}

function createTestContext(options: { userId?: string; watcherRoot?: string } = {}): TestContext {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-extension-grants-ctx-'));
  const localDb = new LocalDB(root, ':memory:');
  const packageManager = new MiniAppPackageManager(root, localDb, []);
  let userId = options.userId ?? 'user-A';
  let punchCount = 0;
  const watchers: Array<{ stopped: boolean; stop(): void }> = [];
  const legacyConfig = OrbitConfigSchema.parse({});
  const deps: ContainerManagerDeps = {
    packageManager,
    localDb,
    getScopeKey: () => `campus:${userId}`,
    getFloatingState: () => ({
      checkedIn: false,
      elapsedSeconds: 0,
      todaySeconds: 0,
      weekTargetSeconds: 3600,
      networkAllowed: true,
      authenticated: true,
      statusLabel: '未打卡',
    }),
    submitPunch: () => {
      punchCount += 1;
      return { ok: true, message: 'ok' };
    },
    getAuthState: () => AuthStateSchema.parse({
      authenticated: true,
      profile: { issuer: 'https://sso.test', subject: userId },
      isStudioMember: true,
      isAdmin: false,
    }),
    getOrbitApiToken: async () => 'token-test',
    getMainWindow: () => null,
    showMainWindow: () => {},
    mainPreloadPath: '/tmp/main-preload.js',
    miniAppPreloadPath: '/tmp/miniapp-preload.js',
    getLegacyConfig: () => legacyConfig,
    notifyPetWalletChanged: () => {},
    rendererEntry: { htmlPath: '/tmp/index.html' },
    onToastRequested: () => {},
    createLocalDirWatcher: () => {
      const watcher = {
        stopped: false,
        stop() { watcher.stopped = true; },
      };
      watchers.push(watcher);
      return watcher;
    },
  };
  const manager = new MiniAppContainerManager(deps);
  return {
    manager,
    localDb,
    packageManager,
    setUser(next: string) { userId = next; },
    punchCalls: () => punchCount,
    cleanup() {
      manager.destroyAll();
      localDb.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function makeInvoker() {
  const eventFor = (wc: FakeWebContents) => ({ sender: wc, senderFrame: wc.mainFrame });
  return async (channel: string, wc: FakeWebContents, ...args: unknown[]): Promise<unknown> => {
    const handler = ipcHandlers.get(channel);
    if (!handler) throw new Error(`missing handler ${channel}`);
    return handler(eventFor(wc), ...args);
  };
}

function fakeContents(view: FakeWebContentsView | undefined): FakeWebContents {
  if (!view) throw new Error('view missing');
  if (!(view.webContents instanceof FakeWebContents)) throw new Error('unexpected web contents');
  return view.webContents;
}

function writeLocalApp(root: string, id: string, scopes: string[]): string {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'orbit.manifest.json'),
    JSON.stringify({
      schemaVersion: 1,
      id,
      name: '本地应用',
      version: '1.0.0',
      type: 'miniapp',
      engine: 'web',
      entry: 'index.html',
      window: { defaultMode: 'workspace', supportedModes: ['sidepanel', 'workspace', 'standalone'] },
      permissions: { scopes, networkDomains: [] },
    }),
  );
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>local</h1>');
  return dir;
}

const defaultFetch: typeof fetch = async (input) => {
  const url = String(input);
  if (url.endsWith('/overlay-release')) return Response.json({ sha256: 'a'.repeat(64) });
  if (url.includes('/kv/')) throw new Error('offline');
  return Response.json({ ok: true });
};

beforeEach(() => {
  ipcHandlers.clear();
  dialogResponses.length = 0;
  dialogCalls = 0;
  globalThis.fetch = defaultFetch;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  fs.rmSync(userData, { recursive: true, force: true });
});

describe('扩展授权与生命周期闭环', () => {
  test('未授权敏感挂载被拒；授予后可挂载并调用悬浮/提醒能力', async () => {
    const ctx = createTestContext();
    try {
      ctx.localDb.upsertInstalledApp(installedRecord(userData, ballManifest));
      ctx.manager.registerSdkIpcHandlers();
      await expect(ctx.manager.launch({ appId: ballManifest.id }))
        .rejects.toThrow('无权申请敏感能力');
      expect(ctx.manager.getRuntimeSnapshot().apps).toEqual([]);

      ctx.manager.grantExtensionScopes(ballManifest.id, ['window.overlay']);
      await expect(ctx.manager.launch({ appId: ballManifest.id }))
        .rejects.toThrow('attendance.punch');

      ctx.manager.grantExtensionScopes(ballManifest.id, ['attendance.punch', 'reminders.schedule']);
      const state = await ctx.manager.launch({ appId: ballManifest.id });
      expect(state.mode).toBe('overlay');
      const inst = ctx.manager.instances.get(ballManifest.id);
      if (!inst) throw new Error('overlay instance missing');
      const wc = fakeContents(inst.view);
      const invoke = makeInvoker();
      expect(await invoke('orbit:sdk:floating:state', wc)).toMatchObject({ checkedIn: false });
      await invoke('orbit:sdk:reminders:schedule', wc, {
        id: 'water',
        intervalMinutes: 45,
        title: '该喝水啦',
      });
      await invoke('orbit:sdk:reminders:cancel', wc, 'water');
    } finally {
      ctx.cleanup();
    }
  });

  test('撤销授权即时生效；撤销 window.overlay 关闭运行实例', async () => {
    const ctx = createTestContext();
    try {
      ctx.localDb.upsertInstalledApp(installedRecord(userData, ballManifest));
      ctx.manager.grantExtensionScopes(ballManifest.id, ballManifest.permissions.scopes);
      ctx.manager.registerSdkIpcHandlers();
      await ctx.manager.launch({ appId: ballManifest.id });
      const inst = ctx.manager.instances.get(ballManifest.id);
      if (!inst) throw new Error('overlay instance missing');
      const wc = fakeContents(inst.view);
      const invoke = makeInvoker();
      expect(await invoke('orbit:sdk:floating:state', wc)).toMatchObject({ checkedIn: false });

      ctx.manager.revokeExtensionScopes(ballManifest.id, ['attendance.punch']);
      await expect(invoke('orbit:sdk:floating:state', wc)).rejects.toThrow('未授权的扩展调用');
      ctx.manager.broadcastFloatingState({
        checkedIn: true,
        elapsedSeconds: 12,
        todaySeconds: 12,
        statusLabel: '已打卡',
      });
      expect(wc.sent.some((item) => item.channel === 'orbit:sdk:event:floating')).toBe(false);
      expect(ctx.manager.instances.has(ballManifest.id)).toBe(true);

      ctx.manager.grantExtensionScopes(ballManifest.id, ['attendance.punch']);
      expect(await invoke('orbit:sdk:floating:state', wc)).toMatchObject({ checkedIn: false });

      ctx.manager.revokeExtensionScopes(ballManifest.id, ['window.overlay']);
      expect(ctx.manager.instances.has(ballManifest.id)).toBe(false);
      await expect(invoke('orbit:sdk:overlay', wc, { action: 'snapToEdge' })).rejects.toThrow();
    } finally {
      ctx.cleanup();
    }
  });

  test('授权按 scopeKey/账号隔离，切换账号不继承', async () => {
    const ctx = createTestContext({ userId: 'user-A' });
    try {
      ctx.localDb.upsertInstalledApp(installedRecord(userData, ballManifest));
      ctx.manager.grantExtensionScopes(ballManifest.id, ballManifest.permissions.scopes);
      await ctx.manager.launch({ appId: ballManifest.id });
      ctx.manager.closeOverlays();

      expect(ctx.manager.getExtensionState(ballManifest.id)).toEqual({
        appId: ballManifest.id,
        enabled: true,
        grantedScopes: ballManifest.permissions.scopes,
      });

      ctx.setUser('user-B');
      expect(ctx.manager.getExtensionState(ballManifest.id)).toEqual({
        appId: ballManifest.id,
        enabled: true,
        grantedScopes: [],
      });
      await expect(ctx.manager.launch({ appId: ballManifest.id }))
        .rejects.toThrow('无权申请敏感能力');

      ctx.manager.grantExtensionScopes(ballManifest.id, ballManifest.permissions.scopes);
      await ctx.manager.launch({ appId: ballManifest.id });
      expect(ctx.localDb.getExtensionState('campus:user-A', ballManifest.id).grantedScopes)
        .toEqual(ballManifest.permissions.scopes);
      expect(ctx.localDb.getExtensionState('campus:user-C', ballManifest.id).grantedScopes).toEqual([]);

      // 切换账号后旧账号实例不再满足 scopeKey，敏感调用被拒。
      const inst = ctx.manager.instances.get(ballManifest.id);
      if (!inst) throw new Error('overlay instance missing');
      ctx.manager.registerSdkIpcHandlers();
      const wc = fakeContents(inst.view);
      ctx.setUser('user-A');
      expect(ctx.manager.hasInstanceCapability(inst, 'attendance.punch')).toBe(false);
      await expect(makeInvoker()('orbit:sdk:floating:state', wc))
        .rejects.toThrow('容器实例已销毁');
    } finally {
      ctx.cleanup();
    }
  });

  test('停用关闭运行实例与 local-dir watcher 且不能再次启动，重新启用后恢复', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-extension-grants-local-'));
    const ctx = createTestContext();
    try {
      const localDir = writeLocalApp(tmpRoot, 'local-app', ['user.profile']);
      await ctx.manager.launchLocalDir({ dirPath: localDir, mode: 'workspace' });
      expect(ctx.manager.instances.has('local-app')).toBe(true);
      const firstInstance = ctx.manager.instances.get('local-app');
      if (!firstInstance?.localWatcher) throw new Error('watcher missing');

      const disabled = ctx.manager.setExtensionEnabled('local-app', false);
      expect(disabled).toEqual({ appId: 'local-app', enabled: false, grantedScopes: [] });
      expect(firstInstance.localWatcher).toBeUndefined();
      expect(ctx.manager.instances.has('local-app')).toBe(false);
      await expect(ctx.manager.launchLocalDir({ dirPath: localDir, mode: 'workspace' }))
        .rejects.toThrow('扩展已停用');

      const enabled = ctx.manager.setExtensionEnabled('local-app', true);
      expect(enabled.enabled).toBe(true);
      const restarted = await ctx.manager.launchLocalDir({ dirPath: localDir, mode: 'workspace' });
      expect(restarted.appId).toBe('local-app');
      expect(ctx.manager.instances.get('local-app')?.localWatcher).toBeDefined();

      // 停用悬浮扩展会关闭实例且无法再次启动。
      ctx.manager.close('local-app');
      ctx.localDb.upsertInstalledApp(installedRecord(userData, ballManifest));
      ctx.manager.grantExtensionScopes(ballManifest.id, ballManifest.permissions.scopes);
      ctx.manager.setExtensionEnabled(ballManifest.id, true);
      await ctx.manager.launch({ appId: ballManifest.id });
      ctx.manager.setExtensionEnabled(ballManifest.id, false);
      expect(ctx.manager.instances.has(ballManifest.id)).toBe(false);
      await expect(ctx.manager.launch({ appId: ballManifest.id })).rejects.toThrow('扩展已停用');
      ctx.manager.setExtensionEnabled(ballManifest.id, true);
      await expect(ctx.manager.launch({ appId: ballManifest.id })).resolves.toMatchObject({
        appId: ballManifest.id,
      });
    } finally {
      ctx.cleanup();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('卸载清理授权与启用状态以及应用数据', async () => {
    const ctx = createTestContext();
    try {
      ctx.localDb.upsertInstalledApp(installedRecord(userData, ballManifest));
      ctx.manager.grantExtensionScopes(ballManifest.id, ballManifest.permissions.scopes);
      ctx.localDb.setMiniAppKv('campus:user-A', ballManifest.id, 'state', '"saved"');
      ctx.manager.setExtensionEnabled(ballManifest.id, false);
      expect(ctx.localDb.getExtensionState('campus:user-A', ballManifest.id)).toMatchObject({
        enabled: false,
        grantedScopes: ballManifest.permissions.scopes,
      });

      await ctx.packageManager.uninstall(ballManifest.id);
      expect(ctx.localDb.getExtensionState('campus:user-A', ballManifest.id)).toEqual({
        appId: ballManifest.id,
        enabled: true,
        grantedScopes: [],
      });
      expect(ctx.localDb.getMiniAppKv('campus:user-A', ballManifest.id, 'state')).toBeNull();
      expect(ctx.localDb.getInstalledApp(ballManifest.id)).toBeNull();
      expect(ctx.manager.extensionKnownDisabled(ballManifest.id)).toBe(false);
    } finally {
      ctx.cleanup();
    }
  });

  test('普通工具普通 scope 不受影响；local-dir 即使有授予记录仍被拒绝', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-extension-grants-tool-'));
    const ctx = createTestContext();
    try {
      ctx.localDb.upsertInstalledApp(installedRecord(userData, communityManifest));
      ctx.manager.registerSdkIpcHandlers();
      await ctx.manager.launch({ appId: communityManifest.id });
      const inst = ctx.manager.instances.get(communityManifest.id);
      if (!inst) throw new Error('community instance missing');
      const wc = fakeContents(inst.view);
      const invoke = makeInvoker();
      expect(await invoke('orbit:sdk:user:getCurrent', wc)).toMatchObject({ userId: 'user-A' });
      await invoke('orbit:sdk:storage:set', wc, { key: 'k', value: 1 });
      expect(await invoke('orbit:sdk:storage:get', wc, 'k')).toBe(1);

      const descriptor = deriveRuntimeExtensionDescriptor(communityManifest, 'installed');
      expect(hasExtensionCapability(descriptor, 'user.profile')).toBe(true);
      expect(hasExtensionCapability(descriptor, 'attendance.punch')).toBe(false);

      const localDir = writeLocalApp(tmpRoot, 'local-sensitive', ['user.profile', 'attendance.punch']);
      ctx.localDb.grantAppScopes('campus:user-A', 'local-sensitive', ['attendance.punch']);
      await expect(ctx.manager.launchLocalDir({ dirPath: localDir }))
        .rejects.toThrow('本地开发扩展不支持敏感能力');

      const localDescriptor = deriveExtensionDescriptor(
        OrbitAppManifestSchema.parse({
          schemaVersion: 1,
          id: 'local-overlay',
          name: '本地悬浮',
          version: '1.0.0',
          type: 'miniapp',
          engine: 'web',
          entry: 'index.html',
          window: { defaultMode: 'overlay', supportedModes: ['overlay'], width: 240, height: 240 },
          permissions: { scopes: ['window.overlay'], networkDomains: [] },
        }),
        { trust: 'local', distribution: 'local' },
      );
      expect(authorizeExtensionCapability(localDescriptor, 'window.overlay', ['window.overlay'])).toBe(false);
    } finally {
      ctx.cleanup();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('未验证悬浮挂载与数据库停用偏好下的启动均被拒绝', async () => {
    const ctx = createTestContext();
    try {
      expect(() => ctx.manager.mountBundle({
        manifest: ballManifest,
        source: 'installed',
      })).toThrow('悬浮模式仅限经过验证的独占悬浮扩展');

      ctx.localDb.upsertInstalledApp(installedRecord(userData, communityManifest));
      ctx.localDb.setAppPref('campus:user-A', communityManifest.id, { enabled: false });
      await expect(ctx.manager.launch({ appId: communityManifest.id })).rejects.toThrow('扩展已停用');
      expect(ctx.manager.instances.has(communityManifest.id)).toBe(false);
    } finally {
      ctx.cleanup();
    }
  });

  test('setExtensionGrantedScopes 同步运行实例并在移除悬浮能力后关闭实例', async () => {
    const ctx = createTestContext();
    try {
      ctx.localDb.upsertInstalledApp(installedRecord(userData, ballManifest));
      ctx.manager.grantExtensionScopes(ballManifest.id, ballManifest.permissions.scopes);
      await ctx.manager.launch({ appId: ballManifest.id });
      expect(ctx.manager.instances.has(ballManifest.id)).toBe(true);

      const updated = ctx.manager.setExtensionGrantedScopes(ballManifest.id, [
        'reminders.schedule',
        'attendance.punch',
      ]);
      expect(updated.grantedScopes).toEqual(['reminders.schedule', 'attendance.punch']);
      expect(ctx.manager.instances.has(ballManifest.id)).toBe(false);

      const cleared = ctx.manager.setExtensionGrantedScopes(ballManifest.id, ['attendance.punch']);
      expect(cleared.grantedScopes).toEqual(['attendance.punch']);
    } finally {
      ctx.cleanup();
    }
  });

  test('扩展管理 IPC 校验主窗口来源并读写授权与启停', async () => {
    const ctx = createTestContext();
    try {
      const mainWc = new FakeWebContents();
      Object.assign(state, {
        localDb: ctx.localDb,
        miniAppContainerManager: ctx.manager,
        miniAppPackageManager: ctx.packageManager,
        authService: { getState: () => ({ profile: { subject: 'user-A' } }) },
        windowManager: {
          acceptsMainFrame: (event: { sender?: unknown; senderFrame?: unknown }) =>
            event.sender === mainWc && event.senderFrame === mainWc.mainFrame,
        },
      });
      registerHubIpcHandlers();
      const invoke = makeInvoker();

      expect(await invoke('orbit:hub:getExtensionState', mainWc, ballManifest.id)).toEqual({
        appId: ballManifest.id,
        enabled: true,
        grantedScopes: [],
      });
      expect(await invoke('orbit:hub:grantExtensionScopes', mainWc, {
        appId: ballManifest.id,
        scopes: ['window.overlay'],
      })).toMatchObject({ enabled: true, grantedScopes: ['window.overlay'] });
      expect(await invoke('orbit:hub:revokeExtensionScopes', mainWc, {
        appId: ballManifest.id,
        scopes: ['window.overlay'],
      })).toMatchObject({ grantedScopes: [] });
      expect(await invoke('orbit:hub:setExtensionEnabled', mainWc, {
        appId: ballManifest.id,
        enabled: false,
      })).toMatchObject({ enabled: false });
      expect(await invoke('orbit:hub:setExtensionEnabled', mainWc, {
        appId: ballManifest.id,
        enabled: true,
      })).toMatchObject({ enabled: true });

      expect(await invoke('orbit:hub:setAppPref', mainWc, {
        appId: ballManifest.id,
        patch: { grantedScopes: ['reminders.schedule'] },
      })).toMatchObject({ appId: ballManifest.id, grantedScopes: ['reminders.schedule'] });
      expect(await invoke('orbit:hub:setAppPref', mainWc, {
        appId: ballManifest.id,
        patch: { enabled: false },
      })).toMatchObject({ appId: ballManifest.id, enabled: false });
      expect(await invoke('orbit:hub:setAppPref', mainWc, {
        appId: ballManifest.id,
        patch: { pinned: true },
      })).toMatchObject({ appId: ballManifest.id, pinned: true });

      const otherWc = new FakeWebContents();
      await expect(invoke('orbit:hub:getExtensionState', otherWc, ballManifest.id))
        .rejects.toThrow('扩展管理仅供主窗口使用');
    } finally {
      ctx.cleanup();
    }
  });

  test('桌宠投喂与考勤宿主确认边界保留；撤销授权在确认前拒绝', async () => {
    const ctx = createTestContext();
    const FeedBodySchema = z.object({
      foodId: z.string(),
      requestKey: z.string(),
      expectedCostCoins: z.number(),
    });
    const posts: Array<z.infer<typeof FeedBodySchema>> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/overlay-release')) return Response.json({ sha256: 'a'.repeat(64) });
      if (url.endsWith('/api/v1/bot/pet/profile')) {
        return Response.json({
          profile: { userId: 'user-A', level: 1, satiety: 50 },
          coinBalance: 10,
          foods: [{ id: 'snack', costCoins: 2, name: '饼干' }],
        });
      }
      if (url.endsWith('/api/v1/bot/pet/feed/confirmed')) {
        posts.push(FeedBodySchema.parse(JSON.parse(String(init?.body ?? '{}'))));
        return Response.json({ alreadyProcessed: false, coinBalance: 8 });
      }
      return Response.json({ ok: true });
    };
    globalThis.fetch = mockFetch;
    try {
      ctx.localDb.upsertInstalledApp(installedRecord(userData, petManifest));
      ctx.localDb.upsertInstalledApp(installedRecord(userData, ballManifest));
      ctx.manager.grantExtensionScopes(petManifest.id, petManifest.permissions.scopes);
      ctx.manager.grantExtensionScopes(ballManifest.id, ballManifest.permissions.scopes);
      ctx.manager.registerSdkIpcHandlers();
      await ctx.manager.launch({ appId: petManifest.id });
      await ctx.manager.launch({ appId: ballManifest.id });
      const pet = ctx.manager.instances.get(petManifest.id);
      const ball = ctx.manager.instances.get(ballManifest.id);
      if (!pet || !ball) throw new Error('instances missing');
      const petWc = fakeContents(pet.view);
      const ballWc = fakeContents(ball.view);
      const invoke = makeInvoker();

      dialogResponses.push(0);
      expect(await invoke('orbit:sdk:pet:feed', petWc, 'snack', 'key-cancel', false))
        .toEqual({ status: 'cancelled' });
      expect(posts).toEqual([]);
      expect(dialogCalls).toBe(1);

      dialogResponses.push(1);
      expect(await invoke('orbit:sdk:pet:feed', petWc, 'snack', 'key-1', false))
        .toMatchObject({ status: 'ok' });
      expect(posts).toEqual([{ foodId: 'snack', requestKey: 'key-1', expectedCostCoins: 2 }]);

      dialogResponses.push(0);
      expect(await invoke('orbit:sdk:floating:punch', ballWc, 'checkIn'))
        .toEqual({ ok: false, message: '已取消考勤' });
      expect(ctx.punchCalls()).toBe(0);
      dialogResponses.push(1);
      expect(await invoke('orbit:sdk:floating:punch', ballWc, 'checkIn')).toEqual({ ok: true, message: 'ok' });
      expect(ctx.punchCalls()).toBe(1);

      ctx.manager.revokeExtensionScopes(petManifest.id, ['pet.feed']);
      ctx.manager.revokeExtensionScopes(ballManifest.id, ['attendance.punch']);
      const dialogsBefore = dialogCalls;
      await expect(invoke('orbit:sdk:pet:feed', petWc, 'snack', 'key-2', false))
        .rejects.toThrow('未授权的扩展调用');
      await expect(invoke('orbit:sdk:floating:punch', ballWc, 'checkIn'))
        .rejects.toThrow('未授权的扩展调用');
      expect(dialogCalls).toBe(dialogsBefore);
      expect(posts).toHaveLength(1);
      expect(ctx.punchCalls()).toBe(1);
    } finally {
      ctx.cleanup();
    }
  });
});
