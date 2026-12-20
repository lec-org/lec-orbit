import { NotificationKind } from '../../common/business-enums.js';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, type EntityManager } from 'typeorm';
import { hasAnyPermission, hasPermission, OrbitPermission, type AuthUser } from '../auth/auth.types.js';
import { FunctionsService } from '../functions/functions.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { RosterService } from '../roster/roster.service.js';
import { S3StorageService } from '../storage/s3-storage.service.js';
import { MiniAppEntity } from './entities/mini-app.entity.js';
import { MiniAppVersionEntity } from './entities/mini-app-version.entity.js';
import { MiniAppKvEntity } from './entities/mini-app-kv.entity.js';
import { MiniAppsEngagementService } from './miniapps-engagement.service.js';
import {
  isAllowedGitHubReleaseUrl,
  MINIAPP_MAX_BUNDLE_BYTES,
  normalizeAndValidateManifest,
  validateRawFunctionFiles,
  validateZipBundle,
  type ExtractedFunctionBundle,
  type MiniAppManifest,
  type RawFunctionFileInput,
} from './miniapp-validator.util.js';
import type { MiniAppsService } from './miniapps.service.js';

const KV_MAX_VALUE_BYTES = 64 * 1024;
const KV_MAX_TOTAL_BYTES = 1024 * 1024;
const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;
const REVIEW_CLOSED = '该版本已不在待审核队列中，请刷新工坊';
const REVIEW_PENDING = '该作品已有待审核版本，请先撤回该版本';
const GITHUB_MIRROR_MAX_BYTES = 500 * 1024 * 1024;
const GITHUB_MIRROR_DOWNLOAD_TIMEOUT_MS = 600_000;
const GITHUB_MIRROR_IDLE_TIMEOUT_MS = 45_000;
const GITHUB_MIRROR_UPLOAD_TIMEOUT_MS = 300_000;
const GITHUB_MIRROR_MAX_CONCURRENCY = 2;
const GITHUB_MIRROR_MAX_QUEUE_SIZE = 64;
const GITHUB_MIRROR_SHUTDOWN_WAIT_MS = 3_000;
const GITHUB_MIRROR_MAX_REDIRECTS = 5;
const GITHUB_MIRROR_KEY_PREFIX = 'miniapps/gh-cache/';
const GITHUB_MIRROR_TRANSIENT_COOLDOWN_MS = 5 * 60 * 1000;
const GITHUB_MIRROR_PERMANENT_COOLDOWN_MS = 60 * 60 * 1000;

class GitHubMirrorPermanentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitHubMirrorPermanentError';
  }
}

export interface MiniAppVersionDTO {
  id: string;
  appId: string;
  version: string;
  channel: string;
  status: string;
  sourceType: string;
  bundleUrl: string;
  mirrorBundleUrl?: string;
  bundleSha256: string;
  bundleSize: number;
  iconUrl?: string;
  manifest: Record<string, unknown>;
  changelog: string;
  uploaderId: string;
  reviewerId?: string;
  reviewNote?: string;
  createdAt: string;
  reviewedAt?: string;
}

export interface MiniAppCatalogDTO {
  id: string;
  name: string;
  type: string;
  engine: string;
  description: string;
  iconUrl: string;
  tags: string[];
  ownerId: string;
  ownerName: string;
  ownerAvatar: string;
  status: string;
  featuredRank: number;
  playCount: number;
  uniquePlayers?: number;
  avgRating?: number | null;
  ratingCount?: number;
  myRatingChances?: number;
  myRatingScore?: number | null;
  activePlayerCount?: number;
  activeVersion?: MiniAppVersionDTO;
  latestVersion?: MiniAppVersionDTO;
  pendingVersion: MiniAppVersionDTO | null;
  recoveryVersion?: MiniAppVersionDTO;
  canDeleteGame?: boolean;
  createdAt: string;
  updatedAt: string;
}

type ResolveMirrorUrl = (v: MiniAppVersionEntity) => string | undefined;

function toVersionDTO(
  v: MiniAppVersionEntity,
  resolveMirrorUrl?: ResolveMirrorUrl,
): MiniAppVersionDTO {
  const mirrorBundleUrl = resolveMirrorUrl?.(v);
  return {
    id: v.id,
    appId: v.appId,
    version: v.version,
    channel: v.channel,
    status: v.status,
    sourceType: v.sourceType,
    bundleUrl: v.bundleUrl,
    ...(mirrorBundleUrl ? { mirrorBundleUrl } : {}),
    bundleSha256: v.bundleSha256,
    bundleSize: Number(v.bundleSize ?? 0),
    iconUrl: v.iconUrl ?? undefined,
    manifest: v.manifestJson ?? {},
    changelog: v.changelog,
    uploaderId: v.uploaderId,
    reviewerId: v.reviewerId ?? undefined,
    reviewNote: v.reviewNote ?? undefined,
    createdAt: new Date(v.createdAt).toISOString(),
    reviewedAt: v.reviewedAt ? new Date(v.reviewedAt).toISOString() : undefined,
  };
}

function isPendingRelease(version: MiniAppVersionEntity): boolean {
  return version.channel === 'release' && version.status === 'pending';
}

function canViewPrivateApps(user: AuthUser): boolean {
  return hasAnyPermission(user, [OrbitPermission.MiniappReview, OrbitPermission.MiniappManage]);
}

function canDeleteGame(user: AuthUser, app: MiniAppEntity): boolean {
  return app.ownerId === user.userId || (!user.isTestAccount && hasPermission(user, OrbitPermission.MiniappManage));
}

function isDeletableGame(app: MiniAppEntity): boolean {
  return app.type === 'minigame' &&
    (app.status === 'suspended' || (app.status === 'draft' && !app.activeVersionId));
}

function versionMetadata(app: MiniAppEntity, version?: MiniAppVersionEntity) {
  const manifest = version?.manifestJson;
  const valid = manifest?.id === app.id && typeof manifest.name === 'string' && manifest.name !== '';
  const resolveTagsJson = () => {
    if (valid) {
      if (Array.isArray(manifest.tags)) {
        return manifest.tags.filter((tag): tag is string => typeof tag === 'string');
      }
      return [];
    }
    if (Array.isArray(app.tagsJson)) {
      return app.tagsJson;
    }
    return [];
  };
  const resolveDescription = () => {
    if (valid) {
      if (typeof manifest.description === 'string') {
        return manifest.description;
      }
      return '';
    }
    return app.description;
  };
  return {
    name: valid ? manifest.name as string : app.name,
    type: valid && typeof manifest.type === 'string' ? manifest.type : app.type,
    engine: valid && typeof manifest.engine === 'string' ? manifest.engine : app.engine,
    description: resolveDescription(),
    tagsJson: resolveTagsJson(),
    iconUrl: version?.iconUrl ?? app.iconUrl,
  };
}

function toCatalogDTO(
  a: MiniAppEntity,
  active?: MiniAppVersionEntity,
  latest?: MiniAppVersionEntity,
  pending?: MiniAppVersionEntity,
  recovery?: MiniAppVersionEntity,
  resolveMirrorUrl?: ResolveMirrorUrl,
): MiniAppCatalogDTO {
  const metadata = versionMetadata(a, active);
  return {
    id: a.id,
    name: metadata.name,
    type: metadata.type,
    engine: metadata.engine,
    description: metadata.description,
    iconUrl: metadata.iconUrl,
    tags: metadata.tagsJson,
    ownerId: a.ownerId,
    ownerName: a.ownerName,
    ownerAvatar: a.ownerAvatar,
    status: a.status,
    featuredRank: Number(a.featuredRank ?? 0),
    playCount: Number(a.playCount ?? 0),
    activeVersion: active ? toVersionDTO(active, resolveMirrorUrl) : undefined,
    latestVersion: latest ? toVersionDTO(latest, resolveMirrorUrl) : undefined,
    pendingVersion: pending ? toVersionDTO(pending, resolveMirrorUrl) : null,
    recoveryVersion: recovery ? toVersionDTO(recovery, resolveMirrorUrl) : undefined,
    createdAt: new Date(a.createdAt).toISOString(),
    updatedAt: new Date(a.updatedAt).toISOString(),
  };
}


export async function miniAppsService_mirrorGitHubVersion(this: MiniAppsService, versionId: string): Promise<void> {
    if (!this.isMirrorStorageReady() || this.mirrorAbortController.signal.aborted) {
      return;
    }
    const ver = await this.versionRepo.findOne({ where: { id: versionId } });
    if (!ver || !this.isEligibleForPublicMirror(ver)) {
      return;
    }
    const app = await this.appRepo.findOne({ where: { id: ver.appId } });
    if (!app || app.status === 'deleted') {
      return;
    }
    // 受控测试账号的作品与上传版本禁止回源写入公开桶
    const ownerIsTest = await this.roster.isUserTestAccount(app.ownerId).catch(() => true);
    const uploaderIsTest =
      ver.uploaderId !== app.ownerId
        ? await this.roster.isUserTestAccount(ver.uploaderId).catch(() => true)
        : ownerIsTest;
    if (ownerIsTest || uploaderIsTest) {
      return;
    }
    if (!isAllowedGitHubReleaseUrl(ver.bundleUrl)) {
      this.setMirrorCooldown(versionId, GITHUB_MIRROR_PERMANENT_COOLDOWN_MS);
      return;
    }
    const expectedSha = ver.bundleSha256.trim().toLowerCase();
    if (!SHA256_HEX_RE.test(expectedSha)) {
      this.setMirrorCooldown(versionId, GITHUB_MIRROR_PERMANENT_COOLDOWN_MS);
      return;
    }

    // 下载阶段超时（含单块空闲超时）与 S3 上传超时分离，避免慢速下载吞噬上传窗口或半连接挂死
    const idleAbortController = new AbortController();
    const downloadTimeoutSignal = AbortSignal.timeout(GITHUB_MIRROR_DOWNLOAD_TIMEOUT_MS);
    const downloadSignal = AbortSignal.any([
      this.mirrorAbortController.signal,
      downloadTimeoutSignal,
      idleAbortController.signal,
    ]);
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const clearIdleTimer = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = undefined;
      }
    };
    const resetIdleTimer = () => {
      clearIdleTimer();
      idleTimer = setTimeout(() => {
        idleAbortController.abort(new Error('GitHub 下载流空闲超时'));
      }, this.mirrorIdleTimeoutMs);
    };

    const tmpPath = path.join(os.tmpdir(), `orbit-gh-mirror-${ver.id}-${randomUUID()}.zip.tmp`);

    try {
      resetIdleTimer();
      const resp = await this.fetchGitHubBundleResponse(ver.bundleUrl, downloadSignal);
      const declaredLength = Number(resp.headers.get('content-length'));
      if (Number.isFinite(declaredLength) && declaredLength > GITHUB_MIRROR_MAX_BYTES) {
        await resp.body?.cancel().catch(() => undefined);
        throw new GitHubMirrorPermanentError(
          `GitHub 大包声明体积超限（${declaredLength} bytes > 500 MB）`,
        );
      }

      const hash = createHash('sha256');
      let totalBytes = 0;
      const source = Readable.fromWeb(resp.body as NodeReadableStream<Uint8Array>);
      resetIdleTimer();
      await pipeline(
        source,
        async function* (chunks: AsyncIterable<Buffer>) {
          for await (const chunk of chunks) {
            resetIdleTimer();
            downloadSignal.throwIfAborted();
            totalBytes += chunk.length;
            if (totalBytes > GITHUB_MIRROR_MAX_BYTES) {
              throw new GitHubMirrorPermanentError('GitHub 大包流式下载超出 500 MB 上限');
            }
            hash.update(chunk);
            yield chunk;
          }
        },
        fs.createWriteStream(tmpPath),
        { signal: downloadSignal },
      );
      clearIdleTimer();

      if (totalBytes <= 0) {
        throw new GitHubMirrorPermanentError('GitHub 大包内容为空');
      }

      const actualSha256 = hash.digest('hex').toLowerCase();
      if (actualSha256 !== expectedSha) {
        this.logger.warn(
          `GitHub 大包回源 SHA256 校验失败（app=${ver.appId}, ver=${ver.id}, expected=${expectedSha}, actual=${actualSha256}），已丢弃临时文件`,
        );
        this.setMirrorCooldown(versionId, GITHUB_MIRROR_PERMANENT_COOLDOWN_MS);
        return;
      }

      const uploadSignal = AbortSignal.any([
        this.mirrorAbortController.signal,
        AbortSignal.timeout(GITHUB_MIRROR_UPLOAD_TIMEOUT_MS),
      ]);
      const cacheKey = `${GITHUB_MIRROR_KEY_PREFIX}${ver.appId}/${expectedSha.slice(0, 16)}.zip`;
      await this.s3.putPublicFileStream(cacheKey, tmpPath, totalBytes, actualSha256, 'application/zip', uploadSignal);

      // 持有 app 悲观锁复核应用未删除且版本仍为有效状态，防止与删除/撤回/驳回竞态留下孤儿对象
      let committed = false;
      let shouldDeleteUploadedKey = false;
      try {
        const txResult = await this.dataSource.transaction(async (manager) => {
          const lockedApp = await manager.findOne(MiniAppEntity, {
            where: { id: ver.appId },
            lock: { mode: 'pessimistic_write' },
          });
          const versionsRepo = manager.getRepository(MiniAppVersionEntity);
          const latestVer = await versionsRepo.findOneBy({ id: ver.id, appId: ver.appId });
          const appAlive = Boolean(lockedApp && lockedApp.status !== 'deleted');
          const verStillValid = Boolean(
            latestVer &&
            latestVer.sourceType === 'github' &&
            latestVer.channel !== 'preview' &&
            (latestVer.status === 'approved' || latestVer.status === 'pending'),
          );
          if (!appAlive || !verStillValid) {
            const allGh = await versionsRepo.find({ where: { appId: ver.appId, sourceType: 'github' } });
            const referencedElsewhere = allGh.some((v) => v.id !== ver.id && v.bundleKey === cacheKey);
            return { committed: false, referencedElsewhere };
          }
          const updateFields: { bundleKey: string; bundleSize?: string } = { bundleKey: cacheKey };
          if (!latestVer!.bundleSize || Number(latestVer!.bundleSize) === 0) {
            updateFields.bundleSize = String(totalBytes);
          }
          await versionsRepo.update({ id: ver.id }, updateFields);
          return { committed: true, referencedElsewhere: true };
        });
        committed = txResult.committed;
        shouldDeleteUploadedKey = !txResult.committed && !txResult.referencedElsewhere;
      } catch (dbError) {
        const allGh = await this.versionRepo
          .find({ where: { appId: ver.appId, sourceType: 'github' } })
          .catch(() => null);
        // 仅在数据库明确返回且确认无任何存活版本引用该 cacheKey 时才删除，防止 DB 瞬时异常误删同 SHA256 共享对象
        if (
          allGh !== null &&
          !allGh.some((v) => v.bundleKey === cacheKey) &&
          typeof this.s3.deletePublicObject === 'function'
        ) {
          await this.s3.deletePublicObject(cacheKey);
        }
        throw dbError;
      }

      if (shouldDeleteUploadedKey && typeof this.s3.deletePublicObject === 'function') {
        await this.s3.deletePublicObject(cacheKey);
      }
      if (!committed) {
        return;
      }

      this.mirrorCooldownUntil.delete(versionId);
      await this.cleanupStaleGitHubMirrors(ver.appId);
    } catch (error) {
      if (this.mirrorAbortController.signal.aborted) {
        return;
      }
      const cooldownMs = error instanceof GitHubMirrorPermanentError
        ? GITHUB_MIRROR_PERMANENT_COOLDOWN_MS
        : GITHUB_MIRROR_TRANSIENT_COOLDOWN_MS;
      this.setMirrorCooldown(versionId, cooldownMs);
      this.logger.warn(
        `GitHub 大包回源镜像失败（app=${ver.appId}, ver=${ver.id}）：${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearIdleTimer();
      await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
    }
  }
export async function miniAppsService_list(this: MiniAppsService, user: AuthUser, query: { type?: string; engine?: string; q?: string; mine?: boolean; pending?: boolean }, sharedCounts?: Promise<Map<string, number>>): Promise<MiniAppCatalogDTO[]> {
    const qb = this.appRepo.createQueryBuilder('a').where('a.status <> :deleted', { deleted: 'deleted' });
    // 单向可见：正式成员（含正式队长）在工坊目录与待审核队列中均不看到测试账号名下作品
    if (!user.isTestAccount) {
      qb.andWhere(
        `NOT EXISTS (
           SELECT 1 FROM orbit_members om
           WHERE om.user_id = a.owner_id AND om.is_test_account = TRUE
         )`,
      );
    }
    const keyword = query.q?.trim();
    const filterType = query.type === 'miniapp' || query.type === 'minigame';
    const filterEngine = Boolean(query.engine && query.engine !== 'all');
    if (filterType || filterEngine || keyword) {
      qb.leftJoin(MiniAppVersionEntity, 'active', `active.id = a.active_version_id
        AND active.app_id = a.id AND active.manifest_json->>'id' = a.id
        AND active.manifest_json->>'name' <> ''`);
    }

    if (filterType) {
      qb.andWhere("COALESCE(active.manifest_json->>'type', a.type) = :type", { type: query.type });
    }
    if (filterEngine) {
      qb.andWhere("COALESCE(active.manifest_json->>'engine', a.engine) = :engine", { engine: query.engine });
    }
    if (keyword) {
      qb.andWhere(`(COALESCE(active.manifest_json->>'name', a.name) ILIKE :like
        OR (CASE WHEN active.id IS NULL THEN a.description ELSE active.manifest_json->>'description' END) ILIKE :like
        OR a.id ILIKE :like)`, {
        like: `%${keyword}%`,
      });
    }

    const canViewAll = canViewPrivateApps(user);
    if (query.mine) {
      qb.andWhere('a.owner_id = :ownerId', { ownerId: user.userId });
    } else if (!canViewAll) {
      qb.andWhere('(a.status = :pub OR a.owner_id = :ownerId)', {
        pub: 'published',
        ownerId: user.userId,
      });
    }

    const apps = await qb
      .orderBy('a.featured_rank', 'DESC')
      .addOrderBy('a.play_count', 'DESC')
      .addOrderBy('a.updated_at', 'DESC')
      .getMany();

    if (apps.length === 0) return [];
    const activeIds = [...new Set(apps.map(a => a.activeVersionId).filter((id): id is string => Boolean(id)))];
    const activeClause = activeIds.length ? ' OR (v.app_id IN (:...ids) AND v.id IN (:...activeIds))' : '';

    const versions = await this.versionRepo
      .createQueryBuilder('v')
      // 窗口内仅排序标识和状态，数据库最多为每项返回四条完整版本。
      .where(`v.id IN (
        SELECT id FROM (
          SELECT id, channel, status,
            ROW_NUMBER() OVER (PARTITION BY app_id ORDER BY created_at DESC, id DESC) AS latest_rank,
            ROW_NUMBER() OVER (PARTITION BY app_id, channel, status ORDER BY created_at DESC, id DESC) AS status_rank,
            MAX(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) OVER (
              PARTITION BY app_id ORDER BY created_at DESC, id DESC ROWS UNBOUNDED PRECEDING
            ) AS seen_approved
          FROM mini_app_versions WHERE app_id IN (:...ids)
        ) ranked
        WHERE latest_rank = 1 OR (channel = 'release' AND status_rank = 1
          AND (status = 'withdrawn' OR (status = 'pending' AND seen_approved = 0)))
      )${activeClause}`, {
        ids: apps.map(a => a.id), ...(activeIds.length ? { activeIds } : {}),
      })
      .orderBy('v.created_at', 'DESC')
      .addOrderBy('v.id', 'DESC')
      .getMany();

    const versionById = new Map<string, MiniAppVersionEntity>();
    const latestByApp = new Map<string, MiniAppVersionEntity>();
    const pendingByApp = new Map<string, MiniAppVersionEntity>();
    const withdrawnByApp = new Map<string, MiniAppVersionEntity>();
    const approvedSeen = new Set<string>();

    for (const v of versions) {
      versionById.set(v.id, v);
      if (!latestByApp.has(v.appId)) latestByApp.set(v.appId, v);
      if (v.status === 'approved') approvedSeen.add(v.appId);
      if (isPendingRelease(v) && !approvedSeen.has(v.appId) && !pendingByApp.has(v.appId)) pendingByApp.set(v.appId, v);
      if (v.channel === 'release' && v.status === 'withdrawn' && !withdrawnByApp.has(v.appId)) {
        withdrawnByApp.set(v.appId, v);
      }
    }

    const items: MiniAppCatalogDTO[] = [];
    for (const a of apps) {
      const isOwner = a.ownerId === user.userId;
      const canSeePrivate = canViewAll || isOwner;
      const pending = canSeePrivate ? pendingByApp.get(a.id) : undefined;
      if (query.pending && !pending) continue;
      const active = a.activeVersionId ? versionById.get(a.activeVersionId) : undefined;
      const hitLatest = latestByApp.get(a.id);
      const latest =
        hitLatest && (canSeePrivate || hitLatest.status === 'approved')
          ? hitLatest
          : undefined;
      const withdrawn = withdrawnByApp.get(a.id);
      let recovery: MiniAppVersionEntity | undefined;
      if (isOwner && !pending) {
        if (withdrawn && (!active || withdrawn.createdAt > active.createdAt)) recovery = withdrawn;
        else if (a.status === 'suspended' && active?.status === 'approved') recovery = active;
      }
      const item = toCatalogDTO(
        a,
        active,
        latest,
        pending,
        recovery,
        (v) => this.resolveMirrorBundleUrl(v),
      );
      if (!user.isTestAccount) {
        this.scheduleMirrorCandidates([active, latest, pending]);
      }
      if (!pending && isDeletableGame(a) && canDeleteGame(user, a)) item.canDeleteGame = true;
      items.push(item);
    }

    if (this.engagementService && items.length > 0) {
      const summaries = await this.engagementService
        .getCatalogSummaries(
          user.userId,
          items.map((item) => item.id),
          sharedCounts,
        )
        .catch(() => null);
      if (summaries) {
        for (const item of items) {
          const s = summaries.get(item.id);
          if (!s) continue;
          item.uniquePlayers = s.uniquePlayers;
          item.avgRating = s.avgRating;
          item.ratingCount = s.ratingCount;
          item.myRatingChances = item.ownerId === user.userId ? 0 : s.myRatingChances;
          item.myRatingScore = s.myRatingScore;
          item.activePlayerCount = s.activePlayerCount;
        }
      }
    }

    return items;
  }
export async function miniAppsService_persistVersion(this: MiniAppsService, user: AuthUser, input: {
      targetAppId?: string;
      manifest: MiniAppManifest;
      iconUrl: string;
      sourceType: string;
      bundleUrl: string;
      bundleKey: string;
      bundleSha256: string;
      bundleSize: number;
      channel: string;
      changelog: string;
      directPublish: boolean;
      functionBundle?: ExtractedFunctionBundle;
    }): Promise<MiniAppCatalogDTO> {
    const verId = randomUUID();
    const status = input.directPublish ? 'approved' : 'pending';

    const { savedApp, savedVer, active } = await this.dataSource.transaction(async (manager) => {
      let app = await manager.findOne(MiniAppEntity, {
        where: { id: input.manifest.id }, lock: { mode: 'pessimistic_write' },
      });
      this.assertUploadOwner(user, app, input.targetAppId);
      const versions = manager.getRepository(MiniAppVersionEntity);
      if (input.targetAppId) await this.assertQueueEmpty(versions, input.targetAppId);
      const now = await this.submissionTime(manager, input.manifest.id);
      const iconUrl = input.iconUrl || app?.iconUrl || '';
      if (!app) {
        app = manager.create(MiniAppEntity, {
          id: input.manifest.id,
          name: input.manifest.name,
          type: input.manifest.type,
          engine: input.manifest.engine,
          description: input.manifest.description,
          iconUrl,
          tagsJson: input.manifest.tags,
          ownerId: user.userId,
          ownerName: user.displayName,
          ownerAvatar: user.avatar,
          status: input.directPublish ? 'published' : 'draft',
          activeVersionId: input.directPublish ? verId : null,
          featuredRank: 0,
          playCount: '0',
          createdAt: now,
          updatedAt: now,
        });
        await manager.insert(MiniAppEntity, app);
      } else if (app.status === 'deleted' || input.directPublish || (!app.activeVersionId && app.status !== 'published')) {
        if (!app.activeVersionId || input.directPublish) {
          app.name = input.manifest.name;
          app.type = input.manifest.type;
          app.engine = input.manifest.engine;
          app.description = input.manifest.description;
          app.tagsJson = input.manifest.tags;
          app.iconUrl = iconUrl;
        }
        if (app.status === 'deleted') app.status = app.activeVersionId ? 'suspended' : 'draft';
        if (input.directPublish) {
          app.status = 'published';
          app.activeVersionId = verId;
        }
        app.updatedAt = now;
        await manager.save(MiniAppEntity, app);
      }

      const ver = manager.create(MiniAppVersionEntity, {
        id: verId,
        appId: input.manifest.id,
        version: input.manifest.version,
        channel: input.channel,
        status,
        sourceType: input.sourceType,
        bundleUrl: input.bundleUrl,
        bundleKey: input.bundleKey,
        bundleSha256: input.bundleSha256,
        bundleSize: String(input.bundleSize),
        iconUrl,
        manifestJson: input.manifest as unknown as Record<string, unknown>,
        changelog: input.changelog,
        uploaderId: user.userId,
        reviewerId: input.directPublish ? user.userId : null,
        reviewNote: null,
        createdAt: now,
        reviewedAt: input.directPublish ? now : null,
      });
      await manager.save(MiniAppVersionEntity, ver);
      if (input.functionBundle && this.functionsService) {
        await this.functionsService.saveVersionBundleTx(
          manager,
          ver.id,
          ver.appId,
          ver.version,
          input.functionBundle,
          now,
        );
      }
      if (input.directPublish) await this.supersedeEarlierReleases(manager, ver);

      const resolveActive = async () => {
        if (input.directPublish) {
          return ver;
        }
        if (app.activeVersionId) {
          return await versions.findOneBy({ id: app.activeVersionId, appId: app.id, status: 'approved' });
        }
        return null;
      };
      const active = await resolveActive();
      return { savedApp: app, savedVer: ver, active };
    });

    const pending = isPendingRelease(savedVer) ? savedVer : undefined;
    if (pending) await this.notifyPending(user, savedApp, pending);
    if (!user.isTestAccount && this.isEligibleForPublicMirror(savedVer)) {
      this.scheduleGitHubMirror(savedVer.id);
    }

    return toCatalogDTO(
      savedApp,
      active ?? undefined,
      savedVer,
      pending,
      undefined,
      (v) => this.resolveMirrorBundleUrl(v),
    );
  }
export async function miniAppsService_importFromGitHub(this: MiniAppsService, user: AuthUser, input: {
      targetAppId?: string;
      bundleUrl: string;
      bundleSha256: string;
      bundleSize?: number;
      iconUrl?: string;
      channel?: string;
      changelog?: string;
      directPublish?: boolean;
      manifest: Partial<MiniAppManifest>;
      functionFiles?: RawFunctionFileInput[];
    }): Promise<MiniAppCatalogDTO> {
    if (!isAllowedGitHubReleaseUrl(input.bundleUrl)) {
      throw new BadRequestException(
        '仅允许导入来自 https://github.com 或 githubusercontent.com 的 Releases ZIP 链接',
      );
    }
    const sha = input.bundleSha256.trim().toLowerCase();
    if (!SHA256_HEX_RE.test(sha)) {
      throw new BadRequestException('请提供 64 位十六进制 SHA256 校验值以确保完整性');
    }

    const cleanIconUrl = input.iconUrl?.trim() || '';
    if (cleanIconUrl) {
      let parsedIcon: URL;
      try {
        parsedIcon = new URL(cleanIconUrl);
      } catch {
        throw new BadRequestException('图标链接格式无效，仅允许合法的 https:// 地址');
      }
      if (parsedIcon.protocol !== 'https:') {
        throw new BadRequestException('图标链接仅允许使用 https:// 协议');
      }
    }

    let manifest: MiniAppManifest;
    try {
      manifest = normalizeAndValidateManifest(input.manifest);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Manifest 非法');
    }

    this.assertOfficialAppUploader(user, manifest.id);
    const targetAppId = input.targetAppId?.trim();
    if (targetAppId && targetAppId !== manifest.id) {
      throw new BadRequestException('清单内的作品 ID 必须与当前作品一致');
    }

    let functionBundle: ExtractedFunctionBundle | undefined;
    const rawFnFiles = input.functionFiles ?? [];
    if (manifest.functions) {
      if (rawFnFiles.length === 0) {
        throw new BadRequestException(
          `manifest.functions 已声明，请随表单附带 ${manifest.functions.dir}/ 云函数源码文件`,
        );
      }
      try {
        functionBundle = validateRawFunctionFiles(manifest, rawFnFiles);
      } catch (err) {
        throw new BadRequestException(err instanceof Error ? err.message : '云函数校验失败');
      }
    } else if (rawFnFiles.length > 0) {
      throw new BadRequestException(
        '已上传云函数源码文件，请先在 orbit.manifest.json 中声明 functions 配置与 cloud.functions 权限',
      );
    }

    return this.persistVersion(user, {
      manifest,
      targetAppId,
      iconUrl: cleanIconUrl,
      sourceType: 'github',
      bundleUrl: input.bundleUrl.trim(),
      bundleKey: '',
      bundleSha256: sha,
      bundleSize: input.bundleSize ?? 0,
      channel: targetAppId || input.channel?.trim() === 'release' ? 'release' : 'preview',
      changelog: (input.changelog ?? '').trim(),
      directPublish: Boolean(!targetAppId && hasPermission(user, OrbitPermission.MiniappReview) && input.directPublish),
      functionBundle,
    });
  }
