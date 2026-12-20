import { accountScope, orbitQueries } from '@/services/queryCache';
import { resolveEffectivePermissions } from '@shared/permissions';
import { useScheduleStore } from '../useScheduleStore';
import { INITIAL_BLOG_VIEW_STATE } from '@shared/ipc';
import { getOrbitClient } from '@/services/orbitClient';
import { useCalendarStore } from '@/stores/useCalendarStore';
import { notifyToast } from '@/services/orbitToast';
import { runtime, cancelDeferredReads, readPermissions, startInitialReads, syncOverlayWithMain, syncPermissions } from './runtime';
import type { OrbitStoreState, OrbitSet, OrbitGet } from './types';

export function createAuthActions(set: OrbitSet, get: OrbitGet): Pick<OrbitStoreState, 'setAuthState' | 'retryAuthRestore' | 'signOut'> {
  return {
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
        runtime.initializedEpoch = undefined;
        runtime.restoring = undefined;
        runtime.lastPunchSyncAt = runtime.lastOrbitSyncAt = runtime.lastCardSyncAt = runtime.lastPresenceSyncAt = runtime.lastCalendarSyncAt = 0;
        runtime.wsConnected = false;
        runtime.wsHasConnected = false;
        runtime.orbitCenterAttemptedEpoch = undefined;
        runtime.pendingCenterUpdates = undefined;
        runtime.repairs.clear();
        runtime.sequences.clear();
        runtime.reconciled.clear();
        orbitQueries.invalidate();
      }
      if (!get().ready) {
        runtime.pendingAuth = auth;
        set({ permissionsRetryNeeded: false, auth: { ...auth, permissionsPending: auth.authenticated && auth.permissions === undefined }, authEpoch: epoch });
        return;
      }
      if (changed) {
        runtime.blogsRequestId++;
        runtime.docRecentsRequestId++;
        runtime.consecutiveEnvMisses = 0;
        runtime.lastEnvLeaveNotifiedAt = 0;
        runtime.envLeaveNotifiedCount = 0;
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
  };
}
