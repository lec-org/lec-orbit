import { DesktopUpdateStage } from '../shared/business-enums';
/** 渲染层统一访问 window.orbit 的类型安全封装；在纯浏览器调试时提供无副作用降级。 */
import {
  INITIAL_BLOG_VIEW_STATE,
  OrbitConfigSchema,
  type AuthState,
  type DocViewState,
  type OrbitBridge,
  type OrbitConfig,
} from '@shared/ipc';
import {
  DEFAULT_TIMETABLE_ID,
  DEFAULT_TIMETABLE_NAME,
  INITIAL_SWPU_IMPORT_STATE,
  SWPU_CHENGDU_DEFAULT_SLOTS,
} from '@shared/schedule';

import { BUILTIN_DEFAULT_PET_PACK, type DesktopPetWindowState } from '../shared/pet';

async function browserPetState(): Promise<DesktopPetWindowState> {
  return {
    enabled: fallbackConfig.desktopPetEnabled, visible: false, pack: BUILTIN_DEFAULT_PET_PACK,
    scale: fallbackConfig.desktopPetScale, petTheme: fallbackConfig.desktopPetTheme,
    roamEnabled: fallbackConfig.desktopPetRoamEnabled, anchorX: fallbackConfig.desktopPetAnchorX,
    displayMode: fallbackConfig.desktopPetDisplayMode, theme: fallbackConfig.theme,
  };
}

let fallbackConfig: OrbitConfig = OrbitConfigSchema.parse({});

const fallbackAuth: AuthState = {
  authenticated: false,
  profile: null,
  isStudioMember: false,
  isAdmin: false,
};

const fallbackDocState: DocViewState = {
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

const browserFallback: OrbitBridge = {
  platform: 'darwin',
  isPackaged: false,
  auth: {
    getState: async () => fallbackAuth,
    retryRestore: async () => fallbackAuth,
    openDeviceSessions: async () => undefined,
    signInWithPassword: async () => ({
      status: 'error',
      message: '当前处于纯浏览器预览模式，请通过 pnpm dev 启动 Electron 客户端完成 LecSSO 登录。',
      canFallbackWeb: false,
    }),
    verifyMfa: async () => ({
      status: 'error',
      message: '当前未连接到桌面主进程。',
      canFallbackWeb: false,
    }),
    signInWithEmbeddedWindow: async () => ({
      status: 'error',
      message: '请通过 Electron 桌面端打开浏览器快捷登录。',
      canFallbackWeb: false,
    }),
    cancelExternalSignIn: async () => undefined,
    getApiToken: async () => null,
    listStudioInvites: async () => { throw new Error('请在桌面客户端中管理邀请码。'); },
    createStudioInvite: async () => { throw new Error('请在桌面客户端中管理邀请码。'); },
    revokeStudioInvite: async () => { throw new Error('请在桌面客户端中管理邀请码。'); },
    pickAndUploadAvatar: async () => ({ ok: false, message: '请在桌面客户端中操作。' }),
    updateAvatarUrl: async () => ({ ok: false, message: '请在桌面客户端中操作。' }),
    changePassword: async () => ({ ok: false, message: '请在桌面客户端中操作。' }),
    getSocialConnections: async () => ({
      ok: false,
      items: [],
      message: '请在桌面客户端中查看第三方账号绑定状态。',
    }),
    listStudioMembers: async () => ({
      ok: false,
      items: [],
      message: '请在桌面客户端中查看工作室成员名片。',
    }),
    signOut: async () => fallbackAuth,
    onStateChanged: () => () => undefined,
  },
  capsule: { notifyUpdated: () => {} },
  doc: {
    activate: async () => fallbackDocState,
    deactivate: async () => undefined,
    setBounds: async () => undefined,
    setOverlayVisible: async () => undefined,
    navigate: async () => undefined,
    goBack: async () => undefined,
    goForward: async () => undefined,
    checkCapsuleUpdate: async () => undefined,
    reload: async () => undefined,
    openExternal: async () => {
      window.open(fallbackDocState.url, '_blank', 'noopener,noreferrer');
    },
    getState: async () => fallbackDocState,
    listRecents: async () => [],
    onStateChanged: () => () => undefined,
    onEditRequestTriggered: () => () => undefined,
  },
  blog: {
    activate: async () => INITIAL_BLOG_VIEW_STATE,
    deactivate: async () => undefined,
    setBounds: async () => undefined,
    navigate: async () => undefined,
    goBack: async () => undefined,
    goForward: async () => undefined,
    reload: async () => undefined,
    openExternal: async () => undefined,
    getState: async () => INITIAL_BLOG_VIEW_STATE,
    onStateChanged: () => () => undefined,
  },
  storage: {
    getCache: async () => null,
    setCache: async () => undefined,
    getWeeklyDraft: async () => null,
    saveWeeklyDraft: async (week, content) => ({ week, content, updatedAt: Date.now() }),
    clearUserCache: async () => undefined,
  },
  system: {
    getConfig: async () => fallbackConfig,
    isGlobalShortcutActive: async () => false,
    setShortcutRecording: () => undefined,
    setGlobalShortcut: async () => { throw new Error('仅桌面端支持全局快捷键'); },
    updateConfig: async (patch) => {
      fallbackConfig = OrbitConfigSchema.parse({ ...fallbackConfig, ...patch });
      return fallbackConfig;
    },
    openExternal: async (url) => {
      window.open(url, '_blank', 'noopener,noreferrer');
    },
    copyText: async (text) => {
      await navigator.clipboard?.writeText(text).catch(() => undefined);
    },
    notify: async () => undefined,
    updateTrayPunch: async () => undefined,
    scanWifi: async () => ({
      ok: false,
      platform: 'darwin',
      scannedAt: Date.now(),
      rounds: 1,
      networks: [],
      error: '仅 Electron 桌面端支持读取周边 Wi-Fi 环境指纹。',
    }),
    openLocationSettings: async () => false,
    getUpdateState: async () => ({ currentVersion: '0.1.0', available: false, checked: false, stage: DesktopUpdateStage.Idle }),
    checkUpdate: async () => ({ currentVersion: '0.1.0', available: false, checked: false, stage: DesktopUpdateStage.Idle }),
    downloadUpdate: async () => ({ currentVersion: '0.1.0', available: false, checked: false, stage: DesktopUpdateStage.Idle }),
    installUpdate: async () => undefined,
    getVersionChangelog: async () => null,
    onUpdateStateChanged: () => () => undefined,
    onCommandPaletteRequested: () => () => undefined,
    onQuickPunchRequested: () => () => undefined,
    reportQuickPunchResult: () => undefined,
    onHealthReminderDue: () => () => undefined,
  },
  approve: {
    getChallenge: async () => {
      throw new Error('仅 Electron 桌面端支持全机 SSO 授权弹窗。');
    },
    decide: async () => {
      throw new Error('仅 Electron 桌面端支持全机 SSO 授权弹窗。');
    },
    closeWindow: async () => undefined,
    onChallengeReceived: () => () => undefined,
    promptBiometric: async () => true,
  },
  pet: {
    getState: browserPetState,
    listPacks: async () => [BUILTIN_DEFAULT_PET_PACK],
    importPack: async () => ({ ok: false, message: '请在 Orbit 桌面端管理桌宠包。' }),
    importPackFromPath: async () => ({ ok: false, message: '请在 Orbit 桌面端管理桌宠包。' }),
    removePack: async () => ({ ok: false, message: '请在 Orbit 桌面端管理桌宠包。' }),
    selectPack: browserPetState,
    pushMessage: async () => undefined,
    notifyBubbleIdle: async () => undefined,
    notifyWalletChanged: async () => undefined,
    setIgnoreMouseEvents: async () => undefined,
    saveAnchorX: async () => undefined,
    onCursor: () => () => undefined,
    startDrag: async () => undefined,
    dragMove: async () => undefined,
    endDrag: async () => undefined,
    openInbox: async () => undefined,
    openSettings: async () => undefined,
    openExternalUrl: async () => undefined,
    onStateChanged: () => () => undefined,
    onMessage: () => () => undefined,
    onWalletChanged: () => () => undefined,
    onNavigateMain: () => () => undefined,
  },
  floating: {
    getState: async () => ({
      checkedIn: false,
      elapsedSeconds: 0,
      weekTargetSeconds: 28 * 3600,
      statusLabel: '未打卡',
      expanded: false,
      theme: 'system',
      visual: 'companion',
      ballTheme: 'auto',
      health: {
        dateKey: '',
        waterEnabled: true,
        waterIntervalSec: 45 * 60,
        waterElapsedSec: 0,
        waterDismissed: false,
        waterMl: 0,
        waterGoalMl: 2000,
        waterCupMl: 250,
        lastDrinkText: null,
        sitEnabled: true,
        sitIntervalSec: 60 * 60,
        sitElapsedSec: 0,
        sitDismissed: false,
        standCount: 0,
        lastStandText: null,
        checkoutAlertActive: false,
        checkoutAlertDismissed: false,
      },
    }),
    setExpanded: async () => undefined,
    setIgnoreMouseEvents: async () => undefined,
    startDrag: async () => undefined,
    dragMove: async () => undefined,
    endDrag: async () => undefined,
    moveTo: async () => undefined,
    snapToEdge: async () => undefined,
    submitPunch: async () => ({ ok: false, message: '仅 Electron 桌面端支持浮窗快捷打卡。' }),
    openMain: async () => undefined,
    completeHealthAction: async () => undefined,
    dismissAlert: async () => undefined,
    onStateChanged: () => () => undefined,
    onCursorGaze: () => () => undefined,
  },
  hub: {
    listBuiltins: async () => [],
    listInstalled: async () => [],
    getRuntimeSnapshot: async () => ({ apps: [] }),
    prepare: async (input) => {
      if (!input.remoteBundle) return null;
      throw new Error('工坊容器仅在 Orbit 桌面客户端中运行。');
    },
    cancelLaunch: async () => false,
    launch: async () => {
      throw new Error('工坊容器仅在 Orbit 桌面客户端中运行。');
    },
    launchLocalDir: async () => {
      throw new Error('本地目录调试仅在 Orbit 桌面客户端中可用。');
    },
    launchDevUrl: async () => {
      throw new Error('开发热重载仅在 Orbit 桌面客户端中可用。');
    },
    switchMode: async () => null,
    close: async () => undefined,
    reload: async () => undefined,
    openDevTools: async () => undefined,
    toggleFullscreen: async () => undefined,
    setSidepanelBounds: async () => undefined,
    setWorkspaceBounds: async () => undefined,
    uninstall: async () => undefined,
    clearCache: async () => ({ freedBytes: 0 }),
    pickLocalDir: async () => ({ ok: false, cancelled: true }),
    pickZipFile: async () => ({ ok: false, cancelled: true }),
    readZipFileBase64: async () => {
      throw new Error('仅 Electron 桌面端支持读取本地构建包。');
    },
    getAppPref: async (appId) => ({ appId }),
    setAppPref: async (appId, patch) => ({ appId, ...patch }),
    listAppPrefs: async () => [],
    onRuntimeChanged: () => () => undefined,
    onInstallProgress: () => () => undefined,
    onToastRequested: () => () => undefined,
    dispatchRealtimeEvent: async () => undefined,
  },
  schedule: {
    listSchedules: async () => [],
    getDetail: async () => null,
    createSchedule: async (input) => ({
      id: 'browser-fallback',
      name: input.name,
      termCode: input.termCode ?? '',
      timetableId: DEFAULT_TIMETABLE_ID,
      startDate: input.startDate ?? '2026-08-31',
      weekStartDay: input.weekStartDay ?? 1,
      totalWeeks: input.totalWeeks ?? 20,
      maxSections: input.maxSections ?? 12,
      compactMode: false,
      reminderEnabled: true,
      reminderMinutes: 15,
      holidays: [],
      isActive: true,
      courseCount: 0,
      meetingCount: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
    updateSchedule: async () => null,
    setActiveSchedule: async () => false,
    deleteSchedule: async () => undefined,
    clearCourses: async () => undefined,
    upsertCourse: async () => {
      throw new Error('课程表仅在 Electron 桌面端支持本地持久化。');
    },
    deleteCourses: async () => undefined,
    listTimetables: async () => [
      {
        id: DEFAULT_TIMETABLE_ID,
        name: DEFAULT_TIMETABLE_NAME,
        fixedDurationEnabled: true,
        defaultDurationMinutes: 45,
        slots: SWPU_CHENGDU_DEFAULT_SLOTS,
        updatedAt: 0,
      },
    ],
    saveTimetable: async (input) => ({
      id: input.id ?? DEFAULT_TIMETABLE_ID,
      name: input.name,
      fixedDurationEnabled: input.fixedDurationEnabled ?? true,
      defaultDurationMinutes: input.defaultDurationMinutes ?? 45,
      slots: input.slots,
      updatedAt: Date.now(),
    }),
    getImportState: async () => INITIAL_SWPU_IMPORT_STATE,
    openSwpuImport: async () => ({
      ...INITIAL_SWPU_IMPORT_STATE,
      stage: 'error',
      error: '教务导入仅在 Electron 桌面客户端中可用。',
    }),
    fetchSwpuSchedule: async () => INITIAL_SWPU_IMPORT_STATE,
    closeSwpuImport: async () => INITIAL_SWPU_IMPORT_STATE,
    applySwpuImport: async () => {
      throw new Error('教务导入仅在 Electron 桌面客户端中可用。');
    },
    exportIcs: async () => ({ ok: false, message: '请在桌面客户端中导出日历。' }),
    exportShareJson: async () => ({ ok: false, message: '请在桌面客户端中导出分享。' }),
    importShareJson: async () => ({ ok: false, message: '请在桌面客户端中导入分享。' }),
    onImportStateChanged: () => () => undefined,
  },
  calendar: {
    getSnapshot: async () => ({
      categories: [],
      events: [],
      tasks: [],
      subscriptions: [],
      subscriptionItems: [],
    }),
    saveCategory: async (input) => ({
      id: input.id ?? 'fallback-cal',
      name: input.name,
      color: input.color ?? '#2563EB',
      visible: input.visible ?? true,
      isBuiltin: false,
      sortOrder: 0,
      updatedAt: Date.now(),
    }),
    setCategoryVisible: async () => undefined,
    deleteCategory: async () => undefined,
    upsertEvent: async (input) => ({
      id: input.id ?? 'fallback-evt',
      calendarId: input.calendarId ?? 'cal_personal',
      title: input.title,
      description: input.description ?? '',
      location: input.location ?? '',
      allDay: input.allDay ?? false,
      startDate: input.startDate,
      endDate: input.endDate ?? input.startDate,
      startTime: input.startTime ?? '09:00',
      endTime: input.endTime ?? '10:00',
      reminderMinutes: input.reminderMinutes ?? 15,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
    deleteEvent: async () => undefined,
    upsertTask: async (input) => ({
      id: input.id ?? 'fallback-tsk',
      title: input.title,
      description: input.description ?? '',
      dueDate: input.dueDate ?? null,
      dueTime: input.dueTime ?? null,
      priority: input.priority ?? 'medium',
      completed: input.completed ?? false,
      completedAt: null,
      reminderMinutes: input.reminderMinutes ?? 15,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
    toggleTask: async () => null,
    deleteTask: async () => undefined,
    saveSubscription: async () => {
      throw new Error('订阅日历仅在 Electron 桌面客户端中可用。');
    },
    refreshSubscription: async () => {
      throw new Error('订阅日历仅在 Electron 桌面客户端中可用。');
    },
    setSubscriptionVisible: async () => undefined,
    deleteSubscription: async () => undefined,
    importIcsFile: async () => ({ canceled: true }),
  },
};

export function getOrbitClient(): OrbitBridge {
  return window.orbit ?? browserFallback;
}

export function isDesktopRuntime(): boolean {
  return Boolean(window.orbit);
}
