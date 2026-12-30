import { getOrbitClient } from './orbitClient';
import { orbitServerApi } from './orbitServerApi';
import { OrbitHttpError } from './dutySync';
import { useHubStore, useSessionStore } from '@/stores/useOrbitStore';
import { HubLaunchSchema, type MiniAppDetail } from '@shared/miniapp';
export type OverlayExtensionId = string;

export function overlayRelease(appId: OverlayExtensionId, detail: MiniAppDetail) {
  const v = detail.activeVersion;
  if (detail.id !== appId || detail.status !== 'published' || !v || v.status !== 'approved' ||
      v.channel !== 'release' || v.appId !== appId || v.manifest?.id !== appId ||
      v.manifest.version !== v.version || v.manifest.window?.defaultMode !== 'overlay' ||
      !/^[a-f0-9]{64}$/i.test(v.bundleSha256)) throw new Error('暂无已审核的扩展版本');
  const target = HubLaunchSchema.safeParse({ appId, mode: 'overlay', remoteBundle: v });
  if (!target.success) throw new Error('当前版本不兼容，请检查 Orbit 更新');
  return target.data;
}

export async function getOverlayRelease(appId: OverlayExtensionId) {
  const detail = await orbitServerApi.getMiniApp(appId).catch((error: unknown) => {
    const status = error instanceof OrbitHttpError ? error.status : undefined;
    if (status === 401) throw new Error('登录已失效，请重新登录');
    if (status === 403) throw new Error('当前账号无权访问该应用，请联系管理员');
    if (status === 404) throw new Error('扩展版本暂未上架');
    if (status && status >= 500) throw new Error('服务暂不可用，请稍后重试');
    if (status) throw new Error('无法检查版本，请稍后重试');
    throw new Error('无法连接服务器，请检查网络后重试');
  });
  return overlayRelease(appId, detail);
}

export async function getOverlayExtensionStatus(appId: OverlayExtensionId): Promise<{
  installedVersion: string | undefined;
  installedSha256: string | undefined;
  phase: 'stopped' | 'blocked' | 'failed' | 'loading' | 'running';
}> {
  const hub = getOrbitClient().hub;
  const [installed, runtime] = await Promise.all([hub.listInstalled(), hub.getRuntimeSnapshot()]);
  const local = installed.find(a => a.appId === appId);
  const instance = runtime.apps.find(a => a.appId === appId);
  const phase = !instance ? 'stopped' : instance.mode !== 'overlay' ? 'blocked'
    : instance.error ? 'failed' : instance.loading ? 'loading' : 'running';
  return { installedVersion: local?.version, installedSha256: local?.sha256, phase };
}

const pending = new Set<OverlayExtensionId>();
async function change(appId: OverlayExtensionId, operation: 'start' | 'stop' | 'reload' | 'uninstall') {
  if (pending.has(appId)) throw new Error('正在处理，请稍候');
  const { authEpoch, auth } = useSessionStore.getState();
  if (!auth.authenticated) throw new Error('请先登录 Orbit');
  pending.add(appId);
  try {
    const hub = getOrbitClient().hub;
    if (operation === 'start') {
      const [target, status] = await Promise.all([getOverlayRelease(appId), getOverlayExtensionStatus(appId)]);
      if (authEpoch !== useSessionStore.getState().authEpoch) throw new Error('账号已切换');
      if (status.phase === 'blocked') throw new Error('请先关闭同名调试应用');
      if (status.phase !== 'stopped') throw new Error('请先停止运行中的应用');
      await hub.launch(target);
    } else {
      const runtime = await hub.getRuntimeSnapshot();
      if (authEpoch !== useSessionStore.getState().authEpoch) throw new Error('账号已切换');
      const instance = runtime.apps.find(item => item.appId === appId);
      if (instance && instance.mode !== 'overlay') throw new Error('请先关闭同名调试应用');
      if (operation === 'uninstall' && instance) throw new Error('应用正在运行，请先停止再卸载');
      if (operation === 'uninstall') await hub.uninstall(appId);
      else if (operation === 'reload') {
        if (instance?.error) await hub.reload(appId);
      } else if (instance) await hub.close(appId);
    }
    if (authEpoch === useSessionStore.getState().authEpoch) await useHubStore.getState().refreshHubLocal();
  } finally {
    pending.delete(appId);
  }
}

export const startOverlayExtension = (id: OverlayExtensionId) => change(id, 'start');
export const stopOverlayExtension = (id: OverlayExtensionId) => change(id, 'stop');
export const reloadOverlayExtension = (id: OverlayExtensionId) => change(id, 'reload');
export const uninstallOverlayExtension = (id: OverlayExtensionId) => change(id, 'uninstall');
