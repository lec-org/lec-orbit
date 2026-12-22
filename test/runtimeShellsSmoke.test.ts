import { describe, expect, mock, test } from 'bun:test';

mock.module('electron', () => ({
  app: {
    getVersion: () => '0.2.10',
    isPackaged: false,
    getPath: () => '.',
    on: () => undefined,
  },
  net: { fetch: async () => new Response('') },
  powerMonitor: { on: () => undefined, removeListener: () => undefined },
  shell: { openExternal: async () => undefined },
}));

mock.module('electron-updater', () => ({
  autoUpdater: {
    setFeedURL: () => undefined,
    on: () => undefined,
    off: () => undefined,
    checkForUpdates: async () => undefined,
    downloadUpdate: async () => undefined,
    quitAndInstall: () => undefined,
    autoDownload: false,
    autoInstallOnAppQuit: true,
    currentVersion: { version: '0.2.10' },
  },
}));

describe('拆分后运行时壳层可加载性', () => {
  test('GlyphEmber 组件与 OrbitUpdater 入口可正常导入并暴露既有 API', async () => {
    const glyph = await import('../src/pages/punch-today/GlyphEmber');
    expect(glyph.default).toBeDefined();
    expect(typeof glyph.GlyphEmber).toBe('object');

    const updaterModule = await import('../electron/updater/releaseUpdater');
    const updater = new updaterModule.OrbitUpdater({});
    expect(updater.getState()).toMatchObject({ currentVersion: '0.2.10', checked: false });
    expect(typeof updater.onStateChanged).toBe('function');
  });
});
