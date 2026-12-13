import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CapsuleAdminController } from './capsule-admin.controller.js';
import { CapsulePublicController } from './capsule-public.controller.js';
import { CapsuleRegistryService } from './capsule-registry.service.js';
import { CapsuleStorageService } from './capsule-storage.service.js';
import { CapsuleChannelEntity } from './entities/capsule-channel.entity.js';
import { CapsuleReleaseEntity } from './entities/capsule-release.entity.js';

@Module({
  imports: [TypeOrmModule.forFeature([CapsuleChannelEntity, CapsuleReleaseEntity])],
  controllers: [CapsulePublicController, CapsuleAdminController],
  providers: [CapsuleRegistryService, CapsuleStorageService],
})
export class CapsulesModule {}
