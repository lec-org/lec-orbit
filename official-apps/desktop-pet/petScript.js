import { PetMoodSchema } from '../../src/shared/pet.ts';

export function scriptURL(grant, id) {
  if (!grant || grant.id !== id || !/^[a-z0-9][a-z0-9_-]{1,47}$/.test(id)) return null;
  const url = URL.parse(grant.entryUrl);
  if (!url || url.protocol !== 'orbit-pet:' || url.host !== 'pack' || url.username || url.password ||
      !url.pathname.startsWith('/' + id + '/') || !/\.html$/i.test(url.pathname) || /%2f|%5c/i.test(url.pathname)) return null;
  return url.href;
}

const actions = { walking: 'walk', running: 'run', dragging: 'drag', jumping: 'jump', dizzy: 'dizzy', sitting: 'sit' };

// Construct the legacy protocol from animation values only. Never forward messages or SDK records.
export function animationFrame(pet, mood, action, dark, now, gazeX = 0, gazeY = 0, speaking = false) {
  return {
    type: 'orbit:pet:frame',
    mood: PetMoodSchema.safeParse(mood).data ?? 'idle',
    action: Object.hasOwn(actions, pet.mode) ? actions[pet.mode]
      : ['nibble', 'jump', 'spin'].includes(action) ? action : 'none',
    facing: pet.facing, walkPhase: pet.walkPhase, velocityX: pet.vx, velocityY: pet.vy,
    dragging: pet.mode === 'dragging', gazeX, gazeY,
    theme: dark ? 'dark' : 'light', speaking, timestamp: now,
  };
}

export function mountScript(stage, url, name, readFrame, onError) {
  const iframe = document.createElement('iframe');
  iframe.id = 'pet-script-frame';
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.referrerPolicy = 'no-referrer';
  iframe.tabIndex = -1;
  iframe.title = name;
  iframe.src = url;
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const bubble = document.getElementById('bubble');
  let gazeX = 0, gazeY = 0;
  function follow(event) {
    const rect = stage.getBoundingClientRect();
    gazeX = Math.tanh((event.clientX - rect.left - rect.width / 2) / 190);
    gazeY = Math.tanh((event.clientY - rect.top - rect.height / 2) / 190);
  }
  function center() { gazeX = gazeY = 0; }
  document.addEventListener('pointermove', follow);
  document.addEventListener('pointerleave', center);
  let raf;
  function render(now) {
    const { pet, mood, action } = readFrame();
    // Opaque sandbox origins require '*'. Only this specific child receives the frame.
    iframe.contentWindow?.postMessage(animationFrame(pet, mood, action, dark.matches, now, gazeX, gazeY, !!bubble && !bubble.hidden), '*');
    raf = requestAnimationFrame(render);
  }
  const timeout = setTimeout(onError, 8000);
  iframe.onerror = onError;
  iframe.onload = () => {
    clearTimeout(timeout);
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(render);
  };
  stage.append(iframe);
  return () => {
    iframe.onload = iframe.onerror = null;
    clearTimeout(timeout);
    cancelAnimationFrame(raf);
    document.removeEventListener('pointermove', follow);
    document.removeEventListener('pointerleave', center);
    iframe.remove();
  };
}
