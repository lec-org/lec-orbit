import { trySafeHttpUrl } from '../../../server/src/modules/mail/mail-rich-body.js';

const HAS_MAIL_LINK_VAR_RE = /\{\{\s*[a-zA-Z0-9_]+\s*\}\}/;
export const MAIL_VARIABLE_PATTERN = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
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
