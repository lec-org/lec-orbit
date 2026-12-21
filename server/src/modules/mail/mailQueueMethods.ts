import { MailVariableKind, MailDeliveryState } from '../../common/business-enums.js';
import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { APP_CONFIG } from '../../config/env.config.js';
import type { AppConfig } from '../../config/env.config.js';
import { MailMessageEntity } from './entities/mail-message.entity.js';
import type { MailMessageStatus } from './entities/mail-message.entity.js';
import { MailTemplateEntity } from './entities/mail-template.entity.js';
import { buildMailTemplateDescriptor, DEFAULT_DISCLAIMER, getDefaultTagForTemplate, getSystemMailTemplate, renderDynamicMailTemplate, SYSTEM_MAIL_TEMPLATES } from './mail-templates.js';
import type { MailActor, MailMessageDetailDto, MailMessageSummaryDto, MailStatusCounts, MailTemplateDescriptor, MailTemplateId, RenderedMailTemplate, SaveMailTemplateInput } from './mail.types.js';
import { MAIL_PROVIDER, MailDeliveryUncertainError } from './providers/mail-provider.interface.js';
import type { MailProvider } from './providers/mail-provider.interface.js';
import type { MailService } from './mail.service.js';
import { computeRetryDelaySeconds, UNCERTAIN_DELIVERY_PREFIX, sanitizeMailTag, deriveStableBatchId, mapRawRowToEntity, toSummaryDto, sanitizeHeaderText, SUMMARY_FIELDS } from './mailShared.js';
import type { EnqueueBatchInput, RawMailRow, PendingSentWrite, EnqueueMailInput, ListMailMessagesQuery, DispatchBatchReport } from './mailShared.js';
import { mailService_dispatchClaimedMessage } from './mailDeliveryMethods.js';
import { mailService_sanitizeTemplatePayload, mailService_createTemplate } from './mailTemplateMethods.js';
export { deriveStableBatchId } from './mailShared.js';
export type { EnqueueMailInput, EnqueueBatchRecipient, EnqueueBatchInput, ListMailMessagesQuery, DispatchBatchReport } from './mailShared.js';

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
