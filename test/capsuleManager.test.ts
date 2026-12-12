import { afterEach, expect, test } from 'bun:test';
import { createPublicKey } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256Hex } from '../electron/archive/secureZipExtractor';
import { CapsuleManager, type CapsuleClock } from '../electron/capsules/capsuleManager';
import { CapsuleStore } from '../electron/capsules/capsuleStore';
import { LecDocCapsuleSource, type CapsuleSource } from '../electron/capsules/sources/lecDocCapsuleSource';
import { LocalDB } from '../electron/storage/localDb';
import vector from './fixtures/capsule/policy-vector.json';

const scope = { environment: 'staging', channel: 'lec-doc' } as const;
const keys = new Map([[vector.keyId, createPublicKey(vector.publicKeyPem)]]);
const host = { orbitVersion: '1.1.0', bridgeProtocols: [1], apiContracts: [1] };
const [a, b, rollback] = vector.samples;
const first = a.policy.target.artifactId;
const second = b.policy.target.artifactId;
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));

// 由 LecDoc 第一阶段 createCapsule 对签名向量 A、B 的原始入口分别生成，测试无需相邻仓库。
const zips = new Map([
  [first, Buffer.from('UEsDBAoAAAAIAAAAISgQXoM8IAAAACIAAAAKAAAAaW5kZXguaHRtbLNR1NUtz8xLyS/XTc7PS8tM19W1s8lNzMyzc7TRB9MAUEsBAh4DCgAAAAgAAAAhKBBegzwgAAAAIgAAAAoAAAAAAAAAAAAAAKQBAAAAAGluZGV4Lmh0bWxQSwUGAAAAAAEAAQA4AAAASAAAAAAA', 'base64')],
  [second, Buffer.from('UEsDBAoAAAAIAAAAISjzWQyyIAAAACIAAAAKAAAAaW5kZXguaHRtbLNR1NUtz8xLyS/XTc7PS8tM19W1s8lNzMyzc7LRB9MAUEsBAh4DCgAAAAgAAAAhKPNZDLIgAAAAIgAAAAoAAAAAAAAAAAAAAKQBAAAAAGluZGV4Lmh0bWxQSwUGAAAAAAEAAQA4AAAASAAAAAAA', 'base64')],
]);

function manifest(id: string) {
  const html = Buffer.from(`<!--window-config--><main>${id === first ? 'A' : 'B'}</main>`);
  return encode({ schemaVersion: 1, channel: 'lec-doc', files: [
    { path: 'index.html', size: html.length, sha256: sha256Hex(html) },
  ] });
}

function fakeSource() {
  return {
    environment: scope.environment, policy: a, checks: 0, downloads: 0,
    async fetchPolicy() {
      this.checks++;
      return { notModified: false as const, bytes: encode(this.policy.envelope), etag: '"测试"' };
    },
    async fetchFilesManifest(id: string) { return manifest(id); },
    async downloadZip(id: string, dest: string, opts: Parameters<CapsuleSource['downloadZip']>[2]) {
      this.downloads++;
      const zip = zips.get(id)!;
      await fs.writeFile(dest, zip);
      opts.onProgress?.(zip.length);
      return { bytes: zip.length, sha256: sha256Hex(zip) };
    },
  };
}

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function setup(source: CapsuleSource, clock?: CapsuleClock, fallback = false, version = host.orbitVersion) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-manager-'));
  const db = new LocalDB(dir, fallback ? '缺失目录/orbit.db' : 'orbit.db');
  const store = new CapsuleStore(db, dir, scope);
  const options = { source, store, keys, host: { ...host, orbitVersion: version }, clock };
  const manager = new CapsuleManager(options);
  cleanup.push(async () => {
    manager.dispose();
    if (db.isPersistent()) await store.collect().catch(() => {});
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { manager, db, dir, store, options };
}

function gate() {
  let open!: () => void;
  const ready = new Promise<void>((resolve) => { open = resolve; });
  return { ready, open };
}

/** 禁止监听端口的沙箱仍用 Node 的 HTTP 客户端和服务端传输原始字节，仅将 TCP 换为双工流。 */
function localServer(routes: () => Record<string, { data: string; etag?: string }>, statuses: number[]) {
  function handle(request: Request) {
    const resource = routes()[new URL(request.url).pathname];
    if (!resource) return new Response(null, { status: 404 });
    if (resource.etag && request.headers.get('if-none-match') === resource.etag) {
      statuses.push(304);
      return new Response(null, { status: 304 });
    }
    statuses.push(200);
    return new Response(Buffer.from(resource.data, 'base64'), {
      headers: resource.etag ? { etag: resource.etag } : {},
    });
  }
  try {
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: handle });
    return { origin: server.url.origin, close: () => server.stop(true) };
  } catch (error) {
    if (!['EPERM', 'EACCES', 'EADDRINUSE'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
  const original = globalThis.fetch;
  const transport = `
    const { Duplex, PassThrough } = require('node:stream');
    const http = require('node:http');
    const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
    const a = new PassThrough(), b = new PassThrough();
    const server = http.createServer((req, res) => {
      const resource = input.routes[req.url];
      if (!resource || req.method !== 'GET') return res.writeHead(404).end();
      if (resource.etag && req.headers['if-none-match'] === resource.etag) return res.writeHead(304).end();
      if (resource.etag) res.setHeader('ETag', resource.etag);
      res.end(Buffer.from(resource.data, 'base64'));
    });
    server.emit('connection', Duplex.from({ readable: a, writable: b }));
    http.get(input.url, {
      headers: input.requestHeaders, createConnection: () => Duplex.from({ readable: b, writable: a }),
    }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => process.stdout.write(JSON.stringify({
        status: res.statusCode, headers: res.headers, data: Buffer.concat(chunks).toString('base64'),
      })));
    });
  `;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    const result = Bun.spawnSync(['node', '-e', transport], {
      stdin: encode({ url, requestHeaders: Object.fromEntries(request.headers), routes: routes() }),
    });
    if (result.exitCode) throw new Error('本地 HTTP 传输失败：' + result.stderr.toString());
    const { status, headers, data } = JSON.parse(result.stdout.toString());
    statuses.push(status);
    return new Response(status === 304 ? null : Buffer.from(data, 'base64'), { status, headers });
  }) as typeof fetch;
  return { origin: 'http://127.0.0.1', close: () => { globalThis.fetch = original; } };
}

test('本地 HTTP 拉取第三阶段信封和第一阶段 ZIP，安装、条件检查、固定挂载、排空再切换', async () => {
  let sample = a;
  const statuses: number[] = [];
  const server = localServer(() => {
    const base = '/api/lec/capsule/v1/';
    const id = sample.policy.target.artifactId;
    return {
      [base + 'policy.json']: { data: encode(sample.envelope).toString('base64'), etag: '"' + sample.policy.policySeq + '"' },
      [base + 'artifacts/' + id + '.files.json']: { data: manifest(id).toString('base64') },
      [base + 'artifacts/' + id + '.zip']: { data: zips.get(id)!.toString('base64') },
    };
  }, statuses);
  try {
    const source = new LecDocCapsuleSource({ environment: 'staging', testOrigin: server.origin });
    const { manager, store } = await setup(source);
    const progress: string[] = [];
    manager.onProgress((event) => progress.push(event.phase));
    await manager.checkForUpdate();
    expect(progress).toContain('Verifying');
    expect(progress).toContain('Extracting');
    expect(manager.getState().progress.phase).toBe('Staged');
    expect(store.state()).toMatchObject({ highestPolicySeq: 1, stagedArtifactId: first, etag: '"1"' });
    await manager.checkForUpdate();
    expect(statuses).toEqual([200, 200, 200, 304]);
    const initial = await manager.prepareMount();
    if (initial.kind !== 'local') throw new Error('首个挂载失败');
    const { mount } = initial;
    expect((await mount.reader.read('index.html')).toString()).toContain('<main>A</main>');
    await manager.confirmHealthy(mount.boot);
    const done = manager.retainRequest(mount.mountId);
    sample = b;
    await manager.checkForUpdate();
    expect(store.state()).toMatchObject({ stagedArtifactId: second, activeArtifactId: first, lastKnownGoodId: first });
    expect(await manager.releaseMount(mount.mountId)).toBe(false);
    expect(() => manager.retainRequest(mount.mountId)).toThrow(/排空/);
    await expect(manager.prepareMount()).rejects.toThrow(/排空/);
    done();
    done();
    const next = await manager.prepareMount();
    if (next.kind !== 'local') throw new Error('新挂载失败');
    expect(next.mount.artifactId).toBe(second);
    expect(next.mount.mountId).not.toBe(mount.mountId);
    expect(store.state().pendingBoot).toEqual(next.mount.boot);
    await manager.releaseMount(mount.mountId);
    await expect(manager.confirmHealthy(mount.boot)).rejects.toThrow(/失效/);
    expect(store.state().activeArtifactId).toBe(second);
  } finally {
    server.close();
  }
});

test('一百次并发检查共享在途 Promise，下载中同目标复查不重复下载，撤销立即取消且迟到任务不覆盖', async () => {
  const source = fakeSource();
  source.policy = b;
  const { manager, store } = await setup(source);
  const waiting = gate();
  const finish = gate();
  const repeated = gate();
  let oldSignal: AbortSignal | undefined;
  const download = source.downloadZip.bind(source);
  source.downloadZip = async (id, file, opts) => {
    if (id === second) {
      oldSignal = opts.signal;
      waiting.open();
      await finish.ready;
    }
    return download(id, file, opts);
  };
  const original = source.fetchPolicy.bind(source);
  source.fetchPolicy = async () => {
    const result = await original();
    if (source.checks === 2) repeated.open();
    return result;
  };
  const updates = Array.from({ length: 100 }, () => manager.checkForUpdate());
  expect(new Set(updates).size).toBe(1);
  await waiting.ready;
  expect(source.checks).toBe(1);
  const same = manager.checkForUpdate();
  await repeated.ready;
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(manager.getState().checking).toBe(false);
  source.policy = rollback;
  await manager.checkForUpdate();
  expect(oldSignal?.aborted).toBe(true);
  expect(store.state().stagedArtifactId).toBe(first);
  finish.open();
  await Promise.all([...updates, same]);
  expect(source.downloads).toBe(2);
  expect(store.state()).toMatchObject({ highestPolicySeq: 3, stagedArtifactId: first });
  expect(await fs.readdir(store.paths.staging)).toEqual([]);
  expect(await fs.readdir(store.paths.artifacts)).toEqual([first]);
});

test('更高序号改变目标时清空旧暂存，滞后信封与被篡改策略不能覆盖已接受策略', async () => {
  const source = fakeSource();
  const { manager, store } = await setup(source);
  await manager.checkForUpdate();
  source.policy = b;
  source.fetchFilesManifest = async () => { throw new Error('断网'); };
  await expect(manager.checkForUpdate()).rejects.toThrow(/断网/);
  expect(store.state()).toMatchObject({ highestPolicySeq: 2, stagedArtifactId: null });
  source.policy = a;
  await expect(manager.checkForUpdate()).rejects.toThrow(/重放/);
  source.policy = { ...a, envelope: vector.tampered };
  await expect(manager.checkForUpdate()).rejects.toThrow(/签名/);
  expect(store.state().highestPolicySeq).toBe(2);
  expect(store.state().lastCheckError).toContain('签名');
});

test('强制回滚下载失败仍保护当前编辑，重启后拒绝已撤销的健康包并可通过未修改响应重试', async () => {
  const source = fakeSource();
  source.policy = b;
  const { manager, store, options, dir } = await setup(source);
  await manager.checkForUpdate();
  const initial = await manager.prepareMount();
  if (initial.kind !== 'local') throw new Error('健康包挂载失败');
  await manager.confirmHealthy(initial.mount.boot);
  source.policy = rollback;
  const download = source.downloadZip.bind(source);
  source.downloadZip = async () => { throw new Error('下载中断'); };
  await expect(manager.checkForUpdate()).rejects.toThrow(/下载中断/);
  expect(manager.getState().progress.phase).toBe('Idle');
  expect(store.state()).toMatchObject({ activeArtifactId: second, highestPolicySeq: 3, lastKnownGoodId: second });
  await manager.releaseMount(initial.mount.mountId);
  await store.collect();
  manager.dispose();
  const db = new LocalDB(dir);
  const restarted = new CapsuleStore(db, dir, scope);
  const retry = new CapsuleManager({
    ...options, store: restarted, source: { ...source, downloadZip: download, async fetchPolicy(etag) {
      expect(etag).toBe('"测试"');
      return { notModified: true };
    } },
  });
  try {
    expect(await retry.prepareMount()).toMatchObject({ kind: 'recovery', reason: 'force' });
    await retry.checkForUpdate();
    expect(restarted.state().stagedArtifactId).toBe(first);
    await restarted.collect();
  } finally {
    retry.dispose();
    db.close();
  }
});

test('内存回退不请求、不推进；宿主过旧保留准入但不下载', async () => {
  const source = fakeSource();
  const { manager, db } = await setup(source, undefined, true);
  expect(db.engine).toBe('memory-fallback');
  manager.start();
  await manager.checkForUpdate();
  expect(source.checks).toBe(0);
  expect(manager.getState().persistent).toBe(false);
  expect(await manager.prepareMount()).toMatchObject({ kind: 'recovery', reason: 'untrusted' });
  const old = await setup(source, undefined, false, '0.2.10');
  await old.manager.checkForUpdate();
  expect(old.store.state().highestPolicySeq).toBe(1);
  expect(source.downloads).toBe(0);
  expect(await old.manager.prepareMount()).toMatchObject({ kind: 'recovery', targetCompatibility: 'too-old' });
});

test('兼容故障仅新宿主可复测一次，领取机会和启动记录原子落库', async () => {
  const { manager, options, store } = await setup(fakeSource());
  await manager.checkForUpdate();
  store.setFailures(first, [{
    artifactId: first, bridgeProtocol: 1, orbitVersion: '1.0.0', policySeq: 1, count: 2, reason: 'compatibility',
    firstFailedAt: 1, lastFailedAt: 2, quarantined: true,
  }]);
  expect(await manager.prepareMount()).toMatchObject({ kind: 'local', retest: true });
  expect(store.records()[0].failedVersions.at(-1)).toMatchObject({ orbitVersion: '1.1.0', retestAttempted: true });
  manager.dispose();
  const next = new CapsuleManager(options);
  expect(await next.prepareMount()).toMatchObject({ kind: 'recovery', shouldDownload: false });
  next.dispose();
});

test('可控时钟验证启动、唤醒、网络防抖、首次聚焦、再次聚焦节流、手动检查和周期抖动', async () => {
  let now = 0;
  const tasks = new Map<() => void, number>();
  const clock: CapsuleClock = {
    now: () => now, random: () => 0.5,
    schedule(delay, task) { tasks.set(task, now + delay); return () => { tasks.delete(task); }; },
  };
  const source = fakeSource();
  const { manager } = await setup(source, clock, false, '0.2.10');
  const advance = (delta: number) => {
    now += delta;
    for (const [task, time] of [...tasks]) {
      if (time > now) continue;
      tasks.delete(task);
      task();
    }
  };
  manager.start();
  expect([...tasks.values()]).toEqual([4000, 1_800_000]);
  manager.onDocumentFocus();
  await manager.checkForUpdate();
  manager.onDocumentFocus();
  expect(manager.getState().checking).toBe(false);
  await manager.checkForUpdate();
  expect(source.checks).toBe(2);
  advance(4000);
  expect(manager.getState().checking).toBe(true);
  await manager.checkForUpdate();
  manager.onResume();
  manager.onNetworkRestored();
  advance(1000);
  manager.onNetworkRestored();
  advance(1000);
  expect(manager.getState().checking).toBe(false);
  advance(1000);
  expect(manager.getState().checking).toBe(true);
  await manager.checkForUpdate();
  advance(2000);
  expect(manager.getState().checking).toBe(true);
  await manager.checkForUpdate();
  advance(450_000);
  manager.onDocumentFocus();
  expect(manager.getState().checking).toBe(true);
  await manager.checkForUpdate();
  advance(1_800_000 - now);
  await manager.checkForUpdate();
  expect(source.checks).toBe(7);
  expect([...tasks.values()]).toEqual([3_600_000]);
  manager.dispose();
  expect(tasks.size).toBe(0);
});

test('签名信封与防重放下限不一致时停止检查和挂载，不能从低序号重新开始', async () => {
  const source = fakeSource();
  const { manager, store, options, dir } = await setup(source);
  await manager.checkForUpdate();
  await store.collect();
  manager.dispose();
  const { Database } = require('bun:sqlite');
  const external = new Database(path.join(dir, 'orbit.db'));
  external.exec('UPDATE capsule_channels SET highest_policy_seq=99');
  external.close();
  const next = new CapsuleManager(options);
  await expect(next.checkForUpdate()).rejects.toThrow(/防重放/);
  expect(await next.prepareMount()).toMatchObject({ kind: 'recovery', reason: 'untrusted' });
  expect(source.checks).toBe(1);
  expect(store.state().highestPolicySeq).toBe(99);
  next.dispose();
});

test('重启复核损坏的待激活目录，离线回退上次健康版本且不改变线上目标', async () => {
  const source = fakeSource();
  const { manager, store, options } = await setup(source);
  await manager.checkForUpdate();
  const initial = await manager.prepareMount();
  if (initial.kind !== 'local') throw new Error('首个挂载失败');
  await manager.confirmHealthy(initial.mount.boot);
  await manager.releaseMount(initial.mount.mountId);
  source.policy = b;
  await manager.checkForUpdate();
  await store.collect();
  manager.dispose();
  await fs.writeFile(path.join(store.paths.artifact(second), 'files.json'), '损坏');
  const next = new CapsuleManager(options);
  const mounted = await next.prepareMount();
  expect(mounted).toMatchObject({ kind: 'local', mount: { artifactId: first } });
  expect(store.state()).toMatchObject({ highestPolicySeq: 2, stagedArtifactId: null, activeArtifactId: first });
  expect(source.checks).toBe(2);
  next.dispose();
});

test('改名已完成而 SQLite 提交被中断，重启不从无记录目录创建挂载', async () => {
  const { manager, store, options } = await setup(fakeSource());
  const original = store.stage.bind(store);
  const keep = store.lease(first, 'activeInstalls');
  store.stage = () => { throw new Error('模拟提交前断电'); };
  await expect(manager.checkForUpdate()).rejects.toThrow(/断电/);
  await store.collect();
  expect(await fs.readdir(store.paths.artifacts)).toEqual([first]);
  expect(store.records()).toHaveLength(0);
  expect(store.state().stagedArtifactId).toBeNull();
  keep();
  manager.dispose();
  store.stage = original;
  const restarted = new CapsuleManager(options);
  expect(await restarted.prepareMount()).toMatchObject({ kind: 'recovery', reason: 'unavailable' });
  await store.collect();
  expect(await fs.readdir(store.paths.artifacts)).toEqual([]);
  restarted.dispose();
});
