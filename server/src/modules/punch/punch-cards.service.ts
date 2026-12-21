import { CardActionKind } from '../../common/business-enums.js';
import { AttendanceState, PunchMemberState } from '../../common/business-enums.js';
/**
 * 卡牌工坊服务（PostgreSQL TypeORM 版 + 完整 27 张卡牌引擎 + 统一 coin 乐币原子账本）：
 * - 完整覆盖 27 张卡效果引擎、加速卡签退自动结算、跨周归档、防御/赠卡/互动回执与已读确认、三档融拆卡；
 * - 付费抽卡对接新版统一 coin 乐币（60 乐币/抽、十连 600 乐币，每周免费 2 抽 + 赠礼抽优先，
 *   基础每周付费上限 20 抽，叠加当周达标超额打卡与达标后加时卡上限），
 *   与游戏状态更新在同一 PostgreSQL 事务内原子提交；
 * - GET /cards/me 返回前端兼容的 points 对象（balance = 统一乐币余额，earned/spent = 本周乐币流水）。
 */
import { createHash, randomInt, randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, MoreThanOrEqual, Not, Repository, type EntityManager } from 'typeorm';
import { z } from 'zod';
import { getShanghaiWeekKey } from '../../common/utils/week-key.js';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { EconomyLedgerService } from '../economy/economy-ledger.service.js';
import { S3StorageService } from '../storage/s3-storage.service.js';
import { PunchAssessmentWeekEntity } from './entities/punch-assessment.entities.js';
import {
  PunchAttendanceSessionEntity,
  PunchDurationAdjustmentEntity,
} from './entities/punch-attendance.entities.js';
import {
  PunchCardActionArchiveEntity,
  PunchCardGameEntity,
  PunchCardWeekArchiveEntity,
} from './entities/punch-cards.entities.js';
import { PunchUserEntity } from './entities/punch-core.entities.js';
import { PunchAuthGuard, PunchCurrentUser, type PunchAuthUser } from './punch-auth.guard.js';
import {
  advanceGameState,
  applyGameAction,
  ASSESSMENT_TARGET_CARDS,
  BATCH_FUSE_MAX_GROUPS,
  CARD_CATALOG,
  CARD_CONVERSION_RULES,
  CARD_PITY_LIMITS,
  CARD_SSR_SOFT_PITY_START,
  COIN_COST_PER_DRAW,
  createGameState,
  getCardTargetMode,
  getEffectiveCardDrawWeights,
  getPlayerWeek,
  getWeeklyPaidDrawLimitBreakdown,
  isCardCopyable,
  normalizeGameState,
  resolveConversionBoostTier,
  resolveInternalCardId,
  toPublicCardId,
  WEEKLY_FREE_DRAWS,
  type CardConversionBoostTier,
  type CardConversionPair,
  type CardDefinition,
  type CardRarity,
  type GameContext,
  type GameState,
  type PlayerWeek,
} from './punch-card-engine.js';
import {
  assessmentEnrollYears,
  comprehensiveDurationSeconds,
  isValidEnrollmentYear,
  newObjectIdHex,
} from './punch-shared.util.js';
import { addShanghaiDays, shanghaiDayStartMs } from './punch-title-engine.js';
import { PunchTitlesService } from './punch-titles.service.js';
import { PunchUsersService } from './punch-users.service.js';
import { punchCardsService_buildView, punchCardsService_loadEvents, punchCardsService_buildContext, punchCardsService_refreshTeamState } from './punchCardsGameState.js';
import { punchCardsService_performActionWithView } from './punchCardsActionMethods.js';
import { punchCardsService_getTeamWeekEntertainment, punchCardsService_getTeamWeekBaseSeconds } from './punchCardsEntertainmentMethods.js';
import { CardActionSchema, AckIdsSchema, sha256Hex, stableDigest, cardConversionScope } from './punchCardsShared.js';
import type { CardReceiptGift, CardReceiptDefense, CardReceiptInteraction, CardActivity } from './punchCardsShared.js';

export { CARD_CATALOG, type CardDefinition, type CardRarity };

@Injectable()
export class PunchCardsService {
  constructor(
    readonly dataSource: DataSource,
    @InjectRepository(PunchCardGameEntity)
    readonly gameRepo: Repository<PunchCardGameEntity>,
    @InjectRepository(PunchCardActionArchiveEntity)
    readonly receiptRepo: Repository<PunchCardActionArchiveEntity>,
    @InjectRepository(PunchCardWeekArchiveEntity)
    readonly weekArchiveRepo: Repository<PunchCardWeekArchiveEntity>,
    @InjectRepository(PunchAttendanceSessionEntity)
    readonly sessionRepo: Repository<PunchAttendanceSessionEntity>,
    @InjectRepository(PunchDurationAdjustmentEntity)
    readonly adjRepo: Repository<PunchDurationAdjustmentEntity>,
    @InjectRepository(PunchAssessmentWeekEntity)
    readonly assessWeekRepo: Repository<PunchAssessmentWeekEntity>,
    @InjectRepository(PunchUserEntity)
    readonly userRepo: Repository<PunchUserEntity>,
    readonly usersService: PunchUsersService,
    readonly economyLedger: EconomyLedgerService,
    readonly titlesService: PunchTitlesService,
    readonly s3Storage: S3StorageService,
    @Inject(APP_CONFIG) readonly cfg: AppConfig,
  ) {}

  /** 计算指定周团队内所有成员的基础秒数（有效打卡秒数 + 管理员手动调时秒数）。 */
  async getTeamWeekBaseSeconds(teamId: string, weekKey: string): Promise<Record<string, number>> { return punchCardsService_getTeamWeekBaseSeconds.call(this, teamId, weekKey); }

  /** 读取团队当前应考年级（合并历史已持久化的高水位年级，防止成员移除导致回退）。 */
  async resolveAssessmentYears(
    teamId: string,
    allMembers: Array<{ enrollYear: number }>,
    weekKey: string,
  ): Promise<number[]> {
    const refYear = Number(weekKey.slice(0, 4));
    const persisted = await this.assessWeekRepo.find({ where: { teamId } });
    const prevYears: number[] = [];
    for (const w of persisted) {
      if (w.weekKey > weekKey) continue;
      const req = (w.state as { requiredEnrollYears?: unknown[] } | null)?.requiredEnrollYears;
      if (Array.isArray(req)) {
        for (const y of req) {
          if (isValidEnrollmentYear(y, refYear)) prevYears.push(y);
        }
      }
    }
    return assessmentEnrollYears(
      allMembers.map((m) => m.enrollYear),
      prevYears,
      refYear,
    );
  }

  /** 构建卡牌引擎执行所需的实时上下文。 */
  async buildContext(teamId: string, state: GameState, random: () => number = () => {
      throw new Error('Randomness requires an action');
    }, actorCoinBalance?: number, randomIntFn?: (maxExclusive: number) => number): Promise<GameContext> { return punchCardsService_buildContext.call(this, teamId, state, random, actorCoinBalance, randomIntFn); }

  /** 将已结束超过 5 小时且无待生效加速的周数据归档至 punch_card_week_archives。 */
  extractArchivableWeeks(
    state: GameState,
    now: number,
  ): Array<{ userId: string; weekKey: string; week: PlayerWeek }> {
    const archived: Array<{ userId: string; weekKey: string; week: PlayerWeek }> = [];
    for (const [userId, member] of Object.entries(state.members)) {
      for (const [weekKey, week] of Object.entries(member.weeks ?? {})) {
        const endMs = shanghaiDayStartMs(addShanghaiDays(weekKey, 7), 0);
        if (
          archived.length < 100 &&
          Number.isFinite(endMs) &&
          now >= endMs + 5 * 3_600_000 &&
          week.accelerationAt === undefined
        ) {
          archived.push({ userId, weekKey, week });
          delete member.weeks[weekKey];
        }
      }
    }
    return archived;
  }

  async persistArchivedWeeksTx(
    manager: EntityManager,
    teamId: string,
    weeks: Array<{ userId: string; weekKey: string; week: PlayerWeek }>,
  ): Promise<void> {
    for (const item of weeks) {
      await manager
        .createQueryBuilder()
        .insert()
        .into(PunchCardWeekArchiveEntity)
        .values({
          id: newObjectIdHex(),
          teamId,
          userId: item.userId,
          weekKey: item.weekKey,
          contentHash: stableDigest(item.week),
          week: item.week as unknown as never,
        })
        .orIgnore()
        .execute();
    }
  }

  /** 刷新团队卡牌状态（触发加速卡签退结算、延续跨周结界并归档已结束历史周）。 */
  async refreshTeamState(teamId: string): Promise<{ game: PunchCardGameEntity; state: GameState; ctx: GameContext }> { return punchCardsService_refreshTeamState.call(this, teamId); }

  /** 加载当前成员最近 20 条卡牌动态（合并已归档回执与 legacy receipts）。 */
  async loadEvents(game: PunchCardGameEntity, actorId: string): Promise<CardActivity[]> { return punchCardsService_loadEvents.call(this, game, actorId); }

  async loadIncomingGifts(teamId: string, recipientId: string) {
    const rows = await this.receiptRepo
      .createQueryBuilder('r')
      .where('r.team_id = :teamId', { teamId })
      .andWhere("r.gift->>'recipientId' = :uid", { uid: recipientId })
      .andWhere('r.gift_read_at IS NULL')
      .orderBy('r.at', 'ASC')
      .addOrderBy('r.receipt_key', 'ASC')
      .take(20)
      .getMany();

    return rows
      .filter((r) => r.gift)
      .map((r) => ({ id: r.receiptKey, ...(r.gift as unknown as CardReceiptGift).notice }));
  }

  async loadIncomingDefenses(teamId: string, recipientId: string) {
    const rows = await this.receiptRepo
      .createQueryBuilder('r')
      .where('r.team_id = :teamId', { teamId })
      .andWhere(
        `EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.defenses) = 'array' THEN r.defenses ELSE '[]'::jsonb END) d WHERE d->>'recipientId' = :uid)`,
        { uid: recipientId },
      )
      .andWhere(
        `NOT ((CASE WHEN jsonb_typeof(r.defense_read_by) = 'array' THEN r.defense_read_by ELSE '[]'::jsonb END) @> :uidJson::jsonb)`,
        {
          uidJson: JSON.stringify([recipientId]),
        },
      )
      .orderBy('r.at', 'ASC')
      .addOrderBy('r.receipt_key', 'ASC')
      .take(20)
      .getMany();

    return rows.flatMap((r) => {
      const delivery = ((r.defenses ?? []) as CardReceiptDefense[]).find(
        (d) => d.recipientId === recipientId,
      );
      return delivery ? [{ id: r.receiptKey, ...delivery.notice }] : [];
    });
  }

  async loadIncomingInteractions(teamId: string, recipientId: string) {
    const rows = await this.receiptRepo
      .createQueryBuilder('r')
      .where('r.team_id = :teamId', { teamId })
      .andWhere(
        `EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.interactions) = 'array' THEN r.interactions ELSE '[]'::jsonb END) i WHERE i->>'recipientId' = :uid)`,
        { uid: recipientId },
      )
      .andWhere(
        `NOT ((CASE WHEN jsonb_typeof(r.interaction_read_by) = 'array' THEN r.interaction_read_by ELSE '[]'::jsonb END) @> :uidJson::jsonb)`,
        {
          uidJson: JSON.stringify([recipientId]),
        },
      )
      .orderBy('r.at', 'ASC')
      .addOrderBy('r.receipt_key', 'ASC')
      .take(20)
      .getMany();

    return rows.flatMap((r) => {
      const delivery = ((r.interactions ?? []) as CardReceiptInteraction[]).find(
        (i) => i.recipientId === recipientId,
      );
      return delivery ? [{ id: r.receiptKey, ...delivery.notice }] : [];
    });
  }

  /** 构建完整 CardGameView（对接新版统一 coin 账本与完整互动回执）。 */
  async buildView(game: PunchCardGameEntity, state: GameState, user: PunchAuthUser, ctx: GameContext) { return punchCardsService_buildView.call(this, game, state, user, ctx); }

  async getMe(user: PunchAuthUser) {
    const { game, state, ctx } = await this.refreshTeamState(user.teamId);
    if (!ctx.players.some((p) => p.id === user.userId)) {
      throw new ForbiddenException('当前账号不可参与卡牌活动');
    }
    return this.buildView(game, state, user, ctx);
  }

  async getMemberCards(teamId: string, targetUserId: string) {
    const game = await this.gameRepo.findOne({ where: { teamId } });
    const state = normalizeGameState(game?.state);
    const m = state.members[targetUserId];
    const items = CARD_CATALOG.filter((c) => (m?.inventory?.[c.id] ?? 0) > 0).map((c) => ({
      id: toPublicCardId(c.id),
      name: c.name,
      rarity: c.rarity,
      quantity: m!.inventory[c.id],
      type: c.type,
      effect: c.effect,
      detail: c.detail,
    }));
    const total = items.reduce((sum, item) => sum + item.quantity, 0);
    return {
      total,
      items,
      discoveredCount: m?.discovered?.length ?? 0,
      totalCount: CARD_CATALOG.length,
      inventory: items,
    };
  }

  /** 供统计/周考核/称号读取指定周团队全员卡牌娱乐秒数（含自动结算待触发加速 + 合并历史归档）。 */
  async getTeamWeekEntertainment(teamId: string, weekKey: string): Promise<Record<string, number>> { return punchCardsService_getTeamWeekEntertainment.call(this, teamId, weekKey); }

  /** 供个人历史周统计读取成员全部历史周卡牌娱乐秒数（合并归档表 + 实时 state）。 */
  async getMemberEntertainmentHistory(
    teamId: string,
    userId: string,
  ): Promise<Record<string, number>> {
    const existing = await this.gameRepo.findOne({ where: { teamId } });
    if (!existing) return {};
    const { state } = await this.refreshTeamState(teamId);
    const archived = await this.weekArchiveRepo.find({ where: { teamId, userId } });
    const result: Record<string, number> = {};
    for (const row of archived) {
      const secs = Number((row.week as { entertainmentSeconds?: number } | null)?.entertainmentSeconds ?? 0);
      if (Number.isFinite(secs)) result[row.weekKey] = secs;
    }
    const member = state.members[userId];
    for (const [wk, w] of Object.entries(member?.weeks ?? {})) {
      result[wk] = Number(w.entertainmentSeconds ?? 0);
    }
    return result;
  }

  /** 执行卡牌操作，在同一事务内结算背包、乐币和回执。 */
  async performActionWithView(user: PunchAuthUser, input: z.infer<typeof CardActionSchema>) { return punchCardsService_performActionWithView.call(this, user, input); }

  async getActionStatus(user: PunchAuthUser, requestKey: string, conversionScope?: string) {
    if (conversionScope !== undefined && conversionScope !== cardConversionScope(user)) {
      throw new ConflictException('当前账号或团队已变更，请刷新卡牌工坊');
    }
    const receiptKey = sha256Hex(`${user.userId}:${requestKey}`);
    const rec = await this.receiptRepo.findOne({
      where: { teamId: user.teamId, receiptKey },
    });
    if (!rec) throw new NotFoundException('该操作尚未确认，请使用原操作编号重试');
    return { result: rec.result, state: await this.getMe(user) };
  }

  async acknowledgeGifts(user: PunchAuthUser, ids: string[]) {
    const uniqueIds = [...new Set(ids)];
    const res = await this.receiptRepo
      .createQueryBuilder()
      .update(PunchCardActionArchiveEntity)
      .set({ giftReadAt: new Date() })
      .where('team_id = :teamId', { teamId: user.teamId })
      .andWhere("gift->>'recipientId' = :uid", { uid: user.userId })
      .andWhere('receipt_key IN (:...ids)', { ids: uniqueIds })
      .andWhere('gift_read_at IS NULL')
      .execute();
    return { acknowledged: res.affected ?? 0 };
  }

  async acknowledgeDefenses(user: PunchAuthUser, ids: string[]) {
    const uniqueIds = [...new Set(ids)];
    const rows = await this.receiptRepo.find({
      where: { teamId: user.teamId, receiptKey: In(uniqueIds) },
    });
    let acknowledged = 0;
    for (const row of rows) {
      const defenses = (row.defenses ?? []) as CardReceiptDefense[];
      if (!defenses.some((d) => d.recipientId === user.userId)) continue;
      const readBy = Array.isArray(row.defenseReadBy) ? [...row.defenseReadBy] : [];
      if (readBy.includes(user.userId)) continue;
      readBy.push(user.userId);
      row.defenseReadBy = readBy;
      await this.receiptRepo.save(row);
      acknowledged += 1;
    }
    return { acknowledged };
  }

  async acknowledgeInteractions(user: PunchAuthUser, ids: string[]) {
    const uniqueIds = [...new Set(ids)];
    const rows = await this.receiptRepo.find({
      where: { teamId: user.teamId, receiptKey: In(uniqueIds) },
    });
    let acknowledged = 0;
    for (const row of rows) {
      const interactions = (row.interactions ?? []) as CardReceiptInteraction[];
      if (!interactions.some((i) => i.recipientId === user.userId)) continue;
      const readBy = Array.isArray(row.interactionReadBy) ? [...row.interactionReadBy] : [];
      if (readBy.includes(user.userId)) continue;
      readBy.push(user.userId);
      row.interactionReadBy = readBy;
      await this.receiptRepo.save(row);
      acknowledged += 1;
    }
    return { acknowledged };
  }

  /** 代理读取 LecPunch 私有桶中的卡牌立绘，仅允许已解锁该卡的成员读取。 */
  async getCardArtwork(
    user: PunchAuthUser,
    rawId: string,
  ): Promise<{ body: Buffer; contentType: string }> {
    const internalId = resolveInternalCardId(rawId);
    if (!internalId) throw new NotFoundException('卡片不存在');
    const game = await this.gameRepo.findOne({ where: { teamId: user.teamId } });
    const state = normalizeGameState(game?.state);
    if (!state.members[user.userId]?.discovered?.includes(internalId)) {
      throw new ForbiddenException('尚未发现这张卡片');
    }
    if (!this.s3Storage.isPunchPrivateConfigured()) {
      throw new ServiceUnavailableException('卡牌私有对象存储尚未配置');
    }
    const key = `${this.cfg.punchStorage.cardAssetsPrefix}/${internalId}.png`;
    const obj = await this.s3Storage.getPunchPrivateObject(key);
    if (!obj) throw new NotFoundException('卡牌图片暂不可用');
    return { body: obj.body, contentType: 'image/png' };
  }
}

@Controller()
@UseGuards(PunchAuthGuard)
export class PunchCardsController {
  constructor(
    readonly cardsService: PunchCardsService,
    readonly usersService: PunchUsersService,
  ) {}

  @Get('cards/me')
  getMe(@PunchCurrentUser() user: PunchAuthUser) {
    return this.cardsService.getMe(user);
  }

  @Get('cards/art/:cardId')
  async getArtwork(
    @PunchCurrentUser() user: PunchAuthUser,
    @Param('cardId') cardId: string,
    @Res() res: ServerResponse,
  ) {
    const asset = await this.cardsService.getCardArtwork(user, cardId);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', asset.contentType);
    res.setHeader('Content-Length', String(asset.body.length));
    res.end(asset.body);
  }

  @Post('cards/actions')
  @HttpCode(HttpStatus.OK)
  performAction(@PunchCurrentUser() user: PunchAuthUser, @Body() rawBody: unknown) {
    return this.cardsService.performActionWithView(user, CardActionSchema.parse(rawBody));
  }

  @Get('cards/actions/:requestKey')
  actionStatus(
    @PunchCurrentUser() user: PunchAuthUser,
    @Param('requestKey') requestKey: string,
    @Query('conversionScope') conversionScope?: string,
  ) {
    return this.cardsService.getActionStatus(user, requestKey.trim(), conversionScope);
  }

  @Post('cards/gifts/ack')
  @HttpCode(HttpStatus.OK)
  ackGifts(@PunchCurrentUser() user: PunchAuthUser, @Body() rawBody: unknown) {
    const { ids } = AckIdsSchema.parse(rawBody);
    return this.cardsService.acknowledgeGifts(user, ids);
  }

  @Post('cards/defenses/ack')
  @HttpCode(HttpStatus.OK)
  ackDefenses(@PunchCurrentUser() user: PunchAuthUser, @Body() rawBody: unknown) {
    const { ids } = AckIdsSchema.parse(rawBody);
    return this.cardsService.acknowledgeDefenses(user, ids);
  }

  @Post('cards/interactions/ack')
  @HttpCode(HttpStatus.OK)
  ackInteractions(@PunchCurrentUser() user: PunchAuthUser, @Body() rawBody: unknown) {
    const { ids } = AckIdsSchema.parse(rawBody);
    return this.cardsService.acknowledgeInteractions(user, ids);
  }

  @Get('stats/member/:memberKey/cards')
  async memberCards(@PunchCurrentUser() user: PunchAuthUser, @Param('memberKey') memberKey: string) {
    const member = await this.usersService.requireVisibleMember(user, memberKey);
    const result = await this.cardsService.getMemberCards(user.teamId, member.id);
    return {
      member: {
        memberKey,
        displayName: member.displayName,
      },
      ...result,
    };
  }
}

