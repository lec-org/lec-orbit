import { expect, mock, spyOn, test } from 'bun:test';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { capsuleKeys } from '../electron/capsules/capsuleKeys';
import { loadCapsuleSeed } from '../electron/capsules/capsuleSeed';
import { prepareLecDocSeed } from '../scripts/prepare-lec-doc-seed';
import { verifyLecDocSeed } from '../scripts/verify-lec-doc-seed';
import { a, b, first, rollback, second, setup, trust } from './helpers/capsule';

test('01 真实签名快照解压并全量复验，首次断网不需要任何策略请求', async () => {
  const { publish, resources, source, manager, store } = await setup();
  await prepareLecDocSeed(await publish(), resources, trust);
  expect((await verifyLecDocSeed(resources, trust)).verified.policy).toEqual(a.policy);
  source.fetchPolicy = async () => { throw new Error('断网'); };
  const mounted = await manager.prepareMount();
  if (mounted.kind !== 'local') throw new Error('未能离线挂载');
  expect(mounted.mount.rootDir).toBe(path.join(resources, 'lec-doc-dist'));
  expect((await mounted.mount.reader.read('index.html')).toString()).toContain('<main>A</main>');
  expect(store.state()).toMatchObject({ highestPolicySeq: 1, activeArtifactId: first });
  expect(source.downloads).toBe(0);
  await manager.confirmHealthy(mounted.mount.boot);
  await store.collect();
  await fs.mkdir(store.paths.artifact(first));
  const release = manager.retainRequest(mounted.mount.mountId);
  await store.collect();
  expect(await fs.readdir(store.paths.artifacts)).toEqual([]);
  expect((await mounted.mount.reader.read('index.html')).toString()).toContain('<main>A</main>');
  expect(await manager.releaseMount(mounted.mount.mountId)).toBe(false);
  release();
  await store.collect();
  expect(store.state().lastKnownGoodId).toBe(first);
  expect(await fs.readdir(store.paths.artifacts)).toEqual([]);
});

test('02、03 升级携带的新种子优先，较旧种子无法降低可信下限或挤掉较新健康包', async () => {
  const { publish, resources, source, manager, restart, store } = await setup();
  await manager.checkForUpdate();
  const old = await manager.prepareMount();
  if (old.kind !== 'local') throw new Error('旧版未安装');
  await manager.confirmHealthy(old.mount.boot);
  await manager.releaseMount(old.mount.mountId);
  await store.collect();
  await prepareLecDocSeed(await publish(b), resources, trust);
  const next = restart();
  expect(await next.prepareMount()).toMatchObject({ kind: 'local', mount: { artifactId: second } });
  expect(store.state().highestPolicySeq).toBe(2);
  await expect(next.checkForUpdate()).rejects.toThrow(/重放/);
  expect(source.downloads).toBe(1);

  const other = await setup();
  other.source.policy = b;
  await other.manager.checkForUpdate();
  const newer = await other.manager.prepareMount();
  if (newer.kind !== 'local') throw new Error('新版未安装');
  await other.manager.confirmHealthy(newer.mount.boot);
  await other.manager.releaseMount(newer.mount.mountId);
  await other.store.collect();
  await prepareLecDocSeed(await other.publish(), other.resources, trust);
  expect(await other.restart().prepareMount()).toMatchObject({ kind: 'local', mount: { artifactId: second } });
  expect(other.store.state().highestPolicySeq).toBe(2);
});

test('种子回滚取策略序号 3 而非修订号 1，篡改入口仍不能放行已撤销的缓存', async () => {
  const { publish, resources, manager, store, source } = await setup();
  await prepareLecDocSeed(await publish(rollback), resources, trust);
  await fs.writeFile(path.join(resources, 'lec-doc-dist/index.html'), '篡改');
  await expect(verifyLecDocSeed(resources, trust)).rejects.toThrow();
  expect(await manager.prepareMount()).toMatchObject({ kind: 'recovery', reason: 'force', shouldDownload: false });
  expect(store.state().highestPolicySeq).toBe(3);
  expect(store.records()[0].failedVersions[0]).toMatchObject({ quarantined: true, reason: 'integrity' });
  source.policy = b;
  await expect(manager.checkForUpdate()).rejects.toThrow(/重放/);
  expect(source.downloads).toBe(0);
});

test('拒绝篡改 ZIP、清单、签名和额外资源，准备失败保留原种子并清理临时目录', async () => {
  const { publish, resources } = await setup();
  await expect(verifyLecDocSeed(resources, trust)).rejects.toThrow();
  await prepareLecDocSeed(await publish(), resources, trust);
  for (const file of ['policy.json', 'artifacts/' + second + '.zip', 'artifacts/' + second + '.files.json']) {
    const snapshot = await publish(b);
    await fs.writeFile(path.join(snapshot.fromDir, file), '损坏');
    await expect(prepareLecDocSeed(snapshot, resources, trust)).rejects.toThrow();
    expect((await verifyLecDocSeed(resources, trust)).verified.policy.target.artifactId).toBe(first);
  }
  expect((await fs.readdir(resources)).sort()).toEqual(['lec-doc-dist', 'lec-doc-seed.json']);
  await fs.writeFile(path.join(resources, 'lec-doc-dist/额外文件'), '多余内容');
  await expect(verifyLecDocSeed(resources, trust)).rejects.toThrow(/清单外/);
  await expect(verifyLecDocSeed(resources)).rejects.toThrow(/密钥|环境/);
  expect([...capsuleKeys('production').keys()]).toEqual(['production-v1', 'production-v2']);
  expect([...capsuleKeys('staging').keys()]).toEqual(['staging-v1', 'staging-v2']);
  expect(capsuleKeys('production').has(a.envelope.keyId)).toBe(false);
});

test('打包态拒绝开发种子、调试地址、目录覆写和邻仓回退', async () => {
  const { resources, manager } = await setup();
  const dist = path.join(resources, 'lec-doc-dist');
  await fs.mkdir(dist, { recursive: true });
  await fs.writeFile(path.join(dist, 'index.html'), '开发入口');
  await fs.writeFile(path.join(resources, 'lec-doc-seed.json'), JSON.stringify({
    kind: 'development', schemaVersion: 1, channel: 'lec-doc', builtAt: new Date().toISOString(),
  }));
  expect(await loadCapsuleSeed(resources, false, trust)).toMatchObject({ kind: 'development', rootDir: dist });
  await expect(verifyLecDocSeed(resources, trust)).rejects.toThrow(/开发种子/);
  expect(await manager.prepareMount()).toMatchObject({ kind: 'recovery', reason: 'untrusted' });
  mock.module('electron', () => ({ app: { isPackaged: true }, nativeTheme: {}, session: {}, shell: {}, powerMonitor: {} }));
  const { LocalDocHost } = await import('../electron/doc/localDocHost');
  const original = { ORBIT_DOC_DEV_URL: process.env.ORBIT_DOC_DEV_URL, ORBIT_DOC_DIST_DIR: process.env.ORBIT_DOC_DIST_DIR };
  process.env.ORBIT_DOC_DEV_URL = 'http://127.0.0.1:5173';
  process.env.ORBIT_DOC_DIST_DIR = dist;
  const host = new LocalDocHost({ distDir: dist });
  spyOn(http.Server.prototype, 'listen').mockImplementation(function (this: http.Server, _port, _address, ready) {
    this.address = () => ({ address: '127.0.0.1', family: 'IPv4', port: 39203 });
    queueMicrotask(ready);
    return this;
  });
  spyOn(host as never, 'refreshUpstreamPublicConfig').mockResolvedValue(undefined);
  try {
    await host.start();
    expect(host.getMode()).toBe('bundled');
    expect(host).toMatchObject({ capsuleMode: true, devUrl: null, distDir: null });
  } finally {
    host.stop();
    mock.restore();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('种子策略、清单和 ZIP 各自重试临时网关故障，重试前释放失败响应', async () => {
  const { publish, resources } = await setup();
  const { fromDir } = await publish();
  const names = ['policy.json', `artifacts/${first}.files.json`, `artifacts/${first}.zip`];
  const statuses = [502, 200, 503, 200, 504, 200];
  const calls: string[] = [];
  const cancel = mock(() => {});
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const name = new URL(url).pathname.slice('/api/capsules/v1/lec-doc/'.length);
    calls.push(name);
    const status = statuses.shift();
    if (!status) throw new Error('意外的额外请求');
    if (status !== 200) return new Response(new ReadableStream({ cancel }), { status });
    expect(cancel).toHaveBeenCalledTimes(calls.length / 2);
    return new Response(await fs.readFile(path.join(fromDir, name)));
  }) as typeof fetch;
  try {
    await prepareLecDocSeed({}, resources, trust);
    expect(calls).toEqual(names.flatMap((name) => [name, name]));
    expect((await verifyLecDocSeed(resources, trust)).verified.policy.target.artifactId).toBe(first);
  } finally {
    globalThis.fetch = original;
  }
}, 15_000);

test('网关重试耗尽时保留最后的 HTTP 错误，其他状态和网络异常不重试', async () => {
  const { resources } = await setup();
  const statuses = [502, 503, 504];
  const fetchMock = spyOn(globalThis, 'fetch').mockImplementation(async () => {
    const status = statuses.shift();
    if (!status) throw new Error('网络中断');
    return new Response(null, { status });
  });
  try {
    await expect(prepareLecDocSeed({}, resources, trust)).rejects.toThrow(/HTTP 504/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const status of [401, 429, 500]) {
      fetchMock.mockClear();
      statuses.push(status);
      await expect(prepareLecDocSeed({}, resources, trust)).rejects.toThrow(`HTTP ${status}`);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
    fetchMock.mockClear();
    await expect(prepareLecDocSeed({}, resources, trust)).rejects.toThrow('网络中断');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally {
    fetchMock.mockRestore();
  }
}, 15_000);

test('远端模式只访问固定发布端点，策略仅获取一次，后续按验签摘要寻址', async () => {
  const { publish, resources } = await setup();
  const { fromDir } = await publish();
  const baseUrl = 'https://orbit.lecspace.top/api/capsules/v1/lec-doc';
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe('manual');
    expect(init.credentials).toBe('omit');
    calls.push(url);
    return new Response(await fs.readFile(path.join(fromDir, url.slice(baseUrl.length))));
  }) as typeof fetch;
  try {
    for (const invalid of ['https://example.org/', 'https://doc.lecspace.top', baseUrl + '/other',
      'https://orbit.lecspace.top@other.example', 'https://orbit.lecspace.top/api/capsules/v1/other']) {
      await expect(prepareLecDocSeed({ baseUrl: invalid }, resources, trust)).rejects.toThrow(/固定/);
    }
    expect(calls).toEqual([]);
    await prepareLecDocSeed({ baseUrl: 'https://orbit.lecspace.top' }, resources, trust);
    expect(calls.splice(0)).toEqual([baseUrl + '/policy.json', baseUrl + '/artifacts/' + first + '.files.json',
      baseUrl + '/artifacts/' + first + '.zip']);
    await prepareLecDocSeed({ baseUrl }, resources, trust);
    expect(calls).toEqual([baseUrl + '/policy.json', baseUrl + '/artifacts/' + first + '.files.json',
      baseUrl + '/artifacts/' + first + '.zip']);
    expect((await verifyLecDocSeed(resources, trust)).verified.policy.target.artifactId).toBe(first);
  } finally {
    globalThis.fetch = original;
  }
});
