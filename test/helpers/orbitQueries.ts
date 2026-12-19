import { overviewTransport } from '../../src/services/overview';
import axios from 'axios';
import { mock, spyOn } from 'bun:test';
import { getOrbitClient } from '../../src/services/orbitClient';
import { orbitServerApi } from '../../src/services/orbitServerApi';
import { blogApi } from '../../src/services/blogApi';
import { punchApi } from '../../src/services/punchApi';
import { useOrbitStore } from '../../src/stores/useOrbitStore';

export const state = useOrbitStore.getState;
export const guest = useOrbitStore.getInitialState().auth;
export function member(subject = '甲', isAdmin = false, isStudioMember = true) {
  return { authenticated: true, profile: { subject, organizationRoles: [] }, isAdmin, isStudioMember } as typeof guest;
}
export const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const readOverview = overviewTransport.read;

/** 在 Axios 适配器挂起指定聚合 GET，每个用例独立探测路由能力。 */
export function holdOverview(path: string) {
  const response = Promise.withResolvers<Record<string, unknown>>();
  const requests: string[] = [];
  const client = axios.create({ adapter: async config => {
    requests.push(config.url!);
    return { config, status: 200, statusText: 'OK', headers: {}, data: await response.promise };
  } });
  const base = 'https://' + crypto.randomUUID() + '.invalid';
  spyOn(overviewTransport, 'read').mockImplementation((_client, _base, route, params) =>
    route === path ? readOverview(client, base, route, params) : undefined);
  return { requests, succeed: response.resolve, missing: () => response.reject({ status: 404 }) };
}

/** 使用真实 Store 和只读接口的固定结果；屏障由各用例按需替换。 */
export function setupOrbit() {
  spyOn(orbitServerApi, 'fetchCurrentUser').mockResolvedValue({ userId: '' });
  spyOn(punchApi, 'fetchCurrentUser').mockResolvedValue({ id: '旧服务成员' });
  // 旧服务的已知能力基线，保持散接口同步启动。
  spyOn(overviewTransport, 'read').mockReturnValue(undefined);
  spyOn(orbitServerApi, 'getMiniAppLeaderboard').mockResolvedValue({ sort: 'composite', items: [] });
  useOrbitStore.setState(useOrbitStore.getInitialState(), true);
  if (!globalThis.window) Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  delete window.orbit;
  const client = getOrbitClient();
  const bridge = {
    ...client,
    auth: { ...client.auth, getState: mock(async () => member()), listStudioMembers: mock(async () => ({ ok: true, items: [{ name: '甲' }] })) },
    system: { ...client.system, updateTrayPunch: mock(async () => {}) },
    storage: { ...client.storage, getCache: mock(async () => null), setCache: mock(async () => {}) },
    hub: { ...client.hub, listBuiltins: mock(async () => [{ appId: '内置' }]), listInstalled: mock(async () => [{ appId: '安装' }]) },
  };
  Object.assign(window, { orbit: bridge });
  const values = {
    fetchAttendance: { isCheckedIn: true, currentSessionSeconds: 7, todayDurationSeconds: 0 },
    fetchNetworkStatus: { allowed: false }, fetchTeamActiveSnapshot: { items: [{ userId: '乙' }], isFever: true, feverThreshold: 4 },
    fetchMyWeeklyStats: { recordedDurationSeconds: 20, manualAdjustmentSeconds: -3, totalDurationSeconds: 28, targetDurationSeconds: 35 },
    fetchMyRecords: ['completed', 'active', 'invalidated'].map(status => ({ status, checkInTime: new Date().toISOString(), durationSeconds: 11 })),
    fetchPoints: { balance: 3 }, fetchTeamWeeklyRanking: [{ userId: '乙' }, { userId: '甲' }], fetchTeamEvents: [{ id: '活动' }],
    fetchNotifications: [{ id: '通知' }], fetchMyTitles: { equipped: '称号' },
    fetchCardGame: { collection: [{ id: '甲', unlocked: true, quantity: 1 }, { id: '乙', unlocked: true, quantity: 3 }, { id: '丙', unlocked: false, quantity: 5 }] },
  };
  for (const key of Object.keys(values) as Array<keyof typeof values>) spyOn(punchApi, key).mockResolvedValue(values[key] as never);
  const art = spyOn(punchApi, 'prefetchCardArt').mockImplementation(() => {});
  const notices = spyOn(orbitServerApi, 'listNotifications').mockResolvedValue([{ id: '未读' }] as never);
  const announcements = spyOn(orbitServerApi, 'listAnnouncements').mockResolvedValue([{ id: '公告' }] as never);
  const catalog = spyOn(orbitServerApi, 'listMiniApps').mockResolvedValue([{ appId: '远端' }] as never);
  const presence = spyOn(orbitServerApi, 'listMiniAppPresence').mockResolvedValue([{ userId: '在线' }] as never);
  const blogs = spyOn(blogApi, 'listBlogs').mockResolvedValue([{ userId: '乙' }, { userId: '甲' }] as never);
  spyOn(blogApi, 'getMyBlog').mockResolvedValue({ userId: '甲' } as never);
  return { bridge, values, notices, announcements, catalog, presence, blogs, art };
}

