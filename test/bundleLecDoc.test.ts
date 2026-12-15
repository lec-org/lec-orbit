import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  extractLocalEntryAssets,
  runBundleLecDoc,
  validateBundledLecDocDir,
} from '../scripts/bundle-lec-doc.mjs';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const SAMPLE_INDEX_HTML = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <script type="module" crossorigin src="/assets/index-abc123.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-lec-ui-xyz789.js">
    <link rel="stylesheet" crossorigin href="/assets/index-css456.css">
  </head>
  <body><div id="root"></div><!--window-config--></body>
</html>`;

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('bundle-lec-doc 离线产物完整性校验', () => {
  test('正确解析 index.html 引用的本地 JS / CSS / modulepreload 资源', () => {
    const refs = extractLocalEntryAssets(SAMPLE_INDEX_HTML);
    expect(refs.scripts).toEqual(['/assets/index-abc123.js']);
    expect(refs.stylesheets).toEqual(['/assets/index-css456.css']);
    expect(refs.preloads).toEqual(['/assets/vendor-lec-ui-xyz789.js']);
  });

  test('完整离线包通过校验，残缺包（含空 assets/ 或缺失入口资源）一律失败', () => {
    const distDir = createTempDir('lec-doc-dist-');
    fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');

    // 复现评审场景：真实 index.html 配空 assets/ 必须失败
    const emptyAssetsResult = validateBundledLecDocDir(distDir);
    expect(emptyAssetsResult.ok).toBe(false);
    if (!emptyAssetsResult.ok) {
      expect(emptyAssetsResult.missingFiles).toContain('/assets/index-abc123.js');
      expect(emptyAssetsResult.missingFiles).toContain('/assets/index-css456.css');
    }

    // 只放 JS、缺 CSS 仍必须失败
    fs.writeFileSync(path.join(distDir, 'assets', 'index-abc123.js'), 'console.log(1);', 'utf8');
    fs.writeFileSync(path.join(distDir, 'assets', 'vendor-lec-ui-xyz789.js'), 'export {};', 'utf8');
    expect(validateBundledLecDocDir(distDir).ok).toBe(false);

    // 补齐非空 CSS 后通过校验
    fs.writeFileSync(path.join(distDir, 'assets', 'index-css456.css'), 'body{}', 'utf8');
    const validResult = validateBundledLecDocDir(distDir);
    expect(validResult.ok).toBe(true);
    if (validResult.ok) {
      expect(validResult.checkedFiles).toEqual([
        'assets/index-abc123.js',
        'assets/index-css456.css',
        'assets/vendor-lec-ui-xyz789.js',
      ]);
    }
  });

  test('--skip-build 遇到 index.html + 空 assets/ 时抛出失败，不再静默成功', () => {
    const root = createTempDir('orbit-bundle-skip-build-');
    const clientDir = path.join(root, 'client');
    const distDir = path.join(clientDir, 'dist');
    const targetDir = path.join(root, 'target');
    fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');

    expect(() =>
      runBundleLecDoc({
        argv: ['--skip-build'],
        lecDocClientDir: clientDir,
        lecDocDistDir: distDir,
        targetDir,
      }),
    ).toThrow(/缺少或损坏/);
    expect(fs.existsSync(targetDir)).toBe(false);
  });

  test.each(['--allow-missing', '--skip-if-present --allow-missing'])(
    '%s 在源码缺失时清空残缺产物并创建空占位目录',
    (flags) => {
      const root = createTempDir('orbit-bundle-allow-missing-');
      const targetDir = path.join(root, 'target');
      fs.mkdirSync(path.join(targetDir, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(targetDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');
      fs.writeFileSync(path.join(targetDir, 'assets', 'index-abc123.js'), 'console.log(1);', 'utf8');

      const result = runBundleLecDoc({
        argv: flags.split(' '),
        lecDocClientDir: path.join(root, 'missing-client'),
        targetDir,
      });

      expect(result).toEqual({ status: 'placeholder', targetDir });
      expect(fs.statSync(targetDir).isDirectory()).toBe(true);
      expect(fs.readdirSync(targetDir)).toEqual([]);
      expect(fs.existsSync(path.join(targetDir, 'index.html'))).toBe(false);
    },
  );

  test('--skip-if-present 在目标目录残缺时不会误跳过，而是从完整 dist 重新同步', () => {
    const root = createTempDir('orbit-bundle-skip-present-');
    const clientDir = path.join(root, 'client');
    const distDir = path.join(clientDir, 'dist');
    const targetDir = path.join(root, 'target');

    // 目标目录残缺（只有 index.html，无 assets）
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');

    // 源 dist 目录完整
    fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');
    fs.writeFileSync(path.join(distDir, 'assets', 'index-abc123.js'), 'console.log(1);', 'utf8');
    fs.writeFileSync(path.join(distDir, 'assets', 'vendor-lec-ui-xyz789.js'), 'export {};', 'utf8');
    fs.writeFileSync(path.join(distDir, 'assets', 'index-css456.css'), 'body{}', 'utf8');

    const res = runBundleLecDoc({
      argv: ['--skip-if-present', '--skip-build'],
      lecDocClientDir: clientDir,
      lecDocDistDir: distDir,
      targetDir,
    });
    expect(res.status).toBe('synced');
    const seed = JSON.parse(fs.readFileSync(path.join(root, 'lec-doc-seed.json'), 'utf8'));
    expect(seed).toMatchObject({ schemaVersion: 1, kind: 'development', channel: 'lec-doc' });
    expect(Date.parse(seed.builtAt)).toBeFinite();
    expect(validateBundledLecDocDir(targetDir).ok).toBe(true);

    // 二次执行 --skip-if-present 时，完整目标目录才会真正跳过
    const second = runBundleLecDoc({
      argv: ['--skip-if-present', '--skip-build'],
      lecDocClientDir: clientDir,
      lecDocDistDir: distDir,
      targetDir,
    });
    expect(second.status).toBe('skipped');
  });
});
