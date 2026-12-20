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
    out: 'server/specs/differential/legacy/punch-card-engine.legacy.ts',
  },
  {
    src: 'server/src/modules/punch/punch-title-engine.ts',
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
    out: 'test/differential/legacy/punchShared.legacy.ts',
    isolateDeps: true,
  },
  {
    src: 'src/shared/schedule.ts',
    out: 'test/differential/legacy/scheduleShared.legacy.ts',
    isolateDeps: true,
  },
  {
    src: 'src/shared/mailTemplates.ts',
    out: 'test/differential/legacy/mailTemplates.legacy.ts',
    isolateDeps: true,
  },
];

const legacyBasenames = new Map(
  MAPPINGS.map(({ src, out }) => [
    src.replace(/\.ts$/, ''),
    path.posix.basename(out).replace(/\.ts$/, ''),
  ]),
);

function rewriteImports(source, mapping) {
  const legacyDir = path.posix.dirname(mapping.out);
  const sourceDir = path.posix.dirname(mapping.src);

  return source.replace(
    /(\bfrom\s+)(['"])(\.[^'"]+)\2/g,
    (match, prefix, quote, specifier) => {
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        const resolved = path.posix.normalize(path.posix.join(sourceDir, specifier));
        const stem = resolved.replace(/\.[^.\/]+$/, '');
        const mapped = mapping.isolateDeps ? undefined : legacyBasenames.get(stem);
        if (mapped) {
          return `${prefix}${quote}./${mapped}.js${quote}`;
        }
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
  const source = execFileSync('git', ['show', `${ref}:${mapping.src}`], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
  });
  const header = `// AUTO-GENERATED from ${ref}:${mapping.src} by scripts/materialize-legacy.mjs\n// 仅用于差分测试（legacy oracle）；拆分验收通过后请删除本文件。\n`;
  const transformed = header + rewriteImports(source, mapping);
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
