import { describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  SENSITIVE_EXTENSION_SCOPES,
  authorizeExtensionCapability,
  deriveExtensionDescriptor,
  findUnauthorizedExtensionScopes,
  resolveExtensionDescriptor,
} from '../src/modules/miniapps/extensionPolicy.js';
import { normalizeAndValidateManifest } from '../src/modules/miniapps/miniapp-validator.util.js';

function readSampleManifest(relativePath: string): Parameters<typeof normalizeAndValidateManifest>[0] {
  const filePath = path.resolve(import.meta.dir, '../../example-extensions', relativePath);
  const raw: Parameters<typeof normalizeAndValidateManifest>[0] = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return raw;
}

function overlayRaw(id: string, scopes: string[]) {
  return {
    id,
    name: 'Overlay Extension',
    version: '1.0.0',
    type: 'miniapp',
    engine: 'web',
    window: {
      defaultMode: 'overlay',
      supportedModes: ['overlay'],
      width: 296,
      height: 300,
      sidepanelWidth: 400,
      resizable: false,
      allowFullscreen: false,
    },
    permissions: { scopes: ['window.overlay', ...scopes], networkDomains: [] },
  };
}

describe('服务端扩展能力策略', () => {
  it('公开 overlay 扩展 manifest 通过校验并得到 extension / public descriptor', () => {
    for (const relativePath of ['desktop-pet/orbit.manifest.json', 'floating-ball/orbit.manifest.json']) {
      const manifest = normalizeAndValidateManifest(readSampleManifest(relativePath));
      const descriptor = resolveExtensionDescriptor(manifest);
      expect(descriptor.kind).toBe('extension');
      expect(descriptor.trust).toBe('public');
      expect(descriptor.distribution).toBe('workshop');
      expect(descriptor.surfaces).toContain('overlay');
      expect(findUnauthorizedExtensionScopes(descriptor)).toEqual([]);
    }
  });

  it('unlisted 工坊来源派生 team 信任且同样允许 overlay 扩展的敏感能力', () => {
    const manifest = normalizeAndValidateManifest(
      overlayRaw('team-overlay', ['attendance.punch', 'reminders.schedule']),
    );
    const descriptor = resolveExtensionDescriptor(manifest, 'unlisted');
    expect(descriptor.kind).toBe('extension');
    expect(descriptor.trust).toBe('team');
    expect(descriptor.distribution).toBe('workshop');
    expect(findUnauthorizedExtensionScopes(descriptor)).toEqual([]);
  });

  it('非 overlay 包在 manifest 校验阶段被拒绝申请敏感 scope', () => {
    for (const scope of SENSITIVE_EXTENSION_SCOPES.filter((item) => item !== 'window.overlay')) {
      const raw = {
        id: 'community-extension',
        name: 'Community Extension',
        version: '1.0.0',
        type: 'miniapp',
        engine: 'web',
        window: {
          defaultMode: 'workspace',
          supportedModes: ['workspace'],
          width: 1120,
          height: 720,
          sidepanelWidth: 400,
          resizable: true,
          allowFullscreen: true,
        },
        permissions: { scopes: [scope], networkDomains: [] },
      };
      expect(() => normalizeAndValidateManifest(raw)).toThrow(`无权申请 ${scope}`);
    }
  });

  it('普通工具与游戏即使公开也不能声明敏感 scope', () => {
    for (const manifest of [
      {
        id: 'tool-with-sensitive-scope',
        name: 'Tool',
        version: '1.0.0',
        type: 'miniapp',
        engine: 'web',
        permissions: { scopes: ['attendance.punch'], networkDomains: [] },
      },
      {
        id: 'game-with-sensitive-scope',
        name: 'Game',
        version: '1.0.0',
        type: 'minigame',
        engine: 'cocos',
        permissions: { scopes: ['pet.feed'], networkDomains: [] },
      },
    ]) {
      const descriptor = deriveExtensionDescriptor(
        normalizeAndValidateManifest({
          ...manifest,
          permissions: { scopes: ['user.profile'], networkDomains: [] },
        }),
        { trust: 'public', distribution: 'workshop' },
      );
      expect(descriptor.kind).not.toBe('extension');
      const raw = {
        ...manifest,
        window: {
          defaultMode: 'workspace',
          supportedModes: ['workspace'],
          width: 1120,
          height: 720,
          sidepanelWidth: 400,
          resizable: true,
          allowFullscreen: true,
        },
      };
      expect(() => normalizeAndValidateManifest(raw)).toThrow('无权申请');
    }
  });

  it('通用策略按 extension + overlay + 非 local 信任裁决，不区分具体 appId', () => {
    const publicOverlay = deriveExtensionDescriptor(
      {
        id: 'generic-public-overlay',
        version: '1.0.0',
        type: 'miniapp',
        engine: 'web',
        window: { defaultMode: 'overlay', supportedModes: ['overlay'] },
        permissions: { scopes: ['window.overlay', 'attendance.punch'] },
      },
      { trust: 'public', distribution: 'workshop' },
    );
    expect(publicOverlay.kind).toBe('extension');
    expect(authorizeExtensionCapability(publicOverlay, 'attendance.punch')).toBe(true);
    expect(authorizeExtensionCapability(publicOverlay, 'window.overlay')).toBe(true);

    const localOverlay = deriveExtensionDescriptor(
      {
        id: 'generic-local-overlay',
        version: '1.0.0',
        type: 'miniapp',
        engine: 'web',
        window: { defaultMode: 'overlay', supportedModes: ['overlay'] },
        permissions: { scopes: ['window.overlay', 'attendance.punch'] },
      },
      { trust: 'local', distribution: 'local' },
    );
    expect(localOverlay.kind).toBe('extension');
    expect(authorizeExtensionCapability(localOverlay, 'window.overlay')).toBe(false);
    expect(findUnauthorizedExtensionScopes(localOverlay)).toEqual(['window.overlay', 'attendance.punch']);

    const normalTool = deriveExtensionDescriptor(
      {
        id: 'generic-tool',
        version: '1.0.0',
        type: 'miniapp',
        engine: 'web',
        window: { defaultMode: 'workspace', supportedModes: ['workspace'] },
        permissions: { scopes: ['attendance.punch'] },
      },
      { trust: 'public', distribution: 'workshop' },
    );
    expect(normalTool.kind).toBe('tool');
    expect(authorizeExtensionCapability(normalTool, 'attendance.punch')).toBe(false);
  });

  it('任意 overlay 扩展可声明所需敏感能力，不再区分官方 appId', () => {
    expect(normalizeAndValidateManifest(overlayRaw('community-overlay-all', ['pet.feed', 'events.bot'])).id)
      .toBe('community-overlay-all');
    expect(normalizeAndValidateManifest(overlayRaw('orbit-desktop-pet', ['pet.feed', 'events.bot'])).id)
      .toBe('orbit-desktop-pet');
    expect(normalizeAndValidateManifest(overlayRaw('orbit-floating-ball', ['attendance.punch', 'reminders.schedule'])).id)
      .toBe('orbit-floating-ball');
  });
});
