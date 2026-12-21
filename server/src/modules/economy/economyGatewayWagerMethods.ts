import { EconomyCredentialState, OrderParticipantRole, OrderState, PunchMemberState } from '../../common/business-enums.js';
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, GoneException, Inject, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { APP_CONFIG } from '../../config/env.config.js';
import type { AppConfig } from '../../config/env.config.js';
import { generateAppSecret, openAppSecret, sealAppSecret } from '../../common/utils/crypto-secret.js';
import { InMemoryNonceStore, verifyS2SSignature } from '../../common/utils/hmac.js';
import { getShanghaiDayBounds, getShanghaiWeekKey } from '../../common/utils/week-key.js';
import { isTestAccountIdentity } from '../auth/auth.service.js';
import { PunchUserEntity } from '../punch/entities/punch-core.entities.js';
import { OrbitMemberEntity } from '../roster/entities/orbit-member.entity.js';
import { hasPermission, OrbitPermission } from '../auth/auth.types.js';
import type { AuthUser } from '../auth/auth.types.js';
import { MiniAppEntity } from '../miniapps/entities/mini-app.entity.js';
import { MiniAppVersionEntity } from '../miniapps/entities/mini-app-version.entity.js';
import { RealtimeHub } from '../realtime/realtime.hub.js';
import type { EconomyAsset } from './entities/economy-hold.entity.js';
import { MiniAppCredentialEntity } from './entities/mini-app-credential.entity.js';
import { EconomyOrderEntity } from './entities/economy-order.entity.js';
import { EconomyOrderParticipantEntity } from './entities/economy-order-participant.entity.js';
import { EconomyLedgerService } from './economy-ledger.service.js';
import { evaluateParticipantRisk } from './economy.types.js';
import type { AdminResolveOrderInput, CreateWagerInput, EconomyOrderDTO, InternalDisputeWagerInput, InternalSettleWagerInput, IssueCredentialInput, SettleWagerS2SInput, SpendCoinInput, TipCoinInput } from './economy.types.js';
import type { EconomyGatewayService } from './economy-gateway.service.js';

export async function economyGatewayService_acceptWager(this: EconomyGatewayService, user: AuthUser, appId: string, orderId: string): Promise<EconomyOrderDTO> {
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

export async function economyGatewayService_createWager(this: EconomyGatewayService, user: AuthUser, appId: string, input: CreateWagerInput): Promise<EconomyOrderDTO> {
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

export async function economyGatewayService_executeWagerSettleCore(this: EconomyGatewayService, params: {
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
