import { installDock } from './dock.js';
import { byId, report, sdk, compact } from '../overlay.js';

const refresh = byId('refresh');
const punch = byId('primary');
const clock = byId('elapsed');
const week = byId('week');
compact(clock);
installDock();

let state;
let receivedAt;
let timer;
let revision = 0;
let pending = false;
const duration = seconds => [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60]
  .map(n => String(n).padStart(2, '0')).join(':');

function updateClock() {
  const delta = state.checkedIn ? Math.max(0, Math.floor((Date.now() - receivedAt) / 1000)) : 0;
  clock.textContent = state.checkedIn ? duration(state.elapsedSeconds + delta) : '待签到';
  if (!week.hidden) week.value = state.weekSeconds + delta;
  const total = week.hidden ? '待同步' : duration(state.weekSeconds + delta);
  byId('summary').textContent = `本周 ${total} · ${state.statusLabel}`;
}

function syncClock() {
  clearInterval(timer);
  if (!state || document.hidden) return;
  updateClock();
  if (state.checkedIn) timer = setInterval(updateClock, 1000);
}

function render(next) {
  revision++;
  state = next;
  receivedAt = Date.now();
  week.hidden = next.weekSeconds == null;
  week.max = next.weekTargetSeconds || 1;
  syncClock();
  punch.textContent = next.checkedIn ? '签退' : '签到';
  updatePunchButton();
}

function updatePunchButton() {
  punch.disabled = pending || !state || state.authenticated === false || (!state.checkedIn && state.networkAllowed === false);
}

async function reload(force = false) {
  const current = ++revision;
  pending = refresh.disabled = punch.disabled = true;
  try {
    const next = await (force ? sdk.floating.refreshState() : sdk.floating.getState());
    if (current === revision) render(next);
    if (force) report(!state.checkedIn && state.networkAllowed === false ? '当前网络不允许签到' : '考勤已刷新');
  } catch {
    if (force || current === revision) report('刷新失败，请重试');
  } finally {
    pending = refresh.disabled = false;
    updatePunchButton();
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
    await reload();
  }
};
refresh.onclick = () => { report('正在检测网络…'); void reload(true); };
const unsubscribe = sdk.floating.onStateChanged(render);
const due = byId('due');
const reminders = new Map();
let reminderTimer;
const offDue = sdk.reminders.onDue(({ id, title }) => {
  reminders.set(id, title);
  due.hidden = false;
  due.textContent = [...reminders.values()].join(' · ');
  clearTimeout(reminderTimer);
  reminderTimer = setTimeout(() => {
    reminders.clear();
    due.hidden = true;
    due.textContent = '';
  }, 30_000);
});
document.addEventListener('visibilitychange', syncClock);
window.onpagehide = () => {
  revision++;
  clearInterval(timer);
  clearTimeout(reminderTimer);
  document.removeEventListener('visibilitychange', syncClock);
  unsubscribe();
  offDue();
};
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
