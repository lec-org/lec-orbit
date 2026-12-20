import { describe, expect, jest, test } from 'bun:test';
import {
  HealthReminderTimer,
  ML_PER_DRINK,
} from '../electron/reminders/healthReminderTimer';
import type { HealthReminderDueEvent } from '../src/shared/ipc';
import { CHECKOUT_URGENT_SECONDS } from '../src/shared/reminders';

describe('HealthReminderTimer', () => {
  test('未签到时不逐秒轮询，跨日清零，签到和切号时切换节拍', () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date(2026, 11, 7, 23, 59, 35));
      let reads = 0;
      const changes: number[] = [];
      const timer = new HealthReminderTimer({}, {
        now: () => { reads++; return new Date(); },
        onChange: state => changes.push(state.waterMl),
      });
      timer.completeAction('water');
      timer.start();
      timer.start();
      const baseline = reads;
      jest.advanceTimersByTime(24_000);
      expect(reads).toBe(baseline);
      expect(changes.at(-1)).toBeGreaterThan(0);
      jest.advanceTimersByTime(1_000);
      expect(changes.at(-1)).toBe(0);
      timer.updatePunchStatus(true, CHECKOUT_URGENT_SECONDS - 2);
      jest.advanceTimersByTime(2_000);
      expect(timer.getSnapshot().checkoutAlertActive).toBe(true);
      timer.updatePunchStatus(false, 0);
      const afterCheckout = reads;
      jest.advanceTimersByTime(10_000);
      expect(reads).toBe(afterCheckout);
      timer.updatePunchStatus(true, 0);
      timer.resetPunchSession();
      const afterReset = reads;
      jest.advanceTimersByTime(10_000);
      expect(reads).toBe(afterReset);
      timer.stop();
      timer.updatePunchStatus(true, 0);
      const afterStop = reads;
      jest.advanceTimersByTime(65_000);
      expect(reads).toBe(afterStop);
    } finally {
      jest.useRealTimers();
    }
  });

  test('仅在打卡期间推进喝水与久坐计时，签退后自动暂停并保留当前进度', () => {
    let clock = new Date(2026, 11, 7, 10, 0, 0);
    const dueEvents: HealthReminderDueEvent[] = [];
    const timer = new HealthReminderTimer(
      {
        hydrationReminderEnabled: true,
        hydrationReminderMinutes: 30,
        sedentaryReminderEnabled: true,
        sedentaryReminderMinutes: 45,
      },
      {
        now: () => clock,
        onReminderDue: (ev) => dueEvents.push(ev),
      },
    );

    // 未打卡时不推进计时
    timer.tick(1000);
    expect(timer.getSnapshot().waterElapsedSec).toBe(0);
    expect(timer.getSnapshot().sitElapsedSec).toBe(0);

    // 签到后正常累计
    timer.updatePunchStatus(true, 0);
    timer.tick(1200);
    expect(timer.getSnapshot().waterElapsedSec).toBe(1200);
    expect(timer.getSnapshot().sitElapsedSec).toBe(1200);

    // 签退后自动暂停并保留已累计进度
    timer.updatePunchStatus(false, 0);
    timer.tick(900);
    expect(timer.getSnapshot().waterElapsedSec).toBe(1200);
    expect(timer.getSnapshot().sitElapsedSec).toBe(1200);
    expect(dueEvents).toHaveLength(0);

    // 再次签到继续计时直至喝水到期（1800s）
    timer.updatePunchStatus(true, 0);
    timer.tick(600);
    expect(timer.getSnapshot().waterElapsedSec).toBe(1800);
    expect(timer.hasActiveAlert()).toBe(true);
    expect(dueEvents.map((e) => e.kind)).toEqual(['water']);

    // 重复推进不会重复广播到期回调
    timer.tick(120);
    expect(dueEvents.map((e) => e.kind)).toEqual(['water']);
  });

  test('关闭提醒接管层不重置计时，执行喝水/起身动作重置计时并累加当日统计', () => {
    const clock = new Date(2026, 11, 7, 15, 20, 0);
    const timer = new HealthReminderTimer(
      {
        hydrationReminderEnabled: true,
        hydrationReminderMinutes: 45,
        sedentaryReminderEnabled: true,
        sedentaryReminderMinutes: 60,
      },
      { now: () => clock },
    );

    timer.updatePunchStatus(true, 0);
    timer.tick(45 * 60);
    expect(timer.hasActiveAlert()).toBe(true);

    // 点小叉关闭：保持满格计时不归零，但清除活跃接管态
    timer.dismissAlert('water');
    expect(timer.getSnapshot().waterElapsedSec).toBe(45 * 60);
    expect(timer.getSnapshot().waterDismissed).toBe(true);
    expect(timer.hasActiveAlert()).toBe(false);

    // 主动记录喝水：重置计时、清 dismissed 并累加饮水量
    timer.completeAction('water');
    const afterDrink = timer.getSnapshot();
    expect(afterDrink.waterElapsedSec).toBe(0);
    expect(afterDrink.waterDismissed).toBe(false);
    expect(afterDrink.waterMl).toBe(ML_PER_DRINK);
    expect(afterDrink.lastDrinkText).toBe('15:20');

    // 记录起身
    timer.completeAction('sit');
    const afterStand = timer.getSnapshot();
    expect(afterStand.sitElapsedSec).toBe(0);
    expect(afterStand.standCount).toBe(1);
    expect(afterStand.lastStandText).toBe('15:20');
  });

  test('4h45m 激活即将超时接管提醒，手动关闭后本会话静默，签退后复位', () => {
    const timer = new HealthReminderTimer(
      { hydrationReminderEnabled: false, sedentaryReminderEnabled: false },
      { now: () => new Date(2026, 11, 7, 14, 0, 0) },
    );

    timer.updatePunchStatus(true, CHECKOUT_URGENT_SECONDS - 10);
    expect(timer.getSnapshot().checkoutAlertActive).toBe(false);

    timer.tick(10);
    expect(timer.getSnapshot().checkoutAlertActive).toBe(true);
    expect(timer.hasActiveAlert()).toBe(true);

    timer.dismissAlert('checkout');
    expect(timer.getSnapshot().checkoutAlertActive).toBe(false);
    expect(timer.getSnapshot().checkoutAlertDismissed).toBe(true);
    expect(timer.hasActiveAlert()).toBe(false);

    // 同一会话内继续计时不重复弹
    timer.tick(60);
    expect(timer.getSnapshot().checkoutAlertActive).toBe(false);

    // 签退后复位，下一次新会话到达 4h45m 可再次触发
    timer.updatePunchStatus(false, 0);
    expect(timer.getSnapshot().checkoutAlertDismissed).toBe(false);
    timer.updatePunchStatus(true, CHECKOUT_URGENT_SECONDS);
    expect(timer.getSnapshot().checkoutAlertActive).toBe(true);
  });

  test('跨自然日自动清零当日饮水、起身统计与计时', () => {
    let clock = new Date(2026, 11, 7, 23, 55, 0);
    const timer = new HealthReminderTimer({}, { now: () => clock });
    timer.updatePunchStatus(true, 0);
    timer.completeAction('water');
    timer.completeAction('sit');
    timer.tick(300);
    expect(timer.getSnapshot().waterMl).toBe(ML_PER_DRINK);
    expect(timer.getSnapshot().standCount).toBe(1);

    clock = new Date(2026, 11, 8, 0, 5, 0);
    const rolled = timer.getSnapshot();
    expect(rolled.dateKey).toBe('2026-12-08');
    expect(rolled.waterMl).toBe(0);
    expect(rolled.standCount).toBe(0);
    expect(rolled.waterElapsedSec).toBe(0);
    expect(rolled.sitElapsedSec).toBe(0);
  });

  test('支持自定义每日饮水目标与单次饮水量档位并实时生效', () => {
    const timer = new HealthReminderTimer(
      {
        hydrationDailyGoalMl: 2500,
        hydrationCupMl: 350,
      },
      { now: () => new Date(2026, 11, 7, 11, 0, 0) },
    );

    expect(timer.getSnapshot().waterGoalMl).toBe(2500);
    expect(timer.getSnapshot().waterCupMl).toBe(350);

    timer.completeAction('water');
    expect(timer.getSnapshot().waterMl).toBe(350);

    timer.updateConfig({ hydrationDailyGoalMl: 1500, hydrationCupMl: 150 });
    timer.completeAction('water');
    expect(timer.getSnapshot().waterGoalMl).toBe(1500);
    expect(timer.getSnapshot().waterCupMl).toBe(150);
    expect(timer.getSnapshot().waterMl).toBe(500);
  });

  test('关闭提醒后调大间隔，重新累计到新阈值时会再次弹出提醒', () => {
    const dueEvents: HealthReminderDueEvent[] = [];
    const timer = new HealthReminderTimer(
      {
        hydrationReminderEnabled: true,
        hydrationReminderMinutes: 30,
        sedentaryReminderEnabled: true,
        sedentaryReminderMinutes: 30,
      },
      {
        now: () => new Date(2026, 11, 7, 10, 0, 0),
        onReminderDue: (ev) => dueEvents.push(ev),
      },
    );

    timer.updatePunchStatus(true, 0);
    timer.tick(30 * 60);
    expect(timer.hasActiveAlert()).toBe(true);
    expect(dueEvents.map((e) => e.kind)).toEqual(['water', 'sit']);

    // 用户关闭两项提醒
    timer.dismissAlert('water');
    timer.dismissAlert('sit');
    expect(timer.getSnapshot().waterDismissed).toBe(true);
    expect(timer.getSnapshot().sitDismissed).toBe(true);
    expect(timer.hasActiveAlert()).toBe(false);

    // 调大间隔至 60 分钟，同步重置 dismissed 与 dueEmitted
    timer.updateConfig({
      hydrationReminderMinutes: 60,
      sedentaryReminderMinutes: 60,
    });
    expect(timer.getSnapshot().waterDismissed).toBe(false);
    expect(timer.getSnapshot().sitDismissed).toBe(false);
    expect(timer.hasActiveAlert()).toBe(false);

    // 继续累计满 60 分钟，两项提醒再次触发且悬浮球接管层重新激活
    timer.tick(30 * 60);
    expect(timer.getSnapshot().waterElapsedSec).toBe(60 * 60);
    expect(timer.getSnapshot().sitElapsedSec).toBe(60 * 60);
    expect(timer.getSnapshot().waterDismissed).toBe(false);
    expect(timer.getSnapshot().sitDismissed).toBe(false);
    expect(timer.hasActiveAlert()).toBe(true);
    expect(dueEvents.map((e) => e.kind)).toEqual(['water', 'sit', 'water', 'sit']);
  });

  test('当日饮水量达标后停止喝水计时与提醒，调高目标或跨日后恢复', () => {
    let clock = new Date(2026, 11, 7, 10, 0, 0);
    const dueEvents: HealthReminderDueEvent[] = [];
    const timer = new HealthReminderTimer(
      {
        hydrationReminderEnabled: true,
        hydrationReminderMinutes: 30,
        hydrationDailyGoalMl: 500,
        hydrationCupMl: 250,
        sedentaryReminderEnabled: true,
        sedentaryReminderMinutes: 30,
      },
      {
        now: () => clock,
        onReminderDue: (ev) => dueEvents.push(ev),
      },
    );

    timer.updatePunchStatus(true, 0);
    timer.completeAction('water');
    timer.completeAction('water');
    expect(timer.getSnapshot().waterMl).toBe(500);

    // 达标后推进计时：喝水不再计时也不触发提醒，久坐照常提醒
    timer.tick(30 * 60);
    expect(timer.getSnapshot().waterElapsedSec).toBe(0);
    expect(timer.getSnapshot().sitElapsedSec).toBe(30 * 60);
    expect(dueEvents.map((e) => e.kind)).toEqual(['sit']);

    // 调高每日目标后恢复喝水计时与提醒
    timer.updateConfig({ hydrationDailyGoalMl: 1000 });
    timer.tick(30 * 60);
    expect(timer.getSnapshot().waterElapsedSec).toBe(30 * 60);
    expect(dueEvents.map((e) => e.kind)).toEqual(['sit', 'water']);

    // 调低目标使其重新达标时立即关闭喝水活跃提醒（先关闭久坐以便只测喝水）
    timer.dismissAlert('sit');
    expect(timer.hasActiveAlert()).toBe(true);
    timer.updateConfig({ hydrationDailyGoalMl: 500 });
    expect(timer.hasActiveAlert()).toBe(false);

    // 跨日后当日饮水量清零，喝水计时重新恢复
    clock = new Date(2026, 11, 8, 9, 0, 0);
    timer.tick(30 * 60);
    expect(timer.getSnapshot().waterMl).toBe(0);
    expect(timer.getSnapshot().waterElapsedSec).toBe(30 * 60);
    expect(dueEvents.map((e) => e.kind)).toEqual(['sit', 'water', 'water', 'sit']);
  });
});

test('小程序按项接管计时，保留记录、签退预警和原始开关', () => {
  const events: string[] = [];
  const timer = new HealthReminderTimer({ hydrationReminderMinutes: 15, sedentaryReminderMinutes: 15 }, {
    onReminderDue: event => events.push(event.kind),
  });
  timer.completeAction('water');
  timer.completeAction('sit');
  timer.updatePunchStatus(true, 0);
  timer.setExternalReminders(['water']);
  timer.tick(900);
  expect(events).toEqual(['sit']);
  timer.setExternalReminders(['water', 'sit']);
  expect(timer.hasActiveAlert()).toBe(false);
  expect(timer.getSnapshot()).toMatchObject({
    waterEnabled: false, sitEnabled: false, waterMl: ML_PER_DRINK, standCount: 1, waterElapsedSec: 0,
  });
  timer.updatePunchStatus(true, CHECKOUT_URGENT_SECONDS);
  expect(timer.hasActiveAlert()).toBe(true);
  timer.updateConfig({ sedentaryReminderEnabled: false });
  timer.setExternalReminders([]);
  expect(timer.getSnapshot()).toMatchObject({ waterEnabled: true, sitEnabled: false });
  timer.tick(900);
  expect(events).toEqual(['sit', 'water']);
});
