import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MiniAppReminderScheduler } from '../electron/reminders/miniAppReminderScheduler';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const spec = { id: 'tea', intervalMinutes: 1, title: '休息' };
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-reminder-'));
  dirs.push(dir);
  const session = { user: 'one' as string | null, now: 0 };
  const unavailable = new Set<string>();
  const sent: string[] = [];
  const corrupt: string[] = [];
  const create = () => new MiniAppReminderScheduler(dir, () => session.user,
    (app, r) => { sent.push([session.user, app, r.title].join('/')); }, () => session.now, () => corrupt.push(session.user!), (app) => !unavailable.has(app));
  return { session, unavailable, create, sent, scheduler: create(), folder: path.join(dir, 'miniapp-reminders'), corrupt };
}

describe('MiniAppReminderScheduler', () => {
  for (const invalid of ['[{', '[{"appId":1}]']) {
    test(`损坏存档 ${invalid} 只隔离一次，可清理并重新设置`, () => {
      const { scheduler, create, session, sent, folder, corrupt } = setup();
      scheduler.schedule('a', spec);
      fs.writeFileSync(path.join(folder, fs.readdirSync(folder)[0]), invalid);
      create().cancelAll('a');
      const backup = fs.readdirSync(folder)[0];
      expect(backup.endsWith('.bak')).toBe(true);
      expect(fs.readFileSync(path.join(folder, backup), 'utf8')).toBe(invalid);
      create().schedule('b', spec);
      session.now = 60_000;
      create().tick();
      expect(sent).toEqual(['one/b/休息']);
      expect(corrupt).toEqual(['one']);
    });
  }

  test('文件暂时无法读取时不覆盖也不当作损坏存档', () => {
    const { scheduler, create, folder, corrupt } = setup();
    scheduler.schedule('a', spec);
    const file = path.join(folder, fs.readdirSync(folder)[0]);
    fs.renameSync(file, file + '.saved');
    fs.mkdirSync(file);
    const restarted = create();
    expect(() => restarted.schedule('b', spec)).toThrow();
    expect(corrupt).toEqual([]);
    fs.rmdirSync(file);
    fs.renameSync(file + '.saved', file);
    restarted.schedule('b', spec);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toHaveLength(2);
  });

  test('同名提醒按账号和应用隔离，退出后不发送，取消可重复', () => {
    const { session, scheduler, sent } = setup();
    scheduler.schedule('a', spec);
    scheduler.schedule('b', spec);
    session.user = 'two';
    scheduler.schedule('a', spec);
    session.user = null;
    session.now = 60_000;
    scheduler.tick();
    expect(sent).toEqual([]);
    expect(() => scheduler.schedule('b', spec)).toThrow();
    session.user = 'one';
    scheduler.cancel('a', spec.id);
    scheduler.cancel('a', spec.id);
    scheduler.tick();
    session.user = 'two';
    scheduler.tick();
    expect(sent).toEqual(['one/b/休息', 'two/a/休息']);
  });

  test('覆盖重置倒计时，跨重启及休眠只补发一次，卸载后不再发送', () => {
    const { session, scheduler, sent, create } = setup();
    scheduler.schedule('a', spec);
    session.now = 30_000;
    scheduler.schedule('a', { ...spec, title: '新' });
    session.now = 60_000;
    scheduler.tick();
    expect(sent).toEqual([]);
    session.now = 900_000;
    create().tick();
    const next = create();
    next.tick();
    expect(sent).toEqual(['one/a/新']);
    session.now += 60_000;
    next.tick();
    next.cancelAll('a');
    session.now += 60_000;
    create().tick();
    expect(sent).toEqual(['one/a/新', 'one/a/新']);
  });

  test('清理包缓存和重启只暂停受影响应用，重新下载后最多补发一次', () => {
    const { session, unavailable, create, sent, scheduler } = setup();
    scheduler.schedule('a', spec);
    scheduler.schedule('b', { ...spec, intervalMinutes: 30 });
    unavailable.add('a');
    session.now = 120_000;
    const restarted = create();
    restarted.tick();
    expect(sent).toEqual([]);
    expect(() => restarted.schedule('a', { ...spec, title: '新' })).toThrow();
    session.now = 1_800_000;
    restarted.tick();
    expect(sent).toEqual(['one/b/休息']);
    unavailable.delete('a');
    create().tick();
    create().tick();
    expect(sent).toEqual(['one/b/休息', 'one/a/休息']);
    session.now += 60_000;
    create().tick();
    expect(sent.at(-1)).toBe('one/a/休息');
    expect(sent).toHaveLength(3);
  });

  for (const signInBeforeReinstall of [true, false]) {
    test(`未登录时卸载也会使所有账号的旧提醒失效：重装前登录=${signInBeforeReinstall}`, () => {
      const { session, unavailable, create, sent, scheduler } = setup();
      scheduler.schedule('a', spec);
      scheduler.schedule('b', spec);
      session.user = 'two';
      scheduler.schedule('a', spec);
      session.user = null;
      scheduler.invalidateApp('a');
      unavailable.add('a');
      session.now = 120_000;
      const restarted = create();
      session.user = 'one';
      if (signInBeforeReinstall) restarted.tick();
      unavailable.delete('a');
      restarted.tick();
      session.user = 'two';
      restarted.tick();
      expect(sent).toEqual(['one/b/休息']);
      restarted.schedule('a', { ...spec, title: '重新设置' });
      session.now += 60_000;
      create().tick();
      expect(sent).toEqual(['one/b/休息', 'two/a/重新设置']);
    });
  }

  test('拒绝身份注入、无效周期和超额创建，允许更新已有项', () => {
    const { scheduler } = setup();
    expect(() => scheduler.schedule('a', { ...spec, appId: 'b' })).toThrow();
    expect(() => scheduler.schedule('a', { ...spec, intervalMinutes: 0 })).toThrow();
    for (let i = 0; i < 8; i++) scheduler.schedule('a', { ...spec, id: String(i) });
    expect(() => scheduler.schedule('a', spec)).toThrow();
    scheduler.schedule('a', { ...spec, id: '0' });
    scheduler.schedule('b', spec);
  });
});

test('无任务、登出或取消最后一项时停止轮询，登录后恢复', () => {
  const { session, scheduler } = setup();
  const polling = () => !!Reflect.get(scheduler, 'timer');
  scheduler.start();
  try {
    expect(polling()).toBe(false);
    scheduler.schedule('ball', spec);
    expect(polling()).toBe(true);
    session.user = null;
    scheduler.refresh();
    expect(polling()).toBe(false);
    session.user = 'one';
    scheduler.refresh();
    expect(polling()).toBe(true);
    scheduler.cancelAll('ball');
    expect(polling()).toBe(false);
    scheduler.schedule('ball', spec);
    scheduler.invalidateApp('ball');
    expect(polling()).toBe(false);
    scheduler.stop();
    scheduler.start();
    expect(polling()).toBe(false);
  } finally {
    scheduler.stop();
  }
});

test('接管状态跟随账号、取消、缓存可用性、卸载代次及重启', () => {
  const { session, folder } = setup();
  let ids: string[] = [];
  let available = true;
  const scheduler = new MiniAppReminderScheduler(path.dirname(folder), () => session.user,
    () => {}, () => 0, undefined, () => available, () => { ids = scheduler.activeIds('ball'); });
  scheduler.start();
  try {
    scheduler.schedule('other', { ...spec, id: 'sit' });
    scheduler.schedule('ball', { ...spec, id: 'water' });
    expect(ids).toEqual(['water']);
    scheduler.cancel('ball', 'water');
    expect(ids).toEqual([]);
    scheduler.schedule('ball', { ...spec, id: 'sit' });
    scheduler.stop();
    expect(ids).toEqual([]);
    scheduler.start();
    expect(ids).toEqual(['sit']);
    session.user = 'two';
    scheduler.refresh();
    expect(ids).toEqual([]);
    session.user = 'one';
    scheduler.refresh();
    expect(ids).toEqual(['sit']);
    available = false;
    scheduler.tick();
    expect(ids).toEqual([]);
    available = true;
    scheduler.tick();
    expect(ids).toEqual(['sit']);
    scheduler.invalidateApp('ball');
    expect(ids).toEqual([]);
    scheduler.schedule('ball', { ...spec, id: 'water' });
    scheduler.cancelAll('ball');
    expect(ids).toEqual([]);
  } finally {
    scheduler.stop();
  }
});
