import { expect, mock, spyOn, test } from 'bun:test';
import { act } from 'react';
import axios, { AxiosHeaders } from 'axios';
import { HubPage } from '../src/pages/hub';
import { orbitServerApi, type MiniAppEngagementStats } from '../src/services/orbitServerApi';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import {
  OrbitAppManifestSchema,
  type MiniAppCatalogItem,
  type MiniAppDetail,
  type MiniAppEngine,
  type MiniAppType,
  type MiniAppVersionItem,
  type MiniAppVisibility,
  type OrbitAppManifest,
  type RunningMiniAppState,
} from '../src/shared/miniapp';
import {
  buildHubAppShareLink,
  parseHubAppDeepLink,
  resolveDefaultUploadVisibility,
  resolveHubExtensionKind,
} from '../src/pages/hub/hubExtensionUx';
import { flush, member, setupOrbit, state } from './helpers/orbitQueries';
import { mount, setupDom } from './helpers/queryDom';

function ensureRaf(): void {
  if (typeof globalThis.requestAnimationFrame !== 'function') {
    Object.assign(globalThis, {
      requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
      cancelAnimationFrame: (id: number) => clearTimeout(id),
    });
  }
}

function makeManifest(input: {
  id: string;
  name: string;
  type?: MiniAppType;
  engine?: MiniAppEngine;
  overlay?: boolean;
  description?: string;
}): OrbitAppManifest {
  const manifest = {
    schemaVersion: 1,
    id: input.id,
    name: input.name,
    version: '1.0.0',
    type: input.type ?? 'miniapp',
    engine: input.engine ?? 'web',
    entry: 'index.html',
    description: input.description ?? '',
    tags: [],
    permissions: { scopes: input.overlay ? ['window.overlay'] : [] },
  };
  if (input.overlay) {
    return OrbitAppManifestSchema.parse({
      ...manifest,
      window: { defaultMode: 'overlay', supportedModes: ['overlay'], width: 296, height: 300 },
    });
  }
  return OrbitAppManifestSchema.parse({
    ...manifest,
    window: { defaultMode: 'workspace', supportedModes: ['sidepanel', 'workspace', 'standalone'] },
  });
}

function makeVersion(manifest: OrbitAppManifest): MiniAppVersionItem {
  return {
    id: `${manifest.id}-v1`,
    appId: manifest.id,
    version: manifest.version,
    channel: 'release',
    status: 'approved',
    sourceType: 'rustfs',
    bundleUrl: `https://example.test/${manifest.id}.zip`,
    bundleSha256: 'a'.repeat(64),
    bundleSize: 1024,
    manifest,
    changelog: '',
    uploaderId: '甲',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeCatalogItem(input: {
  manifest: OrbitAppManifest;
  ownerId?: string;
  visibility?: MiniAppVisibility;
  publishMode?: 'review' | 'team_direct';
  playCount?: number;
  uniquePlayers?: number;
  avgRating?: number | null;
  ratingCount?: number;
  activePlayerCount?: number;
}): miniAppFixture {
  const version = makeVersion(input.manifest);
  const item: MiniAppCatalogItem = {
    id: input.manifest.id,
    name: input.manifest.name,
    type: input.manifest.type,
    engine: input.manifest.engine,
    description: input.manifest.description,
    iconUrl: '',
    tags: input.manifest.tags,
    ownerId: input.ownerId ?? '甲',
    ownerName: '作者甲',
    ownerAvatar: '',
    status: 'published',
    visibility: input.visibility ?? 'public',
    publishMode: input.publishMode ?? 'review',
    featuredRank: 0,
    playCount: input.playCount ?? 0,
    uniquePlayers: input.uniquePlayers ?? 0,
    avgRating: input.avgRating ?? null,
    ratingCount: input.ratingCount ?? 0,
    activePlayerCount: input.activePlayerCount ?? 0,
    activeVersion: version,
    latestVersion: version,
    pendingVersion: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  return { item, version };
}

interface miniAppFixture {
  item: MiniAppCatalogItem;
  version: MiniAppVersionItem;
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const button = Array.from(root.querySelectorAll('button'))
    .find((item) => item.textContent?.trim() === text || item.textContent?.includes(text));
  if (!button) throw new Error(`未找到按钮：${text}`);
  return button;
}

function setReactInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

async function mountHubWithCatalog(items: MiniAppCatalogItem[]) {
  setupDom();
  ensureRaf();
  const f = setupOrbit();
  const auth = member('甲');
  useOrbitStore.setState({ ready: true, activeTab: 'hub', auth });
  f.bridge.hub.listBuiltins.mockResolvedValue([]);
  f.bridge.hub.listInstalled.mockResolvedValue([]);
  f.catalog.mockResolvedValue(items);
  f.presence.mockResolvedValue([]);
  state().setActiveTab('hub');
  const page = await mount(<HubPage />);
  await act(async () => {
    await flush();
  });
  return { f, page };
}

test('Hub 扩展分类复用 Step 3 规则：工具默认 unlisted，游戏默认 public', () => {
  const tool = makeManifest({ id: 'team-formatter', name: '表单整理工具' });
  const minigame = makeManifest({ id: 'puzzle-game', name: '拼图小游戏', type: 'minigame' });
  const nativeMiniapp = makeManifest({ id: 'native-app', name: '引擎应用', engine: 'cocos' });
  const overlay = makeManifest({ id: 'overlay-app', name: '悬浮应用', overlay: true });
  const official = makeManifest({ id: 'orbit-desktop-pet', name: 'Orbit 桌宠', overlay: true });

  expect(resolveHubExtensionKind(tool, 'public')).toBe('tool');
  expect(resolveHubExtensionKind(tool, 'unlisted')).toBe('tool');
  expect(resolveHubExtensionKind(minigame, 'public')).toBe('game');
  expect(resolveHubExtensionKind(nativeMiniapp, 'public')).toBe('game');
  expect(resolveHubExtensionKind(overlay, 'public')).toBe('system');
  expect(resolveHubExtensionKind(official, 'unlisted')).toBe('system');

  expect(resolveDefaultUploadVisibility(tool)).toBe('unlisted');
  expect(resolveDefaultUploadVisibility(minigame)).toBe('public');
  expect(resolveDefaultUploadVisibility(nativeMiniapp)).toBe('public');
  expect(resolveDefaultUploadVisibility(overlay)).toBe('public');

  expect(parseHubAppDeepLink('#hub-app/team-formatter')).toBe('team-formatter');
  expect(parseHubAppDeepLink('#hub-app/bad/extra')).toBeNull();
  expect(buildHubAppShareLink('team-formatter')).toContain('#hub-app/team-formatter');
});

test('工具分区与卡片隐藏引擎/在线/排行等游戏字段，游戏卡片保持原样', async () => {
  const tool = makeCatalogItem({
    manifest: makeManifest({ id: 'team-formatter', name: '表单整理工具' }),
  });
  const game = makeCatalogItem({
    manifest: makeManifest({ id: 'puzzle-game', name: '拼图小游戏', type: 'minigame', engine: 'cocos' }),
    playCount: 20,
    uniquePlayers: 10,
    avgRating: 4.5,
    ratingCount: 2,
    activePlayerCount: 3,
  });
  const { page } = await mountHubWithCatalog([tool.item, game.item]);
  try {
    expect(page.el.textContent).toContain('表单整理工具');
    expect(page.el.textContent).toContain('拼图小游戏');

    const toolCard = page.el.querySelector('[aria-label="表单整理工具"]');
    const gameCard = page.el.querySelector('[aria-label="拼图小游戏"]');
    expect(toolCard).toBeTruthy();
    expect(gameCard).toBeTruthy();
    const toolText = toolCard?.textContent ?? '';
    const gameText = gameCard?.textContent ?? '';

    expect(toolText).toContain('工具');
    expect(toolText).not.toContain('Web');
    expect(toolText).not.toContain('暂无评分');
    expect(toolText).not.toContain('数据趋势');
    expect(toolText).not.toContain('人在玩');
    expect(toolText).not.toContain('10人');

    expect(gameText).toContain('小游戏');
    expect(gameText).toContain('Cocos');
    expect(gameText).toContain('4.5 (2)');
    expect(gameText).toContain('10人 · 20局');
    expect(gameText).toContain('数据趋势');

    await act(async () => {
      buttonByText(page.el, '工具').click();
      await flush();
    });
    expect(page.el.textContent).toContain('表单整理工具');
    expect(page.el.textContent).not.toContain('拼图小游戏');

    await act(async () => {
      buttonByText(page.el, '小游戏').click();
      await flush();
    });
    expect(page.el.textContent).toContain('拼图小游戏');
    expect(page.el.textContent).not.toContain('表单整理工具');
  } finally {
    await page.unmount();
    mock.restore();
  }
});

test('unlisted 不出现在公开目录，owner 在“我的作品”可见并可查看详情与分享链接', async () => {
  const unlisted = makeCatalogItem({
    manifest: makeManifest({ id: 'team-tool', name: '内部工具箱' }),
    ownerId: '甲',
    visibility: 'unlisted',
    publishMode: 'team_direct',
  });
  setupDom();
  ensureRaf();
  const f = setupOrbit();
  const auth = member('甲');
  useOrbitStore.setState({ ready: true, activeTab: 'hub', auth });
  f.bridge.hub.listBuiltins.mockResolvedValue([]);
  f.bridge.hub.listInstalled.mockResolvedValue([]);
  f.catalog.mockImplementation(async (params) => (params?.mine ? [unlisted.item] : [unlisted.item]));
  f.presence.mockResolvedValue([]);
  state().setActiveTab('hub');
  const detail: MiniAppDetail = { ...unlisted.item, versions: [unlisted.version] };
  const getDetail = spyOn(orbitServerApi, 'getMiniApp').mockResolvedValue(detail);
  const page = await mount(<HubPage />);
  try {
    await act(async () => {
      await flush();
    });
    expect(page.el.textContent).not.toContain('内部工具箱');

    await act(async () => {
      buttonByText(page.el, '我的作品').click();
      await flush();
    });
    expect(f.catalog).toHaveBeenCalledWith({ mine: true });
    expect(page.el.textContent).toContain('内部工具箱');
    expect(page.el.textContent).toContain('unlisted · 团队可见');
    expect(page.el.textContent).toContain('团队直发');

    await act(async () => {
      buttonByText(page.el, '详情与分享').click();
      await flush();
    });
    expect(getDetail).toHaveBeenCalledWith('team-tool');
    const bodyText = document.body.textContent ?? '';
    expect(bodyText).toContain('复制作品链接');
    expect(bodyText).toContain('复制作品 ID');
    expect(bodyText).toContain('team-tool');
    expect(bodyText).toContain('unlisted 不会进入公开目录');
    expect(bodyText).not.toContain('引擎：');
    expect(bodyText).not.toContain('评分：');
  } finally {
    await page.unmount();
    mock.restore();
  }
});

test('内部成员可通过分享链接 hash 或按作品 ID 打开 unlisted 作品详情', async () => {
  const unlisted = makeCatalogItem({
    manifest: makeManifest({ id: 'team-tool', name: '内部工具箱' }),
    ownerId: '甲',
    visibility: 'unlisted',
    publishMode: 'team_direct',
  });
  setupDom();
  ensureRaf();
  window.location.hash = '#hub-app/team-tool';
  const f = setupOrbit();
  const auth = member('乙');
  useOrbitStore.setState({ ready: true, activeTab: 'hub', auth });
  f.bridge.hub.listBuiltins.mockResolvedValue([]);
  f.bridge.hub.listInstalled.mockResolvedValue([]);
  f.catalog.mockResolvedValue([]);
  f.presence.mockResolvedValue([]);
  state().setActiveTab('hub');
  const detail: MiniAppDetail = { ...unlisted.item, versions: [unlisted.version] };
  const getDetail = spyOn(orbitServerApi, 'getMiniApp').mockResolvedValue(detail);
  const page = await mount(<HubPage />);
  try {
    await act(async () => {
      await flush();
    });
    expect(getDetail).toHaveBeenCalledWith('team-tool');
    expect(document.body.textContent).toContain('内部工具箱');
    expect(document.body.textContent).toContain('仅内部成员通过 ID 或链接可见');
    expect(document.body.textContent).not.toContain('引擎：');

    await act(async () => {
      buttonByText(document.body, '关闭').click();
      await flush();
      buttonByText(page.el, '按 ID 打开').click();
      await flush();
    });
    const lookupInput = document.body.querySelector<HTMLInputElement>('input[placeholder*="输入作品 ID"]');
    if (!lookupInput) throw new Error('按 ID 打开输入框未渲染');
    await act(async () => {
      setReactInputValue(lookupInput, 'team-tool');
      await flush();
    });
    const openDetailButton = buttonByText(document.body, '打开详情');
    expect(openDetailButton.disabled).toBe(false);
    await act(async () => {
      openDetailButton.click();
      await flush();
    });
    expect(getDetail).toHaveBeenCalledTimes(2);
  } finally {
    await page.unmount();
    mock.restore();
  }
});

async function openUploadDialogForTest() {
  setupDom();
  ensureRaf();
  const f = setupOrbit();
  const auth = member('甲');
  useOrbitStore.setState({ ready: true, activeTab: 'hub', auth });
  f.bridge.hub.listBuiltins.mockResolvedValue([]);
  f.bridge.hub.listInstalled.mockResolvedValue([]);
  f.catalog.mockResolvedValue([]);
  f.presence.mockResolvedValue([]);
  state().setActiveTab('hub');
  const page = await mount(<HubPage />);
  await act(async () => {
    buttonByText(document.body, '上传 / 导入').click();
    await flush();
  });
  return { f, page };
}

async function fillGitHubManifest(manifest: OrbitAppManifest) {
  await act(async () => {
    buttonByText(document.body, 'GitHub Releases 导入').click();
    await flush();
  });
  const urlInput = document.body.querySelector<HTMLInputElement>('input[placeholder*="GitHub Releases ZIP"]');
  const shaInput = document.body.querySelector<HTMLInputElement>('input[placeholder*="64 位 SHA256"]');
  const manifestTextarea = document.body.querySelector<HTMLTextAreaElement>('textarea[placeholder*="orbit.manifest.json"]');
  if (!urlInput || !shaInput || !manifestTextarea) throw new Error('GitHub 导入表单未渲染');
  await act(async () => {
    setReactInputValue(urlInput, 'https://github.com/lec-org/tools/releases/download/v1.0.0/tool.zip');
    setReactInputValue(shaInput, 'b'.repeat(64));
    setReactInputValue(manifestTextarea, JSON.stringify(manifest));
    await flush();
  });
  const form = document.body.querySelector<HTMLFormElement>('form');
  if (!form) throw new Error('上传表单未渲染');
  return form;
}

test('GitHub 导入工具默认透传 unlisted，minigame 默认 public，且允许显式改回 public', async () => {
  const toolManifest = makeManifest({ id: 'team-tool', name: '团队工具' });
  const toolFixture = makeCatalogItem({ manifest: toolManifest, visibility: 'unlisted', publishMode: 'team_direct' });
  const importSpy = spyOn(orbitServerApi, 'importGitHubMiniApp').mockResolvedValue(toolFixture.item);
  const { page } = await openUploadDialogForTest();
  try {
    const form = await fillGitHubManifest(toolManifest);
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(importSpy).toHaveBeenCalledTimes(1);
    expect(importSpy.mock.calls[0]?.[0].visibility).toBe('unlisted');
  } finally {
    await page.unmount();
    mock.restore();
  }

  const minigameManifest = makeManifest({ id: 'team-game', name: '团队小游戏', type: 'minigame' });
  const gameFixture = makeCatalogItem({ manifest: minigameManifest });
  const importGame = spyOn(orbitServerApi, 'importGitHubMiniApp').mockResolvedValue(gameFixture.item);
  const second = await openUploadDialogForTest();
  try {
    const form = await fillGitHubManifest(minigameManifest);
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(importGame.mock.calls[0]?.[0].visibility).toBe('public');
  } finally {
    await second.page.unmount();
    mock.restore();
  }

  const explicitPublic = spyOn(orbitServerApi, 'importGitHubMiniApp').mockResolvedValue(toolFixture.item);
  const third = await openUploadDialogForTest();
  try {
    const form = await fillGitHubManifest(toolManifest);
    await act(async () => {
      buttonByText(document.body, '公开（需审核）').click();
      await flush();
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(explicitPublic.mock.calls[0]?.[0].visibility).toBe('public');
  } finally {
    await third.page.unmount();
    mock.restore();
  }
});

test('ZIP 上传工具默认透传 unlisted 可见性', async () => {
  const toolManifest = makeManifest({ id: 'team-tool', name: '团队工具' });
  const fixture = makeCatalogItem({ manifest: toolManifest, visibility: 'unlisted', publishMode: 'team_direct' });
  const uploadSpy = spyOn(orbitServerApi, 'uploadMiniAppZip').mockResolvedValue(fixture.item);
  const { f, page } = await openUploadDialogForTest();
  try {
    f.bridge.hub.pickZipFile = mock(async () => ({
      ok: true,
      filePath: '/tmp/team-tool.zip',
      fileName: 'team-tool.zip',
      sizeBytes: 1024,
      manifest: toolManifest,
    }));
    f.bridge.hub.readZipFileBase64 = mock(async () => ({
      fileName: 'team-tool.zip',
      sizeBytes: 1024,
      base64: btoa('zip-bytes'),
    }));
    await act(async () => {
      buttonByText(document.body, '选择构建包').click();
      await flush();
    });
    expect(document.body.textContent).toContain('团队工具');
    const form = document.body.querySelector<HTMLFormElement>('form');
    if (!form) throw new Error('上传表单未渲染');
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(uploadSpy.mock.calls[0]?.[0].visibility).toBe('unlisted');
  } finally {
    await page.unmount();
    mock.restore();
  }
});

test('本地构建目录启动提示改为保存后自动刷新，不再要求手动刷新', async () => {
  const toolManifest = makeManifest({ id: 'team-tool', name: '团队工具' });
  const toasts = await import('../src/services/orbitToast');
  const notify = spyOn(toasts, 'notifyToast').mockImplementation(() => {});
  const { f, page } = await openUploadDialogForTest();
  try {
    await act(async () => {
      buttonByText(document.body, '取消').click();
      await flush();
    });
    const running: RunningMiniAppState = {
      appId: toolManifest.id,
      name: toolManifest.name,
      type: toolManifest.type,
      engine: toolManifest.engine,
      version: toolManifest.version,
      mode: 'workspace',
      supportedModes: toolManifest.window.supportedModes,
      sidepanelWidth: 400,
      source: 'local-dir',
      crossOriginIsolated: false,
      loading: false,
      overlayHidden: false,
    };
    f.bridge.hub.pickLocalDir = mock(async () => ({
      ok: true,
      dirPath: '/tmp/team-tool',
      manifest: toolManifest,
    }));
    f.bridge.hub.launchLocalDir = mock(async () => running);
    await act(async () => {
      buttonByText(page.el, '本地调试').click();
      await flush();
    });
    await act(async () => {
      buttonByText(document.body, '选择应用目录').click();
      await flush();
    });
    await act(async () => {
      buttonByText(document.body, '在容器中运行').click();
      await flush();
    });
    expect(notify).toHaveBeenCalled();
    const descriptions = notify.mock.calls.map((call) => call[0].description ?? '');
    expect(descriptions.some((text) => text.includes('保存文件后自动刷新'))).toBe(true);
    expect(descriptions.some((text) => text.includes('修改构建文件后'))).toBe(false);
    expect(descriptions.some((text) => text.includes('查看更改'))).toBe(false);
  } finally {
    await page.unmount();
    mock.restore();
  }
});

test('uploadMiniAppZip 在表单中透传 visibility', async () => {
  setupDom();
  ensureRaf();
  setupOrbit();
  let captured: { data?: unknown } | undefined;
  spyOn(axios.Axios.prototype, 'request').mockImplementation(async (config) => {
    captured = config;
    return {
      data: { id: 'team-tool' },
      status: 200,
      statusText: 'OK',
      headers: new AxiosHeaders(),
      config,
    };
  });
  const result = await orbitServerApi.uploadMiniAppZip({
    blob: new Blob(['zip']),
    fileName: 'team-tool.zip',
    channel: 'release',
    changelog: '',
    visibility: 'unlisted',
  });
  expect(result.id).toBe('team-tool');
  const form = captured?.data;
  expect(form).toBeInstanceOf(FormData);
  if (!(form instanceof FormData)) throw new Error('未提交 FormData');
  expect(form.get('visibility')).toBe('unlisted');
});

test('未登录时在“我的作品”点击刷新会安全清空个人目录', async () => {
  setupDom();
  ensureRaf();
  const f = setupOrbit();
  useOrbitStore.setState({ ready: true, activeTab: 'hub', auth: useOrbitStore.getInitialState().auth });
  f.bridge.hub.listBuiltins.mockResolvedValue([]);
  f.bridge.hub.listInstalled.mockResolvedValue([]);
  f.catalog.mockResolvedValue([]);
  f.presence.mockResolvedValue([]);
  state().setActiveTab('hub');
  const page = await mount(<HubPage />);
  try {
    await act(async () => {
      await flush();
    });
    await act(async () => {
      buttonByText(page.el, '我的作品').click();
      await flush();
    });
    await act(async () => {
      buttonByText(page.el, '刷新').click();
      await flush();
    });
    expect(f.catalog.mock.calls.some((call) => call[0]?.mine === true)).toBe(false);
  } finally {
    await page.unmount();
    mock.restore();
  }
});

test('我的作品支持上传新版本可见性默认、构建包 ID 校验与下架后刷新', async () => {
  const manifest = makeManifest({ id: 'team-tool', name: '团队工具' });
  const fixture = makeCatalogItem({ manifest, ownerId: '甲' });
  const mineItem = { ...fixture.item, visibility: undefined, pendingVersion: null, recoveryVersion: fixture.version };
  setupDom();
  ensureRaf();
  const f = setupOrbit();
  const auth = member('甲');
  useOrbitStore.setState({ ready: true, activeTab: 'hub', auth });
  f.bridge.hub.listBuiltins.mockResolvedValue([]);
  f.bridge.hub.listInstalled.mockResolvedValue([]);
  f.catalog.mockImplementation(async (params) => (params?.mine ? [] : [mineItem]));
  f.presence.mockResolvedValue([]);
  state().setActiveTab('hub');
  const updateStatus = spyOn(orbitServerApi, 'updateMiniAppStatus').mockResolvedValue();
  const page = await mount(<HubPage />);
  try {
    await act(async () => {
      await flush();
    });
    await act(async () => {
      buttonByText(page.el, '我的作品').click();
      await flush();
    });
    expect(page.el.textContent).toContain('团队工具');
    await act(async () => {
      buttonByText(page.el, '上传新版本').click();
      await flush();
    });
    expect(document.body.textContent).toContain('请保留清单中的作品 ID「team-tool」');
    expect(document.body.textContent).toContain('unlisted 团队直发免审核');
    f.bridge.hub.pickZipFile = mock(async () => ({
      ok: true,
      filePath: '/tmp/other.zip',
      fileName: 'other.zip',
      sizeBytes: 100,
      manifest: makeManifest({ id: 'other-tool', name: '其他工具' }),
    }));
    await act(async () => {
      buttonByText(document.body, '选择构建包').click();
      await flush();
    });
    expect(document.body.textContent).toContain('构建包的作品 ID 是 other-tool');
    await act(async () => {
      buttonByText(document.body, '取消').click();
      await flush();
    });
    await act(async () => {
      buttonByText(page.el, '下架作品').click();
      await flush();
    });
    await act(async () => {
      buttonByText(document.body, '确认下架').click();
      await flush();
    });
    expect(updateStatus).toHaveBeenCalledTimes(1);
    expect(f.catalog.mock.calls.filter((call) => call[0]?.mine === true).length).toBeGreaterThanOrEqual(2);
  } finally {
    await page.unmount();
    mock.restore();
  }
});

test('游戏评分成功后刷新作品目录与排行榜', async () => {
  const game = makeCatalogItem({
    manifest: makeManifest({ id: 'puzzle-game', name: '拼图小游戏', type: 'minigame', engine: 'cocos' }),
  });
  const { f, page } = await mountHubWithCatalog([game.item]);
  const stats: MiniAppEngagementStats = {
    appId: 'puzzle-game',
    appName: '拼图小游戏',
    ownerId: '甲',
    totalPlays: 1,
    uniquePlayers: 1,
    avgRating: 4.5,
    ratingCount: 2,
    activePlayers: [],
    myPlayCount: 1,
    myRating: null,
    myRatingChances: 1,
    isOwner: false,
    dailyRatingsRemaining: 1,
    dailyAppRatingsRemaining: 1,
    dailyMaxRatingsGlobal: 10,
    dailyMaxRatingsPerApp: 1,
    canViewPlayers: true,
    dailyTrend: [],
    reviews: [],
    players: [],
  };
  const getStats = spyOn(orbitServerApi, 'getMiniAppStats').mockResolvedValue(stats);
  const rate = spyOn(orbitServerApi, 'rateMiniApp').mockResolvedValue({
    ok: true,
    avgRating: 5,
    ratingCount: 3,
    myRating: { score: 5, comment: '', ratedAt: '2026-01-01T00:00:00.000Z' },
    myRatingChances: 0,
    dailyRatingsRemaining: 0,
    dailyAppRatingsRemaining: 0,
  });
  try {
    await act(async () => {
      buttonByText(page.el, '数据趋势').click();
      await flush();
    });
    expect(getStats).toHaveBeenCalledWith('puzzle-game');
    await act(async () => {
      buttonByText(document.body, '提交评分').click();
      await flush();
    });
    await act(async () => {
      await flush();
    });
    expect(rate).toHaveBeenCalledTimes(1);
    expect(f.catalog.mock.calls.length).toBeGreaterThan(1);
  } finally {
    await page.unmount();
    mock.restore();
  }
});

test('GitHub 导入清单 JSON 非法时安全忽略预览', async () => {
  const { page } = await openUploadDialogForTest();
  try {
    await act(async () => {
      buttonByText(document.body, 'GitHub Releases 导入').click();
      await flush();
    });
    const manifestTextarea = document.body.querySelector<HTMLTextAreaElement>('textarea[placeholder*="orbit.manifest.json"]');
    if (!manifestTextarea) throw new Error('清单输入框未渲染');
    await act(async () => {
      setReactInputValue(manifestTextarea, '{invalid');
      await flush();
    });
    expect(manifestTextarea.value).toBe('{invalid');
  } finally {
    await page.unmount();
    mock.restore();
  }
});

test('排行榜加载失败时保持页面可用', async () => {
  const { page } = await mountHubWithCatalog([]);
  const board = spyOn(orbitServerApi, 'getMiniAppLeaderboard');
  board.mockClear();
  board.mockRejectedValueOnce(new Error('榜单失败'));
  try {
    await act(async () => {
      buttonByText(page.el, '最高评分').click();
      await flush();
    });
    expect(board).toHaveBeenCalledTimes(1);
  } finally {
    await page.unmount();
    mock.restore();
  }
});

test('内置官方示例卡片携带完整 manifest', async () => {
  const manifest = makeManifest({ id: 'official-demo', name: '官方示例' });
  setupDom();
  ensureRaf();
  const f = setupOrbit();
  useOrbitStore.setState({ ready: true, activeTab: 'hub', auth: member('甲') });
  f.bridge.hub.listBuiltins.mockResolvedValue([{ appId: manifest.id, manifest, dirPath: '/tmp/official-demo' }]);
  f.bridge.hub.listInstalled.mockResolvedValue([]);
  f.catalog.mockResolvedValue([]);
  f.presence.mockResolvedValue([]);
  state().setActiveTab('hub');
  const page = await mount(<HubPage />);
  try {
    await act(async () => {
      await flush();
    });
    expect(page.el.textContent).toContain('官方示例');
  } finally {
    await page.unmount();
    mock.restore();
  }
});
