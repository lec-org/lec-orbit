import { describe, it } from 'bun:test';
import {
  assertSameValue,
  captureStep,
  normalizeValue,
  type StepOutcome,
} from '../../server/specs/differential/harness';

/**
 * 差分测试（Differential Testing）：LecPunch 共享契约与纯函数 src/shared/punch.ts 旧实现 vs 当前实现。
 */
type Step = (mod: any) => unknown;

function createSteps(): Step[] {
  return [
    (m) => ({
      constants: [
        m.MAX_SESSION_SECONDS,
        m.DEFAULT_WEEK_TARGET_SECONDS,
        m.TITLE_TIER_BASE,
      ],
    }),

    (m) => {
      const tiers: unknown[] = [];
      for (const count of [-5, 0, 0.4, 1, 2, 5, 6, 7, 10, 25, 26, 125, 126, 250, 1000, Number.NaN, Infinity]) {
        for (const stackable of [true, false, undefined]) {
          const tier = m.computeTitleAchievementTier(count, stackable);
          tiers.push([count, stackable, tier, m.formatTitleTierText(tier)]);
        }
      }
      return tiers;
    },

    (m) => {
      const dates = [
        new Date('2026-01-01T00:00:00.000Z'),
        new Date('2026-12-31T23:59:59.000Z'),
        new Date('2026-12-20T04:00:00.000Z'),
        new Date('2025-12-29T12:00:00.000Z'),
        new Date('2020-02-29T08:00:00.000Z'),
        new Date('2024-12-30T16:30:00.000Z'),
        new Date('2026-12-20T20:00:00.000Z'),
        new Date('2026-01-04T17:00:00.000Z'),
      ];
      const weeks = ['2026-W01', '2026-W53', '2024-W53', '2025-W53', '2026-W00', '2026-W54', 'bad', '2026-12-07', '2026-W1'];
      return {
        isoWeeks: dates.map((date) => m.getCurrentIsoWeek(date)),
        punchWeeks: dates.map((date) => m.getCurrentPunchIsoWeek(date)),
        mondayKeys: weeks.map((week) => [week, m.isoWeekToMondayKey(week)]),
        clock: [-10, 0, 59, 60, 3599, 3600, 86399, 90061, Number.NaN].map((s) => [s, m.formatClockDuration(s)]),
        readable: [-10, 0, 59, 60, 3600, 3661, 86399].map((s) => [s, m.formatReadableDuration(s)]),
      };
    },

    (m) => {
      const games = [
        { giftDraws: 2, weeklyPaidDrawsBaseLimit: 20, weeklyPaidDrawsLimit: 25, weeklyPaidDrawsUsed: 3 },
        { giftDraws: 0 },
        { giftDraws: 1, weeklyPaidDrawsBaseLimit: 20, weeklyPaidDrawsLimit: 30, weeklyPaidDrawsUsed: 25, weeklyPaidDrawsOvertimeBonus: 2, weeklyPaidDrawsCardBonus: 3 },
        { giftDraws: 5, weeklyPaidDrawsLimit: 20, weeklyPaidDrawsUsed: 0 },
        { giftDraws: 0, weeklyPaidDrawsBaseLimit: 20, weeklyPaidDrawsLimit: 18, weeklyPaidDrawsUsed: 0 },
      ];
      const stats = [
        null,
        { recordedDurationSeconds: 3600, manualAdjustmentSeconds: -600, totalDurationSeconds: 8400, targetDurationSeconds: 100800 },
        { recordedDurationSeconds: 0, manualAdjustmentSeconds: 0, totalDurationSeconds: 0 },
        { recordedDurationSeconds: 100, manualAdjustmentSeconds: undefined },
        { recordedDurationSeconds: undefined, manualAdjustmentSeconds: 10 },
      ];
      return {
        extra: games.map((game) => m.remainingExtraDraws(game)),
        focus: stats.map((item) => [item ? m.weeklyFocusSeconds(item, 120) : null, m.weeklyFocusSeconds(item, 0)]),
      };
    },

    (m) => {
      const attendance = [
        { isCheckedIn: true, checkedInAt: '2026-12-20T01:00:00.000Z', activeSessionId: 's1', currentSessionSeconds: 120, todayDurationSeconds: 3600 },
        { isCheckedIn: true, checkedInAt: '2026-12-20T01:00:00.000Z', activeSessionId: 's1', currentSessionSeconds: 120, todayDurationSeconds: 3600, sessionSampledAt: 1000 },
        { isCheckedIn: true, checkedInAt: '2026-12-20T03:59:55.000Z', activeSessionId: null, todayDurationSeconds: 0, weekTargetSeconds: 2000 },
        { isCheckedIn: false, checkedInAt: '2026-12-20T01:00:00.000Z', todayDurationSeconds: 100 },
        null,
      ];
      const weekly = [
        null,
        { recordedDurationSeconds: 200, manualAdjustmentSeconds: 10, targetDurationSeconds: 3600, totalDurationSeconds: 210 },
        { recordedDurationSeconds: 200, targetDurationSeconds: 100800 },
      ];
      const anchored = [];
      for (const next of attendance) {
        if (!next) continue;
        for (const prev of attendance) {
          anchored.push(m.anchorSessionClock(next, prev, 1797739200000));
        }
      }
      const summary = [];
      for (const current of attendance) {
        for (const stats of weekly) {
          summary.push(m.punchClockSummary(current, stats, 1797739200000));
          summary.push(m.punchClockSummary(current, stats, 1000));
        }
      }
      return { anchored, summary };
    },

    (m) => {
      const members = [
        { id: 'u1', displayName: 'Alice', realName: '爱丽丝', username: 'alice', studentId: 'S1', enrollYear: 2024, roleVerified: true },
        { id: 'u2', displayName: 'Bob', realName: '', username: 'bob', studentId: '', enrollYear: null, roleVerified: true },
        { id: 'u3', displayName: '', realName: '  Carol  ', username: 'carol', studentId: '', enrollYear: 2023, roleVerified: true },
        { id: 'u4', displayName: '', realName: '', username: 'dave', studentId: '', enrollYear: null, roleVerified: true },
        { id: 'u5', displayName: '', realName: '', username: '', studentId: '', enrollYear: null, roleVerified: true },
      ];
      const data = {
        week: '2026-W51',
        items: [
          {
            id: 'u1', displayName: 'Alice', realName: '爱丽丝', username: 'alice', studentId: 'S1', enrollYear: 2024,
            sessionsCount: 3, recordedDurationSeconds: 7200, entertainmentSeconds: 300, cardEntertainmentSeconds: 120,
            tradeMinutes: 0, manualAdjustmentSeconds: -60, totalDurationSeconds: 7140, assessmentComplete: true,
            isAssessmentRequired: true, assessmentStatus: '达标',
          },
          {
            id: 'u2', displayName: '=cmd', realName: 'Bob, Jr', username: '@bob', studentId: '"S2"', enrollYear: null,
            sessionsCount: 0, recordedDurationSeconds: 0, entertainmentSeconds: 0, cardEntertainmentSeconds: 0,
            tradeMinutes: 0, manualAdjustmentSeconds: 0, totalDurationSeconds: 0, assessmentComplete: false,
            isAssessmentRequired: false, assessmentStatus: '',
          },
        ],
      };
      const csvs = [
        'userId,date,seconds\nu1,2026-12-20,3600\nu2,2026-12-20,60\n',
        '\ufeffuserId,date,seconds\nu1,2026-12-20,3600\n',
        'displayName,date,seconds\nAlice,2026-12-20,3600\n',
        '',
        'foo,bar\n1,2\n',
        '\ufeffdisplayName,userId\nAlice,u1\n',
      ];
      return {
        adjustments: [-120, -60, -1, 0, 1, 59, 60, 3660].map((s) => [s, m.formatAdminAdjustment(s)]),
        ranges: [
          [null, null],
          ['2026-12-20T01:00:00.000Z', '2026-12-20T02:00:00.000Z'],
          ['2026-12-20T01:00:00.000Z', null],
          ['2026-12-20T01:00:00.000Z', '2026-12-20T01:00:00.000Z'],
          ['2026-12-19T16:30:00.000Z', '2026-12-19T17:05:00.000Z'],
          ['invalid', '2026-12-20T02:00:00.000Z'],
          ['invalid', 'also-invalid'],
        ].map(([a, b]) => [a, b, m.formatAdminTimeRange(a, b)]),
        names: [
          { realName: ' 张三 ', displayName: '昵称', username: 'zs' },
          { displayName: '昵称', username: 'zs' },
          { username: 'zs' },
          {},
          { realName: '  ', displayName: '  ', username: ' ' },
          { realName: 1, displayName: 2, username: 3 },
        ].map((member) => m.formatMemberDisplayName(member)),
        csv: m.buildAdminWeeklyDurationsCsv(data),
        enrichment: csvs.map((csv) => ({
          needed: m.needsAttendanceCsvMemberEnrichment(csv),
          enriched: m.enrichAttendanceExportCsv(csv, members),
        })),
      };
    },
  ];
}

function runScenario(mod: any): StepOutcome[] {
  const outcomes: StepOutcome[] = [];
  for (const step of createSteps()) {
    outcomes.push(captureStep(() => normalizeValue(step(mod))));
  }
  return outcomes;
}

describe('差分：shared/punch 固定特征场景', () => {
  it('周次、称号升阶、考勤汇总与 CSV 格式化与旧实现一致', async () => {
    const legacy = await import('./legacy/punchShared.legacy');
    const current = await import('../../src/shared/punch');
    const legacyRun = runScenario(legacy);
    const currentRun = runScenario(current);
    assertSameValue(legacyRun, currentRun, 'shared/punch 固定场景输出');
  });
});
