import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { expect, spyOn, test } from 'bun:test';
import { DataSource } from 'typeorm';
import { ZodError } from 'zod';
import { getShanghaiWeekKey } from '../src/common/utils/week-key.js';
import { loadAppConfig } from '../src/config/env.config.js';
import { ALL_ENTITIES, ALL_MIGRATIONS } from '../src/database/data-source.js';
import { EconomyLedgerEntryEntity } from '../src/modules/economy/entities/economy-ledger-entry.entity.js';
import { EconomyLedgerService } from '../src/modules/economy/economy-ledger.service.js';
import { PunchAssessmentWeekEntity } from '../src/modules/punch/entities/punch-assessment.entities.js';
import { PunchAttendanceSessionEntity, PunchDurationAdjustmentEntity } from '../src/modules/punch/entities/punch-attendance.entities.js';
import { PunchCardActionArchiveEntity, PunchCardGameEntity, PunchCardWeekArchiveEntity } from '../src/modules/punch/entities/punch-cards.entities.js';
import { PunchTeamEntity, PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import type { PunchAuthUser } from '../src/modules/punch/punch-auth.guard.js';
import { CARD_CATALOG, createGameState, getPlayerWeek, toPublicCardId } from '../src/modules/punch/punch-card-engine.js';
import { PunchCardsController, PunchCardsService } from '../src/modules/punch/punch-cards.service.js';
import type { PunchTitlesService } from '../src/modules/punch/punch-titles.service.js';
import { PunchUsersService } from '../src/modules/punch/punch-users.service.js';
import type { S3StorageService } from '../src/modules/storage/s3-storage.service.js';

const dsn = process.env.ORBIT_TEST_POSTGRES_DSN?.trim();

test('批量融卡的请求字段与其他卡牌操作隔离', () => {
  const controller = new PunchCardsController({} as PunchCardsService, {} as PunchUsersService);
  const pair = { cardId: 'n-shield', secondCardId: 'n-shield' };
  const batch = { action: 'fuse-batch', rarity: 'N', pairs: [pair], conversionScope: 'a'.repeat(64), requestKey: 'batch' };
  for (const extra of [
    { targetId: 'player' }, { count: 1 }, { copyCardId: 'r-add' }, { boost: true }, { cardId: 'n-shield' },
    { rarity: 'SSR' }, { pairs: [] }, { pairs: Array(11).fill(pair) }, { requestKey: undefined },
    { conversionScope: undefined },
  ]) {
    expect(() => controller.performAction({} as PunchAuthUser, { ...batch, ...extra })).toThrow(ZodError);
  }
  const singleConversion = { requestKey: batch.requestKey, conversionScope: batch.conversionScope, cardId: pair.cardId };
  for (const input of [
    { action: 'draw', count: 1 }, { action: 'use', cardId: 'r-add' }, { action: 'gift', cardId: 'r-add', targetId: 'player' },
    { ...singleConversion, action: 'fuse', secondCardId: pair.secondCardId }, { ...singleConversion, action: 'split' },
  ]) {
    expect(() => controller.performAction({} as PunchAuthUser, { ...input, pairs: batch.pairs })).toThrow(ZodError);
    expect(() => controller.performAction({} as PunchAuthUser, { ...input, rarity: batch.rarity })).toThrow(ZodError);
  }
});

test.skipIf(!dsn)('单次和批量融卡隔离回执，并在同一事务内结算乐币、库存与幂等重放', async () => {
  const schema = 'conversion_' + randomUUID().replaceAll('-', '');
  const cfg = loadAppConfig({ NODE_ENV: 'test' });
  const db = await new DataSource({
    type: 'postgres', url: dsn, schema, entities: ALL_ENTITIES, migrations: ALL_MIGRATIONS,
    extra: { options: '-c search_path=' + schema },
  }).initialize();
  try {
    await db.query('CREATE SCHEMA "' + schema + '"');
    await db.runMigrations();
    const now = new Date();
    const actor: PunchAuthUser = {
      userId: 'player', ssoSub: 'orbit-player', teamId: 'team',
      permissions: [],
      username: 'player', displayName: 'Player', role: 'member', enrollYear: now.getFullYear() - 1,
    };
    await db.getRepository(PunchTeamEntity).insert({ id: actor.teamId, name: 'Team', createdAt: now, updatedAt: now });
    const users = db.getRepository(PunchUserEntity);
    await users.insert({
      id: actor.userId, logtoUserId: actor.ssoSub, teamId: actor.teamId, username: actor.username,
      displayName: actor.displayName, enrollYear: actor.enrollYear, createdAt: now, updatedAt: now,
    });
    const state = createGameState();
    const week = getShanghaiWeekKey(now);
    getPlayerWeek(state, actor.userId, week);
    state.members[actor.userId].inventory = { 'n-shield': 4, 'r-add': 8 };
    state.members[actor.userId].discovered = ['n-shield', 'r-add'];
    const games = db.getRepository(PunchCardGameEntity);
    const receipts = db.getRepository(PunchCardActionArchiveEntity);
    const game = games.create({
      id: 'game', teamId: actor.teamId, revision: 0, startWeek: week, receipts: {}, pendingWrite: null,
      createdAt: now, updatedAt: now,
    });
    game.state = state as unknown as Record<string, unknown>;
    await games.save(game);
    const ledger = new EconomyLedgerService(db, cfg);
    const usersService = new PunchUsersService(users, cfg);
    const titles = { invalidateTeamCache() {} } satisfies Pick<PunchTitlesService, 'invalidateTeamCache'>;
    const cards = new PunchCardsService(
      db, games, receipts, db.getRepository(PunchCardWeekArchiveEntity),
      db.getRepository(PunchAttendanceSessionEntity), db.getRepository(PunchDurationAdjustmentEntity),
      db.getRepository(PunchAssessmentWeekEntity), users, usersService,
      ledger, titles as unknown as PunchTitlesService, {} as S3StorageService, cfg,
    );
    const controller = new PunchCardsController(cards, usersService);
    const { conversionViewer, viewerPlayerId, players } = await cards.getMe(actor);
    expect(viewerPlayerId).toBe(actor.userId);
    expect(players.find((player) => player.id === viewerPlayerId)?.username).toBe(actor.username);
    const cardId = toPublicCardId('n-shield');
    const input = {
      action: 'fuse', cardId, secondCardId: cardId, boost: true, conversionScope: conversionViewer.scope,
    };
    const requestKey = 'first';
    await expect(controller.actionStatus(actor, requestKey, input.conversionScope))
      .rejects.toMatchObject({ status: 404 });
    for (const changed of [{ ...actor, ssoSub: 'another-account' }, { ...actor, teamId: 'another-team' }]) {
      await expect(controller.performAction(changed, { ...input, requestKey })).rejects.toMatchObject({ status: 409 });
      await expect(controller.actionStatus(changed, requestKey, input.conversionScope)).rejects.toMatchObject({ status: 409 });
    }

    // 模拟外部钱包快照仍为旧余额，数据库中实际已经到账。
    const staleWallet = await ledger.getWalletSummary(actor.ssoSub);
    await ledger.mintCoins({
      userId: actor.ssoSub, amount: 6, reason: 'attendance', title: '测试到账',
      idempotencyKey: 'conversion-test-mint', appId: 'lec-punch-cards',
    });
    const wallet = spyOn(ledger, 'getWalletSummary').mockResolvedValue(staleWallet);
    const outcomes = await Promise.allSettled(['first', 'second'].map((key) =>
      controller.performAction(actor, { ...input, requestKey: key }),
    ));
    wallet.mockRestore();
    const winner = outcomes.find((outcome) => outcome.status === 'fulfilled');
    const loser = outcomes.find((outcome) => outcome.status === 'rejected');
    if (!winner || !loser) throw new Error('预期仅一笔融卡使用最后 6 乐币');
    expect(loser.reason).toMatchObject({ status: 400 });
    const receipt = await receipts.findOneByOrFail({ actorId: actor.userId });
    expect(await receipts.countBy({ actorId: actor.userId })).toBe(1);
    expect(await controller.actionStatus(actor, receipt.requestKey, input.conversionScope))
      .toMatchObject({ result: winner.value.result });
    const replay = await controller.performAction(actor, {
      ...input, cardId: 'n-shield', requestKey: receipt.requestKey,
    });
    expect(replay.result).toEqual(winner.value.result);
    await expect(controller.performAction(actor, {
      ...input, secondCardId: 'n-shield', requestKey: receipt.requestKey,
    })).resolves.toMatchObject({ result: winner.value.result });
    await expect(controller.performAction(actor, {
      ...input, secondCardId: 'n-acceleration', requestKey: receipt.requestKey,
    })).rejects.toMatchObject({ status: 409 });
    const legacyHash = createHash('sha256').update(JSON.stringify({
      action: 'fuse', cardId: 'n-shield', targetId: null, secondTargetId: null,
      secondCardId: cardId, boost: true,
    })).digest('hex');
    await receipts.update(receipt.id, { hash: legacyHash });
    await expect(controller.performAction(actor, {
      ...input, cardId: 'n-shield', requestKey: receipt.requestKey,
    })).resolves.toMatchObject({ result: winner.value.result });
    expect(replay.state.collection.find((card) => card.id === cardId)?.quantity)
      .toBe(winner.value.state.collection.find((card) => card.id === cardId)?.quantity);
    expect(await db.getRepository(EconomyLedgerEntryEntity).countBy({
      userId: actor.ssoSub, reason: 'card_conversion', delta: -6,
    })).toBe(1);

    const pair = { cardId: toPublicCardId('r-add'), secondCardId: toPublicCardId('r-add') };
    const batch = {
      action: 'fuse-batch', rarity: 'R', pairs: [pair, pair], boostTier: 1,
      conversionScope: conversionViewer.scope, requestKey: 'batch',
    };
    expect((await cards.getMe(actor)).batchFuseMaxGroups).toBe(10);
    await ledger.mintCoins({
      userId: actor.ssoSub, amount: 36, reason: 'attendance', title: '批量融卡测试到账',
      idempotencyKey: 'batch-conversion-test-mint', appId: 'lec-punch-cards',
    });
    const beforeBatch = await games.findOneByOrFail({ teamId: actor.teamId });
    const beforeQuantity = (await cards.getMe(actor)).collection.find((card) => card.id === pair.cardId)!.quantity;
    const [batchFirst, batchReplay] = await Promise.all([
      controller.performAction(actor, batch),
      controller.performAction(actor, { ...batch, pairs: [pair, { ...pair, cardId: 'r-add' }] }),
    ]);
    expect(batchFirst.result).toEqual(batchReplay.result);
    const { batchConversion, gainedCardIds, spentCoins } = batchFirst.result as {
      batchConversion: {
        rarity: string;
        outputRarity: string;
        successCount: number;
        failCount: number;
        groups: { success: boolean; successRate: number; gainedCard?: { id: string }; consumedCards: { id: string }[]; retainedCard?: { id: string } }[];
      };
      gainedCardIds: string[];
      spentCoins: number;
    };
    expect(batchConversion).toMatchObject({ rarity: 'R', outputRarity: 'SR' });
    expect(batchConversion.groups).toHaveLength(2);
    expect(batchConversion.successCount + batchConversion.failCount).toBe(2);
    expect(spentCoins).toBe(24);
    expect(gainedCardIds).toEqual(batchConversion.groups.flatMap((group) => group.gainedCard ? [group.gainedCard.id] : []));
    for (const group of batchConversion.groups) {
      expect(group.successRate).toBe(45);
      expect(group.consumedCards.map((card) => card.id)).toEqual(group.success ? [pair.cardId, pair.cardId] : [pair.cardId]);
      expect(group.retainedCard?.id).toBe(group.success ? undefined : pair.cardId);
    }
    expect(batchFirst.state.collection.find((card) => card.id === pair.cardId)?.quantity)
      .toBe(beforeQuantity - 2 * batchConversion.successCount - batchConversion.failCount);
    await expect(controller.actionStatus(actor, batch.requestKey, batch.conversionScope))
      .resolves.toMatchObject({ result: batchFirst.result });
    for (const change of [
      { boostTier: 2 }, { rarity: 'N' }, { pairs: [pair] },
      { pairs: [pair, { ...pair, secondCardId: toPublicCardId('r-blade') }] },
    ]) {
      await expect(controller.performAction(actor, { ...batch, ...change })).rejects.toMatchObject({ status: 409 });
    }
    const batchEntries = await db.getRepository(EconomyLedgerEntryEntity).findBy({
      userId: actor.ssoSub, reason: 'card_conversion', delta: -24,
    });
    expect(batchEntries).toHaveLength(1);
    expect(batchEntries[0].idempotencyKey).toContain('punch:card-fuse-batch:');
    const afterBatch = await games.findOneByOrFail({ teamId: actor.teamId });
    expect(afterBatch.revision).toBe(beforeBatch.revision + 1);
    expect(await receipts.countBy({ actorId: actor.userId })).toBe(2);
    const unaffordable = { ...batch, requestKey: 'batch-insufficient' };
    await expect(controller.performAction(actor, unaffordable)).rejects.toMatchObject({ status: 400, message: expect.stringContaining('乐币不足') });
    await expect(controller.actionStatus(actor, unaffordable.requestKey, unaffordable.conversionScope))
      .rejects.toMatchObject({ status: 404 });
    expect(await games.findOneByOrFail({ teamId: actor.teamId })).toMatchObject({ revision: afterBatch.revision, state: afterBatch.state });
    expect(await receipts.countBy({ actorId: actor.userId })).toBe(2);
    expect((await ledger.getWalletSummary(actor.ssoSub)).coinBalance).toBe(12);

    // 融卡也有 gainedCardIds，不能当作抽卡。单抽从真实回执还原，旧快照同时覆盖十连、未知卡和纯文本。
    const draw = await controller.performAction(actor, { action: 'draw', requestKey: 'single-draw' });
    const gained = CARD_CATALOG.find((card) => toPublicCardId(card.id) === draw.result.gainedCardId)!;
    const entry = draw.state.events.find((event) => event.kind === 'draw')!;
    expect(entry.draw).toMatchObject({ count: 1, cards: [{ id: draw.result.gainedCardId, name: gained.name, rarity: gained.rarity }] });
    expect(entry.message).toContain(gained.name);
    expect(entry.message).toContain(gained.rarity);
    expect(entry.draw?.fromCatalog).toBe(false);
    expect(draw.result.drawCards).toEqual(entry.draw?.cards);
    expect(draw.state.events.filter((event) => event.draw)).toHaveLength(1);
    expect(draw.state.events.map((event) => event.kind)).toContain('fuse-batch');

    const legacy = { at: now.toISOString(), actorId: actor.userId };
    const tenIds = [...Array(8).fill('n-shield'), ...Array(2).fill(toPublicCardId('ssr-arrows'))];
    await games.update(game.id, { receipts: {
      ten: { ...legacy, result: { action: 'draw', gainedCardIds: tenIds, drawCount: 10, ssrPity: true, radianceCount: 1 } },
      old: { ...legacy, result: { action: 'draw', gainedCardId: 'r-add' } },
      changed: { ...legacy, result: { action: 'draw', gainedCardId: 'card-03' } },
      changedAgain: { ...legacy, result: { action: 'draw', gainedCardId: 'card-10' } },
      snapshot: { ...legacy, result: { action: 'draw', gainedCardId: 'card-10',
        drawCards: [{ id: 'card-10', name: '乐不思蜀', rarity: 'R' }] } },
      unknown: { ...legacy, result: { action: 'draw', gainedCardId: 'removed', message: '旧卡已下架' } },
      text: { ...legacy, result: { message: '历史结算' } },
      other: { ...legacy, actorId: 'another', result: { action: 'draw', gainedCardId: 'n-shield' } },
    } });
    const events = (await cards.getMe(actor)).events;
    const ten = events.find((event) => event.id === 'ten')!;
    expect(ten.draw).toMatchObject({ count: 10, ssrPity: true, radianceCount: 1 });
    expect(ten.draw?.cards).toHaveLength(10);
    expect(ten.draw?.cards[0]).toEqual({ id: cardId, name: '仁王盾', rarity: 'N' });
    expect(ten.message).toContain('万箭穿心');
    for (const id of ['changed', 'changedAgain']) {
      const historical = events.find((event) => event.id === id)!;
      expect(historical.draw?.fromCatalog).toBe(true);
      expect(historical.message).toContain('稀有度按当前图鉴显示');
    }
    const saved = events.find((event) => event.id === 'snapshot')!;
    expect(saved.draw?.fromCatalog).toBe(false);
    expect(saved.draw?.cards[0].rarity).toBe('R');
    expect(saved.message).toBe('抽卡获得 R「乐不思蜀」');
    expect(events.find((event) => event.id === 'old')?.draw?.cards[0].name).toBe('加时卡');
    expect(events.find((event) => event.id === 'unknown')?.message).toBe('旧卡已下架');
    expect(events.find((event) => event.id === 'text')?.message).toBe('历史结算');
    expect(events.some((event) => event.id === 'other')).toBe(false);

    const sender = { id: 'sender', displayName: '队友（甲）', username: 'friend.a' };
    const target = { id: actor.userId, displayName: '同学', username: 'student.1' };
    const actionCard = { id: toPublicCardId('r-add'), name: '加时卡', rarity: 'R' } as const;
    const defenseCard = { id: cardId, name: '仁王盾', rarity: 'N' } as const;
    const incoming = { ...legacy, actorId: sender.id, result: { message: '他人私有回执' } };
    const effect = { target, kind: 'time', outcome: 'applied', deltaSeconds: 1800 };
    const notice = { at: legacy.at, sender, card: actionCard };
    await games.update(game.id, { receipts: {
      sent: { ...legacy, result: { action: 'gift', actionCard, effects: [{ target: sender, detail: '收到一张卡片' }] } },
      received: { ...incoming, gift: { recipientId: actor.userId, notice } },
      usage: { ...legacy, result: { action: 'use', actionCard, effects: [
        { ...effect, outcome: 'reflected', actualTarget: sender, deltaSeconds: -900 },
        { ...effect, outcome: 'blocked' },
      ] } },
      incoming: { ...incoming, interactions: [
        { recipientId: 'someone-else', notice: { ...notice, effects: [{ ...effect, target: { ...target, username: 'not-for-me' } }] } },
        { recipientId: actor.userId, notice: { ...notice, effects: [effect] } },
      ] },
      defense: { ...incoming, defenses: [{ recipientId: actor.userId, notice: { events: [
        { attacker: sender, attackCard: actionCard, defenseCard, outcome: 'blocked' },
      ] } }] },
      legacy: { ...legacy, result: { action: 'use', message: '旧记录', effects: [{ targetId: 'old' }] } },
    } });
    const feed = (await cards.getMe(actor)).events;
    const byId = (id: string) => feed.find((event) => event.id === id)!;
    const friend = { member: { username: sender.username, displayName: sender.displayName } };
    expect(byId('sent').parts).toContainEqual(friend);
    expect(byId('received').parts).toEqual(['收到 ', friend, ' 赠送的', { card: actionCard }]);
    expect(byId('usage').parts).toContainEqual({ deltaSeconds: -900 });
    expect(byId('usage').parts).not.toContainEqual({ deltaSeconds: 1800 });
    expect(byId('usage').message).toContain('反弹至 队友（甲）（friend.a），扣除 15 分钟');
    expect(byId('incoming').parts).toContainEqual({ deltaSeconds: 1800 });
    expect(byId('defense').parts).toContainEqual({ card: defenseCard });
    expect(byId('legacy').message).toBe('旧记录');
    expect(JSON.stringify(feed)).not.toMatch(/他人私有回执|not-for-me/);

    // 走真实结算和归档路径，双向验证同一条回执的发起人与收件人视角。
    const teammate = { ...actor, userId: 'teammate', ssoSub: 'orbit-teammate', username: 'mate.a', displayName: '同学甲' };
    await users.insert({ id: teammate.userId, logtoUserId: teammate.ssoSub, teamId: teammate.teamId,
      username: teammate.username, displayName: teammate.displayName, enrollYear: teammate.enrollYear, createdAt: now, updatedAt: now });
    for (const action of ['gift', 'use'] as const) {
      const requestKey = `real-${action}`;
      const { state } = await controller.performAction(actor, { action, requestKey, cardId: actionCard.id, targetId: teammate.userId });
      const { receiptKey } = await receipts.findOneByOrFail({ actorId: actor.userId, requestKey });
      const outgoing = state.events.find((event) => event.id === receiptKey)!;
      const received = (await cards.getMe(teammate)).events.find((event) => event.id === receiptKey)!;
      expect(outgoing.parts).toContainEqual({ member: { username: teammate.username, displayName: teammate.displayName } });
      expect(received.parts).toContainEqual({ member: { username: actor.username, displayName: actor.displayName } });
      expect(received.parts).toContainEqual({ card: actionCard });
      expect(received.kind).toBe(action === 'gift' ? 'gift' : 'interaction');
    }
  } finally {
    try {
      await db.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE');
    } finally {
      await db.destroy();
    }
  }
}, 60_000);
