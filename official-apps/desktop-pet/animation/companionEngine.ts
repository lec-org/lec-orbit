/**
 * OrbitCompanion 双眼表情与视线跟随引擎（对齐参考原型 Grok 表情质感）：
 * - 锁死球体本体位置与尺寸，仅驱动 48 点有机眼形插值、形变呼吸脉冲、弹性眨眼/单眼眨、
 *   情绪微动态与全局光标视线跟随；
 * - 隐藏、极简、Hover、提醒或展开时立即暂停 rAF 与调度器，兼顾灵动与零后台功耗。
 */
import {
  COMPANION_EYE_KEYFRAMES,
  COMPANION_MOOD_PLAYLISTS,
  COMPANION_TEMP_MOODS,
  computeEyeCentroid,
  computeEyeHalfWidth,
  eyeLoopToPath,
  type CompanionEyeKey,
  type CompanionMood,
  type EyeLoop,
  type EyePair,
  type Vec2,
} from './eyeShapes';

/** 二阶自然频率弹簧状态。 */
interface FreqSpring {
  x: number;
  v: number;
  target: number;
}

/** 眨眼关键帧队列节点。 */
interface BlinkKey {
  at: number;
  value: number;
}

/** 单帧渲染输出：形变期间提供最新 path d，静止形变后仅更新 transform。 */
export interface CompanionFrameUpdate {
  leftPath: string | null;
  rightPath: string | null;
  leftTransform: string;
  rightTransform: string;
}

/** 表情引擎配置项。 */
export interface CompanionEngineOptions {
  /** 是否开启减少动态效果模式（开启后仅绘制静态常态双眼）。 */
  reducedMotion: boolean;
  /** 每帧路径与变换更新回调。 */
  onRender: (frame: CompanionFrameUpdate) => void;
}

/** 各情绪对应的眼睑开度、缩放与微偏移参数。 */
interface MoodPoseTuning {
  lid: number;
  eyeBoost: number;
  offsetY: number;
}

const SPRING_SUBSTEP_DT = 1 / 120;
const GAZE_RANGE_DIP = 170;
const GAZE_MAX_X = 18;
const GAZE_MAX_Y = 14;
const FACE_GAP = 1.3;
const FACE_EYE_WIDTH = 1.52;
const FACE_EYE_HEIGHT = 1.46;
const EYE_MIN_GAP = 8;
const ORB_CENTER = 100;
const EYE_SAFE_RADIUS = 68;

const MOOD_POSE_TUNING: Record<CompanionMood, MoodPoseTuning> = {
  idle: { lid: 1, eyeBoost: 1, offsetY: 0 },
  angry: { lid: 1, eyeBoost: 0.78, offsetY: 1.5 },
  confused: { lid: 0.94, eyeBoost: 0.78, offsetY: 0 },
  bored: { lid: 0.76, eyeBoost: 0.78, offsetY: 3 },
};

/** 创建初始静止弹簧。 */
function createSpring(initial: number): FreqSpring {
  return { x: initial, v: 0, target: initial };
}

/** 步进二阶自然频率阻尼弹簧（与参考原型同构）。 */
function stepFreqSpring(s: FreqSpring, freq: number, damp: number, dt: number): void {
  s.v += (-2 * damp * freq * s.v - freq * freq * (s.x - s.target)) * dt;
  s.x += s.v * dt;
  if (!Number.isFinite(s.x) || !Number.isFinite(s.v)) {
    s.x = s.target;
    s.v = 0;
  }
}

/** 将数值裁剪在指定区间内。 */
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** 在两副 48 点眼形轮廓之间执行逐点线性插值。 */
function lerpEyeLoop(a: EyeLoop, b: EyeLoop, t: number): EyeLoop {
  const clamped = clamp(t, 0, 1);
  const out: Vec2[] = [];
  for (let i = 0; i < a.length; i++) {
    const p = a[i]!;
    const q = b[i]!;
    out.push([p[0] + (q[0] - p[0]) * clamped, p[1] + (q[1] - p[1]) * clamped]);
  }
  return out;
}

/** 向队列写入带微过冲弹回的弹性眨眼关键帧（含 14% 概率双连眨）。 */
function enqueueBlink(queue: BlinkKey[], now: number): void {
  queue.push(
    { at: now, value: 0.05 },
    { at: now + 70, value: 0.05 },
    { at: now + 150, value: 1.08 },
    { at: now + 300, value: 1 },
  );
  if (Math.random() < 0.14) {
    queue.push({ at: now + 370, value: 0.05 }, { at: now + 480, value: 1 });
  }
}

/** 消费当前时刻到期的眨眼关键帧目标值。 */
function consumeBlinkQueue(queue: BlinkKey[], now: number): number | null {
  let latest: number | null = null;
  while (queue.length > 0 && now >= queue[0]!.at) {
    latest = queue.shift()!.value;
  }
  return latest;
}

/** 计算单眼俏皮眨眼（wink）对开度的调制系数。 */
function computeWinkLid(baseLid: number, now: number, winkAt: number, winkEye: number, eyeIdx: number): number {
  let lid = Math.max(baseLid, 0.04);
  if (eyeIdx === winkEye && now < winkAt + 320) {
    const progress = (now - winkAt) / 320;
    const wave = progress < 0.42 ? 1 - progress / 0.42 : (progress - 0.42) / 0.58;
    lid = Math.max(lid * clamp(wave, 0, 1), 0.04);
  }
  return lid;
}

/** 计算常态静态双眼的 SVG transform 变换字符串（用于首帧与减少动态模式）。 */
export function computeStaticIdleTransforms(): { leftTransform: string; rightTransform: string } {
  const pair = COMPANION_EYE_KEYFRAMES.idle;
  const c0 = computeEyeCentroid(pair[0]);
  const c1 = computeEyeCentroid(pair[1]);
  const a1 = computeEyeHalfWidth(pair[0], c0[0]);
  const o1 = computeEyeHalfWidth(pair[1], c1[0]);
  const gapSpan = Math.max(0, Math.abs(c1[0] - c0[0]) * FACE_GAP - EYE_MIN_GAP);
  const maxScale = a1 + o1 > 0.5 ? clamp(gapSpan / (a1 + o1), 0.35, 4) : 4;
  const scaleX = clamp(Math.min(FACE_EYE_WIDTH, maxScale), 0.02, 2.4);
  const scaleY = clamp(FACE_EYE_HEIGHT, 0.02, 2.4);
  const leftX = ORB_CENTER + (c0[0] - ORB_CENTER) * FACE_GAP;
  const rightX = ORB_CENTER + (c1[0] - ORB_CENTER) * FACE_GAP;
  return {
    leftTransform: `translate(${leftX.toFixed(2)} ${c0[1].toFixed(2)}) scale(${scaleX.toFixed(4)} ${scaleY.toFixed(4)}) translate(${(-c0[0]).toFixed(2)} ${(-c0[1]).toFixed(2)})`,
    rightTransform: `translate(${rightX.toFixed(2)} ${c1[1].toFixed(2)}) scale(${scaleX.toFixed(4)} ${scaleY.toFixed(4)}) translate(${(-c1[0]).toFixed(2)} ${(-c1[1]).toFixed(2)})`,
  };
}

/** OrbitCompanion 双眼表情与全局视线跟随引擎。 */
export class CompanionEngine {
  private readonly onRender: (frame: CompanionFrameUpdate) => void;
  private reducedMotion: boolean;

  private active = false;
  private rafId: number | null = null;
  private lastFrameMs = 0;

  private currentMood: CompanionMood = 'idle';
  private lastTempMood: CompanionMood | null = null;
  private currentEyeKey: CompanionEyeKey = 'idle';
  private fromPair: EyePair = COMPANION_EYE_KEYFRAMES.idle;
  private toPair: EyePair = COMPANION_EYE_KEYFRAMES.idle;
  private pathsSettled = true;

  private readonly morphSpring = createSpring(1);
  private readonly blinkSpring = createSpring(1);
  private readonly lidSpring = createSpring(1);
  private readonly eyeScaleSpring = createSpring(1);
  private readonly moodOffsetYSpring = createSpring(0);
  private readonly gazeXSpring = createSpring(0);
  private readonly gazeYSpring = createSpring(0);

  private readonly blinkQueue: BlinkKey[] = [];
  private nextBlinkMs = 0;
  private winkAt = -1e9;
  private winkEye = 1;
  private angryShakeUntil = 0;

  private moodTimer: number | null = null;
  private variantTimer: number | null = null;

  constructor(options: CompanionEngineOptions) {
    this.reducedMotion = options.reducedMotion;
    this.onRender = options.onRender;
    this.paintStaticIdle();
  }

  /** 更新减少动态效果偏好。 */
  setReducedMotion(reduced: boolean): void {
    if (this.reducedMotion === reduced) return;
    this.reducedMotion = reduced;
    if (reduced) {
      this.stopLoop();
      this.clearMoodTimers();
      this.paintStaticIdle();
    } else if (this.active) {
      this.startLoop();
      this.scheduleNextTempMood(12000 + Math.random() * 6000);
    }
  }

  /** 控制引擎激活态（仅浮窗可见且处于精灵常态时激活）。 */
  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (!active) {
      this.stopLoop();
      this.clearMoodTimers();
      this.blinkQueue.length = 0;
      this.setMood('idle', true);
      return;
    }
    if (this.reducedMotion) {
      this.paintStaticIdle();
      return;
    }
    this.nextBlinkMs = performance.now() + 4500 + Math.random() * 3500;
    this.startLoop();
    this.scheduleNextTempMood(12000 + Math.random() * 6000);
  }

  /** 根据全局光标相对球心的偏移量（DIP）更新目标视线方向。 */
  setCursorDelta(dx: number, dy: number): void {
    if (this.reducedMotion) return;
    this.gazeXSpring.target = Math.tanh(dx / GAZE_RANGE_DIP) * GAZE_MAX_X;
    this.gazeYSpring.target = Math.tanh(dy / GAZE_RANGE_DIP) * GAZE_MAX_Y;
  }

  /** 将视线平滑回中。 */
  resetGaze(): void {
    this.gazeXSpring.target = 0;
    this.gazeYSpring.target = 0;
  }

  /** 切换当前双眼情绪并触发弹性形变与姿态联动。 */
  setMood(mood: CompanionMood, immediate = false): void {
    const playlist = COMPANION_MOOD_PLAYLISTS[mood];
    const nextKey = playlist[Math.floor(Math.random() * playlist.length)] ?? 'idle';
    const tuning = MOOD_POSE_TUNING[mood];

    this.currentMood = mood;
    this.lidSpring.target = tuning.lid;
    this.eyeScaleSpring.target = tuning.eyeBoost;
    this.moodOffsetYSpring.target = tuning.offsetY;

    if (mood === 'angry' && !immediate) {
      this.angryShakeUntil = performance.now() + 420;
    }

    this.morphToEyeKey(nextKey, immediate);
    if (immediate) {
      this.lidSpring.x = tuning.lid;
      this.lidSpring.v = 0;
      this.eyeScaleSpring.x = tuning.eyeBoost;
      this.eyeScaleSpring.v = 0;
      this.moodOffsetYSpring.x = tuning.offsetY;
      this.moodOffsetYSpring.v = 0;
      this.blinkSpring.x = 1;
      this.blinkSpring.v = 0;
      this.blinkSpring.target = 1;
      this.paintFrame(performance.now());
    }
  }

  /** 释放 rAF 与全部定时器。 */
  dispose(): void {
    this.active = false;
    this.stopLoop();
    this.clearMoodTimers();
    this.blinkQueue.length = 0;
  }

  /** 平滑形变至指定关键帧眼形。 */
  private morphToEyeKey(key: CompanionEyeKey, immediate = false): void {
    if (this.currentEyeKey === key && !immediate) return;
    const currentSnapshot = this.sampleCurrentPair();
    this.currentEyeKey = key;
    this.fromPair = immediate ? COMPANION_EYE_KEYFRAMES[key] : currentSnapshot;
    this.toPair = COMPANION_EYE_KEYFRAMES[key];
    this.pathsSettled = false;

    if (immediate) {
      this.morphSpring.x = 1;
      this.morphSpring.v = 0;
      this.morphSpring.target = 1;
      return;
    }
    this.morphSpring.x = 0;
    this.morphSpring.v = 0;
    this.morphSpring.target = 1;
  }

  /** 立即绘制静态常态双眼。 */
  private paintStaticIdle(): void {
    const { leftTransform, rightTransform } = computeStaticIdleTransforms();
    this.pathsSettled = true;
    this.onRender({
      leftPath: eyeLoopToPath(COMPANION_EYE_KEYFRAMES.idle[0]),
      rightPath: eyeLoopToPath(COMPANION_EYE_KEYFRAMES.idle[1]),
      leftTransform,
      rightTransform,
    });
  }

  /** 采样当前插值中的双眼点集作为下一次形变起点。 */
  private sampleCurrentPair(): EyePair {
    const t = clamp(this.morphSpring.x, 0, 1);
    if (t >= 0.999) return this.toPair;
    return [lerpEyeLoop(this.fromPair[0], this.toPair[0], t), lerpEyeLoop(this.fromPair[1], this.toPair[1], t)];
  }

  /** 启动 rAF 动画循环。 */
  private startLoop(): void {
    if (this.rafId !== null) return;
    this.lastFrameMs = performance.now();
    const loop = (now: number) => {
      if (!this.active || this.reducedMotion) {
        this.rafId = null;
        return;
      }
      const dt = clamp((now - this.lastFrameMs) / 1000, 0.001, 0.05);
      this.lastFrameMs = now;
      this.stepPhysics(now, dt);
      this.paintFrame(now);
      this.rafId = window.requestAnimationFrame(loop);
    };
    this.rafId = window.requestAnimationFrame(loop);
  }

  /** 停止 rAF 动画循环。 */
  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  /** 清理偶发情绪与变体定时器。 */
  private clearMoodTimers(): void {
    if (this.moodTimer !== null) {
      window.clearTimeout(this.moodTimer);
      this.moodTimer = null;
    }
    if (this.variantTimer !== null) {
      window.clearTimeout(this.variantTimer);
      this.variantTimer = null;
    }
  }

  /** 调度下一次偶发小表情（16~30 秒随机触发，持续 2.6~3.8 秒且中途切换同情绪变体）。 */
  private scheduleNextTempMood(delayMs?: number): void {
    this.clearMoodTimers();
    if (!this.active || this.reducedMotion) return;
    const wait = delayMs ?? 16000 + Math.random() * 14000;
    this.moodTimer = window.setTimeout(() => {
      if (!this.active || this.reducedMotion) return;
      const candidates = COMPANION_TEMP_MOODS.filter((m) => m !== this.lastTempMood);
      const next = candidates[Math.floor(Math.random() * candidates.length)] ?? 'confused';
      this.lastTempMood = next;
      this.setMood(next);

      const hold = 2600 + Math.random() * 1200;
      const playlist = COMPANION_MOOD_PLAYLISTS[next];
      if (playlist.length > 1) {
        const sibling = playlist.find((k) => k !== this.currentEyeKey);
        if (sibling) {
          this.variantTimer = window.setTimeout(() => {
            if (!this.active || this.currentMood !== next) return;
            this.morphToEyeKey(sibling);
          }, Math.round(hold * 0.52));
        }
      }

      this.moodTimer = window.setTimeout(() => {
        if (!this.active) return;
        this.setMood('idle');
        this.scheduleNextTempMood();
      }, hold);
    }, wait);
  }

  /** 按 120Hz 子步推进弹簧与眨眼/单眼眨调度。 */
  private stepPhysics(now: number, dt: number): void {
    if (now >= this.nextBlinkMs && this.blinkQueue.length === 0) {
      const canWink = this.currentMood === 'idle' && Math.random() < 0.18;
      if (canWink) {
        this.winkAt = now;
        this.winkEye = Math.random() < 0.5 ? 0 : 1;
      } else {
        enqueueBlink(this.blinkQueue, now);
      }
      this.nextBlinkMs = now + 6500 + Math.random() * 6500;
    }

    const blinkKey = consumeBlinkQueue(this.blinkQueue, now);
    if (blinkKey !== null) {
      this.blinkSpring.target = blinkKey;
    }

    const steps = Math.max(1, Math.ceil(dt / SPRING_SUBSTEP_DT));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      stepFreqSpring(this.morphSpring, 9, 1, h);
      stepFreqSpring(this.blinkSpring, 26, 1, h);
      stepFreqSpring(this.lidSpring, 9, 1, h);
      stepFreqSpring(this.eyeScaleSpring, 9, 0.85, h);
      stepFreqSpring(this.moodOffsetYSpring, 8, 1, h);
      stepFreqSpring(this.gazeXSpring, 18, 0.95, h);
      stepFreqSpring(this.gazeYSpring, 18, 0.95, h);
    }
  }

  /** 将当前双眼轮廓与变换绘制回调给 SVG 组件。 */
  private paintFrame(now: number): void {
    const morphT = clamp(this.morphSpring.x, 0, 1);
    const settlingDone = morphT >= 0.999 && Math.abs(this.morphSpring.v) < 0.01;
    const polys: EyePair = settlingDone ? this.toPair : this.sampleCurrentPair();

    let leftPath: string | null = null;
    let rightPath: string | null = null;
    if (!this.pathsSettled) {
      leftPath = eyeLoopToPath(polys[0]);
      rightPath = eyeLoopToPath(polys[1]);
      if (settlingDone) {
        this.pathsSettled = true;
      }
    }

    const c0 = computeEyeCentroid(polys[0]);
    const c1 = computeEyeCentroid(polys[1]);
    const a1 = computeEyeHalfWidth(polys[0], c0[0]);
    const o1 = computeEyeHalfWidth(polys[1], c1[0]);
    const pulse = 1 + 0.07 * Math.sin(morphT * Math.PI);

    // 复用参考原型 FACE_TUNE 间距防碰撞缩放（保留最小眼距防止宽表情贴连）
    const gapSpan = Math.max(0, Math.abs(c1[0] - c0[0]) * FACE_GAP - EYE_MIN_GAP);
    const maxScale = a1 + o1 > 0.5 ? clamp(gapSpan / (a1 + o1), 0.35, 4) : 4;
    const baseScale = Math.min(clamp(this.eyeScaleSpring.x, 0.2, 2), maxScale / pulse);
    const scaleX = clamp(Math.min(baseScale * FACE_EYE_WIDTH, maxScale / pulse) * pulse, 0.02, 2.4);

    let moodJitterX = 0;
    if (this.currentMood === 'angry' && now < this.angryShakeUntil) {
      moodJitterX = Math.sin(now * 0.05) * 2.2;
    } else if (this.currentMood === 'confused') {
      moodJitterX = Math.sin(now * 0.0014) * 1.6;
    }

    const baseLid = clamp(this.blinkSpring.x * this.lidSpring.x, 0.04, 1.15);
    const centers: readonly Vec2[] = [c0, c1];
    const transforms: string[] = [];

    for (let i = 0; i < 2; i++) {
      const [cx, cy] = centers[i]!;
      const lid = computeWinkLid(baseLid, now, this.winkAt, this.winkEye, i);
      const scaleY = clamp(baseScale * FACE_EYE_HEIGHT * lid * pulse, 0.02, 2.4);

      const driftX = Math.sin(now * 42e-5 + i) * 1.1 + Math.sin(now * 0.001 + i * 2) * 0.4;
      const driftY = Math.sin(now * 58e-5 + i) * 0.7;

      const rawX = ORB_CENTER + (cx - ORB_CENTER) * FACE_GAP + this.gazeXSpring.x + driftX + moodJitterX;
      const rawY = cy + this.gazeYSpring.x + this.moodOffsetYSpring.x + driftY;

      // 保持双眼位于球体安全可视圆内，避免贴边裁切
      const offX = rawX - ORB_CENTER;
      const offY = rawY - ORB_CENTER;
      const dist = Math.hypot(offX, offY);
      let finalX = rawX;
      let finalY = rawY;
      if (dist > EYE_SAFE_RADIUS) {
        const ratio = EYE_SAFE_RADIUS / dist;
        finalX = ORB_CENTER + offX * ratio;
        finalY = ORB_CENTER + offY * ratio;
      }

      transforms.push(
        `translate(${finalX.toFixed(2)} ${finalY.toFixed(2)}) scale(${scaleX.toFixed(4)} ${scaleY.toFixed(4)}) translate(${(-cx).toFixed(2)} ${(-cy).toFixed(2)})`,
      );
    }

    this.onRender({
      leftPath,
      rightPath,
      leftTransform: transforms[0]!,
      rightTransform: transforms[1]!,
    });
  }
}
