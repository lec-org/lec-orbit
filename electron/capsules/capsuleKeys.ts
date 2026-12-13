import { createPublicKey, type KeyObject } from 'node:crypto';
import { isCapsuleChannel } from '../../src/shared/capsule';
import type { CapsuleScope, TrustedKeyRing } from './capsuleTypes';

// 发版前分别填入发布端的 keyId 和 Ed25519 公钥（SPKI PEM），空槽不授予任何信任。
// 轮换时先随宿主分发下一把公钥，再切发布端签名。确认存量宿主、种子和回退包
// 均不再依赖旧钥后，将下一把移到当前槽，补入新的后备公钥。私钥只保存在签名服务。
const slots = {
  production: [
    {
      keyId: 'production-v1',
      pem: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAfrFTibSYxbbxlyMYcshpYmwCK71PrInxjli4k3rPvq0=\n-----END PUBLIC KEY-----\n',
    },
    {
      keyId: 'production-v2',
      pem: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAIaex89nJ+w+bwrKyPECKH/SSuu/Z/x5u6YHcGeGgp/E=\n-----END PUBLIC KEY-----\n',
    },
  ],
  staging: [
    {
      keyId: 'staging-v1',
      pem: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAt60yGec8uSMOfkgz4bOPpNUXrqn0dFenMNls8iUd+e0=\n-----END PUBLIC KEY-----\n',
    },
    {
      keyId: 'staging-v2',
      pem: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAi5YSYvAd43DIiAw5sfHqz39/SVJUOPGP2MflCqKZp/Y=\n-----END PUBLIC KEY-----\n',
    },
  ],
} as const;

function platformKeys(environment: CapsuleScope['environment']): TrustedKeyRing {
  const keys = new Map<string, KeyObject>();
  for (const { keyId, pem } of slots[environment]) {
    if (!pem) continue;
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== 'ed25519' || keys.has(keyId)) throw new Error('胶囊公钥配置无效');
    keys.set(keyId, key);
  }
  return keys;
}

type ChannelRings = Partial<Record<CapsuleScope['environment'], ReadonlyMap<string, TrustedKeyRing>>>;

/** 宿主按作用域选择整环。即使专属环为空或缺少某个 keyId，也不再尝试平台公钥。 */
export function createCapsuleKeyResolver(rings: ChannelRings) {
  return (environment: CapsuleScope['environment'], channel?: string): TrustedKeyRing => {
    if (channel === undefined) return platformKeys(environment);
    if (!isCapsuleChannel(channel)) throw new Error('胶囊渠道无效');
    return rings[environment]?.get(channel) ?? platformKeys(environment);
  };
}

// 专属环随宿主发布，未配置的渠道沿用同环境的平台根公钥。
export const capsuleKeys = createCapsuleKeyResolver({});
