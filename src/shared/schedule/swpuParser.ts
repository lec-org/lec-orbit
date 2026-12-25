import { TimetableSource } from '../business-enums';
import type { ParsedCourseDraft } from './schemas';
import { COURSE_COLOR_PALETTE } from './schemas';
import { formatWeeksCompact, parseSkzcBitmap, parseWeeksExpression } from './weeks';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

// ───────────────────────────────────────────────────────────────────────────
// 西南石油大学金智 EMAP 课表解析器
// ───────────────────────────────────────────────────────────────────────────

function pickCourseColor(index: number, seedText: string): string {
  if (index >= 0 && index < COURSE_COLOR_PALETTE.length) {
    return COURSE_COLOR_PALETTE[index]!;
  }
  let hash = 0;
  for (let i = 0; i < seedText.length; i += 1) {
    hash = (hash * 31 + seedText.charCodeAt(i)) >>> 0;
  }
  return COURSE_COLOR_PALETTE[hash % COURSE_COLOR_PALETTE.length]!;
}

function normalizeTimeField(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const m = val.trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return undefined;
  return `${pad2(Number(m[1]))}:${m[2]}`;
}

/**
 * 解析西南石油大学金智 EMAP `cxxszhxqkb.do` 的原始 rows 数组：
 * - 按 `课程号 + 课程名` 聚合成课程维度（与 WakeUp「已添课程」一致）
 * - 每条排课记录优先用 `SKZC` 二进制位图提取精确周次，缺失时回退解析 `ZCMC`
 * - 自动过滤无效/重复的时间段
 */
export function parseSwpuWiseduRows(rows: Array<Record<string, unknown>>): {
  courses: ParsedCourseDraft[];
  campus: string;
  courseCount: number;
  meetingCount: number;
} {
  const courseMap = new Map<string, ParsedCourseDraft>();
  const meetingDedup = new Set<string>();
  let detectedCampus = '';

  for (const row of rows) {
    const name = String(row.KCM ?? row.kcmc ?? '').trim();
    if (!name) continue;
    const courseCode = String(row.KCH ?? row.kch ?? '').trim();
    const dayOfWeek = Number(row.SKXQ ?? row.xqj ?? 0);
    const startSection = Number(row.KSJC ?? 0);
    const endSection = Number(row.JSJC ?? row.KSJC ?? 0);
    if (
      !Number.isInteger(dayOfWeek) ||
      dayOfWeek < 1 ||
      dayOfWeek > 7 ||
      !Number.isInteger(startSection) ||
      startSection < 1 ||
      !Number.isInteger(endSection) ||
      endSection < startSection
    ) {
      continue;
    }

    const bitmapWeeks = parseSkzcBitmap(row.SKZC);
    const zcmc = String(row.ZCMC ?? '').trim();
    const weeks = bitmapWeeks.length > 0 ? bitmapWeeks : parseWeeksExpression(zcmc);
    if (weeks.length === 0) continue;

    const teacher = String(row.SKJS ?? row.xm ?? '').trim();
    const location = String(row.JASMC ?? row.cdmc ?? row.SKDD ?? '').trim();
    const campus = String(row.XXXQDM_DISPLAY ?? row.XQMC_DISPLAY ?? '').trim();
    if (!detectedCampus && campus) detectedCampus = campus;

    const creditNum = row.XF != null && row.XF !== '' ? Number(row.XF) : null;
    const credit = creditNum != null && Number.isFinite(creditNum) ? creditNum : null;
    const category = [row.KCXZDM_DISPLAY, row.KCLBDM_DISPLAY, row.KSLXDM_DISPLAY]
      .map((v) => String(v ?? '').trim())
      .filter(Boolean)
      .join(' · ');

    const courseKey = courseCode ? `${courseCode}::${name}` : name;
    let course = courseMap.get(courseKey);
    if (!course) {
      course = {
        name,
        courseCode,
        credit,
        category,
        color: pickCourseColor(courseMap.size, courseKey),
        note: '',
        meetings: [],
      };
      courseMap.set(courseKey, course);
    }

    const dedupKey = `${courseKey}|${dayOfWeek}|${startSection}-${endSection}|${location}|${weeks.join(',')}`;
    if (meetingDedup.has(dedupKey)) continue;
    meetingDedup.add(dedupKey);

    course.meetings.push({
      teacher,
      location,
      campus,
      dayOfWeek,
      startSection,
      endSection,
      startTimeOverride: normalizeTimeField(row.KSSJ),
      endTimeOverride: normalizeTimeField(row.JSSJ),
      weeks,
      weeksText: zcmc || formatWeeksCompact(weeks),
      isAdjusted: Number(row.ISTK ?? 0) !== 0,
      source: TimetableSource.SwpuWisedu,
    });
  }

  const courses = [...courseMap.values()];
  const meetingCount = courses.reduce((sum, c) => sum + c.meetings.length, 0);
  return {
    courses,
    campus: detectedCampus || '成都校区',
    courseCount: courses.length,
    meetingCount,
  };
}
