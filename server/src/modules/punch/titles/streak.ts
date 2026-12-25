import type { TitleEngineReleaseContributor } from './types.js';
import { addShanghaiDays } from './time.js';

/** 计算一组已满足条件的日期集合中，截止在 [anchorDay - maxEndAgeDays, anchorDay] 内的最长连续天数。 */
export function bestRecentConsecutiveStreak(
  days: Set<string>,
  anchorDay: string,
  maxLookbackDays = 60,
  maxEndAgeDays = 1,
): { qualified3: boolean; currentStreak: number } {
  let currentStreak = 0;
  const startFrom = days.has(anchorDay) ? anchorDay : addShanghaiDays(anchorDay, -1);
  let cursor = startFrom;
  while (days.has(cursor) && currentStreak < maxLookbackDays) {
    currentStreak += 1;
    cursor = addShanghaiDays(cursor, -1);
  }

  let qualified3 = false;
  for (let age = 0; age <= maxEndAgeDays; age += 1) {
    const endDay = addShanghaiDays(anchorDay, -age);
    if (
      days.has(endDay) &&
      days.has(addShanghaiDays(endDay, -1)) &&
      days.has(addShanghaiDays(endDay, -2))
    ) {
      qualified3 = true;
      break;
    }
  }
  return { qualified3, currentStreak };
}

const STREAK_OCCURRENCE_KEY_RE = /^streak:(\d{4}-\d{2}-\d{2})$/;

/**
 * 纯函数：从满足条件的上海自然日集合中提取不重叠的连续 minLen 天轮次幂等键（streak:<段末日期>）。
 * 例如连续 7 天（day1..day7）且 minLen=3 时，拆分为 [day1..day3] 与 [day4..day6] 两段，
 * 返回 ['streak:day3', 'streak:day6']，保证每日增量扫描绝不重复计数。
 * 若传入该称号已持久化的 existingKeys，会先标记已兑换段覆盖的自然日区间 [endDay-(minLen-1), endDay]，
 * 扫描时遇到已兑换日期直接重置连续计数，彻底避免跨月滑动窗口切换造成相位偏移并双倍刷阶。
 */
export function extractNonOverlappingStreakKeys(
  days: Set<string>,
  minLen = 3,
  existingKeys?: ReadonlySet<string>,
): string[] {
  if (days.size < minLen || minLen <= 0) return [];
  const consumedDays = new Set<string>();
  if (existingKeys && existingKeys.size > 0) {
    for (const key of existingKeys) {
      const m = STREAK_OCCURRENCE_KEY_RE.exec(key);
      if (!m) continue;
      const endDay = m[1]!;
      for (let offset = 0; offset < minLen; offset += 1) {
        consumedDays.add(addShanghaiDays(endDay, -offset));
      }
    }
  }

  const sorted = [...days].sort();
  const keys: string[] = [];
  let runLen = 0;
  let prevDay: string | null = null;
  for (const day of sorted) {
    if (consumedDays.has(day)) {
      runLen = 0;
      prevDay = null;
      continue;
    }
    if (prevDay && addShanghaiDays(prevDay, 1) === day) {
      runLen += 1;
    } else {
      runLen = 1;
    }
    prevDay = day;
    if (runLen === minLen) {
      keys.push(`streak:${day}`);
      // 达成一段完整轮次后归零，确保后续连续天数按独立非重叠段计算
      runLen = 0;
      prevDay = null;
    }
  }
  return keys;
}

/** 纯函数：判定某 GitHub 用户名是否在连续 requiredStreak 次版本更新中都提交了合并 PR，并提取独立轮次幂等键。 */
export function hasConsecutiveReleaseContributions(
  releases: ReadonlyArray<TitleEngineReleaseContributor>,
  githubUsername: string | null | undefined,
  requiredStreak = 3,
): { unlocked: boolean; maxStreak: number; currentStreak: number; streakKeys: string[] } {
  const login = (githubUsername ?? '').trim().toLowerCase();
  if (!login || releases.length === 0) {
    return { unlocked: false, maxStreak: 0, currentStreak: 0, streakKeys: [] };
  }
  const sorted = [...releases].sort((a, b) => a.publishedAt.getTime() - b.publishedAt.getTime());
  let maxStreak = 0;
  let currentStreak = 0;
  let bucketStreak = 0;
  const streakKeys: string[] = [];
  for (const rel of sorted) {
    const hit = rel.contributorLogins.some((item) => item.trim().toLowerCase() === login);
    if (hit) {
      currentStreak += 1;
      bucketStreak += 1;
      if (currentStreak > maxStreak) maxStreak = currentStreak;
      if (bucketStreak === requiredStreak) {
        streakKeys.push(`release-streak:${rel.tagName}`);
        bucketStreak = 0;
      }
    } else {
      currentStreak = 0;
      bucketStreak = 0;
    }
  }
  return {
    unlocked: maxStreak >= requiredStreak,
    maxStreak,
    currentStreak,
    streakKeys,
  };
}
