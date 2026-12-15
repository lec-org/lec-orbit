import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'bun:test';
import { BadRequestException } from '@nestjs/common';
import { strToU8, zipSync } from 'fflate';
import { loadAppConfig } from '../src/config/env.config.js';
import { OrbitPermission, type AuthUser } from '../src/modules/auth/auth.types.js';
import {
  MiniAppFunctionBundleEntity,
  MiniAppSecretEntity,
} from '../src/modules/functions/entities/functions.entities.js';
import { FunctionsService } from '../src/modules/functions/functions.service.js';
import { MiniAppEntity } from '../src/modules/miniapps/entities/mini-app.entity.js';
import { MiniAppVersionEntity } from '../src/modules/miniapps/entities/mini-app-version.entity.js';
import {
  MINIAPP_MAX_FN_SINGLE_BYTES,
  normalizeAndValidateManifest,
  validateRawFunctionFiles,
  validateZipBundle,
} from '../src/modules/miniapps/miniapp-validator.util.js';
import { MiniAppsService } from '../src/modules/miniapps/miniapps.service.js';

const AUTHOR: AuthUser = {
  userId: 'u-author',
  username: 'author',
  displayName: '作品作者',
  avatar: '',
  organizations: ['lec-studio'],
  roles: ['lec-studio:member'],
  permissions: [],
  isStudio: true,
  isCaptain: false,
};

const CAPTAIN: AuthUser = {
  userId: 'u-captain',
  username: 'captain',
  displayName: '审核队长',
  avatar: '',
  organizations: ['lec-studio'],
  roles: ['lec-studio:captain'],
  permissions: [OrbitPermission.MiniappReview, OrbitPermission.MiniappManage],
  isStudio: true,
  isCaptain: true,
};

const PLAYER: AuthUser = {
  userId: 'u-player',
  username: 'player',
  displayName: '正式成员',
  avatar: '',
  organizations: ['lec-studio'],
  roles: ['lec-studio:member'],
  permissions: [],
  isStudio: true,
  isCaptain: false,
};

const VALID_GH_URL = 'https://github.com/lec-org/lec-vs-lec/releases/download/v1.0.0/game.zip';
const VALID_SHA = 'a'.repeat(64);

function makeManifestWithFunctions(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    id: 'lec-vs-lec',
    name: 'lec vs LEC',
    version: '1.0.0',
    type: 'minigame',
    engine: 'web',
    entry: 'index.html',
    permissions: {
      scopes: ['user.profile', 'economy.spend', 'cloud.functions'],
      networkDomains: [],
    },
    functions: {
      dir: 'functions',
      timeoutMs: 5000,
      allowStreaming: false,
      routes: ['verify-topup'],
    },
    ...overrides,
  };
}

function createInMemoryWorkshopHarness() {
  const apps = new Map<string, MiniAppEntity>();
  const versions = new Map<string, MiniAppVersionEntity>();
  const bundles = new Map<string, MiniAppFunctionBundleEntity>();

  const makeRepo = <T extends Record<string, unknown>>(
    store: Map<string, T>,
    keyField: keyof T,
  ) => ({
    findOne: async (opts: { where?: Record<string, unknown> }) => {
      const where = opts?.where ?? {};
      for (const row of store.values()) {
        const matched = Object.entries(where).every(([k, v]) => row[k] === v);
        if (matched) return row;
      }
      return null;
    },
    findOneBy: async (where: Record<string, unknown>) => {
      for (const row of store.values()) {
        const matched = Object.entries(where).every(([k, v]) => row[k] === v);
        if (matched) return row;
      }
      return null;
    },
    find: async (opts?: { where?: Record<string, unknown> }) => {
      const where = opts?.where ?? {};
      return [...store.values()].filter((row) =>
        Object.entries(where).every(([k, v]) => row[k] === v),
      );
    },
    create: (data: Partial<T>): T => ({ ...(data as T) }),
    save: async (obj: T) => {
      store.set(String(obj[keyField]), obj);
      return obj;
    },
    delete: async (where: Record<string, unknown>) => {
      for (const [k, row] of [...store.entries()]) {
        if (Object.entries(where).every(([fk, fv]) => row[fk] === fv)) {
          store.delete(k);
        }
      }
    },
    createQueryBuilder: () => {
      const filters: Record<string, unknown> = {};
      const makeSub = () => {
        const sub = {
          select: () => sub,
          from: () => sub,
          where: () => sub,
          andWhere: () => sub,
          getQuery: () => '(SELECT 1)',
        };
        return sub;
      };
      const matchRows = () =>
        [...store.values()].filter((row) => {
          if (filters.appId !== undefined && row.appId !== filters.appId) return false;
          if (filters.versionId !== undefined && row.id !== filters.versionId) return false;
          if (filters.pendingRelease && (row.channel !== 'release' || row.status !== 'pending')) return false;
          return true;
        });
      const qb = {
        subQuery: makeSub,
        where: (sql: string, params?: Record<string, unknown>) => {
          if (sql.includes("status = 'pending'")) filters.pendingRelease = true;
          if (params?.appId !== undefined) filters.appId = params.appId;
          if (params?.versionId !== undefined) filters.versionId = params.versionId;
          if (params?.id !== undefined) filters.versionId = params.id;
          return qb;
        },
        andWhere: (sql: string, params?: Record<string, unknown>) => {
          if (sql.includes("status = 'pending'")) filters.pendingRelease = true;
          if (params?.appId !== undefined) filters.appId = params.appId;
          if (params?.versionId !== undefined) filters.versionId = params.versionId;
          if (params?.id !== undefined) filters.versionId = params.id;
          return qb;
        },
        orderBy: () => qb,
        setLock: () => qb,
        update: () => qb,
        set: () => qb,
        execute: async () => ({ affected: 0 }),
        getMany: async () => matchRows(),
        getOne: async () => matchRows()[0] ?? null,
        getExists: async () => matchRows().length > 0,
      };
      return qb;
    },
  });

  const appRepo = makeRepo(apps as unknown as Map<string, Record<string, unknown>>, 'id');
  const verRepo = makeRepo(versions as unknown as Map<string, Record<string, unknown>>, 'id');
  const bundleRepo = makeRepo(bundles as unknown as Map<string, Record<string, unknown>>, 'versionId');

  const manager = {
    findOne: async (entity: unknown, opts: { where?: Record<string, unknown> }) => {
      if (entity === MiniAppEntity) return appRepo.findOne(opts);
      if (entity === MiniAppVersionEntity) return verRepo.findOne(opts);
      if (entity === MiniAppFunctionBundleEntity) return bundleRepo.findOne(opts);
      return null;
    },
    getRepository: (entity: unknown) => {
      if (entity === MiniAppEntity) return appRepo;
      if (entity === MiniAppVersionEntity) return verRepo;
      if (entity === MiniAppFunctionBundleEntity) return bundleRepo;
      return makeRepo(new Map(), 'id');
    },
    create: <T>(_entity: new () => T, data: Partial<T>): T => ({ ...(data as T) }),
    insert: async (entity: unknown, obj: unknown) => {
      if (entity === MiniAppEntity) return appRepo.save(obj as Record<string, unknown>);
      if (entity === MiniAppVersionEntity) return verRepo.save(obj as Record<string, unknown>);
      if (entity === MiniAppFunctionBundleEntity) return bundleRepo.save(obj as Record<string, unknown>);
      return obj;
    },
    save: async (entity: unknown, obj: unknown) => {
      if (entity === MiniAppEntity) return appRepo.save(obj as Record<string, unknown>);
      if (entity === MiniAppVersionEntity) return verRepo.save(obj as Record<string, unknown>);
      if (entity === MiniAppFunctionBundleEntity) return bundleRepo.save(obj as Record<string, unknown>);
      return obj;
    },
    delete: async (entity: unknown, where: Record<string, unknown>) => {
      if (entity === MiniAppFunctionBundleEntity) return bundleRepo.delete(where);
    },
    query: async () => [],
  };

  const dataSource = {
    transaction: async <T>(fn: (mgr: typeof manager) => Promise<T>) => fn(manager),
  };

  const cfg = loadAppConfig({
    ORBIT_INTERNAL_TOKEN: 'test-internal-secret-token-123456',
    EDGE_RUNTIME_URL: 'http://127.0.0.1:9000',
  });

  const functionsService = new FunctionsService(
    dataSource as never,
    cfg,
    appRepo as never,
    verRepo as never,
    bundleRepo as never,
    makeRepo(new Map(), 'id') as never,
    { find: async () => [] } as never,
    {} as never,
    { pushToUser: async () => {} } as never,
  );

  const miniAppsService = new MiniAppsService(
    dataSource as never,
    appRepo as never,
    verRepo as never,
    makeRepo(new Map(), 'id') as never,
    { isConfigured: () => false, putPublicObject: async () => '' } as never,
    { listActiveUserIdsWithPermission: async () => [CAPTAIN.userId] } as never,
    { createAndPush: async () => ({ id: randomUUID() }) } as never,
    functionsService,
  );

  return { miniAppsService, functionsService, apps, versions, bundles };
}

describe('GitHub Releases 大包导入支持随包提交 Orbit 托管云函数（functions/）', () => {
  it('validateRawFunctionFiles 与 validateZipBundle 产出完全一致的 SHA256 与文件清单', async () => {
    const manifestObj = makeManifestWithFunctions();
    const manifest = normalizeAndValidateManifest(manifestObj);
    const verifyCode = 'export default async function (ctx, body) { return { ok: true, orderId: body.orderId }; }';
    const helperCode = 'export const PACKS = { pack_648: 6480 };';
    const wasmBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

    const zipped = zipSync({
      'orbit.manifest.json': strToU8(JSON.stringify(manifestObj)),
      'index.html': strToU8('<!doctype html><html></html>'),
      'functions/verify-topup.ts': strToU8(verifyCode),
      'functions/lib/catalog.ts': strToU8(helperCode),
      'functions/calc.wasm': wasmBytes,
    });
    const fromZip = await validateZipBundle(Buffer.from(zipped));
    const fromRaw = validateRawFunctionFiles(manifest, [
      { path: 'lib\\catalog.ts', contentBase64: Buffer.from(helperCode).toString('base64') },
      { path: 'verify-topup.ts', contentBase64: Buffer.from(verifyCode).toString('base64') },
      { path: 'calc.wasm', contentBase64: Buffer.from(wasmBytes).toString('base64') },
    ]);

    expect(fromZip.functionBundle).toBeDefined();
    expect(fromRaw).toEqual(fromZip.functionBundle!);
  });

  it('GitHub 导入携带合法 functionFiles -> 待审落库 -> 队长审查源码 -> 批准上架后可正常调用云函数', async () => {
    const { miniAppsService, functionsService, bundles } = createInMemoryWorkshopHarness();
    const verifySrc = 'export default async function (ctx, body) { return { granted: true, orderId: body.orderId }; }';
    const catalogSrc = 'export const CATALOG = { pack_648: 6480 };';

    const catalog = await miniAppsService.importFromGitHub(AUTHOR, {
      bundleUrl: VALID_GH_URL,
      bundleSha256: VALID_SHA,
      bundleSize: 180 * 1024 * 1024,
      iconUrl: 'https://raw.githubusercontent.com/lec-org/lec-vs-lec/main/icon.png',
      channel: 'release',
      changelog: 'v1.0.0 接入云函数权威验单',
      manifest: makeManifestWithFunctions(),
      functionFiles: [
        { path: 'verify-topup.ts', contentBase64: Buffer.from(verifySrc).toString('base64') },
        { path: 'lib/catalog.ts', contentBase64: Buffer.from(catalogSrc).toString('base64') },
      ],
    });

    expect(catalog.id).toBe('lec-vs-lec');
    expect(catalog.pendingVersion).toBeDefined();
    expect(catalog.pendingVersion?.sourceType).toBe('github');
    const pendingVersionId = catalog.pendingVersion!.id;

    // 1. 云函数包已落库且队长可在源码审核接口读取明文源码
    expect(bundles.has(pendingVersionId)).toBe(true);
    const sourceView = await functionsService.getVersionFunctionsSource(
      CAPTAIN,
      'lec-vs-lec',
      pendingVersionId,
    );
    expect(sourceView.routes).toEqual(['verify-topup']);
    expect(sourceView.files.map((f) => f.path)).toEqual(['lib/catalog.ts', 'verify-topup.ts']);
    expect(sourceView.files.find((f) => f.path === 'verify-topup.ts')?.source).toBe(verifySrc);

    // 2. 队长批准上架
    await miniAppsService.reviewVersion(CAPTAIN, 'lec-vs-lec', pendingVersionId, 'approve', '源码审查通过');

    // 3. 正式成员调用 POST /api/v1/apps/lec-vs-lec/fn/verify-topup 转发到 edge-runtime 成功返回 200
    const origFetch = globalThis.fetch;
    let invokedUrl = '';
    globalThis.fetch = (async (rawUrl: string | URL | Request) => {
      invokedUrl = typeof rawUrl === 'string' ? rawUrl : rawUrl.toString();
      return Response.json({ ok: true, data: { granted: true, orderId: 'ord-648' } });
    }) as typeof fetch;
    try {
      const invokeRes = await functionsService.invokeFunction(PLAYER, 'lec-vs-lec', 'verify-topup', {
        orderId: 'ord-648',
      });
      expect(invokeRes.status).toBe(200);
      expect(invokedUrl).toContain(`/lec-vs-lec/${pendingVersionId}/verify-topup`);
      expect(JSON.parse(invokeRes.bodyText ?? '{}')).toEqual({
        ok: true,
        data: { granted: true, orderId: 'ord-648' },
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('manifest 声明 functions 但缺失 functionFiles 或缺少路由入口文件时返回 400', async () => {
    const { miniAppsService } = createInMemoryWorkshopHarness();

    await expect(
      miniAppsService.importFromGitHub(AUTHOR, {
        bundleUrl: VALID_GH_URL,
        bundleSha256: VALID_SHA,
        manifest: makeManifestWithFunctions(),
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      miniAppsService.importFromGitHub(AUTHOR, {
        bundleUrl: VALID_GH_URL,
        bundleSha256: VALID_SHA,
        manifest: makeManifestWithFunctions(),
        functionFiles: [],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      miniAppsService.importFromGitHub(AUTHOR, {
        bundleUrl: VALID_GH_URL,
        bundleSha256: VALID_SHA,
        manifest: makeManifestWithFunctions(),
        functionFiles: [
          { path: 'other.ts', contentBase64: Buffer.from('export default () => ({ ok: true });').toString('base64') },
        ],
      }),
    ).rejects.toThrow('缺少入口文件');
  });

  it('危险调用、路径穿越、隐藏文件、重复路径、非法 Base64、超单文件上限与未声明 functions 均拦截返回 400', async () => {
    const { miniAppsService } = createInMemoryWorkshopHarness();
    const safeB64 = Buffer.from('export default () => ({ ok: true });').toString('base64');

    const dangerousSamples = [
      `const secret = Deno.env.get('DATABASE_URL'); export default () => secret;`,
      `export default () => eval('1 + 1');`,
      `import { exec } from 'node:child_process'; export default () => exec;`,
    ];
    for (const evil of dangerousSamples) {
      await expect(
        miniAppsService.importFromGitHub(AUTHOR, {
          bundleUrl: VALID_GH_URL,
          bundleSha256: VALID_SHA,
          manifest: makeManifestWithFunctions(),
          functionFiles: [{ path: 'verify-topup.ts', contentBase64: Buffer.from(evil).toString('base64') }],
        }),
      ).rejects.toThrow('云函数安全扫描拦截');
    }

    const badPaths = ['../evil.ts', '/etc/passwd.ts', 'C:\\evil.ts', '.env.ts', 'sub/.hidden.ts'];
    for (const badPath of badPaths) {
      await expect(
        miniAppsService.importFromGitHub(AUTHOR, {
          bundleUrl: VALID_GH_URL,
          bundleSha256: VALID_SHA,
          manifest: makeManifestWithFunctions(),
          functionFiles: [
            { path: 'verify-topup.ts', contentBase64: safeB64 },
            { path: badPath, contentBase64: safeB64 },
          ],
        }),
      ).rejects.toThrow(BadRequestException);
    }

    // 重复路径
    await expect(
      miniAppsService.importFromGitHub(AUTHOR, {
        bundleUrl: VALID_GH_URL,
        bundleSha256: VALID_SHA,
        manifest: makeManifestWithFunctions(),
        functionFiles: [
          { path: 'verify-topup.ts', contentBase64: safeB64 },
          { path: 'Verify-Topup.ts', contentBase64: safeB64 },
        ],
      }),
    ).rejects.toThrow('重复文件路径');

    // 非法 Base64
    await expect(
      miniAppsService.importFromGitHub(AUTHOR, {
        bundleUrl: VALID_GH_URL,
        bundleSha256: VALID_SHA,
        manifest: makeManifestWithFunctions(),
        functionFiles: [{ path: 'verify-topup.ts', contentBase64: '!!!not-valid-base64!!!' }],
      }),
    ).rejects.toThrow('Base64 编码格式非法');

    // 超单文件 2MB 上限（解码前拦截）
    const oversizedB64 = Buffer.alloc(MINIAPP_MAX_FN_SINGLE_BYTES + 16, 0x61).toString('base64');
    await expect(
      miniAppsService.importFromGitHub(AUTHOR, {
        bundleUrl: VALID_GH_URL,
        bundleSha256: VALID_SHA,
        manifest: makeManifestWithFunctions(),
        functionFiles: [{ path: 'verify-topup.ts', contentBase64: oversizedB64 }],
      }),
    ).rejects.toThrow('2MB 上限');

    // manifest 未声明 functions 但传了 functionFiles
    const plainManifest = makeManifestWithFunctions({
      permissions: { scopes: ['user.profile'], networkDomains: [] },
      functions: undefined,
    });
    await expect(
      miniAppsService.importFromGitHub(AUTHOR, {
        bundleUrl: VALID_GH_URL,
        bundleSha256: VALID_SHA,
        manifest: plainManifest,
        functionFiles: [{ path: 'verify-topup.ts', contentBase64: safeB64 }],
      }),
    ).rejects.toThrow('声明 functions 配置');

    // 非法 iconUrl
    await expect(
      miniAppsService.importFromGitHub(AUTHOR, {
        bundleUrl: VALID_GH_URL,
        bundleSha256: VALID_SHA,
        iconUrl: 'javascript:alert(1)',
        manifest: plainManifest,
      }),
    ).rejects.toThrow('https://');
  });

  it('无 functions 字段的常规 GitHub 导入完全向后兼容，不写入云函数包', async () => {
    const { miniAppsService, versions, bundles } = createInMemoryWorkshopHarness();
    const plainManifest = {
      schemaVersion: 1,
      id: 'classic-big-game',
      name: '常规大包游戏',
      version: '1.0.0',
      type: 'minigame',
      engine: 'web',
      entry: 'index.html',
      permissions: { scopes: ['user.profile'], networkDomains: [] },
    };

    const catalog = await miniAppsService.importFromGitHub(AUTHOR, {
      bundleUrl: VALID_GH_URL,
      bundleSha256: VALID_SHA,
      bundleSize: 220 * 1024 * 1024,
      channel: 'release',
      manifest: plainManifest,
    });

    expect(catalog.id).toBe('classic-big-game');
    expect(catalog.pendingVersion?.sourceType).toBe('github');
    expect(versions.size).toBe(1);
    expect(bundles.size).toBe(0);
  });
});
