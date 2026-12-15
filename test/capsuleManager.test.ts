import { afterEach, expect, test } from 'bun:test';
import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { a, b, fakeSource, first, manifest, rollback, second, trust, zips } from './helpers/capsule';
import { buildTestZip } from './helpers/miniappZip';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256Hex } from '../electron/archive/secureZipExtractor';
import { CapsuleManager, type CapsuleClock } from '../electron/capsules/capsuleManager';
import { CapsuleStore } from '../electron/capsules/capsuleStore';
import { verifyCapsulePolicy } from '../electron/capsules/capsuleVerifier';
import { OrbitCapsuleSource, type CapsuleSource } from '../electron/capsules/sources/orbitCapsuleSource';
import { LocalDB } from '../electron/storage/localDb';
import { prepareLecDocSeed } from '../scripts/prepare-lec-doc-seed';
import vector from '../server/scripts/capsule/policy-vector.json';

const { scope, keys, config } = trust;
const host = { ...config, orbitVersion: '1.1.0' };
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));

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
  const original = globalThis.fetch;
  const server = localServer(() => {
    const base = '/api/capsules/v1/lec-doc/';
    const id = sample.policy.target.artifactId;
    return {
      [base + 'policy.json']: { data: encode(sample.envelope).toString('base64'), etag: '"' + sample.policy.policySeq + '"' },
      [base + 'artifacts/' + id + '.files.json']: { data: manifest(id).toString('base64') },
      [base + 'artifacts/' + id + '.zip']: { data: zips.get(id)!.toString('base64') },
    };
  }, statuses);
  try {
    const origin = 'https://staging.example';
    const fetchLocal = globalThis.fetch;
    globalThis.fetch = ((url: string, init: RequestInit) => {
      expect(url.startsWith(origin + '/')).toBe(true);
      return fetchLocal(server.origin + url.slice(origin.length), init);
    }) as typeof fetch;
    const source = new OrbitCapsuleSource({ ...scope, origin });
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
    globalThis.fetch = original;
  }
});

test('管理器拒绝跨环境或跨渠道分发源，无已验签缓存时拒绝 304', async () => {
  const { manager, store, options } = await setup(fakeSource());
  for (const patch of [{ environment: 'production' as const }, { channel: 'other' }]) {
    expect(() => new CapsuleManager({ ...options, source: { ...options.source, ...patch } })).toThrow(/环境或渠道/);
  }
  options.source.fetchPolicy = async () => ({ notModified: true });
  await expect(manager.checkForUpdate()).rejects.toThrow(/已验签策略/);
  expect(store.state().highestPolicySeq).toBe(0);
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
  manager.onFocus();
  await manager.checkForUpdate();
  manager.onFocus();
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
  manager.onFocus();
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

test('休眠后同策略和 304 直接空闲，不复核目录也不误报暂存，重开仍检查入口', async () => {
  const source = fakeSource();
  const { manager, store, options } = await setup(source);
  await manager.checkForUpdate();
  const initial = await manager.prepareMount();
  if (initial.kind !== 'local') throw new Error('挂载失败');
  await manager.confirmHealthy(initial.mount.boot);
  await manager.releaseMount(initial.mount.mountId);
  await store.collect();
  expect(store.state()).toMatchObject({ activeArtifactId: null, lastKnownGoodId: first });
  await fs.writeFile(path.join(store.paths.artifact(first), 'dist/index.html'), '损坏');
  const phases: string[] = [];
  manager.onProgress(({ phase }) => phases.push(phase));
  await manager.checkForUpdate();
  options.source.fetchPolicy = async () => ({ notModified: true });
  await manager.checkForUpdate();
  expect(phases).toEqual(['Checking', 'Idle', 'Checking', 'Idle']);
  expect(store.state().stagedArtifactId).toBeNull();
  expect(source.downloads).toBe(1);
  expect(store.records()[0].failedVersions).toEqual([]);
  expect(await manager.prepareMount()).toMatchObject({ kind: 'recovery', shouldDownload: false });
  expect(store.records()[0].failedVersions[0]).toMatchObject({ reason: 'integrity', quarantined: true });
});

test('休眠期间健康目录损坏，另一版本运行时回滚复用立即隔离并回收，后续检查不再重试坏包', async () => {
  const source = fakeSource();
  const { manager, store } = await setup(source);
  await manager.checkForUpdate();
  const initial = await manager.prepareMount();
  if (initial.kind !== 'local') throw new Error('挂载失败');
  await manager.confirmHealthy(initial.mount.boot);
  await manager.releaseMount(initial.mount.mountId);
  await fs.writeFile(path.join(store.paths.artifact(first), 'dist/额外文件'), '损坏');
  source.policy = b;
  await manager.checkForUpdate();
  expect(await manager.prepareMount()).toMatchObject({ kind: 'local', mount: { artifactId: second } });
  source.policy = rollback;
  await expect(manager.checkForUpdate()).rejects.toThrow(/清单外/);
  expect(store.state()).toMatchObject({ lastKnownGoodId: null, stagedArtifactId: null, activeArtifactId: second });
  await store.collect();
  expect(store.records().find((item) => item.artifactId === first)).toMatchObject({
    gcPending: true, failedVersions: [expect.objectContaining({ reason: 'integrity', quarantined: true })],
  });
  expect(await fs.readdir(store.paths.artifacts)).toEqual([second]);
  await manager.checkForUpdate();
  expect(source.downloads).toBe(2);
  expect(manager.getState().progress.phase).toBe('Idle');
});

test('种子 B 回滚至 A 后再 publish A 调整模式，重启不死锁且后续 publish C 正常升级', async () => {
  const pair = generateKeyPairSync('ed25519');
  const ring = new Map([[vector.keyId, createPublicKey(vector.publicKeyPem)], ['test-v2', pair.publicKey]]);
  const htmlC = Buffer.from('<!--window-config--><main>C</main>');
  const manifestC = encode({
    schemaVersion: 1, channel: scope.channel,
    files: [{ path: 'index.html', size: htmlC.length, sha256: sha256Hex(htmlC) }],
  });
  const zipC = buildTestZip([{ name: 'index.html', content: htmlC }]);
  const third = sha256Hex(zipC);
  const signPolicy = (policy: typeof a.policy) => {
    const bytes = Buffer.concat([Buffer.from('Orbit Capsule/v1\0'), encode(policy)]);
    const envelope = {
      keyId: 'test-v2', algorithm: 'Ed25519' as const,
      payload: bytes.toString('base64url'),
      signature: sign(null, bytes, pair.privateKey).toString('base64url'),
    };
    return verifyCapsulePolicy(envelope, ring, scope);
  };
  const republishA = signPolicy({
    ...a.policy, policySeq: 4, action: 'publish', mode: 'background',
    revokedArtifactIds: [second],
  });
  const publishC = signPolicy({
    ...b.policy, policySeq: 5, action: 'publish', mode: 'background',
    revokedArtifactIds: [second],
    target: {
      ...b.policy.target, revision: 5, artifactId: third, gitSha: '3333333',
      zipBytes: zipC.length, filesSha256: sha256Hex(manifestC), fileCount: 1, uncompressedBytes: htmlC.length,
    },
  });

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-rollback-repub-'));
  const resources = path.join(dir, 'resources');
  const seedFromDir = path.join(dir, 'seed-release');
  await fs.mkdir(path.join(seedFromDir, 'artifacts'), { recursive: true });
  await fs.writeFile(path.join(seedFromDir, 'policy.json'), encode(b.envelope));
  await fs.writeFile(path.join(seedFromDir, 'artifacts', second + '.files.json'), manifest(second));
  await fs.writeFile(path.join(seedFromDir, 'artifacts', second + '.zip'), zips.get(second)!);
  await prepareLecDocSeed({ fromDir: seedFromDir }, resources, { keys: ring, scope, config });

  let currentEnvelope = a.envelope;
  let currentEtag = '"1"';
  let checks = 0;
  const source: CapsuleSource = {
    ...scope,
    async fetchPolicy() {
      checks++;
      return { notModified: false as const, bytes: encode(currentEnvelope), etag: currentEtag };
    },
    async fetchFilesManifest(id) {
      return id === third ? manifestC : manifest(id);
    },
    async downloadZip(id, dest, opts) {
      const zip = id === third ? zipC : zips.get(id)!;
      await fs.writeFile(dest, zip);
      opts.onProgress?.(zip.length);
      return { bytes: zip.length, sha256: sha256Hex(zip) };
    },
  };

  let db = new LocalDB(dir);
  let store = new CapsuleStore(db, dir, scope);
  let manager = new CapsuleManager({ signedSeed: resources, source, store, keys: ring, host });
  cleanup.push(async () => {
    manager.dispose();
    if (db.isPersistent()) await store.collect().catch(() => {});
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  // 1) A(seq=1, rev=1) 先行入库，随后升级携带种子 B(seq=2, rev=2)。
  store.accept(verifyCapsulePolicy(a.envelope, ring, scope), ring, '"1"', 1);
  const mountedB = await manager.prepareMount();
  if (mountedB.kind !== 'local') throw new Error('种子 B 挂载失败');
  expect(mountedB.mount.artifactId).toBe(second);
  await manager.confirmHealthy(mountedB.mount.boot);
  await manager.releaseMount(mountedB.mount.mountId);
  expect(store.state().highestPolicySeq).toBe(2);

  // 2) 显式回滚至 A(seq=3, action='rollback', rev=1)。
  currentEnvelope = rollback.envelope;
  currentEtag = '"3"';
  await manager.checkForUpdate();
  const mountedA = await manager.prepareMount();
  if (mountedA.kind !== 'local') throw new Error('回滚 A 挂载失败');
  expect(mountedA.mount.artifactId).toBe(first);
  await manager.confirmHealthy(mountedA.mount.boot);
  await manager.releaseMount(mountedA.mount.mountId);

  // 3) 以 publish 重新发布 A(seq=4, action='publish', rev=1) 调整发布模式。
  currentEnvelope = republishA.envelope;
  currentEtag = '"4"';
  await manager.checkForUpdate();
  expect(store.state().highestPolicySeq).toBe(4);
  expect(store.trustedState(ring)?.rollbackProof?.policy.policySeq).toBe(3);

  // 4) 重启并执行 restore()：不应误判为非法降级死锁，仍可正常挂载 A。
  manager.dispose();
  db.close();
  db = new LocalDB(dir);
  store = new CapsuleStore(db, dir, scope);
  manager = new CapsuleManager({ signedSeed: resources, source, store, keys: ring, host });
  const restoredA = await manager.prepareMount();
  if (restoredA.kind !== 'local') throw new Error('重启后 A 挂载失败');
  expect(restoredA.mount.artifactId).toBe(first);
  expect((await restoredA.mount.reader.read('index.html')).toString()).toContain('<main>A</main>');
  expect(manager.admission()).toMatchObject({ targetId: first, force: false });
  await manager.releaseMount(restoredA.mount.mountId);

  // 5) 发布 C(seq=5, action='publish', rev=5)：正常拉取、安装并挂载 C。
  currentEnvelope = publishC.envelope;
  currentEtag = '"5"';
  await manager.checkForUpdate();
  expect(checks).toBe(3);
  const mountedC = await manager.prepareMount();
  if (mountedC.kind !== 'local') throw new Error('升级 C 挂载失败');
  expect(mountedC.mount.artifactId).toBe(third);
  expect((await mountedC.mount.reader.read('index.html')).toString()).toContain('<main>C</main>');
  expect(store.state().highestPolicySeq).toBe(5);
  expect(store.trustedState(ring)?.rollbackProof).toBeUndefined();
});

test('历史无回滚证明的种子/缓存冲突进入 untrusted 恢复态后，仍可拉取更高序号签名修复策略自愈', async () => {
  const pair = generateKeyPairSync('ed25519');
  const ring = new Map([[vector.keyId, createPublicKey(vector.publicKeyPem)], ['test-v2', pair.publicKey]]);
  const htmlC = Buffer.from('<!--window-config--><main>C-REPAIR</main>');
  const manifestC = encode({
    schemaVersion: 1, channel: scope.channel,
    files: [{ path: 'index.html', size: htmlC.length, sha256: sha256Hex(htmlC) }],
  });
  const zipC = buildTestZip([{ name: 'index.html', content: htmlC }]);
  const third = sha256Hex(zipC);
  const signPolicy = (policy: typeof a.policy) => {
    const bytes = Buffer.concat([Buffer.from('Orbit Capsule/v1\0'), encode(policy)]);
    const envelope = {
      keyId: 'test-v2', algorithm: 'Ed25519' as const,
      payload: bytes.toString('base64url'),
      signature: sign(null, bytes, pair.privateKey).toString('base64url'),
    };
    return verifyCapsulePolicy(envelope, ring, scope);
  };
  const legacyRepublishA = signPolicy({
    ...a.policy, policySeq: 4, action: 'publish', mode: 'background',
    revokedArtifactIds: [second],
  });
  const badDowngrade = signPolicy({
    ...a.policy, policySeq: 5, action: 'publish', mode: 'background',
    revokedArtifactIds: [second],
  });
  const repairC = signPolicy({
    ...b.policy, policySeq: 5, action: 'publish', mode: 'background',
    revokedArtifactIds: [second],
    target: {
      ...b.policy.target, revision: 5, artifactId: third, gitSha: '4444444',
      zipBytes: zipC.length, filesSha256: sha256Hex(manifestC), fileCount: 1, uncompressedBytes: htmlC.length,
    },
  });

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-conflict-repair-'));
  const resources = path.join(dir, 'resources');
  const seedFromDir = path.join(dir, 'seed-release');
  await fs.mkdir(path.join(seedFromDir, 'artifacts'), { recursive: true });
  await fs.writeFile(path.join(seedFromDir, 'policy.json'), encode(b.envelope));
  await fs.writeFile(path.join(seedFromDir, 'artifacts', second + '.files.json'), manifest(second));
  await fs.writeFile(path.join(seedFromDir, 'artifacts', second + '.zip'), zips.get(second)!);
  await prepareLecDocSeed({ fromDir: seedFromDir }, resources, { keys: ring, scope, config });

  let currentEnvelope = badDowngrade.envelope;
  let checks = 0;
  const source: CapsuleSource = {
    ...scope,
    async fetchPolicy(etag) {
      checks++;
      expect(etag).toBeUndefined();
      return { notModified: false as const, bytes: encode(currentEnvelope), etag: '"5"' };
    },
    async fetchFilesManifest(id) {
      return id === third ? manifestC : manifest(id);
    },
    async downloadZip(id, dest, opts) {
      const zip = id === third ? zipC : zips.get(id)!;
      await fs.writeFile(dest, zip);
      opts.onProgress?.(zip.length);
      return { bytes: zip.length, sha256: sha256Hex(zip) };
    },
  };

  const db = new LocalDB(dir);
  const store = new CapsuleStore(db, dir, scope);
  // 模拟修复前旧版本落盘的状态：仅有 seq=4 publish A，无 rollbackProof，而桌面端携带 seed B(seq=2, rev=2)。
  db.saveCapsuleChannel({
    ...store.state(),
    highestPolicySeq: 4,
    acceptedPolicy: legacyRepublishA.envelope,
    payloadSha256: legacyRepublishA.payloadSha256,
    etag: '"4"',
  });
  const manager = new CapsuleManager({ signedSeed: resources, source, store, keys: ring, host });
  cleanup.push(async () => {
    manager.dispose();
    if (db.isPersistent()) await store.collect().catch(() => {});
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  // 冲突态下禁止盲选，且不暴露受信任准入。
  expect(await manager.prepareMount()).toMatchObject({ kind: 'recovery', reason: 'untrusted', shouldDownload: false });
  expect(manager.admission()).toBeUndefined();
  // 仍能发出策略请求；但未授权降级 seq=5(publish rev=1) 仍被拒绝。
  await expect(manager.checkForUpdate()).rejects.toThrow(/降级/);
  expect(checks).toBe(1);
  // 拉取合法更高序号修复策略 C(seq=5, rev=5) 后解除死锁并正常挂载。
  currentEnvelope = repairC.envelope;
  await manager.checkForUpdate();
  expect(checks).toBe(2);
  const mounted = await manager.prepareMount();
  if (mounted.kind !== 'local') throw new Error('修复策略 C 挂载失败');
  expect(mounted.mount.artifactId).toBe(third);
  expect((await mounted.mount.reader.read('index.html')).toString()).toContain('C-REPAIR');
});
