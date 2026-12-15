import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { OrbitPermission as ServerPermission } from '../server/src/modules/auth/auth.types';
import { CaptainPanelKey } from '../src/shared/business-enums';
import {
  ADMIN_PANEL_PERMISSIONS, canAccessAdminWorkspace, hasAnyOrbitPermission,
  hasOrbitPermission, OrbitPermission as P, resolveEffectivePermissions,
} from '../src/shared/permissions';
import { orbitServerApi } from '../src/services/orbitServerApi';
import { punchApi } from '../src/services/punchApi';
import { accountScope } from '../src/services/queryCache';
import { OrbitHttpError } from '../src/services/dutySync';
import { flush, guest, member, setupOrbit, state } from './helpers/orbitQueries';

afterEach(() => mock.restore());

test('直接读取服务端权限枚举，十六个权限名称和值与桌面端完全一致', () => {
  expect(Object.keys(P)).toHaveLength(16);
  expect(P).toEqual(ServerPermission);
  expect(Object.keys(ADMIN_PANEL_PERMISSIONS).sort()).toEqual(Object.values(CaptainPanelKey).sort());
});

test('旧版服务按工作室精确匹配角色并合并去重，旧管理员仅获得队务权限', () => {
  const auth = member('甲', true);
  const roles = (...organizationRoles: string[]) => ({ ...auth, profile: { ...auth.profile!, organizationRoles } });
  const grants = (role: string) => resolveEffectivePermissions(roles(role));
  expect(grants('studio-admin')).toEqual(Object.values(P));
  expect(grants('captain')).toEqual([
    P.AnnouncementManage, P.CalendarManage, P.DutyManage, P.MailManage, P.PunchAttendanceManage,
    P.PunchMemberManage, P.PunchReportManage, P.PunchNoticeSend,
  ]);
  for (const role of ['lec-studio:captain', 'lec-captain', 'senior-captain', 'admin']) {
    expect(grants(role)).toEqual(grants('captain'));
  }
  expect(resolveEffectivePermissions(auth)).toEqual(grants('captain'));
  expect(grants('maintainer')).toEqual([P.MiniappReview, P.MiniappManage, P.PunchNetworkManage, P.CapsuleRead, P.CapsulePublish]);
  expect(grants('release-ops')).toEqual([P.PunchNetworkManage, P.CapsuleRead, P.CapsulePublish, P.CapsuleRollback]);
  expect(grants('economy-admin')).toEqual([P.EconomyAdmin, P.PunchLedgerManage]);
  const combined = roles('其他组织:studio-admin', 'lec-studio:maintainer', 'release-ops');
  expect(resolveEffectivePermissions(combined)).toEqual([...grants('maintainer'), P.CapsuleRollback]);
  expect(resolveEffectivePermissions({ ...roles('其他组织:captain'), isAdmin: false })).toEqual([]);
  expect(resolveEffectivePermissions({ ...roles('studio-admin'), permissions: [] })).toEqual([]);
  const multi = roles('studio-admin');
  multi.profile.organizations = ['lec-studio', '其他组织'];
  expect(resolveEffectivePermissions(multi)).toEqual([]);
  multi.profile.organizationRoles = ['lec-studio:economy-admin'];
  expect(resolveEffectivePermissions(multi)).toEqual(grants('economy-admin'));
  expect(resolveEffectivePermissions({ ...guest, permissions: [P.MailManage] })).toEqual([]);
});

test('仅有模块操作权限不能进入管理中心，明确授权覆盖旧身份并参与账号缓存隔离', () => {
  const auth = { ...member('甲', true), permissions: [P.MiniappReview, P.CalendarManage] };
  expect(hasOrbitPermission(auth, P.MailManage)).toBe(false);
  expect(hasAnyOrbitPermission(auth, [P.MailManage, P.CalendarManage])).toBe(true);
  expect(canAccessAdminWorkspace(auth)).toBe(false);
  expect(accountScope(auth, 0)).toEqual(accountScope({ ...auth, permissions: [P.CalendarManage, P.MiniappReview] }, 0));
  expect(accountScope(auth, 0)).not.toEqual(accountScope({ ...auth, permissions: [] }, 0));
  expect(accountScope(member(), 0)).not.toEqual(accountScope({ ...member(), permissions: [] }, 0));
});

test('启动读取伴程权限，显式空数组阻止兜底，认证推送可从打卡接口恢复授权', async () => {
  const { bridge } = setupOrbit();
  bridge.auth.getState.mockResolvedValue(member('甲', true));
  const me = spyOn(orbitServerApi, 'fetchCurrentUser').mockResolvedValueOnce({ userId: '甲', permissions: [] });
  const punch = spyOn(punchApi, 'fetchCurrentUser').mockResolvedValue({ id: '本地编号', permissions: [P.PunchNetworkManage] });
  await state().bootstrap();
  expect(state().auth.permissions).toEqual([]);
  expect(punch).not.toHaveBeenCalled();
  me.mockRejectedValueOnce(new OrbitHttpError('旧服务没有此路由', 404));
  state().setAuthState(member('乙'));
  await flush();
  expect(state().auth.permissions).toEqual([P.PunchNetworkManage]);
  me.mockRejectedValueOnce(new OrbitHttpError('禁止访问', 403));
  state().setAuthState(member('乙', true));
  await flush();
  expect(state().auth.permissions).toEqual([]);
  expect(punch).toHaveBeenCalledTimes(1);
  state().setAuthState(guest);
  expect(state().auth.permissions).toBeUndefined();
});

test('权限读取期间不按旧角色放行，迟到响应不得污染新会话', async () => {
  const { bridge } = setupOrbit();
  bridge.auth.getState.mockResolvedValue(member('甲', true));
  const late = Promise.withResolvers<{ userId: string; permissions: P[] }>();
  spyOn(orbitServerApi, 'fetchCurrentUser').mockReturnValueOnce(late.promise);
  await state().bootstrap();
  expect(canAccessAdminWorkspace(state().auth)).toBe(false);
  state().setAuthState({ ...member('乙'), permissions: [P.EconomyAdmin] });
  late.resolve({ userId: '甲', permissions: [P.MailManage] });
  await flush();
  expect(state().auth.permissions).toEqual([P.EconomyAdmin]);
  state().setAuthState(guest);
});

test('相同身份推送保留缓存，服务端撤销权限后立即切换账号作用域', async () => {
  setupOrbit();
  const me = spyOn(orbitServerApi, 'fetchCurrentUser').mockResolvedValue({ userId: '甲', permissions: [P.MailManage] });
  await state().bootstrap();
  await flush();
  const epoch = state().authEpoch;
  state().setAuthState(member());
  await flush();
  expect(state().authEpoch).toBe(epoch);
  expect(state().auth.permissions).toEqual([P.MailManage]);
  me.mockResolvedValueOnce({ userId: '甲', permissions: [] });
  state().setAuthState(member());
  await flush();
  expect(state().authEpoch).toBe(epoch + 1);
  expect(state().auth.permissions).toEqual([]);
  state().setAuthState(guest);
});

test('两端旧服务缺少字段时才按组织角色兜底，跨账号的打卡身份不得放行', async () => {
  const { bridge } = setupOrbit();
  bridge.auth.getState.mockResolvedValue(member('甲', true));
  await state().bootstrap();
  await flush();
  expect(state().auth.permissions).toBeUndefined();
  expect(hasOrbitPermission(state().auth, P.DutyManage)).toBe(true);
  spyOn(punchApi, 'fetchCurrentUser').mockResolvedValue({ id: '编号', lecUserId: '甲', permissions: [P.MailManage] });
  state().setAuthState(member('乙', true));
  await flush();
  expect(state().auth.permissions).toEqual([]);
  state().setAuthState(guest);
});

test('瞬时网络失败保守收起管理入口并标记重试，syncStaleData 恢复权限且合并重复唤醒，401/403 不重试', async () => {
  const { bridge } = setupOrbit();
  bridge.auth.getState.mockResolvedValue(member('甲', true));
  const me = spyOn(orbitServerApi, 'fetchCurrentUser').mockRejectedValueOnce(new OrbitHttpError('服务暂不可用', 503));
  const punch = spyOn(punchApi, 'fetchCurrentUser').mockRejectedValueOnce(new OrbitHttpError('网络超时', 503));
  await state().bootstrap();
  await flush();
  expect(state().auth.permissions).toEqual([]);
  expect(canAccessAdminWorkspace(state().auth)).toBe(false);
  expect(state().permissionsRetryNeeded).toBe(true);

  const retryGate = Promise.withResolvers<{ userId: string; permissions: P[] }>();
  me.mockReturnValueOnce(retryGate.promise);
  state().syncStaleData(0);
  // 请求在途时重复唤醒不会重复发起权限查询
  state().syncStaleData(0);
  expect(me).toHaveBeenCalledTimes(2);
  expect(canAccessAdminWorkspace(state().auth)).toBe(false);
  retryGate.resolve({ userId: '甲', permissions: [P.MailManage] });
  await flush();
  expect(state().auth.permissions).toEqual([P.MailManage]);
  expect(canAccessAdminWorkspace(state().auth)).toBe(true);
  expect(state().permissionsRetryNeeded).toBe(false);

  // 明确 403 拒绝后不再自动重试
  me.mockRejectedValueOnce(new OrbitHttpError('无权访问', 403));
  state().setAuthState(member('乙', true));
  await flush();
  expect(state().auth.permissions).toEqual([]);
  expect(state().permissionsRetryNeeded).toBe(false);
  const callsAfter403 = me.mock.calls.length;
  state().syncStaleData(0);
  await flush();
  expect(me).toHaveBeenCalledTimes(callsAfter403);
  expect(punch).toHaveBeenCalledTimes(1);
  state().setAuthState(guest);
});

test('权限重试期间切换账号会抛弃旧会话迟到响应，同账号刷新瞬时失败后也可自动恢复', async () => {
  const { bridge } = setupOrbit();
  bridge.auth.getState.mockResolvedValue(member('甲', true));
  const me = spyOn(orbitServerApi, 'fetchCurrentUser').mockResolvedValueOnce({ userId: '甲', permissions: [P.MailManage] });
  const punch = spyOn(punchApi, 'fetchCurrentUser').mockRejectedValue(new OrbitHttpError('网络错误', 503));
  await state().bootstrap();
  await flush();
  expect(state().auth.permissions).toEqual([P.MailManage]);

  // 同账号令牌刷新遇到瞬时网络错误 -> 保守清空并标记重试
  me.mockRejectedValueOnce(new OrbitHttpError('网关超时', 504));
  state().setAuthState(member('甲', true));
  await flush();
  expect(state().auth.permissions).toEqual([]);
  expect(state().permissionsRetryNeeded).toBe(true);

  // 重试途中切号到乙，甲的迟到权限不得污染乙
  const staleRetry = Promise.withResolvers<{ userId: string; permissions: P[] }>();
  me.mockReturnValueOnce(staleRetry.promise);
  state().syncStaleData(0);
  me.mockResolvedValueOnce({ userId: '乙', permissions: [P.EconomyAdmin] });
  state().setAuthState(member('乙'));
  await flush();
  staleRetry.resolve({ userId: '甲', permissions: [P.MailManage] });
  await flush();
  expect(state().auth.profile?.subject).toBe('乙');
  expect(state().auth.permissions).toEqual([P.EconomyAdmin]);
  expect(punch.mock.calls.length).toBeGreaterThanOrEqual(1);
  state().setAuthState(guest);
});
