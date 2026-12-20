import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { setupDom } from './helpers/queryDom';
import { member } from './helpers/orbitQueries';
import { getOfficialRelease, getOfficialStatus, officialRelease, startOfficial, stopOfficial, uninstallOfficial } from '@/services/officialOverlay';
import { OrbitHttpError } from '@/services/dutySync';
import { orbitServerApi } from '@/services/orbitServerApi';
import { useOrbitStore } from '@/stores/useOrbitStore';
import type { MiniAppDetail } from '@shared/miniapp';

const id = 'orbit-desktop-pet';
const manifest = { id, name: 'Pet', version: '0.3.1', entry: 'index.html',
  window: { defaultMode: 'overlay', supportedModes: ['overlay'], width: 296, height: 300 },
  permissions: { scopes: ['window.overlay', 'pet.feed', 'events.bot'] } };
const release = { manifest, appId: id, version: manifest.version, status: 'approved', channel: 'release',
  bundleUrl: 'https://example.org/pet.lecapp', bundleSha256: 'a'.repeat(64) };
const detail = { id, status: 'published', activeVersion: release } as MiniAppDetail;
const launch = mock(async () => ({}));
const close = mock(async () => {});
const uninstall = mock(async () => {});
let running = false;
beforeEach(() => {
  setupDom();
  running = false;
  launch.mockClear();
  Object.assign(window, { orbit: { hub: {
    listInstalled: async () => [{ appId: id, version: '0.4.0', sha256: 'b'.repeat(64) }],
    getRuntimeSnapshot: async () => ({ apps: running ? [{ appId: id, mode: 'overlay' }] : [] }),
    launch, close, uninstall,
  } } });
  useOrbitStore.setState({ auth: member('A'), authEpoch: 1, refreshHubLocal: async () => {} });
});
afterEach(() => {
  mock.restore();
  useOrbitStore.setState(useOrbitStore.getInitialState(), true);
  Reflect.deleteProperty(window, 'orbit');
});

test('拒绝预览、未审核和同名错误清单', () => {
  for (const patch of [{ channel: 'preview' }, { status: 'pending' }, { bundleSha256: '' },
    { manifest: { ...manifest, id: 'other' } }]) {
    expect(() => officialRelease(id, { ...detail, activeVersion: { ...release, ...patch } } as MiniAppDetail)).toThrow();
  }
});

test('管理员回滚后按当前已上架摘要启动，保留更高版本号不会阻挡回滚', async () => {
  spyOn(orbitServerApi, 'getMiniApp').mockResolvedValue(detail);
  expect((await getOfficialStatus(id)).installedVersion).toBe('0.4.0');
  await startOfficial(id);
  expect(launch).toHaveBeenCalledWith(expect.objectContaining({ appId: id, mode: 'overlay',
    remoteBundle: expect.objectContaining({ version: '0.3.1', bundleSha256: release.bundleSha256 }) }));
});

test('检查期间切号和重复操作不会触发安装', async () => {
  const response = Promise.withResolvers<MiniAppDetail>();
  spyOn(orbitServerApi, 'getMiniApp').mockReturnValue(response.promise);
  const start = startOfficial(id);
  await expect(startOfficial(id)).rejects.toThrow('正在处理');
  useOrbitStore.setState({ authEpoch: 2, auth: member('B') });
  response.resolve(detail);
  await expect(start).rejects.toThrow('账号已切换');
  expect(launch).not.toHaveBeenCalled();
});

test('服务离线时能停止和卸载本地应用', async () => {
  running = true;
  const lookup = spyOn(orbitServerApi, 'getMiniApp').mockRejectedValue(new Error('offline'));
  expect((await getOfficialStatus(id)).phase).toBe('running');
  await stopOfficial(id);
  expect(close).toHaveBeenCalledWith(id);
  running = false;
  await uninstallOfficial(id);
  expect(uninstall).toHaveBeenCalledWith(id);
  expect(lookup).not.toHaveBeenCalled();
});

test('版本检查区分登录、访问权限、未上架、服务异常和断网', async () => {
  const lookup = spyOn(orbitServerApi, 'getMiniApp');
  for (const [code, message] of [[401, '重新登录'], [403, '无权访问'], [404, '暂未上架'],
    [503, '服务暂不可用'], [undefined, '检查网络']] as const) {
    lookup.mockRejectedValueOnce(new OrbitHttpError('request failed', code));
    await expect(getOfficialRelease(id)).rejects.toThrow(message);
  }
});
