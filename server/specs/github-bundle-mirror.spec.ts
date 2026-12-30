import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { loadAppConfig } from '../src/config/env.config.js';
import { OrbitPermission, type AuthUser } from '../src/modules/auth/auth.types.js';
import type { MiniAppEntity } from '../src/modules/miniapps/entities/mini-app.entity.js';
import type { MiniAppVersionEntity } from '../src/modules/miniapps/entities/mini-app-version.entity.js';
import { MiniAppsService } from '../src/modules/miniapps/miniapps.service.js';
import type { NotificationsService } from '../src/modules/notifications/notifications.service.js';
import type { RosterService } from '../src/modules/roster/roster.service.js';
import { S3StorageService } from '../src/modules/storage/s3-storage.service.js';

function sha256(buf: Buffer | Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

function makeUser(userId: string, permissions: OrbitPermission[] = []): AuthUser {
  return {
    userId,
    username: userId,
    displayName: userId,
    avatar: '',
    organizations: ['lec-studio'],
    roles: [],
    permissions,
    isStudio: true,
    isCaptain: permissions.includes(OrbitPermission.MiniappReview),
  };
}

function makeManifest(id: string, version: string) {
  return {
    schemaVersion: 1,
    id,
    version,
    name: `Demo ${id}`,
    type: 'minigame',
    engine: 'web',
    entry: 'index.html',
    description: 'Large GitHub Releases game',
    tags: ['game'],
  };
}

function streamResponse(chunks: Uint8Array[], headers?: Record<string, string>, status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  return new Response(body, { status, headers });
}

interface MirrorHarness {
  service: MiniAppsService;
  apps: Map<string, MiniAppEntity>;
  versions: Map<string, MiniAppVersionEntity>;
  uploadedStreams: Array<{
    relKey: string;
    sizeBytes: number;
    sha256Hex: string;
    contentType: string;
    bytes: Buffer;
    filePath: string;
  }>;
  deletedKeys: string[];
  waitForMirrors: () => Promise<void>;
}

function createMirrorHarness(): MirrorHarness {
  const apps = new Map<string, MiniAppEntity>();
  const versions = new Map<string, MiniAppVersionEntity>();
  const uploadedStreams: MirrorHarness['uploadedStreams'] = [];
  const deletedKeys: string[] = [];

  const appRepo = {
    findOne: async (opts: { where?: { id?: string } }) => {
      const id = opts?.where?.id;
      return id ? (apps.get(id) ?? null) : null;
    },
    createQueryBuilder: () => {
      let updateTargetId: string | undefined;
      const qb = {
        where: (_sql: string, params?: Record<string, unknown>) => {
          if (typeof params?.appId === 'string') updateTargetId = params.appId;
          return qb;
        },
        andWhere: () => qb,
        leftJoin: () => qb,
        orderBy: () => qb,
        addOrderBy: () => qb,
        update: () => qb,
        set: () => qb,
        getMany: async () => [...apps.values()].filter((a) => a.status !== 'deleted'),
        execute: async () => {
          if (updateTargetId) {
            const app = apps.get(updateTargetId);
            if (app && app.status !== 'deleted') {
              app.playCount = String(Number(app.playCount ?? '0') + 1);
            }
          }
          return { affected: 1 };
        },
      };
      return qb;
    },
  };

  const versionRepo = {
    findOne: async (opts: { where?: Partial<MiniAppVersionEntity> }) => {
      const where = opts?.where ?? {};
      for (const v of versions.values()) {
        if (where.id && v.id !== where.id) continue;
        if (where.appId && v.appId !== where.appId) continue;
        if (where.status && v.status !== where.status) continue;
        return v;
      }
      return null;
    },
    findOneBy: async (where: Partial<MiniAppVersionEntity>) => {
      for (const v of versions.values()) {
        if (where.id && v.id !== where.id) continue;
        if (where.appId && v.appId !== where.appId) continue;
        if (where.status && v.status !== where.status) continue;
        return v;
      }
      return null;
    },
    find: async (opts: { where?: Partial<MiniAppVersionEntity> }) => {
      const where = opts?.where ?? {};
      const matched = [...versions.values()].filter((v) => {
        if (where.appId && v.appId !== where.appId) return false;
        if (where.sourceType && v.sourceType !== where.sourceType) return false;
        return true;
      });
      return matched.sort((a, b) => {
        const diff = b.createdAt.getTime() - a.createdAt.getTime();
        return diff !== 0 ? diff : b.id.localeCompare(a.id);
      });
    },
    update: async (criteria: { id?: string }, partial: Partial<MiniAppVersionEntity>) => {
      const id = criteria?.id;
      if (id && versions.has(id)) {
        Object.assign(versions.get(id)!, partial);
      }
      return { affected: 1 };
    },
    create: (data: Partial<MiniAppVersionEntity>) => ({ ...data }) as MiniAppVersionEntity,
    save: async (v: MiniAppVersionEntity) => {
      versions.set(v.id, v);
      return v;
    },
    createQueryBuilder: () => {
      let filterAppId: string | undefined;
      let filterStatus: string | undefined;
      let filterVersionId: string | undefined;
      let pendingOnly = false;
      const qb = {
        subQuery: () => {
          const sq = {
            select: () => sq,
            from: () => sq,
            where: () => sq,
            andWhere: () => sq,
            getQuery: () => '(SELECT 1)',
          };
          return sq;
        },
        update: () => qb,
        set: () => qb,
        where: (sql: string, params?: Record<string, unknown>) => {
          if (typeof params?.appId === 'string') filterAppId = params.appId;
          if (sql.includes("status = 'pending'") && !sql.includes('latest_rank = 1')) pendingOnly = true;
          return qb;
        },
        andWhere: (sql: string, params?: Record<string, unknown>) => {
          if (typeof params?.approved === 'string') filterStatus = params.approved;
          if (typeof params?.versionId === 'string') filterVersionId = params.versionId;
          if (sql.includes("status = 'pending'") && !sql.includes('latest_rank = 1')) pendingOnly = true;
          return qb;
        },
        orderBy: () => qb,
        addOrderBy: () => qb,
        take: () => qb,
        getMany: async () => {
          return [...versions.values()]
            .filter((v) => {
              if (filterAppId && v.appId !== filterAppId) return false;
              if (filterStatus && v.status !== filterStatus) return false;
              if (pendingOnly && !(v.channel === 'release' && v.status === 'pending')) return false;
              return true;
            })
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        },
        getOne: async () => (await qb.getMany())[0] ?? null,
        getExists: async () => {
          const list = await qb.getMany();
          return list.some((v) => (!filterVersionId || v.id === filterVersionId));
        },
        execute: async () => ({ affected: 0 }),
      };
      return qb;
    },
  };

  const manager = {
    findOne: async (entity: { name?: string }, opts: { where?: { id?: string; appId?: string } }) => {
      if (entity.name === 'MiniAppEntity') {
        const id = opts?.where?.id;
        return id ? (apps.get(id) ?? null) : null;
      }
      if (entity.name === 'MiniAppVersionEntity') {
        const id = opts?.where?.id;
        if (id) return versions.get(id) ?? null;
        const appId = opts?.where?.appId;
        const list = [...versions.values()]
          .filter((v) => !appId || v.appId === appId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return list[0] ?? null;
      }
      return null;
    },
    create: (_entity: unknown, data: Record<string, unknown>) => ({ ...data }),
    insert: async (entity: { name?: string }, record: unknown) => {
      if (entity.name === 'MiniAppEntity') {
        const app = record as MiniAppEntity;
        apps.set(app.id, app);
      }
    },
    save: async (entity: { name?: string }, record: unknown) => {
      if (entity.name === 'MiniAppEntity') {
        const app = record as MiniAppEntity;
        apps.set(app.id, app);
      } else if (entity.name === 'MiniAppVersionEntity') {
        const ver = record as MiniAppVersionEntity;
        versions.set(ver.id, ver);
      }
      return record;
    },
    getRepository: () => versionRepo,
  };

  const dataSource = {
    transaction: async <T>(fn: (m: typeof manager) => Promise<T>): Promise<T> => fn(manager),
  };

  const s3: Pick<
    S3StorageService,
    'isConfigured' | 'publicUrlFor' | 'putPublicFileStream' | 'deletePublicObject'
  > = {
    isConfigured: () => true,
    publicUrlFor: (relKey: string) => `https://oss.campus.test/${relKey.replace(/^\/+/, '')}`,
    putPublicFileStream: async (relKey, filePath, sizeBytes, sha256Hex, contentType) => {
      const bytes = await fs.promises.readFile(filePath);
      uploadedStreams.push({ relKey, sizeBytes, sha256Hex, contentType, bytes, filePath });
      return `https://oss.campus.test/${relKey.replace(/^\/+/, '')}`;
    },
    deletePublicObject: async (relKey: string) => {
      deletedKeys.push(relKey);
    },
  };

  const roster: Pick<RosterService, 'listActiveUserIdsWithPermission' | 'isUserTestAccount'> = {
    listActiveUserIdsWithPermission: async () => ['captain-1'],
    isUserTestAccount: async (uid: string) => uid.startsWith('tester-'),
  };

  const notifications: Pick<NotificationsService, 'createAndPush'> = {
    createAndPush: async () => ({
      id: randomUUID(),
      sourceApp: 'orbit',
      eventType: 'hub.version.pending',
      title: '',
      body: '',
      payload: {},
      isRead: false,
      createdAt: new Date().toISOString(),
    }),
  };

  const service = new MiniAppsService(
    dataSource as never,
    appRepo as never,
    versionRepo as never,
    {} as never,
    s3 as S3StorageService,
    roster as RosterService,
    notifications as NotificationsService,
  );

  const waitForMirrors = async () => {
    const internal = service as unknown as {
      mirrorTasks: Map<string, Promise<void>>;
      queuedMirrors: string[];
    };
    for (let i = 0; i < 20; i += 1) {
      const tasks = [...internal.mirrorTasks.values()];
      if (tasks.length === 0 && internal.queuedMirrors.length === 0) break;
      await Promise.allSettled(tasks);
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  return { service, apps, versions, uploadedStreams, deletedKeys, waitForMirrors };
}

describe('GitHub Releases RustFS 懒回源缓存镜像', () => {
  const restoreFns: Array<() => void> = [];

  afterEach(() => {
    while (restoreFns.length > 0) {
      restoreFns.pop()?.();
    }
  });

  it('S3StorageService: publicUrlFor、流式 SigV4 PUT 与 deletePublicObject(404 容错)', async () => {
    const cfg = loadAppConfig({
      LEC_S3_ENDPOINT: 'http://rustfs.campus.local:9000',
      LEC_S3_BUCKET: 'lec-public',
      LEC_S3_REGION: 'us-east-1',
      LEC_S3_ACCESS_KEY: 'test-ak',
      LEC_S3_SECRET_KEY: 'test-sk',
      LEC_S3_PUBLIC_URL: 'https://oss.campus.test/orbit/',
      LEC_S3_KEY_PREFIX: 'orbit',
    });
    const storage = new S3StorageService(cfg);

    expect(storage.publicUrlFor('/miniapps/gh-cache/demo/0123456789abcdef.zip')).toBe(
      'https://oss.campus.test/orbit/miniapps/gh-cache/demo/0123456789abcdef.zip',
    );

    const payload = Buffer.from('PK\x03\x04stream-test-payload-0123456789');
    const payloadSha = sha256(payload);
    const tmpFile = path.join(os.tmpdir(), `s3-stream-spec-${randomUUID()}.zip`);
    await fs.promises.writeFile(tmpFile, payload);

    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    const receivedChunks: Buffer[] = [];
    const reqSpy = spyOn(http, 'request').mockImplementation(((
      url: string | URL,
      options: http.RequestOptions,
      callback?: (res: http.IncomingMessage) => void,
    ) => {
      capturedUrl = String(url);
      capturedHeaders = (options.headers ?? {}) as Record<string, string>;
      const reqStream = new PassThrough() as unknown as http.ClientRequest;
      (reqStream as unknown as { setTimeout: () => http.ClientRequest }).setTimeout = () => reqStream;
      reqStream.on('data', (chunk: Buffer) => receivedChunks.push(chunk));
      reqStream.on('finish', () => {
        const resStream = new PassThrough();
        const res = resStream as unknown as http.IncomingMessage;
        res.statusCode = 200;
        res.complete = true;
        callback?.(res);
        resStream.end();
      });
      return reqStream;
    }) as never);
    restoreFns.push(() => reqSpy.mockRestore());

    try {
      const publicUrl = await storage.putPublicFileStream(
        'miniapps/gh-cache/demo/abcd1234ef567890.zip',
        tmpFile,
        payload.length,
        payloadSha,
        'application/zip',
      );
      expect(publicUrl).toBe('https://oss.campus.test/orbit/miniapps/gh-cache/demo/abcd1234ef567890.zip');
      expect(capturedUrl).toBe(
        'http://rustfs.campus.local:9000/lec-public/orbit/miniapps/gh-cache/demo/abcd1234ef567890.zip',
      );
      expect(capturedHeaders['Content-Length']).toBe(String(payload.length));
      expect(capturedHeaders['x-amz-content-sha256']).toBe(payloadSha);
      expect(capturedHeaders.Authorization).toContain('AWS4-HMAC-SHA256');
      expect(Buffer.concat(receivedChunks)).toEqual(payload);
    } finally {
      await fs.promises.rm(tmpFile, { force: true });
    }

    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('', { status: 404 }),
    );
    restoreFns.push(() => fetchSpy.mockRestore());
    await expect(storage.deletePublicObject('miniapps/gh-cache/demo/old.zip')).resolves.toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[1]?.method).toBe('DELETE');
  });

  it('导入 GitHub 大包后后台流式校验 SHA256、写入 gh-cache、补全 bundleSize，并在 DTO 返回 mirrorBundleUrl', async () => {
    const harness = createMirrorHarness();
    const author = makeUser('author-1', [OrbitPermission.MiniappReview]);
    const zipBytes = Buffer.from('PK\x03\x04fake-large-github-bundle-content');
    const expectedSha = sha256(zipBytes);
    const originUrl = 'https://github.com/lec-org/demo-game/releases/download/v1.0.0/demo.zip';
    const cdnUrl = 'https://objects.githubusercontent.com/github-production-release-asset/demo.zip';

    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request) => {
      if (String(url) === originUrl) {
        return new Response(null, { status: 302, headers: { location: cdnUrl } });
      }
      expect(String(url)).toBe(cdnUrl);
      return streamResponse([zipBytes.subarray(0, 12), zipBytes.subarray(12)], {
        'content-length': String(zipBytes.length),
      });
    }) as typeof fetch);
    restoreFns.push(() => fetchSpy.mockRestore());

    const created = await harness.service.importFromGitHub(author, {
      bundleUrl: originUrl,
      bundleSha256: expectedSha,
      bundleSize: 0,
      channel: 'release',
      directPublish: true,
      manifest: makeManifest('demo-game', '1.0.0'),
    });
    expect(created.activeVersion?.bundleUrl).toBe(originUrl);

    await harness.waitForMirrors();

    const expectedKey = `miniapps/gh-cache/demo-game/${expectedSha.slice(0, 16)}.zip`;
    expect(harness.uploadedStreams).toHaveLength(1);
    expect(harness.uploadedStreams[0]).toMatchObject({
      relKey: expectedKey,
      sizeBytes: zipBytes.length,
      sha256Hex: expectedSha,
      contentType: 'application/zip',
    });
    expect(harness.uploadedStreams[0]?.bytes).toEqual(zipBytes);
    // 临时文件在 finally 中已被清理
    expect(fs.existsSync(harness.uploadedStreams[0]!.filePath)).toBe(false);

    const detail = await harness.service.getDetail(author, 'demo-game');
    expect(detail.activeVersion?.bundleUrl).toBe(originUrl);
    expect(detail.activeVersion?.mirrorBundleUrl).toBe(`https://oss.campus.test/${expectedKey}`);
    expect(detail.activeVersion?.bundleSize).toBe(zipBytes.length);

    harness.service.onModuleDestroy();
  });

  it('上游 SHA256 不匹配、体积超 500 MB 或非法重定向目标时不写入 RustFS、不更新 bundleKey，并清理临时文件', async () => {
    const harness = createMirrorHarness();
    const author = makeUser('author-2', [OrbitPermission.MiniappReview]);
    const validSha = sha256(Buffer.from('expected-bytes'));

    // 1) SHA256 不匹配
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes('bad-sha')) {
        return streamResponse([Buffer.from('tampered-bytes')]);
      }
      if (target.includes('too-large')) {
        return streamResponse([Buffer.from('tiny')], {
          'content-length': String(501 * 1024 * 1024),
        });
      }
      if (target.includes('bad-redirect')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://127.0.0.1:9000/internal-secret' },
        });
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch);
    restoreFns.push(() => fetchSpy.mockRestore());

    const tmpBefore = new Set(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('orbit-gh-mirror-')));

    await harness.service.importFromGitHub(author, {
      bundleUrl: 'https://github.com/lec-org/bad-sha/releases/download/v1.0.0/app.zip',
      bundleSha256: validSha,
      channel: 'release',
      manifest: makeManifest('bad-sha-app', '1.0.0'),
    });
    await harness.service.importFromGitHub(author, {
      bundleUrl: 'https://github.com/lec-org/too-large/releases/download/v1.0.0/app.zip',
      bundleSha256: validSha,
      channel: 'release',
      manifest: makeManifest('too-large-app', '1.0.0'),
    });
    await harness.service.importFromGitHub(author, {
      bundleUrl: 'https://github.com/lec-org/bad-redirect/releases/download/v1.0.0/app.zip',
      bundleSha256: validSha,
      channel: 'release',
      manifest: makeManifest('bad-redirect-app', '1.0.0'),
    });

    await harness.waitForMirrors();

    expect(harness.uploadedStreams).toHaveLength(0);
    for (const ver of harness.versions.values()) {
      expect(ver.bundleKey).toBe('');
    }
    const tmpAfter = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('orbit-gh-mirror-'));
    expect(tmpAfter.filter((f) => !tmpBefore.has(f))).toEqual([]);

    // 处于失败冷却期内，重复 list 不会立即重拉
    const callsAfterFirstRun = fetchSpy.mock.calls.length;
    await harness.service.list(author, {});
    await harness.waitForMirrors();
    expect(fetchSpy.mock.calls.length).toBe(callsAfterFirstRun);

    harness.service.onModuleDestroy();
  });

  it('非法重定向命中永久错误类，超过瞬态 5 分钟冷却后重复 list 仍不重新回源', async () => {
    const harness = createMirrorHarness();
    const author = makeUser('author-permanent', [OrbitPermission.MiniappReview]);
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async () => {
      return new Response(null, {
        status: 302,
        headers: { location: 'http://127.0.0.1:9000/internal-secret' },
      });
    }) as unknown as typeof fetch);
    restoreFns.push(() => fetchSpy.mockRestore());

    await harness.service.importFromGitHub(author, {
      bundleUrl: 'https://github.com/lec-org/redirect-loop/releases/download/v1.0.0/app.zip',
      bundleSha256: sha256(Buffer.from('redirect-loop')),
      channel: 'release',
      manifest: makeManifest('redirect-loop', '1.0.0'),
    });
    await harness.waitForMirrors();
    expect(fetchSpy.mock.calls.length).toBe(1);

    // 推进 6 分钟：超过瞬态失败冷却（5 分钟），但仍在永久失败冷却（60 分钟）内。
    const realNow = Date.now;
    Date.now = () => realNow() + 6 * 60 * 1000;
    try {
      await harness.service.list(author, {});
      await harness.waitForMirrors();
    } finally {
      Date.now = realNow;
    }
    expect(fetchSpy.mock.calls.length).toBe(1);
    harness.service.onModuleDestroy();
  });

  it('发布新版本并镜像后自动清理旧 gh-cache，保留 activeVersion 与最新版本，且不删共享 key', async () => {
    const harness = createMirrorHarness();
    const captain = makeUser('captain-1', [OrbitPermission.MiniappReview]);
    const v1Bytes = Buffer.from('bundle-v1-content');
    const v2Bytes = Buffer.from('bundle-v2-content');
    const v3Bytes = Buffer.from('bundle-v3-content');
    const v1Sha = sha256(v1Bytes);
    const v2Sha = sha256(v2Bytes);
    const v3Sha = sha256(v3Bytes);

    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes('v1.zip')) return streamResponse([v1Bytes]);
      if (s.includes('v2.zip')) return streamResponse([v2Bytes]);
      if (s.includes('v3.zip')) return streamResponse([v3Bytes]);
      return new Response(null, { status: 404 });
    }) as typeof fetch);
    restoreFns.push(() => fetchSpy.mockRestore());

    // v1 直接上架并镜像
    const dto1 = await harness.service.importFromGitHub(captain, {
      bundleUrl: 'https://github.com/lec-org/game/releases/download/v1/v1.zip',
      bundleSha256: v1Sha,
      channel: 'release',
      directPublish: true,
      manifest: makeManifest('clean-game', '1.0.0'),
    });
    await harness.waitForMirrors();
    const v1Id = dto1.activeVersion!.id;
    const v1Key = `miniapps/gh-cache/clean-game/${v1Sha.slice(0, 16)}.zip`;
    expect(harness.versions.get(v1Id)?.bundleKey).toBe(v1Key);

    // v2 送审并镜像：此时 v1 是 active、v2 是 latest/pending，两者都应保留
    const dto2 = await harness.service.importFromGitHub(captain, {
      targetAppId: 'clean-game',
      bundleUrl: 'https://github.com/lec-org/game/releases/download/v2/v2.zip',
      bundleSha256: v2Sha,
      channel: 'release',
      manifest: makeManifest('clean-game', '2.0.0'),
    });
    await harness.waitForMirrors();
    const v2Id = dto2.pendingVersion!.id;
    const v2Key = `miniapps/gh-cache/clean-game/${v2Sha.slice(0, 16)}.zip`;
    expect(harness.versions.get(v1Id)?.bundleKey).toBe(v1Key);
    expect(harness.versions.get(v2Id)?.bundleKey).toBe(v2Key);
    expect(harness.deletedKeys).toEqual([]);

    // 批准 v2 上架后：v2 成为 active，v1 不再是 active 也不再是 latest，应被清理
    await harness.service.reviewVersion(captain, 'clean-game', v2Id, 'approve', 'ok');
    await new Promise((r) => setTimeout(r, 15));
    expect(harness.versions.get(v1Id)?.bundleKey).toBe('');
    expect(harness.deletedKeys).toEqual([v1Key]);
    expect(harness.versions.get(v2Id)?.bundleKey).toBe(v2Key);

    // 再提交 v3（pending）：应同时保留 active(v2) 与 latest/pending(v3)
    const dto3 = await harness.service.importFromGitHub(captain, {
      targetAppId: 'clean-game',
      bundleUrl: 'https://github.com/lec-org/game/releases/download/v3/v3.zip',
      bundleSha256: v3Sha,
      channel: 'release',
      manifest: makeManifest('clean-game', '3.0.0'),
    });
    await harness.waitForMirrors();
    const v3Id = dto3.pendingVersion!.id;
    const v3Key = `miniapps/gh-cache/clean-game/${v3Sha.slice(0, 16)}.zip`;
    expect(harness.versions.get(v2Id)?.bundleKey).toBe(v2Key);
    expect(harness.versions.get(v3Id)?.bundleKey).toBe(v3Key);
    expect(harness.deletedKeys).toEqual([v1Key]);

    // 模拟历史旧版本与当前 active(v2) 共享同一 bundleKey（例如撤回重提或相同 SHA256）
    const sharedOldId = randomUUID();
    harness.versions.set(sharedOldId, {
      ...harness.versions.get(v2Id)!,
      id: sharedOldId,
      version: '1.9.9',
      status: 'withdrawn',
      bundleKey: v2Key,
      createdAt: new Date(Date.now() - 60_000),
    });
    // 触发一次 cleanup，旧版本 DB bundleKey 应置空，但共享的 v2Key 绝不能从 RustFS 删除
    await (harness.service as unknown as { cleanupStaleGitHubMirrors: (appId: string) => Promise<void> })
      .cleanupStaleGitHubMirrors('clean-game');
    expect(harness.versions.get(sharedOldId)?.bundleKey).toBe('');
    expect(harness.deletedKeys).toEqual([v1Key]);
    expect(harness.versions.get(v2Id)?.bundleKey).toBe(v2Key);

    harness.service.onModuleDestroy();
  });

  it('已上架老 GitHub 版本缺少缓存时，list/recordPlay 懒触发补齐缓存且并发去重只拉取一次', async () => {
    const harness = createMirrorHarness();
    const player = makeUser('player-1');
    const legacyBytes = Buffer.from('legacy-v1-bundle-bytes');
    const legacySha = sha256(legacyBytes);
    const verId = randomUUID();
    const now = new Date();

    harness.apps.set('legacy-gh', {
      id: 'legacy-gh',
      name: 'Legacy GH',
      type: 'minigame',
      engine: 'web',
      description: 'Legacy',
      iconUrl: '',
      tagsJson: [],
      ownerId: 'owner-1',
      ownerName: 'Owner',
      ownerAvatar: '',
      status: 'published',
      visibility: 'public',
      publishMode: 'review',
      activeVersionId: verId,
      featuredRank: 0,
      playCount: '0',
      createdAt: now,
      updatedAt: now,
    } as MiniAppEntity);

    harness.versions.set(verId, {
      id: verId,
      appId: 'legacy-gh',
      version: '1.0.0',
      channel: 'release',
      status: 'approved',
      requestedVisibility: null,
      sourceType: 'github',
      bundleUrl: 'https://github.com/lec-org/legacy/releases/download/v1/legacy.zip',
      bundleKey: '',
      bundleSha256: legacySha,
      bundleSize: '0',
      iconUrl: '',
      manifestJson: makeManifest('legacy-gh', '1.0.0'),
      changelog: '',
      uploaderId: 'owner-1',
      reviewerId: 'captain-1',
      reviewNote: null,
      createdAt: now,
      reviewedAt: now,
    } as MiniAppVersionEntity);

    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async () => {
      await new Promise((r) => setTimeout(r, 20));
      return streamResponse([legacyBytes]);
    }) as unknown as typeof fetch);
    restoreFns.push(() => fetchSpy.mockRestore());

    // 并发触发 list + recordPlay，inflightMirrors 去重后只应拉取一次
    await Promise.all([
      harness.service.list(player, {}),
      harness.service.list(player, {}),
      harness.service.recordPlay('legacy-gh', player),
    ]);
    await harness.waitForMirrors();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const expectedKey = `miniapps/gh-cache/legacy-gh/${legacySha.slice(0, 16)}.zip`;
    expect(harness.versions.get(verId)?.bundleKey).toBe(expectedKey);

    const afterList = await harness.service.list(player, {});
    expect(afterList[0]?.activeVersion?.mirrorBundleUrl).toBe(`https://oss.campus.test/${expectedKey}`);

    await harness.service.onModuleDestroy();
  });

  it('跳过 preview 体验版与受控测试账号版本，绝不向公开桶回源', async () => {
    const harness = createMirrorHarness();
    const author = makeUser('author-preview', [OrbitPermission.MiniappReview]);
    const tester: AuthUser = { ...makeUser('tester-1', [OrbitPermission.MiniappReview]), isTestAccount: true };
    const zipBytes = Buffer.from('preview-or-test-bundle');
    const zipSha = sha256(zipBytes);

    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async () => {
      return streamResponse([zipBytes]);
    }) as unknown as typeof fetch);
    restoreFns.push(() => fetchSpy.mockRestore());

    // 1) 普通成员上传 preview 体验版不应触发公开桶回源
    await harness.service.importFromGitHub(author, {
      bundleUrl: 'https://github.com/lec-org/preview-game/releases/download/v1/p.zip',
      bundleSha256: zipSha,
      channel: 'preview',
      manifest: makeManifest('preview-game', '1.0.0'),
    });

    // 2) 测试账号即使传 release + directPublish 也不应触发公开桶回源
    await harness.service.importFromGitHub(tester, {
      bundleUrl: 'https://github.com/lec-org/test-game/releases/download/v1/t.zip',
      bundleSha256: zipSha,
      channel: 'release',
      directPublish: true,
      manifest: makeManifest('test-game', '1.0.0'),
    });

    await harness.service.list(author, {});
    await harness.service.list(tester, {});
    await harness.waitForMirrors();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(harness.uploadedStreams).toHaveLength(0);
    await harness.service.onModuleDestroy();
  });

  it('回源下载流中途卡死触发分块重置空闲超时，且队列上限 64 与过期冷却表惰性清理生效', async () => {
    const harness = createMirrorHarness();
    const author = makeUser('author-idle', [OrbitPermission.MiniappReview]);
    (harness.service as unknown as { mirrorIdleTimeoutMs: number }).mirrorIdleTimeoutMs = 40;
    const payload = Buffer.from('stalled-stream-bytes');

    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(payload.subarray(0, 6));
        },
      });
      return new Response(body, { status: 200 });
    }) as unknown as typeof fetch);
    restoreFns.push(() => fetchSpy.mockRestore());

    await harness.service.importFromGitHub(author, {
      bundleUrl: 'https://github.com/lec-org/stall/releases/download/v1/stall.zip',
      bundleSha256: sha256(payload),
      channel: 'release',
      manifest: makeManifest('stall-game', '1.0.0'),
    });
    await harness.waitForMirrors();
    expect(harness.uploadedStreams).toHaveLength(0);

    // 验证冷却表惰性清理与队列上限 64
    const internal = harness.service as unknown as {
      mirrorCooldownUntil: Map<string, number>;
      queuedMirrors: string[];
      activeMirrorCount: number;
      scheduleGitHubMirror: (id: string) => void;
    };
    internal.mirrorCooldownUntil.set('expired-ver', Date.now() - 1000);
    internal.activeMirrorCount = 2; // 占满并发，使新任务进入 queuedMirrors
    for (let i = 0; i < 80; i += 1) {
      internal.scheduleGitHubMirror(`queued-${i}`);
    }
    expect(internal.mirrorCooldownUntil.has('expired-ver')).toBe(false);
    expect(internal.queuedMirrors.length).toBe(64);

    internal.activeMirrorCount = 0;
    await harness.service.onModuleDestroy();
  });

  it('回源写库前应用被删除或版本已撤回时立即删除刚上传的孤儿对象；且 S3 连接提前关闭不挂起并消费 DELETE 响应体', async () => {
    const harness = createMirrorHarness();
    const author = makeUser('author-race', [OrbitPermission.MiniappReview]);
    const zipBytes = Buffer.from('race-condition-bundle');
    const zipSha = sha256(zipBytes);

    let onUploadStart: (() => void) | undefined;
    const uploadStarted = new Promise<void>((resolve) => {
      onUploadStart = resolve;
    });
    let releaseUpload: (() => void) | undefined;
    const uploadGate = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });

    const origPut = (harness.service as unknown as { s3: S3StorageService }).s3.putPublicFileStream;
    (harness.service as unknown as { s3: S3StorageService }).s3.putPublicFileStream = async (...args) => {
      onUploadStart?.();
      await uploadGate;
      return origPut(...args);
    };

    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async () => {
      return streamResponse([zipBytes]);
    }) as unknown as typeof fetch);
    restoreFns.push(() => fetchSpy.mockRestore());

    const created = await harness.service.importFromGitHub(author, {
      bundleUrl: 'https://github.com/lec-org/race/releases/download/v1/race.zip',
      bundleSha256: zipSha,
      channel: 'release',
      manifest: makeManifest('race-game', '1.0.0'),
    });
    const verId = created.pendingVersion!.id;

    // 等回源进入上传阶段后，模拟版本被撤回且应用被删除
    await uploadStarted;
    harness.versions.get(verId)!.status = 'withdrawn';
    harness.apps.get('race-game')!.status = 'deleted';
    releaseUpload?.();

    await harness.waitForMirrors();
    const uploadedKey = `miniapps/gh-cache/race-game/${zipSha.slice(0, 16)}.zip`;
    expect(harness.versions.get(verId)?.bundleKey).toBe('');
    expect(harness.deletedKeys).toEqual([uploadedKey]);

    // 验证 S3StorageService: req 提前 close 不挂起，deletePublicObject 取消 404/200 响应体
    const cfg = loadAppConfig({
      LEC_S3_ENDPOINT: 'http://rustfs.campus.local:9000',
      LEC_S3_BUCKET: 'lec-public',
      LEC_S3_REGION: 'us-east-1',
      LEC_S3_ACCESS_KEY: 'test-ak',
      LEC_S3_SECRET_KEY: 'test-sk',
      LEC_S3_PUBLIC_URL: 'https://oss.campus.test/orbit/',
      LEC_S3_KEY_PREFIX: 'orbit',
    });
    const storage = new S3StorageService(cfg);
    const tmpFile = path.join(os.tmpdir(), `s3-close-spec-${randomUUID()}.zip`);
    await fs.promises.writeFile(tmpFile, zipBytes);

    const reqSpy = spyOn(http, 'request').mockImplementation((() => {
      const reqStream = new PassThrough() as unknown as http.ClientRequest;
      (reqStream as unknown as { setTimeout: () => http.ClientRequest }).setTimeout = () => reqStream;
      queueMicrotask(() => reqStream.emit('close'));
      return reqStream;
    }) as never);
    restoreFns.push(() => reqSpy.mockRestore());

    try {
      await expect(
        storage.putPublicFileStream('miniapps/gh-cache/demo/close.zip', tmpFile, zipBytes.length, zipSha, 'application/zip'),
      ).rejects.toThrow(/关闭/);
    } finally {
      await fs.promises.rm(tmpFile, { force: true });
    }

    let cancelled = false;
    const fakeResp = {
      ok: true,
      status: 204,
      body: {
        cancel: async () => {
          cancelled = true;
        },
      },
    } as unknown as Response;
    fetchSpy.mockResolvedValueOnce(fakeResp);
    await storage.deletePublicObject('miniapps/gh-cache/demo/close.zip');
    expect(cancelled).toBe(true);

    await harness.service.onModuleDestroy();
  });
});
