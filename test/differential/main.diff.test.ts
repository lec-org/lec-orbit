import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { describe, it, mock } from 'bun:test';
import {
  assertSameValue,
  captureStep,
  normalizeValue,
  type StepOutcome,
} from '../../server/specs/differential/harness';

/**
 * 差分测试（Differential Testing）：Electron main.ts 旧实现 vs 当前实现。
 *
 * 通过 mock Electron 与本地依赖模块，观察两种实现的：
 * - 启动时注册的 IPC handler / listener 通道集合
 * - 关键 IPC handler 调用结果与抛错
 * - 启动、事件订阅、清理过程的依赖调用轨迹
 */
type World = {
  trace: unknown[];
  handlers: Map<string, (event: any, ...args: any[]) => unknown>;
  appListeners: Map<string, Set<(...args: any[]) => void>>;
  authListeners: Array<(state: unknown) => void>;
  mainWin: any;
  petWin: any;
  config: Record<string, any>;
  authState: Record<string, any>;
  startupPromise: Promise<unknown> | null;
  userDataDir: string;
  clipboardText: string[];
};

let world: World;

function serialize(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[depth]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'function') return '[fn]';
  if (typeof value !== 'object') return value;
  if (value === world?.mainWin) return '[mainWin]';
  if (value === world?.petWin) return '[petWin]';
  if (Array.isArray(value)) return value.map((item) => serialize(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    out[key] = serialize((value as Record<string, unknown>)[key], depth + 1);
  }
  return out;
}

function makeWebContents(id: number) {
  const frame = { url: 'http://localhost/' };
  return {
    id,
    mainFrame: frame,
    isDestroyed: () => false,
    send: (...args: unknown[]) => {
      world.trace.push(['webContents.send', id, serialize(args)]);
    },
  };
}

function makeWindow(id: number, name: string) {
  const wc = makeWebContents(id);
  return {
    id,
    name,
    webContents: wc,
    contentView: { children: [] as unknown[] },
    isDestroyed: () => false,
    isMinimized: () => false,
    isVisible: () => true,
    getBounds: () => ({ x: 0, y: 0, width: 1000, height: 700 }),
    contentBounds: { x: 0, y: 0, width: 1000, height: 700 },
  };
}

function proxyMethod(name: string, overrides: Record<string, any> = {}, target: Record<string, any> = {}) {
  const base: Record<string, any> = { ...overrides };
  return new Proxy(base, {
    get(t, prop) {
      if (prop in t) return t[prop];
      if (prop === 'then') return undefined;
      return (...args: unknown[]) => {
        world.trace.push([`${name}.${String(prop)}`, serialize(args)]);
        if (String(prop).startsWith('is') || String(prop).startsWith('can')) return false;
        return undefined;
      };
    },
    set(t, prop, value) {
      world.trace.push([`${name}.set.${String(prop)}`, serialize(value)]);
      t[prop] = value;
      return true;
    },
  });
}

function createAuthState(authenticated = true, subject = 'A') {
  return {
    authenticated,
    profile: authenticated ? {
      issuer: 'https://sso.lecspace.top',
      subject,
      username: 'alice',
      name: 'Alice',
      organizations: ['lec-studio'],
      organizationRoles: ['lec-studio:admin'],
    } : null,
    isStudioMember: authenticated,
    isAdmin: authenticated,
    permissions: ['punch:member:manage'],
    canRememberDevice: false,
  };
}

function makeConfigStore() {
  return {
    get: () => {
      world.trace.push(['configStore.get']);
      return { ...world.config };
    },
    update: (patch: Record<string, unknown>) => {
      world.trace.push(['configStore.update', serialize(patch)]);
      Object.assign(world.config, patch);
      return { ...world.config };
    },
  };
}

function makeWindowManager() {
  const blog = proxyMethod('windowManager.blog', {
    getState: () => {
      world.trace.push(['windowManager.blog.getState']);
      return { active: false, url: '', title: '', loading: false };
    },
  });
  const wm = proxyMethod('windowManager', {
    getMainWindow: () => {
      world.trace.push(['windowManager.getMainWindow']);
      return world.mainWin;
    },
    getPetWindow: () => {
      world.trace.push(['windowManager.getPetWindow']);
      return world.petWin;
    },
    acceptsMainFrame: (event: any) => {
      world.trace.push(['windowManager.acceptsMainFrame']);
      return event?.sender === world.mainWin.webContents && event?.senderFrame === world.mainWin.webContents.mainFrame;
    },
    acceptsDocBridge: (event: any, _boot: unknown, _payload: unknown) => {
      world.trace.push(['windowManager.acceptsDocBridge']);
      return event?.sender === world.mainWin.webContents;
    },
    getDocState: () => {
      world.trace.push(['windowManager.getDocState']);
      return { active: false, url: 'https://doc.lecspace.top', title: 'LecDoc', loading: false };
    },
    getFloatingState: () => {
      world.trace.push(['windowManager.getFloatingState']);
      return { checkedIn: false, elapsedSeconds: 0, expanded: false, statusLabel: '未打卡' };
    },
    getDesktopPetState: () => {
      world.trace.push(['windowManager.getDesktopPetState']);
      return { enabled: true, visible: false, scale: 1, anchorX: 0.5 };
    },
    listPetPacks: () => {
      world.trace.push(['windowManager.listPetPacks']);
      return [];
    },
    importPetPackFromPath: () => {
      world.trace.push(['windowManager.importPetPackFromPath']);
      return { ok: true, pack: { id: 'orbit-default' } };
    },
    removePetPack: () => {
      world.trace.push(['windowManager.removePetPack']);
      return { ok: true };
    },
    selectPetPack: () => {
      world.trace.push(['windowManager.selectPetPack']);
      return { enabled: true, visible: false, scale: 1, anchorX: 0.5 };
    },
    isDesktopPetRenderer: () => false,
    onDocStateChanged: (listener: unknown) => {
      world.trace.push(['windowManager.onDocStateChanged', typeof listener]);
    },
    onAuthSessionUpdated: (authenticated: boolean) => {
      world.trace.push(['windowManager.onAuthSessionUpdated', authenticated]);
    },
    resetDocSession: async () => {
      world.trace.push(['windowManager.resetDocSession']);
    },
    resetFloatingPunchSummary: () => {
      world.trace.push(['windowManager.resetFloatingPunchSummary']);
      return { checkedIn: false, elapsedSeconds: 0, todaySeconds: 0, weekTargetSeconds: 3600, networkAllowed: true, authenticated: false, statusLabel: '未打卡' };
    },
    isRecordingShortcut: false,
    hasDocDialog: false,
    blog,
  });
  return wm;
}

function makeAuthService() {
  return proxyMethod('authService', {
    getState: () => {
      world.trace.push(['authService.getState']);
      return { ...world.authState };
    },
    getSharedSession: () => {
      world.trace.push(['authService.getSharedSession']);
      return { isPersistent: () => true };
    },
    onStateChanged: (listener: (state: unknown) => void) => {
      world.trace.push(['authService.onStateChanged']);
      world.authListeners.push(listener);
    },
    restoreSession: async () => {
      world.trace.push(['authService.restoreSession']);
      return { ...world.authState };
    },
    signOut: async () => {
      world.trace.push(['authService.signOut']);
      world.authState = createAuthState(false);
      return { ...world.authState };
    },
    getApiToken: async (target: string) => {
      world.trace.push(['authService.getApiToken', target]);
      return 'token-' + target;
    },
    canAutoBridgeDocSignIn: () => true,
    updateAvatarUrl: async (url: unknown) => {
      world.trace.push(['authService.updateAvatarUrl', url]);
      return { ok: true, message: 'updated' };
    },
    changePassword: async (input: unknown) => {
      world.trace.push(['authService.changePassword', serialize(input)]);
      return { ok: true, message: 'changed' };
    },
    getSocialConnections: async () => {
      world.trace.push(['authService.getSocialConnections']);
      return { ok: true, items: [] };
    },
    listStudioInvites: async () => {
      world.trace.push(['authService.listStudioInvites']);
      return [];
    },
    listStudioMembers: async () => {
      world.trace.push(['authService.listStudioMembers']);
      return { ok: true, items: [] };
    },
    fetchApproveChallenge: async (id: string) => {
      world.trace.push(['authService.fetchApproveChallenge', id]);
      return { challengeId: id, status: 'pending' };
    },
    submitApproveDecision: async (id: string, action: string) => {
      world.trace.push(['authService.submitApproveDecision', id, action]);
      return { challengeId: id, status: 'approved' };
    },
  });
}

function makeLocalDb() {
  const store = new Map<string, string>();
  return proxyMethod('localDb', {
    getCache: (scope: string, key: string) => {
      world.trace.push(['localDb.getCache', scope, key]);
      return { value: { cached: true }, updatedAt: 1 };
    },
    setCache: (...args: unknown[]) => {
      world.trace.push(['localDb.setCache', serialize(args)]);
    },
    getWeeklyDraft: () => {
      world.trace.push(['localDb.getWeeklyDraft']);
      return { week: '2026-W47', content: 'draft', updatedAt: 1 };
    },
    saveWeeklyDraft: (...args: unknown[]) => {
      world.trace.push(['localDb.saveWeeklyDraft', serialize(args)]);
      return { week: '2026-W47', content: 'draft', updatedAt: 1 };
    },
    clearScope: (scope: string) => {
      world.trace.push(['localDb.clearScope', scope]);
    },
    listDocRecents: () => {
      world.trace.push(['localDb.listDocRecents']);
      return [{ url: 'https://doc.lecspace.top/wiki/x', title: 'x', visitedAt: 1 }];
    },
    listSchedules: () => {
      world.trace.push(['localDb.listSchedules']);
      return [];
    },
    getScheduleDetail: () => {
      world.trace.push(['localDb.getScheduleDetail']);
      return null;
    },
    createSchedule: (...args: unknown[]) => {
      world.trace.push(['localDb.createSchedule', serialize(args)]);
      return { id: 'sched-1', name: '课表', startDate: '2026-03-02' };
    },
    updateSchedule: (...args: unknown[]) => {
      world.trace.push(['localDb.updateSchedule', serialize(args)]);
      return { id: 'sched-1', name: '课表' };
    },
    setActiveSchedule: () => true,
    deleteSchedule: () => undefined,
    clearScheduleCourses: () => undefined,
    upsertCourseWithMeetings: (...args: unknown[]) => {
      world.trace.push(['localDb.upsertCourseWithMeetings', serialize(args)]);
      return { id: 'course-1', meetings: [] };
    },
    deleteCourses: () => undefined,
    listTimetables: () => {
      world.trace.push(['localDb.listTimetables']);
      return [];
    },
    saveTimetable: (...args: unknown[]) => {
      world.trace.push(['localDb.saveTimetable', serialize(args)]);
      return { id: 'tt-1', name: '作息', slots: [] };
    },
    applySwpuImport: (...args: unknown[]) => {
      world.trace.push(['localDb.applySwpuImport', serialize(args)]);
      return { schedule: { id: 'sched-1', name: '课表' }, timetable: { id: 'tt-1' }, courses: [], holidays: [] };
    },
    importSharePackage: (...args: unknown[]) => {
      world.trace.push(['localDb.importSharePackage', serialize(args)]);
      return { schedule: { id: 'sched-1', name: '课表' }, timetable: { id: 'tt-1' }, courses: [], holidays: [] };
    },
    getCalendarSnapshot: () => {
      world.trace.push(['localDb.getCalendarSnapshot']);
      return { categories: [], events: [], tasks: [], subscriptions: [], subscriptionItems: [] };
    },
    saveCalendarCategory: (...args: unknown[]) => {
      world.trace.push(['localDb.saveCalendarCategory', serialize(args)]);
      return { id: 'cal-1', name: '分类', color: '#000', visible: true };
    },
    setCalendarCategoryVisible: () => undefined,
    deleteCalendarCategory: () => undefined,
    upsertCalendarEvent: (...args: unknown[]) => {
      world.trace.push(['localDb.upsertCalendarEvent', serialize(args)]);
      return { id: 'evt-1', title: '事件' };
    },
    deleteCalendarEvent: () => undefined,
    upsertCalendarTask: (...args: unknown[]) => {
      world.trace.push(['localDb.upsertCalendarTask', serialize(args)]);
      return { id: 'tsk-1', title: '任务' };
    },
    toggleCalendarTask: () => ({ id: 'tsk-1', completed: true }),
    deleteCalendarTask: () => undefined,
    listCalendarSubscriptions: () => {
      world.trace.push(['localDb.listCalendarSubscriptions']);
      return [];
    },
    listCalendarSubscriptionItems: () => {
      world.trace.push(['localDb.listCalendarSubscriptionItems']);
      return [];
    },
    saveCalendarSubscription: (...args: unknown[]) => {
      world.trace.push(['localDb.saveCalendarSubscription', serialize(args)]);
      return { id: 'sub-1', name: '订阅' };
    },
    replaceCalendarSubscriptionItems: () => undefined,
    markCalendarSubscriptionError: () => undefined,
    setCalendarSubscriptionVisible: () => undefined,
    deleteCalendarSubscription: () => undefined,
    importEntriesAsCalendarCategory: (...args: unknown[]) => {
      world.trace.push(['localDb.importEntriesAsCalendarCategory', serialize(args)]);
      return { category: { id: 'cal-1', name: '导入' }, importedCount: 0 };
    },
    getAppPref: (scope: string, appId: string) => {
      world.trace.push(['localDb.getAppPref', scope, appId]);
      return { appId };
    },
    setAppPref: (...args: unknown[]) => {
      world.trace.push(['localDb.setAppPref', serialize(args)]);
      return { appId: 'demo-app' };
    },
    listAppPrefs: () => {
      world.trace.push(['localDb.listAppPrefs']);
      return [];
    },
    close: () => {
      world.trace.push(['localDb.close']);
    },
  });
}

function makeContainerManager() {
  const reminders = proxyMethod('miniAppContainerManager.reminders', {
    start: () => {
      world.trace.push(['miniAppContainerManager.reminders.start']);
    },
    stop: () => {
      world.trace.push(['miniAppContainerManager.reminders.stop']);
    },
  });
  return proxyMethod('miniAppContainerManager', {
    reminders,
    getRuntimeSnapshot: () => {
      world.trace.push(['miniAppContainerManager.getRuntimeSnapshot']);
      return { apps: [] };
    },
    onRuntimeChanged: (listener: unknown) => {
      world.trace.push(['miniAppContainerManager.onRuntimeChanged', typeof listener]);
    },
    registerSdkIpcHandlers: () => {
      world.trace.push(['miniAppContainerManager.registerSdkIpcHandlers']);
    },
    launch: async (input: unknown) => {
      world.trace.push(['miniAppContainerManager.launch', serialize(input)]);
      return { appId: 'demo-app', mode: 'sidepanel' };
    },
    launchLocalDir: async (input: unknown) => {
      world.trace.push(['miniAppContainerManager.launchLocalDir', serialize(input)]);
      return { appId: 'local-app', mode: 'workspace' };
    },
    launchDevUrl: async (input: unknown) => {
      world.trace.push(['miniAppContainerManager.launchDevUrl', serialize(input)]);
      return { appId: 'dev-app', mode: 'sidepanel' };
    },
    prepareRemoteBundle: async (input: unknown) => {
      world.trace.push(['miniAppContainerManager.prepareRemoteBundle', serialize(input)]);
      return null;
    },
    switchMode: (appId: string, mode: string) => {
      world.trace.push(['miniAppContainerManager.switchMode', appId, mode]);
      return { appId, mode };
    },
    notifyPetWalletChanged: (...args: unknown[]) => {
      world.trace.push(['miniAppContainerManager.notifyOfficialPetWalletChanged', serialize(args)]);
    },
  });
}

function makePackageManager() {
  return proxyMethod('miniAppPackageManager', {
    listBuiltins: () => {
      world.trace.push(['miniAppPackageManager.listBuiltins']);
      return [];
    },
    listInstalled: () => {
      world.trace.push(['miniAppPackageManager.listInstalled']);
      return [];
    },
    inspectLocalZipFile: async (file: string) => {
      world.trace.push(['miniAppPackageManager.inspectLocalZipFile', file]);
      return { ok: true };
    },
    readLocalDirManifest: () => {
      world.trace.push(['miniAppPackageManager.readLocalDirManifest']);
      return { id: 'local-app', name: 'Local', version: '1.0.0' };
    },
    uninstall: async (id: string, beforeRemoval?: () => void) => {
      world.trace.push(['miniAppPackageManager.uninstall', id]);
      beforeRemoval?.();
    },
    clearAllCache: async () => {
      world.trace.push(['miniAppPackageManager.clearAllCache']);
      return { freedBytes: 1 };
    },
  });
}

function makeUpdater() {
  return proxyMethod('updater', {
    getState: () => {
      world.trace.push(['updater.getState']);
      return { status: 'idle' };
    },
    check: async () => {
      world.trace.push(['updater.check']);
      return { status: 'idle' };
    },
    download: async () => {
      world.trace.push(['updater.download']);
      return { status: 'idle' };
    },
    installAndRestart: async () => {
      world.trace.push(['updater.installAndRestart']);
      return { status: 'idle' };
    },
    getVersionChangelog: async (version: string) => {
      world.trace.push(['updater.getVersionChangelog', version]);
      return { version: version ?? '0.0.0', notes: 'notes' };
    },
    onStateChanged: (listener: unknown) => {
      world.trace.push(['updater.onStateChanged', typeof listener]);
    },
    checkIfStale: async (ms: number) => {
      world.trace.push(['updater.checkIfStale', ms]);
    },
    startAutoCheck: () => {
      world.trace.push(['updater.startAutoCheck']);
    },
    stopAutoCheck: () => {
      world.trace.push(['updater.stopAutoCheck']);
    },
  });
}

function makeTrayManager() {
  return proxyMethod('trayManager', {
    init: (icon: unknown) => {
      world.trace.push(['trayManager.init', icon]);
    },
    setFloatingBallEnabled: (enabled: boolean) => {
      world.trace.push(['trayManager.setFloatingBallEnabled', enabled]);
    },
    updatePunchSummary: (summary: unknown) => {
      world.trace.push(['trayManager.updatePunchSummary', serialize(summary)]);
    },
    dispose: () => {
      world.trace.push(['trayManager.dispose']);
    },
  });
}

function makeSwpuImporter() {
  return proxyMethod('swpuScheduleImporter', {
    getState: () => {
      world.trace.push(['swpuScheduleImporter.getState']);
      return { status: 'idle' };
    },
    openLoginWindow: async (opts: unknown) => {
      world.trace.push(['swpuScheduleImporter.openLoginWindow', serialize(opts)]);
      return { ok: true };
    },
    fetchSchedule: async (term: unknown) => {
      world.trace.push(['swpuScheduleImporter.fetchSchedule', term]);
      return { ok: true };
    },
    close: () => {
      world.trace.push(['swpuScheduleImporter.close']);
    },
    destroy: () => {
      world.trace.push(['swpuScheduleImporter.destroy']);
    },
    resetForSignOut: async () => {
      world.trace.push(['swpuScheduleImporter.resetForSignOut']);
    },
    ownsWebContents: () => true,
  });
}

const appEmitter = new EventEmitter();
const ipcMainEmitter = new EventEmitter();
const powerMonitorEmitter = new EventEmitter();
const nativeThemeEmitter = new EventEmitter();

const appMock = Object.assign(appEmitter, {
  isPackaged: true,
  setName: (name: string) => world.trace.push(['app.setName', name]),
  setPath: (name: string, value: string) => world.trace.push(['app.setPath', name, value]),
  getPath: (name: string) => {
    world.trace.push(['app.getPath', name]);
    return name === 'userData' ? world.userDataDir : '/tmp';
  },
  getAppPath: () => path.resolve(import.meta.dir, '../..'),
  getVersion: () => '0.2.11-test',
  requestSingleInstanceLock: () => {
    world.trace.push(['app.requestSingleInstanceLock']);
    return true;
  },
  quit: () => world.trace.push(['app.quit']),
  focus: (opts: unknown) => world.trace.push(['app.focus', serialize(opts)]),
  setAsDefaultProtocolClient: (...args: unknown[]) => {
    world.trace.push(['app.setAsDefaultProtocolClient', serialize(args)]);
  },
  whenReady: () => ({
    then: (cb: () => unknown) => {
      world.trace.push(['app.whenReady.then']);
      world.startupPromise = Promise.resolve().then(cb);
      return world.startupPromise;
    },
  }),
  dock: undefined,
});

mock.module('electron', () => ({
  app: appMock,
  BrowserWindow: class {
    static fromWebContents = () => world.mainWin;
  },
  clipboard: {
    writeText: (text: string) => {
      world.clipboardText.push(text);
      world.trace.push(['clipboard.writeText', text]);
    },
  },
  dialog: {
    showSaveDialog: async (...args: unknown[]) => {
      world.trace.push(['dialog.showSaveDialog', serialize(args)]);
      return { canceled: true };
    },
    showOpenDialog: async (...args: unknown[]) => {
      world.trace.push(['dialog.showOpenDialog', serialize(args)]);
      return { canceled: true, filePaths: [] };
    },
    showMessageBox: async (...args: unknown[]) => {
      world.trace.push(['dialog.showMessageBox', serialize(args)]);
      return { response: 0 };
    },
  },
  globalShortcut: {
    register: () => {
      world.trace.push(['globalShortcut.register']);
      return true;
    },
    unregister: () => undefined,
    isRegistered: () => true,
  },
  ipcMain: Object.assign(ipcMainEmitter, {
    handle: (channel: string, handler: (event: any, ...args: any[]) => unknown) => {
      world.trace.push(['ipcMain.handle', channel]);
      world.handlers.set(channel, handler);
    },
    off: (channel: string, listener: (...args: any[]) => void) => {
      world.trace.push(['ipcMain.off', channel]);
      EventEmitter.prototype.off.call(ipcMainEmitter, channel, listener);
    },
  }),
  Menu: {
    buildFromTemplate: (template: unknown) => {
      world.trace.push(['Menu.buildFromTemplate', serialize(template)]);
      return {};
    },
    setApplicationMenu: () => world.trace.push(['Menu.setApplicationMenu']),
  },
  nativeImage: {
    createFromPath: () => ({ isEmpty: () => true }),
  },
  nativeTheme: Object.assign(nativeThemeEmitter, {
    shouldUseDarkColors: false,
    themeSource: 'system',
  }),
  net: { isOnline: () => true },
  Notification: class {
    static isSupported() { return true; }
    constructor(options: unknown) { world.trace.push(['Notification.new', serialize(options)]); }
    show() { world.trace.push(['Notification.show']); }
  },
  powerMonitor: Object.assign(powerMonitorEmitter, {
    on: (event: string, listener: (...args: any[]) => void) => {
      world.trace.push(['powerMonitor.on', event]);
      EventEmitter.prototype.on.call(powerMonitorEmitter, event, listener);
    },
    off: (event: string, listener: (...args: any[]) => void) => {
      world.trace.push(['powerMonitor.off', event]);
      EventEmitter.prototype.off.call(powerMonitorEmitter, event, listener);
    },
    removeListener: (event: string, listener: (...args: any[]) => void) => {
      EventEmitter.prototype.removeListener.call(powerMonitorEmitter, event, listener);
    },
  }),
  protocol: {
    registerSchemesAsPrivileged: (schemes: unknown) => {
      world.trace.push(['protocol.registerSchemesAsPrivileged', serialize(schemes)]);
    },
    handle: (scheme: string, handler: unknown) => {
      world.trace.push(['protocol.handle', scheme]);
    },
  },
  session: {
    fromPartition: (partition: string) => {
      world.trace.push(['session.fromPartition', partition]);
      return {
        clearStorageData: async () => {
          world.trace.push(['session.clearStorageData', partition]);
        },
        isPersistent: () => true,
      };
    },
    defaultSession: {
      webRequest: {
        onHeadersReceived: (handler: unknown) => {
          world.trace.push(['session.webRequest.onHeadersReceived']);
        },
      },
    },
  },
  shell: {
    openExternal: async (url: string) => {
      world.trace.push(['shell.openExternal', url]);
    },
  },
  systemPreferences: {
    canPromptTouchID: () => false,
    promptTouchID: async () => undefined,
  },
}));

// ---- local module mocks ----
mock.module('../../electron/pet/petProtocol', () => ({
  petAssetResponse: async (url: string) => {
    world.trace.push(['petAssetResponse', url]);
    return new Response('ok');
  },
}));
mock.module('../../electron/schedule/calendarSync', () => ({
  fetchIcsSubscription: async (url: string) => {
    world.trace.push(['fetchIcsSubscription', url]);
    return { normalizedUrl: url, calendarName: '外部日历', entries: [] };
  },
  pickAndParseLocalIcsFile: async () => {
    world.trace.push(['pickAndParseLocalIcsFile']);
    return { canceled: true };
  },
  syncCnHolidaysData: async () => {
    world.trace.push(['syncCnHolidaysData']);
    return { entries: [] };
  },
}));
mock.module('../../electron/autoLaunch', () => ({
  resolveAutoLaunch: (_app: unknown, _platform: string, current: unknown, requested: unknown) => {
    world.trace.push(['resolveAutoLaunch', serialize([current, requested])]);
    return requested ?? current;
  },
}));
mock.module('../../electron/capsules/capsuleRegistry', () => ({
  CapsuleRegistry: class {
    constructor(opts: unknown) { world.trace.push(['CapsuleRegistry.new', serialize(opts)]); }
    register(channel: unknown) { world.trace.push(['CapsuleRegistry.register', serialize(channel)]); }
    get(channel: string) {
      world.trace.push(['CapsuleRegistry.get', channel]);
      return { manager: proxyMethod('capsuleManager'), health: proxyMethod('capsuleHealth') };
    }
    start() { world.trace.push(['CapsuleRegistry.start']); }
    dispose() { world.trace.push(['CapsuleRegistry.dispose']); }
    onNetworkRestored() { world.trace.push(['CapsuleRegistry.onNetworkRestored']); }
    onSuspend() { world.trace.push(['CapsuleRegistry.onSuspend']); }
    onResume() { world.trace.push(['CapsuleRegistry.onResume']); }
    notifyUpdated(channel: string, seq: number) {
      world.trace.push(['CapsuleRegistry.notifyUpdated', channel, seq]);
    }
  },
}));
mock.module('../../electron/capsules/capsuleSeed', () => ({
  lecDocChannelConfig: { channel: 'lec-doc' },
}));
mock.module('../../electron/doc/localDocHost', () => ({
  LocalDocHost: class {
    async start() { world.trace.push(['LocalDocHost.start']); }
    stop() { world.trace.push(['LocalDocHost.stop']); }
    getLocalOrigin() { return 'http://127.0.0.1:39202'; }
    getMode() { return 'remote'; }
    toCanonicalUrl(url: string) { return url; }
    toLocalUrl(url: string) { return url; }
    invalidateSessionCookies() { return Promise.resolve(); }
    setTheme(theme: string) { world.trace.push(['LocalDocHost.setTheme', theme]); }
  },
}));
mock.module('../../electron/miniapp/containerManager', () => ({
  registerMiniAppProtocolScheme: () => world.trace.push(['registerMiniAppProtocolScheme']),
  MiniAppContainerManager: class {
    constructor(deps: unknown) {
      world.trace.push(['MiniAppContainerManager.new', serialize(deps).constructor?.name ?? '']);
      return makeContainerManager();
    }
  },
}));
mock.module('../../electron/miniapp/packageManager', () => ({
  MiniAppPackageManager: class {
    constructor(...args: unknown[]) {
      world.trace.push(['MiniAppPackageManager.new', serialize(args)]);
      return makePackageManager();
    }
  },
}));
mock.module('../../electron/network/wifiScanner', () => ({
  requestMacLocationPermission: async () => {
    world.trace.push(['requestMacLocationPermission']);
    return true;
  },
  scanNearbyWifi: async () => {
    world.trace.push(['scanNearbyWifi']);
    return [];
  },
}));
mock.module('../../electron/schedule/swpuImporter', () => ({
  SwpuScheduleImporter: class {
    constructor(...args: unknown[]) {
      world.trace.push(['SwpuScheduleImporter.new', serialize(args)]);
      return makeSwpuImporter();
    }
  },
}));
mock.module('../../electron/storage/configStore', () => ({
  ConfigStore: class {
    constructor(...args: unknown[]) {
      world.trace.push(['ConfigStore.new', serialize(args)]);
      return makeConfigStore();
    }
  },
}));
mock.module('../../electron/storage/deviceSessionStore', () => ({
  DeviceSessionStore: class {
    constructor(...args: unknown[]) {
      world.trace.push(['DeviceSessionStore.new', serialize(args)]);
    }
  },
}));
mock.module('../../electron/storage/localDb', () => ({
  LocalDB: class {
    constructor(...args: unknown[]) {
      world.trace.push(['LocalDB.new', serialize(args)]);
      return makeLocalDb();
    }
  },
}));
mock.module('../../electron/storage/secretStore', () => ({
  SecretStore: class {
    constructor(...args: unknown[]) {
      world.trace.push(['SecretStore.new', serialize(args)]);
    }
  },
}));
mock.module('../../electron/tray/trayManager', () => ({
  TrayManager: class {
    constructor(deps: unknown) {
      world.trace.push(['TrayManager.new', serialize(deps)]);
      return makeTrayManager();
    }
  },
}));
mock.module('../../electron/updater/releaseUpdater', () => ({
  OrbitUpdater: class {
    constructor(opts: unknown) {
      world.trace.push(['OrbitUpdater.new', serialize(opts)]);
      return makeUpdater();
    }
  },
}));
mock.module('../../electron/windows/commandPalette', () => ({
  bindNativeCommandPalette: (...args: unknown[]) => {
    return () => {};
  },
}));
mock.module('../../electron/windows/safeSend', () => ({
  safeSendToWindow: (win: unknown, channel: string, ...args: unknown[]) => {
    world.trace.push(['safeSendToWindow', win === world.mainWin ? '[mainWin]' : serialize(win), channel, serialize(args)]);
  },
}));
mock.module('../../electron/globalShortcutBinding', () => ({
  GlobalShortcutBinding: class {
    activeChord: string | undefined;
    active = false;
    constructor(_shortcut: unknown, callback: () => void) {
      void callback;
    }
    replace(chord: string) {
      world.trace.push(['GlobalShortcutBinding.replace', chord]);
      this.activeChord = chord;
    }
    restore(chord: string) {
      world.trace.push(['GlobalShortcutBinding.restore', chord]);
      this.activeChord = chord;
    }
    setRecording(recording: boolean) {
      world.trace.push(['GlobalShortcutBinding.setRecording', recording]);
    }
  },
}));
mock.module('../../electron/auth/authService', () => ({
  ORBIT_SHARED_PARTITION: 'persist:lec-orbit',
  AuthService: class {
    constructor(...args: unknown[]) {
      world.trace.push(['AuthService.new', serialize(args).length]);
      return makeAuthService();
    }
  },
}));
mock.module('../../electron/windows/windowManager', () => ({
  WindowManager: class {
    constructor(...args: unknown[]) {
      world.trace.push(['WindowManager.new', serialize(args).length]);
      return makeWindowManager();
    }
  },
}));

function resetWorld(): World {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-main-diff-'));
  return {
    trace: [],
    handlers: new Map(),
    appListeners: new Map(),
    authListeners: [],
    mainWin: makeWindow(1, 'main'),
    petWin: makeWindow(2, 'pet'),
    config: {
      theme: 'system',
      autoLaunch: false,
      floatingBallEnabled: true,
      floatingBallAutoHide: true,
      floatingBallVisual: 'companion',
      floatingBallTheme: 'auto',
      hydrationReminderEnabled: true,
      hydrationReminderMinutes: 45,
      hydrationDailyGoalMl: 2000,
      hydrationCupMl: 250,
      sedentaryReminderEnabled: true,
      sedentaryReminderMinutes: 60,
      globalShortcuts: {},
      desktopPetEnabled: true,
      closeToTray: false,
      windowBounds: undefined,
    },
    authState: createAuthState(true),
    startupPromise: null,
    userDataDir: dir,
    clipboardText: [],
  };
}

function mainEvent() {
  return { sender: world.mainWin.webContents, senderFrame: world.mainWin.webContents.mainFrame };
}
function petEvent() {
  return { sender: world.petWin.webContents, senderFrame: world.petWin.webContents.mainFrame };
}
function shiftEvent() {
  return { sender: world.petWin.webContents, senderFrame: world.petWin.webContents.mainFrame };
}

function buildSteps(): Array<(ctx: { module: any }) => unknown> {
  return [
    () => [...world.handlers.keys()].filter((key) => !STEP2_HUB_CHANNELS.has(key)).sort(),
    async ({ module }) => {
      const invoke = async (channel: string, event: unknown, ...args: unknown[]) => {
        const handler = world.handlers.get(channel);
        if (!handler) return { missing: true };
        try {
          return { ok: await handler(event, ...args) };
        } catch (error) {
          return { error: (error as Error).message };
        }
      };
      const ev = mainEvent();
      const results: Record<string, unknown> = {};
      // doc
      results.docActivate = await invoke('orbit:doc:activate', ev, { bounds: { x: 0, y: 0, width: 100, height: 100 }, url: 'https://doc.lecspace.top/wiki/AbC123xYz9' });
      results.docSetBounds = await invoke('orbit:doc:setBounds', ev, { x: 1, y: 2, width: 300, height: 200 });
      results.docSetOverlay = await invoke('orbit:doc:setOverlayVisible', ev, true);
      results.docSetOverlayFalse = await invoke('orbit:doc:setOverlayVisible', ev, false);
      results.docDeactivate = await invoke('orbit:doc:deactivate', ev);
      results.docListRecents = await invoke('orbit:doc:listRecents', ev, 'abc');
      results.docGetState = await invoke('orbit:doc:getState', ev);
      results.docNavigate = await invoke('orbit:doc:navigate', ev, 'https://doc.lecspace.top/wiki/D0cPage002');
      results.docGoBack = await invoke('orbit:doc:goBack', ev);
      results.docGoForward = await invoke('orbit:doc:goForward', ev);
      results.docReload = await invoke('orbit:doc:reload', ev);
      results.docUnauthorized = await invoke('orbit:doc:getState', {});
      // blog
      results.blogActivate = await invoke('orbit:blog:activate', ev, { bounds: { x: 0, y: 0, width: 100, height: 100 }, url: 'https://example.test/blog' });
      results.blogDeactivate = await invoke('orbit:blog:deactivate', ev);
      results.blogSetBounds = await invoke('orbit:blog:setBounds', ev, { x: 0, y: 0, width: 50, height: 50 });
      results.blogNavigate = await invoke('orbit:blog:navigate', ev, 'https://example.test/blog/2');
      results.blogGoBack = await invoke('orbit:blog:goBack', ev);
      results.blogGoForward = await invoke('orbit:blog:goForward', ev);
      results.blogReload = await invoke('orbit:blog:reload', ev);
      results.blogOpenExternal = await invoke('orbit:blog:openExternal', ev);
      results.blogGetState = await invoke('orbit:blog:getState', ev);
      results.blogUnauthorized = await invoke('orbit:blog:getState', {});
      // schedule / calendar
      results.scheduleList = await invoke('orbit:schedule:listSchedules', ev);
      results.scheduleGetDetail = await invoke('orbit:schedule:getDetail', ev, 'sched-1');
      results.scheduleCreate = await invoke('orbit:schedule:createSchedule', ev, { name: '课表', startDate: '2026-03-02' });
      results.scheduleUpdate = await invoke('orbit:schedule:updateSchedule', ev, { id: 'sched-1', name: '课表2' });
      results.scheduleTimetables = await invoke('orbit:schedule:listTimetables', ev);
      results.scheduleImportState = await invoke('orbit:schedule:getImportState', ev);
      results.scheduleExportIcs = await invoke('orbit:schedule:exportIcs', ev, 'sched-1');
      results.scheduleExportShare = await invoke('orbit:schedule:exportShareJson', ev, 'sched-1');
      results.scheduleImportInvalid = await invoke('orbit:schedule:importShareJson', ev, '{}');
      results.calendarSnapshot = await invoke('orbit:calendar:getSnapshot', ev);
      results.calendarSaveCategory = await invoke('orbit:calendar:saveCategory', ev, { name: '分类', color: '#EF4444' });
      results.calendarUpsertEvent = await invoke('orbit:calendar:upsertEvent', ev, { title: '事件', startDate: '2026-11-27' });
      results.calendarUpsertTask = await invoke('orbit:calendar:upsertTask', ev, { title: '任务', dueDate: '2026-11-27' });
      results.calendarToggleTask = await invoke('orbit:calendar:toggleTask', ev, { taskId: 'tsk-1', completed: true });
      results.calendarImportIcs = await invoke('orbit:calendar:importIcsFile', ev, {});
      // auth
      results.authGetState = await invoke('orbit:auth:getState', ev);
      results.authRetryRestore = await invoke('orbit:auth:retryRestore', ev);
      results.authOpenDeviceSessions = await invoke('orbit:auth:openDeviceSessions', ev);
      results.authGetApiToken = await invoke('orbit:auth:getApiToken', ev, 'sso');
      results.authUpdateAvatar = await invoke('orbit:auth:updateAvatarUrl', ev, { avatarUrl: 'https://example.test/a.png' });
      results.authChangePassword = await invoke('orbit:auth:changePassword', ev, { currentPassword: 'old', newPassword: 'new' });
      results.authSocial = await invoke('orbit:auth:getSocialConnections', ev);
      results.authInvites = await invoke('orbit:auth:listStudioInvites', ev);
      results.authMembers = await invoke('orbit:auth:listStudioMembers', ev);
      results.authSignOut = await invoke('orbit:auth:signOut', ev);
      // storage/system
      results.storageGetCache = await invoke('orbit:storage:getCache', ev, 'key');
      results.storageSetCache = await invoke('orbit:storage:setCache', ev, { key: 'key', value: { a: 1 } });
      results.storageGetDraft = await invoke('orbit:storage:getWeeklyDraft', ev, '2026-W47');
      results.storageSaveDraft = await invoke('orbit:storage:saveWeeklyDraft', ev, { week: '2026-W47', content: 'draft' });
      results.storageClear = await invoke('orbit:storage:clearUserCache', ev);
      results.systemGetConfig = await invoke('orbit:system:getConfig', ev);
      results.systemUpdateConfig = await invoke('orbit:system:updateConfig', ev, { theme: 'dark' });
      results.systemOpenExternal = await invoke('orbit:system:openExternal', ev, 'https://example.test/');
      results.systemShortcutActive = await invoke('orbit:system:isGlobalShortcutActive', ev, 'toggleMainWindow');
      results.systemShortcut = await invoke('orbit:system:setGlobalShortcut', ev, 'toggleMainWindow', 'CommandOrControl+Shift+O');
      results.systemCopyText = await invoke('orbit:system:copyText', ev, 'hello');
      results.systemUpdateTray = await invoke('orbit:system:updateTrayPunch', ev, { checkedIn: true }, 'A');
      results.systemScanWifi = await invoke('orbit:system:scanWifi', ev, {});
      results.systemUpdateState = await invoke('orbit:system:getUpdateState', ev);
      results.systemCheckUpdate = await invoke('orbit:system:checkUpdate', ev);
      results.systemChangelog = await invoke('orbit:system:getVersionChangelog', ev, '0.2.11');
      results.approveGet = await invoke('orbit:approve:getChallenge', ev, 'challenge-id-123456');
      results.approveDecide = await invoke('orbit:approve:decide', ev, { challengeId: 'challenge-id-123456', action: 'approve' });
      results.approveClose = await invoke('orbit:approve:closeWindow', ev);
      results.approveBiometric = await invoke('orbit:approve:promptBiometric', ev, 'reason');
      return results;
    },
    async () => {
      const invoke = async (channel: string, event: unknown, ...args: unknown[]) => {
        const handler = world.handlers.get(channel);
        if (!handler) return { missing: true };
        try {
          return { ok: await handler(event, ...args) };
        } catch (error) {
          return { error: (error as Error).message };
        }
      };
      const pe = petEvent();
      const ev = mainEvent();
      const results: Record<string, unknown> = {};
      results.petGetState = await invoke('orbit:pet:getState', pe);
      results.petListPacks = await invoke('orbit:pet:listPacks', pe);
      results.petRemovePack = await invoke('orbit:pet:removePack', pe, 'orbit-default');
      results.petSelectPack = await invoke('orbit:pet:selectPack', pe, 'orbit-default');
      results.petPushMessage = await invoke('orbit:pet:pushMessage', pe, { id: 'm1', title: 't', body: 'b', createdAt: '2026-12-20T00:00:00.000Z', level: 'info', mood: 'talking', silent: false });
      results.petNotifyIdle = await invoke('orbit:pet:notifyBubbleIdle', pe);
      results.petNotifyWallet = await invoke('orbit:pet:notifyWalletChanged', pe);
      results.petIgnore = await invoke('orbit:pet:setIgnoreMouseEvents', pe, { ignore: true });
      results.petAnchor = await invoke('orbit:pet:saveAnchorX', pe, { ratio: 0.4 });
      results.petStartDrag = await invoke('orbit:pet:startDrag', pe, { x: 1, y: 2 });
      results.petDragMove = await invoke('orbit:pet:dragMove', pe, { x: 2, y: 3 });
      results.petEndDrag = await invoke('orbit:pet:endDrag', pe);
      results.petOpenInbox = await invoke('orbit:pet:openInbox', pe);
      results.petOpenSettings = await invoke('orbit:pet:openSettings', pe);
      results.petUnauthorized = await invoke('orbit:pet:getState', ev);
      results.floatingGetState = await invoke('orbit:floating:getState', ev);
      results.floatingSetExpanded = await invoke('orbit:floating:setExpanded', ev, true);
      results.floatingSetIgnore = await invoke('orbit:floating:setIgnoreMouseEvents', ev, true);
      results.floatingSetTucked = await invoke('orbit:floating:setTucked', ev, true);
      results.floatingHealth = await invoke('orbit:floating:completeHealthAction', ev, 'water');
      results.floatingDismiss = await invoke('orbit:floating:dismissAlert', ev, 'water');
      results.floatingStartDrag = await invoke('orbit:floating:startDrag', ev, { x: 1, y: 2 });
      results.floatingDragMove = await invoke('orbit:floating:dragMove', ev, { x: 2, y: 3 });
      results.floatingEndDrag = await invoke('orbit:floating:endDrag', ev, { commit: true, x: 2, y: 3 });
      results.floatingMoveTo = await invoke('orbit:floating:moveTo', ev, { x: 3, y: 4 });
      results.floatingSnap = await invoke('orbit:floating:snapToEdge', ev);
      results.floatingSubmitPunch = await invoke('orbit:floating:submitPunch', ev, 'checkIn');
      results.floatingOpenMain = await invoke('orbit:floating:openMain', ev);
      // quickPunchResult event
      ipcMainEmitter.emit('orbit:system:quickPunchResult', ev, {
        requestId: 'qp-1',
        result: { ok: true, message: 'ok' },
      });
      results.quickPunchResultEvent = true;
      return results;
    },
    async () => {
      const invoke = async (channel: string, event: unknown, ...args: unknown[]) => {
        const handler = world.handlers.get(channel);
        if (!handler) return { missing: true };
        try {
          return { ok: await handler(event, ...args) };
        } catch (error) {
          return { error: (error as Error).message };
        }
      };
      const ev = mainEvent();
      const results: Record<string, unknown> = {};
      results.hubBuiltins = await invoke('orbit:hub:listBuiltins', ev);
      results.hubInstalled = await invoke('orbit:hub:listInstalled', ev);
      results.hubSnapshot = await invoke('orbit:hub:getRuntimeSnapshot', ev);
      results.hubLaunch = await invoke('orbit:hub:launch', ev, { appId: 'demo-app' });
      results.hubLaunchLocalDir = await invoke('orbit:hub:launchLocalDir', ev, { dirPath: '/tmp/app', mode: 'workspace' });
      results.hubLaunchDevUrl = await invoke('orbit:hub:launchDevUrl', ev, { appId: 'dev-app', name: 'Dev', url: 'http://localhost:5173' });
      results.hubSwitchMode = await invoke('orbit:hub:switchMode', ev, { appId: 'demo-app', mode: 'workspace' });
      results.hubClose = await invoke('orbit:hub:close', ev, 'demo-app');
      results.hubReload = await invoke('orbit:hub:reload', ev, 'demo-app');
      results.hubDevTools = await invoke('orbit:hub:openDevTools', ev, 'demo-app');
      results.hubFullscreen = await invoke('orbit:hub:toggleFullscreen', ev, 'demo-app');
      results.hubSidepanelBounds = await invoke('orbit:hub:setSidepanelBounds', ev, { x: 0, y: 0, width: 400, height: 600 });
      results.hubWorkspaceBounds = await invoke('orbit:hub:setWorkspaceBounds', ev, { x: 0, y: 0, width: 800, height: 600 });
      results.hubRealtime = await invoke('orbit:hub:dispatchRealtime', ev, { appId: 'demo-app', event: 'x' });
      results.hubUninstall = await invoke('orbit:hub:uninstall', ev, 'demo-app');
      results.hubClearCache = await invoke('orbit:hub:clearCache', ev);
      results.hubPickLocalDir = await invoke('orbit:hub:pickLocalDir', ev);
      results.hubPickZip = await invoke('orbit:hub:pickZipFile', ev);
      results.hubGetPref = await invoke('orbit:hub:getAppPref', ev, 'demo-app');
      results.hubSetPref = await invoke('orbit:hub:setAppPref', ev, { appId: 'demo-app', patch: { pinned: true } });
      results.hubListPrefs = await invoke('orbit:hub:listAppPrefs', ev);
      return results;
    },
    () => {
      // ipc bridge events
      const ev = mainEvent();
      ipcMainEmitter.emit('orbit:doc-bridge:pageContext', ev, {
        pageSlug: 'AbC123xYz9',
        pageTitle: '标题',
        spaceName: '空间',
        canEdit: true,
      }, { attemptId: 'a1', mountId: 'm1' });
      ipcMainEmitter.emit('orbit:doc-bridge:ready', ev, { attemptId: 'a1' }, { attemptId: 'a1', mountId: 'm1' });
      ipcMainEmitter.emit('orbit:doc-bridge:editorState', ev, {
        dirty: true,
        pendingChanges: 1,
        pendingUploads: 0,
        composing: false,
        pendingForm: false,
        drawing: false,
      }, { attemptId: 'a1', mountId: 'm1' });
      ipcMainEmitter.emit('orbit:doc-bridge:overlayChange', ev, true, { attemptId: 'a1', mountId: 'm1' });
      ipcMainEmitter.emit('orbit:doc-bridge:requestEdit', ev, { pageSlug: 'AbC123xYz9' }, { attemptId: 'a1', mountId: 'm1' });
      return true;
    },
    () => {
      // app lifecycle events + auth state listener
      appEmitter.emit('open-url', { preventDefault: () => undefined }, 'lec-orbit://auth?c=challenge-1234567890');
      appEmitter.emit('second-instance', {}, ['lec-orbit://auth?c=challenge-0987654321']);
      appEmitter.emit('second-instance', {}, []);
      appEmitter.emit('activate');
      for (const listener of world.authListeners) {
        listener(createAuthState(true, 'A'));
        listener(createAuthState(true, 'B'));
        listener(createAuthState(false));
      }
      appEmitter.emit('before-quit');
      appEmitter.emit('before-quit');
      return {
        handlers: [...world.handlers.keys()].filter((key) => !STEP2_HUB_CHANNELS.has(key)).length,
        authListeners: world.authListeners.length,
      };
    },
  ];
}

async function runScenario(kind: 'legacy' | 'current', seed: number) {
  world = resetWorld();
  const realNow = Date.now;
  const realRandom = Math.random;
  const realPlatform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  let clock = 1_800_000_000_000;
  let rng = (seed >>> 0) || 0x9e3779b9;
  Date.now = () => {
    clock += 1;
    return clock;
  };
  Math.random = () => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    return rng / 4294967296;
  };
  // clean shared emitters
  appEmitter.removeAllListeners();
  ipcMainEmitter.removeAllListeners();
  powerMonitorEmitter.removeAllListeners();
  nativeThemeEmitter.removeAllListeners();
  try {
    const module = kind === 'legacy'
      ? await import('./legacy/main.legacy')
      : await import('../../electron/main');
    if (world.startupPromise) await world.startupPromise;
    const outcomes: StepOutcome[] = [];
    for (const step of buildSteps()) {
      outcomes.push(await captureStepAsync(() => step({ module })));
    }
    const orbitRoot = path.resolve(import.meta.dir, '../..');
    const testRoot = path.resolve(orbitRoot, 'test');
    const pathTokens: Array<[string, string]> = [
      [world.userDataDir, '<USERDATA>'],
      [testRoot + path.sep, '<ROOT>/'],
      [testRoot, '<ROOT>'],
      [orbitRoot + path.sep, '<ROOT>/'],
      [orbitRoot, '<ROOT>'],
    ];
    const normalizePaths = (value: unknown): unknown => {
      if (typeof value === 'string') {
        let out = value;
        for (const [token, replacement] of pathTokens) {
          if (!token) continue;
          out = out.split(token).join(replacement);
        }
        return out;
      }
      if (Array.isArray(value)) return value.map(normalizePaths);
      if (value && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(value as Record<string, unknown>)) {
          out[key] = normalizePaths((value as Record<string, unknown>)[key]);
        }
        return out;
      }
      return value;
    };
    return {
      outcomes: normalizePaths(normalizeValue(outcomes)) as StepOutcome[],
      trace: normalizePaths(normalizeValue(world.trace)),
      handlers: normalizePaths(normalizeValue([...world.handlers.keys()].sort())),
      clipboard: normalizePaths(normalizeValue(world.clipboardText)),
      config: normalizePaths(normalizeValue(world.config)),
      authState: normalizePaths(normalizeValue(world.authState)),
    };
  } finally {
    Date.now = realNow;
    Math.random = realRandom;
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
    fs.rmSync(world.userDataDir, { recursive: true, force: true });
  }
}

async function captureStepAsync(fn: () => unknown): Promise<StepOutcome> {
  try {
    return { status: 'ok', value: await fn() };
  } catch (error) {
    const err = error as { name?: string; message?: string };
    return { status: 'error', error: { name: err?.name ?? 'Error', message: err?.message ?? String(error) } };
  }
}

function traceEntries(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Step 2 新增扩展授权与启停 IPC 通道。 */
const STEP2_HUB_CHANNELS = new Set([
  'orbit:hub:getExtensionState',
  'orbit:hub:grantExtensionScopes',
  'orbit:hub:revokeExtensionScopes',
  'orbit:hub:setExtensionEnabled',
]);

function normalizeStep2HubHandlers(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const channels = value.filter((item): item is string => typeof item === 'string');
  for (const channel of STEP2_HUB_CHANNELS) {
    if (!channels.includes(channel)) channels.push(channel);
  }
  return [...channels].sort();
}

/** Step 1 卸载时改为读取已安装 manifest 判断提醒能力，会新增一次 getInstalled 调用；Step 2 新增扩展管理 IPC。 */
function withoutManifestLookupTrace(value: unknown): unknown[] {
  return traceEntries(value).filter((entry) => {
    if (!Array.isArray(entry)) return true;
    if (entry[0] === 'miniAppPackageManager.getInstalled' && Array.isArray(entry[1]) && entry[1][0] === 'demo-app') {
      return false;
    }
    if (entry[0] === 'ipcMain.handle' && typeof entry[1] === 'string') {
      return !STEP2_HUB_CHANNELS.has(entry[1]);
    }
    return true;
  });
}

describe('差分：Electron main.ts 固定特征场景', () => {
  it('启动注册、IPC handlers、事件桥与退出清理行为与调用轨迹一致', async () => {
    const legacyRun = await runScenario('legacy', 20261220);
    const currentRun = await runScenario('current', 20261220);
    const lt = withoutManifestLookupTrace(legacyRun.trace);
    const ct = withoutManifestLookupTrace(currentRun.trace);
    const idx = lt.findIndex((item, i) => JSON.stringify(item) !== JSON.stringify(ct[i]));
    if (idx >= 0 || lt.length !== ct.length) {
      console.error('TRACE_DIFF', idx, 'lens', lt.length, ct.length);
      console.error('legacy around:', JSON.stringify(lt.slice(Math.max(0, idx - 2), idx + 3)));
      console.error('current around:', JSON.stringify(ct.slice(Math.max(0, idx - 2), idx + 3)));
    }
    assertSameValue(
      normalizeStep2HubHandlers(legacyRun.handlers),
      normalizeStep2HubHandlers(currentRun.handlers),
      'main.ts 注册 IPC 通道',
    );
    assertSameValue(legacyRun.outcomes, currentRun.outcomes, 'main.ts 每步结果');
    assertSameValue(lt, ct, 'main.ts 依赖调用轨迹');
    assertSameValue(legacyRun.clipboard, currentRun.clipboard, 'main.ts 剪贴板写入');
    assertSameValue(legacyRun.config, currentRun.config, 'main.ts 配置写入');
    assertSameValue(legacyRun.authState, currentRun.authState, 'main.ts 认证状态');
  });
});
