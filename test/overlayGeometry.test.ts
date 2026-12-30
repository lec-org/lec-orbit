import { expect, test } from 'bun:test';
import { dockBounds, fitOverlay, overlayCommand, type DockEdge } from '../electron/miniapp/overlayGeometry';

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
  expect(overlayCommand.parse({ action: 'startDrag' })).toEqual({ action: 'startDrag' });
  expect(overlayCommand.parse({ action: 'endDrag' })).toEqual({ action: 'endDrag' });
  expect(overlayCommand.parse({ action: 'snapToEdge' })).toEqual({ action: 'snapToEdge' });
  expect(overlayCommand.parse({ action: 'setClickThrough', ignore: true })).toEqual({
    action: 'setClickThrough',
    ignore: true,
  });
  expect(overlayCommand.parse({ action: 'setTucked', tucked: true })).toEqual({
    action: 'setTucked',
    tucked: true,
  });
  expect(overlayCommand.safeParse({ action: 'setClickThrough', ignore: 'false' }).success).toBe(false);
  expect(overlayCommand.safeParse({ action: 'fullscreen' }).success).toBe(false);
});

test('overlay keeps position and dock geometry across display changes', () => {
  const moved = fitOverlay({ x: 1900, y: 1000, width: 200, height: 100 }, area, true);
  expect(moved).toEqual({ bounds: { x: -200, y: 740, width: 200, height: 100 }, edge: 'right' });
  const compactArea = { x: 0, y: 0, width: 800, height: 600 };
  const compact = { x: 700, y: 500, width: 80, height: 80 };
  const edges: DockEdge[] = ['left', 'right', 'top', 'bottom'];
  for (const edge of edges) {
    const tucked = dockBounds(compact, compactArea, edge, true);
    expect(dockBounds({ ...compact, x: tucked.x, y: tucked.y }, compactArea, edge))
      .toEqual(dockBounds(compact, compactArea, edge));
  }
});
