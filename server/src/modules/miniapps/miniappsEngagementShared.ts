import { NotificationKind, WorkspaceDisplayMode } from '../../common/business-enums.js';

/**
 * 工坊互动统计、实时在玩状态（Presence）、防刷评分机会与排行榜服务：
 * - 实时在玩：桌面端打开作品时每 30 秒上报心跳，关闭时主动清除（Redis / 内存 65 秒 TTL 兜底），通过 RealtimeHub 广播；
 * - 游玩记录：启动并结束算一局，累加 mini_apps.play_count 与 mini_app_play_records（游玩次数不受上限限制）；
 * - 评分机会：每完成一局游玩，非作者用户的 rating_chances 置为 1（封顶 1，绝不叠加），提交后归 0；
 * - 防刷限额：按东八区自然日限制单用户每天全工坊最多评分 5 次、同一作品最多评分 2 次，作者不可自评；
 * - 排行榜：支持综合榜（贝叶斯加权分 + 活跃度）、高分榜与热门游玩榜。
 */
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';

import { Redis } from 'ioredis';

import { DataSource, In, Repository } from 'typeorm';

import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';

import type { AuthUser } from '../auth/auth.types.js';

import { NotificationsService } from '../notifications/notifications.service.js';

import { RealtimeHub } from '../realtime/realtime.hub.js';

import { OrbitMemberEntity } from '../roster/entities/orbit-member.entity.js';

import { MiniAppEntity } from './entities/mini-app.entity.js';

import { MiniAppPlayDailyEntity } from './entities/mini-app-play-daily.entity.js';

import { MiniAppPlayRecordEntity } from './entities/mini-app-play-record.entity.js';

import { MiniAppRatingEntity } from './entities/mini-app-rating.entity.js';



export const DAILY_MAX_RATINGS_GLOBAL = 5;

export const DAILY_MAX_RATINGS_PER_APP = 2;

export const INVITE_RATE_WINDOW_MS = 10 * 60_000;

export const INVITE_RATE_MAX_SENT = 15;

export const PRESENCE_TTL_MS = 65_000;

export const PRESENCE_REDIS_KEY = 'lec:orbit:hub:presence:v1';

/** 计算东八区自然日 YYYY-MM-DD（用于每日防刷评分计数）。 */
export function shanghaiDateKey(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + 8 * 3_600_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 贝叶斯加权评分：避免仅 1 人打 5 星霸榜，人数越多越逼近真实均分。 */
export function computeBayesianScore(
  avgRating: number | null,
  ratingCount: number,
  priorMean = 3.8,
  priorWeight = 3,
): number {
  if (!avgRating || ratingCount <= 0) return 0;
  const score = (ratingCount / (ratingCount + priorWeight)) * avgRating +
    (priorWeight / (ratingCount + priorWeight)) * priorMean;
  return Number(score.toFixed(3));
}

export interface StoredPresence {
  userId: string;
  username: string;
  displayName: string;
  avatar: string;
  isTestAccount?: boolean;
  appId: string;
  appName: string;
  appType: string;
  startedAt: number;
  expiresAt: number;
}

export interface ActiveHubPlayerDTO {
  userId: string;
  username: string;
  displayName: string;
  avatar: string;
  enrollYear: number | null;
  appId: string;
  appName: string;
  appType: string;
  appIconUrl: string;
  startedAt: string;
}

export interface MiniAppCatalogEngagementSummary {
  uniquePlayers: number;
  avgRating: number | null;
  ratingCount: number;
  myRatingChances: number;
  myRatingScore: number | null;
  activePlayerCount: number;
}

export interface MiniAppReviewDTO {
  userId: string;
  username: string;
  displayName: string;
  avatar: string;
  enrollYear: number | null;
  score: number;
  comment: string;
  ratedAt: string;
}

export interface MiniAppPlayerStatDTO {
  userId: string;
  username: string;
  displayName: string;
  avatar: string;
  enrollYear: number | null;
  playCount: number;
  totalDurationSeconds: number;
  lastPlayedAt: string;
  score: number | null;
  comment: string;
}

export interface MiniAppDailyTrendPointDTO {
  day: string;
  plays: number;
  uniquePlayers: number;
}

export interface MiniAppStatsDTO {
  appId: string;
  appName: string;
  ownerId: string;
  totalPlays: number;
  uniquePlayers: number;
  avgRating: number | null;
  ratingCount: number;
  activePlayers: ActiveHubPlayerDTO[];
  myPlayCount: number;
  myRating: { score: number; comment: string; ratedAt: string } | null;
  myRatingChances: number;
  isOwner: boolean;
  dailyRatingsRemaining: number;
  dailyAppRatingsRemaining: number;
  dailyMaxRatingsGlobal: number;
  dailyMaxRatingsPerApp: number;
  canViewPlayers: boolean;
  dailyTrend: MiniAppDailyTrendPointDTO[];
  reviews: MiniAppReviewDTO[];
  players: MiniAppPlayerStatDTO[];
}

export interface MiniAppLeaderboardItemDTO {
  rank: number;
  appId: string;
  name: string;
  type: string;
  engine: string;
  iconUrl: string;
  description: string;
  ownerId: string;
  ownerName: string;
  totalPlays: number;
  uniquePlayers: number;
  avgRating: number | null;
  ratingCount: number;
  bayesianScore: number;
  activePlayerCount: number;
  myRatingChances: number;
  myRatingScore: number | null;
}
