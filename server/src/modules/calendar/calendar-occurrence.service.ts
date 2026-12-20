import { NotificationSignal, CalendarSignal, NotificationKind } from '../../common/business-enums.js';
import { randomUUID } from 'node:crypto';
import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, DataSource, type EntityManager, In, IsNull, LessThanOrEqual, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { hasPermission, OrbitPermission, type AuthUser } from '../auth/auth.types.js';
import { RosterService, type MemberDTO } from '../roster/roster.service.js';
import { DocBridgeError, DocBridgeService } from '../notifications/docbridge.service.js';
import { NotificationEntity } from '../notifications/entities/notification.entity.js';
import { RealtimeHub } from '../realtime/realtime.hub.js';
import { CalendarOccurrenceEntity } from './entities/calendar-occurrence.entity.js';
import { StudioCalendarEventEntity } from './entities/studio-calendar-event.entity.js';
import { MeetingDocStatus } from './calendar.enums.js';
import { addDays, chinaNow, daysBetween, meetingDetails, occursOn, originalDates } from './recurrence.js';
import { calendarOccurrenceService_apply } from './calendarOccurrenceMethods.js';
import { isEligibleForAutoRetry, resolveMeetingMemberName, effectiveTimes, occurrenceInfo } from './calendarOccurrenceShared.js';
import type { OccurrenceChange, LockedEventMutator, ExternalDocSyncTask, ExternalSyncOutcome } from './calendarOccurrenceShared.js';
export { DOC_RETRY_BACKOFF_MINUTES, MAX_AUTO_DOC_RETRIES, computeNextDocRetry, resolveMeetingMemberName, effectiveTimes, occurrenceInfo } from './calendarOccurrenceShared.js';
export type { OccurrenceChange, LockedEventMutator } from './calendarOccurrenceShared.js';

@Injectable()
export class CalendarOccurrenceService {
  readonly logger = new Logger(CalendarOccurrenceService.name);
  scanning = false;
  constructor(
    @InjectRepository(CalendarOccurrenceEntity) readonly occurrences: Repository<CalendarOccurrenceEntity>,
    @InjectRepository(StudioCalendarEventEntity) readonly events: Repository<StudioCalendarEventEntity>,
    readonly db: DataSource,
    readonly roster: RosterService,
    readonly bridge: DocBridgeService,
    readonly hub: RealtimeHub,
  ) {}

  /** 补齐窗口内首次出现的实例；同时加载从窗口外移入的场次。并发插入由唯一键收敛。 */
  async expand(event: StudioCalendarEventEntity, from: string, to: string) {
    const map = await this.expandMany([event], from, to);
    return map.get(event.id) ?? [];
  }

  /** 批量展开多条日程在时间窗内的场次，避免 list() 与 scanDue() 中的 N+1 查询。 */
  async expandMany(events: StudioCalendarEventEntity[], from: string, to: string) {
    const detailed = await this.expandManyWithEntities(events, from, to);
    const result = new Map<string, Array<ReturnType<typeof occurrenceInfo>>>();
    for (const [eventId, items] of detailed.entries()) {
      result.set(eventId, items.map((item) => item.info));
    }
    return result;
  }

  async expandManyWithEntities(events: StudioCalendarEventEntity[], from: string, to: string) {
    const result = new Map<
      string,
      Array<{ row: CalendarOccurrenceEntity; info: ReturnType<typeof occurrenceInfo> }>
    >();
    if (events.length === 0) {
      return result;
    }

    const eventIds = events.map((event) => event.id);
    const maxSpan = events.reduce((max, event) => Math.max(max, daysBetween(event.startDate, event.endDate)), 0);
    const earliest = addDays(from, -maxSpan);
    const eventFilter = eventIds.length === 1 ? eventIds[0]! : In(eventIds);

    const existingRows = await this.occurrences.find({
      where: [
        { eventId: eventFilter, originalDate: Between(earliest, to) },
        { eventId: eventFilter, overrideStartDate: LessThanOrEqual(to), overrideEndDate: MoreThanOrEqual(from) },
      ],
    });

    const rowsByEvent = new Map<string, CalendarOccurrenceEntity[]>();
    for (const row of existingRows) {
      const list = rowsByEvent.get(row.eventId) ?? [];
      list.push(row);
      rowsByEvent.set(row.eventId, list);
    }

    const missingPairs: Array<{ eventId: string; originalDate: string }> = [];
    for (const event of events) {
      const dates = originalDates(event, from, to);
      const currentRows = rowsByEvent.get(event.id) ?? [];
      const known = new Set(currentRows.map((row) => row.originalDate));
      for (const date of dates) {
        if (!known.has(date)) {
          missingPairs.push({ eventId: event.id, originalDate: date });
        }
      }
    }

    if (missingPairs.length > 0) {
      const createdRows = await this.materializePairs(missingPairs);
      for (const row of createdRows) {
        const list = rowsByEvent.get(row.eventId) ?? [];
        if (!list.some((item) => item.id === row.id)) {
          list.push(row);
          rowsByEvent.set(row.eventId, list);
        }
      }
    }

    for (const event of events) {
      const currentRows = rowsByEvent.get(event.id) ?? [];
      const visible = currentRows
        .filter((row) => !row.cancelled && (row.docPageId || row.overrideStartDate || occursOn(event, row.originalDate)))
        .map((row) => ({ row, info: occurrenceInfo(event, row) }))
        .filter((item) => item.info.startDate <= to && item.info.endDate >= from);
      result.set(event.id, visible);
    }
    return result;
  }

  async materialize(eventId: string, dates: string[]) {
    return this.materializePairs(dates.map((originalDate) => ({ eventId, originalDate })));
  }

  async materializePairs(pairs: Array<{ eventId: string; originalDate: string }>) {
    if (pairs.length === 0) return [];
    await this.occurrences
      .createQueryBuilder()
      .insert()
      .values(pairs.map((pair) => ({ id: randomUUID(), eventId: pair.eventId, originalDate: pair.originalDate })))
      .orIgnore()
      .execute();

    const uniqueEventIds = Array.from(new Set(pairs.map((pair) => pair.eventId)));
    const uniqueDates = Array.from(new Set(pairs.map((pair) => pair.originalDate)));
    const eventFilter = uniqueEventIds.length === 1 ? uniqueEventIds[0]! : In(uniqueEventIds);
    const fetched = await this.occurrences.findBy({
      eventId: eventFilter,
      originalDate: In(uniqueDates),
    });
    const wanted = new Set(pairs.map((pair) => `${pair.eventId}::${pair.originalDate}`));
    return fetched.filter((row) => wanted.has(`${row.eventId}::${row.originalDate}`));
  }

  findSingle(event: StudioCalendarEventEntity) {
    return this.occurrences.findOneBy({ eventId: event.id, originalDate: event.startDate });
  }

  /** 批量查询单次文档会议的首场记录，消除无范围 list() 的 N+1 查询。 */
  async findSingles(events: StudioCalendarEventEntity[]): Promise<Map<string, CalendarOccurrenceEntity>> {
    const map = new Map<string, CalendarOccurrenceEntity>();
    if (events.length === 0) return map;
    const eventIds = events.map((event) => event.id);
    const dates = Array.from(new Set(events.map((event) => event.startDate)));
    const rows = await this.occurrences.findBy({
      eventId: eventIds.length === 1 ? eventIds[0]! : In(eventIds),
      originalDate: In(dates),
    });
    const expectedDateByEvent = new Map(events.map((event) => [event.id, event.startDate]));
    for (const row of rows) {
      if (expectedDateByEvent.get(row.eventId) === row.originalDate) {
        map.set(row.eventId, row);
      }
    }
    return map;
  }

  /**
   * 旧版单次编辑接口也沿用首次场次；在短事务 1 行锁内对最新实体应用变更函数，
   * 杜绝覆写并发 rsvp() 原子写入的 attendeeResponses（Lost Update）。
   */
  async updateSingleEvent(
    eventId: string,
    originalDate: string,
    user: AuthUser,
    change: OccurrenceChange,
    mutateEvent: LockedEventMutator,
    options?: { resetDocRetry?: boolean },
  ): Promise<{ event: StudioCalendarEventEntity; occurrence: ReturnType<typeof occurrenceInfo> }> {
    const existing = await this.occurrences.findOneBy({ eventId, originalDate });
    const row = existing ?? (await this.materialize(eventId, [originalDate]))[0]!;
    return this.apply(row.id, user, change, new Date(), mutateEvent, options);
  }

  /**
   * 日程主表更新后的场次状态收敛：
   * - 日历管理员重存 autoDoc* 配置时清空失败退避状态，让扫描/同步立即恢复；
   * - 单次文档会议转为周期日程时清理未建页场次的旧覆盖字段；
   * - 修改标题前缀后对已建页场次标记待校准并尝试同步新标题。
   */
  async reconcileSeriesUpdate(
    event: StudioCalendarEventEntity,
    options: { resetRetry?: boolean; convertedToRecurring?: boolean; prefixChanged?: boolean },
  ): Promise<void> {
    if (!options.resetRetry && !options.convertedToRecurring && !options.prefixChanged) {
      return;
    }
    const renameIds = await this.db.transaction(async (manager) => {
      const lockedEvent = await manager.findOne(StudioCalendarEventEntity, {
        where: { id: event.id, deletedAt: IsNull() },
        lock: { mode: 'pessimistic_read' },
      });
      if (!lockedEvent) return [];
      const repo = manager.getRepository(CalendarOccurrenceEntity);
      const rows = await repo.find({
        where: { eventId: lockedEvent.id, cancelled: false },
        order: { id: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      });

      const toSave: CalendarOccurrenceEntity[] = [];
      const pendingRenames: string[] = [];

      for (const row of rows) {
        let dirty = false;
        if (options.convertedToRecurring && !row.docPageId && row.overrideStartDate) {
          row.overrideStartDate = null;
          row.overrideEndDate = null;
          row.overrideStartTime = null;
          row.overrideEndTime = null;
          dirty = true;
        }
        if (options.resetRetry || options.prefixChanged) {
          if (
            row.docRetryCount !== 0 ||
            row.docNextRetryAt !== null ||
            row.docStatus === MeetingDocStatus.FAILED
          ) {
            row.docRetryCount = 0;
            row.docNextRetryAt = null;
            if (row.docStatus === MeetingDocStatus.FAILED) {
              row.docStatus = MeetingDocStatus.PENDING;
              row.docError = null;
            }
            dirty = true;
          }
        }
        if (options.prefixChanged && row.docPageId) {
          const times = effectiveTimes(lockedEvent, row);
          const expectedTitle = meetingDetails(lockedEvent, times.startDate, times.startTime).title;
          if (row.docTitle !== expectedTitle) {
            row.docStatus = MeetingDocStatus.PENDING;
            row.docError = null;
            dirty = true;
          }
          if (row.docStatus === MeetingDocStatus.PENDING) pendingRenames.push(row.id);
        }
        if (dirty) {
          toSave.push(row);
        }
      }

      if (toSave.length > 0) {
        await repo.save(toSave);
      }
      return pendingRenames;
    });

    for (const occurrenceId of renameIds) {
      try {
        await this.synchronize(occurrenceId, undefined, undefined);
      } catch (error) {
        this.logger.warn(`修改标题前缀后同步场次 ${occurrenceId} 失败：${String(error)}`);
      }
    }
  }

  /** 两阶段短事务 + 租约抢占；手动生成、改期和多副本定时任务共享同一套状态转移。 */
  async synchronize(id: string, user?: AuthUser, change?: OccurrenceChange, now = new Date()) {
    const result = await this.apply(id, user, change, now);
    return result.occurrence;
  }

  async apply(id: string, user: AuthUser | undefined, change: OccurrenceChange | undefined, now: Date, mutateEvent?: LockedEventMutator, options?: { resetDocRetry?: boolean }): Promise<{ event: StudioCalendarEventEntity; occurrence: ReturnType<typeof occurrenceInfo> }> { return calendarOccurrenceService_apply.call(this, id, user, change, now, mutateEvent, options); }

  /** 在数据库事务之外执行 LecDoc HTTP 调用，避免持锁阻塞并发写入与耗尽连接池。 */
  async executeExternalDocSync(task: ExternalDocSyncTask): Promise<ExternalSyncOutcome> {
    let createdPage: ExternalSyncOutcome['createdPage'] = null;
    let finalTitle: string | null = task.docTitle;
    try {
      let currentPageId = task.pageId;
      let currentTitle = task.docTitle;
      if (!currentPageId) {
        const page = await this.bridge.ensureMeetingDoc({
          idempotencyKey: `orbit:occurrence:${task.occurrenceId}`,
          actorSsoSub: task.actor.userId,
          spaceKind: 'internal',
          title: task.title,
          folderPath: task.folderPath,
          summary: {
            scheduledDate: task.times.startDate,
            timeRange: task.allDay ? '全天' : `${task.times.startTime} - ${task.times.endTime}`,
            location: task.location,
            description: task.description,
          },
          members: task.invited.map((m) => ({
            ssoSub: m.userId,
            name: resolveMeetingMemberName(m),
            handle: m.username,
          })),
          sectionPrompts: task.sectionPrompts.length ? task.sectionPrompts : ['本期进展', '待讨论的问题', '下期计划'],
        });
        createdPage = page;
        currentPageId = page.pageId;
        currentTitle = page.title;
        finalTitle = page.title;
      }
      // 远端可能已成功建页但上一次响应丢失，复用返回的页并校准到最新场次日期。
      if (currentPageId && currentTitle !== task.title) {
        const updated = await this.bridge.updateMeetingDocTitle({
          pageId: currentPageId,
          title: task.title,
          actorSsoSub: task.actor.userId,
        });
        finalTitle = updated.title;
      }
      return { createdPage, finalTitle, error: null };
    } catch (error) {
      return { createdPage, finalTitle, error };
    }
  }

  async dispatchRealtime(
    notices: NotificationEntity[],
    changed: boolean,
    allMembers: boolean,
    recipients: Set<string>,
    occurrenceId: string,
  ): Promise<void> {
    if (notices.length > 0) {
      await Promise.all(
        notices.map((n) =>
          this.hub.pushToUser(n.targetUserId!, {
            type: NotificationSignal.Created,
            payload: { ...n, isRead: false },
          }),
        ),
      );
    }
    if (changed) {
      const signal = { type: CalendarSignal.StudioCalendarOccurrenceChanged, payload: { occurrenceId } };
      if (allMembers) {
        await this.hub.broadcast(signal);
      } else {
        await Promise.all(Array.from(recipients, (uid) => this.hub.pushToUser(uid, signal)));
      }
    }
  }

  @Interval(60_000)
  async scanDue(now = new Date()) {
    if (this.scanning) return;
    this.scanning = true;
    try {
      // 已建页改名失败或并发改期遗留待校准的场次仍需补偿，严格遵循退避间隔与上限。
      const pendingOrFailedTitles = await this.occurrences.find({
        select: { id: true, docStatus: true, docRetryCount: true, docNextRetryAt: true, docSyncingUntil: true },
        where: [
          { docStatus: MeetingDocStatus.FAILED, docPageId: Not(IsNull()), cancelled: false, event: { deletedAt: IsNull() } },
          { docStatus: MeetingDocStatus.PENDING, docPageId: Not(IsNull()), cancelled: false, event: { deletedAt: IsNull() } },
        ],
      });
      const attempted = new Set<string>();
      for (const row of pendingOrFailedTitles) {
        if (!isEligibleForAutoRetry(row, now)) continue;
        attempted.add(row.id);
        try {
          await this.synchronize(row.id, undefined, undefined, now);
        } catch (error) {
          this.logger.warn(`场次 ${row.id} 重试更名失败：${String(error)}`);
        }
      }

      const today = chinaNow(now).slice(0, 10);
      const events = await this.events.findBy({ autoDocEnabled: true, deletedAt: IsNull() });
      if (events.length === 0) return;

      const expandedMap = await this.expandManyWithEntities(events, today, addDays(today, 7));
      for (const event of events) {
        try {
          const items = expandedMap.get(event.id) ?? [];
          for (const { row, info } of items) {
            if (attempted.has(info.occurrenceId)) continue;
            if (!isEligibleForAutoRetry(row, now)) continue;
            if (!info.linkedDoc && Date.parse(info.autoDocDueAt) > now.getTime()) continue;
            const expectedTitle = meetingDetails(event, info.startDate, info.startTime).title;
            if (info.linkedDoc && info.linkedDoc.title === expectedTitle && row.docStatus === MeetingDocStatus.READY) {
              continue;
            }
            await this.synchronize(info.occurrenceId, undefined, undefined, now);
          }
        } catch (error) {
          this.logger.warn(`周期日程 ${event.id} 同步失败：${String(error)}`);
        }
      }
    } finally {
      this.scanning = false;
    }
  }
}

