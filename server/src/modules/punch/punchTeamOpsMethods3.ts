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

const CreateEventSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().max(1000).optional(),
  eventAt: z.string().datetime(),
  status: z.enum(['planned', 'done', 'cancelled']).default(TeamEventState.Planned),
});

const UpdateEventSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(1000).nullable().optional(),
  eventAt: z.string().datetime().optional(),
  status: z.enum(['planned', 'done', 'cancelled']).optional(),
});

const LEDGER_PROOF_MAX_BYTES = 2 * 1024 * 1024;
const LEDGER_PROOF_MAX_BASE64_LEN = Math.ceil(LEDGER_PROOF_MAX_BYTES / 3) * 4;
const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** 账本凭证允许的安全 MIME 白名单：保留常见静态图片、PDF 与通用二进制，严格排除 HTML/SVG 等主动脚本类型。 */
const ALLOWED_LEDGER_PROOF_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/bmp',
  'image/heic',
  'image/heif',
  'application/pdf',
  'application/octet-stream',
]);

const CreateLedgerSchema = z.object({
  occurredAt: z.string().datetime(),
  type: z.enum(['income', 'expense']),
  amountCents: z.number().int().min(1).max(2_147_483_647),
  category: z.string().trim().min(1).max(64),
  counterparty: z.string().max(120).optional(),
  note: z.string().max(500).optional(),
  proofFileName: z.string().trim().min(1).max(200).optional(),
  proofFileMimeType: z.string().trim().min(1).max(100).optional(),
  proofFileBase64: z.string().trim().min(1).optional(),
  requestKey: z.string().trim().min(1).max(128).optional(),
}).superRefine((data, ctx) => {
  const hasAnyProof =
    data.proofFileName !== undefined ||
    data.proofFileMimeType !== undefined ||
    data.proofFileBase64 !== undefined;
  if (!hasAnyProof) return;

  // 凭证文件名、MIME 类型与 Base64 内容必须成对完整提供
  if (!data.proofFileName || !data.proofFileMimeType || !data.proofFileBase64) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '账本凭证的文件名、MIME 类型与 Base64 内容必须同时提供',
      path: ['proofFileBase64'],
    });
    return;
  }

  const normalizedMime = data.proofFileMimeType.toLowerCase();
  if (!ALLOWED_LEDGER_PROOF_MIMES.has(normalizedMime)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '不支持的账本凭证文件类型，仅支持常见图片、PDF 或通用二进制文件',
      path: ['proofFileMimeType'],
    });
  }

  const base64 = data.proofFileBase64;
  if (base64.length > LEDGER_PROOF_MAX_BASE64_LEN) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '账本凭证解码体积不能超过 2 MiB',
      path: ['proofFileBase64'],
    });
    return;
  }
  if (!STRICT_BASE64_RE.test(base64)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '账本凭证 Base64 格式无效',
      path: ['proofFileBase64'],
    });
    return;
  }
  const resolvePadding = () => {
    if (base64.endsWith('==')) {
      return 2;
    }
    if (base64.endsWith('=')) {
      return 1;
    }
    return 0;
  };
  const padding = resolvePadding();
  const decodedBytes = (base64.length / 4) * 3 - padding;
  if (decodedBytes <= 0 || decodedBytes > LEDGER_PROOF_MAX_BYTES) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '账本凭证解码体积不能超过 2 MiB',
      path: ['proofFileBase64'],
    });
  }
});

const VoidLedgerSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

const ReverseLedgerSchema = z.object({
  note: z.string().trim().max(500).optional(),
  requestKey: z.string().trim().min(1).max(128).optional(),
});

const ProcessReportSchema = z.object({
  status: z.enum(['open', 'processed']).optional(),
  processingStatus: z.enum(['open', 'processed']).optional(),
  note: z.string().trim().max(2000).optional(),
  processingNote: z.string().trim().max(2000).optional(),
});

function csvText(value: string): string {
  const safe = /^[\t\r\n]|^\s*[=+\-@＝＋－＠]/u.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

const CreateReportSchema = z.object({
  description: z.string().trim().min(1).max(2000),
  requestKey: z.string().max(128).optional(),
});

const AdminNoticeSchema = z.object({
  title: z.string().trim().min(1).max(120),
  message: z.string().trim().min(1).max(2000),
  audience: z.enum(['team_members', 'team_admin']).default('team_members'),
  requestKey: z.string().max(128).optional(),
});

const ALLOWED_REPORT_IMAGE_TYPES = new Map<string, string>([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
]);

const REPORT_IMAGE_FILENAME_RE = /^[0-9a-f-]{36}\.(jpg|png|webp)$/;

interface UploadedBinaryFile {
  buffer?: Buffer;
  mimetype?: string;
  size?: number;
}

interface SseSubscriber {
  user: PunchAuthUser;
  send: (event: string, data: unknown) => void;
}

/** 校验上传图片的文件头魔数，防止伪造 MIME 类型上传非图片内容。 */
function matchesImageMagic(buf: Buffer, mime: string): boolean {
  if (buf.length < 12) return false;
  if (mime === 'image/jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mime === 'image/png') {
    return (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    );
  }
  if (mime === 'image/webp') {
    return buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  return false;
}

/** 明细、汇总、趋势和导出共用经办人可见范围。列名只来自本仓查询或 TypeORM。 */
function excludeTestLedgerAuthor(createdByColumn: string) {
  return `NOT EXISTS (SELECT 1 FROM punch_users actor WHERE actor.id = ${createdByColumn} AND actor.status = 'test')`;
}

/** 按东八区提取账本聚合桶键（YYYY-MM-DD 或 YYYY-MM）。 */
function formatShanghaiBucket(date: Date, granularity: 'day' | 'month'): string {
  const shifted = new Date(date.getTime() + 8 * 3600 * 1000);
  const yyyy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  if (granularity === 'month') return `${yyyy}-${mm}`;
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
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

