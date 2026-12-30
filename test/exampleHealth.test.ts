import { expect, test } from 'bun:test';
import { dayKey, healthForDay, recordHealth, changeReminder } from '../example-extensions/floating-ball/health.js';

test('本地午夜重置记录，保留目标和间隔', () => {
  const today = dayKey(new Date(2026, 11, 31, 23, 59));
  const tomorrow = dayKey(new Date(2027, 0, 1, 0, 0));
  const start = healthForDay({ goal: 1800, cup: 300, water: 30 }, today);
  const result = recordHealth(recordHealth(start, 'drink', today), 'stand', today);
  expect(result).toMatchObject({ ml: 300, stands: 1 });
  expect(healthForDay(JSON.parse(JSON.stringify(result)), tomorrow)).toMatchObject({
    ml: 0, stands: 0, goal: 1800, cup: 300, water: 30, undo: null,
  });
});

test('更换杯量不影响撤销，重复撤销不产生负数', () => {
  const drink = recordHealth(null, 'drink');
  const undone = recordHealth({ ...drink, cup: 500 }, 'undo');
  expect(undone.ml).toBe(0);
  expect(recordHealth(undone, 'undo')).toEqual(undone);
  expect(recordHealth(recordHealth(drink, 'stand'), 'undo')).toMatchObject({ ml: 250, stands: 0 });
  expect(healthForDay({ goal: -4, cup: 'abc', sit: 999 })).toMatchObject({ goal: 2000, cup: 250, sit: 60 });
});

test('自定义间隔沿用旧提醒 ID，取消独立生效', async () => {
  const requests: unknown[] = [];
  const api = { schedule: async (r: unknown) => requests.push(r), cancel: async (id: string) => requests.push(id) };
  await changeReminder(api, 'schedule', 'water', 35);
  await changeReminder(api, 'cancel', 'sit', 60);
  expect(requests).toEqual([{ id: 'water', title: '该喝水啦', intervalMinutes: 35 }, 'sit']);
});
