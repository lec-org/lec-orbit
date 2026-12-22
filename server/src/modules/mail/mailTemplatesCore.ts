import { MailVariableKind } from '../../common/business-enums.js';
import { escapeHtml, renderSafeRichBodyHtml, RICH_HTML_BODY_RE, trySafeHttpUrl } from './mail-rich-body.js';
import { BadRequestException } from '@nestjs/common';
import type {
  MailBannerTheme,
  MailTemplateInfoRowDef,
  MailTemplateVariableDef,
} from './entities/mail-template.entity.js';
import type {
  BuiltinMailTemplateId,
  MailTemplateDescriptor,
  RenderedMailTemplate,
} from './mail.types.js';

export const MAIL_TEMPLATE_IDS: readonly BuiltinMailTemplateId[] = [
  'recruit-offer',
  'recruit-interview',
  'recruit-result',
  'studio-notice',
];

export type MailPresetBannerTheme = 'ocean' | 'cobalt' | 'emerald' | 'slate' | 'amber';

export const MAIL_BANNER_THEMES: Record<
  MailPresetBannerTheme,
  { label: string; css: string; fallbackColor: string }
> = {
  ocean: {
    label: '字节青蓝',
    css: 'linear-gradient(125deg,#18c8c5 0%,#1677ff 56%,#3556d4 100%)',
    fallbackColor: '#1677ff',
  },
  cobalt: {
    label: '深海品牌蓝',
    css: 'linear-gradient(125deg,#1d4ed8 0%,#2563eb 52%,#0284c7 100%)',
    fallbackColor: '#2563eb',
  },
  emerald: {
    label: '通过翡翠绿',
    css: 'linear-gradient(125deg,#059669 0%,#10b981 100%)',
    fallbackColor: '#059669',
  },
  slate: {
    label: '沉稳炭灰',
    css: 'linear-gradient(125deg,#334155 0%,#475569 100%)',
    fallbackColor: '#334155',
  },
  amber: {
    label: '活力暖橙',
    css: 'linear-gradient(125deg,#d97706 0%,#ea580c 100%)',
    fallbackColor: '#d97706',
  },
};

export const HEX_COLOR_RE = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;
export const SAFE_CSS_GRADIENT_RE =
  /^(?:linear|radial)-gradient\(\s*[a-zA-Z0-9#%,.\s()-]+\s*\)$/i;

export function normalizeHex(raw: string): string | null {
  const t = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(t)) return t.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(t)) {
    return `#${t[1]}${t[1]}${t[2]}${t[2]}${t[3]}${t[3]}`.toLowerCase();
  }
  return null;
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** 从合法的 CSS 渐变或色值字符串中提取所有颜色（支持 HEX 与 rgb/rgba），用于推导老邮箱兜底色。 */
export function extractColorsFromExpression(expr: string): string[] {
  const colors: string[] = [];
  const tokenRe =
    /(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})\b|rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)/gi;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(expr)) !== null) {
    if (m[1]) {
      const hex = normalizeHex(m[1]);
      if (hex) colors.push(hex);
    } else if (m[2] && m[3] && m[4]) {
      colors.push(rgbToHex(Number(m[2]), Number(m[3]), Number(m[4])));
    }
  }
  return colors;
}

/** 校验自定义横幅配色表达式是否安全合法（杜绝 CSS/HTML 注入）。 */
export function isValidBannerThemeValue(theme: string): boolean {
  const trimmed = (theme ?? '').trim();
  if (!trimmed || trimmed.length > 256) return false;
  if (Object.prototype.hasOwnProperty.call(MAIL_BANNER_THEMES, trimmed)) return true;
  if (HEX_COLOR_RE.test(trimmed)) return true;

  // 多色 HEX 简写：如 #18c8c5,#1677ff,#3556d4（2~8 色）
  const parts = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2 && parts.length <= 8 && parts.every((p) => HEX_COLOR_RE.test(p))) {
    return true;
  }

  // 标准 CSS linear-gradient(...) / radial-gradient(...)
  if (
    SAFE_CSS_GRADIENT_RE.test(trimmed) &&
    !/url\s*\(|expression\s*\(|[;"'<>\\]/i.test(trimmed)
  ) {
    const colors = extractColorsFromExpression(trimmed);
    return colors.length >= 2;
  }

  return false;
}

/**
 * 解析横幅背景色与老旧邮箱纯色兜底：
 * - 支持预设名、单色 `#RRGGBB`、多色 HEX 逗号列表、以及任意安全的 CSS `linear-gradient(...)` / `radial-gradient(...)`；
 * - 始终返回安全的 `fallbackColor`（用于 HTML `bgcolor` 与 `background-color` 兜底）。
 */
export function resolveMailBannerPaint(theme: string): {
  fallbackColor: string;
  gradientCss?: string;
} {
  const trimmed = (theme ?? '').trim();
  if (Object.prototype.hasOwnProperty.call(MAIL_BANNER_THEMES, trimmed)) {
    const preset = MAIL_BANNER_THEMES[trimmed as MailPresetBannerTheme];
    return { fallbackColor: preset.fallbackColor, gradientCss: preset.css };
  }
  const singleHex = normalizeHex(trimmed);
  if (singleHex) {
    return { fallbackColor: singleHex };
  }

  const parts = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2 && parts.length <= 8 && parts.every((p) => HEX_COLOR_RE.test(p))) {
    const hexes = parts.map((p) => normalizeHex(p)!);
    const stops = hexes.map((hex, i) => `${hex} ${Math.round((i / (hexes.length - 1)) * 100)}%`);
    const mid = hexes[Math.floor(hexes.length / 2)];
    return {
      fallbackColor: mid,
      gradientCss: `linear-gradient(125deg,${stops.join(',')})`,
    };
  }

  if (
    SAFE_CSS_GRADIENT_RE.test(trimmed) &&
    !/url\s*\(|expression\s*\(|[;"'<>\\]/i.test(trimmed)
  ) {
    const colors = extractColorsFromExpression(trimmed);
    if (colors.length >= 2) {
      const mid = colors[Math.floor(colors.length / 2)];
      return {
        fallbackColor: mid,
        gradientCss: trimmed,
      };
    }
  }

  return {
    fallbackColor: MAIL_BANNER_THEMES.ocean.fallbackColor,
    gradientCss: MAIL_BANNER_THEMES.ocean.css,
  };
}

export const DEFAULT_DISCLAIMER =
  '本邮件包含乐程软件工作室（LEC Studio）招新及团队内部通知信息，仅限发送给上述收件人，请妥善保存。如您误收本邮件，请忽略或联系招新负责同学。';

export function assertSafeHttpUrl(url: string, fieldLabel: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BadRequestException(`${fieldLabel}必须是合法的 HTTP(S) 链接`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new BadRequestException(`${fieldLabel}仅允许使用 http 或 https 协议`);
  }
  return trimmed;
}

export const FORBIDDEN_VAR_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function normalizeStringValue(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (Array.isArray(raw)) {
    return raw
      .map((item) => String(item ?? '').replace(/\u0000/g, '').trim())
      .filter(Boolean)
      .join('\n\n');
  }
  if (typeof raw === 'boolean') return raw ? 'true' : 'false';
  return String(raw).replace(/\u0000/g, '').trim();
}

/** 构造完整的模板描述符，自动派生 requiredFields / optionalFields / sampleVars 供前后端兼容复用。 */
export function buildMailTemplateDescriptor(
  base: Omit<MailTemplateDescriptor, 'id' | 'requiredFields' | 'optionalFields' | 'sampleVars'>,
): MailTemplateDescriptor {
  const requiredFields = base.variables.filter((v) => v.required).map((v) => v.key);
  const optionalFields = base.variables.filter((v) => !v.required).map((v) => v.key);
  const sampleVars: Record<string, unknown> = {};
  for (const item of base.variables) {
    if (item.kind === MailVariableKind.Boolean) {
      sampleVars[item.key] = item.sample !== 'false';
    } else {
      sampleVars[item.key] = item.sample;
    }
  }
  // 兼容 studio-notice 旧版调用方按 paragraphs 数组传参的示例
  if (base.code === 'studio-notice') {
    sampleVars.paragraphs = String(sampleVars.body ?? '')
      .split(/\n{2,}/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return {
    ...base,
    id: base.code,
    requiredFields,
    optionalFields,
    sampleVars,
  };
}

/**
 * 4 套系统内置官方模板（声明式定义）：
 * - 参照字节跳动 / 小红书正式 Offer 邮件的克制信函风格：顶部清爽品牌 Banner + 通透正文 + 【关键信息】条目；
 * - 队长可在「模板管理」中直接编辑覆盖它们（随时可一键恢复默认），也可基于它们复制或新建任意自定义模板。
 */
export const SYSTEM_MAIL_TEMPLATES: readonly MailTemplateDescriptor[] = [
  buildMailTemplateDescriptor({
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

  buildMailTemplateDescriptor({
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

  buildMailTemplateDescriptor({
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

  buildMailTemplateDescriptor({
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

export const SYSTEM_TEMPLATE_MAP = new Map<string, MailTemplateDescriptor>(
  SYSTEM_MAIL_TEMPLATES.map((tpl) => [tpl.code, tpl]),
);

export const MAIL_TEMPLATE_DESCRIPTORS: readonly MailTemplateDescriptor[] = SYSTEM_MAIL_TEMPLATES;

export function getSystemMailTemplate(code: string): MailTemplateDescriptor | undefined {
  return SYSTEM_TEMPLATE_MAP.get(code);
}

export function getDefaultTagForTemplate(templateId: string): string {
  return SYSTEM_TEMPLATE_MAP.get(templateId)?.defaultTag ?? 'lec-orbit-recruit';
}

/**
 * 轻量条件块展开：
 * - `{{#if key}}...{{/if}}`：当 key 对应值非空（且非 boolean false）时保留块内容；
 * - `{{#unless key}}...{{/unless}}`：当 key 对应值为空时保留块内容；
 * 从最内层循环展开，支持简单单层嵌套（如 confirmUrl 内嵌套 deadline）。
 */
