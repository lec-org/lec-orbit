import type { OrbitConfig } from '../src/shared/ipc';

/**
 * health-reminders.json is shared across accounts and has no owner field.
 * Never read daily totals or timer state, even when only one account is signed in.
 * The host confirms device-wide preferences before invoking this adapter.
 */
export function readLegacyHealth(_userDataDir: string, config: OrbitConfig, subject: string) {
  if (!subject.trim()) throw new Error('请先登录 Orbit');
  return {
    goal: config.hydrationDailyGoalMl,
    cup: config.hydrationCupMl,
    water: config.hydrationReminderMinutes,
    sit: config.sedentaryReminderMinutes,
  };
}
