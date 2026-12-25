import { accountScope, orbitQueries, permissionDenied, queryKey } from '@/services/queryCache';
import type { AuthState } from '@shared/ipc';
import { OrbitNavKey } from '../../shared/business-enums';
import { orbitServerApi, type OrbitRealtimeDomain } from '@/services/orbitServerApi';
import { getOrbitClient } from '@/services/orbitClient';
import type { BlogPublicConfig } from '@/services/blogApi';
import { punchApi } from '@/services/punchApi';
import type { OrbitStoreState, CenterUpdate } from './types';
import type { OrbitNavTab } from './sessionNav';

type StoreHandle = {
  getState: () => OrbitStoreState;
  setState: (partial: Partial<OrbitStoreState> | ((state: OrbitStoreState) => Partial<OrbitStoreState>)) => void;
};

let storeRef: StoreHandle;
export function bindStore(store: StoreHandle): void {
  storeRef = store;
}

export const runtime = {
  lastPunchSyncAt: 0,
  lastOrbitSyncAt: 0,
  // 首连只关心本代际是否发起过读取，失败后的重试仍由同步时钟和重连负责。
  orbitCenterAttemptedEpoch: undefined as number | undefined,
  pendingCenterUpdates: undefined as CenterUpdate[] | undefined,
  lastCalendarSyncAt: 0,
  lastPresenceSyncAt: 0,
  wsConnected: false,
  wsHasConnected: false,
  sequences: new Map<OrbitRealtimeDomain, number>(),
  // 每个连接须先完成 HTTP 补齐与域握手，才能延长相应轮询。
  reconciled: new Set<OrbitRealtimeDomain>(),
  repairs: new Map<OrbitRealtimeDomain, { again: boolean }>(),
  centerPollLimit: 120_000,
  presencePollLimit: 60_000,
  lastCardSyncAt: 0,
  consecutiveEnvMisses: 0,
  lastEnvLeaveNotifiedAt: 0,
  envLeaveNotifiedCount: 0,
  heartbeatInFlight: false,
  floatingPunchInFlight: false,
  blogsRequestId: 0,
  /** 仅最新账号、最新查询能回填命令面板中的最近文档。 */
  docRecentsRequestId: 0,
  blogConfigInFlight: null as Promise<BlogPublicConfig | null> | null,
  MEMBER_BLOG_CACHE: 'blogs:members',
  initializedEpoch: undefined as number | undefined,
  restoring: undefined as { epoch: number; started: Set<string> } | undefined,
  pendingAuth: undefined as AuthState | undefined,
  hubVisit: 0,
  hubOverviewRequest: 0,
  hubLocalRequest: 0,
  blogTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  cardTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  cachedArt: undefined as string[] | undefined,
  punchErrorRequested: false,
  cardErrorRequested: false,
  lastOverlayRequest: undefined as { visible: boolean } | undefined,
};

export function selectAccountScope(state: Pick<OrbitStoreState, 'auth' | 'authEpoch'>) {
  return accountScope(state.auth, state.authEpoch);
}

/** 明确拒绝时不得用另一资源的角色扩大授权，旧服务才允许回退。 */
export async function readPermissions(auth: AuthState) {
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
export function syncPermissions(auth: AuthState, epoch: number): OrbitStoreState['auth'] {
  if (!auth.authenticated) return { ...auth, permissions: undefined };
  if (auth.permissions !== undefined) return auth;
  const pending = { ...auth, permissionsPending: true };
  void readPermissions(auth).then(permissions => {
    const state = storeRef.getState();
    if (state.auth !== pending || state.authEpoch !== epoch) return;
    storeRef.setState({
      auth: permissions === undefined ? auth : { ...auth, permissions: permissions ?? [] },
      permissionsRetryNeeded: permissions === null,
    });
  });
  return pending;
}

export function cancelDeferredReads() {
  clearTimeout(runtime.blogTimer);
  clearTimeout(runtime.cardTimer);
  runtime.blogTimer = runtime.cardTimer = undefined;
  runtime.cachedArt = undefined;
}

export function runDeferredReads(tab: OrbitNavTab) {
  const state = storeRef.getState();
  if (runtime.blogTimer !== undefined && (tab === OrbitNavKey.Blogs || tab === 'punch-studio')) {
    clearTimeout(runtime.blogTimer);
    runtime.blogTimer = undefined;
    void state.refreshMemberBlogs();
  }
  if (runtime.cardTimer !== undefined && tab === OrbitNavKey.PunchCards) {
    clearTimeout(runtime.cardTimer);
    runtime.cardTimer = undefined;
    void state.refreshCardGame({ silent: true });
  }
}

/** 恢复缓存期间保留同代际的首次读取，推送与恢复顺序互换也只启动一次。 */
export function startInitialReads(state: OrbitStoreState, started?: ReadonlySet<string>) {
  if (!state.auth.authenticated || runtime.initializedEpoch === state.authEpoch || runtime.restoring?.epoch === state.authEpoch) return;
  runtime.initializedEpoch = state.authEpoch;
  if (!started?.has('punch/dashboard')) void state.refreshPunchData();
  void state.refreshStudioMembers();
  if (!started?.has('orbit/center') && runtime.orbitCenterAttemptedEpoch !== state.authEpoch) void state.refreshOrbitCenter();
  if (!started?.has('blogs/members')) runtime.blogTimer = setTimeout(() => runDeferredReads(OrbitNavKey.Blogs), 250);
  if (!started?.has('punch/cards')) runtime.cardTimer = setTimeout(() => runDeferredReads(OrbitNavKey.PunchCards), 250);
  runDeferredReads(state.activeTab);
}

export function readStore<T>(state: OrbitStoreState, domain: string, load: (isCurrent: () => boolean) => Promise<T>, params?: unknown, afterWrite = false) {
  if (runtime.restoring?.epoch === state.authEpoch) runtime.restoring.started.add(domain);
  if (afterWrite) orbitQueries.invalidate(domain);
  return orbitQueries.read(queryKey(selectAccountScope(state), domain, params), load);
}

export function readPresence(state: OrbitStoreState, load = () => orbitServerApi.listMiniAppPresence()) {
  const visit = runtime.hubVisit;
  return readStore(state, 'hub/presence', async current => {
    try {
      const items = await load();
      if (current() && visit === runtime.hubVisit && state.authEpoch === storeRef.getState().authEpoch) {
        runtime.lastPresenceSyncAt = Date.now();
        if (runtime.wsConnected) runtime.reconciled.add('hub/presence');
        storeRef.setState({ hubPresence: items });
      }
      return items;
    } catch (error) {
      if (current() && visit === runtime.hubVisit) runtime.reconciled.delete('hub/presence');
      throw error;
    }
  }, { visit });
}

/** 缺口期间每域最多一次在途补齐；等待中又有缺口时，完成后再读一次最新快照。 */
export function repairRealtimeDomain(domain: OrbitRealtimeDomain) {
  const state = storeRef.getState();
  runtime.reconciled.delete(domain);
  // 非工坊页只标记在线名单过期，下次进入工坊时由目录聚合一起读取。
  if (domain === 'hub/presence' && state.activeTab !== OrbitNavKey.Hub) return;
  const pending = runtime.repairs.get(domain);
  if (pending) {
    pending.again = true;
    return;
  }
  const token = { again: false };
  runtime.repairs.set(domain, token);
  orbitQueries.invalidate(domain);
  const request = domain === 'hub/presence' ? state.refreshHubPresence() : state.refreshOrbitCenter();
  void request.finally(() => {
    if (runtime.repairs.get(domain) !== token) return;
    runtime.repairs.delete(domain);
    if (token.again) repairRealtimeDomain(domain);
  });
}

export function syncOverlayWithMain(state: OrbitStoreState): void {
  const anyOpen =
    state.loginModalOpen || state.commandPaletteOpen || state.activeOverlayCount > 0 || state.uiProviderOverlayCount > 0;
  if (anyOpen === runtime.lastOverlayRequest?.visible) return;
  const request = { visible: anyOpen };
  runtime.lastOverlayRequest = request;
  void getOrbitClient().doc.setOverlayVisible(anyOpen).catch((error) => {
    // IPC 失败后允许下一次同步重试。较早请求的失败不能覆盖后来已发送的状态。
    if (runtime.lastOverlayRequest === request) runtime.lastOverlayRequest = undefined;
    console.warn('[Orbit] 原生视图遮挡状态同步失败', error);
  });
}
