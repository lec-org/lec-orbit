#!/usr/bin/env node
/**
 * 生成差分测试（differential testing）用的旧实现快照。
 *
 * 用法：
 *   node scripts/materialize-legacy.mjs            # 默认以 24707b1 为基准
 *   node scripts/materialize-legacy.mjs <git-ref>
 *
 * 约束：
 * - 旧实现快照仅用于 God File 拆分期间的“旧 vs 新”差分对比；
 * - 对应文件拆分验收完成后，删除 legacy 快照并收敛长期回归测试；
 * - 重新生成会覆盖已有快照，切勿手工编辑快照内容。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const checkMode = args.includes('--check');
const refArg = args.find((arg) => !arg.startsWith('--'));
const ref = refArg || process.env.LEGACY_REF || '24707b1';

const MAPPINGS = [
  {
    src: 'server/src/modules/punch/punch-card-engine.ts',
    freezeDeps: true,
    out: 'server/specs/differential/legacy/punch-card-engine.legacy.ts',
  },
  {
    src: 'server/src/modules/punch/punch-title-engine.ts',
    freezeDeps: true,
    out: 'server/specs/differential/legacy/punch-title-engine.legacy.ts',
  },
  {
    src: 'electron/storage/localDb.ts',
    out: 'test/differential/legacy/localDb.legacy.ts',
  },
  {
    src: 'electron/windows/windowManager.ts',
    out: 'test/differential/legacy/windowManager.legacy.ts',
  },
  {
    src: 'electron/auth/authService.ts',
    out: 'test/differential/legacy/authService.legacy.ts',
  },
  {
    src: 'electron/miniapp/containerManager.ts',
    out: 'test/differential/legacy/containerManager.legacy.ts',
  },
  {
    src: 'electron/main.ts',
    out: 'test/differential/legacy/main.legacy.ts',
    isolateDeps: true,
  },
  {
    src: 'src/stores/useOrbitStore.ts',
    out: 'test/differential/legacy/useOrbitStore.legacy.ts',
    isolateDeps: true,
  },
  {
    src: 'src/pages/settings/index.tsx',
    out: 'test/differential/legacy/settingsPage.legacy.tsx',
    isolateDeps: true,
  },
  {
    src: 'src/shared/homeWidgets.ts',
    out: 'test/differential/legacy/homeWidgets.legacy.ts',
    isolateDeps: true,
  },
  {
    src: 'src/pages/punch-growth/index.tsx',
    out: 'test/differential/legacy/punchGrowthPage.legacy.tsx',
    isolateDeps: true,
  },
  {
    src: 'src/pages/punch-studio/index.tsx',
    out: 'test/differential/legacy/punchStudioPage.legacy.tsx',
    isolateDeps: true,
  },
  {
    src: 'src/shared/punch.ts',
    freezeDeps: true,
    out: 'test/differential/legacy/punchShared.legacy.ts',
    isolateDeps: true,
  },
  {
    src: 'src/shared/schedule.ts',
    freezeDeps: true,
    out: 'test/differential/legacy/scheduleShared.legacy.ts',
    isolateDeps: true,
  },
  {
    src: 'src/shared/mailTemplates.ts',
    freezeDeps: true,
    out: 'test/differential/legacy/mailTemplates.legacy.ts',
    isolateDeps: true,
  },
];

const legacyBasenames = new Map(
  MAPPINGS.map(({ src, out }) => [
    src.replace(/\.tsx?$/, ''),
    path.posix.basename(out).replace(/\.tsx?$/, ''),
  ]),
);
const mappedSourceStems = new Set(MAPPINGS.map(({ src }) => src.replace(/\.tsx?$/, '')));

const gitCache = new Map();
function gitShow(ref, filePath) {
  const key = `${ref}:${filePath}`;
  if (gitCache.has(key)) return gitCache.get(key);
  let value = null;
  try {
    value = execFileSync('git', ['show', key], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    value = null;
  }
  gitCache.set(key, value);
  return value;
}

function resolveSourceFile(ref, fromFile, specifier) {
  if (!specifier.startsWith('.')) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
  const candidates = [];
  if (/\.(tsx?|jsx?)$/.test(base)) {
    candidates.push(base);
    if (base.endsWith('.js')) {
      candidates.push(base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'));
    }
    if (base.endsWith('.jsx')) {
      candidates.push(base.replace(/\.jsx$/, '.tsx'), base.replace(/\.jsx$/, '.ts'));
    }
  } else {
    candidates.push(`${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}/index.ts`, `${base}/index.tsx`);
  }
  for (const candidate of candidates) {
    if (gitShow(ref, candidate) !== null) return candidate;
  }
  return null;
}

function collectRelativeSpecifiers(source) {
  const specs = [];
  const re = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(['"])(\.[^'"]+)\1/g;
  for (const match of source.matchAll(re)) specs.push(match[2]);
  return [...new Set(specs)];
}

function collectFrozenDeps(ref, mapping) {
  if (!mapping.freezeDeps) return [];
  const result = [];
  const seen = new Set(mapping.src ? [mapping.src] : []);
  const queue = [];
  const source = gitShow(ref, mapping.src);
  if (source === null) return result;
  for (const spec of collectRelativeSpecifiers(source)) {
    const resolved = resolveSourceFile(ref, mapping.src, spec);
    if (!resolved || seen.has(resolved)) continue;
    const stem = resolved.replace(/\.tsx?$/, '');
    if (mappedSourceStems.has(stem)) continue;
    seen.add(resolved);
    queue.push(resolved);
  }
  while (queue.length > 0) {
    const dep = queue.shift();
    result.push(dep);
    const depSource = gitShow(ref, dep);
    if (depSource === null) continue;
    for (const spec of collectRelativeSpecifiers(depSource)) {
      const resolved = resolveSourceFile(ref, dep, spec);
      if (!resolved || seen.has(resolved)) continue;
      const stem = resolved.replace(/\.tsx?$/, '');
      if (mappedSourceStems.has(stem)) continue;
      seen.add(resolved);
      queue.push(resolved);
    }
  }
  return result;
}

function frozenOutPath(mapping, depSrc) {
  const legacyDir = path.posix.dirname(mapping.out);
  return path.posix.join(legacyDir, 'deps', depSrc);
}

function relativeImportSpecifier(fromOutFile, targetOutFile, originalSpecifier) {
  const targetNoExt = targetOutFile.replace(/\.(tsx?|jsx?)$/, '');
  let relative = path.posix.relative(path.posix.dirname(fromOutFile), targetNoExt);
  if (!relative.startsWith('.')) relative = './' + relative;
  if (originalSpecifier.endsWith('.js')) return `${relative}.js`;
  if (originalSpecifier.endsWith('.jsx')) return `${relative}.jsx`;
  return relative;
}

function rewriteImports(source, mapping, frozenBySrc = new Map()) {
  const legacyDir = path.posix.dirname(mapping.out);
  const sourceDir = path.posix.dirname(mapping.src);

  return source.replace(
    /(\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(['"])(\.[^'"]+)\2/g,
    (match, prefix, quote, specifier) => {
      const resolvedPath = resolveSourceFile(ref, mapping.src, specifier);
      if (resolvedPath) {
        const resolvedStem = resolvedPath.replace(/\.tsx?$/, '');
        const frozenOut = frozenBySrc.get(resolvedPath);
        if (frozenOut) {
          return `${prefix}${quote}${relativeImportSpecifier(mapping.out, frozenOut, specifier)}${quote}`;
        }
        const mapped = mapping.isolateDeps ? undefined : legacyBasenames.get(resolvedStem);
        if (mapped) {
          return `${prefix}${quote}./${mapped}.js${quote}`;
        }
        const relative = relativeImportSpecifier(mapping.out, resolvedPath, specifier);
        return `${prefix}${quote}${relative}${quote}`;
      }
      // Fallback for specifiers not resolvable at ref (e.g. generated assets/types).
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        const resolved = path.posix.normalize(path.posix.join(sourceDir, specifier));
        const stem = resolved.replace(/\.[^.\/]+$/, '');
        const mapped = mapping.isolateDeps ? undefined : legacyBasenames.get(stem);
        if (mapped) return `${prefix}${quote}./${mapped}.js${quote}`;
        let relative = path.posix.relative(legacyDir, resolved);
        if (!relative.startsWith('.')) relative = './' + relative;
        return `${prefix}${quote}${relative}${quote}`;
      }
      return match;
    },
  );
}

let failed = false;
for (const mapping of MAPPINGS) {
  const source = gitShow(ref, mapping.src);
  if (source === null) {
    console.error(`❌ 无法读取基准提交文件：${ref}:${mapping.src}`);
    process.exit(1);
  }
  const frozenDeps = collectFrozenDeps(ref, mapping);
  const frozenBySrc = new Map(frozenDeps.map((dep) => [dep, frozenOutPath(mapping, dep)]));
  for (const depSrc of frozenDeps) {
    const depSource = gitShow(ref, depSrc);
    const depOut = frozenOutPath(mapping, depSrc);
    const depMapping = { src: depSrc, out: depOut, isolateDeps: true };
    const header = `// AUTO-GENERATED from ${ref}:${depSrc} by scripts/materialize-legacy.mjs\n// 固定旧实现依赖（legacy oracle）；拆分验收通过后请删除本文件。\n`;
    const transformedDep = header + rewriteImports(depSource, depMapping, frozenBySrc);
    const depTargetPath = path.join(root, depOut);
    mkdirSync(path.dirname(depTargetPath), { recursive: true });
    if (checkMode) {
      const existingDep = existsSync(depTargetPath) ? readFileSync(depTargetPath, 'utf8') : '';
      if (existingDep !== transformedDep) {
        console.error(`❌ legacy 依赖快照与 ${ref}:${depSrc} 不一致（禁止手改快照）：${depOut}`);
        failed = true;
      } else {
        console.log(`✅ legacy 依赖快照校验通过：${depOut}`);
      }
    } else {
      writeFileSync(depTargetPath, transformedDep, 'utf8');
      console.log(`generated ${depOut} from ${ref}:${depSrc}`);
    }
  }
  const header = `// AUTO-GENERATED from ${ref}:${mapping.src} by scripts/materialize-legacy.mjs\n// 仅用于差分测试（legacy oracle）；拆分验收通过后请删除本文件。\n`;
  const transformed = header + rewriteImports(source, mapping, frozenBySrc);
  const targetPath = path.join(root, mapping.out);
  mkdirSync(path.dirname(targetPath), { recursive: true });
  if (checkMode) {
    const existing = existsSync(targetPath) ? readFileSync(targetPath, 'utf8') : '';
    if (existing !== transformed) {
      console.error(`❌ legacy 快照与 ${ref}:${mapping.src} 不一致（禁止手改快照）：${mapping.out}`);
      failed = true;
    } else {
      console.log(`✅ legacy 快照校验通过：${mapping.out}`);
    }
  } else {
    writeFileSync(targetPath, transformed, 'utf8');
    console.log(`generated ${mapping.out} from ${ref}:${mapping.src}`);
  }
}

if (checkMode && failed) process.exit(1);
if (!checkMode && failed) process.exit(1);
