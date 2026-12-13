import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import yauzl from 'yauzl';
import {
  channel, deploymentSchema, digest, domain, limits, maxEnvelope, maxManifest,
  sha256Hex, validatePolicy, verifyCapsulePolicy, verifyFilesManifest,
} from '../../src/modules/capsules/capsule-protocol.mjs';
import { artifactRequest, boundedBody } from '../../src/modules/capsules/capsule-s3.mjs';

export { verifyCapsulePolicy };

class ReleaseError extends Error {}
function check(ok, message) {
  if (!ok) throw new ReleaseError(message);
}

const json = value => Buffer.from(JSON.stringify(value));
const productionOrigin = 'https://orbit.lecspace.top';

/** 私钥仅在签名任务内使用。原始 JSON 字节可以包含空白，签名时不得重排。 */
export function signCapsulePolicy(policy, keyId, privateKey) {
  check(privateKey?.type === 'private' && privateKey.asymmetricKeyType === 'ed25519' &&
    /^[A-Za-z0-9._-]{1,128}$/.test(keyId), '签名密钥无效');
  const bytes = Buffer.isBuffer(policy) ? policy : json(policy);
  validatePolicy(JSON.parse(bytes.toString()));
  const signed = Buffer.concat([domain, bytes]);
  const envelope = {
    keyId, algorithm: 'Ed25519', payload: signed.toString('base64url'),
    signature: sign(null, signed, privateKey).toString('base64url'),
  };
  check(json(envelope).length <= maxEnvelope, '策略信封超过 64 KiB');
  return envelope;
}

/** 逐文件核对本地构建，防止清单和 ZIP 分别自洽却来自不同构建。 */
async function verifyArchive(zip, filesJson, target, name) {
  check(zip.length === target.zipBytes && sha256Hex(zip) === target.artifactId, '压缩包与构建摘要不符');
  const { files } = verifyFilesManifest(filesJson, target, name);
  check(files.some(file => file.path === 'index.html' && file.size > 0), '缺少非空入口');
  const archive = await yauzl.fromBufferPromise(zip, { strictFileNames: true });
  try {
    let i = 0;
    for await (const entry of archive.eachEntry()) {
      const file = files[i++];
      const kind = (entry.externalFileAttributes >>> 16) & 0xf000;
      check(file && entry.fileName === file.path && entry.uncompressedSize === file.size &&
        !entry.isEncrypted() && (!kind || kind === 0x8000), '压缩包条目与清单不符');
      const local = await archive.readLocalFileHeaderPromise(entry);
      check(local.fileName.equals(Buffer.from(file.path)) && local.compressionMethod === entry.compressionMethod,
        '压缩包本地头与目录不符');
      const hash = createHash('sha256');
      let size = 0;
      for await (const chunk of await archive.openReadStreamPromise(entry)) {
        size += chunk.length;
        check(size <= file.size, '解压大小超过清单声明');
        hash.update(chunk);
      }
      check(size === file.size && hash.digest('hex') === file.sha256, '压缩包文件摘要不符');
    }
    check(i === files.length, '压缩包缺少清单文件');
  } finally {
    archive.close();
  }
}

function readBuild(dir) {
  const summary = JSON.parse(readFileSync(join(dir, 'build-summary.json'), 'utf8'));
  check(digest.safeParse(summary.artifactId).success, '构建制品标识无效');
  const path = join(dir, summary.artifactId);
  check(statSync(path + '.zip').size <= limits.maxCompressedBytes &&
    statSync(path + '.files.json').size <= maxManifest, '构建制品超过上限');
  return { summary, zip: readFileSync(path + '.zip'), filesJson: readFileSync(path + '.files.json') };
}

/** 分页读取同一渠道的已提交记录。页间插入造成重复序号时同样停止，不重签。 */
async function readHistory(admin, plan, id) {
  let previous;
  let next = plan.expectedSeq;
  for (let offset = 0; ; offset += 50) {
    const page = await admin('?limit=50&offset=' + offset);
    check(Array.isArray(page) && page.length <= 50, '发布历史响应无效');
    for (const row of page) {
      const verified = verifyCapsulePolicy(Buffer.from(row.signedPolicy), plan.publicKeys, plan);
      const { policy, payloadSha256 } = verified;
      check(row.channel === plan.channel && row.environment === plan.environment &&
        row.policySeq === next && policy.policySeq === next && row.payloadSha256 === payloadSha256,
        '历史签名、作用域或预期序号不符，请重新核对');
      previous ??= policy;
      if (policy.action === 'publish' && policy.target.artifactId === id) {
        return { previous, known: policy.target };
      }
      next--;
    }
    if (!next) return { previous };
    check(page.length === 50, '历史策略缺失或前序号不匹配');
  }
}

async function readBytes(response, limit) {
  check(response.status === 200, '制品回读失败');
  return buffer(boundedBody(response, limit));
}

/** 对象存储只存不可变制品，逐个核对已有对象。所有策略写入均走管理接口。 */
async function prepareArtifacts(plan, target, storage, send) {
  const contents = {};
  for (const [type, limit, hash, local] of [
    ['zip', target.zipBytes, target.artifactId, plan.build?.zip],
    ['files.json', maxManifest, target.filesSha256, plan.build?.filesJson],
  ]) {
    const object = { environment: plan.environment, channel: plan.channel, artifactId: target.artifactId, type };
    const request = bytes => send(artifactRequest(storage, object, bytes));
    let response = await request();
    if (response.status === 404 && local) {
      await response.body?.cancel();
      const uploaded = await request(local);
      check(uploaded.ok, '制品上传失败');
      await uploaded.body?.cancel();
      response = await request();
    }
    const stored = await readBytes(response, limit);
    check(sha256Hex(stored) === hash && (!local || stored.equals(local)), '不可变制品内容冲突');
    const url = plan.origin + '/api/capsules/v1/' + plan.channel + '/artifacts/' + target.artifactId + '.' + type;
    const publicBytes = await readBytes(await send(new Request(url, {
      redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(60_000),
    })), limit);
    check(publicBytes.equals(stored), '公开路径与存储字节不符');
    contents[type] = publicBytes;
  }
  if (!plan.build) await verifyArchive(contents.zip, contents['files.json'], target, plan.channel);
}

/** 计划锁定前序号和受信源。访问令牌仅发给 Orbit 管理路径，冲突时不重试。 */
export async function releaseCapsule(plan, { storage, token, send = fetch }) {
  const { action, environment, origin, expectedSeq, build, keyId, privateKey, publicKeys } = plan;
  check(['production', 'staging'].includes(environment) && channel.safeParse(plan.channel).success &&
    Number.isSafeInteger(expectedSeq) && expectedSeq >= 0 && token, '发布范围、令牌或预期序号无效');
  const url = new URL(origin);
  check(url.protocol === 'https:' && origin === url.origin &&
    (environment !== 'production' || origin === productionOrigin), '需要受信的 HTTPS 分发源');
  const id = build?.summary?.artifactId ?? plan.artifactId;
  check(digest.safeParse(id).success && ((action === 'publish' && build && !plan.artifactId) ||
    (action === 'rollback' && !build)), '发布动作或制品标识无效');
  const proof = deploymentSchema.safeParse({
    ...plan.deployment, deploymentName: plan.deployment?.deploymentName ?? plan.deployment?.name,
  });
  check(proof.success && proof.data.gitSha, '部署证明无效');
  const deployment = proof.data;
  const otherEnvironment = environment === 'production' ? 'staging' : 'production';
  check(!keyId.startsWith(otherEnvironment + '-') && publicKeys.get(keyId)?.equals(createPublicKey(privateKey)),
    '签名私钥与受信公钥或环境不匹配');
  check(plan.revokedArtifactIds === undefined || Array.isArray(plan.revokedArtifactIds), '撤销列表无效');

  const path = origin + '/api/capsules/v1/admin/channels/' + plan.channel + '/releases';
  async function admin(query, dto) {
    const response = await send(new Request(path + query, {
      method: dto ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(90_000),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: dto ? JSON.stringify(dto) : undefined,
    }));
    if (!response.ok) await response.body?.cancel();
    check(response.status !== 409, '发布冲突（409），已中止，请重新核对发布意图');
    check(response.ok, '管理接口请求失败（' + response.status + '）');
    // 单页至多 50 个 64 KiB 信封，包含外层 JSON 转义及审计字段。
    return JSON.parse((await buffer(boundedBody(response, 8 * 1024 * 1024))).toString());
  }
  const { previous, known } = await readHistory(admin, plan, id);
  const policySeq = expectedSeq + 1;
  let target = known;
  if (build) {
    const s = build.summary;
    check(s.channel === plan.channel && s.gitSha === deployment.gitSha, '构建渠道或提交与部署不符');
    if (known) {
      check(known.filesSha256 === s.filesSha256 && known.gitSha === s.gitSha &&
        known.zipBytes === s.zipBytes && known.fileCount === s.fileCount &&
        known.uncompressedBytes === s.uncompressedBytes, '构建与历史制品元数据不符');
      check(known.revision >= previous.target.revision, '降低修订号必须显式回滚');
    } else {
      target = {
        revision: policySeq, artifactId: id, gitSha: s.gitSha, zipBytes: s.zipBytes,
        filesSha256: s.filesSha256, fileCount: s.fileCount, uncompressedBytes: s.uncompressedBytes,
        minOrbitVersion: plan.minOrbitVersion, maxOrbitVersion: plan.maxOrbitVersion,
        bridgeProtocol: plan.bridgeProtocol, apiContract: plan.apiContract,
      };
    }
  }
  check(target, '回滚制品未在本渠道发布');
  check(deployment.apiContracts.includes(target.apiContract), '在役后端不支持目标契约');
  const policy = {
    schemaVersion: 1, environment, channel: plan.channel, policySeq,
    issuedAt: plan.issuedAt ?? new Date().toISOString(), action, mode: plan.mode ?? 'background', target,
    revokedArtifactIds: [...new Set([...(previous?.revokedArtifactIds ?? []), ...(plan.revokedArtifactIds ?? [])])],
    minAllowedRevision: plan.minAllowedRevision ?? previous?.minAllowedRevision,
    remoteAllowed: plan.remoteAllowed ?? previous?.remoteAllowed ?? true,
  };
  validatePolicy(policy);
  if (build) await verifyArchive(build.zip, build.filesJson, target, plan.channel);
  await prepareArtifacts(plan, target, { ...storage, forcePathStyle: true }, send);
  const envelope = signCapsulePolicy(policy, keyId, privateKey);
  const verified = verifyCapsulePolicy(envelope, publicKeys, plan);
  const result = await admin('', { action, expectedSeq, signedPolicy: JSON.stringify(envelope), deployment });
  check(result.policySeq === policySeq && result.artifactId === id && result.payloadSha256 === verified.payloadSha256,
    '提交回执不匹配，请按序号和载荷摘要核对历史');
  return verified;
}

const usage = `用法
  node release.mjs publish --channel 渠道 --plan 计划.json --build 制品目录
  node release.mjs rollback --channel 渠道 --plan 计划.json --artifact-id 历史制品摘要
保护环境提供 CAPSULE_ENVIRONMENT、CAPSULE_ADMIN_TOKEN、CAPSULE_SIGNING_KEY_FILE、
CAPSULE_S3_ENDPOINT、CAPSULE_S3_BUCKET、CAPSULE_S3_WRITE_ACCESS_KEY_ID 和 CAPSULE_S3_WRITE_SECRET_ACCESS_KEY。
可选 CAPSULE_S3_REGION 和 CAPSULE_S3_KEY_PREFIX，默认区域为 us-east-1，前缀位于 capsules/ 之前。
计划示例（公钥应包含验签历史所需的轮换密钥）
{"environment":"staging","channel":"lec-doc","expectedSeq":0,"origin":"https://staging.example.com",
 "keyId":"staging-v1","publicKeys":{"staging-v1":"公钥 PEM"},
 "deployment":{"rolloutComplete":true,"deploymentName":"lec-doc","imageDigest":"sha256:镜像摘要",
 "gitSha":"构建提交号","apiContracts":[1]},"minOrbitVersion":"1.0.0","bridgeProtocol":1,"apiContract":1}
可选 mode、maxOrbitVersion、revokedArtifactIds、minAllowedRevision 和 remoteAllowed。回滚沿用历史目标。`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      channel: { type: 'string' }, plan: { type: 'string' }, build: { type: 'string' },
      'artifact-id': { type: 'string' }, help: { type: 'boolean' },
    },
  });
  if (values.help) return console.log(usage);
  const [action] = positionals;
  check(positionals.length === 1 && values.channel && values.plan &&
    ((action === 'publish' && values.build && !values['artifact-id']) ||
     (action === 'rollback' && values['artifact-id'] && !values.build)), usage);
  const env = process.env;
  const plan = JSON.parse(readFileSync(values.plan, 'utf8'));
  check(plan.channel === values.channel && plan.environment === env.CAPSULE_ENVIRONMENT, '计划与发布范围不符');
  const { policy } = await releaseCapsule({
    ...plan, action, build: values.build ? readBuild(values.build) : undefined,
    artifactId: values['artifact-id'], issuedAt: undefined,
    publicKeys: new Map(Object.entries(plan.publicKeys).map(([id, pem]) => [id, createPublicKey(pem)])),
    privateKey: createPrivateKey(readFileSync(env.CAPSULE_SIGNING_KEY_FILE)),
  }, {
    token: env.CAPSULE_ADMIN_TOKEN,
    storage: {
      endpoint: env.CAPSULE_S3_ENDPOINT?.replace(/\/+$/, ''), bucket: env.CAPSULE_S3_BUCKET,
      region: env.CAPSULE_S3_REGION || 'us-east-1',
      keyPrefix: (env.CAPSULE_S3_KEY_PREFIX || '').replace(/^\/+|\/+$/g, ''),
      accessKeyId: env.CAPSULE_S3_WRITE_ACCESS_KEY_ID, secretAccessKey: env.CAPSULE_S3_WRITE_SECRET_ACCESS_KEY,
    },
  });
  console.log(JSON.stringify({ action, policySeq: policy.policySeq, artifactId: policy.target.artifactId,
    revision: policy.target.revision }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    const reason = error instanceof ReleaseError ? error.message : '请检查计划、密钥、制品和接口，提交结果不明时先核对发布历史';
    console.error('胶囊发布失败，' + reason);
    process.exitCode = 1;
  });
}
