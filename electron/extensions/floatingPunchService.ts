import { z } from 'zod';
import type { TrayPunchSummary, QuickPunchRequest, FloatingPunchResult } from '../../src/shared/ipc';

export interface FloatingPunchServiceDeps {
  getUserId: () => string | null;
  confirm: (message: string) => Promise<boolean>;
  getFloatingState: () => TrayPunchSummary;
  submitPunch: (action: QuickPunchRequest['action']) => Promise<FloatingPunchResult> | FloatingPunchResult;
  showMainWindow: () => void;
}

export class FloatingPunchService {
  private pending = false;

  constructor(private readonly deps: FloatingPunchServiceDeps) {}

  static summary(state: TrayPunchSummary) {
    const { checkedIn, elapsedSeconds, todaySeconds, weekSeconds, weekTargetSeconds, networkAllowed, authenticated, statusLabel } = state;
    return { checkedIn, elapsedSeconds, todaySeconds, weekSeconds, weekTargetSeconds, networkAllowed, authenticated, statusLabel };
  }

  summarize(state: TrayPunchSummary) {
    return FloatingPunchService.summary(state);
  }

  getState() {
    if (!this.deps.getUserId()) throw new Error('请先登录 Orbit');
    return FloatingPunchService.summary(this.deps.getFloatingState());
  }

  async refreshState() {
    const user = this.deps.getUserId();
    if (!user) throw new Error('请先登录 Orbit');
    if (this.pending) throw new Error('考勤正在处理中');
    this.pending = true;
    try {
      const result = await this.deps.submitPunch('refresh');
      if (this.deps.getUserId() !== user) throw new Error('登录状态已变更');
      if (!result.ok) throw new Error(result.message || '考勤刷新失败');
      return this.getState();
    } finally {
      this.pending = false;
    }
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
      const message = action === 'checkIn' ? '确认现在签到？'
        : '确认现在签退？若未通过工作室网络验证，将按最后一次确认有效的时间结算。';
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
