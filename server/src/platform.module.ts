import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AppConfigModule } from './config/app-config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { StorageModule } from './modules/storage/storage.module.js';
import { RealtimeModule } from './modules/realtime/realtime.module.js';
import { HealthController } from './modules/health/health.controller.js';

/**
 * Core 与 Workshop 进程共享的最小平台基础设施：
 * 配置、数据库、认证守卫、对象存储、实时推送与健康检查。
 * 不包含任何业务模块，防止两套业务边界在这里重新耦合。
 */
@Module({
  imports: [
    AppConfigModule,
    ScheduleModule.forRoot(),
    DatabaseModule,
    AuthModule,
    StorageModule,
    RealtimeModule,
  ],
  controllers: [HealthController],
})
export class PlatformModule {}
