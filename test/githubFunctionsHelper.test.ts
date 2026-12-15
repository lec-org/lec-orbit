import { describe, expect, it } from 'bun:test';
import {
  bytesToBase64,
  findMissingFunctionRoutes,
  normalizeSelectedFunctionPath,
  parseManifestFunctionsPreview,
  readSelectedGitHubFunctionFiles,
} from '../src/pages/hub/githubFunctionsHelper';

describe('GitHub Releases 导入随包云函数前端辅助函数', () => {
  it('实时解析 manifest.functions 的目录与路由列表，非法 JSON 或无 functions 返回 null', () => {
    expect(parseManifestFunctionsPreview('')).toBeNull();
    expect(parseManifestFunctionsPreview('{bad json')).toBeNull();
    expect(parseManifestFunctionsPreview(JSON.stringify({ id: 'a' }))).toBeNull();

    const parsed = parseManifestFunctionsPreview(
      JSON.stringify({
        id: 'lec-vs-lec',
        functions: { dir: 'functions', routes: ['verify-topup', 'grant-daily'] },
      }),
    );
    expect(parsed).toEqual({
      dir: 'functions',
      routes: ['verify-topup', 'grant-daily'],
    });
  });

  it('正确规范化单文件与目录选择路径，并识别缺失路由入口', () => {
    expect(normalizeSelectedFunctionPath({ name: 'verify-topup.ts' })).toBe('verify-topup.ts');
    expect(
      normalizeSelectedFunctionPath({
        name: 'catalog.ts',
        webkitRelativePath: 'functions/lib/catalog.ts',
      }),
    ).toBe('lib/catalog.ts');

    expect(
      findMissingFunctionRoutes(['verify-topup', 'grant-daily'], [
        { path: 'verify-topup.ts' },
        { path: 'lib/catalog.ts' },
      ]),
    ).toEqual(['grant-daily']);

    expect(
      findMissingFunctionRoutes(['verify-topup', 'grant-daily'], [
        { path: 'verify-topup.ts' },
        { path: 'grant-daily.mjs' },
      ]),
    ).toEqual([]);
  });

  it('分片 bytesToBase64 可无损编码较大二进制（含 .wasm）且不触发栈溢出', () => {
    const raw = new Uint8Array(128 * 1024);
    for (let i = 0; i < raw.length; i += 1) {
      raw[i] = i % 251;
    }
    const encoded = bytesToBase64(raw);
    expect(Buffer.from(encoded, 'base64')).toEqual(Buffer.from(raw));
  });

  it('readSelectedGitHubFunctionFiles 过滤隐藏文件、保留子目录路径并拦截非法扩展名与重复文件', async () => {
    const f1 = new File(['export default async () => ({ ok: true });'], 'verify-topup.ts');
    Object.defineProperty(f1, 'webkitRelativePath', { value: 'functions/verify-topup.ts' });

    const f2 = new File(['export const X = 1;'], 'catalog.ts');
    Object.defineProperty(f2, 'webkitRelativePath', { value: 'functions/lib/catalog.ts' });

    const hidden = new File(['ignore'], '.DS_Store');
    Object.defineProperty(hidden, 'webkitRelativePath', { value: 'functions/.DS_Store' });

    const { files, ignoredHiddenCount } = await readSelectedGitHubFunctionFiles([f1, f2, hidden]);
    expect(ignoredHiddenCount).toBe(1);
    expect(files.map((f) => f.path)).toEqual(['lib/catalog.ts', 'verify-topup.ts']);
    expect(Buffer.from(files[1]!.contentBase64, 'base64').toString('utf8')).toContain('ok: true');

    const badExt = new File(['#!/bin/sh'], 'run.sh');
    await expect(readSelectedGitHubFunctionFiles([badExt])).rejects.toThrow('不支持的文件类型');

    const dup1 = new File(['export default () => 1;'], 'verify-topup.ts');
    const dup2 = new File(['export default () => 2;'], 'Verify-Topup.ts');
    await expect(readSelectedGitHubFunctionFiles([dup1, dup2])).rejects.toThrow('重复文件路径');
  });
});
