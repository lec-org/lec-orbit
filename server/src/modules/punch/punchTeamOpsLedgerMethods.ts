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
import { punchTeamOpsController_createAdminNotice, punchTeamOpsController_ackNotification, punchTeamOpsController_getNoticeReadStatus, punchTeamOpsController_queryScopedNotificationsWithAck } from './punchTeamOpsNotificationMethods.js';


export async function punchTeamOpsController_reverseLedger(this: PunchTeamOpsController, user: PunchAuthUser, entryId: string, rawBody: unknown) {
    const input = ReverseLedgerSchema.parse(rawBody ?? {});
    return this.ledgerRepo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(PunchTeamLedgerEntryEntity);
      const orig = await repo.findOne({
        where: { id: entryId.trim(), teamId: user.teamId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!orig) throw new NotFoundException('原账本记录不存在');
      const note = input.note || `冲正记录 ${orig.id}`;
      // 仅调用方显式传入 requestKey 时才按确定性哈希主键做幂等查重；
      // 未传 requestKey 时若历史冲正已被作废，在锁住 orig 并确认无有效冲正后生成新主键，支持重新冲正
      let id: string;
      if (input.requestKey) {
        id = createHash('sha256')
          .update(`reversal:${user.teamId}:${input.requestKey}`)
          .digest('hex')
          .slice(0, 24);
        const replay = await repo.findOne({ where: { id, teamId: user.teamId } });
        if (replay) {
          if (replay.reversalOfEntryId !== orig.id || replay.note !== note) {
            throw new ConflictException('请求键已用于不同的冲正流水');
          }
          return replay;
        }
      } else {
        id = newObjectIdHex();
      }
      if (orig.status !== LedgerEntryState.Active || orig.reversalOfEntryId) {
        throw new ConflictException('仅有效的原始流水可以冲正');
      }
      if (await repo.exists({ where: { teamId: user.teamId, reversalOfEntryId: orig.id, status: LedgerEntryState.Active } })) {
        throw new ConflictException('此流水已有有效的冲正记录');
      }
      const now = new Date();
      const rev = repo.create({
        id,
        teamId: user.teamId,
        occurredAt: now,
        type: orig.type === LedgerDirection.Income ? LedgerDirection.Expense : LedgerDirection.Income,
        status: LedgerEntryState.Active,
        amountCents: orig.amountCents,
        category: orig.category,
        counterparty: orig.counterparty,
        note,
        proofFileName: null,
        proofFileMimeType: null,
        proofFileBase64: null,
        createdBy: user.userId,
        reversalOfEntryId: orig.id,
        voidedAt: null,
        voidedBy: null,
        voidReason: null,
        createdAt: now,
        updatedAt: now,
      });
      const existing = await this.insertLedgerEntry(rev, repo);
      if (existing && (existing.reversalOfEntryId !== orig.id || existing.note !== rev.note)) {
        throw new ConflictException('请求键已用于不同的冲正流水');
      }
      return existing ?? rev;
    });
  }

export async function punchTeamOpsController_ledgerTrend(this: PunchTeamOpsController, user: PunchAuthUser, rawGranularity?: string, rawFrom?: string, rawTo?: string, rawType?: string, rawCategory?: string) {
    const granularity: 'day' | 'month' = rawGranularity === 'day' ? 'day' : 'month';
    // 显式投影趋势所需最小字段，排除 proof_file_base64 等大列（保留主键 e.id 防止 TypeORM 去重塌缩）
    const qb = this.ledgerRepo
      .createQueryBuilder('e')
      .select(['e.id', 'e.occurredAt', 'e.type', 'e.amountCents'])
      .where('e.team_id = :teamId', { teamId: user.teamId })
      .andWhere('e.status = :status', { status: 'active' });
    if (!user.isTestAccount) {
      qb.andWhere(excludeTestLedgerAuthor('e.created_by'));
    }

    if (rawType === 'income' || rawType === 'expense') {
      qb.andWhere('e.type = :type', { type: rawType });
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

    const rows = await qb.orderBy('e.occurred_at', 'ASC').getMany();
    const buckets = new Map<
      string,
      { bucketKey: string; incomeCents: number; expenseCents: number; netCents: number; entryCount: number }
    >();

    for (const r of rows) {
      const key = formatShanghaiBucket(r.occurredAt, granularity);
      const bucket = buckets.get(key) ?? {
        bucketKey: key,
        incomeCents: 0,
        expenseCents: 0,
        netCents: 0,
        entryCount: 0,
      };
      if (r.type === LedgerDirection.Income) bucket.incomeCents += r.amountCents;
      else bucket.expenseCents += r.amountCents;
      bucket.netCents = bucket.incomeCents - bucket.expenseCents;
      bucket.entryCount += 1;
      buckets.set(key, bucket);
    }

    return {
      items: [...buckets.values()].sort((a, b) => a.bucketKey.localeCompare(b.bucketKey)),
    };
  }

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
