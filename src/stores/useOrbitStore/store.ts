import { z } from 'zod';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import {
  INITIAL_BLOG_VIEW_STATE,
  OrbitConfigSchema,
  type AuthState,
  type DocViewState,
} from '@shared/ipc';
import type { OrbitStoreState, OrbitSet, OrbitGet } from './types';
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

const SESSION_DATA_KEYS = z.enum([
  'ready', 'authEpoch', 'permissionsRetryNeeded', 'activeTab', 'settingsCategory',
  'captainAdminSection', 'growthSegment', 'config', 'auth', 'authRestoreRetrying',
  'docState', 'docRecents', 'memberBlogs', 'myBlog', 'blogPublicConfig', 'blogState',
  'selectedBlogUserId', 'pendingBlogUrl', 'blogsLoading', 'blogsError', 'loginModalOpen',
  'commandPaletteOpen', 'activeOverlayCount', 'uiProviderOverlayCount', 'studioMembers',
  'studioMembersLoading', 'studioMembersError', 'orbitServerOnline', 'orbitAnnouncements',
  'orbitNotifications', 'updateInfo', 'updateBannerDismissed',
]).options;

const PUNCH_DATA_KEYS = z.enum([
  'punchLoading', 'punchError', 'attendance', 'networkStatus', 'teamActive', 'feverActive',
  'feverThreshold', 'weeklyStats', 'records', 'points', 'cardGame', 'cardGameError',
  'teamRanking', 'teamEvents', 'notifications', 'myTitles',
]).options;

const HUB_DATA_KEYS = z.enum([
  'hubRuntime', 'hubBuiltins', 'hubInstalled', 'hubCatalog', 'hubLeaderboard', 'hubPresence',
  'hubLoading', 'hubError',
]).options;

const SESSION_ACTION_KEYS = z.enum([
  'bootstrap', 'setActiveTab', 'setCaptainAdminSection', 'setGrowthSegment', 'openTitleCabinet',
  'setAuthState', 'retryAuthRestore', 'signOut', 'setDocState', 'setBlogState', 'setMyBlog',
  'openBlogTarget', 'consumeBlogUrl', 'clearBlogTarget', 'refreshMemberBlogs',
  'refreshBlogPublicConfig', 'setUpdateInfo', 'dismissUpdateBanner', 'updateConfig',
  'setLoginModalOpen', 'setCommandPaletteOpen', 'setUiProviderOverlayCount', 'pushOverlay',
  'popOverlay', 'refreshDocRecents', 'refreshStudioMembers', 'refreshNetworkStatus',
  'setOrbitWsConnected', 'pollHubPresence', 'syncStaleData', 'sendAttendanceHeartbeat',
  'refreshOrbitCenter', 'acceptHubRoomInvite', 'denyHubRoomInvite', 'applyOrbitWsEvent',
]).options;

const PUNCH_ACTION_KEYS = z.enum([
  'refreshPunchData', 'submitFloatingPunch', 'checkOut', 'toggleCheckInOut', 'setCardGame',
  'refreshCardGame', 'equipTitle', 'setTitleVisibility', 'ackNotification',
]).options;

const HUB_ACTION_KEYS = z.enum([
  'setHubRuntime', 'refreshHubLocal', 'refreshHubData', 'refreshHubDefaultLeaderboard',
  'refreshHubPresence',
]).options;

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
type SessionData = Pick<OrbitStoreState, (typeof SESSION_DATA_KEYS)[number]>;
type PunchData = Pick<OrbitStoreState, (typeof PUNCH_DATA_KEYS)[number]>;
type HubData = Pick<OrbitStoreState, (typeof HUB_DATA_KEYS)[number]>;

const initialSessionData: SessionData = {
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

const initialPunchData: PunchData = {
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

const initialHubData: HubData = {
  hubRuntime: { apps: [] },
  hubBuiltins: [],
  hubInstalled: [],
  hubCatalog: [],
  hubLeaderboard: [],
  hubPresence: [],
  hubLoading: false,
  hubError: null,
};

const KeyRecordSchema = z.record(z.string(), z.unknown());

function createDomainStateSchema<T>(requiredKeys: readonly string[]): z.ZodType<T> {
  return z.custom<T>((value) => {
    const record = KeyRecordSchema.safeParse(value);
    return record.success && requiredKeys.every((key) => Object.hasOwn(record.data, key));
  }, { message: 'Orbit Store 域状态缺少必需字段' });
}

const sessionStateSchema = createDomainStateSchema<SessionStoreState>([
  ...SESSION_DATA_KEYS,
  ...SESSION_ACTION_KEYS,
]);
const punchStateSchema = createDomainStateSchema<PunchStoreState>([
  ...PUNCH_DATA_KEYS,
  ...PUNCH_ACTION_KEYS,
]);
const hubStateSchema = createDomainStateSchema<HubStoreState>([
  ...HUB_DATA_KEYS,
  ...HUB_ACTION_KEYS,
]);
const combinedStateSchema = createDomainStateSchema<OrbitStoreState>([
  ...SESSION_DATA_KEYS,
  ...SESSION_ACTION_KEYS,
  ...PUNCH_DATA_KEYS,
  ...PUNCH_ACTION_KEYS,
  ...HUB_DATA_KEYS,
  ...HUB_ACTION_KEYS,
]);

type DomainStoreHandle = {
  getState: () => Record<string, unknown>;
  setState: (patch: Record<string, unknown>, replace?: boolean) => void;
  subscribe: (listener: () => void) => () => void;
};

function createDomainHandle<T>(store: StoreApi<T>, schema: z.ZodType<T>): DomainStoreHandle {
  return {
    getState: () => KeyRecordSchema.parse(store.getState()),
    setState: (patch, replace = false) => {
      const patchRecord = KeyRecordSchema.parse(patch);
      if (replace) {
        store.setState(schema.parse(patchRecord), true);
        return;
      }
      store.setState((current) => {
        const currentRecord = KeyRecordSchema.parse(current);
        return schema.parse({ ...currentRecord, ...patchRecord });
      });
    },
    subscribe: (listener) => store.subscribe(() => listener()),
  };
}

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

type OrbitStoreListener = (state: OrbitStoreState, previousState: OrbitStoreState) => void;

let combinedSnapshot: OrbitStoreState | null = null;
let dispatching = false;
const listeners = new Set<OrbitStoreListener>();
let sessionStore: StoreApi<SessionStoreState>;
let punchStore: StoreApi<PunchStoreState>;
let hubStore: StoreApi<HubStoreState>;
let handles: DomainStoreHandle[] = [];
const keyOwner = new Map<string, DomainStoreHandle>();

function getCombinedState(): OrbitStoreState {
  if (!combinedSnapshot) {
    combinedSnapshot = combinedStateSchema.parse({
      ...sessionStore.getState(),
      ...punchStore.getState(),
      ...hubStore.getState(),
    });
  }
  return combinedSnapshot;
}

function notifyListeners(): void {
  const previous = combinedSnapshot ?? getCombinedState();
  combinedSnapshot = null;
  const current = getCombinedState();
  for (const listener of [...listeners]) listener(current, previous);
}

/**
 * 兼容旧调用方对 getState() 返回对象上的动作打 spy（如测试里的 spyOn(getState(), 'refreshPunchData')）。
 * 在生成下一份聚合快照前，把旧快照上的运行期修改同步回所属域 Store，避免 spy 丢失。
 */
function flushSnapshotMutations(): void {
  if (!combinedSnapshot) return;
  const snapshot = KeyRecordSchema.parse(combinedSnapshot);
  for (const [key, value] of Object.entries(snapshot)) {
    const owner = keyOwner.get(key);
    if (!owner || owner.getState()[key] === value) continue;
    const wasDispatching = dispatching;
    dispatching = true;
    try {
      owner.setState({ [key]: value });
    } finally {
      dispatching = wasDispatching;
    }
  }
}

function applyStateUpdate(
  partial: Partial<OrbitStoreState> | ((state: OrbitStoreState) => Partial<OrbitStoreState>),
  replace = false,
): void {
  flushSnapshotMutations();
  const next = typeof partial === 'function' ? partial(getCombinedState()) : partial;
  const patchRecord = KeyRecordSchema.safeParse(next);
  if (!patchRecord.success) return;
  const buckets = new Map<DomainStoreHandle, Record<string, unknown>>();
  for (const [key, value] of Object.entries(patchRecord.data)) {
    const owner = keyOwner.get(key);
    if (!owner) {
      throw new Error(`Orbit Store 写入未知键：${key}`);
    }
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
    for (const handle of handles) {
      if (replace) handle.setState(buckets.get(handle) ?? {}, true);
      else if (buckets.has(handle)) handle.setState(buckets.get(handle) ?? {});
    }
  } finally {
    dispatching = wasDispatching;
  }
  if (!wasDispatching && (replace || buckets.size > 0)) notifyListeners();
}

const bridgeSet: OrbitSet = applyStateUpdate;
const bridgeGet: OrbitGet = getCombinedState;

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

sessionStore = createStore<SessionStoreState>(() => ({
  ...initialSessionData,
  ...sessionActions,
}));
punchStore = createStore<PunchStoreState>(() => ({
  ...initialPunchData,
  ...punchActions,
}));
hubStore = createStore<HubStoreState>(() => ({
  ...initialHubData,
  ...hubActions,
}));

handles = [
  createDomainHandle(sessionStore, sessionStateSchema),
  createDomainHandle(punchStore, punchStateSchema),
  createDomainHandle(hubStore, hubStateSchema),
];

function registerKeys(handle: DomainStoreHandle, keys: readonly string[]): void {
  for (const key of keys) {
    if (keyOwner.has(key)) throw new Error(`Orbit Store 键 ${key} 被重复注册`);
    keyOwner.set(key, handle);
  }
}
registerKeys(handles[0]!, [...SESSION_DATA_KEYS, ...SESSION_ACTION_KEYS]);
registerKeys(handles[1]!, [...PUNCH_DATA_KEYS, ...PUNCH_ACTION_KEYS]);
registerKeys(handles[2]!, [...HUB_DATA_KEYS, ...HUB_ACTION_KEYS]);

for (const handle of handles) {
  handle.subscribe(() => {
    if (!dispatching) notifyListeners();
  });
}

const initialCombinedState = getCombinedState();

function subscribeCombined(listener: OrbitStoreListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setFacadeState(
  partial: Partial<OrbitStoreState> | ((state: OrbitStoreState) => Partial<OrbitStoreState>),
  replace?: false,
): void;
function setFacadeState(
  state: OrbitStoreState | ((state: OrbitStoreState) => OrbitStoreState),
  replace: true,
): void;
function setFacadeState(
  partial: Partial<OrbitStoreState> | ((state: OrbitStoreState) => Partial<OrbitStoreState>),
  replace = false,
): void {
  applyStateUpdate(partial, replace);
}

const orbitFacadeStore: StoreApi<OrbitStoreState> = {
  getState: getCombinedState,
  getInitialState: () => initialCombinedState,
  setState: setFacadeState,
  subscribe: subscribeCombined,
};

export function useSessionStore(): SessionStoreState;
export function useSessionStore<T>(selector: (state: SessionStoreState) => T): T;
export function useSessionStore<T>(selector?: (state: SessionStoreState) => T) {
  return selector ? useStore(sessionStore, selector) : useStore(sessionStore);
}
export function usePunchStore(): PunchStoreState;
export function usePunchStore<T>(selector: (state: PunchStoreState) => T): T;
export function usePunchStore<T>(selector?: (state: PunchStoreState) => T) {
  return selector ? useStore(punchStore, selector) : useStore(punchStore);
}
export function useHubStore(): HubStoreState;
export function useHubStore<T>(selector: (state: HubStoreState) => T): T;
export function useHubStore<T>(selector?: (state: HubStoreState) => T) {
  return selector ? useStore(hubStore, selector) : useStore(hubStore);
}

function useOrbitStoreHook(): OrbitStoreState;
function useOrbitStoreHook<T>(selector: (state: OrbitStoreState) => T): T;
function useOrbitStoreHook<T>(selector?: (state: OrbitStoreState) => T) {
  return selector ? useStore(orbitFacadeStore, selector) : useStore(orbitFacadeStore);
}

export const useOrbitStore = Object.assign(useOrbitStoreHook, orbitFacadeStore);

bindStore(useOrbitStore);
