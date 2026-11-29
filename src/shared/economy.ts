export type EconomyAsset = 'coin' | 'punch_minutes';

export interface EconomyCredentialInput {
  allowedAssets: EconomyAsset[];
  maxCoinPerOrder: number;
  maxPunchPerOrder: number;
  dailyOrderLimit: number;
}
export interface EconomyCredential extends EconomyCredentialInput {
  appId: string;
  secretPrefix: string;
  status: string;
  rotatedAt: string;
}
export interface EconomyIssuedCredential extends EconomyCredential { secret?: string }
export interface EconomyResolveInput { result: 'win' | 'draw' | 'refund'; winnerUserId?: string; note?: string }
export interface EconomyGrantInput { userId: string; amount: number; title: string; idempotencyKey?: string }
export interface EconomyTipInput { toUserId: string; amount: number; note: string; idempotencyKey?: string }
export interface EconomyOrder {
  orderId: string;
  appId: string;
  title: string;
  asset: EconomyAsset;
  amount: number;
  status: string;
  summary?: string;
  createdAt: number;
  participants: { userId: string; role: string; stakeAmount: number; outcome: string; payoutDelta: number }[];
}
export interface EconomyLedgerItem {
  entryId: string;
  appId: string;
  title: string;
  reason: string;
  asset: EconomyAsset;
  delta: number;
  createdAt: string;
}
export interface EconomyWallet {
  coinBalance: number;
  frozenCoins: number;
  lifetimeEarnedCoins: number;
  weeklyRecordedMinutes: number;
  weeklyTradeMinutes: number;
  punchAffectsAssessment: boolean;
  quotas: {
    maxCoinPerOrder: number;
    maxPunchPerOrder: number;
    dailyCoinRemaining: number;
    weeklyCoinGainRemaining: number;
    weeklyPunchGainRemaining: number;
    weeklyPunchLossRemaining: number;
    activeOrdersCount: number;
    maxActiveOrders: number;
  };
}
