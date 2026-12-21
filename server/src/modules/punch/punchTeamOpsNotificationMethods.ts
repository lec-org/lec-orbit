import { LedgerDirection, PunchNotificationKind, ReceiptFilter, LedgerEntryState, PunchMemberState, TeamEventState } from '../../common/business-enums.js';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Inject, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Param, Patch, Post, Query, Req, Res, UnsupportedMediaTypeException, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-node';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Raw, Repository } from 'typeorm';
import { z } from 'zod';
import { collectOverview } from '../../common/overview.js';
import { APP_CONFIG } from '../../config/env.config.js';
import type { AppConfig } from '../../config/env.config.js';
import { hasPermission, OrbitPermission } from '../auth/auth.types.js';
import { S3StorageService } from '../storage/s3-storage.service.js';
import { PunchNotificationEntity, PunchNotificationReceiptEntity, PunchReportEntity, PunchTeamEventEntity, PunchTeamLedgerEntryEntity } from './entities/punch-collab.entities.js';
import type { PunchReportImageMeta } from './entities/punch-collab.entities.js';
import { PunchUserEntity } from './entities/punch-core.entities.js';
import { RequirePunchPermissions, PunchAuthGuard, PunchCurrentUser } from './punch-auth.guard.js';
import type { PunchAuthUser } from './punch-auth.guard.js';
import { newObjectIdHex } from './punch-shared.util.js';
import type { PunchTeamOpsController } from './punch-team-ops.controller.js';
import { ReverseLedgerSchema, CreateReportSchema, AdminNoticeSchema, ALLOWED_REPORT_IMAGE_TYPES, matchesImageMagic, excludeTestLedgerAuthor, formatShanghaiBucket, CreateLedgerSchema } from './punchTeamOpsShared.js';
import type { UploadedBinaryFile, SseSubscriber } from './punchTeamOpsShared.js';
import { punchTeamOpsController_createReport } from './punchTeamOpsReportMethods.js';
import { punchTeamOpsController_reverseLedger, punchTeamOpsController_ledgerTrend, punchTeamOpsController_ledgerSummary } from './punchTeamOpsLedgerMethods.js';


export async function punchTeamOpsController_createAdminNotice(this: PunchTeamOpsController, user: PunchAuthUser, rawBody: unknown) {
    if (user.isTestAccount) {
      throw new ForbiddenException('受控测试账号不可向正式成员群发全员通知');
    }
    const input = AdminNoticeSchema.parse(rawBody);
    const deliveryKey = input.requestKey
      ? `notice:${user.teamId}:${user.userId}:${input.requestKey}`
      : null;
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          title: input.title,
          message: input.message,
          audience: input.audience,
        }),
      )
      .digest('hex');

    if (deliveryKey) {
      const existing = await this.notifRepo.findOne({ where: { deliveryKey } });
      if (existing) {
        if (existing.requestHash && existing.requestHash !== requestHash) {
          throw new ConflictException('同一请求标识不能发送不同的群发通知');
        }
        return existing;
      }
    }

    const id = newObjectIdHex();
    const members = await this.userRepo.find({ where: { teamId: user.teamId, status: PunchMemberState.Active } });
    const recipientUserIds = members.filter((m) => Boolean(m.logtoUserId)).map((m) => m.id);
    const rec = this.notifRepo.create({
      id,
      teamId: user.teamId,
      userId: null,
      audience: input.audience,
      recipientUserIds,
      deliveryKey,
      requestHash,
      type: PunchNotificationKind.AdminNotice,
      title: input.title,
      message: input.message,
      payload: { noticeId: randomUUID() },
      sourceType: 'admin_notice',
      sourceId: input.requestKey ?? id,
      createdBy: user.userId,
      acknowledgedAt: null,
      createdAt: new Date(),
    });
    const saved = await this.notifRepo.save(rec);
    this.broadcastNotificationChange(user.teamId, {
      permission: input.audience === 'team_admin' ? OrbitPermission.PunchNoticeSend : undefined,
    });
    return saved;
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

export function punchTeamOpsController_streamNotifications(this: PunchTeamOpsController, user: PunchAuthUser, req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let closed = false;
    const writeEvent = (event: string, data: unknown) => {
      if (closed || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const subscriber: SseSubscriber = { user, send: writeEvent };
    this.sseSubscribers.add(subscriber);

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      clearTimeout(maxLifetime);
      this.sseSubscribers.delete(subscriber);
      if (!res.writableEnded) res.end();
    };

    const heartbeat = setInterval(() => {
      if (closed) return;
      writeEvent('heartbeat', {});
    }, 30_000);
    heartbeat.unref();

    // 最长保持 1 小时连接后由前端 EventSource 自动重连刷新鉴权态
    const maxLifetime = setTimeout(cleanup, 3600 * 1000);
    maxLifetime.unref();

    req.on('close', cleanup);
    writeEvent('connected', {});
  }
