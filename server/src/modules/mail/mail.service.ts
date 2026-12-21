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
import { mailService_enqueueBatch, mailService_processQueueBatch, mailService_prepareOutboxRow, mailService_claimNextMessage } from './mailQueueMethods.js';
import { mailService_dispatchClaimedMessage, mailService_retryMessage, mailService_writeDeliveredReceipt } from './mailDeliveryMethods.js';
import { mailService_sanitizeTemplatePayload, mailService_createTemplate, mailService_upsertTemplate } from './mailTemplateMethods.js';
import { mailService_getStatus, mailService_listMessages } from './mailQueryMethods.js';


import { computeRetryDelaySeconds } from './mailShared.js';
import { UNCERTAIN_DELIVERY_PREFIX, sanitizeHeaderText, mapRawRowToEntity, SUMMARY_FIELDS, toSummaryDto, toDetailDto, emptyCounts } from './mailShared.js';
import type { EnqueueMailInput, EnqueueBatchInput, ListMailMessagesQuery, DispatchBatchReport, RawMailRow, PendingSentWrite } from './mailShared.js';
export { deriveStableBatchId } from './mailShared.js';
export type { EnqueueMailInput, EnqueueBatchRecipient, EnqueueBatchInput, ListMailMessagesQuery, DispatchBatchReport } from './mailShared.js';
export { computeRetryDelaySeconds } from './mailShared.js';

@Injectable()
export class MailService {
  readonly logger = new Logger(MailService.name);
  readonly workerId = `orbit-mail-${process.pid}-${randomUUID().slice(0, 8)}`;
  draining = false;
  stopping = false;
  activeDrainPromise: Promise<DispatchBatchReport> | null = null;
  lastImmediateWakeAt = 0;
  lastReceiptWarningAt = 0;
  /** 外发成功但数据库写回 sent 遇瞬断时暂存待补写记录，在下一轮巡检和停机前优先落库，杜绝重发。 */
  readonly pendingSentWrites = new Map<string, PendingSentWrite>();

  get dispatchBudgetMs(): number {
    return (this.provider.dispatchBudgetMs ?? 20_000) + 5_000;
  }

  get leaseSeconds(): number {
    return Math.max(this.cfg.mail.staleLockSeconds, Math.ceil((this.dispatchBudgetMs + 15_000) / 1000));
  }

  /** 优雅停机：阻止认领新任务并等待在途发信落库。 */
  async beginShutdown(): Promise<void> {
    this.stopping = true;
    if (this.activeDrainPromise) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      await Promise.race([
        this.activeDrainPromise.catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.dispatchBudgetMs);
          timer.unref?.();
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
    this.provider.close?.();
    if (this.pendingSentWrites.size > 0) {
      await this.flushPendingSentWrites();
      if (this.pendingSentWrites.size > 0) {
        this.logger.error(`停机时仍有 ${this.pendingSentWrites.size} 条发信回执未落库，投递状态待核对`);
      }
    }
  }

  /** 对立即唤醒投递做 500ms 节流，防止短时多次批量入队击穿每分钟限速预算。 */
  scheduleImmediateWake(): void {
    if (this.stopping || !this.cfg.mail.workerEnabled) return;
    const now = Date.now();
    if (now - this.lastImmediateWakeAt < 500) return;
    this.lastImmediateWakeAt = now;
    void this.processQueueBatch().catch((err) => {
      this.logger.warn(
        `邮件队列即时唤醒失败（将由后台轮询兜底）: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  constructor(
    @Inject(APP_CONFIG) readonly cfg: AppConfig,
    @Inject(MAIL_PROVIDER) readonly provider: MailProvider,
    @InjectRepository(MailMessageEntity)
    readonly mailRepo: Repository<MailMessageEntity>,
    @InjectRepository(MailTemplateEntity)
    readonly templateRepo: Repository<MailTemplateEntity>,
    readonly dataSource: DataSource,
  ) {}

  mapTemplateEntityToDescriptor(entity: MailTemplateEntity): MailTemplateDescriptor {
    const isSystem = Boolean(getSystemMailTemplate(entity.code)) || entity.isSystem;
    return buildMailTemplateDescriptor({
      code: entity.code,
      name: entity.name,
      description: entity.description ?? '',
      defaultTag: entity.defaultTag || 'lec-orbit-recruit',
      bannerTheme: entity.bannerTheme || 'ocean',
      bannerSubtitle: entity.bannerSubtitle || 'LEC STUDIO',
      bannerSlogan: entity.bannerSlogan || entity.name,
      subjectTemplate: entity.subjectTemplate,
      bodyTemplate: entity.bodyTemplate,
      infoRows: Array.isArray(entity.infoRows) ? entity.infoRows : [],
      signature: entity.signature || '乐程软件工作室',
      disclaimer: entity.disclaimer || DEFAULT_DISCLAIMER,
      variables: Array.isArray(entity.variables) ? entity.variables : [],
      isSystem,
      isCustomized: isSystem,
      updatedByName: entity.updatedByName || undefined,
      updatedAt: entity.updatedAt ? entity.updatedAt.toISOString() : undefined,
    });
  }

  /**
   * 获取全部可用模板：系统预设（若有 DB 覆盖则展示覆盖版本）在前，队长自定义模板按更新时间倒序在后。
   */
  async listTemplates(): Promise<MailTemplateDescriptor[]> {
    const stored = await this.templateRepo.find({
      order: { updatedAt: 'DESC' },
    });
    const storedByCode = new Map<string, MailTemplateEntity>(
      stored.map((item) => [item.code, item]),
    );

    const systemList = SYSTEM_MAIL_TEMPLATES.map((sys) => {
      const override = storedByCode.get(sys.code);
      return override ? this.mapTemplateEntityToDescriptor(override) : sys;
    });

    const customList = stored
      .filter((item) => !getSystemMailTemplate(item.code))
      .map((item) => this.mapTemplateEntityToDescriptor(item));

    return [...systemList, ...customList];
  }

  /** 按模板编码解析最新生效模板（优先 DB 定制/自定义版本，其次系统内置默认）。 */
  async resolveTemplate(code: string): Promise<MailTemplateDescriptor> {
    const normalizedCode = code.trim().toLowerCase();
    const stored = await this.templateRepo.findOne({ where: { code: normalizedCode } });
    if (stored) {
      return this.mapTemplateEntityToDescriptor(stored);
    }
    const builtin = getSystemMailTemplate(normalizedCode);
    if (builtin) {
      return builtin;
    }
    throw new NotFoundException(`未找到邮件模板：${normalizedCode}`);
  }

  normalizeTemplateCode(rawCode: string | undefined, fallbackName: string): string {
    const candidate = (rawCode ?? '').trim().toLowerCase();
    if (candidate) {
      if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(candidate)) {
        throw new BadRequestException(
          '模板编码仅支持 2~64 位小写字母、数字、短横线或下划线，且需以字母或数字开头',
        );
      }
      return candidate;
    }
    const slugFromName = fallbackName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28);
    return `tpl-${slugFromName || 'custom'}-${randomUUID().slice(0, 6)}`;
  }

  sanitizeTemplatePayload(input: SaveMailTemplateInput) { return mailService_sanitizeTemplatePayload.call(this, input); }

  async createTemplate(input: SaveMailTemplateInput, actor: MailActor): Promise<MailTemplateDescriptor> { return mailService_createTemplate.call(this, input, actor); }

  async upsertTemplate(code: string, input: SaveMailTemplateInput, actor: MailActor): Promise<MailTemplateDescriptor> { return mailService_upsertTemplate.call(this, code, input, actor); }

  async deleteOrResetTemplate(code: string): Promise<{
    code: string;
    action: 'deleted' | 'reset';
    template?: MailTemplateDescriptor;
  }> {
    const normalizedCode = code.trim().toLowerCase();
    const systemDefault = getSystemMailTemplate(normalizedCode);
    const existing = await this.templateRepo.findOne({ where: { code: normalizedCode } });

    if (systemDefault) {
      if (existing) {
        await this.templateRepo.remove(existing);
      }
      return {
        code: normalizedCode,
        action: 'reset',
        template: systemDefault,
      };
    }

    if (!existing) {
      throw new NotFoundException(`未找到自定义模板：${normalizedCode}`);
    }
    await this.templateRepo.remove(existing);
    return {
      code: normalizedCode,
      action: 'deleted',
    };
  }

  async previewTemplate(params: {
    templateId: MailTemplateId;
    vars: Record<string, unknown>;
    subjectOverride?: string;
  }): Promise<RenderedMailTemplate> {
    const template = await this.resolveTemplate(params.templateId);
    return renderDynamicMailTemplate(
      template,
      params.vars,
      sanitizeHeaderText(params.subjectOverride) || undefined,
    );
  }

  async getStatus(): Promise<{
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
  }> { return mailService_getStatus.call(this); }

  isProviderConfigured(): boolean {
    switch (this.provider.kind) {
      case 'dry-run':
        return true;
      case 'smtp':
        return Boolean(
          this.cfg.mail.smtpHost && this.cfg.mail.smtpUser && this.cfg.mail.smtpPass,
        );
      case 'aliyun-dm':
        return Boolean(
          this.cfg.mail.aliyunAccessKeyId && this.cfg.mail.aliyunAccessKeySecret,
        );
      default:
        return false;
    }
  }

  async enqueue(
    input: EnqueueMailInput,
    actor: MailActor,
  ): Promise<{ deduplicated: boolean; message: MailMessageSummaryDto }> {
    const template = await this.resolveTemplate(input.templateId);
    const entry = this.prepareOutboxRow(input, actor, template);
    const [inserted] = await this.insertOutboxRows(this.mailRepo.manager, [entry]);
    const existing = inserted
      ? mapRawRowToEntity(inserted)
      : await this.mailRepo.findOne({ where: { idempotencyKey: entry.idempotencyKey } });
    if (!existing) throw new Error('幂等键冲突后未查询到原邮件记录');
    if (existing.templateId !== template.code || existing.toEmail !== entry.toEmail) {
      throw new ConflictException('幂等键已被其他模板或收件人使用');
    }
    const result = { deduplicated: !inserted, message: toSummaryDto(existing) };
    if (!result.deduplicated && this.cfg.mail.workerEnabled) {
      this.scheduleImmediateWake();
    }
    return result;
  }

  async enqueueBatch(input: EnqueueBatchInput, actor: MailActor): Promise<{
    batchId: string;
    total: number;
    queued: number;
    deduplicated: number;
    items: Array<{ deduplicated: boolean; message: MailMessageSummaryDto }>;
  }> { return mailService_enqueueBatch.call(this, input, actor); }

  prepareOutboxRow(input: EnqueueMailInput, actor: MailActor, template: MailTemplateDescriptor) { return mailService_prepareOutboxRow.call(this, input, actor, template); }

  insertOutboxRows(
    manager: EntityManager,
    entries: Array<ReturnType<MailService['prepareOutboxRow']>>,
  ): Promise<RawMailRow[]> {
    const params: unknown[] = [];
    const tuples = entries.map((m) => {
      const fields = [
        m.id, m.idempotencyKey, m.batchId, m.source, m.templateId, m.tagName, m.fromAddress,
        m.fromName, m.replyTo, m.toEmail, m.toName, m.subject, m.htmlBody, m.textBody, m.vars,
        m.maxAttempts, m.now, m.actor.userId, m.actor.displayName, m.now, m.now,
      ];
      const p = fields.map((_, i) => `$${params.length + i + 1}`);
      params.push(...fields);
      return `(${p.slice(0, 14).join(', ')}, ${p[14]}::jsonb,
        'pending', '', '', 0, ${p[15]}, '', ${p[16]}, NULL, '', NULL,
        ${p.slice(17).join(', ')})`;
    });
    return manager.query<RawMailRow[]>(
      `INSERT INTO mail_messages (
        id, idempotency_key, batch_id, source, template_id, tag_name,
        from_address, from_name, reply_to, to_email, to_name,
        subject, html_body, text_body, template_vars, status, provider, provider_message_id,
        attempts, max_attempts, last_error, next_retry_at, locked_at, locked_by, sent_at,
        created_by, created_by_name, created_at, updated_at
      ) VALUES ${tuples.join(', ')}
      ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`,
      params,
    );
  }

  async listMessages(query: ListMailMessagesQuery): Promise<{
    items: MailMessageSummaryDto[];
    counts: MailStatusCounts;
  }> { return mailService_listMessages.call(this, query); }

  async getMessage(id: string): Promise<MailMessageDetailDto> {
    const entity = await this.mailRepo.findOne({ where: { id } });
    if (!entity) {
      throw new NotFoundException('未找到对应邮件记录');
    }
    return toDetailDto(entity);
  }

  async getBatchSummary(batchId: string): Promise<{
    batchId: string;
    counts: MailStatusCounts;
    items: MailMessageSummaryDto[];
  }> {
    const [counts, entities] = await Promise.all([
      this.countByStatus(batchId),
      this.mailRepo.createQueryBuilder('m').select(SUMMARY_FIELDS.map(field => 'm.' + field))
        .where('m.batch_id = :batchId', { batchId })
        .orderBy('m.created_at', 'ASC').addOrderBy('m.id', 'ASC').take(1000).getMany(),
    ]);

    if (counts.total === 0) {
      throw new NotFoundException('未找到对应发信批次');
    }

    return {
      batchId,
      counts,
      items: entities.map(toSummaryDto),
    };
  }

  /** 原子条件重试：仅当记录仍处于 failed / dead 时才重置为 pending，消除与并发 Worker 写回 sent 之间的 TOCTOU 竞态。 */
  async retryMessage(id: string): Promise<MailMessageSummaryDto> { return mailService_retryMessage.call(this, id); }

  async retryBatchFailed(batchId: string): Promise<{ batchId: string; retriedCount: number }> {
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
      .where('batch_id = :batchId AND status IN (:...allowed)', {
        batchId,
        allowed: ['failed', 'dead'],
      })
      .andWhere('NOT starts_with(last_error, :uncertain)', { uncertain: UNCERTAIN_DELIVERY_PREFIX })
      .returning('id')
      .execute();
    const updated = (res.raw as Array<{ id: string }>) ?? [];

    if (updated.length > 0) {
      this.scheduleImmediateWake();
    }

    return {
      batchId,
      retriedCount: updated.length,
    };
  }

  /** 原子条件取消：仅当记录仍处于 pending / failed 时允许取消，防止覆盖已进入 sending / sent 的邮件。 */
  async cancelMessage(id: string): Promise<MailMessageSummaryDto> {
    const res = await this.mailRepo
      .createQueryBuilder()
      .update(MailMessageEntity)
      .set({
        status: MailDeliveryState.Cancelled,
        lockedAt: null,
        lockedBy: '',
        updatedAt: () => 'NOW()',
      })
      .where('id = :id AND status IN (:...allowed)', { id, allowed: ['pending', 'failed'] })
      .returning('*')
      .execute();
    const updated = (res.raw as RawMailRow[]) ?? [];

    if (updated.length === 0) {
      const existing = await this.mailRepo.findOne({ where: { id } });
      if (!existing) {
        throw new NotFoundException('未找到对应邮件记录');
      }
      throw new BadRequestException(`当前状态为 ${existing.status}，无法取消`);
    }

    return toSummaryDto(mapRawRowToEntity(updated[0]));
  }

  /** 每次只认领即将投递的一封，随后重新核对跨副本限速预算。 */
  async processQueueBatch(): Promise<DispatchBatchReport> { return mailService_processQueueBatch.call(this); }

  /** 在调用服务商之前确认当前副本仍持有有效租约，并给本次投递续租。 */
  async renewDispatchLease(id: string): Promise<boolean> {
    const result = await this.mailRepo
      .createQueryBuilder()
      .update(MailMessageEntity)
      .set({ lockedAt: () => 'clock_timestamp()' })
      .where("id = :id AND status = 'sending' AND locked_by = :workerId", {
        id, workerId: this.workerId,
      })
      .andWhere("locked_at >= clock_timestamp() - (:leaseSeconds * INTERVAL '1 second')", {
        leaseSeconds: this.leaseSeconds,
      })
      .returning('id')
      .execute();
    return (result.raw as Array<{ id: string }>).length > 0;
  }

  async releaseUnstartedMessage(id: string): Promise<void> {
    await this.mailRepo
      .createQueryBuilder()
      .update(MailMessageEntity)
      .set({
        status: MailDeliveryState.Pending,
        attempts: () => 'GREATEST(0, attempts - 1)',
        lockedAt: null,
        lockedBy: '',
        updatedAt: () => 'NOW()',
      })
      .where('id = :id AND status = :sending AND locked_by = :workerId', {
        id,
        sending: 'sending',
        workerId: this.workerId,
      })
      .execute();
  }

  /**
   * 回收僵死投递锁：
   * 若某副本在 status='sending' 期间崩溃或写回超时，因外部邮件投递不可逆、无法排除上游已发出，
   * 一律收敛为 dead（待人工核对）而绝不自动回退为 failed 重新入队，彻底杜绝重复向正式收件人发信。
   */
  async recoverStaleLocks(): Promise<number> {
    const res = await this.mailRepo
      .createQueryBuilder()
      .update(MailMessageEntity)
      .set({
        status: MailDeliveryState.Dead,
        lastError:
          `${UNCERTAIN_DELIVERY_PREFIX}（可能已发出但写回超时或进程中断），请通过发信服务商核对投递记录`,
        lockedAt: null,
        lockedBy: '',
        updatedAt: () => 'NOW()',
      })
      .where(
        "status = :sending AND locked_at IS NOT NULL AND locked_at < NOW() - (:staleSeconds * INTERVAL '1 second')",
        { sending: 'sending', staleSeconds: this.leaseSeconds },
      )
      .returning('id')
      .execute();
    const rows = (res.raw as Array<{ id: string }>) ?? [];
    if (rows.length > 0) {
      this.logger.warn(
        `回收 ${rows.length} 条超时未释放的邮件投递锁（已转入 dead 待人工核对，禁止自动重发）`,
      );
    }
    return rows.length;
  }

  /**
   * 持续补偿写回「外发已成功但数据库短暂不可用未写回 sent」的记录：
   * 只要数据库恢复，优先将记录收敛为 sent（即便已被超时回收至 dead 也可修正回 sent），绝不遗漏。
   */
  async flushPendingSentWrites(): Promise<number> {
    if (this.pendingSentWrites.size === 0) return 0;
    let flushed = 0;
    for (const [id, pending] of [...this.pendingSentWrites.entries()]) {
      try {
        if (await this.writeDeliveredReceipt(pending)) {
          this.pendingSentWrites.delete(id);
          flushed += 1;
          this.logger.log(`已处理待补写发信回执 id=${id} to=${pending.maskedTo}`);
        }
      } catch (dbErr) {
        const now = Date.now();
        if (now - this.lastReceiptWarningAt >= 60_000) {
          this.lastReceiptWarningAt = now;
          this.logger.warn(
            `发信回执待补写 count=${this.pendingSentWrites.size} err=${dbErr instanceof Error ? dbErr.message : String(dbErr)}`,
          );
        }
      }
    }
    return flushed;
  }

  async writeDeliveredReceipt(receipt: PendingSentWrite): Promise<boolean> { return mailService_writeDeliveredReceipt.call(this, receipt); }

  async claimNextMessage(): Promise<MailMessageEntity | null> { return mailService_claimNextMessage.call(this); }

  async dispatchClaimedMessage(message: MailMessageEntity): Promise<'sent' | 'failed' | 'dead'> { return mailService_dispatchClaimedMessage.call(this, message); }

  async countByStatus(batchId?: string): Promise<MailStatusCounts> {
    const counts = emptyCounts();
    const qb = this.mailRepo
      .createQueryBuilder('m')
      .select('m.status', 'status')
      .addSelect('COUNT(*)::text', 'cnt')
      .groupBy('m.status');
    if (batchId) {
      qb.where('m.batch_id = :batchId', { batchId });
    }
    const rows = await qb.getRawMany<{ status: MailMessageStatus; cnt: string }>();

    for (const row of rows) {
      const n = Number(row.cnt ?? 0);
      if (row.status in counts) {
        counts[row.status] = n;
      }
      counts.total += n;
    }
    return counts;
  }
}

