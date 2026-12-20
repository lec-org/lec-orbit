"use client";

import {
  forwardRef,
  memo,
  useEffect,
  useImperativeHandle,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";

/** 火焰色彩渲染模式：auto 自动按背景亮度判断、glow 暗底发光、ink 亮底墨迹。 */

export type GlyphEmberMode = "auto" | "glow" | "ink";

/** GlyphEmber 对外暴露的命令式句柄。 */
export interface GlyphEmberHandle {
  /** 在归一化水平位置 x（0~1）处煽动一次火焰并迸发火星。 */
  stoke: (x?: number) => void;
}

/** GlyphEmber 符文火焰组件属性，与原 WebGL 版本保持完全兼容。 */
export interface GlyphEmberProps {
  colors?: [string, string];
  backgroundColor?: string;
  mode?: GlyphEmberMode;
  charset?: string;
  fontFamily?: string;
  glyphSize?: number;
  spacing?: number;
  height?: number;
  fuel?: number;
  turbulence?: number;
  wind?: number;
  flicker?: number;
  sparks?: number;
  smoke?: number;
  pulse?: number;
  speed?: number;
  glow?: number;
  intensity?: number;
  interactive?: boolean;
  snuff?: boolean;
  snuffRadius?: number;
  snuffStrength?: number;
  clickStoke?: boolean;
  stokeStrength?: number;
  paused?: boolean;
  quality?: number;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

/** 内部规范化后的运行时渲染参数。 */
export interface Settings {
  colors: [string, string];
  rawBackgroundColor: string;
  backgroundColor: string;
  mode: GlyphEmberMode;
  charset: string;
  fontFamily: string;
  glyphSize: number;
  spacing: number;
  height: number;
  fuel: number;
  turbulence: number;
  wind: number;
  flicker: number;
  sparks: number;
  smoke: number;
  pulse: number;
  speed: number;
  glow: number;
  intensity: number;
  interactive: boolean;
  snuff: boolean;
  snuffRadius: number;
  snuffStrength: number;
  clickStoke: boolean;
  stokeStrength: number;
  paused: boolean;
  quality: number;
  reduced: boolean;
}

/** Canvas 2D 火焰控制器生命周期接口。 */
export interface Controller {
  /** 同步最新 React props 到渲染器并按需重绘。 */
  sync: () => void;
  /** 销毁动画循环、事件监听与画布资源。 */
  destroy: () => void;
  /** 在归一化水平位置 x（0~1）触发一次火焰煽动。 */
  stoke: (x: number) => void;
}

/** 单次火焰煽动脉冲记录。 */
export interface StokePulse {
  x: number;
  time: number;
  strength: number;
  width: number;
}

/** 火焰物理模拟网格双缓冲数据。 */
export interface SimulationGrid {
  cols: number;
  rows: number;
  cellW: number;
  cellH: number;
  heatCurr: Float32Array;
  heatNext: Float32Array;
  smokeCurr: Float32Array;
  smokeNext: Float32Array;
  sparks: Float32Array;
  stokeRow: Float32Array;
}

/** 预计算的火星粒子种子数据。 */
export interface SparkSeed {
  kind: number;
  lagIndex: number;
  s1: number;
  s2: number;
}

/** 预计算的火焰/火星/烟雾调色板缓存，避免逐格重复做 Oklab 变换。 */
export interface ColorPalette {
  key: string;
  ink: boolean;
  backgroundCss: string;
  flameRgb: string[];
  flameAlpha: Float32Array;
  sparkRgb: string[];
  sparkAlpha: Float32Array;
  smokeRgb: string;
  smokeAlpha: Float32Array;
}

export const STOKES = 4;
export const IDLE_SPARKS = 72;
export const BURST_SPARKS = 42;
export const SIM_STEP = 1 / 30;
export const TARGET_FRAME_MS = 1000 / 30;
export const MAX_GRID_CELLS = 7200;
export const WARMUP_TOTAL_STEPS = 30;
export const WARMUP_MAX_STEPS_PER_FRAME = 6;
export const WARMUP_BUDGET_MS = 4;
export const PALETTE_STEPS = 128;
export const SPARK_PALETTE_STEPS = 32;
export const SMOKE_PALETTE_STEPS = 32;
export const SPARK_GLYPHS = ["·", "+", "*"] as const;
export const DEFAULT_CHARSET = " .'`^\",:;Il!i><~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$";
export const DEFAULT_FONT = 'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

/** 订阅系统“减少动态效果”媒体查询变化。 */
export const subscribeToMotion = (notify: () => void) => {
  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
};

/** 读取当前系统是否偏好减少动态效果。 */
export const readMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** 将数值限制在 [min, max] 区间内。 */
export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/** GLSL 等价小数部分函数 fract(x) = x - floor(x)。 */
export const fract = (value: number) => value - Math.floor(value);

/** GLSL 等价平滑阶跃函数 smoothstep(edge0, edge1, x)。 */
export const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** 线性插值。 */
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** 复用离屏 2D 上下文用于规范化解析任意 CSS 颜色字符串。 */
let colorContext: CanvasRenderingContext2D | null = null;

/** 将 CSS 颜色字符串解析为归一化 sRGB 三元组 [r, g, b]。 */
export const parseColor = (value: string, fallback: [number, number, number]): [number, number, number] => {
  if (!colorContext) colorContext = document.createElement("canvas").getContext("2d");
  if (!colorContext) return fallback;
  colorContext.fillStyle = "#010203";
  colorContext.fillStyle = value;
  const read = String(colorContext.fillStyle);
  if (read === "#010203" && value.trim().toLowerCase() !== "#010203") return fallback;
  if (read.startsWith("#")) {
    const hex = read.slice(1);
    return [
      parseInt(hex.slice(0, 2), 16) / 255,
      parseInt(hex.slice(2, 4), 16) / 255,
      parseInt(hex.slice(4, 6), 16) / 255,
    ];
  }
  const parts = read.match(/[\d.]+/g);
  if (!parts || parts.length < 3) return fallback;
  if (parts.length >= 4 && Number(parts[3]) === 0) return fallback;
  return [Number(parts[0]) / 255, Number(parts[1]) / 255, Number(parts[2]) / 255];
};

/** sRGB 通道值转线性光空间。 */
export const toLinear = (value: number) =>
  value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);

/** 线性光空间通道值编码回 sRGB（0~1）。 */
export const linearToSrgb = (value: number) => {
  const c = clamp(value, 0, 1);
  return c < 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
};

/** sRGB 三元组转 Oklab 色彩空间。 */
export const toOklab = ([r, g, b]: [number, number, number]): [number, number, number] => {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};

/** Oklab 色彩空间转线性 RGB 三元组。 */
export const labToLinear = (L: number, a: number, b: number): [number, number, number] => {
  let l = L + 0.3963377774 * a + 0.2158037573 * b;
  let m = L - 0.1055613458 * a - 0.0638541728 * b;
  let s = L - 0.0894841775 * a - 1.291485548 * b;
  l = l * l * l;
  m = m * m * m;
  s = s * s * s;
  return [
    Math.max(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, 0),
    Math.max(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, 0),
    Math.max(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s, 0),
  ];
};

/** 将归一化 sRGB 通道（0~1）格式化为整数 rgb() 字符串。 */
export const formatRgb = (r: number, g: number, b: number) =>
  `rgb(${Math.round(clamp(r, 0, 1) * 255)}, ${Math.round(clamp(g, 0, 1) * 255)}, ${Math.round(clamp(b, 0, 1) * 255)})`;

/** 2D 确定性伪随机哈希，对应原 GLSL hash(vec2)。 */
export const hash2 = (px: number, py: number) => {
  let x = fract(px * 0.1031);
  let y = fract(py * 0.1031);
  let z = fract(px * 0.1031);
  const d = x * (y + 33.33) + y * (z + 33.33) + z * (x + 33.33);
  x += d;
  y += d;
  z += d;
  return fract((x + y) * z);
};

/** 3D 确定性伪随机哈希，对应原 GLSL hash(vec3) 用于字符闪烁抖动。 */
export const hash3 = (px: number, py: number, pz: number) => {
  let x = fract(px * 0.1031);
  let y = fract(py * 0.103);
  let z = fract(pz * 0.0973);
  const d = x * (y + 33.33) + y * (x + 33.33) + z * (z + 33.33);
  x += d;
  y += d;
  z += d;
  return fract((x + y) * z);
};

/** 2D 五次平滑价值噪声，对应原 GLSL noise(vec2)。 */
export const noise2 = (px: number, py: number) => {
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return mix(mix(a, b, ux), mix(c, d, ux), uy);
};

/** 两倍频分形布朗运动噪声，对应原 GLSL fbm(vec2)。 */
export const fbm2 = (px: number, py: number) =>
  0.66 * noise2(px, py) + 0.34 * noise2(px * 2.07 + 13.1, py * 2.07 + 13.1);

/** 按字符实际墨水面积从小到大排序字符表，低温用稀疏符号、高温用致密符号。 */
export const sortCharsetByInk = (charset: string, fontFamily: string): string[] => {
  const ramp = Array.from(new Set(Array.from(charset))).slice(0, 180);
  if (ramp.length < 2) ramp.push(".", "#");
  const cell = 24;
  const measure = document.createElement("canvas");
  measure.width = cell;
  measure.height = cell;
  const probe = measure.getContext("2d", { willReadFrequently: true });
  if (!probe) return ramp;
  const font = `600 ${Math.round(cell * 0.8)}px ${fontFamily}`;
  probe.textAlign = "center";
  probe.textBaseline = "middle";
  probe.font = font;

  const weighted = ramp.map((character) => {
    probe.fillStyle = "#000000";
    probe.fillRect(0, 0, cell, cell);
    probe.fillStyle = "#ffffff";
    probe.fillText(character, cell / 2, cell / 2);
    const data = probe.getImageData(0, 0, cell, cell).data;
    let ink = 0;
    for (let i = 0; i < data.length; i += 4) ink += data[i];
    return { character, ink };
  });
  weighted.sort((a, b) => a.ink - b.ink);
  return weighted.map((item) => item.character);
};

/** 生成与原 WebGL 版本同源的火星粒子随机种子序列。 */
export const buildSparkSeeds = (): SparkSeed[] => {
  let state = 131;
  const nextRand = () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
  const seeds: SparkSeed[] = [];
  const pushGroup = (kind: number, count: number) => {
    for (let i = 0; i < count; i++) {
      const s1 = nextRand();
      const s2 = nextRand();
      seeds.push({ kind, lagIndex: 0, s1, s2 });
      seeds.push({ kind, lagIndex: 1, s1, s2 });
    }
  };
  pushGroup(0, IDLE_SPARKS);
  for (let k = 1; k <= STOKES; k++) pushGroup(k, BURST_SPARKS);
  return seeds;
};

/** 在 Oklab 色彩空间插值计算指定热力等级 t（0~1）的线性火焰色。 */
export const sampleFlameLinear = (
  t: number,
  body: [number, number, number],
  core: [number, number, number],
  ink: boolean,
): [number, number, number] => {
  const deepL = body[0] * 0.38;
  const deepA = body[1] * 0.8;
  const deepB = body[2] * 0.8;
  const whiteL = ink ? core[0] * 0.75 : 0.97;
  const whiteA = ink ? core[1] * 1.1 : core[1] * 0.22;
  const whiteB = ink ? core[2] * 1.1 : core[2] * 0.22;

  let L: number;
  let a: number;
  let b: number;
  if (t < 0.45) {
    const k = smoothstep(0, 0.45, t);
    L = mix(deepL, body[0], k);
    a = mix(deepA, body[1], k);
    b = mix(deepB, body[2], k);
  } else if (t < 0.86) {
    const k = smoothstep(0.45, 0.86, t);
    L = mix(body[0], core[0], k);
    a = mix(body[1], core[1], k);
    b = mix(body[2], core[2], k);
  } else {
    const k = smoothstep(0.86, 1, t);
    L = mix(core[0], whiteL, k);
    a = mix(core[1], whiteA, k);
    b = mix(core[2], whiteB, k);
  }
  return labToLinear(L, a, b);
};

/** 将线性色与能量值按 glow（曝光漂白）或 ink（墨迹覆盖）模式转换为 sRGB 颜色与不透明度。 */
export const toneMapGlyph = (
  linearColor: [number, number, number],
  energy: number,
  exposure: number,
  ink: boolean,
): { rgb: string; alpha: number } => {
  if (ink) {
    const cover = clamp(1 - Math.exp(-energy * exposure * 1.4), 0, 0.95);
    const r = linearToSrgb(clamp(linearColor[0] * 0.85, 0, 1));
    const g = linearToSrgb(clamp(linearColor[1] * 0.85, 0, 1));
    const b = linearToSrgb(clamp(linearColor[2] * 0.85, 0, 1));
    return { rgb: formatRgb(r, g, b), alpha: cover };
  }
  const lr = linearColor[0] * energy * exposure;
  const lg = linearColor[1] * energy * exposure;
  const lb = linearColor[2] * energy * exposure;
  let er = 1 - Math.exp(-lr);
  let eg = 1 - Math.exp(-lg);
  let eb = 1 - Math.exp(-lb);
  const peak = Math.max(er, eg, eb);
  const whiten = smoothstep(0.75, 1, peak) * 0.35;
  er = mix(er, peak, whiten);
  eg = mix(eg, peak, whiten);
  eb = mix(eb, peak, whiten);
  return {
    rgb: formatRgb(linearToSrgb(er), linearToSrgb(eg), linearToSrgb(eb)),
    alpha: 1,
  };
};

/** 解析背景色（支持 CSS var()，并在主题切换后读取元素当前真实计算背景色）。 */
export const resolveBackgroundColor = (root: HTMLDivElement | null, rawColor: string) => {
  if (!rawColor.startsWith("var(") || !root) return rawColor;
  const computed = getComputedStyle(root).backgroundColor;
  return computed || rawColor;
};

/** 计算调色板缓存键，命中时跳过整张 Oklab 调色板重建。 */
export const getPaletteKey = (settings: Settings) =>
  [
    settings.colors[0],
    settings.colors[1],
    settings.backgroundColor,
    settings.mode,
    clamp(settings.intensity, 0, 4).toFixed(3),
  ].join("|");

/** 基于当前主题、颜色和曝光参数预计算整张渲染调色板 LUT。 */
export const buildColorPalette = (settings: Settings, key: string): ColorPalette => {
  const fallbackBg: [number, number, number] = settings.mode === "ink" ? [1, 1, 1] : [0.04, 0.04, 0.04];
  const background = parseColor(settings.backgroundColor, fallbackBg);
  const luminance = 0.2126 * background[0] + 0.7152 * background[1] + 0.0722 * background[2];
  const ink = settings.mode === "ink" || (settings.mode === "auto" && luminance > 0.5);
  const exposure = (ink ? 5 : 1.05) * clamp(settings.intensity, 0, 4);

  const body = toOklab(parseColor(settings.colors[0], [0.48, 0.24, 1]));
  const core = toOklab(parseColor(settings.colors[1], [1, 0.5, 0.85]));

  const flameRgb: string[] = new Array(PALETTE_STEPS);
  const flameAlpha = new Float32Array(PALETTE_STEPS);
  for (let i = 0; i < PALETTE_STEPS; i++) {
    const level = i / (PALETTE_STEPS - 1);
    const linear = sampleFlameLinear(level, body, core, ink);
    const energy = smoothstep(0.05, 0.12, level) * (0.1 + 1.1 * Math.pow(level, 1.8));
    const mapped = toneMapGlyph(linear, energy, exposure, ink);
    flameRgb[i] = mapped.rgb;
    flameAlpha[i] = mapped.alpha;
  }

  const sparkBaseLinear = ink
    ? sampleFlameLinear(0.7, body, core, true)
    : labToLinear(Math.min(core[0] + 0.12, 0.98), core[1] * 0.6, core[2] * 0.6);
  const sparkRgb: string[] = new Array(SPARK_PALETTE_STEPS);
  const sparkAlpha = new Float32Array(SPARK_PALETTE_STEPS);
  for (let i = 0; i < SPARK_PALETTE_STEPS; i++) {
    const spark = (i / (SPARK_PALETTE_STEPS - 1)) * 1.4;
    const energy = spark * 1.25;
    const mapped = toneMapGlyph(sparkBaseLinear, energy, exposure, ink);
    sparkRgb[i] = mapped.rgb;
    sparkAlpha[i] = mapped.alpha;
  }

  const smokeLinear = labToLinear(ink ? 0.45 : 0.62, body[1] * 0.16, body[2] * 0.16);
  const smokeRgb = ink
    ? formatRgb(
        linearToSrgb(clamp(smokeLinear[0] * 0.85, 0, 1)),
        linearToSrgb(clamp(smokeLinear[1] * 0.85, 0, 1)),
        linearToSrgb(clamp(smokeLinear[2] * 0.85, 0, 1)),
      )
    : formatRgb(
        linearToSrgb(smokeLinear[0]),
        linearToSrgb(smokeLinear[1]),
        linearToSrgb(smokeLinear[2]),
      );
  const smokeAlpha = new Float32Array(SMOKE_PALETTE_STEPS);
  for (let i = 0; i < SMOKE_PALETTE_STEPS; i++) {
    const haze = (i / (SMOKE_PALETTE_STEPS - 1)) * 0.42;
    const energy = haze * 0.6;
    if (ink) {
      smokeAlpha[i] = clamp(1 - Math.exp(-energy * exposure * 1.4), 0, 0.95);
    } else {
      smokeAlpha[i] = clamp(1 - Math.exp(-energy * exposure * 1.15), 0, 0.85);
    }
  }

  return {
    key,
    ink,
    backgroundCss: formatRgb(background[0], background[1], background[2]),
    flameRgb,
    flameAlpha,
    sparkRgb,
    sparkAlpha,
    smokeRgb,
    smokeAlpha,
  };
};

/** 对浮点场做 ClampToEdge 双线性采样，与 WebGL LinearFilter 纹理采样保持一致。 */
export const sampleBilinear = (
  field: Float32Array,
  cols: number,
  rows: number,
  x: number,
  y: number,
) => {
  const sx = clamp(x, 0, cols - 1);
  const sy = clamp(y, 0, rows - 1);
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const x1 = x0 + 1 < cols ? x0 + 1 : x0;
  const y1 = y0 + 1 < rows ? y0 + 1 : y0;
  const tx = sx - x0;
  const ty = sy - y0;
  const row0 = y0 * cols;
  const row1 = y1 * cols;
  const top = field[row0 + x0] + (field[row0 + x1] - field[row0 + x0]) * tx;
  const bottom = field[row1 + x0] + (field[row1 + x1] - field[row1 + x0]) * tx;
  return top + (bottom - top) * ty;
};

/** 创建纯 Canvas 2D 符文火焰渲染控制器。 */
