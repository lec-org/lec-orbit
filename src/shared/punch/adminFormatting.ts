import type { AdminMemberItem, AdminWeeklyDurationsResponse } from './adminTypes';
import { formatReadableDuration } from './timeFunctions';

export function formatAdminAdjustment(seconds: number): string {
  if (!seconds) return '0 分钟';
  const magnitude = Math.abs(seconds);
  const display = magnitude < 60 ? `${magnitude} 秒` : formatReadableDuration(magnitude);
  return `${seconds > 0 ? '+' : '−'}${display}`;
}

function getAdminTimeParts(value?: string | null): { date: string; time: string } | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  const twoDigits = (part: number) => String(part).padStart(2, '0');
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = twoDigits(date.getMonth() + 1);
  const day = twoDigits(date.getDate());
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(twoDigits).join(':');
  return { date: `${year}/${month}/${day}`, time };
}

export function formatAdminTimeRange(checkInAt?: string | null, checkOutAt?: string | null): string {
  const checkIn = getAdminTimeParts(checkInAt);
  const checkOut = getAdminTimeParts(checkOutAt);
  if (!checkIn && !checkOut) return '—';

  const start = checkIn ? `${checkIn.date} ${checkIn.time}` : '—';
  if (!checkOut) return `${start} - —`;

  const end = checkOut.date === checkIn?.date ? checkOut.time : `${checkOut.date} ${checkOut.time}`;
  return `${start} - ${end}`;
}

/**
 * 统一成员展示名称：优先展示真实姓名，不再拼接 LecPunch 历史昵称；
 * 缺少真名时依次回退昵称、用户名与默认称呼。
 */
export function formatMemberDisplayName(member: {
  realName?: unknown;
  displayName?: unknown;
  username?: unknown;
}): string {
  const realName = typeof member.realName === 'string' ? member.realName.trim() : '';
  const nickname = typeof member.displayName === 'string' ? member.displayName.trim() : '';
  const username = typeof member.username === 'string' ? member.username.trim() : '';

  return realName || nickname || username || '工作室成员';
}

function escapeCsvField(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (/^[\t\r\n]|^\s*[=+\-@＝＋－＠]/u.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function buildAdminWeeklyDurationsCsv(data: AdminWeeklyDurationsResponse): string {
  const header = 'displayName,realName,username,studentId,enrollYear,week,sessionsCount,recordedDurationSeconds,recordedReadable,entertainmentSeconds,entertainmentReadable,cardEntertainmentSeconds,tradeMinutes,manualAdjustmentSeconds,totalDurationSeconds,totalReadable,assessmentComplete,isAssessmentRequired,assessmentStatus';
  const rows = data.items.map((item) => [
    escapeCsvField(item.displayName),
    escapeCsvField(item.realName),
    escapeCsvField(item.username),
    escapeCsvField(item.studentId),
    item.enrollYear,
    escapeCsvField(data.week),
    item.sessionsCount,
    item.recordedDurationSeconds,
    formatReadableDuration(item.recordedDurationSeconds),
    item.entertainmentSeconds,
    escapeCsvField(formatAdminAdjustment(item.entertainmentSeconds)),
    item.cardEntertainmentSeconds,
    item.tradeMinutes,
    item.manualAdjustmentSeconds,
    item.totalDurationSeconds,
    escapeCsvField(item.totalDurationSeconds < 0 ? formatAdminAdjustment(item.totalDurationSeconds) : formatReadableDuration(item.totalDurationSeconds)),
    item.assessmentComplete,
    item.isAssessmentRequired,
    (function resolveRows() {
      if (!item.isAssessmentRequired) {
        return '免考';
      }
      if (item.assessmentComplete) {
        return '达标';
      }
      return '未达标';
    })(),
  ].join(','));
  return [header, ...rows].join('\r\n');
}

/** 判断考勤导出 CSV 是否缺少成员姓名列（旧版服务端纯 userId 格式）。 */
export function needsAttendanceCsvMemberEnrichment(csv: string): boolean {
  const normalized = csv.startsWith('\ufeff') ? csv.slice(1) : csv;
  const firstLine = normalized.split(/\r?\n/, 1)[0];
  if (!firstLine) return false;
  const headerCols = firstLine.split(',').map((col) => col.trim());
  return headerCols.includes('userId') && !headerCols.includes('displayName');
}

/**
 * 兜底补齐考勤导出 CSV 的成员姓名与基础信息列：
 * - 新版服务端已直接返回 displayName 列时原样保留（去掉重复前导 BOM）；
 * - 旧版服务端仅返回 userId 时，按成员表在 userId 后插入 displayName/realName/username/studentId/enrollYear。
 */
export function enrichAttendanceExportCsv(
  csv: string,
  members: readonly Pick<AdminMemberItem, 'id' | 'displayName' | 'realName' | 'username' | 'studentId' | 'enrollYear'>[],
): string {
  const normalized = csv.startsWith('\ufeff') ? csv.slice(1) : csv;
  if (!needsAttendanceCsvMemberEnrichment(normalized)) {
    return normalized;
  }
  const lines = normalized.split(/\r?\n/);
  const headerCols = lines[0]!.split(',').map((col) => col.trim());
  const userIdIndex = headerCols.indexOf('userId');

  const memberById = new Map(members.map((m) => [m.id, m]));
  const nextHeader = [
    ...headerCols.slice(0, userIdIndex + 1),
    'displayName',
    'realName',
    'username',
    'studentId',
    'enrollYear',
    ...headerCols.slice(userIdIndex + 1),
  ].join(',');

  const out = [nextHeader];
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    // 仅用于旧版服务端的纯 ID CSV 兜底，原始字段不含逗号或引号。
    const cols = line.split(',');
    const uid = (cols[userIdIndex] ?? '').trim();
    const m = memberById.get(uid);
    const extra = [
      m?.displayName ?? '',
      m?.realName ?? '',
      m?.username ?? '',
      m?.studentId ?? '',
      m?.enrollYear ?? '',
    ].map(escapeCsvField);
    out.push([...cols.slice(0, userIdIndex + 1), ...extra, ...cols.slice(userIdIndex + 1)].join(','));
  }
  return out.join('\n');
}
