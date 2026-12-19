import 'reflect-metadata';
import { BotPushPublicController, extractBotPushClientIp } from '../src/modules/bot-pet/bot-push-public.controller.js';
import { describe, expect, it, mock } from 'bun:test';
import { BadRequestException, ConflictException, HttpException, NotFoundException, PreconditionFailedException, UnauthorizedException } from '@nestjs/common';
import type { DataSource, EntityManager, Repository } from 'typeorm';
import { loadAppConfig } from '../src/config/env.config.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import type { EconomyLedgerService } from '../src/modules/economy/economy-ledger.service.js';
import type { EconomyAccountEntity } from '../src/modules/economy/entities/economy-account.entity.js';
import type { NotificationsService } from '../src/modules/notifications/notifications.service.js';
import {
  BOT_PUSH_IP_RATE_LIMIT_MAX,
  BOT_PUSH_RATE_LIMIT_MAX,
  BOT_TEST_PUSH_RATE_LIMIT_MAX,
  MAX_ACTIVE_BOT_TOKENS_PER_USER,
  PET_FOOD_CATALOG,
  computeDecayedSatiety,
  computePetLevelProgress,
  generateRawBotToken,
  hashBotToken,
  isSafeHttpsUrl,
} from '../src/modules/bot-pet/bot-pet.constants.js';
import { BotPetService } from '../src/modules/bot-pet/bot-pet.service.js';
import { UserBotTokenEntity } from '../src/modules/bot-pet/entities/user-bot-token.entity.js';
import { UserPetProfileEntity } from '../src/modules/bot-pet/entities/user-pet-profile.entity.js';

function createHarness() {
  const tokenRows = new Map<string, UserBotTokenEntity>();
  const profileRows = new Map<string, UserPetProfileEntity>();
  const balances = new Map<string, number>([['u-alice', 20]]);
  const processedKeys = new Map<string, { delta: number; title: string }>();
  const pushedEvents: Array<Record<string, unknown>> = [];

  const findOneByToken = mock(async (where: Record<string, unknown>) => {
    for (const row of tokenRows.values()) {
      if (where.id && row.id !== where.id) continue;
      if (where.userId && row.userId !== where.userId) continue;
      if (where.tokenHash && row.tokenHash !== where.tokenHash) continue;
      if ('revokedAt' in where && row.revokedAt !== null) continue;
      return row;
    }
    return null;
  });

  const tokensRepo = {
    find: async ({ where }: { where: Array<{ userId: string }> }) => {
      const uid = where[0]?.userId;
      return [...tokenRows.values()].filter((r) => r.userId === uid);
    },
    findOneBy: findOneByToken,
    update: async (criteria: string | Record<string, unknown>, patch: Partial<UserBotTokenEntity>) => {
      let affected = 0;
      for (const row of tokenRows.values()) {
        if (typeof criteria === 'string') {
          if (row.id !== criteria) continue;
        } else {
          if (criteria.id && row.id !== criteria.id) continue;
          if (criteria.userId && row.userId !== criteria.userId) continue;
          if ('revokedAt' in criteria && row.revokedAt !== null) continue;
        }
        Object.assign(row, patch);
        affected++;
      }
      return { affected };
    },
    existsBy: async (where: Record<string, unknown>) => {
      for (const row of tokenRows.values()) {
        if (where.id && row.id !== where.id) continue;
        if (where.userId && row.userId !== where.userId) continue;
        return true;
      }
      return false;
    },
  } as unknown as Repository<UserBotTokenEntity>;

  const profilesRepo = {
    findOneBy: async ({ userId }: { userId: string }) => profileRows.get(userId) ?? null,
  } as unknown as Repository<UserPetProfileEntity>;

  const accountsRepo = {
    findOneBy: async ({ userId }: { userId: string }) =>
      balances.has(userId) ? ({ userId, coinBalance: balances.get(userId)! } as EconomyAccountEntity) : null,
  } as unknown as Repository<EconomyAccountEntity>;

  const manager = {
    findOne: async (_entity: unknown, { where }: { where: { idempotencyKey: string } }) =>
      processedKeys.get(where.idempotencyKey) ?? null,
    query: async () => [],
    countBy: async (_entity: unknown, where: { userId: string }) =>
      [...tokenRows.values()].filter((r) => r.userId === where.userId && r.revokedAt === null).length,
    insert: async (_entity: unknown, row: UserBotTokenEntity) => {
      tokenRows.set(row.id, { ...row });
    },
    createQueryBuilder: () => {
      let pendingValues: Partial<UserPetProfileEntity> | null = null;
      return {
        insert() { return this; },
        into() { return this; },
        values(v: Partial<UserPetProfileEntity>) {
          pendingValues = v;
          return this;
        },
        orIgnore() { return this; },
        async execute() {
          if (pendingValues?.userId && !profileRows.has(pendingValues.userId)) {
            profileRows.set(pendingValues.userId, {
              userId: pendingValues.userId,
              level: 1,
              exp: 0,
              affection: 0,
              satiety: 60,
              totalFedCoins: 0,
              feedCount: 0,
              lastFedAt: null,
              updatedAt: pendingValues.updatedAt ?? new Date(),
            });
          }
        },
      };
    },
    findOneOrFail: async (_entity: unknown, { where }: { where: { userId: string } }) => {
      const row = profileRows.get(where.userId);
      if (!row) throw new Error('Profile not found');
      return row;
    },
    save: async (_entity: unknown, row: UserPetProfileEntity) => {
      profileRows.set(row.userId, { ...row });
      return row;
    },
  } as unknown as EntityManager;

  const dataSource = {
    transaction: async <T>(fn: (m: EntityManager) => Promise<T>) => fn(manager),
  } as unknown as DataSource;

  const notificationsService = {
    createAndPush: async (input: Record<string, unknown>) => {
      pushedEvents.push(input);
      return { id: `notif-${pushedEvents.length}`, createdAt: new Date().toISOString(), ...input };
    },
  } as unknown as NotificationsService;

  const economyLedger = {
    spendCoinsTx: async (_m: EntityManager, input: { userId: string; amount: number; title: string; idempotencyKey: string }) => {
      const bal = balances.get(input.userId) ?? 0;
      if (processedKeys.has(input.idempotencyKey)) {
        return { alreadyProcessed: true, coinBalance: bal };
      }
      if (bal < input.amount) {
        throw new BadRequestException(`当前可用乐币不足（需要 ${input.amount}，可用 ${bal}）`);
      }
      const next = bal - input.amount;
      balances.set(input.userId, next);
      processedKeys.set(input.idempotencyKey, { delta: -input.amount, title: input.title });
      return { alreadyProcessed: false, coinBalance: next };
    },
  } as unknown as EconomyLedgerService;

  const service = new BotPetService(
    tokensRepo,
    profilesRepo,
    accountsRepo,
    dataSource,
    notificationsService,
    economyLedger,
  );

  const alice: AuthUser = {
    userId: 'u-alice',
    username: 'alice',
    displayName: 'Alice',
    avatar: '',
    organizations: [],
    roles: [],
    permissions: [],
    isStudio: true,
    isCaptain: false,
    isTestAccount: false,
  };

  return { service, alice, tokenRows, profileRows, balances, pushedEvents, findOneByToken };
}

describe('BotPet pure helpers', () => {
  it('calculates level thresholds and satiety decay accurately', () => {
    expect(computePetLevelProgress(0)).toEqual({ level: 1, currentLevelExp: 0, nextLevelExp: 50, progress: 0 });
    expect(computePetLevelProgress(50).level).toBe(2);
    expect(computePetLevelProgress(140).level).toBe(3);
    expect(computePetLevelProgress(480).level).toBe(5);

    const base = new Date('2026-12-13T00:00:00Z');
    const fourHoursLater = new Date('2026-12-13T04:00:00Z');
    expect(computeDecayedSatiety(80, base, fourHoursLater)).toBe(64);
    expect(computeDecayedSatiety(20, base, new Date('2026-12-14T00:00:00Z'))).toBe(10);
  });

  it('strictly allows only clean HTTPS URLs', () => {
    expect(isSafeHttpsUrl('https://orbit.lecspace.top/docs')).toBe(true);
    expect(isSafeHttpsUrl('http://orbit.lecspace.top')).toBe(false);
    expect(isSafeHttpsUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpsUrl('https://user:pass@example.com')).toBe(false);
  });

  it('generates obot_ tokens and deterministic SHA-256 hashes', () => {
    const generated = generateRawBotToken();
    expect(generated.rawToken.startsWith('obot_')).toBe(true);
    expect(generated.tokenHash).toBe(hashBotToken(generated.rawToken));
    expect(generated.tokenPrefix.endsWith('...')).toBe(true);
  });
});

describe('BotPetService tokens & public push', () => {
  it('accepts either header, requires a secret and ignores caller-supplied targets', async () => {
    const { service, pushedEvents } = createHarness();
    const controller = new BotPushPublicController(service);
    const { rawToken } = await service.createToken('u-alice', 'CI');
    const body = { title: 'hi', targetUserId: 'u-bob' };
    await expect(controller.push(undefined, undefined, body)).rejects.toThrow(UnauthorizedException);
    await expect(controller.push(undefined, rawToken, { ...body, url: 'http://example.org' })).rejects.toThrow();
    await controller.push('Bearer ' + rawToken, undefined, body);
    await controller.push(undefined, rawToken, body);
    expect(pushedEvents.map((event) => event.targetUserId)).toEqual(['u-alice', 'u-alice']);
  });

  it('enforces max active tokens, stores only hashes, and revokes cleanly', async () => {
    const { service, tokenRows } = createHarness();
    const createdIds: string[] = [];
    for (let i = 0; i < MAX_ACTIVE_BOT_TOKENS_PER_USER; i++) {
      const res = await service.createToken('u-alice', `Bot ${i + 1}`);
      createdIds.push(res.item.id);
      const stored = tokenRows.get(res.item.id)!;
      expect(stored.tokenHash).toBe(hashBotToken(res.rawToken));
      expect('tokenHash' in res.item).toBe(false);
    }

    await expect(service.createToken('u-alice', 'Overflow Bot')).rejects.toThrow(BadRequestException);

    await service.revokeToken('u-alice', createdIds[0]!);
    await service.revokeToken('u-alice', createdIds[0]!);
    expect(JSON.stringify(await service.listTokens('u-alice'))).not.toContain('tokenHash');
    const afterRevoke = await service.createToken('u-alice', 'Replacement Bot');
    expect(afterRevoke.item.name).toBe('Replacement Bot');
    await expect(service.revokeToken('u-bob', createdIds[1]!)).rejects.toThrow(NotFoundException);
  });

  it('pushes notifications strictly to token owner and enforces auth, URL safety, and rate limits', async () => {
    const { service, pushedEvents } = createHarness();
    const { item, rawToken } = await service.createToken('u-alice', '小鲸鱼');

    await expect(service.pushWithBotToken('bad-token', { title: 'hi' })).rejects.toThrow(UnauthorizedException);

    const res = await service.pushWithBotToken(rawToken, {
      title: '构建完成',
      body: '525/525 全部通过',
      level: 'success',
      url: 'HTTPS://github.com/lec-org/lec-orbit',
      bubbleText: '全部通过啦~',
    });
    expect(pushedEvents[0]?.payload).toMatchObject({ url: 'https://github.com/lec-org/lec-orbit' });
    expect(res.ok).toBe(true);
    expect(pushedEvents).toHaveLength(1);
    expect(pushedEvents[0]?.targetUserId).toBe('u-alice');
    expect(pushedEvents[0]?.sourceApp).toBe('orbit-bot');
    expect((pushedEvents[0]?.payload as Record<string, unknown>).mood).toBe('happy');

    await expect(
      service.pushWithBotToken(rawToken, { title: 'xss', url: 'javascript:alert(1)' }),
    ).rejects.toThrow();

    // Already sent 2 requests (1 valid + 1 invalid payload counted toward rate limit)
    for (let i = 2; i < BOT_PUSH_RATE_LIMIT_MAX; i++) {
      await service.pushWithBotToken(rawToken, { title: `msg ${i}` });
    }
    await expect(service.pushWithBotToken(rawToken, { title: 'rate-limited' })).rejects.toThrow(HttpException);
    await expect(service.pushWithBotToken(rawToken, { title: 'retry' })).rejects.toMatchObject({ status: 429 });

    await service.revokeToken('u-alice', item.id);
    await expect(service.pushWithBotToken(rawToken, { title: 'after-revoke' })).rejects.toThrow(UnauthorizedException);
  });

  it('在查数据库前按客户端 IP 限流（按可信跳数自右向左取 x-forwarded-for 防止伪造左侧 IP）并限制测试推送频率', async () => {
    const { service, alice, findOneByToken } = createHarness();
    const controller = new BotPushPublicController(service);

    // 默认单跳反代：取最右侧合法 IP，防止攻击者伪造左侧 XFF 绕过限流
    expect(extractBotPushClientIp({ headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.10' }, ip: '127.0.0.1' })).toBe('203.0.113.10');
    expect(extractBotPushClientIp({ headers: { 'x-forwarded-for': ['1.2.3.4', '203.0.113.10, ::ffff:198.51.100.9'] } })).toBe('198.51.100.9');
    expect(extractBotPushClientIp({ headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.10, 10.0.0.1' } }, 2)).toBe('203.0.113.10');
    expect(extractBotPushClientIp({ ip: '::ffff:198.51.100.7' })).toBe('198.51.100.7');
    expect(extractBotPushClientIp(undefined)).toBe('unknown');

    // 攻击者旋转左侧伪造 IP，但代理追加的真实客户端 IP 不变：超过限流上限后直接 429 且不再查库
    const fakeToken = 'obot_' + 'a'.repeat(48);
    for (let i = 0; i < BOT_PUSH_IP_RATE_LIMIT_MAX; i += 1) {
      const spoofedReq = { headers: { 'x-forwarded-for': `203.0.113.${i + 1}, 198.51.100.42` } };
      await expect(controller.push('Bearer ' + fakeToken, undefined, { title: 'probe' }, spoofedReq)).rejects.toThrow(UnauthorizedException);
    }
    const dbCallsAtLimit = findOneByToken.mock.calls.length;
    expect(dbCallsAtLimit).toBe(BOT_PUSH_IP_RATE_LIMIT_MAX);

    const nextSpoofedReq = { headers: { 'x-forwarded-for': '192.0.2.99, 198.51.100.42' } };
    await expect(controller.push('Bearer ' + fakeToken, undefined, { title: 'probe' }, nextSpoofedReq)).rejects.toMatchObject({ status: 429 });
    expect(findOneByToken.mock.calls.length).toBe(dbCallsAtLimit);

    // sendTestPush 同样受用户级限流（10 次/分钟）保护
    const { item } = await service.createToken('u-alice', '测试机器人');
    for (let i = 0; i < BOT_TEST_PUSH_RATE_LIMIT_MAX; i += 1) {
      await expect(service.sendTestPush(alice, item.id)).resolves.toMatchObject({ ok: true });
    }
    await expect(service.sendTestPush(alice, item.id)).rejects.toMatchObject({ status: 429 });
  });

  it('Redis 限流客户端关闭 offlineQueue，避免断连时阻塞请求', () => {
    const cfg = loadAppConfig({ REDIS_URL: 'redis://127.0.0.1:6399' });
    const service = new BotPetService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      cfg,
    );
    try {
      const redis = (service as unknown as { redis?: { options?: { enableOfflineQueue?: boolean } } }).redis;
      expect(redis?.options?.enableOfflineQueue).toBe(false);
    } finally {
      service.onModuleDestroy();
    }
  });
});

describe('BotPetService coin feeding', () => {
  it('rejects a stale confirmation price before charging or feeding, then accepts a fresh confirmation with the same key', async () => {
    const { service, alice, balances } = createHarness();
    const input = { foodId: 'snack', requestKey: 'quote' } as const;
    await expect(service.feedConfirmedPet(alice, { ...input, expectedCostCoins: 1 }))
      .rejects.toThrow(PreconditionFailedException);
    expect(balances.get(alice.userId)).toBe(20);
    expect((await service.getPetProfile(alice.userId)).profile.feedCount).toBe(0);
    expect(await service.feedConfirmedPet(alice, { ...input, expectedCostCoins: 2 })).toMatchObject({
      coinBalance: 18, alreadyProcessed: false, profile: { feedCount: 1 },
    });
  });

  it('uses the original settled price on replay after the catalog changes', async () => {
    const { service, alice } = createHarness();
    const input = { foodId: 'snack', requestKey: 'settled', expectedCostCoins: 2 } as const;
    await service.feedConfirmedPet(alice, input);
    const food = PET_FOOD_CATALOG[0] as { costCoins: number };
    const originalCost = food.costCoins;
    try {
      food.costCoins = 3;
      expect(await service.feedConfirmedPet(alice, input)).toMatchObject({
        coinBalance: 18, alreadyProcessed: true, profile: { feedCount: 1 }, reaction: { costCoins: 2 },
      });
    } finally {
      food.costCoins = originalCost;
    }
  });

  it('replays only the original food for a given request key', async () => {
    const { service, alice } = createHarness();
    const input = { foodId: 'snack', requestKey: 'same-key' } as const;
    await service.feedPet(alice, input);
    await expect(service.feedPet(alice, { ...input, foodId: 'feast' })).rejects.toThrow(ConflictException);
    expect(await service.feedPet(alice, input)).toMatchObject({ alreadyProcessed: true, coinBalance: 18 });
  });

  it('feeds a test account once and preserves unsaturated satiety on replay', async () => {
    const { service, alice, balances } = createHarness();
    const user = { ...alice, isTestAccount: true };
    expect((await service.getPetProfile(user.userId)).profile.satiety).toBe(60);
    balances.set(user.userId, 10);
    const input = { foodId: 'snack', requestKey: 'one' } as const;
    const first = await service.feedPet(user, input);
    expect(first.profile).toMatchObject({ satiety: 75, exp: 10, affection: 10 });
    expect(first.reaction.action).toBe('nibble');
    const replay = await service.feedPet(user, input);
    expect(replay.profile).toEqual(first.profile);
    expect(replay.coinBalance).toBe(8);
  });

  it('atomically spends coins, updates pet stats, levels up, and replays idempotently', async () => {
    const { service, alice, balances } = createHarness();
    balances.set('u-alice', 20);

    const first = await service.feedPet(alice, { foodId: 'feast', requestKey: 'req-feast-1' });
    expect(first.alreadyProcessed).toBe(false);
    expect(first.coinBalance).toBe(5);
    expect(first.profile.exp).toBe(100);
    expect(first.profile.affection).toBe(100);
    expect(first.profile.level).toBe(2);
    expect(first.profile.totalFedCoins).toBe(15);
    expect(first.reaction.leveledUp).toBe(true);
    expect(first.reaction.mood).toBe('celebrate');

    // Replaying the same requestKey must not double-deduct or double-award exp
    const replay = await service.feedPet(alice, { foodId: 'feast', requestKey: 'req-feast-1' });
    expect(replay.alreadyProcessed).toBe(true);
    expect(replay.coinBalance).toBe(5);
    expect(replay.profile.exp).toBe(100);
    expect(replay.profile.feedCount).toBe(1);

    // Insufficient coins must reject cleanly without modifying profile
    await expect(service.feedPet(alice, { foodId: 'feast', requestKey: 'req-feast-2' })).rejects.toThrow(
      BadRequestException,
    );
    const snapshot = await service.getPetProfile('u-alice');
    expect(snapshot.coinBalance).toBe(5);
    expect(snapshot.profile.feedCount).toBe(1);
  });
});
