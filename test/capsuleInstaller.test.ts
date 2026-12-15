import { afterEach, expect, spyOn, test } from 'bun:test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256Hex } from '../electron/archive/secureZipExtractor';
import { lecDocChannelConfig } from '../electron/capsules/capsuleSeed';
import { CapsuleInstaller, capsulePaths } from '../electron/capsules/capsuleInstaller';
import type { CapsuleSource } from '../electron/capsules/sources/orbitCapsuleSource';
import { buildTestZip } from './helpers/miniappZip';
import { first, setup as setupManager } from './helpers/capsule';
import vector from '../server/scripts/capsule/policy-vector.json';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

async function setup(index = '<!--window-config--><script src="/app.js"></script>') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-install-'));
  roots.push(root);
  const paths = capsulePaths(root, { environment: 'staging', channel: 'lec-doc' });
  const assets = [
    { name: 'app.js', content: '应用' }, { name: 'index.html', content: index },
    { name: 'lazy/a.js', content: '按需资源' },
  ];
  const zip = buildTestZip(assets.map((item) => ({ ...item, deflate: true })));
  const files = assets.map(({ name, content }) => ({
    path: name, size: Buffer.byteLength(content), sha256: sha256Hex(Buffer.from(content)),
  }));
  const raw = Buffer.from(JSON.stringify({ schemaVersion: 1, channel: 'lec-doc', files }));
  const target = {
    ...vector.samples[0].policy.target, artifactId: sha256Hex(zip), filesSha256: sha256Hex(raw),
    zipBytes: zip.length, fileCount: files.length, uncompressedBytes: files.reduce((n, item) => n + item.size, 0),
  };
  const source: CapsuleSource = {
    environment: 'staging', channel: 'lec-doc',
    async fetchPolicy() { throw new Error('不应请求策略'); },
    async fetchFilesManifest() { return raw; },
    async downloadZip(_, dest) {
      await fs.writeFile(dest, zip);
      return { bytes: zip.length, sha256: sha256Hex(zip) };
    },
  };
  return { installer: new CapsuleInstaller(paths, source, lecDocChannelConfig), source, target, raw, zip, paths };
}

test('仅在完整复核后原子发布，复用目录不下载、不覆盖、拒绝额外资源与懒加载篡改', async () => {
  const { installer, paths, target, source, raw } = await setup();
  const dest = await installer.install(target, {
    async commit(publish) {
      expect(await fs.readdir(paths.artifacts)).toEqual([]);
      expect((await fs.readdir(paths.staging)).length).toBe(2);
      await publish();
      expect(await fs.readdir(paths.artifacts)).toEqual([target.artifactId]);
    },
  });
  expect(await fs.readFile(path.join(dest, 'files.json'))).toEqual(raw);
  expect(await fs.readdir(paths.staging)).toEqual([]);
  source.fetchFilesManifest = async () => { throw new Error('不应下载'); };
  expect(await installer.install(target)).toBe(dest);
  const extra = path.join(dest, 'dist', 'extra');
  await fs.writeFile(extra, '');
  await expect(installer.install(target)).rejects.toThrow(/清单外/);
  await fs.rm(extra);
  const lazy = path.join(dest, 'dist/lazy/a.js');
  await fs.writeFile(lazy, '损坏资源');
  await expect(installer.install(target)).rejects.toThrow(/SHA256/);
  expect(await fs.readFile(lazy, 'utf8')).toBe('损坏资源');
});

test('提交后 Windows 占用 .part 不影响安装成功和 Staged 通知', async () => {
  const { manager, store } = await setupManager();
  const phases: string[] = [];
  manager.onProgress(({ phase }) => phases.push(phase));
  const remove = fs.rm;
  const busy = spyOn(fs, 'rm').mockImplementation(async (file, options) => {
    if (String(file).endsWith('.part')) {
      throw Object.assign(new Error('文件被占用'), { code: 'EBUSY' });
    }
    await remove(file, options);
  });
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await manager.checkForUpdate();
    expect(warning).toHaveBeenCalledWith(expect.any(String), expect.stringMatching(/\.part$/), 'EBUSY');
    expect(store.state().stagedArtifactId).toBe(first);
    expect(phases.at(-1)).toBe('Staged');
    expect(await manager.prepareMount()).toMatchObject({ kind: 'local', mount: { artifactId: first } });
  } finally {
    busy.mockRestore();
    warning.mockRestore();
  }
});

test('清单篡改先于下载拦截，ZIP 摘要、长度和落盘字节被篡改均拒绝发布', async () => {
  const { installer, paths, target, source, raw, zip } = await setup();
  let calls = 0;
  source.downloadZip = async (_, file) => {
    calls++;
    await fs.writeFile(file, zip);
    return { bytes: zip.length, sha256: sha256Hex(zip) };
  };
  source.fetchFilesManifest = async () => Buffer.concat([raw, Buffer.from(' ')]);
  await expect(installer.install(target)).rejects.toThrow(/清单 SHA256/);
  expect(calls).toBe(0);
  source.fetchFilesManifest = async () => raw;
  zip[50] ^= 1;
  await expect(installer.install(target)).rejects.toThrow(/ZIP/);
  source.downloadZip = async (_, file) => {
    await fs.writeFile(file, zip);
    return { bytes: zip.length, sha256: target.artifactId };
  };
  await expect(installer.install({ ...target, zipBytes: zip.length + 1 })).rejects.toThrow(/字节/);
  await expect(installer.install(target)).rejects.toThrow(/SHA256/);
  expect(await fs.readdir(paths.staging)).toEqual([]);
  expect(await fs.readdir(paths.artifacts)).toEqual([]);
});

test('入口缺少占位符、提交前取消或下载中断都立即清理本次临时目录与半包', async () => {
  const broken = await setup('无占位符');
  await expect(broken.installer.install(broken.target)).rejects.toThrow(/占位符/);
  expect(await fs.readdir(broken.paths.staging)).toEqual([]);
  const { installer, paths, target, source } = await setup();
  const controller = new AbortController();
  await expect(installer.install(target, {
    signal: controller.signal,
    async commit(publish) {
      controller.abort();
      await publish();
    },
  })).rejects.toThrow();
  source.downloadZip = async (_, file) => {
    await fs.writeFile(file, '半包');
    throw new Error('断网');
  };
  await expect(installer.install(target)).rejects.toThrow(/断网/);
  expect(await fs.readdir(paths.staging)).toEqual([]);
  expect(await fs.readdir(paths.artifacts)).toEqual([]);
});
