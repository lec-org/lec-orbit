import { expect, test } from 'bun:test';
import { fitOverlay, overlayCommand } from '../electron/miniapp/overlayGeometry';

const area = { x: -1280, y: -120, width: 1280, height: 960 };
const bounds = { x: -220, y: 200, width: 200, height: 100 };

test('overlay clamps across negative monitor offsets and snaps to nearest edge', () => {
  expect(fitOverlay(bounds, area)).toEqual({ bounds, edge: 'right' });
  expect(fitOverlay(bounds, area, true).bounds.x).toBe(-200);
  expect(fitOverlay({ ...bounds, y: -115 }, area, true).bounds.y).toBe(-120);
  expect(fitOverlay({ ...bounds, x: -1800, y: 1100 }, area).bounds).toEqual({ ...bounds, x: -1280, y: 740 });
  expect(fitOverlay(bounds, { ...area, width: 90, height: 50 }).bounds).toEqual({ ...area, width: 90, height: 50 });
});

test('overlay IPC bounds dimensions and rejects malformed commands', () => {
  const resize = { action: 'resize', width: 48, height: 640 };
  expect(overlayCommand.parse(resize)).toEqual(resize);
  for (const width of [47, 641, 100.5, Infinity, '100']) {
    expect(overlayCommand.safeParse({ ...resize, width }).success).toBe(false);
  }
  expect(overlayCommand.safeParse({ action: 'setClickThrough', ignore: 'false' }).success).toBe(false);
  expect(overlayCommand.safeParse({ action: 'fullscreen' }).success).toBe(false);
});
