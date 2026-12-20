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
import { computeRetryDelaySeconds } from './mailShared.js';
import { sanitizeHeaderText, sanitizeMailTag, mapRawRowToEntity, SUMMARY_FIELDS, toSummaryDto } from './mailShared.js';
import type { EnqueueMailInput, ListMailMessagesQuery, DispatchBatchReport, RawMailRow } from './mailShared.js';
export { deriveStableBatchId } from './mailShared.js';
export type { EnqueueMailInput, EnqueueBatchRecipient, EnqueueBatchInput, ListMailMessagesQuery, DispatchBatchReport } from './mailShared.js';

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

