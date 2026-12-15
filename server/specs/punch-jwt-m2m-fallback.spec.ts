import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it, mock, spyOn } from 'bun:test';
import { All, Controller, Get, type INestApplication, UseGuards } from '@nestjs/common';
import { NodeAdapter } from '@nestjs/platform-node';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { RequirePermissions } from '../src/common/decorators/require-permissions.decorator.js';
import { PermissionsGuard } from '../src/common/guards/permissions.guard.js';
import { SsoAuthGuard } from '../src/common/guards/sso-auth.guard.js';
import { loadAppConfig } from '../src/config/env.config.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { OrbitPermission as O, PlatformPermission as P, PRESERVE_ROSTER_ROLES } from '../src/modules/auth/auth.types.js';
import { EconomyLedgerService } from '../src/modules/economy/economy-ledger.service.js';
import { PunchTeamEntity, PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import {
  PunchAuthGuard,
  RequirePunchPermissions,
} from '../src/modules/punch/punch-auth.guard.js';
import { PunchUsersController } from '../src/modules/punch/punch-users.controller.js';
import { PunchUsersService } from '../src/modules/punch/punch-users.service.js';
import { OrbitMemberEntity } from '../src/modules/roster/entities/orbit-member.entity.js';

const org = 'lec-studio';
const orbit = 'https://orbit.lecspace.top/api';
const punch = 'https://api.lecpunch.lec.org';
const desktopClientId = 'y6dzplzjq61kebk84e1as';
const cliClientId = 'whsupd78hpecs5susw9r9';

const cfg = loadAppConfig({
  LEC_SSO_ENDPOINT: 'https://sso.lecspace.top',
  LEC_SSO_ORG_ID: org,
  LEC_ORBIT_API_RESOURCE: orbit,
  LEC_PUNCH_API_RESOURCE: punch,
  LEC_SSO_M2M_CLIENT_ID: 'm2m-client',
  LEC_SSO_M2M_CLIENT_SECRET: 'm2m-secret',
  LEC_SSO_M2M_RESOURCE: 'https://default.logto.app/api',
});

const { privateKey, publicKey } = await generateKeyPair('ES256');
const jwks = createLocalJWKSet({ keys: [await exportJWK(publicKey)] });

function createAuthService(customCfg = cfg): AuthService {
  const service = new AuthService(customCfg);
  Object.assign(service, { jwks });
  return service;
}

function signPunchJwt(sub: string, patch: JWTPayload = {}): Promise<string> {
  return new SignJWT({
    aud: punch,
    client_id: desktopClientId,
    organization_id: org,
    scope: 'studio:access studio:admin:access',
    ...patch,
  })
    .setIssuer(cfg.ssoIssuer)
    .setSubject(sub)
    .setProtectedHeader({ alg: 'ES256' })
    .sign(privateKey);
}

function resolveFetchUrl(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function mockM2mFetch(
  rolesHandler: (url: string, init?: RequestInit) => Response | Promise<Response>,
  tokenHandler?: (url: string, init?: RequestInit) => Response | Promise<Response>,
) {
  let tokenCalls = 0;
  let roleCalls = 0;
  const spy = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
    const url = resolveFetchUrl(input);
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/oidc/token')) {
      tokenCalls += 1;
      if (tokenHandler) return tokenHandler(url, init);
      return Response.json({ access_token: `m2m-token-${tokenCalls}`, expires_in: 3600 });
    }
    if (parsed.pathname.includes('/api/organizations/') && parsed.pathname.endsWith('/roles')) {
      roleCalls += 1;
      return rolesHandler(url, init);
    }
    throw new Error(`未预期的外部请求: ${url}`);
  }) as typeof fetch);

  return {
    restore: () => spy.mockRestore(),
    getTokenCalls: () => tokenCalls,
    getRoleCalls: () => roleCalls,
  };
}

@Controller()
@UseGuards(PunchAuthGuard)
class PunchHotfixProbeController {
  @All('weekly-reports/admin')
  @RequirePunchPermissions(O.PunchReportManage)
  weeklyReportsAdmin() {
    return { ok: true };
  }

  @All('team-ledger/admin')
  @RequirePunchPermissions(O.PunchLedgerManage)
  teamLedgerAdmin() {
    return { ok: true };
  }

  @All('network-policy/admin')
  @RequirePunchPermissions(O.PunchNetworkManage)
  networkPolicyAdmin() {
    return { ok: true };
  }

  @Get('attendance/current')
  attendanceCurrent() {
    return { ok: true };
  }
}

@Controller('api/capsules/v1/admin')
@UseGuards(SsoAuthGuard, PermissionsGuard)
class CapsuleProbeController {
  @Get('channels')
  @RequirePermissions(P.CapsuleRead)
  channels() {
    return { ok: true };
  }
}

describe('旧 LecPunch 受众 JWT 组织角色回查热修', () => {
  it('按 LecSSO M2M 实时角色恢复桌面端 Punch 管理权限并持续隔离胶囊权限', async () => {
    const auth = createAuthService();
    const seenUrls: string[] = [];
    const mockFetch = mockM2mFetch((url) => {
      seenUrls.push(url);
      if (url.includes('/users/wangshuo/roles')) {
        return Response.json([
          { id: 'r1', name: 'captain' },
          { id: 'r2', name: 'economy-admin' },
          { id: 'r3', name: 'maintainer' },
        ]);
      }
      if (url.includes('/users/admin-only/roles')) {
        return Response.json([{ id: 'r4', name: 'studio-admin' }]);
      }
      return Response.json([]);
    });

    try {
      const wangshuoToken = await signPunchJwt('wangshuo');
      const wangshuo = await auth.verifyToken(wangshuoToken);
      expect(wangshuo.isStudio).toBe(true);
      expect(wangshuo.isCaptain).toBe(true);
      expect(wangshuo[PRESERVE_ROSTER_ROLES]).toBe(false);
      expect(wangshuo.roles).toEqual([
        'lec-studio:captain',
        'lec-studio:economy-admin',
        'lec-studio:maintainer',
      ]);
      expect(wangshuo.permissions).toContain(O.PunchReportManage);
      expect(wangshuo.permissions).toContain(O.PunchLedgerManage);
      expect(wangshuo.permissions).toContain(O.PunchNetworkManage);
      expect(wangshuo.permissions).toContain(O.EconomyAdmin);
      for (const capsulePerm of Object.values(P)) {
        expect(wangshuo.permissions).not.toContain(capsulePerm);
      }

      // 确认携带 page=1&page_size=100 防默认分页截断
      expect(seenUrls[0]).toContain('page=1&page_size=100');

      const studioAdmin = await auth.verifyToken(await signPunchJwt('admin-only'));
      expect(studioAdmin.permissions.length).toBe(13);
      for (const capsulePerm of Object.values(P)) {
        expect(studioAdmin.permissions).not.toContain(capsulePerm);
      }
    } finally {
      mockFetch.restore();
    }
  });

  it('并发请求同一用户仅触发一次单飞回查，60 秒内命中缓存且调用方改写返回数组不污染缓存', async () => {
    const auth = createAuthService();
    const mockFetch = mockM2mFetch(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      return Response.json([{ id: 'r1', name: 'captain' }]);
    });

    try {
      const token = await signPunchJwt('burst-user');
      const results = await Promise.all([
        auth.verifyToken(token),
        auth.verifyToken(token),
        auth.verifyToken(token),
        auth.verifyToken(token),
        auth.verifyToken(token),
      ]);
      for (const user of results) {
        expect(user.permissions).toContain(O.PunchReportManage);
        expect(user.permissions).not.toContain(O.PunchLedgerManage);
      }
      expect(mockFetch.getTokenCalls()).toBe(1);
      expect(mockFetch.getRoleCalls()).toBe(1);

      // 故意篡改返回数组，确认不影响后续缓存读取
      results[0]!.roles.length = 0;
      results[0]!.permissions.length = 0;

      const cached = await auth.verifyToken(token);
      expect(cached.roles).toEqual(['lec-studio:captain']);
      expect(cached.permissions).toContain(O.PunchReportManage);
      expect(mockFetch.getTokenCalls()).toBe(1);
      expect(mockFetch.getRoleCalls()).toBe(1);
    } finally {
      mockFetch.restore();
    }
  });

  it('M2M 令牌返回 401 时通过 CAS 并发单次刷新重试，迟到 401 不清空新令牌，连续两次 401 优雅降级', async () => {
    const auth = createAuthService();
    const seenAuthHeaders: string[] = [];
    const mockFetch = mockM2mFetch(async (url, init) => {
      const header = (init?.headers as Record<string, string>)?.Authorization ?? '';
      seenAuthHeaders.push(header);
      if (url.includes('/users/double-401/roles')) {
        return new Response('Unauthorized', { status: 401 });
      }
      if (header === 'Bearer m2m-token-1') {
        if (url.includes('/users/cas-b/roles')) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return new Response('Unauthorized', { status: 401 });
      }
      return Response.json([{ id: 'r1', name: 'economy-admin' }]);
    });

    try {
      // 双用户同时持有旧 token-1 遇到 401（其中 cas-b 晚归），仅触发 1 次新 token-2 刷新
      const [userA, userB] = await Promise.all([
        auth.verifyToken(await signPunchJwt('cas-a')),
        auth.verifyToken(await signPunchJwt('cas-b')),
      ]);
      expect(userA.permissions).toEqual([O.EconomyAdmin, O.PunchLedgerManage]);
      expect(userB.permissions).toEqual([O.EconomyAdmin, O.PunchLedgerManage]);
      expect(mockFetch.getTokenCalls()).toBe(2);
      expect(seenAuthHeaders).toContain('Bearer m2m-token-1');
      expect(seenAuthHeaders).toContain('Bearer m2m-token-2');

      // 连续两次 401：优雅降级为 unavailable（isCaptain=false, permissions=[]），不抛 500
      const doubleFailed = await auth.verifyToken(await signPunchJwt('double-401'));
      expect(doubleFailed.isStudio).toBe(true);
      expect(doubleFailed.isCaptain).toBe(false);
      expect(doubleFailed.permissions).toEqual([]);
    } finally {
      mockFetch.restore();
    }
  });

  it('已卸任、被移出组织（422 require_membership）与非成员类 422 语义严格区分', async () => {
    const auth = createAuthService();
    let other422Recover = false;
    const mockFetch = mockM2mFetch((url) => {
      if (url.includes('/users/demoted/roles')) {
        return Response.json([{ id: 'r0', name: 'member' }]);
      }
      if (url.includes('/users/removed/roles')) {
        return Response.json({ code: 'organization.require_membership' }, { status: 422 });
      }
      if (url.includes('/users/other-422/roles')) {
        if (!other422Recover) {
          return Response.json({ code: 'validation_error' }, { status: 422 });
        }
        return Response.json([{ id: 'r1', name: 'captain' }]);
      }
      return Response.json([]);
    });

    try {
      const demoted = await auth.verifyToken(await signPunchJwt('demoted'));
      expect(demoted.isStudio).toBe(true);
      expect(demoted.isCaptain).toBe(false);
      expect(demoted.permissions).toEqual([]);

      const emptyToken = await signPunchJwt('empty-roles');
      for (let i = 0; i < 2; i++) {
        const empty = await auth.verifyToken(emptyToken);
        expect(empty).toMatchObject({ isStudio: true, isCaptain: false, roles: [], permissions: [] });
        expect(empty[PRESERVE_ROSTER_ROLES]).toBe(false);
      }

      const removed = await auth.verifyToken(await signPunchJwt('removed'));
      expect(removed.isStudio).toBe(false);
      expect(removed.isCaptain).toBe(false);
      expect(removed.organizations).not.toContain(org);
      expect(removed.permissions).toEqual([]);

      // 非成员校验类 422 按 unavailable 处理：保留 isStudio，管理权限与 isCaptain fail-closed，且不写负缓存
      const other422Token = await signPunchJwt('other-422');
      const other422 = await auth.verifyToken(other422Token);
      expect(other422.isStudio).toBe(true);
      expect(other422.isCaptain).toBe(false);
      expect(other422.permissions).toEqual([]);

      other422Recover = true;
      const recovered = await auth.verifyToken(other422Token);
      expect(recovered.permissions).toContain(O.PunchReportManage);
    } finally {
      mockFetch.restore();
    }
  });

  it('严格守住安全边界：不触发于公共 CLI、Orbit 受众、跨组织、显式空角色、显式细粒度 scope 及非法角色名', async () => {
    const auth = createAuthService();
    const mockFetch = mockM2mFetch(() =>
      Response.json([
        { id: 'r1', name: 'other:studio-admin' },
        { id: 'r2', name: '' },
        { id: 'r3', name: null },
        { id: 'r4', name: 'economy-admin' },
      ]),
    );

    try {
      // 1. 公共 CLI 携带 Punch 受众直接 401，绝不调用 M2M
      await expect(
        auth.verifyToken(await signPunchJwt('cli-user', { client_id: cliClientId })),
      ).rejects.toMatchObject({ status: 401 });
      expect(mockFetch.getRoleCalls()).toBe(0);

      // 2. Orbit API 受众 JWT 未带 scope 时绝不调用 M2M 扩权
      const orbitUser = await auth.verifyToken(
        await signPunchJwt('orbit-user', { aud: orbit, scope: 'orbit:read' }),
      );
      expect(orbitUser.permissions).toEqual([]);
      expect(mockFetch.getRoleCalls()).toBe(0);

      // 3. 跨组织 Punch JWT 绝不触发本组织 M2M 回查
      const otherOrgUser = await auth.verifyToken(
        await signPunchJwt('other-org-user', { organization_id: 'other-org' }),
      );
      expect(otherOrgUser.isStudio).toBe(false);
      expect(otherOrgUser.permissions).toEqual([]);
      expect(mockFetch.getRoleCalls()).toBe(0);

      // 4. 显式声明 organization_roles: [] 尊重卸任声明，不调用 M2M
      const explicitEmpty = await auth.verifyToken(
        await signPunchJwt('explicit-empty', { organization_roles: [] }),
      );
      expect(explicitEmpty.permissions).toEqual([]);
      expect(mockFetch.getRoleCalls()).toBe(0);

      // 5. 已携带细粒度 scope 的 Punch JWT 尊重最小权限，不调用 M2M 放大
      const scopedPunch = await auth.verifyToken(
        await signPunchJwt('scoped-punch', { scope: O.PunchReportManage }),
      );
      expect(scopedPunch.permissions).toEqual([O.PunchReportManage]);
      expect(mockFetch.getRoleCalls()).toBe(0);

      // 6. M2M 返回带冒号的脏角色名会被忽略，仅解析合法裸角色名
      const sanitized = await auth.verifyToken(await signPunchJwt('dirty-roles'));
      expect(mockFetch.getRoleCalls()).toBe(1);
      expect(sanitized.roles).toEqual(['lec-studio:economy-admin']);
      expect(sanitized.permissions).toEqual([O.EconomyAdmin, O.PunchLedgerManage]);
    } finally {
      mockFetch.restore();
    }
  });

  it('M2M 429 退避期间不再回查，也不回退到旧管理员 scope，且超长 Retry-After 封顶 60s', async () => {
    const auth = createAuthService();
    const before = Date.now();
    const mockFetch = mockM2mFetch(() =>
      new Response(null, { status: 429, headers: { 'Retry-After': '99999' } }),
    );
    try {
      const token = await signPunchJwt('limited');
      for (let i = 0; i < 3; i++) {
        const user = await auth.verifyToken(token);
        expect(user).toMatchObject({ isStudio: true, isCaptain: false, permissions: [] });
        expect(user[PRESERVE_ROSTER_ROLES]).toBe(true);
      }
      expect(mockFetch.getRoleCalls()).toBe(1);
      const backoffUntil = (auth as unknown as { m2mBackoffUntil: number }).m2mBackoffUntil;
      expect(backoffUntil).toBeGreaterThan(before);
      expect(backoffUntil - before).toBeLessThanOrEqual(61_000);
    } finally {
      mockFetch.restore();
    }
  });

  it('M2M 502/非数组载荷/网络超时均 fail-closed（isCaptain=false 且 permissions=[]）且不写负缓存，恢复后立即生效', async () => {
    const auth = createAuthService();
    let stage: '502' | 'non-array' | 'timeout' | 'ok' = '502';
    const mockFetch = mockM2mFetch(() => {
      if (stage === '502') return new Response('Bad Gateway', { status: 502 });
      if (stage === 'non-array') return Response.json({ invalid: true });
      if (stage === 'timeout') {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      }
      return Response.json([{ id: 'r1', name: 'captain' }]);
    });

    try {
      const token = await signPunchJwt('flaky-user');
      for (const failureStage of ['502', 'non-array', 'timeout'] as const) {
        stage = failureStage;
        const degraded = await auth.verifyToken(token);
        expect(degraded.isStudio).toBe(true);
        expect(degraded.isCaptain).toBe(false);
        expect(degraded.permissions).toEqual([]);
      }

      stage = 'ok';
      const recovered = await auth.verifyToken(token);
      expect(recovered.isCaptain).toBe(true);
      expect(recovered.permissions).toContain(O.PunchReportManage);
      expect(mockFetch.getRoleCalls()).toBe(4);
    } finally {
      mockFetch.restore();
    }
  });
});

describe('端到端 PunchAuthGuard / SsoAuthGuard + 真实签名 LecPunch JWT 集成回归', () => {
  const adapter = new NodeAdapter();
  let app: INestApplication;
  const auth = createAuthService();
  const savedEntities: Array<{ id: string; role: string }> = [];
  const saveMock = mock(async (entity: { id: string; role: string }) => {
    savedEntities.push({ id: entity.id, role: entity.role });
    return entity;
  });

  const fakeMember = (id: string) => ({
    id,
    logtoUserId: id,
    username: id,
    displayName: '测试成员',
    teamId: 'team-1',
    enrollYear: 2025,
    role: 'member',
    status: id === 'tester-captain' ? 'test' : 'active',
  });

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PunchHotfixProbeController, PunchUsersController, CapsuleProbeController],
      providers: [
        { provide: AuthService, useValue: auth },
        {
          provide: getRepositoryToken(PunchUserEntity),
          useValue: {
            findOne: async ({ where }: { where: { logtoUserId?: string } }) =>
              where.logtoUserId ? fakeMember(where.logtoUserId) : null,
            save: saveMock,
          },
        },
        { provide: getRepositoryToken(PunchTeamEntity), useValue: {} },
        { provide: getRepositoryToken(OrbitMemberEntity), useValue: { findOne: async () => null } },
        { provide: EconomyLedgerService, useValue: { mergeLegacyAccountIfNeeded: async () => undefined } },
        { provide: PunchUsersService, useValue: { findById: fakeMember } },
      ],
    }).compile();
    app = module.createNestApplication(adapter, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  function call(path: string, token: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET') {
    return adapter.inject({
      url: path,
      method,
      headers: { authorization: `Bearer ${token}` },
    });
  }

  it('其他组织的队长不能通过任一成员守卫，也不会被写为考勤管理员', async () => {
    saveMock.mockClear();
    const token = await signPunchJwt('foreign-captain', {
      organization_id: 'other-org', organization_roles: ['captain'],
    });
    expect(await auth.verifyToken(token)).toMatchObject({ isStudio: false, isCaptain: false, permissions: [] });
    for (const path of ['/attendance/current', '/api/capsules/v1/admin/channels']) {
      const res = await call(path, token);
      expect(res.statusCode).toBe(403);
      expect(res.json().message).toBe('仅限工作室正式成员访问');
    }
    expect(saveMock).not.toHaveBeenCalled();
  });

  it('周报审阅、账本、网络策略、受控测试号、胶囊隔离与 M2M 降级不写库提权全部通过', async () => {
    const mockFetch = mockM2mFetch((url) => {
      if (url.includes('/users/captain-only/roles') || url.includes('/users/tester-captain/roles')) {
        return Response.json([{ id: 'r1', name: 'captain' }]);
      }
      if (url.includes('/users/multi-role/roles')) {
        return Response.json([
          { id: 'r1', name: 'captain' },
          { id: 'r2', name: 'economy-admin' },
          { id: 'r3', name: 'maintainer' },
        ]);
      }
      if (url.includes('/users/studio-admin-punch/roles')) {
        return Response.json([{ id: 'r4', name: 'studio-admin' }]);
      }
      if (url.includes('/users/kicked/roles')) {
        return Response.json({ code: 'organization.require_membership' }, { status: 422 });
      }
      if (url.includes('/users/m2m-down/roles')) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return Response.json([{ id: 'r0', name: 'member' }]);
    });

    try {
      // 1. 纯队长：周报审阅 200，账本与网络策略 403
      const captainToken = await signPunchJwt('captain-only');
      expect((await call('/weekly-reports/admin', captainToken)).statusCode).toBe(200);
      expect((await call('/team-ledger/admin', captainToken)).statusCode).toBe(403);
      expect((await call('/network-policy/admin', captainToken)).statusCode).toBe(403);

      // 2. 多角色叠加（复现王硕场景）：周报、账本、网络策略全部 200，/auth/me 透传完整权限
      const multiToken = await signPunchJwt('multi-role');
      expect((await call('/weekly-reports/admin', multiToken)).statusCode).toBe(200);
      expect((await call('/team-ledger/admin', multiToken)).statusCode).toBe(200);
      expect((await call('/network-policy/admin', multiToken)).statusCode).toBe(200);
      const meRes = await call('/auth/me', multiToken);
      expect(meRes.statusCode).toBe(200);
      expect(meRes.json().permissions).toContain(O.PunchReportManage);
      expect(meRes.json().permissions).toContain(O.PunchLedgerManage);
      expect(meRes.json().permissions).toContain(O.PunchNetworkManage);

      // 3. studio-admin 持旧 Punch JWT 访问胶囊管理路由仍被 SsoAuthGuard + PermissionsGuard 返回 403
      const studioAdminPunchToken = await signPunchJwt('studio-admin-punch');
      expect((await call('/weekly-reports/admin', studioAdminPunchToken)).statusCode).toBe(200);
      expect((await call('/api/capsules/v1/admin/channels', studioAdminPunchToken)).statusCode).toBe(403);

      // 4. 受控测试账号持旧 Punch JWT：管理读 200，管理写（POST/PATCH/DELETE）全部 403
      const testerToken = await signPunchJwt('tester-captain', {
        custom_data: { isTestAccount: true },
      });
      expect((await call('/weekly-reports/admin', testerToken, 'GET')).statusCode).toBe(200);
      for (const method of ['POST', 'PATCH', 'DELETE'] as const) {
        const res = await call('/weekly-reports/admin', testerToken, method);
        expect(res.statusCode).toBe(403);
        expect(res.json().message).toBe('受控测试账号不可执行考勤管理写操作');
      }

      // 5. 已移出组织：连普通打卡接口也立即 403
      const kickedToken = await signPunchJwt('kicked');
      const kickedRes = await call('/attendance/current', kickedToken);
      expect(kickedRes.statusCode).toBe(403);
      expect(kickedRes.json().message).toBe('仅限工作室正式成员访问');

      // 6. M2M 暂不可用：普通打卡仍 200，管理接口 fail-closed 403，且绝不调用 save 将 role 写库提权为 admin
      saveMock.mockClear();
      savedEntities.length = 0;
      const downToken = await signPunchJwt('m2m-down');
      expect((await call('/attendance/current', downToken)).statusCode).toBe(200);
      expect((await call('/weekly-reports/admin', downToken)).statusCode).toBe(403);
      expect(saveMock).not.toHaveBeenCalled();
      expect(savedEntities).toEqual([]);
    } finally {
      mockFetch.restore();
    }
  });
});
