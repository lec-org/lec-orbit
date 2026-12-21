import { CardActionKind } from '../../common/business-enums.js';
import { AttendanceState, PunchMemberState } from '../../common/business-enums.js';
/**
 * 卡牌工坊服务（PostgreSQL TypeORM 版 + 完整 27 张卡牌引擎 + 统一 coin 乐币原子账本）：
 * - 完整覆盖 27 张卡效果引擎、加速卡签退自动结算、跨周归档、防御/赠卡/互动回执与已读确认、三档融拆卡；
 * - 付费抽卡对接新版统一 coin 乐币（60 乐币/抽、十连 600 乐币，每周免费 2 抽 + 赠礼抽优先，
 *   基础每周付费上限 20 抽，叠加当周达标超额打卡与达标后加时卡上限），
 *   与游戏状态更新在同一 PostgreSQL 事务内原子提交；
 * - GET /cards/me 返回前端兼容的 points 对象（balance = 统一乐币余额，earned/spent = 本周乐币流水）。
 */
import { createHash, randomInt, randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, MoreThanOrEqual, Not, Repository, type EntityManager } from 'typeorm';
import { z } from 'zod';
import { getShanghaiWeekKey } from '../../common/utils/week-key.js';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { EconomyLedgerService } from '../economy/economy-ledger.service.js';
import { S3StorageService } from '../storage/s3-storage.service.js';
import { PunchAssessmentWeekEntity } from './entities/punch-assessment.entities.js';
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
import { PunchAuthGuard, PunchCurrentUser, type PunchAuthUser } from './punch-auth.guard.js';
import {
  advanceGameState,
  applyGameAction,
  ASSESSMENT_TARGET_CARDS,
  BATCH_FUSE_MAX_GROUPS,
  CARD_CATALOG,
  CARD_CONVERSION_RULES,
  CARD_PITY_LIMITS,
  CARD_SSR_SOFT_PITY_START,
  COIN_COST_PER_DRAW,
  createGameState,
  getCardTargetMode,
  getEffectiveCardDrawWeights,
  getPlayerWeek,
  getWeeklyPaidDrawLimitBreakdown,
  isCardCopyable,
  normalizeGameState,
  resolveConversionBoostTier,
  resolveInternalCardId,
  toPublicCardId,
  WEEKLY_FREE_DRAWS,
  type CardConversionBoostTier,
  type CardConversionPair,
  type CardDefinition,
  type CardRarity,
  type GameContext,
  type GameState,
  type PlayerWeek,
} from './punch-card-engine.js';
import {
  assessmentEnrollYears,
  comprehensiveDurationSeconds,
  isValidEnrollmentYear,
  newObjectIdHex,
} from './punch-shared.util.js';
import { addShanghaiDays, shanghaiDayStartMs } from './punch-title-engine.js';
import { PunchTitlesService } from './punch-titles.service.js';
import { PunchUsersService } from './punch-users.service.js';
import { punchCardsService_buildView, punchCardsService_loadEvents, punchCardsService_buildContext, punchCardsService_refreshTeamState } from './punchCardsGameState.js';
import { punchCardsService_performActionWithView } from './punchCardsActionMethods.js';
import type { PunchCardsService } from './punch-cards.service.js';

export { CARD_CATALOG, type CardDefinition, type CardRarity };

export async function punchCardsService_getTeamWeekEntertainment(this: PunchCardsService, teamId: string, weekKey: string): Promise<Record<string, number>> {
    let game = await this.gameRepo.findOne({ where: { teamId } });
    if (!game) return {};
    const state = normalizeGameState(game.state);
    const currentWeek = getShanghaiWeekKey(new Date());
    if (
      weekKey === currentWeek ||
      Object.values(state.members).some((m) =>
        m.weeks?.[weekKey]?.accelerationAt !== undefined || (m.pendingCapsules?.[weekKey] ?? 0) > 0
      ) ||
      (state.teamAuras ?? []).some((a) => !a.settled && a.week === weekKey)
    ) {
      game = (await this.refreshTeamState(teamId)).game;
    }

    const archived = await this.weekArchiveRepo.find({ where: { teamId, weekKey } });
    const values: Record<string, number> = {};
    for (const row of archived) {
      const secs = Number((row.week as { entertainmentSeconds?: number } | null)?.entertainmentSeconds ?? 0);
      if (Number.isFinite(secs)) values[row.userId] = secs;
    }

    const latestState = normalizeGameState(game.state);
    for (const [uid, member] of Object.entries(latestState.members)) {
      if (member.weeks?.[weekKey]) {
        values[uid] = Number(member.weeks[weekKey].entertainmentSeconds ?? 0);
      } else {
        values[uid] ??= 0;
      }
    }
    return values;
  }
export async function punchCardsService_getTeamWeekBaseSeconds(this: PunchCardsService, teamId: string, weekKey: string): Promise<Record<string, number>> {
    const [recRows, adjRows] = await Promise.all([
      this.sessionRepo.query(
        `SELECT user_id AS "userId", COALESCE(SUM(duration_seconds), 0)::int AS secs
         FROM punch_attendance_sessions
         WHERE team_id = $1 AND week_key = $2 AND status = 'completed' AND duration_seconds > 0 AND duration_seconds < 18000
         GROUP BY user_id`,
        [teamId, weekKey],
      ) as Promise<Array<{ userId: string; secs: number }>>,
      this.adjRepo.query(
        `SELECT user_id AS "userId", COALESCE(SUM(signed_duration_seconds), 0)::int AS secs
         FROM punch_attendance_duration_adjustments
         WHERE team_id = $1 AND week_key = $2
         GROUP BY user_id`,
        [teamId, weekKey],
      ) as Promise<Array<{ userId: string; secs: number }>>,
    ]);

    const result: Record<string, number> = {};
    for (const row of recRows) {
      result[row.userId] = (result[row.userId] ?? 0) + Number(row.secs ?? 0);
    }
    for (const row of adjRows) {
      result[row.userId] = (result[row.userId] ?? 0) + Number(row.secs ?? 0);
    }
    return result;
  }

