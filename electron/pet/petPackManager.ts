import fs from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import {
  BUILTIN_DEFAULT_PET_PACK, BUILTIN_DEFAULT_PET_PACK_ID, OrbitPetPackManifestSchema,
  type InstalledPetPackSummary, type PetMood,
} from '../../src/shared/pet';
import { parseZipCentralDirectory } from '../miniapp/zipExtractor';

const MB = 1024 * 1024;
const MAX_ZIP = 20 * MB;
const MAX_TOTAL = 40 * MB;
const MAX_IMAGE = 3 * MB;
const MAX_FILES = 120;
const raster = /\.(png|jpe?g|gif|webp)$/i;
const code = /\.(html|m?js|css|json|svg)$/i;

function safeName(raw: string): string {
  const name = raw.replaceAll('\\', '/').replace(/^\.\//, '');
  if (name.split('/').some(part => !part || /[<>:"|?*#%\0]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part))) {
    throw new Error('非法路径或路径穿越：' + raw);
  }
  return name;
}

function imageMime(data: Buffer): string {
  if (data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(data.toString('latin1', 0, 6))) return 'image/gif';
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  throw new Error('图片文件头无效，仅支持 PNG、JPEG、GIF 或 WebP');
}

class PackFiles {
  readonly files = new Map<string, Buffer>();
  private total = 0;

  add(name: string, size: number, read: () => Buffer) {
    if (this.files.has(name)) throw new Error('重复文件：' + name);
    if (this.files.size >= MAX_FILES || this.total + size > MAX_TOTAL) throw new Error('桌宠包超过 120 个文件或 40 MB');
    const isImage = raster.test(name);
    if (!isImage && !code.test(name)) throw new Error('不支持的文件类型：' + name);
    if (!isImage && size > MB) throw new Error('文本文件超过 1 MB');
    if (isImage && size > MAX_IMAGE) throw new Error('图片超过 3 MB');
    const data = read();
    if (data.length !== size) throw new Error('文件大小不匹配：' + name);
    if (isImage) imageMime(data);
    this.total += size;
    this.files.set(name, data);
  }

  describe(revision = String(Date.now())): InstalledPetPackSummary {
    const json = this.files.get('pet.json');
    if (!json) throw new Error('未找到 pet.json');
    const manifest = OrbitPetPackManifestSchema.parse(JSON.parse(json.toString('utf8')));
    if (manifest.id === BUILTIN_DEFAULT_PET_PACK_ID) throw new Error('orbit-default 是内置保留 ID');
    const stateUrls: InstalledPetPackSummary['stateUrls'] = {};
    for (const [mood, file] of Object.entries(manifest.states)) {
      const data = this.files.get(safeName(file));
      if (!data || !raster.test(file)) throw new Error('找不到状态图片：' + file);
      if (data.length > MAX_IMAGE) throw new Error('图片超过 3 MB');
      stateUrls[mood as PetMood] = 'data:' + imageMime(data) + ';base64,' + data.toString('base64');
    }
    this.files.set('pet.json', Buffer.from(JSON.stringify(manifest)));
    const { id, name, author, version, description, type, size, anchor, bubbleTheme, dialogues } = manifest;
    let sandboxEntryUrl: string | undefined;
    if (type === 'sandbox' && manifest.entry !== undefined) {
      const entry = safeName(manifest.entry);
      if (!/\.html$/i.test(entry) || !this.files.has(entry)) throw new Error('无效的沙箱 HTML 入口');
      sandboxEntryUrl = 'orbit-pet://pack/' + id + '/' + entry + '?rev=' + revision;
    }
    return {
      sandboxEntryUrl, revision: sandboxEntryUrl ? revision : undefined, id, name, author, version, description, type, size, anchor, bubbleTheme, dialogues,
      builtin: false, stateUrls, previewDataUrl: stateUrls.idle,
      compatibilityNote: type === 'sandbox' && !sandboxEntryUrl ? '缺少 HTML 入口，使用静态图片。' : undefined,
    };
  }
}

const IGNORED_DIRECTORY_ENTRIES = new Set(['.DS_Store', 'Thumbs.db', '__MACOSX']);

function readDirectory(root: string): PackFiles {
  const pack = new PackFiles();
  function visit(dir: string, prefix: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      // 跳过 macOS / Windows 常见的目录元数据垃圾文件，避免解包导入时误报非法文件
      if (IGNORED_DIRECTORY_ENTRIES.has(entry.name)) continue;
      const file = path.join(dir, entry.name);
      const name = safeName(prefix + entry.name);
      if (entry.isDirectory()) visit(file, name + '/');
      else if (entry.isFile()) {
        const stat = fs.statSync(file);
        if (stat.nlink !== 1) throw Error('不支持硬链接');
        pack.add(name, stat.size, () => fs.readFileSync(file));
      }
      else throw new Error('禁止符号链接或特殊文件：' + name);
    }
  }
  visit(root, '');
  return pack;
}

// Freeze the selected pack before confirmation. Never serve subsequent disk changes under an existing grant.
export function snapshotPetScript(userDataDir: string, id: string) {
  OrbitPetPackManifestSchema.shape.id.parse(id);
  const root = path.join(userDataDir, 'pet-packs');
  const dir = path.join(root, id);
  if (!fs.lstatSync(root).isDirectory() || !fs.lstatSync(dir).isDirectory()) throw Error('皮肤目录不可用');
  const pack = readDirectory(dir);
  const info = pack.describe('session');
  if (info.id !== id || !info.sandboxEntryUrl) throw Error('未找到可用的交互脚本');
  return { id, name: info.name, entryUrl: info.sandboxEntryUrl, files: pack.files };
}

export class PetPackManager {
  private readonly root: string;
  private readonly packs = new Map<string, InstalledPetPackSummary>();

  constructor(userDataDir: string) {
    this.root = path.resolve(userDataDir, 'pet-packs');
    fs.mkdirSync(this.root, { recursive: true });
    if (fs.lstatSync(this.root).isSymbolicLink()) throw new Error('桌宠目录不能是符号链接');
    for (const entry of fs.readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      try {
        const dir = path.join(this.root, entry.name);
        const pack = readDirectory(dir).describe(String(fs.statSync(path.join(dir, 'pet.json')).mtimeMs));
        if (pack.id === entry.name) this.packs.set(pack.id, pack);
      } catch (error) {
        console.warn('跳过损坏的桌宠包', entry.name, error);
      }
    }
  }

  resolvePackAssetPath(packId: string, relPath: string): string | null {
    if (!this.packs.has(packId) || !OrbitPetPackManifestSchema.shape.id.safeParse(packId).success) return null;
    try {
      const name = safeName(relPath);
      if (!raster.test(name) && !code.test(name)) return null;
      const root = path.join(this.root, packId);
      const file = path.resolve(root, name);
      const relLogical = path.relative(root, file);
      if (!relLogical || relLogical.startsWith('..') || path.isAbsolute(relLogical)) return null;
      if (!fs.lstatSync(file).isFile()) return null;
      // 分别解析包根目录与目标文件的真实路径：既兼容 macOS /tmp -> /private/tmp 等软链祖先目录，又阻断包内符号链接逃逸
      const realRoot = fs.realpathSync.native(root);
      const realFile = fs.realpathSync.native(file);
      const relReal = path.relative(realRoot, realFile);
      if (!relReal || relReal.startsWith('..') || path.isAbsolute(relReal) || relReal !== relLogical) {
        return null;
      }
      return file;
    } catch {
      return null;
    }
  }

  listPacks(): InstalledPetPackSummary[] {
    return [BUILTIN_DEFAULT_PET_PACK, ...this.packs.values()];
  }

  getPackById(id: string): InstalledPetPackSummary {
    return this.packs.get(id) ?? BUILTIN_DEFAULT_PET_PACK;
  }

  importFromZipBuffer(buf: Buffer): InstalledPetPackSummary {
    if (buf.length > MAX_ZIP) throw new Error('ZIP 超过 20 MB');
    const entries = parseZipCentralDirectory(buf).filter(e => !e.isDirectory);
    const folder = entries[0]?.normalizedName.split('/')[0] + '/';
    const strip = entries.every(e => e.normalizedName.startsWith(folder)) ? folder.length : 0;
    const pack = new PackFiles();
    for (const entry of entries) {
      const { localHeaderOffset: at, compressionMethod, compressedSize, uncompressedSize } = entry;
      const name = safeName(entry.normalizedName.slice(strip));
      pack.add(name, uncompressedSize, () => {
        if (buf.readUInt32LE(at) !== 0x04034b50 || (buf.readUInt16LE(at + 6) & 1)) throw new Error('无效或加密的 ZIP');
        const length = buf.readUInt16LE(at + 26);
        const start = at + 30 + length + buf.readUInt16LE(at + 28);
        if (buf.toString('utf8', at + 30, at + 30 + length) !== entry.rawName || start + compressedSize > buf.length) {
          throw new Error('ZIP 文件头不一致');
        }
        const data = buf.subarray(start, start + compressedSize);
        if (compressionMethod === 0) return data;
        if (compressionMethod !== 8) throw new Error('不支持的 ZIP 压缩方式');
        return inflateRawSync(data, { maxOutputLength: Math.max(1, uncompressedSize) });
      });
    }
    return this.install(pack);
  }

  importFromFile(filePath: string): InstalledPetPackSummary {
    const file = path.resolve(filePath);
    const stat = fs.lstatSync(file);
    if (stat.isDirectory()) return this.install(readDirectory(file));
    if (!stat.isFile()) throw new Error('禁止符号链接或特殊文件');
    if (path.basename(file) === 'pet.json') {
      const dir = path.dirname(file);
      if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('禁止符号链接');
      return this.install(readDirectory(dir));
    }
    if (path.extname(file).toLowerCase() !== '.zip') throw new Error('请选择 ZIP 或 pet.json');
    if (stat.size > MAX_ZIP) throw new Error('ZIP 超过 20 MB');
    return this.importFromZipBuffer(fs.readFileSync(file));
  }

  private packPath(id: string): string {
    OrbitPetPackManifestSchema.shape.id.parse(id);
    const target = path.resolve(this.root, safeName(id));
    if (id === BUILTIN_DEFAULT_PET_PACK_ID || path.dirname(target) !== this.root) throw new Error('不能修改内置桌宠或非法目录');
    return target;
  }

  private install(pack: PackFiles): InstalledPetPackSummary {
    const summary = pack.describe();
    const target = this.packPath(summary.id);
    const temp = fs.mkdtempSync(path.join(this.root, '.import-'));
    const staged = path.join(temp, 'new');
    const backup = path.join(temp, 'old');
    let committed = false;
    try {
      for (const [name, data] of pack.files) {
        const file = path.join(staged, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, data, { flag: 'wx' });
      }
      if (fs.existsSync(target)) fs.renameSync(target, backup);
      try {
        fs.renameSync(staged, target);
      } catch (error) {
        if (fs.existsSync(backup)) fs.renameSync(backup, target);
        throw error;
      }
      committed = true;
      this.packs.set(summary.id, summary);
      return summary;
    } finally {
      // Keep the backup for recovery if Windows prevented rollback.
      if (committed || !fs.existsSync(backup)) fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  removePack(packId: string): void {
    const target = this.packPath(packId);
    fs.rmSync(target, { recursive: true, force: true });
    this.packs.delete(packId);
  }
}
