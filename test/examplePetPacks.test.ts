import { expect, test } from 'bun:test';
import { readPack } from '../example-extensions/desktop-pet/packs.js';
import { buildTestZip } from './helpers/miniappZip';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const manifest = { manifestVersion: 1, id: 'momo', name: '桃桃', states: { idle: 'img/a.png' } };
function archive(meta = {}, image = png, declaredSize = image.length) {
  return new File([buildTestZip([
    { name: 'cat/pet.json', content: JSON.stringify({ ...manifest, ...meta }) },
    { name: 'cat/img/a.png', content: image, deflate: true, declaredSize },
  ])], 'cat.zip');
}

test('legacy wrapped ZIP keeps validated raster mood states', async () => {
  const pet = await readPack([archive({ states: { idle: './img/a.png', happy: 'img/a.png' } })]);
  expect(pet.name).toBe('桃桃');
  expect(pet.states.happy.type).toBe('image/png');
  expect(Buffer.from(await pet.states.idle.arrayBuffer())).toEqual(png);
});

test('single image or extracted directory works without MIME hints', async () => {
  const file = new File([png], 'a.png');
  const pet = await readPack([file]);
  expect(pet.states.idle.type).toBe('image/png');
  const json = new File([JSON.stringify(manifest)], 'pet.json');
  Object.defineProperty(file, 'webkitRelativePath', { value: 'cat/img/a.png' });
  Object.defineProperty(json, 'webkitRelativePath', { value: 'cat/pet.json' });
  expect((await readPack([json, file])).id).toBe('momo');
});

test('ZIP and directory imports tolerate system metadata and preserve feed dialogue', async () => {
  const dialogues = { feed: { snack: ['谢谢饼干'] } };
  const entries = [
    { name: 'cat/pet.json', content: JSON.stringify({ ...manifest, dialogues }) },
    { name: 'cat/img/a.png', content: png },
    { name: 'cat/.DS_Store', content: 'metadata' },
    { name: 'cat/img/Thumbs.db', content: 'cache' },
  ];
  const zip = new File([buildTestZip(entries)], 'cat.zip');
  const folder = entries.map(({ name, content }) => new File([content], name));
  for (const files of [[zip], folder]) expect((await readPack(files)).dialogues).toEqual(dialogues);
  const extra = new File([buildTestZip([...entries, { name: 'cat/other.db', content: '' }])], 'extra.zip');
  await expect(readPack([extra])).rejects.toThrow('仅支持');
});

function sources(entries: Parameters<typeof buildTestZip>[0]) {
  const folder = entries.map(({ name, content }) => {
    const file = new File([content], name.split('/').at(-1)!);
    Object.defineProperty(file, 'webkitRelativePath', { value: `selected/${name}` });
    return file;
  });
  return [[new File([buildTestZip(entries)], 'cat.zip')], folder];
}

test('优先读取根清单，资源中的同名文件不影响直接或单层包装导入', async () => {
  for (const prefix of ['', 'cat/']) {
    for (const files of sources([
      { name: `${prefix}img/pet.json`, content: '{}' },
      { name: `${prefix}pet.json`, content: JSON.stringify(manifest) },
      { name: `${prefix}img/a.png`, content: png },
    ])) expect((await readPack(files)).id).toBe('momo');
  }
});

test('ZIP 和文件夹都拒绝多个并列宠物包', async () => {
  for (const files of sources(['cat', 'dog'].map(dir => ({
    name: `${dir}/pet.json`, content: JSON.stringify(manifest),
  })))) await expect(readPack(files)).rejects.toThrow('请选择一个宠物包');
});

test('ZIP 和文件夹统一忽略说明文件，并拒绝图片包中的脚本和额外 JSON', async () => {
  const entries = [
    { name: 'pet.json', content: JSON.stringify(manifest) },
    { name: 'img/a.png', content: png },
  ];
  for (const files of sources([...entries, { name: 'README.md', content: '桃桃' }, { name: 'LICENSE', content: '' }])) {
    expect((await readPack(files)).id).toBe('momo');
  }
  for (const name of ['main.js', 'info.json', 'other.db']) {
    for (const files of sources([...entries, { name, content: '' }])) {
      await expect(readPack(files)).rejects.toThrow('仅支持');
    }
  }
});

test('reject missing sandbox entry, reserved IDs, traversal, external and mislabeled assets', async () => {
  for (const zip of [
    archive({ type: 'sandbox', entry: 'index.html' }),
    archive({ id: 'orbit-default' }),
    archive({ states: { idle: '../img/a.png' } }),
    archive({ states: { idle: 'https://example.org/a.png' } }),
    archive({}, Buffer.from('<svg/>')),
  ]) await expect(readPack([zip])).rejects.toThrow();
});

test('deflate stream with understated size is bounded by actual output', async () => {
  await expect(readPack([archive({}, Buffer.alloc(3 * 1024 * 1024 + 1), 2)])).rejects.toThrow('解压后过大');
});

test('脚本包的 ZIP 和文件夹仅保留状态图片与台词，不保留脚本入口或代码', async () => {
  const scripts = [
    { name: 'cat/README.md', content: '使用说明' },
    { name: 'cat/index.html', content: '<script src="pet.js"></script>' },
    { name: 'cat/pet.js', content: 'window.petScriptExecuted = true', deflate: true },
    { name: 'cat/pet.svg', content: '<svg/>' },
  ];
  const dialogues = { greeting: ['你好'] };
  const entries = [...scripts, { name: 'cat/img/a.png', content: png },
    { name: 'cat/pet.json', content: JSON.stringify({ ...manifest, type: 'sandbox', entry: 'index.html', dialogues }) }];
  const zip = new File([buildTestZip(entries)], 'sandbox.zip');
  for (const source of [[zip], entries.map(({ name, content }) => new File([content], name))]) {
    const pack = await readPack(source);
    expect(Object.keys(pack).sort()).toEqual(['dialogues', 'id', 'imageOnly', 'name', 'states']);
    expect(pack.imageOnly).toBe(true);
    expect(pack.dialogues).toEqual(dialogues);
    expect(Buffer.from(await pack.states.idle.arrayBuffer())).toEqual(png);
  }
  const invalid = [...scripts, { name: 'cat/pet.json', content: JSON.stringify({
    ...manifest, type: 'sandbox', states: { idle: 'pet.svg' },
  }) }];
  await expect(readPack([new File([buildTestZip(invalid)], 'bad.zip')])).rejects.toThrow('本地图片');
});
