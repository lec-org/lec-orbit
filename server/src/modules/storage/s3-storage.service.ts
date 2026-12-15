/**
 * 零外部 SDK 依赖的 AWS SigV4 对象存储客户端，直连校园统一 RustFS：
 * - Orbit 公开静态资产（lec-public/orbit/...）：公告插图、工坊 ZIP 构建包与图标；
 * - LecPunch 私有资产（lec-private/punch/...）：卡牌立绘与举报附件图鉴权读写。
 */
import { createHash, createHmac } from 'node:crypto';
import { createReadStream } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';

const STREAM_PUT_TIMEOUT_MS = 600_000;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function deriveSigningKey(secret: string, dateStamp: string, region: string, service: string): Buffer {
  const kDate = hmacSha256(`AWS4${secret}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

function encodeS3Path(rawPath: string): string {
  return rawPath
    .replace(/^\/+/, '')
    .split('/')
    .filter((s) => s.length > 0)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

interface S3TargetConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKey: string;
  secretKey: string;
}

@Injectable()
export class S3StorageService {
  private readonly logger = new Logger(S3StorageService.name);

  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  isConfigured(): boolean {
    return Boolean(this.cfg.s3Endpoint && this.cfg.s3AccessKey && this.cfg.s3SecretKey);
  }

  isPunchPrivateConfigured(): boolean {
    const p = this.cfg.punchStorage;
    return Boolean(p.endpoint && p.bucket && p.accessKey && p.secretKey);
  }

  private getPublicTarget(): S3TargetConfig {
    return {
      endpoint: this.cfg.s3Endpoint,
      bucket: this.cfg.s3Bucket,
      region: this.cfg.s3Region,
      accessKey: this.cfg.s3AccessKey,
      secretKey: this.cfg.s3SecretKey,
    };
  }

  private resolvePublicKey(relKey: string): { cleanRel: string; fullKey: string } {
    const cleanRel = relKey.replace(/^\/+/, '');
    const fullKey =
      this.cfg.s3KeyPrefix && !cleanRel.startsWith(`${this.cfg.s3KeyPrefix}/`)
        ? `${this.cfg.s3KeyPrefix}/${cleanRel}`
        : cleanRel;
    return { cleanRel, fullKey };
  }

  /** 按公开静态桶规范生成对象公开直链（与 putPublicObject 返回规则一致）。 */
  publicUrlFor(relKey: string): string {
    const cleanRel = relKey.replace(/^\/+/, '');
    return `${this.cfg.s3PublicBaseUrl}/${cleanRel}`;
  }

  private buildSignedRequestSpec(
    target: S3TargetConfig,
    method: 'GET' | 'PUT' | 'DELETE',
    fullKey: string,
    opts: { payloadHash: string; contentType?: string; contentLength?: number },
  ): { parsed: URL; targetUrl: string; headers: Record<string, string> } {
    const parsed = new URL(target.endpoint);
    const canonicalUri = `/${encodeS3Path(`${target.bucket}/${fullKey}`)}`;
    const targetUrl = `${parsed.protocol}//${parsed.host}${canonicalUri}`;

    const now = new Date();
    const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = opts.payloadHash;

    const headerPairs: Array<[string, string]> = [];
    if (opts.contentType) {
      headerPairs.push(['content-type', opts.contentType]);
    }
    headerPairs.push(
      ['host', parsed.host],
      ['x-amz-content-sha256', payloadHash],
      ['x-amz-date', amzDate],
    );
    headerPairs.sort((a, b) => a[0].localeCompare(b[0]));

    const canonicalHeaders = headerPairs.map(([k, v]) => `${k}:${v}\n`).join('');
    const signedHeaders = headerPairs.map(([k]) => k).join(';');

    const canonicalRequest = [
      method,
      canonicalUri,
      '',
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const credentialScope = `${dateStamp}/${target.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const signingKey = deriveSigningKey(target.secretKey, dateStamp, target.region, 's3');
    const signature = hmacSha256(signingKey, stringToSign).toString('hex');
    const authHeader =
      `AWS4-HMAC-SHA256 Credential=${target.accessKey}/${credentialScope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const headers: Record<string, string> = {
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: authHeader,
    };
    if (opts.contentType) {
      headers['Content-Type'] = opts.contentType;
    }
    if (opts.contentLength !== undefined) {
      headers['Content-Length'] = String(opts.contentLength);
    }

    return { parsed, targetUrl, headers };
  }

  /** 对任意 RustFS 桶执行 AWS SigV4 签名请求（支持 GET / PUT / DELETE）。 */
  private async signedRequest(
    target: S3TargetConfig,
    method: 'GET' | 'PUT' | 'DELETE',
    fullKey: string,
    opts?: { body?: Buffer; contentType?: string },
  ): Promise<Response> {
    const payloadHash = sha256Hex(opts?.body ?? '');
    const { targetUrl, headers } = this.buildSignedRequestSpec(target, method, fullKey, {
      payloadHash,
      contentType: opts?.contentType,
    });

    return fetch(targetUrl, {
      method,
      headers,
      body: opts?.body ? new Uint8Array(opts.body) : undefined,
      signal: AbortSignal.timeout(120_000),
    });
  }

  /** 上传公开静态对象（公告插图 / 工坊 ZIP 包 / 图标）并返回公开直链 URL。 */
  async putPublicObject(relKey: string, data: Buffer, contentType: string): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error('RustFS 对象存储尚未配置');
    }
    const { cleanRel, fullKey } = this.resolvePublicKey(relKey);

    const resp = await this.signedRequest(
      this.getPublicTarget(),
      'PUT',
      fullKey,
      { body: data, contentType },
    );

    if (!resp.ok) {
      const body = (await resp.text().catch(() => '')).slice(0, 512).trim();
      throw new Error(`上传 RustFS 失败（HTTP ${resp.status}）: ${body}`);
    }

    return this.publicUrlFor(cleanRel);
  }

  /**
   * 从磁盘文件流式上传大对象到公开 RustFS 桶（避免 150–500 MB 大包整块读入内存 OOM）。
   * 调用方在落盘时已完成精确字节统计与 SHA256 计算，此处直接流式 PUT 并声明 Content-Length。
   */
  async putPublicFileStream(
    relKey: string,
    filePath: string,
    sizeBytes: number,
    sha256HexStr: string,
    contentType: string,
    signal?: AbortSignal,
  ): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error('RustFS 对象存储尚未配置');
    }
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
      throw new Error('无效的文件字节大小');
    }
    const normalizedSha = sha256HexStr.trim().toLowerCase();
    if (!SHA256_HEX_RE.test(normalizedSha)) {
      throw new Error('无效的 SHA256 校验值');
    }
    if (signal?.aborted) {
      throw new Error('上传 RustFS 已中止');
    }

    const { cleanRel, fullKey } = this.resolvePublicKey(relKey);
    const { parsed, targetUrl, headers } = this.buildSignedRequestSpec(
      this.getPublicTarget(),
      'PUT',
      fullKey,
      {
        payloadHash: normalizedSha,
        contentType,
        contentLength: sizeBytes,
      },
    );

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let responseReceived = false;
      const transport = parsed.protocol === 'https:' ? https : http;
      const fileStream = createReadStream(filePath);
      let req: http.ClientRequest | undefined;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
        // 统一销毁文件流并在出错时销毁 HTTP 请求，避免文件句柄或底层 socket 泄漏
        if (!fileStream.destroyed) {
          fileStream.destroy();
        }
        if (err && req && !req.destroyed) {
          req.destroy(err);
        }
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      };

      req = transport.request(
        targetUrl,
        {
          method: 'PUT',
          headers,
        },
        (res) => {
          responseReceived = true;
          const status = res.statusCode ?? 0;
          const chunks: Buffer[] = [];
          let collected = 0;
          res.on('data', (chunk: Buffer) => {
            if (status >= 200 && status < 300) return;
            if (collected < 512) {
              const slice = chunk.subarray(0, 512 - collected);
              chunks.push(slice);
              collected += slice.length;
            }
          });
          res.on('error', (err) => finish(err));
          res.on('close', () => {
            if (!res.complete) {
              finish(new Error('RustFS 响应连接意外中断'));
            }
          });
          res.on('end', () => {
            if (status >= 200 && status < 300) {
              finish();
            } else {
              const body = Buffer.concat(chunks).toString('utf8').trim();
              finish(new Error(`上传 RustFS 失败（HTTP ${status}）: ${body}`));
            }
          });
        },
      );

      const onAbort = () => {
        finish(new Error('上传 RustFS 已中止'));
      };

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      req.setTimeout(STREAM_PUT_TIMEOUT_MS, () => {
        finish(new Error('流式上传 RustFS 超时'));
      });

      req.on('error', (err) => {
        finish(err);
      });

      req.on('close', () => {
        if (!settled && !responseReceived) {
          finish(new Error('上传 RustFS 连接异常关闭'));
        }
      });

      fileStream.on('error', (err) => {
        finish(err);
      });

      fileStream.pipe(req);
    });

    return this.publicUrlFor(cleanRel);
  }

  /** 删除公开桶中的过期缓存对象（404 视为成功，容错不抛中断主流程）。 */
  async deletePublicObject(relKey: string): Promise<void> {
    if (!this.isConfigured()) return;
    const trimmed = relKey.trim();
    if (!trimmed) return;
    const { fullKey } = this.resolvePublicKey(trimmed);
    try {
      const resp = await this.signedRequest(this.getPublicTarget(), 'DELETE', fullKey);
      if (!resp.ok && resp.status !== 404) {
        const body = (await resp.text().catch(() => '')).slice(0, 256).trim();
        this.logger.warn(`删除公开 RustFS 对象失败（${fullKey}, HTTP ${resp.status}）: ${body}`);
      } else {
        // 消费或取消 2xx / 404 响应体，避免底层 HTTP 连接池泄漏
        await resp.body?.cancel().catch(() => undefined);
      }
    } catch (error) {
      this.logger.warn(`删除公开 RustFS 对象异常（${fullKey}）`, error);
    }
  }

  /** 从 LecPunch 私有桶读取对象（卡牌立绘 / 举报图片），不存在时返回 null。 */
  async getPunchPrivateObject(
    fullKey: string,
  ): Promise<{ body: Buffer; contentType: string } | null> {
    if (!this.isPunchPrivateConfigured()) {
      return null;
    }
    const resp = await this.signedRequest(this.cfg.punchStorage, 'GET', fullKey);
    if (resp.status === 404) {
      return null;
    }
    if (!resp.ok) {
      const text = (await resp.text().catch(() => '')).slice(0, 256).trim();
      throw new Error(`读取私有 RustFS 对象失败（HTTP ${resp.status}）: ${text}`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    return {
      body: buf,
      contentType: resp.headers.get('content-type') || 'application/octet-stream',
    };
  }

  /** 写入 LecPunch 私有桶对象（举报图片等）。 */
  async putPunchPrivateObject(
    fullKey: string,
    data: Buffer,
    contentType: string,
  ): Promise<void> {
    if (!this.isPunchPrivateConfigured()) {
      throw new Error('LecPunch 私有 RustFS 尚未配置');
    }
    const resp = await this.signedRequest(this.cfg.punchStorage, 'PUT', fullKey, {
      body: data,
      contentType,
    });
    if (!resp.ok) {
      const text = (await resp.text().catch(() => '')).slice(0, 256).trim();
      throw new Error(`上传私有 RustFS 对象失败（HTTP ${resp.status}）: ${text}`);
    }
  }

  /** 删除 LecPunch 私有桶对象（举报图过期清理 / 回滚）。 */
  async deletePunchPrivateObject(fullKey: string): Promise<void> {
    if (!this.isPunchPrivateConfigured()) return;
    await this.signedRequest(this.cfg.punchStorage, 'DELETE', fullKey).catch(() => undefined);
  }
}
