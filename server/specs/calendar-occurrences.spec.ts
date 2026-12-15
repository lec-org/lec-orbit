import 'reflect-metadata';
import { describe, expect, it, mock, spyOn } from 'bun:test';
import { gate, mockMeetingDelivery, occurrenceRaces } from './calendar-occurrence-races.js';
import { randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { DataSource, FindOperator, Repository } from 'typeorm';
import type { AppConfig } from '../src/config/env.config.js';
import { OrbitPermission, type AuthUser } from '../src/modules/auth/auth.types.js';
import { CalendarOccurrenceService, MAX_AUTO_DOC_RETRIES, resolveMeetingMemberName } from '../src/modules/calendar/calendar-occurrence.service.js';
import { CalendarRecurrenceType as Frequency, MeetingDocStatus } from '../src/modules/calendar/calendar.enums.js';
import { CalendarOccurrenceEntity } from '../src/modules/calendar/entities/calendar-occurrence.entity.js';
import { StudioCalendarEventEntity } from '../src/modules/calendar/entities/studio-calendar-event.entity.js';
import { StudioCalendarService } from '../src/modules/calendar/studio-calendar.service.js';
import { applySettings, calendarSettings, meetingDetails, originalDates } from '../src/modules/calendar/recurrence.js';
import { DocBridgeError, DocBridgeService, type EnsureMeetingDocInput } from '../src/modules/notifications/docbridge.service.js';
import { NotificationEntity } from '../src/modules/notifications/entities/notification.entity.js';
import type { MemberBusySnapshotEntity } from '../src/modules/calendar/entities/member-busy-snapshot.entity.js';
import { RosterService } from '../src/modules/roster/roster.service.js';
import type { RealtimeHub } from '../src/modules/realtime/realtime.hub.js';

const captain = { userId: '队长', isCaptain: true, permissions: [OrbitPermission.CalendarManage], isStudio: true, roles: ['studio:captain'] } as AuthUser;
const member = { userId: '甲', isCaptain: false, permissions: [] as string[], isStudio: true, roles: ['member'] } as AuthUser;
const before = new Date('2026-12-01T09:00:00+08:00');
const due = new Date('2026-12-02T09:00:00+08:00');

function setup() {
  const event: StudioCalendarEventEntity = Object.assign(new StudioCalendarEventEntity(), calendarSettings({ recurrenceType: Frequency.BIWEEKLY }), {
    id: randomUUID(), creatorId: member.userId, startDate: '2026-12-05', endDate: '2026-12-05', startTime: '19:30', endTime: '21:00',
    allDay: false, location: '会议室', description: '复盘', attendeeUserIds: ['乙'], attendeeGrades: [2026], autoDocEnabled: true,
    autoDocActorId: captain.userId, autoDocSectionPrompts: ['进展', '待讨论'], createdAt: before, updatedAt: before,
  });
  const rows = new Map<string, CalendarOccurrenceEntity>();
  const notices: NotificationEntity[] = [];
  const repo = {
    find: async (options: { select?: { id?: boolean } }) => {
      if (options.select?.id) {
        return [...rows.values()].filter(
          (row) =>
            (row.docStatus === MeetingDocStatus.FAILED || row.docStatus === MeetingDocStatus.PENDING) &&
            row.docPageId &&
            !row.cancelled,
        );
      }
      return [...rows.values()];
    },
    findOneBy: async (where: { id?: string; eventId?: string; originalDate?: string }) => {
      if (where.id) return rows.get(where.id) ?? null;
      return [...rows.values()].find(
        (r) =>
          (!where.eventId || r.eventId === where.eventId) &&
          (!where.originalDate || r.originalDate === where.originalDate),
      ) ?? null;
    },
    findOneOrFail: async ({ where, lock }: { where: { id: string }; lock: { mode: string } }) => {
      expect(lock.mode).toBe('pessimistic_write');
      return rows.get(where.id);
    },
    save: async (item: CalendarOccurrenceEntity | CalendarOccurrenceEntity[]) => {
      const list = Array.isArray(item) ? item : [item];
      for (const row of list) {
        rows.set(row.id, row);
      }
      return item;
    },
    findBy: async ({ originalDate }: { originalDate: FindOperator<string[]> }) =>
      [...rows.values()].filter((r) => originalDate.value.includes(r.originalDate)),
    createQueryBuilder: () => {
      let values: Partial<CalendarOccurrenceEntity>[] = [];
      const builder = {
        insert: () => builder, orIgnore: () => builder,
        values: (items: typeof values) => { values = items; return builder; },
        execute: async () => {
          for (const row of values) {
            if ([...rows.values()].some((r) => r.originalDate === row.originalDate && r.eventId === row.eventId)) continue;
            rows.set(
              row.id!,
              Object.assign(
                new CalendarOccurrenceEntity(),
                {
                  cancelled: false,
                  docStatus: MeetingDocStatus.PENDING,
                  docError: null,
                  docRetryCount: 0,
                  docNextRetryAt: null,
                  docSyncingUntil: null,
                },
                row,
              ),
            );
          }
        },
      };
      return builder;
    },
  };
  let activeTransactions = 0;
  const manager = {
    getRepository: () => repo,
    findOne: async () => event.deletedAt ? null : event,
    create: (_type: unknown, record: NotificationEntity) => record,
    save: async (_type: unknown, records: NotificationEntity | NotificationEntity[] | StudioCalendarEventEntity) => {
      if (Array.isArray(records)) {
        notices.push(...records);
        return records;
      }
      if (records instanceof StudioCalendarEventEntity) {
        Object.assign(event, records);
        return event;
      }
      notices.push(records as NotificationEntity);
      return records;
    },
  };
  // 测试替身串行执行事务，并断言服务确实请求了行锁；数据库锁由 PostgreSQL 实现。
  let pending = Promise.resolve<unknown>(undefined);
  const db = {
    transaction: (action: (scope: typeof manager) => Promise<unknown>) => {
      const next = pending.then(async () => {
        activeTransactions += 1;
        try {
          return await action(manager);
        } finally {
          activeTransactions -= 1;
        }
      });
      pending = next.catch(() => undefined);
      return next;
    },
  };
  const members = [
    { userId: captain.userId, username: 'captain', isCaptain: true, roles: captain.roles, enrollYear: null },
    { userId: '甲', username: 'a', displayName: '甲同学', enrollYear: 2026 },
    { userId: '乙', username: 'b', enrollYear: 2025 },
    { userId: '丙', username: 'c', enrollYear: null },
  ];
  const roster = Object.assign(new RosterService({} as never, { ssoOrgId: 'studio' } as AppConfig), {
    listActive: mock(async () => members),
  });
  const { bridge, hub } = mockMeetingDelivery();
  const events = { findBy: async () => event.autoDocEnabled ? [event] : [] };
  const service = new CalendarOccurrenceService(repo as unknown as Repository<CalendarOccurrenceEntity>,
    events as unknown as Repository<StudioCalendarEventEntity>, db as unknown as DataSource,
    roster, bridge as unknown as DocBridgeService, hub as unknown as RealtimeHub);
  const first = async () => (await service.expand(event, event.startDate, event.startDate))[0]!;
  return { service, event, first, notices, rows, bridge, roster, hub, members, getActiveTransactions: () => activeTransactions };
}

describe('会议场次与文档', () => {
  for (const race of occurrenceRaces) {
    it(race.name, async () => {
      const { service, event, first, rows, notices, members, bridge, hub } = setup();
      event.attendeeGrades = [];
      event.attendeeUserIds = [];
      const { occurrenceId: id } = await first();
      await race.run({
        service, id, captain, bridge, hub, invitedCount: members.length,
        deleteEvent: async () => { event.deletedAt = due; },
        getRow: async () => rows.get(id)!,
        patchRow: async (patch) => { Object.assign(rows.get(id)!, patch); },
        countNotices: async () => notices.length,
      });
    });
  }

  it('双周按首次日期锚定，截止日包含在内，每月跳过没有该日的月份', () => {
    const { event } = setup();
    event.recurrenceUntilDate = '2027-01-02';
    expect(originalDates(event, '2026-11-01', '2027-02-01')).toEqual(['2026-12-05', '2026-12-19', '2027-01-02']);
    Object.assign(event, { startDate: '2028-01-31', endDate: '2028-02-01', recurrenceType: Frequency.MONTHLY, recurrenceUntilDate: null });
    expect(originalDates(event, '2028-02-01', '2028-04-01')).toEqual(['2028-01-31', '2028-03-31']);
    Object.assign(event, { startDate: '2026-12-01', endDate: '2026-12-01', recurrenceType: Frequency.WEEKLY, recurrenceWeekday: 6 });
    expect(originalDates(event, '2026-12-01', '2026-12-12')).toEqual(['2026-12-05', '2026-12-12']);
  });

  it('延后移出原窗口，提前进入会前窗口立即创建，后续改期只更名且稳定复用页面', async () => {
    const { service, event, first, bridge, notices } = setup();
    const { occurrenceId } = await first();
    await service.synchronize(occurrenceId, member, { startDate: '2026-12-26' }, due);
    expect(await service.expand(event, '2026-12-05', '2026-12-05')).toHaveLength(0);
    expect((await service.expand(event, '2026-12-26', '2026-12-26'))[0]?.occurrenceId).toBe(occurrenceId);
    expect(bridge.ensureMeetingDoc).not.toHaveBeenCalled();
    await service.synchronize(occurrenceId, member, { startDate: '2026-12-04' }, due);
    expect(bridge.ensureMeetingDoc.mock.calls[0][0]).toMatchObject({
      idempotencyKey: 'orbit:occurrence:' + occurrenceId, actorSsoSub: captain.userId,
      folderPath: ['双周会', '2026年', '12月'], title: '乐程双周会-2026.12.4',
      members: [{ ssoSub: '甲', name: '甲同学', handle: 'a' }, { ssoSub: '乙', name: 'b', handle: 'b' }],
      sectionPrompts: ['进展', '待讨论'], summary: { scheduledDate: '2026-12-04', timeRange: '19:30 - 21:00' },
    });
    expect(notices.map(n => n.targetUserId)).toEqual(['甲', '乙']);
    expect(notices[0].payload.pageUrl).toBe('/team/p');
    const moved = await service.synchronize(occurrenceId, captain, { startDate: '2027-01-01' }, due);
    expect(moved.linkedDoc).toMatchObject({ pageId: 'p', title: '乐程双周会-2027.1.1' });
    expect(bridge.updateMeetingDocTitle).toHaveBeenCalledWith({ pageId: 'p', actorSsoSub: captain.userId, title: '乐程双周会-2027.1.1' });
    expect(bridge.ensureMeetingDoc).toHaveBeenCalledTimes(1);
    expect(notices).toHaveLength(2);
  });

  it('花名册普通成员凭单独授予的日历管理权限手动建页，不消耗重试次数', async () => {
    const { service, first, members, bridge, rows } = setup();
    Object.assign(members.find(m => m.userId === member.userId)!, { roles: ['member'] });
    const { occurrenceId } = await first();
    await expect(service.synchronize(occurrenceId, member)).rejects.toThrow(ForbiddenException);
    const manager = { ...member, permissions: [OrbitPermission.CalendarManage] };
    const result = await service.synchronize(occurrenceId, manager, undefined, before);
    expect(result.linkedDoc?.pageId).toBe('p');
    expect(bridge.ensureMeetingDoc.mock.calls[0][0].actorSsoSub).toBe(member.userId);
    expect(rows.get(occurrenceId)?.docRetryCount).toBe(0);
  });

  it('取消单次后重复取消、定时扫描和手动生成都不会建页，其余场次保留', async () => {
    const { service, event, first, bridge } = setup();
    const { occurrenceId } = await first();
    await service.synchronize(occurrenceId, member, { cancelled: true }, before);
    await service.synchronize(occurrenceId, member, { cancelled: true }, due);
    await service.scanDue(due);
    await expect(service.synchronize(occurrenceId, captain)).rejects.toThrow('取消');
    expect(bridge.ensureMeetingDoc).not.toHaveBeenCalled();
    expect((await service.expand(event, '2026-12-01', '2026-12-20')).map(r => r.startDate)).toEqual(['2026-12-19']);
  });

  it('扫描只在北京时间配置点以后执行，与手动并发共用一份通知和页面', async () => {
    const { service, event, first, bridge, notices, members } = setup();
    event.attendeeGrades = [];
    event.attendeeUserIds = [];
    const { occurrenceId } = await first();
    await service.scanDue(new Date(due.getTime() - 1));
    expect(bridge.ensureMeetingDoc).not.toHaveBeenCalled();
    members.push({ userId: '新成员', username: 'new', enrollYear: null });
    const started = gate();
    const finish = gate();
    const create = bridge.ensureMeetingDoc.getMockImplementation()!;
    bridge.ensureMeetingDoc.mockImplementationOnce(async (payload) => {
      started.open();
      await finish.wait;
      return create(payload);
    });
    const scan = service.scanDue(due);
    await started.wait;
    try {
      const [otherScan, manual] = await Promise.allSettled([
        service.scanDue(due), service.synchronize(occurrenceId, captain, undefined, due),
      ]);
      expect(otherScan.status).toBe('fulfilled');
      expect(manual.status).toBe('rejected');
      if (manual.status === 'rejected') {
        expect(manual.reason).toBeInstanceOf(ConflictException);
        expect(manual.reason.message).toBe('会议文档正在同步中，请稍候刷新');
      }
    } finally {
      finish.open();
      await scan;
    }
    expect(bridge.ensureMeetingDoc).toHaveBeenCalledTimes(1);
    expect(notices).toHaveLength(members.length);
    expect(notices.map(n => n.targetUserId)).toContain('新成员');
    expect(meetingDetails(event, '2026-12-02', '08:00').due).toBe('2026-11-25T09:00');
  });

  it('桥接超时后重试复用幂等键，已建页更名失败保留改期和页面，可再次同步', async () => {
    const { service, event, first, bridge, rows } = setup();
    const { occurrenceId } = await first();
    bridge.ensureMeetingDoc.mockRejectedValueOnce(new Error('建页超时'));
    await expect(service.synchronize(occurrenceId, captain)).rejects.toThrow('建页超时');
    await service.synchronize(occurrenceId, captain);
    expect(bridge.ensureMeetingDoc.mock.calls.map(([p]) => p.idempotencyKey)).toEqual(Array(2).fill('orbit:occurrence:' + occurrenceId));
    bridge.updateMeetingDocTitle.mockRejectedValueOnce(new Error('更名超时'));
    const moved = await service.synchronize(occurrenceId, captain, { startDate: '2026-12-08' });
    expect(moved).toMatchObject({ startDate: '2026-12-08', docStatus: MeetingDocStatus.FAILED, linkedDoc: { pageId: 'p' } });
    event.autoDocEnabled = false;
    await service.scanDue(new Date('2027-01-01T12:00:00+08:00'));
    expect(rows.get(occurrenceId)?.docTitle).toBe('乐程双周会-2026.12.8');
    expect(bridge.ensureMeetingDoc).toHaveBeenCalledTimes(2);
  });

  it('未启用自动化时队长仍可手动建页，改期沿用建页队长同步标题', async () => {
    const { service, event, first, bridge } = setup();
    event.autoDocEnabled = false;
    event.autoDocActorId = null;
    const { occurrenceId } = await first();
    await service.synchronize(occurrenceId, captain);
    await service.synchronize(occurrenceId, member, { startDate: '2026-12-06' });
    expect(bridge.ensureMeetingDoc).toHaveBeenCalledTimes(1);
    expect(bridge.updateMeetingDocTitle).toHaveBeenCalledWith({ pageId: 'p', title: '乐程双周会-2026.12.6', actorSsoSub: captain.userId });
  });

  it('校验配置人、手动触发人、改期人及队长权限回收，允许普通成员配置重复周期', async () => {
    const { event, service, first, bridge, members, rows } = setup();
    const { occurrenceId } = await first();
    expect(() => applySettings(member, event, { autoDocRootFolder: '其它' })).toThrow(ForbiddenException);
    expect(() => applySettings(member, event, { recurrenceType: Frequency.WEEKLY })).not.toThrow();
    expect(() => applySettings({ ...captain, isTestAccount: true }, event, { autoDocEnabled: true })).toThrow(ForbiddenException);
    await expect(service.synchronize(occurrenceId, member)).rejects.toThrow(ForbiddenException);
    await expect(service.synchronize(occurrenceId, { ...member, userId: '其他人' }, { cancelled: true })).rejects.toThrow(ForbiddenException);
    for (const role of ['studio:admin', 'other:captain', 'studio:economy-admin']) {
      const admin = { ...captain, roles: [role], permissions: [] };
      expect(() => applySettings(admin, event, { autoDocEnabled: true })).toThrow(ForbiddenException);
      await expect(service.synchronize(occurrenceId, admin)).rejects.toThrow(ForbiddenException);
    }
    members[0].roles = ['studio:admin'];
    await service.scanDue(due);
    expect(rows.get(occurrenceId)?.docError).toContain('失去权限');
    expect(bridge.ensureMeetingDoc).not.toHaveBeenCalled();
    members.shift();
    await expect(service.synchronize(occurrenceId, captain)).rejects.toThrow('失去权限');
    expect(bridge.ensureMeetingDoc).not.toHaveBeenCalled();
  });

  it('两阶段短事务在外部 HTTP 期间释放事务锁，并发改期后自动触发标题再校准', async () => {
    const { service, first, bridge, rows, getActiveTransactions } = setup();
    const { occurrenceId } = await first();
    let releaseHttp!: () => void;
    const httpStarted = new Promise<void>((resolve) => {
      bridge.ensureMeetingDoc.mockImplementationOnce(async (payload: EnsureMeetingDocInput) => {
        // 断言进入外部 HTTP 时，数据库事务已经提交释放
        expect(getActiveTransactions()).toBe(0);
        resolve();
        await new Promise<void>((done) => { releaseHttp = done; });
        return { pageId: 'p-slow', slugId: 's', spaceSlug: 'team', pageUrl: '/team/p-slow', title: payload.title, created: true, grantedCount: 2 };
      });
    });

    const syncingPromise = service.synchronize(occurrenceId, captain, undefined, due);
    await httpStarted;

    // 外部 HTTP 阻塞期间，并发对同一场次改期不会被锁阻塞，立即落库新时间
    const rescheduled = await service.synchronize(occurrenceId, member, { startDate: '2026-12-10' }, due);
    expect(rescheduled.startDate).toBe('2026-12-10');
    expect(bridge.ensureMeetingDoc).toHaveBeenCalledTimes(1);

    // 放行慢 HTTP 后，短事务 2 发现当前最新预期标题已变化，自动补一轮改名校准到 2026.12.10
    releaseHttp();
    const synced = await syncingPromise;
    expect(synced.docStatus).toBe(MeetingDocStatus.READY);
    expect(synced.linkedDoc?.title).toBe('乐程双周会-2026.12.10');
    expect(bridge.updateMeetingDocTitle).toHaveBeenCalledWith({
      pageId: 'p-slow',
      actorSsoSub: captain.userId,
      title: '乐程双周会-2026.12.10',
    });
    expect(rows.get(occurrenceId)?.docSyncingUntil).toBeNull();
  });

  it('周期收敛按锁内最新前缀计算标题，提交后改名，恢复原前缀时清除过期失败状态', async () => {
    const { service, event, first, bridge, rows, getActiveTransactions } = setup();
    const { occurrenceId: id } = await first();
    await service.synchronize(id, captain, undefined, due);
    const oldEvent = { ...event };
    event.autoDocTitlePrefix = '新前缀';
    const rename = bridge.updateMeetingDocTitle.getMockImplementation()!;
    bridge.updateMeetingDocTitle.mockImplementationOnce(async input => {
      expect(getActiveTransactions()).toBe(0);
      return rename(input);
    });
    await service.reconcileSeriesUpdate(oldEvent, { prefixChanged: true });
    expect(rows.get(id)?.docTitle).toBe('新前缀-2026.12.5');
    Object.assign(rows.get(id)!, { docStatus: MeetingDocStatus.FAILED, docRetryCount: 2,
      docError: '旧标题更名失败', docNextRetryAt: due });
    await service.reconcileSeriesUpdate(oldEvent, { prefixChanged: true });
    expect(rows.get(id)).toMatchObject({
      docStatus: MeetingDocStatus.READY, docRetryCount: 0, docError: null, docNextRetryAt: null,
    });
    expect(bridge.updateMeetingDocTitle).toHaveBeenCalledTimes(1);
  });

  it('慢建页后的补偿改名仍获完整租期，退避从改名失败的时刻开始', async () => {
    const { service, first, bridge, rows } = setup();
    const { occurrenceId: id } = await first();
    const clock = spyOn(Date, 'now').mockReturnValue(1000);
    const create = bridge.ensureMeetingDoc.getMockImplementation()!;
    bridge.ensureMeetingDoc.mockImplementationOnce(async (payload) => {
      clock.mockReturnValue(31_000);
      await service.synchronize(id, member, { startDate: '2026-12-06' }, due);
      return create(payload);
    });
    bridge.updateMeetingDocTitle.mockImplementationOnce(async () => {
      expect(rows.get(id)?.docSyncingUntil?.getTime()).toBe(due.getTime() + 75_000);
      clock.mockReturnValue(41_000);
      throw new Error('改名超时');
    });
    try {
      await expect(service.synchronize(id, captain, undefined, due)).rejects.toThrow('改名超时');
      expect(rows.get(id)?.docNextRetryAt?.getTime()).toBe(due.getTime() + 100_000);
    } finally { clock.mockRestore(); }
  });

  it('失败退避跳过冷却期重试、不可自愈错误停止自动重试且杜绝重复广播，队长重存配置后恢复', async () => {
    const { service, event, first, bridge, hub, members, rows } = setup();
    const { occurrenceId } = await first();
    const t0 = new Date('2026-12-02T09:00:00+08:00');

    // 1. 桥接 503 可重试错误：进入 1 分钟退避，冷却期内再次 scanDue 不打接口也不发广播
    bridge.ensureMeetingDoc.mockRejectedValueOnce(new DocBridgeError('会议文档同步失败（HTTP 503）', { upstreamStatus: 503, retryable: true }));
    await service.scanDue(t0);
    expect(bridge.ensureMeetingDoc).toHaveBeenCalledTimes(1);
    const pushCountAfterFirstFail = hub.pushToUser.mock.calls.length + hub.broadcast.mock.calls.length;
    expect(rows.get(occurrenceId)?.docRetryCount).toBe(1);

    await service.scanDue(new Date(t0.getTime() + 30_000));
    expect(bridge.ensureMeetingDoc).toHaveBeenCalledTimes(1);
    expect(hub.pushToUser.mock.calls.length + hub.broadcast.mock.calls.length).toBe(pushCountAfterFirstFail);

    // 2. 超过 1 分钟后重试若遇 400 不可自愈错误，直接停止自动重试
    bridge.ensureMeetingDoc.mockRejectedValueOnce(new DocBridgeError('会议文档同步失败（HTTP 400：参数无效）', { upstreamStatus: 400, retryable: false }));
    await service.scanDue(new Date(t0.getTime() + 61_000));
    expect(bridge.ensureMeetingDoc).toHaveBeenCalledTimes(2);
    expect(rows.get(occurrenceId)?.docNextRetryAt).toBeNull();
    const pushCountAfter400 = hub.pushToUser.mock.calls.length + hub.broadcast.mock.calls.length;

    await service.scanDue(new Date(t0.getTime() + 24 * 3_600_000));
    expect(bridge.ensureMeetingDoc).toHaveBeenCalledTimes(2);
    expect(hub.pushToUser.mock.calls.length + hub.broadcast.mock.calls.length).toBe(pushCountAfter400);

    // 3. 队长重新保存配置触发 reconcileSeriesUpdate 后，清除退避状态并恢复扫描同步
    await service.reconcileSeriesUpdate(event, { resetRetry: true });
    await service.scanDue(new Date(t0.getTime() + 24 * 3_600_000));
    expect(bridge.ensureMeetingDoc).toHaveBeenCalledTimes(3);
    expect(rows.get(occurrenceId)?.docStatus).toBe(MeetingDocStatus.READY);

    // 4. 队长失权后：首次标记失权，后续扫描不反复广播
    const occ2 = (await service.expand(event, '2026-12-19', '2026-12-19'))[0]!;
    members[0].roles = ['member'];
    const due2 = new Date('2026-12-16T09:00:00+08:00');
    await service.scanDue(due2);
    const pushAfterLostRole = hub.pushToUser.mock.calls.length + hub.broadcast.mock.calls.length;
    await service.scanDue(new Date(due2.getTime() + 120_000));
    expect(hub.pushToUser.mock.calls.length + hub.broadcast.mock.calls.length).toBe(pushAfterLostRole);
    expect(rows.get(occ2.occurrenceId)).toMatchObject({
      docError: expect.stringContaining('失去权限'), docStatus: MeetingDocStatus.FAILED,
      docNextRetryAt: null, docRetryCount: MAX_AUTO_DOC_RETRIES,
    });
  });

  it('旧管理员标记不授予改期权限，日历管理员可改期、配置、建页与取消', async () => {
    const { service, event, first, members } = setup();
    const { occurrenceId } = await first();
    const oldAdmin = { ...captain, roles: ['studio:admin'], permissions: [] };
    await expect(service.synchronize(occurrenceId, oldAdmin, { cancelled: true }, before)).rejects.toThrow(ForbiddenException);
    const admin = { ...captain, isCaptain: false, roles: ['studio:studio-admin'] };
    members[0].roles = admin.roles;
    const moved = await service.synchronize(occurrenceId, admin, { startDate: '2026-12-06' }, before);
    expect(moved.startDate).toBe('2026-12-06');
    applySettings(admin, event, { autoDocEnabled: true });
    expect((await service.synchronize(occurrenceId, admin, undefined, due)).docStatus).toBe(MeetingDocStatus.READY);
    expect((await service.synchronize(occurrenceId, admin, { cancelled: true }, before)).cancelled).toBe(true);
  });

  it('meetingDetails 同星期且时间相等严格提前 7 天，成员空白 displayName 自动兜底', async () => {
    const { service, event, first, bridge, members } = setup();
    // 2026-12-02 是周三，配置周三 09:00 创建；开会也是周三 09:00 时应提前到上周三 2026-11-25T09:00
    expect(meetingDetails(event, '2026-12-02', '09:00').due).toBe('2026-11-25T09:00');
    // 全天会议配置周三 00:00 创建同样提前 7 天
    expect(meetingDetails({ ...event, allDay: true, autoDocCreateTime: '00:00' }, '2026-12-02', '00:00').due).toBe('2026-11-25T00:00');
    // 空白 displayName 兜底测试
    expect(resolveMeetingMemberName({ userId: 'u1', username: '  alice  ', displayName: '   ' })).toBe('alice');
    expect(resolveMeetingMemberName({ userId: 'u2', username: '   ', displayName: '   ' })).toBe('u2');

    members[1].displayName = '   ';
    const { occurrenceId } = await first();
    await service.synchronize(occurrenceId, captain, undefined, due);
    expect(bridge.ensureMeetingDoc.mock.calls[0][0].members).toEqual([
      { ssoSub: '甲', name: 'a', handle: 'a' },
      { ssoSub: '乙', name: 'b', handle: 'b' },
    ]);
  });

  it('StudioCalendarService.update 修改单次文档会议时间保留并发写入的 attendeeResponses，且 studio:admin 不 403', async () => {
    const { service: occService, event, first, roster, hub } = setup();
    event.recurrenceType = Frequency.NONE;
    event.attendeeResponses = { 甲: 'accepted' };
    await first();

    const eventRepo = {
      findOne: async () => ({
        ...event,
        attendeeUserIds: [...event.attendeeUserIds],
        attendeeGrades: [...event.attendeeGrades],
        attendeeResponses: { ...event.attendeeResponses },
      }),
      save: async (e: StudioCalendarEventEntity) => {
        Object.assign(event, e);
        return event;
      },
    } as unknown as Repository<StudioCalendarEventEntity>;

    const studioService = new StudioCalendarService(
      eventRepo,
      {} as Repository<MemberBusySnapshotEntity>,
      roster as unknown as RosterService,
      hub as unknown as RealtimeHub,
      occService,
    );

    // 模拟在 StudioCalendarService.update 读取 existing 之后、短事务 1 加锁之前，并发 rsvp 写入了乙的回复
    const origUpdateSingle = occService.updateSingleEvent.bind(occService);
    spyOn(occService, 'updateSingleEvent').mockImplementation(async (eventId, origDate, user, change, mutate, opts) => {
      event.attendeeResponses = { ...event.attendeeResponses, 乙: 'accepted' };
      return origUpdateSingle(eventId, origDate, user, change, mutate, opts);
    });

    const studioAdmin = {
      userId: '管理员',
      username: 'admin',
      displayName: '管理员',
      avatar: '',
      isCaptain: false,
      permissions: [OrbitPermission.CalendarManage],
      isStudio: true,
      organizations: ['studio'],
      roles: ['studio:studio-admin'],
    } as AuthUser;

    const updated = await studioService.update(studioAdmin, event.id, {
      startDate: '2026-12-06',
      endDate: '2026-12-06',
    });
    expect(updated.startDate).toBe('2026-12-06');
    expect(updated.attendeeResponses).toEqual({ 甲: 'accepted', 乙: 'accepted' });
  });
});

describe('LecDoc 会议文档桥接', () => {
  it('两条请求使用内部令牌和约定字段，兼容裸响应与 data 包装，透传下游错误体并区分 4xx/5xx 可重试性', async () => {
    const bridge = new DocBridgeService({ lecDocInternalUrl: 'http://lec-doc', lecDocInternalToken: '仅用于测试' } as AppConfig);
    const page = { pageId: 'p', slugId: 's', spaceSlug: 'team', pageUrl: '/team/p', title: '会议', created: true, grantedCount: 1 };
    const fetch = spyOn(globalThis, 'fetch');
    const longText = '错误详情'.repeat(200);
    fetch
      .mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(Response.json({ data: { ...page, updated: true } }))
      .mockResolvedValueOnce(Response.json({ pageId: 'p' }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: ['成员姓名不能为空', '目录名无效'] }), { status: 400 }))
      .mockResolvedValueOnce(new Response(longText, { status: 503 }));
    try {
      const input = { idempotencyKey: 'orbit:occurrence:' + randomUUID(), actorSsoSub: '队长', members: [], folderPath: ['会议'], title: '会议' };
      expect(await bridge.ensureMeetingDoc(input)).toEqual(page);
      const update = { pageId: 'p', actorSsoSub: '队长', title: '新标题' };
      expect((await bridge.updateMeetingDocTitle(update)).updated).toBe(true);
      for (const [index, route, body] of [[0, 'orbit-ensure-meeting-doc', input], [1, 'orbit-update-doc-title', update]] as const) {
        const [url, request] = fetch.mock.calls[index];
        expect(url).toBe('http://lec-doc/api/lec/pages/internal/' + route);
        expect(request).toMatchObject({ method: 'POST', headers: { 'X-Orbit-Internal-Token': '仅用于测试' }, body: JSON.stringify(body) });
      }
      await expect(bridge.ensureMeetingDoc(input)).rejects.toThrow('同步失败');

      let err400: unknown;
      try {
        await bridge.ensureMeetingDoc(input);
      } catch (e) {
        err400 = e;
      }
      expect(err400).toBeInstanceOf(DocBridgeError);
      expect((err400 as DocBridgeError).retryable).toBe(false);
      expect((err400 as DocBridgeError).upstreamStatus).toBe(400);
      expect((err400 as DocBridgeError).message).toContain('成员姓名不能为空；目录名无效');

      let err503: unknown;
      try {
        await bridge.updateMeetingDocTitle(update);
      } catch (e) {
        err503 = e;
      }
      expect(err503).toBeInstanceOf(DocBridgeError);
      expect((err503 as DocBridgeError).retryable).toBe(true);
      expect((err503 as DocBridgeError).upstreamStatus).toBe(503);
      expect((err503 as DocBridgeError).message).toContain('HTTP 503');
      expect((err503 as DocBridgeError).message.length).toBeLessThan(560);
    } finally { fetch.mockRestore(); }
  });
});
