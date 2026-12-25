import { Module } from '@nestjs/common';
import { PlatformModule } from './platform.module.js';
import { EconomyModule } from './modules/economy/economy.module.js';
import { FunctionsModule } from './modules/functions/functions.module.js';
import { MiniAppsModule } from './modules/miniapps/miniapps.module.js';
import { NakamaModule } from './modules/nakama/nakama.module.js';
import { NotificationsCoreModule } from './modules/notifications/notifications-core.module.js';
import { RosterCoreModule } from './modules/roster/roster-core.module.js';

/**
 * Workshop 进程：工坊小程序、云函数 FaaS、虚拟经济 HTTP 与 Nakama 联机。
 * 只引入共享领域内核与平台基础设施，不挂载 Punch / Capsule / 通知等 Core 路由。
 */
@Module({
  imports: [
    PlatformModule,
    RosterCoreModule,
    NotificationsCoreModule,
    EconomyModule,
    FunctionsModule,
    MiniAppsModule,
    NakamaModule,
  ],
})
export class WorkshopAppModule {}
