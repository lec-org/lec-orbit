import { getOrbitClient } from './orbitClient';
import { orbitServerApi } from './orbitServerApi';
import { OrbitHttpError } from './dutySync';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { HubLaunchSchema, type MiniAppDetail } from '@shared/miniapp';

export type OfficialOverlayId = 'orbit-desktop-pet' | 'orbit-floating-ball';

export function officialRelease(appId: OfficialOverlayId, detail: MiniAppDetail) {
  const v = detail.activeVersion;
  if (detail.id !== appId || detail.status !== 'published' || !v || v.status !== 'approved' ||
      v.channel !== 'release' || v.appId !== appId || v.manifest?.id !== appId ||
      v.manifest.version !== v.version || v.manifest.window?.defaultMode !== 'overlay' ||
      !/^[a-f0-9]{64}$/i.test(v.bundleSha256)) throw new Error('暂无已审核的官方版本');
  const target = HubLaunchSchema.safeParse({ appId, mode: 'overlay', remoteBundle: v });
  if (!target.success) throw new Error('当前版本不兼容，请检查 Orbit 更新');
  return target.data;
}

async function lookup(appId: OfficialOverlayId) {
  const { auth, authEpoch } = useOrbitStore.getState();
  if (!auth.authenticated) throw new Error('请先登录 Orbit');
  const hub = getOrbitClient().hub;
  const [installed, runtime, detail] = await Promise.all([
    hub.listInstalled(), hub.getRuntimeSnapshot(),
    orbitServerApi.getMiniApp(appId).then(value => ({ value }), (error: unknown) => ({
      reason: error instanceof OrbitHttpError && error.status === 404 ? '官方版本暂未上架' : '无法检查版本，请联网重试',
    })),
  ]);
  if (authEpoch !== useOrbitStore.getState().authEpoch) throw new Error('账号已切换');
  const local = installed.find(a => a.appId === appId);
  const instance = runtime.apps.find(a => a.appId === appId);
  const status: {
    installedVersion?: string; running: boolean; needsUpdate: boolean; availableVersion?: string; reason?: string;
  } = {
    installedVersion: local?.version, running: instance?.mode === 'overlay', needsUpdate: false,
  };
  if (instance && !status.running) status.reason = '请先关闭同名调试应用';
  else if ('reason' in detail) status.reason = detail.reason;
  else {
    try {
      const target = officialRelease(appId, detail.value);
      const release = target.remoteBundle!;
      status.availableVersion = release.version;
      status.needsUpdate = !!local && (release.version !== local.version ||
        release.bundleSha256.toLowerCase() !== local.sha256.toLowerCase());
      return { status, target };
    } catch (error) {
      status.reason = error instanceof Error ? error.message : '版本信息无效';
    }
  }
  return { status, target: undefined };
}

export async function getOfficialStatus(appId: OfficialOverlayId) {
  return (await lookup(appId)).status;
}

const pending = new Set<OfficialOverlayId>();
async function change(appId: OfficialOverlayId, operation: 'start' | 'stop' | 'uninstall') {
  if (pending.has(appId)) throw new Error('正在处理，请稍候');
  const { authEpoch, auth } = useOrbitStore.getState();
  if (!auth.authenticated) throw new Error('请先登录 Orbit');
  pending.add(appId);
  try {
    const hub = getOrbitClient().hub;
    if (operation === 'start') {
      const { target, status } = await lookup(appId);
      if (!target) throw new Error(status.reason);
      if (authEpoch !== useOrbitStore.getState().authEpoch) throw new Error('账号已切换');
      if (status.running) throw new Error('请先停止运行中的应用');
      await hub.launch(target);
    } else {
      const runtime = await hub.getRuntimeSnapshot();
      if (authEpoch !== useOrbitStore.getState().authEpoch) throw new Error('账号已切换');
      const instance = runtime.apps.find(item => item.appId === appId);
      if (instance && instance.mode !== 'overlay') throw new Error('请先关闭同名调试应用');
      if (operation === 'uninstall' && instance) throw new Error('应用正在运行，请先停止再卸载');
      if (operation === 'uninstall') await hub.uninstall(appId);
      else if (instance) await hub.close(appId);
    }
    if (authEpoch === useOrbitStore.getState().authEpoch) await useOrbitStore.getState().refreshHubLocal();
  } finally {
    pending.delete(appId);
  }
}

export const startOfficial = (id: OfficialOverlayId) => change(id, 'start');
export const stopOfficial = (id: OfficialOverlayId) => change(id, 'stop');
export const uninstallOfficial = (id: OfficialOverlayId) => change(id, 'uninstall');
