import type { CardActionKind } from '../../../common/business-enums.js';

export type CardRarity = 'N' | 'R' | 'SR' | 'SSR';

export interface CardDefinition {
  id: string;
  name: string;
  rarity: CardRarity;
  type: string;
  stat: string;
  summary: string;
  effect: string;
  detail: string;
}

export type CardConversionAction = 'fuse' | 'split';
export type CardConversionBoostTier = 0 | 1 | 2 | 3;

export interface CardConversionPair {
  cardId: string;
  secondCardId: string;
}

export interface CardConversionBoostOption {
  tier: 1 | 2 | 3;
  cost: number;
  rate: number;
}

export interface CardConversionRule {
  outputRarity: CardRarity;
  baseRate: number;
  /** 兼容旧版客户端的一档加成成功率（等同于 boostTiers[0].rate）。 */
  boostedRate: number;
  /** 兼容旧版客户端的一档加成费用（等同于 boostTiers[0].cost）。 */
  boostCost: number;
  boostTiers: readonly [
    CardConversionBoostOption,
    CardConversionBoostOption,
    CardConversionBoostOption,
  ];
}

export interface PlayerWeek {
  entertainmentSeconds: number;
  mintedSeconds: number;
  spentPoints: number;
  freeUsed: number;
  bonusDraws: number;
  paidDrawsUsed?: number;
  spentCoins?: number;
  accelerationAt?: number;
  /** 若由复制卡触发加速，则为 true（加成比例与上限减半：+7.5%，最多 15 分钟）。 */
  accelerationHalf?: boolean;
  immuneUntil?: number;
  lockedUntil?: number;
  starvedUntil?: number;
  boostedSessionIds?: string[];
  /** 本周是否已使用过「时间胶囊」（每人每周限存 1 次）。 */
  capsuleStored?: boolean;
  /** 本周是否已接受过一次「雪中送炭」（每人每周限受助 1 次）。 */
  snowCoalReceived?: boolean;
  /** 本周通过卡牌（如达标后使用「加时卡」）额外获得的付费抽卡上限次数（仅当周有效）。 */
  extraPaidDrawLimit?: number;
  /** 「我赌你的枪里没有子弹」按北京时间自然日（YYYY-MM-DD）记录的当日净增减娱乐秒数（上限 +7200s）。 */
  gambleDailyNetSeconds?: Record<string, number>;
}

export interface PlayerState {
  inventory: Record<string, number>;
  discovered: string[];
  pitySR: number;
  pitySSR: number;
  /** 24 小时无懈可击保护归属成员本人，跨周归档时继续保留。 */
  wardUntil?: number;
  /** 跨周待返还的时间胶囊映射（targetWeekKey -> 待发放娱乐秒数）。 */
  pendingCapsules?: Record<string, number>;
  weeks: Record<string, PlayerWeek>;
}

export interface GameLink {
  a: string;
  b: string;
  week: string;
  createdBy: string;
}

export interface TeamAuraEntry {
  week: string;
  enrollYear: number;
  createdBy: string;
  settled: boolean;
}

export interface GameState {
  version: 1;
  members: Record<string, PlayerState>;
  links: GameLink[];
  teamAuras?: TeamAuraEntry[];
}

export interface GameEffect {
  targetId: string;
  actualTargetId?: string;
  sourceId?: string;
  sourceCardId?: string;
  randomTarget?: boolean;
  kind: `${CardActionKind}`;
  outcome: 'applied' | 'blocked' | 'reflected' | 'no-effect';
  deltaSeconds?: number;
  detail?: string;
}

export interface GameDefense {
  userId: string;
  attackerId: string;
  attackCardId: string;
  defenseCardId: string;
  outcome: 'blocked' | 'reflected';
}

export interface GameContext {
  week: string;
  now: number;
  players: { id: string; username: string; name: string; enrollYear: number }[];
  baseSeconds: Record<string, number>;
  /** 本周各成员纯真实有效打卡秒数（不含管理员调时与卡牌时长，供「团队光环」达标校验）。 */
  recordedSeconds?: Record<string, number>;
  /** 按周归组的纯真实有效打卡秒数（weekKey -> userId -> 秒数，支持跨周补结算上周未结算的「团队光环」）。 */
  recordedSecondsByWeek?: Record<string, Record<string, number>>;
  /** 本周团队已结算且允许被「复制卡」复制的内部 cardId 列表。 */
  copyableCardIds?: string[];
  /** 当前操作者可用统一乐币余额（仅 draw 扣费校验使用）。 */
  actorCoinBalance?: number;
  sessions?: { id: string; userId: string; checkOutAt: number; durationSeconds: number; weekKey: string }[];
  random: () => number;
  /** 优先使用的无偏整数随机源（生产环境注入 node:crypto 的 randomInt，返回 [0, maxExclusive) 整数）。 */
  randomInt?: (maxExclusive: number) => number;
  effects?: GameEffect[];
  defenses?: GameDefense[];
  assessmentYears?: number[];
}

export interface SingleGameAction {
  action: 'draw' | 'use' | 'gift' | CardConversionAction;
  count?: 1 | 10;
  cardId?: string;
  secondCardId?: string;
  boost?: boolean;
  boostTier?: CardConversionBoostTier;
  targetId?: string;
  secondTargetId?: string;
  /** 使用「复制卡」（sr-copy）时指定要复刻的本周已结算主动卡内部 ID。 */
  copyCardId?: string;
}

export interface BatchFuseAction {
  action: 'fuse-batch';
  rarity: CardRarity;
  pairs: CardConversionPair[];
  boostTier?: CardConversionBoostTier;
}

export type GameAction = SingleGameAction | BatchFuseAction;

export interface WeeklyPaidDrawLimitBreakdown {
  baseLimit: number;
  overtimeBonus: number;
  cardBonus: number;
  totalLimit: number;
  recordedSeconds: number;
  goalSeconds: number;
  goalReached: boolean;
}

export interface ConversionOutcome {
  success: boolean;
  successRate: number;
  consumedCardIds: string[];
  retainedCardId?: string;
}

export interface GameActionResult {
  message: string;
  gainedCardId?: string;
  gainedCardIds?: string[];
  drawAnimation?: 'blue' | 'purple' | 'gold' | 'radiance';
  ssrPity?: boolean;
  drawCount?: 10;
  radianceCount?: number;
  paidDraws?: number;
  spentCoins?: number;
  conversion?: ConversionOutcome;
  batchConversion?: {
    rarity: CardRarity;
    outputRarity: CardRarity;
    groups: (ConversionOutcome & { gainedCardId?: string })[];
    successCount: number;
    failCount: number;
  };
  affectedUserIds: string[];
  effects?: GameEffect[];
  defenses?: GameDefense[];
}
