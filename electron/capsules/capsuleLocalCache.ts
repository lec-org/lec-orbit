import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { CapsuleArtifact, SignedCapsulePolicy } from './capsuleTypes';
import type { VerifiedAssetReader } from './capsuleVerifier';

export interface LocalArtifactReader {
  artifact: CapsuleArtifact;
  rootDir: string;
  reader: VerifiedAssetReader;
}

export interface CachedInstalledArtifact extends LocalArtifactReader {
  signedPolicy: SignedCapsulePolicy;
  /** 目录元数据指纹；变化后必须重新执行入口与清单校验。 */
  fingerprint: string;
}

export interface CachedSeedArtifact extends LocalArtifactReader {
  payloadSha256: string;
  fingerprint: string;
}

export function sameSignedPolicy(a: SignedCapsulePolicy, b: SignedCapsulePolicy) {
  return a.keyId === b.keyId && a.algorithm === b.algorithm &&
    a.payload === b.payload && a.signature === b.signature;
}

/** 仅记录目录树元数据，不读取文件内容；内容完整性仍由读取器逐资源复核。 */
export async function fingerprintTree(root: string): Promise<string> {
  const hash = createHash('sha256');
  const rootStat = await fs.lstat(root, { bigint: true });
  hash.update(`root\0${rootStat.mode}\0${rootStat.size}\0${rootStat.mtimeNs}\0${rootStat.ctimeNs}\0${rootStat.ino}\0\n`);
  async function walk(directory: string, relative: string): Promise<void> {
    const names = await fs.readdir(directory);
    names.sort();
    for (const name of names) {
      const full = path.join(directory, name);
      const stat = await fs.lstat(full, { bigint: true });
      const entry = relative ? `${relative}/${name}` : name;
      hash.update(`${entry}\0${stat.mode}\0${stat.size}\0${stat.mtimeNs}\0${stat.ctimeNs}\0${stat.ino}\0\n`);
      if (stat.isDirectory()) await walk(full, entry);
    }
  }
  if (rootStat.isDirectory()) await walk(root, '');
  return hash.digest('hex');
}
