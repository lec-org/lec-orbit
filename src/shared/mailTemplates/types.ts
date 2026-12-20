import { MailVariableKind } from '../business-enums';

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
