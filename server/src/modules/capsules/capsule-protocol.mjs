// @ts-check
// 服务端和独立 Node 发布脚本共用 V1 线协议，禁止对载荷重新编码后验签。
import { isUtf8 } from 'node:buffer';
import { createHash, verify } from 'node:crypto';
import { z } from 'zod';

const MiB = 1024 * 1024;
export const limits = Object.freeze({
  maxCompressedBytes: 32 * MiB,
  maxFileBytes: 32 * MiB,
  maxUncompressedBytes: 128 * MiB,
  maxFileCount: 3000,
  maxDepth: 20,
});

/** @param {Buffer} buf */
export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

const deviceName = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i;

/** @param {string} name */
function validateArchivePath(name) {
  const parts = name.split('/');
  if (parts.length > limits.maxDepth) throw new Error('路径深度超出上限');
  if (parts.includes('..')) throw new Error('检测到不安全的路径穿越条目');
  if (name.startsWith('/') || /^[a-z]:/i.test(name)) throw new Error('压缩包禁止包含绝对路径');
  for (const part of parts) {
    if (!part || /[\p{Cc}\p{Cs}<>:"\\|?*]|[. ]$/u.test(part)) throw new Error('压缩包内包含非法路径');
    if (deviceName.test(part)) throw new Error('路径包含 Windows 保留设备名');
  }
}

/** 逐级登记隐式目录，避免 A/x 与 a/y 或文件和目录同名绕过检查。 */
class ArchivePaths {
  paths = new Map();

  /** @param {string} name */
  add(name) {
    validateArchivePath(name);
    let prefix = '';
    for (const part of name.split('/')) {
      prefix = prefix ? prefix + '/' + part : part;
      const isDir = prefix !== name;
      const key = prefix.normalize('NFC').toLowerCase().toUpperCase().normalize('NFC');
      const previous = this.paths.get(key);
      if (previous && (previous.name !== prefix || !previous.directory || !isDir)) {
        throw new Error('压缩包路径冲突');
      }
      this.paths.set(key, { name: prefix, directory: isDir });
    }
  }
}

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** @param {string} value */
function parseSemVer(value) {
  const match = value.length <= 256 && semver.exec(value);
  if (!match || match[4]?.split('.').some((part) => /^0\d+$/.test(part))) {
    throw new Error('无效的语义化版本号');
  }
  return { core: match.slice(1, 4), pre: match[4]?.split('.') };
}

/**
 * 按 SemVer 排序，忽略构建标记，数字标识不经过浮点数转换。
 * @param {string} left
 * @param {string} right
 */
function compareSemVer(left, right) {
  const a = parseSemVer(left);
  const b = parseSemVer(right);
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return BigInt(a.core[i]) < BigInt(b.core[i]) ? -1 : 1;
  }
  if (!a.pre || !b.pre) return Number(!!b.pre) - Number(!!a.pre);
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === y) continue;
    const numeric = /^\d+$/.test(x);
    if (numeric !== /^\d+$/.test(y)) return numeric ? -1 : 1;
    if (numeric) return BigInt(x) < BigInt(y) ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return Math.sign(a.pre.length - b.pre.length);
}

export const domain = Buffer.from('Orbit Capsule/v1\0', 'utf8');
export const maxEnvelope = 64 * 1024;
export const maxManifest = 2 * 1024 * 1024;
export const digest = z.string().regex(/^[a-f0-9]{64}$/);
const positive = z.number().int().safe().positive();
export const channel = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).refine(value => value !== 'admin');
const version = z.string().min(1).max(256);
const envelopeSchema = z.object({
  keyId: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/),
  algorithm: z.literal('Ed25519'),
  payload: z.string().max(maxEnvelope),
  signature: z.string().length(86),
}).strict();

export const policySchema = z.object({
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

/** @param {Buffer} bytes @returns {unknown} */
function json(bytes) {
  if (!isUtf8(bytes)) throw new Error('内容不是有效的 UTF-8');
  try {
    return JSON.parse(bytes.toString());
  } catch {
    throw new Error('无法解析 JSON');
  }
}

/** @param {string} value */
function decode(value) {
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value) throw new Error('签名信封编码不规范');
  return bytes;
}

/** 先验签原始载荷，绝不以解析后重新序列化的策略替代签名字节。
 * @param {unknown} input
 * @param {ReadonlyMap<string, import('node:crypto').KeyObject>} keys
 * @param {{environment: string, channel: string}} scope
 */
export function verifyCapsulePolicy(input, keys, scope) {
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
  const policy = validatePolicy(json(signed.subarray(domain.length)));
  if (policy.environment !== scope.environment || policy.channel !== scope.channel) throw new Error('策略环境或渠道不匹配');
  return { envelope, policy, payloadSha256: sha256Hex(signed) };
}

/** @param {unknown} input */
export function validatePolicy(input) {
  const result = policySchema.safeParse(input);
  if (!result.success) throw new Error('策略字段格式无效');
  const policy = result.data;
  const { target, policySeq, revokedArtifactIds, minAllowedRevision } = policy;
  if (compareSemVer(target.minOrbitVersion, target.maxOrbitVersion ?? target.minOrbitVersion) > 0) {
    throw new Error('宿主版本区间无效');
  }
  if (target.revision > policySeq) throw new Error('目标修订号超过策略序号');
  if (revokedArtifactIds.includes(target.artifactId)) throw new Error('目标制品已撤销');
  if (target.revision < (minAllowedRevision ?? 1)) throw new Error('目标低于最低允许修订号');
  return policy;
}

/** 清单必须采用发布端确定的字段顺序和紧凑编码，先验原始摘要再解析。
 * @param {Buffer} bytes
 * @param {z.infer<typeof policySchema>['target']} artifact
 * @param {string} expectedChannel
 */
export function verifyFilesManifest(bytes, artifact, expectedChannel) {
  if (bytes.length > maxManifest) throw new Error('文件清单超过 2 MiB');
  if (sha256Hex(bytes) !== artifact.filesSha256) throw new Error('文件清单 SHA256 不匹配');
  const parsed = manifestSchema.safeParse(json(bytes));
  if (!parsed.success) throw new Error('文件清单格式无效');
  const manifest = parsed.data;
  if (manifest.channel !== expectedChannel) throw new Error('文件清单渠道不匹配');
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

/** 部署证明由受保护流水线提供，操作者由服务端独立确定。 */
export const deploymentSchema = z.object({
  rolloutComplete: z.literal(true),
  deploymentName: z.string().regex(/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/),
  imageDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  apiContracts: z.array(positive).min(1),
  gitSha: z.string().regex(/^[a-f0-9]{7,64}$/).optional(),
});
