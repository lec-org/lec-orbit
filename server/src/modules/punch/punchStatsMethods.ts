import { AssessmentMemberState, AssessmentResultState } from '../../common/business-enums.js';
import { AttendanceState, PunchMemberState } from '../../common/business-enums.js';
/**
 * 周统计、团队排行榜与周考核服务（PostgreSQL TypeORM 版）：
 * - 原生融合 Economy punch_minutes 交易时长与卡牌工坊娱乐时长（含历史周归档与待触发加速结算）；
 * - 内置 60 秒后台周考核观测与跨周自动结算任务（配置 ASSESSMENT_START_WEEK 后自动生效），
 *   与原 LecPunch AssessmentService 100% 规则等价；
 * - 暴露 /stats/* 与 /assessment/* 全部兼容接口。
 */
import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository } from 'typeorm';
import { getShanghaiWeekKey } from '../../common/utils/week-key.js';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { OrbitPermission } from '../auth/auth.types.js';
import { EconomyLedgerService } from '../economy/economy-ledger.service.js';
import {
  PunchAssessmentMembershipEntity,
  PunchAssessmentWeekEntity,
} from './entities/punch-assessment.entities.js';
import {
  PunchAttendanceSessionEntity,
  PunchDurationAdjustmentEntity,
} from './entities/punch-attendance.entities.js';
import { PunchCardGameEntity } from './entities/punch-cards.entities.js';
import { PunchUserEntity } from './entities/punch-core.entities.js';
import {
  ASSESSMENT_SETTLEMENT_DELAY_MS,
  createAssessmentWeek,
  finalizeAssessmentWeek,
  observeAssessmentWeek,
  validateAssessmentStartWeek,
  type AssessmentMemberSnapshot,
  type AssessmentTotals,
  type AssessmentWeekState,
} from './punch-assessment-engine.js';
import { RequirePunchPermissions, PunchAuthGuard, PunchCurrentUser, type PunchAuthUser } from './punch-auth.guard.js';
import { PunchCardsService } from './punch-cards.service.js';
import {
  ATTENDANCE_MAX_SECONDS,
  assessmentEnrollYears,
  comprehensiveDurationSeconds,
  isValidEnrollmentYear,
  mondayKeyToIsoWeek,
  newObjectIdHex,
  parseIsoWeekToMondayKey,
  requiresWeeklyAssessment,
  weeklyGoalSeconds,
} from './punch-shared.util.js';
import { addShanghaiDays } from './punch-title-engine.js';
import { PunchTitlesService } from './punch-titles.service.js';
import { PunchUsersService } from './punch-users.service.js';
import type { PunchStatsAssessmentService } from './punch-stats-assessment.service.js';

const OBSERVE_INTERVAL_MS = 60_000;


export async function punchStatsAssessmentService_getAdminTeamWeeklyDurations(this: PunchStatsAssessmentService, teamId: string, rawWeek?: string, enrollYear?: number) {
    if (rawWeek !== undefined && typeof rawWeek !== 'string') throw new BadRequestException('无效的周标识');
    const weekKey = parseIsoWeekToMondayKey(rawWeek);
    if (!weekKey) throw new BadRequestException('无效的周标识');
    const week = mondayKeyToIsoWeek(weekKey);
    const requestedWeek = rawWeek?.trim().toUpperCase();
    // 共用解析器允许未校验的日期及无第 53 周的年份，往返转换校验实际周一。
    if ((requestedWeek?.includes('W') && requestedWeek !== week) || parseIsoWeekToMondayKey(week) !== weekKey) {
      throw new BadRequestException('无效的周标识');
    }

    const [activeMembers, records, adjustments, entertainment, assessmentWeek] = await Promise.all([
      this.userRepo.find({
        where: { teamId, status: PunchMemberState.Active, logtoUserId: Not(IsNull()) },
        select: { id: true, logtoUserId: true, displayName: true, realName: true, username: true, studentId: true, enrollYear: true },
      }),
      this.sessionRepo.createQueryBuilder('s')
        .select('s.userId', 'userId')
        .addSelect('SUM(CASE WHEN s.status = :completed AND s.durationSeconds >= 0 AND s.durationSeconds < :maxSeconds THEN s.durationSeconds ELSE 0 END)', 'recordedSeconds')
        .addSelect('COUNT(CASE WHEN s.status <> :active THEN 1 END)', 'sessionsCount')
        .where('s.teamId = :teamId AND s.weekKey = :weekKey', { teamId, weekKey })
        .setParameters({ completed: 'completed', active: 'active', maxSeconds: ATTENDANCE_MAX_SECONDS })
        .groupBy('s.userId')
        .getRawMany<{ userId: string; recordedSeconds: string; sessionsCount: string }>(),
      this.adjRepo.createQueryBuilder('a')
        .select('a.userId', 'userId')
        .addSelect('SUM(a.signedDurationSeconds)', 'manualSeconds')
        .addSelect('COUNT(*)', 'adjustmentsCount')
        .where('a.teamId = :teamId AND a.weekKey = :weekKey', { teamId, weekKey })
        .groupBy('a.userId')
        .getRawMany<{ userId: string; manualSeconds: string; adjustmentsCount: string }>(),
      this.loadWeeklyEntertainment(teamId, weekKey),
      this.assessWeekRepo.findOne({ where: { teamId, weekKey } }),
    ]);
    const members = activeMembers.filter((member) => Boolean(member.logtoUserId));
    const refYear = Number(week.slice(0, 4));
    const savedYears = assessmentWeek?.state?.requiredEnrollYears;
    const validSavedYears = Array.isArray(savedYears)
      ? savedYears.filter((year): year is number => isValidEnrollmentYear(year, refYear))
      : [];
    // 先取全队必考届别，筛选年级时保留该届的考核资格。
    const requiredYears = validSavedYears.length > 0
      ? [...new Set(validSavedYears)].sort((a, b) => a - b)
      : assessmentEnrollYears(members.map((member) => member.enrollYear), [], refYear);
    const savedState = assessmentWeek?.state as Partial<AssessmentWeekState> | undefined;
    const savedRoster =
      savedState?.roster && typeof savedState.roster === 'object' ? savedState.roster : undefined;
    const savedOutcomes =
      savedState?.outcomes && typeof savedState.outcomes === 'object' ? savedState.outcomes : undefined;
    const hasSavedRoster = Boolean(savedRoster && Object.keys(savedRoster).length > 0);
    const recordsByUser = new Map(records.map((row) => [row.userId, row]));
    const adjustmentsByUser = new Map(adjustments.map((row) => [row.userId, row]));
    const items = members
      .filter((member) => enrollYear === undefined || member.enrollYear === enrollYear)
      .map((member) => {
        const record = recordsByUser.get(member.id);
        const adjustment = adjustmentsByUser.get(member.id);
        const recordedDurationSeconds = Number(record?.recordedSeconds ?? 0);
        const manualAdjustmentSeconds = Number(adjustment?.manualSeconds ?? 0);
        const effects = entertainment.forMember(member.id, member.logtoUserId);
        const totalDurationSeconds = comprehensiveDurationSeconds(recordedDurationSeconds, manualAdjustmentSeconds, effects.entertainmentSeconds);
        // 优先使用该周考核快照中的已落定结果（outcomes）与名册资格（roster），避免将首次登记免考等成员误判为未达标。
        const outcome = savedOutcomes?.[member.id];
        const roster = savedRoster?.[member.id];
        let isAssessmentRequired: boolean;
        let goal: number;
        let assessmentComplete: boolean;
        if (outcome && outcome.status !== AssessmentResultState.Pending) {
          isAssessmentRequired = outcome.status !== 'exempt';
          const resolveItems = () => {
            if (isAssessmentRequired) {
              if (typeof outcome.goalSeconds === 'number' && outcome.goalSeconds > 0) {
                return outcome.goalSeconds;
              }
              if (typeof roster?.goalSeconds === 'number' && roster.goalSeconds > 0) {
                return roster.goalSeconds;
              }
              return weeklyGoalSeconds(member.enrollYear);
            }
            return 0;
          };
          goal = resolveItems();
          assessmentComplete = outcome.status === 'complete';
        } else if (roster) {
          isAssessmentRequired = Boolean(roster.eligible);
          const getAssessmentMembership = () => {
            if (isAssessmentRequired) {
              if (typeof roster.goalSeconds === 'number' && roster.goalSeconds > 0) {
                return roster.goalSeconds;
              }
              return weeklyGoalSeconds(member.enrollYear);
            }
            return 0;
          };
          goal = getAssessmentMembership();
          assessmentComplete = isAssessmentRequired && totalDurationSeconds >= goal;
        } else if (hasSavedRoster) {
          isAssessmentRequired = false;
          goal = 0;
          assessmentComplete = false;
        } else {
          isAssessmentRequired = requiresWeeklyAssessment(member.enrollYear, requiredYears);
          goal = isAssessmentRequired ? weeklyGoalSeconds(member.enrollYear) : 0;
          assessmentComplete = isAssessmentRequired && totalDurationSeconds >= goal;
        }

        return {
          userId: member.id,
          displayName: member.displayName,
          realName: member.realName,
          username: member.username,
          studentId: member.studentId,
          enrollYear: member.enrollYear,
          sessionsCount: Number(record?.sessionsCount ?? 0),
          adjustmentsCount: Number(adjustment?.adjustmentsCount ?? 0),
          recordedDurationSeconds,
          ...effects,
          manualAdjustmentSeconds,
          totalDurationSeconds,
          weeklyGoalSeconds: goal,
          assessmentComplete,
          isAssessmentRequired,
        };
      })
      .sort((a, b) => b.recordedDurationSeconds - a.recordedDurationSeconds || b.totalDurationSeconds - a.totalDurationSeconds);

    const summary = {
      memberCount: items.length,
      recordedDurationSeconds: 0,
      cardEntertainmentSeconds: 0,
      entertainmentSeconds: 0,
      manualAdjustmentSeconds: 0,
      totalDurationSeconds: 0,
      qualifiedCount: 0,
      requiredCount: 0,
    };
    for (const item of items) {
      summary.recordedDurationSeconds += item.recordedDurationSeconds;
      summary.cardEntertainmentSeconds += item.cardEntertainmentSeconds;
      summary.entertainmentSeconds += item.entertainmentSeconds;
      summary.manualAdjustmentSeconds += item.manualAdjustmentSeconds;
      summary.totalDurationSeconds += item.totalDurationSeconds;
      if (item.assessmentComplete) summary.qualifiedCount += 1;
      if (item.isAssessmentRequired) summary.requiredCount += 1;
    }

    return { week, weekKey, affectsAssessmentByTrade: entertainment.affectsAssessmentByTrade, summary, items };
  }
export async function punchStatsAssessmentService_getTeamCurrentWeekRanking(this: PunchStatsAssessmentService, teamId: string, enrollYear?: number) {
    const weekKey = getShanghaiWeekKey(new Date());

    const [allActiveMembers, recRows, adjRows, entertainment, cardCounts, titlesByUserId] =
      await Promise.all([
        this.userRepo.find({ where: { teamId, status: PunchMemberState.Active as const } }),
        this.sessionRepo.query(
          `SELECT user_id AS "userId",
                  COALESCE(SUM(CASE WHEN status = 'completed' AND duration_seconds >= 0 AND duration_seconds < 18000 THEN duration_seconds ELSE 0 END), 0)::int AS "recordedSeconds",
                  COUNT(CASE WHEN status <> 'active' THEN 1 END)::int AS "sessionsCount",
                  COUNT(CASE WHEN status = 'active' THEN 1 END)::int AS "activeSessionsCount"
           FROM punch_attendance_sessions
           WHERE team_id = $1 AND week_key = $2
           GROUP BY user_id`,
          [teamId, weekKey],
        ) as Promise<
          Array<{
            userId: string;
            recordedSeconds: number;
            sessionsCount: number;
            activeSessionsCount: number;
          }>
        >,
        this.adjRepo.query(
          `SELECT user_id AS "userId",
                  COALESCE(SUM(signed_duration_seconds), 0)::int AS "manualSeconds",
                  COUNT(*)::int AS "adjustmentsCount"
           FROM punch_attendance_duration_adjustments
           WHERE team_id = $1 AND week_key = $2
           GROUP BY user_id`,
          [teamId, weekKey],
        ) as Promise<Array<{ userId: string; manualSeconds: number; adjustmentsCount: number }>>,
        this.loadWeeklyEntertainment(teamId, weekKey),
        this.loadCardInventoryCounts(teamId),
        this.titlesService.getTeamDisplayTitlesByUserId(teamId).catch(() => undefined),
      ]);

    // 过滤无 LecSSO 绑定的历史幽灵账号，并计算大一~大三（最近 3 级）必考/称号年级
    const ssoMembers = allActiveMembers.filter((m) => Boolean(m.logtoUserId));
    const eligibleGrades = new Set(assessmentEnrollYears(ssoMembers.map((m) => m.enrollYear)));
    const members =
      enrollYear !== undefined
        ? ssoMembers.filter((m) => m.enrollYear === enrollYear)
        : ssoMembers;

    const recMap = new Map(recRows.map((r) => [r.userId, r]));
    const adjMap = new Map(adjRows.map((a) => [a.userId, a]));
    const items = members
      .map((m) => {
        const rec = recMap.get(m.id);
        const adj = adjMap.get(m.id);
        const { tradeMinutes, entertainmentSeconds } = entertainment.forMember(m.id, m.logtoUserId);

        const recorded = Number(rec?.recordedSeconds ?? 0);
        const manual = Number(adj?.manualSeconds ?? 0);
        const total = comprehensiveDurationSeconds(recorded, manual, entertainmentSeconds);
        const isEligibleGrade = eligibleGrades.has(m.enrollYear);
        const goal = isEligibleGrade ? weeklyGoalSeconds(m.enrollYear) : 0;
        const sessionsCount = Number(rec?.sessionsCount ?? 0);
        const activeSessionsCount = Number(rec?.activeSessionsCount ?? 0);

        return {
          weekKey,
          memberKey: this.usersService.getMemberKey(m.id),
          displayName: m.displayName,
          username: m.username,
          realName: m.realName ?? undefined,
          role: m.role,
          enrollYear: m.enrollYear,
          avatarUrl: m.avatarUrl ?? undefined,
          avatarBase64: m.avatarBase64 ?? undefined,
          avatarColor: m.avatarColor ?? undefined,
          avatarEmoji: m.avatarEmoji ?? undefined,
          equippedTitleId: isEligibleGrade ? (m.equippedTitleId ?? undefined) : undefined,
          // 非大一~大三（最近 3 级）不纳入称号体系
          titles: isEligibleGrade ? (titlesByUserId?.get(m.id) ?? []) : [],
          cardCount: cardCounts.get(m.id) ?? 0,
          recordedDurationSeconds: recorded,
          manualAdjustmentSeconds: manual,
          adjustmentsCount: Number(adj?.adjustmentsCount ?? 0),
          sessionsCount,
          entertainmentSeconds,
          tradeMinutes,
          totalDurationSeconds: total,
          weeklyGoalSeconds: goal,
          assessmentComplete: isEligibleGrade ? total >= goal : false,
          _isEligibleGrade: isEligibleGrade,
          _hasActiveSession: activeSessionsCount > 0,
        };
      })
      // 其他届别（非最近 3 级）默认不加入排行榜，除非本周有打卡（含正在在岗）或计入时长
      .filter((item) => {
        if (enrollYear !== undefined) return true;
        if (item._isEligibleGrade) return true;
        return (
          item._hasActiveSession ||
          item.sessionsCount > 0 ||
          item.recordedDurationSeconds > 0 ||
          item.totalDurationSeconds > 0
        );
      })
      .sort((a, b) => b.totalDurationSeconds - a.totalDurationSeconds)
      .map(({ _isEligibleGrade: _ignored1, _hasActiveSession: _ignored2, ...item }, idx) => ({
        ...item,
        rank: idx + 1,
      }));

    return { weekKey, items };
  }
