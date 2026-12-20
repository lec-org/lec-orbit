import { MailVariableKind } from '../business-enums';
import { RECIPIENT_NAME_VAR_KEYS } from '../mailBatchParser';
import type { BatchMappingMode } from '../mailBatchParser';
import type { MailTemplateDefinition, SaveMailTemplatePayload } from './types';
import { DEFAULT_DISCLAIMER } from './systemTemplates';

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
