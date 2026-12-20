import { GrowthPanelKey, OrbitNavKey } from '../../shared/business-enums';
import { getOrbitClient } from '@/services/orbitClient';
import { runtime, runDeferredReads } from './runtime';
import type { OrbitStoreState, OrbitSet, OrbitGet } from './types';
import { writeSessionNavState } from './sessionNav';

export function createNavActions(set: OrbitSet, get: OrbitGet): Pick<OrbitStoreState, 'setActiveTab' | 'setGrowthSegment' | 'setCaptainAdminSection' | 'openTitleCabinet'> {
  return {
    setActiveTab: (tab, settingsCategory = 'account') => {
      const prev = get().activeTab;
      if (tab !== OrbitNavKey.Doc && (prev === OrbitNavKey.Doc || get().docState.active)) {
        void getOrbitClient().doc.deactivate();
      }
      if (tab !== OrbitNavKey.Blogs && (prev === OrbitNavKey.Blogs || get().blogState.active)) {
        void getOrbitClient().blog.deactivate();
      }
      if (tab !== OrbitNavKey.Hub && prev === OrbitNavKey.Hub) {
        runtime.hubVisit++;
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
      if (prev !== tab && runtime.blogTimer === undefined && (tab === OrbitNavKey.Blogs || (runtime.restoring && tab === 'punch-studio'))) {
        void get().refreshMemberBlogs();
      }
      runDeferredReads(tab);
      const now = Date.now();
      if (
        (tab === OrbitNavKey.PunchToday || tab === 'punch-growth' || tab === 'punch-studio') &&
        now - runtime.lastPunchSyncAt >= 15_000
      ) {
        void get().refreshPunchData();
      } else if (tab === OrbitNavKey.PunchCards) {
        if (!get().cardGame || now - runtime.lastCardSyncAt >= 15_000) {
          void get().refreshCardGame({ silent: Boolean(get().cardGame) });
        }
      } else if (tab === 'inbox') {
        if (now - runtime.lastOrbitSyncAt >= 15_000) void get().refreshOrbitCenter();
        if (now - runtime.lastPunchSyncAt >= 15_000) void get().refreshPunchData();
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
  };
}
