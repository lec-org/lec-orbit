import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { EconomyCoreModule } from '../economy/economy-core.module.js';
import { EconomyAccountEntity } from '../economy/entities/economy-account.entity.js';
import { NotificationsCoreModule } from '../notifications/notifications-core.module.js';
import { BotPetController } from './bot-pet.controller.js';
import { BotPetService } from './bot-pet.service.js';
import { BotPushPublicController } from './bot-push-public.controller.js';
import { UserBotTokenEntity } from './entities/user-bot-token.entity.js';
import { UserPetProfileEntity } from './entities/user-pet-profile.entity.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([UserBotTokenEntity, UserPetProfileEntity, EconomyAccountEntity]),
    NotificationsCoreModule,
    EconomyCoreModule,
    AuthModule,
  ],
  controllers: [BotPetController, BotPushPublicController],
  providers: [BotPetService],
})
export class BotPetModule {}
