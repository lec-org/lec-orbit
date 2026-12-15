import path from 'node:path';
import { capsuleKeys } from '../electron/capsules/capsuleKeys';
import { lecDocChannelConfig, loadCapsuleSeed, type SeedTrust } from '../electron/capsules/capsuleSeed';
import { checkCompatibility } from '../electron/capsules/capsulePolicy';
import { version } from '../package.json';

export const resourcesDir = path.resolve(import.meta.dirname, '../resources');
export const productionTrust: SeedTrust = {
  keys: capsuleKeys('production', lecDocChannelConfig.channel),
  scope: { environment: 'production', channel: lecDocChannelConfig.channel },
  config: lecDocChannelConfig,
};

export async function verifyLecDocSeed(resources = resourcesDir, trust: SeedTrust = productionTrust) {
  const seed = await loadCapsuleSeed(resources, true, trust, true);
  if (seed.kind !== 'signed') throw new Error('正式打包需要签名种子');
  const { target, policySeq } = seed.verified.policy;
  if (trust.scope.environment === 'production' &&
      checkCompatibility(target, { ...lecDocChannelConfig, orbitVersion: version }) !== 'compatible') {
    throw new Error('签名种子与当前 Orbit 不兼容');
  }
  console.info(`云文档签名种子验证通过，策略序号 ${policySeq}，制品 ${target.artifactId}`);
  return seed;
}

if (import.meta.main) {
  try {
    await verifyLecDocSeed();
  } catch (error) {
    console.error('云文档签名种子缺失或校验失败，已阻止打包', error instanceof Error ? error.message : '');
    process.exitCode = 1;
  }
}
