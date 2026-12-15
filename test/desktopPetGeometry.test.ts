import { expect, test } from 'bun:test';
import { clampPetAnchorX, computePetStageBounds, resolvePetStageDisplay } from '../electron/pet/desktopPetGeometry';

const primary = { x: 0, y: 0, width: 1920, height: 1040 };
const left = { x: -1280, y: -120, width: 1280, height: 960 };

test('stage follows the work area floor in DIP', () => {
  expect(computePetStageBounds(left)).toEqual({ x: -1280, y: 500, width: 1280, height: 340 });
  expect(computePetStageBounds(primary)).toEqual({ ...primary, y: 700, height: 340 });
});

test('display bounds include taskbar and exclude right edge', () => {
  const displays = [{ bounds: { ...left, height: 1000 }, workArea: left }];
  expect(resolvePetStageDisplay({ x: -1, y: 850 }, displays, primary)).toEqual(left);
  for (const point of [undefined, { x: 0, y: 0 }, { x: -1300, y: 0 }]) {
    expect(resolvePetStageDisplay(point, displays, primary)).toEqual(primary);
  }
});

test('anchor stays inside stage', () => {
  expect([-1, 0.4, 2].map(clampPetAnchorX)).toEqual([0.05, 0.4, 0.95]);
});
