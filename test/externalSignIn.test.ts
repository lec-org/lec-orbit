import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import type { AuthService as DesktopAuthService } from '../electron/auth/authService';
import type { ConfigStore } from '../electron/storage/configStore';
import type { DeviceSessionRecord, DeviceSessionStore } from '../electron/storage/deviceSessionStore';
import type { SecretStore } from '../electron/storage/secretStore';
import type { ExternalSignInOptions } from '../src/shared/ipc';
import { getOrbitEndpoints } from '../src/shared/env';
import { OrbitPermission } from '../src/shared/permissions';

const openExternal = mock(async (_url: string): Promise<void> => {});
const cookies = { set: mock(async (_cookie: unknown) => {}), flushStore: async () => {} };
const clearStorageData = mock(async (_options: unknown) => {});
const fromPartition = mock((_partition: string) => ({ cookies, clearStorageData }));
mock.module('electron', () => ({
  BrowserWindow: class {}, session: { fromPartition }, shell: { openExternal },
  powerMonitor: { on: () => {}, removeListener: () => {} },
}));
const { AuthService } = await import('../electron/auth/authService');

const fetchLoopback = globalThis.fetch;
const createServer = http.createServer;
const sso = 'https://sso.example.test';
let activeService: DesktopAuthService | undefined;

function setup(onListening?: () => void) {
  let refreshToken: string | null = null;
  const secrets = {
    getRefreshToken: () => refreshToken,
    setRefreshToken: (_scope: string, token: string) => { refreshToken = token; },
  } as SecretStore;
  const service = new AuthService(secrets);
  activeService = service;

  const servers: http.Server[] = [];
  spyOn(http, 'createServer').mockImplementation((...args) => {
    const server = createServer(...args);
    servers.push(server);
    if (onListening) server.once('listening', onListening);
    return server;
  });

  const tokenRequests: URLSearchParams[] = [];
  const fetchMock = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/.well-known/openid-configuration')) {
      return Response.json({ issuer: sso, authorization_endpoint: `${sso}/authorize`, token_endpoint: `${sso}/token` });
    }
    if (url === `${sso}/token`) {
      const params = new URLSearchParams(String(init?.body));
      tokenRequests.push(params);
      return Response.json(params.get('grant_type') === 'authorization_code'
        ? { access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 3600 }
        : { access_token: 'test-punch', expires_in: 3600 });
    }
    throw new Error(`Unexpected test request: ${url}`);
  });

  let publish!: (url: string) => void;
  const published = new Promise<string>((resolve) => { publish = resolve; });
  const onAuthorizationUrl = mock((url: string) => {
    expect(openExternal).not.toHaveBeenCalled();
    publish(url);
  });
  return { service, servers, tokenRequests, fetchMock, published, onAuthorizationUrl };
}

afterEach(() => {
  activeService?.dispose();
  activeService = undefined;
  openExternal.mockReset();
  fromPartition.mockClear();
  clearStorageData.mockClear();
  cookies.set.mockClear();
  mock.restore();
});

for (const stage of ['upload', 'patch'] as const) {
  test(`头像 ${stage} 期间从 A 切到 B，不写入 B 的头像或广播旧状态`, async () => {
    const { service, fetchMock } = setup();
    const update = mock(() => {});
    const changed = mock(() => {});
    service.onStateChanged(changed);
    Object.assign(service, { profile: { subject: 'A' }, configStore: { update } });
    const b = { subject: 'B', avatar: 'https://example.test/b.png' };
    const token = spyOn(service, 'getApiToken').mockResolvedValue('token-A');
    const avatar = 'https://example.test/a.png';
    fetchMock.mockImplementation(async () => {
      Object.assign(service, { profile: b, authEpoch: 1 });
      token.mockResolvedValue('token-B');
      return Response.json({ url: avatar });
    });
    const result = stage === 'upload'
      ? await service.uploadAvatarFromFile(path.join(import.meta.dir, '../resources/icons/icon.png'))
      : await service.updateAvatarUrl(avatar);
    expect(result).toMatchObject({ ok: false, cancelled: true });
    expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual([stage === 'upload' ? 'POST' : 'PATCH']);
    expect(service.getState().profile).toEqual(b);
    expect(update).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });
}

test('头像上传完成后重新获取同一会话的 SSO 令牌再 PATCH，避免慢网上传后沿用过期令牌', async () => {
  const { service, fetchMock } = setup();
  const update = mock(() => {});
  Object.assign(service, { profile: { subject: 'A' }, configStore: { update } });
  const token = spyOn(service, 'getApiToken')
    .mockResolvedValueOnce('sso-token-1')
    .mockResolvedValueOnce('sso-token-2');
  const avatar = 'https://example.test/a-new.png';
  fetchMock
    .mockResolvedValueOnce(Response.json({ url: avatar }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  const result = await service.uploadAvatarFromFile(path.join(import.meta.dir, '../resources/icons/icon.png'));
  expect(result).toMatchObject({ ok: true });
  expect(token.mock.calls).toEqual([['sso'], ['sso']]);
  expect(fetchMock.mock.calls.map(([, init]) => [init?.method, new Headers(init?.headers).get('Authorization')])).toEqual([
    ['POST', 'Bearer sso-token-1'],
    ['PATCH', 'Bearer sso-token-2'],
  ]);
  expect(service.getState().profile?.avatar).toBe(avatar);
});

const launchCases = [
  { provider: 'github', behavior: 'rejects', launch: () => Promise.reject(new Error('Browser unavailable')) },
  { provider: 'feishu', behavior: 'never settles', launch: () => new Promise<void>(() => {}) },
] as const;

for (const { provider, behavior, launch } of launchCases) {
  test(`${provider} manual callback completes authentication when browser launch ${behavior}`, async () => {
    openExternal.mockImplementationOnce(launch);
    const { service, servers, tokenRequests, published, onAuthorizationUrl } = setup();
    const signIn = service.signInWithEmbeddedWindow(null, { provider }, onAuthorizationUrl);
    const url = await Promise.race([published, signIn.then((result) => {
      throw new Error(`Sign-in finished before publishing a link: ${result.status}`);
    })]);
    expect(onAuthorizationUrl.mock.calls).toEqual([[url]]);
    expect(openExternal.mock.calls).toEqual([[url]]);

    const authUrl = new URL(url);
    expect(authUrl.searchParams.get('direct_sign_in')).toBe(`social:${provider}`);
    const redirectUri = authUrl.searchParams.get('redirect_uri')!;
    const callback = new URL(redirectUri);
    callback.searchParams.set('state', authUrl.searchParams.get('state')!);
    callback.searchParams.set('code', 'manual-code');
    const response = await fetchLoopback(callback, { headers: { Connection: 'close' } });
    expect(await response.text()).toContain('Orbit 登录已授权');
    expect(await signIn).toMatchObject({ status: 'authenticated', auth: { authenticated: true } });

    const [exchange] = tokenRequests;
    expect(exchange?.get('grant_type')).toBe('authorization_code');
    expect(exchange?.get('code')).toBe('manual-code');
    expect(exchange?.get('redirect_uri')).toBe(redirectUri);
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    const expectedChallenge = createHash('sha256').update(exchange!.get('code_verifier')!).digest('base64url');
    expect(authUrl.searchParams.get('code_challenge')).toBe(expectedChallenge);
    expect(servers).toHaveLength(1);
    expect(servers[0]!.listening).toBe(false);
  });
}

test('closing a registration attempt stops the loopback while browser launch is pending', async () => {
  openExternal.mockImplementationOnce(() => new Promise<void>(() => {}));
  const { service, servers, tokenRequests, published, onAuthorizationUrl } = setup();
  const signIn = service.signInWithEmbeddedWindow(null, { firstScreen: 'register' }, onAuthorizationUrl);
  const url = await published;
  expect(new URL(url).searchParams.get('first_screen')).toBe('register');
  await Promise.resolve();
  expect(openExternal.mock.calls).toEqual([[url]]);

  service.dispose();
  expect(await signIn).toMatchObject({ status: 'error', message: '已取消浏览器登录。' });
  expect(tokenRequests).toHaveLength(0);
  expect(servers).toHaveLength(1);
  expect(servers[0]!.listening).toBe(false);
});

test('cancelling before discovery resolves never publishes a link or starts a listener', async () => {
  const { service, servers, fetchMock, onAuthorizationUrl } = setup();
  fetchMock.mockImplementationOnce(() => new Promise<Response>(() => {}));
  const signIn = service.signInWithEmbeddedWindow(null, undefined, onAuthorizationUrl);
  service.cancelExternalSignIn();

  expect(await signIn).toMatchObject({ status: 'error', message: '已取消浏览器登录。' });
  expect(onAuthorizationUrl).not.toHaveBeenCalled();
  expect(openExternal).not.toHaveBeenCalled();
  expect(servers).toHaveLength(0);
});

test('cancelling during loopback setup closes the listener without publishing or launching', async () => {
  const options: ExternalSignInOptions = { provider: 'github' };
  const { service, servers, onAuthorizationUrl } = setup(() => service.cancelExternalSignIn());
  const signIn = service.signInWithEmbeddedWindow(null, options, onAuthorizationUrl);

  expect(await signIn).toMatchObject({ status: 'error', message: '已取消浏览器登录。' });
  expect(onAuthorizationUrl).not.toHaveBeenCalled();
  expect(openExternal).not.toHaveBeenCalled();
  expect(servers).toHaveLength(1);
  expect(servers[0]!.listening).toBe(false);
});

const devicePath = '/api/lec/orbit-device-sessions';
const deviceId = 'a'.repeat(32);
const credential = (index: number) => String(index).repeat(43);
const savedDevice: DeviceSessionRecord = { version: 1, deviceId, deviceCredential: credential(1) };
const idTokenFor = (sub: unknown) => `test.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.test`;
const knownIdToken = idTokenFor('device-user');
const token = (access_token: string, more: Record<string, string> = {}) =>
  Response.json({ access_token, expires_in: 3600, ...more });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { resolve, promise };
}

function deviceSetup(options: {
  secure?: boolean;
  saved?: DeviceSessionRecord;
  failWrite?: boolean;
  nativeSaved?: string;
  unreadable?: boolean;
  failNativeWrite?: boolean;
  enroll?: () => Response;
  revoke?: () => Response;
  exchange?: () => Promise<Response>;
  refresh?: (params: URLSearchParams) => Response | Promise<Response>;
  userinfo?: () => Response | Promise<Response>;
  beforeClearCookies?: () => Promise<void>;
  experience?: (url: URL, init?: RequestInit) => Response | undefined;
} = {}) {
  let disk = options.saved ?? null;
  let native = options.nativeSaved ?? null;
  let unreadable = options.unreadable ?? false;
  const config: Record<string, unknown> = {};
  const secrets = {
    isAvailable: () => options.secure === true,
    getRefreshToken: () => {
      if (unreadable) throw new Error('locked');
      return native;
    },
    setRefreshToken: mock((_scope: string, value: string) => {
      if (options.failNativeWrite) throw new Error('disk write');
      native = value;
    }),
    deleteRefreshToken: () => {
      if (unreadable) throw new Error('locked');
      native = null;
    },
  };
  const devices = {
    read: () => disk,
    write: mock((record: DeviceSessionRecord) => {
      if (options.failWrite) throw new Error('disk write');
      disk = record;
    }),
    clear: mock(() => { disk = null; }),
  };
  const updateConfig = mock((patch: Record<string, unknown>) => Object.assign(config, patch));
  const restart = () => {
    activeService?.dispose();
    return activeService = new AuthService(secrets as unknown as SecretStore, {
      get: () => config, update: updateConfig,
    } as unknown as ConfigStore, devices as unknown as DeviceSessionStore, options.beforeClearCookies);
  };
  const service = restart();
  const requests: Array<{ path: string; body?: unknown }> = [];
  spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/.well-known/openid-configuration')) {
      return Response.json({
        issuer: sso, authorization_endpoint: `${sso}/authorize`, token_endpoint: `${sso}/token`,
        revocation_endpoint: `${sso}/revoke`,
        userinfo_endpoint: options.userinfo ? `${sso}/userinfo` : undefined,
      });
    }
    if (url.pathname === '/userinfo' && options.userinfo) {
      requests.push({ path: 'userinfo', body: new Headers(init?.headers).get('Authorization') });
      return options.userinfo();
    }
    if (url.pathname === devicePath) {
      requests.push({ path: 'enroll', body: JSON.parse(String(init?.body)) });
      return options.enroll?.() ?? Response.json({ deviceId, deviceCredential: credential(1) }, { status: 201 });
    }
    if (url.pathname === `${devicePath}/${deviceId}/revoke`) {
      requests.push({ path: 'revoke', body: JSON.parse(String(init?.body)) });
      return options.revoke?.() ?? new Response(null, { status: 204 });
    }
    if (url.pathname === '/revoke') {
      requests.push({ path: 'native-revoke' });
      return options.revoke?.() ?? new Response(null, { status: 204 });
    }
    if (url.pathname === '/token') {
      const params = new URLSearchParams(String(init?.body));
      if (params.get('grant_type') === 'authorization_code') {
        requests.push({ path: 'exchange' });
        return options.exchange?.() ?? token('orbit', { refresh_token: 'initial-refresh', id_token: knownIdToken });
      }
      requests.push({ path: params.has('resource') ? 'punch' : 'orbit', body: params });
      return options.refresh?.(params) ?? (params.has('orbit_device_id')
        ? token('device-token', { device_credential: credential(2), id_token: knownIdToken })
        : token('native-token', { refresh_token: 'next-native-refresh' }));
    }
    const experience = options.experience?.(url, init);
    if (experience) return experience;
    throw new Error(`Unexpected URL ${url.pathname}`);
  });
  return { service, devices, secrets, requests, config, updateConfig, restart, disk: () => disk, unlock: () => { unreadable = false; } };
}

async function beginBrowserSignIn(service: DesktopAuthService, rememberDevice: boolean) {
  const published = deferred<string>();
  const result = service.signInWithEmbeddedWindow(null, { rememberDevice }, published.resolve);
  const url = new URL(await published.promise);
  const callback = new URL(url.searchParams.get('redirect_uri')!);
  callback.searchParams.set('state', url.searchParams.get('state')!);
  callback.searchParams.set('code', 'browser-code');
  await (await fetchLoopback(callback, { headers: { Connection: 'close' } })).text();
  return { result };
}

test.each([
  { name: 'healthy keyring ignores forged opt-in', secure: true, checked: true, persist: true, enroll: false },
  { name: 'unchecked without keyring is memory-only', secure: false, checked: false, persist: false, enroll: false },
  { name: 'checked without keyring enrolls before prefetch', secure: false, checked: true, persist: false, enroll: true },
  { name: 'native write failure keeps memory without enrolling', secure: true, checked: true, persist: false, enroll: false, failNativeWrite: true },
  { name: 'device write failure revokes and keeps memory', secure: false, checked: true, persist: false, enroll: true, failWrite: true },
  { name: 'unavailable enrollment keeps the ordinary token in memory', secure: false, checked: true, persist: false, enroll: true, failEnroll: true },
])('$name', async ({ secure, checked, persist, enroll, failWrite, failNativeWrite, failEnroll }) => {
  const { service, requests, secrets, disk } = deviceSetup({
    secure, failWrite, failNativeWrite, enroll: failEnroll ? () => new Response(null, { status: 503 }) : undefined,
  });
  const selected = service.getSharedSession();
  expect(fromPartition).toHaveBeenCalledWith(secure ? 'persist:lec-orbit' : 'lec-orbit');
  expect(service.getState().canRememberDevice).toBe(!secure);
  const { result } = await beginBrowserSignIn(service, checked);
  expect(await result).toMatchObject({ status: 'authenticated' });
  expect(service.getSharedSession()).toBe(selected);
  expect(fromPartition).toHaveBeenCalledTimes(1);
  const labels = requests.map(({ path }) => path);
  const expectedLabels = ['exchange'];
  if (enroll) {
    expectedLabels.push('enroll');
    if (failWrite) expectedLabels.push('revoke');
  }
  expectedLabels.push('punch');
  expect(labels).toEqual(expectedLabels);
  const punch = requests.at(-1)!.body as URLSearchParams;
  const remembered = enroll && !failWrite && !failEnroll;
  expect(punch.get('refresh_token')).toBe(remembered ? credential(1) : 'initial-refresh');
  expect(punch.get('orbit_device_id')).toBe(remembered ? deviceId : null);
  expect(secrets.setRefreshToken.mock.calls.filter(([, value]) => value === 'next-native-refresh')).toHaveLength(persist ? 1 : 0);
  if (enroll) expect(requests[1]?.body).toMatchObject({ refreshToken: 'initial-refresh', clientId: expect.any(String), deviceName: expect.any(String) });
  if (remembered) {
    expect(disk()?.deviceCredential).toBe(credential(2));
    expect(service.canAutoBridgeDocSignIn()).toBe(false);
    await expect(service.submitApproveDecision('test-challenge', 'approve')).rejects.toThrow('设备记住登录不能批准');
  } else {
    expect(disk()).toBeNull();
  }
  if (failWrite || failNativeWrite || failEnroll) expect(service.getState().notice).toBe('save-failed');
});

test('offline and generic invalid_grant preserve the record; concurrent restore and rotation use the latest credential', async () => {
  const { service, requests, disk } = deviceSetup({ saved: savedDevice, refresh: (params) => {
    if (requests.length === 1) throw new Error('offline');
    if (requests.length === 2) return Response.json({ error: 'invalid_grant', error_description: 'other' }, { status: 400 });
    const used = params.get('refresh_token');
    expect(disk()?.deviceCredential).toBe(used);
    return token(params.has('resource') ? 'punch' : 'orbit', {
      device_credential: credential(requests.length - 1), id_token: knownIdToken,
    });
  } });
  expect(service.getState()).toMatchObject({ authenticated: false, restoreStatus: 'restoring' });
  expect(service.canAutoBridgeDocSignIn()).toBe(false);
  await expect(service.fetchApproveChallenge('test-challenge')).rejects.toThrow('设备记住登录不能批准');
  const first = service.restoreSession();
  expect(service.restoreSession()).toBe(first);
  expect(await first).toMatchObject({ authenticated: false, restoreStatus: 'unavailable' });
  expect(disk()).toEqual(savedDevice);
  expect(await service.restoreSession()).toMatchObject({ authenticated: false, restoreStatus: 'unavailable' });
  expect(disk()).toEqual(savedDevice);
  expect(await service.restoreSession()).toMatchObject({ authenticated: true, restoreStatus: undefined });
  expect(await Promise.all([
    service.getApiToken('orbit'), service.getApiToken('sso', { forceRefresh: true }),
  ])).toEqual(['punch', 'orbit']);
  expect(requests.map(({ body }) => (body as URLSearchParams).get('refresh_token'))).toEqual([
    credential(1), credential(1), credential(1), credential(2), credential(3),
  ]);
  expect(disk()?.deviceCredential).toBe(credential(4));
  expect(await service.getApiToken('punch')).toBe('punch');
  expect(await service.getApiToken('orbit')).toBe('punch');
  expect(requests).toHaveLength(5);
});

test.each([
  { label: 'missing ID token', idToken: undefined },
  { label: 'numeric ID subject', idToken: idTokenFor(123) },
  { label: 'blank ID subject', idToken: idTokenFor('   ') },
])('$label keeps device restore pending until userinfo confirms a subject', async ({ idToken }) => {
  const firstUserinfo = deferred<Response>();
  const userinfoStarted = deferred<void>();
  const userinfo = mock(() => Promise.resolve(Response.json({ sub: 'confirmed-subject' })));
  userinfo.mockImplementationOnce(() => {
    userinfoStarted.resolve();
    return firstUserinfo.promise;
  });
  const { restart, config, requests, disk } = deviceSetup({
    saved: savedDevice,
    refresh: () => token('orbit', { device_credential: credential(2), ...(idToken ? { id_token: idToken } : {}) }),
    userinfo,
  });
  config.cachedProfile = { subject: 'stale-profile' };
  const service = restart();
  service.onStateChanged((state) => {
    if (state.authenticated) expect(state.profile?.subject).toBe('confirmed-subject');
  });
  const restoring = service.restoreSession();
  await userinfoStarted.promise;
  expect(await service.getApiToken('sso')).toBe('orbit');
  expect(service.getState()).toMatchObject({ authenticated: false, profile: null, restoreStatus: 'restoring' });
  firstUserinfo.resolve(new Response(null, { status: 503 }));
  expect(await restoring).toMatchObject({ authenticated: false, profile: null, restoreStatus: 'unavailable' });
  expect(disk()?.deviceCredential).toBe(credential(2));

  userinfo.mockImplementationOnce(async () => Response.json({ sub: 123 }));
  expect(await service.restoreSession()).toMatchObject({ authenticated: false, profile: null, restoreStatus: 'unavailable' });
  expect(await service.restoreSession()).toMatchObject({
    authenticated: true, profile: { subject: 'confirmed-subject' }, restoreStatus: undefined,
  });
  userinfo.mockImplementationOnce(async () => Response.json({ sub: '   ' }));
  expect(await service.restoreSession()).toMatchObject({ authenticated: true, profile: { subject: 'confirmed-subject' } });
  expect(requests.map(({ path }) => path)).toEqual(['orbit', 'userinfo', 'userinfo', 'userinfo', 'userinfo']);
  expect(requests.slice(1).map(({ body }) => body)).toEqual(Array(4).fill('Bearer orbit'));
});

test('a lazy device token with a valid ID subject permits restore during a userinfo outage', async () => {
  const { service, requests } = deviceSetup({
    saved: savedDevice,
    userinfo: () => { throw new Error('userinfo offline'); },
  });
  expect(await service.getApiToken('sso')).toBe('device-token');
  expect(service.getState()).toMatchObject({ authenticated: true, profile: { subject: 'device-user' }, restoreStatus: undefined });
  expect(await service.restoreSession()).toMatchObject({ authenticated: true, profile: { subject: 'device-user' } });
  expect(requests.map(({ path }) => path)).toEqual(['orbit', 'userinfo']);
});

test('a new remembered login without an ID subject cannot inherit the previous account', async () => {
  const userinfo = mock(async (): Promise<Response> => { throw new Error('userinfo offline'); });
  const { service, requests } = deviceSetup({
    saved: savedDevice,
    exchange: async () => token('new-orbit', { refresh_token: 'new-refresh' }),
    refresh: (params) => params.has('resource')
      ? token('punch', { device_credential: credential(2) })
      : token('old-orbit', { device_credential: credential(2), id_token: knownIdToken }),
    userinfo,
  });
  expect(await service.restoreSession()).toMatchObject({ authenticated: true, profile: { subject: 'device-user' } });
  const { result } = await beginBrowserSignIn(service, true);
  expect(await result).toMatchObject({ status: 'error' });
  expect(service.getState()).toMatchObject({ authenticated: false, profile: null, restoreStatus: 'unavailable' });

  userinfo.mockImplementationOnce(async () => Response.json({ sub: 'new-account' }));
  expect(await service.restoreSession()).toMatchObject({ authenticated: true, profile: { subject: 'new-account' } });
  expect(requests.at(-1)).toEqual({ path: 'userinfo', body: 'Bearer new-orbit' });
});

test.each([
  ['orbit_device_session_revoked', 'ended'],
  ['orbit_device_session_expired', 'ended'],
  ['orbit_device_session_ended', 'ended'],
  ['orbit_device_credential_invalid', 'invalid'],
] as const)('structured %s clears record and Doc cookies and stops retries', async (error_description, restoreStatus) => {
  const order: string[] = [];
  const { service, requests, disk } = deviceSetup({
    saved: savedDevice,
    beforeClearCookies: async () => { order.push('reset-doc'); },
    refresh: () => Response.json({ error: 'invalid_grant', error_description }, { status: 400 }),
  });
  clearStorageData.mockImplementationOnce(async () => { order.push('clear-cookies'); });
  service.onStateChanged(() => { order.push('publish'); });
  expect(await service.restoreSession()).toMatchObject({ authenticated: false, restoreStatus });
  expect(order).toEqual(['reset-doc', 'clear-cookies', 'publish']);
  expect(disk()).toBeNull();
  expect(await service.restoreSession()).toMatchObject({ authenticated: false, restoreStatus });
  expect(requests).toHaveLength(1);
});

test('retry re-reads a locked keyring without changing the startup partition', async () => {
  const { service, unlock, requests } = deviceSetup({ secure: true, unreadable: true, nativeSaved: 'existing-refresh' });
  const selected = service.getSharedSession();
  expect(fromPartition).toHaveBeenCalledWith('lec-orbit');
  expect(await service.restoreSession()).toMatchObject({ authenticated: false, restoreStatus: 'legacy-unreadable' });
  expect(requests).toHaveLength(0);
  unlock();
  expect(await service.restoreSession()).toMatchObject({ authenticated: true, restoreStatus: undefined });
  expect(service.getSharedSession()).toBe(selected);
  expect((requests[0]?.body as URLSearchParams).get('refresh_token')).toBe('existing-refresh');
});

test('MFA uses the remember choice from password login and syncs the SSO cookie only to memory', async () => {
  let callback: URL;
  let submissions = 0;
  const { service, requests } = deviceSetup({ experience: (url) => {
    if (url.pathname === '/authorize') {
      callback = new URL(url.searchParams.get('redirect_uri')!);
      callback.searchParams.set('state', url.searchParams.get('state')!);
      callback.searchParams.set('code', 'mfa-code');
      return new Response(null, { headers: { 'Set-Cookie': '_session=test-cookie; Path=/; HttpOnly' } });
    }
    if (url.pathname === '/api/experience/verification/password') return Response.json({ verificationId: 'verification' });
    if (url.pathname === '/api/experience/submit') {
      return ++submissions === 1
        ? Response.json({ code: 'mfa.required' }, { status: 422 })
        : Response.json({ redirectTo: callback.href });
    }
    if (url.pathname.startsWith('/api/experience')) return Response.json({});
    return undefined;
  } });
  expect(await service.signInWithPassword({ handle: 'test', password: 'test-password', rememberDevice: true }))
    .toMatchObject({ status: 'mfa_required' });
  expect(requests).toHaveLength(0);
  expect(await service.verifyMfa({ method: 'totp', code: '123456' })).toMatchObject({ status: 'authenticated' });
  expect(requests.map(({ path }) => path)).toEqual(['exchange', 'enroll', 'punch']);
  expect(fromPartition).toHaveBeenCalledWith('lec-orbit');
  expect(cookies.set).toHaveBeenCalledWith(expect.objectContaining({ name: '_session', value: 'test-cookie' }));
  expect(service.canAutoBridgeDocSignIn()).toBe(false);
});

test('failed device rotation write clears stale disk and still rotates the in-memory credential', async () => {
  const { service, requests, disk, devices } = deviceSetup({ saved: savedDevice, failWrite: true, refresh: () =>
    token('fresh', { device_credential: credential(requests.length + 1), id_token: knownIdToken }),
  });
  expect(await service.restoreSession()).toMatchObject({ authenticated: true, notice: 'save-failed' });
  expect(disk()).toBeNull();
  expect(await service.getApiToken('orbit')).toBe('fresh');
  expect((requests.at(-1)?.body as URLSearchParams).get('refresh_token')).toBe(credential(2));
  expect(devices.write).toHaveBeenCalledTimes(1);
});

test('cancelling a stalled code exchange does not publish or persist the late result', async () => {
  const exchange = deferred<Response>();
  const started = deferred<void>();
  const { service, requests, secrets } = deviceSetup({ secure: true, exchange: () => {
    started.resolve();
    return exchange.promise;
  } });
  const { result } = await beginBrowserSignIn(service, true);
  await started.promise;
  service.cancelExternalSignIn();
  expect(await result).toMatchObject({ status: 'error', message: '已取消浏览器登录。' });
  exchange.resolve(token('late', { refresh_token: 'late' }));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(service.getState().authenticated).toBe(false);
  expect(secrets.setRefreshToken).not.toHaveBeenCalled();
  expect(requests.map(({ path }) => path)).toEqual(['exchange']);
});

test('cancelling replacement does not discard an in-flight rotation of the existing device', async () => {
  const refresh = deferred<Response>();
  const started = deferred<void>();
  const { service, disk } = deviceSetup({ saved: savedDevice, refresh: () => {
    started.resolve();
    return refresh.promise;
  } });
  const restoring = service.restoreSession();
  await started.promise;
  const replacing = service.signInWithEmbeddedWindow(null, undefined, () => {});
  service.cancelExternalSignIn();
  expect(await replacing).toMatchObject({ status: 'error', message: '已取消浏览器登录。' });
  refresh.resolve(token('fresh', { device_credential: credential(2), id_token: knownIdToken }));
  expect(await restoring).toMatchObject({ authenticated: true });
  expect(disk()?.deviceCredential).toBe(credential(2));
});

test('logout publishes local clear before revoking the credential from a late rotation', async () => {
  const refresh = deferred<Response>();
  const started = deferred<void>();
  const published = deferred<void>();
  const order: string[] = [];
  const { service, disk, devices, requests } = deviceSetup({
    saved: savedDevice,
    beforeClearCookies: async () => { order.push('reset-doc'); },
    refresh: () => { started.resolve(); return refresh.promise; },
  });
  clearStorageData.mockImplementationOnce(async () => { order.push('clear-cookies'); });
  service.onStateChanged(() => { order.push('publish'); published.resolve(); });
  const restoring = service.restoreSession();
  await started.promise;
  const signedOut = service.signOut();
  expect(disk()).toBeNull();
  await published.promise;
  expect(order).toEqual(['reset-doc', 'clear-cookies', 'publish']);
  expect(requests.map(({ path }) => path)).toEqual(['orbit']);
  refresh.resolve(token('late', { device_credential: credential(2) }));
  expect(await signedOut).toMatchObject({ authenticated: false });
  expect(await restoring).toMatchObject({ authenticated: false });
  expect(devices.write).not.toHaveBeenCalled();
  expect(requests.at(-1)).toEqual({ path: 'revoke', body: { deviceCredential: credential(2) } });
});

test.each(['delete', 'replace', 'failed marker reset'] as const)(
  'failed local deletion and offline revoke suppress device restore until %s', async (action) => {
    const { service, devices, disk, config, requests, restart, updateConfig } = deviceSetup({
      saved: savedDevice, revoke: () => { throw new Error('offline'); },
    });
    devices.clear.mockImplementationOnce(() => { throw new Error('permission denied'); });
    expect(await service.signOut()).toMatchObject({ authenticated: false, notice: 'local-clear-and-device-revoke-failed' });
    expect(disk()).toEqual(savedDevice);
    expect(config.ignoreSavedDeviceLogin).toBe(true);

    const restarted = restart();
    expect(await restarted.restoreSession()).toMatchObject({ authenticated: false });
    expect(requests.map(({ path }) => path)).toEqual(['revoke']);
    expect(config.ignoreSavedDeviceLogin).toBe(true);

    if (action === 'delete') {
      await restarted.signOut();
      expect(disk()).toBeNull();
      expect(config.ignoreSavedDeviceLogin).toBe(false);
    } else {
      if (action === 'failed marker reset') {
        updateConfig.mockImplementationOnce(() => { throw new Error('config write'); });
        devices.clear.mockImplementationOnce(() => { throw new Error('permission denied'); });
      }
      const { result } = await beginBrowserSignIn(restarted, true);
      const auth = await result;
      const punch = requests.at(-1)?.body as URLSearchParams;
      if (action === 'replace') {
        expect(auth).toMatchObject({ status: 'authenticated', auth: { notice: 'remembered' } });
        expect(config.ignoreSavedDeviceLogin).toBe(false);
        expect(punch.get('orbit_device_id')).toBe(deviceId);
        expect(disk()?.deviceCredential).toBe(credential(2));
      } else {
        expect(auth).toMatchObject({ status: 'authenticated', auth: { notice: 'local-clear-failed' } });
        expect(config.ignoreSavedDeviceLogin).toBe(true);
        expect(requests.filter(({ path }) => path === 'revoke')).toHaveLength(2);
        expect(punch.get('refresh_token')).toBe('initial-refresh');
      }
    }
  },
);

test('suppressed stale device does not block a valid native login or surface native revoke failure', async () => {
  const { config, restart, requests } = deviceSetup({
    secure: true, nativeSaved: 'native-refresh', saved: savedDevice, revoke: () => { throw new Error('offline'); },
  });
  config.ignoreSavedDeviceLogin = true;
  const service = restart();
  expect(await service.restoreSession()).toMatchObject({ authenticated: true });
  expect((requests[0]?.body as URLSearchParams).get('refresh_token')).toBe('native-refresh');
  expect(await service.signOut()).toMatchObject({ authenticated: false, notice: undefined });
  expect(requests.map(({ path }) => path)).toEqual(['orbit', 'native-revoke']);
});

const jwtFor = (payload: Record<string, unknown>) =>
  `hdr.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;

test('登录授权统一申请 Orbit API 资源与全部细粒度权限点，业务令牌复用同一 Orbit 缓存槽而 SSO 令牌保持无受众', async () => {
  const cfg = getOrbitEndpoints();
  const { service, tokenRequests } = setup();
  const seenUrl = deferred<string>();
  const signIn = service.signInWithEmbeddedWindow(null, undefined, (url) => {
    seenUrl.resolve(url);
  });
  const url = await seenUrl.promise;
  const parsed = new URL(url);
  expect(parsed.searchParams.get('resource')).toBe(cfg.orbitApiResource);
  expect(parsed.searchParams.get('organization_id')).toBe(cfg.ssoOrganizationId);
  const scopes = (parsed.searchParams.get('scope') ?? '').split(/\s+/);
  expect(scopes).toContain('orbit:read');
  for (const permission of Object.values(OrbitPermission)) {
    expect(scopes).toContain(permission);
  }
  expect(scopes).not.toContain('studio:access');
  expect(scopes).not.toContain('studio:admin:access');
  service.cancelExternalSignIn();
  await signIn;

  // 走完整登录，核验 orbit/punch 共享同一资源 JWT 请求，sso 保持不透明令牌
  const full = deviceSetup({
    secure: true,
    refresh: (params) => {
      if (params.has('resource')) {
        expect(params.get('resource')).toBe(cfg.orbitApiResource);
        expect(params.get('organization_id')).toBe(cfg.ssoOrganizationId);
        return token(jwtFor({ aud: cfg.orbitApiResource, organization_id: cfg.ssoOrganizationId, scope: 'orbit:read punch:report:manage' }));
      }
      return token('sso-opaque');
    },
  });
  const { result } = await beginBrowserSignIn(full.service, false);
  expect(await result).toMatchObject({ status: 'authenticated' });
  const orbitJwt = await full.service.getApiToken('orbit');
  const punchAliasJwt = await full.service.getApiToken('punch');
  const ssoOpaque = await full.service.getApiToken('sso');
  expect(orbitJwt).toBe(punchAliasJwt);
  expect(orbitJwt?.split('.')).toHaveLength(3);
  expect(ssoOpaque).toBe('orbit');
  // 登录后 finishSignIn 已预热 1 次 orbit JWT，上述三次读取全部命中缓存，无额外 token 请求
  expect(full.requests.filter(({ path }) => path === 'punch')).toHaveLength(1);
  expect(tokenRequests).toHaveLength(0);
});

test.each([
  { label: 'native invalid_target 400', mode: 'native' as const, error: 'invalid_target' },
  { label: 'native invalid_scope 400', mode: 'native' as const, error: 'invalid_scope' },
  { label: 'device invalid_target 400', mode: 'device' as const, error: 'invalid_target' },
  { label: 'device invalid_scope 400', mode: 'device' as const, error: 'invalid_scope' },
])('旧版 Grant 升级遇到 $label 时清理本地会话并吊销旧凭据以引导重新登录', async ({ mode, error }) => {
  const { service, disk, requests } = deviceSetup({
    secure: mode === 'native',
    nativeSaved: mode === 'native' ? 'legacy-native-refresh' : undefined,
    saved: mode === 'device' ? savedDevice : undefined,
    refresh: (params) => {
      if (params.has('resource')) return Response.json({ error }, { status: 400 });
      return mode === 'device'
        ? token('legacy-sso', { device_credential: credential(2), id_token: knownIdToken })
        : token('legacy-sso', { refresh_token: 'legacy-native-refresh-2', id_token: knownIdToken });
    },
  });
  expect(await service.restoreSession()).toMatchObject({ authenticated: true });
  expect(await service.getApiToken('orbit')).toBeNull();
  expect(service.getState()).toMatchObject({ authenticated: false, profile: null });
  if (mode === 'device') {
    expect(disk()).toBeNull();
    expect(service.getState().restoreStatus).toBe('ended');
    expect(requests.at(-1)).toEqual({ path: 'revoke', body: { deviceCredential: credential(2) } });
  } else {
    expect(requests.some(({ path }) => path === 'native-revoke')).toBe(true);
  }
});

test('密码登录同样申请 Orbit API 资源与 17 项权限点，sso 槽位 400 不误清会话，零角色成员空 scope JWT 保持登录态', async () => {
  const cfg = getOrbitEndpoints();
  let capturedAuthorizeUrl: URL | null = null;
  const pwd = deviceSetup({
    secure: true,
    experience: (url) => {
      if (url.pathname === '/authorize') {
        capturedAuthorizeUrl = url;
        return new Response(null, { status: 200 });
      }
      if (url.pathname === '/api/experience') return Response.json({ message: 'stop-after-init' }, { status: 400 });
      return undefined;
    },
  });
  await pwd.service.signInWithPassword({ handle: 'member', password: 'secret' });
  expect(capturedAuthorizeUrl).not.toBeNull();
  expect(capturedAuthorizeUrl!.searchParams.get('resource')).toBe(cfg.orbitApiResource);
  expect(capturedAuthorizeUrl!.searchParams.get('organization_id')).toBe(cfg.ssoOrganizationId);
  const pwdScopes = (capturedAuthorizeUrl!.searchParams.get('scope') ?? '').split(/\s+/);
  expect(pwdScopes).toContain('orbit:read');
  for (const permission of Object.values(OrbitPermission)) {
    expect(pwdScopes).toContain(permission);
  }

  // sso 槽位遇到 400 invalid_target 不误清空会话；零角色成员拿到空 scope Orbit JWT（HTTP 200）正常保活
  let ssoCount = 0;
  const edge = deviceSetup({
    secure: true,
    nativeSaved: 'edge-refresh',
    refresh: (params) => {
      if (params.has('resource')) {
        return token(jwtFor({ aud: cfg.orbitApiResource, organization_id: cfg.ssoOrganizationId, scope: '' }));
      }
      ssoCount += 1;
      if (ssoCount === 1) {
        return token('sso-ok', { refresh_token: 'edge-refresh-2', id_token: knownIdToken });
      }
      return Response.json({ error: 'invalid_target' }, { status: 400 });
    },
  });
  expect(await edge.service.restoreSession()).toMatchObject({ authenticated: true });
  expect(await edge.service.getApiToken('sso', { forceRefresh: true })).toBeNull();
  expect(edge.service.getState()).toMatchObject({ authenticated: true });
  const emptyScopeJwt = await edge.service.getApiToken('orbit');
  expect(emptyScopeJwt?.split('.')).toHaveLength(3);
  expect(edge.service.getState()).toMatchObject({ authenticated: true });
});
