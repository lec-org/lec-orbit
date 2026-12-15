import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act } from 'react';
import { mount, setupDom } from './helpers/queryDom';
import { flush, member, setupOrbit } from './helpers/orbitQueries';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { usePersonalQuery } from '../src/pages/settings/usePersonalResource';

beforeEach(() => {
  setupDom();
  setupOrbit();
});

afterEach(() => mock.restore());

test('普通非管理员成员可正常加载本地形象包、个人 Bot 令牌与桌宠档案', async () => {
  useOrbitStore.setState({ ready: true, auth: member('普通成员', false) });
  const loadPacks = mock(async () => ['orbit-default', 'custom-pack']);
  const loadTokens = mock(async () => ['bot-1']);
  const loadProfile = mock(async () => ({ level: 3 }));

  function Probe() {
    const signedIn = useOrbitStore((s) => s.auth.authenticated);
    const packs = usePersonalQuery(loadPacks, '无法读取形象包', true, false);
    const tokens = usePersonalQuery(loadTokens, '无法读取 Bot 令牌', signedIn, true);
    const profile = usePersonalQuery(loadProfile, '无法读取桌宠状态', signedIn, true);
    return (
      <div>
        {`${packs.data?.join(',') ?? 'none'}|${tokens.data?.join(',') ?? 'none'}|${profile.data?.level ?? 'none'}`}
      </div>
    );
  }

  const page = await mount(<Probe />);
  expect(loadPacks).toHaveBeenCalledTimes(1);
  expect(loadTokens).toHaveBeenCalledTimes(1);
  expect(loadProfile).toHaveBeenCalledTimes(1);
  expect(page.el.textContent).toBe('orbit-default,custom-pack|bot-1|3');
  await page.unmount();
});

test('未登录用户仍可读取本地形象包，但不会请求个人 Bot 与桌宠接口', async () => {
  useOrbitStore.setState({
    ready: true,
    auth: { authenticated: false, profile: null, isStudioMember: false, isAdmin: false, permissions: [] },
  });
  const loadPacks = mock(async () => ['orbit-default', 'local-whale']);
  const loadTokens = mock(async () => ['should-not-run']);

  function Probe() {
    const signedIn = useOrbitStore((s) => s.auth.authenticated);
    const packs = usePersonalQuery(loadPacks, '无法读取形象包', true, false);
    const tokens = usePersonalQuery(loadTokens, '无法读取 Bot 令牌', signedIn, true);
    return <div>{`${packs.data?.join(',') ?? 'none'}|${tokens.data?.join(',') ?? 'none'}|${tokens.loading}`}</div>;
  }

  const page = await mount(<Probe />);
  expect(loadPacks).toHaveBeenCalledTimes(1);
  expect(loadTokens).toHaveBeenCalledTimes(0);
  expect(page.el.textContent).toBe('orbit-default,local-whale|none|false');
  await page.unmount();
});

test('切换账号时个人查询隔离旧账号与迟到结果，本地形象包保持稳定', async () => {
  useOrbitStore.setState({ ready: true, auth: member('alice', false) });
  const slowAlice = Promise.withResolvers<string>();
  let call = 0;
  const loadTokens = mock(() => (++call === 1 ? slowAlice.promise : Promise.resolve('bob-token')));
  const loadPacks = mock(async () => 'local-packs');

  function Probe() {
    const signedIn = useOrbitStore((s) => s.auth.authenticated);
    const packs = usePersonalQuery(loadPacks, '无法读取形象包', true, false);
    const tokens = usePersonalQuery(loadTokens, '无法读取 Bot 令牌', signedIn, true);
    return <div>{`${packs.data ?? 'loading'}|${tokens.data ?? 'loading'}`}</div>;
  }

  const page = await mount(<Probe />);
  expect(page.el.textContent).toBe('local-packs|loading');

  await act(async () => {
    useOrbitStore.getState().setAuthState(member('bob', false));
    await flush();
  });
  expect(page.el.textContent).toBe('local-packs|bob-token');

  await act(async () => {
    slowAlice.resolve('stale-alice-token');
    await flush();
  });
  expect(page.el.textContent).toBe('local-packs|bob-token');
  expect(loadPacks).toHaveBeenCalledTimes(1);
  expect(loadTokens).toHaveBeenCalledTimes(2);
  await page.unmount();
});

test('PushBotPetCard 不依赖管理员工作台查询 Hook', () => {
  const source = fs.readFileSync(
    path.resolve(import.meta.dir, '../src/pages/settings/PushBotPetCard.tsx'),
    'utf8',
  );
  expect(source).not.toContain('adminPanelShared');
  expect(source).not.toContain('useAdminQuery');
});
