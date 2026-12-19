import { parseBotPayload } from '@/services/botPayload';
import { NotificationSignal, DesktopUpdateStage, PunchReceiptState } from '../shared/business-enums';
import { ApprovalState, CaptainPanelKey, GrowthPanelKey, NotificationKind, OrbitNavKey } from '../shared/business-enums';
/** Orbit 全局状态管理（Zustand）：协调身份、配置、弹窗避让与本地缓存。 */
import { accountScope, orbitQueries, permissionDenied, queryKey } from '@/services/queryCache';
import { resolveEffectivePermissions } from '@shared/permissions';
import { DEFAULT_WEEK_TARGET_SECONDS, getCurrentPunchIsoWeek } from '@shared/punch';
import { create } from 'zustand';
import { useScheduleStore } from './useScheduleStore';
import {
  INITIAL_BLOG_VIEW_STATE,
  OrbitConfigSchema,
  type AuthState,
  type BlogViewState,
  type DocRecentItem,
  type DocViewState,
  type OrbitConfigSnapshot,
  type OrbitConfigPatch,
  type StudioMemberCard,
  type UpdateCheckResult,
  type FloatingPunchResult,
  type QuickPunchRequest,
} from '@shared/ipc';
import { CapsuleUpdateHintSchema } from '@shared/capsule';
import { parseBlogUrl } from '@shared/blogUrl';
import type {
  InstalledMiniAppRecord,
  MiniAppBuiltinItem,
  MiniAppCatalogItem,
  MiniAppDisplayMode,
  MiniAppLaunchInput,
  MiniAppLaunchRoomContext,
  MiniAppRuntimeSnapshot,
} from '@shared/miniapp';
import type {
  AttendanceRecordItem,
  AttendanceSnapshot,
  CardGameView,
  MyTitlesView,
  MyWeeklyStats,
  NetworkPolicyStatus,
  PointsSummary,
  PunchNotificationItem,
  TeamActiveMember,
  TeamEventItem,
  TeamWeeklyRankingItem,
} from '@shared/punch';
import { getOrbitClient } from '@/services/orbitClient';
import { useCalendarStore } from '@/stores/useCalendarStore';
import {
  blogApi,
  BlogApiError,
  type BlogPublicConfig,
  type MemberBlogItem,
  type MyBlogDetail,
} from '@/services/blogApi';
import {
  orbitServerApi,
  type ActiveHubPlayer,
  type MiniAppLeaderboardItem,
  type OrbitAnnouncement,
  type OrbitNotificationItem,
  type OrbitWsEvent,
  type OrbitRealtimeDomain,
} from '@/services/orbitServerApi';
import { notifyToast } from '@/services/orbitToast';
import { launchHubApp } from '@/services/hubLaunchFlow';
import { punchApi, PunchApiError } from '@/services/punchApi';

export type OrbitNavTab =
  `${OrbitNavKey}`;

export type CaptainAdminSection = `${CaptainPanelKey}`;

export type GrowthSegment = `${GrowthPanelKey}`;

export type SettingsCategory = 'account' | 'appearance' | 'reminders' | 'pet' | 'storage';

const NAV_SESSION_KEY = 'orbit:session-nav:v1';

const VALID_NAV_TABS: ReadonlySet<OrbitNavTab> = new Set(Object.values(OrbitNavKey));

const VALID_CAPTAIN_SECTIONS: ReadonlySet<CaptainAdminSection> = new Set(Object.values(CaptainPanelKey));

const VALID_GROWTH_SEGMENTS: ReadonlySet<GrowthSegment> = new Set(Object.values(GrowthPanelKey));

export interface SessionNavState {
  activeTab: OrbitNavTab;
  captainAdminSection: CaptainAdminSection | null;
  growthSegment: GrowthSegment;
}

/** 仅在当前窗口重载（Cmd/Ctrl + R）周期内保留所在页面与子页；全新冷启动自动回到今日专注。 */
export function readSessionNavState(): SessionNavState {
  const fallback: SessionNavState = {
    activeTab: OrbitNavKey.PunchToday,
    captainAdminSection: null,
    growthSegment: GrowthPanelKey.Calendar,
  };
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return fallback;
    const raw = window.sessionStorage.getItem(NAV_SESSION_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<SessionNavState> | null;
    if (!parsed || typeof parsed !== 'object') return fallback;
    const resolveCaptainAdminSection = () => {
      if (parsed.captainAdminSection === null) {
        return null;
      }
      if (typeof parsed.captainAdminSection === 'string' &&
        VALID_CAPTAIN_SECTIONS.has(parsed.captainAdminSection as CaptainAdminSection)) {
        return parsed.captainAdminSection as CaptainAdminSection;
      }
      return fallback.captainAdminSection;
    };
    return {
      activeTab: typeof parsed.activeTab === 'string' && VALID_NAV_TABS.has(parsed.activeTab as OrbitNavTab)
        ? (parsed.activeTab as OrbitNavTab)
        : fallback.activeTab,
      captainAdminSection: resolveCaptainAdminSection(),
      growthSegment:
        typeof parsed.growthSegment === 'string' &&
        VALID_GROWTH_SEGMENTS.has(parsed.growthSegment as GrowthSegment)
          ? (parsed.growthSegment as GrowthSegment)
          : fallback.growthSegment,
    };
  } catch {
    return fallback;
  }
}

export function writeSessionNavState(nav: SessionNavState): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.setItem(NAV_SESSION_KEY, JSON.stringify(nav));
  } catch {
    // 忽略隐私/沙箱环境下 sessionStorage 不可写异常
  }
}

interface OrbitStoreState {
  ready: boolean;
  /** 身份或角色切换后递增，用于隔离本次认证的读取。 */
  authEpoch: number;
  permissionsRetryNeeded: boolean;
  activeTab: OrbitNavTab;
  /** 只在本次设置页内切换；常规入口始终打开账号，桌宠可直达自己的设置。 */
  settingsCategory: SettingsCategory;
  /** 队长管理二级子页：为 null 时展示一级平铺入口卡片，选中后切换为顶部二级导航工作区。 */
  captainAdminSection: CaptainAdminSection | null;
  growthSegment: GrowthSegment;
  config: OrbitConfigSnapshot;
  auth: AuthState & { permissionsPending?: boolean };
  authRestoreRetrying: boolean;
  docState: DocViewState;
  docRecents: DocRecentItem[];
  memberBlogs: MemberBlogItem[];
  myBlog: MyBlogDetail | null;
  blogPublicConfig: BlogPublicConfig | null;
  blogState: BlogViewState;
  selectedBlogUserId: string | null;
  pendingBlogUrl: string | null;
  blogsLoading: boolean;
  blogsError: string | null;

  /** 弹窗栈：任一弹窗打开时自动通知主进程隐藏原生 WebContentsView 避免层级遮挡。 */
  loginModalOpen: boolean;
  commandPaletteOpen: boolean;
  activeOverlayCount: number;
  /** 新库模态浮层的绝对数量，独立于手工登记。 */
  uiProviderOverlayCount: number;

  /** Punch 核心数据（支持 SQLite SWR 秒开缓存） */
  punchLoading: boolean;
  punchError: string | null;
  attendance: AttendanceSnapshot | null;
  networkStatus: NetworkPolicyStatus | null;
  teamActive: TeamActiveMember[];
  /** 狂热打卡状态与触发人数阈值（优先消费后端 /attendance/team-active 下发结果） */
  feverActive: boolean;
  feverThreshold: number;
  weeklyStats: MyWeeklyStats | null;
  records: AttendanceRecordItem[];
  points: PointsSummary | null;
  cardGame: CardGameView | null;
  cardGameError: string | null;
  teamRanking: TeamWeeklyRankingItem[];
  teamEvents: TeamEventItem[];
  notifications: PunchNotificationItem[];
  myTitles: MyTitlesView | null;

  /** LecSSO 工作室成员公开名片目录（跨工作室动态与今日在岗弹窗共享） */
  studioMembers: StudioMemberCard[];
  studioMembersLoading: boolean;
  studioMembersError: string | null;

  /** Orbit Go 后端实时公告（含 IM 已读回执）与跨应用通知总线 */
  orbitServerOnline: boolean;
  orbitAnnouncements: OrbitAnnouncement[];
  orbitNotifications: OrbitNotificationItem[];

  /** 全局 GitHub Releases 更新状态（跨页面共享与侧栏提醒） */
  updateInfo: UpdateCheckResult | null;
  updateBannerDismissed: boolean;

  /** 工坊（小程序 + 小游戏容器）运行态与目录数据 */
  hubRuntime: MiniAppRuntimeSnapshot;
  hubBuiltins: MiniAppBuiltinItem[];
  hubInstalled: InstalledMiniAppRecord[];
  hubCatalog: MiniAppCatalogItem[];
  hubLeaderboard: MiniAppLeaderboardItem[];
  hubPresence: ActiveHubPlayer[];
  hubLoading: boolean;
  hubError: string | null;

  bootstrap: () => Promise<void>;
  setActiveTab: (tab: OrbitNavTab, settingsCategory?: SettingsCategory) => void;
  setCaptainAdminSection: (section: CaptainAdminSection | null) => void;
  setGrowthSegment: (segment: GrowthSegment) => void;
  openTitleCabinet: () => void;
  setAuthState: (auth: AuthState) => void;
  retryAuthRestore: () => Promise<void>;
  signOut: () => Promise<void>;
  setDocState: (docState: DocViewState) => void;
  setHubRuntime: (snapshot: MiniAppRuntimeSnapshot) => void;
  refreshHubLocal: () => Promise<void>;
  refreshHubData: (options?: { afterWrite?: boolean }) => Promise<void>;
  refreshHubDefaultLeaderboard: () => Promise<void>;
  refreshHubPresence: () => Promise<void>;
  setBlogState: (blogState: BlogViewState) => void;
  setMyBlog: (myBlog: MyBlogDetail | null, expectedEpoch?: number) => void;
  openBlogTarget: (userId: string, url?: string) => void;
  consumeBlogUrl: () => string | null;
  clearBlogTarget: (userId: string) => void;
  refreshMemberBlogs: (options?: { afterWrite?: boolean }) => Promise<void>;
  refreshBlogPublicConfig: (force?: boolean) => Promise<BlogPublicConfig | null>;
  setUpdateInfo: (info: UpdateCheckResult) => void;
  dismissUpdateBanner: () => void;
  updateConfig: (patch: OrbitConfigPatch) => Promise<void>;
  setLoginModalOpen: (open: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setUiProviderOverlayCount: (count: number) => void;
  pushOverlay: () => void;
  popOverlay: () => void;
  refreshDocRecents: (query?: string) => Promise<void>;
  refreshNetworkStatus: (forceWifiScan?: boolean) => Promise<NetworkPolicyStatus | null>;
  refreshPunchData: (options?: { notifyOnError?: boolean; afterWrite?: boolean }) => Promise<void>;
  refreshStudioMembers: (force?: boolean) => Promise<void>;
  refreshCardGame: (options?: { afterWrite?: boolean; silent?: boolean }) => Promise<void>;
  setCardGame: (game: CardGameView) => void;
  refreshOrbitCenter: (options?: { afterWrite?: boolean }) => Promise<void>;
  acceptHubRoomInvite: (notif: OrbitNotificationItem) => Promise<void>;
  denyHubRoomInvite: (notif: OrbitNotificationItem) => Promise<void>;
  setOrbitWsConnected: (connected: boolean) => void;
  pollHubPresence: () => Promise<void>;
  syncStaleData: (minIntervalMs?: number, resumed?: boolean) => void;
  sendAttendanceHeartbeat: () => Promise<void>;
  applyOrbitWsEvent: (event: OrbitWsEvent) => void;
  toggleCheckInOut: () => Promise<{ ok: boolean; message: string; status?: number }>;
  /** 以浮窗选择的方向提交考勤并回传已核实的结果。 */
  submitFloatingPunch: (request: QuickPunchRequest) => Promise<FloatingPunchResult>;
  checkOut: () => Promise<{ ok: boolean; message: string; skipped?: boolean; status?: number }>;
  equipTitle: (titleId: string | null) => Promise<void>;
  setTitleVisibility: (titleId: string, hidden: boolean) => Promise<void>;
  ackNotification: (id: string) => Promise<void>;
}

const initialAuth: AuthState = {
  authenticated: false,
  profile: null,
  isStudioMember: false,
  isAdmin: false,
};

const initialDoc: DocViewState = {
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

let lastPunchSyncAt = 0;
let lastOrbitSyncAt = 0;
// 首连只关心本代际是否发起过读取，失败后的重试仍由同步时钟和重连负责。
let orbitCenterAttemptedEpoch: number | undefined;
type CenterSnapshot = Pick<OrbitStoreState, 'orbitAnnouncements' | 'orbitNotifications' | 'orbitServerOnline'>;
type CenterUpdate = (state: CenterSnapshot) => Partial<CenterSnapshot>;
let pendingCenterUpdates: CenterUpdate[] | undefined;
let lastCalendarSyncAt = 0;
let lastPresenceSyncAt = 0;
let wsConnected = false;
let wsHasConnected = false;
const sequences = new Map<OrbitRealtimeDomain, number>();
// 每个连接须先完成 HTTP 补齐与域握手，才能延长相应轮询。
const reconciled = new Set<OrbitRealtimeDomain>();
const repairs = new Map<OrbitRealtimeDomain, { again: boolean }>();
const centerPollLimit = 120_000;
const presencePollLimit = 60_000;
let lastCardSyncAt = 0;
let consecutiveEnvMisses = 0;
let lastEnvLeaveNotifiedAt = 0;
let envLeaveNotifiedCount = 0;
let heartbeatInFlight = false;
let floatingPunchInFlight = false;
let blogsRequestId = 0;
/** 仅最新账号、最新查询能回填命令面板中的最近文档。 */
let docRecentsRequestId = 0;
let blogConfigInFlight: Promise<BlogPublicConfig | null> | null = null;
const MEMBER_BLOG_CACHE = 'blogs:members';

export function selectAccountScope(state: OrbitStoreState) {
  return accountScope(state.auth, state.authEpoch);
}

let initializedEpoch: number | undefined;
let restoring: { epoch: number; started: Set<string> } | undefined;
let pendingAuth: AuthState | undefined;

/** 明确拒绝时不得用另一资源的角色扩大授权，旧服务才允许回退。 */
async function readPermissions(auth: AuthState) {
  let legacy = false;
  try {
    const me = await orbitServerApi.fetchCurrentUser();
    if (me.userId && me.userId !== auth.profile?.subject) return [];
    if (me.permissions !== undefined) return Array.isArray(me.permissions) ? me.permissions : [];
    legacy = true;
  } catch (error) {
    if (permissionDenied(error)) return [];
  }
  try {
    const me = await punchApi.fetchCurrentUser();
    if (!me || (me.lecUserId && me.lecUserId !== auth.profile?.subject)) return [];
    if (me.permissions === undefined) return undefined;
    return Array.isArray(me.permissions) ? me.permissions : [];
  } catch (error) {
    if (permissionDenied(error)) return [];
    return legacy ? undefined : null;
  }
}

/** IPC 先到时暂缓管理入口，切号或更新身份后抛弃旧请求。 */
function syncPermissions(auth: AuthState, epoch: number): OrbitStoreState['auth'] {
  if (!auth.authenticated) return { ...auth, permissions: undefined };
  if (auth.permissions !== undefined) return auth;
  const pending = { ...auth, permissionsPending: true };
  void readPermissions(auth).then(permissions => {
    const state = useOrbitStore.getState();
    if (state.auth !== pending || state.authEpoch !== epoch) return;
    useOrbitStore.setState({
      auth: permissions === undefined ? auth : { ...auth, permissions: permissions ?? [] },
      permissionsRetryNeeded: permissions === null,
    });
  });
  return pending;
}

let hubVisit = 0;
let hubOverviewRequest = 0;
let hubLocalRequest = 0;
let blogTimer: ReturnType<typeof setTimeout> | undefined;
let cardTimer: ReturnType<typeof setTimeout> | undefined;
let cachedArt: string[] | undefined;
let punchErrorRequested = false;
let cardErrorRequested = false;

function cancelDeferredReads() {
  clearTimeout(blogTimer);
  clearTimeout(cardTimer);
  blogTimer = cardTimer = undefined;
  cachedArt = undefined;
}

function runDeferredReads(tab: OrbitNavTab) {
  const state = useOrbitStore.getState();
  if (blogTimer !== undefined && (tab === OrbitNavKey.Blogs || tab === 'punch-studio')) {
    clearTimeout(blogTimer);
    blogTimer = undefined;
    void state.refreshMemberBlogs();
  }
  if (cardTimer !== undefined && tab === OrbitNavKey.PunchCards) {
    clearTimeout(cardTimer);
    cardTimer = undefined;
    void state.refreshCardGame({ silent: true });
  }
}

/** 恢复缓存期间保留同代际的首次读取，推送与恢复顺序互换也只启动一次。 */
function startInitialReads(state: OrbitStoreState, started?: ReadonlySet<string>) {
  if (!state.auth.authenticated || initializedEpoch === state.authEpoch || restoring?.epoch === state.authEpoch) return;
  initializedEpoch = state.authEpoch;
  if (!started?.has('punch/dashboard')) void state.refreshPunchData();
  void state.refreshStudioMembers();
  if (!started?.has('orbit/center') && orbitCenterAttemptedEpoch !== state.authEpoch) void state.refreshOrbitCenter();
  if (!started?.has('blogs/members')) blogTimer = setTimeout(() => runDeferredReads(OrbitNavKey.Blogs), 250);
  if (!started?.has('punch/cards')) cardTimer = setTimeout(() => runDeferredReads(OrbitNavKey.PunchCards), 250);
  runDeferredReads(state.activeTab);
}

function readStore<T>(state: OrbitStoreState, domain: string, load: (isCurrent: () => boolean) => Promise<T>, params?: unknown, afterWrite = false) {
  if (restoring?.epoch === state.authEpoch) restoring.started.add(domain);
  if (afterWrite) orbitQueries.invalidate(domain);
  return orbitQueries.read(queryKey(selectAccountScope(state), domain, params), load);
}

function readPresence(state: OrbitStoreState, load = () => orbitServerApi.listMiniAppPresence()) {
  const visit = hubVisit;
  return readStore(state, 'hub/presence', async current => {
    try {
      const items = await load();
      if (current() && visit === hubVisit && state.authEpoch === useOrbitStore.getState().authEpoch) {
        lastPresenceSyncAt = Date.now();
        if (wsConnected) reconciled.add('hub/presence');
        useOrbitStore.setState({ hubPresence: items });
      }
      return items;
    } catch (error) {
      if (current() && visit === hubVisit) reconciled.delete('hub/presence');
      throw error;
    }
  }, { visit });
}

/** 缺口期间每域最多一次在途补齐；等待中又有缺口时，完成后再读一次最新快照。 */
function repairRealtimeDomain(domain: OrbitRealtimeDomain) {
  const state = useOrbitStore.getState();
  reconciled.delete(domain);
  // 非工坊页只标记在线名单过期，下次进入工坊时由目录聚合一起读取。
  if (domain === 'hub/presence' && state.activeTab !== OrbitNavKey.Hub) return;
  const pending = repairs.get(domain);
  if (pending) {
    pending.again = true;
    return;
  }
  const token = { again: false };
  repairs.set(domain, token);
  orbitQueries.invalidate(domain);
  const request = domain === 'hub/presence' ? state.refreshHubPresence() : state.refreshOrbitCenter();
  void request.finally(() => {
    if (repairs.get(domain) !== token) return;
    repairs.delete(domain);
    if (token.again) repairRealtimeDomain(domain);
  });
}

// 初值保留为未知，渲染进程重载后首次同步可纠正仍存活的原生视图。
let lastOverlayRequest: { visible: boolean } | undefined;
function syncOverlayWithMain(state: OrbitStoreState): void {
  const anyOpen =
    state.loginModalOpen || state.commandPaletteOpen || state.activeOverlayCount > 0 || state.uiProviderOverlayCount > 0;
  if (anyOpen === lastOverlayRequest?.visible) return;
  const request = { visible: anyOpen };
  lastOverlayRequest = request;
  void getOrbitClient().doc.setOverlayVisible(anyOpen).catch((error) => {
    // IPC 失败后允许下一次同步重试。较早请求的失败不能覆盖后来已发送的状态。
    if (lastOverlayRequest === request) lastOverlayRequest = undefined;
    console.warn('[Orbit] 原生视图遮挡状态同步失败', error);
  });
}

const initialSessionNav = readSessionNavState();

export const useOrbitStore = create<OrbitStoreState>((set, get) => ({
  ready: false,
  authEpoch: 0,
  permissionsRetryNeeded: false,
  activeTab: initialSessionNav.activeTab,
  settingsCategory: 'account',
  captainAdminSection: initialSessionNav.captainAdminSection,
  growthSegment: initialSessionNav.growthSegment,
  config: OrbitConfigSchema.parse({}),
  auth: initialAuth,
  authRestoreRetrying: false,
  docState: initialDoc,
  docRecents: [],
  memberBlogs: [],
  myBlog: null,
  blogPublicConfig: null,
  blogState: INITIAL_BLOG_VIEW_STATE,
  selectedBlogUserId: null,
  pendingBlogUrl: null,
  blogsLoading: false,
  blogsError: null,
  loginModalOpen: false,
  commandPaletteOpen: false,
  activeOverlayCount: 0,
  uiProviderOverlayCount: 0,

  punchLoading: false,
  punchError: null,
  attendance: null,
  networkStatus: null,
  teamActive: [],
  feverActive: false,
  feverThreshold: 12,
  weeklyStats: null,
  records: [],
  points: null,
  cardGame: null,
  cardGameError: null,
  teamRanking: [],
  teamEvents: [],
  notifications: [],
  myTitles: null,
  studioMembers: [],
  studioMembersLoading: false,
  studioMembersError: null,
  orbitServerOnline: false,
  orbitAnnouncements: [],
  orbitNotifications: [],
  updateInfo: null,
  updateBannerDismissed: false,
  hubRuntime: { apps: [] },
  hubBuiltins: [],
  hubInstalled: [],
  hubCatalog: [],
  hubLeaderboard: [],
  hubPresence: [],
  hubLoading: false,
  hubError: null,

  bootstrap: () => readStore(get(), 'session/bootstrap', async () => {
    const orbit = getOrbitClient();
    const authBeforeBootstrap = get().auth;
    const [
      config,
      authSnapshot,
      docState,
      blogState,
      docRecents,
      updateInfo,
      hubRuntime,
      hubBuiltins,
      hubInstalled,
    ] = await Promise.all([
      orbit.system.getConfig(),
      orbit.auth.getState(),
      orbit.doc.getState(),
      orbit.blog.getState(),
      orbit.doc.listRecents(),
      orbit.system.getUpdateState(),
      orbit.hub.getRuntimeSnapshot(),
      orbit.hub.listBuiltins(),
      orbit.hub.listInstalled(),
    ]);
    // 恢复结果可能在其他启动请求完成前已由主进程推送，不用较早的快照覆盖它。
    const latestAuth = get().auth;
    const auth = pendingAuth ?? (latestAuth === authBeforeBootstrap ? authSnapshot : latestAuth);
    pendingAuth = undefined;
    const epoch = get().authEpoch + Number(accountScope(auth, 0) !== accountScope(latestAuth, 0));
    const started = new Set<string>();
    restoring = { epoch, started };
    set({
      ready: true,
      config,
      authEpoch: epoch,
      auth: syncPermissions(auth, epoch),
      permissionsRetryNeeded: false,
      docState,
      blogState,
      docRecents: accountScope(auth, 0) === accountScope(authSnapshot, 0) ? docRecents : [],
      updateInfo,
      hubRuntime,
      hubBuiltins,
      hubInstalled,
      loginModalOpen: !auth.authenticated,
    });
    // 若主壳发生重载后当前不在「团队文档」页，但主进程 WebContentsView 仍处于激活态，立即兜底收起
    if (get().activeTab !== OrbitNavKey.Doc && docState.active) {
      void orbit.doc.deactivate();
    }
    if (get().activeTab !== OrbitNavKey.Blogs && blogState.active) {
      void orbit.blog.deactivate();
    }
    syncOverlayWithMain(get());

    // 先从 L3 SQLite 读 SWR 秒开缓存，再静默刷新最新接口
    const [attendanceEntry, cardEntry] = await Promise.all([
      orbit.storage.getCache<AttendanceSnapshot>('punch:attendance'),
      orbit.storage.getCache<CardGameView>('punch:card-game'),
    ]).finally(() => {
      if (restoring?.started === started) restoring = undefined;
    });
    if (get().authEpoch !== epoch) return;
    const cachedAttendance = started.has('punch/dashboard') && get().attendance ? null : attendanceEntry;
    const cachedCardGame = started.has('punch/cards') && get().cardGame ? null : cardEntry;
    if (cachedAttendance || cachedCardGame) {
      set({
        ...(cachedAttendance ? { attendance: cachedAttendance.value } : {}),
        ...(cachedCardGame ? { cardGame: cachedCardGame.value } : {}),
      });
      if (!started.has('punch/cards') && cachedCardGame?.value?.collection) {
        const ownedIds = cachedCardGame.value.collection
          .filter((c) => c.unlocked && c.quantity > 0)
          .map((c) => c.id);
        cachedArt = ownedIds;
      }
    }
    startInitialReads(get(), started);
    if (auth.authenticated && accountScope(auth, 0) !== accountScope(authSnapshot, 0)) void get().refreshDocRecents();
  }),

  setActiveTab: (tab, settingsCategory = 'account') => {
    const prev = get().activeTab;
    if (tab !== OrbitNavKey.Doc && (prev === OrbitNavKey.Doc || get().docState.active)) {
      void getOrbitClient().doc.deactivate();
    }
    if (tab !== OrbitNavKey.Blogs && (prev === OrbitNavKey.Blogs || get().blogState.active)) {
      void getOrbitClient().blog.deactivate();
    }
    if (tab !== OrbitNavKey.Hub && prev === OrbitNavKey.Hub) {
      hubVisit++;
      set({ hubLoading: false });
      void getOrbitClient().hub.setWorkspaceBounds({ x: 0, y: 0, width: 0, height: 0 });
    }
    set({ activeTab: tab, settingsCategory });
    writeSessionNavState({
      activeTab: tab,
      captainAdminSection: get().captainAdminSection,
      growthSegment: get().growthSegment,
    });
    if (!get().auth.authenticated) return;
    if (prev !== tab && blogTimer === undefined && (tab === OrbitNavKey.Blogs || (restoring && tab === 'punch-studio'))) {
      void get().refreshMemberBlogs();
    }
    runDeferredReads(tab);
    const now = Date.now();
    if (
      (tab === OrbitNavKey.PunchToday || tab === 'punch-growth' || tab === 'punch-studio') &&
      now - lastPunchSyncAt >= 15_000
    ) {
      void get().refreshPunchData();
    } else if (tab === OrbitNavKey.PunchCards) {
      if (!get().cardGame || now - lastCardSyncAt >= 15_000) {
        void get().refreshCardGame({ silent: Boolean(get().cardGame) });
      }
    } else if (tab === 'inbox') {
      if (now - lastOrbitSyncAt >= 15_000) void get().refreshOrbitCenter();
      if (now - lastPunchSyncAt >= 15_000) void get().refreshPunchData();
    }
  },

  setGrowthSegment: (growthSegment) => {
    set({ growthSegment });
    writeSessionNavState({
      activeTab: get().activeTab,
      captainAdminSection: get().captainAdminSection,
      growthSegment,
    });
  },

  setCaptainAdminSection: (captainAdminSection) => {
    set({ captainAdminSection });
    writeSessionNavState({
      activeTab: get().activeTab,
      captainAdminSection,
      growthSegment: get().growthSegment,
    });
  },

  openTitleCabinet: () => {
    set({ growthSegment: GrowthPanelKey.Titles });
    get().setActiveTab(OrbitNavKey.PunchGrowth);
  },

  setAuthState: (auth) => {
    const previous = get().auth;
    // 同一身份的头像更新、令牌续期不会携带权限，保留当前快照，只有实际变更才重置账号缓存。
    if (auth.authenticated && auth.permissions === undefined && previous.permissions !== undefined &&
        accountScope(auth, 0) === accountScope({ ...previous, permissions: undefined }, 0)) {
      const snapshot = { ...auth, permissions: previous.permissions };
      set({ auth: snapshot, permissionsRetryNeeded: false });
      void readPermissions(auth).then(permissions => {
        if (get().auth !== snapshot) return;
        get().setAuthState({ ...auth, permissions: permissions === undefined ? resolveEffectivePermissions(auth) : permissions ?? [] });
        if (permissions === null) set({ permissionsRetryNeeded: true });
      });
      return;
    }
    const changed = accountScope(auth, 0) !== accountScope(previous, 0);
    const epoch = get().authEpoch + Number(changed);
    if (changed) {
      cancelDeferredReads();
      initializedEpoch = undefined;
      restoring = undefined;
      lastPunchSyncAt = lastOrbitSyncAt = lastCardSyncAt = lastPresenceSyncAt = lastCalendarSyncAt = 0;
      wsConnected = false;
      wsHasConnected = false;
      orbitCenterAttemptedEpoch = undefined;
      pendingCenterUpdates = undefined;
      repairs.clear();
      sequences.clear();
      reconciled.clear();
      orbitQueries.invalidate();
    }
    if (!get().ready) {
      pendingAuth = auth;
      set({ permissionsRetryNeeded: false, auth: { ...auth, permissionsPending: auth.authenticated && auth.permissions === undefined }, authEpoch: epoch });
      return;
    }
    if (changed) {
      blogsRequestId++;
      docRecentsRequestId++;
      consecutiveEnvMisses = 0;
      lastEnvLeaveNotifiedAt = 0;
      envLeaveNotifiedCount = 0;
      void getOrbitClient().blog.deactivate();
      // 登出或切换账号时同步重置日历与课表 Store，防止旧账号日程/课表残留串号并污染新账号云端快照
      useCalendarStore.getState().reset();
      useScheduleStore.getState().reset();
      set({
        commandPaletteOpen: false,
        docRecents: [],
        memberBlogs: [],
        myBlog: null,
        blogState: INITIAL_BLOG_VIEW_STATE,
        selectedBlogUserId: null,
        pendingBlogUrl: null,
        blogsLoading: false,
        blogsError: null,
      });
    }
    if (changed || !auth.authenticated) {
      set({
        punchLoading: false, punchError: null,
        hubLoading: false, hubError: null, hubCatalog: [], hubPresence: [], hubLeaderboard: [],
        attendance: null,
        networkStatus: null,
        teamActive: [],
        feverActive: false,
        feverThreshold: 12,
        weeklyStats: null,
        records: [],
        points: null,
        cardGame: null,
        cardGameError: null,
        teamRanking: [],
        teamEvents: [],
        notifications: [],
        myTitles: null,
        studioMembers: [],
        studioMembersLoading: false,
        studioMembersError: null,
        orbitServerOnline: false,
        orbitAnnouncements: [],
        orbitNotifications: [],
      });
    }
    set({ auth: syncPermissions(auth, epoch), permissionsRetryNeeded: false, authEpoch: epoch, loginModalOpen: !auth.authenticated });
    syncOverlayWithMain(get());
    startInitialReads(get());
    if (auth.authenticated) void get().refreshDocRecents();
  },

  retryAuthRestore: async () => {
    const { auth, authEpoch, authRestoreRetrying } = get();
    if (auth.authenticated || authRestoreRetrying ||
        (auth.restoreStatus !== 'unavailable' && auth.restoreStatus !== 'legacy-unreadable')) return;
    set({ authRestoreRetrying: true });
    try {
      const restored = await getOrbitClient().auth.retryRestore();
      if (authEpoch === get().authEpoch) get().setAuthState(restored);
    } catch (error) {
      if (authEpoch !== get().authEpoch) return;
      console.error('[orbit:auth] 无法重试恢复登录', error);
      notifyToast({ tone: 'error', title: '无法重试恢复登录，请再试一次。' });
    } finally {
      set({ authRestoreRetrying: false });
    }
  },

  signOut: async () => {
    const previousEpoch = get().authEpoch;
    try {
      const auth = await getOrbitClient().auth.signOut();
      const currentAuth = get().auth;
      // 等待撤销期间可能已重新登录，不用退出结果覆盖新会话。
      if (auth.authenticated || (currentAuth.authenticated && get().authEpoch !== previousEpoch)) return;
      get().setAuthState(auth);
      if (auth.notice !== 'remote-revoke-failed' && auth.notice !== 'local-clear-failed' &&
          auth.notice !== 'local-clear-and-device-revoke-failed') {
        notifyToast({ tone: 'info', title: '已退出登录' });
      }
    } catch (error) {
      notifyToast({
        tone: 'error',
        title: '退出登录失败',
        description: error instanceof Error ? error.message : '请稍后重试。',
      });
    }
  },

  setDocState: (docState) => set({ docState }),
  setBlogState: (blogState) => set({ blogState }),
  setMyBlog: (myBlog, expectedEpoch) => {
    if (expectedEpoch === undefined || expectedEpoch === get().authEpoch) set({ myBlog });
  },

  openBlogTarget: (userId, url) => {
    const target = parseBlogUrl(url ?? get().memberBlogs.find((blog) => blog.userId === userId)?.blogUrl);
    if (!userId.trim() || !target) return;
    get().setActiveTab(OrbitNavKey.Blogs);
    set({ selectedBlogUserId: userId, pendingBlogUrl: target.href });
  },

  consumeBlogUrl: () => {
    const pending = get().pendingBlogUrl;
    if (pending) set({ pendingBlogUrl: null });
    return pending;
  },

  clearBlogTarget: (userId) => {
    if (get().selectedBlogUserId !== userId) return;
    void getOrbitClient().blog.deactivate();
    set({ selectedBlogUserId: null, pendingBlogUrl: null });
  },

  refreshMemberBlogs: (options) => readStore(get(), 'blogs/members', async (isCurrent) => {
    clearTimeout(blogTimer);
    blogTimer = undefined;
    const id = ++blogsRequestId;
    const { storage } = getOrbitClient();
    const { auth, memberBlogs } = get();
    const useCache = auth.authenticated && Boolean(auth.profile?.subject);
    set({ blogsLoading: true, blogsError: null });
    if (useCache && memberBlogs.length === 0) {
      const cached = await storage.getCache<MemberBlogItem[]>(MEMBER_BLOG_CACHE).catch(() => null);
      if (!isCurrent() || id !== blogsRequestId) return;
      if (cached) set({ memberBlogs: cached.value });
    }
    try {
      const [items, myBlogResult] = await Promise.all([
        blogApi.listBlogs(),
        blogApi.getMyBlog().catch(() => undefined),
      ]);
      if (!isCurrent() || id !== blogsRequestId) return;
      set({
        memberBlogs: items,
        ...(myBlogResult !== undefined ? { myBlog: myBlogResult } : {}),
        blogsLoading: false,
      });
      if (useCache) void storage.setCache(MEMBER_BLOG_CACHE, items).catch(() => undefined);
    } catch (error) {
      if (!isCurrent() || id !== blogsRequestId) return;
      const denied = error instanceof BlogApiError && (error.status === 401 || error.status === 403);
      if (denied) {
        const authorId = get().selectedBlogUserId;
        if (authorId) get().clearBlogTarget(authorId);
        if (useCache) void storage.setCache(MEMBER_BLOG_CACHE, []).catch(() => undefined);
      }
      set({
        blogsLoading: false,
        blogsError: error instanceof Error ? error.message : '无法读取成员博客',
        ...(denied ? { memberBlogs: [] } : {}),
      });
    }
  }, undefined, options?.afterWrite),

  refreshBlogPublicConfig: async (force = false) => {
    const cached = get().blogPublicConfig;
    if (cached && !force) return cached;
    if (blogConfigInFlight) return blogConfigInFlight;
    blogConfigInFlight = blogApi
      .getPublicConfig()
      .then((config) => {
        set({ blogPublicConfig: config });
        return config;
      })
      .catch(() => null)
      .finally(() => {
        blogConfigInFlight = null;
      });
    return blogConfigInFlight;
  },

  setHubRuntime: (hubRuntime) => set({ hubRuntime }),

  refreshHubLocal: async () => {
    const request = ++hubLocalRequest;
    const epoch = get().authEpoch;
    const visit = hubVisit;
    const orbit = getOrbitClient();
    const [hubBuiltins, hubInstalled, hubRuntime] = await Promise.all([
      orbit.hub.listBuiltins(), orbit.hub.listInstalled(), orbit.hub.getRuntimeSnapshot(),
    ]);
    if (request === hubLocalRequest && epoch === get().authEpoch && visit === hubVisit) set({ hubBuiltins, hubInstalled, hubRuntime });
  },

  refreshHubData: (options) => readStore(get(), 'hub/catalog', async (isCurrent) => {
    const epoch = get().authEpoch;
    const visit = hubVisit;
    // 本地目录失败会结束目录查询，驻留工坊的在线名单和排行仍需独立回退。
    const stillOnHub = () => epoch === get().authEpoch && visit === hubVisit;
    const current = () => isCurrent() && stillOnHub();
    set({ hubLoading: true, hubError: null });
    const local = get().refreshHubLocal();
    const request = ++hubOverviewRequest;
    const parts = get().auth.authenticated
      ? orbitServerApi.fetchHubOverview(read => readPresence(get(), read), current, stillOnHub)
      : undefined;
    if (parts) {
      void parts.leaderboard.then(board => {
        if (request === hubOverviewRequest && stillOnHub()) set({ hubLeaderboard: board.items });
      }).catch(() => undefined);
    }
    const remote = parts ? Promise.all([parts.catalog, parts.presence.catch(() => undefined)]) : Promise.resolve(null);
    // 立即接住远端拒绝；目录报错前保留本地入口，IPC 失败则沿用原有即时错误提示。
    const remoteResult = Promise.allSettled([remote]);
    try {
      await local;
      const [catalog] = await remoteResult;
      if (!current()) return;
      if (catalog.status === 'rejected') throw catalog.reason;
      const result = catalog.value;
      set({ ...(result && { hubCatalog: result[0] }), hubLoading: false });
    } catch (error) {
      if (current()) set({ hubLoading: false, hubError: error instanceof Error ? error.message : '拉取线上工坊列表失败（本地示例仍可正常运行）' });
    }
  }, { visit: hubVisit }, options?.afterWrite),

  refreshHubDefaultLeaderboard: () => readStore(get(), 'hub/leaderboard', async current => {
    const visit = hubVisit;
    // 与进页聚合共用序号，迟到的旧快照不能覆盖切回综合榜后的排名。
    const request = ++hubOverviewRequest;
    const board = await orbitServerApi.getMiniAppLeaderboard({ sort: 'composite', type: 'all' });
    if (current() && visit === hubVisit && request === hubOverviewRequest) set({ hubLeaderboard: board.items });
  }, { sort: 'composite', type: 'all', visit: hubVisit }),

  refreshHubPresence: async () => {
    if (get().auth.authenticated) await readPresence(get()).catch(() => undefined);
  },

  setUpdateInfo: (updateInfo) =>
    set((prev) => ({
      updateInfo,
      // 发现更新版本号或进入下载/就绪态时重新展示全局更新提示
      updateBannerDismissed:
        updateInfo.stage === DesktopUpdateStage.Downloading ||
        updateInfo.stage === 'downloaded' ||
        (updateInfo.latestVersion && updateInfo.latestVersion !== prev.updateInfo?.latestVersion)
          ? false
          : prev.updateBannerDismissed,
    })),

  dismissUpdateBanner: () => set({ updateBannerDismissed: true }),

  updateConfig: async (patch) => {
    const next = await getOrbitClient().system.updateConfig(patch);
    set({ config: next });
  },

  setLoginModalOpen: (open) => {
    if (open && !get().ready) return;
    set({ loginModalOpen: open });
    syncOverlayWithMain(get());
  },

  setCommandPaletteOpen: (open) => {
    set({ commandPaletteOpen: open });
    syncOverlayWithMain(get());
    if (open) void get().refreshDocRecents();
  },

  setUiProviderOverlayCount: (count) => {
    if (count === get().uiProviderOverlayCount) return;
    set({ uiProviderOverlayCount: count });
    syncOverlayWithMain(get());
  },

  pushOverlay: () => {
    set((s) => ({ activeOverlayCount: s.activeOverlayCount + 1 }));
    syncOverlayWithMain(get());
  },

  popOverlay: () => {
    set((s) => ({ activeOverlayCount: Math.max(0, s.activeOverlayCount - 1) }));
    syncOverlayWithMain(get());
  },

  refreshDocRecents: async (query) => {
    const requestId = ++docRecentsRequestId;
    try {
      const docRecents = await getOrbitClient().doc.listRecents(query);
      if (requestId === docRecentsRequestId) set({ docRecents });
    } catch (error) {
      if (requestId === docRecentsRequestId) console.warn('[Orbit] 无法刷新最近文档', error);
    }
  },

  refreshStudioMembers: async (force = false) => {
    if (!get().auth.authenticated) return;
    if (get().studioMembersLoading) return;
    if (!force && get().studioMembers.length > 0) return;

    set({ studioMembersLoading: true, studioMembersError: null });
    const epoch = get().authEpoch;
    try {
      const res = await getOrbitClient().auth.listStudioMembers();
      if (epoch !== get().authEpoch) return;
      if (res.ok) {
        set({ studioMembers: res.items, studioMembersLoading: false, studioMembersError: null });
        return;
      }
      set({
        studioMembersLoading: false,
        studioMembersError: res.message || '加载工作室成员名片失败。',
      });
    } catch (err) {
      if (epoch !== get().authEpoch) return;
      set({
        studioMembersLoading: false,
        studioMembersError: err instanceof Error ? err.message : '加载工作室成员名片失败。',
      });
    }
  },

  refreshNetworkStatus: async (forceWifiScan = false) => {
    if (!get().auth.authenticated) return null;
    const epoch = get().authEpoch;
    try {
      const nextNetwork = await punchApi.fetchNetworkStatus(forceWifiScan);
      if (epoch !== get().authEpoch) return null;
      set({ networkStatus: nextNetwork });
      return nextNetwork;
    } catch {
      return get().networkStatus;
    }
  },

  refreshPunchData: (options) => {
    if (!get().auth.authenticated) return Promise.resolve();
    const task = readStore(get(), 'punch/dashboard', async (isCurrent) => {
      punchErrorRequested = Boolean(options?.notifyOnError);
      lastPunchSyncAt = Date.now();
      set({ punchLoading: true, punchError: null });
      try {
        const [dashboard, [networkStatus]] = await Promise.all([
          punchApi.fetchDashboardToday(undefined, undefined, undefined, isCurrent),
          Promise.allSettled([punchApi.fetchNetworkStatus()]),
        ]);
        if (!isCurrent()) return;
        const [attendance, teamActive, weeklyStats, records, points, teamRanking, teamEvents, notifications, myTitles] = dashboard;
        const results = [...dashboard, networkStatus];

        const rejected = results.filter(
          (r): r is PromiseRejectedResult => r.status === 'rejected',
        );
        const authExpiredErr = rejected.find(
          (r) => r.reason instanceof PunchApiError && r.reason.status === 401,
        )?.reason as PunchApiError | undefined;

        if (rejected.length > 0) {
          lastPunchSyncAt = 0;
          console.error(
            '[orbit:punch] refresh failures:',
            rejected.map((r) =>
              r.reason instanceof PunchApiError
                ? `${r.reason.status ?? 'net'}: ${r.reason.message}`
                : String(r.reason),
            ),
          );
        }

        if (authExpiredErr) {
          notifyToast({
            tone: 'error',
            title: 'LecPunch 鉴权失败（401）',
            description: authExpiredErr.message || '请重新登录以同步考勤数据与网络策略。',
            action: {
              label: '重新登录',
              onClick: () => get().setLoginModalOpen(true),
            },
          });
        } else if (punchErrorRequested && rejected.length === results.length) {
          const firstErr = rejected[0]?.reason;
          notifyToast({
            tone: 'error',
            title: '同步 LecPunch 数据失败',
            description: firstErr instanceof Error ? firstErr.message : '请检查校园网络连接后重试。',
          });
        }

        const nextRecords = records.status === 'fulfilled' ? records.value : get().records;
        const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
        const todayCompletedSeconds = nextRecords
          .filter((r) => r.status !== 'active' && r.status !== 'invalidated')
          .filter((r) => {
            const d = r.checkInTime ? new Date(r.checkInTime) : null;
            if (!d || Number.isNaN(d.getTime())) return false;
            return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(d) === todayKey;
          })
          .reduce((sum, r) => sum + (r.durationSeconds || 0), 0);

        const rawAttendance = attendance.status === 'fulfilled' ? attendance.value : get().attendance;
        const nextAttendance = rawAttendance
          ? {
              ...rawAttendance,
              todayDurationSeconds: rawAttendance.todayDurationSeconds || todayCompletedSeconds,
            }
          : null;
        const nextNetwork =
          networkStatus.status === 'fulfilled' ? networkStatus.value : get().networkStatus;
        const nextWeekly =
          weeklyStats.status === 'fulfilled' ? weeklyStats.value : get().weeklyStats;
        if (nextAttendance) {
          void getOrbitClient().storage.setCache('punch:attendance', nextAttendance);
        }
        void getOrbitClient().system.updateTrayPunch({
          checkedIn: Boolean(nextAttendance?.isCheckedIn),
          elapsedSeconds: nextAttendance?.currentSessionSeconds ?? 0,
          todaySeconds: nextAttendance?.todayDurationSeconds ?? 0,
          weekSeconds: nextWeekly?.totalDurationSeconds ?? nextAttendance?.weekDurationSeconds ?? 0,
          weekTargetSeconds:
            nextWeekly?.targetDurationSeconds ?? nextAttendance?.weekTargetSeconds ?? DEFAULT_WEEK_TARGET_SECONDS,
          networkAllowed: nextNetwork ? nextNetwork.allowed : true,
          authenticated: get().auth.authenticated,
          statusLabel: nextAttendance?.isCheckedIn ? '专注中' : '未打卡',
        }, get().auth.profile?.subject ?? null);
        set({
          punchLoading: false,
          attendance: nextAttendance,
          networkStatus: nextNetwork,
          teamActive: teamActive.status === 'fulfilled' ? teamActive.value.items : get().teamActive,
          feverActive: teamActive.status === 'fulfilled' ? teamActive.value.isFever : get().feverActive,
          feverThreshold:
            teamActive.status === 'fulfilled' ? teamActive.value.feverThreshold : get().feverThreshold,
          weeklyStats: nextWeekly,
          records: nextRecords,
          points: points.status === 'fulfilled' ? points.value : get().points,
          teamRanking: teamRanking.status === 'fulfilled' ? teamRanking.value : get().teamRanking,
          teamEvents: teamEvents.status === 'fulfilled' ? teamEvents.value : get().teamEvents,
          notifications: notifications.status === 'fulfilled' ? notifications.value : get().notifications,
          myTitles: myTitles.status === 'fulfilled' ? myTitles.value : get().myTitles,
        });
      } catch (err) {
        if (!isCurrent()) return;
        const msg = err instanceof Error ? err.message : '拉取 LecPunch 数据失败。';
        set({ punchLoading: false, punchError: msg });
        notifyToast({
          tone: 'error',
          title: '拉取 LecPunch 数据失败',
          description: msg,
        });
      }
    }, { week: getCurrentPunchIsoWeek(), records: 30, notifications: 30 }, options?.afterWrite);
    punchErrorRequested ||= Boolean(options?.notifyOnError);
    return task;
  },

  // 浮窗传入明确操作，每次提交前核对服务端状态，写入失败时核实是否已生效。
  submitFloatingPunch: async ({ action, subject }) => {
    const { authEpoch } = get();
    // 扫描与请求跨异步边界，身份变更后禁止提交或回填旧结果。
    const isCurrent = () => {
      const { auth, authEpoch: currentEpoch } = get();
      return currentEpoch === authEpoch && auth.authenticated && (auth.profile?.subject ?? null) === subject;
    };
    const identityChanged = { ok: false, message: '登录状态已变更，请确认当前账号。' };
    if (!isCurrent()) return identityChanged;
    if (floatingPunchInFlight) return { ok: false, message: '考勤正在处理中。' };

    floatingPunchInFlight = true;
    const checkedIn = action === 'checkIn';
    let snapshot: AttendanceSnapshot | undefined;
    let result: FloatingPunchResult;
    try {
      snapshot = await punchApi.fetchAttendance();
      if (!isCurrent()) return identityChanged;
      if (snapshot.isCheckedIn === checkedIn) {
        result = { ok: true, checkedIn, message: checkedIn ? '当前已签到' : '当前已签退' };
      } else {
        const receipt = await punchApi.commitAttendance(action, isCurrent);
        snapshot = {
          ...snapshot,
          isCheckedIn: checkedIn,
          checkedInAt: checkedIn ? new Date().toISOString() : null,
          activeSessionId: null,
          currentSessionSeconds: 0,
        };
        result = {
          ok: true,
          checkedIn,
          message: checkedIn ? '签到成功' : (receipt.checkOutNotice || '签退成功'),
        };
      }
    } catch (error) {
      if (!isCurrent()) return identityChanged;
      const status = error instanceof PunchApiError ? error.status : undefined;
      result = { ok: false, message: error instanceof Error ? error.message : '考勤操作失败。' };
      // 连接中断或状态冲突时，写入可能已生效。确认后才发送考勤回执。
      if (snapshot && (!status || status === 400 || status === 409 || status >= 500)) {
        snapshot = await punchApi.fetchAttendance().catch(() => undefined);
        if (snapshot?.isCheckedIn === checkedIn) {
          result = { ok: true, checkedIn, message: checkedIn ? '已确认签到' : '已确认签退' };
        } else if (!snapshot) {
          result = { ok: false, message: '暂未确认考勤结果，再操作时会先核对状态。' };
        }
      }
    } finally {
      floatingPunchInFlight = false;
    }

    if (!isCurrent()) return identityChanged;
    if (snapshot) {
      const { weeklyStats, networkStatus } = get();
      set({ attendance: snapshot });
      const orbit = getOrbitClient();
      void orbit.storage.setCache('punch:attendance', snapshot);
      void orbit.system.updateTrayPunch({
        checkedIn: snapshot.isCheckedIn,
        elapsedSeconds: snapshot.currentSessionSeconds ?? 0,
        todaySeconds: snapshot.todayDurationSeconds,
        weekSeconds: weeklyStats?.totalDurationSeconds ?? snapshot.weekDurationSeconds ?? 0,
        weekTargetSeconds: weeklyStats?.targetDurationSeconds ?? snapshot.weekTargetSeconds ?? DEFAULT_WEEK_TARGET_SECONDS,
        networkAllowed: networkStatus?.allowed ?? true,
        authenticated: true,
        statusLabel: snapshot.isCheckedIn ? '专注中' : '未打卡',
      }, subject);
      void get().refreshPunchData({ afterWrite: true });
    }
    return result;
  },

  checkOut: async () => {
    const { attendance, authEpoch } = get();
    if (!attendance?.isCheckedIn) {
      return {
        ok: true,
        skipped: true,
        message: '当前已签退，无需重复操作。',
      };
    }
    try {
      const updated = await punchApi.checkOut();
      if (get().authEpoch === authEpoch) {
        consecutiveEnvMisses = 0;
        lastEnvLeaveNotifiedAt = 0;
        envLeaveNotifiedCount = 0;
        set({ attendance: updated });
        void getOrbitClient().storage.setCache('punch:attendance', updated);
        void get().refreshPunchData({ afterWrite: true });
      }
      const remoteMeta = updated as AttendanceSnapshot & {
        remoteCheckOut?: boolean;
        checkOutNotice?: string;
      };
      const remoteNotice = remoteMeta.remoteCheckOut
        ? remoteMeta.checkOutNotice || '已远程签退，本次专注时长按最后一个有效计时点结算。'
        : null;
      return {
        ok: true,
        message: remoteNotice ?? '已签退，本次专注时长已记录。',
      };
    } catch (err) {
      if (get().authEpoch === authEpoch && err instanceof PunchApiError && err.status === 403) {
        void get().refreshNetworkStatus(false);
      }
      return {
        ok: false,
        message: err instanceof Error ? err.message : '签退失败，请检查网络连接与登录状态。',
        status: err instanceof PunchApiError ? err.status : undefined,
      };
    }
  },

  toggleCheckInOut: async () => {
    const { attendance, networkStatus, authEpoch } = get();
    const isCheckedIn = Boolean(attendance?.isCheckedIn);
    if (isCheckedIn) {
      return get().checkOut();
    }
    // 新服务每次签到都会重新核对白名单，缓存的网络结果只用于提示。
    if (networkStatus && networkStatus.isAllowlisted === undefined && !networkStatus.allowed && !networkStatus.wifiFingerprintEnabled) {
      return {
        ok: false,
        message: networkStatus.reason || '当前网络不在工作室允许签到的白名单范围内。',
      };
    }
    try {
      const updated = await punchApi.checkIn();
      if (get().authEpoch === authEpoch) {
        consecutiveEnvMisses = 0;
        lastEnvLeaveNotifiedAt = 0;
        envLeaveNotifiedCount = 0;
        set({ attendance: updated });
        void getOrbitClient().storage.setCache('punch:attendance', updated);
        void get().refreshPunchData({ afterWrite: true });
      }
      return {
        ok: true,
        message: '签到成功，开始今日专注！',
      };
    } catch (err) {
      if (get().authEpoch === authEpoch && err instanceof PunchApiError && err.status === 403) {
        void get().refreshNetworkStatus(false);
      }
      return {
        ok: false,
        message: err instanceof Error ? err.message : '考勤操作失败，请检查网络策略与登录状态。',
        status: err instanceof PunchApiError ? err.status : undefined,
      };
    }
  },

  setCardGame: (cardGame) => {
    orbitQueries.invalidate('punch/cards');
    lastCardSyncAt = Date.now();
    set({ cardGame, cardGameError: null });
    void getOrbitClient().storage.setCache('punch:card-game', cardGame);
  },

  refreshCardGame: (options) => {
    if (!get().auth.authenticated) return Promise.resolve();
    clearTimeout(cardTimer);
    cardTimer = undefined;
    if (cachedArt) {
      punchApi.prefetchCardArt(cachedArt);
      cachedArt = undefined;
    }
    if (!options?.silent) set({ cardGameError: null });
    const task = readStore(get(), 'punch/cards', async (isCurrent) => {
      cardErrorRequested = !options?.silent;
      lastCardSyncAt = Date.now();

      try {
        const data = await punchApi.fetchCardGame();
        if (!isCurrent()) return;
        set({ cardGame: data, cardGameError: null });
        void getOrbitClient().storage.setCache('punch:card-game', data);
        const ownedOrUnlocked = data.collection
          .filter((c) => c.unlocked)
          .sort((a, b) => b.quantity - a.quantity)
          .map((c) => c.id);
        punchApi.prefetchCardArt(ownedOrUnlocked);
      } catch (err) {
        if (!isCurrent()) return;
        lastCardSyncAt = 0;
        if (cardErrorRequested || !get().cardGame) {
          set({
            cardGameError: err instanceof Error ? err.message : '加载卡牌工坊失败，请稍后重试。',
          });
        }
      }
    }, undefined, options?.afterWrite);
    cardErrorRequested ||= !options?.silent;
    return task;
  },

  setOrbitWsConnected: (connected) => {
    if (wsConnected === connected) return;
    wsConnected = connected;
    repairs.clear();
    sequences.clear();
    reconciled.clear();
    if (connected && get().auth.authenticated) {
      const { auth, authEpoch, permissionsRetryNeeded } = get();
      if (permissionsRetryNeeded) {
        set({ auth: syncPermissions({ ...auth, permissions: undefined }, authEpoch), permissionsRetryNeeded: false });
      }
      // 首连复用启动读取。若读取已在建连前完成，沿用常规轮询，直到连接内成功补齐。
      if (wsHasConnected) repairRealtimeDomain('orbit/center');
      else if (orbitCenterAttemptedEpoch !== get().authEpoch) void get().refreshOrbitCenter();
      wsHasConnected = true;
      repairRealtimeDomain('hub/presence');
    }
  },

  pollHubPresence: async () => {
    const continuous = (sequences.get('hub/presence') ?? -1) >= 0 && reconciled.has('hub/presence');
    if (!continuous || Date.now() - lastPresenceSyncAt >= presencePollLimit) await get().refreshHubPresence();
  },

  syncStaleData: (minIntervalMs = 15_000, resumed = false) => {
    if (!get().auth.authenticated) return;
    // 联网、窗口唤醒与定时同步共用此入口。请求期间合并重复唤醒。
    const { auth, authEpoch, permissionsRetryNeeded } = get();
    if (permissionsRetryNeeded) {
      set({ auth: syncPermissions({ ...auth, permissions: undefined }, authEpoch), permissionsRetryNeeded: false });
    }
    const now = Date.now();
    if (get().studioMembersError) void get().refreshStudioMembers();
    if (get().blogsError && !get().blogsLoading) void get().refreshMemberBlogs();
    if (now - lastPunchSyncAt >= minIntervalMs) void get().refreshPunchData();
    if (cardTimer === undefined && now - lastCardSyncAt >= minIntervalMs) void get().refreshCardGame({ silent: true });
    const continuous = (sequences.get('orbit/center') ?? -1) >= 0 && reconciled.has('orbit/center');
    const centerInterval = continuous && !resumed ? centerPollLimit : minIntervalMs;
    if (now - lastOrbitSyncAt >= centerInterval) void get().refreshOrbitCenter();
    if (resumed && get().activeTab === OrbitNavKey.Hub && now - lastPresenceSyncAt >= minIntervalMs) void get().refreshHubPresence();
    if (now - lastCalendarSyncAt >= minIntervalMs) {
      lastCalendarSyncAt = now;
      void useCalendarStore.getState().syncStudioEvents({ silent: true });
    }
  },

  sendAttendanceHeartbeat: async () => {
    const state = get();
    if (!state.auth.authenticated || !state.attendance?.isCheckedIn || heartbeatInFlight) return;
    heartbeatInFlight = true;
    try {
      // 默认优先读取系统缓存 BSS 列表（避免每 3 分钟主动 WlanScan 造成 CPU/语音丢包尖峰）；
      // 仅当缓存结果未命中工作室环境时，再升级触发一次 force=true 主动复核，减少误报
      let res = await punchApi.sendAttendanceKeepAlive(false);
      if (state.authEpoch !== get().authEpoch) return;
      if (res.environment?.wifiFingerprintEnabled && !res.environment.allowed) {
        try {
          res = await punchApi.sendAttendanceKeepAlive(true);
        } catch {
          // 主动复核失败时保留首次心跳结果
        }
      }
      const latest = get();
      if (state.authEpoch !== latest.authEpoch || !latest.attendance?.isCheckedIn) return;

      const nextAttendance: AttendanceSnapshot = {
        ...latest.attendance,
        currentSessionSeconds: res.elapsedSeconds || latest.attendance.currentSessionSeconds,
      };
      const nextNetwork = res.environment ?? latest.networkStatus;

      set({
        attendance: nextAttendance,
        ...(res.environment ? { networkStatus: res.environment } : {}),
      });
      void getOrbitClient().storage.setCache('punch:attendance', nextAttendance);
      void getOrbitClient().system.updateTrayPunch({
        checkedIn: true,
        elapsedSeconds: nextAttendance.currentSessionSeconds ?? 0,
        todaySeconds: nextAttendance.todayDurationSeconds ?? 0,
        weekSeconds: latest.weeklyStats?.totalDurationSeconds ?? nextAttendance.weekDurationSeconds ?? 0,
        weekTargetSeconds:
          latest.weeklyStats?.targetDurationSeconds ?? nextAttendance.weekTargetSeconds ?? DEFAULT_WEEK_TARGET_SECONDS,
        networkAllowed: nextNetwork ? nextNetwork.allowed : true,
        authenticated: true,
        statusLabel: '专注中',
      }, latest.auth.profile?.subject ?? null);

      if (res.environment?.wifiFingerprintEnabled) {
        if (res.environment.allowed) {
          consecutiveEnvMisses = 0;
          envLeaveNotifiedCount = 0;
        } else {
          consecutiveEnvMisses += 1;
          const now = Date.now();
          // 连续 2 次心跳（约 6 分钟）均未命中工作室环境时温和提醒，每次间隔 30 分钟且同一次离场最多提醒 2 次，
          // 避免循环骚扰，并在 Toast 中提供一键「立即远程签退」动作。
          if (
            consecutiveEnvMisses >= 2 &&
            envLeaveNotifiedCount < 2 &&
            now - lastEnvLeaveNotifiedAt >= 30 * 60_000
          ) {
            lastEnvLeaveNotifiedAt = now;
            envLeaveNotifiedCount += 1;
            const title = '当前网络未通过考勤检查';
            const body =
              '可以直接签退。若签退时仍未通过检查，时长按最后一个有效计时点结算。';
            void getOrbitClient().system.notify(title, body);
            notifyToast({
              tone: 'info',
              title,
              description: body,
              action: {
                label: '立即签退',
                onClick: () => {
                  if (!get().attendance?.isCheckedIn) {
                    notifyToast({
                      tone: 'info',
                      title: '当前已签退',
                      description: '无需重复签退。',
                    });
                    return;
                  }
                  void get().checkOut().then((result) => {
                    if (result.skipped) {
                      notifyToast({
                        tone: 'info',
                        title: '当前已签退',
                        description: result.message,
                      });
                      return;
                    }
                    notifyToast({
                      tone: result.ok ? 'success' : 'error',
                      title: result.ok ? '签退成功' : '签退失败',
                      description: result.message,
                    });
                  });
                },
              },
            });
          }
        }
      }
    } catch (err) {
      // 若服务端已签退或满 5 小时自动失效（400），立即刷新考勤状态同步托盘与计时器
      if (state.authEpoch === get().authEpoch && err instanceof PunchApiError && err.status === 400) {
        consecutiveEnvMisses = 0;
        void get().refreshPunchData();
      }
    } finally {
      heartbeatInFlight = false;
    }
  },

  refreshOrbitCenter: (options) => readStore(get(), 'orbit/center', async (isCurrent) => {
    if (!get().auth.authenticated) return;
    orbitCenterAttemptedEpoch = get().authEpoch;
    lastOrbitSyncAt = Date.now();
    const updates: CenterUpdate[] = [];
    pendingCenterUpdates = updates;
    try {
      const { announcements, notifications } = await orbitServerApi.fetchInboxOverview(isCurrent);
      if (!isCurrent()) return;
      if (announcements.status === 'rejected' || notifications.status === 'rejected') {
        reconciled.delete('orbit/center');
        lastOrbitSyncAt = 0;
      } else if (wsConnected) {
        reconciled.add('orbit/center');
      }
      // 只回填成功的分段。失败段沿用已消费实时增量的当前值，避免重复累计回执。
      const snapshot: CenterSnapshot = {
        orbitAnnouncements: announcements.status === 'fulfilled' ? announcements.value : [],
        orbitNotifications: notifications.status === 'fulfilled' ? notifications.value : [],
        orbitServerOnline: true,
      };
      for (const update of updates) Object.assign(snapshot, update(snapshot));
      set({
        ...(announcements.status === 'fulfilled' && { orbitAnnouncements: snapshot.orbitAnnouncements }),
        ...(notifications.status === 'fulfilled' && { orbitNotifications: snapshot.orbitNotifications }),
        orbitServerOnline: announcements.status === 'fulfilled' || notifications.status === 'fulfilled',
      });
    } catch {
      if (!isCurrent()) return;
      reconciled.delete('orbit/center');
      lastOrbitSyncAt = 0;
      set({ orbitServerOnline: false });
    } finally {
      if (pendingCenterUpdates === updates) pendingCenterUpdates = undefined;
    }
  }, undefined, options?.afterWrite),

  acceptHubRoomInvite: async (notif) => {
    const payload = notif.payload ?? {};
    const appId = typeof payload.appId === 'string' ? payload.appId.trim() : '';
    const appName = (typeof payload.appName === 'string' ? payload.appName.trim() : '') || appId;
    const roomId = typeof payload.roomId === 'string' ? payload.roomId.trim() : '';
    const roomName = typeof payload.roomName === 'string' ? payload.roomName.trim() : undefined;
    const message = typeof payload.message === 'string' ? payload.message.trim() : undefined;
    const modeRaw = payload.mode;
    const mode: MiniAppDisplayMode | undefined =
      modeRaw === 'sidepanel' || modeRaw === 'workspace' || modeRaw === 'standalone' || modeRaw === 'overlay'
        ? modeRaw
        : undefined;
    const meta =
      payload.meta && typeof payload.meta === 'object' && !Array.isArray(payload.meta)
        ? (payload.meta as Record<string, unknown>)
        : undefined;
    const inviterId = typeof payload.inviterId === 'string' ? payload.inviterId.trim() : '';
    const inviterUsername =
      typeof payload.inviterUsername === 'string' ? payload.inviterUsername.trim() : undefined;
    const inviterName =
      (typeof payload.inviterName === 'string' ? payload.inviterName.trim() : '') || '工作室队友';
    const inviterAvatar =
      typeof payload.inviterAvatar === 'string' ? payload.inviterAvatar.trim() : undefined;

    if (!appId || !roomId) {
      notifyToast({
        tone: 'error',
        title: '无法加入房间',
        description: '该组队邀请缺少应用或房间信息。',
      });
      return;
    }

    try {
      // 1. 待处理状态先向服务端确认接受，校验有效期并通知房主
      if (notif.actionStatus === ApprovalState.Pending) {
        await orbitServerApi.handleNotificationAction(notif.id, 'approve');
        set((s) => ({
          orbitNotifications: s.orbitNotifications.map((n) =>
            n.id === notif.id ? { ...n, actionStatus: ApprovalState.Approved, isRead: true } : n,
          ),
        }));
      }

      // 2. 自动解析应用包（内置示例 / 已缓存目录 / 线上最新上架版本，未安装会自动下载安装）
      const state = get();
      const builtin = state.hubBuiltins.find((b) => b.appId === appId);
      const installed = state.hubInstalled.find((i) => i.appId === appId);
      const running = state.hubRuntime.apps.find((r) => r.appId === appId);
      let remoteBundle: MiniAppLaunchInput['remoteBundle'];

      if (!builtin) {
        let catalogItem: MiniAppCatalogItem | null =
          state.hubCatalog.find((c) => c.id === appId) ?? null;
        if (!catalogItem?.activeVersion) {
          try {
            catalogItem = await orbitServerApi.getMiniApp(appId);
          } catch {
            // 若线上不可达，允许回退到本地已安装缓存
          }
        }
        const activeVer = catalogItem?.activeVersion;
        if (activeVer) {
          remoteBundle = {
            version: activeVer.version,
            sourceType: activeVer.sourceType,
            bundleUrl: activeVer.bundleUrl,
            mirrorBundleUrl: activeVer.mirrorBundleUrl,
            bundleSha256: activeVer.bundleSha256,
            bundleSize: activeVer.bundleSize,
            manifest: activeVer.manifest,
            iconUrl: catalogItem?.iconUrl || activeVer.iconUrl,
          };
        } else if (!installed && !running) {
          throw new Error(`未找到作品《${appName}》的可用版本，可能尚未正式发布或已下架`);
        }
      }

      const launchRoom: MiniAppLaunchRoomContext = {
        inviteId: notif.id,
        appId,
        roomId,
        roomName: roomName || undefined,
        mode,
        message: message || undefined,
        meta,
        inviter: {
          userId: inviterId || 'studio-member',
          username: inviterUsername || undefined,
          displayName: inviterName,
          avatar: inviterAvatar || undefined,
        },
        acceptedAt: new Date().toISOString(),
      };

      const manifest = remoteBundle?.manifest ?? builtin?.manifest ?? installed?.manifest;
      await launchHubApp({
        appId,
        mode,
        remoteBundle,
        launchRoom,
      }, {
        appName,
        version: remoteBundle?.version ?? running?.version ?? manifest?.version ?? '',
        iconUrl: remoteBundle?.iconUrl ?? running?.iconUrl,
        engine: manifest?.engine ?? running?.engine,
        type: manifest?.type ?? running?.type,
      }, get);
    } catch (err) {
      void get().refreshOrbitCenter();
      notifyToast({
        tone: 'error',
        title: '接受组队邀请失败',
        description: err instanceof Error ? err.message : '请稍后重试。',
      });
    }
  },

  denyHubRoomInvite: async (notif) => {
    try {
      await orbitServerApi.handleNotificationAction(notif.id, 'deny');
      set((s) => ({
        orbitNotifications: s.orbitNotifications.map((n) =>
          n.id === notif.id ? { ...n, actionStatus: ApprovalState.Denied, isRead: true } : n,
        ),
      }));
      notifyToast({
        tone: 'info',
        title: '已婉拒组队邀请',
        description: '已将你的回复同步给发起邀请的队友。',
      });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '婉拒操作失败',
        description: err instanceof Error ? err.message : '请稍后重试。',
      });
    }
  },

  applyOrbitWsEvent: (event) => {
    if (event.type === 'capsule.updated') {
      const hint = CapsuleUpdateHintSchema.safeParse(event.payload);
      if (hint.success) getOrbitClient().capsule.notifyUpdated(hint.data.channel, hint.data.policySeq);
      return;
    }
    if (event.type === 'orbit.ready') {
      if (wsConnected && Array.isArray(event.payload.domains)) {
        for (const domain of event.payload.domains) {
          if (domain === 'orbit/center' || domain === 'hub/presence') sequences.set(domain, 0);
        }
      }
      return;
    }
    const resolveDomain = () => {
      if (event.type === 'hub.presence.updated') {
        return 'hub/presence';
      }
      if (event.type.startsWith('announcement.') || event.type.startsWith('notification.')) {
        return 'orbit/center';
      }
      return undefined;
    };
    const domain = resolveDomain();
    if (domain && sequences.has(domain)) {
      const last = sequences.get(domain)!;
      const seq = event.seq;
      const numbered = event.domain === domain && typeof seq === 'number' && Number.isSafeInteger(seq) && seq > 0;
      if (numbered && seq <= last) return;
      sequences.set(domain, numbered ? seq : -1);
      if (!numbered || seq !== last + 1) {
        repairRealtimeDomain(domain);
        if (domain === 'hub/presence') return;
      }
    }
    const updateCenter = (update: CenterUpdate) => {
      pendingCenterUpdates?.push(update);
      set(update);
    };
    const mySub = get().auth.profile?.subject;
    if (
      useCalendarStore
        .getState()
        .applyStudioWsEvent(event, mySub, () => get().setActiveTab(OrbitNavKey.Schedule))
    ) {
      return;
    }
    if (event.type === 'announcement.created') {
      const ann = event.payload as unknown as OrbitAnnouncement;
      const isAuthor = ann.authorId === mySub;
      updateCenter((s) => ({
        orbitServerOnline: true,
        orbitAnnouncements: [
          { ...ann, isReadByMe: isAuthor },
          ...s.orbitAnnouncements.filter((a) => a.id !== ann.id),
        ],
      }));
      if (!isAuthor) {
        void getOrbitClient().system.notify('工作室新公告', ann.title);
        notifyToast({
          tone: 'info',
          title: '收到新公告',
          description: ann.title,
          action: { label: '立即查看', onClick: () => get().setActiveTab(OrbitNavKey.Inbox) },
        });
      }
      return;
    }
    if (event.type === 'announcement.updated') {
      const p = event.payload;
      updateCenter((s) => ({
        orbitAnnouncements: s.orbitAnnouncements.map((a) =>
          {
            if (a.id === String(p.id)) {
              return {
                ...a,
                title: typeof p.title === 'string' ? p.title : a.title,
                contentHtml: typeof p.contentHtml === 'string' ? p.contentHtml : a.contentHtml,
                contentText: typeof p.contentText === 'string' ? p.contentText : a.contentText,
                pinned: typeof p.pinned === 'boolean' ? p.pinned : a.pinned,
                updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : a.updatedAt,
              };
            }
            return a;
          },
        ),
      }));
      return;
    }
    if (event.type === 'announcement.deleted') {
      const id = String(event.payload.id ?? '');
      updateCenter((s) => ({
        orbitAnnouncements: s.orbitAnnouncements.filter((a) => a.id !== id),
      }));
      return;
    }
    if (event.type === 'announcement.receipt') {
      const p = event.payload;
      const annId = String(p.announcementId ?? '');
      const readerId = String(p.userId ?? '');
      updateCenter((s) => ({
        orbitAnnouncements: s.orbitAnnouncements.map((a) =>
          {
            if (a.id === annId) {
              return {
                ...a,
                readCount: typeof p.readCount === 'number' ? p.readCount : a.readCount,
                totalCount: typeof p.totalCount === 'number' ? p.totalCount : a.totalCount,
                isReadByMe: a.isReadByMe || readerId === mySub,
              };
            }
            return a;
          },
        ),
      }));
      return;
    }
    if (event.type === NotificationSignal.Created) {
      const notif = event.payload as unknown as OrbitNotificationItem;
      updateCenter((s) => ({
        orbitServerOnline: true,
        orbitNotifications: [notif, ...s.orbitNotifications.filter((n) => n.id !== notif.id)],
      }));
      if (notif.sourceApp === 'orbit-bot') {
        const { silent, botName, level, mood, bubbleText, url } = parseBotPayload(notif.payload);
        if (silent) return;
        const { id, title, body, createdAt } = notif;
        const { pet, system } = getOrbitClient();
        void pet.pushMessage({ id, title, body, createdAt, level, mood, bubbleText, silent: false, ...(url && { url }) });
        void system.notify(title, (body || bubbleText || botName).slice(0, 400), { level, url });
        notifyToast({
          tone: level, title, description: body || bubbleText || botName,
          action: url
            ? { label: '打开链接', onClick: () => void system.openExternal(url) }
            : { label: '前往查看', onClick: () => get().setActiveTab(OrbitNavKey.Inbox) },
        });
        return;
      }
      const isBlogEvent = notif.sourceApp === 'lec-blog';
      if (isBlogEvent && get().auth.authenticated && (get().activeTab === OrbitNavKey.Blogs || get().memberBlogs.length > 0)) {
        void get().refreshMemberBlogs();
      }
      const isRoomInvite = notif.eventType === NotificationKind.HubRoomInvite;
      const blogTargetUrl = isBlogEvent ? parseBlogUrl(notif.payload?.postUrl ?? notif.payload?.blogUrl) : null;
      const blogAuthorId = typeof notif.payload?.userId === 'string' ? notif.payload.userId.trim() : '';
      void getOrbitClient().system.notify(notif.title, notif.body);
      const resolveAction = () => {
        if (isRoomInvite) {
          return { label: '接受并进房', onClick: () => void get().acceptHubRoomInvite(notif) };
        }
        if (blogTargetUrl && blogAuthorId) {
          return { label: '前往阅读', onClick: () => get().openBlogTarget(blogAuthorId, blogTargetUrl.href) };
        }
        return { label: '前往处理', onClick: () => get().setActiveTab(OrbitNavKey.Inbox) };
      };
      notifyToast({
        tone: notif.eventType === NotificationKind.DocEditRequest || isRoomInvite ? 'info' : 'success',
        title: notif.title,
        description: notif.body,
        action: resolveAction(),
      });
      return;
    }
    if (event.type === 'hub.presence.updated') {
      repairRealtimeDomain('hub/presence');
      return;
    }
    if (event.type === 'miniapp.realtime') {
      const p = event.payload;
      if (typeof p.appId === 'string' && typeof p.event === 'string') {
        void getOrbitClient().hub.dispatchRealtimeEvent({
          appId: p.appId,
          roomId: typeof p.roomId === 'string' ? p.roomId : null,
          event: p.event,
          payload: p.payload,
          ts: typeof p.ts === 'number' ? p.ts : Date.now(),
        });
      }
      return;
    }
    if (event.type === NotificationSignal.Updated) {
      const p = event.payload;
      const id = String(p.id ?? '');
      updateCenter((s) => ({
        orbitNotifications: s.orbitNotifications.map((n) =>
          {
            if (n.id === id) {
              return {
                ...n,
                actionStatus:
                  (p.actionStatus as OrbitNotificationItem['actionStatus']) ?? n.actionStatus,
                actionNote: typeof p.actionNote === 'string' ? p.actionNote : n.actionNote,
                isRead: typeof p.isRead === 'boolean' ? p.isRead : n.isRead,
              };
            }
            return n;
          },
        ),
      }));
    }
  },

  equipTitle: async (titleId) => {
    const epoch = get().authEpoch;
    try {
      const updated = await punchApi.equipTitle(titleId);
      if (epoch !== get().authEpoch) return;
      set({ myTitles: updated });
      const activeName = updated.displayTitles.find((t) => !t.forced)?.name;
      notifyToast({
        tone: 'success',
        title: titleId ? `已佩戴「${activeName ?? '新称号'}」` : '已恢复自动佩戴',
        description: '你的工作室在岗卡片与团队周榜已同步更新。',
      });
      void get().refreshPunchData({ afterWrite: true });
    } catch (err) {
      if (epoch !== get().authEpoch) return;
      notifyToast({
        tone: 'error',
        title: '切换称号失败',
        description: err instanceof Error ? err.message : '请稍后重试。',
      });
    }
  },

  setTitleVisibility: async (titleId, hidden) => {
    const epoch = get().authEpoch;
    try {
      const updated = await punchApi.setTitleVisibility(titleId, hidden);
      if (epoch !== get().authEpoch) return;
      set({ myTitles: updated });
      const targetName = updated.catalog.find((t) => t.id === titleId)?.name ?? '称号';
      notifyToast({
        tone: 'success',
        title: hidden ? `已关闭「${targetName}」展示` : `已开启「${targetName}」展示`,
        description: '你的工作室在岗卡片与团队周榜已同步更新。',
      });
      void get().refreshPunchData({ afterWrite: true });
    } catch (err) {
      if (epoch !== get().authEpoch) return;
      notifyToast({
        tone: 'error',
        title: '更新称号开关失败',
        description: err instanceof Error ? err.message : '请稍后重试。',
      });
    }
  },

  ackNotification: async (id) => {
    const epoch = get().authEpoch;
    try {
      await punchApi.acknowledgeNotification(id);
      if (epoch !== get().authEpoch) return;
      set((s) => ({
        notifications: s.notifications.map((n) => (n.id === id ? { ...n, status: PunchReceiptState.Acknowledged } : n)),
      }));
      notifyToast({ tone: 'success', title: '已标记为已读' });
    } catch (err) {
      if (epoch !== get().authEpoch) return;
      notifyToast({
        tone: 'error',
        title: '标记已读失败',
        description: err instanceof Error ? err.message : '请稍后重试。',
      });
    }
  },
}));
