import { Module } from '@nestjs/common';
import { PlatformModule } from './platform.module.js';
import { AnnouncementsModule } from './modules/announcements/announcements.module.js';
import { BotPetModule } from './modules/bot-pet/bot-pet.module.js';
import { StudioCalendarModule } from './modules/calendar/studio-calendar.module.js';
import { CapsulesModule } from './modules/capsules/capsules.module.js';
import { MailModule } from './modules/mail/mail.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { PunchModule } from './modules/punch/punch.module.js';
import { RosterModule } from './modules/roster/roster.module.js';

/**
 * Core 进程：认证、打卡、胶囊、通知、公告、日历、邮件与机器人。
 * 禁止引入 Workshop 的 MiniApps / Functions / Nakama / Economy HTTP 模块。
 */
@Module({
  imports: [
    PlatformModule,
    CapsulesModule,
    RosterModule,
    NotificationsModule,
    AnnouncementsModule,
    StudioCalendarModule,
    PunchModule,
    MailModule,
    BotPetModule,
  ],
})
export class CoreAppModule {}
