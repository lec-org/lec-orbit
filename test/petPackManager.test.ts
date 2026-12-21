import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { snapshotPetScript } from '../electron/pet/petPackManager';
import { isAllowedPetFrameNavigation, scriptAssetResponse } from '../electron/pet/petProtocol';

let dir: string;
let pack: string;
const snapshot = () => snapshotPetScript(dir, 'momo');
function manifest(entry?: string) {
  fs.writeFileSync(path.join(pack, 'pet.json'), JSON.stringify({
    manifestVersion: 1, id: 'momo', name: '桃桃', type: 'sandbox', states: { idle: 'idle.png' }, entry,
  }));
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-script-'));
  pack = path.join(dir, 'pet-packs', 'momo');
  fs.mkdirSync(pack, { recursive: true });
  manifest('index.html');
  fs.writeFileSync(path.join(pack, 'index.html'), '<p>桃桃</p>');
  fs.writeFileSync(path.join(pack, 'idle.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('只允许当前包的脚本快照，响应限定沙箱来源、类型和缓存', async () => {
  const state = await snapshot();
  expect(isAllowedPetFrameNavigation(state.entryUrl, 'momo')).toBe(true);
  const response = scriptAssetResponse(new Request(state.entryUrl), state);
  expect(await response.text()).toBe('<p>桃桃</p>');
  expect(response.headers.get('content-type')).toContain('text/html');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('access-control-allow-origin')).toBe('null');
  expect(response.headers.get('content-security-policy')).toContain('script-src orbit-pet://pack/momo/');
  for (const file of ['../momo/index.html', '%2e%2e/x.js', '..%2fx.js', '..%5cx.js']) {
    expect(isAllowedPetFrameNavigation('orbit-pet://pack/momo/' + file, 'momo')).toBe(false);
  }
  const status = (file: string) => scriptAssetResponse(new Request('orbit-pet://pack/' + file), state).status;
  expect(status('momo2/index.html')).toBe(403);
  expect(status('momo/..%2fx.js')).toBe(403);
  expect(status('momo/unknown.js')).toBe(404);
});

test('缺失入口、非 HTML 入口和路径穿越均拒绝', async () => {
  await expect(snapshotPetScript(dir, '../momo')).rejects.toThrow();
  for (const entry of [undefined, 'missing.html', 'idle.png', '../momo/index.html', '..\\momo\\index.html']) {
    manifest(entry);
    await expect(snapshot()).rejects.toThrow();
  }
});

test('禁止硬链接和目录符号链接', async () => {
  const outside = path.join(dir, 'outside.js');
  fs.writeFileSync(outside, '');
  const link = path.join(pack, 'link.js');
  fs.linkSync(outside, link);
  await expect(snapshot()).rejects.toThrow('硬链接');
  fs.unlinkSync(link);
  const target = path.join(dir, 'outside');
  fs.mkdirSync(target);
  fs.symlinkSync(target, path.join(pack, 'sub'), 'junction');
  await expect(snapshot()).rejects.toThrow('符号链接');
});

test('限制脚本、图片大小和类型并检查图片文件头', async () => {
  for (const [name, size, reason] of [
    ['extra.js', 1024 ** 2 + 1, '1 MB'], ['extra.png', 3 * 1024 ** 2 + 1, '3 MB'],
    ['extra.jpg', 20, '图片文件头'], ['extra.exe', 1, '不支持的文件类型'],
  ] as const) {
    const file = path.join(pack, name);
    fs.writeFileSync(file, Buffer.alloc(size));
    await expect(snapshot()).rejects.toThrow(reason);
    fs.unlinkSync(file);
  }
  for (let i = 0; i < 118; i++) fs.writeFileSync(path.join(pack, `${i}.js`), '');
  await expect(snapshot()).rejects.toThrow('120 个文件');
});
