import type { FloatingPoint, FloatingRect } from '../windows/floatingBallGeometry';

export const DESKTOP_PET_STAGE_HEIGHT = 340;

export function computePetStageBounds(area: FloatingRect): FloatingRect {
  return { x: area.x, y: area.y + area.height - DESKTOP_PET_STAGE_HEIGHT, width: area.width, height: DESKTOP_PET_STAGE_HEIGHT };
}

export function resolvePetStageDisplay(
  point: FloatingPoint | undefined,
  displays: readonly { bounds: FloatingRect; workArea: FloatingRect }[],
  primaryWorkArea: FloatingRect,
): FloatingRect {
  if (!point) return primaryWorkArea;
  return displays.find(({ bounds: b }) =>
    point.x >= b.x && point.x < b.x + b.width && point.y >= b.y && point.y < b.y + b.height,
  )?.workArea ?? primaryWorkArea;
}

export function clampPetAnchorX(ratio: number): number {
  return Math.max(0.05, Math.min(0.95, ratio));
}
