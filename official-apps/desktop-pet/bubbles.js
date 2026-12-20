import { byId, sdk, report } from '../overlay.js';
import { computeBubbleDurationMs, enqueuePetBubble, resolveMoodForLevel } from './petBubbleQueue.ts';

export function mountBubbles(packs, engine) {
  const toggle = byId('bot');
  const bubble = byId('bubble');
  const expand = byId('toggle');
  const body = document.body;
  let queue = [];
  let timer;
  function show() {
    clearTimeout(timer);
    const item = queue[0];
    body.classList.toggle('has-message', !!item);
    const compact = body.classList.contains('compact');
    if (compact) expand.ariaLabel = item ? '展开，有未读消息' : '展开';
    bubble.hidden = !item || document.hidden || compact;
    bubble.textContent = '';
    if (bubble.hidden) {
      if (!packs.custom && !document.hidden) engine.setMood('idle');
      return;
    }
    const mood = item.mood ?? resolveMoodForLevel(item.level);
    if (packs.custom) packs.react(mood);
    else engine.setMood(mood === 'alert' ? 'angry' : mood === 'dizzy' ? 'confused' : 'idle');
    bubble.textContent = item.bubbleText;
    bubble.scrollTop = 0;
    timer = setTimeout(next, computeBubbleDurationMs(item.bubbleText));
  }
  function next() {
    queue.shift();
    show();
  }
  bubble.onclick = next;
  if (!sdk.events?.enableBotMessages) {
    toggle.disabled = true;
    toggle.title = '升级 Orbit 后启用气泡';
    return () => {};
  }
  toggle.onclick = async () => {
    toggle.disabled = true;
    try {
      const enabled = await sdk.events.enableBotMessages(toggle.ariaPressed !== 'true');
      toggle.ariaPressed = String(enabled);
      if (!enabled) {
        queue = [];
        show();
      }
      report(enabled ? '本次运行显示机器人消息' : '消息气泡已关闭');
    } catch {
      report('无法更改消息设置，请重试');
    } finally {
      toggle.disabled = false;
    }
  };
  const unsubscribe = sdk.events.onBotMessage(item => {
    if (toggle.ariaPressed !== 'true') return;
    const previous = queue[0];
    queue = enqueuePetBubble(queue, item);
    if (queue[0] !== previous) show();
  });
  const observer = new MutationObserver(records => {
    if (records.some(r => (r.oldValue || '').split(' ').includes('compact') !== body.classList.contains('compact'))) show();
  });
  observer.observe(body, { attributeFilter: ['class'], attributeOldValue: true });
  document.addEventListener('visibilitychange', show);
  return () => {
    unsubscribe();
    clearTimeout(timer);
    observer.disconnect();
    document.removeEventListener('visibilitychange', show);
  };
}
