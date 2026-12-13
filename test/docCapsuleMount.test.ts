import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { createPublicKey } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { sha256Hex } from '../electron/archive/secureZipExtractor';
import { verifyDistEntry, verifySignedSeed } from '../electron/capsules/capsuleVerifier';
import type { CapsuleMount } from '../electron/capsules/capsuleManager';
import type { LocalDocHost as Host } from '../electron/doc/localDocHost';
import vector from '../server/scripts/capsule/policy-vector.json';

mock.module('electron', () => ({ nativeTheme: { shouldUseDarkColors: false }, session: {}, app: {}, powerMonitor: {}, shell: {} }));
const { LocalDocHost } = await import('../electron/doc/localDocHost');
let host: Host;
let server: http.Server;
let root: string;
let origin: string;
const cookies = { get: mock(async () => []), set: mock(async () => {}) };

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-mount-'));
  cookies.get.mockClear();
  cookies.set.mockClear();
  // 模拟内核分配端口，直接向同一个 HTTP 服务发送请求，便于精确控制响应中止时机。
  spyOn(http.Server.prototype, 'listen').mockImplementation(function (this: http.Server, port, address, ready) {
    expect([port, address]).toEqual([0, '127.0.0.1']);
    server = this;
    this.address = () => ({ address, family: 'IPv4', port: 39201 });
    queueMicrotask(ready);
    return this;
  });
  spyOn(http, 'request').mockImplementation(() => {
    const req = new PassThrough();
    req.resume();
    return req as never;
  });
  host = new LocalDocHost({ capsuleOnly: true, upstreamUrl: 'http://127.0.0.1:39202',
    initialConfigWaitTimeoutMs: 1, getSession: () => ({ cookies } as never) });
  origin = (await host.start()).origin;
});

afterEach(async () => {
  host.stop();
  mock.restore();
  await fs.rm(root, { recursive: true, force: true });
});

async function makeMount(id: string, signed = false, cacheLimit = 0): Promise<CapsuleMount> {
  const dir = path.join(root, id);
  await fs.mkdir(path.join(dir, 'assets'), { recursive: true });
  const files: Record<string, string> = { 'index.html': `<!--window-config--><main>${id}</main>` };
  if (!signed) {
    files['index.html'] += '<script type="module" src="/assets/app.js"></script>';
    files['assets/app.js'] = '入口' + id;
    files['assets/draw.js'] = '绘图' + id;
  }
  const manifest = { schemaVersion: 1, channel: 'lec-doc', files: await Promise.all(
    Object.entries(files).map(async ([name, value]) => {
      const data = Buffer.from(value);
      await fs.writeFile(path.join(dir, name), data);
      return { path: name, size: data.length, sha256: sha256Hex(data) };
    }),
  ) } as const;
  let artifactId = id;
  if (signed) {
    const sample = vector.samples[id === 'A' ? 0 : 1]!;
    const keys = new Map([[vector.keyId, createPublicKey(vector.publicKeyPem)]]);
    const seed = verifySignedSeed({ schemaVersion: 1, kind: 'signed', policy: sample.envelope, filesManifest: manifest },
      keys, { environment: 'staging', channel: 'lec-doc' });
    artifactId = seed.verified.policy.target.artifactId;
  }
  const reader = await verifyDistEntry(dir, manifest, { cacheLimit, entryMarker: '<!--window-config-->' });
  return { mountId: id, artifactId, rootDir: dir, reader, draining: false, activeRequests: 0,
    boot: { attemptId: '启动' + id, mountId: id, artifactId, startedAt: 1, stage: 'H0' } };
}

function incoming(url: string, extra: Record<string, string>, method = 'GET') {
  const headers = { host: new URL(origin).host, ...extra };
  return Object.assign(new PassThrough(), { method, url, headers, rawHeaders: Object.entries(headers).flat() });
}

function request(url: string, extra: Record<string, string> = {}, method = 'GET') {
  const req = incoming(url, extra, method);
  const res = Object.assign(new EventEmitter(), {
    status: 0, headers: new Headers(), body: Buffer.alloc(0),
    setHeader(key: string, value: string) { this.headers.set(key, value); },
    writeHead(status: number, headers = {}) {
      this.status = status;
      for (const [key, value] of Object.entries(headers)) this.headers.set(key, String(value));
      return this;
    },
    end(body?: Buffer) {
      if (body) this.body = body;
      this.emit('finish');
      this.emit('close');
    },
  });
  const done = once(res, 'finish').then(() => res);
  server.emit('request', req, res);
  req.end();
  return { res, done };
}

test('签名挂载原端口切换，只注入当前引导且不允许复用缓存', async () => {
  const original = server;
  for (const id of ['A', 'B']) {
    const mount = await makeMount(id, true);
    host.mountCapsule(mount);
    const response = await request('/wiki/AbC123xYz9', { accept: 'text/html' }).done;
    expect(response.status).toBe(200);
    expect(response.body.toString()).toContain(`<main>${id}</main>`);
    expect(response.body.toString()).toContain(`"attemptId":"启动${id}","mountId":"${id}"`);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await host.unmountCapsule(id)).toBe(true);
    expect((await request('/').done).status).toBe(503);
    expect((await host.start()).origin).toBe(origin);
    expect(server).toBe(original);
  }
  expect(http.Server.prototype.listen).toHaveBeenCalledTimes(1);
});

test('暂存后首次绘图仍取旧字节，排空期间拒绝新请求，超时保留挂载直到释放', async () => {
  const old = await makeMount('旧');
  const next = await makeMount('新');
  const release = mock(() => { old.activeRequests--; });
  host.mountCapsule(old, () => { old.activeRequests++; return release; });
  const gate = Promise.withResolvers<void>();
  const read = old.reader.read.bind(old.reader);
  spyOn(old.reader, 'read').mockImplementation(async (name) => { await gate.promise; return read(name); });
  const pending = request('/assets/draw.js?版本=1');
  expect(old.activeRequests).toBe(1);
  const drained = host.unmountCapsule('旧');
  expect(old.draining).toBe(true);
  expect((await request('/assets/draw.js').done).status).toBe(503);
  expect(await host.unmountCapsule('旧', 5)).toBe(false);
  expect(() => host.mountCapsule(next)).toThrow();
  gate.resolve();
  expect((await pending.done).body.toString()).toBe('绘图旧');
  expect(await drained).toBe(true);
  expect(release).toHaveBeenCalledTimes(1);
  host.mountCapsule(next);
  const response = await request('/assets/draw.js').done;
  expect(response.body.toString()).toBe('绘图新');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(next.activeRequests).toBe(0);
});

test('中止、异常及结束重复到达时租约只释放一次', async () => {
  const mount = await makeMount('甲');
  host.mountCapsule(mount);
  const gate = Promise.withResolvers<Buffer>();
  spyOn(mount.reader, 'read').mockReturnValue(gate.promise);
  const { res, done } = request('/assets/app.js');
  const drain = host.unmountCapsule('甲');
  res.emit('close');
  res.emit('finish');
  res.emit('error', new Error('中止'));
  await done;
  gate.resolve(Buffer.from('迟到'));
  expect(await drain).toBe(true);
  expect(mount.activeRequests).toBe(0);
  expect(res.body.length).toBe(0);
});

test('按读复核入口与懒加载文件，篡改不返回任何字节并通知恢复', async () => {
  const mount = await makeMount('甲');
  const invalid = mock(() => {});
  host.mountCapsule(mount, undefined, invalid);
  for (const name of ['index.html', 'assets/app.js', 'assets/draw.js']) {
    const file = path.join(mount.rootDir, name);
    await fs.writeFile(file, Buffer.alloc((await fs.stat(file)).size, 65));
    const response = await request('/' + name).done;
    expect(response.status).toBe(500);
    expect(response.body.length).toBe(0);
  }
  expect(invalid).toHaveBeenCalledTimes(3);
});

test('命中入口缓存时直接发送同一份已验字节，拒绝非导航回退、越界路径和写请求', async () => {
  const mount = await makeMount('甲', false, 1024);
  host.mountCapsule(mount);
  const bytes = await mount.reader.read('assets/app.js');
  await fs.writeFile(path.join(mount.rootDir, 'assets/app.js'), '篡改');
  expect((await request('/assets/app.js').done).body).toBe(bytes);
  const head = await request('/assets/app.js', {}, 'HEAD').done;
  expect(head.body.length).toBe(0);
  expect(head.headers.get('content-length')).toBe(String(bytes.length));
  expect((await request('/wiki/x', { accept: 'text/html', 'sec-fetch-mode': 'cors' }).done).status).toBe(404);
  expect((await request('/assets/不存在.js', { accept: 'text/html' }).done).status).toBe(403);
  expect((await request('/assets/missing.js', { accept: 'text/html' }).done).status).toBe(404);
  expect((await request('/%2e%2e/a').done).status).toBe(403);
  expect((await request('/%zz').done).status).toBe(400);
  expect((await request('/index.html', {}, 'POST').done).status).toBe(405);
});

test('拒绝伪造主机、跨站请求及非法升级，检查在读取共享 Cookie 之前完成', async () => {
  for (const headers of [
    { host: 'localhost:39201' }, { host: '127.0.0.1:392010' }, { origin: origin + '.example' },
    { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' },
    { referer: 'https://example.org/' },
  ]) {
    const extra = { origin, ...headers };
    expect((await request('/api/doc', extra).done).status).toBe(403);
    const client = new PassThrough();
    server.emit('upgrade', incoming('/collab', { upgrade: 'websocket', ...extra }), client, Buffer.alloc(0));
    expect(client.destroyed).toBe(true);
  }
  expect((await request('/socket.io', {}).done).status).toBe(403);
  expect((await request('/api/doc', { origin }, 'TRACE').done).status).toBe(403);
  expect((await request('/apiX', { origin }).done).status).toBe(503);
  expect(cookies.get).not.toHaveBeenCalled();
});

test('仅明确的顶层授权回调可跨站，切换账号后未完成的 Cookie 读取不能发起代理', async () => {
  const headers = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document',
    'sec-fetch-site': 'cross-site', referer: 'https://sso.lecspace.top/' };
  expect((await request('/api/auth/lec-sso/callback?code=1', headers).done).status).toBe(403);
  const gate = Promise.withResolvers<never[]>();
  cookies.get.mockReturnValueOnce(gate.promise);
  const { res } = request('/api/auth/lec-sso/callback?code=1&state=2', headers);
  const destroy = mock(() => {});
  Object.assign(res, { destroy });
  expect(cookies.get).toHaveBeenCalledTimes(1);
  await host.invalidateSessionCookies();
  gate.resolve([]);
  await Bun.sleep(1);
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(http.request).toHaveBeenCalledTimes(1);
});

test('胶囊切账号排空已发出的写入，旧请求的迟到响应不能向任一端写入 Cookie', async () => {
  const mount = await makeMount('甲');
  host.mountCapsule(mount);
  const issued = Promise.withResolvers<void>();
  cookies.set.mockReturnValueOnce(issued.promise);
  const replies: Array<(res: PassThrough) => void> = [];
  spyOn(http, 'request').mockImplementation((_options, respond) => {
    replies.push(respond);
    const stream = Object.assign(new PassThrough(), { setTimeout() {} });
    stream.resume();
    return stream as never;
  });
  const first = request('/api/issued', { origin });
  const late = request('/api/late', { origin });
  await Bun.sleep(1);
  const respond = (index: number) => {
    const stream = Object.assign(new PassThrough(), {
      headers: { 'set-cookie': ['sid=' + index] }, statusCode: 200,
    });
    replies[index]!(stream);
    stream.end();
  };
  respond(0);
  await first.done;
  expect(cookies.set).toHaveBeenCalledTimes(1);
  let drained = false;
  const reset = host.invalidateSessionCookies().then(() => { drained = true; });
  await Promise.resolve();
  expect(drained).toBe(false);
  issued.resolve();
  await reset;
  respond(1);
  expect((await late.done).headers.has('set-cookie')).toBe(false);
  expect(cookies.set).toHaveBeenCalledTimes(1);
});
