import { createHmac } from 'node:crypto';
import { weeklyGoalSeconds } from '../punch-shared.util.js';
import type {
  CardConversionBoostTier,
  CardRarity,
  GameContext,
  GameState,
  WeeklyPaidDrawLimitBreakdown,
} from './types.js';
import {
  CARD_DRAW_WEIGHT_TOTAL,
  CARD_DRAW_WEIGHTS,
  CARD_PITY_LIMITS,
  CARD_SSR_SOFT_PITY_START,
  CARD_SSR_SOFT_PITY_STEP_WEIGHT,
  OVERTIME_PAID_DRAWS_PER_HOUR,
  WEEKLY_MAX_PAID_DRAWS,
} from './constants.js';
import { CARD_CATALOG } from './catalog.js';

export function resolveConversionBoostTier(input: {
  boost?: boolean;
  boostTier?: CardConversionBoostTier;
}): CardConversionBoostTier {
  if (input.boostTier !== undefined) return input.boostTier;
  return input.boost ? 1 : 0;
}

/**
 * 计算成员本周有效付费抽卡上限：
 * - 基础上限 20 抽；
 * - 纯真实有效打卡时长达本年级周目标后，每多打卡完整 1 小时 +2 上限；
 * - 叠加本周卡牌（如达标后使用「加时卡」）赠送的上限；
 * - 所有加成均仅限当周有效，下周自然恢复基础上限。
 */
export function getWeeklyPaidDrawLimitBreakdown(
  state: GameState,
  context: Pick<GameContext, 'week' | 'players' | 'recordedSeconds'>,
  userId: string,
): WeeklyPaidDrawLimitBreakdown {
  const player = context.players.find((p) => p.id === userId);
  const goalSeconds = player ? weeklyGoalSeconds(player.enrollYear) : 0;
  const recordedSeconds = Math.max(0, Math.trunc(context.recordedSeconds?.[userId] ?? 0));
  const goalReached = goalSeconds > 0 && recordedSeconds >= goalSeconds;
  const overtimeBonus = goalReached
    ? Math.floor((recordedSeconds - goalSeconds) / 3600) * OVERTIME_PAID_DRAWS_PER_HOUR
    : 0;
  const week = state.members[userId]?.weeks?.[context.week];
  const cardBonus = Math.max(0, Math.trunc(week?.extraPaidDrawLimit ?? 0));
  return {
    baseLimit: WEEKLY_MAX_PAID_DRAWS,
    overtimeBonus,
    cardBonus,
    totalLimit: WEEKLY_MAX_PAID_DRAWS + overtimeBonus + cardBonus,
    recordedSeconds,
    goalSeconds,
    goalReached,
  };
}

/** 内部 cardId 转为对外公开编号 card-01..card-21。 */
export function toPublicCardId(internalId: string): string {
  const idx = CARD_CATALOG.findIndex((c) => c.id === internalId);
  return idx >= 0 ? `card-${String(idx + 1).padStart(2, '0')}` : internalId;
}

/** 兼容公开编号 card-01..card-21 与内部 cardId。 */
export function resolveInternalCardId(rawId?: string): string | undefined {
  if (!rawId) return undefined;
  const trimmed = rawId.trim();
  const matched = CARD_CATALOG.find(
    (card, idx) => `card-${String(idx + 1).padStart(2, '0')}` === trimmed || card.id === trimmed,
  );
  return matched?.id;
}

export function getCardTargetMode(id: string): 'none' | 'self-or-other' | 'other' | 'two' | 'recipient' {
  if (id === 'r-add') return 'self-or-other';
  if (id === 'sr-chain') return 'two';
  if (id === 'r-thief') return 'recipient';
  if (
    ['r-steal', 'r-skip', 'sr-famine', 'sr-redking', 'ssr-arrows', 'ssr-explode', 'ssr-snowcoal'].includes(
      id,
    )
  ) {
    return 'other';
  }
  return 'none';
}

/**
 * @deprecated 生产环境已全面切换为 node:crypto randomInt（CSPRNG 无偏整数随机），仅保留兼容导出。
 */
export function seededCardRandom(secret: string, key: string): () => number {
  let counter = 0;
  return () =>
    createHmac('sha256', secret)
      .update(`${key}:${counter++}`)
      .digest()
      .readUInt32BE(0) / 0x100000000;
}

/**
 * 计算当前 SSR 保底进度下的实时抽卡品质权重（总和恒为 10_000）：
 * - 前 40 抽（pitySSR < 40）：保持基础权重 N=9000 / R=770 / SR=200 / SSR=30；
 * - 第 41～69 抽（40 <= pitySSR < 69）：每多抽 1 次，SSR 权重线性递增 +50（+0.50%），优先从 N 权重扣减；
 * - 第 70 抽（pitySSR >= 69）：硬保底 100% SSR（SSR=10000）。
 */
export function getEffectiveCardDrawWeights(pitySSR = 0): Record<CardRarity, number> {
  const safePity = Number.isFinite(pitySSR) ? Math.max(0, Math.trunc(pitySSR)) : 0;
  if (safePity >= CARD_PITY_LIMITS.ssr - 1) {
    return { N: 0, R: 0, SR: 0, SSR: CARD_DRAW_WEIGHT_TOTAL };
  }
  if (safePity < CARD_SSR_SOFT_PITY_START) {
    return { ...CARD_DRAW_WEIGHTS };
  }
  const rampSteps = safePity - CARD_SSR_SOFT_PITY_START + 1;
  const ssrWeight = Math.min(
    CARD_DRAW_WEIGHT_TOTAL,
    CARD_DRAW_WEIGHTS.SSR + rampSteps * CARD_SSR_SOFT_PITY_STEP_WEIGHT,
  );
  let extra = ssrWeight - CARD_DRAW_WEIGHTS.SSR;
  let nWeight = CARD_DRAW_WEIGHTS.N;
  let rWeight = CARD_DRAW_WEIGHTS.R;
  let srWeight = CARD_DRAW_WEIGHTS.SR;

  const takeN = Math.min(nWeight, extra);
  nWeight -= takeN;
  extra -= takeN;
  const takeR = Math.min(rWeight, extra);
  rWeight -= takeR;
  extra -= takeR;
  const takeSR = Math.min(srWeight, extra);
  srWeight -= takeSR;

  return { N: nWeight, R: rWeight, SR: srWeight, SSR: ssrWeight };
}
