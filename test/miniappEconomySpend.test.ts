/**
 * 工坊应用内乐币消费（economy.spend）桌面宿主与 SDK 行为集成测试：
 * - 真实串联 miniAppPreload (window.orbitSDK.economy.spend / getWallet) -> MiniAppContainerManager IPC
 *   -> 原生 dialog.showMessageBox 二次确认 -> POST /api/v1/apps/:id/economy/spend；
 * - 覆盖权限拦截、取消支付零请求、648 档位确认扣款、服务端错误透传，以及浏览器独立预览降级扣款与幂等保护。
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { BrowserWindow, MessageBoxOptions, WebContentsViewConstructorOptions } from 'electron';
import { OrbitAppManifestSchema } from '../src/shared/miniapp';

let nextWcId = 200;
const ipcHandlers = new Map<
  string,
  (event: { sender: { id: number; isDestroyed: () => boolean } }, ...args: unknown[]) => unknown
>();
let activeSenderId = 200;
let dialogNextResponse = 1;
const dialogCalls: MessageBoxOptions[] = [];
let exposedOrbitSdk: Record<string, unknown> | null = null;

class FakeWebContents extends EventEmitter {
  readonly id = nextWcId++;
  destroyed = false;
  isDestroyed() { return this.destroyed; }
  close() { this.destroyed = true; }
  setWindowOpenHandler() {}
  send() {}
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
  setVisible(v: boolean) { this.visible = v; }
  setBounds(b: { x: number; y: number; width: number; height: number }) { this.bounds = b; }
}

mock.module('electron', () => ({
  Notification: class {},
  app: { getPath: () => '.', getVersion: () => '0.2.9-test' },
  screen: {},
  BrowserWindow: class {},
  clipboard: { writeText: () => {} },
  dialog: {
    showMessageBox: async (winOrOpts: unknown, maybeOpts?: MessageBoxOptions) => {
      const opts = (maybeOpts ?? winOrOpts) as MessageBoxOptions;
      dialogCalls.push(opts);
      return { response: dialogNextResponse };
    },
  },
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: { sender: { id: number; isDestroyed: () => boolean } }, ...args: unknown[]) => unknown,
    ) => {
      ipcHandlers.set(channel, handler);
    },
  },
  ipcRenderer: {
    invoke: async (channel: string, ...args: unknown[]) => {
      const handler = ipcHandlers.get(channel);
      if (!handler) throw new Error(`未注册 IPC 通道: ${channel}`);
      return handler(
        { sender: { id: activeSenderId, isDestroyed: () => false } },
        ...args,
      );
    },
    on: () => {},
    removeListener: () => {},
  },
  contextBridge: {
    exposeInMainWorld: (_key: string, api: Record<string, unknown>) => {
      exposedOrbitSdk = api;
    },
  },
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
  WebContentsView: FakeWebContentsView,
}));

const { MiniAppContainerManager } = await import('../electron/miniapp/containerManager');
await import('../electron/miniapp/miniAppPreload');
const { getOrbitSDK } = await import('../sdk/orbit-sdk');

type PreloadEconomy = {
  getWallet: () => Promise<{ coinBalance: number }>;
  spend: (input: {
    amount: number;
    title: string;
    itemId?: string;
    idempotencyKey?: string;
  }) => Promise<Record<string, unknown>>;
};

function createTestHost(manifestScopes: string[]) {
  const manifest = OrbitAppManifestSchema.parse({
    schemaVersion: 1,
    id: 'lec-vs-lec',
    name: 'lec vs LEC',
    version: '0.2.9',
    type: 'minigame',
    engine: 'web',
    entry: 'index.html',
    window: { defaultMode: 'workspace', supportedModes: ['workspace', 'standalone'] },
    permissions: { scopes: manifestScopes, networkDomains: [] },
  });

  const installedRecord = {
    appId: manifest.id,
    version: manifest.version,
    installDir: '/mock/lec-vs-lec',
    manifest,
    installedAt: new Date().toISOString(),
  };

  const children: FakeWebContentsView[] = [];
  const fakeMainWindow = {
    isDestroyed: () => false,
    contentView: {
      children,
      addChildView: (v: FakeWebContentsView) => children.push(v),
      removeChildView: (v: FakeWebContentsView) => {
        const i = children.indexOf(v);
        if (i >= 0) children.splice(i, 1);
      },
    },
    webContents: {
      isDestroyed: () => false,
      send: () => {},
    },
  } as unknown as BrowserWindow;

  const manager = new MiniAppContainerManager({
    packageManager: {
      findBuiltin: (id: string) =>
        id === 'lec-vs-lec' ? { appId: 'lec-vs-lec', manifest, dirPath: '/mock/lec-vs-lec' } : undefined,
      ensureRemoteInstalled: async () => installedRecord,
      getInstalled: () => installedRecord,
      readLocalDirManifest: () => manifest,
    } as never,
    localDb: {
      getAppPref: () => ({ appId: 'lec-vs-lec' }),
      setAppPref: () => {},
    } as never,
    getScopeKey: () => 'campus:u-player',
    getAuthState: () => ({
      authenticated: true,
      isStudioMember: true,
      isAdmin: false,
      profile: {
        issuer: 'https://sso.lecspace.top',
        subject: 'u-player',
        username: 'player',
        name: '玩家',
        organizations: ['lec-studio'],
        organizationRoles: ['lec-studio:member'],
      },
    }),
    getOrbitApiToken: async () => 'test-bearer-token',
    getMainWindow: () => fakeMainWindow,
    showMainWindow: () => {},
    mainPreloadPath: '/mock/preload.js',
    miniAppPreloadPath: '/mock/miniAppPreload.js',
    rendererEntry: { htmlPath: '/mock/index.html' },
    onToastRequested: () => {},
  });

  ipcHandlers.clear();
  manager.registerSdkIpcHandlers();
  return { manager, manifest };
}

describe('工坊 economy.spend Electron 宿主代理与本地降级 SDK 集成测试', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    dialogCalls.length = 0;
    dialogNextResponse = 1;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('Preload -> ContainerManager -> 原生弹窗确认 -> 648 档位消费扣款与余额联动，取消支付零请求', async () => {
    let remoteBalance = 1000;
    const spendRequests: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];

    globalThis.fetch = (async (rawUrl: string | URL | Request, init?: RequestInit) => {
      const url = typeof rawUrl === 'string' ? rawUrl : rawUrl.toString();
      if (url.endsWith('/api/v1/apps/lec-vs-lec/economy/wallet')) {
        return Response.json({ coinBalance: remoteBalance, frozenCoins: 0 });
      }
      if (url.endsWith('/api/v1/apps/lec-vs-lec/economy/spend') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as {
          amount: number;
          title: string;
          itemId?: string;
          idempotencyKey?: string;
        };
        const headers = new Headers(init.headers);
        spendRequests.push({ url, auth: headers.get('authorization'), body });
        if (remoteBalance < body.amount) {
          return Response.json(
            { message: `当前可用乐币不足（需要 ${body.amount}，可用 ${remoteBalance}）` },
            { status: 400 },
          );
        }
        remoteBalance -= body.amount;
        return Response.json(
          {
            orderId: body.idempotencyKey ?? '00000000-0000-4000-8000-000000000648',
            appId: 'lec-vs-lec',
            orderType: 'miniapp_spend',
            matchId: body.itemId ?? '',
            title: body.title,
            asset: 'coin',
            amount: body.amount,
            status: 'settled',
            creatorUserId: 'u-player',
          },
          { status: 201 },
        );
      }
      return Response.json({ ok: true });
    }) as typeof fetch;

    const { manager } = createTestHost(['user.profile', 'economy.spend']);
    await manager.launch({ appId: 'lec-vs-lec', mode: 'workspace' });
    const inst = (manager as unknown as { instances: Map<string, { view: FakeWebContentsView }> }).instances.get(
      'lec-vs-lec',
    )!;
    activeSenderId = inst.view.webContents.id;

    const economy = (exposedOrbitSdk as { economy: PreloadEconomy }).economy;

    // 1. 声明 economy.spend 时可直接读取钱包余额
    expect((await economy.getWallet()).coinBalance).toBe(1000);

    // 2. 用户在原生确认框点击「取消」-> 立即抛错且不向后端发任何扣款请求
    dialogNextResponse = 0;
    const key = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    await expect(
      economy.spend({
        amount: 648,
        title: '星海礼盒（6480 星萃）',
        itemId: 'pack_648',
        idempotencyKey: key,
      }),
    ).rejects.toThrow('用户取消了消费支付');
    expect(spendRequests).toHaveLength(0);
    expect(dialogCalls).toHaveLength(1);
    expect(dialogCalls[0]?.title).toBe('Orbit 乐币消费确认');
    expect(dialogCalls[0]?.message).toContain('lec vs LEC');
    expect(dialogCalls[0]?.message).toContain('648 乐币');
    expect(dialogCalls[0]?.detail).toContain('星海礼盒（6480 星萃）');
    expect(dialogCalls[0]?.detail).toContain('pack_648');
    expect(dialogCalls[0]?.detail).toContain('不可撤销');

    // 3. 用户点击「确认支付」-> 携带 Bearer Token 与幂等键请求服务端并扣减至 352
    dialogNextResponse = 1;
    const ticket = await economy.spend({
      amount: 648,
      title: '星海礼盒（6480 星萃）',
      itemId: 'pack_648',
      idempotencyKey: key,
    });
    expect(ticket).toMatchObject({
      orderId: key,
      appId: 'lec-vs-lec',
      orderType: 'miniapp_spend',
      matchId: 'pack_648',
      amount: 648,
      status: 'settled',
    });
    expect(spendRequests).toHaveLength(1);
    expect(spendRequests[0]?.auth).toBe('Bearer test-bearer-token');
    expect(spendRequests[0]?.body).toEqual({
      amount: 648,
      title: '星海礼盒（6480 星萃）',
      itemId: 'pack_648',
      idempotencyKey: key,
    });
    expect((await economy.getWallet()).coinBalance).toBe(352);

    // 4. 余额不足再次购买 648 -> 准确透传服务端 400 中文错误信息
    await expect(
      economy.spend({
        amount: 648,
        title: '星海礼盒（6480 星萃）',
        itemId: 'pack_648',
      }),
    ).rejects.toThrow('当前可用乐币不足');

    manager.close('lec-vs-lec');
  });

  it('未在 manifest 声明 economy.spend 时，主进程直接拦截（不弹窗、不发请求）', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return Response.json({ ok: true });
    }) as typeof fetch;

    const { manager } = createTestHost(['user.profile', 'economy.read']);
    await manager.launch({ appId: 'lec-vs-lec', mode: 'workspace' });
    const inst = (manager as unknown as { instances: Map<string, { view: FakeWebContentsView }> }).instances.get(
      'lec-vs-lec',
    )!;
    activeSenderId = inst.view.webContents.id;

    const economy = (exposedOrbitSdk as { economy: PreloadEconomy }).economy;
    fetchCalled = false;
    await expect(
      economy.spend({ amount: 60, title: '月卡' }),
    ).rejects.toThrow('economy.spend');
    expect(dialogCalls).toHaveLength(0);
    expect(fetchCalled).toBe(false);

    manager.close('lec-vs-lec');
  });

  it('浏览器本地降级 SDK：支持 648 档位模拟扣款、幂等重试不重扣、异参冲突与余额不足拦截', async () => {
    const sdk = getOrbitSDK();
    expect(sdk.isOrbit).toBe(false);

    const before = await sdk.economy!.getWallet();
    expect(before.coinBalance).toBe(1000);

    const key = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const order1 = await sdk.economy!.spend({
      amount: 648,
      title: '星海礼盒（6480 星萃）',
      itemId: 'pack_648',
      idempotencyKey: key,
    });
    expect(order1).toMatchObject({
      orderId: key,
      orderType: 'miniapp_spend',
      matchId: 'pack_648',
      asset: 'coin',
      amount: 648,
      status: 'settled',
    });
    expect((await sdk.economy!.getWallet()).coinBalance).toBe(352);

    // 相同幂等键重试不重复扣款
    const order2 = await sdk.economy!.spend({
      amount: 648,
      title: '星海礼盒（6480 星萃）',
      itemId: 'pack_648',
      idempotencyKey: key,
    });
    expect(order2).toEqual(order1);
    expect((await sdk.economy!.getWallet()).coinBalance).toBe(352);

    // 同键异参报错
    await expect(
      sdk.economy!.spend({
        amount: 328,
        title: '星海礼盒（6480 星萃）',
        itemId: 'pack_648',
        idempotencyKey: key,
      }),
    ).rejects.toThrow('幂等键已用于不同的消费请求');

    // 非法 idempotencyKey 必须与线上 UuidSchema 一致被拦截
    await expect(
      sdk.economy!.spend({
        amount: 10,
        title: '非法幂等键测试',
        idempotencyKey: 'not-a-valid-uuid',
      }),
    ).rejects.toThrow('无效的幂等键');

    // 未传 idempotencyKey 时生成标准 UUID（可通过云函数 UuidSchema 校验）且连续调用不碰撞
    const auto1 = await sdk.economy!.spend({ amount: 10, title: '连续购买 1' });
    const auto2 = await sdk.economy!.spend({ amount: 10, title: '连续购买 2' });
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    expect(auto1.orderId).toMatch(uuidRe);
    expect(auto2.orderId).toMatch(uuidRe);
    expect(auto2.orderId).not.toBe(auto1.orderId);
    expect((await sdk.economy!.getWallet()).coinBalance).toBe(332);

    // 剩余 332 乐币尝试再买 400 -> 报余额不足
    await expect(
      sdk.economy!.spend({ amount: 400, title: '进阶礼包' }),
    ).rejects.toThrow('当前可用乐币不足');
  });
});
