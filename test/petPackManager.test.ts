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
  const { petAssetResponse, isAllowedPetFrameNavigation } = await import('../electron/pet/petProtocol');
  let activePackId = pack.id;
  const host = {
    resolvePetPackAsset: manager.resolvePackAssetPath.bind(manager),
    getActivePetPackId: () => activePackId,
  };
  const response = await petAssetResponse(pack.sandboxEntryUrl!, host);
  expect(response.status).toBe(200);
  expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
  expect(response.headers.get('Vary')).toBe('Origin');
  // 沙箱 iframe（Origin: null）请求同包 .mjs / fetch 资产时仅回显 null，非 null 来源不返回 ACAO
  const sandboxCorsResp = await petAssetResponse(pack.sandboxEntryUrl!, host, 'null');
  expect(sandboxCorsResp.status).toBe(200);
  expect(sandboxCorsResp.headers.get('Access-Control-Allow-Origin')).toBe('null');
  expect(sandboxCorsResp.headers.get('Vary')).toBe('Origin');
  const foreignOriginResp = await petAssetResponse(pack.sandboxEntryUrl!, host, 'https://evil.example');
  expect(foreignOriginResp.headers.get('Access-Control-Allow-Origin')).toBeNull();
  const csp = response.headers.get('Content-Security-Policy') ?? '';
  expect(csp).toContain(`script-src orbit-pet://pack/${pack.id}/ 'unsafe-inline';`);
  expect(csp).toContain(`style-src orbit-pet://pack/${pack.id}/ 'unsafe-inline';`);
  expect(csp).toContain(`img-src orbit-pet://pack/${pack.id}/ data: blob:;`);
  expect(csp).toContain(`connect-src orbit-pet://pack/${pack.id}/ data: blob:;`);
  expect(await response.text()).toContain('pet.js');
  expect((await petAssetResponse('orbit-pet://pack/momo/..%2fpet.json', host)).status).toBe(404);
  expect((await petAssetResponse('orbit-pet://pack/momo/../momo/pet.json', host)).status).toBe(404);
  expect((await petAssetResponse('orbit-pet://pack/momo/%2e%2e/pet.json', host)).status).toBe(404);

  // 安装第二个桌宠包，验证非激活包的跨包访问与子帧导航均被拦截
  const otherZip = buildTestZip([
    { name: 'pet.json', content: JSON.stringify({ ...manifest, id: 'kiki', name: '奇奇', type: 'sandbox', entry: 'app/index.html' }) },
    files[1],
    { name: 'app/index.html', content: '<h1>kiki</h1>' },
  ]);
  const otherPack = manager.importFromZipBuffer(otherZip);
  expect((await petAssetResponse(otherPack.sandboxEntryUrl!, host)).status).toBe(404);
  expect(isAllowedPetFrameNavigation(pack.sandboxEntryUrl!, pack.id)).toBe(true);
  expect(isAllowedPetFrameNavigation(otherPack.sandboxEntryUrl!, pack.id)).toBe(false);
  expect(isAllowedPetFrameNavigation('orbit-pet://pack/momo/../kiki/app/index.html', pack.id)).toBe(false);
  expect(isAllowedPetFrameNavigation('orbit-pet://pack/momo/%2e%2e/kiki/app/index.html', pack.id)).toBe(false);
  activePackId = 'orbit-default';
  expect((await petAssetResponse(pack.sandboxEntryUrl!, host)).status).toBe(404);
  expect(isAllowedPetFrameNavigation(pack.sandboxEntryUrl!, 'orbit-default')).toBe(false);
});

test('resolvePackAssetPath 兼容软链祖先目录同时阻断包内符号链接逃逸，目录导入跳过系统元数据文件', () => {
  const sandboxZip = buildTestZip([
    { name: 'pet.json', content: JSON.stringify({ ...manifest, type: 'sandbox', entry: 'app/index.html' }) },
    files[1],
    { name: 'app/index.html', content: '<script src="pet.js"></script>' },
    { name: 'app/pet.js', content: 'void 0' },
  ]);
  manager.importFromZipBuffer(sandboxZip);

  // 通过带符号链接的祖先路径实例化 PetPackManager（复现 macOS /tmp -> /private/tmp 场景）
  const symlinkAncestor = path.join(dir, 'alias-user-data');
  fs.symlinkSync(dir, symlinkAncestor, 'dir');
  const aliasManager = new PetPackManager(symlinkAncestor);
  expect(aliasManager.resolvePackAssetPath('momo', 'app/pet.js')).toBe(
    path.join(symlinkAncestor, 'pet-packs/momo/app/pet.js'),
  );

  // 包内文件符号链接逃逸指向包外敏感文件，必须拒绝
  const secretFile = path.join(dir, 'secret.js');
  fs.writeFileSync(secretFile, 'SECRET=1');
  fs.symlinkSync(secretFile, path.join(dir, 'pet-packs/momo/app/leak.js'));
  expect(manager.resolvePackAssetPath('momo', 'app/leak.js')).toBeNull();

  // 包内目录符号链接逃逸指向包外目录，即使目标文件本身是普通文件也必须拒绝
  const externalDir = path.join(dir, 'external-assets');
  fs.mkdirSync(externalDir, { recursive: true });
  fs.writeFileSync(path.join(externalDir, 'stolen.js'), 'STOLEN=1');
  fs.symlinkSync(externalDir, path.join(dir, 'pet-packs/momo/escape'), 'dir');
  expect(manager.resolvePackAssetPath('momo', 'escape/stolen.js')).toBeNull();

  // 目录导入应自动忽略 .DS_Store、Thumbs.db 与 __MACOSX
  const source = path.join(dir, 'source-with-junk');
  fs.mkdirSync(path.join(source, 'images'), { recursive: true });
  fs.mkdirSync(path.join(source, '__MACOSX'), { recursive: true });
  fs.writeFileSync(path.join(source, '.DS_Store'), 'junk');
  fs.writeFileSync(path.join(source, 'Thumbs.db'), 'junk');
  fs.writeFileSync(path.join(source, '__MACOSX', '._pet.json'), 'junk');
  for (const f of files) fs.writeFileSync(path.join(source, f.name), f.content);
  expect(manager.importFromFile(source).id).toBe('momo');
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
