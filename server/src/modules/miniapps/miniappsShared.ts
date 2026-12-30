export class GitHubMirrorPermanentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitHubMirrorPermanentError';
  }
}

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
import {
  MiniAppEntity,
  type MiniAppPublishMode,
  type MiniAppVisibility,
} from './entities/mini-app.entity.js';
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
import { isSensitiveExtensionScope, resolveExtensionDescriptor } from './extensionPolicy.js';

export type { MiniAppPublishMode, MiniAppVisibility } from './entities/mini-app.entity.js';

export const KV_MAX_VALUE_BYTES = 64 * 1024;

export const KV_MAX_TOTAL_BYTES = 1024 * 1024;

export const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;

export const REVIEW_CLOSED = '该版本已不在待审核队列中，请刷新工坊';

export const REVIEW_PENDING = '该作品已有待审核版本，请先撤回该版本';

export const GITHUB_MIRROR_MAX_BYTES = 500 * 1024 * 1024;

export const GITHUB_MIRROR_DOWNLOAD_TIMEOUT_MS = 600_000;

export const GITHUB_MIRROR_IDLE_TIMEOUT_MS = 45_000;

export const GITHUB_MIRROR_UPLOAD_TIMEOUT_MS = 300_000;

export const GITHUB_MIRROR_MAX_CONCURRENCY = 2;

export const GITHUB_MIRROR_MAX_QUEUE_SIZE = 64;

export const GITHUB_MIRROR_SHUTDOWN_WAIT_MS = 3_000;

export const GITHUB_MIRROR_MAX_REDIRECTS = 5;

export const GITHUB_MIRROR_KEY_PREFIX = 'miniapps/gh-cache/';

export const GITHUB_MIRROR_TRANSIENT_COOLDOWN_MS = 5 * 60 * 1000;

export const GITHUB_MIRROR_PERMANENT_COOLDOWN_MS = 60 * 60 * 1000;

export interface MiniAppVersionDTO {
  id: string;
  appId: string;
  version: string;
  channel: string;
  status: string;
  requestedVisibility?: MiniAppVisibility;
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
  visibility: MiniAppVisibility;
  publishMode: MiniAppPublishMode;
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

export type ResolveMirrorUrl = (v: MiniAppVersionEntity) => string | undefined;

export function toVersionDTO(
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
    ...(v.requestedVisibility ? { requestedVisibility: v.requestedVisibility } : {}),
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

export function isPendingRelease(version: MiniAppVersionEntity): boolean {
  return version.channel === 'release' && version.status === 'pending';
}

export function canViewPrivateApps(user: AuthUser): boolean {
  return hasAnyPermission(user, [OrbitPermission.MiniappReview, OrbitPermission.MiniappManage]);
}

/**
 * 判断当前用户是否可通过 unlisted 团队直发路径跳过人工审核。
 * 仅限非测试账号、作品所有者本人、无敏感 scope 的 Web 普通工具（descriptor kind === 'tool'）；
 * 小游戏、非 Web 引擎与任何 extension（overlay 或敏感 scope）必须进入人工审核。
 */
export function isTeamDirectEligible(
  user: AuthUser,
  appOwnerId: string | null,
  manifest: Pick<MiniAppManifest, 'id' | 'version' | 'type' | 'engine' | 'window' | 'permissions'>,
  visibility: MiniAppVisibility,
): boolean {
  if (visibility !== 'unlisted') return false;
  if (user.isTestAccount) return false;
  if (manifest.engine !== 'web') return false;
  if (appOwnerId !== user.userId) return false;
  if (manifest.permissions.scopes.some(isSensitiveExtensionScope)) return false;
  const descriptor = resolveExtensionDescriptor(manifest, visibility);
  return descriptor.kind === 'tool';
}

export function canDeleteGame(user: AuthUser, app: MiniAppEntity): boolean {
  return app.ownerId === user.userId || (!user.isTestAccount && hasPermission(user, OrbitPermission.MiniappManage));
}

export function isDeletableGame(app: MiniAppEntity): boolean {
  return app.type === 'minigame' &&
    (app.status === 'suspended' || (app.status === 'draft' && !app.activeVersionId));
}

export function versionMetadata(app: MiniAppEntity, version?: MiniAppVersionEntity) {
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

export function toCatalogDTO(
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
    visibility: a.visibility ?? 'public',
    publishMode: a.publishMode ?? 'review',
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
