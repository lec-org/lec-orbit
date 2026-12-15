import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import type { LocalDocHost as DocHost } from '../electron/doc/localDocHost';
import { VerifiedAssetReader } from '../electron/capsules/capsuleVerifier';
import { sha256Hex } from '../electron/archive/secureZipExtractor';
import { getOrbitEndpoints } from '../src/shared/env';

class FakeDocContents extends EventEmitter {
  private destroyed = false;
  private url = '';
  navigationHistory = { canGoBack: () => false, canGoForward: () => false };
  executeJavaScript = mock(async (_script: string): Promise<unknown> => null);

  isDestroyed() { return this.destroyed; }
  getURL() { return this.url; }
  getTitle() { return 'LecDoc'; }
  setWindowOpenHandler() {}
  async loadURL(url: string) {
    this.url = url;
    this.emit('loaded-url', url);
  }
  close() { this.destroyed = true; }
}

const docViews: FakeDocView[] = [];
class FakeDocView {
  readonly webContents = new FakeDocContents();
  constructor(readonly options: Electron.WebContentsViewConstructorOptions) {
    docViews.push(this);
  }
}

mock.module('electron', () => ({
  app: {},
  BrowserWindow: class {},
  nativeTheme: { shouldUseDarkColors: false },
  powerMonitor: {},
  screen: {},
  session: {},
  shell: {},
  WebContentsView: FakeDocView,
}));
const { LocalDocHost } = await import('../electron/doc/localDocHost');
const { WindowManager } = await import('../electron/windows/windowManager');

const DOC_PATH = '/wiki/AbC123xYz9';
const ASSET_PATH = '/assets/app.js';
const ASSET_BODY = 'console.log("LecDoc");';
const UPSTREAM_HTML = '<script>window.CONFIG={"FILE_UPLOAD_SIZE_LIMIT":"120mb","FILE_IMPORT_SIZE_LIMIT":"500mb","COLLAB_URL":"wss://doc.lecspace.top/collab"};</script>';

let upstream: http.Server | undefined;
let host: DocHost | undefined;
let distDir: string | undefined;
let devUrl: string | undefined;

beforeEach(() => {
  docViews.length = 0;
  devUrl = process.env.ORBIT_DOC_DEV_URL;
  delete process.env.ORBIT_DOC_DEV_URL;
});

afterEach(async () => {
  host?.stop();
  host = undefined;
  if (upstream?.listening) {
    const closed = once(upstream, 'close');
    upstream.close();
    upstream.closeAllConnections();
    await closed;
  }
  localServer = undefined;
  upstream = undefined;
  mock.restore();
  if (distDir) {
    fs.rmSync(distDir, { recursive: true, force: true });
    distDir = undefined;
  }
  if (devUrl !== undefined) process.env.ORBIT_DOC_DEV_URL = devUrl;
});

/** 端口受限时只替换传输层，仍走宿主注册的请求、升级和响应流处理器。 */
let localServer: http.Server | undefined;
function useMemoryTransport() {
  spyOn(http.Server.prototype, 'listen').mockImplementation(function (this: http.Server, port, address, ready) {
    expect([port, address]).toEqual([0, '127.0.0.1']);
    localServer = this;
    this.address = () => ({ address, family: 'IPv4', port: 39101 });
    queueMicrotask(ready);
    return this;
  });
  spyOn(http, 'request').mockImplementation((options, listener) => {
    const req = Object.assign(new PassThrough(), {
      method: options.method, url: options.path, headers: options.headers, socket: new PassThrough(),
      setTimeout: () => {},
    });
    const res = Object.assign(new PassThrough(), {
      req, statusCode: 200, headers: {} as Record<string, string[]>,
      setHeader(key: string, value: string) { this.headers[key.toLowerCase()] = [value]; },
      writeHead(status: number) { this.statusCode = status; },
    });
    req.once('close', () => req.socket.destroy());
    req.once('finish', () => upstream!.emit('request', req, res));
    res.once('readable', () => listener(res));
    return req;
  });
}

async function fetchLocal(url: string, init: RequestInit = {}) {
  const target = new URL(url);
  const headers = new Headers(init.headers);
  headers.set('Origin', target.origin);
  if (target.pathname === DOC_PATH) headers.set('Accept', 'text/html');
  if (!localServer) return fetch(url, { ...init, headers });
  headers.set('Host', target.host);
  const req = Object.assign(new PassThrough(), {
    method: 'GET', url: target.pathname, headers: Object.fromEntries(headers), rawHeaders: [...headers].flat(),
  });
  const res = Object.assign(new PassThrough(), {
    status: 200, headers: {} as Record<string, string>,
    setHeader(key: string, value: string) { this.headers[key] = value; },
    writeHead(status: number, fields: Record<string, string>) {
      this.status = status;
      Object.assign(this.headers, fields);
      return this;
    },
  });
  const chunks: Buffer[] = [];
  res.on('data', (chunk) => chunks.push(chunk));
  localServer.emit('request', req, res);
  req.end();
  await once(res, 'end');
  const result = new Response(Buffer.concat(chunks), { status: res.status });
  for (const [key, value] of Object.entries(res.headers)) {
    for (const item of [value].flat()) result.headers.append(key, String(item));
  }
  return result;
}

function memorySocket() {
  const client = new PassThrough();
  const remote = new PassThrough();
  const parse = (chunk: Buffer) => {
    const [line, ...lines] = chunk.toString().trim().split('\r\n');
    const pairs = lines.map((entry) => [entry.split(':')[0]!.toLowerCase(), entry.slice(entry.indexOf(':') + 1).trim()]);
    return { method: 'GET', url: line!.split(' ')[1], rawHeaders: pairs.flat(), headers: Object.fromEntries(pairs) };
  };
  spyOn(net, 'connect').mockImplementation(({ port }) => {
    expect(port).toBe(39102);
    queueMicrotask(() => remote.emit('connect'));
    return remote as net.Socket;
  });
  remote.once('data', (chunk) => upstream!.emit('upgrade', parse(chunk), remote));
  client.once('data', (chunk) => localServer!.emit('upgrade', parse(chunk), new PassThrough(), Buffer.alloc(0)));
  queueMicrotask(() => client.emit('connect'));
  return client;
}

async function startHost(
  initialConfigWaitTimeoutMs: number,
  handleUpstream: http.RequestListener,
  getSession?: () => Electron.Session,
): Promise<string> {
  distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-local-doc-host-'));
  fs.writeFileSync(path.join(distDir, 'index.html'), '<html><head></head><body><!--window-config--></body></html>');
  fs.mkdirSync(path.join(distDir, 'assets'));
  fs.writeFileSync(path.join(distDir, ASSET_PATH), ASSET_BODY);

  upstream = http.createServer(handleUpstream);
  let address: ReturnType<http.Server['address']>;
  try {
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    address = upstream.address();
  } catch (error) {
    if (!['EPERM', 'EACCES', 'EADDRINUSE'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    useMemoryTransport();
    address = { address: '127.0.0.1', family: 'IPv4', port: 39102 };
  }
  if (!address || typeof address === 'string') throw new Error('临时上游未监听 TCP 端口');

  host = new LocalDocHost({
    distDir,
    upstreamUrl: `http://127.0.0.1:${address.port}`,
    initialConfigWaitTimeoutMs,
    upstreamConfigRequestTimeoutMs: 2_000,
    getSession,
  });
  const { mode, origin } = await host.start();
  expect(mode).toBe('bundled');
  return origin;
}

async function readLocal(origin: string, pathname = DOC_PATH): Promise<string> {
  const response = await fetchLocal(`${origin}${pathname}`, { signal: AbortSignal.timeout(2_000) });
  expect(response.status).toBe(200);
  return response.text();
}

function expectLimits(html: string, upload: string, importLimit: string): void {
  expect(html).toContain(`"FILE_UPLOAD_SIZE_LIMIT":"${upload}"`);
  expect(html).toContain(`"FILE_IMPORT_SIZE_LIMIT":"${importLimit}"`);
  expect(html).not.toContain('COLLAB_URL');
}

test('同一监听地址从内置目录切到两代胶囊，切换空档不能回退内置资源', async () => {
  const origin = await startHost(300, (_req, res) => res.end(UPSTREAM_HTML));
  expect(await readLocal(origin, ASSET_PATH)).toBe(ASSET_BODY);
  for (const id of ['第一版', '第二版']) {
    const rootDir = path.join(distDir!, id);
    fs.mkdirSync(path.join(rootDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(rootDir, ASSET_PATH), id);
    const bytes = Buffer.from(id);
    const reader = new VerifiedAssetReader(rootDir, { schemaVersion: 1, channel: 'lec-doc',
      files: [{ path: ASSET_PATH.slice(1), size: bytes.length, sha256: sha256Hex(bytes) }] });
    host!.mountCapsule({ mountId: id, artifactId: id, rootDir, reader, activeRequests: 0, draining: false,
      boot: { attemptId: id, mountId: id, artifactId: id, startedAt: 1, stage: 'H0' } });
    expect(await readLocal(origin, ASSET_PATH)).toBe(id);
    expect(await host!.unmountCapsule(id)).toBe(true);
    expect((await fetchLocal(origin + ASSET_PATH)).status).toBe(503);
  }
});

test('上游快速响应时首次打开文档即注入线上上传和导入上限', async () => {
  const origin = await startHost(300, async (_req, res) => {
    await delay(20);
    res.end(UPSTREAM_HTML);
  });

  const startedAt = performance.now();
  expectLimits(await readLocal(origin), '120mb', '500mb');
  expect(performance.now() - startedAt).toBeLessThan(250);
});

test('上游响应超过短等待时先用默认上限，后续加载复用原请求取得的配置', async () => {
  const upstreamResponse = Promise.withResolvers<http.ServerResponse>();
  const origin = await startHost(300, (_req, res) => upstreamResponse.resolve(res));

  const firstStartedAt = performance.now();
  expectLimits(await readLocal(origin), '50mb', '200mb');
  expect(performance.now() - firstStartedAt).toBeLessThan(1_000);

  // 两次加载期间上游始终未发送响应，第二次加载应直接复用已结束的等待。
  const secondStartedAt = performance.now();
  expectLimits(await readLocal(origin), '50mb', '200mb');
  expect(performance.now() - secondStartedAt).toBeLessThan(200);

  const res = await upstreamResponse.promise;
  res.end(UPSTREAM_HTML);

  const deadline = performance.now() + 500;
  let html = await readLocal(origin);
  while (
    performance.now() < deadline &&
    (!html.includes('"FILE_UPLOAD_SIZE_LIMIT":"120mb"') || !html.includes('"FILE_IMPORT_SIZE_LIMIT":"500mb"'))
  ) {
    await delay(10);
    html = await readLocal(origin);
  }
  expectLimits(html, '120mb', '500mb');
});

test('上游返回 HTTP 500 时立即使用默认上限', async () => {
  const origin = await startHost(600, (_req, res) => {
    res.writeHead(500);
    res.end();
  });

  const startedAt = performance.now();
  expectLimits(await readLocal(origin), '50mb', '200mb');
  expect(performance.now() - startedAt).toBeLessThan(250);
});

test('配置请求未完成时静态资源立即返回，停止宿主会关闭上游连接', async () => {
  const upstreamResponse = Promise.withResolvers<http.ServerResponse>();
  const origin = await startHost(600, (_req, res) => upstreamResponse.resolve(res));
  const upstreamRes = await upstreamResponse.promise;

  const startedAt = performance.now();
  expect(await readLocal(origin, ASSET_PATH)).toBe(ASSET_BODY);
  expect(performance.now() - startedAt).toBeLessThan(200);

  const closed = once(upstreamRes.req.socket, 'close');
  host?.stop();
  await closed;
  expect(performance.now() - startedAt).toBeLessThan(400);
});

test('显式指定的空产物目录回退到远程模式', async () => {
  distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-local-doc-host-empty-'));
  const upstreamUrl = 'https://doc.lecspace.top';
  host = new LocalDocHost({ distDir, upstreamUrl });

  expect(await host.start()).toEqual({ mode: 'remote', origin: upstreamUrl });
  expect(host.getLocalOrigin()).toBeNull();
});

test.each([
  ['空字符串', ''],
  ['纯空白', ' \t '],
])('%s作为产物路径时直接回退到远程模式', async (_label, invalidDistDir) => {
  const upstreamUrl = 'http://127.0.0.1:1';
  host = new LocalDocHost({ distDir: invalidDistDir, upstreamUrl });
  const stat = spyOn(fs, 'statSync');

  try {
    expect(await host.start()).toEqual({ mode: 'remote', origin: upstreamUrl });
    expect(stat).not.toHaveBeenCalled();
  } finally {
    stat.mockRestore();
  }
});

function createCookieSession(setCookie = async (_details: Electron.CookiesSetDetails): Promise<void> => {}) {
  const cookies = {
    get: mock(async (_filter: Electron.CookiesGetFilter) => [
      { name: 'authToken', value: 'selected' },
      { name: 'shared', value: 'remote' },
    ]),
    set: mock(setCookie),
  };
  const session = { cookies, isPersistent: () => false } as unknown as Electron.Session;
  return { cookies, getSession: () => session };
}

test('HTTP 代理合并共享会话 Cookie 并将响应写回会话和本地源', async () => {
  const { cookies, getSession } = createCookieSession();
  const { promise: received, resolve: receive } = Promise.withResolvers<http.IncomingHttpHeaders>();
  const origin = await startHost(300, (req, res) => {
    if (req.url === '/') return res.end(UPSTREAM_HTML);
    receive(req.headers);
    res.setHeader('Set-Cookie', 'docSid=updated; Domain=doc.lecspace.top; Path=/; HttpOnly; Secure; SameSite=None');
    res.end('forwarded');
  }, getSession);

  const response = await fetchLocal(`${origin}/api/doc`, {
    headers: { Cookie: 'shared=local; extra=yes' },
    signal: AbortSignal.timeout(2_000),
  });
  expect(await response.text()).toBe('forwarded');
  expect(await received).toMatchObject({ cookie: 'authToken=selected; shared=local; extra=yes' });
  const url = host!.getUpstreamOrigin();
  expect(cookies.get).toHaveBeenCalledWith({ url });
  expect(cookies.set).toHaveBeenCalledWith({
    url, name: 'docSid', value: 'updated', path: '/', httpOnly: true, secure: true, sameSite: 'no_restriction',
  });
  expect(response.headers.getSetCookie()).toEqual(['docSid=updated; Path=/; HttpOnly; SameSite=Lax']);
});

test('协作隧道保留握手路径并转发共享会话 Cookie', async () => {
  const { cookies, getSession } = createCookieSession();
  const origin = await startHost(300, (_req, res) => res.end(UPSTREAM_HTML), getSession);

  const target = new URL(origin);
  const client = localServer ? memorySocket() : net.connect({ host: target.hostname, port: Number(target.port) });
  try {
    await once(client, 'connect');
    const request = once(upstream!, 'upgrade', { signal: AbortSignal.timeout(2_000) });
    client.write([
      'GET /collab?room=test HTTP/1.1', `Host: ${target.host}`, `Origin: ${origin}`,
      'Upgrade: websocket', 'Connection: Upgrade', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      'Sec-WebSocket-Version: 13', 'Cookie: shared=local', '', '',
    ].join('\r\n'));
    const [req, socket] = await request;
    socket.destroy();
    const upstreamOrigin = host!.getUpstreamOrigin();
    expect(req.url).toBe('/collab?room=test');
    expect(req.headers).toMatchObject({ origin: upstreamOrigin, cookie: 'authToken=selected; shared=local' });
    expect(cookies.get).toHaveBeenCalledWith({ url: upstreamOrigin });
  } finally {
    client.destroy();
  }
});

test('登出排空已发出的 Cookie 写入，迟到响应不得写入新会话', async () => {
  const issued = Promise.withResolvers<void>();
  const { cookies, getSession } = createCookieSession(() => issued.promise);
  const late = Promise.withResolvers<http.ServerResponse>();
  const origin = await startHost(300, (req, res) => {
    if (req.url === '/') return res.end(UPSTREAM_HTML);
    if (req.url === '/api/late') {
      late.resolve(res);
      return;
    }
    res.setHeader('Set-Cookie', 'docSid=issued');
    res.end('issued');
  }, getSession);

  const issuedResponse = await fetchLocal(`${origin}/api/issued`, { signal: AbortSignal.timeout(2_000) });
  expect(await issuedResponse.text()).toBe('issued');
  expect(cookies.set).toHaveBeenCalledTimes(1);

  const lateResponse = fetchLocal(`${origin}/api/late`, { signal: AbortSignal.timeout(2_000) });
  const lateUpstream = await late.promise;
  let drained = false;
  const reset = host!.invalidateSessionCookies().then(() => { drained = true; });
  await Promise.resolve();
  expect(drained).toBe(false);
  issued.resolve();
  await reset;

  lateUpstream.setHeader('Set-Cookie', 'docSid=late');
  lateUpstream.end('late');
  const response = await lateResponse;
  expect(await response.text()).toBe('late');
  expect(response.headers.getSetCookie()).toEqual([]);
  expect(cookies.set).toHaveBeenCalledTimes(1);
});

test('设备授权仅跳过挑战创建，常规认证和符合条件的静默桥接仍可用', async () => {
  const { getSession } = createCookieSession();
  const approval = mock(async (_id: string) => true);
  let deviceGrant = true;
  const wm = new WindowManager(
    {} as never, {} as never, () => 'scope', () => true, '', '', new LocalDocHost({ getSession }),
    { htmlPath: '' }, approval, { getSharedSession: getSession, canAutoBridgeDocSignIn: () => !deviceGrant },
  );
  const { docWebUrl, ssoEndpoint } = getOrbitEndpoints();
  const signIn = `${ssoEndpoint}/sign-in?client=doc`;
  wm.activateDoc({ x: 0, y: 0, width: 100, height: 100 }, `${docWebUrl}/login`);
  const view = docViews[0]!;
  const wc = view.webContents;
  expect(view.options.webPreferences?.session).toBe(getSession());
  wc.emit('did-stop-loading');
  expect(wc.getURL()).toBe(`${docWebUrl}/api/auth/lec-sso/login?redirect=/`);

  await wc.loadURL(signIn);
  wc.emit('did-stop-loading');
  expect(wc.executeJavaScript).not.toHaveBeenCalled();
  expect(approval).not.toHaveBeenCalled();
  expect(wc.getURL()).toBe(signIn);

  deviceGrant = false;
  wc.executeJavaScript
    .mockResolvedValueOnce({ challengeId: 'doc-test', clientHost: new URL(docWebUrl).host, riskLevel: 'normal' })
    .mockResolvedValueOnce({ status: 'approved', redirectTo: `${docWebUrl}/callback` });
  const redirected = once(wc, 'loaded-url');
  wm.onAuthSessionUpdated(true);
  expect(await redirected).toEqual([`${docWebUrl}/callback`]);
  expect(approval).toHaveBeenCalledWith('doc-test');
  expect(wc.executeJavaScript).toHaveBeenCalledTimes(2);
});

test('账号重置立即关闭旧视图，清理后才重新打开仍活跃的文档标签', async () => {
  const { getSession } = createCookieSession();
  const approval = mock(async (_id: string) => true);
  const wm = new WindowManager(
    {} as never, {} as never, () => 'scope', () => true, '', '', new LocalDocHost({ getSession }),
    { htmlPath: '' }, approval, { getSharedSession: getSession, canAutoBridgeDocSignIn: () => true },
  );
  const { docWebUrl, ssoEndpoint } = getOrbitEndpoints();
  const bounds = { x: 0, y: 0, width: 100, height: 100 };
  wm.activateDoc(bounds, `${ssoEndpoint}/sign-in`);
  const wc = docViews[0]!.webContents;
  const challenge = Promise.withResolvers<unknown>();
  wc.executeJavaScript.mockImplementationOnce(() => challenge.promise);
  wc.emit('did-stop-loading');
  expect(wc.executeJavaScript).toHaveBeenCalledTimes(1);

  await wm.resetDocSession();
  expect(wc.isDestroyed()).toBe(true);
  expect(wm.activateDoc(bounds).mounted).toBe(false);
  challenge.resolve({ challengeId: 'late-doc-test', clientHost: new URL(docWebUrl).host, riskLevel: 'normal' });
  await Promise.resolve();
  expect(approval).not.toHaveBeenCalled();

  wm.onAuthSessionUpdated(false);
  expect(wm.getDocState().mounted).toBe(true);
  expect(docViews[1]!.webContents.getURL()).toBe(docWebUrl);
});
