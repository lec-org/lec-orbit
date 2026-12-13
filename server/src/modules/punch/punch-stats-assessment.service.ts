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

const OBSERVE_INTERVAL_MS = 60_000;

@Injectable()
export class PunchStatsAssessmentService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PunchStatsAssessmentService.name);
  private readonly settings: ReturnType<typeof validateAssessmentStartWeek>;
  private timer?: ReturnType<typeof setInterval>;
  private observing = false;

  constructor(
    @InjectRepository(PunchAttendanceSessionEntity)
    private readonly sessionRepo: Repository<PunchAttendanceSessionEntity>,
    @InjectRepository(PunchDurationAdjustmentEntity)
    private readonly adjRepo: Repository<PunchDurationAdjustmentEntity>,
    @InjectRepository(PunchUserEntity)
    private readonly userRepo: Repository<PunchUserEntity>,
    @InjectRepository(PunchCardGameEntity)
    private readonly cardGameRepo: Repository<PunchCardGameEntity>,
    @InjectRepository(PunchAssessmentWeekEntity)
    private readonly assessWeekRepo: Repository<PunchAssessmentWeekEntity>,
    @InjectRepository(PunchAssessmentMembershipEntity)
    private readonly assessMemberRepo: Repository<PunchAssessmentMembershipEntity>,
    private readonly usersService: PunchUsersService,
    private readonly economyLedger: EconomyLedgerService,
    private readonly titlesService: PunchTitlesService,
    private readonly cardsService: PunchCardsService,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {
    this.settings = validateAssessmentStartWeek(this.cfg.assessmentStartWeek);
  }

  async onModuleInit(): Promise<void> {
    if (!this.settings.startWeek || this.cfg.nodeEnv === 'test') return;
    await this.observeSafely();
    this.timer = setInterval(() => {
      void this.observeSafely();
    }, OBSERVE_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async observeSafely(): Promise<void> {
    if (this.observing) return;
    this.observing = true;
    try {
      await this.observeNow();
    } catch (err) {
      this.logger.error(`考核观测未完成，不结算失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.observing = false;
    }
  }

  /** 执行全团队周考核观测，并对已结束满 5 小时的历史考核周执行自动结算。 */
  async observeNow(now = Date.now()): Promise<void> {
    const { startWeek, enabledAt } = this.settings;
    const currentWeek = getShanghaiWeekKey(new Date(now));
    if (!startWeek || enabledAt === null || currentWeek < startWeek) return;

    const teamRows = (await this.userRepo
      .createQueryBuilder('u')
      .select('DISTINCT u.team_id', 'teamId')
      .getRawMany()) as Array<{ teamId: string }>;

    for (const row of teamRows) {
      const teamId = row.teamId;
      if (!teamId || !/^[a-f\d]{24}$/i.test(teamId)) continue;
      try {
        await this.observeTeam(teamId, now, startWeek, enabledAt, currentWeek);
      } catch (err) {
        this.logger.error(
          `团队 ${teamId} 周考核观测失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  private async observedRequiredYears(
    teamId: string,
    enrollYears: Array<number | null | undefined>,
    throughWeek: string,
  ): Promise<number[]> {
    const refYear = Number(throughWeek.slice(0, 4));
    const rows = await this.assessWeekRepo.find({ where: { teamId } });
    const persisted: number[] = [];
    for (const row of rows) {
      if (row.weekKey > throughWeek) continue;
      const years = (row.state as { requiredEnrollYears?: unknown[] } | null)?.requiredEnrollYears;
      if (Array.isArray(years)) {
        for (const y of years) {
          if (isValidEnrollmentYear(y, refYear)) persisted.push(y);
        }
      }
    }
    return assessmentEnrollYears(enrollYears, persisted, refYear);
  }

  private async updateWeekState(
    teamId: string,
    weekKey: string,
    mutate: (state: AssessmentWeekState) => AssessmentWeekState,
  ): Promise<void> {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const snapshot = await this.assessWeekRepo.findOne({ where: { teamId, weekKey } });
      if (!snapshot) return;
      const currentState = snapshot.state as unknown as AssessmentWeekState;
      const nextState = mutate(currentState);
      if (JSON.stringify(nextState) === JSON.stringify(currentState)) return;
      const res = await this.assessWeekRepo
        .createQueryBuilder()
        .update(PunchAssessmentWeekEntity)
        .set({
          state: nextState as unknown as never,
          revision: snapshot.revision + 1,
          updatedAt: new Date(),
        })
        .where('team_id = :teamId AND week_key = :weekKey AND revision = :rev', {
          teamId,
          weekKey,
          rev: snapshot.revision,
        })
        .execute();
      if ((res.affected ?? 0) === 1) return;
    }
    throw new Error('考核观测并发冲突，保留上次可信快照');
  }

  private async computeWeekTotals(
    teamId: string,
    weekKey: string,
    userIds: string[],
  ): Promise<Record<string, AssessmentTotals>> {
    if (userIds.length === 0) return {};
    const [members, sessions, adjRows, cardEnt, tradeSummary] = await Promise.all([
      this.userRepo.find({ where: { teamId, id: In(userIds) } }),
      this.sessionRepo.find({
        where: { teamId, weekKey, status: AttendanceState.Completed, userId: In(userIds) },
        select: { userId: true, durationSeconds: true },
      }),
      this.adjRepo.query(
        `SELECT user_id AS "userId", COALESCE(SUM(signed_duration_seconds), 0)::int AS secs
         FROM punch_attendance_duration_adjustments
         WHERE team_id = $1 AND week_key = $2 AND user_id = ANY($3::text[])
         GROUP BY user_id`,
        [teamId, weekKey, userIds],
      ) as Promise<Array<{ userId: string; secs: number }>>,
      this.cardsService.getTeamWeekEntertainment(teamId, weekKey),
      this.economyLedger.getWeeklyTradeMinutesSummary(weekKey),
    ]);

    const rawByUser = new Map<string, number>();
    for (const s of sessions) {
      if (
        typeof s.durationSeconds !== 'number' ||
        !Number.isSafeInteger(s.durationSeconds) ||
        s.durationSeconds < 0 ||
        s.durationSeconds >= 18_000
      ) {
        continue;
      }
      rawByUser.set(s.userId, (rawByUser.get(s.userId) ?? 0) + s.durationSeconds);
    }

    const adjByUser = new Map(adjRows.map((a) => [a.userId, Number(a.secs ?? 0)]));
    const memberById = new Map(members.map((m) => [m.id, m]));
    const tradeMap = new Map(tradeSummary.items.map((t) => [t.userId, t.tradeMinutes]));

    const result: Record<string, AssessmentTotals> = {};
    for (const uid of userIds) {
      const m = memberById.get(uid);
      const tradeMin = tradeMap.get(m?.logtoUserId || uid) ?? 0;
      const entSecs = (cardEnt[uid] ?? 0) + (tradeSummary.affectsAssessment ? tradeMin * 60 : 0);
      result[uid] = {
        rawSeconds: rawByUser.get(uid) ?? 0,
        manualSeconds: adjByUser.get(uid) ?? 0,
        entertainmentSeconds: entSecs,
      };
    }
    return result;
  }

  private async observeTeam(
    teamId: string,
    now: number,
    startWeek: string,
    enabledAt: number,
    currentWeek: string,
  ): Promise<void> {
    // 严格排除受控测试账号（status = 'test'），防止测试号拉高 requiredEnrollYears 或停留在 pending 触发反复结算
    const members = await this.userRepo.find({
      where: { teamId, status: Not('test') },
    });
    if (members.length === 0) return;

    const requiredYears = await this.observedRequiredYears(
      teamId,
      members.map((m) => m.enrollYear),
      currentWeek,
    );

    const nowDate = new Date(now);
    const activeIds = new Set(members.filter((member) => member.status === PunchMemberState.Active).map((member) => member.id));
    const rows = Array.from(activeIds, (userId) => ({
      id: newObjectIdHex(), teamId, userId, registeredAt: nowDate, createdAt: nowDate, updatedAt: nowDate,
    }));
    // 幂等准入保留首次注册时间，同一块内和跨块都只处理一次同一成员。
    for (let offset = 0; offset < rows.length; offset += 100) {
      await this.assessMemberRepo.createQueryBuilder().insert().into(PunchAssessmentMembershipEntity)
        .values(rows.slice(offset, offset + 100)).orIgnore().execute();
    }

    const admissions = await this.assessMemberRepo.find({ where: { teamId } });
    const admittedAt = new Map(admissions.map((a) => [a.userId, a.registeredAt.getTime()]));

    const snapshots: AssessmentMemberSnapshot[] = members.map((m) => ({
      userId: m.id,
      enrollYear: m.enrollYear,
      goalSeconds: Number.isInteger(m.enrollYear) ? weeklyGoalSeconds(m.enrollYear) : null,
      createdAt: m.createdAt ? m.createdAt.getTime() : null,
      joinedAt: admittedAt.get(m.id) ?? null,
      status: m.status === PunchMemberState.Active || m.status === 'disabled' ? m.status : AssessmentMemberState.Unknown,
    }));

    const initialWeek = createAssessmentWeek(currentWeek, now, snapshots, enabledAt, requiredYears);
    await this.assessWeekRepo
      .createQueryBuilder()
      .insert()
      .into(PunchAssessmentWeekEntity)
      .values({
        id: newObjectIdHex(),
        teamId,
        weekKey: currentWeek,
        revision: 0,
        state: initialWeek as unknown as never,
        createdAt: nowDate,
        updatedAt: nowDate,
      })
      .orIgnore()
      .execute();

    await this.updateWeekState(teamId, currentWeek, (state) =>
      observeAssessmentWeek(state, now, snapshots, requiredYears),
    );

    const pastWeeks = await this.assessWeekRepo
      .createQueryBuilder('w')
      .where('w.team_id = :teamId AND w.week_key < :cur AND w.week_key >= :start', {
        teamId,
        cur: currentWeek,
        start: startWeek,
      })
      .getMany();

    for (const week of pastWeeks) {
      const state = week.state as unknown as AssessmentWeekState;
      if (now < state.endsAt + ASSESSMENT_SETTLEMENT_DELAY_MS) continue;
      const rosterIds = Object.keys(state.roster ?? {});
      if (
        rosterIds.every(
          (id) => state.outcomes?.[id] && state.outcomes[id].status !== AssessmentResultState.Pending,
        )
      ) {
        continue;
      }

      const preliminary = finalizeAssessmentWeek(observeAssessmentWeek(state, now, []), now, {});
      const needsTotals = Object.values(preliminary.outcomes).some(
        (o) => o.status === AssessmentResultState.Pending && o.reason === 'invalid_totals',
      );
      const totals = needsTotals ? await this.computeWeekTotals(teamId, week.weekKey, rosterIds) : {};
      await this.updateWeekState(teamId, week.weekKey, (cur) =>
        finalizeAssessmentWeek(observeAssessmentWeek(cur, now, []), now, totals),
      );
    }
  }

  private async loadCardInventoryCounts(teamId: string): Promise<Map<string, number>> {
    const game = await this.cardGameRepo.findOne({ where: { teamId } });
    const result = new Map<string, number>();
    const members = (game?.state?.members ?? {}) as Record<
      string,
      { inventory?: Record<string, number> }
    >;
    for (const [uid, m] of Object.entries(members)) {
      const count = Object.values(m.inventory ?? {}).reduce(
        (sum, qty) => sum + (Number.isFinite(qty) ? qty : 0),
        0,
      );
      result.set(uid, count);
    }
    return result;
  }

  /** 读取个人历史周统计（合并历史卡牌归档、手动调时周、本周以及作废次数统计）。 */
  async getUserWeeklyHistory(teamId: string, userId: string, limit = 24) {
    const member = await this.userRepo.findOne({ where: { id: userId, teamId } });
    if (!member) throw new ForbiddenException('成员不存在');

    const currentWeek = getShanghaiWeekKey(new Date());

    const [sessionRows, adjRows, cardEntHistory] = await Promise.all([
      this.sessionRepo.query(
        `SELECT week_key AS "weekKey",
                COALESCE(SUM(CASE WHEN status = 'completed' AND duration_seconds >= 0 AND duration_seconds < 18000 THEN duration_seconds ELSE 0 END), 0)::int AS "recordedDurationSeconds",
                COUNT(*)::int AS "sessionsCount",
                MAX(weekly_goal_seconds_snapshot)::int AS "goalSnapshot"
         FROM punch_attendance_sessions
         WHERE team_id = $1 AND user_id = $2 AND status <> 'active'
         GROUP BY week_key`,
        [teamId, userId],
      ) as Promise<
        Array<{
          weekKey: string;
          recordedDurationSeconds: number;
          sessionsCount: number;
          goalSnapshot: number | null;
        }>
      >,
      this.adjRepo.query(
        `SELECT week_key AS "weekKey",
                COALESCE(SUM(signed_duration_seconds), 0)::int AS "manualSeconds",
                COUNT(*)::int AS "adjustmentsCount"
         FROM punch_attendance_duration_adjustments
         WHERE team_id = $1 AND user_id = $2
         GROUP BY week_key`,
        [teamId, userId],
      ) as Promise<Array<{ weekKey: string; manualSeconds: number; adjustmentsCount: number }>>,
      this.cardsService.getMemberEntertainmentHistory(teamId, userId),
    ]);

    const rowsByWeek = new Map(sessionRows.map((r) => [r.weekKey, r]));
    const adjMap = new Map(adjRows.map((a) => [a.weekKey, a]));

    for (const wk of [...adjMap.keys(), ...Object.keys(cardEntHistory), currentWeek]) {
      if (!rowsByWeek.has(wk)) {
        rowsByWeek.set(wk, {
          weekKey: wk,
          recordedDurationSeconds: 0,
          sessionsCount: 0,
          goalSnapshot: null,
        });
      }
    }

    const sortedWeeks = [...rowsByWeek.values()]
      .sort((a, b) => b.weekKey.localeCompare(a.weekKey))
      .slice(0, Math.min(Math.max(limit, 1), 52));

    const economyUid = member.logtoUserId || member.id;
    const tradeSummaries = await Promise.all(
      sortedWeeks.map((r) => this.economyLedger.getWeeklyTradeMinutesSummary(r.weekKey)),
    );

    return sortedWeeks.map((r, idx) => {
      const adj = adjMap.get(r.weekKey);
      const tradeSummary = tradeSummaries[idx];
      const tradeMin =
        tradeSummary.items.find((i) => i.userId === economyUid)?.tradeMinutes ?? 0;
      const cardSec = cardEntHistory[r.weekKey] ?? 0;
      const entertainmentSeconds =
        cardSec + (tradeSummary.affectsAssessment ? tradeMin * 60 : 0);

      const recorded = Number(r.recordedDurationSeconds ?? 0);
      const manual = Number(adj?.manualSeconds ?? 0);
      const total = comprehensiveDurationSeconds(recorded, manual, entertainmentSeconds);
      const goal = r.goalSnapshot ?? weeklyGoalSeconds(member.enrollYear);

      return {
        weekKey: r.weekKey,
        recordedDurationSeconds: recorded,
        manualAdjustmentSeconds: manual,
        adjustmentsCount: Number(adj?.adjustmentsCount ?? 0),
        sessionsCount: Number(r.sessionsCount ?? 0),
        entertainmentSeconds,
        tradeMinutes: tradeMin,
        totalDurationSeconds: total,
        weeklyGoalSeconds: goal,
        assessmentComplete: total >= goal,
      };
    });
  }

  /** 读取团队本周排行（支持可选 enrollYear 筛选，完整挂载 avatarBase64、titles 与卡牌娱乐时长）。 */
  async getTeamCurrentWeekRanking(teamId: string, enrollYear?: number) {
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

  private async loadWeeklyEntertainment(teamId: string, weekKey: string) {
    const [cardSeconds, tradeSummary] = await Promise.all([
      this.cardsService.getTeamWeekEntertainment(teamId, weekKey),
      this.economyLedger.getWeeklyTradeMinutesSummary(weekKey),
    ]);
    const tradeMinutesByUser = new Map(tradeSummary.items.map((item) => [item.userId, item.tradeMinutes]));
    const affectsAssessmentByTrade = tradeSummary.affectsAssessment;
    return {
      affectsAssessmentByTrade,
      forMember(userId: string, logtoUserId: string | null) {
        const cardEntertainmentSeconds = cardSeconds[userId] ?? 0;
        const tradeMinutes = tradeMinutesByUser.get(logtoUserId || userId) ?? 0;
        const entertainmentSeconds = cardEntertainmentSeconds + (affectsAssessmentByTrade ? tradeMinutes * 60 : 0);
        return { cardEntertainmentSeconds, tradeMinutes, entertainmentSeconds };
      },
    };
  }

  async getMemberWeeklyEntertainment(teamId: string, weekKey: string, userId: string, logtoUserId: string | null) {
    const entertainment = await this.loadWeeklyEntertainment(teamId, weekKey);
    return entertainment.forMember(userId, logtoUserId);
  }

  async getAdminTeamWeeklyDurations(teamId: string, rawWeek?: string, enrollYear?: number) {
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

  private async getFailedCountsByUser(teamId: string): Promise<Map<string, number>> {
    const weeks = await this.assessWeekRepo.find({ where: { teamId } });
    const failCount = new Map<string, number>();
    for (const w of weeks) {
      const outcomes = (w.state?.outcomes ?? {}) as Record<string, { status?: string }>;
      for (const [uid, outcome] of Object.entries(outcomes)) {
        if (outcome?.status === 'failed') {
          failCount.set(uid, (failCount.get(uid) ?? 0) + 1);
        }
      }
    }
    return failCount;
  }

  async getAssessmentMemberSummaries(teamId: string) {
    const weekKey = getShanghaiWeekKey(new Date());
    const [members, failCount] = await Promise.all([
      this.userRepo.find({ where: { teamId, status: PunchMemberState.Active } }),
      this.getFailedCountsByUser(teamId),
    ]);
    const requiredEnrollYears = await this.observedRequiredYears(
      teamId,
      members.map((m) => m.enrollYear),
      weekKey,
    );

    return {
      enabled: Boolean(this.settings.startWeek),
      requiredEnrollYears,
      startWeek: this.settings.startWeek,
      week: weekKey,
      items: members.map((m) => ({
        memberKey: this.usersService.getMemberKey(m.id),
        failedWeeksCount: failCount.get(m.id) ?? 0,
      })),
    };
  }

  async getAssessmentLeaderboard(user: PunchAuthUser) {
    const [summary, ranking, failCount, members] = await Promise.all([
      this.getAssessmentMemberSummaries(user.teamId),
      this.getTeamCurrentWeekRanking(user.teamId, user.enrollYear),
      this.getFailedCountsByUser(user.teamId),
      this.userRepo.find({ where: { teamId: user.teamId, status: PunchMemberState.Active, enrollYear: user.enrollYear } }),
    ]);

    const userIdByKey = new Map(members.map((m) => [this.usersService.getMemberKey(m.id), m.id]));
    const filtered = ranking.items.filter((i) =>
      requiresWeeklyAssessment(i.enrollYear, summary.requiredEnrollYears),
    );

    let prevTotal: number | undefined;
    let rank = 0;
    const items = filtered.map((row, idx) => {
      if (prevTotal !== row.totalDurationSeconds) rank = idx + 1;
      prevTotal = row.totalDurationSeconds;
      const uid = userIdByKey.get(row.memberKey) ?? '';
      return {
        ...row,
        rank,
        failedWeeksCount: failCount.get(uid) ?? 0,
      };
    });

    return {
      enabled: Boolean(this.settings.startWeek),
      startWeek: this.settings.startWeek,
      week: ranking.weekKey,
      requiredEnrollYears: summary.requiredEnrollYears,
      settlementNote: this.settings.startWeek
        ? '从启用后首次登记参与；首次登记当周免考，因此最早下一个完整周产生结果。停用成员豁免，缺少完整观测保持待核实，周结束五小时后结算。'
        : '历史考核尚未启用，不记录未完成周；等待确认起算周。',
      items,
    };
  }

  async getAssessmentHistory(teamId: string, userId: string, before?: string, limit = 20) {
    const member = await this.userRepo.findOne({ where: { id: userId, teamId } });
    if (!member) throw new NotFoundException('成员不存在');
    if (before) {
      try {
        validateAssessmentStartWeek(before);
      } catch {
        throw new BadRequestException('before 必须为北京时间周一 yyyy-MM-dd');
      }
    }
    const safeLimit = Math.min(Math.max(limit, 1), 100);

    const qb = this.assessWeekRepo
      .createQueryBuilder('w')
      .where('w.team_id = :teamId', { teamId })
      .orderBy('w.week_key', 'DESC');
    if (before) {
      qb.andWhere('w.week_key < :before', { before });
    }
    const allWeeks = await qb.getMany();
    const failedCounts = await this.getFailedCountsByUser(teamId);

    const matched: Array<{
      weekKey: string;
      weekEnd: string;
      assessmentDate: string;
      goalSeconds: number;
      recordedDurationSeconds: number;
      manualAdjustmentSeconds: number;
      entertainmentSeconds: number;
      totalDurationSeconds: number;
      shortfallSeconds: number;
      settledAt: string;
    }> = [];

    for (const w of allWeeks) {
      const state = w.state as unknown as AssessmentWeekState;
      const outcome = state?.outcomes?.[userId];
      if (outcome && outcome.status === AssessmentResultState.Failed) {
        const goal = Number(outcome.goalSeconds ?? 0);
        const comp = Number(outcome.comprehensiveSeconds ?? 0);
        matched.push({
          weekKey: w.weekKey,
          weekEnd: new Date(state.endsAt).toISOString(),
          assessmentDate: addShanghaiDays(w.weekKey, 6),
          goalSeconds: goal,
          recordedDurationSeconds: Number(outcome.rawSeconds ?? 0),
          manualAdjustmentSeconds: Number(outcome.manualSeconds ?? 0),
          entertainmentSeconds: Number(outcome.entertainmentSeconds ?? 0),
          totalDurationSeconds: comp,
          shortfallSeconds: Math.max(0, goal - comp),
          settledAt: outcome.settledAt
            ? new Date(outcome.settledAt).toISOString()
            : w.updatedAt.toISOString(),
        });
      }
    }

    const pageItems = matched.slice(0, safeLimit);
    return {
      member: {
        memberKey: this.usersService.getMemberKey(member.id),
        displayName: member.displayName,
      },
      failedWeeksCount: failedCounts.get(member.id) ?? 0,
      items: pageItems,
      nextCursor: matched.length > safeLimit ? pageItems[pageItems.length - 1].weekKey : null,
    };
  }
}

@Controller()
@UseGuards(PunchAuthGuard)
export class PunchStatsAssessmentController {
  constructor(
    private readonly service: PunchStatsAssessmentService,
    private readonly usersService: PunchUsersService,
  ) {}

  @Get('stats/me/weekly')
  async myWeekly(@PunchCurrentUser() user: PunchAuthUser, @Query('limit') limit?: string) {
    const items = await this.service.getUserWeeklyHistory(
      user.teamId,
      user.userId,
      limit ? Number.parseInt(limit, 10) || 24 : 24,
    );
    return {
      items,
      weeklyGoalSeconds: weeklyGoalSeconds(user.enrollYear),
    };
  }

  @Get('stats/team/current-week')
  teamCurrentWeek(
    @PunchCurrentUser() user: PunchAuthUser,
    @Query('enrollYear') rawEnrollYear?: string,
    @Query('sameGrade') sameGrade?: string,
  ) {
    let enrollYear: number | undefined;
    if (sameGrade === 'true') {
      enrollYear = user.enrollYear;
    } else if (rawEnrollYear !== undefined && rawEnrollYear.trim() !== '') {
      enrollYear = Number.parseInt(rawEnrollYear, 10);
      if (!Number.isInteger(enrollYear)) {
        throw new BadRequestException('enrollYear 必须为整数');
      }
    }
    return this.service.getTeamCurrentWeekRanking(user.teamId, enrollYear);
  }

  @Get('stats/admin/weekly-durations')
  @RequirePunchPermissions(OrbitPermission.PunchAttendanceManage)
  adminTeamWeeklyDurations(
    @PunchCurrentUser() user: PunchAuthUser,
    @Query('week') week?: string,
    @Query('enrollYear') rawEnrollYear?: string,
  ) {
    let enrollYear: number | undefined;
    if (rawEnrollYear !== undefined) {
      if (typeof rawEnrollYear !== 'string' || !/^[+-]?\d+$/.test(rawEnrollYear.trim())) {
        throw new BadRequestException('enrollYear 必须为整数');
      }
      enrollYear = Number(rawEnrollYear);
      if (!Number.isSafeInteger(enrollYear)) throw new BadRequestException('enrollYear 必须为整数');
    }
    return this.service.getAdminTeamWeeklyDurations(user.teamId, week, enrollYear);
  }

  @Get('stats/member/:memberKey/weekly')
  async memberWeekly(
    @PunchCurrentUser() user: PunchAuthUser,
    @Param('memberKey') memberKey: string,
    @Query('limit') limit?: string,
  ) {
    const member = await this.usersService.requireVisibleMember(user, memberKey);
    const items = await this.service.getUserWeeklyHistory(
      user.teamId,
      member.id,
      limit ? Number.parseInt(limit, 10) || 24 : 24,
    );
    return {
      member: {
        memberKey,
        displayName: member.displayName,
        role: member.role,
      },
      items,
    };
  }

  @Get('assessment/leaderboard')
  leaderboard(@PunchCurrentUser() user: PunchAuthUser) {
    return this.service.getAssessmentLeaderboard(user);
  }

  @Get('assessment/member-summaries')
  summaries(@PunchCurrentUser() user: PunchAuthUser) {
    return this.service.getAssessmentMemberSummaries(user.teamId);
  }

  @Get('assessment/me/history')
  myHistory(
    @PunchCurrentUser() user: PunchAuthUser,
    @Query('before') before?: string,
    @Query('limit') limit = '20',
  ) {
    return this.service.getAssessmentHistory(
      user.teamId,
      user.userId,
      before?.trim() || undefined,
      Number.parseInt(limit, 10) || 20,
    );
  }

  @Get('assessment/members/:memberKey/history')
  async memberHistory(
    @PunchCurrentUser() user: PunchAuthUser,
    @Param('memberKey') memberKey: string,
    @Query('before') before?: string,
    @Query('limit') limit = '20',
  ) {
    const member = await this.usersService.requireVisibleMember(user, memberKey);
    return this.service.getAssessmentHistory(
      user.teamId,
      member.id,
      before?.trim() || undefined,
      Number.parseInt(limit, 10) || 20,
    );
  }
}
