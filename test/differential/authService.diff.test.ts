import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, mock } from 'bun:test';
import {
  assertSameValue,
  captureStep,
  normalizeValue,
  type StepOutcome,
} from '../../server/specs/differential/harness';

/**
 * 差分测试（Differential Testing）：AuthService 旧实现 vs 当前实现。
 *
 * 使用脚本化 fetch / electron / secrets / deviceStore，对比同一操作序列下
 * 每一步返回值、异常、状态事件、网络请求与依赖调用轨迹。
 */
const SSO = 'https://sso.lecspace.top';
const ORG = 'lec-studio';

type World = {
  trace: unknown[];
  fetchCalls: Array<{ url: string; method: string; body?: string; auth?: string | null }>;
  tokenSeq: number;
  refreshSeq: number;
  refreshToken: string | null;
  config: Record<string, unknown>;
  deviceRecord: unknown;
  tokenFailure: { status: number; code: string; description?: string } | null;
  states: unknown[];
};

let world: World;
let restoreFetch: typeof globalThis.fetch;

function makeJwt(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${header}.${payload}.sig`;
}

const profileClaims = {
  sub: 'A',
  iss: SSO,
  username: 'alice',
  name: 'Alice',
  picture: 'https://example.test/a.png',
  organizations: [ORG],
  organization_roles: [`${ORG}:admin`],
};

const fakeSession = {
  cookies: {
    set: async (cookie: unknown) => {
      world.trace.push(['cookies.set', normalizeValue(cookie)]);
    },
    flushStore: async () => {
      world.trace.push(['cookies.flushStore']);
    },
    get: async () => [],
    remove: async () => undefined,
  },
  clearStorageData: async (opts?: unknown) => {
    world.trace.push(['session.clearStorageData', normalizeValue(opts)]);
  },
  webRequest: { onHeadersReceived: () => undefined },
  setPermissionCheckHandler: () => undefined,
  setPermissionRequestHandler: () => undefined,
  on: () => undefined,
};

mock.module('electron', () => ({
  BrowserWindow: class {},
  powerMonitor: { on: () => undefined, removeListener: () => undefined },
  session: {
    fromPartition: (partition: string) => {
      world?.trace.push(['session.fromPartition', partition]);
      return fakeSession;
    },
    defaultSession: fakeSession,
  },
  shell: {
    openExternal: async (url: string) => {
      world.trace.push(['shell.openExternal', url]);
    },
  },
}));

const { AuthService: CurrentAuthService } = await import('../../electron/auth/authService');
const { AuthService: LegacyAuthService } = await import('./legacy/authService.legacy');

const INVITE = {
  id: 'inv-1',
  code: 'LEC-TEST',
  label: '录取',
  status: 'active',
  usedCount: 0,
  maxUses: null,
  expiresAt: null,
  allowedStudentNumbers: [],
};

const CHALLENGE = {
  challengeId: 'ch-1',
  appName: 'LecDoc',
  clientHost: 'doc.lecspace.top',
  confirmCode: '1234',
  requesterIp: '127.0.0.1',
  riskLevel: 'normal',
  status: 'pending',
  expiresAt: 1_800_003_600_000,
};

function makeFetch(world: World): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = String(init?.method ?? 'GET');
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? init.body : undefined;
    world.fetchCalls.push({ url, method, body, auth: headers.get('authorization') });
    world.trace.push(['fetch', method, url, headers.get('authorization'), body]);

    if (url === `${SSO}/oidc/.well-known/openid-configuration`) {
      return Response.json({
        issuer: SSO,
        authorization_endpoint: `${SSO}/oidc/auth`,
        token_endpoint: `${SSO}/oidc/token`,
        userinfo_endpoint: `${SSO}/oidc/me`,
        revocation_endpoint: `${SSO}/oidc/token/revocation`,
      });
    }
    if (url === `${SSO}/oidc/token`) {
      if (world.tokenFailure) {
        const failure = world.tokenFailure;
        world.tokenFailure = null;
        return Response.json(
          { error: failure.code, error_description: failure.description },
          { status: failure.status },
        );
      }
      const params = new URLSearchParams(body ?? '');
      const resource = params.get('resource');
      const token = resource
        ? `orbit-access-${++world.tokenSeq}`
        : `sso-access-${++world.tokenSeq}`;
      const refreshToken = `refresh-${++world.refreshSeq}`;
      return Response.json({
        access_token: token,
        refresh_token: refreshToken,
        expires_in: 3600,
        id_token: makeJwt(profileClaims),
      });
    }
    if (url === `${SSO}/oidc/me`) {
      return Response.json({
        sub: 'A',
        username: 'alice',
        name: 'Alice',
        picture: 'https://example.test/a.png',
        organizations: [ORG],
        organization_roles: [`${ORG}:admin`],
      });
    }
    if (url === `${SSO}/oidc/token/revocation`) {
      return new Response(null, { status: 200 });
    }
    if (url === 'https://orbit.lecspace.top/api/v1/me') {
      return Response.json({ userId: 'A', permissions: ['punch:member:manage'] });
    }
    if (url.startsWith(`${SSO}/api/lec/studio-invites`)) {
      if (method === 'GET') return Response.json({ items: [INVITE] });
      return Response.json(INVITE);
    }
    if (url === `${SSO}/api/lec/orbit-auth/challenges/ch-1` && method === 'GET') {
      return Response.json(CHALLENGE);
    }
    if (url === `${SSO}/api/lec/orbit-auth/challenges/ch-1/decision` && method === 'POST') {
      const decision = JSON.parse(body ?? '{}') as { action?: string };
      return Response.json({ ...CHALLENGE, status: decision.action === 'approve' ? 'approved' : 'denied' });
    }
    if (url === `${SSO}/api/my-account` && method === 'PATCH') {
      return Response.json({ ok: true });
    }
    if (url === `${SSO}/api/verifications/password` && method === 'POST') {
      return Response.json({ verificationRecordId: 'vr-1' });
    }
    if (url === `${SSO}/api/my-account/password` && method === 'POST') {
      return Response.json({ ok: true });
    }
    if (url === `${SSO}/api/lec/account/me` && method === 'GET') {
      return Response.json({
        socialConnections: [
          {
            connectorId: 'github',
            target: 'github',
            name: 'GitHub',
            linked: true,
            identity: {
              userId: 'gh-1',
              username: 'alice',
              name: 'Alice',
              email: 'alice@example.test',
              avatar: 'https://example.test/gh.png',
              profileUrl: 'https://github.com/alice',
            },
          },
        ],
      });
    }
    if (url === 'https://orbit.lecspace.top/api/v1/members' && method === 'GET') {
      return Response.json({
        items: [
          {
            userId: 'A',
            username: 'alice',
            displayName: 'Alice',
            avatar: 'https://example.test/a.png',
            isCaptain: true,
            enrollYear: 2024,
            social: {
              github: { username: 'alice', name: 'Alice', avatar: 'x', profileUrl: 'y' },
              feishu: { name: '爱丽丝', enName: 'Alice', avatar: 'z', linked: true },
            },
          },
        ],
      });
    }
    if (url === `${SSO}/api/lec/studio/members`) {
      return Response.json({
        items: [{ id: 'A', username: 'alice', name: 'Alice', enrollYear: 2024, roles: ['captain'] }],
      });
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;
}

function resetWorld(): World {
  return {
    trace: [],
    fetchCalls: [],
    tokenSeq: 0,
    refreshSeq: 0,
    refreshToken: 'refresh-init',
    config: { cachedProfile: null },
    deviceRecord: null,
    tokenFailure: null,
    states: [],
  };
}

type Ctx = {
  service: any;
  world: World;
};

function makeDeps(ctx: Ctx) {
  const secrets = {
    isAvailable: () => true,
    getRefreshToken: (key: string) => {
      world.trace.push(['secrets.getRefreshToken', key]);
      return world.refreshToken;
    },
    setRefreshToken: (key: string, token: string) => {
      world.trace.push(['secrets.setRefreshToken', key, token]);
      world.refreshToken = token;
    },
    deleteRefreshToken: (key: string) => {
      world.trace.push(['secrets.deleteRefreshToken', key]);
      world.refreshToken = null;
    },
  };
  const configStore = {
    get: () => {
      world.trace.push(['configStore.get']);
      return { ...world.config };
    },
    update: (patch: Record<string, unknown>) => {
      world.trace.push(['configStore.update', normalizeValue(patch)]);
      Object.assign(world.config, patch);
      return { ...world.config };
    },
  };
  const deviceStore = {
    read: () => {
      world.trace.push(['deviceStore.read']);
      return world.deviceRecord;
    },
    write: (record: unknown) => {
      world.trace.push(['deviceStore.write', normalizeValue(record)]);
      world.deviceRecord = record;
    },
    clear: () => {
      world.trace.push(['deviceStore.clear']);
      world.deviceRecord = null;
    },
  };
  return { secrets, configStore, deviceStore };
}

function buildSteps(): Array<(ctx: Ctx) => unknown> {
  return [
    ({ service }) => service.getState(),
    ({ service }) => ({
      shared: Boolean(service.getSharedSession()),
      deviceMode: service.isDeviceMode(),
      canAutoBridge: service.canAutoBridgeDocSignIn(),
      canRemember: service.canRememberDevice(),
    }),
    ({ service }) => {
      service.startKeepAlive();
      service.startKeepAlive();
      return true;
    },
    ({ service }) => {
      service.dispose();
      return true;
    },
    ({ service, world }) => {
      const unsubscribe = service.onStateChanged((state: unknown) => {
        world.states.push(normalizeValue(state));
      });
      const state = service.getState();
      unsubscribe();
      return { state, states: world.states.length };
    },
    async ({ service }) => {
      const state = await service.restoreSession();
      return { state, auth: service.getState(), calls: world.fetchCalls.length };
    },
    async ({ service }) => {
      const token = await service.getApiToken('sso', { forceRefresh: true });
      return { token, state: service.getState(), calls: world.fetchCalls.length };
    },
    async ({ service }) => {
      const token = await service.getApiToken('orbit', { forceRefresh: true });
      return { token, state: service.getState(), calls: world.fetchCalls.length };
    },
    async ({ service }) => {
      const token = await service.getApiToken('orbit', { forceRefresh: true });
      return { token, state: service.getState(), calls: world.fetchCalls.length };
    },
    async ({ service, world }) => {
      const state = service.getState();
      return { state, cachedTokens: [...service.tokenCache.entries()], worldTokenSeq: world.tokenSeq };
    },
    async ({ service }) => {
      const challenge = await service.fetchApproveChallenge('ch-1');
      const decision = await service.submitApproveDecision('ch-1', 'approve');
      return { challenge, decision };
    },
    async ({ service }) => {
      const avatar = await service.updateAvatarUrl('https://example.test/new.png');
      const removed = await service.updateAvatarUrl(null);
      return { avatar, removed, state: service.getState() };
    },
    async ({ service }) => {
      const result = await service.changePassword({ currentPassword: 'old', newPassword: 'new' });
      return { result, state: service.getState() };
    },
    async ({ service }) => service.getSocialConnections(),
    async ({ service }) => service.listStudioMembers(),
    async ({ service }) => service.listStudioInvites(),
    async ({ service }) => service.createStudioInvite({
      label: '录取',
      maxUses: null,
      expiresInDays: null,
      allowedStudentNumbers: null,
    }),
    async ({ service }) => service.revokeStudioInvite('inv-1'),
    async ({ service, world }) => {
      world.tokenFailure = { status: 400, code: 'invalid_grant', description: 'refresh token expired' };
      const token = await service.getApiToken('sso', { forceRefresh: true });
      return { token, state: service.getState(), tokenSeq: world.tokenSeq };
    },
    async ({ service, world }) => {
      world.tokenFailure = { status: 400, code: 'invalid_target' };
      const token = await service.getApiToken('orbit', { forceRefresh: true });
      return { token, state: service.getState() };
    },
    async ({ service, world }) => {
      const result = await service.signOut();
      return { result, state: service.getState(), refreshToken: world.refreshToken };
    },
    ({ service }) => {
      service.dispose();
      return true;
    },
  ];
}

async function captureStepAsync(fn: () => unknown): Promise<StepOutcome> {
  try {
    return { status: 'ok', value: await fn() };
  } catch (error) {
    const err = error as { name?: string; message?: string };
    return { status: 'error', error: { name: err?.name ?? 'Error', message: err?.message ?? String(error) } };
  }
}

async function runScenario(Engine: any, seed: number) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-auth-diff-'));
  try {
    const realNow = Date.now;
    const realRandom = Math.random;
    const realFetch = globalThis.fetch;
    let clock = 1_800_000_000_000;
    let rng = (seed >>> 0) || 0x9e3779b9;
    Date.now = () => {
      clock += 1;
      return clock;
    };
    Math.random = () => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      return rng / 4294967296;
    };
    world = resetWorld();
    globalThis.fetch = makeFetch(world);
    restoreFetch = realFetch;
    const ctx: Ctx = { service: null, world };
    const outcomes: StepOutcome[] = [];
    try {
      const deps = makeDeps(ctx);
      ctx.service = new Engine(deps.secrets, deps.configStore, deps.deviceStore, async () => {
        world.trace.push(['beforeClearCookies']);
      });
      for (const step of buildSteps()) {
        outcomes.push(await captureStepAsync(() => step(ctx)));
      }
    } finally {
      Date.now = realNow;
      Math.random = realRandom;
      globalThis.fetch = realFetch;
    }
    return {
      outcomes,
      trace: normalizeValue(world.trace),
      fetchCalls: normalizeValue(world.fetchCalls),
      states: normalizeValue(world.states),
      config: normalizeValue(world.config),
      refreshToken: world.refreshToken,
    };
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

describe('差分：AuthService 固定特征场景', () => {
  it('状态/令牌刷新/审批/账号操作/工作室成员与邀请/登出流程结果与轨迹一致', async () => {
    const legacyRun = await runScenario(LegacyAuthService, 20261220);
    const currentRun = await runScenario(CurrentAuthService, 20261220);
    assertSameValue(legacyRun.outcomes, currentRun.outcomes, 'AuthService 每步结果');
    assertSameValue(legacyRun.fetchCalls, currentRun.fetchCalls, 'AuthService 网络请求序列');
    assertSameValue(legacyRun.trace, currentRun.trace, 'AuthService 依赖调用轨迹');
    assertSameValue(legacyRun.states, currentRun.states, 'AuthService 状态事件');
    assertSameValue(legacyRun.config, currentRun.config, 'AuthService 配置写入');
    assertSameValue(legacyRun.refreshToken, currentRun.refreshToken, 'AuthService refresh token');
  });
});
