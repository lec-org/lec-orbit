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
import { mailService_upsertTemplate, mailService_processQueueBatch, mailService_getStatus, mailService_prepareOutboxRow, mailService_claimNextMessage, mailService_listMessages } from './mailMethods2.js';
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


export async function mailService_retryMessage(this: MailService, id: string): Promise<MailMessageSummaryDto> {
    const res = await this.mailRepo
      .createQueryBuilder()
      .update(MailMessageEntity)
      .set({
        status: MailDeliveryState.Pending,
        attempts: 0,
        lastError: '',
        nextRetryAt: () => 'NOW()',
        lockedAt: null,
        lockedBy: '',
        updatedAt: () => 'NOW()',
      })
      .where('id = :id AND status IN (:...allowed)', { id, allowed: ['failed', 'dead'] })
      .andWhere('NOT starts_with(last_error, :uncertain)', { uncertain: UNCERTAIN_DELIVERY_PREFIX })
      .returning('*')
      .execute();
    const updated = (res.raw as RawMailRow[]) ?? [];

    if (updated.length === 0) {
      const existing = await this.mailRepo.findOne({ where: { id } });
      if (!existing) {
        throw new NotFoundException('未找到对应邮件记录');
      }
      if (existing.lastError.startsWith(UNCERTAIN_DELIVERY_PREFIX)) {
        throw new ConflictException('投递状态待核对，请先核实服务商的投递记录');
      }
      throw new BadRequestException(`当前状态为 ${existing.status}，仅失败或死信邮件允许重试`);
    }

    this.scheduleImmediateWake();
    return toSummaryDto(mapRawRowToEntity(updated[0]));
  }
export async function mailService_writeDeliveredReceipt(this: MailService, receipt: PendingSentWrite): Promise<boolean> {
    const result = await this.mailRepo
      .createQueryBuilder()
      .update(MailMessageEntity)
      .set({
        status: MailDeliveryState.Sent,
        provider: receipt.provider,
        providerMessageId: receipt.providerMessageId,
        lastError: '',
        lockedAt: null,
        lockedBy: '',
        sentAt: receipt.sentAt,
        updatedAt: () => 'NOW()',
      })
      .where("id = :id AND provider_message_id = '' AND status IN (:...allowed)", {
        id: receipt.id,
        allowed: ['pending', 'sending', 'failed', 'dead'],
      })
      .returning('id')
      .execute();
    if ((result.raw as Array<{ id: string }>).length > 0) return true;

    const existing = await this.mailRepo.findOne({
      where: { id: receipt.id },
      select: { status: true },
    });
    if (!existing) {
      this.logger.error(`已投递邮件的发件箱记录缺失 id=${receipt.id} provider=${receipt.provider}`);
      return true;
    }
    return existing.status === MailDeliveryState.Sent || existing.status === 'cancelled';
  }

