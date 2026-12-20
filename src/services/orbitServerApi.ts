import { NotificationSignal, MiniAppKind, MiniAppPublicationState } from '../shared/business-enums';
import { AttendeeReply, BusyBlockKind } from '../shared/calendar-enums';
import { CalendarSignal, ApprovalState, MailDeliveryState } from '../shared/business-enums';
/** Orbit 后端接口与 WebSocket 实时推送客户端。 */
import { overviewSection, overviewTransport } from './overview';
import axios, { AxiosError } from 'axios';
import type {
  EconomyAsset, EconomyCredential, EconomyCredentialInput, EconomyGrantInput, EconomyIssuedCredential,
  EconomyLedgerItem, EconomyOrder, EconomyResolveInput, EconomyTipInput, EconomyWallet,
} from '@shared/economy';
import type { CapsuleUpdateHint } from '@shared/capsule';
import type { OrbitPermission } from '@shared/permissions';
import type { PetFeedResponseDTO, PetFoodId, PetProfileResponseDTO, UserBotTokenItemDTO } from '@shared/pet';
import { getOrbitEndpoints } from '@shared/env';
import type { MiniAppCatalogItem, MiniAppDetail, OrbitAppManifest } from '@shared/miniapp';
import type {
  MailTemplateDefinition,
  SaveMailTemplatePayload,
} from '@shared/mailTemplates';
import { dutyVersion, editableDutyVersion, OrbitHttpError, parseDutyResponse } from './dutySync';
import { getOrbitClient } from './orbitClient';

export interface OrbitAnnouncement {
  id: string;
  title: string;
  contentHtml: string;
  contentText: string;
  pinned: boolean;
  authorId: string;
  authorName: string;
  authorAvatar: string;
  readCount: number;
  totalCount: number;
  isReadByMe: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OrbitReceiptMember {
  userId: string;
  username: string;
  displayName: string;
  avatar: string;
  isCaptain: boolean;
  readAt?: string;
}

export interface OrbitAnnouncementReceipts {
  announcementId: string;
  readCount: number;
  unreadCount: number;
  totalCount: number;
  read: OrbitReceiptMember[];
  unread: OrbitReceiptMember[];
}

export interface OrbitNotificationItem {
  id: string;
  sourceApp: string;
  eventType: string;
  title: string;
  body: string;
  payload: Record<string, unknown>;
  targetUserId?: string;
  actionStatus?: `${ApprovalState}`;
  actionNote?: string;
  actionBy?: string;
  actionAt?: string;
  isRead: boolean;
  createdAt: string;
}

export interface MiniAppFunctionSourceFile {
  path: string;
  isBinary: boolean;
  sizeBytes: number;
  source: string | null;
}

export interface MiniAppVersionFunctionsSource {
  appId: string;
  versionId: string;
  version?: string;
  hasFunctions: boolean;
  routes: string[];
  timeoutMs?: number;
  allowStreaming?: boolean;
  sha256?: string;
  files: MiniAppFunctionSourceFile[];
}

export interface MiniAppSecretSummary {
  name: string;
  updatedBy: string;
  updatedAt: string;
}

export interface MiniAppFnLogEntry {
  requestId: string;
  fnName: string;
  userId: string;
  status: number;
  durationMs: number;
  logs: Array<{ level: string; text: string }>;
  error?: string;
  createdAt: string;
}

export interface ActiveHubPlayer {
  userId: string;
  username: string;
  displayName: string;
  avatar: string;
  enrollYear: number | null;
  appId: string;
  appName: string;
  appType: string;
  appIconUrl: string;
  startedAt: string;
}

export interface MiniAppReviewItem {
  userId: string;
  username: string;
  displayName: string;
  avatar: string;
  enrollYear: number | null;
  score: number;
  comment: string;
  ratedAt: string;
}

export interface MiniAppPlayerStatItem {
  userId: string;
  username: string;
  displayName: string;
  avatar: string;
  enrollYear: number | null;
  playCount: number;
  totalDurationSeconds: number;
  lastPlayedAt: string;
  score: number | null;
  comment: string;
}

export interface MiniAppDailyTrendPoint {
  day: string;
  plays: number;
  uniquePlayers: number;
}

export interface MiniAppEngagementStats {
  appId: string;
  appName: string;
  ownerId: string;
  totalPlays: number;
  uniquePlayers: number;
  avgRating: number | null;
  ratingCount: number;
  activePlayers: ActiveHubPlayer[];
  myPlayCount: number;
  myRating: { score: number; comment: string; ratedAt: string } | null;
  myRatingChances: number;
  isOwner: boolean;
  dailyRatingsRemaining: number;
  dailyAppRatingsRemaining: number;
  dailyMaxRatingsGlobal: number;
  dailyMaxRatingsPerApp: number;
  canViewPlayers: boolean;
  dailyTrend?: MiniAppDailyTrendPoint[];
  reviews: MiniAppReviewItem[];
  players: MiniAppPlayerStatItem[];
}

export interface MiniAppLeaderboardItem {
  rank: number;
  appId: string;
  name: string;
  type: string;
  engine: string;
  iconUrl: string;
  description: string;
  ownerId: string;
  ownerName: string;
  totalPlays: number;
  uniquePlayers: number;
  avgRating: number | null;
  ratingCount: number;
  bayesianScore: number;
  activePlayerCount: number;
  myRatingChances: number;
  myRatingScore: number | null;
}

export type StudioAttendeeResponse = `${AttendeeReply}`;

import type { CalendarEvent, CalendarMeetingSettings } from '@shared/calendar';

export interface StudioCalendarEventDTO extends CalendarMeetingSettings, Pick<CalendarEvent, 'occurrenceId' | 'originalDate' | 'seriesStartDate' | 'seriesEndDate' | 'seriesStartTime' | 'seriesEndTime' | 'linkedDoc' | 'docStatus' | 'docError' | 'autoDocDueAt'> {
  id: string;
  title: string;
  description: string;
  location: string;
  allDay: boolean;
  startDate: string;
  endDate: string;
  startTime: string;
  endTime: string;
  reminderMinutes: number | null;
  attendeeUserIds?: string[];
  attendeeGrades?: number[];
  attendeeResponses?: Record<string, StudioAttendeeResponse>;
  creatorId: string;
  creatorName: string;
  creatorAvatar: string;
  createdAt: string;
  updatedAt: string;
}

export interface StudioCalendarEventPayload extends CalendarMeetingSettings {
  title: string;
  description?: string;
  location?: string;
  allDay?: boolean;
  startDate: string;
  endDate?: string;
  startTime?: string;
  endTime?: string;
  reminderMinutes?: number | null;
  attendeeUserIds?: string[];
  attendeeGrades?: number[];
}

export interface FreeBusyBlockDTO {
  id: string;
  kind: `${BusyBlockKind}`;
  title: string;
  location: string;
  allDay: boolean;
  startTime: string;
  endTime: string;
  color: string;
  status: StudioAttendeeResponse;
  meta?: string;
}

export interface MemberFreeBusyTimelineDTO {
  userId: string;
  username: string;
  displayName: string;
  avatar: string;
  enrollYear: number | null;
  isCaptain: boolean;
  hasScheduleSynced: boolean;
  snapshotUpdatedAt: string | null;
  blocks: FreeBusyBlockDTO[];
}

export interface FreeBusySnapshotPayload {
  schedule: {
    scheduleName: string;
    startDate: string;
    totalWeeks: number;
    weekStartDay: number;
    slots: Array<{ section: number; startTime: string; endTime: string }>;
    courses: Array<{
      id: string;
      name: string;
      color: string;
      meetings: Array<{
        id: string;
        dayOfWeek: number;
        startSection: number;
        endSection: number;
        weeks: number[];
        location: string;
        teacher: string;
      }>;
    }>;
  } | null;
  personalEvents: Array<{
    id: string;
    title: string;
    location: string;
    allDay: boolean;
    startDate: string;
    endDate: string;
    startTime: string;
    endTime: string;
    color: string;
    calendarName: string;
  }>;
}

export type OrbitRealtimeDomain = 'orbit/center' | 'hub/presence';

export type OrbitWsEvent = {
  domain?: OrbitRealtimeDomain;
  seq?: number;
} & ({
  type: 'capsule.updated';
  payload: CapsuleUpdateHint;
} | {
  type:
    | 'orbit.ready'
    | 'announcement.created'
    | 'announcement.updated'
    | 'announcement.deleted'
    | 'announcement.receipt'
    | `${NotificationSignal}`
    | 'miniapp.realtime'
    | 'hub.presence.updated'
    | `${CalendarSignal}`;
  payload: Record<string, unknown>;
});

export type OrbitMailTemplateId = string;

export type OrbitMailStatus =
  `${MailDeliveryState}`;

export interface OrbitMailStatusCounts {
  pending: number;
  sending: number;
  sent: number;
  failed: number;
  dead: number;
  cancelled: number;
  total: number;
}

export interface OrbitMailServiceStatus {
  readOnly?: boolean;
  provider: string;
  configured: boolean;
  fromAddress: string;
  fromName: string;
  replyTo: string;
  workerEnabled: boolean;
  rateLimitPerMinute: number;
  maxAttempts: number;
  counts: OrbitMailStatusCounts;
  sentLast24Hours: number;
}

export type OrbitMailTemplateDescriptor = MailTemplateDefinition;

export interface OrbitMailPreviewResult {
  templateId: OrbitMailTemplateId;
  subject: string;
  htmlBody: string;
  textBody: string;
  normalizedVars: Record<string, unknown>;
}

export interface OrbitMailMessageSummary {
  id: string;
  idempotencyKey: string;
  batchId: string | null;
  source: string;
  templateId: string;
  tagName: string;
  fromAddress: string;
  fromName: string;
  replyTo: string;
  toEmail: string;
  toName: string;
  subject: string;
  status: OrbitMailStatus;
  provider: string;
  providerMessageId: string;
  attempts: number;
  maxAttempts: number;
  lastError: string;
  retryable?: boolean;
  nextRetryAt: string;
  sentAt: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface OrbitMailMessageDetail extends OrbitMailMessageSummary {
  htmlBody: string;
  textBody: string;
  templateVars: Record<string, unknown>;
}

export interface OrbitMailSendBatchResult {
  batchId: string;
  total: number;
  queued: number;
  deduplicated: number;
  items: Array<{ deduplicated: boolean; message: OrbitMailMessageSummary }>;
}

const client = axios.create({
  timeout: 15_000,
  headers: { Accept: 'application/json' },
});

client.interceptors.request.use(async (config) => {
  config.baseURL ??= getOrbitEndpoints().orbitApiBase;
  const token = await getOrbitClient().auth.getApiToken('orbit');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

client.interceptors.response.use(
  (res) => res,
  (err: unknown) => {
    if (err instanceof AxiosError) {
      const msg = (err.response?.data as { error?: string } | undefined)?.error;
      return Promise.reject(new OrbitHttpError(msg || err.message || '请求 Orbit 服务失败', err.response?.status));
    }
    return Promise.reject(err);
  },
);

export const orbitServerApi = {
  async fetchCurrentUser() {
    const { data } = await client.get<{ userId: string; permissions?: OrbitPermission[] }>('/api/v1/me');
    return data;
  },
  async listBotTokens() {
    return (await client.get<{ items: UserBotTokenItemDTO[] }>('/api/v1/bot/tokens')).data;
  },
  async createBotToken(name: string) {
    return (await client.post<{ item: UserBotTokenItemDTO; rawToken: string }>('/api/v1/bot/tokens', { name })).data;
  },
  async revokeBotToken(id: string) {
    return (await client.delete<{ ok: boolean }>(`/api/v1/bot/tokens/${encodeURIComponent(id)}`)).data;
  },
  async sendBotTestPush(id: string) {
    return (await client.post<{ ok: boolean; id: string; createdAt: string }>(`/api/v1/bot/tokens/${encodeURIComponent(id)}/test`)).data;
  },
  async getPetProfile() {
    return (await client.get<PetProfileResponseDTO>('/api/v1/bot/pet/profile')).data;
  },
  async feedPet(foodId: PetFoodId, requestKey: string, expectedCostCoins: number) {
    return (await client.post<PetFeedResponseDTO>('/api/v1/bot/pet/feed/confirmed', {
      foodId, requestKey, expectedCostCoins,
    })).data;
  },
  async listEconomyCredentials() {
    const { data } = await client.get<{ items: EconomyCredential[] }>('/api/v1/admin/economy/credentials');
    return data.items;
  },

  async issueOrRotateEconomyCredential(appId: string, input: EconomyCredentialInput) {
    const { data } = await client.post<EconomyIssuedCredential>(`/api/v1/admin/economy/apps/${encodeURIComponent(appId)}/credential`, input);
    return data;
  },

  async revokeEconomyCredential(appId: string) {
    await client.delete(`/api/v1/admin/economy/apps/${encodeURIComponent(appId)}/credential`);
  },

  async listDisputedEconomyOrders() {
    const { data } = await client.get<{ items: EconomyOrder[] }>('/api/v1/admin/economy/orders/disputed');
    return data.items;
  },

  async resolveEconomyOrder(orderId: string, input: EconomyResolveInput) {
    const { data } = await client.post<EconomyOrder>(`/api/v1/admin/economy/orders/${encodeURIComponent(orderId)}/resolve`, input);
    return data;
  },

  async forceRefundEconomyOrder(orderId: string, note?: string) {
    const { data } = await client.post<EconomyOrder>(`/api/v1/admin/economy/orders/${encodeURIComponent(orderId)}/refund`, { note });
    return data;
  },

  async grantEconomyCoins(input: EconomyGrantInput) {
    await client.post('/api/v1/admin/economy/grant', input);
  },

  async getMyEconomyWallet() {
    const { data } = await client.get<EconomyWallet>('/api/v1/economy/wallet');
    return data;
  },

  async listMyEconomyLedger(params?: { asset?: EconomyAsset; limit?: number }) {
    const { data } = await client.get<{ items: EconomyLedgerItem[] }>('/api/v1/economy/ledger', { params });
    return data.items;
  },

  async listMyEconomyOrders(limit = 50) {
    const { data } = await client.get<{ items: EconomyOrder[] }>('/api/v1/economy/orders', { params: { limit } });
    return data.items;
  },

  async tipEconomyCoin(input: EconomyTipInput) {
    await client.post('/api/v1/economy/tip', input);
  },
  async getDutySchedule() {
    return parseDutyResponse((await client.get<unknown>('/api/v1/duty-schedule')).data);
  },
  async getEditableDutySchedule() {
    const data = await this.getDutySchedule();
    return { ...data, version: editableDutyVersion(data) };
  },
  async saveDutySchedule(groups: string[][], version: string | null): Promise<string | null> {
    const res = await client.put<{ version: string }>('/api/v1/duty-schedule', { groups, version }, {
      validateStatus: status => status === 409 || (status >= 200 && status < 300),
    });
    return res.status === 409 ? null : dutyVersion(res.data?.version);
  },
  async fetchInboxOverview(canFallback?: () => boolean) {
    const response = overviewTransport.read(client, getOrbitEndpoints().orbitApiBase, '/api/v1/inbox/overview');
    const [announcements, notifications] = await Promise.allSettled([
      overviewSection(response, 'announcements', (items: OrbitAnnouncement[]) => items, () => orbitServerApi.listAnnouncements(), OrbitHttpError, canFallback),
      overviewSection(response, 'notifications', (items: OrbitNotificationItem[]) => items, () => orbitServerApi.listNotifications(), OrbitHttpError, canFallback),
    ]);
    return { announcements, notifications };
  },

  fetchHubOverview(
    loadPresence: (read: () => Promise<ActiveHubPlayer[]>) => Promise<ActiveHubPlayer[]> = read => read(),
    canFallbackCatalog?: () => boolean,
    stillOnHub = canFallbackCatalog,
  ) {
    const response = overviewTransport.read(client, getOrbitEndpoints().orbitApiBase, '/api/v1/hub/overview', { sort: 'composite', type: 'all' });
    return {
      catalog: overviewSection(response, 'catalog', (items: MiniAppCatalogItem[]) => items, () => orbitServerApi.listMiniApps(), OrbitHttpError, canFallbackCatalog),
      presence: loadPresence(() => overviewSection(response, 'presence', (items: ActiveHubPlayer[]) => items, () => orbitServerApi.listMiniAppPresence(), OrbitHttpError, stillOnHub)),
      leaderboard: overviewSection(response, 'leaderboard', (value: { sort: 'composite' | 'rating' | 'plays'; items: MiniAppLeaderboardItem[] }) => value,
        () => orbitServerApi.getMiniAppLeaderboard({ sort: 'composite', type: 'all' }), OrbitHttpError, stillOnHub),
    };
  },

  async listAnnouncements(): Promise<OrbitAnnouncement[]> {
    const { data } = await client.get<{ items: OrbitAnnouncement[] }>('/api/v1/announcements');
    return data.items ?? [];
  },

  async createAnnouncement(input: {
    title: string;
    contentHtml: string;
    pinned: boolean;
  }): Promise<OrbitAnnouncement> {
    const { data } = await client.post<OrbitAnnouncement>('/api/v1/announcements', input);
    return data;
  },

  async updateAnnouncement(
    id: string,
    input: { title?: string; contentHtml?: string; pinned?: boolean },
  ): Promise<void> {
    await client.patch(`/api/v1/announcements/${encodeURIComponent(id)}`, input);
  },

  async deleteAnnouncement(id: string): Promise<void> {
    await client.delete(`/api/v1/announcements/${encodeURIComponent(id)}`);
  },

  async markAnnouncementRead(
    id: string,
  ): Promise<{ announcementId: string; readCount: number; totalCount: number }> {
    const { data } = await client.post<{
      announcementId: string;
      readCount: number;
      totalCount: number;
    }>(`/api/v1/announcements/${encodeURIComponent(id)}/read`);
    return data;
  },

  async getAnnouncementReceipts(id: string): Promise<OrbitAnnouncementReceipts> {
    const { data } = await client.get<OrbitAnnouncementReceipts>(
      `/api/v1/announcements/${encodeURIComponent(id)}/receipts`,
    );
    return data;
  },

  async remindUnread(id: string): Promise<{ remindedCount: number }> {
    const { data } = await client.post<{ remindedCount: number }>(
      `/api/v1/announcements/${encodeURIComponent(id)}/remind-unread`,
    );
    return data;
  },

  async uploadAnnouncementImage(file: File): Promise<string> {
    const form = new FormData();
    form.append('file', file);
    const { data } = await client.post<{ url: string }>('/api/v1/uploads/image', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return data.url;
  },

  async listNotifications(params?: {
    sourceApp?: string;
    unreadOnly?: boolean;
  }): Promise<OrbitNotificationItem[]> {
    const { data } = await client.get<{ items: OrbitNotificationItem[] }>('/api/v1/notifications', {
      params,
    });
    return data.items ?? [];
  },

  async markNotificationRead(id: string): Promise<void> {
    await client.post(`/api/v1/notifications/${encodeURIComponent(id)}/read`);
  },

  async markAllNotificationsRead(): Promise<void> {
    await client.post('/api/v1/notifications/read-all');
  },

  async handleNotificationAction(
    id: string,
    decision: 'approve' | 'deny',
    note?: string,
  ): Promise<{ id: string; actionStatus: 'approved' | 'denied' }> {
    const { data } = await client.post<{ id: string; actionStatus: 'approved' | 'denied' }>(
      `/api/v1/notifications/${encodeURIComponent(id)}/action`,
      { decision, note },
    );
    return data;
  },

  async createDocEditRequest(
    pageKey: string,
    reason: string,
  ): Promise<{ ok: boolean; requestId: string; pageTitle: string; authorName: string; description: string }> {
    const { data } = await client.post('/api/v1/doc-requests', { pageKey, reason });
    return data;
  },

  async listMiniApps(params?: {
    type?: `${MiniAppKind}`;
    engine?: string;
    q?: string;
    mine?: boolean;
    pending?: boolean;
  }): Promise<MiniAppCatalogItem[]> {
    try {
      const { data } = await client.get<{ items: MiniAppCatalogItem[] }>('/api/v1/apps', {
        params: {
          ...(params?.type ? { type: params.type } : {}),
          ...(params?.engine && params.engine !== 'all' ? { engine: params.engine } : {}),
          ...(params?.q ? { q: params.q } : {}),
          ...(params?.mine ? { mine: '1' } : {}),
          ...(params?.pending ? { pending: '1' } : {}),
        },
      });
      return data.items ?? [];
    } catch (err) {
      if (err instanceof Error && err.message.includes('404')) {
        throw new Error(
          '暂时无法同步线上作品（HTTP 404）。你仍可运行内置示例或使用本地调试。',
        );
      }
      throw err;
    }
  },

  async getMiniApp(id: string): Promise<MiniAppDetail> {
    const { data } = await client.get<MiniAppDetail>(`/api/v1/apps/${encodeURIComponent(id)}`);
    return data;
  },

  async uploadMiniAppZip(input: {
    blob: Blob;
    fileName: string;
    targetAppId?: string;
    channel: 'preview' | 'release';
    changelog: string;
    directPublish?: boolean;
  }): Promise<MiniAppCatalogItem> {
    const form = new FormData();
    form.append('file', input.blob, input.fileName);
    form.append('channel', input.channel);
    form.append('changelog', input.changelog);
    if (input.targetAppId) form.append('targetAppId', input.targetAppId);
    if (input.directPublish) {
      form.append('directPublish', 'true');
    }
    const { data } = await client.post<MiniAppCatalogItem>('/api/v1/apps/upload', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 120_000,
    });
    return data;
  },

  async importGitHubMiniApp(input: {
    targetAppId?: string;
    bundleUrl: string;
    bundleSha256: string;
    bundleSize?: number;
    iconUrl?: string;
    channel: 'preview' | 'release';
    changelog: string;
    directPublish?: boolean;
    manifest: OrbitAppManifest;
    functionFiles?: Array<{ path: string; contentBase64: string }>;
  }): Promise<MiniAppCatalogItem> {
    const { data } = await client.post<MiniAppCatalogItem>('/api/v1/apps/import-github', input, {
      timeout: 60_000,
    });
    return data;
  },

  async reviewMiniAppVersion(
    appId: string,
    versionId: string,
    decision: 'approve' | 'reject',
    note?: string,
  ): Promise<void> {
    await client.post(
      `/api/v1/apps/${encodeURIComponent(appId)}/versions/${encodeURIComponent(versionId)}/review`,
      { decision, note: note ?? '' },
    );
  },

  async withdrawMiniAppVersion(appId: string, versionId: string): Promise<void> {
    await client.post(
      `/api/v1/apps/${encodeURIComponent(appId)}/versions/${encodeURIComponent(versionId)}/withdraw`,
    );
  },

  async resubmitMiniAppVersion(appId: string, versionId: string): Promise<void> {
    await client.post(
      `/api/v1/apps/${encodeURIComponent(appId)}/versions/${encodeURIComponent(versionId)}/resubmit`,
    );
  },

  async deleteMiniAppGame(appId: string): Promise<void> {
    await client.delete(`/api/v1/apps/${encodeURIComponent(appId)}`);
  },

  async updateMiniAppStatus(
    appId: string,
    payload: { status?: `${MiniAppPublicationState}`; activeVersionId?: string },
  ): Promise<void> {
    await client.post(`/api/v1/apps/${encodeURIComponent(appId)}/status`, payload);
  },

  async recordMiniAppPlay(appId: string): Promise<void> {
    await client.post(`/api/v1/apps/${encodeURIComponent(appId)}/play`).catch(() => undefined);
  },

  async listMiniAppPresence(): Promise<ActiveHubPlayer[]> {
    const { data } = await client.get<{ items: ActiveHubPlayer[] }>('/api/v1/apps/presence');
    return data.items ?? [];
  },

  async getMiniAppLeaderboard(params?: {
    sort?: 'composite' | 'rating' | 'plays';
    type?: 'all' | 'minigame' | 'miniapp';
  }): Promise<{ sort: 'composite' | 'rating' | 'plays'; items: MiniAppLeaderboardItem[] }> {
    const { data } = await client.get<{
      sort: 'composite' | 'rating' | 'plays';
      items: MiniAppLeaderboardItem[];
    }>('/api/v1/apps/leaderboard', {
      params: {
        ...(params?.sort ? { sort: params.sort } : {}),
        ...(params?.type && params.type !== 'all' ? { type: params.type } : {}),
      },
    });
    return { sort: data.sort ?? 'composite', items: data.items ?? [] };
  },

  async getMiniAppStats(appId: string): Promise<MiniAppEngagementStats> {
    const { data } = await client.get<MiniAppEngagementStats>(
      `/api/v1/apps/${encodeURIComponent(appId)}/stats`,
    );
    return data;
  },

  async rateMiniApp(
    appId: string,
    input: { score: number; comment?: string },
  ): Promise<{
    ok: true;
    avgRating: number | null;
    ratingCount: number;
    myRating: { score: number; comment: string; ratedAt: string };
    myRatingChances: number;
    dailyRatingsRemaining: number;
    dailyAppRatingsRemaining: number;
  }> {
    const { data } = await client.post(
      `/api/v1/apps/${encodeURIComponent(appId)}/rate`,
      input,
    );
    return data;
  },

  // ── 托管云函数 FaaS（源码审查 / 加密 Secrets / 调用日志）──

  async getMiniAppFunctionsSource(
    appId: string,
    versionId: string,
  ): Promise<MiniAppVersionFunctionsSource> {
    const { data } = await client.get<MiniAppVersionFunctionsSource>(
      `/api/v1/apps/${encodeURIComponent(appId)}/versions/${encodeURIComponent(versionId)}/functions`,
    );
    return data;
  },

  async listMiniAppSecrets(appId: string): Promise<MiniAppSecretSummary[]> {
    const { data } = await client.get<{ items: MiniAppSecretSummary[] }>(
      `/api/v1/apps/${encodeURIComponent(appId)}/secrets`,
    );
    return data.items ?? [];
  },

  async upsertMiniAppSecret(appId: string, name: string, value: string): Promise<void> {
    await client.put(
      `/api/v1/apps/${encodeURIComponent(appId)}/secrets/${encodeURIComponent(name)}`,
      { value },
    );
  },

  async deleteMiniAppSecret(appId: string, name: string): Promise<void> {
    await client.delete(
      `/api/v1/apps/${encodeURIComponent(appId)}/secrets/${encodeURIComponent(name)}`,
    );
  },

  async listMiniAppFnLogs(appId: string, limit = 50): Promise<MiniAppFnLogEntry[]> {
    const { data } = await client.get<{ items: MiniAppFnLogEntry[] }>(
      `/api/v1/apps/${encodeURIComponent(appId)}/fn-logs`,
      { params: { limit } },
    );
    return data.items ?? [];
  },

  async listStudioCalendarEvents(range?: {
    from?: string;
    to?: string;
  }): Promise<StudioCalendarEventDTO[]> {
    const { data } = await client.get<{ items: StudioCalendarEventDTO[] }>(
      '/api/v1/studio-calendar/events',
      { params: range },
    );
    return data.items ?? [];
  },

  async createStudioCalendarEvent(
    input: StudioCalendarEventPayload,
  ): Promise<StudioCalendarEventDTO> {
    const { data } = await client.post<StudioCalendarEventDTO>(
      '/api/v1/studio-calendar/events',
      input,
    );
    return data;
  },

  async updateStudioCalendarEvent(
    id: string,
    input: Partial<StudioCalendarEventPayload>,
  ): Promise<StudioCalendarEventDTO> {
    const { data } = await client.patch<StudioCalendarEventDTO>(
      `/api/v1/studio-calendar/events/${encodeURIComponent(id)}`,
      input,
    );
    return data;
  },

  async changeStudioOccurrence(id: string, change: { startDate?: string; endDate?: string; startTime?: string; endTime?: string; cancelled?: true }) {
    await client.patch(`/api/v1/studio-calendar/occurrences/${encodeURIComponent(id)}`, change);
  },

  async generateMeetingDocument(id: string) {
    await client.post(`/api/v1/studio-calendar/occurrences/${encodeURIComponent(id)}/document`);
  },

  async deleteStudioCalendarEvent(id: string): Promise<void> {
    await client.delete(`/api/v1/studio-calendar/events/${encodeURIComponent(id)}`);
  },

  async rsvpStudioCalendarEvent(
    id: string,
    status: StudioAttendeeResponse,
  ): Promise<StudioCalendarEventDTO> {
    const { data } = await client.post<StudioCalendarEventDTO>(
      `/api/v1/studio-calendar/events/${encodeURIComponent(id)}/rsvp`,
      { status },
    );
    return data;
  },

  async upsertFreeBusySnapshot(
    payload: FreeBusySnapshotPayload,
  ): Promise<{ ok: true; updatedAt: string }> {
    const { data } = await client.put<{ ok: true; updatedAt: string }>(
      '/api/v1/studio-calendar/freebusy/snapshot',
      payload,
    );
    return data;
  },

  async queryFreeBusy(input: {
    date: string;
    userIds?: string[];
    grades?: number[];
    excludeEventId?: string;
  }): Promise<{ date: string; members: MemberFreeBusyTimelineDTO[] }> {
    const { data } = await client.post<{
      date: string;
      members: MemberFreeBusyTimelineDTO[];
    }>('/api/v1/studio-calendar/freebusy/query', input);
    return data;
  },

  // ── 招新发信与官方邮件发件箱（MailModule）──

  async getMailStatus(): Promise<OrbitMailServiceStatus> {
    const { data } = await client.get<OrbitMailServiceStatus>('/api/v1/mail/status');
    return data;
  },

  async listMailTemplates(): Promise<OrbitMailTemplateDescriptor[]> {
    const { data } = await client.get<{ items: OrbitMailTemplateDescriptor[] }>('/api/v1/mail/templates');
    return data.items ?? [];
  },

  async createMailTemplate(input: SaveMailTemplatePayload): Promise<OrbitMailTemplateDescriptor> {
    const { data } = await client.post<OrbitMailTemplateDescriptor>('/api/v1/mail/templates', input);
    return data;
  },

  async updateMailTemplate(
    code: string,
    input: SaveMailTemplatePayload,
  ): Promise<OrbitMailTemplateDescriptor> {
    const { data } = await client.put<OrbitMailTemplateDescriptor>(
      `/api/v1/mail/templates/${encodeURIComponent(code)}`,
      input,
    );
    return data;
  },

  async deleteOrResetMailTemplate(code: string): Promise<{
    code: string;
    action: 'deleted' | 'reset';
    template?: OrbitMailTemplateDescriptor;
  }> {
    const { data } = await client.delete<{
      code: string;
      action: 'deleted' | 'reset';
      template?: OrbitMailTemplateDescriptor;
    }>(`/api/v1/mail/templates/${encodeURIComponent(code)}`);
    return data;
  },

  async previewMail(input: {
    templateId: OrbitMailTemplateId;
    subjectOverride?: string;
    vars: Record<string, unknown>;
  }): Promise<OrbitMailPreviewResult> {
    const { data } = await client.post<OrbitMailPreviewResult>('/api/v1/mail/preview', input);
    return data;
  },

  async sendMail(input: {
    idempotencyKey: string;
    templateId: OrbitMailTemplateId;
    toEmail: string;
    toName?: string;
    subjectOverride?: string;
    replyTo?: string;
    tagName?: string;
    vars: Record<string, unknown>;
  }): Promise<{ deduplicated: boolean; message: OrbitMailMessageSummary }> {
    const { data } = await client.post<{
      deduplicated: boolean;
      message: OrbitMailMessageSummary;
    }>('/api/v1/mail/send', input);
    return data;
  },

  async sendMailBatch(input: {
    batchKey: string;
    templateId: OrbitMailTemplateId;
    replyTo?: string;
    tagName?: string;
    recipients: Array<{
      toEmail: string;
      toName?: string;
      idempotencyKey?: string;
      subjectOverride?: string;
      vars: Record<string, unknown>;
    }>;
  }): Promise<OrbitMailSendBatchResult> {
    const { data } = await client.post<OrbitMailSendBatchResult>('/api/v1/mail/send-batch', input, {
      timeout: 30_000,
    });
    return data;
  },

  async listMailMessages(params?: {
    status?: OrbitMailStatus;
    batchId?: string;
    templateId?: string;
    toEmail?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: OrbitMailMessageSummary[]; counts: OrbitMailStatusCounts }> {
    const { data } = await client.get<{
      items: OrbitMailMessageSummary[];
      counts: OrbitMailStatusCounts;
    }>('/api/v1/mail/messages', { params });
    return data;
  },

  async getMailMessage(id: string): Promise<OrbitMailMessageDetail> {
    const { data } = await client.get<OrbitMailMessageDetail>(
      `/api/v1/mail/messages/${encodeURIComponent(id)}`,
    );
    return data;
  },

  async retryMailMessage(id: string): Promise<OrbitMailMessageSummary> {
    const { data } = await client.post<OrbitMailMessageSummary>(
      `/api/v1/mail/messages/${encodeURIComponent(id)}/retry`,
    );
    return data;
  },

  async cancelMailMessage(id: string): Promise<OrbitMailMessageSummary> {
    const { data } = await client.post<OrbitMailMessageSummary>(
      `/api/v1/mail/messages/${encodeURIComponent(id)}/cancel`,
    );
    return data;
  },

  async getMailBatch(batchId: string): Promise<{
    batchId: string;
    counts: OrbitMailStatusCounts;
    items: OrbitMailMessageSummary[];
  }> {
    const { data } = await client.get<{
      batchId: string;
      counts: OrbitMailStatusCounts;
      items: OrbitMailMessageSummary[];
    }>(`/api/v1/mail/batches/${encodeURIComponent(batchId)}`);
    return data;
  },

  async retryMailBatch(batchId: string): Promise<{ batchId: string; retriedCount: number }> {
    const { data } = await client.post<{ batchId: string; retriedCount: number }>(
      `/api/v1/mail/batches/${encodeURIComponent(batchId)}/retry`,
    );
    return data;
  },
};

/** 建立带自动指数退避重连的 Orbit 实时 WebSocket 订阅。 */
export function connectOrbitWebSocket(onEvent: (event: OrbitWsEvent) => void, onConnection?: (connected: boolean) => void): () => void {
  let disposed = false;
  let ws: WebSocket | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;

  const scheduleReconnect = () => {
    if (disposed) return;
    const delay = Math.min(30_000, 1500 * Math.pow(1.6, Math.min(attempt, 6)));
    attempt += 1;
    retryTimer = setTimeout(() => void open(), delay);
  };

  const open = async () => {
    if (disposed) return;
    try {
      const token = await getOrbitClient().auth.getApiToken('orbit');
      if (!token || disposed) {
        scheduleReconnect();
        return;
      }
      const wsUrl = `${getOrbitEndpoints().orbitWsUrl}?token=${encodeURIComponent(token)}`;
      const connection = new WebSocket(wsUrl);
      ws = connection;
      connection.onopen = () => {
        if (disposed || ws !== connection) return;
        attempt = 0;
        onConnection?.(true);
      };
      connection.onmessage = (ev) => {
        if (disposed || ws !== connection) return;
        try {
          const parsed = JSON.parse(String(ev.data)) as OrbitWsEvent;
          if (parsed?.type) onEvent(parsed);
        } catch {
          // 忽略非 JSON 心跳帧
        }
      };
      connection.onclose = () => {
        if (disposed || ws !== connection) return;
        onConnection?.(false);
        ws = null;
        scheduleReconnect();
      };
      connection.onerror = () => {
        connection.close();
      };
    } catch {
      scheduleReconnect();
    }
  };

  void open();

  return () => {
    disposed = true;
    onConnection?.(false);
    if (retryTimer) clearTimeout(retryTimer);
    ws?.close();
    ws = null;
  };
}
