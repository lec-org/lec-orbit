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


export async function mailService_enqueueBatch(this: MailService, input: EnqueueBatchInput, actor: MailActor): Promise<{
    batchId: string;
    total: number;
    queued: number;
    deduplicated: number;
    items: Array<{ deduplicated: boolean; message: MailMessageSummaryDto }>;
  }> {
    if (input.recipients.length === 0) {
      throw new BadRequestException('收件人列表不能为空');
    }
    if (input.recipients.length > 1000) {
      throw new BadRequestException('单次批量发信最多支持 1000 位收件人');
    }

    const batchKey = input.batchKey.trim();
    if (!batchKey || batchKey.includes('\0')) throw new BadRequestException('批次幂等前缀无效');

    // 在事务外完成模板校验与渲染，任何无效收件人都会整批拒绝。
    const template = await this.resolveTemplate(input.templateId);
    const stableBatchId = deriveStableBatchId(template.code, batchKey);
    const keyPrefix = `${template.code}:${batchKey}:`;
    const prepared = input.recipients.map((recipient, index) => {
      const toEmail = recipient.toEmail.trim().toLowerCase();
      try {
        return this.prepareOutboxRow({
          ...recipient,
          idempotencyKey: recipient.idempotencyKey?.trim() || keyPrefix + toEmail,
          templateId: template.code,
          replyTo: input.replyTo,
          tagName: input.tagName,
        }, actor, template);
      } catch (err) {
        if (!(err instanceof BadRequestException)) throw err;
        throw new BadRequestException(`第 ${index + 1} 位收件人参数校验失败：${err.message}`);
      }
    });

    const unique = new Map<string, (typeof prepared)[number]>();
    for (const entry of prepared) {
      const existing = unique.get(entry.idempotencyKey);
      if (existing && existing.toEmail !== entry.toEmail) {
        throw new ConflictException('同一个幂等键不能用于不同收件人');
      }
      if (!existing) unique.set(entry.idempotencyKey, entry);
    }
    const keys = [...unique.keys()].sort();

    const { batchId, items } = await this.dataSource.transaction(async (manager) => {
      // 批次合并涵盖共享自定义幂等键和历史批次，串行决定归属，单封发信仍可独立入队。
      await manager.query('SELECT pg_advisory_xact_lock(73910422)');
      // 前缀末尾固定为 ASCII 冒号，替换为分号即得到 C 排序下此前缀的排他上界。
      const batchRows = await manager.query<Array<{ batch_id: string }>>(
        `SELECT batch_id FROM mail_messages WHERE batch_id = $1
         UNION
         SELECT batch_id FROM mail_messages
          WHERE batch_id IS NOT NULL AND idempotency_key = ANY($2::text[])
         UNION
         SELECT batch_id FROM mail_messages
          WHERE batch_id IS NOT NULL AND template_id = $3
            AND idempotency_key COLLATE "C" >= $4 AND idempotency_key COLLATE "C" < $5
            AND idempotency_key = $4 || to_email
         LIMIT 2`,
        [stableBatchId, keys, template.code, keyPrefix, keyPrefix.slice(0, -1) + ';'],
      );
      if (batchRows.length > 1) {
        throw new ConflictException('这些邮件已分属不同批次，请分别提交');
      }
      const batchId = batchRows[0]?.batch_id ?? stableBatchId;
      const newRows = new Map<string, RawMailRow>();
      for (let i = 0; i < keys.length; i += 200) {
        const chunk = keys.slice(i, i + 200).map((key) => ({ ...unique.get(key)!, batchId }));
        const inserted = await this.insertOutboxRows(manager, chunk);
        for (const row of inserted) newRows.set(row.idempotency_key, row);
      }

      const deduplicatedKeys = keys.filter((key) => !newRows.has(key));
      const oldRows = deduplicatedKeys.length === 0 ? [] : await manager.query<RawMailRow[]>(
        'SELECT * FROM mail_messages WHERE idempotency_key = ANY($1::text[])',
        [deduplicatedKeys],
      );
      const rows = new Map(newRows);
      const adoptIds: string[] = [];
      for (const row of oldRows) {
        if (
          row.template_id !== template.code ||
          row.to_email !== unique.get(row.idempotency_key)?.toEmail ||
          (row.batch_id !== null && row.batch_id !== batchId)
        ) {
          throw new ConflictException('幂等键已被其他模板、收件人或批次使用');
        }
        if (row.batch_id === null) {
          adoptIds.push(row.id);
          row.batch_id = batchId;
        }
        rows.set(row.idempotency_key, row);
      }
      if (adoptIds.length > 0) {
        await manager.query('UPDATE mail_messages SET batch_id = $1 WHERE batch_id IS NULL AND id = ANY($2::uuid[])',
          [batchId, adoptIds]);
      }
      const items = prepared.map(({ idempotencyKey }) => {
        const row = rows.get(idempotencyKey);
        if (!row) throw new Error('幂等键冲突后未查询到原邮件记录');
        return {
          deduplicated: !newRows.delete(idempotencyKey),
          message: toSummaryDto(mapRawRowToEntity(row)),
        };
      });
      return { batchId, items };
    });

    const queued = items.filter((item) => !item.deduplicated).length;
    if (queued > 0) this.scheduleImmediateWake();
    return { batchId, total: items.length, queued, deduplicated: items.length - queued, items };
  }
export async function mailService_dispatchClaimedMessage(this: MailService, message: MailMessageEntity): Promise<'sent' | 'failed' | 'dead'> {
    const maskedTo = message.toEmail.replace(/(^[^@]{2})[^@]*(@)/, '$1***$2');
    let sendResult: { provider: string; providerMessageId: string };
    try {
      sendResult = await this.provider.send({
        messageId: message.id,
        fromAddress: message.fromAddress,
        fromName: message.fromName,
        replyTo: message.replyTo || undefined,
        toEmail: message.toEmail,
        toName: message.toName || undefined,
        subject: message.subject,
        htmlBody: message.htmlBody,
        textBody: message.textBody,
        tagName: message.tagName || undefined,
      });
    } catch (err) {
      const uncertain = err instanceof MailDeliveryUncertainError;
      const detail = err instanceof Error ? err.message : String(err);
      const errorMessage = (uncertain ? `${UNCERTAIN_DELIVERY_PREFIX}，${detail}，请通过发信服务商核对` : detail).slice(0, 1000);
      const isDead = uncertain || message.attempts >= message.maxAttempts;
      const delaySec = computeRetryDelaySeconds(
        message.attempts,
        this.cfg.mail.retryBaseDelaySeconds,
      );
      const nextRetryAt = new Date(Date.now() + delaySec * 1000);

      try {
        const failRes = await this.mailRepo
          .createQueryBuilder()
          .update(MailMessageEntity)
          .set({
            status: isDead ? MailDeliveryState.Dead : MailDeliveryState.Failed,
            provider: this.provider.kind,
            lastError: errorMessage,
            nextRetryAt,
            lockedAt: null,
            lockedBy: '',
            updatedAt: () => 'NOW()',
          })
          .where('id = :id AND status = :sending AND locked_by = :workerId', {
            id: message.id,
            sending: 'sending',
            workerId: this.workerId,
          })
          .returning('id')
          .execute();
        const updated = (failRes.raw as Array<{ id: string }>) ?? [];

        if (updated.length === 0) {
          this.logger.warn(
            `邮件写回失败态时租约已失效 id=${message.id} to=${maskedTo} err=${errorMessage}`,
          );
        } else {
          this.logger.warn(
            `邮件投递失败 id=${message.id} to=${maskedTo} attempt=${message.attempts}/${message.maxAttempts} status=${isDead ? 'dead' : 'failed'} err=${errorMessage}`,
          );
        }
      } catch (dbErr) {
        this.logger.error(
          `邮件投递失败后写回状态异常（等待僵死锁回收机制兜底）id=${message.id} to=${maskedTo} sendErr=${errorMessage} dbErr=${dbErr instanceof Error ? dbErr.message : String(dbErr)}`,
        );
      }
      return isDead ? 'dead' : 'failed';
    }

    const receipt: PendingSentWrite = { id: message.id, ...sendResult, maskedTo, sentAt: new Date() };
    let lastError: unknown;
    for (const delayMs of [0, 150, 400]) {
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      try {
        if (await this.writeDeliveredReceipt(receipt)) return 'sent';
      } catch (err) {
        lastError = err;
      }
    }
    this.pendingSentWrites.set(message.id, receipt);
    this.logger.error(
      `邮件已投递，回执待补写 id=${message.id} to=${maskedTo} err=${lastError instanceof Error ? lastError.message : String(lastError ?? '状态未更新')}`,
    );
    return 'sent';
  }
export function mailService_sanitizeTemplatePayload(this: MailService, input: SaveMailTemplateInput) {
    if (Object.values(input).some((value) => typeof value === 'string' && value.includes('\0')) ||
        input.variables?.some((variable) => Object.values(variable).some((value) =>
          typeof value === 'string' ? value.includes('\0') :
            Array.isArray(value) && value.some((option) => option.includes('\0'))
        )) ||
        input.infoRows?.some((row) => row.label.includes('\0') || row.value.includes('\0'))) {
      throw new BadRequestException('邮件模板不能包含空字节');
    }
    const seenKeys = new Set<string>();
    const variables = (input.variables ?? [])
      .map((v) => ({
        key: v.key.trim(),
        label: v.label.trim() || v.key.trim(),
        placeholder: v.placeholder?.trim() || undefined,
        sample: v.sample ?? '',
        required: Boolean(v.required),
        kind: v.kind ?? MailVariableKind.Text,
        options:
          v.kind === MailVariableKind.Select && Array.isArray(v.options)
            ? v.options.map((o) => o.trim()).filter(Boolean).slice(0, 30)
            : undefined,
        advanced: Boolean(v.advanced),
        batchColumn: v.batchColumn,
      }))
      .filter((v) => {
        if (!/^[a-zA-Z0-9_]{1,40}$/.test(v.key) || seenKeys.has(v.key)) return false;
        seenKeys.add(v.key);
        return true;
      });

    const infoRows = (input.infoRows ?? [])
      .map((row) => ({
        label: row.label.trim(),
        value: row.value.trim(),
      }))
      .filter((row) => row.label && row.value);

    return {
      name: input.name.trim(),
      description: (input.description ?? '').trim(),
      defaultTag: sanitizeMailTag(input.defaultTag ?? '') || 'lec-orbit-recruit',
      bannerTheme: input.bannerTheme,
      bannerSubtitle: input.bannerSubtitle.trim() || 'LEC STUDIO',
      bannerSlogan: input.bannerSlogan.trim() || input.name.trim(),
      subjectTemplate: input.subjectTemplate.trim(),
      bodyTemplate: input.bodyTemplate.trim(),
      infoRows,
      signature: input.signature.trim() || '乐程软件工作室',
      disclaimer: (input.disclaimer ?? '').trim() || DEFAULT_DISCLAIMER,
      variables,
    };
  }
export async function mailService_createTemplate(this: MailService, input: SaveMailTemplateInput, actor: MailActor): Promise<MailTemplateDescriptor> {
    const code = this.normalizeTemplateCode(input.code, input.name);
    if (getSystemMailTemplate(code)) {
      throw new ConflictException(`模板编码 ${code} 为系统保留编码，请换一个编码或直接编辑对应系统模板`);
    }
    const existed = await this.templateRepo.findOne({ where: { code } });
    if (existed) {
      throw new ConflictException(`模板编码 ${code} 已存在，请更换编码`);
    }

    const clean = this.sanitizeTemplatePayload(input);
    const now = new Date();
    const entity = new MailTemplateEntity();
    entity.id = randomUUID();
    entity.code = code;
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
    entity.isSystem = false;
    entity.updatedBy = actor.userId.slice(0, 64);
    entity.updatedByName = actor.displayName.slice(0, 64);
    entity.createdAt = now;
    entity.updatedAt = now;

    try {
      await this.templateRepo.save(entity);
    } catch (err) {
      const pgCode =
        (err as { code?: string; driverError?: { code?: string } })?.code ??
        (err as { driverError?: { code?: string } })?.driverError?.code;
      if (pgCode === '23505') {
        throw new ConflictException(`模板编码 ${code} 已存在，请更换编码`);
      }
      throw err;
    }
    return this.mapTemplateEntityToDescriptor(entity);
  }

