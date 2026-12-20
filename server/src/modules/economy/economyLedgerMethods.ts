import { HoldState } from '../../common/business-enums.js';
/**
 * 底层资产账本服务（唯一真相源 · PostgreSQL 事务 + 字典序行锁 + 零和校验）：
 * - 负责 economy_accounts / economy_holds / economy_ledger_entries 的强一致写入；
 * - 任何涉及多人的写事务均按 userId 字典序升序加 SELECT ... FOR UPDATE 行锁，彻底防死锁；
 * - 严禁向工坊外部接口暴露铸币方法，mintCoins 仅限内部服务总线与队长发奖使用。
 */
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { getShanghaiDayBounds, getShanghaiWeekKey } from '../../common/utils/week-key.js';
import { EconomyAccountEntity } from './entities/economy-account.entity.js';
import { EconomyHoldEntity, type EconomyAsset } from './entities/economy-hold.entity.js';
import {
  EconomyLedgerEntryEntity,
  type EconomyLedgerReason,
} from './entities/economy-ledger-entry.entity.js';
import {
  assertZeroSumInvariant,
  computeBurnAndNetPayout,
  type InternalMintInput,
  type InternalSpendInput,
  type WalletSummaryDTO,
} from './economy.types.js';
import type { EconomyLedgerService } from './economy-ledger.service.js';


export async function economyLedgerService_settleEscrowWagerTx(this: EconomyLedgerService, manager: EntityManager, input: {
      orderId: string;
      appId: string;
      title: string;
      asset: EconomyAsset;
      amount: number;
      weekKey: string;
      winnerUserId: string;
      loserUserId: string;
      winnerHoldId: string | null;
      loserHoldId: string | null;
    }, now: Date): Promise<{ txGroupId: string; winnerNetDelta: number; loserDelta: number; burnAmount: number }> {
    const { netWin, burnAmount } = computeBurnAndNetPayout(
      input.asset,
      input.amount,
      this.cfg.economy.burnRateBps,
    );

    const legs = [
      { userId: input.winnerUserId, delta: netWin },
      { userId: input.loserUserId, delta: -input.amount },
    ];
    // 数学硬校验：确保绝不凭空增发任何币或时长
    assertZeroSumInvariant(legs, burnAmount);

    // 字典序加锁双方账户，杜绝死锁
    const accounts = await this.lockAccountsTx(
      manager,
      [input.winnerUserId, input.loserUserId],
      now,
    );

    // 按 holdId 排序锁定双方冻结单
    const holdIds = [input.winnerHoldId, input.loserHoldId]
      .filter((id): id is string => Boolean(id))
      .sort();
    const holds = holdIds.length
      ? await manager
          .createQueryBuilder(EconomyHoldEntity, 'h')
          .setLock('pessimistic_write')
          .where('h.hold_id IN (:...ids)', { ids: holdIds })
          .orderBy('h.hold_id', 'ASC')
          .getMany()
      : [];

    for (const hold of holds) {
      if (hold.status !== HoldState.Active) {
        throw new ConflictException('冻结单状态异常，无法重复结算');
      }
      hold.status = HoldState.Captured;
      hold.updatedAt = now;
      await manager.save(EconomyHoldEntity, hold);
    }

    if (input.asset === 'coin') {
      const winnerAcc = accounts.get(input.winnerUserId)!;
      const loserAcc = accounts.get(input.loserUserId)!;
      winnerAcc.frozenCoins = Math.max(0, winnerAcc.frozenCoins - input.amount);
      loserAcc.frozenCoins = Math.max(0, loserAcc.frozenCoins - input.amount);
      // 赢家拿回自己解冻的本金 + 赢得的净筹码
      winnerAcc.coinBalance += input.amount + netWin;
      winnerAcc.updatedAt = now;
      loserAcc.updatedAt = now;
      await manager.save(EconomyAccountEntity, [winnerAcc, loserAcc]);
    }

    const txGroupId = randomUUID();
    const entries: EconomyLedgerEntryEntity[] = [
      manager.create(EconomyLedgerEntryEntity, {
        entryId: randomUUID(),
        txGroupId,
        orderId: input.orderId,
        appId: input.appId,
        userId: input.winnerUserId,
        counterpartyUserId: input.loserUserId,
        asset: input.asset,
        delta: netWin,
        countsTowardLifetime: false, // P2P 赌约互赢绝不虚增累计荣誉值
        weekKey: input.weekKey,
        reason: 'wager_win',
        title: input.title,
        idempotencyKey: `settle:${input.orderId}:${input.winnerUserId}:win`,
        createdAt: now,
      }),
      manager.create(EconomyLedgerEntryEntity, {
        entryId: randomUUID(),
        txGroupId,
        orderId: input.orderId,
        appId: input.appId,
        userId: input.loserUserId,
        counterpartyUserId: input.winnerUserId,
        asset: input.asset,
        delta: -input.amount,
        countsTowardLifetime: false,
        weekKey: input.weekKey,
        reason: 'wager_loss',
        title: input.title,
        idempotencyKey: `settle:${input.orderId}:${input.loserUserId}:loss`,
        createdAt: now,
      }),
    ];

    if (burnAmount > 0) {
      entries.push(
        manager.create(EconomyLedgerEntryEntity, {
          entryId: randomUUID(),
          txGroupId,
          orderId: input.orderId,
          appId: input.appId,
          userId: '__burn_sink__',
          counterpartyUserId: input.winnerUserId,
          asset: 'coin',
          delta: burnAmount,
          countsTowardLifetime: false,
          weekKey: input.weekKey,
          reason: 'burn_fee',
          title: `燃烧税：${input.title}`,
          idempotencyKey: `settle:${input.orderId}:burn`,
          createdAt: now,
        }),
      );
    }

    await manager.save(EconomyLedgerEntryEntity, entries);

    return {
      txGroupId,
      winnerNetDelta: netWin,
      loserDelta: -input.amount,
      burnAmount,
    };
  }
