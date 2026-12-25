import type { MailPresetBannerTheme } from './types';

export const MAIL_BANNER_THEMES: Record<
  MailPresetBannerTheme,
  {
    label: string;
    css: string;
    swatch: string;
    fallbackColor: string;
    startColor: string;
    endColor: string;
  }
> = {
  ocean: {
    label: '字节青蓝',
    css: 'linear-gradient(125deg,#18c8c5 0%,#1677ff 56%,#3556d4 100%)',
    swatch: 'linear-gradient(135deg,#18c8c5,#1677ff)',
    fallbackColor: '#1677ff',
    startColor: '#18c8c5',
    endColor: '#1677ff',
  },
  cobalt: {
    label: '深海品牌蓝',
    css: 'linear-gradient(125deg,#1d4ed8 0%,#2563eb 52%,#0284c7 100%)',
    swatch: 'linear-gradient(135deg,#1d4ed8,#0284c7)',
    fallbackColor: '#2563eb',
    startColor: '#1d4ed8',
    endColor: '#0284c7',
  },
  emerald: {
    label: '通过翡翠绿',
    css: 'linear-gradient(125deg,#059669 0%,#10b981 100%)',
    swatch: 'linear-gradient(135deg,#059669,#10b981)',
    fallbackColor: '#059669',
    startColor: '#059669',
    endColor: '#10b981',
  },
  slate: {
    label: '沉稳炭灰',
    css: 'linear-gradient(125deg,#334155 0%,#475569 100%)',
    swatch: 'linear-gradient(135deg,#334155,#64748b)',
    fallbackColor: '#334155',
    startColor: '#334155',
    endColor: '#64748b',
  },
  amber: {
    label: '活力暖橙',
    css: 'linear-gradient(125deg,#d97706 0%,#ea580c 100%)',
    swatch: 'linear-gradient(135deg,#d97706,#ea580c)',
    fallbackColor: '#d97706',
    startColor: '#d97706',
    endColor: '#ea580c',
  },
};

const HEX_COLOR_RE = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;
const SAFE_CSS_GRADIENT_RE =
  /^(?:linear|radial)-gradient\(\s*[a-zA-Z0-9#%,.\s()-]+\s*\)$/i;

function normalizeHexColor(raw: string): string | null {
  const t = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(t)) return t.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(t)) {
    return `#${t[1]}${t[1]}${t[2]}${t[2]}${t[3]}${t[3]}`.toLowerCase();
  }
  return null;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export function extractColorsFromGradient(expr: string): string[] {
  const colors: string[] = [];
  const tokenRe =
    /(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})\b|rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)/gi;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(expr)) !== null) {
    if (m[1]) {
      const hex = normalizeHexColor(m[1]);
      if (hex) colors.push(hex);
    } else if (m[2] && m[3] && m[4]) {
      colors.push(rgbToHex(Number(m[2]), Number(m[3]), Number(m[4])));
    }
  }
  return colors;
}

export function extractGradientAngle(expr: string): number {
  const degMatch = expr.match(/\(\s*(-?\d+(?:\.\d+)?)deg\b/i);
  if (degMatch) return Math.round(Number(degMatch[1]));
  if (/\bto\s+right\b/i.test(expr)) return 90;
  if (/\bto\s+bottom\b/i.test(expr)) return 180;
  if (/\bto\s+left\b/i.test(expr)) return 270;
  if (/\bto\s+top\b/i.test(expr)) return 0;
  return 125;
}

export function isValidBannerThemeValue(theme: string): boolean {
  const trimmed = (theme ?? '').trim();
  if (!trimmed || trimmed.length > 256) return false;
  if (Object.prototype.hasOwnProperty.call(MAIL_BANNER_THEMES, trimmed)) return true;
  if (HEX_COLOR_RE.test(trimmed)) return true;

  const parts = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2 && parts.length <= 8 && parts.every((p) => HEX_COLOR_RE.test(p))) {
    return true;
  }

  if (
    SAFE_CSS_GRADIENT_RE.test(trimmed) &&
    !/url\s*\(|expression\s*\(|[;"'<>\\]/i.test(trimmed)
  ) {
    return extractColorsFromGradient(trimmed).length >= 2;
  }
  return false;
}

/** 统一解析头封背景画刷（支持预设、单色 HEX、多色 HEX 逗号列表、以及任意安全 CSS 渐变表达式）。 */
export function resolveMailBannerPaint(theme: string): {
  label: string;
  css: string;
  swatch: string;
  fallbackColor: string;
  gradientCss?: string;
  isCustom: boolean;
  customMode: 'solid' | 'gradient';
  stops: string[];
  angle: number;
} {
  const trimmed = (theme ?? '').trim();
  if (Object.prototype.hasOwnProperty.call(MAIL_BANNER_THEMES, trimmed)) {
    const preset = MAIL_BANNER_THEMES[trimmed as MailPresetBannerTheme];
    const parsedStops = extractColorsFromGradient(preset.css);
    return {
      label: preset.label,
      css: preset.css,
      swatch: preset.swatch,
      fallbackColor: preset.fallbackColor,
      gradientCss: preset.css,
      isCustom: false,
      customMode: 'gradient',
      stops: parsedStops.length >= 2 ? parsedStops : [preset.startColor, preset.endColor],
      angle: extractGradientAngle(preset.css),
    };
  }

  const singleHex = normalizeHexColor(trimmed);
  if (singleHex) {
    return {
      label: singleHex.toUpperCase(),
      css: singleHex,
      swatch: singleHex,
      fallbackColor: singleHex,
      isCustom: true,
      customMode: 'solid',
      stops: [singleHex],
      angle: 125,
    };
  }

  const parts = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2 && parts.length <= 8 && parts.every((p) => HEX_COLOR_RE.test(p))) {
    const hexes = parts.map((p) => normalizeHexColor(p)!);
    const stopStrs = hexes.map((hex, i) => `${hex} ${Math.round((i / (hexes.length - 1)) * 100)}%`);
    const gradientCss = `linear-gradient(125deg,${stopStrs.join(',')})`;
    const mid = hexes[Math.floor(hexes.length / 2)];
    return {
      label: `${hexes.length} 色渐变`,
      css: gradientCss,
      swatch: gradientCss,
      fallbackColor: mid,
      gradientCss,
      isCustom: true,
      customMode: 'gradient',
      stops: hexes,
      angle: 125,
    };
  }

  if (
    SAFE_CSS_GRADIENT_RE.test(trimmed) &&
    !/url\s*\(|expression\s*\(|[;"'<>\\]/i.test(trimmed)
  ) {
    const colors = extractColorsFromGradient(trimmed);
    if (colors.length >= 2) {
      const mid = colors[Math.floor(colors.length / 2)];
      return {
        label: `${colors.length} 色渐变`,
        css: trimmed,
        swatch: trimmed,
        fallbackColor: mid,
        gradientCss: trimmed,
        isCustom: true,
        customMode: 'gradient',
        stops: colors,
        angle: extractGradientAngle(trimmed),
      };
    }
  }

  const fallback = MAIL_BANNER_THEMES.ocean;
  return {
    label: fallback.label,
    css: fallback.css,
    swatch: fallback.swatch,
    fallbackColor: fallback.fallbackColor,
    gradientCss: fallback.css,
    isCustom: false,
    customMode: 'gradient',
    stops: ['#18c8c5', '#1677ff', '#3556d4'],
    angle: 125,
  };
}
