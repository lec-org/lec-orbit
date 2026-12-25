import { DesktopUpdateStage } from '../../shared/business-enums';
import { getOrbitClient } from '@/services/orbitClient';
import { punchApi } from '@/services/punchApi';
import { runtime, syncOverlayWithMain } from './runtime';
import type { OrbitStoreState, OrbitSet, OrbitGet } from './types';

export function createUiActions(set: OrbitSet, get: OrbitGet): Pick<OrbitStoreState, 'setUpdateInfo' | 'dismissUpdateBanner' | 'updateConfig' | 'setLoginModalOpen' | 'setCommandPaletteOpen' | 'setUiProviderOverlayCount' | 'pushOverlay' | 'popOverlay' | 'refreshDocRecents' | 'refreshStudioMembers' | 'refreshNetworkStatus'> {
  return {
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
      const requestId = ++runtime.docRecentsRequestId;
      try {
        const docRecents = await getOrbitClient().doc.listRecents(query);
        if (requestId === runtime.docRecentsRequestId) set({ docRecents });
      } catch (error) {
        if (requestId === runtime.docRecentsRequestId) console.warn('[Orbit] 无法刷新最近文档', error);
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
  };
}
