import { expect, test } from 'bun:test';
import { FloatingPunchService } from '../electron/extensions/floatingPunchService';

test('网络缓存仍允许签到时也告知远程签退结算规则', async () => {
  let message = '';
  const bridge = new FloatingPunchService({
    getUserId: () => '甲',
    confirm: async text => { message = text; return false; },
    getFloatingState: () => ({ checkedIn: false, elapsedSeconds: 0, networkAllowed: true, statusLabel: '未打卡' }),
    showMainWindow: () => {},
    submitPunch: () => { throw new Error('取消后不应提交'); },
  });
  await bridge.submitPunch('checkOut');
  expect(message).toContain('按最后一次确认有效的时间结算');
  await bridge.submitPunch('checkIn');
  expect(message).toBe('确认现在签到？');
});

test('用户取消、确认期间切号、重复点击不提交额外打卡', async () => {
  let user = 'a';
  let accepted = false;
  const calls: string[] = [];
  const bridge = new FloatingPunchService({
    getUserId: () => user,
    confirm: async () => accepted,
    getFloatingState: () => ({ checkedIn: false, elapsedSeconds: 0, networkAllowed: true, statusLabel: '未打卡' }),
    showMainWindow: () => {},
    submitPunch: action => { calls.push(action); return { ok: true }; },
  });
  expect((await bridge.submitPunch('checkIn')).ok).toBe(false);
  accepted = true;
  const first = bridge.submitPunch('checkIn');
  user = 'b';
  expect((await first).ok).toBe(false);
  const second = bridge.submitPunch('checkOut');
  expect((await bridge.submitPunch('checkOut')).ok).toBe(false);
  expect((await second).ok).toBe(true);
  expect(calls).toEqual(['checkOut']);
});
