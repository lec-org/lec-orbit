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
import { punchTeamOpsController_ledgerSummary, punchTeamOpsController_ackNotification, punchTeamOpsController_getNoticeReadStatus, punchTeamOpsController_queryScopedNotificationsWithAck } from './punchTeamOpsMethods2.js';
import type { PunchTeamOpsController } from './punch-team-ops.controller.js';
import { CreateLedgerSchema, excludeTestLedgerAuthor } from './punchTeamOpsShared.js';
import type { SseSubscriber } from './punchTeamOpsShared.js';

export async function punchTeamOpsController_listLedger(this: PunchTeamOpsController, user: PunchAuthUser, rawFrom?: string, rawTo?: string, rawType?: string, rawStatus?: string, rawCategory?: string, rawLimit?: string) {
    const limit = Math.min(Math.max(Number.parseInt(rawLimit ?? '100', 10) || 100, 1), 500);
    const qb = this.ledgerRepo
      .createQueryBuilder('e')
      .where('e.team_id = :teamId', { teamId: user.teamId });
    if (!user.isTestAccount) {
      qb.andWhere(excludeTestLedgerAuthor('e.created_by'));
    }

    if (rawType === 'income' || rawType === 'expense') {
      qb.andWhere('e.type = :type', { type: rawType });
    }
    if (rawStatus === 'active' || rawStatus === 'voided') {
      qb.andWhere('e.status = :status', { status: rawStatus });
    }
    if (rawCategory?.trim()) {
      qb.andWhere('e.category = :category', { category: rawCategory.trim() });
    }
    if (rawFrom) {
      const fromDate = new Date(rawFrom);
      if (!Number.isNaN(fromDate.getTime())) qb.andWhere('e.occurred_at >= :from', { from: fromDate });
    }
    if (rawTo) {
      const toDate = new Date(rawTo);
      if (!Number.isNaN(toDate.getTime())) qb.andWhere('e.occurred_at <= :to', { to: toDate });
    }

    const items = await qb
      .orderBy('e.occurred_at', 'DESC')
      .addOrderBy('e.created_at', 'DESC')
      .take(limit)
      .getMany();
    return { items };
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
export async function punchTeamOpsController_createLedger(this: PunchTeamOpsController, user: PunchAuthUser, rawBody: unknown) {
    const input = CreateLedgerSchema.parse(rawBody);
    const id = input.requestKey
      ? createHash('sha256').update(`${user.teamId}:${input.requestKey}`).digest('hex').slice(0, 24)
      : newObjectIdHex();
    const now = new Date();
    const rec = this.ledgerRepo.create({
      id,
      teamId: user.teamId,
      occurredAt: new Date(input.occurredAt),
      type: input.type,
      status: LedgerEntryState.Active,
      amountCents: input.amountCents,
      category: input.category,
      counterparty: input.counterparty ?? null,
      note: input.note ?? null,
      proofFileName: input.proofFileName ?? null,
      proofFileMimeType: input.proofFileMimeType?.toLowerCase() ?? null,
      proofFileBase64: input.proofFileBase64 ?? null,
      createdBy: user.userId,
      reversalOfEntryId: null,
      voidedAt: null,
      voidedBy: null,
      voidReason: null,
      createdAt: now,
      updatedAt: now,
    });
    const existing = await this.insertLedgerEntry(rec);
    if (existing && (
      existing.reversalOfEntryId !== null ||
      existing.occurredAt.getTime() !== rec.occurredAt.getTime() ||
      existing.type !== rec.type || existing.amountCents !== rec.amountCents ||
      existing.category !== rec.category || existing.counterparty !== rec.counterparty ||
      existing.note !== rec.note || existing.proofFileName !== rec.proofFileName ||
      existing.proofFileMimeType !== rec.proofFileMimeType || existing.proofFileBase64 !== rec.proofFileBase64
    )) {
      throw new ConflictException('请求键已用于不同的账本流水');
    }
    return existing ?? rec;
  }

