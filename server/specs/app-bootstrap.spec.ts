import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Body, Controller, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NodeAdapter, type NestNodeApplication } from '@nestjs/platform-node';
import { OrbitHttpExceptionFilter } from '../src/common/filters/http-exception.filter.js';
import { HealthController } from '../src/modules/health/health.controller.js';
import { EconomyS2SController } from '../src/modules/economy/economy-s2s.controller.js';
import { EconomyGatewayService } from '../src/modules/economy/economy-gateway.service.js';

import { registerLedgerEntryBodyParser } from '../src/modules/punch/punch-ledger-body.js';

describe('NestJS 12 (@nestjs/platform-node) HTTP 与 rawBody 冒烟测试', () => {
  let app: NestNodeApplication;
  let baseUrl = '';
  let capturedRawBody: Buffer | undefined;

  @Controller()
  class BodyLimitSmokeController {
    @Post(['team-ledger/admin/entries', 'api/v1/apps/import-github', 'body-limit-smoke'])
    echo(@Body() body: { proofFileBase64: string }) {
      return { length: body.proofFileBase64.length };
    }
  }

  @Module({
    controllers: [HealthController, EconomyS2SController, BodyLimitSmokeController],
    providers: [
      {
        provide: EconomyGatewayService,
        useValue: {
          settleWagerS2S: async (params: { rawBody: Buffer; orderId: string }) => {
            capturedRawBody = params.rawBody;
            return { orderId: params.orderId, status: 'settled' };
          },
        },
      },
    ],
  })
  class SmokeModule {}

  beforeAll(async () => {
    app = await NestFactory.create<NestNodeApplication>(SmokeModule, new NodeAdapter(), {
      rawBody: true,
      logger: ['error'],
    });
    registerLedgerEntryBodyParser(app);
    app.useGlobalFilters(new OrbitHttpExceptionFilter());
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('GET /healthz 返回 200 与服务状态', async () => {
    const resp = await fetch(`${baseUrl}/healthz`);
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { status: string; service: string };
    expect(body.status).toBe('ok');
    expect(body.service).toBe('lec-orbit-server');
  });

  it('S2S 回调能精确捕获原始 rawBody 字节并校验非法 UUID 返回 400 { error, message }', async () => {
    const badResp = await fetch(`${baseUrl}/api/miniapps/economy/orders/not-a-uuid/settle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ matchId: 'm1', result: 'draw' }),
    });
    expect(badResp.status).toBe(400);
    const badJson = (await badResp.json()) as { error: string; message: string; statusCode: number };
    expect(badJson.error).toContain('无效的订单 ID');
    expect(badJson.message).toContain('无效的订单 ID');
    expect(badJson.statusCode).toBe(400);

    const rawStr = '{"matchId":"m1",  "result":"draw"}';
    const okResp = await fetch(
      `${baseUrl}/api/miniapps/economy/orders/11111111-1111-4111-8111-111111111111/settle`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Orbit-App-Id': 'lec-xiangqi',
          'X-Orbit-Timestamp': String(Date.now()),
          'X-Orbit-Nonce': 'nonce-smoke-001',
          'X-Orbit-Signature': 'sha256=' + '0'.repeat(64),
        },
        body: rawStr,
      },
    );
    expect(okResp.status).toBe(200);
    expect(capturedRawBody?.toString('utf8')).toBe(rawStr);
  });

  it('允许账本端点接收 2 MiB 凭证编码，保持其他 JSON 请求体和账本自身上限', async () => {
    const body = JSON.stringify({ proofFileBase64: Buffer.alloc(2 * 1024 * 1024).toString('base64') });
    const post = (path: string, data: string) => fetch(`${baseUrl}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: data,
    });
    const ledger = await post('/team-ledger/admin/entries', body);
    expect(ledger.status).toBe(201);
    expect(await ledger.json()).toEqual({ length: Math.ceil(2 * 1024 * 1024 / 3) * 4 });
    const other = await post('/body-limit-smoke', body);
    expect(other.status).toBe(413);
    await other.text();
    const oversized = await post('/team-ledger/admin/entries', JSON.stringify({ proofFileBase64: 'A'.repeat(3 * 1024 * 1024) }));
    expect(oversized.status).toBe(413);
    await oversized.text();

    // GitHub 导入端点单独放宽至 8 MiB（承接 5 MiB 云函数源码的 Base64 载荷），且不放宽其他端点
    const fnBody = JSON.stringify({ proofFileBase64: Buffer.alloc(5 * 1024 * 1024).toString('base64') });
    const ghImportOk = await post('/api/v1/apps/import-github', fnBody);
    expect(ghImportOk.status).toBe(201);
    expect(await ghImportOk.json()).toEqual({ length: Math.ceil((5 * 1024 * 1024) / 3) * 4 });
    const ghImportOther = await post('/body-limit-smoke', fnBody);
    expect(ghImportOther.status).toBe(413);
    await ghImportOther.text();
    const ghImportTooBig = await post(
      '/api/v1/apps/import-github',
      JSON.stringify({ proofFileBase64: 'A'.repeat(8 * 1024 * 1024) }),
    );
    expect(ghImportTooBig.status).toBe(413);
    await ghImportTooBig.text();
  });

  it('OrbitHttpExceptionFilter 透出 BadRequestException 中文消息而非覆盖为 Bad Request', async () => {
    const { BadRequestException, UnauthorizedException } = await import('@nestjs/common');
    const filter = new OrbitHttpExceptionFilter();
    const capture = (exc: unknown) => {
      let statusCode = 0;
      let payload: unknown = null;
      const host = {
        switchToHttp: () => ({
          getResponse: () => ({
            status: (code: number) => {
              statusCode = code;
              return {
                json: (body: unknown) => {
                  payload = body;
                },
              };
            },
          }),
        }),
      };
      filter.catch(exc, host as never);
      return { statusCode, payload: payload as { error: string; message: string; statusCode: number } };
    };

    const bad = capture(new BadRequestException('可用乐币不足，需要 6 乐币（当前可用 0 乐币）'));
    expect(bad.statusCode).toBe(400);
    expect(bad.payload).toEqual({
      error: '可用乐币不足，需要 6 乐币（当前可用 0 乐币）',
      message: '可用乐币不足，需要 6 乐币（当前可用 0 乐币）',
      statusCode: 400,
    });

    const unauth = capture(new UnauthorizedException('缺少认证令牌'));
    expect(unauth.statusCode).toBe(401);
    expect(unauth.payload).toEqual({
      error: '缺少认证令牌',
      message: '缺少认证令牌',
      statusCode: 401,
    });
  });
});
