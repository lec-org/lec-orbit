import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { domain, sha256Hex } from '../../src/modules/capsules/capsule-protocol.mjs';
import { releaseCapsule, signCapsulePolicy, verifyCapsulePolicy } from './release.mjs';

const bytes = readFileSync(new URL('./policy-vector.json', import.meta.url));
const vector = JSON.parse(bytes);
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const publicKeys = new Map([[vector.keyId, publicKey]]);
const origin = 'https://orbit.example.com';
const storage = {
  endpoint: 'https://storage.example.com', bucket: 'test', region: 'us-east-1', keyPrefix: '',
  accessKeyId: 'write', secretAccessKey: 'secret',
};

// 固定构建样本与协议向量一一对应，不依赖构建工具或其他仓库。
const archives = [
  'UEsDBAoAAAAIAAAAISgQXoM8IAAAACIAAAAKAAAAaW5kZXguaHRtbLNR1NUtz8xLyS/XTc7PS8tM19W1s8lNzMyzc7TRB9MAUEsBAh4DCgAAAAgAAAAhKBBegzwgAAAAIgAAAAoAAAAAAAAAAAAAAKQBAAAAAGluZGV4Lmh0bWxQSwUGAAAAAAEAAQA4AAAASAAAAAAA',
  'UEsDBAoAAAAIAAAAISjzWQyyIAAAACIAAAAKAAAAaW5kZXguaHRtbLNR1NUtz8xLyS/XTc7PS8tM19W1s8lNzMyzc7LRB9MAUEsBAh4DCgAAAAgAAAAhKPNZDLIgAAAAIgAAAAoAAAAAAAAAAAAAAKQBAAAAAGluZGV4Lmh0bWxQSwUGAAAAAAEAAQA4AAAASAAAAAAA',
];
function build(index, channel = 'lec-doc') {
  const zip = Buffer.from(archives[index], 'base64');
  const html = Buffer.from('<!--window-config--><main>' + 'AB'[index] + '</main>');
  const filesJson = Buffer.from(JSON.stringify({ schemaVersion: 1, channel,
    files: [{ path: 'index.html', size: html.length, sha256: sha256Hex(html) }] }));
  return { zip, filesJson, summary: {
    channel, artifactId: sha256Hex(zip), filesSha256: sha256Hex(filesJson), zipBytes: zip.length,
    fileCount: 1, uncompressedBytes: html.length, gitSha: 'ab'[index].repeat(40),
  } };
}

function fixture() {
  const objects = new Map();
  const rows = new Map();
  const writes = [];
  const posts = [];
  const state = { objects, rows, writes, posts };
  async function send(request) {
    const { pathname, origin: host } = new URL(request.url);
    assert.equal(request.redirect, 'error');
    const auth = request.headers.get('authorization');
    if (host === storage.endpoint) {
      assert.match(auth, /^AWS4-HMAC-SHA256 Credential=write\//);
      assert.match(pathname, /^\/test\/capsules\/staging\/[a-z-]+\/artifacts\/[a-f0-9]{64}\.(zip|files\.json)$/);
      if (request.method === 'PUT') {
        assert.equal(request.headers.has('if-match'), false);
        assert.equal(objects.has(pathname), false);
        writes.push(pathname);
        objects.set(pathname, Buffer.from(await request.arrayBuffer()));
        return new Response();
      }
      return objects.has(pathname) ? new Response(objects.get(pathname)) : new Response(null, { status: 404 });
    }
    assert.equal(host, origin);
    if (!pathname.includes('/admin/')) {
      assert.equal(auth, null);
      const key = pathname.replace('/api/capsules/v1/', '/test/capsules/staging/');
      return new Response(state.tamper ? '被篡改' : objects.get(key));
    }
    assert.equal(auth, 'Bearer test');
    const channel = pathname.match(/^\/api\/capsules\/v1\/admin\/channels\/([a-z-]+)\/releases$/)[1];
    const history = rows.get(channel) ?? [];
    if (request.method === 'GET') return Response.json(history);
    const dto = await request.json();
    posts.push(dto);
    if (dto.expectedSeq !== history.length) return new Response(null, { status: 409 });
    const scope = { environment: 'staging', channel };
    const { policy, payloadSha256 } = verifyCapsulePolicy(JSON.parse(dto.signedPolicy), publicKeys, scope);
    const row = { ...scope, ...dto, policySeq: policy.policySeq, artifactId: policy.target.artifactId, payloadSha256 };
    rows.set(channel, [row, ...history]);
    return Response.json(row);
  }
  state.run = (expectedSeq, artifact, options = {}) => releaseCapsule({
    environment: 'staging', channel: 'lec-doc', keyId: vector.keyId, publicKeys, privateKey,
    origin, expectedSeq, action: artifact ? 'publish' : 'rollback', build: artifact,
    issuedAt: '2026-12-13T00:00:0' + expectedSeq + '.000Z',
    minOrbitVersion: '1.0.0', maxOrbitVersion: '2.0.0', bridgeProtocol: 1, apiContract: 1,
    deployment: { rolloutComplete: true, name: 'lec-doc', operator: '伪造身份',
      imageDigest: 'sha256:' + '1'.repeat(64), gitSha: artifact?.summary.gitSha ?? 'b'.repeat(40), apiContracts: [1] },
    ...options,
  }, { storage, token: 'test', send });
  return state;
}

test('固定向量逐字节验签，拒绝篡改、错误密钥、越界和跨渠道策略', () => {
  assert.equal(sha256Hex(bytes), 'da59e2fced59d660a350aa8d823ca73e4e657d8bd8144c33f83110f22ac77324');
  const keys = new Map([[vector.keyId, createPublicKey(vector.publicKeyPem)]]);
  for (const { policy, envelope, signedSha256 } of vector.samples) {
    const verified = verifyCapsulePolicy(envelope, keys, vector);
    assert.deepEqual(verified.policy, policy);
    assert.equal(verified.payloadSha256, signedSha256);
    assert.equal(envelope.payload, Buffer.concat([domain, Buffer.from(JSON.stringify(policy))]).toString('base64url'));
    assert.throws(() => verifyCapsulePolicy(envelope, publicKeys, vector), /签名/);
    assert.throws(() => verifyCapsulePolicy(envelope, keys, { ...vector, channel: 'virtual' }), /渠道/);
  }
  assert.throws(() => verifyCapsulePolicy(vector.tampered, keys, vector), /签名/);
  const { policy } = vector.samples[0];
  for (const change of [{ policySeq: 2 ** 53 }, { target: { ...policy.target, minOrbitVersion: '2.0.1' } },
    { target: { ...policy.target, zipBytes: 32 * 1024 * 1024 + 1 } }]) {
    assert.throws(() => signCapsulePolicy({ ...policy, ...change }, vector.keyId, privateKey));
  }
});

test('首次发布、第二次发布和强制回滚复现向量，保留修订号及原始目标', async () => {
  const f = fixture();
  const a = await f.run(0, build(0));
  const b = await f.run(1, build(1));
  await assert.rejects(f.run(2, build(0)), /显式回滚/);
  const rollback = await f.run(2, null, { artifactId: a.policy.target.artifactId, mode: 'force',
    revokedArtifactIds: [b.policy.target.artifactId], minAllowedRevision: 1, remoteAllowed: false });
  for (const [i, release] of [a, b, rollback].entries()) {
    assert.deepEqual(release.policy, vector.samples[i].policy);
    assert.equal(release.payloadSha256, vector.samples[i].signedSha256);
  }
  assert.equal(f.writes.length, 4);
  assert.ok(f.posts.every(dto => !('operator' in dto.deployment)));
});

test('并发提交仅一次成功，409 后不重签、不覆盖存储策略', async () => {
  const f = fixture();
  const results = await Promise.allSettled([f.run(0, build(0)), f.run(0, build(1))]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.match(results.find(r => r.status === 'rejected').reason.message, /409/);
  assert.equal(f.posts.length, 2);
});

test('同摘要复用、虚拟渠道隔离，拒绝异字节对象和跨渠道回滚', async () => {
  const f = fixture();
  const a = build(0);
  await f.run(0, a);
  assert.equal((await f.run(1, a)).policy.target.revision, 1);
  assert.equal(f.writes.length, 2);
  await assert.rejects(f.run(0, null, { channel: 'virtual', artifactId: a.summary.artifactId }), /本渠道/);
  await assert.rejects(f.run(0, a, { channel: 'virtual' }), /渠道/);
  await f.run(0, build(0, 'virtual'), { channel: 'virtual' });
  assert.equal(f.writes.length, 4);
  f.objects.set(f.writes[0], Buffer.from('异常'));
  await assert.rejects(f.run(2, a), /冲突/);
  assert.equal(f.writes.length, 4);
});

test('构建、公开回读和历史签名遭篡改时均不提交', async () => {
  const f = fixture();
  await assert.rejects(f.run(0, { ...build(0), zip: build(1).zip }), /摘要/);
  await assert.rejects(f.run(0, build(0), { deployment: { rolloutComplete: false } }), /部署/);
  f.tamper = true;
  await assert.rejects(f.run(0, build(0)), /公开路径/);
  assert.equal(f.posts.length, 0);
  f.tamper = false;
  await f.run(0, build(0));
  f.rows.get('lec-doc')[0].signedPolicy = JSON.stringify(vector.tampered);
  await assert.rejects(f.run(1, build(1)), /签名/);
  assert.equal(f.posts.length, 1);
});
