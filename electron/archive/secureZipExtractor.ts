import { isUtf8 } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';

const MiB = 1024 * 1024;
export const CAPSULE_ZIP_LIMITS = Object.freeze({
  maxCompressedBytes: 32 * MiB,
  maxFileBytes: 32 * MiB,
  maxUncompressedBytes: 128 * MiB,
  maxFileCount: 3000,
  maxDepth: 20,
});

export interface ZipEntryMeta {
  rawName: string;
  normalizedName: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  isDirectory: boolean;
  isSymlink: boolean;
}

interface Entry extends ZipEntryMeta {
  flags: number;
  crc: number;
  version: number;
  timestamp: number;
  dataStart: number;
  boundary: number;
}

export interface ExtractZipProgress {
  extractedFiles: number;
  totalFiles: number;
  extractedBytes: number;
  totalBytes: number;
  percent: number;
}

export interface ZipOptions {
  signal?: AbortSignal;
  expectedSha256?: string;
  expectedCompressedBytes?: number;
  maxCompressedBytes?: number;
  maxFileBytes?: number;
  maxUncompressedBytes?: number;
  maxFileCount?: number;
  maxDepth?: number;
  /** 兼容旧包的前导 ./、反斜杠和访达元数据。 */
  legacyPaths?: boolean;
}

interface StreamOptions extends ZipOptions {
  expectedFiles?: readonly { path: string; size: number; sha256: string }[];
  onProgress?: (progress: ExtractZipProgress) => void;
  /** 适配器可指定公共前缀和需要优先验证的清单。 */
  prepare?: (files: ZipEntryMeta[]) => {
    stripPrefix: string;
    first: ZipEntryMeta;
    firstLimit: number;
    validate: (data: Buffer) => void;
  };
}

export function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

const deviceName = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i;

/** ZIP 和外置清单共用同一套跨平台路径规则。 */
export function validateArchivePath(name: string, maxDepth: number = CAPSULE_ZIP_LIMITS.maxDepth): void {
  const parts = name.split('/');
  if (parts.length > maxDepth) throw new Error('路径深度超出上限');
  if (parts.includes('..')) throw new Error('检测到不安全的路径穿越条目');
  if (name.startsWith('/') || /^[a-z]:/i.test(name)) throw new Error('压缩包禁止包含绝对路径');
  for (const part of parts) {
    if (!part || /[\p{Cc}\p{Cs}<>:"\\|?*]|[. ]$/u.test(part)) throw new Error('压缩包内包含非法路径');
    if (deviceName.test(part)) throw new Error('路径包含 Windows 保留设备名');
  }
}

/** 逐级登记隐式目录，避免 A/x 与 a/y 或文件和目录同名绕过检查。 */
export class ArchivePaths {
  private readonly paths = new Map<string, { name: string; directory: boolean; explicit: boolean }>();

  add(name: string, directory = false, maxDepth?: number): void {
    validateArchivePath(name, maxDepth);
    let prefix = '';
    for (const part of name.split('/')) {
      prefix = prefix ? prefix + '/' + part : part;
      const explicit = prefix === name;
      const isDir = !explicit || directory;
      const key = prefix.normalize('NFC').toLowerCase().toUpperCase().normalize('NFC');
      const previous = this.paths.get(key);
      if (previous && (previous.name !== prefix || !previous.directory || !isDir || (explicit && previous.explicit))) {
        throw new Error('压缩包路径冲突');
      }
      this.paths.set(key, { name: prefix, directory: isDir, explicit: explicit || !!previous?.explicit });
    }
  }
}

function limitsFor(size: number, options: ZipOptions) {
  options.signal?.throwIfAborted();
  const limits: Record<keyof typeof CAPSULE_ZIP_LIMITS, number> = { ...CAPSULE_ZIP_LIMITS };
  for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
    const value = options[key] ?? limits[key];
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('压缩包限额无效');
    limits[key] = value;
  }
  if (size > limits.maxCompressedBytes) throw new Error('构建包体积超出上限');
  if (options.expectedCompressedBytes !== undefined && size !== options.expectedCompressedBytes) {
    throw new Error('构建包体积与声明不一致');
  }
  return limits;
}

function checkDigest(sha256: string, expected?: string): void {
  if (expected !== undefined && expected.toLowerCase() !== sha256) {
    throw new Error('构建包 SHA256 校验不匹配，已拒绝加载');
  }
}

const maxTail = 65535 + 22;

function locateDirectory(tail: Buffer, size: number) {
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) !== 0x06054b50 || i + 22 + tail.readUInt16LE(i + 20) !== tail.length) continue;
    const count = tail.readUInt16LE(i + 10);
    const length = tail.readUInt32LE(i + 12);
    const start = tail.readUInt32LE(i + 16);
    if (tail.readUInt32LE(i + 4) || count !== tail.readUInt16LE(i + 8) || count === 65535) {
      throw new Error('不支持分卷或 ZIP64 压缩包');
    }
    if (start + length !== size - tail.length + i) throw new Error('ZIP 中央目录越界');
    return { count, length, start };
  }
  throw new Error('无效的 ZIP 压缩包，未找到中央目录结束标记');
}

function parseDirectory(
  data: Buffer, directory: ReturnType<typeof locateDirectory>, limits: ReturnType<typeof limitsFor>, legacy = false,
) {
  const paths = new ArchivePaths();
  const entries: Entry[] = [];
  let offset = 0;
  let totalBytes = 0;
  let fileCount = 0;
  for (let i = 0; i < directory.count; i++) {
    const header = data.subarray(offset, offset + 46);
    if (header.length !== 46 || header.readUInt32LE(0) !== 0x02014b50) throw new Error('ZIP 中央目录头损坏');
    const nameLength = header.readUInt16LE(28);
    const name = data.subarray(offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + header.readUInt16LE(30) + header.readUInt16LE(32);
    if (offset > data.length || header.readUInt16LE(34)) throw new Error('ZIP 中央目录条目越界');
    if (!isUtf8(name)) throw new Error('ZIP 文件名不是有效的 UTF-8');
    const rawName = name.toString();
    const normalizedName = legacy ? rawName.replace(/\\/g, '/').replace(/^\.\//, '') : rawName;
    const isDirectory = normalizedName.endsWith('/');
    const relative = isDirectory ? normalizedName.slice(0, -1) : normalizedName;
    paths.add(relative, isDirectory, limits.maxDepth);
    if (!legacy && relative !== relative.normalize('NFC')) throw new Error('ZIP 路径必须使用 NFC 规范');
    const flags = header.readUInt16LE(8);
    const compressionMethod = header.readUInt16LE(10);
    const attributes = header.readUInt32LE(38);
    const mode = (attributes >>> 16) & 0o170000;
    if (flags & 0x2041) throw new Error('禁止加密 ZIP 条目');
    if (flags & ~0x080e) throw new Error('不支持的 ZIP 标志位');
    if (compressionMethod !== 0 && compressionMethod !== 8) throw new Error('不支持的 ZIP 压缩算法');
    if (mode === 0o120000) throw new Error('压缩包禁止包含符号链接');
    if ((mode && mode !== (isDirectory ? 0o040000 : 0o100000)) || (attributes & 0x408) ||
        (!isDirectory && (attributes & 0x10))) throw new Error('压缩包禁止包含特殊文件');
    const uncompressedSize = header.readUInt32LE(24);
    const compressedSize = header.readUInt32LE(20);
    if (isDirectory && (uncompressedSize || compressedSize)) throw new Error('目录条目不能包含数据');
    if (!isDirectory && ++fileCount > limits.maxFileCount) throw new Error('压缩包文件数超出上限');
    if (uncompressedSize > limits.maxFileBytes) throw new Error('单文件声明体积超出安全上限');
    totalBytes += uncompressedSize;
    if (totalBytes > limits.maxUncompressedBytes) throw new Error('解压后总体积超出安全上限');
    entries.push({
      rawName, normalizedName, compressionMethod, compressedSize, uncompressedSize, isDirectory,
      isSymlink: false, localHeaderOffset: header.readUInt32LE(42), flags, crc: header.readUInt32LE(16),
      version: header.readUInt16LE(6), timestamp: header.readUInt32LE(12), dataStart: 0, boundary: 0,
    });
  }
  if (offset !== data.length) throw new Error('ZIP 中央目录长度不一致');
  // 本地条目的顺序可以和中央目录不同，但不允许互相重叠。
  let boundary = directory.start;
  for (const entry of [...entries].sort((a, b) => b.localHeaderOffset - a.localHeaderOffset)) {
    entry.boundary = boundary;
    boundary = entry.localHeaderOffset;
    if (boundary + 30 + entry.compressedSize > entry.boundary) throw new Error('ZIP 本地条目越界或重叠');
  }
  return entries;
}

function checkLocalHeader(entry: Entry, header: Buffer, limits: ReturnType<typeof limitsFor>): void {
  const descriptor = !!(entry.flags & 8);
  const localSize = header.readUInt32LE(22);
  if (localSize > limits.maxFileBytes || localSize > limits.maxUncompressedBytes) {
    throw new Error('本地文件头声明的实际解压体积超出安全上限');
  }
  const matches = (actual: number, expected: number) => actual === expected || (descriptor && actual === 0);
  if (header.readUInt32LE(0) !== 0x04034b50 || header.readUInt16LE(4) !== entry.version ||
      header.readUInt16LE(6) !== entry.flags || header.readUInt16LE(8) !== entry.compressionMethod ||
      header.readUInt32LE(10) !== entry.timestamp || !matches(header.readUInt32LE(14), entry.crc) ||
      !matches(header.readUInt32LE(18), entry.compressedSize) || !matches(localSize, entry.uncompressedSize) ||
      header.readUInt16LE(26) !== Buffer.byteLength(entry.rawName)) {
    throw new Error('ZIP 本地文件头与中央目录不一致');
  }
  entry.dataStart = entry.localHeaderOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  if (entry.dataStart + entry.compressedSize + (descriptor ? 12 : 0) > entry.boundary) {
    throw new Error('ZIP 条目数据越界');
  }
}

function checkLocalName(entry: Entry, name: Buffer): void {
  if (!name.equals(Buffer.from(entry.rawName))) throw new Error('ZIP 本地文件名与中央目录不一致');
}

/** 流式打包允许本地头暂缺大小，此时必须核对紧跟数据的描述符。 */
function checkDescriptor(entry: Entry, bytes: Buffer): void {
  const offset = bytes.length >= 16 && bytes.readUInt32LE(0) === 0x08074b50 ? 4 : 0;
  if (bytes.readUInt32LE(offset) !== entry.crc || bytes.readUInt32LE(offset + 4) !== entry.compressedSize ||
      bytes.readUInt32LE(offset + 8) !== entry.uncompressedSize) throw new Error('ZIP 数据描述符与中央目录不一致');
}

function visibleEntries(entries: Entry[], legacy?: boolean) {
  if (!legacy) return entries;
  return entries.filter(({ normalizedName }) => !/^__MACOSX(?:\/|$)|(?:^|\/)\.DS_Store$/.test(normalizedName));
}

export function inspectSecureZip(buf: Buffer, options: ZipOptions = {}) {
  const limits = limitsFor(buf.length, options);
  const sha256 = sha256Hex(buf);
  checkDigest(sha256, options.expectedSha256);
  const directory = locateDirectory(buf.subarray(-maxTail), buf.length);
  const entries = parseDirectory(buf.subarray(directory.start, directory.start + directory.length), directory, limits, options.legacyPaths);
  for (const entry of entries) {
    const offset = entry.localHeaderOffset;
    checkLocalHeader(entry, buf.subarray(offset, offset + 30), limits);
    checkLocalName(entry, buf.subarray(offset + 30, offset + 30 + Buffer.byteLength(entry.rawName)));
    const end = entry.dataStart + entry.compressedSize;
    if (entry.flags & 8) checkDescriptor(entry, buf.subarray(end, Math.min(end + 16, entry.boundary)));
  }
  return { entries: visibleEntries(entries, options.legacyPaths), sha256 };
}

export function readZipEntryData(buf: Buffer, entry: Entry, maxBytes: number): Buffer {
  if (entry.uncompressedSize > maxBytes) throw new Error('ZIP 条目超出允许体积上限');
  const compressed = buf.subarray(entry.dataStart, entry.dataStart + entry.compressedSize);
  let data = compressed;
  if (entry.compressionMethod === 8) {
    try {
      data = zlib.inflateRawSync(compressed, { maxOutputLength: Math.max(1, maxBytes) });
    } catch {
      throw new Error('ZIP 数据损坏或实际解压体积超出安全上限');
    }
  }
  if (data.length > maxBytes) throw new Error('实际解压体积超出安全上限');
  if (data.length !== entry.uncompressedSize) throw new Error('ZIP 条目实际解压体积与声明不一致');
  return data;
}

function outputPath(root: string, name: string, stripPrefix: string): string {
  if (!name.startsWith(stripPrefix)) throw new Error('ZIP 公共前缀不匹配');
  const relative = name.slice(stripPrefix.length);
  const output = path.resolve(root, relative);
  if (!relative || !output.startsWith(root + path.sep)) throw new Error('解压目标路径越界');
  return output;
}

/** 同步接口供小程序使用，调用方负责替换原安装目录。 */
export function extractInspectedZipSync(
  buf: Buffer, entries: Entry[], dest: string, stripPrefix: string, options: ZipOptions,
): number {
  const limits = limitsFor(buf.length, options);
  const root = path.resolve(dest);
  fs.mkdirSync(root, { mode: 0o700 });
  let total = 0;
  try {
    for (const entry of entries) {
      options.signal?.throwIfAborted();
      if (entry.isDirectory) continue;
      const file = outputPath(root, entry.normalizedName, stripPrefix);
      const data = readZipEntryData(buf, entry, Math.min(limits.maxFileBytes, limits.maxUncompressedBytes - total));
      total += data.length;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data, { flag: 'wx' });
    }
    return total;
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

async function readAt(file: FileHandle, position: number, length: number, signal?: AbortSignal): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  let offset = 0;
  while (offset < length) {
    signal?.throwIfAborted();
    const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset);
    if (!bytesRead) throw new Error('ZIP 文件意外截断');
    offset += bytesRead;
  }
  return buffer;
}

// 验摘要和解压共用同一文件句柄，避免重新按路径打开其他文件。
async function* chunks(file: FileHandle, start: number, length: number, signal?: AbortSignal) {
  for (let i = 0; i < length; i += 65536) {
    yield await readAt(file, start + i, Math.min(65536, length - i), signal);
  }
}

async function readDirectory(file: FileHandle, size: number, limits: ReturnType<typeof limitsFor>, options: ZipOptions) {
  const read = (offset: number, length: number) => readAt(file, offset, length, options.signal);
  const tailLength = Math.min(size, maxTail);
  const directory = locateDirectory(await read(size - tailLength, tailLength), size);
  const entries = parseDirectory(await read(directory.start, directory.length), directory, limits, options.legacyPaths);
  for (const entry of entries) {
    const offset = entry.localHeaderOffset;
    checkLocalHeader(entry, await read(offset, 30), limits);
    checkLocalName(entry, await read(offset + 30, Buffer.byteLength(entry.rawName)));
    const end = entry.dataStart + entry.compressedSize;
    if (entry.flags & 8) checkDescriptor(entry, await read(end, Math.min(16, entry.boundary - end)));
  }
  return visibleEntries(entries, options.legacyPaths).filter((entry) => !entry.isDirectory);
}

/** 独占创建全新解压目录。胶囊安装器应传入暂存路径，全量验证后再发布。 */
export async function extractSecureZipFile(zipPath: string, dest: string, options: StreamOptions = {}) {
  const { signal } = options;
  signal?.throwIfAborted();
  const file = await fs.promises.open(zipPath, 'r');
  const root = path.resolve(dest);
  let created = false;
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error('无效的 ZIP 文件');
    const limits = limitsFor(stat.size, options);
    const hash = crypto.createHash('sha256');
    for await (const chunk of chunks(file, 0, stat.size, signal)) hash.update(chunk);
    const sha256 = hash.digest('hex');
    checkDigest(sha256, options.expectedSha256);
    const files = await readDirectory(file, stat.size, limits, options);
    if (!files.length) throw new Error('压缩包为空，未包含任何文件');
    const layout = options.prepare?.(files);
    const stripPrefix = layout?.stripPrefix ?? '';
    const expected = new Map(options.expectedFiles?.map((item) => [item.path, item]));
    if (options.expectedFiles && (expected.size !== files.length || expected.size !== options.expectedFiles.length)) {
      throw new Error('ZIP 文件集合与清单不一致');
    }
    const totalBytes = files.reduce((sum, entry) => sum + entry.uncompressedSize, 0);
    let extractedFiles = 0;
    let extractedBytes = 0;
    let lastProgressAt = 0;
    const report = (force = false) => {
      if (!options.onProgress) return;
      const now = performance.now();
      if (!force && now - lastProgressAt < 150) return;
      lastProgressAt = now;
      const fraction = totalBytes ? extractedBytes / totalBytes : extractedFiles / files.length;
      options.onProgress({
        extractedFiles, totalFiles: files.length, extractedBytes, totalBytes,
        percent: extractedFiles === files.length ? 100 : Math.min(99, Math.floor(fraction * 100)),
      });
    };

    signal?.throwIfAborted();
    await fs.promises.mkdir(path.dirname(root), { recursive: true });
    await fs.promises.mkdir(root, { mode: 0o700 });
    created = true;
    report(true);
    if (layout) files.sort((a, b) => Number(b === layout.first) - Number(a === layout.first));
    for (const entry of files) {
      signal?.throwIfAborted();
      const target = outputPath(root, entry.normalizedName, stripPrefix);
      const item = expected.get(entry.normalizedName);
      if (options.expectedFiles && item?.size !== entry.uncompressedSize) throw new Error('ZIP 条目与清单不一致');
      const digest = item && crypto.createHash('sha256');
      const first = layout && entry === layout.first;
      const limit = first ? Math.min(limits.maxFileBytes, layout.firstLimit) : limits.maxFileBytes;
      if (entry.uncompressedSize > limit) throw new Error('单文件声明体积超出安全上限');
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      let size = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          size += chunk.length;
          extractedBytes += chunk.length;
          if (size > limit || extractedBytes > limits.maxUncompressedBytes) {
            callback(new Error('实际解压体积超出安全上限'));
            return;
          }
          try {
            digest?.update(chunk);
            report();
          } catch (error) {
            callback(error as Error);
            return;
          }
          callback(null, chunk);
        },
      });
      const source = Readable.from(chunks(file, entry.dataStart, entry.compressedSize, signal), { objectMode: false });
      const output = fs.createWriteStream(target, { flags: 'wx' });
      if (entry.compressionMethod === 8) {
        await pipeline(source, zlib.createInflateRaw(), counter, output, { signal });
      } else {
        await pipeline(source, counter, output, { signal });
      }
      if (size !== entry.uncompressedSize) throw new Error('ZIP 条目实际解压体积与声明不一致');
      if (item && digest?.digest('hex') !== item.sha256) throw new Error('ZIP 文件 SHA256 与清单不一致');
      if (first) layout.validate(await fs.promises.readFile(target, { signal }));
      extractedFiles++;
    }
    report(true);
    signal?.throwIfAborted();
    return { sha256, compressedBytes: stat.size, uncompressedBytes: extractedBytes, fileCount: files.length, stripPrefix };
  } catch (error) {
    if (created) await fs.promises.rm(root, { recursive: true, force: true });
    throw error;
  } finally {
    await file.close();
  }
}
