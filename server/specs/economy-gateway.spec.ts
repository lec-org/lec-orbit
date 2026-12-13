import 'reflect-metadata';
import { describe, expect, it } from 'bun:test';
import { BadRequestException, ConflictException, ForbiddenException, GoneException } from '@nestjs/common';
import { loadAppConfig } from '../src/config/env.config.js';
import { OrbitPermission, type AuthUser } from '../src/modules/auth/auth.types.js';
import { EconomyGatewayService } from '../src/modules/economy/economy-gateway.service.js';
import { SpendCoinSchema } from '../src/modules/economy/economy.types.js';
import { MiniAppCredentialEntity } from '../src/modules/economy/entities/mini-app-credential.entity.js';
import { EconomyOrderParticipantEntity } from '../src/modules/economy/entities/economy-order-participant.entity.js';
import { EconomyOrderEntity } from '../src/modules/economy/entities/economy-order.entity.js';
import { MiniAppVersionEntity } from '../src/modules/miniapps/entities/mini-app-version.entity.js';
import { MiniAppEntity } from '../src/modules/miniapps/entities/mini-app.entity.js';
import { PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import { OrbitMemberEntity } from '../src/modules/roster/entities/orbit-member.entity.js';
import { getShanghaiWeekKey } from '../src/common/utils/week-key.js';

const cfg = loadAppConfig({ NODE_ENV: 'test' });

const FORMAL_USER: AuthUser = {
  userId: 'sub-opponent',
  username: 'opponent',
  displayName: '应战同学',
  avatar: '',
  organizations: ['lec-studio'],
  roles: ['lec-studio:member'],
  permissions: [],
  isStudio: true,
  isCaptain: false,
  isTestAccount: false,
};

describe('EconomyGatewayService 交易隔离、过期退款提交与定时回收复检', () => {
  it('查询订单识别历史收款方角色并返回交易对方', async () => {
    const now = new Date();
    const order = { id: '订单', acceptExpiresAt: now, createdAt: now };
    const participants = [{ role: 'creator', userId: '付款人' }, { role: 'recipient', userId: FORMAL_USER.userId }];
    const db = {
      getRepository: (entity: unknown) => entity === EconomyOrderEntity
        ? { findOne: async () => order }
        : { find: async () => participants },
    };
    const gateway = new EconomyGatewayService(db as never, cfg, {} as never, {} as never);
    expect((await gateway.getWager(FORMAL_USER, '应用', order.id)).opponentUserId).toBe(FORMAL_USER.userId);
  });

  it('私密约战仅参与者或正式经济管理员可查看和取消，公开约战允许普通成员旁观', async () => {
    const order = {
      id: '订单', creatorUserId: '发起人', status: 'pending_accept', createdAt: new Date(), acceptExpiresAt: new Date(),
    };
    const participants = [{ userId: '发起人', role: 'creator' }, { userId: '应战人', role: 'opponent' }];
    const manager = {
      createQueryBuilder: () => ({ setLock: () => ({ where: () => ({ getOne: async () => ({ ...order }) }) }) }),
      find: async () => participants,
      save: async () => undefined,
    };
    const db = {
      getRepository: () => ({ findOne: async () => order, find: manager.find }),
      transaction: (run: (mgr: typeof manager) => Promise<void>) => run(manager),
    };
    const gateway = new EconomyGatewayService(db as never, cfg, {} as never, {} as never);
    const admin = { ...FORMAL_USER, permissions: [OrbitPermission.EconomyAdmin] };
    const tester = { ...admin, isTestAccount: true };
    for (const user of [FORMAL_USER, { ...FORMAL_USER, isCaptain: true }, tester]) {
      await expect(gateway.getWager(user, '应用', order.id)).rejects.toMatchObject({ status: 403 });
      await expect(gateway.cancelWager(user, '应用', order.id)).rejects.toMatchObject({ status: 403 });
    }
    for (const user of [admin, ...participants.map(p => ({ ...FORMAL_USER, userId: p.userId }))]) {
      expect((await gateway.getWager(user, '应用', order.id)).orderId).toBe(order.id);
      expect(await gateway.cancelWager(user, '应用', order.id)).toEqual({ ok: true });
    }
    participants.pop();
    expect((await gateway.getWager(FORMAL_USER, '应用', order.id)).orderId).toBe(order.id);
    await expect(gateway.cancelWager(FORMAL_USER, '应用', order.id)).rejects.toMatchObject({ status: 403 });
    await expect(gateway.getWager(tester, '应用', order.id)).rejects.toMatchObject({ status: 403 });
  });

  it('受控经济管理员不能取消正式成员发起的对局，退款前即拒绝', async () => {
    const order = { creatorUserId: '正式成员', status: 'pending_accept' };
    const manager = {
      createQueryBuilder: () => ({ setLock: () => ({ where: () => ({ getOne: async () => order }) }) }),
    };
    const db = { transaction: (run: (mgr: typeof manager) => Promise<void>) => run(manager) };
    const gateway = new EconomyGatewayService(db as never, cfg, {} as never, {} as never);
    const tester = {
      ...FORMAL_USER, roles: ['lec-studio:economy-admin'], permissions: [OrbitPermission.EconomyAdmin], isTestAccount: true,
    };
    await expect(gateway.cancelWager(tester, '应用', '正式对局')).rejects.toMatchObject({
      status: 403, message: '受控测试账号仅可取消自己发起的历史赌约',
    });
  });

  it('assertTradingCounterparty 补查 PunchUserEntity（logtoUserId 或 id）命中 status=test 时抛 403', async () => {
    const punchRows = [
      { id: 'pu-by-logto', logtoUserId: 'sub-punch-test', username: 'qa.logto', status: 'test' },
      { id: 'pu-legacy-test-id', logtoUserId: null, username: 'qa.legacy', status: 'test' },
      { id: 'pu-active', logtoUserId: 'sub-formal', username: 'formal.user', status: 'active' },
    ];

    const fakeManager = {
      findOne: async (entity: unknown) => {
        if (entity === OrbitMemberEntity) return null;
        return null;
      },
      find: async (entity: unknown, opts?: { where?: Array<{ logtoUserId?: string; id?: string }> }) => {
        if (entity !== PunchUserEntity || !Array.isArray(opts?.where)) return [];
        return punchRows.filter((row) =>
          opts.where!.some(
            (cond) =>
              (cond.logtoUserId !== undefined && row.logtoUserId === cond.logtoUserId) ||
              (cond.id !== undefined && row.id === cond.id),
          ),
        );
      },
    };

    const gateway = new EconomyGatewayService(
      { manager: fakeManager } as never,
      cfg,
      {} as never,
      {} as never,
    );

    // 1. 按 logtoUserId 命中 punch_users.status = 'test'
    await expect(gateway.assertTradingCounterparty('sub-punch-test')).rejects.toThrow(
      ForbiddenException,
    );
    // 2. 按历史 punch_users.id 命中 punch_users.status = 'test'
    await expect(gateway.assertTradingCounterparty('pu-legacy-test-id')).rejects.toThrow(
      ForbiddenException,
    );
    // 3. 正式成员正常放行
    await expect(gateway.assertTradingCounterparty('sub-formal')).resolves.toBeUndefined();
  });

  it('acceptWager 发现赌约过期时先在事务内正常提交退款，再在事务外抛 410 GoneException', async () => {
    const expiredOrder: EconomyOrderEntity = Object.assign(new EconomyOrderEntity(), {
      id: 'order-expired-1',
      appId: 'app-1',
      orderType: 'escrow_wager' as const,
      externalMatchId: 'match-1',
      title: '过期对局',
      asset: 'coin' as const,
      amount: 20,
      weekKey: getShanghaiWeekKey(new Date()),
      status: 'pending_accept' as EconomyOrderEntity['status'],
      creatorUserId: 'sub-creator',
      summary: '',
      acceptExpiresAt: new Date(Date.now() - 60_000),
      settleExpiresAt: null,
      settledAt: null,
      createdAt: new Date(Date.now() - 120_000),
      updatedAt: new Date(Date.now() - 120_000),
    });
    const creatorPart = Object.assign(new EconomyOrderParticipantEntity(), {
      orderId: expiredOrder.id,
      userId: 'sub-creator',
      role: 'creator' as const,
      stakeAmount: 20,
      holdId: 'hold-creator-1',
      outcome: '',
      payoutDelta: 0,
      acceptedAt: new Date(Date.now() - 120_000),
    });

    let txCommitted = false;
    let txRolledBack = false;
    const releasedHolds: string[] = [];

    const fakeManager = {
      createQueryBuilder: () => ({
        setLock: () => ({
          where: () => ({
            getOne: async () => expiredOrder,
          }),
        }),
      }),
      findOne: async () => null,
      find: async (entity: unknown) => {
        if (entity === EconomyOrderParticipantEntity) return [creatorPart];
        return [];
      },
      save: async (_entity: unknown, obj: unknown) => obj,
    };

    const fakeDataSource = {
      transaction: async <T>(fn: (mgr: typeof fakeManager) => Promise<T>) => {
        try {
          const result = await fn(fakeManager);
          txCommitted = true;
          return result;
        } catch (err) {
          txRolledBack = true;
          throw err;
        }
      },
    };

    const fakeLedger = {
      releaseHoldTx: async (_mgr: unknown, holdId: string) => {
        releasedHolds.push(holdId);
      },
    };

    const gateway = new EconomyGatewayService(
      fakeDataSource as never,
      cfg,
      fakeLedger as never,
      {} as never,
    );

    await expect(gateway.acceptWager(FORMAL_USER, 'app-1', expiredOrder.id)).rejects.toThrow(
      GoneException,
    );
    expect(txCommitted).toBe(true);
    expect(txRolledBack).toBe(false);
    expect(releasedHolds).toEqual(['hold-creator-1']);
    expect(expiredOrder.status).toBe('expired');
  });

  it('reapExpiredOrders 持行锁后按最新状态复检：刚进入 locked 且未到结算超时的订单绝不被误回收', async () => {
    const now = new Date();
    const currentWeekKey = getShanghaiWeekKey(now);

    // 扫描阶段看到的是刚过 acceptExpiresAt 的 pending_accept
    const scannedStale = Object.assign(new EconomyOrderEntity(), {
      id: 'order-just-accepted',
      appId: 'app-1',
      asset: 'coin' as const,
      weekKey: currentWeekKey,
      status: 'pending_accept' as const,
      acceptExpiresAt: new Date(now.getTime() - 1000),
      settleExpiresAt: null,
    });
    // 拿到行锁时，订单已被应战转为 locked 且 settleExpiresAt 在未来 30 分钟
    const latestLocked = Object.assign(new EconomyOrderEntity(), {
      id: 'order-just-accepted',
      appId: 'app-1',
      asset: 'coin' as const,
      weekKey: currentWeekKey,
      status: 'locked' as const,
      acceptExpiresAt: new Date(now.getTime() - 1000),
      settleExpiresAt: new Date(now.getTime() + 30 * 60_000),
    });

    // 另一笔确实已过结算超时的 locked 订单应正常回收
    const genuinelyExpired: EconomyOrderEntity = Object.assign(new EconomyOrderEntity(), {
      id: 'order-really-expired',
      appId: 'app-1',
      asset: 'coin' as const,
      weekKey: currentWeekKey,
      status: 'locked' as EconomyOrderEntity['status'],
      acceptExpiresAt: new Date(now.getTime() - 3600_000),
      settleExpiresAt: new Date(now.getTime() - 10_000),
    });

    const latestById = new Map<string, EconomyOrderEntity>([
      [latestLocked.id, latestLocked],
      [genuinelyExpired.id, genuinelyExpired],
    ]);

    const releasedHolds: string[] = [];
    const fakeManager = {
      createQueryBuilder: () => {
        let targetId = '';
        return {
          setLock: function () {
            return this;
          },
          where: function (_sql: string, params: { id: string }) {
            targetId = params.id;
            return this;
          },
          getOne: async () => latestById.get(targetId) ?? null,
        };
      },
      find: async (_entity: unknown, opts: { where: { orderId: string } }) => [
        Object.assign(new EconomyOrderParticipantEntity(), {
          orderId: opts.where.orderId,
          userId: 'u1',
          role: 'creator' as const,
          holdId: `hold-${opts.where.orderId}`,
          outcome: '',
          payoutDelta: 0,
        }),
      ],
      save: async (_entity: unknown, obj: unknown) => obj,
    };

    const fakeDataSource = {
      getRepository: () => ({
        createQueryBuilder: () => ({
          where: () => ({
            take: () => ({
              getMany: async () => [scannedStale, genuinelyExpired],
            }),
          }),
        }),
      }),
      transaction: async <T>(fn: (mgr: typeof fakeManager) => Promise<T>) => fn(fakeManager),
    };

    const fakeLedger = {
      releaseHoldTx: async (_mgr: unknown, holdId: string) => {
        releasedHolds.push(holdId);
      },
    };

    const gateway = new EconomyGatewayService(
      fakeDataSource as never,
      cfg,
      fakeLedger as never,
      {} as never,
    );

    const reaped = await gateway.reapExpiredOrders();
    expect(reaped).toBe(1);
    expect(latestLocked.status).toBe('locked');
    expect(genuinelyExpired.status).toBe('expired');
    expect(releasedHolds).toEqual(['hold-order-really-expired']);
  });
});

describe('EconomyGatewayService.spendCoin 工坊应用内乐币消费销毁', () => {
  function createSpendHarness(options?: {
    appScopes?: string[];
    credentialStatus?: 'active' | 'revoked' | null;
    initialBalance?: number;
  }) {
    const orders = new Map<string, EconomyOrderEntity>();
    const participantsByOrder = new Map<string, EconomyOrderParticipantEntity[]>();
    const lockKeys: string[] = [];
    const pushedEvents: Array<{ userId: string; event: unknown }> = [];
    const ledgerSpendCalls: Array<Record<string, unknown>> = [];
    const ledgerTransferCalls: Array<Record<string, unknown>> = [];
    let saveCalls = 0;
    let insertCalls = 0;
    let balance = options?.initialBalance ?? 2000;
    const scopes = options?.appScopes ?? ['user.profile', 'economy.spend', 'economy.tip'];
    const versionId = '00000000-0000-4000-8000-000000000010';

    const fakeManager = {
      query: async (sql: string, params?: unknown[]) => {
        if (sql.includes('pg_advisory_xact_lock') && Array.isArray(params)) {
          lockKeys.push(String(params[0]));
        }
        return [];
      },
      findOne: async (entity: unknown, opts?: { where?: Record<string, unknown> }) => {
        if (entity === EconomyOrderEntity) {
          const id = String(opts?.where?.id ?? '');
          return orders.get(id) ?? null;
        }
        if (entity === MiniAppEntity) {
          return {
            id: String(opts?.where?.id ?? 'lec-vs-lec'),
            status: 'published',
            activeVersionId: versionId,
          };
        }
        if (entity === MiniAppVersionEntity) {
          return {
            id: versionId,
            appId: String(opts?.where?.appId ?? 'lec-vs-lec'),
            status: 'approved',
            manifestJson: { permissions: { scopes } },
          };
        }
        if (entity === MiniAppCredentialEntity) {
          if (!options?.credentialStatus) return null;
          return {
            appId: String(opts?.where?.appId ?? 'lec-vs-lec'),
            status: options.credentialStatus,
            allowedAssets: ['coin'],
            maxCoinPerOrder: 50,
          };
        }
        return null;
      },
      find: async (entity: unknown, opts?: { where?: { orderId?: string } }) => {
        if (entity === EconomyOrderParticipantEntity) {
          return participantsByOrder.get(String(opts?.where?.orderId ?? '')) ?? [];
        }
        return [];
      },
      create: <T>(_entity: new () => T, data: Partial<T>): T => ({ ...(data as T) }),
      insert: async (entity: unknown, obj: unknown) => {
        insertCalls += 1;
        if (entity === EconomyOrderEntity) {
          const order = obj as EconomyOrderEntity;
          if (orders.has(order.id)) {
            throw new Error(`duplicate key value violates unique constraint on economy_orders(${order.id})`);
          }
          orders.set(order.id, order);
        } else if (entity === EconomyOrderParticipantEntity) {
          const items = Array.isArray(obj) ? obj : [obj];
          for (const raw of items) {
            const part = raw as EconomyOrderParticipantEntity;
            const list = participantsByOrder.get(part.orderId) ?? [];
            if (list.some((p) => p.userId === part.userId)) {
              throw new Error(`duplicate key value violates unique constraint on economy_order_participants`);
            }
            list.push(part);
            participantsByOrder.set(part.orderId, list);
          }
        }
        return obj;
      },
      save: async (_entity: unknown, obj: unknown) => {
        saveCalls += 1;
        return obj;
      },
    };

    const fakeDataSource = {
      transaction: async <T>(fn: (mgr: typeof fakeManager) => Promise<T>) => fn(fakeManager),
    };

    const fakeLedger = {
      spendCoinsTx: async (_mgr: unknown, input: { amount: number; [k: string]: unknown }) => {
        ledgerSpendCalls.push({ ...input });
        if (balance < input.amount) {
          throw new BadRequestException(`当前可用乐币不足（需要 ${input.amount}，可用 ${balance}）`);
        }
        balance -= input.amount;
        return { alreadyProcessed: false, coinBalance: balance };
      },
      getUserRiskMetrics: async () => ({
        account: { coinBalance: balance },
        weeklyRecordedMinutes: 180,
        dailyCoinAbsVolume: 0,
        weeklyCoinGain: 0,
        weeklyPunchNetMinutes: 0,
        activeOrdersCount: 0,
      }),
      transferCoinTx: async (_mgr: unknown, input: { amount: number; [k: string]: unknown }) => {
        ledgerTransferCalls.push({ ...input });
        if (balance < input.amount) {
          throw new BadRequestException(`当前可用乐币不足（需要 ${input.amount}，可用 ${balance}）`);
        }
        balance -= input.amount;
        return { netReceived: input.amount, burnAmount: 0 };
      },
    };

    const fakeHub = {
      pushToUser: async (userId: string, event: unknown) => {
        pushedEvents.push({ userId, event });
      },
    };

    const gateway = new EconomyGatewayService(
      fakeDataSource as never,
      cfg,
      fakeLedger as never,
      fakeHub as never,
    );

    return {
      gateway,
      orders,
      lockKeys,
      pushedEvents,
      ledgerSpendCalls,
      ledgerTransferCalls,
      getSaveCalls: () => saveCalls,
      getInsertCalls: () => insertCalls,
      getBalance: () => balance,
    };
  }

  it('正常 648 档位消费：不受 50/200 P2P 限额拦截，原子落单、写入 orderId 账本并推送已结算事件', async () => {
    const h = createSpendHarness({ initialBalance: 1000 });
    const key = '11111111-1111-4111-8111-111111111111';

    const dto = await h.gateway.spendCoin(FORMAL_USER, 'lec-vs-lec', {
      amount: 648,
      title: '星海礼盒（6480 星萃）',
      itemId: 'pack_648',
      idempotencyKey: key,
    });

    expect(dto.orderId).toBe(key);
    expect(dto.appId).toBe('lec-vs-lec');
    expect(dto.orderType).toBe('miniapp_spend');
    expect(dto.matchId).toBe('pack_648');
    expect(dto.asset).toBe('coin');
    expect(dto.amount).toBe(648);
    expect(dto.status).toBe('settled');
    expect(dto.creatorUserId).toBe(FORMAL_USER.userId);
    expect(dto.participants).toHaveLength(1);
    expect(dto.participants[0]).toMatchObject({
      userId: FORMAL_USER.userId,
      role: 'creator',
      stakeAmount: 648,
      outcome: 'loss',
      payoutDelta: -648,
    });

    expect(h.getBalance()).toBe(352);
    expect(h.lockKeys).toEqual([`economy-order:${key}`]);
    expect(h.getInsertCalls()).toBe(2);
    expect(h.getSaveCalls()).toBe(0);
    expect(h.ledgerSpendCalls).toHaveLength(1);
    expect(h.ledgerSpendCalls[0]).toMatchObject({
      userId: FORMAL_USER.userId,
      amount: 648,
      reason: 'miniapp_spend',
      title: '星海礼盒（6480 星萃）',
      idempotencyKey: `spend:${key}:${FORMAL_USER.userId}`,
      appId: 'lec-vs-lec',
      orderId: key,
    });
    expect(h.pushedEvents).toHaveLength(1);
    expect(h.pushedEvents[0]).toMatchObject({
      userId: FORMAL_USER.userId,
      event: { type: 'economy.order.settled', payload: { orderId: key, orderType: 'miniapp_spend' } },
    });
  });

  it('相同 idempotencyKey 重试幂等返回原订单且不重扣；同 key 异参或被他单占用抛 409', async () => {
    const h = createSpendHarness({ initialBalance: 1000 });
    const key = '22222222-2222-4222-8222-222222222222';
    const payload = {
      amount: 328,
      title: '凝辉星萃包（3280 星萃）',
      itemId: 'pack_328',
      idempotencyKey: key,
    };

    const first = await h.gateway.spendCoin(FORMAL_USER, 'lec-vs-lec', payload);
    const second = await h.gateway.spendCoin(FORMAL_USER, 'lec-vs-lec', {
      ...payload,
      idempotencyKey: key.toUpperCase(),
    });

    expect(second).toEqual(first);
    expect(h.getBalance()).toBe(672);
    expect(h.ledgerSpendCalls).toHaveLength(1);
    expect(h.pushedEvents).toHaveLength(1);

    // 同 key 但 amount / title / itemId 任一变化 -> 409 ConflictException
    await expect(
      h.gateway.spendCoin(FORMAL_USER, 'lec-vs-lec', { ...payload, amount: 648 }),
    ).rejects.toThrow(ConflictException);
    await expect(
      h.gateway.spendCoin(FORMAL_USER, 'lec-vs-lec', { ...payload, title: '篡改商品名' }),
    ).rejects.toThrow(ConflictException);
    await expect(
      h.gateway.spendCoin(FORMAL_USER, 'lec-vs-lec', { ...payload, itemId: 'pack_648' }),
    ).rejects.toThrow(ConflictException);

    // 同 key 被其他应用或非 miniapp_spend 订单占用 -> 409 ConflictException
    await expect(
      h.gateway.spendCoin(FORMAL_USER, 'other-app', payload),
    ).rejects.toThrow(ConflictException);

    const tipKey = '33333333-3333-4333-8333-333333333333';
    const tipOrder = await h.gateway.tipCoin(
      FORMAL_USER,
      'lec-vs-lec',
      { toUserId: 'sub-recipient', amount: 10, note: '打赏', idempotencyKey: tipKey },
      true,
    );
    expect(tipOrder.orderType).toBe('p2p_tip');
    expect(h.getSaveCalls()).toBe(0);
    expect(h.lockKeys.filter((k) => k === `economy-order:${tipKey}`)).toHaveLength(1);

    // 同一 UUID 跨 tipCoin -> spendCoin 使用同一订单级咨询锁并拦截冲突，绝不二次扣款或覆盖原订单
    await expect(
      h.gateway.spendCoin(FORMAL_USER, 'lec-vs-lec', {
        amount: 10,
        title: '打赏',
        idempotencyKey: tipKey,
      }),
    ).rejects.toThrow(ConflictException);
    expect(h.lockKeys.filter((k) => k === `economy-order:${tipKey}`)).toHaveLength(2);
    expect(h.orders.get(tipKey)?.orderType).toBe('p2p_tip');
    expect(h.ledgerSpendCalls).toHaveLength(1);
    expect(h.ledgerTransferCalls).toHaveLength(1);

    // 反向：同一 UUID 先 spendCoin 再 tipCoin 同样命中同一把锁并抛 409
    await expect(
      h.gateway.tipCoin(
        FORMAL_USER,
        'lec-vs-lec',
        { toUserId: 'sub-recipient', amount: 20, note: '冲突打赏', idempotencyKey: key },
        true,
      ),
    ).rejects.toThrow(ConflictException);
    expect(h.orders.get(key)?.orderType).toBe('miniapp_spend');
    expect(h.ledgerTransferCalls).toHaveLength(1);
  });

  it('测试号、未声明 economy.spend、凭证被吊销抛 403；余额不足抛 400；Schema 校验防溢出', async () => {
    const testUser: AuthUser = { ...FORMAL_USER, isTestAccount: true };
    const h1 = createSpendHarness();
    await expect(
      h1.gateway.spendCoin(testUser, 'lec-vs-lec', { amount: 60, title: '月卡' }),
    ).rejects.toThrow(ForbiddenException);

    const hNoScope = createSpendHarness({ appScopes: ['user.profile', 'economy.read'] });
    await expect(
      hNoScope.gateway.spendCoin(FORMAL_USER, 'lec-vs-lec', { amount: 60, title: '月卡' }),
    ).rejects.toThrow(ForbiddenException);

    const hRevoked = createSpendHarness({ credentialStatus: 'revoked' });
    await expect(
      hRevoked.gateway.spendCoin(FORMAL_USER, 'lec-vs-lec', { amount: 60, title: '月卡' }),
    ).rejects.toThrow(ForbiddenException);

    const hPoor = createSpendHarness({ initialBalance: 100 });
    await expect(
      hPoor.gateway.spendCoin(FORMAL_USER, 'lec-vs-lec', { amount: 648, title: '大礼包' }),
    ).rejects.toThrow(BadRequestException);

    expect(SpendCoinSchema.safeParse({ amount: 648, title: '星海礼盒' }).success).toBe(true);
    expect(SpendCoinSchema.safeParse({ amount: 0, title: '非法零元' }).success).toBe(false);
    expect(SpendCoinSchema.safeParse({ amount: 100_001, title: '超防溢出上限' }).success).toBe(false);
    expect(SpendCoinSchema.safeParse({ amount: 10, title: '坏键', idempotencyKey: 'not-uuid' }).success).toBe(false);
  });
});
