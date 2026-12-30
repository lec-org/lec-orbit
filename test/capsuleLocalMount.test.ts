import { expect, test } from 'bun:test';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { verifyInstalled } from '../electron/capsules/capsuleInstaller';
import { prepareLecDocSeed } from '../scripts/prepare-lec-doc-seed';
import { b, first, second, setup, trust } from './helpers/capsule';

test('预热与打开只读本地缓存，不触发策略请求或下载', async () => {
  const { manager, source, store, restart } = await setup();
  await manager.checkForUpdate();
  expect(store.state().stagedArtifactId).toBe(first);
  const checks = source.checks;
  const downloads = source.downloads;
  let network = 0;
  source.fetchPolicy = async () => { network++; throw new Error('不应访问网络'); };
  source.downloadZip = async () => { network++; throw new Error('不应下载'); };
  const warm = restart();
  await warm.warmUp();
  const mounted = await warm.prepareMount();
  if (mounted.kind !== 'local') throw new Error('本地挂载失败');
  expect(mounted.mount.artifactId).toBe(first);
  expect(network).toBe(0);
  expect(source.checks).toBe(checks);
  expect(source.downloads).toBe(downloads);
});

test('预热后打开复用已验证读取器，不重复全量 verifyInstalled', async () => {
  let calls = 0;
  const counted: typeof verifyInstalled = async (...args) => {
    calls++;
    return verifyInstalled(...args);
  };
  const { manager, source, store, restart } = await setup(undefined, undefined, undefined, { verifyInstalled: counted });
  await manager.checkForUpdate();
  const healthy = await manager.prepareMount();
  if (healthy.kind !== 'local') throw new Error('首个挂载失败');
  await manager.confirmHealthy(healthy.mount.boot);
  await manager.releaseMount(healthy.mount.mountId);
  source.policy = b;
  await manager.checkForUpdate();
  expect(store.state()).toMatchObject({ stagedArtifactId: second, lastKnownGoodId: first });
  const warm = restart();
  calls = 0;
  await warm.warmUp();
  expect(calls).toBe(2);
  const firstOpen = await warm.prepareMount();
  if (firstOpen.kind !== 'local') throw new Error('新版本本地挂载失败');
  expect(firstOpen.mount.artifactId).toBe(second);
  expect(calls).toBe(2);
  await warm.releaseMount(firstOpen.mount.mountId);
  const secondOpen = await warm.prepareMount();
  expect(secondOpen).toMatchObject({ kind: 'local', mount: { artifactId: second } });
  expect(calls).toBe(2);
});

test('离线冷启动与预热后都能从本地种子挂载', async () => {
  for (const warm of [false, true]) {
    const { manager, source, resources, publish } = await setup();
    await prepareLecDocSeed(await publish(), resources, trust);
    source.fetchPolicy = async () => { throw new Error('断网'); };
    if (warm) await manager.warmUp();
    const mounted = await manager.prepareMount();
    if (mounted.kind !== 'local') throw new Error('离线挂载失败');
    expect(mounted.mount.artifactId).toBe(first);
    expect(mounted.mount.rootDir).toBe(path.join(resources, 'lec-doc-dist'));
    expect((await mounted.mount.reader.read('index.html')).toString()).toContain('<main>A</main>');
    expect(source.downloads).toBe(0);
  }
});

test('预热复核失败的待激活版本后仍回退 lastKnownGood，冷启动同样按需校验回退', async () => {
  for (const warm of [false, true]) {
    const { manager, source, store, restart } = await setup();
    await manager.checkForUpdate();
    const healthy = await manager.prepareMount();
    if (healthy.kind !== 'local') throw new Error('首个挂载失败');
    await manager.confirmHealthy(healthy.mount.boot);
    await manager.releaseMount(healthy.mount.mountId);
    source.policy = b;
    await manager.checkForUpdate();
    expect(store.state()).toMatchObject({ stagedArtifactId: second, lastKnownGoodId: first });
    const next = restart();
    await fs.writeFile(path.join(store.paths.artifact(second), 'files.json'), '损坏');
    let network = 0;
    source.fetchPolicy = async () => { network++; throw new Error('不应访问网络'); };
    if (warm) await next.warmUp();
    const mounted = await next.prepareMount();
    if (mounted.kind !== 'local') throw new Error('回退挂载失败');
    expect(mounted.mount.artifactId).toBe(first);
    expect(store.state()).toMatchObject({ highestPolicySeq: 2, stagedArtifactId: null });
    expect(network).toBe(0);
  }
});

test('预热缓存检测到本地目录变化后重新校验，入口被篡改立即隔离', async () => {
  const { manager, store } = await setup();
  await manager.checkForUpdate();
  await manager.warmUp();
  await fs.writeFile(path.join(store.paths.artifact(first), 'dist/index.html'), '损坏');
  expect(await manager.prepareMount()).toMatchObject({ kind: 'recovery', shouldDownload: false });
  expect(store.records()[0].failedVersions[0]).toMatchObject({ reason: 'integrity', quarantined: true });
});

test('启动预热异步进行，不阻塞主流程也不发起网络请求', async () => {
  const gate = Promise.withResolvers<void>();
  let calls = 0;
  const counted: typeof verifyInstalled = async (...args) => {
    calls++;
    await gate.promise;
    return verifyInstalled(...args);
  };
  const { manager, source, store, restart } = await setup(undefined, undefined, undefined, { verifyInstalled: counted });
  await manager.checkForUpdate();
  const next = restart();
  let network = 0;
  source.fetchPolicy = async () => { network++; throw new Error('不应访问网络'); };
  next.start();
  for (let i = 0; i < 100 && calls === 0; i++) await Bun.sleep(2);
  expect(calls).toBe(1);
  expect(network).toBe(0);
  expect(next.getState().checking).toBe(false);
  gate.resolve();
  const mounted = await next.prepareMount();
  if (mounted.kind !== 'local') throw new Error('预热后本地挂载失败');
  expect(mounted.mount.artifactId).toBe(first);
  expect(store.state().activeArtifactId).toBe(first);
  expect(calls).toBe(1);
});

test('后台暂存新版本不打断当前挂载，后续打开选择本地新版本且只校验新增候选', async () => {
  let calls = 0;
  const counted: typeof verifyInstalled = async (...args) => {
    calls++;
    return verifyInstalled(...args);
  };
  const { manager, source, store } = await setup(undefined, undefined, undefined, { verifyInstalled: counted });
  await manager.checkForUpdate();
  await manager.warmUp();
  const initial = await manager.prepareMount();
  if (initial.kind !== 'local') throw new Error('首个挂载失败');
  await manager.confirmHealthy(initial.mount.boot);
  const retained = manager.retainRequest(initial.mount.mountId);
  source.policy = b;
  await manager.checkForUpdate();
  expect(store.state()).toMatchObject({ activeArtifactId: first, stagedArtifactId: second, lastKnownGoodId: first });
  expect((await initial.mount.reader.read('index.html')).toString()).toContain('<main>A</main>');
  const checks = source.checks;
  const before = calls;
  source.fetchPolicy = async () => { throw new Error('不应请求策略'); };
  source.downloadZip = async () => { throw new Error('不应下载'); };
  expect(await manager.releaseMount(initial.mount.mountId)).toBe(false);
  retained();
  const next = await manager.prepareMount();
  if (next.kind !== 'local') throw new Error('新版本挂载失败');
  expect(next.mount.artifactId).toBe(second);
  expect((await next.mount.reader.read('index.html')).toString()).toContain('<main>B</main>');
  expect(source.checks).toBe(checks);
  expect(calls - before).toBe(1);
});
