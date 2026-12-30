import { getOrbitEndpoints } from '../../src/shared/env';
import { compareSemVer } from '../capsules/capsulePolicy';

export function checkOverlayVersion(host: string, minimum?: string) {
  if (minimum && compareSemVer(host, minimum) < 0) throw new Error(`此应用至少需要 Orbit ${minimum}，请先更新客户端`);
}

/**
 * 校验已审核上架的悬浮扩展版本摘要。
 * 不按 appId 白名单区分扩展：任何已发布、已审核的 overlay 扩展都走同一摘要校验。
 */
export async function verifyOverlayRelease(appId: string, sha256: string, token: string | null, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!token || !/^[a-f0-9]{64}$/i.test(sha256)) {
    throw new Error('仅允许登录后启动已审核的悬浮扩展');
  }
  const response = await fetch(`${getOrbitEndpoints().orbitApiBase}/api/v1/apps/${appId}/overlay-release`, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
  });
  if (!response.ok || (await response.json()).sha256 !== sha256.toLowerCase()) {
    throw new Error('无法验证悬浮扩展，请联网更新至已审核的上架版本');
  }
}
