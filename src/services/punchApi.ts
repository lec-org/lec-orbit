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

import { collectWifiScanForApi, readCardArtFromDiskCache, writeCardArtToDiskCache, PUNCH_ENDPOINTS, PunchApiError, adaptAttendance, adaptMyTitles, adaptNotifications, adaptPoints, adaptRecords, adaptTeamActive, adaptTeamEvents, adaptTeamRanking, adaptWeeklyStats, cardArtInFlight, cardArtUrlCache, client, fetchAdminAdjustmentContext, mapNetworkStatus, normalizeTitleBadges, normalizeWeeklyReportItem, parseSessionDuration } from './punchApiHelpers';
import type { NetworkStatusPayload } from './punchApiHelpers';
export { PunchApiError, PUNCH_ENDPOINTS } from './punchApiHelpers';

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
