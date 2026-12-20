// AUTO-GENERATED from 24707b1:server/src/common/business-enums.ts by scripts/materialize-legacy.mjs
// 固定旧实现依赖（legacy oracle）；拆分验收通过后请删除本文件。
/** 业务状态及协议键保留历史字符串值。 */
export enum ApprovalState {
  Pending = 'pending',
  Approved = 'approved',
  Denied = 'denied',
  Expired = 'expired',
}

export enum AttendanceState {
  Active = 'active',
  Completed = 'completed',
  Invalidated = 'invalidated',
}

export enum CalendarSignal {
  StudioCalendarCreated = 'studio_calendar.created',
  StudioCalendarUpdated = 'studio_calendar.updated',
  StudioCalendarDeleted = 'studio_calendar.deleted',
  StudioCalendarOccurrenceChanged = 'studio_calendar.occurrence_changed',
}

export enum EconomyCredentialState {
  Active = 'active',
  Revoked = 'revoked',
}

export enum HoldState {
  Active = 'active',
  Captured = 'captured',
  Released = 'released',
}

export enum LedgerEntryState {
  Active = 'active',
  Voided = 'voided',
}

export enum MailDeliveryState {
  Pending = 'pending',
  Sending = 'sending',
  Sent = 'sent',
  Failed = 'failed',
  Dead = 'dead',
  Cancelled = 'cancelled',
}

export enum NetworkEligibility {
  Allowed = 'allowed',
  Blocked = 'blocked',
}

export enum NotificationKind {
  DocEditRequest = 'doc.edit_request',
  DocEditRequestResult = 'doc.edit_request_result',
  AppUpdated = 'app.updated',
  HubRoomInvite = 'hub.room_invite',
  HubRoomInviteResult = 'hub.room_invite_result',
  HubVersionPending = 'hub.version.pending',
  HubVersionReviewed = 'hub.version.reviewed',
  AnnouncementRemind = 'announcement.remind',
  StudioCalendarDocumentReady = 'studio_calendar.document_ready',
}

export enum OrderParticipantRole {
  Creator = 'creator',
  Opponent = 'opponent',
  Recipient = 'recipient',
}

export enum OrderState {
  PendingAccept = 'pending_accept',
  Locked = 'locked',
  Disputed = 'disputed',
  Settled = 'settled',
  Refunded = 'refunded',
  Cancelled = 'cancelled',
  Expired = 'expired',
}

export enum PunchMemberState {
  Active = 'active',
  Disabled = 'disabled',
  Test = 'test',
}

export enum PunchRole {
  Member = 'member',
  Admin = 'admin',
}

export enum StudioRole {
  Admin = 'admin',
  /** LecSSO 旧工作室保留的队长角色名。 */
  LegacyCaptain = 'lec-captain',
  Captain = 'captain',
  Member = 'member',
}

export enum TeamEventState {
  Planned = 'planned',
  Done = 'done',
  Cancelled = 'cancelled',
}

export enum WeeklyReportState {
  Generated = 'generated',
  Missing = 'missing',
  Pending = 'pending',
}

export enum WorkspaceDisplayMode {
  Sidepanel = 'sidepanel',
  Workspace = 'workspace',
  Standalone = 'standalone',
  Overlay = 'overlay',
}

export enum AssessmentMemberState {
  Active = 'active',
  Disabled = 'disabled',
  Unknown = 'unknown',
}

export enum AssessmentResultState {
  Complete = 'complete',
  Failed = 'failed',
  Exempt = 'exempt',
  Pending = 'pending',
}

export enum CardActionKind {
  Time = 'time',
  Cards = 'cards',
  Status = 'status',
  Judgement = 'judgement',
}

export enum CardAlignment {
  Angel = 'angel',
  Devil = 'devil',
}

export enum LedgerDirection {
  Income = 'income',
  Expense = 'expense',
}

export enum MailVariableKind {
  Text = 'text',
  Textarea = 'textarea',
  Url = 'url',
  Boolean = 'boolean',
  Select = 'select',
}

export enum ManagedMemberState {
  Active = 'active',
  Disabled = 'disabled',
}

export enum PunchNotificationKind {
  AttendanceRecordMarked = 'attendance.record_marked',
  ReportSubmitted = 'report.submitted',
  AdminNotice = 'admin.notice',
}

export enum PunchTeamState {
  Active = 'active',
  Inactive = 'inactive',
}

export enum ReceiptFilter {
  Unacked = 'unacked',
  All = 'all',
}

/** 通知中心的实时新增和更新信号。 */
export enum NotificationSignal {
  Created = 'notification.created',
  Updated = 'notification.updated',
}
