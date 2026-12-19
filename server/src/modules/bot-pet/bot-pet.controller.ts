import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { SsoAuthGuard } from '../../common/guards/sso-auth.guard.js';
import type { AuthUser } from '../auth/auth.types.js';
import { BotPetService } from './bot-pet.service.js';

@Controller('api/v1/bot')
@UseGuards(SsoAuthGuard)
export class BotPetController {
  constructor(private readonly service: BotPetService) {}

  @Get('tokens')
  list(@CurrentUser() user: AuthUser) {
    return this.service.listTokens(user.userId);
  }

  @Post('tokens')
  create(@CurrentUser() user: AuthUser, @Body('name') name: string) {
    return this.service.createToken(user.userId, name);
  }

  @Delete('tokens/:id')
  revoke(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.revokeToken(user.userId, id);
  }

  @Post('tokens/:id/test')
  test(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.sendTestPush(user, id);
  }

  @Get('pet/profile')
  profile(@CurrentUser() user: AuthUser) {
    return this.service.getPetProfile(user.userId);
  }

  @Post('pet/feed')
  feed(@CurrentUser() user: AuthUser, @Body() input: Parameters<BotPetService['feedPet']>[1]) {
    return this.service.feedPet(user, input);
  }

  @Post('pet/feed/confirmed')
  feedConfirmed(@CurrentUser() user: AuthUser, @Body() input: Parameters<BotPetService['feedConfirmedPet']>[1]) {
    return this.service.feedConfirmedPet(user, input);
  }
}
