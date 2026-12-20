import { byId, report, sdk } from '../overlay.js';

export function installDock() {
  const settings = document.createElement('button');
  settings.id = 'dock-settings';
  settings.textContent = '外观';
  const options = document.createElement('dialog');
  options.setAttribute('aria-label', '外观与贴边');
  document.body.append(options);
  byId('refresh').after(settings);
  settings.onclick = () => options.showModal();
  options.className = 'dock-options';
  options.innerHTML = `<select aria-label="悬浮球主题">
    <option value="auto">跟随 Orbit</option>
    <option value="light">浅色</option>
    <option value="dark">深色</option>
  </select>
  <label title="贴边并收起后，移开鼠标自动隐藏"><input type="checkbox">贴边自动隐藏</label>
  <form method="dialog"><button>完成</button></form>`;
  const theme = options.querySelector('select');
  const autoHide = options.querySelector('input');
  theme.value = localStorage.getItem('dock.theme') || 'auto';
  if (!theme.value) theme.value = 'auto';
  const canTuck = typeof sdk.overlay.setTucked === 'function';
  autoHide.disabled = !canTuck;
  autoHide.checked = canTuck && localStorage.getItem('dock.autoHide') !== 'false';
  if (!canTuck) autoHide.parentElement.title = '升级 Orbit 后可使用贴边自动隐藏';

  let hostTheme;
  function applyTheme() {
    document.documentElement.dataset.theme = theme.value === 'auto' ? hostTheme || 'auto' : theme.value;
  }
  applyTheme();
  theme.onchange = () => {
    localStorage.setItem('dock.theme', theme.value);
    applyTheme();
  };
  const offTheme = sdk.env.onThemeChange(value => {
    hostTheme = value;
    applyTheme();
  });
  sdk.env.getTheme().then(value => {
    hostTheme ??= value;
    applyTheme();
  }).catch(() => report('暂时使用系统主题'));

  const dock = byId('dock');
  const toggle = byId('toggle');
  const body = document.body;
  let timer;
  let request = 0;
  let hovered = body.matches(':hover');
  let tucked = false;
  function setTucked(next) {
    if (!canTuck || tucked === next) return;
    const seq = ++request;
    tucked = next;
    body.classList.toggle('tucked', next);
    sdk.overlay.setTucked(next).catch(() => {
      if (seq !== request) return;
      tucked = !next;
      body.classList.toggle('tucked', tucked);
      report('贴边操作失败，请重试');
    });
  }
  function schedule() {
    clearTimeout(timer);
    if (!autoHide.checked || !body.dataset.edge || hovered || document.hidden ||
        !body.classList.contains('compact') || toggle.matches(':focus-visible')) {
      setTucked(false);
      return;
    }
    timer = setTimeout(() => setTucked(true), 420);
  }
  autoHide.onchange = () => {
    localStorage.setItem('dock.autoHide', String(autoHide.checked));
    schedule();
  };
  let revision = 0;
  dock.onclick = async () => {
    const current = ++revision;
    dock.disabled = true;
    try {
      const edge = await sdk.overlay.snapToEdge();
      if (current !== revision) return;
      body.dataset.edge = edge;
      report(autoHide.checked ? '已贴边，收起后移开鼠标可隐藏' : '已贴边');
      schedule();
    } catch {
      report('贴边失败，请重试');
    } finally {
      dock.disabled = false;
    }
  };
  byId('drag').addEventListener('pointerdown', event => {
    if (event.button || !event.isPrimary) return;
    revision++;
    delete body.dataset.edge;
    schedule();
  });
  body.addEventListener('pointerenter', () => { hovered = true; schedule(); });
  body.addEventListener('pointerleave', () => { hovered = false; schedule(); });
  toggle.addEventListener('focus', schedule);
  toggle.addEventListener('blur', schedule);
  toggle.addEventListener('click', () => {
    clearTimeout(timer);
    setTucked(false);
  }, true);
  const observer = new MutationObserver(schedule);
  observer.observe(body, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', schedule);
  window.addEventListener('pagehide', () => {
    clearTimeout(timer);
    observer.disconnect();
    offTheme();
  }, { once: true });
}
