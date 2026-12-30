import { MiniAppInstallStage, MiniAppKind } from '../../../src/shared/business-enums';
import type { TrayPunchSummary, QuickPunchRequest, FloatingPunchResult } from '../../../src/shared/ipc';
import { checkOverlayVersion, verifyOverlayRelease } from '../../extensions/overlayRelease';
import { MiniAppReminderScheduler } from '../../reminders/miniAppReminderScheduler';
import type { OverlaySurfaceFactory } from '../overlaySurface';
import { WorkspaceDisplayMode } from '../../../src/shared/business-enums';
import type { ExtensionDescriptor } from '../../../src/shared/extension';
import {
  deriveRuntimeExtensionDescriptor,
  extensionPolicySupportsScope,
  hasExtensionSurface,
  isOverlayExtensionPolicyEligible,
} from '../../extensions/runtime';
import {
  installPetHostPartitionProtocol,
  petHostDocumentCspExtension,
} from '../../extensions/petHost';
/**
 * Orbit 工坊三态无损容器管理器（MiniAppContainerManager）：
 * - 独立会话分区：每个应用运行在 `persist:orbit-app-<appId>`，绝不共享 Orbit 主认证 Cookie
 * - 引擎级协议宿主：`orbit-app://<appId>/...` 自动处理 Unity `.br/.gz`、Godot 4 `SharedArrayBuffer` (COOP/COEP) 与 Cocos WebGL
 * - 三态无损切换：`sidepanel`（右侧伴随栏）↔ `workspace`（主区全幅）↔ `standalone`（独立窗口）
 *   基于 Electron 40 `WebContentsView` 跨窗迁宿（removeChildView -> addChildView），切换时零刷新、零进度丢失
 * - 基于 `event.sender.id` 的强隔离 SDK IPC 路由（防跨应用伪造 appId）
 */
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Notification,
  nativeTheme,
  protocol,
  session,
  shell,
  WebContentsView,
  type MessageBoxOptions,
} from 'electron';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { getOrbitEndpoints } from '../../../src/shared/env';
import type { AuthState, ThemePreference } from '../../../src/shared/ipc';
import {
  MINIAPP_ECONOMY_LIMITS,
  MINIAPP_INSTALL_CANCELLED_MESSAGE,
  MiniAppDisplayModeSchema,
  MiniAppSpendInputSchema,
  MiniAppTipInputSchema,
  MiniAppWagerCreateInputSchema,
  OrbitAppManifestSchema,
  type InstalledMiniAppRecord,
  type MiniAppBounds,
  type MiniAppDisplayMode,
  type MiniAppInstallProgress,
  type MiniAppLaunchDevUrlInput,
  type MiniAppLaunchInput,
  type MiniAppLaunchLocalDirInput,
  type MiniAppLaunchRoomContext,
  type MiniAppLaunchSource,
  type MiniAppRuntimeSnapshot,
  type OrbitAppManifest,
  type RunningMiniAppState,
} from '../../../src/shared/miniapp';
import type { LocalDB } from '../../storage/localDb';
import { safeSendToWindow } from '../../windows/safeSend';
import type { MiniAppPackageManager } from '../packageManager';
import {
  buildContainerSecurityHeaders,
  resolveAssetHeaders,
  resolveSafeBundleFile,
} from '../protocolHeaders';

import { MINIAPP_PROTOCOL_SCHEME, STANDALONE_HEADER_HEIGHT, registerMiniAppProtocolScheme, overlayPartition, ActiveProtocolTarget, RunningMiniAppInstance, ContainerManagerDeps, isLocalhostDevUrl, ContainerHost } from './types';

export const launchRepo = {
  async cloudKvGet(this: ContainerHost, appId: string, key: string): Promise<{ ok: boolean; value: unknown }> {
    try {
      const token = await this.deps.getOrbitApiToken();
      if (!token) return { ok: false, value: null };
      const base = getOrbitEndpoints().orbitApiBase;
      const resp = await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(appId)}/kv/${encodeURIComponent(key)}`,
        { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
      );
      if (resp.status === 404) return { ok: true, value: null };
      if (!resp.ok) return { ok: false, value: null };
      const data = (await resp.json()) as { value?: unknown };
      return { ok: true, value: data.value ?? null };
    } catch {
      return { ok: false, value: null };
    }
  },

  async cloudKvSet(this: ContainerHost, appId: string, key: string, value: unknown): Promise<void> {
    try {
      const token = await this.deps.getOrbitApiToken();
      if (!token) return;
      const base = getOrbitEndpoints().orbitApiBase;
      await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(appId)}/kv/${encodeURIComponent(key)}`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ value }),
        },
      );
    } catch {
      // 离线静默降级为本地缓存
    }
  },

  async cloudKvDelete(this: ContainerHost, appId: string, key: string): Promise<void> {
    try {
      const token = await this.deps.getOrbitApiToken();
      if (!token) return;
      const base = getOrbitEndpoints().orbitApiBase;
      await fetch(
        `${base}/api/v1/apps/${encodeURIComponent(appId)}/kv/${encodeURIComponent(key)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        },
      );
    } catch {
      // 忽略离线异常
    }
  },

  async cloudKvKeys(this: ContainerHost, appId: string): Promise<string[] | null> {
    try {
      const token = await this.deps.getOrbitApiToken();
      if (!token) return null;
      const base = getOrbitEndpoints().orbitApiBase;
      const resp = await fetch(`${base}/api/v1/apps/${encodeURIComponent(appId)}/kv`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
      if (!resp.ok) return null;
      const data = (await resp.json()) as { keys?: string[] };
      return Array.isArray(data.keys) ? data.keys : [];
    } catch {
      return null;
    }
  },

  ensurePartitionProtocol(this: ContainerHost, appId: string, partition: string, descriptor: ExtensionDescriptor): Electron.Session {
    const ses = session.fromPartition(partition);
    if (!this.registeredSessions.has(partition)) {
      this.registeredSessions.add(partition);

      // 精细化硬件权限：允许小游戏锁鼠标与全屏，默认拒绝麦克风/摄像头/定位等敏感权限
      ses.setPermissionRequestHandler((_wc, permission, callback) => {
        const allowed = permission === 'pointerLock' || permission === 'fullscreen';
        callback(allowed);
      });

      installPetHostPartitionProtocol({
        session: ses,
        appId,
        descriptor,
        getInstance: id => this.instances.get(id),
        ownsOverlay: inst => this.ownsOverlay(inst),
        hasCapability: (inst, scope) => this.hasInstanceCapability(inst, scope),
      });
      ses.protocol.handle(MINIAPP_PROTOCOL_SCHEME, async (request) => {
        try {
          const url = new URL(request.url);
          if (url.hostname !== appId) {
            return new Response('Forbidden cross-app host', { status: 403 });
          }
          const target = this.protocolTargets.get(appId);
          if (!target) {
            return new Response('Mini-app bundle not mounted', { status: 404 });
          }
          const filePath = resolveSafeBundleFile(target.rootDir, url.pathname, target.manifest.entry);
          if (!filePath) {
            return new Response('Not Found', { status: 404 });
          }

          const assetHeaders = resolveAssetHeaders(filePath);
          const isDocument = assetHeaders.contentType.startsWith('text/html');
          const securityHeaders = buildContainerSecurityHeaders(target.manifest, { isDocument });
          const headers = new Headers(securityHeaders);
          const inst = this.instances.get(appId);
          const grantedScopes = inst && inst.grantScopeKey === this.deps.getScopeKey()
            ? this.deps.localDb.getAppPref(inst.grantScopeKey, appId).grantedScopes ?? []
            : [];
          const documentCspExtension = petHostDocumentCspExtension(descriptor, grantedScopes);
          if (isDocument && documentCspExtension) {
            headers.set('Content-Security-Policy', securityHeaders['Content-Security-Policy'] + documentCspExtension);
          }
          headers.set('Content-Type', assetHeaders.contentType);
          if (assetHeaders.contentEncoding) {
            headers.set('Content-Encoding', assetHeaders.contentEncoding);
          }
          headers.set('Cache-Control', 'no-cache');

          if (request.method === 'HEAD') {
            return new Response(null, { status: 200, headers });
          }

          const nodeStream = fs.createReadStream(filePath);
          const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream;
          return new Response(webStream, { status: 200, headers });
        } catch (err) {
          console.error(`[orbit:hub:protocol] failed for ${request.url}:`, err);
          return new Response('Internal Mini-App Protocol Error', { status: 500 });
        }
      });
    }
    return ses;
  },

  ensureDevCrossOriginHeaders(this: ContainerHost, partition: string, devOrigin: string, enabled: boolean): void {
    if (!enabled || this.devHeaderSessions.has(`${partition}::${devOrigin}`)) return;
    this.devHeaderSessions.add(`${partition}::${devOrigin}`);
    const ses = session.fromPartition(partition);
    ses.webRequest.onHeadersReceived({ urls: [`${devOrigin}/*`] }, (details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Cross-Origin-Opener-Policy': ['same-origin'],
          'Cross-Origin-Embedder-Policy': ['credentialless'],
        },
      });
    });
  },

  findByMode(this: ContainerHost, mode: MiniAppDisplayMode): RunningMiniAppInstance | undefined {
    for (const inst of this.instances.values()) {
      if (inst.mode === mode) return inst;
    }
    return undefined;
  },

  pickInitialMode(this: ContainerHost, manifest: OrbitAppManifest, requested?: MiniAppDisplayMode): MiniAppDisplayMode {
    const supported = manifest.window.supportedModes;
    if (requested && supported.includes(requested)) return requested;
    const pref = this.deps.localDb.getAppPref(this.deps.getScopeKey(), manifest.id);
    if (pref.preferredMode && supported.includes(pref.preferredMode)) {
      return pref.preferredMode;
    }
    return supported.includes(manifest.window.defaultMode)
      ? manifest.window.defaultMode
      : supported[0] ?? WorkspaceDisplayMode.Workspace;
  },

  async prepareRemoteBundle(this: ContainerHost, input: MiniAppLaunchInput): Promise<InstalledMiniAppRecord | null> {
    const { appId, remoteBundle } = input;
    if (!remoteBundle) return null;
    const install = Symbol(appId);
    const declaredOverlay = remoteBundle.manifest
      ? isOverlayExtensionPolicyEligible(deriveRuntimeExtensionDescriptor(remoteBundle.manifest, 'installed'))
      : false;
    if (declaredOverlay && remoteBundle.manifest) {
      checkOverlayVersion(app.getVersion(), remoteBundle.manifest.runtime?.minOrbitVersion);
      this.overlayInstalls.set(appId, install);
    }
    let installed: InstalledMiniAppRecord | null = null;
    try {
      installed = await this.deps.packageManager.ensureRemoteInstalled(
        {
          appId,
          version: remoteBundle.version,
          sourceType: remoteBundle.sourceType,
          bundleUrl: remoteBundle.bundleUrl,
          mirrorBundleUrl: remoteBundle.mirrorBundleUrl,
          bundleSha256: remoteBundle.bundleSha256,
          verifyOverlay: async (manifest, digest, signal) => {
            const overlay = isOverlayExtensionPolicyEligible(
              deriveRuntimeExtensionDescriptor(manifest, 'installed'),
            );
            if (!overlay) {
              if (declaredOverlay) throw new Error('应用清单与上架版本不一致');
              return;
            }
            this.overlayInstalls.set(appId, install);
            if (manifest.version !== remoteBundle.version) {
              throw new Error('应用清单与上架版本不一致');
            }
            checkOverlayVersion(app.getVersion(), manifest.runtime.minOrbitVersion);
            await verifyOverlayRelease(appId, digest, await this.deps.getOrbitApiToken(), signal);
          },
        },
        (progress) => this.reportInstallProgress(progress),
      );
      return installed;
    } finally {
      if (this.overlayInstalls.get(appId) === install) this.overlayInstalls.delete(appId);
      const manifest = installed?.manifest ?? remoteBundle.manifest;
      const reminderCapable = manifest
        ? extensionPolicySupportsScope(
            deriveRuntimeExtensionDescriptor(manifest, 'installed'),
            'reminders.schedule',
          )
        : false;
      if (reminderCapable) this.reminders.refresh();
    }
  },

  async cancelLaunch(this: ContainerHost, appId: string): Promise<boolean> {
    const check = this.overlayChecks.get(appId);
    check?.abort(new Error(MINIAPP_INSTALL_CANCELLED_MESSAGE));
    const cancelled = this.deps.packageManager.cancelInstall(appId);
    if (this.instances.get(appId)?.loading) {
      await this.close(appId);
      return true;
    }
    return !!check || cancelled;
  },

  reportInstallProgress(this: ContainerHost, progress: MiniAppInstallProgress): void {
    const { appId, stage } = progress;
    if (stage === MiniAppInstallStage.Done || stage === 'cancelled' || stage === 'error') {
      this.activeInstallProgress.delete(appId);
    } else {
      this.activeInstallProgress.set(appId, progress);
    }

    const mainWindow = this.deps.getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    safeSendToWindow(mainWindow, 'orbit:hub:installProgress', progress);

    const active = [...this.activeInstallProgress.values()];
    if (active.length === 0) {
      mainWindow.setProgressBar(-1);
    } else if (active.some((item) => item.stage === MiniAppInstallStage.Verifying || item.percent === null)) {
      mainWindow.setProgressBar(2, { mode: 'indeterminate' });
    } else {
      const total = active.reduce((sum, item) => sum + (item.percent ?? 0), 0);
      mainWindow.setProgressBar(total / active.length / 100);
    }
  },

  async launch(this: ContainerHost, input: MiniAppLaunchInput): Promise<RunningMiniAppState> {
    if (this.extensionKnownDisabled(input.appId)) throw new Error('扩展已停用');
    const scope = this.deps.getScopeKey();
    const overlaySession = this.overlaySession;
    let existing = this.instances.get(input.appId);
    if (existing?.overlayDispatch && (existing.view.webContents.isDestroyed() || existing.view.webContents.isCrashed())) {
      this.close(input.appId);
      existing = undefined;
    }
    const sameRunningVersion =
      existing &&
      (!input.remoteBundle ||
        existing.source === 'local-dir' ||
        existing.source === 'dev-url' ||
        (existing.manifest.version === input.remoteBundle.version &&
          (existing.source !== 'installed' ||
            (Boolean(existing.bundleSha256) &&
              existing.bundleSha256!.toLowerCase() === input.remoteBundle.bundleSha256.toLowerCase()))));
    if (existing && sameRunningVersion) {
      if (input.mode && input.mode !== existing.mode) {
        this.switchMode(existing.appId, input.mode);
      } else {
        this.focusInstance(existing);
      }
      // 热进房：容器已在运行同版本时无需刷新，直接把新房间上下文推入容器
      if (input.launchRoom) {
        existing.launchRoom = input.launchRoom;
        if (!existing.view.webContents.isDestroyed()) {
          existing.view.webContents.send('orbit:sdk:event:roomJoin', input.launchRoom);
        }
      }
      return this.toState(existing);
    }

    const builtin = this.deps.packageManager.findBuiltin(input.appId);
    if (builtin && !input.remoteBundle) {
      return this.mountBundle({
        manifest: builtin.manifest,
        rootDir: builtin.dirPath,
        source: 'builtin',
        requestedMode: input.mode,
        launchRoom: input.launchRoom,
      });
    }

    const installed = input.remoteBundle
      ? await this.prepareRemoteBundle(input)
      : this.deps.packageManager.getInstalled(input.appId);
    if (!installed) {
      throw new Error(`未找到已安装的应用：${input.appId}`);
    }
    let verifiedOverlay: OverlaySurfaceFactory | undefined;
    const descriptor = deriveRuntimeExtensionDescriptor(installed.manifest, 'installed');
    if (hasExtensionSurface(descriptor, WorkspaceDisplayMode.Overlay)) {
      checkOverlayVersion(app.getVersion(), installed.manifest.runtime.minOrbitVersion);
      if (input.appId !== installed.manifest.id) throw new Error('悬浮应用 ID 不匹配');
      if (overlaySession !== this.overlaySession || scope !== this.deps.getScopeKey()) {
        throw new Error(MINIAPP_INSTALL_CANCELLED_MESSAGE);
      }
      const check = new AbortController();
      this.overlayChecks.get(input.appId)?.abort(new Error(MINIAPP_INSTALL_CANCELLED_MESSAGE));
      this.overlayChecks.set(input.appId, check);
      try {
        await verifyOverlayRelease(input.appId, installed.sha256.toLowerCase(), await this.deps.getOrbitApiToken(), check.signal);
        verifiedOverlay = (await import('../overlaySurface')).createOverlaySurface;
        check.signal.throwIfAborted();
      } finally {
        if (this.overlayChecks.get(input.appId) === check) this.overlayChecks.delete(input.appId);
      }
      if (!this.currentUser() || overlaySession !== this.overlaySession || scope !== this.deps.getScopeKey() || this.deps.packageManager.getInstalled(input.appId)?.installDir !== installed.installDir) {
        throw new Error('账号或应用已变更，请重新打开');
      }
    }
    return this.mountBundle({
      verifiedOverlay,
      manifest: installed.manifest,
      rootDir: installed.installDir,
      source: 'installed',
      bundleSha256: installed.sha256.toLowerCase(),
      requestedMode: input.mode,
      iconUrl: input.remoteBundle?.iconUrl,
      launchRoom: input.launchRoom,
    });
  },

  async launchLocalDir(this: ContainerHost, input: MiniAppLaunchLocalDirInput): Promise<RunningMiniAppState> {
    const manifest = this.deps.packageManager.readLocalDirManifest(input.dirPath);
    if (this.extensionKnownDisabled(manifest.id)) throw new Error('扩展已停用');
    return this.mountBundle({
      manifest,
      rootDir: input.dirPath,
      source: 'local-dir',
      requestedMode: input.mode,
      localDir: input.dirPath,
    });
  },

  async launchDevUrl(this: ContainerHost, input: MiniAppLaunchDevUrlInput): Promise<RunningMiniAppState> {
    if (this.extensionKnownDisabled(input.appId)) throw new Error('扩展已停用');
    if (!isLocalhostDevUrl(input.url)) {
      throw new Error('开发热重载仅允许连接本机 localhost / 127.0.0.1 地址');
    }
    const manifest = OrbitAppManifestSchema.parse({
      schemaVersion: 1,
      id: input.appId,
      name: input.name,
      version: '0.0.0-dev',
      type: input.type ?? MiniAppKind.Miniapp,
      engine: input.engine ?? 'web',
      entry: 'index.html',
      description: `本地开发热重载 (${input.url})`,
      window: {
        defaultMode: input.mode ?? WorkspaceDisplayMode.Sidepanel,
        supportedModes: ['sidepanel', 'workspace', 'standalone'],
      },
      runtime: {
        crossOriginIsolated: Boolean(input.crossOriginIsolated),
      },
      permissions: {
        scopes: ['user.profile', 'storage.cloud', 'clipboard', 'cloud.functions', 'realtime.room'],
        networkDomains: [],
      },
    });
    return this.mountBundle({
      manifest,
      devUrl: input.url,
      source: 'dev-url',
      requestedMode: input.mode,
    });
  },

  evictConflictingHostSlot(this: ContainerHost, targetMode: MiniAppDisplayMode, incomingAppId: string): void {
    if (targetMode === WorkspaceDisplayMode.Standalone || targetMode === WorkspaceDisplayMode.Overlay) return;
    const conflict = this.findByMode(targetMode);
    if (conflict && conflict.appId !== incomingAppId) {
      this.close(conflict.appId);
    }
  },
};

export type LaunchRepo = typeof launchRepo;
