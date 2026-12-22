// AUTO-GENERATED from b221f42:src/shared/business-enums.ts by scripts/materialize-legacy.mjs
// 固定旧实现依赖（legacy oracle）；拆分验收通过后请删除本文件。
/** 业务状态及协议键保留历史字符串值。 */
export enum AppLaunchState {
  Preparing = 'preparing',
  Downloading = 'downloading',
  Verifying = 'verifying',
  Extracting = 'extracting',
  Starting = 'starting',
  Ready = 'ready',
  Cancelled = 'cancelled',
  Error = 'error',
}

export enum AppReviewState {
  Pending = 'pending',
  Approved = 'approved',
  Rejected = 'rejected',
  RolledBack = 'rolled_back',
  Withdrawn = 'withdrawn',
  Superseded = 'superseded',
}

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

export enum CalendarEventSource {
  Local = 'local',
  Studio = 'studio',
}

export enum CalendarSignal {
  StudioCalendarCreated = 'studio_calendar.created',
  StudioCalendarUpdated = 'studio_calendar.updated',
  StudioCalendarDeleted = 'studio_calendar.deleted',
  StudioCalendarOccurrenceChanged = 'studio_calendar.occurrence_changed',
}

export enum CalendarViewKey {
  Schedule = 'schedule',
  Day = 'day',
  Week = 'week',
  Month = 'month',
}

export enum CaptainPanelKey {
  Attendance = 'attendance',
  WeeklyReports = 'weekly-reports',
  Members = 'members',
  Events = 'events',
  Wifi = 'wifi',
  Duty = 'duty',
  Mail = 'mail',
  Reports = 'reports',
  Ledger = 'ledger',
  Economy = 'economy',
}

export enum ChallengeState {
  Pending = 'pending',
  Approved = 'approved',
  Denied = 'denied',
  Consumed = 'consumed',
  Expired = 'expired',
}

export enum DocHostMode {
  Dev = 'dev',
  Bundled = 'bundled',
  Remote = 'remote',
}

export enum GrowthPanelKey {
  Calendar = 'calendar',
  Titles = 'titles',
  Assessment = 'assessment',
  Report = 'report',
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

export enum OrbitNavKey {
  PunchToday = 'punch-today',
  Schedule = 'schedule',
  PunchGrowth = 'punch-growth',
  PunchCards = 'punch-cards',
  PunchStudio = 'punch-studio',
  Doc = 'doc',
  Blogs = 'blogs',
  Hub = 'hub',
  Inbox = 'inbox',
  CaptainAdmin = 'captain-admin',
  Products = 'products',
  Settings = 'settings',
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

export enum BlogVisibility {
  ACTIVE = 'ACTIVE',
  HIDDEN = 'HIDDEN',
}

export enum CalendarItemKind {
  Event = 'event',
  Task = 'task',
}

export enum CalendarSubscriptionSource {
  CnHoliday = 'cn-holiday',
  IcsUrl = 'ics-url',
}

export enum CardActionKind {
  Time = 'time',
  Cards = 'cards',
  Status = 'status',
  Judgement = 'judgement',
}

export enum DesktopUpdateStage {
  Idle = 'idle',
  Checking = 'checking',
  Available = 'available',
  UpToDate = 'up-to-date',
  Downloading = 'downloading',
  Downloaded = 'downloaded',
  Error = 'error',
}

export enum InviteCodeState {
  Active = 'active',
  Expired = 'expired',
  Exhausted = 'exhausted',
  Revoked = 'revoked',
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

export enum MiniAppInstallStage {
  Downloading = 'downloading',
  Verifying = 'verifying',
  Extracting = 'extracting',
  Done = 'done',
  Cancelled = 'cancelled',
  Error = 'error',
}

export enum MiniAppKind {
  Miniapp = 'miniapp',
  Minigame = 'minigame',
}

export enum MiniAppPublicationState {
  Draft = 'draft',
  Published = 'published',
  Suspended = 'suspended',
}

export enum PunchReceiptState {
  Unread = 'unread',
  Read = 'read',
  Acknowledged = 'acknowledged',
}

export enum TimetableSource {
  SwpuWisedu = 'swpu_wisedu',
  Manual = 'manual',
  ShareJson = 'share_json',
  Ics = 'ics',
}

/** 通知中心的实时新增和更新信号。 */
export enum NotificationSignal {
  Created = 'notification.created',
  Updated = 'notification.updated',
}
