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

export const calendarRepo = {
  ensureDefaultCalendarCategories(this: LocalDbHost, scope: string): void {
    const existing = this.listCalendarCategoriesRaw(scope);
    const hasPersonal = existing.some((c) => c.id === DEFAULT_PERSONAL_CALENDAR_ID);
    const hasStudio = existing.some((c) => c.id === DEFAULT_STUDIO_CALENDAR_ID);
    const now = Date.now();
    if (!hasPersonal) {
      this.upsertCalendarCategoryInternal(scope, {
        id: DEFAULT_PERSONAL_CALENDAR_ID,
        name: '个人日程',
        color: CALENDAR_COLOR_PALETTE[0],
        visible: true,
        isBuiltin: true,
        sortOrder: 0,
        updatedAt: now,
      });
    }
    if (!hasStudio) {
      this.upsertCalendarCategoryInternal(scope, {
        id: DEFAULT_STUDIO_CALENDAR_ID,
        name: '工作室',
        color: CALENDAR_COLOR_PALETTE[1],
        visible: true,
        isBuiltin: true,
        sortOrder: 1,
        updatedAt: now,
      });
    }
  },

  upsertCalendarCategoryInternal(this: LocalDbHost, scope: string, cat: CalendarCategory): CalendarCategory {
    if (!this.db) {
      this.memoryCalCategories.set(`${scope}::${cat.id}`, cat);
      return cat;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare(
          `INSERT INTO calendar_categories
             (scope, id, name, color, visible, is_builtin, sort_order, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(scope, id) DO UPDATE SET
             name = excluded.name,
             color = excluded.color,
             visible = excluded.visible,
             updated_at = excluded.updated_at`,
        )
        .run(
          scope,
          cat.id,
          cat.name,
          cat.color,
          cat.visible ? 1 : 0,
          cat.isBuiltin ? 1 : 0,
          cat.sortOrder,
          cat.updatedAt,
        );
    });
    return cat;
  },

  listCalendarCategoriesRaw(this: LocalDbHost, scope: string): CalendarCategory[] {
    if (!this.db) {
      return [...this.memoryCalCategories.entries()]
        .filter(([k]) => k.startsWith(`${scope}::`))
        .map(([, v]) => v)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.updatedAt - b.updatedAt);
    }
    const rows = this.db
      .prepare(
        `SELECT id, name, color, visible, is_builtin, sort_order, updated_at
         FROM calendar_categories WHERE scope = ?
         ORDER BY sort_order ASC, updated_at ASC`,
      )
      .all(scope);
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      color: String(r.color || CALENDAR_COLOR_PALETTE[0]),
      visible: Boolean(r.visible),
      isBuiltin: Boolean(r.is_builtin),
      sortOrder: Number(r.sort_order || 0),
      updatedAt: Number(r.updated_at || 0),
    }));
  },

  listCalendarCategories(this: LocalDbHost, scope: string): CalendarCategory[] {
    this.ensureDefaultCalendarCategories(scope);
    return this.listCalendarCategoriesRaw(scope);
  },

  saveCalendarCategory(this: LocalDbHost, scope: string, input: SaveCalendarCategoryInput): CalendarCategory {
    this.ensureDefaultCalendarCategories(scope);
    const list = this.listCalendarCategoriesRaw(scope);
    const existing = input.id ? list.find((c) => c.id === input.id) : undefined;
    const now = Date.now();
    const record: CalendarCategory = {
      id: existing?.id ?? input.id?.trim() ?? `cal_${crypto.randomUUID().slice(0, 10)}`,
      name: input.name.trim(),
      color: input.color ?? existing?.color ?? CALENDAR_COLOR_PALETTE[list.length % CALENDAR_COLOR_PALETTE.length]!,
      visible: input.visible ?? existing?.visible ?? true,
      isBuiltin: existing?.isBuiltin ?? false,
      sortOrder: existing?.sortOrder ?? list.length,
      updatedAt: now,
    };
    return this.upsertCalendarCategoryInternal(scope, record);
  },

  setCalendarCategoryVisible(this: LocalDbHost, scope: string, categoryId: string, visible: boolean): void {
    const now = Date.now();
    if (!this.db) {
      const hit = this.memoryCalCategories.get(`${scope}::${categoryId}`);
      if (hit) this.memoryCalCategories.set(`${scope}::${categoryId}`, { ...hit, visible, updatedAt: now });
      return;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare('UPDATE calendar_categories SET visible = ?, updated_at = ? WHERE scope = ? AND id = ?')
        .run(visible ? 1 : 0, now, scope, categoryId);
    });
  },

  deleteCalendarCategory(this: LocalDbHost, scope: string, categoryId: string): void {
    // 禁止删除内置「个人日程」与「工作室」日历分组
    if (categoryId === DEFAULT_PERSONAL_CALENDAR_ID || categoryId === DEFAULT_STUDIO_CALENDAR_ID) {
      return;
    }
    if (!this.db) {
      const target = this.memoryCalCategories.get(`${scope}::${categoryId}`);
      if (target?.isBuiltin) return;
      this.memoryCalCategories.delete(`${scope}::${categoryId}`);
      for (const [k, ev] of [...this.memoryCalEvents.entries()]) {
        if (k.startsWith(`${scope}::`) && ev.calendarId === categoryId) {
          this.memoryCalEvents.set(k, { ...ev, calendarId: DEFAULT_PERSONAL_CALENDAR_ID });
        }
      }
      return;
    }
    this.withWriteTx(() => {
      const existing = this.db!
        .prepare('SELECT is_builtin FROM calendar_categories WHERE scope = ? AND id = ?')
        .get(scope, categoryId);
      if (!existing || Boolean(existing.is_builtin)) return;
      this.db!
        .prepare('UPDATE calendar_events SET calendar_id = ? WHERE scope = ? AND calendar_id = ?')
        .run(DEFAULT_PERSONAL_CALENDAR_ID, scope, categoryId);
      this.db!
        .prepare('DELETE FROM calendar_categories WHERE scope = ? AND id = ? AND is_builtin = 0')
        .run(scope, categoryId);
    });
  },

  listCalendarEvents(this: LocalDbHost, scope: string): CalendarEvent[] {
    if (!this.db) {
      return [...this.memoryCalEvents.entries()]
        .filter(([k]) => k.startsWith(`${scope}::`))
        .map(([, v]) => v)
        .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.startTime.localeCompare(b.startTime));
    }
    const rows = this.db
      .prepare(
        `SELECT id, calendar_id, title, description, location, all_day,
                start_date, end_date, start_time, end_time, reminder_minutes, created_at, updated_at
         FROM calendar_events WHERE scope = ?
         ORDER BY start_date ASC, all_day DESC, start_time ASC`,
      )
      .all(scope);
    return rows.map((r) => ({
      id: String(r.id),
      calendarId: String(r.calendar_id || DEFAULT_PERSONAL_CALENDAR_ID),
      title: String(r.title),
      description: String(r.description || ''),
      location: String(r.location || ''),
      allDay: Boolean(r.all_day),
      startDate: String(r.start_date),
      endDate: String(r.end_date || r.start_date),
      startTime: String(r.start_time || '09:00'),
      endTime: String(r.end_time || '10:00'),
      reminderMinutes: r.reminder_minutes != null ? Number(r.reminder_minutes) : null,
      createdAt: Number(r.created_at || 0),
      updatedAt: Number(r.updated_at || 0),
    }));
  },

  upsertCalendarEvent(this: LocalDbHost, scope: string, input: UpsertCalendarEventInput): CalendarEvent {
    this.ensureDefaultCalendarCategories(scope);
    const now = Date.now();
    const id = input.id?.trim() || `evt_${crypto.randomUUID().slice(0, 12)}`;
    // 按主键 O(1) 查询原 createdAt，避免每次写入全表扫描 calendar_events
    let existingCreatedAt: number | null = null;
    if (input.id?.trim()) {
      if (!this.db) {
        existingCreatedAt = this.memoryCalEvents.get(`${scope}::${id}`)?.createdAt ?? null;
      } else {
        const row = this.db
          .prepare('SELECT created_at FROM calendar_events WHERE scope = ? AND id = ?')
          .get(scope, id);
        if (row && row.created_at != null) {
          existingCreatedAt = Number(row.created_at);
        }
      }
    }
    const endDate = input.endDate && input.endDate >= input.startDate ? input.endDate : input.startDate;
    const record: CalendarEvent = {
      id,
      calendarId: input.calendarId ?? DEFAULT_PERSONAL_CALENDAR_ID,
      title: input.title.trim(),
      description: input.description ?? '',
      location: input.location ?? '',
      allDay: input.allDay ?? false,
      startDate: input.startDate,
      endDate,
      startTime: input.startTime ?? '09:00',
      endTime: input.endTime ?? '10:00',
      reminderMinutes: input.reminderMinutes === undefined ? 15 : input.reminderMinutes,
      createdAt: existingCreatedAt ?? now,
      updatedAt: now,
    };

    if (!this.db) {
      this.memoryCalEvents.set(`${scope}::${id}`, record);
      return record;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare(
          `INSERT INTO calendar_events
             (scope, id, calendar_id, title, description, location, all_day,
              start_date, end_date, start_time, end_time, reminder_minutes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(scope, id) DO UPDATE SET
             calendar_id = excluded.calendar_id,
             title = excluded.title,
             description = excluded.description,
             location = excluded.location,
             all_day = excluded.all_day,
             start_date = excluded.start_date,
             end_date = excluded.end_date,
             start_time = excluded.start_time,
             end_time = excluded.end_time,
             reminder_minutes = excluded.reminder_minutes,
             updated_at = excluded.updated_at`,
        )
        .run(
          scope,
          record.id,
          record.calendarId,
          record.title,
          record.description,
          record.location,
          record.allDay ? 1 : 0,
          record.startDate,
          record.endDate,
          record.startTime,
          record.endTime,
          record.reminderMinutes,
          record.createdAt,
          record.updatedAt,
        );
    });
    return record;
  },

  deleteCalendarEvent(this: LocalDbHost, scope: string, eventId: string): void {
    if (!this.db) {
      this.memoryCalEvents.delete(`${scope}::${eventId}`);
      return;
    }
    this.withWriteTx(() => {
      this.db!.prepare('DELETE FROM calendar_events WHERE scope = ? AND id = ?').run(scope, eventId);
    });
  },

  listCalendarTasks(this: LocalDbHost, scope: string): CalendarTask[] {
    if (!this.db) {
      return [...this.memoryCalTasks.entries()]
        .filter(([k]) => k.startsWith(`${scope}::`))
        .map(([, v]) => v)
        .sort(
          (a, b) =>
            Number(a.completed) - Number(b.completed) ||
            (a.dueDate || '9999-99-99').localeCompare(b.dueDate || '9999-99-99') ||
            (a.dueTime || '99:99').localeCompare(b.dueTime || '99:99'),
        );
    }
    const rows = this.db
      .prepare(
        `SELECT id, title, description, due_date, due_time, priority, completed, completed_at,
                reminder_minutes, created_at, updated_at
         FROM calendar_tasks WHERE scope = ?
         ORDER BY completed ASC, COALESCE(due_date, '9999-99-99') ASC, COALESCE(due_time, '99:99') ASC, created_at DESC`,
      )
      .all(scope);
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      description: String(r.description || ''),
      dueDate: r.due_date ? String(r.due_date) : null,
      dueTime: r.due_time ? String(r.due_time) : null,
      priority: (String(r.priority || 'medium') as CalendarTask['priority']),
      completed: Boolean(r.completed),
      completedAt: r.completed_at != null ? Number(r.completed_at) : null,
      reminderMinutes: r.reminder_minutes != null ? Number(r.reminder_minutes) : null,
      createdAt: Number(r.created_at || 0),
      updatedAt: Number(r.updated_at || 0),
    }));
  },

  upsertCalendarTask(this: LocalDbHost, scope: string, input: UpsertCalendarTaskInput): CalendarTask {
    const now = Date.now();
    const id = input.id?.trim() || `tsk_${crypto.randomUUID().slice(0, 12)}`;
    const existing = this.listCalendarTasks(scope).find((t) => t.id === id);
    const completed = input.completed ?? existing?.completed ?? false;
    const record: CalendarTask = {
      id,
      title: input.title.trim(),
      description: input.description ?? existing?.description ?? '',
      dueDate: input.dueDate === undefined ? (existing?.dueDate ?? null) : input.dueDate,
      dueTime: input.dueTime === undefined ? (existing?.dueTime ?? null) : input.dueTime,
      priority: input.priority ?? existing?.priority ?? 'medium',
      completed,
      completedAt: completed ? (existing?.completedAt ?? now) : null,
      reminderMinutes: input.reminderMinutes === undefined ? 15 : input.reminderMinutes,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    if (!this.db) {
      this.memoryCalTasks.set(`${scope}::${id}`, record);
      return record;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare(
          `INSERT INTO calendar_tasks
             (scope, id, title, description, due_date, due_time, priority,
              completed, completed_at, reminder_minutes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(scope, id) DO UPDATE SET
             title = excluded.title,
             description = excluded.description,
             due_date = excluded.due_date,
             due_time = excluded.due_time,
             priority = excluded.priority,
             completed = excluded.completed,
             completed_at = excluded.completed_at,
             reminder_minutes = excluded.reminder_minutes,
             updated_at = excluded.updated_at`,
        )
        .run(
          scope,
          record.id,
          record.title,
          record.description,
          record.dueDate,
          record.dueTime,
          record.priority,
          record.completed ? 1 : 0,
          record.completedAt,
          record.reminderMinutes,
          record.createdAt,
          record.updatedAt,
        );
    });
    return record;
  },

  toggleCalendarTask(this: LocalDbHost, scope: string, taskId: string, completed: boolean): CalendarTask | null {
    const existing = this.listCalendarTasks(scope).find((t) => t.id === taskId);
    if (!existing) return null;
    return this.upsertCalendarTask(scope, {
      id: existing.id,
      title: existing.title,
      description: existing.description,
      dueDate: existing.dueDate,
      dueTime: existing.dueTime,
      priority: existing.priority,
      completed,
      reminderMinutes: existing.reminderMinutes,
    });
  },

  deleteCalendarTask(this: LocalDbHost, scope: string, taskId: string): void {
    if (!this.db) {
      this.memoryCalTasks.delete(`${scope}::${taskId}`);
      return;
    }
    this.withWriteTx(() => {
      this.db!.prepare('DELETE FROM calendar_tasks WHERE scope = ? AND id = ?').run(scope, taskId);
    });
  },
};

export type CalendarRepo = typeof calendarRepo;
