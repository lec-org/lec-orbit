import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it, mock, spyOn } from 'bun:test';
import { type ExecutionContext, type INestApplication, UnauthorizedException } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants.js';
import { Reflector } from '@nestjs/core';
import { NodeAdapter } from '@nestjs/platform-node';
import { Test } from '@nestjs/testing';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { SsoAuthGuard } from '../src/common/guards/sso-auth.guard.js';
import { loadAppConfig } from '../src/config/env.config.js';
import { AuthService, orbitPermissions } from '../src/modules/auth/auth.service.js';
import { OrbitPermission as O, PlatformPermission as P, PRESERVE_ROSTER_ROLES } from '../src/modules/auth/auth.types.js';
import { CalendarOccurrenceService } from '../src/modules/calendar/calendar-occurrence.service.js';
import { StudioCalendarController } from '../src/modules/calendar/studio-calendar.controller.js';
import { StudioCalendarService } from '../src/modules/calendar/studio-calendar.service.js';
import { CapsuleAdminController } from '../src/modules/capsules/capsule-admin.controller.js';
import { CapsuleRegistryService } from '../src/modules/capsules/capsule-registry.service.js';
import { PunchAuthGuard } from '../src/modules/punch/punch-auth.guard.js';
import { RealtimeHub } from '../src/modules/realtime/realtime.hub.js';
import { RosterController } from '../src/modules/roster/roster.controller.js';
import { RosterService } from '../src/modules/roster/roster.service.js';

const orbit = 'https://orbit.lecspace.top/api';
const punch = 'https://api.lecpunch.lec.org';
const doc = 'https://doc.lecspace.top/api';
const cli = 'whsupd78hpecs5susw9r9';
const cfg = loadAppConfig({ LEC_ORBIT_API_RESOURCE: orbit });
const { privateKey, publicKey } = await generateKeyPair('ES256');
const jwks = createLocalJWKSet({ keys: [await exportJWK(publicKey)] });
const auth = new AuthService(cfg);
Object.assign(auth, { jwks });
const me = '/api/v1/me';
const events = '/api/v1/studio-calendar/events';
const channels = '/api/capsules/v1/admin/channels';
const releases = channels + '/lec-doc/releases';

function sign(patch: JWTPayload = {}) {
  return new SignJWT({
    aud: orbit, client_id: cli, organization_id: 'lec-studio', scope: 'orbit:read', ...patch,
  }).setIssuer(cfg.ssoIssuer).setSubject('member').setProtectedHeader({ alg: 'ES256' }).sign(privateKey);
}

describe('资源令牌受众与身份', () => {
  it('签名有效的其他资源、混合资源或未配置受众的资源令牌均被拒绝', async () => {
    for (const aud of [undefined, [], 'desktop-app', doc, punch, 'urn:logto:organization:lec-studio', [orbit, doc], ['app', doc], orbit + '/']) {
      const denied = auth.verifyToken(await sign({ aud }));
      await expect(denied).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(denied).rejects.toThrow('令牌受众与当前服务不匹配');
    }
    const unconfigured = new AuthService(loadAppConfig({}));
    Object.assign(unconfigured, { jwks });
    await expect(unconfigured.verifyToken(await sign())).rejects.toMatchObject({ status: 401 });
  });

  it('关闭不透明令牌角色兼容后只接受伴程显式授权，桌面端签名令牌仍按角色授权', async () => {
    const strict = loadAppConfig({ LEC_ORBIT_API_RESOURCE: orbit, LEC_ALLOW_OPAQUE_ROLE_PERMISSIONS: 'false' });
    const grant = {
      organization_id: 'lec-studio', organization_roles: ['lec-studio:studio-admin'], permissions: [O.EconomyAdmin],
    };
    expect(cfg.allowOpaqueRolePermissions).toBe(true);
    expect(orbitPermissions(grant, cfg, 'userinfo')).toContain(O.PunchNetworkManage);
    expect(orbitPermissions(grant, strict, 'userinfo')).toEqual([]);
    expect(orbitPermissions({ ...grant, aud: orbit }, strict, 'userinfo')).toEqual([]);
    const explicit = { ...grant, scope: O.MailManage, organization_permissions: [O.PunchReportManage] };
    for (const aud of [undefined, punch, doc]) {
      expect(orbitPermissions({ ...explicit, aud }, strict, 'userinfo')).toEqual([]);
    }
    expect(orbitPermissions({ ...explicit, aud: orbit }, strict, 'userinfo')).toEqual([O.MailManage, O.PunchReportManage]);
    const auth = new AuthService(strict);
    const fetch = spyOn(globalThis, 'fetch');
    try {
      fetch.mockResolvedValueOnce(Response.json({ ...grant, sub: 'member' }));
      expect((await auth.verifyToken('opaque')).permissions).toEqual([]);
    } finally {
      fetch.mockRestore();
    }
    Object.assign(auth, { jwks });
    const token = await sign({ ...grant, client_id: 'desktop-app' });
    expect((await auth.verifyToken(token)).permissions).toEqual(Object.values(O));
  });

  it('仅凭当前组织识别工作室成员，公共客户端的角色不能放大显式权限', async () => {
    for (const organization_roles of [undefined, ['lec-studio:release-ops'], ['studio-admin', 'economy-admin']]) {
      const user = await auth.verifyToken(await sign({ organization_roles }));
      expect(user).toMatchObject({ isStudio: true, organizations: ['lec-studio'], permissions: [] });
      const reader = await auth.verifyToken(await sign({ organization_roles, scope: 'orbit:read ' + P.CapsuleRead }));
      expect(reader.permissions).toEqual([P.CapsuleRead]);
      const manager = await auth.verifyToken(await sign({
        organization_roles, scope: 'orbit:read orbit:mail:manage', organization_permissions: ['punch:report:manage'],
      }));
      expect(manager.permissions).toEqual([O.MailManage, O.PunchReportManage]);
    }
  });
});

describe('客户端访问受保护接口', () => {
  const adapter = new NodeAdapter();
  let app: INestApplication;
  const profile = { username: 'member-login', displayName: '成员甲', avatar: 'avatar' };
  const findOne = mock(async (): Promise<object | null> => ({ ...profile, isCaptain: true, socialJson: {} }));
  const query = mock(async (_sql: string, _params: unknown[]) => [{ is_test_account: false }]);
  const roster = new RosterService({ findOne, query } as never, cfg);

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [RosterController, StudioCalendarController, CapsuleAdminController],
      providers: [
        { provide: AuthService, useValue: auth },
        { provide: RosterService, useValue: {
          isUserTestAccount: async () => false, upsertFromAuth: roster.upsertFromAuth.bind(roster),
          getMemberProfile: (userId: string) => roster.getMemberProfile(userId),
        } },
        { provide: StudioCalendarService, useValue: { list: async () => [] } },
        { provide: CalendarOccurrenceService, useValue: {} },
        { provide: CapsuleRegistryService, useValue: { listChannels: async () => [] } },
      ],
    }).compile();
    app = module.createNestApplication(adapter, { logger: false });
    await app.init();
  });
  afterAll(async () => { await app.close(); });

  function request(url: string, token: string, action?: string) {
    return adapter.inject({
      url, method: action ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      payload: action ? JSON.stringify({ action }) : undefined,
    });
  }

  it('角色声明缺失时保留花名册角色，桌面端显式授予及清空角色仍能同步', async () => {
    const desktop = { aud: 'desktop-app', client_id: 'desktop-app', scope: 'openid' };
    const captain = ['lec-studio:captain'];
    for (const [path, patch, preserve, isCaptain, roles] of [
      [me, {}, true, false, []],
      [events, {}, true, false, []],
      [me, { ...desktop, organization_roles: [null] }, true, false, []],
      [me, { ...desktop, organization_roles: captain }, false, true, captain],
      [me, { ...desktop, organization_roles: [] }, false, false, []],
    ] as const) {
      query.mockClear();
      const response = await request(path, await sign(patch));
      expect(response.statusCode).toBe(200);
      expect(query).toHaveBeenCalledTimes(1);
      const [sql, params] = query.mock.calls[0]!;
      expect(sql).toContain('is_captain = CASE WHEN $10::boolean THEN orbit_members.is_captain ELSE EXCLUDED.is_captain END');
      expect(sql).toContain('roles_json = CASE WHEN $10::boolean THEN orbit_members.roles_json ELSE EXCLUDED.roles_json END');
      expect(params[9]).toBe(preserve);
      expect(params[4]).toBe(isCaptain);
      expect(params[8]).toBe(JSON.stringify(roles));
    }
  });

  it('不透明令牌首次校验与缓存命中均保留缺失或不完整的花名册角色，空数组可清空角色', async () => {
    const fetch = spyOn(globalThis, 'fetch');
    try {
      const opaque = new AuthService(cfg);
      for (const [token, organization_roles, preserve] of [
        ['missing', undefined, true], ['invalid', ['lec-studio:captain', null], true], ['empty', [], false],
      ] as const) {
        fetch.mockClear();
        fetch.mockResolvedValueOnce(Response.json({ sub: 'member', organization_id: 'lec-studio', organization_roles }));
        query.mockClear();
        for (let i = 0; i < 2; i++) {
          const user = await opaque.verifyToken(token);
          expect(user[PRESERVE_ROSTER_ROLES]).toBe(preserve);
          await roster.upsertFromAuth(user);
          expect(query.mock.calls[i]![1][9]).toBe(preserve);
        }
        expect(fetch).toHaveBeenCalledTimes(1);
      }
    } finally {
      fetch.mockRestore();
    }
  });

  it('公共 CLI 不透明令牌首次访问和从胶囊路由命中缓存均要求 orbit:read', async () => {
    const fetch = spyOn(globalThis, 'fetch');
    const claims = { sub: 'member', client_id: cli, aud: orbit, organization_id: 'lec-studio', scope: P.CapsuleRead };
    try {
      fetch.mockResolvedValueOnce(Response.json(claims));
      expect((await request(me, 'opaque-no-read')).statusCode).toBe(403);
      fetch.mockResolvedValueOnce(Response.json(claims));
      expect((await request(channels, 'opaque-cached')).statusCode).toBe(200);
      expect((await request(me, 'opaque-cached')).statusCode).toBe(403);
      fetch.mockResolvedValueOnce(Response.json({ ...claims, scope: 'orbit:read' }));
      expect((await request(me, 'opaque-reader')).statusCode).toBe(200);
      expect(fetch).toHaveBeenCalledTimes(3);
    } finally {
      fetch.mockRestore();
    }
  });

  it('WebSocket 升级拒绝缺少 orbit:read 的公共 CLI，允许有读取权限的同一客户端', async () => {
    const hub = new RealtimeHub(cfg, auth);
    const handleUpgrade = mock();
    Object.assign(hub, { wss: { handleUpgrade } });
    const socket = { write: mock(), destroy: mock() };
    const url = new URL('http://localhost/api/v1/ws');
    const upgrade = (token: string) => hub['handleUpgrade'](
      { headers: { authorization: 'Bearer ' + token } } as never, socket as never, Buffer.alloc(0), url,
    );
    await upgrade(await sign({ scope: P.CapsuleRead }));
    expect(handleUpgrade).not.toHaveBeenCalled();
    expect(socket.write.mock.calls[0]?.[0]).toContain('403 Forbidden');
    expect(socket.destroy).toHaveBeenCalledTimes(1);
    await upgrade(await sign());
    expect(handleUpgrade).toHaveBeenCalledTimes(1);
  });

  it('数组路由任一别名属于业务接口都要求读取权限，并安全忽略非字符串元数据', async () => {
    class MultiPathController {}
    const token = await sign({ scope: P.CapsuleRead });
    const guard = new SsoAuthGuard(auth);
    const context = {
      getClass: () => MultiPathController,
      switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: 'Bearer ' + token } }) }),
    } as unknown as ExecutionContext;
    Reflect.defineMetadata(PATH_METADATA, ['other', '/api/v1/studio-calendar'], MultiPathController);
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 403 });
    for (const path of [Symbol('未知路径'), [null, 'api/capsules/v1/admin']]) {
      Reflect.defineMetadata(PATH_METADATA, path, MultiPathController);
      expect(await guard.canActivate(context)).toBe(true);
    }
  });

  it('文档令牌访问个人信息、日历、胶囊管理读写接口均返回 401', async () => {
    const token = await sign({ aud: doc, scope: 'doc:read doc:create' });
    for (const path of [me, events, channels, releases]) {
      expect((await request(path, token)).statusCode).toBe(401);
    }
    expect((await request(releases, token, 'publish')).statusCode).toBe(401);
  });

  it('个人信息和日历严格要求独立的 orbit:read，胶囊管理仍独立授权', async () => {
    for (const patch of [
      { scope: undefined }, { scope: '' }, { scope: P.CapsuleRead }, { scope: 'orbit:reader' },
      { scope: P.CapsuleRead, aud: ['app', orbit] },
    ]) {
      const token = await sign(patch);
      for (const path of [me, events]) {
        const response = await request(path, token);
        expect(response.statusCode).toBe(403);
        expect(response.body).toContain('orbit:read');
      }
    }
    expect((await request(channels, await sign({ scope: P.CapsuleRead }))).statusCode).toBe(200);
    const reader = await sign({ scope: 'orbit:read ' + P.CapsuleRead, organization_roles: ['lec-studio:release-ops'] });
    expect((await request(events, reader)).statusCode).toBe(200);
    expect((await request(channels, reader)).statusCode).toBe(200);
    for (const action of ['publish', 'rollback']) {
      expect((await request(releases, reader, action)).statusCode).toBe(403);
    }
  });

  it('桌面端兼容考勤与组织受众、无受众登录和机器客户端，且仍拒绝跨平台文档受众', async () => {
    for (const aud of ['desktop-app', undefined, punch, 'urn:logto:organization:lec-studio']) {
      const token = await sign({
        aud, client_id: 'desktop-app', scope: 'openid', username: 'desktop', name: '桌面成员',
        organization_roles: ['lec-studio:release-ops'],
      });
      expect((await auth.verifyToken(token)).permissions).toEqual([O.PunchNetworkManage]);
      const response = await request(me, token);
      expect(response.statusCode).toBe(200);
      expect(response.json().permissions).toEqual([O.PunchNetworkManage]);
      expect((await request(events, token)).statusCode).toBe(200);
    }
    for (const aud of [doc, 'urn:logto:organization:other-org']) {
      const token = await sign({ aud, client_id: 'desktop-app', scope: 'openid' });
      expect((await request(me, token)).statusCode).toBe(401);
    }
    const token = await sign({ client_id: '7toqbspr0d0dcgcdfko3n', scope: '', organization_roles: ['lec-studio:release-ops'] });
    expect((await auth.verifyToken(token)).permissions).toEqual([P.CapsuleRead, P.CapsulePublish, P.CapsuleRollback, O.PunchNetworkManage]);
    expect((await request(events, token)).statusCode).toBe(200);
  });

  it('按本人标识仅查询缺失的基础资料，保留令牌身份和已有字段，查无记录仍可返回', async () => {
    findOne.mockClear();
    const token = await sign();
    const identity = {
      userId: 'member', username: '', displayName: '', avatar: '', organizations: ['lec-studio'],
      roles: [], permissions: [], isStudio: true, isCaptain: false, isTestAccount: false,
    };
    const response = await request(me, token);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ...identity, ...profile });
    expect(findOne).toHaveBeenCalledWith({
      where: { userId: 'member' }, select: { username: true, displayName: true, avatar: true },
    });
    const partial = await sign({ name: '令牌姓名', picture: 'picture' });
    expect((await request(me, partial)).json()).toMatchObject({ ...profile, displayName: '令牌姓名', avatar: 'picture' });
    findOne.mockResolvedValueOnce(null);
    expect((await request(me, token)).json()).toEqual(identity);
    findOne.mockClear();
    const complete = await sign({ name: '令牌姓名', username: 'member-login' });
    expect((await request(me, complete)).json()).toMatchObject({ ...identity, displayName: '令牌姓名', username: 'member-login' });
    expect(findOne).not.toHaveBeenCalled();
  });

  it('PunchAuthGuard 拒绝仅含 platform:capsule:read 且缺少 orbit:read 的公共 CLI 令牌，放行带 orbit:read 令牌', async () => {
    const memberRow = {
      id: 'punch-u-1',
      ssoSub: 'member',
      teamId: 1,
      username: 'member-login',
      displayName: '成员甲',
      role: 'member',
      status: 'active',
      enrollYear: 2024,
      avatarUrl: null,
    };
    const userRepo = {
      findOne: mock(async () => ({ ...memberRow })),
      save: mock(async (row: unknown) => row),
      manager: {
        getRepository: () => ({
          findOne: async () => null,
        }),
      },
    };
    const economyLedger = {
      mergeLegacyAccountIfNeeded: mock(async () => undefined),
    };
    const punchGuard = new PunchAuthGuard(
      auth,
      new Reflector(),
      userRepo as never,
      {} as never,
      economyLedger as never,
      { findOne: async () => null } as never,
    );
    const makeCtx = (token: string) =>
      ({
        getHandler: () => (() => undefined),
        getClass: () => class DummyPunchController {},
        switchToHttp: () => ({
          getRequest: () => ({
            method: 'GET',
            headers: { authorization: 'Bearer ' + token },
          }),
        }),
      }) as unknown as ExecutionContext;

    const capsuleOnlyJwt = await sign({ scope: P.CapsuleRead });
    await expect(punchGuard.canActivate(makeCtx(capsuleOnlyJwt))).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining('orbit:read'),
    });

    const readerJwt = await sign({ scope: 'orbit:read ' + P.CapsuleRead });
    expect(await punchGuard.canActivate(makeCtx(readerJwt))).toBe(true);
  });
});
