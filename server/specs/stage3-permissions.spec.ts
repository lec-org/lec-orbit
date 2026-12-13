import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type { INestApplication } from '@nestjs/common';
import { NodeAdapter } from '@nestjs/platform-node';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { APP_CONFIG, loadAppConfig } from '../src/config/env.config.js';
import { ALL_ENTITIES, ALL_MIGRATIONS } from '../src/database/data-source.js';
import { MailController } from '../src/modules/mail/mail.controller.js';
import { MailService } from '../src/modules/mail/mail.service.js';
import { AuthService, isCaptainRole, orbitPermissions } from '../src/modules/auth/auth.service.js';
import { OrbitPermission, type AuthUser } from '../src/modules/auth/auth.types.js';
import { CalendarOccurrenceService, MAX_AUTO_DOC_RETRIES } from '../src/modules/calendar/calendar-occurrence.service.js';
import { MeetingDocStatus } from '../src/modules/calendar/calendar.enums.js';
import { CalendarOccurrenceEntity } from '../src/modules/calendar/entities/calendar-occurrence.entity.js';
import { StudioCalendarController } from '../src/modules/calendar/studio-calendar.controller.js';
import { StudioCalendarService } from '../src/modules/calendar/studio-calendar.service.js';
import { EconomyLedgerService } from '../src/modules/economy/economy-ledger.service.js';
import { DocBridgeService } from '../src/modules/notifications/docbridge.service.js';
import { NotificationsService } from '../src/modules/notifications/notifications.service.js';
import { PunchNotificationEntity } from '../src/modules/punch/entities/punch-collab.entities.js';
import { PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import { PunchAttendanceController } from '../src/modules/punch/punch-attendance.controller.js';
import { PunchAttendanceService } from '../src/modules/punch/punch-attendance.service.js';
import type { PunchAuthUser } from '../src/modules/punch/punch-auth.guard.js';
import { PunchCardsService } from '../src/modules/punch/punch-cards.service.js';
import { PunchEligibilityController } from '../src/modules/punch/punch-eligibility.controller.js';
import { PunchNetworkPolicyService } from '../src/modules/punch/punch-network-policy.service.js';
import { PunchOverviewController } from '../src/modules/punch/punch-overview.controller.js';
import { PunchPointsService } from '../src/modules/punch/punch-points.service.js';
import { PunchRecordsController } from '../src/modules/punch/punch-records.controller.js';
import { PunchStatsAssessmentController, PunchStatsAssessmentService } from '../src/modules/punch/punch-stats-assessment.service.js';
import { PunchTeamOpsController } from '../src/modules/punch/punch-team-ops.controller.js';
import { PunchTitlesService } from '../src/modules/punch/punch-titles.service.js';
import { PunchUsersController } from '../src/modules/punch/punch-users.controller.js';
import { PunchUsersService } from '../src/modules/punch/punch-users.service.js';
import { PunchWeeklyReportsController } from '../src/modules/punch/punch-weekly-reports.controller.js';
import { RealtimeHub } from '../src/modules/realtime/realtime.hub.js';
import { DutyController } from '../src/modules/roster/duty.controller.js';
import { OrbitMemberEntity } from '../src/modules/roster/entities/orbit-member.entity.js';
import { RosterService } from '../src/modules/roster/roster.service.js';
import { S3StorageService } from '../src/modules/storage/s3-storage.service.js';
import { mockMeetingDelivery } from './calendar-occurrence-races.js';

const dsn = process.env.ORBIT_TEST_POSTGRES_DSN?.trim();
const cfg = loadAppConfig({ NODE_ENV: 'test', LEC_SSO_ORG_ID: 'studio' });
const calendar = '/api/v1/studio-calendar';
const announcements = '/api/v1/announcements';
const duty = '/api/v1/duty-schedule';
const ledger = '/team-ledger/admin';
const roles = ['member', 'captain', 'economy-admin', 'maintainer', 'release-ops', 'studio-admin', 'admin', 'senior-captain'];
const testers = ['test-captain', 'test-economy-admin', 'test-studio-admin'];
const date = '2030-01-05';
const meeting = { title: '例会', startDate: date, recurrenceType: 'WEEKLY' };
const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

function identity(token: string): AuthUser {
  const roles = [cfg.ssoOrgId + ':' + token.replace(/^test-/, '')];
  const permissions = orbitPermissions({ organization_id: cfg.ssoOrgId, organization_roles: roles }, cfg, 'jwt');
  if (token === 'review') permissions.push(OrbitPermission.PunchReportManage);
  if (token === 'notice') permissions.push(OrbitPermission.PunchNoticeSend);
  return {
    userId: token, username: token, displayName: token, avatar: '', organizations: [cfg.ssoOrgId],
    roles, permissions, isStudio: true, isCaptain: isCaptainRole(roles, cfg.ssoOrgId),
    isTestAccount: token.startsWith('test-'),
  };
}

it('实时推送按反馈、管理员通知和全员通知分别筛选订阅人', async () => {
  const save = async (item: unknown) => item;
  const repo = { create: (item: unknown) => item, save, find: async () => [] } as never;
  const controller = new PunchTeamOpsController(repo, repo, repo, repo, repo, repo, {} as never, cfg);
  const connection = new EventEmitter();
  const updates: string[] = [];
  const subscriber = (id: string): PunchAuthUser => ({
    ...identity(id), teamId: 'team', enrollYear: 2025, ssoSub: id, role: id === 'admin' ? 'admin' : 'member',
  });
  try {
    for (const id of ['admin', 'review', 'notice', 'studio-admin']) {
      controller.streamNotifications(subscriber(id), connection as never, {
        setHeader() {}, end() {},
        write(data: string) { if (data.includes('notifications.changed')) updates.push(id); },
      } as never);
    }
    await controller.createReport(subscriber('member'), { description: '反馈' });
    expect(updates.splice(0)).toEqual(['review', 'studio-admin']);
    const notice = { title: '公告', message: '开会' };
    await controller.createAdminNotice(subscriber('notice'), { ...notice, audience: 'team_admin' });
    expect(updates.splice(0)).toEqual(['notice', 'studio-admin']);
    await controller.createAdminNotice(subscriber('notice'), notice);
    expect(updates).toEqual(['admin', 'review', 'notice', 'studio-admin']);
  } finally { connection.emit('close'); }
});

describe.skipIf(!dsn)('队务权限与队内账本隔离（PostgreSQL / HTTP）', () => {
  const schema = 'permissions_' + randomUUID().replaceAll('-', '');
  const adapter = new NodeAdapter();
  const { bridge, hub } = mockMeetingDelivery();
  let db: DataSource;
  let app: INestApplication;
  let noticeId: string;
  let reportId: string;
  let imageId: string;

  beforeAll(async () => {
    db = await new DataSource({
      type: 'postgres', url: dsn, schema, entities: ALL_ENTITIES, migrations: ALL_MIGRATIONS,
      extra: { options: '-c search_path=' + schema },
    }).initialize();
    await db.query('CREATE SCHEMA "' + schema + '"');
    await db.runMigrations();
    // 邮件先加载 ESM 版 htmlparser2，再加载依赖它的公告清洗器，避免 Bun 并发加载冲突。
    const { AnnouncementsController } = await import('../src/modules/announcements/announcements.controller.js');
    const { AnnouncementsService } = await import('../src/modules/announcements/announcements.service.js');
    const ok = async () => ({ ok: true });
    const module = await Test.createTestingModule({
      controllers: [
        AnnouncementsController, MailController, StudioCalendarController, DutyController,
        PunchOverviewController, PunchAttendanceController, PunchRecordsController, PunchStatsAssessmentController,
        PunchEligibilityController, PunchUsersController, PunchWeeklyReportsController, PunchTeamOpsController,
      ],
      providers: [
        ...ALL_ENTITIES.map(entity => ({ provide: getRepositoryToken(entity), useValue: db.getRepository(entity) })),
        { provide: DataSource, useValue: db }, { provide: APP_CONFIG, useValue: cfg },
        { provide: AuthService, useValue: { verifyToken: identity } },
        RosterService, AnnouncementsService, StudioCalendarService, CalendarOccurrenceService,
        PunchAttendanceService, PunchNetworkPolicyService, PunchStatsAssessmentService, PunchUsersService,
        PunchPointsService, EconomyLedgerService,
        { provide: PunchCardsService, useValue: { getTeamWeekEntertainment: async () => ({}) } },
        { provide: PunchTitlesService, useValue: { invalidateTeamCache: () => {} } },
        { provide: RealtimeHub, useValue: hub }, { provide: DocBridgeService, useValue: bridge },
        { provide: NotificationsService, useValue: { createAndPush: ok, listForUser: async () => [] } },
        { provide: S3StorageService, useValue: {
          isConfigured: () => true, putPublicObject: async () => '/图片', putPunchPrivateObject: ok,
          getPunchPrivateObject: async () => ({ body: png, contentType: 'image/png' }),
        } },
        { provide: MailService, useValue: {
          getStatus: ok, listTemplates: async () => [], createTemplate: ok, upsertTemplate: ok,
          deleteOrResetTemplate: ok, previewTemplate: ok, enqueue: ok, enqueueBatch: ok, listMessages: ok,
          getMessage: ok, getBatchSummary: ok, retryMessage: ok, cancelMessage: ok, retryBatchFailed: ok,
        } },
      ],
    }).compile();
    app = module.createNestApplication(adapter, { logger: false });
    await app.init();
    const now = new Date();
    for (const id of [...roles, ...testers, 'review', 'notice']) {
      const user = identity(id);
      await db.getRepository(PunchUserEntity).insert({
        id, teamId: 'team', username: id, displayName: id, logtoUserId: id, enrollYear: 2025,
        role: user.isCaptain ? 'admin' : 'member', status: user.isTestAccount ? 'test' : 'active',
        createdAt: now, updatedAt: now,
      });
      await app.get(RosterService).upsertFromAuth(user);
    }
    const form = new FormData();
    form.set('description', '仅反馈管理员可见');
    form.set('images', new Blob([png], { type: 'image/png' }), 'report.png');
    const report = await request('member', 'POST', '/reports', 201, form);
    const notice = await request('captain', 'POST', '/notifications/admin/notices', 201, { title: '公告', message: '例会' });
    noticeId = notice.id;
    reportId = report.id;
    imageId = report.images[0].id;
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    if (db?.isInitialized) {
      try { await db.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE'); }
      finally { await db.destroy(); }
    }
  });

  async function request(token: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, status: number, body?: object) {
    const form = body instanceof FormData ? new Request('http://localhost', { method, body }) : null;
    const response = await adapter.inject({
      method, url,
      headers: { authorization: 'Bearer ' + token, 'content-type': form?.headers.get('content-type') ?? 'application/json' },
      payload: form ? Buffer.from(await form.arrayBuffer()) : JSON.stringify(body),
    });
    expect(response.statusCode, token + ' ' + method + ' ' + url + ' ' + response.body.slice(0, 200)).toBe(status);
    if (status === 204) expect(response.body).toBe('');
    if (String(response.headers['content-type']).includes('application/json')) return response.json();
    return response.body;
  }

  for (const token of [...roles, ...testers]) {
    const team = ['captain', 'senior-captain', 'studio-admin'].includes(token);
    const finance = ['economy-admin', 'studio-admin'].includes(token);

    it(token + ' 的账本八个接口独立授权', async () => {
      const read = ['economy-admin', 'studio-admin'].includes(token.replace(/^test-/, ''));
      for (const path of ['overview', 'entries', 'summary', 'trend', 'export']) {
        const data = await request(token, 'GET', ledger + '/' + path, read ? 200 : 403);
        if (read && path === 'overview') expect(data.errors).toEqual({});
      }
      const entry = await request(token, 'POST', ledger + '/entries', finance ? 201 : 403, {
        type: 'income', amountCents: 100, occurredAt: new Date().toISOString(), category: '队费',
      });
      const reversal = await request(token, 'POST', ledger + '/entries/' + entry.id + '/reversal', finance ? 201 : 403, {});
      const voided = await request(token, 'PATCH', ledger + '/entries/' + reversal.id + '/void', finance ? 200 : 403, {});
      if (finance) expect(voided).toMatchObject({ status: 'voided', reversalOfEntryId: entry.id });
    });

    it(token + ' 的公告、邮件、值日及日历管理', async () => {
      const write = team ? 200 : 403;
      const create = team ? 201 : 403;
      const ann = await request(token, 'POST', announcements, create, { title: '公告', contentHtml: '<p>开会</p>' });
      const path = announcements + '/' + (ann.id ?? randomUUID());
      await request(token, 'PATCH', path, write, { pinned: true });
      await request(token, 'POST', path + '/remind-unread', write);
      await request(token, 'DELETE', path, write);
      const form = new FormData();
      form.set('file', new Blob([png], { type: 'image/png' }), 'image.png');
      await request(token, 'POST', '/api/v1/uploads/image', write, form);

      const mail = '/api/v1/mail';
      const inspect = team || token === 'test-captain' || token === 'test-studio-admin';
      const template = { name: '会议', bannerSubtitle: '会议', bannerSlogan: '会议', subjectTemplate: '会议', bodyTemplate: '会议', signature: '团队' };
      const message = { templateId: 'meeting', vars: {}, idempotencyKey: '唯一', toEmail: 'test@example.org' };
      const id = randomUUID();
      await request(token, 'GET', mail + '/status', inspect ? 200 : 403);
      await request(token, 'GET', mail + '/templates', inspect ? 200 : 403);
      await request(token, 'POST', mail + '/preview', inspect ? 200 : 403, message);
      await request(token, 'POST', mail + '/templates', create, template);
      await request(token, 'PUT', mail + '/templates/meeting', write, template);
      await request(token, 'DELETE', mail + '/templates/meeting', write);
      await request(token, 'POST', mail + '/send', team ? 202 : 403, message);
      await request(token, 'POST', mail + '/send-batch', team ? 202 : 403, { batchKey: '批次', templateId: 'meeting', recipients: [message] });
      for (const path of ['/messages', '/messages/' + id, '/batches/' + id]) await request(token, 'GET', mail + path, write);
      for (const path of ['/messages/' + id + '/retry', '/messages/' + id + '/cancel', '/batches/' + id + '/retry']) {
        await request(token, 'POST', mail + path, write);
      }
      const { version } = await request('member', 'GET', duty, 200);
      await request(token, 'PUT', duty, write, { groups: [['甲']], version });

      const owner = token === 'member' ? 'maintainer' : 'member';
      const event = await request(owner, 'POST', calendar + '/events', 201, meeting);
      const eventPath = calendar + '/events/' + event.id;
      const { items } = await request(owner, 'GET', calendar + '/events?from=' + date + '&to=' + date, 200);
      const occurrence = items.find((item: { id: string }) => item.id === event.id);
      const occurrencePath = calendar + '/occurrences/' + occurrence.occurrenceId;
      await request(token, 'POST', calendar + '/events', create, { ...meeting, autoDocEnabled: true, recurrenceUntilDate: date });
      await request(token, 'PATCH', eventPath, write, { title: '改名' });
      await request(token, 'PATCH', eventPath, write, { autoDocEnabled: true });
      await request(token, 'PATCH', occurrencePath, write, { startTime: '09:15' });
      const doc = await request(token, 'POST', occurrencePath + '/document', write);
      if (team) expect(doc.docStatus).toBe('ready');
      await request(token, 'PATCH', occurrencePath, write, { cancelled: true });
      await request(token, 'DELETE', eventPath, write);
    });

    it(token + ' 的考勤、成员、资格、活动、周报、反馈与通知', async () => {
      const read = team || token === 'test-captain' || token === 'test-studio-admin';
      const write = team ? 200 : 403;
      const create = team ? 201 : 403;
      const now = new Date();
      const target = 'target-' + token;
      await db.getRepository(PunchUserEntity).insert({
        id: target, username: target, displayName: target, teamId: 'team', enrollYear: 2025, createdAt: now, updatedAt: now,
      });
      const session = await request('member', 'POST', '/attendance/check-in', 201, {});
      await request('member', 'POST', '/attendance/check-out', 201, {});
      for (const path of [
        '/admin/attendance/overview', '/stats/admin/weekly-durations', '/attendance/admin/current-week-adjustment-context',
        '/attendance/admin/weekly-adjustments', '/records/admin/export',
        '/users/admin/members', '/member-eligibility/admin/entries', '/team-events/admin/events', '/weekly-reports/admin',
        '/reports/admin', '/reports/admin/' + reportId + '/images/' + imageId, '/notifications/admin/sent',
      ]) {
        const result = await request(token, 'GET', path, read ? 200 : 403);
        if (read && path === '/admin/attendance/overview') expect(result.errors).toEqual({});
      }
      const network = ['maintainer', 'release-ops', 'studio-admin'].includes(token);
      const allowlist = '/attendance/admin/network-allowlist';
      await request(token, 'GET', allowlist, network || token === 'test-studio-admin' ? 200 : 403);
      await request(token, 'PATCH', allowlist + '/' + target, network ? 204 : 403, { enabled: true });
      await request(token, 'POST', '/attendance/admin/current-week-duration-adjustments', create, {
        userId: 'member', operation: 'add', durationSeconds: 60,
      });
      await request(token, 'PATCH', '/records/admin/' + session.id + '/mark', write, { isMarked: true });
      await request(token, 'DELETE', '/records/admin/' + session.id, write);
      await request(token, 'PATCH', '/users/admin/members/' + target, write, { displayName: '新名称' });
      await request(token, 'DELETE', '/users/admin/members/' + target, write);
      const entries = '/member-eligibility/admin/entries';
      const entry = await request(token, 'POST', entries, create, { studentId: token, realName: '甲' });
      await request(token, 'PATCH', entries + '/' + entry.id, write, { status: 'blocked' });
      await request(token, 'DELETE', entries + '/' + entry.id, write);
      const event = await request(token, 'POST', '/team-events/admin/events', create, { title: '会议', eventAt: now.toISOString() });
      await request(token, 'PATCH', '/team-events/admin/events/' + event.id, write, { status: 'done' });
      await request(token, 'PATCH', '/reports/admin/' + reportId, write, { status: 'processed' });
      await request(token, 'POST', '/notifications/admin/notices', create, { title: '公告', message: '例会' });
      await request(token, 'GET', '/notifications/admin/' + noticeId + '/read-status', read ? 200 : 403);
    });
  }

  it('成员可读公告与回执、标记已读及改删自己创建的日程，不能配置自动建页', async () => {
    const ann = await request('captain', 'POST', announcements, 201, { title: '公告', contentHtml: '请阅读' });
    await request('member', 'GET', '/api/v1/inbox/overview', 200);
    await request('member', 'GET', announcements, 200);
    await request('member', 'POST', announcements + '/' + ann.id + '/read', 200);
    const receipts = await request('member', 'GET', announcements + '/' + ann.id + '/receipts', 200);
    expect(receipts.read).toContainEqual(expect.objectContaining({ userId: 'member' }));
    await request('test-captain', 'GET', announcements + '/' + ann.id + '/receipts', 403);
    const event = await request('member', 'POST', calendar + '/events', 201, meeting);
    const path = calendar + '/events/' + event.id;
    await request('member', 'PATCH', path, 403, { autoDocEnabled: true });
    await request('member', 'PATCH', path, 200, { title: '新会议' });
    await request('member', 'DELETE', path, 200);
  });

  it('反馈与管理员通知单独授权，列表、未读数和回执均不可绕过可见范围', async () => {
    const notice = await request('captain', 'POST', '/notifications/admin/notices', 201, {
      audience: 'team_admin', title: '队内通知', message: '限管理员',
    });
    const report = await db.getRepository(PunchNotificationEntity).findOneByOrFail({ sourceId: reportId });
    for (const token of ['review', 'notice', 'admin', 'maintainer', 'economy-admin', 'studio-admin']) {
      const canReview = token === 'review' || token === 'studio-admin';
      const canSend = token === 'notice' || token === 'studio-admin';
      const { items } = await request(token, 'GET', '/notifications/me?status=all', 200);
      const ids = items.map((item: { id: string }) => item.id);
      expect(ids.includes(report.id)).toBe(canReview);
      expect(ids.includes(notice.id)).toBe(canSend);
      const before = await request(token, 'GET', '/notifications/me/unread-count', 200);
      await request(token, 'PATCH', '/notifications/' + report.id + '/ack', canReview ? 200 : 404);
      await request(token, 'PATCH', '/notifications/' + notice.id + '/ack', canSend ? 200 : 404);
      const after = await request(token, 'GET', '/notifications/me/unread-count', 200);
      expect(before.count - after.count).toBe(Number(canReview) + Number(canSend));
    }
  });

  it('有成员管理权限也不能停用、降级或删除本队唯一活跃管理员及受控测试账号', async () => {
    const users = db.getRepository(PunchUserEntity);
    await users.update({ id: 'admin' }, { role: 'member' });
    for (const target of ['captain', 'test-captain']) {
      const path = '/users/admin/members/' + target;
      await request('studio-admin', 'PATCH', path, 403, { status: 'disabled' });
      await request('studio-admin', 'PATCH', path, 403, { role: 'member' });
      await request('studio-admin', 'DELETE', path, 403);
    }
    expect(await users.findOneByOrFail({ id: 'captain' })).toMatchObject({ status: 'active', role: 'admin' });
  });

  it('自动扫描复核本组织花名册，失权后停止重试且不再请求建页', async () => {
    const event = await request('studio-admin', 'POST', calendar + '/events', 201, {
      ...meeting, startDate: '2032-01-03', autoDocEnabled: true,
    });
    const roster = db.getRepository(OrbitMemberEntity);
    const occurrences = app.get(CalendarOccurrenceService);
    const repo = db.getRepository(CalendarOccurrenceEntity);
    await roster.update({ userId: 'studio-admin' }, { rolesJson: ['senior-captain'], isCaptain: false });
    await occurrences.scanDue(new Date('2032-01-02T09:00:00+08:00'));
    expect((await repo.findOneByOrFail({ eventId: event.id, originalDate: '2032-01-03' })).docStatus).toBe(MeetingDocStatus.READY);
    await roster.update({ userId: 'studio-admin' }, { rolesJson: ['other:studio-admin'], isCaptain: true });
    const calls = bridge.ensureMeetingDoc.mock.calls.length;
    await occurrences.scanDue(new Date('2032-01-09T09:00:00+08:00'));
    await occurrences.scanDue(new Date('2032-01-09T10:00:00+08:00'));
    expect(await repo.findOneByOrFail({ eventId: event.id, originalDate: '2032-01-10' })).toMatchObject({
      docStatus: 'failed', docError: expect.stringContaining('失去权限'),
      docRetryCount: MAX_AUTO_DOC_RETRIES, docNextRetryAt: null,
    });
    expect(bridge.ensureMeetingDoc.mock.calls.length).toBe(calls);
  });
});
