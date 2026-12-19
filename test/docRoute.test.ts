import { describe, expect, test } from 'bun:test';
import {
  buildDocThemeSyncScript,
  injectBundledDocBootstrap,
  isDocPageRoute,
  migrateLegacyDocUrl,
  recentDocPages,
  parseUpstreamWindowConfig,
} from '../electron/doc/docRoute';

describe('新版 LecDoc 页面路由判定（isDocPageRoute）', () => {
  test.each([
    'https://doc.lecspace.top/wiki/dbcuh6B1Se',
    'https://doc.lecspace.top/wiki/dbcuh6B1Se/',
    'http://127.0.0.1:51234/wiki/AbC123xYz9?tab=comments#heading-1',
    '/wiki/0123456789',
  ])('严格识别合法 10 位文档详情页：%s', (url) => {
    expect(isDocPageRoute(url)).toBe(true);
  });

  test.each([
    '',
    'https://doc.lecspace.top/',
    'https://doc.lecspace.top/home',
    'https://doc.lecspace.top/wiki',
    'https://doc.lecspace.top/wiki/',
    'https://doc.lecspace.top/wiki?filter=recent',
    'https://doc.lecspace.top/wiki/my-doc',
    'https://doc.lecspace.top/wiki/dbcuh6B1Se/extra',
    'https://doc.lecspace.top/wiki/short123',
    'https://doc.lecspace.top/s/engineering/p/architecture-dbcuh6B1Se',
    'https://doc.lecspace.top/p/dbcuh6B1Se',
    'https://doc.lecspace.top/s/engineering',
    'https://doc.lecspace.top/spaces',
    'https://doc.lecspace.top/favorites',
    'https://doc.lecspace.top/templates',
    'https://doc.lecspace.top/settings/account/profile',
  ])('拒绝非详情页、旧路径或非法 slug：%s', (url) => {
    expect(isDocPageRoute(url)).toBe(false);
  });
});

test('最近文档跳过站外链接和非文档页，旧地址规范化后去重，待核实的标题只显示文档标识', () => {
  const origin = 'https://doc.lecspace.top';
  const current = { url: origin + '/wiki/AbC123xYz9', title: '本周会议', visitedAt: 2 };
  const old = { url: origin + '/p/title-D0cPage002?q=1#top', title: '', visitedAt: 1 };
  expect(recentDocPages([
    current, old, { ...old, url: origin + '/p/AbC123xYz9' }, { ...current, url: current.url + '#top', title: '原名' },
    { ...old, url: origin + '/login' }, { ...old, url: origin + '/' },
    { ...old, url: 'https://example.org/wiki/AbC123xYz9' }, { ...old, url: '无效' },
  ], origin)).toEqual([current, { url: origin + '/wiki/D0cPage002?q=1#top', title: '文档 D0cPage002', visitedAt: 1 }]);
});

describe('旧版 Docmost 历史文档路径迁移（migrateLegacyDocUrl）', () => {
  test.each([
    [
      'https://doc.lecspace.top/s/engineering/p/architecture-dbcuh6B1Se?comment=42#section-2',
      'https://doc.lecspace.top/wiki/dbcuh6B1Se?comment=42#section-2',
    ],
    [
      'https://doc.lecspace.top/s/engineering/p/dbcuh6B1Se',
      'https://doc.lecspace.top/wiki/dbcuh6B1Se',
    ],
    [
      'http://127.0.0.1:51234/p/getting-started-AbC123xYz9?view=edit#top',
      'http://127.0.0.1:51234/wiki/AbC123xYz9?view=edit#top',
    ],
    [
      'http://127.0.0.1:51234/p/0123456789/',
      'http://127.0.0.1:51234/wiki/0123456789',
    ],
    [
      '/s/studio/p/onboarding-guide-XyZ9876543?from=recent#intro',
      '/wiki/XyZ9876543?from=recent#intro',
    ],
  ])('将旧路径 %s 迁移为新版 %s 并保留 query/hash', (legacyUrl, expectedUrl) => {
    const migrated = migrateLegacyDocUrl(legacyUrl);
    expect(migrated).toBe(expectedUrl);
    expect(isDocPageRoute(migrated)).toBe(true);
  });

  test.each([
    'https://doc.lecspace.top/wiki/dbcuh6B1Se?a=1',
    'https://doc.lecspace.top/home',
    'https://doc.lecspace.top/s/engineering',
    'https://doc.lecspace.top/s/engineering/p/not-valid',
    'https://doc.lecspace.top/p/too-short',
    'https://doc.lecspace.top/api/pages/dbcuh6B1Se',
  ])('非旧文档路径或无法识别合法 10 位 ID 时原样保留：%s', (url) => {
    expect(migrateLegacyDocUrl(url)).toBe(url);
  });
});

describe('LecDoc 主题同步脚本与打包态首绘前引导注入', () => {
  test('buildDocThemeSyncScript 同时同步新版 @lec-space/ui 与旧版 Mantine 主题键值', () => {
    const script = buildDocThemeSyncScript('dark', 'dark');
    expect(script).toContain("'lec-doc-color-scheme', \"dark\"");
    expect(script).toContain("'data-color-scheme', \"dark\"");
    expect(script).toContain("'data-theme', \"dark\"");
    expect(script).toContain('colorScheme = "dark"');
    expect(script).toContain("'mantine-color-scheme-value', \"dark\"");
    expect(script).toContain("'data-mantine-color-scheme', \"dark\"");
  });

  test('跟随系统模式时新版写入 system、旧版映射为 auto', () => {
    const script = buildDocThemeSyncScript('system', 'light');
    expect(script).toContain("'lec-doc-color-scheme', \"system\"");
    expect(script).toContain("'data-color-scheme', \"light\"");
    expect(script).toContain("'mantine-color-scheme-value', \"auto\"");
    expect(script).toContain("'data-mantine-color-scheme', \"light\"");
  });

  test('injectBundledDocBootstrap 在 </head> 之前注入同步主题脚本，并替换 <!--window-config-->', () => {
    const html = [
      '<!doctype html>',
      '<html>',
      '  <head>',
      '    <title>乐程云文档</title>',
      '    <script type="module" src="/assets/index.js"></script>',
      '  </head>',
      '  <body>',
      '    <div id="root"></div>',
      '    <!--window-config-->',
      '  </body>',
      '</html>',
    ].join('\n');

    const out = injectBundledDocBootstrap(html, 'https://doc.lecspace.top', 'dark', 'dark');
    const themeScriptIdx = out.indexOf('<script data-orbit-theme-init="true">');
    const headCloseIdx = out.indexOf('</head>');

    expect(themeScriptIdx).toBeGreaterThan(-1);
    expect(themeScriptIdx).toBeLessThan(headCloseIdx);
    expect(out).toContain("'lec-doc-color-scheme', \"dark\"");
    expect(out).toContain("'data-color-scheme', \"dark\"");
    expect(out).not.toContain('<!--window-config-->');
    expect(out).toContain('<script>window.CONFIG=');
    expect(out).toContain('"APP_URL":"https://doc.lecspace.top"');
    expect(out).toContain('"LEC_SSO_ENABLED":true');
    expect(out).not.toContain('"COLLAB_URL"');

    // 幂等性：重复调用不会重复注入主题脚本或破坏 window.CONFIG
    const second = injectBundledDocBootstrap(out, 'https://doc.lecspace.top', 'dark', 'dark');
    expect(second).toBe(out);
  });

  test('parseUpstreamWindowConfig 与 injectBundledDocBootstrap 复用线上公开配置并过滤 COLLAB_URL', () => {
    const upstreamHtml = `<html><body><script>window.CONFIG={"ENV":"production","APP_URL":"https://doc.lecspace.top/","FILE_UPLOAD_SIZE_LIMIT":"120mb","FILE_IMPORT_SIZE_LIMIT":"500mb","DRAWIO_URL":"https://draw.lecspace.top","COLLAB_URL":"wss://doc.lecspace.top/collab","LEC_SSO_ENABLED":true,"EXTRA_SECRET":"should-ignore"};</script></body></html>`;
    const parsed = parseUpstreamWindowConfig(upstreamHtml);
    expect(parsed).toEqual({
      APP_URL: 'https://doc.lecspace.top',
      FILE_UPLOAD_SIZE_LIMIT: '120mb',
      FILE_IMPORT_SIZE_LIMIT: '500mb',
      DRAWIO_URL: 'https://draw.lecspace.top',
      LEC_SSO_ENABLED: true,
    });

    const bundledHtml = '<html><head></head><body><!--window-config--></body></html>';
    const injected = injectBundledDocBootstrap(
      bundledHtml,
      'https://doc.lecspace.top',
      'light',
      'light',
      parsed,
    );
    expect(injected).toContain('"FILE_UPLOAD_SIZE_LIMIT":"120mb"');
    expect(injected).toContain('"FILE_IMPORT_SIZE_LIMIT":"500mb"');
    expect(injected).toContain('"DRAWIO_URL":"https://draw.lecspace.top"');
    expect(injected).not.toContain('COLLAB_URL');
    expect(injected).not.toContain('EXTRA_SECRET');
  });
});

test('胶囊引导仅序列化本次启动标识，脚本闭合符和替换符不会改变 HTML', () => {
  const html = '<head><!--window-config--></head>';
  const boot = { attemptId: '"</script><script>恶意()</script>$&', mountId: '挂载$`', rootDir: '私有路径' };
  const result = injectBundledDocBootstrap(html, 'https://doc.lecspace.top', 'dark', 'dark', null, boot);
  expect(result).not.toContain('私有路径');
  expect(result).not.toContain('<script>恶意');
  const json = result.split('window.__ORBIT_CAPSULE_BOOT__=')[1]!.split(';</script>')[0]!;
  expect(JSON.parse(json)).toEqual({ attemptId: boot.attemptId, mountId: boot.mountId });
  expect(injectBundledDocBootstrap(html, '', 'dark', 'dark')).not.toContain('__ORBIT_CAPSULE_BOOT__');
});
