import { expect, test } from 'bun:test';
import { OrbitAppManifestSchema } from '../src/shared/miniapp';
import { checkOverlayVersion, verifyOfficialOverlay } from '../electron/officialOverlay';

const manifest = {
  id: 'orbit-desktop-pet', name: 'Pet', version: '1.0.0', entry: 'index.html',
  window: { defaultMode: 'overlay', supportedModes: ['overlay'], width: 240, height: 240 },
  permissions: { scopes: ['window.overlay'] },
};

test('overlay is exclusive, bounded and opt-in for official manifests only', () => {
  expect(OrbitAppManifestSchema.parse(manifest).window.width).toBe(240);
  for (const patch of [
    { id: 'untrusted' }, { permissions: {} },
    { window: { ...manifest.window, width: 641 } },
    { window: { ...manifest.window, supportedModes: ['overlay', 'workspace'] } },
    { window: { width: 240 }, permissions: {} },
  ]) expect(OrbitAppManifestSchema.safeParse({ ...manifest, ...patch }).success).toBe(false);
  expect(OrbitAppManifestSchema.parse({ ...manifest, window: undefined, permissions: {} }).window.supportedModes).not.toContain('overlay');
});

test('official overlay verification requires the active release digest and a session', async () => {
  const original = globalThis.fetch;
  const hash = 'a'.repeat(64);
  try {
    globalThis.fetch = (async () => Response.json({ sha256: hash })) as typeof fetch;
    await verifyOfficialOverlay(manifest.id, hash, 'test');
    await expect(verifyOfficialOverlay(manifest.id, 'b'.repeat(64), 'test')).rejects.toThrow();
    await expect(verifyOfficialOverlay(manifest.id, hash, null)).rejects.toThrow();
    await expect(verifyOfficialOverlay('other', hash, 'test')).rejects.toThrow();
  } finally {
    globalThis.fetch = original;
  }
});

test('宿主兼容性遵循语义化版本，拒绝无效声明', () => {
  expect(() => checkOverlayVersion('0.2.11', '0.2.9')).not.toThrow();
  expect(() => checkOverlayVersion('0.2.11-beta', '0.2.11')).toThrow();
  expect(() => checkOverlayVersion('0.2.11', 'next')).toThrow();
});
