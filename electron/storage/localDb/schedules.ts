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

export const scheduleRepo = {
  mapScheduleRow(
    this: LocalDbHost,
    row: Record<string, unknown>,
    courseCount: number,
    meetingCount: number,
  ): ScheduleSummary {
    let holidays: string[] = [];
    try {
      const parsed = JSON.parse(String(row.holidays_json || '[]')) as unknown;
      if (Array.isArray(parsed)) {
        holidays = parsed.filter((d): d is string => typeof d === 'string');
      }
    } catch {
      holidays = [];
    }
    const rawStartDay = Number(row.week_start_day || 1);
    return {
      id: String(row.id),
      name: String(row.name),
      termCode: String(row.term_code || ''),
      timetableId: String(row.timetable_id || DEFAULT_TIMETABLE_ID),
      startDate: String(row.start_date),
      weekStartDay: rawStartDay === 7 ? 7 : 1,
      totalWeeks: Number(row.total_weeks || 20),
      maxSections: Number(row.max_sections || 12),
      compactMode: Boolean(row.compact_mode),
      reminderEnabled: Boolean(row.reminder_enabled),
      reminderMinutes: Number(row.reminder_minutes || 15),
      holidays,
      isActive: Boolean(row.is_active),
      courseCount,
      meetingCount,
      createdAt: Number(row.created_at || 0),
      updatedAt: Number(row.updated_at || 0),
    };
  },

  listSchedules(this: LocalDbHost, scope: string): ScheduleSummary[] {
    this.ensureDefaultTimetable(scope);
    if (!this.db) {
      return [...this.memorySchedules.entries()]
        .filter(([k]) => k.startsWith(`${scope}::`))
        .map(([, s]) => {
          const courseCount = [...this.memoryCourses.entries()].filter(
            ([ck, c]) => ck.startsWith(`${scope}::`) && c.scheduleId === s.id,
          ).length;
          const meetingCount = [...this.memoryMeetings.entries()].filter(
            ([mk, m]) => mk.startsWith(`${scope}::`) && m.scheduleId === s.id,
          ).length;
          return { ...s, courseCount, meetingCount };
        })
        .sort((a, b) => Number(b.isActive) - Number(a.isActive) || b.updatedAt - a.updatedAt);
    }

    const rows = this.db
      .prepare(
        `SELECT s.*,
          (SELECT COUNT(1) FROM schedule_courses c WHERE c.scope = s.scope AND c.schedule_id = s.id) AS course_count,
          (SELECT COUNT(1) FROM schedule_meetings m WHERE m.scope = s.scope AND m.schedule_id = s.id) AS meeting_count
         FROM schedules s
         WHERE s.scope = ?
         ORDER BY s.is_active DESC, s.updated_at DESC`,
      )
      .all(scope);
    return rows.map((r) =>
      this.mapScheduleRow(r, Number(r.course_count || 0), Number(r.meeting_count || 0)),
    );
  },

  createSchedule(this: LocalDbHost, scope: string, input: CreateScheduleInput): ScheduleSummary {
    const defTt = this.ensureDefaultTimetable(scope);
    const id = `sched_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const startDate = input.startDate || formatLocalDate(getStartOfWeekLocal(new Date(), input.weekStartDay ?? 1));
    const timetableId = input.timetableId?.trim() || defTt.id;
    const setActive = input.setActive ?? true;

    const record: ScheduleSummary = {
      id,
      name: input.name.trim(),
      termCode: input.termCode ?? '',
      timetableId,
      startDate,
      weekStartDay: input.weekStartDay ?? 1,
      totalWeeks: input.totalWeeks ?? 20,
      maxSections: input.maxSections ?? 12,
      compactMode: false,
      reminderEnabled: true,
      reminderMinutes: 15,
      holidays: input.holidays ?? [],
      isActive: setActive,
      courseCount: 0,
      meetingCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    if (!this.db) {
      if (setActive) {
        for (const [k, s] of this.memorySchedules.entries()) {
          if (k.startsWith(`${scope}::`) && s.isActive) {
            this.memorySchedules.set(k, { ...s, isActive: false });
          }
        }
      }
      this.memorySchedules.set(`${scope}::${id}`, record);
      return record;
    }

    this.withWriteTx(() => {
      if (setActive) {
        this.db!.prepare('UPDATE schedules SET is_active = 0 WHERE scope = ?').run(scope);
      }
      this.db!
        .prepare(
          `INSERT INTO schedules
            (scope, id, name, term_code, timetable_id, start_date, week_start_day, total_weeks,
             max_sections, compact_mode, reminder_enabled, reminder_minutes, holidays_json,
             is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, 15, ?, ?, ?, ?)`,
        )
        .run(
          scope,
          record.id,
          record.name,
          record.termCode,
          record.timetableId,
          record.startDate,
          record.weekStartDay,
          record.totalWeeks,
          record.maxSections,
          JSON.stringify(record.holidays),
          setActive ? 1 : 0,
          now,
          now,
        );
    });
    return record;
  },

  updateSchedule(this: LocalDbHost, scope: string, input: UpdateScheduleInput): ScheduleSummary | null {
    const list = this.listSchedules(scope);
    const current = list.find((s) => s.id === input.id);
    if (!current) return null;
    const now = Date.now();
    const next: ScheduleSummary = {
      ...current,
      name: input.name !== undefined ? input.name.trim() : current.name,
      termCode: input.termCode !== undefined ? input.termCode : current.termCode,
      timetableId: input.timetableId !== undefined ? input.timetableId : current.timetableId,
      startDate: input.startDate !== undefined ? input.startDate : current.startDate,
      weekStartDay: input.weekStartDay !== undefined ? input.weekStartDay : current.weekStartDay,
      totalWeeks: input.totalWeeks !== undefined ? input.totalWeeks : current.totalWeeks,
      maxSections: input.maxSections !== undefined ? input.maxSections : current.maxSections,
      compactMode: input.compactMode !== undefined ? input.compactMode : current.compactMode,
      reminderEnabled: input.reminderEnabled !== undefined ? input.reminderEnabled : current.reminderEnabled,
      reminderMinutes: input.reminderMinutes !== undefined ? input.reminderMinutes : current.reminderMinutes,
      holidays: input.holidays !== undefined ? input.holidays : current.holidays,
      updatedAt: now,
    };

    if (!this.db) {
      this.memorySchedules.set(`${scope}::${next.id}`, next);
      return next;
    }

    this.withWriteTx(() => {
      this.db!
        .prepare(
          `UPDATE schedules SET
             name = ?, term_code = ?, timetable_id = ?, start_date = ?, week_start_day = ?,
             total_weeks = ?, max_sections = ?, compact_mode = ?, reminder_enabled = ?,
             reminder_minutes = ?, holidays_json = ?, updated_at = ?
           WHERE scope = ? AND id = ?`,
        )
        .run(
          next.name,
          next.termCode,
          next.timetableId,
          next.startDate,
          next.weekStartDay,
          next.totalWeeks,
          next.maxSections,
          next.compactMode ? 1 : 0,
          next.reminderEnabled ? 1 : 0,
          next.reminderMinutes,
          JSON.stringify(next.holidays),
          now,
          scope,
          next.id,
        );
    });
    return next;
  },

  setActiveSchedule(this: LocalDbHost, scope: string, scheduleId: string): boolean {
    const list = this.listSchedules(scope);
    if (!list.some((s) => s.id === scheduleId)) return false;
    const now = Date.now();
    if (!this.db) {
      for (const [k, s] of this.memorySchedules.entries()) {
        if (k.startsWith(`${scope}::`)) {
          this.memorySchedules.set(k, {
            ...s,
            isActive: s.id === scheduleId,
            updatedAt: s.id === scheduleId ? now : s.updatedAt,
          });
        }
      }
      return true;
    }
    this.withWriteTx(() => {
      this.db!.prepare('UPDATE schedules SET is_active = 0 WHERE scope = ?').run(scope);
      this.db!
        .prepare('UPDATE schedules SET is_active = 1, updated_at = ? WHERE scope = ? AND id = ?')
        .run(now, scope, scheduleId);
    });
    return true;
  },

  deleteSchedule(this: LocalDbHost, scope: string, scheduleId: string): void {
    if (!this.db) {
      this.memorySchedules.delete(`${scope}::${scheduleId}`);
      for (const [k, c] of [...this.memoryCourses.entries()]) {
        if (k.startsWith(`${scope}::`) && c.scheduleId === scheduleId) this.memoryCourses.delete(k);
      }
      for (const [k, m] of [...this.memoryMeetings.entries()]) {
        if (k.startsWith(`${scope}::`) && m.scheduleId === scheduleId) this.memoryMeetings.delete(k);
      }
      const rest = this.listSchedules(scope);
      if (rest.length > 0 && !rest.some((s) => s.isActive)) {
        this.setActiveSchedule(scope, rest[0]!.id);
      }
      return;
    }
    this.withWriteTx(() => {
      this.db!.prepare('DELETE FROM schedule_meetings WHERE scope = ? AND schedule_id = ?').run(scope, scheduleId);
      this.db!.prepare('DELETE FROM schedule_courses WHERE scope = ? AND schedule_id = ?').run(scope, scheduleId);
      this.db!.prepare('DELETE FROM schedules WHERE scope = ? AND id = ?').run(scope, scheduleId);
      const active = this.db!
        .prepare('SELECT id FROM schedules WHERE scope = ? AND is_active = 1 LIMIT 1')
        .get(scope);
      if (!active) {
        const first = this.db!
          .prepare('SELECT id FROM schedules WHERE scope = ? ORDER BY updated_at DESC LIMIT 1')
          .get(scope);
        if (first?.id) {
          this.db!
            .prepare('UPDATE schedules SET is_active = 1 WHERE scope = ? AND id = ?')
            .run(scope, String(first.id));
        }
      }
    });
  },

  clearScheduleCourses(this: LocalDbHost, scope: string, scheduleId: string): void {
    const now = Date.now();
    if (!this.db) {
      for (const [k, c] of [...this.memoryCourses.entries()]) {
        if (k.startsWith(`${scope}::`) && c.scheduleId === scheduleId) this.memoryCourses.delete(k);
      }
      for (const [k, m] of [...this.memoryMeetings.entries()]) {
        if (k.startsWith(`${scope}::`) && m.scheduleId === scheduleId) this.memoryMeetings.delete(k);
      }
      const sched = this.memorySchedules.get(`${scope}::${scheduleId}`);
      if (sched) this.memorySchedules.set(`${scope}::${scheduleId}`, { ...sched, updatedAt: now });
      return;
    }
    this.withWriteTx(() => {
      this.db!.prepare('DELETE FROM schedule_meetings WHERE scope = ? AND schedule_id = ?').run(scope, scheduleId);
      this.db!.prepare('DELETE FROM schedule_courses WHERE scope = ? AND schedule_id = ?').run(scope, scheduleId);
      this.db!.prepare('UPDATE schedules SET updated_at = ? WHERE scope = ? AND id = ?').run(now, scope, scheduleId);
    });
  },

  getScheduleDetail(this: LocalDbHost, scope: string, scheduleId?: string): ScheduleDetail | null {
    const list = this.listSchedules(scope);
    if (list.length === 0) return null;
    const target =
      (scheduleId ? list.find((s) => s.id === scheduleId) : list.find((s) => s.isActive)) ?? list[0]!;
    const timetable =
      this.getTimetable(scope, target.timetableId) ?? this.ensureDefaultTimetable(scope);

    let coursesRaw: ScheduleCourse[];
    let meetingsRaw: ScheduleMeeting[];

    if (!this.db) {
      coursesRaw = [...this.memoryCourses.entries()]
        .filter(([k, c]) => k.startsWith(`${scope}::`) && c.scheduleId === target.id)
        .map(([, c]) => c)
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
      meetingsRaw = [...this.memoryMeetings.entries()]
        .filter(([k, m]) => k.startsWith(`${scope}::`) && m.scheduleId === target.id)
        .map(([, m]) => m)
        .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startSection - b.startSection);
    } else {
      coursesRaw = this.db
        .prepare(
          `SELECT id, schedule_id, name, course_code, credit, category, color, note, updated_at
           FROM schedule_courses WHERE scope = ? AND schedule_id = ? ORDER BY name ASC`,
        )
        .all(scope, target.id)
        .map((r) => ({
          id: String(r.id),
          scheduleId: String(r.schedule_id),
          name: String(r.name),
          courseCode: String(r.course_code || ''),
          credit: r.credit != null ? Number(r.credit) : null,
          category: String(r.category || ''),
          color: String(r.color || COURSE_COLOR_PALETTE[0]),
          note: String(r.note || ''),
          updatedAt: Number(r.updated_at || 0),
        }));

      meetingsRaw = this.db
        .prepare(
          `SELECT id, schedule_id, course_id, teacher, location, campus, day_of_week,
                  start_section, end_section, start_time_override, end_time_override,
                  weeks_json, weeks_text, is_adjusted, source
           FROM schedule_meetings WHERE scope = ? AND schedule_id = ?
           ORDER BY day_of_week ASC, start_section ASC`,
        )
        .all(scope, target.id)
        .map((r) => {
          let weeks: number[] = [];
          try {
            const parsed = JSON.parse(String(r.weeks_json || '[]')) as unknown;
            if (Array.isArray(parsed)) {
              weeks = parsed.map(Number).filter((w) => Number.isInteger(w) && w >= 1);
            }
          } catch {
            weeks = [];
          }
          return {
            id: String(r.id),
            scheduleId: String(r.schedule_id),
            courseId: String(r.course_id),
            teacher: String(r.teacher || ''),
            location: String(r.location || ''),
            campus: String(r.campus || ''),
            dayOfWeek: Number(r.day_of_week),
            startSection: Number(r.start_section),
            endSection: Number(r.end_section),
            startTimeOverride: r.start_time_override ? String(r.start_time_override) : undefined,
            endTimeOverride: r.end_time_override ? String(r.end_time_override) : undefined,
            weeks,
            weeksText: String(r.weeks_text || formatWeeksCompact(weeks)),
            isAdjusted: Boolean(r.is_adjusted),
            source: (String(r.source || 'manual') as ScheduleMeeting['source']),
          };
        });
    }

    const meetingsByCourse = new Map<string, ScheduleMeeting[]>();
    for (const m of meetingsRaw) {
      const bucket = meetingsByCourse.get(m.courseId) ?? [];
      bucket.push(m);
      meetingsByCourse.set(m.courseId, bucket);
    }

    const courses: ScheduleCourseWithMeetings[] = coursesRaw.map((c) => ({
      ...c,
      meetings: meetingsByCourse.get(c.id) ?? [],
    }));

    return {
      schedule: {
        ...target,
        courseCount: courses.length,
        meetingCount: meetingsRaw.length,
      },
      timetable,
      courses,
    };
  },
};

export type ScheduleRepo = typeof scheduleRepo;
