const key = 'orbit.health.v1';
const fields = {
  goal: [2000, 500, 5000],
  cup: [250, 50, 1000],
  water: [45, 15, 180],
  sit: [60, 15, 180],
};

export function dayKey(now = new Date()) {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].join('-');
}

export function healthForDay(raw, date = dayKey()) {
  const next = { date, ml: 0, stands: 0, undo: null };
  for (const [name, [fallback, min, max]] of Object.entries(fields)) {
    const value = raw?.[name];
    next[name] = Number.isInteger(value) && value >= min && value <= max ? value : fallback;
  }
  if (raw?.date === date) {
    for (const name of ['ml', 'stands']) {
      if (Number.isSafeInteger(raw[name]) && raw[name] >= 0) next[name] = raw[name];
    }
    if (raw.undo === 'stand' && next.stands) next.undo = 'stand';
    if (Number.isInteger(raw.undo) && raw.undo > 0 && raw.undo <= next.ml) next.undo = raw.undo;
  }
  return next;
}

export function recordHealth(raw, action, date = dayKey()) {
  const next = healthForDay(raw, date);
  if (action === 'drink') {
    next.ml += next.cup;
    next.undo = next.cup;
  } else if (action === 'stand') {
    next.stands++;
    next.undo = 'stand';
  } else if (action === 'undo' && next.undo) {
    if (next.undo === 'stand') next.stands--;
    else next.ml -= next.undo;
    next.undo = null;
  }
  return next;
}

export async function changeReminder(api, action, id, minutes) {
  const title = id === 'water' ? '喝水' : '活动';
  if (action === 'cancel') {
    await api.cancel(id);
    return `已取消${title}提醒`;
  }
  await api.schedule({ id, title: `该${title}啦`, intervalMinutes: minutes });
  return `每 ${minutes} 分钟提醒${title}`;
}

export function mountHealth(sdk, report) {
  const el = id => document.getElementById(id);
  const main = document.querySelector('main');
  const primary = el('primary');
  primary.insertAdjacentHTML('beforebegin', `
    <section id="healthBar">
      <button id="healthToggle" aria-controls="healthPanel" aria-expanded="false">健康记录</button>
    </section>
    <div id="healthPanel" hidden>
      <div id="healthToday">
        <span id="healthCount" aria-live="polite"></span>
        <progress id="hydration" aria-label="今日饮水目标"></progress>
        <section><button id="drink"></button><button id="stand">起身 +1</button></section>
        <section><button id="undo">撤销上次</button><button id="editHealth">调整目标与间隔</button></section>
      </div>
      <form id="healthSettings" hidden>
        <label>目标 ml<input type="number" name="goal" required></label>
        <label>每杯 ml<input type="number" name="cup" required></label>
        <label>喝水 分钟<input type="number" name="water" required></label>
        <label>活动 分钟<input type="number" name="sit" required></label>
        <button>保存</button><button type="button" id="discardHealth">取消</button>
        <button type="button" id="importHealth" hidden>读取本机旧版目标与间隔</button>
      </form>
    </div>`);
  el('healthBar').prepend(primary);
  const panel = el('healthPanel');
  const form = el('healthSettings');
  const toggle = el('healthToggle');
  const importButton = el('importHealth');
  let settingsRevision = 0;
  let canImport = false;
  let importedDraft = false;
  let state = healthForDay(null);
  try {
    const saved = localStorage.getItem(key);
    state = healthForDay(JSON.parse(saved));
    canImport = saved === null && Boolean(sdk.floating?.readLegacyHealth);
  } catch {
    report('读取健康记录失败，请检查本地存储');
  }

  function render() {
    el('healthCount').textContent = `今日 ${state.ml} / ${state.goal} ml · 起身 ${state.stands} 次`;
    el('hydration').max = state.goal;
    el('hydration').value = state.ml;
    el('drink').textContent = `喝水 +${state.cup} ml`;
    el('undo').disabled = !state.undo;
    el('water').textContent = `喝水 ${state.water} 分钟`;
    el('sit').textContent = `活动 ${state.sit} 分钟`;
  }

  function save(next) {
    try {
      if (importedDraft && localStorage.getItem(key) !== null) {
        report('已有新记录，未导入。请重新打开悬浮球');
        return false;
      }
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      report('未保存，请检查本地存储后重试');
      return false;
    }
    canImport = false;
    state = next;
    render();
    return true;
  }

  function rollDay() {
    const today = dayKey();
    if (state.date !== today) {
      state = healthForDay(state, today);
      render();
    }
  }

  function editing(active) {
    settingsRevision++;
    importedDraft = false;
    importButton.hidden = !canImport;
    form.hidden = !active;
    el('healthToday').hidden = active;
  }
  toggle.onclick = () => {
    rollDay();
    editing(false);
    panel.hidden = !panel.hidden;
    main.classList.toggle('health-open', !panel.hidden);
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
    toggle.textContent = panel.hidden ? '健康记录' : '返回考勤';
    report('');
  };
  el('editHealth').onclick = () => {
    for (const [name, [, min, max]] of Object.entries(fields)) {
      Object.assign(form.elements.namedItem(name), { min, max, value: state[name] });
    }
    editing(true);
    form.elements.namedItem('goal').focus();
    report('改间隔后请点下方提醒按钮重新设置');
  };
  form.oninput = () => {
    settingsRevision++;
    importButton.hidden = true;
  };
  importButton.onclick = async () => {
    if (importButton.disabled) return;
    const revision = ++settingsRevision;
    importButton.disabled = true;
    try {
      const legacy = await sdk.floating.readLegacyHealth();
      if (!legacy || revision !== settingsRevision || localStorage.getItem(key) !== null) return;
      importedDraft = true;
      const draft = healthForDay(legacy);
      for (const name of Object.keys(fields)) form.elements.namedItem(name).value = draft[name];
      report('请核对后保存。不会导入记录或开启提醒');
      form.elements.namedItem('goal').focus();
    } catch {
      if (revision === settingsRevision) report('读取失败，请重试或手动设置');
    } finally {
      importButton.disabled = false;
    }
  };
  el('discardHealth').onclick = () => {
    editing(false);
    el('editHealth').focus();
    report('');
  };
  form.onsubmit = event => {
    event.preventDefault();
    const next = healthForDay(state);
    for (const name of Object.keys(fields)) next[name] = form.elements.namedItem(name).valueAsNumber;
    if (!save(next)) return;
    editing(false);
    el('editHealth').focus();
    report('已保存，改间隔后请重新设置提醒');
  };
  for (const id of ['drink', 'stand', 'undo']) {
    el(id).onclick = () => {
      rollDay();
      if (id === 'undo' && !state.undo) {
        report('今天暂无可撤销记录');
        return;
      }
      if (save(recordHealth(state, id, state.date))) {
        report(id === 'undo' ? '已撤销' : id === 'drink' && state.ml >= state.goal ? '已达到今日饮水目标' : '已记录');
      }
    };
  }
  for (const id of ['water', 'sit']) {
    const button = el(id);
    button.onclick = async () => {
      if (button.disabled) return;
      button.disabled = true;
      try {
        report(await changeReminder(sdk.reminders, el('action').value, id, state[id]));
      } catch {
        report('操作失败，请重试');
      } finally {
        button.disabled = false;
      }
    };
  }
  render();
  let timer;
  function syncDay() {
    clearTimeout(timer);
    if (document.hidden) return;
    rollDay();
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    // A visible panel may cross a date boundary when the system time zone changes.
    timer = setTimeout(syncDay, Math.min(60_000, Math.max(1, midnight.getTime() - Date.now())));
  }
  document.addEventListener('visibilitychange', syncDay);
  window.addEventListener('focus', syncDay);
  const offResume = sdk.lifecycle.onResume(syncDay);
  window.addEventListener('pagehide', () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', syncDay);
    window.removeEventListener('focus', syncDay);
    offResume();
  }, { once: true });
  syncDay();
}
