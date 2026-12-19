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
  private readonly logger = new Logger(MiniAppsService.name);
  private readonly inflightMirrors = new Set<string>();
  private readonly queuedMirrors: string[] = [];
  private readonly mirrorCooldownUntil = new Map<string, number>();
  private readonly mirrorTasks = new Map<string, Promise<void>>();
  private readonly mirrorAbortController = new AbortController();
  private activeMirrorCount = 0;
  private mirrorIdleTimeoutMs = GITHUB_MIRROR_IDLE_TIMEOUT_MS;
  private mirrorShutdownWaitMs = GITHUB_MIRROR_SHUTDOWN_WAIT_MS;

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(MiniAppEntity)
    private readonly appRepo: Repository<MiniAppEntity>,
    @InjectRepository(MiniAppVersionEntity)
    private readonly versionRepo: Repository<MiniAppVersionEntity>,
    @InjectRepository(MiniAppKvEntity)
    private readonly kvRepo: Repository<MiniAppKvEntity>,
    private readonly s3: S3StorageService,
    private readonly roster: RosterService,
    private readonly notifications: NotificationsService,
    private readonly functionsService?: FunctionsService,
    private readonly engagementService?: MiniAppsEngagementService,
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

  private pruneExpiredMirrorCooldowns(now = Date.now()): void {
    for (const [key, expiresAt] of this.mirrorCooldownUntil) {
      if (expiresAt <= now) {
        this.mirrorCooldownUntil.delete(key);
      }
    }
  }

  private setMirrorCooldown(versionId: string, durationMs: number): void {
    const now = Date.now();
    this.pruneExpiredMirrorCooldowns(now);
    this.mirrorCooldownUntil.set(versionId, now + durationMs);
  }

  private isEligibleForPublicMirror(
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

  private isMirrorStorageReady(): boolean {
    return Boolean(
      this.s3 &&
      typeof this.s3.isConfigured === 'function' &&
      this.s3.isConfigured() &&
      typeof this.s3.publicUrlFor === 'function' &&
      typeof this.s3.putPublicFileStream === 'function',
    );
  }

  private resolveMirrorBundleUrl(v: MiniAppVersionEntity): string | undefined {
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

  private scheduleMirrorCandidates(versions: ReadonlyArray<MiniAppVersionEntity | null | undefined>): void {
    if (!this.isMirrorStorageReady()) return;
    for (const version of versions) {
      if (version && this.isEligibleForPublicMirror(version)) {
        this.scheduleGitHubMirror(version.id);
      }
    }
  }

  private scheduleGitHubMirror(versionId: string): void {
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

  private drainMirrorQueue(): void {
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

  private async fetchGitHubBundleResponse(startUrl: string, signal: AbortSignal): Promise<Response> {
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

  private async mirrorGitHubVersion(versionId: string): Promise<void> {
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

  private async cleanupStaleGitHubMirrors(appId: string): Promise<void> {
    if (!this.isMirrorStorageReady() || typeof this.s3.deletePublicObject !== 'function') {
      return;
    }
    try {
      // 在持有 app 悲观锁的事务内计算保留集并置空过期 bundleKey，提交后再执行外部 S3 删除
      const keysToDelete = await this.dataSource.transaction(async (manager) => {
        const lockedApp = await manager.findOne(MiniAppEntity, {
          where: { id: appId },
          lock: { mode: 'pessimistic_write' },
        });
        const versionsRepo = manager.getRepository(MiniAppVersionEntity);
        const ghVersions = await versionsRepo.find({
          where: { appId, sourceType: 'github' },
          order: { createdAt: 'DESC', id: 'DESC' },
        });
        if (ghVersions.length === 0) return [] as string[];

        const keptVersionIds = new Set<string>();
        if (lockedApp && lockedApp.status !== 'deleted') {
          if (lockedApp.activeVersionId) {
            keptVersionIds.add(lockedApp.activeVersionId);
          }
          const latestApproved = ghVersions.find((version) => version.status === 'approved');
          if (latestApproved) {
            keptVersionIds.add(latestApproved.id);
          }
          for (const version of ghVersions) {
            if (isPendingRelease(version)) {
              keptVersionIds.add(version.id);
            }
          }
        }

        const keptKeys = new Set<string>();
        for (const version of ghVersions) {
          if (keptVersionIds.has(version.id) && version.bundleKey.startsWith(GITHUB_MIRROR_KEY_PREFIX)) {
            keptKeys.add(version.bundleKey);
          }
        }

        const staleVersions = ghVersions.filter(
          (version) => !keptVersionIds.has(version.id) && version.bundleKey.startsWith(GITHUB_MIRROR_KEY_PREFIX),
        );
        const toDelete = new Set<string>();
        for (const stale of staleVersions) {
          const oldKey = stale.bundleKey;
          await versionsRepo.update({ id: stale.id }, { bundleKey: '' });
          if (!keptKeys.has(oldKey)) {
            toDelete.add(oldKey);
          }
        }
        return [...toDelete];
      });

      for (const oldKey of keysToDelete) {
        await this.s3.deletePublicObject(oldKey);
      }
    } catch (error) {
      this.logger.warn(`清理旧版 GitHub 镜像缓存失败（app=${appId}）`, error);
    }
  }

  private async triggerMirrorForAppActiveVersion(appId: string): Promise<void> {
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

  private reviewableReleases(repo: Repository<MiniAppVersionEntity>, appId: string) {
    const qb = repo.createQueryBuilder('v');
    const newer = qb.subQuery().select('1').from(MiniAppVersionEntity, 'newer')
      .where("newer.app_id = v.app_id AND newer.status = 'approved'")
      .andWhere('(newer.created_at, newer.id) > (v.created_at, v.id)');
    return qb.where("v.app_id = :appId AND v.channel = 'release' AND v.status = 'pending'", { appId })
      .andWhere(`NOT EXISTS ${newer.getQuery()}`);
  }

  private async assertQueueEmpty(repo: Repository<MiniAppVersionEntity>, appId: string) {
    if (await this.reviewableReleases(repo, appId).getExists()) {
      throw new ConflictException(REVIEW_PENDING);
    }
  }

  private async lockApp(manager: EntityManager, appId: string, includeDeleted = false) {
    const app = await manager.findOne(MiniAppEntity, {
      where: { id: appId }, lock: { mode: 'pessimistic_write' },
    });
    if (!app || (!includeDeleted && app.status === 'deleted')) throw new NotFoundException('应用不存在');
    return app;
  }

  private async supersedeEarlierReleases(manager: EntityManager, version: MiniAppVersionEntity) {
    const qb = manager.getRepository(MiniAppVersionEntity).createQueryBuilder();
    const approved = qb.subQuery().select('approved.created_at, approved.id')
      .from(MiniAppVersionEntity, 'approved').where('approved.id = :approvedId');
    await qb.update().set({ status: 'superseded' })
      .where("app_id = :appId AND channel = 'release' AND status = 'pending'", { appId: version.appId })
      .andWhere(`(created_at, id) < ${approved.getQuery()}`, { approvedId: version.id })
      .execute();
  }

  private async submissionTime(manager: EntityManager, appId: string): Promise<Date> {
    const latest = await manager.findOne(MiniAppVersionEntity, {
      where: { appId }, select: { id: true, createdAt: true }, order: { createdAt: 'DESC', id: 'DESC' },
    });
    return new Date(Math.max(Date.now(), latest ? latest.createdAt.getTime() + 1 : 0));
  }

  private assertOfficialAppUploader(user: AuthUser, appId: string) {
    if (['orbit-desktop-pet', 'orbit-floating-ball'].includes(appId) &&
        (user.isTestAccount || !hasPermission(user, OrbitPermission.MiniappManage))) {
      throw new ForbiddenException('官方悬浮应用仅限工坊管理员发布');
    }
  }

  private assertUploadOwner(user: AuthUser, existing: MiniAppEntity | null, targetAppId?: string) {
    if (targetAppId && !existing) throw new NotFoundException('工坊作品不存在');
    if (user.isTestAccount && existing && existing.ownerId !== user.userId) {
      throw new ForbiddenException('受控测试账号仅可操作自己上传的测试作品');
    }
    if (existing && existing.ownerId !== user.userId &&
        (targetAppId || !hasPermission(user, OrbitPermission.MiniappManage) || existing.status === 'deleted')) {
      throw new ForbiddenException('无权为此作品上传新版本');
    }
  }

  private async notifyPending(user: AuthUser, app: MiniAppEntity, version: MiniAppVersionEntity) {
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

  async list(
    user: AuthUser,
    query: { type?: string; engine?: string; q?: string; mine?: boolean; pending?: boolean },
    sharedCounts?: Promise<Map<string, number>>,
  ): Promise<MiniAppCatalogDTO[]> {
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

  async getDetail(user: AuthUser, appId: string) {
    const app = await this.appRepo.findOne({ where: { id: appId } });
    if (!app || app.status === 'deleted') throw new NotFoundException('工坊应用不存在');
    // 单向可见：正式成员按 ID 直访测试账号作品时返回 404，防止绕过目录过滤；
    // 若归属查询异常则 fail-closed 抛出 503，避免数据库抖动导致测试作品泄露给正式成员
    if (!user.isTestAccount && app.ownerId !== user.userId) {
      const ownerIsTest = await this.roster.isUserTestAccount(app.ownerId).catch(() => {
        throw new ServiceUnavailableException('暂时无法确认应用可见范围，请稍后重试');
      });
      if (ownerIsTest) {
        throw new NotFoundException('工坊应用不存在');
      }
    }
    const canSeePrivate = app.ownerId === user.userId || canViewPrivateApps(user);
    if (app.status !== 'published' && !canSeePrivate) {
      throw new ForbiddenException('无权查看尚未上架的应用');
    }

    const qb = this.versionRepo
      .createQueryBuilder('v')
      .where('v.app_id = :appId', { appId: app.id })
      .orderBy('v.created_at', 'DESC')
      .addOrderBy('v.id', 'DESC')
      .take(20);
    if (!canSeePrivate) {
      qb.andWhere('v.status = :approved', { approved: 'approved' });
    }
    const versions = await qb.getMany();

    const latest = versions[0];
    const active = app.activeVersionId
      ? versions.find((v) => v.id === app.activeVersionId) ?? await this.versionRepo.findOneBy({
        id: app.activeVersionId, appId, status: 'approved',
      })
      : null;
    const pending = canSeePrivate
      ? await this.reviewableReleases(this.versionRepo, appId).orderBy('v.created_at', 'DESC').addOrderBy('v.id', 'DESC').getOne()
      : null;

    if (!user.isTestAccount) {
      this.scheduleMirrorCandidates([active, latest, pending]);
    }
    const resolveMirror = (v: MiniAppVersionEntity) => this.resolveMirrorBundleUrl(v);
    return {
      ...toCatalogDTO(app, active ?? undefined, latest, pending ?? undefined, undefined, resolveMirror),
      versions: versions.map((v) => toVersionDTO(v, resolveMirror)),
    };
  }

  async uploadBundle(
    user: AuthUser,
    fileBuffer: Buffer,
    form: { targetAppId?: string; channel?: string; changelog?: string; directPublish?: string },
  ): Promise<MiniAppCatalogDTO> {
    if (!this.s3.isConfigured()) {
      throw new ServiceUnavailableException('RustFS 对象存储尚未配置，无法上传构建包');
    }
    if (fileBuffer.length <= 0 || fileBuffer.length > MINIAPP_MAX_BUNDLE_BYTES) {
      throw new BadRequestException(
        '构建包体积需在 1B ~ 100MB 之间；更大体积请改用 GitHub Releases 导入',
      );
    }

    let validated;
    try {
      validated = await validateZipBundle(fileBuffer);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'ZIP 校验失败');
    }

    this.assertOfficialAppUploader(user, validated.manifest.id);
    if (form.targetAppId !== undefined && typeof form.targetAppId !== 'string') {
      throw new BadRequestException('无效的作品 ID');
    }
    const targetAppId = form.targetAppId?.trim();
    if (targetAppId && targetAppId !== validated.manifest.id) {
      throw new BadRequestException('构建包内的作品 ID 必须与当前作品一致');
    }
    const existing = await this.appRepo.findOne({ where: { id: validated.manifest.id } });
    this.assertUploadOwner(user, existing, targetAppId);
    if (targetAppId) await this.assertQueueEmpty(this.versionRepo, targetAppId);

    const safeVer = validated.manifest.version.replace(/\//g, '_');
    const bundleRelKey = `miniapps/${validated.manifest.id}/${safeVer}-${validated.sha256.slice(0, 10)}.zip`;
    let bundleUrl: string;
    try {
      bundleUrl = await this.s3.putPublicObject(bundleRelKey, fileBuffer, 'application/zip');
    } catch (err) {
      throw new BadGatewayException(
        `上传构建包至 RustFS 失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }

    let iconUrl = '';
    if (validated.iconBytes && validated.iconContentType && validated.iconExt) {
      const iconKey = `miniapps/${validated.manifest.id}/icon-${validated.sha256.slice(0, 8)}${validated.iconExt}`;
      try {
        iconUrl = await this.s3.putPublicObject(
          iconKey,
          validated.iconBytes,
          validated.iconContentType,
        );
      } catch {
        // 图标上传失败不阻塞
      }
    }

    const channel = targetAppId || form.channel?.trim() === 'release' ? 'release' : 'preview';
    const directPublish =
      !targetAppId && hasPermission(user, OrbitPermission.MiniappReview) &&
      (form.directPublish === 'true' || form.directPublish === '1');

    return this.persistVersion(user, {
      manifest: validated.manifest,
      targetAppId,
      iconUrl,
      sourceType: 'rustfs',
      bundleUrl,
      bundleKey: bundleRelKey,
      bundleSha256: validated.sha256,
      bundleSize: validated.compressedBytes,
      channel,
      changelog: (form.changelog ?? '').trim(),
      directPublish,
      functionBundle: validated.functionBundle,
    });
  }

  async importFromGitHub(
    user: AuthUser,
    input: {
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
    },
  ): Promise<MiniAppCatalogDTO> {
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

  private async persistVersion(
    user: AuthUser,
    input: {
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
    },
  ): Promise<MiniAppCatalogDTO> {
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

  async reviewVersion(
    reviewer: AuthUser,
    appId: string,
    versionId: string,
    decision: 'approve' | 'reject',
    noteRaw?: string,
  ) {
    if (!hasPermission(reviewer, OrbitPermission.MiniappReview)) {
      throw new ForbiddenException('缺少小应用审核权限');
    }
    const note = (noteRaw ?? '').trim();
    const nextStatus = decision === 'approve' ? 'approved' : 'rejected';

    const { app, ver } = await this.dataSource.transaction(async (manager) => {
      const app = await this.lockApp(manager, appId);
      if (reviewer.isTestAccount && app.ownerId !== reviewer.userId) {
        throw new ForbiddenException('受控测试账号仅可审核自己上传的测试作品，不可操作正式成员作品');
      }
      const versions = manager.getRepository(MiniAppVersionEntity);
      const ver = await versions.findOneBy({ id: versionId, appId });
      if (!ver) throw new NotFoundException('目标版本不存在');
      if (!isPendingRelease(ver) || !await this.reviewableReleases(versions, appId)
        .andWhere('v.id = :versionId', { versionId }).getExists()) {
        throw new ConflictException(REVIEW_CLOSED);
      }
      const now = new Date();
      ver.status = nextStatus;
      ver.reviewerId = reviewer.userId;
      ver.reviewNote = note;
      ver.reviewedAt = now;
      await manager.save(MiniAppVersionEntity, ver);

      if (decision === 'approve') {
        await this.supersedeEarlierReleases(manager, ver);
        Object.assign(app, versionMetadata(app, ver));
        app.status = 'published';
        app.activeVersionId = ver.id;
        app.updatedAt = now;
        await manager.save(MiniAppEntity, app);
      }
      return { app, ver };
    });

    const title =
      decision === 'approve'
        ? `《${app.name}》v${ver.version} 已通过审核并上架`
        : `《${app.name}》v${ver.version} 审核未通过`;
    const body =
      decision === 'approve'
        ? `审核人：${reviewer.displayName}。全员现在可以在 Orbit 工坊中打开体验！`
        : `审核人：${reviewer.displayName}。意见：${note}`;

    void this.notifications.createAndPush({
      sourceApp: 'orbit',
      eventType: NotificationKind.HubVersionReviewed,
      title,
      body,
      payload: { appId: app.id, versionId: ver.id, decision },
      targetUserId: ver.uploaderId,
    }).catch((error: unknown) => this.logger.warn(`工坊审核结果通知发送失败（${ver.id}）`, error));

    if (decision === 'approve' && ver.sourceType === 'github' && !reviewer.isTestAccount) {
      if (this.isEligibleForPublicMirror(ver)) {
        this.scheduleGitHubMirror(ver.id);
      } else if (ver.bundleKey) {
        void this.cleanupStaleGitHubMirrors(app.id);
      }
    }

    return { ok: true, appId: app.id, versionId: ver.id, status: nextStatus };
  }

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

  private async assertAppNotDeleted(appId: string) {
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
