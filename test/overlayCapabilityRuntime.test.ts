/**
 * 通用悬浮运行时能力授权集成测试：
 * - 非 overlay / 未声明敏感 scope 的小程序调用 attendance / reminders 能力被拒绝；
 * - overlay 扩展经 descriptor 策略授权可调用既有能力；
 * - 非 overlay 安装包申请敏感 scope 在挂载阶段被拒绝。
 */
import { afterAll, describe, expect, mock, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WebContentsViewConstructorOptions } from 'electron';
import { OrbitConfigSchema, AuthStateSchema } from '../src/shared/ipc';
import { OrbitAppManifestSchema, type InstalledMiniAppRecord, type OrbitAppManifest } from '../src/shared/miniapp';
import type { ContainerManagerDeps } from '../electron/miniapp/containerManager/types';

let nextWcId = 900;
const ipcHandlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
const overlayContents: FakeWebContents[] = [];
const dialogResponses: number[] = [];

class FakeWebContents extends EventEmitter {
  readonly id = nextWcId++;
  destroyed = false;
  mainFrame = { url: 'about:blank' };
  isDestroyed() { return this.destroyed; }
  isCrashed() { return false; }
  close() { this.destroyed = true; }
  reloadIgnoringCache() {}
  openDevTools() {}
  stop() {}
  setWindowOpenHandler() {}
  sent: Array<{ channel: string; args: unknown[] }> = [];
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

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-overlay-capability-'));

mock.module('electron', () => ({
  app: { getPath: () => userData, getVersion: () => '0.2.11-test' },
  BrowserWindow: class {},
  WebContentsView: FakeWebContentsView,
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      ipcHandlers.set(channel, handler);
    },
  },
  clipboard: { writeText: () => {} },
  dialog: { showMessageBox: async () => ({ response: dialogResponses.shift() ?? 0 }) },
  Notification: class { static isSupported() { return false; } show() {} },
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
  screen: {
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    on: () => {},
    off: () => {},
  },
}));

mock.module('../electron/miniapp/overlay', () => ({
  createOverlay: (view: FakeWebContentsView) => {
    overlayContents.push(view.webContents);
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
const { resolveOverlaySurfaceConfig } = await import('../electron/miniapp/overlaySurface');

const ballManifest = OrbitAppManifestSchema.parse(
  JSON.parse(
    fs.readFileSync(
      path.resolve(import.meta.dir, '..', 'example-extensions', 'floating-ball', 'orbit.manifest.json'),
      'utf8',
    ),
  ),
);

const communityManifest = OrbitAppManifestSchema.parse({
  schemaVersion: 1,
  id: 'community-tool',
  name: '社区工具',
  version: '1.0.0',
  type: 'miniapp',
  engine: 'web',
  entry: 'index.html',
  window: { defaultMode: 'workspace', supportedModes: ['sidepanel', 'workspace', 'standalone'] },
  permissions: { scopes: ['user.profile', 'storage.cloud'], networkDomains: [] },
});

function installedRecord(manifest: OrbitAppManifest): InstalledMiniAppRecord {
  const installDir = path.join(userData, 'installs', manifest.id);
  fs.mkdirSync(installDir, { recursive: true });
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

function createManager(packageManager: InstanceType<typeof MiniAppPackageManager>, localDb: InstanceType<typeof LocalDB>) {
  let refreshes = 0;
  const toasts: Parameters<ContainerManagerDeps['onToastRequested']>[0][] = [];
  const deps: ContainerManagerDeps = {
    packageManager,
    localDb,
    getScopeKey: () => 'scope-test',
    getFloatingState: () => ({
      checkedIn: false,
      elapsedSeconds: 0,
      todaySeconds: 0,
      weekTargetSeconds: 3600,
      networkAllowed: true,
      authenticated: true,
      statusLabel: '未打卡',
    }),
    submitPunch: (action) => {
      if (action === 'refresh') refreshes += 1;
      return { ok: true, message: 'ok' };
    },
    getAuthState: () => AuthStateSchema.parse({
      authenticated: true,
      profile: { issuer: 'https://sso.test', subject: 'user-A' },
      isStudioMember: true,
      isAdmin: false,
    }),
    getOrbitApiToken: async () => 'token-A',
    getMainWindow: () => null,
    showMainWindow: () => {},
    mainPreloadPath: '/tmp/main-preload.js',
    miniAppPreloadPath: '/tmp/miniapp-preload.js',
    getLegacyConfig: () => OrbitConfigSchema.parse({}),
    notifyPetWalletChanged: () => {},
    rendererEntry: { htmlPath: '/tmp/index.html' },
    onToastRequested: (toast) => {
      toasts.push(toast);
    },
  };
  const manager = new MiniAppContainerManager(deps);
  return { manager, refreshes: () => refreshes, toasts };
}

const originalFetch = globalThis.fetch;

afterAll(() => {
  globalThis.fetch = originalFetch;
  fs.rmSync(userData, { recursive: true, force: true });
});

describe('通用悬浮运行时能力授权', () => {
  test('非 overlay 安装包申请敏感 scope 在挂载阶段被拒绝', async () => {
    const packageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-overlay-pkg-'));
    const localDb = new LocalDB(packageDir, ':memory:');
    const packageManager = new MiniAppPackageManager(packageDir, localDb, []);
    try {
      const sensitiveScopes: Array<'attendance.punch' | 'reminders.schedule'> = [
        'attendance.punch',
        'reminders.schedule',
      ];
      for (const scope of sensitiveScopes) {
        const manifest = OrbitAppManifestSchema.parse({
          ...communityManifest,
          id: `community-${scope.replace('.', '-')}`,
          permissions: { scopes: ['user.profile', scope], networkDomains: [] },
        });
        localDb.upsertInstalledApp(installedRecord(manifest));
        const { manager } = createManager(packageManager, localDb);
        await expect(manager.launch({ appId: manifest.id })).rejects.toThrow('无权申请敏感能力');
        await expect(manager.launch({ appId: manifest.id })).rejects.toThrow(scope);
        manager.destroyAll();
      }
    } finally {
      localDb.close();
      fs.rmSync(packageDir, { recursive: true, force: true });
    }
  });

  test('非 overlay miniapp 调用能力被拒绝，overlay 扩展经 descriptor 授权可调用', async () => {
    const packageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-overlay-pkg-'));
    const localDb = new LocalDB(packageDir, ':memory:');
    const packageManager = new MiniAppPackageManager(packageDir, localDb, []);
    const { manager, refreshes } = createManager(packageManager, localDb);
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/overlay-release')) {
        return Response.json({ sha256: 'a'.repeat(64) });
      }
      return Response.json({ ok: true });
    };
    globalThis.fetch = mockFetch;

    try {
      localDb.upsertInstalledApp(installedRecord(communityManifest));
      localDb.upsertInstalledApp(installedRecord(ballManifest));
      manager.grantExtensionScopes(ballManifest.id, ballManifest.permissions.scopes);
      manager.registerSdkIpcHandlers();
      await manager.launch({ appId: 'community-tool' });
      const community = manager.instances.get('community-tool');
      if (!community) throw new Error('community instance missing');
      const communityWc = community.view.webContents;
      const eventFor = (wc: { mainFrame: unknown }) => ({
        sender: wc,
        senderFrame: wc.mainFrame,
      });
      const invoke = async (channel: string, wc: { mainFrame: unknown }, ...args: unknown[]) => {
        const handler = ipcHandlers.get(channel);
        if (!handler) throw new Error(`missing handler ${channel}`);
        return handler(eventFor(wc), ...args);
      };

      await expect(invoke('orbit:sdk:floating:state', communityWc))
        .rejects.toThrow('未授权的扩展调用');
      await expect(invoke('orbit:sdk:reminders:schedule', communityWc, {
        id: 'water',
        intervalMinutes: 45,
        title: '该喝水啦',
      })).rejects.toThrow('未授权的扩展调用');
      await expect(invoke('orbit:sdk:reminders:cancel', communityWc, 'water'))
        .rejects.toThrow('未授权的扩展调用');
      await expect(invoke('orbit:sdk:overlay', communityWc, { action: 'snapToEdge' }))
        .rejects.toThrow('未授权的悬浮窗口调用');

      const launched = await manager.launch({ appId: ballManifest.id });
      expect(launched.mode).toBe('overlay');
      const ball = manager.instances.get(ballManifest.id);
      if (!ball) throw new Error('floating instance missing');
      const ballWc = ball.view.webContents;
      expect(resolveOverlaySurfaceConfig(ball.extension)).toEqual({
        surface: 'overlay',
        width: ballManifest.window.width,
        height: ballManifest.window.height,
      });

      expect(await invoke('orbit:sdk:floating:state', ballWc)).toMatchObject({
        checkedIn: false,
        statusLabel: '未打卡',
      });
      expect(await invoke('orbit:sdk:floating:refresh', ballWc)).toMatchObject({
        statusLabel: '未打卡',
      });
      expect(refreshes()).toBe(1);
      await invoke('orbit:sdk:reminders:schedule', ballWc, {
        id: 'water',
        intervalMinutes: 45,
        title: '该喝水啦',
      });
      await invoke('orbit:sdk:reminders:cancel', ballWc, 'water');
      expect(overlayContents).toHaveLength(1);

      manager.broadcastFloatingState({ checkedIn: true, elapsedSeconds: 12, todaySeconds: 12, statusLabel: '已打卡' });
      expect(ballWc.sent.some((item) => item.channel === 'orbit:sdk:event:floating')).toBe(true);

      dialogResponses.push(1);
      const legacy = await invoke('orbit:sdk:floating:legacy', ballWc);
      expect(legacy).toHaveProperty('goal');

      const wrongFrameEvent = { sender: ballWc, senderFrame: { url: 'https://evil.test' } };
      const closeHandler = ipcHandlers.get('orbit:sdk:overlay:close');
      const overlayHandler = ipcHandlers.get('orbit:sdk:overlay');
      if (!closeHandler || !overlayHandler) throw new Error('missing overlay sdk handlers');
      expect(() => closeHandler(wrongFrameEvent)).toThrow('无权关闭悬浮窗口');
      expect(() => overlayHandler(wrongFrameEvent, { action: 'snapToEdge' })).toThrow('未授权的悬浮窗口调用');
    } finally {
      manager.destroyAll();
      localDb.close();
      fs.rmSync(packageDir, { recursive: true, force: true });
    }
  });

  test('提醒存档损坏时通过宿主通用 toast 提示', async () => {
    const packageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-overlay-pkg-'));
    const localDb = new LocalDB(packageDir, ':memory:');
    const packageManager = new MiniAppPackageManager(packageDir, localDb, []);
    const { manager, toasts } = createManager(packageManager, localDb);
    const reminderDir = path.join(userData, 'miniapp-reminders');
    try {
      fs.mkdirSync(reminderDir, { recursive: true });
      const key = createHash('sha256').update('user-A').digest('hex');
      fs.writeFileSync(path.join(reminderDir, `${key}.json`), '[{');
      manager.reminders.start();
      manager.reminders.stop();
      expect(toasts).toHaveLength(1);
      expect(toasts[0]).toMatchObject({ appId: 'orbit', appName: 'Orbit', tone: 'warning' });
      expect(toasts[0]?.message).toContain('本地提醒存档损坏');
    } finally {
      manager.destroyAll();
      localDb.close();
      fs.rmSync(packageDir, { recursive: true, force: true });
      fs.rmSync(reminderDir, { recursive: true, force: true });
    }
  });

  test('远程安装失败且缺少清单时不再回退到 appId 白名单判断提醒能力', async () => {
    const packageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-overlay-pkg-'));
    const localDb = new LocalDB(packageDir, ':memory:');
    const packageManager = new MiniAppPackageManager(packageDir, localDb, []);
    const { manager } = createManager(packageManager, localDb);
    try {
      spyOn(packageManager, 'ensureRemoteInstalled').mockRejectedValue(new Error('安装失败'));
      await expect(manager.prepareRemoteBundle({
        appId: communityManifest.id,
        remoteBundle: {
          version: '1.0.0',
          bundleUrl: 'https://example.test/community-tool.zip',
          bundleSha256: 'a'.repeat(64),
        },
      })).rejects.toThrow('安装失败');
    } finally {
      manager.destroyAll();
      localDb.close();
      fs.rmSync(packageDir, { recursive: true, force: true });
    }
  });
});

test('prepareRemoteBundle 校验悬浮扩展声明、版本与上架摘要', async () => {
  const packageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-overlay-pkg-'));
  const localDb = new LocalDB(packageDir, ':memory:');
  const packageManager = new MiniAppPackageManager(packageDir, localDb, []);
  const { manager } = createManager(packageManager, localDb);
  const digest = 'a'.repeat(64);
  const signal = new AbortController().signal;
  const overlayV2 = OrbitAppManifestSchema.parse({
    ...ballManifest,
    id: 'remote-overlay-branch',
    version: '2.0.0',
  });
  const overlayV3 = OrbitAppManifestSchema.parse({ ...overlayV2, version: '3.0.0' });
  const nonOverlay = OrbitAppManifestSchema.parse({
    ...communityManifest,
    id: 'remote-tool-branch',
    version: '1.0.0',
  });
  const ensure = spyOn(packageManager, 'ensureRemoteInstalled');
  const previousFetch = globalThis.fetch;
  const mockFetch: typeof fetch = async (input) => {
    if (String(input).endsWith('/overlay-release')) return Response.json({ sha256: digest });
    return Response.json({ ok: true });
  };
  globalThis.fetch = mockFetch;
  try {
    ensure.mockImplementationOnce(async (params) => {
      if (!params.verifyOverlay) throw new Error('missing verifyOverlay');
      await params.verifyOverlay(nonOverlay, digest, signal);
      return installedRecord(nonOverlay);
    });
    const tool = await manager.prepareRemoteBundle({
      appId: nonOverlay.id,
      remoteBundle: {
        version: nonOverlay.version,
        bundleUrl: 'https://example.test/tool.zip',
        bundleSha256: digest,
        manifest: nonOverlay,
      },
    });
    expect(tool?.appId).toBe(nonOverlay.id);

    ensure.mockImplementationOnce(async (params) => {
      if (!params.verifyOverlay) throw new Error('missing verifyOverlay');
      await params.verifyOverlay(nonOverlay, digest, signal);
      return installedRecord(nonOverlay);
    });
    await expect(manager.prepareRemoteBundle({
      appId: overlayV2.id,
      remoteBundle: {
        version: overlayV2.version,
        bundleUrl: 'https://example.test/overlay.zip',
        bundleSha256: digest,
        manifest: overlayV2,
      },
    })).rejects.toThrow('应用清单与上架版本不一致');

    ensure.mockImplementationOnce(async (params) => {
      if (!params.verifyOverlay) throw new Error('missing verifyOverlay');
      await params.verifyOverlay(overlayV3, digest, signal);
      return installedRecord(overlayV3);
    });
    await expect(manager.prepareRemoteBundle({
      appId: overlayV2.id,
      remoteBundle: {
        version: overlayV2.version,
        bundleUrl: 'https://example.test/overlay.zip',
        bundleSha256: digest,
        manifest: overlayV2,
      },
    })).rejects.toThrow('应用清单与上架版本不一致');

    ensure.mockImplementationOnce(async (params) => {
      if (!params.verifyOverlay) throw new Error('missing verifyOverlay');
      await params.verifyOverlay(overlayV2, digest, signal);
      return installedRecord(overlayV2);
    });
    const overlay = await manager.prepareRemoteBundle({
      appId: overlayV2.id,
      remoteBundle: {
        version: overlayV2.version,
        bundleUrl: 'https://example.test/overlay.zip',
        bundleSha256: digest,
        manifest: overlayV2,
      },
    });
    expect(overlay?.appId).toBe(overlayV2.id);
  } finally {
    globalThis.fetch = previousFetch;
    manager.destroyAll();
    localDb.close();
    fs.rmSync(packageDir, { recursive: true, force: true });
  }
});
