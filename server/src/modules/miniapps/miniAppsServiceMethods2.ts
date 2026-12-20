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


export async function miniAppsService_uploadBundle(this: MiniAppsService, user: AuthUser, fileBuffer: Buffer, form: { targetAppId?: string; channel?: string; changelog?: string; directPublish?: string }): Promise<MiniAppCatalogDTO> {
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
export async function miniAppsService_reviewVersion(this: MiniAppsService, reviewer: AuthUser, appId: string, versionId: string, decision: 'approve' | 'reject', noteRaw?: string) {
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
export async function miniAppsService_cleanupStaleGitHubMirrors(this: MiniAppsService, appId: string): Promise<void> {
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
export async function miniAppsService_getDetail(this: MiniAppsService, user: AuthUser, appId: string) {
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
