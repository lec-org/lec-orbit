import { createPublicKey, type KeyObject } from 'node:crypto';
import type { AppConfig } from '../../config/env.config.js';
import { verifyCapsulePolicy } from './capsule-protocol.mjs';

export { sha256Hex, verifyCapsulePolicy, verifyFilesManifest } from './capsule-protocol.mjs';
export type VerifiedCapsulePolicy = ReturnType<typeof verifyCapsulePolicy>;

// 与桌面 V1 公钥环保持一致。线上分发副本只信任生产槽位。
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

export function capsuleKeys(cfg: AppConfig): ReadonlyMap<string, KeyObject> {
  const environment = cfg.capsuleEnvironment;
  const keys = new Map<string, KeyObject>();
  if (!environment) return keys;
  const pems = new Map<string, string>(slots[environment].map(slot => [slot.keyId, slot.pem]));
  if (environment === 'staging' || cfg.nodeEnv === 'test') {
    for (const [id, pem] of Object.entries(cfg.capsulePublicKeys)) {
      const other = environment === 'production' ? 'staging' : 'production';
      if (id.startsWith(other + '-')) throw new Error('禁止跨环境注入胶囊公钥');
      pems.set(id, pem);
    }
  }
  for (const [id, pem] of pems) {
    if (!pem.startsWith('-----BEGIN PUBLIC KEY-----')) throw new Error('胶囊公钥格式无效');
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('胶囊公钥算法无效');
    keys.set(id, key);
  }
  return keys;
}
