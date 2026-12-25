/**
 * 乐程 Orbit 统一核心服务端入口（NestJS 12 + @nestjs/platform-node 官方原生 HTTP 底层 + TypeORM + PostgreSQL）。
 * 同时兼容 Bun 1.3+ 与 Node.js 22+ 运行时。
 */
import 'reflect-metadata';
import type { Server } from 'node:http';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { NestFactory } from '@nestjs/core';
import { NodeAdapter, type NestNodeApplication } from '@nestjs/platform-node';
import { AppModule } from './app.module.js';
import { CoreAppModule } from './core-app.module.js';
import { WorkshopAppModule } from './workshop-app.module.js';
import { APP_CONFIG, type AppConfig } from './config/env.config.js';
import { resolveServerRole } from './config/server-role.js';
import { OrbitHttpExceptionFilter } from './common/filters/http-exception.filter.js';
import { RealtimeHub } from './modules/realtime/realtime.hub.js';
import { registerLedgerEntryBodyParser } from './modules/punch/punch-ledger-body.js';

const NodeHttpServerSchema = z.custom<Server>((value) => {
  const record = z.record(z.string(), z.unknown()).safeParse(value);
  return record.success && typeof record.data.on === 'function';
}, { message: 'Nest 未返回有效的 Node HTTP Server' });

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const role = resolveServerRole();
  const rootModule = role === 'core'
    ? CoreAppModule
    : role === 'workshop'
      ? WorkshopAppModule
      : AppModule;
  const app = await NestFactory.create<NestNodeApplication>(rootModule, new NodeAdapter(), {
    rawBody: true,
  });

  app.enableCors({
    origin: true,
    credentials: true,
    allowedHeaders: [
      'Authorization',
      'Content-Type',
      'Accept',
      'X-Orbit-Service-Token',
      'X-Orbit-Internal-Token',
      'X-Orbit-Bot-Token',
      'X-Orbit-App-Id',
      'X-Orbit-Timestamp',
      'X-Orbit-Nonce',
      'X-Orbit-Signature',
    ],
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });

  registerLedgerEntryBodyParser(app);
  app.useGlobalFilters(new OrbitHttpExceptionFilter());
  app.enableShutdownHooks();

  const cfg = app.get<AppConfig>(APP_CONFIG);
  const hub = app.get(RealtimeHub);

  await app.listen(cfg.port, '0.0.0.0');
  const httpServer = NodeHttpServerSchema.parse(app.getHttpServer());
  hub.attachToHttpServer(httpServer);

  logger.log(
    `lec-orbit-server (NestJS 12 / @nestjs/platform-node) 已监听 :${cfg.port} | role=${role} | runtime=${typeof Bun !== 'undefined' ? `bun-${Bun.version}` : `node-${process.version}`}`,
  );
}

bootstrap().catch((err) => {
  console.error('[bootstrap] 服务启动失败:', err);
  process.exit(1);
});
