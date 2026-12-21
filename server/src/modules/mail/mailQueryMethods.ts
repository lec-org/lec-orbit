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
import { mailService_enqueueBatch } from './mailQueueMethods.js';
import { mailService_dispatchClaimedMessage } from './mailDeliveryMethods.js';
import { mailService_sanitizeTemplatePayload, mailService_createTemplate } from './mailTemplateMethods.js';
import type { MailService } from './mail.service.js';
import { computeRetryDelaySeconds, sanitizeHeaderText, sanitizeMailTag, mapRawRowToEntity, SUMMARY_FIELDS, toSummaryDto } from './mailShared.js';
import type { EnqueueMailInput, ListMailMessagesQuery, DispatchBatchReport, RawMailRow } from './mailShared.js';
export { deriveStableBatchId } from './mailShared.js';
export type { EnqueueMailInput, EnqueueBatchRecipient, EnqueueBatchInput, ListMailMessagesQuery, DispatchBatchReport } from './mailShared.js';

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
