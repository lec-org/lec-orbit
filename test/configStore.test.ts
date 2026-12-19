import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ConfigStore } from '../electron/storage/configStore';

test('全局热键默认留空，旧版内置组合不会自动恢复，自定义和重新指定的组合可以持久化', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lec-orbit-shortcuts-'));
  const file = path.join(dir, 'config.json');
  try {
    assert.equal(new ConfigStore(dir).get().globalShortcuts.toggleMainWindow, '');
    const legacy = { theme: 'dark', globalShortcut: 'CommandOrControl+Shift+K' };
    fs.writeFileSync(file, JSON.stringify(legacy));
    const store = new ConfigStore(dir);
    assert.equal(store.get().globalShortcuts.toggleMainWindow, '');
    store.update({ remindersEnabled: false });
    assert.equal(new ConfigStore(dir).get().globalShortcuts.toggleMainWindow, '');
    assert.ok(!('globalShortcut' in JSON.parse(fs.readFileSync(file, 'utf8'))));

    fs.writeFileSync(file, JSON.stringify({ ...legacy, globalShortcut: 'Ctrl+Tab' }));
    const custom = new ConfigStore(dir);
    assert.equal(custom.get().globalShortcuts.toggleMainWindow, 'Ctrl+Tab');
    custom.update({ remindersEnabled: false });
    assert.equal(new ConfigStore(dir).get().globalShortcuts.toggleMainWindow, 'Ctrl+Tab');
    custom.update({ globalShortcuts: { toggleMainWindow: 'Ctrl+Shift+K' } });
    const restored = new ConfigStore(dir);
    assert.equal(restored.get().globalShortcuts.toggleMainWindow, 'Ctrl+Shift+K');
    assert.equal(restored.get().theme, 'dark');
    restored.update({ globalShortcuts: { toggleMainWindow: '' } });
    assert.equal(new ConfigStore(dir).get().globalShortcuts.toggleMainWindow, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('多键配置重启后完整恢复，旧版读取时不会错注册末键，清除后不再恢复', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lec-orbit-chord-'));
  const file = path.join(dir, 'config.json');
  try {
    const cfg = new ConfigStore(dir);
    cfg.update({ globalShortcuts: { toggleMainWindow: 'Ctrl+K+V' } });
    cfg.update({ theme: 'dark' });
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).globalShortcuts.toggleMainWindow, '');
    const restored = new ConfigStore(dir);
    assert.equal(restored.get().globalShortcuts.toggleMainWindow, 'Ctrl+K+V');
    assert.equal(restored.get().theme, 'dark');
    restored.update({ globalShortcuts: { toggleMainWindow: '' } });
    assert.equal(new ConfigStore(dir).get().globalShortcuts.toggleMainWindow, '');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).globalShortcuts, { toggleMainWindow: '' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ConfigStore 原子持久化并在重载后恢复配置', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lec-orbit-cfg-'));
  try {
    const store = new ConfigStore(dir);
    assert.equal(store.get().theme, 'system');
    store.update({ theme: 'dark', docHibernateMinutes: 20, closeToTray: false });

    const reloaded = new ConfigStore(dir);
    assert.equal(reloaded.get().theme, 'dark');
    assert.equal(reloaded.get().docHibernateMinutes, 20);
    assert.equal(reloaded.get().closeToTray, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ConfigStore 遇到损坏 JSON 文件时安全回退默认配置不崩溃', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lec-orbit-corrupt-'));
  try {
    fs.writeFileSync(path.join(dir, 'config.json'), '{broken json', 'utf8');
    const store = new ConfigStore(dir);
    assert.equal(store.get().theme, 'system');
    assert.equal(store.get().closeToTray, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('窗口底板兼容旧配置，六种方案和流动开关可独立保存', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lec-orbit-backdrop-'));
  try {
    assert.equal(new ConfigStore(dir).get().backdropPreset, 'glacier');
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ schemaVersion: 1, theme: 'dark' }));
    const store = new ConfigStore(dir);
    assert.equal(store.get().theme, 'dark');
    assert.equal(store.get().backdropPreset, 'glacier');
    assert.equal(store.get().backdropMotion, true);
    store.update({ backdropMotion: false });
    for (const backdropPreset of ['grid', 'sunset', 'sage', 'prism', 'pure', 'glacier'] as const) {
      store.update({ backdropPreset });
      const saved = new ConfigStore(dir).get();
      assert.equal(saved.backdropPreset, backdropPreset);
      assert.equal(saved.backdropMotion, false);
      assert.equal(saved.theme, 'dark');
    }

    assert.equal(store.get().dockBaseSize, 38);
    assert.equal(store.get().dockMagnification, 1.35);
    store.update({ dockBaseSize: 44, dockMagnification: 1 });
    const reloadedDock = new ConfigStore(dir).get();
    assert.equal(reloadedDock.dockBaseSize, 44);
    assert.equal(reloadedDock.dockMagnification, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
