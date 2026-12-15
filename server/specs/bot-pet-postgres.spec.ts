import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { expect, test } from 'bun:test';
import { DataSource } from 'typeorm';
import { loadAppConfig } from '../src/config/env.config.js';
import { ALL_ENTITIES, ALL_MIGRATIONS } from '../src/database/data-source.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { BotPetService } from '../src/modules/bot-pet/bot-pet.service.js';
import { UserBotTokenEntity } from '../src/modules/bot-pet/entities/user-bot-token.entity.js';
import { UserPetProfileEntity } from '../src/modules/bot-pet/entities/user-pet-profile.entity.js';
import { EconomyLedgerService } from '../src/modules/economy/economy-ledger.service.js';
import { EconomyAccountEntity } from '../src/modules/economy/entities/economy-account.entity.js';
import { EconomyLedgerEntryEntity } from '../src/modules/economy/entities/economy-ledger-entry.entity.js';
import type { NotificationsService } from '../src/modules/notifications/notifications.service.js';

const dsn = process.env.ORBIT_TEST_POSTGRES_DSN?.trim();
const user: AuthUser = {
  userId: 'alice', username: 'alice', displayName: 'Alice', avatar: '',
  organizations: [], roles: [], permissions: [], isStudio: true, isCaptain: false,
};
const { userId } = user;

async function withPet(run: (db: DataSource, pet: BotPetService) => Promise<void>) {
  const schema = 'bot_pet_' + randomUUID().replaceAll('-', '');
  const cfg = loadAppConfig({ NODE_ENV: 'test' });
  const db = await new DataSource({
    type: 'postgres', url: dsn, schema, entities: ALL_ENTITIES, migrations: ALL_MIGRATIONS,
    extra: { options: '-c search_path=' + schema },
  }).initialize();
  try {
    await db.query('CREATE SCHEMA "' + schema + '"');
    await db.runMigrations();
    const accounts = db.getRepository(EconomyAccountEntity);
    await accounts.insert({ userId, coinBalance: 5, updatedAt: new Date() });
    const pet = new BotPetService(
      db.getRepository(UserBotTokenEntity), db.getRepository(UserPetProfileEntity), accounts,
      db, {} as NotificationsService, new EconomyLedgerService(db, cfg), cfg,
    );
    await run(db, pet);
  } finally {
    try {
      await db.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE');
    } finally {
      await db.destroy();
    }
  }
}

async function assertSingleFeed(db: DataSource) {
  expect((await db.getRepository(EconomyAccountEntity).findOneByOrFail({ userId })).coinBalance).toBe(0);
  expect(await db.getRepository(EconomyLedgerEntryEntity).countBy({ userId })).toBe(1);
  const profile = await db.getRepository(UserPetProfileEntity).findOneByOrFail({ userId });
  expect(profile).toMatchObject({ feedCount: 1, totalFedCoins: 5, exp: 30, affection: 30 });
  return profile;
}

test.skipIf(!dsn)('相同请求并发投喂只结算一次，换食物重放返回冲突', () => withPet(async (db, pet) => {
  const requestKey = randomUUID();
  const feed = () => pet.feedPet(user, { foodId: 'bento', requestKey });
  const results = await Promise.all([feed(), feed()]);
  expect(results.map(r => r.alreadyProcessed).sort()).toEqual([false, true]);
  const profile = await assertSingleFeed(db);
  await expect(pet.feedPet(user, { foodId: 'snack', requestKey })).rejects.toBeInstanceOf(ConflictException);
  expect(await assertSingleFeed(db)).toEqual(profile);
}), 60_000);

test.skipIf(!dsn)('不同请求并发争用最后五枚乐币时仅一次投喂成功', () => withPet(async (db, pet) => {
  const feed = () => pet.feedPet(user, { foodId: 'bento', requestKey: randomUUID() });
  const results = await Promise.allSettled([feed(), feed()]);
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(results.find(r => r.status === 'rejected')?.reason).toBeInstanceOf(BadRequestException);
  await assertSingleFeed(db);
}), 60_000);

test.skipIf(!dsn)('档案更新失败回滚扣款、流水及新档案，原请求可重试', () => withPet(async (db, pet) => {
  const requestKey = randomUUID();
  const idempotencyKey = `pet:feed:${userId}:${requestKey}`;
  const feed = () => pet.feedPet(user, { foodId: 'bento', requestKey });
  await db.query(`
    CREATE FUNCTION reject_feed() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'forced profile update failure';
    END;
    $$;
    CREATE TRIGGER reject_feed BEFORE UPDATE ON user_pet_profiles
      FOR EACH ROW EXECUTE FUNCTION reject_feed();
  `);
  await expect(feed()).rejects.toThrow('forced profile update failure');
  expect((await db.getRepository(EconomyAccountEntity).findOneByOrFail({ userId })).coinBalance).toBe(5);
  expect(await db.getRepository(EconomyLedgerEntryEntity).countBy({ idempotencyKey })).toBe(0);
  expect(await db.getRepository(UserPetProfileEntity).countBy({ userId })).toBe(0);

  await db.query('DROP TRIGGER reject_feed ON user_pet_profiles');
  expect((await feed()).alreadyProcessed).toBe(false);
  await assertSingleFeed(db);
}), 60_000);
