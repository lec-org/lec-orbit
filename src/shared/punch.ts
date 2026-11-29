/** LecPunch 业务领域契约（独立维护强类型，与旧 LecPunch 仓库锁文件解耦）。 */

export interface PunchUser {
  id: string;
  username?: string;
  displayName?: string;
  name?: string;
  avatar?: string;
  role?: string;
  isAdmin?: boolean;
  teamName?: string;
}

export interface AttendanceSnapshot {
  isCheckedIn: boolean;
  checkedInAt?: string | null;
  activeSessionId?: string | null;
  todayDurationSeconds: number;
  currentSessionSeconds?: number;
  weekDurationSeconds?: number;
  weekTargetSeconds?: number;
}

export interface NetworkPolicyStatus {
  allowed: boolean;
  clientIp?: string;
  reason?: string;
  policyMode?: string;
  ipAllowed?: boolean;
  wifiFingerprintEnabled?: boolean;
  wifiAllowed?: boolean;
  matchedCount?: number;
  requiredMatchCount?: number;
  configuredAnchorCount?: number;
  scanError?: string;
  scanPermissionDenied?: boolean;
}

export interface WifiAnchorItem {
  bssid: string;
  ssid?: string;
  sampleRssi?: number;
}

export interface WifiFingerprintConfig {
  teamId: string;
  enabled: boolean;
  anchors: WifiAnchorItem[];
  minMatchCount: number;
  minRssi: number;
  updatedAt: string | null;
}

export interface UpdateWifiFingerprintInput {
  enabled: boolean;
  anchors: WifiAnchorItem[];
  minMatchCount?: number;
  minRssi?: number;
  merge?: boolean;
}

export type TitleCategory = 'honor' | 'routine' | 'fun' | 'debuff';

export type TitleIconKey =
  | 'crown'
  | 'calendar-check'
  | 'trophy'
  | 'moon'
  | 'sunrise'
  | 'zap'
  | 'crosshair'
  | 'flame'
  | 'egg'
  | 'swords'
  | 'hourglass'
  | 'target'
  | 'dices'
  | 'skull'
  | 'ghost'
  | 'git-pull-request'
  | 'clover'
  | 'layers'
  | 'library'
  | 'book-open'
  | 'graduation-cap'
  | 'sparkles'
  | 'timer'
  | 'battery-low'
  | 'alert-triangle';

export type TitleThemeKey =
  | 'amber'
  | 'emerald'
  | 'gold'
  | 'indigo'
  | 'sun'
  | 'violet'
  | 'cyan'
  | 'crimson'
  | 'purple'
  | 'rose'
  | 'alert'
  | 'teal'
  | 'slate';

/** 称号成就升阶进位基数（标准 5 进制：逢 5 进 1，5 星=1 月亮、5 月亮=1 太阳、5 太阳=1 皇冠）。 */
export const TITLE_TIER_BASE = 5;

export interface TitleAchievementTier {
  count: number;
  points: number;
  crowns: number;
  suns: number;
  moons: number;
  stars: number;
  nextMajorTierLabel: string | null;
  nextMajorTierCount: number | null;
}

/**
 * 称号成就升阶计算（标准 5 进制：逢 5 进 1，与服务端 punch-title-catalog.ts 完全一致）：
 * - 第 1 次：基础解锁（0 进阶点）
 * - 第 2–5 次：1–4 星
 * - 第 6 次（满 5 进阶点）：1 月亮
 * - 第 26 次（满 25 进阶点）：1 太阳
 * - 第 126 次（满 125 进阶点）：1 皇冠
 */
export function computeTitleAchievementTier(
  count: number,
  stackable = true,
): TitleAchievementTier {
  const safeCount = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
  if (!stackable) {
    return {
      count: Math.min(1, safeCount),
      points: 0,
      crowns: 0,
      suns: 0,
      moons: 0,
      stars: 0,
      nextMajorTierLabel: null,
      nextMajorTierCount: null,
    };
  }
  if (safeCount <= 0) {
    return {
      count: 0,
      points: 0,
      crowns: 0,
      suns: 0,
      moons: 0,
      stars: 0,
      nextMajorTierLabel: '解锁成就',
      nextMajorTierCount: 1,
    };
  }
  const points = safeCount - 1;
  const base = TITLE_TIER_BASE;
  const sunUnit = base * base;
  const crownUnit = sunUnit * base;
  const stars = points % base;
  const moons = Math.floor(points / base) % base;
  const suns = Math.floor(points / sunUnit) % base;
  const crowns = Math.floor(points / crownUnit);

  let nextMajorTierLabel: string;
  let nextMajorTierCount: number;
  if (points < 1) {
    nextMajorTierLabel = '1 星';
    nextMajorTierCount = 2;
  } else if (points < base) {
    nextMajorTierLabel = '1 月亮';
    nextMajorTierCount = base + 1;
  } else if (points < sunUnit) {
    nextMajorTierLabel = '1 太阳';
    nextMajorTierCount = sunUnit + 1;
  } else if (points < crownUnit) {
    nextMajorTierLabel = '1 皇冠';
    nextMajorTierCount = crownUnit + 1;
  } else {
    nextMajorTierLabel = `${crowns + 1} 皇冠`;
    nextMajorTierCount = (crowns + 1) * crownUnit + 1;
  }

  return {
    count: safeCount,
    points,
    crowns,
    suns,
    moons,
    stars,
    nextMajorTierLabel,
    nextMajorTierCount,
  };
}

/** 将成就阶位格式化为中文摘要（如「1 月亮 3 星」）。 */
export function formatTitleTierText(tier: TitleAchievementTier): string {
  if (tier.count <= 0) return '未解锁';
  if (tier.points <= 0) return '基础解锁';
  const parts: string[] = [];
  if (tier.crowns > 0) parts.push(`${tier.crowns} 皇冠`);
  if (tier.suns > 0) parts.push(`${tier.suns} 太阳`);
  if (tier.moons > 0) parts.push(`${tier.moons} 月亮`);
  if (tier.stars > 0) parts.push(`${tier.stars} 星`);
  return parts.join(' ');
}

export interface MemberTitleBadge {
  id: string;
  name: string;
  description: string;
  proposer: string;
  category: TitleCategory;
  forced: boolean;
  persistent?: boolean;
  hideable?: boolean;
  stackable?: boolean;
  /** 历史累计达成次数（>=2 时按标准 5 进制逢 5 进 1 展示星/月/日/冠阶位）。 */
  unlockCount?: number;
  icon: TitleIconKey;
  theme: TitleThemeKey;
}

export interface TitleEvaluationItem extends MemberTitleBadge {
  unlocked: boolean;
  equipped: boolean;
  hidden?: boolean;
  stackRuleText?: string;
  progressText?: string;
}

export interface MyTitlesView {
  weekKey: string;
  /** 是否处于大一至大三称号判定范围内（false 表示往届/毕业成员仅可浏览图鉴） */
  eligible?: boolean;
  equippedTitleId: string | null;
  hiddenTitleIds?: string[];
  displayTitles: MemberTitleBadge[];
  catalog: TitleEvaluationItem[];
}

export interface TeamActiveMember {
  userId: string;
  username?: string;
  displayName: string;
  realName?: string;
  nickname?: string;
  avatar?: string;
  teamName?: string;
  checkedInAt: string;
  durationSeconds?: number;
  titles?: MemberTitleBadge[];
}

export interface AttendanceRecordItem {
  id: string;
  date?: string;
  checkInTime: string;
  checkOutTime?: string | null;
  durationSeconds: number;
  status?: string;
  note?: string;
}

export interface WeeklyStatPoint {
  date: string;
  durationSeconds: number;
}

export interface MyWeeklyStats {
  week?: string;
  totalDurationSeconds: number;
  targetDurationSeconds?: number;
  qualified?: boolean;
  daily?: WeeklyStatPoint[];
}

export interface TeamWeeklyRankingItem {
  userId: string;
  username?: string;
  displayName: string;
  realName?: string;
  nickname?: string;
  avatar?: string;
  teamName?: string;
  totalDurationSeconds: number;
  qualified?: boolean;
  rank?: number;
  titles?: MemberTitleBadge[];
}

export interface PointsSummary {
  totalPoints: number;
  weekPoints?: number;
  cardsCount?: number;
}

export interface PunchNotificationItem {
  id: string;
  title: string;
  body: string;
  type?: string;
  status?: 'unread' | 'read' | 'acknowledged';
  createdAt: string;
}

export interface TeamEventItem {
  id: string;
  title: string;
  description?: string;
  startTime?: string;
  location?: string;
  status?: string;
}

export interface WeeklyReportItem {
  week: string;
  content: string;
  updatedAt?: string;
  submittedAt?: string;
}

export interface AdminMemberItem {
  id: string;
  roleVerified: boolean;
  username: string;
  displayName: string;
  realName?: string;
  studentId?: string;
  avatarUrl?: string;
  avatarBase64?: string;
  avatarEmoji?: string;
  enrollYear: number;
  role: 'member' | 'admin';
  status: 'active' | 'disabled';
  memberKey: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface AdminUpdateMemberInput {
  displayName?: string;
  realName?: string | null;
  studentId?: string | null;
  enrollYear?: number;
  role?: AdminMemberItem['role'];
  status?: AdminMemberItem['status'];
}

export interface MemberEligibilityEntry {
  id: string;
  studentId: string;
  realName: string;
  status: 'allowed' | 'blocked';
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateEligibilityEntryInput {
  studentId: string;
  realName: string;
  status?: MemberEligibilityEntry['status'];
  note?: string;
}

export interface UpdateEligibilityEntryInput {
  realName?: string;
  status?: MemberEligibilityEntry['status'];
  note?: string | null;
}

export interface AdminAdjustDurationInput {
  userId: string;
  operation: 'add' | 'subtract';
  durationSeconds: number;
  reason?: string;
  requestKey?: string;
}

export interface AdminAdjustmentContext {
  userId: string;
  weekKey: string;
  isoWeek: string;
  recordedDurationSeconds: number;
  manualAdjustmentSeconds: number;
  totalDurationSeconds: number;
}

export interface AdminWeeklyAdjustmentItem {
  id: string;
  userId: string;
  username: string;
  weekKey: string;
  operation: AdminAdjustDurationInput['operation'];
  durationSeconds: number;
  signedDurationSeconds: number;
  previousDurationSeconds: number;
  resultingDurationSeconds: number;
  reason: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdminWeeklyAdjustmentsResponse {
  weekKey: string;
  items: AdminWeeklyAdjustmentItem[];
}

export interface AdminAttendanceRecord {
  id: string;
  checkInAt: string;
  checkOutAt: string | null;
  durationSeconds: number | null;
  status: 'active' | 'completed' | 'invalidated';
  isMarked: boolean;
}

export interface AdminMemberRecordsResponse {
  items: AdminAttendanceRecord[];
  total: number;
  page: number;
  pageSize: number;
}

interface AdminWeeklyReportRef {
  id: string;
  weekKey: string;
  githubPath: string | null;
  rawUrl: string | null;
  commitSha: string | null;
  dailyLogCount: number;
  status: 'generated' | 'missing' | 'pending';
  generatedAt: string | null;
  updatedAt: string;
}

export interface AdminWeeklyReportRow extends Pick<
  AdminWeeklyReportRef, 'githubPath' | 'rawUrl' | 'commitSha' | 'dailyLogCount' | 'status' | 'generatedAt'
> {
  userId: string;
  username: string;
  displayName: string;
  enrollYear: number;
  member: Pick<AdminMemberItem, 'username' | 'displayName' | 'role'> & {
    userId: string;
    status: 'active';
  };
  attendanceAdjustment: {
    manualAdjustmentSeconds: number;
    adjustmentsCount: number;
    items: Array<Pick<
      AdminWeeklyAdjustmentItem, 'operation' | 'durationSeconds' | 'signedDurationSeconds' | 'reason' | 'createdAt'
    > & { adjustmentId: string }>;
  };
  report: AdminWeeklyReportRef | null;
}

export interface AdminWeeklyReportsResponse {
  week: string;
  weekKey: string;
  items: AdminWeeklyReportRow[];
}

export interface NetworkPolicyAdminConfig {
  allowAnyNetwork: boolean;
  allowedPublicIps: string[];
  allowedCidrs: string[];
  trustProxy: boolean;
  trustedProxyHops: number;
}

export type UpdateNetworkPolicyAdminInput = Pick<NetworkPolicyAdminConfig, 'allowAnyNetwork'>
  & Partial<Omit<NetworkPolicyAdminConfig, 'allowAnyNetwork'>>;

export interface NetworkPolicyDebugInfo {
  clientIp: string;
  xForwardedFor: string | string[] | null;
  remoteAddress: string | null;
  policy: NetworkPolicyAdminConfig;
}

export interface AdminTeamEventItem {
  id: string;
  title: string;
  description: string | null;
  eventAt: string;
  status: 'planned' | 'done' | 'cancelled';
  createdAt: string;
  updatedAt: string;
}

export interface CreateTeamEventInput {
  title: string;
  description?: string;
  eventAt: string;
  status?: AdminTeamEventItem['status'];
}

export type UpdateTeamEventInput = Partial<Omit<CreateTeamEventInput, 'description'>> & {
  description?: string | null;
};

export type LedgerType = 'income' | 'expense';
export type LedgerStatus = 'active' | 'voided';
export interface LedgerDates { from?: string; to?: string }
export interface AdminLedgerFilters extends LedgerDates { type?: LedgerType; status?: LedgerStatus; category?: string; limit?: number }
export interface CreateAdminLedgerInput {
  occurredAt: string;
  type: LedgerType;
  amountCents: number;
  category: string;
  counterparty?: string;
  note?: string;
  proofFileName?: string;
  proofFileMimeType?: string;
  proofFileBase64?: string;
  requestKey?: string;
}
export interface AdminLedgerEntry extends Omit<CreateAdminLedgerInput, 'counterparty' | 'note' | 'proofFileName' | 'proofFileMimeType' | 'proofFileBase64' | 'requestKey'> {
  id: string;
  status: LedgerStatus;
  counterparty: string | null;
  note: string | null;
  proofFileName: string | null;
  proofFileMimeType: string | null;
  proofFileBase64: string | null;
  reversalOfEntryId: string | null;
  voidReason: string | null;
}
export interface AdminLedgerSummary {
  incomeCents: number;
  expenseCents: number;
  netCents: number;
  entryCount: number;
}
export interface AdminLedgerBucket extends AdminLedgerSummary { bucketKey: string }

export interface SubmitPunchReportInput { description: string; images?: File[]; requestKey?: string }
export interface AdminReportImage { id: string; filename: string; contentType: string; sizeBytes: number }
export interface ProcessAdminReportInput { processingStatus: 'open' | 'processed'; processingNote?: string }
export interface AdminReportItem {
  id: string;
  reporterUserId: string;
  reporterUsername: string;
  reporterDisplayName: string;
  description: string;
  images: AdminReportImage[];
  imagesExpireAt: string | null;
  imagesPurgedAt: string | null;
  processingStatus: ProcessAdminReportInput['processingStatus'];
  processingNote: string | null;
  processedBy: string | null;
  processedByDisplayName: string | null;
  processedAt: string | null;
  createdAt: string;
}
export interface AdminReportsResponse { items: AdminReportItem[]; total: number; page: number; pageSize: number }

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
}

export interface CardGamePlayer {
  id: string;
  username: string;
  displayName: string;
  enrollYear: number;
}

export interface CardGameEvent {
  id: string;
  at: string;
  message: string;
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
  kind: 'time' | 'cards' | 'status' | 'judgement';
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
  coinCostPerDraw?: number;
  pity: { sinceSR: number; sinceSSR: number; srRemaining: number; ssrRemaining: number };
  collection: CardCollectionItem[];
  players: CardGamePlayer[];
  requiredEnrollYears?: number[];
  statuses: {
    acceleration: boolean;
    immuneUntil: string | null;
    lockedUntil: string | null;
    starvedUntil: string | null;
  };
  events: CardGameEvent[];
  incomingGifts?: CardGiftNotice[];
  incomingDefenses?: CardDefenseNotice[];
  incomingInteractions?: CardInteractionNotice[];
}

export interface CardGameActionInput {
  requestKey: string;
  action: 'draw' | 'use' | 'gift';
  count?: 1 | 10;
  cardId?: string;
  targetId?: string;
  secondTargetId?: string;
}

export interface CardGameActionResult {
  message: string;
  action?: 'draw' | 'use' | 'gift';
  actionCard?: { id: string; name: string; rarity: CardRarity };
  effects?: CardActionEffect[];
  gainedCardId?: string;
  gainedCardIds?: string[];
  drawAnimation?: 'blue' | 'purple' | 'gold' | 'radiance';
  ssrPity?: boolean;
  drawCount?: 10;
  radianceCount?: number;
}

export interface CardGameActionResponse {
  result: CardGameActionResult;
  state: CardGameView;
}

/** 计算当前 ISO 周标识（如 2026-W47），与 LecPunch 考核周口径保持一致。 */
export function getCurrentIsoWeek(date: Date = new Date()): string {
  const thursday = new Date(date.valueOf());
  thursday.setDate(date.getDate() + 3 - ((date.getDay() + 6) % 7));
  const firstThursday = new Date(thursday.getFullYear(), 0, 4);
  const week =
    1 +
    Math.round(
      ((thursday.getTime() - firstThursday.getTime()) / 86400000 -
        3 +
        ((firstThursday.getDay() + 6) % 7)) /
        7,
    );
  return `${thursday.getFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** 考勤周以服务端使用的上海时区为准。 */
export function getCurrentPunchIsoWeek(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  return getCurrentIsoWeek(new Date(`${year}-${month}-${day}T12:00:00`));
}

/** ISO 周对应的周一日期键。无效周次返回 null。 */
export function isoWeekToMondayKey(week: string): string | null {
  const match = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!match) return null;
  const year = Number(match[1]);
  const number = Number(match[2]);
  if (year < 100 || number < 1 || number > 53) return null;
  const jan4 = new Date(Date.UTC(year, 0, 4));
  jan4.setUTCDate(4 - ((jan4.getUTCDay() + 6) % 7) + (number - 1) * 7);
  if (number === 53) {
    const thursday = new Date(jan4);
    thursday.setUTCDate(thursday.getUTCDate() + 3);
    if (thursday.getUTCFullYear() !== year) return null;
  }
  return jan4.toISOString().slice(0, 10);
}

/** 将秒数格式化为等宽计时文本 HH:MM:SS。 */
export function formatClockDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return [h, m, s].map((n) => String(n).padStart(2, '0')).join(':');
}

/** 将秒数格式化为中文易读时长，如「3 小时 25 分」。 */
export function formatReadableDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  if (h > 0) return `${h} 小时 ${m} 分`;
  return `${m} 分钟`;
}

/**
 * 统一成员展示名称：优先展示真实姓名，不再拼接 LecPunch 历史昵称；
 * 缺少真名时依次回退昵称、用户名与默认称呼。
 */
export function formatMemberDisplayName(member: {
  realName?: unknown;
  displayName?: unknown;
  username?: unknown;
}): string {
  const realName = typeof member.realName === 'string' ? member.realName.trim() : '';
  const nickname = typeof member.displayName === 'string' ? member.displayName.trim() : '';
  const username = typeof member.username === 'string' ? member.username.trim() : '';

  return realName || nickname || username || '工作室成员';
}
