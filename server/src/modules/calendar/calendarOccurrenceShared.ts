import { NotificationSignal, CalendarSignal, NotificationKind } from '../../common/business-enums.js';

import { randomUUID } from 'node:crypto';

import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';

import { Interval } from '@nestjs/schedule';

import { InjectRepository } from '@nestjs/typeorm';

import { Between, DataSource, type EntityManager, In, IsNull, LessThanOrEqual, MoreThanOrEqual, Not, Repository } from 'typeorm';

import { hasPermission, OrbitPermission, type AuthUser } from '../auth/auth.types.js';

import { RosterService, type MemberDTO } from '../roster/roster.service.js';

import { DocBridgeError, DocBridgeService } from '../notifications/docbridge.service.js';

import { NotificationEntity } from '../notifications/entities/notification.entity.js';

import { RealtimeHub } from '../realtime/realtime.hub.js';

import { CalendarOccurrenceEntity } from './entities/calendar-occurrence.entity.js';

import { StudioCalendarEventEntity } from './entities/studio-calendar-event.entity.js';

import { MeetingDocStatus } from './calendar.enums.js';

import { addDays, chinaNow, daysBetween, meetingDetails, occursOn, originalDates } from './recurrence.js';



export interface OccurrenceChange {
  startDate?: string;
  endDate?: string;
  startTime?: string;
  endTime?: string;
  cancelled?: boolean;
}

/** 单次编辑模式下的事件实体变更回调（在行锁短事务内应用于最新实体，杜绝 Lost Update）。 */
export type LockedEventMutator = (
  lockedEvent: StudioCalendarEventEntity,
  manager: EntityManager,
) => Promise<void> | void;

/** 外部 HTTP 同步租约时长（45 秒，覆盖建页+改名最坏耗时并防止死锁残留）。 */
export const DOC_SYNC_LEASE_MS = 45_000;

/** 失败后指数退避间隔（分钟）：1m -> 5m -> 15m -> 60m -> 6h。 */
export const DOC_RETRY_BACKOFF_MINUTES = [1, 5, 15, 60, 360] as const;

/** 自动重试最大次数上限，达到后停止自动扫描，需日历管理员重存配置或手动重试恢复。 */
export const MAX_AUTO_DOC_RETRIES = 6;

export const DOC_PERMISSION_LOST_ERROR = '会议文档配置人或建页人已失去权限，请日历管理员重新保存配置';

export interface OccurrenceMaterialSnapshot {
  overrideStartDate: string | null;
  overrideEndDate: string | null;
  overrideStartTime: string | null;
  overrideEndTime: string | null;
  cancelled: boolean;
  docPageId: string | null;
  docTitle: string | null;
  docStatus: MeetingDocStatus;
  docError: string | null;
}

export interface ExternalDocSyncTask {
  occurrenceId: string;
  actor: MemberDTO;
  invited: MemberDTO[];
  title: string;
  folderPath: string[];
  times: ReturnType<typeof effectiveTimes>;
  allDay: boolean;
  location: string;
  description: string;
  sectionPrompts: string[];
  pageId: string | null;
  docTitle: string | null;
  leaseUntil: Date;
}

export interface ExternalSyncOutcome {
  createdPage: {
    pageId: string;
    slugId: string;
    title: string;
    pageUrl: string;
    created: boolean;
  } | null;
  finalTitle: string | null;
  error: unknown;
}

export function snapshotOccurrenceState(row: CalendarOccurrenceEntity): OccurrenceMaterialSnapshot {
  return {
    overrideStartDate: row.overrideStartDate ?? null,
    overrideEndDate: row.overrideEndDate ?? null,
    overrideStartTime: row.overrideStartTime ?? null,
    overrideEndTime: row.overrideEndTime ?? null,
    cancelled: Boolean(row.cancelled),
    docPageId: row.docPageId ?? null,
    docTitle: row.docTitle ?? null,
    docStatus: row.docStatus,
    docError: row.docError ?? null,
  };
}

/** 仅当场次时间、取消态、文档绑定或错误状态相对处理前发生实质变更时才触发实时推送。 */
export function hasMaterialChange(before: OccurrenceMaterialSnapshot, row: CalendarOccurrenceEntity): boolean {
  return (
    before.overrideStartDate !== (row.overrideStartDate ?? null) ||
    before.overrideEndDate !== (row.overrideEndDate ?? null) ||
    before.overrideStartTime !== (row.overrideStartTime ?? null) ||
    before.overrideEndTime !== (row.overrideEndTime ?? null) ||
    before.cancelled !== Boolean(row.cancelled) ||
    before.docPageId !== (row.docPageId ?? null) ||
    before.docTitle !== (row.docTitle ?? null) ||
    before.docStatus !== row.docStatus ||
    before.docError !== (row.docError ?? null)
  );
}

/** 根据失败次数与错误是否可自愈，计算下一次自动退避重试时间。 */
export function computeNextDocRetry(
  currentRetryCount: number,
  retryable: boolean,
  now: Date,
): { docRetryCount: number; docNextRetryAt: Date | null } {
  if (!retryable) {
    return { docRetryCount: MAX_AUTO_DOC_RETRIES, docNextRetryAt: null };
  }
  const nextCount = Math.min(currentRetryCount + 1, MAX_AUTO_DOC_RETRIES);
  if (nextCount >= MAX_AUTO_DOC_RETRIES) {
    return { docRetryCount: nextCount, docNextRetryAt: null };
  }
  const backoffIndex = Math.min(nextCount - 1, DOC_RETRY_BACKOFF_MINUTES.length - 1);
  const minutes = DOC_RETRY_BACKOFF_MINUTES[backoffIndex]!;
  return {
    docRetryCount: nextCount,
    docNextRetryAt: new Date(now.getTime() + minutes * 60_000),
  };
}

/** 判断某条失败记录在当前时刻是否满足自动退避重试条件。 */
export function isEligibleForAutoRetry(
  row: Pick<CalendarOccurrenceEntity, 'docStatus' | 'docRetryCount' | 'docNextRetryAt' | 'docSyncingUntil'>,
  now: Date,
): boolean {
  if (row.docSyncingUntil && row.docSyncingUntil.getTime() > now.getTime()) {
    return false;
  }
  if (row.docStatus !== MeetingDocStatus.FAILED) {
    return true;
  }
  const retryCount = row.docRetryCount ?? 0;
  if (retryCount >= MAX_AUTO_DOC_RETRIES) {
    return false;
  }
  if (!row.docNextRetryAt) {
    // retryCount === 0 且无退避时间表示已重置或历史迁移数据，允许立即重试；否则为已停止自动重试
    return retryCount === 0;
  }
  return row.docNextRetryAt.getTime() <= now.getTime();
}

export function isRetryableSyncError(error: unknown): boolean {
  if (error instanceof DocBridgeError) {
    return error.retryable;
  }
  return true;
}

/** 构造跨仓成员显示名，先做 trim 再逐级兜底，防止空白字符串触发 LecDoc 400 校验拒绝。 */
export function resolveMeetingMemberName(member: Pick<MemberDTO, 'userId' | 'username' | 'displayName'>): string {
  const display = member.displayName?.trim();
  if (display) return display;
  const username = member.username?.trim();
  if (username) return username;
  return member.userId;
}

export function effectiveTimes(event: StudioCalendarEventEntity, row: CalendarOccurrenceEntity) {
  return {
    startDate: row.overrideStartDate ?? row.originalDate,
    endDate: row.overrideEndDate ?? addDays(row.originalDate, daysBetween(event.startDate, event.endDate)),
    startTime: row.overrideStartTime ?? event.startTime,
    endTime: row.overrideEndTime ?? event.endTime,
  };
}

export function occurrenceInfo(event: StudioCalendarEventEntity, row: CalendarOccurrenceEntity) {
  const times = effectiveTimes(event, row);
  const linkedDoc = row.docPageId ? { pageId: row.docPageId, slugId: row.docSlugId!, title: row.docTitle!, pageUrl: row.docUrl! } : null;
  return {
    ...times, occurrenceId: row.id, originalDate: row.originalDate, seriesStartDate: event.startDate,
    seriesEndDate: event.endDate, seriesStartTime: event.startTime, seriesEndTime: event.endTime,
    cancelled: row.cancelled, linkedDoc, docStatus: row.docStatus, docError: row.docError,
    autoDocDueAt: meetingDetails(event, times.startDate, times.startTime).due + ':00+08:00',
  };
}

/** 只覆盖实际时间，跨天会议在只传开始日期时保留原时长。 */
export function applyOccurrenceChange(event: StudioCalendarEventEntity, row: CalendarOccurrenceEntity, change: OccurrenceChange) {
  if (row.cancelled) {
    if (change.cancelled) return;
    throw new BadRequestException('该场次已取消');
  }
  if (change.cancelled) {
    row.cancelled = true;
    return;
  }
  const previous = effectiveTimes(event, row);
  const start = change.startDate ?? previous.startDate;
  const end = change.endDate ?? addDays(start, daysBetween(previous.startDate, previous.endDate));
  const startTime = change.startTime ?? previous.startTime;
  const endTime = change.endTime ?? previous.endTime;
  if (end < start || (!event.allDay && end === start && endTime <= startTime)) {
    throw new BadRequestException('结束时间须晚于开始时间');
  }
  Object.assign(row, { overrideStartDate: start, overrideEndDate: end, overrideStartTime: startTime, overrideEndTime: endTime });
}

export function collectInvitedMembers(event: StudioCalendarEventEntity, members: MemberDTO[]) {
  const inviteAll = !event.attendeeGrades.length && !event.attendeeUserIds.length;
  const invited = members.filter(
    (m) =>
      inviteAll ||
      event.attendeeUserIds.includes(m.userId) ||
      (m.enrollYear !== null && event.attendeeGrades.includes(m.enrollYear)),
  );
  const recipients = new Set<string>([event.creatorId]);
  for (const member of invited) {
    recipients.add(member.userId);
  }
  return { inviteAll, invited, recipients };
}
