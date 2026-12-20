import { LedgerDirection, PunchNotificationKind, ReceiptFilter } from '../../common/business-enums.js';
import { LedgerEntryState, PunchMemberState, TeamEventState } from '../../common/business-enums.js';
/**
 * 团队协作运维模块（PostgreSQL TypeORM 版）：
 * 完整承接 LecPunch 的团队活动 (/team-events/*)、财务账本 (/team-ledger/*)、
 * 反馈举报 (/reports*)、站内通知 (/notifications/*) 与局域网会议 (/meet/token)。
 */
import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Inject,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UnsupportedMediaTypeException,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-node';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Raw, Repository } from 'typeorm';
import { z } from 'zod';
import { collectOverview } from '../../common/overview.js';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { hasPermission, OrbitPermission } from '../auth/auth.types.js';
import { S3StorageService } from '../storage/s3-storage.service.js';
import {
  PunchNotificationEntity,
  PunchNotificationReceiptEntity,
  PunchReportEntity,
  PunchTeamEventEntity,
  PunchTeamLedgerEntryEntity,
  type PunchReportImageMeta,
} from './entities/punch-collab.entities.js';
import { PunchUserEntity } from './entities/punch-core.entities.js';
import {
  RequirePunchPermissions,
  PunchAuthGuard,
  PunchCurrentUser,
  type PunchAuthUser,
} from './punch-auth.guard.js';
import { newObjectIdHex } from './punch-shared.util.js';
import { punchTeamOpsController_createReport, punchTeamOpsController_reverseLedger, punchTeamOpsController_ledgerTrend, punchTeamOpsController_createAdminNotice } from './punchTeamOpsMethods.js';
import type { PunchTeamOpsController } from './punch-team-ops.controller.js';
import { excludeTestLedgerAuthor } from './punchTeamOpsShared.js';

export async function punchTeamOpsController_ledgerSummary(this: PunchTeamOpsController, user: PunchAuthUser, rawFrom?: string, rawTo?: string, rawStatus?: string) {
    const qb = this.ledgerRepo
      .createQueryBuilder('e')
      .where('e.team_id = :teamId', { teamId: user.teamId });
    if (!user.isTestAccount) {
      qb.andWhere(excludeTestLedgerAuthor('e.created_by'));
    }

    if (rawStatus === 'voided') {
      qb.andWhere('e.status = :status', { status: 'voided' });
    } else if (rawStatus !== 'all') {
      qb.andWhere('e.status = :status', { status: 'active' });
    }
    if (rawFrom) {
      const fromDate = new Date(rawFrom);
      if (!Number.isNaN(fromDate.getTime())) qb.andWhere('e.occurred_at >= :from', { from: fromDate });
    }
    if (rawTo) {
      const toDate = new Date(rawTo);
      if (!Number.isNaN(toDate.getTime())) qb.andWhere('e.occurred_at <= :to', { to: toDate });
    }

    // 直接在数据库侧执行 SQL 聚合，避免加载 proof_file_base64 大字段导致全表 OOM
    const agg = await qb
      .select("COALESCE(SUM(CASE WHEN e.type = 'income' THEN e.amount_cents ELSE 0 END), 0)", 'incomeCents')
      .addSelect("COALESCE(SUM(CASE WHEN e.type = 'expense' THEN e.amount_cents ELSE 0 END), 0)", 'expenseCents')
      .addSelect('COUNT(*)', 'entryCount')
      .getRawOne<{
        incomeCents?: string | number;
        expenseCents?: string | number;
        entryCount?: string | number;
      }>();

    const incomeCents = Number(agg?.incomeCents ?? 0);
    const expenseCents = Number(agg?.expenseCents ?? 0);
    const entryCount = Number(agg?.entryCount ?? 0);
    const netCents = incomeCents - expenseCents;
    return {
      incomeCents,
      expenseCents,
      netCents,
      balanceCents: netCents,
      entryCount,
      count: entryCount,
    };
  }
export async function punchTeamOpsController_ackNotification(this: PunchTeamOpsController, user: PunchAuthUser, notificationId: string) {
    const cleanId = notificationId.trim();
    const notice = await this.scopedNotifications(user).andWhere('n.id = :id', { id: cleanId }).getOne();
    if (!notice) {
      throw new NotFoundException('通知不存在');
    }

    const now = new Date();
    // 个人通知同时更新主表 acknowledged_at，群发通知仅写 punch_notification_receipts
    if (notice.userId === user.userId && !notice.acknowledgedAt) {
      await this.notifRepo.update(
        { id: cleanId, teamId: user.teamId, userId: user.userId },
        { acknowledgedAt: now },
      );
    }
    await this.receiptRepo.query(
      `INSERT INTO punch_notification_receipts (id, notification_id, user_id, team_id, read_at)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (notification_id, user_id) DO NOTHING`,
      [newObjectIdHex(), cleanId, user.userId, user.teamId, now],
    );
    const receipt = await this.receiptRepo.findOne({
      where: { notificationId: cleanId, userId: user.userId },
    });
    const effectiveAck = notice.acknowledgedAt ?? receipt?.readAt ?? now;
    this.broadcastNotificationChange(user.teamId, { userId: user.userId });
    return {
      id: notice.id,
      teamId: notice.teamId,
      userId: notice.userId,
      audience: notice.audience,
      type: notice.type,
      title: notice.title,
      message: notice.message,
      payload: notice.payload,
      sourceType: notice.sourceType,
      sourceId: notice.sourceId,
      createdBy: notice.createdBy,
      createdAt: notice.createdAt.toISOString(),
      acknowledgedAt: effectiveAck.toISOString(),
    };
  }
export async function punchTeamOpsController_getNoticeReadStatus(this: PunchTeamOpsController, user: PunchAuthUser, notificationId: string) {
    const notice = await this.notifRepo.findOne({
      where: {
        id: notificationId.trim(),
        teamId: user.teamId,
        type: In(['admin.notice', 'attendance.record_marked']),
      },
    });
    if (!notice) throw new NotFoundException('通知不存在');

    const resolveRecipientIds = () => {
      if (notice.audience === 'team_members') {
        return notice.recipientUserIds ?? [];
      }
      if (notice.userId) {
        return [notice.userId];
      }
      return [];
    };
    const recipientIds = resolveRecipientIds();

    const [members, receipts] = await Promise.all([
      recipientIds.length > 0
        ? this.userRepo.find({ where: { id: In(recipientIds), teamId: user.teamId } })
        : Promise.resolve([]),
      this.receiptRepo.find({ where: { notificationId: notice.id, teamId: user.teamId } }),
    ]);

    const memberById = new Map(members.map((m) => [m.id, m]));
    const readByUser = new Map(receipts.map((r) => [r.userId, r.readAt]));

    return recipientIds.map((uid) => {
      const readAt = readByUser.get(uid) ?? (uid === notice.userId ? notice.acknowledgedAt : null);
      return {
        userId: uid,
        displayName: memberById.get(uid)?.displayName ?? '已移除成员',
        readAt: readAt ? readAt.toISOString() : null,
      };
    });
  }
export async function punchTeamOpsController_queryScopedNotificationsWithAck(this: PunchTeamOpsController, user: PunchAuthUser, opts?: { status?: `${ReceiptFilter}`; limit?: number; before?: string }) {
    const scoped = await this.scopedNotifications(user)
      .orderBy('n.created_at', 'DESC')
      .addOrderBy('n.id', 'DESC')
      .take(300)
      .getMany();

    if (scoped.length === 0) return [];

    const receipts = await this.receiptRepo.find({
      where: {
        teamId: user.teamId,
        userId: user.userId,
        notificationId: In(scoped.map((n) => n.id)),
      },
    });
    const receiptByNotifId = new Map(receipts.map((r) => [r.notificationId, r.readAt]));

    let merged = scoped.map((n) => {
      // 群发通知的已读状态必须取 punch_notification_receipts，绝不能只看主表 acknowledged_at
      const effectiveAck =
        receiptByNotifId.get(n.id) ?? (n.userId === user.userId ? n.acknowledgedAt : null);
      return {
        id: n.id,
        teamId: n.teamId,
        userId: n.userId,
        audience: n.audience,
        type: n.type,
        title: n.title,
        message: n.message,
        payload: n.payload,
        sourceType: n.sourceType,
        sourceId: n.sourceId,
        createdBy: n.createdBy,
        createdAt: n.createdAt.toISOString(),
        acknowledgedAt: effectiveAck ? effectiveAck.toISOString() : null,
      };
    });

    if (opts?.before) {
      const idx = merged.findIndex((i) => i.id === opts.before);
      if (idx >= 0) merged = merged.slice(idx + 1);
    }

    if (opts?.status === ReceiptFilter.Unacked) {
      merged = merged.filter((i) => i.acknowledgedAt === null);
    }

    const limit = Math.min(Math.max(opts?.limit ?? 80, 1), 100);
    return merged.slice(0, limit);
  }
