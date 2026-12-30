import { test, expect } from 'bun:test';
import { dockBounds, overlayCommand } from '../electron/miniapp/overlayGeometry';
import { setupDom } from './helpers/queryDom';

const area = { x: -1200, y: -300, width: 1200, height: 900 };
const compact = { x: -450, y: 150, width: 80, height: 80 };

test('older hosts keep manual docking and compact mode without hiding the handle', async () => {
  setupDom();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: window.localStorage });
  document.body.innerHTML = '<button id="drag"></button><button id="dock"></button><button id="refresh"></button><span id="elapsed"></span><output id="status"></output>';
  const sizes: number[][] = [];
  Object.defineProperty(window, 'orbitSDK', { value: {
    overlay: { snapToEdge: async () => 'left', resize: async (...size: number[]) => sizes.push(size) },
    env: { getTheme: async () => 'auto', onThemeChange: () => () => {} },
  } });
  localStorage.setItem('dock.autoHide', 'true');
  const { compact } = await import('../example-extensions/overlay.js');
  const { installDock } = await import('../example-extensions/floating-ball/dock.js');
  compact(document.querySelector('#elapsed'));
  installDock();
  const checkbox = document.querySelector<HTMLInputElement>('.dock-options input')!;
  expect(checkbox.disabled).toBe(true);
  expect(checkbox.checked).toBe(false);
  document.getElementById('dock')!.click();
  await Promise.resolve();
  expect(document.body.dataset.edge).toBe('left');
  const toggle = document.getElementById('toggle')!;
  toggle.click();
  await Promise.resolve();
  toggle.blur();
  document.body.dispatchEvent(new Event('pointerleave'));
  await Bun.sleep(500);
  expect(document.body.classList.contains('tucked')).toBe(false);
  toggle.click();
  await Promise.resolve();
  expect(sizes).toEqual([[80, 80], [296, 300]]);
  expect(localStorage.getItem('dock.autoHide')).toBe('true');
  window.dispatchEvent(new Event('pagehide'));
  localStorage.removeItem('dock.autoHide');
});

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
