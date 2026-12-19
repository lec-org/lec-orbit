import { byId, report, sdk, compact } from '../overlay.js';

const refresh = byId('refresh');
const punch = byId('primary');
const clock = byId('elapsed');
compact(clock);

let state;
let revision = 0;
let pending = false;
const duration = seconds => [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60]
  .map(n => String(n).padStart(2, '0')).join(':');

function render(next) {
  revision++;
  state = next;
  clock.textContent = next.checkedIn ? duration(next.elapsedSeconds) : '待签到';
  const week = byId('week');
  week.hidden = next.weekSeconds == null;
  week.max = next.weekTargetSeconds || 1;
  week.value = next.weekSeconds ?? 0;
  byId('summary').textContent = `本周 ${week.hidden ? '待同步' : duration(next.weekSeconds)} · ${next.statusLabel}`;
  punch.textContent = next.checkedIn ? '签退' : '签到';
  punch.disabled = pending || next.authenticated === false || (!next.checkedIn && next.networkAllowed === false);
}

async function reload() {
  const current = ++revision;
  refresh.disabled = punch.disabled = true;
  try {
    const next = await sdk.floating.getState();
    if (current === revision) render(next);
  } catch {
    if (current === revision) report('读取失败，请刷新');
  } finally {
    refresh.disabled = false;
  }
}

punch.onclick = async () => {
  if (pending || !state) return;
  pending = punch.disabled = refresh.disabled = true;
  report('正在提交…');
  try {
    const result = await sdk.floating.submitPunch(state.checkedIn ? 'checkOut' : 'checkIn');
    report(result.message || (result.ok ? '打卡成功' : '打卡失败，请刷新'));
  } catch {
    report('结果未确认，请先核对考勤记录');
  } finally {
    pending = false;
    await reload();
  }
};
refresh.onclick = () => { report(''); void reload(); };
const unsubscribe = sdk.floating.onStateChanged(render);
const offDue = sdk.reminders.onDue(event => report(event.title));
window.onpagehide = () => { unsubscribe(); offDue(); };
void reload();

for (const [id, title, intervalMinutes] of [['water','喝水',45], ['sit','活动',60]]) {
  const button = byId(id);
  button.onclick = async () => {
    const action = byId('action').value;
    button.disabled = true;
    try {
      if (action === 'cancel') {
        await sdk.reminders.cancel(id);
        report(`已取消${title}提醒`);
      } else {
        await sdk.reminders.schedule({ id, title: `该${title}啦`, intervalMinutes });
        report(`每 ${intervalMinutes} 分钟提醒${title}`);
      }
    } catch {
      report('操作失败，请重试');
    } finally {
      button.disabled = false;
    }
  };
}
