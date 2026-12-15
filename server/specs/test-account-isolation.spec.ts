import 'reflect-metadata';
import { describe, expect, it, spyOn } from 'bun:test';
import { ForbiddenException, ServiceUnavailableException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DataSource, type QueryRunner } from 'typeorm';
import { loadAppConfig } from '../src/config/env.config.js';
import { ALL_ENTITIES } from '../src/database/data-source.js';
import { SsoAuthGuard } from '../src/common/guards/sso-auth.guard.js';
import {
  isTestAccountCustomData,
  isTestAccountIdentity,
} from '../src/modules/auth/auth.service.js';
import { MiniAppsService } from '../src/modules/miniapps/miniapps.service.js';
import { PunchAttendanceSessionEntity } from '../src/modules/punch/entities/punch-attendance.entities.js';
import { PunchReportEntity } from '../src/modules/punch/entities/punch-collab.entities.js';
import { PunchTeamEntity, PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import { PUNCH_ADMIN_ONLY_KEY, PunchAuthGuard } from '../src/modules/punch/punch-auth.guard.js';
import { PunchTeamOpsController } from '../src/modules/punch/punch-team-ops.controller.js';
import { OrbitMemberEntity } from '../src/modules/roster/entities/orbit-member.entity.js';
import { RosterController } from '../src/modules/roster/roster.controller.js';
import { RosterService } from '../src/modules/roster/roster.service.js';

/** 创建绑定真实 TypeORM 实体元数据的记录型 DataSource，确保每条 Repository/QueryBuilder SQL 都经真实 PostgreSQL 编译器校验。 */
async function createRecordingDataSource(
  responder?: (sql: string, params: unknown[]) => unknown,
) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  class MetadataDataSource extends DataSource {
    async loadMetadatas(): Promise<void> {
      await this.buildMetadatas();
    }
  }
  const ds = new MetadataDataSource({
    type: 'postgres',
    entities: [...ALL_ENTITIES],
  });
  await ds.loadMetadatas();

  const noopBroadcaster = new Proxy({}, { get: () => () => undefined });
  const fakeRunner = {
    connection: ds,
    dataSource: ds,
    manager: ds.manager,
    broadcaster: noopBroadcaster,
    isReleased: false,
    isTransactionActive: false,
    connect: async () => undefined,
    release: async () => undefined,
    query: async (sql: string, params: unknown[] = [], useStructuredResult?: boolean) => {
      calls.push({ sql, params });
      const res = responder ? responder(sql, params) : [];
      if (useStructuredResult) {
        const records = Array.isArray(res) ? res : [];
        return { records, affected: records.length, raw: records };
      }
      return res;
    },
  } as unknown as QueryRunner;

  Object.defineProperty(ds, 'isInitialized', { value: true, configurable: true });
  ds.createQueryRunner = () => fakeRunner;
  ds.query = async <T = unknown>(sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    return (responder ? responder(sql, params) : []) as T;
  };

  return { ds, calls };
}

describe('受控测试账号隔离（Logto customData.isTestAccount + ORBIT_TEST_ACCOUNT_SUBS）', () => {
  it('准确识别 customData 中的多种测试号标记与环境变量白名单', () => {
    expect(isTestAccountCustomData({ isTestAccount: true })).toBe(true);
    expect(isTestAccountCustomData({ is_test_account: true })).toBe(true);
    expect(isTestAccountCustomData({ isTestAccount: 'true' })).toBe(true);
    expect(isTestAccountCustomData({ accountType: 'test' })).toBe(true);
    expect(isTestAccountCustomData({ isTestAccount: false })).toBe(false);
    expect(isTestAccountCustomData({})).toBe(false);
    expect(isTestAccountCustomData(undefined)).toBe(false);

    expect(
      isTestAccountIdentity({
        userId: 'sub-qa-01',
        username: 'lec.qa',
        configuredIds: ['lec.qa'],
      }),
    ).toBe(true);
    expect(
      isTestAccountIdentity({
        userId: 'sub-real-01',
        username: 'zhangsan.01',
        configuredIds: ['lec.qa'],
      }),
    ).toBe(false);
  });

  it('RosterService.upsertFromAuth 写入测试账号时强制 is_active=false 且通过 TypeORM Repository 联动降级考勤账号', async () => {
    const { ds, calls } = await createRecordingDataSource();
    const cfg = loadAppConfig({ ORBIT_TEST_ACCOUNT_SUBS: 'lec.qa' });
    const service = new RosterService(
      ds.getRepository(OrbitMemberEntity),
      cfg,
      ds.getRepository(PunchUserEntity),
      ds.getRepository(PunchAttendanceSessionEntity),
    );

    await service.upsertFromAuth({
      userId: 'sub-qa',
      username: 'lec.qa',
      displayName: '测试队长',
      avatar: '',
      organizations: ['lec-studio'],
      roles: ['lec-studio:captain'],
      permissions: [],
      isStudio: true,
      isCaptain: true,
    });

    expect(calls).toHaveLength(2);
    // 第 1 条写入 orbit_members：[userId, username, display, avatar, isCaptain, isActive, isTestAccount, now]
    expect(calls[0]!.params[4]).toBe(true);
    expect(calls[0]!.params[5]).toBe(false);
    expect(calls[0]!.params[6]).toBe(true);
    expect(calls[0]!.sql).toContain('is_test_account = orbit_members.is_test_account OR EXCLUDED.is_test_account');
    // 第 2 条通过 TypeORM QueryBuilder 联动更新 punch_users 为 status = 'test'
    expect(calls[1]!.sql).toContain('UPDATE "punch_users"');
    expect(calls[1]!.params).toContain('sub-qa');
    expect(calls[1]!.params).toContain('test');

    await service.upsertFromAuth({
      userId: 'sub-real',
      username: 'lisi.01',
      displayName: '李同学',
      avatar: '',
      organizations: ['lec-studio'],
      roles: ['lec-studio:member'],
      permissions: [],
      isStudio: true,
      isCaptain: false,
    });
    expect(calls[2]!.params[5]).toBe(true);
    expect(calls[2]!.params[6]).toBe(false);
  });

  it('RosterService.syncFromLecSso 仅对账本轮正式成员的资料，测试号仍单独降级', async () => {
    const { ds, calls } = await createRecordingDataSource();
    const service = new RosterService(ds.getRepository(OrbitMemberEntity), loadAppConfig({}));
    const fetch = spyOn(globalThis, 'fetch');
    try {
      fetch.mockResolvedValueOnce(Response.json({ access_token: 'mock-token' }));
      fetch.mockResolvedValueOnce(Response.json([
        { id: 'sub-name', username: 'haohuayi.01', name: '郝华溢', avatar: 'new.png', customData: { enrollYear: 2024 } },
        { id: 'sub-nick', username: 'fish.01', name: '李同学', avatar: 'fish.png', customData: { enrollYear: 2100 } },
        { id: 'sub-login', username: 'fallback' },
        { id: 'sub-test', username: 'qa', customData: { isTestAccount: true } },
        { id: 'sub-suspended', isSuspended: true },
      ]));
      expect(await service.syncFromLecSso()).toBe(3);
    } finally {
      fetch.mockRestore();
    }

    const members = calls.filter(({ sql }) => sql.includes('INSERT INTO orbit_members'));
    expect(members.map(({ params }) => [...params.slice(0, 4), params[5]])).toEqual([
      ['sub-name', 'haohuayi.01', '郝华溢', 'new.png', 2024],
      ['sub-nick', 'fish.01', '李同学', 'fish.png', null],
      ['sub-login', 'fallback', 'fallback', '', null],
      ['sub-test', 'qa', 'qa', '', null],
    ]);
    const profiles = calls.filter(({ sql }) => sql.includes('UPDATE punch_users'));
    expect(profiles).toHaveLength(1);
    expect(profiles[0]!.params[0]).toEqual(['sub-name', 'sub-nick', 'sub-login']);
    expect(profiles[0]!.params[2]).toEqual(['sub-name', 'sub-nick']);
    expect(calls.some(({ sql, params }) => sql.includes('RETURNING') && params.includes('sub-test') && params.includes('test'))).toBe(true);
  });

  it('RosterService 降级既有正式账号为测试号时，通过 TypeORM QueryBuilder 使用真实列 check_out_at 作废活跃打卡会话（绝不引用 ended_at）', async () => {
    const { ds, calls } = await createRecordingDataSource((sql) => {
      if (sql.includes('UPDATE "punch_users"') && sql.includes('RETURNING')) {
        return [{ id: 'punch-user-1' }];
      }
      return [];
    });
    const cfg = loadAppConfig({ ORBIT_TEST_ACCOUNT_SUBS: 'lec.qa' });
    const service = new RosterService(
      ds.getRepository(OrbitMemberEntity),
      cfg,
      ds.getRepository(PunchUserEntity),
      ds.getRepository(PunchAttendanceSessionEntity),
    );

    await service.reconcileConfiguredTestAccounts();

    const invalidateCall = calls.find((c) => c.sql.includes('UPDATE "punch_attendance_sessions"'));
    expect(invalidateCall).toBeDefined();
    expect(invalidateCall!.sql).toContain('"check_out_at"');
    expect(invalidateCall!.sql).toContain('"status" =');
    expect(invalidateCall!.sql).not.toContain('ended_at');
    expect(invalidateCall!.params).toContain('punch-user-1');
    expect(invalidateCall!.params).toContain('invalidated');
    expect(invalidateCall!.params).toContain('active');
  });

  it('PunchAuthGuard 默认拒绝测试队长执行任何 @PunchAdminOnly 写操作（POST/PUT/PATCH/DELETE），放行只读 GET，且降级时作废残留活跃会话', async () => {
    const savedUsers: PunchUserEntity[] = [];
    const { ds, calls } = await createRecordingDataSource((sql) => {
      if (sql.includes('FROM "orbit_members"')) {
        return [{ OrbitMemberEntity_enroll_year: 2024, OrbitMemberEntity_is_test_account: true }];
      }
      if (sql.includes('FROM "punch_users"')) {
        return [
          {
            PunchUserEntity_id: 'pu-qa-cap',
            PunchUserEntity_team_id: 'team-1',
            PunchUserEntity_logto_user_id: 'sub-qa-cap',
            PunchUserEntity_username: 'qa.cap',
            PunchUserEntity_display_name: '测试队长',
            PunchUserEntity_role: 'admin',
            PunchUserEntity_status: 'active',
            PunchUserEntity_enroll_year: 2024,
            PunchUserEntity_avatar_url: '',
          },
        ];
      }
      return [];
    });

    const userRepo = ds.getRepository(PunchUserEntity);
    userRepo.save = (async (entity: PunchUserEntity) => {
      savedUsers.push({ ...entity });
      return entity;
    }) as typeof userRepo.save;

    const reflector = {
      getAllAndOverride: (key: unknown) => key === PUNCH_ADMIN_ONLY_KEY ? true : undefined,
    } as unknown as Reflector;
    const authService = {
      verifyToken: async () => ({
        userId: 'sub-qa-cap',
        username: 'qa.cap',
        displayName: '测试队长',
        avatar: '',
        organizations: ['lec-studio'],
        roles: ['lec-studio:captain'],
        permissions: [],
        isStudio: true,
        isCaptain: true,
        isTestAccount: true,
      }),
    };
    const economyLedger = {
      mergeLegacyAccountIfNeeded: async () => undefined,
    };

    const guard = new PunchAuthGuard(
      authService as never,
      reflector,
      userRepo,
      ds.getRepository(PunchTeamEntity),
      economyLedger as never,
      ds.getRepository(OrbitMemberEntity),
      ds.getRepository(PunchAttendanceSessionEntity),
    );

    const makeCtx = (method: string): ExecutionContext =>
      ({
        getHandler: () => () => undefined,
        getClass: () => class Dummy {},
        switchToHttp: () => ({
          getRequest: () => ({
            method,
            headers: { authorization: 'Bearer qa-cap-token' },
          }),
        }),
      }) as unknown as ExecutionContext;

    // 1. 只读 GET 管理接口放行，且降级 active -> test 时同步作废残留活跃打卡会话
    await expect(guard.canActivate(makeCtx('GET'))).resolves.toBe(true);
    expect(savedUsers[0]?.status).toBe('test');
    const invalidateSessionCall = calls.find((c) =>
      c.sql.includes('UPDATE "punch_attendance_sessions"'),
    );
    expect(invalidateSessionCall).toBeDefined();
    expect(invalidateSessionCall!.sql).toContain('"check_out_at"');
    expect(invalidateSessionCall!.params).toContain('pu-qa-cap');

    // 2. 所有管理写方法（POST / PUT / PATCH / DELETE）一律 403 拦截
    for (const writeMethod of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      await expect(guard.canActivate(makeCtx(writeMethod))).rejects.toThrow(ForbiddenException);
    }
  });

  it('PunchTeamOpsController.listReports 过滤测试号反馈时使用真实物理列 r.reporter_user_id（绝不引用 r.reporter_id）', async () => {
    const { ds, calls } = await createRecordingDataSource((sql) => {
      if (sql.includes('COUNT(')) {
        return [{ cnt: '0', count: '0' }];
      }
      return [];
    });

    const controller = new PunchTeamOpsController(
      {} as never,
      {} as never,
      ds.getRepository(PunchReportEntity),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await controller.listReports(
      {
        userId: 'pu-real-admin',
        ssoSub: 'sub-real-admin',
        permissions: [],
        teamId: 'team-1',
        username: 'real.admin',
        displayName: '正式队长',
        role: 'admin',
        enrollYear: 2023,
        isTestAccount: false,
      },
      '1',
      '20',
    );

    const reportQuery = calls.find((c) => c.sql.includes('FROM "punch_reports"'));
    expect(reportQuery).toBeDefined();
    expect(reportQuery!.sql).toContain('reporter_user_id');
    expect(reportQuery!.sql).not.toContain('reporter_id');
  });

  it('SsoAuthGuard 首次测试账号同步落库失败时 fail-closed 返回 503', async () => {
    const authService = {
      verifyToken: async () => ({
        userId: 'sub-qa-first',
        username: 'qa.first',
        displayName: '首次测试号',
        avatar: '',
        organizations: ['lec-studio'],
        roles: ['lec-studio:member'],
        permissions: [],
        isStudio: true,
        isCaptain: false,
        isTestAccount: true,
      }),
    };
    const rosterService = {
      isUserTestAccountCached: () => undefined,
      upsertFromAuth: async () => {
        throw new Error('database connection lost');
      },
    };
    const guard = new SsoAuthGuard(authService as never, rosterService as never);
    const ctx = {
      getClass: () => RosterController,
      switchToHttp: () => ({
        getRequest: () => ({
          headers: { authorization: 'Bearer test-token' },
        }),
      }),
    } as unknown as ExecutionContext;

    await expect(guard.canActivate(ctx)).rejects.toThrow(ServiceUnavailableException);
    await expect(guard.canActivate(ctx)).rejects.toThrow('暂时无法确认测试账号隔离状态，请稍后重试');
  });

  it('RosterService.upsertFromAuth 在 downgradePunchUserToTest 失败时不写入 30 秒测试号缓存，成功后才写入', async () => {
    let failDowngrade = true;
    const { ds } = await createRecordingDataSource((sql) => {
      if (sql.includes('INSERT INTO orbit_members')) {
        return [{ is_test_account: true }];
      }
      if (sql.includes('UPDATE "punch_users"') && failDowngrade) {
        throw new Error('transient pg error during downgrade');
      }
      return [];
    });
    const cfg = loadAppConfig({ ORBIT_TEST_ACCOUNT_SUBS: 'lec.qa' });
    const service = new RosterService(
      ds.getRepository(OrbitMemberEntity),
      cfg,
      ds.getRepository(PunchUserEntity),
      ds.getRepository(PunchAttendanceSessionEntity),
    );
    const qaUser = {
      userId: 'sub-qa-cache-timing',
      username: 'lec.qa',
      displayName: '测试队长',
      avatar: '',
      organizations: ['lec-studio'],
      roles: ['lec-studio:captain'],
      permissions: [],
      isStudio: true,
      isCaptain: true,
      isTestAccount: true,
    };

    await expect(service.upsertFromAuth(qaUser)).rejects.toThrow('transient pg error during downgrade');
    // 降级失败后绝不写缓存，确保下一次请求继续同步补偿
    expect(service.isUserTestAccountCached(qaUser.userId)).toBeUndefined();

    failDowngrade = false;
    await service.upsertFromAuth(qaUser);
    expect(service.isUserTestAccountCached(qaUser.userId)).toBe(true);
  });

  it('MiniAppsService.getDetail 查询作者测试号状态异常时 fail-closed 返回 503', async () => {
    const appRepo = {
      findOne: async () => ({
        id: 'app-1',
        name: '测试工坊应用',
        ownerId: 'owner-other',
        status: 'published',
      }),
    };
    const roster = {
      isUserTestAccount: async () => {
        throw new Error('db timeout');
      },
    };
    const service = new MiniAppsService(
      {} as never,
      appRepo as never,
      {} as never,
      {} as never,
      {} as never,
      roster as never,
      {} as never,
    );

    await expect(
      service.getDetail(
        {
          userId: 'sub-formal-viewer',
          username: 'formal',
          displayName: '正式成员',
          avatar: '',
          organizations: ['lec-studio'],
          roles: ['lec-studio:member'],
          permissions: [],
          isStudio: true,
          isCaptain: false,
          isTestAccount: false,
        },
        'app-1',
      ),
    ).rejects.toThrow(ServiceUnavailableException);
  });
});
