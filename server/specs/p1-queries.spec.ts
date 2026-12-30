import 'reflect-metadata';
import { Database } from 'bun:sqlite';
import { expect, it } from 'bun:test';
import { AnnouncementsService } from '../src/modules/announcements/announcements.service.js';
import { PunchTeamOpsController } from '../src/modules/punch/punch-team-ops.controller.js';
import { MailService } from '../src/modules/mail/mail.service.js';
import { OrbitPermission } from '../src/modules/auth/auth.types.js';
import { MiniAppsService } from '../src/modules/miniapps/miniapps.service.js';

it('邮件摘要与详情逐字段一致，保留重试资格、批次计数和完整正文', async () => {
  const date = new Date(0);
  const row = {
    id: '一',
    status: 'failed',
    lastError: '退信',
    createdAt: date,
    updatedAt: date,
    nextRetryAt: date,
    sentAt: null,
    htmlBody: '<p>正文</p>',
    textBody: '正文',
    templateVars: { 姓名: '甲' },
  };
  const columns: string[][] = [];
  const order: string[] = [];
  const qb = {
    select(fields: string[]) {
      columns.push(fields);
      return this;
    },
    where() {
      return this;
    },
    andWhere() {
      return this;
    },
    orderBy(k: string, d: string) {
      order.push(k + d);
      return this;
    },
    addOrderBy(k: string, d: string) {
      return this.orderBy(k, d);
    },
    take() {
      return this;
    },
    skip() {
      return this;
    },
    getMany: () => [row],
  };
  const counts = { total: 1, failed: 1 };
  const service: MailService = Object.assign(Object.create(MailService.prototype), {
    countByStatus: () => counts,
    mailRepo: { createQueryBuilder: () => qb, find: () => [row], findOne: () => row },
  });
  const detail = await service.getMessage('一');
  const { htmlBody, textBody, templateVars, ...summary } = detail;
  expect<unknown>({ htmlBody, textBody, templateVars }).toEqual({
    htmlBody: '<p>正文</p>',
    textBody: '正文',
    templateVars: { 姓名: '甲' },
  });
  expect<unknown>(summary.retryable).toBe(true);
  expect<unknown>(await service.listMessages({})).toEqual({ counts, items: [summary] });
  expect<unknown>(await service.getBatchSummary('批次')).toEqual({ batchId: '批次', counts, items: [summary] });
  expect<unknown>(columns.length).toBe(2);
  for (const fields of columns)
    expect<unknown>(fields.map((f) => f.split('.')[1]).sort()).toEqual(
      Object.keys(summary)
        .filter((k) => k !== 'retryable')
        .sort(),
    );
  expect<unknown>(order).toEqual(['m.created_atDESC', 'm.idDESC', 'm.created_atASC', 'm.idASC']);
});

it('公告按置顶展示完整正文、本人回执及超过人数的已读计数', async () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE announcements(id TEXT, title TEXT, content_html TEXT, content_text TEXT, pinned INT, author_id TEXT, author_name TEXT, author_avatar TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
      CREATE TABLE orbit_members(user_id TEXT,is_active INT,is_test_account INT);
      CREATE TABLE announcement_receipts(announcement_id TEXT,user_id TEXT);
      INSERT INTO orbit_members VALUES('甲',1,0),('乙',1,0),('测试',0,1);
      INSERT INTO announcements VALUES('1','置顶','<p>正文</p>','正文',1,'甲','甲','','2026-01-01','2026-01-01',NULL),('2','新','文','文',0,'乙','乙','','2026-02-01','2026-02-01',NULL),('3','测试','文','文',0,'测试','测试','','2026-02-01','2026-02-01',NULL);
      INSERT INTO announcement_receipts VALUES('1','甲'),('1','乙'),('1','测试'),('3','测试');`);
    const service: AnnouncementsService = Object.assign(Object.create(AnnouncementsService.prototype), {
      roster: { countActive: () => 1 },
      annRepo: {
        query: (sql: string, [viewer]: string[]) =>
          db
            .query(
              sql
                .replaceAll(/::(?:int|text)/g, '')
                .replaceAll('$1', '$viewer')
                .replaceAll(/BOOL_OR\(([^)]+)\)/gi, 'MAX($1)'),
            )
            .all({ $viewer: viewer }),
      },
    });
    const ordinary = await service.list({ userId: '甲' } as never);
    expect<unknown>(ordinary.map((a) => a.id)).toEqual(['1', '2']);
    expect<unknown>(ordinary[0]).toMatchObject({
      contentHtml: '<p>正文</p>',
      contentText: '正文',
      readCount: 2,
      totalCount: 2,
      isReadByMe: true,
    });
    const testing = await service.list({ userId: '测试', isTestAccount: true } as never);
    expect<unknown>(testing.find((a) => a.id === '3')).toMatchObject({ readCount: 0, isReadByMe: true });
  } finally {
    db.close();
  }
});

it('全是未发布草稿时不绑定活跃版本，仍返回最新、待审和最近撤回的版本', async () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE mini_app_versions(id TEXT PRIMARY KEY, app_id TEXT, channel TEXT, status TEXT, created_at INTEGER);
      INSERT INTO mini_app_versions VALUES
        ('待审', '甲', 'release', 'pending', 2), ('旧待审', '甲', 'release', 'pending', 1),
        ('最近撤回', '乙', 'release', 'withdrawn', 3), ('更早撤回', '乙', 'release', 'withdrawn', 1);`);
    const apps = ['甲', '乙'].map(id => ({
      id, ownerId: '作者', status: 'draft', activeVersionId: null, createdAt: new Date(0), updatedAt: new Date(0),
    }));
    const appQuery = {
      where() { return this; }, andWhere() { return this; }, orderBy() { return this; }, addOrderBy() { return this; },
      getMany: () => apps,
    };
    let where = '';
    let ids: string[] = [];
    const versionQuery = {
      where(sql: string, params: { ids: string[]; activeIds?: string[] }) {
        expect(sql).not.toContain(':...activeIds');
        expect(params).not.toHaveProperty('activeIds');
        where = sql.replace(':...ids', params.ids.map(() => '?').join(', '));
        ids = params.ids;
        return this;
      },
      orderBy() { return this; }, addOrderBy() { return this; },
      getMany: () => db.query(`SELECT id, app_id AS appId, channel, status, created_at AS createdAt
        FROM mini_app_versions v WHERE ${where} ORDER BY created_at DESC, id DESC`).all(...ids),
    };
    const service: MiniAppsService = Object.assign(Object.create(MiniAppsService.prototype), {
      appRepo: { createQueryBuilder: () => appQuery }, versionRepo: { createQueryBuilder: () => versionQuery },
    });
    const items = await service.list({ userId: '作者' } as never, {});
    expect(items.map(item => [item.id, item.activeVersion?.id, item.latestVersion?.id,
      item.pendingVersion?.id, item.recoveryVersion?.id])).toEqual([
      ['甲', undefined, '待审', '待审', undefined],
      ['乙', undefined, '最近撤回', undefined, '最近撤回'],
    ]);
  } finally {
    db.close();
  }
});

for (const history of [1, 10, 50]) {
  it(`工坊从 ${history} 条历史中按时间与编号选取版本并区分作者、审核人、管理员与普通成员`, async () => {
    const db = new Database(':memory:');
    try {
      db.exec('CREATE TABLE mini_app_versions(id TEXT, app_id TEXT, channel TEXT, status TEXT, created_at INT)');
      function versionStatus(i: number) {
        if (i === 0 || i === history - 2) return 'approved';
        return i === history - 1 ? 'withdrawn' : 'pending';
      }
      const versions = Array.from({ length: history }, (_, i) => ({
        id: String(i).padStart(3, '0'),
        appId: '游戏',
        createdAt: new Date(i < history - 3 ? i : history),
        channel: 'release',
        status: versionStatus(i),
      })).reverse();
      const add = db.prepare('INSERT INTO mini_app_versions VALUES(?,?,?,?,?)');
      for (const v of versions) add.run(v.id, v.appId, v.channel, v.status, v.createdAt.getTime());
      const app = {
        id: '游戏',
        ownerId: '甲',
        activeVersionId: '000',
        type: 'minigame',
        status: 'suspended',
        createdAt: new Date(0),
        updatedAt: new Date(0),
      };
      let where = '';
      let args: Record<string, unknown> = {};
      let returned = 0;
      let fullHistory = false;
      const versionsQb = {
        where(s: string, p: Record<string, unknown>) {
          where = s;
          args = p;
          return this;
        },
        orderBy() {
          return this;
        },
        addOrderBy() {
          return this;
        },
        getMany() {
          if (fullHistory) return versions;
          const sql = where.replaceAll(':...ids', "'游戏'").replaceAll(':...activeIds', "'000'");
          expect<unknown>(args.ids).toEqual(['游戏']);
          const hits = db
            .query('SELECT id FROM mini_app_versions v WHERE ' + sql + ' ORDER BY v.created_at DESC, v.id DESC')
            .all() as { id: string }[];
          returned = hits.length;
          return hits.map(({ id }) => versions.find((v) => v.id === id)!);
        },
      };
      db.exec(`CREATE TABLE mini_apps(id TEXT, owner_id TEXT, status TEXT, visibility TEXT);
        INSERT INTO mini_apps VALUES('游戏','甲','suspended','public');
        CREATE TABLE orbit_members(user_id TEXT, is_test_account INT);
        INSERT INTO orbit_members VALUES('甲',0);`);
      const clauses: string[] = [];
      let bindings: Record<string, string> = {};
      const apps = {
        where(sql: string, params: Record<string, string>) {
          clauses.length = 0;
          bindings = {};
          return this.andWhere(sql, params);
        },
        andWhere(sql: string, params?: Record<string, string>) {
          clauses.push(sql);
          for (const [key, value] of Object.entries(params ?? {})) bindings[':' + key] = value;
          return this;
        },
        orderBy() {
          return this;
        },
        addOrderBy() {
          return this;
        },
        getMany: () =>
          db
            .query('SELECT a.id FROM mini_apps a WHERE ' + clauses.join(' AND '))
            .all(bindings)
            .map(() => app),
      };
      const service: MiniAppsService = Object.assign(Object.create(MiniAppsService.prototype), {
        appRepo: { createQueryBuilder: () => apps },
        versionRepo: { createQueryBuilder: () => versionsQb },
      });
      const captain = { userId: '队长', isCaptain: true, permissions: [] };
      const reviewer = { userId: '审核人', permissions: [OrbitPermission.MiniappReview] };
      const manager = { userId: '管理员', permissions: [OrbitPermission.MiniappManage] };
      expect(await service.list(captain as never, {})).toEqual([]);
      for (const user of [{ userId: '甲' }, reviewer, manager, { userId: '丙' }]) {
        app.status = user.userId === '丙' ? 'published' : 'suspended';
        db.query('UPDATE mini_apps SET status=?').run(app.status);
        const [item] = await service.list(user as never, {});
        fullHistory = true;
        expect<unknown>(await service.list(user as never, {})).toEqual([item]);
        fullHistory = false;
        expect<unknown>(item!.activeVersion?.id).toBe('000');
        expect<unknown>(item!.pendingVersion).toBeNull();
        expect<unknown>(returned).toBe(history === 1 ? 1 : 2);
        expect<unknown>(item!.latestVersion?.id).toBe(
          history === 1 || user.userId !== '丙' ? versions[0]!.id : undefined,
        );
        expect<unknown>(item!.canDeleteGame).toBe(user.userId === '甲' || user === manager ? true : undefined);
        expect<unknown>(item!.recoveryVersion?.id).toBe(user.userId === '甲' ? versions[0]!.id : undefined);
      }
      db.exec('UPDATE orbit_members SET is_test_account=1');
      expect(await service.list(reviewer as never, {})).toEqual([]);
      expect(await service.list({ userId: '测试', isTestAccount: true } as never, {})).toHaveLength(1);
      db.exec('UPDATE orbit_members SET is_test_account=0');
      if (history > 1) {
        versions[0]!.status = 'pending';
        db.query('UPDATE mini_app_versions SET status=? WHERE id=?').run('pending', versions[0]!.id);
        expect(await service.list(captain as never, { pending: true })).toEqual([]);
        for (const user of [{ userId: '甲' }, reviewer, manager]) {
          expect((await service.list(user as never, { pending: true }))[0]?.pendingVersion?.id).toBe(versions[0]!.id);
        }
      }
    } finally {
      db.close();
    }
  });
}

it('账本两类视图与旧读取同口径，日期、测试流水和作废状态不会影响有效余额', async () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE punch_users(id TEXT,status TEXT);
      CREATE TABLE ledger(id TEXT,type TEXT,status TEXT,team_id TEXT,amount_cents INTEGER,occurred_at TEXT,created_at TEXT,category TEXT,created_by TEXT);
      INSERT INTO punch_users VALUES('甲','active'),('测试','test');
      INSERT INTO ledger VALUES('1','income','active','队',997,'2026-12-01','2026-12-01','项目','甲'),
      ('2','expense','voided','队',371,'2026-12-01','2026-12-01','项目','甲'),('3','income','active','队',77777,'2026-12-01','2026-12-01','项目','测试');`);
    const ctl = Object.assign(Object.create(PunchTeamOpsController.prototype), {
      ledgerRepo: {
        createQueryBuilder: () => {
          const clauses: string[] = [];
          const params: Record<string, string> = {};
          const projections: string[] = [];
          let sort = '';
          let limit = 500;
          const rows = (select: string) =>
            db
              .query(
                'SELECT ' + select + ' FROM ledger e WHERE ' + clauses.join(' AND ') + sort + ' LIMIT ' + limit,
              )
              .all(params) as Record<string, unknown>[];
          return {
            where(sql: string, bindings?: Record<string, Date | string>) {
              return this.andWhere(sql, bindings);
            },
            andWhere(sql: string, bindings?: Record<string, Date | string>) {
              clauses.push(sql);
              for (const [k, v] of Object.entries(bindings ?? {}))
                params[':' + k] = v instanceof Date ? v.toISOString().slice(0, 10) : v;
              return this;
            },
            select(sql: string | string[], alias: string) {
              if (typeof sql === 'string') projections.push(sql + ' AS ' + alias);
              return this;
            },
            addSelect(sql: string, alias: string) {
              projections.push(sql + ' AS ' + alias);
              return this;
            },
            orderBy(key: string, dir: string) {
              sort = ' ORDER BY ' + key + ' ' + dir;
              return this;
            },
            addOrderBy(key: string, dir: string) {
              sort += ',' + key + ' ' + dir;
              return this;
            },
            take(n: number) {
              limit = n;
              return this;
            },
            getMany: () =>
              rows('e.*').map((r) => ({
                ...r,
                occurredAt: new Date(String(r.occurred_at)),
                amountCents: r.amount_cents,
              })),
            getRawOne: () => rows(projections.join(','))[0],
          };
        },
      },
    });
    const user = { teamId: '队', userId: '甲' };
    const entries = await ctl.ledgerOverview(user, {
      view: 'entries',
      status: 'voided',
      category: '项目',
      from: '无效日期',
    });
    expect(entries.summary).toEqual(await ctl.ledgerSummary(user, undefined, undefined, 'active'));
    expect(entries.entries.items.map((row: { id: string }) => row.id)).toEqual(['2']);
    expect(entries.summary.netCents).toBe(997);
    const trend = await ctl.ledgerOverview(user, { view: 'trend', granularity: 'day' });
    expect(trend.trend).toEqual(await ctl.ledgerTrend(user, 'day'));
    expect(trend.trend.items[0].incomeCents).toBe(997);
    expect(
      (await ctl.ledgerOverview(user, { view: 'entries', from: '2026-12-05', to: '2026-12-01' })).entries.items,
    ).toEqual([]);
  } finally {
    db.close();
  }
});
