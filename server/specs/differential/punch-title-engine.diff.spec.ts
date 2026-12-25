import { describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import type { BusyScheduleSnapshot } from '../../src/modules/calendar/entities/member-busy-snapshot.entity.js';
import { TITLE_CATALOG } from '../../src/modules/punch/punch-title-catalog.js';
import * as current from '../../src/modules/punch/punch-title-engine.js';
import { assertSameValue } from './harness.js';
import * as legacySnapshot from './legacy/punch-title-engine.legacy.js';

/**
 * 差分测试（Differential Testing）：punch-title-engine 旧实现 vs 当前实现。
 *
 * 基准 commit：24707b1（scripts/materialize-legacy.mjs 生成 legacy 快照）。
 * 拆分完成后删除 legacy 快照，并把这里沉淀的属性测试保留为长期回归。
 */
const legacy = legacySnapshot as unknown as typeof current;

const IDS = ['u1', 'u2', 'u3', 'u4'] as const;
const TITLE_IDS = TITLE_CATALOG.map((title) => title.id);
const FIXED_NOW = Date.parse('2026-11-25T10:00:00+08:00');
const FIXED_WEEK = current.shanghaiWeekKeyOfMs(FIXED_NOW);
const FIXED_DAY = (offset: number): string => current.addShanghaiDays(FIXED_WEEK, offset);
const FIXED_AT = (dayKey: string, hour: number, minute = 0): number =>
  current.shanghaiDayStartMs(dayKey, hour, minute);

const MORNING_SCHEDULE: BusyScheduleSnapshot = {
  scheduleName: '2026秋测试课表',
  startDate: '2026-09-07',
  totalWeeks: 20,
  weekStartDay: 1,
  slots: [
    { section: 1, startTime: '08:00', endTime: '08:45' },
    { section: 2, startTime: '08:50', endTime: '09:35' },
    { section: 3, startTime: '09:50', endTime: '10:35' },
    { section: 4, startTime: '10:40', endTime: '11:25' },
  ],
  courses: [
    {
      id: 'c1',
      name: '高等数学',
      color: '#4F8EF7',
      meetings: [1, 2, 3, 4, 5].map((dow) => ({
        id: `m-${dow}`,
        dayOfWeek: dow,
        startSection: 1,
        endSection: 2,
        weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
        location: '明理楼 A101',
        teacher: '张老师',
      })),
    },
  ],
};

const EVENING_SCHEDULE: BusyScheduleSnapshot = {
  scheduleName: '2026秋周日起始课表',
  startDate: '2026-09-06',
  totalWeeks: 20,
  weekStartDay: 7,
  slots: [
    { section: 1, startTime: '19:00', endTime: '19:45' },
    { section: 2, startTime: '19:55', endTime: '20:40' },
    { section: 3, startTime: '20:50', endTime: '21:35' },
  ],
  courses: [
    {
      id: 'c1',
      name: '操作系统',
      color: '#123456',
      meetings: [
        {
          id: 'm1',
          dayOfWeek: 7,
          startSection: 1,
          endSection: 3,
          weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
          location: 'A101',
          teacher: '王老师',
        },
        {
          id: 'm2',
          dayOfWeek: 3,
          startSection: 1,
          endSection: 2,
          weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
          location: 'B202',
          teacher: '李老师',
        },
      ],
    },
    {
      id: 'c2',
      name: '重叠实验课',
      color: '#654321',
      meetings: [
        {
          id: 'm3',
          dayOfWeek: 3,
          startSection: 2,
          endSection: 3,
          weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
          location: 'C303',
          teacher: '赵老师',
        },
      ],
    },
  ],
};

const INVALID_SCHEDULE: BusyScheduleSnapshot = {
  scheduleName: '异常课表',
  startDate: 'bad-date',
  totalWeeks: 0,
  weekStartDay: 1,
  slots: [
    { section: 1, startTime: '99:99', endTime: 'bad' },
    { section: 2, startTime: '8:05', endTime: '9:00' },
  ],
  courses: [
    {
      id: 'c1',
      name: '异常课程',
      color: '#000000',
      meetings: [
        {
          id: 'm1',
          dayOfWeek: 1,
          startSection: 1,
          endSection: 2,
          weeks: [1, 2],
          location: '',
          teacher: '',
        },
      ],
    },
  ],
};

type TitleScenario = {
  nowMs: number;
  members: Array<{
    id: string;
    enrollYear: number;
    createdAtMs?: number;
    equippedTitleId?: string | null;
    persistentTitleIds?: string[];
    hiddenTitleIds?: string[];
    githubUsername?: string | null;
    discoveredCardCount?: number;
    scheduleMode?: 'none' | 'morning' | 'evening' | 'invalid';
  }>;
  sessions: Array<{
    userId: string;
    checkInMs: number;
    checkOutMs?: number;
    durationSeconds?: number;
    status: 'active' | 'completed' | 'invalidated';
  }>;
  manualAdjustments?: Array<[userId: string, weekKey: string, seconds: number]>;
  entertainment?: Array<[userId: string, weekKey: string, seconds: number]>;
  interactions?: Array<{
    actorId: string;
    targetId: string;
    polarity: 'positive' | 'negative';
    atMs: number;
    applied?: boolean;
  }>;
  gamble?: Array<{ userId: string; atMs: number; won: boolean }>;
  angelDevil?: Array<{
    userId: string;
    receiptKey: string;
    kind: 'angel' | 'devil';
    atMs: number;
    affectedCount: number;
  }>;
  ssrPityUsers?: string[];
  ssrPityReceipts?: Array<{ userId: string; receiptKey: string }>;
  releaseContributors?: Array<{
    tagName: string;
    publishedAtMs: number;
    contributorLogins: string[];
  }>;
  totalCatalogCards?: number;
  existingAchievements?: Array<{ userId: string; titleId: string; key: string }>;
};

function buildInput(engine: typeof current, scenario: TitleScenario): current.EvaluateTeamTitlesInput {
  const members: current.TitleEngineMember[] = scenario.members.map((member) => ({
    id: member.id,
    enrollYear: member.enrollYear,
    ...(member.createdAtMs !== undefined ? { createdAt: new Date(member.createdAtMs) } : {}),
    ...(member.equippedTitleId !== undefined ? { equippedTitleId: member.equippedTitleId } : {}),
    ...(member.persistentTitleIds ? { persistentTitleIds: member.persistentTitleIds } : {}),
    ...(member.hiddenTitleIds ? { hiddenTitleIds: member.hiddenTitleIds } : {}),
    ...(member.githubUsername !== undefined ? { githubUsername: member.githubUsername } : {}),
    ...(member.discoveredCardCount !== undefined ? { discoveredCardCount: member.discoveredCardCount } : {}),
    ...(member.scheduleMode
      ? {
          scheduleSnapshot:
            member.scheduleMode === 'morning'
              ? MORNING_SCHEDULE
              : member.scheduleMode === 'evening'
                ? EVENING_SCHEDULE
                : member.scheduleMode === 'invalid'
                  ? INVALID_SCHEDULE
                  : null,
        }
      : {}),
  }));

  const sessions: current.TitleEngineSession[] = scenario.sessions.map((session) => ({
    userId: session.userId,
    checkInAt: new Date(session.checkInMs),
    ...(session.checkOutMs !== undefined ? { checkOutAt: new Date(session.checkOutMs) } : {}),
    ...(session.durationSeconds !== undefined ? { durationSeconds: session.durationSeconds } : {}),
    status: session.status,
    weekKey: engine.shanghaiWeekKeyOfMs(session.checkInMs),
  }));

  const manualAdjustmentsByUserWeek = new Map<string, number>(
    (scenario.manualAdjustments ?? []).map(([userId, weekKey, seconds]) => [`${userId}:${weekKey}`, seconds]),
  );
  const entertainmentByUserWeek = new Map<string, number>(
    (scenario.entertainment ?? []).map(([userId, weekKey, seconds]) => [`${userId}:${weekKey}`, seconds]),
  );
  const gambleEventsByUser = new Map<string, current.TitleEngineGambleEvent[]>();
  for (const event of scenario.gamble ?? []) {
    const list = gambleEventsByUser.get(event.userId) ?? [];
    list.push({ atMs: event.atMs, won: event.won });
    gambleEventsByUser.set(event.userId, list);
  }
  const angelDevilEventsByUser = new Map<string, current.TitleEngineAngelDevilEvent[]>();
  for (const event of scenario.angelDevil ?? []) {
    const list = angelDevilEventsByUser.get(event.userId) ?? [];
    list.push({
      receiptKey: event.receiptKey,
      kind: event.kind,
      atMs: event.atMs,
      affectedCount: event.affectedCount,
    });
    angelDevilEventsByUser.set(event.userId, list);
  }
  const ssrPityReceiptKeysByUser = new Map<string, string[]>();
  for (const entry of scenario.ssrPityReceipts ?? []) {
    const list = ssrPityReceiptKeysByUser.get(entry.userId) ?? [];
    list.push(entry.receiptKey);
    ssrPityReceiptKeysByUser.set(entry.userId, list);
  }
  const existingAchievementKeysByUser = new Map<string, Map<string, Set<string>>>();
  for (const entry of scenario.existingAchievements ?? []) {
    const byTitle = existingAchievementKeysByUser.get(entry.userId) ?? new Map<string, Set<string>>();
    const keys = byTitle.get(entry.titleId) ?? new Set<string>();
    keys.add(entry.key);
    byTitle.set(entry.titleId, keys);
    existingAchievementKeysByUser.set(entry.userId, byTitle);
  }

  return {
    now: new Date(scenario.nowMs),
    members,
    sessions,
    manualAdjustmentsByUserWeek,
    entertainmentByUserWeek,
    currentWeekCardInteractions: (scenario.interactions ?? []).map((item) => ({
      actorId: item.actorId,
      targetId: item.targetId,
      polarity: item.polarity,
      atMs: item.atMs,
      ...(item.applied !== undefined ? { applied: item.applied } : {}),
    })),
    gambleEventsByUser,
    angelDevilEventsByUser,
    ssrPityUsers: new Set(scenario.ssrPityUsers ?? []),
    ssrPityReceiptKeysByUser,
    releaseContributors: (scenario.releaseContributors ?? []).map((item) => ({
      tagName: item.tagName,
      publishedAt: new Date(item.publishedAtMs),
      contributorLogins: item.contributorLogins,
    })),
    totalCatalogCards: scenario.totalCatalogCards,
    existingAchievementKeysByUser,
  };
}

function assertScenarioSame(scenario: TitleScenario): void {
  const legacyInput = buildInput(legacy, scenario);
  const currentInput = buildInput(current, scenario);
  let legacyResult: unknown;
  let currentResult: unknown;
  let legacyError: string | undefined;
  let currentError: string | undefined;
  try {
    legacyResult = legacy.evaluateTeamTitles(legacyInput);
  } catch (error) {
    legacyError = `${(error as Error).name}:${(error as Error).message}`;
  }
  try {
    currentResult = current.evaluateTeamTitles(currentInput);
  } catch (error) {
    currentError = `${(error as Error).name}:${(error as Error).message}`;
  }
  expect(currentError).toBe(legacyError);
  assertSameValue(legacyResult, currentResult, 'evaluateTeamTitles');
}

function richScenario(): TitleScenario {
  const d = FIXED_DAY;
  const sessions: TitleScenario['sessions'] = [
    // u1: 早起鸟 + 连续多天打卡
    { userId: 'u1', checkInMs: FIXED_AT(d(-1), 7, 10), checkOutMs: FIXED_AT(d(-1), 8, 10), durationSeconds: 3600, status: 'completed' },
    { userId: 'u1', checkInMs: FIXED_AT(d(0), 6, 30), checkOutMs: FIXED_AT(d(0), 7, 30), durationSeconds: 3600, status: 'completed' },
    { userId: 'u1', checkInMs: FIXED_AT(d(1), 7, 0), checkOutMs: FIXED_AT(d(1), 9, 0), durationSeconds: 2 * 3600, status: 'completed' },
    { userId: 'u1', checkInMs: FIXED_AT(d(2), 7, 30), checkOutMs: FIXED_AT(d(2), 9, 0), durationSeconds: 5400, status: 'completed' },
    // u2: 夜猫子 + 正常会话
    { userId: 'u2', checkInMs: FIXED_AT(d(-2), 22, 30), checkOutMs: FIXED_AT(d(-2), 23, 50), durationSeconds: 4800, status: 'completed' },
    { userId: 'u2', checkInMs: FIXED_AT(d(-1), 20, 0), checkOutMs: FIXED_AT(d(-1), 22, 0), durationSeconds: 7200, status: 'completed' },
    // u3: 进行中会话 + 无效会话
    { userId: 'u3', checkInMs: FIXED_NOW - 30 * 60 * 1000, status: 'active' },
    { userId: 'u3', checkInMs: FIXED_AT(d(-3), 10, 0), checkOutMs: FIXED_AT(d(-3), 11, 0), durationSeconds: 3600, status: 'invalidated' },
    // u4: 跨周历史会话
    { userId: 'u4', checkInMs: FIXED_AT(d(-8), 9, 0), checkOutMs: FIXED_AT(d(-8), 12, 0), durationSeconds: 3 * 3600, status: 'completed' },
    { userId: 'u4', checkInMs: FIXED_AT(d(-15), 9, 0), checkOutMs: FIXED_AT(d(-15), 13, 0), durationSeconds: 4 * 3600, status: 'completed' },
  ];

  return {
    nowMs: FIXED_NOW,
    members: [
      {
        id: 'u1',
        enrollYear: 2025,
        createdAtMs: FIXED_AT('2026-09-01', 9),
        githubUsername: 'alice',
        discoveredCardCount: 12,
        persistentTitleIds: [TITLE_IDS[0]!],
        hiddenTitleIds: [TITLE_IDS[1]!],
        equippedTitleId: TITLE_IDS[0]!,
        scheduleMode: 'morning',
      },
      {
        id: 'u2',
        enrollYear: 2025,
        createdAtMs: FIXED_AT('2026-09-02', 9),
        githubUsername: 'bob',
        discoveredCardCount: 5,
        scheduleMode: 'none',
      },
      {
        id: 'u3',
        enrollYear: 2024,
        createdAtMs: FIXED_AT('2025-09-01', 9),
        githubUsername: 'charlie',
        discoveredCardCount: 27,
        persistentTitleIds: [TITLE_IDS[2]!, TITLE_IDS[3]!],
      },
      {
        id: 'u4',
        enrollYear: 2024,
        createdAtMs: FIXED_AT('2025-09-01', 9),
        githubUsername: null,
        discoveredCardCount: 0,
      },
    ],
    sessions,
    manualAdjustments: [
      ['u1', FIXED_WEEK, 3600],
      ['u2', FIXED_WEEK, -600],
      ['u3', current.addShanghaiDays(FIXED_WEEK, -7), 1800],
    ],
    entertainment: [
      ['u1', FIXED_WEEK, 7200],
      ['u2', current.addShanghaiDays(FIXED_WEEK, -7), 3600],
    ],
    interactions: [
      { actorId: 'u1', targetId: 'u2', polarity: 'positive', atMs: FIXED_AT(d(-1), 12), applied: true },
      { actorId: 'u2', targetId: 'u3', polarity: 'negative', atMs: FIXED_AT(d(-2), 12), applied: false },
      { actorId: 'u3', targetId: 'u1', polarity: 'negative', atMs: FIXED_AT(d(-1), 13), applied: true },
    ],
    gamble: [
      { userId: 'u1', atMs: FIXED_AT(d(-1), 12), won: true },
      { userId: 'u1', atMs: FIXED_AT(d(0), 12), won: false },
      { userId: 'u2', atMs: FIXED_AT(d(-2), 12), won: false },
      { userId: 'u2', atMs: FIXED_AT(d(-1), 12), won: false },
      { userId: 'u2', atMs: FIXED_AT(d(0), 12), won: true },
    ],
    angelDevil: [
      { userId: 'u1', receiptKey: 'a1', kind: 'angel', atMs: FIXED_AT(d(-1), 12), affectedCount: 2 },
      { userId: 'u2', receiptKey: 'a2', kind: 'devil', atMs: FIXED_AT(d(-1), 12), affectedCount: 3 },
      { userId: 'u3', receiptKey: 'a3', kind: 'devil', atMs: FIXED_AT(d(-2), 12), affectedCount: 5 },
    ],
    ssrPityUsers: ['u3'],
    ssrPityReceipts: [
      { userId: 'u3', receiptKey: 'p1' },
      { userId: 'u3', receiptKey: 'p2' },
      { userId: 'u1', receiptKey: 'p3' },
    ],
    releaseContributors: [
      { tagName: 'v0.2.8', publishedAtMs: FIXED_AT(d(-21), 10), contributorLogins: ['alice', 'bob'] },
      { tagName: 'v0.2.9', publishedAtMs: FIXED_AT(d(-14), 10), contributorLogins: ['alice'] },
      { tagName: 'v0.2.10', publishedAtMs: FIXED_AT(d(-7), 10), contributorLogins: ['alice', 'charlie'] },
      { tagName: 'v0.2.11', publishedAtMs: FIXED_AT(d(0), 10), contributorLogins: ['alice'] },
    ],
    totalCatalogCards: 27,
    existingAchievements: [
      { userId: 'u1', titleId: TITLE_IDS[0]!, key: 'streak:2026-11-20' },
      { userId: 'u2', titleId: TITLE_IDS[1]!, key: 'other-key' },
    ],
  };
}

describe('差分：punch-title-engine 导出契约', () => {
  it('导出名称完全一致', () => {
    expect(Object.keys(current).sort()).toEqual(Object.keys(legacy).sort());
  });
});

describe('差分：punch-title-engine 固定特征场景', () => {
  it('空输入一致', () => {
    assertScenarioSame({ nowMs: FIXED_NOW, members: [], sessions: [] });
  });

  it('完整场景（多成员/多称号/课表/实时会话/跨周/历史事件）一致', () => {
    assertScenarioSame(richScenario());
  });

  it('会话有效时长 18000 秒边界与进行中会话边界一致', () => {
    const d = FIXED_DAY;
    const sessions: TitleScenario['sessions'] = [];
    // completed 会话：17999 / 18000 / 18001 秒边界
    for (const durationSeconds of [17999, 18000, 18001]) {
      sessions.push({
        userId: 'u1',
        checkInMs: FIXED_AT(d(-1), 7, 0),
        checkOutMs: FIXED_AT(d(-1), 7, 0) + durationSeconds * 1000,
        durationSeconds,
        status: 'completed',
      });
    }
    // active 会话：checkIn 距 now 恰好 17999 / 18000 / 18001 秒
    for (const [index, elapsedSeconds] of [17999, 18000, 18001].entries()) {
      sessions.push({
        userId: index === 0 ? 'u2' : index === 1 ? 'u3' : 'u4',
        checkInMs: FIXED_NOW - elapsedSeconds * 1000,
        status: 'active',
      });
    }
    assertScenarioSame({
      nowMs: FIXED_NOW,
      members: [
        { id: 'u1', enrollYear: 2025 },
        { id: 'u2', enrollYear: 2025 },
        { id: 'u3', enrollYear: 2024 },
        { id: 'u4', enrollYear: 2024 },
      ],
      sessions,
    });
  });
});

describe('差分：punch-title-engine 时间工具', () => {
  it('固定样本的所有时间工具输出一致', () => {
    const samples = [
      0,
      -1,
      1_000_000,
      Date.parse('1970-01-01T00:00:00Z'),
      Date.parse('2000-02-29T23:59:59+08:00'),
      Date.parse('2026-01-01T00:00:00+08:00'),
      Date.parse('2026-11-23T00:00:00+08:00'),
      Date.parse('2026-12-31T23:59:59+08:00'),
      Date.parse('2028-02-29T12:00:00Z'),
    ];
    for (const ms of samples) {
      assertSameValue(legacy.getShanghaiParts(ms), current.getShanghaiParts(ms), `getShanghaiParts(${ms})`);
      assertSameValue(legacy.shanghaiDayKeyOfMs(ms), current.shanghaiDayKeyOfMs(ms), `shanghaiDayKeyOfMs(${ms})`);
      assertSameValue(legacy.shanghaiWeekKeyOfMs(ms), current.shanghaiWeekKeyOfMs(ms), `shanghaiWeekKeyOfMs(${ms})`);
      assertSameValue(
        legacy.getTitleLookbackStartDate(new Date(ms)),
        current.getTitleLookbackStartDate(new Date(ms)),
        `getTitleLookbackStartDate(${ms})`,
      );
    }
    for (const dayKey of ['2026-01-01', '2026-02-28', '2026-11-23', '2028-02-29']) {
      for (const delta of [-400, -14, -1, 0, 1, 7, 400]) {
        assertSameValue(legacy.addShanghaiDays(dayKey, delta), current.addShanghaiDays(dayKey, delta), `addShanghaiDays(${dayKey},${delta})`);
      }
      for (const [hour, minute] of [[0, 0], [5, 30], [23, 59]]) {
        assertSameValue(
          legacy.shanghaiDayStartMs(dayKey, hour!, minute),
          current.shanghaiDayStartMs(dayKey, hour!, minute),
          `shanghaiDayStartMs(${dayKey},${hour},${minute})`,
        );
      }
    }
  });

  it('随机时间戳 / 日期运算属性一致', () => {
    fc.assert(
      fc.property(fc.integer({ min: -2208988800000, max: 4102444800000 }), (ms) => {
        assertSameValue(legacy.getShanghaiParts(ms), current.getShanghaiParts(ms), `getShanghaiParts(${ms})`);
        assertSameValue(legacy.shanghaiDayKeyOfMs(ms), current.shanghaiDayKeyOfMs(ms), `shanghaiDayKeyOfMs(${ms})`);
        assertSameValue(legacy.shanghaiWeekKeyOfMs(ms), current.shanghaiWeekKeyOfMs(ms), `shanghaiWeekKeyOfMs(${ms})`);
        assertSameValue(
          legacy.getTitleLookbackStartDate(new Date(ms)),
          current.getTitleLookbackStartDate(new Date(ms)),
          `getTitleLookbackStartDate(${ms})`,
        );
        return true;
      }),
      { numRuns: 150, seed: 20261220 },
    );
  });
});

describe('差分：punch-title-engine 纯函数工具', () => {
  it('extractNonOverlappingStreakKeys 结果一致（枚举固定日集合 + 随机日集合）', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.constantFrom(
            '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22',
            '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27',
            '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03',
          ),
          { maxLength: 14 },
        ),
        fc.integer({ min: 1, max: 5 }),
        fc.array(fc.constantFrom('streak:2026-11-20', 'streak:2026-11-23', 'streak:2026-11-30', 'unknown'), { maxLength: 4 }),
        (days, minLen, existingKeys) => {
          assertSameValue(
            legacy.extractNonOverlappingStreakKeys(new Set(days), minLen, new Set(existingKeys)),
            current.extractNonOverlappingStreakKeys(new Set(days), minLen, new Set(existingKeys)),
            'extractNonOverlappingStreakKeys',
          );
          return true;
        },
      ),
      { numRuns: 100, seed: 20261220 },
    );
  });

  it('hasConsecutiveReleaseContributions 结果一致', () => {
    const releaseArb = fc.record({
      tagName: fc.string({ minLength: 1, maxLength: 8 }),
      publishedAtMs: fc.integer({ min: FIXED_NOW - 60 * 86400000, max: FIXED_NOW }),
      contributorLogins: fc.array(fc.constantFrom('alice', 'bob', 'charlie'), { maxLength: 3 }),
    });
    fc.assert(
      fc.property(
        fc.array(releaseArb, { maxLength: 6 }),
        fc.option(fc.constantFrom('alice', 'bob', 'charlie'), { nil: null }),
        fc.integer({ min: 1, max: 4 }),
        (releases, username, requiredStreak) => {
          const input = releases.map((release) => ({
            tagName: release.tagName,
            publishedAt: new Date(release.publishedAtMs),
            contributorLogins: release.contributorLogins,
          }));
          assertSameValue(
            legacy.hasConsecutiveReleaseContributions(input, username, requiredStreak),
            current.hasConsecutiveReleaseContributions(input, username, requiredStreak),
            'hasConsecutiveReleaseContributions',
          );
          return true;
        },
      ),
      { numRuns: 100, seed: 20261220 },
    );
  });

  it('回执解析函数在随机输入下行为一致', () => {
    const receiptArb = fc.record({
      actorId: fc.option(fc.constantFrom('u1', 'u2'), { nil: undefined }),
      at: fc.option(fc.constantFrom('2026-11-25T10:00:00+08:00', 'invalid-date'), { nil: undefined }),
      result: fc.option(
        fc.dictionary(
          fc.constantFrom('action', 'actionCard', 'effects', 'ssrPity', 'kind', 'deltaSeconds', 'detail'),
          fc.oneof(fc.string({ maxLength: 8 }), fc.integer({ min: -100, max: 100 }), fc.boolean()),
          { maxKeys: 6 },
        ),
        { nil: null },
      ),
      gift: fc.option(
        fc.dictionary(fc.constantFrom('recipientId'), fc.string({ maxLength: 4 }), { maxKeys: 1 }),
        { nil: null },
      ),
      receiptKey: fc.constantFrom('rcpt-1', 'rcpt-2'),
    });
    fc.assert(
      fc.property(receiptArb, (receipt) => {
        const cardInput = receipt as unknown as Parameters<typeof current.extractCardInteractionsFromReceipt>[0];
        assertSameValue(
          legacy.extractCardInteractionsFromReceipt(cardInput),
          current.extractCardInteractionsFromReceipt(cardInput),
          'extractCardInteractionsFromReceipt',
        );
        assertSameValue(
          legacy.extractGambleEventFromReceipt(cardInput),
          current.extractGambleEventFromReceipt(cardInput),
          'extractGambleEventFromReceipt',
        );
        const angelDevilInput = receipt as unknown as Parameters<typeof current.extractAngelDevilEventFromReceipt>[0];
        assertSameValue(
          legacy.extractAngelDevilEventFromReceipt(angelDevilInput),
          current.extractAngelDevilEventFromReceipt(angelDevilInput),
          'extractAngelDevilEventFromReceipt',
        );
        assertSameValue(
          legacy.hasSsrPityInReceipt(cardInput),
          current.hasSsrPityInReceipt(cardInput),
          'hasSsrPityInReceipt',
        );
        return true;
      }),
      { numRuns: 120, seed: 20261220 },
    );
  });

  it('projectMemberTitleDisplay 随机状态结果一致', () => {
    const titleIdArb = fc.constantFrom(...TITLE_IDS);
    const statusArb = fc.record({
      unlocked: fc.boolean(),
      unlockCount: fc.option(fc.integer({ min: 0, max: 10 }), { nil: undefined }),
      progressText: fc.option(fc.string({ maxLength: 8 }), { nil: undefined }),
    });
    const statusesArb = fc.dictionary(titleIdArb, statusArb, { maxKeys: 12 });
    fc.assert(
      fc.property(
        statusesArb,
        fc.option(titleIdArb, { nil: null }),
        fc.array(titleIdArb, { maxLength: 5 }),
        (statuses, requestedEquip, hidden) => {
          assertSameValue(
            legacy.projectMemberTitleDisplay(statuses, requestedEquip, hidden),
            current.projectMemberTitleDisplay(statuses, requestedEquip, hidden),
            'projectMemberTitleDisplay',
          );
          return true;
        },
      ),
      { numRuns: 120, seed: 20261220 },
    );
  });
});

describe('差分：punch-title-engine 固定样本（回执解析 / 课表模式 / 全称号进度）', () => {
  it('回执解析固定样本覆盖全部解析分支且一致', () => {
    const at = '2026-11-25T10:00:00+08:00';
    const receipts: unknown[] = [
      { actorId: 'u1', at, gift: { recipientId: 'u2' }, result: null },
      { actorId: 'u1', at, gift: { recipientId: 'u1' }, result: null },
      {
        actorId: 'u1',
        at,
        result: {
          action: 'use',
          actionCard: { name: '复制卡' },
          copiedCard: { name: '天使卡' },
          effects: [
            { kind: 'judgement', target: { id: 'u2' }, outcome: 'applied' },
            { kind: 'time', target: { id: 'u2' }, deltaSeconds: 100, outcome: 'applied' },
            { kind: 'time', target: { id: 'u2' }, deltaSeconds: -100, outcome: 'blocked' },
            { kind: 'time', target: { id: 'u1' }, deltaSeconds: 100, outcome: 'applied' },
            { kind: 'time', target: { id: 'u2' }, deltaSeconds: 0, outcome: 'applied' },
          ],
        },
      },
      {
        actorId: 'u1',
        at,
        result: {
          action: 'use',
          actionCard: { name: '五谷丰登' },
          effects: [
            { kind: 'cards', target: { id: 'u2' }, outcome: 'applied' },
            { kind: 'cards', target: { id: 'u2' }, outcome: 'blocked' },
          ],
        },
      },
      {
        actorId: 'u1',
        at,
        result: {
          action: 'use',
          actionCard: { name: '顺手牵羊' },
          effects: [{ kind: 'time', target: { id: 'u2' }, deltaSeconds: -100, outcome: 'applied' }],
        },
      },
      {
        actorId: 'u1',
        at,
        result: {
          action: 'use',
          actionCard: { id: 'n-gamble', name: '我赌你的枪里没有子弹' },
          effects: [{ kind: 'judgement', detail: '自身判定幸运（30%）' }],
        },
      },
      {
        actorId: 'u1',
        at,
        result: {
          action: 'use',
          actionCard: { id: 'card-03' },
          effects: [{ kind: 'judgement', detail: '自身判定为不利结果（70%）' }],
        },
      },
      {
        actorId: 'u1',
        at,
        result: {
          action: 'use',
          actionCard: { id: 'n-gamble' },
          effects: [{ kind: 'time', deltaSeconds: 10 }],
        },
      },
      {
        actorId: 'u1',
        at,
        result: {
          action: 'use',
          actionCard: { id: 'n-gamble' },
          effects: [{ kind: 'time', deltaSeconds: -10 }],
        },
      },
      {
        actorId: 'u1',
        at,
        result: { action: 'use', actionCard: { id: 'n-gamble' }, effects: [] },
      },
      {
        actorId: 'u1',
        at,
        receiptKey: 'r1',
        result: {
          action: 'use',
          actionCard: { id: 'sr-angel' },
          effects: [
            { kind: 'time', outcome: 'applied', deltaSeconds: 10, target: { id: 'u2' } },
            { kind: 'time', outcome: 'blocked', deltaSeconds: 10, target: { id: 'u3' } },
            { kind: 'time', outcome: 'applied', deltaSeconds: 0, target: { id: 'u2' } },
          ],
        },
      },
      {
        actorId: 'u1',
        at,
        receiptKey: 'r2',
        result: {
          action: 'use',
          actionCard: { name: '万箭穿心' },
          effects: [
            { kind: 'time', outcome: 'applied', deltaSeconds: -10, actualTarget: { id: 'u2' }, target: { id: 'u3' } },
            { kind: 'time', outcome: 'applied', deltaSeconds: -10, target: { id: 'u1' } },
            { kind: 'time', outcome: 'blocked', deltaSeconds: -10, target: { id: 'u3' } },
            { kind: 'time', outcome: 'applied', deltaSeconds: 10, target: { id: 'u3' } },
          ],
        },
      },
      {
        actorId: 'u1',
        at,
        receiptKey: 'r3',
        result: {
          action: 'use',
          actionCard: { id: 'card-12' },
          copiedCard: { id: 'x' },
          effects: [{ kind: 'time', outcome: 'applied', deltaSeconds: 10, target: { id: 'u2' } }],
        },
      },
      {
        actorId: 'u1',
        at,
        receiptKey: 'r3b',
        result: {
          action: 'use',
          actionCard: { id: 'card-12' },
          effects: [{ kind: 'time', outcome: 'applied', deltaSeconds: 10, target: { id: 'u2' } }],
        },
      },
      {
        actorId: 'u1',
        at,
        receiptKey: 'r4',
        result: {
          action: 'use',
          actionCard: { id: 'card-21' },
          effects: [{ kind: 'time', outcome: 'applied', deltaSeconds: -10, target: { id: 'u2' } }],
        },
      },
      { actorId: 'u1', result: { action: 'draw', ssrPity: true } },
      { actorId: 'u1', result: { action: 'draw', ssrPity: false } },
      { actorId: 'u1', result: { action: 'use', ssrPity: true } },
      { actorId: 'u1', at: 'invalid-date', receiptKey: 'r5', result: { action: 'use' } },
    ];
    for (const receipt of receipts) {
      const label = JSON.stringify(receipt);
      assertSameValue(
        legacy.extractCardInteractionsFromReceipt(receipt as never),
        current.extractCardInteractionsFromReceipt(receipt as never),
        `cardInteractions ${label}`,
      );
      assertSameValue(
        legacy.extractGambleEventFromReceipt(receipt as never),
        current.extractGambleEventFromReceipt(receipt as never),
        `gamble ${label}`,
      );
      assertSameValue(
        legacy.extractAngelDevilEventFromReceipt(receipt as never),
        current.extractAngelDevilEventFromReceipt(receipt as never),
        `angelDevil ${label}`,
      );
      assertSameValue(
        legacy.hasSsrPityInReceipt(receipt as never),
        current.hasSsrPityInReceipt(receipt as never),
        `ssrPity ${label}`,
      );
    }
  });

  it('周日起始课表 / 重叠课程 / 异常课表快照的称号评估一致', () => {
    const d = FIXED_DAY;
    const sessions: TitleScenario['sessions'] = [];
    // u2: 早八早鸟 + 早课期间打卡
    for (let i = -20; i <= 0; i += 1) {
      sessions.push({
        userId: 'u2',
        checkInMs: FIXED_AT(d(i), 7, 30),
        checkOutMs: FIXED_AT(d(i), 9, 0),
        durationSeconds: 5400,
        status: 'completed',
      });
      sessions.push({
        userId: 'u2',
        checkInMs: FIXED_AT(d(i), 8, 10),
        checkOutMs: FIXED_AT(d(i), 8, 40),
        durationSeconds: 1800,
        status: 'completed',
      });
    }
    // u3: 晚间课程与晚归
    for (let i = -20; i <= 0; i += 1) {
      sessions.push({
        userId: 'u3',
        checkInMs: FIXED_AT(d(i), 19, 10),
        checkOutMs: FIXED_AT(d(i), 20, 30),
        durationSeconds: 4800,
        status: 'completed',
      });
      sessions.push({
        userId: 'u3',
        checkInMs: FIXED_AT(d(i), 21, 20),
        checkOutMs: FIXED_AT(d(i), 23, 40),
        durationSeconds: 8400,
        status: 'completed',
      });
    }
    // u1: 全天高强度打卡
    for (let i = -30; i <= 0; i += 1) {
      sessions.push({
        userId: 'u1',
        checkInMs: FIXED_AT(d(i), 6, 50),
        checkOutMs: FIXED_AT(d(i), 9, 0),
        durationSeconds: 7800,
        status: 'completed',
      });
      sessions.push({
        userId: 'u1',
        checkInMs: FIXED_AT(d(i), 10, 0),
        checkOutMs: FIXED_AT(d(i), 14, 30),
        durationSeconds: 16200,
        status: 'completed',
      });
      sessions.push({
        userId: 'u1',
        checkInMs: FIXED_AT(d(i), 18, 0),
        checkOutMs: FIXED_AT(d(i), 22, 0),
        durationSeconds: 14400,
        status: 'completed',
      });
    }
    // 边界会话：0 秒 / 刚好 18000 / 超过 18000
    sessions.push(
      { userId: 'u4', checkInMs: FIXED_AT(d(-1), 10, 0), checkOutMs: FIXED_AT(d(-1), 10, 0), durationSeconds: 0, status: 'completed' },
      { userId: 'u4', checkInMs: FIXED_AT(d(-1), 10, 0), checkOutMs: FIXED_AT(d(-1), 15, 0), durationSeconds: 18000, status: 'completed' },
      { userId: 'u4', checkInMs: FIXED_AT(d(-1), 10, 0), checkOutMs: FIXED_AT(d(-1), 16, 0), durationSeconds: 19000, status: 'completed' },
      { userId: 'u4', checkInMs: FIXED_NOW - 60000, status: 'active' },
    );
    const gamble: NonNullable<TitleScenario['gamble']> = [];
    for (let i = 0; i < 6; i += 1) {
      gamble.push({ userId: 'u1', atMs: FIXED_AT(d(-10 + i), 12), won: true });
      gamble.push({ userId: 'u2', atMs: FIXED_AT(d(-10 + i), 12), won: false });
    }
    const scenario: TitleScenario = {
      nowMs: FIXED_NOW,
      members: [
        {
          id: 'u1',
          enrollYear: 2025,
          createdAtMs: FIXED_AT('2026-09-01', 9),
          githubUsername: 'alice',
          discoveredCardCount: 27,
          scheduleMode: 'morning',
          persistentTitleIds: TITLE_IDS.slice(0, 3),
          hiddenTitleIds: TITLE_IDS.slice(3, 5),
          equippedTitleId: TITLE_IDS[0]!,
        },
        {
          id: 'u2',
          enrollYear: 2025,
          createdAtMs: FIXED_AT('2026-09-01', 9),
          githubUsername: 'bob',
          discoveredCardCount: 5,
          scheduleMode: 'morning',
        },
        {
          id: 'u3',
          enrollYear: 2024,
          createdAtMs: FIXED_AT('2025-09-01', 9),
          githubUsername: 'charlie',
          discoveredCardCount: 12,
          scheduleMode: 'evening',
        },
        {
          id: 'u4',
          enrollYear: 2024,
          createdAtMs: FIXED_AT('2025-09-01', 9),
          scheduleMode: 'invalid',
        },
      ],
      sessions,
      gamble,
      angelDevil: [
        { userId: 'u1', receiptKey: 'ag1', kind: 'angel', atMs: FIXED_AT(d(-1), 10), affectedCount: 2 },
        { userId: 'u1', receiptKey: 'dv1', kind: 'devil', atMs: FIXED_AT(d(-1), 15), affectedCount: 2 },
        { userId: 'u2', receiptKey: 'ag2', kind: 'angel', atMs: FIXED_AT(d(-5), 10), affectedCount: 2 },
        { userId: 'u2', receiptKey: 'dv2', kind: 'devil', atMs: FIXED_AT(d(-1), 10), affectedCount: 1 },
        { userId: 'u3', receiptKey: 'dv3', kind: 'devil', atMs: FIXED_AT(d(-2), 10), affectedCount: 3 },
      ],
      interactions: [
        { actorId: 'u1', targetId: 'u2', polarity: 'positive', atMs: FIXED_AT(d(-3), 10) },
        { actorId: 'u2', targetId: 'u1', polarity: 'negative', atMs: FIXED_AT(d(-2), 10), applied: true },
        { actorId: 'u3', targetId: 'u1', polarity: 'negative', atMs: FIXED_AT(d(-1), 10), applied: false },
      ],
      ssrPityUsers: ['u3'],
      ssrPityReceipts: ['p1', 'p2', 'p3', 'p4', 'p5'].map((receiptKey) => ({ userId: 'u3', receiptKey })),
      releaseContributors: [
        { tagName: 'v0.2.8', publishedAtMs: FIXED_AT(d(-21), 10), contributorLogins: ['alice', 'bob'] },
        { tagName: 'v0.2.9', publishedAtMs: FIXED_AT(d(-14), 10), contributorLogins: ['alice'] },
        { tagName: 'v0.2.10', publishedAtMs: FIXED_AT(d(-7), 10), contributorLogins: ['alice', 'charlie'] },
        { tagName: 'v0.2.11', publishedAtMs: FIXED_AT(d(0), 10), contributorLogins: ['alice'] },
      ],
      totalCatalogCards: 27,
    };
    assertScenarioSame(scenario);
  });
});

describe('差分：punch-title-engine 随机属性场景', () => {
  const idArb = fc.constantFrom(...IDS);
  const titleIdArb = fc.constantFrom(...TITLE_IDS);
  const nowMsArb = fc.integer({
    min: Date.parse('2026-11-01T00:00:00+08:00'),
    max: Date.parse('2026-12-20T23:59:59+08:00'),
  });
  const dayOffsetMs = fc.integer({ min: -45 * 86400000, max: 3600000 });

  const memberArb = fc.record({
    id: idArb,
    enrollYear: fc.constantFrom(2024, 2025, 2026),
    createdAtOffsetMs: fc.option(fc.integer({ min: -400 * 86400000, max: 0 }), { nil: undefined }),
    equippedTitleId: fc.option(titleIdArb, { nil: null }),
    persistentTitleIds: fc.array(titleIdArb, { maxLength: 4 }),
    hiddenTitleIds: fc.array(titleIdArb, { maxLength: 3 }),
    githubUsername: fc.option(fc.constantFrom('alice', 'bob', 'charlie'), { nil: null }),
    discoveredCardCount: fc.integer({ min: 0, max: 27 }),
    scheduleMode: fc.constantFrom('none' as const, 'morning' as const, 'evening' as const, 'invalid' as const),
  });

  const sessionArb = fc.record({
    userId: idArb,
    checkInOffsetMs: dayOffsetMs,
    checkOutOffsetMs: fc.option(fc.integer({ min: 0, max: 6 * 3600000 }), { nil: undefined }),
    durationSeconds: fc.option(fc.integer({ min: 0, max: 22000 }), { nil: undefined }),
    status: fc.constantFrom('active' as const, 'completed' as const, 'invalidated' as const),
  });

  const rawScenarioArb = fc.record({
    nowMs: nowMsArb,
    members: fc.uniqueArray(memberArb, { maxLength: 4, selector: (member) => member.id }),
    sessions: fc.array(sessionArb, { maxLength: 14 }),
    manual: fc.array(
      fc.record({ userId: idArb, weekOffset: fc.integer({ min: -2, max: 0 }), seconds: fc.integer({ min: -7200, max: 14400 }) }),
      { maxLength: 4 },
    ),
    entertainment: fc.array(
      fc.record({ userId: idArb, weekOffset: fc.integer({ min: -2, max: 0 }), seconds: fc.integer({ min: 0, max: 14400 }) }),
      { maxLength: 4 },
    ),
    interactions: fc.array(
      fc.record({
        actorId: idArb,
        targetId: idArb,
        polarity: fc.constantFrom('positive' as const, 'negative' as const),
        offsetMs: dayOffsetMs,
        applied: fc.option(fc.boolean(), { nil: undefined }),
      }),
      { maxLength: 6 },
    ),
    gamble: fc.array(
      fc.record({ userId: idArb, offsetMs: dayOffsetMs, won: fc.boolean() }),
      { maxLength: 6 },
    ),
    angelDevil: fc.array(
      fc.record({
        userId: idArb,
        receiptKey: fc.string({ minLength: 1, maxLength: 6 }),
        kind: fc.constantFrom('angel' as const, 'devil' as const),
        offsetMs: dayOffsetMs,
        affectedCount: fc.integer({ min: 0, max: 10 }),
      }),
      { maxLength: 4 },
    ),
    ssrPityUsers: fc.array(idArb, { maxLength: 4 }),
    ssrPityReceipts: fc.array(
      fc.record({ userId: idArb, receiptKey: fc.string({ minLength: 1, maxLength: 6 }) }),
      { maxLength: 4 },
    ),
    releaseContributors: fc.array(
      fc.record({
        tagName: fc.string({ minLength: 1, maxLength: 8 }),
        publishedAtOffsetMs: fc.integer({ min: -90 * 86400000, max: 0 }),
        contributorLogins: fc.array(fc.constantFrom('alice', 'bob', 'charlie'), { maxLength: 3 }),
      }),
      { maxLength: 4 },
    ),
    totalCatalogCards: fc.constantFrom(21, 27, 29),
    existingAchievements: fc.array(
      fc.record({
        userId: idArb,
        titleId: titleIdArb,
        key: fc.constantFrom('streak:2026-11-20', 'streak:2026-11-23', 'other-key'),
      }),
      { maxLength: 4 },
    ),
  });

  const scenarioArb: fc.Arbitrary<TitleScenario> = rawScenarioArb.map((raw) => {
    const currentWeek = current.shanghaiWeekKeyOfMs(raw.nowMs);
    return {
      nowMs: raw.nowMs,
      members: raw.members.map((member) => ({
        id: member.id,
        enrollYear: member.enrollYear,
        ...(member.createdAtOffsetMs !== undefined
          ? { createdAtMs: raw.nowMs + member.createdAtOffsetMs }
          : {}),
        ...(member.equippedTitleId !== undefined ? { equippedTitleId: member.equippedTitleId } : {}),
        persistentTitleIds: member.persistentTitleIds,
        hiddenTitleIds: member.hiddenTitleIds,
        ...(member.githubUsername !== undefined ? { githubUsername: member.githubUsername } : {}),
        discoveredCardCount: member.discoveredCardCount,
        scheduleMode: member.scheduleMode,
      })),
      sessions: raw.sessions.map((session) => {
        const checkInMs = raw.nowMs + session.checkInOffsetMs;
        return {
          userId: session.userId,
          checkInMs,
          ...(session.checkOutOffsetMs !== undefined
            ? { checkOutMs: checkInMs + session.checkOutOffsetMs }
            : {}),
          ...(session.durationSeconds !== undefined ? { durationSeconds: session.durationSeconds } : {}),
          status: session.status,
        };
      }),
      manualAdjustments: raw.manual.map((item) => [
        item.userId,
        current.addShanghaiDays(currentWeek, item.weekOffset * 7),
        item.seconds,
      ]),
      entertainment: raw.entertainment.map((item) => [
        item.userId,
        current.addShanghaiDays(currentWeek, item.weekOffset * 7),
        item.seconds,
      ]),
      interactions: raw.interactions.map((item) => ({
        actorId: item.actorId,
        targetId: item.targetId,
        polarity: item.polarity,
        atMs: raw.nowMs + item.offsetMs,
        ...(item.applied !== undefined ? { applied: item.applied } : {}),
      })),
      gamble: raw.gamble.map((item) => ({
        userId: item.userId,
        atMs: raw.nowMs + item.offsetMs,
        won: item.won,
      })),
      angelDevil: raw.angelDevil.map((item) => ({
        userId: item.userId,
        receiptKey: item.receiptKey,
        kind: item.kind,
        atMs: raw.nowMs + item.offsetMs,
        affectedCount: item.affectedCount,
      })),
      ssrPityUsers: raw.ssrPityUsers,
      ssrPityReceipts: raw.ssrPityReceipts,
      releaseContributors: raw.releaseContributors.map((item) => ({
        tagName: item.tagName,
        publishedAtMs: raw.nowMs + item.publishedAtOffsetMs,
        contributorLogins: item.contributorLogins,
      })),
      totalCatalogCards: raw.totalCatalogCards,
      existingAchievements: raw.existingAchievements,
    };
  });

  it('随机生成 100 组团队称号评估输入结果完全一致', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        assertScenarioSame(scenario);
        return true;
      }),
      { numRuns: 100, seed: 20261220 },
    );
  });

  it('生成器覆盖自检：关键成员/会话/事件/称号桶均被随机场景命中', async () => {
    const scenarios = await fc.sample(scenarioArb, { numRuns: 120, seed: 20261220 });
    const scheduleModes = new Set<string>();
    const statuses = new Set<string>();
    const polarities = new Set<string>();
    const angelDevilKinds = new Set<string>();
    const gambleWins = new Set<boolean>();
    let interactionAppliedTrue = 0;
    let interactionAppliedFalse = 0;
    let hasSsrPityUser = 0;
    let unlockedTitles = 0;
    let hiddenTitles = 0;
    let equippedTitles = 0;
    let newlyUnlockedPersistent = 0;
    for (const scenario of scenarios) {
      for (const member of scenario.members) {
        if (member.scheduleMode) scheduleModes.add(member.scheduleMode);
      }
      for (const session of scenario.sessions) statuses.add(session.status);
      for (const interaction of scenario.interactions ?? []) {
        polarities.add(interaction.polarity);
        if (interaction.applied === true) interactionAppliedTrue += 1;
        if (interaction.applied === false) interactionAppliedFalse += 1;
      }
      for (const event of scenario.angelDevil ?? []) angelDevilKinds.add(event.kind);
      for (const event of scenario.gamble ?? []) gambleWins.add(event.won);
      if ((scenario.ssrPityUsers ?? []).length > 0) hasSsrPityUser += 1;
      const evaluation = current.evaluateTeamTitles(buildInput(current, scenario));
      for (const memberResult of evaluation.values()) {
        for (const item of memberResult.catalog) {
          if (item.unlocked) unlockedTitles += 1;
          if (item.hidden) hiddenTitles += 1;
          if (item.equipped) equippedTitles += 1;
        }
        if (memberResult.newlyUnlockedPersistentTitleIds.length > 0) newlyUnlockedPersistent += 1;
      }
    }
    expect([...scheduleModes].sort()).toEqual(['evening', 'invalid', 'morning', 'none']);
    expect([...statuses].sort()).toEqual(['active', 'completed', 'invalidated']);
    expect([...polarities].sort()).toEqual(['negative', 'positive']);
    expect([...angelDevilKinds].sort()).toEqual(['angel', 'devil']);
    expect([...gambleWins].sort()).toEqual([false, true]);
    expect(interactionAppliedTrue).toBeGreaterThan(0);
    expect(interactionAppliedFalse).toBeGreaterThan(0);
    expect(hasSsrPityUser).toBeGreaterThan(0);
    expect(unlockedTitles).toBeGreaterThan(0);
    expect(hiddenTitles).toBeGreaterThan(0);
    expect(equippedTitles).toBeGreaterThan(0);
    expect(newlyUnlockedPersistent).toBeGreaterThan(0);
  });
});
