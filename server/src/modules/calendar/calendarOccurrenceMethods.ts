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
import type { CalendarOccurrenceService } from './calendar-occurrence.service.js';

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


export async function calendarOccurrenceService_apply(this: CalendarOccurrenceService, id: string, user: AuthUser | undefined, change: OccurrenceChange | undefined, now: Date, mutateEvent?: LockedEventMutator, options?: { resetDocRetry?: boolean }): Promise<{ event: StudioCalendarEventEntity; occurrence: ReturnType<typeof occurrenceInfo> }> {
    const startedAtWallMs = Date.now();
    const manual = Boolean(user && !change);

    // ── 短事务 1：仅本地 DB 读写（先锁 event 再锁 occurrence），抢占租约后立即释放连接与行锁 ──
    const phase1 = await this.db.transaction(async (manager) => {
      const repo = manager.getRepository(CalendarOccurrenceEntity);
      const ref = await repo.findOneBy({ id });
      if (!ref) {
        throw new NotFoundException('日程场次不存在');
      }

      let event = await manager.findOne(StudioCalendarEventEntity, {
        where: { id: ref.eventId, deletedAt: IsNull() },
        lock: { mode: mutateEvent ? 'pessimistic_write' : 'pessimistic_read' },
      });
      if (!event) {
        throw new NotFoundException('本场次已移除');
      }

      const row = await repo.findOneOrFail({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      // 所有存在性判断一律基于加锁后的最新 event 和 row
      if (!row.docPageId && !row.overrideStartDate && !occursOn(event, row.originalDate)) {
        throw new NotFoundException('本场次已移除');
      }

      // 发起人可改期或取消自己的场次，手动建页另需日历管理权限。
      if (user) {
        if (user.isTestAccount) {
          throw new ForbiddenException('当前账号无权操作本场次');
        }
        if (change) {
          const canEditOccurrence = event.creatorId === user.userId || hasPermission(user, OrbitPermission.CalendarManage);
          if (!canEditOccurrence) {
            throw new ForbiddenException('当前账号无权操作本场次');
          }
        } else if (!user.isStudio || !hasPermission(user, OrbitPermission.CalendarManage)) {
          throw new ForbiddenException('仅具有日历管理权限的正式成员可手动生成会议文档');
        }
      }

      const beforeSnapshot = snapshotOccurrenceState(row);

      if (mutateEvent) {
        await mutateEvent(event, manager);
        event = await manager.save(StudioCalendarEventEntity, event);
      }

      const leaseActive = Boolean(row.docSyncingUntil && row.docSyncingUntil.getTime() > now.getTime());
      if (manual && leaseActive) {
        throw new ConflictException('会议文档正在同步中，请稍候刷新');
      }

      let retryStateReset = false;
      if (options?.resetDocRetry || manual) {
        if (row.docRetryCount !== 0 || row.docNextRetryAt !== null) {
          row.docRetryCount = 0;
          row.docNextRetryAt = null;
          retryStateReset = true;
        }
      }

      if (change) {
        applyOccurrenceChange(event, row, change);
      }
      if (manual && row.cancelled) {
        throw new BadRequestException('该场次已取消');
      }

      const times = effectiveTimes(event, row);
      const details = meetingDetails(event, times.startDate, times.startTime);
      const needRename = Boolean(row.docPageId && row.docTitle !== details.title);
      const needCreate = !row.docPageId && (manual || (event.autoDocEnabled && chinaNow(now) >= details.due));
      const wantsSync = !row.cancelled && (needCreate || needRename);
      if (!wantsSync && !row.cancelled && row.docPageId && row.docTitle === details.title &&
          (row.docStatus !== MeetingDocStatus.READY || row.docError !== null ||
           row.docRetryCount !== 0 || row.docNextRetryAt !== null || retryStateReset)) {
        row.docStatus = MeetingDocStatus.READY;
        row.docError = null;
        row.docRetryCount = 0;
        row.docNextRetryAt = null;
        row.docUpdatedAt = now;
        retryStateReset = true;
      }
      const localChanged = hasMaterialChange(beforeSnapshot, row);

      // 自动扫描命中失败记录时，在行锁内二次确认退避门禁，不重复打接口也不发广播
      if (wantsSync && !manual && !change && !isEligibleForAutoRetry(row, now)) {
        if (retryStateReset) {
          await repo.save(row);
        }
        return {
          event,
          info: occurrenceInfo(event, row),
          changed: false,
          recipients: new Set<string>(),
          allMembers: false,
          syncTask: null as ExternalDocSyncTask | null,
        };
      }

      if (leaseActive || !wantsSync) {
        if (localChanged || retryStateReset) {
          await repo.save(row);
        }
        const members = localChanged ? await this.roster.listActive(manager, true) : [];
        const scope = localChanged
          ? collectInvitedMembers(event, members)
          : { inviteAll: false, invited: [], recipients: new Set<string>() };
        return {
          event,
          info: occurrenceInfo(event, row),
          changed: localChanged,
          recipients: scope.recipients,
          allMembers: scope.inviteAll,
          syncTask: null as ExternalDocSyncTask | null,
        };
      }

      // 手动建页已核验本次请求的日历管理权限，花名册只确认在册；自动同步仍复核角色权限。
      const members = await this.roster.listActive(manager, true);
      const scope = collectInvitedMembers(event, members);
      const actorId = manual ? user!.userId : (event.autoDocActorId ?? row.docActorId);
      const actor = members.find((m) => m.userId === actorId &&
        (manual || this.roster.hasStoredPermission(m.roles, OrbitPermission.CalendarManage)));

      if (!actor) {
        // 日历管理权限被回收属于不可自愈业务错误：直接停止自动重试，无需发起外部 HTTP
        row.docStatus = MeetingDocStatus.FAILED;
        row.docError = DOC_PERMISSION_LOST_ERROR;
        row.docUpdatedAt = now;
        row.docSyncingUntil = null;
        row.docRetryCount = MAX_AUTO_DOC_RETRIES;
        row.docNextRetryAt = null;
        const changed = hasMaterialChange(beforeSnapshot, row);
        await repo.save(row);
        return {
          event,
          info: occurrenceInfo(event, row),
          changed,
          recipients: scope.recipients,
          allMembers: scope.inviteAll,
          syncTask: null as ExternalDocSyncTask | null,
        };
      }

      // 抢占同步租约并提交短事务 1
      row.docSyncingUntil = new Date(now.getTime() + DOC_SYNC_LEASE_MS);
      await repo.save(row);

      const syncTask: ExternalDocSyncTask = {
        occurrenceId: row.id,
        actor,
        invited: scope.invited,
        title: details.title,
        folderPath: details.folderPath,
        times,
        allDay: event.allDay,
        location: event.location,
        description: event.description,
        sectionPrompts: [...event.autoDocSectionPrompts],
        pageId: row.docPageId,
        docTitle: row.docTitle,
        leaseUntil: row.docSyncingUntil,
      };

      return {
        event,
        info: occurrenceInfo(event, row),
        changed: localChanged,
        recipients: scope.recipients,
        allMembers: scope.inviteAll,
        syncTask,
      };
    });

    if (!phase1.syncTask) {
      await this.dispatchRealtime([], phase1.changed, phase1.allMembers, phase1.recipients, id);
      if (manual && phase1.info.docError) {
        throw new BadGatewayException(phase1.info.docError);
      }
      return { event: phase1.event, occurrence: phase1.info };
    }

    // ── 事务外执行外部 HTTP + 短事务 2 落库（若期间并发改期导致标题滞后，自动补一轮改名校准） ──
    let currentTask: ExternalDocSyncTask | null = phase1.syncTask;
    let finalEvent = phase1.event;
    let finalInfo = phase1.info;
    let lastOwnsLease = false;
    let lastStillSyncing = false;
    let lastSyncError: unknown;
    let anyMaterialChange = phase1.changed;
    let canNotify = true;
    const allNotices: NotificationEntity[] = [];

    type Phase2Result = {
      event: StudioCalendarEventEntity;
      info: ReturnType<typeof occurrenceInfo>;
      notices: NotificationEntity[];
      changed: boolean;
      canNotify: boolean;
      ownsLease: boolean;
      stillSyncing: boolean;
      syncError: unknown;
      followUpTask: ExternalDocSyncTask | null;
    };

    for (let round = 0; round < 2 && currentTask; round += 1) {
      const task: ExternalDocSyncTask = currentTask;
      const outcome = await this.executeExternalDocSync(task);

      const phase2: Phase2Result = await this.db.transaction(async (manager): Promise<Phase2Result> => {
        const repo = manager.getRepository(CalendarOccurrenceEntity);
        const ref = await repo.findOneBy({ id: task.occurrenceId });
        if (!ref) {
          return {
            canNotify: false,
            ownsLease: false,
            stillSyncing: false,
            syncError: outcome.error,
            event: finalEvent,
            info: finalInfo,
            notices: [] as NotificationEntity[],
            changed: false,
            followUpTask: null as ExternalDocSyncTask | null,
          };
        }
        const event = await manager.findOne(StudioCalendarEventEntity, {
          where: { id: ref.eventId, deletedAt: IsNull() },
          lock: { mode: 'pessimistic_read' },
        });
        const row = await repo.findOneOrFail({
          where: { id: task.occurrenceId },
          lock: { mode: 'pessimistic_write' },
        });

        const phase2Now = new Date(now.getTime() + Math.max(0, Date.now() - startedAtWallMs));
        const ownsLease = row.docSyncingUntil?.getTime() === task.leaseUntil.getTime();
        const beforeWrite = snapshotOccurrenceState(row);
        const roundNotices: NotificationEntity[] = [];
        let followUpTask: ExternalDocSyncTask | null = null;

        // 即使后续改名失败，只要 ensureMeetingDoc 已返回有效页面就先绑定，防止丢页与重复建页
        const isFirstBind = !row.docPageId;
        if (outcome.createdPage && isFirstBind) {
          row.docActorId = task.actor.userId;
          row.docPageId = outcome.createdPage.pageId;
          row.docSlugId = outcome.createdPage.slugId;
          row.docUrl = outcome.createdPage.pageUrl;
          row.docTitle = outcome.finalTitle ?? outcome.createdPage.title;
          row.docCreatedAt = row.docCreatedAt ?? phase2Now;
          if (isFirstBind && event && !row.cancelled) {
            for (const member of task.invited) {
              roundNotices.push(
                manager.create(NotificationEntity, {
                  id: randomUUID(),
                  targetUserId: member.userId,
                  sourceApp: 'lec-doc',
                  eventType: NotificationKind.StudioCalendarDocumentReady,
                  title: '会议文档已生成',
                  body: row.docTitle,
                  createdAt: phase2Now,
                  payload: { occurrenceId: row.id, pageUrl: outcome.createdPage.pageUrl },
                }),
              );
            }
          }
        }

        // 过期请求只补绑首次返回的页面，当前持有者独占同步状态和租约的写入权。
        if (ownsLease) row.docSyncingUntil = null;
        if (ownsLease && !outcome.error) {
          if (outcome.finalTitle !== null) {
            row.docTitle = outcome.finalTitle;
          }
          row.docError = null;
          row.docRetryCount = 0;
          row.docNextRetryAt = null;
          row.docUpdatedAt = phase2Now;

          // 检查外部 HTTP 期间该场次是否被并发改期或修改了标题前缀
          if (event && !row.cancelled && row.docPageId) {
            const latestTimes = effectiveTimes(event, row);
            const latestDetails = meetingDetails(event, latestTimes.startDate, latestTimes.startTime);
            if (row.docTitle !== latestDetails.title) {
              row.docStatus = MeetingDocStatus.PENDING;
              if (round === 0) {
                row.docSyncingUntil = new Date(Math.max(task.leaseUntil.getTime() + 1, phase2Now.getTime() + DOC_SYNC_LEASE_MS));
                followUpTask = {
                  ...task,
                  title: latestDetails.title,
                  folderPath: latestDetails.folderPath,
                  times: latestTimes,
                  pageId: row.docPageId,
                  docTitle: row.docTitle,
                  leaseUntil: row.docSyncingUntil,
                };
              }
            } else {
              row.docStatus = MeetingDocStatus.READY;
            }
          } else {
            row.docStatus = MeetingDocStatus.READY;
          }
        } else if (ownsLease) {
          row.docStatus = MeetingDocStatus.FAILED;
          row.docError = outcome.error instanceof Error ? outcome.error.message : '会议文档同步失败';
          row.docUpdatedAt = phase2Now;
          const retryable = isRetryableSyncError(outcome.error);
          const nextRetry = computeNextDocRetry(row.docRetryCount ?? 0, retryable, phase2Now);
          row.docRetryCount = nextRetry.docRetryCount;
          row.docNextRetryAt = nextRetry.docNextRetryAt;
        }

        if (roundNotices.length > 0) {
          await manager.save(NotificationEntity, roundNotices);
        }
        if (ownsLease || (isFirstBind && outcome.createdPage)) await repo.save(row);

        const resolvedEvent = event ?? finalEvent;
        const changed = hasMaterialChange(beforeWrite, row);
        return {
          canNotify: Boolean(event && !row.cancelled),
          ownsLease,
          stillSyncing: Boolean(row.docSyncingUntil && row.docSyncingUntil.getTime() > phase2Now.getTime()),
          syncError: outcome.error,
          event: resolvedEvent,
          info: occurrenceInfo(resolvedEvent, row),
          notices: roundNotices,
          changed,
          followUpTask,
        };
      });

      finalEvent = phase2.event;
      finalInfo = phase2.info;
      lastOwnsLease = phase2.ownsLease;
      lastStillSyncing = phase2.stillSyncing;
      lastSyncError = phase2.syncError;
      allNotices.push(...phase2.notices);
      if (phase2.changed) {
        anyMaterialChange = true;
      }
      canNotify = phase2.canNotify;
      currentTask = phase2.followUpTask;
    }

    if (canNotify) await this.dispatchRealtime(allNotices, anyMaterialChange, phase1.allMembers, phase1.recipients, id);

    // 租约已被接管时，旧手动请求只向调用者报告结果，已绑定的页面仍可正常返回。
    if (manual && !lastOwnsLease && lastSyncError && !finalInfo.linkedDoc) {
      if (lastStillSyncing) throw new ConflictException('会议文档正在同步中，请稍候刷新');
      throw new BadGatewayException(lastSyncError instanceof Error ? lastSyncError.message : '会议文档同步失败');
    }
    if (manual && finalInfo.docError && (lastOwnsLease || !finalInfo.linkedDoc)) {
      throw new BadGatewayException(finalInfo.docError);
    }
    return { event: finalEvent, occurrence: finalInfo };
  }
