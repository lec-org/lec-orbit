import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { snapshotPetScript } from '../electron/pet/petPackManager';
import { scriptAssetResponse } from '../electron/pet/petProtocol';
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

test('reads only the selected sprite and never changes the legacy copy', () => {
  const pet = readLegacyPet(dir, config);
  expect(pet).toEqual({ id: 'momo', name: '桃桃', dialogues: manifest.dialogues, states: { idle: new Uint8Array(png) } });
  pet.states.idle.fill(0);
  expect(readLegacyPet(dir, config).states.idle).toEqual(new Uint8Array(png));
  expect(() => readLegacyPet(dir, { ...config, desktopPetPackId: 'orbit-default' })).toThrow();
});

test('无 HTML 入口的旧版沙箱包沿用图片回退，不授予脚本能力', () => {
  write({ type: 'sandbox' });
  expect(readLegacyPet(dir, config).states.idle).toEqual(new Uint8Array(png));
  expect(readLegacyPet(dir, config).imageOnly).toBeUndefined();
  expect(() => snapshotPetScript(dir, 'momo')).toThrow();
});

test('rejects mismatched IDs, invalid entries, traversal and junctions', () => {
  for (const patch of [{ id: 'other' }, { type: 'sandbox', entry: 'app.js' }, { entry: 'app.js' }, { states: { idle: '../momo/images/a.png' } }]) {
    write(patch);
    expect(() => readLegacyPet(dir, config)).toThrow();
  }
  fs.symlinkSync(path.join(pack, 'images'), path.join(pack, 'linked'), 'junction');
  write({ states: { idle: 'linked/a.png' } });
  expect(() => readLegacyPet(dir, config)).toThrow();
});

test('rejects non-image data and oversized files without exposing host paths', () => {
  for (const data of [Buffer.from('<svg/>'), Buffer.concat([png, Buffer.alloc(3 * 1024 * 1024)])]) {
    fs.writeFileSync(path.join(pack, 'images/a.png'), data);
    expect(() => readLegacyPet(dir, config)).toThrow('旧版图片无效、缺失或超过 3 MB');
  }
});

test('脚本授权绑定确认前快照，拒绝其他包，静态导入不携带代码', async () => {
  write({ type: 'sandbox', entry: 'pet.html' });
  const source = path.join(pack, 'pet.html');
  fs.writeFileSync(source, '<p>old</p>');
  expect(readLegacyPet(dir, config).imageOnly).toBe(true);
  const snapshot = snapshotPetScript(dir, 'momo');
  fs.writeFileSync(source, '<p>changed</p>');
  const response = scriptAssetResponse(new Request(snapshot.entryUrl), snapshot);
  expect(await response.text()).toBe('<p>old</p>');
  expect(response.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
  expect(scriptAssetResponse(new Request('orbit-pet://pack/other/pet.html'), snapshot).status).toBe(403);
});
