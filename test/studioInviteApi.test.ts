import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { getOrbitEndpoints } from '../src/shared/env';
import { canManageStudioInvites, OrbitPermission } from '../src/shared/permissions';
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
const input = { label: '录取', maxUses: null, expiresInDays: null, allowedStudentNumbers: null };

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

test('设置入口同时要求本工作室的 LecSSO 队长角色和 Orbit 成员管理权限', () => {
  const { service } = setup();
  const auth = service.getState();
  const org = getOrbitEndpoints().ssoOrganizationId;
  const allowed = (role: string, organizations = [org]) => canManageStudioInvites({
    ...auth, permissions: [OrbitPermission.PunchMemberManage],
    profile: { ...auth.profile!, organizations, organizationRoles: [role] },
  });
  for (const role of ['captain', 'ADMIN', 'lec-captain']) {
    expect(allowed(role)).toBe(true);
    expect(allowed(role, [org, 'other'])).toBe(false);
    expect(allowed(`${org}:${role}`, [org, 'other'])).toBe(true);
    expect(allowed(`other:${role}`)).toBe(false);
  }
  for (const role of ['member', 'senior-captain', 'studio-admin']) expect(allowed(role)).toBe(false);
  expect(canManageStudioInvites({ ...auth, authenticated: false })).toBe(false);
  expect(canManageStudioInvites({ ...auth, isStudioMember: false })).toBe(false);
  expect(canManageStudioInvites({ ...auth, permissions: [] })).toBe(false);
});

test('无权限快照时普通成员不能获取 SSO 令牌或调用邀请码接口', async () => {
  const { service, token, http } = setup(false);
  expect(await service.listStudioInvites()).toBeNull();
  expect(await service.createStudioInvite(input)).toBeNull();
  expect(await service.revokeStudioInvite('test')).toBeNull();
  expect(token).not.toHaveBeenCalledWith('sso');
  expect(http).not.toHaveBeenCalled();
});

test('仅有成员管理权限的普通成员不能绕过设置入口直接调用主进程', async () => {
  const { service, token, http } = setup(false);
  token.mockResolvedValue('orbit-A');
  http.mockImplementation(async () => Response.json({ userId: 'A', permissions: ['punch:member:manage'] }));
  expect(await service.listStudioInvites()).toBeNull();
  expect(await service.createStudioInvite(input)).toBeNull();
  expect(await service.revokeStudioInvite('test')).toBeNull();
  expect(token).not.toHaveBeenCalledWith('sso');
});

test('队长凭当前账号的成员管理权限可查询、创建和作废，撤权后立即拒绝', async () => {
  const { service, token, http } = setup();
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
  expect(await service.listStudioInvites()).toBeNull();
  expect(http.mock.calls.filter(([url]) => url !== me)).toHaveLength(3);
});

test('切号后不复用上一账号的权限快照，无 Orbit 令牌时新账号按自身角色被拒', async () => {
  const { service, token, http } = setup();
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
  expect(await service.listStudioInvites()).toBeNull();
  expect(token).not.toHaveBeenCalledWith('sso');
  expect(http).not.toHaveBeenCalled();
});

test('服务端明确空权限或返回其他账号的权限时，队长也不能回退到角色权限', async () => {
  const { service, token, http } = setup();
  token.mockResolvedValue('test-access');
  for (const snapshot of [{ userId: 'A', permissions: [] }, { userId: 'B', permissions: ['punch:member:manage'] }]) {
    http.mockResolvedValueOnce(Response.json(snapshot));
    expect(await service.listStudioInvites()).toBeNull();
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

test('Orbit 403 阻止访问 SSO，SSO 列表、创建和作废 403 均以 null 表示拒绝', async () => {
  const { service, token, http } = setup();
  token.mockResolvedValueOnce('orbit-A');
  http.mockImplementation(async () => new Response(null, {status: 403}));
  expect(await service.listStudioInvites()).toBeNull();
  expect(token).not.toHaveBeenCalledWith('sso');
  expect(service.getState().permissions).toEqual([]);
  token.mockResolvedValueOnce('orbit-A');
  http.mockResolvedValueOnce(Response.json({ userId: 'A', permissions: ['punch:member:manage'] }));
  expect(await service.listStudioInvites()).toBeNull();
  expect(await service.createStudioInvite(input)).toBeNull();
  expect(await service.revokeStudioInvite('test')).toBeNull();
  expect(http.mock.calls.filter(([url]) => String(url).includes('/api/lec/studio-invites'))).toHaveLength(3);
});

test('列表网络故障、401 和 5xx 不按拒绝处理，重试可以恢复', async () => {
  const { service, http } = setup();
  http.mockRejectedValueOnce(new Error('网络断开'));
  await expect(service.listStudioInvites()).rejects.toThrow('网络断开');
  http.mockResolvedValueOnce(new Response(null, {status: 401}));
  await expect(service.listStudioInvites()).rejects.toThrow('登录');
  http.mockResolvedValueOnce(new Response(null, {status: 503}));
  await expect(service.listStudioInvites()).rejects.toThrow('HTTP 503');
  expect(await service.listStudioInvites()).toEqual([]);
});

test('拒绝已失效的会话，保留 SSO 白名单校验错误，不重试写操作', async () => {
  const { service, token, http } = setup();
  token.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
  await expect(service.listStudioInvites()).rejects.toThrow('登录');
  expect(http).not.toHaveBeenCalled();
  for (const [status, message] of [[401, '登录'], [422, '学号格式错误']] as const) {
    http.mockResolvedValueOnce(Response.json({message: '学号格式错误'}, {status}));
    await expect(service.createStudioInvite({label: '秋招', maxUses: null, expiresInDays: null, allowedStudentNumbers: 'bad'})).rejects.toThrow(message);
  }
  expect(http).toHaveBeenCalledTimes(2);
});

test('Orbit 令牌轮换或过期后，getState 不再发布旧的 sessionPermissions 快照', async () => {
  const { service, token, http } = setup();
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
