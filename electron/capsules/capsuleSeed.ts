import { promises } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { validateArchivePath } from '../archive/secureZipExtractor';
import { isCapsuleChannel } from '../../src/shared/capsule';
import {
  CAPSULE_BRIDGE_PROTOCOL_VERSION,
  CAPSULE_DOC_API_CONTRACT,
} from '../../src/shared/capsuleContract';
import type { CapsuleChannelConfig, CapsuleScope, TrustedKeyRing } from './capsuleTypes';
import { verifyCapsulePolicy, verifyDistEntry, verifySignedSeed } from './capsuleVerifier';

export const lecDocChannelConfig: CapsuleChannelConfig = {
  channel: 'lec-doc',
  distDirName: 'lec-doc-dist',
  seedFileName: 'lec-doc-seed.json',
  entryMarker: '<!--window-config-->',
  bridgeProtocols: [CAPSULE_BRIDGE_PROTOCOL_VERSION],
  apiContracts: [CAPSULE_DOC_API_CONTRACT],
};

/** 目录和元数据共享资源根，禁止路径穿越、设备名及大小写别名。 */
export function validateChannelConfig(config: CapsuleChannelConfig) {
  if (!isCapsuleChannel(config.channel)) throw new Error('胶囊渠道无效');
  const names = [config.distDirName, config.seedFileName];
  for (const name of names) {
    if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name) || name.includes('..')) {
      throw new Error('胶囊种子资源名无效');
    }
    validateArchivePath(name, 1);
  }
  if (config.distDirName.toLowerCase() === config.seedFileName.toLowerCase()) throw new Error('胶囊种子资源名冲突');
  if (config.entryMarker !== undefined && !config.entryMarker.trim()) throw new Error('胶囊入口标记无效');
}

const development = z.object({
  schemaVersion: z.literal(1), kind: z.literal('development'), channel: z.string().refine(isCapsuleChannel),
  builtAt: z.string().datetime(), gitSha: z.string().optional(),
}).strict();

export interface SeedTrust {
  scope: CapsuleScope;
  config: CapsuleChannelConfig;
  keys: TrustedKeyRing;
}

type VerifiedSeed = ReturnType<typeof verifySignedSeed>;
type DistEntryReader = Awaited<ReturnType<typeof verifyDistEntry>>;
export type LoadedCapsuleSeed =
  | { kind: 'development'; rootDir: string }
  | {
      kind: 'signed';
      rootDir: string;
      reader: DistEntryReader;
      verified: VerifiedSeed['verified'];
      manifest: VerifiedSeed['manifest'];
    };

async function metadata(resources: string, { scope, config }: SeedTrust) {
  validateChannelConfig(config);
  if (scope.channel !== config.channel) throw new Error('胶囊种子渠道不匹配');
  const file = path.join(resources, config.seedFileName);
  const stat = await promises.lstat(file).catch(() => { throw new Error('缺少胶囊种子元数据或无法访问'); });
  if (!stat.isFile() || stat.size > 3 * 1024 * 1024) throw new Error('胶囊种子元数据无效');
  try {
    return JSON.parse(await promises.readFile(file, 'utf8'));
  } catch {
    throw new Error('无法读取胶囊种子元数据');
  }
}

/** 即使清单或入口损坏，已验签的强制策略与撤销下限依然生效。 */
export async function seedPolicy(resources: string, trust: SeedTrust) {
  const seed = await metadata(resources, trust);
  if (seed?.kind !== 'signed') throw new Error('正式版仅允许签名种子');
  return verifyCapsulePolicy(seed.policy, trust.keys, trust.scope);
}

/** 资源根由主进程指定。打包态只传入 process.resourcesPath，绝不读取环境覆写。 */
export async function loadCapsuleSeed(
  resources: string,
  packaged: boolean,
  trust: SeedTrust,
  full = false,
): Promise<LoadedCapsuleSeed> {
  const seed = await metadata(resources, trust);
  const rootDir = path.join(resources, trust.config.distDirName);
  if (seed?.kind === 'development') {
    if (packaged) throw new Error('正式版禁止使用开发种子');
    if (!development.safeParse(seed).success || seed.channel !== trust.scope.channel) throw new Error('开发种子格式无效');
    if (!(await promises.lstat(rootDir)).isDirectory()) throw new Error('胶囊种子目录无效');
    return { kind: 'development', rootDir };
  }
  const { verified, manifest } = verifySignedSeed(seed, trust.keys, trust.scope);
  if (!(await promises.lstat(rootDir)).isDirectory()) throw new Error('胶囊种子目录无效');
  const reader = await verifyDistEntry(rootDir, manifest, trust.config);
  if (full) {
    // 打包前连懒加载文件和空目录也逐项比对，拒绝额外文件及链接。
    const expected = new Set(manifest.files.map((file) => file.path));
    const dirs = new Set<string>();
    for (const file of expected) {
      for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) dirs.add(dir);
    }
    async function walk(relative: string) {
      for (const entry of await promises.readdir(path.join(rootDir, relative), { withFileTypes: true })) {
        const name = path.posix.join(relative, entry.name);
        if (entry.isDirectory() && dirs.has(name)) await walk(name);
        else if (entry.isFile() && expected.delete(name)) await reader.read(name);
        else throw new Error('种子目录含清单外资源');
      }
    }
    await walk('');
    if (expected.size) throw new Error('种子目录缺少清单资源');
  }
  return { kind: 'signed', rootDir, reader, verified, manifest };
}

/** 文件缺失、链接替换和内容不符可以归因，权限、磁盘和临时占用错误不能隔离制品。 */
export function isIntegrityFailure(error: unknown) {
  const errorCode = z.object({ code: z.string() }).safeParse(error);
  const code = errorCode.success ? errorCode.data.code : undefined;
  return !code || ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(code);
}
