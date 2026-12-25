import { z } from 'zod';
import { TimetableSource } from '../business-enums';

/**
 * Orbit 课程表共享领域层（零 Electron/React 耦合，可供主进程、渲染进程与单元测试共用）：
 * - 定义时间表、多课表、聚合课程、排课时间段的 Zod Schema 与类型
 * - 提供西南石油大学（SWPU）金智 EMAP 课表解析器与默认作息时间表
 * - 提供开学日期/周次双向计算、单双周/跳周压缩与解析、RFC 5545 .ics 导出、分享包编解码与课前提醒决策
 */

/** 西南石油大学统一身份认证直达本科教学服务平台入口 */
export const SWPU_SSO_LOGIN_URL =
  'https://sso.swpu.edu.cn/login?service=https:%2F%2Fdeanservices.swpu.edu.cn%2Fjwapp%2Fsys%2Fhomeapp%2Findex.do';

export const SWPU_WEBVPN_LOGIN_URL = 'https://vpn.swpu.edu.cn:8118/';

export const SWPU_DEAN_ORIGIN = 'https://deanservices.swpu.edu.cn';

/** 12 组柔和、明暗主题均清晰可读的课程色板 */
export const COURSE_COLOR_PALETTE = [
  '#4F8EF7', // 晴空蓝
  '#8B6CE8', // 薰衣草紫
  '#2FA89B', // 湖泊青
  '#E67E45', // 暖橙
  '#E05D8E', // 玫瑰粉
  '#52A85A', // 森林绿
  '#5C7CE6', // 靛青
  '#D48E2A', // 琥珀金
  '#B665D9', // 丁香紫
  '#2E94C4', // 冰川蓝
  '#D6635E', // 珊瑚红
  '#6E8C4A', // 橄榄绿
] as const;

export const TimetableSlotSchema = z.object({
  section: z.number().int().min(1).max(24),
  startTime: z.string().regex(/^\d{2}:\d{2}$/, '时间格式须为 HH:mm'),
  endTime: z.string().regex(/^\d{2}:\d{2}$/, '时间格式须为 HH:mm'),
});
export type TimetableSlot = z.infer<typeof TimetableSlotSchema>;

/** 西南石油大学（成都校区）标准单节 45 分钟作息时间表（1–12 节） */
export const SWPU_CHENGDU_DEFAULT_SLOTS: TimetableSlot[] = [
  { section: 1, startTime: '08:00', endTime: '08:45' },
  { section: 2, startTime: '08:50', endTime: '09:35' },
  { section: 3, startTime: '09:50', endTime: '10:35' },
  { section: 4, startTime: '10:40', endTime: '11:25' },
  { section: 5, startTime: '11:30', endTime: '12:15' },
  { section: 6, startTime: '14:30', endTime: '15:15' },
  { section: 7, startTime: '15:20', endTime: '16:05' },
  { section: 8, startTime: '16:20', endTime: '17:05' },
  { section: 9, startTime: '17:10', endTime: '17:55' },
  { section: 10, startTime: '19:00', endTime: '19:45' },
  { section: 11, startTime: '19:50', endTime: '20:35' },
  { section: 12, startTime: '20:40', endTime: '21:25' },
];

export const DEFAULT_TIMETABLE_ID = 'swpu-chengdu-default';
export const DEFAULT_TIMETABLE_NAME = '西南石油大学（成都校区）';

export const ScheduleTimetableSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1, '时间表名称不能为空').max(60),
  fixedDurationEnabled: z.boolean().default(true),
  defaultDurationMinutes: z.number().int().min(15).max(180).default(45),
  slots: z.array(TimetableSlotSchema).min(1).max(24),
  updatedAt: z.number().int().default(0),
});
export type ScheduleTimetable = z.infer<typeof ScheduleTimetableSchema>;

export const SaveTimetableInputSchema = ScheduleTimetableSchema.omit({ updatedAt: true }).extend({
  id: z.string().min(1).optional(),
});
export type SaveTimetableInput = z.input<typeof SaveTimetableInputSchema>;

export const ScheduleSourceSchema = z.enum(['swpu_wisedu', 'manual', 'share_json', 'ics']);
export type ScheduleSource = z.infer<typeof ScheduleSourceSchema>;

export const ScheduleSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1, '课表名称不能为空').max(60),
  termCode: z.string().max(40).default(''),
  timetableId: z.string().min(1),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式须为 YYYY-MM-DD'),
  weekStartDay: z.union([z.literal(1), z.literal(7)]).default(1),
  totalWeeks: z.number().int().min(1).max(30).default(20),
  maxSections: z.number().int().min(8).max(24).default(12),
  compactMode: z.boolean().default(false),
  reminderEnabled: z.boolean().default(true),
  reminderMinutes: z.number().int().min(5).max(60).default(15),
  holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).default([]),
  isActive: z.boolean().default(false),
  courseCount: z.number().int().min(0).default(0),
  meetingCount: z.number().int().min(0).default(0),
  createdAt: z.number().int().default(0),
  updatedAt: z.number().int().default(0),
});
export type ScheduleSummary = z.infer<typeof ScheduleSummarySchema>;

export const CreateScheduleInputSchema = z.object({
  name: z.string().trim().min(1, '请输入课表名称').max(60),
  termCode: z.string().max(40).optional().default(''),
  timetableId: z.string().min(1).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  weekStartDay: z.union([z.literal(1), z.literal(7)]).optional().default(1),
  totalWeeks: z.number().int().min(1).max(30).optional().default(20),
  maxSections: z.number().int().min(8).max(24).optional().default(12),
  holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional().default([]),
  setActive: z.boolean().optional().default(true),
});
export type CreateScheduleInput = z.input<typeof CreateScheduleInputSchema>;

export const UpdateScheduleInputSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(60).optional(),
  termCode: z.string().max(40).optional(),
  timetableId: z.string().min(1).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  weekStartDay: z.union([z.literal(1), z.literal(7)]).optional(),
  totalWeeks: z.number().int().min(1).max(30).optional(),
  maxSections: z.number().int().min(8).max(24).optional(),
  compactMode: z.boolean().optional(),
  reminderEnabled: z.boolean().optional(),
  reminderMinutes: z.number().int().min(5).max(60).optional(),
  holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
});
export type UpdateScheduleInput = z.infer<typeof UpdateScheduleInputSchema>;

export const ScheduleMeetingSchema = z.object({
  id: z.string().min(1),
  scheduleId: z.string().min(1),
  courseId: z.string().min(1),
  teacher: z.string().max(80).default(''),
  location: z.string().max(120).default(''),
  campus: z.string().max(60).default(''),
  dayOfWeek: z.number().int().min(1).max(7),
  startSection: z.number().int().min(1).max(24),
  endSection: z.number().int().min(1).max(24),
  startTimeOverride: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  endTimeOverride: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  weeks: z.array(z.number().int().min(1).max(30)).min(1),
  weeksText: z.string().max(100).default(''),
  isAdjusted: z.boolean().default(false),
  source: ScheduleSourceSchema.default(TimetableSource.Manual),
});
export type ScheduleMeeting = z.infer<typeof ScheduleMeetingSchema>;

export const ScheduleCourseSchema = z.object({
  id: z.string().min(1),
  scheduleId: z.string().min(1),
  name: z.string().trim().min(1, '课程名称不能为空').max(100),
  courseCode: z.string().max(60).default(''),
  credit: z.number().min(0).max(30).nullable().default(null),
  category: z.string().max(60).default(''),
  color: z.string().min(4).max(32),
  note: z.string().max(500).default(''),
  updatedAt: z.number().int().default(0),
});
export type ScheduleCourse = z.infer<typeof ScheduleCourseSchema>;

export interface ScheduleCourseWithMeetings extends ScheduleCourse {
  meetings: ScheduleMeeting[];
}

export interface ScheduleDetail {
  schedule: ScheduleSummary;
  timetable: ScheduleTimetable;
  courses: ScheduleCourseWithMeetings[];
}

export const UpsertMeetingDraftSchema = z
  .object({
    id: z.string().min(1).optional(),
    teacher: z.string().max(80).default(''),
    location: z.string().max(120).default(''),
    campus: z.string().max(60).default(''),
    dayOfWeek: z.number().int().min(1).max(7),
    startSection: z.number().int().min(1).max(24),
    endSection: z.number().int().min(1).max(24),
    startTimeOverride: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    endTimeOverride: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    weeks: z.array(z.number().int().min(1).max(30)).min(1, '请至少选择 1 个上课周次'),
    weeksText: z.string().max(100).optional(),
    isAdjusted: z.boolean().optional().default(false),
    source: ScheduleSourceSchema.optional().default(TimetableSource.Manual),
  })
  .refine((v) => v.endSection >= v.startSection, '结束节次不能小于开始节次');
export type UpsertMeetingDraft = z.infer<typeof UpsertMeetingDraftSchema>;

export const UpsertCourseInputSchema = z.object({
  scheduleId: z.string().min(1),
  courseId: z.string().min(1).optional(),
  name: z.string().trim().min(1, '请输入课程名称').max(100),
  courseCode: z.string().max(60).optional().default(''),
  credit: z.number().min(0).max(30).nullable().optional().default(null),
  category: z.string().max(60).optional().default(''),
  color: z.string().min(4).max(32).optional(),
  note: z.string().max(500).optional().default(''),
  meetings: z.array(UpsertMeetingDraftSchema).min(1, '请至少添加 1 个上课时间段'),
});
export type UpsertCourseInput = z.input<typeof UpsertCourseInputSchema>;

export interface ParsedCourseDraft {
  name: string;
  courseCode: string;
  credit: number | null;
  category: string;
  color: string;
  note: string;
  meetings: Array<{
    teacher: string;
    location: string;
    campus: string;
    dayOfWeek: number;
    startSection: number;
    endSection: number;
    startTimeOverride?: string;
    endTimeOverride?: string;
    weeks: number[];
    weeksText: string;
    isAdjusted: boolean;
    source: ScheduleSource;
  }>;
}

export interface SwpuTermOption {
  code: string;
  name: string;
  selected: boolean;
}

export interface SwpuImportPreview {
  termCode: string;
  termName: string;
  terms: SwpuTermOption[];
  inferredStartDate: string;
  currentClassWeek: number | null;
  campus: string;
  holidays: string[];
  courseCount: number;
  meetingCount: number;
  courses: ParsedCourseDraft[];
}

export type SwpuImportStage =
  | 'idle'
  | 'opening'
  | 'waiting_login'
  | 'fetching'
  | 'ready'
  | 'error';

export type SwpuNetworkMode = 'direct' | 'system' | 'webvpn';

export interface SwpuImportWindowState {
  open: boolean;
  stage: SwpuImportStage;
  networkMode: SwpuNetworkMode;
  currentUrl: string;
  message: string;
  error?: string | null;
  preview: SwpuImportPreview | null;
}

export const INITIAL_SWPU_IMPORT_STATE: SwpuImportWindowState = {
  open: false,
  stage: 'idle',
  networkMode: 'system',
  currentUrl: SWPU_SSO_LOGIN_URL,
  message: '点击「打开西柚教务登录」完成西南石油大学统一身份认证',
  error: null,
  preview: null,
};

export const ApplySwpuImportInputSchema = z.object({
  mode: z.enum(['create', 'replace']),
  targetScheduleId: z.string().min(1).optional(),
  scheduleName: z.string().trim().min(1).max(60),
  termCode: z.string().max(40).default(''),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  totalWeeks: z.number().int().min(1).max(30).default(20),
  holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).default([]),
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
export type ApplySwpuImportInput = z.input<typeof ApplySwpuImportInputSchema>;
