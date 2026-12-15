import { createHash } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { isDeepStrictEqual } from 'node:util';
import {
  BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger,
  NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { PlatformPermission, type AuthUser } from '../auth/auth.types.js';
import { RealtimeHub } from '../realtime/realtime.hub.js';
import { capsuleKeys, sha256Hex, verifyCapsulePolicy, verifyFilesManifest, type VerifiedCapsulePolicy } from './capsule-crypto.js';
import { channel as channelSchema, deploymentSchema, digest, maxEnvelope } from './capsule-protocol.mjs';
import { CapsuleStorageService, type ArtifactType } from './capsule-storage.service.js';
import { CapsuleChannelEntity } from './entities/capsule-channel.entity.js';
import { CapsuleReleaseEntity } from './entities/capsule-release.entity.js';

export const releasePermissions = {
  publish: PlatformPermission.CapsulePublish,
  rollback: PlatformPermission.CapsuleRollback,
} as const;

const releaseSchema = z.object({
  action: z.enum(['publish', 'rollback']),
  expectedSeq: z.int().nonnegative(),
  signedPolicy: z.string().min(1).max(maxEnvelope),
  deployment: deploymentSchema,
});

function requireEnabled(row: CapsuleChannelEntity | null) {
  if (!row?.enabled) throw new NotFoundException('胶囊渠道不存在或已停用');
  return row;
}

@Injectable()
export class CapsuleRegistryService {
  private readonly logger = new Logger(CapsuleRegistryService.name);
  private readonly keys: ReturnType<typeof capsuleKeys>;

  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @InjectRepository(CapsuleChannelEntity) private readonly channels: Repository<CapsuleChannelEntity>,
    @InjectRepository(CapsuleReleaseEntity) private readonly releases: Repository<CapsuleReleaseEntity>,
    private readonly dataSource: DataSource,
    private readonly storage: CapsuleStorageService,
    private readonly hub: RealtimeHub,
  ) {
    this.keys = capsuleKeys(cfg);
  }

  private scope(channel: string) {
    if (!channelSchema.safeParse(channel).success) throw new NotFoundException('胶囊渠道无效');
    const environment = this.cfg.capsuleEnvironment;
    if (!environment) throw new ServiceUnavailableException('胶囊分发尚未启用');
    return { environment, channel };
  }

  async readLatestPolicy(channel: string) {
    const where = this.scope(channel);
    requireEnabled(await this.channels.findOneBy({ channel }));
    const row = await this.releases.findOne({ where, order: { policySeq: 'DESC' } });
    if (!row) throw new NotFoundException('该渠道尚未发布策略');
    const bytes = Buffer.from(row.signedPolicy);
    return { bytes, etag: '"' + sha256Hex(bytes) + '"' };
  }

  async readArtifact(channel: string, artifactId: string, type: ArtifactType) {
    this.scope(channel);
    if (!digest.safeParse(artifactId).success) throw new NotFoundException('胶囊制品标识无效');
    requireEnabled(await this.channels.findOneBy({ channel }));
    return this.storage.readArtifact(channel, artifactId, type);
  }

  listChannels() {
    return this.channels.find({ order: { channel: 'ASC' } });
  }

  async listReleases(channel: string, limit = 20, offset = 0) {
    const where = this.scope(channel);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) {
      throw new BadRequestException('发布历史分页参数无效');
    }
    if (!await this.channels.existsBy({ channel })) throw new NotFoundException('胶囊渠道不存在');
    return this.releases.find({ where, order: { policySeq: 'DESC' }, take: limit, skip: offset });
  }

  /** ZIP 只做流式计数和摘要核对，清单限额内保留原始字节进行规范编码检查。 */
  private async checkArtifacts(channel: string, target: VerifiedCapsulePolicy['policy']['target']) {
    const manifest = await buffer(await this.readArtifact(channel, target.artifactId, 'files.json'));
    try {
      verifyFilesManifest(manifest, target, channel);
    } catch {
      throw new BadRequestException('胶囊清单与目标不匹配');
    }
    const zip = await this.storage.readArtifact(channel, target.artifactId, 'zip');
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of zip) {
      size += chunk.length;
      hash.update(chunk);
    }
    if (size !== target.zipBytes || hash.digest('hex') !== target.artifactId) {
      throw new BadRequestException('胶囊压缩包大小或摘要不匹配');
    }
  }

  /** 先完成所有网络回读，再以渠道行锁串行分配序号。 */
  async submitRelease(channel: string, input: unknown, user: AuthUser) {
    if (user?.isTestAccount) throw new ForbiddenException('受控测试账号不可发布或回滚胶囊');
    const scope = this.scope(channel);
    const parsed = releaseSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('发布请求或部署证明无效');
    const { action, expectedSeq, signedPolicy, deployment } = parsed.data;
    if (!user?.userId || !user.permissions?.includes(releasePermissions[action])) {
      throw new ForbiddenException('缺少胶囊操作权限');
    }
    let verified: VerifiedCapsulePolicy;
    try {
      verified = verifyCapsulePolicy(Buffer.from(signedPolicy), this.keys, scope);
    } catch {
      throw new BadRequestException('胶囊签名、策略或作用域无效');
    }
    const { policy, payloadSha256, envelope } = verified;
    const { target, policySeq, mode } = policy;
    const { artifactId, revision, gitSha } = target;
    if (policy.action !== action) throw new BadRequestException('请求动作与签名动作不一致');
    if (!deployment.apiContracts.includes(target.apiContract) ||
        (action === 'publish' && deployment.gitSha !== gitSha)) {
      throw new BadRequestException('在役镜像或契约与目标不匹配');
    }
    await this.checkArtifacts(channel, target);

    await this.dataSource.transaction(async manager => {
      const registration = requireEnabled(await manager.findOne(CapsuleChannelEntity, {
        where: { channel }, lock: { mode: 'pessimistic_write' },
      }));
      if (!registration.allowedKeyIds.includes(envelope.keyId) || !this.keys.has(envelope.keyId) ||
          !registration.supportedBridgeProtocols.includes(target.bridgeProtocol) ||
          !registration.supportedApiContracts.includes(target.apiContract)) {
        throw new BadRequestException('渠道不接受该密钥、桥协议或接口契约');
      }
      const latest = await manager.findOne(CapsuleReleaseEntity, {
        where: scope, order: { policySeq: 'DESC' },
      });
      const latestSeq = latest?.policySeq ?? 0;
      if (latestSeq !== expectedSeq) throw new ConflictException('渠道已更新，请重新核对发布意图');
      if (policySeq !== latestSeq + 1) throw new BadRequestException('策略序号不连续');
      const original = await manager.findOne(CapsuleReleaseEntity, {
        where: { ...scope, artifactId, action: 'publish' }, order: { policySeq: 'ASC' },
      });
      if (original) {
        let first: VerifiedCapsulePolicy;
        try {
          first = verifyCapsulePolicy(Buffer.from(original.signedPolicy), this.keys, scope);
        } catch {
          throw new ServiceUnavailableException('历史策略无法验签，请检查密钥轮换和历史记录');
        }
        if (first.payloadSha256 !== original.payloadSha256 || first.policy.policySeq !== original.policySeq) {
          throw new ServiceUnavailableException('历史策略与审计记录不一致');
        }
        if (original.revision !== revision || !isDeepStrictEqual(first.policy.target, target)) {
          throw new BadRequestException('历史制品必须复用首次发布的完整目标');
        }
      } else if (action === 'rollback' || revision !== policySeq) {
        throw new BadRequestException('回滚目标不存在或首次发布修订号错误');
      }
      if (action === 'publish' && revision < (latest?.revision ?? 0)) {
        throw new BadRequestException('降低修订号必须显式回滚');
      }
      // 验签已检查撤销列表和修订下限，入库前再次确认最终目标仍获准使用。
      if (policy.revokedArtifactIds.includes(artifactId) || revision < (policy.minAllowedRevision ?? 1)) {
        throw new BadRequestException('目标制品已被策略禁止');
      }
      try {
        await manager.insert(CapsuleReleaseEntity, {
          ...scope, policySeq, revision, artifactId, signedPolicy, payloadSha256, action, mode,
          gitSha, operator: user.userId, deploymentName: deployment.deploymentName, imageDigest: deployment.imageDigest,
        });
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new ConflictException('发布序号已存在');
        throw error;
      }
    });

    try {
      await this.hub.broadcast({ type: 'capsule.updated', payload: { channel, policySeq } });
    } catch {
      this.logger.warn(`渠道 ${channel} 的策略 ${policySeq} 已提交，更新通知发送失败`);
    }
    return { policySeq, artifactId, revision, payloadSha256 };
  }
}
