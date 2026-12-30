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
  deriveRuntimeExtensionDescriptor,
  hasExtensionCapability,
  isOverlayExtensionDescriptor,
  unauthorizedExtensionScopes,
} from '../electron/extensions/runtime';
import {
  OrbitAppManifestSchema,
  type MiniAppPermissionScope,
  type OrbitAppManifest,
} from '../src/shared/miniapp';

function readManifest(relativePath: string): OrbitAppManifest {
  const filePath = path.resolve(import.meta.dir, '..', 'example-extensions', relativePath);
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
  test('tool / game / extension 分类规则', () => {
    const tool = parseManifest({ type: 'miniapp', engine: 'web' });
    const minigame = parseManifest({ type: 'minigame', engine: 'web' });
    const nativeEngine = parseManifest({ type: 'miniapp', engine: 'cocos' });
    const overlay = parseManifest({ overlay: true, scopes: ['window.overlay'] });

    expect(classifyExtensionKind(tool, 'public')).toBe('tool');
    expect(classifyExtensionKind(minigame, 'public')).toBe('game');
    expect(classifyExtensionKind(nativeEngine, 'public')).toBe('game');
    expect(classifyExtensionKind(overlay, 'public')).toBe('extension');
    expect(classifyExtensionKind(overlay, 'local')).toBe('extension');
    expect(classifyExtensionKind(tool, 'team')).toBe('tool');
  });

  test('trust 与 distribution 只能由来源派生', () => {
    expect(deriveExtensionTrust('local-dir')).toBe('local');
    expect(deriveExtensionTrust('dev-url')).toBe('local');
    expect(deriveExtensionTrust('workshop-unlisted')).toBe('team');
    expect(deriveExtensionTrust('workshop-public')).toBe('public');

    expect(deriveExtensionDistribution('local-dir')).toBe('local');
    expect(deriveExtensionDistribution('dev-url')).toBe('local');
    expect(deriveExtensionDistribution('workshop-unlisted')).toBe('workshop');
    expect(deriveExtensionDistribution('workshop-public')).toBe('workshop');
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

describe('overlay 扩展描述符与能力策略', () => {
  test('公开 overlay 扩展 manifest 得到 extension / public descriptor 并可声明敏感能力', () => {
    const petManifest = readManifest('desktop-pet/orbit.manifest.json');
    const ballManifest = readManifest('floating-ball/orbit.manifest.json');

    const pet = deriveExtensionDescriptor(petManifest, {
      trust: 'public',
      distribution: 'workshop',
    });
    const ball = deriveExtensionDescriptor(ballManifest, {
      trust: 'public',
      distribution: 'workshop',
    });

    expect(pet.kind).toBe('extension');
    expect(pet.trust).toBe('public');
    expect(pet.distribution).toBe('workshop');
    expect(pet.surfaces).toEqual(['overlay']);
    expect(pet.scopes).toContain('events.bot');
    expect(pet.scopes).toContain('pet.feed');

    expect(ball.kind).toBe('extension');
    expect(ball.trust).toBe('public');
    expect(ball.distribution).toBe('workshop');
    expect(ball.surfaces).toEqual(['overlay']);
    expect(ball.scopes).toContain('attendance.punch');
    expect(ball.scopes).toContain('reminders.schedule');

    expect(findUnauthorizedExtensionScopes(pet)).toEqual([
      'window.overlay',
      'pet.feed',
      'events.bot',
    ]);
    expect(findUnauthorizedExtensionScopes(pet, pet.scopes)).toEqual([]);
    expect(findUnauthorizedExtensionScopes(ball, ball.scopes)).toEqual([]);
  });

  test('team / public 的 overlay 扩展通过敏感 scope，local 仍被拒绝', () => {
    for (const scope of SENSITIVE_EXTENSION_SCOPES) {
      const scopes: MiniAppPermissionScope[] = scope === 'window.overlay'
        ? ['window.overlay']
        : ['window.overlay', scope];
      const nonLocalTrusts: ExtensionTrust[] = ['team', 'public'];
      for (const trust of nonLocalTrusts) {
        const descriptor = descriptorFor(trust, 'workshop', scopes);
        expect(descriptor.kind).toBe('extension');
        expect(descriptor.surfaces).toContain('overlay');
        expect(authorizeExtensionCapability(descriptor, scope)).toBe(false);
        expect(authorizeExtensionCapability(descriptor, scope, scopes)).toBe(true);
        expect(findUnauthorizedExtensionScopes(descriptor)).toContain(scope);
        expect(findUnauthorizedExtensionScopes(descriptor, scopes)).toEqual([]);
      }
      const local = descriptorFor('local', 'local', scopes);
      expect(local.kind).toBe('extension');
      expect(authorizeExtensionCapability(local, scope)).toBe(false);
      expect(authorizeExtensionCapability(local, scope, scopes)).toBe(false);
      expect(findUnauthorizedExtensionScopes(local)).toContain(scope);
    }
  });

  test('普通 scope 声明即可，不要求悬浮扩展身份与授予记录', () => {
    const descriptor = descriptorFor('local', 'local', ['user.profile', 'realtime.room']);
    expect(authorizeExtensionCapability(descriptor, 'user.profile')).toBe(true);
    expect(authorizeExtensionCapability(descriptor, 'realtime.room')).toBe(true);
    expect(findUnauthorizedExtensionScopes(descriptor)).toEqual([]);
  });

  test('非 overlay 的工具与游戏拒绝敏感 scope', () => {
    const tool = deriveExtensionDescriptor(
      parseManifest({ type: 'miniapp', engine: 'web', scopes: ['attendance.punch'] }),
      { trust: 'public', distribution: 'workshop' },
    );
    expect(tool.kind).toBe('tool');
    expect(authorizeExtensionCapability(tool, 'attendance.punch')).toBe(false);
    expect(authorizeExtensionCapability(tool, 'attendance.punch', ['attendance.punch'])).toBe(false);

    const game = deriveExtensionDescriptor(
      parseManifest({ type: 'minigame', engine: 'cocos', scopes: ['pet.feed'] }),
      { trust: 'public', distribution: 'workshop' },
    );
    expect(game.kind).toBe('game');
    expect(authorizeExtensionCapability(game, 'pet.feed')).toBe(false);
    expect(authorizeExtensionCapability(game, 'pet.feed', ['pet.feed'])).toBe(false);
  });

  test('普通 manifest 声明敏感 scope 时 schema 形态可通过，但非 overlay 策略拒绝', () => {
    const ordinary = parseManifest({
      id: 'ordinary-app',
      scopes: [...SENSITIVE_EXTENSION_SCOPES.filter((scope) => scope !== 'window.overlay')],
    });
    const descriptor = deriveExtensionDescriptor(ordinary, {
      trust: 'public',
      distribution: 'workshop',
    });
    expect(descriptor.kind).toBe('tool');
    expect(findUnauthorizedExtensionScopes(descriptor)).toEqual(
      SENSITIVE_EXTENSION_SCOPES.filter((scope) => scope !== 'window.overlay'),
    );
  });
});

describe('运行时悬浮描述符与能力路由', () => {
  test('local / team / public 来源中仅非 local overlay 扩展获得敏感能力', () => {
    const manifest = parseManifest({
      id: 'community-overlay',
      overlay: true,
      scopes: ['window.overlay', 'attendance.punch', 'reminders.schedule'],
    });
    const localSources: ExtensionSource[] = ['local-dir', 'dev-url'];
    for (const source of localSources) {
      const descriptor = deriveRuntimeExtensionDescriptor(manifest, source);
      expect(descriptor.trust).toBe('local');
      expect(descriptor.kind).toBe('extension');
      expect(isOverlayExtensionDescriptor(descriptor, descriptor.scopes)).toBe(false);
      expect(hasExtensionCapability(descriptor, 'window.overlay', descriptor.scopes)).toBe(false);
      expect(hasExtensionCapability(descriptor, 'attendance.punch', descriptor.scopes)).toBe(false);
      expect(hasExtensionCapability(descriptor, 'reminders.schedule', descriptor.scopes)).toBe(false);
      expect(unauthorizedExtensionScopes(descriptor, descriptor.scopes)).toEqual([
        'window.overlay',
        'attendance.punch',
        'reminders.schedule',
      ]);
    }
    const installed = deriveRuntimeExtensionDescriptor(manifest, 'installed');
    expect(installed.trust).toBe('public');
    expect(installed.kind).toBe('extension');
    expect(isOverlayExtensionDescriptor(installed)).toBe(false);
    expect(isOverlayExtensionDescriptor(installed, installed.scopes)).toBe(true);
    expect(hasExtensionCapability(installed, 'window.overlay')).toBe(false);
    expect(hasExtensionCapability(installed, 'window.overlay', installed.scopes)).toBe(true);
    expect(hasExtensionCapability(installed, 'attendance.punch', installed.scopes)).toBe(true);
    expect(hasExtensionCapability(installed, 'reminders.schedule', installed.scopes)).toBe(true);
    expect(unauthorizedExtensionScopes(installed, installed.scopes)).toEqual([]);
  });

  test('installed / builtin 映射 public 信任，overlay 扩展按声明能力授权且互不越界', () => {
    const ballManifest = readManifest('floating-ball/orbit.manifest.json');
    const ball = deriveRuntimeExtensionDescriptor(ballManifest, 'installed');
    expect(ball.kind).toBe('extension');
    expect(ball.trust).toBe('public');
    expect(isOverlayExtensionDescriptor(ball, ball.scopes)).toBe(true);
    const ballScopes: MiniAppPermissionScope[] = ['window.overlay', 'attendance.punch', 'reminders.schedule'];
    for (const scope of ballScopes) {
      expect(hasExtensionCapability(ball, scope, ball.scopes)).toBe(true);
    }
    expect(hasExtensionCapability(ball, 'pet.feed', ball.scopes)).toBe(false);
    expect(unauthorizedExtensionScopes(ball, ball.scopes)).toEqual([]);

    const builtinBall = deriveRuntimeExtensionDescriptor(ballManifest, 'builtin');
    expect(builtinBall.trust).toBe('public');
    expect(builtinBall.distribution).toBe('workshop');

    const petManifest = readManifest('desktop-pet/orbit.manifest.json');
    const pet = deriveRuntimeExtensionDescriptor(petManifest, 'installed');
    expect(pet.kind).toBe('extension');
    expect(isOverlayExtensionDescriptor(pet, pet.scopes)).toBe(true);
    expect(hasExtensionCapability(pet, 'pet.feed', pet.scopes)).toBe(true);
    expect(hasExtensionCapability(pet, 'events.bot', pet.scopes)).toBe(true);
    expect(hasExtensionCapability(pet, 'attendance.punch', pet.scopes)).toBe(false);
    expect(hasExtensionCapability(pet, 'reminders.schedule', pet.scopes)).toBe(false);

    const untrustedBall = deriveRuntimeExtensionDescriptor(ballManifest, 'local-dir');
    expect(untrustedBall.trust).toBe('local');
    expect(isOverlayExtensionDescriptor(untrustedBall, untrustedBall.scopes)).toBe(false);
    expect(hasExtensionCapability(untrustedBall, 'attendance.punch', untrustedBall.scopes)).toBe(false);
    expect(hasExtensionCapability(untrustedBall, 'window.overlay', untrustedBall.scopes)).toBe(false);
  });
});
