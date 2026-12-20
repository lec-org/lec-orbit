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
