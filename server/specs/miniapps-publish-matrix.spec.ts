import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'bun:test';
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
const reviewer: AuthUser = { ...member('reviewer'), permissions: [OrbitPermission.MiniappReview] };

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
    name: 'overlay extension',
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

function rowMatches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

function rowTimestamp(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? 0 : parsed;
}

function compareRowValue(a: unknown, b: unknown): number {
  if (a instanceof Date || b instanceof Date) {
    return rowTimestamp(a) - rowTimestamp(b);
  }
  return String(a).localeCompare(String(b));
}

function findOneRow(
  rows: Map<string, Row>,
  opts?: { where?: Record<string, unknown>; order?: Record<string, 'ASC' | 'DESC'> },
): Row | null {
  let matches = [...rows.values()].filter((row) => rowMatches(row, opts?.where ?? {}));
  const orderEntries = Object.entries(opts?.order ?? {});
  if (orderEntries.length > 0) {
    matches = matches.sort((a, b) => {
      for (const [key, direction] of orderEntries) {
        const diff = compareRowValue(a[key], b[key]);
        if (diff !== 0) return direction === 'DESC' ? -diff : diff;
      }
      return 0;
    });
  }
  return matches[0] ?? null;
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

function createAppQueryBuilder(apps: Map<string, Row>) {
  let ownerFilter: string | undefined;
  let publishedOrOwner: string | undefined;
  let visibilityFilter: string | undefined;
  let statusFilter: string | undefined;

  const apply = (sql: string, params?: Record<string, unknown>) => {
    if (sql.includes('a.status = :pub') && typeof params?.ownerId === 'string') {
      publishedOrOwner = params.ownerId;
    } else if (typeof params?.ownerId === 'string' && sql.includes('owner_id')) {
      ownerFilter = params.ownerId;
    }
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
        if (
          publishedOrOwner !== undefined &&
          app.status !== 'published' &&
          app.ownerId !== publishedOrOwner
        ) return false;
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
    if (
      sql.includes("v.channel = 'release' AND v.status = 'pending'") ||
      sql.includes("app_id = :appId AND channel = 'release' AND status = 'pending'")
    ) {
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
    getMany: async () =>
      [...versions.values()]
        .filter(matches)
        .sort((a, b) => {
          const timeDiff = rowTimestamp(b.createdAt) - rowTimestamp(a.createdAt);
          if (timeDiff !== 0) return timeDiff;
          return String(b.id).localeCompare(String(a.id));
        })
        .map((row) => ({ ...row })),
    getOne: async () => {
      const found = [...versions.values()]
        .filter(matches)
        .sort((a, b) => rowTimestamp(b.createdAt) - rowTimestamp(a.createdAt))[0];
      return found ? { ...found } : null;
    },
    getExists: async () => [...versions.values()].some(matches),
  };
  return qb;
}

function createHarness() {
  const apps = new Map<string, Row>();
  const versions = new Map<string, Row>();

  const appRepo = {
    findOne: async (opts?: { where?: Record<string, unknown>; order?: Record<string, 'ASC' | 'DESC'> }) =>
      findOneRow(apps, opts),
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
    createQueryBuilder: () => createAppQueryBuilder(apps),
  };

  const versionRepo = {
    findOne: async (opts?: { where?: Record<string, unknown>; order?: Record<string, 'ASC' | 'DESC'> }) =>
      findOneRow(versions, opts),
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

  return { service, apps, versions };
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

function createEngagement(apps: Map<string, Row>, presence: Row[]): MiniAppsEngagementService {
  const engagement: MiniAppsEngagementService = Object.assign(
    Object.create(MiniAppsEngagementService.prototype),
    {
    readAllPresence: () => presence,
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
      createQueryBuilder: () => createAppQueryBuilder(apps),
    },
    playRepo: { createQueryBuilder: () => createEmptyAggregateBuilder() },
    ratingRepo: { find: async () => [], createQueryBuilder: () => createEmptyAggregateBuilder() },
    },
  );
  return engagement;
}

describe('工坊发布审核矩阵与 visibility 切换', () => {
  it('扩展与小游戏、非 Web 引擎不能 unlisted 团队直发，待审 unlisted 扩展对审核员可见', async () => {
    const { service, apps, versions } = createHarness();

    const overlay = await importGitHub(service, author, 'community-overlay-unlisted', {
      visibility: 'unlisted',
      manifest: makeOverlayManifest('community-overlay-unlisted', ['window.overlay', 'attendance.punch']),
    });
    expect(overlay).toMatchObject({
      status: 'draft',
      visibility: 'unlisted',
      publishMode: 'review',
      pendingVersion: {
        status: 'pending',
        requestedVisibility: 'unlisted',
      },
    });
    expect(overlay.activeVersion).toBeUndefined();

    const minigame = await importGitHub(service, author, 'unlisted-game-matrix', {
      type: 'minigame',
      visibility: 'unlisted',
    });
    expect(minigame).toMatchObject({
      status: 'draft',
      visibility: 'unlisted',
      publishMode: 'review',
      pendingVersion: { status: 'pending' },
    });

    const native = await importGitHub(service, author, 'unlisted-native-matrix', {
      visibility: 'unlisted',
      manifest: { ...makeManifest('unlisted-native-matrix'), engine: 'cocos' },
    });
    expect(native).toMatchObject({
      status: 'draft',
      visibility: 'unlisted',
      publishMode: 'review',
      pendingVersion: { status: 'pending' },
    });

    const tool = await importGitHub(service, author, 'unlisted-tool-direct', {
      visibility: 'unlisted',
    });
    expect(tool).toMatchObject({
      status: 'published',
      visibility: 'unlisted',
      publishMode: 'team_direct',
      pendingVersion: null,
      activeVersion: { status: 'approved' },
    });

    const reviewerQueue = await service.list(reviewer, { pending: true });
    const queuedIds = reviewerQueue.map((item) => item.id);
    expect(queuedIds).toEqual(
      expect.arrayContaining(['community-overlay-unlisted', 'unlisted-game-matrix', 'unlisted-native-matrix']),
    );
    expect(queuedIds).not.toContain('unlisted-tool-direct');

    const visitorQueue = await service.list(visitor, { pending: true });
    expect(visitorQueue.map((item) => item.id)).not.toContain('community-overlay-unlisted');

    const publicCatalog = await service.list(author, {});
    expect(publicCatalog.map((item) => item.id)).not.toContain('community-overlay-unlisted');

    const overlayPendingId = String(overlay.pendingVersion?.id);
    expect(versions.get(overlayPendingId)).toMatchObject({
      status: 'pending',
      requestedVisibility: 'unlisted',
    });
    await service.reviewVersion(reviewer, 'community-overlay-unlisted', overlayPendingId, 'approve');

    const detail = await service.getDetail(visitor, 'community-overlay-unlisted');
    expect(detail).toMatchObject({
      status: 'published',
      visibility: 'unlisted',
      publishMode: 'review',
      activeVersion: { status: 'approved' },
    });
    expect(apps.get('community-overlay-unlisted')).toMatchObject({
      visibility: 'unlisted',
      activeVersionId: overlayPendingId,
    });

    const search = await service.list(author, { q: 'community-overlay-unlisted' });
    expect(search.map((item) => item.id)).not.toContain('community-overlay-unlisted');
    const mine = await service.list(author, { mine: true });
    expect(mine.find((item) => item.id === 'community-overlay-unlisted')).toMatchObject({
      visibility: 'unlisted',
      publishMode: 'review',
    });

    const engagement = createEngagement(apps, [
      {
        userId: author.userId,
        username: author.username,
        displayName: author.displayName,
        avatar: '',
        appId: 'community-overlay-unlisted',
        appName: 'community-overlay-unlisted',
        appType: 'miniapp',
        startedAt: 2,
        expiresAt: Date.now() + 60_000,
      },
      {
        userId: author.userId,
        username: author.username,
        displayName: author.displayName,
        avatar: '',
        appId: 'unlisted-tool-direct',
        appName: 'unlisted-tool-direct',
        appType: 'miniapp',
        startedAt: 1,
        expiresAt: Date.now() + 60_000,
      },
    ]);
    const counts = new Map<string, number>();
    expect(await engagement.listActivePresence(visitor, counts)).toEqual([]);
    expect([...counts]).toEqual([]);
    expect((await engagement.getLeaderboard(visitor, { sort: 'hot' })).items).toEqual([]);
    expect((await engagement.readActiveCounts()).size).toBe(0);
  });

  it('公开 overlay 扩展审核通过后进入公开目录，overlay-release 对任意非官方扩展返回当前 sha', async () => {
    const { service } = createHarness();
    const overlay = await importGitHub(service, author, 'thirdparty-overlay-matrix', {
      visibility: 'public',
      manifest: makeOverlayManifest('thirdparty-overlay-matrix', ['window.overlay', 'events.bot']),
    });
    const pendingId = String(overlay.pendingVersion?.id);
    expect(overlay).toMatchObject({
      status: 'draft',
      visibility: 'public',
      publishMode: 'review',
      pendingVersion: { status: 'pending', requestedVisibility: 'public' },
    });

    const controller = new MiniAppsController(
      service,
      Object.assign(Object.create(MiniAppsEngagementService.prototype), {}),
    );
    expect(await controller.overlayRelease(author, 'thirdparty-overlay-matrix')).toEqual({ sha256: null });

    await service.reviewVersion(reviewer, 'thirdparty-overlay-matrix', pendingId, 'approve');
    const catalog = await service.list(visitor, {});
    expect(catalog.map((item) => item.id)).toContain('thirdparty-overlay-matrix');
    expect(await controller.overlayRelease(visitor, 'thirdparty-overlay-matrix')).toEqual({ sha256: GH_SHA });
  });

  it('unlisted→public 切换在待审期间不提前公开，approve 后生效，reject 保持 unlisted', async () => {
    const { service, apps } = createHarness();
    const id = 'switch-unlisted-to-public';
    const initial = await importGitHub(service, author, id, { visibility: 'unlisted' });
    expect(initial).toMatchObject({
      status: 'published',
      visibility: 'unlisted',
      publishMode: 'team_direct',
      activeVersion: { status: 'approved' },
    });
    const initialActiveId = initial.activeVersion?.id;

    const next = await importGitHub(service, author, id, {
      visibility: 'public',
      manifest: { ...makeManifest(id), version: '2.0.0' },
    });
    const pendingId = String(next.pendingVersion?.id);
    expect(next).toMatchObject({
      visibility: 'unlisted',
      publishMode: 'review',
      pendingVersion: {
        status: 'pending',
        version: '2.0.0',
        requestedVisibility: 'public',
      },
      activeVersion: { id: initialActiveId, version: '1.0.0', status: 'approved' },
    });
    expect(apps.get(id)).toMatchObject({ visibility: 'unlisted', activeVersionId: initialActiveId });
    expect((await service.list(author, {})).map((item) => item.id)).not.toContain(id);
    expect((await service.list(reviewer, { pending: true })).map((item) => item.id)).toContain(id);
    const ownerDetail = await service.getDetail(author, id);
    expect(ownerDetail.pendingVersion?.requestedVisibility).toBe('public');

    await service.reviewVersion(reviewer, id, pendingId, 'reject');
    expect(apps.get(id)).toMatchObject({ visibility: 'unlisted', activeVersionId: initialActiveId });
    expect((await service.list(visitor, {})).map((item) => item.id)).not.toContain(id);

    const retry = await importGitHub(service, author, id, {
      visibility: 'public',
      manifest: { ...makeManifest(id), version: '3.0.0' },
    });
    const retryId = String(retry.pendingVersion?.id);
    expect(retry.visibility).toBe('unlisted');
    await service.reviewVersion(reviewer, id, retryId, 'approve');
    expect(apps.get(id)).toMatchObject({ visibility: 'public' });
    const published = await service.getDetail(visitor, id);
    expect(published).toMatchObject({
      visibility: 'public',
      status: 'published',
      activeVersion: { version: '3.0.0', status: 'approved' },
    });
    expect((await service.list(visitor, {})).map((item) => item.id)).toContain(id);
  });

  it('public→unlisted 切换在待审期间不提前隐藏，reject/withdraw 保持公开，approve 后隐藏', async () => {
    const { service, apps } = createHarness();
    const id = 'switch-public-to-unlisted';
    const initial = await importGitHub(service, author, id, {
      type: 'minigame',
      visibility: 'public',
    });
    await service.reviewVersion(reviewer, id, String(initial.pendingVersion?.id), 'approve');
    expect((await service.list(visitor, {})).map((item) => item.id)).toContain(id);

    const next = await importGitHub(service, author, id, {
      type: 'minigame',
      visibility: 'unlisted',
      manifest: { ...makeManifest(id, 'minigame'), version: '2.0.0' },
    });
    const rejectedId = String(next.pendingVersion?.id);
    expect(next).toMatchObject({
      visibility: 'public',
      publishMode: 'review',
      pendingVersion: {
        status: 'pending',
        version: '2.0.0',
        requestedVisibility: 'unlisted',
      },
      activeVersion: { version: '1.0.0', status: 'approved' },
    });
    expect(apps.get(id)).toMatchObject({ visibility: 'public' });
    expect((await service.list(visitor, {})).map((item) => item.id)).toContain(id);

    await service.reviewVersion(reviewer, id, rejectedId, 'reject');
    expect(apps.get(id)).toMatchObject({ visibility: 'public' });
    expect((await service.list(visitor, {})).map((item) => item.id)).toContain(id);

    const withdrawn = await importGitHub(service, author, id, {
      type: 'minigame',
      visibility: 'unlisted',
      manifest: { ...makeManifest(id, 'minigame'), version: '3.0.0' },
    });
    await service.withdrawVersion(author, id, String(withdrawn.pendingVersion?.id));
    expect(apps.get(id)).toMatchObject({ visibility: 'public' });
    expect((await service.list(visitor, {})).map((item) => item.id)).toContain(id);

    const approved = await importGitHub(service, author, id, {
      type: 'minigame',
      visibility: 'unlisted',
      manifest: { ...makeManifest(id, 'minigame'), version: '4.0.0' },
    });
    const approvedId = String(approved.pendingVersion?.id);
    expect(approved.visibility).toBe('public');
    await service.reviewVersion(reviewer, id, approvedId, 'approve');
    expect(apps.get(id)).toMatchObject({ visibility: 'unlisted' });
    expect((await service.list(visitor, {})).map((item) => item.id)).not.toContain(id);
    expect((await service.list(author, { mine: true })).find((item) => item.id === id)).toMatchObject({
      visibility: 'unlisted',
      activeVersion: { version: '4.0.0', status: 'approved' },
    });
    const hiddenDetail = await service.getDetail(visitor, id);
    expect(hiddenDetail).toMatchObject({
      visibility: 'unlisted',
      activeVersion: { version: '4.0.0', status: 'approved' },
    });
  });
});
