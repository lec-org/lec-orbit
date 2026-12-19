/** Preload 安全隔离层：仅通过 contextBridge 暴露严格白名单的 window.orbit 能力。 */
import { contextBridge, ipcRenderer } from 'electron';
import type { GlobalShortcutAction } from '../src/shared/shortcuts';
import type {
  MiniAppBounds,
  MiniAppDisplayMode,
  MiniAppInstallProgress,
  MiniAppLaunchDevUrlInput,
  MiniAppLaunchInput,
  MiniAppLaunchLocalDirInput,
  MiniAppRuntimeSnapshot,
  MiniAppUserPref,
} from '../src/shared/miniapp';
import type {
  ApproveChallengeEvent,
  AuthState,
  BlogViewState,
  ChangePasswordInput,
  DocBounds,
  DocEditRequestEvent,
  DocViewState,
  FloatingAlertKind,
  FloatingBallState,
  FloatingCursorGaze,
  FloatingHealthKind,
  HealthReminderDueEvent,
  MfaVerifyInput,
  OrbitBridge,
  OrbitConfigPatch,
  PasswordSignInInput,
  FloatingPunchAction,
  QuickPunchRequest,
  QuickPunchResultPayload,
  TrayPunchSummary,
  UpdateAvatarUrlInput,
  UpdateCheckResult,
  WifiScanOptions,
} from '../src/shared/ipc';
import type {
  ImportIcsFileInput,
  SaveCalendarCategoryInput,
  SaveCalendarSubscriptionInput,
  UpsertCalendarEventInput,
  UpsertCalendarTaskInput,
} from '../src/shared/calendar';
import type {
  ApplySwpuImportInput,
  CreateScheduleInput,
  SaveTimetableInput,
  SwpuImportWindowState,
  SwpuNetworkMode,
  UpdateScheduleInput,
  UpsertCourseInput,
} from '../src/shared/schedule';

let externalSignInRequestId = 0;

const bridge: OrbitBridge = {
  platform: process.platform,
  isPackaged: process.env.NODE_ENV === 'production',
  auth: {
    getState: () => ipcRenderer.invoke('orbit:auth:getState'),
    retryRestore: () => ipcRenderer.invoke('orbit:auth:retryRestore'),
    openDeviceSessions: () => ipcRenderer.invoke('orbit:auth:openDeviceSessions'),
    signInWithPassword: (input: PasswordSignInInput) =>
      ipcRenderer.invoke('orbit:auth:signInWithPassword', input),
    verifyMfa: (input: MfaVerifyInput) => ipcRenderer.invoke('orbit:auth:verifyMfa', input),
    signInWithEmbeddedWindow: async (options, onAuthorizationUrl) => {
      const requestId = ++externalSignInRequestId;
      const wrapped = (_event: Electron.IpcRendererEvent, id: number, url: string) => {
        if (id === requestId) onAuthorizationUrl(url);
      };
      ipcRenderer.on('orbit:auth:authorizationUrl', wrapped);
      try {
        return await ipcRenderer.invoke('orbit:auth:signInWithEmbeddedWindow', { options, requestId });
      } finally {
        ipcRenderer.removeListener('orbit:auth:authorizationUrl', wrapped);
      }
    },
    cancelExternalSignIn: () => ipcRenderer.invoke('orbit:auth:cancelExternalSignIn'),
    getApiToken: (target: 'orbit' | 'sso' | 'punch') =>
      ipcRenderer.invoke('orbit:auth:getApiToken', target),
    pickAndUploadAvatar: () => ipcRenderer.invoke('orbit:auth:pickAndUploadAvatar'),
    updateAvatarUrl: (input: UpdateAvatarUrlInput) =>
      ipcRenderer.invoke('orbit:auth:updateAvatarUrl', input),
    changePassword: (input: ChangePasswordInput) =>
      ipcRenderer.invoke('orbit:auth:changePassword', input),
    getSocialConnections: () => ipcRenderer.invoke('orbit:auth:getSocialConnections'),
    listStudioInvites: () => ipcRenderer.invoke('orbit:auth:listStudioInvites'),
    createStudioInvite: input => ipcRenderer.invoke('orbit:auth:createStudioInvite', input),
    revokeStudioInvite: id => ipcRenderer.invoke('orbit:auth:revokeStudioInvite', id),
    listStudioMembers: () => ipcRenderer.invoke('orbit:auth:listStudioMembers'),
    signOut: () => ipcRenderer.invoke('orbit:auth:signOut'),
    onStateChanged: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, state: AuthState) => listener(state);
      ipcRenderer.on('orbit:auth:stateChanged', wrapped);
      return () => ipcRenderer.removeListener('orbit:auth:stateChanged', wrapped);
    },
  },
  capsule: {
    notifyUpdated: (channel, policySeq) => ipcRenderer.send('orbit:capsule:updated', { channel, policySeq }),
  },
  doc: {
    activate: (bounds: DocBounds, url?: string) =>
      ipcRenderer.invoke('orbit:doc:activate', { bounds, url }),
    deactivate: () => ipcRenderer.invoke('orbit:doc:deactivate'),
    setBounds: (bounds: DocBounds) => ipcRenderer.invoke('orbit:doc:setBounds', bounds),
    setOverlayVisible: (visible: boolean) =>
      ipcRenderer.invoke('orbit:doc:setOverlayVisible', visible),
    navigate: (url: string) => ipcRenderer.invoke('orbit:doc:navigate', url),
    goBack: () => ipcRenderer.invoke('orbit:doc:goBack'),
    goForward: () => ipcRenderer.invoke('orbit:doc:goForward'),
    checkCapsuleUpdate: () => ipcRenderer.invoke('orbit:doc:checkCapsuleUpdate'),
    reload: () => ipcRenderer.invoke('orbit:doc:reload'),
    openExternal: () => ipcRenderer.invoke('orbit:doc:openExternal'),
    getState: () => ipcRenderer.invoke('orbit:doc:getState'),
    listRecents: (query?: string) => ipcRenderer.invoke('orbit:doc:listRecents', query),
    onStateChanged: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, state: DocViewState) => listener(state);
      ipcRenderer.on('orbit:doc:stateChanged', wrapped);
      return () => ipcRenderer.removeListener('orbit:doc:stateChanged', wrapped);
    },
    onEditRequestTriggered: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: DocEditRequestEvent) =>
        listener(payload);
      ipcRenderer.on('orbit:doc:editRequestTriggered', wrapped);
      return () => ipcRenderer.removeListener('orbit:doc:editRequestTriggered', wrapped);
    },
  },
  blog: {
    activate: (bounds: DocBounds, url?: string) =>
      ipcRenderer.invoke('orbit:blog:activate', { bounds, url }),
    deactivate: () => ipcRenderer.invoke('orbit:blog:deactivate'),
    setBounds: (bounds) => ipcRenderer.invoke('orbit:blog:setBounds', bounds),
    navigate: (url) => ipcRenderer.invoke('orbit:blog:navigate', url),
    goBack: () => ipcRenderer.invoke('orbit:blog:goBack'),
    goForward: () => ipcRenderer.invoke('orbit:blog:goForward'),
    reload: () => ipcRenderer.invoke('orbit:blog:reload'),
    openExternal: () => ipcRenderer.invoke('orbit:blog:openExternal'),
    getState: () => ipcRenderer.invoke('orbit:blog:getState'),
    onStateChanged: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, state: BlogViewState) => listener(state);
      ipcRenderer.on('orbit:blog:stateChanged', wrapped);
      return () => ipcRenderer.removeListener('orbit:blog:stateChanged', wrapped);
    },
  },
  storage: {
    getCache: (key: string) => ipcRenderer.invoke('orbit:storage:getCache', key),
    setCache: (key: string, value: unknown) =>
      ipcRenderer.invoke('orbit:storage:setCache', { key, value }),
    getWeeklyDraft: (week: string) => ipcRenderer.invoke('orbit:storage:getWeeklyDraft', week),
    saveWeeklyDraft: (week: string, content: string) =>
      ipcRenderer.invoke('orbit:storage:saveWeeklyDraft', { week, content }),
    clearUserCache: () => ipcRenderer.invoke('orbit:storage:clearUserCache'),
  },
  system: {
    getConfig: () => ipcRenderer.invoke('orbit:system:getConfig'),
    updateConfig: (patch: OrbitConfigPatch) => ipcRenderer.invoke('orbit:system:updateConfig', patch),
    isGlobalShortcutActive: (action, slot) => ipcRenderer.invoke('orbit:system:isGlobalShortcutActive', action, slot),
    setShortcutRecording: (recording) => ipcRenderer.send('orbit:system:setShortcutRecording', recording),
    setGlobalShortcut: async (action, accelerator, slot) => {
      const message = await ipcRenderer.invoke('orbit:system:setGlobalShortcut', action, accelerator, slot)
        .catch(() => '保存快捷键失败，请重试');
      if (message) throw new Error(message);
    },
    openExternal: (url: string) => ipcRenderer.invoke('orbit:system:openExternal', url),
    copyText: (text: string) => ipcRenderer.invoke('orbit:system:copyText', text),
    notify: (title, body, bot) =>
      ipcRenderer.invoke('orbit:system:notify', { title, body, bot }),
    updateTrayPunch: (summary: TrayPunchSummary, subject: string | null) =>
      ipcRenderer.invoke('orbit:system:updateTrayPunch', summary, subject),
    scanWifi: (options?: WifiScanOptions) =>
      ipcRenderer.invoke('orbit:system:scanWifi', options ?? {}),
    openLocationSettings: () => ipcRenderer.invoke('orbit:system:openLocationSettings'),
    getUpdateState: () => ipcRenderer.invoke('orbit:system:getUpdateState'),
    checkUpdate: () => ipcRenderer.invoke('orbit:system:checkUpdate'),
    downloadUpdate: () => ipcRenderer.invoke('orbit:system:downloadUpdate'),
    installUpdate: () => ipcRenderer.invoke('orbit:system:installUpdate'),
    getVersionChangelog: (version?: string) =>
      ipcRenderer.invoke('orbit:system:getVersionChangelog', version),
    onUpdateStateChanged: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, state: UpdateCheckResult) =>
        listener(state);
      ipcRenderer.on('orbit:system:updateState', wrapped);
      return () => ipcRenderer.removeListener('orbit:system:updateState', wrapped);
    },
    onCommandPaletteRequested: (listener) => {
      const wrapped = () => listener();
      ipcRenderer.on('orbit:system:commandPalette', wrapped);
      return () => ipcRenderer.removeListener('orbit:system:commandPalette', wrapped);
    },
    onGlobalShortcut: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, action: GlobalShortcutAction) => listener(action);
      ipcRenderer.on('orbit:system:globalShortcut', wrapped);
      ipcRenderer.send('orbit:system:globalShortcutReady', true);
      return () => {
        ipcRenderer.send('orbit:system:globalShortcutReady', false);
        ipcRenderer.removeListener('orbit:system:globalShortcut', wrapped);
      };
    },
    onQuickPunchRequested: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, request?: QuickPunchRequest) =>
        listener(request);
      ipcRenderer.on('orbit:system:quickPunch', wrapped);
      return () => ipcRenderer.removeListener('orbit:system:quickPunch', wrapped);
    },
    reportQuickPunchResult: (payload: QuickPunchResultPayload) => {
      ipcRenderer.send('orbit:system:quickPunchResult', payload);
    },
    onHealthReminderDue: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: HealthReminderDueEvent) =>
        listener(payload);
      ipcRenderer.on('orbit:system:healthReminderDue', wrapped);
      return () => ipcRenderer.removeListener('orbit:system:healthReminderDue', wrapped);
    },
  },
  approve: {
    getChallenge: (challengeId: string) =>
      ipcRenderer.invoke('orbit:approve:getChallenge', challengeId),
    decide: (challengeId: string, action: 'approve' | 'deny') =>
      ipcRenderer.invoke('orbit:approve:decide', { challengeId, action }),
    closeWindow: () => ipcRenderer.invoke('orbit:approve:closeWindow'),
    onChallengeReceived: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: ApproveChallengeEvent) =>
        listener(payload);
      ipcRenderer.on('orbit:approve:challenge', wrapped);
      return () => ipcRenderer.removeListener('orbit:approve:challenge', wrapped);
    },
    promptBiometric: (reason: string) => ipcRenderer.invoke('orbit:approve:promptBiometric', reason),
  },
  pet: {
    getState: () => ipcRenderer.invoke('orbit:pet:getState'),
    listPacks: () => ipcRenderer.invoke('orbit:pet:listPacks'),
    importPack: () => ipcRenderer.invoke('orbit:pet:importPack'),
    removePack: (packId) => ipcRenderer.invoke('orbit:pet:removePack', packId),
    selectPack: (packId) => ipcRenderer.invoke('orbit:pet:selectPack', packId),
    pushMessage: (message) => ipcRenderer.invoke('orbit:pet:pushMessage', message),
    notifyBubbleIdle: () => ipcRenderer.invoke('orbit:pet:notifyBubbleIdle'),
    notifyWalletChanged: () => ipcRenderer.invoke('orbit:pet:notifyWalletChanged'),
    setIgnoreMouseEvents: (ignore) => ipcRenderer.invoke('orbit:pet:setIgnoreMouseEvents', ignore),
    saveAnchorX: anchorX => ipcRenderer.invoke('orbit:pet:saveAnchorX', anchorX),
    onCursor: listener => {
      const wrapped = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value);
      ipcRenderer.on('orbit:pet:cursor', wrapped);
      return () => ipcRenderer.removeListener('orbit:pet:cursor', wrapped);
    },
    startDrag: (cursor) => ipcRenderer.invoke('orbit:pet:startDrag', cursor),
    dragMove: (cursor) => ipcRenderer.invoke('orbit:pet:dragMove', cursor),
    endDrag: () => ipcRenderer.invoke('orbit:pet:endDrag'),
    openInbox: () => ipcRenderer.invoke('orbit:pet:openInbox'),
    openSettings: () => ipcRenderer.invoke('orbit:pet:openSettings'),
    openExternalUrl: (url) => ipcRenderer.invoke('orbit:pet:openExternalUrl', url),
    onStateChanged: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value);
      ipcRenderer.on('orbit:pet:stateChanged', wrapped);
      return () => ipcRenderer.removeListener('orbit:pet:stateChanged', wrapped);
    },
    onMessage: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value);
      ipcRenderer.on('orbit:pet:message', wrapped);
      return () => ipcRenderer.removeListener('orbit:pet:message', wrapped);
    },
    onWalletChanged: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent) => listener();
      ipcRenderer.on('orbit:pet:walletChanged', wrapped);
      return () => ipcRenderer.removeListener('orbit:pet:walletChanged', wrapped);
    },
    onNavigateMain: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value);
      ipcRenderer.on('orbit:pet:navigateMain', wrapped);
      return () => ipcRenderer.removeListener('orbit:pet:navigateMain', wrapped);
    },
  },
  floating: {
    getState: () => ipcRenderer.invoke('orbit:floating:getState'),
    setExpanded: (expanded: boolean) => ipcRenderer.invoke('orbit:floating:setExpanded', expanded),
    setIgnoreMouseEvents: (ignore: boolean) =>
      ipcRenderer.invoke('orbit:floating:setIgnoreMouseEvents', ignore),
    startDrag: (point) => ipcRenderer.invoke('orbit:floating:startDrag', point),
    dragMove: (point) => ipcRenderer.invoke('orbit:floating:dragMove', point),
    endDrag: (commit = true, point, visualOffset) =>
      ipcRenderer.invoke('orbit:floating:endDrag', { commit, point, visualOffset }),
    setTucked: (tucked: boolean) => ipcRenderer.invoke('orbit:floating:setTucked', tucked),
    moveTo: (x: number, y: number) => ipcRenderer.invoke('orbit:floating:moveTo', { x, y }),
    snapToEdge: (visualOffset) => ipcRenderer.invoke('orbit:floating:snapToEdge', visualOffset),
    submitPunch: (action: FloatingPunchAction) => ipcRenderer.invoke('orbit:floating:submitPunch', action),
    openMain: () => ipcRenderer.invoke('orbit:floating:openMain'),
    completeHealthAction: (kind: FloatingHealthKind) =>
      ipcRenderer.invoke('orbit:floating:completeHealthAction', kind),
    dismissAlert: (kind: FloatingAlertKind) =>
      ipcRenderer.invoke('orbit:floating:dismissAlert', kind),
    onStateChanged: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, state: FloatingBallState) =>
        listener(state);
      ipcRenderer.on('orbit:floating:stateChanged', wrapped);
      return () => ipcRenderer.removeListener('orbit:floating:stateChanged', wrapped);
    },
    onCursorGaze: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, delta: FloatingCursorGaze) =>
        listener(delta);
      ipcRenderer.on('orbit:floating:cursorGaze', wrapped);
      return () => ipcRenderer.removeListener('orbit:floating:cursorGaze', wrapped);
    },
  },
  hub: {
    listBuiltins: () => ipcRenderer.invoke('orbit:hub:listBuiltins'),
    listInstalled: () => ipcRenderer.invoke('orbit:hub:listInstalled'),
    getRuntimeSnapshot: () => ipcRenderer.invoke('orbit:hub:getRuntimeSnapshot'),
    prepare: (input: MiniAppLaunchInput) => ipcRenderer.invoke('orbit:hub:prepare', input),
    cancelLaunch: (appId: string) => ipcRenderer.invoke('orbit:hub:cancelLaunch', appId),
    launch: (input: MiniAppLaunchInput) => ipcRenderer.invoke('orbit:hub:launch', input),
    launchLocalDir: (input: MiniAppLaunchLocalDirInput) =>
      ipcRenderer.invoke('orbit:hub:launchLocalDir', input),
    launchDevUrl: (input: MiniAppLaunchDevUrlInput) =>
      ipcRenderer.invoke('orbit:hub:launchDevUrl', input),
    switchMode: (appId: string, mode: MiniAppDisplayMode) =>
      ipcRenderer.invoke('orbit:hub:switchMode', { appId, mode }),
    close: (appId: string) => ipcRenderer.invoke('orbit:hub:close', appId),
    reload: (appId: string) => ipcRenderer.invoke('orbit:hub:reload', appId),
    openDevTools: (appId: string) => ipcRenderer.invoke('orbit:hub:openDevTools', appId),
    toggleFullscreen: (appId: string) => ipcRenderer.invoke('orbit:hub:toggleFullscreen', appId),
    setSidepanelBounds: (bounds: MiniAppBounds, width?: number) =>
      ipcRenderer.invoke('orbit:hub:setSidepanelBounds', { bounds, width }),
    setWorkspaceBounds: (bounds: MiniAppBounds) =>
      ipcRenderer.invoke('orbit:hub:setWorkspaceBounds', bounds),
    uninstall: (appId: string) => ipcRenderer.invoke('orbit:hub:uninstall', appId),
    clearCache: () => ipcRenderer.invoke('orbit:hub:clearCache'),
    pickLocalDir: () => ipcRenderer.invoke('orbit:hub:pickLocalDir'),
    pickZipFile: () => ipcRenderer.invoke('orbit:hub:pickZipFile'),
    readZipFileBase64: (filePath: string) =>
      ipcRenderer.invoke('orbit:hub:readZipFileBase64', filePath),
    getAppPref: (appId: string) => ipcRenderer.invoke('orbit:hub:getAppPref', appId),
    setAppPref: (appId: string, patch: Partial<Omit<MiniAppUserPref, 'appId'>>) =>
      ipcRenderer.invoke('orbit:hub:setAppPref', { appId, patch }),
    listAppPrefs: () => ipcRenderer.invoke('orbit:hub:listAppPrefs'),
    onRuntimeChanged: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, snapshot: MiniAppRuntimeSnapshot) =>
        listener(snapshot);
      ipcRenderer.on('orbit:hub:runtimeChanged', wrapped);
      return () => ipcRenderer.removeListener('orbit:hub:runtimeChanged', wrapped);
    },
    onInstallProgress: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, progress: MiniAppInstallProgress) =>
        listener(progress);
      ipcRenderer.on('orbit:hub:installProgress', wrapped);
      return () => ipcRenderer.removeListener('orbit:hub:installProgress', wrapped);
    },
    onToastRequested: (listener) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        payload: {
          appId: string;
          appName: string;
          message: string;
          tone?: 'info' | 'success' | 'warning' | 'error';
        },
      ) => listener(payload);
      ipcRenderer.on('orbit:hub:toastRequested', wrapped);
      return () => ipcRenderer.removeListener('orbit:hub:toastRequested', wrapped);
    },
    dispatchRealtimeEvent: (payload) => ipcRenderer.invoke('orbit:hub:dispatchRealtime', payload),
  },
  schedule: {
    listSchedules: () => ipcRenderer.invoke('orbit:schedule:listSchedules'),
    getDetail: (scheduleId?: string) => ipcRenderer.invoke('orbit:schedule:getDetail', scheduleId),
    createSchedule: (input: CreateScheduleInput) =>
      ipcRenderer.invoke('orbit:schedule:createSchedule', input),
    updateSchedule: (input: UpdateScheduleInput) =>
      ipcRenderer.invoke('orbit:schedule:updateSchedule', input),
    setActiveSchedule: (scheduleId: string) =>
      ipcRenderer.invoke('orbit:schedule:setActiveSchedule', scheduleId),
    deleteSchedule: (scheduleId: string) =>
      ipcRenderer.invoke('orbit:schedule:deleteSchedule', scheduleId),
    clearCourses: (scheduleId: string) =>
      ipcRenderer.invoke('orbit:schedule:clearCourses', scheduleId),
    upsertCourse: (input: UpsertCourseInput) =>
      ipcRenderer.invoke('orbit:schedule:upsertCourse', input),
    deleteCourses: (scheduleId: string, courseIds: string[]) =>
      ipcRenderer.invoke('orbit:schedule:deleteCourses', { scheduleId, courseIds }),
    listTimetables: () => ipcRenderer.invoke('orbit:schedule:listTimetables'),
    saveTimetable: (input: SaveTimetableInput) =>
      ipcRenderer.invoke('orbit:schedule:saveTimetable', input),
    getImportState: () => ipcRenderer.invoke('orbit:schedule:getImportState'),
    openSwpuImport: (options?: { networkMode?: SwpuNetworkMode; clearSession?: boolean }) =>
      ipcRenderer.invoke('orbit:schedule:openSwpuImport', options ?? {}),
    fetchSwpuSchedule: (termCode?: string) =>
      ipcRenderer.invoke('orbit:schedule:fetchSwpuSchedule', termCode),
    closeSwpuImport: () => ipcRenderer.invoke('orbit:schedule:closeSwpuImport'),
    applySwpuImport: (input: ApplySwpuImportInput) =>
      ipcRenderer.invoke('orbit:schedule:applySwpuImport', input),
    exportIcs: (scheduleId: string) => ipcRenderer.invoke('orbit:schedule:exportIcs', scheduleId),
    exportShareJson: (scheduleId: string) =>
      ipcRenderer.invoke('orbit:schedule:exportShareJson', scheduleId),
    importShareJson: (rawJson: string) =>
      ipcRenderer.invoke('orbit:schedule:importShareJson', rawJson),
    onImportStateChanged: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, state: SwpuImportWindowState) =>
        listener(state);
      ipcRenderer.on('orbit:schedule:importStateChanged', wrapped);
      return () => ipcRenderer.removeListener('orbit:schedule:importStateChanged', wrapped);
    },
  },
  calendar: {
    getSnapshot: () => ipcRenderer.invoke('orbit:calendar:getSnapshot'),
    saveCategory: (input: SaveCalendarCategoryInput) =>
      ipcRenderer.invoke('orbit:calendar:saveCategory', input),
    setCategoryVisible: (categoryId: string, visible: boolean) =>
      ipcRenderer.invoke('orbit:calendar:setCategoryVisible', { categoryId, visible }),
    deleteCategory: (categoryId: string) =>
      ipcRenderer.invoke('orbit:calendar:deleteCategory', categoryId),
    upsertEvent: (input: UpsertCalendarEventInput) =>
      ipcRenderer.invoke('orbit:calendar:upsertEvent', input),
    deleteEvent: (eventId: string) => ipcRenderer.invoke('orbit:calendar:deleteEvent', eventId),
    upsertTask: (input: UpsertCalendarTaskInput) =>
      ipcRenderer.invoke('orbit:calendar:upsertTask', input),
    toggleTask: (taskId: string, completed: boolean) =>
      ipcRenderer.invoke('orbit:calendar:toggleTask', { taskId, completed }),
    deleteTask: (taskId: string) => ipcRenderer.invoke('orbit:calendar:deleteTask', taskId),
    saveSubscription: (input: SaveCalendarSubscriptionInput) =>
      ipcRenderer.invoke('orbit:calendar:saveSubscription', input),
    refreshSubscription: (subscriptionId: string) =>
      ipcRenderer.invoke('orbit:calendar:refreshSubscription', subscriptionId),
    setSubscriptionVisible: (subscriptionId: string, visible: boolean) =>
      ipcRenderer.invoke('orbit:calendar:setSubscriptionVisible', { subscriptionId, visible }),
    deleteSubscription: (subscriptionId: string) =>
      ipcRenderer.invoke('orbit:calendar:deleteSubscription', subscriptionId),
    importIcsFile: (input?: ImportIcsFileInput) =>
      ipcRenderer.invoke('orbit:calendar:importIcsFile', input ?? {}),
  },
};

contextBridge.exposeInMainWorld('orbit', bridge);

// 仅主窗口的网络恢复通知由主进程接收，页面无需新增可调用的桥接能力。
window.addEventListener('online', () => ipcRenderer.send('orbit:capsule:networkRestored'));
