import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { All, Controller, type INestApplication, UseGuards } from '@nestjs/common';
import { NodeAdapter } from '@nestjs/platform-node';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { loadAppConfig } from '../src/config/env.config.js';
import { AuthService, orbitPermissions, platformPermissions } from '../src/modules/auth/auth.service.js';
import {
  hasAnyPermission, hasPermission, isCapsulePermission, OrbitPermission as O, PlatformPermission as P,
} from '../src/modules/auth/auth.types.js';
import { EconomyLedgerService } from '../src/modules/economy/economy-ledger.service.js';
import { PunchTeamEntity, PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import {
  PunchAdminOnly, PunchAuthGuard, RequireAnyPunchPermission, RequirePunchPermissions,
} from '../src/modules/punch/punch-auth.guard.js';
import { PunchUsersController } from '../src/modules/punch/punch-users.controller.js';
import { PunchUsersService } from '../src/modules/punch/punch-users.service.js';
import { OrbitMemberEntity } from '../src/modules/roster/entities/orbit-member.entity.js';

const org = 'lec-studio';
const orbit = 'https://orbit.lecspace.top/api';
const cfg = loadAppConfig({ LEC_SSO_ORG_ID: org, LEC_ORBIT_API_RESOURCE: orbit });
const claims = { aud: orbit, organization_id: org };
const captain = [
  'orbit:announcement:manage', 'orbit:calendar:manage', 'orbit:duty:manage', 'orbit:mail:manage',
  'punch:attendance:manage', 'punch:member:manage', 'punch:report:manage', 'punch:notice:send',
];
const operations = ['orbit:miniapp:review', 'orbit:miniapp:manage', 'punch:network:manage'];
const economy = ['orbit:economy:admin', 'punch:ledger:manage'];
const capsules = ['platform:capsule:read', 'platform:capsule:publish', 'platform:capsule:rollback'];
const business = [...captain, ...operations, ...economy];
const maintainer = [...operations, ...capsules.slice(0, 2)];

describe('工作室角色与权限点', () => {
  it('统一枚举完整保留旧胶囊权限，权限判断对缺失身份、空列表和未知权限默认拒绝', () => {
    expect(Object.values(P).map(String)).toEqual(capsules);
    expect(Object.values(O).map(String).sort()).toEqual([...business, ...capsules].sort());
    expect(Object.values(O).filter(isCapsulePermission).map(String)).toEqual(capsules);
    expect(isCapsulePermission('platform:capsule:delete')).toBe(false);
    const legacy: O[] = Object.values(P);
    expect(hasPermission({ permissions: legacy }, O.CapsuleRead)).toBe(true);
    expect(hasAnyPermission({ permissions: legacy }, [])).toBe(false);
    for (const user of [null, undefined, {}, { permissions: [] }]) {
      expect(hasPermission(user, O.MailManage)).toBe(false);
      expect(hasAnyPermission(user, [O.MailManage, O.PunchLedgerManage])).toBe(false);
    }
  });

  for (const [roles, expected] of [
    [['member'], []],
    [['captain'], captain],
    [['senior-captain'], captain],
    [['maintainer'], maintainer],
    [['release-ops'], ['punch:network:manage', ...capsules]],
    [['economy-admin'], economy],
    [['studio-admin'], [...business, ...capsules]],
    [['captain', 'maintainer', 'captain'], [...captain, ...maintainer]],
  ] as const) {
    it(roles.join(' + ') + ' 精确授予对应权限并去重', () => {
      const grant = { ...claims, organization_roles: roles.map(role => org + ':' + role) };
      for (const source of ['jwt', 'userinfo'] as const) {
        const permissions = orbitPermissions(grant, cfg, source);
        expect(permissions.map(String).sort()).toEqual([...expected].sort());
        expect(platformPermissions(grant, cfg, source)).toEqual(permissions.filter(isCapsulePermission));
      }
    });
  }

  it('队长不能管理经济、账本、网络、小程序或胶囊', () => {
    const permissions = orbitPermissions({ ...claims, organization_roles: ['captain'] }, cfg, 'jwt');
    for (const permission of [...economy, ...operations, ...capsules]) {
      expect(permissions.map(String)).not.toContain(permission);
    }
  });

  it('桌面端旧受众与未配置伴程资源时只发放业务权限，显式授权也不能绕过胶囊受众校验', () => {
    const base = {
      ...claims, client_id: 'desktop-app', organization_roles: ['studio-admin'],
      scope: P.CapsulePublish, organization_permissions: [P.CapsuleRollback],
    };
    for (const source of ['jwt', 'userinfo'] as const) {
      for (const aud of ['https://api.lecpunch.lec.org', 'urn:logto:organization:lec-studio', 'desktop-app', undefined]) {
        expect(orbitPermissions({ ...base, aud }, cfg, source).map(String).sort()).toEqual([...business].sort());
      }
      expect(orbitPermissions(base, { ...cfg, orbitApiResource: '' }, source).map(String).sort()).toEqual([...business].sort());
    }
  });

  it('拒绝组织冲突和无归属的授权，多组织时仅解析目标组织前缀', () => {
    const grant = {
      aud: orbit, organization_roles: 'studio-admin other:captain', scope: 'orbit:mail:manage',
      organization_permissions: ['punch:ledger:manage'],
    };
    for (const identity of [
      {}, { organizations: ['other'] }, { organization_id: 'other', organizations: [org] },
      { organization_id: org, organizations: [] }, { organizations: [org, 'other'] },
    ]) {
      expect(orbitPermissions({ ...grant, ...identity }, cfg, 'jwt')).toEqual([]);
    }
    expect(orbitPermissions({ ...grant, ...claims }, { ...cfg, ssoOrgId: '' }, 'jwt')).toEqual([]);
    expect(orbitPermissions({
      organizations: [org, 'other'], organization_roles: 'other:studio-admin lec-studio:economy-admin',
      scope: 'lec-studio:orbit:mail:manage orbit:duty:manage',
      organization_permissions: ['lec-studio:punch:report:manage', 'other:punch:network:manage'],
    }, cfg, 'jwt')).toEqual([O.MailManage, O.EconomyAdmin, O.PunchLedgerManage, O.PunchReportManage]);
  });

  it('仅明确指定当前组织的不透明令牌可使用普通权限字段', () => {
    const data = { organizations: [org], permissions: [O.DutyManage, P.CapsulePublish] };
    expect(orbitPermissions(data, cfg, 'userinfo')).toEqual([]);
    expect(orbitPermissions({ ...data, organization_id: org }, cfg, 'userinfo')).toEqual([O.DutyManage]);
    expect(orbitPermissions({ ...data, ...claims }, cfg, 'jwt')).toEqual([]);
  });

  it('公共客户端不从角色或普通权限字段扩权，并且要求伴程受众', () => {
    const grant = {
      ...claims, client_id: 'whsupd78hpecs5susw9r9', organization_roles: ['studio-admin', 'economy-admin'],
      permissions: [O.PunchLedgerManage, P.CapsuleRollback], scope: 'orbit:read orbit:mail:manage',
    };
    for (const source of ['jwt', 'userinfo'] as const) {
      expect(orbitPermissions(grant, cfg, source)).toEqual([O.MailManage]);
      expect(orbitPermissions({ ...grant, aud: undefined }, cfg, source)).toEqual([]);
      expect(orbitPermissions({ ...grant, scope: 'orbit:read' }, cfg, source)).toEqual([]);
    }
  });
});

@Controller('check')
@UseGuards(PunchAuthGuard)
class PunchTestController {
  @All('all')
  @RequirePunchPermissions(O.PunchNetworkManage, O.PunchLedgerManage)
  all() { return true; }

  @All('any')
  @RequireAnyPunchPermission(O.PunchNetworkManage, O.PunchLedgerManage)
  any() { return true; }

  @All('legacy')
  @PunchAdminOnly()
  legacy() { return true; }

  @All('member')
  member() { return true; }
}

describe('考勤管理权限与测试账号隔离', () => {
  const adapter = new NodeAdapter();
  let app: INestApplication;
  const full = [O.PunchNetworkManage, O.PunchLedgerManage];
  const grants: Record<string, O[]> = {
    member: [], admin: [], network: [O.PunchNetworkManage], ledger: [O.PunchLedgerManage],
    both: full, tester: full, storedTest: full,
  };
  const member = (id: string) => ({
    id, logtoUserId: id, username: id, displayName: '成员', teamId: 'team', enrollYear: 2025,
    role: id === 'admin' || id === 'tester' ? 'admin' : 'member',
    status: id === 'tester' || id === 'storedTest' ? 'test' : 'active',
  });

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PunchTestController, PunchUsersController],
      providers: [
        { provide: AuthService, useValue: {
          verifyToken: async (id: string) => ({
            userId: id, isStudio: true, isCaptain: false, isTestAccount: id === 'tester', permissions: grants[id],
          }),
        } },
        { provide: getRepositoryToken(PunchUserEntity), useValue: {
          findOne: async ({ where }: { where: { logtoUserId: string } }) => member(where.logtoUserId),
        } },
        { provide: getRepositoryToken(PunchTeamEntity), useValue: {} },
        { provide: getRepositoryToken(OrbitMemberEntity), useValue: { findOne: async () => null } },
        { provide: EconomyLedgerService, useValue: { mergeLegacyAccountIfNeeded: async () => undefined } },
        { provide: PunchUsersService, useValue: { findById: member } },
      ],
    }).compile();
    app = module.createNestApplication(adapter, { logger: false });
    await app.init();
  });
  afterAll(async () => { await app.close(); });

  function request(url: string, id: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'GET') {
    return adapter.inject({ url, method, headers: { authorization: 'Bearer ' + id } });
  }

  it('全部满足与任一满足独立校验，管理员身份不代替权限点，旧接口继续校验管理员', async () => {
    for (const id of ['network', 'ledger']) {
      expect((await request('/check/any', id)).statusCode).toBe(200);
      expect((await request('/check/all', id)).statusCode).toBe(403);
    }
    for (const path of ['/check/all', '/check/any']) {
      expect((await request(path, 'both', 'PATCH')).statusCode).toBe(200);
      for (const id of ['member', 'admin']) {
        const response = await request(path, id);
        expect(response.statusCode).toBe(403);
        expect(response.json().message).toBe('缺少所需的管理权限');
      }
    }
    expect((await request('/check/legacy', 'admin')).statusCode).toBe(200);
    expect((await request('/check/legacy', 'both')).statusCode).toBe(403);
  });

  it('受控账号可读管理接口，四种管理写方法均返回 403，普通接口不受影响', async () => {
    for (const id of ['tester', 'storedTest']) {
      const paths = ['/check/all', '/check/any'];
      if (id === 'tester') paths.push('/check/legacy');
      for (const path of paths) {
        expect((await request(path, id)).statusCode).toBe(200);
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
          const response = await request(path, id, method);
          expect(response.statusCode).toBe(403);
          expect(response.json().message).toBe('受控测试账号不可执行考勤管理写操作');
        }
      }
      expect((await request('/check/member', id, 'PATCH')).statusCode).toBe(200);
    }
  });

  it('考勤个人信息保留原响应结构并透传本次权限', async () => {
    const response = await request('/auth/me', 'both');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      id: 'both', lecUserId: 'both', username: 'both', displayName: '成员', teamId: 'team',
      role: 'member', status: 'active', enrollYear: 2025, permissions: full,
    });
  });
});
