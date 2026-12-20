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
import { computeRetryDelaySeconds } from './mailShared.js';
import { UNCERTAIN_DELIVERY_PREFIX, mapRawRowToEntity, toSummaryDto } from './mailShared.js';
import type { RawMailRow, PendingSentWrite } from './mailShared.js';
export { deriveStableBatchId } from './mailShared.js';
export type { EnqueueMailInput, EnqueueBatchRecipient, EnqueueBatchInput, ListMailMessagesQuery, DispatchBatchReport } from './mailShared.js';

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

