import 'reflect-metadata';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { expect, it, mock, spyOn } from 'bun:test';
import { UnauthorizedException } from '@nestjs/common';
import { NodeAdapter } from '@nestjs/platform-node';
import { Test } from '@nestjs/testing';
import { DataSource, type EntityManager } from 'typeorm';
import { loadAppConfig } from '../src/config/env.config.js';
import { AddCapsuleRegistryTables1766000000000 } from '../src/database/migrations/1766000000000-AddCapsuleRegistryTables.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { PlatformPermission as P, type AuthUser } from '../src/modules/auth/auth.types.js';
import { CapsuleAdminController } from '../src/modules/capsules/capsule-admin.controller.js';
import { CapsulePublicController } from '../src/modules/capsules/capsule-public.controller.js';
import { CapsuleRegistryService } from '../src/modules/capsules/capsule-registry.service.js';
import { CapsuleStorageService } from '../src/modules/capsules/capsule-storage.service.js';
import { capsuleKeys, sha256Hex, verifyCapsulePolicy } from '../src/modules/capsules/capsule-crypto.js';
import { domain, maxManifest, type policySchema } from '../src/modules/capsules/capsule-protocol.mjs';
import { CapsuleChannelEntity as Channel } from '../src/modules/capsules/entities/capsule-channel.entity.js';
import { CapsuleReleaseEntity as Release } from '../src/modules/capsules/entities/capsule-release.entity.js';
import type { z } from 'zod';

const vector = JSON.parse(readFileSync(new URL('../scripts/capsule/policy-vector.json', import.meta.url), 'utf8'));
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const keyId = 'test-release';
const cfg = loadAppConfig({
  CAPSULE_ENVIRONMENT: 'staging',
  CAPSULE_PUBLIC_KEYS_JSON: JSON.stringify({ [keyId]: publicKey.export({ type: 'spki', format: 'pem' }) }),
});
const user: AuthUser = {
  userId: '授权成员', username: 'member', displayName: '成员', avatar: '', roles: [],
  isStudio: true, isCaptain: false, organizations: ['lec-studio'], permissions: Object.values(P),
};
type Policy = z.infer<typeof policySchema>;

function sample(name: string, revision: number, channel = 'lec-doc') {
  const zip = Buffer.from('制品' + name);
  const files = [{ path: 'index.html', size: zip.length, sha256: sha256Hex(zip) }];
  const manifest = Buffer.from(JSON.stringify({ schemaVersion: 1, channel, files }));
  const target: Policy['target'] = {
    revision, artifactId: sha256Hex(zip), filesSha256: sha256Hex(manifest), zipBytes: zip.length,
    gitSha: 'a'.repeat(40), fileCount: 1, uncompressedBytes: zip.length, minOrbitVersion: '0.2.10',
    bridgeProtocol: 1, apiContract: 1,
  };
  return { channel, zip, manifest, target };
}
const a = sample('甲', 1);
const b = sample('乙', 2);
const virtual = sample('甲', 1, 'virtual');
const deployment = { deploymentName: 'lec-doc', imageDigest: 'sha256:' + 'd'.repeat(64),
  rolloutComplete: true, gitSha: 'a'.repeat(40), apiContracts: [1] };

function candidate(artifact = a, seq = 1, overrides: Partial<Policy> = {}) {
  const policy: Policy = {
    schemaVersion: 1, environment: 'staging', channel: artifact.channel, policySeq: seq,
    issuedAt: '2026-12-13T00:00:00.000Z', action: 'publish', mode: 'background', target: artifact.target,
    revokedArtifactIds: [], remoteAllowed: true, ...overrides,
  };
  const signed = Buffer.concat([domain, Buffer.from(JSON.stringify(policy, null, 2))]);
  const envelope = { keyId, algorithm: 'Ed25519', payload: signed.toString('base64url'),
    signature: sign(null, signed, privateKey).toString('base64url') };
  return { action: policy.action, expectedSeq: seq - 1, signedPolicy: JSON.stringify(envelope, null, 2) + '\n',
    deployment, operator: '伪造身份' };
}

function artifacts() {
  return {
    readArtifact: mock(async (channel: string, id: string, type: string) => {
      const artifact = [a, b, virtual].find(item => item.channel === channel && item.target.artifactId === id)!;
      return Readable.from([type === 'zip' ? artifact.zip : artifact.manifest]);
    }),
  };
}

/** 仅在实际请求渠道写锁时排队，事务返回后才向外部读取者公开记录。 */
function fixture() {
  const channels = ['lec-doc', 'virtual', 'disabled'].map(channel => ({
    channel, enabled: channel !== 'disabled', allowedKeyIds: [keyId],
    supportedBridgeProtocols: [1], supportedApiContracts: [1],
  }));
  const rows: Release[] = [];
  const registrations = {
    find: async () => channels,
    findOneBy: async ({ channel }: { channel: string }) => channels.find(row => row.channel === channel),
    existsBy: async ({ channel }: { channel: string }) => channels.some(row => row.channel === channel),
  };
  type Query = { where: Partial<Release>; order: { policySeq: string }; skip?: number; take?: number };
  const releases = {
    async find({ where, order, skip = 0, take = 100 }: Query) {
      const matches = rows.filter(row => Object.entries(where).every(([k, v]) => row[k as keyof Release] === v));
      if (order.policySeq === 'DESC') matches.reverse();
      return matches.slice(skip, skip + take);
    },
    async findOne(query: Query) { return (await releases.find(query))[0]; },
  };
  const locks = new Map<string, Promise<void>>();
  const state = { duplicate: false };
  const database = {
    async transaction(run: (manager: EntityManager) => Promise<void>) {
      let release: (() => void) | undefined;
      const pending: Release[] = [];
      const manager = {
        async findOne(entity: unknown, query: Query & { lock?: { mode: string } }) {
          if (entity === Release) return releases.findOne(query);
          expect(entity).toBe(Channel);
          expect(query.lock?.mode).toBe('pessimistic_write');
          const channel = query.where.channel!;
          const previous = locks.get(channel);
          locks.set(channel, new Promise<void>(resolve => { release = resolve; }));
          await previous;
          return registrations.findOneBy({ channel });
        },
        async insert(entity: unknown, row: Release) {
          expect(entity).toBe(Release);
          if (state.duplicate) throw { code: '23505' };
          pending.push(row);
        },
      };
      try {
        await run(manager as unknown as EntityManager);
        rows.push(...pending);
      } finally {
        release?.();
      }
    },
  };
  const storage = artifacts();
  const hub = { broadcast: mock(async (_event: unknown) => {}) };
  const replica = () => new CapsuleRegistryService(cfg, registrations as never, releases as never,
    database as never, storage as never, hub as never);
  return { service: replica(), replica, rows, channels, hub, storage, state };
}

it('固定向量覆盖原字节摘要及篡改，预发和生产默认互不信任且不内置测试密钥', () => {
  const keys = capsuleKeys(loadAppConfig({ CAPSULE_ENVIRONMENT: 'staging',
    CAPSULE_PUBLIC_KEYS_JSON: JSON.stringify({ [vector.keyId]: vector.publicKeyPem }) }));
  for (const { envelope, policy, signedSha256 } of vector.samples) {
    expect(verifyCapsulePolicy(envelope, keys, vector)).toMatchObject({ policy, payloadSha256: signedSha256 });
  }
  expect(() => verifyCapsulePolicy(vector.tampered, keys, vector)).toThrow('签名');
  for (const env of ['production', 'staging']) {
    expect([...capsuleKeys(loadAppConfig({ CAPSULE_ENVIRONMENT: env })).keys()]).toEqual([env + '-v1', env + '-v2']);
  }
});

it('受控测试账号即使权限和签名有效也不能发布或回滚胶囊', async () => {
  const { service, rows, hub, storage } = fixture();
  const controlled = { ...user, isTestAccount: true };
  await expect(service.submitRelease('lec-doc', candidate(), controlled)).rejects.toMatchObject({ status: 403 });
  expect(storage.readArtifact).not.toHaveBeenCalled();
  expect(rows).toHaveLength(0);
  expect(hub.broadcast).not.toHaveBeenCalled();

  await service.submitRelease('lec-doc', candidate(), user);
  await service.submitRelease('lec-doc', candidate(b, 2), user);
  const rollback = candidate(a, 3, { action: 'rollback' });
  await expect(service.submitRelease('lec-doc', rollback, controlled)).rejects.toMatchObject({ status: 403 });
  expect(rows).toHaveLength(2);
  expect(hub.broadcast).toHaveBeenCalledTimes(2);
});

it('两个副本并发首发和更新仅一胜，提交后广播，回滚复用原目标且推送失败不撤销提交', async () => {
  const { service, replica, rows, hub } = fixture();
  const other = replica();
  const visible: number[] = [];
  hub.broadcast.mockImplementation(async () => { visible.push(rows.length); });
  for (const dto of [candidate(), candidate(b, 2)]) {
    const results = await Promise.allSettled([service, other].map(s => s.submitRelease('lec-doc', dto, user)));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(r => r.status === 'rejected')?.reason.getStatus()).toBe(409);
  }
  expect(visible).toEqual([1, 2]);
  expect(hub.broadcast).toHaveBeenLastCalledWith({ type: 'capsule.updated', payload: { channel: 'lec-doc', policySeq: 2 } });
  expect(rows[0].operator).toBe(user.userId);
  for (const dto of [
    candidate(a, 3), candidate(a, 3, { action: 'rollback', target: { ...a.target, revision: 3 } }),
    candidate(a, 3, { action: 'rollback', target: { ...a.target, minOrbitVersion: '1.0.0' } }),
  ]) await expect(service.submitRelease('lec-doc', dto, user)).rejects.toMatchObject({ status: 400 });
  expect(hub.broadcast).toHaveBeenCalledTimes(2);
  hub.broadcast.mockRejectedValueOnce(new Error('模拟推送失败'));
  const rollback = candidate(a, 3, { action: 'rollback', mode: 'force', revokedArtifactIds: [b.target.artifactId] });
  await expect(other.submitRelease('lec-doc', rollback, user)).resolves.toMatchObject({ policySeq: 3, revision: 1 });
  expect((await service.readLatestPolicy('lec-doc')).bytes.toString()).toBe(rollback.signedPolicy);
  expect(await service.listReleases('lec-doc', 1, 1)).toEqual([rows[1]]);
  expect(rows.map(r => r.revision)).toEqual([1, 2, 1]);
});

it('独立复查动作、签名、部署、渠道兼容性和回读内容，失败无写入和广播', async () => {
  const { service, channels, rows, hub, storage, state } = fixture();
  const publish = candidate();
  const rollback = candidate(a, 1, { action: 'rollback' });
  const maintainer = { ...user, permissions: [P.CapsulePublish] };
  await expect(service.submitRelease('lec-doc', rollback, maintainer)).rejects.toMatchObject({ status: 403 });
  const reject = (dto: unknown) => expect(service.submitRelease('lec-doc', dto, user)).rejects.toMatchObject({ status: 400 });
  for (const dto of [
    { ...rollback, action: 'publish' }, { ...publish, signedPolicy: publish.signedPolicy + ' '.repeat(65536) },
    { ...publish, signedPolicy: publish.signedPolicy.replace(keyId, '未知') },
    candidate(a, 1, { environment: 'production' }), candidate(a, 1, { channel: 'virtual' }),
    candidate(a, 1, { revokedArtifactIds: [a.target.artifactId] }), candidate(a, 1, { minAllowedRevision: 2 }),
    { ...candidate(a, 2), expectedSeq: 0 }, { ...publish, deployment: { ...deployment, rolloutComplete: false } },
    { ...publish, deployment: { ...deployment, apiContracts: [2] } },
    { ...publish, deployment: { ...deployment, gitSha: undefined } },
    { ...publish, deployment: { ...deployment, gitSha: 'b'.repeat(40) } },
  ]) await reject(dto);
  expect(storage.readArtifact).toHaveBeenCalledTimes(2);
  await reject(rollback);
  for (const key of ['allowedKeyIds', 'supportedApiContracts', 'supportedBridgeProtocols'] as const) {
    const old = { ...channels[0] };
    channels[0][key] = [];
    await reject(publish);
    Object.assign(channels[0], old);
  }
  storage.readArtifact.mockResolvedValueOnce(Readable.from([virtual.manifest]));
  await reject(candidate(a, 1, { target: { ...a.target, filesSha256: virtual.target.filesSha256 } }));
  storage.readArtifact.mockResolvedValueOnce(Readable.from([a.manifest])).mockResolvedValueOnce(Readable.from([b.zip]));
  await reject(publish);
  state.duplicate = true;
  await expect(service.submitRelease('lec-doc', publish, user)).rejects.toMatchObject({ status: 409 });
  expect(rows).toHaveLength(0);
  expect(hub.broadcast).not.toHaveBeenCalled();
});

it('Nest 六条路由验证原字节、缓存、身份、按动作授权和同摘要渠道隔离', async () => {
  const { service } = fixture();
  const auth = { verifyToken: async (token: string) => {
    if (!token) throw new UnauthorizedException('未登录');
    return { ...user, isCaptain: token === 'captain', permissions: [token] };
  } };
  const module = await Test.createTestingModule({
    controllers: [CapsulePublicController, CapsuleAdminController],
    providers: [{ provide: AuthService, useValue: auth }, { provide: CapsuleRegistryService, useValue: service }],
  }).compile();
  const adapter = new NodeAdapter();
  const app = module.createNestApplication(adapter, { logger: false });
  try {
    await app.init();
    const root = '/api/capsules/v1/';
    const admin = 'admin/channels';
    const releases = admin + '/lec-doc/releases';
    const get = (path: string, token = '') => adapter.inject({ url: root + path, headers: { authorization: 'Bearer ' + token } });
    const post = (dto: object, token: string) => adapter.inject({ url: root + releases, method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, payload: JSON.stringify(dto) });
    expect((await get(admin)).statusCode).toBe(401);
    expect((await get(releases)).statusCode).toBe(401);
    expect((await post(candidate(), '')).statusCode).toBe(401);
    expect((await get(releases, P.CapsulePublish)).statusCode).toBe(403);
    expect((await get(releases + '?limit=0', P.CapsuleRead)).statusCode).toBe(400);
    expect((await get(admin, 'captain')).statusCode).toBe(403);
    expect((await get(admin, P.CapsuleRead)).json()).toHaveLength(3);
    expect((await get('lec-doc/policy.json')).statusCode).toBe(404);
    const publish = candidate();
    expect((await post(publish, P.CapsuleRead)).statusCode).toBe(403);
    expect((await post(publish, P.CapsulePublish)).statusCode).toBe(201);
    expect((await post(candidate(a, 2, { action: 'rollback' }), P.CapsulePublish)).statusCode).toBe(403);
    expect((await get(releases, P.CapsuleRead)).json()[0].operator).toBe(user.userId);
    const response = await get('lec-doc/policy.json');
    expect(response.body).toBe(publish.signedPolicy);
    const etag = '"' + sha256Hex(Buffer.from(publish.signedPolicy)) + '"';
    expect(response.headers.etag).toBe(etag);
    expect(response.headers['cache-control']).toBe('no-cache, must-revalidate');
    const cached = await adapter.inject({ url: root + 'lec-doc/policy.json', headers: { 'if-none-match': etag } });
    expect(cached.statusCode).toBe(304);
    expect(cached.body).toBe('');
    expect((await post(candidate(a, 2, { action: 'rollback' }), P.CapsuleRollback)).statusCode).toBe(201);
    expect((await adapter.inject({ url: root + 'lec-doc/policy.json', headers: { 'if-none-match': etag } })).statusCode).toBe(200);
    for (const path of ['BAD/policy.json', 'admin/policy.json', 'disabled/policy.json', 'unknown/policy.json',
      'lec-doc/artifacts/123.zip', 'lec-doc/artifacts/' + 'A'.repeat(64) + '.files.json']) {
      expect((await get(path)).statusCode).toBe(404);
    }
    await expect(service.submitRelease('virtual', candidate(virtual, 1, { action: 'rollback' }), user))
      .rejects.toMatchObject({ status: 400 });
    await service.submitRelease('virtual', candidate(virtual), user);
    expect((await get('virtual/policy.json')).headers.etag).not.toBe(etag);
    for (const item of [a, virtual]) {
      for (const [suffix, expected] of [['zip', item.zip], ['files.json', item.manifest]] as const) {
        const object = await get(item.channel + '/artifacts/' + item.target.artifactId + '.' + suffix);
        expect(object.statusCode).toBe(200);
        expect(object.headers['cache-control']).toBe('public, max-age=31536000, immutable');
        expect(object.rawPayload.equals(expected)).toBe(true);
      }
    }
  } finally {
    await app.close();
  }
});

it('独立只读存储固定路径、拒绝重定向、限制实际字节并隐藏底层故障', async () => {
  const fetch = spyOn(globalThis, 'fetch');
  try {
    const shared = loadAppConfig({ LEC_S3_ENDPOINT: 'https://shared.example.com', LEC_S3_ACCESS_KEY: 'shared',
      LEC_S3_SECRET_KEY: 'shared', CAPSULE_ENVIRONMENT: 'production' });
    const read = (service: CapsuleStorageService) => service.readArtifact('lec-doc', a.target.artifactId, 'files.json');
    await expect(read(new CapsuleStorageService(shared))).rejects.toMatchObject({ status: 503 });
    expect(fetch).not.toHaveBeenCalled();
    const service = new CapsuleStorageService({ ...cfg, capsuleStorage: {
      endpoint: 'https://storage.example.com', bucket: 'bucket', region: 'us-east-1',
      accessKeyId: 'read', secretAccessKey: 'secret', keyPrefix: 'isolated',
    } });
    fetch.mockResolvedValueOnce(new Response(a.manifest));
    expect(await buffer(await read(service))).toEqual(a.manifest);
    const request = fetch.mock.calls[0][0] as Request;
    expect(request.method).toBe('GET');
    expect(request.redirect).toBe('error');
    expect(request.url).toBe('https://storage.example.com/bucket/isolated/capsules/staging/lec-doc/artifacts/' +
      a.target.artifactId + '.files.json');
    expect(request.headers.get('authorization')).toContain('Credential=read/');
    fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(read(service)).rejects.toMatchObject({ status: 404 });
    fetch.mockRejectedValueOnce(new Error('敏感错误详情'));
    await expect(read(service)).rejects.toMatchObject({ status: 503, message: '胶囊制品存储暂时不可用' });
    fetch.mockResolvedValueOnce(new Response('超限', { headers: { 'content-length': String(maxManifest + 1) } }));
    await expect(read(service)).rejects.toMatchObject({ status: 503 });
    fetch.mockResolvedValueOnce(new Response(new Uint8Array(maxManifest + 1)));
    await expect(buffer(await read(service))).rejects.toMatchObject({ status: 503 });
  } finally {
    fetch.mockRestore();
  }
});

const dsn = process.env.ORBIT_TEST_POSTGRES_DSN?.trim();
it.skipIf(!dsn)('隔离 PostgreSQL 重复迁移保留配置，两个连接池并发首发和更新只追加一行', async () => {
  const schema = 'capsules_' + randomUUID().replaceAll('-', '');
  const database = () => new DataSource({
    type: 'postgres', url: dsn, schema, entities: [Channel, Release], extra: { options: '-c search_path=' + schema },
  });
  const first = await database().initialize();
  const second = database();
  const runner = first.createQueryRunner();
  try {
    await runner.query('CREATE SCHEMA "' + schema + '"');
    const migration = new AddCapsuleRegistryTables1766000000000();
    await migration.up(runner);
    const channels = first.getRepository(Channel);
    const where = { channel: 'lec-doc' };
    expect(await channels.findOneBy(where)).toMatchObject({
      enabled: true, allowedKeyIds: ['production-v1', 'production-v2', 'staging-v1', 'staging-v2'],
      supportedApiContracts: [1], supportedBridgeProtocols: [1],
    });
    await channels.update(where, { enabled: false, allowedKeyIds: [keyId] });
    await migration.up(runner);
    expect(await channels.findOneBy(where)).toMatchObject({ enabled: false, allowedKeyIds: [keyId] });
    await channels.update(where, { enabled: true });
    await second.initialize();
    const hub = { broadcast: mock(async () => {}) };
    const services = [first, second].map(db => new CapsuleRegistryService(cfg, db.getRepository(Channel),
      db.getRepository(Release), db, artifacts() as never, hub as never));
    for (const dto of [candidate(), candidate(b, 2)]) {
      const results = await Promise.allSettled(services.map(s => s.submitRelease('lec-doc', dto, user)));
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.find(result => result.status === 'rejected')?.reason.getStatus()).toBe(409);
      expect(await services[0].readLatestPolicy('lec-doc')).toEqual(await services[1].readLatestPolicy('lec-doc'));
    }
    await services[0].submitRelease('lec-doc', candidate(a, 3, { action: 'rollback' }), user);
    const rows = await services[1].listReleases('lec-doc');
    expect(rows.map(row => [row.policySeq, row.revision])).toEqual([[3, 1], [2, 2], [1, 1]]);
    expect(hub.broadcast).toHaveBeenCalledTimes(3);
  } finally {
    if (second.isInitialized) await second.destroy();
    await runner.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE');
    await runner.release();
    await first.destroy();
  }
});
