import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { CapsuleScope, TrustedKeyRing } from './capsuleTypes';
import { verifyCapsulePolicy, verifyDistEntry, verifySignedSeed } from './capsuleVerifier';

export const productionScope = { environment: 'production', channel: 'lec-doc' } as const;

const development = z.object({
  schemaVersion: z.literal(1), kind: z.literal('development'), channel: z.literal('lec-doc'),
  builtAt: z.string().datetime(), gitSha: z.string().optional(),
}).strict();

export interface SeedTrust {
  scope: CapsuleScope;
  keys: TrustedKeyRing;
}

async function metadata(resources: string) {
  const file = path.join(resources, 'lec-doc-seed.json');
  const stat = await fs.lstat(file).catch(() => { throw new Error('缺少云文档种子元数据或无法访问'); });
  if (!stat.isFile() || stat.size > 3 * 1024 * 1024) throw new Error('云文档种子元数据无效');
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    throw new Error('无法读取云文档种子元数据');
  }
}

/** 即使清单或入口损坏，已验签的强制策略与撤销下限依然生效。 */
export async function seedPolicy(resources: string, { keys, scope }: SeedTrust) {
  const seed = await metadata(resources);
  if (seed?.kind !== 'signed') throw new Error('正式版仅允许签名种子');
  return verifyCapsulePolicy(seed.policy, keys, scope);
}

/** 资源根由主进程指定。打包态只传入 process.resourcesPath，绝不读取环境覆写。 */
export async function loadCapsuleSeed(resources: string, packaged: boolean, { keys, scope }: SeedTrust, full = false) {
  const seed = await metadata(resources);
  const rootDir = path.join(resources, 'lec-doc-dist');
  if (seed?.kind === 'development') {
    if (packaged) throw new Error('正式版禁止使用开发种子');
    if (!development.safeParse(seed).success) throw new Error('开发种子格式无效');
    return { kind: 'development' as const, rootDir };
  }
  const { verified, manifest } = verifySignedSeed(seed, keys, scope);
  if (!(await fs.lstat(rootDir)).isDirectory()) throw new Error('云文档种子目录无效');
  const reader = await verifyDistEntry(rootDir, manifest);
  if (full) {
    // 打包前连懒加载文件和空目录也逐项比对，拒绝额外文件及链接。
    const expected = new Set(manifest.files.map((file) => file.path));
    const dirs = new Set<string>();
    for (const file of expected) {
      for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) dirs.add(dir);
    }
    async function walk(relative: string) {
      for (const entry of await fs.readdir(path.join(rootDir, relative), { withFileTypes: true })) {
        const name = path.posix.join(relative, entry.name);
        if (entry.isDirectory() && dirs.has(name)) await walk(name);
        else if (entry.isFile() && expected.delete(name)) await reader.read(name);
        else throw new Error('种子目录含清单外资源');
      }
    }
    await walk('');
    if (expected.size) throw new Error('种子目录缺少清单资源');
  }
  return { kind: 'signed' as const, rootDir, reader, verified, manifest };
}

/** 文件缺失、链接替换和内容不符可以归因，权限、磁盘和临时占用错误不能隔离制品。 */
export function isIntegrityFailure(error: unknown) {
  const code = (error as NodeJS.ErrnoException)?.code;
  return !code || ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(code);
}
