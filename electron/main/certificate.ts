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
import { state } from './state';

const SWPU_AUTH_HOST_RE = /^(?:sso|auth|ids|cas|login|vpn|webvpn)(?:[-.].*)?\.swpu\.edu\.cn$/i;

export function registerCertificateErrorHandler(): void {
app.on('certificate-error', (event, wc, url, error, cert, callback) => {
  try {
    const host = new URL(url).hostname.toLowerCase();
    const isSwpuSubdomain = host === 'swpu.edu.cn' || host.endsWith('.swpu.edu.cn');
    if (state.swpuScheduleImporter?.ownsWebContents(wc) && isSwpuSubdomain) {
      if (SWPU_AUTH_HOST_RE.test(host)) {
        console.warn(`[orbit:tls] 拒绝放行认证/VPN 域名证书错误: host=${host} error=${error}`);
        callback(false);
        return;
      }
      const fingerprint = String(cert?.fingerprint ?? '').trim();
      const certKey = fingerprint ? `${host}::${fingerprint}` : '';
      if (certKey && state.approvedSwpuTlsCerts.has(certKey)) {
        event.preventDefault();
        callback(true);
        return;
      }
      event.preventDefault();
      const promptKey = certKey || `${host}::${error}`;
      let promptPromise = state.pendingSwpuTlsPrompts.get(promptKey);
      if (!promptPromise) {
        const ownerWin = BrowserWindow.fromWebContents(wc) ?? state.windowManager?.getMainWindow();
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
              state.approvedSwpuTlsCerts.add(certKey);
            }
            return approved;
          })
          .catch(() => false)
          .finally(() => {
            state.pendingSwpuTlsPrompts.delete(promptKey);
          });
        state.pendingSwpuTlsPrompts.set(promptKey, promptPromise);
      }
      void promptPromise.then((approved) => callback(approved));
      return;
    }
  } catch {
    // 忽略非法 URL
  }
  callback(false);
});

}
