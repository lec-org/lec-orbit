/**
 * 卡牌工坊纯规则计算引擎（零 luxon 依赖）：
 * - 完整覆盖全部 27 张卡牌目录、权重概率（N=9000 / R=770 / SR=200 / SSR=30）、大小保底（SR=30 / SSR=70，SSR 40 抽后软保底爬坡）及十连辉光升级；
 * - 全量统一使用 CSPRNG 整数随机（randomInt 拒绝采样 + 整数伯努利 / 整数权重区间 / Fisher-Yates 公平洗牌）；
 * - 完整覆盖仁王盾 / 名刀司命 / 反弹 / 无懈可击 24h 结界 / 铁索连环 / 加速卡下次签退自动结算 / 三档融拆卡等全部交互；
 * - 付费抽卡原生对接新版统一 coin 乐币体系（60 乐币/抽、十连 600 乐币，每周免费 2 抽 + 赠礼抽优先，基础每周付费上限 20 抽，
 *   真实打卡达标后每超 1 小时 +2 上限，达标后使用加时卡 +2 上限；上限加成仅当周有效；卡牌娱乐时长不产出乐币）。
 *
 * 拆分后的对外入口（barrel）：实现位于 `./cards/*`，对外导出保持完全兼容。
 */
export type {
  CardConversionAction,
  CardConversionBoostOption,
  CardConversionBoostTier,
  CardConversionPair,
  CardConversionRule,
  CardDefinition,
  CardRarity,
  GameAction,
  GameActionResult,
  GameContext,
  GameDefense,
  GameEffect,
  GameLink,
  GameState,
  PlayerState,
  PlayerWeek,
  TeamAuraEntry,
  WeeklyPaidDrawLimitBreakdown,
} from './cards/types.js';

export {
  ADD_CARD_GOAL_BONUS_PAID_DRAWS,
  ASSESSMENT_TARGET_CARDS,
  BATCH_FUSE_MAX_GROUPS,
  CARD_CONVERSION_RULES,
  CARD_DRAW_WEIGHTS,
  CARD_DRAW_WEIGHT_TOTAL,
  CARD_PITY_LIMITS,
  CARD_SSR_SOFT_PITY_START,
  CARD_SSR_SOFT_PITY_STEP_WEIGHT,
  COIN_COST_PER_DRAW,
  GAMBLE_DAILY_NET_GAIN_LIMIT_SECONDS,
  NON_COPYABLE_CARDS,
  OVERTIME_PAID_DRAWS_PER_HOUR,
  WEEKLY_FREE_DRAWS,
  WEEKLY_MAX_PAID_DRAWS,
} from './cards/constants.js';

export { CARD_CATALOG, isCardCopyable } from './cards/catalog.js';

export {
  getCardTargetMode,
  getEffectiveCardDrawWeights,
  getWeeklyPaidDrawLimitBreakdown,
  resolveConversionBoostTier,
  resolveInternalCardId,
  seededCardRandom,
  toPublicCardId,
} from './cards/helpers.js';

export {
  advanceGameState,
  createGameState,
  getPlayerWeek,
  normalizeGameState,
} from './cards/state.js';

export { applyGameAction } from './cards/applyAction.js';
