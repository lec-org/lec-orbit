import { afterEach, describe, expect, test } from 'bun:test';
import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vector from '../server/scripts/capsule/policy-vector.json';
import { sha256Hex } from '../electron/archive/secureZipExtractor';
import {
  extractCapsuleZip, verifyCapsulePolicy, verifyDistEntry, verifyFilesManifest, verifySignedSeed,
} from '../electron/capsules/capsuleVerifier';
import type { CapsuleFileManifest } from '../electron/capsules/capsuleTypes';
import { buildTestZip } from './helpers/miniappZip';

const scope = { environment: 'staging', channel: 'lec-doc' } as const;
const next = generateKeyPairSync('ed25519');
const keys = new Map([[vector.keyId, createPublicKey(vector.publicKeyPem)], ['next', next.publicKey]]);
const { policy, envelope } = vector.samples[0];
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
function signed(value: unknown, prefix = 'Orbit Capsule/v1\0') {
  const bytes = Buffer.concat([Buffer.from(prefix), Buffer.isBuffer(value) ? value : encode(value)]);
  return {
    keyId: 'next', algorithm: 'Ed25519', payload: bytes.toString('base64url'),
    signature: sign(null, bytes, next.privateKey).toString('base64url'),
  };
}

describe('策略信任链', () => {
  test('跨仓样本原始字节和载荷摘要逐一对齐，拒绝篡改', () => {
    const fixture = fs.readFileSync(new URL('../server/scripts/capsule/policy-vector.json', import.meta.url));
    expect(sha256Hex(fixture)).toBe('da59e2fced59d660a350aa8d823ca73e4e657d8bd8144c33f83110f22ac77324');
    for (const sample of vector.samples) {
      expect(verifyCapsulePolicy(encode(sample.envelope), keys, scope)).toEqual({
        policy: sample.policy, envelope: sample.envelope, payloadSha256: sample.signedSha256,
      });
    }
    expect(() => verifyCapsulePolicy(vector.tampered, keys, scope)).toThrow(/签名/);
  });

  test('双钥轮换、退役旧钥、错误公钥类型及未知密钥', () => {
    const rotated = signed(policy);
    const active = new Map([['next', next.publicKey]]);
    expect(verifyCapsulePolicy(rotated, keys, scope).payloadSha256).toBe(vector.samples[0].signedSha256);
    expect(verifyCapsulePolicy(rotated, active, scope).policy).toEqual(policy);
    expect(() => verifyCapsulePolicy(envelope, active, scope)).toThrow(/密钥/);
    expect(() => verifyCapsulePolicy({ ...envelope, keyId: 'next' }, keys, scope)).toThrow(/签名/);
    for (const key of [next.privateKey, generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey]) {
      expect(() => verifyCapsulePolicy(rotated, new Map([['next', key]]), scope)).toThrow(/密钥/);
    }
  });

  test('验签保留原始空白，拒绝错误协议域、环境、渠道和非规范编码', () => {
    const pretty = Buffer.from(JSON.stringify(policy, null, 2));
    const fresh = signed(pretty);
    expect(verifyCapsulePolicy(fresh, keys, scope).policy).toEqual(policy);
    expect(verifyCapsulePolicy(fresh, keys, scope).payloadSha256).not.toBe(vector.samples[0].signedSha256);
    expect(() => verifyCapsulePolicy(signed(policy, 'Orbit Capsule/v2\0'), keys, scope)).toThrow(/协议域/);
    expect(() => verifyCapsulePolicy(envelope, keys, { ...scope, environment: 'production' })).toThrow(/环境/);
    for (const invalid of [
      { ...envelope, payload: envelope.payload + '=' }, { ...envelope, signature: envelope.signature + '=' },
      { ...envelope, signature: envelope.signature.slice(0, -1) + 'B' },
      { ...envelope, algorithm: 'Ed448' }, { ...envelope, extra: true }, { ...envelope, keyId: 123 },
      signed({ ...policy, channel: 'lec-oj' }), signed(Buffer.from([255])), Buffer.alloc(65537),
    ]) expect(() => verifyCapsulePolicy(invalid, keys, scope)).toThrow();
  });

  test('已签名仍须拒绝非法字段、超限、撤销、越界修订号及倒置版本区间', () => {
    const { target } = policy;
    for (const patch of [
      { revokedArtifactIds: [target.artifactId] }, { minAllowedRevision: 2 }, { policySeq: 0 },
      { policySeq: Number.MAX_SAFE_INTEGER + 1 }, { policySeq: 1.2 }, { issuedAt: '昨天' },
      { remoteAllowed: 'true' }, { mode: 'auto' }, { schemaVersion: 2 }, { action: 'other' },
      { revokedArtifactIds: ['x'] }, { extra: 1 },
    ]) expect(() => verifyCapsulePolicy(signed({ ...policy, ...patch }), keys, scope)).toThrow();
    for (const patch of [
      { revision: 2 }, { gitSha: 'abc' }, { zipBytes: 32 * 1024 * 1024 + 1 },
      { fileCount: 3001 }, { uncompressedBytes: 128 * 1024 * 1024 + 1 }, { filesSha256: 'A'.repeat(64) },
      { minOrbitVersion: '1.0.0-alpha.01' }, { maxOrbitVersion: '1.0.0-rc' }, { apiContract: 0 },
      { bridgeProtocol: '1' }, { artifactId: '短摘要' },
    ]) expect(() => verifyCapsulePolicy(signed({ ...policy, target: { ...target, ...patch } }), keys, scope)).toThrow();
  });
});

function manifestFor(data: Record<string, string>): CapsuleFileManifest {
  const files = Object.entries(data).map(([name, content]) => ({
    path: name, size: Buffer.byteLength(content), sha256: sha256Hex(Buffer.from(content)),
  }));
  files.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  return { schemaVersion: 1, channel: 'lec-doc', files };
}
const sample = manifestFor({ 'index.html': '<!--window-config--><main>A</main>' });

describe('文件清单与种子', () => {
  test('使用向量原始清单摘要复核签名种子，开发种子和篡改清单不能通过', () => {
    const seed = { schemaVersion: 1, kind: 'signed', policy: envelope, filesManifest: sample };
    expect(verifySignedSeed(seed, keys, scope).manifest).toEqual(sample);
    expect(() => verifySignedSeed({ ...seed, kind: 'development' }, keys, scope)).toThrow();
    expect(() => verifySignedSeed({ ...seed, filesManifest: manifestFor({ x: 'x' }) }, keys, scope)).toThrow(/SHA256/);
    expect(() => verifyFilesManifest(Buffer.from('无效'), policy.target, scope)).toThrow(/SHA256/);
    expect(() => verifyFilesManifest(Buffer.alloc(2 * 1024 * 1024 + 1), policy.target, scope)).toThrow(/2 MiB/);
    expect(() => verifyFilesManifest(encode(sample), { ...policy.target, fileCount: 2 }, scope)).toThrow(/文件数/);
    expect(() => verifyFilesManifest(encode(sample), { ...policy.target, uncompressedBytes: 35 }, scope)).toThrow(/总字节/);
  });

  test('按 UTF-8 字节排序，拒绝路径别名、非法字段和非规范序列化', () => {
    const sorted = manifestFor({ '\u{10000}': 'b', '\ue000': 'a' });
    const check = (bytes: Buffer, fileCount = 2, uncompressedBytes = 2) => verifyFilesManifest(bytes, {
      ...policy.target, filesSha256: sha256Hex(bytes), fileCount, uncompressedBytes,
    }, scope);
    expect(check(encode(sorted))).toEqual(sorted);
    for (const invalid of [
      { ...sorted, files: [...sorted.files].reverse() }, { ...sorted, channel: 'other' },
      { ...sorted, extra: 1 }, { ...sorted, files: [sorted.files[0], sorted.files[0]] },
      manifestFor({ A: 'x', a: 'y' }), manifestFor({ a: 'x', 'a/b': 'y' }),
      manifestFor({ 'x/y': 'x', 'X/z': 'y' }), manifestFor({ 'e\u0301': 'x', x: 'x' }),
      manifestFor({ 'index-template.html': 'x', x: 'x' }), manifestFor({ CON: 'x', x: 'x' }),
    ]) expect(() => check(encode(invalid))).toThrow();
    expect(() => check(Buffer.from(JSON.stringify(sorted) + '\n'))).toThrow(/编码/);
    expect(() => check(encode({ files: sorted.files, schemaVersion: 1, channel: 'lec-doc' }))).toThrow(/编码/);
    const tooBig = 32 * 1024 * 1024 + 1;
    expect(() => check(encode({ ...sorted, files: [{ ...sorted.files[0], size: tooBig }] }), 1, tooBig)).toThrow();
  });
});

const dirs: string[] = [];
function dist(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-verify-'));
  dirs.push(root);
  for (const [name, value] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), value);
  }
  return { root, manifest: manifestFor(files) };
}
afterEach(() => {
  for (const root of dirs.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const marker = '<!--window-config-->';
const html = marker + '<script type="module" src="/a.js?v=1"></script>' +
  '<link href="./b.css#x" rel="stylesheet"><LINK rel="modulepreload" href="sub/c.js">';
const files = { 'index.html': html, 'a.js': 'aaa', 'b.css': 'bbb', 'sub/c.js': 'ccc', 'lazy.wasm': '123' };

describe('挂载入口与按需读取', () => {
  test('完整解压绑定签名中的 ZIP 字节数、摘要和清单，拒绝同大小篡改', async () => {
    const { root, manifest } = dist(files);
    const zip = buildTestZip(Object.entries(files).map(([name, content]) => ({ name, content, deflate: true })));
    const zipPath = path.join(root, 'dist.zip');
    const stage = path.join(root, 'stage');
    const filesJson = encode(manifest);
    const target = {
      ...policy.target, artifactId: sha256Hex(zip), zipBytes: zip.length, filesSha256: sha256Hex(filesJson),
      fileCount: manifest.files.length, uncompressedBytes: manifest.files.reduce((sum, item) => sum + item.size, 0),
    };
    const verified = verifyCapsulePolicy(signed({ ...policy, target }), keys, scope);
    const extract = () => extractCapsuleZip(zipPath, stage, verified.policy.target, filesJson, scope);
    fs.writeFileSync(zipPath, zip.subarray(1));
    await expect(extract()).rejects.toThrow(/体积/);
    const tampered = Buffer.from(zip);
    tampered[50] ^= 1;
    fs.writeFileSync(zipPath, tampered);
    await expect(extract()).rejects.toThrow(/SHA256/);
    expect(fs.existsSync(stage)).toBe(false);
    fs.writeFileSync(zipPath, zip);
    const reader = await verifyDistEntry(stage, await extract());
    expect((await reader.read('lazy.wasm')).toString()).toBe('123');
    await expect(extract()).rejects.toThrow();
  });

  test('入口和直接依赖必须非空且即时复核签名清单中的摘要', async () => {
    for (const name of ['index.html', 'a.js', 'b.css', 'sub/c.js'] as const) {
      const { root, manifest } = dist(files);
      fs.writeFileSync(path.join(root, name), 'x'.repeat(files[name].length));
      await expect(verifyDistEntry(root, manifest)).rejects.toThrow(/SHA256/);
      fs.unlinkSync(path.join(root, name));
      await expect(verifyDistEntry(root, manifest)).rejects.toThrow();
      const empty = dist({ ...files, [name]: '' });
      await expect(verifyDistEntry(empty.root, empty.manifest)).rejects.toThrow();
    }
    const { root, manifest } = dist(files);
    fs.writeFileSync(path.join(root, 'index-template.html'), '');
    await expect(verifyDistEntry(root, manifest)).rejects.toThrow(/index-template/);
  });

  test('拒绝缺少占位符、配置注入、外部基地址、远端和非法本地入口', async () => {
    for (const entry of [
      '<main></main>', marker + 'window.CONFIG = {}', marker + 'window [ "CONFIG" ]=1',
      marker + '<base href="//host/">', marker + '<script src="https://host/x"></script>',
      marker + '<script src="&#x2f;&#x2f;host/x"></script>', marker + '<script src="data:text/javascript,x"></script>',
      marker + '<link href="//host/x" rel="alternate stylesheet">', marker + '<link rel="modulepreload">',
      marker + '<link rel="preload" as="script" href="//host/x">',
      marker + '<script src="%2e%2e/x"></script>', marker + '<script src="%xx"></script>',
    ]) {
      const { root, manifest } = dist({ 'index.html': entry });
      await expect(verifyDistEntry(root, manifest, { entryMarker: marker })).rejects.toThrow();
    }
  });

  test('普通入口可省略标记，定制标记与本地依赖仍须复核', async () => {
    const { root, manifest } = dist({ 'index.html': '<main>工具</main>' });
    await verifyDistEntry(root, manifest);
    await verifyDistEntry(root, manifest, { entryMarker: '<main>' });
    await expect(verifyDistEntry(root, manifest, { entryMarker: marker })).rejects.toThrow(/占位符/);
    const remote = dist({ 'index.html': '<script src="https://other.example/app.js"></script>' });
    await expect(verifyDistEntry(remote.root, remote.manifest)).rejects.toThrow(/远端/);
  });

  test('首次读取拦截同大小篡改、长度变化及清单外文件', async () => {
    const { root, manifest } = dist(files);
    const lazy = path.join(root, 'lazy.wasm');
    fs.writeFileSync(lazy, '321');
    const reader = await verifyDistEntry(root, manifest);
    await expect(reader.read('lazy.wasm')).rejects.toThrow(/SHA256/);
    fs.writeFileSync(lazy, '1234');
    await expect(reader.read('lazy.wasm')).rejects.toThrow(/大小/);
    fs.writeFileSync(path.join(root, 'x'), 'x');
    await expect(reader.read('x')).rejects.toThrow(/清单/);
    await expect(reader.read('../index.html')).rejects.toThrow(/清单/);
  });

  test('缓存返回同一份已验字节，按最近使用顺序淘汰，跨挂载和淘汰后重验', async () => {
    const { root, manifest } = dist(files);
    const reader = await verifyDistEntry(root, manifest, { cacheLimit: 6 });
    const first = await reader.read('lazy.wasm');
    expect(first.toString()).toBe('123');
    fs.writeFileSync(path.join(root, 'lazy.wasm'), '321');
    await reader.read('a.js');
    expect(await reader.read('lazy.wasm')).toBe(first);
    await reader.read('b.css');
    expect(await reader.read('lazy.wasm')).toBe(first);
    const other = await verifyDistEntry(root, manifest);
    await expect(other.read('lazy.wasm')).rejects.toThrow(/SHA256/);
    await reader.read('a.js');
    await reader.read('sub/c.js');
    await expect(reader.read('lazy.wasm')).rejects.toThrow(/SHA256/);
  });

  test('同内容符号链接不能冒充普通资源或目录', async () => {
    const { root, manifest } = dist(files);
    fs.renameSync(path.join(root, 'sub'), path.join(root, 'real'));
    fs.symlinkSync(path.join(root, 'real'), path.join(root, 'sub'), 'junction');
    await expect(verifyDistEntry(root, manifest)).rejects.toThrow(/符号链接/);
  });
});
