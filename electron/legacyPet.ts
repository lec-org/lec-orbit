import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { OrbitConfig } from '../src/shared/ipc';
import { BUILTIN_DEFAULT_PET_PACK_ID, OrbitPetPackManifestSchema, type OrbitPetPackManifest } from '../src/shared/pet';

export interface LegacyPet {
  imageOnly?: boolean;
  id: string;
  name: string;
  dialogues?: OrbitPetPackManifest['dialogues'];
  states: Record<string, Uint8Array>;
}

function safePath(name: string) {
  const normalized = name.replaceAll('\\', '/').replace(/^\.\//, '');
  if (normalized.split('/').some(part => !part || /[<>:"|?*#%\0]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part))) throw Error();
  return normalized;
}

async function read(userDataDir: string, id: string, name: string, limit: number) {
  let target = userDataDir;
  const parts = name.split('/');
  const file = parts.pop()!;
  for (const part of ['pet-packs', id, ...parts]) {
    target = path.join(target, part);
    if (!(await fs.lstat(target)).isDirectory()) throw Error();
  }
  target = path.join(target, file);
  const stat = await fs.lstat(target);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw Error();
  return fs.readFile(target);
}

async function readManifest(userDataDir: string, id: string) {
  if (id === BUILTIN_DEFAULT_PET_PACK_ID) throw Error('旧版正在使用默认精灵，无需导入');
  if (!OrbitPetPackManifestSchema.shape.id.safeParse(id).success) throw Error('旧版皮肤 ID 无效');

  let manifest;
  try {
    safePath(id);
    const json = await read(userDataDir, id, 'pet.json', 1024 * 1024);
    manifest = OrbitPetPackManifestSchema.parse(JSON.parse(json.toString('utf8')));
  } catch {
    throw Error('旧版皮肤不存在或清单无效');
  }
  const script = manifest.type === 'sandbox' && !!manifest.entry && /\.html$/i.test(manifest.entry);
  if (manifest.id !== id || (manifest.entry !== undefined && !script)) {
    throw Error('仅支持与旧版选择一致的图片包');
  }
  try {
    if (manifest.entry) safePath(manifest.entry);
    const images = Object.entries(manifest.states).map(([mood, file]) => {
      if (!/\.(png|jpe?g|webp|gif)$/i.test(file)) throw Error();
      return [mood, safePath(file)] as const;
    });
    return { manifest, script, images };
  } catch {
    throw Error('旧版图片无效、缺失或超过 3 MB');
  }
}

export async function listLegacyPets(userDataDir: string): Promise<Array<{ id: string; name: string }>> {
  const root = path.join(userDataDir, 'pet-packs');
  const pets = [];
  try {
    if (!(await fs.lstat(root)).isDirectory()) return [];
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        const { manifest } = await readManifest(userDataDir, entry.name);
        pets.push({ id: manifest.id, name: manifest.name });
      } catch {
        // A broken pack must not hide other installed pets.
        continue;
      }
    }
  } catch {
    return [];
  }
  return pets;
}

export async function readLegacyPet(userDataDir: string, config: OrbitConfig): Promise<LegacyPet> {
  const id = config.desktopPetPackId;
  const { manifest, script, images } = await readManifest(userDataDir, id);
  const states: LegacyPet['states'] = {};
  const cache = new Map<string, Uint8Array>();
  try {
    for (const [mood, file] of images) {
      const cached = cache.get(file);
      if (cached) {
        states[mood] = cached;
        continue;
      }
      const data = await read(userDataDir, id, file, 3 * 1024 * 1024);
      const header = data.toString('latin1', 0, 12);
      if (!/^(?:\x89PNG\r\n\x1a\n|\xff\xd8\xff|GIF8[79]a|RIFF[\s\S]{4}WEBP)/.test(header)) throw Error();
      states[mood] = new Uint8Array(data);
      cache.set(file, states[mood]);
    }
  } catch {
    // Avoid exposing host paths to the MiniApp through filesystem errors.
    throw Error('旧版图片无效、缺失或超过 3 MB');
  }
  return { ...(script && { imageOnly: true }), id, name: manifest.name, dialogues: manifest.dialogues, states };
}
