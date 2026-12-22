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

export function normalizePunchError(err: unknown): PunchApiError {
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

export const cardArtUrlCache = new Map<string, string>();
export const cardArtInFlight = new Map<string, Promise<string>>();
export const CARD_ART_CACHE_NAME = 'orbit-card-art-v1';

export async function readCardArtFromDiskCache(cardId: string): Promise<Blob | null> {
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

export async function writeCardArtToDiskCache(cardId: string, blob: Blob): Promise<void> {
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

export const client = axios.create({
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

export function unwrapArray<T>(data: unknown, key: string): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === 'object' && key in data) {
    const value = (data as Record<string, unknown>)[key];
    if (Array.isArray(value)) return value as T[];
  }
  return [];
}

export function normalizeTitleBadges(raw: unknown): MemberTitleBadge[] {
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

export interface WifiScanPayloadSample {
  bssid: string;
  ssid?: string;
  rssi?: number;
}

export async function collectWifiScanForApi(force: boolean): Promise<{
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

export type NetworkStatusPayload = Pick<NetworkPolicyStatus,
  'isAllowlisted' | 'ipAllowed' | 'clientIp' | 'reason' | 'wifiFingerprintEnabled'
  | 'wifiAllowed' | 'matchedCount' | 'requiredMatchCount' | 'configuredAnchorCount'
> & { isAllowed?: boolean; allowed?: boolean };

export function mapNetworkStatus(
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

export function fetchAdminAdjustmentContext(userId: string): Promise<AdminAdjustmentContext>;
export function fetchAdminAdjustmentContext(userId?: undefined): Promise<AdminWeeklyAdjustmentsResponse>;
export function fetchAdminAdjustmentContext(userId?: string): Promise<AdminAdjustmentContext | AdminWeeklyAdjustmentsResponse>;
export async function fetchAdminAdjustmentContext(userId?: string): Promise<AdminAdjustmentContext | AdminWeeklyAdjustmentsResponse> {
  const { data } = await client.get<AdminAdjustmentContext | AdminWeeklyAdjustmentsResponse>(
    PUNCH_ENDPOINTS.adminAdjustmentContext, { params: { userId } },
  );
  return data;
}

export function normalizeWeeklyReportItem(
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
export function parseSessionDuration(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

export function adaptAttendance(data: {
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

export function adaptTeamActive(data: unknown): { items: TeamActiveMember[]; isFever: boolean; feverThreshold: number } {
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

export type Breakdown = Pick<MyWeeklyStats, 'recordedDurationSeconds' | 'manualAdjustmentSeconds'>;

export function adaptWeeklyStats(data: Breakdown & {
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

export function adaptRecords(data: unknown): AttendanceRecordItem[] {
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

export function adaptPoints(data: {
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

export function adaptTeamRanking(data: unknown): TeamWeeklyRankingItem[] {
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

export function adaptTeamEvents(data: unknown): TeamEventItem[] {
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

export function adaptNotifications(data: unknown): PunchNotificationItem[] {
  const raw = unwrapArray<Record<string, unknown>>(data, 'items');
  return raw.map((item) => ({
    id: String(item.id ?? item._id ?? ''),
    title: String(item.title ?? '系统通知'),
    body: String(item.message ?? item.body ?? ''),
    status: item.acknowledgedAt ? 'acknowledged' : 'unread',
    createdAt: String(item.createdAt ?? new Date().toISOString()),
  }));
}

export function adaptMyTitles(data: MyTitlesView): MyTitlesView {
  return {
    weekKey: data.weekKey ?? '',
    eligible: data.eligible ?? true,
    equippedTitleId: data.equippedTitleId ?? null,
    hiddenTitleIds: Array.isArray(data.hiddenTitleIds) ? data.hiddenTitleIds : [],
    displayTitles: normalizeTitleBadges(data.displayTitles),
    catalog: Array.isArray(data.catalog) ? data.catalog : [],
  };
}

