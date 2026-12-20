// AUTO-GENERATED from 24707b1:src/shared/mailTemplates.ts by scripts/materialize-legacy.mjs
// 仅用于差分测试（legacy oracle）；拆分验收通过后请删除本文件。
import { MailVariableKind } from '../../../src/shared/business-enums';
import { escapeHtml, renderSafeRichBodyHtml, RICH_HTML_BODY_RE, trySafeHttpUrl } from '../../../server/src/modules/mail/mail-rich-body.js';
import { RECIPIENT_NAME_VAR_KEYS, type BatchMappingMode } from '../../../src/shared/mailBatchParser';
export { RECIPIENT_NAME_VAR_KEYS };
/**
 * Orbit 邮件声明式模板引擎（前端零延迟实时预览 + 本地离线兜底，与 server/src/modules/mail/mail-templates.ts 同构）：
 * - 模板本身由「模板管理」独立维护（支持系统预设、系统定制覆盖与自定义模板）；
 * - 发信工作台按模板声明的 `variables` 自动渲染极简关键字段，未填项在预览时自动回落 `sample` 示例值，真正做到开箱即所见即所得。
 */

const HAS_MAIL_LINK_VAR_RE = /\{\{\s*[a-zA-Z0-9_]+\s*\}\}/;
const MAIL_VARIABLE_PATTERN = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
const LEADING_MAIL_LINK_VAR_RE = /^\{\{\s*[a-zA-Z0-9_]+\s*\}\}/;

export function isAbsoluteMailUrl(value: string): boolean {
  return /^https?:\/\//i.test(value) && URL.canParse(value);
}

/**
 * 校验邮件模板编辑器中填写的超链接地址（供 TipTap Link 白名单与链接弹窗共用）：
 * - 允许完整 HTTP(S) 地址、单独变量（`{{confirmUrl}}`），以及变量与固定域名/路径/查询参数/锚点的组合
 *   （如 `{{baseUrl}}/join?token={{token}}`、`https://{{tenant}}.lecspace.top/invite/{{id}}`）；
 * - 拒绝 `javascript:`、`data:` 等危险协议与不含协议/前导变量的相对路径；
 * - 实际渲染与发信阶段仍会在变量展开后通过 `trySafeHttpUrl` 校验最终地址。
 */
export function isValidMailLink(rawHref: string): boolean {
  const href = rawHref.trim();
  if (!href) return false;
  if (isAbsoluteMailUrl(href)) return true;
  if (!HAS_MAIL_LINK_VAR_RE.test(href)) return false;

  let substituted: string;
  if (LEADING_MAIL_LINK_VAR_RE.test(href)) {
    const rest = href.replace(LEADING_MAIL_LINK_VAR_RE, '');
    // 前导变量承载协议与域名，其后仅允许为空或直接衔接路径（/）、查询（?）、锚点（#）
    if (rest && !/^[/?#]/.test(rest)) {
      return false;
    }
    substituted = `https://placeholder.invalid${rest.replace(MAIL_VARIABLE_PATTERN, 'var')}`;
  } else {
    substituted = href.replace(MAIL_VARIABLE_PATTERN, 'var');
  }

  if (/[\s\u0000-\u001f\u007f]/.test(substituted)) return false;
  return isAbsoluteMailUrl(substituted);
}

export type MailPresetBannerTheme = 'ocean' | 'cobalt' | 'emerald' | 'slate' | 'amber';

/** 支持 5 套官方预设主题，以及自定义 `#RRGGBB` 纯色或 `#RRGGBB,#RRGGBB` 双色渐变。 */
export type MailBannerTheme = MailPresetBannerTheme | (string & {});

export interface MailTemplateVariableDef {
  key: string;
  label: string;
  placeholder?: string;
  sample: string;
  required?: boolean;
  kind?: `${MailVariableKind}`;
  options?: string[];
  advanced?: boolean;
  batchColumn?: 'extra1' | 'extra2';
}

export interface MailTemplateInfoRowDef {
  label: string;
  value: string;
}

export interface MailTemplateDefinition {
  id: string;
  code: string;
  name: string;
  description: string;
  defaultTag: string;
  bannerTheme: MailBannerTheme;
  bannerSubtitle: string;
  bannerSlogan: string;
  subjectTemplate: string;
  bodyTemplate: string;
  infoRows: MailTemplateInfoRowDef[];
  signature: string;
  disclaimer: string;
  variables: MailTemplateVariableDef[];
  isSystem: boolean;
  isCustomized: boolean;
  requiredFields: string[];
  optionalFields: string[];
  sampleVars: Record<string, unknown>;
  updatedByName?: string;
  updatedAt?: string;
}

export interface SaveMailTemplatePayload {
  code?: string;
  name: string;
  description?: string;
  defaultTag?: string;
  bannerTheme: MailBannerTheme;
  bannerSubtitle: string;
  bannerSlogan: string;
  subjectTemplate: string;
  bodyTemplate: string;
  infoRows: MailTemplateInfoRowDef[];
  signature: string;
  disclaimer?: string;
  variables: MailTemplateVariableDef[];
}

export interface LiveRenderedMail {
  subject: string;
  htmlBody: string;
  textBody: string;
  /** 是否有字段回落到了模板自带的示例占位值（仅用于右侧预览顶部温和提示）。 */
  usingPlaceholders: boolean;
}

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

export const DEFAULT_DISCLAIMER =
  '本邮件包含乐程软件工作室（LEC Studio）招新及团队内部通知信息，仅限发送给上述收件人，请妥善保存。如您误收本邮件，请忽略或联系招新负责同学。';

export function buildMailTemplateDefinition(
  base: Omit<MailTemplateDefinition, 'id' | 'requiredFields' | 'optionalFields' | 'sampleVars'>,
): MailTemplateDefinition {
  const requiredFields = base.variables.filter((v) => v.required).map((v) => v.key);
  const optionalFields = base.variables.filter((v) => !v.required).map((v) => v.key);
  const sampleVars: Record<string, unknown> = {};
  for (const item of base.variables) {
    sampleVars[item.key] = item.kind === MailVariableKind.Boolean ? item.sample !== 'false' : item.sample;
  }
  return {
    ...base,
    id: base.code,
    requiredFields,
    optionalFields,
    sampleVars,
  };
}

/** 4 套内置官方预设模板（与服务端保持一字不差）。 */
export const SYSTEM_MAIL_TEMPLATES: readonly MailTemplateDefinition[] = [
  buildMailTemplateDefinition({
    code: 'recruit-offer',
    name: '录用 Offer 函',
    description: '正式向通过招新考核的新同学发出乐程软件工作室录用邀请',
    defaultTag: 'lec-orbit-recruit',
    bannerTheme: 'ocean',
    bannerSubtitle: 'LEC STUDIO OFFER',
    bannerSlogan: '和有趣的人，做有挑战的事',
    subjectTemplate: '{{candidateName}}，欢迎你加入乐程软件工作室！',
    bodyTemplate: [
      '{{candidateName}}，',
      '你好，恭喜你顺利通过了 {{season}} · {{track}} 的全部招新考核。现邮件向你发出正式的录用通知，真诚地邀请你加入乐程软件工作室（LEC Studio）。',
      '在这里，我们倡导「热爱技术、动手实践、开放分享、彼此成就」的团队氛围，期待和优秀的你一起打磨真正有意思的产品与工程项目。',
      '{{#if confirmUrl}}请于截止时间前点击 [录用确认链接]({{confirmUrl}}) 完成入队确认。{{/if}}如有任何问题，欢迎随时与我们联系，期待你的加入！',
    ].join('\n\n'),
    infoRows: [
      { label: '录取方向', value: '{{track}}' },
      { label: '报到时间', value: '{{reportTime}}' },
      { label: '报到地点', value: '{{reportLocation}}' },
      { label: '新生 QQ 群', value: '{{qqGroup}}' },
      { label: '确认截止', value: '{{deadline}}' },
      { label: '入队说明', value: '{{onboardingNote}}' },
      { label: '补充说明', value: '{{extraNote}}' },
    ],
    signature: '乐程软件工作室招新组',
    disclaimer: DEFAULT_DISCLAIMER,
    isSystem: true,
    isCustomized: false,
    variables: [
      {
        key: 'candidateName',
        label: '候选人姓名',
        placeholder: '陈同学',
        sample: '陈同学',
        required: true,
      },
      {
        key: 'season',
        label: '招新批次',
        placeholder: '2026 秋季招新',
        sample: '2026 秋季招新',
        required: true,
      },
      {
        key: 'track',
        label: '录取方向',
        placeholder: '全栈开发方向 / C++ 算法方向',
        sample: '全栈开发方向',
        required: true,
        batchColumn: 'extra1',
      },
      {
        key: 'reportTime',
        label: '报到时间',
        placeholder: '2026-10-18（周日）19:00',
        sample: '2026-10-18（周日）19:00',
      },
      {
        key: 'reportLocation',
        label: '报到地点',
        placeholder: '明理楼 B305 乐程软件工作室',
        sample: '明理楼 B305 乐程软件工作室',
      },
      {
        key: 'qqGroup',
        label: '新生 QQ 群',
        placeholder: '群号（选填）',
        sample: '123456789',
      },
      {
        key: 'deadline',
        label: '确认截止时间',
        placeholder: '2026-10-18 22:00',
        sample: '2026-10-18 22:00',
        advanced: true,
      },
      {
        key: 'confirmUrl',
        label: '入队确认链接',
        placeholder: 'https://sso.lecspace.top',
        sample: 'https://sso.lecspace.top',
        kind: MailVariableKind.Url,
        advanced: true,
      },
      {
        key: 'onboardingNote',
        label: '报到 / 破冰说明',
        placeholder: '可填写加群验证格式或首次见面会注意事项',
        sample: '',
        kind: MailVariableKind.Textarea,
        advanced: true,
      },
      {
        key: 'extraNote',
        label: '个性化补充备注',
        placeholder: '单人或批量第 4 列专属备注',
        sample: '',
        advanced: true,
        batchColumn: 'extra2',
      },
    ],
  }),

  buildMailTemplateDefinition({
    code: 'recruit-interview',
    name: '笔试 / 面试通知',
    description: '通知候选人笔试、机试或各轮面试的时间、地点与准备事项',
    defaultTag: 'lec-orbit-recruit',
    bannerTheme: 'cobalt',
    bannerSubtitle: 'LEC STUDIO RECRUIT',
    bannerSlogan: '{{season}} · {{stage}}',
    subjectTemplate: '【乐程软件工作室】{{season}} {{stage}}通知',
    bodyTemplate: [
      '{{candidateName}}，',
      '你好，感谢你报名参加乐程软件工作室 {{season}}。现诚挚邀请你参加本次「{{stage}}」，具体安排如下，请提前规划好时间准时参加。',
      '{{#if meetingUrl}}如为线上面试，请届时点击 [进入线上会议室]({{meetingUrl}}) 加入。{{/if}}',
      '如因课程冲突等特殊情况需要微调时间，请及时通过招新群联系负责同学。祝你发挥顺利！',
    ].join('\n\n'),
    infoRows: [
      { label: '考核环节', value: '{{stage}}' },
      { label: '报名方向', value: '{{track}}' },
      { label: '安排时间', value: '{{scheduledAt}}' },
      { label: '地点 / 方式', value: '{{location}}' },
      { label: '准备事项', value: '{{preparationNote}}' },
    ],
    signature: '乐程软件工作室招新组',
    disclaimer: DEFAULT_DISCLAIMER,
    isSystem: true,
    isCustomized: false,
    variables: [
      {
        key: 'candidateName',
        label: '候选人姓名',
        placeholder: '林同学',
        sample: '林同学',
        required: true,
      },
      {
        key: 'season',
        label: '招新批次',
        placeholder: '2026 秋季招新',
        sample: '2026 秋季招新',
        required: true,
      },
      {
        key: 'stage',
        label: '考核环节',
        placeholder: '机试 / 技术一面 / 终面',
        sample: '技术一面',
        required: true,
      },
      {
        key: 'scheduledAt',
        label: '安排时间',
        placeholder: '2026-10-12（周一）19:30',
        sample: '2026-10-12（周一）19:30',
        required: true,
        batchColumn: 'extra1',
      },
      {
        key: 'location',
        label: '地点 / 方式',
        placeholder: '明理楼 B305 乐程软件工作室',
        sample: '明理楼 B305 乐程软件工作室',
        required: true,
        batchColumn: 'extra2',
      },
      {
        key: 'track',
        label: '报名方向',
        placeholder: '前端 / 后端 / 算法',
        sample: '前端与移动端方向',
        advanced: true,
      },
      {
        key: 'meetingUrl',
        label: '线上会议链接',
        placeholder: 'https://meeting.tencent.com/...',
        sample: '',
        kind: MailVariableKind.Url,
        advanced: true,
      },
      {
        key: 'preparationNote',
        label: '准备事项',
        placeholder: '例如：请携带个人笔记本电脑',
        sample: '请携带个人笔记本电脑，提前熟悉你的大作业或算法思路。',
        kind: MailVariableKind.Textarea,
        advanced: true,
      },
    ],
  }),

  buildMailTemplateDefinition({
    code: 'recruit-result',
    name: '阶段结果通知',
    description: '向候选人发送笔面试阶段通过通知或礼貌感谢信',
    defaultTag: 'lec-orbit-recruit',
    bannerTheme: 'emerald',
    bannerSubtitle: 'LEC STUDIO RECRUIT',
    bannerSlogan: '{{season}} · {{stage}}结果通知',
    subjectTemplate: '【乐程软件工作室】{{season}} {{stage}}结果通知',
    bodyTemplate: [
      '{{candidateName}}，',
      '{{summary}}',
      '再次感谢你对乐程软件工作室的关注与投入，祝你在接下来的学习与技术探索中一切顺利！',
    ].join('\n\n'),
    infoRows: [
      { label: '招新批次', value: '{{season}}' },
      { label: '考核环节', value: '{{stage}}' },
      { label: '后续安排', value: '{{nextStep}}' },
    ],
    signature: '乐程软件工作室招新组',
    disclaimer: DEFAULT_DISCLAIMER,
    isSystem: true,
    isCustomized: false,
    variables: [
      {
        key: 'candidateName',
        label: '候选人姓名',
        placeholder: '周同学',
        sample: '周同学',
        required: true,
      },
      {
        key: 'season',
        label: '招新批次',
        placeholder: '2026 秋季招新',
        sample: '2026 秋季招新',
        required: true,
      },
      {
        key: 'stage',
        label: '考核环节',
        placeholder: '初试考核 / 技术一面',
        sample: '初试考核',
        required: true,
        batchColumn: 'extra1',
      },
      {
        key: 'passed',
        label: '是否通过（关闭时自动切沉稳灰主题）',
        sample: 'true',
        kind: MailVariableKind.Boolean,
      },
      {
        key: 'summary',
        label: '结果说明正文',
        placeholder: '填写对候选人的评估与通知正文',
        sample: '恭喜你顺利通过本轮考核！你在算法基础与工程实践上的表现获得了评审组一致认可。',
        required: true,
        kind: MailVariableKind.Textarea,
      },
      {
        key: 'nextStep',
        label: '后续安排',
        placeholder: '下一轮通知时间或补充说明',
        sample: '下一轮面试安排将在 48 小时内另行通过邮件发送，请保持关注。',
        advanced: true,
        batchColumn: 'extra2',
      },
    ],
  }),

  buildMailTemplateDefinition({
    code: 'studio-notice',
    name: '工作室正式通知',
    description: '面向成员或报名同学发送答辩、培训、赛事与团队公告邮件',
    defaultTag: 'lec-orbit-notice',
    bannerTheme: 'cobalt',
    bannerSubtitle: 'LEC STUDIO 正式通知',
    bannerSlogan: '{{title}}',
    subjectTemplate: '【乐程软件工作室】{{title}}',
    bodyTemplate: [
      '{{#if recipientName}}{{recipientName}}，{{/if}}',
      '{{body}}',
      '{{#if actionUrl}}点击 [{{#if actionLabel}}{{actionLabel}}{{/if}}{{#unless actionLabel}}查看详情{{/unless}}]({{actionUrl}}) 获取完整内容。{{/if}}',
    ].join('\n\n'),
    infoRows: [],
    signature: '乐程软件工作室',
    disclaimer: DEFAULT_DISCLAIMER,
    isSystem: true,
    isCustomized: false,
    variables: [
      {
        key: 'recipientName',
        label: '收件人称呼（选填）',
        placeholder: '各位同学 / 陈同学',
        sample: '各位同学',
      },
      {
        key: 'title',
        label: '通知标题',
        placeholder: '大一 C/C++ 大作业中期答辩安排',
        sample: '大一 C/C++ 大作业中期答辩安排',
        required: true,
      },
      {
        key: 'body',
        label: '正文内容（空行分段）',
        placeholder: '输入通知正文段落',
        sample:
          '本学期大作业中期答辩将于本周六下午 14:00 开始，请提前将代码推送至 GitHub 仓库并整理演示说明。\n\n具体答辩分组与顺序已同步至 Orbit 团队日程，请按时到场签到。',
        required: true,
        kind: MailVariableKind.Textarea,
      },
      {
        key: 'actionLabel',
        label: '链接文字（选填）',
        placeholder: '查看工作室文档',
        sample: '查看工作室文档',
        advanced: true,
      },
      {
        key: 'actionUrl',
        label: '详情链接（选填）',
        placeholder: 'https://doc.lecspace.top',
        sample: 'https://doc.lecspace.top',
        kind: MailVariableKind.Url,
        advanced: true,
      },
      {
        key: 'footerNote',
        label: '页脚附言（选填）',
        placeholder: '覆盖默认底部免责声明',
        sample: '',
        advanced: true,
      },
    ],
  }),
];

const FORBIDDEN_VAR_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function readVar(values: Record<string, string>, key: string): string {
  if (FORBIDDEN_VAR_KEYS.has(key)) return '';
  return Object.prototype.hasOwnProperty.call(values, key)
    ? (values[key] ?? '').replace(/\u0000/g, '')
    : '';
}

function resolveConditionalBlocks(template: string, values: Record<string, string>): string {
  let output = template;
  // 负向前瞻保证嵌套 {{#if}} 始终由内向外正确展开
  const ifRegex = /\{\{#if\s+([a-zA-Z0-9_]+)\}\}((?:(?!\{\{#(?:if|unless)\b)[\s\S])*?)\{\{\/if\}\}/g;
  const unlessRegex = /\{\{#unless\s+([a-zA-Z0-9_]+)\}\}((?:(?!\{\{#(?:if|unless)\b)[\s\S])*?)\{\{\/unless\}\}/g;

  for (let pass = 0; pass < 4; pass += 1) {
    let changed = false;
    const nextIf = output.replace(ifRegex, (_m, key: string, inner: string) => {
      changed = true;
      const val = readVar(values, key).trim();
      return val && val !== 'false' ? inner : '';
    });
    const nextUnless = nextIf.replace(unlessRegex, (_m, key: string, inner: string) => {
      changed = true;
      const val = readVar(values, key).trim();
      return !val || val === 'false' ? inner : '';
    });
    output = nextUnless;
    if (!changed) break;
  }
  return output;
}

function interpolateVarsOnly(text: string, values: Record<string, string>): string {
  return text.replace(MAIL_VARIABLE_PATTERN, (_m, key: string) => readVar(values, key));
}

function interpolatePlain(template: string, values: Record<string, string>): string {
  const expanded = resolveConditionalBlocks(template, values);
  const linkRegex = /\[([^\]]+)\]\(([^)]*)\)/g;
  let result = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = linkRegex.exec(expanded)) !== null) {
    if (match.index > lastIndex) {
      result += interpolateVarsOnly(expanded.slice(lastIndex, match.index), values);
    }
    const label = interpolateVarsOnly(match[1], values);
    const url = interpolateVarsOnly(match[2], values);
    const safe = trySafeHttpUrl(url);
    result += safe ? `${label}（${safe}）` : label;
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < expanded.length) {
    result += interpolateVarsOnly(expanded.slice(lastIndex), values);
  }
  return result;
}

function interpolateParagraphHtml(paragraph: string, values: Record<string, string>): string {
  const expanded = resolveConditionalBlocks(paragraph, values);
  const linkRegex = /\[([^\]]+)\]\(([^)]*)\)/g;
  let result = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = linkRegex.exec(expanded)) !== null) {
    const before = expanded.slice(lastIndex, match.index);
    if (before) {
      result += escapeHtml(interpolateVarsOnly(before, values)).replace(/\r?\n/g, '<br />');
    }
    const label = escapeHtml(interpolateVarsOnly(match[1], values));
    const safeUrl = trySafeHttpUrl(interpolateVarsOnly(match[2], values));
    if (safeUrl) {
      result += `<a href="${escapeHtml(safeUrl)}" style="color:#1677ff;text-decoration:underline;font-weight:500;">${label}</a>`;
    } else {
      result += label;
    }
    lastIndex = match.index + match[0].length;
  }

  const tail = expanded.slice(lastIndex);
  if (tail) {
    result += escapeHtml(interpolateVarsOnly(tail, values)).replace(/\r?\n/g, '<br />');
  }
  return result;
}

function wrapLetterLayout(params: {
  bannerFallbackColor: string;
  bannerGradientCss?: string;
  bannerSubtitle: string;
  bannerSlogan: string;
  bodyHtml: string;
  signature: string;
  disclaimer?: string;
}): string {
  const disclaimer = params.disclaimer?.trim() || DEFAULT_DISCLAIMER;
  const bgStyle = params.bannerGradientCss
    ? `background-color:${params.bannerFallbackColor};background-image:${params.bannerGradientCss};`
    : `background-color:${params.bannerFallbackColor};`;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
</head>
<body style="margin:0;padding:0;background:#ffffff;color:#1f2329;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei','Helvetica Neue',Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:#ffffff;padding:20px 16px 32px;">
    <tr>
      <td align="center">
        <table role="presentation" cellpadding="0" cellspacing="0" width="580" style="max-width:580px;width:100%;">
          <tr>
            <td bgcolor="${params.bannerFallbackColor}" style="border-radius:10px;overflow:hidden;${bgStyle}padding:22px 20px;text-align:center;">
              <div style="font-size:11.5px;font-weight:600;letter-spacing:1.2px;color:rgba(255,255,255,0.88);margin-bottom:6px;">${escapeHtml(params.bannerSubtitle)}</div>
              <div style="font-size:17px;font-weight:700;letter-spacing:0.4px;color:#ffffff;line-height:1.4;">${escapeHtml(params.bannerSlogan)}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:26px 4px 16px;font-size:15px;line-height:1.85;color:#1f2329;">
              ${params.bodyHtml}
              <p style="margin:26px 0 0;font-weight:600;color:#1f2329;">${escapeHtml(params.signature)}</p>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 4px 0;border-top:1px solid #e5e7eb;font-size:12px;line-height:1.7;color:#86909c;">
              <div>${escapeHtml(disclaimer)}</div>
              <div style="margin-top:6px;">LEC 乐程软件工作室 · lecspace.top</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * 零延迟实时渲染预览：
 * - 当 `useSampleFallback` 为 true（默认）时，用户尚未填写的字段自动回落到模板自带的 `sample` 示例值，保证打开即预览；
 * - 若用户已填任何字符，立即覆盖示例值并同步渲染右侧预览。
 */
export function isRichHtmlBody(bodyTemplate: string): boolean {
  const firstContent = bodyTemplate.replace(/^(?:\s*\{\{#(?:if|unless)\s+[a-zA-Z0-9_]+\}\})+/, '');
  return RICH_HTML_BODY_RE.test(firstContent);
}

function decodeBasicHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function richHtmlToPlainText(renderedHtml: string): string {
  return decodeBasicHtmlEntities(
    renderedHtml
      .replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '$2（$1）')
      .replace(/<hr\b[^>]*\/?>/gi, '\n---\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<li\b[^>]*>/gi, '• ')
      .replace(/<\/(p|div|h2|h3|li|blockquote)>/gi, '\n\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 将传统纯文本模板正文与历史 `infoRows` 统一转为 TipTap 初始安全 HTML（带原子变量芯片与信息行块组件），
 * 供「所见即所得邮件画板编辑器」自由编排。
 */
export function bodyTemplateToEditorHtml(
  bodyTemplate: string,
  legacyInfoRows?: readonly MailTemplateInfoRowDef[],
): string {
  let baseHtml = '';
  if (isRichHtmlBody(bodyTemplate)) {
    // 跳过已存在的 <span data-mail-var="...">...</span> 原子芯片，防止重复嵌套包裹
    baseHtml = bodyTemplate.replace(
      /(<span\b(?:"[^"]*"|'[^']*'|[^"'<>])*?\sdata-mail-var=["'][a-zA-Z0-9_]+["'](?:"[^"]*"|'[^']*'|[^"'<>])*>[\s\S]*?<\/span>)|(<(?:"[^"]*"|'[^']*'|[^"'<>])+>)|(\{\{\s*([a-zA-Z0-9_]+)\s*\}\})/gi,
      (
        full,
        existingChip: string | undefined,
        tag: string | undefined,
        _token: string | undefined,
        varKey: string | undefined,
      ) => {
        if (existingChip) return existingChip;
        if (tag) return tag;
        if (varKey) return `<span data-mail-var="${varKey}">{{${varKey}}}</span>`;
        return full;
      },
    );
  } else {
    const paragraphs = bodyTemplate
      .split(/\r?\n\s*\r?\n/)
      .map((p) => p.trim())
      .filter(Boolean);

    baseHtml =
      paragraphs.length === 0
        ? '<p></p>'
        : paragraphs
            .map((p) => {
              const trimmedP = p.trim();
              // 特化识别带兜底文案的条件行动链接段落（如 studio-notice），转为原生可编辑 mailButton 块，
              // 既避免画板裸露 {{actionLabel}} 源码，又保留「查看详情」中文默认文案与 actionUrl 为空自动隐藏能力
              const conditionalActionBtn = trimmedP.match(
                /^\{\{#if\s+([a-zA-Z0-9_]+)\}\}[^{]*?\[\{\{#if\s+[a-zA-Z0-9_]+\}\}\{\{[a-zA-Z0-9_]+\}\}\{\{\/if\}\}\{\{#unless\s+[a-zA-Z0-9_]+\}\}([^[\]{}]+)\{\{\/unless\}\}\]\(\{\{\s*([a-zA-Z0-9_]+)\s*\}\}\)[^[]*\{\{\/if\}\}$/,
              );
              if (conditionalActionBtn && conditionalActionBtn[1] === conditionalActionBtn[3]) {
                const urlVar = conditionalActionBtn[1];
                const fallbackLabel = conditionalActionBtn[2].trim() || '查看详情';
                return `<div data-mail-block="button" data-label="${escapeHtml(fallbackLabel)}" data-url-var="${escapeHtml(urlVar)}" data-href="" data-align="left"></div>`;
              }

              // 对其余内联的「{{#if k}}{{k}}{{/if}}{{#unless k}}默认文案{{/unless}}」先保留默认文案，避免裸露模板语法
              let unwrapped = trimmedP.replace(
                /\{\{#if\s+([a-zA-Z0-9_]+)\}\}\s*\{\{\s*\1\s*\}\}\s*\{\{\/if\}\}\s*\{\{#unless\s+\1\}\}([\s\S]*?)\{\{\/unless\}\}/g,
                '$2',
              );
              // 剥离内联 {{#if ...}}...{{/if}} / {{#unless ...}}...{{/unless}} 包装，防止画板编辑器露出原始条件语法
              for (let pass = 0; pass < 4; pass += 1) {
                const next = unwrapped
                  .replace(/\{\{#if\s+[a-zA-Z0-9_]+\}\}((?:(?!\{\{#(?:if|unless)\b)[\s\S])*?)\{\{\/if\}\}/g, '$1')
                  .replace(/\{\{#unless\s+[a-zA-Z0-9_]+\}\}((?:(?!\{\{#(?:if|unless)\b)[\s\S])*?)\{\{\/unless\}\}/g, '');
                if (next === unwrapped) break;
                unwrapped = next;
              }
              unwrapped = unwrapped.trim();
              const linkRegex = /\[([^\]]+)\]\(([^)]+)\)/g;
              let html = '';
              let lastIdx = 0;
              let m: RegExpExecArray | null;

              const replaceVars = (segment: string) =>
                escapeHtml(segment)
                  .replace(
                    /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
                    '<span data-mail-var="$1">{{$1}}</span>',
                  )
                  .replace(/\r?\n/g, '<br />');

              while ((m = linkRegex.exec(unwrapped)) !== null) {
                if (m.index > lastIdx) {
                  html += replaceVars(unwrapped.slice(lastIdx, m.index));
                }
                html += `<a href="${escapeHtml(m[2].trim())}">${escapeHtml(m[1])}</a>`;
                lastIdx = m.index + m[0].length;
              }
              if (lastIdx < unwrapped.length) {
                html += replaceVars(unwrapped.slice(lastIdx));
              }
              return `<p>${html}</p>`;
            })
            .join('');
  }

  // 若旧模板还带有独立 infoRows（且正文里尚未迁入 info-row 块），自动转换并拼到正文末尾供自由移动
  const hasEmbeddedInfoRow = /data-mail-block=["']info-row["']/i.test(baseHtml);
  if (!hasEmbeddedInfoRow && legacyInfoRows && legacyInfoRows.length > 0) {
    const infoBlocksHtml = legacyInfoRows
      .filter((r) => r.label.trim() && r.value.trim())
      .map((row) => {
        const singleVar = row.value.trim().match(/^\{\{\s*([a-zA-Z0-9_]+)\s*\}\}$/);
        const varKey = singleVar ? singleVar[1] : '';
        const staticText = singleVar ? '' : row.value.trim();
        return `<div data-mail-block="info-row" data-label="${escapeHtml(row.label.trim())}" data-var="${escapeHtml(varKey)}" data-text="${escapeHtml(staticText)}"></div>`;
      })
      .join('');
    baseHtml += infoBlocksHtml;
  }

  return baseHtml;
}

/** 将主题模板字符串转换为单行 TipTap 芯片编辑器 HTML。 */
export function subjectTemplateToEditorHtml(subjectTemplate: string): string {
  const html = escapeHtml(subjectTemplate).replace(
    /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
    '<span data-mail-var="$1">{{$1}}</span>',
  );
  return `<p>${html}</p>`;
}

/** 将单行 TipTap 主题编辑器 HTML 序列化回简洁的主题模板字符串（如 `{{candidateName}}，欢迎你！`）。 */
export function editorHtmlToSubjectTemplate(html: string): string {
  const withVars = html.replace(
    /<span\b[^>]*data-mail-var=["']([a-zA-Z0-9_]+)["'][^>]*>[\s\S]*?<\/span>/gi,
    '{{$1}}',
  );
  return decodeBasicHtmlEntities(withVars.replace(/<[^>]+>/g, ''))
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

export function renderTemplatePreview(
  template: MailTemplateDefinition,
  userValues: Record<string, string | boolean>,
  options?: { subjectOverride?: string; useSampleFallback?: boolean },
): LiveRenderedMail {
  const useSampleFallback = options?.useSampleFallback ?? true;
  let usingPlaceholders = false;
  const resolved: Record<string, string> = Object.create(null) as Record<string, string>;

  const hasAnyUserValue = Object.values(userValues).some((v) =>
    typeof v === 'string' && v.trim().length > 0,
  );

  for (const def of template.variables) {
    const raw = userValues[def.key];
    if (def.kind === MailVariableKind.Boolean) {
      const resolveBoolVal = () => {
        if (typeof raw === 'boolean') {
          return raw;
        }
        if (raw === null || raw === undefined) {
          return def.sample !== 'false';
        }
        return raw !== 'false';
      };
      const boolVal = resolveBoolVal();
      resolved[def.key] = boolVal ? 'true' : 'false';
      continue;
    }

    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (trimmed) {
      resolved[def.key] = def.kind === 'url' ? trySafeHttpUrl(trimmed) : trimmed;
      continue;
    }

    // 必填项或整张表单还完全为空时，使用示例占位值保证开箱即能看到完整版式
    const shouldFallback = useSampleFallback && (def.required || !hasAnyUserValue) && def.sample.trim().length > 0;
    if (shouldFallback) {
      usingPlaceholders = true;
      resolved[def.key] = def.kind === 'url' ? trySafeHttpUrl(def.sample) : def.sample.trim();
    } else {
      resolved[def.key] = '';
    }
  }

  // 保留正式渲染支持的未声明扩展变量，例如 footerNote。
  for (const [key, value] of Object.entries(userValues)) {
    if (value === null || value === undefined || FORBIDDEN_VAR_KEYS.has(key) || Object.hasOwn(resolved, key)) continue;
    const normalized = String(value).replace(/\u0000/g, '').trim();
    if (normalized) resolved[key] = normalized;
  }

  // recruit-result 未通过时自动切沉稳灰横幅
  const effectiveTheme: MailBannerTheme =
    template.code === 'recruit-result' && resolved.passed === 'false'
      ? 'slate'
      : template.bannerTheme;

  const bannerPaint = resolveMailBannerPaint(effectiveTheme);
  const bannerSubtitle = interpolatePlain(template.bannerSubtitle, resolved).trim() || 'LEC STUDIO';
  const bannerSlogan = interpolatePlain(template.bannerSlogan, resolved).trim() || template.name;

  const subject =
    options?.subjectOverride?.trim() ||
    interpolatePlain(template.subjectTemplate, resolved).trim() ||
    template.name;

  let bodyMainHtml = '';
  let bodyPlainText = '';

  const expandedBody = resolveConditionalBlocks(template.bodyTemplate, resolved);
  if (RICH_HTML_BODY_RE.test(expandedBody)) {
    bodyMainHtml = renderSafeRichBodyHtml(expandedBody, {
      readVariable: (key) => readVar(resolved, key),
      interpolateVariables: (text) => interpolateVarsOnly(text, resolved),
      interpolatePlain: (text) => interpolatePlain(text, resolved),
    });
    bodyPlainText = richHtmlToPlainText(bodyMainHtml);
  } else {
    const rawParagraphs = expandedBody
      .split(/\r?\n\s*\r?\n/)
      .map((p) => p.trim())
      .filter(Boolean);

    bodyMainHtml = rawParagraphs
      .map(
        (p, idx) =>
          `<p style="margin:${idx === 0 ? '0 0 18px' : '0 0 16px'};">${interpolateParagraphHtml(p, resolved)}</p>`,
      )
      .join('\n');

    bodyPlainText = rawParagraphs
      .map((p) => interpolatePlain(p, resolved).trim())
      .filter(Boolean)
      .join('\n\n');
  }

  const renderedInfoRows = template.infoRows
    .map((row) => ({
      label: row.label.trim(),
      value: interpolatePlain(row.value, resolved).trim(),
    }))
    .filter((row) => row.label && row.value);

  const infoRowsHtml =
    renderedInfoRows.length > 0
      ? `<div style="margin:22px 0 0;">${renderedInfoRows
          .map(
            (row) =>
              `<p style="margin:0 0 10px;font-size:14.5px;line-height:1.75;color:#1f2329;"><strong style="color:#111827;">【${escapeHtml(row.label)}】</strong>${escapeHtml(row.value).replace(/\r?\n/g, '<br />')}</p>`,
          )
          .join('')}</div>`
      : '';

  const htmlBody = wrapLetterLayout({
    bannerFallbackColor: bannerPaint.fallbackColor,
    bannerGradientCss: bannerPaint.gradientCss,
    bannerSubtitle,
    bannerSlogan,
    bodyHtml: `${bodyMainHtml}${infoRowsHtml}`,
    signature: interpolatePlain(template.signature, resolved).trim() || '乐程软件工作室',
    disclaimer: resolved.footerNote?.trim() || template.disclaimer,
  });

  const textLines = [
    ...(bodyPlainText ? [bodyPlainText] : []),
    ...(renderedInfoRows.length > 0
      ? ['', ...renderedInfoRows.map((row) => `【${row.label}】${row.value}`)]
      : []),
    '',
    interpolatePlain(template.signature, resolved).trim() || '乐程软件工作室',
  ];

  return {
    subject,
    htmlBody,
    textBody: textLines.join('\n'),
    usingPlaceholders,
  };
}

export interface BatchVariableOverrides {
  extra1?: string;
  extra2?: string;
  mappedVars?: Record<string, string>;
  /** 明确区分表头动态映射模式（header）与无表头位置映射模式（positional）。 */
  mappingMode?: BatchMappingMode;
}

/**
 * 统一的模板变量合并规则（供发信预览与服务端实发共用，杜绝预览与实发分叉）：
 * - 收件人姓名自动覆写 `RECIPIENT_NAME_VAR_KEYS` 对应变量；
 * - 优先使用表头动态映射出的 `mappedVars`；
 * - 仅在无表头位置映射模式下才允许按 `def.batchColumn === 'extra1' | 'extra2'` 回退，
 *   防止表头映射模式未包含某列或某行留空时被无关前两列静默串列污染。
 */
export function mergeTemplateVariableValues(
  template: MailTemplateDefinition,
  userValues: Record<string, string | boolean>,
  recipientName: string,
  batchOverrides?: BatchVariableOverrides,
): Record<string, string | boolean> {
  const vars: Record<string, string | boolean> = {};
  const trimmedName = recipientName.trim();
  const hasExplicitMappedVars = Boolean(
    batchOverrides?.mappedVars && Object.keys(batchOverrides.mappedVars).length > 0,
  );
  // 显式标记为表头映射模式，或未传 mappingMode 但提供了非空 mappedVars 时，一律禁用 extra1/extra2 位置回退
  const allowPositionalFallback =
    batchOverrides?.mappingMode !== 'header' &&
    !(batchOverrides?.mappingMode === undefined && hasExplicitMappedVars);

  for (const def of template.variables) {
    if (def.kind === MailVariableKind.Boolean) {
      const mappedRaw = batchOverrides?.mappedVars?.[def.key]?.trim().toLowerCase();
      if (mappedRaw === 'true' || mappedRaw === '是' || mappedRaw === '通过' || mappedRaw === '1') {
        vars[def.key] = true;
        continue;
      }
      if (mappedRaw === 'false' || mappedRaw === '否' || mappedRaw === '未通过' || mappedRaw === '0') {
        vars[def.key] = false;
        continue;
      }
      const raw = userValues[def.key];
      const resolveMergeTemplateVariableValues = () => {
        if (typeof raw === 'boolean') {
          return raw;
        }
        if (raw === undefined) {
          return def.sample !== 'false';
        }
        return raw !== 'false';
      };
      vars[def.key] =
        resolveMergeTemplateVariableValues();
      continue;
    }

    let value = typeof userValues[def.key] === 'string' ? (userValues[def.key] as string).trim() : '';

    if (RECIPIENT_NAME_VAR_KEYS.has(def.key) && trimmedName) {
      value = trimmedName;
    }
    const mappedVal = batchOverrides?.mappedVars?.[def.key]?.trim();
    if (mappedVal) {
      value = mappedVal;
    } else if (allowPositionalFallback) {
      if (def.batchColumn === 'extra1' && batchOverrides?.extra1?.trim()) {
        value = batchOverrides.extra1.trim();
      } else if (def.batchColumn === 'extra2' && batchOverrides?.extra2?.trim()) {
        value = batchOverrides.extra2.trim();
      }
    }

    if (value) {
      vars[def.key] = value;
    }
  }

  return vars;
}

/**
 * 将发信工作台输入值组装为服务端正式发送用的模板变量（绝不混入预览占位符），
 * 与预览侧共用 `mergeTemplateVariableValues` 变量覆盖规则。
 */
export function buildServerVarsForTemplate(
  template: MailTemplateDefinition,
  userValues: Record<string, string | boolean>,
  recipientName: string,
  batchOverrides?: BatchVariableOverrides,
): Record<string, unknown> {
  return mergeTemplateVariableValues(template, userValues, recipientName, batchOverrides);
}

/** 自动扫描模板中用到的所有 {{varKey}} 与 {{#if varKey}} 变量键，供编辑器一键同步声明。 */
export function extractReferencedVariableKeys(
  draft: Pick<
    SaveMailTemplatePayload,
    'bannerSubtitle' | 'bannerSlogan' | 'subjectTemplate' | 'bodyTemplate' | 'infoRows' | 'signature'
  >,
): string[] {
  const sources = [
    draft.bannerSubtitle,
    draft.bannerSlogan,
    draft.subjectTemplate,
    draft.bodyTemplate,
    draft.signature,
    ...draft.infoRows.map((r) => r.value),
  ];
  const keys = new Set<string>();
  const mustacheRegex = /\{\{(?:#if\s+|#unless\s+)?([a-zA-Z0-9_]+)\s*\}\}/g;
  const attrVarRegex = /\bdata-(?:mail-var|var|url-var)=["']([a-zA-Z0-9_]+)["']/g;
  for (const text of sources) {
    let match: RegExpExecArray | null;
    while ((match = mustacheRegex.exec(text)) !== null) {
      keys.add(match[1]);
    }
    while ((match = attrVarRegex.exec(text)) !== null) {
      if (match[1]) keys.add(match[1]);
    }
  }
  return [...keys];
}

export function createBlankTemplateDraft(): SaveMailTemplatePayload {
  return {
    code: '',
    name: '',
    description: '',
    defaultTag: 'lec-orbit-recruit',
    bannerTheme: 'ocean',
    bannerSubtitle: 'LEC STUDIO',
    bannerSlogan: '乐程软件工作室通知',
    subjectTemplate: '{{candidateName}}，来自乐程软件工作室的通知',
    bodyTemplate: [
      '{{candidateName}}，',
      '你好，这里是乐程软件工作室。现向你发送关于 {{topic}} 的相关通知。',
      '如有任何问题，欢迎随时联系我们！',
    ].join('\n\n'),
    infoRows: [
      { label: '安排时间', value: '{{eventTime}}' },
      { label: '地点', value: '{{eventLocation}}' },
    ],
    signature: '乐程软件工作室',
    disclaimer: DEFAULT_DISCLAIMER,
    variables: [
      { key: 'candidateName', label: '收件人姓名', placeholder: '陈同学', sample: '陈同学', required: true },
      { key: 'topic', label: '主题事项', placeholder: '招新宣讲会 / 项目答辩', sample: '秋季招新宣讲会', required: true },
      { key: 'eventTime', label: '安排时间', placeholder: '2026-10-20 19:00', sample: '2026-10-20（周二）19:00', batchColumn: 'extra1' },
      { key: 'eventLocation', label: '地点', placeholder: '明理楼 B305', sample: '明理楼 B305 乐程软件工作室', batchColumn: 'extra2' },
    ],
  };
}

// ── 本地降级存储（仅当线上服务端尚未升级模板 CRUD 接口时自动启用，按 apiOrigin + subject 严格隔离） ──

const LOCAL_TEMPLATES_STORAGE_PREFIX = 'orbit.mail.templates.local.v2';
const LEGACY_LOCAL_TEMPLATES_KEY = 'orbit.mail.templates.local.v1';

interface LocalTemplateStore {
  saved: Record<string, MailTemplateDefinition>;
  deletedCodes: string[];
}

function buildLocalStorageKey(scope?: string): string {
  const safeScope = (scope ?? '').trim();
  return safeScope ? `${LOCAL_TEMPLATES_STORAGE_PREFIX}:${safeScope}` : LOCAL_TEMPLATES_STORAGE_PREFIX;
}

function readLocalStore(scope?: string): LocalTemplateStore {
  if (typeof globalThis.localStorage === 'undefined') {
    return { saved: {}, deletedCodes: [] };
  }
  try {
    const scopedKey = buildLocalStorageKey(scope);
    const raw =
      globalThis.localStorage.getItem(scopedKey) ??
      (scope ? null : globalThis.localStorage.getItem(LEGACY_LOCAL_TEMPLATES_KEY));
    if (!raw) return { saved: {}, deletedCodes: [] };
    const parsed = JSON.parse(raw) as Partial<LocalTemplateStore>;
    return {
      saved: parsed.saved && typeof parsed.saved === 'object' ? parsed.saved : {},
      deletedCodes: Array.isArray(parsed.deletedCodes) ? parsed.deletedCodes : [],
    };
  } catch {
    return { saved: {}, deletedCodes: [] };
  }
}

function writeLocalStore(store: LocalTemplateStore, scope?: string): void {
  if (typeof globalThis.localStorage === 'undefined') return;
  try {
    globalThis.localStorage.setItem(buildLocalStorageKey(scope), JSON.stringify(store));
  } catch {
    // 忽略配额限制
  }
}

export function listLocalDraftTemplates(scope?: string): MailTemplateDefinition[] {
  return Object.values(readLocalStore(scope).saved);
}

export function clearLocalDraftTemplates(scope?: string): void {
  if (typeof globalThis.localStorage === 'undefined') return;
  try {
    globalThis.localStorage.removeItem(buildLocalStorageKey(scope));
  } catch {
    // 忽略受限存储异常
  }
}

export function loadLocalTemplatesFallback(scope?: string): MailTemplateDefinition[] {
  const store = readLocalStore(scope);
  const systemCodes = new Set(SYSTEM_MAIL_TEMPLATES.map((t) => t.code));
  const systemList = SYSTEM_MAIL_TEMPLATES.map((sys) => store.saved[sys.code] ?? sys);
  const customList = Object.values(store.saved).filter(
    (tpl) => !systemCodes.has(tpl.code) && !store.deletedCodes.includes(tpl.code),
  );
  return [...systemList, ...customList];
}

export function saveLocalTemplateFallback(
  code: string,
  payload: SaveMailTemplatePayload,
  scope?: string,
): MailTemplateDefinition {
  const store = readLocalStore(scope);
  const normalizedCode =
    code.trim().toLowerCase() ||
    `tpl-${Math.random().toString(36).slice(2, 8)}`;
  const isSystem = SYSTEM_MAIL_TEMPLATES.some((t) => t.code === normalizedCode);
  const saved = buildMailTemplateDefinition({
    code: normalizedCode,
    name: payload.name.trim(),
    description: (payload.description ?? '').trim(),
    defaultTag: payload.defaultTag?.trim() || 'lec-orbit-recruit',
    bannerTheme: payload.bannerTheme,
    bannerSubtitle: payload.bannerSubtitle.trim() || 'LEC STUDIO',
    bannerSlogan: payload.bannerSlogan.trim() || payload.name.trim(),
    subjectTemplate: payload.subjectTemplate.trim(),
    bodyTemplate: payload.bodyTemplate.trim(),
    infoRows: payload.infoRows.filter((r) => r.label.trim() && r.value.trim()),
    signature: payload.signature.trim() || '乐程软件工作室',
    disclaimer: payload.disclaimer?.trim() || DEFAULT_DISCLAIMER,
    variables: payload.variables,
    isSystem,
    isCustomized: isSystem,
    updatedByName: '本地草稿',
    updatedAt: new Date().toISOString(),
  });
  store.saved[normalizedCode] = saved;
  store.deletedCodes = store.deletedCodes.filter((c) => c !== normalizedCode);
  writeLocalStore(store, scope);
  return saved;
}

export function deleteOrResetLocalTemplateFallback(code: string, scope?: string): 'deleted' | 'reset' {
  const store = readLocalStore(scope);
  const isSystem = SYSTEM_MAIL_TEMPLATES.some((t) => t.code === code);
  delete store.saved[code];
  if (!isSystem && !store.deletedCodes.includes(code)) {
    store.deletedCodes.push(code);
  }
  writeLocalStore(store, scope);
  return isSystem ? 'reset' : 'deleted';
}

/** 单条本地降级草稿成功同步至云端后立即剔除，防止部分失败重试时重复创建已成功项。 */
export function removeLocalDraftTemplate(code: string, scope?: string): void {
  const store = readLocalStore(scope);
  if (code in store.saved) {
    delete store.saved[code];
    writeLocalStore(store, scope);
  }
}
