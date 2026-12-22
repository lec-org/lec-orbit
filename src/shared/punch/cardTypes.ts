import { CardActionKind } from '../business-enums';

export type CardRarity = 'N' | 'R' | 'SR' | 'SSR';

export interface CardCollectionItem {
  id: string;
  rarity: CardRarity;
  unlocked: boolean;
  quantity: number;
  name?: string;
  type?: string;
  stat?: string;
  summary?: string;
  effect?: string;
  detail?: string;
  targetMode?: 'none' | 'self-or-other' | 'other' | 'two' | 'recipient';
  targetScope?: 'same-grade' | 'assessment';
  usable?: boolean;
  /** 为 true 表示发动前需选择一张本周已结算的主动卡（如复制卡）。 */
  requiresCopyCard?: boolean;
}

export interface CardGamePlayer {
  id: string;
  username: string;
  displayName: string;
  enrollYear: number;
}

/** 动态中的成员以 handle 匹配工作室名片；考勤内部 ID 不是 LecSSO 用户 ID。 */
export type CardEventPart = string | { member: Pick<CardEffectPlayer, 'username' | 'displayName'> }
  | { card: CardResultItem } | { deltaSeconds: number };

export interface CardGameEvent {
  id: string;
  at: string;
  message: string;
  /** 旧服务端和纯文本回执可能没有分类或抽卡明细。 */
  kind?: CardGameActionInput['action'] | 'defense' | 'interaction';
  parts?: CardEventPart[];
  draw?: {
    cards: CardResultItem[];
    /** 无结算快照的旧回执，稀有度取自当前图鉴。 */
    fromCatalog?: boolean;
    count: number;
    ssrPity: boolean;
    radianceCount: number;
  };
}

export interface CardEffectPlayer {
  id: string;
  username: string;
  displayName: string;
}

export interface CardActionEffect {
  target: CardEffectPlayer;
  actualTarget?: CardEffectPlayer;
  randomTarget?: boolean;
  source?: { user: CardEffectPlayer; card: { id: string; name: string; rarity: CardRarity } };
  outcome: 'applied' | 'blocked' | 'reflected' | 'no-effect';
  kind: `${CardActionKind}`;
  deltaSeconds?: number;
  detail?: string;
}

export interface CardGiftNotice {
  id: string;
  at: string;
  sender: CardEffectPlayer;
  card: { id: string; name: string; rarity: CardRarity };
}

export interface CardDefenseNotice {
  id: string;
  at: string;
  randomlySelected?: boolean;
  events: {
    attacker: CardEffectPlayer;
    attackCard: { id: string; name: string; rarity: CardRarity };
    defenseCard: { id: string; name: string; rarity: CardRarity };
    outcome: 'blocked' | 'reflected';
  }[];
  effects?: CardActionEffect[];
}

export interface CardInteractionNotice {
  id: string;
  at: string;
  sender: CardEffectPlayer;
  randomlySelected?: boolean;
  card: { id: string; name: string; rarity: CardRarity };
  effects: CardActionEffect[];
}

export interface CardGameView {
  entertainmentSeconds: number;
  capacityLimited?: boolean;
  week: string;
  points: {
    earned: number;
    bonus: number;
    spent: number;
    balance: number;
    rule?: 'comprehensive-v1' | 'unified-coin-v2';
    comprehensiveSeconds?: number;
  };
  freeRemaining: number;
  giftDraws: number;
  weeklyPaidDrawsUsed?: number;
  weeklyPaidDrawsLimit?: number;
  weeklyPaidDrawsBaseLimit?: number;
  weeklyPaidDrawsOvertimeBonus?: number;
  weeklyPaidDrawsCardBonus?: number;
  coinCostPerDraw?: number;
  conversionRules?: Record<CardConversionAction, Partial<Record<CardRarity, CardConversionRule>>>;
  batchFuseMaxGroups?: number;
  conversionViewer?: { subject: string; scope: string };
  pity: {
    sinceSR: number;
    sinceSSR: number;
    srRemaining: number;
    ssrRemaining: number;
    limits?: { sr: number; ssr: number };
    /** SSR 软保底起始抽数（超过该抽数后 SSR 概率开始爬坡）。 */
    ssrSoftPityStart?: number;
    /** 当前下一抽的 SSR 实时权重万分比（如 30 表示 0.30%，10000 表示 100% 硬保底）。 */
    currentSsrRateBps?: number;
  };
  collection: CardCollectionItem[];
  /** 当前用户在 players 中的考勤 ID，旧服务端可能不返回。 */
  viewerPlayerId?: string;
  players: CardGamePlayer[];
  requiredEnrollYears?: number[];
  statuses: {
    acceleration: boolean;
    immuneUntil: string | null;
    lockedUntil: string | null;
    starvedUntil: string | null;
    capsuleStored?: boolean;
    pendingCapsuleSeconds?: number;
    teamAuraActive?: boolean;
    teamAuraSettled?: boolean;
  };
  /** 本周团队已结算且可被「复制卡」复刻的主动卡列表。 */
  copyableCards?: {
    id: string;
    name: string;
    rarity: CardRarity;
    effect: string;
    targetMode: 'none' | 'self-or-other' | 'other' | 'two' | 'recipient';
  }[];
  events: CardGameEvent[];
  incomingGifts?: CardGiftNotice[];
  incomingDefenses?: CardDefenseNotice[];
  incomingInteractions?: CardInteractionNotice[];
}

export type CardConversionAction = 'fuse' | 'split';
export type CardConversionBoostTier = 0 | 1 | 2 | 3;
export type CardBatchFuseRarity = Exclude<CardRarity, 'SSR'>;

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
  boostedRate: number;
  boostCost: number;
  boostTiers?: readonly CardConversionBoostOption[];
}

interface SingleCardGameActionInput {
  requestKey: string;
  action: 'draw' | 'use' | 'gift' | CardConversionAction;
  count?: 1 | 10;
  cardId?: string;
  secondCardId?: string;
  boost?: boolean;
  boostTier?: CardConversionBoostTier;
  conversionScope?: string;
  targetId?: string;
  secondTargetId?: string;
  copyCardId?: string;
}

interface BatchFuseInput {
  action: 'fuse-batch';
  requestKey: string;
  conversionScope: string;
  rarity: CardBatchFuseRarity;
  pairs: CardConversionPair[];
  boostTier?: CardConversionBoostTier;
}

export type CardGameActionInput = SingleCardGameActionInput | BatchFuseInput;

interface CardResultItem {
  id: string;
  name: string;
  rarity: CardRarity;
}

export interface CardGameActionResult {
  message: string;
  action?: CardGameActionInput['action'];
  actionCard?: CardResultItem;
  effects?: CardActionEffect[];
  gainedCardId?: string;
  gainedCardIds?: string[];
  drawCards?: CardResultItem[];
  drawAnimation?: 'blue' | 'purple' | 'gold' | 'radiance';
  ssrPity?: boolean;
  drawCount?: 10;
  radianceCount?: number;
  spentCoins?: number;
  conversion?: {
    success: boolean;
    successRate: number;
    consumedCards: CardResultItem[];
  };
  batchConversion?: {
    rarity: CardBatchFuseRarity;
    outputRarity: CardRarity;
    groups: {
      success: boolean;
      successRate: number;
      gainedCard?: CardResultItem;
      consumedCards: CardResultItem[];
      retainedCard?: CardResultItem;
    }[];
    successCount: number;
    failCount: number;
  };
}

export interface CardGameActionResponse {
  result: CardGameActionResult;
  state: CardGameView;
}
