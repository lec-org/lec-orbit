import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EconomyAccountEntity } from './entities/economy-account.entity.js';
import { EconomyHoldEntity } from './entities/economy-hold.entity.js';
import { EconomyLedgerEntryEntity } from './entities/economy-ledger-entry.entity.js';
import { MiniAppCredentialEntity } from './entities/mini-app-credential.entity.js';
import { EconomyOrderEntity } from './entities/economy-order.entity.js';
import { EconomyOrderParticipantEntity } from './entities/economy-order-participant.entity.js';
import { EconomyLedgerService } from './economy-ledger.service.js';
import { EconomyGatewayService } from './economy-gateway.service.js';

/**
 * Economy 领域服务内核：只提供账本/订单能力，不挂载任何 HTTP 控制器。
 * Core（Punch/BotPet）与 Workshop（工坊/云函数/经济接口）按需引入，
 * HTTP 路由仅在 Workshop 的 EconomyModule 中暴露。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      EconomyAccountEntity,
      EconomyHoldEntity,
      EconomyLedgerEntryEntity,
      MiniAppCredentialEntity,
      EconomyOrderEntity,
      EconomyOrderParticipantEntity,
    ]),
  ],
  providers: [EconomyLedgerService, EconomyGatewayService],
  exports: [EconomyLedgerService, EconomyGatewayService],
})
export class EconomyCoreModule {}
