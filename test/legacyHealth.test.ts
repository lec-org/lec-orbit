import { expect, test } from 'bun:test';
import { readLegacyHealth } from '../electron/legacyHealth';
import { OrbitConfigSchema } from '../src/shared/ipc';

const config = OrbitConfigSchema.parse({
  hydrationDailyGoalMl: 1800,
  hydrationCupMl: 300,
  hydrationReminderMinutes: 35,
  sedentaryReminderMinutes: 70,
  hydrationReminderEnabled: true,
  sedentaryReminderEnabled: true,
  lastLoginHandle: 'private',
});

test('只提供设备级偏好，不公开账号、当日记录和开关', () => {
  expect(readLegacyHealth('', config, 'member')).toEqual({ goal: 1800, cup: 300, water: 35, sit: 70 });
});

test('无有效账号时拒绝读取偏好', () => {
  expect(() => readLegacyHealth('', config, ' ')).toThrow('请先登录');
});
