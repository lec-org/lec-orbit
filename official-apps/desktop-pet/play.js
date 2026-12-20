import { PetStagePhysics } from './animation/petStagePhysics.ts';

export function mountPlay(stage, motion, onPhysics) {
  const play = document.createElement('button');
  play.id = 'play';
  play.ariaLabel = play.title = '点击跳跃，拖动或按左右键移动桌宠';
  stage.before(play);
  play.append(stage);

  // Keep the 84px avatar between the skin and message buttons, below the header.
  const pet = new PetStagePhysics(42, 7);
  onPhysics?.(pet);
  let frame, recovery, last, pointer;
  let halfWidth = 0;
  let dragged = false;
  function stop() {
    cancelAnimationFrame(frame);
    frame = undefined;
    clearTimeout(recovery);
  }
  function reset() {
    stop();
    if (pointer && play.hasPointerCapture(pointer.id)) play.releasePointerCapture(pointer.id);
    pointer = undefined;
    if (document.body.classList.contains('compact') || document.hidden || motion.matches) {
      play.disabled = true;
      play.style.translate = '';
      delete play.dataset.mode;
      return;
    }
    play.disabled = false;
    halfWidth = Math.min(66, Math.max(42, (play.parentElement.clientWidth - 150) / 2));
    pet.init(halfWidth * 2, .5);
    pet.setRoamEnabled(false);
    paint();
  }
  function paint() {
    const hop = pet.mode === 'walking' ? Math.abs(Math.sin(pet.walkPhase)) * 3 : 0;
    play.style.translate = (pet.x - halfWidth) + 'px ' + (-pet.y - hop) + 'px';
    play.dataset.mode = pet.mode;
  }
  function tick(now) {
    frame = undefined;
    pet.step(Math.max(0, Math.min(.04, (now - last) / 1000)), now);
    last = now;
    paint();
    if (pet.mode === 'dizzy') {
      // The pose stays still until recovery; new input can interrupt the wait.
      recovery = setTimeout(() => {
        pet.step(pet.dizzyTimer, performance.now());
        paint();
      }, pet.dizzyTimer * 1000);
    } else if (pet.mode === 'walking' || pet.mode === 'jumping' || pet.mode === 'falling') {
      frame = requestAnimationFrame(tick);
    }
  }
  function run() {
    if (frame !== undefined) return;
    clearTimeout(recovery);
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }

  play.onkeydown = event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    if (pointer || event.repeat) return;
    pet.walkToEdge(event.key === 'ArrowRight' ? 1 : -1);
    run();
  };
  play.onpointerdown = event => {
    if (play.disabled || !event.isPrimary || event.button !== 0 || pointer) return;
    dragged = false;
    play.setPointerCapture(event.pointerId);
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp };
  };
  play.onpointermove = event => {
    if (pointer?.id !== event.pointerId) return;
    if (pet.mode !== 'dragging') {
      if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 4) return;
      dragged = true;
      stop();
      pet.startDrag(pointer.x, pointer.y);
    }
    pet.moveDrag(event.clientX, event.clientY, advanceDrag(event.timeStamp));
    paint();
  };
  // Apply the engine's velocity decay between input samples instead of every frame.
  function advanceDrag(now) {
    const dt = Math.max(0, now - pointer.time) / 1000;
    pointer.time = now;
    pet.step(dt, now);
    return dt;
  }
  play.onpointercancel = () => reset();
  play.onlostpointercapture = event => {
    if (pointer?.id !== event.pointerId) return;
    if (pet.mode === 'dragging') {
      advanceDrag(event.timeStamp);
      pet.endDrag();
      run();
    }
    pointer = undefined;
  };
  play.onclick = event => {
    if (play.disabled || pet.mode === 'dragging' || (event.detail && dragged)) return;
    pet.triggerJump(160);
    run();
  };
  const observer = new MutationObserver(() => {
    if (play.disabled !== (motion.matches || document.hidden || document.body.classList.contains('compact'))) reset();
  });
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', reset);
  motion.addEventListener('change', reset);
  reset();
  return () => {
    stop();
    observer.disconnect();
    document.removeEventListener('visibilitychange', reset);
    motion.removeEventListener('change', reset);
  };
}
