import { useStore, type UseBoundStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import {
  INITIAL_BLOG_VIEW_STATE,
  OrbitConfigSchema,
  type AuthState,
  type DocViewState,
} from '@shared/ipc';
import type { OrbitStoreState } from './types';
import { readSessionNavState } from './sessionNav';
import { bindStore } from './runtime';
import { createStartupActions } from './startup';
import { createNavActions } from './nav';
import { createAuthActions } from './auth';
import { createBlogActions } from './blog';
import { createHubActions } from './hub';
import { createUiActions } from './ui';
import { createPunchActions } from './punch';
import { createSyncActions } from './sync';
import { createRealtimeActions } from './realtime';
import { createTitleActions } from './titles';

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

const initialSessionNav = readSessionNavState();

const SESSION_DATA_KEYS = [
  'ready', 'authEpoch', 'permissionsRetryNeeded', 'activeTab', 'settingsCategory',
  'captainAdminSection', 'growthSegment', 'config', 'auth', 'authRestoreRetrying',
  'docState', 'docRecents', 'memberBlogs', 'myBlog', 'blogPublicConfig', 'blogState',
  'selectedBlogUserId', 'pendingBlogUrl', 'blogsLoading', 'blogsError', 'loginModalOpen',
  'commandPaletteOpen', 'activeOverlayCount', 'uiProviderOverlayCount', 'studioMembers',
  'studioMembersLoading', 'studioMembersError', 'orbitServerOnline', 'orbitAnnouncements',
  'orbitNotifications', 'updateInfo', 'updateBannerDismissed',
] as const;

const PUNCH_DATA_KEYS = [
  'punchLoading', 'punchError', 'attendance', 'networkStatus', 'teamActive', 'feverActive',
  'feverThreshold', 'weeklyStats', 'records', 'points', 'cardGame', 'cardGameError',
  'teamRanking', 'teamEvents', 'notifications', 'myTitles',
] as const;

const HUB_DATA_KEYS = [
  'hubRuntime', 'hubBuiltins', 'hubInstalled', 'hubCatalog', 'hubLeaderboard', 'hubPresence',
  'hubLoading', 'hubError',
] as const;

const SESSION_ACTION_KEYS = [
  'bootstrap', 'setActiveTab', 'setCaptainAdminSection', 'setGrowthSegment', 'openTitleCabinet',
  'setAuthState', 'retryAuthRestore', 'signOut', 'setDocState', 'setBlogState', 'setMyBlog',
  'openBlogTarget', 'consumeBlogUrl', 'clearBlogTarget', 'refreshMemberBlogs',
  'refreshBlogPublicConfig', 'setUpdateInfo', 'dismissUpdateBanner', 'updateConfig',
  'setLoginModalOpen', 'setCommandPaletteOpen', 'setUiProviderOverlayCount', 'pushOverlay',
  'popOverlay', 'refreshDocRecents', 'refreshStudioMembers', 'refreshNetworkStatus',
  'setOrbitWsConnected', 'pollHubPresence', 'syncStaleData', 'sendAttendanceHeartbeat',
  'refreshOrbitCenter', 'acceptHubRoomInvite', 'denyHubRoomInvite', 'applyOrbitWsEvent',
] as const;

const PUNCH_ACTION_KEYS = [
  'refreshPunchData', 'submitFloatingPunch', 'checkOut', 'toggleCheckInOut', 'setCardGame',
  'refreshCardGame', 'equipTitle', 'setTitleVisibility', 'ackNotification',
] as const;

const HUB_ACTION_KEYS = [
  'setHubRuntime', 'refreshHubLocal', 'refreshHubData', 'refreshHubDefaultLeaderboard',
  'refreshHubPresence',
] as const;

type SessionStoreState = Pick<
  OrbitStoreState,
  (typeof SESSION_DATA_KEYS)[number] | (typeof SESSION_ACTION_KEYS)[number]
>;
type PunchStoreState = Pick<
  OrbitStoreState,
  (typeof PUNCH_DATA_KEYS)[number] | (typeof PUNCH_ACTION_KEYS)[number]
>;
type HubStoreState = Pick<
  OrbitStoreState,
  (typeof HUB_DATA_KEYS)[number] | (typeof HUB_ACTION_KEYS)[number]
>;
type DomainStore = StoreApi<Record<string, unknown>>;

const initialSessionData: Record<string, unknown> = {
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
  studioMembers: [],
  studioMembersLoading: false,
  studioMembersError: null,
  orbitServerOnline: false,
  orbitAnnouncements: [],
  orbitNotifications: [],
  updateInfo: null,
  updateBannerDismissed: false,
};

const initialPunchData: Record<string, unknown> = {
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
};

const initialHubData: Record<string, unknown> = {
  hubRuntime: { apps: [] },
  hubBuiltins: [],
  hubInstalled: [],
  hubCatalog: [],
  hubLeaderboard: [],
  hubPresence: [],
  hubLoading: false,
  hubError: null,
};

function assertKeys(label: string, actual: readonly string[], expected: readonly string[]): void {
  const left = [...actual].sort();
  const right = [...expected].sort();
  if (left.length !== right.length || left.some((key, index) => key !== right[index])) {
    throw new Error(`${label} 键集合与约定不一致`);
  }
}

assertKeys('session data', Object.keys(initialSessionData), SESSION_DATA_KEYS);
assertKeys('punch data', Object.keys(initialPunchData), PUNCH_DATA_KEYS);
assertKeys('hub data', Object.keys(initialHubData), HUB_DATA_KEYS);

// 三个真实 Zustand Store 分别持有会话/导航/UI、Punch、Hub 状态与动作。
// useOrbitStore 仅保留为兼容聚合外观，内部通过桥接路由读写，不再是一个巨石 Store。
const sessionStore: DomainStore = createStore<Record<string, unknown>>(() => ({ ...initialSessionData }));
const punchStore: DomainStore = createStore<Record<string, unknown>>(() => ({ ...initialPunchData }));
const hubStore: DomainStore = createStore<Record<string, unknown>>(() => ({ ...initialHubData }));
const domainStores = [sessionStore, punchStore, hubStore] as const;

const keyOwner = new Map<string, DomainStore>();
function registerKeys(store: DomainStore, keys: readonly string[]): void {
  for (const key of keys) {
    if (keyOwner.has(key)) throw new Error(`Orbit Store 键 ${key} 被重复注册`);
    keyOwner.set(key, store);
  }
}
registerKeys(sessionStore, [...SESSION_DATA_KEYS, ...SESSION_ACTION_KEYS]);
registerKeys(punchStore, [...PUNCH_DATA_KEYS, ...PUNCH_ACTION_KEYS]);
registerKeys(hubStore, [...HUB_DATA_KEYS, ...HUB_ACTION_KEYS]);

let combinedSnapshot: OrbitStoreState | null = null;
let dispatching = false;
const listeners = new Set<() => void>();

function getCombinedState(): OrbitStoreState {
  if (!combinedSnapshot) {
    combinedSnapshot = Object.assign(
      {},
      sessionStore.getState(),
      punchStore.getState(),
      hubStore.getState(),
    ) as unknown as OrbitStoreState;
  }
  return combinedSnapshot;
}

/**
 * 兼容旧调用方对 getState() 返回对象上的动作打 spy（如测试里的 spyOn(getState(), 'refreshPunchData')）。
 * 在生成下一份聚合快照前，把旧快照上的运行期修改同步回所属域 Store，避免 spy 丢失。
 */
function flushSnapshotMutations(): void {
  if (!combinedSnapshot) return;
  const snapshot = combinedSnapshot as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(snapshot)) {
    const owner = keyOwner.get(key) ?? sessionStore;
    if (owner.getState()[key] === value) continue;
    const wasDispatching = dispatching;
    dispatching = true;
    try {
      owner.setState({ [key]: value });
    } finally {
      dispatching = wasDispatching;
    }
  }
}

function notifyListeners(): void {
  combinedSnapshot = null;
  for (const listener of [...listeners]) listener();
}

function applyStateUpdate(
  partial: Partial<OrbitStoreState> | ((state: OrbitStoreState) => Partial<OrbitStoreState>),
  replace = false,
): void {
  flushSnapshotMutations();
  const next = typeof partial === 'function' ? partial(getCombinedState()) : partial;
  if (!next || typeof next !== 'object') return;
  const buckets = new Map<DomainStore, Record<string, unknown>>();
  for (const [key, value] of Object.entries(next as Record<string, unknown>)) {
    const owner = keyOwner.get(key) ?? sessionStore;
    let bucket = buckets.get(owner);
    if (!bucket) {
      bucket = {};
      buckets.set(owner, bucket);
    }
    bucket[key] = value;
  }
  const wasDispatching = dispatching;
  dispatching = true;
  try {
    for (const store of domainStores) {
      if (replace) store.setState(buckets.get(store) ?? {}, true);
      else if (buckets.has(store)) store.setState(buckets.get(store)!);
    }
  } finally {
    dispatching = wasDispatching;
  }
  if (!wasDispatching && (replace || buckets.size > 0)) notifyListeners();
}

for (const store of domainStores) {
  store.subscribe(() => {
    if (!dispatching) notifyListeners();
  });
}

const bridgeSet = applyStateUpdate as (
  partial: Partial<OrbitStoreState> | ((state: OrbitStoreState) => Partial<OrbitStoreState>),
) => void;
const bridgeGet = getCombinedState;

const sessionActions = {
  ...createStartupActions(bridgeSet, bridgeGet),
  ...createNavActions(bridgeSet, bridgeGet),
  ...createAuthActions(bridgeSet, bridgeGet),
  ...createBlogActions(bridgeSet, bridgeGet),
  ...createUiActions(bridgeSet, bridgeGet),
  ...createSyncActions(bridgeSet, bridgeGet),
  ...createRealtimeActions(bridgeSet, bridgeGet),
};
const punchActions = {
  ...createPunchActions(bridgeSet, bridgeGet),
  ...createTitleActions(bridgeSet, bridgeGet),
};
const hubActions = createHubActions(bridgeSet, bridgeGet);

assertKeys('session actions', Object.keys(sessionActions), SESSION_ACTION_KEYS);
assertKeys('punch actions', Object.keys(punchActions), PUNCH_ACTION_KEYS);
assertKeys('hub actions', Object.keys(hubActions), HUB_ACTION_KEYS);

sessionStore.setState(sessionActions);
punchStore.setState(punchActions);
hubStore.setState(hubActions);
combinedSnapshot = null;

const initialCombinedState = getCombinedState();

function subscribeCombined(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const orbitFacadeStore = {
  getState: getCombinedState,
  getInitialState: () => initialCombinedState,
  setState: applyStateUpdate,
  subscribe: subscribeCombined,
} as unknown as StoreApi<OrbitStoreState>;

export const useSessionStore = ((selector?: (state: SessionStoreState) => unknown) =>
  selector
    ? useStore(sessionStore as unknown as StoreApi<SessionStoreState>, selector)
    : useStore(sessionStore as unknown as StoreApi<SessionStoreState>)) as {
  <T>(selector: (state: SessionStoreState) => T): T;
  (): SessionStoreState;
};
export const usePunchStore = ((selector?: (state: PunchStoreState) => unknown) =>
  selector
    ? useStore(punchStore as unknown as StoreApi<PunchStoreState>, selector)
    : useStore(punchStore as unknown as StoreApi<PunchStoreState>)) as {
  <T>(selector: (state: PunchStoreState) => T): T;
  (): PunchStoreState;
};
export const useHubStore = ((selector?: (state: HubStoreState) => unknown) =>
  selector
    ? useStore(hubStore as unknown as StoreApi<HubStoreState>, selector)
    : useStore(hubStore as unknown as StoreApi<HubStoreState>)) as {
  <T>(selector: (state: HubStoreState) => T): T;
  (): HubStoreState;
};

export const useOrbitStore = Object.assign(
  function useOrbitStoreHook<T>(selector?: (state: OrbitStoreState) => T) {
    return selector ? useStore(orbitFacadeStore, selector) : useStore(orbitFacadeStore);
  },
  orbitFacadeStore,
) as UseBoundStore<StoreApi<OrbitStoreState>>;

bindStore(useOrbitStore);
