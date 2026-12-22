import { describe, expect, it } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import {
  FnConcurrencyLimiter,
  FnRateLimiter,
  FnRingLogger,
  scanFunctionSourceSafety,
  signFnContextToken,
  verifyFnContextToken,
} from '../src/modules/functions/functions-context.util.js';
import { FunctionsService } from '../src/modules/functions/functions.service.js';
import { validateZipBundle } from '../src/modules/miniapps/miniapp-validator.util.js';
import { loadAppConfig } from '../src/config/env.config.js';
import { OrbitPermission, type AuthUser } from '../src/modules/auth/auth.types.js';

function createMockFunctionsService(
  appStatus = 'published',
  bundleOverrides: Record<string, unknown> = {},
) {
  const versionId = '00000000-0000-4000-8000-000000000001';
  const sentEvents: Array<{ userId: string; event: unknown }> = [];
  const hubMock = {
    pushToUser: async (userId: string, event: unknown) => {
      sentEvents.push({ userId, event });
    },
  };
  const economyMock = {
    getWagerInternal: async (orderId: string) => ({
      orderId,
      appId: 'other-app',
      status: 'locked',
      asset: 'coin',
      amount: 10,
      matchId: 'm1',
      title: '测试对局',
      creatorUserId: 'u1',
      opponentUserId: 'u2',
    }),
    getOrderInternal: async (orderId: string) => ({
      orderId,
      appId: orderId === 'ord-own-spend' ? 'werewolf' : 'other-app',
      orderType: 'miniapp_spend',
      status: 'settled',
      asset: 'coin',
      amount: 648,
      matchId: 'pack_648',
      title: '星海礼盒',
      creatorUserId: 'u-alice',
    }),
    settleWagerInternal: async () => ({ ok: true }),
  };

  const cfg = loadAppConfig({
    ORBIT_INTERNAL_TOKEN: 'test-internal-secret-token-123456',
    EDGE_RUNTIME_URL: 'http://127.0.0.1:9000',
  });

  const service = new FunctionsService(
    {} as never,
    cfg,
    { findOne: async () => ({ id: 'test-app', ownerId: 'test-author', status: appStatus, activeVersionId: versionId }) } as never,
    { findOne: async () => ({ id: versionId, status: 'approved', manifestJson: { permissions: { scopes: ['cloud.functions'] } } }) } as never,
    { findOne: async () => ({
      appId: 'test-app',
      versionId,
      routesJson: ['test'], timeoutMs: 1000, allowStreaming: false,
      filesJson: [{ path: 'test.ts', isBinary: false, contentBase64: Buffer.from('示例源码').toString('base64') }],
      ...bundleOverrides,
    }) } as never,
    {} as never,
    { find: async () => [] } as never,
    economyMock as never,
    hubMock as never,
  );
  return { service, sentEvents, cfg, versionId };
}

describe('Orbit FaaS（方案 E）核心安全与平台底座能力', () => {
  it('作者和小应用管理员访问已删除游戏的云函数时返回 404', async () => {
    const { service } = createMockFunctionsService('deleted');
    const author = { permissions: [] as string[], userId: 'test-author', isCaptain: false } as AuthUser;
    const manager = { permissions: [OrbitPermission.MiniappManage], userId: 'manager', isCaptain: false } as AuthUser;
    const app = 'test-app';
    const version = '00000000-0000-4000-8000-000000000001';
    const calls = [
      service.getVersionFunctionsSource(author, app, version),
      service.invokeFunction(manager, app, 'test', null, { previewVersionId: version }),
      service.getInternalBundle(app, version),
      service.listSecrets(author, app),
      service.upsertSecret(author, app, 'TEST_VALUE', 'placeholder'),
      service.deleteSecret(author, app, 'TEST_VALUE'),
      service.getInvocationLogs(manager, app),
    ];
    const results = await Promise.allSettled(calls);
    for (const result of results) {
      expect(result.status).toBe('rejected');
      if (result.status === 'rejected') expect(result.reason).toMatchObject({ status: 404 });
    }
  });

  it('仅有审核权可看他人源码和调试预览，不能读写或删除环境变量及查看日志', async () => {
    const { service, versionId } = createMockFunctionsService('draft');
    const app = 'test-app';
    const reviewer = { userId: 'reviewer', permissions: [OrbitPermission.MiniappReview], isCaptain: false } as AuthUser;
    const preview = (user: AuthUser) => service.invokeFunction(user, app, 'test', null, { previewVersionId: versionId });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_url, _init) => Response.json({ ok: true })) as typeof fetch;
    try {
      for (const user of [reviewer, { ...reviewer, permissions: [OrbitPermission.MiniappManage] }]) {
        expect((await service.getVersionFunctionsSource(user, app, versionId)).files[0]?.source).toBe('示例源码');
        expect((await preview(user)).status).toBe(200);
      }
      for (const user of [{ ...reviewer, isCaptain: true, permissions: [] }, { ...reviewer, isTestAccount: true }]) {
        await expect(service.getVersionFunctionsSource(user, app, versionId)).rejects.toMatchObject({ status: 403 });
        await expect(preview(user)).rejects.toMatchObject({ status: 403 });
      }
      await expect(service.listSecrets(reviewer, app)).rejects.toMatchObject({ status: 403 });
      await expect(service.upsertSecret(reviewer, app, 'DEMO', '示例')).rejects.toMatchObject({ status: 403 });
      await expect(service.deleteSecret(reviewer, app, 'DEMO')).rejects.toMatchObject({ status: 403 });
      await expect(service.getInvocationLogs(reviewer, app)).rejects.toMatchObject({ status: 403 });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('有管理权限的测试队长不可访问他人的云函数，调用本人应用时只得到普通权限', async () => {
    const { service, cfg, versionId } = createMockFunctionsService();
    const tester = { permissions: [OrbitPermission.MiniappManage], userId: 'tester', isCaptain: true, isTestAccount: true, displayName: '测试' } as AuthUser;
    const appId = 'test-app';
    const denied = await Promise.allSettled([
      service.invokeFunction(tester, appId, 'test', null),
      service.invokeFunction(tester, appId, 'test', null, { previewVersionId: versionId }),
      service.getVersionFunctionsSource(tester, appId, versionId),
      service.listSecrets(tester, appId),
      service.getInvocationLogs(tester, appId),
      service.joinRealtimeRoom(tester, appId, 'room'),
    ]);
    for (const result of denied) {
      expect(result).toMatchObject({ status: 'rejected', reason: { status: 403 } });
    }

    const originalFetch = globalThis.fetch;
    let requestHeaders: Headers | undefined;
    globalThis.fetch = (async (_url, init) => {
      requestHeaders = new Headers(init?.headers);
      return Response.json({ ok: true });
    }) as typeof fetch;
    try {
      // 第三方脚本仍读取队长身份，管理权限不能改变运行时身份。
      for (const isCaptain of [true, false]) {
        const user = {
          ...tester, userId: 'member', isTestAccount: false, isCaptain,
          permissions: isCaptain ? [] : [OrbitPermission.MiniappManage],
        };
        expect((await service.invokeFunction(user, appId, 'test', null)).status).toBe(200);
        expect(requestHeaders?.has('X-Orbit-Internal-Token')).toBe(false);
        const token = requestHeaders?.get('X-Orbit-Fn-Context-Token') ?? '';
        expect(verifyFnContextToken(cfg.internalServiceToken, token)?.isCaptain).toBe(isCaptain);
        const meta = JSON.parse(Buffer.from(requestHeaders?.get('X-Orbit-Fn-Meta') ?? '', 'base64').toString());
        expect(meta.user.isCaptain).toBe(isCaptain);
      }
      const author = { ...tester, userId: 'test-author' };
      expect((await service.invokeFunction(author, appId, 'test', null, { previewVersionId: versionId })).status).toBe(200);
      const claims = verifyFnContextToken(cfg.internalServiceToken, requestHeaders?.get('X-Orbit-Fn-Context-Token') ?? '');
      expect(claims).toMatchObject({ isCaptain: false, isTestAccount: true, userId: author.userId });
      const meta = JSON.parse(Buffer.from(requestHeaders?.get('X-Orbit-Fn-Meta') ?? '', 'base64').toString());
      expect(meta.user).toMatchObject({ isCaptain: false, isTestAccount: true });
      await expect(service.bridgeEconomyGetWager(claims!, 'order')).rejects.toMatchObject({ status: 403 });
      await expect(service.bridgeEconomyGetOrder(claims!, 'ord-own-spend')).rejects.toMatchObject({ status: 403 });
      await expect(service.bridgeRealtimeSendToUser(claims!, { targetUserId: 'other', event: 'test' }))
        .rejects.toMatchObject({ status: 403 });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('静态源码安全扫描拦截危险系统调用并放行合法业务代码', () => {
    const safeCode = `
      // 允许在注释里提到 Deno.Command 和 process.env
      /* eval('not-code') */
      export default async function (req, ctx) {
        const key = await ctx.secrets.get('DEEPSEEK_KEY');
        const resp = await ctx.fetch('https://api.deepseek.com/models');
        return { ok: true, user: ctx.user.displayName, hasKey: Boolean(key), status: resp.status };
      }
    `;
    expect(() => scanFunctionSourceSafety(safeCode, 'functions/chat.ts')).not.toThrow();

    const blockedSamples = [
      `const cmd = new Deno.Command('sh', { args: ['-c', 'id'] });`,
      `const txt = await Deno.readTextFile('/etc/passwd');`,
      `const secret = Deno.env.get('ORBIT_INTERNAL_TOKEN');`,
      `const secret2 = process.env.DATABASE_URL;`,
      `const fs = await import('node:fs');`,
      `eval('1+1')`,
      `new Function('return this')()`,
      `const resp = await fetch('https://example.com');`,
      `const ws = new WebSocket('wss://example.com');`,
      `EdgeRuntime.userWorkers.create({})`,
    ];
    for (const sample of blockedSamples) {
      expect(() => scanFunctionSourceSafety(sample, 'functions/evil.ts')).toThrow('云函数安全扫描拦截');
    }
  });

  it('短期 HS256 上下文令牌支持签发、验签并拒绝篡改', () => {
    const secret = 'orbit-unit-test-secret';
    const token = signFnContextToken(
      secret,
      {
        appId: 'werewolf',
        versionId: '00000000-0000-0000-0000-000000000001',
        fnName: 'deal',
        requestId: 'req-1',
        userId: 'u-alice',
        displayName: 'Alice',
        isCaptain: false,
        scopes: ['cloud.functions', 'realtime.room'],
        allowedDomains: ['api.deepseek.com'],
      },
      15,
    );
    const claims = verifyFnContextToken(secret, token);
    expect(claims).not.toBeNull();
    expect(claims?.appId).toBe('werewolf');
    expect(claims?.userId).toBe('u-alice');

    // 篡改签名或密钥错误均验签失败
    expect(verifyFnContextToken('wrong-secret', token)).toBeNull();
    expect(verifyFnContextToken(secret, `${token}x`)).toBeNull();
  });

  it('环形日志缓冲与限流器按配置生效', () => {
    const ring = new FnRingLogger(3);
    for (let i = 1; i <= 5; i++) {
      ring.push('app-a', {
        requestId: `r${i}`,
        fnName: 'ping',
        userId: 'u1',
        status: 200,
        durationMs: i * 10,
        logs: [],
        createdAt: new Date().toISOString(),
      });
    }
    const items = ring.list('app-a', 10);
    expect(items.map((x) => x.requestId)).toEqual(['r5', 'r4', 'r3']);

    const limiter = new FnRateLimiter();
    expect(limiter.consume('k1', 2, 60_000).allowed).toBe(true);
    expect(limiter.consume('k1', 2, 60_000).allowed).toBe(true);
    const third = limiter.consume('k1', 2, 60_000);
    expect(third.allowed).toBe(false);
    expect(third.retryAfterSec).toBeGreaterThanOrEqual(1);
  });

  it('ZIP 构建包提取云函数源码与 .wasm 产物，并拦截缺失权限、缺路由或危险源码', async () => {
    const validManifest = {
      schemaVersion: 1,
      id: 'lec-werewolf',
      name: '乐程狼人杀',
      version: '1.0.0',
      type: 'minigame',
      engine: 'web',
      entry: 'index.html',
      permissions: {
        scopes: ['user.profile', 'cloud.functions', 'realtime.room'],
        networkDomains: [],
      },
      functions: {
        dir: 'functions',
        timeoutMs: 5000,
        allowStreaming: false,
        routes: ['deal'],
      },
    };

    const wasmBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    const validZip = zipSync({
      'orbit.manifest.json': strToU8(JSON.stringify(validManifest)),
      'index.html': strToU8('<!doctype html><html></html>'),
      'functions/deal.ts': strToU8('export default async (req, ctx) => ({ ok: true });'),
      'functions/engine.wasm': wasmBytes,
    });

    const validated = await validateZipBundle(Buffer.from(validZip));
    expect(validated.functionBundle).toBeDefined();
    expect(validated.functionBundle?.routes).toEqual(['deal']);
    expect(validated.functionBundle?.files.length).toBe(2);
    const wasmFile = validated.functionBundle?.files.find((f) => f.path === 'engine.wasm');
    expect(wasmFile?.isBinary).toBe(true);
    expect(wasmFile?.sizeBytes).toBe(8);
    expect(validated.functionBundle?.sha256).toHaveLength(64);

    // 未声明 cloud.functions 权限必须拒绝
    const noScopeManifest = {
      ...validManifest,
      permissions: { scopes: ['user.profile'], networkDomains: [] },
    };
    const noScopeZip = zipSync({
      'orbit.manifest.json': strToU8(JSON.stringify(noScopeManifest)),
      'index.html': strToU8('<html></html>'),
      'functions/deal.ts': strToU8('export default () => ({ ok: true });'),
    });
    await expect(validateZipBundle(Buffer.from(noScopeZip))).rejects.toThrow('cloud.functions');

    // 缺少路由入口文件必须拒绝
    const missingRouteZip = zipSync({
      'orbit.manifest.json': strToU8(JSON.stringify(validManifest)),
      'index.html': strToU8('<html></html>'),
      'functions/other.ts': strToU8('export default () => ({ ok: true });'),
    });
    await expect(validateZipBundle(Buffer.from(missingRouteZip))).rejects.toThrow('缺少入口文件');

    // 危险代码必须拦截
    const evilZip = zipSync({
      'orbit.manifest.json': strToU8(JSON.stringify(validManifest)),
      'index.html': strToU8('<html></html>'),
      'functions/deal.ts': strToU8(`const p = new Deno.Command('cat', { args: ['/etc/passwd'] }); export default () => p;`),
    });
    await expect(validateZipBundle(Buffer.from(evilZip))).rejects.toThrow('云函数安全扫描拦截');

    // 不支持的扩展名必须拒绝
    const badExtZip = zipSync({
      'orbit.manifest.json': strToU8(JSON.stringify(validManifest)),
      'index.html': strToU8('<html></html>'),
      'functions/deal.ts': strToU8('export default () => ({ ok: true });'),
      'functions/run.sh': strToU8('#!/bin/sh\necho hi'),
    });
    await expect(validateZipBundle(Buffer.from(badExtZip))).rejects.toThrow('不支持的文件类型');
  });

  it('ctx.roomState 支持 CAS 乐观锁与房间广播推送，且 ctx.economy 严格拦截跨应用订单', async () => {
    const { service, sentEvents, cfg } = createMockFunctionsService();
    const alice: AuthUser = {
      userId: 'u-alice',
      username: 'alice',
      displayName: 'Alice',
      avatar: '',
      organizations: ['lec-studio'],
      roles: [],
      permissions: [],
      isStudio: true,
      isCaptain: false,
    };
    const bob: AuthUser = {
      userId: 'u-bob',
      username: 'bob',
      displayName: 'Bob',
      avatar: '',
      organizations: ['lec-studio'],
      roles: [],
      permissions: [],
      isStudio: true,
      isCaptain: false,
    };

    const token = signFnContextToken(
      cfg.internalServiceToken,
      {
        appId: 'werewolf',
        versionId: 'v1',
        fnName: 'deal',
        requestId: 'req-room',
        userId: 'u-alice',
        displayName: 'Alice',
        isCaptain: false,
        scopes: ['cloud.functions', 'realtime.room', 'economy.wager.coin'],
        allowedDomains: [],
      },
      30,
    );
    const claims = service.verifyBridgeToken(token);

    // 1. 房间状态写入、读取与 CAS 冲突检测
    const setRes = await service.bridgeRoomStateSet(claims, 'room-1', {
      value: { phase: 'night', turn: 1 },
      ttlSeconds: 300,
    });
    expect(setRes.version).toBe(1);

    const getRes = await service.bridgeRoomStateGet(claims, 'room-1');
    expect(getRes.version).toBe(1);
    expect((getRes.value as { phase: string }).phase).toBe('night');

    await expect(
      service.bridgeRoomStateSet(claims, 'room-1', {
        expectedVersion: 99,
        value: { phase: 'day', turn: 2 },
      }),
    ).rejects.toThrow('并发冲突');

    const casOk = await service.bridgeRoomStateSet(claims, 'room-1', {
      expectedVersion: 1,
      value: { phase: 'day', turn: 2 },
    });
    expect(casOk.ok).toBe(true);
    expect(casOk.version).toBe(2);

    // 2. 加入房间并测试点对点发暗牌 + 房间广播
    await service.joinRealtimeRoom(alice, 'werewolf', 'room-1');
    await service.joinRealtimeRoom(bob, 'werewolf', 'room-1');

    await service.bridgeRealtimeSendToUser(claims, {
      targetUserId: 'u-alice',
      event: 'role_assigned',
      payload: { role: 'seer' },
    });
    expect(sentEvents.length).toBe(1);
    expect(sentEvents[0]).toMatchObject({
      userId: 'u-alice',
      event: {
        type: 'miniapp.realtime',
        payload: { appId: 'werewolf', event: 'role_assigned', payload: { role: 'seer' } },
      },
    });

    const bcast = await service.bridgeRealtimeBroadcastRoom(claims, {
      roomId: 'room-1',
      event: 'phase_changed',
      payload: { phase: 'day' },
    });
    expect(bcast.delivered).toBe(2);
    expect(sentEvents.length).toBe(3);

    // 3. 跨应用赌约与消费订单强隔离（order.appId='other-app' !== claims.appId='werewolf'）
    await expect(service.bridgeEconomyGetWager(claims, 'ord-999')).rejects.toThrow('禁止访问其他应用');
    await expect(service.bridgeEconomyGetOrder(claims, 'ord-other')).rejects.toThrow('禁止访问其他应用');

    // 4. 本应用消费订单在声明 economy.spend 权限时正常放行；未声明任何 economy.* 权限时拒绝
    const spendToken = signFnContextToken(
      cfg.internalServiceToken,
      {
        appId: 'werewolf',
        versionId: 'v1',
        fnName: 'fulfill',
        requestId: 'req-order',
        userId: 'u-alice',
        displayName: 'Alice',
        isCaptain: false,
        scopes: ['cloud.functions', 'economy.spend'],
        allowedDomains: [],
      },
      30,
    );
    const spendClaims = service.verifyBridgeToken(spendToken);
    const ownOrder = await service.bridgeEconomyGetOrder(spendClaims, 'ord-own-spend');
    expect(ownOrder).toMatchObject({
      orderId: 'ord-own-spend',
      appId: 'werewolf',
      orderType: 'miniapp_spend',
      amount: 648,
      matchId: 'pack_648',
      status: 'settled',
    });

    const noEconomyToken = signFnContextToken(
      cfg.internalServiceToken,
      {
        appId: 'werewolf',
        versionId: 'v1',
        fnName: 'fulfill',
        requestId: 'req-no-eco',
        userId: 'u-alice',
        displayName: 'Alice',
        isCaptain: false,
        scopes: ['cloud.functions'],
        allowedDomains: [],
      },
      30,
    );
    await expect(
      service.bridgeEconomyGetOrder(service.verifyBridgeToken(noEconomyToken), 'ord-own-spend'),
    ).rejects.toThrow('economy.*');
  });

  it('并发限流器按普通/流式分池并遵守全局与单应用上限，释放可幂等重入', () => {
    const limiter = new FnConcurrencyLimiter();
    const a1 = limiter.tryAcquire('stream', 'app-a');
    const a2 = limiter.tryAcquire('stream', 'app-a');
    expect(a1).not.toBeNull();
    expect(a2).not.toBeNull();
    expect(limiter.tryAcquire('stream', 'app-a')).toBeNull();
    expect(limiter.tryAcquire('request', 'app-a')).not.toBeNull();
    expect(limiter.tryAcquire('stream', 'app-b')).not.toBeNull();
    a1!.release();
    a1!.release();
    const a3 = limiter.tryAcquire('stream', 'app-a');
    expect(a3).not.toBeNull();
    a2!.release();
    a3!.release();
    expect(limiter.tryAcquire('stream', 'app-a')).not.toBeNull();
  });

  it('流式调用占用独立并发配额，超过单应用上限时返回 429 且取消后释放', async () => {
    const { service } = createMockFunctionsService('published', { allowStreaming: true });
    const user = {
      userId: 'u1', username: 'u1', displayName: 'U', avatar: '', organizations: [], roles: [],
      permissions: [], isStudio: false, isCaptain: false,
    } as AuthUser;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data: ok\n\n'));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } },
      )) as unknown as typeof fetch;
    try {
      const first = await service.invokeFunction(user, 'test-app', 'test', null);
      const second = await service.invokeFunction(user, 'test-app', 'test', null);
      expect(first.isStream).toBe(true);
      expect(first.bodyStream).not.toBeNull();
      expect(second.bodyStream).not.toBeNull();
      await expect(service.invokeFunction(user, 'test-app', 'test', null)).rejects.toMatchObject({ status: 429 });
      await first.bodyStream!.cancel();
      const third = await service.invokeFunction(user, 'test-app', 'test', null);
      expect(third.isStream).toBe(true);
      await third.bodyStream!.cancel();
      await second.bodyStream!.cancel();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('运行时短期令牌校验绑定应用与版本后才允许拉取函数包', async () => {
    const { service, cfg, versionId } = createMockFunctionsService();
    const token = signFnContextToken(
      cfg.internalServiceToken,
      {
        appId: 'test-app',
        versionId,
        fnName: 'test',
        requestId: 'req-runtime',
        userId: 'u1',
        displayName: 'U',
        isCaptain: false,
        scopes: ['cloud.functions'],
        allowedDomains: [],
      },
      20,
    );
    expect(service.verifyRuntimeInvocationToken(token)).toMatchObject({
      appId: 'test-app',
      versionId,
      fnName: 'test',
      requestId: 'req-runtime',
    });
    const bundle = await service.getRuntimeBundle(token, 'test-app', versionId);
    expect(bundle).toMatchObject({ appId: 'test-app', versionId, routes: ['test'] });
    await expect(service.getRuntimeBundle(token, 'other-app', versionId)).rejects.toMatchObject({ status: 403 });
    await expect(service.getRuntimeBundle(`${token}x`, 'test-app', versionId)).rejects.toMatchObject({ status: 401 });
  });
});
