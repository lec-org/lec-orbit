import { beforeAll, afterAll, expect, mock, spyOn, test } from 'bun:test';
import axios, { AxiosError } from 'axios';
import { ORBIT_ENDPOINTS } from '../src/shared/env';

const stamp = '2026-12-03T16:00:00.000Z';
const raw = {
  attendance: { hasActiveSession: true, session: { id: '会话', elapsedSeconds: 43 }, todayDurationSeconds: 75 },
  teamActive: { items: [{ memberKey: '甲', realName: '甲', checkInAt: stamp }], isFever: true, feverThreshold: 4 },
  weeklyStats: { items: [{ weekKey: '周', totalDurationSeconds: 88, weeklyGoalSeconds: 99 }] },
  records: { items: [{ id: '记录', checkInAt: stamp, durationSeconds: 75, status: 'completed' }] },
  points: { wallet: { coinBalance: 13 } },
  teamRanking: { items: [{ memberKey: '甲', rank: 1 }] },
  teamEvents: { items: [{ id: '活动', eventAt: stamp }] },
  notifications: { items: [{ id: '通知', message: '正文', createdAt: stamp }] },
  myTitles: { weekKey: '周', displayTitles: [], hiddenTitleIds: [] },
};
const paths = [
  '/attendance/current',
  '/attendance/team-active',
  '/stats/me/weekly',
  '/records/me',
  '/points/me',
  '/stats/team/current-week',
  '/team-events/events',
  '/notifications/me',
  '/titles/me',
];
const announcements = [{ id: '公告', contentHtml: '<p>完整正文</p>', readCount: 1, totalCount: 1 }];
const notices = [{ id: '通知', body: '完整正文', payload: { 链接: '详情' } }];
const catalog = [{ id: '游戏' }],
  presence = [{ appId: '游戏', userId: '甲' }],
  leaderboard = { sort: 'composite', items: [{ rank: 1 }] };
const members = { items: [{ id: '成员' }] },
  weeklyDurations = { week: '2026-W48', items: [] };
const summary = { incomeCents: 197, netCents: 197 },
  entries = { items: [{ id: '流水', amountCents: 197 }] },
  trend = { items: [{ bucketKey: '周', incomeCents: 197 }] };
const fixtures: Record<string, unknown> = {
  ...Object.fromEntries(paths.map((p, i) => [p, Object.values(raw)[i]])),
  '/network-policy/current-status': { isAllowed: true },
  '/api/v1/announcements': { items: announcements },
  '/api/v1/notifications': { items: notices },
  '/api/v1/apps': { items: catalog },
  '/api/v1/apps/presence': { items: presence },
  '/api/v1/apps/leaderboard': leaderboard,
  '/users/admin/members': members,
  '/stats/admin/weekly-durations': weeklyDurations,
  '/team-ledger/admin/entries': entries,
  '/team-ledger/admin/summary': summary,
  '/team-ledger/admin/trend': trend,
};
const calls: string[] = [];
const bases: string[] = [];
let status: number | undefined;
let beforeHubResponse: Promise<void> | undefined;
let punch: typeof import('../src/services/punchApi').punchApi;
let orbit: typeof import('../src/services/orbitServerApi').orbitServerApi;
const oldAdapter = axios.defaults.adapter;
beforeAll(async () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { orbit: { auth: { getApiToken: async () => '本地凭证' } } },
  });
  axios.defaults.adapter = async (config) => {
    const url = config.url!;
    calls.push(url);
    bases.push(config.baseURL!);
    if (url === '/api/v1/hub/overview') await beforeHubResponse;
    const aggregate = url.endsWith('overview') || url === '/dashboard/today';
    if (aggregate && (status === -1 || status === -2))
      throw new AxiosError('连接失败', status === -1 ? 'ECONNABORTED' : 'ERR_NETWORK', config);
    const response = {
      data: fixtures[url],
      status: aggregate && status ? status : 200,
      statusText: '',
      headers: {},
      config,
    };
    if (response.status >= 400) throw new AxiosError('请求失败', undefined, config, undefined, response);
    return response;
  };
  ({ punchApi: punch } = await import('../src/services/punchApi'));
  ({ orbitServerApi: orbit } = await import('../src/services/orbitServerApi'));
  axios.defaults.adapter = oldAdapter;
});
afterAll(() => {
  mock.restore();
});
async function legacyDashboard() {
  return Promise.allSettled([
    punch.fetchAttendance(),
    punch.fetchTeamActiveSnapshot(),
    punch.fetchMyWeeklyStats(),
    punch.fetchMyRecords(30),
    punch.fetchPoints(),
    punch.fetchTeamWeeklyRanking(),
    punch.fetchTeamEvents(),
    punch.fetchNotifications('all', 30),
    punch.fetchMyTitles(),
  ]);
}
test('考勤和心跳区分服务端未提供秒数与实际零秒', async () => {
  const route = '/attendance/current';
  const old = fixtures[route];
  try {
    fixtures[route] = { isCheckedIn: true, checkedInAt: stamp };
    fixtures['/attendance/keepalive'] = {};
    expect((await punch.fetchAttendance()).currentSessionSeconds).toBeUndefined();
    expect((await punch.sendAttendanceKeepAlive()).elapsedSeconds).toBeUndefined();
    fixtures[route] = { hasActiveSession: true, session: { checkInAt: stamp, elapsedSeconds: 0 } };
    fixtures['/attendance/keepalive'] = { elapsedSeconds: 0 };
    expect((await punch.fetchAttendance()).currentSessionSeconds).toBe(0);
    expect((await punch.sendAttendanceKeepAlive()).elapsedSeconds).toBe(0);
  } finally {
    fixtures[route] = old;
    delete fixtures['/attendance/keepalive'];
  }
});

test('旧版读取贯通九段考勤适配、工坊、公告详情和两类管理视图', async () => {
  const result = await legacyDashboard();
  expect(result.every((r) => r.status === 'fulfilled')).toBe(true);
  expect(result[0]).toMatchObject({
    value: { isCheckedIn: true, currentSessionSeconds: 43, todayDurationSeconds: 75 },
  });
  expect(result[1]).toMatchObject({ value: { isFever: true, feverThreshold: 4 } });
  expect(result[4]).toMatchObject({ value: { totalPoints: 13 } });
  expect(await orbit.listAnnouncements()).toEqual(announcements as never);
  expect(await orbit.listNotifications()).toEqual(notices as never);
  expect(await orbit.listMiniApps()).toEqual(catalog as never);
  expect(await orbit.listMiniAppPresence()).toEqual(presence as never);
  expect(await orbit.getMiniAppLeaderboard()).toEqual(leaderboard as never);
  expect(await punch.fetchAdminMembers()).toEqual(members.items as never);
  expect(await punch.fetchAdminWeeklyDurations()).toEqual(weeklyDurations as never);
  expect(await punch.fetchAdminLedgerEntries()).toEqual(entries.items as never);
  expect(await punch.fetchAdminLedgerSummary()).toEqual(summary as never);
  expect(await punch.fetchAdminLedgerTrend()).toEqual(trend.items as never);
});

const routes = [
  '/dashboard/today',
  '/api/v1/hub/overview',
  '/api/v1/inbox/overview',
  '/admin/attendance/overview',
  '/team-ledger/admin/overview',
];
Object.assign(fixtures, {
  [routes[0]!]: raw,
  [routes[1]!]: { catalog, presence, leaderboard },
  [routes[2]!]: { announcements, notifications: notices },
  [routes[3]!]: { members, weeklyDurations },
  [routes[4]!]: { summary, entries },
});
async function overview(i: number) {
  switch (i) {
    case 0:
      return Promise.all(
        (await punch.fetchDashboardToday()).map((r) => {
          if (r.status === 'rejected') throw r.reason;
          return r.value;
        }),
      );
    case 1:
      return Promise.all(Object.values(orbit.fetchHubOverview()));
    case 2: {
      const parts = await orbit.fetchInboxOverview();
      if (parts.announcements.status === 'rejected') throw parts.announcements.reason;
      if (parts.notifications.status === 'rejected') throw parts.notifications.reason;
      return { announcements: parts.announcements.value, notifications: parts.notifications.value };
    }
    case 3: {
      const parts = punch.fetchAttendanceOverview('2026-W48');
      const [members, weeklyDurations] = await Promise.all([parts.members, parts.weeklyDurations]);
      return { members, weeklyDurations };
    }
    default: {
      const parts = punch.fetchLedgerOverview({ view: 'entries' });
      const [summary, entries] = await Promise.all([parts.summary, parts.entries]);
      return { summary, entries };
    }
  }
}
const originalBases = { punchApiBase: ORBIT_ENDPOINTS.punchApiBase, orbitApiBase: ORBIT_ENDPOINTS.orbitApiBase };
afterAll(() => Object.assign(ORBIT_ENDPOINTS, originalBases));
for (const [i, path] of routes.entries()) {
  test(`${path} 聚合与旧值逐字段相同，鉴权、暂时失败不会触发散接口`, async () => {
    const expected = [
      (await legacyDashboard()).map((r) => (r.status === 'fulfilled' ? r.value : null)),
      [catalog, presence, leaderboard],
      { announcements, notifications: notices },
      { members: members.items, weeklyDurations },
      { summary, entries: entries.items },
    ][i];
    for (const code of [401, 403, 500, 502, 503, -1, -2, 0]) {
      status = code;
      calls.length = 0;
      if (code) await expect(overview(i)).rejects.toMatchObject({ status: code > 0 ? code : undefined });
      else expect(await overview(i)).toEqual(expected as never);
      expect(calls).toEqual([path!]);
    }
  });
  for (const code of [404, 405, 501])
    test(`${path} 遇到 ${code} 回退并按基址记忆`, async () => {
      ORBIT_ENDPOINTS.punchApiBase = ORBIT_ENDPOINTS.orbitApiBase = 'https://本地测试.invalid/' + i + '/' + code;
      status = code;
      calls.length = 0;
      const first = await overview(i);
      expect(calls.filter((p) => p === path)).toHaveLength(1);
      expect(calls).toHaveLength([9, 3, 2, 2, 2][i]! + 1);
      calls.length = 0;
      expect(await overview(i)).toEqual(first);
      expect(calls).not.toContain(path!);
      Object.assign(ORBIT_ENDPOINTS, originalBases);
      status = undefined;
    });
}

test('切换服务地址后，回退散接口也发送到新基址', async () => {
  ORBIT_ENDPOINTS.orbitApiBase = 'https://服务迁移.invalid';
  status = 404;
  await orbit.fetchInboxOverview();
  expect(bases.slice(-3)).toEqual(Array(3).fill(ORBIT_ENDPOINTS.orbitApiBase));
  Object.assign(ORBIT_ENDPOINTS, originalBases);
  status = undefined;
});

test('真实 Store 在聚合和散接口模式得到相同的工坊、通知中心、考勤、SQLite 和托盘状态', async () => {
  const { getOrbitClient } = await import('../src/services/orbitClient');
  const { useOrbitStore: store } = await import('../src/stores/useOrbitStore');
  const original = window.orbit;
  delete window.orbit;
  const fallback = getOrbitClient();
  const tray = mock(async () => {}),
    cache = mock(async () => {});
  window.orbit = {
    ...fallback,
    auth: { ...fallback.auth, getApiToken: async () => '本地' },
    storage: { ...fallback.storage, setCache: cache },
    system: { ...fallback.system, updateTrayPunch: tray },
  };
  const network = spyOn(punch, 'fetchNetworkStatus').mockResolvedValue({ allowed: true } as never);
  // 在同一采样时刻比较兼容考勤快照及其 SQLite 缓存。
  spyOn(Date, 'now').mockReturnValue(Date.now());
  const snapshots: unknown[] = [];
  try {
    for (const support of [true, false]) {
      ORBIT_ENDPOINTS.punchApiBase = ORBIT_ENDPOINTS.orbitApiBase = 'https://本地.invalid/状态/' + support;
      status = support ? undefined : 404;
      store.setState(
        { ...store.getInitialState(), auth: { authenticated: true, profile: { subject: '甲' } } as never },
        true,
      );
      calls.length = 0;
      await Promise.all([
        store.getState().refreshPunchData(),
        store.getState().refreshHubData(),
        store.getState().refreshOrbitCenter(),
      ]);
      const state = store.getState();
      snapshots.push(
        Object.fromEntries(
          [
            'hubCatalog',
            'hubPresence',
            'hubLeaderboard',
            'hubError',
            'hubLoading',
            'orbitAnnouncements',
            'orbitNotifications',
            'orbitServerOnline',
            'punchLoading',
            'punchError',
            'attendance',
            'teamActive',
            'weeklyStats',
            'records',
            'points',
            'teamRanking',
            'teamEvents',
            'notifications',
            'myTitles',
            'networkStatus',
            'feverActive',
            'feverThreshold',
          ].map((key) => [key, state[key as keyof typeof state]]),
        ),
      );
      expect(calls.length).toBe(support ? 3 : 17);
    }
    expect(snapshots[0]).toEqual(snapshots[1]);
    expect(tray.mock.calls[0]).toEqual(tray.mock.calls[1]);
    expect(tray).toHaveBeenCalledTimes(2);
    expect(cache.mock.calls[0]).toEqual(cache.mock.calls[1]);
    expect(cache).toHaveBeenCalledTimes(2);
    expect(network).toHaveBeenCalledTimes(2);

    status = undefined;
    Object.assign(ORBIT_ENDPOINTS, originalBases);
    fixtures['/dashboard/today'] = { ...raw, errors: { points: { status: 401, message: '请重新登录' } } };
    const toast = spyOn(await import('../src/services/orbitToast'), 'notifyToast').mockImplementation(() => {});
    spyOn(console, 'error').mockImplementation(() => {});
    store.setState({ points: { totalPoints: 81 }, teamRanking: [] });
    await store.getState().refreshPunchData();
    expect(store.getState().points).toEqual({ totalPoints: 81 });
    expect(store.getState().teamRanking[0]?.rank).toBe(1);
    expect(toast.mock.calls[0]?.[0]).toMatchObject({
      title: 'LecPunch 鉴权失败（401）',
      description: '请重新登录',
    });
    fixtures['/dashboard/today'] = raw;
    const retry = spyOn(store.getState(), 'refreshPunchData').mockResolvedValue(true);
    store.setState({ cardGame: {} as never });
    store.getState().syncStaleData(1_000_000_000);
    expect(retry).toHaveBeenCalledTimes(1);
  } finally {
    window.orbit = original;
    status = undefined;
    Object.assign(ORBIT_ENDPOINTS, originalBases);
    mock.restore();
  }
});

test('同一未知基址并发加载不同周，仅探测一次，旧服务分别按自己的周回退', async () => {
  ORBIT_ENDPOINTS.punchApiBase = 'https://并发探测.invalid';
  calls.length = 0;
  status = 404;
  try {
    const first = punch.fetchAttendanceOverview('2026-W48');
    const second = punch.fetchAttendanceOverview('2026-W49');
    await Promise.all([first.members, first.weeklyDurations, second.members, second.weeklyDurations]);
    expect(calls.filter((p) => p === '/admin/attendance/overview')).toHaveLength(1);
    expect(calls.filter((p) => p === '/stats/admin/weekly-durations')).toHaveLength(2);
  } finally {
    Object.assign(ORBIT_ENDPOINTS, originalBases);
    status = undefined;
  }
});

test('工坊探测在离页后返回 404，记住能力并只在复访时发三条旧请求', async () => {
  const { useOrbitStore: store } = await import('../src/stores/useOrbitStore');
  const { getOrbitClient } = await import('../src/services/orbitClient');
  const original = window.orbit;
  delete window.orbit;
  const bridge = getOrbitClient();
  window.orbit = { ...bridge, auth: { ...bridge.auth, getApiToken: async () => '本地' } };
  const gate = Promise.withResolvers<void>();
  beforeHubResponse = gate.promise;
  ORBIT_ENDPOINTS.orbitApiBase = 'https://工坊离页.invalid';
  status = 404;
  calls.length = 0;
  const legacy = ['/api/v1/apps', '/api/v1/apps/presence', '/api/v1/apps/leaderboard'];
  try {
    store.setState({ ...store.getInitialState(), activeTab: 'hub',
      auth: { authenticated: true, profile: { subject: '成员' } } as never }, true);
    const first = store.getState().refreshHubData();
    await new Promise(resolve => setImmediate(resolve));
    expect(calls).toContain(routes[1]!);
    store.getState().setActiveTab('inbox');
    gate.resolve();
    await first;
    expect(calls.filter(path => legacy.includes(path))).toEqual([]);
    expect(store.getState().hubError).toBeNull();
    store.getState().setActiveTab('hub');
    await store.getState().refreshHubData();
    expect(calls.filter(path => path === routes[1])).toHaveLength(1);
    expect(calls.filter(path => legacy.includes(path)).sort()).toEqual(legacy.sort());
    expect(store.getState().hubCatalog).toEqual(catalog as never);
  } finally {
    gate.resolve();
    beforeHubResponse = undefined;
    status = undefined;
    window.orbit = original;
    Object.assign(ORBIT_ENDPOINTS, originalBases);
  }
});
