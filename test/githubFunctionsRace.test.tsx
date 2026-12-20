import { expect, mock, spyOn, test } from 'bun:test';
import { act } from 'react';
import { HubPage } from '../src/pages/hub';
import { orbitServerApi } from '../src/services/orbitServerApi';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { flush, member, setupOrbit, state } from './helpers/orbitQueries';
import { mount, setupDom } from './helpers/queryDom';

const VALID_GH_URL = 'https://github.com/lec-org/demo-game/releases/download/v1.0.0/demo-game.zip';
const VALID_SHA256 = 'a'.repeat(64);
const VALID_MANIFEST = JSON.stringify({
  schemaVersion: 1,
  id: 'demo-fn-game',
  version: '1.0.0',
  name: '云函数竞态测试',
  type: 'minigame',
  engine: 'web',
  entry: 'index.html',
  description: 'race test',
  permissions: { scopes: ['cloud.functions'] },
  functions: { dir: 'functions', routes: ['verify-topup'] },
});

function createControlledFile(
  name: string,
  content: string,
  gate?: { promise: Promise<void> },
  shouldReject?: Error,
): File {
  const bytes = new TextEncoder().encode(content);
  const file = new File([bytes], name, { type: 'text/plain' });
  file.arrayBuffer = async () => {
    if (gate) {
      await gate.promise;
    }
    if (shouldReject) {
      throw shouldReject;
    }
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  };
  return file;
}

function setReactInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function selectFilesOnInput(input: HTMLInputElement, files: File[]): void {
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: files,
  });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function findButtonByText(root: ParentNode, text: string): HTMLButtonElement {
  const buttons = Array.from(root.querySelectorAll('button'));
  const found = buttons.find((btn) => btn.textContent?.trim().includes(text));
  if (!found) {
    throw new Error(`未找到按钮：${text}`);
  }
  return found;
}

async function openGitHubImportModal() {
  setupDom();
  if (typeof globalThis.requestAnimationFrame !== 'function') {
    Object.assign(globalThis, {
      requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number,
      cancelAnimationFrame: (id: number) => clearTimeout(id),
    });
  }
  const f = setupOrbit();
  useOrbitStore.setState({ auth: member(), ready: true });
  f.bridge.hub.listBuiltins.mockResolvedValue([]);
  f.bridge.hub.listInstalled.mockResolvedValue([]);
  f.catalog.mockResolvedValue([]);
  f.presence.mockResolvedValue([]);
  spyOn(orbitServerApi, 'getMiniAppLeaderboard').mockResolvedValue({ items: [] } as never);
  const importSpy = spyOn(orbitServerApi, 'importGitHubMiniApp').mockResolvedValue({
    id: 'demo-fn-game',
  } as never);
  state().setActiveTab('hub');

  const page = await mount(<HubPage />);
  await act(async () => {
    findButtonByText(document.body, '上传 / 导入').click();
    await flush();
  });
  await act(async () => {
    findButtonByText(document.body, 'GitHub Releases 导入').click();
    await flush();
  });

  const urlInput = document.body.querySelector<HTMLInputElement>('input[placeholder*="GitHub Releases ZIP"]');
  const shaInput = document.body.querySelector<HTMLInputElement>('input[placeholder*="64 位 SHA256"]');
  const manifestTextarea = document.body.querySelector<HTMLTextAreaElement>('textarea[placeholder*="orbit.manifest.json"]');
  expect(urlInput).toBeTruthy();
  expect(shaInput).toBeTruthy();
  expect(manifestTextarea).toBeTruthy();

  await act(async () => {
    setReactInputValue(urlInput!, VALID_GH_URL);
    setReactInputValue(shaInput!, VALID_SHA256);
    setReactInputValue(manifestTextarea!, VALID_MANIFEST);
    await flush();
  });

  const fileInput = document.body.querySelector<HTMLInputElement>('input[type="file"][accept*=".ts"]');
  const form = document.body.querySelector<HTMLFormElement>('form');
  expect(fileInput).toBeTruthy();
  expect(form).toBeTruthy();

  return {
    page,
    importSpy,
    fileInput: fileInput!,
    form: form!,
    getSubmitButton: () => form!.querySelector<HTMLButtonElement>('button[type="submit"]')!,
  };
}

test('乱序完成：先选慢速源码 A、后选快速源码 B（B → A 完成），最终保留并提交源码 B 且忽略迟到的 A', async () => {
  const ctx = await openGitHubImportModal();
  try {
    const gateA = Promise.withResolvers<void>();
    const gateB = Promise.withResolvers<void>();
    const fileA = createControlledFile('verify-topup.ts', 'export default () => "SOURCE_A_OLD";', gateA);
    const fileB = createControlledFile('verify-topup.ts', 'export default () => "SOURCE_B_NEW";', gateB);

    await act(async () => {
      selectFilesOnInput(ctx.fileInput, [fileA]);
      await flush();
    });
    expect(ctx.getSubmitButton().disabled).toBe(true);

    await act(async () => {
      selectFilesOnInput(ctx.fileInput, [fileB]);
      await flush();
    });

    // B 先完成
    await act(async () => {
      gateB.resolve();
      await flush();
    });
    expect(ctx.getSubmitButton().disabled).toBe(false);

    // 迟到的 A 后完成，绝不能覆盖 B
    await act(async () => {
      gateA.resolve();
      await flush();
    });

    await act(async () => {
      ctx.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });

    expect(ctx.importSpy).toHaveBeenCalledTimes(1);
    const payload = ctx.importSpy.mock.calls[0]?.[0];
    expect(payload?.functionFiles).toHaveLength(1);
    const decoded = Buffer.from(payload!.functionFiles![0]!.contentBase64, 'base64').toString('utf8');
    expect(decoded).toContain('SOURCE_B_NEW');
    expect(decoded).not.toContain('SOURCE_A_OLD');
  } finally {
    await ctx.page.unmount();
    mock.restore();
  }
});

test('读取中清空与关闭弹窗：在途读取被立即失效，迟到结果不会写回文件或污染错误状态', async () => {
  const ctx = await openGitHubImportModal();
  try {
    const gateA = Promise.withResolvers<void>();
    const fileA = createControlledFile('verify-topup.ts', 'export default () => "STALE_A";', gateA);

    await act(async () => {
      selectFilesOnInput(ctx.fileInput, [fileA]);
      await flush();
    });
    expect(ctx.getSubmitButton().disabled).toBe(true);
    expect(document.body.textContent).toContain('正在读取云函数源码文件');

    // 读取中点击「清空」
    await act(async () => {
      findButtonByText(document.body, '清空').click();
      await flush();
    });
    expect(ctx.getSubmitButton().disabled).toBe(false);

    // 迟到的 A 完成，必须被忽略
    await act(async () => {
      gateA.resolve();
      await flush();
    });
    expect(document.body.textContent).not.toContain('已选 1 个文件');

    // 再次发起慢速读取（最终会 reject），在完成前点击「取消」关闭弹窗
    const gateErr = Promise.withResolvers<void>();
    const fileErr = createControlledFile(
      'verify-topup.ts',
      'export default () => "ERR";',
      gateErr,
      new Error('模拟迟到读取失败'),
    );
    await act(async () => {
      selectFilesOnInput(ctx.fileInput, [fileErr]);
      await flush();
    });
    await act(async () => {
      findButtonByText(document.body, '取消').click();
      await flush();
    });
    await act(async () => {
      gateErr.resolve();
      await flush();
    });

    // 重新打开弹窗，不应出现已选文件或迟到报错
    await act(async () => {
      findButtonByText(document.body, '上传 / 导入').click();
      await flush();
    });
    expect(document.body.textContent).not.toContain('模拟迟到读取失败');
    expect(document.body.textContent).not.toContain('已选 1 个文件');
    expect(ctx.importSpy).toHaveBeenCalledTimes(0);
  } finally {
    await ctx.page.unmount();
    mock.restore();
  }
});

test('读取中提交拦截与读取失败防误提交旧源码：已有 A 改选 B，读取中禁用并拦截提交，B 失败后不会误发 A', async () => {
  const ctx = await openGitHubImportModal();
  try {
    // 1) 先正常选中源码 A
    const fileA = createControlledFile('verify-topup.ts', 'export default () => "SOURCE_A_OLD";');
    await act(async () => {
      selectFilesOnInput(ctx.fileInput, [fileA]);
      await flush();
    });
    expect(document.body.textContent).toContain('已选 1 个文件');
    expect(ctx.getSubmitButton().disabled).toBe(false);

    // 2) 改选慢速且最终会失败的源码 B
    const gateB = Promise.withResolvers<void>();
    const fileB = createControlledFile(
      'verify-topup.ts',
      'export default () => "SOURCE_B_BROKEN";',
      gateB,
      new Error('读取新文件 B 失败'),
    );
    await act(async () => {
      selectFilesOnInput(ctx.fileInput, [fileB]);
      await flush();
    });

    // 读取期间：提交按钮禁用，且直接触发 form submit 也会被 handleSubmitUpload 拦截，绝不发送旧源码 A
    expect(ctx.getSubmitButton().disabled).toBe(true);
    await act(async () => {
      ctx.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(ctx.importSpy).toHaveBeenCalledTimes(0);
    expect(document.body.textContent).toContain('正在读取云函数源码，请稍后再提交');

    // 3) 让 B 失败结束
    await act(async () => {
      gateB.resolve();
      await flush();
    });
    expect(ctx.getSubmitButton().disabled).toBe(false);
    expect(document.body.textContent).toContain('读取新文件 B 失败');

    // 4) B 读取失败后再次点击提交，绝不能误提交旧源码 A
    await act(async () => {
      ctx.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(ctx.importSpy).toHaveBeenCalledTimes(0);
    expect(document.body.textContent).toContain('请先选择');
  } finally {
    await ctx.page.unmount();
    mock.restore();
  }
});
