import { isUtf8 } from 'node:buffer';
import { verify } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { Parser } from 'htmlparser2';
import { z } from 'zod';
import {
  ArchivePaths, CAPSULE_ZIP_LIMITS as limits, extractSecureZipFile, sha256Hex, validateArchivePath,
} from '../archive/secureZipExtractor';
import { compareSemVer } from './capsulePolicy';
import { isCapsuleChannel } from '../../src/shared/capsule';
import type {
  CapsuleArtifact, CapsuleFileManifest, CapsuleScope, TrustedKeyRing, VerifiedCapsulePolicy,
} from './capsuleTypes';

const domain = Buffer.from('Orbit Capsule/v1\0', 'utf8');
const maxEnvelope = 64 * 1024;
const maxManifest = 2 * 1024 * 1024;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const positive = z.number().int().safe().positive();
const channel = z.string().refine(isCapsuleChannel);
const version = z.string().min(1).max(256);
const envelopeSchema = z.object({
  keyId: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/),
  algorithm: z.literal('Ed25519'),
  payload: z.string().max(maxEnvelope),
  signature: z.string().length(86),
}).strict();

const policySchema = z.object({
  schemaVersion: z.literal(1),
  environment: z.enum(['production', 'staging']),
  channel,
  policySeq: positive,
  issuedAt: z.string().datetime(),
  action: z.enum(['publish', 'rollback']),
  mode: z.enum(['background', 'force']),
  target: z.object({
    revision: positive,
    artifactId: digest,
    gitSha: z.string().regex(/^[a-f0-9]{7,64}$/),
    zipBytes: positive.max(limits.maxCompressedBytes),
    filesSha256: digest,
    fileCount: positive.max(limits.maxFileCount),
    uncompressedBytes: positive.max(limits.maxUncompressedBytes),
    minOrbitVersion: version,
    maxOrbitVersion: version.optional(),
    bridgeProtocol: positive,
    apiContract: positive,
  }).strict(),
  revokedArtifactIds: z.array(digest),
  minAllowedRevision: positive.optional(),
  remoteAllowed: z.boolean(),
}).strict();

const manifestSchema = z.object({
  schemaVersion: z.literal(1),
  channel,
  files: z.array(z.object({
    path: z.string(),
    size: z.number().int().nonnegative().max(limits.maxFileBytes),
    sha256: digest,
  }).strict()).min(1).max(limits.maxFileCount),
}).strict();

function json(bytes: Buffer): unknown {
  if (!isUtf8(bytes)) throw new Error('内容不是有效的 UTF-8');
  try {
    return JSON.parse(bytes.toString());
  } catch {
    throw new Error('无法解析 JSON');
  }
}

function decode(value: string): Buffer {
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value) throw new Error('签名信封编码不规范');
  return bytes;
}

/** 先验签原始载荷，绝不以解析后重新序列化的策略替代签名字节。 */
export function verifyCapsulePolicy(
  input: unknown, keys: TrustedKeyRing, scope: CapsuleScope,
): VerifiedCapsulePolicy {
  if (Buffer.isBuffer(input) && input.length > maxEnvelope) throw new Error('策略信封超过 64 KiB');
  const parsed = envelopeSchema.safeParse(Buffer.isBuffer(input) ? json(input) : input);
  if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data)) > maxEnvelope) {
    throw new Error('签名信封或算法无效');
  }
  const envelope = parsed.data;
  const key = keys.get(envelope.keyId);
  if (key?.type !== 'public' || key.asymmetricKeyType !== 'ed25519') throw new Error('未知或无效的验签密钥');
  const signed = decode(envelope.payload);
  const signature = decode(envelope.signature);
  if (signature.length !== 64 || !verify(null, signed, key, signature)) throw new Error('策略签名无效');
  if (!signed.subarray(0, domain.length).equals(domain)) throw new Error('签名协议域不匹配');
  const result = policySchema.safeParse(json(signed.subarray(domain.length)));
  if (!result.success) throw new Error('策略字段格式无效');
  const policy = result.data;
  if (policy.environment !== scope.environment || policy.channel !== scope.channel) throw new Error('策略环境或渠道不匹配');
  const { target, policySeq, revokedArtifactIds, minAllowedRevision } = policy;
  if (compareSemVer(target.minOrbitVersion, target.maxOrbitVersion ?? target.minOrbitVersion) > 0) {
    throw new Error('宿主版本区间无效');
  }
  if (target.revision > policySeq) throw new Error('目标修订号超过策略序号');
  if (revokedArtifactIds.includes(target.artifactId)) throw new Error('目标制品已撤销');
  if (target.revision < (minAllowedRevision ?? 1)) throw new Error('目标低于最低允许修订号');
  return { envelope, policy, payloadSha256: sha256Hex(signed) };
}

/** 清单必须采用发布端确定的字段顺序和紧凑编码，先验原始摘要再解析。 */
export function verifyFilesManifest(
  bytes: Buffer, artifact: CapsuleArtifact, scope: Pick<CapsuleScope, 'channel'>,
): CapsuleFileManifest {
  if (bytes.length > maxManifest) throw new Error('文件清单超过 2 MiB');
  if (sha256Hex(bytes) !== artifact.filesSha256) throw new Error('文件清单 SHA256 不匹配');
  const parsed = manifestSchema.safeParse(json(bytes));
  if (!parsed.success) throw new Error('文件清单格式无效');
  const manifest = parsed.data;
  if (manifest.channel !== scope.channel) throw new Error('文件清单渠道不匹配');
  if (!Buffer.from(JSON.stringify(manifest)).equals(bytes)) throw new Error('文件清单编码不规范');
  if (manifest.files.length !== artifact.fileCount) throw new Error('清单文件数不匹配');
  const paths = new ArchivePaths();
  let previous = Buffer.alloc(0);
  let total = 0;
  for (const file of manifest.files) {
    paths.add(file.path);
    if (file.path !== file.path.normalize('NFC')) throw new Error('清单路径必须使用 NFC 规范');
    if (file.path.split('/').some((part) => part.toLowerCase() === 'index-template.html')) {
      throw new Error('原始制品不允许包含 index-template.html');
    }
    const current = Buffer.from(file.path);
    if (Buffer.compare(previous, current) >= 0) throw new Error('文件清单未按 UTF-8 字节升序排列');
    previous = current;
    total += file.size;
  }
  if (total > limits.maxUncompressedBytes || total !== artifact.uncompressedBytes) throw new Error('清单总字节数不匹配');
  return manifest;
}

/** 将签名制品的限额、摘要和清单绑定到同一次暂存解压，不能跳过单文件验证。 */
export async function extractCapsuleZip(
  zipPath: string, stagingDir: string, artifact: CapsuleArtifact, filesJson: Buffer,
  scope: CapsuleScope, signal?: AbortSignal,
): Promise<CapsuleFileManifest> {
  signal?.throwIfAborted();
  const manifest = verifyFilesManifest(filesJson, artifact, scope);
  await extractSecureZipFile(zipPath, stagingDir, {
    expectedSha256: artifact.artifactId,
    expectedCompressedBytes: artifact.zipBytes,
    expectedFiles: manifest.files,
    signal,
  });
  return manifest;
}

/** 正式种子只接受已签名分支，按协议字段顺序恢复清单字节。 */
export function verifySignedSeed(input: unknown, keys: TrustedKeyRing, scope: CapsuleScope) {
  const seed = z.object({
    schemaVersion: z.literal(1), kind: z.literal('signed'), policy: z.unknown(), filesManifest: z.unknown(),
  }).strict().safeParse(input);
  if (!seed.success) throw new Error('签名种子格式无效');
  const verified = verifyCapsulePolicy(seed.data.policy, keys, scope);
  const parsed = manifestSchema.safeParse(seed.data.filesManifest);
  if (!parsed.success) throw new Error('种子文件清单格式无效');
  const manifest = verifyFilesManifest(Buffer.from(JSON.stringify(parsed.data)), verified.policy.target, scope);
  return { verified, manifest };
}

type Asset = CapsuleFileManifest['files'][number];

/** 每个挂载独占一个读取器。缓存保存已验字节，淘汰后必须重新打开并核验。 */
export class VerifiedAssetReader {
  private readonly files = new Map<string, Asset>();
  private readonly cache = new Map<string, Buffer>();
  private cachedBytes = 0;

  constructor(
    private readonly rootDir: string, manifest: CapsuleFileManifest,
    private readonly cacheLimit = 32 * 1024 * 1024,
  ) {
    if (!Number.isSafeInteger(cacheLimit) || cacheLimit < 0) throw new Error('资源缓存上限无效');
    for (const item of manifest.files) {
      validateArchivePath(item.path);
      this.files.set(item.path, { ...item });
    }
  }

  async read(name: string): Promise<Buffer> {
    const item = this.files.get(name);
    if (!item) throw new Error('资源未列入清单');
    const hit = this.cache.get(name);
    if (hit) {
      this.cache.delete(name);
      this.cache.set(name, hit);
      return hit;
    }
    const data = await this.readVerified(item);
    if (!data.length || data.length > this.cacheLimit || this.cache.has(name)) return data;
    while (this.cachedBytes + data.length > this.cacheLimit) {
      const oldest = this.cache.entries().next().value;
      if (!oldest) break;
      this.cache.delete(oldest[0]);
      this.cachedBytes -= oldest[1].length;
    }
    this.cache.set(name, data);
    this.cachedBytes += data.length;
    return data;
  }

  private async readVerified(item: Asset): Promise<Buffer> {
    let file = this.rootDir;
    for (const part of item.path.split('/')) {
      if (!(await fs.lstat(file)).isDirectory()) throw new Error('资源目录无效或包含符号链接');
      file = path.join(file, part);
    }
    if (!(await fs.lstat(file)).isFile()) throw new Error('资源不是普通文件');
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size !== item.size || item.size > limits.maxFileBytes) throw new Error('资源大小不匹配');
      // 只按已签名的长度分配内存，避免文件在读取期间增长导致无界分配。
      const data = Buffer.allocUnsafe(item.size);
      let offset = 0;
      while (offset < data.length) {
        const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
        if (!bytesRead) throw new Error('资源意外截断');
        offset += bytesRead;
      }
      if ((await handle.stat()).size !== data.length || sha256Hex(data) !== item.sha256) {
        throw new Error('资源大小或 SHA256 不匹配');
      }
      return data;
    } finally {
      await handle.close();
    }
  }
}

function entryResources(html: string, entryMarker?: string): Set<string> {
  if (entryMarker && !html.includes(entryMarker)) throw new Error('入口缺少配置占位符');
  if (/\bwindow\s*(?:\.\s*CONFIG\b|\[\s*["']CONFIG["']\s*\])\s*=(?!=)/u.test(html)) {
    throw new Error('入口已注入 window.CONFIG');
  }
  const resources = new Set<string>();
  new Parser({
    onopentag(tag, attrs) {
      if (tag === 'base' && attrs.href !== undefined && !['', '/', './'].includes(attrs.href.trim())) {
        throw new Error('入口不允许指定其他基地址');
      }
      const script = tag === 'script' && attrs.src !== undefined;
      const rel = (attrs.rel ?? '').toLowerCase().split(/\s+/);
      const preload = rel.includes('preload') && /^(script|style)$/i.test(attrs.as ?? '');
      const link = tag === 'link' && (rel.includes('stylesheet') || rel.includes('modulepreload') || preload);
      if (!script && !link) return;
      const url = (script ? attrs.src : attrs.href)?.trim();
      if (!url || /^(?:[a-z][a-z0-9+.-]*:|\/\/)|[\\\p{Cc}]/iu.test(url)) throw new Error('拒绝远端或非法入口资源地址');
      let name: string;
      try {
        name = decodeURIComponent(url.split(/[?#]/, 1)[0].replace(/^(?:\/|\.\/)/, '')).normalize('NFC');
      } catch {
        throw new Error('入口资源地址编码无效');
      }
      validateArchivePath(name);
      resources.add(name);
    },
  }).end(html);
  return resources;
}

/** 每次挂载重新验证入口及其直接依赖，后续静态请求继续使用本次返回的读取器。 */
export async function verifyDistEntry(rootDir: string, manifest: CapsuleFileManifest,
  { entryMarker, cacheLimit }: { entryMarker?: string; cacheLimit?: number } = {}) {
  const reader = new VerifiedAssetReader(rootDir, manifest, cacheLimit);
  const names = await fs.readdir(rootDir);
  if (names.some((name) => name.toLowerCase() === 'index-template.html')) throw new Error('发现 index-template.html');
  const index = await reader.read('index.html');
  if (!index.length || !isUtf8(index)) throw new Error('缺少非空的 UTF-8 入口');
  for (const name of entryResources(index.toString(), entryMarker)) {
    if (!(await reader.read(name)).length) throw new Error('本地入口资源为空');
  }
  return reader;
}
