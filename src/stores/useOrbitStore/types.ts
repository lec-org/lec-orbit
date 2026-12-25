import type {
  AuthState,
  BlogViewState,
  DocRecentItem,
  DocViewState,
  OrbitConfigSnapshot,
  OrbitConfigPatch,
  StudioMemberCard,
  UpdateCheckResult,
  FloatingPunchResult,
  QuickPunchRequest,
} from '@shared/ipc';
import type { BlogPublicConfig, MemberBlogItem, MyBlogDetail } from '@/services/blogApi';
import type {
  InstalledMiniAppRecord,
  MiniAppBuiltinItem,
  MiniAppCatalogItem,
  MiniAppRuntimeSnapshot,
} from '@shared/miniapp';
import type {
  AttendanceRecordItem,
  AttendanceSnapshot,
  CardGameView,
  MyTitlesView,
  MyWeeklyStats,
  NetworkPolicyStatus,
  PointsSummary,
  PunchNotificationItem,
  TeamActiveMember,
  TeamEventItem,
  TeamWeeklyRankingItem,
} from '@shared/punch';
import type {
  ActiveHubPlayer,
  MiniAppLeaderboardItem,
  OrbitAnnouncement,
  OrbitNotificationItem,
  OrbitWsEvent,
} from '@/services/orbitServerApi';
import type {
  CaptainAdminSection,
  GrowthSegment,
  OrbitNavTab,
  SettingsCategory,
} from './sessionNav';

export interface OrbitStoreState {
  ready: boolean;
  /** 身份或角色切换后递增，用于隔离本次认证的读取。 */
  authEpoch: number;
  permissionsRetryNeeded: boolean;
  activeTab: OrbitNavTab;
  /** 只在本次设置页内切换；常规入口始终打开账号，桌宠可直达自己的设置。 */
  settingsCategory: SettingsCategory;
  /** 队长管理二级子页：为 null 时展示一级平铺入口卡片，选中后切换为顶部二级导航工作区。 */
  captainAdminSection: CaptainAdminSection | null;
  growthSegment: GrowthSegment;
  config: OrbitConfigSnapshot;
  auth: AuthState & { permissionsPending?: boolean };
  authRestoreRetrying: boolean;
  docState: DocViewState;
  docRecents: DocRecentItem[];
  memberBlogs: MemberBlogItem[];
  myBlog: MyBlogDetail | null;
  blogPublicConfig: BlogPublicConfig | null;
  blogState: BlogViewState;
  selectedBlogUserId: string | null;
  pendingBlogUrl: string | null;
  blogsLoading: boolean;
  blogsError: string | null;

  /** 弹窗栈：任一弹窗打开时自动通知主进程隐藏原生 WebContentsView 避免层级遮挡。 */
  loginModalOpen: boolean;
  commandPaletteOpen: boolean;
  activeOverlayCount: number;
  /** 新库模态浮层的绝对数量，独立于手工登记。 */
  uiProviderOverlayCount: number;

  /** Punch 核心数据（支持 SQLite SWR 秒开缓存） */
  punchLoading: boolean;
  punchError: string | null;
  attendance: AttendanceSnapshot | null;
  networkStatus: NetworkPolicyStatus | null;
  teamActive: TeamActiveMember[];
  /** 狂热打卡状态与触发人数阈值（优先消费后端 /attendance/team-active 下发结果） */
  feverActive: boolean;
  feverThreshold: number;
  weeklyStats: MyWeeklyStats | null;
  records: AttendanceRecordItem[];
  points: PointsSummary | null;
  cardGame: CardGameView | null;
  cardGameError: string | null;
  teamRanking: TeamWeeklyRankingItem[];
  teamEvents: TeamEventItem[];
  notifications: PunchNotificationItem[];
  myTitles: MyTitlesView | null;

  /** LecSSO 工作室成员公开名片目录（跨工作室动态与今日在岗弹窗共享） */
  studioMembers: StudioMemberCard[];
  studioMembersLoading: boolean;
  studioMembersError: string | null;

  /** Orbit Go 后端实时公告（含 IM 已读回执）与跨应用通知总线 */
  orbitServerOnline: boolean;
  orbitAnnouncements: OrbitAnnouncement[];
  orbitNotifications: OrbitNotificationItem[];

  /** 全局 GitHub Releases 更新状态（跨页面共享与侧栏提醒） */
  updateInfo: UpdateCheckResult | null;
  updateBannerDismissed: boolean;

  /** 工坊（小程序 + 小游戏容器）运行态与目录数据 */
  hubRuntime: MiniAppRuntimeSnapshot;
  hubBuiltins: MiniAppBuiltinItem[];
  hubInstalled: InstalledMiniAppRecord[];
  hubCatalog: MiniAppCatalogItem[];
  hubLeaderboard: MiniAppLeaderboardItem[];
  hubPresence: ActiveHubPlayer[];
  hubLoading: boolean;
  hubError: string | null;

  bootstrap: () => Promise<void>;
  setActiveTab: (tab: OrbitNavTab, settingsCategory?: SettingsCategory) => void;
  setCaptainAdminSection: (section: CaptainAdminSection | null) => void;
  setGrowthSegment: (segment: GrowthSegment) => void;
  openTitleCabinet: () => void;
  setAuthState: (auth: AuthState) => void;
  retryAuthRestore: () => Promise<void>;
  signOut: () => Promise<void>;
  setDocState: (docState: DocViewState) => void;
  setHubRuntime: (snapshot: MiniAppRuntimeSnapshot) => void;
  refreshHubLocal: () => Promise<void>;
  refreshHubData: (options?: { afterWrite?: boolean }) => Promise<void>;
  refreshHubDefaultLeaderboard: () => Promise<void>;
  refreshHubPresence: () => Promise<void>;
  setBlogState: (blogState: BlogViewState) => void;
  setMyBlog: (myBlog: MyBlogDetail | null, expectedEpoch?: number) => void;
  openBlogTarget: (userId: string, url?: string) => void;
  consumeBlogUrl: () => string | null;
  clearBlogTarget: (userId: string) => void;
  refreshMemberBlogs: (options?: { afterWrite?: boolean }) => Promise<void>;
  refreshBlogPublicConfig: (force?: boolean) => Promise<BlogPublicConfig | null>;
  setUpdateInfo: (info: UpdateCheckResult) => void;
  dismissUpdateBanner: () => void;
  updateConfig: (patch: OrbitConfigPatch) => Promise<void>;
  setLoginModalOpen: (open: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setUiProviderOverlayCount: (count: number) => void;
  pushOverlay: () => void;
  popOverlay: () => void;
  refreshDocRecents: (query?: string) => Promise<void>;
  refreshNetworkStatus: (forceWifiScan?: boolean) => Promise<NetworkPolicyStatus | null>;
  refreshPunchData: (options?: { notifyOnError?: boolean; afterWrite?: boolean; forceWifiScan?: boolean }) => Promise<boolean>;
  refreshStudioMembers: (force?: boolean) => Promise<void>;
  refreshCardGame: (options?: { afterWrite?: boolean; silent?: boolean }) => Promise<void>;
  setCardGame: (game: CardGameView) => void;
  refreshOrbitCenter: (options?: { afterWrite?: boolean }) => Promise<void>;
  acceptHubRoomInvite: (notif: OrbitNotificationItem) => Promise<void>;
  denyHubRoomInvite: (notif: OrbitNotificationItem) => Promise<void>;
  setOrbitWsConnected: (connected: boolean) => void;
  pollHubPresence: () => Promise<void>;
  syncStaleData: (minIntervalMs?: number, resumed?: boolean) => void;
  sendAttendanceHeartbeat: () => Promise<void>;
  applyOrbitWsEvent: (event: OrbitWsEvent) => void;
  toggleCheckInOut: () => Promise<{ ok: boolean; message: string; status?: number }>;
  /** 以浮窗选择的方向提交考勤并回传已核实的结果。 */
  submitFloatingPunch: (request: QuickPunchRequest) => Promise<FloatingPunchResult>;
  checkOut: () => Promise<{ ok: boolean; message: string; skipped?: boolean; status?: number }>;
  equipTitle: (titleId: string | null) => Promise<void>;
  setTitleVisibility: (titleId: string, hidden: boolean) => Promise<void>;
  ackNotification: (id: string) => Promise<void>;
}

export type OrbitSet = (
  partial: Partial<OrbitStoreState> | ((state: OrbitStoreState) => Partial<OrbitStoreState>),
) => void;

export type OrbitGet = () => OrbitStoreState;

export type CenterSnapshot = Pick<OrbitStoreState, 'orbitAnnouncements' | 'orbitNotifications' | 'orbitServerOnline'>;
export type CenterUpdate = (state: CenterSnapshot) => Partial<CenterSnapshot>;
