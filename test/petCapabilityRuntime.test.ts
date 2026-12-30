/**
 * 桌宠宿主能力边界集成测试：
 * - 桌宠通过 descriptor 授权挂载，仅其分区开放 orbit-pet 协议与 CSP；
 * - pet.feed / events.bot 仅声明对应能力的 overlay 扩展可用，普通/本地/公开扩展与悬浮球不能越界；
 * - 脚本包、旧版皮肤与 Bot 消息保留宿主确认、导航校验和加载重置；
 * - 投喂保留确认弹窗、幂等键、并发防重放与窗口/账号归属校验。
 */
import { afterAll, describe, expect, mock, test } from 'bun:test';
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

let nextWcId = 1500;
const ipcHandlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
const dialogResponses: number[] = [];
let dialogCalls = 0;
const registeredSchemes: unknown[] = [];

type ProtocolHandler = (request: Request) => Response | Promise<Response>;
interface FakeSession {
  protocolHandlers: Map<string, ProtocolHandler>;
  setPermissionRequestHandler: (handler: unknown) => void;
  protocol: { handle: (scheme: string, handler: ProtocolHandler) => void };
  webRequest: { onHeadersReceived: (filter: unknown, listener: unknown) => void };
}
const sessions = new Map<string, FakeSession>();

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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-pet-capability-'));
const userData = path.join(root, 'userdata');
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
  protocol: {
    registerSchemesAsPrivileged: (schemes: unknown) => {
      registeredSchemes.push(schemes);
    },
  },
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
    return { win, dispatch: () => undefined };
  },
}));

const { MiniAppContainerManager, overlayPartition, registerMiniAppProtocolScheme } =
  await import('../electron/miniapp/containerManager');
const { MiniAppPackageManager } = await import('../electron/miniapp/packageManager');
const { LocalDB } = await import('../electron/storage/localDb');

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
  version: '1.0.0',
  type: 'miniapp',
  engine: 'web',
  entry: 'index.html',
  window: { defaultMode: 'workspace', supportedModes: ['sidepanel', 'workspace', 'standalone'] },
  permissions: { scopes: ['user.profile', 'storage.cloud'], networkDomains: [] },
});

function installedRecord(manifest: OrbitAppManifest): InstalledMiniAppRecord {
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

const FeedRequestSchema = z.object({
  foodId: z.string(),
  requestKey: z.string(),
  expectedCostCoins: z.number(),
});
type FeedRequest = z.infer<typeof FeedRequestSchema>;

function mockFetch(options: {
  profileBalance?: () => number;
  feedResponse?: (body: FeedRequest) => Response | Promise<Response>;
  posts?: Array<FeedRequest>;
} = {}): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    if (url.endsWith('/overlay-release')) return Response.json({ sha256: 'a'.repeat(64) });
    if (url.endsWith('/api/v1/bot/pet/profile')) {
      return Response.json({
        profile: { userId: 'user-A', level: 1, satiety: 50 },
        coinBalance: options.profileBalance?.() ?? 10,
        foods: [{ id: 'snack', costCoins: 2, name: '饼干' }],
      });
    }
    if (url.endsWith('/api/v1/bot/pet/feed/confirmed')) {
      const body = FeedRequestSchema.parse(JSON.parse(String(init?.body)));
      options.posts?.push(body);
      if (options.feedResponse) return options.feedResponse(body);
      return Response.json({ alreadyProcessed: false, coinBalance: 8 });
    }
    return Response.json({ ok: true });
  };
}

function requireFakeWebContents(view: { webContents: unknown }): FakeWebContents {
  const contents = view.webContents;
  if (!(contents instanceof FakeWebContents)) throw new Error('测试期望伪造的 WebContents');
  return contents;
}

function createManager(
  packageManager: InstanceType<typeof MiniAppPackageManager>,
  localDb: InstanceType<typeof LocalDB>,
  options: {
    notifyPetWalletChanged?: () => void;
    getUserId?: () => string | null;
  } = {},
) {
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
    submitPunch: () => ({ ok: true, message: 'ok' }),
    getAuthState: () => AuthStateSchema.parse({
      authenticated: true,
      profile: { issuer: 'https://sso.test', subject: options.getUserId?.() ?? 'user-A' },
      isStudioMember: true,
      isAdmin: false,
    }),
    getOrbitApiToken: async () => 'token-A',
    getMainWindow: () => null,
    showMainWindow: () => {},
    mainPreloadPath: '/tmp/main-preload.js',
    miniAppPreloadPath: '/tmp/miniapp-preload.js',
    getLegacyConfig: () => OrbitConfigSchema.parse({ desktopPetPackId: 'momo' }),
    notifyPetWalletChanged: options.notifyPetWalletChanged ?? (() => {}),
    rendererEntry: { htmlPath: '/tmp/index.html' },
    onToastRequested: () => {},
  };
  return new MiniAppContainerManager(deps);
}

function eventFor(wc: FakeWebContents) {
  return { sender: wc, senderFrame: wc.mainFrame };
}

async function invoke(
  wc: FakeWebContents,
  channel: string,
  ...args: unknown[]
): Promise<unknown> {
  const handler = ipcHandlers.get(channel);
  if (!handler) throw new Error(`missing handler ${channel}`);
  return handler(eventFor(wc), ...args);
}

function installPetScriptPack() {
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

afterAll(() => {
  globalThis.fetch = originalFetch;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('桌宠宿主能力适配层', () => {
  test('descriptor 授权挂载，仅桌宠分区开放 orbit-pet 协议与 CSP', async () => {
    registerMiniAppProtocolScheme();
    expect(registeredSchemes.flatMap(item => Array.isArray(item) ? item : []))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ scheme: 'orbit-pet' }),
        expect.objectContaining({ scheme: 'orbit-app' }),
      ]));

    const packageDir = fs.mkdtempSync(path.join(root, 'pkg-'));
    const localDb = new LocalDB(packageDir, ':memory:');
    const packageManager = new MiniAppPackageManager(packageDir, localDb, []);
    const manager = createManager(packageManager, localDb);
    globalThis.fetch = mockFetch();
    try {
      localDb.upsertInstalledApp(installedRecord(petManifest));
      localDb.upsertInstalledApp(installedRecord(communityManifest));
      manager.grantExtensionScopes(petManifest.id, petManifest.permissions.scopes);

      const petState = await manager.launch({ appId: petManifest.id });
      expect(petState.mode).toBe('overlay');
      const petSession = sessionFor(overlayPartition(petManifest.id, 'scope-test'));
      expect(petSession.protocolHandlers.has('orbit-pet')).toBe(true);
      expect(petSession.protocolHandlers.has('orbit-app')).toBe(true);
      const petDocumentHandler = petSession.protocolHandlers.get('orbit-app')!;
      const petDocument = await petDocumentHandler(new Request(`orbit-app://${petManifest.id}/index.html`));
      expect(petDocument.status).toBe(200);
      expect(petDocument.headers.get('content-security-policy')).toContain('frame-src orbit-pet://pack');
      await petDocument.text();

      const petProtocol = petSession.protocolHandlers.get('orbit-pet')!;
      const deniedBeforeScript = await petProtocol(new Request('orbit-pet://pack/momo/index.html'));
      expect(deniedBeforeScript.status).toBe(403);

      await manager.launch({ appId: communityManifest.id });
      const communitySession = sessionFor(`persist:orbit-app-${communityManifest.id}`);
      expect(communitySession.protocolHandlers.has('orbit-pet')).toBe(false);
      const communityDocumentHandler = communitySession.protocolHandlers.get('orbit-app')!;
      const communityDocument = await communityDocumentHandler(
        new Request(`orbit-app://${communityManifest.id}/index.html`),
      );
      expect(communityDocument.status).toBe(200);
      expect(communityDocument.headers.get('content-security-policy')).not.toContain('orbit-pet');
      await communityDocument.text();
    } finally {
      manager.destroyAll();
      localDb.close();
      fs.rmSync(packageDir, { recursive: true, force: true });
    }
  });

  test('普通/本地/公开扩展不能申请或调用桌宠敏感能力，悬浮球与桌宠互不越界', async () => {
    const packageDir = fs.mkdtempSync(path.join(root, 'pkg-'));
    const localDb = new LocalDB(packageDir, ':memory:');
    const packageManager = new MiniAppPackageManager(packageDir, localDb, []);
    globalThis.fetch = mockFetch();

    const rejectedManifests: OrbitAppManifest[] = [];
    const sensitiveScopes: MiniAppPermissionScope[] = [
      'pet.feed',
      'events.bot',
      'attendance.punch',
      'reminders.schedule',
    ];
    for (const scope of sensitiveScopes) {
      rejectedManifests.push(OrbitAppManifestSchema.parse({
        ...communityManifest,
        id: `community-${scope.replace('.', '-')}`,
        permissions: { scopes: ['user.profile', scope], networkDomains: [] },
      }));
    }
    const localDir = path.join(root, 'local-pet');
    fs.mkdirSync(localDir, { recursive: true });
    fs.writeFileSync(path.join(localDir, 'orbit.manifest.json'), JSON.stringify({
      ...communityManifest,
      id: 'local-pet',
      permissions: { scopes: ['user.profile', 'pet.feed'], networkDomains: [] },
    }));
    fs.writeFileSync(path.join(localDir, 'index.html'), '<h1>local</h1>');

    const manager = createManager(packageManager, localDb);
    try {
      for (const manifest of rejectedManifests) {
        localDb.upsertInstalledApp(installedRecord(manifest));
        await expect(manager.launch({ appId: manifest.id }))
          .rejects.toThrow('无权申请敏感能力');
      }
      await expect(manager.launchLocalDir({ dirPath: localDir }))
        .rejects.toThrow('本地开发扩展不支持敏感能力');

      localDb.upsertInstalledApp(installedRecord(petManifest));
      localDb.upsertInstalledApp(installedRecord(ballManifest));
      localDb.upsertInstalledApp(installedRecord(communityManifest));
      manager.grantExtensionScopes(petManifest.id, petManifest.permissions.scopes);
      manager.grantExtensionScopes(ballManifest.id, ballManifest.permissions.scopes);
      manager.registerSdkIpcHandlers();

      await manager.launch({ appId: communityManifest.id });
      await manager.launch({ appId: petManifest.id });
      await manager.launch({ appId: ballManifest.id });
      const community = manager.instances.get(communityManifest.id)!;
      const pet = manager.instances.get(petManifest.id)!;
      const ball = manager.instances.get(ballManifest.id)!;
      const communityWc = requireFakeWebContents(community.view);
      const petWc = requireFakeWebContents(pet.view);
      const ballWc = requireFakeWebContents(ball.view);

      for (const channel of [
        'orbit:sdk:pet:profile',
        'orbit:sdk:pet:feed',
        'orbit:sdk:events:bot',
        'orbit:sdk:pet:script',
        'orbit:sdk:pet:legacy',
      ]) {
        await expect(invoke(communityWc, channel, 'snack', 'key', false))
          .rejects.toThrow('未授权的扩展调用');
        await expect(invoke(ballWc, channel, 'snack', 'key', false))
          .rejects.toThrow('未授权的扩展调用');
      }

      await expect(invoke(petWc, 'orbit:sdk:floating:state'))
        .rejects.toThrow('未授权的扩展调用');
      await expect(invoke(petWc, 'orbit:sdk:reminders:schedule', {
        id: 'water',
        intervalMinutes: 45,
        title: '该喝水啦',
      })).rejects.toThrow('未授权的扩展调用');
      await expect(invoke(ballWc, 'orbit:sdk:floating:state')).resolves.toMatchObject({
        checkedIn: false,
      });
      expect(await invoke(petWc, 'orbit:sdk:pet:profile')).toMatchObject({
        coinBalance: 10,
      });
    } finally {
      manager.destroyAll();
      localDb.close();
      fs.rmSync(packageDir, { recursive: true, force: true });
    }
  });

  test('脚本包、旧版皮肤与 Bot 消息保留确认、导航校验和加载重置', async () => {
    installPetScriptPack();
    const packageDir = fs.mkdtempSync(path.join(root, 'pkg-'));
    const localDb = new LocalDB(packageDir, ':memory:');
    const packageManager = new MiniAppPackageManager(packageDir, localDb, []);
    const manager = createManager(packageManager, localDb);
    globalThis.fetch = mockFetch();
    try {
      localDb.upsertInstalledApp(installedRecord(petManifest));
      manager.grantExtensionScopes(petManifest.id, petManifest.permissions.scopes);
      manager.registerSdkIpcHandlers();
      await manager.launch({ appId: petManifest.id });
      const pet = manager.instances.get(petManifest.id)!;
      const petWc = requireFakeWebContents(pet.view);
      const petSession = sessionFor(overlayPartition(petManifest.id, 'scope-test'));
      const petProtocol = petSession.protocolHandlers.get('orbit-pet')!;

      dialogResponses.push(0);
      expect(await invoke(petWc, 'orbit:sdk:pet:script', 'momo')).toBeNull();
      expect((await petProtocol(new Request('orbit-pet://pack/momo/index.html'))).status).toBe(403);

      dialogResponses.push(1);
      expect(await invoke(petWc, 'orbit:sdk:pet:script', 'momo')).toEqual({
        id: 'momo',
        name: '桃桃',
        entryUrl: 'orbit-pet://pack/momo/index.html?rev=session',
      });
      const asset = await petProtocol(new Request('orbit-pet://pack/momo/index.html?rev=session'));
      expect(asset.status).toBe(200);
      expect(asset.headers.get('content-security-policy')).toContain('script-src orbit-pet://pack/momo/');
      expect(await asset.text()).toBe('<p>ok</p>');
      expect((await petProtocol(new Request('orbit-pet://pack/other/index.html'))).status).toBe(403);

      let prevented = 0;
      const prevent = () => { prevented += 1; };
      petWc.emit('will-frame-navigate', {
        isMainFrame: false,
        url: 'orbit-pet://pack/other/index.html',
        preventDefault: prevent,
      });
      expect(prevented).toBe(1);
      petWc.emit('will-frame-navigate', {
        isMainFrame: false,
        url: 'orbit-pet://pack/momo/index.html',
        preventDefault: prevent,
      });
      expect(prevented).toBe(1);

      dialogResponses.push(0);
      expect(await invoke(petWc, 'orbit:sdk:events:bot', true)).toBe(false);
      expect(manager.deliverBotMessage({ title: '未授权消息' })).toBe(false);

      dialogResponses.push(1);
      expect(await invoke(petWc, 'orbit:sdk:events:bot', true)).toBe(true);
      expect(manager.deliverBotMessage({ title: '消息', bubbleText: '<b>安全文本</b>' })).toBe(true);
      expect(petWc.sent.at(-1)).toEqual({
        channel: 'orbit:sdk:event:botMessage',
        args: [{ title: '消息', level: undefined, mood: undefined, bubbleText: '<b>安全文本</b>' }],
      });
      expect(manager.deliverBotMessage({ title: '静默', silent: true })).toBe(false);

      petWc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
      expect((await petProtocol(new Request('orbit-pet://pack/momo/index.html'))).status).toBe(403);
      expect(manager.deliverBotMessage({ title: '刷新后需重新授权' })).toBe(false);
      petWc.emit('did-stop-loading');

      dialogResponses.push(1);
      expect(await invoke(petWc, 'orbit:sdk:pet:script', 'momo')).not.toBeNull();
      await invoke(petWc, 'orbit:sdk:pet:scriptOff');
      expect((await petProtocol(new Request('orbit-pet://pack/momo/index.html'))).status).toBe(403);

      dialogResponses.push(0);
      await expect(invoke(petWc, 'orbit:sdk:pet:legacy')).rejects.toThrow('已取消导入');
      dialogResponses.push(1);
      const legacy = await invoke(petWc, 'orbit:sdk:pet:legacy');
      expect(legacy).toMatchObject({ id: 'momo', name: '桃桃' });
    } finally {
      manager.destroyAll();
      localDb.close();
      fs.rmSync(packageDir, { recursive: true, force: true });
    }
  });

  test('钱包投喂保留确认、幂等键防重放、并发锁与窗口/账号归属校验', async () => {
    const packageDir = fs.mkdtempSync(path.join(root, 'pkg-'));
    const localDb = new LocalDB(packageDir, ':memory:');
    const packageManager = new MiniAppPackageManager(packageDir, localDb, []);
    let walletChanges = 0;
    let userId = 'user-A';
    const manager = createManager(packageManager, localDb, {
      notifyPetWalletChanged: () => { walletChanges += 1; },
      getUserId: () => userId,
    });
    const posts: FeedRequest[] = [];
    const feedResolvers: Array<() => void> = [];
    let holdNextFeed = false;
    const baseFetch = mockFetch({ posts });
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/bot/pet/feed/confirmed')) {
        posts.push(FeedRequestSchema.parse(JSON.parse(String(init?.body))));
        if (holdNextFeed) {
          holdNextFeed = false;
          await new Promise<void>(resolve => { feedResolvers.push(resolve); });
          return Response.json({ alreadyProcessed: false, coinBalance: 8 });
        }
        return Response.json({ alreadyProcessed: false, coinBalance: 8 });
      }
      return baseFetch(input, init);
    };
    try {
      localDb.upsertInstalledApp(installedRecord(petManifest));
      manager.grantExtensionScopes(petManifest.id, petManifest.permissions.scopes);
      manager.registerSdkIpcHandlers();
      await manager.launch({ appId: petManifest.id });
      const pet = manager.instances.get(petManifest.id)!;
      const petWc = requireFakeWebContents(pet.view);

      dialogResponses.push(0);
      expect(await invoke(petWc, 'orbit:sdk:pet:feed', 'snack', 'key-cancel', false))
        .toEqual({ status: 'cancelled' });
      expect(posts).toHaveLength(0);

      dialogResponses.push(1);
      const first = await invoke(petWc, 'orbit:sdk:pet:feed', 'snack', 'key-1', false);
      expect(first).toMatchObject({ status: 'ok', receipt: { alreadyProcessed: false } });
      expect(posts).toEqual([{ foodId: 'snack', requestKey: 'key-1', expectedCostCoins: 2 }]);
      expect(walletChanges).toBe(1);
      manager.notifyPetWalletChanged();
      expect(petWc.sent.some(item => item.channel === 'orbit:sdk:event:petWalletChanged')).toBe(true);

      dialogResponses.push(1);
      const retry = await invoke(petWc, 'orbit:sdk:pet:feed', 'snack', 'key-1', true);
      expect(retry).toMatchObject({ status: 'ok' });
      expect(posts[1]).toEqual({ foodId: 'snack', requestKey: 'key-1', expectedCostCoins: 2 });

      holdNextFeed = true;
      dialogResponses.push(1);
      const pending = invoke(petWc, 'orbit:sdk:pet:feed', 'snack', 'key-2', false);
      for (let i = 0; i < 50 && feedResolvers.length === 0; i++) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      expect(feedResolvers).toHaveLength(1);
      expect(await invoke(petWc, 'orbit:sdk:pet:feed', 'snack', 'key-3', false))
        .toEqual({ status: 'notSubmitted' });
      feedResolvers[0]!();
      expect(await pending).toMatchObject({ status: 'ok' });

      userId = 'user-B';
      await expect(invoke(petWc, 'orbit:sdk:pet:profile')).rejects.toThrow();
      expect(dialogCalls).toBeGreaterThanOrEqual(4);
    } finally {
      manager.destroyAll();
      localDb.close();
      fs.rmSync(packageDir, { recursive: true, force: true });
    }
  });
});
