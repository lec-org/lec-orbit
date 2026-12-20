import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readLegacyPet } from '../electron/legacyPet';
import { OrbitConfigSchema } from '../src/shared/ipc';

const config = OrbitConfigSchema.parse({ desktopPetPackId: 'momo' });
const manifest = {
  manifestVersion: 1, id: 'momo', name: '桃桃', states: { idle: 'images/a.png' },
  author: 'not shared', dialogues: { idle: ['你好'] },
};
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
let dir: string;
let pack: string;
function write(extra: object) {
  fs.writeFileSync(path.join(pack, 'pet.json'), JSON.stringify({ ...manifest, ...extra }));
}
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-legacy-'));
  pack = path.join(dir, 'pet-packs', 'momo');
  fs.mkdirSync(path.join(pack, 'images'), { recursive: true });
  write({});
  fs.writeFileSync(path.join(pack, 'images/a.png'), png);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('reads only the selected sprite and never changes the legacy copy', async () => {
  const pet = await readLegacyPet(dir, config);
  expect(pet).toEqual({ id: 'momo', name: '桃桃', dialogues: manifest.dialogues, states: { idle: new Uint8Array(png) } });
  pet.states.idle.fill(0);
  expect((await readLegacyPet(dir, config)).states.idle).toEqual(new Uint8Array(png));
  await expect(readLegacyPet(dir, { ...config, desktopPetPackId: 'orbit-default' })).rejects.toThrow();
});

test('rejects mismatched IDs, scripts, traversal and junctions', async () => {
  for (const patch of [{ id: 'other' }, { type: 'sandbox' }, { entry: 'app.js' }, { states: { idle: '../momo/images/a.png' } }]) {
    write(patch);
    await expect(readLegacyPet(dir, config)).rejects.toThrow();
  }
  fs.symlinkSync(path.join(pack, 'images'), path.join(pack, 'linked'), 'junction');
  write({ states: { idle: 'linked/a.png' } });
  await expect(readLegacyPet(dir, config)).rejects.toThrow();
});

test('rejects non-image data and oversized files without exposing host paths', async () => {
  for (const data of [Buffer.from('<svg/>'), Buffer.concat([png, Buffer.alloc(3 * 1024 * 1024)])]) {
    fs.writeFileSync(path.join(pack, 'images/a.png'), data);
    await expect(readLegacyPet(dir, config)).rejects.toThrow('旧版图片无效、缺失或超过 3 MB');
  }
});

test('reuses shared images across moods only within the same import', async () => {
  write({ states: { idle: 'images/a.png', happy: './images/a.png', talking: 'images/a.png' } });
  const first = await readLegacyPet(dir, config);
  expect(first.states.happy).toBe(first.states.idle);
  expect(first.states.talking).toBe(first.states.idle);
  const second = await readLegacyPet(dir, config);
  expect(second.states.idle).not.toBe(first.states.idle);
});
