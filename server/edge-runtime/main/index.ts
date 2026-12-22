/**
 * Orbit FaaS 运行时主路由入口（运行于 supabase/edge-runtime:v1.67.4 Main Worker）：
 * - 监听内网端口 9000，仅接受携带 lec-orbit-server 为每次调用签发的短期上下文令牌的转发请求（Pod 不注入长效内部令牌）；
 * - 凭同一短期令牌向 lec-orbit-server 校验身份并按 appId / versionId 拉取已过审函数包并物化到 /tmp/orbit-fn/；
 * - 通过 EdgeRuntime.userWorkers.create() 为每个函数创建独立 V8 Isolate，强控 64MB 内存与超时熔断；
 * - 零敏感密钥注入 User Worker，所有平台能力均通过 20s/70s 单次上下文 JWT 回连 Orbit 内网桥接。
 */
declare const EdgeRuntime: {
  userWorkers: {
    create: (opts: {
      servicePath: string;
      memoryLimitMb?: number;
      workerTimeoutMs?: number;
      cpuTimeSoftLimitMs?: number;
      cpuTimeHardLimitMs?: number;
      noModuleCache?: boolean;
      envVars?: Array<[string, string]>;
      forceCreate?: boolean;
    }) => Promise<{ fetch: (req: Request) => Promise<Response> }>;
  };
};

interface BundleFileEntry {
  path: string;
  contentBase64: string;
  isBinary: boolean;
}

interface RuntimeInvocationClaims {
  appId: string;
  versionId: string;
  fnName: string;
  requestId: string;
  exp: number;
}

class RuntimeAuthError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'RuntimeAuthError';
    this.status = status;
  }
}

interface RemoteBundlePayload {
  appId: string;
  versionId: string;
  version: string;
  routes: string[];
  timeoutMs: number;
  allowStreaming: boolean;
  sha256: string;
  files: BundleFileEntry[];
}

const CACHE_ROOT = '/var/lib/orbit-fn';
const ORBIT_INTERNAL_URL = (Deno.env.get('ORBIT_INTERNAL_URL') ?? '').replace(/\/+$/, '');
const CTX_SDK_PATH = '/home/deno/main/_orbit_ctx.ts';

const materializeInFlight = new Map<string, Promise<RemoteBundlePayload>>();
const bundleMetaCache = new Map<string, RemoteBundlePayload>();
let cachedCtxSdkSource: string | null = null;

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function isSafeSegment(seg: string): boolean {
  return /^[a-zA-Z0-9._-]{1,80}$/.test(seg) && !seg.includes('..');
}

function isSafeRelPath(rel: string): boolean {
  if (!rel || rel.startsWith('/') || rel.includes('..') || rel.includes('\\') || rel.includes('\0')) {
    return false;
  }
  return rel.split('/').every((s) => s.length > 0 && s !== '.' && s !== '..');
}

function resolveRouteEntryFile(files: BundleFileEntry[], route: string): string | null {
  const candidates = [
    `${route}.ts`,
    `${route}.js`,
    `${route}.mjs`,
    `${route}/index.ts`,
    `${route}/index.js`,
    `${route}/index.mjs`,
  ];
  const set = new Set(files.map((f) => f.path));
  for (const c of candidates) {
    if (set.has(c)) return c;
  }
  return null;
}

async function verifyInvocationToken(token: string): Promise<RuntimeInvocationClaims> {
  if (!token || !ORBIT_INTERNAL_URL) {
    throw new RuntimeAuthError(403, 'Forbidden: invalid invocation token');
  }
  let resp: Response;
  try {
    resp = await fetch(`${ORBIT_INTERNAL_URL}/internal/v1/functions/runtime/verify`, {
      method: 'POST',
      headers: { 'X-Orbit-Fn-Context-Token': token },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new RuntimeAuthError(503, `校验云函数执行上下文失败：${message}`);
  }
  if (resp.status === 401 || resp.status === 403) {
    throw new RuntimeAuthError(403, 'Forbidden: invalid invocation token');
  }
  if (!resp.ok) {
    throw new RuntimeAuthError(502, `校验云函数执行上下文失败（HTTP ${resp.status}）`);
  }
  const claims = (await resp.json().catch(() => null)) as Partial<RuntimeInvocationClaims> | null;
  if (!claims?.appId || !claims.versionId || !claims.fnName || !claims.requestId) {
    throw new RuntimeAuthError(502, '云函数执行上下文响应无效');
  }
  return claims as RuntimeInvocationClaims;
}

async function loadCtxSdkSource(): Promise<string> {
  if (cachedCtxSdkSource !== null) return cachedCtxSdkSource;
  cachedCtxSdkSource = await Deno.readTextFile(CTX_SDK_PATH);
  return cachedCtxSdkSource;
}

/** 从 lec-orbit-server 拉取并物化指定版本的全部函数文件与按路由封装的入口。 */
async function ensureBundleMaterialized(
  appId: string,
  versionId: string,
  runtimeToken: string,
): Promise<RemoteBundlePayload> {
  const cacheKey = `${appId}:${versionId}`;
  const cached = bundleMetaCache.get(cacheKey);
  if (cached) return cached;

  const existing = materializeInFlight.get(cacheKey);
  if (existing) return existing;

  const task = (async () => {
    const resp = await fetch(
      `${ORBIT_INTERNAL_URL}/internal/v1/functions/bundle/${encodeURIComponent(appId)}/${encodeURIComponent(versionId)}`,
      {
        headers: { 'X-Orbit-Fn-Context-Token': runtimeToken },
      },
    );
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`拉取云函数包失败（HTTP ${resp.status}）：${txt.slice(0, 200)}`);
    }
    const bundle = (await resp.json()) as RemoteBundlePayload;
    const baseDir = `${CACHE_ROOT}/${appId}/${versionId}`;
    const ctxSource = await loadCtxSdkSource();

    // 预解码用户函数源码与 .wasm 资产，写入每个路由独立的自包含目录（杜绝 ../ 跨 servicePath 导入报错）
    const decodedFiles = bundle.files
      .filter((f) => isSafeRelPath(f.path))
      .map((f) => ({ path: f.path, bytes: decodeBase64ToBytes(f.contentBase64) }));

    for (const route of bundle.routes) {
      if (!isSafeSegment(route)) continue;
      const entryFile = resolveRouteEntryFile(bundle.files, route);
      if (!entryFile) continue;
      const fnDir = `${baseDir}/fn_${route}`;
      const srcDir = `${fnDir}/src`;
      await Deno.mkdir(srcDir, { recursive: true });
      await Deno.writeTextFile(`${fnDir}/_orbit_ctx.ts`, ctxSource);

      for (const file of decodedFiles) {
        const targetPath = `${srcDir}/${file.path}`;
        const lastSlash = targetPath.lastIndexOf('/');
        if (lastSlash > 0) {
          await Deno.mkdir(targetPath.slice(0, lastSlash), { recursive: true });
        }
        await Deno.writeFile(targetPath, file.bytes);
      }

      const wrapper = [
        // 必须先加载 _orbit_ctx 以封锁全局 fetch/WebSocket，再求值用户模块（防止顶层捕获原生 fetch）。
        `import { serveOrbitFunction } from './_orbit_ctx.ts';`,
        `import * as userMod from './src/${entryFile}';`,
        `const handler = (userMod as Record<string, unknown>).default ?? (userMod as Record<string, unknown>).handler;`,
        `serveOrbitFunction(handler as never);`,
        '',
      ].join('\n');
      await Deno.writeTextFile(`${fnDir}/index.ts`, wrapper);
    }

    bundleMetaCache.set(cacheKey, bundle);
    return bundle;
  })().finally(() => {
    materializeInFlight.delete(cacheKey);
  });

  materializeInFlight.set(cacheKey, task);
  return task;
}

Deno.serve(async (req: Request): Promise<Response> => {
  const url = new URL(req.url);

  // K8s 探针健康检查
  if (url.pathname === '/_internal/health' && req.method === 'GET') {
    return new Response(
      JSON.stringify({ ok: true, runtime: 'supabase-edge-runtime', version: '1.67.4' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }

  // 匹配 POST /invoke/:appId/:versionId/:fnName
  const match = url.pathname.match(/^\/invoke\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (!match || req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Not Found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const appId = decodeURIComponent(match[1]);
  const versionId = decodeURIComponent(match[2]);
  const fnName = decodeURIComponent(match[3]);
  if (!isSafeSegment(appId) || !isSafeSegment(versionId) || !isSafeSegment(fnName)) {
    return new Response(JSON.stringify({ error: 'Invalid invocation path' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // 使用每次调用签发的短期上下文令牌回连服务端校验，运行时不再持有长效内部令牌
  const runtimeToken = req.headers.get('x-orbit-fn-context-token') ?? '';
  if (!runtimeToken) {
    return new Response(JSON.stringify({ error: 'Forbidden: invalid invocation token' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const claims = await verifyInvocationToken(runtimeToken);
    if (claims.appId !== appId || claims.versionId !== versionId || claims.fnName !== fnName) {
      return new Response(JSON.stringify({ error: 'Forbidden: invocation token mismatch' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const bundle = await ensureBundleMaterialized(appId, versionId, runtimeToken);
    if (!bundle.routes.includes(fnName)) {
      return new Response(JSON.stringify({ error: `未声明的云函数路由：${fnName}` }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const servicePath = `${CACHE_ROOT}/${appId}/${versionId}/fn_${fnName}`;
    const timeoutMs = bundle.allowStreaming
      ? Math.min(Math.max(bundle.timeoutMs || 5000, 1000), 60_000)
      : Math.min(Math.max(bundle.timeoutMs || 5000, 500), 15_000);

    const worker = await EdgeRuntime.userWorkers.create({
      servicePath,
      memoryLimitMb: 64,
      workerTimeoutMs: timeoutMs,
      cpuTimeSoftLimitMs: 1500,
      cpuTimeHardLimitMs: Math.min(timeoutMs, 4000),
      noModuleCache: false,
      envVars: [['ORBIT_BRIDGE_URL', ORBIT_INTERNAL_URL]],
    });

    // 直接透传原生 Request 给 User Worker（supabase/edge-runtime 要求保留 streamRid）；
    // 敏感请求头由 _orbit_ctx.ts 包装层在进入用户 handler 前统一脱敏剥离。
    return await worker.fetch(req);
  } catch (err) {
    if (err instanceof RuntimeAuthError) {
      return new Response(JSON.stringify({ error: err.message }), {
        status: err.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const message = err instanceof Error ? err.message : String(err);
    return new Response(JSON.stringify({ error: `云函数执行异常：${message}` }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
});
