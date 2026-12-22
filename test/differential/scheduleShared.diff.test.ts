import { describe, it } from 'bun:test';
import {
  assertSameValue,
  captureStep,
  normalizeValue,
  type StepOutcome,
} from '../../server/specs/differential/harness';

/** 差分测试：shared/schedule 旧实现 vs 当前实现（纯函数、Schema 与课表解析/导出）。 */
type Step = (mod: any) => unknown;

function createSteps(): Step[] {
  return [
    (m) => ({
      constants: [
        m.SWPU_SSO_LOGIN_URL,
        m.SWPU_WEBVPN_LOGIN_URL,
        m.SWPU_DEAN_ORIGIN,
        m.COURSE_COLOR_PALETTE,
        m.DEFAULT_TIMETABLE_ID,
        m.DEFAULT_TIMETABLE_NAME,
        m.SWPU_CHENGDU_DEFAULT_SLOTS,
        m.INITIAL_SWPU_IMPORT_STATE,
      ],
      slotSchema: m.TimetableSlotSchema.safeParse(m.SWPU_CHENGDU_DEFAULT_SLOTS[0]),
      scheduleSchema: m.ScheduleSummarySchema.safeParse({
        id: 'sched-1', name: '课表', termCode: '2026-1', timetableId: m.DEFAULT_TIMETABLE_ID,
        startDate: '2026-08-31', weekStartDay: 1, totalWeeks: 20, maxSections: 12,
        compactMode: false, reminderEnabled: true, reminderMinutes: 15, holidays: [],
        isActive: true, courseCount: 0, meetingCount: 0, createdAt: 1, updatedAt: 2,
      }),
      badSchema: (() => {
        const r = m.ScheduleSummarySchema.safeParse({ id: '' });
        return { success: r.success, issues: r.success ? [] : r.error.issues.map((i: any) => ({ code: i.code, message: i.message, path: i.path })) };
      })(),
    }),

    (m) => {
      const dates = [
        new Date(2026, 11, 20, 10, 30, 5),
        new Date(2026, 0, 4, 0, 0, 0),
        new Date(2026, 1, 28, 23, 59, 59),
        new Date(2024, 1, 29, 12, 0, 0),
        new Date(Number.NaN),
      ];
      const dateStrings = ['2026-12-20', '2026-02-28', '2024-02-29', 'bad', '', '2026-13-40'];
      return {
        format: dates.map((d) => m.formatLocalDate(d)),
        parse: dateStrings.map((v) => {
          const d = m.parseLocalDate(v);
          return [v, Number.isNaN(d.getTime()) ? 'invalid' : [d.getFullYear(), d.getMonth(), d.getDate()]];
        }),
        addDays: dateStrings.slice(0, 4).map((d) => [d, m.addDaysLocal(d, 0), m.addDaysLocal(d, 1), m.addDaysLocal(d, -10)]),
        weekStart: dates.map((d) => [m.getStartOfWeekLocal(d, 1), m.getStartOfWeekLocal(d, 7)]),
      };
    },

    (m) => {
      const starts = ['2026-08-31', '2026-09-07', 'invalid'];
      const terms: unknown[] = [];
      for (const start of starts) {
        for (const week of [-2, 0, 1, 13, 20, 30]) {
          terms.push([start, week, m.computeStartDateFromWeek(week, new Date(2026, 10, 27, 10, 44), 1)]);
        }
      }
      const inferred = [
        ['2026-11-27', 13, 1], ['2026-11-27', 13, 7], ['2026-12-20', 16, 1],
        ['invalid', 13, 1], ['2026-11-27', 0, 1], ['2026-11-27', -1, 7],
      ].map((args) => [args, m.inferTermStartDate(...args)]);
      const weeks = [
        ['2026-11-27', 13, 1, 1], ['2026-11-23', 13, 1, 7], ['2026-08-30', 13, 1, 1],
        ['2026-12-20', 16, 1, 1], ['invalid', 13, 1, 1],
      ].map((args, i) => [args, m.computeWeekFromStartDate(args[0], new Date(2026, 10, 27, 10, 44), args[2])]);
      const cols = [
        ['2026-08-31', 13, 1, new Date(2026, 10, 27, 10, 44)],
        ['2026-08-31', 1, 7, new Date(2026, 8, 3, 9, 0)],
        ['invalid', 13, 1, new Date(2026, 10, 27, 10, 44)],
      ].map(([start, week, weekStartDay, date]) => m.getWeekDayColumns(start, week, weekStartDay, date));
      return {
        terms,
        inferred,
        weeks,
        cols,
        weekdayNames: [0, 1, 2, 3, 4, 5, 6, 7, -1].map((n) => [n, m.getWeekdayName(n)]),
      };
    },

    (m) => {
      const times = ['08:00', '23:50', '00:00', '08:15', 'bad', ''];
      return {
        addMinutes: times.map((t) => [t, [0, 45, -30, 1500].map((delta) => m.addMinutesToTime(t, delta))]),
        toMinutes: times.map((t) => [t, m.timeToMinutes(t)]),
        slots: [
          m.applyFixedDurationToSlot(m.SWPU_CHENGDU_DEFAULT_SLOTS, 1, '08:15', 45, true),
          m.applyFixedDurationToSlot(m.SWPU_CHENGDU_DEFAULT_SLOTS, 1, '08:15', 45, false),
          m.applyFixedDurationToSlot(m.SWPU_CHENGDU_DEFAULT_SLOTS, 99, '08:15', 45, true),
          m.ensureSlotsUpTo(m.SWPU_CHENGDU_DEFAULT_SLOTS, 12, 45),
          m.ensureSlotsUpTo(m.SWPU_CHENGDU_DEFAULT_SLOTS, 3, 40),
          m.ensureSlotsUpTo([], 14, 45),
        ],
      };
    },

    (m) => {
      const bitmaps = [
        '11111111100000000000', '000000000101000000000000000000', '000000000011011111000000000000',
        '', 'bad', 123, null, '111111111111111111111111111111111111111111111111111111',
      ];
      const expressions = [
        '1-9,11-12', '10-14周(双)', '1-7单', '1-16周(单)', '3,8', '1-9,11-12周(双)',
        '1-7周(单)', '1,3,5,7', '8-3', '0-5', 'bad', '', '1-40',
      ];
      const weekLists = [
        [], [1], [1, 2, 3, 4, 5, 6, 7, 8, 9], [10, 12], [1, 3, 5, 7],
        [11, 12, 14, 15, 16, 17, 18], [3, 8], [1, 2, 4, 6, 8, 10, 12],
        [2, 4, 6], [1, 3, 5, 7, 9], [30],
      ];
      return {
        bitmaps: bitmaps.map((b) => [b, m.parseSkzcBitmap(b)]),
        expressions: expressions.map((e) => [e, m.parseWeeksExpression(e), m.parseWeeksExpression(e, 10)]),
        compact: weekLists.map((w) => [w, m.formatWeeksCompact(w)]),
      };
    },

    (m) => {
      const rows = [
        {
          KCH: '2515650030', KCM: '线性代数Ⅰ', SKJS: '郑琴', JASMC: '思学楼B409', XXXQDM_DISPLAY: '成都校区',
          SKXQ: 5, KSJC: 1, JSJC: 2, KSSJ: '8:00', JSSJ: '09:35', SKZC: '11111111100000000000',
          ZCMC: '1-9周', XF: 3, KCXZDM_DISPLAY: '必修', ISTK: 0,
        },
        {
          KCH: '2515650030', KCM: '线性代数Ⅰ', SKJS: '郑琴', JASMC: '思学楼B409', XXXQDM_DISPLAY: '成都校区',
          SKXQ: 2, KSJC: 8, JSJC: 9, KSSJ: '16:20', JSSJ: '17:55', SKZC: '11111111100000000000',
          ZCMC: '1-9周', XF: 3, KCXZDM_DISPLAY: '必修', ISTK: 0,
        },
        {
          KCH: '2012113003', KCM: '形势与政策3', SKJS: '于百江', JASMC: '思学楼A214', XXXQDM_DISPLAY: '成都校区',
          SKXQ: 5, KSJC: 1, JSJC: 2, KSSJ: '08:00', JSSJ: '09:35', SKZC: '00000000010100000000',
          ZCMC: '10-12周(双)', XF: 0.3, KCXZDM_DISPLAY: '必修', ISTK: 0,
        },
        {
          KCH: '2012113003', KCM: '形势与政策3', SKJS: '于百江', JASMC: '思学楼A214', XXXQDM_DISPLAY: '成都校区',
          SKXQ: 5, KSJC: 1, JSJC: 2, KSSJ: '08:00', JSSJ: '09:35', SKZC: 'bad',
          ZCMC: '10-12周(双)', XF: 0.3, KCXZDM_DISPLAY: '必修', ISTK: 0,
        },
        {
          KCH: 'BAD', KCM: '', SKXQ: 9, KSJC: 1, JSJC: 2, SKZC: '1', ZCMC: '', SKJS: '', JASMC: '',
        },
      ];
      return {
        parsed: m.parseSwpuWiseduRows(rows),
        empty: m.parseSwpuWiseduRows([]),
        weird: m.parseSwpuWiseduRows([
          { KCH: 1, KCM: 2, SKXQ: '4', KSJC: '3', JSJC: '4', KSSJ: '7:5', JSSJ: '8:70', SKZC: '111', ZCMC: '1-3周' },
        ]),
      };
    },

    (m) => {
      const detail = {
        schedule: {
          id: 'sched-1', name: '2026 秋', termCode: '2026-1', timetableId: m.DEFAULT_TIMETABLE_ID,
          startDate: '2026-08-31', weekStartDay: 1, totalWeeks: 18, maxSections: 12,
          compactMode: false, reminderEnabled: true, reminderMinutes: 15,
          holidays: ['2026-09-25'], isActive: true, courseCount: 2, meetingCount: 2,
          createdAt: 1, updatedAt: 2,
        },
        timetable: {
          id: m.DEFAULT_TIMETABLE_ID, name: m.DEFAULT_TIMETABLE_NAME, fixedDurationEnabled: true,
          defaultDurationMinutes: 45, slots: m.SWPU_CHENGDU_DEFAULT_SLOTS, updatedAt: 1,
        },
        courses: [
          {
            id: 'c1', name: '线性代数Ⅰ', courseCode: 'MATH1', credit: 3, category: '必修',
            color: '#4F8EF7', note: '带计算器', meetings: [
              { id: 'm1', dayOfWeek: 5, startSection: 1, endSection: 2, weeks: [1, 2, 3, 10, 12], location: '思学楼B409', teacher: '郑琴' },
            ],
          },
          {
            id: 'c2', name: '形势,政策;3', courseCode: '', credit: null, category: '必修',
            color: '#E67E45', note: 'line1\nline2', meetings: [
              { id: 'm2', dayOfWeek: 2, startSection: 8, endSection: 9, weeks: [1, 3, 5], weeksText: '1-7周(单)', startTimeOverride: '16:20', endTimeOverride: '17:55', location: 'A214', teacher: '于百江' },
            ],
          },
        ],
      };
      const meeting = detail.courses[0].meetings[0];
      return {
        ranges: [
          m.resolveMeetingTimeRange(meeting, detail.timetable),
          m.resolveMeetingTimeRange(detail.courses[1].meetings[0], detail.timetable),
          m.resolveMeetingTimeRange({ startSection: 15, endSection: 16, startTimeOverride: '20:00', endTimeOverride: '21:30' }, detail.timetable),
        ],
        ics: m.generateScheduleIcs(detail),
        share: {
          ...m.buildOrbitSharePackage(detail),
          exportedAt: typeof m.buildOrbitSharePackage(detail).exportedAt,
        },
        shareParse: m.OrbitSharePackageSchema.safeParse({
          ...m.buildOrbitSharePackage(detail),
          exportedAt: '2026-12-20T04:00:00.000Z',
        }).success,
      };
    },

    (m) => {
      const schedule = {
        id: 'sched-1', name: '课表', termCode: '', timetableId: m.DEFAULT_TIMETABLE_ID,
        startDate: '2026-08-31', weekStartDay: 1, totalWeeks: 18, maxSections: 12,
        compactMode: false, reminderEnabled: true, reminderMinutes: 15, holidays: ['2026-12-21'],
        isActive: true, courseCount: 1, meetingCount: 1, createdAt: 1, updatedAt: 2,
      };
      const timetable = {
        id: m.DEFAULT_TIMETABLE_ID, name: m.DEFAULT_TIMETABLE_NAME, fixedDurationEnabled: true,
        defaultDurationMinutes: 45, slots: m.SWPU_CHENGDU_DEFAULT_SLOTS, updatedAt: 1,
      };
      const course = {
        id: 'c1', name: '高数', courseCode: '', credit: null, category: '', color: '#4F8EF7', note: '',
        meetings: [{ id: 'm1', dayOfWeek: 1, startSection: 1, endSection: 2, weeks: [1, 2, 16], location: 'B101', teacher: '张' }],
      };
      const detail = { schedule, timetable, courses: [course] };
      const dates = [
        new Date(2026, 11, 20, 8, 10, 0), // Sunday
        new Date(2026, 11, 21, 8, 10, 0), // Monday holiday
        new Date(2026, 11, 28, 8, 10, 0), // Monday week 18
        new Date(2026, 7, 31, 8, 10, 0), // Monday week 1
        new Date(2026, 7, 31, 8, 30, 0),
        new Date(2026, 7, 31, 9, 20, 0),
      ];
      const notices = dates.map((now) => m.evaluateClassReminder({ now, detail, sentKeys: new Set() }));
      const nowLines = [
        [m.SWPU_CHENGDU_DEFAULT_SLOTS, 6 * 60 + 50, 40, 0],
        [m.SWPU_CHENGDU_DEFAULT_SLOTS, 8 * 60, 40, 0],
        [m.SWPU_CHENGDU_DEFAULT_SLOTS, 8 * 60 + 20, 40, 0],
        [m.SWPU_CHENGDU_DEFAULT_SLOTS, 9 * 60 + 35, 40, 0],
        [m.SWPU_CHENGDU_DEFAULT_SLOTS, 20 * 60, 40, 0],
        [m.SWPU_CHENGDU_DEFAULT_SLOTS, 2 * 60, 40, 0],
      ].map(([slots, nowMinutes, rowHeight, section]) => m.computeScheduleNowLineTop(slots as any, nowMinutes as number, rowHeight as number));
      return {
        reminderDisabled: m.evaluateClassReminder({ now: dates[3], detail: { ...detail, schedule: { ...schedule, reminderEnabled: false } }, sentKeys: new Set() }),
        reminderSent: m.evaluateClassReminder({ now: dates[3], detail, sentKeys: new Set(['x']) }),
        notices,
        nowLines,
      };
    },
  ];
}

function runScenario(mod: any): StepOutcome[] {
  const outcomes: StepOutcome[] = [];
  for (const step of createSteps()) outcomes.push(captureStep(() => normalizeValue(step(mod))));
  return outcomes;
}

describe('差分：shared/schedule 固定特征场景', () => {
  it('周次/时间工具、西柚解析、ICS、分享包与提醒与旧实现一致', async () => {
    const legacy = await import('./legacy/scheduleShared.legacy');
    const current = await import('../../src/shared/schedule');
    const RealDate = Date;
    const fixedMs = Date.parse('2026-12-20T04:00:00.000Z');
    class FrozenDate extends RealDate {
      constructor(...args: any[]) {
        if (args.length === 0) super(fixedMs);
        else super(...(args as [any]));
      }
      static now() {
        return fixedMs;
      }
    }
    (globalThis as any).Date = FrozenDate;
    try {
      assertSameValue(runScenario(legacy), runScenario(current), 'shared/schedule 固定场景输出');
    } finally {
      (globalThis as any).Date = RealDate;
    }
  });
});
