import { z } from 'zod';
import type { FloatingBallState, FloatingPunchAction, FloatingPunchResult } from '../src/shared/ipc';

interface OfficialFloatingDeps {
  getUserId: () => string | null;
  confirm: (message: string) => Promise<boolean>;
  getFloatingState: () => FloatingBallState;
  submitPunch: (action: FloatingPunchAction) => Promise<FloatingPunchResult> | FloatingPunchResult;
  showMainWindow: () => void;
}

export class OfficialFloating {
  private pending = false;

  constructor(private readonly deps: OfficialFloatingDeps) {}

  static summary(state: FloatingBallState) {
    const { checkedIn, elapsedSeconds, weekSeconds, weekTargetSeconds, networkAllowed, authenticated, statusLabel } = state;
    return { checkedIn, elapsedSeconds, weekSeconds, weekTargetSeconds, networkAllowed, authenticated, statusLabel };
  }

  getState() {
    if (!this.deps.getUserId()) throw new Error('请先登录 Orbit');
    return OfficialFloating.summary(this.deps.getFloatingState());
  }

  openMain(): void {
    this.deps.showMainWindow();
  }

  async submitPunch(raw: unknown): Promise<FloatingPunchResult> {
    const action = z.enum(['checkIn', 'checkOut']).parse(raw);
    const user = this.deps.getUserId();
    if (!user) return { ok: false, message: '请先登录 Orbit' };
    if (this.pending) return { ok: false, message: '考勤正在处理中' };
    this.pending = true;
    try {
      let message = action === 'checkIn' ? '确认现在签到？' : '确认现在签退？';
      if (action === 'checkOut' && this.deps.getFloatingState().networkAllowed === false) {
        message = '确认远程签退？若未通过工作室网络验证，将按最后一次确认有效的时间结算。';
      }
      if (!await this.deps.confirm(message)) {
        return { ok: false, message: '已取消考勤' };
      }
      if (this.deps.getUserId() !== user) return { ok: false, message: '登录状态已变更' };
      const result = await this.deps.submitPunch(action);
      if (this.deps.getUserId() !== user) return { ok: false, message: '登录状态已变更' };
      return result;
    } finally {
      this.pending = false;
    }
  }
}
