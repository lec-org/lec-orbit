import { Module } from '@nestjs/common';
import { EconomyLedgerService } from './economy-ledger.service.js';
import { EconomyGatewayService } from './economy-gateway.service.js';
import { EconomyReaperService } from './economy-reaper.service.js';
import { EconomyCoreModule } from './economy-core.module.js';
import { EconomyController } from './economy.controller.js';
import { EconomyAdminController } from './economy-admin.controller.js';
import { EconomyS2SController } from './economy-s2s.controller.js';
import { EconomyInternalController } from './economy-internal.controller.js';

/** Workshop 侧 Economy HTTP 模块：复用 EconomyCoreModule 服务并单独运行超时回收调度器。 */
@Module({
  imports: [EconomyCoreModule],
  controllers: [
    EconomyController,
    EconomyAdminController,
    EconomyS2SController,
    EconomyInternalController,
  ],
  providers: [EconomyReaperService],
  exports: [EconomyLedgerService, EconomyGatewayService],
})
export class EconomyModule {}
