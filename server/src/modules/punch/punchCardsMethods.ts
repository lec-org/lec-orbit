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


export async function punchCardsService_buildView(this: PunchCardsService, game: PunchCardGameEntity, state: GameState, user: PunchAuthUser, ctx: GameContext) {
    const week = getPlayerWeek(state, user.userId, ctx.week);
    const player = state.members[user.userId];
    const economyUserId = user.ssoSub || user.userId;

    const [wallet, weeklyCoinFlow, events, incomingGifts, incomingDefenses, incomingInteractions] =
      await Promise.all([
        this.economyLedger.getWalletSummary(economyUserId),
        this.economyLedger.getWeeklyCoinFlow(economyUserId, ctx.week),
        this.loadEvents(game, user.userId),
        this.loadIncomingGifts(user.teamId, user.userId),
        this.loadIncomingDefenses(user.teamId, user.userId),
        this.loadIncomingInteractions(user.teamId, user.userId),
      ]);

    const discoveredSet = new Set(player.discovered ?? []);
    const freeRemaining = Math.max(0, WEEKLY_FREE_DRAWS - (week.freeUsed ?? 0));
    const giftDraws = week.bonusDraws ?? 0;
    const baseSec = ctx.baseSeconds[user.userId] ?? 0;
    const comprehensiveSeconds = comprehensiveDurationSeconds(
      0,
      baseSec,
      week.entertainmentSeconds ?? 0,
    );

    const collection = CARD_CATALOG.map((card) => {
      const unlocked = discoveredSet.has(card.id);
      const resolveCollection = () => {
        if (unlocked) {
          return {
            name: card.name,
            type: card.type,
            stat: card.stat,
            summary: card.summary,
            effect: card.effect,
            detail: card.detail,
            targetMode: getCardTargetMode(card.id),
            targetScope: (ASSESSMENT_TARGET_CARDS as readonly string[]).includes(card.id)
              ? ('assessment' as const)
              : ('same-grade' as const),
            usable: !['n-shield', 'r-blade', 'sr-reflect'].includes(card.id),
            ...(card.id === 'sr-copy' ? { requiresCopyCard: true } : {}),
          };
        }
        return {};
      };
      return {
        id: toPublicCardId(card.id),
        rarity: card.rarity,
        unlocked,
        quantity: player.inventory?.[card.id] ?? 0,
        ...resolveCollection(),
      };
    });

    const paidLimit = getWeeklyPaidDrawLimitBreakdown(state, ctx, user.userId);

    return {
      capacityLimited: false,
      week: ctx.week,
      entertainmentSeconds: week.entertainmentSeconds ?? 0,
      // 完整兼容旧前端 game.points.{balance,earned,spent,bonus,comprehensiveSeconds}，数值源为新版统一 coin 账本
      points: {
        rule: 'unified-coin-v2' as const,
        comprehensiveSeconds,
        earned: weeklyCoinFlow.earnedCoins,
        bonus: 0,
        spent: weeklyCoinFlow.spentCoins,
        balance: wallet.coinBalance,
      },
      freeRemaining,
      giftDraws,
      freeDrawsRemaining: freeRemaining,
      bonusDrawsRemaining: giftDraws,
      weeklyPaidDrawsUsed: week.paidDrawsUsed ?? 0,
      weeklyPaidDrawsLimit: paidLimit.totalLimit,
      weeklyPaidDrawsBaseLimit: paidLimit.baseLimit,
      weeklyPaidDrawsOvertimeBonus: paidLimit.overtimeBonus,
      weeklyPaidDrawsCardBonus: paidLimit.cardBonus,
      coinCostPerDraw: COIN_COST_PER_DRAW,
      conversionRules: CARD_CONVERSION_RULES,
      batchFuseMaxGroups: BATCH_FUSE_MAX_GROUPS,
      conversionViewer: { subject: user.ssoSub, scope: cardConversionScope(user) },
      pity: {
        sinceSR: player.pitySR,
        sinceSSR: player.pitySSR,
        srRemaining: Math.max(1, CARD_PITY_LIMITS.sr - player.pitySR),
        ssrRemaining: Math.max(1, CARD_PITY_LIMITS.ssr - player.pitySSR),
        limits: { sr: CARD_PITY_LIMITS.sr, ssr: CARD_PITY_LIMITS.ssr },
        ssrSoftPityStart: CARD_SSR_SOFT_PITY_START,
        currentSsrRateBps: getEffectiveCardDrawWeights(player.pitySSR).SSR,
      },
      collection,
      viewerPlayerId: user.userId,
      players: ctx.players.map((member) => ({
        id: member.id,
        username: member.username,
        displayName: member.name,
        enrollYear: member.enrollYear,
      })),
      requiredEnrollYears: ctx.assessmentYears ?? [],
      statuses: {
        acceleration: week.accelerationAt !== undefined,
        immuneUntil: futureIso(week.immuneUntil, ctx.now),
        lockedUntil: futureIso(week.lockedUntil, ctx.now),
        starvedUntil: futureIso(week.starvedUntil, ctx.now),
        capsuleStored: Boolean(week.capsuleStored),
        pendingCapsuleSeconds: player.pendingCapsules?.[addShanghaiDays(ctx.week, 7)] ?? 0,
        teamAuraActive: (state.teamAuras ?? []).some(
          (a) =>
            a.week === ctx.week &&
            a.enrollYear === ctx.players.find((p) => p.id === user.userId)?.enrollYear,
        ),
        teamAuraSettled: (state.teamAuras ?? []).some(
          (a) =>
            a.week === ctx.week &&
            a.enrollYear === ctx.players.find((p) => p.id === user.userId)?.enrollYear &&
            a.settled,
        ),
      },
      copyableCards: (ctx.copyableCardIds ?? [])
        .map((internalId) => CARD_CATALOG.find((c) => c.id === internalId))
        .filter((c): c is CardDefinition => Boolean(c))
        .map((c) => ({
          id: toPublicCardId(c.id),
          name: c.name,
          rarity: c.rarity,
          effect: c.effect,
          targetMode: getCardTargetMode(c.id),
        })),
      events,
      incomingGifts,
      incomingDefenses,
      incomingInteractions,
    };
  }
export async function punchCardsService_loadEvents(this: PunchCardsService, game: PunchCardGameEntity, actorId: string): Promise<CardActivity[]> {
    const rows = await this.receiptRepo
      .createQueryBuilder('r')
      .where('r.team_id = :teamId', { teamId: game.teamId })
      .andWhere(
        `(r.actor_id = :uid
          OR r.gift->>'recipientId' = :uid
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.defenses) = 'array' THEN r.defenses ELSE '[]'::jsonb END) d WHERE d->>'recipientId' = :uid)
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.interactions) = 'array' THEN r.interactions ELSE '[]'::jsonb END) i WHERE i->>'recipientId' = :uid))`,
        { uid: actorId },
      )
      .orderBy('r.at', 'DESC')
      .addOrderBy('r.receipt_key', 'ASC')
      .take(40)
      .getMany();

    const combined = new Map<
      string,
      {
        receiptKey: string;
        actorId: string;
        at: string;
        result: CardEventResult;
        gift?: CardReceiptGift | null;
        defenses?: CardReceiptDefense[] | null;
        interactions?: CardReceiptInteraction[] | null;
      }
    >();

    for (const r of rows) {
      combined.set(r.receiptKey, {
        receiptKey: r.receiptKey,
        actorId: r.actorId,
        at: r.at,
        result: r.result ?? {},
        gift: (r.gift ?? null) as CardReceiptGift | null,
        defenses: (r.defenses ?? null) as CardReceiptDefense[] | null,
        interactions: (r.interactions ?? null) as CardReceiptInteraction[] | null,
      });
    }

    const legacyReceipts = (game.receipts ?? {}) as Record<
      string,
      {
        actorId?: string;
        at?: string;
        result?: CardEventResult;
        gift?: CardReceiptGift;
        defenses?: CardReceiptDefense[];
        interactions?: CardReceiptInteraction[];
      }
    >;
    for (const [key, r] of Object.entries(legacyReceipts)) {
      if (!r?.at) continue;
      const related =
        r.actorId === actorId ||
        r.gift?.recipientId === actorId ||
        r.defenses?.some((d) => d.recipientId === actorId) ||
        r.interactions?.some((i) => i.recipientId === actorId);
      if (related && !combined.has(key)) {
        combined.set(key, {
          receiptKey: key,
          actorId: r.actorId ?? '',
          at: r.at,
          result: r.result ?? {},
          gift: r.gift ?? null,
          defenses: r.defenses ?? null,
          interactions: r.interactions ?? null,
        });
      }
    }

    return [...combined.values()]
      .sort((a, b) => b.at.localeCompare(a.at) || a.receiptKey.localeCompare(b.receiptKey))
      .slice(0, 20)
      .map((row) => {
        const event = { id: row.receiptKey, at: row.at };
        const parts: CardEventPart[] = [];
        // 接收者只看发给自己的通知，不透出群体操作的其他目标或发起者的完整回执。
        const defended = row.defenses?.find((item) => item.recipientId === actorId);
        for (const defense of defended?.notice.events ?? []) {
          if (parts.length) parts.push('；');
          parts.push(mention(defense.attacker), '使用', { card: defense.attackCard }, '；已自动消耗',
            { card: defense.defenseCard }, defense.outcome === 'reflected' ? '反弹攻击' : '成功防御');
        }
        if (parts.length) return { ...event, kind: 'defense', ...describeEvent(parts) };

        for (const { recipientId, notice } of row.interactions ?? []) {
          if (recipientId !== actorId) continue;
          if (parts.length) parts.push('；');
          parts.push(mention(notice.sender), '对你使用', { card: notice.card });
          appendEffects(parts, notice.effects);
        }
        if (parts.length) return { ...event, kind: 'interaction', ...describeEvent(parts) };
        if (row.gift?.recipientId === actorId) {
          const { sender, card } = row.gift.notice;
          return { ...event, kind: 'gift', ...describeEvent(['收到 ', mention(sender), ' 赠送的', { card }]) };
        }
        if (row.actorId !== actorId) return { ...event, message: '卡牌操作完成' };

        const { action: kind, message, actionCard, copiedCard, effects } = row.result;
        if ((kind === 'gift' || kind === 'use') && actionCard && Array.isArray(effects) && effects.length &&
            effects.every((effect) => effect?.target?.username)) {
          parts.push(kind === 'gift' ? '已赠送' : '已使用', { card: actionCard });
          if (copiedCard) parts.push('复制', { card: copiedCard });
          appendEffects(parts, effects);
          return { ...event, kind, ...describeEvent(parts) };
        }
        return { ...event, kind, message: message || '卡牌操作完成',
          ...(kind === 'draw' ? describeDraw(row.result) : undefined) };
      });
  }
export async function punchCardsService_buildContext(this: PunchCardsService, teamId: string, state: GameState, random: () => number = () => {
      throw new Error('Randomness requires an action');
    }, actorCoinBalance?: number, randomIntFn?: (maxExclusive: number) => number): Promise<GameContext> {
    const now = Date.now();
    const week = getShanghaiWeekKey(new Date(now));
    const sessionWeeks = new Set([week]);
    for (const member of Object.values(state.members)) {
      for (const [key, value] of Object.entries(member.weeks ?? {})) {
        if (key <= week && value.accelerationAt !== undefined) sessionWeeks.add(key);
      }
    }
    for (const aura of state.teamAuras ?? []) {
      if (!aura.settled && aura.week <= week) sessionWeeks.add(aura.week);
    }

    const weekStartIso = new Date(shanghaiDayStartMs(week, 0)).toISOString();
    const [activeMembers, allMembers, baseSeconds, rawSessions, weekUseReceipts] = await Promise.all([
      this.userRepo.find({ where: { teamId, status: PunchMemberState.Active } }),
      // 排除测试账号，避免测试号年份污染卡牌必考届别集合
      this.userRepo.find({
        where: { teamId, status: Not('test') },
        select: { id: true, enrollYear: true },
      }),
      this.getTeamWeekBaseSeconds(teamId, week),
      this.sessionRepo.find({
        where: {
          teamId,
          weekKey: In([...sessionWeeks]),
          status: AttendanceState.Completed,
        },
        select: {
          id: true,
          userId: true,
          weekKey: true,
          checkOutAt: true,
          durationSeconds: true,
        },
      }),
      this.receiptRepo.find({
        where: { teamId, at: MoreThanOrEqual(weekStartIso) },
        select: { result: true },
      }),
    ]);

    const assessmentYears = await this.resolveAssessmentYears(teamId, allMembers, week);

    const validSessions = rawSessions
      .filter(
        (s) =>
          s.checkOutAt &&
          typeof s.durationSeconds === 'number' &&
          s.durationSeconds > 0 &&
          s.durationSeconds < 18_000,
      )
      .map((s) => ({
        id: s.id,
        userId: s.userId,
        weekKey: s.weekKey,
        checkOutAt: s.checkOutAt!.getTime(),
        durationSeconds: s.durationSeconds!,
      }));

    // 按周统计各成员纯真实有效打卡秒数（供本周与跨周补结算「团队光环」达标校验）
    const recordedSecondsByWeek: Record<string, Record<string, number>> = {};
    for (const s of validSessions) {
      const weekMap = (recordedSecondsByWeek[s.weekKey] ??= {});
      weekMap[s.userId] = (weekMap[s.userId] ?? 0) + s.durationSeconds;
    }
    const recordedSeconds: Record<string, number> = recordedSecondsByWeek[week] ?? {};

    // 汇总本周已结算且可被「复制卡」复刻的主动卡内部 ID
    const copyableSet = new Set<string>();
    for (const row of weekUseReceipts) {
      const r = row.result as { action?: string; actionCard?: { id?: string } } | null;
      if (r?.action !== 'use' || !r.actionCard?.id) continue;
      const internal = resolveInternalCardId(r.actionCard.id);
      if (internal && isCardCopyable(internal)) {
        copyableSet.add(internal);
      }
    }

    return {
      now,
      week,
      random,
      ...(randomIntFn ? { randomInt: randomIntFn } : {}),
      actorCoinBalance,
      assessmentYears,
      players: activeMembers.map((m) => ({
        id: m.id,
        username: m.username,
        // 统一优先展示真实姓名，去除 LecPunch 历史昵称
        name: m.realName?.trim() || m.displayName,
        enrollYear: m.enrollYear,
      })),
      baseSeconds,
      recordedSeconds,
      recordedSecondsByWeek,
      copyableCardIds: [...copyableSet],
      sessions: validSessions,
    };
  }
export async function punchCardsService_refreshTeamState(this: PunchCardsService, teamId: string): Promise<{ game: PunchCardGameEntity; state: GameState; ctx: GameContext }> {
    const now = new Date();
    const weekKey = getShanghaiWeekKey(now);

    let existing = await this.gameRepo.findOne({ where: { teamId } });
    if (!existing) {
      existing = await this.gameRepo.save(
        this.gameRepo.create({
          id: newObjectIdHex(),
          teamId,
          revision: 0,
          startWeek: weekKey,
          state: createGameState() as unknown as Record<string, unknown>,
          receipts: {},
          pendingWrite: null,
          createdAt: now,
          updatedAt: now,
        }),
      );
    }

    const initialState = normalizeGameState(existing.state);
    const ctx = await this.buildContext(teamId, initialState);
    const nextState = structuredClone(initialState);
    advanceGameState(nextState, ctx);
    const archivable = this.extractArchivableWeeks(nextState, ctx.now);

    if (archivable.length === 0 && JSON.stringify(nextState) === JSON.stringify(initialState)) {
      return { game: existing, state: initialState, ctx };
    }

    const updated = await this.dataSource.transaction(async (manager) => {
      const locked = await manager
        .createQueryBuilder(PunchCardGameEntity, 'g')
        .setLock('pessimistic_write')
        .where('g.team_id = :teamId', { teamId })
        .getOne();
      if (!locked) return existing;
      const lockedState = normalizeGameState(locked.state);
      advanceGameState(lockedState, ctx);
      const toArchive = this.extractArchivableWeeks(lockedState, ctx.now);
      if (toArchive.length > 0) {
        await this.persistArchivedWeeksTx(manager, teamId, toArchive);
      }
      locked.state = lockedState as unknown as Record<string, unknown>;
      locked.revision += 1;
      locked.updatedAt = new Date();
      return manager.save(PunchCardGameEntity, locked);
    });

    return { game: updated, state: normalizeGameState(updated.state), ctx };
  }

