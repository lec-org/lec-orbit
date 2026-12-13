// @ts-check
import { createHmac } from 'node:crypto';
import { channel, digest, sha256Hex } from './capsule-protocol.mjs';

/** @param {string | Buffer} key @param {string} value */
function hmac(key, value) {
  return createHmac('sha256', key).update(value).digest();
}

/**
 * 沿用服务端的 SigV4 签名方式。只生成固定制品路径的请求，读写方分别注入各自的凭据。
 * @param {import('../../config/env.config.js').AppConfig['capsuleStorage'] & {forcePathStyle: true}} cfg
 * @param {{environment: string, channel: string, artifactId: string, type: 'zip' | 'files.json'}} object
 * @param {Buffer} [bytes] 只有受保护的上传任务传入制品内容
 */
export function artifactRequest(cfg, object, bytes) {
  const { endpoint, bucket, region, accessKeyId, secretAccessKey, keyPrefix } = cfg;
  if (!endpoint || !bucket || !region || !accessKeyId || !secretAccessKey || !cfg.forcePathStyle) {
    throw new Error('胶囊存储配置不完整');
  }
  if (!['production', 'staging'].includes(object.environment) || !channel.safeParse(object.channel).success ||
      !digest.safeParse(object.artifactId).success || !['zip', 'files.json'].includes(object.type)) {
    throw new Error('胶囊存储路径无效');
  }
  const url = new URL(endpoint);
  // 延续构建流水线的桶内前缀约定，渠道始终位于 capsules 目录下。
  const prefix = keyPrefix ? keyPrefix.split('/') : [];
  const segments = [bucket, ...prefix, 'capsules', object.environment, object.channel,
    'artifacts', object.artifactId + '.' + object.type];
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== endpoint ||
      segments.some(part => !/^[a-zA-Z0-9._-]+$/.test(part) || part === '.' || part === '..')) {
    throw new Error('胶囊存储端点、桶或前缀无效');
  }
  url.pathname = '/' + segments.join('/');
  const method = bytes ? 'PUT' : 'GET';
  const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = date.slice(0, 8);
  const hash = sha256Hex(bytes ?? Buffer.alloc(0));
  const headers = 'host:' + url.host + '\nx-amz-content-sha256:' + hash + '\nx-amz-date:' + date + '\n';
  const names = 'host;x-amz-content-sha256;x-amz-date';
  const canonical = [method, url.pathname, '', headers, names, hash].join('\n');
  const scope = day + '/' + region + '/s3/aws4_request';
  const input = ['AWS4-HMAC-SHA256', date, scope, sha256Hex(Buffer.from(canonical))].join('\n');
  const key = hmac(hmac(hmac(hmac('AWS4' + secretAccessKey, day), region), 's3'), 'aws4_request');
  const authorization = 'AWS4-HMAC-SHA256 Credential=' + accessKeyId + '/' + scope +
    ', SignedHeaders=' + names + ', Signature=' + hmac(key, input).toString('hex');
  return new Request(url.href, {
    method, redirect: 'error', signal: AbortSignal.timeout(60_000),
    headers: { authorization, 'x-amz-date': date, 'x-amz-content-sha256': hash, 'accept-encoding': 'identity' },
    body: bytes ? new Uint8Array(bytes) : undefined,
  });
}

/**
 * 同时检查声明长度和实际字节，提前退出时取消上游请求。
 * @param {Response} response
 * @param {number} limit
 */
export async function* boundedBody(response, limit) {
  const length = response.headers.get('content-length');
  if (!response.body || (length !== null && (!/^\d+$/.test(length) || Number(length) > limit))) {
    await response.body?.cancel();
    throw new Error('制品长度无效');
  }
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error('制品超过大小上限');
    yield Buffer.from(chunk);
  }
  if (!size || (length !== null && size !== Number(length))) throw new Error('制品内容缺失或被截断');
}
