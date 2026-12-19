import { CalendarSubscriptionSource } from '../src/shared/business-enums';
import { WorkspaceDisplayMode } from '../src/shared/business-enums';
/** Orbit（伴程）Electron 主进程入口：单实例锁、协议注册、三层存储、窗口管理与 IPC 编排。 */
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, protocol, session, shell, systemPreferences } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { petAssetResponse } from './pet/petProtocol';
import { DesktopPetMessageSchema, OrbitPetPackManifestSchema } from '../src/shared/pet';
import { FloatingPositionSchema } from '../src/shared/ipc';
import { z } from 'zod';
import { CapsuleUpdateHintSchema } from '../src/shared/capsule';
import { parseBlogUrl } from '../src/shared/blogUrl';
import { getOrbitEndpoints } from '../src/shared/env';
import {
  findShortcutConflict, GlobalShortcutActionSchema, GlobalShortcutSlotSchema, normalizeShortcut, withGlobalShortcut,
} from '../src/shared/shortcuts';
import { GlobalShortcutBinding, ShortcutRegistrationError } from './globalShortcutBinding';
import {
  ChangePasswordInputSchema,
  DocBoundsSchema,
  ExternalSignInOptionsSchema,
  MfaVerifyInputSchema,
  OrbitConfigPatchSchema,
  PasswordSignInInputSchema,
  UpdateAvatarUrlInputSchema,
  type FloatingPunchResult,
  type QuickPunchRequest,
} from '../src/shared/ipc';
import {
  HubLaunchSchema,
  MiniAppBoundsSchema,
  MiniAppDisplayModeSchema,
  MiniAppEngineSchema,
  MiniAppIdSchema,
  MiniAppPermissionScopeSchema,
  MiniAppTypeSchema,
} from '../src/shared/miniapp';
import {
  ImportIcsFileInputSchema,
  SaveCalendarCategoryInputSchema,
  SaveCalendarSubscriptionInputSchema,
  UpsertCalendarEventInputSchema,
  UpsertCalendarTaskInputSchema,
} from '../src/shared/calendar';
import {
  fetchIcsSubscription,
  pickAndParseLocalIcsFile,
  syncCnHolidaysData,
} from './schedule/calendarSync';
import {
  ApplySwpuImportInputSchema,
  CreateScheduleInputSchema,
  OrbitSharePackageSchema,
  SaveTimetableInputSchema,
  UpdateScheduleInputSchema,
  UpsertCourseInputSchema,
  buildOrbitSharePackage,
  generateScheduleIcs,
} from '../src/shared/schedule';
import { AuthService, ORBIT_SHARED_PARTITION } from './auth/authService';
import { parseOrbitProtocolUrl } from './auth/protocol';
import { resolveAutoLaunch } from './autoLaunch';
import { CapsuleRegistry } from './capsules/capsuleRegistry';
import { lecDocChannelConfig } from './capsules/capsuleSeed';
import { LocalDocHost } from './doc/localDocHost';
import {
  MiniAppContainerManager,
  registerMiniAppProtocolScheme,
} from './miniapp/containerManager';
import { MiniAppPackageManager } from './miniapp/packageManager';
import { requestMacLocationPermission, scanNearbyWifi } from './network/wifiScanner';
import { SwpuScheduleImporter } from './schedule/swpuImporter';
import { ConfigStore } from './storage/configStore';
import { DeviceSessionStore } from './storage/deviceSessionStore';
import { LocalDB } from './storage/localDb';
import { SecretStore } from './storage/secretStore';
import { TrayManager } from './tray/trayManager';
import { OrbitUpdater } from './updater/releaseUpdater';
import { safeSendToWindow } from './windows/safeSend';
import { bindNativeCommandPalette } from './windows/commandPalette';
import { WindowManager } from './windows/windowManager';

// 单实例锁：重复启动或 Windows 通过 lec-orbit:// 唤醒时交由已有主实例处理
const isIsolatedDev = !app.isPackaged && process.env.ORBIT_DEV_ISOLATED === '1';
app.setName(isIsolatedDev ? 'Orbit Dev' : 'Orbit');
if (isIsolatedDev) {
  app.setPath('userData', path.join(app.getPath('appData'), 'Orbit Dev'));
}
// 必须在 app.whenReady() 前注册 orbit-app:// 安全标准协议，确保 WebGL/WASM/SharedArrayBuffer 可用
registerMiniAppProtocolScheme();
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

function resolveAppIconPath(filename: string): string | undefined {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'icons', filename) : undefined,
    path.resolve(__dirname, '../../resources/icons', filename),
    path.resolve(app.getAppPath(), 'resources/icons', filename),
  ].filter((item): item is string => Boolean(item));
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

const PROTOCOL_SCHEME = 'lec-orbit';
if (process.defaultApp && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient(PROTOCOL_SCHEME, process.execPath, [path.resolve(process.argv[1]!)]);
} else {
  app.setAsDefaultProtocolClient(PROTOCOL_SCHEME);
}

let configStore: ConfigStore;
let secretStore: SecretStore;
let localDb: LocalDB;
let localDocHost: LocalDocHost;
let capsuleRegistry: CapsuleRegistry | undefined;
const suspendCapsules = () => capsuleRegistry?.onSuspend();
const resumeCapsules = () => capsuleRegistry?.onResume();
const networkRestored = (event: Electron.IpcMainEvent) => {
  if (windowManager.acceptsMainFrame(event)) capsuleRegistry?.onNetworkRestored();
};
function capsuleUpdated(event: Electron.IpcMainEvent, payload: unknown) {
  if (!windowManager.acceptsMainFrame(event)) return;
  const hint = CapsuleUpdateHintSchema.safeParse(payload);
  if (hint.success) capsuleRegistry?.notifyUpdated(hint.data.channel, hint.data.policySeq);
}
let authService: AuthService;
let windowManager: WindowManager;
let trayManager: TrayManager;
const shortcutBindings = new Map(GlobalShortcutActionSchema.options.map(action => {
  const trigger = () => windowManager.triggerGlobalShortcut(action);
  return [action, {
    primary: new GlobalShortcutBinding(globalShortcut, trigger),
    alternate: new GlobalShortcutBinding(globalShortcut, trigger),
  }] as const;
}));
let updater: OrbitUpdater;
let miniAppPackageManager: MiniAppPackageManager;
let miniAppContainerManager: MiniAppContainerManager;
let swpuScheduleImporter: SwpuScheduleImporter;
let quickPunchSeq = 0;
// 兜底覆盖状态预核对、Wi-Fi 扫描、考勤提交和必要的结果核对。
const QUICK_PUNCH_REPLY_TIMEOUT_MS = 90_000;

/** 挂起中的浮窗快捷打卡请求表（等待主窗口完成考勤 API 并回传结果）。 */
const pendingQuickPunchRequests = new Map<
  string,
  { resolve: (result: FloatingPunchResult) => void; timer: NodeJS.Timeout }
>();

/** 结算并清理挂起中的快捷打卡请求。 */
function settlePendingQuickPunch(requestId: string, result: FloatingPunchResult): void {
  const entry = pendingQuickPunchRequests.get(requestId);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingQuickPunchRequests.delete(requestId);
  entry.resolve(result);
}

/** 在应用退出或登录身份变化时清理尚未回执的考勤请求。 */
function clearAllPendingQuickPunch(message = '应用正在退出'): void {
  for (const [id, entry] of pendingQuickPunchRequests) {
    clearTimeout(entry.timer);
    pendingQuickPunchRequests.delete(id);
    entry.resolve({ ok: false, message });
  }
}

const restoreCommandSourceFocus = bindNativeCommandPalette(() => windowManager?.getMainWindow());

function currentScopeKey(): string {
  const sub = authService?.getState().profile?.subject || 'anonymous';
  return `campus:${sub}`;
}

function handleProtocolUrl(rawUrl: string): void {
  const parsed = parseOrbitProtocolUrl(rawUrl);
  if (!parsed) return;
  windowManager?.showApproveChallengeWindow({
    challengeId: parsed.challengeId,
    receivedAt: Date.now(),
  });
}

function sendToMainWindow(channel: string, ...args: unknown[]): void {
  safeSendToWindow(windowManager?.getMainWindow(), channel, ...args);
}

function registerDocIpcHandlers(): void {
  const handle = (channel: string, listener: (raw: unknown) => unknown) => {
    ipcMain.handle(`orbit:doc:${channel}`, (event, raw) => {
      if (!windowManager.acceptsMainFrame(event)) throw new Error('云文档控制仅供主窗口使用');
      return listener(raw);
    });
  };
  handle('activate', (raw) => {
    const payload = z.object({ bounds: DocBoundsSchema, url: z.string().url().optional() }).parse(raw);
    return windowManager.activateDoc(payload.bounds, payload.url);
  });
  handle('deactivate', () => windowManager.deactivateDoc());
  handle('setBounds', (raw) =>
    windowManager.setDocBounds(DocBoundsSchema.parse(raw)),
  );
  handle('setOverlayVisible', (raw) => {
    const visible = z.boolean().parse(raw);
    windowManager.setOverlayVisible(visible);
    miniAppContainerManager?.setOverlayVisible(visible);
    if (!visible) restoreCommandSourceFocus();
  });
  handle('navigate', (raw) =>
    windowManager.navigateDoc(z.string().url().parse(raw)),
  );
  handle('goBack', () => windowManager.docGoBack());
  handle('goForward', () => windowManager.docGoForward());
  handle('checkCapsuleUpdate', () => windowManager.checkCapsuleUpdate());
  handle('reload', () => windowManager.docReload());
  handle('openExternal', () => windowManager.openDocExternal());
  handle('getState', () => windowManager.getDocState());
  handle('listRecents', (rawQuery) =>
    localDb.listDocRecents(currentScopeKey(), z.string().optional().parse(rawQuery)),
  );

  // 所有新旧桥接事件共用同一入口，过期视图和非本地主框架均静默丢弃。
  const onBridge = (channel: string, listener: (raw: unknown) => void) => {
    ipcMain.on(`orbit:doc-bridge:${channel}`, (event, raw, boot) => {
      if (windowManager.acceptsDocBridge(event, boot, raw)) listener(raw);
    });
  };
  const bootReport = z.object({ attemptId: z.string().min(1).max(128), reason: z.string().max(1024).optional() });
  for (const name of ['ready', 'bootFailed']) {
    onBridge(name, (raw) => {
      const report = bootReport.safeParse(raw);
      if (report.success) windowManager.reportDocBoot(report.data.attemptId, name === 'ready', report.data.reason);
    });
  }
  onBridge('confirmReload', (raw) => {
    const reply = z.object({ requestId: z.string().uuid(), safe: z.boolean() }).safeParse(raw);
    if (reply.success) windowManager.confirmDocReload(reply.data.requestId, reply.data.safe);
  });
  onBridge('editorState', (raw) => {
    const parsed = z.object({
      dirty: z.boolean(), pendingChanges: z.number().int().nonnegative(), pendingUploads: z.number().int().nonnegative(),
      composing: z.boolean(), pendingForm: z.boolean(), drawing: z.boolean(),
    }).safeParse(raw);
    if (parsed.success) windowManager.reportDocEditorState(Object.values(parsed.data).some(Boolean));
  });
  onBridge('overlayChange', (raw) => {
    if (typeof raw === 'boolean') windowManager.reportDocOverlay(raw);
  });

  // 来自内嵌 LecDoc 的极简只读桥接事件（同步页面上下文 & 触发原生申请编辑权弹窗）
  // 仅截短展示字段，不能因标题或空间名较长而丢失整条页面记录。
  const displayText = (limit: number) => z.string().transform(text => text.length <= limit ? text :
    text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…').optional();
  onBridge('pageContext', (raw) => {
    const parsed = z
      .object({
        pageId: z.string().max(128).optional(),
        pageSlug: z.string().max(256).optional(),
        pageTitle: displayText(256),
        canEdit: z.boolean().optional(),
        spaceName: displayText(128),
      })
      .safeParse(raw);
    if (parsed.success) {
      windowManager.updateDocPageContext(parsed.data);
    }
  });

  onBridge('requestEdit', (raw) => {
    const parsed = z
      .object({
        pageId: z.string().max(128).optional(),
        pageSlug: z.string().max(256).optional(),
        pageTitle: displayText(256),
        reason: z.string().max(500).optional(),
      })
      .safeParse(raw);
    if (parsed.success) {
      sendToMainWindow('orbit:doc:editRequestTriggered', parsed.data);
    }
  });
}

function registerBlogIpcHandlers(): void {
  const blogUrl = z.string().transform((raw, context) => {
    const url = parseBlogUrl(raw);
    if (url) return url;
    context.addIssue({ code: 'custom', message: '博客仅支持有效的 HTTP 或 HTTPS 地址' });
    return z.NEVER;
  });
  const activation = z.object({ bounds: DocBoundsSchema, url: blogUrl.optional() });
  const handle = (channel: string, listener: (payload: unknown) => unknown) => {
    ipcMain.handle(`orbit:blog:${channel}`, (event, payload) => {
      const win = windowManager.getMainWindow();
      if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
        throw new Error('成员博客 IPC 仅供主窗口使用');
      }
      return listener(payload);
    });
  };
  handle('activate', (raw) => {
    const { bounds, url } = activation.parse(raw);
    miniAppContainerManager?.setWorkspaceBounds({ x: 0, y: 0, width: 0, height: 0 });
    return windowManager.activateBlog(bounds, url);
  });
  handle('deactivate', () => windowManager.blog.deactivate());
  handle('setBounds', (raw) => windowManager.blog.setBounds(DocBoundsSchema.parse(raw)));
  handle('navigate', (raw) => windowManager.blog.navigate(blogUrl.parse(raw)));
  handle('goBack', () => windowManager.blog.goBack());
  handle('goForward', () => windowManager.blog.goForward());
  handle('reload', () => windowManager.blog.reload());
  handle('openExternal', () => windowManager.blog.openExternal());
  handle('getState', () => windowManager.blog.getState());
}

function registerScheduleIpcHandlers(): void {
  const scheduleIdSchema = z.string().min(1).max(80);
  ipcMain.handle('orbit:schedule:listSchedules', () => localDb.listSchedules(currentScopeKey()));
  ipcMain.handle('orbit:schedule:getDetail', (_e, rawId) =>
    localDb.getScheduleDetail(currentScopeKey(), scheduleIdSchema.optional().parse(rawId)),
  );
  ipcMain.handle('orbit:schedule:createSchedule', (_e, raw) =>
    localDb.createSchedule(currentScopeKey(), CreateScheduleInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:schedule:updateSchedule', (_e, raw) =>
    localDb.updateSchedule(currentScopeKey(), UpdateScheduleInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:schedule:setActiveSchedule', (_e, rawId) =>
    localDb.setActiveSchedule(currentScopeKey(), scheduleIdSchema.parse(rawId)),
  );
  ipcMain.handle('orbit:schedule:deleteSchedule', (_e, rawId) => {
    localDb.deleteSchedule(currentScopeKey(), scheduleIdSchema.parse(rawId));
  });
  ipcMain.handle('orbit:schedule:clearCourses', (_e, rawId) => {
    localDb.clearScheduleCourses(currentScopeKey(), scheduleIdSchema.parse(rawId));
  });
  ipcMain.handle('orbit:schedule:upsertCourse', (_e, raw) =>
    localDb.upsertCourseWithMeetings(currentScopeKey(), UpsertCourseInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:schedule:deleteCourses', (_e, raw) => {
    const payload = z
      .object({
        scheduleId: scheduleIdSchema,
        courseIds: z.array(scheduleIdSchema).max(200),
      })
      .parse(raw);
    localDb.deleteCourses(currentScopeKey(), payload.scheduleId, payload.courseIds);
  });
  ipcMain.handle('orbit:schedule:listTimetables', () => localDb.listTimetables(currentScopeKey()));
  ipcMain.handle('orbit:schedule:saveTimetable', (_e, raw) =>
    localDb.saveTimetable(currentScopeKey(), SaveTimetableInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:schedule:getImportState', () => swpuScheduleImporter.getState());
  ipcMain.handle('orbit:schedule:openSwpuImport', (_e, raw) => {
    const opts = z
      .object({
        networkMode: z.enum(['direct', 'system', 'webvpn']).optional(),
        clearSession: z.boolean().optional(),
      })
      .optional()
      .parse(raw);
    return swpuScheduleImporter.openLoginWindow(opts);
  });
  ipcMain.handle('orbit:schedule:fetchSwpuSchedule', (_e, rawTerm) =>
    swpuScheduleImporter.fetchSchedule(z.string().max(40).optional().parse(rawTerm)),
  );
  ipcMain.handle('orbit:schedule:closeSwpuImport', () => swpuScheduleImporter.close());
  ipcMain.handle('orbit:schedule:applySwpuImport', (_e, raw) => {
    const parsed = ApplySwpuImportInputSchema.parse(raw);
    const detail = localDb.applySwpuImport(currentScopeKey(), parsed);
    swpuScheduleImporter.close();
    return detail;
  });
  ipcMain.handle('orbit:schedule:exportIcs', async (_e, rawId) => {
    const id = scheduleIdSchema.parse(rawId);
    const detail = localDb.getScheduleDetail(currentScopeKey(), id);
    if (!detail) return { ok: false, message: '未找到指定课表' };
    const safeFileName = `${detail.schedule.name.replace(/[\\/:*?"<>|]/g, '_') || 'orbit-schedule'}.ics`;
    const win = windowManager.getMainWindow();
    const picked = win
      ? await dialog.showSaveDialog(win, {
          title: '导出课程表为标准日历 (.ics)',
          defaultPath: safeFileName,
          filters: [{ name: 'iCalendar 日历文件', extensions: ['ics'] }],
        })
      : await dialog.showSaveDialog({
          title: '导出课程表为标准日历 (.ics)',
          defaultPath: safeFileName,
          filters: [{ name: 'iCalendar 日历文件', extensions: ['ics'] }],
        });
    if (picked.canceled || !picked.filePath) {
      return { ok: false, cancelled: true };
    }
    const icsText = generateScheduleIcs(detail);
    fs.writeFileSync(picked.filePath, icsText, 'utf8');
    return { ok: true, filePath: picked.filePath };
  });
  ipcMain.handle('orbit:schedule:exportShareJson', (_e, rawId) => {
    const id = scheduleIdSchema.parse(rawId);
    const detail = localDb.getScheduleDetail(currentScopeKey(), id);
    if (!detail) return { ok: false, message: '未找到指定课表' };
    const pkg = buildOrbitSharePackage(detail);
    const json = JSON.stringify(pkg);
    clipboard.writeText(json);
    return { ok: true, json };
  });
  ipcMain.handle('orbit:schedule:importShareJson', (_e, rawJson) => {
    const text = z.string().min(2).max(500_000).parse(rawJson);
    try {
      const parsed = OrbitSharePackageSchema.parse(JSON.parse(text));
      const detail = localDb.importSharePackage(currentScopeKey(), parsed);
      return { ok: true, detail };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? `分享内容格式无效：${err.message}` : '分享内容格式无效',
      };
    }
  });

  // ── 统一日历（自定义日历分组 + 日程 + 待办任务）IPC ──
  const entityIdSchema = z.string().min(1).max(80);
  ipcMain.handle('orbit:calendar:getSnapshot', () => localDb.getCalendarSnapshot(currentScopeKey()));
  ipcMain.handle('orbit:calendar:saveCategory', (_e, raw) =>
    localDb.saveCalendarCategory(currentScopeKey(), SaveCalendarCategoryInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:calendar:setCategoryVisible', (_e, raw) => {
    const payload = z.object({ categoryId: entityIdSchema, visible: z.boolean() }).parse(raw);
    localDb.setCalendarCategoryVisible(currentScopeKey(), payload.categoryId, payload.visible);
  });
  ipcMain.handle('orbit:calendar:deleteCategory', (_e, rawId) => {
    localDb.deleteCalendarCategory(currentScopeKey(), entityIdSchema.parse(rawId));
  });
  ipcMain.handle('orbit:calendar:upsertEvent', (_e, raw) =>
    localDb.upsertCalendarEvent(currentScopeKey(), UpsertCalendarEventInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:calendar:deleteEvent', (_e, rawId) => {
    localDb.deleteCalendarEvent(currentScopeKey(), entityIdSchema.parse(rawId));
  });
  ipcMain.handle('orbit:calendar:upsertTask', (_e, raw) =>
    localDb.upsertCalendarTask(currentScopeKey(), UpsertCalendarTaskInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:calendar:toggleTask', (_e, raw) => {
    const payload = z.object({ taskId: entityIdSchema, completed: z.boolean() }).parse(raw);
    return localDb.toggleCalendarTask(currentScopeKey(), payload.taskId, payload.completed);
  });
  ipcMain.handle('orbit:calendar:deleteTask', (_e, rawId) => {
    localDb.deleteCalendarTask(currentScopeKey(), entityIdSchema.parse(rawId));
  });

  // ── 订阅日历（默认中国法定节假日 + 外部 .ics/webcal 订阅 + 本地 .ics 导入）──
  const refreshSubscriptionCore = async (scope: string, subscriptionId: string) => {
    const subs = localDb.listCalendarSubscriptions(scope);
    const target = subs.find((s) => s.id === subscriptionId);
    if (!target) throw new Error('订阅日历不存在');

    if (target.kind === CalendarSubscriptionSource.CnHoliday) {
      try {
        const synced = await syncCnHolidaysData();
        localDb.replaceCalendarSubscriptionItems(scope, target.id, synced.entries, {
          syncedAt: Date.now(),
          error: null,
        });
        const updated =
          localDb.listCalendarSubscriptions(scope).find((s) => s.id === target.id) ?? target;
        return {
          subscription: updated,
          itemCount: synced.entries.length,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : '拉取法定节假日数据失败';
        localDb.markCalendarSubscriptionError(scope, target.id, message);
        throw new Error(message);
      }
    }

    try {
      const fetched = await fetchIcsSubscription(target.url);
      localDb.replaceCalendarSubscriptionItems(scope, target.id, fetched.entries, {
        syncedAt: Date.now(),
        error: null,
      });
      const updated =
        localDb.listCalendarSubscriptions(scope).find((s) => s.id === target.id) ?? target;
      return {
        subscription: updated,
        itemCount: fetched.entries.length,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : '拉取订阅日历失败';
      localDb.markCalendarSubscriptionError(scope, target.id, message);
      throw new Error(message);
    }
  };

  ipcMain.handle('orbit:calendar:saveSubscription', async (_e, raw) => {
    const scope = currentScopeKey();
    const input = SaveCalendarSubscriptionInputSchema.parse(raw);
    const existing = input.id
      ? localDb.listCalendarSubscriptions(scope).find((s) => s.id === input.id)
      : undefined;

    if (existing?.kind === CalendarSubscriptionSource.CnHoliday) {
      const saved = localDb.saveCalendarSubscription(scope, input);
      const count = localDb
        .listCalendarSubscriptionItems(scope)
        .filter((i) => i.subscriptionId === saved.id).length;
      return { subscription: saved, itemCount: count };
    }

    // 外部 .ics / webcal 订阅：先校验并拉取解析，成功后原子落库，避免存下失效订阅
    const fetched = await fetchIcsSubscription(input.url);
    const saved = localDb.saveCalendarSubscription(scope, {
      ...input,
      name: input.name.trim() || fetched.calendarName || '订阅日历',
      url: fetched.normalizedUrl,
    });
    localDb.replaceCalendarSubscriptionItems(scope, saved.id, fetched.entries, {
      syncedAt: Date.now(),
      error: null,
    });
    const updated =
      localDb.listCalendarSubscriptions(scope).find((s) => s.id === saved.id) ?? saved;
    return {
      subscription: updated,
      itemCount: fetched.entries.length,
    };
  });

  ipcMain.handle('orbit:calendar:refreshSubscription', async (_e, rawId) => {
    return refreshSubscriptionCore(currentScopeKey(), entityIdSchema.parse(rawId));
  });

  ipcMain.handle('orbit:calendar:setSubscriptionVisible', (_e, raw) => {
    const payload = z.object({ subscriptionId: entityIdSchema, visible: z.boolean() }).parse(raw);
    localDb.setCalendarSubscriptionVisible(
      currentScopeKey(),
      payload.subscriptionId,
      payload.visible,
    );
  });

  ipcMain.handle('orbit:calendar:deleteSubscription', (_e, rawId) => {
    localDb.deleteCalendarSubscription(currentScopeKey(), entityIdSchema.parse(rawId));
  });

  ipcMain.handle('orbit:calendar:importIcsFile', async (_e, raw) => {
    const input = ImportIcsFileInputSchema.parse(raw ?? {});
    const picked = await pickAndParseLocalIcsFile(windowManager.getMainWindow());
    if (picked.canceled || !picked.entries) {
      return { canceled: true };
    }
    const imported = localDb.importEntriesAsCalendarCategory(currentScopeKey(), {
      name: input.name?.trim() || picked.calendarName || picked.fileName || '导入日历',
      color: input.color,
      entries: picked.entries,
    });
    return {
      canceled: false,
      category: imported.category,
      importedCount: imported.importedCount,
    };
  });
}

const FloatingPunchActionSchema = z.enum(['checkIn', 'checkOut']);
function submitQuickPunch(action: QuickPunchRequest['action']): FloatingPunchResult | Promise<FloatingPunchResult> {
  const auth = authService.getState();
  if (!auth.authenticated) return { ok: false, message: '请先在主窗口登录。' };
  if (pendingQuickPunchRequests.size) return { ok: false, message: '考勤正在处理中。' };
  const mainWin = windowManager.getMainWindow();
  if (!mainWin || mainWin.webContents.isDestroyed()) {
    return { ok: false, message: '主窗口未就绪，请打开主窗口重试。' };
  }
  const requestId = `qp-${Date.now()}-${++quickPunchSeq}`;
  const request: QuickPunchRequest = { requestId, action, subject: auth.profile?.subject ?? null };
  return new Promise<FloatingPunchResult>((resolve) => {
    const timer = setTimeout(() => {
      settlePendingQuickPunch(requestId, {
        ok: false,
        message: action === 'refresh' ? '刷新超时，请重试。' : '暂未确认考勤结果，再操作时会先核对状态。',
      });
    }, QUICK_PUNCH_REPLY_TIMEOUT_MS);
    pendingQuickPunchRequests.set(requestId, { resolve, timer });
    safeSendToWindow(mainWin, 'orbit:system:quickPunch', request);
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('orbit:auth:getState', () => authService.getState());
  ipcMain.handle('orbit:auth:retryRestore', () => authService.restoreSession());
  ipcMain.handle('orbit:auth:openDeviceSessions', () =>
    shell.openExternal(new URL('/account/sessions', getOrbitEndpoints().ssoEndpoint).href),
  );
  ipcMain.handle('orbit:auth:signInWithPassword', (_e, raw) =>
    authService.signInWithPassword(PasswordSignInInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:auth:verifyMfa', (_e, raw) =>
    authService.verifyMfa(MfaVerifyInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:auth:signInWithEmbeddedWindow', ({ sender }, raw) => {
    const { options, requestId } = z.object({
      options: ExternalSignInOptionsSchema,
      requestId: z.number().int().positive(),
    }).parse(raw);
    return authService.signInWithEmbeddedWindow(
      windowManager.getMainWindow(),
      options,
      (url) => {
        if (!sender.isDestroyed()) sender.send('orbit:auth:authorizationUrl', requestId, url);
      },
    );
  });
  ipcMain.handle('orbit:auth:cancelExternalSignIn', () => {
    authService.cancelExternalSignIn();
  });
  ipcMain.handle('orbit:auth:getApiToken', (_e, rawTarget) => {
    const target = z.enum(['orbit', 'sso', 'punch']).parse(rawTarget);
    return authService.getApiToken(target);
  });
  ipcMain.handle('orbit:auth:pickAndUploadAvatar', async () => {
    const win = windowManager.getMainWindow();
    const picked = win
      ? await dialog.showOpenDialog(win, {
          title: '选择新头像',
          properties: ['openFile'],
          filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
        })
      : await dialog.showOpenDialog({
          title: '选择新头像',
          properties: ['openFile'],
          filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
        });
    if (picked.canceled || !picked.filePaths[0]) {
      return { ok: false, cancelled: true };
    }
    return authService.uploadAvatarFromFile(picked.filePaths[0]);
  });
  ipcMain.handle('orbit:auth:updateAvatarUrl', (_e, raw) =>
    authService.updateAvatarUrl(UpdateAvatarUrlInputSchema.parse(raw).avatarUrl),
  );
  ipcMain.handle('orbit:auth:changePassword', (_e, raw) =>
    authService.changePassword(ChangePasswordInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:auth:getSocialConnections', () => authService.getSocialConnections());
  ipcMain.handle('orbit:auth:listStudioInvites', () => authService.listStudioInvites());
  ipcMain.handle('orbit:auth:createStudioInvite', (_e, raw) => authService.createStudioInvite(z.object({
    label: z.string().trim().min(1).max(128),
    maxUses: z.number().int().min(1).max(500).nullable(),
    expiresInDays: z.number().int().min(1).max(365).nullable(),
    allowedStudentNumbers: z.string().nullable(),
  }).parse(raw)));
  ipcMain.handle('orbit:auth:revokeStudioInvite', (_e, raw) => authService.revokeStudioInvite(z.string().min(4).max(64).parse(raw)));
  ipcMain.handle('orbit:auth:listStudioMembers', () => authService.listStudioMembers());
  ipcMain.handle('orbit:auth:signOut', async () => {
    const scope = currentScopeKey();
    const state = await authService.signOut();
    localDb.clearScope(scope);
    approvedSwpuTlsCerts.clear();
    await swpuScheduleImporter?.resetForSignOut();
    return state;
  });

  ipcMain.on('orbit:capsule:updated', capsuleUpdated);
  ipcMain.on('orbit:capsule:networkRestored', networkRestored);
  registerDocIpcHandlers();
  registerBlogIpcHandlers();
  registerScheduleIpcHandlers();

  ipcMain.handle('orbit:storage:getCache', (_e, rawKey) =>
    localDb.getCache(currentScopeKey(), z.string().min(1).max(120).parse(rawKey)),
  );
  ipcMain.handle('orbit:storage:setCache', (_e, raw) => {
    const payload = z.object({ key: z.string().min(1).max(120), value: z.unknown() }).parse(raw);
    localDb.setCache(currentScopeKey(), payload.key, payload.value);
  });
  ipcMain.handle('orbit:storage:getWeeklyDraft', (_e, rawWeek) =>
    localDb.getWeeklyDraft(currentScopeKey(), z.string().regex(/^\d{4}-W\d{2}$/).parse(rawWeek)),
  );
  ipcMain.handle('orbit:storage:saveWeeklyDraft', (_e, raw) => {
    const payload = z
      .object({ week: z.string().regex(/^\d{4}-W\d{2}$/), content: z.string().max(100_000) })
      .parse(raw);
    return localDb.saveWeeklyDraft(currentScopeKey(), payload.week, payload.content);
  });
  ipcMain.handle('orbit:storage:clearUserCache', () => {
    localDb.clearScope(currentScopeKey());
  });

  ipcMain.handle('orbit:system:getConfig', () => {
    const config = configStore.get();
    const autoLaunch = resolveAutoLaunch(app, process.platform, config.autoLaunch);
    return autoLaunch === undefined ? { ...config, autoLaunchUnavailable: true } : { ...config, autoLaunch };
  });
  const rendererConfigPatch = OrbitConfigPatchSchema.omit({
    ignoreUnreadableSavedLogin: true,
    ignoreSavedDeviceLogin: true,
    globalShortcuts: true, // 必须走专用入口，注册成功后再保存。
  });
  ipcMain.handle('orbit:system:updateConfig', (_e, rawPatch) => {
    const prev = configStore.get();
    const { autoLaunch: requested, ...patch } = rendererConfigPatch.parse(rawPatch);
    const autoLaunch = resolveAutoLaunch(app, process.platform, prev.autoLaunch, requested);
    const next = configStore.update(autoLaunch === undefined ? patch : { ...patch, autoLaunch });
    if (prev.theme !== next.theme) {
      windowManager.syncTheme(next.theme);
      miniAppContainerManager?.syncTheme(next.theme);
    }
    if (Object.keys(patch).some(key => key.startsWith('desktopPet'))) {
      windowManager.syncDesktopPetVisibility();
      windowManager.emitDesktopPetState();
    }
    if (prev.floatingBallEnabled !== next.floatingBallEnabled) {
      windowManager.syncFloatingBallEnabled(next.floatingBallEnabled);
      trayManager.setFloatingBallEnabled(next.floatingBallEnabled);
    }
    if (
      prev.floatingBallAutoHide !== next.floatingBallAutoHide ||
      prev.floatingBallVisual !== next.floatingBallVisual ||
      prev.floatingBallTheme !== next.floatingBallTheme ||
      prev.hydrationReminderEnabled !== next.hydrationReminderEnabled ||
      prev.hydrationReminderMinutes !== next.hydrationReminderMinutes ||
      prev.hydrationDailyGoalMl !== next.hydrationDailyGoalMl ||
      prev.hydrationCupMl !== next.hydrationCupMl ||
      prev.sedentaryReminderEnabled !== next.sedentaryReminderEnabled ||
      prev.sedentaryReminderMinutes !== next.sedentaryReminderMinutes
    ) {
      windowManager.syncFloatingConfig();
    }
    // 同步浮窗配置时可能同时更新了贴边方向和位置。
    const current = configStore.get();
    return autoLaunch === undefined ? { ...current, autoLaunchUnavailable: true } : current;
  });
  ipcMain.handle('orbit:system:openExternal', (_e, rawUrl) => {
    const url = z.string().url().parse(rawUrl);
    if (!url.startsWith('https://') && !url.startsWith('http://')) {
      throw new Error('仅允许打开 HTTP/HTTPS 链接。');
    }
    return shell.openExternal(url);
  });
  ipcMain.on('orbit:system:globalShortcutReady', (event, ready) => {
    if (typeof ready === 'boolean' && windowManager.acceptsMainFrame(event)) windowManager.setGlobalShortcutReady(ready);
  });
  ipcMain.handle('orbit:system:isGlobalShortcutActive', (event, rawAction, rawSlot = 'primary') => {
    if (!windowManager.acceptsMainFrame(event)) return false;
    const action = GlobalShortcutActionSchema.parse(rawAction);
    return shortcutBindings.get(action)![GlobalShortcutSlotSchema.parse(rawSlot)].active;
  });
  ipcMain.on('orbit:system:setShortcutRecording', (event, recording) => {
    const win = windowManager.getMainWindow();
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
        typeof recording !== 'boolean') return;
    windowManager.setShortcutRecording(recording);
  });
  ipcMain.handle('orbit:system:setGlobalShortcut', (event, rawAction, rawAccelerator, rawSlot = 'primary') => {
    if (!windowManager.acceptsMainFrame(event)) return '请在主窗口设置快捷键';
    const action = GlobalShortcutActionSchema.parse(rawAction);
    const slot = GlobalShortcutSlotSchema.parse(rawSlot);
    const accelerator = normalizeShortcut(rawAccelerator, process.platform);
    const configured = configStore.get().globalShortcuts;
    const conflict = findShortcutConflict(configured, action, slot, accelerator, process.platform);
    if (conflict) return conflict;
    try {
      shortcutBindings.get(action)![slot].replace(accelerator, () => {
        configStore.update({ globalShortcuts: withGlobalShortcut(configured, action, slot, accelerator) });
      });
    } catch (error) {
      if (error instanceof ShortcutRegistrationError) return error.message;
      console.warn('[Orbit] 无法保存快捷键', error);
      return '保存快捷键失败，请重试';
    }
  });
  ipcMain.handle('orbit:system:copyText', (_e, rawText) => {
    clipboard.writeText(z.string().max(50_000).parse(rawText));
  });
  ipcMain.handle('orbit:system:notify', (_e, raw) => {
    const { title, body, bot } = z.object({
      title: z.string().min(1).max(120),
      body: z.string().max(400),
      bot: DesktopPetMessageSchema.pick({ level: true, url: true }).optional(),
    }).parse(raw);
    if (Notification.isSupported()) {
      const labels = { error: '错误', warning: '警告', success: '成功', info: '消息' };
      const notif = new Notification({
        title: bot?.level ? `[${labels[bot.level]}] ${title}` : title,
        body,
        urgency: bot?.level === 'error' ? 'critical' : 'normal',
      });
      notif.on('click', () => {
        if (bot?.url) void shell.openExternal(bot.url);
        else if (bot) windowManager.openMainToTab('inbox');
        else windowManager.showMainWindow();
      });
      notif.show();
    }
  });
  ipcMain.handle('orbit:system:updateTrayPunch', (event, raw, subject) => {
    const auth = authService.getState();
    if (event.sender !== windowManager.getMainWindow()?.webContents || !auth.authenticated ||
        (auth.profile?.subject ?? null) !== subject) return;
    const summary = z
      .object({
        checkedIn: z.boolean(),
        elapsedSeconds: z.number().min(0),
        todaySeconds: z.number().min(0).optional(),
        weekSeconds: z.number().min(0).optional(),
        weekTargetSeconds: z.number().min(0).optional(),
        networkAllowed: z.boolean().optional(),
        authenticated: z.boolean().optional(),
        statusLabel: z.string().max(60),
      })
      .parse(raw);
    trayManager.updatePunchSummary(summary);
    windowManager.updateFloatingPunchSummary(summary);
  });
  ipcMain.handle('orbit:system:scanWifi', (_e, raw) => {
    const options = z
      .object({
        samples: z.number().int().min(1).max(5).optional(),
        force: z.boolean().optional(),
      })
      .optional()
      .parse(raw);
    return scanNearbyWifi(options);
  });
  ipcMain.handle('orbit:system:openLocationSettings', async () => {
    if (process.platform === 'darwin') {
      requestMacLocationPermission();
    }
    const resolveTargetUrl = () => {
      if (process.platform === 'win32') {
        return 'ms-settings:privacy-location';
      }
      if (process.platform === 'darwin') {
        return 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices';
      }
      return '';
    };
    const targetUrl = resolveTargetUrl();
    if (!targetUrl) return false;
    await shell.openExternal(targetUrl);
    return true;
  });
  ipcMain.handle('orbit:system:getUpdateState', () => updater.getState());
  ipcMain.handle('orbit:system:checkUpdate', () => updater.check());
  ipcMain.handle('orbit:system:downloadUpdate', () => updater.download());
  ipcMain.handle('orbit:system:installUpdate', () => updater.installAndRestart());
  ipcMain.handle('orbit:system:getVersionChangelog', (_e, version?: string) =>
    updater.getVersionChangelog(version),
  );

  ipcMain.handle('orbit:approve:getChallenge', (_e, rawId) =>
    authService.fetchApproveChallenge(z.string().min(16).max(128).parse(rawId)),
  );
  ipcMain.handle('orbit:approve:decide', (_e, raw) => {
    const payload = z
      .object({
        challengeId: z.string().min(16).max(128),
        action: z.enum(['approve', 'deny']),
      })
      .parse(raw);
    return authService.submitApproveDecision(payload.challengeId, payload.action);
  });
  ipcMain.handle('orbit:approve:closeWindow', () => windowManager.closeApproveWindow());
  ipcMain.handle('orbit:approve:promptBiometric', async (_e, rawReason) => {
    const reason = z.string().min(1).max(120).parse(rawReason);
    if (process.platform === 'darwin' && systemPreferences.canPromptTouchID()) {
      try {
        await systemPreferences.promptTouchID(reason);
        return true;
      } catch {
        return false;
      }
    }
    return true;
  });

  const petId = OrbitPetPackManifestSchema.shape.id;
  // 校验桌宠 IPC 发送方，严格限定主窗口或桌宠窗口的主帧，阻止沙箱 iframe 或未知窗口越权调用
  const assertPetIpcSender = (
    event: Electron.IpcMainInvokeEvent,
    role: 'main' | 'pet' | 'mainOrPet',
  ): void => {
    const matchesMainFrame = (win: BrowserWindow | null) =>
      Boolean(
        win &&
          !win.isDestroyed() &&
          event.sender === win.webContents &&
          event.senderFrame === win.webContents.mainFrame,
      );
    const allowed =
      (role === 'main' && matchesMainFrame(windowManager.getMainWindow())) ||
      (role === 'pet' && matchesMainFrame(windowManager.getPetWindow())) ||
      (role === 'mainOrPet' &&
        (matchesMainFrame(windowManager.getMainWindow()) ||
          matchesMainFrame(windowManager.getPetWindow())));
    if (!allowed) {
      throw new Error('拒绝来自未授权窗口或子帧的桌宠 IPC 调用');
    }
  };
  ipcMain.handle('orbit:pet:getState', (event) => {
    assertPetIpcSender(event, 'mainOrPet');
    return windowManager.getDesktopPetState();
  });
  ipcMain.handle('orbit:pet:listPacks', (event) => {
    assertPetIpcSender(event, 'mainOrPet');
    return windowManager.listPetPacks();
  });
  ipcMain.handle('orbit:pet:importPack', async (event) => {
    assertPetIpcSender(event, 'main');
    const choice = await dialog.showOpenDialog({
      title: '导入桌宠包',
      properties: ['openFile'],
      filters: [{ name: '桌宠包 ZIP 或 pet.json', extensions: ['zip', 'json'] }],
    });
    if (choice.canceled || !choice.filePaths.length) return { ok: false, canceled: true };
    return windowManager.importPetPackFromPath(choice.filePaths[0]);
  });
  ipcMain.handle('orbit:pet:removePack', (event, raw) => {
    assertPetIpcSender(event, 'main');
    return windowManager.removePetPack(petId.parse(raw));
  });
  ipcMain.handle('orbit:pet:selectPack', (event, raw) => {
    assertPetIpcSender(event, 'main');
    return windowManager.selectPetPack(petId.parse(raw));
  });
  ipcMain.handle('orbit:pet:pushMessage', (event, raw) => {
    assertPetIpcSender(event, 'main');
    return windowManager.pushDesktopPetMessage(DesktopPetMessageSchema.parse(raw));
  });
  ipcMain.handle('orbit:pet:notifyBubbleIdle', (event) => {
    assertPetIpcSender(event, 'pet');
    return windowManager.handlePetBubbleIdle();
  });
  ipcMain.handle('orbit:pet:notifyWalletChanged', (event) => {
    assertPetIpcSender(event, 'mainOrPet');
    miniAppContainerManager.notifyOfficialPetWalletChanged();
    return windowManager.notifyPetWalletChanged();
  });
  ipcMain.handle('orbit:pet:setIgnoreMouseEvents', (event, raw) => {
    assertPetIpcSender(event, 'pet');
    return windowManager.setPetIgnoreMouseEvents(z.boolean().parse(raw));
  });
  ipcMain.handle('orbit:pet:saveAnchorX', (event, raw) => {
    assertPetIpcSender(event, 'pet');
    return windowManager.savePetAnchorX(z.number().finite().parse(raw));
  });
  ipcMain.handle('orbit:pet:startDrag', (event, raw) => {
    assertPetIpcSender(event, 'pet');
    return windowManager.startPetDrag(FloatingPositionSchema.parse(raw));
  });
  ipcMain.handle('orbit:pet:dragMove', (event, raw) => {
    assertPetIpcSender(event, 'pet');
    return windowManager.movePetDrag(FloatingPositionSchema.parse(raw));
  });
  ipcMain.handle('orbit:pet:endDrag', (event) => {
    assertPetIpcSender(event, 'pet');
    return windowManager.endPetDrag();
  });
  ipcMain.handle('orbit:pet:openInbox', (event) => {
    assertPetIpcSender(event, 'pet');
    return windowManager.openMainToTab('inbox');
  });
  ipcMain.handle('orbit:pet:openSettings', (event) => {
    assertPetIpcSender(event, 'pet');
    return windowManager.openMainToTab('settings');
  });
  ipcMain.handle('orbit:pet:openExternalUrl', (event, raw) => {
    assertPetIpcSender(event, 'pet');
    const url = new URL(z.string().max(2048).parse(raw));
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('仅允许 HTTPS 链接');
    return shell.openExternal(url.href);
  });

  ipcMain.handle('orbit:floating:getState', () => windowManager.getFloatingState());
  ipcMain.handle('orbit:floating:setExpanded', (_e, raw) =>
    windowManager.setFloatingBallExpanded(z.boolean().parse(raw)),
  );
  ipcMain.handle('orbit:floating:setIgnoreMouseEvents', (_e, raw) =>
    windowManager.setFloatingIgnoreMouseEvents(z.boolean().parse(raw)),
  );
  ipcMain.handle('orbit:floating:setTucked', (_e, raw) =>
    windowManager.setFloatingTucked(z.boolean().parse(raw)),
  );
  ipcMain.handle('orbit:floating:completeHealthAction', (_e, raw) =>
    windowManager.completeFloatingHealthAction(z.enum(['water', 'sit']).parse(raw)),
  );
  ipcMain.handle('orbit:floating:dismissAlert', (_e, raw) =>
    windowManager.dismissFloatingAlert(z.enum(['checkout', 'water', 'sit']).parse(raw)),
  );
  const FloatingPointSchema = z.object({
    x: z.number().finite(),
    y: z.number().finite(),
  });
  const EndFloatingDragSchema = z
    .union([
      z.boolean(),
      z.object({
        commit: z.boolean().optional(),
        point: FloatingPointSchema.optional(),
        visualOffset: FloatingPointSchema.optional(),
      }),
    ])
    .optional();

  ipcMain.handle('orbit:floating:startDrag', (_e, raw) => {
    const point = FloatingPointSchema.optional().parse(raw);
    windowManager.startFloatingBallDrag(point);
  });
  ipcMain.handle('orbit:floating:dragMove', (_e, raw) => {
    const point = FloatingPointSchema.optional().parse(raw);
    windowManager.dragFloatingBall(point);
  });
  ipcMain.handle('orbit:floating:endDrag', (_e, raw) => {
    const parsed = EndFloatingDragSchema.parse(raw);
    if (typeof parsed === 'boolean') {
      windowManager.endFloatingBallDrag(parsed);
    } else {
      windowManager.endFloatingBallDrag(parsed?.commit ?? true, parsed?.point, parsed?.visualOffset);
    }
  });
  ipcMain.handle('orbit:floating:moveTo', (_e, raw) => {
    const pos = z.object({ x: z.number(), y: z.number() }).parse(raw);
    windowManager.moveFloatingBall(pos.x, pos.y);
  });
  ipcMain.handle('orbit:floating:snapToEdge', (_e, raw) =>
    windowManager.snapFloatingBallToEdge(undefined, FloatingPointSchema.optional().parse(raw)),
  );
  const QuickPunchResultSchema = z.object({
    requestId: z.string().min(1).max(64),
    ok: z.boolean(),
    checkedIn: z.boolean().optional(),
    message: z.string().transform((message) => message.slice(0, 400)).optional(),
  });
  ipcMain.on('orbit:system:quickPunchResult', (event, raw) => {
    const mainWin = windowManager.getMainWindow();
    if (!mainWin || event.sender !== mainWin.webContents) return;
    const parsed = QuickPunchResultSchema.safeParse(raw);
    if (!parsed.success) return;
    settlePendingQuickPunch(parsed.data.requestId, {
      ok: parsed.data.ok,
      checkedIn: parsed.data.checkedIn,
      message: parsed.data.message,
    });
  });

  ipcMain.handle('orbit:floating:submitPunch', (_event, raw) => submitQuickPunch(FloatingPunchActionSchema.parse(raw)));
  ipcMain.handle('orbit:floating:openMain', () => {
    windowManager.setFloatingBallExpanded(false, { immediate: true });
    windowManager.showMainWindow();
  });

  // ── 工坊（小程序 + 小游戏容器）IPC ──
  ipcMain.handle('orbit:hub:listBuiltins', () => miniAppPackageManager.listBuiltins());
  ipcMain.handle('orbit:hub:listInstalled', () => miniAppPackageManager.listInstalled());
  ipcMain.handle('orbit:hub:getRuntimeSnapshot', () => miniAppContainerManager.getRuntimeSnapshot());

  ipcMain.handle('orbit:hub:prepare', (_e, raw) =>
    miniAppContainerManager.prepareRemoteBundle(HubLaunchSchema.parse(raw)));
  ipcMain.handle('orbit:hub:cancelLaunch', (_e, rawAppId) =>
    miniAppContainerManager.cancelLaunch(MiniAppIdSchema.parse(rawAppId)));
  ipcMain.handle('orbit:hub:launch', (_e, raw) =>
    miniAppContainerManager.launch(HubLaunchSchema.parse(raw)));

  ipcMain.handle('orbit:hub:launchLocalDir', (_e, raw) => {
    const payload = z
      .object({
        dirPath: z.string().min(1).max(1024),
        mode: MiniAppDisplayModeSchema.optional(),
      })
      .parse(raw);
    return miniAppContainerManager.launchLocalDir(payload);
  });

  ipcMain.handle('orbit:hub:launchDevUrl', (_e, raw) => {
    const payload = z
      .object({
        appId: MiniAppIdSchema,
        name: z.string().trim().min(1).max(48),
        url: z.string().url(),
        type: MiniAppTypeSchema.optional(),
        engine: MiniAppEngineSchema.optional(),
        mode: MiniAppDisplayModeSchema.optional(),
        crossOriginIsolated: z.boolean().optional(),
      })
      .parse(raw);
    return miniAppContainerManager.launchDevUrl(payload);
  });

  ipcMain.handle('orbit:hub:switchMode', (_e, raw) => {
    const payload = z
      .object({
        appId: MiniAppIdSchema,
        mode: MiniAppDisplayModeSchema,
      })
      .parse(raw);
    if (payload.mode === WorkspaceDisplayMode.Workspace) {
      windowManager.blog.deactivate();
    }
    return miniAppContainerManager.switchMode(payload.appId, payload.mode);
  });

  ipcMain.handle('orbit:hub:close', (_e, rawAppId) => {
    miniAppContainerManager.close(MiniAppIdSchema.parse(rawAppId));
  });

  ipcMain.handle('orbit:hub:reload', (_e, rawAppId) => {
    miniAppContainerManager.reload(MiniAppIdSchema.parse(rawAppId));
  });

  ipcMain.handle('orbit:hub:openDevTools', (_e, rawAppId) => {
    miniAppContainerManager.openDevTools(MiniAppIdSchema.parse(rawAppId));
  });

  ipcMain.handle('orbit:hub:toggleFullscreen', (_e, rawAppId) => {
    miniAppContainerManager.toggleFullscreen(MiniAppIdSchema.parse(rawAppId));
  });

  ipcMain.handle('orbit:hub:setSidepanelBounds', (_e, raw) => {
    const payload = z
      .object({
        bounds: MiniAppBoundsSchema,
        width: z.number().int().min(320).max(640).optional(),
      })
      .parse(raw);
    miniAppContainerManager.setSidepanelBounds(payload.bounds, payload.width);
  });

  ipcMain.handle('orbit:hub:setWorkspaceBounds', (_e, rawBounds) => {
    const bounds = MiniAppBoundsSchema.parse(rawBounds);
    if (bounds.width > 0 && bounds.height > 0) {
      windowManager.blog.deactivate();
    }
    miniAppContainerManager.setWorkspaceBounds(bounds);
  });

  ipcMain.handle('orbit:hub:dispatchRealtime', (_e, raw) => {
    const payload = z
      .object({
        appId: MiniAppIdSchema,
        roomId: z.string().nullable().optional(),
        event: z.string().min(1).max(128),
        payload: z.unknown().optional(),
        ts: z.number().optional(),
      })
      .parse(raw);
    miniAppContainerManager.dispatchRealtimeEvent(payload);
  });

  ipcMain.handle('orbit:hub:uninstall', async (_e, rawAppId) => {
    const appId = MiniAppIdSchema.parse(rawAppId);
    miniAppContainerManager.close(appId);
    await miniAppPackageManager.uninstall(appId, appId === 'orbit-floating-ball'
      ? () => miniAppContainerManager.reminders.invalidateApp(appId)
      : undefined);
  });

  ipcMain.handle('orbit:hub:clearCache', () => {
    miniAppContainerManager.destroyAll();
    return miniAppPackageManager.clearAllCache();
  });

  ipcMain.handle('orbit:hub:pickLocalDir', async () => {
    const win = windowManager.getMainWindow();
    const picked = win
      ? await dialog.showOpenDialog(win, {
          title: '选择包含 orbit.manifest.json 的应用目录',
          properties: ['openDirectory'],
        })
      : await dialog.showOpenDialog({
          title: '选择包含 orbit.manifest.json 的应用目录',
          properties: ['openDirectory'],
        });
    if (picked.canceled || !picked.filePaths[0]) {
      return { ok: false, cancelled: true };
    }
    try {
      const dirPath = picked.filePaths[0];
      const manifest = miniAppPackageManager.readLocalDirManifest(dirPath);
      return { ok: true, dirPath, manifest };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : '读取目录清单失败',
      };
    }
  });

  ipcMain.handle('orbit:hub:pickZipFile', async () => {
    const win = windowManager.getMainWindow();
    const picked = win
      ? await dialog.showOpenDialog(win, {
          title: '选择工坊构建包（.zip / .lecapp）',
          properties: ['openFile'],
          filters: [{ name: '工坊构建包', extensions: ['zip', 'lecapp'] }],
        })
      : await dialog.showOpenDialog({
          title: '选择工坊构建包（.zip / .lecapp）',
          properties: ['openFile'],
          filters: [{ name: '工坊构建包', extensions: ['zip', 'lecapp'] }],
        });
    if (picked.canceled || !picked.filePaths[0]) {
      return { ok: false, cancelled: true };
    }
    try {
      const filePath = picked.filePaths[0];
      const { manifest, sizeBytes } = miniAppPackageManager.inspectLocalZipFile(filePath);
      return {
        ok: true,
        filePath,
        fileName: path.basename(filePath),
        sizeBytes,
        manifest,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : '校验构建包失败',
      };
    }
  });

  ipcMain.handle('orbit:hub:readZipFileBase64', (_e, rawFilePath) => {
    const filePath = z.string().min(1).max(1024).parse(rawFilePath);
    const { sizeBytes } = miniAppPackageManager.inspectLocalZipFile(filePath);
    const buf = fs.readFileSync(filePath);
    return {
      base64: buf.toString('base64'),
      fileName: path.basename(filePath),
      sizeBytes,
    };
  });

  ipcMain.handle('orbit:hub:getAppPref', (_e, rawAppId) =>
    localDb.getAppPref(currentScopeKey(), MiniAppIdSchema.parse(rawAppId)),
  );

  ipcMain.handle('orbit:hub:setAppPref', (_e, raw) => {
    const payload = z
      .object({
        appId: MiniAppIdSchema,
        patch: z.object({
          preferredMode: MiniAppDisplayModeSchema.optional(),
          sidepanelWidth: z.number().int().min(320).max(640).optional(),
          pinned: z.boolean().optional(),
          grantedScopes: z.array(MiniAppPermissionScopeSchema).optional(),
          lastOpenedAt: z.number().int().min(0).optional(),
        }),
      })
      .parse(raw);
    return localDb.setAppPref(currentScopeKey(), payload.appId, payload.patch);
  });

  ipcMain.handle('orbit:hub:listAppPrefs', () => localDb.listAppPrefs(currentScopeKey()));
}

app.on('open-url', (event, url) => {
  event.preventDefault();
  handleProtocolUrl(url);
});

app.on('second-instance', (_event, argv) => {
  const protocolArg = argv.find((arg) => arg.startsWith(`${PROTOCOL_SCHEME}://`));
  if (protocolArg) {
    handleProtocolUrl(protocolArg);
    return;
  }
  windowManager?.showMainWindow();
});

let cleanedUp = false;
function cleanupBeforeQuit(): void {
  if (cleanedUp) return;
  cleanedUp = true;
  const safe = (fn: () => void) => {
    try {
      fn();
    } catch {
      // 退出阶段忽略单步清理异常，避免 Electron 弹出未捕获异常框
    }
  };
  safe(() => clearAllPendingQuickPunch());
  safe(() => windowManager?.markQuitting());
  safe(() => windowManager?.blog.destroy());
  safe(() => swpuScheduleImporter?.destroy());
  safe(() => miniAppContainerManager?.reminders.stop());
  safe(() => miniAppContainerManager?.destroyAll());
  safe(() => windowManager?.destroyFloatingBallWindow());
  safe(() => updater?.stopAutoCheck());
  safe(() => ipcMain.off('orbit:capsule:updated', capsuleUpdated));
  safe(() => ipcMain.off('orbit:capsule:networkRestored', networkRestored));
  safe(() => powerMonitor.off('suspend', suspendCapsules));
  safe(() => powerMonitor.off('resume', resumeCapsules));
  safe(() => capsuleRegistry?.dispose());
  safe(() => localDocHost?.stop());
  safe(() => authService?.dispose());
  for (const bindings of shortcutBindings.values()) {
    for (const binding of Object.values(bindings)) safe(() => binding.replace(''));
  }
  safe(() => trayManager?.dispose());
  safe(() => localDb?.close());
}

app.on('before-quit', () => {
  cleanupBeforeQuit();
});

app.on('activate', () => {
  windowManager?.showMainWindow();
});

/** 本次会话中已由用户显式确认允许的教务非认证域名+证书指纹例外集合（登出/切号时自动清空）。 */
const approvedSwpuTlsCerts = new Set<string>();
/** 同 host+证书指纹的并发弹窗去重表，避免子资源并发触发证书错误时出现弹窗风暴。 */
const pendingSwpuTlsPrompts = new Map<string, Promise<boolean>>();
const SWPU_AUTH_HOST_RE = /^(?:sso|auth|ids|cas|login|vpn|webvpn)(?:[-.].*)?\.swpu\.edu\.cn$/i;

// 严禁对统一身份认证域及 WebVPN 入口域（sso/vpn/webvpn.swpu.edu.cn 等）放行 TLS 证书错误；其余校内教务子域需按证书指纹显式确认
app.on('certificate-error', (event, wc, url, error, cert, callback) => {
  try {
    const host = new URL(url).hostname.toLowerCase();
    const isSwpuSubdomain = host === 'swpu.edu.cn' || host.endsWith('.swpu.edu.cn');
    if (swpuScheduleImporter?.ownsWebContents(wc) && isSwpuSubdomain) {
      if (SWPU_AUTH_HOST_RE.test(host)) {
        console.warn(`[orbit:tls] 拒绝放行认证/VPN 域名证书错误: host=${host} error=${error}`);
        callback(false);
        return;
      }
      const fingerprint = String(cert?.fingerprint ?? '').trim();
      const certKey = fingerprint ? `${host}::${fingerprint}` : '';
      if (certKey && approvedSwpuTlsCerts.has(certKey)) {
        event.preventDefault();
        callback(true);
        return;
      }
      event.preventDefault();
      const promptKey = certKey || `${host}::${error}`;
      let promptPromise = pendingSwpuTlsPrompts.get(promptKey);
      if (!promptPromise) {
        const ownerWin = BrowserWindow.fromWebContents(wc) ?? windowManager?.getMainWindow();
        const promptOpts: Electron.MessageBoxOptions = {
          type: 'warning',
          title: '教务站点证书校验异常',
          message: `目标教务站点 ${host} 的 HTTPS 证书未通过系统校验（${error}）。`,
          detail: `证书主体：${cert?.subjectName || '未知'}\n签发方：${cert?.issuerName || '未知'}\n指纹：${fingerprint || '未知'}\n若你在公共 Wi-Fi 下看到此提示，可能存在中间人劫持风险，建议取消连接。`,
          buttons: ['取消连接（推荐）', '仅本次信任并继续'],
          defaultId: 0,
          cancelId: 0,
        };
        const ask = ownerWin
          ? dialog.showMessageBox(ownerWin, promptOpts)
          : dialog.showMessageBox(promptOpts);
        promptPromise = ask
          .then((res) => {
            const approved = res.response === 1;
            if (approved && certKey) {
              approvedSwpuTlsCerts.add(certKey);
            }
            return approved;
          })
          .catch(() => false)
          .finally(() => {
            pendingSwpuTlsPrompts.delete(promptKey);
          });
        pendingSwpuTlsPrompts.set(promptKey, promptPromise);
      }
      void promptPromise.then((approved) => callback(approved));
      return;
    }
  } catch {
    // 忽略非法 URL
  }
  callback(false);
});

app.whenReady().then(async () => {
  if (!gotLock) return;
  // macOS Dock 图标与原生应用菜单栏（保证 Dock 图标常驻、Cmd+Tab 可见、聚焦窗口时左上角显示 Orbit）
  if (process.platform === 'darwin') {
    if (app.dock) {
      const dockIconPath = resolveAppIconPath('dock-icon.png') ?? resolveAppIconPath('icon.png');
      if (dockIconPath) {
        const dockImage = nativeImage.createFromPath(dockIconPath);
        if (!dockImage.isEmpty()) {
          app.dock.setIcon(dockImage);
        }
      }
      void app.dock.show();
    }
    const macMenu = Menu.buildFromTemplate([
      {
        label: 'Orbit',
        submenu: [
          { role: 'about', label: '关于 Orbit' },
          { type: 'separator' },
          { role: 'services', label: '服务' },
          { type: 'separator' },
          { role: 'hide', label: '隐藏 Orbit' },
          { role: 'hideOthers', label: '隐藏其他' },
          { role: 'unhide', label: '全部显示' },
          { type: 'separator' },
          {
            label: '退出 Orbit',
            accelerator: 'Command+Q',
            click: () => {
              windowManager?.markQuitting();
              app.quit();
            },
          },
        ],
      },
      {
        label: '编辑',
        submenu: [
          { role: 'undo', label: '撤销' },
          { role: 'redo', label: '重做' },
          { type: 'separator' },
          { role: 'cut', label: '剪切' },
          { role: 'copy', label: '复制' },
          { role: 'paste', label: '粘贴' },
          { role: 'selectAll', label: '全选' },
        ],
      },
      {
        label: '视图',
        submenu: [
          { role: 'reload', label: '重新加载' },
          { role: 'forceReload', label: '强制重新加载' },
          { type: 'separator' },
          { role: 'resetZoom', label: '实际大小' },
          { role: 'zoomIn', label: '放大' },
          { role: 'zoomOut', label: '缩小' },
          { type: 'separator' },
          { role: 'togglefullscreen', label: '进入全屏幕' },
        ],
      },
      {
        label: '窗口',
        submenu: [
          { role: 'minimize', label: '最小化' },
          { role: 'zoom', label: '缩放' },
          { type: 'separator' },
          { role: 'front', label: '前置全部窗口' },
          { role: 'close', label: '关闭窗口' },
        ],
      },
    ]);
    Menu.setApplicationMenu(macMenu);
  }

  // 博客 API 只向主渲染进程开放配置的源。外部博客视图使用独立 session。
  const isDevRenderer = !app.isPackaged && Boolean(process.env.ELECTRON_RENDERER_URL);
  const blogApiOrigin = new URL(getOrbitEndpoints().blogApiBase).origin;
  const cspHeader = isDevRenderer
    ? `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https://sso.lecspace.top https://punch.lecspace.top https://doc.lecspace.top https://orbit.lecspace.top wss://orbit.lecspace.top ${blogApiOrigin} http://localhost:* ws://localhost:* http://127.0.0.1:* ws://127.0.0.1:*;`
    : `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https://sso.lecspace.top https://punch.lecspace.top https://doc.lecspace.top https://orbit.lecspace.top wss://orbit.lecspace.top ${blogApiOrigin};`;
  protocol.handle('orbit-pet', (request) =>
    petAssetResponse(request.url, windowManager, request.headers.get('origin')),
  );
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (details.url.startsWith('orbit-pet:')) return callback({});
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [windowManager?.isDesktopPetRenderer(details.webContentsId)
          ? cspHeader + " frame-src 'self' orbit-pet:;" : cspHeader],
      },
    });
  });

  const userDataDir = app.getPath('userData');
  configStore = new ConfigStore(userDataDir);
  secretStore = new SecretStore(userDataDir);
  authService = new AuthService(
    secretStore,
    configStore,
    new DeviceSessionStore(userDataDir),
    () => windowManager.resetDocSession(),
  );
  const sharedAuthSession = authService.getSharedSession();
  if (!sharedAuthSession.isPersistent()) {
    // Older versions may still have LecSSO/Doc cookies in the formerly shared partition.
    await session.fromPartition(ORBIT_SHARED_PARTITION).clearStorageData({ storages: ['cookies'] })
      .catch(() => console.warn('[orbit:auth] 无法清理旧共享分区的认证 Cookie'));
  }
  localDb = new LocalDB(userDataDir);
  localDocHost = new LocalDocHost({ getSession: () => sharedAuthSession, capsuleOnly: app.isPackaged });
  if (app.isPackaged) {
    capsuleRegistry = new CapsuleRegistry({
      environment: 'production', persistence: localDb, userData: userDataDir,
      resources: process.resourcesPath, orbitVersion: app.getVersion(), online: () => net.isOnline(),
    });
    capsuleRegistry.register(lecDocChannelConfig);
    powerMonitor.on('suspend', suspendCapsules);
    powerMonitor.on('resume', resumeCapsules);
  }
  const docCapsule = capsuleRegistry?.get(lecDocChannelConfig.channel);
  await localDocHost.start().catch(() => console.warn('云文档本地服务启动失败，请稍后重试'));
  updater = new OrbitUpdater({
    onBeforeInstall: () => {
      cleanupBeforeQuit();
    },
  });

  // electron-vite 输出结构：out/main/index.js、out/preload/index.js、out/preload/docPreload.js、out/preload/miniAppPreload.js、out/renderer/index.html
  const preloadPath = path.join(__dirname, '../preload/index.js');
  const docPreloadPath = path.join(__dirname, '../preload/docPreload.js');
  const miniAppPreloadPath = path.join(__dirname, '../preload/miniAppPreload.js');
  const htmlPath = path.join(__dirname, '../renderer/index.html');
  const appIconPath = resolveAppIconPath('icon.png');
  const builtinSeedDirs = [
    process.resourcesPath ? path.join(process.resourcesPath, 'seed-apps') : '',
    path.resolve(__dirname, '../../resources/seed-apps'),
    path.resolve(app.getAppPath(), 'resources/seed-apps'),
  ].filter(Boolean);
  miniAppPackageManager = new MiniAppPackageManager(userDataDir, localDb, builtinSeedDirs);

  windowManager = new WindowManager(
    configStore,
    localDb,
    currentScopeKey,
    () => authService.getState().authenticated,
    preloadPath,
    docPreloadPath,
    localDocHost,
    {
      devUrl: app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL,
      htmlPath,
      iconPath: appIconPath,
    },
    async (challengeId) => {
      try {
        await authService.submitApproveDecision(challengeId, 'approve');
        return true;
      } catch (err) {
        console.error('[orbit:main] silent approveInternalDocSignIn failed:', err);
        return false;
      }
    },
    {
      getSharedSession: () => sharedAuthSession,
      canAutoBridgeDocSignIn: () => authService.canAutoBridgeDocSignIn(),
    },
    userDataDir,
    docCapsule?.manager,
    docCapsule?.health,
    (state) => miniAppContainerManager?.broadcastFloatingState(state),
  );
  capsuleRegistry?.start();

  trayManager = new TrayManager({
    onShowMain: () => windowManager.showMainWindow(),
    onQuickPunch: () => sendToMainWindow('orbit:system:quickPunch'),
    onToggleFloatingBall: () => {
      const next = configStore.update({
        floatingBallEnabled: !configStore.get().floatingBallEnabled,
      });
      windowManager.syncFloatingBallEnabled(next.floatingBallEnabled);
      trayManager.setFloatingBallEnabled(next.floatingBallEnabled);
    },
    onQuit: () => {
      windowManager.markQuitting();
      app.quit();
    },
  });

  miniAppContainerManager = new MiniAppContainerManager({
    packageManager: miniAppPackageManager,
    localDb,
    getScopeKey: currentScopeKey,
    getAuthState: () => authService.getState(),
    getOrbitApiToken: () => authService.getApiToken('orbit'),
    getMainWindow: () => windowManager.getMainWindow(),
    getFloatingState: () => windowManager.getFloatingState(),
    submitPunch: submitQuickPunch,
    showMainWindow: () => windowManager.showMainWindow(),
    mainPreloadPath: preloadPath,
    miniAppPreloadPath,
    notifyPetWalletChanged: () => windowManager.notifyPetWalletChanged(),
    rendererEntry: {
      devUrl: app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL,
      htmlPath,
      iconPath: appIconPath,
    },
    onToastRequested: (payload) => {
      sendToMainWindow('orbit:hub:toastRequested', payload);
    },
  });
  miniAppContainerManager.registerSdkIpcHandlers();
  miniAppContainerManager.reminders.start();
  miniAppContainerManager.onRuntimeChanged((snapshot) => {
    windowManager.setOfficialBallActive(snapshot.apps.some(item =>
      item.appId === 'orbit-floating-ball' && item.mode === 'overlay' && !item.loading && !item.error));
    sendToMainWindow('orbit:hub:runtimeChanged', snapshot);
  });

  swpuScheduleImporter = new SwpuScheduleImporter(
    () => windowManager.getMainWindow(),
    (state) => {
      sendToMainWindow('orbit:schedule:importStateChanged', state);
    },
  );

  registerIpcHandlers();

  let lastAuth = authService.getState();
  authService.onStateChanged((state) => {
    const identityChanged = lastAuth.authenticated !== state.authenticated ||
      lastAuth.profile?.subject !== state.profile?.subject;
    if (!state.authenticated || (lastAuth.authenticated && identityChanged)) {
      approvedSwpuTlsCerts.clear();
      void swpuScheduleImporter?.resetForSignOut();
    }
    windowManager.onAuthSessionUpdated(state.authenticated);
    if (identityChanged) {
      miniAppContainerManager.closeOverlays();
      windowManager.resetDesktopPetSession();
      const summary = windowManager.resetFloatingPunchSummary(state.authenticated, lastAuth.authenticated);
      trayManager.updatePunchSummary(summary);
      clearAllPendingQuickPunch('登录状态已变更，请确认当前账号。');
    }
    lastAuth = state;
    sendToMainWindow('orbit:auth:stateChanged', state);
  });
  windowManager.onDocStateChanged((state) => {
    sendToMainWindow('orbit:doc:stateChanged', state);
  });
  updater.onStateChanged((state) => {
    sendToMainWindow('orbit:system:updateState', state);
  });

  const initialCfg = configStore.get();
  windowManager.syncTheme(initialCfg.theme);
  miniAppContainerManager.syncTheme(initialCfg.theme);
  nativeTheme.on('updated', () => {
    miniAppContainerManager?.syncTheme(configStore.get().theme);
  });
  windowManager.createMainWindow();
  // 任意主窗口重新聚焦时节流复查更新（15 分钟内不重复请求），避免常驻托盘或重建窗口后错过发版
  app.on('browser-window-focus', () => {
    void updater?.checkIfStale(15 * 60 * 1000);
  });
  trayManager.init(appIconPath);
  for (const [action, bindings] of shortcutBindings) {
    bindings.primary.restore(initialCfg.globalShortcuts[action] ?? '');
    bindings.alternate.restore(initialCfg.globalShortcuts.alternate?.[action] ?? '');
  }
  trayManager.setFloatingBallEnabled(initialCfg.floatingBallEnabled);
  windowManager.syncDesktopPetVisibility();
  windowManager.syncFloatingBallEnabled(initialCfg.floatingBallEnabled);
  windowManager.startHealthReminderTimer();
  updater.startAutoCheck();
  await authService.restoreSession();
});
