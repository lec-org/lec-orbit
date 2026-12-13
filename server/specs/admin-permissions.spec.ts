import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type { INestApplication } from '@nestjs/common';
import { NodeAdapter } from '@nestjs/platform-node';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { loadAppConfig } from '../src/config/env.config.js';
import { AuthService, isCaptainRole, orbitPermissions } from '../src/modules/auth/auth.service.js';
import { OrbitPermission, type AuthUser } from '../src/modules/auth/auth.types.js';
import { EconomyAdminController } from '../src/modules/economy/economy-admin.controller.js';
import { EconomyGatewayService } from '../src/modules/economy/economy-gateway.service.js';
import { EconomyLedgerService } from '../src/modules/economy/economy-ledger.service.js';
import { FunctionsController } from '../src/modules/functions/functions.controller.js';
import { FunctionsService } from '../src/modules/functions/functions.service.js';
import { MiniAppsController } from '../src/modules/miniapps/miniapps.controller.js';
import { MiniAppsEngagementService } from '../src/modules/miniapps/miniapps-engagement.service.js';
import { MiniAppsService } from '../src/modules/miniapps/miniapps.service.js';
import { PunchTeamEntity, PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import { PunchAttendanceController } from '../src/modules/punch/punch-attendance.controller.js';
import { PunchAttendanceService } from '../src/modules/punch/punch-attendance.service.js';
import { PunchStatsAssessmentService } from '../src/modules/punch/punch-stats-assessment.service.js';
import { PunchNetworkPolicyController } from '../src/modules/punch/punch-network-policy.controller.js';
import { PunchNetworkPolicyService } from '../src/modules/punch/punch-network-policy.service.js';
import { OrbitMemberEntity } from '../src/modules/roster/entities/orbit-member.entity.js';

const cfg = loadAppConfig({ LEC_SSO_ORG_ID: 'lec-studio' });
const id = '00000000-0000-4000-8000-000000000001';
const appPath = '/api/v1/apps/sample';
const economyPath = '/api/v1/admin/economy';
const networkPath = '/network-policy/admin';
const allowlist = '/attendance/admin/network-allowlist';

function identity(token: string): AuthUser {
  const role = token.replace(/^test-/, '');
  const roles = [cfg.ssoOrgId + ':' + role];
  const permissions = orbitPermissions({ organization_id: cfg.ssoOrgId, organization_roles: roles }, cfg, 'jwt');
  if (role === 'reviewer') permissions.push(OrbitPermission.MiniappReview);
  if (role === 'manager') permissions.push(OrbitPermission.MiniappManage);
  return {
    userId: token, username: token, displayName: token, avatar: '', organizations: [cfg.ssoOrgId],
    roles, permissions, isStudio: true, isCaptain: isCaptainRole(roles, cfg.ssoOrgId),
    isTestAccount: token.startsWith('test-'),
  };
}

describe('工坊、经济和打卡网络的管理接口鉴权', () => {
  const adapter = new NodeAdapter();
  let app: INestApplication;

  beforeAll(async () => {
    const ok = async () => ({ ok: true });
    const functions = new FunctionsService(
      {} as never, cfg,
      { findOne: async () => ({ id: 'sample', ownerId: 'author', status: 'published' }) } as never,
      {} as never, {} as never, {} as never,
      {
        find: async () => [], count: async () => 0, findOne: async () => null,
        create: (value: unknown) => value, save: ok, delete: ok,
      } as never,
      {} as never, {} as never,
    );
    const module = await Test.createTestingModule({
      controllers: [MiniAppsController, FunctionsController, EconomyAdminController, PunchNetworkPolicyController, PunchAttendanceController],
      providers: [
        { provide: AuthService, useValue: { verifyToken: identity } },
        { provide: MiniAppsService, useValue: { reviewVersion: ok, list: async () => [], getDetail: ok } },
        { provide: MiniAppsEngagementService, useValue: {} },
        { provide: FunctionsService, useValue: functions },
        { provide: EconomyGatewayService, useValue: {
          listCredentials: async () => [], listDisputedOrders: async () => [], assertTradingCounterparty: ok,
          issueOrRotateCredential: ok, revokeCredential: ok, adminResolveOrder: ok, adminForceRefund: ok,
        } },
        { provide: EconomyLedgerService, useValue: { mintCoins: ok, mergeLegacyAccountIfNeeded: ok } },
        { provide: PunchAttendanceService, useValue: { getNetworkAllowlist: ok, updateNetworkAllowlist: ok } },
        { provide: PunchStatsAssessmentService, useValue: {} },
        { provide: PunchNetworkPolicyService, useValue: {
          extractClientIp: async () => '127.0.0.1', evaluateAccess: ok, resolvePolicy: ok, updateAdminPolicy: ok,
          getWifiFingerprintConfig: ok, updateWifiFingerprintConfig: ok,
        } },
        { provide: getRepositoryToken(PunchUserEntity), useValue: {
          findOne: async ({ where }: { where: { logtoUserId: string } }) => ({
            id: where.logtoUserId, teamId: 'team', role: where.logtoUserId === 'captain' ? 'admin' : 'member',
            status: where.logtoUserId.startsWith('test-') ? 'test' : 'active',
          }),
        } },
        { provide: getRepositoryToken(PunchTeamEntity), useValue: {} },
        { provide: getRepositoryToken(OrbitMemberEntity), useValue: { findOne: async () => null } },
      ],
    }).compile();
    app = module.createNestApplication(adapter, { logger: false });
    await app.init();
  });
  afterAll(async () => { await app.close(); });

  type Route = [method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: object];
  const review: Route[] = [['POST', appPath + '/versions/' + id + '/review', { decision: 'approve' }]];
  const functions: Route[] = [
    ['GET', appPath + '/secrets'], ['PUT', appPath + '/secrets/DEMO', { value: '示例' }],
    ['DELETE', appPath + '/secrets/DEMO'], ['GET', appPath + '/functions/logs'],
  ];
  const economy: Route[] = [
    ['GET', economyPath + '/credentials'], ['GET', economyPath + '/orders/disputed'],
    ['POST', economyPath + '/grant', { userId: 'member', amount: 1, title: '活动奖励' }],
    ['POST', economyPath + '/apps/sample/credential', { allowedAssets: ['coin'] }],
    ['DELETE', economyPath + '/apps/sample/credential'],
    ['POST', economyPath + '/orders/' + id + '/resolve', { result: 'draw' }],
    ['POST', economyPath + '/orders/' + id + '/refund', {}],
  ];
  const readNetwork: Route[] = [
    ['GET', allowlist],
    ['GET', networkPath + '/current'], ['GET', networkPath + '/wifi-fingerprint'], ['GET', networkPath + '/debug'],
  ];
  const writeNetwork: Route[] = [
    ['PATCH', allowlist + '/member', { enabled: true }],
    ['PATCH', networkPath + '/current', { allowAnyNetwork: false }],
    ['PATCH', networkPath + '/wifi-fingerprint', { enabled: false }],
  ];

  async function check(token: string, routes: Route[], status: number, message?: string) {
    for (const [method, url, body] of routes) {
      const response = await adapter.inject({
        method, url, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        payload: JSON.stringify(body),
      });
      let expected = status;
      if (status === 200 && url === economyPath + '/grant') expected = 201;
      if (status === 200 && url === allowlist + '/member') expected = 204;
      expect(response.statusCode, token + ' ' + method + ' ' + url).toBe(expected);
      if (message) expect(response.json().message).toBe(message);
    }
  }

  for (const [role, reviewCode, functionCode, economyCode, networkCode] of [
    ['member', 403, 403, 403, 403],
    ['captain', 403, 403, 403, 403],
    ['maintainer', 200, 200, 403, 200],
    ['economy-admin', 403, 403, 200, 403],
    ['release-ops', 403, 403, 403, 200],
    ['studio-admin', 200, 200, 200, 200],
    ['reviewer', 200, 403, 403, 403],
    ['manager', 403, 200, 403, 403],
  ] as const) {
    it(role + ' 按权限点独立授权', async () => {
      await check(role, review, reviewCode);
      await check(role, functions, functionCode);
      await check(role, economy, economyCode);
      await check(role, [...readNetwork, ...writeNetwork], networkCode);
    });
  }

  it('普通成员可浏览工坊和查询当前网络，作者可管理自己的云函数', async () => {
    await check('member', [['GET', '/api/v1/apps'], ['GET', appPath], ['GET', '/network-policy/current-status']], 200);
    await check('member', [['POST', '/network-policy/current-status', {}]], 201);
    await check('author', functions, 200);
  });

  for (const role of ['test-maintainer', 'test-economy-admin', 'test-studio-admin']) {
    it(role + ' 不可管理正式经济、他人云函数或修改网络策略', async () => {
      const canInspect = role !== 'test-economy-admin';
      await check(role, functions, 403);
      await check(role, economy, 403, role === 'test-maintainer' ? undefined : '受控测试账号不可管理正式经济数据');
      await check(role, readNetwork, canInspect ? 200 : 403);
      await check(role, writeNetwork, 403, '受控测试账号不可执行考勤管理写操作');
    });
  }
});
