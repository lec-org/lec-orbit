import { ConflictException, ForbiddenException } from '@nestjs/common';
import { expect, it } from 'bun:test';
import { loadAppConfig } from '../src/config/env.config.js';
import { PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import { PunchUsersController } from '../src/modules/punch/punch-users.controller.js';
import { PunchUsersService } from '../src/modules/punch/punch-users.service.js';

it('队长成员列表返回每位成员的 memberKey，并保留当前用户的角色信息', async () => {
  const createdAt = new Date('2026-11-24T08:00:00.000Z');
  const members = ['captain', 'member'].map((id) => Object.assign(new PunchUserEntity(), {
    id, username: id, displayName: id, role: 'member' as const, status: 'active' as const,
    teamId: 'team-1', enrollYear: 2024, createdAt, updatedAt: createdAt,
  }));
  const usersService = {
    listTeamMembers: async (teamId: string) => {
      expect(teamId).toBe('team-1');
      return members;
    },
    getMemberKey: (id: string) => `signed-${id}`,
  } as PunchUsersService;
  const controller = new PunchUsersController(usersService);

  const result = await controller.listMembers({
    userId: 'captain', ssoSub: 'sso-captain', teamId: 'team-1', username: 'captain',
    permissions: [],
    displayName: '队长', role: 'admin', enrollYear: 2024,
  });

  expect(result.items).toHaveLength(2);
  expect(result.items[0]).toMatchObject({
    id: 'captain', memberKey: 'signed-captain', role: 'admin', roleVerified: true,
    createdAt: createdAt.toISOString(),
  });
  expect(result.items[1]).toMatchObject({
    id: 'member', memberKey: 'signed-member', role: 'member', roleVerified: false,
  });
});

it('禁止队长停用或降权当前登录账号', () => {
  let called = false;
  const usersService = {
    adminUpdateMember: async () => {
      called = true;
      return {};
    },
  } as unknown as PunchUsersService;
  const controller = new PunchUsersController(usersService);
  const captain = {
    userId: 'captain', ssoSub: 'sso-captain', teamId: 'team-1', username: 'captain',
    permissions: [],
    displayName: '队长', role: 'admin' as const, enrollYear: 2024,
  };

  expect(() => controller.updateMember(captain, 'captain', { status: 'disabled' })).toThrow('不能停用或降权当前登录账号');
  expect(() => controller.updateMember(captain, 'captain', { role: 'member' })).toThrow('不能停用或降权当前登录账号');
  expect(called).toBe(false);
});

it('PunchUsersService.adminUpdateMember 入口拦截受控测试号任意字段修改，并将学号唯一索引冲突映射为 409', async () => {
  const createdAt = new Date('2026-11-24T08:00:00.000Z');
  const testUser = Object.assign(new PunchUserEntity(), {
    id: 'pu-test',
    username: 'qa.test',
    displayName: '测试号',
    role: 'member' as const,
    status: 'test' as const,
    teamId: 'team-1',
    enrollYear: 2024,
    createdAt,
    updatedAt: createdAt,
  });
  const formalUser = Object.assign(new PunchUserEntity(), {
    id: 'pu-formal',
    username: 'formal.user',
    displayName: '正式成员',
    role: 'member' as const,
    status: 'active' as const,
    teamId: 'team-1',
    enrollYear: 2024,
    createdAt,
    updatedAt: createdAt,
  });

  const makeService = (target: PunchUserEntity, saveImpl: (u: PunchUserEntity) => Promise<PunchUserEntity>) => {
    const txRepo = {
      findOne: async () => target,
      exists: async () => true,
      save: saveImpl,
    };
    const fakeManager = {
      query: async () => [],
      getRepository: () => txRepo,
    };
    const userRepo = {
      manager: {
        transaction: async <T>(fn: (mgr: typeof fakeManager) => Promise<T>) => fn(fakeManager),
      },
    };
    return new PunchUsersService(userRepo as never, loadAppConfig({ NODE_ENV: 'test' }));
  };

  // 1. 即使仅修改 displayName（不传 status），测试账号也必须被直接拦截
  let savedTestUser = false;
  const testSvc = makeService(testUser, async (u) => {
    savedTestUser = true;
    return u;
  });
  await expect(
    testSvc.adminUpdateMember('team-1', 'pu-test', { displayName: '篡改昵称' }),
  ).rejects.toThrow(ForbiddenException);
  expect(savedTestUser).toBe(false);

  // 2. 保存学号触发 PostgreSQL 23505 唯一索引冲突时转为 409 ConflictException
  const dupSvc = makeService(formalUser, async () => {
    const err = Object.assign(new Error('duplicate key value violates unique constraint'), {
      driverError: { code: '23505', constraint: 'IDX_punch_users_student_id' },
    });
    throw err;
  });
  await expect(
    dupSvc.adminUpdateMember('team-1', 'pu-formal', { studentId: '202431060001' }),
  ).rejects.toThrow(ConflictException);
  await expect(
    dupSvc.adminUpdateMember('team-1', 'pu-formal', { studentId: '202431060001' }),
  ).rejects.toThrow('该学号已被其他成员使用');
});
