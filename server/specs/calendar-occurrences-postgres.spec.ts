import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { expect, mock, spyOn, test } from 'bun:test';
import { ConflictException } from '@nestjs/common';
import { gate, mockMeetingDelivery, occurrenceRaces } from './calendar-occurrence-races.js';
import { DataSource } from 'typeorm';
import { loadAppConfig } from '../src/config/env.config.js';
import { ALL_ENTITIES, ALL_MIGRATIONS } from '../src/database/data-source.js';
import { AddCalendarOccurrences1765900000000 } from '../src/database/migrations/1765900000000-AddCalendarOccurrences.js';
import { OrbitPermission, type AuthUser } from '../src/modules/auth/auth.types.js';
import { CalendarRecurrenceType, MeetingDocStatus } from '../src/modules/calendar/calendar.enums.js';
import { CalendarOccurrenceService } from '../src/modules/calendar/calendar-occurrence.service.js';
import { CalendarOccurrenceEntity } from '../src/modules/calendar/entities/calendar-occurrence.entity.js';
import { MemberBusySnapshotEntity } from '../src/modules/calendar/entities/member-busy-snapshot.entity.js';
import { StudioCalendarEventEntity } from '../src/modules/calendar/entities/studio-calendar-event.entity.js';
import { StudioCalendarService } from '../src/modules/calendar/studio-calendar.service.js';
import type { DocBridgeService, EnsureMeetingDocInput } from '../src/modules/notifications/docbridge.service.js';
import { NotificationEntity } from '../src/modules/notifications/entities/notification.entity.js';
import type { RealtimeHub } from '../src/modules/realtime/realtime.hub.js';
import { OrbitMemberEntity } from '../src/modules/roster/entities/orbit-member.entity.js';
import { RosterService } from '../src/modules/roster/roster.service.js';

const dsn = process.env.ORBIT_TEST_POSTGRES_DSN?.trim();

/** 等到 PostgreSQL 确认指定 SQL 被持锁连接阻塞，才允许持锁方提交。 */
async function waitForBlockedQuery(db: DataSource, blocker: number, expected: RegExp, lockQueries: string[]) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const waiting: Array<{ query: string }> = await db.query(
      'SELECT query FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [blocker],
    );
    // pg_stat_activity 默认只保留前 1024 字节，锁子句在长列清单之后。
    if (waiting.some(({ query }) => lockQueries.some(sql => sql.startsWith(query) && expected.test(sql)))) return;
    await Bun.sleep(10);
  }
  throw new Error('未观察到预期的行锁等待：' + expected);
}

test.skipIf(!dsn)('真实 PostgreSQL 下迁移可重复，场次与单篇会议文档经并发、跨窗口和旧单次编辑仍保持绑定', async () => {
  const schema = 'calendar_' + randomUUID().replaceAll('-', '');
  const db = await new DataSource({
    type: 'postgres', url: dsn, schema, entities: ALL_ENTITIES, migrations: ALL_MIGRATIONS,
    extra: { options: '-c search_path=' + schema },
  }).initialize();
  const lockQueries: string[] = [];
  const loggedQuery = spyOn(db.logger, 'logQuery').mockImplementation((sql) => {
    if (/FOR (UPDATE|SHARE)/.test(sql)) lockQueries.push(sql);
  });
  const runner = db.createQueryRunner();
  try {
    await db.query('CREATE SCHEMA "' + schema + '"');
    await db.runMigrations();
    const migration = new AddCalendarOccurrences1765900000000();
    await migration.down(runner);
    await migration.down(runner);
    const oldId = randomUUID();
    await runner.query(`INSERT INTO studio_calendar_events (id,title,start_date,end_date,creator_id,created_at,updated_at)
      VALUES ($1,'旧日程','2026-12-05','2026-12-05','甲',now(),now())`, [oldId]);
    await migration.up(runner);
    await migration.up(runner);
    const indexes = (await runner.query(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname IN ($2, $3, $4)`,
      [schema, 'idx_calendar_occ_failed_doc', 'idx_calendar_occ_override_dates', 'idx_calendar_events_auto_doc'],
    )) as Array<{ indexname: string; indexdef: string }>;
    expect(indexes.map((item) => item.indexname).sort()).toEqual([
      'idx_calendar_events_auto_doc',
      'idx_calendar_occ_failed_doc',
      'idx_calendar_occ_override_dates',
    ]);
    const index = indexes.find((item) => item.indexname === 'idx_calendar_occ_failed_doc')!.indexdef;
    for (const predicate of ["'pending'", "'failed'", 'doc_page_id IS NOT NULL', 'cancelled = false']) {
      expect(index).toContain(predicate);
    }
    const eventRepo = db.getRepository(StudioCalendarEventEntity);
    expect(await eventRepo.findOneByOrFail({ id: oldId })).toMatchObject({ autoDocEnabled: false, recurrenceType: CalendarRecurrenceType.NONE });

    const cfg = loadAppConfig({ NODE_ENV: 'test' });
    const captain: AuthUser = { userId: '队长', username: 'captain', isCaptain: true, displayName: '队长', avatar: '',
      organizations: [cfg.ssoOrgId], roles: [cfg.ssoOrgId + ':captain'], permissions: [OrbitPermission.CalendarManage], isStudio: true };
    const member: AuthUser = { ...captain, userId: '甲', username: 'a', displayName: '甲', isCaptain: false, roles: ['member'], permissions: [] };
    const roster = new RosterService(db.getRepository(OrbitMemberEntity), cfg);
    await roster.upsertFromAuth(captain);
    await roster.upsertFromAuth(member);
    const hub = { pushToUser: async () => {}, broadcast: async () => {} } as unknown as RealtimeHub;
    const createPage = mock(async (p: EnsureMeetingDocInput) => {
      await Bun.sleep(15);
      expect(p.members).toHaveLength(2);
      return { pageId: p.idempotencyKey, slugId: 's', spaceSlug: 't', title: p.title, pageUrl: '/team/p', grantedCount: 2, created: true };
    });
    const rename = mock(async (p: { title: string }) => ({ ...p, updated: true }));
    const bridge = { ensureMeetingDoc: createPage, updateMeetingDocTitle: rename } as unknown as DocBridgeService;
    const occurrences = db.getRepository(CalendarOccurrenceEntity);
    const instanceService = new CalendarOccurrenceService(occurrences, eventRepo, db, roster, bridge, hub);
    const service = new StudioCalendarService(eventRepo, db.getRepository(MemberBusySnapshotEntity), roster, hub, instanceService);
    const event = await service.create(captain, { title: '双周会', startDate: '2026-12-05', recurrenceType: CalendarRecurrenceType.BIWEEKLY, autoDocEnabled: true });
    const pages = await Promise.all(Array.from({ length: 5 }, () => service.list({ from: '2026-12-01', to: '2026-12-31' })));
    const rows = pages[0].filter(row => row.id === event.id);
    expect(await occurrences.count()).toBe(2);
    for (const result of pages) expect(result.filter(row => row.id === event.id).map(r => r.occurrenceId)).toEqual(rows.map(r => r.occurrenceId));
    const id = rows[0].occurrenceId!;
    const started = gate();
    const finish = gate();
    const create = createPage.getMockImplementation()!;
    createPage.mockImplementationOnce(async (payload) => {
      started.open();
      await finish.wait;
      return create(payload);
    });
    const winner = instanceService.synchronize(id, captain);
    await started.wait;
    const competing = Array.from({ length: 7 }, () => instanceService.synchronize(id, captain));
    const results = Promise.allSettled([winner, ...competing]);
    try {
      for (const result of await Promise.allSettled(competing)) {
        expect(result.status).toBe('rejected');
        if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(ConflictException);
      }
    } finally { finish.open(); }
    expect((await results).filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(createPage).toHaveBeenCalledTimes(1);
    expect(await db.getRepository(NotificationEntity).count()).toBe(2);
    await instanceService.synchronize(id, captain, { startDate: '2026-11-30' });
    const moved = await service.list({ from: '2026-11-30', to: '2026-11-30' });
    expect(moved[0]).toMatchObject({ occurrenceId: id, linkedDoc: { title: '乐程双周会-2026.11.30' } });
    expect(rename).toHaveBeenCalledTimes(1);
    const query = { userIds: ['甲'], date: '2026-11-30' };
    expect((await service.queryFreeBusy(query)).members[0].blocks).toHaveLength(1);
    await instanceService.synchronize(id, captain, { cancelled: true });
    expect((await service.queryFreeBusy(query)).members[0].blocks).toHaveLength(0);

    const single = await service.create(captain, { title: '单次文档会议', startDate: '2026-12-20', autoDocEnabled: true });
    const original = (await service.list({ from: '2026-12-20', to: '2026-12-20' })).find(row => row.id === single.id)!;

    // 真实 PG 下验证慢 HTTP 外部建页期间不阻塞同一日程的并发 rsvp() 写入
    let releaseSlowHttp!: () => void;
    let slowHttpStarted!: () => void;
    const slowStartedPromise = new Promise<void>((resolve) => { slowHttpStarted = resolve; });
    createPage.mockImplementationOnce(async (p: EnsureMeetingDocInput) => {
      slowHttpStarted();
      await new Promise<void>((done) => { releaseSlowHttp = done; });
      return { pageId: p.idempotencyKey, slugId: 's', spaceSlug: 't', title: p.title, pageUrl: '/team/p', grantedCount: 2, created: true };
    });

    const slowSyncPromise = instanceService.synchronize(original.occurrenceId!, captain);
    await slowStartedPromise;
    // 在外部 HTTP 阻塞期间，rsvp 应立即完成而不被数据库行锁阻塞
    const rsvpStart = Date.now();
    const rsvpedDuringHttp = await service.rsvp(member, single.id, 'accepted');
    expect(Date.now() - rsvpStart).toBeLessThan(2000);
    expect(rsvpedDuringHttp.attendeeResponses[member.userId]).toBe('accepted');
    releaseSlowHttp();
    await slowSyncPromise;

    for (const date of ['2027-01-02', '2026-12-15']) {
      const updated = await service.update(captain, single.id, { startDate: date, endDate: date });
      expect(updated.occurrenceId).toBe(original.occurrenceId);
      expect(updated.startDate).toBe(date);
      expect(updated.attendeeResponses[member.userId]).toBe('accepted');
      expect((await service.list()).find(row => row.id === single.id)?.startDate).toBe(date);
    }
    expect(createPage).toHaveBeenCalledTimes(2);
    await instanceService.scanDue(new Date('2026-12-13T00:00:00+08:00'));

    // 同一事务内先写 RSVP 再暂缓提交，普通编辑必须在写锁处等待并读到最新回复。
    const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
    const txCalendar = new StudioCalendarService(runner.manager.getRepository(StudioCalendarEventEntity),
      runner.manager.getRepository(MemberBusySnapshotEntity), roster, hub, instanceService);
    for (const eventId of [event.id, single.id]) {
      await runner.startTransaction();
      await txCalendar.rsvp(member, eventId, 'tentative');
      lockQueries.length = 0;
      const editing = service.update(captain, eventId, { location: '新会议室' });
      try {
        await waitForBlockedQuery(db, pid, /studio_calendar_events.*FOR UPDATE/s, lockQueries);
      } finally {
        await runner.commitTransaction();
        await editing;
      }
      expect(await editing).toMatchObject({ location: '新会议室', attendeeResponses: { [member.userId]: 'tentative' } });
      expect((await eventRepo.findOneByOrFail({ id: eventId })).attendeeResponses[member.userId]).toBe('tentative');
    }

    // 分别持有日程和场次锁，验证收敛先读锁日程，再按 ID 升序等待场次写锁。
    const occurrenceId = rows[1].occurrenceId!;
    const leaseUntil = new Date('2027-01-01T00:00:00Z');
    const holdRow = db.createQueryRunner();
    await holdRow.startTransaction();
    await runner.startTransaction();
    try {
      await runner.manager.findOneOrFail(StudioCalendarEventEntity, { where: { id: event.id }, lock: { mode: 'pessimistic_write' } });
      const [{ pid: rowPid }] = await holdRow.query('SELECT pg_backend_pid() AS pid');
      await holdRow.manager.update(CalendarOccurrenceEntity, occurrenceId, {
        docPageId: '已绑定', docStatus: MeetingDocStatus.FAILED, docRetryCount: 2,
        docSyncingUntil: leaseUntil, overrideStartDate: '2026-12-20',
      });
      const series = await eventRepo.findOneByOrFail({ id: event.id });
      lockQueries.length = 0;
      const reconcile = instanceService.reconcileSeriesUpdate(series, { resetRetry: true, convertedToRecurring: true });
      try {
        await waitForBlockedQuery(db, pid, /studio_calendar_events.*FOR SHARE/s, lockQueries);
        await runner.commitTransaction();
        await waitForBlockedQuery(db, rowPid, /studio_calendar_occurrences.*ORDER BY [^;]*"id" ASC.*FOR UPDATE/s, lockQueries);
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await holdRow.commitTransaction();
        await reconcile;
      }
      expect(await occurrences.findOneByOrFail({ id: occurrenceId })).toMatchObject({
        docPageId: '已绑定', overrideStartDate: '2026-12-20', docSyncingUntil: leaseUntil,
        docRetryCount: 0, docStatus: MeetingDocStatus.PENDING,
      });
      expect((await occurrences.findOneByOrFail({ id })).cancelled).toBe(true);
    } finally {
      if (holdRow.isTransactionActive) await holdRow.rollbackTransaction();
      await holdRow.release();
    }

    for (const race of occurrenceRaces) {
      const delivery = mockMeetingDelivery();
      const raceService = new CalendarOccurrenceService(occurrences, eventRepo, db, roster,
        delivery.bridge as unknown as DocBridgeService, delivery.hub as unknown as RealtimeHub);
      const fixtureEvent = await service.create(captain, {
        title: race.name, startDate: '2026-12-05', recurrenceType: CalendarRecurrenceType.BIWEEKLY, autoDocEnabled: true,
      });
      const entity = await eventRepo.findOneByOrFail({ id: fixtureEvent.id });
      const [{ occurrenceId: raceId }] = await raceService.expand(entity, entity.startDate, entity.startDate);
      try {
        await race.run({
          ...delivery, id: raceId, captain, service: raceService, invitedCount: 2,
          getRow: () => occurrences.findOneByOrFail({ id: raceId }),
          patchRow: async patch => { await occurrences.update(raceId, patch); },
          deleteEvent: async () => { await service.softDelete(captain, entity.id); },
          countNotices: () => db.getRepository(NotificationEntity).createQueryBuilder('n')
            .where("n.payload ->> 'occurrenceId' = :raceId", { raceId }).getCount(),
        });
      } catch (cause) { throw new Error(race.name, { cause }); }
      await eventRepo.update(entity.id, { deletedAt: new Date() });
    }
  } finally {
    loggedQuery.mockRestore();
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
    try { await db.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE'); }
    finally { await db.destroy(); }
  }
}, 30_000);
