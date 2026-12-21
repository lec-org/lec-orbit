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
import { mailService_enqueueBatch } from './mailQueueMethods.js';
import { mailService_dispatchClaimedMessage } from './mailDeliveryMethods.js';
export { deriveStableBatchId } from './mailShared.js';
export type { EnqueueMailInput, EnqueueBatchRecipient, EnqueueBatchInput, ListMailMessagesQuery, DispatchBatchReport } from './mailShared.js';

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
