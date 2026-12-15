import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { DataSource } from 'typeorm';
import { loadAppConfig } from '../src/config/env.config.js';
import { ALL_ENTITIES, ALL_MIGRATIONS } from '../src/database/data-source.js';
import { OrbitPermission, type AuthUser } from '../src/modules/auth/auth.types.js';
import { EconomyAdminController } from '../src/modules/economy/economy-admin.controller.js';
import { EconomyGatewayService } from '../src/modules/economy/economy-gateway.service.js';
import { EconomyLedgerService } from '../src/modules/economy/economy-ledger.service.js';
import { MailMessageEntity } from '../src/modules/mail/entities/mail-message.entity.js';
import { MailTemplateEntity } from '../src/modules/mail/entities/mail-template.entity.js';
import { MailService } from '../src/modules/mail/mail.service.js';
import { MAIL_TEMPLATE_DESCRIPTORS } from '../src/modules/mail/mail-templates.js';
import { DryRunMailProvider } from '../src/modules/mail/providers/dry-run-mail.provider.js';
import type { MailProvider } from '../src/modules/mail/providers/mail-provider.interface.js';
import type { PunchAuthUser } from '../src/modules/punch/punch-auth.guard.js';
import {
  PunchNotificationEntity,
  PunchNotificationReceiptEntity,
  PunchReportEntity,
  PunchTeamEventEntity,
  PunchTeamLedgerEntryEntity,
} from '../src/modules/punch/entities/punch-collab.entities.js';
import { PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import { PunchTeamOpsController } from '../src/modules/punch/punch-team-ops.controller.js';
import type { RealtimeHub } from '../src/modules/realtime/realtime.hub.js';
import { OrbitMemberEntity } from '../src/modules/roster/entities/orbit-member.entity.js';
import { RosterService } from '../src/modules/roster/roster.service.js';
import type { S3StorageService } from '../src/modules/storage/s3-storage.service.js';

const dsn = process.env.ORBIT_TEST_POSTGRES_DSN?.trim();

describe.skipIf(!dsn)('PR #27 PostgreSQL 并发回归', () => {
  const schema = 'review27_' + randomUUID().replaceAll('-', '');
  const config = loadAppConfig({ NODE_ENV: 'test', MAIL_WORKER_ENABLED: 'false' });
  const captain: PunchAuthUser = {
    userId: 'captain', ssoSub: 'sender', teamId: 'team', username: 'captain',
    permissions: [],
    displayName: '队长', role: 'admin', enrollYear: 2025,
  };
  let db: DataSource;

  beforeAll(async () => {
    db = await new DataSource({
      type: 'postgres', url: dsn, schema, entities: ALL_ENTITIES, migrations: ALL_MIGRATIONS,
      extra: { options: '-c search_path=' + schema },
    }).initialize();
    await db.query('CREATE SCHEMA "' + schema + '"');
    await db.runMigrations();
  });

  afterAll(async () => {
    if (!db?.isInitialized) return;
    try {
      await db.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE');
    } finally {
      await db.destroy();
    }
  });

  it('并发账本创建及冲正只写一条，同键不同金额返回 409，导出保留列结构', async () => {
    const ledgerRepo = db.getRepository(PunchTeamLedgerEntryEntity);
    const api = new PunchTeamOpsController(
      db.getRepository(PunchTeamEventEntity), ledgerRepo, db.getRepository(PunchReportEntity),
      db.getRepository(PunchNotificationEntity), db.getRepository(PunchNotificationReceiptEntity),
      db.getRepository(PunchUserEntity), {} as S3StorageService, config,
    );
    const input = {
      occurredAt: '2026-11-29T00:00:00.000Z', type: 'expense', amountCents: 500,
      category: '材料,"纸"', note: '=1+1', requestKey: 'new-entry',
    };
    const [first, replay] = await Promise.all([api.createLedger(captain, input), api.createLedger(captain, input)]);
    expect(first.id).toBe(replay.id);
    await expect(api.createLedger(captain, { ...input, amountCents: 300 })).rejects.toMatchObject({ status: 409 });
    await expect(api.createLedger(captain, { ...input, amountCents: 2_147_483_648 })).rejects.toThrow();
    const reversal = { requestKey: 'reverse-entry' };
    const [rev1, rev2] = await Promise.all([
      api.reverseLedger(captain, first.id, reversal), api.reverseLedger(captain, first.id, reversal),
    ]);
    expect(rev1.id).toBe(rev2.id);
    await expect(api.reverseLedger(captain, first.id, { requestKey: 'another-key' })).rejects.toMatchObject({ status: 409 });
    await expect(api.reverseLedger(captain, rev1.id, { requestKey: 'nested-key' })).rejects.toMatchObject({ status: 409 });
    await expect(api.voidLedger(captain, first.id, { reason: '已冲正' })).rejects.toMatchObject({ status: 409 });
    await api.voidLedger(captain, rev1.id, { reason: '重新冲正' });

    const races = await Promise.allSettled(['new-reversal-a', 'new-reversal-b'].map((requestKey) =>
      api.reverseLedger(captain, first.id, { requestKey }),
    ));
    expect(races.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(races.find((result) => result.status === 'rejected')).toMatchObject({ reason: { status: 409 } });
    expect(await ledgerRepo.countBy({ reversalOfEntryId: first.id, status: 'active' })).toBe(1);

    const toVoid = await api.createLedger(captain, { ...input, requestKey: 'void-original' });
    await api.voidLedger(captain, toVoid.id, { reason: '撤销' });
    await expect(api.reverseLedger(captain, toVoid.id, {})).rejects.toMatchObject({ status: 409 });

    // 无 requestKey 冲正 → 作废冲正 → 再次无 requestKey 冲正成功
    const keylessOrig = await api.createLedger(captain, { ...input, requestKey: 'keyless-orig' });
    const keylessRev1 = await api.reverseLedger(captain, keylessOrig.id, {});
    await api.voidLedger(captain, keylessRev1.id, { reason: '作废旧冲正' });
    const keylessRev2 = await api.reverseLedger(captain, keylessOrig.id, { note: '重新冲正' });
    expect(keylessRev2.id).not.toBe(keylessRev1.id);
    expect(keylessRev2.status).toBe('active');
    expect(await api.exportLedger(captain)).toContain('"材料,""纸""","","\'=1+1"');
  });

  it('相同 UUID 的并发打赏只扣款一次，并拦截测试号及不同收款人重放', async () => {
    const ledger = new EconomyLedgerService(db, config);
    const sender: AuthUser = {
      userId: 'sender', username: 'sender', displayName: '发件人', avatar: '',
      organizations: ['lec-studio'], roles: [], permissions: [], isStudio: true, isCaptain: false,
    };
    let pushes = 0;
    const gateway = new EconomyGatewayService(db, config, ledger, {
      pushToUser: async () => { pushes += 1; },
    } as unknown as RealtimeHub);
    await db.getRepository(OrbitMemberEntity).insert({ userId: 'test-recipient', isTestAccount: true, updatedAt: new Date() });
    await ledger.mintCoins({ userId: sender.userId, amount: 100, reason: 'admin_grant', title: '测试', idempotencyKey: 'seed', appId: 'orbit-admin' });

    const tip = { amount: 10, toUserId: 'recipient', note: '感谢', idempotencyKey: randomUUID() };
    const [first, replay] = await Promise.all([
      gateway.tipCoin(sender, 'orbit-native', tip, false),
      gateway.tipCoin(sender, 'orbit-native', { ...tip, idempotencyKey: tip.idempotencyKey.toUpperCase() }, false),
    ]);
    expect(first.orderId).toBe(replay.orderId);
    expect((await ledger.getWalletSummary(sender.userId)).coinBalance).toBe(90);
    expect(pushes).toBe(1);
    await expect(gateway.tipCoin(sender, 'orbit-native', { ...tip, toUserId: 'other' }, false)).rejects.toMatchObject({ status: 409 });
    await expect(gateway.tipCoin(sender, 'orbit-native', { ...tip, toUserId: 'test-recipient' }, false)).rejects.toMatchObject({ status: 403 });
    await expect(gateway.tipCoin({ ...sender, isTestAccount: true }, 'orbit-native', tip, false)).rejects.toMatchObject({ status: 403 });
    const admin = new EconomyAdminController(gateway, ledger);
    const operator = { ...sender, permissions: [OrbitPermission.EconomyAdmin] };
    const testOperator = { ...operator, userId: 'tester', isTestAccount: true };
    await expect(gateway.getWager(testOperator, 'orbit-native', first.orderId)).rejects.toMatchObject({ status: 403 });
    await expect(admin.listCredentials(testOperator)).rejects.toMatchObject({ status: 403 });
    await expect(admin.listDisputedOrders(testOperator)).rejects.toMatchObject({ status: 403 });
    await expect(admin.grantActivityCoins(operator, {
      userId: 'test-recipient', amount: 10, title: '测试',
    })).rejects.toMatchObject({ status: 403 });
  });

  it('花名册登录与启动对账都可按大小写不同的历史用户名隔离未绑定账号', async () => {
    const members = db.getRepository(OrbitMemberEntity);
    const users = db.getRepository(PunchUserEntity);
    const now = new Date();
    await users.insert([
      { id: 'legacy-login', username: 'LegacyLogin', displayName: '历史成员', teamId: 'team', enrollYear: 2025, createdAt: now, updatedAt: now },
      { id: 'legacy-reconcile', username: 'LegacyReconcile', displayName: '历史成员', teamId: 'team', enrollYear: 2025, createdAt: now, updatedAt: now },
      { id: 'bound-formal', username: 'LEGACYLOGIN', logtoUserId: 'formal-user', displayName: '正式成员', teamId: 'team', enrollYear: 2025, createdAt: now, updatedAt: now },
    ]);
    const roster = new RosterService(members, config);
    await roster.upsertFromAuth({
      userId: 'test-login', username: 'legacylogin', displayName: '测试成员', avatar: '',
      organizations: ['lec-studio'], roles: [], permissions: [], isStudio: true, isCaptain: false, isTestAccount: true,
    });
    expect((await users.findOneByOrFail({ id: 'legacy-login' })).status).toBe('test');
    expect((await users.findOneByOrFail({ id: 'bound-formal' })).status).toBe('active');

    await members.insert({ userId: 'test-reconcile', username: 'legacyreconcile', isTestAccount: true, updatedAt: now });
    await roster.reconcileConfiguredTestAccounts();
    expect((await users.findOneByOrFail({ id: 'legacy-reconcile' })).status).toBe('test');
    expect((await users.findOneByOrFail({ id: 'bound-formal' })).status).toBe('active');
  });

  it('花名册定时同步只刷新已绑定成员的资料，保留自定义昵称，重复同步不写入', async () => {
    const members = db.getRepository(OrbitMemberEntity);
    const users = db.getRepository(PunchUserEntity);
    const roster = new RosterService(members, config);
    const before = new Date('2025-01-01T00:00:00Z');
    const base = {
      teamId: 'profile-team', createdAt: before, updatedAt: before, enrollYear: 2022,
      displayName: 'haohuayi', realName: 'haohuayi', avatarUrl: 'yi.png',
    };
    await users.insert([
      { ...base, id: 'old-real', logtoUserId: 's1', username: 'old-login' },
      { ...base, id: 'custom', logtoUserId: 's2', username: 'fish.01', displayName: '沉底的鱼', role: 'admin', status: 'disabled' },
      { ...base, id: 'suffix', logtoUserId: 's3', username: 'lisi.01', displayName: 'lisi', realName: null },
      { ...base, id: 'login', logtoUserId: 's4', username: 'zhangsan.02', displayName: 'zhangsan.02' },
      { ...base, id: 'empty', logtoUserId: 's5', username: 'empty.01', displayName: '  ' },
      { ...base, id: 'other', logtoUserId: 'another-sub', username: 'haohuayi.01' },
      { ...base, id: 'unbound', logtoUserId: null, username: 'unbound.01' },
    ]);
    await members.insert({ userId: 's3', enrollYear: 2023, updatedAt: before });
    const org = [
      { id: 's1', username: 'haohuayi.01', name: '郝华溢', avatar: 'new.png', customData: { enrollYear: 2024 } },
      { id: 's2', username: 'fish.01', name: '王同学', avatar: 'fish.png', customData: { enrollYear: 2100 } },
      { id: 's3', username: 'lisi.01', name: '李四' },
      { id: 's4', username: 'zhangsan.02', name: '张三' },
      { id: 's5', username: 'empty.01', name: '陈同学' },
      { id: 's6', username: 'unbound.01', name: '未绑定成员' },
    ];
    const fetch = spyOn(globalThis, 'fetch');
    try {
      fetch.mockResolvedValueOnce(Response.json({ access_token: 'mock-token' }));
      fetch.mockResolvedValueOnce(Response.json(org));
      await roster.syncFromLecSso();
      expect(await users.findOneByOrFail({ id: 'old-real' })).toMatchObject({
        displayName: '郝华溢', realName: '郝华溢', avatarUrl: 'new.png', enrollYear: 2024, username: 'old-login',
      });
      expect(await users.findOneByOrFail({ id: 'custom' })).toMatchObject({
        displayName: '沉底的鱼', realName: '王同学', avatarUrl: 'fish.png', enrollYear: 2022, role: 'admin', status: 'disabled',
      });
      expect(await users.findOneByOrFail({ id: 'suffix' })).toMatchObject({ displayName: '李四', enrollYear: 2023, avatarUrl: null });
      expect((await users.findOneByOrFail({ id: 'login' })).displayName).toBe('张三');
      expect((await users.findOneByOrFail({ id: 'empty' })).displayName).toBe('陈同学');
      expect(await users.findOneByOrFail({ id: 'other' })).toMatchObject(base);
      expect(await users.findOneByOrFail({ id: 'unbound' })).toMatchObject(base);

      // 固定时间戳，避免两次调用在同一毫秒内掩盖无效写入。
      await users.update({ teamId: base.teamId }, { updatedAt: before });
      fetch.mockResolvedValueOnce(Response.json(org));
      await roster.syncFromLecSso();
      expect(await users.countBy({ teamId: base.teamId, updatedAt: before })).toBe(7);
    } finally {
      fetch.mockRestore();
    }
  });

  it('花名册定时同步在姓名缺失时保留旧值，资料补齐后仅替换无资料 JWT 建档的占位名', async () => {
    const roster = new RosterService(db.getRepository(OrbitMemberEntity), config);
    const users = db.getRepository(PunchUserEntity);
    const now = new Date();
    const base = {
      teamId: 'jwt-team', enrollYear: 2024, createdAt: now, updatedAt: now,
      displayName: '工作室成员', realName: null,
    };
    await users.insert([
      { ...base, id: 'jwt', logtoUserId: '12345678-long', username: 'member_12345678' },
      { ...base, id: 'named', logtoUserId: 'abcdefgh-long', username: 'member_abcdefgh', realName: '旧姓名' },
      { ...base, id: 'independent', logtoUserId: 'nickname', username: 'own-login' },
      { ...base, id: 'renamed', logtoUserId: 'old-name', username: 'old-name-login', displayName: '张三', realName: '张三' },
    ]);
    const fetch = spyOn(globalThis, 'fetch');
    try {
      fetch.mockResolvedValueOnce(Response.json({ access_token: 'mock-token' }));
      fetch.mockResolvedValueOnce(Response.json([
        { id: '12345678-long', username: 'new-login', avatar: 'first.png', customData: { enrollYear: 2025 } },
        { id: 'abcdefgh-long', username: 'login-only', name: ' \t ' },
        { id: 'nickname' },
        { id: 'old-name', username: 'old-name-login' },
      ]));
      await roster.syncFromLecSso();
      expect(await db.getRepository(OrbitMemberEntity).findOneByOrFail({ userId: 'old-name' }))
        .toMatchObject({ displayName: 'old-name-login' });
      expect(await users.findOneByOrFail({ id: 'renamed' })).toMatchObject({ displayName: '张三', realName: '张三' });
      expect(await users.findOneByOrFail({ id: 'jwt' })).toMatchObject({
        displayName: '工作室成员', realName: null, avatarUrl: 'first.png', enrollYear: 2025,
      });
      expect(await users.findOneByOrFail({ id: 'named' })).toMatchObject({ displayName: '工作室成员', realName: '旧姓名' });
      expect(await users.findOneByOrFail({ id: 'independent' })).toMatchObject({ displayName: '工作室成员', realName: null });

      fetch.mockResolvedValueOnce(Response.json([
        { id: '12345678-long', username: 'new-login', name: '新成员' },
        { id: 'abcdefgh-long', name: '新姓名' },
        { id: 'nickname', name: '李同学' },
        { id: 'old-name', name: '张同学' },
      ]));
      await roster.syncFromLecSso();
      expect(await users.findOneByOrFail({ id: 'jwt' })).toMatchObject({ displayName: '新成员', realName: '新成员' });
      expect(await users.findOneByOrFail({ id: 'named' })).toMatchObject({ displayName: '工作室成员', realName: '新姓名' });
      expect(await users.findOneByOrFail({ id: 'independent' })).toMatchObject({ displayName: '工作室成员', realName: '李同学' });
      expect(await users.findOneByOrFail({ id: 'renamed' })).toMatchObject({ displayName: '张同学', realName: '张同学' });
    } finally {
      fetch.mockRestore();
    }
  });

  it('批量幂等与失效租约后的回执在真实队列表中收敛', async () => {
    const repo = db.getRepository(MailMessageEntity);
    const templates = db.getRepository(MailTemplateEntity);
    const limitedConfig = loadAppConfig({
      NODE_ENV: 'test', MAIL_WORKER_ENABLED: 'false', MAIL_RATE_LIMIT_PER_MINUTE: '1',
    });
    const otherWorker = new MailService(limitedConfig, new DryRunMailProvider(), repo, templates, db);
    const actor = { userId: 'captain', displayName: '测试队长', source: 'test' };
    const vars = MAIL_TEMPLATE_DESCRIPTORS[0].sampleVars;
    const templateId = 'recruit-offer';
    const batch = {
      templateId, batchKey: 'test-batch',
      recipients: [{ toEmail: 'one@example.test', vars }, { toEmail: 'two@example.test', vars }],
    };
    const submissions = await Promise.all([
      otherWorker.enqueueBatch(batch, actor), otherWorker.enqueueBatch(batch, actor),
    ]);
    expect(submissions[0].batchId).toBe(submissions[1].batchId);
    expect(submissions.map(({ queued }) => queued).sort()).toEqual([0, 2]);
    await Promise.all(submissions[0].items.map(({ message }) => otherWorker.cancelMessage(message.id)));

    const legacyBatchId = randomUUID();
    const legacy = await otherWorker.enqueue({
      templateId, idempotencyKey: `${templateId}:旧批次:legacy@example.test`,
      toEmail: 'legacy@example.test', batchId: legacyBatchId, vars,
    }, actor);
    const appended = await otherWorker.enqueueBatch({
      templateId, batchKey: '旧批次', recipients: [{ toEmail: 'append@example.test', vars }],
    }, actor);
    expect(appended.batchId).toBe(legacyBatchId);
    await otherWorker.cancelMessage(legacy.message.id);
    await otherWorker.cancelMessage(appended.items[0].message.id);

    const configWithShortLease = loadAppConfig({
      NODE_ENV: 'test', MAIL_WORKER_ENABLED: 'false', MAIL_STALE_LOCK_SECONDS: '30',
      MAIL_RATE_LIMIT_PER_MINUTE: '10', MAIL_WORKER_INTERVAL_MS: '15000',
    });
    let firstId: string;
    let secondId: string;
    const provider: MailProvider = {
      kind: 'dry-run',
      dispatchBudgetMs: 50_000,
      async send({ messageId }) {
        if (messageId === firstId) {
          expect(await otherWorker.getMessage(secondId)).toMatchObject({ status: 'pending', attempts: 0 });
          await repo.update({ id: messageId }, { lockedAt: new Date(Date.now() - 300_000) });
          expect((await otherWorker.processQueueBatch()).recoveredStale).toBe(1);
          expect(await otherWorker.getMessage(secondId)).toMatchObject({ status: 'pending', attempts: 0 });
          await expect(otherWorker.retryMessage(messageId)).rejects.toMatchObject({ status: 409 });
        }
        return { provider: 'dry-run', providerMessageId: 'receipt-after-lease' };
      },
    };
    const sender = new MailService(configWithShortLease, provider, repo, templates, db);
    firstId = (await sender.enqueue({
      templateId, idempotencyKey: 'late-receipt', toEmail: 'late@example.test', vars,
    }, actor)).message.id;
    secondId = (await sender.enqueue({
      templateId, idempotencyKey: 'next-mail', toEmail: 'next@example.test', vars,
    }, actor)).message.id;
    await repo.update({ id: firstId }, { nextRetryAt: new Date(Date.now() - 1000) });
    expect((await sender.processQueueBatch()).sent).toBe(2);
    expect(await sender.getMessage(firstId)).toMatchObject({ status: 'sent', providerMessageId: 'receipt-after-lease' });
    expect(await sender.getMessage(secondId)).toMatchObject({ status: 'sent', attempts: 1 });
  });
});
