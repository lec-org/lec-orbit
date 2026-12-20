import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { OrbitConfig } from '../src/shared/ipc';
import { BUILTIN_DEFAULT_PET_PACK_ID, OrbitPetPackManifestSchema, type OrbitPetPackManifest } from '../src/shared/pet';

export interface LegacyPet {
  id: string;
  name: string;
  dialogues?: OrbitPetPackManifest['dialogues'];
  states: Record<string, Uint8Array>;
}

// This bridge reads only the configured pack. Never accept a name or path from the renderer.
export async function readLegacyPet(userDataDir: string, config: OrbitConfig): Promise<LegacyPet> {
  const id = config.desktopPetPackId;
  if (id === BUILTIN_DEFAULT_PET_PACK_ID) throw Error('旧版正在使用默认精灵，无需导入');
  if (!OrbitPetPackManifestSchema.shape.id.safeParse(id).success) throw Error('旧版皮肤 ID 无效');

  async function read(name: string, limit: number) {
    const parts = ['pet-packs', id, ...name.split('/')];
    let target = userDataDir;
    for (const part of parts) {
      if (!part || /[<>:"|?*#%\0]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)) throw Error();
      target = path.join(target, part);
      if ((await fs.lstat(target)).isSymbolicLink()) throw Error();
    }
    const stat = await fs.stat(target);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw Error();
    return fs.readFile(target);
  }

  let manifest;
  try {
    manifest = OrbitPetPackManifestSchema.parse(JSON.parse((await read('pet.json', 1024 * 1024)).toString('utf8')));
  } catch {
    throw Error('旧版皮肤不存在或清单无效');
  }
  if (manifest.id !== id || manifest.type !== 'sprite' || manifest.entry !== undefined) {
    throw Error('仅支持与旧版选择一致的图片包');
  }
  const states: LegacyPet['states'] = {};
  const cache = new Map<string, Uint8Array>();
  try {
    for (const [mood, file] of Object.entries(manifest.states)) {
      if (!/\.(png|jpe?g|webp|gif)$/i.test(file)) throw Error();
      const key = file.replaceAll('\\', '/').replace(/^\.\//, '');
      const cached = cache.get(key);
      if (cached) {
        states[mood] = cached;
        continue;
      }
      const data = await read(key, 3 * 1024 * 1024);
      const header = data.toString('latin1', 0, 12);
      if (!/^(?:\x89PNG\r\n\x1a\n|\xff\xd8\xff|GIF8[79]a|RIFF[\s\S]{4}WEBP)/.test(header)) throw Error();
      states[mood] = new Uint8Array(data);
      cache.set(key, states[mood]);
    }
  } catch {
    // Avoid exposing host paths to the MiniApp through filesystem errors.
    throw Error('旧版图片无效、缺失或超过 3 MB');
  }
  return { id, name: manifest.name, dialogues: manifest.dialogues, states };
}
