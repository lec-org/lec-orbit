"use client";

import {
  forwardRef,
  memo,
  useEffect,
  useImperativeHandle,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";

/** 火焰色彩渲染模式：auto 自动按背景亮度判断、glow 暗底发光、ink 亮底墨迹。 */
import { GlyphEmberHandle, GlyphEmberProps, Settings, Controller, DEFAULT_CHARSET, DEFAULT_FONT, subscribeToMotion, readMotion, resolveBackgroundColor } from './glyphEmberMath';
import { createEmber } from './glyphEmberController';
export type { GlyphEmberMode, GlyphEmberHandle, GlyphEmberProps } from './glyphEmberMath';

const GlyphEmber = memo(forwardRef<GlyphEmberHandle, GlyphEmberProps>(function GlyphEmber(
  {
    colors = ["#7B3DFF", "#FF7AD9"],
    backgroundColor = "#0A0A0A",
    mode = "auto",
    charset = DEFAULT_CHARSET,
    fontFamily = DEFAULT_FONT,
    glyphSize = 11,
    spacing = 1,
    height = 0.45,
    fuel = 1,
    turbulence = 0.6,
    wind = 0.15,
    flicker = 0.5,
    sparks = 0.5,
    smoke = 0.35,
    pulse = 0,
    speed = 1,
    glow = 0.35,
    intensity = 1,
    interactive = true,
    snuff = true,
    snuffRadius = 70,
    snuffStrength = 0.8,
    clickStoke = true,
    stokeStrength = 1,
    paused = false,
    quality = 1,
    className,
    style,
    children,
  },
  ref,
) {
  const rootRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<Controller | null>(null);
  const reduced = useSyncExternalStore(subscribeToMotion, readMotion, () => false);
  const settingsRef = useRef<Settings>({
    colors,
    rawBackgroundColor: backgroundColor,
    backgroundColor,
    mode,
    charset,
    fontFamily,
    glyphSize,
    spacing,
    height,
    fuel,
    turbulence,
    wind,
    flicker,
    sparks,
    smoke,
    pulse,
    speed,
    glow,
    intensity,
    interactive,
    snuff,
    snuffRadius,
    snuffStrength,
    clickStoke,
    stokeStrength,
    paused,
    quality,
    reduced,
  });

  const colorPrimary = colors[0];
  const colorSecondary = colors[1];

  useEffect(() => {
    settingsRef.current = {
      colors: [colorPrimary, colorSecondary],
      rawBackgroundColor: backgroundColor,
      // 主题切换时解析一次 CSS 变量，并由 MutationObserver 在父组件更新 data-theme 后立即重同步。
      backgroundColor: resolveBackgroundColor(rootRef.current, backgroundColor),
      mode,
      charset,
      fontFamily,
      glyphSize,
      spacing,
      height,
      fuel,
      turbulence,
      wind,
      flicker,
      sparks,
      smoke,
      pulse,
      speed,
      glow,
      intensity,
      interactive,
      snuff,
      snuffRadius,
      snuffStrength,
      clickStoke,
      stokeStrength,
      paused,
      quality,
      reduced,
    };
    controllerRef.current?.sync();
  }, [
    colorPrimary,
    colorSecondary,
    backgroundColor,
    mode,
    charset,
    fontFamily,
    glyphSize,
    spacing,
    height,
    fuel,
    turbulence,
    wind,
    flicker,
    sparks,
    smoke,
    pulse,
    speed,
    glow,
    intensity,
    interactive,
    snuff,
    snuffRadius,
    snuffStrength,
    clickStoke,
    stokeStrength,
    paused,
    quality,
    reduced,
  ]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const controller = createEmber(root, settingsRef);
    if (!controller) return;
    controllerRef.current = controller;
    return () => {
      controller.destroy();
      controllerRef.current = null;
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      stoke: (x = 0.5) => controllerRef.current?.stoke(x),
    }),
    [],
  );

  return (
    <div
      ref={rootRef}
      className={["glyph-ember", className].filter(Boolean).join(" ")}
      style={{ backgroundColor, ...style }}
    >
      {children && <div className="glyph-ember__content">{children}</div>}
    </div>
  );
}));

GlyphEmber.displayName = "GlyphEmber";

export { GlyphEmber };
export default GlyphEmber;
