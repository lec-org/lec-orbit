import { Body, Controller, Headers, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { BotPetService } from './bot-pet.service.js';

@Controller('api/v1/bot')
export class BotPushPublicController {
  constructor(private readonly service: BotPetService) {}

  @Post('push')
  @HttpCode(HttpStatus.CREATED)
  push(
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-orbit-bot-token') token: string | undefined,
    @Body() body: unknown,
  ) {
    const bearer = /^Bearer +(.+)$/i.exec(authorization ?? '');
    return this.service.pushWithBotToken(bearer?.[1] ?? token ?? '', body);
  }
}
