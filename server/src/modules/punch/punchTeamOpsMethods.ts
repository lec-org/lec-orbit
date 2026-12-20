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


export async function punchTeamOpsController_createReport(this: PunchTeamOpsController, user: PunchAuthUser, rawBody: unknown, rawFiles: UploadedBinaryFile[] = []) {
    const input = CreateReportSchema.parse(rawBody);
    const files = Array.isArray(rawFiles) ? rawFiles.filter((f) => f?.buffer && f.buffer.length > 0) : [];
    if (files.length > 3) {
      throw new UnsupportedMediaTypeException('最多上传 3 张图片');
    }

    for (const f of files) {
      const mime = f.mimetype ?? '';
      if (!ALLOWED_REPORT_IMAGE_TYPES.has(mime) || !f.buffer || !matchesImageMagic(f.buffer, mime)) {
        throw new UnsupportedMediaTypeException('仅支持上传 JPEG / PNG / WebP 格式图片（单张不超过 3MB）');
      }
    }

    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          description: input.description,
          files: files.map((f) => ({
            type: f.mimetype,
            digest: createHash('sha256').update(f.buffer!).digest('hex'),
          })),
        }),
      )
      .digest('hex');

    if (input.requestKey) {
      const existing = await this.reportRepo.findOne({
        where: { teamId: user.teamId, reporterUserId: user.userId, requestKey: input.requestKey },
      });
      if (existing) {
        if (existing.requestHash && existing.requestHash !== requestHash) {
          throw new ConflictException('同一请求标识不能提交不同消息');
        }
        return existing;
      }
    }

    const uploaded: PunchReportImageMeta[] = [];
    const prefix = this.cfg.punchStorage.reportImagesPrefix;
    try {
      for (const f of files) {
        const id = randomUUID();
        const ext = ALLOWED_REPORT_IMAGE_TYPES.get(f.mimetype!)!;
        const filename = `${id}${ext}`;
        await this.s3Storage.putPunchPrivateObject(`${prefix}/${filename}`, f.buffer!, f.mimetype!);
        uploaded.push({
          id,
          filename,
          contentType: f.mimetype!,
          sizeBytes: f.buffer!.length,
        });
      }
    } catch (err) {
      await Promise.all(
        uploaded.map((img) => this.s3Storage.deletePunchPrivateObject(`${prefix}/${img.filename}`)),
      );
      throw err;
    }

    const now = new Date();
    const retentionMs = this.cfg.punchStorage.reportImageRetentionHours * 3600 * 1000;
    const imagesExpireAt = uploaded.length > 0 ? new Date(now.getTime() + retentionMs) : null;

    const rec = this.reportRepo.create({
      id: newObjectIdHex(),
      teamId: user.teamId,
      reporterUserId: user.userId,
      reporterUsername: user.username,
      reporterDisplayName: user.displayName,
      description: input.description,
      images: uploaded,
      imagesExpireAt,
      imagesPurgedAt: null,
      requestKey: input.requestKey ?? null,
      requestHash,
      notificationPending: false,
      processingStatus: 'open',
      processingNote: null,
      processedBy: null,
      processedByDisplayName: null,
      processedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    const saved = await this.reportRepo.save(rec);

    // 同步向管理员生成站内提醒并触发 SSE 刷新（受控测试账号提交的反馈不打扰正式管理员）
    if (!user.isTestAccount) {
      const notifId = newObjectIdHex();
      await this.notifRepo.save(
        this.notifRepo.create({
          id: notifId,
          teamId: user.teamId,
          userId: null,
          audience: 'team_admin',
          recipientUserIds: null,
          deliveryKey: `report:${saved.id}`,
          requestHash: null,
          type: PunchNotificationKind.ReportSubmitted,
          title: `${user.displayName} 提交了新反馈`,
          message: input.description.slice(0, 120),
          payload: {
            reportId: saved.id,
            imageCount: uploaded.length,
            imagesExpireAt: imagesExpireAt?.toISOString() ?? null,
          },
          sourceType: 'report',
          sourceId: saved.id,
          createdBy: user.userId,
          acknowledgedAt: null,
          createdAt: now,
        }),
      );
      this.broadcastNotificationChange(user.teamId, { permission: OrbitPermission.PunchReportManage });
    }

    return saved;
  }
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
