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

@Injectable()
export class StudioCalendarService {
  constructor(
    @InjectRepository(StudioCalendarEventEntity)
    private readonly repo: Repository<StudioCalendarEventEntity>,
    @InjectRepository(MemberBusySnapshotEntity)
    private readonly busyRepo: Repository<MemberBusySnapshotEntity>,
    private readonly rosterService: RosterService,
    private readonly hub: RealtimeHub,
    private readonly occurrences: CalendarOccurrenceService,
  ) {}

  /** 按日程受邀范围分发实时事件：全员日程广播，定向日程仅推送给相关成员避免全员打扰。 */
  private async emitCalendarRealtime(
    type: CalendarSignal,
    payload: unknown,
    scopes: ReadonlyArray<
      Pick<StudioCalendarEventEntity, 'attendeeUserIds' | 'attendeeGrades' | 'creatorId'>
    >,
  ): Promise<void> {
    if (scopes.some((s) => !isTargetedStudioEvent(s))) {
      await this.hub.broadcast({ type, payload });
      return;
    }
    const members = await this.rosterService.listActive();
    const targetIds = new Set<string>();
    for (const scope of scopes) {
      if (scope.creatorId) targetIds.add(scope.creatorId);
      for (const uid of scope.attendeeUserIds ?? []) {
        targetIds.add(uid);
      }
      for (const member of members) {
        if (isMemberInStudioEvent(scope, member)) {
          targetIds.add(member.userId);
        }
      }
    }
    await Promise.all(
      Array.from(targetIds).map((uid) => this.hub.pushToUser(uid, { type, payload })),
    );
  }

  async list(
    range?: { from?: string; to?: string },
    viewer?: Pick<AuthUser, 'isTestAccount'>,
    limitSingleEvents = true,
  ): Promise<StudioCalendarEventDTO[]> {
    const hasRange = Boolean(range?.from || range?.to);
    const qb = this.repo.createQueryBuilder('e').where('e.deleted_at IS NULL');

    // 单向隔离：正式成员绝不看到测试账号创建的团队日程；测试账号可见正式日程 + 自己的测试日程
    if (!viewer?.isTestAccount) {
      qb.andWhere(
        `NOT EXISTS (
           SELECT 1 FROM orbit_members am
           WHERE am.user_id = e.creator_id AND am.is_test_account = TRUE
         )`,
      );
    }

    if (range?.from) {
      qb.andWhere('(e.end_date >= :from OR e.recurrence_type <> :none OR e.auto_doc_actor_id IS NOT NULL)', { from: range.from, none: CalendarRecurrenceType.NONE });
    }
    if (range?.to) {
      qb.andWhere('(e.start_date <= :to OR e.recurrence_type <> :none OR e.auto_doc_actor_id IS NOT NULL)', { to: range.to, none: CalendarRecurrenceType.NONE });
    }

    if (hasRange) {
      qb.orderBy('e.start_date', 'ASC')
        .addOrderBy('e.all_day', 'DESC')
        .addOrderBy('e.start_time', 'ASC');
      const rows = await qb.getMany();
      const from = range?.from ?? addDays(range!.to!, -365);
      const to = range?.to ?? addDays(from, 365);
      const expandableRows = rows.filter(
        (row) => row.recurrenceType !== CalendarRecurrenceType.NONE || row.autoDocEnabled || Boolean(row.autoDocActorId),
      );
      const expandedByEvent =
        expandableRows.length > 0
          ? await this.occurrences.expandMany(expandableRows, from, to)
          : new Map<string, Array<ReturnType<typeof occurrenceInfo>>>();
      const result: StudioCalendarEventDTO[] = [];
      let singles = 0;
      for (const row of rows) {
        const dto = toDto(row);
        if (dto.recurrenceType === CalendarRecurrenceType.NONE && !dto.autoDocEnabled && !row.autoDocActorId) {
          if (!limitSingleEvents || singles < 1000) result.push(dto);
          singles++;
        } else {
          for (const instance of expandedByEvent.get(row.id) ?? []) {
            result.push({ ...dto, ...instance });
          }
        }
      }
      return result.sort((a, b) => a.startDate.localeCompare(b.startDate) || Number(b.allDay) - Number(a.allDay) ||
        a.startTime.localeCompare(b.startTime));
    }

    // 未传时间窗时按最新日程优先截取，反序后保持同一天内全天事件排在非全天之前（与有范围分支一致）
    qb.orderBy('e.start_date', 'DESC')
      .addOrderBy('e.all_day', 'ASC')
      .addOrderBy('e.start_time', 'DESC')
      .limit(1000);
    const rows = await qb.getMany();
    rows.reverse();
    const singleDocRows = rows.filter(
      (row) => row.recurrenceType === CalendarRecurrenceType.NONE && Boolean(row.autoDocActorId),
    );
    const singleMap =
      singleDocRows.length > 0
        ? await this.occurrences.findSingles(singleDocRows)
        : new Map();
    const result: StudioCalendarEventDTO[] = [];
    for (const row of rows) {
      const dto = toDto(row);
      if (dto.recurrenceType === CalendarRecurrenceType.NONE && row.autoDocActorId) {
        const instance = singleMap.get(row.id);
        if (instance?.cancelled) continue;
        if (instance) Object.assign(dto, occurrenceInfo(row, instance));
      }
      result.push(dto);
    }
    return result;
  }

  async create(
    user: AuthUser,
    input: CreateStudioCalendarEventInput,
  ): Promise<StudioCalendarEventDTO> {
    const allDay = Boolean(input.allDay);
    const startDate = input.startDate;
    const endDate = input.endDate ?? startDate;
    if (endDate < startDate) {
      throw new BadRequestException('结束日期不能早于开始日期');
    }
    const startTime = input.startTime ?? '09:00';
    const endTime = input.endTime ?? '10:00';

    if (!allDay && endDate === startDate && endTime <= startTime) {
      throw new BadRequestException('同一天的结束时间必须晚于开始时间');
    }

    const attendeeUserIds = dedupeStrings(input.attendeeUserIds);
    const attendeeGrades = dedupeGrades(input.attendeeGrades);
    const attendeeResponses: Record<string, AttendeeResponseStatus> = {
      [user.userId]: AttendeeReply.Accepted,
    };

    const now = new Date();
    const entity = this.repo.create({
      id: randomUUID(),
      title: input.title.trim(),
      description: (input.description ?? '').trim(),
      location: (input.location ?? '').trim(),
      allDay,
      startDate,
      endDate,
      startTime,
      endTime,
      reminderMinutes: input.reminderMinutes === undefined ? 15 : input.reminderMinutes,
      attendeeUserIds,
      attendeeGrades,
      attendeeResponses,
      creatorId: user.userId,
      creatorName: user.displayName || user.username,
      creatorAvatar: user.avatar || '',
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });

    applySettings(user, entity, input);
    await this.repo.save(entity);
    const dto = toDto(entity);
    if (user.isTestAccount) {
      // 测试账号新建日程仅实时推给自己，不广播也不推送给正式成员
      await this.hub.pushToUser(user.userId, { type: CalendarSignal.StudioCalendarCreated, payload: dto });
    } else {
      await this.emitCalendarRealtime(CalendarSignal.StudioCalendarCreated, dto, [entity]);
    }
    return dto;
  }

  async update(
    user: AuthUser,
    id: string,
    input: UpdateStudioCalendarEventInput,
  ): Promise<StudioCalendarEventDTO> {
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

  /** 成员对某条工作室日程表态（接受 / 待定 / 拒绝），使用 jsonb_set 原子写入并校验受邀权限。 */
  async rsvp(
    user: AuthUser,
    id: string,
    status: AttendeeResponseStatus,
  ): Promise<StudioCalendarEventDTO> {
    const existing = await this.repo.findOne({ where: { id, deletedAt: IsNull() } });
    if (!existing) {
      throw new NotFoundException('工作室日程不存在或已被删除');
    }

    // 测试账号对正式成员日程的 RSVP 不落库、不广播，避免污染正式日程参与人回复
    if (user.isTestAccount && existing.creatorId !== user.userId) {
      const dto = toDto(existing);
      dto.attendeeResponses = { ...dto.attendeeResponses, [user.userId]: status };
      return dto;
    }

    if (isTargetedStudioEvent(existing)) {
      const members = await this.rosterService.listActive();
      const currentMember = members.find((m) => m.userId === user.userId) ?? {
        userId: user.userId,
        enrollYear: null,
      };
      if (!isMemberInStudioEvent(existing, currentMember)) {
        throw new ForbiddenException('您不在该定向日程的受邀范围内，无法提交回复');
      }
    }

    const now = new Date();
    // 使用 PostgreSQL jsonb_set 单键原子更新，避免多人并发 RSVP 互相覆盖（Lost Update）
    await this.repo
      .createQueryBuilder()
      .update(StudioCalendarEventEntity)
      .set({
        attendeeResponses: () =>
          `jsonb_set(COALESCE(attendee_responses, '{}'::jsonb), ARRAY[:rsvpUserId]::text[], to_jsonb(:rsvpStatus::text), true)`,
        updatedAt: now,
      })
      .where('id = :id AND deleted_at IS NULL', {
        id,
        rsvpUserId: user.userId,
        rsvpStatus: status,
      })
      .execute();

    const fresh = await this.repo.findOne({ where: { id, deletedAt: IsNull() } });
    if (!fresh) {
      throw new NotFoundException('工作室日程不存在或已被删除');
    }
    const dto = toDto(fresh);
    if (user.isTestAccount) {
      await this.hub.pushToUser(user.userId, { type: CalendarSignal.StudioCalendarUpdated, payload: dto });
    } else {
      await this.emitCalendarRealtime(CalendarSignal.StudioCalendarUpdated, dto, [fresh]);
    }
    return dto;
  }

  async softDelete(user: AuthUser, id: string): Promise<{ ok: true; id: string }> {
    const existing = await this.repo.findOne({ where: { id, deletedAt: IsNull() } });
    if (!existing) {
      throw new NotFoundException('工作室日程不存在或已被删除');
    }
    if (user.isTestAccount && existing.creatorId !== user.userId) {
      throw new ForbiddenException('受控测试账号仅可删除自己创建的测试日程，不可删除正式团队日程');
    }
    if (existing.creatorId !== user.userId && !hasPermission(user, OrbitPermission.CalendarManage)) {
      throw new ForbiddenException('仅日程发起人或日历管理员可以删除该团队日程');
    }

    existing.deletedAt = new Date();
    existing.updatedAt = new Date();
    await this.repo.save(existing);
    if (user.isTestAccount) {
      await this.hub.pushToUser(user.userId, { type: CalendarSignal.StudioCalendarDeleted, payload: { id } });
    } else {
      await this.emitCalendarRealtime(CalendarSignal.StudioCalendarDeleted, { id }, [existing]);
    }
    return { ok: true, id };
  }

  /** 上报当前成员的课表规则与个人日程公开快照（ON CONFLICT 原子 upsert 防并发主键冲突）。 */
  async upsertFreeBusySnapshot(
    user: AuthUser,
    input: UpsertFreeBusySnapshotInput,
  ): Promise<{ ok: true; updatedAt: string }> {
    const now = new Date();
    await this.busyRepo.upsert(
      {
        userId: user.userId,
        scheduleJson: input.schedule ?? null,
        personalEventsJson: Array.isArray(input.personalEvents) ? input.personalEvents : [],
        updatedAt: now,
      },
      ['userId'],
    );
    return { ok: true, updatedAt: now.toISOString() };
  }

  /** 聚合查询指定日期下所选成员（至少指定成员或年级，并限制单次最多返回 60 人）的忙闲时间轴。 */
  async queryFreeBusy(input: QueryFreeBusyInput): Promise<{
    date: string;
    members: MemberFreeBusyTimelineDTO[];
  }> {
    const targetUserIds = new Set(dedupeStrings(input.userIds));
    const targetGrades = new Set(dedupeGrades(input.grades));
    if (targetUserIds.size === 0 && targetGrades.size === 0) {
      throw new BadRequestException('请至少选择一名成员或一个年级进行忙闲查询');
    }

    const allMembers = await this.rosterService.listActive();
    const matchedMembers = allMembers.filter(
      (m) =>
        targetUserIds.has(m.userId) ||
        (m.enrollYear !== null && targetGrades.has(m.enrollYear)),
    );

    if (matchedMembers.length === 0) {
      return { date: input.date, members: [] };
    }

    // 按请求顺序优先排列明确指定的 userIds，其余按花名册顺序排列并执行上限裁剪
    const orderMap = new Map<string, number>();
    (input.userIds ?? []).forEach((id, idx) => {
      if (!orderMap.has(id)) orderMap.set(id, idx);
    });
    const orderedMembers = [...matchedMembers]
      .sort((a, b) => {
        const oa = orderMap.get(a.userId) ?? Number.MAX_SAFE_INTEGER;
        const ob = orderMap.get(b.userId) ?? Number.MAX_SAFE_INTEGER;
        return oa - ob;
      })
      .slice(0, MAX_FREEBUSY_MEMBERS);

    const memberIds = orderedMembers.map((m) => m.userId);
    const [snapshots, studioEvents] = await Promise.all([
      this.busyRepo.find({ where: { userId: In(memberIds) } }),
      this.list({ from: input.date, to: input.date }, undefined, false),
    ]);

    const snapshotMap = new Map<string, MemberBusySnapshotEntity>();
    for (const snap of snapshots) {
      snapshotMap.set(snap.userId, snap);
    }

    const filteredStudioEvents = input.excludeEventId
      ? studioEvents.filter((e) => e.id !== input.excludeEventId && e.occurrenceId !== input.excludeEventId)
      : studioEvents;

    const members: MemberFreeBusyTimelineDTO[] = orderedMembers.map((member) => {
      const snap = snapshotMap.get(member.userId);
      const blocks: FreeBusyBlockDTO[] = [];

      // 1. 成员课表当日课程
      blocks.push(...expandScheduleSnapshotForDate(snap?.scheduleJson, input.date));

      // 2. 成员个人日程（按当日精确切分跨天非全天时段）
      for (const ev of snap?.personalEventsJson ?? []) {
        if (ev.startDate <= input.date && ev.endDate >= input.date) {
          const sliced = sliceEventForDate(ev, input.date);
          blocks.push({
            id: `per:${ev.id}`,
            kind: BusyBlockKind.Personal,
            title: ev.title,
            location: ev.location || '',
            allDay: sliced.allDay,
            startTime: sliced.startTime,
            endTime: sliced.endTime,
            color: ev.color || '#2563EB',
            status: AttendeeReply.Accepted,
            meta: ev.calendarName || '个人日程',
          });
        }
      }

      // 3. 工作室共享 / 受邀日程（按当日精确切分跨天非全天时段）
      for (const ev of filteredStudioEvents) {
        if (!isMemberInStudioEvent(ev, member)) continue;
        const sliced = sliceEventForDate(ev, input.date);
        const resp =
          ev.attendeeResponses?.[member.userId] ??
          (ev.creatorId === member.userId ? AttendeeReply.Accepted : AttendeeReply.Tentative);
        const resolveMeta = () => {
          if (resp === AttendeeReply.Tentative) {
            return '未回复';
          }
          if (resp === AttendeeReply.Declined) {
            return '已谢绝';
          }
          return '工作室';
        };
        blocks.push({
          id: `std:${ev.occurrenceId ?? ev.id}`,
          kind: BusyBlockKind.Studio,
          title: ev.title,
          location: ev.location || '',
          allDay: sliced.allDay,
          startTime: sliced.startTime,
          endTime: sliced.endTime,
          color: '#7C3AED',
          status: resp,
          meta: resolveMeta(),
        });
      }

      blocks.sort(
        (a, b) =>
          Number(b.allDay) - Number(a.allDay) || a.startTime.localeCompare(b.startTime),
      );

      return {
        userId: member.userId,
        username: member.username,
        displayName: member.displayName || member.username,
        avatar: member.avatar,
        enrollYear: member.enrollYear,
        isCaptain: member.isCaptain,
        hasScheduleSynced: Boolean(snap?.scheduleJson?.courses?.length),
        snapshotUpdatedAt: snap ? new Date(snap.updatedAt).toISOString() : null,
        blocks,
      };
    });

    return { date: input.date, members };
  }
}
