import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'bun:test';
import * as fc from 'fast-check';
import { Database } from 'bun:sqlite';
import {
  DEFAULT_CN_HOLIDAY_SUBSCRIPTION_ID,
  DEFAULT_PERSONAL_CALENDAR_ID,
} from '../../src/shared/calendar';
import { buildOrbitSharePackage } from '../../src/shared/schedule';
import { convertHolidayCnDaysToEntries } from '../../src/shared/icsParser';
import {
  assertSameValue,
  captureStep,
  normalizeValue,
  type StepOutcome,
} from '../../server/specs/differential/harness';
import { VALID_MANIFEST } from '../helpers/miniappZip';
import { LocalDB as CurrentLocalDB } from '../../electron/storage/localDb';
import { LocalDB as LegacyLocalDB } from './legacy/localDb.legacy';
import capsulePolicyVector from '../../server/scripts/capsule/policy-vector.json';

/**
 * 差分测试（Differential Testing）：LocalDB 旧实现 vs 当前实现。
 *
 * 每个场景在各自独立的临时目录里创建数据库，使用完全相同的确定性时钟 /
 * PRNG / UUID 序列执行同一组操作，比较：
 * - 每一步的返回值或抛错（name + message）
 * - 最终 SQLite schema、user_version 与所有表的全量数据
 */
type AnyDb = any;
type Step = (db: AnyDb) => unknown;

const MANIFEST = JSON.parse(VALID_MANIFEST);
const SCOPE = 'campus:diff-user';
const SCOPE_B = 'campus:diff-other';

function withDeterminism<T>(seed: number, fn: () => T): T {
  const realNow = Date.now;
  const realRandom = Math.random;
  const realUuid = crypto.randomUUID;
  let clock = 1_800_000_000_000;
  let rng = (seed >>> 0) || 0x9e3779b9;
  let uuidCounter = 0;
  Date.now = () => clock++;
  Math.random = () => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    return rng / 4294967296;
  };
  (crypto as any).randomUUID = () => {
    uuidCounter += 1;
    const prefix = String(uuidCounter).padStart(12, '0');
    return `${prefix}-0000-4000-8000-000000000000`;
  };
  try {
    return fn();
  } finally {
    Date.now = realNow;
    Math.random = realRandom;
    (crypto as any).randomUUID = realUuid;
  }
}

function dumpDb(dir: string): unknown {
  const db = new Database(path.join(dir, 'orbit.db'));
  try {
    const version = (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
    const schema = db
      .query(
        "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
      )
      .all();
    const tables = (
      db
        .query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    const rows: Record<string, unknown[]> = {};
    for (const table of tables) {
      const tableRows = (db.query(`SELECT * FROM "${table}"`).all() as Array<Record<string, unknown>>)
        .map((row) => normalizeValue(row))
        .sort((a, b) => {
          const sa = JSON.stringify(a);
          const sb = JSON.stringify(b);
          return sa < sb ? -1 : sa > sb ? 1 : 0;
        });
      rows[table] = tableRows;
    }
    return { version, schema, rows };
  } finally {
    db.close();
  }
}

type ScenarioRun = {
  outcomes: StepOutcome[];
  dump: unknown;
  meta: { engine: string; persistent: boolean };
};

function runSteps(Engine: new (dir: string) => AnyDb, seed: number, steps: Step[]): ScenarioRun {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-localdb-diff-'));
  try {
    const run = withDeterminism(seed, () => {
      const db = new Engine(dir);
      const outcomes: StepOutcome[] = [];
      let meta: { engine: string; persistent: boolean };
      try {
        let stepIndex = 0;
        for (const step of steps) {
          if (process.env.DEBUG_LOCALDB) console.error('step', stepIndex, step.toString().slice(0, 60));
          outcomes.push(captureStep(() => step(db)));
          stepIndex += 1;
        }
        meta = { engine: db.engine, persistent: db.isPersistent() };
      } finally {
        db.close();
      }
      return { outcomes, meta };
    });
    const dump = dumpDb(dir);
    return { outcomes: run.outcomes, meta: run.meta, dump };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function assertScenarioSame(seed: number, steps: Step[]): void {
  const legacyRun = runSteps(LegacyLocalDB as unknown as new (dir: string) => AnyDb, seed, steps);
  const currentRun = runSteps(CurrentLocalDB as unknown as new (dir: string) => AnyDb, seed, steps);
  assertSameValue(legacyRun.outcomes, currentRun.outcomes, 'LocalDB 每步结果');
  assertSameValue(legacyRun.meta, currentRun.meta, 'LocalDB engine/persistent');
  assertSameValue(legacyRun.dump, currentRun.dump, 'LocalDB 数据库状态 (schema + rows)');
}

const sampleEntries = [
  {
    uid: 'uid-1',
    title: '国庆节',
    description: '放假',
    location: '',
    allDay: true,
    startDate: '2026-10-01',
    endDate: '2026-10-03',
    startTime: '00:00',
    endTime: '00:00',
    badge: 'off' as const,
  },
  {
    uid: 'uid-2',
    title: '补班',
    description: '',
    location: '教学楼',
    allDay: false,
    startDate: '2026-10-10',
    endDate: '2026-10-10',
    startTime: '09:00',
    endTime: '17:00',
    badge: 'work' as const,
  },
  {
    uid: 'uid-3',
    title: '实验室组会',
    description: '周会',
    location: 'B202',
    allDay: false,
    startDate: '2026-11-27',
    endDate: '2026-11-27',
    startTime: '19:00',
    endTime: '21:00',
    badge: null,
  },
];

const swpuCourse = {
  name: '计算机网络基础',
  courseCode: '5621571035',
  credit: 3.5,
  category: '必修',
  color: '#4F8EF7',
  note: '',
  meetings: [
    {
      teacher: '何中越',
      location: '思学楼C308',
      campus: '成都校区',
      dayOfWeek: 5,
      startSection: 3,
      endSection: 5,
      weeks: [13],
      weeksText: '13周',
      isAdjusted: false,
      source: 'swpu_wisedu',
    },
  ],
};

const swpuImportInput = {
  mode: 'create',
  scheduleName: '西南石油大学 · 2026秋',
  termCode: '2026-2027-1',
  startDate: '2026-08-31',
  totalWeeks: 20,
  holidays: ['2026-10-01'],
  courses: [swpuCourse],
};

function fixedSteps(): Step[] {
  return [
    (db) => db.engine,
    (db) => db.isPersistent(),
    // ---- cache / drafts / doc recents ----
    (db) => db.getCache(SCOPE, 'missing'),
    (db) => db.setCache(SCOPE, 'punch:state', { a: 1, b: [true, 'x'], c: null }),
    (db) => db.getCache(SCOPE, 'punch:state'),
    (db) => db.setCache(SCOPE_B, 'punch:state', { a: 2 }),
    (db) => db.getCache(SCOPE_B, 'punch:state'),
    (db) => db.getWeeklyDraft(SCOPE, '2026-W47'),
    (db) => db.saveWeeklyDraft(SCOPE, '2026-W47', 'draft v1'),
    (db) => db.saveWeeklyDraft(SCOPE, '2026-W47', 'draft v2'),
    (db) => db.getWeeklyDraft(SCOPE, '2026-W47'),
    (db) => db.recordDocVisit(SCOPE, 'https://doc.lecspace.top/wiki/AbC123xYz9', '新人入场手册'),
    (db) => db.recordDocVisit(SCOPE, 'https://doc.lecspace.top/wiki/D0cPage002', '校园生产部署指南'),
    (db) => db.recordDocVisit(SCOPE, 'https://doc.lecspace.top/wiki/D0cPage002', '校园生产部署指南 2'),
    (db) => db.listDocRecents(SCOPE),
    (db) => db.listDocRecents(SCOPE, '部署'),
    (db) => db.listDocRecents(SCOPE, 'D0cPage002'),
    (db) => db.listDocRecents(SCOPE, '', 1),
    // ---- mini app installed / prefs / kv ----
    (db) => db.listInstalledApps(),
    (db) => db.getInstalledApp('demo-game'),
    (db) =>
      db.upsertInstalledApp({
        appId: 'demo-game',
        version: '1.0.0',
        sha256: 'a'.repeat(64),
        sizeBytes: 1024,
        installDir: '/tmp/demo-game',
        manifest: MANIFEST,
        installedAt: 1000,
        lastOpenedAt: 2000,
      }),
    (db) => db.getInstalledApp('demo-game'),
    (db) => db.touchInstalledApp('demo-game'),
    (db) => db.listInstalledApps(),
    (db) =>
      db.upsertInstalledApp({
        appId: 'demo-game',
        version: '1.1.0',
        sha256: 'b'.repeat(64),
        sizeBytes: 2048,
        installDir: '/tmp/demo-game-2',
        manifest: { ...MANIFEST, version: '1.1.0' },
        installedAt: 3000,
        lastOpenedAt: 4000,
      }),
    (db) => db.listInstalledApps(),
    (db) => db.getAppPref(SCOPE, 'demo-game'),
    (db) => db.setAppPref(SCOPE, 'demo-game', { pinned: true, sidepanelWidth: 420 }),
    (db) => db.setAppPref(SCOPE, 'demo-game', { preferredMode: 'sidepanel', grantedScopes: ['window.overlay'] }),
    (db) => db.getAppPref(SCOPE, 'demo-game'),
    (db) => db.listAppPrefs(SCOPE),
    (db) => db.setMiniAppKv(SCOPE, 'demo-game', 'best-score', '999'),
    (db) => db.setMiniAppKv(SCOPE, 'demo-game', 'best-score', '1000'),
    (db) => db.setMiniAppKv(SCOPE, 'demo-game', 'second', '"x"'),
    (db) => db.getMiniAppKv(SCOPE, 'demo-game', 'best-score'),
    (db) => db.listMiniAppKvKeys(SCOPE, 'demo-game'),
    (db) => db.deleteMiniAppKv(SCOPE, 'demo-game', 'best-score'),
    (db) => db.getMiniAppKv(SCOPE, 'demo-game', 'best-score'),
    (db) => db.removeInstalledApp('demo-game'),
    (db) => db.listInstalledApps(),
    // ---- capsule ----
    () => {
      const vector = (capsulePolicyVector as any).samples[0];
      const scope = { environment: 'staging', channel: 'lec-doc' } as const;
      const { artifactId, filesSha256 } = vector.policy.target;
      const state = {
        ...scope,
        highestPolicySeq: 1,
        acceptedPolicy: vector.envelope,
        payloadSha256: vector.signedSha256,
        etag: '"一"',
        stagedArtifactId: artifactId,
        activeArtifactId: null,
        lastKnownGoodId: null,
        previousGoodId: null,
        pendingBoot: null,
        lastSuccessfulCheckAt: 1,
        lastPolicyChangedAt: 1,
        lastCheckError: null,
      };
      const empty = {
        ...state,
        highestPolicySeq: 0,
        acceptedPolicy: null,
        payloadSha256: null,
        etag: null,
        stagedArtifactId: null,
      };
      const record = {
        ...scope,
        artifactId,
        filesSha256,
        signedPolicy: vector.envelope,
        revision: 1,
        installedAt: 4,
        healthyAt: null,
        failedVersions: [],
        gcPending: false,
      };
      return { state, empty, record };
    },
    (db) => {
      const vector = (capsulePolicyVector as any).samples[0];
      const scope = { environment: 'staging', channel: 'lec-doc' } as const;
      const { artifactId, filesSha256 } = vector.policy.target;
      const state = {
        ...scope,
        highestPolicySeq: 1,
        acceptedPolicy: vector.envelope,
        payloadSha256: vector.signedSha256,
        etag: '"一"',
        stagedArtifactId: artifactId,
        activeArtifactId: null,
        lastKnownGoodId: null,
        previousGoodId: null,
        pendingBoot: null,
        lastSuccessfulCheckAt: 1,
        lastPolicyChangedAt: 1,
        lastCheckError: null,
      };
      const empty = {
        ...state,
        highestPolicySeq: 0,
        acceptedPolicy: null,
        payloadSha256: null,
        etag: null,
        stagedArtifactId: null,
      };
      const record = {
        ...scope,
        artifactId,
        filesSha256,
        signedPolicy: vector.envelope,
        revision: 1,
        installedAt: 4,
        healthyAt: null,
        failedVersions: [],
        gcPending: false,
      };
      const results: unknown[] = [];
      results.push(db.getCapsuleChannel(scope));
      db.saveCapsuleChannel(empty);
      results.push(db.getCapsuleChannel(scope));
      results.push(db.listCapsuleArtifacts(scope));
      results.push(captureStep(() => db.saveCapsuleChannel(state)));
      db.saveCapsuleChannel(state, [record]);
      results.push(db.getCapsuleChannel(scope));
      results.push(db.listCapsuleArtifacts(scope));
      results.push(captureStep(() => db.saveCapsuleChannel({ ...state, etag: null }, [{ ...record, artifactId: 'f'.repeat(64) }])));
      results.push(captureStep(() => db.saveCapsuleChannel(state, [], artifactId)));
      results.push(captureStep(() => db.saveCapsuleChannel({ ...state, environment: 'production' })));
      results.push(captureStep(() => db.saveCapsuleChannel(state, [{ ...record, revision: 2 }])));
      results.push(db.listCapsuleArtifacts({ environment: 'production', channel: 'lec-doc' }));
      return results;
    },
    // ---- schedule / timetable ----
    (db) => db.listTimetables(SCOPE),
    (db) => db.ensureDefaultTimetable(SCOPE),
    (db) => db.getTimetable(SCOPE, 'missing'),
    (db) => db.listTimetables(SCOPE),
    (db) => {
      const def = db.ensureDefaultTimetable(SCOPE);
      return db.getTimetable(SCOPE, def.id);
    },
    (db) =>
      db.saveTimetable(SCOPE, {
        name: '自定义作息',
        fixedDurationEnabled: false,
        defaultDurationMinutes: 50,
        slots: [
          { section: 2, startTime: '08:55', endTime: '09:40' },
          { section: 1, startTime: '08:00', endTime: '08:45' },
        ],
      }),
    (db) => db.listTimetables(SCOPE),
    (db) => db.createSchedule(SCOPE, { name: '课表 A', startDate: '2026-03-02', termCode: '2026-1' }),
    (db) => db.createSchedule(SCOPE, { name: '课表 B', startDate: '2026-03-02', setActive: false }),
    (db) => db.listSchedules(SCOPE),
    (db) => {
      const s = db.listSchedules(SCOPE)[0];
      return db.updateSchedule(SCOPE, { id: s.id, name: '课表 A（改）', totalWeeks: 18, weekStartDay: 7 });
    },
    (db) => db.updateSchedule(SCOPE, { id: 'missing-id', name: 'x' }),
    (db) => {
      const s = db.listSchedules(SCOPE)[1];
      return db.setActiveSchedule(SCOPE, s.id);
    },
    (db) => {
      const s = db.listSchedules(SCOPE)[0];
      return db.getScheduleDetail(SCOPE, s.id);
    },
    (db) => db.getScheduleDetail(SCOPE),
    (db) => {
      const s = db.listSchedules(SCOPE)[0];
      return db.upsertCourseWithMeetings(SCOPE, {
        scheduleId: s.id,
        name: '高数',
        color: '',
        meetings: [
          { dayOfWeek: 1, startSection: 1, endSection: 2, weeks: [1, 2] },
          { dayOfWeek: 3, startSection: 3, endSection: 4, weeks: [2] },
        ],
      });
    },
    (db) => {
      const s = db.listSchedules(SCOPE)[0];
      const detail = db.getScheduleDetail(SCOPE, s.id);
      const course = detail.courses[0];
      return db.upsertCourseWithMeetings(SCOPE, {
        courseId: course.id,
        scheduleId: s.id,
        name: '高数（改）',
        meetings: [{ id: course.meetings[0].id, dayOfWeek: 2, startSection: 5, endSection: 6, weeks: [1] }],
      });
    },
    (db) => {
      const s = db.listSchedules(SCOPE)[0];
      return db.upsertCourseWithMeetings(SCOPE, {
        scheduleId: s.id,
        name: '线代',
        meetings: [{ id: 'dup_meeting', dayOfWeek: 4, startSection: 1, endSection: 2, weeks: [1] }],
      });
    },
    (db) => {
      const s = db.listSchedules(SCOPE)[1];
      const detail = db.getScheduleDetail(SCOPE, db.listSchedules(SCOPE)[0].id);
      return captureStep(() =>
        db.upsertCourseWithMeetings(SCOPE, {
          courseId: detail.courses[0].id,
          scheduleId: s.id,
          name: '篡改',
          meetings: [],
        }),
      );
    },
    (db) => {
      const s = db.listSchedules(SCOPE)[0];
      const detail = db.getScheduleDetail(SCOPE, s.id);
      return db.deleteCourses(SCOPE, s.id, [detail.courses[0].id]);
    },
    (db) => db.applySwpuImport(SCOPE, swpuImportInput),
    (db) => db.listSchedules(SCOPE),
    (db) => {
      const detail = db.applySwpuImport(SCOPE_B, { ...swpuImportInput, scheduleName: '分享前课表' });
      const pkg = buildOrbitSharePackage(detail);
      return db.importSharePackage('campus:friend-user', pkg);
    },
    (db) => db.listSchedules('campus:friend-user'),
    (db) => {
      const s = db.listSchedules(SCOPE)[1];
      return db.applySwpuImport(SCOPE, {
        ...swpuImportInput,
        mode: 'replace',
        targetScheduleId: s.id,
        scheduleName: '替换后的课表',
        courses: [swpuCourse],
      });
    },
    (db) => {
      const s = db.listSchedules(SCOPE)[0];
      return db.clearScheduleCourses(SCOPE, s.id);
    },
    (db) => db.getScheduleDetail(SCOPE),
    (db) => {
      const s = db.listSchedules(SCOPE)[0];
      db.deleteSchedule(SCOPE, s.id);
      return db.listSchedules(SCOPE);
    },
    // ---- calendar ----
    (db) => db.getCalendarSnapshot(SCOPE),
    (db) => db.listCalendarCategories(SCOPE),
    (db) => db.ensureDefaultCalendarCategories(SCOPE),
    (db) => db.saveCalendarCategory(SCOPE, { name: '竞赛项目', color: '#EF4444' }),
    (db) => db.saveCalendarCategory(SCOPE, { name: '临时分类' }),
    (db) => {
      const cats = db.listCalendarCategories(SCOPE);
      const custom = cats.find((c: any) => c.name === '竞赛项目');
      return db.saveCalendarCategory(SCOPE, { id: custom.id, name: '竞赛项目 2', visible: false });
    },
    (db) => {
      const cats = db.listCalendarCategories(SCOPE);
      const custom = cats.find((c: any) => c.name === '临时分类');
      return db.setCalendarCategoryVisible(SCOPE, custom.id, false);
    },
    (db) => {
      const cats = db.listCalendarCategories(SCOPE);
      const custom = cats.find((c: any) => c.name === '临时分类');
      return db.deleteCalendarCategory(SCOPE, custom.id);
    },
    (db) => db.deleteCalendarCategory(SCOPE, DEFAULT_PERSONAL_CALENDAR_ID),
    (db) => {
      const cats = db.listCalendarCategories(SCOPE);
      const custom = cats.find((c: any) => c.name.startsWith('竞赛项目'));
      return db.upsertCalendarEvent(SCOPE, {
        calendarId: custom.id,
        title: '蓝桥杯校内模拟赛',
        description: '模拟赛',
        location: 'B202',
        startDate: '2026-11-27',
        endDate: '2026-11-28',
        startTime: '14:00',
        endTime: '17:00',
        reminderMinutes: 15,
      });
    },
    (db) => db.upsertCalendarEvent(SCOPE, { title: '全天事件', startDate: '2026-11-30' }),
    (db) => {
      const ev = db.listCalendarEvents(SCOPE)[0];
      return db.upsertCalendarEvent(SCOPE, { id: ev.id, title: '改期事件', startDate: '2026-11-29', endDate: '2026-11-29' });
    },
    (db) => db.listCalendarEvents(SCOPE),
    (db) => {
      const ev = db.listCalendarEvents(SCOPE)[0];
      db.deleteCalendarEvent(SCOPE, ev.id);
      return db.listCalendarEvents(SCOPE);
    },
    (db) => db.listCalendarTasks(SCOPE),
    (db) => db.upsertCalendarTask(SCOPE, { title: '交实验报告', dueDate: '2026-11-27', dueTime: '20:00', priority: 'high', reminderMinutes: 15 }),
    (db) => db.upsertCalendarTask(SCOPE, { title: '无截止任务' }),
    (db) => {
      const task = db.listCalendarTasks(SCOPE)[0];
      return db.toggleCalendarTask(SCOPE, task.id, true);
    },
    (db) => db.toggleCalendarTask(SCOPE, 'missing', true),
    (db) => db.listCalendarTasks(SCOPE),
    (db) => {
      const task = db.listCalendarTasks(SCOPE)[1];
      db.deleteCalendarTask(SCOPE, task.id);
      return db.listCalendarTasks(SCOPE);
    },
    (db) => db.listCalendarSubscriptions(SCOPE),
    (db) => db.saveCalendarSubscription(SCOPE, { name: '实验室赛程', url: 'https://example.com/lab.ics', color: '#EC4899' }),
    (db) => db.listCalendarSubscriptions(SCOPE),
    (db) => {
      const subs = db.listCalendarSubscriptions(SCOPE);
      const ext = subs.find((s: any) => s.name === '实验室赛程');
      return db.saveCalendarSubscription(SCOPE, { id: ext.id, name: '实验室赛程 2', url: 'https://example.com/lab2.ics' });
    },
    (db) => {
      const entries = convertHolidayCnDaysToEntries([
        { name: '国庆节', date: '2026-10-01', isOffDay: true },
        { name: '国庆节', date: '2026-10-10', isOffDay: false },
      ]);
      db.replaceCalendarSubscriptionItems(SCOPE, DEFAULT_CN_HOLIDAY_SUBSCRIPTION_ID, entries, { syncedAt: 123, error: null });
      return db.listCalendarSubscriptionItems(SCOPE);
    },
    (db) => {
      const subs = db.listCalendarSubscriptions(SCOPE);
      const ext = subs.find((s: any) => s.name.startsWith('实验室赛程'));
      db.replaceCalendarSubscriptionItems(SCOPE, ext.id, sampleEntries, { syncedAt: 456, error: null });
      return db.listCalendarSubscriptionItems(SCOPE);
    },
    (db) => {
      const subs = db.listCalendarSubscriptions(SCOPE);
      const ext = subs.find((s: any) => s.name.startsWith('实验室赛程'));
      db.markCalendarSubscriptionError(SCOPE, ext.id, '网络错误');
      return db.listCalendarSubscriptions(SCOPE);
    },
    (db) => {
      const subs = db.listCalendarSubscriptions(SCOPE);
      const ext = subs.find((s: any) => s.name.startsWith('实验室赛程'));
      db.setCalendarSubscriptionVisible(SCOPE, ext.id, false);
      return db.listCalendarSubscriptions(SCOPE);
    },
    (db) => {
      const subs = db.listCalendarSubscriptions(SCOPE);
      const ext = subs.find((s: any) => s.name.startsWith('实验室赛程'));
      db.deleteCalendarSubscription(SCOPE, ext.id);
      return db.listCalendarSubscriptions(SCOPE);
    },
    (db) => db.importEntriesAsCalendarCategory(SCOPE, { name: '导入日历', color: '#10B981', entries: sampleEntries }),
    (db) => db.listCalendarEvents(SCOPE),
    (db) => {
      const cats = db.listCalendarCategories(SCOPE);
      const imported = cats.find((c: any) => c.name === '导入日历');
      db.deleteCalendarCategory(SCOPE, imported.id);
      return db.listCalendarEvents(SCOPE);
    },
    (db) => db.getCalendarSnapshot(SCOPE),
    // ---- clearScope / memory fallback ----
    (db) => db.clearScope(SCOPE),
    (db) => db.getCache(SCOPE, 'punch:state'),
    (db) => db.listDocRecents(SCOPE),
    (db) => db.getWeeklyDraft(SCOPE, '2026-W47'),
    (db) => db.listSchedules(SCOPE),
    (db) => db.listCalendarCategories(SCOPE),
    (db) => db.getCache(SCOPE_B, 'punch:state'),
  ];
}

function memoryFallbackSteps(): Step[] {
  return [
    (db) => db.engine,
    (db) => db.isPersistent(),
    (db) => captureStep(() => db.getCapsuleChannel({ environment: 'production', channel: 'lec-doc' })),
    (db) => db.setCache(SCOPE, 'k', { value: 1 }),
    (db) => db.getCache(SCOPE, 'k'),
    (db) => db.saveWeeklyDraft(SCOPE, '2026-W47', 'memory draft'),
    (db) => db.getWeeklyDraft(SCOPE, '2026-W47'),
    (db) => db.recordDocVisit(SCOPE, 'https://doc.lecspace.top/wiki/AbC123xYz9', '内存文档'),
    (db) => db.listDocRecents(SCOPE),
    (db) => db.listTimetables(SCOPE),
    (db) => db.createSchedule(SCOPE, { name: '内存课表', startDate: '2026-03-02' }),
    (db) => db.listSchedules(SCOPE),
    (db) => db.getCalendarSnapshot(SCOPE),
    (db) => db.clearScope(SCOPE),
    (db) => db.getCache(SCOPE, 'k'),
    (db) => db.getWeeklyDraft(SCOPE, '2026-W47'),
  ];
}

describe('差分：LocalDB 固定特征场景', () => {
  it('完整 API 序列（缓存/草稿/文档/小程序/胶囊/课表/日历/清理）结果与数据库状态一致', () => {
    assertScenarioSame(20261220, fixedSteps());
  });

  it('打开失败的内存回退路径完整 API 序列一致', () => {
    const runFallback = (Engine: new (dir: string, name?: string) => AnyDb) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-localdb-fallback-'));
      try {
        return withDeterminism(20261220, () => {
          const db = new Engine(dir, '缺失目录/orbit.db');
          const outcomes = fixedSteps().map((step) => captureStep(() => step(db)));
          const meta = { engine: db.engine, persistent: db.isPersistent() };
          db.close();
          return { outcomes, meta };
        });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    };
    assertSameValue(
      runFallback(LegacyLocalDB as unknown as new (dir: string, name?: string) => AnyDb),
      runFallback(CurrentLocalDB as unknown as new (dir: string, name?: string) => AnyDb),
      'LocalDB memory-fallback 结果',
    );
  });

  it(':memory: 与打开失败的内存回退路径一致', () => {
    const runMemory = (Engine: new (dir: string, name?: string) => AnyDb) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-localdb-mem-'));
      try {
        return withDeterminism(20261220, () => {
          const db = new Engine(dir, ':memory:');
          const outcomes = memoryFallbackSteps().map((step) => captureStep(() => step(db)));
          db.close();
          return outcomes;
        });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    };
    assertSameValue(
      runMemory(LegacyLocalDB as unknown as new (dir: string, name?: string) => AnyDb),
      runMemory(CurrentLocalDB as unknown as new (dir: string, name?: string) => AnyDb),
      'LocalDB :memory: 回退结果',
    );
  });
});

// ---- 迁移差分 fixture ----
function createMigrationFixture(dir: string, version: 6): void {
  const legacy = new Database(path.join(dir, 'orbit.db'));
  const url = 'https://doc.lecspace.top/wiki/D0cPage002';
  if (version === 6) {
    legacy.exec(`BEGIN;
      CREATE TABLE doc_recents (scope TEXT, url TEXT, title TEXT, visited_at INTEGER, PRIMARY KEY (scope, url));
      PRAGMA user_version=6;`);
    const insert = legacy.query('INSERT INTO doc_recents VALUES (?, ?, ?, ?)');
    insert.run('甲', url, '上一篇', 123);
    for (let i = 0; i < 12; i += 1) insert.run('甲', `https://doc.lecspace.top/s/${i}`, '工作区', 124 + i);
    legacy.exec('COMMIT');
  }
  legacy.close();
}

describe('差分：LocalDB 旧数据库迁移', () => {
  it('v6 doc_recents 迁移后结果与数据库状态一致', () => {
    const run = (Engine: new (dir: string) => AnyDb) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-localdb-mig-'));
      try {
        createMigrationFixture(dir, 6);
        const run = withDeterminism(20261220, () => {
          const db = new Engine(dir);
          const outcomes: StepOutcome[] = [];
          try {
            outcomes.push(captureStep(() => db.listDocRecents('甲')));
            outcomes.push(captureStep(() => db.listDocRecents('甲', '上一篇')));
            outcomes.push(captureStep(() => db.listDocRecents('甲', 'D0cPage002')));
            outcomes.push(captureStep(() => db.recordDocVisit('甲', 'https://doc.lecspace.top/wiki/D0cPage002', '会议纪要')));
            outcomes.push(captureStep(() => db.listDocRecents('甲', '会议')));
            outcomes.push(captureStep(() => db.recordDocVisit('甲', 'https://doc.lecspace.top/wiki/D0cPage002?q=1#next', '新版总结')));
            outcomes.push(captureStep(() => db.listDocRecents('甲')));
            outcomes.push(captureStep(() => db.listDocRecents('乙')));
          } finally {
            db.close();
          }
          return outcomes;
        });
        return { outcomes: run, dump: dumpDb(dir) };
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    };
    assertSameValue(
      run(LegacyLocalDB as unknown as new (dir: string) => AnyDb),
      run(CurrentLocalDB as unknown as new (dir: string) => AnyDb),
      'LocalDB v6 迁移结果',
    );
  });
});

// ---- 随机操作序列差分 ----
type RandomOp =
  | { kind: 'setCache'; scope: string; key: string; value: unknown }
  | { kind: 'getCache'; scope: string; key: string }
  | { kind: 'saveDraft'; scope: string; week: string; content: string }
  | { kind: 'getDraft'; scope: string; week: string }
  | { kind: 'docVisit'; scope: string; url: string; title: string }
  | { kind: 'docRecents'; scope: string; query?: string; limit?: number }
  | { kind: 'appInstalledUpsert'; appId: string; version: string; installedAt: number; lastOpenedAt: number }
  | { kind: 'appInstalledGet'; appId: string }
  | { kind: 'appInstalledList' }
  | { kind: 'appInstalledTouch'; appId: string }
  | { kind: 'appInstalledRemove'; appId: string }
  | { kind: 'appPrefGet'; scope: string; appId: string }
  | { kind: 'appPrefSet'; scope: string; appId: string; patch: Record<string, unknown> }
  | { kind: 'appPrefList'; scope: string }
  | { kind: 'kvSet'; scope: string; appId: string; key: string; value: string }
  | { kind: 'kvGet'; scope: string; appId: string; key: string }
  | { kind: 'kvDelete'; scope: string; appId: string; key: string }
  | { kind: 'kvKeys'; scope: string; appId: string }
  | { kind: 'scheduleCreate'; scope: string; name: string; startDate: string }
  | { kind: 'scheduleList'; scope: string }
  | { kind: 'scheduleUpdate'; scope: string; index: number; name: string }
  | { kind: 'scheduleSetActive'; scope: string; index: number }
  | { kind: 'scheduleDelete'; scope: string; index: number }
  | { kind: 'timetableSave'; scope: string; name: string }
  | { kind: 'timetableList'; scope: string }
  | { kind: 'courseUpsert'; scope: string; scheduleIndex: number; name: string; dayOfWeek: number; startSection: number; endSection: number; weeks: number[] }
  | { kind: 'courseDelete'; scope: string; scheduleIndex: number; courseIndex: number }
  | { kind: 'scheduleDetail'; scope: string; index: number }
  | { kind: 'calCategorySave'; scope: string; name: string; color?: string }
  | { kind: 'calCategoryList'; scope: string }
  | { kind: 'calCategoryVisible'; scope: string; index: number; visible: boolean }
  | { kind: 'calCategoryDelete'; scope: string; index: number }
  | { kind: 'calEventUpsert'; scope: string; title: string; startDate: string; endDate?: string; startTime?: string; endTime?: string }
  | { kind: 'calEventList'; scope: string }
  | { kind: 'calTaskUpsert'; scope: string; title: string; dueDate?: string; priority?: string }
  | { kind: 'calTaskList'; scope: string }
  | { kind: 'calTaskToggle'; scope: string; index: number; completed: boolean }
  | { kind: 'calTaskDelete'; scope: string; index: number }
  | { kind: 'calSubscriptionSave'; scope: string; name: string; url: string }
  | { kind: 'calSubscriptionItems'; scope: string; index: number }
  | { kind: 'calSubscriptionList'; scope: string }
  | { kind: 'calSubscriptionDelete'; scope: string; index: number }
  | { kind: 'calSnapshot'; scope: string }
  | { kind: 'clearScope'; scope: string };

function applyRandomOp(db: AnyDb, op: RandomOp): unknown {
  switch (op.kind) {
    case 'setCache':
      return db.setCache(op.scope, op.key, op.value);
    case 'getCache':
      return db.getCache(op.scope, op.key);
    case 'saveDraft':
      return db.saveWeeklyDraft(op.scope, op.week, op.content);
    case 'getDraft':
      return db.getWeeklyDraft(op.scope, op.week);
    case 'docVisit':
      return db.recordDocVisit(op.scope, op.url, op.title);
    case 'docRecents':
      return db.listDocRecents(op.scope, op.query, op.limit);
    case 'appInstalledUpsert':
      return db.upsertInstalledApp({
        appId: op.appId,
        version: op.version,
        sha256: 'c'.repeat(64),
        sizeBytes: 512,
        installDir: `/tmp/${op.appId}`,
        manifest: { ...MANIFEST, id: op.appId, version: op.version },
        installedAt: op.installedAt,
        lastOpenedAt: op.lastOpenedAt,
      });
    case 'appInstalledGet':
      return db.getInstalledApp(op.appId);
    case 'appInstalledList':
      return db.listInstalledApps();
    case 'appInstalledTouch':
      return db.touchInstalledApp(op.appId);
    case 'appInstalledRemove':
      return db.removeInstalledApp(op.appId);
    case 'appPrefGet':
      return db.getAppPref(op.scope, op.appId);
    case 'appPrefSet':
      return db.setAppPref(op.scope, op.appId, op.patch);
    case 'appPrefList':
      return db.listAppPrefs(op.scope);
    case 'kvSet':
      return db.setMiniAppKv(op.scope, op.appId, op.key, op.value);
    case 'kvGet':
      return db.getMiniAppKv(op.scope, op.appId, op.key);
    case 'kvDelete':
      return db.deleteMiniAppKv(op.scope, op.appId, op.key);
    case 'kvKeys':
      return db.listMiniAppKvKeys(op.scope, op.appId);
    case 'scheduleCreate':
      return db.createSchedule(op.scope, { name: op.name, startDate: op.startDate });
    case 'scheduleList':
      return db.listSchedules(op.scope);
    case 'scheduleUpdate': {
      const list = db.listSchedules(op.scope);
      if (list.length === 0) return null;
      return db.updateSchedule(op.scope, { id: list[op.index % list.length].id, name: op.name });
    }
    case 'scheduleSetActive': {
      const list = db.listSchedules(op.scope);
      if (list.length === 0) return null;
      return db.setActiveSchedule(op.scope, list[op.index % list.length].id);
    }
    case 'scheduleDelete': {
      const list = db.listSchedules(op.scope);
      if (list.length === 0) return null;
      db.deleteSchedule(op.scope, list[op.index % list.length].id);
      return db.listSchedules(op.scope);
    }
    case 'timetableSave':
      return db.saveTimetable(op.scope, {
        name: op.name,
        slots: [{ section: 1, startTime: '08:00', endTime: '08:45' }],
      });
    case 'timetableList':
      return db.listTimetables(op.scope);
    case 'courseUpsert': {
      const list = db.listSchedules(op.scope);
      if (list.length === 0) return null;
      return db.upsertCourseWithMeetings(op.scope, {
        scheduleId: list[op.scheduleIndex % list.length].id,
        name: op.name,
        meetings: [
          {
            dayOfWeek: op.dayOfWeek,
            startSection: op.startSection,
            endSection: op.endSection,
            weeks: op.weeks,
          },
        ],
      });
    }
    case 'courseDelete': {
      const list = db.listSchedules(op.scope);
      if (list.length === 0) return null;
      const schedule = list[op.scheduleIndex % list.length];
      const detail = db.getScheduleDetail(op.scope, schedule.id);
      const courses = detail?.courses ?? [];
      if (courses.length === 0) return null;
      return db.deleteCourses(op.scope, schedule.id, [courses[op.courseIndex % courses.length].id]);
    }
    case 'scheduleDetail': {
      const list = db.listSchedules(op.scope);
      if (list.length === 0) return db.getScheduleDetail(op.scope);
      return db.getScheduleDetail(op.scope, list[op.index % list.length].id);
    }
    case 'calCategorySave':
      return db.saveCalendarCategory(op.scope, { name: op.name, color: op.color });
    case 'calCategoryList':
      return db.listCalendarCategories(op.scope);
    case 'calCategoryVisible': {
      const list = db.listCalendarCategories(op.scope);
      if (list.length === 0) return null;
      db.setCalendarCategoryVisible(op.scope, list[op.index % list.length].id, op.visible);
      return db.listCalendarCategories(op.scope);
    }
    case 'calCategoryDelete': {
      const list = db.listCalendarCategories(op.scope);
      if (list.length === 0) return null;
      db.deleteCalendarCategory(op.scope, list[op.index % list.length].id);
      return db.listCalendarCategories(op.scope);
    }
    case 'calEventUpsert':
      return db.upsertCalendarEvent(op.scope, {
        title: op.title,
        startDate: op.startDate,
        endDate: op.endDate,
        startTime: op.startTime,
        endTime: op.endTime,
      });
    case 'calEventList':
      return db.listCalendarEvents(op.scope);
    case 'calTaskUpsert':
      return db.upsertCalendarTask(op.scope, {
        title: op.title,
        dueDate: op.dueDate,
        priority: op.priority,
      });
    case 'calTaskList':
      return db.listCalendarTasks(op.scope);
    case 'calTaskToggle': {
      const list = db.listCalendarTasks(op.scope);
      if (list.length === 0) return null;
      return db.toggleCalendarTask(op.scope, list[op.index % list.length].id, op.completed);
    }
    case 'calTaskDelete': {
      const list = db.listCalendarTasks(op.scope);
      if (list.length === 0) return null;
      db.deleteCalendarTask(op.scope, list[op.index % list.length].id);
      return db.listCalendarTasks(op.scope);
    }
    case 'calSubscriptionSave':
      return db.saveCalendarSubscription(op.scope, { name: op.name, url: op.url });
    case 'calSubscriptionItems': {
      const list = db.listCalendarSubscriptions(op.scope);
      if (list.length === 0) return null;
      const sub = list[op.index % list.length];
      db.replaceCalendarSubscriptionItems(op.scope, sub.id, sampleEntries, { syncedAt: 789, error: null });
      return db.listCalendarSubscriptionItems(op.scope);
    }
    case 'calSubscriptionList':
      return db.listCalendarSubscriptions(op.scope);
    case 'calSubscriptionDelete': {
      const list = db.listCalendarSubscriptions(op.scope);
      if (list.length === 0) return null;
      db.deleteCalendarSubscription(op.scope, list[op.index % list.length].id);
      return db.listCalendarSubscriptions(op.scope);
    }
    case 'calSnapshot':
      return db.getCalendarSnapshot(op.scope);
    case 'clearScope':
      return db.clearScope(op.scope);
  }
}

function randomOpArb(): fc.Arbitrary<RandomOp> {
  const scopeArb = fc.constantFrom(SCOPE, SCOPE_B, 'campus:third');
  const idArb = fc.constantFrom('demo-game', 'app-2', 'app-3');
  const keyArb = fc.constantFrom('k1', 'k2', 'k3');
  const dayArb = fc.constantFrom('2026-11-20', '2026-11-21', '2026-11-27');
  const ops: Array<fc.Arbitrary<RandomOp>> = [
    fc.record({
      kind: fc.constant('setCache'),
      scope: scopeArb,
      key: keyArb,
      value: fc.oneof(fc.integer({ min: -10, max: 10 }), fc.string({ maxLength: 6 }), fc.boolean(), fc.constant(null), fc.array(fc.integer({ min: 0, max: 5 }), { maxLength: 3 })),
    }),
    fc.record({ kind: fc.constant('getCache'), scope: scopeArb, key: keyArb }),
    fc.record({ kind: fc.constant('saveDraft'), scope: scopeArb, week: fc.constantFrom('2026-W47', '2026-W48'), content: fc.string({ maxLength: 20 }) }),
    fc.record({ kind: fc.constant('getDraft'), scope: scopeArb, week: fc.constantFrom('2026-W47', '2026-W48') }),
    fc.record({ kind: fc.constant('docVisit'), scope: scopeArb, url: fc.constantFrom('https://doc.lecspace.top/wiki/AbC123xYz9', 'https://doc.lecspace.top/wiki/D0cPage002', 'https://x.test/a'), title: fc.string({ maxLength: 10 }) }),
    fc.record({ kind: fc.constant('docRecents'), scope: scopeArb, query: fc.option(fc.string({ maxLength: 5 }), { nil: undefined }), limit: fc.integer({ min: 1, max: 5 }) }),
    fc.record({ kind: fc.constant('appInstalledUpsert'), appId: idArb, version: fc.constantFrom('1.0.0', '1.1.0'), installedAt: fc.integer({ min: 1, max: 10000 }), lastOpenedAt: fc.integer({ min: 1, max: 10000 }) }),
    fc.record({ kind: fc.constant('appInstalledGet'), appId: idArb }),
    fc.record({ kind: fc.constant('appInstalledList') }),
    fc.record({ kind: fc.constant('appInstalledTouch'), appId: idArb }),
    fc.record({ kind: fc.constant('appInstalledRemove'), appId: idArb }),
    fc.record({ kind: fc.constant('appPrefGet'), scope: scopeArb, appId: idArb }),
    fc.record({
      kind: fc.constant('appPrefSet'),
      scope: scopeArb,
      appId: idArb,
      patch: fc.record({
        pinned: fc.option(fc.boolean(), { nil: undefined }),
        sidepanelWidth: fc.option(fc.integer({ min: 200, max: 600 }), { nil: undefined }),
        preferredMode: fc.option(fc.constantFrom('sidepanel', 'standalone', 'workspace'), { nil: undefined }),
      }),
    }),
    fc.record({ kind: fc.constant('appPrefList'), scope: scopeArb }),
    fc.record({ kind: fc.constant('kvSet'), scope: scopeArb, appId: idArb, key: keyArb, value: fc.string({ maxLength: 10 }) }),
    fc.record({ kind: fc.constant('kvGet'), scope: scopeArb, appId: idArb, key: keyArb }),
    fc.record({ kind: fc.constant('kvDelete'), scope: scopeArb, appId: idArb, key: keyArb }),
    fc.record({ kind: fc.constant('kvKeys'), scope: scopeArb, appId: idArb }),
    fc.record({ kind: fc.constant('scheduleCreate'), scope: scopeArb, name: fc.string({ minLength: 1, maxLength: 6 }), startDate: dayArb }),
    fc.record({ kind: fc.constant('scheduleList'), scope: scopeArb }),
    fc.record({ kind: fc.constant('scheduleUpdate'), scope: scopeArb, index: fc.integer({ min: 0, max: 5 }), name: fc.string({ maxLength: 5 }) }),
    fc.record({ kind: fc.constant('scheduleSetActive'), scope: scopeArb, index: fc.integer({ min: 0, max: 5 }) }),
    fc.record({ kind: fc.constant('scheduleDelete'), scope: scopeArb, index: fc.integer({ min: 0, max: 5 }) }),
    fc.record({ kind: fc.constant('timetableSave'), scope: scopeArb, name: fc.string({ minLength: 1, maxLength: 5 }) }),
    fc.record({ kind: fc.constant('timetableList'), scope: scopeArb }),
    fc.record({
      kind: fc.constant('courseUpsert'),
      scope: scopeArb,
      scheduleIndex: fc.integer({ min: 0, max: 5 }),
      name: fc.string({ minLength: 1, maxLength: 5 }),
      dayOfWeek: fc.integer({ min: 1, max: 7 }),
      startSection: fc.integer({ min: 1, max: 6 }),
      endSection: fc.integer({ min: 1, max: 12 }),
      weeks: fc.uniqueArray(fc.integer({ min: 1, max: 20 }), { maxLength: 3 }),
    }),
    fc.record({ kind: fc.constant('courseDelete'), scope: scopeArb, scheduleIndex: fc.integer({ min: 0, max: 5 }), courseIndex: fc.integer({ min: 0, max: 5 }) }),
    fc.record({ kind: fc.constant('scheduleDetail'), scope: scopeArb, index: fc.integer({ min: 0, max: 5 }) }),
    fc.record({ kind: fc.constant('calCategorySave'), scope: scopeArb, name: fc.constantFrom('分类A', '分类B', '分类C'), color: fc.option(fc.constantFrom('#EF4444', '#10B981'), { nil: undefined }) }),
    fc.record({ kind: fc.constant('calCategoryList'), scope: scopeArb }),
    fc.record({ kind: fc.constant('calCategoryVisible'), scope: scopeArb, index: fc.integer({ min: 0, max: 5 }), visible: fc.boolean() }),
    fc.record({ kind: fc.constant('calCategoryDelete'), scope: scopeArb, index: fc.integer({ min: 0, max: 5 }) }),
    fc.record({
      kind: fc.constant('calEventUpsert'),
      scope: scopeArb,
      title: fc.string({ minLength: 1, maxLength: 6 }),
      startDate: dayArb,
      endDate: fc.option(dayArb, { nil: undefined }),
      startTime: fc.option(fc.constantFrom('09:00', '14:00'), { nil: undefined }),
      endTime: fc.option(fc.constantFrom('10:00', '17:00'), { nil: undefined }),
    }),
    fc.record({ kind: fc.constant('calEventList'), scope: scopeArb }),
    fc.record({
      kind: fc.constant('calTaskUpsert'),
      scope: scopeArb,
      title: fc.string({ minLength: 1, maxLength: 6 }),
      dueDate: fc.option(dayArb, { nil: undefined }),
      priority: fc.option(fc.constantFrom('low', 'medium', 'high'), { nil: undefined }),
    }),
    fc.record({ kind: fc.constant('calTaskList'), scope: scopeArb }),
    fc.record({ kind: fc.constant('calTaskToggle'), scope: scopeArb, index: fc.integer({ min: 0, max: 5 }), completed: fc.boolean() }),
    fc.record({ kind: fc.constant('calTaskDelete'), scope: scopeArb, index: fc.integer({ min: 0, max: 5 }) }),
    fc.record({ kind: fc.constant('calSubscriptionSave'), scope: scopeArb, name: fc.constantFrom('订阅A', '订阅B'), url: fc.constantFrom('https://example.com/a.ics', 'https://example.com/b.ics') }),
    fc.record({ kind: fc.constant('calSubscriptionItems'), scope: scopeArb, index: fc.integer({ min: 0, max: 5 }) }),
    fc.record({ kind: fc.constant('calSubscriptionList'), scope: scopeArb }),
    fc.record({ kind: fc.constant('calSubscriptionDelete'), scope: scopeArb, index: fc.integer({ min: 0, max: 5 }) }),
    fc.record({ kind: fc.constant('calSnapshot'), scope: scopeArb }),
    fc.record({ kind: fc.constant('clearScope'), scope: scopeArb }),
  ];
  return fc.oneof(...ops);
}

function runRandomScenario(Engine: new (dir: string) => AnyDb, seed: number, ops: RandomOp[]): ScenarioRun {
  const steps: Step[] = ops.map((op) => (db: AnyDb) => applyRandomOp(db, op));
  return runSteps(Engine, seed, steps);
}

describe('差分：LocalDB 随机操作序列', () => {
  it('25 组随机操作序列结果与数据库状态完全一致', () => {
    const opsArb = fc.array(randomOpArb(), { minLength: 5, maxLength: 35 });
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 0x7fffffff }),
        opsArb,
        (seed, ops) => {
          const legacyRun = runRandomScenario(LegacyLocalDB as unknown as new (dir: string) => AnyDb, seed, ops);
          const currentRun = runRandomScenario(CurrentLocalDB as unknown as new (dir: string) => AnyDb, seed, ops);
          assertSameValue(legacyRun.outcomes, currentRun.outcomes, '随机操作每步结果');
          assertSameValue(legacyRun.dump, currentRun.dump, '随机操作数据库状态');
          return true;
        },
      ),
      { numRuns: 25, seed: 20261220 },
    );
  }, 30000);

  it('生成器覆盖自检：所有操作种类均被随机序列命中', async () => {
    const ops = await fc.sample(fc.array(randomOpArb(), { minLength: 30, maxLength: 35 }), { numRuns: 12, seed: 20261220 });
    const kinds = new Set<string>();
    for (const list of ops) for (const op of list) kinds.add(op.kind);
    const expected = [
      'setCache', 'getCache', 'saveDraft', 'getDraft', 'docVisit', 'docRecents',
      'appInstalledUpsert', 'appInstalledGet', 'appInstalledList', 'appInstalledTouch', 'appInstalledRemove',
      'appPrefGet', 'appPrefSet', 'appPrefList', 'kvSet', 'kvGet', 'kvDelete', 'kvKeys',
      'scheduleCreate', 'scheduleList', 'scheduleUpdate', 'scheduleSetActive', 'scheduleDelete',
      'timetableSave', 'timetableList', 'courseUpsert', 'courseDelete', 'scheduleDetail',
      'calCategorySave', 'calCategoryList', 'calCategoryVisible', 'calCategoryDelete',
      'calEventUpsert', 'calEventList', 'calTaskUpsert', 'calTaskList', 'calTaskToggle', 'calTaskDelete',
      'calSubscriptionSave', 'calSubscriptionItems', 'calSubscriptionList', 'calSubscriptionDelete', 'calSnapshot',
    ];
    const missing = expected.filter((kind) => !kinds.has(kind));
    assert.deepEqual(missing, [], `随机生成器未命中操作种类: ${missing.join(', ')}`);
  });
});
