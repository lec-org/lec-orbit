/**
 * 通用 OverlaySurface 悬浮窗抽象：
 * - 从扩展描述符读取 window/surface 配置；
 * - 几何、拖拽、贴边/内缩、点击穿透与多屏变化全部委托现有 overlay.ts / overlayGeometry.ts。
 */
import type { WebContentsView } from 'electron';
import type { ExtensionDescriptor } from '../../src/shared/extension';
import { createOverlay } from './overlay';

export interface OverlaySurfaceConfig {
  readonly surface: 'overlay';
  readonly width: number;
  readonly height: number;
}

export interface OverlaySurface {
  readonly win: ReturnType<typeof createOverlay>['win'];
  readonly dispatch: ReturnType<typeof createOverlay>['dispatch'];
}

export type OverlaySurfaceFactory = (
  descriptor: ExtensionDescriptor,
  view: WebContentsView,
) => OverlaySurface;

export function resolveOverlaySurfaceConfig(
  descriptor: ExtensionDescriptor,
): OverlaySurfaceConfig | undefined {
  if (!descriptor.surfaces.includes('overlay')) return undefined;
  if (!descriptor.scopes.includes('window.overlay')) return undefined;
  return {
    surface: 'overlay',
    width: descriptor.manifest.window.width,
    height: descriptor.manifest.window.height,
  };
}

export function createOverlaySurface(
  descriptor: ExtensionDescriptor,
  view: WebContentsView,
): OverlaySurface {
  const config = resolveOverlaySurfaceConfig(descriptor);
  if (!config) throw new Error('扩展未声明悬浮承载面');
  return createOverlay(view, config.width, config.height);
}
