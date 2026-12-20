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
import { punchCardsService_buildView, punchCardsService_loadEvents, punchCardsService_buildContext, punchCardsService_refreshTeamState } from './punchCardsMethods.js';
import { punchCardsService_performActionWithView } from './punchCardsMethods2.js';
import type { PunchCardsService } from './punch-cards.service.js';

export { CARD_CATALOG, type CardDefinition, type CardRarity };

const BoostTierSchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
const RequestKeySchema = z.string().trim().min(1).max(128);
const ConversionScopeSchema = z.string().length(64);

const SingleCardActionSchema = z.object({
  action: z.enum(['draw', 'gift', 'use', 'fuse', 'split']),
  count: z.union([z.literal(1), z.literal(10)]).optional(),
  cardId: z.string().optional(),
  secondCardId: z.string().min(1).optional(),
  boost: z.boolean().optional(),
  boostTier: BoostTierSchema.optional(),
  conversionScope: ConversionScopeSchema.optional(),
  targetId: z.string().optional(),
  secondTargetId: z.string().optional(),
  targetMemberKey: z.string().optional(),
  copyCardId: z.string().optional(),
  requestKey: RequestKeySchema.optional(),
  pairs: z.never().optional(),
  rarity: z.never().optional(),
}).refine(
  (input) => (input.action === 'fuse') === (input.secondCardId !== undefined),
  '融卡需要第二张材料卡，其他操作无需指定第二张材料',
).refine((input) => {
  if (input.action !== 'fuse' && input.action !== 'split') {
    return (
      input.boost === undefined &&
      input.boostTier === undefined &&
      input.conversionScope === undefined
    );
  }
  if (input.boost !== undefined && input.boostTier !== undefined && input.boost !== (input.boostTier > 0)) {
    return false;
  }
  return Boolean(input.cardId && input.requestKey && input.conversionScope) &&
    input.count === undefined && input.targetId === undefined &&
    input.secondTargetId === undefined && input.targetMemberKey === undefined &&
    input.copyCardId === undefined;
}, '融卡和拆卡需要材料、操作编号及背包身份');

const BatchFuseActionSchema = z.strictObject({
  action: z.literal('fuse-batch'),
  requestKey: RequestKeySchema,
  conversionScope: ConversionScopeSchema,
  rarity: z.enum(['N', 'R', 'SR']),
  pairs: z.array(z.strictObject({
    cardId: z.string().min(1),
    secondCardId: z.string().min(1),
  })).min(1).max(BATCH_FUSE_MAX_GROUPS),
  boostTier: BoostTierSchema.optional(),
});
const CardActionSchema = z.discriminatedUnion('action', [SingleCardActionSchema, BatchFuseActionSchema]);

const AckIdsSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(100),
});

interface CardNoticePerson {
  id: string;
  username: string;
  displayName: string;
}

interface CardNoticeCard {
  id: string;
  name: string;
  rarity: CardRarity;
}

interface CardEventResult {
  action?: z.infer<typeof CardActionSchema>['action'];
  actionCard?: CardNoticeCard;
  copiedCard?: CardNoticeCard;
  effects?: CardReceiptInteraction['notice']['effects'];
  message?: string;
  gainedCardId?: string;
  gainedCardIds?: string[];
  drawCards?: CardNoticeCard[];
  drawCount?: number;
  ssrPity?: boolean;
  radianceCount?: number;
}

/** 只从结算回执还原奖励，不能用当前库存猜测历史抽卡，也不能将融拆所得算作抽卡。 */
function describeDraw(result: CardEventResult) {
  const ids = result.gainedCardIds ?? [result.gainedCardId];
  if (!Array.isArray(ids) || (ids.length !== 1 && ids.length !== 10) ||
      (result.drawCount !== undefined && result.drawCount !== ids.length)) return;
  const cards: CardNoticeCard[] = [];
  if (result.drawCards) {
    if (result.drawCards.length !== ids.length) return;
    for (const [index, card] of result.drawCards.entries()) {
      if (card.id !== ids[index]) return;
      cards.push(card);
    }
  } else {
    // 旧回执只有编号，曾经调级的卡不能将现在的稀有度当作当时的奖励。
    for (const id of ids) {
      if (typeof id !== 'string') return;
      const internalId = resolveInternalCardId(id);
      const card = CARD_CATALOG.find((item) => item.id === internalId);
      if (!card) return;
      cards.push({ id: toPublicCardId(card.id), name: card.name, rarity: card.rarity });
    }
  }
  const ssrPity = result.ssrPity === true;
  const radianceCount = result.radianceCount ?? 0;
  const labels = cards.map((card) => `${card.rarity}「${card.name}」`);
  const title = cards.length === 10 ? '十连抽' : '抽卡';
  return {
    draw: { cards, count: cards.length, ssrPity, radianceCount, fromCatalog: !result.drawCards },
    message: `${title}获得 ${labels.join('、')}${ssrPity ? ' · SSR 保底' : ''}${radianceCount ? ' · 捕获明光' : ''}${result.drawCards ? '' : '（稀有度按当前图鉴显示）'}`,
  };
}

interface CardReceiptGift {
  recipientId: string;
  notice: {
    at: string;
    sender: CardNoticePerson;
    card: CardNoticeCard;
  };
}

interface CardReceiptDefense {
  recipientId: string;
  notice: {
    at: string;
    events: Array<{
      attacker: CardNoticePerson;
      attackCard: CardNoticeCard;
      defenseCard: CardNoticeCard;
      outcome: 'blocked' | 'reflected';
    }>;
    randomlySelected?: boolean;
    effects?: unknown[];
  };
}

interface CardReceiptInteraction {
  recipientId: string;
  notice: {
    at: string;
    sender: CardNoticePerson;
    card: CardNoticeCard;
    randomlySelected?: boolean;
    effects: Array<{
      target: CardNoticePerson;
      actualTarget?: CardNoticePerson;
      kind: string;
      outcome: string;
      deltaSeconds?: number;
      detail?: string;
    }>;
  };
}

type CardEventPart = string | { member: Pick<CardNoticePerson, 'username' | 'displayName'> }
  | { card: CardNoticeCard } | { deltaSeconds: number };

interface CardActivity {
  id: string;
  at: string;
  message: string;
  kind?: CardEventResult['action'] | 'defense' | 'interaction';
  parts?: CardEventPart[];
  draw?: NonNullable<ReturnType<typeof describeDraw>>['draw'];
}

function mention({ username, displayName }: CardNoticePerson) {
  return { member: { username, displayName } };
}

function appendEffects(parts: CardEventPart[], effects: CardReceiptInteraction['notice']['effects']) {
  for (const effect of effects) {
    parts.push('；', mention(effect.target), '：');
    if (effect.outcome === 'blocked') {
      parts.push('被防御或免疫抵消');
      continue;
    }
    if (effect.outcome === 'reflected' && effect.actualTarget) {
      parts.push('反弹至 ', mention(effect.actualTarget), '，');
    }
    if (effect.kind === CardActionKind.Time && effect.outcome !== 'no-effect' && typeof effect.deltaSeconds === 'number') {
      parts.push({ deltaSeconds: effect.deltaSeconds });
    } else {
      parts.push(effect.detail ?? '未产生时长变化');
    }
  }
}

/** 原客户端继续读取 message，新客户端不必从显示名和标点反推成员身份。 */
function describeEvent(parts: CardEventPart[]) {
  const message = parts.map((part) => {
    if (typeof part === 'string') return part;
    if ('member' in part) return `${part.member.displayName}（${part.member.username}）`;
    if ('card' in part) return `「${part.card.name}」`;
    return `${part.deltaSeconds < 0 ? '扣除' : '增加'} ${Math.abs(part.deltaSeconds) / 60} 分钟`;
  }).join('');
  return { parts, message };
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function stableDigest(value: unknown): string {
  return sha256Hex(
    JSON.stringify(value, (_key, item) =>
      item && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(
            Object.keys(item as Record<string, unknown>)
              .sort()
              .map((k) => [k, (item as Record<string, unknown>)[k]]),
          )
        : item,
    ),
  );
}

function cardActionHash(input: {
  action: string;
  cardId?: string;
  secondCardId?: string;
  boost?: boolean;
  boostTier?: CardConversionBoostTier;
  targetId?: string;
  secondTargetId?: string;
  copyCardId?: string;
  count?: number;
  rarity?: CardRarity;
  pairs?: CardConversionPair[];
}): string {
  const boostTier = resolveConversionBoostTier(input);
  const resolveCardActionHash = () => {
    if (boostTier === 1) {
      return { boost: true };
    }
    if (boostTier > 1) {
      return { boostTier };
    }
    return {};
  };
  return sha256Hex(
    JSON.stringify({
      action: input.action,
      cardId: input.cardId ?? null,
      targetId: input.targetId ?? null,
      secondTargetId: input.secondTargetId ?? null,
      ...(input.copyCardId ? { copyCardId: input.copyCardId } : {}),
      ...(input.count !== undefined && input.count !== 1 ? { count: input.count } : {}),
      ...(input.secondCardId ? { secondCardId: input.secondCardId } : {}),
      ...resolveCardActionHash(),
      ...(input.rarity !== undefined ? { rarity: input.rarity } : {}),
      ...(input.pairs !== undefined ? { pairs: input.pairs } : {}),
    }),
  );
}

function cardConversionScope(user: PunchAuthUser): string {
  return sha256Hex(JSON.stringify([user.teamId, user.userId, user.ssoSub]));
}

function futureIso(timestamp: number | undefined, now: number): string | null {
  return timestamp && timestamp > now ? new Date(timestamp).toISOString() : null;
}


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

