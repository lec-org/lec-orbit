import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  extractInspectedZipSync,
  extractSecureZipFile,
  inspectSecureZip,
  readZipEntryData,
  type ExtractZipProgress,
  type ZipEntryMeta,
} from '../archive/secureZipExtractor';
import {
  MINIAPP_MAX_BUNDLE_BYTES,
  MINIAPP_MAX_FILE_COUNT,
  MINIAPP_MAX_UNCOMPRESSED_BYTES,
  OrbitAppManifestSchema,
  type OrbitAppManifest,
} from '../../src/shared/miniapp';

export { sha256Hex, type ExtractZipProgress, type ZipEntryMeta } from '../archive/secureZipExtractor';

const MAX_MANIFEST_BYTES = 512 * 1024;

export interface InspectZipResult {
  manifest: OrbitAppManifest;
  sha256: string;
  compressedBytes: number;
  uncompressedBytes: number;
  fileCount: number;
  stripPrefix: string;
}

export type ExtractZipResult = InspectZipResult;

export interface ExtractZipOptions {
  signal?: AbortSignal;
  expectedSha256?: string;
  maxCompressedBytes?: number;
  maxUncompressedBytes?: number;
  maxFileCount?: number;
}

function detectStripPrefix(entries: ZipEntryMeta[]): string {
  const fileNames = entries.filter((e) => !e.isDirectory).map((e) => e.normalizedName);
  if (fileNames.includes('orbit.manifest.json')) {
    return '';
  }
  const manifestHits = fileNames.filter((name) => name.endsWith('/orbit.manifest.json'));
  if (manifestHits.length === 1) {
    const candidatePrefix = manifestHits[0]!.slice(0, -'orbit.manifest.json'.length);
    if (fileNames.every((name) => name.startsWith(candidatePrefix))) {
      return candidatePrefix;
    }
  }
  return '';
}

function parseZipManifest(data: Buffer, files: ZipEntryMeta[], stripPrefix: string): OrbitAppManifest {
  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(data.toString('utf8'));
  } catch {
    throw new Error('orbit.manifest.json 不是有效的 JSON 文件');
  }
  const manifest = OrbitAppManifestSchema.parse(manifestJson);

  const expectedEntryPath = `${stripPrefix}${manifest.entry.replace(/^\.\//, '')}`;
  if (!files.some((f) => f.normalizedName === expectedEntryPath)) {
    throw new Error(`压缩包中缺少入口文件：${manifest.entry}`);
  }
  return manifest;
}

function miniAppOptions(options: ExtractZipOptions) {
  const total = options.maxUncompressedBytes ?? MINIAPP_MAX_UNCOMPRESSED_BYTES;
  return {
    ...options,
    maxCompressedBytes: options.maxCompressedBytes ?? MINIAPP_MAX_BUNDLE_BYTES,
    maxFileCount: options.maxFileCount ?? MINIAPP_MAX_FILE_COUNT,
    maxFileBytes: total,
    maxUncompressedBytes: total,
    maxDepth: 128,
    legacyPaths: true,
  };
}

// 保持原有公开条目结构，避免把内核使用的偏移边界等内部字段透传给调用方。
function publicEntry(entry: ZipEntryMeta): ZipEntryMeta {
  const { rawName, normalizedName, compressionMethod, compressedSize, uncompressedSize,
    localHeaderOffset, isDirectory, isSymlink } = entry;
  return { rawName, normalizedName, compressionMethod, compressedSize, uncompressedSize,
    localHeaderOffset, isDirectory, isSymlink };
}

export function parseZipCentralDirectory(buf: Buffer): ZipEntryMeta[] {
  return inspectSecureZip(buf, miniAppOptions({})).entries.map(publicEntry);
}

function findManifest<T extends ZipEntryMeta>(files: T[]) {
  if (!files.length) throw new Error('压缩包为空，未包含任何文件');
  const stripPrefix = detectStripPrefix(files);
  const first = files.find((entry) => entry.normalizedName === stripPrefix + 'orbit.manifest.json');
  if (!first) throw new Error('压缩包根目录缺少 orbit.manifest.json 清单文件');
  return { first, stripPrefix };
}

function inspectBundle(zipBuffer: Buffer, options: ExtractZipOptions) {
  const { entries, sha256 } = inspectSecureZip(zipBuffer, miniAppOptions(options));
  const files = entries.filter((entry) => !entry.isDirectory);
  const { first, stripPrefix } = findManifest(files);
  const manifest = parseZipManifest(readZipEntryData(zipBuffer, first, MAX_MANIFEST_BYTES), files, stripPrefix);
  const info: InspectZipResult = {
    manifest, sha256, compressedBytes: zipBuffer.length, stripPrefix,
    uncompressedBytes: files.reduce((sum, entry) => sum + entry.uncompressedSize, 0),
    fileCount: files.length,
  };
  return { entries, info };
}

export function inspectZipBundle(
  zipBuffer: Buffer,
  options: ExtractZipOptions = {},
): { info: InspectZipResult; entries: ZipEntryMeta[] } {
  const { info, entries } = inspectBundle(zipBuffer, options);
  return { info, entries: entries.map(publicEntry) };
}

export function extractZipBundleSafely(
  zipBuffer: Buffer,
  destDir: string,
  options: ExtractZipOptions = {},
): InspectZipResult {
  const { info, entries } = inspectBundle(zipBuffer, options);
  const parent = path.dirname(path.resolve(destDir));
  fs.mkdirSync(parent, { recursive: true });
  const stageDir = path.join(parent, '.stage-' + crypto.randomUUID());
  const uncompressedBytes = extractInspectedZipSync(zipBuffer, entries, stageDir, info.stripPrefix, miniAppOptions(options));
  let backup: string | undefined;
  try {
    if (fs.lstatSync(destDir, { throwIfNoEntry: false })) {
      const backupPath = destDir + '.backup-' + crypto.randomUUID();
      fs.renameSync(destDir, backupPath);
      backup = backupPath;
    }
    fs.renameSync(stageDir, destDir);
  } catch (error) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    if (backup) fs.renameSync(backup, destDir);
    throw error;
  }
  if (backup) fs.rmSync(backup, { recursive: true, force: true });
  return { ...info, uncompressedBytes };
}

/** 清单优先解压并校验，旧安装只在完整解压后移入备份，提交失败则恢复。 */
export async function extractZipFileSafelyAsync(
  zipFilePath: string,
  targetDir: string,
  options: ExtractZipOptions & {
    expectedAppId?: string;
    preverifiedSha256?: string;
    onProgress?: (progress: ExtractZipProgress) => void;
    onBeforeCommit?: (result: ExtractZipResult) => void | Promise<void>;
  } = {},
): Promise<ExtractZipResult> {
  const { signal, preverifiedSha256, expectedSha256 } = options;
  signal?.throwIfAborted();
  if (preverifiedSha256 && expectedSha256 && preverifiedSha256.toLowerCase() !== expectedSha256.toLowerCase()) {
    throw new Error('构建包 SHA256 校验不匹配，已拒绝加载');
  }
  const stageDir = path.join(path.dirname(path.resolve(targetDir)), '.stage-' + crypto.randomUUID());
  let manifest: OrbitAppManifest | undefined;
  const info = await extractSecureZipFile(zipFilePath, stageDir, {
    ...miniAppOptions(options),
    expectedSha256: expectedSha256 || preverifiedSha256,
    onProgress: options.onProgress,
    prepare(files) {
      const { first, stripPrefix } = findManifest(files);
      return {
        first, stripPrefix, firstLimit: MAX_MANIFEST_BYTES,
        validate(data) {
          manifest = parseZipManifest(data, files, stripPrefix);
          if (options.expectedAppId && manifest.id !== options.expectedAppId) {
            throw new Error(`构建包内 manifest.id (${manifest.id}) 与目标应用 (${options.expectedAppId}) 不一致`);
          }
        },
      };
    },
  });

  let backupDir: string | undefined;
  let swapped = false;
  try {
    if (!manifest) throw new Error('未完成小程序清单校验');
    const targetStat = await fs.promises.lstat(targetDir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    signal?.throwIfAborted();
    if (targetStat) {
      const backupPath = targetDir + '.backup-' + crypto.randomUUID();
      await fs.promises.rename(targetDir, backupPath);
      backupDir = backupPath;
    }
    signal?.throwIfAborted();
    await fs.promises.rename(stageDir, targetDir);
    swapped = true;
    signal?.throwIfAborted();
    const result = { ...info, manifest };
    await options.onBeforeCommit?.(result);
    if (backupDir) await fs.promises.rm(backupDir, { recursive: true, force: true }).catch(() => {});
    return result;
  } catch (error) {
    await fs.promises.rm(swapped ? targetDir : stageDir, { recursive: true, force: true }).catch(() => {});
    if (backupDir) await fs.promises.rename(backupDir, targetDir).catch(() => {});
    throw error;
  }
}
