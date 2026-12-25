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
import { getOfficialExtension, isOfficialExtensionId } from '../src/modules/miniapps/officialExtensions.js';

function readOfficialManifest(relativePath: string): Parameters<typeof normalizeAndValidateManifest>[0] {
  const filePath = path.resolve(import.meta.dir, '../../official-apps', relativePath);
  const raw: Parameters<typeof normalizeAndValidateManifest>[0] = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return raw;
}

describe('服务端扩展能力策略', () => {
  it('官方两个 manifest 正常通过校验并得到 system / official descriptor', () => {
    for (const relativePath of ['desktop-pet/orbit.manifest.json', 'floating-ball/orbit.manifest.json']) {
      const manifest = normalizeAndValidateManifest(readOfficialManifest(relativePath));
      const descriptor = resolveExtensionDescriptor(manifest);
      expect(descriptor.kind).toBe('system');
      expect(descriptor.trust).toBe('official');
      expect(descriptor.distribution).toBe('official');
      expect(descriptor.surfaces).toContain('overlay');
      expect(findUnauthorizedExtensionScopes(descriptor)).toEqual([]);
    }
  });

  it('非官方包在 manifest 校验阶段被拒绝申请所有敏感 scope', () => {
    for (const scope of SENSITIVE_EXTENSION_SCOPES) {
      const overlay = scope === 'window.overlay';
      const raw = {
        id: 'community-extension',
        name: 'Community Extension',
        version: '1.0.0',
        type: 'miniapp',
        engine: 'web',
        window: overlay
          ? {
              defaultMode: 'overlay', supportedModes: ['overlay'], width: 296, height: 300,
              sidepanelWidth: 400, resizable: false, allowFullscreen: false,
            }
          : {
              defaultMode: 'workspace', supportedModes: ['workspace'], width: 1120, height: 720,
              sidepanelWidth: 400, resizable: true, allowFullscreen: true,
            },
        permissions: { scopes: [scope], networkDomains: [] },
      };
      expect(() => normalizeAndValidateManifest(raw)).toThrow(`无权申请 ${scope}`);
    }
  });

  it('非官方包无法借独占悬浮形态绕过 window.overlay 限制', () => {
    expect(() =>
      normalizeAndValidateManifest({
        id: 'community-overlay',
        name: 'Community Overlay',
        version: '1.0.0',
        window: {
          defaultMode: 'overlay', supportedModes: ['overlay'], width: 296, height: 300,
          sidepanelWidth: 400, resizable: false, allowFullscreen: false,
        },
        permissions: { scopes: ['window.overlay'], networkDomains: [] },
      }),
    ).toThrow('无权申请 window.overlay');
  });

  it('官方注册表元数据保持单一来源，且桌宠 / 悬浮球敏感能力互不越界', () => {
    expect(isOfficialExtensionId('orbit-desktop-pet')).toBe(true);
    expect(isOfficialExtensionId('orbit-floating-ball')).toBe(true);
    expect(isOfficialExtensionId('community-extension')).toBe(false);
    expect(getOfficialExtension('orbit-desktop-pet')?.scopes).toContain('pet.feed');
    expect(getOfficialExtension('orbit-floating-ball')?.scopes).toContain('attendance.punch');

    const markOverlay = (id: string, scopes: string[]) => normalizeAndValidateManifest({
      id,
      name: 'Official Overlay',
      version: '1.0.0',
      window: {
        defaultMode: 'overlay', supportedModes: ['overlay'], width: 296, height: 300,
        sidepanelWidth: 400, resizable: false, allowFullscreen: false,
      },
      permissions: { scopes: ['window.overlay', ...scopes], networkDomains: [] },
    });
    expect(markOverlay('orbit-desktop-pet', ['pet.feed', 'events.bot']).id).toBe('orbit-desktop-pet');
    expect(markOverlay('orbit-floating-ball', ['attendance.punch', 'reminders.schedule']).id).toBe('orbit-floating-ball');
    expect(() => markOverlay('orbit-desktop-pet', ['attendance.punch'])).toThrow();
    expect(() => markOverlay('orbit-floating-ball', ['pet.feed'])).toThrow();
  });

  it('通用策略本身与 registry 无关地按 system + official + overlay 裁决', () => {
    const descriptor = deriveExtensionDescriptor(
      {
        id: 'generic-official-overlay',
        version: '1.0.0',
        type: 'miniapp',
        engine: 'web',
        window: { defaultMode: 'overlay', supportedModes: ['overlay'] },
        permissions: { scopes: ['window.overlay', 'attendance.punch'] },
      },
      { trust: 'official', distribution: 'official' },
    );
    expect(descriptor.kind).toBe('system');
    expect(authorizeExtensionCapability(descriptor, 'attendance.punch')).toBe(true);
  });
});
