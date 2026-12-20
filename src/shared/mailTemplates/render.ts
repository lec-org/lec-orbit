import { MailVariableKind } from '../business-enums';
import { escapeHtml, renderSafeRichBodyHtml, RICH_HTML_BODY_RE, trySafeHttpUrl } from '../../../server/src/modules/mail/mail-rich-body.js';
import type { LiveRenderedMail, MailBannerTheme, MailTemplateDefinition, MailTemplateInfoRowDef } from './types';
import { resolveMailBannerPaint } from './banner';
import { DEFAULT_DISCLAIMER } from './systemTemplates';

const MAIL_VARIABLE_PATTERN = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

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
