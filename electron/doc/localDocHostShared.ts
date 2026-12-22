import { DocHostMode } from '../../src/shared/business-enums';

/**
 * Orbit 本地 LecDoc 前端宿主与透明反代服务：
 * - 开发态（ORBIT_DOC_DEV_URL）：直连本地 LecDoc Vite Dev Server（含 HMR WebSocket），改代码实时热更新，无需先发线上。
 * - 打包态只读取已验签挂载，未打包时允许读取本地构建目录。
 * - 所有 /api、/socket.io、/collab（HTTP + WebSocket）透明转发到 https://doc.lecspace.top，
 *   并双向同步与 LecDoc WebContentsView 共享的认证 Cookie，供 SSO、附件读取与 Yjs 实时协同使用。
 */
import { app, nativeTheme, session } from 'electron';

import fs from 'node:fs';

import http from 'node:http';

import https from 'node:https';

import net from 'node:net';

import path from 'node:path';

import type { Duplex } from 'node:stream';

import tls from 'node:tls';

import { getOrbitEndpoints } from '../../src/shared/env';

import { isIntegrityFailure } from '../capsules/capsuleSeed';

import type { CapsuleMount } from '../capsules/capsuleManager';

import { ORBIT_SHARED_PARTITION } from '../auth/authService';

import {
  injectBundledDocBootstrap,
  migrateLegacyDocUrl,
  parseUpstreamWindowConfig,
  type BundledDocPublicConfig,
  type OrbitDocTheme,
} from './docRoute';



export type LocalDocHostMode = `${DocHostMode}`;

export interface LocalDocHostOptions {
  upstreamUrl?: string;
  distDir?: string;
  /** 签名模式可在首个挂载准备前启动回环服务，空档期拒绝静态读取。 */
  capsuleOnly?: boolean;
  getSession?: () => Electron.Session;
  /** 首次入口 HTML 等待线上配置的时间上限，单位毫秒。 */
  initialConfigWaitTimeoutMs?: number;
  /** 上游配置请求的总时限，单位毫秒。 */
  upstreamConfigRequestTimeoutMs?: number;
}

export const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

export function isBackendProxyPath(urlPath: string): boolean {
  return (
    urlPath === '/api' ||
    urlPath.startsWith('/api/') ||
    urlPath.startsWith('/api?') ||
    urlPath === '/socket.io' ||
    urlPath.startsWith('/socket.io/') ||
    urlPath.startsWith('/socket.io?') ||
    urlPath === '/collab' ||
    urlPath.startsWith('/collab/') ||
    urlPath.startsWith('/collab?')
  );
}

export function resolveBundledDocDistDir(customDir?: string): string | null {
  const trimmed = customDir?.trim();
  const resolveCandidates = () => {
    if (trimmed === undefined) {
      return [
        process.env.ORBIT_DOC_DIST_DIR?.trim(),
        process.resourcesPath ? path.join(process.resourcesPath, 'lec-doc-dist') : undefined,
        path.resolve(__dirname, '../../resources/lec-doc-dist'),
        path.resolve(__dirname, '../../../lec-doc/apps/lec-doc/dist'),
      ];
    }
    return [];
  };
  const candidates = resolveCandidates();
  if (trimmed) candidates.push(path.resolve(trimmed));

  for (const dir of candidates) {
    if (!dir) continue;
    try {
      if (fs.statSync(path.join(dir, 'index.html'), { throwIfNoEntry: false })?.isFile()) {
        return dir;
      }
    } catch {
      // 忽略不可访问路径
    }
  }
  return null;
}

export function sanitizeSetCookieForLocalhost(raw: string): string {
  return raw
    .replace(/;\s*domain=[^;]+/gi, '')
    .replace(/;\s*secure\b/gi, '')
    .replace(/;\s*samesite=none/gi, '; SameSite=Lax');
}

export function parseSetCookieForSession(raw: string, upstreamOrigin: string): Electron.CookiesSetDetails | null {
  const parts = raw.split(';').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const eqIdx = parts[0]!.indexOf('=');
  if (eqIdx <= 0) return null;
  const name = parts[0]!.slice(0, eqIdx).trim();
  const value = parts[0]!.slice(eqIdx + 1).trim();
  const details: Electron.CookiesSetDetails = {
    url: upstreamOrigin,
    name,
    value,
    path: '/',
    secure: upstreamOrigin.startsWith('https://'),
  };
  for (const attr of parts.slice(1)) {
    const [kRaw, ...vParts] = attr.split('=');
    const key = kRaw?.trim().toLowerCase();
    const val = vParts.join('=').trim();
    if (key === 'path' && val) details.path = val;
    else if (key === 'httponly') details.httpOnly = true;
    else if (key === 'secure') details.secure = true;
    else if (key === 'max-age') {
      const secs = Number(val);
      if (Number.isFinite(secs)) {
        details.expirationDate = Math.floor(Date.now() / 1000) + secs;
      }
    } else if (key === 'expires') {
      const ts = Date.parse(val);
      if (!Number.isNaN(ts)) {
        details.expirationDate = Math.floor(ts / 1000);
      }
    } else if (key === 'samesite') {
      const lower = val.toLowerCase();
      if (lower === 'strict') details.sameSite = 'strict';
      else if (lower === 'lax') details.sameSite = 'lax';
      else if (lower === 'none') details.sameSite = 'no_restriction';
    }
  }
  return details;
}

export interface CapsuleBinding {
  mount: CapsuleMount;
  retain: () => () => void;
  drained: Set<() => void>;
  paused?: boolean;
  onInvalid?: () => void;
  onServiceFailure?: () => void;
}

// 读取器目前用明确的未列入清单错误区分缺失路由和损坏资源，后者绝不能回退到入口。
export function isUnlistedAsset(error: unknown) {
  return error instanceof Error && error.message === '资源未列入清单';
}

export function isNavigation(req: http.IncomingMessage) {
  const { accept, 'sec-fetch-mode': mode, 'sec-fetch-dest': dest } = req.headers;
  if (mode && mode !== 'navigate') return false;
  if (dest && dest !== 'document') return false;
  return mode === 'navigate' || !!accept?.includes('text/html');
}
