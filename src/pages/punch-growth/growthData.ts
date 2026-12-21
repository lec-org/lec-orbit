import type { AttendanceRecordItem } from '@shared/punch';

/** 考核服务以东八区自然日、周一日期归档，不能直接截取 UTC 时间串。 */
export function punchDay(timestamp: string): string {
  const shifted = new Date(Date.parse(timestamp) + 8 * 3600_000);
  return Number.isFinite(shifted.getTime()) ? shifted.toISOString().slice(0, 10) : '';
}

/** 零分钟仍保留当天的记录，未出现的日期才是无数据。 */
export function dailyMinutes(records: readonly Pick<AttendanceRecordItem, 'checkInTime' | 'durationSeconds'>[]): Map<string, number> {
  const seconds = new Map<string, number>();
  for (const record of records) {
    const day = punchDay(record.checkInTime);
    if (day) seconds.set(day, (seconds.get(day) ?? 0) + record.durationSeconds);
  }
  return new Map([...seconds].map(([day, total]) => [day, Math.round(total / 60)]));
}

/** 周键为服务端的周一日期，左闭右开，不把下周一计入本周。 */
export function belongsToWeek(day: string, monday: string): boolean {
  const delta = Date.parse(day) - Date.parse(monday);
  return delta >= 0 && delta < 7 * 86400_000;
}

/** 以最新考核周为窗口终点，最多回看十二个自然周；缺测用 null 断线，零时长仍是有效观测。 */
export function trendHours(rows: readonly { weekKey: string; totalDurationSeconds: number; weeklyGoalSeconds: number }[]) {
  const weekMs = 7 * 86400_000;
  const byWeek = new Map(rows.filter(row => Number.isFinite(Date.parse(row.weekKey))).map(row => [row.weekKey, row]));
  const weeks = [...byWeek.keys()].sort();
  if (!weeks.length) return [];
  const end = Date.parse(weeks[weeks.length - 1]);
  const start = Math.max(Date.parse(weeks[0]), end - 11 * weekMs);
  const data = [];
  for (let time = start; time <= end; time += weekMs) {
    const week = new Date(time).toISOString().slice(0, 10);
    const row = byWeek.get(week);
    data.push({
      week,
      actual: row && Number.isFinite(row.totalDurationSeconds) ? row.totalDurationSeconds / 3600 : null,
      goal: row && Number.isFinite(row.weeklyGoalSeconds) ? row.weeklyGoalSeconds / 3600 : null,
    });
  }
  return data;
}

/** 加载、失败与空数组分开建模，重试失败不会伪装成空数据。 */
export type GrowthResult<T> = { state: 'loading' | 'signed-out' } | { state: 'error'; message: string } | { state: 'ready'; rows: T[] };

/** 服务端按签到时间倒序分页；达到指定日或耗尽后停止，取消后不继续翻页。 */
export async function loadRecordsSince(start: string, fetchPage: (page: number) => Promise<AttendanceRecordItem[]>, active: () => boolean) {
  const records = new Map<string, AttendanceRecordItem>();
  for (let page = 1; active(); page++) {
    const rows = await fetchPage(page);
    const previousSize = records.size;
    for (const row of rows) records.set(row.id, row);
    if (rows.length < 100 || punchDay(rows[rows.length - 1].checkInTime) < start) break;
    if (records.size === previousSize) throw new Error('无法加载更多打卡明细，请重试');
  }
  return [...records.values()];
}
