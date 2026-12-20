import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = (path: string) => readFileSync(new URL(`../src/pages/${path}`, import.meta.url), 'utf8');
const readCssWithImports = (fullPath: string): string => {
  const text = readFileSync(fullPath, 'utf8');
  return text.replace(/@import\s+['"]([^'"]+)['"]\s*;/g, (_match, rel: string) =>
    readCssWithImports(resolve(dirname(fullPath), rel)));
};
const cssSource = (path: string): string => {
  const full = fileURLToPath(new URL(`../src/pages/${path}`, import.meta.url));
  return readCssWithImports(full);
};

test('小组件抽屉挂在整窗，仅非 macOS 强制预留标题栏行', () => {
  const drawer = source('punch-today/HomeWidgetDrawer.tsx');
  expect(drawer).toContain("from '@lec-space/ui/drawer'");
  expect(drawer).toContain('<DrawerContent className={styles.drawerPanel}>');
  const css = cssSource('punch-today/PunchToday.module.css');
  const backdrop = css.match(/^\.drawerBackdrop\s*\{([^}]+)\}/m)?.[1];
  expect(backdrop).toContain('env(titlebar-area-height, 0px)');
  expect(backdrop).not.toContain('36px');
  expect(css).toMatch(/:global\(:root\[data-platform\]:not\(\[data-platform='darwin'\]\)\) \.drawerBackdrop\s*\{[^}]*max\(36px,/);
});

test('两个 Wi-Fi 阈值控件都有可访问名称，并共享极窄容器样式', () => {
  const card = source('settings/WifiFingerprintCard.tsx');
  for (const label of ['最少命中信号点数量', '最低信号强度门限']) {
    const control = card.match(/<SegmentedControl\b[^>]*aria-label="[^"]+"[^>]*className=\{styles\.wifiThresholdOptions\}/g) ?? [];
    expect(control.some((tag) => tag.includes(`aria-label="${label}"`))).toBe(true);
  }
  expect(cssSource('settings/Settings.module.css')).toMatch(/@container \(max-width: 320px\)\s*\{\s*\.wifiThresholdOptions\s*\{/);
});
