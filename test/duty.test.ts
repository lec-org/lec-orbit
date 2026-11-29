import { expect, test } from 'bun:test';
import {
  currentDutyAnchor,
  dutyWeek,
  dutyWeekDetails,
  findFirstInvalidDutyLine,
  isDutyMemberMatch,
  parseDutyGroupsText,
  parseDutyGroupsTextStrict,
  serializeDutyGroups,
} from '../src/shared/duty';

test('首次保存时客户端时钟慢一秒也显示首组，空排班仍不显示组号', () => {
  const now = Date.parse('2027-01-03T15:59:59Z');
  expect(dutyWeek(now, { anchor: '2027-01-04', groups: [['甲'], ['乙']] })).toEqual({ index: 0, dates: '01.04 – 01.10' });
  expect(dutyWeek(now, { anchor: null, groups: [] }).index).toBe(-1);
});

test('跨年后仍在同一班次，直到北京时间周一零点换组，末组后回到首组', () => {
  const schedule = { anchor: '2026-12-28', groups: [['甲'], ['乙']] };
  expect(dutyWeek(Date.parse('2027-01-03T15:59:59Z'), schedule)).toEqual({ index: 0, dates: '12.28 – 01.03' });
  expect(dutyWeek(Date.parse('2027-01-03T16:00:00Z'), schedule).index).toBe(1);
  expect(dutyWeek(Date.parse('2027-01-10T16:00:00Z'), schedule).index).toBe(0);
});

test('dutyWeekDetails 准确计算下周轮换、星期、进度与早于起始周的边界', () => {
  const schedule = { anchor: '2026-12-28', groups: [['甲', '乙'], ['丙'], ['丁']] };
  // 北京时间 2026-12-30（周三，第 3 天，距下周一剩余 4 天）
  const wednesday = Date.parse('2026-12-30T04:00:00Z');
  const details = dutyWeekDetails(wednesday, schedule);
  expect(details.index).toBe(0);
  expect(details.nextIndex).toBe(1);
  expect(details.dates).toBe('12.28 – 01.03');
  expect(details.nextDates).toBe('01.04 – 01.10');
  expect(details.dayOfWeek).toBe(3);
  expect(details.weekdayLabel).toBe('周三');
  expect(details.daysRemaining).toBe(4);
  expect(details.progress).toBeCloseTo(3 / 7, 5);
  expect(details.beforeAnchor).toBe(false);

  // 客户端时钟比起始周慢一秒：展示首周日期，但进度应为 0 而非上周日的 100%
  const before = dutyWeekDetails(Date.parse('2027-01-03T15:59:59Z'), {
    anchor: '2027-01-04',
    groups: [['甲'], ['乙']],
  });
  expect(before.index).toBe(0);
  expect(before.dates).toBe('01.04 – 01.10');
  expect(before.beforeAnchor).toBe(true);
  expect(before.progress).toBe(0);
  expect(before.daysRemaining).toBe(7);

  expect(currentDutyAnchor(wednesday)).toBe('2026-12-28');
});

test('严格解析拦截仅含分隔符的行并返回真实行号，防止意外清空排班', () => {
  expect(parseDutyGroupsTextStrict('、，，')).toEqual([[]]);
  expect(parseDutyGroupsTextStrict('张三、李四\n、，\n王五')).toEqual([
    ['张三', '李四'],
    [],
    ['王五'],
  ]);
  expect(parseDutyGroupsTextStrict('   \n  ')).toEqual([]);
  expect(findFirstInvalidDutyLine('\n\n、，，')).toBe(3);
  expect(findFirstInvalidDutyLine('张三、李四\n\n、，\n王五')).toBe(3);
  expect(findFirstInvalidDutyLine('张三、李四\n\n王五')).toBe(-1);
});

test('成员姓名规范化匹配与文本/分组双向序列化一致', () => {
  expect(isDutyMemberMatch(' 林清扬 ', ['林清扬', 'linqy'])).toBe(true);
  expect(isDutyMemberMatch('LinQY', ['linqy'])).toBe(true);
  expect(isDutyMemberMatch('苏晚晴', ['林清扬', null])).toBe(false);

  const parsed = parseDutyGroupsText('张三、李四\n王五, 赵六，钱七\n\n');
  expect(parsed).toEqual([
    ['张三', '李四'],
    ['王五', '赵六', '钱七'],
  ]);
  expect(serializeDutyGroups(parsed)).toBe('张三、李四\n王五、赵六、钱七');
});
