export const sdk = window.orbitSDK;
export const byId = id => document.getElementById(id);
export function report(text) {
  byId('status').textContent = text;
}

// 默认同步 Orbit 宿主主题（若应用自身通过 dock.js 管理自定义主题，则覆盖 data-theme）
if (!document.documentElement.dataset.theme && sdk?.env?.getTheme) {
  const applyHostTheme = value => {
    if (value === 'light' || value === 'dark') {
      document.documentElement.dataset.theme = value;
    } else {
      delete document.documentElement.dataset.theme;
    }
  };
  sdk.env.getTheme().then(applyHostTheme).catch(() => {});
  const offHostTheme = sdk.env.onThemeChange?.(applyHostTheme);
  window.addEventListener('pagehide', () => offHostTheme?.(), { once: true });
}

window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) void sdk.overlay.close();
});

const drag = byId('drag');
drag.onpointerdown = e => {
  if (e.button || !e.isPrimary) return;
  drag.setPointerCapture(e.pointerId);
  sdk.overlay.startDrag().catch(() => report('拖动失败，请重试'));
};
drag.onlostpointercapture = () => sdk.overlay.endDrag().catch(() => report('请重新拖动'));
byId('dock').onclick = () => sdk.overlay.snapToEdge().catch(() => report('贴边失败，请重试'));

export function compact(content) {
  const toggle = document.createElement('button');
  toggle.id = 'toggle';
  toggle.textContent = '收起';
  const slot = document.createComment('expanded');
  content.before(slot);
  byId('dock').after(toggle);
  toggle.onclick = async () => {
    const closing = !document.body.classList.contains('compact');
    toggle.disabled = true;
    try {
      await sdk.overlay.resize(closing ? 80 : 296, closing ? 80 : 300);
      document.body.classList.toggle('compact', closing);
      if (closing) {
        toggle.replaceChildren(content);
        toggle.ariaLabel = '展开';
      } else {
        slot.after(content);
        toggle.textContent = '收起';
        toggle.ariaLabel = '收起';
      }
    } catch {
      report('调整大小失败，请重试');
    } finally {
      toggle.disabled = false;
      toggle.focus();
    }
  };
}
