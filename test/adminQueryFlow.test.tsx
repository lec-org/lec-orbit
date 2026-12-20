import { orbitQueries } from '../src/services/queryCache';
import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { act } from 'react';
import { mount, setupDom } from './helpers/queryDom';
import { flush, member, setupOrbit } from './helpers/orbitQueries';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { orbitServerApi } from '../src/services/orbitServerApi';
import { useAdminQuery } from '../src/pages/captain-admin/adminPanelShared';
import { OrbitHttpError } from '../src/services/dutySync';

for (const name of ['AttendanceAdminPanel', 'WeeklyReportsAdminPanel', 'MailTemplatesView']) {
  mock.module('../src/pages/captain-admin/' + name, () => ({ [name]: () => null }));
}
mock.module('../src/pages/captain-admin/MailOutboxView', () => ({
  MailOutboxView: ({ onCountsUpdated }) => <button id="counts" onClick={() => onCountsUpdated({ total: 8 })}>刷新发件箱计数</button>,
}));
mock.module('../src/pages/settings/DutyScheduleCard', () => ({ DutyScheduleCard: () => null }));
let delivered: (() => void) | undefined;
mock.module('../src/pages/captain-admin/MailComposeView', () => ({
  MailComposeView: ({ onSentSuccess }) => {
    delivered = onSentSuccess;
    return <button id="sent" onClick={onSentSuccess}>模拟发送成功</button>;
  },
}));
const { CaptainAdminPage } = await import('../src/pages/captain-admin');
const { MailAdminPanel } = await import('../src/pages/captain-admin/MailAdminPanel');
beforeEach(() => {
  setupDom(); setupOrbit(); orbitQueries.invalidate();
  useOrbitStore.setState({ ready: true, auth: member('队长', true) });
});
afterEach(() => mock.restore());

test('队长首页依次进入考勤、周报、值日和招新发信，状态和模板独立读取', async () => {
  const status = spyOn(orbitServerApi, 'getMailStatus').mockResolvedValue({ provider: 'smtp', configured: true, counts: { total: 2, pending: 0, dead: 0 } } as never);
  const templates = spyOn(orbitServerApi, 'listMailTemplates').mockResolvedValue([]);
  const page = await mount(<CaptainAdminPage />);
  expect(page.el.textContent).toContain('正式发信');
  for (const section of ['attendance', 'weekly-reports', 'duty', 'mail'] as const) {
    await act(async () => { useOrbitStore.getState().setCaptainAdminSection(section); await flush(); });
  }
  expect(status).toHaveBeenCalledTimes(1);
  expect(templates).toHaveBeenCalledTimes(1);
  expect(page.el.textContent).toContain('阿里云 DirectMail SMTP');
  await page.unmount();
});

test('管理中心不把尚未配置的邮件通道标为正式发信', async () => {
  spyOn(orbitServerApi, 'getMailStatus').mockResolvedValue({
    provider: 'smtp', configured: false, sentLast24Hours: 0, counts: { total: 0, pending: 0, dead: 0 },
  } as never);
  const page = await mount(<CaptainAdminPage />);
  try {
    expect(page.el.textContent).toContain('近 24 小时已发 0 封');
    expect(page.el.textContent).not.toContain('正式发信');
    expect(page.el.textContent).not.toContain('预演模式');
  } finally {
    await page.unmount();
  }
});

test('邮件状态拒绝访问展示权限提示，卸载前的迟到结果不回填', async () => {
  const gate = Promise.withResolvers<never>();
  spyOn(orbitServerApi, 'listMailTemplates').mockResolvedValue([]);
  spyOn(orbitServerApi, 'getMailStatus').mockRejectedValueOnce(new OrbitHttpError('拒绝', 403)).mockReturnValueOnce(gate.promise);
  const page = await mount(<MailAdminPanel />);
  expect(page.el.textContent).toContain('当前账号没有邮件管理权限');
  await page.unmount();
  const late = await mount(<MailAdminPanel />);
  await late.unmount();
  gate.resolve({ provider: 'smtp', counts: {} } as never); await flush();
  expect(late.el.textContent).toBe('');
});

test('公共查询保留加载、失败、手动重试及禁用分支', async () => {
  const gate = Promise.withResolvers<string[]>();
  const load = mock(async () => ['乙', '甲']).mockReturnValueOnce(gate.promise);
  let query!: ReturnType<typeof useAdminQuery<string[]>>;
  function Panel({ enabled = true }) {
    query = useAdminQuery(load, '查询失败', enabled);
    return <div>{query.loading ? '等待' : query.error ?? query.data?.join(',')}</div>;
  }
  const page = await mount(<Panel />);
  expect(page.el.textContent).toBe('等待');
  await act(async () => { gate.reject(new OrbitHttpError('拒绝', 403)); await flush(); });
  expect(page.el.textContent).toBe('拒绝');
  await act(async () => { query.reload(); }); expect(page.el.textContent).toBe('乙,甲');
  await page.render(<Panel enabled={false} />); expect(page.el.textContent).toBe('');
  expect(load).toHaveBeenCalledTimes(2);
  await page.unmount();
});


test('管理查询两处同时订阅，卸载一处后另一处仍能拿到数据', async () => {
  const gate = Promise.withResolvers<string[]>();
  const load = mock(() => gate.promise);
  function Panel() {
    const q = useAdminQuery(load, '读取失败', true, { cacheKey: ['members'], ttlMs: 60_000 });
    return <div>{q.data?.join(',')}</div>;
  }
  const one = await mount(<Panel />); const two = await mount(<Panel />);
  await one.unmount();
  await act(async () => { gate.resolve(['乙', '甲']); await flush(); });
  expect(two.el.textContent).toBe('乙,甲');
  expect(load).toHaveBeenCalledTimes(1);
  await two.unmount();
});

test('邮件发送成功和手动刷新分别重读状态并保留服务通道', async () => {
  const status = spyOn(orbitServerApi, 'getMailStatus').mockResolvedValue({provider: 'smtp', counts: {total: 1}} as never);
  spyOn(orbitServerApi, 'listMailTemplates').mockResolvedValue([]);
  const page = await mount(<MailAdminPanel />);
  const button = (text: string) => Array.from(page.el.querySelectorAll('button')).find(el => el.textContent === text)!;
  await act(async () => { button('发信').click(); });
  await act(async () => { page.el.querySelector<HTMLButtonElement>('#sent')!.click(); });
  expect(status).toHaveBeenCalledTimes(2);
  await act(async () => { button('刷新').click(); });
  expect(status).toHaveBeenCalledTimes(3);
  expect(page.el.textContent).toContain('阿里云 DirectMail SMTP');
  await page.unmount();
});


test('同账号复访到期前一毫秒命中，到期展示旧值并共享后台刷新，手动刷新绕过有效期', async () => {
  let now = 20_000;
  spyOn(Date, 'now').mockImplementation(() => now);
  const gate = Promise.withResolvers<string>();
  const load = mock(async () => '甲').mockResolvedValueOnce('甲').mockReturnValueOnce(gate.promise);
  let q!: ReturnType<typeof useAdminQuery<string>>;
  function Panel() {
    q = useAdminQuery(load, '读取失败', true, { cacheKey: ['周统计', {week: '本周'}], ttlMs: 20_000 });
    return <div>{q.data ?? '等待'}</div>;
  }
  const first = await mount(<Panel />); await first.unmount();
  now += 19_999;
  const warm = await mount(<Panel />); expect(warm.el.textContent).toBe('甲'); await warm.unmount();
  expect(load).toHaveBeenCalledTimes(1);
  now++;
  const stale = await mount(<Panel />); const second = await mount(<Panel />);
  expect(stale.el.textContent).toBe('甲'); expect(load).toHaveBeenCalledTimes(2);
  await act(async () => { gate.resolve('乙'); await flush(); });
  expect(second.el.textContent).toBe('乙');
  await act(async () => { q.reload(); }); expect(load).toHaveBeenCalledTimes(3);
  expect(stale.el.textContent).toBe('甲');
  await second.unmount(); await stale.unmount();
});


test('写入定向失效后刷新活跃成员查询，其他域继续命中', async () => {
  const { invalidateAdminCache } = await import('../src/services/queryCache');
  const members = mock(async () => ['甲']);
  const schedule = mock(async () => ['值日']);
  function Panel() {
    const a = useAdminQuery(members, '成员', true, {cacheKey:['members'], ttlMs:60_000});
    const b = useAdminQuery(schedule, '排班', true, {cacheKey:['duty'], ttlMs:60_000});
    return <div>{a.data}{b.data}</div>;
  }
  const page = await mount(<Panel />);
  members.mockResolvedValueOnce(['乙']);
  await act(async () => { invalidateAdminCache('members'); await flush(); });
  expect(page.el.textContent).toBe('乙值日');
  expect(members).toHaveBeenCalledTimes(2); expect(schedule).toHaveBeenCalledTimes(1);
  await page.unmount();
});

test('换账号或撤销队长权限立即清掉旧通道状态，迟到读取不复活', async () => {
  const gate = Promise.withResolvers<never>();
  const status = spyOn(orbitServerApi, 'getMailStatus').mockReturnValueOnce(gate.promise)
    .mockResolvedValue({provider:'dry-run', counts:{pending:0, dead:0}} as never);
  const page = await mount(<CaptainAdminPage />);
  await act(async () => { useOrbitStore.getState().setAuthState(member('乙', true)); await flush(); });
  expect(page.el.textContent).toContain('预演模式');
  await act(async () => { gate.resolve({provider:'smtp', configured:true, counts:{}} as never); await flush(); });
  expect(page.el.textContent).toContain('预演模式');
  expect(page.el.textContent).not.toContain('正式发信');
  await act(async () => { useOrbitStore.getState().setAuthState(member('乙', false)); await flush(); });
  expect(page.el.textContent).toContain('暂无管理权限');
  expect(status).toHaveBeenCalledTimes(2);
  await page.unmount();
  useOrbitStore.getState().setAuthState(useOrbitStore.getInitialState().auth);
});


test('连续十二次切换子页含一次进入邮件，通道状态总计只读一次', async () => {
  const read = spyOn(orbitServerApi, 'getMailStatus').mockResolvedValue({provider:'smtp', counts:{}} as never);
  spyOn(orbitServerApi, 'listMailTemplates').mockResolvedValue([]);
  const page = await mount(<CaptainAdminPage />);
  for (const section of ['attendance', 'weekly-reports', 'duty', 'attendance', 'weekly-reports', 'duty',
    'attendance', 'weekly-reports', 'duty', 'attendance', 'weekly-reports', 'mail'] as const) {
    await act(async () => { useOrbitStore.getState().setCaptainAdminSection(section); await flush(); });
  }
  expect(read).toHaveBeenCalledTimes(1); await page.unmount();
});


for (const code of [401, 403, 503]) test(`管理查询后台返回 ${code} 时按权限决定旧值去留`, async () => {
  let now = 30_000;
  spyOn(Date, 'now').mockImplementation(() => now);
  const load = mock(async () => '已授权的数据');
  function Panel() {
    const q = useAdminQuery(load, '读取失败', true, {cacheKey:['members'], ttlMs:60_000});
    return <div>{q.data || q.error}</div>;
  }
  const first = await mount(<Panel />); await first.unmount(); now += 60_000;
  load.mockRejectedValueOnce(new OrbitHttpError('暂时不可用', code));
  const second = await mount(<Panel />);
  const expected = code === 403 ? '暂时不可用' : '已授权的数据';
  expect(second.el.textContent).toBe(code === 401 ? '登录已失效，请重新登录后再试。' : expected);
  await second.unmount();
  const retry = await mount(<Panel />);
  expect(load).toHaveBeenCalledTimes(3);
  expect(retry.el.textContent).toBe('已授权的数据'); await retry.unmount();
});


test('发件箱列表刷新后顶栏立即反映列表返回的计数', async () => {
  spyOn(orbitServerApi, 'getMailStatus').mockResolvedValue({provider:'smtp', counts:{total:2}} as never);
  spyOn(orbitServerApi, 'listMailTemplates').mockResolvedValue([]);
  const page = await mount(<MailAdminPanel />);
  const tab = Array.from(page.el.querySelectorAll('button')).find(b => b.textContent?.includes('发件箱记录 (2)'))!;
  await act(async () => { tab.click(); });
  await act(async () => { page.el.querySelector<HTMLButtonElement>('#counts')!.click(); });
  expect(page.el.textContent).toContain('发件箱记录 (8)'); await page.unmount();
});


test('通道有效期内切换非邮件子页零请求，到期回到首页重新读取', async () => {
  let now = 10_000;
  spyOn(Date, 'now').mockImplementation(() => now);
  const read = spyOn(orbitServerApi, 'getMailStatus').mockResolvedValue({provider:'smtp', counts:{}} as never);
  const page = await mount(<CaptainAdminPage />);
  await act(async () => { useOrbitStore.getState().setCaptainAdminSection('attendance'); });
  now += 20_000;
  await act(async () => { useOrbitStore.getState().setCaptainAdminSection('weekly-reports'); });
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => { useOrbitStore.getState().setCaptainAdminSection(null); });
  expect(read).toHaveBeenCalledTimes(2); await page.unmount();
});


test('发信成功发生在工作区卸载后，仍更新首页计数且不再加载卸载页模板', async () => {
  const read = spyOn(orbitServerApi, 'getMailStatus').mockResolvedValue({provider:'smtp',counts:{total:1},sentLast24Hours:1} as never);
  const templates = spyOn(orbitServerApi, 'listMailTemplates').mockResolvedValue([]);
  const page = await mount(<CaptainAdminPage />);
  await act(async () => { useOrbitStore.getState().setCaptainAdminSection('mail'); });
  const tab = Array.from(page.el.querySelectorAll('button')).find(b => b.textContent === '发信')!;
  await act(async () => { tab.click(); });
  const sent = delivered!;
  await act(async () => { useOrbitStore.getState().setCaptainAdminSection(null); });
  read.mockResolvedValue({provider:'smtp',counts:{total:2},sentLast24Hours:2} as never);
  await act(async () => { sent(); await flush(); });
  expect(page.el.textContent).toContain('近 24 小时已发 2 封');
  expect(templates).toHaveBeenCalledTimes(1);
  await page.unmount();
});


test('最后一个管理查询消费者卸载后，迟到结果不能写入缓存或供复访复用', async () => {
  const gate = Promise.withResolvers<string>();
  const load = mock(async () => '当前').mockReturnValueOnce(gate.promise);
  function Panel() {
    const q = useAdminQuery(load, '查询', true, {cacheKey:['members'],ttlMs:60_000});
    return <div>{q.data}</div>;
  }
  const page = await mount(<Panel />); await page.unmount();
  gate.resolve('旧结果'); await flush();
  const next = await mount(<Panel />);
  expect(next.el.textContent).toBe('当前'); expect(load).toHaveBeenCalledTimes(2);
  await next.unmount();
});

