import { create } from 'zustand';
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

  ...createStartupActions(set as any, get),
  ...createNavActions(set as any, get),
  ...createAuthActions(set as any, get),
  ...createBlogActions(set as any, get),
  ...createHubActions(set as any, get),
  ...createUiActions(set as any, get),
  ...createPunchActions(set as any, get),
  ...createSyncActions(set as any, get),
  ...createRealtimeActions(set as any, get),
  ...createTitleActions(set as any, get),
}));

bindStore(useOrbitStore as any);
