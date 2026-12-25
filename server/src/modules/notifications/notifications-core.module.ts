import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NotificationEntity } from './entities/notification.entity.js';
import { NotificationReadEntity } from './entities/notification-read.entity.js';
import { DocBridgeService } from './docbridge.service.js';
import { NotificationsService } from './notifications.service.js';

/** Notifications 领域服务内核（无 HTTP 控制器），供 Core 与 Workshop 共享。 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([NotificationEntity, NotificationReadEntity])],
  providers: [DocBridgeService, NotificationsService],
  exports: [NotificationsService, DocBridgeService],
})
export class NotificationsCoreModule {}
