#!/usr/bin/env node
/**
 * 单文件体积门禁（棘轮基线）：
 *   node scripts/check-file-size.mjs            # 校验
 *   node scripts/check-file-size.mjs --update   # 更新基线
 *
 * 规则：
 * - 源文件 > 500 行：警告（WARN）
 * - 源文件 > 800 行：阻断（除非在 scripts/file-size-baseline.json 且未超过基线行数）
 * - 基线文件只允许缩小 / 移除，不允许放大；新增超限文件直接失败
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const orbitRoot = path.resolve(import.meta.dirname, '..');
const baselinePath = path.join(orbitRoot, 'scripts', 'file-size-baseline.json');
const update = process.argv.includes('--update');
const WARN = 500;
const BLOCK = 800;
const SCAN_DIRS = ['electron', 'src', 'server/src', 'sdk'];
const EXTENSIONS = new Set(['.ts', '.tsx', '.css', '.js', '.mjs', '.cjs']);
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git']);

function walk(dir, out) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walk(full, out);
    } else if (EXTENSIONS.has(path.extname(entry))) {
      out.push(full);
    }
  }
}

function countLines(file) {
  const content = readFileSync(file, 'utf8');
  if (content.length === 0) return 0;
  return content.split('\n').length - (content.endsWith('\n') ? 1 : 0);
}

const files = [];
for (const dir of SCAN_DIRS) walk(path.join(orbitRoot, dir), files);

const sizes = new Map();
for (const full of files) {
  const rel = path.relative(orbitRoot, full).split(path.sep).join('/');
  sizes.set(rel, countLines(full));
}

if (update) {
  const filesBaseline = {};
  for (const [rel, lines] of [...sizes.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (lines > BLOCK) filesBaseline[rel] = lines;
  }
  writeFileSync(
    baselinePath,
    JSON.stringify(
      {
        note: '由 node scripts/check-file-size.mjs --update 生成；>800 行文件只允许缩小或移除，禁止放大或新增。',
        thresholds: { warn: WARN, block: BLOCK },
        files: filesBaseline,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
  console.log(`✅ 已更新体积基线：${Object.keys(filesBaseline).length} 个 >${BLOCK} 行文件`);
  for (const [rel, lines] of Object.entries(filesBaseline)) console.log(`   ${lines}  ${rel}`);
  process.exit(0);
}

const baseline = existsSync(baselinePath)
  ? JSON.parse(readFileSync(baselinePath, 'utf8'))
  : { files: {} };
const allowed = baseline.files ?? {};
const warnings = [];
const violations = [];

for (const [rel, lines] of [...sizes.entries()].sort()) {
  if (lines > WARN && lines <= BLOCK) warnings.push({ rel, lines });
  if (lines > BLOCK) {
    const base = allowed[rel];
    if (base === undefined) {
      violations.push(`${rel} (${lines} 行) 超过 ${BLOCK} 行且不在基线中`);
    } else if (lines > base) {
      violations.push(`${rel} (${lines} 行) 超过基线 ${base} 行`);
    }
  }
}

if (warnings.length > 0) {
  console.warn(`⚠️  ${warnings.length} 个文件超过 ${WARN} 行（仅警告）：`);
  for (const item of warnings.slice(0, 20)) console.warn(`   ${item.lines}  ${item.rel}`);
  if (warnings.length > 20) console.warn(`   ... 以及另外 ${warnings.length - 20} 个文件`);
}

if (violations.length > 0) {
  console.error(`❌ 单文件体积门禁未通过：`);
  for (const violation of violations) console.error(`   - ${violation}`);
  console.error('\n请拆分文件或先执行 node scripts/check-file-size.mjs --update（只允许缩小基线）。');
  process.exit(1);
}
console.log(`✅ 单文件体积门禁通过（>${BLOCK} 行文件均未超过基线）`);
