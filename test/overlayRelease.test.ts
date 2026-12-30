import { expect, test } from 'bun:test';
import { OrbitAppManifestSchema } from '../src/shared/miniapp';
import { deriveExtensionDescriptor, authorizeExtensionCapability } from '../src/shared/extension';
import { checkOverlayVersion, verifyOverlayRelease } from '../electron/extensions/overlayRelease';

const manifest = {
  id: 'orbit-desktop-pet', name: 'Pet', version: '1.0.0', entry: 'index.html',
  window: { defaultMode: 'overlay', supportedModes: ['overlay'], width: 240, height: 240 },
  permissions: { scopes: ['window.overlay'] },
};

test('overlay shape is exclusive and bounded while capability policy requires non-local overlay extension', () => {
  expect(OrbitAppManifestSchema.parse(manifest).window.width).toBe(240);
  for (const patch of [
    { permissions: {} },
    { window: { ...manifest.window, width: 641 } },
    { window: { ...manifest.window, supportedModes: ['overlay', 'workspace'] } },
  ]) expect(OrbitAppManifestSchema.safeParse({ ...manifest, ...patch }).success).toBe(false);
  expect(OrbitAppManifestSchema.parse({ ...manifest, window: undefined, permissions: {} }).window.supportedModes).not.toContain('overlay');

  const publicOverlay = OrbitAppManifestSchema.parse({ ...manifest, id: 'public-overlay' });
  const descriptor = deriveExtensionDescriptor(publicOverlay, { trust: 'public', distribution: 'workshop' });
  expect(descriptor.kind).toBe('extension');
  expect(authorizeExtensionCapability(descriptor, 'window.overlay')).toBe(false);
  expect(authorizeExtensionCapability(descriptor, 'window.overlay', ['window.overlay'])).toBe(true);

  const localOverlay = OrbitAppManifestSchema.parse({ ...manifest, id: 'local-overlay' });
  const localDescriptor = deriveExtensionDescriptor(localOverlay, { trust: 'local', distribution: 'local' });
  expect(localDescriptor.kind).toBe('extension');
  expect(authorizeExtensionCapability(localDescriptor, 'window.overlay')).toBe(false);
  expect(authorizeExtensionCapability(localDescriptor, 'window.overlay', ['window.overlay'])).toBe(false);
});

test('overlay release verification requires the active release digest and a session for any extension id', async () => {
  const original = globalThis.fetch;
  const hash = 'a'.repeat(64);
  try {
    globalThis.fetch = (async () => Response.json({ sha256: hash })) as typeof fetch;
    await verifyOverlayRelease(manifest.id, hash, 'test');
    await verifyOverlayRelease('any-overlay-extension', hash, 'test');
    await expect(verifyOverlayRelease(manifest.id, 'b'.repeat(64), 'test')).rejects.toThrow();
    await expect(verifyOverlayRelease(manifest.id, hash, null)).rejects.toThrow();
  } finally {
    globalThis.fetch = original;
  }
});

test('宿主兼容性遵循语义化版本，拒绝无效声明', () => {
  expect(() => checkOverlayVersion('0.2.11', '0.2.9')).not.toThrow();
  expect(() => checkOverlayVersion('0.2.11-beta', '0.2.11')).toThrow();
  expect(() => checkOverlayVersion('0.2.11', 'next')).toThrow();
});
