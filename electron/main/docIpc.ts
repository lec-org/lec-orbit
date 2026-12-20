import { CalendarSubscriptionSource } from '../../src/shared/business-enums';
import { WorkspaceDisplayMode } from '../../src/shared/business-enums';
/** Orbit（伴程）Electron 主进程入口：单实例锁、协议注册、三层存储、窗口管理与 IPC 编排。 */
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, protocol, session, shell, systemPreferences } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { petAssetResponse } from '../pet/petProtocol';
import { DesktopPetMessageSchema, OrbitPetPackManifestSchema } from '../../src/shared/pet';
import { FloatingPositionSchema } from '../../src/shared/ipc';
import { z } from 'zod';
import { CapsuleUpdateHintSchema } from '../../src/shared/capsule';
import { parseBlogUrl } from '../../src/shared/blogUrl';
import { getOrbitEndpoints } from '../../src/shared/env';
import { GlobalShortcutActionSchema, normalizeShortcut, type GlobalShortcutAction } from '../../src/shared/shortcuts';
import { GlobalShortcutBinding } from '../globalShortcutBinding';
import { ShortcutUnavailableError } from '../shortcutKeyState';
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
} from '../../src/shared/ipc';
import {
  HubLaunchSchema,
  MiniAppBoundsSchema,
  MiniAppDisplayModeSchema,
  MiniAppEngineSchema,
  MiniAppIdSchema,
  MiniAppPermissionScopeSchema,
  MiniAppTypeSchema,
} from '../../src/shared/miniapp';
import {
  ImportIcsFileInputSchema,
  SaveCalendarCategoryInputSchema,
  SaveCalendarSubscriptionInputSchema,
  UpsertCalendarEventInputSchema,
  UpsertCalendarTaskInputSchema,
} from '../../src/shared/calendar';
import {
  fetchIcsSubscription,
  pickAndParseLocalIcsFile,
  syncCnHolidaysData,
} from '../schedule/calendarSync';
import {
  ApplySwpuImportInputSchema,
  CreateScheduleInputSchema,
  OrbitSharePackageSchema,
  SaveTimetableInputSchema,
  UpdateScheduleInputSchema,
  UpsertCourseInputSchema,
  buildOrbitSharePackage,
  generateScheduleIcs,
} from '../../src/shared/schedule';
import { AuthService, ORBIT_SHARED_PARTITION } from '../auth/authService';
import { parseOrbitProtocolUrl } from '../auth/protocol';
import { resolveAutoLaunch } from '../autoLaunch';
import { CapsuleRegistry } from '../capsules/capsuleRegistry';
import { lecDocChannelConfig } from '../capsules/capsuleSeed';
import { LocalDocHost } from '../doc/localDocHost';
import {
  MiniAppContainerManager,
  registerMiniAppProtocolScheme,
} from '../miniapp/containerManager';
import { MiniAppPackageManager } from '../miniapp/packageManager';
import { requestMacLocationPermission, scanNearbyWifi } from '../network/wifiScanner';
import { SwpuScheduleImporter } from '../schedule/swpuImporter';
import { ConfigStore } from '../storage/configStore';
import { DeviceSessionStore } from '../storage/deviceSessionStore';
import { LocalDB } from '../storage/localDb';
import { SecretStore } from '../storage/secretStore';
import { TrayManager } from '../tray/trayManager';
import { OrbitUpdater } from '../updater/releaseUpdater';
import { safeSendToWindow } from '../windows/safeSend';
import { bindNativeCommandPalette } from '../windows/commandPalette';
import { WindowManager } from '../windows/windowManager';
import { currentScopeKey, restoreCommandSourceFocus, sendToMainWindow, state } from './state';

export function registerDocIpcHandlers(): void {
  const handle = (channel: string, listener: (raw: unknown) => unknown) => {
    ipcMain.handle(`orbit:doc:${channel}`, (event, raw) => {
      if (!state.windowManager.acceptsMainFrame(event)) throw new Error('云文档控制仅供主窗口使用');
      return listener(raw);
    });
  };
  handle('activate', (raw) => {
    const payload = z.object({ bounds: DocBoundsSchema, url: z.string().url().optional() }).parse(raw);
    return state.windowManager.activateDoc(payload.bounds, payload.url);
  });
  handle('deactivate', () => state.windowManager.deactivateDoc());
  handle('setBounds', (raw) =>
    state.windowManager.setDocBounds(DocBoundsSchema.parse(raw)),
  );
  handle('setOverlayVisible', (raw) => {
    const visible = z.boolean().parse(raw);
    state.windowManager.setOverlayVisible(visible);
    state.miniAppContainerManager?.setOverlayVisible(visible);
    if (!visible) restoreCommandSourceFocus();
  });
  handle('navigate', (raw) =>
    state.windowManager.navigateDoc(z.string().url().parse(raw)),
  );
  handle('goBack', () => state.windowManager.docGoBack());
  handle('goForward', () => state.windowManager.docGoForward());
  handle('checkCapsuleUpdate', () => state.windowManager.checkCapsuleUpdate());
  handle('reload', () => state.windowManager.docReload());
  handle('openExternal', () => state.windowManager.openDocExternal());
  handle('getState', () => state.windowManager.getDocState());
  handle('listRecents', (rawQuery) =>
    state.localDb.listDocRecents(currentScopeKey(), z.string().optional().parse(rawQuery)),
  );

  // 所有新旧桥接事件共用同一入口，过期视图和非本地主框架均静默丢弃。
  const onBridge = (channel: string, listener: (raw: unknown) => void) => {
    ipcMain.on(`orbit:doc-bridge:${channel}`, (event, raw, boot) => {
      if (state.windowManager.acceptsDocBridge(event, boot, raw)) listener(raw);
    });
  };
  const bootReport = z.object({ attemptId: z.string().min(1).max(128), reason: z.string().max(1024).optional() });
  for (const name of ['ready', 'bootFailed']) {
    onBridge(name, (raw) => {
      const report = bootReport.safeParse(raw);
      if (report.success) state.windowManager.reportDocBoot(report.data.attemptId, name === 'ready', report.data.reason);
    });
  }
  onBridge('confirmReload', (raw) => {
    const reply = z.object({ requestId: z.string().uuid(), safe: z.boolean() }).safeParse(raw);
    if (reply.success) state.windowManager.confirmDocReload(reply.data.requestId, reply.data.safe);
  });
  onBridge('editorState', (raw) => {
    const parsed = z.object({
      dirty: z.boolean(), pendingChanges: z.number().int().nonnegative(), pendingUploads: z.number().int().nonnegative(),
      composing: z.boolean(), pendingForm: z.boolean(), drawing: z.boolean(),
    }).safeParse(raw);
    if (parsed.success) state.windowManager.reportDocEditorState(Object.values(parsed.data).some(Boolean));
  });
  onBridge('overlayChange', (raw) => {
    if (typeof raw === 'boolean') state.windowManager.reportDocOverlay(raw);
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
      state.windowManager.updateDocPageContext(parsed.data);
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

