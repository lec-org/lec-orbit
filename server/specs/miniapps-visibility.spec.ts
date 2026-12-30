import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'bun:test';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { strToU8, zipSync } from 'fflate';
import { OrbitPermission, type AuthUser } from '../src/modules/auth/auth.types.js';
import { MiniAppEntity } from '../src/modules/miniapps/entities/mini-app.entity.js';
import { MiniAppVersionEntity } from '../src/modules/miniapps/entities/mini-app-version.entity.js';
import type { MiniAppManifest } from '../src/modules/miniapps/miniapp-validator.util.js';
import { MiniAppsEngagementService } from '../src/modules/miniapps/miniapps-engagement.service.js';
import { MiniAppsController } from '../src/modules/miniapps/miniapps.controller.js';
import { MiniAppsService } from '../src/modules/miniapps/miniapps.service.js';

type Row = Record<string, unknown>;

function member(userId: string): AuthUser {
  return {
    userId,
    username: userId,
    displayName: userId,
    avatar: '',
    organizations: ['lec-studio'],
    roles: [],
    permissions: [],
    isStudio: true,
    isCaptain: false,
  };
}

const author = member('author');
const visitor = member('visitor');
const manager: AuthUser = { ...member('manager'), permissions: [OrbitPermission.MiniappManage] };
const reviewer: AuthUser = { ...member('reviewer'), permissions: [OrbitPermission.MiniappReview] };
const testAccount: AuthUser = { ...member('qa-tester'), isTestAccount: true };

const GH_URL = 'https://github.com/example/tool/releases/download/v1.0.0/tool.zip';
const GH_SHA = 'a'.repeat(64);

function makeManifest(
  id: string,
  type: 'miniapp' | 'minigame' = 'miniapp',
): Partial<MiniAppManifest> {
  return {
    schemaVersion: 1,
    id,
    name: id,
    version: '1.0.0',
    type,
    engine: 'web',
    entry: 'index.html',
    description: `description ${id}`,
    tags: ['tool'],
    permissions: { scopes: ['user.profile'], networkDomains: [] },
  };
}

function makeOverlayManifest(id: string, scopes: string[]): Partial<MiniAppManifest> {
  return {
    ...makeManifest(id, 'miniapp'),
    name: '官方样式扩展',
    window: {
      defaultMode: 'overlay',
      supportedModes: ['overlay'],
      sidepanelWidth: 400,
      width: 240,
      height: 240,
      resizable: false,
      allowFullscreen: false,
    },
    permissions: { scopes, networkDomains: [] },
  };
}

function makeZip(manifest: Partial<MiniAppManifest>): Buffer {
  return Buffer.from(zipSync({
    'orbit.manifest.json': strToU8(JSON.stringify(manifest)),
    'index.html': strToU8('<!doctype html><title>Team tool</title>'),
  }));
}

function rowMatches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

function createEmptyAggregateBuilder() {
  const qb = {
    select() {
      return qb;
    },
    addSelect() {
      return qb;
    },
    where() {
      return qb;
    },
    andWhere() {
      return qb;
    },
    groupBy() {
      return qb;
    },
    getRawMany: async () => [],
  };
  return qb;
}

function createAppQueryBuilder(apps: Map<string, Row>, captured: string[]) {
  let ownerFilter: string | undefined;
  let visibilityFilter: string | undefined;
  let statusFilter: string | undefined;

  const apply = (sql: string, params?: Record<string, unknown>) => {
    captured.push(sql);
    if (typeof params?.ownerId === 'string') ownerFilter = params.ownerId;
    if (typeof params?.visibility === 'string' && sql.includes('visibility')) {
      visibilityFilter = params.visibility;
    }
    if (sql.includes("a.status <> :deleted")) statusFilter = 'not-deleted';
    if (sql.includes("a.status = 'published'")) statusFilter = 'published';
  };

  const qb = {
    where(sql: string, params?: Record<string, unknown>) {
      apply(sql, params);
      return qb;
    },
    andWhere(sql: string, params?: Record<string, unknown>) {
      apply(sql, params);
      return qb;
    },
    leftJoin() {
      return qb;
    },
    orderBy() {
      return qb;
    },
    addOrderBy() {
      return qb;
    },
    getMany: async () =>
      [...apps.values()].filter((app) => {
        if (ownerFilter !== undefined && app.ownerId !== ownerFilter) return false;
        if (visibilityFilter !== undefined && app.visibility !== visibilityFilter) return false;
        if (statusFilter === 'not-deleted' && app.status === 'deleted') return false;
        if (statusFilter === 'published' && app.status !== 'published') return false;
        return true;
      }),
  };
  return qb;
}

function createVersionQueryBuilder(versions: Map<string, Row>) {
  let appId: string | undefined;
  let versionId: string | undefined;
  let status: string | undefined;
  let pendingRelease = false;
  let idsFilter: string[] | undefined;
  let updateStatus: string | undefined;

  const apply = (sql: string, params?: Record<string, unknown>) => {
    if (typeof params?.appId === 'string') appId = params.appId;
    if (typeof params?.versionId === 'string') versionId = params.versionId;
    if (typeof params?.id === 'string') versionId = params.id;
    if (typeof params?.approved === 'string') status = params.approved;
    if (Array.isArray(params?.ids)) {
      idsFilter = params.ids.filter((value): value is string => typeof value === 'string');
    }
    if (sql.includes("status = 'pending'")) {
      pendingRelease = true;
      status = 'pending';
    }
  };

  const matches = (row: Row): boolean => {
    if (appId !== undefined && row.appId !== appId) return false;
    if (versionId !== undefined && row.id !== versionId) return false;
    if (status !== undefined && row.status !== status) return false;
    if (pendingRelease && (row.channel !== 'release' || row.status !== 'pending')) return false;
    if (idsFilter !== undefined && !idsFilter.includes(String(row.appId))) return false;
    return true;
  };

  const subQuery = {
    select: () => subQuery,
    from: () => subQuery,
    where: () => subQuery,
    andWhere: () => subQuery,
    getQuery: () => '(SELECT 1)',
  };

  const qb = {
    subQuery: () => subQuery,
    where(sql: string, params?: Record<string, unknown>) {
      apply(sql, params);
      return qb;
    },
    andWhere(sql: string, params?: Record<string, unknown>) {
      apply(sql, params);
      return qb;
    },
    orderBy() {
      return qb;
    },
    addOrderBy() {
      return qb;
    },
    take() {
      return qb;
    },
    leftJoin() {
      return qb;
    },
    update() {
      return qb;
    },
    set(values: Record<string, unknown>) {
      if (typeof values.status === 'string') updateStatus = values.status;
      return qb;
    },
    execute: async () => {
      let affected = 0;
      if (updateStatus !== undefined) {
        for (const row of versions.values()) {
          if (matches(row)) {
            row.status = updateStatus;
            affected += 1;
          }
        }
      }
      return { affected };
    },
    getMany: async () => [...versions.values()].filter(matches).map((row) => ({ ...row })),
    getOne: async () => {
      const found = [...versions.values()].find(matches);
      return found ? { ...found } : null;
    },
    getExists: async () => [...versions.values()].some(matches),
  };
  return qb;
}

function createHarness() {
  const apps = new Map<string, Row>();
  const versions = new Map<string, Row>();
  const appSql: string[] = [];

  const appRepo = {
    findOne: async (opts?: { where?: Record<string, unknown> }) => {
      const where = opts?.where ?? {};
      for (const row of apps.values()) {
        if (rowMatches(row, where)) return row;
      }
      return null;
    },
    find: async () => [...apps.values()],
    create: (data: Row) => ({ ...data }),
    save: async (obj: Row) => {
      apps.set(String(obj.id), obj);
      return obj;
    },
    update: async (where: Record<string, unknown>, partial: Row) => {
      for (const row of apps.values()) {
        if (rowMatches(row, where)) Object.assign(row, partial);
      }
    },
    createQueryBuilder: () => createAppQueryBuilder(apps, appSql),
  };

  const versionRepo = {
    findOne: async (opts?: { where?: Record<string, unknown> }) => {
      const where = opts?.where ?? {};
      for (const row of versions.values()) {
        if (rowMatches(row, where)) return row;
      }
      return null;
    },
    findOneBy: async (where: Record<string, unknown>) => {
      for (const row of versions.values()) {
        if (rowMatches(row, where)) return row;
      }
      return null;
    },
    find: async () => [...versions.values()],
    create: (data: Row) => ({ ...data }),
    save: async (obj: Row) => {
      versions.set(String(obj.id), obj);
      return obj;
    },
    update: async (where: Record<string, unknown>, partial: Row) => {
      for (const row of versions.values()) {
        if (rowMatches(row, where)) Object.assign(row, partial);
      }
    },
    createQueryBuilder: () => createVersionQueryBuilder(versions),
  };

  const manager = {
    findOne: async (entity: unknown, opts?: { where?: Record<string, unknown> }) => {
      if (entity === MiniAppEntity) return appRepo.findOne(opts);
      if (entity === MiniAppVersionEntity) return versionRepo.findOne(opts);
      return null;
    },
    getRepository: (entity: unknown) => {
      if (entity === MiniAppEntity) return appRepo;
      if (entity === MiniAppVersionEntity) return versionRepo;
      return versionRepo;
    },
    create: (_entity: unknown, data: Row) => ({ ...data }),
    insert: async (entity: unknown, obj: Row) => {
      if (entity === MiniAppEntity) return appRepo.save(obj);
      return versionRepo.save(obj);
    },
    save: async (entity: unknown, obj: Row) => {
      if (entity === MiniAppEntity) return appRepo.save(obj);
      return versionRepo.save(obj);
    },
    query: async () => [],
  };

  const dataSource = {
    transaction: async <T>(fn: (mgr: typeof manager) => Promise<T>): Promise<T> => fn(manager),
  };

  const service: MiniAppsService = Object.assign(Object.create(MiniAppsService.prototype), {
    dataSource,
    appRepo,
    versionRepo,
    inflightMirrors: new Set<string>(),
    queuedMirrors: [],
    mirrorCooldownUntil: new Map<string, number>(),
    mirrorTasks: new Map<string, Promise<void>>(),
    mirrorAbortController: new AbortController(),
    activeMirrorCount: 0,
    s3: {
      isConfigured: () => true,
      putPublicObject: async (key: string) => `https://bundles.example.test/${key}`,
    },
    roster: {
      listActiveUserIdsWithPermission: async () => [],
      isUserTestAccount: async () => false,
    },
    notifications: {
      createAndPush: async (input: Record<string, unknown>) => ({
        id: randomUUID(),
        ...input,
      }),
    },
    logger: { warn: () => undefined },
  });

  return { service, apps, versions, appSql };
}

async function importGitHub(
  service: MiniAppsService,
  userId: AuthUser,
  id: string,
  options: {
    type?: 'miniapp' | 'minigame';
    visibility?: 'public' | 'unlisted';
    manifest?: Partial<MiniAppManifest>;
    directPublish?: boolean;
  } = {},
) {
  return service.importFromGitHub(userId, {
    bundleUrl: GH_URL,
    bundleSha256: GH_SHA,
    channel: 'release',
    ...(options.visibility ? { visibility: options.visibility } : {}),
    ...(options.directPublish !== undefined ? { directPublish: options.directPublish } : {}),
    manifest: options.manifest ?? makeManifest(id, options.type ?? 'miniapp'),
  });
}

describe('工坊 unlisted 可见性与团队直发', () => {
  it('默认保持 public/review，公开作品仍需人工审核', async () => {
    const { service, apps, versions } = createHarness();

    const result = await importGitHub(service, author, 'public-tool');

    expect(result).toMatchObject({
      id: 'public-tool',
      status: 'draft',
      visibility: 'public',
      publishMode: 'review',
    });
    expect(result.activeVersion).toBeUndefined();
    expect(result.pendingVersion?.status).toBe('pending');
    expect(apps.get('public-tool')).toMatchObject({
      status: 'draft',
      visibility: 'public',
      publishMode: 'review',
      activeVersionId: null,
    });
    expect(versions.get(String(result.pendingVersion?.id))).toMatchObject({ status: 'pending' });
  });

  it('自有 miniapp 选择 unlisted 时 ZIP 与 GitHub 导入均团队直发跳过审核', async () => {
    const { service, apps, versions } = createHarness();

    const imported = await importGitHub(service, author, 'github-tool', { visibility: 'unlisted' });
    expect(imported).toMatchObject({
      id: 'github-tool',
      status: 'published',
      visibility: 'unlisted',
      publishMode: 'team_direct',
      pendingVersion: null,
      activeVersion: { status: 'approved' },
    });
    expect(apps.get('github-tool')).toMatchObject({
      status: 'published',
      visibility: 'unlisted',
      publishMode: 'team_direct',
      ownerId: author.userId,
      activeVersionId: imported.activeVersion?.id,
    });
    expect(versions.get(String(imported.activeVersion?.id))).toMatchObject({
      status: 'approved',
      uploaderId: author.userId,
      reviewerId: author.userId,
    });

    const uploaded = await service.uploadBundle(author, makeZip(makeManifest('zip-tool')), {
      channel: 'release',
      visibility: 'unlisted',
    });
    expect(uploaded).toMatchObject({
      id: 'zip-tool',
      status: 'published',
      visibility: 'unlisted',
      publishMode: 'team_direct',
      pendingVersion: null,
      activeVersion: { status: 'approved' },
    });
  });

  it('公开类型与 minigame、测试账号仍走现有审核流程，不能借 unlisted 越权直发', async () => {
    const { service, apps } = createHarness();

    const publicResult = await importGitHub(service, author, 'public-explicit', {
      type: 'miniapp',
      visibility: 'public',
    });
    expect(publicResult).toMatchObject({
      status: 'draft',
      visibility: 'public',
      publishMode: 'review',
      pendingVersion: { status: 'pending' },
    });

    const minigameResult = await importGitHub(service, author, 'unlisted-game', {
      type: 'minigame',
      visibility: 'unlisted',
      directPublish: true,
    });
    expect(minigameResult).toMatchObject({
      status: 'draft',
      visibility: 'unlisted',
      publishMode: 'review',
      pendingVersion: { status: 'pending' },
    });
    expect(minigameResult.activeVersion).toBeUndefined();

    const nativeResult = await importGitHub(service, author, 'unlisted-native-engine', {
      type: 'miniapp',
      visibility: 'unlisted',
      manifest: { ...makeManifest('unlisted-native-engine', 'miniapp'), engine: 'cocos' },
    });
    expect(nativeResult).toMatchObject({
      status: 'draft',
      visibility: 'unlisted',
      publishMode: 'review',
      pendingVersion: { status: 'pending' },
    });
    expect(nativeResult.activeVersion).toBeUndefined();

    const testResult = await importGitHub(service, testAccount, 'test-tool', {
      type: 'miniapp',
      visibility: 'unlisted',
    });
    expect(testResult).toMatchObject({
      status: 'draft',
      visibility: 'unlisted',
      publishMode: 'review',
      pendingVersion: { status: 'pending' },
    });
    expect(apps.get('test-tool')).toMatchObject({
      status: 'draft',
      visibility: 'unlisted',
      publishMode: 'review',
    });
  });

  it('敏感 scope 与非 owner 的越权团队直发路径被拒绝，overlay 扩展不再因 appId 被特判', async () => {
    const { service, apps, versions } = createHarness();

    await expect(
      importGitHub(service, author, 'sensitive-tool', {
        visibility: 'unlisted',
        manifest: {
          ...makeManifest('sensitive-tool'),
          permissions: { scopes: ['user.profile', 'attendance.punch'], networkDomains: [] },
        },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(apps.has('sensitive-tool')).toBe(false);

    const overlayImport = await importGitHub(service, author, 'orbit-desktop-pet', {
      visibility: 'unlisted',
      manifest: makeOverlayManifest('orbit-desktop-pet', ['window.overlay', 'pet.feed', 'events.bot']),
    });
    expect(overlayImport).toMatchObject({
      id: 'orbit-desktop-pet',
      status: 'draft',
      visibility: 'unlisted',
      publishMode: 'review',
      pendingVersion: { status: 'pending' },
    });
    expect(apps.get('orbit-desktop-pet')).toMatchObject({ ownerId: author.userId });

    const owned = await importGitHub(service, author, 'owned-tool', { visibility: 'unlisted' });
    expect(owned.visibility).toBe('unlisted');
    const versionCount = versions.size;

    await expect(
      importGitHub(service, visitor, 'owned-tool', { visibility: 'unlisted' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(versions.size).toBe(versionCount);

    const managed = await importGitHub(service, manager, 'owned-tool', { visibility: 'unlisted' });
    expect(managed).toMatchObject({
      ownerId: author.userId,
      status: 'published',
      publishMode: 'review',
      visibility: 'unlisted',
    });
    expect(managed.pendingVersion?.status).toBe('pending');
    expect(managed.activeVersion?.id).toBe(owned.activeVersion?.id);
    expect(apps.get('owned-tool')?.ownerId).toBe(author.userId);
  });

  it('公开 overlay 扩展 manifest 可通过能力校验，overlay-release 对任意 overlay 扩展生效', async () => {
    const { service } = createHarness();
    const imported = await importGitHub(service, author, 'community-overlay', {
      visibility: 'public',
      manifest: makeOverlayManifest('community-overlay', ['window.overlay', 'attendance.punch']),
    });
    expect(imported).toMatchObject({
      id: 'community-overlay',
      status: 'draft',
      visibility: 'public',
      publishMode: 'review',
      pendingVersion: { status: 'pending' },
    });
    await service.reviewVersion(
      reviewer,
      'community-overlay',
      String(imported.pendingVersion?.id),
      'approve',
    );

    const engagement: MiniAppsEngagementService = Object.assign(
      Object.create(MiniAppsEngagementService.prototype),
      {},
    );
    const controller = new MiniAppsController(service, engagement);
    const release = await controller.overlayRelease(author, 'community-overlay');
    expect(release).toEqual({ sha256: GH_SHA });
  });

  it('unlisted 不出现在目录搜索、排行榜、在线列表与聚合计数，但成员可按 ID 获取详情且 owner mine 可见', async () => {
    const { service, apps, versions } = createHarness();

    const publicImport = await importGitHub(service, author, 'public-game', {
      type: 'minigame',
      visibility: 'public',
    });
    const approvedPublic = await service.reviewVersion(
      reviewer,
      'public-game',
      String(publicImport.pendingVersion?.id),
      'approve',
    );
    expect(approvedPublic.status).toBe('approved');

    const unlisted = await importGitHub(service, author, 'unlisted-tool', { visibility: 'unlisted' });
    expect(unlisted.publishMode).toBe('team_direct');

    const catalog = await service.list(author, {});
    expect(catalog.map((item) => item.id)).toContain('public-game');
    expect(catalog.map((item) => item.id)).not.toContain('unlisted-tool');

    const searched = await service.list(author, { q: 'unlisted-tool' });
    expect(searched.map((item) => item.id)).not.toContain('unlisted-tool');

    const mine = await service.list(author, { mine: true });
    expect(mine.map((item) => item.id)).toEqual(expect.arrayContaining(['public-game', 'unlisted-tool']));
    expect(mine.find((item) => item.id === 'unlisted-tool')).toMatchObject({
      visibility: 'unlisted',
      publishMode: 'team_direct',
    });

    const detail = await service.getDetail(visitor, 'unlisted-tool');
    expect(detail).toMatchObject({
      id: 'unlisted-tool',
      visibility: 'unlisted',
      publishMode: 'team_direct',
      activeVersion: { status: 'approved' },
    });

    const engagement: MiniAppsEngagementService = Object.assign(
      Object.create(MiniAppsEngagementService.prototype),
      {
        readAllPresence: () => [
          {
            userId: author.userId,
            username: author.username,
            displayName: author.displayName,
            avatar: '',
            appId: 'unlisted-tool',
            appName: 'unlisted-tool',
            appType: 'miniapp',
            startedAt: 2,
            expiresAt: Date.now() + 60_000,
          },
          {
            userId: author.userId,
            username: author.username,
            displayName: author.displayName,
            avatar: '',
            appId: 'public-game',
            appName: 'public-game',
            appType: 'minigame',
            startedAt: 1,
            expiresAt: Date.now() + 60_000,
          },
        ],
        memberRepo: {
          find: async () => [
            {
              userId: author.userId,
              username: author.username,
              displayName: author.displayName,
              avatar: '',
              enrollYear: null,
              isTestAccount: false,
            },
          ],
        },
        appRepo: {
          find: async () => [...apps.values()],
          createQueryBuilder: () => createAppQueryBuilder(apps, []),
        },
        playRepo: {
          createQueryBuilder: () => createEmptyAggregateBuilder(),
        },
        ratingRepo: {
          find: async () => [],
          createQueryBuilder: () => createEmptyAggregateBuilder(),
        },
      },
    );

    const counts = new Map<string, number>();
    const presence = await engagement.listActivePresence(visitor, counts);
    expect(presence.map((entry) => entry.appId)).toEqual(['public-game']);
    expect([...counts]).toEqual([['public-game', 1]]);

    const leaderboard = await engagement.getLeaderboard(visitor, { sort: 'hot' });
    expect(leaderboard.items.map((item) => item.appId)).toEqual(['public-game']);

    const activeCounts = await engagement.readActiveCounts();
    expect(activeCounts.get('public-game')).toBe(1);
    expect(activeCounts.get('unlisted-tool')).toBeUndefined();
  });

  it('审核员待审队列可见待审 unlisted 作品，但不会带出无 pending 的团队直发工具', async () => {
    const { service } = createHarness();

    const teamDirect = await importGitHub(service, author, 'team-direct-tool', {
      visibility: 'unlisted',
    });
    expect(teamDirect.publishMode).toBe('team_direct');
    expect(teamDirect.pendingVersion).toBeNull();

    const reviewGame = await importGitHub(service, author, 'unlisted-review-game', {
      type: 'minigame',
      visibility: 'unlisted',
    });
    expect(reviewGame).toMatchObject({
      visibility: 'unlisted',
      publishMode: 'review',
      status: 'draft',
      pendingVersion: { status: 'pending' },
    });

    const publicList = await service.list(author, {});
    expect(publicList.map((item) => item.id)).not.toContain('unlisted-review-game');
    expect(publicList.map((item) => item.id)).not.toContain('team-direct-tool');

    const publicSearch = await service.list(author, { q: 'unlisted-review-game' });
    expect(publicSearch.map((item) => item.id)).not.toContain('unlisted-review-game');

    const visitorPending = await service.list(visitor, { pending: true });
    expect(visitorPending.map((item) => item.id)).not.toContain('unlisted-review-game');
    expect(visitorPending.map((item) => item.id)).not.toContain('team-direct-tool');

    const reviewerPending = await service.list(reviewer, { pending: true });
    expect(reviewerPending.map((item) => item.id)).toContain('unlisted-review-game');
    expect(reviewerPending.map((item) => item.id)).not.toContain('team-direct-tool');
    expect(reviewerPending.find((item) => item.id === 'unlisted-review-game')).toMatchObject({
      visibility: 'unlisted',
      publishMode: 'review',
      pendingVersion: { status: 'pending' },
    });

    const ownerMine = await service.list(author, { mine: true });
    expect(ownerMine.map((item) => item.id)).toEqual(
      expect.arrayContaining(['unlisted-review-game', 'team-direct-tool']),
    );
  });

  it('控制器校验 visibility 入参并接受合法 unlisted 值', async () => {
    const { service } = createHarness();
    const engagement: MiniAppsEngagementService = Object.assign(
      Object.create(MiniAppsEngagementService.prototype),
      {},
    );
    const controller = new MiniAppsController(service, engagement);
    const payload = {
      bundleUrl: GH_URL,
      bundleSha256: GH_SHA,
      channel: 'release',
      manifest: makeManifest('controller-tool'),
      visibility: 'secret',
    };

    expect(() => controller.importGitHub(author, payload)).toThrow();

    const accepted = await controller.importGitHub(author, {
      ...payload,
      visibility: 'unlisted',
    });
    expect(accepted).toMatchObject({
      id: 'controller-tool',
      visibility: 'unlisted',
      publishMode: 'team_direct',
      status: 'published',
    });

    expect(() =>
      controller.uploadBundle(author, { buffer: makeZip(makeManifest('bad-upload')) }, {
        channel: 'release',
        visibility: 'private',
      }),
    ).toThrow();

    const uploaded = await controller.uploadBundle(
      author,
      { buffer: makeZip(makeManifest('upload-tool')) },
      { channel: 'release', visibility: 'unlisted' },
    );
    expect(uploaded).toMatchObject({
      id: 'upload-tool',
      visibility: 'unlisted',
      publishMode: 'team_direct',
      status: 'published',
    });
  });

  it('persistVersion 直接校验扩展能力并拒绝未授权的敏感 scope', async () => {
    const { service, apps } = createHarness();
    const manifest: MiniAppManifest = {
      schemaVersion: 1,
      id: 'cap-tool',
      name: 'cap-tool',
      version: '1.0.0',
      type: 'miniapp',
      engine: 'web',
      entry: 'index.html',
      description: 'cap-tool',
      tags: [],
      window: {
        defaultMode: 'workspace',
        supportedModes: ['sidepanel', 'workspace', 'standalone'],
        sidepanelWidth: 400,
        width: 1120,
        height: 720,
        resizable: true,
        allowFullscreen: true,
      },
      runtime: {
        crossOriginIsolated: false,
        isolationPolicy: 'credentialless',
        pointerLock: false,
        gamepad: false,
      },
      permissions: { scopes: ['window.overlay'], networkDomains: [] },
    };
    await expect(service.persistVersion(author, {
      manifest,
      iconUrl: '',
      sourceType: 'github',
      bundleUrl: GH_URL,
      bundleKey: '',
      bundleSha256: GH_SHA,
      bundleSize: 1,
      channel: 'release',
      changelog: '',
      directPublish: false,
    })).rejects.toThrow('无权申请 window.overlay');
    expect(apps.has('cap-tool')).toBe(false);
  });

  it('已有草稿作品以 unlisted 再次导入时升级为团队直发并更新可见性', async () => {
    const { service, apps } = createHarness();
    const first = await importGitHub(service, author, 'draft-promote');
    expect(first).toMatchObject({
      status: 'draft',
      visibility: 'public',
      publishMode: 'review',
    });
    const promoted = await importGitHub(service, author, 'draft-promote', { visibility: 'unlisted' });
    expect(promoted).toMatchObject({
      id: 'draft-promote',
      status: 'published',
      visibility: 'unlisted',
      publishMode: 'team_direct',
      activeVersion: { status: 'approved' },
    });
    expect(apps.get('draft-promote')).toMatchObject({
      status: 'published',
      visibility: 'unlisted',
      publishMode: 'team_direct',
      activeVersionId: promoted.activeVersion?.id,
    });
  });
});
