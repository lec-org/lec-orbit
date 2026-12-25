import type { MailTemplateDefinition, SaveMailTemplatePayload } from './types';
import { DEFAULT_DISCLAIMER, SYSTEM_MAIL_TEMPLATES, buildMailTemplateDefinition } from './systemTemplates';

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
