/** 系统托盘管理：托盘实时显示 LecPunch 打卡时长并支持一键唤起。 */
import { app, Menu, nativeImage, Tray } from 'electron';
import type { TrayPunchSummary } from '../../src/shared/ipc';
import { formatClockDuration } from '../../src/shared/punch';

// Orbit 定稿开口轨道与伴星模板图 PNG（36×36，18pt @2x，纯黑透明底）：nativeImage 不能可靠解码 SVG，macOS 自动按明暗菜单栏着色。
const TRAY_RING_PNG = 'iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAABD0lEQVR42u2XOwoCMRRFz+AOLG1dhY3ERdgLFlbu4dXuwt49xMp92Nja28RmhDAkTL4zILnwGJiEycl9+byBpqY/02KGMVfAAdgBH+A1pwHbHsJYcbY7dJUGVoMngAAPYOPovwTeNSB0H8YRyvPe9M4VBzEjAfD0tK2nBNFW6k6O9kttED2AGGoPXIEbcMyFkUAnUjdBEVdyQOxJZruSC2J/W3JhpNCmiPqeruTKT1Ew4oGpcVzMDhOVelVpvSTBUNEZSYERz4WYK53quBROVXb6XbdzybtOUs+FVHfUSC1EDpAueM8VXXzKMbgKrIWECovQnqkJjFLn1ijUpCAxhVhoZZikLuF35t5HU1NTiL5Sx/UknrME1wAAAABJRU5ErkJggg==';

export class TrayManager {
  private tray: Tray | null = null;
  private summary: TrayPunchSummary = {
    checkedIn: false,
    elapsedSeconds: 0,
    statusLabel: '未打卡',
  };

  private floatingBallEnabled = true;

  constructor(
    private readonly handlers: {
      onShowMain: () => void;
      onQuickPunch: () => void;
      onToggleFloatingBall: () => void;
      onManageOverlay: (section: 'pet' | 'reminders') => void;
      onQuit: () => void;
    },
  ) {}

  setFloatingBallEnabled(enabled: boolean): void {
    this.floatingBallEnabled = enabled;
    this.rebuildMenu();
  }

  init(appIconPath?: string): void {
    let icon = nativeImage.createFromBuffer(Buffer.from(TRAY_RING_PNG, 'base64'), { scaleFactor: 2 });
    if (process.platform === 'darwin') {
      icon.setTemplateImage(true);
    } else if (appIconPath) {
      const brand = nativeImage.createFromPath(appIconPath);
      if (!brand.isEmpty()) icon = brand.resize({ width: 32, height: 32, quality: 'best' });
    }
    this.tray = new Tray(icon);
    this.tray.setToolTip('Orbit · 伴程');
    this.tray.on('click', () => this.handlers.onShowMain());
    this.rebuildMenu();
  }

  updatePunchSummary(summary: TrayPunchSummary): void {
    this.summary = summary;
    if (this.tray) {
      const clock = summary.checkedIn ? ` ${formatClockDuration(summary.elapsedSeconds)}` : '';
      if (process.platform === 'darwin') {
        this.tray.setTitle(summary.checkedIn ? clock : '');
      }
      this.tray.setToolTip(
        summary.checkedIn ? `Orbit · 专注中${clock}` : `Orbit · ${summary.statusLabel}`,
      );
      this.rebuildMenu();
    }
  }

  private rebuildMenu(): void {
    if (!this.tray) return;
    const statusText = this.summary.checkedIn
      ? `专注计时中：${formatClockDuration(this.summary.elapsedSeconds)}`
      : `当前状态：${this.summary.statusLabel}`;
    const menu = Menu.buildFromTemplate([
      { label: statusText, enabled: false },
      { type: 'separator' },
      { label: '打开工作台', click: () => this.handlers.onShowMain() },
      {
        label: this.summary.checkedIn ? '快捷签退' : '快捷签到',
        click: () => {
          this.handlers.onQuickPunch();
        },
      },
      {
        label: this.floatingBallEnabled ? '隐藏内置悬浮球' : '显示内置悬浮球',
        click: () => this.handlers.onToggleFloatingBall(),
      },
      { type: 'separator' },
      { label: '管理官方桌宠…', click: () => this.handlers.onManageOverlay('pet') },
      { label: '管理官方悬浮球…', click: () => this.handlers.onManageOverlay('reminders') },
      { label: `退出 (${app.getVersion()})`, click: () => this.handlers.onQuit() },
    ]);
    this.tray.setContextMenu(menu);
  }

  dispose(): void {
    if (this.tray) {
      try {
        this.tray.destroy();
      } catch {
        // 忽略重复销毁异常
      }
      this.tray = null;
    }
  }
}
