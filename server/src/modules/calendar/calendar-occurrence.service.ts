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

export interface OccurrenceChange {
  startDate?: string;
  endDate?: string;
  startTime?: string;
  endTime?: string;
  cancelled?: boolean;
}

/** 单次编辑模式下的事件实体变更回调（在行锁短事务内应用于最新实体，杜绝 Lost Update）。 */
export type LockedEventMutator = (
  lockedEvent: StudioCalendarEventEntity,
  manager: EntityManager,
) => Promise<void> | void;

/** 外部 HTTP 同步租约时长（45 秒，覆盖建页+改名最坏耗时并防止死锁残留）。 */
const DOC_SYNC_LEASE_MS = 45_000;

/** 失败后指数退避间隔（分钟）：1m -> 5m -> 15m -> 60m -> 6h。 */
export const DOC_RETRY_BACKOFF_MINUTES = [1, 5, 15, 60, 360] as const;

/** 自动重试最大次数上限，达到后停止自动扫描，需日历管理员重存配置或手动重试恢复。 */
export const MAX_AUTO_DOC_RETRIES = 6;

const DOC_PERMISSION_LOST_ERROR = '会议文档配置人或建页人已失去权限，请日历管理员重新保存配置';

interface OccurrenceMaterialSnapshot {
  overrideStartDate: string | null;
  overrideEndDate: string | null;
  overrideStartTime: string | null;
  overrideEndTime: string | null;
  cancelled: boolean;
  docPageId: string | null;
  docTitle: string | null;
  docStatus: MeetingDocStatus;
  docError: string | null;
}

interface ExternalDocSyncTask {
  occurrenceId: string;
  actor: MemberDTO;
  invited: MemberDTO[];
  title: string;
  folderPath: string[];
  times: ReturnType<typeof effectiveTimes>;
  allDay: boolean;
  location: string;
  description: string;
  sectionPrompts: string[];
  pageId: string | null;
  docTitle: string | null;
  leaseUntil: Date;
}

interface ExternalSyncOutcome {
  createdPage: {
    pageId: string;
    slugId: string;
    title: string;
    pageUrl: string;
    created: boolean;
  } | null;
  finalTitle: string | null;
  error: unknown;
}

function snapshotOccurrenceState(row: CalendarOccurrenceEntity): OccurrenceMaterialSnapshot {
  return {
    overrideStartDate: row.overrideStartDate ?? null,
    overrideEndDate: row.overrideEndDate ?? null,
    overrideStartTime: row.overrideStartTime ?? null,
    overrideEndTime: row.overrideEndTime ?? null,
    cancelled: Boolean(row.cancelled),
    docPageId: row.docPageId ?? null,
    docTitle: row.docTitle ?? null,
    docStatus: row.docStatus,
    docError: row.docError ?? null,
  };
}

/** 仅当场次时间、取消态、文档绑定或错误状态相对处理前发生实质变更时才触发实时推送。 */
function hasMaterialChange(before: OccurrenceMaterialSnapshot, row: CalendarOccurrenceEntity): boolean {
  return (
    before.overrideStartDate !== (row.overrideStartDate ?? null) ||
    before.overrideEndDate !== (row.overrideEndDate ?? null) ||
    before.overrideStartTime !== (row.overrideStartTime ?? null) ||
    before.overrideEndTime !== (row.overrideEndTime ?? null) ||
    before.cancelled !== Boolean(row.cancelled) ||
    before.docPageId !== (row.docPageId ?? null) ||
    before.docTitle !== (row.docTitle ?? null) ||
    before.docStatus !== row.docStatus ||
    before.docError !== (row.docError ?? null)
  );
}

/** 根据失败次数与错误是否可自愈，计算下一次自动退避重试时间。 */
export function computeNextDocRetry(
  currentRetryCount: number,
  retryable: boolean,
  now: Date,
): { docRetryCount: number; docNextRetryAt: Date | null } {
  if (!retryable) {
    return { docRetryCount: MAX_AUTO_DOC_RETRIES, docNextRetryAt: null };
  }
  const nextCount = Math.min(currentRetryCount + 1, MAX_AUTO_DOC_RETRIES);
  if (nextCount >= MAX_AUTO_DOC_RETRIES) {
    return { docRetryCount: nextCount, docNextRetryAt: null };
  }
  const backoffIndex = Math.min(nextCount - 1, DOC_RETRY_BACKOFF_MINUTES.length - 1);
  const minutes = DOC_RETRY_BACKOFF_MINUTES[backoffIndex]!;
  return {
    docRetryCount: nextCount,
    docNextRetryAt: new Date(now.getTime() + minutes * 60_000),
  };
}

/** 判断某条失败记录在当前时刻是否满足自动退避重试条件。 */
function isEligibleForAutoRetry(
  row: Pick<CalendarOccurrenceEntity, 'docStatus' | 'docRetryCount' | 'docNextRetryAt' | 'docSyncingUntil'>,
  now: Date,
): boolean {
  if (row.docSyncingUntil && row.docSyncingUntil.getTime() > now.getTime()) {
    return false;
  }
  if (row.docStatus !== MeetingDocStatus.FAILED) {
    return true;
  }
  const retryCount = row.docRetryCount ?? 0;
  if (retryCount >= MAX_AUTO_DOC_RETRIES) {
    return false;
  }
  if (!row.docNextRetryAt) {
    // retryCount === 0 且无退避时间表示已重置或历史迁移数据，允许立即重试；否则为已停止自动重试
    return retryCount === 0;
  }
  return row.docNextRetryAt.getTime() <= now.getTime();
}

function isRetryableSyncError(error: unknown): boolean {
  if (error instanceof DocBridgeError) {
    return error.retryable;
  }
  return true;
}

/** 构造跨仓成员显示名，先做 trim 再逐级兜底，防止空白字符串触发 LecDoc 400 校验拒绝。 */
export function resolveMeetingMemberName(member: Pick<MemberDTO, 'userId' | 'username' | 'displayName'>): string {
  const display = member.displayName?.trim();
  if (display) return display;
  const username = member.username?.trim();
  if (username) return username;
  return member.userId;
}

export function effectiveTimes(event: StudioCalendarEventEntity, row: CalendarOccurrenceEntity) {
  return {
    startDate: row.overrideStartDate ?? row.originalDate,
    endDate: row.overrideEndDate ?? addDays(row.originalDate, daysBetween(event.startDate, event.endDate)),
    startTime: row.overrideStartTime ?? event.startTime,
    endTime: row.overrideEndTime ?? event.endTime,
  };
}

export function occurrenceInfo(event: StudioCalendarEventEntity, row: CalendarOccurrenceEntity) {
  const times = effectiveTimes(event, row);
  const linkedDoc = row.docPageId ? { pageId: row.docPageId, slugId: row.docSlugId!, title: row.docTitle!, pageUrl: row.docUrl! } : null;
  return {
    ...times, occurrenceId: row.id, originalDate: row.originalDate, seriesStartDate: event.startDate,
    seriesEndDate: event.endDate, seriesStartTime: event.startTime, seriesEndTime: event.endTime,
    cancelled: row.cancelled, linkedDoc, docStatus: row.docStatus, docError: row.docError,
    autoDocDueAt: meetingDetails(event, times.startDate, times.startTime).due + ':00+08:00',
  };
}

/** 只覆盖实际时间，跨天会议在只传开始日期时保留原时长。 */
function applyOccurrenceChange(event: StudioCalendarEventEntity, row: CalendarOccurrenceEntity, change: OccurrenceChange) {
  if (row.cancelled) {
    if (change.cancelled) return;
    throw new BadRequestException('该场次已取消');
  }
  if (change.cancelled) {
    row.cancelled = true;
    return;
  }
  const previous = effectiveTimes(event, row);
  const start = change.startDate ?? previous.startDate;
  const end = change.endDate ?? addDays(start, daysBetween(previous.startDate, previous.endDate));
  const startTime = change.startTime ?? previous.startTime;
  const endTime = change.endTime ?? previous.endTime;
  if (end < start || (!event.allDay && end === start && endTime <= startTime)) {
    throw new BadRequestException('结束时间须晚于开始时间');
  }
  Object.assign(row, { overrideStartDate: start, overrideEndDate: end, overrideStartTime: startTime, overrideEndTime: endTime });
}

function collectInvitedMembers(event: StudioCalendarEventEntity, members: MemberDTO[]) {
  const inviteAll = !event.attendeeGrades.length && !event.attendeeUserIds.length;
  const invited = members.filter(
    (m) =>
      inviteAll ||
      event.attendeeUserIds.includes(m.userId) ||
      (m.enrollYear !== null && event.attendeeGrades.includes(m.enrollYear)),
  );
  const recipients = new Set<string>([event.creatorId]);
  for (const member of invited) {
    recipients.add(member.userId);
  }
  return { inviteAll, invited, recipients };
}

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

