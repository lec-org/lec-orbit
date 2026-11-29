export interface DutySchedule { anchor: string | null; groups: string[][] }

export interface DutyWeekDetails {
  index: number;
  dates: string;
  nextIndex: number;
  nextDates: string;
  dayOfWeek: number;
  weekdayLabel: string;
  daysRemaining: number;
  progress: number;
  /** 客户端时钟早于排班起始周（anchor），尚未进入首周 */
  beforeAnchor: boolean;
}

const day = 86_400_000;
const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;

const formatDutyDate = (ms: number) => new Date(ms).toISOString().slice(5, 10).replace('-', '.');

/** 返回给定时间对应的北京时间周一 ISO 日期（YYYY-MM-DD） */
export function currentDutyAnchor(now: number): string {
  const date = new Date(now + 8 * 3_600_000);
  const monday = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return new Date(monday).toISOString().slice(0, 10);
}

export function dutyWeek(now: number, schedule?: DutySchedule | null) {
  const date = new Date(now + 8 * 3_600_000);
  const monday = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  const anchor = schedule?.anchor ? Date.parse(schedule.anchor) : NaN;
  const hasGroups = Boolean(schedule?.groups.length) && Number.isFinite(anchor);
  const weekStart = hasGroups ? Math.max(monday, anchor) : monday;
  const index = hasGroups && schedule ? Math.floor((weekStart - anchor) / (7 * day)) % schedule.groups.length : -1;
  return { index, dates: `${formatDutyDate(weekStart)} – ${formatDutyDate(weekStart + 6 * day)}` };
}

export function dutyWeekDetails(now: number, schedule?: DutySchedule | null): DutyWeekDetails {
  const date = new Date(now + 8 * 3_600_000);
  const offsetFromMonday = (date.getUTCDay() + 6) % 7;
  const monday = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - offsetFromMonday);
  const anchor = schedule?.anchor ? Date.parse(schedule.anchor) : NaN;
  const groupCount = schedule?.groups.length ?? 0;
  const hasGroups = groupCount > 0 && Number.isFinite(anchor);
  const beforeAnchor = hasGroups && monday < anchor;
  const weekStart = hasGroups ? Math.max(monday, anchor) : monday;
  const index = hasGroups ? Math.floor((weekStart - anchor) / (7 * day)) % groupCount : -1;
  const nextIndex = hasGroups ? (index + 1) % groupCount : -1;
  const nextWeekStart = weekStart + 7 * day;
  const dayOfWeek = beforeAnchor ? 0 : offsetFromMonday + 1;
  return {
    index,
    dates: `${formatDutyDate(weekStart)} – ${formatDutyDate(weekStart + 6 * day)}`,
    nextIndex,
    nextDates: `${formatDutyDate(nextWeekStart)} – ${formatDutyDate(nextWeekStart + 6 * day)}`,
    dayOfWeek,
    weekdayLabel: beforeAnchor ? '未开始' : WEEKDAY_LABELS[offsetFromMonday],
    daysRemaining: beforeAnchor ? 7 : Math.max(0, 7 - dayOfWeek),
    progress: beforeAnchor ? 0 : dayOfWeek / 7,
    beforeAnchor,
  };
}

export function normalizeDutyMemberName(name: string | null | undefined): string {
  return (name ?? '').trim().toLocaleLowerCase();
}

export function isDutyMemberMatch(
  memberName: string,
  candidates: readonly (string | null | undefined)[],
): boolean {
  const target = normalizeDutyMemberName(memberName);
  if (!target) return false;
  return candidates.some((candidate) => normalizeDutyMemberName(candidate) === target);
}

export function serializeDutyGroups(groups: readonly (readonly string[])[]): string {
  return groups
    .map((group) => group.map((name) => name.trim()).filter(Boolean).join('、'))
    .filter(Boolean)
    .join('\n');
}

/** 宽松解析（用于可视化模式导入，自动跳过空行与仅含分隔符的行） */
export function parseDutyGroupsText(text: string): string[][] {
  return text
    .split('\n')
    .filter((line) => line.trim())
    .map((line) =>
      line
        .split(/[、,，]/)
        .map((name) => name.trim())
        .filter(Boolean),
    )
    .filter((group) => group.length > 0);
}

/** 严格解析（用于保存校验：保留仅含分隔符的非空行结果为空数组，防止意外清空排班） */
export function parseDutyGroupsTextStrict(text: string): string[][] {
  return text
    .split('\n')
    .filter((line) => line.trim())
    .map((line) =>
      line
        .split(/[、,，]/)
        .map((name) => name.trim())
        .filter(Boolean),
    );
}

/** 返回第一个仅包含分隔符的真实行号（1-based，含前导空行）；全部合法返回 -1 */
export function findFirstInvalidDutyLine(text: string): number {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i].trim();
    if (!raw) continue;
    const members = raw
      .split(/[、,，]/)
      .map((name) => name.trim())
      .filter(Boolean);
    if (members.length === 0) return i + 1;
  }
  return -1;
}
