import 'reflect-metadata';
import { describe, expect, it } from 'bun:test';
import { ConflictException } from '@nestjs/common';
import { DataSource, type QueryRunner } from 'typeorm';
import { ZodError } from 'zod';
import { loadAppConfig } from '../src/config/env.config.js';
import { ALL_ENTITIES } from '../src/database/data-source.js';
import {
  PunchNotificationEntity,
  PunchNotificationReceiptEntity,
  PunchReportEntity,
  PunchTeamEventEntity,
  PunchTeamLedgerEntryEntity,
} from '../src/modules/punch/entities/punch-collab.entities.js';
import { PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import type { PunchAuthUser } from '../src/modules/punch/punch-auth.guard.js';
import { PunchTeamOpsController } from '../src/modules/punch/punch-team-ops.controller.js';

const CAPTAIN: PunchAuthUser = {
  userId: 'captain-1',
  ssoSub: 'sub-captain-1',
  permissions: [],
  teamId: 'team-1',
  username: 'captain',
  displayName: '队长',
  role: 'admin',
  enrollYear: 2024,
  isTestAccount: false,
};

/** 绑定真实 TypeORM PostgreSQL 元数据的记录型 DataSource，验证聚合/投影 SQL 不加载大列 proof_file_base64。 */
async function createRecordingDataSource(
  responder?: (sql: string, params: unknown[]) => unknown,
) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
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

  const noopBroadcaster = new Proxy({}, { get: () => () => undefined });
  const fakeRunner = {
    connection: ds,
    dataSource: ds,
    manager: ds.manager,
    broadcaster: noopBroadcaster,
    isReleased: false,
    isTransactionActive: false,
    connect: async () => undefined,
    release: async () => undefined,
    query: async (sql: string, params: unknown[] = [], useStructuredResult?: boolean) => {
      calls.push({ sql, params });
      const res = responder ? responder(sql, params) : [];
      if (useStructuredResult) {
        const records = Array.isArray(res) ? res : [];
        return { records, affected: records.length, raw: records };
      }
      return res;
    },
  } as unknown as QueryRunner;

  Object.defineProperty(ds, 'isInitialized', { value: true, configurable: true });
  ds.createQueryRunner = () => fakeRunner;
  ds.query = async <T = unknown>(sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    return (responder ? responder(sql, params) : []) as T;
  };
  ds.transaction = (async (...args: unknown[]) => {
    const run = (typeof args[0] === 'function' ? args[0] : args[1]) as (
      mgr: typeof ds.manager,
    ) => Promise<unknown>;
    return run(ds.manager);
  }) as typeof ds.transaction;

  return { ds, calls };
}

function makeController(ds: DataSource) {
  return new PunchTeamOpsController(
    ds.getRepository(PunchTeamEventEntity),
    ds.getRepository(PunchTeamLedgerEntryEntity),
    ds.getRepository(PunchReportEntity),
    ds.getRepository(PunchNotificationEntity),
    ds.getRepository(PunchNotificationReceiptEntity),
    ds.getRepository(PunchUserEntity),
    {} as never,
    loadAppConfig({ NODE_ENV: 'test' }),
  );
}

describe('PunchTeamOpsController 账本 OOM 防护、无键冲正与服务端 Zod 校验', () => {
  it('ledgerSummary / ledgerTrend / exportLedger 绝不查询 proof_file_base64 大字段，且聚合结果正确', async () => {
    const { ds, calls } = await createRecordingDataSource((sql) => {
      if (sql.includes('COUNT(*)')) {
        return [{ incomeCents: '15000', expenseCents: '4200', entryCount: '3' }];
      }
      if (sql.includes('ORDER BY "e"."occurred_at" ASC')) {
        return [
          {
            e_id: 'e1',
            e_occurred_at: new Date('2026-10-01T10:00:00.000Z'),
            e_type: 'income',
            e_amount_cents: 10000,
          },
          {
            e_id: 'e2',
            e_occurred_at: new Date('2026-10-02T10:00:00.000Z'),
            e_type: 'expense',
            e_amount_cents: 4200,
          },
        ];
      }
      if (sql.includes('FROM "punch_team_ledger_entries" "PunchTeamLedgerEntryEntity"')) {
        return [
          {
            PunchTeamLedgerEntryEntity_id: 'e1',
            PunchTeamLedgerEntryEntity_occurred_at: new Date('2026-10-01T10:00:00.000Z'),
            PunchTeamLedgerEntryEntity_type: 'income',
            PunchTeamLedgerEntryEntity_status: 'active',
            PunchTeamLedgerEntryEntity_amount_cents: 10000,
            PunchTeamLedgerEntryEntity_category: '活动经费',
            PunchTeamLedgerEntryEntity_counterparty: '学院',
            PunchTeamLedgerEntryEntity_note: '拨款',
          },
        ];
      }
      return [];
    });

    const controller = makeController(ds);

    const summary = await controller.ledgerSummary(CAPTAIN);
    expect(summary).toEqual({
      incomeCents: 15000,
      expenseCents: 4200,
      netCents: 10800,
      balanceCents: 10800,
      entryCount: 3,
      count: 3,
    });

    const trend = await controller.ledgerTrend(CAPTAIN, 'month');
    expect(trend.items).toEqual([
      {
        bucketKey: '2026-10',
        incomeCents: 10000,
        expenseCents: 4200,
        netCents: 5800,
        entryCount: 2,
      },
    ]);

    const csv = await controller.exportLedger(CAPTAIN);
    expect(csv).toContain('e1,2026-10-01T10:00:00.000Z,income,active,10000,"活动经费","学院","拨款"');

    // 三条查询均不得包含 proof_file_base64
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.sql.toLowerCase()).not.toContain('proof_file_base64');
      expect(call.sql).toContain("actor.status = 'test'");
    }
    expect(calls[0]!.sql).toContain('SUM(CASE WHEN "e"."type" = \'income\'');
    expect(calls[0]!.sql).toContain('COUNT(*)');
  });

  it('无 requestKey 冲正作废后支持再次无 requestKey 重新冲正，且存在有效冲正时拒绝重复冲正', async () => {
    const entries = new Map<string, PunchTeamLedgerEntryEntity>();
    const now = new Date('2026-11-29T00:00:00.000Z');
    const orig = Object.assign(new PunchTeamLedgerEntryEntity(), {
      id: 'orig-entry-1',
      teamId: CAPTAIN.teamId,
      occurredAt: now,
      type: 'expense' as const,
      status: 'active' as const,
      amountCents: 2500,
      category: '物资采购',
      counterparty: '五金店',
      note: '网线',
      proofFileName: null,
      proofFileMimeType: null,
      proofFileBase64: null,
      createdBy: CAPTAIN.userId,
      reversalOfEntryId: null,
      voidedAt: null,
      voidedBy: null,
      voidReason: null,
      createdAt: now,
      updatedAt: now,
    });
    entries.set(orig.id, orig);

    const fakeRepo: Record<string, unknown> = {
      create: (data: Partial<PunchTeamLedgerEntryEntity>) =>
        Object.assign(new PunchTeamLedgerEntryEntity(), data),
      findOne: async (opts: { where: { id?: string; teamId?: string } }) => {
        const hit = opts.where.id ? entries.get(opts.where.id) : undefined;
        return hit && hit.teamId === opts.where.teamId ? hit : null;
      },
      exists: async (opts: { where: { teamId: string; reversalOfEntryId: string; status: string } }) =>
        [...entries.values()].some(
          (e) =>
            e.teamId === opts.where.teamId &&
            e.reversalOfEntryId === opts.where.reversalOfEntryId &&
            e.status === opts.where.status,
        ),
      save: async (entity: PunchTeamLedgerEntryEntity) => {
        entries.set(entity.id, entity);
        return entity;
      },
      createQueryBuilder: () => ({
        insert: () => ({
          values: (val: PunchTeamLedgerEntryEntity) => ({
            orIgnore: () => ({
              returning: () => ({
                execute: async () => {
                  if (entries.has(val.id)) return { raw: [] };
                  entries.set(val.id, val);
                  return { raw: [{ id: val.id }] };
                },
              }),
            }),
          }),
        }),
      }),
    };
    fakeRepo.manager = {
      transaction: async <T>(fn: (mgr: { getRepository: () => typeof fakeRepo }) => Promise<T>) =>
        fn({ getRepository: () => fakeRepo }),
    };

    const controller = new PunchTeamOpsController(
      {} as never,
      fakeRepo as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      loadAppConfig({ NODE_ENV: 'test' }),
    );

    // 1. 首次无 requestKey 冲正成功
    const rev1 = await controller.reverseLedger(CAPTAIN, orig.id, {});
    expect(rev1.status).toBe('active');
    expect(rev1.reversalOfEntryId).toBe(orig.id);
    expect(rev1.type).toBe('income');

    // 2. 存在有效冲正时再次无 requestKey 冲正返回 409
    await expect(controller.reverseLedger(CAPTAIN, orig.id, {})).rejects.toThrow(ConflictException);

    // 3. 作废首次冲正记录
    const voidedRev1 = await controller.voidLedger(CAPTAIN, rev1.id, { reason: '冲正备注有误' });
    expect(voidedRev1.status).toBe('voided');
    expect(voidedRev1.voidReason).toBe('冲正备注有误');

    // 4. 再次无 requestKey 冲正成功，生成新主键且状态为 active
    const rev2 = await controller.reverseLedger(CAPTAIN, orig.id, { note: '重新冲正' });
    expect(rev2.id).not.toBe(rev1.id);
    expect(rev2.status).toBe('active');
    expect(rev2.note).toBe('重新冲正');
    expect(rev2.reversalOfEntryId).toBe(orig.id);
  });

  it('voidLedger、processReport 与 createLedger 凭证参数严格执行服务端 Zod 校验', async () => {
    const controller = new PunchTeamOpsController(
      {} as never,
      {
        create: (v: unknown) => v,
        createQueryBuilder: () => ({
          insert: () => ({
            values: () => ({
              orIgnore: () => ({
                returning: () => ({
                  execute: async () => ({ raw: [{ id: 'ok' }] }),
                }),
              }),
            }),
          }),
        }),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      loadAppConfig({ NODE_ENV: 'test' }),
    );

    // 1. voidLedger 拦截非字符串 / 超长 reason，防止 .trim() 报 500
    await expect(controller.voidLedger(CAPTAIN, 'e1', { reason: 12345 })).rejects.toThrow(ZodError);
    await expect(
      controller.voidLedger(CAPTAIN, 'e1', { reason: 'x'.repeat(501) }),
    ).rejects.toThrow(ZodError);

    // 2. processReport 拦截非法状态与非字符串/超长备注
    await expect(
      controller.processReport(CAPTAIN, 'r1', { status: 'deleted' }),
    ).rejects.toThrow(ZodError);
    await expect(
      controller.processReport(CAPTAIN, 'r1', { processingStatus: 'hacked' }),
    ).rejects.toThrow(ZodError);
    await expect(
      controller.processReport(CAPTAIN, 'r1', { note: 999 }),
    ).rejects.toThrow(ZodError);
    await expect(
      controller.processReport(CAPTAIN, 'r1', { processingNote: 'y'.repeat(2001) }),
    ).rejects.toThrow(ZodError);

    // 3. createLedger 凭证校验
    const baseInput = {
      occurredAt: '2026-11-29T00:00:00.000Z',
      type: 'expense' as const,
      amountCents: 100,
      category: '报销',
    };
    const validBase64 = Buffer.from('hello-ledger-proof').toString('base64');

    // 拒绝主动脚本 MIME
    await expect(
      controller.createLedger(CAPTAIN, {
        ...baseInput,
        proofFileName: 'xss.html',
        proofFileMimeType: 'text/html',
        proofFileBase64: validBase64,
      }),
    ).rejects.toThrow(ZodError);
    await expect(
      controller.createLedger(CAPTAIN, {
        ...baseInput,
        proofFileName: 'xss.svg',
        proofFileMimeType: 'image/svg+xml',
        proofFileBase64: validBase64,
      }),
    ).rejects.toThrow(ZodError);

    // 拒绝不成对的凭证字段
    await expect(
      controller.createLedger(CAPTAIN, {
        ...baseInput,
        proofFileBase64: validBase64,
      }),
    ).rejects.toThrow(ZodError);
    await expect(
      controller.createLedger(CAPTAIN, {
        ...baseInput,
        proofFileName: 'receipt.png',
        proofFileMimeType: 'image/png',
      }),
    ).rejects.toThrow(ZodError);

    // 拒绝非法 Base64
    await expect(
      controller.createLedger(CAPTAIN, {
        ...baseInput,
        proofFileName: 'receipt.png',
        proofFileMimeType: 'image/png',
        proofFileBase64: '!!!not-base64!!!',
      }),
    ).rejects.toThrow(ZodError);

    // 拒绝超过 2 MiB 的解码体积
    const oversizeBase64 = Buffer.alloc(2 * 1024 * 1024 + 1).toString('base64');
    await expect(
      controller.createLedger(CAPTAIN, {
        ...baseInput,
        proofFileName: 'big.pdf',
        proofFileMimeType: 'application/pdf',
        proofFileBase64: oversizeBase64,
      }),
    ).rejects.toThrow(ZodError);

    // 允许安全 MIME 且恰好 2 MiB 的凭证
    const exactMaxBase64 = Buffer.alloc(2 * 1024 * 1024).toString('base64');
    const createdPdf = await controller.createLedger(CAPTAIN, {
      ...baseInput,
      proofFileName: 'invoice.pdf',
      proofFileMimeType: 'application/pdf',
      proofFileBase64: exactMaxBase64,
    });
    expect(createdPdf.proofFileMimeType).toBe('application/pdf');

    const createdOctet = await controller.createLedger(CAPTAIN, {
      ...baseInput,
      proofFileName: 'raw.bin',
      proofFileMimeType: 'application/octet-stream',
      proofFileBase64: validBase64,
    });
    expect(createdOctet.proofFileMimeType).toBe('application/octet-stream');
  });
});
