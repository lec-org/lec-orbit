import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { RequireActionPermissions, RequirePermissions } from '../../common/decorators/require-permissions.decorator.js';
import { PermissionsGuard } from '../../common/guards/permissions.guard.js';
import { SsoAuthGuard } from '../../common/guards/sso-auth.guard.js';
import { PlatformPermission, type AuthUser } from '../auth/auth.types.js';
import { CapsuleRegistryService, releasePermissions } from './capsule-registry.service.js';

@Controller('api/capsules/v1/admin')
@UseGuards(SsoAuthGuard, PermissionsGuard)
export class CapsuleAdminController {
  constructor(private readonly registry: CapsuleRegistryService) {}

  @Get('channels')
  @RequirePermissions(PlatformPermission.CapsuleRead)
  channels() {
    return this.registry.listChannels();
  }

  @Get('channels/:channel/releases')
  @RequirePermissions(PlatformPermission.CapsuleRead)
  releases(@Param('channel') channel: string, @Query('limit') limit = '20', @Query('offset') offset = '0') {
    return this.registry.listReleases(channel, Number(limit), Number(offset));
  }

  @Post('channels/:channel/releases')
  @RequireActionPermissions(releasePermissions)
  submit(@Param('channel') channel: string, @Body() dto: unknown, @CurrentUser() user: AuthUser) {
    return this.registry.submitRelease(channel, dto, user);
  }
}
