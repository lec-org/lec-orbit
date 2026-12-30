import { CaptainPanelKey, GrowthPanelKey, OrbitNavKey } from '../../shared/business-enums';

export type OrbitNavTab =
  `${OrbitNavKey}`;

export type CaptainAdminSection = `${CaptainPanelKey}`;

export type GrowthSegment = `${GrowthPanelKey}`;

export type SettingsCategory = 'account' | 'appearance' | 'reminders' | 'extensions' | 'pet' | 'storage';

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
