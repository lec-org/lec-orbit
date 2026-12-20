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
import { miniAppsService_mirrorGitHubVersion, miniAppsService_list, miniAppsService_persistVersion, miniAppsService_importFromGitHub } from './miniAppsServiceMethods.js';
import { miniAppsService_uploadBundle, miniAppsService_reviewVersion, miniAppsService_cleanupStaleGitHubMirrors, miniAppsService_getDetail } from './miniAppsServiceMethods2.js';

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

@Injectable()
export class MiniAppsService implements OnModuleDestroy {
  readonly logger = new Logger(MiniAppsService.name);
  readonly inflightMirrors = new Set<string>();
  readonly queuedMirrors: string[] = [];
  readonly mirrorCooldownUntil = new Map<string, number>();
  readonly mirrorTasks = new Map<string, Promise<void>>();
  readonly mirrorAbortController = new AbortController();
  activeMirrorCount = 0;
  mirrorIdleTimeoutMs = GITHUB_MIRROR_IDLE_TIMEOUT_MS;
  mirrorShutdownWaitMs = GITHUB_MIRROR_SHUTDOWN_WAIT_MS;

  constructor(
    readonly dataSource: DataSource,
    @InjectRepository(MiniAppEntity)
    readonly appRepo: Repository<MiniAppEntity>,
    @InjectRepository(MiniAppVersionEntity)
    readonly versionRepo: Repository<MiniAppVersionEntity>,
    @InjectRepository(MiniAppKvEntity)
    readonly kvRepo: Repository<MiniAppKvEntity>,
    readonly s3: S3StorageService,
    readonly roster: RosterService,
    readonly notifications: NotificationsService,
    readonly functionsService?: FunctionsService,
    readonly engagementService?: MiniAppsEngagementService,
  ) {}

  async onModuleDestroy(): Promise<void> {
    this.queuedMirrors.length = 0;
    this.mirrorAbortController.abort();
    const tasks = [...this.mirrorTasks.values()];
    if (tasks.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(tasks),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.mirrorShutdownWaitMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  pruneExpiredMirrorCooldowns(now = Date.now()): void {
    for (const [key, expiresAt] of this.mirrorCooldownUntil) {
      if (expiresAt <= now) {
        this.mirrorCooldownUntil.delete(key);
      }
    }
  }

  setMirrorCooldown(versionId: string, durationMs: number): void {
    const now = Date.now();
    this.pruneExpiredMirrorCooldowns(now);
    this.mirrorCooldownUntil.set(versionId, now + durationMs);
  }

  isEligibleForPublicMirror(
    version: MiniAppVersionEntity | null | undefined,
  ): boolean {
    if (!version || version.sourceType !== 'github' || Boolean(version.bundleKey)) {
      return false;
    }
    // 仅正式发布渠道（approved 或 release 待审）允许回源写入公开桶，跳过 preview 体验版
    if (version.channel === 'preview') {
      return false;
    }
    return version.status === 'approved' || version.status === 'pending';
  }

  isMirrorStorageReady(): boolean {
    return Boolean(
      this.s3 &&
      typeof this.s3.isConfigured === 'function' &&
      this.s3.isConfigured() &&
      typeof this.s3.publicUrlFor === 'function' &&
      typeof this.s3.putPublicFileStream === 'function',
    );
  }

  resolveMirrorBundleUrl(v: MiniAppVersionEntity): string | undefined {
    if (
      v.sourceType !== 'github' ||
      !v.bundleKey ||
      !this.s3 ||
      typeof this.s3.isConfigured !== 'function' ||
      !this.s3.isConfigured() ||
      typeof this.s3.publicUrlFor !== 'function'
    ) {
      return undefined;
    }
    return this.s3.publicUrlFor(v.bundleKey);
  }

  scheduleMirrorCandidates(versions: ReadonlyArray<MiniAppVersionEntity | null | undefined>): void {
    if (!this.isMirrorStorageReady()) return;
    for (const version of versions) {
      if (version && this.isEligibleForPublicMirror(version)) {
        this.scheduleGitHubMirror(version.id);
      }
    }
  }

  scheduleGitHubMirror(versionId: string): void {
    if (!versionId || this.mirrorAbortController.signal.aborted || !this.isMirrorStorageReady()) {
      return;
    }
    if (this.inflightMirrors.has(versionId)) {
      return;
    }
    const now = Date.now();
    this.pruneExpiredMirrorCooldowns(now);
    const cooldownUntil = this.mirrorCooldownUntil.get(versionId);
    if (cooldownUntil && now < cooldownUntil) {
      return;
    }
    // 限制待回源队列上限，防止突发大流量无限堆积内存
    if (this.queuedMirrors.length >= GITHUB_MIRROR_MAX_QUEUE_SIZE) {
      return;
    }
    this.inflightMirrors.add(versionId);
    this.queuedMirrors.push(versionId);
    this.drainMirrorQueue();
  }

  drainMirrorQueue(): void {
    while (
      this.activeMirrorCount < GITHUB_MIRROR_MAX_CONCURRENCY &&
      this.queuedMirrors.length > 0 &&
      !this.mirrorAbortController.signal.aborted
    ) {
      const nextVersionId = this.queuedMirrors.shift();
      if (!nextVersionId) break;
      this.activeMirrorCount += 1;
      const task = this.mirrorGitHubVersion(nextVersionId)
        .catch((error: unknown) => {
          this.logger.warn(`GitHub 大包后台回源任务异常（${nextVersionId}）`, error);
        })
        .finally(() => {
          this.activeMirrorCount -= 1;
          this.inflightMirrors.delete(nextVersionId);
          this.mirrorTasks.delete(nextVersionId);
          this.drainMirrorQueue();
        });
      this.mirrorTasks.set(nextVersionId, task);
      void task;
    }
  }

  async fetchGitHubBundleResponse(startUrl: string, signal: AbortSignal): Promise<Response> {
    let currentUrl = startUrl.trim();
    for (let hop = 0; hop <= GITHUB_MIRROR_MAX_REDIRECTS; hop += 1) {
      if (!isAllowedGitHubReleaseUrl(currentUrl)) {
        throw new GitHubMirrorPermanentError(`拒绝拉取非 GitHub 白名单地址：${currentUrl}`);
      }
      const resp = await fetch(currentUrl, {
        method: 'GET',
        headers: { Accept: 'application/octet-stream, application/zip, */*' },
        redirect: 'manual',
        signal,
      });
      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.get('location');
        await resp.body?.cancel().catch(() => undefined);
        if (!location) {
          throw new Error(`GitHub 重定向缺少 Location 头（HTTP ${resp.status}）`);
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(location, currentUrl).toString();
        } catch {
          throw new GitHubMirrorPermanentError('GitHub 重定向目标 URL 无效');
        }
        if (!isAllowedGitHubReleaseUrl(nextUrl)) {
          throw new GitHubMirrorPermanentError(`拒绝跟随非 GitHub 白名单重定向：${nextUrl}`);
        }
        currentUrl = nextUrl;
        continue;
      }
      if (!resp.ok || !resp.body) {
        await resp.body?.cancel().catch(() => undefined);
        throw new Error(`拉取 GitHub 大包失败（HTTP ${resp.status}）`);
      }
      return resp;
    }
    throw new Error('GitHub 下载重定向次数过多');
  }

  async mirrorGitHubVersion(versionId: string): Promise<void> { return miniAppsService_mirrorGitHubVersion.call(this, versionId); }

  async cleanupStaleGitHubMirrors(appId: string): Promise<void> { return miniAppsService_cleanupStaleGitHubMirrors.call(this, appId); }

  async triggerMirrorForAppActiveVersion(appId: string): Promise<void> {
    if (!this.isMirrorStorageReady() || this.mirrorAbortController.signal.aborted) {
      return;
    }
    try {
      const app = await this.appRepo.findOne({ where: { id: appId } });
      if (!app || app.status === 'deleted' || !app.activeVersionId) return;
      const ownerIsTest = await this.roster.isUserTestAccount(app.ownerId).catch(() => true);
      if (ownerIsTest) return;
      const ver = await this.versionRepo.findOne({ where: { id: app.activeVersionId, appId } });
      if (ver && this.isEligibleForPublicMirror(ver)) {
        this.scheduleGitHubMirror(ver.id);
      }
    } catch {
      // 懒回源兜底失败不影响游玩计数主流程
    }
  }

  reviewableReleases(repo: Repository<MiniAppVersionEntity>, appId: string) {
    const qb = repo.createQueryBuilder('v');
    const newer = qb.subQuery().select('1').from(MiniAppVersionEntity, 'newer')
      .where("newer.app_id = v.app_id AND newer.status = 'approved'")
      .andWhere('(newer.created_at, newer.id) > (v.created_at, v.id)');
    return qb.where("v.app_id = :appId AND v.channel = 'release' AND v.status = 'pending'", { appId })
      .andWhere(`NOT EXISTS ${newer.getQuery()}`);
  }

  async assertQueueEmpty(repo: Repository<MiniAppVersionEntity>, appId: string) {
    if (await this.reviewableReleases(repo, appId).getExists()) {
      throw new ConflictException(REVIEW_PENDING);
    }
  }

  async lockApp(manager: EntityManager, appId: string, includeDeleted = false) {
    const app = await manager.findOne(MiniAppEntity, {
      where: { id: appId }, lock: { mode: 'pessimistic_write' },
    });
    if (!app || (!includeDeleted && app.status === 'deleted')) throw new NotFoundException('应用不存在');
    return app;
  }

  async supersedeEarlierReleases(manager: EntityManager, version: MiniAppVersionEntity) {
    const qb = manager.getRepository(MiniAppVersionEntity).createQueryBuilder();
    const approved = qb.subQuery().select('approved.created_at, approved.id')
      .from(MiniAppVersionEntity, 'approved').where('approved.id = :approvedId');
    await qb.update().set({ status: 'superseded' })
      .where("app_id = :appId AND channel = 'release' AND status = 'pending'", { appId: version.appId })
      .andWhere(`(created_at, id) < ${approved.getQuery()}`, { approvedId: version.id })
      .execute();
  }

  async submissionTime(manager: EntityManager, appId: string): Promise<Date> {
    const latest = await manager.findOne(MiniAppVersionEntity, {
      where: { appId }, select: { id: true, createdAt: true }, order: { createdAt: 'DESC', id: 'DESC' },
    });
    return new Date(Math.max(Date.now(), latest ? latest.createdAt.getTime() + 1 : 0));
  }

  assertOfficialAppUploader(user: AuthUser, appId: string) {
    if (['orbit-desktop-pet', 'orbit-floating-ball'].includes(appId) &&
        (user.isTestAccount || !hasPermission(user, OrbitPermission.MiniappManage))) {
      throw new ForbiddenException('官方悬浮应用仅限工坊管理员发布');
    }
  }

  assertUploadOwner(user: AuthUser, existing: MiniAppEntity | null, targetAppId?: string) {
    if (targetAppId && !existing) throw new NotFoundException('工坊作品不存在');
    if (user.isTestAccount && existing && existing.ownerId !== user.userId) {
      throw new ForbiddenException('受控测试账号仅可操作自己上传的测试作品');
    }
    if (existing && existing.ownerId !== user.userId &&
        (targetAppId || !hasPermission(user, OrbitPermission.MiniappManage) || existing.status === 'deleted')) {
      throw new ForbiddenException('无权为此作品上传新版本');
    }
  }

  async notifyPending(user: AuthUser, app: MiniAppEntity, version: MiniAppVersionEntity) {
    // 测试投稿不向正式审核人发送通知。
    if (user.isTestAccount) return;
    try {
      const reviewerIds = await this.roster.listActiveUserIdsWithPermission(OrbitPermission.MiniappReview);
      const metadata = versionMetadata(app, version);
      await Promise.all(reviewerIds.map((targetUserId) => this.notifications.createAndPush({
        sourceApp: 'orbit',
        eventType: NotificationKind.HubVersionPending,
        title: `工坊上新待审核：《${metadata.name}》v${version.version}`,
        body: `${user.displayName} 提交了 ${metadata.name}（${metadata.engine}），请前往「工坊 → 待审核」试玩并决定是否上架。`,
        payload: { appId: app.id, versionId: version.id, version: version.version },
        targetUserId,
      })));
    } catch (error) {
      this.logger.warn(`工坊审核通知发送失败（${version.id}）`, error);
    }
  }

  async list(user: AuthUser, query: { type?: string; engine?: string; q?: string; mine?: boolean; pending?: boolean }, sharedCounts?: Promise<Map<string, number>>): Promise<MiniAppCatalogDTO[]> { return miniAppsService_list.call(this, user, query, sharedCounts); }

  async getDetail(user: AuthUser, appId: string) { return miniAppsService_getDetail.call(this, user, appId); }

  async uploadBundle(user: AuthUser, fileBuffer: Buffer, form: { targetAppId?: string; channel?: string; changelog?: string; directPublish?: string }): Promise<MiniAppCatalogDTO> { return miniAppsService_uploadBundle.call(this, user, fileBuffer, form); }

  async importFromGitHub(user: AuthUser, input: {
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
    }): Promise<MiniAppCatalogDTO> { return miniAppsService_importFromGitHub.call(this, user, input); }

  async persistVersion(user: AuthUser, input: {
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
    }): Promise<MiniAppCatalogDTO> { return miniAppsService_persistVersion.call(this, user, input); }

  async deleteGame(user: AuthUser, appId: string) {
    await this.dataSource.transaction(async (manager) => {
      const app = await this.lockApp(manager, appId, true);
      if (app.status === 'deleted') {
        if (app.ownerId !== user.userId) throw new NotFoundException('应用不存在');
        return;
      }
      if (!canDeleteGame(user, app)) {
        throw new ForbiddenException('仅作者或小应用管理员可删除游戏');
      }
      if (!isDeletableGame(app)) {
        throw new ConflictException('仅可删除未上架的草稿游戏或已下架的游戏');
      }
      await this.assertQueueEmpty(manager.getRepository(MiniAppVersionEntity), appId);
      await manager.update(MiniAppEntity, appId, { status: 'deleted', updatedAt: new Date() });
    });
    return { ok: true };
  }

  async withdrawVersion(user: AuthUser, appId: string, versionId: string) {
    await this.dataSource.transaction(async (manager) => {
      const app = await this.lockApp(manager, appId);
      if (app.ownerId !== user.userId) throw new ForbiddenException('仅作品作者可撤回送审');
      const versions = manager.getRepository(MiniAppVersionEntity);
      const version = await versions.findOneBy({ id: versionId, appId });
      if (!version) throw new NotFoundException('目标版本不存在');
      if (version.channel === 'release' && version.status === 'withdrawn') return;
      if (!isPendingRelease(version)) throw new ConflictException(REVIEW_CLOSED);
      await versions.update(version.id, { status: 'withdrawn' });
    });
    return { ok: true };
  }

  async resubmitVersion(user: AuthUser, appId: string, versionId: string) {
    const { app, submission } = await this.dataSource.transaction(async (manager) => {
      const app = await this.lockApp(manager, appId);
      if (app.ownerId !== user.userId) throw new ForbiddenException('仅作品作者可重新送审');
      const versions = manager.getRepository(MiniAppVersionEntity);
      const version = await versions.findOneBy({ id: versionId, appId });
      if (!version) throw new NotFoundException('目标版本不存在');
      const withdrawn = version.channel === 'release' && version.status === 'withdrawn';
      const suspendedActive = app.status === 'suspended' && app.activeVersionId === versionId && version.status === 'approved';
      if (!withdrawn && !suspendedActive) throw new ConflictException('此版本当前无法重新送审，请刷新工坊');
      await this.assertQueueEmpty(versions, appId);
      const submission = versions.create({
        ...version,
        id: randomUUID(),
        channel: 'release',
        status: 'pending',
        uploaderId: user.userId,
        reviewerId: null,
        reviewNote: null,
        reviewedAt: null,
        createdAt: await this.submissionTime(manager, appId),
      });
      await versions.save(submission);
      if (this.functionsService) {
        await this.functionsService.cloneVersionBundleTx(
          manager,
          version.id,
          submission.id,
          submission.createdAt,
        );
      }
      return { app, submission };
    });
    await this.notifyPending(user, app, submission);
    return { versionId: submission.id };
  }

  async reviewVersion(reviewer: AuthUser, appId: string, versionId: string, decision: 'approve' | 'reject', noteRaw?: string) { return miniAppsService_reviewVersion.call(this, reviewer, appId, versionId, decision, noteRaw); }

  async updateStatus(
    user: AuthUser,
    appId: string,
    input: { status?: string; activeVersionId?: string },
  ) {
    let switchedVersion: MiniAppVersionEntity | null = null;
    await this.dataSource.transaction(async (manager) => {
      const app = await this.lockApp(manager, appId);
      const otherOwner = app.ownerId !== user.userId;
      if (user.isTestAccount && otherOwner) {
        throw new ForbiddenException('受控测试账号仅可管理自己上传的测试作品状态');
      }
      // 下架和转草稿可由管理者执行，发布及跨作者切换生效版本仍需审核权。
      const requiresReview = input.status === 'published' || (otherOwner && input.activeVersionId);
      if (requiresReview && !hasPermission(user, OrbitPermission.MiniappReview)) {
        throw new ForbiddenException('缺少小应用审核权限');
      }
      if (otherOwner && !hasAnyPermission(user, [OrbitPermission.MiniappReview, OrbitPermission.MiniappManage])) {
        throw new ForbiddenException('缺少小应用审核或管理权限');
      }
      const versions = manager.getRepository(MiniAppVersionEntity);
      if (input.status) {
        if (!['published', 'suspended', 'draft'].includes(input.status)) {
          throw new BadRequestException('不支持的应用状态');
        }
        if (input.status === 'suspended' && app.status !== 'suspended') {
          await versions.update({ appId, channel: 'release', status: 'pending' }, { status: 'withdrawn' });
        }
        app.status = input.status;
      }
      if (input.activeVersionId) {
        const version = await versions.findOneBy({ id: input.activeVersionId, appId, status: 'approved' });
        if (!version) throw new BadRequestException('仅可回滚到已审核通过的历史版本');
        app.activeVersionId = version.id;
        Object.assign(app, versionMetadata(app, version));
        switchedVersion = version;
      }
      app.updatedAt = new Date();
      await manager.save(MiniAppEntity, app);
    });
    if (switchedVersion && !user.isTestAccount) {
      this.scheduleMirrorCandidates([switchedVersion]);
    }
    return { ok: true };
  }

  async recordPlay(appId: string, user?: AuthUser) {
    // 受控测试账号游玩绝不递增正式作品的公开 play_count
    if (user?.isTestAccount) {
      return { ok: true };
    }
    await this.appRepo
      .createQueryBuilder()
      .update(MiniAppEntity)
      .set({ playCount: () => 'play_count + 1' })
      .where('id = :appId AND status <> :deleted', { appId, deleted: 'deleted' })
      .execute();
    void this.triggerMirrorForAppActiveVersion(appId);
    return { ok: true };
  }

  // ── 托管云存档 KV ──

  async assertAppNotDeleted(appId: string) {
    if (await this.appRepo.existsBy({ id: appId, status: 'deleted' })) {
      throw new NotFoundException('工坊应用不存在');
    }
  }

  async listKvKeys(userId: string, appId: string) {
    await this.assertAppNotDeleted(appId);
    const rows = await this.kvRepo.find({
      where: { appId, userId },
      select: { key: true },
      order: { key: 'ASC' },
    });
    return { keys: rows.map((r) => r.key) };
  }

  async getKv(userId: string, appId: string, key: string) {
    await this.assertAppNotDeleted(appId);
    const item = await this.kvRepo.findOne({ where: { appId, userId, key } });
    if (!item) throw new NotFoundException('键不存在');
    return {
      key: item.key,
      value: item.valueJson,
      updatedAt: new Date(item.updatedAt).toISOString(),
    };
  }

  async setKv(userId: string, appId: string, key: string, value: unknown) {
    await this.assertAppNotDeleted(appId);
    if (!key || key.length > 128) {
      throw new BadRequestException('存档键长度需在 1~128 字符之间');
    }
    const serialized = JSON.stringify(value === undefined ? null : value);
    const sizeBytes = Buffer.byteLength(serialized, 'utf8');
    if (sizeBytes > KV_MAX_VALUE_BYTES) {
      throw new PayloadTooLargeException('单条云存档不能超过 64 KB');
    }

    const row = (await this.kvRepo
      .createQueryBuilder('k')
      .select('COALESCE(SUM(k.sizeBytes), 0)', 'used')
      .where('k.appId = :appId AND k.userId = :userId AND k.key <> :key', {
        appId,
        userId,
        key,
      })
      .getRawOne<{ used: string | number }>()) ?? { used: 0 };
    if (Number(row.used ?? 0) + sizeBytes > KV_MAX_TOTAL_BYTES) {
      throw new PayloadTooLargeException('单应用云存档总配额已达 1 MB 上限');
    }

    const now = new Date();
    await this.kvRepo.upsert(
      {
        appId,
        userId,
        key,
        // TypeORM QueryDeepPartialEntity 对 jsonb unknown 字段会做递归 Partial 校验，这里显式归一化为 jsonb 允许值
        valueJson: (value === undefined ? null : value) as never,
        sizeBytes,
        updatedAt: now,
      },
      ['appId', 'userId', 'key'],
    );
    return { ok: true, key, sizeBytes };
  }

  async deleteKv(userId: string, appId: string, key: string) {
    await this.assertAppNotDeleted(appId);
    await this.kvRepo.delete({ appId, userId, key });
    return { ok: true };
  }
}


