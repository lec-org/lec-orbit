import { afterEach, expect, test } from 'bun:test';
import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalDB } from '../electron/storage/localDb';
import { CapsuleStore } from '../electron/capsules/capsuleStore';
import { verifyCapsulePolicy } from '../electron/capsules/capsuleVerifier';
import vector from '../server/scripts/capsule/policy-vector.json';

const scope = { environment: 'staging', channel: 'lec-doc' } as const;
const keys = new Map([[vector.keyId, createPublicKey(vector.publicKeyPem)]]);
const [a, b, rollback] = vector.samples.map(({ envelope }) => verifyCapsulePolicy(envelope, keys, scope));
const first = a.policy.target.artifactId;
const second = b.policy.target.artifactId;
const boot = (artifactId: string) => ({ artifactId, mountId: '挂载', attemptId: '尝试', startedAt: 1, stage: 'H0' as const });
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const task of cleanup.splice(0)) await task();
});

async function setup(options?: ConstructorParameters<typeof CapsuleStore>[3]) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-store-'));
  const db = new LocalDB(dir);
  cleanup.push(async () => {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const store = new CapsuleStore(db, dir, scope, options);
  await store.recover();
  await store.collect();
  async function stage(policy: typeof a) {
    store.accept(policy, keys, null, 1);
    await fs.mkdir(store.paths.artifact(policy.policy.target.artifactId), { recursive: true });
    store.stage(policy, 2);
  }
  return { store, db, dir, stage };
}

test('断电恢复只保留已提交的健康记录，清理半包、垃圾和改名后未入库目录', async () => {
  const { store, dir, db, stage } = await setup();
  await stage(a);
  store.beginBoot(boot(first));
  store.healthy(boot(first), 3);
  store.accept(b, keys, null, 4);
  const { staging, trash, artifact, artifacts } = store.paths;
  await fs.mkdir(path.join(staging, '未提交'));
  await fs.rename(path.join(staging, '未提交'), artifact(second));
  await fs.mkdir(path.join(staging, '部分解压'));
  await fs.writeFile(path.join(staging, '下载.part'), '半包');
  await fs.mkdir(path.join(trash, '遗留'));
  db.close();
  const next = new LocalDB(dir);
  try {
    const recovered = new CapsuleStore(next, dir, scope);
    await recovered.recover();
    await recovered.collect();
    expect(recovered.state()).toMatchObject({
      stagedArtifactId: null, activeArtifactId: null, lastKnownGoodId: first, highestPolicySeq: 2,
    });
    expect(await fs.readdir(artifacts)).toEqual([first]);
    expect(await fs.readdir(staging)).toEqual([]);
    expect(await fs.readdir(trash)).toEqual([]);
    await fs.rm(artifact(first), { recursive: true });
    await recovered.recover();
    await recovered.collect();
    expect(recovered.state().lastKnownGoodId).toBeNull();
    expect(recovered.records()).toEqual([]);
  } finally { next.close(); }
});

test('未完成启动保护、重复健康晋升、上一健康和回滚指针互不混淆', async () => {
  const { store, stage } = await setup();
  await stage(a);
  store.beginBoot(boot(first));
  await store.recover();
  await store.collect();
  expect(store.state().activeArtifactId).toBeNull();
  expect(store.state().pendingBoot).toEqual(boot(first));
  expect(store.records()).toHaveLength(1);
  store.beginBoot(boot(first));
  store.healthy(boot(first), 3);
  await stage(b);
  expect(store.state()).toMatchObject({ activeArtifactId: first, stagedArtifactId: second, lastKnownGoodId: first });
  store.endMount(first);
  store.beginBoot(boot(second));
  expect(() => store.healthy(boot(first), 4)).toThrow(/失效/);
  store.healthy(boot(second), 5);
  store.beginBoot(boot(second));
  store.healthy(boot(second), 6);
  expect(store.state()).toMatchObject({ previousGoodId: first, lastKnownGoodId: second, pendingBoot: null });
  await stage(rollback);
  await store.collect();
  expect(store.records()).toHaveLength(2);
  expect(store.state()).toMatchObject({ stagedArtifactId: first, activeArtifactId: second });
  expect(() => store.accept(b, keys, null, 9)).toThrow(/重放/);
});

test('视图、排空请求和安装计数分别保护制品，重复释放不影响同类租约', async () => {
  const { store, stage } = await setup();
  await stage(a);
  const release = ['mountedViews', 'activeRequests', 'activeRequests', 'activeInstalls'].map((kind) =>
    store.lease(first, kind as Parameters<typeof store.lease>[1]));
  await stage(b);
  for (const done of release) {
    await store.collect();
    expect(store.records()).toHaveLength(2);
    done();
    done();
  }
  await store.collect();
  expect(await fs.readdir(store.paths.artifacts)).toEqual([second]);
});

test('Windows 改名被占用时有限退避，等待期间可提交新包，再次检查租约后才回收', async () => {
  let blocked = true;
  const delays: number[] = [];
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  let waiting!: () => void;
  const started = new Promise<void>((resolve) => { waiting = resolve; });
  const { store, stage } = await setup({
    async rename(from, dest) {
      if (blocked) throw Object.assign(new Error('占用'), { code: 'EBUSY' });
      await fs.rename(from, dest);
    },
    async sleep(ms) { delays.push(ms); waiting(); await gate; },
  });
  await stage(a);
  store.accept(b, keys, null, 3);
  const collecting = store.collect();
  await started;
  await store.serial(() => stage(b));
  expect(store.state().stagedArtifactId).toBe(second);
  expect(store.records().find((r) => r.artifactId === first)?.gcPending).toBe(true);
  resume();
  await collecting;
  expect(delays).toEqual([25, 100, 400]);
  blocked = false;
  const release = store.lease(first, 'activeInstalls');
  await store.collect();
  expect(store.records()).toHaveLength(2);
  release();
  await store.collect();
  expect(await fs.readdir(store.paths.artifacts)).toEqual([second]);
});

test('Windows 拒绝删除或目录非空时留在回收目录，解锁后空闲清理', async () => {
  let calls = 0;
  const { store, stage } = await setup({
    async remove(name) {
      calls++;
      if (calls < 5) throw Object.assign(new Error('删除受阻'), { code: calls === 1 ? 'EPERM' : 'ENOTEMPTY' });
      await fs.rm(name, { recursive: true, force: true });
    },
    async sleep() {},
  });
  await stage(a);
  await stage(b);
  await store.collect();
  expect(calls).toBe(4);
  expect(await fs.readdir(store.paths.trash)).toHaveLength(1);
  expect(store.records().map((r) => r.artifactId)).toEqual([second]);
  await store.collect();
  expect(await fs.readdir(store.paths.trash)).toEqual([]);
});

test('启动遗留半包被锁住时仍可继续安装，稍后只清理旧任务路径', async () => {
  let resume!: () => void;
  let signal!: () => void;
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  const waiting = new Promise<void>((resolve) => { signal = resolve; });
  let locked = true;
  const { store, stage } = await setup({
    async remove(file) {
      if (locked) throw Object.assign(new Error('旧半包占用'), { code: 'EPERM' });
      await fs.rm(file, { recursive: true, force: true });
    },
    async sleep() { signal(); await gate; },
  });
  await fs.writeFile(path.join(store.paths.staging, '旧.part'), '半包');
  await store.recover();
  await waiting;
  await fs.writeFile(path.join(store.paths.staging, '新.part'), '正在下载');
  await store.serial(() => stage(a));
  expect(store.state().stagedArtifactId).toBe(first);
  locked = false;
  resume();
  await store.collect();
  expect(await fs.readdir(store.paths.staging)).toEqual(['新.part']);
});

test('同摘要种子保留健康记录，热更副本待租约释放后回收', async () => {
  const { store, stage } = await setup();
  await stage(a);
  store.beginBoot(boot(first));
  store.healthy(boot(first), 3);
  const release = store.lease(first, 'mountedViews');
  store.registerSeed(a, 4);
  await store.collect();
  expect(await fs.readdir(store.paths.artifacts)).toEqual([first]);
  store.endMount(first);
  release();
  await store.collect();
  expect(await fs.readdir(store.paths.artifacts)).toEqual([]);
  expect(store.state().lastKnownGoodId).toBe(first);
  expect(store.records()[0]).toMatchObject({ artifactId: first, healthyAt: 3, gcPending: false });
});

test('单个回收目录发生非锁定错误不影响其余目录，下一轮继续清理', async () => {
  let fail = true;
  const { store, stage } = await setup({
    async remove(file) {
      if (fail && path.basename(file) === '受限') throw Object.assign(new Error('读取失败'), { code: 'EIO' });
      await fs.rm(file, { recursive: true, force: true });
    },
    async rename(from, to) {
      if (fail && path.basename(from) === first) throw Object.assign(new Error('访问失败'), { code: 'EACCES' });
      await fs.rename(from, to);
    },
  });
  await stage(a);
  store.accept(b, keys, null, 3);
  await fs.mkdir(store.paths.artifact(second));
  await fs.mkdir(path.join(store.paths.trash, '受限'));
  await fs.mkdir(path.join(store.paths.trash, '可删'));
  await store.collect();
  expect(await fs.readdir(store.paths.trash)).toEqual(['受限']);
  expect(await fs.readdir(store.paths.artifacts)).toEqual([first]);
  expect(store.records()[0].gcPending).toBe(true);
  fail = false;
  await store.collect();
  expect(await fs.readdir(store.paths.trash)).toEqual([]);
  expect(await fs.readdir(store.paths.artifacts)).toEqual([]);
});

test('回滚后再 publish 同一制品会原子保存已验签回滚证明，跨重启可验签并在后续新版本后自动清理', async () => {
  const pair = generateKeyPairSync('ed25519');
  const ring = new Map([[vector.keyId, createPublicKey(vector.publicKeyPem)], ['test-v2', pair.publicKey]]);
  const signPolicy = (policy: typeof a.policy) => {
    const bytes = Buffer.concat([Buffer.from('Orbit Capsule/v1\0'), Buffer.from(JSON.stringify(policy))]);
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
    ...b.policy, policySeq: 5, action: 'publish',
    target: { ...b.policy.target, revision: 5, artifactId: 'c'.repeat(64) },
  });
  const { store, db, dir } = await setup();
  store.accept(a, ring, '"1"', 1);
  store.accept(b, ring, '"2"', 2);
  store.accept(rollback, ring, '"3"', 3);
  const afterRepublish = store.accept(republishA, ring, '"4"', 4);
  expect(afterRepublish.rollbackProof?.payloadSha256).toBe(rollback.payloadSha256);
  // 幂等重复接收 seq=4 时保留回滚证明。
  expect(store.accept(republishA, ring, '"4"', 5).rollbackProof?.payloadSha256).toBe(rollback.payloadSha256);
  db.close();

  const reopened = new LocalDB(dir);
  try {
    const restored = new CapsuleStore(reopened, dir, scope);
    const loaded = restored.trustedState(ring);
    expect(loaded?.persisted.payloadSha256).toBe(republishA.payloadSha256);
    expect(loaded?.rollbackProof?.payloadSha256).toBe(rollback.payloadSha256);
    // 篡改库中的回滚证明时必须立即拒绝。
    const tampered = reopened.getCapsuleChannel(scope)!;
    reopened.saveCapsuleChannel({
      ...tampered,
      acceptedPolicy: { envelope: republishA.envelope, rollbackProof: a.envelope },
    });
    expect(() => restored.trustedState(ring)).toThrow(/防重放/);
    // 恢复合法证明并接收 seq=5(rev=5) 后自动剥离不再需要的回滚证明。
    reopened.saveCapsuleChannel({
      ...tampered,
      acceptedPolicy: { envelope: republishA.envelope, rollbackProof: rollback.envelope },
    });
    const next = restored.accept(publishC, ring, '"5"', 6);
    expect(next.rollbackProof).toBeUndefined();
    expect(reopened.getCapsuleChannel(scope)?.acceptedPolicy).toEqual(publishC.envelope);
  } finally {
    reopened.close();
  }
});
