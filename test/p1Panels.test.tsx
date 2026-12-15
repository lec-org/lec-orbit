import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { act } from 'react';
import { mount, setupDom } from './helpers/queryDom';
import { holdOverview, member, setupOrbit, flush } from './helpers/orbitQueries';
import { AttendanceAdminPanel } from '../src/pages/captain-admin/AttendanceAdminPanel';
import { LedgerAdminPanel } from '../src/pages/captain-admin/LedgerAdminPanel';
import { MembersAdminPanel } from '../src/pages/captain-admin/MembersAdminPanel';
import { punchApi } from '../src/services/punchApi';
import { overviewTransport } from '../src/services/overview';
import { invalidateAdminCache, orbitQueries, queryKey } from '../src/services/queryCache';
import { selectAccountScope, useOrbitStore } from '../src/stores/useOrbitStore';

afterEach(() => mock.restore());
const admin = { ...member('超管'), profile: { ...member('超管').profile!, organizationRoles: ['studio-admin'] } };
const people = [
  {
    id: '甲',
    memberKey: '签名',
    displayName: '测试成员甲',
    role: 'member',
    status: 'active',
    enrollYear: 2026,
    username: '成员甲',
  },
];
const durations = { items: [], week: '2026-W48', summary: { requiredCount: 2, qualifiedCount: 1 } };

function setupPendingAdminOverview(route: string) {
  setupDom();
  setupOrbit();
  orbitQueries.invalidate();
  useOrbitStore.setState({ auth: admin });
  return holdOverview(route);
}

test('考勤面板卸载后聚合返回 404，成员与周时长均不回退', async () => {
  const route = '/admin/attendance/overview';
  const overview = setupPendingAdminOverview(route);
  const roster = spyOn(punchApi, 'fetchAdminMembers').mockResolvedValue([]);
  const weekly = spyOn(punchApi, 'fetchAdminWeeklyDurations').mockResolvedValue(durations as never);
  const page = await mount(<AttendanceAdminPanel />);
  expect(overview.requests).toEqual([route]);
  await page.unmount();
  overview.missing();
  await flush();
  expect([roster, weekly].map(read => read.mock.calls.length)).toEqual([0, 0]);
});

test('切到记录核查后聚合返回 404，继续读取共用名单并停止周时长回退', async () => {
  const route = '/admin/attendance/overview';
  const overview = setupPendingAdminOverview(route);
  const key = queryKey(selectAccountScope(useOrbitStore.getState()), 'admin/members', []);
  const roster = spyOn(punchApi, 'fetchAdminMembers').mockResolvedValue(people as never);
  const weekly = spyOn(punchApi, 'fetchAdminWeeklyDurations').mockResolvedValue(durations as never);
  const page = await mount(<AttendanceAdminPanel />);
  try {
    expect(overview.requests).toEqual([route]);
    const tab = [...page.el.querySelectorAll('button')].find(b => b.textContent?.includes('记录核查'))!;
    await act(async () => { tab.click(); await flush(); });
    await act(async () => { overview.missing(); await flush(); });
    expect([roster, weekly].map(read => read.mock.calls.length)).toEqual([1, 0]);
    expect(orbitQueries.peek(key)?.value).toEqual(people);
  } finally { await page.unmount(); }
});

for (const legacy of [false, true]) {
  test(`考勤面板卸载后收到${legacy ? '旧接口' : '聚合'}名单不写缓存，成员页重新请求`, async () => {
    const route = '/admin/attendance/overview';
    const overview = setupPendingAdminOverview(route);
    const key = queryKey(selectAccountScope(useOrbitStore.getState()), 'admin/members', []);
    const pendingMembers = Promise.withResolvers<Awaited<ReturnType<typeof punchApi.fetchAdminMembers>>>();
    const fresh = [{ ...people[0], displayName: '新名单成员' }];
    const roster = spyOn(punchApi, 'fetchAdminMembers').mockResolvedValue(fresh as never);
    if (legacy) roster.mockReturnValueOnce(pendingMembers.promise);
    spyOn(punchApi, 'fetchAdminWeeklyDurations').mockResolvedValue(durations as never);
    const page = await mount(<AttendanceAdminPanel />);
    expect(overview.requests).toEqual([route]);
    if (legacy) await act(async () => { overview.missing(); await flush(); });
    expect(roster).toHaveBeenCalledTimes(Number(legacy));
    await page.unmount();
    expect(orbitQueries.peek(key)).toBeUndefined();
    if (legacy) pendingMembers.resolve(people as never);
    else overview.succeed({ members: { items: people }, weeklyDurations: durations });
    await flush();
    expect(orbitQueries.peek(key)).toBeUndefined();
    const membersPage = await mount(<MembersAdminPanel />);
    try {
      expect(roster).toHaveBeenCalledTimes(Number(legacy) + 1);
      expect(membersPage.el.textContent).toContain('新名单成员');
      expect(membersPage.el.textContent).not.toContain('测试成员甲');
    } finally { await membersPage.unmount(); }
  });
}

test('账本面板卸载后聚合返回 404，汇总、明细与趋势均不回退', async () => {
  const route = '/team-ledger/admin/overview';
  const overview = setupPendingAdminOverview(route);
  const summary = spyOn(punchApi, 'fetchAdminLedgerSummary').mockResolvedValue({} as never);
  const entries = spyOn(punchApi, 'fetchAdminLedgerEntries').mockResolvedValue([]);
  const trend = spyOn(punchApi, 'fetchAdminLedgerTrend').mockResolvedValue([]);
  const page = await mount(<LedgerAdminPanel />);
  expect(overview.requests).toEqual([route]);
  // 明细仍在探测路由时切到趋势，两个视图都在等待同一次能力探测。
  const tab = [...page.el.querySelectorAll('button')].find(b => b.textContent?.includes('收支趋势'))!;
  await act(async () => { tab.click(); await flush(); });
  await page.unmount();
  overview.missing();
  await flush();
  expect([summary, entries, trend].map(read => read.mock.calls.length)).toEqual([0, 0, 0]);
});

for (const aggregate of [true, false]) {
  const mode = aggregate ? '聚合服务' : '旧服务';
  test(mode + '时长页回填成员缓存，核查未选人不发明细请求', async () => {
    setupDom();
    setupOrbit();
    orbitQueries.invalidate();
    useOrbitStore.setState({ auth: admin });
    const roster = spyOn(punchApi, 'fetchAdminMembers').mockResolvedValue(people as never);
    const weekly = spyOn(punchApi, 'fetchAdminWeeklyDurations').mockResolvedValue(durations as never);
    const records = spyOn(punchApi, 'fetchMemberRecords').mockResolvedValue({ items: [] } as never);
    const probe = spyOn(overviewTransport, 'read').mockReturnValue(
      aggregate ? Promise.resolve({ members: { items: people }, weeklyDurations: durations }) : undefined,
    );
    const page = await mount(<AttendanceAdminPanel />);
    try {
      expect(page.el.textContent).toContain('1 / 2');
      expect(probe).toHaveBeenCalledTimes(1);
      expect(roster).toHaveBeenCalledTimes(Number(!aggregate));
      expect(weekly).toHaveBeenCalledTimes(Number(!aggregate));
      const button = [...page.el.querySelectorAll('button')].find((b) => b.textContent?.includes('记录核查'))!;
      await act(async () => {
        button.click();
        await flush();
      });
      expect(records).not.toHaveBeenCalled();
      await page.render(<MembersAdminPanel />);
      expect(page.el.textContent).toContain('测试成员甲');
      expect(roster).toHaveBeenCalledTimes(Number(!aggregate));
    } finally {
      await page.unmount();
    }
  });

  test(mode + '账本切换视图只加载对应明细或趋势并保留分转元', async () => {
    setupDom();
    setupOrbit();
    orbitQueries.invalidate();
    useOrbitStore.setState({ auth: admin });
    const summary = { incomeCents: 197, expenseCents: 0, netCents: 197, entryCount: 1 };
    const entries = [
      {
        id: '一',
        occurredAt: '2026-12-03T11:10:00Z',
        amountCents: 197,
        type: 'income',
        category: '活动',
        status: 'voided',
        voidReason: '重复登记',
      },
    ];
    const sum = spyOn(punchApi, 'fetchAdminLedgerSummary').mockResolvedValue(summary as never);
    const items = spyOn(punchApi, 'fetchAdminLedgerEntries').mockResolvedValue(entries as never);
    const trend = spyOn(punchApi, 'fetchAdminLedgerTrend').mockResolvedValue([]);
    const request = spyOn(overviewTransport, 'read').mockImplementation((_client, _base, _path, params) => {
      if (!aggregate) return undefined;
      return Promise.resolve((params as { view: string }).view === 'entries'
        ? { summary, entries: { items: entries } }
        : { summary, trend: { items: [] } });
    });
    const page = await mount(<LedgerAdminPanel />);
    try {
      expect(page.el.textContent).toContain('1.97');
      expect(page.el.textContent).toContain('重复登记');
      const tab = [...page.el.querySelectorAll('button')].find((b) => b.textContent?.includes('收支趋势'))!;
      await act(async () => {
        tab.click();
        await flush();
      });
      expect(page.el.textContent).toContain('该范围没有收支数据');
      expect(request).toHaveBeenCalledTimes(2);
      expect(sum).toHaveBeenCalledTimes(aggregate ? 0 : 2);
      expect(items).toHaveBeenCalledTimes(Number(!aggregate));
      expect(trend).toHaveBeenCalledTimes(Number(!aggregate));
    } finally {
      await page.unmount();
    }
  });
}

test('账本旧服务汇总失败仍可核查明细', async () => {
  setupDom();
  setupOrbit();
  orbitQueries.invalidate();
  useOrbitStore.setState({ auth: admin });
  spyOn(punchApi, 'fetchAdminLedgerSummary').mockRejectedValue(new Error('汇总暂不可用'));
  spyOn(punchApi, 'fetchAdminLedgerEntries').mockResolvedValue([
    { id: '一', type: 'income', amountCents: 199, status: 'active', category: '独立明细' },
  ] as never);
  const page = await mount(<LedgerAdminPanel />);
  try {
    expect(page.el.textContent).toContain('汇总暂不可用');
    expect(page.el.textContent).toContain('独立明细');
  } finally {
    await page.unmount();
  }
});

test('账本日期倒置时零读取，恢复有效日期及记账、作废、冲正分别重载一次', async () => {
  setupDom();
  setupOrbit();
  orbitQueries.invalidate();
  useOrbitStore.setState({ auth: admin });
  const dates = await import('@lec-space/ui/date-picker');
  const controls = await import('@lec-space/ui/input');
  const dialogs = await import('../src/components/ui');
  spyOn(dates, 'DatePicker').mockImplementation(({ onValueChange, ...p }: any) => (
    <input aria-label={p['aria-label']} onInput={(e) => onValueChange(e.currentTarget.value)} />
  ));
  spyOn(controls, 'Input').mockImplementation(({ onValueChange, ...p }: any) => (
    <input {...p} onInput={(e) => onValueChange(e.currentTarget.value)} />
  ));
  spyOn(controls, 'Textarea').mockImplementation(({ onValueChange, ...p }: any) => (
    <textarea {...p} onInput={(e) => onValueChange(e.currentTarget.value)} />
  ));
  spyOn(dialogs, 'OrbitModalDialog').mockImplementation(({ children, footer }: any) => (
    <div>
      {children}
      {footer}
    </div>
  ));
  const create = spyOn(punchApi, 'createAdminLedgerEntry').mockResolvedValue({} as never);
  const revoke = spyOn(punchApi, 'voidAdminLedgerEntry').mockResolvedValue({} as never);
  const reverse = spyOn(punchApi, 'reverseAdminLedgerEntry').mockResolvedValue({} as never);
  const probe = spyOn(overviewTransport, 'read').mockResolvedValue({
    summary: { incomeCents: 199, expenseCents: 0, netCents: 199, entryCount: 1 },
    entries: { items: [{ id: '一', type: 'income', status: 'active', category: '项目', amountCents: 199 }] },
  });
  const page = await mount(<LedgerAdminPanel />);
  const input = async (selector: string, value: string) =>
    act(async () => {
      const el = page.el.querySelector<HTMLInputElement>(selector)!;
      el.value = value;
      el.dispatchEvent(new window.Event('input', { bubbles: true }));
      await flush();
    });
  const click = async (label: string) =>
    act(async () => {
      const el = [...page.el.querySelectorAll('button')].find((b) => b.textContent === label)!;
      expect(el.disabled, label).toBe(false);
      el.click();
      await flush();
    });
  try {
    await input('[aria-label="开始日期"]', '2026-12-03');
    expect(probe).toHaveBeenCalledTimes(2);
    await input('[aria-label="结束日期"]', '2026-12-01');
    expect(page.el.textContent).toContain('结束日期须晚于或等于开始日期');
    expect(probe).toHaveBeenCalledTimes(2);
    await input('[aria-label="结束日期"]', '2026-12-04');
    expect(probe).toHaveBeenCalledTimes(3);
    await click('新增记账');
    await input('[inputmode="decimal"]', '1.99');
    await input('[list="ledger-categories"]', '项目');
    await click('确认记账');
    expect(create.mock.calls[0]?.[0].amountCents).toBe(199);
    expect(probe).toHaveBeenCalledTimes(4);
    await click('作废');
    await input('textarea[rows="3"]', '重复登记');
    await click('确认作废');
    expect(revoke.mock.calls[0]).toEqual(['一', '重复登记']);
    expect(probe).toHaveBeenCalledTimes(5);
    await click('冲正');
    await click('确认冲正');
    expect(reverse.mock.calls[0]?.[0]).toBe('一');
    expect(probe).toHaveBeenCalledTimes(6);
  } finally {
    await page.unmount();
  }
});

test('成员变更后在二十秒内重访时长页仍重新读取，回填新名单', async () => {
  setupDom();
  setupOrbit();
  orbitQueries.invalidate();
  useOrbitStore.setState({ auth: admin });
  const request = spyOn(overviewTransport, 'read').mockResolvedValue({
    members: { items: people },
    weeklyDurations: durations,
  });
  const first = await mount(<AttendanceAdminPanel />);
  await first.unmount();
  invalidateAdminCache('members');
  const second = await mount(<AttendanceAdminPanel />);
  try {
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    await second.unmount();
  }
});

test('单考勤权限快速切到记录核查时保留聚合在途名单，不调用成员管理接口', async () => {
  const route = '/admin/attendance/overview';
  const overview = setupPendingAdminOverview(route);
  const { OrbitPermission } = await import('../src/shared/permissions');
  useOrbitStore.setState({ auth: { ...member('考勤员'), permissions: [OrbitPermission.PunchAttendanceManage] } });
  const roster = spyOn(punchApi, 'fetchAdminMembers').mockResolvedValue([]);
  const page = await mount(<AttendanceAdminPanel />);
  try {
    expect(overview.requests).toEqual([route]);
    const tab = [...page.el.querySelectorAll('button')].find((b) => b.textContent?.includes('记录核查'))!;
    await act(async () => {
      tab.click();
      await flush();
    });
    expect(roster).not.toHaveBeenCalled();
    await act(async () => {
      overview.succeed({ members: { items: people }, weeklyDurations: durations });
      await flush();
    });
    expect(roster).not.toHaveBeenCalled();
    const key = queryKey(selectAccountScope(useOrbitStore.getState()), 'admin/members', []);
    expect(orbitQueries.peek(key)?.value).toEqual(people);
    expect(page.el.textContent).toContain('核查成员');
  } finally {
    await page.unmount();
  }
});

test('单考勤权限聚合接口失败后在调时子页提供重试入口，重试仍走聚合接口', async () => {
  setupDom();
  setupOrbit();
  orbitQueries.invalidate();
  const { OrbitPermission } = await import('../src/shared/permissions');
  useOrbitStore.setState({ auth: { ...member('考勤员'), permissions: [OrbitPermission.PunchAttendanceManage] } });
  const roster = spyOn(punchApi, 'fetchAdminMembers').mockResolvedValue([]);
  const probe = spyOn(overviewTransport, 'read')
    .mockRejectedValueOnce(new Error('聚合接口临时异常'))
    .mockRejectedValueOnce(new Error('聚合接口临时异常'))
    .mockResolvedValueOnce({ members: { items: people }, weeklyDurations: durations });
  const page = await mount(<AttendanceAdminPanel />);
  try {
    const tab = [...page.el.querySelectorAll('button')].find((b) => b.textContent?.includes('本周调时'))!;
    await act(async () => {
      tab.click();
      await flush();
    });
    expect(page.el.textContent).toContain('聚合接口临时异常');
    expect(roster).not.toHaveBeenCalled();
    const retryBtn = [...page.el.querySelectorAll('button')].find((b) => b.textContent === '重试')!;
    expect(retryBtn).toBeDefined();
    await act(async () => {
      retryBtn.click();
      await flush();
    });
    expect(probe).toHaveBeenCalledTimes(3);
    expect(roster).not.toHaveBeenCalled();
    const key = queryKey(selectAccountScope(useOrbitStore.getState()), 'admin/members', []);
    expect(orbitQueries.peek(key)?.value).toEqual(people);
  } finally {
    await page.unmount();
  }
});
