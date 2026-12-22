import { Module } from '@nestjs/common';
import { NotificationsCoreModule } from './notifications-core.module.js';
import { NotificationsController } from './notifications.controller.js';
import { InternalEventsController } from './internal-events.controller.js';

@Module({
  imports: [NotificationsCoreModule],
  controllers: [NotificationsController, InternalEventsController],
})
export class NotificationsModule {}
