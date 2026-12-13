import { expect, it, spyOn } from 'bun:test';
import { DataSource, type Repository } from 'typeorm';
import type { EconomyLedgerService } from '../src/modules/economy/economy-ledger.service.js';
import {
  PunchAttendanceSessionEntity,
  type PunchPointLedgerEntity,
} from '../src/modules/punch/entities/punch-attendance.entities.js';
import type { PunchNotificationEntity } from '../src/modules/punch/entities/punch-collab.entities.js';
import { PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import { PunchRecordsController } from '../src/modules/punch/punch-records.controller.js';
import type { PunchTitlesService } from '../src/modules/punch/punch-titles.service.js';
import type { PunchUsersService } from '../src/modules/punch/punch-users.service.js';

it('考勤导出仅查询同团队的所需字段，并正确处理 CSV 转义、日期和空值', async () => {
  const checkInAt = new Date('2026-11-30T01:00:00.000Z');
  const checkOutAt = new Date('2026-11-30T03:00:00.000Z');
  const row = {
    id: 'rec-1',
    userId: 'u-1',
    displayName: '林, "清扬"',
    realName: '林清扬',
    username: 'linqopsx',
    studentId: '20240001',
    enrollYear: 2024,
    weekKey: '2026-11-30',
    status: 'completed',
    durationSeconds: 7200,
    checkInAt,
    checkOutAt,
    isMarked: false,
  };
  // 使用真实元数据生成 SQL，只模拟数据库返回的原始行。
  class MetadataDataSource extends DataSource {
    loadMetadatas() {
      return this.buildMetadatas();
    }
  }
  const ds = new MetadataDataSource({
    type: 'postgres',
    entities: [PunchAttendanceSessionEntity, PunchUserEntity],
  });
  await ds.loadMetadatas();
  const sessionRepo = ds.getRepository(PunchAttendanceSessionEntity);
  const qb = sessionRepo.createQueryBuilder('s');
  spyOn(sessionRepo, 'createQueryBuilder').mockReturnValue(qb);
  const getRawMany = spyOn(qb, 'getRawMany').mockResolvedValue([
    row,
    {
      ...row,
      id: 'rec-2',
      userId: 'u-2',
      displayName: '\n换行',
      realName: '  =HYPERLINK("about:blank")',
      username: '＝公式',
      studentId: '＋123',
      checkInAt: '2026-11-30T09:00:00+08:00',
      checkOutAt: '2026-11-30T11:00:00+08:00',
    },
    {
      ...row,
      id: 'rec-3',
      userId: 'u-3',
      displayName: '＠开头',
      realName: null,
      username: '－开头',
      studentId: null,
      status: 'active',
      durationSeconds: null,
      checkOutAt: null,
    },
  ]);

  const controller = new PunchRecordsController(
    sessionRepo,
    {} as Repository<PunchPointLedgerEntity>,
    {} as Repository<PunchNotificationEntity>,
    {} as PunchUsersService,
    {} as EconomyLedgerService,
    {} as PunchTitlesService,
  );

  const csv = await controller.exportCsv(
    {
      userId: 'captain',
      ssoSub: 'sso-captain',
      permissions: [],
      teamId: 'team-1',
      username: 'captain',
      displayName: '队长',
      role: 'admin',
      enrollYear: 2023,
    },
    ' 2026-11-30 ',
  );

  expect(getRawMany).toHaveBeenCalledTimes(1);
  const [sql, params] = qb.getQueryAndParameters();
  expect(sql.split(' FROM ')[0]).toBe([
    'SELECT "s"."id" AS "id"', '"s"."user_id" AS "userId"',
    '"u"."display_name" AS "displayName"', '"u"."real_name" AS "realName"',
    '"u"."username" AS "username"', '"u"."student_id" AS "studentId"',
    '"u"."enroll_year" AS "enrollYear"', '"s"."week_key" AS "weekKey"',
    '"s"."status" AS "status"', '"s"."duration_seconds" AS "durationSeconds"',
    '"s"."check_in_at" AS "checkInAt"', '"s"."check_out_at" AS "checkOutAt"',
    '"s"."is_marked" AS "isMarked"',
  ].join(', '));
  expect(sql).toContain('ON "u"."id" = "s"."user_id" AND "u"."team_id" = "s"."team_id" AND "u"."status" <> $1');
  expect(sql).toEndWith('WHERE "s"."team_id" = $2 AND "s"."week_key" = $3 ORDER BY "s"."check_in_at" DESC LIMIT 2000');
  expect(params).toEqual(['test', 'team-1', '2026-11-30']);
  expect(csv).toBe([
    '\ufeffid,userId,displayName,realName,username,studentId,enrollYear,weekKey,status,durationSeconds,checkInAt,checkOutAt,isMarked',
    `rec-1,u-1,"林, ""清扬""",林清扬,linqopsx,20240001,2024,2026-11-30,completed,7200,${checkInAt.toISOString()},${checkOutAt.toISOString()},false`,
    `rec-2,u-2,"'\n换行","'  =HYPERLINK(""about:blank"")",'＝公式,'＋123,2024,2026-11-30,completed,7200,${checkInAt.toISOString()},${checkOutAt.toISOString()},false`,
    `rec-3,u-3,'＠开头,,'－开头,,2024,2026-11-30,active,0,${checkInAt.toISOString()},,false`,
  ].join('\n'));
});
