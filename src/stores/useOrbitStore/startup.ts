import { OrbitNavKey } from '../../shared/business-enums';
import { accountScope } from '@/services/queryCache';
import { anchorSessionClock, type AttendanceSnapshot, type CardGameView } from '@shared/punch';
import { getOrbitClient } from '@/services/orbitClient';
import { runtime, readStore, startInitialReads, syncOverlayWithMain, syncPermissions } from './runtime';
import type { OrbitStoreState, OrbitSet, OrbitGet } from './types';

export function createStartupActions(set: OrbitSet, get: OrbitGet): Pick<OrbitStoreState, 'bootstrap'> {
  return {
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
      const auth = runtime.pendingAuth ?? (latestAuth === authBeforeBootstrap ? authSnapshot : latestAuth);
      runtime.pendingAuth = undefined;
      const epoch = get().authEpoch + Number(accountScope(auth, 0) !== accountScope(latestAuth, 0));
      const started = new Set<string>();
      runtime.restoring = { epoch, started };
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
        if (runtime.restoring?.started === started) runtime.restoring = undefined;
      });
      if (get().authEpoch !== epoch) return;
      const cachedAttendance = started.has('punch/dashboard') && get().attendance ? null : attendanceEntry;
      const cachedCardGame = started.has('punch/cards') && get().cardGame ? null : cardEntry;
      if (cachedAttendance || cachedCardGame) {
        set({
          ...(cachedAttendance ? { attendance: anchorSessionClock(cachedAttendance.value, null,
            cachedAttendance.value.sessionSampledAt ?? cachedAttendance.updatedAt) } : {}),
          ...(cachedCardGame ? { cardGame: cachedCardGame.value } : {}),
        });
        if (!started.has('punch/cards') && cachedCardGame?.value?.collection) {
          const ownedIds = cachedCardGame.value.collection
            .filter((c) => c.unlocked && c.quantity > 0)
            .map((c) => c.id);
          runtime.cachedArt = ownedIds;
        }
      }
      startInitialReads(get(), started);
      if (auth.authenticated && accountScope(auth, 0) !== accountScope(authSnapshot, 0)) void get().refreshDocRecents();
    }),
  };
}
