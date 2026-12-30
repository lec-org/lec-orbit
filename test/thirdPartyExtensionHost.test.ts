/**
 * 第三方扩展通用宿主能力集成测试（Step 5）：
 * - 非历史桌宠/悬浮球 ID 的 overlay 扩展经审核摘要校验 + 授权后挂载并调用通用能力；
 * - companion 能力按 descriptor（overlay + pet.feed）开放，不依赖固定 appId；
 * - 撤销授权、停用、卸载即时生效；
 * - 高风险投喂/考勤仍触发宿主确认与幂等键；
 * - 普通工具/小游戏不能获得敏感能力。
 */
import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { WebContentsViewConstructorOptions } from 'electron';
import { OrbitConfigSchema, AuthStateSchema } from '../src/shared/ipc';
import {
  OrbitAppManifestSchema,
  type InstalledMiniAppRecord,
  type MiniAppPermissionScope,
  type OrbitAppManifest,
} from '../src/shared/miniapp';
import type { ContainerManagerDeps } from '../electron/miniapp/containerManager/types';

let nextWcId = 4200;
const ipcHandlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
const dialogResponses: number[] = [];
let dialogCalls = 0;
const overlayCommands: unknown[] = [];
const sessions = new Map<string, FakeSession>();

type ProtocolHandler = (request: Request) => Response | Promise<Response>;
interface FakeSession {
  protocolHandlers: Map<string, ProtocolHandler>;
  setPermissionRequestHandler: (handler: unknown) => void;
  protocol: { handle: (scheme: string, handler: ProtocolHandler) => void };
  webRequest: { onHeadersReceived: (filter: unknown, listener: unknown) => void };
}

class FakeWebContents extends EventEmitter {
  readonly id = nextWcId++;
  destroyed = false;
  mainFrame = { url: 'about:blank' };
  session: FakeSession | undefined;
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
  readonly webContents: FakeWebContents;
  visible = false;
  bounds = { x: 0, y: 0, width: 0, height: 0 };
  constructor(readonly options: WebContentsViewConstructorOptions) {
    this.webContents = new FakeWebContents();
    const partition = options.webPreferences?.partition;
    if (typeof partition === 'string') this.webContents.session = sessionFor(partition);
  }
  setVisible(visible: boolean) { this.visible = visible; }
  setBounds(bounds: { x: number; y: number; width: number; height: number }) { this.bounds = bounds; }
  setBackgroundColor() {}
}

function sessionFor(partition: string): FakeSession {
  let session = sessions.get(partition);
  if (!session) {
    const protocolHandlers = new Map<string, ProtocolHandler>();
    session = {
      protocolHandlers,
      setPermissionRequestHandler: () => {},
      protocol: {
        handle: (scheme: string, handler: ProtocolHandler) => {
          protocolHandlers.set(scheme, handler);
        },
      },
      webRequest: { onHeadersReceived: () => {} },
    };
    sessions.set(partition, session);
  }
  return session;
}

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-third-party-host-'));
const userData = path.join(testRoot, 'userdata');
fs.mkdirSync(userData, { recursive: true });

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
  dialog: {
    showMessageBox: async () => {
      dialogCalls += 1;
      return { response: dialogResponses.shift() ?? 0 };
    },
  },
  Notification: class { static isSupported() { return false; } show() {} },
  nativeTheme: { shouldUseDarkColors: false },
  protocol: { registerSchemesAsPrivileged: () => {} },
  session: { fromPartition: (partition: string) => sessionFor(partition) },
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
    const win = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      contentView: { removeChildView: () => {} },
      destroy(this: EventEmitter) {
        this.emit('closed');
      },
    });
    return {
      win,
      dispatch: (command: unknown) => {
        overlayCommands.push(command);
        return undefined;
      },
    };
  },
}));

const { MiniAppContainerManager, overlayPartition } =
  await import('../electron/miniapp/containerManager');
const { MiniAppPackageManager } = await import('../electron/miniapp/packageManager');
const { LocalDB } = await import('../electron/storage/localDb');
const { resolveOverlaySurfaceConfig } = await import('../electron/miniapp/overlaySurface');
const { deriveExtensionDescriptor } = await import('../src/shared/extension');
const { petHostDocumentCspExtension, petHostSupportsDescriptor } =
  await import('../electron/extensions/petHost');

function overlayManifest(id: string, name: string, scopes: MiniAppPermissionScope[]): OrbitAppManifest {
  return OrbitAppManifestSchema.parse({
    schemaVersion: 1,
    id,
    name,
    version: '1.0.0',
    type: 'miniapp',
    engine: 'web',
    entry: 'index.html',
    window: { defaultMode: 'overlay', supportedModes: ['overlay'], width: 280, height: 260 },
    permissions: { scopes, networkDomains: [] },
  });
}

const commandExtension = overlayManifest(
  'community-overlay-extension',
  '社区考勤提醒扩展',
  ['window.overlay', 'attendance.punch', 'reminders.schedule'],
);
const companionExtension = overlayManifest(
  'community-pet-extension',
  '社区伴随扩展',
  ['window.overlay', 'pet.feed', 'events.bot'],
);
const plainTool = OrbitAppManifestSchema.parse({
  schemaVersion: 1,
  id: 'community-plain-tool',
  name: '社区工具',
  version: '1.0.0',
  type: 'miniapp',
  engine: 'web',
  entry: 'index.html',
  window: { defaultMode: 'workspace', supportedModes: ['sidepanel', 'workspace', 'standalone'] },
  permissions: { scopes: ['user.profile', 'storage.cloud'], networkDomains: [] },
});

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
  root: string;
  manager: InstanceType<typeof MiniAppContainerManager>;
  localDb: InstanceType<typeof LocalDB>;
  packageManager: InstanceType<typeof MiniAppPackageManager>;
  punches: string[];
  setScopeKey(next: string): void;
  cleanup(): void;
}

function createContext(): TestContext {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-third-party-ctx-'));
  const localDb = new LocalDB(root, ':memory:');
  const packageManager = new MiniAppPackageManager(root, localDb, []);
  const punches: string[] = [];
  let scopeKey = 'campus:user-A';
  const legacyConfig = OrbitConfigSchema.parse({});
  const deps: ContainerManagerDeps = {
    packageManager,
    localDb,
    getScopeKey: () => scopeKey,
    getFloatingState: () => ({
      checkedIn: false,
      elapsedSeconds: 0,
      todaySeconds: 0,
      weekSeconds: 0,
      weekTargetSeconds: 3600,
      networkAllowed: true,
      authenticated: true,
      statusLabel: '未打卡',
    }),
    submitPunch: (action) => {
      punches.push(action);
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
    getLegacyConfig: () => legacyConfig,
    notifyPetWalletChanged: () => {},
    rendererEntry: { htmlPath: '/tmp/index.html' },
    onToastRequested: () => {},
  };
  const manager = new MiniAppContainerManager(deps);
  return {
    root,
    manager,
    localDb,
    packageManager,
    punches,
    setScopeKey(next: string) {
      scopeKey = next;
    },
    cleanup() {
      manager.destroyAll();
      localDb.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function fakeWebContents(view: unknown): FakeWebContents {
  if (!(view instanceof FakeWebContentsView)) throw new Error('测试期望伪造的 WebContentsView');
  return view.webContents;
}

async function invoke(wc: FakeWebContents, channel: string, ...args: unknown[]): Promise<unknown> {
  const handler = ipcHandlers.get(channel);
  if (!handler) throw new Error(`missing handler ${channel}`);
  return handler({ sender: wc, senderFrame: wc.mainFrame }, ...args);
}

const FeedRequestSchema = z.object({
  foodId: z.string(),
  requestKey: z.string(),
  expectedCostCoins: z.number(),
});
type FeedRequest = z.infer<typeof FeedRequestSchema>;

function mockOverlayFetch(verifiedIds: string[], posts: FeedRequest[] = []): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    if (url.endsWith('/overlay-release')) {
      const match = /\/api\/v1\/apps\/([^/]+)\/overlay-release$/.exec(url);
      if (match?.[1]) verifiedIds.push(decodeURIComponent(match[1]));
      return Response.json({ sha256: 'a'.repeat(64) });
    }
    if (url.endsWith('/api/v1/bot/pet/profile')) {
      return Response.json({
        profile: { userId: 'user-A', level: 1, satiety: 50 },
        coinBalance: 10,
        foods: [{ id: 'snack', costCoins: 2, name: '饼干' }],
      });
    }
    if (url.endsWith('/api/v1/bot/pet/feed/confirmed')) {
      posts.push(FeedRequestSchema.parse(JSON.parse(String(init?.body))));
      return Response.json({ alreadyProcessed: false, coinBalance: 8 });
    }
    return Response.json({ ok: true });
  };
}

function installScriptPack(): void {
  const pack = path.join(userData, 'pet-packs', 'momo');
  fs.mkdirSync(pack, { recursive: true });
  fs.writeFileSync(path.join(pack, 'pet.json'), JSON.stringify({
    manifestVersion: 1,
    id: 'momo',
    name: '桃桃',
    type: 'sandbox',
    entry: 'index.html',
    states: { idle: 'idle.png' },
  }));
  fs.writeFileSync(path.join(pack, 'index.html'), '<p>ok</p>');
  fs.writeFileSync(path.join(pack, 'idle.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
}

const originalFetch = globalThis.fetch;

beforeEach(() => {
  ipcHandlers.clear();
  dialogResponses.length = 0;
  dialogCalls = 0;
  overlayCommands.length = 0;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  fs.rmSync(testRoot, { recursive: true, force: true });
});

describe('第三方扩展通用宿主能力', () => {
  test('非历史 overlay 扩展经审核校验与授权后挂载，并可调用考勤/提醒/悬浮命令', async () => {
    const ctx = createContext();
    const verifiedIds: string[] = [];
    globalThis.fetch = mockOverlayFetch(verifiedIds);
    try {
      ctx.localDb.upsertInstalledApp(installedRecord(ctx.root, commandExtension));
      ctx.manager.registerSdkIpcHandlers();
      await expect(ctx.manager.launch({ appId: commandExtension.id }))
        .rejects.toThrow('无权申请敏感能力');
      expect(ctx.manager.instances.has(commandExtension.id)).toBe(false);

      ctx.manager.grantExtensionScopes(commandExtension.id, ['window.overlay']);
      await expect(ctx.manager.launch({ appId: commandExtension.id }))
        .rejects.toThrow('attendance.punch');

      ctx.manager.grantExtensionScopes(commandExtension.id, commandExtension.permissions.scopes);
      const state = await ctx.manager.launch({ appId: commandExtension.id });
      expect(state.mode).toBe('overlay');
      expect(verifiedIds.length).toBeGreaterThan(0);
      expect(verifiedIds.every((id) => id === 'community-overlay-extension')).toBe(true);
      const inst = ctx.manager.instances.get(commandExtension.id);
      if (!inst) throw new Error('instance missing');
      expect(resolveOverlaySurfaceConfig(inst.extension)).toEqual({
        surface: 'overlay',
        width: commandExtension.window.width,
        height: commandExtension.window.height,
      });
      const wc = fakeWebContents(inst.view);
      expect(await invoke(wc, 'orbit:sdk:floating:state')).toMatchObject({ checkedIn: false });
      await invoke(wc, 'orbit:sdk:overlay', { action: 'snapToEdge' });
      expect(overlayCommands).toEqual([{ action: 'snapToEdge' }]);
      await invoke(wc, 'orbit:sdk:reminders:schedule', {
        id: 'water',
        intervalMinutes: 45,
        title: '该喝水啦',
      });
      await invoke(wc, 'orbit:sdk:reminders:cancel', 'water');
      dialogResponses.push(1);
      expect(await invoke(wc, 'orbit:sdk:floating:punch', 'checkIn'))
        .toEqual({ ok: true, message: 'ok' });
      expect(ctx.punches).toEqual(['checkIn']);
    } finally {
      ctx.cleanup();
    }
  });

  test('第三方 companion 扩展按 descriptor 开放 orbit-pet 资源与 CSP，撤销后即时失效', async () => {
    installScriptPack();
    const ctx = createContext();
    globalThis.fetch = mockOverlayFetch([]);
    try {
      ctx.localDb.upsertInstalledApp(installedRecord(ctx.root, companionExtension));
      ctx.manager.grantExtensionScopes(companionExtension.id, companionExtension.permissions.scopes);
      ctx.manager.registerSdkIpcHandlers();
      await ctx.manager.launch({ appId: companionExtension.id });
      const inst = ctx.manager.instances.get(companionExtension.id);
      if (!inst) throw new Error('instance missing');
      const wc = fakeWebContents(inst.view);
      const session = sessionFor(overlayPartition(companionExtension.id, 'campus:user-A'));
      expect(session.protocolHandlers.has('orbit-pet')).toBe(true);
      const documentHandler = session.protocolHandlers.get('orbit-app');
      if (!documentHandler) throw new Error('missing orbit-app protocol');
      const firstDocument = await documentHandler(
        new Request(`orbit-app://${companionExtension.id}/index.html`),
      );
      expect(firstDocument.status).toBe(200);
      expect(firstDocument.headers.get('content-security-policy')).toContain('frame-src orbit-pet://pack');
      await firstDocument.text();

      const petProtocol = session.protocolHandlers.get('orbit-pet');
      if (!petProtocol) throw new Error('missing orbit-pet protocol');
      expect((await petProtocol(new Request('orbit-pet://pack/momo/index.html'))).status).toBe(403);
      dialogResponses.push(1);
      expect(await invoke(wc, 'orbit:sdk:pet:script', 'momo')).toEqual({
        id: 'momo',
        name: '桃桃',
        entryUrl: 'orbit-pet://pack/momo/index.html?rev=session',
      });
      const asset = await petProtocol(new Request('orbit-pet://pack/momo/index.html?rev=session'));
      expect(asset.status).toBe(200);
      expect(asset.headers.get('content-security-policy')).toContain('script-src orbit-pet://pack/momo/');
      expect(await asset.text()).toBe('<p>ok</p>');

      const descriptor = deriveExtensionDescriptor(companionExtension, {
        trust: 'public',
        distribution: 'workshop',
      });
      expect(petHostSupportsDescriptor(descriptor)).toBe(false);
      expect(petHostDocumentCspExtension(descriptor)).toBeUndefined();
      expect(petHostSupportsDescriptor(descriptor, ['pet.feed'])).toBe(true);
      expect(petHostDocumentCspExtension(descriptor, ['pet.feed'])).toContain('frame-src orbit-pet://pack');

      ctx.manager.revokeExtensionScopes(companionExtension.id, ['pet.feed']);
      await expect(invoke(wc, 'orbit:sdk:pet:profile')).rejects.toThrow('未授权的扩展调用');
      expect((await petProtocol(new Request('orbit-pet://pack/momo/index.html?rev=session'))).status).toBe(403);
      const afterRevoke = await documentHandler(
        new Request(`orbit-app://${companionExtension.id}/index.html`),
      );
      expect(afterRevoke.headers.get('content-security-policy')).not.toContain('orbit-pet');
      await afterRevoke.text();
    } finally {
      ctx.cleanup();
    }
  });

  test('账号 scope 变化后协议请求不再携带原账号授权生成的 CSP', async () => {
    installScriptPack();
    const ctx = createContext();
    globalThis.fetch = mockOverlayFetch([]);
    try {
      ctx.localDb.upsertInstalledApp(installedRecord(ctx.root, companionExtension));
      ctx.manager.grantExtensionScopes(companionExtension.id, companionExtension.permissions.scopes);
      await ctx.manager.launch({ appId: companionExtension.id });
      const session = sessionFor(overlayPartition(companionExtension.id, 'campus:user-A'));
      const handler = session.protocolHandlers.get('orbit-app');
      if (!handler) throw new Error('missing orbit-app protocol');
      ctx.setScopeKey('campus:user-B');
      const response = await handler(
        new Request(`orbit-app://${companionExtension.id}/index.html`),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('content-security-policy')).not.toContain('orbit-pet');
      await response.text();
    } finally {
      ctx.cleanup();
    }
  });

  test('撤销授权、停用、卸载对第三方扩展运行实例即时生效', async () => {
    const ctx = createContext();
    globalThis.fetch = mockOverlayFetch([]);
    try {
      ctx.localDb.upsertInstalledApp(installedRecord(ctx.root, commandExtension));
      ctx.manager.grantExtensionScopes(commandExtension.id, commandExtension.permissions.scopes);
      ctx.manager.registerSdkIpcHandlers();
      await ctx.manager.launch({ appId: commandExtension.id });
      const inst = ctx.manager.instances.get(commandExtension.id);
      if (!inst) throw new Error('instance missing');
      const wc = fakeWebContents(inst.view);
      expect(await invoke(wc, 'orbit:sdk:floating:state')).toMatchObject({ checkedIn: false });

      ctx.manager.revokeExtensionScopes(commandExtension.id, ['attendance.punch']);
      await expect(invoke(wc, 'orbit:sdk:floating:state')).rejects.toThrow('未授权的扩展调用');
      await invoke(wc, 'orbit:sdk:reminders:schedule', {
        id: 'water',
        intervalMinutes: 45,
        title: '该喝水啦',
      });

      ctx.manager.revokeExtensionScopes(commandExtension.id, ['window.overlay']);
      expect(ctx.manager.instances.has(commandExtension.id)).toBe(false);
      await expect(invoke(wc, 'orbit:sdk:overlay', { action: 'snapToEdge' })).rejects.toThrow();

      ctx.manager.grantExtensionScopes(commandExtension.id, commandExtension.permissions.scopes);
      await ctx.manager.launch({ appId: commandExtension.id });
      expect(ctx.manager.instances.has(commandExtension.id)).toBe(true);
      ctx.manager.setExtensionEnabled(commandExtension.id, false);
      expect(ctx.manager.instances.has(commandExtension.id)).toBe(false);
      await expect(ctx.manager.launch({ appId: commandExtension.id })).rejects.toThrow('扩展已停用');
      ctx.manager.setExtensionEnabled(commandExtension.id, true);
      await ctx.manager.launch({ appId: commandExtension.id });
      expect(ctx.manager.instances.has(commandExtension.id)).toBe(true);

      ctx.manager.close(commandExtension.id);
      await ctx.packageManager.uninstall(commandExtension.id);
      expect(ctx.localDb.getExtensionState('campus:user-A', commandExtension.id)).toEqual({
        appId: commandExtension.id,
        enabled: true,
        grantedScopes: [],
      });
      expect(ctx.localDb.getInstalledApp(commandExtension.id)).toBeNull();
      expect(ctx.manager.extensionKnownDisabled(commandExtension.id)).toBe(false);
    } finally {
      ctx.cleanup();
    }
  });

  test('第三方扩展的高风险投喂/考勤仍由宿主确认并保留幂等键', async () => {
    const ctx = createContext();
    const posts: FeedRequest[] = [];
    globalThis.fetch = mockOverlayFetch([], posts);
    try {
      ctx.localDb.upsertInstalledApp(installedRecord(ctx.root, companionExtension));
      ctx.localDb.upsertInstalledApp(installedRecord(ctx.root, commandExtension));
      ctx.manager.grantExtensionScopes(companionExtension.id, companionExtension.permissions.scopes);
      ctx.manager.grantExtensionScopes(commandExtension.id, commandExtension.permissions.scopes);
      ctx.manager.registerSdkIpcHandlers();
      await ctx.manager.launch({ appId: companionExtension.id });
      await ctx.manager.launch({ appId: commandExtension.id });
      const petInst = ctx.manager.instances.get(companionExtension.id);
      const commandInst = ctx.manager.instances.get(commandExtension.id);
      if (!petInst || !commandInst) throw new Error('instances missing');
      const petWc = fakeWebContents(petInst.view);
      const commandWc = fakeWebContents(commandInst.view);

      dialogResponses.push(0);
      expect(await invoke(petWc, 'orbit:sdk:pet:feed', 'snack', 'third-key-1', false))
        .toEqual({ status: 'cancelled' });
      expect(posts).toEqual([]);
      expect(dialogCalls).toBe(1);

      dialogResponses.push(1);
      expect(await invoke(petWc, 'orbit:sdk:pet:feed', 'snack', 'third-key-1', false))
        .toMatchObject({ status: 'ok' });
      expect(posts).toEqual([{ foodId: 'snack', requestKey: 'third-key-1', expectedCostCoins: 2 }]);
      dialogResponses.push(1);
      expect(await invoke(petWc, 'orbit:sdk:pet:feed', 'snack', 'third-key-1', true))
        .toMatchObject({ status: 'ok' });
      expect(posts[1]).toEqual({ foodId: 'snack', requestKey: 'third-key-1', expectedCostCoins: 2 });
      expect(dialogCalls).toBe(3);

      dialogResponses.push(0);
      expect(await invoke(commandWc, 'orbit:sdk:floating:punch', 'checkIn'))
        .toEqual({ ok: false, message: '已取消考勤' });
      expect(ctx.punches).toEqual([]);
      dialogResponses.push(1);
      expect(await invoke(commandWc, 'orbit:sdk:floating:punch', 'checkIn'))
        .toEqual({ ok: true, message: 'ok' });
      expect(ctx.punches).toEqual(['checkIn']);
      expect(dialogCalls).toBe(5);
    } finally {
      ctx.cleanup();
    }
  });

  test('普通工具与小游戏不能获得敏感能力或 companion 宿主能力', async () => {
    const ctx = createContext();
    try {
      const sensitiveTool = OrbitAppManifestSchema.parse({
        ...plainTool,
        id: 'community-tool-sensitive',
        permissions: { scopes: ['user.profile', 'attendance.punch'], networkDomains: [] },
      });
      const sensitiveGame = OrbitAppManifestSchema.parse({
        ...plainTool,
        id: 'community-game-sensitive',
        type: 'minigame',
        engine: 'web',
        permissions: { scopes: ['pet.feed'], networkDomains: [] },
      });
      for (const manifest of [sensitiveTool, sensitiveGame]) {
        ctx.localDb.upsertInstalledApp(installedRecord(ctx.root, manifest));
        ctx.manager.grantExtensionScopes(manifest.id, manifest.permissions.scopes);
        await expect(ctx.manager.launch({ appId: manifest.id }))
          .rejects.toThrow('无权申请敏感能力');
        expect(ctx.manager.instances.has(manifest.id)).toBe(false);
      }

      const nonOverlayCompanion = deriveExtensionDescriptor(
        OrbitAppManifestSchema.parse({
          ...companionExtension,
          id: 'community-workspace-pet',
          window: { defaultMode: 'workspace', supportedModes: ['workspace'] },
          permissions: { scopes: ['pet.feed'], networkDomains: [] },
        }),
        { trust: 'public', distribution: 'workshop' },
      );
      expect(petHostSupportsDescriptor(nonOverlayCompanion, ['pet.feed'])).toBe(false);
      expect(petHostDocumentCspExtension(nonOverlayCompanion, ['pet.feed'])).toBeUndefined();

      ctx.localDb.upsertInstalledApp(installedRecord(ctx.root, plainTool));
      ctx.manager.registerSdkIpcHandlers();
      await ctx.manager.launch({ appId: plainTool.id });
      const tool = ctx.manager.instances.get(plainTool.id);
      if (!tool) throw new Error('tool instance missing');
      expect(tool.overlayDispatch).toBeUndefined();
      const toolSession = sessionFor(`persist:orbit-app-${plainTool.id}`);
      expect(toolSession.protocolHandlers.has('orbit-pet')).toBe(false);
      const documentHandler = toolSession.protocolHandlers.get('orbit-app');
      if (!documentHandler) throw new Error('missing orbit-app protocol');
      const document = await documentHandler(
        new Request(`orbit-app://${plainTool.id}/index.html`),
      );
      expect(document.headers.get('content-security-policy')).not.toContain('orbit-pet');
      await document.text();
      const toolWc = fakeWebContents(tool.view);
      await expect(invoke(toolWc, 'orbit:sdk:floating:state'))
        .rejects.toThrow('未授权的扩展调用');
      await expect(invoke(toolWc, 'orbit:sdk:reminders:schedule', {
        id: 'water',
        intervalMinutes: 45,
        title: '该喝水啦',
      })).rejects.toThrow('未授权的扩展调用');
      await expect(invoke(toolWc, 'orbit:sdk:pet:profile'))
        .rejects.toThrow('未授权的扩展调用');
    } finally {
      ctx.cleanup();
    }
  });
});
