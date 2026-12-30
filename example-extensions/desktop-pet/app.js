import { byId, report, sdk, compact } from '../overlay.js';
import { mountBubbles } from './bubbles.js';
import { resolveFeedBubbleSpeech } from './petBubbleQueue.ts';
import { setupPacks } from './packs.js';
import { mountPlay } from './play.js';
import { CompanionEngine } from './animation/companionEngine.ts';

const motion = matchMedia('(prefers-reduced-motion: reduce)');
const face = document.querySelector('svg');
const eyes = { left: byId('left'), right: byId('right') };
const engine = new CompanionEngine({
  reducedMotion: motion.matches,
  onRender(frame) {
    for (const side of ['left', 'right']) {
      if (frame[side + 'Path']) eyes[side].setAttribute('d', frame[side + 'Path']);
      eyes[side].setAttribute('transform', frame[side + 'Transform']);
    }
  },
});
const packs = setupPacks(face, active => engine.setActive(active && !document.hidden));
let reaction;
function animatePet(action) {
  reaction?.cancel();
  if (motion.matches || document.hidden) return;
  const frames = action === 'spin'
    ? ['rotate(0deg)', 'rotate(360deg)']
    : action === 'nibble'
      ? ['scale(1)', 'scale(.93,1.06)', 'scale(1)', 'scale(.93,1.06)', 'scale(1)']
      : ['translateY(0)', 'translateY(-7px)', 'translateY(0)'];
  reaction = packs.stage.animate(frames.map(transform => ({ transform })), { duration: 420, easing: 'ease-in-out' });
}
motion.onchange = () => {
  if (motion.matches) reaction?.cancel();
  engine.setReducedMotion(motion.matches);
};
document.onpointerleave = () => engine.resetGaze();
document.onvisibilitychange = () => engine.setActive(!document.hidden && !packs.custom);
document.onpointermove = e => {
  if (packs.custom) return;
  const bounds = face.getBoundingClientRect();
  engine.setCursorDelta(e.clientX - bounds.x - bounds.width / 2, e.clientY - bounds.y - bounds.height / 2);
};
engine.setActive(!document.hidden);
const stopPlay = mountPlay(packs.stage, motion, packs.setPhysics);
compact(packs.stage);
const disposeBubbles = mountBubbles(packs, engine);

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
    if (result.status !== 'ok') {
      if (result.status === 'unknown') {
        report('还不确定是否投喂成功，请核对上次投喂');
        return;
      }

      // A failed preflight or cancelled dialogue cannot consume a new key. Keep an
      // existing key if this attempt did not determine the earlier request's outcome.
      if (!pending || result.status === 'insufficientBalance' || result.status === 'rejected') {
        localStorage.removeItem(slot);
      }
      const message = {
        cancelled: pending ? '已取消核对，可稍后重试' : '已取消投喂',
        notSubmitted: pending ? '未能提交核对请求，请稍后重试' : '投喂未提交，未扣款，请重试',
        insufficientBalance: '乐币不足，未投喂',
        priceChanged: '食物价格已变，本次未扣款，请按新价格确认',
        rejected: '投喂被拒绝，请核对后重试',
      }[result.status];
      report(message);
      refreshQueued ||= ['priceChanged', 'insufficientBalance', 'rejected'].includes(result.status);
      return;
    }

    localStorage.removeItem(slot);
    const { receipt } = result;
    show(receipt);
    if (receipt.alreadyProcessed) {
      report('上次投喂已成功，未重复扣款');
      return;
    }
    report(packs.pack ? resolveFeedBubbleSpeech(packs.pack, receipt.reaction) : receipt.reaction.speech);
    packs.react(receipt.reaction.mood, receipt.reaction.action);
    animatePet(receipt.reaction.action);
  } catch {
    // If IPC itself fails it cannot tell us whether the host submitted the request.
    report('还不确定是否投喂成功，请核对上次投喂');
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
    if (!silent) report('无法加载桌宠信息，请登录后刷新');
    else byId('balance').textContent = '余额同步失败，请刷新';
  } finally {
    finish();
  }
}

refresh.onclick = () => load();
const unsubscribe = sdk.pet.onWalletChanged?.(() => load(true));
window.onpagehide = () => {
  stopPlay();
  disposeBubbles();
  unsubscribe?.();
  reaction?.cancel();
  engine.dispose();
};
refresh.click();
