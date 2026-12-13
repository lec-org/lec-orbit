import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NodeAdapter, type NestNodeApplication } from '@nestjs/platform-node';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, type Repository } from 'typeorm';
import { OrbitHttpExceptionFilter } from '../src/common/filters/http-exception.filter.js';
import { loadAppConfig } from '../src/config/env.config.js';
import { ALL_ENTITIES, ALL_MIGRATIONS } from '../src/database/data-source.js';
import { AuthService, orbitPermissions } from '../src/modules/auth/auth.service.js';
import { EconomyLedgerService } from '../src/modules/economy/economy-ledger.service.js';
import {
  PunchAdjustmentBucketEntity,
  PunchAttendanceSessionEntity,
  PunchDurationAdjustmentEntity,
  PunchPointLedgerEntity,
} from '../src/modules/punch/entities/punch-attendance.entities.js';
import {
  PunchNetworkPolicyEntity,
  PunchTeamEntity,
  PunchUserEntity,
} from '../src/modules/punch/entities/punch-core.entities.js';
import { PunchAttendanceController } from '../src/modules/punch/punch-attendance.controller.js';
import { PunchAttendanceService } from '../src/modules/punch/punch-attendance.service.js';
import { PunchNetworkPolicyController } from '../src/modules/punch/punch-network-policy.controller.js';
import { PunchNetworkPolicyService } from '../src/modules/punch/punch-network-policy.service.js';
import { PunchPointsService } from '../src/modules/punch/punch-points.service.js';
import { PunchStatsAssessmentService } from '../src/modules/punch/punch-stats-assessment.service.js';
import type { PunchTitlesService } from '../src/modules/punch/punch-titles.service.js';
import { PunchUsersService } from '../src/modules/punch/punch-users.service.js';
import { OrbitMemberEntity } from '../src/modules/roster/entities/orbit-member.entity.js';

const dsn = process.env.ORBIT_TEST_POSTGRES_DSN?.trim();
const allowlistPath = '/attendance/admin/network-allowlist';
const statusPath = '/network-policy/current-status';

describe.skipIf(!dsn)('打卡白名单 PostgreSQL / HTTP 回归', () => {
  const schema = 'attendance_allowlist_' + randomUUID().replaceAll('-', '');
  const teamId = 'lec';
  const outsideIp = '198.51.100.41';
  const studioIp = '10.10.0.42';
  const wifiScan = [{ bssid: '00:11:22:33:44:55', rssi: -55 }];
  let db: DataSource;
  let app: NestNodeApplication;
  let url: string;
  let users: Repository<PunchUserEntity>;
  let sessions: Repository<PunchAttendanceSessionEntity>;

  beforeAll(async () => {
    db = await new DataSource({
      type: 'postgres', url: dsn, schema, entities: ALL_ENTITIES, migrations: ALL_MIGRATIONS,
      extra: { options: '-c search_path=' + schema },
    }).initialize();
    await db.query('CREATE SCHEMA "' + schema + '"');
    await db.runMigrations();

    const now = new Date();
    users = db.getRepository(PunchUserEntity);
    sessions = db.getRepository(PunchAttendanceSessionEntity);
    const points = db.getRepository(PunchPointLedgerEntity);
    const adjustments = db.getRepository(PunchDurationAdjustmentEntity);
    const policyRepo = db.getRepository(PunchNetworkPolicyEntity);
    const members: Array<Partial<PunchUserEntity> & { id: string }> = [
      { id: 'captain', role: 'admin' },
      { id: 'maintainer' },
      { id: 'tester', role: 'admin', status: 'test' },
      { id: 'member' },
      { id: 'revoke-me' },
      { id: 'overtime' },
      { id: 'disabled-listed', status: 'disabled', attendanceNetworkExempt: true },
      { id: 'disabled-hidden', status: 'disabled' },
      { id: 'outsider', teamId: 'other' },
    ];
    await users.insert(members.map((user) => ({
      teamId, logtoUserId: user.id, username: user.id, displayName: `展示 ${user.id}`,
      enrollYear: 2025, realName: '限内部存储', createdAt: now, updatedAt: now,
      ...user,
    })));
    await policyRepo.insert({
      id: 'strict-policy', teamId, allowAnyNetwork: false,
      allowedCidrs: ['10.10.0.0/16'], trustProxy: true,
      wifiFingerprintEnabled: true, wifiAnchors: wifiScan, wifiMinMatchCount: 1,
      createdAt: now, updatedAt: now,
    });

    const cfg = loadAppConfig({ NODE_ENV: 'test' });
    const economy = new EconomyLedgerService(db, cfg);
    const network = new PunchNetworkPolicyService(policyRepo, users);
    const titlesStub = { invalidateTeamCache: () => undefined } satisfies Pick<PunchTitlesService, 'invalidateTeamCache'>;
    const attendance = new PunchAttendanceService(
      db, sessions, adjustments, db.getRepository(PunchAdjustmentBucketEntity), users, network,
      new PunchPointsService(points, sessions, adjustments, users, economy), new PunchUsersService(users, cfg),
      titlesStub as unknown as PunchTitlesService,
    );

    @Module({
      controllers: [PunchAttendanceController, PunchNetworkPolicyController],
      providers: [
        { provide: PunchAttendanceService, useValue: attendance },
        { provide: PunchNetworkPolicyService, useValue: network },
        { provide: PunchStatsAssessmentService, useValue: {} },
        { provide: EconomyLedgerService, useValue: economy },
        { provide: getRepositoryToken(PunchUserEntity), useValue: users },
        { provide: getRepositoryToken(PunchTeamEntity), useValue: db.getRepository(PunchTeamEntity) },
        { provide: getRepositoryToken(OrbitMemberEntity), useValue: db.getRepository(OrbitMemberEntity) },
        { provide: getRepositoryToken(PunchAttendanceSessionEntity), useValue: sessions },
        { provide: AuthService, useValue: {
          verifyToken: async (id: string) => ({
            userId: id, username: id, displayName: id, avatar: '', isStudio: true, isCaptain: false,
            permissions: orbitPermissions({
              organization_id: cfg.ssoOrgId, organization_roles: [id === 'tester' ? 'maintainer' : id],
            }, cfg, 'jwt'),
          }),
        } },
      ],
    })
    class AllowlistTestModule {}

    app = await NestFactory.create<NestNodeApplication>(AllowlistTestModule, new NodeAdapter(), {
      logger: ['error'], abortOnError: false,
    });
    app.useGlobalFilters(new OrbitHttpExceptionFilter());
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  }, 60_000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      if (db?.isInitialized) {
        try {
          await db.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE');
        } finally {
          await db.destroy();
        }
      }
    }
  }, 30_000);

  function request(path: string, userId: string, method = 'GET', body?: unknown, ip = outsideIp) {
    return fetch(url + path, {
      method,
      headers: { Authorization: `Bearer ${userId}`, 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
      body: JSON.stringify(body),
    });
  }

  function patch(target: string, enabled: boolean, userId = 'maintainer') {
    return request(`${allowlistPath}/${target}`, userId, 'PATCH', { enabled });
  }

  it('只返回本队候选和展示字段，测试账号只读，禁用成员可移除不可加入', async () => {
    const expectedItems = ([
      ['captain', 'active', false], ['disabled-listed', 'disabled', true], ['maintainer', 'active', false],
      ['member', 'active', false],
      ['overtime', 'active', false], ['revoke-me', 'active', false], ['tester', 'test', false],
    ] as const).map(([id, status, enabled]) => ({ id, displayName: `展示 ${id}`, username: id, status, enabled }));
    const response = await request(allowlistPath, 'maintainer');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: expectedItems, readOnly: false });
    expect(await (await request(allowlistPath, 'tester')).json()).toEqual({ items: expectedItems, readOnly: true });
    for (const id of ['captain', 'member']) {
      expect((await request(allowlistPath, id)).status).toBe(403);
      expect((await patch('member', true, id)).status).toBe(403);
    }
    expect((await request('/attendance/check-in', 'disabled-listed', 'POST', {})).status).toBe(403);
    expect((await patch('disabled-hidden', true)).status).toBe(404);
    expect((await patch('disabled-listed', false)).status).toBe(204);
    expect((await patch('disabled-listed', false)).status).toBe(204);
    expect((await patch('disabled-listed', true)).status).toBe(404);
    expect(await (await request(allowlistPath, 'maintainer')).json()).toEqual({
      items: expectedItems.filter(({ id }) => id !== 'disabled-listed'), readOnly: false,
    });
    expect((await patch('tester', true)).status).toBe(204);
    expect((await patch('tester', false)).status).toBe(204);
  });

  it('普通成员必须同时通过 CIDR 与 Wi-Fi，请求体不能声明豁免', async () => {
    expect(await (await request(statusPath, 'member')).json()).toMatchObject({
      clientIp: outsideIp, isAllowed: false, isAllowlisted: false, ipAllowed: false, wifiAllowed: false,
    });
    const claimed = { wifiScan, attendanceNetworkExempt: true, isAllowlisted: true, teamId: 'other' };
    expect(await (await request(statusPath, 'member', 'POST', claimed)).json()).toMatchObject({
      clientIp: outsideIp, isAllowed: false, isAllowlisted: false, ipAllowed: false, wifiAllowed: true,
      matchedCount: 1, requiredMatchCount: 1, configuredAnchorCount: 1,
    });
    expect((await request('/attendance/check-in', 'member', 'POST', claimed)).status).toBe(403);
    expect((await request('/attendance/check-in', 'member', 'POST', {}, studioIp)).status).toBe(403);
    expect(await (await request(statusPath, 'member', 'POST', { wifiScan }, studioIp)).json()).toMatchObject({
      clientIp: studioIp, isAllowed: true, isAllowlisted: false, ipAllowed: true, wifiAllowed: true,
    });
  });

  it('并行操作仍隔离角色与团队，资料保存不会覆盖新白名单设置', async () => {
    const profile = await users.findOneByOrFail({ id: 'member' });
    const [enable, reenable, otherTeam, testWrite, memberWrite] = await Promise.all([
      patch('member', true), patch('member', true),
      request(`${allowlistPath}/outsider`, 'maintainer', 'PATCH', { enabled: true, teamId: 'other' }),
      patch('member', false, 'tester'), patch('member', false, 'member'),
    ]);
    expect([enable.status, reenable.status, otherTeam.status, testWrite.status, memberWrite.status])
      .toEqual([204, 204, 404, 403, 403]);
    expect(await enable.text()).toBe('');
    expect((await request(`${allowlistPath}/member`, 'maintainer', 'PATCH', { enabled: 'false' })).status).toBe(400);
    profile.displayName = '并行资料变更';
    await users.save(profile);
    expect(await (await request(allowlistPath, 'maintainer')).json()).toMatchObject({
      items: expect.arrayContaining([{
        id: 'member', username: 'member', displayName: profile.displayName, status: 'active', enabled: true,
      }]),
    });
    expect(await users.findOne({ where: { id: 'outsider' }, select: { attendanceNetworkExempt: true } }))
      .toMatchObject({ attendanceNetworkExempt: false });
    expect((await patch('member', false)).status).toBe(204);
  });

  it('已列入名单的成员可异地签到、心跳和正常签退，仍受重复签到与 5 小时上限约束', async () => {
    expect((await patch('member', true)).status).toBe(204);
    for (const [method, body] of [['GET', undefined], ['POST', {}]] as const) {
      const environment = await (await request(statusPath, 'member', method, body)).json();
      expect(environment).toMatchObject({
        clientIp: outsideIp, isAllowed: true, isAllowlisted: true, ipAllowed: false,
        wifiFingerprintEnabled: true, wifiAllowed: false, matchedCount: 0,
        requiredMatchCount: 1, configuredAnchorCount: 1,
      });
      expect(environment).not.toHaveProperty('reason');
    }
    const checkIns = await Promise.all([
      request('/attendance/check-in', 'member', 'POST', {}),
      request('/attendance/check-in', 'member', 'POST', {}),
    ]);
    expect(checkIns.map(({ status }) => status).sort()).toEqual([201, 400]);
    const session = await sessions.findOneByOrFail({ userId: 'member', status: 'active' });
    const earlier = new Date(Date.now() - 181_000);
    await sessions.update({ id: session.id }, { checkInAt: earlier, lastCreditedAt: earlier });
    const heartbeat = await request('/attendance/keepalive', 'member', 'POST', {});
    expect(heartbeat.status).toBe(201);
    expect(await heartbeat.json()).toMatchObject({ environment: { isAllowed: true, isAllowlisted: true } });
    expect((await sessions.findOneByOrFail({ id: session.id })).lastCreditedAt!.getTime())
      .toBeGreaterThan(earlier.getTime());
    const checkout = await request('/attendance/check-out', 'member', 'POST', {});
    expect(checkout.status).toBe(201);
    const settled = await checkout.json() as Pick<
      Awaited<ReturnType<PunchAttendanceController['checkOut']>>, 'durationSeconds'
    >;
    expect(settled).toMatchObject({ status: 'completed', remoteCheckOut: false, earnedCoins: 3 });
    expect(settled.durationSeconds).toBeGreaterThanOrEqual(181);
    expect(settled).not.toHaveProperty('checkOutNotice');

    expect((await patch('overtime', true)).status).toBe(204);
    expect((await request('/attendance/check-in', 'overtime', 'POST', {})).status).toBe(201);
    await sessions.update({ userId: 'overtime' }, { checkInAt: new Date(Date.now() - 5 * 3600_000) });
    expect((await request('/attendance/keepalive', 'overtime', 'POST', {})).status).toBe(400);
    expect(await sessions.findOneByOrFail({ userId: 'overtime' })).toMatchObject({
      status: 'invalidated', invalidReason: 'overtime_5h', durationSeconds: 0,
    });
  });

  it('撤销后下一次请求恢复网络校验，远程签退保留已确认时长', async () => {
    const member = 'revoke-me';
    expect((await patch(member, true)).status).toBe(204);
    expect((await request('/attendance/check-in', member, 'POST', {})).status).toBe(201);
    const earlier = new Date(Date.now() - 181_000);
    await sessions.update({ userId: member }, { checkInAt: earlier, lastCreditedAt: earlier });
    expect((await request('/attendance/keepalive', member, 'POST', {})).status).toBe(201);
    const confirmed = (await sessions.findOneByOrFail({ userId: member })).lastCreditedAt!;
    expect(confirmed.getTime()).toBeGreaterThan(earlier.getTime());

    expect((await patch(member, false)).status).toBe(204);
    expect(await (await request(statusPath, member)).json()).toMatchObject({ isAllowed: false, isAllowlisted: false });
    expect(await (await request('/attendance/keepalive', member, 'POST', {})).json()).toMatchObject({
      lastCreditedAt: confirmed.toISOString(), environment: { isAllowed: false, isAllowlisted: false },
    });
    const checkout = await request('/attendance/check-out', member, 'POST', {});
    expect(checkout.status).toBe(201);
    expect(await checkout.json()).toMatchObject({
      status: 'completed', remoteCheckOut: true, settledAt: confirmed.toISOString(),
      durationSeconds: Math.floor((confirmed.getTime() - earlier.getTime()) / 1000),
      checkOutNotice: '已远程签退，本次专注时长按最后一个有效计时点结算。',
    });
    expect((await request('/attendance/check-in', member, 'POST', {})).status).toBe(403);
  });
});
