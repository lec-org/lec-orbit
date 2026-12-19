import { randomUUID } from 'node:crypto';
import {
  BadRequestException, ConflictException, Inject, Logger, type OnModuleDestroy, HttpException, HttpStatus, Injectable, NotFoundException, PreconditionFailedException, UnauthorizedException,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { EconomyLedgerEntryEntity } from '../economy/entities/economy-ledger-entry.entity.js';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, MoreThan, Repository } from 'typeorm';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types.js';
import { EconomyLedgerService } from '../economy/economy-ledger.service.js';
import { EconomyAccountEntity } from '../economy/entities/economy-account.entity.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { UserBotTokenEntity } from './entities/user-bot-token.entity.js';
import { UserPetProfileEntity } from './entities/user-pet-profile.entity.js';
import {
  BOT_PUSH_IP_RATE_LIMIT_MAX, BOT_PUSH_RATE_LIMIT_MAX, BOT_PUSH_RATE_LIMIT_WINDOW_MS,
  BOT_TEST_PUSH_RATE_LIMIT_MAX, MAX_ACTIVE_BOT_TOKENS_PER_USER,
  PET_FOOD_CATALOG, computeDecayedSatiety, computePetLevelProgress, generateRawBotToken,
  hashBotToken, isSafeHttpsUrl,
} from './bot-pet.constants.js';

const PushSchema = z.object({
  title: z.string().trim().min(1).max(100),
  body: z.string().max(2000).default(''),
  level: z.enum(['info', 'success', 'warning', 'error']).default('info'),
  mood: z.enum(['idle', 'talking', 'happy', 'excited', 'alert', 'sleep', 'celebrate']).optional(),
  bubbleText: z.string().max(120).optional(),
  url: z.string().refine(isSafeHttpsUrl, '请提供有效的 HTTPS 链接').optional(),
  silent: z.boolean().default(false),
});

const FeedSchema = z.object({
  foodId: z.enum(['snack', 'bento', 'feast']),
  requestKey: z.string().trim().min(1).max(64),
});

const ConfirmedFeedSchema = FeedSchema.extend({
  expectedCostCoins: z.number().int().positive(),
});

function tokenView({ id, name, tokenPrefix, createdAt, lastUsedAt, revokedAt }: UserBotTokenEntity) {
  return { id, name, tokenPrefix, createdAt, lastUsedAt, revokedAt };
}

function profileView(row: UserPetProfileEntity, now: Date) {
  return {
    ...row,
    ...computePetLevelProgress(row.exp),
    satiety: computeDecayedSatiety(row.satiety, row.lastFedAt, now),
  };
}

@Injectable()
export class BotPetService implements OnModuleDestroy {
  private readonly redis?: Redis;
  private readonly logger = new Logger(BotPetService.name);
  private readonly pushes = new Map<string, number[]>();
  private nextCleanup = 0;

  constructor(
    @InjectRepository(UserBotTokenEntity) private readonly tokens: Repository<UserBotTokenEntity>,
    @InjectRepository(UserPetProfileEntity) private readonly profiles: Repository<UserPetProfileEntity>,
    @InjectRepository(EconomyAccountEntity) private readonly accounts: Repository<EconomyAccountEntity>,
    private readonly dataSource: DataSource,
    private readonly notificationsService: NotificationsService,
    private readonly economyLedger: EconomyLedgerService,
    @Inject(APP_CONFIG) config?: AppConfig,
  ) {
    if (config?.redisUrl) {
      this.redis = new Redis(config.redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 1500,
        commandTimeout: 2000,
        enableOfflineQueue: false,
      });
      this.redis.on('error', error => this.logger.warn(error.message));
    }
  }

  onModuleDestroy() {
    this.redis?.disconnect();
  }

  async listTokens(userId: string) {
    const cutoff = new Date(Date.now() - 30 * 86_400_000);
    const rows = await this.tokens.find({
      where: [{ userId, revokedAt: IsNull() }, { userId, revokedAt: MoreThan(cutoff) }],
      order: { createdAt: 'DESC' },
    });
    return { items: rows.map(tokenView) };
  }

  async createToken(userId: string, name: string) {
    const trimmed = z.string().trim().min(1).max(32).parse(name);
    return this.dataSource.transaction(async (manager) => {
      // Serialize the count and insert even when the user has no tokens yet.
      await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`bot:tokens:${userId}`]);
      const count = await manager.countBy(UserBotTokenEntity, { userId, revokedAt: IsNull() });
      if (count >= MAX_ACTIVE_BOT_TOKENS_PER_USER) {
        throw new BadRequestException('活跃令牌已达上限，请先撤销一个令牌');
      }
      const { rawToken, tokenHash, tokenPrefix } = generateRawBotToken();
      const row = {
        id: randomUUID(), userId, name: trimmed, tokenHash, tokenPrefix,
        createdAt: new Date(), lastUsedAt: null, revokedAt: null,
      };
      await manager.insert(UserBotTokenEntity, row);
      return { item: tokenView(row), rawToken };
    });
  }

  async revokeToken(userId: string, tokenId: string) {
    const where = { userId, id: z.string().uuid().parse(tokenId) };
    const result = await this.tokens.update({ ...where, revokedAt: IsNull() }, { revokedAt: new Date() });
    if (!result.affected && !(await this.tokens.existsBy(where))) {
      throw new NotFoundException('令牌不存在');
    }
    return { ok: true };
  }

  async sendTestPush(user: AuthUser, tokenId: string) {
    await this.checkRateLimit(
      `test:${user.userId}`,
      BOT_TEST_PUSH_RATE_LIMIT_MAX,
      Date.now(),
      '测试推送过于频繁，请稍后重试',
    );
    const token = await this.tokens.findOneBy({
      id: z.string().uuid().parse(tokenId), userId: user.userId, revokedAt: IsNull(),
    });
    if (!token) throw new NotFoundException('令牌不存在或已撤销');
    const bubbleText = '滴滴！推送通道测试成功，桌宠已就位~';
    const dto = await this.notificationsService.createAndPush({
      sourceApp: 'orbit-bot', eventType: 'bot.message', targetUserId: user.userId,
      title: `${token.name} 推送测试`, body: bubbleText,
      payload: {
        botId: token.id, botName: token.name, level: 'success', mood: 'happy',
        bubbleText, silent: false, isTest: true,
      },
    });
    return { ok: true, id: dto.id, createdAt: dto.createdAt };
  }

  private async checkRateLimit(
    bucketKey: string,
    maxRequests: number,
    now: number,
    message = '推送过于频繁，请稍后重试',
  ) {
    if (this.redis) {
      const count = await this.redis.eval(`
        local n = redis.call('INCR', KEYS[1])
        if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
        return n
      `, 1, 'orbit:bot:push:' + bucketKey, BOT_PUSH_RATE_LIMIT_WINDOW_MS).catch(() => {
        this.logger.warn('Redis 限流不可用，回退到本机限流');
        return null;
      });
      if (typeof count === 'number') {
        if (count > maxRequests) {
          throw new HttpException(message, HttpStatus.TOO_MANY_REQUESTS);
        }
        return;
      }
    }

    const cutoff = now - BOT_PUSH_RATE_LIMIT_WINDOW_MS;
    if (now >= this.nextCleanup || this.pushes.size >= 10_000) {
      for (const [key, times] of this.pushes) {
        if (times[times.length - 1] <= cutoff) this.pushes.delete(key);
      }
      // 防止 Redis 故障期间本机降级限流表被海量随机 IP 打爆内存
      if (this.pushes.size >= 10_000) {
        this.pushes.clear();
      }
      this.nextCleanup = now + BOT_PUSH_RATE_LIMIT_WINDOW_MS;
    }
    const recent = (this.pushes.get(bucketKey) ?? []).filter((time) => time > cutoff);
    if (recent.length >= maxRequests) {
      throw new HttpException(message, HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(now);
    this.pushes.set(bucketKey, recent);
  }

  async pushWithBotToken(rawToken: string, rawBody: unknown, clientIp?: string) {
    const now = new Date();
    // 在访问数据库校验 Token 之前执行 IP 级限流，防止匿名伪造随机令牌打满数据库连接池
    await this.checkRateLimit(
      `ip:${clientIp || 'unknown'}`,
      BOT_PUSH_IP_RATE_LIMIT_MAX,
      now.getTime(),
      '来源请求过于频繁，请稍后重试',
    );
    if (!/^obot_[a-f0-9]{48,64}$/.test(rawToken)) throw new UnauthorizedException();
    const token = await this.tokens.findOneBy({ tokenHash: hashBotToken(rawToken), revokedAt: IsNull() });
    if (!token) throw new UnauthorizedException();
    await this.checkRateLimit(`token:${token.id}`, BOT_PUSH_RATE_LIMIT_MAX, now.getTime());
    const { title, body, level, mood, bubbleText, url, silent } = PushSchema.parse(rawBody);
    const defaultMood = { success: 'happy', info: 'talking', warning: 'alert', error: 'alert' };
    await this.tokens.update(token.id, { lastUsedAt: now });
    const dto = await this.notificationsService.createAndPush({
      sourceApp: 'orbit-bot', eventType: 'bot.message', title, body, targetUserId: token.userId,
      payload: {
        botId: token.id, botName: token.name, level, mood: mood ?? defaultMood[level],
        bubbleText, url: url ? new URL(url).href : undefined, silent,
      },
    });
    return { ok: true, id: dto.id, createdAt: dto.createdAt };
  }

  async getPetProfile(userId: string) {
    const [profile, account] = await Promise.all([
      this.profiles.findOneBy({ userId }),
      this.accounts.findOneBy({ userId }),
    ]);
    const now = new Date();
    return {
      profile: profileView(profile ?? {
        userId, level: 1, exp: 0, affection: 0, satiety: 60, totalFedCoins: 0,
        feedCount: 0, lastFedAt: null, updatedAt: now,
      }, now),
      coinBalance: account?.coinBalance ?? 0,
      foods: PET_FOOD_CATALOG,
    };
  }

  feedConfirmedPet(user: AuthUser, input: z.input<typeof ConfirmedFeedSchema>) {
    const confirmed = ConfirmedFeedSchema.safeParse(input);
    if (!confirmed.success) throw new BadRequestException('投喂请求缺少有效的确认价');
    return this.feedPet(user, confirmed.data, confirmed.data.expectedCostCoins);
  }

  async feedPet(user: AuthUser, input: z.input<typeof FeedSchema>, expectedCostCoins?: number) {
    const { foodId, requestKey } = FeedSchema.parse(input);
    const food = PET_FOOD_CATALOG.find((item) => item.id === foodId)!;
    const title = `投喂桌宠：${food.name}`;
    const { userId } = user;
    const idempotencyKey = `pet:feed:${userId}:${requestKey}`;
    return this.dataSource.transaction(async (manager) => {
      // spendCoinsTx checks its receipt before acquiring the account lock.
      await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [idempotencyKey]);
      const existingEntry = await manager.findOne(EconomyLedgerEntryEntity, { where: { idempotencyKey } });
      if (existingEntry && existingEntry.title !== title) {
        throw new ConflictException('该投喂请求键已用于其他食物，请刷新后重试');
      }
      if (!existingEntry && expectedCostCoins !== undefined && expectedCostCoins !== food.costCoins) {
        throw new PreconditionFailedException('食物价格已变，请刷新后重新确认');
      }
      const costCoins = existingEntry ? Math.abs(existingEntry.delta) : food.costCoins;
      const now = new Date();
      const { alreadyProcessed, coinBalance } = await this.economyLedger.spendCoinsTx(manager, {
        userId, amount: costCoins, appId: 'orbit-pet', reason: 'shop_spend', title, idempotencyKey,
      }, now);
      await manager.createQueryBuilder().insert().into(UserPetProfileEntity)
        .values({ userId, updatedAt: now }).orIgnore().execute();
      const row = await manager.findOneOrFail(UserPetProfileEntity, {
        where: { userId }, lock: { mode: 'pessimistic_write' },
      });
      let leveledUp = false;
      if (!alreadyProcessed) {
        row.satiety = Math.min(100, computeDecayedSatiety(row.satiety, row.lastFedAt, now) + food.satietyGain);
        row.exp += food.expGain;
        row.affection += food.affectionGain;
        row.totalFedCoins += food.costCoins;
        row.feedCount++;
        const { level } = computePetLevelProgress(row.exp);
        leveledUp = level > row.level;
        row.level = level;
        row.lastFedAt = now;
        row.updatedAt = now;
        await manager.save(UserPetProfileEntity, row);
      }
      return {
        alreadyProcessed, coinBalance, profile: profileView(row, now),
        reaction: {
          foodId, foodName: food.name, costCoins,
          mood: leveledUp ? 'celebrate' : food.mood,
          action: leveledUp ? 'spin' : food.action,
          leveledUp,
          speech: leveledUp ? `太棒啦！升级到 Lv.${row.level}，感谢投喂 ${food.name} ✨` : food.defaultSpeech,
        },
      };
    });
  }
}
