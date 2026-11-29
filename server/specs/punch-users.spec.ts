import { expect, it } from 'bun:test';
import { PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import { PunchUsersController } from '../src/modules/punch/punch-users.controller.js';
import type { PunchUsersService } from '../src/modules/punch/punch-users.service.js';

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
    displayName: '队长', role: 'admin' as const, enrollYear: 2024,
  };

  expect(() => controller.updateMember(captain, 'captain', { status: 'disabled' })).toThrow('不能停用或降权当前登录账号');
  expect(() => controller.updateMember(captain, 'captain', { role: 'member' })).toThrow('不能停用或降权当前登录账号');
  expect(called).toBe(false);
});
