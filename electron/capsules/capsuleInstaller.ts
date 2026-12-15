import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isCapsuleChannel } from '../../src/shared/capsule';
import type { CapsuleArtifact, CapsuleChannelConfig, CapsuleScope } from './capsuleTypes';
import { extractCapsuleZip, verifyDistEntry, verifyFilesManifest } from './capsuleVerifier';
import type { CapsuleSource, DownloadOptions } from './sources/orbitCapsuleSource';

export function capsulePaths(userData: string, scope: CapsuleScope) {
  if (!['production', 'staging'].includes(scope.environment) || !isCapsuleChannel(scope.channel)) {
    throw new Error('胶囊目录作用域无效');
  }
  const base = path.join(userData, 'capsules');
  const environment = path.join(base, scope.environment);
  const root = path.join(environment, scope.channel);
  return {
    scope, parents: [base, environment, root],
    staging: path.join(root, 'staging'), trash: path.join(root, 'trash'), artifacts: path.join(root, 'artifacts'),
    artifact(id: string) {
      if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('制品摘要无效');
      return path.join(root, 'artifacts', id);
    },
  };
}

export type CapsulePaths = ReturnType<typeof capsulePaths>;

export async function exists(file: string) {
  try {
    await fs.lstat(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** 拒绝以链接替换受管理目录，尤其不能沿链接清理其他目录。 */
export async function ensureDirectories(paths: CapsulePaths) {
  for (const dir of [...paths.parents, paths.staging, paths.artifacts, paths.trash]) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await fs.lstat(dir)).isDirectory()) throw new Error('胶囊目录无效');
  }
}

/** 挂载复核入口，复用已有目录时再逐项复核整个文件集合及内容。 */
export async function verifyInstalled(dir: string, target: CapsuleArtifact, config: CapsuleChannelConfig,
  full = false, signal?: AbortSignal) {
  const rootDir = path.join(dir, 'dist');
  const file = path.join(dir, 'files.json');
  if (!(await fs.lstat(dir)).isDirectory() || !(await fs.lstat(rootDir)).isDirectory()) {
    throw new Error('胶囊制品目录无效');
  }
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error('本地清单文件无效');
  const manifest = verifyFilesManifest(await fs.readFile(file, { signal }), target, config);
  const reader = await verifyDistEntry(rootDir, manifest, config);
  if (full) {
    if ((await fs.readdir(dir)).length !== 2) throw new Error('制品目录含额外文件');
    const expected = new Set(manifest.files.map((item) => item.path));
    const directories = new Set<string>();
    for (const name of expected) {
      for (let parent = path.posix.dirname(name); parent !== '.'; parent = path.posix.dirname(parent)) {
        directories.add(parent);
      }
    }
    async function walk(relative: string) {
      for (const item of await fs.readdir(path.join(rootDir, relative), { withFileTypes: true })) {
        signal?.throwIfAborted();
        const name = path.posix.join(relative, item.name);
        if (item.isDirectory() && directories.has(name)) await walk(name);
        else if (item.isFile() && expected.delete(name)) await reader.read(name);
        else throw new Error('制品目录含清单外资源');
      }
    }
    await walk('');
    if (expected.size) throw new Error('制品目录缺少清单资源');
  }
  return { rootDir, reader, manifest };
}

const RENAME_RETRYABLE_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

/** Windows 杀毒或索引器短时占用目录句柄时，以短退避重试原子重命名。 */
async function renameWithWindowsRetry(
  stage: string,
  dest: string,
  signal?: AbortSignal,
): Promise<void> {
  const maxAttempts = 5;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    signal?.throwIfAborted();
    try {
      await fs.rename(stage, dest);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (!code || !RENAME_RETRYABLE_CODES.has(code) || attempt === maxAttempts - 1) {
        throw error;
      }
      // 若目标目录已存在，立即抛出交由外层 catch 执行 reuse() 完整性复核，禁止绕过校验直接放行
      if (await exists(dest)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
    }
  }
}

interface InstallOptions extends DownloadOptions {
  /** 仅报告已存在目录的复核异常，下载失败和提交异常不属于本地损坏。 */
  onReuseFailure?: (error: unknown) => void;
  onPhase?: (phase: 'Verifying' | 'Extracting') => void;
  /** 管理器在渠道队列中复核策略、执行发布并同步提交指针。 */
  commit?: (publish: () => Promise<void>) => Promise<void>;
}

export class CapsuleInstaller {
  constructor(private readonly paths: CapsulePaths, private readonly source: CapsuleSource,
    private readonly config: CapsuleChannelConfig) {
    if (source.environment !== paths.scope.environment || source.channel !== paths.scope.channel ||
        config.channel !== source.channel) throw new Error('胶囊分发环境或渠道不匹配');
  }

  async install(target: CapsuleArtifact, options: InstallOptions = {}) {
    const { signal } = options;
    const id = target.artifactId;
    const dest = this.paths.artifact(id);
    signal?.throwIfAborted();
    await ensureDirectories(this.paths);
    const stage = path.join(this.paths.staging, randomUUID());
    const part = stage + '.part';
    const commit = options.commit ?? ((publish) => publish());
    const reuse = async () => {
      try {
        await verifyInstalled(dest, target, this.config, true, signal);
      } catch (error) {
        options.onReuseFailure?.(error);
        throw error;
      }
      signal?.throwIfAborted();
    };
    if (await exists(dest)) {
      await reuse();
      await commit(async () => { signal?.throwIfAborted(); });
      return dest;
    }
    await fs.mkdir(stage, { mode: 0o700 });
    try {
      const files = await this.source.fetchFilesManifest(id, signal);
      signal?.throwIfAborted();
      const manifest = verifyFilesManifest(files, target, this.paths.scope);
      const zip = await this.source.downloadZip(id, part, { signal, onProgress: options.onProgress });
      signal?.throwIfAborted();
      options.onPhase?.('Verifying');
      if (zip.bytes !== target.zipBytes || zip.sha256 !== id) throw new Error('胶囊 ZIP 字节数或 SHA256 不匹配');
      options.onPhase?.('Extracting');
      const dist = path.join(stage, 'dist');
      await extractCapsuleZip(part, dist, target, files, this.paths.scope, signal);
      await fs.writeFile(path.join(stage, 'files.json'), files, { flag: 'wx', signal });
      await verifyDistEntry(dist, manifest, this.config);
      signal?.throwIfAborted();
      await commit(async () => {
        if (await exists(dest)) return reuse();
        signal?.throwIfAborted();
        try {
          await renameWithWindowsRetry(stage, dest, signal);
        } catch (error) {
          if (!(await exists(dest))) throw error;
          await reuse();
        }
      });
      return dest;
    } finally {
      // 临时文件可能仍被 Windows 占用，留给下次启动回收，避免覆盖提交结果或原始错误。
      await Promise.all([part, stage].map(async (file) => {
        try {
          await fs.rm(file, { recursive: true, force: true, maxRetries: 3, retryDelay: 30 });
        } catch (error) {
          console.warn('胶囊临时文件清理失败，将在下次启动时重试', path.basename(file), (error as NodeJS.ErrnoException)?.code);
        }
      }));
    }
  }
}
