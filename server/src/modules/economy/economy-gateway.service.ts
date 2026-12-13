import { EconomyCredentialState, OrderParticipantRole, OrderState, PunchMemberState } from '../../common/business-enums.js';
/**
 * Orbit 通用交易网关服务：
 * - 强制校验工坊应用上架状态、已审核 Manifest scope 与一应用一密钥凭证；
 * - 执行 5 道防刷硬风控（零和守恒、单笔上限、日/周净限额、同对手频次、真实打卡门槛）；
 * - 维护托管单状态机（pending_accept -> locked -> settled / refunded / cancelled / expired）；
 * - 提供 S2S 全要素 HMAC-SHA256 + Nonce 防重放结算、双超时与跨周自动流局回收、经济管理员密钥管理与仲裁退款。
 */
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { generateAppSecret, openAppSecret, sealAppSecret } from '../../common/utils/crypto-secret.js';
import { InMemoryNonceStore, verifyS2SSignature } from '../../common/utils/hmac.js';
import { getShanghaiDayBounds, getShanghaiWeekKey } from '../../common/utils/week-key.js';
import { isTestAccountIdentity } from '../auth/auth.service.js';
import { PunchUserEntity } from '../punch/entities/punch-core.entities.js';
import { OrbitMemberEntity } from '../roster/entities/orbit-member.entity.js';
import { hasPermission, OrbitPermission, type AuthUser } from '../auth/auth.types.js';
import { MiniAppEntity } from '../miniapps/entities/mini-app.entity.js';
import { MiniAppVersionEntity } from '../miniapps/entities/mini-app-version.entity.js';
import { RealtimeHub } from '../realtime/realtime.hub.js';
import type { EconomyAsset } from './entities/economy-hold.entity.js';
import { MiniAppCredentialEntity } from './entities/mini-app-credential.entity.js';
import { EconomyOrderEntity } from './entities/economy-order.entity.js';
import { EconomyOrderParticipantEntity } from './entities/economy-order-participant.entity.js';
import { EconomyLedgerService } from './economy-ledger.service.js';
import {
  evaluateParticipantRisk,
  type AdminResolveOrderInput,
  type CreateWagerInput,
  type EconomyOrderDTO,
  type InternalDisputeWagerInput,
  type InternalSettleWagerInput,
  type IssueCredentialInput,
  type SettleWagerS2SInput,
  type SpendCoinInput,
  type TipCoinInput,
} from './economy.types.js';

@Injectable()
export class EconomyGatewayService {
  private readonly logger = new Logger(EconomyGatewayService.name);
  private readonly nonceStore = new InMemoryNonceStore();

  constructor(
    private readonly dataSource: DataSource,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly ledger: EconomyLedgerService,
    private readonly hub: RealtimeHub,
  ) {}

  // ── 应用权限与一应用一密钥校验 ──

  /**
   * 后端强校验：目标工坊应用必须存在、已上架（published）、其生效版本 Manifest 确实声明了对应 scope，
   * 且已由经济管理员在 mini_app_credentials 签发有效密钥并授权该资产类型。
   */
  private async assertAppAuthorizedForEconomy(
    manager: EntityManager,
    appId: string,
    requiredScope: string,
    asset?: EconomyAsset,
    requireActiveCredential = true,
  ): Promise<{ app: MiniAppEntity; credential: MiniAppCredentialEntity | null }> {
    const app = await manager.findOne(MiniAppEntity, { where: { id: appId } });
    if (!app || app.status !== 'published' || !app.activeVersionId) {
      throw new ForbiddenException('该工坊应用未上架或未通过审核，禁止发起交易');
    }

    const activeVersion = await manager.findOne(MiniAppVersionEntity, {
      where: { id: app.activeVersionId, appId: app.id, status: 'approved' },
    });
    if (!activeVersion) {
      throw new ForbiddenException('该工坊应用缺少已审核通过的生效版本');
    }

    const manifestPerms = (activeVersion.manifestJson?.permissions ?? {}) as {
      scopes?: unknown;
    };
    const scopes = Array.isArray(manifestPerms.scopes)
      ? manifestPerms.scopes.filter((s): s is string => typeof s === 'string')
      : [];

    if (!scopes.includes(requiredScope)) {
      throw new ForbiddenException(`应用生效版本未获批 ${requiredScope} 权限`);
    }

    const cred = await manager.findOne(MiniAppCredentialEntity, { where: { appId: app.id } });
    // 若经济管理员已显式吊销凭证则一律拒绝；若未单独签发 S2S 凭证，已过审声明了对应 scope 的应用可直接走 Nakama 通用赌约房
    if (cred && cred.status === EconomyCredentialState.Revoked) {
      throw new ForbiddenException('该工坊应用的交易权限已被经济管理员吊销');
    }
    if (requireActiveCredential) {
      if (!cred || cred.status !== EconomyCredentialState.Active) {
        throw new ForbiddenException('经济管理员尚未为该工坊应用签发有效交易凭证或凭证已吊销');
      }
    }
    if (cred && cred.status === EconomyCredentialState.Active && asset && !cred.allowedAssets.includes(asset)) {
      throw new ForbiddenException(`该工坊应用未被授权使用 ${asset} 资产`);
    }

    return { app, credential: cred && cred.status === EconomyCredentialState.Active ? cred : null };
  }

  /** 统计同一对成员在指定时间窗内的同资产托管对局次数（防串通高频互刷）。 */
  private async countSameOpponentMatches(
    manager: EntityManager,
    userA: string,
    userB: string,
    asset: EconomyAsset,
    weekKey: string,
    now: Date,
  ): Promise<number> {
    if (!userA || !userB || userA === userB) return 0;

    if (asset === 'punch_minutes') {
      const [row] = (await manager.query(
        `SELECT COUNT(DISTINCT o.id)::int AS cnt
         FROM economy_orders o
         JOIN economy_order_participants p1 ON p1.order_id = o.id AND p1.user_id = $1
         JOIN economy_order_participants p2 ON p2.order_id = o.id AND p2.user_id = $2
         WHERE o.asset = 'punch_minutes' AND o.week_key = $3
           AND o.status IN ('locked', 'settled')`,
        [userA, userB, weekKey],
      )) as [{ cnt: number }];
      return Number(row?.cnt ?? 0);
    }

    const { startUtc, endUtc } = getShanghaiDayBounds(now);
    const [row] = (await manager.query(
      `SELECT COUNT(DISTINCT o.id)::int AS cnt
       FROM economy_orders o
       JOIN economy_order_participants p1 ON p1.order_id = o.id AND p1.user_id = $1
       JOIN economy_order_participants p2 ON p2.order_id = o.id AND p2.user_id = $2
       WHERE o.asset = 'coin'
         AND o.status IN ('locked', 'settled')
         AND o.created_at >= $3 AND o.created_at < $4`,
      [userA, userB, startUtc, endUtc],
    )) as [{ cnt: number }];
    return Number(row?.cnt ?? 0);
  }

  private assertTradingAccount(user: AuthUser): void {
    if (user.isTestAccount) {
      throw new ForbiddenException('受控测试账号不可发起或接受经济交易');
    }
  }

  async assertTradingCounterparty(userId: string, manager: EntityManager = this.dataSource.manager): Promise<void> {
    const member = await manager.findOne(OrbitMemberEntity, {
      where: { userId },
      select: { username: true, isTestAccount: true },
    });
    // 同步复核 punch_users（兼容按 logto_user_id 或历史 punch_users.id 传入的对手标识），
    // 防止仅在考勤表标为 test 而尚未同步至 orbit_members 的测试号绕过交易隔离
    const punchUsers = await manager.find(PunchUserEntity, {
      where: [{ logtoUserId: userId }, { id: userId }],
      select: { username: true, status: true },
    });
    if (
      member?.isTestAccount ||
      punchUsers.some(
        (pu) =>
          pu.status === PunchMemberState.Test ||
          isTestAccountIdentity({
            userId,
            username: pu.username,
            configuredIds: this.cfg.testAccountIdentifiers,
          }),
      ) ||
      isTestAccountIdentity({
        userId,
        username: member?.username,
        configuredIds: this.cfg.testAccountIdentifiers,
      })
    ) {
      throw new ForbiddenException('受控测试账号不可参与经济交易');
    }
  }

  // ── 托管赌约（escrow_wager）全生命周期 ──

  async createWager(
    user: AuthUser,
    appId: string,
    input: CreateWagerInput,
  ): Promise<EconomyOrderDTO> {
    this.assertTradingAccount(user);
    const requiredScope =
      input.asset === 'coin' ? 'economy.wager.coin' : 'economy.wager.punch';
    const now = new Date();
    const weekKey = getShanghaiWeekKey(now);
    const ec = this.cfg.economy;

    if (input.opponentUserId && input.opponentUserId === user.userId) {
      throw new BadRequestException('不能指定自己作为约战对手');
    }

    const { order, participants } = await this.dataSource.transaction(async (manager) => {
      const { credential } = await this.assertAppAuthorizedForEconomy(
        manager,
        appId,
        requiredScope,
        input.asset,
        false,
      );

      if (input.opponentUserId) {
        await this.assertTradingCounterparty(input.opponentUserId, manager);
      }

      // 校验单笔上限（若存在应用专属凭证则取平台与专属上限较小值，否则取平台安全默认值）
      const maxPerOrder =
        input.asset === 'coin'
          ? Math.min(ec.maxCoinPerOrder, credential?.maxCoinPerOrder ?? ec.maxCoinPerOrder)
          : Math.min(ec.maxPunchPerOrder, credential?.maxPunchPerOrder ?? ec.maxPunchPerOrder);

      // 校验发起方风控额度
      const metrics = await this.ledger.getUserRiskMetrics(manager, user.userId, weekKey, now);
      const sameOppCount = input.opponentUserId
        ? await this.countSameOpponentMatches(
            manager,
            user.userId,
            input.opponentUserId,
            input.asset,
            weekKey,
            now,
          )
        : 0;

      const risk = evaluateParticipantRisk({
        asset: input.asset,
        amount: input.amount,
        maxPerOrder,
        activeOrdersCount: metrics.activeOrdersCount,
        maxActiveOrders: ec.maxActiveOrdersPerUser,
        dailyCoinAbsVolume: metrics.dailyCoinAbsVolume,
        dailyCoinNetLimit: ec.dailyCoinNetLimit,
        weeklyCoinGain: metrics.weeklyCoinGain,
        weeklyCoinGainLimit: ec.weeklyCoinGainLimit,
        weeklyRecordedMinutes: metrics.weeklyRecordedMinutes,
        minRecordedMinutes: ec.punchMinRecordedMinutes,
        weeklyPunchNetMinutes: metrics.weeklyPunchNetMinutes,
        weeklyPunchGainLimit: ec.weeklyPunchGainLimit,
        weeklyPunchLossLimit: ec.weeklyPunchLossLimit,
        sameOpponentCount: sameOppCount,
        sameOpponentLimit:
          input.asset === 'coin'
            ? ec.dailyCoinSameOpponentLimit
            : ec.weeklyPunchSameOpponentLimit,
      });
      if (!risk.ok) {
        throw new BadRequestException(risk.reason);
      }

      const orderId = randomUUID();
      const acceptTtl = input.acceptTimeoutSeconds ?? ec.defaultAcceptTtlSeconds;
      const acceptExpiresAt = new Date(now.getTime() + acceptTtl * 1000);

      const hold = await this.ledger.createHoldTx(
        manager,
        {
          orderId,
          appId,
          userId: user.userId,
          asset: input.asset,
          amount: input.amount,
          weekKey,
          expiresAt: new Date(now.getTime() + (acceptTtl + ec.defaultSettleTtlSeconds) * 1000),
          idempotencyKey: `wager:create:${orderId}:${user.userId}`,
        },
        now,
      );

      const newOrder = manager.create(EconomyOrderEntity, {
        id: orderId,
        appId,
        orderType: 'escrow_wager',
        externalMatchId: input.matchId,
        title: input.title,
        asset: input.asset,
        amount: input.amount,
        weekKey,
        status: OrderState.PendingAccept,
        creatorUserId: user.userId,
        summary: '',
        acceptExpiresAt,
        settleExpiresAt: null,
        settledAt: null,
        createdAt: now,
        updatedAt: now,
      });
      await manager.save(EconomyOrderEntity, newOrder);

      const creatorPart = manager.create(EconomyOrderParticipantEntity, {
        orderId,
        userId: user.userId,
        role: OrderParticipantRole.Creator,
        stakeAmount: input.amount,
        holdId: hold.holdId,
        outcome: '',
        payoutDelta: 0,
        acceptedAt: now,
      });
      const parts: EconomyOrderParticipantEntity[] = [creatorPart];

      if (input.opponentUserId) {
        parts.push(
          manager.create(EconomyOrderParticipantEntity, {
            orderId,
            userId: input.opponentUserId,
            role: OrderParticipantRole.Opponent,
            stakeAmount: input.amount,
            holdId: null,
            outcome: '',
            payoutDelta: 0,
            acceptedAt: null,
          }),
        );
      }
      await manager.save(EconomyOrderParticipantEntity, parts);

      return { order: newOrder, participants: parts };
    });

    return this.toOrderDTO(order, participants);
  }

  async getWager(user: AuthUser, appId: string, orderId: string): Promise<EconomyOrderDTO> {
    const order = await this.dataSource.getRepository(EconomyOrderEntity).findOne({
      where: { id: orderId, appId },
    });
    if (!order) {
      throw new NotFoundException('托管赌约单不存在');
    }
    const participants = await this.dataSource
      .getRepository(EconomyOrderParticipantEntity)
      .find({ where: { orderId: order.id } });

    // 待应战的公开约战允许任意工作室成员查看详情以确认画押；其余状态仅参与方或经济管理员可见
    const isParticipant = participants.some((p) => p.userId === user.userId);
    const hasDesignatedOpponent = participants.some((p) => p.role === OrderParticipantRole.Opponent);
    const isPublic = order.status === OrderState.PendingAccept && !hasDesignatedOpponent;
    if (!isParticipant && (user.isTestAccount || (!isPublic && !hasPermission(user, OrbitPermission.EconomyAdmin)))) {
      throw new ForbiddenException('无权查看该托管单详情');
    }

    return this.toOrderDTO(order, participants);
  }

  async acceptWager(user: AuthUser, appId: string, orderId: string): Promise<EconomyOrderDTO> {
    this.assertTradingAccount(user);
    const now = new Date();
    const currentWeekKey = getShanghaiWeekKey(now);
    const ec = this.cfg.economy;

    const txResult = await this.dataSource.transaction<
      | { expired: true }
      | { expired: false; order: EconomyOrderEntity; participants: EconomyOrderParticipantEntity[] }
    >(async (manager) => {
      const target = await manager
        .createQueryBuilder(EconomyOrderEntity, 'o')
        .setLock('pessimistic_write')
        .where('o.id = :id AND o.app_id = :appId', { id: orderId, appId })
        .getOne();

      if (!target) {
        throw new NotFoundException('托管赌约单不存在');
      }
      if (target.status !== OrderState.PendingAccept) {
        throw new ConflictException('该托管赌约已锁定或已结束');
      }

      const parts = await manager.find(EconomyOrderParticipantEntity, {
        where: { orderId: target.id },
      });

      await this.assertTradingCounterparty(target.creatorUserId, manager);

      // 懒触发过期检查：先在事务内完成解冻退款并正常提交，再在事务外抛 410，避免异常回滚导致退款丢失
      const expired =
        now > target.acceptExpiresAt ||
        (target.asset === 'punch_minutes' && target.weekKey !== currentWeekKey);
      if (expired) {
        await this.refundOrderTx(manager, target, parts, OrderState.Expired, '超时未应战自动退还', now);
        return { expired: true };
      }

      if (target.creatorUserId === user.userId) {
        throw new BadRequestException('不能应战自己发起的赌约');
      }

      const designatedOpponent = parts.find((p) => p.role === OrderParticipantRole.Opponent);
      if (designatedOpponent && designatedOpponent.userId !== user.userId) {
        throw new ForbiddenException('你不是该赌约指定的应战成员');
      }

      const requiredScope =
        target.asset === 'coin' ? 'economy.wager.coin' : 'economy.wager.punch';
      const { credential } = await this.assertAppAuthorizedForEconomy(
        manager,
        appId,
        requiredScope,
        target.asset,
        false,
      );

      const maxPerOrder =
        target.asset === 'coin'
          ? Math.min(ec.maxCoinPerOrder, credential?.maxCoinPerOrder ?? ec.maxCoinPerOrder)
          : Math.min(ec.maxPunchPerOrder, credential?.maxPunchPerOrder ?? ec.maxPunchPerOrder);

      // 校验应战方风控额度与同对手频次
      const metrics = await this.ledger.getUserRiskMetrics(
        manager,
        user.userId,
        target.weekKey,
        now,
      );
      const sameOppCount = await this.countSameOpponentMatches(
        manager,
        target.creatorUserId,
        user.userId,
        target.asset,
        target.weekKey,
        now,
      );
      const risk = evaluateParticipantRisk({
        asset: target.asset,
        amount: target.amount,
        maxPerOrder,
        activeOrdersCount: metrics.activeOrdersCount,
        maxActiveOrders: ec.maxActiveOrdersPerUser,
        dailyCoinAbsVolume: metrics.dailyCoinAbsVolume,
        dailyCoinNetLimit: ec.dailyCoinNetLimit,
        weeklyCoinGain: metrics.weeklyCoinGain,
        weeklyCoinGainLimit: ec.weeklyCoinGainLimit,
        weeklyRecordedMinutes: metrics.weeklyRecordedMinutes,
        minRecordedMinutes: ec.punchMinRecordedMinutes,
        weeklyPunchNetMinutes: metrics.weeklyPunchNetMinutes,
        weeklyPunchGainLimit: ec.weeklyPunchGainLimit,
        weeklyPunchLossLimit: ec.weeklyPunchLossLimit,
        sameOpponentCount: sameOppCount,
        sameOpponentLimit:
          target.asset === 'coin'
            ? ec.dailyCoinSameOpponentLimit
            : ec.weeklyPunchSameOpponentLimit,
      });
      if (!risk.ok) {
        throw new BadRequestException(risk.reason);
      }

      const settleExpiresAt = new Date(now.getTime() + ec.defaultSettleTtlSeconds * 1000);
      const hold = await this.ledger.createHoldTx(
        manager,
        {
          orderId: target.id,
          appId: target.appId,
          userId: user.userId,
          asset: target.asset,
          amount: target.amount,
          weekKey: target.weekKey,
          expiresAt: settleExpiresAt,
          idempotencyKey: `wager:accept:${target.id}:${user.userId}`,
        },
        now,
      );

      let oppPart: EconomyOrderParticipantEntity;
      if (designatedOpponent) {
        designatedOpponent.holdId = hold.holdId;
        designatedOpponent.acceptedAt = now;
        oppPart = designatedOpponent;
      } else {
        oppPart = manager.create(EconomyOrderParticipantEntity, {
          orderId: target.id,
          userId: user.userId,
          role: OrderParticipantRole.Opponent,
          stakeAmount: target.amount,
          holdId: hold.holdId,
          outcome: '',
          payoutDelta: 0,
          acceptedAt: now,
        });
        parts.push(oppPart);
      }
      await manager.save(EconomyOrderParticipantEntity, oppPart);

      target.status = OrderState.Locked;
      target.settleExpiresAt = settleExpiresAt;
      target.updatedAt = now;
      await manager.save(EconomyOrderEntity, target);

      return { expired: false, order: target, participants: parts };
    });

    if (txResult.expired) {
      throw new GoneException('该托管赌约已过期并自动退还筹码');
    }

    const { order, participants } = txResult;

    return this.toOrderDTO(order, participants);
  }

  async cancelWager(user: AuthUser, appId: string, orderId: string): Promise<{ ok: true }> {
    const now = new Date();
    await this.dataSource.transaction(async (manager) => {
      const target = await manager
        .createQueryBuilder(EconomyOrderEntity, 'o')
        .setLock('pessimistic_write')
        .where('o.id = :id AND o.app_id = :appId', { id: orderId, appId })
        .getOne();

      if (!target) {
        throw new NotFoundException('托管赌约单不存在');
      }
      if (user.isTestAccount && target.creatorUserId !== user.userId) {
        throw new ForbiddenException('受控测试账号仅可取消自己发起的历史赌约');
      }
      if (
        target.status === OrderState.Cancelled ||
        target.status === OrderState.Refunded ||
        target.status === OrderState.Expired
      ) {
        return;
      }
      if (target.status !== OrderState.PendingAccept) {
        throw new ConflictException('赌约已锁定开局，无法单方面取消');
      }

      const parts = await manager.find(EconomyOrderParticipantEntity, {
        where: { orderId: target.id },
      });
      const canCancel =
        (!user.isTestAccount && hasPermission(user, OrbitPermission.EconomyAdmin)) ||
        target.creatorUserId === user.userId ||
        parts.some((p) => p.userId === user.userId);
      if (!canCancel) {
        throw new ForbiddenException('无权取消该托管赌约');
      }

      await this.refundOrderTx(manager, target, parts, OrderState.Cancelled, '成员主动取消并退还筹码', now);
    });

    return { ok: true };
  }

  // ── 成员即时打赏（p2p_tip） ──

  async tipCoin(
    user: AuthUser,
    appId: string,
    input: TipCoinInput,
    viaMiniApp: boolean,
  ): Promise<EconomyOrderDTO> {
    this.assertTradingAccount(user);
    const now = new Date();
    const weekKey = getShanghaiWeekKey(now);
    const ec = this.cfg.economy;

    const { order, participants, duplicated } = await this.dataSource.transaction(async (manager) => {
      await this.assertTradingCounterparty(input.toUserId, manager);
      const orderId = input.idempotencyKey?.toLowerCase() ?? randomUUID();
      if (input.idempotencyKey) {
        // 统一使用订单级咨询锁，避免同一 UUID 并发打到 tipCoin 与 spendCoin 时互相穿透并双扣款。
        await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `economy-order:${orderId}`,
        ]);
        const existing = await manager.findOne(EconomyOrderEntity, { where: { id: orderId } });
        if (existing) {
          if (existing.creatorUserId !== user.userId || existing.appId !== appId || existing.orderType !== 'p2p_tip') {
            throw new ConflictException('幂等键已被其他订单占用');
          }
          const existingParts = await manager.find(EconomyOrderParticipantEntity, { where: { orderId } });
          if (existing.amount !== input.amount || existing.title !== input.note ||
              !existingParts.some((part) => part.role === OrderParticipantRole.Recipient && part.userId === input.toUserId)) {
            throw new ConflictException('幂等键已用于不同的打赏请求');
          }
          return { order: existing, participants: existingParts, duplicated: true };
        }
      }

      let maxPerOrder = ec.maxCoinPerOrder;
      if (viaMiniApp) {
        const { credential } = await this.assertAppAuthorizedForEconomy(
          manager,
          appId,
          'economy.tip',
          'coin',
          false,
        );
        if (credential && credential.status === EconomyCredentialState.Active) {
          maxPerOrder = Math.min(maxPerOrder, credential.maxCoinPerOrder);
        }
      }

      const metrics = await this.ledger.getUserRiskMetrics(manager, user.userId, weekKey, now);
      const risk = evaluateParticipantRisk({
        asset: 'coin',
        amount: input.amount,
        maxPerOrder,
        activeOrdersCount: 0,
        maxActiveOrders: ec.maxActiveOrdersPerUser,
        dailyCoinAbsVolume: metrics.dailyCoinAbsVolume,
        dailyCoinNetLimit: ec.dailyCoinNetLimit,
        weeklyCoinGain: 0,
        weeklyCoinGainLimit: ec.weeklyCoinGainLimit,
      });
      if (!risk.ok) {
        throw new BadRequestException(risk.reason);
      }

      const transfer = await this.ledger.transferCoinTx(
        manager,
        {
          orderId,
          appId,
          fromUserId: user.userId,
          toUserId: input.toUserId,
          amount: input.amount,
          title: input.note,
          weekKey,
        },
        now,
      );

      const newOrder = manager.create(EconomyOrderEntity, {
        id: orderId,
        appId,
        orderType: 'p2p_tip',
        externalMatchId: '',
        title: input.note,
        asset: 'coin',
        amount: input.amount,
        weekKey,
        status: OrderState.Settled,
        creatorUserId: user.userId,
        summary: input.note,
        acceptExpiresAt: now,
        settleExpiresAt: now,
        settledAt: now,
        createdAt: now,
        updatedAt: now,
      });
      await manager.insert(EconomyOrderEntity, newOrder);

      const parts = [
        manager.create(EconomyOrderParticipantEntity, {
          orderId,
          userId: user.userId,
          role: OrderParticipantRole.Creator,
          stakeAmount: input.amount,
          holdId: null,
          outcome: 'loss',
          payoutDelta: -input.amount,
          acceptedAt: now,
        }),
        manager.create(EconomyOrderParticipantEntity, {
          orderId,
          userId: input.toUserId,
          role: OrderParticipantRole.Recipient,
          stakeAmount: 0,
          holdId: null,
          outcome: 'win',
          payoutDelta: transfer.netReceived,
          acceptedAt: now,
        }),
      ];
      await manager.insert(EconomyOrderParticipantEntity, parts);

      return { order: newOrder, participants: parts, duplicated: false };
    });

    if (!duplicated) {
      void this.hub.pushToUser(input.toUserId, {
        type: 'economy.order.settled',
        payload: this.toOrderDTO(order, participants),
      });
    }
    return this.toOrderDTO(order, participants);
  }

  // ── 工坊应用内乐币消费销毁（miniapp_spend，纯销毁不涉及 P2P 互转） ──

  async spendCoin(
    user: AuthUser,
    appId: string,
    input: SpendCoinInput,
  ): Promise<EconomyOrderDTO> {
    this.assertTradingAccount(user);
    const now = new Date();
    const weekKey = getShanghaiWeekKey(now);
    const expectedMatchId = input.itemId ?? '';

    const { order, participants, duplicated } = await this.dataSource.transaction(async (manager) => {
      const orderId = input.idempotencyKey?.toLowerCase() ?? randomUUID();
      if (input.idempotencyKey) {
        // 与 tipCoin 共用订单级咨询锁，避免同一 UUID 并发跨接口扣款。
        await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `economy-order:${orderId}`,
        ]);
        const existing = await manager.findOne(EconomyOrderEntity, { where: { id: orderId } });
        if (existing) {
          if (
            existing.creatorUserId !== user.userId ||
            existing.appId !== appId ||
            existing.orderType !== 'miniapp_spend'
          ) {
            throw new ConflictException('幂等键已被其他订单占用');
          }
          if (
            existing.amount !== input.amount ||
            existing.title !== input.title ||
            existing.externalMatchId !== expectedMatchId
          ) {
            throw new ConflictException('幂等键已用于不同的消费请求');
          }
          const existingParts = await manager.find(EconomyOrderParticipantEntity, {
            where: { orderId },
          });
          return { order: existing, participants: existingParts, duplicated: true };
        }
      }

      // 工坊应用内消费为纯销毁（无对手方划转、不铸币、不计入 lifetimeEarnedCoins），
      // 仅校验应用已上架、生效版本已获批 economy.spend 且未被吊销；不沿用 P2P 赌约/打赏的 50/200 限额。
      await this.assertAppAuthorizedForEconomy(manager, appId, 'economy.spend', 'coin', false);

      await this.ledger.spendCoinsTx(
        manager,
        {
          userId: user.userId,
          amount: input.amount,
          reason: 'miniapp_spend',
          title: input.title,
          idempotencyKey: `spend:${orderId}:${user.userId}`,
          appId,
          orderId,
        },
        now,
      );

      const newOrder = manager.create(EconomyOrderEntity, {
        id: orderId,
        appId,
        orderType: 'miniapp_spend',
        externalMatchId: expectedMatchId,
        title: input.title,
        asset: 'coin',
        amount: input.amount,
        weekKey,
        status: OrderState.Settled,
        creatorUserId: user.userId,
        summary: input.title,
        acceptExpiresAt: now,
        settleExpiresAt: now,
        settledAt: now,
        createdAt: now,
        updatedAt: now,
      });
      await manager.insert(EconomyOrderEntity, newOrder);

      const participant = manager.create(EconomyOrderParticipantEntity, {
        orderId,
        userId: user.userId,
        role: OrderParticipantRole.Creator,
        stakeAmount: input.amount,
        holdId: null,
        outcome: 'loss',
        payoutDelta: -input.amount,
        acceptedAt: now,
      });
      await manager.insert(EconomyOrderParticipantEntity, participant);

      return { order: newOrder, participants: [participant], duplicated: false };
    });

    const dto = this.toOrderDTO(order, participants);
    if (!duplicated) {
      void this.hub.pushToUser(user.userId, {
        type: 'economy.order.settled',
        payload: dto,
      });
    }
    return dto;
  }

  // ── 第三方小游戏后端 S2S 全要素验签结算 ──

  async settleWagerS2S(params: {
    orderId: string;
    requestPath: string;
    appIdHeader: string;
    timestampHeader: string;
    nonceHeader: string;
    signatureHeader: string;
    rawBody: Buffer;
    body: SettleWagerS2SInput;
  }): Promise<EconomyOrderDTO> {
    const appId = params.appIdHeader.trim();
    if (!appId) {
      throw new UnauthorizedException('缺少 X-Orbit-App-Id 请求头');
    }

    const cred = await this.dataSource
      .getRepository(MiniAppCredentialEntity)
      .findOne({ where: { appId } });
    if (!cred || cred.status !== EconomyCredentialState.Active) {
      throw new UnauthorizedException('该应用尚未签发有效 S2S 凭证或已被吊销');
    }

    let plainSecret: string;
    try {
      plainSecret = openAppSecret(cred.secretSealed, this.cfg.economy.credentialMasterKey);
    } catch {
      throw new UnauthorizedException('应用凭证解密失败，请检查服务端主密钥配置');
    }

    const sigCheck = verifyS2SSignature(
      plainSecret,
      {
        method: 'POST',
        path: params.requestPath,
        appId,
        timestampMs: params.timestampHeader,
        nonce: params.nonceHeader,
        rawBody: params.rawBody,
      },
      params.signatureHeader,
    );
    if (!sigCheck.ok) {
      throw new UnauthorizedException(sigCheck.reason);
    }

    if (!this.nonceStore.consume(appId, params.nonceHeader.trim())) {
      throw new UnauthorizedException('检测到重复的 X-Orbit-Nonce，已拒绝重放请求');
    }

    return this.executeWagerSettleCore({
      orderId: params.orderId,
      expectedAppId: appId,
      expectedMatchId: params.body.matchId,
      result: params.body.result,
      winnerUserId: params.body.winnerUserId,
      summary: params.body.summary,
      allowDisputed: false,
    });
  }

  // ── 内部服务（Nakama 通用赌约房插件）核验、结算与争议挂起 ──

  /** 内部服务读取单笔托管赌约单详情（供 Nakama 建房前校验双方身份与 locked 状态）。 */
  async getWagerInternal(orderId: string): Promise<EconomyOrderDTO> {
    const order = await this.dataSource.getRepository(EconomyOrderEntity).findOne({
      where: { id: orderId },
    });
    if (!order) {
      throw new NotFoundException('托管赌约单不存在');
    }
    const participants = await this.dataSource
      .getRepository(EconomyOrderParticipantEntity)
      .find({ where: { orderId: order.id } });
    return this.toOrderDTO(order, participants);
  }

  /** 内部服务（如 Orbit FaaS 云函数权威验单）读取单笔经济订单详情。 */
  async getOrderInternal(orderId: string): Promise<EconomyOrderDTO> {
    const order = await this.dataSource.getRepository(EconomyOrderEntity).findOne({
      where: { id: orderId },
    });
    if (!order) {
      throw new NotFoundException('经济订单不存在');
    }
    const participants = await this.dataSource
      .getRepository(EconomyOrderParticipantEntity)
      .find({ where: { orderId: order.id } });
    return this.toOrderDTO(order, participants);
  }

  /** 内部服务（如 Nakama 通用赌约房插件）触发原子结算，免外部 App Secret。 */
  async settleWagerInternal(
    orderId: string,
    input: InternalSettleWagerInput,
  ): Promise<EconomyOrderDTO> {
    return this.executeWagerSettleCore({
      orderId,
      expectedAppId: input.appId,
      expectedMatchId: input.matchId,
      result: input.result,
      winnerUserId: input.winnerUserId,
      summary: input.summary,
      allowDisputed: false,
    });
  }

  /** 内部服务标记双方上报冲突，挂起该笔订单并推送双方等待经济管理员裁决。 */
  async disputeWagerInternal(
    orderId: string,
    input: InternalDisputeWagerInput,
  ): Promise<EconomyOrderDTO> {
    const now = new Date();
    const { order, participants, notifyUsers } = await this.dataSource.transaction(
      async (manager) => {
        const qb = manager
          .createQueryBuilder(EconomyOrderEntity, 'o')
          .setLock('pessimistic_write')
          .where('o.id = :id', { id: orderId });
        if (input.appId) {
          qb.andWhere('o.app_id = :appId', { appId: input.appId });
        }
        const target = await qb.getOne();
        if (!target) {
          throw new NotFoundException('托管赌约单不存在');
        }
        const parts = await manager.find(EconomyOrderParticipantEntity, {
          where: { orderId: target.id },
        });

        // 幂等：已处于争议态或已终态则直接返回
        if (
          target.status === OrderState.Disputed ||
          target.status === OrderState.Settled ||
          target.status === OrderState.Refunded
        ) {
          return { order: target, participants: parts, notifyUsers: [] as string[] };
        }
        if (target.status !== OrderState.Locked) {
          throw new ConflictException(`托管单当前状态（${target.status}）不可进入争议态`);
        }

        target.status = OrderState.Disputed;
        target.summary = input.reason.slice(0, 200);
        target.updatedAt = now;
        await manager.save(EconomyOrderEntity, target);

        return {
          order: target,
          participants: parts,
          notifyUsers: parts.map((p) => p.userId),
        };
      },
    );

    const dto = this.toOrderDTO(order, participants);
    for (const uid of notifyUsers) {
      void this.hub.pushToUser(uid, { type: 'economy.order.disputed', payload: dto });
    }
    return dto;
  }

  /** 共享的原子结算核心事务（S2S、Nakama 内部结算、经济管理员后台裁决统一走此零和事务）。 */
  private async executeWagerSettleCore(params: {
    orderId: string;
    expectedAppId?: string;
    expectedMatchId?: string;
    result: 'win' | 'draw' | 'refund';
    winnerUserId?: string;
    summary?: string;
    allowDisputed: boolean;
  }): Promise<EconomyOrderDTO> {
    const now = new Date();
    const currentWeekKey = getShanghaiWeekKey(now);

    const { order, participants, notifyUsers } = await this.dataSource.transaction(
      async (manager) => {
        const qb = manager
          .createQueryBuilder(EconomyOrderEntity, 'o')
          .setLock('pessimistic_write')
          .where('o.id = :id', { id: params.orderId });
        if (params.expectedAppId) {
          qb.andWhere('o.app_id = :appId', { appId: params.expectedAppId });
        }
        const target = await qb.getOne();

        if (!target) {
          throw new NotFoundException('托管赌约单不存在或不属于当前应用');
        }
        if (params.expectedMatchId && target.externalMatchId !== params.expectedMatchId) {
          throw new BadRequestException('结算请求 matchId 与托管单不匹配');
        }

        const parts = await manager.find(EconomyOrderParticipantEntity, {
          where: { orderId: target.id },
        });

        // 强幂等：已终态直接返回原结果
        if (target.status === OrderState.Settled || target.status === OrderState.Refunded) {
          return { order: target, participants: parts, notifyUsers: [] as string[] };
        }
        const canSettle =
          target.status === OrderState.Locked ||
          (params.allowDisputed && target.status === OrderState.Disputed);
        if (!canSettle) {
          throw new ConflictException(`托管单当前状态（${target.status}）不可结算`);
        }

        // punch_minutes 若跨周未结，强制流局退还（防跨周套利）
        const crossWeekPunch =
          target.asset === 'punch_minutes' && target.weekKey !== currentWeekKey;
        const isRefund =
          crossWeekPunch ||
          params.result === 'draw' ||
          params.result === 'refund' ||
          !params.winnerUserId;

        if (isRefund) {
          const reasonText = crossWeekPunch
            ? '跨考核周自动流局退还'
            : params.summary || '和棋/流局自动退还';
          await this.refundOrderTx(manager, target, parts, OrderState.Refunded, reasonText, now);
          return {
            order: target,
            participants: parts,
            notifyUsers: parts.map((p) => p.userId),
          };
        }

        const winnerPart = parts.find((p) => p.userId === params.winnerUserId);
        const loserPart = parts.find((p) => p.userId !== params.winnerUserId);
        if (!winnerPart || !loserPart) {
          throw new BadRequestException('胜者必须是本局已锁定的参与成员之一');
        }

        const res = await this.ledger.settleEscrowWagerTx(
          manager,
          {
            orderId: target.id,
            appId: target.appId,
            title: target.title,
            asset: target.asset,
            amount: target.amount,
            weekKey: target.weekKey,
            winnerUserId: winnerPart.userId,
            loserUserId: loserPart.userId,
            winnerHoldId: winnerPart.holdId,
            loserHoldId: loserPart.holdId,
          },
          now,
        );

        winnerPart.outcome = 'win';
        winnerPart.payoutDelta = res.winnerNetDelta;
        loserPart.outcome = 'loss';
        loserPart.payoutDelta = res.loserDelta;
        await manager.save(EconomyOrderParticipantEntity, [winnerPart, loserPart]);

        target.status = OrderState.Settled;
        target.summary = params.summary ?? '';
        target.settledAt = now;
        target.updatedAt = now;
        await manager.save(EconomyOrderEntity, target);

        return {
          order: target,
          participants: parts,
          notifyUsers: [winnerPart.userId, loserPart.userId],
        };
      },
    );

    const dto = this.toOrderDTO(order, participants);
    for (const uid of notifyUsers) {
      void this.hub.pushToUser(uid, { type: 'economy.order.settled', payload: dto });
    }
    return dto;
  }

  // ── 经济管理：密钥签发/轮换/吊销 & 仲裁退款 ──

  async issueOrRotateCredential(
    operator: AuthUser,
    appId: string,
    input: IssueCredentialInput,
  ): Promise<{
    appId: string;
    secret: string;
    secretPrefix: string;
    allowedAssets: EconomyAsset[];
    maxCoinPerOrder: number;
    maxPunchPerOrder: number;
    dailyOrderLimit: number;
    status: string;
    rotatedAt: Date;
  }> {
    const app = await this.dataSource.getRepository(MiniAppEntity).findOne({
      where: { id: appId },
    });
    if (!app) {
      throw new NotFoundException('工坊应用不存在');
    }

    const now = new Date();
    const { plain, prefix } = generateAppSecret();
    const sealed = sealAppSecret(plain, this.cfg.economy.credentialMasterKey);

    const repo = this.dataSource.getRepository(MiniAppCredentialEntity);
    const existing = await repo.findOne({ where: { appId } });

    const record = repo.create({
      appId,
      secretSealed: sealed,
      secretPrefix: prefix,
      allowedAssets: input.allowedAssets,
      maxCoinPerOrder: input.maxCoinPerOrder,
      maxPunchPerOrder: input.maxPunchPerOrder,
      dailyOrderLimit: input.dailyOrderLimit,
      status: EconomyCredentialState.Active,
      rotatedAt: now,
      createdBy: existing?.createdBy ?? operator.userId,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    await repo.save(record);

    return {
      appId,
      secret: plain, // 明文仅在签发/轮换本次响应中返回一次
      secretPrefix: prefix,
      allowedAssets: record.allowedAssets,
      maxCoinPerOrder: record.maxCoinPerOrder,
      maxPunchPerOrder: record.maxPunchPerOrder,
      dailyOrderLimit: record.dailyOrderLimit,
      status: record.status,
      rotatedAt: record.rotatedAt,
    };
  }

  async revokeCredential(appId: string): Promise<{ ok: true; appId: string; status: 'revoked' }> {
    const repo = this.dataSource.getRepository(MiniAppCredentialEntity);
    const cred = await repo.findOne({ where: { appId } });
    if (!cred) {
      throw new NotFoundException('该应用尚未签发交易凭证');
    }
    cred.status = EconomyCredentialState.Revoked;
    cred.updatedAt = new Date();
    await repo.save(cred);
    return { ok: true, appId, status: 'revoked' };
  }

  async listCredentials(): Promise<
    Array<{
      appId: string;
      secretPrefix: string;
      allowedAssets: EconomyAsset[];
      maxCoinPerOrder: number;
      maxPunchPerOrder: number;
      dailyOrderLimit: number;
      status: string;
      rotatedAt: Date;
    }>
  > {
    const rows = await this.dataSource
      .getRepository(MiniAppCredentialEntity)
      .find({ order: { updatedAt: 'DESC' } });
    return rows.map((r) => ({
      appId: r.appId,
      secretPrefix: r.secretPrefix,
      allowedAssets: r.allowedAssets,
      maxCoinPerOrder: r.maxCoinPerOrder,
      maxPunchPerOrder: r.maxPunchPerOrder,
      dailyOrderLimit: r.dailyOrderLimit,
      status: r.status,
      rotatedAt: r.rotatedAt,
    }));
  }

  /** 经济管理员查看全部处于争议挂起（disputed）状态的托管赌约单，便于后台仲裁。 */
  async listDisputedOrders(limit = 50): Promise<EconomyOrderDTO[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const orderRows = await this.dataSource.getRepository(EconomyOrderEntity).find({
      where: { status: OrderState.Disputed },
      order: { updatedAt: 'DESC' },
      take: safeLimit,
    });
    if (orderRows.length === 0) return [];
    const orderIds = orderRows.map((o) => o.id);
    const allParts = await this.dataSource
      .getRepository(EconomyOrderParticipantEntity)
      .createQueryBuilder('p')
      .where('p.order_id IN (:...ids)', { ids: orderIds })
      .getMany();
    const byOrder = new Map<string, EconomyOrderParticipantEntity[]>();
    for (const p of allParts) {
      const list = byOrder.get(p.orderId) ?? [];
      list.push(p);
      byOrder.set(p.orderId, list);
    }
    return orderRows.map((o) => this.toOrderDTO(o, byOrder.get(o.id) ?? []));
  }

  /** 经济管理员仲裁锁定或争议订单（可判某方胜、平局或流局退款）。 */
  async adminResolveOrder(
    operator: AuthUser,
    orderId: string,
    input: AdminResolveOrderInput,
  ): Promise<EconomyOrderDTO> {
    const actor = operator.displayName || operator.username || operator.userId;
    const summary = input.note?.trim()
      ? `经济管理员仲裁（${actor}）：${input.note.trim()}`
      : `经济管理员仲裁（${actor}）`;
    return this.executeWagerSettleCore({
      orderId,
      result: input.result,
      winnerUserId: input.winnerUserId,
      summary,
      allowDisputed: true,
    });
  }

  /** 经济管理员强制仲裁流局退款（处理小游戏服务端宕机、争议或恶意判负等异常订单）。 */
  async adminForceRefund(orderId: string, note: string): Promise<EconomyOrderDTO> {
    const now = new Date();
    const { order, participants } = await this.dataSource.transaction(async (manager) => {
      const target = await manager
        .createQueryBuilder(EconomyOrderEntity, 'o')
        .setLock('pessimistic_write')
        .where('o.id = :id', { id: orderId })
        .getOne();

      if (!target) {
        throw new NotFoundException('订单不存在');
      }
      if (
        target.status !== OrderState.PendingAccept &&
        target.status !== OrderState.Locked &&
        target.status !== OrderState.Disputed
      ) {
        throw new ConflictException(`订单当前状态为 ${target.status}，无法强制解冻`);
      }

      const parts = await manager.find(EconomyOrderParticipantEntity, {
        where: { orderId: target.id },
      });
      await this.refundOrderTx(
        manager,
        target,
        parts,
        OrderState.Refunded,
        note.trim() || '经济管理员仲裁流局退款',
        now,
      );
      return { order: target, participants: parts };
    });

    const dto = this.toOrderDTO(order, participants);
    for (const p of participants) {
      void this.hub.pushToUser(p.userId, { type: 'economy.order.settled', payload: dto });
    }
    return dto;
  }

  /** 成员查看自己参与的托管单与交易单列表。 */
  async listUserOrders(userId: string, limit = 50): Promise<EconomyOrderDTO[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const orderRows = await this.dataSource
      .getRepository(EconomyOrderEntity)
      .createQueryBuilder('o')
      .innerJoin(
        EconomyOrderParticipantEntity,
        'p',
        'p.order_id = o.id AND p.user_id = :userId',
        { userId },
      )
      .orderBy('o.created_at', 'DESC')
      .take(safeLimit)
      .getMany();

    if (orderRows.length === 0) return [];

    const orderIds = orderRows.map((o) => o.id);
    const allParts = await this.dataSource
      .getRepository(EconomyOrderParticipantEntity)
      .createQueryBuilder('p')
      .where('p.order_id IN (:...ids)', { ids: orderIds })
      .getMany();

    const byOrder = new Map<string, EconomyOrderParticipantEntity[]>();
    for (const p of allParts) {
      const list = byOrder.get(p.orderId) ?? [];
      list.push(p);
      byOrder.set(p.orderId, list);
    }

    return orderRows.map((o) => this.toOrderDTO(o, byOrder.get(o.id) ?? []));
  }

  /**
   * 定时扫描并回收所有超时未应战（pending_accept）、超时未结算（locked）以及跨周未结的 punch_minutes 订单，
   * 彻底消除冻结资金永久卡死风险。
   */
  async reapExpiredOrders(): Promise<number> {
    const now = new Date();
    const currentWeekKey = getShanghaiWeekKey(now);

    const candidates = await this.dataSource
      .getRepository(EconomyOrderEntity)
      .createQueryBuilder('o')
      .where(
        `(o.status = 'pending_accept' AND o.accept_expires_at <= :now)
         OR (o.status = 'locked' AND o.settle_expires_at IS NOT NULL AND o.settle_expires_at <= :now)
         OR (o.status IN ('pending_accept', 'locked') AND o.asset = 'punch_minutes' AND o.week_key <> :weekKey)`,
        { now, weekKey: currentWeekKey },
      )
      .take(50)
      .getMany();

    let reaped = 0;
    for (const cand of candidates) {
      try {
        await this.dataSource.transaction(async (manager) => {
          const target = await manager
            .createQueryBuilder(EconomyOrderEntity, 'o')
            .setLock('pessimistic_write')
            .where('o.id = :id', { id: cand.id })
            .getOne();

          if (!target || (target.status !== OrderState.PendingAccept && target.status !== OrderState.Locked)) {
            return;
          }
          // 持行锁后按最新状态复检过期或跨周条件，防止扫描与加锁窗口内刚被应战进入 locked 的订单被误回收
          const crossWeekPunch =
            target.asset === 'punch_minutes' && target.weekKey !== currentWeekKey;
          const isStillExpired =
            crossWeekPunch ||
            (target.status === OrderState.PendingAccept && target.acceptExpiresAt <= now) ||
            (target.status === OrderState.Locked &&
              target.settleExpiresAt !== null &&
              target.settleExpiresAt <= now);
          if (!isStillExpired) {
            return;
          }
          const parts = await manager.find(EconomyOrderParticipantEntity, {
            where: { orderId: target.id },
          });
          const reason =
            target.status === OrderState.PendingAccept
              ? '超时未应战自动解冻退还'
              : '对局超时未收到裁判结算，自动流局退还';
          await this.refundOrderTx(manager, target, parts, OrderState.Expired, reason, now);
          reaped += 1;
        });
      } catch (err) {
        this.logger.warn(
          `自动回收超时托管单 ${cand.id} 失败: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return reaped;
  }

  private async refundOrderTx(
    manager: EntityManager,
    order: EconomyOrderEntity,
    parts: EconomyOrderParticipantEntity[],
    nextStatus: OrderState.Cancelled | OrderState.Refunded | OrderState.Expired,
    summary: string,
    now: Date,
  ): Promise<void> {
    const sortedParts = [...parts].sort((a, b) => a.userId.localeCompare(b.userId));
    for (const p of sortedParts) {
      if (p.holdId) {
        await this.ledger.releaseHoldTx(manager, p.holdId, now);
      }
      p.outcome = 'refund';
      p.payoutDelta = 0;
      await manager.save(EconomyOrderParticipantEntity, p);
    }

    order.status = nextStatus;
    order.summary = summary;
    order.settledAt = now;
    order.updatedAt = now;
    await manager.save(EconomyOrderEntity, order);
  }

  private toOrderDTO(
    order: EconomyOrderEntity,
    participants: EconomyOrderParticipantEntity[],
  ): EconomyOrderDTO {
    const opponent = participants.find((p) => p.role === OrderParticipantRole.Opponent || p.role === OrderParticipantRole.Recipient);
    const winner = participants.find((p) => p.outcome === 'win');
    const loser = participants.find((p) => p.outcome === 'loss');

    return {
      orderId: order.id,
      appId: order.appId,
      orderType: order.orderType,
      matchId: order.externalMatchId,
      title: order.title,
      asset: order.asset,
      amount: order.amount,
      weekKey: order.weekKey,
      status: order.status,
      creatorUserId: order.creatorUserId,
      opponentUserId: opponent?.userId,
      winnerUserId: winner?.userId,
      loserUserId: loser?.userId,
      summary: order.summary || undefined,
      acceptExpiresAt: order.acceptExpiresAt.getTime(),
      settleExpiresAt: order.settleExpiresAt?.getTime(),
      settledAt: order.settledAt?.getTime(),
      createdAt: order.createdAt.getTime(),
      participants: participants.map((p) => ({
        userId: p.userId,
        role: p.role,
        stakeAmount: p.stakeAmount,
        outcome: p.outcome,
        payoutDelta: p.payoutDelta,
        acceptedAt: p.acceptedAt?.toISOString(),
      })),
    };
  }
}
