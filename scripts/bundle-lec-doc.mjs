/**
 * 将本地 apps/lec-doc/apps/lec-doc 前端构建产物拷贝到 apps/lec-orbit/resources/lec-doc-dist，
 * 供未打包的 Orbit 开发调试使用。
 *
 * 正式打包只消费签名种子。开发环境中，
 * 优先在 apps/lec-doc/deploy/lec-doc 工作区通过 pnpm 依次构建共享包（base-formula、editor-ext）
 * 与 client（注入 LEC_ORBIT_BUILD=true），并严格校验 index.html 引用的本地入口 JS/CSS 真实存在。
 */
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const orbitRoot = path.resolve(__dirname, '..');

function isExternalAssetRef(ref) {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(ref);
}

function getTagAttribute(attrs, name) {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs);
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
}

/**
 * 解析 index.html 中引用的所有本地入口 JS / CSS / modulepreload 静态资源路径。
 * @param {string} html
 * @returns {{ scripts: string[]; stylesheets: string[]; preloads: string[] }}
 */
export function extractLocalEntryAssets(html) {
  const scripts = [];
  const stylesheets = [];
  const preloads = [];

  for (const match of html.matchAll(/<script\b([^>]*)>/gi)) {
    const src = getTagAttribute(match[1] || '', 'src');
    if (src && !isExternalAssetRef(src)) {
      scripts.push(src);
    }
  }

  for (const match of html.matchAll(/<link\b([^>]*)>/gi)) {
    const attrs = match[1] || '';
    const rel = getTagAttribute(attrs, 'rel').toLowerCase();
    const href = getTagAttribute(attrs, 'href');
    if (!href || isExternalAssetRef(href)) continue;
    const relTokens = rel.split(/\s+/).filter(Boolean);
    if (relTokens.includes('stylesheet')) {
      stylesheets.push(href);
    } else if (relTokens.includes('modulepreload')) {
      preloads.push(href);
    }
  }

  return { scripts, stylesheets, preloads };
}

/**
 * 校验离线 LecDoc 构建目录完整性：
 * 1. index.html 存在且非空；
 * 2. index.html 至少引用了本地入口 JS 与本地样式表 CSS；
 * 3. index.html 引用的所有本地入口 JS、CSS 与 modulepreload 文件均在目录内真实存在且非空。
 * @param {string} distDir
 * @returns {{ ok: true; checkedFiles: string[] } | { ok: false; reason: string; missingFiles: string[] }}
 */
export function validateBundledLecDocDir(distDir) {
  const resolvedRoot = path.resolve(distDir);
  const indexHtmlPath = path.join(resolvedRoot, 'index.html');
  if (!fs.existsSync(indexHtmlPath) || !fs.statSync(indexHtmlPath).isFile()) {
    return { ok: false, reason: `缺少入口文件 index.html: ${resolvedRoot}`, missingFiles: ['index.html'] };
  }

  const html = fs.readFileSync(indexHtmlPath, 'utf8');
  if (!html.trim()) {
    return { ok: false, reason: `入口文件 index.html 为空: ${resolvedRoot}`, missingFiles: ['index.html'] };
  }

  const { scripts, stylesheets, preloads } = extractLocalEntryAssets(html);
  if (scripts.length === 0) {
    return { ok: false, reason: `index.html 未引用任何本地入口 JS 脚本: ${resolvedRoot}`, missingFiles: [] };
  }
  if (stylesheets.length === 0) {
    return { ok: false, reason: `index.html 未引用任何本地 CSS 样式表: ${resolvedRoot}`, missingFiles: [] };
  }

  const refs = [...new Set([...scripts, ...stylesheets, ...preloads])];
  const rootPrefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`;
  const missingFiles = [];
  const checkedFiles = [];

  for (const ref of refs) {
    const cleanPath = decodeURIComponent(ref.split(/[?#]/)[0] || '').replace(/^\/+/, '');
    if (!cleanPath) {
      missingFiles.push(ref);
      continue;
    }
    const candidate = path.resolve(resolvedRoot, cleanPath);
    if (!candidate.startsWith(rootPrefix)) {
      missingFiles.push(ref);
      continue;
    }
    try {
      const stat = fs.statSync(candidate);
      if (!stat.isFile() || stat.size <= 0) {
        missingFiles.push(ref);
        continue;
      }
      checkedFiles.push(cleanPath);
    } catch {
      missingFiles.push(ref);
    }
  }

  if (missingFiles.length > 0) {
    return {
      ok: false,
      reason: `构建产物缺少或损坏 ${missingFiles.length} 个入口资源（如 ${missingFiles.slice(0, 3).join(', ')}）: ${resolvedRoot}`,
      missingFiles,
    };
  }

  return { ok: true, checkedFiles };
}

function hasPnpm() {
  const probe = spawnSync('pnpm', ['--version'], { stdio: 'ignore', shell: process.platform === 'win32' });
  return probe.status === 0;
}

/**
 * 执行 LecDoc 本地打包与同步（支持通过 options 覆盖路径以便自动化测试）。
 */
export function runBundleLecDoc(options = {}) {
  const argv = options.argv ?? process.argv.slice(2);
  const lecDocWorkspaceDir = options.lecDocWorkspaceDir ?? path.resolve(orbitRoot, '../lec-doc/deploy/lec-doc');
  const lecDocClientDir = options.lecDocClientDir ?? path.resolve(orbitRoot, '../lec-doc/apps/lec-doc');
  const lecDocDistDir = options.lecDocDistDir ?? path.join(lecDocClientDir, 'dist');
  const targetDir = options.targetDir ?? path.join(orbitRoot, 'resources', 'lec-doc-dist');

  const seedPath = path.join(path.dirname(targetDir), 'lec-doc-seed.json');
  const writeDevelopmentSeed = () => fs.writeFileSync(seedPath, JSON.stringify({
    schemaVersion: 1, kind: 'development', channel: 'lec-doc', builtAt: new Date().toISOString(),
  }));

  const allowMissing = argv.includes('--allow-missing');
  const skipIfPresent = argv.includes('--skip-if-present');
  const skipBuild = argv.includes('--skip-build');

  if (skipIfPresent) {
    const existingCheck = validateBundledLecDocDir(targetDir);
    if (existingCheck.ok) {
      console.info(
        `[bundle:doc] 检测到已存在的完整内置 LecDoc 产物（校验通过 ${existingCheck.checkedFiles.length} 个入口资源），跳过重复构建：${targetDir}`,
      );
      if (!fs.existsSync(seedPath)) writeDevelopmentSeed();
      return { status: 'skipped', targetDir, checkedFiles: existingCheck.checkedFiles };
    }
    console.warn(`[bundle:doc] 现有内置产物校验未通过（${existingCheck.reason}），将继续同步/构建。`);
  }

  if (!fs.existsSync(lecDocClientDir)) {
    if (allowMissing) {
      // 清除可能残留的坏入口和旧资源，避免运行时误判为可用的内置包。
      fs.rmSync(seedPath, { force: true });
      fs.rmSync(targetDir, { recursive: true, force: true });
      fs.mkdirSync(targetDir, { recursive: true });
      console.warn(`[bundle:doc] 未检测到本地 LecDoc 仓库，已创建占位目录（运行时将自动回退远程模式）：${targetDir}`);
      return { status: 'placeholder', targetDir };
    }
    throw new Error(`[bundle:doc] 未找到本地 LecDoc 前端目录: ${lecDocClientDir}`);
  }

  if (!skipBuild) {
    const buildEnv = {
      ...process.env,
      APP_URL: process.env.APP_URL || 'https://doc.lecspace.top',
      LEC_SSO_ISSUER: process.env.LEC_SSO_ISSUER || 'https://sso.lecspace.top/oidc',
      LEC_ORBIT_BUILD: 'true',
      NODE_OPTIONS: process.env.NODE_OPTIONS || '--max-old-space-size=4096',
    };

    if (fs.existsSync(path.join(lecDocWorkspaceDir, 'package.json')) && hasPnpm()) {
      console.info('[bundle:doc] 正在按工作区顺序构建新版 LecDoc（base-formula -> editor-ext -> client）...');
      execSync(
        'pnpm --filter @docmost/base-formula build && pnpm --filter @docmost/editor-ext build && pnpm --filter client build',
        {
          cwd: lecDocWorkspaceDir,
          stdio: 'inherit',
          env: buildEnv,
        },
      );
    } else {
      console.info('[bundle:doc] 未检测到 pnpm 工作区环境，回退直接构建本地 LecDoc 前端 (vite build)...');
      const viteBin = path.join(lecDocClientDir, 'node_modules', '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite');
      const buildCmd = fs.existsSync(viteBin) ? `"${viteBin}" build` : 'npx vite build';
      execSync(buildCmd, {
        cwd: lecDocClientDir,
        stdio: 'inherit',
        env: buildEnv,
      });
    }
  }

  const distCheck = validateBundledLecDocDir(lecDocDistDir);
  if (!distCheck.ok) {
    throw new Error(`[bundle:doc] ${distCheck.reason}`);
  }

  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  fs.cpSync(lecDocDistDir, targetDir, { recursive: true });

  const targetCheck = validateBundledLecDocDir(targetDir);
  if (!targetCheck.ok) {
    throw new Error(`[bundle:doc] 同步后目标目录校验失败：${targetCheck.reason}`);
  }

  console.info(
    `[bundle:doc] 已同步新版 LecDoc 静态包（校验通过 ${targetCheck.checkedFiles.length} 个入口资源） -> ${targetDir}`,
  );
  writeDevelopmentSeed();
  return { status: 'synced', targetDir, checkedFiles: targetCheck.checkedFiles };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    runBundleLecDoc();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
