import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { snapshotPetScript } from '../electron/pet/petPackManager';
import { scriptAssetResponse } from '../electron/pet/petProtocol';
import { listLegacyPets, readLegacyPet } from '../electron/legacyPet';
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

test('只枚举有效清单，跳过损坏、保留、ID 不匹配和链接目录，不读取图片', async () => {
  const root = path.dirname(pack);
  for (const id of ['luna', 'broken', 'orbit-default', 'wrong']) {
    fs.mkdirSync(path.join(root, id));
    fs.writeFileSync(path.join(root, id, 'pet.json'), id === 'broken' ? '{' : JSON.stringify({
      ...manifest, id: id === 'wrong' ? 'other' : id, name: '月月',
    }));
  }
  const outside = path.join(dir, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'pet.json'), JSON.stringify({ ...manifest, id: 'linked' }));
  fs.symlinkSync(outside, path.join(root, 'linked'), 'junction');
  const reads = spyOn(fs.promises, 'readFile');
  try {
    const pets = await listLegacyPets(dir);
    expect(pets.sort((a, b) => a.id.localeCompare(b.id))).toEqual([{ id: 'luna', name: '月月' }, { id: 'momo', name: '桃桃' }]);
    expect(reads.mock.calls.every(([file]) => path.basename(String(file)) === 'pet.json')).toBe(true);
  } finally {
    reads.mockRestore();
  }
});

test('多个状态引用同一路径时只读取一次图片', async () => {
  write({ states: { idle: 'images/a.png', happy: './images/a.png', sleep: 'images\\a.png' } });
  const reads = spyOn(fs.promises, 'readFile');
  try {
    const { states } = await readLegacyPet(dir, config);
    expect(states.happy).toBe(states.idle);
    expect(states.sleep).toBe(states.idle);
    expect(reads.mock.calls.filter(([file]) => String(file).endsWith('a.png'))).toHaveLength(1);
    const second = await readLegacyPet(dir, config);
    expect(second.states.idle).not.toBe(states.idle);
    expect(reads.mock.calls.filter(([file]) => String(file).endsWith('a.png'))).toHaveLength(2);
  } finally {
    reads.mockRestore();
  }
});

test('reads only the selected sprite and never changes the legacy copy', async () => {
  const pet = await readLegacyPet(dir, config);
  expect(pet).toEqual({ id: 'momo', name: '桃桃', dialogues: manifest.dialogues, states: { idle: new Uint8Array(png) } });
  pet.states.idle.fill(0);
  expect((await readLegacyPet(dir, config)).states.idle).toEqual(new Uint8Array(png));
  await expect(readLegacyPet(dir, { ...config, desktopPetPackId: 'orbit-default' })).rejects.toThrow();
});

test('无 HTML 入口的旧版沙箱包沿用图片回退，不授予脚本能力', async () => {
  write({ type: 'sandbox' });
  const pet = await readLegacyPet(dir, config);
  expect(pet.states.idle).toEqual(new Uint8Array(png));
  expect(pet.imageOnly).toBeUndefined();
  await expect(snapshotPetScript(dir, 'momo')).rejects.toThrow();
});

test('rejects mismatched IDs, invalid entries, traversal and junctions', async () => {
  for (const patch of [{ id: 'other' }, { type: 'sandbox', entry: 'app.js' }, { entry: 'app.js' }, { states: { idle: '../momo/images/a.png' } }]) {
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

test('脚本授权绑定确认前快照，拒绝其他包，静态导入不携带代码', async () => {
  write({ type: 'sandbox', entry: 'pet.html' });
  const source = path.join(pack, 'pet.html');
  fs.writeFileSync(source, '<p>old</p>');
  expect((await readLegacyPet(dir, config)).imageOnly).toBe(true);
  const snapshot = await snapshotPetScript(dir, 'momo');
  fs.writeFileSync(source, '<p>changed</p>');
  const response = scriptAssetResponse(new Request(snapshot.entryUrl), snapshot);
  expect(await response.text()).toBe('<p>old</p>');
  expect(response.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
  expect(scriptAssetResponse(new Request('orbit-pet://pack/other/pet.html'), snapshot).status).toBe(403);
});
