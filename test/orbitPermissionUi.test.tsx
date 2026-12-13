import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { act } from 'react';
import { mount, setupDom } from './helpers/queryDom';
import { flush, member, setupOrbit, state } from './helpers/orbitQueries';
import { getOrbitCommands } from '../src/components/orbitCommands';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { orbitServerApi } from '../src/services/orbitServerApi';
import { punchApi } from '../src/services/punchApi';
import { orbitQueries } from '../src/services/queryCache';
import { orbitRoleLabel, OrbitPermission as P, resolveEffectivePermissions } from '../src/shared/permissions';
import { CaptainAdminPage } from '../src/pages/captain-admin';
import { EconomyAdminPanel } from '../src/pages/captain-admin/EconomyAdminPanel';
import { HubPage } from '../src/pages/hub';
import { InboxPage } from '../src/pages/inbox';
import { ProductNavPage } from '../src/pages/product-nav';
import { PunchStudioPage } from '../src/pages/punch-studio';
import { MiniAppFunctionsDialog } from '../src/pages/hub/MiniAppFunctionsDialog';

const team = ['考勤与调时', '周报审阅', '成员与准入', '团队活动', '值日排班管理', '招新发信与邮件中心', '反馈处理'];
const finance = ['队内账本', '乐币管理'];
const network = ['网络策略'];
const cases = [
  ['member', '正式成员', []],
  ['captain', '队长', team],
  ['maintainer', '维护者', network],
  ['release-ops', '发布运维', network],
  ['economy-admin', '财务专员', finance],
  ['studio-admin', '超管', [...team, ...finance, ...network]],
] as const;

function identity(role: string) {
  const auth = member(role);
  const profile = { ...auth.profile!, organizationRoles: ['lec-studio:' + role] };
  return { ...auth, profile, permissions: resolveEffectivePermissions({ ...auth, profile }) };
}

beforeEach(() => {
  setupDom();
  Object.assign(globalThis, {
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  });
  const f = setupOrbit();
  f.bridge.auth.listStudioMembers.mockResolvedValue({ ok: true, items: [{ name: '甲', id: '甲', social: {}, roles: ['member'] }] });
  f.bridge.hub.listBuiltins.mockResolvedValue([]);
  f.bridge.hub.listInstalled.mockResolvedValue([]);
  f.notices.mockResolvedValue([]);
  f.announcements.mockResolvedValue([{
    id: '公告', title: '示例公告', authorName: '甲', createdAt: new Date().toISOString(),
    readCount: 0, totalCount: 1, isReadByMe: true, contentText: '正文',
  }] as never);
  spyOn(orbitServerApi, 'getAnnouncementReceipts').mockResolvedValue({
    announcementId: '公告', readCount: 0, totalCount: 1, unreadCount: 1, read: [], unread: [],
  });
  f.catalog.mockResolvedValue([]);
  f.presence.mockResolvedValue([]);
  orbitQueries.invalidate();
  useOrbitStore.setState({ ready: true, activeTab: 'hub', captainAdminSection: null });
  spyOn(orbitServerApi, 'getMailStatus').mockResolvedValue({ provider: 'smtp', counts: {} } as never);
});
afterEach(() => mock.restore());

for (const [role, label, panels] of cases) {
  test(label + '的管理中心、快捷命令、工坊、公告与工作室入口按权限展示', async () => {
    const auth = identity(role);
    const reviewer = role === 'maintainer' || role === 'studio-admin';
    const manager = role === 'captain' || role === 'studio-admin';
    useOrbitStore.setState({ auth });
    expect(orbitRoleLabel(auth)).toBe(label);
    const pages = getOrbitCommands(auth, [], false, () => {})[0].items;
    expect(pages.some(item => item.id === 'captain-admin')).toBe(role !== 'member');
    const page = await mount(<CaptainAdminPage />);
    try {
      const cards = [...page.el.querySelectorAll('h3')].map(el => el.textContent).sort();
      expect(cards).toEqual([...panels].sort());
      expect(page.el.textContent?.includes('工坊应用审核队列')).toBe(reviewer);
      expect(page.el.textContent?.includes('团队公告发布与回执')).toBe(manager);
      expect(orbitServerApi.getMailStatus).toHaveBeenCalledTimes(Number(manager));
      await page.render(<ProductNavPage />);
      expect(page.el.textContent).toContain('Logto 统一身份');
      expect(page.el.textContent?.includes('管理后台')).toBe(manager);
      expect(page.el.textContent?.includes('Logto Admin 控制台')).toBe(manager);
      expect(page.el.textContent?.includes('Devtron 发布平台')).toBe(reviewer || role === 'release-ops');
      await page.render(<PunchStudioPage />);
      expect(page.el.textContent?.includes('考勤管理')).toBe(manager);
      expect(page.el.textContent?.includes('管理活动')).toBe(manager);
      await page.render(<InboxPage />);
      const button = (text: string) => [...page.el.querySelectorAll('button')].find(b => b.textContent?.includes(text))!;
      await act(async () => { button('工作室公告').click(); });
      expect(Boolean(button('发布公告'))).toBe(manager);
      expect(Boolean(button('编辑'))).toBe(manager);
      await act(async () => { button('0/1 已读').click(); await flush(); });
      expect(document.body.textContent).toContain('公告阅读回执');
      expect(document.body.textContent?.includes('提醒未读成员')).toBe(manager);
      await page.render(<HubPage />);
      expect(page.el.textContent?.includes('待审核')).toBe(reviewer);
      await act(async () => { button('上传 / 导入').click(); await flush(); });
      expect(document.body.textContent).toContain('发布作品到 Orbit 工坊');
      expect(document.body.textContent?.includes('免审直接上架')).toBe(reviewer);
    } finally { await page.unmount(); }
  });
}

test('财务专员打开无权邮件深链退回总览，二级导航隐藏空组，撤权后立即卸载', async () => {
  const templates = spyOn(orbitServerApi, 'listMailTemplates').mockResolvedValue([]);
  const credentials = spyOn(orbitServerApi, 'listEconomyCredentials').mockResolvedValue([]);
  useOrbitStore.setState({ auth: identity('economy-admin'), captainAdminSection: 'mail' });
  const page = await mount(<CaptainAdminPage />);
  try {
    expect(state().captainAdminSection).toBeNull();
    expect(templates).not.toHaveBeenCalled();
    expect(orbitServerApi.getMailStatus).not.toHaveBeenCalled();
    await act(async () => { state().setCaptainAdminSection('economy'); });
    const nav = page.el.querySelector('aside')!.textContent;
    expect(nav).toContain('乐币管理');
    expect(nav).toContain('队内账本');
    expect(nav).not.toContain('人员与考勤');
    expect(nav).not.toContain('快捷入口');
    expect(credentials).toHaveBeenCalledTimes(1);
    await act(async () => { useOrbitStore.setState({ auth: identity('member') }); });
    expect(page.el.textContent).toContain('暂无管理权限');
    expect(state().captainAdminSection).toBeNull();
    await page.render(<EconomyAdminPanel />);
    expect(credentials).toHaveBeenCalledTimes(1);
  } finally { await page.unmount(); }
});

test('仅有审核权限时可看源码，不预取他人密钥和调用日志', async () => {
  const source = spyOn(orbitServerApi, 'getMiniAppFunctionsSource').mockResolvedValue({ files: [] } as never);
  const secrets = spyOn(orbitServerApi, 'listMiniAppSecrets').mockResolvedValue([]);
  const logs = spyOn(orbitServerApi, 'listMiniAppFnLogs').mockResolvedValue([]);
  const target = { appId: '应用', appName: '作品', versionId: '版本', canManage: false };
  const page = await mount(<MiniAppFunctionsDialog target={target} onClose={() => {}} />);
  try {
    expect(source).toHaveBeenCalledTimes(1);
    expect(secrets).not.toHaveBeenCalled();
    expect(logs).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('调用日志');
    await page.render(<MiniAppFunctionsDialog target={{ ...target, canManage: true }} onClose={() => {}} />);
    expect(secrets).toHaveBeenCalledTimes(1);
    expect(logs).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('调用日志');
  } finally { await page.unmount(); }
});

test('单独授予考勤权限时，旧聚合接口回退不会访问成员管理接口', async () => {
  const members = spyOn(punchApi, 'fetchAdminMembers').mockResolvedValue([]);
  const weekly = spyOn(punchApi, 'fetchAdminWeeklyDurations').mockResolvedValue({ items: [], summary: {} } as never);
  useOrbitStore.setState({ auth: { ...member(), permissions: [P.PunchAttendanceManage] }, captainAdminSection: 'attendance' });
  const page = await mount(<CaptainAdminPage />);
  try {
    expect(weekly).toHaveBeenCalledTimes(1);
    const tab = [...page.el.querySelectorAll('button')].find(b => b.textContent?.includes('记录核查'))!;
    await act(async () => { tab.click(); await flush(); });
    expect(members).not.toHaveBeenCalled();
    expect(orbitServerApi.getMailStatus).not.toHaveBeenCalled();
  } finally { await page.unmount(); }
});

test('工坊按作品归属区分审核、删除与云函数管理，旧管理员标志不能越权', async () => {
  const version = {
    id: '构建', version: '1.0.0', bundleSize: 20,
    manifest: { id: '作品', window: { defaultMode: 'workspace', supportedModes: [] }, runtime: {}, functions: {} },
  };
  const game = {
    id: '作品', name: '测试游戏', ownerId: '作者', type: 'minigame', engine: 'web', status: 'published',
    tags: [], activeVersion: version, pendingVersion: null, canDeleteGame: true,
  };
  spyOn(orbitServerApi, 'listMiniApps').mockResolvedValue([game] as never);
  const setIdentity = (subject: string, permissions: P[]) =>
    useOrbitStore.setState({ auth: { ...member(subject, true), permissions } });
  setIdentity('审核者', [P.MiniappReview]);
  const page = await mount(<HubPage />);
  try {
    expect(page.el.textContent).toContain('测试游戏');
    expect(page.el.textContent).not.toContain('删除游戏');
    expect(page.el.textContent).not.toContain('云函数管理');
    await act(async () => { setIdentity('管理者', [P.MiniappManage]); await flush(); });
    expect(page.el.textContent).toContain('删除游戏');
    expect(page.el.textContent).toContain('云函数管理');
    expect(page.el.textContent).not.toContain('待审核');
    await act(async () => { setIdentity('作者', []); await flush(); });
    expect(page.el.textContent).toContain('删除游戏');
    expect(page.el.textContent).toContain('云函数管理');
    expect(page.el.textContent).not.toContain('待审核');
  } finally { await page.unmount(); }
});
