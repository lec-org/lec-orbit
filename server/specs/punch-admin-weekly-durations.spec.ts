import 'reflect-metadata';
import { expect, it, mock, spyOn } from 'bun:test';
import { BadRequestException } from '@nestjs/common';
import { DataSource, IsNull, Not } from 'typeorm';
import { loadAppConfig } from '../src/config/env.config.js';
import { PunchAssessmentWeekEntity } from '../src/modules/punch/entities/punch-assessment.entities.js';
import { PunchAttendanceSessionEntity, PunchDurationAdjustmentEntity } from '../src/modules/punch/entities/punch-attendance.entities.js';
import { PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import { PunchAttendanceController } from '../src/modules/punch/punch-attendance.controller.js';
import { PUNCH_ADMIN_ONLY_KEY, type PunchAuthUser } from '../src/modules/punch/punch-auth.guard.js';
import { PunchStatsAssessmentController, PunchStatsAssessmentService } from '../src/modules/punch/punch-stats-assessment.service.js';

const captain: PunchAuthUser = {
  userId: 'captain', ssoSub: 'sso-captain', teamId: 'team', username: 'captain',
  permissions: [],
  displayName: '队长', role: 'admin', enrollYear: 2025,
};
const weekKey = '2025-12-29';

async function setup(affectsAssessment = true) {
  class MetadataDataSource extends DataSource {
    loadMetadata() {
      return this.buildMetadatas();
    }
  }
  const ds = new MetadataDataSource({
    type: 'postgres', entities: [PunchAttendanceSessionEntity, PunchDurationAdjustmentEntity, PunchUserEntity, PunchAssessmentWeekEntity],
  });
  await ds.loadMetadata();
  const sessionRepo = ds.getRepository(PunchAttendanceSessionEntity);
  const adjustmentRepo = ds.getRepository(PunchDurationAdjustmentEntity);
  const userRepo = ds.getRepository(PunchUserEntity);
  const assessmentWeekRepo = ds.getRepository(PunchAssessmentWeekEntity);
  const findAssessmentWeek = spyOn(assessmentWeekRepo, 'findOne').mockResolvedValue(null);
  const sessions = sessionRepo.createQueryBuilder('s');
  const adjustments = adjustmentRepo.createQueryBuilder('a');
  spyOn(sessionRepo, 'createQueryBuilder').mockReturnValue(sessions);
  spyOn(adjustmentRepo, 'createQueryBuilder').mockReturnValue(adjustments);
  spyOn(sessions, 'getRawMany').mockResolvedValue([
    { userId: 'negative', recordedSeconds: '100800', sessionsCount: '3' },
    { userId: 'positive', recordedSeconds: '100800', sessionsCount: '4' },
    { userId: 'unbound', recordedSeconds: '3600', sessionsCount: '1' },
  ]);
  spyOn(adjustments, 'getRawMany').mockResolvedValue([
    { userId: 'negative', manualSeconds: '-60', adjustmentsCount: '2' },
  ]);
  const findMembers = spyOn(userRepo, 'find').mockResolvedValue([
    { id: 'negative', enrollYear: 2025 },
    { id: 'positive', enrollYear: 2025 },
    { id: 'zero', enrollYear: 2024 },
    { id: 'exempt', enrollYear: 2022 },
    { id: 'unbound', enrollYear: 2026 },
  ].map(({ id, enrollYear }) => userRepo.create({
    id, enrollYear, logtoUserId: id === 'unbound' ? '' : `sso-${id}`, displayName: id, username: id,
    studentId: null, realName: null,
  })));
  const getTeamWeekEntertainment = mock(async (_teamId: string, _weekKey: string) => ({
    positive: -120, negative: 60, zero: -120, unbound: 9000,
  }));
  const getWeeklyTradeMinutesSummary = mock(async (key: string) => ({
    weekKey: key, affectsAssessment, items: [
      { userId: 'sso-positive', tradeMinutes: 5 }, { userId: 'sso-negative', tradeMinutes: -8 },
      { userId: 'sso-zero', tradeMinutes: 2 }, { userId: 'positive', tradeMinutes: 999 },
    ],
  }));
  const service = new PunchStatsAssessmentService(
    sessionRepo, adjustmentRepo, userRepo, {} as never, assessmentWeekRepo, {} as never, {} as never,
    { getWeeklyTradeMinutesSummary } as never, {} as never, { getTeamWeekEntertainment } as never,
    loadAppConfig({ NODE_ENV: 'test' }),
  );
  const controller = new PunchStatsAssessmentController(service, {} as never);
  return { service, controller, sessions, adjustments, userRepo, findMembers, findAssessmentWeek, getTeamWeekEntertainment, getWeeklyTradeMinutesSummary };
}

it('分别汇总历史周实际、调时和正负娱乐时长，按全队届别判定考核', async () => {
  const { controller, sessions, adjustments, findMembers, getTeamWeekEntertainment, getWeeklyTradeMinutesSummary } = await setup();
  const result = await controller.adminTeamWeeklyDurations(captain, '2026-W01');
  expect(result.week).toBe('2026-W01');
  expect(result.weekKey).toBe(weekKey);
  expect(result.affectsAssessmentByTrade).toBe(true);
  expect(getTeamWeekEntertainment).toHaveBeenCalledWith('team', weekKey);
  expect(getWeeklyTradeMinutesSummary).toHaveBeenCalledWith(weekKey);
  expect(findMembers).toHaveBeenCalledWith({
    where: { teamId: 'team', status: 'active', logtoUserId: Not(IsNull()) },
    select: { id: true, logtoUserId: true, displayName: true, realName: true, username: true, studentId: true, enrollYear: true },
  });
  const [sessionSql, sessionParams] = sessions.getQueryAndParameters();
  expect(sessionSql).toContain('"s"."status" = $1 AND "s"."duration_seconds" >= 0 AND "s"."duration_seconds" < $2');
  expect(sessionSql).toContain('"s"."team_id" = $4 AND "s"."week_key" = $5');
  expect(sessionParams).toEqual(['completed', 18000, 'active', 'team', weekKey]);
  const [adjustmentSql, adjustmentParams] = adjustments.getQueryAndParameters();
  expect(adjustmentSql).toContain('SUM("a"."signed_duration_seconds") AS "manualSeconds", COUNT(*) AS "adjustmentsCount"');
  expect(adjustmentParams).toEqual(['team', weekKey]);

  expect(result.items.map(({ userId }) => userId)).toEqual(['positive', 'negative', 'zero', 'exempt']);
  expect(result.items[0]).toMatchObject({ recordedDurationSeconds: 100800, sessionsCount: 4, cardEntertainmentSeconds: -120, tradeMinutes: 5, entertainmentSeconds: 180, totalDurationSeconds: 100980, assessmentComplete: true });
  expect(result.items[1]).toMatchObject({ recordedDurationSeconds: 100800, manualAdjustmentSeconds: -60, adjustmentsCount: 2, entertainmentSeconds: -420, totalDurationSeconds: 100320, assessmentComplete: false });
  expect(result.items[2]).toMatchObject({ recordedDurationSeconds: 0, entertainmentSeconds: 0, isAssessmentRequired: true });
  expect(result.items[3]).toMatchObject({ weeklyGoalSeconds: 0, isAssessmentRequired: false, assessmentComplete: false });
  expect(result.summary).toEqual({
    memberCount: 4, recordedDurationSeconds: 201600, cardEntertainmentSeconds: -180, entertainmentSeconds: -240,
    manualAdjustmentSeconds: -60, totalDurationSeconds: 201300, qualifiedCount: 1, requiredCount: 3,
  });

  const filtered = await controller.adminTeamWeeklyDurations(captain, weekKey, '2022');
  expect(filtered.items.map(({ userId }) => userId)).toEqual(['exempt']);
  expect(filtered.summary).toMatchObject({ memberCount: 1, qualifiedCount: 0, requiredCount: 0 });
});

it('历史周沿用已保存的必考届别，且应考人数不受新届成员影响', async () => {
  const { service, userRepo, findMembers, findAssessmentWeek } = await setup();
  const historicalWeekKey = '2025-06-30';
  findAssessmentWeek.mockResolvedValue(Object.assign(new PunchAssessmentWeekEntity(), {
    teamId: 'team', weekKey: historicalWeekKey, state: { requiredEnrollYears: [2023, 2024, 2025] },
  }));
  findMembers.mockResolvedValue([2023, 2023, 2024, 2025, 2026].map((enrollYear, index) => userRepo.create({
    id: `member-${index}`, logtoUserId: `sso-member-${index}`, enrollYear,
  })));

  const result = await service.getAdminTeamWeeklyDurations('team', '2025-W27');

  expect(findAssessmentWeek).toHaveBeenCalledWith({ where: { teamId: 'team', weekKey: historicalWeekKey } });
  expect(result.items.filter((row) => row.enrollYear === 2023).map((row) => row.isAssessmentRequired)).toEqual([true, true]);
  expect(result.items.find((row) => row.enrollYear === 2026)).toMatchObject({ isAssessmentRequired: false });
  expect(result.summary).toMatchObject({ memberCount: 5, requiredCount: 4 });
});

it('优先使用该周考核快照的 outcomes 与 roster 资格，免考成员不误判为未达标也不计入应考人数', async () => {
  const { service, userRepo, findMembers, findAssessmentWeek } = await setup();
  const targetWeekKey = '2026-01-05';
  findAssessmentWeek.mockResolvedValue(Object.assign(new PunchAssessmentWeekEntity(), {
    teamId: 'team',
    weekKey: targetWeekKey,
    state: {
      requiredEnrollYears: [2024, 2025],
      roster: {
        // 首次登记当周免考（虽然 2025 级属应考届且时长为 0）
        newbie: { eligible: false, reason: 'new_member', goalSeconds: 100800, createdAtSnapshot: 1, joinedAtSnapshot: 1 },
        // 名册内原本应考，但最终因覆盖不足被结算为 exempt
        coverageExempt: { eligible: true, reason: 'eligible', goalSeconds: 100800, createdAtSnapshot: 1, joinedAtSnapshot: 1 },
        // 已落定 complete
        settledPass: { eligible: true, reason: 'eligible', goalSeconds: 100800, createdAtSnapshot: 1, joinedAtSnapshot: 1 },
        // 已落定 failed
        settledFail: { eligible: true, reason: 'eligible', goalSeconds: 100800, createdAtSnapshot: 1, joinedAtSnapshot: 1 },
        // pending 回退按 roster.eligible + 综合时长判定
        positive: { eligible: true, reason: 'eligible', goalSeconds: 100800, createdAtSnapshot: 1, joinedAtSnapshot: 1 },
      },
      outcomes: {
        coverageExempt: {
          userId: 'coverageExempt', status: 'exempt', reason: 'not_observed_continuously',
          goalSeconds: 100800, rawSeconds: 0, manualSeconds: 0, entertainmentSeconds: 0, comprehensiveSeconds: 0, settledAt: 1,
        },
        settledPass: {
          userId: 'settledPass', status: 'complete', reason: 'eligible',
          goalSeconds: 100800, rawSeconds: 100800, manualSeconds: 0, entertainmentSeconds: 0, comprehensiveSeconds: 100800, settledAt: 1,
        },
        settledFail: {
          userId: 'settledFail', status: 'failed', reason: 'eligible',
          goalSeconds: 100800, rawSeconds: 3600, manualSeconds: 0, entertainmentSeconds: 0, comprehensiveSeconds: 3600, settledAt: 1,
        },
        positive: {
          userId: 'positive', status: 'pending', reason: 'settlement_window',
          goalSeconds: 100800, rawSeconds: null, manualSeconds: null, entertainmentSeconds: null, comprehensiveSeconds: null, settledAt: null,
        },
      },
    },
  }));
  findMembers.mockResolvedValue([
    { id: 'newbie', enrollYear: 2025 },
    { id: 'coverageExempt', enrollYear: 2025 },
    { id: 'settledPass', enrollYear: 2025 },
    { id: 'settledFail', enrollYear: 2025 },
    { id: 'positive', enrollYear: 2025 },
    { id: 'laterJoiner', enrollYear: 2025 },
  ].map(({ id, enrollYear }) => userRepo.create({
    id, enrollYear, logtoUserId: `sso-${id}`, displayName: id, username: id,
    studentId: null, realName: null,
  })));

  const result = await service.getAdminTeamWeeklyDurations('team', '2026-W02');

  expect(result.items.find((row) => row.userId === 'newbie')).toMatchObject({
    isAssessmentRequired: false, assessmentComplete: false, weeklyGoalSeconds: 0,
  });
  expect(result.items.find((row) => row.userId === 'coverageExempt')).toMatchObject({
    isAssessmentRequired: false, assessmentComplete: false, weeklyGoalSeconds: 0,
  });
  expect(result.items.find((row) => row.userId === 'laterJoiner')).toMatchObject({
    isAssessmentRequired: false, assessmentComplete: false, weeklyGoalSeconds: 0,
  });
  expect(result.items.find((row) => row.userId === 'settledPass')).toMatchObject({
    isAssessmentRequired: true, assessmentComplete: true, weeklyGoalSeconds: 100800,
  });
  expect(result.items.find((row) => row.userId === 'settledFail')).toMatchObject({
    isAssessmentRequired: true, assessmentComplete: false, weeklyGoalSeconds: 100800,
  });
  expect(result.items.find((row) => row.userId === 'positive')).toMatchObject({
    isAssessmentRequired: true, assessmentComplete: true, weeklyGoalSeconds: 100800,
  });
  // 仅 settledPass、settledFail、positive 3 人应考，settledPass 与 positive 2 人达标
  expect(result.summary).toMatchObject({ memberCount: 6, requiredCount: 3, qualifiedCount: 2 });
});

it('交易关闭考核计入时仍返回交易分钟，娱乐时长仅取卡牌值', async () => {
  const { service } = await setup(false);
  const result = await service.getAdminTeamWeeklyDurations('team', '2026-w01');
  expect(result.affectsAssessmentByTrade).toBe(false);
  expect(result.items.find((row) => row.userId === 'positive')).toMatchObject({
    recordedDurationSeconds: 100800, tradeMinutes: 5, entertainmentSeconds: -120, totalDurationSeconds: 100680,
  });
});

it('周时长接口仅对管理员开放，拒绝非法周次和非整数字段', async () => {
  const { controller, findMembers } = await setup();
  expect(Reflect.getMetadata(PUNCH_ADMIN_ONLY_KEY, controller.adminTeamWeeklyDurations)).toBe(true);
  for (const value of ['invalid', '2025-W53', '2026-W00', '2026-02-30', '2026-01-01']) {
    await expect(controller.adminTeamWeeklyDurations(captain, value)).rejects.toThrow('无效的周标识');
  }
  for (const value of ['', '2025.1', '2025abc', '2e3', '9007199254740992', ['2025'] as never]) {
    expect(() => controller.adminTeamWeeklyDurations(captain, '2026-W01', value)).toThrow(BadRequestException);
  }
  expect(findMembers).not.toHaveBeenCalled();
});

it('本周调时上下文保留原有小计，并用有效打卡时长计算综合值', async () => {
  const { service } = await setup();
  const context = {
    userId: 'negative', weekKey, isoWeek: '2026-W01', recordedDurationSeconds: 800,
    manualAdjustmentSeconds: -60, totalDurationSeconds: 740,
  };
  const list = { weekKey, items: [] };
  const attendance = new PunchAttendanceController({
    getAdjustmentContext: async () => ({ context, logtoUserId: 'sso-negative', validRecordedDurationSeconds: 300 }),
    listWeeklyAdjustments: async () => list,
  } as never, {} as never, service);
  expect(await attendance.getAdjustmentContext(captain, 'negative')).toEqual({
    ...context, cardEntertainmentSeconds: 60, tradeMinutes: -8, entertainmentSeconds: -420,
    comprehensiveDurationSeconds: -180,
  });
  expect(await attendance.getAdjustmentContext(captain)).toEqual(list);
});
