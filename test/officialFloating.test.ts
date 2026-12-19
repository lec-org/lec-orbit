import { expect, test } from 'bun:test';
import { OfficialFloating } from '../electron/officialFloating';
import type { FloatingBallState } from '../src/shared/ipc';

test('用户取消、确认期间切号、重复点击不提交额外打卡', async () => {
  let user = 'a';
  let accepted = false;
  const calls: string[] = [];
  const bridge = new OfficialFloating({
    getUserId: () => user,
    confirm: async () => accepted,
    getFloatingState: () => ({ networkAllowed: true } as FloatingBallState),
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
