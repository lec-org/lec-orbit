import type {
  CardConversionAction,
  CardConversionRule,
  CardRarity,
} from './types.js';

export const CARD_PITY_LIMITS = { sr: 30, ssr: 70 } as const;
/** SSR 软保底起始抽数：前 40 抽维持基础 0.30%，第 41 抽起每抽线性爬坡 +0.50%（+50/10000），第 70 抽 100% 硬保底。 */
export const CARD_SSR_SOFT_PITY_START = 40;
export const CARD_SSR_SOFT_PITY_STEP_WEIGHT = 50;
export const CARD_DRAW_WEIGHTS: Record<CardRarity, number> = {
  N: 9000,
  R: 770,
  SR: 200,
  SSR: 30,
};
export const CARD_DRAW_WEIGHT_TOTAL = 10_000;
export const WEEKLY_FREE_DRAWS = 2;
export const WEEKLY_MAX_PAID_DRAWS = 20;
export const COIN_COST_PER_DRAW = 60;
export const OVERTIME_PAID_DRAWS_PER_HOUR = 2;
export const ADD_CARD_GOAL_BONUS_PAID_DRAWS = 2;
export const GAMBLE_DAILY_NET_GAIN_LIMIT_SECONDS = 2 * 3600;
export const BATCH_FUSE_MAX_GROUPS = 10;


export const CARD_CONVERSION_RULES: Record<CardConversionAction, Partial<Record<CardRarity, CardConversionRule>>> = {
  fuse: {
    N: {
      outputRarity: 'R',
      baseRate: 45,
      boostedRate: 65,
      boostCost: 6,
      boostTiers: [
        { tier: 1, cost: 6, rate: 65 },
        { tier: 2, cost: 12, rate: 75 },
        { tier: 3, cost: 18, rate: 85 },
      ],
    },
    R: {
      outputRarity: 'SR',
      baseRate: 25,
      boostedRate: 45,
      boostCost: 12,
      boostTiers: [
        { tier: 1, cost: 12, rate: 45 },
        { tier: 2, cost: 24, rate: 55 },
        { tier: 3, cost: 36, rate: 65 },
      ],
    },
    SR: {
      outputRarity: 'SSR',
      baseRate: 10,
      boostedRate: 20,
      boostCost: 24,
      boostTiers: [
        { tier: 1, cost: 24, rate: 20 },
        { tier: 2, cost: 48, rate: 30 },
        { tier: 3, cost: 72, rate: 40 },
      ],
    },
  },
  split: {
    R: {
      outputRarity: 'N',
      baseRate: 85,
      boostedRate: 95,
      boostCost: 3,
      boostTiers: [
        { tier: 1, cost: 3, rate: 95 },
        { tier: 2, cost: 4, rate: 97 },
        { tier: 3, cost: 5, rate: 99 },
      ],
    },
    SR: {
      outputRarity: 'R',
      baseRate: 80,
      boostedRate: 90,
      boostCost: 6,
      boostTiers: [
        { tier: 1, cost: 6, rate: 90 },
        { tier: 2, cost: 8, rate: 95 },
        { tier: 3, cost: 10, rate: 98 },
      ],
    },
    SSR: {
      outputRarity: 'SR',
      baseRate: 75,
      boostedRate: 90,
      boostCost: 12,
      boostTiers: [
        { tier: 1, cost: 12, rate: 90 },
        { tier: 2, cost: 16, rate: 95 },
        { tier: 3, cost: 20, rate: 98 },
      ],
    },
  },
};

export const ASSESSMENT_TARGET_CARDS = ['r-charity', 'sr-angel', 'ssr-harvest'] as const;

/** 不可被「复制卡」复制的卡牌列表（被动防御、复制自身、随机换卡、跨周/光环/连环状态）。 */
export const NON_COPYABLE_CARDS = new Set<string>([
  'n-shield',
  'r-blade',
  'sr-reflect',
  'sr-copy',
  'r-mystery',
  'r-capsule',
  'r-aura',
  'sr-chain',
]);

export const rarityValue: Record<CardRarity, number> = { N: 0, R: 1, SR: 2, SSR: 3 };
