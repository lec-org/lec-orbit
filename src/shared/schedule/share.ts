import { z } from 'zod';
import type { ScheduleDetail } from './schemas';
import { TimetableSlotSchema, UpsertMeetingDraftSchema } from './schemas';

// ───────────────────────────────────────────────────────────────────────────
// Orbit 课表分享包（JSON 互传）
// ───────────────────────────────────────────────────────────────────────────

export const OrbitSharePackageSchema = z.object({
  format: z.literal('orbit-schedule-v1'),
  exportedAt: z.string(),
  schedule: z.object({
    name: z.string().trim().min(1).max(60),
    termCode: z.string().max(40).default(''),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    weekStartDay: z.union([z.literal(1), z.literal(7)]).default(1),
    totalWeeks: z.number().int().min(1).max(30).default(20),
    maxSections: z.number().int().min(8).max(24).default(12),
    holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).default([]),
  }),
  timetable: z.object({
    name: z.string().trim().min(1).max(60),
    fixedDurationEnabled: z.boolean().default(true),
    defaultDurationMinutes: z.number().int().min(15).max(180).default(45),
    slots: z.array(TimetableSlotSchema).min(1).max(24),
  }),
  courses: z.array(
    z.object({
      name: z.string().trim().min(1).max(100),
      courseCode: z.string().max(60).default(''),
      credit: z.number().min(0).max(30).nullable().default(null),
      category: z.string().max(60).default(''),
      color: z.string().min(4).max(32),
      note: z.string().max(500).default(''),
      meetings: z.array(UpsertMeetingDraftSchema).min(1),
    }),
  ),
});
export type OrbitSharePackage = z.infer<typeof OrbitSharePackageSchema>;

export function buildOrbitSharePackage(detail: ScheduleDetail): OrbitSharePackage {
  return {
    format: 'orbit-schedule-v1',
    exportedAt: new Date().toISOString(),
    schedule: {
      name: detail.schedule.name,
      termCode: detail.schedule.termCode,
      startDate: detail.schedule.startDate,
      weekStartDay: detail.schedule.weekStartDay,
      totalWeeks: detail.schedule.totalWeeks,
      maxSections: detail.schedule.maxSections,
      holidays: detail.schedule.holidays,
    },
    timetable: {
      name: detail.timetable.name,
      fixedDurationEnabled: detail.timetable.fixedDurationEnabled,
      defaultDurationMinutes: detail.timetable.defaultDurationMinutes,
      slots: detail.timetable.slots,
    },
    courses: detail.courses.map((c) => ({
      name: c.name,
      courseCode: c.courseCode,
      credit: c.credit,
      category: c.category,
      color: c.color,
      note: c.note,
      meetings: c.meetings.map((m) => ({
        teacher: m.teacher,
        location: m.location,
        campus: m.campus,
        dayOfWeek: m.dayOfWeek,
        startSection: m.startSection,
        endSection: m.endSection,
        startTimeOverride: m.startTimeOverride,
        endTimeOverride: m.endTimeOverride,
        weeks: m.weeks,
        weeksText: m.weeksText,
        isAdjusted: m.isAdjusted,
        source: 'share_json' as const,
      })),
    })),
  };
}
