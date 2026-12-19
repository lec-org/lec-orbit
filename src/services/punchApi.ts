import type { FloatingPunchAction } from '@shared/ipc';
import { WeeklyReportState } from '../shared/business-enums';
import { overviewSection, overviewTransport } from './overview';
/** LecPunch 后端接口统一 Axios 客户端：集中维护接口路径、鉴权拦截与响应适配。 */
import axios, { AxiosError } from 'axios';
import { getOrbitEndpoints } from '@shared/env';
import {
  DEFAULT_WEEK_TARGET_SECONDS,
  formatMemberDisplayName,
  isoWeekToMondayKey,
  type AdminAdjustDurationInput,
  type AdminAdjustmentContext,
  type AdminAttendanceRecord,
  type AdminMemberItem,
  type AdminMemberRecordsResponse,
  type AdminTeamEventItem,
  type AdminUpdateMemberInput,
  type AdminWeeklyAdjustmentsResponse,
  type AdminWeeklyDurationsResponse,
  type AdminWeeklyReportsResponse,
  type CreateEligibilityEntryInput,
  type CreateTeamEventInput,
  type MemberEligibilityEntry,
  type NetworkPolicyAdminConfig,
  type NetworkPolicyDebugInfo,
  type UpdateEligibilityEntryInput,
  type UpdateNetworkPolicyAdminInput,
  type UpdateTeamEventInput,
  type AttendanceNetworkAllowlist,
  type AttendanceRecordItem,
  type AttendanceSnapshot,
  type CardGameActionInput,
  type CardGameActionResponse,
  type CardGameView,
  type MemberTitleBadge,
  type MyTitlesView,
  type MyWeeklyStats,
  type NetworkPolicyStatus,
  type PointsSummary,
  type PunchNotificationItem,
  type PunchUser,
  type TeamActiveMember,
  type TeamEventItem,
  type TeamWeeklyRankingItem,
  type UpdateWifiFingerprintInput,
  type WeeklyReportItem,
  type WifiFingerprintConfig,
} from '@shared/punch';
import type {
  AdminLedgerBucket, AdminLedgerEntry, AdminLedgerFilters, AdminLedgerSummary, AdminReportItem, AdminReportsResponse,
  CreateAdminLedgerInput, LedgerDates, LedgerStatus, LedgerType, ProcessAdminReportInput, SubmitPunchReportInput,
} from '@shared/punch';
import { createPunchReportForm } from '@shared/punchAdminPhase2';
import { getOrbitClient } from './orbitClient';

export class PunchApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'PunchApiError';
  }
}

function normalizePunchError(err: unknown): PunchApiError {
  if (err instanceof PunchApiError) return err;
  if (err instanceof AxiosError) {
    const status = err.response?.status;
    const payload = err.response?.data as { message?: unknown; error?: unknown } | undefined;
    const resolveRawMsg = () => {
      if (typeof payload?.message === 'string' && payload.message.trim()) {
        return payload.message.trim();
      }
      if (Array.isArray(payload?.message)) {
        return payload.message
          .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
          .join('；');
      }
      if (typeof payload?.error === 'string' && payload.error.trim()) {
        return payload.error.trim();
      }
      return undefined;
    };
    const rawMsg = resolveRawMsg();
    const serverMsg = rawMsg && !['Bad Request', 'Forbidden', 'Unauthorized', 'Not Found', 'Conflict'].includes(rawMsg)
      ? rawMsg
      : undefined;
    if (status === 401) {
      return new PunchApiError(serverMsg || '登录凭证已失效，请重新登录 LecSSO。', 401);
    }
    if (status === 403) {
      return new PunchApiError(serverMsg || '当前账号或所在网络无权执行该操作。', 403);
    }
    if (status === 404) {
      return new PunchApiError(serverMsg || '请求的考勤接口或记录不存在。', 404);
    }
    if (status && status >= 500) {
      return new PunchApiError(serverMsg || `LecPunch 服务暂时不可用（HTTP ${status}）。`, status);
    }
    if (err.code === 'ECONNABORTED') {
      return new PunchApiError('请求超时，请检查当前校园网络连接。');
    }
    if (!err.response) {
      return new PunchApiError('无法连接 LecPunch 服务，请检查网络状态。');
    }
    return new PunchApiError(serverMsg || `请求失败（HTTP ${status ?? '未知'}）。`, status);
  }
  return new PunchApiError(err instanceof Error ? err.message : '请求 LecPunch 服务失败。');
}

/** 集中定义的 LecPunch 接口路径表。 */
export const PUNCH_ENDPOINTS = {
  adminLedgerEntries: '/team-ledger/admin/entries',
  adminLedgerEntry: (id: string) => `/team-ledger/admin/entries/${encodeURIComponent(id)}`,
  adminLedgerSummary: '/team-ledger/admin/summary',
  adminLedgerTrend: '/team-ledger/admin/trend',
  adminLedgerExport: '/team-ledger/admin/export',
  submitReport: '/reports',
  adminReports: '/reports/admin',
  adminReport: (id: string) => `/reports/admin/${encodeURIComponent(id)}`,
  adminReportImage: (id: string, imageId: string) => `/reports/admin/${encodeURIComponent(id)}/images/${encodeURIComponent(imageId)}`,
  me: '/auth/me',
  attendanceCurrent: '/attendance/current',
  checkIn: '/attendance/check-in',
  checkOut: '/attendance/check-out',
  keepAlive: '/attendance/keepalive',
  teamActive: '/attendance/team-active',
  networkStatus: '/network-policy/current-status',
  adminAdjustmentContext: '/attendance/admin/current-week-adjustment-context',
  adminWeeklyDurations: '/stats/admin/weekly-durations',
  adminDurationAdjustments: '/attendance/admin/current-week-duration-adjustments',
  adminWeeklyAdjustments: '/attendance/admin/weekly-adjustments',
  adminNetworkAllowlist: '/attendance/admin/network-allowlist',
  memberRecords: (key: string) => `/records/member/${encodeURIComponent(key)}`,
  adminRecord: (id: string) => `/records/admin/${encodeURIComponent(id)}`,
  adminRecordMark: (id: string) => `/records/admin/${encodeURIComponent(id)}/mark`,
  adminRecordsExport: '/records/admin/export',
  adminWeeklyReports: '/weekly-reports/admin',
  adminMembers: '/users/admin/members',
  adminMember: (id: string) => `/users/admin/members/${encodeURIComponent(id)}`,
  eligibilityEntries: '/member-eligibility/admin/entries',
  eligibilityEntry: (id: string) => `/member-eligibility/admin/entries/${encodeURIComponent(id)}`,
  adminNetworkPolicy: '/network-policy/admin/current',
  adminNetworkDebug: '/network-policy/admin/debug',
  adminTeamEvents: '/team-events/admin/events',
  adminTeamEvent: (id: string) => `/team-events/admin/events/${encodeURIComponent(id)}`,
  adminWifiFingerprint: '/network-policy/admin/wifi-fingerprint',
  myWeeklyStats: '/stats/me/weekly',
  teamWeeklyStats: '/stats/team/current-week',
  myRecords: '/records/me',
  myPoints: '/points/me',
  myWeeklyReport: '/weekly-reports/me',
  teamEvents: '/team-events/events',
  notifications: '/notifications/me',
  ackNotification: (id: string) => `/notifications/${encodeURIComponent(id)}/ack`,
  titlesMe: '/titles/me',
  titlesEquip: '/titles/me/equip',
  titlesVisibility: '/titles/me/visibility',
  cardsMe: '/cards/me',
  cardsActions: '/cards/actions',
  cardsGiftsAck: '/cards/gifts/ack',
  cardsDefensesAck: '/cards/defenses/ack',
  cardsInteractionsAck: '/cards/interactions/ack',
  cardsArt: (cardId: string) => `/cards/art/${encodeURIComponent(cardId)}`,
} as const;

const cardArtUrlCache = new Map<string, string>();
const cardArtInFlight = new Map<string, Promise<string>>();
const CARD_ART_CACHE_NAME = 'orbit-card-art-v1';

async function readCardArtFromDiskCache(cardId: string): Promise<Blob | null> {
  if (typeof caches === 'undefined') return null;
  try {
    const cache = await caches.open(CARD_ART_CACHE_NAME);
    const res = await cache.match(`https://orbit-cache.local/cards/art/${encodeURIComponent(cardId)}`);
    if (!res || !res.ok) return null;
    return await res.blob();
  } catch {
    return null;
  }
}

async function writeCardArtToDiskCache(cardId: string, blob: Blob): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(CARD_ART_CACHE_NAME);
    await cache.put(
      `https://orbit-cache.local/cards/art/${encodeURIComponent(cardId)}`,
      new Response(blob, { headers: { 'Content-Type': blob.type || 'image/png' } }),
    );
  } catch {
    // 忽略磁盘缓存写入失败
  }
}

const client = axios.create({
  timeout: 15_000,
  headers: { Accept: 'application/json' },
});

client.interceptors.request.use(async (config) => {
  config.baseURL ??= getOrbitEndpoints().punchApiBase;
  const token = await getOrbitClient().auth.getApiToken('orbit');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

client.interceptors.response.use(
  (response) => response,
  (error: unknown) => Promise.reject(normalizePunchError(error)),
);

function unwrapArray<T>(data: unknown, key: string): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === 'object' && key in data) {
    const value = (data as Record<string, unknown>)[key];
    if (Array.isArray(value)) return value as T[];
  }
  return [];
}

function normalizeTitleBadges(raw: unknown): MemberTitleBadge[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .filter((item) => typeof item.id === 'string' && typeof item.name === 'string')
    .map((item) => ({
      id: String(item.id),
      name: String(item.name),
      description: typeof item.description === 'string' ? item.description : '',
      proposer: typeof item.proposer === 'string' ? item.proposer : 'LEC',
      category: (item.category as MemberTitleBadge['category']) ?? 'honor',
      forced: Boolean(item.forced),
      ...(item.persistent ? { persistent: true } : {}),
      ...(item.hideable ? { hideable: true } : {}),
      icon: (item.icon as MemberTitleBadge['icon']) ?? 'crown',
      theme: (item.theme as MemberTitleBadge['theme']) ?? 'amber',
    }));
}

interface WifiScanPayloadSample {
  bssid: string;
  ssid?: string;
  rssi?: number;
}

async function collectWifiScanForApi(force: boolean): Promise<{
  samples: WifiScanPayloadSample[];
  error?: string;
  permissionDenied?: boolean;
}> {
  try {
    const res = await getOrbitClient().system.scanWifi({ samples: 1, force });
    const samples: WifiScanPayloadSample[] = (res.networks ?? [])
      .slice(0, 120)
      .map((item) => ({
        bssid: item.bssid,
        ...(item.ssid ? { ssid: item.ssid.slice(0, 64) } : {}),
        rssi: item.rssi,
      }));
    return {
      samples,
      error: res.ok ? undefined : res.error,
      permissionDenied: res.ok ? undefined : res.permissionDenied,
    };
  } catch (err) {
    return {
      samples: [],
      error: err instanceof Error ? err.message : '读取周边 Wi-Fi 信号失败。',
    };
  }
}

type NetworkStatusPayload = Pick<NetworkPolicyStatus,
  'isAllowlisted' | 'ipAllowed' | 'clientIp' | 'reason' | 'wifiFingerprintEnabled'
  | 'wifiAllowed' | 'matchedCount' | 'requiredMatchCount' | 'configuredAnchorCount'
> & { isAllowed?: boolean; allowed?: boolean };

function mapNetworkStatus(
  data: NetworkStatusPayload,
  scan?: Awaited<ReturnType<typeof collectWifiScanForApi>>,
): NetworkPolicyStatus {
  const allowed = Boolean(data.isAllowed ?? data.allowed);
  const wifiFingerprintEnabled = Boolean(data.wifiFingerprintEnabled);
  const scanFailed = !data.isAllowlisted && scan?.samples.length === 0;
  const resolveReason = () => {
    if (data.isAllowlisted) {
      return undefined;
    }
    const getNetworkCheckReason = () => {
      if (allowed) {
        return undefined;
      }
      if (wifiFingerprintEnabled) {
        return scan?.error || '未识别到工作室周边 Wi-Fi 环境指纹。';
      }
      return '当前出口网络未在工作室考勤白名单中。';
    };
    return data.reason || getNetworkCheckReason();
  };
  return {
    allowed,
    ...(typeof data.isAllowlisted === 'boolean' ? { isAllowlisted: data.isAllowlisted } : {}),
    ipAllowed: typeof data.ipAllowed === 'boolean' ? data.ipAllowed : allowed,
    clientIp: data.clientIp,
    reason: resolveReason(),
    wifiFingerprintEnabled,
    wifiAllowed: typeof data.wifiAllowed === 'boolean' ? data.wifiAllowed : allowed,
    matchedCount: typeof data.matchedCount === 'number' ? data.matchedCount : 0,
    requiredMatchCount: typeof data.requiredMatchCount === 'number' ? data.requiredMatchCount : 0,
    configuredAnchorCount: typeof data.configuredAnchorCount === 'number' ? data.configuredAnchorCount : 0,
    scanError: scanFailed ? scan?.error : undefined,
    scanPermissionDenied: scanFailed ? scan?.permissionDenied : undefined,
  };
}

function fetchAdminAdjustmentContext(userId: string): Promise<AdminAdjustmentContext>;
function fetchAdminAdjustmentContext(userId?: undefined): Promise<AdminWeeklyAdjustmentsResponse>;
function fetchAdminAdjustmentContext(userId?: string): Promise<AdminAdjustmentContext | AdminWeeklyAdjustmentsResponse>;
async function fetchAdminAdjustmentContext(userId?: string): Promise<AdminAdjustmentContext | AdminWeeklyAdjustmentsResponse> {
  const { data } = await client.get<AdminAdjustmentContext | AdminWeeklyAdjustmentsResponse>(
    PUNCH_ENDPOINTS.adminAdjustmentContext, { params: { userId } },
  );
  return data;
}

function normalizeWeeklyReportItem(
  raw: Record<string, unknown>,
  fallbackWeek: string,
): WeeklyReportItem {
  const week = String(raw.week ?? raw.weekKey ?? fallbackWeek);
  const statusRaw = raw.status;
  const status =
    statusRaw === 'generated' || statusRaw === 'missing' || statusRaw === 'pending'
      ? statusRaw
      : undefined;
  const generatedAt = typeof raw.generatedAt === 'string' ? raw.generatedAt : null;
  const submittedAt =
    typeof raw.submittedAt === 'string'
      ? raw.submittedAt
      : generatedAt ?? undefined;
  return {
    id: typeof raw.id === 'string' ? raw.id : undefined,
    week,
    weekKey: typeof raw.weekKey === 'string' ? raw.weekKey : week,
    content: typeof raw.content === 'string' ? raw.content : '',
    status,
    githubPath: typeof raw.githubPath === 'string' ? raw.githubPath : null,
    rawUrl: typeof raw.rawUrl === 'string' ? raw.rawUrl : null,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
    submittedAt,
    generatedAt,
  };
}

/** 区分真实的零秒读数和旧接口未返回会话时长。 */
function parseSessionDuration(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

function adaptAttendance(data: {
  hasActiveSession?: boolean;
  session?: {
    id?: string;
    checkInAt?: string;
    elapsedSeconds?: number;
    durationSeconds?: number;
    creditedSeconds?: number;
  } | null;
  isCheckedIn?: boolean;
  checkedInAt?: string | null;
  activeSessionId?: string | null;
  todayDurationSeconds?: number;
  currentSessionSeconds?: number;
  weekDurationSeconds?: number;
  weekTargetSeconds?: number;
}): AttendanceSnapshot {
  const session = data.session ?? null;
  const isCheckedIn = Boolean(data.hasActiveSession ?? data.isCheckedIn ?? session);
  return {
    isCheckedIn,
    checkedInAt: session?.checkInAt ?? data.checkedInAt ?? null,
    activeSessionId: session?.id ?? data.activeSessionId ?? null,
    todayDurationSeconds: Number(data.todayDurationSeconds ?? 0),
    currentSessionSeconds: parseSessionDuration(session?.elapsedSeconds) ??
      parseSessionDuration(session?.creditedSeconds) ?? parseSessionDuration(data.currentSessionSeconds),
    weekDurationSeconds: Number(data.weekDurationSeconds ?? 0),
    weekTargetSeconds: Number(data.weekTargetSeconds ?? DEFAULT_WEEK_TARGET_SECONDS),
  };
}

function adaptTeamActive(data: unknown): { items: TeamActiveMember[]; isFever: boolean; feverThreshold: number } {
  const raw = unwrapArray<Record<string, unknown>>(data, 'items');
  const items = raw.map((item) => {
    const realName = typeof item.realName === 'string' && item.realName.trim() ? item.realName.trim() : undefined;
    const nickname =
      typeof item.displayName === 'string' && item.displayName.trim() ? item.displayName.trim() : undefined;
    const username =
      typeof item.username === 'string' && item.username.trim() ? item.username.trim() : undefined;
    const resolveTeamName = () => {
      if (typeof item.teamName === 'string') {
        return item.teamName;
      }
      if (item.enrollYear) {
        return `${item.enrollYear} 级`;
      }
      return undefined;
    };
    const resolveAvatar = () => {
      if (typeof item.avatarUrl === 'string' && item.avatarUrl) {
        return item.avatarUrl;
      }
      if (typeof item.avatarBase64 === 'string' && item.avatarBase64) {
        return item.avatarBase64;
      }
      if (typeof item.avatar === 'string') {
        return item.avatar;
      }
      return undefined;
    };
    return {
      userId: String(item.memberKey ?? item.userId ?? ''),
      username,
      displayName: formatMemberDisplayName({
        realName,
        displayName: nickname,
        username: item.username,
      }),
      realName,
      nickname,
      avatar: resolveAvatar(),
      teamName: resolveTeamName(),
      checkedInAt: String(item.checkInAt ?? item.checkedInAt ?? new Date().toISOString()),
      durationSeconds: Number(item.elapsedSeconds ?? item.durationSeconds ?? 0),
      titles: normalizeTitleBadges(item.titles),
    };
  });
  // 优先消费后端返回的狂热判定字段与阈值，向下兼容未下发该字段的旧版服务端
  const envelope = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
  const feverThreshold =
    typeof envelope?.feverThreshold === 'number' && envelope.feverThreshold > 0
      ? Math.floor(envelope.feverThreshold)
      : 12;
  const isFever =
    typeof envelope?.isFever === 'boolean' ? envelope.isFever : items.length >= feverThreshold;
  return { items, isFever, feverThreshold };
}

type Breakdown = Pick<MyWeeklyStats, 'recordedDurationSeconds' | 'manualAdjustmentSeconds'>;

function adaptWeeklyStats(data: Breakdown & {
  items?: Array<Breakdown & {
    weekKey?: string;
    totalDurationSeconds?: number;
    weeklyGoalSeconds?: number;
    assessmentComplete?: boolean;
  }>;
  weeklyGoalSeconds?: number;
  week?: string;
  totalDurationSeconds?: number;
  targetDurationSeconds?: number;
  qualified?: boolean;
}): MyWeeklyStats {
  if (Array.isArray(data.items) && data.items.length > 0) {
    const latest = data.items[0]!;
    const total = Number(latest.totalDurationSeconds ?? 0);
    const target = Number(latest.weeklyGoalSeconds ?? data.weeklyGoalSeconds ?? DEFAULT_WEEK_TARGET_SECONDS);
    return {
      week: latest.weekKey ?? '',
      recordedDurationSeconds: latest.recordedDurationSeconds,
      manualAdjustmentSeconds: latest.manualAdjustmentSeconds,
      totalDurationSeconds: total,
      targetDurationSeconds: target,
      qualified: Boolean(latest.assessmentComplete ?? total >= target),
    };
  }

  const total = Number(data.totalDurationSeconds ?? 0);
  const target = Number(data.targetDurationSeconds ?? data.weeklyGoalSeconds ?? DEFAULT_WEEK_TARGET_SECONDS);
  return {
    week: data.week ?? '',
    recordedDurationSeconds: data.recordedDurationSeconds,
    manualAdjustmentSeconds: data.manualAdjustmentSeconds,
    totalDurationSeconds: total,
    targetDurationSeconds: target,
    qualified: Boolean(data.qualified ?? total >= target),
  };
}

function adaptRecords(data: unknown): AttendanceRecordItem[] {
  const raw = unwrapArray<Record<string, unknown>>(data, 'items');
  return raw.map((item) => {
    const checkInTime = String(item.checkInAt ?? item.checkInTime ?? '');
    const checkOutRaw = item.checkOutAt ?? item.checkOutTime;
    return {
      id: String(item.id ?? item._id ?? checkInTime),
      checkInTime,
      checkOutTime: typeof checkOutRaw === 'string' ? checkOutRaw : null,
      durationSeconds: Number(item.durationSeconds ?? item.creditedSeconds ?? 0),
      status: typeof item.status === 'string' ? item.status : undefined,
      date: checkInTime ? checkInTime.slice(0, 10) : undefined,
    };
  });
}

function adaptPoints(data: {
  totalPoints?: number;
  wallet?: { coinBalance?: number };
  drawPoints?: { balance?: number; earned?: number; bonus?: number };
  cardsCount?: number;
}): PointsSummary {
  return {
    totalPoints: Number(data.wallet?.coinBalance ?? data.totalPoints ?? 0),
    weekPoints:
      typeof data.drawPoints?.earned === 'number' ? data.drawPoints.earned : undefined,
    cardsCount: typeof data.cardsCount === 'number' ? data.cardsCount : undefined,
  };
}

function adaptTeamRanking(data: unknown): TeamWeeklyRankingItem[] {
  const raw = unwrapArray<Record<string, unknown>>(data, 'items');
  return raw.map((item, idx) => {
    const realName = typeof item.realName === 'string' && item.realName.trim() ? item.realName.trim() : undefined;
    const nickname =
      typeof item.displayName === 'string' && item.displayName.trim() ? item.displayName.trim() : undefined;
    const username =
      typeof item.username === 'string' && item.username.trim() ? item.username.trim() : undefined;
    const getMemberTeamName = () => {
      if (typeof item.teamName === 'string') {
        return item.teamName;
      }
      if (item.enrollYear) {
        return `${item.enrollYear} 级`;
      }
      return undefined;
    };
    const getMemberAvatar = () => {
      if (typeof item.avatarUrl === 'string' && item.avatarUrl) {
        return item.avatarUrl;
      }
      if (typeof item.avatarBase64 === 'string' && item.avatarBase64) {
        return item.avatarBase64;
      }
      if (typeof item.avatar === 'string') {
        return item.avatar;
      }
      return undefined;
    };
    return {
      userId: String(item.memberKey ?? item.userId ?? idx),
      username,
      displayName: formatMemberDisplayName({
        realName,
        displayName: nickname,
        username: item.username,
      }),
      realName,
      nickname,
      avatar: getMemberAvatar(),
      teamName: getMemberTeamName(),
      totalDurationSeconds: Number(item.totalDurationSeconds ?? 0),
      rank: Number(item.rank ?? idx + 1),
      qualified: Boolean(item.assessmentComplete ?? item.qualified),
      titles: normalizeTitleBadges(item.titles),
    };
  });
}

function adaptTeamEvents(data: unknown): TeamEventItem[] {
  const raw = unwrapArray<Record<string, unknown>>(data, 'items');
  return raw.map((item) => ({
    id: String(item.id ?? item._id ?? ''),
    title: String(item.title ?? ''),
    description: typeof item.description === 'string' ? item.description : undefined,
    startTime: String(item.eventAt ?? item.startTime ?? item.startAt ?? ''),
    location: typeof item.location === 'string' ? item.location : undefined,
    status: typeof item.status === 'string' ? item.status : undefined,
  }));
}

function adaptNotifications(data: unknown): PunchNotificationItem[] {
  const raw = unwrapArray<Record<string, unknown>>(data, 'items');
  return raw.map((item) => ({
    id: String(item.id ?? item._id ?? ''),
    title: String(item.title ?? '系统通知'),
    body: String(item.message ?? item.body ?? ''),
    status: item.acknowledgedAt ? 'acknowledged' : 'unread',
    createdAt: String(item.createdAt ?? new Date().toISOString()),
  }));
}

function adaptMyTitles(data: MyTitlesView): MyTitlesView {
  return {
    weekKey: data.weekKey ?? '',
    eligible: data.eligible ?? true,
    equippedTitleId: data.equippedTitleId ?? null,
    hiddenTitleIds: Array.isArray(data.hiddenTitleIds) ? data.hiddenTitleIds : [],
    displayTitles: normalizeTitleBadges(data.displayTitles),
    catalog: Array.isArray(data.catalog) ? data.catalog : [],
  };
}

export const punchApi = {
  async fetchDashboardToday(week?: string, recordsLimit = 30, notificationsLimit = 30, canFallback?: () => boolean) {
    const response = overviewTransport.read(client, getOrbitEndpoints().punchApiBase, '/dashboard/today', { week, recordsLimit, notificationsLimit });
    return Promise.allSettled([
      overviewSection(response, 'attendance', adaptAttendance, () => punchApi.fetchAttendance(), PunchApiError, canFallback),
      overviewSection(response, 'teamActive', adaptTeamActive, () => punchApi.fetchTeamActiveSnapshot(), PunchApiError, canFallback),
      overviewSection(response, 'weeklyStats', adaptWeeklyStats, () => punchApi.fetchMyWeeklyStats(), PunchApiError, canFallback),
      overviewSection(response, 'records', adaptRecords, () => punchApi.fetchMyRecords(recordsLimit), PunchApiError, canFallback),
      overviewSection(response, 'points', adaptPoints, () => punchApi.fetchPoints(week), PunchApiError, canFallback),
      overviewSection(response, 'teamRanking', adaptTeamRanking, () => punchApi.fetchTeamWeeklyRanking(), PunchApiError, canFallback),
      overviewSection(response, 'teamEvents', adaptTeamEvents, () => punchApi.fetchTeamEvents(), PunchApiError, canFallback),
      overviewSection(response, 'notifications', adaptNotifications, () => punchApi.fetchNotifications('all', notificationsLimit), PunchApiError, canFallback),
      overviewSection(response, 'myTitles', adaptMyTitles, () => punchApi.fetchMyTitles(), PunchApiError, canFallback),
    ] as const);
  },

  fetchAttendanceOverview(week: string,
    loadMembers: (read: (membersCurrent?: () => boolean) => Promise<AdminMemberItem[]>, refresh: boolean) => Promise<AdminMemberItem[]> = read => read(),
    canFallback?: () => boolean) {
    const response = overviewTransport.read(client, getOrbitEndpoints().punchApiBase, '/admin/attendance/overview', { week });
    return {
      members: loadMembers((membersCurrent = canFallback) => overviewSection(response, 'members', (raw: { items: AdminMemberItem[] }) => raw.items,
        () => punchApi.fetchAdminMembers(), PunchApiError, membersCurrent), Boolean(response)),
      weeklyDurations: overviewSection(response, 'weeklyDurations', (raw: AdminWeeklyDurationsResponse) => raw,
        () => punchApi.fetchAdminWeeklyDurations({ week }), PunchApiError, canFallback),
    };
  },

  fetchLedgerOverview(params: AdminLedgerFilters & { view: 'entries' | 'trend'; granularity?: 'day' | 'month' }, canFallback?: () => boolean) {
    const { view, from, to, type, category, granularity, status, limit = 500 } = params;
    const response = overviewTransport.read(client, getOrbitEndpoints().punchApiBase, '/team-ledger/admin/overview', { ...params, limit });
    const summary = overviewSection(response, 'summary', (raw: AdminLedgerSummary) => raw,
      () => punchApi.fetchAdminLedgerSummary({ from, to, status: 'active' }), PunchApiError, canFallback);
    if (view === 'trend') {
      const trend = overviewSection(response, 'trend', (raw: { items: AdminLedgerBucket[] }) => raw.items,
        () => punchApi.fetchAdminLedgerTrend({ from, to, type, category, granularity }), PunchApiError, canFallback);
      return { summary, trend };
    }
    const entries = overviewSection(response, 'entries', (raw: { items: AdminLedgerEntry[] }) => raw.items,
      () => punchApi.fetchAdminLedgerEntries({ from, to, type, category, status, limit }), PunchApiError, canFallback);
    return { summary, entries };
  },

  async fetchAdminLedgerEntries(params?: AdminLedgerFilters) {
    const { data } = await client.get<{ items: AdminLedgerEntry[] }>(PUNCH_ENDPOINTS.adminLedgerEntries, { params });
    return data.items;
  },

  async createAdminLedgerEntry(input: CreateAdminLedgerInput) {
    const { data } = await client.post<AdminLedgerEntry>(PUNCH_ENDPOINTS.adminLedgerEntries, input);
    return data;
  },

  async voidAdminLedgerEntry(entryId: string, reason?: string) {
    const { data } = await client.patch<AdminLedgerEntry>(PUNCH_ENDPOINTS.adminLedgerEntry(entryId) + '/void', { reason });
    return data;
  },

  async reverseAdminLedgerEntry(entryId: string, requestKey: string, note?: string) {
    const { data } = await client.post<AdminLedgerEntry>(PUNCH_ENDPOINTS.adminLedgerEntry(entryId) + '/reversal', { note, requestKey });
    return data;
  },

  async fetchAdminLedgerSummary(params?: LedgerDates & { status?: LedgerStatus | 'all' }) {
    const { data } = await client.get<AdminLedgerSummary>(PUNCH_ENDPOINTS.adminLedgerSummary, { params });
    return data;
  },

  async fetchAdminLedgerTrend(params?: LedgerDates & { granularity?: 'day' | 'month'; type?: LedgerType; category?: string }) {
    const { data } = await client.get<{ items: AdminLedgerBucket[] }>(PUNCH_ENDPOINTS.adminLedgerTrend, { params });
    return data.items;
  },

  async exportAdminLedgerCsv() {
    const { data } = await client.get<string>(PUNCH_ENDPOINTS.adminLedgerExport, { responseType: 'text', headers: { Accept: 'text/csv' } });
    return data;
  },

  async submitPunchReport(input: SubmitPunchReportInput) {
    const { data } = await client.post<AdminReportItem>(PUNCH_ENDPOINTS.submitReport, createPunchReportForm(input));
    return data;
  },

  async fetchAdminReports(page = 1, pageSize = 20) {
    const { data } = await client.get<AdminReportsResponse>(PUNCH_ENDPOINTS.adminReports, { params: { page, pageSize } });
    return data;
  },

  async processAdminReport(reportId: string, input: ProcessAdminReportInput) {
    const { data } = await client.patch<AdminReportItem>(PUNCH_ENDPOINTS.adminReport(reportId), input);
    return data;
  },

  async fetchAdminReportImageBlob(reportId: string, imageId: string, signal?: AbortSignal) {
    const { data } = await client.get<Blob>(PUNCH_ENDPOINTS.adminReportImage(reportId, imageId), { responseType: 'blob', signal });
    return data;
  },
  fetchAdminAdjustmentContext,

  async fetchAdminWeeklyDurations(params?: { week?: string; enrollYear?: number }): Promise<AdminWeeklyDurationsResponse> {
    const { data } = await client.get<AdminWeeklyDurationsResponse>(PUNCH_ENDPOINTS.adminWeeklyDurations, { params });
    return data;
  },

  async createAdminDurationAdjustment(input: AdminAdjustDurationInput): Promise<void> {
    await client.post(PUNCH_ENDPOINTS.adminDurationAdjustments, {
      ...input,
      requestKey: input.requestKey ?? crypto.randomUUID(),
    });
  },

  async fetchAdminWeeklyAdjustments(week?: string): Promise<AdminWeeklyAdjustmentsResponse> {
    const { data } = await client.get<AdminWeeklyAdjustmentsResponse>(
      PUNCH_ENDPOINTS.adminWeeklyAdjustments, { params: { week } },
    );
    return data;
  },

  async fetchMemberRecords(memberKey: string, page = 1, pageSize = 30): Promise<AdminMemberRecordsResponse> {
    const { data } = await client.get<AdminMemberRecordsResponse>(PUNCH_ENDPOINTS.memberRecords(memberKey), {
      params: { page, pageSize },
    });
    return data;
  },

  async markAdminRecord(recordId: string, isMarked: boolean): Promise<AdminAttendanceRecord> {
    const { data } = await client.patch<AdminAttendanceRecord>(PUNCH_ENDPOINTS.adminRecordMark(recordId), { isMarked });
    return data;
  },

  async deleteAdminRecord(recordId: string): Promise<void> {
    await client.delete(PUNCH_ENDPOINTS.adminRecord(recordId));
  },

  async exportAdminRecordsCsv(week?: string): Promise<string> {
    const weekKey = week ? isoWeekToMondayKey(week) : undefined;
    if (weekKey === null) throw new PunchApiError('请输入有效的 ISO 周次。');
    const { data } = await client.get<string>(PUNCH_ENDPOINTS.adminRecordsExport, {
      params: { week: weekKey },
      responseType: 'text',
      headers: { Accept: 'text/csv' },
    });
    return data;
  },

  async fetchAdminWeeklyReports(week?: string): Promise<AdminWeeklyReportsResponse> {
    const { data } = await client.get<AdminWeeklyReportsResponse>(PUNCH_ENDPOINTS.adminWeeklyReports, { params: { week } });
    return data;
  },

  async fetchAdminMembers(): Promise<AdminMemberItem[]> {
    const { data } = await client.get<{ items: AdminMemberItem[] }>(PUNCH_ENDPOINTS.adminMembers);
    return data.items;
  },

  async updateAdminMember(userId: string, input: AdminUpdateMemberInput): Promise<void> {
    await client.patch(PUNCH_ENDPOINTS.adminMember(userId), input);
  },

  async deleteAdminMember(userId: string): Promise<void> {
    await client.delete(PUNCH_ENDPOINTS.adminMember(userId));
  },

  async fetchEligibilityEntries(): Promise<MemberEligibilityEntry[]> {
    const { data } = await client.get<{ items: MemberEligibilityEntry[] }>(PUNCH_ENDPOINTS.eligibilityEntries);
    return data.items;
  },

  async createEligibilityEntry(input: CreateEligibilityEntryInput): Promise<void> {
    await client.post(PUNCH_ENDPOINTS.eligibilityEntries, input);
  },

  async updateEligibilityEntry(entryId: string, input: UpdateEligibilityEntryInput): Promise<void> {
    await client.patch(PUNCH_ENDPOINTS.eligibilityEntry(entryId), input);
  },

  async deleteEligibilityEntry(entryId: string): Promise<void> {
    await client.delete(PUNCH_ENDPOINTS.eligibilityEntry(entryId));
  },

  async fetchAdminNetworkPolicy(): Promise<NetworkPolicyAdminConfig> {
    const { data } = await client.get<NetworkPolicyAdminConfig>(PUNCH_ENDPOINTS.adminNetworkPolicy);
    return data;
  },

  async fetchAdminNetworkAllowlist(): Promise<AttendanceNetworkAllowlist> {
    const { data } = await client.get<AttendanceNetworkAllowlist>(PUNCH_ENDPOINTS.adminNetworkAllowlist);
    return data;
  },

  async updateAdminNetworkAllowlist(userId: string, enabled: boolean): Promise<void> {
    await client.patch(`${PUNCH_ENDPOINTS.adminNetworkAllowlist}/${encodeURIComponent(userId)}`, { enabled });
  },

  async updateAdminNetworkPolicy(input: UpdateNetworkPolicyAdminInput): Promise<NetworkPolicyAdminConfig> {
    const { data } = await client.patch<NetworkPolicyAdminConfig>(PUNCH_ENDPOINTS.adminNetworkPolicy, input);
    return data;
  },

  async fetchAdminNetworkDebug(): Promise<NetworkPolicyDebugInfo> {
    const { data } = await client.get<NetworkPolicyDebugInfo>(PUNCH_ENDPOINTS.adminNetworkDebug);
    return data;
  },

  async fetchAdminTeamEvents(): Promise<AdminTeamEventItem[]> {
    const { data } = await client.get<{ items: AdminTeamEventItem[] }>(PUNCH_ENDPOINTS.adminTeamEvents);
    return data.items;
  },

  async createAdminTeamEvent(input: CreateTeamEventInput): Promise<void> {
    await client.post(PUNCH_ENDPOINTS.adminTeamEvents, input);
  },

  async updateAdminTeamEvent(eventId: string, input: UpdateTeamEventInput): Promise<void> {
    await client.patch(PUNCH_ENDPOINTS.adminTeamEvent(eventId), input);
  },
  async fetchCurrentUser(): Promise<PunchUser> {
    const { data } = await client.get<PunchUser>(PUNCH_ENDPOINTS.me);
    return data;
  },

  async fetchAttendance(): Promise<AttendanceSnapshot> {
    const { data } = await client.get<Parameters<typeof adaptAttendance>[0]>(PUNCH_ENDPOINTS.attendanceCurrent);
    return adaptAttendance(data);
  },

  /** 提交明确的考勤操作，返回服务端写入回执，不等待考勤快照刷新。 */
  async commitAttendance(action: FloatingPunchAction, isCurrent?: () => boolean): Promise<{
    remoteCheckOut?: boolean;
    checkOutNotice?: string;
  }> {
    const scan = await collectWifiScanForApi(true);
    if (isCurrent && !isCurrent()) throw new PunchApiError('登录状态已变更，请确认当前账号。', 401);
    try {
      const { data } = await client.post<{ remoteCheckOut?: boolean; checkOutNotice?: string }>(
        PUNCH_ENDPOINTS[action],
        scan.samples.length > 0 ? { wifiScan: scan.samples } : {},
      );
      if (action === 'checkIn' || !data?.remoteCheckOut) return {};
      return {
        remoteCheckOut: true,
        checkOutNotice: typeof data.checkOutNotice === 'string' ? data.checkOutNotice.trim() || undefined : undefined,
      };
    } catch (err) {
      if (err instanceof PunchApiError && err.status === 403 && scan.samples.length === 0 && scan.error) {
        throw new PunchApiError(`${err.message}（${scan.error}）`, 403);
      }
      throw err;
    }
  },

  /** 主窗签到后读取完整考勤快照。 */
  async checkIn(): Promise<AttendanceSnapshot> {
    await this.commitAttendance('checkIn');
    return this.fetchAttendance();
  },

  /** 主窗签退后读取完整考勤快照，并附上远程签退回执。 */
  async checkOut(): Promise<AttendanceSnapshot & { remoteCheckOut?: boolean; checkOutNotice?: string }> {
    const receipt = await this.commitAttendance('checkOut');
    return { ...await this.fetchAttendance(), ...receipt };
  },

  async sendAttendanceKeepAlive(forceWifiScan = true): Promise<{
    elapsedSeconds?: number;
    environment?: NetworkPolicyStatus;
  }> {
    const scan = await collectWifiScanForApi(forceWifiScan);
    const { data } = await client.post<{
      elapsedSeconds?: number;
      environment?: NetworkStatusPayload;
    }>(
      PUNCH_ENDPOINTS.keepAlive,
      scan.samples.length > 0 ? { wifiScan: scan.samples } : {},
    );

    return {
      elapsedSeconds: parseSessionDuration(data.elapsedSeconds),
      environment: data.environment ? mapNetworkStatus(data.environment, scan) : undefined,
    };
  },

  async fetchNetworkStatus(forceWifiScan = false): Promise<NetworkPolicyStatus> {
    const scan = await collectWifiScanForApi(forceWifiScan);
    try {
      const { data } = await client.post<NetworkStatusPayload>(
        PUNCH_ENDPOINTS.networkStatus,
        scan.samples.length > 0 ? { wifiScan: scan.samples } : {},
      );
      return mapNetworkStatus(data, scan);
    } catch (err) {
      // 兼容尚未部署 POST /network-policy/current-status 的旧版后端
      if (err instanceof PunchApiError && (err.status === 404 || err.status === 405)) {
        const { data } = await client.get<NetworkStatusPayload>(PUNCH_ENDPOINTS.networkStatus);
        if (typeof data.isAllowlisted === 'boolean') return mapNetworkStatus(data);
        const allowed = Boolean(data.isAllowed ?? data.allowed);
        return {
          allowed,
          clientIp: data.clientIp,
          reason: data.reason || (allowed ? undefined : '当前出口网络未在工作室考勤白名单中。'),
        };
      }
      throw err;
    }
  },

  async fetchWifiFingerprintConfig(): Promise<WifiFingerprintConfig> {
    const { data } = await client.get<WifiFingerprintConfig>(PUNCH_ENDPOINTS.adminWifiFingerprint);
    return {
      teamId: data.teamId ?? '',
      enabled: Boolean(data.enabled),
      anchors: Array.isArray(data.anchors) ? data.anchors : [],
      minMatchCount: typeof data.minMatchCount === 'number' ? data.minMatchCount : 2,
      minRssi: typeof data.minRssi === 'number' ? data.minRssi : -82,
      updatedAt: data.updatedAt ?? null,
    };
  },

  async updateWifiFingerprintConfig(
    input: UpdateWifiFingerprintInput,
  ): Promise<WifiFingerprintConfig> {
    const { data } = await client.patch<WifiFingerprintConfig>(
      PUNCH_ENDPOINTS.adminWifiFingerprint,
      input,
    );
    return {
      teamId: data.teamId ?? '',
      enabled: Boolean(data.enabled),
      anchors: Array.isArray(data.anchors) ? data.anchors : [],
      minMatchCount: typeof data.minMatchCount === 'number' ? data.minMatchCount : 2,
      minRssi: typeof data.minRssi === 'number' ? data.minRssi : -82,
      updatedAt: data.updatedAt ?? null,
    };
  },

  async fetchTeamActiveSnapshot(): Promise<{
    items: TeamActiveMember[];
    isFever: boolean;
    feverThreshold: number;
  }> {
    const { data } = await client.get<Parameters<typeof adaptTeamActive>[0]>(PUNCH_ENDPOINTS.teamActive);
    return adaptTeamActive(data);
  },

  async fetchTeamActive(): Promise<TeamActiveMember[]> {
    const snapshot = await this.fetchTeamActiveSnapshot();
    return snapshot.items;
  },

  async fetchMyWeeklyHistory(limit = 12): Promise<
    Array<{
      weekKey: string;
      totalDurationSeconds: number;
      weeklyGoalSeconds: number;
      assessmentComplete: boolean;
      sessionsCount: number;
    }>
  > {
    const { data } = await client.get<{
      items?: Array<{
        weekKey?: string;
        totalDurationSeconds?: number;
        weeklyGoalSeconds?: number;
        assessmentComplete?: boolean;
        sessionsCount?: number;
      }>;
      weeklyGoalSeconds?: number;
    }>(PUNCH_ENDPOINTS.myWeeklyStats, { params: { limit } });
    const fallbackGoal = Number(data.weeklyGoalSeconds ?? DEFAULT_WEEK_TARGET_SECONDS);
    return (data.items ?? []).map((item) => ({
      weekKey: String(item.weekKey ?? ''),
      totalDurationSeconds: Number(item.totalDurationSeconds ?? 0),
      weeklyGoalSeconds: Number(item.weeklyGoalSeconds ?? fallbackGoal),
      assessmentComplete: Boolean(item.assessmentComplete),
      sessionsCount: Number(item.sessionsCount ?? 0),
    }));
  },

  async fetchMyWeeklyStats(): Promise<MyWeeklyStats> {
    const { data } = await client.get<Parameters<typeof adaptWeeklyStats>[0]>(PUNCH_ENDPOINTS.myWeeklyStats);
    return adaptWeeklyStats(data);
  },

  async fetchTeamWeeklyRanking(): Promise<TeamWeeklyRankingItem[]> {
    const { data } = await client.get<Parameters<typeof adaptTeamRanking>[0]>(PUNCH_ENDPOINTS.teamWeeklyStats);
    return adaptTeamRanking(data);
  },

  /** 旧调用默认取第一页；成长日历与历史考核下钻按需继续翻页。 */
  async fetchMyRecords(pageSize = 50, page = 1): Promise<AttendanceRecordItem[]> {
    const { data } = await client.get<Parameters<typeof adaptRecords>[0]>(PUNCH_ENDPOINTS.myRecords, {
      params: { page, pageSize },
    });
    return adaptRecords(data);
  },

  async fetchPoints(week?: string): Promise<PointsSummary> {
    const { data } = await client.get<Parameters<typeof adaptPoints>[0]>(PUNCH_ENDPOINTS.myPoints, {
      params: week ? { week } : undefined,
    });
    return adaptPoints(data);
  },

  async fetchWeeklyReport(week: string): Promise<WeeklyReportItem | null> {
    const { data } = await client.get<{ week?: string; item?: Record<string, unknown> | null }>(
      PUNCH_ENDPOINTS.myWeeklyReport,
      { params: { week } },
    );
    if (!data?.item) return null;
    return normalizeWeeklyReportItem(data.item, data.week ?? week);
  },

  async saveWeeklyReport(week: string, content: string): Promise<WeeklyReportItem> {
    const trimmed = content.trim();
    const { data } = await client.put<{ week?: string; item?: Record<string, unknown> }>(
      PUNCH_ENDPOINTS.myWeeklyReport,
      { weekKey: week, content: trimmed, status: 'generated' },
      { params: { week } },
    );
    return data?.item
      ? normalizeWeeklyReportItem(data.item, data.week ?? week)
      : { week, weekKey: week, content: trimmed, status: WeeklyReportState.Generated };
  },

  async fetchTeamEvents(): Promise<TeamEventItem[]> {
    const { data } = await client.get<Parameters<typeof adaptTeamEvents>[0]>(PUNCH_ENDPOINTS.teamEvents);
    return adaptTeamEvents(data);
  },

  async fetchNotifications(status = 'all', limit = 30): Promise<PunchNotificationItem[]> {
    const { data } = await client.get<Parameters<typeof adaptNotifications>[0]>(PUNCH_ENDPOINTS.notifications, {
      params: { status, limit },
    });
    return adaptNotifications(data);
  },

  async acknowledgeNotification(id: string): Promise<void> {
    await client.patch(PUNCH_ENDPOINTS.ackNotification(id));
  },

  async fetchMyTitles(): Promise<MyTitlesView> {
    const { data } = await client.get<Parameters<typeof adaptMyTitles>[0]>(PUNCH_ENDPOINTS.titlesMe);
    return adaptMyTitles(data);
  },

  async equipTitle(titleId: string | null): Promise<MyTitlesView> {
    const { data } = await client.patch<MyTitlesView>(PUNCH_ENDPOINTS.titlesEquip, { titleId });
    return {
      weekKey: data.weekKey ?? '',
      eligible: data.eligible ?? true,
      equippedTitleId: data.equippedTitleId ?? null,
      hiddenTitleIds: Array.isArray(data.hiddenTitleIds) ? data.hiddenTitleIds : [],
      displayTitles: normalizeTitleBadges(data.displayTitles),
      catalog: Array.isArray(data.catalog) ? data.catalog : [],
    };
  },

  async setTitleVisibility(titleId: string, hidden: boolean): Promise<MyTitlesView> {
    const { data } = await client.patch<MyTitlesView>(PUNCH_ENDPOINTS.titlesVisibility, {
      titleId,
      hidden,
    });
    return {
      weekKey: data.weekKey ?? '',
      eligible: data.eligible ?? true,
      equippedTitleId: data.equippedTitleId ?? null,
      hiddenTitleIds: Array.isArray(data.hiddenTitleIds) ? data.hiddenTitleIds : [],
      displayTitles: normalizeTitleBadges(data.displayTitles),
      catalog: Array.isArray(data.catalog) ? data.catalog : [],
    };
  },

  async fetchCardGame(): Promise<CardGameView> {
    const { data } = await client.get<CardGameView>(PUNCH_ENDPOINTS.cardsMe);
    return data;
  },

  async performCardAction(input: CardGameActionInput): Promise<CardGameActionResponse> {
    const { data } = await client.post<CardGameActionResponse>(PUNCH_ENDPOINTS.cardsActions, input);
    return data;
  },

  async getCardActionStatus(requestKey: string, conversionScope: string): Promise<CardGameActionResponse> {
    const { data } = await client.get<CardGameActionResponse>(
      `${PUNCH_ENDPOINTS.cardsActions}/${encodeURIComponent(requestKey)}`,
      { params: { conversionScope } },
    );
    return data;
  },

  async acknowledgeCardGifts(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await client.post(PUNCH_ENDPOINTS.cardsGiftsAck, { ids });
  },

  async acknowledgeCardDefenses(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await client.post(PUNCH_ENDPOINTS.cardsDefensesAck, { ids });
  },

  async acknowledgeCardInteractions(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await client.post(PUNCH_ENDPOINTS.cardsInteractionsAck, { ids });
  },

  getCachedCardArtUrl(cardId: string): string | null {
    return cardArtUrlCache.get(cardId) ?? null;
  },

  async fetchCardArtUrl(cardId: string, signal?: AbortSignal): Promise<string> {
    const cached = cardArtUrlCache.get(cardId);
    if (cached) return cached;

    const existing = cardArtInFlight.get(cardId);
    if (existing) return existing;

    const task = (async () => {
      // 1. 优先命中本地磁盘 CacheStorage（重启后秒出卡面，无需重复从 RustFS 下载 2MB 原图）
      const diskBlob = await readCardArtFromDiskCache(cardId);
      if (diskBlob) {
        const url = URL.createObjectURL(diskBlob);
        cardArtUrlCache.set(cardId, url);
        return url;
      }
      // 2. 回源拉取并写入本地持久缓存
      const { data } = await client.get<Blob>(PUNCH_ENDPOINTS.cardsArt(cardId), {
        responseType: 'blob',
        signal,
      });
      void writeCardArtToDiskCache(cardId, data);
      const url = URL.createObjectURL(data);
      cardArtUrlCache.set(cardId, url);
      return url;
    })().finally(() => {
      cardArtInFlight.delete(cardId);
    });

    cardArtInFlight.set(cardId, task);
    return task;
  },

  prefetchCardArt(cardIds: string[]): void {
    const pending = cardIds.filter((id) => !cardArtUrlCache.has(id) && !cardArtInFlight.has(id)).slice(0, 8);
    if (pending.length === 0) return;
    let cursor = 0;
    const worker = async () => {
      while (cursor < pending.length) {
        const id = pending[cursor++]!;
        try {
          await punchApi.fetchCardArtUrl(id);
        } catch {
          // 静默跳过预热失败
        }
      }
    };
    void Promise.all([worker(), worker()]);
  },
};
