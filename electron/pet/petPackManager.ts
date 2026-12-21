import { promises as fs } from 'node:fs';
import path from 'node:path';
import { BUILTIN_DEFAULT_PET_PACK_ID, OrbitPetPackManifestSchema } from '../../src/shared/pet';

const MB = 1024 * 1024;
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

function validateManifest(files: Map<string, Buffer>, id: string) {
  const json = files.get('pet.json');
  if (!json) throw new Error('未找到 pet.json');
  const manifest = OrbitPetPackManifestSchema.parse(JSON.parse(json.toString('utf8')));
  if (manifest.id === BUILTIN_DEFAULT_PET_PACK_ID) throw new Error('orbit-default 是内置保留 ID');
  for (const file of Object.values(manifest.states)) {
    const data = files.get(safeName(file));
    if (!data || !raster.test(file)) throw new Error('找不到状态图片：' + file);
  }
  if (manifest.id !== id || manifest.type !== 'sandbox' || !manifest.entry) throw Error('未找到可用的交互脚本');
  const entry = safeName(manifest.entry);
  if (!/\.html$/i.test(entry) || !files.has(entry)) throw new Error('无效的沙箱 HTML 入口');
  files.set('pet.json', Buffer.from(JSON.stringify(manifest)));
  return { id, name: manifest.name, entryUrl: `orbit-pet://pack/${id}/${entry}?rev=session`, files };
}

const IGNORED_DIRECTORY_ENTRIES = new Set(['.DS_Store', 'Thumbs.db', '__MACOSX']);

async function readDirectory(root: string) {
  const files = new Map<string, Buffer>();
  let total = 0;
  async function visit(dir: string, prefix: string): Promise<void> {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      // 跳过 macOS / Windows 常见的目录元数据垃圾文件，避免解包导入时误报非法文件
      if (IGNORED_DIRECTORY_ENTRIES.has(entry.name)) continue;
      const file = path.join(dir, entry.name);
      const name = safeName(prefix + entry.name);
      if (entry.isDirectory()) await visit(file, name + '/');
      else if (entry.isFile()) {
        const { nlink, size } = await fs.lstat(file);
        if (nlink !== 1) throw Error('不支持硬链接');
        if (files.has(name)) throw new Error('重复文件：' + name);
        if (files.size >= MAX_FILES || total + size > MAX_TOTAL) throw new Error('桌宠包超过 120 个文件或 40 MB');
        const image = raster.test(name);
        if (!image && !code.test(name)) throw new Error('不支持的文件类型：' + name);
        if (!image && size > MB) throw new Error('文本文件超过 1 MB');
        if (image && size > MAX_IMAGE) throw new Error('图片超过 3 MB');
        const data = await fs.readFile(file);
        if (data.length !== size) throw new Error('文件大小不匹配：' + name);
        if (image) imageMime(data);
        total += size;
        files.set(name, data);
      }
      else throw new Error('禁止符号链接或特殊文件：' + name);
    }
  }
  await visit(root, '');
  return files;
}

// Freeze the selected pack before confirmation. Never serve subsequent disk changes under an existing grant.
export async function snapshotPetScript(userDataDir: string, id: string) {
  OrbitPetPackManifestSchema.shape.id.parse(id);
  const root = path.join(userDataDir, 'pet-packs');
  const dir = path.join(root, id);
  if (!(await fs.lstat(root)).isDirectory() || !(await fs.lstat(dir)).isDirectory()) throw Error('皮肤目录不可用');
  return validateManifest(await readDirectory(dir), id);
}
