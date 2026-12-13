import 'reflect-metadata';
import { describe, expect, it, spyOn } from 'bun:test';
import { type ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { ORBIT_AUTH_USER_KEY } from '../src/common/decorators/current-user.decorator.js';
import { RequireActionPermissions, RequireAnyPermission, RequirePermissions } from '../src/common/decorators/require-permissions.decorator.js';
import { PermissionsGuard } from '../src/common/guards/permissions.guard.js';
import { loadAppConfig } from '../src/config/env.config.js';
import { AuthService, platformPermissions } from '../src/modules/auth/auth.service.js';
import { isCapsulePermission, OrbitPermission as O, PlatformPermission as P } from '../src/modules/auth/auth.types.js';

const cfg = loadAppConfig({ LEC_ORBIT_API_RESOURCE: 'orbit', LEC_SSO_ORG_ID: 'studio' });
const all = [P.CapsuleRead, P.CapsulePublish, P.CapsuleRollback];
const maintainerBusiness = [O.MiniappReview, O.MiniappManage, O.PunchNetworkManage];
const captainBusiness = [
  O.AnnouncementManage, O.MailManage, O.CalendarManage, O.DutyManage,
  O.PunchAttendanceManage, O.PunchMemberManage, O.PunchReportManage, O.PunchNoticeSend,
];
const claims = { aud: ['orbit', 'other'], organization_id: 'studio', organizations: ['studio'] };

describe('平台权限独立于队长身份', () => {
  it('经真实 JWT 验签后映射组织角色，保留原队长和旧作用域逻辑', async () => {
    const auth = new AuthService(cfg);
    const { privateKey, publicKey } = await generateKeyPair('ES256');
    Object.assign(auth, { jwks: createLocalJWKSet({ keys: [await exportJWK(publicKey)] }) });
    for (const [role, scope, captain, permissions] of [
      ['studio:studio-admin', '', false, Object.values(O)],
      ['maintainer', '', false, [...all.slice(0, 2), ...maintainerBusiness]],
      ['studio:release-ops', '', false, [...all, O.PunchNetworkManage]],
      ['studio:captain', '', true, captainBusiness],
      ['studio:senior-captain', '', false, captainBusiness],
      ['lec-captain', '', true, []],
      ['other:studio-admin', '', false, []],
      ['member', 'studio:admin:access', true, []],
      ['maintainer', 'unknown\tplatform:capsule:rollback\nplatform:capsule:read', false, [...all, ...maintainerBusiness]],
    ] as const) {
      const token = await new SignJWT({ ...claims, organization_roles: [role], scope })
        .setIssuer(cfg.ssoIssuer).setSubject('user').setProtectedHeader({ alg: 'ES256' }).sign(privateKey);
      const user = await auth.verifyToken(token);
      expect(user.isCaptain).toBe(captain);
      expect(user.permissions).toEqual([...permissions]);
    }
  });

  it('受众缺失、组织冲突或多组织授权归属不明时拒绝，精确前缀只适用于所属组织', () => {
    const base = { ...claims, scope: P.CapsuleRollback, organization_roles: ['maintainer'] };
    for (const patch of [
      { aud: undefined }, { aud: 'orbit2' }, { organization_id: 'other' }, { organizations: ['other'] },
      { organization_id: undefined, organizations: ['studio', 'other'] },
      { organization_id: undefined, organizations: undefined },
    ]) {
      expect(platformPermissions({ ...base, ...patch }, cfg, 'jwt')).toEqual([]);
    }
    for (const source of ['jwt', 'userinfo'] as const) {
      expect(platformPermissions(base, { ...cfg, orbitApiResource: '' }, source)).toEqual([]);
      expect(platformPermissions(base, cfg, source)).toEqual(all);
      for (const aud of [undefined, 'other', 'orbit2', ['other'], ['orbit', 42]]) {
        expect(platformPermissions({ ...base, aud }, cfg, source)).toEqual([]);
      }
    }
    expect(platformPermissions({ aud: 'orbit', organizations: ['studio', 'other'],
      organization_roles: 'other:studio-admin studio:maintainer studio2:release-ops',
      scope: 'platform:capsule:rollback' }, cfg, 'jwt')).toEqual(all.slice(0, 2));
    expect(platformPermissions({ ...claims, scope: 'platform:capsule:read platform:admin platform:capsule:read' },
      cfg, 'jwt')).toEqual([P.CapsuleRead]);
  });

  it('不透明令牌从可信组织提取授权，缓存不会被调用方改写', async () => {
    const fetch = spyOn(globalThis, 'fetch');
    try {
      const auth = new AuthService(cfg);
      const user = { sub: 'user', aud: 'orbit', organizations: ['studio'], organization_roles: ['studio:maintainer'],
        organization_permissions: [P.CapsuleRollback] };
      fetch.mockResolvedValueOnce(Response.json(user));
      const first = await auth.verifyToken('opaque');
      const expected = [...all, ...maintainerBusiness];
      expect(first.permissions).toEqual(expected);
      first.permissions.length = 0;
      expect((await auth.verifyToken('opaque')).permissions).toEqual(expected);
      expect(fetch).toHaveBeenCalledTimes(1);
      fetch.mockResolvedValueOnce(Response.json({
        sub: 'user', aud: ['other', 'orbit'], organization_id: 'studio', permissions: [P.CapsuleRead],
      }));
      expect(await auth.verifyToken('scoped')).toMatchObject({ isStudio: true, permissions: [P.CapsuleRead] });
      fetch.mockResolvedValueOnce(Response.json({
        ...user, aud: undefined, organization_roles: ['studio:captain', 'studio:studio-admin'],
      }));
      expect(await auth.verifyToken('captain')).toMatchObject({
        isStudio: true, isCaptain: true, permissions: Object.values(O).filter(value => !isCapsulePermission(value)),
      });
      for (const [index, [data, permissions]] of ([
        [{ ...user, aud: undefined }, maintainerBusiness],
        [{ ...user, aud: 'other' }, maintainerBusiness],
        [{ sub: 'user', aud: 'orbit', organization_roles: ['maintainer'] }, []],
        [{ ...user, organizations: ['other'] }, []],
        [{ ...user, organization_permissions: [], organization_roles: ['other:studio-admin', 'captain'] }, captainBusiness],
      ] as const).entries()) {
        fetch.mockResolvedValueOnce(Response.json(data));
        expect((await auth.verifyToken('opaque' + index)).permissions).toEqual([...permissions]);
      }
    } finally {
      fetch.mockRestore();
    }
  });
});

it('公共客户端的不透明令牌也拒绝缺失受众和混用跨平台资源', async () => {
  const fetch = spyOn(globalThis, 'fetch');
  try {
    const auth = new AuthService(cfg);
    const base = {
      sub: 'user', client_id: 'whsupd78hpecs5susw9r9', organization_id: 'studio',
      organization_roles: ['studio-admin'], scope: 'orbit:mail:manage',
    };
    for (const aud of [undefined, ['orbit', 'https://doc.lecspace.top/api']]) {
      fetch.mockResolvedValueOnce(Response.json({ ...base, aud }));
      await expect(auth.verifyToken('denied')).rejects.toBeInstanceOf(UnauthorizedException);
    }
    fetch.mockResolvedValueOnce(Response.json({ ...base, aud: 'orbit' }));
    expect((await auth.verifyToken('allowed')).permissions).toEqual([O.MailManage]);
  } finally {
    fetch.mockRestore();
  }
});

class Routes {
  @RequirePermissions(P.CapsuleRead, P.CapsulePublish)
  readAndPublish() {}

  @RequireActionPermissions({ publish: P.CapsulePublish, rollback: P.CapsuleRollback })
  submit() {}

  @RequireAnyPermission(O.MailManage, O.PunchNoticeSend)
  mixedRead() {}

  @RequirePermissions()
  emptyAll() {}

  @RequireAnyPermission()
  emptyAny() {}

  undeclared() {}
}

it('静态权限取交集，动态动作单独授权，未声明权限或未知动作一律拒绝', () => {
  const guard = new PermissionsGuard(new Reflector());
  function access(route: keyof Routes, permissions?: O[], action?: string) {
    const req = { [ORBIT_AUTH_USER_KEY]: permissions && { permissions, isCaptain: true }, body: { action } };
    return guard.canActivate({
      getHandler: () => Routes.prototype[route], getClass: () => Routes,
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext);
  }
  expect(() => access('submit')).toThrow(UnauthorizedException);
  for (const route of ['undeclared', 'emptyAll', 'emptyAny'] as const) {
    expect(() => access(route, Object.values(O))).toThrow(ForbiddenException);
  }
  expect(access('mixedRead', [O.MailManage])).toBe(true);
  expect(access('mixedRead', [O.PunchNoticeSend])).toBe(true);
  expect(() => access('mixedRead', all)).toThrow(ForbiddenException);
  expect(() => access('readAndPublish', [P.CapsuleRead])).toThrow(ForbiddenException);
  expect(access('readAndPublish', all)).toBe(true);
  expect(access('submit', [P.CapsulePublish], 'publish')).toBe(true);
  expect(access('submit', [P.CapsuleRollback], 'rollback')).toBe(true);
  for (const action of ['rollback', 'unknown', 'toString', undefined]) {
    expect(() => access('submit', [P.CapsulePublish], action)).toThrow(ForbiddenException);
  }
});

it('方法权限覆盖类权限，未声明的方法沿用类上的任一权限规则', () => {
  @RequireAnyPermission(O.PunchNoticeSend, O.MailManage)
  class MixedRoutes {
    list() {}

    @RequirePermissions(O.PunchNoticeSend, O.MailManage)
    write() {}
  }
  const guard = new PermissionsGuard(new Reflector());
  const req = { [ORBIT_AUTH_USER_KEY]: { permissions: [O.MailManage] } };
  const access = (route: keyof MixedRoutes) => guard.canActivate({
    getHandler: () => MixedRoutes.prototype[route], getClass: () => MixedRoutes,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext);
  expect(access('list')).toBe(true);
  expect(() => access('write')).toThrow(ForbiddenException);
});

it('多个受控客户端仅采用显式作用域和组织权限，其他客户端保留角色映射', () => {
  const custom = loadAppConfig({
    LEC_ORBIT_API_RESOURCE: 'orbit', LEC_SSO_ORG_ID: 'studio', LEC_CLI_CLIENT_IDS: 'one, two , ',
  });
  const grant = {
    ...claims, organization_roles: ['studio:release-ops'], scope: P.CapsuleRead,
    organization_permissions: ['studio:' + P.CapsulePublish], permissions: [P.CapsuleRollback],
  };
  for (const client_id of ['one', 'two']) {
    expect(platformPermissions({ ...grant, client_id }, custom, 'jwt')).toEqual([P.CapsuleRead, P.CapsulePublish]);
    expect(platformPermissions({ ...grant, client_id }, custom, 'userinfo')).toEqual([P.CapsuleRead, P.CapsulePublish]);
  }
  expect(platformPermissions({ ...grant, client_id: 'other' }, custom, 'jwt')).toEqual(all);
});
