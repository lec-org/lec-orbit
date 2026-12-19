import { DesktopUpdateStage, InviteCodeState } from './business-enums';
import { ChallengeState, DocHostMode } from './business-enums';
import { OrbitPermission } from './permissions';
import { PetDisplayModeSchema, type DesktopPetCursorEvent, type DesktopPetWindowState, type DesktopPetMessageEvent, type InstalledPetPackSummary, type ImportPetPackResult } from './pet';
import { z } from 'zod';
import { GlobalShortcutsSchema, type GlobalShortcutAction, type GlobalShortcutSlot } from './shortcuts';
import type {
  InstalledMiniAppRecord,
  MiniAppBounds,
  MiniAppBuiltinItem,
  MiniAppDisplayMode,
  MiniAppInstallProgress,
  MiniAppLaunchDevUrlInput,
  MiniAppLaunchInput,
  MiniAppLaunchLocalDirInput,
  MiniAppRuntimeSnapshot,
  MiniAppUserPref,
  OrbitAppManifest,
  RunningMiniAppState,
} from './miniapp';
import type {
  ApplySwpuImportInput,
  CreateScheduleInput,
  OrbitSharePackage,
  SaveTimetableInput,
  ScheduleCourseWithMeetings,
  ScheduleDetail,
  ScheduleSummary,
  ScheduleTimetable,
  SwpuImportWindowState,
  SwpuNetworkMode,
  UpdateScheduleInput,
  UpsertCourseInput,
} from './schedule';
import type {
  CalendarCategory,
  CalendarEvent,
  CalendarSnapshot,
  CalendarSubscription,
  CalendarTask,
  ImportIcsFileInput,
  ImportIcsFileResult,
  SaveCalendarCategoryInput,
  SaveCalendarSubscriptionInput,
  UpsertCalendarEventInput,
  UpsertCalendarTaskInput,
} from './calendar';
import type { UpdateChangelog } from './updateChangelog';

export type { UpdateChangelog };

export const ThemePreferenceSchema = z.enum(['system', 'light', 'dark']);
export type ThemePreference = z.infer<typeof ThemePreferenceSchema>;

export const WindowBoundsSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().min(720),
  height: z.number().int().min(520),
  isMaximized: z.boolean().default(false),
});
export type WindowBounds = z.infer<typeof WindowBoundsSchema>;

export const ScheduledReminderSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(60),
  time: z.string().regex(/^\d{2}:\d{2}$/),
  enabled: z.boolean(),
});
export type ScheduledReminder = z.infer<typeof ScheduledReminderSchema>;

export const FloatingPositionSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
});
export type FloatingPoint = FloatingPosition;
export type FloatingPosition = z.infer<typeof FloatingPositionSchema>;

export const FloatingBallDockEdgeSchema = z.enum(['left', 'right', 'top']);
export type FloatingBallDockEdge = z.infer<typeof FloatingBallDockEdgeSchema>;

export const AuthUserProfileSchema = z.object({
  issuer: z.string(),
  subject: z.string(),
  username: z.string().optional(),
  name: z.string().optional(),
  avatar: z.string().optional(),
  organizations: z.array(z.string()).default([]),
  organizationRoles: z.array(z.string()).default([]),
  roles: z.array(z.string()).optional(),
});
export type AuthUserProfile = z.infer<typeof AuthUserProfileSchema>;

export const BackdropPresetSchema = z.enum(['glacier', 'grid', 'sunset', 'sage', 'prism', 'pure']);
export type BackdropPreset = z.infer<typeof BackdropPresetSchema>;

/** 浮窗常态视觉样式：精灵或极简时间。 */
export const FloatingBallVisualSchema = z.enum(['companion', 'minimal']);
export type FloatingBallVisual = z.infer<typeof FloatingBallVisualSchema>;

/** 浮窗球体本体配色：跟随系统、深色黑曜石或浅色。 */
export const FloatingBallThemeSchema = z.enum(['auto', 'dark', 'light']);
export type FloatingBallTheme = z.infer<typeof FloatingBallThemeSchema>;

export const OrbitConfigSchema = z.object({
  schemaVersion: z.number().int().default(1),
  theme: ThemePreferenceSchema.default('system'),
  backdropPreset: BackdropPresetSchema.default('glacier'),
  backdropMotion: z.boolean().default(true),
  /** 竖版程序坞（Dock）基础图标尺寸（px，矮窗时仍会自动按安全高度上限收敛）。 */
  dockBaseSize: z.number().int().min(28).max(46).default(38),
  /** 竖版程序坞（Dock）悬停波峰放大倍率（1 表示关闭放大）。 */
  dockMagnification: z.number().min(1).max(1.75).default(1.35),
  closeToTray: z.boolean().default(true),
  autoLaunch: z.boolean().default(false),
  remindersEnabled: z.boolean().default(true),
  frenzyFlamesEnabled: z.boolean().default(true),
  floatingBallEnabled: z.boolean().default(true),
  desktopPetScale: z.number().min(0.7).max(1.5).default(1),
  desktopPetTheme: ThemePreferenceSchema.default('system'),
  desktopPetRoamEnabled: z.boolean().default(true),
  desktopPetAnchorX: z.number().min(0.05).max(0.95).default(0.86),
  desktopPetEnabled: z.boolean().default(false),
  desktopPetDisplayMode: PetDisplayModeSchema.default('always'),
  desktopPetPackId: z.string().min(1).max(64).default('orbit-default'),
  desktopPetPosition: FloatingPositionSchema.optional(),
  floatingBallPosition: FloatingPositionSchema.optional(),
  floatingBallAutoHide: z.boolean().default(true),
  floatingBallDockEdge: FloatingBallDockEdgeSchema.nullable().default(null),
  /** 浮窗常态样式：精灵或极简时间。 */
  floatingBallVisual: FloatingBallVisualSchema.default('companion'),
  /** 浮窗球体配色：跟随系统、深色黑曜石或浅色。 */
  floatingBallTheme: FloatingBallThemeSchema.default('auto'),
  /** 喝水纯计时提醒开关（仅打卡期间计时）。 */
  hydrationReminderEnabled: z.boolean().default(true),
  /** 喝水提醒间隔（分钟）。 */
  hydrationReminderMinutes: z.number().int().min(15).max(180).default(45),
  /** 每日饮水目标（毫升）。 */
  hydrationDailyGoalMl: z.number().int().min(500).max(5000).default(2000),
  /** 单次饮水记录量（毫升）。 */
  hydrationCupMl: z.number().int().min(50).max(1000).default(250),
  /** 久坐纯计时提醒开关（仅打卡期间计时）。 */
  sedentaryReminderEnabled: z.boolean().default(true),
  /** 久坐提醒间隔（分钟）。 */
  sedentaryReminderMinutes: z.number().int().min(15).max(180).default(60),
  lastLoginHandle: z.string().optional(),
  lastSeenAppVersion: z.string().optional(),
  cachedProfile: AuthUserProfileSchema.nullable().optional(),
  ignoreUnreadableSavedLogin: z.boolean().optional(),
  ignoreSavedDeviceLogin: z.boolean().optional(),
  docHibernateMinutes: z.number().int().min(3).max(120).default(15),
  developerMode: z.boolean().default(false),
  globalShortcuts: GlobalShortcutsSchema.default({}),
  scheduledReminders: z.array(ScheduledReminderSchema).default([
    { id: 'builtin-morning', title: '开始今日专注', time: '09:00', enabled: true },
    { id: 'builtin-afternoon', title: '午后专注提醒', time: '13:30', enabled: true },
    { id: 'builtin-report', title: '记录今日进展与周报', time: '20:30', enabled: true },
  ]),
  windowBounds: WindowBoundsSchema.optional(),
});
export type OrbitConfig = z.infer<typeof OrbitConfigSchema>;

export const OrbitConfigPatchSchema = OrbitConfigSchema.partial().omit({ schemaVersion: true });
export type OrbitConfigPatch = z.infer<typeof OrbitConfigPatchSchema>;

export const AuthStateSchema = z.object({
  authenticated: z.boolean(),
  profile: AuthUserProfileSchema.nullable(),
  isStudioMember: z.boolean(),
  isAdmin: z.boolean(),
  permissions: z.array(z.nativeEnum(OrbitPermission)).optional(),
  canRememberDevice: z.boolean().optional(),
  restoreStatus: z.enum(['restoring', 'unavailable', 'ended', 'invalid', 'legacy-unreadable']).optional(),
  notice: z.enum([
    'remembered', 'save-failed', 'remote-revoke-failed', 'local-clear-failed',
    'local-clear-and-device-revoke-failed',
  ]).optional(),
});
export type AuthState = z.infer<typeof AuthStateSchema>;

export const SignInStepResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('authenticated'),
    auth: AuthStateSchema,
  }),
  z.object({
    status: z.literal('mfa_required'),
    methods: z.array(z.enum(['totp', 'backup_code'])),
    message: z.string(),
  }),
  z.object({
    status: z.literal('error'),
    message: z.string(),
    canFallbackWeb: z.boolean().default(true),
  }),
]);
export type SignInStepResult = z.infer<typeof SignInStepResultSchema>;

export const PasswordSignInInputSchema = z.object({
  handle: z.string().trim().min(1, '请输入账号 Handle'),
  password: z.string().min(1, '请输入密码'),
  rememberDevice: z.boolean().optional(),
});
export type PasswordSignInInput = z.infer<typeof PasswordSignInInputSchema>;

export const MfaVerifyInputSchema = z.object({
  method: z.enum(['totp', 'backup_code']),
  code: z.string().trim().min(4, '请输入验证码'),
});
export type MfaVerifyInput = z.infer<typeof MfaVerifyInputSchema>;

/** 外部浏览器 OAuth 登录选项：支持直达 GitHub / 飞书社交授权或注册页。 */
export const ExternalSignInOptionsSchema = z
  .object({
    provider: z.enum(['github', 'feishu']).optional(),
    firstScreen: z.enum(['sign_in', 'register']).optional(),
    rememberDevice: z.boolean().optional(),
  })
  .optional();
export type ExternalSignInOptions = z.infer<typeof ExternalSignInOptionsSchema>;

export const UpdateAvatarUrlInputSchema = z.object({
  avatarUrl: z
    .string()
    .trim()
    .url('请输入有效的图片链接')
    .refine((v) => v.startsWith('https://') || v.startsWith('http://'), '仅支持 HTTP/HTTPS 图片链接')
    .nullable(),
});
export type UpdateAvatarUrlInput = z.infer<typeof UpdateAvatarUrlInputSchema>;

export const ChangePasswordInputSchema = z.object({
  currentPassword: z.string().min(1, '请输入当前密码'),
  newPassword: z.string().min(8, '新密码长度至少 8 位'),
});
export type ChangePasswordInput = z.infer<typeof ChangePasswordInputSchema>;

export interface AccountActionResult {
  ok: boolean;
  cancelled?: boolean;
  auth?: AuthState;
  message?: string;
}

export interface SocialConnectionIdentity {
  userId: string;
  username: string | null;
  name: string | null;
  email: string | null;
  avatar: string | null;
  profileUrl: string | null;
}

export interface SocialConnectionItem {
  connectorId: string;
  target: string;
  name: string;
  linked: boolean;
  identity: SocialConnectionIdentity | null;
}

export interface CreateStudioInvite {
  label: string;
  maxUses: number | null;
  expiresInDays: number | null;
  allowedStudentNumbers: string | null;
}

export interface StudioInvite {
  id: string;
  label: string;
  code: string;
  maxUses: number | null;
  usedCount: number;
  allowedStudentNumbers: string[];
  expiresAt: string | null;
  status: `${InviteCodeState}`;
}

export interface SocialConnectionsResult {
  ok: boolean;
  items: SocialConnectionItem[];
  message?: string;
}

export interface StudioMemberSocialSummary {
  github: {
    username: string | null;
    name: string | null;
    avatar: string | null;
    profileUrl: string | null;
  } | null;
  feishu: {
    name: string | null;
    enName: string | null;
    avatar: string | null;
    linked: boolean;
  } | null;
}

export interface StudioMemberCard {
  id: string;
  username: string | null;
  name: string | null;
  avatar: string | null;
  enrollYear: number | null;
  roles: string[];
  social: StudioMemberSocialSummary;
}

export interface StudioMembersResult {
  ok: boolean;
  items: StudioMemberCard[];
  message?: string;
}

export const DocBoundsSchema = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  width: z.number().int().min(0),
  height: z.number().int().min(0),
});
export type DocBounds = z.infer<typeof DocBoundsSchema>;

export interface DocPageContext {
  pageId?: string;
  pageSlug?: string;
  pageTitle?: string;
  canEdit?: boolean;
  spaceName?: string;
}

export interface DocEditRequestEvent {
  pageId?: string;
  pageSlug?: string;
  pageTitle?: string;
  reason?: string;
}

export interface DocViewState {
  active: boolean;
  mounted: boolean;
  hibernated: boolean;
  overlayHidden: boolean;
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  hostMode?: `${DocHostMode}`;
  pageContext?: DocPageContext | null;
  /** 暂存只推送提示，准备期间由宿主占位，恢复状态允许重试。 */
  capsuleUpdateReady?: boolean;
  capsuleUpdatingMessage?: string;
  capsulePreparing?: boolean;
  capsuleRecovery?: boolean;
  /** 只传展示所需的进度与授权，不向渲染进程暴露签名信封。 */
  capsuleDownload?: { bytes: number; total: number };
  capsuleUpgrade?: boolean;
  capsuleRemoteAllowed?: boolean;
}

export interface DocRecentItem {
  url: string;
  title: string;
  visitedAt: number;
}

export interface BlogViewState {
  active: boolean;
  mounted: boolean;
  hibernated: boolean;
  overlayHidden: boolean;
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  loadError?: string | null;
}

export const INITIAL_BLOG_VIEW_STATE: BlogViewState = {
  active: false,
  mounted: false,
  hibernated: false,
  overlayHidden: false,
  url: '',
  title: '',
  canGoBack: false,
  canGoForward: false,
  loading: false,
  loadError: null,
};

export interface WeeklyDraftRecord {
  week: string;
  content: string;
  updatedAt: number;
}

export interface ApproveChallengeEvent {
  challengeId: string;
  receivedAt: number;
}

export interface OrbitChallengeDetail {
  challengeId: string;
  appName: string;
  clientHost?: string;
  confirmCode: string;
  requesterIp: string;
  riskLevel: 'normal' | 'high';
  status: `${ChallengeState}`;
  expiresAt: number;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion?: string;
  releaseUrl?: string;
  releaseNotes?: string;
  changelog?: UpdateChangelog;
  publishedAt?: string;
  assetName?: string;
  assetUrl?: string;
  assetSize?: number;
  downloadedFilePath?: string;
  canAutoInstall?: boolean;
  errorMessage?: string;
  available: boolean;
  checked: boolean;
  stage?: `${DesktopUpdateStage}`;
  progressPercent?: number;
}

export interface TrayPunchSummary {
  checkedIn: boolean;
  elapsedSeconds: number;
  todaySeconds?: number;
  weekSeconds?: number;
  weekTargetSeconds?: number;
  networkAllowed?: boolean;
  authenticated?: boolean;
  statusLabel: string;
}

export interface ScannedWifiNetwork {
  bssid: string;
  ssid: string;
  rssi: number;
  seenCount: number;
  totalRounds: number;
  isLikelyHotspot: boolean;
}

export interface WifiScanOptions {
  /** 连续采样轮数（1~5，默认 1；队长采集工作室基线传 3）。 */
  samples?: number;
  /** 是否跳过 20s 缓存强制实时扫描。 */
  force?: boolean;
}

export interface WifiScanResult {
  ok: boolean;
  platform: NodeJS.Platform;
  scannedAt: number;
  rounds: number;
  networks: ScannedWifiNetwork[];
  error?: string;
  permissionDenied?: boolean;
}

/** 健康提醒操作类别：喝水或久坐起身。 */
export type FloatingHealthKind = 'water' | 'sit';

/** 浮窗 106px 提醒接管层类型。 */
export type FloatingAlertKind = 'checkout' | 'water' | 'sit';

/** 主进程推送给浮窗的相对球心光标偏移量（DIP）。 */
export interface FloatingCursorGaze {
  dx: number;
  dy: number;
}

/** 浮窗快捷签到/签退执行结果。 */
export interface FloatingPunchResult {
  ok: boolean;
  checkedIn?: boolean;
  message?: string;
}

/** 悬浮球按钮明确选择的考勤操作。 */
export type FloatingPunchAction = 'checkIn' | 'checkOut';

/** 主窗执行的浮窗考勤请求，绑定发起时的登录身份。 */
export interface QuickPunchRequest {
  requestId: string;
  action: FloatingPunchAction | 'refresh';
  subject: string | null;
}

/** 主窗回传主进程的快捷打卡执行结果载荷。 */
export interface QuickPunchResultPayload extends FloatingPunchResult {
  requestId: string;
}

/** 浮窗健康提醒与当日轻量统计快照。 */
export interface FloatingHealthSnapshot {
  dateKey: string;
  waterEnabled: boolean;
  waterIntervalSec: number;
  waterElapsedSec: number;
  waterDismissed: boolean;
  waterMl: number;
  waterGoalMl: number;
  waterCupMl: number;
  lastDrinkText: string | null;
  sitEnabled: boolean;
  sitIntervalSec: number;
  sitElapsedSec: number;
  sitDismissed: boolean;
  standCount: number;
  lastStandText: string | null;
  checkoutAlertActive: boolean;
  checkoutAlertDismissed: boolean;
}

/** 主窗可见时由主进程下发的轻量化健康提醒事件。 */
export interface HealthReminderDueEvent {
  kind: FloatingHealthKind;
  title: string;
  body: string;
}

/** 推送给浮窗渲染层的完整状态对象。 */
export interface FloatingBallState extends TrayPunchSummary {
  autoHide?: boolean;
  dockEdge?: FloatingBallDockEdge | null;
  expanded: boolean;
  theme: ThemePreference;
  visual: FloatingBallVisual;
  ballTheme: FloatingBallTheme;
  health: FloatingHealthSnapshot;
}

/** 系统状态不可用时仅标记当前快照，不写入偏好文件。 */
export type OrbitConfigSnapshot = OrbitConfig & { autoLaunchUnavailable?: boolean };

/** Preload 暴露给渲染进程的严格类型化桥接接口。 */
export interface OrbitBridge {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  auth: {
    getState: () => Promise<AuthState>;
    retryRestore: () => Promise<AuthState>;
    openDeviceSessions: () => Promise<void>;
    signInWithPassword: (input: PasswordSignInInput) => Promise<SignInStepResult>;
    verifyMfa: (input: MfaVerifyInput) => Promise<SignInStepResult>;
    signInWithEmbeddedWindow: (
      options: ExternalSignInOptions,
      onAuthorizationUrl: (url: string) => void,
    ) => Promise<SignInStepResult>;
    cancelExternalSignIn: () => Promise<void>;
    getApiToken: (target: 'orbit' | 'sso' | 'punch') => Promise<string | null>;
    pickAndUploadAvatar: () => Promise<AccountActionResult>;
    updateAvatarUrl: (input: UpdateAvatarUrlInput) => Promise<AccountActionResult>;
    changePassword: (input: ChangePasswordInput) => Promise<AccountActionResult>;
    getSocialConnections: () => Promise<SocialConnectionsResult>;
    /** 邀请码读写统一以 null 表示明确拒绝；空列表为 []，其他故障仍 reject。 */
    listStudioInvites: () => Promise<StudioInvite[] | null>;
    createStudioInvite: (input: CreateStudioInvite) => Promise<StudioInvite | null>;
    revokeStudioInvite: (id: string) => Promise<StudioInvite | null>;
    listStudioMembers: () => Promise<StudioMembersResult>;
    signOut: () => Promise<AuthState>;
    onStateChanged: (listener: (state: AuthState) => void) => () => void;
  };
  capsule: {
    /** 只提示主进程复查签名策略，不能指定下载地址或安装目标。 */
    notifyUpdated: (channel: string, policySeq: number) => void;
  };
  doc: {
    activate: (bounds: DocBounds, url?: string) => Promise<DocViewState>;
    deactivate: () => Promise<void>;
    setBounds: (bounds: DocBounds) => Promise<void>;
    setOverlayVisible: (visible: boolean) => Promise<void>;
    navigate: (url: string) => Promise<void>;
    goBack: () => Promise<void>;
    goForward: () => Promise<void>;
    checkCapsuleUpdate: () => Promise<void>;
    reload: () => Promise<void>;
    openExternal: () => Promise<void>;
    getState: () => Promise<DocViewState>;
    listRecents: (query?: string) => Promise<DocRecentItem[]>;
    onStateChanged: (listener: (state: DocViewState) => void) => () => void;
    onEditRequestTriggered: (listener: (payload: DocEditRequestEvent) => void) => () => void;
  };
  blog: {
    activate: (bounds: DocBounds, url?: string) => Promise<BlogViewState>;
    deactivate: () => Promise<void>;
    setBounds: (bounds: DocBounds) => Promise<void>;
    navigate: (url: string) => Promise<void>;
    goBack: () => Promise<void>;
    goForward: () => Promise<void>;
    reload: () => Promise<void>;
    openExternal: () => Promise<void>;
    getState: () => Promise<BlogViewState>;
    onStateChanged: (listener: (state: BlogViewState) => void) => () => void;
  };
  storage: {
    getCache: <T = unknown>(key: string) => Promise<{ value: T; updatedAt: number } | null>;
    setCache: (key: string, value: unknown) => Promise<void>;
    getWeeklyDraft: (week: string) => Promise<WeeklyDraftRecord | null>;
    saveWeeklyDraft: (week: string, content: string) => Promise<WeeklyDraftRecord>;
    clearUserCache: () => Promise<void>;
  };
  system: {
    getConfig: () => Promise<OrbitConfigSnapshot>;
    updateConfig: (patch: OrbitConfigPatch) => Promise<OrbitConfigSnapshot>;
    openExternal: (url: string) => Promise<void>;
    copyText: (text: string) => Promise<void>;
    notify: (title: string, body: string, bot?: Pick<DesktopPetMessageEvent, 'level' | 'url'>) => Promise<void>;
    updateTrayPunch: (summary: TrayPunchSummary, subject: string | null) => Promise<void>;
    scanWifi: (options?: WifiScanOptions) => Promise<WifiScanResult>;
    openLocationSettings: () => Promise<boolean>;
    getUpdateState: () => Promise<UpdateCheckResult>;
    checkUpdate: () => Promise<UpdateCheckResult>;
    downloadUpdate: () => Promise<UpdateCheckResult>;
    installUpdate: () => Promise<void>;
    getVersionChangelog: (version?: string) => Promise<UpdateChangelog | null>;
    onUpdateStateChanged: (listener: (state: UpdateCheckResult) => void) => () => void;
    onCommandPaletteRequested: (listener: () => void) => () => void;
    onGlobalShortcut: (listener: (action: GlobalShortcutAction) => void) => () => void;
    isGlobalShortcutActive: (action: GlobalShortcutAction, slot?: GlobalShortcutSlot) => Promise<boolean>;
    setShortcutRecording: (recording: boolean) => void;
    setGlobalShortcut: (action: GlobalShortcutAction, accelerator: string, slot?: GlobalShortcutSlot) => Promise<void>;
    onQuickPunchRequested: (listener: (request?: QuickPunchRequest) => void) => () => void;
    reportQuickPunchResult: (payload: QuickPunchResultPayload) => void;
    onHealthReminderDue: (listener: (event: HealthReminderDueEvent) => void) => () => void;
  };
  approve: {
    getChallenge: (challengeId: string) => Promise<OrbitChallengeDetail>;
    decide: (challengeId: string, action: 'approve' | 'deny') => Promise<OrbitChallengeDetail>;
    closeWindow: () => Promise<void>;
    onChallengeReceived: (listener: (event: ApproveChallengeEvent) => void) => () => void;
    promptBiometric: (reason: string) => Promise<boolean>;
  };
  pet: {
    getState(): Promise<DesktopPetWindowState>;
    listPacks(): Promise<InstalledPetPackSummary[]>;
    importPack(): Promise<ImportPetPackResult>;
    removePack(packId: string): Promise<{ ok: boolean; message?: string }>;
    selectPack(packId: string): Promise<DesktopPetWindowState>;
    pushMessage(message: DesktopPetMessageEvent): Promise<void>;
    notifyBubbleIdle(): Promise<void>;
    notifyWalletChanged(): Promise<void>;
    setIgnoreMouseEvents(ignore: boolean): Promise<void>;
    saveAnchorX(anchorX: number): Promise<void>;
    onCursor(listener: (cursor: DesktopPetCursorEvent) => void): () => void;
    startDrag(cursor: FloatingPoint): Promise<void>;
    dragMove(cursor: FloatingPoint): Promise<void>;
    endDrag(): Promise<void>;
    openInbox(): Promise<void>;
    openSettings(): Promise<void>;
    openExternalUrl(url: string): Promise<void>;
    onStateChanged(listener: (state: DesktopPetWindowState) => void): () => void;
    onMessage(listener: (message: DesktopPetMessageEvent) => void): () => void;
    onWalletChanged(listener: () => void): () => void;
    onNavigateMain(listener: (tab: 'inbox' | 'settings') => void): () => void;
  };
  floating: {
    getState: () => Promise<FloatingBallState>;
    setExpanded: (expanded: boolean) => Promise<void>;
    setIgnoreMouseEvents: (ignore: boolean) => Promise<void>;
    startDrag: (point?: { x: number; y: number }) => Promise<void>;
    dragMove: (point?: { x: number; y: number }) => Promise<void>;
    endDrag: (commit?: boolean, point?: FloatingPosition, visualOffset?: FloatingPosition) => Promise<void>;
    setTucked?: (tucked: boolean) => Promise<void>;
    moveTo: (x: number, y: number) => Promise<void>;
    snapToEdge: (visualOffset?: FloatingPosition) => Promise<void>;
    submitPunch: (action: FloatingPunchAction) => Promise<FloatingPunchResult>;
    openMain: () => Promise<void>;
    completeHealthAction: (kind: FloatingHealthKind) => Promise<void>;
    dismissAlert: (kind: FloatingAlertKind) => Promise<void>;
    onStateChanged: (listener: (state: FloatingBallState) => void) => () => void;
    onCursorGaze: (listener: (delta: FloatingCursorGaze) => void) => () => void;
  };
  hub: {
    listBuiltins: () => Promise<MiniAppBuiltinItem[]>;
    listInstalled: () => Promise<InstalledMiniAppRecord[]>;
    getRuntimeSnapshot: () => Promise<MiniAppRuntimeSnapshot>;
    prepare: (input: MiniAppLaunchInput) => Promise<InstalledMiniAppRecord | null>;
    cancelLaunch: (appId: string) => Promise<boolean>;
    launch: (input: MiniAppLaunchInput) => Promise<RunningMiniAppState>;
    launchLocalDir: (input: MiniAppLaunchLocalDirInput) => Promise<RunningMiniAppState>;
    launchDevUrl: (input: MiniAppLaunchDevUrlInput) => Promise<RunningMiniAppState>;
    switchMode: (appId: string, mode: MiniAppDisplayMode) => Promise<RunningMiniAppState | null>;
    close: (appId: string) => Promise<void>;
    reload: (appId: string) => Promise<void>;
    openDevTools: (appId: string) => Promise<void>;
    toggleFullscreen: (appId: string) => Promise<void>;
    setSidepanelBounds: (bounds: MiniAppBounds, width?: number) => Promise<void>;
    setWorkspaceBounds: (bounds: MiniAppBounds) => Promise<void>;
    uninstall: (appId: string) => Promise<void>;
    clearCache: () => Promise<{ freedBytes: number }>;
    pickLocalDir: () => Promise<{ ok: boolean; cancelled?: boolean; dirPath?: string; manifest?: OrbitAppManifest; error?: string }>;
    pickZipFile: () => Promise<{ ok: boolean; cancelled?: boolean; filePath?: string; fileName?: string; sizeBytes?: number; manifest?: OrbitAppManifest; error?: string }>;
    readZipFileBase64: (filePath: string) => Promise<{ base64: string; fileName: string; sizeBytes: number }>;
    getAppPref: (appId: string) => Promise<MiniAppUserPref>;
    setAppPref: (appId: string, patch: Partial<Omit<MiniAppUserPref, 'appId'>>) => Promise<MiniAppUserPref>;
    listAppPrefs: () => Promise<MiniAppUserPref[]>;
    onRuntimeChanged: (listener: (snapshot: MiniAppRuntimeSnapshot) => void) => () => void;
    onInstallProgress: (listener: (progress: MiniAppInstallProgress) => void) => () => void;
    onToastRequested: (listener: (payload: { appId: string; appName: string; message: string; tone?: 'info' | 'success' | 'warning' | 'error' }) => void) => () => void;
    dispatchRealtimeEvent: (payload: { appId: string; roomId?: string | null; event: string; payload?: unknown; ts?: number }) => Promise<void>;
  };
  schedule: {
    listSchedules: () => Promise<ScheduleSummary[]>;
    getDetail: (scheduleId?: string) => Promise<ScheduleDetail | null>;
    createSchedule: (input: CreateScheduleInput) => Promise<ScheduleSummary>;
    updateSchedule: (input: UpdateScheduleInput) => Promise<ScheduleSummary | null>;
    setActiveSchedule: (scheduleId: string) => Promise<boolean>;
    deleteSchedule: (scheduleId: string) => Promise<void>;
    clearCourses: (scheduleId: string) => Promise<void>;
    upsertCourse: (input: UpsertCourseInput) => Promise<ScheduleCourseWithMeetings>;
    deleteCourses: (scheduleId: string, courseIds: string[]) => Promise<void>;
    listTimetables: () => Promise<ScheduleTimetable[]>;
    saveTimetable: (input: SaveTimetableInput) => Promise<ScheduleTimetable>;
    getImportState: () => Promise<SwpuImportWindowState>;
    openSwpuImport: (options?: {
      networkMode?: SwpuNetworkMode;
      clearSession?: boolean;
    }) => Promise<SwpuImportWindowState>;
    fetchSwpuSchedule: (termCode?: string) => Promise<SwpuImportWindowState>;
    closeSwpuImport: () => Promise<SwpuImportWindowState>;
    applySwpuImport: (input: ApplySwpuImportInput) => Promise<ScheduleDetail>;
    exportIcs: (scheduleId: string) => Promise<{ ok: boolean; cancelled?: boolean; filePath?: string; message?: string }>;
    exportShareJson: (scheduleId: string) => Promise<{ ok: boolean; json?: string; message?: string }>;
    importShareJson: (rawJson: string) => Promise<{ ok: boolean; detail?: ScheduleDetail; message?: string }>;
    onImportStateChanged: (listener: (state: SwpuImportWindowState) => void) => () => void;
  };
  calendar: {
    getSnapshot: () => Promise<CalendarSnapshot>;
    saveCategory: (input: SaveCalendarCategoryInput) => Promise<CalendarCategory>;
    setCategoryVisible: (categoryId: string, visible: boolean) => Promise<void>;
    deleteCategory: (categoryId: string) => Promise<void>;
    upsertEvent: (input: UpsertCalendarEventInput) => Promise<CalendarEvent>;
    deleteEvent: (eventId: string) => Promise<void>;
    upsertTask: (input: UpsertCalendarTaskInput) => Promise<CalendarTask>;
    toggleTask: (taskId: string, completed: boolean) => Promise<CalendarTask | null>;
    deleteTask: (taskId: string) => Promise<void>;
    saveSubscription: (
      input: SaveCalendarSubscriptionInput,
    ) => Promise<{ subscription: CalendarSubscription; itemCount: number; warning?: string }>;
    refreshSubscription: (
      subscriptionId: string,
    ) => Promise<{ subscription: CalendarSubscription; itemCount: number; warning?: string }>;
    setSubscriptionVisible: (subscriptionId: string, visible: boolean) => Promise<void>;
    deleteSubscription: (subscriptionId: string) => Promise<void>;
    importIcsFile: (input?: ImportIcsFileInput) => Promise<ImportIcsFileResult>;
  };
}
