import { getOrbitClient } from '@/services/orbitClient';
import { orbitServerApi } from '@/services/orbitServerApi';
import { runtime, readPresence, readStore } from './runtime';
import type { OrbitStoreState, OrbitSet, OrbitGet } from './types';

export function createHubActions(set: OrbitSet, get: OrbitGet): Pick<OrbitStoreState, 'setHubRuntime' | 'refreshHubLocal' | 'refreshHubData' | 'refreshHubDefaultLeaderboard' | 'refreshHubPresence'> {
  return {
    setHubRuntime: (hubRuntime) => set({ hubRuntime }),

    refreshHubLocal: async () => {
      const request = ++runtime.hubLocalRequest;
      const epoch = get().authEpoch;
      const visit = runtime.hubVisit;
      const orbit = getOrbitClient();
      const [hubBuiltins, hubInstalled, hubRuntime] = await Promise.all([
        orbit.hub.listBuiltins(), orbit.hub.listInstalled(), orbit.hub.getRuntimeSnapshot(),
      ]);
      if (request === runtime.hubLocalRequest && epoch === get().authEpoch && visit === runtime.hubVisit) set({ hubBuiltins, hubInstalled, hubRuntime });
    },

    refreshHubData: (options) => readStore(get(), 'hub/catalog', async (isCurrent) => {
      const epoch = get().authEpoch;
      const visit = runtime.hubVisit;
      // 本地目录失败会结束目录查询，驻留工坊的在线名单和排行仍需独立回退。
      const stillOnHub = () => epoch === get().authEpoch && visit === runtime.hubVisit;
      const current = () => isCurrent() && stillOnHub();
      set({ hubLoading: true, hubError: null });
      const local = get().refreshHubLocal();
      const request = ++runtime.hubOverviewRequest;
      const parts = get().auth.authenticated
        ? orbitServerApi.fetchHubOverview(read => readPresence(get(), read), current, stillOnHub)
        : undefined;
      if (parts) {
        void parts.leaderboard.then(board => {
          if (request === runtime.hubOverviewRequest && stillOnHub()) set({ hubLeaderboard: board.items });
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
    }, { visit: runtime.hubVisit }, options?.afterWrite),

    refreshHubDefaultLeaderboard: () => readStore(get(), 'hub/leaderboard', async current => {
      const visit = runtime.hubVisit;
      // 与进页聚合共用序号，迟到的旧快照不能覆盖切回综合榜后的排名。
      const request = ++runtime.hubOverviewRequest;
      const board = await orbitServerApi.getMiniAppLeaderboard({ sort: 'composite', type: 'all' });
      if (current() && visit === runtime.hubVisit && request === runtime.hubOverviewRequest) set({ hubLeaderboard: board.items });
    }, { sort: 'composite', type: 'all', visit: runtime.hubVisit }),

    refreshHubPresence: async () => {
      if (get().auth.authenticated) await readPresence(get()).catch(() => undefined);
    },
  };
}
