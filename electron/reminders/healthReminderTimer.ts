/**
 * 轻量级健康与超时提醒纯计时引擎（主进程）：
 * - 喝水提醒与久坐提醒仅在已打卡（checkedIn）期间累计计时，签退后自动暂停；
 * - 4h45m 临近 5h 上限时激活浮窗红色「即将超时」接管提醒，签退后自动复位；
 * - 当日饮水量（默认每次 +250ml，支持自定义单次饮水量与每日目标）与起身次数按自然日 YYYY-MM-DD 原子持久化到本地 JSON，跨日自动清零。
 */
import fs from 'node:fs';
import path from 'node:path';
import type {
  FloatingAlertKind,
  FloatingHealthKind,
  FloatingHealthSnapshot,
  HealthReminderDueEvent,
} from '../../src/shared/ipc';
import { CHECKOUT_URGENT_SECONDS } from '../../src/shared/reminders';

/** 默认每次记录喝水累加的毫升数。 */
export const ML_PER_DRINK = 250;

/** 健康提醒计时器配置项。 */
export interface HealthReminderTimerConfig {
  hydrationReminderEnabled: boolean;
  hydrationReminderMinutes: number;
  hydrationDailyGoalMl: number;
  hydrationCupMl: number;
  sedentaryReminderEnabled: boolean;
  sedentaryReminderMinutes: number;
}

/** 健康提醒计时器构造选项。 */
export interface HealthReminderTimerOptions {
  /** 本地持久化目录（测试时可不传，仅使用内存态）。 */
  storageDir?: string;
  /** 自定义时间源（便于单元测试模拟跨日与经过时间）。 */
  now?: () => Date;
  /** 状态快照变化回调（用于同步推送给浮窗）。 */
  onChange?: (snapshot: FloatingHealthSnapshot) => void;
  /** 喝水或久坐首次跨过阈值到期时的回调（供主窗可见时发 Toast）。 */
  onReminderDue?: (event: HealthReminderDueEvent) => void;
}

/** 持久化在本地磁盘的当日轻量统计结构。 */
interface PersistedHealthState {
  dateKey: string;
  waterElapsedSec: number;
  waterDismissed: boolean;
  waterMl: number;
  lastDrinkText: string | null;
  sitElapsedSec: number;
  sitDismissed: boolean;
  standCount: number;
  lastStandText: string | null;
}

/** 将 Date 格式化为本地 YYYY-MM-DD 日期键。 */
export function formatLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 将 Date 格式化为本地 HH:MM 时钟文本。 */
function formatClockHM(date: Date): string {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

/** 将局部配置与基准配置安全合并，忽略 undefined 字段防止覆盖有效默认值。 */
function mergeHealthTimerConfig(
  base: HealthReminderTimerConfig,
  patch: Partial<HealthReminderTimerConfig>,
): HealthReminderTimerConfig {
  return {
    hydrationReminderEnabled: patch.hydrationReminderEnabled ?? base.hydrationReminderEnabled,
    hydrationReminderMinutes: patch.hydrationReminderMinutes ?? base.hydrationReminderMinutes,
    hydrationDailyGoalMl: patch.hydrationDailyGoalMl ?? base.hydrationDailyGoalMl,
    hydrationCupMl: patch.hydrationCupMl ?? base.hydrationCupMl,
    sedentaryReminderEnabled: patch.sedentaryReminderEnabled ?? base.sedentaryReminderEnabled,
    sedentaryReminderMinutes: patch.sedentaryReminderMinutes ?? base.sedentaryReminderMinutes,
  };
}

/** 返回默认健康提醒配置。 */
export function getDefaultHealthTimerConfig(): HealthReminderTimerConfig {
  return {
    hydrationReminderEnabled: true,
    hydrationReminderMinutes: 45,
    hydrationDailyGoalMl: 2000,
    hydrationCupMl: ML_PER_DRINK,
    sedentaryReminderEnabled: true,
    sedentaryReminderMinutes: 60,
  };
}

/** 主进程纯计时健康与超时提醒管理器。 */
export class HealthReminderTimer {
  private readonly filePath: string | null;
  private readonly nowFn: () => Date;
  private readonly onChange?: (snapshot: FloatingHealthSnapshot) => void;
  private readonly onReminderDue?: (event: HealthReminderDueEvent) => void;

  private config: HealthReminderTimerConfig;
  private dateKey: string;
  private checkedIn = false;
  private sessionElapsedSec = 0;

  private waterElapsedSec = 0;
  private waterDismissed = false;
  private waterDueEmitted = false;
  private waterMl = 0;
  private lastDrinkText: string | null = null;

  private sitElapsedSec = 0;
  private sitDismissed = false;
  private sitDueEmitted = false;
  private standCount = 0;
  private lastStandText: string | null = null;

  private checkoutAlertActive = false;
  private checkoutAlertDismissed = false;

  private timer: NodeJS.Timeout | null = null;
  private lastTickMs = 0;
  private persistDirtySeconds = 0;

  constructor(
    initialConfig: Partial<HealthReminderTimerConfig> = {},
    options: HealthReminderTimerOptions = {},
  ) {
    this.config = mergeHealthTimerConfig(getDefaultHealthTimerConfig(), initialConfig);
    this.nowFn = options.now ?? (() => new Date());
    this.onChange = options.onChange;
    this.onReminderDue = options.onReminderDue;
    this.filePath = options.storageDir
      ? path.join(options.storageDir, 'health-reminders.json')
      : null;
    this.dateKey = formatLocalDateKey(this.nowFn());
    this.loadPersisted();
  }

  start(): void {
    if (!this.timer) this.schedule();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    const now = this.nowFn();
    if (!this.checkedIn) {
      // 未签到时只需检查本地日期。对齐整分钟，保留午夜刷新并兼顾休眠和时区切换。
      const delay = 60_000 - now.getSeconds() * 1000 - now.getMilliseconds();
      this.timer = setTimeout(() => {
        this.schedule();
        this.ensureCurrentDate(true);
      }, delay);
      return;
    }
    this.lastTickMs = now.getTime();
    this.timer = setInterval(() => {
      const nowMs = this.nowFn().getTime();
      const dtSec = Math.max(0, Math.min(30, Math.round((nowMs - this.lastTickMs) / 1000)));
      this.lastTickMs = nowMs;
      if (dtSec > 0) {
        this.tick(dtSec);
      }
    }, 1000);
  }

  /** 停止计时循环并落盘当前进度。 */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.savePersisted();
  }

  private externalWater = false;
  private externalSit = false;

  /** 只暂停由小程序接管的计时，保留用户开关、当天记录和原有进度。 */
  setExternalReminders(ids: readonly string[]): void {
    const water = ids.includes('water');
    const sit = ids.includes('sit');
    if (this.externalWater === water && this.externalSit === sit) return;
    this.externalWater = water;
    this.externalSit = sit;
    this.emitChange();
  }

  private get waterEnabled(): boolean {
    return !this.externalWater && this.config.hydrationReminderEnabled;
  }

  private get sitEnabled(): boolean {
    return !this.externalSit && this.config.sedentaryReminderEnabled;
  }

  /** 读取当前浮窗健康与超时提醒完整快照。 */
  getSnapshot(): FloatingHealthSnapshot {
    this.ensureCurrentDate(false);
    return {
      dateKey: this.dateKey,
      waterEnabled: this.waterEnabled,
      waterIntervalSec: this.config.hydrationReminderMinutes * 60,
      waterElapsedSec: this.waterElapsedSec,
      waterDismissed: this.waterDismissed,
      waterMl: this.waterMl,
      waterGoalMl: this.config.hydrationDailyGoalMl,
      waterCupMl: this.config.hydrationCupMl,
      lastDrinkText: this.lastDrinkText,
      sitEnabled: this.sitEnabled,
      sitIntervalSec: this.config.sedentaryReminderMinutes * 60,
      sitElapsedSec: this.sitElapsedSec,
      sitDismissed: this.sitDismissed,
      standCount: this.standCount,
      lastStandText: this.lastStandText,
      checkoutAlertActive: this.checkoutAlertActive,
      checkoutAlertDismissed: this.checkoutAlertDismissed,
    };
  }

  /** 判断当日饮水量是否已达到目标（达标后当日不再计时提醒）。 */
  private isWaterGoalReached(goalMl = this.config.hydrationDailyGoalMl): boolean {
    return goalMl > 0 && this.waterMl >= goalMl;
  }

  /** 判断当前是否存在待展示的 106px 提醒接管态。 */
  hasActiveAlert(): boolean {
    if (this.checkoutAlertActive && !this.checkoutAlertDismissed) return true;
    const waterInterval = this.config.hydrationReminderMinutes * 60;
    if (
      this.waterEnabled &&
      !this.isWaterGoalReached() &&
      this.waterElapsedSec >= waterInterval &&
      !this.waterDismissed
    ) {
      return true;
    }
    const sitInterval = this.config.sedentaryReminderMinutes * 60;
    if (this.sitEnabled && this.sitElapsedSec >= sitInterval && !this.sitDismissed) {
      return true;
    }
    return false;
  }

  /** 更新健康提醒开关与间隔配置并立即同步状态。 */
  updateConfig(next: Partial<HealthReminderTimerConfig>): void {
    const merged: HealthReminderTimerConfig = mergeHealthTimerConfig(this.config, next);
    const waterIntervalSec = merged.hydrationReminderMinutes * 60;
    const sitIntervalSec = merged.sedentaryReminderMinutes * 60;

    if (!merged.hydrationReminderEnabled || this.isWaterGoalReached(merged.hydrationDailyGoalMl)) {
      this.waterDismissed = false;
      this.waterDueEmitted = false;
    } else if (this.waterElapsedSec < waterIntervalSec) {
      this.waterDismissed = false;
      this.waterDueEmitted = false;
    }

    if (!merged.sedentaryReminderEnabled) {
      this.sitDismissed = false;
      this.sitDueEmitted = false;
    } else if (this.sitElapsedSec < sitIntervalSec) {
      this.sitDismissed = false;
      this.sitDueEmitted = false;
    }

    this.config = merged;
    this.savePersisted();
    this.emitChange();
  }

  /** 同步最新打卡状态与本次已专注秒数；签退时自动暂停喝水/久坐计时并清除即将超时提醒。 */
  updatePunchStatus(checkedIn: boolean, elapsedSeconds: number): void {
    this.ensureCurrentDate(false);
    const prevCheckoutActive = this.checkoutAlertActive;
    const wasCheckedIn = this.checkedIn;
    this.checkedIn = checkedIn;
    if (this.timer && wasCheckedIn !== checkedIn) this.schedule();
    this.sessionElapsedSec = checkedIn ? Math.max(0, Math.floor(elapsedSeconds)) : 0;

    if (!checkedIn) {
      this.checkoutAlertActive = false;
      this.checkoutAlertDismissed = false;
      if (wasCheckedIn) {
        this.savePersisted();
      }
    } else if (this.sessionElapsedSec >= CHECKOUT_URGENT_SECONDS && !this.checkoutAlertDismissed) {
      this.checkoutAlertActive = true;
    }

    if (prevCheckoutActive !== this.checkoutAlertActive || wasCheckedIn !== checkedIn) {
      this.emitChange();
    }
  }

  /** 清除旧身份的会话和待提醒状态，保留当日喝水量与起身统计。 */
  resetPunchSession(): void {
    this.checkedIn = false;
    if (this.timer) this.schedule();
    this.sessionElapsedSec = 0;
    this.checkoutAlertActive = false;
    this.checkoutAlertDismissed = false;
    this.waterElapsedSec = 0;
    this.waterDismissed = false;
    this.waterDueEmitted = false;
    this.sitElapsedSec = 0;
    this.sitDismissed = false;
    this.sitDueEmitted = false;
    this.savePersisted();
    this.emitChange();
  }

  /** 推进计时（单位：秒）；仅在已打卡期间推进喝水、久坐与临近 5h 超时判定。 */
  tick(deltaSec: number): void {
    if (deltaSec <= 0) return;
    const dateRolled = this.ensureCurrentDate(false);
    if (!this.checkedIn) {
      if (dateRolled) this.emitChange();
      return;
    }

    const prevWaterMin = Math.floor(this.waterElapsedSec / 60);
    const prevSitMin = Math.floor(this.sitElapsedSec / 60);
    const prevCheckoutActive = this.checkoutAlertActive;
    const waterLimit = this.config.hydrationReminderMinutes * 60;
    const sitLimit = this.config.sedentaryReminderMinutes * 60;

    let changed = dateRolled;
    const dueEvents: HealthReminderDueEvent[] = [];

    this.sessionElapsedSec += deltaSec;
    if (this.sessionElapsedSec >= CHECKOUT_URGENT_SECONDS && !this.checkoutAlertDismissed) {
      this.checkoutAlertActive = true;
    }
    if (prevCheckoutActive !== this.checkoutAlertActive) {
      changed = true;
    }

    if (this.waterEnabled && !this.isWaterGoalReached()) {
      const wasDue = this.waterElapsedSec >= waterLimit;
      if (!wasDue) {
        this.waterElapsedSec = Math.min(waterLimit, this.waterElapsedSec + deltaSec);
      }
      const isDueNow = this.waterElapsedSec >= waterLimit;
      if (isDueNow && !this.waterDueEmitted) {
        this.waterDueEmitted = true;
        changed = true;
        dueEvents.push({
          kind: 'water',
          title: '该喝水了',
          body: `已专注 ${this.config.hydrationReminderMinutes} 分钟，喝一口水补充水分吧。`,
        });
      }
    }

    if (this.sitEnabled) {
      const wasDue = this.sitElapsedSec >= sitLimit;
      if (!wasDue) {
        this.sitElapsedSec = Math.min(sitLimit, this.sitElapsedSec + deltaSec);
      }
      const isDueNow = this.sitElapsedSec >= sitLimit;
      if (isDueNow && !this.sitDueEmitted) {
        this.sitDueEmitted = true;
        changed = true;
        dueEvents.push({
          kind: 'sit',
          title: '该起身了',
          body: `已连续久坐 ${this.config.sedentaryReminderMinutes} 分钟，起身活动一下吧。`,
        });
      }
    }

    // 分钟跳变时同步一次快照，保证详情页「xxm 后提醒」读数准确
    if (
      Math.floor(this.waterElapsedSec / 60) !== prevWaterMin ||
      Math.floor(this.sitElapsedSec / 60) !== prevSitMin
    ) {
      changed = true;
    }

    this.persistDirtySeconds += deltaSec;
    if (this.persistDirtySeconds >= 30 || dueEvents.length > 0) {
      this.persistDirtySeconds = 0;
      this.savePersisted();
    }

    if (changed) {
      this.emitChange();
    }
    for (const ev of dueEvents) {
      this.onReminderDue?.(ev);
    }
  }

  /** 记录一次喝水或起身动作：重置该项计时、累加当日统计并清除关闭标记。 */
  completeAction(kind: FloatingHealthKind): void {
    this.ensureCurrentDate(false);
    const clock = formatClockHM(this.nowFn());
    if (kind === 'water') {
      this.waterElapsedSec = 0;
      this.waterDismissed = false;
      this.waterDueEmitted = false;
      this.waterMl += this.config.hydrationCupMl;
      this.lastDrinkText = clock;
    } else {
      this.sitElapsedSec = 0;
      this.sitDismissed = false;
      this.sitDueEmitted = false;
      this.standCount += 1;
      this.lastStandText = clock;
    }
    this.savePersisted();
    this.emitChange();
  }

  /** 关闭当前 106px 提醒接管层：喝水/久坐保持满格不重置计时，即将超时本会话静默。 */
  dismissAlert(kind: FloatingAlertKind): void {
    this.ensureCurrentDate(false);
    if (kind === 'checkout') {
      this.checkoutAlertActive = false;
      this.checkoutAlertDismissed = true;
    } else if (kind === 'water') {
      this.waterDismissed = true;
    } else {
      this.sitDismissed = true;
    }
    this.savePersisted();
    this.emitChange();
  }

  /** 检查自然日是否已跨天，跨天时清零当日统计与计时。 */
  private ensureCurrentDate(emitIfRolled: boolean): boolean {
    const today = formatLocalDateKey(this.nowFn());
    if (today === this.dateKey) return false;
    this.dateKey = today;
    this.waterElapsedSec = 0;
    this.waterDismissed = false;
    this.waterDueEmitted = false;
    this.waterMl = 0;
    this.lastDrinkText = null;
    this.sitElapsedSec = 0;
    this.sitDismissed = false;
    this.sitDueEmitted = false;
    this.standCount = 0;
    this.lastStandText = null;
    this.savePersisted();
    if (emitIfRolled) this.emitChange();
    return true;
  }

  /** 广播当前快照给订阅方。 */
  private emitChange(): void {
    this.onChange?.(this.getSnapshot());
  }

  /** 从本地磁盘加载当日健康状态（跨日或文件损坏时自动忽略）。 */
  private loadPersisted(): void {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<PersistedHealthState>;
      if (!raw || raw.dateKey !== this.dateKey) return;
      this.waterElapsedSec = Math.max(0, Math.floor(Number(raw.waterElapsedSec) || 0));
      this.waterDismissed = Boolean(raw.waterDismissed);
      this.waterMl = Math.max(0, Math.floor(Number(raw.waterMl) || 0));
      this.lastDrinkText = typeof raw.lastDrinkText === 'string' ? raw.lastDrinkText : null;
      this.sitElapsedSec = Math.max(0, Math.floor(Number(raw.sitElapsedSec) || 0));
      this.sitDismissed = Boolean(raw.sitDismissed);
      this.standCount = Math.max(0, Math.floor(Number(raw.standCount) || 0));
      this.lastStandText = typeof raw.lastStandText === 'string' ? raw.lastStandText : null;
      const waterLimit = this.config.hydrationReminderMinutes * 60;
      const sitLimit = this.config.sedentaryReminderMinutes * 60;
      this.waterDueEmitted = this.waterElapsedSec >= waterLimit;
      this.sitDueEmitted = this.sitElapsedSec >= sitLimit;
      if (this.waterElapsedSec < waterLimit) this.waterDismissed = false;
      if (this.sitElapsedSec < sitLimit) this.sitDismissed = false;
    } catch {
      // 忽略损坏的本地缓存文件
    }
  }

  /** 原子写入当日轻量健康状态到本地 JSON。 */
  private savePersisted(): void {
    if (!this.filePath) return;
    const payload: PersistedHealthState = {
      dateKey: this.dateKey,
      waterElapsedSec: this.waterElapsedSec,
      waterDismissed: this.waterDismissed,
      waterMl: this.waterMl,
      lastDrinkText: this.lastDrinkText,
      sitElapsedSec: this.sitElapsedSec,
      sitDismissed: this.sitDismissed,
      standCount: this.standCount,
      lastStandText: this.lastStandText,
    };
    let tmp: string | null = null;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      if (tmp) {
        try {
          fs.unlinkSync(tmp);
        } catch {
          // 忽略临时文件清理失败
        }
      }
      // 忽略磁盘写入失败，避免阻塞主进程计时
    }
  }
}
