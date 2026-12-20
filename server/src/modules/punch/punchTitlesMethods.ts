import { PunchMemberState } from '../../common/business-enums.js';
/**
 * 工作室称号系统服务（PostgreSQL TypeORM 版，完整实现 29 项自动判定称号、
 * 课表快照与兜底接入、GitHub Release PR 贡献者统计、长期称号原子持久化、显隐开关、30 秒团队快照 single-flight 缓存与全员亮牌徽章映射）。
 */
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Logger,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { z } from 'zod';
import { getShanghaiWeekKey } from '../../common/utils/week-key.js';
import {
  MemberBusySnapshotEntity,
  type BusyScheduleSnapshot,
} from '../calendar/entities/member-busy-snapshot.entity.js';
import { EconomyLedgerService } from '../economy/economy-ledger.service.js';
import { OrbitMemberEntity } from '../roster/entities/orbit-member.entity.js';
import {
  PunchAttendanceSessionEntity,
  PunchDurationAdjustmentEntity,
} from './entities/punch-attendance.entities.js';
import {
  PunchCardActionArchiveEntity,
  PunchCardGameEntity,
  PunchCardWeekArchiveEntity,
} from './entities/punch-cards.entities.js';
import { PunchUserEntity } from './entities/punch-core.entities.js';
import { PunchTitleAchievementEntity } from './entities/punch-title-achievement.entity.js';
import { GitHubContributorSyncService } from './github-contributor-sync.service.js';
import { PunchAuthGuard, PunchCurrentUser, type PunchAuthUser } from './punch-auth.guard.js';
import { CARD_CATALOG } from './punch-card-engine.js';
import { assessmentEnrollYears } from './punch-shared.util.js';
import {
  TITLE_BY_ID,
  TITLE_CATALOG,
  TITLE_TIER_BASE,
  computeTitleAchievementTier,
  formatTitleTierText,
  toMemberTitleBadge,
  type MemberTitleBadge,
  type TitleAchievementTier,
  type TitleDefinition,
  type TitleEvaluationItem,
} from './punch-title-catalog.js';
import {
  addShanghaiDays,
  evaluateTeamTitles,
  extractAngelDevilEventFromReceipt,
  extractCardInteractionsFromReceipt,
  extractGambleEventFromReceipt,
  extractNonOverlappingStreakKeys,
  getTitleLookbackStartDate,
  hasSsrPityInReceipt,
  projectMemberTitleDisplay,
  shanghaiDayStartMs,
  type MemberTitleEvaluation,
  type TitleEngineAngelDevilEvent,
  type TitleEngineCardInteraction,
  type TitleEngineGambleEvent,
  type TitleEngineSession,
} from './punch-title-engine.js';
import { PunchUsersService } from './punch-users.service.js';
import type { PunchTitlesService } from './punch-titles.service.js';

export {
  TITLE_BY_ID,
  TITLE_CATALOG,
  TITLE_TIER_BASE,
  computeTitleAchievementTier,
  formatTitleTierText,
  toMemberTitleBadge,
  evaluateTeamTitles,
  extractAngelDevilEventFromReceipt,
  extractCardInteractionsFromReceipt,
  extractGambleEventFromReceipt,
  extractNonOverlappingStreakKeys,
  hasSsrPityInReceipt,
  type MemberTitleBadge,
  type TitleAchievementTier,
  type TitleDefinition,
  type TitleEvaluationItem,
};

const TEAM_CACHE_TTL_MS = 30_000;

interface CachedTeamTitles {
  computedAt: number;
  weekKey: string;
  byUserId: Map<string, MemberTitleEvaluation>;
}

const EquipTitleSchema = z.object({
  titleId: z.string().trim().nullable().optional(),
});

const ToggleTitleVisibilitySchema = z.object({
  titleId: z.string().trim().min(1),
  hidden: z.boolean(),
});

interface CardTitleDataBundle {
  currentWeekCardInteractions: TitleEngineCardInteraction[];
  gambleEventsByUser: Map<string, TitleEngineGambleEvent[]>;
  angelDevilEventsByUser: Map<string, TitleEngineAngelDevilEvent[]>;
  ssrPityUsers: Set<string>;
  ssrPityReceiptKeysByUser: Map<string, string[]>;
  discoveredCardCountByUser: Map<string, number>;
  entertainmentByUserWeek: Map<string, number>;
}


export async function punchTitlesService_loadCardTitleDataBundle(this: PunchTitlesService, teamId: string, members: PunchUserEntity[], weekKeys: string[], currentWeekStartMs: number): Promise<CardTitleDataBundle> {
    const currentWeekStartIso = new Date(currentWeekStartMs).toISOString();
    // 卡牌成就支持按次或按轮次累计升阶，历史回执由 SQL 按活跃应考成员和卡牌过滤。
    const activeMemberIds = members.map((m) => m.id);
    const needSsrPityUserIds = activeMemberIds;
    const needGambleUserIds = activeMemberIds;

    const [
      game,
      archivedWeeks,
      weekArchivedReceipts,
      gambleArchivedReceipts,
      ssrPityRows,
      angelDevilArchivedReceipts,
      ...tradeSummaries
    ] = await Promise.all([
      this.cardGameRepo.findOne({ where: { teamId } }),
      this.cardWeekArchiveRepo.find({
        where: { teamId, weekKey: In(weekKeys) },
      }),
      // 1. 仅拉取本周归档回执（用于「吕洞宾」「龙王」跨人交互）
      this.cardActionArchiveRepo.query(
        `SELECT receipt_key AS "receiptKey",
                actor_id AS "actorId",
                at,
                result,
                gift
         FROM punch_card_action_receipts
         WHERE team_id = $1 AND at >= $2`,
        [teamId, currentWeekStartIso],
      ) as Promise<
        Array<{
          receiptKey: string;
          actorId: string;
          at: string;
          result: Record<string, unknown> | null;
          gift: Record<string, unknown> | null;
        }>
      >,
      // 2. 仅拉取未双双持久化赌狗称号成员的历史赌狗卡回执
      needGambleUserIds.length > 0
        ? (this.cardActionArchiveRepo.query(
            `SELECT receipt_key AS "receiptKey",
                    actor_id AS "actorId",
                    at,
                    result
             FROM punch_card_action_receipts
             WHERE team_id = $1
               AND actor_id = ANY($2::text[])
               AND result->>'action' = 'use'
               AND (
                 result->'actionCard'->>'id' IN ('n-gamble', 'card-03')
                 OR result->'actionCard'->>'name' = '我赌你的枪里没有子弹'
               )`,
            [teamId, needGambleUserIds],
          ) as Promise<
            Array<{
              receiptKey: string;
              actorId: string;
              at: string;
              result: Record<string, unknown> | null;
            }>
          >)
        : Promise.resolve([]),
      // 3. 仅查询触发过 SSR 大保底的 (actor_id, receipt_key) 轻量键对，不拉取 JSONB 正文，用于按次累计升阶
      needSsrPityUserIds.length > 0
        ? (this.cardActionArchiveRepo.query(
            `SELECT actor_id AS "actorId",
                    receipt_key AS "receiptKey"
             FROM punch_card_action_receipts
             WHERE team_id = $1
               AND actor_id = ANY($2::text[])
               AND result->>'action' = 'draw'
               AND COALESCE((result->>'ssrPity')::boolean, false) = true`,
            [teamId, needSsrPityUserIds],
          ) as Promise<Array<{ actorId: string; receiptKey: string }>>)
        : Promise.resolve([]),
      // 4. 仅拉取天使卡与万箭穿心的历史使用回执，由纯引擎判定是否有效发动。
      activeMemberIds.length > 0
        ? (this.cardActionArchiveRepo.query(
            `SELECT receipt_key AS "receiptKey",
                    actor_id AS "actorId",
                    at,
                    result
             FROM punch_card_action_receipts
             WHERE team_id = $1
               AND actor_id = ANY($2::text[])
               AND result->>'action' = 'use'
               AND (
                 result->'actionCard'->>'id' IN ('sr-angel', 'card-12', 'ssr-arrows', 'card-21')
                 OR result->'actionCard'->>'name' IN ('天使卡', '万箭穿心')
               )`,
            [teamId, activeMemberIds],
          ) as Promise<
            Array<{
              receiptKey: string;
              actorId: string;
              at: string;
              result: Record<string, unknown> | null;
            }>
          >)
        : Promise.resolve([]),
      ...weekKeys.map((wk) => this.economyLedger.getWeeklyTradeMinutesSummary(wk)),
    ]);

    // 1. 娱乐时长 + 交易时长
    const cardByUserWeek = new Map<string, number>();
    for (const row of archivedWeeks) {
      const secs = Number(
        (row.week as { entertainmentSeconds?: number } | null)?.entertainmentSeconds ?? 0,
      );
      if (Number.isFinite(secs)) {
        cardByUserWeek.set(`${row.userId}:${row.weekKey}`, secs);
      }
    }

    const discoveredCardCountByUser = new Map<string, number>();
    const stateMembers = (game?.state?.members ?? {}) as Record<
      string,
      {
        discovered?: string[];
        weeks?: Record<string, { entertainmentSeconds?: number }>;
      }
    >;
    for (const [uid, mState] of Object.entries(stateMembers)) {
      if (Array.isArray(mState?.discovered)) {
        discoveredCardCountByUser.set(uid, new Set(mState.discovered).size);
      }
      for (const wk of weekKeys) {
        const weekEntry = mState?.weeks?.[wk];
        if (weekEntry && typeof weekEntry.entertainmentSeconds === 'number') {
          cardByUserWeek.set(`${uid}:${wk}`, weekEntry.entertainmentSeconds);
        }
      }
    }

    const entertainmentByUserWeek = new Map<string, number>();
    weekKeys.forEach((wk, idx) => {
      const summary = tradeSummaries[idx];
      const tradeMap = new Map(
        (summary?.items ?? []).map((item) => [item.userId, item.tradeMinutes]),
      );
      for (const member of members) {
        const cardSec = cardByUserWeek.get(`${member.id}:${wk}`) ?? 0;
        const tradeMin = tradeMap.get(member.logtoUserId || member.id) ?? 0;
        const totalEnt = cardSec + (summary?.affectsAssessment ? tradeMin * 60 : 0);
        if (totalEnt !== 0) {
          entertainmentByUserWeek.set(`${member.id}:${wk}`, totalEnt);
        }
      }
    });

    // 2. 合并按需下推的归档结果与实时 game.receipts（按 receiptKey 分别去重）
    const currentWeekCardInteractions: TitleEngineCardInteraction[] = [];
    const gambleEventsByUser = new Map<string, TitleEngineGambleEvent[]>();
    const angelDevilEventsByUser = new Map<string, TitleEngineAngelDevilEvent[]>();
    const ssrPityUsers = new Set<string>();
    const ssrPityKeySetByUser = new Map<string, Set<string>>();
    const addSsrPityKey = (uid: string, rk: string) => {
      ssrPityUsers.add(uid);
      let set = ssrPityKeySetByUser.get(uid);
      if (!set) {
        set = new Set<string>();
        ssrPityKeySetByUser.set(uid, set);
      }
      set.add(rk);
    };
    for (const row of ssrPityRows) {
      if (row.actorId) {
        addSsrPityKey(row.actorId, row.receiptKey || `archive:${row.actorId}`);
      }
    }
    const seenWeekReceiptKeys = new Set<string>();
    const seenGambleReceiptKeys = new Set<string>();
    const seenAngelDevilReceiptKeys = new Set<string>();
    const addAngelDevilEvent = (receipt: Parameters<typeof extractAngelDevilEventFromReceipt>[0]) => {
      const { actorId, receiptKey } = receipt;
      if (!actorId || seenAngelDevilReceiptKeys.has(receiptKey)) return;
      seenAngelDevilReceiptKeys.add(receiptKey);
      const event = extractAngelDevilEventFromReceipt(receipt);
      if (!event) return;
      const list = angelDevilEventsByUser.get(actorId) ?? [];
      list.push(event);
      angelDevilEventsByUser.set(actorId, list);
    };

    for (const row of weekArchivedReceipts) {
      if (row.receiptKey) seenWeekReceiptKeys.add(row.receiptKey);
      const atMs = row.at ? Date.parse(row.at) : Number.NaN;
      if (!Number.isNaN(atMs) && atMs >= currentWeekStartMs) {
        currentWeekCardInteractions.push(
          ...extractCardInteractionsFromReceipt({
            actorId: row.actorId,
            at: row.at,
            result: row.result,
            gift: row.gift,
          }),
        );
      }
    }

    for (const row of gambleArchivedReceipts) {
      if (row.receiptKey) seenGambleReceiptKeys.add(row.receiptKey);
      const gamble = extractGambleEventFromReceipt({
        actorId: row.actorId,
        at: row.at,
        result: row.result,
      });
      if (gamble) {
        const list = gambleEventsByUser.get(gamble.actorId) ?? [];
        list.push(gamble.event);
        gambleEventsByUser.set(gamble.actorId, list);
      }
    }
    for (const row of angelDevilArchivedReceipts) {
      addAngelDevilEvent(row);
    }

    const receipts = game?.receipts as
      | Record<
          string,
          {
            actorId?: string;
            at?: string;
            result?: Record<string, unknown>;
            gift?: Record<string, unknown>;
          }
        >
      | undefined;
    if (receipts && typeof receipts === 'object') {
      for (const [key, receipt] of Object.entries(receipts)) {
        if (!receipt) continue;
        if (!seenWeekReceiptKeys.has(key)) {
          const atMs = receipt.at ? Date.parse(receipt.at) : Number.NaN;
          if (!Number.isNaN(atMs) && atMs >= currentWeekStartMs) {
            currentWeekCardInteractions.push(...extractCardInteractionsFromReceipt(receipt));
          }
        }
        if (!seenGambleReceiptKeys.has(key)) {
          const gamble = extractGambleEventFromReceipt(receipt);
          if (gamble) {
            const list = gambleEventsByUser.get(gamble.actorId) ?? [];
            list.push(gamble.event);
            gambleEventsByUser.set(gamble.actorId, list);
          }
        }
        addAngelDevilEvent({ ...receipt, receiptKey: key });
        if (receipt.actorId && hasSsrPityInReceipt(receipt)) {
          addSsrPityKey(receipt.actorId, key);
        }
      }
    }

    const ssrPityReceiptKeysByUser = new Map<string, string[]>();
    for (const [uid, keySet] of ssrPityKeySetByUser.entries()) {
      ssrPityReceiptKeysByUser.set(uid, [...keySet]);
    }

    return {
      currentWeekCardInteractions,
      gambleEventsByUser,
      angelDevilEventsByUser,
      ssrPityUsers,
      ssrPityReceiptKeysByUser,
      discoveredCardCountByUser,
      entertainmentByUserWeek,
    };
  }
