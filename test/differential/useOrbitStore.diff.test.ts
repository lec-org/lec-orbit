import { describe, it, mock, spyOn, jest } from 'bun:test';
import {
  assertSameValue,
  normalizeValue,
  type StepOutcome,
} from '../../server/specs/differential/harness';

/**
 * 差分测试（Differential Testing）：useOrbitStore 旧实现 vs 当前实现。
 *
 * 通过 mock window.orbit / 外部 API / toast / launchHubApp，按同一组确定性场景驱动旧/新 Store：
 * - 每个动作的返回值与抛错
 * - 每步及关键节点的完整 Store 数据快照
 * - 外部依赖调用轨迹（bridge、punchApi、orbitServerApi、blogApi、toast、launchHubApp）
 */

const FIXED_NOW = new Date('2026-12-20T04:00:00.000Z');
const SESSION_NAV_KEY = 'orbit:session-nav:v1';

const guest: any = {
  authenticated: false,
  profile: null,
  isStudioMember: false,
  isAdmin: false,
};
const memberA: any = {
  authenticated: true,
  profile: {
    subject: 'A',
    username: 'alice',
    name: 'Alice',
    avatar: 'https://a.test/avatar.png',
    organizations: ['lec-studio'],
    organizationRoles: ['lec-studio:Admin'],
    roles: ['member'],
  },
  isStudioMember: true,
  isAdmin: false,
};
const memberB: any = {
  authenticated: true,
  profile: {
    subject: 'B',
    username: 'bob',
    name: 'Bob',
    avatar: 'https://b.test/avatar.png',
    organizations: ['lec-studio'],
    organizationRoles: ['lec-studio:Member'],
    roles: ['guest'],
  },
  isStudioMember: true,
  isAdmin: false,
};

type World = {
  trace: unknown[];
  toasts: Array<{ action?: { label: string; onClick: () => void }; title?: string }>;
  queues: Record<string, Array<{ value?: unknown; error?: unknown }>>;
  session: Map<string, string>;
  local: Map<string, string>;
  config: Record<string, any>;
  updateState: Record<string, any>;
  bridgeAuth: any;
  docState: Record<string, any>;
  blogState: Record<string, any>;
  docRecents: any[];
  cache: Record<string, any>;
  hubBuiltins: any[];
  hubInstalled: any[];
  hubRuntimeApps: any[];
  hubCatalogItems: any[];
  hubLeaderboardItems: any[];
  hubPresenceItems: any[];
  announcements: any[];
  notifications: any[];
  memberBlogs: any[];
  myBlog: any;
  blogPublicConfig: any;
  studioMembers: any[];
  attendance: any;
  cardGame: any;
  titles: any;
  teamActive: any[];
  weeklyStats: any;
  networkStatus: any;
  serverUser: any;
  punchUser: any;
  hubCatalogError?: string;
  inboxError?: string;
  inboxAnnouncementsStatus?: 'fulfilled' | 'rejected';
  inboxNotificationsStatus?: 'fulfilled' | 'rejected';
  calendarApplyResult: boolean;
  calendarOpened: boolean;
  hubLocalError?: string;
  permissionRequestCount: number;
};

let world: World;
let bridgeTarget: any;
let modules: any;

function serialize(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[depth]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'function') return '[fn]';
  if (typeof value !== 'object') return value;
  if (value instanceof Error) return { name: value.name, message: value.message };
  if (Array.isArray(value)) return value.map((item) => serialize(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    out[key] = serialize((value as Record<string, unknown>)[key], depth + 1);
  }
  return out;
}

function snapshotState(store: any) {
  return serialize(store.getState());
}

function traceCall(name: string, args: unknown[]) {
  world.trace.push([name, serialize(args)]);
}

function enqueue(name: string, ...items: Array<{ value?: unknown; error?: unknown }>) {
  world.queues[name] = [...(world.queues[name] ?? []), ...items];
}

function takeFromQueue(name: string, fallback: () => unknown) {
  const queue = world.queues[name];
  if (queue && queue.length > 0) {
    const item = queue.shift()!;
    if ('error' in item) return Promise.reject(item.error);
    return Promise.resolve(item.value);
  }
  try {
    return Promise.resolve(fallback());
  } catch (error) {
    return Promise.reject(error);
  }
}

function resetQueues() {
  world.queues = {};
  world.hubCatalogError = undefined;
  world.hubLocalError = undefined;
  world.inboxError = undefined;
  world.inboxAnnouncementsStatus = 'fulfilled';
  world.inboxNotificationsStatus = 'fulfilled';
  world.calendarApplyResult = false;
}

function fakeStorage(map: Map<string, string>) {
  return {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    clear: () => map.clear(),
  };
}

function makeSection(name: string, overrides: Record<string, (...args: any[]) => any> = {}) {
  const wrapped: Record<string, any> = {};
  for (const [key, fn] of Object.entries(overrides)) {
    wrapped[key] = (...args: unknown[]) => {
      traceCall(`bridge.${name}.${key}`, args);
      return fn(...args);
    };
  }
  return new Proxy(wrapped, {
    get(target, prop) {
      if (typeof prop !== 'string') return (target as any)[prop];
      if (prop in target) return target[prop];
      if (prop === 'then') return undefined;
      return (...args: unknown[]) => {
        traceCall(`bridge.${name}.${prop}`, args);
        return Promise.resolve(undefined);
      };
    },
  });
}

function makeBridge() {
  return {
    auth: makeSection('auth', {
      getState: () => Promise.resolve({ ...world.bridgeAuth }),
      retryRestore: () => takeFromQueue('auth.retryRestore', () => ({ ...world.bridgeAuth })),
      signOut: () => takeFromQueue('auth.signOut', () => guest),
      listStudioMembers: () => takeFromQueue('auth.listStudioMembers', () => ({ ok: true, items: world.studioMembers })),
    }),
    doc: makeSection('doc', {
      getState: () => Promise.resolve({ ...world.docState }),
      listRecents: () => takeFromQueue('doc.listRecents', () => world.docRecents),
      setOverlayVisible: () => Promise.resolve(undefined),
    }),
    blog: makeSection('blog', {
      getState: () => Promise.resolve({ ...world.blogState }),
    }),
    hub: makeSection('hub', {
      getRuntimeSnapshot: () => takeFromQueue('hub.getRuntimeSnapshot', () => ({ apps: world.hubRuntimeApps })),
      listBuiltins: () => takeFromQueue('hub.listBuiltins', () => world.hubBuiltins),
      listInstalled: () => takeFromQueue('hub.listInstalled', () => world.hubInstalled),
      setWorkspaceBounds: () => Promise.resolve(undefined),
      dispatchRealtimeEvent: () => Promise.resolve(undefined),
    }),
    storage: makeSection('storage', {
      getCache: (key: string) => Promise.resolve(world.cache[key] ?? null),
      setCache: (key: string, value: unknown) => {
        world.cache[key] = value;
        return Promise.resolve(undefined);
      },
    }),
    system: makeSection('system', {
      getConfig: () => Promise.resolve({ ...world.config }),
      updateConfig: (patch: Record<string, unknown>) => {
        world.config = { ...world.config, ...patch };
        return Promise.resolve({ ...world.config });
      },
      getUpdateState: () => Promise.resolve({ ...world.updateState }),
      updateTrayPunch: () => Promise.resolve(undefined),
      notify: () => Promise.resolve(undefined),
      openExternal: () => Promise.resolve(undefined),
    }),
    pet: makeSection('pet', {
      pushMessage: () => Promise.resolve(undefined),
    }),
    capsule: makeSection('capsule', {
      notifyUpdated: () => undefined,
    }),
  };
}

function defaultDashboard() {
  return [
    { status: 'fulfilled', value: world.attendance },
    { status: 'fulfilled', value: { items: world.teamActive, isFever: true, feverThreshold: 5 } },
    { status: 'fulfilled', value: world.weeklyStats },
    { status: 'fulfilled', value: [{ status: 'completed', checkInTime: '2026-12-20T01:00:00.000Z', durationSeconds: 300 }] },
    { status: 'fulfilled', value: { balance: 12, earned: 12, bonus: 0, spent: 0 } },
    { status: 'fulfilled', value: [{ userId: 'B', displayName: 'Bob' }] },
    { status: 'fulfilled', value: [{ id: 'evt-1', title: '活动' }] },
    { status: 'fulfilled', value: [{ id: 'punch-n1', status: 'unread', title: '通知' }] },
    { status: 'fulfilled', value: world.titles },
  ];
}

function installSpies(mods: any) {
  const spyMethod = (obj: any, objName: string, method: string, impl: (...args: any[]) => any) => {
    spyOn(obj, method).mockImplementation(((...args: any[]) => {
      traceCall(`${objName}.${method}`, args);
      return impl(...args);
    }) as any);
  };

  const { orbitServerApi, punchApi, blogApi } = mods.services;

  spyMethod(orbitServerApi, 'orbitServerApi', 'fetchCurrentUser', () => {
    world.permissionRequestCount += 1;
    return Promise.resolve(world.serverUser);
  });
  spyMethod(orbitServerApi, 'orbitServerApi', 'listMiniApps', () =>
    Promise.resolve(world.hubCatalogItems));
  spyMethod(orbitServerApi, 'orbitServerApi', 'listMiniAppPresence', () =>
    Promise.resolve(world.hubPresenceItems));
  spyMethod(orbitServerApi, 'orbitServerApi', 'fetchHubOverview', (loadPresence: any) => {
    if (world.hubCatalogError) {
      return {
        catalog: Promise.reject(new Error(world.hubCatalogError)),
        presence: loadPresence(() => Promise.resolve(world.hubPresenceItems)),
        leaderboard: Promise.resolve({ sort: 'composite', items: world.hubLeaderboardItems }),
      };
    }
    return {
      catalog: Promise.resolve(world.hubCatalogItems),
      presence: loadPresence(() => Promise.resolve(world.hubPresenceItems)),
      leaderboard: Promise.resolve({ sort: 'composite', items: world.hubLeaderboardItems }),
    };
  });
  spyMethod(orbitServerApi, 'orbitServerApi', 'getMiniAppLeaderboard', (params: any) =>
    Promise.resolve({ sort: params?.sort ?? 'composite', items: world.hubLeaderboardItems }));
  spyMethod(orbitServerApi, 'orbitServerApi', 'getMiniApp', (id: string) =>
    takeFromQueue('orbitServerApi.getMiniApp', () => ({
      id,
      appId: id,
      name: '服务端作品',
      iconUrl: 'https://cdn.test/icon.png',
      activeVersion: {
        version: '3.0.0',
        sourceType: 'bundle',
        bundleUrl: 'https://cdn.test/server.zip',
        mirrorBundleUrl: '',
        bundleSha256: 'sha-server',
        bundleSize: 42,
        manifest: { type: 'game', engine: 'web', version: '3.0.0' },
        iconUrl: 'https://cdn.test/icon.png',
      },
    })));
  spyMethod(orbitServerApi, 'orbitServerApi', 'fetchInboxOverview', () => {
    if (world.inboxError) return Promise.reject(new Error(world.inboxError));
    return Promise.resolve({
      announcements: world.inboxAnnouncementsStatus === 'rejected'
        ? { status: 'rejected', reason: new Error('announcements down') }
        : { status: 'fulfilled', value: world.announcements },
      notifications: world.inboxNotificationsStatus === 'rejected'
        ? { status: 'rejected', reason: new Error('notifications down') }
        : { status: 'fulfilled', value: world.notifications },
    });
  });
  spyMethod(orbitServerApi, 'orbitServerApi', 'handleNotificationAction', (id: string, decision: string) =>
    takeFromQueue('orbitServerApi.handleNotificationAction', () => ({
      id,
      actionStatus: decision === 'approve' ? 'approved' : 'denied',
    })));

  spyMethod(punchApi, 'punchApi', 'fetchCurrentUser', () =>
    Promise.resolve(world.punchUser));
  spyMethod(punchApi, 'punchApi', 'fetchDashboardToday', () =>
    takeFromQueue('punchApi.fetchDashboardToday', defaultDashboard));
  spyMethod(punchApi, 'punchApi', 'fetchNetworkStatus', () =>
    takeFromQueue('punchApi.fetchNetworkStatus', () => world.networkStatus));
  spyMethod(punchApi, 'punchApi', 'fetchAttendance', () =>
    takeFromQueue('punchApi.fetchAttendance', () => world.attendance));
  spyMethod(punchApi, 'punchApi', 'commitAttendance', () =>
    takeFromQueue('punchApi.commitAttendance', () => ({})));
  spyMethod(punchApi, 'punchApi', 'checkIn', () =>
    takeFromQueue('punchApi.checkIn', () => world.attendance));
  spyMethod(punchApi, 'punchApi', 'checkOut', () =>
    takeFromQueue('punchApi.checkOut', () => world.attendance));
  spyMethod(punchApi, 'punchApi', 'sendAttendanceKeepAlive', () =>
    takeFromQueue('punchApi.sendAttendanceKeepAlive', () => ({
      elapsedSeconds: 60,
      environment: world.networkStatus,
    })));
  spyMethod(punchApi, 'punchApi', 'fetchCardGame', () =>
    takeFromQueue('punchApi.fetchCardGame', () => world.cardGame));
  spyMethod(punchApi, 'punchApi', 'prefetchCardArt', () => undefined);
  spyMethod(punchApi, 'punchApi', 'equipTitle', () =>
    takeFromQueue('punchApi.equipTitle', () => world.titles));
  spyMethod(punchApi, 'punchApi', 'setTitleVisibility', () =>
    takeFromQueue('punchApi.setTitleVisibility', () => world.titles));
  spyMethod(punchApi, 'punchApi', 'acknowledgeNotification', () =>
    takeFromQueue('punchApi.acknowledgeNotification', () => undefined));

  spyMethod(blogApi, 'blogApi', 'listBlogs', () =>
    takeFromQueue('blogApi.listBlogs', () => world.memberBlogs));
  spyMethod(blogApi, 'blogApi', 'getMyBlog', () =>
    takeFromQueue('blogApi.getMyBlog', () => world.myBlog));
  spyMethod(blogApi, 'blogApi', 'getPublicConfig', () =>
    takeFromQueue('blogApi.getPublicConfig', () => world.blogPublicConfig));
}

async function flushAsync(rounds = 12) {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function createWorld(): World {
  const docState = {
    capsuleUpdateReady: false,
    capsulePreparing: false,
    active: false,
    mounted: false,
    hibernated: false,
    overlayHidden: false,
    url: 'https://doc.lecspace.top',
    title: 'LecDoc',
    canGoBack: false,
    canGoForward: false,
    loading: false,
  };
  const blogState = {
    active: false,
    mounted: false,
    hibernated: false,
    overlayHidden: false,
    url: '',
    title: '',
    canGoBack: false,
    canGoForward: false,
    loading: false,
    loadError: null,
  };
  const attendance = {
    isCheckedIn: true,
    checkedInAt: '2026-12-20T01:00:00.000Z',
    activeSessionId: 'sess-1',
    currentSessionSeconds: 120,
    todayDurationSeconds: 0,
    weekTargetSeconds: 3600,
  };
  const cardGame = {
    entertainmentSeconds: 0,
    week: '2026-W51',
    points: { earned: 0, bonus: 0, spent: 0, balance: 0 },
    freeRemaining: 2,
    giftDraws: 0,
    pity: { sinceSR: 0, sinceSSR: 0, srRemaining: 30, ssrRemaining: 70 },
    collection: [
      { id: 'c1', unlocked: true, quantity: 2 },
      { id: 'c2', unlocked: false, quantity: 0 },
    ],
    players: [],
    statuses: { acceleration: false },
  } as any;
  const titles = {
    weekKey: '2026-W51',
    equippedTitleId: 't1',
    hiddenTitleIds: [],
    displayTitles: [{ id: 't1', name: '晨星', forced: false }],
    catalog: [
      { id: 't1', name: '晨星', description: 'desc', rarity: 'sr' },
      { id: 't2', name: '夜航', description: 'desc2', rarity: 'ssr' },
    ],
  };
  return {
    trace: [],
    toasts: [],
    queues: {},
    session: new Map(),
    local: new Map(),
    config: {
      schemaVersion: 1,
      theme: 'system',
      backdropPreset: 'glacier',
      closeToTray: true,
      autoLaunch: false,
      remindersEnabled: true,
      floatingBallEnabled: true,
      desktopPetEnabled: false,
      desktopPetScale: 1,
      desktopPetDisplayMode: 'always',
      desktopPetPackId: 'orbit-default',
      desktopPetAnchorX: 0.86,
      desktopPetTheme: 'system',
      desktopPetRoamEnabled: true,
    },
    updateState: { stage: 'idle' },
    bridgeAuth: guest,
    docState,
    blogState,
    docRecents: [{ url: 'https://doc.lecspace.top/wiki/a', title: 'A', visitedAt: 1 }],
    cache: {},
    hubBuiltins: [
      {
        appId: 'builtin-demo',
        name: '内置示例',
        version: '1.0.0',
        manifest: { type: 'game', engine: 'web', version: '1.0.0' },
      },
    ],
    hubInstalled: [],
    hubRuntimeApps: [],
    hubCatalogItems: [
      {
        id: 'remote-demo',
        appId: 'remote-demo',
        name: '远端作品',
        iconUrl: 'https://cdn.test/remote.png',
        activeVersion: {
          version: '2.0.0',
          sourceType: 'bundle',
          bundleUrl: 'https://cdn.test/remote.zip',
          mirrorBundleUrl: 'https://mirror.test/remote.zip',
          bundleSha256: 'sha-remote',
          bundleSize: 20,
          manifest: { type: 'game', engine: 'web', version: '2.0.0' },
          iconUrl: 'https://cdn.test/remote-v.png',
        },
      },
    ],
    hubLeaderboardItems: [
      { rank: 1, appId: 'remote-demo', name: '远端作品', type: 'game', engine: 'web', iconUrl: '', description: '', ownerId: 'B', ownerName: 'Bob', totalPlays: 10, uniquePlayers: 3, avgRating: 4.5, ratingCount: 2, bayesianScore: 4.2, activePlayerCount: 1, myRatingChances: 0, myRatingScore: null },
    ],
    hubPresenceItems: [
      { userId: 'B', username: 'bob', displayName: 'Bob', avatar: '', enrollYear: null, appId: 'remote-demo', appName: '远端作品', appType: 'game', appIconUrl: '', startedAt: '2026-12-20T00:00:00.000Z' },
    ],
    announcements: [
      { id: 'ann-1', title: '旧公告', contentHtml: '<p>old</p>', contentText: 'old', pinned: false, authorId: 'A', authorName: 'Alice', authorAvatar: '', readCount: 0, totalCount: 2, isReadByMe: false, createdAt: '2026-12-19T00:00:00.000Z', updatedAt: '2026-12-19T00:00:00.000Z' },
    ],
    notifications: [
      { id: 'notif-1', sourceApp: 'lec-punch', eventType: 'notice', title: '旧通知', body: 'body', payload: {}, isRead: false, createdAt: '2026-12-19T00:00:00.000Z' },
    ],
    memberBlogs: [
      { userId: 'A', username: 'alice', displayName: 'Alice', avatarUrl: '', isCaptain: false, blogUrl: 'https://blog.test/u/alice', blogTitle: 'Alice Blog', bio: '', tags: [], rssUrl: null, hasRecentPost: false, latestPostTitle: null, latestPostUrl: null, latestPostAt: null, updatedAt: '2026-12-19T00:00:00.000Z' },
      { userId: 'B', username: 'bob', displayName: 'Bob', avatarUrl: '', isCaptain: false, blogUrl: 'https://blog.test/u/bob', blogTitle: 'Bob Blog', bio: '', tags: [], rssUrl: null, hasRecentPost: false, latestPostTitle: null, latestPostUrl: null, latestPostAt: null, updatedAt: '2026-12-19T00:00:00.000Z' },
    ],
    myBlog: { userId: 'A', username: 'alice', displayName: 'Alice', avatarUrl: '', isCaptain: false, blogUrl: 'https://blog.test/u/alice', blogTitle: 'Alice Blog', bio: '', tags: [], rssUrl: null, hasRecentPost: false, latestPostTitle: null, latestPostUrl: null, latestPostAt: null, updatedAt: '2026-12-19T00:00:00.000Z', status: 'published', lastSyncedAt: null, syncError: null },
    blogPublicConfig: { issuer: 'https://sso.test', orgId: 'lec', webClientId: 'client', publicUrl: 'https://blog.test', mockEnabled: false, imageUploadEnabled: true },
    studioMembers: [
      { userId: 'A', username: 'alice', displayName: 'Alice', avatar: '', isCaptain: false },
      { userId: 'B', username: 'bob', displayName: 'Bob', avatar: '', isCaptain: false },
    ],
    attendance,
    cardGame,
    titles,
    teamActive: [{ userId: 'B', displayName: 'Bob', checkedInAt: '2026-12-20T01:00:00.000Z' }],
    weeklyStats: { recordedDurationSeconds: 200, manualAdjustmentSeconds: 10, targetDurationSeconds: 3600, totalDurationSeconds: 210 },
    networkStatus: { allowed: true, reason: '', wifiFingerprintEnabled: false },
    serverUser: { userId: '' },
    punchUser: { id: 'legacy-member' },
    calendarApplyResult: false,
    calendarOpened: false,
    permissionRequestCount: 0,
  };
}

mock.module('@/services/orbitClient', () => ({
  getOrbitClient: () => bridgeTarget,
  isDesktopRuntime: () => true,
}));

mock.module('@/services/orbitToast', () => ({
  notifyToast: (options: any) => {
    const action = options?.action
      ? { label: options.action.label, onClick: options.action.onClick }
      : undefined;
    world.toasts.push({ action, title: options?.title });
    world.trace.push([
      'notifyToast',
      serialize({
        tone: options?.tone ?? 'info',
        title: options?.title,
        description: options?.description,
        duration: options?.duration,
        actionLabel: action?.label,
      }),
    ]);
  },
  toast: () => undefined,
  notifyLoading: () => undefined,
}));

mock.module('@/services/hubLaunchFlow', () => ({
  launchHubApp: async (...args: unknown[]) => {
    world.trace.push(['launchHubApp', serialize(args)]);
  },
}));

async function ensureModules() {
  if (modules) return modules;
  const [
    legacyStore,
    currentStore,
    queryCache,
    scheduleStore,
    calendarStore,
    orbitClient,
    orbitToast,
    hubLaunchFlow,
    orbitServerApi,
    punchApi,
    blogApi,
  ] = await Promise.all([
    import('./legacy/useOrbitStore.legacy'),
    import('../../src/stores/useOrbitStore'),
    import('@/services/queryCache'),
    import('@/stores/useScheduleStore'),
    import('@/stores/useCalendarStore'),
    import('@/services/orbitClient'),
    import('@/services/orbitToast'),
    import('@/services/hubLaunchFlow'),
    import('@/services/orbitServerApi'),
    import('@/services/punchApi'),
    import('@/services/blogApi'),
  ]);
  modules = {
    legacy: legacyStore,
    current: currentStore,
    queryCache,
    scheduleStore,
    calendarStore,
    services: {
      orbitClient,
      orbitToast,
      hubLaunchFlow,
      orbitServerApi: orbitServerApi.orbitServerApi,
      punchApi: punchApi.punchApi,
      blogApi: blogApi.blogApi,
      PunchApiError: punchApi.PunchApiError,
      BlogApiError: blogApi.BlogApiError,
    },
  };
  installSpies(modules);
  return modules;
}

function invokeToastAction(label: string) {
  const toast = [...world.toasts].reverse().find((item) => item.action?.label === label);
  if (!toast?.action) return false;
  toast.action.onClick();
  return true;
}

function buildSteps(): Array<(ctx: { store: any; module: any }) => unknown> {
  return [
    // 1. 模块导出 / session nav / 初始状态
    ({ store, module }) => {
      const written = module.writeSessionNavState({
        activeTab: 'hub',
        captainAdminSection: 'members',
        growthSegment: 'titles',
      });
      const read1 = module.readSessionNavState();
      window.sessionStorage.setItem(
        SESSION_NAV_KEY,
        JSON.stringify({ activeTab: 'doc', captainAdminSection: null, growthSegment: 'calendar' }),
      );
      const read2 = module.readSessionNavState();
      window.sessionStorage.setItem(SESSION_NAV_KEY, '{invalid-json');
      const read3 = module.readSessionNavState();
      window.sessionStorage.setItem(
        SESSION_NAV_KEY,
        JSON.stringify({ activeTab: 'bad', captainAdminSection: 'bad', growthSegment: 'bad' }),
      );
      const read4 = module.readSessionNavState();
      window.sessionStorage.setItem(SESSION_NAV_KEY, JSON.stringify({ bad: true }));
      const read5 = module.readSessionNavState();
      window.sessionStorage.clear();
      return {
        written: serialize(written),
        read1,
        read2,
        read3,
        read4,
        read5,
        scopeGuest: module.selectAccountScope(store.getState()),
        scopeMember: module.selectAccountScope({ ...store.getState(), auth: memberA, authEpoch: 2 }),
        state: snapshotState(store),
      };
    },

    // 2. bootstrap 未登录状态（加载配置/文档/博客/缓存/登录弹窗）
    async ({ store }) => {
      world.bridgeAuth = guest;
      resetQueues();
      const result = await store.getState().bootstrap();
      await flushAsync();
      return { result: serialize(result), state: snapshotState(store) };
    },

    // 3. 登录：身份切换、初始读取、SWR 缓存、延迟读取（博客/卡牌）
    async ({ store }) => {
      resetQueues();
      world.cache['punch:card-game'] = { value: world.cardGame, updatedAt: 1 };
      store.getState().setAuthState(memberA);
      await flushAsync();
      const afterAuth = snapshotState(store);
      jest.advanceTimersByTime(250);
      await flushAsync();
      return { afterAuth, afterDeferred: snapshotState(store) };
    },

    // 4. 导航切换：doc/blog/hub/成长/卡牌/收件箱，session 持久化、延迟读取与刷新
    async ({ store }) => {
      resetQueues();
      const steps: unknown[] = [];
      for (const tab of ['doc', 'blogs', 'hub', 'punch-growth', 'punch-cards', 'inbox', 'punch-today']) {
        jest.advanceTimersByTime(16_000);
        store.getState().setActiveTab(tab);
        await flushAsync();
        steps.push({
          tab,
          state: {
            activeTab: store.getState().activeTab,
            settingsCategory: store.getState().settingsCategory,
            hubLoading: store.getState().hubLoading,
          },
        });
      }
      store.getState().setCaptainAdminSection('attendance');
      store.getState().setGrowthSegment('assessment');
      const nav1 = moduleReadSession();
      store.getState().openTitleCabinet();
      const nav2 = moduleReadSession();
      return { steps, nav1, nav2, activeTab: store.getState().activeTab, growthSegment: store.getState().growthSegment };
    },

    // 5. 文档/博客状态与弹窗遮挡同步
    async ({ store }) => {
      resetQueues();
      store.getState().setDocState({ ...world.docState, active: true, title: 'LecDoc 页面' });
      store.getState().setBlogState({ ...world.blogState, active: true, url: 'https://blog.test/u/alice' });
      store.getState().setActiveTab('punch-today');
      await flushAsync();
      store.getState().pushOverlay();
      store.getState().setUiProviderOverlayCount(1);
      store.getState().setLoginModalOpen(true);
      store.getState().setCommandPaletteOpen(true);
      await flushAsync();
      const openState = {
        activeOverlayCount: store.getState().activeOverlayCount,
        uiProviderOverlayCount: store.getState().uiProviderOverlayCount,
        loginModalOpen: store.getState().loginModalOpen,
        commandPaletteOpen: store.getState().commandPaletteOpen,
      };
      store.getState().popOverlay();
      store.getState().setUiProviderOverlayCount(2);
      store.getState().setLoginModalOpen(false);
      store.getState().setCommandPaletteOpen(false);
      store.getState().setUiProviderOverlayCount(0);
      await flushAsync();
      const result = await store.getState().refreshDocRecents('keyword');
      return { openState, result: serialize(result), state: snapshotState(store) };
    },

    // 6. 博客：目标跳转、成员列表缓存/成功/401、公开配置缓存
    async ({ store }) => {
      resetQueues();
      store.getState().setMyBlog({ ...world.myBlog, blogTitle: '过期代际不应生效' }, 999);
      const mismatch = store.getState().myBlog;
      store.getState().setMyBlog(world.myBlog, store.getState().authEpoch);
      const same = store.getState().myBlog;
      store.getState().openBlogTarget('B');
      const target = {
        selectedBlogUserId: store.getState().selectedBlogUserId,
        pendingBlogUrl: store.getState().pendingBlogUrl,
        activeTab: store.getState().activeTab,
      };
      const consumed = store.getState().consumeBlogUrl();
      const consumed2 = store.getState().consumeBlogUrl();
      store.getState().openBlogTarget('missing');
      store.getState().openBlogTarget('A');
      store.getState().clearBlogTarget('B');
      const afterWrongClear = store.getState().selectedBlogUserId;
      store.getState().clearBlogTarget('A');
      const afterClear = {
        selectedBlogUserId: store.getState().selectedBlogUserId,
        pendingBlogUrl: store.getState().pendingBlogUrl,
      };

      enqueue('blogApi.listBlogs', { value: [{ ...world.memberBlogs[0] }] });
      await store.getState().refreshMemberBlogs();
      await flushAsync();

      const cachedBlogs = [{ ...world.memberBlogs[1], displayName: 'Cached Bob' }];
      world.cache['blogs:members'] = { value: cachedBlogs, updatedAt: 1 };
      store.setState({ memberBlogs: [], selectedBlogUserId: 'B', blogsError: null });
      const { BlogApiError } = modules.services;
      enqueue('blogApi.listBlogs', { error: new BlogApiError('forbidden', 403) });
      enqueue('blogApi.getMyBlog', { value: undefined });
      await store.getState().refreshMemberBlogs();
      await flushAsync();
      const deniedState = {
        memberBlogs: store.getState().memberBlogs,
        selectedBlogUserId: store.getState().selectedBlogUserId,
        blogsError: store.getState().blogsError,
        blogsLoading: store.getState().blogsLoading,
      };

      enqueue('blogApi.listBlogs', { value: world.memberBlogs });
      enqueue('blogApi.getMyBlog', { value: world.myBlog });
      world.myBlog = { ...world.myBlog, blogTitle: 'Alice Blog 2' };
      await store.getState().refreshMemberBlogs({ afterWrite: true });
      await flushAsync();

      const cfg1 = await store.getState().refreshBlogPublicConfig();
      const cfg2 = await store.getState().refreshBlogPublicConfig();
      world.blogPublicConfig = { ...world.blogPublicConfig, mockEnabled: true };
      const cfg3 = await store.getState().refreshBlogPublicConfig(true);
      return {
        mismatch: serialize(mismatch),
        same: serialize(same),
        target: serialize(target),
        consumed: serialize([consumed, consumed2]),
        afterWrongClear,
        afterClear: serialize(afterClear),
        deniedState: serialize(deniedState),
        configs: serialize([cfg1, cfg2, cfg3]),
        state: snapshotState(store),
      };
    },

    // 7. 工坊：本地快照、目录聚合（成功/失败）、默认排行、在线名单
    async ({ store }) => {
      resetQueues();
      store.getState().setHubRuntime({
        apps: [{ appId: 'live-app', mode: 'sidepanel', status: 'running', loading: false } as any],
      });
      await store.getState().refreshHubLocal();
      await flushAsync();
      await store.getState().refreshHubData();
      await flushAsync();
      const afterSuccess = {
        hubBuiltins: store.getState().hubBuiltins,
        hubInstalled: store.getState().hubInstalled,
        hubCatalog: store.getState().hubCatalog,
        hubLeaderboard: store.getState().hubLeaderboard,
        hubPresence: store.getState().hubPresence,
        hubLoading: store.getState().hubLoading,
        hubError: store.getState().hubError,
      };
      await store.getState().refreshHubDefaultLeaderboard();
      await flushAsync();
      await store.getState().refreshHubPresence();
      await flushAsync();
      world.hubCatalogError = '线上工坊不可用';
      await store.getState().refreshHubData();
      await flushAsync();
      const afterError = { hubLoading: store.getState().hubLoading, hubError: store.getState().hubError };
      resetQueues();
      await store.getState().refreshHubData();
      await flushAsync();
      return { afterSuccess: serialize(afterSuccess), afterError: serialize(afterError), state: snapshotState(store) };
    },

    // 8. 系统设置 / 更新 / 成员名片 / 网络状态
    async ({ store }) => {
      resetQueues();
      store.getState().setUpdateInfo({ stage: 'downloading', latestVersion: '1.2.3', progressPercent: 40 });
      const update1 = {
        updateInfo: store.getState().updateInfo,
        dismissed: store.getState().updateBannerDismissed,
      };
      store.getState().dismissUpdateBanner();
      store.getState().setUpdateInfo({ stage: 'idle', latestVersion: '1.2.3' });
      const update2 = {
        updateInfo: store.getState().updateInfo,
        dismissed: store.getState().updateBannerDismissed,
      };
      store.getState().setUpdateInfo({ stage: 'available', latestVersion: '1.2.4' });
      const update3 = {
        updateInfo: store.getState().updateInfo,
        dismissed: store.getState().updateBannerDismissed,
      };
      await store.getState().updateConfig({ theme: 'dark', closeToTray: false });

      enqueue('auth.listStudioMembers', { value: { ok: true, items: world.studioMembers } });
      await store.getState().refreshStudioMembers(true);
      await flushAsync();
      const members1 = {
        studioMembers: store.getState().studioMembers,
        loading: store.getState().studioMembersLoading,
        error: store.getState().studioMembersError,
      };
      await store.getState().refreshStudioMembers(false);
      enqueue('auth.listStudioMembers', { value: { ok: false, message: '花名册暂不可用' } });
      await store.getState().refreshStudioMembers(true);
      await flushAsync();
      const members2 = {
        studioMembers: store.getState().studioMembers,
        loading: store.getState().studioMembersLoading,
        error: store.getState().studioMembersError,
      };
      enqueue('auth.listStudioMembers', { error: new Error('network down') });
      await store.getState().refreshStudioMembers(true);
      await flushAsync();
      const members3 = {
        studioMembers: store.getState().studioMembers,
        loading: store.getState().studioMembersLoading,
        error: store.getState().studioMembersError,
      };

      enqueue('punchApi.fetchNetworkStatus', { value: { allowed: false, reason: 'off campus', wifiFingerprintEnabled: true } });
      const net1 = await store.getState().refreshNetworkStatus(true);
      enqueue('punchApi.fetchNetworkStatus', { error: new Error('net fail') });
      const net2 = await store.getState().refreshNetworkStatus(false);
      return {
        updates: serialize([update1, update2, update3]),
        members: serialize([members1, members2, members3]),
        networks: serialize([net1, net2]),
        state: snapshotState(store),
      };
    },

    // 9. 考勤数据刷新（部分失败 / 全部失败 / 401 / 抛错）与卡牌刷新
    async ({ store }) => {
      resetQueues();
      const { PunchApiError } = modules.services;
      const dashboardSuccess = [
        { status: 'fulfilled', value: { ...world.attendance, todayDurationSeconds: 0, currentSessionSeconds: 120 } },
        { status: 'fulfilled', value: { items: world.teamActive, isFever: true, feverThreshold: 5 } },
        { status: 'fulfilled', value: world.weeklyStats },
        {
          status: 'fulfilled',
          value: [
            { status: 'completed', checkInTime: '2026-12-20T01:00:00.000Z', durationSeconds: 300 },
            { status: 'invalidated', checkInTime: '2026-12-20T02:00:00.000Z', durationSeconds: 999 },
          ],
        },
        { status: 'rejected', reason: new Error('points unavailable') },
        { status: 'fulfilled', value: [{ userId: 'B', displayName: 'Bob' }] },
        { status: 'fulfilled', value: [{ id: 'evt-1', title: '活动' }] },
        { status: 'fulfilled', value: [{ id: 'punch-n1', status: 'unread', title: '通知' }] },
        { status: 'fulfilled', value: world.titles },
      ];
      enqueue('punchApi.fetchDashboardToday', { value: dashboardSuccess });
      enqueue('punchApi.fetchNetworkStatus', { value: world.networkStatus });
      const ok1 = await store.getState().refreshPunchData({ notifyOnError: true });
      const punch1 = snapshotState(store);

      const allRejected = dashboardSuccess.map(() => ({
        status: 'rejected',
        reason: new PunchApiError('fetch fail', 500),
      }));
      enqueue('punchApi.fetchDashboardToday', { value: allRejected });
      enqueue('punchApi.fetchNetworkStatus', { error: new PunchApiError('net fail', 500) });
      const ok2 = await store.getState().refreshPunchData({ notifyOnError: true });
      const punch2 = { loading: store.getState().punchLoading };

      const unauthorized = dashboardSuccess.map((item, index) =>
        index === 3 ? { status: 'rejected', reason: new PunchApiError('expired token', 401) } : item);
      enqueue('punchApi.fetchDashboardToday', { value: unauthorized });
      enqueue('punchApi.fetchNetworkStatus', { value: world.networkStatus });
      const ok3 = await store.getState().refreshPunchData();
      const actionInvoked = invokeToastAction('重新登录');
      await flushAsync();

      enqueue('punchApi.fetchDashboardToday', { error: new Error('dashboard crashed') });
      const ok4 = await store.getState().refreshPunchData({ notifyOnError: true });
      const punch3 = {
        loading: store.getState().punchLoading,
        error: store.getState().punchError,
      };

      const game2 = {
        ...world.cardGame,
        collection: [
          { id: 'c2', unlocked: true, quantity: 5 },
          { id: 'c1', unlocked: false, quantity: 0 },
          { id: 'c3', unlocked: true, quantity: 2 },
        ],
      };
      store.getState().setCardGame(game2);
      await flushAsync();
      enqueue('punchApi.fetchCardGame', { value: world.cardGame });
      await store.getState().refreshCardGame({ afterWrite: true });
      await flushAsync();
      const card1 = snapshotState(store);

      enqueue('punchApi.fetchCardGame', { error: new Error('card load fail') });
      await store.getState().refreshCardGame({ silent: true });
      await flushAsync();
      const card2 = { error: store.getState().cardGameError };
      store.setState({ cardGame: null });
      enqueue('punchApi.fetchCardGame', { error: new Error('card load fail 2') });
      await store.getState().refreshCardGame({ silent: false });
      await flushAsync();
      const card3 = { error: store.getState().cardGameError };
      enqueue('punchApi.fetchCardGame', { value: world.cardGame });
      await store.getState().refreshCardGame();
      await flushAsync();

      return {
        results: serialize([ok1, ok2, ok3, actionInvoked, ok4]),
        punch1,
        punch2: serialize(punch2),
        punch3: serialize(punch3),
        card1,
        card2: serialize(card2),
        card3: serialize(card3),
        state: snapshotState(store),
      };
    },

    // 10. 主窗签到/签退/浮窗提交
    async ({ store }) => {
      resetQueues();
      const { PunchApiError } = modules.services;
      const checkedIn = () => ({ ...world.attendance, isCheckedIn: true });
      const checkedOut = () => ({ ...world.attendance, isCheckedIn: false, checkedInAt: null, activeSessionId: null, currentSessionSeconds: 0 });

      store.setState({
        attendance: checkedOut(),
        networkStatus: { allowed: false, reason: '当前网络不在白名单', wifiFingerprintEnabled: false },
      });
      const toggleBlocked = await store.getState().toggleCheckInOut();

      store.setState({ networkStatus: { allowed: true, reason: '', wifiFingerprintEnabled: false } });
      enqueue('punchApi.checkIn', { value: checkedIn() });
      enqueue('punchApi.fetchDashboardToday', { value: defaultDashboard() });
      const toggleOk = await store.getState().toggleCheckInOut();
      await flushAsync();

      enqueue('punchApi.checkIn', { error: new PunchApiError('forbidden network', 403) });
      enqueue('punchApi.fetchNetworkStatus', { value: world.networkStatus });
      const toggleForbidden = await store.getState().toggleCheckInOut();
      await flushAsync();

      store.setState({ attendance: checkedOut() });
      const checkOutSkipped = await store.getState().checkOut();

      store.setState({ attendance: checkedIn() });
      enqueue('punchApi.checkOut', {
        value: { ...checkedOut(), remoteCheckOut: true, checkOutNotice: '已远程签退' },
      });
      enqueue('punchApi.fetchDashboardToday', { value: defaultDashboard() });
      const checkOutRemote = await store.getState().checkOut();
      await flushAsync();

      enqueue('punchApi.checkOut', { error: new PunchApiError('checkout fail', 403) });
      enqueue('punchApi.fetchNetworkStatus', { value: world.networkStatus });
      const checkOutError = await store.getState().checkOut();
      await flushAsync();

      // submitFloatingPunch 分支
      const identityMismatch = await store.getState().submitFloatingPunch({ action: 'checkIn', subject: 'B' });

      enqueue('punchApi.fetchDashboardToday', { value: defaultDashboard() });
      enqueue('punchApi.fetchNetworkStatus', { value: world.networkStatus });
      const refreshResult = await store.getState().submitFloatingPunch({ action: 'refresh', subject: 'A' });
      await flushAsync();

      store.setState({ attendance: checkedIn() });
      enqueue('punchApi.fetchAttendance', { value: checkedIn() });
      enqueue('punchApi.fetchDashboardToday', { value: defaultDashboard() });
      const already = await store.getState().submitFloatingPunch({ action: 'checkIn', subject: 'A' });
      await flushAsync();

      store.setState({ attendance: checkedOut() });
      enqueue('punchApi.fetchAttendance', { value: checkedOut() });
      enqueue('punchApi.commitAttendance', { value: {} });
      enqueue('punchApi.fetchDashboardToday', { value: defaultDashboard() });
      const committed = await store.getState().submitFloatingPunch({ action: 'checkIn', subject: 'A' });
      await flushAsync();
      const afterCommitted = snapshotState(store);

      store.setState({ attendance: checkedOut() });
      enqueue('punchApi.fetchAttendance', { value: checkedOut() });
      enqueue('punchApi.commitAttendance', { error: new PunchApiError('conflict', 409) });
      enqueue('punchApi.fetchAttendance', { value: checkedIn() });
      enqueue('punchApi.fetchDashboardToday', { value: defaultDashboard() });
      const confirmedAfterError = await store.getState().submitFloatingPunch({ action: 'checkIn', subject: 'A' });
      await flushAsync();

      store.setState({ attendance: checkedOut() });
      enqueue('punchApi.fetchAttendance', { value: checkedOut() });
      enqueue('punchApi.commitAttendance', { error: new PunchApiError('server down', 500) });
      enqueue('punchApi.fetchAttendance', { error: new Error('still down') });
      const unconfirmed = await store.getState().submitFloatingPunch({ action: 'checkIn', subject: 'A' });
      await flushAsync();

      return {
        toggles: serialize([toggleBlocked, toggleOk, toggleForbidden]),
        checkOuts: serialize([checkOutSkipped, checkOutRemote, checkOutError]),
        floating: serialize([identityMismatch, refreshResult, already, committed, confirmedAfterError, unconfirmed]),
        afterCommitted,
        state: snapshotState(store),
      };
    },

    // 11. 心跳：网络连续未命中提醒、Toast 快捷签退、恢复命中、400 自动刷新
    async ({ store }) => {
      resetQueues();
      const { PunchApiError } = modules.services;
      store.setState({
        attendance: {
          ...world.attendance,
          isCheckedIn: true,
          activeSessionId: 'sess-1',
          checkedInAt: '2026-12-20T01:00:00.000Z',
        },
        networkStatus: { allowed: true, reason: '', wifiFingerprintEnabled: false },
      });
      const missEnv = { allowed: false, reason: '未连接工作室网络', wifiFingerprintEnabled: true };
      enqueue('punchApi.sendAttendanceKeepAlive',
        { value: { elapsedSeconds: 200, environment: missEnv } },
        { value: { elapsedSeconds: 201, environment: missEnv } },
      );
      await store.getState().sendAttendanceHeartbeat();
      await flushAsync();
      const afterFirst = snapshotState(store);

      jest.advanceTimersByTime(31 * 60_000);
      enqueue('punchApi.sendAttendanceKeepAlive',
        { value: { elapsedSeconds: 300, environment: missEnv } },
        { value: { elapsedSeconds: 301, environment: missEnv } },
      );
      await store.getState().sendAttendanceHeartbeat();
      await flushAsync();
      const afterSecond = {
        toasts: world.toasts.length,
        state: snapshotState(store),
      };

      const wanted = invokeToastAction('立即签退');
      enqueue('punchApi.checkOut', {
        value: {
          ...world.attendance,
          isCheckedIn: false,
          remoteCheckOut: true,
          checkOutNotice: '远程签退',
        },
      });
      enqueue('punchApi.fetchDashboardToday', { value: defaultDashboard() });
      await flushAsync();
      const afterAction = { wanted, toasts: world.toasts.map((item) => item.title), state: snapshotState(store) };

      store.setState({
        attendance: {
          ...world.attendance,
          isCheckedIn: true,
          activeSessionId: 'sess-1',
          checkedInAt: '2026-12-20T01:00:00.000Z',
        },
      });
      enqueue('punchApi.sendAttendanceKeepAlive',
        { value: { elapsedSeconds: 400, environment: { allowed: true, reason: '', wifiFingerprintEnabled: true } } },
      );
      await store.getState().sendAttendanceHeartbeat();
      await flushAsync();
      const afterAllowed = snapshotState(store);

      enqueue('punchApi.sendAttendanceKeepAlive', { error: new PunchApiError('expired', 400) });
      enqueue('punchApi.fetchDashboardToday', { value: defaultDashboard() });
      await store.getState().sendAttendanceHeartbeat();
      await flushAsync();

      return {
        afterFirst,
        afterSecond: serialize(afterSecond),
        afterAction: serialize(afterAction),
        afterAllowed,
        state: snapshotState(store),
      };
    },

    // 12. 称号与考勤通知
    async ({ store }) => {
      resetQueues();
      const { PunchApiError } = modules.services;
      const equipped = {
        ...world.titles,
        equippedTitleId: 't2',
        displayTitles: [{ id: 't2', name: '夜航', forced: false }],
      };
      enqueue('punchApi.equipTitle', { value: equipped });
      enqueue('punchApi.fetchDashboardToday', { value: defaultDashboard() });
      await store.getState().equipTitle('t2');
      await flushAsync();
      const afterEquip = snapshotState(store);

      enqueue('punchApi.equipTitle', { error: new Error('equip fail') });
      await store.getState().equipTitle(null);
      await flushAsync();

      enqueue('punchApi.setTitleVisibility', { value: { ...equipped, hiddenTitleIds: ['t1'] } });
      enqueue('punchApi.fetchDashboardToday', { value: defaultDashboard() });
      await store.getState().setTitleVisibility('t1', true);
      await flushAsync();
      const afterVisibility = snapshotState(store);

      enqueue('punchApi.setTitleVisibility', { error: new PunchApiError('visibility fail', 403) });
      await store.getState().setTitleVisibility('t2', false);
      await flushAsync();

      enqueue('punchApi.acknowledgeNotification', { value: undefined });
      await store.getState().ackNotification('punch-n1');
      await flushAsync();
      const afterAck = snapshotState(store);

      enqueue('punchApi.acknowledgeNotification', { error: new Error('ack fail') });
      await store.getState().ackNotification('punch-n2');
      await flushAsync();

      return {
        afterEquip,
        afterVisibility,
        afterAck,
        toasts: serialize(world.toasts.map((item) => item.title)),
        state: snapshotState(store),
      };
    },

    // 13. Orbit 中心、组队邀请、WebSocket 事件与同步
    async ({ store }) => {
      resetQueues();
      const { PunchApiError } = modules.services;
      // refreshOrbitCenter 成功 / 部分失败 / 抛错
      world.announcements = [
        { ...world.announcements[0], id: 'ann-live', title: '实时公告' },
      ];
      world.notifications = [
        { ...world.notifications[0], id: 'notif-live', title: '实时通知' },
      ];
      resetQueues();
      await store.getState().refreshOrbitCenter();
      const center1 = snapshotState(store);

      world.inboxNotificationsStatus = 'rejected';
      await store.getState().refreshOrbitCenter({ afterWrite: true });
      const center2 = snapshotState(store);

      resetQueues();
      world.inboxError = 'inbox down';
      await store.getState().refreshOrbitCenter();
      const center3 = { online: store.getState().orbitServerOnline };
      resetQueues();
      await store.getState().refreshOrbitCenter();

      // 接受组队邀请：缺字段 / 内置应用 / 目录远程应用 / 服务端详情 / 失败
      const missingInvite = {
        id: 'inv-missing',
        sourceApp: 'orbit',
        eventType: 'hub.room_invite',
        title: '组队邀请',
        body: '缺少信息',
        payload: {},
        isRead: false,
        createdAt: '2026-12-20T01:00:00.000Z',
      };
      const baseInvite = {
        id: 'inv-1',
        sourceApp: 'orbit',
        eventType: 'hub.room_invite',
        title: '组队邀请',
        body: '来玩吧',
        actionStatus: 'pending',
        isRead: false,
        createdAt: '2026-12-20T01:00:00.000Z',
      };
      store.setState({ orbitNotifications: [baseInvite] });
      await store.getState().acceptHubRoomInvite(missingInvite as any);
      await flushAsync();

      await store.getState().acceptHubRoomInvite({
        ...baseInvite,
        payload: {
          appId: 'builtin-demo',
          appName: '内置示例',
          roomId: 'room-1',
          roomName: '开黑房',
          message: '来一局',
          mode: 'sidepanel',
          meta: { level: 2 },
          inviterId: 'B',
          inviterUsername: 'bob',
          inviterName: 'Bob',
          inviterAvatar: 'https://b.test/avatar.png',
        },
      } as any);
      await flushAsync();
      const invite1 = snapshotState(store);

      store.setState({
        orbitNotifications: [{ ...baseInvite, id: 'inv-2', actionStatus: 'approved' }],
      });
      await store.getState().acceptHubRoomInvite({
        ...baseInvite,
        id: 'inv-2',
        actionStatus: 'approved',
        payload: {
          appId: 'remote-demo',
          appName: '远端作品',
          roomId: 'room-2',
          mode: 'workspace',
          inviterId: 'B',
        },
      } as any);
      await flushAsync();

      store.setState({
        orbitNotifications: [{ ...baseInvite, id: 'inv-server', actionStatus: 'approved' }],
      });
      enqueue('orbitServerApi.getMiniApp', {
        value: {
          id: 'server-demo',
          appId: 'server-demo',
          name: '服务端作品',
          iconUrl: 'https://cdn.test/icon.png',
          activeVersion: {
            version: '3.0.0',
            sourceType: 'bundle',
            bundleUrl: 'https://cdn.test/server.zip',
            mirrorBundleUrl: '',
            bundleSha256: 'sha-server',
            bundleSize: 42,
            manifest: { type: 'game', engine: 'web', version: '3.0.0' },
            iconUrl: 'https://cdn.test/icon.png',
          },
        },
      });
      await store.getState().acceptHubRoomInvite({
        ...baseInvite,
        id: 'inv-server',
        actionStatus: 'approved',
        payload: { appId: 'server-demo', appName: '服务端作品', roomId: 'room-3' },
      } as any);
      await flushAsync();

      store.setState({
        orbitNotifications: [{ ...baseInvite, id: 'inv-fail', actionStatus: 'approved' }],
      });
      enqueue('orbitServerApi.getMiniApp', { error: new Error('not found') });
      enqueue('orbitServerApi.fetchInboxOverview', {
        value: {
          announcements: { status: 'fulfilled', value: world.announcements },
          notifications: { status: 'fulfilled', value: world.notifications },
        },
      });
      await store.getState().acceptHubRoomInvite({
        ...baseInvite,
        id: 'inv-fail',
        actionStatus: 'approved',
        payload: { appId: 'unknown-app', appName: '不存在', roomId: 'room-4' },
      } as any);
      await flushAsync();

      // 拒绝组队邀请 成功 / 失败
      store.setState({
        orbitNotifications: [
          { ...baseInvite, id: 'inv-deny-1', actionStatus: 'pending' },
          { ...baseInvite, id: 'inv-deny-2', actionStatus: 'pending' },
        ],
      });
      await store.getState().denyHubRoomInvite({
        ...baseInvite,
        id: 'inv-deny-1',
      } as any);
      await flushAsync();
      enqueue('orbitServerApi.handleNotificationAction', { error: new Error('deny fail') });
      await store.getState().denyHubRoomInvite({
        ...baseInvite,
        id: 'inv-deny-2',
      } as any);
      await flushAsync();
      const afterInvites = snapshotState(store);

      // WebSocket 连接、序列握手与事件应用
      resetQueues();
      store.getState().setActiveTab('hub');
      await flushAsync();
      store.getState().setOrbitWsConnected(true);
      await flushAsync();
      store.getState().applyOrbitWsEvent({
        type: 'orbit.ready',
        payload: { domains: ['orbit/center', 'hub/presence'] },
      });
      store.getState().applyOrbitWsEvent({
        type: 'capsule.updated',
        payload: { channel: 'lec-doc', policySeq: 4 },
      });
      store.getState().applyOrbitWsEvent({
        type: 'capsule.updated',
        payload: { channel: 'bad channel', policySeq: 0 },
      });
      await flushAsync();

      const authorAnn = {
        ...world.announcements[0],
        id: 'ann-author',
        title: '作者公告',
        authorId: 'A',
      };
      store.getState().applyOrbitWsEvent({
        type: 'announcement.created',
        domain: 'orbit/center',
        seq: 1,
        payload: authorAnn,
      });
      const otherAnn = {
        ...world.announcements[0],
        id: 'ann-other',
        title: '他人公告',
        authorId: 'B',
      };
      store.getState().applyOrbitWsEvent({
        type: 'announcement.created',
        domain: 'orbit/center',
        seq: 3,
        payload: otherAnn,
      });
      await flushAsync();
      store.getState().applyOrbitWsEvent({
        type: 'announcement.created',
        domain: 'orbit/center',
        seq: 1,
        payload: { ...otherAnn, id: 'ann-duplicate' },
      });
      store.getState().applyOrbitWsEvent({
        type: 'announcement.updated',
        payload: {
          id: 'ann-other',
          title: '更新后的公告',
          contentHtml: '<p>new</p>',
          contentText: 'new',
          pinned: true,
          updatedAt: '2026-12-20T02:00:00.000Z',
        },
      });
      store.getState().applyOrbitWsEvent({
        type: 'announcement.receipt',
        payload: { announcementId: 'ann-other', userId: 'B', readCount: 1, totalCount: 2 },
      });
      store.getState().applyOrbitWsEvent({
        type: 'announcement.deleted',
        payload: { id: 'ann-author' },
      });
      await flushAsync();

      // 通知事件：bot 静默 / bot 非静默 / 博客刷新 / 组队邀请 / 普通通知 / 更新
      store.getState().applyOrbitWsEvent({
        type: 'notification.created',
        payload: {
          id: 'bot-silent',
          sourceApp: 'orbit-bot',
          eventType: 'bot.message',
          title: '静默机器人',
          body: '不要提示',
          payload: { silent: true, botName: 'OrbitBot' },
          isRead: false,
          createdAt: '2026-12-20T02:00:00.000Z',
        },
      });
      store.getState().applyOrbitWsEvent({
        type: 'notification.created',
        payload: {
          id: 'bot-loud',
          sourceApp: 'orbit-bot',
          eventType: 'bot.message',
          title: '机器人消息',
          body: '请查看链接',
          payload: { botName: 'OrbitBot', level: 'warning', mood: 'excited', url: 'https://example.test/bot' },
          isRead: false,
          createdAt: '2026-12-20T02:01:00.000Z',
        },
      });
      store.getState().applyOrbitWsEvent({
        type: 'notification.created',
        payload: {
          id: 'blog-event',
          sourceApp: 'lec-blog',
          eventType: 'blog.post.created',
          title: '博客更新',
          body: 'Bob 发布了新文章',
          payload: { postUrl: 'https://blog.test/u/bob/posts/1', userId: 'B' },
          isRead: false,
          createdAt: '2026-12-20T02:02:00.000Z',
        },
      });
      await flushAsync();
      store.getState().applyOrbitWsEvent({
        type: 'notification.created',
        payload: {
          id: 'invite-event',
          sourceApp: 'orbit',
          eventType: 'hub.room_invite',
          title: '新组队邀请',
          body: '来玩',
          payload: { appId: 'builtin-demo', roomId: 'room-9' },
          isRead: false,
          createdAt: '2026-12-20T02:03:00.000Z',
        },
      });
      store.getState().applyOrbitWsEvent({
        type: 'notification.updated',
        payload: { id: 'invite-event', actionStatus: 'approved', actionNote: 'ok', isRead: true },
      });
      store.getState().applyOrbitWsEvent({
        type: 'miniapp.realtime',
        payload: { appId: 'remote-demo', roomId: 'room-2', event: 'state', payload: { score: 1 }, ts: 123 },
      });
      await flushAsync();

      // hub.presence.updated 触发在线名单补齐；应用内返回 false 时由日历自己处理
      store.getState().applyOrbitWsEvent({
        type: 'hub.presence.updated',
        domain: 'hub/presence',
        seq: 1,
        payload: {},
      });
      await flushAsync();
      world.calendarApplyResult = true;
      store.getState().applyOrbitWsEvent({
        type: 'calendar.event.changed',
        payload: { festival: '冬至' },
      });
      world.calendarApplyResult = false;

      // 轮询与陈旧数据同步
      jest.advanceTimersByTime(61_000);
      await store.getState().pollHubPresence();
      await flushAsync();
      store.setState({
        studioMembersError: 'stale',
        blogsError: 'stale',
        blogsLoading: false,
        permissionsRetryNeeded: true,
      });
      jest.advanceTimersByTime(20_000);
      store.getState().syncStaleData(15_000, true);
      await flushAsync();

      return {
        center: serialize([center1, center2, center3]),
        invite1,
        afterInvites,
        toasts: serialize(world.toasts.map((item) => item.title)),
        state: snapshotState(store),
      };
    },

    // 14. 认证：权限补齐、同身份刷新、切换账号、重试恢复、退出登录
    async ({ store }) => {
      resetQueues();
      world.serverUser = { userId: '', permissions: ['punch:member:manage'] };
      store.setState({ auth: { ...memberA } });
      store.getState().setAuthState({ ...memberA });
      await flushAsync();
      const perms1 = snapshotState(store);

      world.serverUser = { userId: '', permissions: ['punch:member:manage', 'hub:view'] };
      store.getState().setAuthState({
        ...memberA,
        profile: { ...memberA.profile, name: 'Alice Prime' },
      });
      await flushAsync();
      const perms2 = snapshotState(store);

      // 切换身份：重置博客/日历/课表与运行态，并启动新账号读取
      resetQueues();
      store.getState().setAuthState(memberB);
      await flushAsync();
      jest.advanceTimersByTime(250);
      await flushAsync();
      const switched = snapshotState(store);

      // 重试恢复登录：失败提示 → 成功切换
      resetQueues();
      store.getState().setAuthState({ ...guest, restoreStatus: 'unavailable' });
      await flushAsync();
      enqueue('auth.retryRestore', { error: new Error('restore failed') });
      await store.getState().retryAuthRestore();
      await flushAsync();
      const retryError = {
        state: snapshotState(store),
        toasts: world.toasts.map((item) => item.title),
      };

      enqueue('auth.retryRestore', { value: memberA });
      await store.getState().retryAuthRestore();
      await flushAsync();
      const retryOk = snapshotState(store);

      // 退出登录：成功提示、静默 notice
      resetQueues();
      enqueue('auth.signOut', { value: guest });
      await store.getState().signOut();
      await flushAsync();
      const signedOut = snapshotState(store);

      store.getState().setAuthState(memberB);
      await flushAsync();
      enqueue('auth.signOut', { value: { ...guest, notice: 'remote-revoke-failed' } });
      await store.getState().signOut();
      await flushAsync();
      const signedOutNotice = snapshotState(store);

      store.getState().setAuthState(memberB);
      await flushAsync();
      enqueue('auth.signOut', { error: new Error('sign out network error') });
      await store.getState().signOut();
      await flushAsync();
      const signOutError = {
        state: snapshotState(store),
        toasts: world.toasts.map((item) => item.title),
      };

      return {
        perms1,
        perms2,
        switched,
        retryError: serialize(retryError),
        retryOk,
        signedOut,
        signedOutNotice,
        signOutError: serialize(signOutError),
        finalState: snapshotState(store),
      };
    },
  ];
}

function moduleReadSession() {
  // 当前两侧模块的 session nav 读取结果一致，单独记录写入后的内容。
  return {
    raw: window.sessionStorage.getItem(SESSION_NAV_KEY),
  };
}

async function captureStepAsync(fn: () => unknown): Promise<StepOutcome> {
  try {
    return { status: 'ok', value: await fn() };
  } catch (error) {
    const err = error as { name?: string; message?: string } | undefined;
    return {
      status: 'error',
      error: { name: err?.name ?? 'Error', message: err?.message ?? String(error) },
    };
  }
}

async function runScenario(kind: 'legacy' | 'current') {
  world = createWorld();
  bridgeTarget = makeBridge();
  jest.useFakeTimers({ now: FIXED_NOW, doNotFake: ['setImmediate'] });
  const fakeWindow = {
    sessionStorage: fakeStorage(world.session),
    localStorage: fakeStorage(world.local),
  };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: fakeWindow,
  });
  const originalConsoleError = console.error;
  const originalConsoleWarn = console.warn;
  console.error = (...args: unknown[]) => {
    world.trace.push(['console.error', serialize(args)]);
  };
  console.warn = (...args: unknown[]) => {
    world.trace.push(['console.warn', serialize(args)]);
  };
  try {
    const mods = await ensureModules();
    mods.queryCache.orbitQueries.invalidate();
    const { useCalendarStore } = mods.calendarStore;
    const { useScheduleStore } = mods.scheduleStore;
    const calendarInitial = useCalendarStore.getInitialState();
    useCalendarStore.setState({
      ...calendarInitial,
      reset: () => {
        world.trace.push(['useCalendarStore.reset']);
      },
      syncStudioEvents: async (options?: unknown) => {
        traceCall('useCalendarStore.syncStudioEvents', [options]);
      },
      applyStudioWsEvent: (event: unknown, userId: unknown, onOpen?: () => void) => {
        traceCall('useCalendarStore.applyStudioWsEvent', [event, userId]);
        if (world.calendarApplyResult) {
          onOpen?.();
          return true;
        }
        return false;
      },
    }, true);
    const scheduleInitial = useScheduleStore.getInitialState();
    useScheduleStore.setState({
      ...scheduleInitial,
      reset: () => {
        world.trace.push(['useScheduleStore.reset']);
      },
    }, true);

    const store = kind === 'legacy' ? mods.legacy.useOrbitStore : mods.current.useOrbitStore;
    store.setState(store.getInitialState(), true);
    resetQueues();

    const outcomes: StepOutcome[] = [];
    for (const step of buildSteps()) {
      outcomes.push(await captureStepAsync(async () => serialize(await step({ store, module: mods[kind] }))));
      await flushAsync();
    }
    const finalState = snapshotState(store);
    return {
      outcomes,
      finalState,
      trace: serialize(world.trace),
      session: serialize(Object.fromEntries(world.session)),
      local: serialize(Object.fromEntries(world.local)),
      cache: serialize(world.cache),
      toasts: serialize(world.toasts.map((item) => ({ title: item.title, action: item.action?.label }))),
    };
  } finally {
    console.error = originalConsoleError;
    console.warn = originalConsoleWarn;
    jest.clearAllTimers();
    jest.useRealTimers();
  }
}

describe('差分：useOrbitStore 固定特征场景', () => {
  it('状态更新、动作返回值与外部依赖调用轨迹在新旧实现间完全一致', async () => {
    const legacyRun = await runScenario('legacy');
    const currentRun = await runScenario('current');
    assertSameValue(legacyRun.finalState, currentRun.finalState, 'useOrbitStore 最终状态');
    assertSameValue(legacyRun.outcomes, currentRun.outcomes, 'useOrbitStore 每步结果');
    assertSameValue(legacyRun.trace, currentRun.trace, 'useOrbitStore 外部调用轨迹');
    assertSameValue(legacyRun.session, currentRun.session, 'sessionStorage 写入');
    assertSameValue(legacyRun.local, currentRun.local, 'localStorage 写入');
    assertSameValue(legacyRun.cache, currentRun.cache, '缓存写入');
    assertSameValue(legacyRun.toasts, currentRun.toasts, 'Toast 通知序列');
  }, 30_000);
});
