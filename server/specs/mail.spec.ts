import 'reflect-metadata';
import { createServer, type Server as HttpServer } from 'node:http';
import { createServer as createSmtpServer, type AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NodeAdapter } from '@nestjs/platform-node';
import { DataSource, type QueryRunner } from 'typeorm';
import { APP_CONFIG, loadAppConfig, type AppConfig } from '../src/config/env.config.js';
import { ALL_ENTITIES } from '../src/database/data-source.js';
import { OrbitHttpExceptionFilter } from '../src/common/filters/http-exception.filter.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { OrbitPermission, type AuthUser } from '../src/modules/auth/auth.types.js';
import { MailMessageEntity } from '../src/modules/mail/entities/mail-message.entity.js';
import { MailTemplateEntity } from '../src/modules/mail/entities/mail-template.entity.js';
import { InternalMailController } from '../src/modules/mail/internal-mail.controller.js';
import { MailController } from '../src/modules/mail/mail.controller.js';
import { createMailProvider } from '../src/modules/mail/mail.module.js';
import { computeRetryDelaySeconds, MailService } from '../src/modules/mail/mail.service.js';
import {
  MAIL_TEMPLATE_DESCRIPTORS,
  renderDynamicMailTemplate,
  renderMailTemplate,
} from '../src/modules/mail/mail-templates.js';
import {
  AliyunDmMailProvider,
  isConnectionSetupError,
} from '../src/modules/mail/providers/aliyun-dm-mail.provider.js';
import { DryRunMailProvider } from '../src/modules/mail/providers/dry-run-mail.provider.js';
import { MailDeliveryUncertainError, type MailProvider } from '../src/modules/mail/providers/mail-provider.interface.js';
import { SmtpMailProvider } from '../src/modules/mail/providers/smtp-mail.provider.js';

interface StoredMailRow {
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
  template_vars: Record<string, unknown>;
  status: MailMessageEntity['status'];
  provider: string;
  provider_message_id: string;
  attempts: number;
  max_attempts: number;
  last_error: string;
  next_retry_at: Date;
  locked_at: Date | null;
  locked_by: string;
  sent_at: Date | null;
  created_by: string;
  created_by_name: string;
  created_at: Date;
  updated_at: Date;
}

/** 绑定真实 TypeORM DataSource（ALL_ENTITIES）的内存模拟 PostgreSQL Outbox 查询行为，验证幂等、限速、重试、死信与锁回收。 */
async function createInMemoryMailHarness(options?: {
  rateLimitPerMinute?: number;
  maxAttempts?: number;
  provider?: MailProvider;
  failSentWriteCount?: number;
}) {
  const rows = new Map<string, StoredMailRow>();
  const byIdempotency = new Map<string, string>();
  const templateRows = new Map<string, MailTemplateEntity>();
  let remainingSentWriteFailures = options?.failSentWriteCount ?? 0;

  class MetadataDataSource extends DataSource {
    async loadMetadatas(): Promise<void> {
      await this.buildMetadatas();
    }
  }
  const ds = new MetadataDataSource({
    type: 'postgres',
    entities: [...ALL_ENTITIES],
  });
  await ds.loadMetadatas();

  const cfg: AppConfig = loadAppConfig({
    MAIL_PROVIDER: 'dry-run',
    MAIL_FROM_ADDRESS: 'offer@mail.lecspace.top',
    MAIL_FROM_NAME: 'LEC 乐程软件工作室',
    MAIL_WORKER_ENABLED: 'false',
    MAIL_WORKER_INTERVAL_MS: '2000',
    MAIL_RATE_LIMIT_PER_MINUTE: String(options?.rateLimitPerMinute ?? 60),
    MAIL_MAX_ATTEMPTS: String(options?.maxAttempts ?? 3),
    MAIL_RETRY_BASE_DELAY_SECONDS: '30',
    MAIL_STALE_LOCK_SECONDS: '180',
  });

  const toTypeOrmMailRecord = (r: StoredMailRow) => ({
    MailMessageEntity_id: r.id,
    MailMessageEntity_idempotency_key: r.idempotency_key,
    MailMessageEntity_batch_id: r.batch_id,
    MailMessageEntity_source: r.source,
    MailMessageEntity_template_id: r.template_id,
    MailMessageEntity_tag_name: r.tag_name,
    MailMessageEntity_from_address: r.from_address,
    MailMessageEntity_from_name: r.from_name,
    MailMessageEntity_reply_to: r.reply_to,
    MailMessageEntity_to_email: r.to_email,
    MailMessageEntity_to_name: r.to_name,
    MailMessageEntity_subject: r.subject,
    MailMessageEntity_html_body: r.html_body,
    MailMessageEntity_text_body: r.text_body,
    MailMessageEntity_template_vars: r.template_vars,
    MailMessageEntity_status: r.status,
    MailMessageEntity_provider: r.provider,
    MailMessageEntity_provider_message_id: r.provider_message_id,
    MailMessageEntity_attempts: r.attempts,
    MailMessageEntity_max_attempts: r.max_attempts,
    MailMessageEntity_last_error: r.last_error,
    MailMessageEntity_next_retry_at: r.next_retry_at,
    MailMessageEntity_locked_at: r.locked_at,
    MailMessageEntity_locked_by: r.locked_by,
    MailMessageEntity_sent_at: r.sent_at,
    MailMessageEntity_created_by: r.created_by,
    MailMessageEntity_created_by_name: r.created_by_name,
    MailMessageEntity_created_at: r.created_at,
    MailMessageEntity_updated_at: r.updated_at,
  });

  const executeQuery = async (sql: string, params: unknown[] = []): Promise<unknown[]> => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    const low = normalized.toLowerCase();

    if (normalized.startsWith('INSERT INTO mail_messages')) {
      return Array.from({ length: params.length / 21 }, (_, i) => params.slice(i * 21, i * 21 + 21))
        .flatMap((params) => {
          const idempotencyKey = String(params[1]);
          if (byIdempotency.has(idempotencyKey)) return [];
          const row: StoredMailRow = {
            id: String(params[0]),
            idempotency_key: idempotencyKey,
            batch_id: (params[2] as string | null) ?? null,
            source: String(params[3]),
            template_id: String(params[4]),
            tag_name: String(params[5]),
            from_address: String(params[6]),
            from_name: String(params[7]),
            reply_to: String(params[8]),
            to_email: String(params[9]),
            to_name: String(params[10]),
            subject: String(params[11]),
            html_body: String(params[12]),
            text_body: String(params[13]),
            template_vars: JSON.parse(String(params[14])) as Record<string, unknown>,
            status: 'pending',
            provider: '',
            provider_message_id: '',
            attempts: 0,
            max_attempts: Number(params[15]),
            last_error: '',
            next_retry_at: params[16] as Date,
            locked_at: null,
            locked_by: '',
            sent_at: null,
            created_by: String(params[17]),
            created_by_name: String(params[18]),
            created_at: params[19] as Date,
            updated_at: params[20] as Date,
          };
          rows.set(row.id, row);
          byIdempotency.set(idempotencyKey, row.id);
          return [row];
        });
    }
    if (low.startsWith('select pg_advisory_xact_lock(73910422)')) return [];
    if (low.startsWith('select batch_id from mail_messages where batch_id = $1 union')) {
      const [stableId, keys, template, prefix] = params as [string, string[], string, string];
      const batchIds = [...rows.values()].filter((row) => row.batch_id && (
        row.batch_id === stableId || keys.includes(row.idempotency_key) ||
        (row.template_id === template && row.idempotency_key === prefix + row.to_email)
      )).map((row) => row.batch_id);
      return [...new Set(batchIds)].map((batch_id) => ({ batch_id }));
    }
    if (low.startsWith('select * from mail_messages where idempotency_key = any(')) {
      const keys = params[0] as string[];
      return [...rows.values()].filter((row) => keys.includes(row.idempotency_key)).map((row) => ({ ...row }));
    }
    if (low.startsWith('update mail_messages set batch_id =')) {
      const [batchId, ids] = params as [string, string[]];
      for (const id of ids) {
        const row = rows.get(id);
        if (row?.batch_id === null) row.batch_id = batchId;
      }
      return [];
    }

    // TypeORM findOne / find on mail_messages (by idempotency_key, id, or batch_id)
    if (low.startsWith('select') && low.includes('from "mail_messages"') && !low.includes('count(') && !low.includes('group by')) {
      if (low.includes('"idempotency_key" = $1')) {
        const id = byIdempotency.get(String(params[0]));
        const r = id ? rows.get(id) : undefined;
        return r ? [toTypeOrmMailRecord(r)] : [];
      }
      if (low.includes('"id" = $1')) {
        const r = rows.get(String(params[0]));
        return r ? [toTypeOrmMailRecord(r)] : [];
      }
      if (low.includes('"batch_id" = $1')) {
        const targetBatchId = String(params[0]);
        return [...rows.values()]
          .filter((r) => r.batch_id === targetBatchId)
          .sort((a, b) => a.created_at.getTime() - b.created_at.getTime())
          .map(row => {
            const record = toTypeOrmMailRecord(row);
            return low.includes('from "mail_messages" "m"')
              ? Object.fromEntries(Object.entries(record).map(([key, value]) => [key.replace('MailMessageEntity_', 'm_'), value]))
              : record;
          });
      }
    }

    // recoverStaleLocks (TypeORM UpdateQueryBuilder)
    if (low.startsWith('update "mail_messages"') && low.includes('"locked_at" is not null')) {
      const staleSeconds = Number(params.find((p) => typeof p === 'number') ?? 180);
      const cutoff = Date.now() - staleSeconds * 1000;
      const recovered: Array<{ id: string }> = [];
      for (const row of rows.values()) {
        if (row.status === 'sending' && row.locked_at && row.locked_at.getTime() < cutoff) {
          row.status = 'dead';
          row.last_error = String(params[1] ?? '');
          row.locked_at = null;
          row.locked_by = '';
          row.updated_at = new Date();
          recovered.push({ id: row.id });
        }
      }
      return recovered;
    }

    if (normalized.includes('pg_try_advisory_xact_lock')) {
      return [{ locked: true }];
    }

    if (normalized.includes("INTERVAL '1 minute'")) {
      const cutoff = Date.now() - 60_000;
      let count = 0;
      for (const row of rows.values()) {
        if (
          row.status === 'sending' ||
          (row.status === 'sent' && row.sent_at && row.sent_at.getTime() >= cutoff)
        ) {
          count += 1;
        }
      }
      return [{ cnt: String(count), count: String(count) }];
    }

    if (normalized.includes('FOR UPDATE SKIP LOCKED')) {
      const workerId = String(params[0]);
      const now = Date.now();
      const due = [...rows.values()]
        .filter(
          (r) =>
            (r.status === 'pending' || r.status === 'failed') &&
            r.next_retry_at.getTime() <= now,
        )
        .sort((a, b) => a.created_at.getTime() - b.created_at.getTime())
        .slice(0, 1);

      for (const row of due) {
        row.status = 'sending';
        row.locked_at = new Date();
        row.locked_by = workerId;
        row.attempts += 1;
        row.updated_at = new Date();
      }
      return due;
    }

    if (low.startsWith('update "mail_messages"') && low.includes('"locked_at" = clock_timestamp()')) {
      const [id, workerId, leaseSeconds] = params;
      const row = rows.get(String(id));
      if (row?.status === 'sending' && row.locked_by === workerId &&
          row.locked_at && row.locked_at.getTime() >= Date.now() - Number(leaseSeconds) * 1000) {
        row.locked_at = new Date();
        return [{ id: row.id }];
      }
      return [];
    }

    // flushPendingSentWrites: 补偿写回 sent (TypeORM UpdateQueryBuilder)
    if (low.startsWith('update "mail_messages"') && low.includes('"sent_at" = $')) {
      if (remainingSentWriteFailures > 0) {
        remainingSentWriteFailures -= 1;
        throw new Error('simulated postgres transient outage on sent compensation');
      }
      const [status, provider, providerMessageId, lastError, lockedAt, lockedBy, sentAt, id, ...allowedStatuses] = params as [
        MailMessageEntity['status'],
        string,
        string,
        string,
        Date | null,
        string,
        Date,
        string,
        ...string[],
      ];
      const row = rows.get(String(id));
      if (row && !row.provider_message_id && allowedStatuses.includes(row.status)) {
        row.status = status;
        row.provider = String(provider);
        row.provider_message_id = String(providerMessageId);
        row.last_error = String(lastError);
        row.locked_at = lockedAt;
        row.locked_by = String(lockedBy);
        row.sent_at = sentAt;
        row.updated_at = new Date();
        return [{ id: row.id }];
      }
      return [];
    }

    // dispatchClaimedMessage: 写回 failed / dead (TypeORM UpdateQueryBuilder)
    if (low.startsWith('update "mail_messages"') && low.includes('"last_error" = $') && low.includes('"next_retry_at" = $')) {
      const [status, provider, lastError, nextRetryAt, lockedAt, lockedBy, id, expectedStatus, expectedLock] = params as [
        MailMessageEntity['status'],
        string,
        string,
        Date,
        Date | null,
        string,
        string,
        string,
        string,
      ];
      const row = rows.get(String(id));
      if (row && row.status === expectedStatus && (!expectedLock || row.locked_by === expectedLock)) {
        row.status = status;
        row.provider = String(provider);
        row.last_error = String(lastError);
        row.next_retry_at = nextRetryAt;
        row.locked_at = lockedAt;
        row.locked_by = String(lockedBy);
        row.updated_at = new Date();
        return [{ id: row.id }];
      }
      return [];
    }

    // releaseClaimedMessages
    if (low.startsWith('update "mail_messages"') && low.includes('greatest(0, attempts - 1)')) {
      return [];
    }

    // retryMessage / retryBatchFailed (TypeORM UpdateQueryBuilder)
    if (low.startsWith('update "mail_messages"') && low.includes('"attempts" = $') && low.includes('"next_retry_at" = now()')) {
      if (low.includes('where "id" = $') || low.includes('where id = $')) {
        const id = String(params[5]);
        const row = rows.get(id);
        if (row && !row.last_error.startsWith(String(params.at(-1))) && (row.status === 'failed' || row.status === 'dead')) {
          row.status = 'pending';
          row.attempts = 0;
          row.last_error = '';
          row.next_retry_at = new Date();
          row.locked_at = null;
          row.locked_by = '';
          row.updated_at = new Date();
          return [row];
        }
        return [];
      }
      if (low.includes('where "batch_id" = $') || low.includes('where batch_id = $')) {
        const batchId = String(params[5]);
        const retried: Array<{ id: string }> = [];
        for (const row of rows.values()) {
          if (row.batch_id === batchId && !row.last_error.startsWith(String(params.at(-1))) && (row.status === 'failed' || row.status === 'dead')) {
            row.status = 'pending';
            row.attempts = 0;
            row.last_error = '';
            row.next_retry_at = new Date();
            row.locked_at = null;
            row.locked_by = '';
            row.updated_at = new Date();
            retried.push({ id: row.id });
          }
        }
        return retried;
      }
    }

    // cancelMessage (TypeORM UpdateQueryBuilder)
    if (low.startsWith('update "mail_messages"') && params[0] === 'cancelled') {
      const id = String(params[3]);
      const row = rows.get(id);
      if (row && (row.status === 'pending' || row.status === 'failed')) {
        row.status = 'cancelled';
        row.locked_at = null;
        row.locked_by = '';
        row.updated_at = new Date();
        return [row];
      }
      return [];
    }

    // countByStatus (TypeORM SelectQueryBuilder)
    if (low.includes('group by') && low.includes('mail_messages')) {
      const batchFilter = params[0] ? String(params[0]) : undefined;
      const counts = new Map<string, number>();
      for (const row of rows.values()) {
        if (batchFilter && row.batch_id !== batchFilter) continue;
        counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
      }
      return [...counts.entries()].map(([status, cnt]) => ({ status, cnt: String(cnt) }));
    }

    // sentLast24Hours (TypeORM SelectQueryBuilder.getCount())
    if (normalized.includes("INTERVAL '24 hours'")) {
      const cutoff = Date.now() - 86_400_000;
      let count = 0;
      for (const row of rows.values()) {
        if (row.status === 'sent' && row.sent_at && row.sent_at.getTime() >= cutoff) {
          count += 1;
        }
      }
      return [{ cnt: String(count), count: String(count) }];
    }

    throw new Error(`未模拟的 SQL: ${normalized} | params=${JSON.stringify(params)}`);
  };

  const noopBroadcaster = new Proxy({}, { get: () => () => undefined });
  /**
   * 严格还原 TypeORM PostgresQueryRunner.js:214-224 的驱动行为：
   * 对顶层命令为 UPDATE / DELETE 且 useStructuredResult=false 的原生 query()，
   * PostgreSQL 驱动固定返回二元组 [rows, rowCount] 而非平铺数组。
   * 只有顶层为 SELECT（含 WITH ... UPDATE ... RETURNING ... SELECT * FROM claimed）或 INSERT 才返回平铺 rows。
   */
  const isTopLevelUpdateOrDelete = (sql: string): boolean => {
    const clean = sql.replace(/\s+/g, ' ').trim();
    if (/^(UPDATE|DELETE)\b/i.test(clean)) return true;
    if (/^WITH\b/i.test(clean)) {
      // 简单剥离 CTE 括号体后检查顶层主语句关键字
      let depth = 0;
      let topLevel = '';
      for (let i = 0; i < clean.length; i += 1) {
        const ch = clean[i];
        if (ch === '(') depth += 1;
        else if (ch === ')') depth = Math.max(0, depth - 1);
        else if (depth === 0) topLevel += ch;
      }
      return /\b(UPDATE|DELETE)\b/i.test(topLevel) && !/\bSELECT\b/i.test(topLevel.replace(/^WITH\b/i, ''));
    }
    return false;
  };
  let txActive = false;
  const fakeRunner = {
    connection: ds,
    dataSource: ds,
    manager: ds.manager,
    broadcaster: noopBroadcaster,
    isReleased: false,
    get isTransactionActive() {
      return txActive;
    },
    connect: async () => undefined,
    release: async () => undefined,
    startTransaction: async () => {
      txActive = true;
    },
    commitTransaction: async () => {
      txActive = false;
    },
    rollbackTransaction: async () => {
      txActive = false;
    },
    query: async (sql: string, params?: unknown[], useStructuredResult?: boolean) => {
      const res = await executeQuery(sql, params ?? []);
      if (useStructuredResult) {
        return { records: res, affected: res.length, raw: res };
      }
      if (isTopLevelUpdateOrDelete(sql)) {
        return [res, res.length];
      }
      return res;
    },
  } as unknown as QueryRunner;

  Object.defineProperty(ds, 'isInitialized', { value: true, configurable: true });
  ds.createQueryRunner = () => fakeRunner;
  ds.query = async <T = unknown>(sql: string, params?: unknown[]) => {
    const res = await executeQuery(sql, params ?? []);
    if (isTopLevelUpdateOrDelete(sql)) {
      return [res, res.length] as T;
    }
    return res as T;
  };
  ds.transaction = (async (...args: unknown[]) => {
    const run = (typeof args[0] === 'function' ? args[0] : args[1]) as (
      mgr: typeof ds.manager,
    ) => Promise<unknown>;
    return run(ds.manager);
  }) as typeof ds.transaction;

  const templateRepo = {
    find: async () =>
      [...templateRows.values()].sort(
        (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime(),
      ),
    findOne: async (opts: { where: { code?: string } }) =>
      opts.where.code ? (templateRows.get(opts.where.code) ?? null) : null,
    save: async (entity: MailTemplateEntity) => {
      templateRows.set(entity.code, entity);
      return entity;
    },
    remove: async (entity: MailTemplateEntity) => {
      templateRows.delete(entity.code);
      return entity;
    },
  };

  const provider = options?.provider ?? new DryRunMailProvider();
  const service = new MailService(
    cfg,
    provider,
    ds.getRepository(MailMessageEntity),
    templateRepo as never,
    ds,
  );

  return { service, rows, templateRows, cfg };
}

describe('MailModule 模板渲染与安全转义', () => {
  it('全部 4 套内置模板的示例变量均可渲染出 HTML 与纯文本降级内容', () => {
    expect(MAIL_TEMPLATE_DESCRIPTORS.length).toBe(4);
    for (const descriptor of MAIL_TEMPLATE_DESCRIPTORS) {
      const rendered = renderMailTemplate(descriptor.id, descriptor.sampleVars);
      expect(rendered.subject.length).toBeGreaterThan(4);
      expect(rendered.htmlBody).toContain('<!DOCTYPE html>');
      expect(rendered.htmlBody).toContain('LEC 乐程软件工作室');
      expect(rendered.textBody.length).toBeGreaterThan(10);
    }
  });

  it('严格转义 HTML 注入并拦截 javascript: 危险链接', () => {
    const rendered = renderMailTemplate('recruit-offer', {
      candidateName: '<script>alert(1)</script>',
      season: '2026 秋季招新',
      track: '后端 & 安全',
      onboardingNote: '第一行\n<b>第二行</b>',
    });
    expect(rendered.htmlBody).not.toContain('<script>');
    expect(rendered.htmlBody).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(rendered.htmlBody).toContain('&lt;b&gt;第二行&lt;/b&gt;');

    expect(() =>
      renderMailTemplate('recruit-offer', {
        candidateName: '张同学',
        season: '2026 秋季招新',
        track: '后端',
        onboardingNote: '入群说明',
        confirmUrl: 'javascript:alert(1)',
      }),
    ).toThrow();
  });

  it('富文本模板中多行 textarea 变量在芯片与插值节点均转为 <br />，且保留模板自身排版换行不被污染', () => {
    const noticeTpl = MAIL_TEMPLATE_DESCRIPTORS.find((t) => t.code === 'studio-notice')!;
    const richMultilineTpl = {
      ...noticeTpl,
      bodyTemplate: [
        '<p>\n  芯片形式：<span data-mail-var="body">{{body}}</span>\n</p>',
        '<p>\n  插值形式：{{body}}\n</p>',
      ].join('\n'),
    };
    const rendered = renderDynamicMailTemplate(richMultilineTpl, {
      title: '例会通知',
      body: '<b>第一段</b>\n\n第二段\r\n第三行',
    });

    expect(rendered.htmlBody).toContain(
      '<p style="margin:0 0 14px;">\n  芯片形式：&lt;b&gt;第一段&lt;/b&gt;<br /><br />第二段<br />第三行\n</p>',
    );
    expect(rendered.htmlBody).toContain(
      '<p style="margin:0 0 14px;">\n  插值形式：&lt;b&gt;第一段&lt;/b&gt;<br /><br />第二段<br />第三行\n</p>',
    );
    expect(rendered.htmlBody).not.toContain('</p><br /><p');
    expect(rendered.htmlBody).not.toContain('<p style="margin:0 0 14px;"><br />');
    expect(rendered.textBody).toContain('<b>第一段</b>\n\n第二段\n第三行');
  });
});

describe('MailModule Provider 选择与阿里云 DirectMail 签名请求', () => {
  let mockServer: HttpServer;
  let mockUrl = '';
  let lastFormBody = '';
  let nextStatus = 200;
  let nextResponseBody = JSON.stringify({ EnvId: 'env-123456', RequestId: 'req-abc' });

  beforeAll(async () => {
    mockServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        lastFormBody = Buffer.concat(chunks).toString('utf8');
        res.statusCode = nextStatus;
        res.setHeader('Content-Type', 'application/json');
        res.end(nextResponseBody);
      });
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const addr = mockServer.address();
    if (addr && typeof addr === 'object') {
      mockUrl = `http://127.0.0.1:${addr.port}/`;
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  });

  const payload = {
    messageId: 'mail-test', fromAddress: 'offer@example.test', fromName: 'LEC',
    toEmail: 'student@example.test', subject: '测试', htmlBody: '<p>Hello</p>', textBody: 'Hello',
  };

  it('DirectMail 网关超时或发出请求后断连时保留待核对状态', async () => {
    const cfg = { accessKeyId: 'test-key', accessKeySecret: 'test-secret', region: 'cn-hangzhou' };
    const provider = new AliyunDmMailProvider({ ...cfg, endpoint: mockUrl });
    nextStatus = 504;
    nextResponseBody = '';
    try {
      await expect(provider.send(payload)).rejects.toBeInstanceOf(MailDeliveryUncertainError);
    } finally {
      nextStatus = 200;
      nextResponseBody = JSON.stringify({ EnvId: 'env-123456', RequestId: 'req-abc' });
    }
    const dropped = createServer((req) => {
      req.resume();
      req.on('end', () => req.socket.destroy());
    });
    await new Promise<void>((resolve) => dropped.listen(0, '127.0.0.1', resolve));
    try {
      const endpoint = 'http://127.0.0.1:' + (dropped.address() as AddressInfo).port;
      await expect(new AliyunDmMailProvider({ ...cfg, endpoint }).send(payload))
        .rejects.toBeInstanceOf(MailDeliveryUncertainError);
    } finally {
      await new Promise<void>((resolve) => dropped.close(() => resolve()));
    }
  });

  it('DirectMail 明确拒绝建连时允许队列退避重试', async () => {
    const unused = createServer();
    await new Promise<void>((resolve) => unused.listen(0, '127.0.0.1', resolve));
    const { port } = unused.address() as AddressInfo;
    await new Promise<void>((resolve) => unused.close(() => resolve()));

    const provider = new AliyunDmMailProvider({
      accessKeyId: 'test-key', accessKeySecret: 'test-secret', region: 'cn-hangzhou',
      endpoint: 'http://127.0.0.1:' + port,
    });
    await expect(provider.send(payload)).rejects.toThrow('DirectMail 建连失败');
    const { service } = await createInMemoryMailHarness({ provider });
    const { message } = await service.enqueue({
      idempotencyKey: 'connection-refused', templateId: 'recruit-offer', toEmail: payload.toEmail,
      vars: MAIL_TEMPLATE_DESCRIPTORS.find(({ code }) => code === 'recruit-offer')!.sampleVars,
    }, { userId: 'captain-1', displayName: '队长', source: 'test' });
    expect(await service.processQueueBatch()).toMatchObject({ failed: 1, dead: 0 });
    expect(await service.getMessage(message.id)).toMatchObject({ status: 'failed', retryable: true });
  });

  it('DirectMail 建连失败识别兼容 ENETUNREACH / EHOSTUNREACH 与 Node.js 双栈 AggregateError', () => {
    const mkSysErr = (code: string, syscall?: string) =>
      Object.assign(new Error(code), { code, ...(syscall ? { syscall } : {}) });

    expect(isConnectionSetupError(mkSysErr('ENETUNREACH'))).toBe(true);
    expect(isConnectionSetupError(mkSysErr('EHOSTUNREACH'))).toBe(true);

    // 双栈建连全部属于建连前错误（直接或置于 fetch TypeError.cause 中）→ 可安全重试
    const allSetupAgg = new AggregateError([
      mkSysErr('ECONNREFUSED', 'connect'),
      mkSysErr('ENETUNREACH'),
    ]);
    expect(isConnectionSetupError(allSetupAgg)).toBe(true);
    expect(isConnectionSetupError(new TypeError('fetch failed', { cause: allSetupAgg }))).toBe(true);

    // 混入连接建立后断连错误或空 AggregateError → 判定为投递状态不确定，禁止盲目重试
    const mixedAgg = new AggregateError([
      mkSysErr('ECONNREFUSED', 'connect'),
      mkSysErr('ECONNRESET', 'read'),
    ]);
    expect(isConnectionSetupError(mixedAgg)).toBe(false);
    expect(isConnectionSetupError(new TypeError('fetch failed', { cause: mixedAgg }))).toBe(false);
    expect(isConnectionSetupError(new AggregateError([]))).toBe(false);
    expect(isConnectionSetupError(new TypeError('fetch failed', { cause: new AggregateError([]) }))).toBe(false);
  });

  it('SMTP 在 DATA 后掉线时保留待核对状态，明确拒绝建连仍可重试', async () => {
    let acceptedData = 0;
    const server = createSmtpServer((socket) => {
      socket.setEncoding('utf8');
      socket.write('220 test SMTP\r\n');
      let buffer = '';
      let dataStarted = false;
      socket.on('data', (chunk: string) => {
        buffer += chunk;
        const lines = buffer.split('\r\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (dataStarted) {
            if (line === '.') {
              acceptedData += 1;
              socket.resetAndDestroy();
            }
          } else if (line === 'DATA') {
            dataStarted = true;
            socket.write('354 continue\r\n');
          } else {
            socket.write('250 OK\r\n');
          }
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const config = { host: '127.0.0.1', port, secure: false, user: 'test', pass: 'test' };
    const provider = new SmtpMailProvider(config);
    try {
      await expect(provider.send(payload)).rejects.toBeInstanceOf(MailDeliveryUncertainError);
      expect(acceptedData).toBe(1);
    } finally {
      provider.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    const disconnected = new SmtpMailProvider(config);
    try {
      await expect(disconnected.send(payload)).rejects.not.toBeInstanceOf(MailDeliveryUncertainError);
    } finally {
      disconnected.close();
    }
  });

  it('createMailProvider 按配置返回 DryRun / SMTP / AliyunDM 实例', () => {
    expect(createMailProvider(loadAppConfig({ MAIL_PROVIDER: 'dry-run' }))).toBeInstanceOf(
      DryRunMailProvider,
    );
    expect(createMailProvider(loadAppConfig({ MAIL_PROVIDER: 'smtp' }))).toBeInstanceOf(
      SmtpMailProvider,
    );
    expect(createMailProvider(loadAppConfig({ MAIL_PROVIDER: 'aliyun-dm' }))).toBeInstanceOf(
      AliyunDmMailProvider,
    );
  });

  it('AliyunDmMailProvider 正确构造 SingleSendMail 签名表单并解析 EnvId / 错误码', async () => {
    const provider = new AliyunDmMailProvider({
      accessKeyId: 'LTAI-test-key',
      accessKeySecret: 'secret-test-value',
      region: 'cn-hangzhou',
      endpoint: mockUrl,
    });

    const result = await provider.send({
      messageId: 'msg-1',
      fromAddress: 'offer@mail.lecspace.top',
      fromName: 'LEC 乐程软件工作室',
      toEmail: 'student@qq.com',
      subject: '测试 Offer',
      htmlBody: '<p>Hello</p>',
      textBody: 'Hello',
      tagName: 'lec-orbit-recruit',
    });

    expect(result.provider).toBe('aliyun-dm');
    expect(result.providerMessageId).toBe('env-123456');

    const params = new URLSearchParams(lastFormBody);
    expect(params.get('Action')).toBe('SingleSendMail');
    expect(params.get('AccountName')).toBe('offer@mail.lecspace.top');
    expect(params.get('ToAddress')).toBe('student@qq.com');
    expect(params.get('TagName')).toBe('lec-orbit-recruit');
    expect(params.get('ReplyToAddress')).toBe('false');
    expect(params.get('SignatureMethod')).toBe('HMAC-SHA1');
    expect(params.get('Signature')?.length).toBeGreaterThan(10);

    nextStatus = 400;
    nextResponseBody = JSON.stringify({
      Code: 'InvalidMailAddress.NotFound',
      Message: 'The specified mail address does not exist.',
    });
    await expect(
      provider.send({
        messageId: 'msg-2',
        fromAddress: 'missing@mail.lecspace.top',
        fromName: 'LEC',
        toEmail: 'student@qq.com',
        subject: '测试',
        htmlBody: '<p>Hi</p>',
        textBody: 'Hi',
      }),
    ).rejects.toThrow('InvalidMailAddress.NotFound');
  });
});

describe('MailService Outbox 幂等、批量校验、限速、退避与死信重投', () => {
  const captainActor = {
    userId: 'sub-captain',
    displayName: '队长',
    source: 'orbit-captain',
  };

  it('相同 idempotencyKey 重复入队只保留 1 条记录且不重复发送', async () => {
    const { service, rows } = await createInMemoryMailHarness();
    const vars = MAIL_TEMPLATE_DESCRIPTORS[0].sampleVars;

    const first = await service.enqueue(
      {
        idempotencyKey: 'offer:2026-fall:20260001',
        templateId: 'recruit-offer',
        toEmail: 'Alice@QQ.com ',
        toName: 'Alice',
        vars,
      },
      captainActor,
    );
    const second = await service.enqueue(
      {
        idempotencyKey: 'offer:2026-fall:20260001',
        templateId: 'recruit-offer',
        toEmail: 'alice@qq.com',
        toName: 'Alice',
        vars,
      },
      captainActor,
    );

    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect(second.message.id).toBe(first.message.id);
    expect(first.message.toEmail).toBe('alice@qq.com');
    await expect(service.enqueue({
      idempotencyKey: 'offer:2026-fall:20260001', templateId: 'recruit-offer', toEmail: 'other@qq.com', vars,
    }, captainActor)).rejects.toMatchObject({ status: 409 });
    expect(rows.size).toBe(1);
  });

  it('批量入队若任一收件人参数缺失则整批拒绝零写入；合法批次自动去重', async () => {
    const { service, rows } = await createInMemoryMailHarness();
    const goodVars = MAIL_TEMPLATE_DESCRIPTORS[0].sampleVars;

    await expect(
      service.enqueueBatch(
        {
          batchKey: '2026-fall-offer',
          templateId: 'recruit-offer',
          recipients: [
            { toEmail: 'a@qq.com', vars: goodVars },
            { toEmail: 'b@qq.com', vars: { candidateName: '缺字段同学' } },
          ],
        },
        captainActor,
      ),
    ).rejects.toThrow('第 2 位收件人');
    expect(rows.size).toBe(0);

    const ok = await service.enqueueBatch(
      {
        batchKey: '2026-fall-offer',
        templateId: 'recruit-offer',
        recipients: [
          { toEmail: 'a@qq.com', vars: goodVars },
          { toEmail: 'b@qq.com', vars: goodVars },
          { toEmail: 'A@QQ.COM', vars: goodVars },
        ],
      },
      captainActor,
    );
    expect(ok.total).toBe(3);
    expect(ok.queued).toBe(2);
    expect(ok.deduplicated).toBe(1);
    expect(rows.size).toBe(2);

    // 相同 batchKey 重试整批发信（全部去重）必须返回稳定有效的原 batchId，getBatchSummary 不得返回 404
    const retrySameBatch = await service.enqueueBatch(
      {
        batchKey: '2026-fall-offer',
        templateId: 'recruit-offer',
        recipients: [
          { toEmail: 'a@qq.com', vars: goodVars },
          { toEmail: 'b@qq.com', vars: goodVars },
        ],
      },
      captainActor,
    );
    expect(retrySameBatch.queued).toBe(0);
    expect(retrySameBatch.deduplicated).toBe(2);
    expect(retrySameBatch.batchId).toBe(ok.batchId);

    const summary = await service.getBatchSummary(retrySameBatch.batchId);
    expect(summary.batchId).toBe(ok.batchId);
    expect(summary.counts.total).toBe(2);
    expect(summary.items).toHaveLength(2);
  });

  it('批量去重复用原单发记录及升级前的批次编号', async () => {
    const { service, rows } = await createInMemoryMailHarness();
    const vars = MAIL_TEMPLATE_DESCRIPTORS[0].sampleVars;
    const templateId = 'recruit-offer';
    const email = 'existing@example.com';
    const original = await service.enqueue({ templateId, toEmail: email, vars, idempotencyKey: 'old-single' }, captainActor);
    const replay = await service.enqueueBatch({
      batchKey: 'adopted', templateId,
      recipients: [{ toEmail: email, vars, idempotencyKey: 'old-single' }],
    }, captainActor);
    expect(replay.queued).toBe(0);
    expect(replay.items[0].message.id).toBe(original.message.id);
    expect((await service.getBatchSummary(replay.batchId)).counts.total).toBe(1);

    const legacyId = '12a7b188-7884-49c7-b6ed-44468ec7ad48';
    await service.enqueue({
      templateId, toEmail: email, vars, batchId: legacyId,
      idempotencyKey: `${templateId}:old-batch:${email}`,
    }, captainActor);
    const appended = await service.enqueueBatch({
      batchKey: 'old-batch', templateId, recipients: [{ toEmail: 'new@example.com', vars }],
    }, captainActor);
    expect(appended.batchId).toBe(legacyId);
    expect((await service.getBatchSummary(legacyId)).counts.total).toBe(2);
    expect(rows.size).toBe(3);
  });

  it('外发成功后写回 sent 遇数据库瞬断绝不重复投递，恢复后自动补写为 sent，超时僵死锁收敛为 dead 待人工核对', async () => {
    let sendCalls = 0;
    const countingProvider: MailProvider = {
      kind: 'smtp',
      send: async () => {
        sendCalls += 1;
        return { provider: 'smtp', providerMessageId: `<sent-${sendCalls}@mail.lecspace.top>` };
      },
    };

    // 前 3 次写回 sent 全部失败（耗尽 dispatchClaimedMessage 内短退避重试），第 4 次恢复成功
    const { service, rows } = await createInMemoryMailHarness({
      provider: countingProvider,
      failSentWriteCount: 3,
    });

    const { message } = await service.enqueue(
      {
        idempotencyKey: 'sent-writeback-outage-1',
        templateId: 'recruit-offer',
        toEmail: 'candidate@qq.com',
        vars: MAIL_TEMPLATE_DESCRIPTORS[0].sampleVars,
      },
      captainActor,
    );

    const firstTick = await service.processQueueBatch();
    expect(firstTick.sent).toBe(1);
    expect(sendCalls).toBe(1);
    // 此时 DB 写回失败，行仍停留在 sending
    expect(rows.get(message.id)!.status).toBe('sending');

    // 模拟锁已超过 staleLockSeconds，随后 DB 恢复执行下一轮巡检：
    // 必须优先通过补偿队列写回 sent，且绝不能被 recoverStaleLocks 回退为 failed 再次发信
    rows.get(message.id)!.status = 'pending'; // 混合版本部署中，旧副本可能已回收并重排该记录。
    rows.get(message.id)!.locked_at = null;
    const secondTick = await service.processQueueBatch();
    expect(secondTick.recoveredStale).toBe(0);
    expect(secondTick.claimed).toBe(0);
    expect(sendCalls).toBe(1);
    expect(rows.get(message.id)!.status).toBe('sent');
    expect(rows.get(message.id)!.provider_message_id).toBe('<sent-1@mail.lecspace.top>');

    // 另测进程崩溃场景（不在内存补偿队列中的超时 sending 记录）：回收后进入 dead 待核对，不自动重发
    const { message: crashedMsg } = await service.enqueue(
      {
        idempotencyKey: 'crashed-sending-1',
        templateId: 'studio-notice',
        toEmail: 'member@qq.com',
        vars: MAIL_TEMPLATE_DESCRIPTORS[3].sampleVars,
      },
      captainActor,
    );
    const crashedRow = rows.get(crashedMsg.id)!;
    crashedRow.status = 'sending';
    crashedRow.attempts = 1;
    crashedRow.locked_at = new Date(Date.now() - 300_000);
    crashedRow.locked_by = 'dead-pod-1';

    const thirdTick = await service.processQueueBatch();
    expect(thirdTick.recoveredStale).toBe(1);
    expect(thirdTick.claimed).toBe(0);
    expect(sendCalls).toBe(1);
    expect(rows.get(crashedMsg.id)!.status).toBe('dead');
    expect(rows.get(crashedMsg.id)!.last_error).toContain('投递状态未知');
    expect((await service.getMessage(crashedMsg.id)).retryable).toBe(false);
    await expect(service.retryMessage(crashedMsg.id)).rejects.toThrow('投递状态待核对');
  });

  it('失败按指数退避并在达到 maxAttempts 后进入 dead，支持手动重投与取消', async () => {
    expect(computeRetryDelaySeconds(1, 30)).toBe(30);
    expect(computeRetryDelaySeconds(2, 30)).toBe(60);
    expect(computeRetryDelaySeconds(3, 30)).toBe(120);
    expect(computeRetryDelaySeconds(20, 30)).toBe(3600);

    let shouldFail = true;
    const flakyProvider: MailProvider = {
      kind: 'smtp',
      send: async () => {
        if (shouldFail) throw new Error('421 temporary smtp busy');
        return { provider: 'smtp', providerMessageId: '<ok@mail.lecspace.top>' };
      },
    };

    const { service, rows } = await createInMemoryMailHarness({
      maxAttempts: 2,
      provider: flakyProvider,
    });

    const { message } = await service.enqueue(
      {
        idempotencyKey: 'retry-case-1',
        templateId: 'studio-notice',
        toEmail: 'dev@163.com',
        vars: MAIL_TEMPLATE_DESCRIPTORS[3].sampleVars,
      },
      captainActor,
    );

    const r1 = await service.processQueueBatch();
    expect(r1.claimed).toBe(1);
    expect(r1.failed).toBe(1);
    expect(rows.get(message.id)?.status).toBe('failed');
    expect(rows.get(message.id)?.attempts).toBe(1);

    // 将下次重试时间拨回现在，触发第 2 次失败 -> dead
    rows.get(message.id)!.next_retry_at = new Date(Date.now() - 1000);
    const r2 = await service.processQueueBatch();
    expect(r2.dead).toBe(1);
    expect(rows.get(message.id)?.status).toBe('dead');

    // 修复通道后人工重投 -> sent
    shouldFail = false;
    const retried = await service.retryMessage(message.id);
    expect(retried.status).toBe('pending');
    expect(retried.attempts).toBe(0);

    const r3 = await service.processQueueBatch();
    expect(r3.sent).toBe(1);
    expect(rows.get(message.id)?.status).toBe('sent');
    expect(rows.get(message.id)?.provider_message_id).toBe('<ok@mail.lecspace.top>');

    // 已发送邮件不允许再取消
    await expect(service.cancelMessage(message.id)).rejects.toThrow('无法取消');
  });

  it('达到每分钟限速预算时暂停认领，避免触发上游并发风控', async () => {
    const { service } = await createInMemoryMailHarness({ rateLimitPerMinute: 1 });
    const vars = MAIL_TEMPLATE_DESCRIPTORS[3].sampleVars;

    await service.enqueue(
      { idempotencyKey: 'rl-1', templateId: 'studio-notice', toEmail: 'u1@qq.com', vars },
      captainActor,
    );
    await service.enqueue(
      { idempotencyKey: 'rl-2', templateId: 'studio-notice', toEmail: 'u2@qq.com', vars },
      captainActor,
    );

    const firstTick = await service.processQueueBatch();
    expect(firstTick.sent).toBe(1);

    const secondTick = await service.processQueueBatch();
    expect(secondTick.claimed).toBe(0);
    expect(secondTick.sent).toBe(0);
  });
});

describe('MailController 与 InternalMailController 权限与 HTTP 校验', () => {
  let app: INestApplication;
  let baseUrl = '';

  const captainUser: AuthUser = {
    userId: 'u-captain',
    username: 'apries',
    displayName: '队长',
    avatar: '',
    organizations: ['lec-studio'],
    roles: ['captain'],
    permissions: [OrbitPermission.MailManage],
    isStudio: true,
    isCaptain: true,
  };

  const memberUser: AuthUser = {
    userId: 'u-member',
    username: 'member1',
    displayName: '成员',
    avatar: '',
    organizations: ['lec-studio'],
    roles: ['member'],
    permissions: [],
    isStudio: true,
    isCaptain: false,
  };

  const testCaptainUser: AuthUser = {
    userId: 'u-test-captain',
    username: 'qa.captain',
    displayName: '测试队长',
    avatar: '',
    organizations: ['lec-studio'],
    roles: ['captain'],
    permissions: [OrbitPermission.MailManage],
    isStudio: true,
    isCaptain: true,
    isTestAccount: true,
  };

  const testCfg = loadAppConfig({ ORBIT_INTERNAL_TOKEN: 'secret-internal-bus-token' });

  beforeAll(async () => {
    const harness = await createInMemoryMailHarness();

    @Module({
      controllers: [MailController, InternalMailController],
      providers: [
        { provide: APP_CONFIG, useValue: testCfg },
        { provide: MailService, useValue: harness.service },
        {
          provide: AuthService,
          useValue: {
            verifyToken: async (token: string) => {
              if (token === 'captain-token') return captainUser;
              if (token === 'member-token') return memberUser;
              if (token === 'test-captain-token') return testCaptainUser;
              throw new Error('invalid');
            },
          },
        },
      ],
    })
    class MailHttpTestModule {}

    app = await NestFactory.create(MailHttpTestModule, new NodeAdapter(), {
      logger: ['error'],
    });
    app.useGlobalFilters(new OrbitHttpExceptionFilter());
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('普通工作室成员访问 /api/v1/mail/templates 返回 403，队长返回 200', async () => {
    const memberResp = await fetch(`${baseUrl}/api/v1/mail/templates`, {
      headers: { Authorization: 'Bearer member-token' },
    });
    expect(memberResp.status).toBe(403);

    const captainResp = await fetch(`${baseUrl}/api/v1/mail/templates`, {
      headers: { Authorization: 'Bearer captain-token' },
    });
    expect(captainResp.status).toBe(200);
    const json = (await captainResp.json()) as { items: unknown[] };
    expect(json.items.length).toBe(4);
  });

  it('队长可预览并入队发送 Offer，非法邮箱返回 400 中文错误', async () => {
    const badResp = await fetch(`${baseUrl}/api/v1/mail/send`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer captain-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'bad-email-1',
        templateId: 'recruit-offer',
        toEmail: 'not-an-email',
        vars: MAIL_TEMPLATE_DESCRIPTORS[0].sampleVars,
      }),
    });
    expect(badResp.status).toBe(400);
    const badJson = (await badResp.json()) as { error: string };
    expect(badJson.error).toContain('邮箱');

    const okResp = await fetch(`${baseUrl}/api/v1/mail/send`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer captain-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'http-offer-1',
        templateId: 'recruit-offer',
        toEmail: 'freshman@qq.com',
        toName: '张同学',
        vars: MAIL_TEMPLATE_DESCRIPTORS[0].sampleVars,
      }),
    });
    expect(okResp.status).toBe(202);
    const okJson = (await okResp.json()) as { deduplicated: boolean; message: { status: string } };
    expect(okJson.deduplicated).toBe(false);
    expect(okJson.message.status).toBe('pending');
  });

  it('内部总线 /internal/v1/mail/send 校验 X-Orbit-Internal-Token', async () => {
    const unauth = await fetch(`${baseUrl}/internal/v1/mail/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(unauth.status).toBe(401);

    const authed = await fetch(`${baseUrl}/internal/v1/mail/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Orbit-Internal-Token': 'secret-internal-bus-token',
      },
      body: JSON.stringify({
        idempotencyKey: 'internal-notice-1',
        sourceApp: 'lec-doc',
        templateId: 'studio-notice',
        toEmail: 'member@163.com',
        vars: MAIL_TEMPLATE_DESCRIPTORS[3].sampleVars,
      }),
    });
    expect(authed.status).toBe(202);
  });

  it('队长可独立维护自定义模板与覆盖系统模板，并直接用自定义模板发信', async () => {
    const createResp = await fetch(`${baseUrl}/api/v1/mail/templates`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer captain-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        code: 'hackathon-invite',
        name: '黑客松邀请函',
        description: '工作室内部黑客松报名确认模板',
        bannerTheme: 'amber',
        bannerSubtitle: 'LEC HACKATHON',
        bannerSlogan: '48 小时把想法变成现实',
        subjectTemplate: '{{candidateName}}，欢迎参加乐程黑客松！',
        bodyTemplate:
          '<p style="text-align:center"><strong><span data-mail-var="candidateName">{{candidateName}}</span></strong>，你已成功入选 <span data-mail-var="teamName">{{teamName}}</span>。</p><div data-mail-block="info-row" data-label="签到时间" data-var="checkinTime" data-text=""></div><div data-mail-block="button" data-label="查看赛程" data-url-var="" data-href="https://lecspace.top" data-align="center"></div>',
        infoRows: [],
        signature: '乐程黑客松组委会',
        variables: [
          { key: 'candidateName', label: '姓名', sample: '王同学', required: true },
          {
            key: 'teamName',
            label: '分组',
            sample: 'AI 创意组',
            required: true,
            kind: 'select',
            options: ['AI 创意组', '全栈组', '游戏组'],
          },
          { key: 'checkinTime', label: '签到时间', sample: '周六 09:00' },
        ],
      }),
    });
    expect(createResp.status).toBe(201);

    const listResp = await fetch(`${baseUrl}/api/v1/mail/templates`, {
      headers: { Authorization: 'Bearer captain-token' },
    });
    const listJson = (await listResp.json()) as { items: Array<{ code: string }> };
    expect(listJson.items.some((t) => t.code === 'hackathon-invite')).toBe(true);

    const sendCustomResp = await fetch(`${baseUrl}/api/v1/mail/send`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer captain-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'custom-tpl-1',
        templateId: 'hackathon-invite',
        toEmail: 'hacker@qq.com',
        vars: { candidateName: '王同学', teamName: '全栈组', checkinTime: '周六 09:00' },
      }),
    });
    expect(sendCustomResp.status).toBe(202);
    const sendCustomJson = (await sendCustomResp.json()) as {
      message: { subject: string; templateId: string };
    };
    expect(sendCustomJson.message.templateId).toBe('hackathon-invite');
    expect(sendCustomJson.message.subject).toBe('王同学，欢迎参加乐程黑客松！');

    // 删除自定义模板后不再出现在列表
    const delResp = await fetch(`${baseUrl}/api/v1/mail/templates/hackathon-invite`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer captain-token' },
    });
    expect(delResp.status).toBe(200);
    const delJson = (await delResp.json()) as { action: string };
    expect(delJson.action).toBe('deleted');
  });

  it('安全与驱动回归：空队列认领不崩、禁止 percent-encoding 绕过 query token、拦截保留变量键与 NUL 字节', async () => {
    // 1. 空队列执行 processQueueBatch 不抛出 TypeError（验证顶层 SELECT CTE 与 PG 元组防御）
    const { service: emptySvc } = await createInMemoryMailHarness();
    const emptyReport = await emptySvc.processQueueBatch();
    expect(emptyReport).toEqual({
      recoveredStale: 0,
      claimed: 0,
      sent: 0,
      failed: 0,
      dead: 0,
    });

    // 2. percent-encoding 路径试图通过 ?token= 绕过邮件内部接口禁 query token 必须返回 401
    const encodedResp = await fetch(
      `${baseUrl}/internal/v1/%6dail/send?token=secret-internal-bus-token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: 'encoded-bypass-test',
          templateId: 'recruit-offer',
          toEmail: 'bypass@qq.com',
          vars: { candidateName: '绕过测试' },
        }),
      },
    );
    expect(encodedResp.status).toBe(401);

    // 3. MailVarsSchema 拒绝 constructor/prototype 保留键
    const protoResp = await fetch(`${baseUrl}/api/v1/mail/preview`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer captain-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        templateId: 'recruit-offer',
        vars: { candidateName: '测试', constructor: 'evil' },
      }),
    });
    expect(protoResp.status).toBe(400);

    // 4. 额外变量中的 NUL 字节会被剥离后再落库 normalizedVars，不致 PG jsonb 报错
    const offerDesc = MAIL_TEMPLATE_DESCRIPTORS.find((d) => d.id === 'recruit-offer')!;
    const rendered = renderMailTemplate('recruit-offer', {
      ...offerDesc.sampleVars,
      extraNote: 'hello\u0000world',
    });
    expect(rendered.normalizedVars.extraNote).toBe('helloworld');
  });

  it('受控测试队长账号仅允许只读查询与预览，禁止修改正式邮件模板或触发任何发信写操作', async () => {
    const headers = {
      Authorization: 'Bearer test-captain-token',
      'Content-Type': 'application/json',
    };

    // 1. 只读与纯预览接口放行
    const templatesResp = await fetch(`${baseUrl}/api/v1/mail/templates`, { headers });
    expect(templatesResp.status).toBe(200);
    const previewResp = await fetch(`${baseUrl}/api/v1/mail/preview`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        templateId: 'recruit-offer',
        vars: MAIL_TEMPLATE_DESCRIPTORS[0].sampleVars,
      }),
    });
    expect(previewResp.status).toBe(200);

    // 2. 模板增/改/删、单发、群发、重试、取消一律 403 拒绝
    const dummyUuid = '00000000-0000-4000-8000-000000000001';
    const writeRequests: Array<[string, string, unknown?]> = [
      ['POST', '/api/v1/mail/templates', {
        code: 'qa-illegal-tpl',
        name: '测试污染模板',
        bannerTheme: 'ocean',
        bannerSubtitle: 'QA',
        bannerSlogan: 'QA',
        subjectTemplate: 'QA',
        bodyTemplate: '<p>QA</p>',
        signature: 'QA',
      }],
      ['PUT', '/api/v1/mail/templates/recruit-offer', {
        name: '被测试号篡改的模板',
        bannerTheme: 'ocean',
        bannerSubtitle: 'QA',
        bannerSlogan: 'QA',
        subjectTemplate: 'QA',
        bodyTemplate: '<p>QA</p>',
        signature: 'QA',
      }],
      ['DELETE', '/api/v1/mail/templates/recruit-offer'],
      ['POST', '/api/v1/mail/send', {
        idempotencyKey: 'qa-send-blocked-1',
        templateId: 'recruit-offer',
        toEmail: 'real-member@qq.com',
        vars: MAIL_TEMPLATE_DESCRIPTORS[0].sampleVars,
      }],
      ['POST', '/api/v1/mail/send-batch', {
        batchKey: 'qa-batch-blocked-1',
        templateId: 'recruit-offer',
        recipients: [
          { toEmail: 'real-member@qq.com', vars: MAIL_TEMPLATE_DESCRIPTORS[0].sampleVars },
        ],
      }],
      ['GET', '/api/v1/mail/messages'],
      ['GET', `/api/v1/mail/messages/${dummyUuid}`],
      ['GET', `/api/v1/mail/batches/${dummyUuid}`],
      ['POST', `/api/v1/mail/messages/${dummyUuid}/retry`],
      ['POST', `/api/v1/mail/messages/${dummyUuid}/cancel`],
      ['POST', `/api/v1/mail/batches/${dummyUuid}/retry`],
    ];

    for (const [method, path, body] of writeRequests) {
      const resp = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });
      expect(resp.status).toBe(403);
    }
  });
});
