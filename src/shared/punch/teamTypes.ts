import { PunchReceiptState, WeeklyReportState } from '../business-enums';
import type { MemberTitleBadge } from './titleTypes';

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
  recordedDurationSeconds?: number;
  manualAdjustmentSeconds?: number;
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
  status?: `${PunchReceiptState}`;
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
  id?: string;
  week: string;
  weekKey?: string;
  content: string;
  status?: `${WeeklyReportState}`;
  githubPath?: string | null;
  rawUrl?: string | null;
  updatedAt?: string;
  submittedAt?: string;
  generatedAt?: string | null;
}
