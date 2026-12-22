import type { TimeIntervalMs } from './time.js';

export interface UserDailyMetrics {
  dailySeconds: Map<string, number>;
  dailyIntervals: Map<string, TimeIntervalMs[]>;
  nightOwlDays: Set<string>;
  earlyBirdDays: Set<string>;
  overnightSeconds: Map<string, number>;
  recordedByWeek: Map<string, number>;
  activeCurrentWeekSeconds: number;
}

export function emptyMetrics(): UserDailyMetrics {
  return {
    dailySeconds: new Map(),
    dailyIntervals: new Map(),
    nightOwlDays: new Set(),
    earlyBirdDays: new Set(),
    overnightSeconds: new Map(),
    recordedByWeek: new Map(),
    activeCurrentWeekSeconds: 0,
  };
}
