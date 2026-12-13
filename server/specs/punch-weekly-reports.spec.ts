import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'bun:test';
import type { Repository } from 'typeorm';
import type { PunchDurationAdjustmentEntity } from '../src/modules/punch/entities/punch-attendance.entities.js';
import {
  PunchGitHubSourceEntity,
  PunchWeeklyReportRefEntity,
} from '../src/modules/punch/entities/punch-collab.entities.js';
import { PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import type { PunchAttendanceService } from '../src/modules/punch/punch-attendance.service.js';
import type { PunchAuthUser } from '../src/modules/punch/punch-auth.guard.js';
import { PunchWeeklyReportsController } from '../src/modules/punch/punch-weekly-reports.controller.js';

function createFixture(options?: { source?: PunchGitHubSourceEntity | null }) {
  const reports: PunchWeeklyReportRefEntity[] = [];
  const source = options?.source ?? null;
  const member: PunchAuthUser = {
    userId: 'user-1',
    ssoSub: 'sso-1',
    permissions: [],
    teamId: 'team-1',
    username: 'zengquanjun',
    displayName: '曾权军',
    role: 'member',
    enrollYear: 2024,
  };
  const captain: PunchAuthUser = {
    userId: 'captain-1',
    ssoSub: 'sso-captain',
    permissions: [],
    teamId: 'team-1',
    username: 'captain',
    displayName: '队长',
    role: 'admin',
    enrollYear: 2023,
  };

  const sourceRepo = {
    findOne: async ({ where }: { where: { userId: string } }) =>
      source && source.userId === where.userId ? source : null,
  } as unknown as Repository<PunchGitHubSourceEntity>;

  const reportRepo = {
    findOne: async ({ where }: { where: Array<{ userId: string; weekKey: string }> }) =>
      reports.find((r) => where.some((w) => w.userId === r.userId && w.weekKey === r.weekKey)) ?? null,
    find: async () => [...reports],
    create: (partial: Partial<PunchWeeklyReportRefEntity>) =>
      Object.assign(new PunchWeeklyReportRefEntity(), partial),
    save: async (entity: PunchWeeklyReportRefEntity) => {
      const idx = reports.findIndex((r) => r.id === entity.id);
      if (idx >= 0) reports[idx] = entity;
      else reports.push(entity);
      return entity;
    },
  } as unknown as Repository<PunchWeeklyReportRefEntity>;

  const adjRepo = {
    find: async () => [],
  } as unknown as Repository<PunchDurationAdjustmentEntity>;

  const userEntity = Object.assign(new PunchUserEntity(), {
    id: member.userId,
    username: member.username,
    displayName: member.displayName,
    role: 'member' as const,
    status: 'active' as const,
    teamId: member.teamId,
    enrollYear: member.enrollYear,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
  });

  const userRepo = {
    find: async () => [userEntity],
  } as unknown as Repository<PunchUserEntity>;

  const attendanceService = {
    getMyWeeklySummary: async () => ({ totalDurationSeconds: 9000, qualified: false }),
  } as unknown as PunchAttendanceService;

  const controller = new PunchWeeklyReportsController(
    sourceRepo,
    reportRepo,
    adjRepo,
    userRepo,
    attendanceService,
  );

  return { controller, member, captain, reports };
}

describe('PunchWeeklyReportsController', () => {
  it('支持 Orbit 客户端直接提交周报正文（无需绑定 GitHub 仓库），并可回读与在管理端查看', async () => {
    const { controller, member, captain } = createFixture();

    const saved = await controller.upsertMyWeeklyReport(member, '2026-W49', {
      content: '  本周完成了工作室名片卡横向滚动优化与周报接口修复。\n下周继续推进测试。  ',
    });

    expect(saved.week).toBe('2026-W49');
    expect(saved.item.status).toBe('generated');
    expect(saved.item.content).toBe('本周完成了工作室名片卡横向滚动优化与周报接口修复。\n下周继续推进测试。');
    expect(saved.item.githubPath).toBeNull();
    expect(saved.item.rawUrl).toBeNull();
    expect(saved.item.submittedAt).toBeTruthy();

    const fetched = await controller.getMyWeeklyReport(member, '2026-W49');
    expect(fetched.week).toBe('2026-W49');
    expect(fetched.item?.content).toBe(saved.item.content);
    expect(fetched.item?.week).toBe('2026-W49');

    const adminList = await controller.listAdminWeeklyReports(captain, '2026-W49');
    expect(adminList.items).toHaveLength(1);
    expect(adminList.items[0]?.status).toBe('generated');
    expect(adminList.items[0]?.content).toBe(saved.item.content);
    expect(adminList.items[0]?.report?.content).toBe(saved.item.content);
  });

  it('空正文且无 GitHub 引用时仍拒绝生成态周报；未成对提供 githubPath/rawUrl 时拒绝', async () => {
    const { controller, member } = createFixture();

    await expect(
      controller.upsertMyWeeklyReport(member, '2026-W49', { content: '   ', status: 'generated' }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.upsertMyWeeklyReport(member, '2026-W49', {
        content: '有效正文',
        githubPath: 'weekly/2026-W49.md',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('保留 GitHub 引用周报的严格同源校验，即使同时提供正文也不可绕过', async () => {
    const source = Object.assign(new PunchGitHubSourceEntity(), {
      id: 'src-1',
      userId: 'user-1',
      repoUrl: 'https://github.com/lec-org/weekly-notes',
      branch: 'main',
      indexPath: 'lecpunch/index.json',
      accessMode: 'public' as const,
      enabled: true,
      siteUrl: null,
      verifiedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const { controller, member } = createFixture({ source });

    const ok = await controller.upsertMyWeeklyReport(member, '2026-W49', {
      githubPath: 'weekly/2026-W49.md',
      rawUrl: 'https://raw.githubusercontent.com/lec-org/weekly-notes/main/weekly/2026-W49.md',
      dailyLogCount: 5,
      status: 'generated',
    });
    expect(ok.item.githubPath).toBe('weekly/2026-W49.md');
    expect(ok.item.dailyLogCount).toBe(5);

    // 二次仅更新正文时，不覆盖已有的 dailyLogCount 与 GitHub 引用
    const updated = await controller.upsertMyWeeklyReport(member, '2026-W49', {
      content: '补充正文摘要',
    });
    expect(updated.item.content).toBe('补充正文摘要');
    expect(updated.item.dailyLogCount).toBe(5);
    expect(updated.item.githubPath).toBe('weekly/2026-W49.md');

    // 伪造 rawUrl 即使带正文也必须被拦截
    await expect(
      controller.upsertMyWeeklyReport(member, '2026-W49', {
        content: '正常正文',
        githubPath: 'weekly/2026-W49.md',
        rawUrl: 'https://raw.githubusercontent.com/evil/repo/main/weekly/2026-W49.md',
      }),
    ).rejects.toThrow(BadRequestException);

    // 重置为 missing 时清空引用、正文与日报计数
    const cleared = await controller.upsertMyWeeklyReport(member, '2026-W49', {
      status: 'missing',
    });
    expect(cleared.item.status).toBe('missing');
    expect(cleared.item.content).toBeNull();
    expect(cleared.item.githubPath).toBeNull();
    expect(cleared.item.rawUrl).toBeNull();
    expect(cleared.item.dailyLogCount).toBe(0);
  });
});
