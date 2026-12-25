import { AttendanceState, CardAlignment } from '../../../common/business-enums.js';
import type { BusyScheduleSnapshot } from '../../calendar/entities/member-busy-snapshot.entity.js';
import { comprehensiveDurationSeconds, weeklyGoalSeconds } from '../punch-shared.util.js';
import { TITLE_CATALOG } from '../punch-title-catalog.js';
import type {
  EvaluateTeamTitlesInput,
  MemberTitleEvaluation,
  NewTitleAchievementRecord,
  TitleEngineAngelDevilEvent,
  TitleEngineCardInteraction,
  TitleEngineGambleEvent,
  TitleEngineMember,
  TitleEngineReleaseContributor,
  TitleEngineSession,
} from './types.js';
import {
  DAY_MS,
  type TimeIntervalMs,
  DEFAULT_CARD_CATALOG_SIZE,
  FIFTY_HOURS_SECONDS,
  FIVE_HOURS_SECONDS,
  FOUR_HOURS_SECONDS,
  MAX_VALID_SESSION_SECONDS,
  ONE_HOUR_SECONDS,
  THIRTY_FIVE_HOURS_SECONDS,
  addShanghaiDays,
  daysInMonth,
  formatDayKey,
  getShanghaiParts,
  overlapSeconds,
  pad2,
  shanghaiDayKeyOfMs,
  shanghaiDayStartMs,
  shanghaiWeekKeyOfMs,
} from './time.js';
import {
  bestRecentConsecutiveStreak,
  extractNonOverlappingStreakKeys,
  hasConsecutiveReleaseContributions,
} from './streak.js';
import { evaluateClassAttendanceWeek, type ScheduleResolveMode } from './schedule.js';
import { buildTitleStatusById } from './progress.js';
import { projectMemberTitleDisplay } from './display.js';
import { emptyMetrics, type UserDailyMetrics } from './metrics.js';

/** 评估全团队所有成员的 29 项自动称号、展示亮牌与进度文案。 */
export function evaluateTeamTitles(
  input: EvaluateTeamTitlesInput,
): Map<string, MemberTitleEvaluation> {
  const nowMs = input.now.getTime();
  const nowParts = getShanghaiParts(nowMs);
  const todayKey = formatDayKey(nowParts.year, nowParts.month, nowParts.day);
  const currentWeekKey = shanghaiWeekKeyOfMs(nowMs);
  const currentWeekStartMs = shanghaiDayStartMs(currentWeekKey);
  const currentWeekEndMs = currentWeekStartMs + 7 * DAY_MS;
  const prevWeek1Key = addShanghaiDays(currentWeekKey, -7);
  const prevWeek2Key = addShanghaiDays(currentWeekKey, -14);
  const prevWeek1EndMs = currentWeekStartMs;

  const curMonthDaysCount = daysInMonth(nowParts.year, nowParts.month);
  const prevYear = nowParts.month === 1 ? nowParts.year - 1 : nowParts.year;
  const prevMonth = nowParts.month === 1 ? 12 : nowParts.month - 1;
  const prevMonthDaysCount = daysInMonth(prevYear, prevMonth);

  const currentWeekDayKeys = Array.from({ length: 7 }, (_, i) =>
    addShanghaiDays(currentWeekKey, i),
  );
  const prevWeek1DayKeys = Array.from({ length: 7 }, (_, i) => addShanghaiDays(prevWeek1Key, i));
  const curMonthDayKeys = Array.from({ length: curMonthDaysCount }, (_, i) =>
    formatDayKey(nowParts.year, nowParts.month, i + 1),
  );
  const prevMonthDayKeys = Array.from({ length: prevMonthDaysCount }, (_, i) =>
    formatDayKey(prevYear, prevMonth, i + 1),
  );

  const metricsByUser = new Map<string, UserDailyMetrics>();
  const schedulesByGrade = new Map<number, BusyScheduleSnapshot[]>();
  for (const member of input.members) {
    metricsByUser.set(member.id, emptyMetrics());
    if (
      member.scheduleSnapshot &&
      Array.isArray(member.scheduleSnapshot.courses) &&
      member.scheduleSnapshot.courses.length > 0
    ) {
      const list = schedulesByGrade.get(member.enrollYear) ?? [];
      list.push(member.scheduleSnapshot);
      schedulesByGrade.set(member.enrollYear, list);
    }
  }

  for (const session of input.sessions) {
    const metrics = metricsByUser.get(session.userId);
    if (!metrics) continue;
    if (session.status === AttendanceState.Invalidated) continue;

    const startMs = session.checkInAt.getTime();
    const startParts = getShanghaiParts(startMs);
    const startDayKey = formatDayKey(startParts.year, startParts.month, startParts.day);

    let effectiveEndMs: number;
    let validDuration: number;

    if (session.status === 'completed') {
      const dur = session.durationSeconds ?? 0;
      if (dur <= 0 || dur >= MAX_VALID_SESSION_SECONDS) continue;
      validDuration = dur;
      effectiveEndMs = session.checkOutAt ? session.checkOutAt.getTime() : startMs + dur * 1000;
      metrics.recordedByWeek.set(
        session.weekKey,
        (metrics.recordedByWeek.get(session.weekKey) ?? 0) + dur,
      );
    } else {
      const elapsed = Math.max(0, Math.floor((nowMs - startMs) / 1000));
      if (elapsed >= MAX_VALID_SESSION_SECONDS) continue;
      validDuration = elapsed;
      effectiveEndMs = nowMs;
      if (session.weekKey === currentWeekKey) {
        metrics.activeCurrentWeekSeconds += elapsed;
      }
    }

    // 1. 早起鸟：上海时间 05:00 <= checkIn < 09:00
    if (startParts.hour >= 5 && startParts.hour < 9) {
      metrics.earlyBirdDays.add(startDayKey);
    }

    // 按上海自然日拆分区间，统计日时长、课表重叠片段、夜猫子（21:00 后仍在岗）与 00:00~09:00 耐通窗口
    const endDayKey = shanghaiDayKeyOfMs(effectiveEndMs);
    let cursorDayKey = startDayKey;
    let guard = 0;

    while (cursorDayKey <= endDayKey && guard < 3) {
      guard += 1;
      const dStartMs = shanghaiDayStartMs(cursorDayKey, 0);
      const dEndMs = dStartMs + DAY_MS;

      const clippedStart = Math.max(startMs, dStartMs);
      const clippedEnd = Math.min(effectiveEndMs, dEndMs);
      if (clippedEnd > clippedStart) {
        const list = metrics.dailyIntervals.get(cursorDayKey) ?? [];
        list.push({ startMs: clippedStart, endMs: clippedEnd });
        metrics.dailyIntervals.set(cursorDayKey, list);
      }

      const resolveSegSec = () => {
        if (effectiveEndMs > startMs) {
          return overlapSeconds(startMs, effectiveEndMs, dStartMs, dEndMs);
        }
        if (cursorDayKey === startDayKey) {
          return validDuration;
        }
        return 0;
      };
      const segSec = resolveSegSec();
      if (segSec > 0) {
        metrics.dailySeconds.set(cursorDayKey, (metrics.dailySeconds.get(cursorDayKey) ?? 0) + segSec);
      }

      const nightStartMs = dStartMs + 21 * 3_600_000;
      if (effectiveEndMs >= nightStartMs && startMs < dEndMs) {
        if (effectiveEndMs > nightStartMs || startMs >= nightStartMs) {
          metrics.nightOwlDays.add(cursorDayKey);
        }
      }

      const dawnEndMs = dStartMs + 9 * 3_600_000;
      const dawnSec = overlapSeconds(startMs, effectiveEndMs, dStartMs, dawnEndMs);
      if (dawnSec > 0) {
        metrics.overnightSeconds.set(
          cursorDayKey,
          (metrics.overnightSeconds.get(cursorDayKey) ?? 0) + dawnSec,
        );
      }

      cursorDayKey = addShanghaiDays(cursorDayKey, 1);
    }
  }

  // 每个年级每天的最高打卡秒数（打卡之星）
  const gradeDailyMax = new Map<string, number>();
  for (const member of input.members) {
    const metrics = metricsByUser.get(member.id)!;
    for (const [dKey, sec] of metrics.dailySeconds.entries()) {
      if (sec <= 0) continue;
      const gKey = `${member.enrollYear}:${dKey}`;
      const prev = gradeDailyMax.get(gKey) ?? 0;
      if (sec > prev) gradeDailyMax.set(gKey, sec);
    }
  }

  // 吕洞宾 + 龙王：
  // 1) 本周 A 对 B 使用过正面卡，随后 B 对 A 使用过负面卡 -> A 解锁「吕洞宾」，记录 B 为触发者及触发时间；
  // 2) 之后 A 成功对 B 施加负面效果卡（applied !== false）-> A 解锁「龙王」。
  const luDongbinUsers = new Set<string>();
  const luDongbinCulpritsByVictim = new Map<string, Map<string, number>>();
  const dragonKingUsers = new Set<string>();
  const sortedInteractions = [...input.currentWeekCardInteractions].sort((a, b) => a.atMs - b.atMs);
  const earliestPositiveAt = new Map<string, number>();
  for (const evt of sortedInteractions) {
    if (evt.actorId === evt.targetId) continue;
    if (evt.polarity === 'positive') {
      const pairKey = `${evt.actorId}->${evt.targetId}`;
      if (!earliestPositiveAt.has(pairKey)) {
        earliestPositiveAt.set(pairKey, evt.atMs);
      }
    } else if (evt.polarity === 'negative') {
      // 检查是否构成对吕洞宾触发者的成功复仇（龙王）
      const culprits = luDongbinCulpritsByVictim.get(evt.actorId);
      const betrayedAt = culprits?.get(evt.targetId);
      if (betrayedAt !== undefined && evt.atMs > betrayedAt && evt.applied !== false) {
        dragonKingUsers.add(evt.actorId);
      }

      // 检查是否触发吕洞宾
      const reversePairKey = `${evt.targetId}->${evt.actorId}`;
      const helpedAt = earliestPositiveAt.get(reversePairKey);
      if (helpedAt !== undefined && evt.atMs > helpedAt) {
        luDongbinUsers.add(evt.targetId);
        let map = luDongbinCulpritsByVictim.get(evt.targetId);
        if (!map) {
          map = new Map();
          luDongbinCulpritsByVictim.set(evt.targetId, map);
        }
        if (!map.has(evt.actorId)) {
          map.set(evt.actorId, evt.atMs);
        }
      }
    }
  }

  const getWeekTotal = (userId: string, weekKey: string, includeActive = false): number => {
    const metrics = metricsByUser.get(userId)!;
    const recorded =
      (metrics.recordedByWeek.get(weekKey) ?? 0) +
      (includeActive && weekKey === currentWeekKey ? metrics.activeCurrentWeekSeconds : 0);
    const manual = input.manualAdjustmentsByUserWeek.get(`${userId}:${weekKey}`) ?? 0;
    const ent = input.entertainmentByUserWeek.get(`${userId}:${weekKey}`) ?? 0;
    return comprehensiveDurationSeconds(recorded, manual, ent);
  };

  const totalCatalogCards = input.totalCatalogCards ?? DEFAULT_CARD_CATALOG_SIZE;
  const releaseContributors = input.releaseContributors ?? [];
  const results = new Map<string, MemberTitleEvaluation>();
  const remainingWeekSeconds = Math.max(0, Math.floor((currentWeekEndMs - nowMs) / 1000));

  // 预先汇总全工作室上周/本周综合时长，用于「体力不支」（垫底）与「感到不安」（落后排行榜上一名 > 5h）
  const prevPunchedTotals: number[] = [];
  const curPunchedTotals: number[] = [];
  for (const m of input.members) {
    const met = metricsByUser.get(m.id)!;
    const existed = !m.createdAt || m.createdAt.getTime() < prevWeek1EndMs;
    const prevRec = met.recordedByWeek.get(prevWeek1Key) ?? 0;
    if (existed && prevRec > 0) {
      prevPunchedTotals.push(getWeekTotal(m.id, prevWeek1Key));
    }
    const curRec = (met.recordedByWeek.get(currentWeekKey) ?? 0) + met.activeCurrentWeekSeconds;
    if (curRec > 0) {
      curPunchedTotals.push(getWeekTotal(m.id, currentWeekKey, true));
    }
  }
  const prevMinTotal = prevPunchedTotals.length >= 2 ? Math.min(...prevPunchedTotals) : null;
  const prevMaxTotal = prevPunchedTotals.length >= 2 ? Math.max(...prevPunchedTotals) : null;
  const hasPrevStaminaSpread =
    prevMinTotal !== null && prevMaxTotal !== null && prevMinTotal < prevMaxTotal;
  const sortedDistinctPrevTotals = [...new Set(prevPunchedTotals)].sort((a, b) => a - b);
  const sortedDistinctCurTotals = [...new Set(curPunchedTotals)].sort((a, b) => a - b);
  const computeGapToPrevRank = (distinctAsc: number[], myTotal: number): number => {
    const nextHigher = distinctAsc.find((v) => v > myTotal);
    return nextHigher !== undefined ? nextHigher - myTotal : 0;
  };

  for (const member of input.members) {
    const metrics = metricsByUser.get(member.id)!;
    const goalSeconds = weeklyGoalSeconds(member.enrollYear);
    const persistentSet = new Set(member.persistentTitleIds ?? []);
    const hiddenSet = new Set(member.hiddenTitleIds ?? []);

    const prev1Recorded = metrics.recordedByWeek.get(prevWeek1Key) ?? 0;
    const curWeekRecorded =
      (metrics.recordedByWeek.get(currentWeekKey) ?? 0) + metrics.activeCurrentWeekSeconds;

    // 1. 打卡之星
    const topGradeDays = new Set<string>();
    for (const [dKey, sec] of metrics.dailySeconds.entries()) {
      if (sec <= 0) continue;
      const maxSec = gradeDailyMax.get(`${member.enrollYear}:${dKey}`) ?? 0;
      if (maxSec > 0 && sec >= maxSec) {
        topGradeDays.add(dKey);
      }
    }
    const punchStarRes = bestRecentConsecutiveStreak(topGradeDays, todayKey, 30, 6);

    // 2. 全勤之星
    const curWeekDaysOver1h = currentWeekDayKeys.filter(
      (d) => (metrics.dailySeconds.get(d) ?? 0) >= ONE_HOUR_SECONDS,
    ).length;
    const prevWeekDaysOver1h = prevWeek1DayKeys.filter(
      (d) => (metrics.dailySeconds.get(d) ?? 0) >= ONE_HOUR_SECONDS,
    ).length;
    const weeklyPerfectUnlocked = curWeekDaysOver1h >= 7 || prevWeekDaysOver1h >= 7;

    // 3. 全勤之王
    const curMonthDaysOver1h = curMonthDayKeys.filter(
      (d) => (metrics.dailySeconds.get(d) ?? 0) >= ONE_HOUR_SECONDS,
    ).length;
    const prevMonthDaysOver1h = prevMonthDayKeys.filter(
      (d) => (metrics.dailySeconds.get(d) ?? 0) >= ONE_HOUR_SECONDS,
    ).length;
    const monthlyPerfectUnlocked =
      curMonthDaysOver1h >= curMonthDaysCount || prevMonthDaysOver1h >= prevMonthDaysCount;

    // 4. 夜猫子
    const nightOwlRes = bestRecentConsecutiveStreak(metrics.nightOwlDays, todayKey, 30, 1);

    // 5. 早起鸟
    const earlyBirdRes = bestRecentConsecutiveStreak(metrics.earlyBirdDays, todayKey, 30, 1);

    // 6. 传奇耐通王
    const allNighterDays = new Set<string>();
    for (const [dKey, sec] of metrics.overnightSeconds.entries()) {
      if (sec >= FOUR_HOURS_SECONDS) {
        allNighterDays.add(dKey);
      }
    }
    const allNighterRes = bestRecentConsecutiveStreak(allNighterDays, todayKey, 30, 6);

    // 7. 卡点王
    const prev1Total = getWeekTotal(member.id, prevWeek1Key);
    const prev2Total = getWeekTotal(member.id, prevWeek2Key);
    const prev1Hit = prev1Total >= goalSeconds && prev1Total <= goalSeconds + ONE_HOUR_SECONDS;
    const prev2Hit = prev2Total >= goalSeconds && prev2Total <= goalSeconds + ONE_HOUR_SECONDS;
    const deadlineMasterUnlocked = prev1Hit && prev2Hit;

    // 8. 金将军
    const curWeekDaysOver5h = currentWeekDayKeys.filter(
      (d) => (metrics.dailySeconds.get(d) ?? 0) >= FIVE_HOURS_SECONDS,
    ).length;
    const prevWeekDaysOver5h = prevWeek1DayKeys.filter(
      (d) => (metrics.dailySeconds.get(d) ?? 0) >= FIVE_HOURS_SECONDS,
    ).length;
    const generalJinUnlocked = curWeekDaysOver5h >= 7 || prevWeekDaysOver5h >= 7;

    // 9. 想吃紫蛋了
    const existedLastWeek = !member.createdAt || member.createdAt.getTime() < prevWeek1EndMs;
    const purpleEggActive = existedLastWeek && prev1Total < goalSeconds;

    // 10. 吕洞宾
    const luDongbinUnlocked = luDongbinUsers.has(member.id);

    // 11. 相思了
    const currentWeekTotal = getWeekTotal(member.id, currentWeekKey, true);
    const remainingGoalSeconds = Math.max(0, goalSeconds - currentWeekTotal);
    const resolvePressureRatio = () => {
      if (remainingGoalSeconds <= 0) {
        return 0;
      }
      if (remainingWeekSeconds <= 0) {
        return 1;
      }
      return remainingGoalSeconds / remainingWeekSeconds;
    };
    const pressureRatio = resolvePressureRatio();
    const lovesickActive = remainingGoalSeconds > 0 && pressureRatio >= 0.3;

    // 14. 差一步美满（与周考核结算口径一致，按年级目标自适应综合时长：goal - 1h < prev1Total < goal）
    const almostPerfectUnlocked =
      existedLastWeek &&
      prev1Total > goalSeconds - ONE_HOUR_SECONDS &&
      prev1Total < goalSeconds;

    // 15 & 16. 赌王（每独立 5 连胜 +1，长期保留）/ 求求你戒赌吧（每独立 5 连败 +1，永久强制展示直至下次赌赢解除）
    const gambleEvents = [...(input.gambleEventsByUser?.get(member.id) ?? [])].sort(
      (a, b) => a.atMs - b.atMs,
    );
    let maxWinStreak = 0;
    let maxLoseStreak = 0;
    let curWinStreak = 0;
    let curLoseStreak = 0;
    let winBucket = 0;
    let loseBucket = 0;
    const gambleWinStreakKeys: string[] = [];
    const gambleLoseStreakKeys: string[] = [];
    for (const ge of gambleEvents) {
      if (ge.won) {
        curWinStreak += 1;
        winBucket += 1;
        curLoseStreak = 0;
        loseBucket = 0;
        if (curWinStreak > maxWinStreak) maxWinStreak = curWinStreak;
        if (winBucket === 5) {
          gambleWinStreakKeys.push(`win-streak:${ge.atMs}`);
          winBucket = 0;
        }
      } else {
        curLoseStreak += 1;
        loseBucket += 1;
        curWinStreak = 0;
        winBucket = 0;
        if (curLoseStreak > maxLoseStreak) maxLoseStreak = curLoseStreak;
        if (loseBucket === 5) {
          gambleLoseStreakKeys.push(`lose-streak:${ge.atMs}`);
          loseBucket = 0;
        }
      }
    }
    const gambleKingUnlocked = maxWinStreak >= 5 || persistentSet.has('gamble-king');
    const quitGamblingUnlocked = curLoseStreak >= 5;

    // 天使 / 魔鬼按不重叠的发动轮次累计，薛定谔的圣洁按不重叠的双卡配对累计。
    const angelDevilEvents = [...(input.angelDevilEventsByUser?.get(member.id) ?? [])].sort(
      (a, b) => a.atMs - b.atMs || a.receiptKey.localeCompare(b.receiptKey),
    );
    const seenAngelDevilKeys = new Set<string>();
    const angelEvents: TitleEngineAngelDevilEvent[] = [];
    const devilEvents: TitleEngineAngelDevilEvent[] = [];
    for (const event of angelDevilEvents) {
      if (seenAngelDevilKeys.has(event.receiptKey)) continue;
      seenAngelDevilKeys.add(event.receiptKey);
      (event.kind === CardAlignment.Angel ? angelEvents : devilEvents).push(event);
    }
    // 仅在单卡称号批次中按人数门槛筛选（天使 ≥3 人、魔鬼 ≥2 名队友）；薛定谔的圣洁仅要求双卡均真实生效（affectedCount > 0）
    const qualifiedAngelEvents = angelEvents.filter((event) => event.affectedCount >= 3);
    const qualifiedDevilEvents = devilEvents.filter((event) => event.affectedCount >= 2);
    const angelBatchKeys = qualifiedAngelEvents
      .filter((_, i) => (i + 1) % 3 === 0)
      .map((event) => `angel:batch:${event.receiptKey}`);
    const devilBatchKeys = qualifiedDevilEvents
      .filter((_, i) => (i + 1) % 2 === 0)
      .map((event) => `devil:batch:${event.receiptKey}`);
    const schrodingerPairKeys: string[] = [];
    let angelIndex = 0;
    let devilIndex = 0;
    while (angelIndex < angelEvents.length && devilIndex < devilEvents.length) {
      const angel = angelEvents[angelIndex];
      const devil = devilEvents[devilIndex];
      const gap = angel.atMs - devil.atMs;
      if (gap < -DAY_MS) {
        angelIndex += 1;
      } else if (gap > DAY_MS) {
        devilIndex += 1;
      } else {
        schrodingerPairKeys.push(`schrodinger:${angel.receiptKey}:${devil.receiptKey}`);
        angelIndex += 1;
        devilIndex += 1;
      }
    }

    const angelUnlocked = angelBatchKeys.length > 0 || persistentSet.has('angel');
    const devilUnlocked = devilBatchKeys.length > 0 || persistentSet.has('devil');
    const schrodingerUnlocked = schrodingerPairKeys.length > 0 || persistentSet.has('schrodinger-holiness');
    let schrodingerProgressText = '待在 24 小时内有效发动天使卡与万箭穿心';
    const latestAngelDevilEvent = angelDevilEvents.at(-1);
    if (schrodingerUnlocked) {
      schrodingerProgressText = '已解锁（长期保留）';
    } else if (latestAngelDevilEvent && nowMs - latestAngelDevilEvent.atMs <= DAY_MS) {
      schrodingerProgressText = latestAngelDevilEvent.kind === CardAlignment.Angel
        ? '已有效发动天使卡，等待 24 小时内有效发动万箭穿心'
        : '已有效发动万箭穿心，等待 24 小时内有效发动天使卡';
    }

    // 17. 龙王
    const dragonKingUnlocked = dragonKingUsers.has(member.id);

    // 18. 快思了（上周纯真实打卡为 0 且非本周新成员，自动强制亮牌）
    const almostGoneActive = existedLastWeek && prev1Recorded === 0;

    // 19. 贡献王（连续 3 次版本更新提交合并 PR，长期保留）
    const contribRes = hasConsecutiveReleaseContributions(
      releaseContributors,
      member.githubUsername,
      3,
    );
    const contributorKingUnlocked = contribRes.unlocked || persistentSet.has('contributor-king');

    // 20. 自古枪兵幸运e（抽 SSR 触发大保底，长期保留，每次触发按 receiptKey 累计升阶）
    const ssrPityReceiptKeys = input.ssrPityReceiptKeysByUser?.get(member.id) ?? [];
    const lancerLuckEUnlocked =
      ssrPityReceiptKeys.length > 0 ||
      (input.ssrPityUsers?.has(member.id) ?? false) ||
      persistentSet.has('lancer-luck-e');

    // 21 & 22. 收集者 / 收集之王（图鉴去重种类数，长期保留）
    const discoveredCount = member.discoveredCardCount ?? 0;
    const cardCollectorUnlocked = discoveredCount >= 5 || persistentSet.has('card-collector');
    const collectionKingUnlocked =
      discoveredCount >= totalCatalogCards || persistentSet.has('collection-king');

    // 11 & 23. 三好学生 & 最老实之人（共用 PR #13 课表快照 + 同年级课表 + 标准教学作息三级评估）
    const gradePeers = schedulesByGrade.get(member.enrollYear) ?? [];
    const curClassEval = evaluateClassAttendanceWeek(
      member,
      currentWeekDayKeys,
      metrics,
      gradePeers,
    );
    const prevClassEval = evaluateClassAttendanceWeek(
      member,
      prevWeek1DayKeys,
      metrics,
      gradePeers,
    );
    const mostHonestUnlocked = curClassEval.honestQualified || prevClassEval.honestQualified;
    // 三好学生：上周有有效打卡（≥ 1h，避免一整周不打卡误拿）且上周所有上课期间重叠 ≤ 5 分钟（零课中打卡）
    const GOOD_STUDENT_GRACE_SECONDS = 300;
    const goodStudentUnlocked =
      prev1Recorded >= ONE_HOUR_SECONDS &&
      prevClassEval.classDays > 0 &&
      prevClassEval.totalClassOverlapSec <= GOOD_STUDENT_GRACE_SECONDS;
    const formatClassFallbackLabel = (mode: ScheduleResolveMode): string =>
      {
        if (mode === 'grade-fallback') {
          return '未导课表（按同年级课表兜底）· ';
        }
        if (mode === 'standard-fallback') {
          return '未导课表（按标准教学时段兜底）· ';
        }
        return '';
      };
    const curFallbackLabel = formatClassFallbackLabel(curClassEval.mode);
    // 按实际触发周对应的课表解析模式生成兜底文案，避免刚导课表或开学首周出现口径错位
    const resolveMostHonestFallbackLabel = () => {
      if (curClassEval.honestQualified) {
        return curClassEval.mode;
      }
      if (prevClassEval.honestQualified) {
        return prevClassEval.mode;
      }
      return curClassEval.mode;
    };
    const mostHonestFallbackLabel = formatClassFallbackLabel(
      resolveMostHonestFallbackLabel(),
    );
    const goodStudentFallbackLabel = formatClassFallbackLabel(
      goodStudentUnlocked ? prevClassEval.mode : curClassEval.mode,
    );

    // 24. 神（单周纯真实打卡时长超过 50 小时）& 25. McGrady Time（单周纯真实打卡时长达到 35 小时）
    const bestRecordedWeekSec = Math.max(curWeekRecorded, prev1Recorded);
    const punchGodUnlocked =
      curWeekRecorded > FIFTY_HOURS_SECONDS || prev1Recorded > FIFTY_HOURS_SECONDS;
    const mcgradyTimeUnlocked =
      curWeekRecorded >= THIRTY_FIVE_HOURS_SECONDS || prev1Recorded >= THIRTY_FIVE_HOURS_SECONDS;

    // 26. 体力不支（上周已入驻且有有效打卡成员中综合时长垫底，强制亮牌）
    const lowStaminaActive =
      existedLastWeek &&
      prev1Recorded > 0 &&
      hasPrevStaminaSpread &&
      prev1Total === prevMinTotal;

    // 27. 感到不安（单周综合打卡时长落后排行榜紧邻上一名超过 5 小时）
    const curRankGapSec =
      curWeekRecorded > 0 ? computeGapToPrevRank(sortedDistinctCurTotals, currentWeekTotal) : 0;
    const prevRankGapSec =
      existedLastWeek && prev1Recorded > 0
        ? computeGapToPrevRank(sortedDistinctPrevTotals, prev1Total)
        : 0;
    const maxRankGapSec = Math.max(curRankGapSec, prevRankGapSec);
    const uneasyUnlocked =
      curRankGapSec > FIVE_HOURS_SECONDS || prevRankGapSec > FIVE_HOURS_SECONDS;

    const goalHours = Math.round(goalSeconds / 3600);
    const statusById = buildTitleStatusById({
      curClassEval,
      prevClassEval,
      goodStudentUnlocked,
      mostHonestUnlocked,
      curFallbackLabel,
      mostHonestFallbackLabel,
      goodStudentFallbackLabel,
      purpleEggActive,
      prev1Total,
      goalHours,
      existedLastWeek,
      lowStaminaActive,
      prev1Recorded,
      almostGoneActive,
      uneasyUnlocked,
      maxRankGapSec,
      curRankGapSec,
      deadlineMasterUnlocked,
      prev1Hit,
      dragonKingUnlocked,
      luDongbinUnlocked,
      contributorKingUnlocked,
      githubUsername: member.githubUsername,
      contribRes,
      punchGodUnlocked,
      bestRecordedWeekSec,
      curWeekRecorded,
      mcgradyTimeUnlocked,
      punchStarRes,
      monthlyPerfectUnlocked,
      curMonthDaysOver1h,
      curMonthDaysCount,
      collectionKingUnlocked,
      totalCatalogCards,
      discoveredCount,
      generalJinUnlocked,
      curWeekDaysOver5h,
      allNighterRes,
      gambleKingUnlocked,
      curWinStreak,
      maxWinStreak,
      schrodingerUnlocked,
      schrodingerProgressText,
      devilUnlocked,
      qualifiedDevilEvents,
      angelUnlocked,
      qualifiedAngelEvents,
      weeklyPerfectUnlocked,
      curWeekDaysOver1h,
      almostPerfectUnlocked,
      lancerLuckEUnlocked,
      earlyBirdRes,
      nightOwlRes,
      cardCollectorUnlocked,
      quitGamblingUnlocked,
      curLoseStreak,
      maxLoseStreak,
      lovesickActive,
      remainingGoalSeconds,
      pressureRatio,
    });


    const curMonthKey = `${nowParts.year}-${pad2(nowParts.month)}`;
    const prevMonthKey = `${prevYear}-${pad2(prevMonth)}`;
    const memberExistingByTitle = input.existingAchievementKeysByUser?.get(member.id);

    // 为全部 29 项称号提取本次评估窗口内命中的幂等达成键（用于 5 进制逢 5 进 1 升阶计数）
    const resolveDetectedKeysByTitleId = () => {
      if (ssrPityReceiptKeys.length > 0) {
        return ssrPityReceiptKeys.map((rk) => `ssr-pity:${rk}`);
      }
      if (input.ssrPityUsers?.has(member.id)) {
        return ['ssr-pity:legacy'];
      }
      return [];
    };
    const detectedKeysByTitleId: Record<string, string[]> = {
      'punch-god': [
        ...(curWeekRecorded > FIFTY_HOURS_SECONDS ? [`week:${currentWeekKey}`] : []),
        ...(prev1Recorded > FIFTY_HOURS_SECONDS ? [`week:${prevWeek1Key}`] : []),
      ],
      'punch-star': extractNonOverlappingStreakKeys(
        topGradeDays,
        3,
        memberExistingByTitle?.get('punch-star'),
      ),
      'mcgrady-time': [
        ...(curWeekRecorded >= THIRTY_FIVE_HOURS_SECONDS ? [`week:${currentWeekKey}`] : []),
        ...(prev1Recorded >= THIRTY_FIVE_HOURS_SECONDS ? [`week:${prevWeek1Key}`] : []),
      ],
      'contributor-king': contribRes.streakKeys,
      'monthly-perfect': [
        ...(curMonthDaysOver1h >= curMonthDaysCount ? [`month:${curMonthKey}`] : []),
        ...(prevMonthDaysOver1h >= prevMonthDaysCount ? [`month:${prevMonthKey}`] : []),
      ],
      'collection-king': collectionKingUnlocked ? ['once'] : [],
      'general-jin': [
        ...(curWeekDaysOver5h >= 7 ? [`week:${currentWeekKey}`] : []),
        ...(prevWeekDaysOver5h >= 7 ? [`week:${prevWeek1Key}`] : []),
      ],
      'legend-allnighter': extractNonOverlappingStreakKeys(
        allNighterDays,
        3,
        memberExistingByTitle?.get('legend-allnighter'),
      ),
      'gamble-king': gambleWinStreakKeys,
      'schrodinger-holiness': schrodingerPairKeys,
      devil: devilBatchKeys,
      angel: angelBatchKeys,
      'most-honest': [
        ...(curClassEval.honestQualified ? [`week:${currentWeekKey}`] : []),
        ...(prevClassEval.honestQualified ? [`week:${prevWeek1Key}`] : []),
      ],
      'weekly-perfect': [
        ...(curWeekDaysOver1h >= 7 ? [`week:${currentWeekKey}`] : []),
        ...(prevWeekDaysOver1h >= 7 ? [`week:${prevWeek1Key}`] : []),
      ],
      'good-student': goodStudentUnlocked ? [`week:${prevWeek1Key}`] : [],
      'dragon-king': dragonKingUnlocked ? [`week:${currentWeekKey}`] : [],
      'deadline-master': deadlineMasterUnlocked ? [`week:${prevWeek1Key}`] : [],
      'lu-dongbin': luDongbinUnlocked ? [`week:${currentWeekKey}`] : [],
      'almost-perfect': almostPerfectUnlocked ? [`week:${prevWeek1Key}`] : [],
      'lancer-luck-e':
        resolveDetectedKeysByTitleId(),
      'early-bird': extractNonOverlappingStreakKeys(
        metrics.earlyBirdDays,
        3,
        memberExistingByTitle?.get('early-bird'),
      ),
      'night-owl': extractNonOverlappingStreakKeys(
        metrics.nightOwlDays,
        3,
        memberExistingByTitle?.get('night-owl'),
      ),
      'card-collector': cardCollectorUnlocked ? ['once'] : [],
      // 感到不安保留本周实时亮牌提示，但永久成就累计仅按已结算的上周记账，避免周一瞬时落差全员误 +1
      uneasy: prevRankGapSec > FIVE_HOURS_SECONDS ? [`week:${prevWeek1Key}`] : [],
      'quit-gambling': gambleLoseStreakKeys,
      lovesick: lovesickActive ? [`week:${currentWeekKey}`] : [],
      'almost-gone': almostGoneActive ? [`week:${prevWeek1Key}`] : [],
      'low-stamina': lowStaminaActive ? [`week:${prevWeek1Key}`] : [],
      'purple-egg': purpleEggActive ? [`week:${prevWeek1Key}`] : [],
    };

    const newAchievementRecords: NewTitleAchievementRecord[] = [];
    const statusWithCounts: Record<
      string,
      { unlocked: boolean; unlockCount: number; progressText?: string }
    > = {};

    for (const def of TITLE_CATALOG) {
      const base = statusById[def.id] ?? { unlocked: false };
      const existingKeys = memberExistingByTitle?.get(def.id) ?? new Set<string>();
      const detectedKeys = detectedKeysByTitleId[def.id] ?? [];

      if (!def.stackable) {
        const hasEver = existingKeys.size > 0 || detectedKeys.length > 0 || base.unlocked || persistentSet.has(def.id);
        if (hasEver && existingKeys.size === 0) {
          newAchievementRecords.push({ titleId: def.id, occurrenceKey: 'once' });
        }
        statusWithCounts[def.id] = {
          unlocked: base.unlocked,
          unlockCount: hasEver ? 1 : 0,
          progressText: base.progressText,
        };
      } else {
        const merged = new Set<string>(existingKeys);
        for (const key of detectedKeys) {
          if (!merged.has(key)) {
            merged.add(key);
            newAchievementRecords.push({ titleId: def.id, occurrenceKey: key });
          }
        }
        // 兼容历史已写入 persistentTitleIds 或当前生效但尚未回溯出细粒度 key 的旧记录
        const minCount = base.unlocked || persistentSet.has(def.id) ? 1 : 0;
        statusWithCounts[def.id] = {
          unlocked: base.unlocked,
          unlockCount: Math.max(merged.size, minCount),
          progressText: base.progressText,
        };
      }
    }

    const newlyUnlockedPersistentTitleIds = TITLE_CATALOG.filter(
      (def) => def.persistent && statusById[def.id]?.unlocked && !persistentSet.has(def.id),
    ).map((def) => def.id);

    const projected = projectMemberTitleDisplay(
      statusWithCounts,
      member.equippedTitleId ?? null,
      [...hiddenSet],
    );

    results.set(member.id, {
      ...projected,
      newlyUnlockedPersistentTitleIds,
      newAchievementRecords,
    });
  }

  return results;
}
