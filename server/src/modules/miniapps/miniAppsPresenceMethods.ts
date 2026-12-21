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
