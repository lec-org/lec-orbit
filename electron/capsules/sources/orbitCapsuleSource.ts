import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { CAPSULE_ZIP_LIMITS } from '../../archive/secureZipExtractor';
import { isCapsuleChannel } from '../../../src/shared/capsule';
import type { CapsuleScope } from '../capsuleTypes';

export const productionOrigin = 'https://orbit.lecspace.top';
type Environment = CapsuleScope['environment'];

export class CapsuleHttpError extends Error {
  constructor(readonly status: number) {
    super(`胶囊请求失败（HTTP ${status}）`);
  }
}

export interface DownloadOptions {
  signal?: AbortSignal;
  /** 累计写入文件的实际字节数。 */
  onProgress?: (bytes: number) => void;
}

export interface CapsuleSource extends Readonly<CapsuleScope> {
  fetchPolicy(etag?: string, signal?: AbortSignal): Promise<
    { notModified: true } | { notModified: false; bytes: Buffer; etag: string | null }
  >;
  fetchFilesManifest(artifactId: string, signal?: AbortSignal): Promise<Buffer>;
  downloadZip(artifactId: string, destPartPath: string, opts: DownloadOptions): Promise<{
    bytes: number; sha256: string;
  }>;
}

interface SourceConfig extends CapsuleScope {
  /** 仅预发可由宿主注入受信任的 HTTPS 源，禁止从策略或页面读取。 */
  origin?: string;
}

function artifactPath(id: string) {
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new Error('制品摘要无效');
  return 'artifacts/' + id;
}

/** 逐块统计解码后的实际大小，不依赖服务端声明的长度。 */
async function consume(response: Response, limit: number, signal: AbortSignal,
  write: (chunk: Uint8Array, total: number) => Promise<void> | void) {
  if (!response.body) throw new Error('胶囊响应缺少正文');
  const reader = response.body.getReader();
  let total = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return total;
      total += value.byteLength;
      if (total > limit) throw new Error('胶囊响应超过字节上限');
      await write(value, total);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function collect(response: Response, limit: number, signal: AbortSignal) {
  const chunks: Buffer[] = [];
  const size = await consume(response, limit, signal, (chunk) => { chunks.push(Buffer.from(chunk)); });
  return Buffer.concat(chunks, size);
}

function deadline(signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(120_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** 生产和预发使用同一组只读路由，测试传输在 fetch 边界替换。 */
export class OrbitCapsuleSource implements CapsuleSource {
  readonly environment: Environment;
  readonly channel: string;
  readonly base: string;

  constructor({ environment, channel, origin }: SourceConfig) {
    if (!isCapsuleChannel(channel)) throw new Error('胶囊渠道无效');
    this.environment = environment;
    this.channel = channel;
    if (environment === 'production') {
      if (origin !== undefined) throw new Error('生产分发源禁止覆写');
      origin = productionOrigin;
    } else if (environment !== 'staging') {
      throw new Error('未知的胶囊环境');
    }
    const url = origin && URL.parse(origin);
    if (!url || url.protocol !== 'https:' || (origin !== url.origin && origin !== url.origin + '/')) {
      throw new Error('胶囊分发源必须是受信任的 HTTPS 基址');
    }
    this.base = url.origin + '/api/capsules/v1/' + channel;
  }

  private async request(endpoint: string, signal: AbortSignal, etag?: string) {
    const response = await fetch(this.base + '/' + endpoint, {
      credentials: 'omit', redirect: 'manual', signal, cache: 'no-store',
      headers: etag ? { 'If-None-Match': etag } : {},
    });
    if (response.status === 200) return response;
    if (response.status === 304 && etag && endpoint === 'policy.json') {
      const returned = response.headers.get('etag');
      if (returned === null || returned === etag) return response;
    }
    await response.body?.cancel().catch(() => {});
    // 即使同源也不能跳出三个固定端点。
    if (response.status >= 300 && response.status < 400) throw new Error('拒绝胶囊重定向或异常缓存响应');
    throw new CapsuleHttpError(response.status);
  }

  async fetchPolicy(etag?: string, signal?: AbortSignal) {
    const limited = deadline(signal);
    const response = await this.request('policy.json', limited, etag);
    if (response.status === 304) return { notModified: true } as const;
    const bytes = await collect(response, 64 * 1024, limited);
    return { notModified: false, bytes, etag: response.headers.get('etag') } as const;
  }

  async fetchFilesManifest(id: string, signal?: AbortSignal) {
    const limited = deadline(signal);
    const response = await this.request(artifactPath(id) + '.files.json', limited);
    return collect(response, 2 * 1024 * 1024, limited);
  }

  async downloadZip(id: string, destPartPath: string, opts: DownloadOptions = {}) {
    const endpoint = artifactPath(id) + '.zip';
    const signal = deadline(opts.signal);
    signal.throwIfAborted();
    const file = await fs.open(destPartPath, 'wx', 0o600);
    try {
      try {
        const response = await this.request(endpoint, signal);
        const hash = createHash('sha256');
        const bytes = await consume(response, CAPSULE_ZIP_LIMITS.maxCompressedBytes, signal, async (chunk, total) => {
          await file.writeFile(chunk, { signal });
          hash.update(chunk);
          opts.onProgress?.(total);
        });
        return { bytes, sha256: hash.digest('hex') };
      } finally {
        await file.close();
      }
    } catch (error) {
      await fs.rm(destPartPath, { force: true });
      throw error;
    }
  }
}
