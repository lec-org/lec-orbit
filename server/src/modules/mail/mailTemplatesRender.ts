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
import { resolveMailBannerPaint, DEFAULT_DISCLAIMER, assertSafeHttpUrl, FORBIDDEN_VAR_KEYS, normalizeStringValue, SYSTEM_TEMPLATE_MAP } from './mailTemplatesCore.js';

export function readVar(values: Record<string, string>, key: string): string {
  if (FORBIDDEN_VAR_KEYS.has(key)) return '';
  return Object.prototype.hasOwnProperty.call(values, key)
    ? (values[key] ?? '').replace(/\u0000/g, '')
    : '';
}

export function resolveConditionalBlocks(
  template: string,
  values: Record<string, string>,
): string {
  let output = template;
  // 使用负向前瞻从最内层向最外层展开，防止嵌套 {{#if}} 跨块错配
  const ifRegex = /\{\{#if\s+([a-zA-Z0-9_]+)\}\}((?:(?!\{\{#(?:if|unless)\b)[\s\S])*?)\{\{\/if\}\}/g;
  const unlessRegex = /\{\{#unless\s+([a-zA-Z0-9_]+)\}\}((?:(?!\{\{#(?:if|unless)\b)[\s\S])*?)\{\{\/unless\}\}/g;

  for (let pass = 0; pass < 4; pass += 1) {
    let changed = false;
    const nextIf = output.replace(ifRegex, (_match, key: string, inner: string) => {
      changed = true;
      const val = readVar(values, key).trim();
      return val && val !== 'false' ? inner : '';
    });
    const nextUnless = nextIf.replace(unlessRegex, (_match, key: string, inner: string) => {
      changed = true;
      const val = readVar(values, key).trim();
      return !val || val === 'false' ? inner : '';
    });
    output = nextUnless;
    if (!changed) break;
  }
  return output;
}

export function interpolateVarsOnly(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => readVar(values, key));
}

export function interpolatePlain(template: string, values: Record<string, string>): string {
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

export function interpolateParagraphHtml(paragraph: string, values: Record<string, string>): string {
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

export function wrapLetterLayout(params: {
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
 * 基于任意声明式模板定义（系统预设或队长自定义）执行严格变量校验与双格式渲染。
 */
export function decodeBasicHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

export function richHtmlToPlainText(renderedHtml: string): string {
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

export function renderDynamicMailTemplate(
  template: MailTemplateDescriptor,
  rawVars: Record<string, unknown>,
  subjectOverride?: string,
): RenderedMailTemplate {
  const inputVars: Record<string, unknown> = { ...(rawVars ?? {}) };

  // 向后兼容 studio-notice 旧版按 paragraphs: string[] 传参
  if (
    template.code === 'studio-notice' &&
    !inputVars.body &&
    Array.isArray(inputVars.paragraphs)
  ) {
    inputVars.body = normalizeStringValue(inputVars.paragraphs);
  }

  // 使用无原型对象存储变量值，杜绝 {{constructor}} / {{#if toString}} / __proto__ 污染
  const values: Record<string, string> = Object.create(null) as Record<string, string>;
  const normalizedVars: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

  for (const def of template.variables) {
    if (FORBIDDEN_VAR_KEYS.has(def.key)) continue;
    const raw = Object.prototype.hasOwnProperty.call(inputVars, def.key) ? inputVars[def.key] : undefined;
    if (def.kind === MailVariableKind.Boolean) {
      const resolveBoolVal = () => {
        if (typeof raw === 'boolean') {
          return raw;
        }
        if (raw === undefined || raw === null) {
          return def.sample !== 'false';
        }
        return String(raw).toLowerCase() !== 'false';
      };
      const boolVal = resolveBoolVal();
      values[def.key] = boolVal ? 'true' : 'false';
      normalizedVars[def.key] = boolVal;
      continue;
    }

    const strVal = normalizeStringValue(raw);
    if (def.required && !strVal) {
      throw new BadRequestException(`缺少必填参数：${def.label}（${def.key}）`);
    }
    if (def.kind === 'url' && strVal) {
      const safe = assertSafeHttpUrl(strVal, def.label);
      values[def.key] = safe;
      normalizedVars[def.key] = safe;
    } else {
      values[def.key] = strVal;
      if (strVal) {
        normalizedVars[def.key] = strVal;
      }
    }
  }

  // 同时保留用户传入但未在变量表声明的额外键值（只转字符串并过滤原型链保留字与 NUL 字节，防止 jsonb 写入异常）
  for (const [k, v] of Object.entries(inputVars)) {
    if (FORBIDDEN_VAR_KEYS.has(k)) continue;
    if (Object.prototype.hasOwnProperty.call(values, k)) continue;
    if (v === null || v === undefined) continue;
    const strVal = normalizeStringValue(v);
    if (strVal) {
      values[k] = strVal;
      normalizedVars[k] = strVal;
    }
  }

  // recruit-result 未通过时自动切沉稳灰主题，保持克制尊重
  const effectiveTheme: MailBannerTheme =
    template.code === 'recruit-result' && normalizedVars.passed === false
      ? 'slate'
      : template.bannerTheme;

  const bannerPaint = resolveMailBannerPaint(effectiveTheme);
  const bannerSubtitle = interpolatePlain(template.bannerSubtitle, values).trim() || 'LEC STUDIO';
  const bannerSlogan = interpolatePlain(template.bannerSlogan, values).trim() || template.name;

  const subject =
    subjectOverride?.trim() || interpolatePlain(template.subjectTemplate, values).trim() || template.name;

  let bodyMainHtml = '';
  let bodyPlainText = '';

  const expandedBody = resolveConditionalBlocks(template.bodyTemplate, values);
  if (RICH_HTML_BODY_RE.test(expandedBody)) {
    bodyMainHtml = renderSafeRichBodyHtml(expandedBody, {
      readVariable: (key) => readVar(values, key),
      interpolateVariables: (text) => interpolateVarsOnly(text, values),
      interpolatePlain: (text) => interpolatePlain(text, values),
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
          `<p style="margin:${idx === 0 ? '0 0 18px' : '0 0 16px'};">${interpolateParagraphHtml(p, values)}</p>`,
      )
      .join('\n');

    bodyPlainText = rawParagraphs
      .map((p) => interpolatePlain(p, values).trim())
      .filter(Boolean)
      .join('\n\n');
  }

  // 渲染【关键信息】行（插值后值为空自动跳过）
  const renderedInfoRows = template.infoRows
    .map((row) => ({
      label: row.label.trim(),
      value: interpolatePlain(row.value, values).trim(),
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

  const disclaimerOverride = values.footerNote?.trim() || template.disclaimer;
  const htmlBody = wrapLetterLayout({
    bannerFallbackColor: bannerPaint.fallbackColor,
    bannerGradientCss: bannerPaint.gradientCss,
    bannerSubtitle,
    bannerSlogan,
    bodyHtml: `${bodyMainHtml}${infoRowsHtml}`,
    signature: interpolatePlain(template.signature, values).trim() || '乐程软件工作室',
    disclaimer: disclaimerOverride,
  });

  const textLines = [
    ...(bodyPlainText ? [bodyPlainText] : []),
    ...(renderedInfoRows.length > 0
      ? ['', ...renderedInfoRows.map((row) => `【${row.label}】${row.value}`)]
      : []),
    '',
    interpolatePlain(template.signature, values).trim() || '乐程软件工作室',
  ];

  return {
    templateId: template.code,
    subject,
    htmlBody,
    textBody: textLines.join('\n'),
    normalizedVars,
  };
}

/**
 * 兼容既有调用的同步渲染入口（查找系统内置模板并调用统一渲染引擎）。
 */
export function renderMailTemplate(
  templateId: string,
  rawVars: Record<string, unknown>,
  subjectOverride?: string,
): RenderedMailTemplate {
  const tpl = SYSTEM_TEMPLATE_MAP.get(templateId);
  if (!tpl) {
    throw new BadRequestException(`不支持的邮件模板：${templateId}`);
  }
  return renderDynamicMailTemplate(tpl, rawVars, subjectOverride);
}
