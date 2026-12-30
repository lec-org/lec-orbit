import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act } from 'react';
import { OrbitAppManifestSchema, type InstalledMiniAppRecord } from '@shared/miniapp';
import { getOrbitClient } from '@/services/orbitClient';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { SettingsPage } from '../src/pages/settings';
import { mount, setupDom } from './helpers/queryDom';
import { flush, member } from './helpers/orbitQueries';

const manifest = OrbitAppManifestSchema.parse({
  schemaVersion: 1,
  id: 'reminder-widget',
  name: '日程提醒组件',
  version: '1.2.3',
  type: 'miniapp',
  engine: 'web',
  entry: 'index.html',
  description: '桌面提醒与投喂示例扩展',
  tags: [],
  window: { defaultMode: 'overlay', supportedModes: ['overlay'], width: 280, height: 300 },
  permissions: { scopes: ['window.overlay', 'reminders.schedule', 'pet.feed'] },
});

const installedRecord: InstalledMiniAppRecord = {
  appId: manifest.id,
  version: manifest.version,
  sha256: 'a'.repeat(64),
  sizeBytes: 2048,
  installDir: '/tmp/reminder-widget',
  manifest,
  installedAt: 1,
  lastOpenedAt: 1,
};

let page: Awaited<ReturnType<typeof mount>>;
let installed: InstalledMiniAppRecord[];

beforeEach(() => {
  setupDom();
  Object.assign(globalThis, {
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  });
  useOrbitStore.setState({ auth: member('A'), authEpoch: 1 });
  installed = [];
});

afterEach(async () => {
  await page?.unmount();
  mock.restore();
  useOrbitStore.setState(useOrbitStore.getInitialState(), true);
});

function setupBridge(overrides?: {
  state?: { appId: string; enabled: boolean; grantedScopes: string[] };
}) {
  const client = getOrbitClient();
  const state = overrides?.state ?? {
    appId: manifest.id,
    enabled: true,
    grantedScopes: ['window.overlay', 'reminders.schedule', 'pet.feed'],
  };
  const hub = {
    ...client.hub,
    listBuiltins: mock(async () => []),
    listInstalled: mock(async () => installed),
    getRuntimeSnapshot: mock(async () => ({ apps: [] })),
    getExtensionState: mock(async (appId: string) => ({
      ...state,
      appId,
    })),
    setExtensionEnabled: mock(async (appId: string, enabled: boolean) => ({
      appId,
      enabled,
      grantedScopes: state.grantedScopes,
    })),
    revokeExtensionScopes: mock(async (appId: string, scopes: string[]) => ({
      appId,
      enabled: state.enabled,
      grantedScopes: state.grantedScopes.filter((scope) => !scopes.includes(scope)),
    })),
    grantExtensionScopes: mock(async (appId: string, scopes: string[]) => ({
      appId,
      enabled: state.enabled,
      grantedScopes: Array.from(new Set([...state.grantedScopes, ...scopes])),
    })),
    uninstall: mock(async (appId: string) => {
      installed = installed.filter((item) => item.appId !== appId);
    }),
    launch: mock(async (input: { appId: string }) => ({
      appId: input.appId,
      name: manifest.name,
      type: manifest.type,
      engine: manifest.engine,
      version: manifest.version,
      mode: 'overlay',
      supportedModes: ['overlay'],
      sidepanelWidth: 280,
      source: 'installed',
      crossOriginIsolated: false,
      loading: false,
      overlayHidden: false,
    })),
  };
  window.orbit = { ...client, hub };
  return hub;
}

function visiblePanel(): HTMLElement {
  return page.el.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!;
}

function visibleButton(text: string): HTMLButtonElement {
  const button = [...visiblePanel().querySelectorAll('button')]
    .find((item) => item.textContent?.replace(/\s+/g, ' ').trim() === text);
  if (!button) throw new Error(`未找到按钮：${text}`);
  return button;
}

test('未安装扩展时扩展管理显示空态，不渲染固定桌宠/悬浮球卡片', async () => {
  setupBridge();
  useOrbitStore.setState({ settingsCategory: 'extensions', hubInstalled: [] });
  page = await mount(<SettingsPage theme="light" />);
  const text = visiblePanel().textContent ?? '';
  expect(text).toContain('扩展管理');
  expect(text).toContain('尚未安装任何扩展');
  expect(text).not.toContain('桌宠扩展');
  expect(text).not.toContain('悬浮球扩展');
  expect(text).not.toContain('orbit-desktop-pet');
  expect(text).not.toContain('orbit-floating-ball');
});

test('安装扩展后动态出现在扩展管理，可启停、查看并撤销权限、卸载', async () => {
  installed = [installedRecord];
  const hub = setupBridge();
  useOrbitStore.setState({ settingsCategory: 'extensions', hubInstalled: installed });
  page = await mount(<SettingsPage theme="light" />);
  await act(async () => { await flush(); });
  const text = visiblePanel().textContent ?? '';
  expect(text).toContain('日程提醒组件');
  expect(text).toContain('v1.2.3');
  expect(text).toContain('扩展');
  expect(text).toContain('悬浮窗');
  expect(text).toContain('提醒');
  expect(text).toContain('投喂');

  await act(async () => { visibleButton('禁用').click(); await flush(); });
  expect(hub.setExtensionEnabled).toHaveBeenCalledWith(manifest.id, false);
  await act(async () => { await flush(); });
  expect(visiblePanel().textContent).toContain('已停用');
  expect(visibleButton('启用')).toBeTruthy();

  await act(async () => { visibleButton('启用').click(); await flush(); });
  expect(hub.setExtensionEnabled).toHaveBeenCalledWith(manifest.id, true);

  await act(async () => { visibleButton('权限').click(); await flush(); });
  expect(document.body.textContent).toContain('扩展权限');
  expect(document.body.textContent).toContain('已授权');
  const revokeButton = [...document.querySelectorAll('button')]
    .find((item) => item.textContent === '撤销授权')!;
  await act(async () => { revokeButton.click(); await flush(); });
  expect(hub.revokeExtensionScopes).toHaveBeenCalledWith(manifest.id, ['window.overlay']);
  await act(async () => {
    const close = [...document.querySelectorAll('button')]
      .find((item) => item.textContent === '关闭')!;
    close.click();
    await flush();
  });

  await act(async () => { visibleButton('卸载').click(); await flush(); });
  expect(document.body.textContent).toContain('确认卸载');
  const confirm = [...document.querySelectorAll('button')]
    .find((item) => item.textContent === '确认卸载')!;
  await act(async () => { confirm.click(); await flush(); });
  expect(hub.uninstall).toHaveBeenCalledWith(manifest.id);
  await act(async () => { await flush(); });
  expect(visiblePanel().textContent).toContain('尚未安装任何扩展');
});

test('未授权敏感能力时点击打开会先打开权限对话框，不直接启动', async () => {
  installed = [installedRecord];
  const hub = setupBridge({
    state: {
      appId: manifest.id,
      enabled: true,
      grantedScopes: ['window.overlay'],
    },
  });
  useOrbitStore.setState({ settingsCategory: 'extensions', hubInstalled: installed });
  page = await mount(<SettingsPage theme="light" />);
  await act(async () => { await flush(); });
  await act(async () => { visibleButton('打开').click(); await flush(); });
  expect(hub.launch).not.toHaveBeenCalled();
  const body = document.body.textContent ?? '';
  expect(body).toContain('打开前需先授权');
  expect(body).toContain('提醒');
  expect(body).toContain('投喂');
});

test('提醒设置动态提示已安装的提醒扩展，不再出现硬编码悬浮球卡片', async () => {
  installed = [installedRecord];
  setupBridge();
  useOrbitStore.setState({ settingsCategory: 'reminders', hubInstalled: installed });
  page = await mount(<SettingsPage theme="light" />);
  const text = visiblePanel().textContent ?? '';
  expect(text).toContain('已安装提醒扩展');
  expect(text).toContain('日程提醒组件');
  expect(text).toContain('专注日程提醒');
  expect(text).not.toContain('悬浮球扩展');
});
