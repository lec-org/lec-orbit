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
engine.setActive(true);
compact(face);

const refresh = byId('refresh');
const foods = byId('foods');
let catalog = [];
let balance = 0;
let refreshQueued = false;

function show({ profile, coinBalance }) {
  balance = coinBalance;
  byId('summary').textContent = `Lv. ${profile.level} · 饱腹度 ${profile.satiety}`;
  const hint = catalog.some(food => food.costCoins <= balance) ? '选择食物投喂' : '余额不足';
  byId('balance').textContent = `余额 ${balance} 乐币 · ${hint}`;
}

function finish() {
  refresh.disabled = false;
  for (const [index, food] of catalog.entries()) {
    const button = foods.children[index];
    const pending = localStorage.getItem(food.slot);
    button.textContent = pending ? `核对${food.name}` : `${food.name} · ${food.costCoins}`;
    button.disabled = !pending && balance < food.costCoins;
  }
  if (refreshQueued) void load(true);
}

async function feed(food) {
  if (refresh.disabled) return;
  const { slot } = food;
  const pending = localStorage.getItem(slot);
  refresh.disabled = true;
  for (const button of foods.children) button.disabled = true;
  report(pending ? '正在核对上次投喂…' : '正在投喂…');
  try {
    const key = pending || crypto.randomUUID();
    localStorage.setItem(slot, key);
    const result = await sdk.pet.feedPet(food.id, key, Boolean(pending));
    localStorage.removeItem(slot);
    show(result);
    if (result.alreadyProcessed) {
      report('上次投喂已成功，未重复扣款');
      return;
    }
    report(result.reaction.speech);
    if (!motion.matches) face.animate([{ transform:'translateY(-6px)' }, { transform:'none' }], 280);
  } catch (error) {
    const reason = String(error);
    if (reason.includes('已取消投喂')) {
      if (!pending) localStorage.removeItem(slot);
      report(pending ? '已取消核对，可稍后重试' : '已取消投喂');
    } else if (reason.includes('乐币不足') || reason.includes('投喂请求被拒绝') || reason.includes('投喂请求冲突')) {
      localStorage.removeItem(slot);
      report(reason.includes('乐币不足') ? '乐币不足，未投喂' : '投喂被拒绝，请核对后重试');
      refreshQueued = true;
    } else {
      report('投喂结果未确认，请核对上次投喂');
    }
  } finally {
    finish();
  }
}

async function load(silent = false) {
  if (refresh.disabled) {
    refreshQueued = true;
    return;
  }
  refreshQueued = false;
  refresh.disabled = true;
  for (const button of foods.children) button.disabled = true;
  if (!silent) report('正在读取…');
  try {
    const data = await sdk.pet.getPetProfile();
    catalog = data.foods.map(food => ({ ...food, slot: `pending:${data.profile.userId}:${food.id}` }));
    show(data);
    foods.replaceChildren();
    for (const food of catalog) {
      const button = document.createElement('button');
      button.onclick = () => feed(food);
      foods.append(button);
    }
    if (!silent) report('');
  } catch {
    if (!silent) report('无法读取桌宠，请登录后刷新');
    else byId('balance').textContent = '余额同步失败，请刷新';
  } finally {
    finish();
  }
}

refresh.onclick = () => load();
const unsubscribe = sdk.pet.onWalletChanged?.(() => load(true));
window.onpagehide = () => {
  unsubscribe?.();
  engine.dispose();
};
refresh.click();
