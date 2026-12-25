import { CalendarSubscriptionSource, TimetableSource } from '../../../src/shared/business-enums';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DocRecentItem, WeeklyDraftRecord } from '../../../src/shared/ipc';
import { getOrbitEndpoints } from '../../../src/shared/env';
import { recentDocPages } from '../../doc/docRoute';
import {
  OrbitAppManifestSchema,
  type InstalledMiniAppRecord,
  type MiniAppDisplayMode,
  type MiniAppPermissionScope,
  type MiniAppUserPref,
} from '../../../src/shared/miniapp';
import {
  COURSE_COLOR_PALETTE,
  DEFAULT_TIMETABLE_ID,
  DEFAULT_TIMETABLE_NAME,
  SWPU_CHENGDU_DEFAULT_SLOTS,
  formatLocalDate,
  formatWeeksCompact,
  getStartOfWeekLocal,
  type ApplySwpuImportInput,
  type CreateScheduleInput,
  type OrbitSharePackage,
  type SaveTimetableInput,
  type ScheduleCourse,
  type ScheduleCourseWithMeetings,
  type ScheduleDetail,
  type ScheduleMeeting,
  type ScheduleSummary,
  type ScheduleTimetable,
  type TimetableSlot,
  type UpdateScheduleInput,
  type UpsertCourseInput,
} from '../../../src/shared/schedule';
import {
  CALENDAR_COLOR_PALETTE,
  DEFAULT_CN_HOLIDAY_SUBSCRIPTION_ID,
  DEFAULT_PERSONAL_CALENDAR_ID,
  DEFAULT_STUDIO_CALENDAR_ID,
  type CalendarCategory,
  type CalendarEvent,
  type CalendarSnapshot,
  type CalendarSubscription,
  type CalendarSubscriptionItem,
  type CalendarTask,
  type SaveCalendarCategoryInput,
  type SaveCalendarSubscriptionInput,
  type UpsertCalendarEventInput,
  type UpsertCalendarTaskInput,
} from '../../../src/shared/calendar';
import type { ParsedCalendarEntry } from '../../../src/shared/icsParser';
import type { CapsuleArtifactRecord, CapsuleChannelState, CapsulePersistencePort, CapsuleScope } from '../../capsules/capsuleTypes';

import type { LocalDbHost } from './types';

export const courseRepo = {
  upsertCourseWithMeetings(this: LocalDbHost, scope: string, input: UpsertCourseInput): ScheduleCourseWithMeetings {
    const now = Date.now();
    const courseId = input.courseId?.trim() || `crs_${crypto.randomUUID().slice(0, 12)}`;
    const color =
      input.color?.trim() ||
      COURSE_COLOR_PALETTE[Math.floor(Math.random() * COURSE_COLOR_PALETTE.length)]!;

    // 校验已存在 courseId 的所属 scheduleId 一致性，防止跨课表覆写
    if (input.courseId?.trim()) {
      if (!this.db) {
        const existingCourse = this.memoryCourses.get(`${scope}::${courseId}`);
        if (existingCourse && existingCourse.scheduleId !== input.scheduleId) {
          throw new Error('课程所属课表不匹配，无法跨课表修改该课程');
        }
      } else {
        const existingRow = this.db
          .prepare('SELECT schedule_id FROM schedule_courses WHERE scope = ? AND id = ?')
          .get(scope, courseId);
        if (existingRow && String(existingRow.schedule_id) !== input.scheduleId) {
          throw new Error('课程所属课表不匹配，无法跨课表修改该课程');
        }
      }
    }

    const course: ScheduleCourse = {
      id: courseId,
      scheduleId: input.scheduleId,
      name: input.name.trim(),
      courseCode: input.courseCode ?? '',
      credit: input.credit ?? null,
      category: input.category ?? '',
      color,
      note: input.note ?? '',
      updatedAt: now,
    };

    const buildMeetings = (
      isOwnedByOtherCourse: (id: string) => boolean,
    ): ScheduleMeeting[] => {
      // 对入参中的 meeting.id 去重，并避开同 scope 下已被其他课程占用的主键，防止 UNIQUE 约束异常或跨课程覆写
      const seenMeetingIds = new Set<string>();
      return input.meetings.map((m) => {
        const sortedWeeks = [...new Set(m.weeks)].sort((a, b) => a - b);
        let mtgId = m.id?.trim() || `mtg_${crypto.randomUUID().slice(0, 12)}`;
        while (seenMeetingIds.has(mtgId) || isOwnedByOtherCourse(mtgId)) {
          mtgId = `mtg_${crypto.randomUUID().slice(0, 12)}`;
        }
        seenMeetingIds.add(mtgId);
        return {
          id: mtgId,
          scheduleId: input.scheduleId,
          courseId,
          teacher: m.teacher ?? '',
          location: m.location ?? '',
          campus: m.campus ?? '',
          dayOfWeek: m.dayOfWeek,
          startSection: m.startSection,
          endSection: m.endSection,
          startTimeOverride: m.startTimeOverride,
          endTimeOverride: m.endTimeOverride,
          weeks: sortedWeeks,
          weeksText: m.weeksText?.trim() || formatWeeksCompact(sortedWeeks),
          isAdjusted: Boolean(m.isAdjusted),
          source: m.source ?? TimetableSource.Manual,
        };
      });
    };

    if (!this.db) {
      const meetings = buildMeetings((id) => {
        const existing = this.memoryMeetings.get(`${scope}::${id}`);
        return Boolean(existing && existing.courseId !== courseId);
      });
      this.memoryCourses.set(`${scope}::${courseId}`, course);
      for (const [k, existing] of [...this.memoryMeetings.entries()]) {
        if (k.startsWith(`${scope}::`) && existing.courseId === courseId) {
          this.memoryMeetings.delete(k);
        }
      }
      for (const mtg of meetings) {
        this.memoryMeetings.set(`${scope}::${mtg.id}`, mtg);
      }
      return { ...course, meetings };
    }

    const meetings = this.withWriteTx(() => {
      const checkMeetingOwner = this.db!.prepare(
        'SELECT course_id FROM schedule_meetings WHERE scope = ? AND id = ?',
      );
      const resolvedMeetings = buildMeetings((id) => {
        const row = checkMeetingOwner.get(scope, id);
        return Boolean(row && String(row.course_id) !== courseId);
      });
      this.db!
        .prepare(
          `INSERT INTO schedule_courses
             (scope, id, schedule_id, name, course_code, credit, category, color, note, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(scope, id) DO UPDATE SET
             name = excluded.name,
             course_code = excluded.course_code,
             credit = excluded.credit,
             category = excluded.category,
             color = excluded.color,
             note = excluded.note,
             updated_at = excluded.updated_at`,
        )
        .run(
          scope,
          course.id,
          course.scheduleId,
          course.name,
          course.courseCode,
          course.credit,
          course.category,
          course.color,
          course.note,
          now,
        );
      this.db!.prepare('DELETE FROM schedule_meetings WHERE scope = ? AND course_id = ?').run(scope, courseId);
      const insertMeeting = this.db!.prepare(
        `INSERT INTO schedule_meetings
          (scope, id, schedule_id, course_id, teacher, location, campus, day_of_week,
           start_section, end_section, start_time_override, end_time_override,
           weeks_json, weeks_text, is_adjusted, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const mtg of resolvedMeetings) {
        insertMeeting.run(
          scope,
          mtg.id,
          mtg.scheduleId,
          mtg.courseId,
          mtg.teacher,
          mtg.location,
          mtg.campus,
          mtg.dayOfWeek,
          mtg.startSection,
          mtg.endSection,
          mtg.startTimeOverride ?? null,
          mtg.endTimeOverride ?? null,
          JSON.stringify(mtg.weeks),
          mtg.weeksText,
          mtg.isAdjusted ? 1 : 0,
          mtg.source,
        );
      }
      this.db!
        .prepare('UPDATE schedules SET updated_at = ? WHERE scope = ? AND id = ?')
        .run(now, scope, input.scheduleId);
      return resolvedMeetings;
    });

    return { ...course, meetings };
  },

  deleteCourses(this: LocalDbHost, scope: string, scheduleId: string, courseIds: string[]): void {
    const cleanIds = [...new Set(courseIds.filter(Boolean))];
    if (cleanIds.length === 0) return;
    const now = Date.now();
    if (!this.db) {
      const idSet = new Set(cleanIds);
      for (const id of cleanIds) this.memoryCourses.delete(`${scope}::${id}`);
      for (const [k, m] of [...this.memoryMeetings.entries()]) {
        if (k.startsWith(`${scope}::`) && idSet.has(m.courseId)) this.memoryMeetings.delete(k);
      }
      return;
    }
    this.withWriteTx(() => {
      const delMtg = this.db!.prepare(
        'DELETE FROM schedule_meetings WHERE scope = ? AND schedule_id = ? AND course_id = ?',
      );
      const delCrs = this.db!.prepare(
        'DELETE FROM schedule_courses WHERE scope = ? AND schedule_id = ? AND id = ?',
      );
      for (const cid of cleanIds) {
        delMtg.run(scope, scheduleId, cid);
        delCrs.run(scope, scheduleId, cid);
      }
      this.db!.prepare('UPDATE schedules SET updated_at = ? WHERE scope = ? AND id = ?').run(now, scope, scheduleId);
    });
  },

  applySwpuImport(this: LocalDbHost, scope: string, input: ApplySwpuImportInput): ScheduleDetail {
    const scheduleId = this.withWriteTx(() => {
      const defTt = this.ensureDefaultTimetable(scope);
      const maxSec = Math.max(
        12,
        ...input.courses.flatMap((c) => c.meetings.map((m) => m.endSection)),
      );

      let targetScheduleId: string;
      if (input.mode === 'replace' && input.targetScheduleId) {
        const updated = this.updateSchedule(scope, {
          id: input.targetScheduleId,
          name: input.scheduleName,
          termCode: input.termCode,
          startDate: input.startDate,
          totalWeeks: input.totalWeeks,
          maxSections: maxSec,
          holidays: input.holidays,
        });
        if (updated) {
          targetScheduleId = updated.id;
          this.clearScheduleCourses(scope, targetScheduleId);
          this.setActiveSchedule(scope, targetScheduleId);
        } else {
          const created = this.createSchedule(scope, {
            name: input.scheduleName,
            termCode: input.termCode,
            timetableId: defTt.id,
            startDate: input.startDate,
            weekStartDay: 1,
            totalWeeks: input.totalWeeks,
            maxSections: maxSec,
            holidays: input.holidays,
            setActive: true,
          });
          targetScheduleId = created.id;
        }
      } else {
        const created = this.createSchedule(scope, {
          name: input.scheduleName,
          termCode: input.termCode,
          timetableId: defTt.id,
          startDate: input.startDate,
          weekStartDay: 1,
          totalWeeks: input.totalWeeks,
          maxSections: maxSec,
          holidays: input.holidays,
          setActive: true,
        });
        targetScheduleId = created.id;
      }

      for (const course of input.courses) {
        this.upsertCourseWithMeetings(scope, {
          scheduleId: targetScheduleId,
          name: course.name,
          courseCode: course.courseCode,
          credit: course.credit,
          category: course.category,
          color: course.color,
          note: course.note,
          meetings: course.meetings,
        });
      }
      return targetScheduleId;
    });

    return this.getScheduleDetail(scope, scheduleId)!;
  },

  importSharePackage(this: LocalDbHost, scope: string, pkg: OrbitSharePackage): ScheduleDetail {
    const scheduleId = this.withWriteTx(() => {
      const tt = this.saveTimetable(scope, {
        name: `${pkg.timetable.name}（分享）`,
        fixedDurationEnabled: pkg.timetable.fixedDurationEnabled,
        defaultDurationMinutes: pkg.timetable.defaultDurationMinutes,
        slots: pkg.timetable.slots,
      });
      const created = this.createSchedule(scope, {
        name: pkg.schedule.name,
        termCode: pkg.schedule.termCode,
        timetableId: tt.id,
        startDate: pkg.schedule.startDate,
        weekStartDay: pkg.schedule.weekStartDay,
        totalWeeks: pkg.schedule.totalWeeks,
        maxSections: pkg.schedule.maxSections,
        holidays: pkg.schedule.holidays,
        setActive: true,
      });
      for (const course of pkg.courses) {
        this.upsertCourseWithMeetings(scope, {
          scheduleId: created.id,
          name: course.name,
          courseCode: course.courseCode,
          credit: course.credit,
          category: course.category,
          color: course.color,
          note: course.note,
          meetings: course.meetings,
        });
      }
      return created.id;
    });
    return this.getScheduleDetail(scope, scheduleId)!;
  },
};

export type CourseRepo = typeof courseRepo;
