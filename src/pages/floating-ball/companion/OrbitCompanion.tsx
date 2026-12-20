/**
 * OrbitCompanion 精灵 SVG 组件：
 * - 渲染与外环同心的纯色球体本体与 48 点有机双眼轮廓；
 * - 直接订阅主进程全局光标偏移事件驱动引擎，全程零 React 重渲染，在 active 为 true 时驱动弹性眨眼、
 *   单眼眨、视线跟随与偶发小表情。
 */
import { useEffect, useRef, type JSX } from 'react';
import { getOrbitClient } from '@/services/orbitClient';
import { CompanionEngine, computeStaticIdleTransforms } from '../../../../official-apps/desktop-pet/animation/companionEngine';
import { COMPANION_EYE_KEYFRAMES, eyeLoopToPath } from '../../../../official-apps/desktop-pet/animation/eyeShapes';

/** OrbitCompanion 组件入参。 */
export interface OrbitCompanionProps {
  /** 是否处于可见的精灵常态（非极简、非 Hover、非提醒、非展开时为 true）。 */
  active: boolean;
}

const INITIAL_LEFT_PATH = eyeLoopToPath(COMPANION_EYE_KEYFRAMES.idle[0]);
const INITIAL_RIGHT_PATH = eyeLoopToPath(COMPANION_EYE_KEYFRAMES.idle[1]);
const INITIAL_TRANSFORMS = computeStaticIdleTransforms();

/** 渲染桌面打卡浮窗的精灵角色。 */
export function OrbitCompanion({ active }: OrbitCompanionProps): JSX.Element {
  const leftEyeRef = useRef<SVGPathElement | null>(null);
  const rightEyeRef = useRef<SVGPathElement | null>(null);
  const engineRef = useRef<CompanionEngine | null>(null);

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const engine = new CompanionEngine({
      reducedMotion: media.matches,
      onRender: ({ leftPath, rightPath, leftTransform, rightTransform }) => {
        if (leftPath !== null) {
          leftEyeRef.current?.setAttribute('d', leftPath);
        }
        if (rightPath !== null) {
          rightEyeRef.current?.setAttribute('d', rightPath);
        }
        leftEyeRef.current?.setAttribute('transform', leftTransform);
        rightEyeRef.current?.setAttribute('transform', rightTransform);
      },
    });
    engineRef.current = engine;

    const offGaze = getOrbitClient().floating.onCursorGaze((delta) => {
      engine.setCursorDelta(delta.dx, delta.dy);
    });

    const onMediaChange = (event: MediaQueryListEvent) => {
      engine.setReducedMotion(event.matches);
    };
    media.addEventListener('change', onMediaChange);
    return () => {
      offGaze();
      media.removeEventListener('change', onMediaChange);
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setActive(active);
  }, [active]);

  return (
    <svg viewBox="0 0 200 200" role="img" aria-label="Orbit Companion">
      <circle cx="100" cy="100" r="100" fill="var(--orb-body)" />
      <path
        ref={leftEyeRef}
        d={INITIAL_LEFT_PATH}
        transform={INITIAL_TRANSFORMS.leftTransform}
        fill="var(--orb-eye)"
      />
      <path
        ref={rightEyeRef}
        d={INITIAL_RIGHT_PATH}
        transform={INITIAL_TRANSFORMS.rightTransform}
        fill="var(--orb-eye)"
      />
    </svg>
  );
}
