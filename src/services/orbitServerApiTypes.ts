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
