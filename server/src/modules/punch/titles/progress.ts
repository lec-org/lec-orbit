import type { ClassAttendanceWeekEval } from './schedule.js';

interface Streak3 {
  qualified3: boolean;
  currentStreak: number;
}

export interface TitleStatusInput {
  curClassEval: ClassAttendanceWeekEval;
  prevClassEval: ClassAttendanceWeekEval;
  goodStudentUnlocked: boolean;
  mostHonestUnlocked: boolean;
  curFallbackLabel: string;
  mostHonestFallbackLabel: string;
  goodStudentFallbackLabel: string;
  purpleEggActive: boolean;
  prev1Total: number;
  goalHours: number;
  existedLastWeek: boolean;
  lowStaminaActive: boolean;
  prev1Recorded: number;
  almostGoneActive: boolean;
  uneasyUnlocked: boolean;
  maxRankGapSec: number;
  curRankGapSec: number;
  deadlineMasterUnlocked: boolean;
  prev1Hit: boolean;
  dragonKingUnlocked: boolean;
  luDongbinUnlocked: boolean;
  contributorKingUnlocked: boolean;
  githubUsername?: string | null;
  contribRes: { currentStreak: number };
  punchGodUnlocked: boolean;
  bestRecordedWeekSec: number;
  curWeekRecorded: number;
  mcgradyTimeUnlocked: boolean;
  punchStarRes: Streak3;
  monthlyPerfectUnlocked: boolean;
  curMonthDaysOver1h: number;
  curMonthDaysCount: number;
  collectionKingUnlocked: boolean;
  totalCatalogCards: number;
  discoveredCount: number;
  generalJinUnlocked: boolean;
  curWeekDaysOver5h: number;
  allNighterRes: Streak3;
  gambleKingUnlocked: boolean;
  curWinStreak: number;
  maxWinStreak: number;
  schrodingerUnlocked: boolean;
  schrodingerProgressText: string;
  devilUnlocked: boolean;
  qualifiedDevilEvents: readonly unknown[];
  angelUnlocked: boolean;
  qualifiedAngelEvents: readonly unknown[];
  weeklyPerfectUnlocked: boolean;
  curWeekDaysOver1h: number;
  almostPerfectUnlocked: boolean;
  lancerLuckEUnlocked: boolean;
  earlyBirdRes: Streak3;
  nightOwlRes: Streak3;
  cardCollectorUnlocked: boolean;
  quitGamblingUnlocked: boolean;
  curLoseStreak: number;
  maxLoseStreak: number;
  lovesickActive: boolean;
  remainingGoalSeconds: number;
  pressureRatio: number;
}

export function buildTitleStatusById(input: TitleStatusInput): Record<string, { unlocked: boolean; progressText?: string }> {
  const {
    curClassEval, prevClassEval, goodStudentUnlocked, mostHonestUnlocked,
    curFallbackLabel, mostHonestFallbackLabel, goodStudentFallbackLabel,
    purpleEggActive, prev1Total, goalHours, existedLastWeek,
    lowStaminaActive, prev1Recorded, almostGoneActive, uneasyUnlocked,
    maxRankGapSec, curRankGapSec, deadlineMasterUnlocked, prev1Hit,
    dragonKingUnlocked, luDongbinUnlocked, contributorKingUnlocked,
    githubUsername, contribRes, punchGodUnlocked, bestRecordedWeekSec,
    curWeekRecorded, mcgradyTimeUnlocked, punchStarRes, monthlyPerfectUnlocked,
    curMonthDaysOver1h, curMonthDaysCount, collectionKingUnlocked,
    totalCatalogCards, discoveredCount, generalJinUnlocked, curWeekDaysOver5h,
    allNighterRes, gambleKingUnlocked, curWinStreak, maxWinStreak,
    schrodingerUnlocked, schrodingerProgressText, devilUnlocked,
    qualifiedDevilEvents, angelUnlocked, qualifiedAngelEvents,
    weeklyPerfectUnlocked, curWeekDaysOver1h, almostPerfectUnlocked,
    lancerLuckEUnlocked, earlyBirdRes, nightOwlRes, cardCollectorUnlocked,
    quitGamblingUnlocked, curLoseStreak, maxLoseStreak, lovesickActive,
    remainingGoalSeconds, pressureRatio,
  } = input;
  const GOOD_STUDENT_GRACE_SECONDS = 300;

  const getPurpleEggProgress = () => {
    if (purpleEggActive) {
      return `上周完成 ${(prev1Total / 3600).toFixed(1)}h / ${goalHours}h`;
    }
    if (existedLastWeek) {
      return '上周已顺利达标';
    }
    return '新成员首周免挂紫蛋';
  };
  const getLowStaminaProgress = () => {
    if (lowStaminaActive) {
      return `上周综合时长 ${(prev1Total / 3600).toFixed(1)}h，为有效打卡成员垫底`;
    }
    if (!existedLastWeek) {
      return '新成员首周免挂预警';
    }
    if (prev1Recorded === 0) {
      return '上周无打卡记录（计入快思了）';
    }
    return `上周综合时长 ${(prev1Total / 3600).toFixed(1)}h（未垫底）`;
  };
  const getAlmostGoneProgress = () => {
    if (almostGoneActive) {
      return '上周连续一整周 0 打卡记录';
    }
    if (existedLastWeek) {
      return '上周已有有效打卡记录';
    }
    return '新成员首周免挂预警';
  };
  const getUneasyProgress = () => {
    if (uneasyUnlocked) {
      return `落后排行榜上一名 ${(maxRankGapSec / 3600).toFixed(1)}h（> 5h）`;
    }
    if (curRankGapSec > 0) {
      return `当前落后上一名 ${(curRankGapSec / 3600).toFixed(1)}h / 5h`;
    }
    return '当前稳居前列或暂无有效差距';
  };
  const getDeadlineMasterProgress = () => {
    if (deadlineMasterUnlocked) {
      return '已连续 2 周精准压线';
    }
    if (prev1Hit) {
      return '上周已压线（1/2 周）';
    }
    return `目标区间 ${goalHours}–${goalHours + 1} 小时`;
  };
  const getDragonKingProgress = () => {
    if (dragonKingUnlocked) {
      return '本周已对吕洞宾触发者成功反击';
    }
    if (luDongbinUnlocked) {
      return '已触发吕洞宾，等待成功反击施害者';
    }
    return '需先获得「吕洞宾」称号再成功反击';
  };
  const getGoodStudentProgress = () => {
    if (goodStudentUnlocked) {
      return `${goodStudentFallbackLabel}上周上课期间零打卡，荣获三好学生`;
    }
    if (curClassEval.classDays === 0) {
      return `${curFallbackLabel}本周暂无排课`;
    }
    if (curClassEval.totalClassOverlapSec > GOOD_STUDENT_GRACE_SECONDS) {
      return `${curFallbackLabel}本周已在课中打卡 ${Math.round(curClassEval.totalClassOverlapSec / 60)} 分钟`;
    }
    return `${curFallbackLabel}本周目前课中零打卡（需整周保持且周打卡 ≥ 1h）`;
  };
  const getMostHonestProgress = () => {
    if (mostHonestUnlocked) {
      return `${mostHonestFallbackLabel}已达成每天上课期间猛猛打卡`;
    }
    if (curClassEval.classDays === 0) {
      return `${curFallbackLabel}本周暂无排课`;
    }
    return `${curFallbackLabel}本周 ${curClassEval.honestHitDays}/${curClassEval.classDays} 个上课日达标`;
  };
  const resolveProgressText = () => {
    if (contributorKingUnlocked) {
      return '已达成连续 3 次发版合并 PR（长期保留）';
    }
    if (!githubUsername) {
      return '未绑定 GitHub 账号（绑定后自动统计 PR）';
    }
    return `当前连续参与 ${Math.min(3, contribRes.currentStreak)}/3 个版本`;
  };
  const statusById: Record<string, { unlocked: boolean; progressText?: string }> = {
    'punch-god': {
      unlocked: punchGodUnlocked,
      progressText: punchGodUnlocked
        ? `已封神（最高单周纯打卡 ${(bestRecordedWeekSec / 3600).toFixed(1)}h）`
        : `本周纯打卡 ${(curWeekRecorded / 3600).toFixed(1)}h / 50h`,
    },
    'mcgrady-time': {
      unlocked: mcgradyTimeUnlocked,
      progressText: mcgradyTimeUnlocked
        ? `已进入麦迪时刻（最高单周纯打卡 ${(bestRecordedWeekSec / 3600).toFixed(1)}h）`
        : `本周纯打卡 ${(curWeekRecorded / 3600).toFixed(1)}h / 35h`,
    },
    'punch-star': {
      unlocked: punchStarRes.qualified3,
      progressText: punchStarRes.qualified3
        ? '已达成连续 3 天年级榜首'
        : `当前连霸 ${Math.min(3, punchStarRes.currentStreak)}/3 天`,
    },
    'contributor-king': {
      unlocked: contributorKingUnlocked,
      progressText: resolveProgressText(),
    },
    'monthly-perfect': {
      unlocked: monthlyPerfectUnlocked,
      progressText: monthlyPerfectUnlocked
        ? '已达成整月全勤'
        : `本月已达标 ${curMonthDaysOver1h}/${curMonthDaysCount} 天`,
    },
    'collection-king': {
      unlocked: collectionKingUnlocked,
      progressText: collectionKingUnlocked
        ? `已集齐全部 ${totalCatalogCards} 种卡片（长期保留）`
        : `当前已收集 ${Math.min(totalCatalogCards, discoveredCount)}/${totalCatalogCards} 种卡片`,
    },
    'general-jin': {
      unlocked: generalJinUnlocked,
      progressText: generalJinUnlocked
        ? '已达成整周每日 5 小时'
        : `本周 ${curWeekDaysOver5h}/7 天超过 5 小时`,
    },
    'legend-allnighter': {
      unlocked: allNighterRes.qualified3,
      progressText: allNighterRes.qualified3
        ? '已达成连续 3 天通宵战绩'
        : `当前连续 ${Math.min(3, allNighterRes.currentStreak)}/3 天`,
    },
    'gamble-king': {
      unlocked: gambleKingUnlocked,
      progressText: gambleKingUnlocked
        ? '已达成 5 连胜赌神战绩（长期保留）'
        : `当前连胜 ${Math.min(5, curWinStreak)}/5 次（历史最高 ${Math.min(5, maxWinStreak)}/5）`,
    },
    'schrodinger-holiness': {
      unlocked: schrodingerUnlocked,
      progressText: schrodingerProgressText,
    },
    devil: {
      unlocked: devilUnlocked,
      progressText: devilUnlocked
        ? '已解锁（长期保留）'
        : `已有效发动万箭穿心 ${qualifiedDevilEvents.length}/2 次`,
    },
    angel: {
      unlocked: angelUnlocked,
      progressText: angelUnlocked
        ? '已解锁（长期保留）'
        : `已有效发动天使卡 ${qualifiedAngelEvents.length}/3 次`,
    },
    'most-honest': {
      unlocked: mostHonestUnlocked,
      progressText: getMostHonestProgress(),
    },
    'good-student': {
      unlocked: goodStudentUnlocked,
      progressText: getGoodStudentProgress(),
    },
    'weekly-perfect': {
      unlocked: weeklyPerfectUnlocked,
      progressText: weeklyPerfectUnlocked
        ? '已达成整周每日 1 小时'
        : `本周 ${curWeekDaysOver1h}/7 天超过 1 小时`,
    },
    'dragon-king': {
      unlocked: dragonKingUnlocked,
      progressText: getDragonKingProgress(),
    },
    'deadline-master': {
      unlocked: deadlineMasterUnlocked,
      progressText: getDeadlineMasterProgress(),
    },
    'lu-dongbin': {
      unlocked: luDongbinUnlocked,
      progressText: luDongbinUnlocked ? '本周惨遭恩将仇报' : '本周尚未触发卡牌背刺事件',
    },
    'almost-perfect': {
      unlocked: almostPerfectUnlocked,
      progressText: almostPerfectUnlocked
        ? `上周结算综合时长 ${(prev1Total / 3600).toFixed(2)}h，差一步满 ${goalHours}h`
        : `目标区间 ${goalHours - 1}–${goalHours}h（按结算综合时长）`,
    },
    'lancer-luck-e': {
      unlocked: lancerLuckEUnlocked,
      progressText: lancerLuckEUnlocked
        ? '已触发过 SSR 大保底（长期保留）'
        : '尚未触发 70 抽 SSR 大保底',
    },
    'early-bird': {
      unlocked: earlyBirdRes.qualified3,
      progressText: earlyBirdRes.qualified3
        ? '已连续 3 天 9 点前打卡'
        : `当前连续 ${Math.min(3, earlyBirdRes.currentStreak)}/3 天`,
    },
    'night-owl': {
      unlocked: nightOwlRes.qualified3,
      progressText: nightOwlRes.qualified3
        ? '已连续 3 天 21 点后在岗'
        : `当前连续 ${Math.min(3, nightOwlRes.currentStreak)}/3 天`,
    },
    'card-collector': {
      unlocked: cardCollectorUnlocked,
      progressText: cardCollectorUnlocked
        ? `已收集 ${discoveredCount} 种卡片（长期保留）`
        : `当前已收集 ${Math.min(5, discoveredCount)}/5 种卡片`,
    },
    uneasy: {
      unlocked: uneasyUnlocked,
      progressText: getUneasyProgress(),
    },
    'quit-gambling': {
      unlocked: quitGamblingUnlocked,
      progressText: quitGamblingUnlocked
        ? `已连续失败 ${curLoseStreak} 次（持续亮牌，下次赌赢即解除）`
        : `当前连败 ${Math.min(5, curLoseStreak)}/5 次（历史最高 ${Math.min(5, maxLoseStreak)}/5）`,
    },
    lovesick: {
      unlocked: lovesickActive,
      progressText:
        remainingGoalSeconds <= 0
          ? '本周已达标，毫无相思'
          : `当前欠账占比 ${Math.min(100, Math.round(pressureRatio * 100))}%（≥ 30% 触发）`,
    },
    'almost-gone': {
      unlocked: almostGoneActive,
      progressText: getAlmostGoneProgress(),
    },
    'low-stamina': {
      unlocked: lowStaminaActive,
      progressText: getLowStaminaProgress(),
    },
    'purple-egg': {
      unlocked: purpleEggActive,
      progressText: getPurpleEggProgress(),
    },
  };
  return statusById;
}
