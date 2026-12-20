import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { Card } from '@lec-space/ui/plain-card';
import { Tag } from '@lec-space/ui/tag';
import { OrbitUIProvider } from '@/components/ui/OrbitUIProvider';
import { getOrbitClient } from '@/services/orbitClient';
import { isBotApiUnavailable, usePetFeed } from '@/services/petFeed';
import { orbitServerApi } from '@/services/orbitServerApi';
import { BUILTIN_DEFAULT_PET_PACK, pickPetDialogue, type DesktopPetWindowState, type PetFoodId, type PetProfileResponseDTO } from '@shared/pet';
import { OrbitCompanion } from '../floating-ball/companion/OrbitCompanion';
import { computeBubbleDurationMs, enqueuePetBubble, resolveFeedBubbleSpeech, resolveMoodForLevel, type PetBubbleItem } from '../../../official-apps/desktop-pet/petBubbleQueue';
import { PetStagePhysics, type PetPhysicsMode } from '../../../official-apps/desktop-pet/animation/petStagePhysics';
import { SandboxPetFrame, type SendPetFrame } from './SandboxPetFrame';
import styles from './DesktopPet.module.css';

const foodIcons = { snack: '🍪', bento: '🍱', feast: '🍗✨' };
const particles = { dizzy: '💫', idle: '', talking: '', eating: '🍪 ✨', happy: '💛', excited: '⭐', celebrate: '✨🎉', alert: '!', sleep: 'zZz' };

function Speech({ item, paused, dismiss }: { item: PetBubbleItem; paused: boolean; dismiss: () => void }) {
  const text = item.bubbleText || item.body || item.title;
  const chars = Array.from(text);
  const [count, setCount] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches ? chars.length : 0);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => { if (paused) { setHover(false); setFocused(false); } }, [paused]);
  const remaining = useRef(computeBubbleDurationMs(text));
  useEffect(() => {
    if (paused || count >= chars.length) return;
    const timer = window.setTimeout(() => setCount(n => n + Math.ceil(chars.length / 110)), 30);
    return () => clearTimeout(timer);
  }, [paused, count, chars.length]);
  useEffect(() => {
    if (paused || hover || focused) return;
    const start = performance.now();
    const timer = window.setTimeout(dismiss, remaining.current);
    return () => {
      remaining.current -= performance.now() - start;
      clearTimeout(timer);
    };
  }, [paused, hover, focused, dismiss]);
  const { pet } = getOrbitClient();
  const url = item.url;
  return <div hidden={paused} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
    <div className={styles.bubble}>
      <div className={styles.row}>
        <i data-level={item.level} />
        <strong>{item.title === text ? 'Orbit' : item.title}</strong>
        <Button size="sm" aria-label="关闭消息" onClick={dismiss}>×</Button>
      </div>
      <div className={styles.text} aria-label={text}>{chars.slice(0, count).join('')}</div>
      <div className={styles.row} data-footer={url ? "link" : "auto"}>
        {url && <Button size="sm" onClick={() => void pet.openExternalUrl(url)}>打开链接</Button>}
        <Button size="sm" onClick={() => void pet.openInbox()}>收件箱</Button>
      </div>
    </div>
  </div>;
}

export function DesktopPetPage() {
  const { pet } = getOrbitClient();
  const [state, setState] = useState<DesktopPetWindowState>();
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const [queue, setQueue] = useState<PetBubbleItem[]>([]);
  const [tray, setTray] = useState(false);
  const [profile, setProfile] = useState<PetProfileResponseDTO>();
  const feedPet = usePetFeed();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [feeding, setFeeding] = useState(false);
  const [chewing, setChewing] = useState<PetBubbleItem>();
  const [mode, setMode] = useState<PetPhysicsMode>('idle');
  const isSitting = mode === 'sitting';
  const asleep = mode === 'sleeping';
  const [menu, setMenu] = useState(false);
  const [hover, setHover] = useState(false);
  const [food, setFood] = useState<PetFoodId>();
  const [reaction, setReaction] = useState<PetBubbleItem>();
  const combo = useRef({ time: 0, count: 0 });
  const stroke = useRef({ time: 0, x: 0, distance: 0, cooldown: 0 });
  const pills = useRef<HTMLDivElement>(null);
  const lastDrag = useRef(0);
  const drag = useRef<{ x: number; y: number; active: boolean } | null>(null);
  const guard = useRef(false);
  const physics = useRef<PetStagePhysics | null>(null);
  const modeRef = useRef<PetPhysicsMode>('idle');
  const avatar = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const sendFrame = useRef<SendPetFrame | null>(null);
  const cursor = useRef<{ x: number; y: number } | null>(null);
  const ignored = useRef<boolean | undefined>(undefined);
  const menuElement = useRef<HTMLDivElement>(null);
  const outsideSince = useRef<number | undefined>(undefined);
  const checkHit = useCallback(() => {
    const point = cursor.current;
    if (!point) return;
    const hit = document.elementFromPoint(point.x, point.y)?.closest('[data-pet-interactive="true"]');
    setHover(Boolean(hit && (hit === avatar.current || hit === pills.current)));
    const ignore = !drag.current && !hit;
    if (ignore !== ignored.current) {
      ignored.current = ignore;
      void pet.setIgnoreMouseEvents(ignore);
    }
    // checkHit also runs every animation frame, including while the cursor is stationary.
    if (!menuElement.current || !avatar.current || hit) {
      outsideSince.current = undefined;
      return;
    }
    const a = avatar.current.getBoundingClientRect();
    const b = menuElement.current.getBoundingClientRect();
    outsideSince.current ??= performance.now();
    if (point.x < Math.min(a.left, b.left) - 96 || point.x > Math.max(a.right, b.right) + 96
      || point.y < Math.min(a.top, b.top) - 96 || point.y > Math.max(a.bottom, b.bottom) + 96
      || performance.now() - outsideSince.current >= 1500) setMenu(false);
  }, [pet]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(false);
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('keydown', escape);
    window.addEventListener('blur', close);
    return () => {
      outsideSince.current = undefined;
      window.removeEventListener('keydown', escape);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  const active = useRef(false);
  const showReaction = useCallback((reaction: PetBubbleItem) => {
    setQueue(q => [reaction, ...q].slice(0, 20));
  }, []);
  const dismiss = useCallback(() => {
    if (reaction) setReaction(undefined);
    else setQueue(q => q.slice(1));
  }, [reaction]);
  useEffect(() => {
    if (!reaction) return;
    const timer = window.setTimeout(() => setReaction(undefined), reaction.action === 'pet' ? 1800 : 2200);
    return () => clearTimeout(timer);
  }, [reaction]);
  const pack: DesktopPetWindowState['pack'] = state?.pack ?? BUILTIN_DEFAULT_PET_PACK;
  const preference = state?.petTheme ?? 'system';
  const theme = preference !== 'system' ? preference : dark ? 'dark' : 'light';
  const item = reaction ?? queue[0];
  const mood = asleep ? 'sleep' : mode === 'dizzy' ? 'dizzy' : food ? 'idle' : chewing ? 'eating'
    : tray || menu || !item ? 'idle' : item.mood ?? resolveMoodForLevel(item.level);
  const action = asleep || menu || tray || food ? undefined : mode === 'dizzy' ? 'dizzy' : chewing ? 'nibble' : item?.action;
  const colors = state?.pack.bubbleTheme?.[theme];

  useLayoutEffect(() => {
    const nodes = [document.documentElement, document.body];
    nodes.forEach(node => node.classList.add('orbit-floating-transparent'));
    const media = matchMedia('(prefers-color-scheme: dark)');
    const sync = () => setDark(media.matches);
    media.addEventListener('change', sync);
    let current = true;
    const offState = pet.onStateChanged(next => { current = false; setState(next); });
    void pet.getState().then(next => { if (current) setState(next); });
    const offMessage = pet.onMessage(message => {
      physics.current?.wakeUp();
      if (!message.silent) {
        const next = { ...message, id: message.id ?? crypto.randomUUID() };
        setQueue(q => enqueuePetBubble(q, next));
      }
    });
    const offWallet = pet.onWalletChanged(() => setRevision(n => n + 1));
    function hit(event: MouseEvent) {
      cursor.current = { x: event.clientX, y: event.clientY };
      checkHit();
    }
    const offCursor = pet.onCursor(({ screenX, screenY, winX, winY, winWidth, winHeight }) => {
      cursor.current = {
        x: (screenX - winX) * innerWidth / winWidth,
        y: (screenY - winY) * innerHeight / winHeight,
      };
      checkHit();
    });
    window.addEventListener('mousemove', hit);
    window.addEventListener('pointermove', hit);
    return () => {
      current = false;
      offState(); offMessage(); offWallet();
      media.removeEventListener('change', sync);
      offCursor();
      window.removeEventListener('mousemove', hit);
      window.removeEventListener('pointermove', hit);
      nodes.forEach(node => node.classList.remove('orbit-floating-transparent'));
    };
  }, [pet, checkHit]);

  // Leave 156px for speech and controls in the 340px stage.
  const scale = Math.min(state?.scale ?? 1, 184 / pack.size.height);
  const width = Math.round(pack.size.width * scale);
  const height = Math.round(pack.size.height * scale);
  const anchor = state?.anchorX;
  useLayoutEffect(() => {
    if (anchor === undefined) return;
    if (!physics.current) {
      const engine = new PetStagePhysics(width / 2, innerHeight - height);
      engine.init(innerWidth, anchor);
      physics.current = engine;
    } else {
      physics.current.updateBounds(width / 2, innerHeight - height);
    }
    const resize = () => {
      physics.current?.setStageWidth(innerWidth);
      physics.current?.updateBounds(width / 2, innerHeight - height);
    };
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [anchor, width, height]);

  useLayoutEffect(() => {
    if (state) physics.current?.setRoamEnabled(state.roamEnabled);
  }, [state?.roamEnabled]);

  useLayoutEffect(() => {
    const engine = physics.current;
    const button = avatar.current;
    const overlay = panel.current;
    if (!engine || !button || !overlay || !state) return;

    engine.setBusy(Boolean(item || tray || chewing || feeding));
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let raf: number;
    let previous = 0;
    let nextFrame = performance.now();
    const render = (now: number) => {
      raf = requestAnimationFrame(render);
      if (now + 0.8 < nextFrame) return;
      // Keep the 60 Hz cadence on high-refresh displays, skipping missed frames.
      nextFrame += 1000 / 60;
      if (nextFrame <= now) nextFrame = now + 1000 / 60;
      const dt = previous ? Math.min(0.05, (now - previous) / 1000) : 0;
      previous = now;
      const point = cursor.current;
      // Freeze ground movement under the menu without losing the walking status.
      const paused = menu && ['walking', 'running', 'idle', 'sitting'].includes(engine.mode);
      if (!paused) engine.step(dt, now, point?.x);
      const { x, y, vx, vy, mode, facing, walkPhase, landTimer } = engine;
      const nowSitting = mode === 'sitting';
      if (mode !== modeRef.current) {
        modeRef.current = mode;
        setMode(mode);
      }
      if (!paused && engine.justBecameDizzy) {
        setReaction({ id: crypto.randomUUID(), title: pack.name, mood: 'dizzy', action: 'dizzy', bubbleText: '呜哇摔晕了…轻轻放下来嘛！' });
      }
      const dragging = mode === 'dragging';
      const gazeX = point ? Math.tanh((point.x - x) / 190) : 0;
      const gazeY = point ? Math.tanh((point.y - innerHeight + y + height / 2) / 190) : 0;
      const overlayWidth = overlay.offsetWidth;
      const left = Math.max(16, Math.min(x - overlayWidth / 2, innerWidth - overlayWidth - 16));
      overlay.style.setProperty('--tail-x', (x - left) + 'px');
      if (pills.current) {
        const side = x + width / 2 + 44 < innerWidth ? x + width / 2 - 10 : x - width / 2 - 34;
        pills.current.style.transform = `translate3d(${side}px, ${-Math.max(0, y + height / 2 - 34)}px, 0)`;
      }
      const bottom = Math.min(height + y - (menu ? 14 : 3), innerHeight - overlay.offsetHeight - 8);
      overlay.style.transform = `translate3d(${left}px, ${-bottom}px, 0)`;
      overlay.style.visibility = dragging ? 'hidden' : '';
      const moving = mode === 'walking' || mode === 'running';
      const hop = moving && !pack.sandboxEntryUrl && !reduced.matches
        ? Math.abs(Math.sin(walkPhase)) * (mode === 'running' ? 8 : 5)
        : 0;
      const sitDrop = nowSitting && !pack.sandboxEntryUrl ? 6 : 0;
      const sitScaleX = nowSitting && !pack.sandboxEntryUrl ? 1.06 : 1;
      const sitScaleY = nowSitting && !pack.sandboxEntryUrl ? 0.9 : 1;
      const squash = reduced.matches ? 0 : landTimer * 0.6;
      const tilt = dragging && !reduced.matches
        ? -vx / 20 + 4
        : moving && !pack.sandboxEntryUrl && !reduced.matches
          ? (mode === 'running' ? facing * 7 : facing * 3.5)
          : 0;
      button.style.transform = `translate3d(${x}px, ${-y - hop + sitDrop}px, 0) rotate(${tilt}deg) scale(${(1 + squash) * sitScaleX}, ${(1 - squash) * sitScaleY})`;
      if (pack.builtin) {
        button.style.setProperty('--eye-x', gazeX * 10 + 'px');
        button.style.setProperty('--eye-y', gazeY * 8 + 'px');
      }
      const frameAction = dragging ? 'drag' : landTimer ? 'land' : mode === 'running' ? 'run'
        : mode === 'walking' ? 'walk' : action ?? (nowSitting ? 'sit' : 'none');
      sendFrame.current?.({
        type: 'orbit:pet:frame', mood, facing, walkPhase, velocityX: vx, velocityY: vy,
        dragging, gazeX, gazeY, theme, speaking: Boolean(item && !menu && !tray && !chewing), timestamp: now,
        action: frameAction,
      });
      checkHit();
    };
    render(nextFrame);
    return () => cancelAnimationFrame(raf);
  }, [state, width, height, pack.builtin, mood, theme, item, action, menu, tray, chewing, feeding, checkHit]);

  useEffect(() => {
    if (menu || tray || item || chewing || feeding) active.current = true;
    else if (active.current) {
      active.current = false;
      void pet.notifyBubbleIdle();
    }
  }, [menu, tray, item, chewing, feeding, pet]);

  useEffect(() => {
    if (!tray) return;
    let current = true;
    setError('');
    setProfile(undefined);
    void orbitServerApi.getPetProfile().then(data => {
      if (current) setProfile(data);
    }, reason => {
      if (current) setError(isBotApiUnavailable(reason) ? '暂未启用乐币投喂' : '请检查登录状态和网络连接');
    });
    return () => { current = false; };
  }, [tray, revision]);

  useEffect(() => {
    if (food) {
      const timer = window.setTimeout(() => setFood(undefined), 450);
      return () => clearTimeout(timer);
    }
    if (!chewing) return;
    const timer = window.setTimeout(() => {
      if (chewing.action === 'jump' || chewing.action === 'spin') physics.current?.triggerJump();
      showReaction(chewing);
      setChewing(undefined);
    }, 950);
    return () => clearTimeout(timer);
  }, [food, chewing, showReaction]);

  async function feed(id: PetFoodId) {
    if (feeding || chewing) return;
    physics.current?.wakeUp();
    setReaction(undefined);
    setFeeding(true);
    try {
      const { reaction } = await feedPet(id);
      setFood(id);
      setChewing({ id: crypto.randomUUID(), title: pack.name, bubbleText: resolveFeedBubbleSpeech(pack, reaction), mood: reaction.mood, action: reaction.action });
      void pet.notifyWalletChanged();
    } catch {
      showReaction({ id: crypto.randomUUID(), title: pack.name, bubbleText: '还不确定这次投喂是否成功，请先看看钱包余额和登录状态。', mood: 'alert' });
    } finally {
      setFeeding(false);
      setTray(false);
    }
  }

  function endDrag() {
    if (drag.current?.active) {
      guard.current = true;
      const engine = physics.current!;
      engine.endDrag();
      void pet.saveAnchorX(Math.min(0.95, Math.max(0.05, engine.x / innerWidth)));
    }
    drag.current = null;
    checkHit();
  }

  function poke() {
    physics.current?.wakeUp();
    setTray(false);
    const now = performance.now();
    const count = now - combo.current.time <= 2600 ? combo.current.count + 1 : 1;
    combo.current = { time: now, count };
    if (count === 2) physics.current?.triggerJump(320);
    setReaction({
      id: crypto.randomUUID(), title: pack.name,
      mood: count === 1 ? 'happy' : count === 2 ? 'excited' : 'alert',
      action: count === 1 ? 'wave' : count === 2 ? 'jump' : 'dizzy',
      bubbleText: count === 1 ? pickPetDialogue(pack, 'greeting') : count === 2
        ? '哈哈别老戳我啦，好痒！' : '再戳我就把你的未读推送藏起来哦！',
    });
  }

  function stroll() {
    setTray(false);
    setReaction(undefined);
    physics.current?.startRoamNow();
  }

  async function changeConfig(patch: { desktopPetTheme?: DesktopPetWindowState['petTheme']; desktopPetEnabled?: boolean }) {
    try {
      await getOrbitClient().system.updateConfig(patch);
      if (!window.orbit) setState(await pet.getState());
    } catch {
      showReaction({ id: crypto.randomUUID(), title: pack.name, mood: 'alert', bubbleText: '设置未能保存，请重试。' });
    }
  }

  useLayoutEffect(() => {
    if (!menu && !tray) return;
    panel.current?.querySelector<HTMLButtonElement>('button:not([hidden] button)')?.focus();
    return () => avatar.current?.focus();
  }, [menu, tray]);

  const showPills = hover && !tray && !menu && !feeding && !chewing && mode !== 'dragging';
  const stats = profile?.profile;
  const status = asleep ? '打盹中' : isSitting ? '坐着' : mode === 'walking' || mode === 'running' ? '散步中' : '待机';
  return <OrbitUIProvider colorScheme={theme}>
    <main className={styles.stage} data-theme={theme} style={{
      '--bubble-bg': colors?.bg, '--bubble-text': colors?.text, '--bubble-border': colors?.border,
    } as CSSProperties} onKeyDown={e => {
      if (e.key === 'Escape' && !feeding && !menu) tray ? setTray(false) : dismiss();
    }}>
      <div ref={panel} className={styles.panel} data-menu={menu} data-pet-interactive="true">
        {item && !chewing && <Speech key={item.id} item={item} paused={tray || menu} dismiss={dismiss} />}
        {menu && <div ref={menuElement} className={styles.menu} role="group" aria-label="桌宠快捷菜单" onClick={e => {
          if ((e.target as HTMLElement).closest('button')) setMenu(false);
        }}>
          <div className={styles.row}>
            <i /><strong>{pack.name}</strong><span>{status}</span>
            <button type="button" aria-label="关闭菜单">×</button>
          </div>
          <div className={styles.grid}>
            <button onClick={() => { physics.current?.wakeUp(); setTray(true); }}>🍪 投喂</button>
            <button onClick={stroll}>🚶 散步</button>
            <button onClick={() => physics.current?.toggleSit()}>🪑 {isSitting ? '站起' : '坐下'}</button>
            <button onClick={() => { setReaction(undefined); physics.current?.toggleSleep(); }}>💤 {asleep ? '唤醒' : '打盹'}</button>
            <button onClick={() => void changeConfig({ desktopPetTheme: preference === 'system' ? 'dark' : preference === 'dark' ? 'light' : 'system' })}>
              🌙 {preference === 'system' ? '自动' : preference === 'dark' ? '深色' : '浅色'}
            </button>
            <button onClick={() => void pet.openSettings()}>⚙️ 设置</button>
          </div>
          <div className={styles.links}>
            <button onClick={() => void pet.openInbox()}>打开收件箱</button> ·
            <button onClick={() => void changeConfig({ desktopPetEnabled: false })}>隐藏桌宠</button>
          </div>
        </div>}
        {tray && <Card className={styles.tray}>
          <div className={styles.row}>
            <strong>{pack.name}</strong>
            {stats && <Tag size="sm" className={styles.level} tone="brand">Lv.{stats.level}</Tag>}
            {profile && <span>乐币余额：{profile.coinBalance}</span>}
            <Button size="sm" disabled={feeding} aria-label="关闭投喂" onClick={() => setTray(false)}>×</Button>
          </div>
          {profile && stats ? <>
            <div className={styles.stats}>
              <label>饱食度 {stats.satiety}%<progress value={stats.satiety} max={100} /></label>
              <label>亲密度 {stats.affection}</label>
              <label>经验 {stats.currentLevelExp}/{stats.nextLevelExp}<progress value={stats.progress} max={1} /></label>
            </div>
            <div className={styles.food}>
              {profile.foods.map(food => <Button key={food.id} size="sm"
                disabled={feeding || profile.coinBalance < food.costCoins} onClick={() => void feed(food.id)}>
                <span>{food.name}<br />{food.costCoins}币</span>
              </Button>)}
            </div>
          </> : error ? <div>{error} <Button size="sm" onClick={() => setRevision(n => n + 1)}>重试</Button></div> : '正在查看背包…'}
          <div className={styles.row}>
            <Button size="sm" disabled={feeding} onClick={stroll}>散步</Button>
            <Button size="sm" disabled={feeding} onClick={() => {
              physics.current?.toggleSit();
              setTray(false);
            }}>{isSitting ? '站起' : '坐下'}</Button>
            <Button size="sm" disabled={feeding} onClick={poke}>戳一戳</Button>
            <Button size="sm" onClick={() => void pet.openInbox()}>收件箱</Button>
            <Button size="sm" onClick={() => void pet.openSettings()}>设置</Button>
          </div>
        </Card>}
      </div>
      <div ref={pills} className={styles.pills} data-visible={showPills}
        inert={!showPills} data-pet-interactive={showPills ? 'true' : undefined}>
          <button aria-label="投喂" onClick={() => { physics.current?.wakeUp(); setTray(true); }}>🍪</button>
          <button aria-label={isSitting || asleep ? '散步' : '坐下'} onClick={() => isSitting || asleep ? stroll() : physics.current?.toggleSit()}>
            {isSitting || asleep ? '🚶' : '🪑'}
          </button>
      </div>
      <button ref={avatar} type="button" style={{ width, height, left: -width / 2, visibility: state ? 'visible' : 'hidden' }}
        className={styles.avatar} data-pet-interactive="true" aria-label={pack.name} aria-expanded={tray || menu}
        onContextMenu={e => {
          e.preventDefault();
          if (feeding || chewing || drag.current) return;
          setTray(false);
          setMenu(open => !open);
        }}
        onPointerLeave={() => { stroke.current.time = 0; }}
        onDoubleClick={() => { if (!feeding && !chewing && !guard.current) poke(); }}
        onPointerDown={e => {
          if (e.button !== 0 || !e.isPrimary) return;
          setMenu(false);
          physics.current?.wakeUp();
          lastDrag.current = e.timeStamp;
          guard.current = false;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, active: false };
        }} onPointerMove={e => {
          const start = drag.current;
          if (!start) {
            const rect = e.currentTarget.getBoundingClientRect();
            const path = stroke.current;
            if (menu || tray || chewing || feeding || e.buttons || e.clientY > rect.top + rect.height * 0.48) {
              path.time = 0;
              return;
            }
            if (e.timeStamp < path.cooldown) return;
            if (!path.time || e.timeStamp - path.time > 900) {
              path.time = e.timeStamp;
              path.distance = 0;
            } else path.distance += Math.abs(e.clientX - path.x);
            path.x = e.clientX;
            if (path.distance >= 75) {
              path.cooldown = e.timeStamp + 2400;
              physics.current?.wakeUp();
              setReaction({ id: crypto.randomUUID(), title: pack.name, mood: 'happy', action: 'pet', bubbleText: '呼噜噜~ 摸头好舒服呀' });
            }
            return;
          }
          if (!start.active) {
            if (Math.hypot(e.clientX - start.x, e.clientY - start.y) <= 6) return;
            start.active = true;
            physics.current?.startDrag(start.x, start.y);
          }
          physics.current?.moveDrag(e.clientX, e.clientY, (e.timeStamp - lastDrag.current) / 1000);
          lastDrag.current = e.timeStamp;
        }} onLostPointerCapture={endDrag} onPointerUp={endDrag} onPointerCancel={endDrag}
        onClick={e => {
          if (feeding || chewing || (guard.current && e.detail)) return;
          physics.current?.wakeUp();
          setTray(open => !open);
        }}>
        {pack.sandboxEntryUrl ? <SandboxPetFrame key={pack.sandboxEntryUrl} ref={sendFrame} src={pack.sandboxEntryUrl} name={pack.name} /> :
        <span key={`actor-${chewing ? 'eating' : item?.id ?? mood}`} className={styles.actor}
          data-mood={mood} data-action={action}>
          {pack.id === 'orbit-default' ? <OrbitCompanion active={true} /> :
            <img src={pack.stateUrls[mood] ?? pack.stateUrls.idle} alt={pack.name} draggable={false}
              width={width} height={height} />}
        </span>}
        {food && <span className={styles.toss}>{foodIcons[food]}</span>}
        {particles[mood] && <span key={`particle-${mood}`} className={styles.particle}>{action === 'pet' ? '💕 ✨' : particles[mood]}</span>}
      </button>
    </main>
  </OrbitUIProvider>;
}
