/**
 * LecDoc 嵌入式页面路由判定、旧路径迁移与打包态 HTML 引导注入工具：
 * 独立为纯函数模块，便于在无 Electron 运行时环境中做单元测试覆盖。
 */

import type { DocRecentItem } from '../../src/shared/ipc';

export type OrbitDocTheme = 'light' | 'dark' | 'system';

export interface BundledDocPublicConfig {
  ENV: string;
  APP_URL: string;
  CLOUD: boolean;
  FILE_UPLOAD_SIZE_LIMIT: string;
  FILE_IMPORT_SIZE_LIMIT: string;
  DRAWIO_URL: string;
  LEC_SSO_ENABLED: boolean;
  SUBDOMAIN_HOST?: string;
  BILLING_TRIAL_DAYS?: string | number;
  BETA_PUBLIC_SPACES?: boolean;
  POSTHOG_HOST?: string;
  POSTHOG_KEY?: string;
  AI_VECTOR_DRIVER?: string;
}

const WIKI_PAGE_PATH_REGEX = /^\/wiki\/([A-Za-z0-9]{10})\/?$/;
const LEGACY_PAGE_PATH_REGEX = /^\/(?:s\/[^/]+\/)?p\/([^/]+)\/?$/;
const LEGACY_SLUG_ID_REGEX = /^(?:.+-)?([A-Za-z0-9]{10})$/;
const WINDOW_CONFIG_PLACEHOLDER = '<!--window-config-->';

/**
 * 从给定 URL（支持绝对 URL 或路径字符串）提取新版 LecDoc 文档标识：
 * 严格匹配 `WikiPage` 的 10 位字母数字 ID 规则（`/wiki/:pageSlug`），
 * 避免 `/wiki/my-doc`、`/wiki/abc1234567/extra` 等无效路径误阻断上下文清理。
 */
export function docPageSlug(rawUrl: string): string | undefined {
  if (!rawUrl) return;
  let pathname = rawUrl;
  try {
    pathname = new URL(rawUrl).pathname;
  } catch {
    pathname = rawUrl.split(/[?#]/)[0] || '';
  }
  return WIKI_PAGE_PATH_REGEX.exec(pathname)?.[1];
}

export function isDocPageRoute(rawUrl: string): boolean {
  return docPageSlug(rawUrl) !== undefined;
}

/** 旧记录还可能包含首页、登录页及同一文档的旧路径。仅把可定位的文档交给命令面板。 */
export function recentDocPages(items: Iterable<DocRecentItem>, origin: string, query = '', limit = 12): DocRecentItem[] {
  const pages: DocRecentItem[] = [];
  const seen = new Set<string>();
  const q = query.trim().toLowerCase();
  if (limit <= 0) return pages;
  for (const item of items) {
    const url = migrateLegacyDocUrl(item.url);
    const slug = docPageSlug(url);
    if (!slug || seen.has(slug) || URL.parse(url)?.origin !== origin) continue;
    // 同一文档的锚点、查询参数可变，搜索只使用最新一次访问的标题和完整地址。
    seen.add(slug);
    const title = item.title || `文档 ${slug}`;
    if (q && !title.toLowerCase().includes(q) && !url.toLowerCase().includes(q)) continue;
    pages.push({ ...item, url, title });
    if (pages.length >= limit) break;
  }
  return pages;
}

/**
 * 将升级前持久化的旧版 Docmost 文档链接迁移到新版 `/wiki/:pageSlug`：
 * - 支持 `/s/:spaceSlug/p/:title-:id`、`/s/:spaceSlug/p/:id`、`/p/:title-:id`、`/p/:id`；
 * - 完整保留原 `origin`、`search`（query）与 `hash`；
 * - 无法提取合法 10 位文档 ID 或非旧文档路径时原样返回。
 */
export function migrateLegacyDocUrl(rawUrl: string): string {
  if (!rawUrl) return rawUrl;

  try {
    const parsed = new URL(rawUrl);
    const legacyMatch = LEGACY_PAGE_PATH_REGEX.exec(parsed.pathname);
    if (!legacyMatch) return rawUrl;
    const slugMatch = LEGACY_SLUG_ID_REGEX.exec(legacyMatch[1]!);
    if (!slugMatch) return rawUrl;
    parsed.pathname = `/wiki/${slugMatch[1]!}`;
    return parsed.toString();
  } catch {
    // 兼容相对路径字符串（如 "/s/eng/p/arch-dbcuh6B1Se?tab=1#h2"）
    const hashIdx = rawUrl.indexOf('#');
    const withoutHash = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
    const hash = hashIdx >= 0 ? rawUrl.slice(hashIdx) : '';
    const queryIdx = withoutHash.indexOf('?');
    const pathname = queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash;
    const search = queryIdx >= 0 ? withoutHash.slice(queryIdx) : '';

    const legacyMatch = LEGACY_PAGE_PATH_REGEX.exec(pathname);
    if (!legacyMatch) return rawUrl;
    const slugMatch = LEGACY_SLUG_ID_REGEX.exec(legacyMatch[1]!);
    if (!slugMatch) return rawUrl;
    return `/wiki/${slugMatch[1]!}${search}${hash}`;
  }
}

/**
 * 从线上 LecDoc 首页 HTML 中安全解析公开的 `window.CONFIG` JSON：
 * - 仅提取白名单内的公开运行配置（如 FILE_UPLOAD_SIZE_LIMIT、FILE_IMPORT_SIZE_LIMIT、DRAWIO_URL 等）；
 * - 显式排除 COLLAB_URL，确保 Orbit 内置态的协同 WebSocket 继续走 LocalDocHost 本地隧道携带 Cookie。
 */
export function parseUpstreamWindowConfig(
  html: string,
): Partial<BundledDocPublicConfig> | null {
  if (!html) return null;
  const marker = 'window.CONFIG=';
  const startIdx = html.indexOf(marker);
  if (startIdx < 0) return null;

  const jsonStart = html.indexOf('{', startIdx + marker.length);
  if (jsonStart < 0) return null;

  // 括号配对提取 JSON 对象，避免正则贪婪匹配或内部字符串分号截断
  let depth = 0;
  let inString = false;
  let escaped = false;
  let jsonEnd = -1;
  for (let i = jsonStart; i < html.length; i += 1) {
    const ch = html[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        jsonEnd = i + 1;
        break;
      }
    }
  }
  if (jsonEnd < 0) return null;

  try {
    const parsed = JSON.parse(html.slice(jsonStart, jsonEnd));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const raw = parsed as Record<string, unknown>;
    const sanitized: Partial<BundledDocPublicConfig> = {};

    if (typeof raw.APP_URL === 'string' && /^https?:\/\//i.test(raw.APP_URL)) {
      sanitized.APP_URL = raw.APP_URL.replace(/\/+$/, '');
    }
    if (typeof raw.CLOUD === 'boolean') sanitized.CLOUD = raw.CLOUD;
    if (typeof raw.FILE_UPLOAD_SIZE_LIMIT === 'string' && raw.FILE_UPLOAD_SIZE_LIMIT.trim()) {
      sanitized.FILE_UPLOAD_SIZE_LIMIT = raw.FILE_UPLOAD_SIZE_LIMIT.trim();
    }
    if (typeof raw.FILE_IMPORT_SIZE_LIMIT === 'string' && raw.FILE_IMPORT_SIZE_LIMIT.trim()) {
      sanitized.FILE_IMPORT_SIZE_LIMIT = raw.FILE_IMPORT_SIZE_LIMIT.trim();
    }
    if (typeof raw.DRAWIO_URL === 'string' && raw.DRAWIO_URL.trim()) {
      sanitized.DRAWIO_URL = raw.DRAWIO_URL.trim();
    }
    if (typeof raw.SUBDOMAIN_HOST === 'string' && raw.SUBDOMAIN_HOST.trim()) {
      sanitized.SUBDOMAIN_HOST = raw.SUBDOMAIN_HOST.trim();
    }
    if (typeof raw.BILLING_TRIAL_DAYS === 'string' || typeof raw.BILLING_TRIAL_DAYS === 'number') {
      sanitized.BILLING_TRIAL_DAYS = raw.BILLING_TRIAL_DAYS;
    }
    if (typeof raw.BETA_PUBLIC_SPACES === 'boolean') {
      sanitized.BETA_PUBLIC_SPACES = raw.BETA_PUBLIC_SPACES;
    }
    if (typeof raw.LEC_SSO_ENABLED === 'boolean') {
      sanitized.LEC_SSO_ENABLED = raw.LEC_SSO_ENABLED;
    }
    if (typeof raw.POSTHOG_HOST === 'string' && raw.POSTHOG_HOST.trim()) {
      sanitized.POSTHOG_HOST = raw.POSTHOG_HOST.trim();
    }
    if (typeof raw.POSTHOG_KEY === 'string' && raw.POSTHOG_KEY.trim()) {
      sanitized.POSTHOG_KEY = raw.POSTHOG_KEY.trim();
    }
    if (typeof raw.AI_VECTOR_DRIVER === 'string' && raw.AI_VECTOR_DRIVER.trim()) {
      sanitized.AI_VECTOR_DRIVER = raw.AI_VECTOR_DRIVER.trim();
    }

    return Object.keys(sanitized).length > 0 ? sanitized : null;
  } catch {
    return null;
  }
}

/**
 * 生成注入 LecDoc WebContentsView 的主题同步脚本：
 * - 同时写入新版 `@lec-space/ui`（`lec-doc-color-scheme` + `data-color-scheme` + `data-theme` + `colorScheme`）
 *   与旧版 Mantine（`mantine-color-scheme-value` + `data-mantine-color-scheme`）；
 * - 既用于在 bundled `index.html` 的 `<head>` 中同步预执行（首绘前生效），
 *   也保留在运行期作为 `orbit:doc-bridge:themeChanged` 的兜底同步。
 */
export function buildDocThemeSyncScript(
  theme: OrbitDocTheme,
  resolved: 'light' | 'dark',
): string {
  const mantinePref = theme === 'system' ? 'auto' : theme;
  return `(() => {
      try {
        window.localStorage.setItem('lec-doc-color-scheme', ${JSON.stringify(theme)});
        document.documentElement.setAttribute('data-color-scheme', ${JSON.stringify(resolved)});
        document.documentElement.setAttribute('data-theme', ${JSON.stringify(resolved)});
        document.documentElement.style.colorScheme = ${JSON.stringify(resolved)};
        window.localStorage.setItem('mantine-color-scheme-value', ${JSON.stringify(mantinePref)});
        document.documentElement.setAttribute('data-mantine-color-scheme', ${JSON.stringify(resolved)});
        window.dispatchEvent(new StorageEvent('storage', { key: 'lec-doc-color-scheme', newValue: ${JSON.stringify(theme)} }));
        window.dispatchEvent(new StorageEvent('storage', { key: 'mantine-color-scheme-value', newValue: ${JSON.stringify(mantinePref)} }));
      } catch {}
    })();`;
}

/**
 * 为本地打包态（bundled）的 LecDoc `index.html` 注入首绘前主题引导与运行时 `window.CONFIG`：
 * 1. 将同步主题初始化脚本注入 `<head>` 末尾（早于 deferred `<script type="module">` 与首次绘制），
 *    彻底解决 LocalDocHost 每次随机端口启动导致的冷开主题闪烁；
 * 2. 优先复用线上同步到的公开配置（如文件上传/导入大小上限），默认值仅作离线/超时回退，
 *    且始终不注入 `COLLAB_URL`（保持协同走 LocalDocHost 本地 WebSocket 隧道携带 Cookie）。
 */
export function injectBundledDocBootstrap(
  html: string,
  upstreamOrigin: string,
  theme: OrbitDocTheme,
  resolvedTheme: 'light' | 'dark',
  upstreamConfig?: Partial<BundledDocPublicConfig> | null,
  boot?: { attemptId: string; mountId: string },
): string {
  let result = html;

  const themeScript = `<script data-orbit-theme-init="true">${buildDocThemeSyncScript(theme, resolvedTheme).replace(/<\//g, '<\\/')}</script>`;
  if (!result.includes('data-orbit-theme-init="true"')) {
    if (/<\/head>/i.test(result)) {
      result = result.replace(/<\/head>/i, `${themeScript}\n  </head>`);
    } else {
      result = `${themeScript}${result}`;
    }
  }

  if (result.includes(WINDOW_CONFIG_PLACEHOLDER)) {
    const config: BundledDocPublicConfig = {
      ENV: 'production',
      APP_URL: upstreamOrigin,
      CLOUD: false,
      FILE_UPLOAD_SIZE_LIMIT: '50mb',
      FILE_IMPORT_SIZE_LIMIT: '200mb',
      DRAWIO_URL: 'https://embed.diagrams.net',
      LEC_SSO_ENABLED: true,
      ...(upstreamConfig ?? {}),
    };
    // 确保不误带 COLLAB_URL
    delete (config as unknown as Record<string, unknown>).COLLAB_URL;
    const safeJson = JSON.stringify(config).replace(/</g, '\\u003c');
    let bootstrap = '';
    if (boot) {
      // 只传本次启动标识。用替换函数保留 JSON 中的美元符号，避免触发字符串替换语法。
      const ids = JSON.stringify({ attemptId: boot.attemptId, mountId: boot.mountId }).replace(/</g, '\\u003c');
      bootstrap = `window.__ORBIT_CAPSULE_BOOT__=${ids};`;
    }
    result = result.replace(
      WINDOW_CONFIG_PLACEHOLDER,
      () => `<script>window.CONFIG=${safeJson};${bootstrap}</script>`,
    );
  }

  return result;
}
