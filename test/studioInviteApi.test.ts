import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { getOrbitEndpoints } from '../src/shared/env';
import type { AuthService as DesktopAuthService } from '../electron/auth/authService';
mock.module('electron', () => ({ BrowserWindow: class {}, powerMonitor: {}, session: {}, shell: {} }));
const { AuthService } = await import('../electron/auth/authService');

// Stub only identity and transport. Exercise the desktop service used by the IPC handlers.
function setup(captain = true) {
  const service = Object.create(AuthService.prototype) as DesktopAuthService;
  const profile = { subject: 'A', issuer: 'test', organizations: [getOrbitEndpoints().ssoOrganizationId],
    organizationRoles: [captain ? 'captain' : 'member'] };
  Object.assign(service, { profile, authEpoch: 1, tokenCache: new Map(), nativeRefreshToken: 'test' });
  const token = spyOn(service, 'getApiToken').mockImplementation(async target => target === 'orbit' ? null : 'test-access');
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

test('无权限快照时普通成员不能获取 SSO 令牌或调用邀请码接口', async () => {
  const { service, token, http } = setup(false);
  await expect(service.listStudioInvites()).rejects.toThrow('成员管理权限');
  await expect(service.createStudioInvite({label: '秋招', maxUses: null, expiresInDays: null, allowedStudentNumbers: null})).rejects.toThrow('成员管理权限');
  await expect(service.revokeStudioInvite('test')).rejects.toThrow('成员管理权限');
  expect(token).not.toHaveBeenCalledWith('sso');
  expect(http).not.toHaveBeenCalled();
});

test('成员凭当前账号的单项成员管理权限可查询、创建和作废，撤权后立即拒绝', async () => {
  const { service, token, http } = setup(false);
  token.mockImplementation(async target => target === 'orbit' ? 'orbit-A' : 'sso-A');
  const me = getOrbitEndpoints().orbitApiBase + '/api/v1/me';
  const permissions = ['punch:member:manage'];
  http.mockImplementation(async (url, init) => {
    if (url === me) {
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer orbit-A');
      return Response.json({ userId: 'A', permissions });
    }
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer sso-A');
    return Response.json(init?.method === 'GET' ? { items: [invite] } : invite);
  });
  expect(await service.listStudioInvites()).toEqual([invite]);
  expect(await service.createStudioInvite({ label: '春招', expiresInDays: null, maxUses: null, allowedStudentNumbers: null })).toEqual(invite);
  expect(await service.revokeStudioInvite('test')).toEqual(invite);
  permissions.length = 0;
  await expect(service.listStudioInvites()).rejects.toThrow('成员管理权限');
  expect(http.mock.calls.filter(([url]) => url !== me)).toHaveLength(3);
});

test('切号后不复用上一账号的权限快照，无 Orbit 令牌时新账号按自身角色被拒', async () => {
  const { service, token, http } = setup(false);
  token.mockImplementation(async target => target === 'orbit' ? 'orbit-A' : 'sso-A');
  const me = getOrbitEndpoints().orbitApiBase + '/api/v1/me';
  http.mockImplementation(async (url) =>
    url === me ? Response.json({ userId: 'A', permissions: ['punch:member:manage'] }) : Response.json({ items: [invite] }),
  );
  expect(await service.listStudioInvites()).toEqual([invite]);
  expect(service.getState().permissions).toEqual(['punch:member:manage']);

  // 切换到普通成员 B 且暂无法获取 Orbit 令牌：必须按 B 的角色拒绝，不可复用 A 的权限快照
  Object.assign(service, {
    authEpoch: 2,
    profile: { subject: 'B', issuer: 'test', organizations: [getOrbitEndpoints().ssoOrganizationId], organizationRoles: ['member'] },
  });
  expect(service.getState().permissions).toBeUndefined();
  token.mockClear();
  http.mockClear();
  token.mockImplementation(async target => target === 'orbit' ? null : 'sso-B');
  await expect(service.listStudioInvites()).rejects.toThrow('成员管理权限');
  expect(token).not.toHaveBeenCalledWith('sso');
  expect(http).not.toHaveBeenCalled();
});

test('服务端明确空权限或返回其他账号的权限时，队长也不能回退到角色权限', async () => {
  const { service, token, http } = setup();
  token.mockResolvedValue('test-access');
  for (const snapshot of [{ userId: 'A', permissions: [] }, { userId: 'B', permissions: ['punch:member:manage'] }]) {
    http.mockResolvedValueOnce(Response.json(snapshot));
    await expect(service.listStudioInvites()).rejects.toThrow('成员管理权限');
  }
  expect(token).not.toHaveBeenCalledWith('sso');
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
  expect(token.mock.calls).toEqual([['orbit'], ['sso'], ['orbit'], ['sso'], ['orbit'], ['sso']]);
});

test('拒绝已失效的会话和远端撤权，保留 SSO 白名单校验错误，不重试写操作', async () => {
  const { service, token, http } = setup();
  token.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
  await expect(service.listStudioInvites()).rejects.toThrow('登录');
  expect(http).not.toHaveBeenCalled();
  for (const [status, message] of [[401, '登录'], [403, '队长'], [422, '学号格式错误']] as const) {
    http.mockResolvedValueOnce(Response.json({message: '学号格式错误'}, {status}));
    await expect(service.createStudioInvite({label: '秋招', maxUses: null, expiresInDays: null, allowedStudentNumbers: 'bad'})).rejects.toThrow(message);
  }
  expect(http).toHaveBeenCalledTimes(3);
});

test('Orbit 令牌轮换或过期后，getState 不再发布旧的 sessionPermissions 快照', async () => {
  const { service, token, http } = setup(false);
  const tokenCache = (service as unknown as { tokenCache: Map<string, { accessToken: string; expiresAt: number }> }).tokenCache;
  tokenCache.set('orbit', { accessToken: 'orbit-v1', expiresAt: Date.now() + 300_000 });
  token.mockImplementation(async target => target === 'orbit' ? 'orbit-v1' : 'sso-A');
  const me = getOrbitEndpoints().orbitApiBase + '/api/v1/me';
  http.mockImplementation(async (url) =>
    url === me ? Response.json({ userId: 'A', permissions: ['punch:member:manage'] }) : Response.json({ items: [invite] }),
  );
  expect(await service.listStudioInvites()).toEqual([invite]);
  expect(service.getState().permissions).toEqual(['punch:member:manage']);

  // Orbit 令牌轮换为新访问令牌（同 epoch/subject）后，旧权限快照立即失效
  (service as unknown as { cacheToken: (slot: 'orbit', t: { access_token: string; expires_in: number }) => void })
    .cacheToken('orbit', { access_token: 'orbit-v2', expires_in: 3600 });
  expect(service.getState().permissions).toBeUndefined();

  // 重新验证拿到新快照，随后 Orbit 令牌过期后快照同样自动失效
  token.mockImplementation(async target => target === 'orbit' ? 'orbit-v2' : 'sso-A');
  expect(await service.listStudioInvites()).toEqual([invite]);
  expect(service.getState().permissions).toEqual(['punch:member:manage']);
  tokenCache.set('orbit', { accessToken: 'orbit-v2', expiresAt: Date.now() - 1_000 });
  expect(service.getState().permissions).toBeUndefined();
});
