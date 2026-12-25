import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  SENSITIVE_EXTENSION_SCOPES,
  authorizeExtensionCapability,
  classifyExtensionKind,
  deriveExtensionDescriptor,
  deriveExtensionDistribution,
  deriveExtensionTrust,
  findUnauthorizedExtensionScopes,
  type ExtensionDistribution,
  type ExtensionSource,
  type ExtensionTrust,
} from '../src/shared/extension';
import {
  OFFICIAL_EXTENSIONS,
  getOfficialExtension,
  isOfficialExtensionDescriptor,
  isOfficialExtensionId,
  isOfficialOverlayExtensionId,
} from '../src/shared/officialExtensions';
import * as serverOfficialExtensions from '../server/src/modules/miniapps/officialExtensions';
import {
  deriveRuntimeExtensionDescriptor,
  hasExtensionCapability,
  isOfficialOverlayExtensionDescriptor,
  unauthorizedExtensionScopes,
} from '../electron/extensions/runtime';
import {
  OrbitAppManifestSchema,
  type MiniAppPermissionScope,
  type OrbitAppManifest,
} from '../src/shared/miniapp';

function readManifest(relativePath: string): OrbitAppManifest {
  const filePath = path.resolve(import.meta.dir, '..', 'official-apps', relativePath);
  return OrbitAppManifestSchema.parse(JSON.parse(fs.readFileSync(filePath, 'utf8')));
}

function parseManifest(input: {
  id?: string;
  type?: 'miniapp' | 'minigame';
  engine?: 'web' | 'cocos' | 'unity' | 'godot' | 'other';
  overlay?: boolean;
  scopes?: MiniAppPermissionScope[];
}): OrbitAppManifest {
  return OrbitAppManifestSchema.parse({
    id: input.id ?? 'sample-extension',
    name: 'Sample Extension',
    version: '1.0.0',
    type: input.type ?? 'miniapp',
    engine: input.engine ?? 'web',
    window: input.overlay
      ? { defaultMode: 'overlay', supportedModes: ['overlay'], width: 296, height: 300 }
      : { defaultMode: 'workspace', supportedModes: ['sidepanel', 'workspace', 'standalone'] },
    permissions: { scopes: input.scopes ?? ['user.profile', 'storage.cloud'] },
  });
}

function descriptorFor(
  trust: ExtensionTrust,
  distribution: ExtensionDistribution,
  scopes: MiniAppPermissionScope[],
) {
  const manifest = parseManifest({
    overlay: scopes.includes('window.overlay'),
    scopes,
  });
  return deriveExtensionDescriptor(manifest, { trust, distribution });
}

describe('扩展描述符分类与来源派生', () => {
  test('tool / game / system 分类规则', () => {
    const tool = parseManifest({ type: 'miniapp', engine: 'web' });
    const minigame = parseManifest({ type: 'minigame', engine: 'web' });
    const nativeEngine = parseManifest({ type: 'miniapp', engine: 'cocos' });
    const officialOverlay = parseManifest({ overlay: true, scopes: ['window.overlay'] });

    expect(classifyExtensionKind(tool, 'public')).toBe('tool');
    expect(classifyExtensionKind(minigame, 'public')).toBe('game');
    expect(classifyExtensionKind(nativeEngine, 'public')).toBe('game');
    expect(classifyExtensionKind(officialOverlay, 'official')).toBe('system');
    expect(classifyExtensionKind(officialOverlay, 'public')).toBe('tool');
    expect(classifyExtensionKind(tool, 'official')).toBe('tool');
  });

  test('trust 与 distribution 只能由来源派生', () => {
    expect(deriveExtensionTrust('local-dir')).toBe('local');
    expect(deriveExtensionTrust('dev-url')).toBe('local');
    expect(deriveExtensionTrust('workshop-unlisted')).toBe('team');
    expect(deriveExtensionTrust('workshop-public')).toBe('public');
    expect(deriveExtensionTrust('official')).toBe('official');

    expect(deriveExtensionDistribution('local-dir')).toBe('local');
    expect(deriveExtensionDistribution('dev-url')).toBe('local');
    expect(deriveExtensionDistribution('workshop-unlisted')).toBe('workshop');
    expect(deriveExtensionDistribution('workshop-public')).toBe('workshop');
    expect(deriveExtensionDistribution('official')).toBe('official');
  });

  test('descriptor 保留 id/version/surfaces/scopes/trust/distribution/manifest', () => {
    const manifest = parseManifest({
      engine: 'godot',
      scopes: ['user.profile', 'realtime.room'],
    });
    const descriptor = deriveExtensionDescriptor(manifest, {
      trust: 'team',
      distribution: 'workshop',
    });
    expect(descriptor.id).toBe(manifest.id);
    expect(descriptor.version).toBe(manifest.version);
    expect(descriptor.kind).toBe('game');
    expect(descriptor.surfaces).toEqual(['sidepanel', 'workspace', 'standalone']);
    expect(descriptor.scopes).toEqual(['user.profile', 'realtime.room']);
    expect(descriptor.trust).toBe('team');
    expect(descriptor.distribution).toBe('workshop');
    expect(descriptor.manifest).toBe(manifest);
  });
});

describe('官方扩展注册表与官方两个 manifest', () => {
  test('官方 manifest 解析后得到 system / official descriptor', () => {
    const petManifest = readManifest('desktop-pet/orbit.manifest.json');
    const ballManifest = readManifest('floating-ball/orbit.manifest.json');

    const pet = deriveExtensionDescriptor(petManifest, {
      trust: 'official',
      distribution: 'official',
    });
    const ball = deriveExtensionDescriptor(ballManifest, {
      trust: 'official',
      distribution: 'official',
    });

    expect(pet.kind).toBe('system');
    expect(pet.trust).toBe('official');
    expect(pet.distribution).toBe('official');
    expect(pet.surfaces).toEqual(['overlay']);
    expect(pet.scopes).toContain('events.bot');
    expect(pet.scopes).toContain('pet.feed');

    expect(ball.kind).toBe('system');
    expect(ball.trust).toBe('official');
    expect(ball.distribution).toBe('official');
    expect(ball.surfaces).toEqual(['overlay']);
    expect(ball.scopes).toContain('attendance.punch');
    expect(ball.scopes).toContain('reminders.schedule');

    expect(findUnauthorizedExtensionScopes(pet)).toEqual([]);
    expect(findUnauthorizedExtensionScopes(ball)).toEqual([]);
    expect(isOfficialExtensionDescriptor(pet)).toBe(true);
    expect(isOfficialExtensionDescriptor(ball)).toBe(true);
  });

  test('通用代码通过注册表查询官方身份与 metadata', () => {
    expect(isOfficialExtensionId('orbit-desktop-pet')).toBe(true);
    expect(isOfficialExtensionId('orbit-floating-ball')).toBe(true);
    expect(isOfficialExtensionId('community-tool')).toBe(false);
    expect(isOfficialOverlayExtensionId('orbit-desktop-pet')).toBe(true);
    expect(isOfficialOverlayExtensionId('community-tool')).toBe(false);
    expect(getOfficialExtension('orbit-floating-ball')?.scopes).toContain('attendance.punch');
    expect(getOfficialExtension('community-tool')).toBeUndefined();
  });

  test('客户端与服务端官方扩展注册表字段完全一致，防止双份配置漂移', () => {
    const normalize = (item: {
      id: string;
      name: string;
      kind: string;
      trust: string;
      distribution: string;
      surfaces: readonly string[];
      scopes: readonly string[];
    }) => ({
      id: item.id,
      name: item.name,
      kind: item.kind,
      trust: item.trust,
      distribution: item.distribution,
      surfaces: [...item.surfaces],
      scopes: [...item.scopes],
    });
    expect(OFFICIAL_EXTENSIONS.map(normalize)).toEqual(
      serverOfficialExtensions.OFFICIAL_EXTENSIONS.map(normalize),
    );
  });
});

describe('运行时悬浮描述符与能力路由', () => {
  test('local / team / public 来源不能通过运行时路由获得敏感能力', () => {
    const manifest = parseManifest({
      id: 'community-tool',
      scopes: ['user.profile', 'attendance.punch', 'reminders.schedule'],
    });
    const localSources: ExtensionSource[] = ['local-dir', 'dev-url'];
    for (const source of localSources) {
      const descriptor = deriveRuntimeExtensionDescriptor(manifest, source);
      expect(descriptor.trust).toBe('local');
      expect(hasExtensionCapability(descriptor, 'attendance.punch')).toBe(false);
      expect(hasExtensionCapability(descriptor, 'reminders.schedule')).toBe(false);
      expect(unauthorizedExtensionScopes(descriptor)).toEqual([
        'attendance.punch',
        'reminders.schedule',
      ]);
    }
    const installed = deriveRuntimeExtensionDescriptor(manifest, 'installed');
    expect(installed.trust).toBe('public');
    expect(isOfficialOverlayExtensionDescriptor(installed)).toBe(false);
    expect(unauthorizedExtensionScopes(installed)).toEqual([
      'attendance.punch',
      'reminders.schedule',
    ]);
  });

  test('官方悬浮球经注册表描述符授权，并与其他官方扩展能力隔离', () => {
    const ballManifest = readManifest('floating-ball/orbit.manifest.json');
    const ball = deriveRuntimeExtensionDescriptor(ballManifest, 'installed');
    expect(ball.kind).toBe('system');
    expect(ball.trust).toBe('official');
    expect(isOfficialOverlayExtensionDescriptor(ball)).toBe(true);
    const ballScopes: MiniAppPermissionScope[] = ['window.overlay', 'attendance.punch', 'reminders.schedule'];
    for (const scope of ballScopes) {
      expect(hasExtensionCapability(ball, scope)).toBe(true);
    }
    expect(hasExtensionCapability(ball, 'pet.feed')).toBe(false);
    expect(unauthorizedExtensionScopes(ball)).toEqual([]);

    const petManifest = readManifest('desktop-pet/orbit.manifest.json');
    const pet = deriveRuntimeExtensionDescriptor(petManifest, 'installed');
    expect(isOfficialOverlayExtensionDescriptor(pet)).toBe(true);
    expect(hasExtensionCapability(pet, 'pet.feed')).toBe(true);
    expect(hasExtensionCapability(pet, 'attendance.punch')).toBe(false);
    expect(hasExtensionCapability(pet, 'reminders.schedule')).toBe(false);

    const untrustedBall = deriveRuntimeExtensionDescriptor(ballManifest, 'local-dir');
    expect(isOfficialOverlayExtensionDescriptor(untrustedBall)).toBe(false);
    expect(hasExtensionCapability(untrustedBall, 'attendance.punch')).toBe(false);
  });
});

describe('通用能力权限矩阵', () => {
  test('local / team / public 均被拒绝所有敏感 scope', () => {
    const nonOfficialTrusts: ExtensionTrust[] = ['local', 'team', 'public'];
    for (const trust of nonOfficialTrusts) {
      for (const scope of SENSITIVE_EXTENSION_SCOPES) {
        const descriptor = descriptorFor(trust, 'workshop', [scope]);
        expect(authorizeExtensionCapability(descriptor, scope)).toBe(false);
        expect(findUnauthorizedExtensionScopes(descriptor)).toContain(scope);
      }
    }
  });

  test('official + system + overlay 通过所有敏感 scope', () => {
    for (const scope of SENSITIVE_EXTENSION_SCOPES) {
      const scopes: MiniAppPermissionScope[] = scope === 'window.overlay'
        ? ['window.overlay']
        : ['window.overlay', scope];
      const descriptor = descriptorFor('official', 'official', scopes);
      expect(descriptor.kind).toBe('system');
      expect(descriptor.surfaces).toContain('overlay');
      expect(authorizeExtensionCapability(descriptor, scope)).toBe(true);
      expect(findUnauthorizedExtensionScopes(descriptor)).toEqual([]);
    }
  });

  test('非敏感 scope 不要求官方悬浮身份', () => {
    const descriptor = descriptorFor('local', 'local', ['user.profile', 'realtime.room']);
    expect(authorizeExtensionCapability(descriptor, 'user.profile')).toBe(true);
    expect(authorizeExtensionCapability(descriptor, 'realtime.room')).toBe(true);
    expect(findUnauthorizedExtensionScopes(descriptor)).toEqual([]);
  });

  test('official 但非 overlay / 非 system 仍被拒绝敏感 scope', () => {
    const officialTool = deriveExtensionDescriptor(
      parseManifest({ type: 'miniapp', engine: 'web', scopes: ['attendance.punch'] }),
      { trust: 'official', distribution: 'official' },
    );
    expect(officialTool.kind).toBe('tool');
    expect(authorizeExtensionCapability(officialTool, 'attendance.punch')).toBe(false);
  });

  test('普通 manifest 声明敏感 scope 时 schema 形态可通过，但策略拒绝', () => {
    const ordinary = parseManifest({
      id: 'not-official',
      overlay: true,
      scopes: ['window.overlay', ...SENSITIVE_EXTENSION_SCOPES.filter((scope) => scope !== 'window.overlay')],
    });
    const descriptor = deriveExtensionDescriptor(ordinary, {
      trust: 'public',
      distribution: 'workshop',
    });
    expect(descriptor.kind).toBe('tool');
    expect(findUnauthorizedExtensionScopes(descriptor)).toEqual([...SENSITIVE_EXTENSION_SCOPES]);
  });
});
