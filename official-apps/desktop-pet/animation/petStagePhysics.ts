export type PetPhysicsMode = 'idle' | 'sitting' | 'sleeping' | 'dizzy' | 'walking' | 'running' | 'dragging' | 'falling' | 'jumping';

export class PetStagePhysics {
  x = 0;
  y = 0;
  vx = 0;
  vy = 0;
  facing: 1 | -1 = 1;
  walkPhase = 0;
  mode: PetPhysicsMode = 'idle';
  nextRoamAt = 0;
  roamTargetX = 0;
  landTimer = 0;
  dizzyTimer = 0;
  idleElapsedSec = 0;
  justBecameDizzy = false;
  private width = 1;
  private enabled = true;
  private busy = false;
  private manualSit = false;
  private offsetX = 0;
  private offsetY = 0;

  constructor(private margin = 56, private maxLift = 228) {}

  private clamp(x: number) {
    const edge = Math.min(this.margin, this.width / 2);
    return Math.max(edge, Math.min(this.width - edge, x));
  }

  init(stageWidth: number, anchorX: number) {
    this.idleElapsedSec = this.dizzyTimer = 0;
    this.justBecameDizzy = false;
    this.width = stageWidth;
    this.x = this.clamp(stageWidth * anchorX);
    this.y = this.vy = this.walkPhase = this.landTimer = 0;
    this.manualSit = false;
    this.rest();
  }

  updateBounds(margin: number, maxLift: number) {
    this.margin = margin;
    this.maxLift = maxLift;
    this.x = this.clamp(this.x);
    this.y = Math.min(this.maxLift, Math.max(0, this.y));
    this.roamTargetX = this.clamp(this.roamTargetX);
  }

  setStageWidth(stageWidth: number) {
    const scale = stageWidth / this.width;
    this.width = stageWidth;
    this.x = this.clamp(this.x * scale);
    this.roamTargetX = this.clamp(this.roamTargetX * scale);
  }

  private rest(sit = false) {
    this.mode = sit ? 'sitting' : 'idle';
    this.vx = 0;
    this.nextRoamAt = 0;
    this.roamTargetX = this.x;
  }

  setRoamEnabled(enabled: boolean) {
    this.enabled = enabled;
    if (!enabled && (this.mode === 'walking' || this.mode === 'running')) this.rest();
  }

  setBusy(busy: boolean) {
    this.busy = busy;
    if (busy && (this.mode === 'walking' || this.mode === 'running')) this.rest();
  }

  wakeUp() {
    this.idleElapsedSec = 0;
    if (this.mode === 'sleeping') {
      this.manualSit = false;
      this.rest();
    }
  }

  toggleSleep() {
    if (this.mode === 'sleeping') return this.wakeUp();
    if (this.mode === 'dragging' || this.mode === 'falling' || this.mode === 'jumping') return;
    this.rest();
    this.mode = 'sleeping';
    this.idleElapsedSec = 0;
  }

  /** 手动切换坐下 / 站起姿态（在面板里点击「坐下/站起」时触发）。 */
  toggleSit() {
    this.wakeUp();
    if (this.mode === 'dragging' || this.mode === 'falling' || this.mode === 'jumping') return;
    if (this.mode === 'sitting') {
      this.manualSit = false;
      this.rest(false);
    } else {
      this.manualSit = true;
      this.rest(true);
    }
  }

  /** 立刻出发散步或小跑（面板点「散步」时无视等待冷却立即迈步）。 */
  startRoamNow(forceRun?: boolean) {
    if (this.mode === 'dragging' || this.mode === 'falling' || this.mode === 'jumping') return;
    this.wakeUp();
    if (this.width <= 2 * this.margin) return;
    this.manualSit = false;
    let target = this.clamp(Math.random() * this.width);
    if (Math.abs(target - this.x) < Math.min(180, (this.width - 2 * this.margin) * 0.4)) {
      target = this.x < this.width / 2 ? this.width - this.margin : this.margin;
    }
    this.roamTargetX = target;
    const dist = Math.abs(this.roamTargetX - this.x);
    const shouldRun = forceRun ?? (dist > 340 && Math.random() < 0.4);
    this.facing = this.roamTargetX > this.x ? 1 : -1;
    this.vx = this.facing * (shouldRun ? 132 : 76);
    this.mode = shouldRun ? 'running' : 'walking';
    this.nextRoamAt = 0;
  }

  walkToEdge(direction: 1 | -1) {
    if (this.mode === 'dragging' || this.mode === 'falling' || this.mode === 'jumping') return;
    this.wakeUp();
    this.manualSit = false;
    this.facing = direction;
    this.roamTargetX = this.clamp(direction === 1 ? this.width : 0);
    this.vx = direction * 76;
    this.mode = 'walking';
  }

  startDrag(pointerX: number, pointerY: number) {
    this.manualSit = false;
    this.wakeUp();
    this.mode = 'dragging';
    this.offsetX = this.x - pointerX;
    this.offsetY = this.y + pointerY;
    this.vx = this.vy = this.landTimer = 0;
  }

  moveDrag(pointerX: number, pointerY: number, dtSec = 1 / 60) {
    if (this.mode !== 'dragging') return;
    const x = this.clamp(pointerX + this.offsetX);
    const y = Math.max(0, Math.min(this.maxLift, this.offsetY - pointerY));
    const dt = Math.max(0.001, dtSec);
    const weight = 1 - Math.exp(-30 * dt);
    this.vx = Math.max(-760, Math.min(760, this.vx + weight * ((x - this.x) / dt - this.vx)));
    this.vy = Math.max(-300, Math.min(680, this.vy + weight * ((y - this.y) / dt - this.vy)));
    this.x = x;
    this.y = y;
  }

  endDrag() {
    if (this.mode !== 'dragging') return;
    // Give a sideways flick at floor level a short arc before impact.
    if (this.y <= 2 && Math.abs(this.vx) > 260 && this.vy >= 0) this.vy = Math.max(this.vy, 240);
    if (this.y > 2 || this.vy > 0 || Math.abs(this.vx) > 260) this.mode = 'falling';
    else {
      this.y = this.vy = 0;
      this.rest();
    }
  }

  triggerJump(strength = 380) {
    if (this.mode === 'dragging') return;
    this.manualSit = false;
    this.wakeUp();
    this.mode = 'jumping';
    this.vx = this.landTimer = 0;
    this.vy = strength;
  }

  step(dtSec: number, nowMs: number, cursorLocalX?: number) {
    this.justBecameDizzy = false;
    this.landTimer = Math.max(0, this.landTimer - dtSec);
    switch (this.mode) {
      case 'sleeping':
        return;
      case 'dizzy':
        this.dizzyTimer = Math.max(0, this.dizzyTimer - dtSec);
        if (!this.dizzyTimer) this.rest();
        return;
      case 'dragging':
        this.vy *= Math.exp(-10 * dtSec);
        this.vx *= Math.exp(-10 * dtSec);
        return;
      case 'jumping':
      case 'falling': {
        this.vy -= 1800 * dtSec;
        this.y = Math.min(this.maxLift, this.y + this.vy * dtSec);
        if (this.y === this.maxLift && this.vy > 0) this.vy = 0;
        const nextX = this.x + this.vx * dtSec;
        this.x = this.clamp(nextX);
        if (this.x !== nextX) this.vx *= -0.52;
        if (this.y > 0 || this.vy > 0) return;
        const hard = Math.abs(this.vy) > 680 || Math.abs(this.vx) > 260;
        this.y = this.vy = 0;
        this.rest();
        this.landTimer = hard ? 0.28 : 0.22;
        if (hard) {
          this.mode = 'dizzy';
          this.dizzyTimer = 2.2;
          this.justBecameDizzy = true;
          return;
        }
        break;
      }
      case 'walking':
      case 'running': {
        const speed = Math.abs(this.vx) || (this.mode === 'running' ? 132 : 76);
        this.walkPhase += dtSec * (this.mode === 'running' ? 12.5 : 9.2);
        if (Math.abs(this.roamTargetX - this.x) > speed * dtSec) {
          this.x += this.vx * dtSec;
          return;
        }
        this.x = this.roamTargetX;
        // 走完一段后 45% 概率在任务栏坐下歇一会儿
        this.rest(Math.random() < 0.45);
        break;
      }
      case 'sitting':
      case 'idle': {
        if (this.busy) return;
        this.idleElapsedSec += dtSec;
        if (this.idleElapsedSec >= 28) return this.toggleSleep();
        const dx = (cursorLocalX ?? this.x) - this.x;
        if (Math.abs(dx) > 12 && Math.abs(dx) < 420) this.facing = dx > 0 ? 1 : -1;
        if (!this.enabled || this.manualSit) return;
        if (this.nextRoamAt && nowMs >= this.nextRoamAt && this.width > 2 * this.margin) {
          // 待机结束时：如果正站着，有 25% 概率原地坐下歇一会儿，否则出发散步/小跑
          if (this.mode === 'idle' && Math.random() < 0.25) {
            this.rest(true);
            break;
          }
          this.startRoamNow();
          return;
        }
      }
    }
    if (!this.nextRoamAt) {
      const waitMs = this.mode === 'sitting' ? 6000 + Math.random() * 8000 : 4000 + Math.random() * 6500;
      this.nextRoamAt = nowMs + waitMs;
    }
  }
}
