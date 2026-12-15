import { afterEach, expect, test } from 'bun:test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256Hex } from '../electron/archive/secureZipExtractor';
import { CapsuleHttpError, OrbitCapsuleSource } from '../electron/capsules/sources/orbitCapsuleSource';

const id = 'a'.repeat(64);
const original = globalThis.fetch;
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-source-'));
const part = path.join(root, 'test.part');
afterEach(async () => {
  globalThis.fetch = original;
  await fs.rm(root, { recursive: true, force: true });
});

const source = new OrbitCapsuleSource({ environment: 'production', channel: 'lec-doc' });

function mock(handler: (url: string, options: RequestInit) => Response) {
  globalThis.fetch = (async (url: string, options: RequestInit) => handler(url, options)) as typeof fetch;
}

test('生产源固定、预发只允许宿主指定的 HTTPS 基址，拒绝路径注入', async () => {
  for (const config of [
    { environment: 'production', origin: 'https://other.example' },
    { environment: 'production', origin: '' },
    { environment: 'staging' },
    { environment: 'staging', origin: 'https://other.example/?a' },
    { environment: 'staging', origin: 'https://other.example/..' },
    { environment: 'staging', origin: 'http://127.0.0.1' },
    { environment: 'staging', origin: 'https://other.example/path' },
    { environment: 'staging', origin: 'https://user@other.example' },
  ]) expect(() => new OrbitCapsuleSource({ ...config, channel: 'lec-doc' } as never)).toThrow();
  for (const channel of ['admin', '', '-x', 'a/b', '..', 'x?y', 'A', 'x'.repeat(65)]) {
    expect(() => new OrbitCapsuleSource({ environment: 'production', channel })).toThrow(/渠道/);
  }
  await expect(source.fetchFilesManifest('../policy')).rejects.toThrow(/摘要/);
  await expect(source.downloadZip('A'.repeat(64), part)).rejects.toThrow(/摘要/);
});

test('仅访问固定端点，省略凭据、手动重定向、按条件返回未修改', async () => {
  const requests: string[] = [];
  mock((url, options) => {
    requests.push(url);
    expect(options.credentials).toBe('omit');
    expect(options.redirect).toBe('manual');
    if (new Headers(options.headers).get('If-None-Match') === '"v1"') return new Response(null, { status: 304 });
    return new Response('内容', { headers: { ETag: '"v1"' } });
  });
  const bytes = Buffer.from('内容');
  expect(await source.fetchPolicy()).toEqual({ notModified: false, bytes, etag: '"v1"' });
  expect(await source.fetchPolicy('"v1"')).toEqual({ notModified: true });
  expect(await source.fetchFilesManifest(id)).toEqual(bytes);
  await fs.mkdir(root, { recursive: true });
  const progress: number[] = [];
  expect(await source.downloadZip(id, part, { onProgress: (n) => progress.push(n) }))
    .toEqual({ bytes: bytes.length, sha256: sha256Hex(bytes) });
  expect(await fs.readFile(part)).toEqual(bytes);
  expect(progress.at(-1)).toBe(bytes.length);
  const prefix = 'https://orbit.lecspace.top/api/capsules/v1/lec-doc/';
  expect(requests).toEqual(['policy.json', 'policy.json', `artifacts/${id}.files.json`, `artifacts/${id}.zip`]
    .map((name) => prefix + name));
});

test('虚拟渠道使用独立预发路由，无条件请求不能接受 304', async () => {
  const staging = new OrbitCapsuleSource({ environment: 'staging', channel: 'demo-2', origin: 'https://test.example:8080' });
  mock((url) => {
    expect(url).toBe('https://test.example:8080/api/capsules/v1/demo-2/policy.json');
    return new Response(null, { status: 304 });
  });
  await expect(staging.fetchPolicy()).rejects.toThrow(/缓存/);
  mock(() => new Response(null, { status: 304, headers: { ETag: '"other"' } }));
  await expect(staging.fetchPolicy('"demo"')).rejects.toThrow(/缓存/);
});

test('运行时遇到网关错误直接报告 HTTP 状态，不执行打包脚本的重试', async () => {
  let calls = 0;
  mock(() => {
    calls++;
    return new Response(null, { status: 503 });
  });
  const result = source.fetchPolicy();
  await expect(result).rejects.toBeInstanceOf(CapsuleHttpError);
  await expect(result).rejects.toMatchObject({ status: 503, message: '胶囊请求失败（HTTP 503）' });
  expect(calls).toBe(1);
});

test('拒绝跨源、降级和跳出固定路径的重定向，不向新地址重发', async () => {
  let calls = 0;
  for (const location of ['https://elsewhere.test/', 'http://orbit.lecspace.top/', '/api/other']) {
    mock(() => {
      calls++;
      return new Response(null, { status: 302, headers: { location } });
    });
    await expect(source.fetchPolicy()).rejects.toThrow(/重定向/);
  }
  expect(calls).toBe(3);
});

test('伪造较小的响应长度也无法突破策略、清单与 ZIP 实际字节上限', async () => {
  await fs.mkdir(root, { recursive: true });
  for (const [size, request] of [
    [65536, () => source.fetchPolicy()],
    [2 * 1024 * 1024, () => source.fetchFilesManifest(id)],
    [32 * 1024 * 1024, () => source.downloadZip(id, part)],
  ] as const) {
    mock(() => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(size));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    }), { headers: { 'Content-Length': '1' } }));
    await expect(request()).rejects.toThrow(/上限/);
  }
  expect(await fs.readdir(root)).toEqual([]);
});

test('下载可中途取消并关闭和清除临时文件，不覆盖调用前存在的文件', async () => {
  await fs.mkdir(root, { recursive: true });
  const controller = new AbortController();
  mock(() => new Response('测试内容'));
  await expect(source.downloadZip(id, part, {
    signal: controller.signal, onProgress: () => controller.abort(),
  })).rejects.toThrow();
  expect(await fs.readdir(root)).toEqual([]);
  await fs.writeFile(part, '不可覆盖');
  await expect(source.downloadZip(id, part)).rejects.toThrow();
  expect(await fs.readFile(part, 'utf8')).toBe('不可覆盖');
});

test('分块下载按顺序写入并增量计算摘要，进度报告实际累计字节', async () => {
  await fs.mkdir(root, { recursive: true });
  const chunks = [Buffer.alloc(17000, 1), Buffer.alloc(70000, 2), Buffer.alloc(5, 3)];
  mock(() => new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  })));
  const progress: number[] = [];
  const result = await source.downloadZip(id, part, { onProgress: (n) => progress.push(n) });
  const expected = Buffer.concat(chunks);
  expect(await fs.readFile(part)).toEqual(expected);
  expect(result).toEqual({ bytes: 87005, sha256: sha256Hex(expected) });
  expect(progress).toEqual([17000, 87000, 87005]);
});
