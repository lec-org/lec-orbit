import type { AttendanceSnapshot } from './constants';
import { DEFAULT_WEEK_TARGET_SECONDS } from './constants';
import type { MyWeeklyStats } from './teamTypes';
import type { CardGameView } from './cardTypes';

/** 计算当前 ISO 周标识（如 2026-W47），与 LecPunch 考核周口径保持一致。 */
export function getCurrentIsoWeek(date: Date = new Date()): string {
  const thursday = new Date(date.valueOf());
  thursday.setDate(date.getDate() + 3 - ((date.getDay() + 6) % 7));
  const firstThursday = new Date(thursday.getFullYear(), 0, 4);
  const week =
    1 +
    Math.round(
      ((thursday.getTime() - firstThursday.getTime()) / 86400000 -
        3 +
        ((firstThursday.getDay() + 6) % 7)) /
        7,
    );
  return `${thursday.getFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** 考勤周以服务端使用的上海时区为准。 */
export function getCurrentPunchIsoWeek(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  return getCurrentIsoWeek(new Date(`${year}-${month}-${day}T12:00:00`));
}

/** ISO 周对应的周一日期键。无效周次返回 null。 */
export function isoWeekToMondayKey(week: string): string | null {
  const match = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!match) return null;
  const year = Number(match[1]);
  const number = Number(match[2]);
  if (year < 100 || number < 1 || number > 53) return null;
  const jan4 = new Date(Date.UTC(year, 0, 4));
  jan4.setUTCDate(4 - ((jan4.getUTCDay() + 6) % 7) + (number - 1) * 7);
  if (number === 53) {
    const thursday = new Date(jan4);
    thursday.setUTCDate(thursday.getUTCDate() + 3);
    if (thursday.getUTCFullYear() !== year) return null;
  }
  return jan4.toISOString().slice(0, 10);
}

/** 将秒数格式化为等宽计时文本 HH:MM:SS。 */
export function formatClockDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return [h, m, s].map((n) => String(n).padStart(2, '0')).join(':');
}

/** 将秒数格式化为中文易读时长，如「3 小时 25 分」。 */
/** 赠礼余量 + 基础付费上限以外尚可用的额度；基础额度不计入。 */
export function remainingExtraDraws(game: Pick<CardGameView, 'giftDraws' | 'weeklyPaidDrawsBaseLimit' | 'weeklyPaidDrawsLimit' | 'weeklyPaidDrawsUsed' | 'weeklyPaidDrawsOvertimeBonus' | 'weeklyPaidDrawsCardBonus'>): number {
  const base = game.weeklyPaidDrawsBaseLimit ?? 20;
  const limit = game.weeklyPaidDrawsLimit ?? base + (game.weeklyPaidDrawsOvertimeBonus ?? 0) + (game.weeklyPaidDrawsCardBonus ?? 0);
  return game.giftDraws + Math.max(0, limit - Math.max(base, game.weeklyPaidDrawsUsed ?? 0));
}

/** 周统计明细缺失时不以含娱乐时长的综合值冒充打卡时长。 */
export function weeklyFocusSeconds(stats: MyWeeklyStats | null, liveSeconds: number): number | null {
  if (stats?.recordedDurationSeconds == null || stats.manualAdjustmentSeconds == null) return null;
  return Math.max(0, stats.recordedDurationSeconds + stats.manualAdjustmentSeconds + liveSeconds);
}

function hasSessionDuration(snapshot: AttendanceSnapshot | null): snapshot is AttendanceSnapshot & { currentSessionSeconds: number } {
  const seconds = snapshot?.currentSessionSeconds;
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0;
}

/** 优先使用服务端读数，重复快照保留同一会话的计时基准。 */
export function anchorSessionClock(next: AttendanceSnapshot, previous: AttendanceSnapshot | null, now = Date.now()) {
  if (!next.isCheckedIn || !hasSessionDuration(next)) return next;
  const repeated = previous?.isCheckedIn && (previous.activeSessionId ?? null) === (next.activeSessionId ?? null) &&
    (previous.checkedInAt ?? null) === (next.checkedInAt ?? null) &&
    previous.currentSessionSeconds === next.currentSessionSeconds;
  return { ...next, sessionSampledAt: repeated ? previous.sessionSampledAt ?? now : now };
}

/** 今日专注、托盘和悬浮球共用同一时刻的会话和累计时长。 */
export function punchClockSummary(attendance: AttendanceSnapshot | null, weekly: MyWeeklyStats | null, nowMs: number) {
  const checkedIn = Boolean(attendance?.isCheckedIn);
  const start = attendance?.checkedInAt ? Date.parse(attendance.checkedInAt) : NaN;
  let elapsedSeconds = 0;
  if (checkedIn) {
    if (hasSessionDuration(attendance)) {
      const sampledAt = attendance.sessionSampledAt ?? nowMs;
      elapsedSeconds = attendance.currentSessionSeconds + Math.max(0, Math.floor((nowMs - sampledAt) / 1000));
    } else if (Number.isFinite(start)) {
      elapsedSeconds = Math.max(0, Math.floor((nowMs - start) / 1000));
    }
  }
  return {
    checkedIn,
    elapsedSeconds,
    todaySeconds: (attendance?.todayDurationSeconds ?? 0) + elapsedSeconds,
    weekSeconds: weeklyFocusSeconds(weekly, elapsedSeconds) ?? undefined,
    weekTargetSeconds: weekly?.targetDurationSeconds ?? attendance?.weekTargetSeconds ?? DEFAULT_WEEK_TARGET_SECONDS,
    statusLabel: checkedIn ? '专注中' : '未打卡',
  };
}

export function formatReadableDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  if (h > 0) return `${h} 小时 ${m} 分`;
  return `${m} 分钟`;
}
