import { byId, report, sdk, compact } from '../overlay.js';
import { CompanionEngine } from '../../src/pages/floating-ball/companion/companionEngine.ts';

const motion = matchMedia('(prefers-reduced-motion: reduce)');
const face = document.querySelector('svg');
const engine = new CompanionEngine({
  reducedMotion: motion.matches,
  onRender(frame) {
    for (const side of ['left', 'right']) {
      if (frame[side + 'Path']) byId(side).setAttribute('d', frame[side + 'Path']);
      byId(side).setAttribute('transform', frame[side + 'Transform']);
    }
  },
});
motion.onchange = () => engine.setReducedMotion(motion.matches);
document.onvisibilitychange = () => engine.setActive(!document.hidden);
document.onpointermove = e => {
  const bounds = face.getBoundingClientRect();
  engine.setCursorDelta(e.clientX - bounds.x - bounds.width / 2, e.clientY - bounds.y - bounds.height / 2);
};
window.onpagehide = () => engine.dispose();
engine.setActive(true);
compact(face);

const refresh = byId('refresh');
const foods = byId('foods');
function show({ profile, coinBalance }) {
  byId('summary').textContent = `Lv. ${profile.level} · 饱腹度 ${profile.satiety}`;
  byId('balance').textContent = `余额 ${coinBalance} 乐币 · 选择食物投喂`;
}

async function feed(userId, food) {
  if (refresh.disabled) return;
  refresh.disabled = true;
  for (const button of foods.children) button.disabled = true;
  report('正在投喂…');
  try {
    const slot = `pending:${userId}:${food.id}`;
    const key = localStorage.getItem(slot) || crypto.randomUUID();
    localStorage.setItem(slot, key);
    const result = await sdk.pet.feedPet(food.id, key);
    localStorage.removeItem(slot);
    show(result);
    report(result.reaction.speech);
    if (!motion.matches) face.animate([{ transform:'translateY(-6px)' }, { transform:'none' }], 280);
  } catch (error) {
    report(String(error).includes('已取消投喂') ? '已取消投喂' : '投喂未确认，请先刷新余额。重试同种食物会复用原请求。');
  } finally {
    refresh.disabled = false;
    for (const button of foods.children) button.disabled = false;
  }
}

refresh.onclick = async () => {
  refresh.disabled = true;
  foods.replaceChildren();
  report('正在读取…');
  try {
    const data = await sdk.pet.getPetProfile();
    show(data);
    for (const food of data.foods) {
      const button = document.createElement('button');
      button.textContent = `${food.name} · ${food.costCoins}`;
      button.onclick = () => feed(data.profile.userId, food);
      foods.append(button);
    }
    report('');
  } catch {
    report('无法读取桌宠，请登录后刷新');
  } finally {
    refresh.disabled = false;
  }
};
refresh.click();
