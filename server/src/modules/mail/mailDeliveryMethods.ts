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
import { computeRetryDelaySeconds, UNCERTAIN_DELIVERY_PREFIX, sanitizeMailTag, deriveStableBatchId, mapRawRowToEntity, toSummaryDto } from './mailShared.js';
import type { EnqueueBatchInput, RawMailRow, PendingSentWrite } from './mailShared.js';
import { mailService_enqueueBatch, mailService_processQueueBatch, mailService_prepareOutboxRow, mailService_claimNextMessage } from './mailQueueMethods.js';
import { mailService_sanitizeTemplatePayload, mailService_createTemplate, mailService_upsertTemplate } from './mailTemplateMethods.js';
import { mailService_getStatus, mailService_listMessages } from './mailQueryMethods.js';

export { deriveStableBatchId } from './mailShared.js';
export type { EnqueueMailInput, EnqueueBatchRecipient, EnqueueBatchInput, ListMailMessagesQuery, DispatchBatchReport } from './mailShared.js';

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
