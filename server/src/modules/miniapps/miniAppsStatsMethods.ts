import { NotificationKind, WorkspaceDisplayMode } from '../../common/business-enums.js';
import { BadRequestException, Inject, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Redis } from 'ioredis';
import { DataSource, In, Repository } from 'typeorm';
import { APP_CONFIG } from '../../config/env.config.js';
import type { AppConfig } from '../../config/env.config.js';
import type { AuthUser } from '../auth/auth.types.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { RealtimeHub } from '../realtime/realtime.hub.js';
import { OrbitMemberEntity } from '../roster/entities/orbit-member.entity.js';
import { MiniAppEntity } from './entities/mini-app.entity.js';
import { MiniAppPlayDailyEntity } from './entities/mini-app-play-daily.entity.js';
import { MiniAppPlayRecordEntity } from './entities/mini-app-play-record.entity.js';
import { MiniAppRatingEntity } from './entities/mini-app-rating.entity.js';
import type { MiniAppsEngagementService } from './miniapps-engagement.service.js';
import { DAILY_MAX_RATINGS_GLOBAL, DAILY_MAX_RATINGS_PER_APP, INVITE_RATE_WINDOW_MS, INVITE_RATE_MAX_SENT, shanghaiDateKey } from './miniappsEngagementShared.js';
import type { MiniAppReviewDTO, MiniAppPlayerStatDTO, MiniAppDailyTrendPointDTO, MiniAppStatsDTO } from './miniappsEngagementShared.js';
export { DAILY_MAX_RATINGS_GLOBAL, DAILY_MAX_RATINGS_PER_APP, shanghaiDateKey, computeBayesianScore } from './miniappsEngagementShared.js';
export type { ActiveHubPlayerDTO, MiniAppCatalogEngagementSummary, MiniAppReviewDTO, MiniAppPlayerStatDTO, MiniAppDailyTrendPointDTO, MiniAppStatsDTO, MiniAppLeaderboardItemDTO } from './miniappsEngagementShared.js';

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
