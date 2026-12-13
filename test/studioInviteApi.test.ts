import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { getOrbitEndpoints } from '../src/shared/env';
import type { AuthService as DesktopAuthService } from '../electron/auth/authService';
mock.module('electron', () => ({ BrowserWindow: class {}, powerMonitor: {}, session: {}, shell: {} }));
const { AuthService } = await import('../electron/auth/authService');

// Stub only identity and transport. Exercise the desktop service used by the IPC handlers.
function setup(captain = true) {
  const service = Object.create(AuthService.prototype) as DesktopAuthService;
  spyOn(service, 'getState').mockReturnValue({ authenticated: true, profile: null, isStudioMember: true, isAdmin: captain });
  const token = spyOn(service, 'getApiToken').mockResolvedValue('test-access');
  const http = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ items: [] }));
  return { service, token, http };
}
afterEach(() => mock.restore());

const invite = { id: 'test', code: 'LEC-TEST', label: '录取', status: 'active', usedCount: 0,
  maxUses: null, expiresAt: null, allowedStudentNumbers: [] };

test('桌面权限识别 LecSSO 裸角色和本组织角色，兼容旧队长名', () => {
  const org = getOrbitEndpoints().ssoOrganizationId;
  const service = Object.create(AuthService.prototype) as DesktopAuthService;
  const profile = { organizations: [org], organizationRoles: [] as string[] };
  Object.assign(service, { profile, tokenCache: new Map() });
  for (const role of ['captain', 'admin', 'lec-captain']) {
    for (const wireValue of [role, org + ':' + role]) {
      profile.organizationRoles = [wireValue];
      expect(service.getState().isAdmin).toBe(true);
    }
  }
  for (const role of ['member', '其他组织:admin', org + ':senior-captain']) {
    profile.organizationRoles = [role];
    expect(service.getState().isAdmin).toBe(false);
  }
});

test('异常成功响应不能变成可复制的无效注册链接或导致列表渲染崩溃', async () => {
  const { service, http } = setup();
  http.mockResolvedValueOnce(Response.json({ items: [{...invite, allowedStudentNumbers: null}] }));
  await expect(service.listStudioInvites()).rejects.toThrow('数据格式');
  http.mockResolvedValueOnce(Response.json({ id: 'test' }, {status: 201}));
  await expect(service.createStudioInvite({ label: '录取', expiresInDays: null, maxUses: null, allowedStudentNumbers: null })).rejects.toThrow('数据格式');
});

test('普通成员的列表、创建和作废请求不会取令牌或发起网络调用', async () => {
  const { service, token, http } = setup(false);
  await expect(service.listStudioInvites()).rejects.toThrow('成员管理权限');
  await expect(service.createStudioInvite({label: '秋招', maxUses: null, expiresInDays: null, allowedStudentNumbers: null})).rejects.toThrow('成员管理权限');
  await expect(service.revokeStudioInvite('test')).rejects.toThrow('成员管理权限');
  expect(token).not.toHaveBeenCalled();
  expect(http).not.toHaveBeenCalled();
});

test('列表、创建、作废复用 Portal 路由、令牌及请求格式', async () => {
  const { service, http, token } = setup();
  const url = 'https://sso.lecspace.top/api/lec/studio-invites';
  const input = { label: '录取', maxUses: null, expiresInDays: 14, allowedStudentNumbers: '202631061101\n202631061102' };
  expect(await service.listStudioInvites()).toEqual([]);
  http.mockResolvedValueOnce(Response.json(invite, {status: 201}));
  expect(await service.createStudioInvite(input)).toEqual(invite);
  http.mockResolvedValueOnce(Response.json({...invite, status: 'revoked'}));
  expect(await service.revokeStudioInvite('test/a')).toEqual({...invite, status: 'revoked'});
  expect(http.mock.calls.map(([path, init]) => [path, init?.method, init?.body])).toEqual([
    [url, 'GET', undefined], [url, 'POST', JSON.stringify(input)], [`${url}/test%2Fa/revoke`, 'POST', undefined],
  ]);
  for (const [, init] of http.mock.calls) expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer test-access');
  expect(token.mock.calls).toEqual([['orbit'], ['orbit'], ['orbit']]);
});

test('拒绝已失效的会话和远端撤权，保留 SSO 白名单校验错误，不重试写操作', async () => {
  const { service, token, http } = setup();
  token.mockResolvedValueOnce(null);
  await expect(service.listStudioInvites()).rejects.toThrow('登录');
  expect(http).not.toHaveBeenCalled();
  for (const [status, message] of [[401, '登录'], [403, '队长'], [422, '学号格式错误']] as const) {
    http.mockResolvedValueOnce(Response.json({message: '学号格式错误'}, {status}));
    await expect(service.createStudioInvite({label: '秋招', maxUses: null, expiresInDays: null, allowedStudentNumbers: 'bad'})).rejects.toThrow(message);
  }
  expect(http).toHaveBeenCalledTimes(3);
});
