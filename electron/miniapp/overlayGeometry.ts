import { z } from 'zod';
import type { Rectangle } from 'electron';

const size = z.number().int().min(48).max(640);
export const overlayCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('startDrag') }),
  z.object({ action: z.literal('endDrag') }),
  z.object({ action: z.literal('snapToEdge') }),
  z.object({ action: z.literal('setClickThrough'), ignore: z.boolean() }),
  z.object({ action: z.literal('resize'), width: size, height: size }),
]);

export function fitOverlay(bounds: Rectangle, area: Rectangle, snap = false) {
  const width = Math.min(area.width, bounds.width);
  const height = Math.min(area.height, bounds.height);
  const right = area.x + area.width - width;
  const bottom = area.y + area.height - height;
  let x = Math.max(area.x, Math.min(right, bounds.x));
  let y = Math.max(area.y, Math.min(bottom, bounds.y));
  const distances = [x - area.x, right - x, y - area.y, bottom - y];
  const edge = (['left', 'right', 'top', 'bottom'] as const)[distances.indexOf(Math.min(...distances))];
  if (snap) {
    if (edge === 'left') x = area.x;
    if (edge === 'right') x = right;
    if (edge === 'top') y = area.y;
    if (edge === 'bottom') y = bottom;
  }
  return { bounds: { x, y, width, height }, edge };
}
