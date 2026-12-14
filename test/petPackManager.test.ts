import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PetPackManager } from '../electron/pet/petPackManager';
import { BUILTIN_DEFAULT_PET_PACK, pickPetDialogue } from '../src/shared/pet';
import { buildTestZip } from './helpers/miniappZip';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const manifest = { manifestVersion: 1, id: 'momo', name: '桃桃', states: { idle: 'images/a.png' } };
const files = [
  { name: 'pet.json', content: JSON.stringify(manifest) },
  { name: 'images/a.png', content: png, deflate: true },
];
let dir: string;
let manager: PetPackManager;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-pet-'));
  manager = new PetPackManager(dir);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('strip one wrapper, load preview, reload, list and remove', () => {
  const zip = buildTestZip(files.map(f => ({ ...f, name: 'wrapper/' + f.name })));
  const pack = manager.importFromZipBuffer(zip);
  expect(pack.previewDataUrl).toBe('data:image/png;base64,' + png.toString('base64'));
  expect(pack.stateUrls.idle).toBe(pack.previewDataUrl);
  expect(pack.size).toEqual({ width: 120, height: 120 });
  manager = new PetPackManager(dir);
  expect(manager.listPacks()).toEqual([BUILTIN_DEFAULT_PET_PACK, pack]);
  manager.removePack('momo');
  expect(manager.getPackById('momo')).toBe(BUILTIN_DEFAULT_PET_PACK);
  expect(fs.existsSync(path.join(dir, 'pet-packs/momo'))).toBe(false);
});

test('reject unsafe paths, reserved IDs and ZIP symlinks', () => {
  for (const name of ['../evil', 'a/../../evil', '/abs', 'C:\\evil', 'a/.. /evil']) {
    expect(() => manager.importFromZipBuffer(buildTestZip([...files, { name, content: 'x' }]))).toThrow();
  }
  const reserved = JSON.stringify({ ...manifest, id: 'orbit-default' });
  expect(() => manager.importFromZipBuffer(buildTestZip([{ name: 'pet.json', content: reserved }, files[1]]))).toThrow();
  expect(() => manager.removePack('orbit-default')).toThrow();
  expect(() => manager.removePack('../evil')).toThrow();
  const zip = buildTestZip(files);
  zip.writeUInt32LE(0o120777 * 65536, zip.indexOf(Buffer.from('504b0102', 'hex')) + 38);
  expect(() => manager.importFromZipBuffer(zip)).toThrow(/符号链接/);
});

test('invalid images and missing idle cannot replace an installed pack', () => {
  manager.importFromZipBuffer(buildTestZip(files));
  expect(() => manager.importFromZipBuffer(buildTestZip([files[0]]))).toThrow();
  expect(() => manager.importFromZipBuffer(buildTestZip([files[0], { ...files[1], content: 'fake' }]))).toThrow(/图片/);
  expect(new PetPackManager(dir).getPackById('momo').id).toBe('momo');
});

test('bound archive, file count, image size, total and actual inflated output', () => {
  expect(() => manager.importFromZipBuffer(Buffer.alloc(20 * 1024 ** 2 + 1))).toThrow(/20 MB/);
  const extra = Array.from({ length: 119 }, (_, i) => ({ name: i + '.js', content: '' }));
  expect(() => manager.importFromZipBuffer(buildTestZip([...files, ...extra]))).toThrow(/120/);
  for (const [name, declaredSize] of [['x.png', 3 * 1024 ** 2 + 1], ['x.js', 1024 ** 2 + 1], ['x.js', 1]] as const) {
    const zip = buildTestZip([...files, { name, content: 'too long', deflate: true, declaredSize }]);
    expect(() => manager.importFromZipBuffer(zip)).toThrow();
  }
});

test('import ZIP path, directory and pet.json, replace with sandbox preview and fall back on empty dialogue', () => {
  const zip = path.join(dir, 'pack.zip');
  fs.writeFileSync(zip, buildTestZip(files));
  expect(manager.importFromFile(zip).id).toBe('momo');
  const source = path.join(dir, 'source');
  fs.mkdirSync(path.join(source, 'images'), { recursive: true });
  for (const f of files) fs.writeFileSync(path.join(source, f.name), f.content);
  expect(manager.importFromFile(source).type).toBe('sprite');
  const json = path.join(source, 'pet.json');
  fs.writeFileSync(json, JSON.stringify({ ...manifest, type: 'sandbox', dialogues: { idle: ['你好'], feed: { snack: [] } } }));
  const pack = manager.importFromFile(json);
  expect(pack.compatibilityNote).toBeTruthy();
  expect(pickPetDialogue(pack, 'idle')).toBe('你好');
  expect(BUILTIN_DEFAULT_PET_PACK.dialogues.feed.snack).toContain(pickPetDialogue(pack, 'feed', 'snack'));
  expect(new PetPackManager(dir).getPackById('momo').type).toBe('sandbox');
});

test('sandbox entry, local assets and traversal checks', async () => {
  const sandbox = (entry: string) => buildTestZip([
    { name: 'pet.json', content: JSON.stringify({ ...manifest, type: 'sandbox', entry }) },
    files[1], { name: 'app/index.html', content: '<script src="pet.js"></script>' },
    { name: 'app/pet.js', content: 'void 0' },
  ]);
  for (const entry of ['../index.html', 'missing.html', 'app/pet.js']) {
    expect(() => manager.importFromZipBuffer(sandbox(entry))).toThrow();
  }
  const pack = manager.importFromZipBuffer(sandbox('./app/index.html'));
  expect(pack.sandboxEntryUrl).toBe(`orbit-pet://pack/momo/app/index.html?rev=${pack.revision}`);
  expect(pack.compatibilityNote).toBeUndefined();
  expect(manager.resolvePackAssetPath('momo', 'app/pet.js')).toBe(path.join(dir, 'pet-packs/momo/app/pet.js'));
  for (const file of ['../pet.json', 'app/../pet.json', 'missing.js', 'app', '/pet.json']) {
    expect(manager.resolvePackAssetPath('momo', file)).toBeNull();
  }
  expect(manager.resolvePackAssetPath('../momo', 'pet.json')).toBeNull();
  const restored = new PetPackManager(dir).getPackById(pack.id);
  expect(restored.revision).toBeTruthy();
  expect(restored.sandboxEntryUrl).toEndWith('?rev=' + restored.revision);
  const replacement = manager.importFromZipBuffer(sandbox('./app/index.html'));
  expect(replacement.revision).not.toBe(pack.revision);
  expect(replacement.sandboxEntryUrl).not.toBe(pack.sandboxEntryUrl);
  const { petAssetResponse } = await import('../electron/pet/petProtocol');
  const host = { resolvePetPackAsset: manager.resolvePackAssetPath.bind(manager) };
  const response = await petAssetResponse(pack.sandboxEntryUrl!, host);
  expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
  expect(response.headers.get('Content-Security-Policy')).toContain('connect-src orbit-pet: data: blob:;');
  expect(await response.text()).toContain('pet.js');
  expect((await petAssetResponse('orbit-pet://pack/momo/..%2fpet.json', host)).status).toBe(404);
});

test('text, extension, reserved device names and aggregate limits', () => {
  for (const name of ['con.js', 'nul.html', 'aux.svg', 'COM1.css', 'model.exe']) {
    expect(() => manager.importFromZipBuffer(buildTestZip([...files, { name, content: '' }]))).toThrow();
  }
  const full = { name: 'full.js', content: 'a'.repeat(1024 ** 2), deflate: true };
  expect(() => manager.importFromZipBuffer(buildTestZip([...files, { ...full, content: full.content + 'a' }]))).toThrow(/1 MB/);
  const many = Array.from({ length: 40 }, (_, i) => ({ ...full, name: i + '.js' }));
  expect(() => manager.importFromZipBuffer(buildTestZip([...files, ...many]))).toThrow(/40 MB/);
});

test('bubbleTheme rejects CSS urls/functions and allows pure colors', () => {
  const withColors = (bg: string, text = '#112233', border = 'rgba(0, 0, 0, 0.12)') => buildTestZip([
    { name: 'pet.json', content: JSON.stringify({ ...manifest, bubbleTheme: { light: { bg, text, border } } }) },
    files[1],
  ]);
  for (const unsafe of [
    'url(https://example.org/pixel)',
    'url("https://example.org/p.png")',
    'image-set(url(https://a.test/x.png) 1x)',
    'var(--lg-surface)',
    '#fff; background: url(https://a.test)',
    'linear-gradient(#fff, #000)',
  ]) {
    expect(() => manager.importFromZipBuffer(withColors(unsafe))).toThrow();
    expect(() => manager.importFromZipBuffer(withColors('#fff', '#000', unsafe))).toThrow();
  }
  for (const safe of [
    '#fff',
    '#1a2b3c80',
    'transparent',
    'rgb(255, 255, 255)',
    'rgba(18, 24, 38, 0.92)',
    'rgb(255 255 255 / 90%)',
    'hsl(210, 80%, 50%)',
    'hsla(210, 80%, 50%, 0.85)',
    'hsl(210deg 80% 50% / 0.8)',
  ]) {
    const pack = manager.importFromZipBuffer(withColors(safe));
    expect(pack.bubbleTheme?.light?.bg).toBe(safe);
  }
});
