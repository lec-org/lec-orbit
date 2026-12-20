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
import { dedupeStrings, dedupeGrades, toDto, isTargetedStudioEvent, isMemberInStudioEvent } from './studioCalendarShared.js';
import type { StudioCalendarEventDTO, UpdateStudioCalendarEventInput } from './studioCalendarShared.js';
export { expandScheduleSnapshotForDate, sliceEventForDate, isMemberInStudioEvent } from './studioCalendarShared.js';
export type { StudioCalendarEventDTO, CreateStudioCalendarEventInput, UpdateStudioCalendarEventInput, FreeBusyBlockDTO, MemberFreeBusyTimelineDTO, QueryFreeBusyInput, UpsertFreeBusySnapshotInput } from './studioCalendarShared.js';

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
