import 'reflect-metadata';
import { expect, it, mock } from 'bun:test';
import { OrbitPermission } from '../src/modules/auth/auth.types.js';
import { MiniAppsController } from '../src/modules/miniapps/miniapps.controller.js';
import { AnnouncementsController } from '../src/modules/announcements/announcements.controller.js';
import { NotificationsController } from '../src/modules/notifications/notifications.controller.js';
import { PunchAttendanceController } from '../src/modules/punch/punch-attendance.controller.js';
import { PunchRecordsController } from '../src/modules/punch/punch-records.controller.js';
import { PunchUsersController } from '../src/modules/punch/punch-users.controller.js';
import { PunchStatsAssessmentController } from '../src/modules/punch/punch-stats-assessment.service.js';
import { PunchTeamOpsController } from '../src/modules/punch/punch-team-ops.controller.js';

const viewer = { userId: '成员', teamId: '团队', enrollYear: 2026 } as never;
const catalog = [{ id: '游戏', pendingVersion: null }];
const presence = [{ appId: '游戏', userId: '成员' }];
const board = { sort: 'plays', items: [{ rank: 1, activePlayerCount: 1 }] };
const announcements = [
  { id: '公告', contentHtml: '<p>完整正文</p>', readCount: 1, totalCount: 1, isReadByMe: true },
];
const notifications = [{ id: '通知', body: '正文', payload: { key: '详情' } }];
const events = [{ id: '活动' }];
const records = [{ id: '打卡', status: 'invalidated', durationSeconds: 15 }];
const session = { id: '当前打卡' };
const active = { items: [{ memberKey: '成员' }], isFever: true, feverThreshold: 4 };
const durations = { items: [{ userId: '成员' }], week: '2026-W48' };
const ranking = { items: [{ userId: '成员', rank: 1 }] };
const listForUser = mock(async () => notifications);
const service = { list: mock(async () => catalog) };
const engagement = { listActivePresence: mock(async () => presence), getLeaderboard: mock(async () => board) };
const hub = new MiniAppsController(service as never, engagement as never);
const ann = Object.assign(Object.create(AnnouncementsController.prototype), {
  service: { list: () => announcements },
  notifications: { listForUser },
});
const inbox = new NotificationsController({ listForUser } as never);
const stats = new PunchStatsAssessmentController(
  {
    getUserWeeklyHistory: () => records,
    getTeamCurrentWeekRanking: () => ranking,
    getAdminTeamWeeklyDurations: () => durations,
  } as never,
  {} as never,
);
const team = Object.assign(Object.create(PunchTeamOpsController.prototype), {
  eventRepo: { find: () => events },
  queryScopedNotificationsWithAck: () => notifications,
});
const attendance = Object.assign(Object.create(PunchAttendanceController.prototype), {
  attendanceService: { getCurrentSession: () => session, getTeamActive: () => active },
});
const rec = Object.assign(Object.create(PunchRecordsController.prototype), {
  sessionRepo: { findAndCount: () => [records, 1] },
});
const users = new PunchUsersController({ listTeamMembers: () => [], getMemberKey: () => '成员' } as never);

it('旧工坊及通知中心读取使用当前身份，保留目录过滤、排行、正文和回执', async () => {
  expect<unknown>(await hub.list(viewer, 'miniapp', ' web ', '关键词', 'true', '1')).toEqual({ items: catalog });
  expect<unknown>(service.list.mock.calls[0]).toEqual([
    viewer,
    { type: 'miniapp', engine: 'web', q: '关键词', mine: true, pending: true },
  ]);
  expect<unknown>(await hub.listPresence(viewer)).toEqual({ items: presence });
  expect<unknown>(await hub.getLeaderboard(viewer, 'plays', 'all')).toEqual(board);
  expect<unknown>(await ann.list(viewer)).toEqual({ items: announcements });
  expect<unknown>(await inbox.list(viewer)).toEqual({ items: notifications });
});

it('旧考勤读取保留活动会话、狂热、已作废记录、分页及周统计', async () => {
  expect<unknown>(await attendance.getCurrent(viewer)).toEqual({ hasActiveSession: true, session });
  expect<unknown>(await attendance.getTeamActive(viewer)).toEqual(active);
  expect<unknown>(await rec.myRecords(viewer, '1', '30')).toEqual({
    items: records,
    total: 1,
    page: 1,
    pageSize: 30,
  });
  expect<unknown>((await stats.myWeekly(viewer)).items).toEqual(records);
  expect<unknown>(await stats.teamCurrentWeek(viewer)).toEqual(ranking);
  expect<unknown>(await team.listPublicEvents(viewer)).toEqual({ items: events });
  expect<unknown>(await team.myNotifications(viewer, 'all', '30')).toMatchObject({ items: notifications });
  expect<unknown>(await stats.adminTeamWeeklyDurations(viewer, '2026-W48')).toEqual(durations);
  expect<unknown>(await users.listMembers(viewer)).toEqual({ items: [] });
});

it('工坊聚合共享一次按身份过滤的在线快照，通知聚合保留完整正文', async () => {
  const prior = engagement.listActivePresence.mock.calls.length;
  const data = await hub.overview(viewer, { sort: 'plays', mine: '1', q: '关键词' });
  expect<unknown>(data).toMatchObject({ catalog, presence, leaderboard: board, errors: {} });
  expect<unknown>(engagement.listActivePresence.mock.calls.length - prior).toBe(1);
  expect<unknown>(await ann.inboxOverview(viewer)).toMatchObject({ announcements, notifications });
});

it('今日摘要的每段与旧接口相同，局部鉴权失败保留其余八段', async () => {
  const { PunchOverviewController } = await import('../src/modules/punch/punch-overview.controller.js');
  const { UnauthorizedException } = await import('@nestjs/common');
  const { PunchPointsController } = await import('../src/modules/punch/punch-points.service.js');
  const { PunchTitlesController } = await import('../src/modules/punch/punch-titles.service.js');
  const handlers = new Map<unknown, unknown>([
    [PunchAttendanceController, attendance],
    [PunchRecordsController, rec],
    [PunchTeamOpsController, team],
    [PunchStatsAssessmentController, stats],
    [PunchUsersController, users],
    [PunchPointsController, { getMine: () => ({ totalPoints: 42 }) }],
    [
      PunchTitlesController,
      {
        getMine: () => {
          throw new UnauthorizedException('登录失效');
        },
      },
    ],
  ]);
  const api = new PunchOverviewController({ get: (key: unknown) => handlers.get(key) } as never);
  const data = await api.today(viewer);
  expect<unknown>(data).toMatchObject({
    attendance: await attendance.getCurrent(viewer),
    teamActive: active,
    records: await rec.myRecords(viewer, '1', '30'),
    weeklyStats: await stats.myWeekly(viewer),
    points: { totalPoints: 42 },
    teamRanking: ranking,
    teamEvents: { items: events },
    notifications: await team.myNotifications(viewer, 'all', '30'),
    errors: { myTitles: { status: 401, message: '登录失效' } },
  });
  expect<unknown>(await api.attendanceOverview(viewer, '2026-W48')).toMatchObject({
    members: { items: [] },
    weeklyDurations: durations,
  });
  expect<unknown>(Reflect.getMetadata('__guards__', PunchOverviewController).map((g: Function) => g.name)).toEqual(
    ['PunchAuthGuard'],
  );
});

it('账本聚合只计算当前视图，汇总沿用有效流水口径', async () => {
  const ctl = Object.assign(Object.create(PunchTeamOpsController.prototype), {
    ledgerSummary: mock(async () => ({ netCents: 99 })),
    ledgerTrend: mock(async () => ({ items: ['趋势'] })),
    listLedger: mock(async () => ({ items: ['明细'] })),
  });
  expect<unknown>(
    await ctl.ledgerOverview(viewer, { view: 'entries', from: '起', to: '止', status: 'voided' }),
  ).toMatchObject({ summary: { netCents: 99 }, entries: { items: ['明细'] } });
  expect<unknown>(ctl.ledgerSummary.mock.calls[0]).toEqual([viewer, '起', '止', 'active']);
  expect<unknown>(ctl.ledgerTrend).not.toHaveBeenCalled();
  expect<unknown>(await ctl.ledgerOverview(viewer, { view: 'trend' })).toMatchObject({
    trend: { items: ['趋势'] },
  });
  expect<unknown>(ctl.listLedger).toHaveBeenCalledTimes(1);
});

it('正式成员的在线快照隐藏测试作者作品，测试号可见自己且不抬高摘要计数', async () => {
  const { MiniAppsEngagementService } = await import('../src/modules/miniapps/miniapps-engagement.service.js');
  const rows = [
    { userId: '正式', appId: '测试作品' },
    { userId: '正式', appId: '公开' },
    { userId: '测试', appId: '公开' },
  ].map((e) => ({ ...e, startedAt: 0 }));
  const service: InstanceType<typeof MiniAppsEngagementService> = Object.assign(
    Object.create(MiniAppsEngagementService.prototype),
    {
      readAllPresence: () => rows,
      memberRepo: {
        find: () => [
          { userId: '测试', isTestAccount: true },
          { userId: '正式', isTestAccount: false },
        ],
      },
      appRepo: {
        find: () => [
          { id: '测试作品', ownerId: '测试' },
          { id: '公开', ownerId: '正式' },
        ],
      },
    },
  );
  const counts = new Map<string, number>();
  expect((await service.listActivePresence({ userId: '正式' }, counts)).map((e) => e.appId)).toEqual(['公开']);
  expect([...counts]).toEqual([['公开', 1]]);
  expect(await service.listActivePresence({ userId: '测试', isTestAccount: true })).toHaveLength(3);
});

it('五条聚合路由使用各自守卫，普通成员访问两条管理聚合均返回 403', async () => {
  const { Reflector } = await import('@nestjs/core');
  const { PunchAuthGuard } = await import('../src/modules/punch/punch-auth.guard.js');
  const { PunchOverviewController } = await import('../src/modules/punch/punch-overview.controller.js');
  const guard = new PunchAuthGuard(
    { verifyToken: async () => ({ userId: '甲', permissions: [], isStudio: true }) } as never,
    new Reflector(),
    { findOne: async () => ({ id: '甲', role: 'member', status: 'active' }) } as never,
    {} as never,
    { mergeLegacyAccountIfNeeded: async () => {} } as never,
    { findOne: async () => null } as never,
  );
  for (const [ctor, method, path, guards] of [
    [MiniAppsController, hub.overview, 'api/v1/hub/overview', ['SsoAuthGuard']],
    [AnnouncementsController, ann.inboxOverview, 'api/v1/inbox/overview', ['SsoAuthGuard']],
    [PunchOverviewController, PunchOverviewController.prototype.today, 'dashboard/today', ['PunchAuthGuard']],
    [
      PunchOverviewController,
      PunchOverviewController.prototype.attendanceOverview,
      'admin/attendance/overview',
      ['PunchAuthGuard'],
    ],
    [PunchTeamOpsController, team.ledgerOverview, 'team-ledger/admin/overview', ['PunchAuthGuard']],
  ] as const) {
    expect(
      [Reflect.getMetadata('path', ctor), Reflect.getMetadata('path', method)].join('/').replace(/^\/+/, ''),
    ).toBe(path);
    expect(Reflect.getMetadata('__guards__', ctor).map((g: Function) => g.name)).toEqual(guards);
    if (!path.includes('admin/')) continue;
    const context = {
      getHandler: () => method,
      getClass: () => ctor,
      switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: 'Bearer 本地' }, method: 'GET' }) }),
    };
    await expect(guard.canActivate(context as never)).rejects.toMatchObject({ status: 403 });
  }
});

it('通过 Nest HTTP 入口验证五个聚合路由、旧路径与考勤、账本权限隔离', async () => {
  const { Test } = await import('@nestjs/testing');
  const { NodeAdapter } = await import('@nestjs/platform-node');
  const { getRepositoryToken } = await import('@nestjs/typeorm');
  const { UnauthorizedException } = await import('@nestjs/common');
  const { AuthService } = await import('../src/modules/auth/auth.service.js');
  const { PunchAuthGuard } = await import('../src/modules/punch/punch-auth.guard.js');
  const { PunchOverviewController } = await import('../src/modules/punch/punch-overview.controller.js');
  const { PunchPointsController } = await import('../src/modules/punch/punch-points.service.js');
  const { PunchTitlesController } = await import('../src/modules/punch/punch-titles.service.js');
  const { PunchUserEntity } = await import('../src/modules/punch/entities/punch-core.entities.js');
  const { MiniAppsService } = await import('../src/modules/miniapps/miniapps.service.js');
  const { MiniAppsEngagementService } = await import('../src/modules/miniapps/miniapps-engagement.service.js');
  const { NotificationsService } = await import('../src/modules/notifications/notifications.service.js');
  const { AnnouncementsService } = await import('../src/modules/announcements/announcements.service.js');
  const { RosterService } = await import('../src/modules/roster/roster.service.js');
  const { APP_CONFIG } = await import('../src/config/env.config.js');
  const { EconomyLedgerService } = await import('../src/modules/economy/economy-ledger.service.js');
  const dependencies = new Map<unknown, unknown>([
    [MiniAppsService, service],
    [MiniAppsEngagementService, engagement],
    [NotificationsService, { listForUser }],
    [AnnouncementsService, { list: () => announcements }],
    [APP_CONFIG, { nodeEnv: 'test' }],
    [RosterService, { isUserTestAccount: async () => false, upsertFromAuth: async () => {} }],
    [
      getRepositoryToken(PunchUserEntity),
      {
        findOne: async () => ({ id: '成员', teamId: '团队', status: 'active', role: 'member' }),
        save: async () => {},
      },
    ],
    [EconomyLedgerService, { mergeLegacyAccountIfNeeded: async () => {} }],
    [
      AuthService,
      {
        verifyToken: async (token: string) => {
          if (!token) throw new UnauthorizedException('缺少凭证');
          const permissions = [];
          if (token === 'captain') permissions.push(OrbitPermission.PunchAttendanceManage);
          if (token === 'economy-admin') permissions.push(OrbitPermission.PunchLedgerManage);
          return { userId: '成员', permissions, isStudio: true, isCaptain: token === 'captain' };
        },
      },
    ],
  ]);
  const module = await Test.createTestingModule({
    controllers: [
      MiniAppsController,
      AnnouncementsController,
      NotificationsController,
      PunchOverviewController,
      PunchTeamOpsController,
      PunchUsersController,
      PunchRecordsController,
      PunchStatsAssessmentController,
      PunchPointsController,
      PunchTitlesController,
      PunchAttendanceController,
    ],
    providers: [PunchAuthGuard],
  })
    .useMocker((token) => dependencies.get(token) ?? { findOne: async () => null })
    .compile();
  const app = module.createNestApplication(new NodeAdapter(), { logger: false });
  try {
    Object.assign(module.get(PunchTeamOpsController), {
      ledgerSummary: async () => ({ netCents: 99 }),
      listLedger: async () => ({ items: [] }),
      listPublicEvents: team.listPublicEvents.bind(team),
      myNotifications: team.myNotifications.bind(team),
    });
    Object.assign(module.get(PunchAttendanceController), {
      getCurrent: attendance.getCurrent.bind(attendance),
      getTeamActive: attendance.getTeamActive.bind(attendance),
    });
    Object.assign(module.get(PunchUsersController), { listMembers: users.listMembers.bind(users) });
    Object.assign(module.get(PunchRecordsController), { myRecords: rec.myRecords.bind(rec) });
    Object.assign(module.get(PunchStatsAssessmentController), {
      myWeekly: stats.myWeekly.bind(stats),
      teamCurrentWeek: stats.teamCurrentWeek.bind(stats),
      adminTeamWeeklyDurations: stats.adminTeamWeeklyDurations.bind(stats),
    });
    Object.assign(module.get(PunchPointsController), { getMine: () => ({ totalPoints: 5 }) });
    Object.assign(module.get(PunchTitlesController), { getMine: () => ({ displayTitles: [] }) });
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();
    const read = (path: string, token = 'member') =>
      fetch(base + path, { headers: token ? { authorization: 'Bearer ' + token } : {} });
    for (const path of [
      '/api/v1/hub/overview',
      '/api/v1/inbox/overview',
      '/dashboard/today',
      '/admin/attendance/overview',
      '/team-ledger/admin/overview',
    ]) {
      expect((await read(path, '')).status).toBe(401);
      expect((await read(path)).status).toBe(path.includes('/admin/') ? 403 : 200);
      expect((await read(path, 'captain')).status).toBe(path.includes('team-ledger') ? 403 : 200);
      expect((await read(path, 'economy-admin')).status).toBe(path.includes('admin/attendance') ? 403 : 200);
    }
    expect(await (await read('/api/v1/apps')).json()).toEqual({ items: catalog });
    expect(await (await read('/api/v1/apps/leaderboard')).json()).toEqual(board);
    expect(await (await read('/dashboard/today')).json()).toMatchObject({
      errors: {},
      teamActive: active,
      points: { totalPoints: 5 },
      myTitles: { displayTitles: [] },
    });
  } finally {
    await app.close();
  }
});

async function createHubFixture() {
  const { MiniAppsService } = await import('../src/modules/miniapps/miniapps.service.js');
  const { MiniAppsEngagementService } = await import('../src/modules/miniapps/miniapps-engagement.service.js');
  const game = {
    id: '作品',
    ownerId: '甲',
    name: '作品',
    type: 'minigame',
    status: 'published',
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
  const builder = (items: unknown[], rows: unknown[] = []) => ({
    where() {
      return this;
    },
    andWhere() {
      return this;
    },
    select() {
      return this;
    },
    addSelect() {
      return this;
    },
    groupBy() {
      return this;
    },
    orderBy() {
      return this;
    },
    addOrderBy() {
      return this;
    },
    getMany: async () => items,
    getRawMany: async () => rows,
  });
  const appRepo = { createQueryBuilder: () => builder([game]), find: () => [game] };
  const read = mock(async () => [
    { userId: '甲', appId: '作品', startedAt: 0 },
    { userId: '测试', appId: '作品', startedAt: 1 },
  ]);
  const engagement = Object.assign(Object.create(MiniAppsEngagementService.prototype), {
    appRepo,
    readAllPresence: read,
    memberRepo: {
      find: () => [
        { userId: '甲', isTestAccount: false },
        { userId: '测试', isTestAccount: true },
      ],
    },
    playRepo: { createQueryBuilder: () => builder([], [{ appId: '作品', uniquePlayers: 8 }]) },
    ratingRepo: {
      createQueryBuilder: () => builder([], [{ appId: '作品', avgRating: 4.5, ratingCount: 2 }]),
      find: () => [{ appId: '作品', score: 4, ratingChances: 1 }],
    },
  });
  const catalog = Object.assign(Object.create(MiniAppsService.prototype), {
    appRepo,
    engagementService: engagement,
    versionRepo: { createQueryBuilder: () => builder([]) },
  });
  const ctl = new MiniAppsController(catalog, engagement);
  return { ctl, engagement, read };
}

it('真实目录和排行榜共用一次在线读取，默认热门榜、测试玩家与作者可见性保持一致', async () => {
  const { ctl, read } = await createHubFixture();
  const data = await ctl.overview(viewer, {});
  expect(data.errors).toEqual({});
  expect(read).toHaveBeenCalledTimes(1);
  expect(data.presence?.map((p) => p.userId)).toEqual(['甲']);
  expect(data.catalog?.[0]?.activePlayerCount).toBe(1);
  expect(data.leaderboard?.items[0]?.activePlayerCount).toBe(1);
  expect(data.leaderboard?.sort).toBe('plays');
});

it('在线快照失败时仅在线段报错，目录和排行榜保留完整互动统计', async () => {
  const { ctl, engagement, read } = await createHubFixture();
  const data = await ctl.overview(viewer, {});
  read.mockRejectedValueOnce(new Error('在线服务超时'));
  const partial = await ctl.overview(viewer, {});
  const summary = { uniquePlayers: 8, avgRating: 4.5, ratingCount: 2, activePlayerCount: 0 };
  expect(Object.keys(partial.errors)).toEqual(['presence']);
  expect(partial.catalog?.[0]).toMatchObject({ id: '作品', ...summary, myRatingScore: 4, myRatingChances: 1 });
  expect(partial.leaderboard?.items).toEqual([{ ...data.leaderboard!.items[0], activePlayerCount: 0 }]);
  const summaries = await engagement.getCatalogSummaries('甲', ['作品'], Promise.reject(new Error('快照失效')));
  expect(summaries.get('作品')).toMatchObject(summary);
  expect(partial.catalog?.[0]?.id).toBe('作品');
  expect(partial.errors.presence?.status).toBe(500);
  expect(read).toHaveBeenCalledTimes(2);
});

it('分段 404 只表示业务数据缺失，成员及公告的其他分段仍可用', async () => {
  const { NotFoundException } = await import('@nestjs/common');
  const { PunchOverviewController } = await import('../src/modules/punch/punch-overview.controller.js');
  const api = new PunchOverviewController({
    get: (kind: unknown) =>
      kind === PunchUsersController
        ? users
        : {
            adminTeamWeeklyDurations: () => {
              throw new NotFoundException('周数据缺失');
            },
          },
  } as never);
  expect(await api.attendanceOverview(viewer)).toMatchObject({
    members: { items: [] },
    errors: { weeklyDurations: { status: 404 } },
  });
  const ctl = new AnnouncementsController(
    { list: () => announcements } as never,
    {
      listForUser: () => {
        throw new NotFoundException('通知数据缺失');
      },
    } as never,
  );
  expect(await ctl.inboxOverview(viewer)).toMatchObject({
    announcements,
    errors: { notifications: { status: 404 } },
  });
});
