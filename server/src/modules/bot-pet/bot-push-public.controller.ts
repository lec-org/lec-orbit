import { isIP } from 'node:net';
import { Body, Controller, Headers, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { BotPetService } from './bot-pet.service.js';

export interface BotPushRequestLike {
  headers?: Record<string, string | string[] | undefined>;
  ip?: string;
  socket?: { remoteAddress?: string };
}

/** 从反向代理头（x-forwarded-for 首个合法 IP）或直连 socket 提取客户端 IP，供匿名限流使用。 */
export function extractBotPushClientIp(req?: BotPushRequestLike): string {
  const xff = req?.headers?.['x-forwarded-for'];
  const rawXff = Array.isArray(xff) ? xff[0] : xff;
  if (rawXff) {
    for (const segment of rawXff.split(',')) {
      const candidate = segment.trim().replace(/^::ffff:/i, '');
      if (isIP(candidate)) return candidate;
    }
  }
  const direct = (req?.ip ?? req?.socket?.remoteAddress ?? '').trim().replace(/^::ffff:/i, '');
  return isIP(direct) ? direct : 'unknown';
}

@Controller('api/v1/bot')
export class BotPushPublicController {
  constructor(private readonly service: BotPetService) {}

  @Post('push')
  @HttpCode(HttpStatus.CREATED)
  push(
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-orbit-bot-token') token: string | undefined,
    @Body() body: unknown,
    @Req() req?: BotPushRequestLike,
  ) {
    const bearer = /^Bearer +(.+)$/i.exec(authorization ?? '');
    return this.service.pushWithBotToken(
      bearer?.[1] ?? token ?? '',
      body,
      extractBotPushClientIp(req),
    );
  }
}
