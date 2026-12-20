import { test, expect } from 'bun:test';
import { dockBounds, overlayCommand } from '../electron/miniapp/overlayGeometry';

const area = { x: -1200, y: -300, width: 1200, height: 900 };
const compact = { x: -450, y: 150, width: 80, height: 80 };

test('tucked native window exposes just a 24 DIP handle and restores its original edge', () => {
  for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
    const normal = dockBounds(compact, area, edge);
    const handle = dockBounds(compact, area, edge, true);
    expect(handle.width * handle.height).toBe(24 * 80);
    expect(dockBounds({ ...compact, x: handle.x, y: handle.y }, area, edge)).toEqual(normal);
    if (edge === 'left') expect(handle.x).toBe(area.x);
    if (edge === 'top') expect(handle.y).toBe(area.y);
    if (edge === 'right') expect(handle.x + handle.width).toBe(0);
    if (edge === 'bottom') expect(handle.y + handle.height).toBe(600);
  }
});

test('dock survives size and display changes without overflowing the work area', () => {
  const tiny = { x: 100, y: 200, width: 20, height: 25 };
  expect(dockBounds(compact, tiny, 'right', true)).toEqual(tiny);
  expect(dockBounds(compact, area)).toEqual(compact);
  expect(overlayCommand.safeParse({ action: 'setTucked', tucked: 'false' }).success).toBe(false);
  expect(overlayCommand.safeParse({ action: 'setTucked', tucked: true }).success).toBe(true);
});
