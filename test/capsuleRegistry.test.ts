import { afterEach, expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256Hex } from '../electron/archive/secureZipExtractor';
import { capsuleKeys, createCapsuleKeyResolver } from '../electron/capsules/capsuleKeys';
import { CapsuleRegistry } from '../electron/capsules/capsuleRegistry';
import { lecDocChannelConfig, loadCapsuleSeed } from '../electron/capsules/capsuleSeed';
import { CapsuleStore } from '../electron/capsules/capsuleStore';
import type { CapsuleChannelState, CapsulePersistencePort, CapsuleScope } from '../electron/capsules/capsuleTypes';
import { verifyCapsulePolicy, verifyFilesManifest } from '../electron/capsules/capsuleVerifier';
import type { CapsuleSource } from '../electron/capsules/sources/orbitCapsuleSource';
import { LocalDB } from '../electron/storage/localDb';
import { a, b, fakeSource, first, manifest, trust } from './helpers/capsule';

const demo = {
  channel: 'test-tools', distDirName: 'tools-dist', seedFileName: 'tools.json',
  bridgeProtocols: [1], apiContracts: [1],
};
const scope = { ...trust.scope, channel: demo.channel };
const pair = generateKeyPairSync('ed25519');
// 两环故意采用相同的 keyId，不能按 keyId 全局缓存公钥。
const demoKeys = new Map([[a.envelope.keyId, pair.publicKey]]);
const keys = createCapsuleKeyResolver({
  staging: new Map([[trust.scope.channel, trust.keys], [demo.channel, demoKeys], ['disabled', new Map()]]),
});
const files = manifest(first, demo.channel);
const target = { ...a.policy.target, filesSha256: sha256Hex(files) };

function signed(channel = demo.channel, artifact = target) {
  const policy = { ...a.policy, channel, target: artifact };
  const bytes = Buffer.from('Orbit Capsule/v1\0' + JSON.stringify(policy));
  return { ...a.envelope, payload: bytes.toString('base64url'), signature: sign(null, bytes, pair.privateKey).toString('base64url') };
}

function clock() {
  let now = 0;
  const tasks = new Map<() => void, number>();
  return {
    tasks, now: () => now, random: () => 0.5,
    schedule(delay: number, work: () => void) {
      tasks.set(work, now + delay);
      return () => { tasks.delete(work); };
    },
    tick(ms: number) {
      now += ms;
      for (const [work, deadline] of tasks) {
        if (now < deadline) continue;
        tasks.delete(work);
        work();
      }
    },
  };
}

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function setup() {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-registry-'));
  const resources = path.join(userData, 'resources');
  const db = new LocalDB(userData);
  const time = clock();
  const requests: Array<[string, string | undefined]> = [];
  function createSource(binding: CapsuleScope): CapsuleSource {
    const { channel } = binding;
    return {
      ...fakeSource(), ...binding,
      async fetchPolicy(etag) {
        requests.push([channel, etag]);
        if (etag) return { notModified: true };
        const envelope = channel === demo.channel ? signed() : a.envelope;
        return { notModified: false, bytes: Buffer.from(JSON.stringify(envelope)), etag: '"' + channel + '"' };
      },
      async fetchFilesManifest(id) { return manifest(id, channel); },
    };
  }
  const registry = new CapsuleRegistry({
    environment: 'staging', userData, resources, persistence: db, orbitVersion: '1.1.0',
    clock: time, keys, createSource,
  });
  const doc = registry.register(lecDocChannelConfig);
  const tools = registry.register(demo);
  cleanup.push(async () => {
    registry.dispose();
    for (const { store } of [doc, tools]) await store.collect().catch(() => {});
    db.close();
    await fs.rm(userData, { recursive: true, force: true });
  });
  return { registry, doc, tools, time, requests, resources, db };
}

test('同序号和 ZIP 的两渠道分别验签、安装、条件请求、挂载、隔离与回收', async () => {
  const { registry, doc, tools, requests } = await setup();
  expect(registry.get(demo.channel)).toBe(tools);
  expect(doc.health).not.toBe(tools.health);
  const check = () => Promise.all([doc.manager.checkForUpdate(), tools.manager.checkForUpdate()]);
  await check();
  await check();
  for (const { store } of [doc, tools]) {
    const { channel } = store.scope;
    const etag = '"' + channel + '"';
    expect(store.state()).toMatchObject({ highestPolicySeq: 1, stagedArtifactId: first, etag });
    expect(requests.filter(([name]) => name === channel)).toEqual([[channel, undefined], [channel, etag]]);
    const json = await fs.readFile(path.join(store.paths.artifact(first), 'files.json'));
    expect(json).toEqual(manifest(first, channel));
  }
  expect(doc.store.paths.artifact(first)).not.toBe(tools.store.paths.artifact(first));
  expect(() => doc.store.trusted(demoKeys)).toThrow(/签名/);
  expect(() => tools.store.trusted(trust.keys)).toThrow(/签名/);
  expect(() => tools.store.accept(doc.store.trusted(trust.keys)!, demoKeys, null, 1)).toThrow(/作用域/);
  const mounted = await doc.manager.prepareMount();
  if (mounted.kind !== 'local') throw new Error('云文档挂载失败');
  await doc.manager.confirmHealthy(mounted.mount.boot);
  expect(tools.store.state()).toMatchObject({ activeArtifactId: null, lastKnownGoodId: null, stagedArtifactId: first });
  const other = await tools.manager.prepareMount();
  if (other.kind !== 'local') throw new Error('虚拟渠道挂载失败');
  await tools.manager.recordFailure(other.mount.boot, 'integrity');
  await tools.manager.releaseMount(other.mount.mountId);
  await tools.store.collect();
  expect(await fs.readdir(tools.store.paths.artifacts)).toEqual([]);
  expect(tools.store.records()[0].failedVersions[0].quarantined).toBe(true);
  expect(await tools.manager.prepareMount()).toMatchObject({ kind: 'recovery', shouldDownload: false });
  expect(doc.store.records()[0].failedVersions).toEqual([]);
  expect(doc.store.state()).toMatchObject({ activeArtifactId: first, lastKnownGoodId: first });
  expect(await fs.readdir(doc.store.paths.artifacts)).toEqual([first]);
  registry.dispose();
  expect(doc.store.state().activeArtifactId).toBeNull();
});

test('专属环拒绝跨环试钥，未配置时只回落同环境平台环，签名及清单必须匹配渠道', () => {
  expect([...keys('production', demo.channel).keys()]).toEqual([...capsuleKeys('production').keys()]);
  expect([...keys('staging', 'other').keys()]).toEqual(['staging-v1', 'staging-v2']);
  expect(keys('staging', 'disabled').size).toBe(0);
  const ring = keys('staging', demo.channel);
  expect(ring.has('staging-v1')).toBe(false);
  expect(() => verifyCapsulePolicy({ ...signed(), keyId: 'staging-v1' }, ring, scope)).toThrow(/密钥/);
  expect(() => verifyCapsulePolicy(signed(), keys('production', demo.channel), scope)).toThrow(/密钥/);
  expect(() => verifyCapsulePolicy(signed('lec-doc'), ring, scope)).toThrow(/渠道/);
  expect(() => verifyCapsulePolicy(signed('admin'), ring, { ...scope, channel: 'admin' })).toThrow(/字段/);
  expect(() => verifyFilesManifest(manifest(first), a.policy.target, scope)).toThrow(/渠道/);
});

test('注册拒绝重复作用域、危险资源名与跨渠道别名，同名渠道可在不同环境独立存在', async () => {
  const { registry, tools, resources } = await setup();
  expect(() => registry.register(demo)).toThrow(/重复/);
  const extra = { ...demo, channel: 'extra', seedFileName: 'extra.json', distDirName: 'extra-dist' };
  for (const name of ['a/b', 'a\\b', '..', 'x..y', '/root', 'C:', '.', 'NUL', '', 'TOOLS-DIST', 'lec-doc-seed.json']) {
    expect(() => registry.register({ ...extra, seedFileName: name })).toThrow();
    expect(() => registry.register({ ...extra, distDirName: name })).toThrow();
  }
  for (const channel of ['admin', 'A', '../x', '-a', 'x'.repeat(65)]) {
    expect(() => registry.register({ ...extra, channel })).toThrow(/渠道/);
  }
  const production = registry.register({ ...extra, channel: demo.channel }, 'production');
  expect(registry.get(demo.channel, 'production')).toBe(production);
  expect(production.store.paths.artifacts).not.toBe(tools.store.paths.artifacts);
  const dir = path.join(resources, demo.distDirName);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'index.html'), '<!--window-config--><main>A</main>');
  const meta = path.join(resources, demo.seedFileName);
  const seed = { kind: 'signed', schemaVersion: 1, policy: signed(), filesManifest: JSON.parse(files.toString()) };
  await fs.writeFile(meta, JSON.stringify(seed));
  const binding = { scope, keys: demoKeys, config: demo };
  expect((await loadCapsuleSeed(resources, true, binding, true)).rootDir).toBe(dir);
  await expect(loadCapsuleSeed(resources, true, trust)).rejects.toThrow(/缺少/);
  await fs.writeFile(meta, JSON.stringify({ ...seed, policy: signed(scope.channel, a.policy.target),
    filesManifest: JSON.parse(manifest(first).toString()) }));
  await expect(loadCapsuleSeed(resources, true, binding)).rejects.toThrow(/渠道/);
  await fs.writeFile(meta, JSON.stringify({ kind: 'development', schemaVersion: 1, channel: 'lec-doc',
    builtAt: new Date().toISOString() }));
  await expect(loadCapsuleSeed(resources, false, binding)).rejects.toThrow(/开发种子/);
});

test('capsule.updated 按渠道合并提示，在途只追加一次检查，伪造序号无法替代验签', async () => {
  const { registry, doc, tools, time } = await setup();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  let calls = 0;
  doc.source.fetchPolicy = async () => {
    calls++;
    if (calls === 1) {
      started.resolve();
      await release.promise;
      return { notModified: false, bytes: Buffer.from(JSON.stringify(signed('lec-doc'))), etag: '"假"' };
    }
    return { notModified: false, bytes: Buffer.from(JSON.stringify(b.envelope)), etag: '"真"' };
  };
  doc.manager.onProgress(({ phase }) => { if (phase === 'Staged') finished.resolve(); });
  for (const seq of [0, -1, 1.1, Infinity, Number.MAX_SAFE_INTEGER + 1]) registry.notifyUpdated('lec-doc', seq);
  registry.notifyUpdated('unknown', 1);
  registry.notifyUpdated('admin', 1);
  expect(time.tasks.size).toBe(0);
  const burst = () => {
    for (const seq of [2, 2, 1, Number.MAX_SAFE_INTEGER]) registry.notifyUpdated('lec-doc', seq);
  };
  burst();
  registry.notifyUpdated(demo.channel, 5);
  expect(time.tasks.size).toBe(2);
  time.tick(1000);
  await started.promise;
  await tools.manager.checkForUpdate();
  expect(tools.store.state().highestPolicySeq).toBe(1);
  expect(doc.store.state().highestPolicySeq).toBe(0);
  burst();
  time.tick(1000);
  burst();
  expect(calls).toBe(1);
  expect(time.tasks.size).toBe(0);
  release.resolve();
  await finished.promise;
  expect(calls).toBe(2);
  expect(doc.store.state()).toMatchObject({ highestPolicySeq: 2, etag: '"真"' });
  expect(time.tasks.size).toBe(0);
});

test('唤醒与网络恢复覆盖所有渠道，退出取消后台任务、挂起的推送与在途检查', async () => {
  const { registry, doc, time } = await setup();
  const started = Promise.withResolvers<AbortSignal>();
  doc.source.fetchPolicy = async (_, signal) => {
    started.resolve(signal!);
    await new Promise<void>((resolve) => signal!.addEventListener('abort', () => resolve(), { once: true }));
    return { notModified: true };
  };
  registry.start();
  registry.onSuspend();
  registry.onResume();
  registry.onNetworkRestored();
  expect([...time.tasks.values()].sort((a, b) => a - b)).toEqual([2000, 2000, 4000, 4000, 5000, 5000, 1800000, 1800000]);
  const check = doc.manager.checkForUpdate();
  const signal = await started.promise;
  registry.notifyUpdated('lec-doc', 1);
  time.tick(1000);
  registry.notifyUpdated(demo.channel, 2);
  registry.dispose();
  expect(signal.aborted).toBe(true);
  await check;
  expect(time.tasks.size).toBe(0);
  expect(doc.store.state().highestPolicySeq).toBe(0);
});

test('持久化端口可独立替换，胶囊内核无具体数据库或 Electron 依赖', async () => {
  let saved: CapsuleChannelState | null = null;
  const port: CapsulePersistencePort = {
    isPersistent: () => true,
    getCapsuleChannel: () => saved,
    listCapsuleArtifacts: () => [],
    saveCapsuleChannel(state) { saved = state; },
  };
  const store = new CapsuleStore(port, os.tmpdir(), trust.scope);
  store.accept(verifyCapsulePolicy(a.envelope, trust.keys, trust.scope), trust.keys, '"一"', 1);
  expect(store.trusted(trust.keys)?.policy).toEqual(a.policy);
  const root = path.join(import.meta.dir, '../electron/capsules');
  for (const name of await fs.readdir(root, { recursive: true })) {
    if (!name.endsWith('.ts')) continue;
    const source = await fs.readFile(path.join(root, name), 'utf8');
    expect(source).not.toMatch(/storage\/localDb|['"]electron['"]|Electron\./);
  }
});
