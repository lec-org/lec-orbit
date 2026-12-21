import { describe, expect, test } from 'bun:test';
import { belongsToWeek, dailyMinutes, loadRecordsSince, trendHours } from '../src/pages/punch-growth/growthData';

describe('成长数据', () => {
  test('先按上海自然日聚合秒再换算分钟，保留真实零记录', () => {
    const minutes = dailyMinutes([
      { checkInTime: '2026-11-30T15:59:00Z', durationSeconds: 0 },
      { checkInTime: '2026-11-30T16:00:00Z', durationSeconds: 35 },
      { checkInTime: '2026-12-01T12:00:00Z', durationSeconds: 40 },
    ]);
    expect([...minutes]).toEqual([['2026-11-30', 0], ['2026-12-01', 1]]);
    expect(minutes.has('2026-12-02')).toBe(false);
    expect(belongsToWeek('2026-12-06', '2026-11-30')).toBe(true);
    expect(belongsToWeek('2026-12-07', '2026-11-30')).toBe(false);
  });

  test('趋势按周升序对齐变动目标，不将缺失周补零', () => {
    expect(trendHours([])).toEqual([]);
    expect(trendHours([
      { weekKey: '2026-11-30', totalDurationSeconds: 900, weeklyGoalSeconds: 7200 },
      { weekKey: '2026-11-16', totalDurationSeconds: 0, weeklyGoalSeconds: 3600 },
    ])).toEqual([{ week: '2026-11-16', actual: 0, goal: 1 }, { week: '2026-11-23', actual: null, goal: null }, { week: '2026-11-30', actual: .25, goal: 2 }]);
  });

  test('空分页正常返回，次页失败不展示不完整的空月', async () => {
    await expect(loadRecordsSince('', async () => [], () => true)).resolves.toEqual([]);
    const first = Array.from({ length: 100 }, (_, index) => ({ id: String(index), checkInTime: '2026-12-01T11:00:00Z', checkOutTime: null, durationSeconds: 0 }));
    await expect(loadRecordsSince('2026-11-01', async page => {
      if (page === 1) return first;
      throw Error('网络不可用');
    }, () => true)).rejects.toThrow('网络不可用');
  });
});
