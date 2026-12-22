import { useEffect, useRef, type JSX, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import styles from './PunchStudio.module.css';

/** 成员名片底部社交与博客标签横向滚动容器（支持触控板横滑、Shift+滚轮、滚条拖拽及左键拖动横滚，拖动时不误触打开名片弹窗）。 */
export function MemberSocialStrip({ children }: { children: ReactNode }): JSX.Element {
  const stripRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startScrollLeft: number;
    dragging: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const cleanupListenersRef = useRef<(() => void) | null>(null);

  const finishDrag = (pointerId?: number) => {
    const state = dragRef.current;
    if (!state) return;
    if (pointerId !== undefined && state.pointerId !== pointerId) return;
    const el = stripRef.current;
    const wasDragging = state.dragging;
    const capturedPointerId = state.pointerId;
    dragRef.current = null;
    cleanupListenersRef.current?.();
    cleanupListenersRef.current = null;
    if (wasDragging) {
      if (el) {
        try {
          if (el.hasPointerCapture(capturedPointerId)) {
            el.releasePointerCapture(capturedPointerId);
          }
        } catch {
          // 忽略已释放的指针捕获
        }
      }
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    }
  };

  useEffect(() => {
    return () => {
      cleanupListenersRef.current?.();
      cleanupListenersRef.current = null;
      dragRef.current = null;
      suppressClickRef.current = false;
    };
  }, []);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const el = stripRef.current;
    if (!el || el.scrollWidth <= el.clientWidth + 1) return;
    // 若点击落在原生滚动条轨道/滑块区域，交由浏览器原生拖动，避免反向抢占
    const rect = el.getBoundingClientRect();
    if (e.clientY - rect.top > el.clientHeight || e.clientX - rect.left > el.clientWidth) return;
    cleanupListenersRef.current?.();
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startScrollLeft: el.scrollLeft,
      dragging: false,
    };
    const onWindowRelease = (ev: PointerEvent) => finishDrag(ev.pointerId);
    const onWindowBlur = () => finishDrag();
    window.addEventListener('pointerup', onWindowRelease, true);
    window.addEventListener('pointercancel', onWindowRelease, true);
    window.addEventListener('blur', onWindowBlur);
    cleanupListenersRef.current = () => {
      window.removeEventListener('pointerup', onWindowRelease, true);
      window.removeEventListener('pointercancel', onWindowRelease, true);
      window.removeEventListener('blur', onWindowBlur);
    };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const state = dragRef.current;
    const el = stripRef.current;
    if (!state || !el || state.pointerId !== e.pointerId) return;
    // 若鼠标已在标签栏或窗口外松开左键，立即清理残留拖动状态，避免回移误触发横滚或吞掉点击
    if ((e.buttons & 1) === 0) {
      finishDrag(e.pointerId);
      return;
    }
    const dx = e.clientX - state.startX;
    if (!state.dragging && Math.abs(dx) > 4) {
      state.dragging = true;
      suppressClickRef.current = true;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // 忽略无法捕获指针的场景
      }
    }
    if (state.dragging) {
      el.scrollLeft = state.startScrollLeft - dx;
    }
  };

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    finishDrag(e.pointerId);
  };

  return (
    <div
      ref={stripRef}
      className={styles.memberSocialPills}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onClickCapture={(e) => {
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onClick={(e) => {
        const el = stripRef.current;
        if (e.target === el && el && el.scrollWidth > el.clientWidth + 1) {
          e.stopPropagation();
        }
      }}
    >
      {children}
    </div>
  );
}
