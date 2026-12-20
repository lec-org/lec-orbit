import type { DesktopPetMessageEvent, DesktopPetWindowState, ImportPetPackResult } from '../../src/shared/pet';
import { PetPackManager } from './petPackManager';
import { isAllowedPetFrameNavigation } from './petProtocol';
import {
  clampPetAnchorX, computePetStageBounds,
} from './desktopPetGeometry';
import { app, BrowserWindow, screen } from 'electron';
import type { ConfigStore } from '../storage/configStore';
import type { FloatingPoint } from '../windows/floatingBallGeometry';
import { getAliveWindow, safeSendToWindow } from '../windows/safeSend';

/** 内置脚本包和未迁移用户的兼容窗口。官方小程序使用独立的 Overlay 容器。 */
export class LegacyPetWindow {
  private isQuitting = false;
  private petManager?: PetPackManager;
  private petWindow: BrowserWindow | null = null;
  private petReady = false;
  private messagesReady = false;
  private petIgnoreMouse = false;
  private petCursorTimer?: ReturnType<typeof setInterval>;
  private petPeekVisible = false;
  private petPendingMessages: DesktopPetMessageEvent[] = [];

  constructor(
    private readonly configStore: ConfigStore,
    private readonly isAuthenticated: () => boolean,
    private readonly preloadPath: string,
    private readonly rendererEntry: { devUrl?: string; htmlPath: string },
    private readonly getMainWindow: () => BrowserWindow | null,
  ) {}

  dispose(): void {
    this.isQuitting = true;
    this.destroyPetWindow();
  }

  onThemeChange(): void {
    if (this.petManager || this.petWindow) this.emitDesktopPetState();
  }

  getPetWindow(): BrowserWindow | null {
    return getAliveWindow(this.petWindow);
  }

  getActivePetPackId(): string {
    return this.petPacks.getPackById(this.configStore.get().desktopPetPackId).id;
  }

  private get petPacks(): PetPackManager {
    return this.petManager ??= new PetPackManager(app.getPath('userData'));
  }

  listPetPacks() {
    return this.petPacks.listPacks();
  }

  getDesktopPetState(): DesktopPetWindowState {
    const cfg = this.configStore.get();
    return {
      scale: cfg.desktopPetScale,
      petTheme: cfg.desktopPetTheme,
      roamEnabled: cfg.desktopPetRoamEnabled,
      anchorX: cfg.desktopPetAnchorX,
      enabled: cfg.desktopPetEnabled,
      displayMode: cfg.desktopPetDisplayMode,
      pack: this.petPacks.getPackById(cfg.desktopPetPackId),
      theme: cfg.theme,
      visible: getAliveWindow(this.petWindow)?.isVisible() ?? false,
    };
  }

  emitDesktopPetState(): void {
    if (!this.getMainWindow() && !this.petWindow) return;
    const state = this.getDesktopPetState();
    safeSendToWindow(this.getMainWindow(), 'orbit:pet:stateChanged', state);
    safeSendToWindow(this.petWindow, 'orbit:pet:stateChanged', state);
  }

  selectPetPack(id: string): DesktopPetWindowState {
    this.configStore.update({ desktopPetPackId: this.petPacks.getPackById(id).id });
    this.emitDesktopPetState();
    return this.getDesktopPetState();
  }

  importPetPackFromPath(file: string): ImportPetPackResult {
    try {
      const pack = this.petPacks.importFromFile(file);
      this.emitDesktopPetState();
      return { ok: true, pack, message: pack.compatibilityNote };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  removePetPack(id: string): { ok: boolean; message?: string } {
    try {
      this.petPacks.removePack(id);
      if (this.configStore.get().desktopPetPackId === id) this.selectPetPack(id);
      else this.emitDesktopPetState();
      return { ok: true };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  isDesktopPetRenderer(id: number | undefined): boolean {
    return id !== undefined && getAliveWindow(this.petWindow)?.webContents.id === id;
  }

  resolvePetPackAsset(packId: string, relPath: string) {
    return this.petPacks.resolvePackAssetPath(packId, relPath);
  }

  savePetAnchorX(ratio: number): void {
    this.configStore.update({ desktopPetAnchorX: clampPetAnchorX(ratio) });
  }

  private syncDesktopPetCursorGaze(): void {
    clearInterval(this.petCursorTimer);
    this.petCursorTimer = undefined;
    const win = getAliveWindow(this.petWindow);
    if (this.isQuitting || !win?.isVisible() || win.isMinimized()) return;
    let previous: FloatingPoint | undefined;
    const poll = () => {
      if (win.isDestroyed()) return;
      const point = screen.getCursorScreenPoint();
      if (point.x === previous?.x && point.y === previous.y) return;
      previous = point;
      const { x, y, width, height } = win.getBounds();
      safeSendToWindow(win, 'orbit:pet:cursor', {
        screenX: point.x, screenY: point.y, winX: x, winY: y, winWidth: width, winHeight: height,
      });
    };
    poll();
    this.petCursorTimer = setInterval(poll, 1000 / 30);
  }

  ensurePetWindow(): void {
    if (this.isQuitting || getAliveWindow(this.petWindow)) return;
    const win = new BrowserWindow({
      ...computePetStageBounds(screen.getPrimaryDisplay().workArea),
      type: process.platform === 'win32' ? 'toolbar' : undefined,
      frame: false,
      transparent: true,
      hasShadow: false,
      roundedCorners: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      focusable: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: this.preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: true,
      },
    });
    this.petWindow = win;
    if (process.platform === 'win32') {
      win.on('focus', () => {
        if (typeof win.setSkipTaskbar === 'function') win.setSkipTaskbar(true);
      });
    }
    this.petReady = false;
    this.messagesReady = false;
    this.setPetIgnoreMouseEvents(true);
    const syncCursor = () => this.syncDesktopPetCursorGaze();
    win.on('show', syncCursor);
    win.on('hide', syncCursor);
    win.on('minimize', syncCursor);
    win.on('restore', syncCursor);
    const syncBounds = () => {
      if (win.isDestroyed()) return;
      const bounds = computePetStageBounds(screen.getPrimaryDisplay().workArea);
      const current = win.getBounds();
      if (current.x !== bounds.x || current.y !== bounds.y || current.width !== bounds.width || current.height !== bounds.height) {
        win.setBounds(bounds, false);
        syncCursor();
      }
    };
    screen.on('display-added', syncBounds);
    screen.on('display-removed', syncBounds);
    screen.on('display-metrics-changed', syncBounds);
    win.webContents.on('will-frame-navigate', (event) => {
      if (!event.isMainFrame && !isAllowedPetFrameNavigation(event.url, this.getActivePetPackId())) {
        event.preventDefault();
      }
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.once('ready-to-show', () => {
      if (this.petWindow !== win) return;
      this.petReady = true;
      this.syncDesktopPetVisibility();
      this.emitDesktopPetState();
      this.flushPendingMessages();
    });
    win.once('closed', () => {
      // 无论当前 petWindow 是否已被新窗口替换，都先解绑本窗口注册的 screen 监听器，防止监听器泄漏
      screen.off('display-added', syncBounds);
      screen.off('display-removed', syncBounds);
      screen.off('display-metrics-changed', syncBounds);
      if (this.petWindow !== win) return;
      this.petWindow = null;
      this.messagesReady = false;
      this.petReady = this.petIgnoreMouse = this.petPeekVisible = false;
      syncCursor();
      this.petPendingMessages = [];
    });
    const load = this.rendererEntry.devUrl
      ? win.loadURL(this.rendererEntry.devUrl + '#desktop-pet')
      : win.loadFile(this.rendererEntry.htmlPath, { hash: 'desktop-pet' });
    void load.catch(error => {
      console.error('桌宠窗口加载失败', error);
      if (this.petWindow === win) this.destroyPetWindow();
    });
  }

  // 切号后丢弃上一账号的气泡、待发消息和投喂状态，保留本机形象与显示偏好。
  resetDesktopPetSession(): void {
    this.destroyPetWindow();
    this.syncDesktopPetVisibility();
  }

  private destroyPetWindow(): void {
    clearInterval(this.petCursorTimer);
    this.petCursorTimer = undefined;
    this.petPendingMessages = [];
    this.petPeekVisible = false;
    getAliveWindow(this.petWindow)?.destroy();
  }

  private officialPetActive = false;

  setOfficialPetActive(active: boolean): void {
    if (this.officialPetActive === active) return;
    this.officialPetActive = active;
    this.syncDesktopPetVisibility();
  }

  syncDesktopPetVisibility(): void {
    const cfg = this.configStore.get();
    if (this.officialPetActive || this.isQuitting || !this.isAuthenticated() || !cfg.desktopPetEnabled) return this.destroyPetWindow();
    if (cfg.desktopPetDisplayMode === 'always') this.petPeekVisible = false;
    else if (!this.petPeekVisible) {
      this.petWindow?.hide();
      return;
    }
    this.ensurePetWindow();
    if (!this.petReady || !this.petWindow) return;
    if (!this.petWindow.isVisible()) this.petWindow.showInactive();
  }

  // ready-to-show 可能早于懒加载页面订阅消息，两者都就绪后再投递。
  markMessagesReady(): void {
    this.messagesReady = true;
    this.flushPendingMessages();
  }

  private flushPendingMessages(): void {
    if (!this.petReady || !this.messagesReady) return;
    for (const message of this.petPendingMessages.splice(0)) {
      safeSendToWindow(this.petWindow, 'orbit:pet:message', message);
    }
  }

  pushDesktopPetMessage(message: DesktopPetMessageEvent): void {
    const cfg = this.configStore.get();
    if (this.officialPetActive || this.isQuitting || !this.isAuthenticated() || !cfg.desktopPetEnabled) return;
    if (cfg.desktopPetDisplayMode === 'on_push') this.petPeekVisible = true;
    const wasVisible = this.petWindow?.isVisible();
    if (!wasVisible) this.syncDesktopPetVisibility();
    this.petPendingMessages.push(message);
    this.flushPendingMessages();
    if (this.petReady && !wasVisible) this.emitDesktopPetState();
  }

  handlePetBubbleIdle(): void {
    if (this.configStore.get().desktopPetDisplayMode !== 'on_push') return;
    this.petPeekVisible = false;
    this.petWindow?.hide();
    this.emitDesktopPetState();
  }

  notifyPetWalletChanged(): void {
    safeSendToWindow(this.getMainWindow(), 'orbit:pet:walletChanged');
    safeSendToWindow(this.petWindow, 'orbit:pet:walletChanged');
  }

  setPetIgnoreMouseEvents(ignore: boolean): void {
    if (!this.petWindow || ignore === this.petIgnoreMouse) return;
    this.petWindow.setIgnoreMouseEvents(ignore, { forward: true });
    this.petIgnoreMouse = ignore;
  }
}
