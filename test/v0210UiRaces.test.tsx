import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import axios from 'axios';
import { mount, setupDom } from './helpers/queryDom';
import { flush, member, setupOrbit, state } from './helpers/orbitQueries';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import {
  orbitServerApi,
  type MiniAppFnLogEntry,
  type MiniAppSecretSummary,
  type MiniAppVersionFunctionsSource,
} from '../src/services/orbitServerApi';
import * as orbitApi from '../src/services/orbitServerApi';
import { punchApi } from '../src/services/punchApi';
import { OrbitHttpError } from '../src/services/dutySync';
import { orbitQueries } from '../src/services/queryCache';
import { canAccessAdminWorkspace, OrbitPermission as P } from '../src/shared/permissions';
import { getOrbitEndpoints } from '../src/shared/env';
import {
  listLocalDraftTemplates,
  saveLocalTemplateFallback,
  SYSTEM_MAIL_TEMPLATES,
} from '../src/shared/mailTemplates';
import { MailAdminPanel } from '../src/pages/captain-admin/MailAdminPanel';
import { InboxPage } from '../src/pages/inbox';
import { MiniAppFunctionsDialog } from '../src/pages/hub/MiniAppFunctionsDialog';

afterEach(() => mock.restore());

function setupUiEnv() {
  setupDom();
  Object.assign(globalThis, {
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    matchMedia: window.matchMedia.bind(window),
    localStorage: window.localStorage,
  });
  const f = setupOrbit();
  orbitQueries.invalidate();
  return f;
}

test('App 在瞬时网络失败后通过 online/focus/定时同步自动恢复权限，无需新的 IPC 认证事件', async () => {
  const { bridge } = setupUiEnv();
  const timers = new Map<number, Function[]>();
  spyOn(window, 'setInterval').mockImplementation((fn, delay) => {
    const slot = timers.get(delay!) ?? [];
    slot.push(fn as Function);
    timers.set(delay!, slot);
    return Number(delay);
  });
  spyOn(orbitApi, 'connectOrbitWebSocket').mockReturnValue(() => {});
  bridge.auth.getState.mockResolvedValue(member('甲', true));

  const me = spyOn(orbitServerApi, 'fetchCurrentUser')
    .mockRejectedValueOnce(new OrbitHttpError('服务重启中', 503))
    .mockRejectedValueOnce(new OrbitHttpError('仍未恢复', 503))
    .mockResolvedValueOnce({ userId: '甲', permissions: [P.MailManage] });
  spyOn(punchApi, 'fetchCurrentUser').mockRejectedValue(new OrbitHttpError('离线', 503));
  spyOn(punchApi, 'fetchMyTitles').mockResolvedValue({ displayTitles: [], titles: [], hiddenKeys: [] } as never);

  useOrbitStore.setState({
    activeTab: 'products',
    config: { ...useOrbitStore.getState().config, remindersEnabled: false, backdropMotion: false },
  });

  const { App } = await import('../src/app/App');
  const page = await mount(<App />);
  try {
    expect(state().auth.permissions).toEqual([]);
    expect(state().permissionsRetryNeeded).toBe(true);
    expect(canAccessAdminWorkspace(state().auth)).toBe(false);

    // 1. online 事件触发第一次重试（仍失败，继续保持 retryNeeded）
    await act(async () => {
      window.dispatchEvent(new window.Event('online'));
      await flush();
    });
    expect(me).toHaveBeenCalledTimes(2);
    expect(state().permissionsRetryNeeded).toBe(true);
    expect(canAccessAdminWorkspace(state().auth)).toBe(false);

    // 2. focus 事件触发第二次重试 -> 成功恢复管理权限
    await act(async () => {
      window.dispatchEvent(new window.Event('focus'));
      await flush();
    });
    expect(me).toHaveBeenCalledTimes(3);
    expect(state().auth.permissions).toEqual([P.MailManage]);
    expect(state().permissionsRetryNeeded).toBe(false);
    expect(canAccessAdminWorkspace(state().auth)).toBe(true);

    // 3. 恢复后定时同步不再重复拉取权限
    await act(async () => {
      for (const tick of timers.get(60_000) ?? []) await tick();
      await flush();
    });
    expect(me).toHaveBeenCalledTimes(3);
  } finally {
    await page.unmount();
  }
});

test('邮件本地草稿批量同步中途切号时立即中止后续上传且不篡改本地状态', async () => {
  setupUiEnv();
  const apiBase = getOrbitEndpoints().orbitApiBase;
  const scopeA = `${apiBase}::甲`;
  const baseTpl = SYSTEM_MAIL_TEMPLATES[0]!;
  saveLocalTemplateFallback('custom-draft-1', { ...baseTpl, code: 'custom-draft-1', name: '草稿一' }, scopeA);
  saveLocalTemplateFallback('custom-draft-2', { ...baseTpl, code: 'custom-draft-2', name: '草稿二' }, scopeA);

  spyOn(orbitServerApi, 'getMailStatus').mockResolvedValue({
    provider: 'smtp',
    configured: true,
    fromAddress: 'bot@lec.edu',
    sentLast24Hours: 0,
    counts: { total: 0, pending: 0, dead: 0 },
  } as never);
  spyOn(orbitServerApi, 'listMailTemplates').mockResolvedValue(SYSTEM_MAIL_TEMPLATES as never);

  const firstCreate = Promise.withResolvers<unknown>();
  const createSpy = spyOn(orbitServerApi, 'createMailTemplate').mockReturnValueOnce(firstCreate.promise as never);

  useOrbitStore.setState({
    ready: true,
    auth: { ...member('甲', true), permissions: [P.MailManage] },
  });

  const page = await mount(<MailAdminPanel />);
  try {
    const syncBtn = [...page.el.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('同步 2 份本地草稿至云端'),
    )!;
    expect(syncBtn).toBeDefined();

    await act(async () => {
      syncBtn.click();
      await flush();
    });
    expect(createSpy).toHaveBeenCalledTimes(1);

    // 第一条在途时切号到乙
    await act(async () => {
      state().setAuthState({ ...member('乙', true), permissions: [P.MailManage] });
      await flush();
    });
    await act(async () => {
      firstCreate.resolve({});
      await flush();
    });

    // 第二条绝不能以乙的身份上传，甲的本地草稿也不得在切号后被错误清理
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(listLocalDraftTemplates(scopeA).map((d) => d.code).sort()).toEqual(['custom-draft-1', 'custom-draft-2']);
  } finally {
    await page.unmount();
  }
});

test('邮件本地草稿批量同步中途卸载面板时立即中止后续上传', async () => {
  setupUiEnv();
  const apiBase = getOrbitEndpoints().orbitApiBase;
  const scopeA = `${apiBase}::甲`;
  const baseTpl = SYSTEM_MAIL_TEMPLATES[0]!;
  saveLocalTemplateFallback('unmount-draft-1', { ...baseTpl, code: 'unmount-draft-1', name: '草稿甲' }, scopeA);
  saveLocalTemplateFallback('unmount-draft-2', { ...baseTpl, code: 'unmount-draft-2', name: '草稿乙' }, scopeA);

  spyOn(orbitServerApi, 'getMailStatus').mockResolvedValue({
    provider: 'smtp',
    configured: true,
    fromAddress: 'bot@lec.edu',
    sentLast24Hours: 0,
    counts: { total: 0, pending: 0, dead: 0 },
  } as never);
  spyOn(orbitServerApi, 'listMailTemplates').mockResolvedValue(SYSTEM_MAIL_TEMPLATES as never);

  const firstCreate = Promise.withResolvers<unknown>();
  const createSpy = spyOn(orbitServerApi, 'createMailTemplate').mockReturnValueOnce(firstCreate.promise as never);

  useOrbitStore.setState({
    ready: true,
    auth: { ...member('甲', true), permissions: [P.MailManage] },
  });

  const page = await mount(<MailAdminPanel />);
  const syncBtn = [...page.el.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('同步 2 份本地草稿至云端'),
  )!;
  expect(syncBtn).toBeDefined();
  await act(async () => {
    syncBtn.click();
    await flush();
  });
  expect(createSpy).toHaveBeenCalledTimes(1);
  await page.unmount();
  await act(async () => {
    firstCreate.resolve({});
    await flush();
  });
  expect(createSpy).toHaveBeenCalledTimes(1);
});

test('orbitServerApi 通知已读接口对路径参数编码并提交 POST', async () => {
  setupUiEnv();
  const request = spyOn(axios.Axios.prototype, 'request').mockResolvedValue({
    data: {},
    status: 200,
    statusText: 'OK',
    headers: {},
    config: {},
  } as never);
  await orbitServerApi.markNotificationRead('notif/甲');
  expect(request).toHaveBeenCalledWith(expect.objectContaining({
    url: '/api/v1/notifications/notif%2F%E7%94%B2/read',
    method: 'post',
  }));
});

test('InboxPage 切号立即隔离私密通知详情，并防御公告回执乱序响应导致的误提醒', async () => {
  const f = setupUiEnv();
  f.bridge.auth.listStudioMembers.mockResolvedValue({ ok: true, items: [{ name: '甲', id: '甲', social: {}, roles: ['member'] }] });
  const now = new Date().toISOString();
  const privateNotif = {
    id: 'notif-a',
    sourceApp: 'lec-doc',
    eventType: 'doc.edit_request',
    title: '甲的私密审批通知',
    body: '仅账号甲可见的敏感审批正文',
    isRead: false,
    createdAt: now,
  };
  const annA = {
    id: 'ann-a',
    title: '公告甲',
    authorName: '队长',
    createdAt: now,
    readCount: 1,
    totalCount: 3,
    isReadByMe: true,
    contentText: '公告甲正文',
    contentHtml: '<p>公告甲正文</p>',
  };
  const annB = {
    id: 'ann-b',
    title: '公告乙',
    authorName: '队长',
    createdAt: now,
    readCount: 2,
    totalCount: 3,
    isReadByMe: true,
    contentText: '公告乙正文',
    contentHtml: '<p>公告乙正文</p>',
  };
  f.notices.mockResolvedValue([privateNotif] as never);
  f.announcements.mockResolvedValue([annA, annB] as never);

  // 明确失败路径：点开私密通知时标已读请求失败应被吞掉，不影响详情展示与后续切号隔离。
  spyOn(orbitServerApi, 'markNotificationRead').mockRejectedValue(new Error('network unavailable'));
  const receiptsA = Promise.withResolvers<any>();
  const receiptsB = Promise.withResolvers<any>();
  spyOn(orbitServerApi, 'getAnnouncementReceipts').mockImplementation((id: string) =>
    id === 'ann-a' ? receiptsA.promise : receiptsB.promise,
  );
  const remindSpy = spyOn(orbitServerApi, 'remindUnread').mockResolvedValue({ remindedCount: 1 } as never);

  useOrbitStore.setState({
    ready: true,
    auth: { ...member('甲', true), permissions: [P.AnnouncementManage] },
    orbitNotifications: [privateNotif] as never,
    orbitAnnouncements: [annA, annB] as never,
  });

  const page = await mount(<InboxPage />);
  try {
    // 1. 打开账号甲的私密通知详情，切号到乙后必须立即卸载/清空，不能残留甲的敏感正文
    const notifTitle = [...page.el.querySelectorAll('*')].find((el) => el.textContent === '甲的私密审批通知')!;
    await act(async () => {
      notifTitle.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      await flush();
    });
    expect(document.body.textContent).toContain('仅账号甲可见的敏感审批正文');

    f.notices.mockResolvedValue([] as never);
    await act(async () => {
      state().setAuthState({ ...member('乙', true), permissions: [P.AnnouncementManage] });
      await flush();
    });
    expect(document.body.textContent).not.toContain('仅账号甲可见的敏感审批正文');

    // 2. 切到工作室公告，先打开公告甲回执 -> 关闭 -> 打开公告乙回执 -> 乙先返回、甲后返回 -> 点击提醒必须指向乙
    const annTab = [...page.el.querySelectorAll('button')].find((b) => b.textContent?.includes('工作室公告'))!;
    await act(async () => {
      annTab.click();
      await flush();
    });
    const receiptBtnA = [...page.el.querySelectorAll('button')].find((b) => b.textContent?.includes('1/3 已读'))!;
    const receiptBtnB = [...page.el.querySelectorAll('button')].find((b) => b.textContent?.includes('2/3 已读'))!;

    await act(async () => {
      receiptBtnA.click();
      await flush();
    });
    // 直接打开公告乙回执（模拟快速切换目标）
    await act(async () => {
      receiptBtnB.click();
      await flush();
    });
    await act(async () => {
      receiptsB.resolve({
        announcementId: 'ann-b',
        readCount: 2,
        totalCount: 3,
        unreadCount: 1,
        read: [],
        unread: [{ userId: 'u-b', name: '未读成员乙' }],
      });
      await flush();
    });
    // 公告甲迟到响应到达，必须被丢弃
    await act(async () => {
      receiptsA.resolve({
        announcementId: 'ann-a',
        readCount: 1,
        totalCount: 3,
        unreadCount: 2,
        read: [],
        unread: [{ userId: 'u-a', name: '未读成员甲' }],
      });
      await flush();
    });
    const receiptTabs = [...document.querySelectorAll('[role="dialog"] [role="tab"]')];
    expect(receiptTabs.map((tab) => tab.textContent?.trim())).toEqual(['已读 (2)', '未读 (1)']);
    expect(document.body.textContent).not.toContain('未读成员甲');

    const remindBtn = [...document.body.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('提醒未读成员'),
    )!;
    await act(async () => {
      remindBtn.click();
      await flush();
    });
    expect(remindSpy).toHaveBeenCalledTimes(1);
    expect(remindSpy).toHaveBeenCalledWith('ann-b');
  } finally {
    await page.unmount();
  }
});

test('MiniAppFunctionsDialog 丢弃乱序 source/secrets/logs 响应并在切换目标时重置删除确认', async () => {
  setupUiEnv();
  const srcA = Promise.withResolvers<any>();
  const srcB = Promise.withResolvers<any>();
  const secA = Promise.withResolvers<any>();
  const secB = Promise.withResolvers<any>();
  const logA = Promise.withResolvers<any>();
  const logB = Promise.withResolvers<any>();

  spyOn(orbitServerApi, 'getMiniAppFunctionsSource').mockImplementation((appId: string) =>
    appId === 'app-a' ? srcA.promise : srcB.promise,
  );
  spyOn(orbitServerApi, 'listMiniAppSecrets').mockImplementation((appId: string) =>
    appId === 'app-a' ? secA.promise : secB.promise,
  );
  spyOn(orbitServerApi, 'listMiniAppFnLogs').mockImplementation((appId: string) =>
    appId === 'app-a' ? logA.promise : logB.promise,
  );

  const targetA = { appId: 'app-a', appName: '作品甲', versionId: 'v-a', canManage: true, initialTab: 'secrets' as const };
  const targetB = { appId: 'app-b', appName: '作品乙', versionId: 'v-b', canManage: true, initialTab: 'secrets' as const };

  const page = await mount(<MiniAppFunctionsDialog target={targetA} onClose={() => {}} />);
  try {
    // 作品甲先拿到一条密钥并打开删除确认弹窗
    await act(async () => {
      secA.resolve([{ name: 'SECRET_A', updatedBy: '甲', updatedAt: new Date().toISOString() }]);
      await flush();
    });
    const delBtn = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes('删除'))!;
    await act(async () => {
      delBtn.click();
      await flush();
    });
    expect(document.body.textContent).toContain('删除 SECRET_A 后无法恢复');

    // 切换到作品乙：删除确认框必须重置，作品乙先返回，作品甲的迟到 source/logs 不能覆盖作品乙
    await page.render(<MiniAppFunctionsDialog target={targetB} onClose={() => {}} />);
    expect(document.body.textContent).not.toContain('删除 SECRET_A 后无法恢复');

    await act(async () => {
      srcB.resolve({ hasFunctions: true, routes: ['/b'], files: [{ path: 'b.ts', sizeBytes: 12, isBinary: false, source: 'export const app = "B";' }] });
      secB.resolve([{ name: 'SECRET_B', updatedBy: '乙', updatedAt: new Date().toISOString() }]);
      logB.resolve([{ requestId: 'req-b', fnName: 'fnB', status: 200, durationMs: 5, userId: 'u-b', createdAt: new Date().toISOString(), logs: [] }]);
      await flush();
    });

    await act(async () => {
      srcA.resolve({ hasFunctions: true, routes: ['/a'], files: [{ path: 'a.ts', sizeBytes: 12, isBinary: false, source: 'export const app = "A";' }] });
      logA.resolve([{ requestId: 'req-a', fnName: 'fnA', status: 200, durationMs: 9, userId: 'u-a', createdAt: new Date().toISOString(), logs: [] }]);
      await flush();
    });

    expect(document.body.textContent).toContain('SECRET_B');
    expect(document.body.textContent).not.toContain('SECRET_A');

    const sourceTab = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes('源码审查'))!;
    await act(async () => {
      sourceTab.click();
      await flush();
    });
    expect(document.body.textContent).toContain('export const app = "B";');
    expect(document.body.textContent).not.toContain('export const app = "A";');

    const logsTab = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes('调用日志'))!;
    await act(async () => {
      logsTab.click();
      await flush();
    });
    expect(document.body.textContent).toContain('fnB');
    expect(document.body.textContent).not.toContain('fnA');
  } finally {
    await page.unmount();
  }
});

test('MiniAppFunctionsDialog 切号/登出时重挂载并丢弃上一账号迟到响应，HubPage 同步关闭云函数弹窗', async () => {
  setupUiEnv();
  useOrbitStore.setState({
    ready: true,
    auth: { ...member('甲', true), permissions: [P.MiniappManage] },
  });

  const secA = Promise.withResolvers<MiniAppSecretSummary[]>();
  const secB = Promise.withResolvers<MiniAppSecretSummary[]>();
  const secLogout = Promise.withResolvers<MiniAppSecretSummary[]>();
  const srcA = Promise.withResolvers<MiniAppVersionFunctionsSource>();
  const srcB = Promise.withResolvers<MiniAppVersionFunctionsSource>();
  const srcLogout = Promise.withResolvers<MiniAppVersionFunctionsSource>();
  const logA = Promise.withResolvers<MiniAppFnLogEntry[]>();
  const logB = Promise.withResolvers<MiniAppFnLogEntry[]>();
  const logLogout = Promise.withResolvers<MiniAppFnLogEntry[]>();

  let callIndex = 0;
  spyOn(orbitServerApi, 'getMiniAppFunctionsSource').mockImplementation(() => {
    callIndex += 1;
    if (callIndex === 1) return srcA.promise;
    if (callIndex === 2) return srcB.promise;
    return srcLogout.promise;
  });
  let secCall = 0;
  spyOn(orbitServerApi, 'listMiniAppSecrets').mockImplementation(() => {
    secCall += 1;
    if (secCall === 1) return secA.promise;
    if (secCall === 2) return secB.promise;
    return secLogout.promise;
  });
  let logCall = 0;
  spyOn(orbitServerApi, 'listMiniAppFnLogs').mockImplementation(() => {
    logCall += 1;
    if (logCall === 1) return logA.promise;
    if (logCall === 2) return logB.promise;
    return logLogout.promise;
  });

  const target = {
    appId: 'app-shared',
    appName: '共享作品',
    versionId: 'v-1',
    canManage: true,
    initialTab: 'secrets' as const,
  };
  const page = await mount(<MiniAppFunctionsDialog target={target} onClose={() => {}} />);
  try {
    expect(secCall).toBe(1);

    // 账号甲的请求仍在途时切换到账号乙：scope 变化应强制重挂载并重新拉取
    await act(async () => {
      state().setAuthState({ ...member('乙', true), permissions: [P.MiniappManage] });
      await flush();
    });
    expect(secCall).toBe(2);

    // 账号甲的迟到响应先到达，必须被丢弃
    await act(async () => {
      secA.resolve([{ name: 'STALE_SECRET_A', updatedBy: '甲', updatedAt: new Date().toISOString() }]);
      srcA.resolve({ hasFunctions: true, routes: ['/stale'], files: [] });
      logA.resolve([
        {
          requestId: 'stale-req',
          fnName: 'staleFn',
          status: 200,
          durationMs: 1,
          userId: '甲',
          createdAt: new Date().toISOString(),
          logs: [],
        },
      ]);
      await flush();
    });
    expect(document.body.textContent).not.toContain('STALE_SECRET_A');

    // 账号乙正常响应到达后展示乙的数据
    await act(async () => {
      secB.resolve([{ name: 'FRESH_SECRET_B', updatedBy: '乙', updatedAt: new Date().toISOString() }]);
      srcB.resolve({ hasFunctions: true, routes: ['/fresh'], files: [] });
      logB.resolve([]);
      await flush();
    });
    expect(document.body.textContent).toContain('FRESH_SECRET_B');

    // 登出后 scope 再次变化，重挂载清空乙的密钥列表，不得残留展示
    await act(async () => {
      state().setAuthState({ authenticated: false, profile: null, permissions: [] });
      await flush();
    });
    expect(document.body.textContent).not.toContain('FRESH_SECRET_B');
  } finally {
    await page.unmount();
  }

  // 验证 HubPage 在切号/登出时自动清空 fnDialogTarget 关闭云函数弹窗
  const hubSource = [
    readFileSync(new URL('../src/pages/hub/index.tsx', import.meta.url), 'utf8'),
    readFileSync(new URL('../src/pages/hub/hooks/useHubWorkspaceState.tsx', import.meta.url), 'utf8'),
  ].join('\n');
  expect(hubSource).toMatch(/useLayoutEffect\(\(\)\s*=>\s*\{\s*setFnDialogTarget\(null\);\s*\},\s*\[scope\]\)/);
});

test('SchedulePage 快捷设置浮层使用无玻璃 plain-slider，杜绝玻璃叠玻璃', async () => {
  const plainSlider = await import('@lec-space/ui/plain-slider');
  expect(typeof plainSlider.Slider).toBe('function');
  const source = readFileSync(new URL('../src/pages/schedule/index.tsx', import.meta.url), 'utf8');
  expect(source).toContain("import { Slider } from '@lec-space/ui/plain-slider';");
  expect(source).not.toContain('GlassSlider');
});
