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

export async function economyGatewayService_tipCoin(this: EconomyGatewayService, user: AuthUser, appId: string, input: TipCoinInput, viaMiniApp: boolean): Promise<EconomyOrderDTO> {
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

export async function economyGatewayService_spendCoin(this: EconomyGatewayService, user: AuthUser, appId: string, input: SpendCoinInput): Promise<EconomyOrderDTO> {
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
