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
import type { MiniAppsEngagementService } from './miniapps-engagement.service.js';

export const DAILY_MAX_RATINGS_GLOBAL = 5;
export const DAILY_MAX_RATINGS_PER_APP = 2;
const INVITE_RATE_WINDOW_MS = 10 * 60_000;
const INVITE_RATE_MAX_SENT = 15;
const PRESENCE_TTL_MS = 65_000;
const PRESENCE_REDIS_KEY = 'lec:orbit:hub:presence:v1';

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

interface StoredPresence {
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


export async function miniAppsEngagementService_getAppStats(this: MiniAppsEngagementService, user: AuthUser, appId: string): Promise<MiniAppStatsDTO> {
    const app = await this.appRepo.findOne({ where: { id: appId } });
    if (!app || app.status === 'deleted') throw new NotFoundException('工坊作品不存在');
    // 单向可见：正式成员按 ID 直访测试账号作品统计时返回 404
    if (!user.isTestAccount && app.ownerId !== user.userId) {
      const ownerMember = await this.memberRepo.findOne({
        where: { userId: app.ownerId },
        select: { isTestAccount: true },
      });
      if (ownerMember?.isTestAccount) {
        throw new NotFoundException('工坊作品不存在');
      }
    }

    const isOwner = app.ownerId === user.userId;
    const canViewPlayers = true;
    const now = new Date();
    const today = shanghaiDateKey(now);
    const trendDays = 35;
    const startDay = shanghaiDateKey(new Date(now.getTime() - (trendDays - 1) * 86_400_000));

    const [playRows, ratingRows, activeAll, globalUsed, dailyRows] = await Promise.all([
      this.playRepo.find({
        where: { appId },
        order: { lastPlayedAt: 'DESC' },
      }),
      this.ratingRepo.find({
        where: { appId },
        order: { ratedAt: 'DESC', updatedAt: 'DESC' },
      }),
      this.listActivePresence(user),
      this.getUserDailyRatingCount(user.userId, today),
      this.playDailyRepo
        .createQueryBuilder('d')
        .select('d.dayKey', 'day')
        .addSelect('COALESCE(SUM(d.playCount), 0)::int', 'plays')
        .addSelect('COUNT(DISTINCT d.userId)::int', 'uniquePlayers')
        .where('d.appId = :appId AND d.dayKey >= :startDay', { appId, startDay })
        .andWhere(
          `NOT EXISTS (
             SELECT 1 FROM orbit_members om
             WHERE om.user_id = d.user_id AND om.is_test_account = TRUE
           )`,
        )
        .groupBy('d.dayKey')
        .orderBy('d.dayKey', 'ASC')
        .getRawMany<{ day: string; plays: number; uniquePlayers: number }>(),
    ]);

    const dailyMap = new Map(
      dailyRows.map((row) => [
        row.day,
        { plays: Number(row.plays ?? 0), uniquePlayers: Number(row.uniquePlayers ?? 0) },
      ]),
    );
    const dailyTrend: MiniAppDailyTrendPointDTO[] = [];
    for (let offset = trendDays - 1; offset >= 0; offset -= 1) {
      const day = shanghaiDateKey(new Date(now.getTime() - offset * 86_400_000));
      const hit = dailyMap.get(day);
      dailyTrend.push({
        day,
        plays: hit?.plays ?? 0,
        uniquePlayers: hit?.uniquePlayers ?? 0,
      });
    }

    const relatedUserIds = Array.from(
      new Set([...playRows.map((p) => p.userId), ...ratingRows.map((r) => r.userId)]),
    );
    const members =
      relatedUserIds.length > 0
        ? await this.memberRepo.find({
            where: { userId: In(relatedUserIds) },
            select: {
              userId: true,
              username: true,
              displayName: true,
              avatar: true,
              enrollYear: true,
              isTestAccount: true,
            },
          })
        : [];
    const memberMap = new Map(members.map((m) => [m.userId, m]));
    const isTestUser = (uid: string) => Boolean(memberMap.get(uid)?.isTestAccount);

    // 公开统计与列表彻底排除测试账号，仅保留测试号自己的 myPlay/myRating 回显
    const publicPlayRows = playRows.filter((p) => !isTestUser(p.userId));
    const publicRatingRows = ratingRows.filter((r) => !isTestUser(r.userId));

    const ratingByUser = new Map(ratingRows.map((r) => [r.userId, r]));
    const scoredRatings = publicRatingRows.filter((r) => r.score !== null && r.score !== undefined);
    const ratingCount = scoredRatings.length;
    const avgRating =
      ratingCount > 0
        ? Number((scoredRatings.reduce((sum, r) => sum + Number(r.score ?? 0), 0) / ratingCount).toFixed(2))
        : null;

    const myPlay = playRows.find((p) => p.userId === user.userId);
    const myRatingRow = ratingByUser.get(user.userId);
    const appTodayUsed =
      myRatingRow && myRatingRow.lastRatedDay === today ? Number(myRatingRow.todayRatedCount ?? 0) : 0;

    const reviews: MiniAppReviewDTO[] = scoredRatings.map((r) => {
      const m = memberMap.get(r.userId);
      return {
        userId: r.userId,
        username: m?.username ?? '',
        displayName: m?.displayName || m?.username || '工作室成员',
        avatar: m?.avatar ?? '',
        enrollYear: m?.enrollYear ?? null,
        score: Number(r.score),
        comment: r.comment || '',
        ratedAt: (r.ratedAt ?? r.updatedAt).toISOString(),
      };
    });

    const resolvePlayers = () => {
      if (canViewPlayers) {
        return publicPlayRows.map((p) => {
          const m = memberMap.get(p.userId);
          const r = ratingByUser.get(p.userId);
          return {
            userId: p.userId,
            username: m?.username ?? '',
            displayName: m?.displayName || m?.username || '工作室成员',
            avatar: m?.avatar ?? '',
            enrollYear: m?.enrollYear ?? null,
            playCount: Number(p.playCount ?? 0),
            totalDurationSeconds: Number(p.totalDurationSeconds ?? 0),
            lastPlayedAt: new Date(p.lastPlayedAt).toISOString(),
            score: r?.score !== null && r?.score !== undefined ? Number(r.score) : null,
            comment: r?.comment ?? '',
          };
        });
      }
      return [];
    };
    const players: MiniAppPlayerStatDTO[] = resolvePlayers();

    return {
      appId: app.id,
      appName: app.name,
      ownerId: app.ownerId,
      totalPlays: Number(app.playCount ?? 0),
      uniquePlayers: publicPlayRows.length,
      avgRating,
      ratingCount,
      activePlayers: activeAll.filter((p) => p.appId === appId),
      myPlayCount: Number(myPlay?.playCount ?? 0),
      myRating:
        myRatingRow && myRatingRow.score !== null && myRatingRow.score !== undefined
          ? {
              score: Number(myRatingRow.score),
              comment: myRatingRow.comment || '',
              ratedAt: (myRatingRow.ratedAt ?? myRatingRow.updatedAt).toISOString(),
            }
          : null,
      myRatingChances: isOwner ? 0 : Number(myRatingRow?.ratingChances ?? 0),
      isOwner,
      dailyRatingsRemaining: Math.max(0, DAILY_MAX_RATINGS_GLOBAL - globalUsed),
      dailyAppRatingsRemaining: Math.max(0, DAILY_MAX_RATINGS_PER_APP - appTodayUsed),
      dailyMaxRatingsGlobal: DAILY_MAX_RATINGS_GLOBAL,
      dailyMaxRatingsPerApp: DAILY_MAX_RATINGS_PER_APP,
      canViewPlayers,
      dailyTrend,
      reviews,
      players,
    };
  }
export async function miniAppsEngagementService_sendRoomInvites(this: MiniAppsEngagementService, user: AuthUser, appId: string, input: {
      toUserIds: string[];
      roomId: string;
      roomName?: string;
      message?: string;
      mode?: `${WorkspaceDisplayMode}`;
      expiresInSeconds?: number;
      meta?: Record<string, unknown>;
      appNameHint?: string;
    }): Promise<{
    ok: true;
    appId: string;
    roomId: string;
    expiresAt: string;
    sent: Array<{ userId: string; displayName: string; inviteId: string }>;
  }> {
    const roomId = input.roomId.trim();
    if (!roomId || roomId.length > 128) {
      throw new BadRequestException('房间号长度需在 1~128 字符之间');
    }
    if (user.isTestAccount) {
      throw new BadRequestException('受控测试账号不可向正式成员发送组队邀请');
    }

    const targets = Array.from(
      new Set(input.toUserIds.map((id) => id.trim()).filter((id) => id && id !== user.userId)),
    );
    if (targets.length === 0) {
      throw new BadRequestException('请至少选择一位其他工作室成员发起邀请');
    }
    if (targets.length > 8) {
      throw new BadRequestException('单次最多同时邀请 8 位队友');
    }

    // 简单滑动窗口防刷（10 分钟最多发送 15 份组队邀请）
    const nowMs = Date.now();
    const recent = (this.inviteRateMap.get(user.userId) ?? []).filter(
      (ts) => nowMs - ts < INVITE_RATE_WINDOW_MS,
    );
    if (recent.length + targets.length > INVITE_RATE_MAX_SENT) {
      throw new BadRequestException('发送组队邀请过于频繁，请稍后再试（10 分钟内最多 15 人次）');
    }

    const [app, validMembers] = await Promise.all([
      this.appRepo.findOne({ where: { id: appId } }),
      this.memberRepo.find({
        where: { userId: In(targets), isActive: true },
        select: { userId: true, username: true, displayName: true, avatar: true },
      }),
    ]);

    if (app?.status === 'deleted') throw new NotFoundException('工坊作品不存在');
    if (validMembers.length === 0) {
      throw new BadRequestException('未找到有效的受邀工作室成员');
    }

    const appName = app?.name || input.appNameHint?.trim() || appId;
    const appIconUrl = app?.iconUrl || '';
    const roomName = (input.roomName ?? '').trim().slice(0, 64);
    const customMsg = (input.message ?? '').trim().slice(0, 140);
    const ttlSeconds = Math.min(3600, Math.max(60, Math.round(input.expiresInSeconds ?? 600)));
    const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();

    const sent: Array<{ userId: string; displayName: string; inviteId: string }> = [];
    for (const member of validMembers) {
      const notif = await this.notifications.createAndPush({
        sourceApp: 'orbit',
        eventType: NotificationKind.HubRoomInvite,
        title: `${user.displayName} 邀请你加入《${appName}》组队`,
        body:
          customMsg ||
          `房间：${roomName || roomId} · 点击「接受并进房」立即打开并加入对局`,
        payload: {
          appId,
          appName,
          appIconUrl,
          roomId,
          roomName: roomName || undefined,
          mode: input.mode,
          message: customMsg || undefined,
          meta: input.meta ?? undefined,
          inviterId: user.userId,
          inviterUsername: user.username,
          inviterName: user.displayName,
          inviterAvatar: user.avatar,
          expiresAt,
        },
        targetUserId: member.userId,
        actionStatus: 'pending',
      });
      sent.push({
        userId: member.userId,
        displayName: member.displayName || member.username,
        inviteId: notif.id,
      });
      recent.push(nowMs);
    }

    this.inviteRateMap.set(user.userId, recent);

    return {
      ok: true,
      appId,
      roomId,
      expiresAt,
      sent,
    };
  }
export async function miniAppsEngagementService_endPlaySession(this: MiniAppsEngagementService, user: AuthUser, appId: string, durationSeconds = 0): Promise<{
    ok: true;
    tracked: boolean;
    playCount?: number;
    myPlayCount?: number;
    ratingChances?: number;
    dailyRatingsRemaining?: number;
  }> {
    await this.clearPresence(user, appId);

    const safeDur = Math.max(0, Math.min(24 * 3600, Math.round(Number(durationSeconds) || 0)));
    const now = new Date();
    const isTest = Boolean(user.isTestAccount);

    const result = await this.dataSource.transaction(
      async (manager) => {
        // 受控测试账号游玩绝不递增公开总游玩次数 mini_apps.play_count，避免污染正式作品热度
        let appRow: { playCount: number; ownerId: string } | null = null;
        if (isTest) {
          const found = await manager.findOne(MiniAppEntity, {
            where: { id: appId },
            select: { id: true, status: true, playCount: true, ownerId: true },
          });
          if (found && found.status !== 'deleted') {
            appRow = { playCount: Number(found.playCount ?? 0), ownerId: found.ownerId };
          }
        } else {
          const upd = await manager
            .createQueryBuilder()
            .update(MiniAppEntity)
            .set({ playCount: () => 'play_count + 1' })
            .where('id = :appId AND status <> :deleted', { appId, deleted: 'deleted' })
            // TypeORM .returning(string[]) 按实体属性名映射为物理列 ("play_count", "owner_id")
            .returning(['playCount', 'ownerId'])
            .execute();
          const rawRow = (upd.raw as Array<{ play_count?: number; playCount?: number; owner_id?: string; ownerId?: string }> | undefined)?.[0];
          if (rawRow) {
            appRow = {
              playCount: Number(rawRow.play_count ?? rawRow.playCount ?? 0),
              ownerId: String(rawRow.owner_id ?? rawRow.ownerId ?? ''),
            };
          }
        }
        if (!appRow) return null;

        const [playRow] = (await manager.query(
          `INSERT INTO mini_app_play_records
             (app_id, user_id, play_count, total_duration_seconds, last_session_seconds, first_played_at, last_played_at)
           VALUES ($1, $2, 1, $3, $3, $4, $4)
           ON CONFLICT (app_id, user_id) DO UPDATE SET
             play_count = mini_app_play_records.play_count + 1,
             total_duration_seconds = mini_app_play_records.total_duration_seconds + EXCLUDED.last_session_seconds,
             last_session_seconds = EXCLUDED.last_session_seconds,
             last_played_at = EXCLUDED.last_played_at
           RETURNING play_count::int AS "myPlayCount"`,
          [appId, user.userId, safeDur, now],
        )) as Array<{ myPlayCount: number }>;

        // 按东八区自然日聚合每日游玩统计（测试号不写入日趋势表，避免污染折线图与热力图）
        if (!isTest) {
          const dayKey = shanghaiDateKey(now);
          await manager.query(
            `INSERT INTO mini_app_play_daily
               (app_id, day_key, user_id, play_count, total_duration_seconds)
             VALUES ($1, $2, $3, 1, $4)
             ON CONFLICT (app_id, day_key, user_id) DO UPDATE SET
               play_count = mini_app_play_daily.play_count + 1,
               total_duration_seconds = mini_app_play_daily.total_duration_seconds + EXCLUDED.total_duration_seconds`,
            [appId, dayKey, user.userId, safeDur],
          );
        }

        let chances = 0;
        if (appRow.ownerId !== user.userId) {
          // 封顶 1 次评分机会，不叠加
          const [ratingRow] = (await manager.query(
            `INSERT INTO mini_app_ratings
               (app_id, user_id, score, comment, rating_chances, rated_count, last_rated_day, today_rated_count, updated_at)
             VALUES ($1, $2, NULL, '', 1, 0, '', 0, $3)
             ON CONFLICT (app_id, user_id) DO UPDATE SET
               rating_chances = 1,
               updated_at = EXCLUDED.updated_at
             RETURNING rating_chances::int AS "ratingChances"`,
            [appId, user.userId, now],
          )) as Array<{ ratingChances: number }>;
          chances = Number(ratingRow?.ratingChances ?? 1);
        }

        return {
          playCount: appRow.playCount,
          myPlayCount: Number(playRow?.myPlayCount ?? 1),
          ratingChances: chances,
        };
      },
    );
    if (!result) return { ok: true, tracked: false };

    const today = shanghaiDateKey(now);
    const globalUsed = await this.getUserDailyRatingCount(user.userId, today);

    return {
      ok: true,
      tracked: true,
      ...result,
      dailyRatingsRemaining: Math.max(0, DAILY_MAX_RATINGS_GLOBAL - globalUsed),
    };
  }
