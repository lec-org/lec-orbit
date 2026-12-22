import { Module } from '@nestjs/common';
import { CoreAppModule } from './core-app.module.js';
import { WorkshopAppModule } from './workshop-app.module.js';

/**
 * 兼容单进程部署的组合模块（ORBIT_SERVER_ROLE=all）。
 * 需要进程隔离时分别使用 CoreAppModule / WorkshopAppModule。
 */
@Module({
  imports: [CoreAppModule, WorkshopAppModule],
})
export class AppModule {}
