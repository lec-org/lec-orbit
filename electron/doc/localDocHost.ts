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

const MIME_TYPES: Record<string, string> = {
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

function isBackendProxyPath(urlPath: string): boolean {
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

function resolveBundledDocDistDir(customDir?: string): string | null {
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

function sanitizeSetCookieForLocalhost(raw: string): string {
  return raw
    .replace(/;\s*domain=[^;]+/gi, '')
    .replace(/;\s*secure\b/gi, '')
    .replace(/;\s*samesite=none/gi, '; SameSite=Lax');
}

function parseSetCookieForSession(raw: string, upstreamOrigin: string): Electron.CookiesSetDetails | null {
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

interface CapsuleBinding {
  mount: CapsuleMount;
  retain: () => () => void;
  drained: Set<() => void>;
  paused?: boolean;
  onInvalid?: () => void;
  onServiceFailure?: () => void;
}

// 读取器目前用明确的未列入清单错误区分缺失路由和损坏资源，后者绝不能回退到入口。
function isUnlistedAsset(error: unknown) {
  return error instanceof Error && error.message === '资源未列入清单';
}

function isNavigation(req: http.IncomingMessage) {
  const { accept, 'sec-fetch-mode': mode, 'sec-fetch-dest': dest } = req.headers;
  if (mode && mode !== 'navigate') return false;
  if (dest && dest !== 'document') return false;
  return mode === 'navigate' || !!accept?.includes('text/html');
}

export class LocalDocHost {
  private binding?: CapsuleBinding;
  private capsuleMode = false;
  private readonly tunnels = new Set<Duplex>();
  private server: http.Server | null = null;
  private starting?: Promise<{ mode: LocalDocHostMode; origin: string }>;
  private localOrigin: string | null = null;
  private mode: LocalDocHostMode = DocHostMode.Remote;
  private devUrl: URL | null = null;
  private distDir: string | null = null;
  private currentTheme: OrbitDocTheme = 'system';
  private upstreamPublicConfig: Partial<BundledDocPublicConfig> | null = null;
  private cancelUpstreamConfigRequest: (() => void) | null = null;
  private initialConfigReadyPromise: Promise<void> | null = null;
  private finishInitialConfigWait: (() => void) | null = null;
  private readonly upstreamUrl: URL;
  private cookieEpoch = 0;
  private readonly pendingCookieWrites = new Set<Promise<void>>();

  constructor(private readonly options: LocalDocHostOptions = {}) {
    this.capsuleMode = app.isPackaged || !!options.capsuleOnly;
    this.upstreamUrl = new URL(options.upstreamUrl ?? getOrbitEndpoints().docWebUrl);
  }

  /** 同步 Orbit 当前主题偏好，供 bundled HTML 在客户端脚本执行前注入初始主题，消除随机端口冷开闪烁。 */
  setTheme(theme: OrbitDocTheme): void {
    this.currentTheme = theme;
  }

  private getResolvedTheme(): 'light' | 'dark' {
    if (this.currentTheme === 'system') {
      return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    }
    return this.currentTheme;
  }

  getMode(): LocalDocHostMode {
    return this.mode;
  }

  getLocalOrigin(): string | null {
    return this.localOrigin;
  }

  getUpstreamOrigin(): string {
    return this.upstreamUrl.origin;
  }

  /** 将本地托管 URL 还原为规范的线上公开链接（同时将历史 /p/ 路径迁移为新版 /wiki/:id）。 */
  toCanonicalUrl(rawUrl: string): string {
    const url = URL.parse(rawUrl);
    if (!url || (url.origin !== this.localOrigin && url.origin !== this.upstreamUrl.origin)) return rawUrl;
    const canonical = url.origin === this.localOrigin
      ? this.upstreamUrl.origin + url.pathname + url.search + url.hash
      : rawUrl;
    return isBackendProxyPath(url.pathname) ? canonical : migrateLegacyDocUrl(canonical);
  }

  /** 仅映射精确匹配的前端源，后端地址和单点登录链接保持原样。 */
  toLocalUrl(rawUrl: string): string {
    const url = URL.parse(rawUrl);
    if (!url || (url.origin !== this.localOrigin && url.origin !== this.upstreamUrl.origin) ||
        isBackendProxyPath(url.pathname)) return rawUrl;
    if (!this.localOrigin || url.origin === this.localOrigin) return migrateLegacyDocUrl(rawUrl);
    return migrateLegacyDocUrl(this.localOrigin + url.pathname + url.search + url.hash);
  }

  /** 绑定期间不允许覆盖读取器。提供管理器租约时由管理器独占计数。 */
  mountCapsule(mount: CapsuleMount, retain?: () => () => void, onInvalid?: () => void,
    onServiceFailure?: () => void): void {
    if (this.binding || mount.draining || mount.activeRequests || mount.boot.mountId !== mount.mountId) {
      throw new Error('胶囊挂载未排空或标识无效');
    }
    this.capsuleMode = true;
    const retainLocal = () => {
      mount.activeRequests++;
      return () => { mount.activeRequests--; };
    };
    this.binding = { mount, retain: retain ?? retainLocal, drained: new Set(), onInvalid, onServiceFailure };
  }

  /** 关闭视图时立即停止接收静态请求，管理器在视图销毁后再释放挂载租约。 */
  pauseCapsule(mountId: string) {
    if (this.binding?.mount.mountId === mountId) this.binding.paused = true;
  }

  /** 超时保留旧绑定，最后一个响应释放后方可再次挂载。 */
  async unmountCapsule(mountId: string, timeoutMs = 5000): Promise<boolean> {
    const binding = this.binding;
    if (!binding || binding.mount.mountId !== mountId) return true;
    binding.mount.draining = true;
    if (!binding.mount.activeRequests) {
      this.binding = undefined;
      return true;
    }
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        binding.drained.delete(finish);
        resolve(false);
      }, timeoutMs);
      binding.drained.add(finish);
    });
  }

  async start(): Promise<{ mode: LocalDocHostMode; origin: string }> {
    if (this.server && this.localOrigin) return { mode: this.mode, origin: this.localOrigin };
    this.starting ??= this.startServer().finally(() => { this.starting = undefined; });
    return this.starting;
  }

  private async startServer(): Promise<{ mode: LocalDocHostMode; origin: string }> {
    const envDev = !this.capsuleMode && process.env.ORBIT_DOC_DEV_URL?.trim();
    if (envDev) {
      try {
        this.devUrl = new URL(envDev);
        this.mode = DocHostMode.Dev;
      } catch {
        this.devUrl = null;
      }
    }

    if (this.capsuleMode) {
      this.mode = DocHostMode.Bundled;
    } else if (!this.devUrl) {
      this.distDir = resolveBundledDocDistDir(this.options.distDir);
      if (this.distDir) {
        this.mode = DocHostMode.Bundled;
      } else {
        this.mode = DocHostMode.Remote;
        return { mode: DocHostMode.Remote, origin: this.upstreamUrl.origin };
      }
    }

    const server = http.createServer((req, res) => {
      // 必须同步暂停请求流，防止在异步读取 Electron 分区 Cookie 期间丢失小体积 POST JSON body 导致上游挂死
      req.pause();
      void this.handleHttpRequest(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });

    server.on('upgrade', (req, socket, head) => {
      void this.handleUpgrade(req, socket, head).catch(() => socket.destroy());
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });

    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      server.close();
      if (this.capsuleMode) throw new Error('无法建立云文档本地服务');
      this.mode = DocHostMode.Remote;
      return { mode: DocHostMode.Remote, origin: this.upstreamUrl.origin };
    }

    this.server = server;
    this.localOrigin = `http://127.0.0.1:${addr.port}`;
    if (this.mode === DocHostMode.Bundled) {
      this.upstreamPublicConfig = null;
      // 所有入口 HTML 共用一次短等待。超时后先用默认值，原请求继续拉取配置供后续加载使用。
      this.initialConfigReadyPromise = new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          if (this.finishInitialConfigWait === finish) this.finishInitialConfigWait = null;
          resolve();
        };
        const timer = setTimeout(finish, this.options.initialConfigWaitTimeoutMs ?? 800);
        timer.unref?.();
        this.finishInitialConfigWait = finish;
        void this.refreshUpstreamPublicConfig().then(finish, finish);
      });
    }
    console.info(
      `[orbit:doc-host] started in ${this.mode} mode at ${this.localOrigin} -> upstream ${this.upstreamUrl.origin}${this.distDir ? ` (dist: ${this.distDir})` : ''}`,
    );
    return { mode: this.mode, origin: this.localOrigin };
  }

  /** 后台非阻塞同步线上公开 window.CONFIG，避免桌面端与网页版文件大小上限等配置漂移。 */
  private refreshUpstreamPublicConfig(): Promise<void> {
    return new Promise((resolve) => {
      let response: http.IncomingMessage | null = null;
      let cancelled = false;
      const finish = () => {
        clearTimeout(timer);
        if (this.cancelUpstreamConfigRequest === cancel) this.cancelUpstreamConfigRequest = null;
        resolve();
      };
      const cancel = () => {
        cancelled = true;
        finish();
        req.destroy();
        response?.destroy();
      };
      const isHttps = this.upstreamUrl.protocol === 'https:';
      const transport = isHttps ? https : http;
      const req = transport.request(
        {
          protocol: this.upstreamUrl.protocol,
          hostname: this.upstreamUrl.hostname,
          port: this.upstreamUrl.port || (isHttps ? 443 : 80),
          method: 'GET',
          path: '/',
          headers: {
            Accept: 'text/html',
            'Cache-Control': 'no-cache',
          },
        },
        (res) => {
          response = res;
          if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
            cancel();
            return;
          }
          let html = '';
          let bytes = 0;
          const maxBytes = 64 * 1024;
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            bytes += Buffer.byteLength(chunk, 'utf8');
            if (bytes <= maxBytes) {
              html += chunk;
            }
          });
          res.on('end', () => {
            const parsed = parseUpstreamWindowConfig(html);
            if (parsed && !cancelled) {
              this.upstreamPublicConfig = parsed;
            }
            finish();
          });
          res.on('close', finish);
          res.on('error', finish);
        },
      );
      this.cancelUpstreamConfigRequest = cancel;
      const timer = setTimeout(cancel, this.options.upstreamConfigRequestTimeoutMs ?? 5_000);
      timer.unref?.();
      req.once('close', () => {
        // Bun 可能在响应体读取结束前关闭 ClientRequest，此时继续等待响应流。
        if (!response) finish();
      });
      req.on('error', finish);
      req.end();
    });
  }

  stop(): void {
    this.cancelUpstreamConfigRequest?.();
    for (const socket of this.tunnels) socket.destroy();
    this.finishInitialConfigWait?.();
    if (this.server) {
      try {
        this.server.close();
      } catch {
        // 忽略关闭异常
      }
      this.server = null;
    }
  }

  async invalidateSessionCookies(): Promise<void> {
    // 仅等待已交给 Electron 的写入，旧身份的协作隧道立即断开。
    this.cookieEpoch += 1;
    for (const socket of this.tunnels) socket.destroy();
    await Promise.all(this.pendingCookieWrites);
  }

  private getSession(): Electron.Session {
    return this.options.getSession?.() ?? session.fromPartition(ORBIT_SHARED_PARTITION);
  }

  private async buildMergedUpstreamCookie(ses: Electron.Session, incomingCookie?: string): Promise<string | undefined> {
    const cookieMap = new Map<string, string>();
    // 1. 先读取共享会话中线上 doc.lecspace.top 的全部 Cookie（含 HttpOnly authToken）
    try {
      const stored = await ses.cookies.get({ url: this.upstreamUrl.origin });
      for (const c of stored) {
        cookieMap.set(c.name, c.value);
      }
    } catch {
      // 忽略分区 Cookie 读取异常
    }
    // 2. 合并浏览器本次随请求发送的 Cookie
    if (incomingCookie) {
      for (const pair of incomingCookie.split(';')) {
        const idx = pair.indexOf('=');
        if (idx > 0) {
          const name = pair.slice(0, idx).trim();
          const value = pair.slice(idx + 1).trim();
          if (name) cookieMap.set(name, value);
        }
      }
    }
    if (cookieMap.size === 0) return undefined;
    return [...cookieMap.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  private async syncSetCookiesToSession(ses: Electron.Session, setCookies: string[]): Promise<void> {
    try {
      await Promise.all(
        setCookies.map(async (raw) => {
          const parsed = parseSetCookieForSession(raw, this.upstreamUrl.origin);
          if (!parsed) return;
          try {
            await ses.cookies.set(parsed);
          } catch {
            // 忽略单个 Cookie 写回失败
          }
        }),
      );
    } catch {
      // 忽略异常
    }
  }

  /** 在访问共享会话前判定请求来源，不能把来自其他端口的同站请求视为同源。 */
  private acceptsRequest(req: http.IncomingMessage, upgrade: boolean): boolean {
    const local = this.localOrigin;
    const { host, origin, referer, 'sec-fetch-site': site } = req.headers;
    const raw = req.url ?? '';
    if (!local || host !== new URL(local).host || !raw.startsWith('/') || raw.startsWith('//')) return false;
    const names = req.rawHeaders.filter((_, i) => i % 2 === 0).map((key) => key.toLowerCase());
    if (names.filter((key) => key === 'host').length !== 1 || names.filter((key) => key === 'origin').length > 1 ||
        names.filter((key) => key === 'referer').length > 1) return false;
    const url = URL.parse(raw, local);
    if (!url) return false;
    if (url.origin !== local || url.pathname !== raw.split('?')[0]) return false;
    const backend = isBackendProxyPath(raw);
    if (upgrade && (req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket')) return false;
    if (backend && !['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(req.method ?? '')) return false;

    // 仅允许携带授权码与状态的顶层登录回跳，状态真实性仍由上游认证服务核对。
    if (!upgrade && req.method === 'GET' && url.pathname === '/api/auth/lec-sso/callback' &&
        req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document' &&
        url.searchParams.get('code') && url.searchParams.get('state')) {
      const sso = new URL(getOrbitEndpoints().ssoEndpoint).origin;
      const from = referer && URL.parse(referer)?.origin;
      return (origin === undefined || origin === sso || origin === local) &&
        (referer === undefined || from === sso || from === local) && (site === 'same-origin' || site === 'cross-site');
    }
    if (origin !== undefined && origin !== local) return false;
    if (!backend && !upgrade) return true;
    if (site && site !== 'same-origin') return false;
    if (referer && URL.parse(referer)?.origin !== local) return false;
    if (upgrade) return origin === local;
    return origin === local || site === 'same-origin' || !!referer;
  }

  private async serveCapsule(req: http.IncomingMessage, res: http.ServerResponse, raw: string) {
    const binding = this.binding;
    if (!binding || binding.paused || binding.mount.draining) {
      res.writeHead(503).end();
      return;
    }
    const { mount } = binding;
    const release = binding.retain();
    let released = false;
    const finish = () => {
      if (released) return;
      released = true;
      release();
      if (mount.draining && !mount.activeRequests && this.binding === binding) {
        this.binding = undefined;
        for (const notify of binding.drained) notify();
        binding.drained.clear();
      }
    };
    res.once('finish', finish);
    res.once('close', finish);
    res.once('error', finish);

    let name: string;
    try {
      const encoded = raw.split('?')[0]!.slice(1);
      if (/%2f|%5c/i.test(encoded)) throw new Error('资源路径编码无效');
      name = decodeURIComponent(encoded).normalize('NFC');
      if (/[\\\p{Cc}]/u.test(name) || name.split('/').some((part) => part === '.' || part === '..')) {
        throw new Error('资源路径无效');
      }
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (!name) name = 'index.html';
    const navigation = isNavigation(req) && !name.startsWith('assets/') && !path.extname(name);
    try {
      let body: Buffer;
      try {
        body = await mount.reader.read(name);
      } catch (error) {
        if (!navigation || !isUnlistedAsset(error)) throw error;
        name = 'index.html';
        body = await mount.reader.read(name);
      }
      if (name === 'index.html') {
        // 签名种子可离线首开，配置刷新不能阻塞本地入口。
        body = Buffer.from(injectBundledDocBootstrap(body.toString('utf8'), this.upstreamUrl.origin,
          this.currentTheme, this.getResolvedTheme(), this.upstreamPublicConfig, mount.boot));
      }
      if (released || res.destroyed) return;
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[path.extname(name).toLowerCase()] ?? 'application/octet-stream',
        'Content-Length': body.length,
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch (error) {
      if (released || res.destroyed) return;
      const missing = isUnlistedAsset(error);
      if (!missing && isIntegrityFailure(error) && !mount.draining && this.binding === binding) binding.onInvalid?.();
      if (!res.headersSent) res.writeHead(missing ? 404 : 500);
      res.end();
    }
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const reqUrl = req.url || '/';

    if (!this.acceptsRequest(req, false)) {
      res.writeHead(403).end();
      return;
    }
    // 1. 后端接口、Socket.IO 轮询与协同通道一律透明转发到 https://doc.lecspace.top
    if (isBackendProxyPath(reqUrl)) {
      await this.proxyToUpstream(req, res, reqUrl);
      return;
    }

    if (this.capsuleMode) res.setHeader('Cache-Control', 'no-store');
    if (this.capsuleMode || this.mode === DocHostMode.Bundled) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' }).end();
        return;
      }
      if (this.capsuleMode) return this.serveCapsule(req, res, reqUrl);
    }

    // 2. 本地开发态（ORBIT_DOC_DEV_URL）：转发到 Vite Dev Server
    if (this.mode === DocHostMode.Dev && this.devUrl) {
      this.proxyToDevServer(req, res, reqUrl);
      return;
    }

    // 3. 本地打包静态产物态：直接从 distDir 提供文件，SPA 路由回退到 index.html。
    if (this.mode === DocHostMode.Bundled && this.distDir) {
      await this.serveStaticFile(req, res, reqUrl, this.distDir);
      return;
    }

    res.statusCode = 503;
    res.end('LecDoc local host unavailable');
  }

  private async proxyToUpstream(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    reqUrl: string,
  ): Promise<void> {
    const epoch = this.cookieEpoch;
    const binding = this.binding;
    const ses = this.getSession();
    const mergedCookie = await this.buildMergedUpstreamCookie(ses, req.headers.cookie);
    if (res.destroyed) return;
    if (epoch !== this.cookieEpoch) {
      res.destroy();
      return;
    }
    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    delete headers['host'];
    delete headers['connection'];
    delete headers['keep-alive'];
    headers['host'] = this.upstreamUrl.host;
    headers['origin'] = this.upstreamUrl.origin;
    headers['referer'] = `${this.upstreamUrl.origin}/`;
    if (mergedCookie) {
      headers['cookie'] = mergedCookie;
    } else {
      delete headers['cookie'];
    }

    const isHttps = this.upstreamUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const upstreamReq = transport.request(
      {
        protocol: this.upstreamUrl.protocol,
        hostname: this.upstreamUrl.hostname,
        port: this.upstreamUrl.port || (isHttps ? 443 : 80),
        method: req.method,
        path: reqUrl,
        headers,
      },
      (upstreamRes) => {
        if (res.destroyed) {
          upstreamRes.destroy();
          return;
        }
        const status = upstreamRes.statusCode ?? 502;
        // 登录态探测返回 401 是正常的未登录流程，不能掩盖后续的 H2 启动超时。
        if (status === 403 || status >= 500) binding?.onServiceFailure?.();
        const outHeaders: http.OutgoingHttpHeaders = { ...upstreamRes.headers };
        delete outHeaders['transfer-encoding'];

        const rawSetCookie = upstreamRes.headers['set-cookie'];
        if (rawSetCookie && rawSetCookie.length > 0) {
          if (epoch === this.cookieEpoch) {
            const write = this.syncSetCookiesToSession(ses, rawSetCookie);
            this.pendingCookieWrites.add(write);
            void write.then(() => this.pendingCookieWrites.delete(write));
            outHeaders['set-cookie'] = rawSetCookie.map(sanitizeSetCookieForLocalhost);
          } else {
            delete outHeaders['set-cookie'];
          }
        }

        // 重定向回 doc.lecspace.top 前端路由时，自动切回本地托管源并迁移历史 /p/ 路径
        const loc = upstreamRes.headers['location'];
        if (typeof loc === 'string' && this.localOrigin) outHeaders['location'] = this.toLocalUrl(loc);

        res.writeHead(upstreamRes.statusCode || 502, outHeaders);
        upstreamRes.pipe(res);
      },
    );

    upstreamReq.setTimeout(25_000, () => {
      upstreamReq.destroy(new Error('LecDoc 上游接口响应超时'));
    });

    upstreamReq.on('error', (err) => {
      binding?.onServiceFailure?.();
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      }
      res.end(JSON.stringify({ message: `LecDoc 上游代理失败: ${err.message}` }));
    });

    res.on('close', () => {
      if (!res.writableEnded) {
        upstreamReq.destroy();
      }
    });

    req.pipe(upstreamReq);
    req.resume();
  }

  private proxyToDevServer(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    reqUrl: string,
  ): void {
    if (!this.devUrl) {
      res.statusCode = 502;
      res.end('Dev server not configured');
      return;
    }
    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    headers['host'] = this.devUrl.host;
    const devReq = http.request(
      {
        hostname: this.devUrl.hostname,
        port: this.devUrl.port || 80,
        method: req.method,
        path: reqUrl,
        headers,
      },
      (devRes) => {
        res.writeHead(devRes.statusCode || 502, devRes.headers);
        devRes.pipe(res);
      },
    );
    devReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      res.end(`无法连接本地 LecDoc Vite Dev Server (${this.devUrl?.origin}): ${err.message}`);
    });
    req.pipe(devReq);
    req.resume();
  }

  private async serveStaticFile(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    reqUrl: string,
    distDir: string,
  ): Promise<void> {
    const pathname = decodeURIComponent(reqUrl.split('?')[0] || '/');
    const safeRel = pathname.replace(/^\/+/, '');
    const candidate = path.resolve(distDir, safeRel);
    const rootPrefix = distDir.endsWith(path.sep) ? distDir : `${distDir}${path.sep}`;

    let targetFile: string | null = null;
    if (
      (candidate === distDir || candidate.startsWith(rootPrefix)) &&
      fs.existsSync(candidate) &&
      fs.statSync(candidate).isFile()
    ) {
      targetFile = candidate;
    } else {
      // 仅对前端导航回退，避免把缺失的脚本或接口当作页面。
      const ext = path.extname(pathname);
      if (isNavigation(req) && (!ext || ext === '.html')) {
        targetFile = path.join(distDir, 'index.html');
      }
    }

    if (!targetFile || !fs.existsSync(targetFile)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(targetFile).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const isHashedAsset = pathname.startsWith('/assets/');

    if (ext === '.html' && path.basename(targetFile) === 'index.html') {
      await this.initialConfigReadyPromise;
      if (res.writableEnded || res.destroyed) return;
      const rawHtml = fs.readFileSync(targetFile, 'utf8');
      const renderedHtml = injectBundledDocBootstrap(
        rawHtml,
        this.upstreamUrl.origin,
        this.currentTheme,
        this.getResolvedTheme(),
        this.upstreamPublicConfig,
      );
      const body = Buffer.from(renderedHtml, 'utf8');
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': String(body.byteLength),
        'Cache-Control': 'no-cache',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      res.end(body);
      return;
    }

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': isHashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(targetFile).pipe(res);
  }

  private async handleUpgrade(
    req: http.IncomingMessage,
    clientSocket: Duplex,
    head: Buffer,
  ): Promise<void> {
    const reqUrl = req.url || '/';

    if (!this.acceptsRequest(req, true)) {
      clientSocket.destroy();
      return;
    }

    // 1. /collab 与 /socket.io WebSocket 隧道 -> 直连 https://doc.lecspace.top（携带共享会话 Cookie）
    if (isBackendProxyPath(reqUrl)) {
      const epoch = this.cookieEpoch;
      const binding = this.binding;
      const mergedCookie = await this.buildMergedUpstreamCookie(this.getSession(), req.headers.cookie);
      if (clientSocket.destroyed || epoch !== this.cookieEpoch) {
        clientSocket.destroy();
        return;
      }
      const isHttps = this.upstreamUrl.protocol === 'https:';
      const port = Number(this.upstreamUrl.port) || (isHttps ? 443 : 80);

      const upstreamSocket = isHttps
        ? tls.connect({
            host: this.upstreamUrl.hostname,
            port,
            servername: this.upstreamUrl.hostname,
          })
        : net.connect({ host: this.upstreamUrl.hostname, port });

      const lines: string[] = [`${req.method || 'GET'} ${reqUrl} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const key = req.rawHeaders[i]!;
        const val = req.rawHeaders[i + 1] ?? '';
        const lower = key.toLowerCase();
        if (lower === 'host' || lower === 'origin' || lower === 'cookie') continue;
        lines.push(`${key}: ${val}`);
      }
      lines.push(`Host: ${this.upstreamUrl.host}`);
      lines.push(`Origin: ${this.upstreamUrl.origin}`);
      if (mergedCookie) {
        lines.push(`Cookie: ${mergedCookie}`);
      }

      const rawHandshake = `${lines.join('\r\n')}\r\n\r\n`;

      const onError = () => {
        clientSocket.destroy();
        upstreamSocket.destroy();
      };
      this.tunnels.add(clientSocket);
      clientSocket.once('close', () => {
        this.tunnels.delete(clientSocket);
        upstreamSocket.destroy();
      });
      upstreamSocket.once('close', () => clientSocket.destroy());
      upstreamSocket.on('error', () => {
        binding?.onServiceFailure?.();
        onError();
      });
      clientSocket.on('error', onError);

      upstreamSocket.once(isHttps ? 'secureConnect' : 'connect', () => {
        if (clientSocket.destroyed || epoch !== this.cookieEpoch) {
          onError();
          return;
        }
        upstreamSocket.write(rawHandshake);
        if (head.length > 0) upstreamSocket.write(head);
        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);
      });
      return;
    }

    // 2. 本地开发态 Vite HMR WebSocket 隧道
    if (this.mode === DocHostMode.Dev && this.devUrl) {
      const devSocket = net.connect({
        host: this.devUrl.hostname,
        port: Number(this.devUrl.port) || 80,
      });
      const lines: string[] = [`${req.method || 'GET'} ${reqUrl} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const key = req.rawHeaders[i]!;
        const val = req.rawHeaders[i + 1] ?? '';
        if (key.toLowerCase() === 'host') continue;
        lines.push(`${key}: ${val}`);
      }
      lines.push(`Host: ${this.devUrl.host}`);
      const rawHandshake = `${lines.join('\r\n')}\r\n\r\n`;

      const onError = () => {
        clientSocket.destroy();
        devSocket.destroy();
      };
      devSocket.on('error', onError);
      clientSocket.on('error', onError);

      devSocket.once('connect', () => {
        devSocket.write(rawHandshake);
        if (head.length > 0) devSocket.write(head);
        devSocket.pipe(clientSocket);
        clientSocket.pipe(devSocket);
      });
      return;
    }

    clientSocket.destroy();
  }
}
