import { MailVariableKind } from '../../common/business-enums.js';
import { MailDeliveryState } from '../../common/business-enums.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, type EntityManager, Repository } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import {
  MailMessageEntity,
  type MailMessageStatus,
} from './entities/mail-message.entity.js';
import { MailTemplateEntity } from './entities/mail-template.entity.js';
import {
  buildMailTemplateDescriptor,
  DEFAULT_DISCLAIMER,
  getDefaultTagForTemplate,
  getSystemMailTemplate,
  renderDynamicMailTemplate,
  SYSTEM_MAIL_TEMPLATES,
} from './mail-templates.js';
import type {
  MailActor,
  MailMessageDetailDto,
  MailMessageSummaryDto,
  MailStatusCounts,
  MailTemplateDescriptor,
  MailTemplateId,
  RenderedMailTemplate,
  SaveMailTemplateInput,
} from './mail.types.js';
import { MAIL_PROVIDER, MailDeliveryUncertainError, type MailProvider } from './providers/mail-provider.interface.js';
import { mailService_enqueueBatch, mailService_dispatchClaimedMessage, mailService_sanitizeTemplatePayload, mailService_createTemplate } from './mailMethods.js';
import type { MailService } from './mail.service.js';

export interface EnqueueMailInput {
  idempotencyKey: string;
  templateId: MailTemplateId;
  toEmail: string;
  toName?: string;
  subjectOverride?: string;
  replyTo?: string;
  tagName?: string;
  vars: Record<string, unknown>;
  batchId?: string | null;
}

export interface EnqueueBatchRecipient {
  toEmail: string;
  toName?: string;
  idempotencyKey?: string;
  subjectOverride?: string;
  vars: Record<string, unknown>;
}

export interface EnqueueBatchInput {
  batchKey: string;
  templateId: MailTemplateId;
  replyTo?: string;
  tagName?: string;
  recipients: EnqueueBatchRecipient[];
}

export interface ListMailMessagesQuery {
  status?: MailMessageStatus;
  batchId?: string;
  templateId?: string;
  toEmail?: string;
  limit?: number;
  offset?: number;
}

export interface DispatchBatchReport {
  recoveredStale: number;
  claimed: number;
  sent: number;
  failed: number;
  dead: number;
}

interface RawMailRow {
  id: string;
  idempotency_key: string;
  batch_id: string | null;
  source: string;
  template_id: string;
  tag_name: string;
  from_address: string;
  from_name: string;
  reply_to: string;
  to_email: string;
  to_name: string;
  subject: string;
  html_body: string;
  text_body: string;
  template_vars: Record<string, unknown> | null;
  status: MailMessageStatus;
  provider: string;
  provider_message_id: string;
  attempts: number;
  max_attempts: number;
  last_error: string;
  next_retry_at: Date | string;
  locked_at: Date | string | null;
  locked_by: string;
  sent_at: Date | string | null;
  created_by: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
}

const UNCERTAIN_DELIVERY_PREFIX = '投递状态未知';

function toDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  return value instanceof Date ? value : new Date(value);
}

function sanitizeHeaderText(value: string | undefined): string {
  return (value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function sanitizeMailTag(value: string): string {
  const tag = value.trim();
  if (tag && !/^[A-Za-z0-9_-]{1,64}$/.test(tag)) {
    throw new BadRequestException('邮件标签仅支持字母、数字、下划线及短横线，最多 64 字符');
  }
  return tag;
}

/**
 * 基于模板编码与 batchKey 派生确定性 UUID v5 作为批次编号：
 * 相同模板与批次幂等前缀在重复提交、追加收件人或并发重试时恒定映射到同一 batchId，
 * 避免全量去重后返回不存在任何记录的空 batchId 导致前端查询进度 404。
 */
export function deriveStableBatchId(templateCode: string, batchKey: string): string {
  const bytes = createHash('sha256')
    .update(`lec-orbit:mail-batch:v1:${templateCode}:${batchKey}`)
    .digest()
    .subarray(0, 16);
  // 写入 RFC 4122 UUID v5 版本位与变体位，确保满足 PostgreSQL UUID 与 Zod uuid() 校验
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

interface PendingSentWrite {
  id: string;
  provider: string;
  providerMessageId: string;
  maskedTo: string;
  sentAt: Date;
}

/**
 * 计算失败重试的指数退避秒数（base * 2^(attempt-1)），单次最长封顶 1 小时，
 * 避免上游 SMTP/API 临时抖动时无限高频重试拖垮配额或触发风控。
 */
export function computeRetryDelaySeconds(attempt: number, baseDelaySeconds: number): number {
  const exponent = Math.max(0, attempt - 1);
  return Math.min(3600, baseDelaySeconds * Math.pow(2, exponent));
}

function mapRawRowToEntity(row: RawMailRow): MailMessageEntity {
  const entity = new MailMessageEntity();
  entity.id = row.id;
  entity.idempotencyKey = row.idempotency_key;
  entity.batchId = row.batch_id ?? null;
  entity.source = row.source;
  entity.templateId = row.template_id;
  entity.tagName = row.tag_name ?? '';
  entity.fromAddress = row.from_address;
  entity.fromName = row.from_name ?? '';
  entity.replyTo = row.reply_to ?? '';
  entity.toEmail = row.to_email;
  entity.toName = row.to_name ?? '';
  entity.subject = row.subject;
  entity.htmlBody = row.html_body;
  entity.textBody = row.text_body ?? '';
  entity.templateVars = row.template_vars ?? {};
  entity.status = row.status;
  entity.provider = row.provider ?? '';
  entity.providerMessageId = row.provider_message_id ?? '';
  entity.attempts = Number(row.attempts ?? 0);
  entity.maxAttempts = Number(row.max_attempts ?? 5);
  entity.lastError = row.last_error ?? '';
  entity.nextRetryAt = toDate(row.next_retry_at) ?? new Date();
  entity.lockedAt = toDate(row.locked_at);
  entity.lockedBy = row.locked_by ?? '';
  entity.sentAt = toDate(row.sent_at);
  entity.createdBy = row.created_by ?? '';
  entity.createdByName = row.created_by_name ?? '';
  entity.createdAt = toDate(row.created_at) ?? new Date();
  entity.updatedAt = toDate(row.updated_at) ?? new Date();
  return entity;
}

/** 邮件列表只读取摘要字段，正文与模板变量由详情接口加载。 */
const SUMMARY_FIELDS = [
  'id', 'idempotencyKey', 'batchId', 'source', 'templateId', 'tagName', 'fromAddress', 'fromName',
  'replyTo', 'toEmail', 'toName', 'subject', 'status', 'provider', 'providerMessageId', 'attempts',
  'maxAttempts', 'lastError', 'nextRetryAt', 'sentAt', 'createdBy', 'createdByName', 'createdAt', 'updatedAt',
] satisfies (keyof MailMessageEntity)[];

function toSummaryDto(entity: MailMessageEntity): MailMessageSummaryDto {
  return {
    id: entity.id,
    idempotencyKey: entity.idempotencyKey,
    batchId: entity.batchId,
    source: entity.source,
    templateId: entity.templateId,
    tagName: entity.tagName,
    fromAddress: entity.fromAddress,
    fromName: entity.fromName,
    replyTo: entity.replyTo,
    toEmail: entity.toEmail,
    toName: entity.toName,
    subject: entity.subject,
    status: entity.status,
    provider: entity.provider,
    providerMessageId: entity.providerMessageId,
    attempts: entity.attempts,
    maxAttempts: entity.maxAttempts,
    lastError: entity.lastError,
    retryable: (entity.status === MailDeliveryState.Failed || entity.status === 'dead') &&
      !entity.lastError.startsWith(UNCERTAIN_DELIVERY_PREFIX),
    nextRetryAt: entity.nextRetryAt.toISOString(),
    sentAt: entity.sentAt ? entity.sentAt.toISOString() : null,
    createdBy: entity.createdBy,
    createdByName: entity.createdByName,
    createdAt: entity.createdAt.toISOString(),
    updatedAt: entity.updatedAt.toISOString(),
  };
}

function toDetailDto(entity: MailMessageEntity): MailMessageDetailDto {
  return {
    ...toSummaryDto(entity),
    htmlBody: entity.htmlBody,
    textBody: entity.textBody,
    templateVars: entity.templateVars ?? {},
  };
}

function emptyCounts(): MailStatusCounts {
  return {
    pending: 0,
    sending: 0,
    sent: 0,
    failed: 0,
    dead: 0,
    cancelled: 0,
    total: 0,
  };
}


export async function mailService_upsertTemplate(this: MailService, code: string, input: SaveMailTemplateInput, actor: MailActor): Promise<MailTemplateDescriptor> {
    const normalizedCode = this.normalizeTemplateCode(code, input.name);
    const isSystem = Boolean(getSystemMailTemplate(normalizedCode));
    const existing = await this.templateRepo.findOne({ where: { code: normalizedCode } });
    const clean = this.sanitizeTemplatePayload(input);
    const now = new Date();

    const entity = existing ?? new MailTemplateEntity();
    if (!existing) {
      entity.id = randomUUID();
      entity.code = normalizedCode;
      entity.createdAt = now;
    }
    entity.name = clean.name;
    entity.description = clean.description;
    entity.defaultTag = clean.defaultTag;
    entity.bannerTheme = clean.bannerTheme;
    entity.bannerSubtitle = clean.bannerSubtitle;
    entity.bannerSlogan = clean.bannerSlogan;
    entity.subjectTemplate = clean.subjectTemplate;
    entity.bodyTemplate = clean.bodyTemplate;
    entity.infoRows = clean.infoRows;
    entity.signature = clean.signature;
    entity.disclaimer = clean.disclaimer;
    entity.variables = clean.variables;
    entity.isSystem = isSystem;
    entity.updatedBy = actor.userId.slice(0, 64);
    entity.updatedByName = actor.displayName.slice(0, 64);
    entity.updatedAt = now;

    try {
      await this.templateRepo.save(entity);
    } catch (err) {
      const pgCode = (err as { code?: string; driverError?: { code?: string } })?.code ??
        (err as { driverError?: { code?: string } })?.driverError?.code;
      if (!existing && pgCode === '23505') {
        throw new ConflictException('模板已被其他请求创建，请刷新后再编辑');
      }
      throw err;
    }
    return this.mapTemplateEntityToDescriptor(entity);
  }
export async function mailService_processQueueBatch(this: MailService): Promise<DispatchBatchReport> {
    const report: DispatchBatchReport = { recoveredStale: 0, claimed: 0, sent: 0, failed: 0, dead: 0 };
    if (this.draining || this.stopping) return report;

    this.draining = true;
    const run = (async () => {
      let unstartedId: string | undefined;
      try {
        await this.flushPendingSentWrites();
        if (this.stopping) return report;

        report.recoveredStale = await this.recoverStaleLocks();
        const ticksPerMinute = Math.max(1, Math.floor(60_000 / this.cfg.mail.workerIntervalMs));
        const tickLimit = Math.min(20, Math.ceil(this.cfg.mail.rateLimitPerMinute / ticksPerMinute));
        for (let i = 0; i < tickLimit && !this.stopping; i += 1) {
          const message = await this.claimNextMessage();
          if (!message) break;
          report.claimed += 1;
          unstartedId = message.id;
          if (this.stopping || !(await this.renewDispatchLease(message.id)) || this.stopping) break;

          unstartedId = undefined;
          const outcome = await this.dispatchClaimedMessage(message);
          report[outcome] += 1;
        }
        return report;
      } finally {
        if (unstartedId) {
          try {
            await this.releaseUnstartedMessage(unstartedId);
          } catch (err) {
            this.logger.warn(`归还未投递邮件锁失败 id=${unstartedId} err=${err instanceof Error ? err.message : String(err)}`);
          }
        }
        this.draining = false;
        this.activeDrainPromise = null;
      }
    })();
    this.activeDrainPromise = run;
    return run;
  }
export async function mailService_getStatus(this: MailService): Promise<{
    provider: string;
    configured: boolean;
    fromAddress: string;
    fromName: string;
    replyTo: string;
    workerEnabled: boolean;
    rateLimitPerMinute: number;
    maxAttempts: number;
    counts: MailStatusCounts;
    sentLast24Hours: number;
  }> {
    const [counts, sentLast24Hours] = await Promise.all([
      this.countByStatus(),
      this.mailRepo
        .createQueryBuilder('m')
        .where('m.status = :status', { status: 'sent' })
        .andWhere("m.sent_at >= NOW() - INTERVAL '24 hours'")
        .getCount(),
    ]);

    const configured = this.isProviderConfigured();

    return {
      provider: this.provider.kind,
      configured,
      fromAddress: this.cfg.mail.fromAddress,
      fromName: this.cfg.mail.fromName,
      replyTo: this.cfg.mail.replyTo,
      workerEnabled: this.cfg.mail.workerEnabled,
      rateLimitPerMinute: this.cfg.mail.rateLimitPerMinute,
      maxAttempts: this.cfg.mail.maxAttempts,
      counts,
      sentLast24Hours,
    };
  }
export function mailService_prepareOutboxRow(this: MailService, input: EnqueueMailInput, actor: MailActor, template: MailTemplateDescriptor) {
    const idempotencyKey = input.idempotencyKey.trim();
    if (!idempotencyKey || idempotencyKey.includes('\0')) {
      throw new BadRequestException('必须提供有效的 idempotencyKey 以防止重复发信');
    }
    const toEmail = input.toEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(toEmail) || /[\r\n\0]/.test(toEmail)) {
      throw new BadRequestException('收件人邮箱格式不合法');
    }
    const replyTo = (input.replyTo ?? this.cfg.mail.replyTo ?? '').trim().toLowerCase();
    if (replyTo && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyTo) || /[\r\n\0]/.test(replyTo))) {
      throw new BadRequestException('回复邮箱（replyTo）格式不合法');
    }
    if ([input.toName, input.subjectOverride, actor.userId, actor.displayName, actor.source, ...Object.keys(input.vars)]
      .some((value) => value?.includes('\0'))) {
      throw new BadRequestException('邮件字段不能包含空字节');
    }
    const rendered = renderDynamicMailTemplate(
      template, input.vars, sanitizeHeaderText(input.subjectOverride) || undefined,
    );
    const subject = sanitizeHeaderText(rendered.subject).slice(0, 240);
    if (!subject) throw new BadRequestException('渲染后的邮件主题不能为空');

    const tagName = sanitizeMailTag(
      input.tagName || this.cfg.mail.aliyunTagName || template.defaultTag || getDefaultTagForTemplate(input.templateId),
    );
    const now = new Date();
    return {
      id: randomUUID(), idempotencyKey, batchId: input.batchId ?? null, source: actor.source,
      templateId: rendered.templateId, tagName, fromAddress: this.cfg.mail.fromAddress,
      fromName: sanitizeHeaderText(this.cfg.mail.fromName), replyTo, toEmail,
      toName: sanitizeHeaderText(input.toName).slice(0, 120), subject, htmlBody: rendered.htmlBody,
      textBody: rendered.textBody, vars: JSON.stringify(rendered.normalizedVars),
      maxAttempts: this.cfg.mail.maxAttempts, now, actor,
    };
  }
export async function mailService_claimNextMessage(this: MailService): Promise<MailMessageEntity | null> {
    return this.dataSource.transaction(async (manager) => {
      // 跨副本串行计算速率与认领，投递期间不持有该锁。
      const [lease] = await manager.query<Array<{ locked: boolean }>>(
        'SELECT pg_try_advisory_xact_lock(73910421) AS locked',
      );
      if (!lease?.locked) return null;
      const used = await manager.getRepository(MailMessageEntity).createQueryBuilder('m')
        .where(
          "(m.status = 'sent' AND m.sent_at >= NOW() - INTERVAL '1 minute') OR m.status = 'sending' OR (m.status IN ('failed', 'dead') AND m.updated_at >= NOW() - INTERVAL '1 minute')",
        )
        .getCount();
      if (used >= this.cfg.mail.rateLimitPerMinute) return null;

      // 顶层 SELECT 让 TypeORM 返回行数组，避免原生 UPDATE 的 [rows, rowCount] 结构。
      const [claimed] = await manager.query<RawMailRow[]>(
        `WITH candidate AS (
           SELECT id FROM mail_messages
           WHERE status IN ('pending', 'failed') AND next_retry_at <= NOW()
           ORDER BY next_retry_at ASC, created_at ASC
           LIMIT 1
           FOR UPDATE SKIP LOCKED
         ), claimed AS (
           UPDATE mail_messages m
           SET status = 'sending', locked_at = clock_timestamp(), locked_by = $1,
               attempts = m.attempts + 1, updated_at = NOW()
           FROM candidate
           WHERE m.id = candidate.id
           RETURNING m.*
         )
         SELECT * FROM claimed`,
        [this.workerId],
      );
      return claimed ? mapRawRowToEntity(claimed) : null;
    });
  }
export async function mailService_listMessages(this: MailService, query: ListMailMessagesQuery): Promise<{
    items: MailMessageSummaryDto[];
    counts: MailStatusCounts;
  }> {
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const offset = Math.max(query.offset ?? 0, 0);

    const qb = this.mailRepo.createQueryBuilder('m').select(SUMMARY_FIELDS.map(field => 'm.' + field));
    if (query.status) {
      qb.andWhere('m.status = :status', { status: query.status });
    }
    if (query.batchId) {
      qb.andWhere('m.batch_id = :batchId', { batchId: query.batchId });
    }
    if (query.templateId) {
      qb.andWhere('m.template_id = :templateId', { templateId: query.templateId });
    }
    if (query.toEmail) {
      const literal = query.toEmail.trim().replace(/[\\%_]/g, '\\$&');
      qb.andWhere('m.to_email ILIKE :toEmail', { toEmail: `%${literal}%` });
    }

    qb.orderBy('m.created_at', 'DESC').addOrderBy('m.id', 'DESC').take(limit).skip(offset);

    const [entities, counts] = await Promise.all([
      qb.getMany(),
      this.countByStatus(query.batchId),
    ]);

    return {
      items: entities.map(toSummaryDto),
      counts,
    };
  }

