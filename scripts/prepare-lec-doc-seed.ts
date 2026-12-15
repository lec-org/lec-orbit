import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { extractCapsuleZip, verifyCapsulePolicy } from '../electron/capsules/capsuleVerifier';
import { CapsuleHttpError, OrbitCapsuleSource, productionOrigin } from '../electron/capsules/sources/orbitCapsuleSource';
import { lecDocChannelConfig, type SeedTrust } from '../electron/capsules/capsuleSeed';
import { productionTrust, resourcesDir, verifyLecDocSeed } from './verify-lec-doc-seed';

interface Options {
  /** 已发布的目录快照，包含 policy.json 和按摘要命名的 artifacts 子目录。 */
  fromDir?: string;
  /** 正式分发源或其固定的胶囊端点。 */
  baseUrl?: string;
}

/** 仅打包时容忍滚动发布的短暂网关故障。源已在抛错前取消响应并清理 ZIP 临时文件。 */
async function retryGateway<T>(request: () => Promise<T>): Promise<T> {
  for (const waitMs of [500, 1_000]) {
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof CapsuleHttpError) || ![502, 503, 504].includes(error.status)) throw error;
      await delay(waitMs);
    }
  }
  return request();
}

async function readLocal(file: string, limit: number) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > limit) throw new Error('发布文件类型或大小无效');
  return fs.readFile(file);
}

export async function prepareLecDocSeed({ fromDir, baseUrl }: Options, resources = resourcesDir,
  trust: SeedTrust = productionTrust) {
  if (fromDir === '' || baseUrl === '') throw new Error('种子来源不能为空');
  if (fromDir && baseUrl) throw new Error('本地发布目录与远端地址不能同时指定');
  const source = new OrbitCapsuleSource({ environment: 'production', channel: lecDocChannelConfig.channel });
  if (baseUrl && ![productionOrigin, source.base].includes(baseUrl.replace(/\/$/, ''))) {
    throw new Error('正式种子只允许使用固定的 Orbit 发布端点');
  }
  if (!trust.keys.size) throw new Error('请先在 capsuleKeys.ts 配置正式验签公钥');
  const response = fromDir
    ? { notModified: false, bytes: await readLocal(path.join(fromDir, 'policy.json'), 65536) }
    : await retryGateway(() => source.fetchPolicy());
  if (response.notModified) throw new Error('发布端未返回策略快照');
  const { envelope, policy } = verifyCapsulePolicy(response.bytes, trust.keys, trust.scope);
  const { artifactId, zipBytes } = policy.target;
  await fs.mkdir(resources, { recursive: true });
  const stage = await fs.mkdtemp(path.join(resources, '.doc-seed-'));
  const { distDirName: name, seedFileName: meta } = lecDocChannelConfig;
  const dest = path.join(resources, name);
  const backup = path.join(stage, 'previous');
  let keepBackup = false;
  try {
    const zip = path.join(stage, 'artifact.zip');
    let files: Buffer;
    if (fromDir) {
      const prefix = path.join(fromDir, 'artifacts', artifactId);
      files = await readLocal(prefix + '.files.json', 2 * 1024 * 1024);
      await fs.writeFile(zip, await readLocal(prefix + '.zip', zipBytes));
    } else {
      files = await retryGateway(() => source.fetchFilesManifest(artifactId));
      await retryGateway(() => source.downloadZip(artifactId, zip));
    }
    const filesManifest = await extractCapsuleZip(zip, path.join(stage, name), policy.target, files, trust.scope);
    await fs.writeFile(path.join(stage, meta), JSON.stringify({
      schemaVersion: 1, kind: 'signed', policy: envelope, filesManifest,
    }));
    await verifyLecDocSeed(stage, trust);
    // 在同一卷上先替换资源目录，最后原子发布元数据。中途失败恢复旧目录。
    let saved = false;
    let replaced = false;
    try {
      await fs.rename(dest, backup);
      saved = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    try {
      await fs.rename(path.join(stage, name), dest);
      replaced = true;
      await fs.rename(path.join(stage, meta), path.join(resources, meta));
    } catch (error) {
      keepBackup = saved;
      if (replaced) await fs.rename(dest, path.join(stage, name));
      if (saved) await fs.rename(backup, dest);
      keepBackup = false;
      throw error;
    }
  } finally {
    if (keepBackup) console.error('旧种子目录恢复失败，已保留备份', backup);
    else await fs.rm(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { 'from-dir': { type: 'string' }, 'base-url': { type: 'string' } } });
    await prepareLecDocSeed({ fromDir: values['from-dir'], baseUrl: values['base-url'] });
  } catch (error) {
    console.error('云文档签名种子准备失败', error instanceof Error ? error.message : '');
    process.exitCode = 1;
  }
}
