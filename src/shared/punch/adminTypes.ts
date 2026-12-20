import { AttendanceState, LedgerDirection, LedgerEntryState, ManagedMemberState, NetworkEligibility, PunchMemberState, PunchRole, TeamEventState, WeeklyReportState } from '../business-enums';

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
  role: `${PunchRole}`;
  status: `${ManagedMemberState}`;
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
  status: `${NetworkEligibility}`;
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
  cardEntertainmentSeconds?: number;
  tradeMinutes?: number;
  entertainmentSeconds?: number;
  comprehensiveDurationSeconds?: number;
}

export interface AdminWeeklyDurationMemberItem {
  userId: string;
  displayName: string;
  realName: string | null;
  username: string;
  studentId: string | null;
  enrollYear: number;
  sessionsCount: number;
  adjustmentsCount: number;
  recordedDurationSeconds: number;
  cardEntertainmentSeconds: number;
  tradeMinutes: number;
  entertainmentSeconds: number;
  manualAdjustmentSeconds: number;
  totalDurationSeconds: number;
  weeklyGoalSeconds: number;
  assessmentComplete: boolean;
  isAssessmentRequired: boolean;
}

export interface AdminWeeklyDurationsSummary {
  memberCount: number;
  recordedDurationSeconds: number;
  cardEntertainmentSeconds: number;
  entertainmentSeconds: number;
  manualAdjustmentSeconds: number;
  totalDurationSeconds: number;
  qualifiedCount: number;
  requiredCount: number;
}

export interface AdminWeeklyDurationsResponse {
  week: string;
  weekKey: string;
  affectsAssessmentByTrade: boolean;
  summary: AdminWeeklyDurationsSummary;
  items: AdminWeeklyDurationMemberItem[];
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
  status: `${AttendanceState}`;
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
  content?: string | null;
  githubPath: string | null;
  rawUrl: string | null;
  commitSha: string | null;
  dailyLogCount: number;
  status: `${WeeklyReportState}`;
  generatedAt: string | null;
  updatedAt: string;
}

export interface AdminWeeklyReportRow extends Pick<
  AdminWeeklyReportRef, 'content' | 'githubPath' | 'rawUrl' | 'commitSha' | 'dailyLogCount' | 'status' | 'generatedAt'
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

export interface AttendanceNetworkAllowlistItem {
  id: string;
  displayName: string;
  username: string;
  status: `${PunchMemberState}`;
  enabled: boolean;
}

export interface AttendanceNetworkAllowlist {
  items: AttendanceNetworkAllowlistItem[];
  readOnly: boolean;
}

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
  status: `${TeamEventState}`;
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

export type LedgerType = `${LedgerDirection}`;
export type LedgerStatus = `${LedgerEntryState}`;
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

