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
export async function punchCardsService_performActionWithView(this: PunchCardsService, user: PunchAuthUser, input: z.infer<typeof CardActionSchema>) {
    if (input.conversionScope !== undefined && input.conversionScope !== cardConversionScope(user)) {
      throw new ConflictException('当前账号或团队已变更，请刷新卡牌工坊');
    }
    const reqKey = input.requestKey?.trim() || randomUUID();
    const receiptKey = sha256Hex(`${user.userId}:${reqKey}`);
    const single = input.action === 'fuse-batch' ? undefined : input;
    const internalCardId = single?.cardId ? resolveInternalCardId(single.cardId) : undefined;
    if (single?.cardId && !internalCardId) {
      throw new BadRequestException('卡片不存在');
    }
    const internalSecondCardId = single?.secondCardId ? resolveInternalCardId(single.secondCardId) : undefined;
    if (single?.secondCardId && !internalSecondCardId) {
      throw new BadRequestException('第二张材料卡不存在');
    }
    if (single?.copyCardId !== undefined && (input.action !== 'use' || internalCardId !== 'sr-copy')) {
      throw new BadRequestException('只有使用复制卡时才能指定要复制的卡片');
    }
    const internalCopyCardId = single?.copyCardId
      ? resolveInternalCardId(single.copyCardId)
      : undefined;
    if (single?.copyCardId !== undefined && !internalCopyCardId) {
      throw new BadRequestException('要复制的目标卡片不存在');
    }
    if (
      input.action === 'draw' &&
      (input.cardId || input.targetId || input.secondTargetId)
    ) {
      throw new BadRequestException('抽卡不能指定卡片或目标');
    }
    const rawTarget = single?.targetId?.trim() || single?.targetMemberKey?.trim();
    const resolvedTargetId = rawTarget
      ? (this.usersService.resolveMemberKey(rawTarget) ?? rawTarget)
      : undefined;
    const rawSecondTarget = single?.secondTargetId?.trim();
    const resolvedSecondTargetId = rawSecondTarget
      ? (this.usersService.resolveMemberKey(rawSecondTarget) ?? rawSecondTarget)
      : undefined;
    const resolveSingleConversionLabel = () => {
      if (input.action === 'fuse') {
        return '融卡';
      }
      if (input.action === 'split') {
        return '拆卡';
      }
      return undefined;
    };
    const singleConversionLabel = resolveSingleConversionLabel();
    const conversionLabel = input.action === 'fuse-batch' ? '批量融卡' : singleConversionLabel;
    const resolveLedgerAction = () => {
      if (input.action === 'fuse-batch') {
        return 'fuse-batch';
      }
      if (singleConversionLabel) {
        return 'conversion';
      }
      return 'draw';
    };
    const ledgerAction = resolveLedgerAction();
    const conversionBoostTier = resolveConversionBoostTier(input);
    const hashInput = {
      action: input.action,
      cardId: single?.cardId,
      secondCardId: single?.secondCardId,
      boost: single?.boost,
      boostTier: input.boostTier,
      targetId: resolvedTargetId,
      secondTargetId: resolvedSecondTargetId,
      copyCardId: single?.copyCardId,
      count: single?.count,
    };
    const engineAction = input.action === 'fuse-batch' ? {
      action: input.action,
      rarity: input.rarity,
      pairs: input.pairs.map(({ cardId, secondCardId }) => ({
        cardId: resolveInternalCardId(cardId) ?? cardId,
        secondCardId: resolveInternalCardId(secondCardId) ?? secondCardId,
      })),
      boostTier: input.boostTier,
    } : {
      ...hashInput,
      action: input.action,
      cardId: internalCardId,
      secondCardId: internalSecondCardId,
      copyCardId: internalCopyCardId,
    };
    // 以公开编号统一融拆材料的两种写法，同时保留已归档的公开编号摘要。
    const resolveReqHash = () => {
      if (engineAction.action === 'fuse-batch') {
        return cardActionHash({
          ...engineAction,
          pairs: engineAction.pairs.map(({ cardId, secondCardId }) => ({
            cardId: toPublicCardId(cardId),
            secondCardId: toPublicCardId(secondCardId),
          })),
        });
      }
      return cardActionHash(singleConversionLabel ? {
        ...hashInput,
        cardId: internalCardId && toPublicCardId(internalCardId),
        secondCardId: internalSecondCardId && toPublicCardId(internalSecondCardId),
      } : hashInput);
    };
    const reqHash = resolveReqHash();
    const economyUserId = user.ssoSub || user.userId;
    const drawBalance = input.action === 'draw'
      ? (await this.economyLedger.getWalletSummary(economyUserId)).coinBalance
      : undefined;
    // 全量统一使用操作系统 CSPRNG 无偏整数随机（拒绝采样），幂等重放由事务锁 + receiptKey 回执保障。
    const csprngRandomInt = (maxExclusive: number) => randomInt(maxExclusive);
    const random = () => randomInt(0x1_0000_0000) / 0x1_0000_0000;
    const settled = await this.dataSource.transaction(
      async (manager) => {
        const now = new Date();
        const weekKey = getShanghaiWeekKey(now);

        let game = await manager
          .createQueryBuilder(PunchCardGameEntity, 'g')
          .setLock('pessimistic_write')
          .where('g.team_id = :teamId', { teamId: user.teamId })
          .getOne();

        // 在工坊状态锁内检查回执，同编号的并发请求会读到首次提交的结果。
        const receipt = await manager.findOne(PunchCardActionArchiveEntity, {
          where: { teamId: user.teamId, receiptKey },
        });
        if (receipt) {
          if (receipt.hash !== reqHash && (!singleConversionLabel || receipt.hash !== cardActionHash(hashInput))) {
            throw new ConflictException('同一操作编号不能用于不同请求');
          }
          return { receipt };
        }

        if (!game) {
          game = manager.create(PunchCardGameEntity, {
            id: newObjectIdHex(),
            teamId: user.teamId,
            revision: 0,
            startWeek: weekKey,
            state: createGameState() as unknown as Record<string, unknown>,
            receipts: {},
            pendingWrite: null,
            createdAt: now,
            updatedAt: now,
          });
        }

        const state = normalizeGameState(game.state);
        const context = await this.buildContext(
          user.teamId,
          state,
          random,
          drawBalance,
          csprngRandomInt,
        );
        if (!context.players.some((p) => p.id === user.userId)) {
          throw new ForbiddenException('当前账号不可参与卡牌活动');
        }

        let engineRes;
        try {
          engineRes = applyGameAction(state, user.userId, engineAction, context);
        } catch (err) {
          throw new BadRequestException(err instanceof Error ? err.message : '卡牌操作失败');
        }

        const spentCoins = engineRes.spentCoins ?? 0;
        if (spentCoins > 0) {
          const resolveTitle = () => {
            if (conversionLabel) {
              return `卡牌工坊${conversionLabel}（${conversionBoostTier}档加成）`;
            }
            return `卡牌工坊${single?.count === 10 ? '十连抽' : '单抽'}（付费 ${engineRes.paidDraws} 抽）`;
          };
          await this.economyLedger.spendCoinsTx(
            manager,
            {
              userId: economyUserId,
              amount: spentCoins,
              reason: conversionLabel ? 'card_conversion' : 'card_draw',
              title: resolveTitle(),
              idempotencyKey: `punch:card-${ledgerAction}:${user.teamId}:${receiptKey}`,
              appId: 'lec-punch-cards',
            },
            now,
          );
        }

        const person = (id: string): CardNoticePerson => {
          const member = context.players.find((p) => p.id === id);
          if (!member) throw new BadRequestException('结算对象不在当前团队');
          return { id, username: member.username, displayName: member.name || member.username };
        };

        const historicalSourceIds = [
          ...new Set(
            (engineRes.effects ?? []).flatMap((e) =>
              e.sourceId && !context.players.some((p) => p.id === e.sourceId) ? [e.sourceId] : [],
            ),
          ),
        ];
        const historicalSources =
          historicalSourceIds.length > 0
            ? await this.userRepo.find({
                where: { teamId: user.teamId, id: In(historicalSourceIds) },
              })
            : [];

        const sourcePerson = (id: string): CardNoticePerson => {
          if (context.players.some((p) => p.id === id)) return person(id);
          const m = historicalSources.find((item) => item.id === id);
          return {
            id,
            username: m?.username ?? `历史成员 ID: ${id}`,
            displayName: m?.displayName || m?.username || '原连环施卡者',
          };
        };

        const noticeCard = (id: string): CardNoticeCard => {
          const entry = CARD_CATALOG.find((item) => item.id === id)!;
          return { id: toPublicCardId(id), name: entry.name, rarity: entry.rarity };
        };

        const effects = engineRes.effects?.map(
          ({ targetId, actualTargetId, sourceId, sourceCardId, ...rest }) => {
            const sourceCard = sourceCardId
              ? CARD_CATALOG.find((item) => item.id === sourceCardId)
              : undefined;
            return {
              ...rest,
              target: person(targetId),
              ...(actualTargetId ? { actualTarget: sourcePerson(actualTargetId) } : {}),
              ...(sourceId && sourceCard
                ? {
                    source: {
                      user: sourcePerson(sourceId),
                      card: {
                        id: toPublicCardId(sourceCard.id),
                        name: sourceCard.name,
                        rarity: sourceCard.rarity,
                      },
                    },
                  }
                : {}),
            };
          },
        );

        const card = internalCardId
          ? CARD_CATALOG.find((item) => item.id === internalCardId)
          : undefined;
        const actionCard = card
          ? { id: toPublicCardId(card.id), name: card.name, rarity: card.rarity }
          : undefined;

        const descriptions = effects?.map((effect) => {
          const name = `${effect.target.displayName}（${effect.target.username}）`;
          if (effect.outcome === 'blocked') return `${name}：被防御或免疫抵消`;
          if (effect.outcome === 'no-effect') return `${name}：${effect.detail ?? '未产生时长变化'}`;
          const resolveOutcome = () => {
            if (effect.kind === CardActionKind.Time) {
              return `${(effect.deltaSeconds ?? 0) < 0 ? '扣除' : '增加'} ${Math.abs(effect.deltaSeconds ?? 0) / 60} 分钟`;
            }
            return effect.detail;
          };
          const outcome = resolveOutcome();
          return `${name}：${effect.outcome === 'reflected' ? `反弹至 ${effect.actualTarget!.displayName}（${effect.actualTarget!.username}），` : ''}${outcome}`;
        });

        const resolveSettled = () => {
          if (engineRes.batchConversion) {
            return {
              batchConversion: {
                ...engineRes.batchConversion,
                groups: engineRes.batchConversion.groups.map(({
                  success, successRate, gainedCardId, consumedCardIds, retainedCardId,
                }) => ({
                  success,
                  successRate,
                  ...(gainedCardId ? { gainedCard: noticeCard(gainedCardId) } : {}),
                  consumedCards: consumedCardIds.map(noticeCard),
                  ...(retainedCardId ? { retainedCard: noticeCard(retainedCardId) } : {}),
                })),
              },
            };
          }
          return {};
        };
        const resolveMessage = () => {
          if (actionCard && !conversionLabel) {
            return `${input.action === 'gift' ? '已赠送' : '已使用'}「${actionCard.name}」。${descriptions?.join('；') ?? ''}`;
          }
          return engineRes.message;
        };
        const result = {
          action: input.action,
          message: resolveMessage(),
          ...(actionCard ? { actionCard } : {}),
          ...(internalCopyCardId ? { copiedCard: noticeCard(internalCopyCardId) } : {}),
          ...(effects ? { effects } : {}),
          ...(engineRes.gainedCardId ? { gainedCardId: toPublicCardId(engineRes.gainedCardId) } : {}),
          ...(engineRes.gainedCardIds
            ? { gainedCardIds: engineRes.gainedCardIds.map(toPublicCardId) }
            : {}),
          ...(input.action === 'draw' && engineRes.gainedCardIds
            ? { drawCards: engineRes.gainedCardIds.map(noticeCard) }
            : {}),
          ...(engineRes.drawAnimation ? { drawAnimation: engineRes.drawAnimation } : {}),
          ...(engineRes.ssrPity !== undefined ? { ssrPity: engineRes.ssrPity } : {}),
          ...(engineRes.drawCount
            ? { drawCount: engineRes.drawCount, radianceCount: engineRes.radianceCount }
            : {}),
          ...(engineRes.paidDraws !== undefined
            ? { paidDraws: engineRes.paidDraws }
            : {}),
          ...(engineRes.spentCoins !== undefined ? { spentCoins } : {}),
          ...(engineRes.conversion
            ? {
                conversion: {
                  success: engineRes.conversion.success,
                  successRate: engineRes.conversion.successRate,
                  consumedCards: engineRes.conversion.consumedCardIds.map(noticeCard),
                },
              }
            : {}),
          ...resolveSettled(),
        };

        const at = new Date(context.now).toISOString();
        const defenseByRecipient = new Map<string, CardReceiptDefense>();
        for (const defense of engineRes.defenses ?? []) {
          const delivery = defenseByRecipient.get(defense.userId) ?? {
            recipientId: defense.userId,
            notice: { at, events: [] },
          };
          delivery.notice.events.push({
            attacker: sourcePerson(defense.attackerId),
            attackCard: noticeCard(defense.attackCardId),
            defenseCard: noticeCard(defense.defenseCardId),
            outcome: defense.outcome,
          });
          defenseByRecipient.set(defense.userId, delivery);
        }

        const interactions: CardReceiptInteraction[] = [];
        if (input.action === 'use' && actionCard) {
          const recipients = new Set(
            (effects ?? [])
              .flatMap((e) => [e.target.id, e.actualTarget?.id])
              .filter((id): id is string => Boolean(id && id !== user.userId)),
          );
          for (const recipientId of new Set([...recipients, ...defenseByRecipient.keys()])) {
            const ownEffects =
              effects?.filter(
                (e) => e.target.id === recipientId || e.actualTarget?.id === recipientId,
              ) ?? [];
            const selection = ownEffects.some(
              (e) => e.target.id === recipientId && e.randomTarget,
            )
              ? { randomlySelected: true }
              : {};
            const defended = defenseByRecipient.get(recipientId);
            if (defended) {
              Object.assign(defended.notice, selection, { effects: ownEffects });
            } else {
              const source = ownEffects[0]?.source;
              const sameSource =
                source &&
                ownEffects.every(
                  (e) =>
                    e.source?.user.id === source.user.id && e.source.card.id === source.card.id,
                );
              interactions.push({
                recipientId,
                notice: {
                  at,
                  sender: sameSource ? source.user : person(user.userId),
                  card: sameSource ? source.card : actionCard,
                  ...selection,
                  effects: ownEffects,
                },
              });
            }
          }
        }

        const giftPayload: CardReceiptGift | null =
          input.action === 'gift' && actionCard && resolvedTargetId
            ? {
                recipientId: resolvedTargetId,
                notice: { at, sender: person(user.userId), card: actionCard },
              }
            : null;
        const defensesPayload = defenseByRecipient.size > 0 ? [...defenseByRecipient.values()] : null;
        const interactionsPayload = interactions.length > 0 ? interactions : null;

        const archivable = this.extractArchivableWeeks(state, context.now);
        if (archivable.length > 0) {
          await this.persistArchivedWeeksTx(manager, user.teamId, archivable);
        }

        game.state = state as unknown as Record<string, unknown>;
        game.revision += 1;
        game.updatedAt = now;
        const persistedGame = await manager.save(PunchCardGameEntity, game);

        const archive = manager.create(PunchCardActionArchiveEntity, {
          id: newObjectIdHex(),
          teamId: user.teamId,
          receiptKey,
          contentHash: stableDigest({
            actorId: user.userId,
            requestKey: reqKey,
            hash: reqHash,
            at,
            result,
            ...(giftPayload ? { gift: giftPayload } : {}),
            ...(defensesPayload ? { defenses: defensesPayload } : {}),
            ...(interactionsPayload ? { interactions: interactionsPayload } : {}),
          }),
          actorId: user.userId,
          requestKey: reqKey,
          hash: reqHash,
          at,
          result: result as Record<string, unknown>,
          gift: giftPayload as unknown as Record<string, unknown> | null,
          giftReadAt: null,
          defenses: defensesPayload as unknown[] | null,
          defenseReadBy: null,
          interactions: interactionsPayload as unknown[] | null,
          interactionReadBy: null,
        });
        await manager.save(PunchCardActionArchiveEntity, archive);

        return { resultView: result, savedGame: persistedGame, savedState: state, ctx: context };
      },
    );

    if (settled.receipt) {
      return { result: settled.receipt.result, state: await this.getMe(user) };
    }
    const { resultView, savedGame, savedState, ctx } = settled;

    // 失效称号缓存（实时更新吕洞宾、相思了等称号）
    this.titlesService.invalidateTeamCache(user.teamId);

    // 若本次成功发动了可复制的主动卡，立刻并入返回视图的 copyableCardIds，避免前端需手动刷新才能复制
    if (input.action === 'use' && internalCardId && isCardCopyable(internalCardId)) {
      const nextCopyable = new Set(ctx.copyableCardIds ?? []);
      nextCopyable.add(internalCardId);
      ctx.copyableCardIds = [...nextCopyable];
    }

    return {
      result: resultView,
      state: await this.buildView(savedGame, savedState, user, ctx),
    };
  }

