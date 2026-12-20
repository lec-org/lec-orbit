import { CalendarSignal } from '../../common/business-enums.js';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { hasPermission, OrbitPermission, type AuthUser } from '../auth/auth.types.js';
import { RealtimeHub } from '../realtime/realtime.hub.js';
import { RosterService, type MemberDTO } from '../roster/roster.service.js';
import {
  MemberBusySnapshotEntity,
  type BusyPersonalEventSnapshot,
  type BusyScheduleSnapshot,
} from './entities/member-busy-snapshot.entity.js';
import {
  StudioCalendarEventEntity,
  type AttendeeResponseStatus,
} from './entities/studio-calendar-event.entity.js';

import { AttendeeReply, BusyBlockKind, CalendarRecurrenceType } from './calendar.enums.js';
import { addDays, applySettings, calendarSettings, type CalendarSettings } from './recurrence.js';
import { CalendarOccurrenceService, occurrenceInfo } from './calendar-occurrence.service.js';
import type { StudioCalendarService } from './studio-calendar.service.js';

export interface StudioCalendarEventDTO extends CalendarSettings, Partial<Omit<ReturnType<typeof occurrenceInfo>, 'startDate' | 'endDate' | 'startTime' | 'endTime'>> {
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
  attendeeUserIds: string[];
  attendeeGrades: number[];
  attendeeResponses: Record<string, AttendeeResponseStatus>;
  creatorId: string;
  creatorName: string;
  creatorAvatar: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateStudioCalendarEventInput extends Partial<CalendarSettings> {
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

export interface UpdateStudioCalendarEventInput extends Partial<CalendarSettings> {
  title?: string;
  description?: string;
  location?: string;
  allDay?: boolean;
  startDate?: string;
  endDate?: string;
  startTime?: string;
  endTime?: string;
  reminderMinutes?: number | null;
  attendeeUserIds?: string[];
  attendeeGrades?: number[];
}

export interface FreeBusyBlockDTO {
  id: string;
  kind: BusyBlockKind;
  title: string;
  location: string;
  allDay: boolean;
  startTime: string;
  endTime: string;
  color: string;
  status: AttendeeResponseStatus;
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

export interface QueryFreeBusyInput {
  date: string;
  userIds?: string[];
  grades?: number[];
  excludeEventId?: string;
}

export interface UpsertFreeBusySnapshotInput {
  schedule: BusyScheduleSnapshot | null;
  personalEvents: BusyPersonalEventSnapshot[];
}

function dedupeStrings(list?: readonly string[]): string[] {
  if (!list || list.length === 0) return [];
  return Array.from(new Set(list.map((s) => s.trim()).filter(Boolean)));
}

function dedupeGrades(list?: readonly number[]): number[] {
  if (!list || list.length === 0) return [];
  return Array.from(
    new Set(list.filter((n) => Number.isInteger(n) && n >= 2015 && n <= 2099)),
  ).sort((a, b) => a - b);
}

function toDto(row: StudioCalendarEventEntity): StudioCalendarEventDTO {
  return {
    ...calendarSettings(row),
    id: row.id,
    title: row.title,
    description: row.description ?? '',
    location: row.location ?? '',
    allDay: Boolean(row.allDay),
    startDate: row.startDate,
    endDate: row.endDate,
    startTime: row.startTime || '09:00',
    endTime: row.endTime || '10:00',
    reminderMinutes: row.reminderMinutes ?? null,
    attendeeUserIds: Array.isArray(row.attendeeUserIds) ? row.attendeeUserIds : [],
    attendeeGrades: Array.isArray(row.attendeeGrades) ? row.attendeeGrades : [],
    attendeeResponses:
      row.attendeeResponses && typeof row.attendeeResponses === 'object'
        ? row.attendeeResponses
        : {},
    creatorId: row.creatorId,
    creatorName: row.creatorName ?? '',
    creatorAvatar: row.creatorAvatar ?? '',
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

/** 按本地日期串计算 ISO 星期（1=周一 ... 7=周日）和所属教学周，与客户端 schedule.ts 保持一致。 */
function parseDateOnlyUtc(dateStr: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function computeWeekForDate(
  startDateStr: string,
  targetDateStr: string,
  weekStartDay: number,
): number {
  const start = parseDateOnlyUtc(startDateStr);
  const target = parseDateOnlyUtc(targetDateStr);
  if (!start || !target) return -1;
  const startIso = start.getUTCDay() === 0 ? 7 : start.getUTCDay();
  const resolveOffsetToWeekStart = () => {
    if (weekStartDay === 7) {
      if (startIso === 7) {
        return 0;
      }
      return startIso;
    }
    return startIso - 1;
  };
  const offsetToWeekStart = resolveOffsetToWeekStart();
  const alignedStartMs = start.getTime() - offsetToWeekStart * 86_400_000;
  const diffDays = Math.floor((target.getTime() - alignedStartMs) / 86_400_000);
  return Math.floor(diffDays / 7) + 1;
}

function getIsoDayOfWeek(dateStr: string): number {
  const d = parseDateOnlyUtc(dateStr);
  if (!d) return 1;
  const day = d.getUTCDay();
  return day === 0 ? 7 : day;
}

/** 将某成员的课表快照按指定日期展开为当日课程忙闲块（工作室内公开展示完整课名与地点）。 */
export function expandScheduleSnapshotForDate(
  schedule: BusyScheduleSnapshot | null | undefined,
  dateStr: string,
): FreeBusyBlockDTO[] {
  if (!schedule || !Array.isArray(schedule.courses) || schedule.courses.length === 0) {
    return [];
  }
  const week = computeWeekForDate(
    schedule.startDate,
    dateStr,
    schedule.weekStartDay === 7 ? 7 : 1,
  );
  if (week < 1 || week > (schedule.totalWeeks || 24)) {
    return [];
  }
  const isoDay = getIsoDayOfWeek(dateStr);
  const slotBySection = new Map<number, { startTime: string; endTime: string }>();
  for (const s of schedule.slots ?? []) {
    slotBySection.set(s.section, { startTime: s.startTime, endTime: s.endTime });
  }

  const blocks: FreeBusyBlockDTO[] = [];
  for (const course of schedule.courses) {
    for (const meeting of course.meetings ?? []) {
      if (meeting.dayOfWeek !== isoDay) continue;
      if (!Array.isArray(meeting.weeks) || !meeting.weeks.includes(week)) continue;
      const startSlot = slotBySection.get(meeting.startSection);
      const endSlot = slotBySection.get(meeting.endSection);
      const startTime = startSlot?.startTime ?? '08:00';
      const endTime = endSlot?.endTime ?? '09:40';
      blocks.push({
        id: `crs:${course.id}:${meeting.id}`,
        kind: BusyBlockKind.Course,
        title: course.name,
        location: meeting.location || '',
        allDay: false,
        startTime,
        endTime,
        color: course.color || '#6366F1',
        status: AttendeeReply.Accepted,
        meta: meeting.teacher
          ? `第${meeting.startSection}-${meeting.endSection}节 · ${meeting.teacher}`
          : `第${meeting.startSection}-${meeting.endSection}节`,
      });
    }
  }
  return blocks;
}

/** 单次忙闲查询允许返回的成员上限，防止无节制全员明文拉取。 */
const MAX_FREEBUSY_MEMBERS = 60;

/**
 * 将跨天或单日日程精确切分到指定日期的忙碌时段：
 * - 全天事件直接返回 allDay: true；
 * - 跨天非全天事件按首日 [startTime, 23:59]、中间整日 allDay: true、末日 [00:00, endTime] 拆分，
 *   避免如 20:00~次日 09:00 的活动把两天都误判为全天冲突。
 */
export function sliceEventForDate(
  ev: {
    allDay: boolean;
    startDate: string;
    endDate: string;
    startTime?: string;
    endTime?: string;
  },
  dateStr: string,
): { allDay: boolean; startTime: string; endTime: string } {
  if (ev.allDay) {
    return { allDay: true, startTime: '00:00', endTime: '23:59' };
  }
  const startTime = ev.startTime || '09:00';
  const endTime = ev.endTime || '10:00';
  if (ev.startDate >= ev.endDate) {
    return { allDay: false, startTime, endTime };
  }
  if (dateStr === ev.startDate) {
    return { allDay: false, startTime, endTime: '23:59' };
  }
  if (dateStr === ev.endDate) {
    return { allDay: false, startTime: '00:00', endTime };
  }
  return { allDay: true, startTime: '00:00', endTime: '23:59' };
}

/** 判断某条工作室共享日程是否为面向特定成员/年级的定向日程。 */
function isTargetedStudioEvent(event: {
  attendeeUserIds?: readonly string[];
  attendeeGrades?: readonly number[];
}): boolean {
  const userIds = Array.isArray(event.attendeeUserIds) ? event.attendeeUserIds : [];
  const grades = Array.isArray(event.attendeeGrades) ? event.attendeeGrades : [];
  return userIds.length > 0 || grades.length > 0;
}

/** 判断某条工作室共享日程是否关联到指定成员。 */
export function isMemberInStudioEvent(
  event: Pick<StudioCalendarEventEntity, 'attendeeUserIds' | 'attendeeGrades' | 'creatorId'>,
  member: Pick<MemberDTO, 'userId' | 'enrollYear'>,
): boolean {
  const userIds = Array.isArray(event.attendeeUserIds) ? event.attendeeUserIds : [];
  const grades = Array.isArray(event.attendeeGrades) ? event.attendeeGrades : [];
  // 未指定任何参与人与年级时默认面向全体工作室成员
  if (userIds.length === 0 && grades.length === 0) {
    return true;
  }
  if (event.creatorId === member.userId) return true;
  if (userIds.includes(member.userId)) return true;
  if (member.enrollYear !== null && grades.includes(member.enrollYear)) return true;
  return false;
}


export async function studioCalendarService_update(this: StudioCalendarService, user: AuthUser, id: string, input: UpdateStudioCalendarEventInput): Promise<StudioCalendarEventDTO> {
    const existing = await this.repo.findOne({ where: { id, deletedAt: IsNull() } });
    if (!existing) {
      throw new NotFoundException('工作室日程不存在或已被删除');
    }
    if (user.isTestAccount && existing.creatorId !== user.userId) {
      throw new ForbiddenException('受控测试账号仅可修改自己创建的测试日程，不可改动正式团队日程');
    }
    if (existing.creatorId !== user.userId && !hasPermission(user, OrbitPermission.CalendarManage)) {
      throw new ForbiddenException('仅日程发起人或日历管理员可以修改该团队日程');
    }

    const previousScope = (event: StudioCalendarEventEntity) => ({
      creatorId: event.creatorId,
      attendeeUserIds: [...(event.attendeeUserIds ?? [])],
      attendeeGrades: [...(event.attendeeGrades ?? [])],
    });
    let prevScope = previousScope(existing);

    const singleMeeting = Boolean(existing.autoDocEnabled || existing.autoDocActorId) &&
      existing.recurrenceType === CalendarRecurrenceType.NONE &&
      (input.recurrenceType ?? CalendarRecurrenceType.NONE) === CalendarRecurrenceType.NONE;
    const adjustSingle = singleMeeting && [input.startDate, input.endDate, input.startTime, input.endTime].some(v => v !== undefined);
    const attendeesChanged =
      input.attendeeUserIds !== undefined || input.attendeeGrades !== undefined;
    const hasAutoDocPatch =
      input.autoDocEnabled !== undefined ||
      input.autoDocCreateWeekday !== undefined ||
      input.autoDocCreateTime !== undefined ||
      input.autoDocRootFolder !== undefined ||
      input.autoDocTitlePrefix !== undefined ||
      input.autoDocSectionPrompts !== undefined;

    /** 将本次增量变更应用到目标实体上，保留并发 rsvp() 写入的未改动 attendeeResponses。 */
    const applyPatchToEntity = (
      target: StudioCalendarEventEntity,
      membersForPrune?: MemberDTO[],
    ) => {
      if (input.title !== undefined) target.title = input.title.trim();
      if (input.description !== undefined) target.description = input.description.trim();
      if (input.location !== undefined) target.location = input.location.trim();
      if (input.allDay !== undefined) target.allDay = input.allDay;
      if (!adjustSingle) {
        if (input.startDate !== undefined) target.startDate = input.startDate;
        if (input.endDate !== undefined) target.endDate = input.endDate;
        if (input.startTime !== undefined) target.startTime = input.startTime;
        if (input.endTime !== undefined) target.endTime = input.endTime;
      }
      if (input.reminderMinutes !== undefined) {
        target.reminderMinutes = input.reminderMinutes;
      }
      if (input.attendeeUserIds !== undefined) {
        target.attendeeUserIds = dedupeStrings(input.attendeeUserIds);
      }
      if (input.attendeeGrades !== undefined) {
        target.attendeeGrades = dedupeGrades(input.attendeeGrades);
      }
      // 变更受邀人/年级后，基于最新 attendeeResponses 清理已移出受邀名单成员的残留回复
      if (attendeesChanged && isTargetedStudioEvent(target) && target.attendeeResponses) {
        const memberById = new Map((membersForPrune ?? []).map((m) => [m.userId, m]));
        const pruned: Record<string, AttendeeResponseStatus> = {};
        for (const [uid, status] of Object.entries(target.attendeeResponses)) {
          const m = memberById.get(uid) ?? { userId: uid, enrollYear: null };
          if (isMemberInStudioEvent(target, m)) {
            pruned[uid] = status;
          }
        }
        target.attendeeResponses = pruned;
      }
      applySettings(user, target, input);
      target.updatedAt = new Date();
    };

    let dto: StudioCalendarEventDTO;
    let finalScope: Pick<StudioCalendarEventEntity, 'attendeeUserIds' | 'attendeeGrades' | 'creatorId'> = existing;
    if (adjustSingle) {
      const { event: savedEvent, occurrence } = await this.occurrences.updateSingleEvent(
        existing.id,
        existing.startDate,
        user,
        {
          startDate: input.startDate,
          endDate: input.endDate,
          startTime: input.startTime,
          endTime: input.endTime,
        },
        async (lockedEvent, manager) => {
          prevScope = previousScope(lockedEvent);
          const members = attendeesChanged ? await this.rosterService.listActive(manager) : undefined;
          applyPatchToEntity(lockedEvent, members);
        },
        { resetDocRetry: hasAutoDocPatch },
      );
      finalScope = savedEvent;
      dto = { ...toDto(savedEvent), ...occurrence };
    } else {
      const { saved, convertedToRecurring, prefixChanged } = await this.repo.manager.transaction(async (manager) => {
        const repo = manager.getRepository(StudioCalendarEventEntity);
        const locked = await repo.findOne({ where: { id, deletedAt: IsNull() }, lock: { mode: 'pessimistic_write' } });
        if (!locked) throw new NotFoundException('工作室日程不存在或已被删除');
        const nextAllDay = input.allDay ?? locked.allDay;
        const nextStartDate = input.startDate ?? locked.startDate;
        const nextEndDate = input.endDate ?? locked.endDate;
        if (nextEndDate < nextStartDate) {
          throw new BadRequestException('结束日期不能早于开始日期');
        }
        const nextStartTime = input.startTime ?? locked.startTime;
        const nextEndTime = input.endTime ?? locked.endTime;

        if (!nextAllDay && nextEndDate === nextStartDate && nextEndTime <= nextStartTime) {
          throw new BadRequestException('同一天的结束时间必须晚于开始时间');
        }

        prevScope = previousScope(locked);
        const prevRecurrenceType = locked.recurrenceType;
        const prevTitlePrefix = locked.autoDocTitlePrefix;
        const members = attendeesChanged ? await this.rosterService.listActive(manager) : undefined;
        applyPatchToEntity(locked, members);
        return {
          saved: await repo.save(locked),
          convertedToRecurring: prevRecurrenceType === CalendarRecurrenceType.NONE && locked.recurrenceType !== CalendarRecurrenceType.NONE,
          prefixChanged: input.autoDocTitlePrefix !== undefined && locked.autoDocTitlePrefix !== prevTitlePrefix,
        };
      });
      if (hasAutoDocPatch || convertedToRecurring || prefixChanged) {
        await this.occurrences.reconcileSeriesUpdate(saved, { resetRetry: hasAutoDocPatch, convertedToRecurring, prefixChanged });
      }
      finalScope = saved;
      dto = toDto(saved);
    }
    if (user.isTestAccount) {
      await this.hub.pushToUser(user.userId, { type: CalendarSignal.StudioCalendarUpdated, payload: dto });
    } else {
      await this.emitCalendarRealtime(CalendarSignal.StudioCalendarUpdated, dto, [prevScope, finalScope]);
    }
    return dto;
  }
