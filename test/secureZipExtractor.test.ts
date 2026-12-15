import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { extractSecureZipFile, inspectSecureZip, sha256Hex } from '../electron/archive/secureZipExtractor';
import { extractZipBundleSafely, extractZipFileSafelyAsync, inspectZipBundle } from '../electron/miniapp/zipExtractor';
import { buildTestZip, VALID_MANIFEST } from './helpers/miniappZip';

const dirs: string[] = [];
function fixture(zip: Buffer) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-archive-'));
  dirs.push(root);
  const file = path.join(root, 'archive.zip');
  fs.writeFileSync(file, zip);
  return { file, dest: path.join(root, 'dist') };
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const archive = (...names: string[]) => buildTestZip(names.map((name) => ({ name, content: 'abc' })));
const directory = (zip: Buffer) => zip.readUInt32LE(zip.length - 6);

describe('通用安全解压', () => {
  test('拒绝穿越、绝对路径、控制字符、设备名和跨平台路径别名', () => {
    for (const name of [
      '../x', 'a/../x', '/x', 'a//x', './x', 'a/./x', 'a\\x', 'a\0b', 'a\u001fb', 'a\u0080b',
      'C:/x', 'c:x', 'x:stream', 'a./x', 'a /x', 'a.', 'a ', 'CON', 'con.txt', 'PrN', 'aux.bin',
      'NUL/x', 'com1.js', 'COM9 .txt', 'lpt1', 'LPT9.txt', 'Com¹', 'conin$', 'conout$.txt',
      'a?b', 'a*b', 'a<b', 'a|b', 'a"b', 'a>b', 'a/'.repeat(20) + 'x',
    ]) expect(() => inspectSecureZip(archive(name))).toThrow();
    expect(inspectSecureZip(archive('a/'.repeat(19) + 'x')).entries).toHaveLength(1);
  });

  test('拒绝同名、文件目录冲突、目录前缀别名、大小写折叠和 NFC 冲突', () => {
    for (const names of [
      ['x', 'x'], ['x', 'x/y'], ['x/y', 'x'], ['A/x', 'a/y'], ['a.js', 'A.JS'],
      ['é.js', 'e\u0301.js'], ['ß', 'ss'], ['é/x', 'e\u0301/y'],
    ]) expect(() => inspectSecureZip(archive(...names))).toThrow(/冲突/);
    expect(() => inspectSecureZip(archive('e\u0301'))).toThrow(/NFC/);
  });

  test('拒绝加密、特殊文件、符号链接、不支持的压缩方法和无效编码', () => {
    for (const mode of [0o120000, 0o010000, 0o020000, 0o060000, 0o140000, 0o040000]) {
      const zip = archive('x');
      zip.writeUInt16LE(mode, directory(zip) + 40);
      expect(() => inspectSecureZip(zip)).toThrow(/特殊文件|符号链接/);
    }
    for (const [offset, value] of [[8, 1], [8, 64], [10, 12], [38, 0x400], [38, 8]]) {
      const zip = archive('x');
      zip.writeUInt16LE(value, directory(zip) + offset);
      expect(() => inspectSecureZip(zip)).toThrow(/加密|特殊文件|算法/);
    }
    const zip = archive('x');
    zip[directory(zip) + 46] = 0xff;
    expect(() => inspectSecureZip(zip)).toThrow(/UTF-8/);
  });

  test('同步和流式入口都核对本地头、文件名、边界及中央目录长度', async () => {
    for (const offset of [0, 4, 6, 8, 10, 14, 18, 22, 26, 28, 30, -10, -6]) {
      const zip = archive('x');
      zip[offset < 0 ? zip.length + offset : offset] ^= 1;
      expect(() => inspectSecureZip(zip)).toThrow();
      const { file, dest } = fixture(zip);
      await expect(extractSecureZipFile(file, dest)).rejects.toThrow();
      expect(fs.existsSync(dest)).toBe(false);
    }
  });

  test('流式打包可以延后声明大小，但描述符必须与中央目录一致', () => {
    const zip = archive('x');
    const start = directory(zip);
    zip.writeUInt16LE(8, 6);
    zip.writeUInt16LE(8, start + 8);
    zip.fill(0, 18, 26);
    zip.writeUInt32LE(start + 16, zip.length - 6);
    const result = Buffer.concat([zip.subarray(0, start), Buffer.from([0x50, 0x4b, 7, 8]),
      zip.subarray(start + 16, start + 28), zip.subarray(start)]);
    expect(inspectSecureZip(result).entries).toHaveLength(1);
    result[start + 12] ^= 1;
    expect(() => inspectSecureZip(result)).toThrow(/描述符/);
  });

  test('同时约束压缩大小、声明大小、条目数和深度', () => {
    const zip = archive('a/b', 'c');
    for (const options of [
      { maxCompressedBytes: zip.length - 1 }, { maxUncompressedBytes: 5 }, { maxFileCount: 1 },
      { maxDepth: 1 }, { maxFileBytes: 2 }, { expectedCompressedBytes: zip.length + 1 },
    ]) expect(() => inspectSecureZip(zip, options)).toThrow();
    expect(inspectSecureZip(zip, {
      maxCompressedBytes: zip.length, maxUncompressedBytes: 6, maxFileCount: 2, maxDepth: 2, maxFileBytes: 3,
    }).entries).toHaveLength(2);
  });

  test('两份头同时低报大小时仍拦截真实单文件和累计输出并清理目录', async () => {
    for (const deflate of [true, false]) {
      const zip = buildTestZip([
        { name: 'a', content: 'abc' }, { name: 'b', content: Buffer.alloc(65536), deflate, declaredSize: 1 },
      ]);
      const second = directory(zip) + 47;
      zip.writeUInt32LE(1, zip.readUInt32LE(second + 42) + 22);
      const { file, dest } = fixture(zip);
      for (const options of [{ maxFileBytes: 1024 }, { maxUncompressedBytes: 65538 }]) {
        await expect(extractSecureZipFile(file, dest, options)).rejects.toThrow(/实际解压体积超出/);
        expect(fs.existsSync(dest)).toBe(false);
      }
      await expect(extractSecureZipFile(file, dest)).rejects.toThrow(/实际解压体积超出/);
    }
  });

  test('逐文件复核大小、摘要和完整集合，失败不留下目录', async () => {
    const zip = archive('a', 'b');
    const { file, dest } = fixture(zip);
    const a = { path: 'a', size: 3, sha256: sha256Hex(Buffer.from('abc')) };
    const b = { ...a, path: 'b' };
    for (const expectedFiles of [[a], [a, a], [a, { ...b, size: 4 }], [a, { ...b, path: 'c' }], [a, { ...b, sha256: '0'.repeat(64) }]]) {
      await expect(extractSecureZipFile(file, dest, { expectedFiles })).rejects.toThrow(/清单/);
      expect(fs.existsSync(dest)).toBe(false);
    }
    await expect(extractSecureZipFile(file, dest, { expectedSha256: '0'.repeat(64) })).rejects.toThrow(/SHA256/);
    await extractSecureZipFile(file, dest, { expectedFiles: [a, b], expectedSha256: sha256Hex(zip) });
    expect(fs.readFileSync(path.join(dest, 'a'), 'utf8')).toBe('abc');
    await expect(extractSecureZipFile(file, dest)).rejects.toThrow();
    expect(fs.readdirSync(dest).sort()).toEqual(['a', 'b']);
    fs.rmSync(dest, { recursive: true });
    fs.mkdirSync(dest);
    await expect(extractSecureZipFile(file, dest)).rejects.toThrow();
    expect(fs.readdirSync(dest)).toEqual([]);
  });

  test('同步接口保留公开条目字段，替换目录失败时恢复旧安装并清理暂存', () => {
    const zip = buildTestZip([
      { name: 'orbit.manifest.json', content: VALID_MANIFEST },
      { name: 'index.html', content: '新版本' },
    ]);
    expect(Object.keys(inspectZipBundle(zip).entries[0])).toEqual([
      'rawName', 'normalizedName', 'compressionMethod', 'compressedSize', 'uncompressedSize',
      'localHeaderOffset', 'isDirectory', 'isSymlink',
    ]);
    const { dest } = fixture(zip);
    fs.mkdirSync(dest);
    fs.writeFileSync(path.join(dest, 'index.html'), '旧版本');
    const rename = fs.renameSync.bind(fs);
    const swap = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (path.basename(String(from)).startsWith('.stage-')) throw new Error('模拟同步替换失败');
      rename(from, to);
    });
    try {
      expect(() => extractZipBundleSafely(zip, dest)).toThrow(/模拟同步替换失败/);
    } finally {
      swap.mockRestore();
    }
    expect(fs.readFileSync(path.join(dest, 'index.html'), 'utf8')).toBe('旧版本');
    expect(fs.readdirSync(path.dirname(dest)).sort()).toEqual(['archive.zip', 'dist']);
  });

  test('旧包忽略访达元数据并剥离前缀，提交钩子失败恢复原安装', async () => {
    const zip = buildTestZip([
      { name: '__MACOSX/x', content: 'x' }, { name: '.DS_Store', content: '' },
      { name: './app/orbit.manifest.json', content: VALID_MANIFEST },
      { name: 'app\\index.html', content: '新版本' },
    ]);
    const limits = { maxFileCount: 2, maxUncompressedBytes: Buffer.byteLength(VALID_MANIFEST + '新版本') };
    expect(inspectZipBundle(zip, limits).info).toMatchObject({ fileCount: 2, stripPrefix: 'app/' });
    const { file, dest } = fixture(zip);
    fs.mkdirSync(dest);
    fs.writeFileSync(path.join(dest, 'index.html'), '旧版本');
    await expect(extractZipFileSafelyAsync(file, dest, {
      ...limits,
      onBeforeCommit() {
        fs.unlinkSync(file);
        throw new Error('模拟提交失败');
      },
    })).rejects.toThrow(/模拟提交失败/);
    expect(fs.readFileSync(path.join(dest, 'index.html'), 'utf8')).toBe('旧版本');
    expect(fs.readdirSync(path.dirname(dest))).toEqual(['dist']);
  });

  test('恢复备份失败仍抛出原始提交错误', async () => {
    const { file, dest } = fixture(buildTestZip([
      { name: 'orbit.manifest.json', content: VALID_MANIFEST }, { name: 'index.html', content: '新版' },
    ]));
    fs.mkdirSync(dest);
    const original = new Error('提交失败');
    const rename = spyOn(fs.promises, 'rename');
    try {
      await expect(extractZipFileSafelyAsync(file, dest, {
        onBeforeCommit() {
          rename.mockRejectedValueOnce(new Error('备份被占用'));
          throw original;
        },
      })).rejects.toBe(original);
      expect(rename).toHaveBeenCalledTimes(3);
    } finally {
      rename.mockRestore();
    }
  });
});
