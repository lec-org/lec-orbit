import { OrbitNavKey, WorkspaceDisplayMode } from '../../shared/business-enums';
import { useOrbitOverlay } from '@/components/ui';
/**
 * Orbit 主窗口右侧伴随栏宿主（sidepanel）：
 * - 贴合在软件最右侧占一小块区域（默认 400px，支持左边缘拖拽 320~640px 自由缩放）
 * - 不打断主窗口当前页面（可一边看打卡/周报/LecDoc，一边在右侧运行小程序）
 * - 支持一键无损切换至「主区全幅」或「独立窗口」（底层复用同一 WebContentsView，零刷新）
 */
import { IconButton } from '@lec-space/ui/plain-button';
import { Tag } from '@lec-space/ui/tag';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type JSX,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Bug,
  ExternalLink,
  Maximize2,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { engineDisplayLabel, type RunningMiniAppState } from '@shared/miniapp';
import { getOrbitClient, isDesktopRuntime } from '@/services/orbitClient';
import { useSessionStore } from '@/stores/useOrbitStore';
import styles from './MiniAppSidepanelHost.module.css';

interface Props {
  app: RunningMiniAppState;
}

export function MiniAppSidepanelHost({ app }: Props): JSX.Element {
  const setActiveTab = useSessionStore((s) => s.setActiveTab);
  const clampSidepanelWidth = (raw: number) => {
    const sidebarRaw = parseInt(
      getComputedStyle(document.documentElement).getPropertyValue('--orbit-sidebar-width') || '214',
      10,
    );
    const sidebarW = Number.isFinite(sidebarRaw) ? sidebarRaw : 214;
    const maxAllowed = Math.max(320, Math.min(640, window.innerWidth - sidebarW - 360 - 24));
    return Math.min(maxAllowed, Math.max(320, raw));
  };

  const [width, setWidth] = useState<number>(() =>
    clampSidepanelWidth(app.sidepanelWidth || 400),
  );
  const [dragging, setDragging] = useState(false);
  const draggingRef = useRef(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  const widthRef = useRef(width);
  widthRef.current = width;
  const lastBoundsRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    setWidth(clampSidepanelWidth(app.sidepanelWidth || 400));
  }, [app.appId, app.sidepanelWidth]);

  // 窗口缩放到 960px 或侧栏展开/变宽时自动夹紧伴随栏宽度，确保主区始终 >= 360px
  useEffect(() => {
    const syncClamp = () => {
      setWidth((prev) => {
        const clamped = clampSidepanelWidth(prev);
        return clamped === prev ? prev : clamped;
      });
    };
    window.addEventListener('resize', syncClamp);
    window.addEventListener('orbit:sidebar-width-change', syncClamp);
    return () => {
      window.removeEventListener('resize', syncClamp);
      window.removeEventListener('orbit:sidebar-width-change', syncClamp);
    };
  }, []);

  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--orbit-sidepanel-offset', `${width}px`);
    return () => {
      document.documentElement.style.removeProperty('--orbit-sidepanel-offset');
    };
  }, [width]);

  useEffect(() => {
    const orbit = getOrbitClient();
    const syncBounds = (persistWidth?: number) => {
      const el = viewportRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const next = {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.max(0, Math.round(rect.width)),
        height: Math.max(0, Math.round(rect.height)),
      };
      const prev = lastBoundsRef.current;
      if (
        persistWidth === undefined &&
        prev &&
        prev.x === next.x &&
        prev.y === next.y &&
        prev.width === next.width &&
        prev.height === next.height
      ) {
        return;
      }
      lastBoundsRef.current = next;
      void orbit.hub.setSidepanelBounds(next, persistWidth);
    };

    syncBounds();
    // 拖拽缩放伴随栏期间原生视图已隐藏，跳过 ResizeObserver 的逐帧冗余 IPC，松手 finish(true) 再同步最终尺寸
    const observer = new ResizeObserver(() => {
      if (!draggingRef.current) syncBounds();
    });
    if (viewportRef.current) observer.observe(viewportRef.current);
    const onResize = () => {
      if (!draggingRef.current) syncBounds();
    };
    window.addEventListener('resize', onResize);

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', onResize);
      lastBoundsRef.current = null;
      void orbit.hub.setSidepanelBounds({ x: 0, y: 0, width: 0, height: 0 });
    };
  }, [app.appId]);


  // 组件卸载时兜底收口正在进行的拖拽，绝不泄漏 activeOverlayCount / cursor / userSelect
  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
      activeDragCleanupRef.current = null;
    };
  }, []);

  const acquireDragOverlay = useOrbitOverlay(false);
  const handleResizeStart = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    activeDragCleanupRef.current?.();

    const handleEl = e.currentTarget;
    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startW = widthRef.current;
    handleEl.setPointerCapture?.(pointerId);
    draggingRef.current = true;
    setDragging(true);
    // 拖拽期间临时隐藏原生 WebContentsView，避免鼠标进入子视图上方松手后丢失事件锁死拖拽态
    const releaseDragOverlay = acquireDragOverlay();
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    let finished = false;
    const finish = ({ persist, unmounting }: { persist: boolean; unmounting: boolean }) => {
      if (finished) return;
      finished = true;
      activeDragCleanupRef.current = null;
      try {
        if (handleEl.hasPointerCapture?.(pointerId)) {
          handleEl.releasePointerCapture(pointerId);
        }
      } catch {
        // 忽略已卸载元素异常
      }
      draggingRef.current = false;
      setDragging(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onCancel);
      handleEl.removeEventListener('lostpointercapture', onCancel);
      // 除组件卸载外（含 onUp 与 blur/pointercancel/lostpointercapture），均先同步最新 bounds 再恢复原生视图，彻底杜绝外壳与 WebContentsView 错位
      if (!unmounting) {
        const el = viewportRef.current;
        if (el) {
          const rect = el.getBoundingClientRect();
          const next = {
            x: Math.round(rect.left),
            y: Math.round(rect.top),
            width: Math.max(0, Math.round(rect.width)),
            height: Math.max(0, Math.round(rect.height)),
          };
          lastBoundsRef.current = next;
          void getOrbitClient().hub.setSidepanelBounds(
            next,
            persist ? Math.round(widthRef.current) : undefined,
          );
        }
      }
      releaseDragOverlay();
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const next = clampSidepanelWidth(startW + (startX - ev.clientX));
      setWidth(next);
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      finish({ persist: true, unmounting: false });
    };
    const onCancel = () => finish({ persist: false, unmounting: false });

    activeDragCleanupRef.current = () => finish({ persist: false, unmounting: true });
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onCancel);
    handleEl.addEventListener('lostpointercapture', onCancel);
  };

  const canWorkspace = app.supportedModes.includes(WorkspaceDisplayMode.Workspace);
  const canStandalone = app.supportedModes.includes(WorkspaceDisplayMode.Standalone);

  const resolveMiniAppSidepanelHost = () => {
    if (app.error) {
      return app.error;
    }
    if (app.overlayHidden) {
      return '应用已暂时隐藏';
    }
    return '请在 Orbit 桌面端打开作品';
  };
  return (
    <aside
      className={`${styles.panel} ${dragging ? styles.panelDragging : ''}`}
      style={{ width }}
      aria-label={`右侧伴随栏：${app.name}`}
    >
      <div
        className={styles.resizeHandle}
        onPointerDown={handleResizeStart}
        title="拖拽调整右侧栏宽度"
      />

      <header className={styles.header}>
        <div className={styles.titleGroup}>
          <span className={styles.title} title={app.name}>
            {app.name}
          </span>
          <Tag size="sm">{engineDisplayLabel(app.engine)}</Tag>
          {app.crossOriginIsolated && (
            <span className={styles.isoChip} title="已启用 COOP/COEP 跨源隔离（SharedArrayBuffer 可用）">
              <ShieldCheck size={11} />
            </span>
          )}
        </div>

        <div className={styles.actions}>
          <IconButton size="xs"
            type="button"
            className={styles.iconBtn}
            aria-label="刷新应用" title="刷新应用"
            onClick={() => void getOrbitClient().hub.reload(app.appId)}
          >
            <RefreshCw size={13} />
          </IconButton>
          {canWorkspace && (
            <IconButton size="xs"
              type="button"
              className={styles.iconBtn}
              aria-label="在主区全幅展开（不刷新）" title="在主区全幅展开（不刷新）"
              onClick={() => {
                setActiveTab(OrbitNavKey.Hub);
                void getOrbitClient().hub.switchMode(app.appId, WorkspaceDisplayMode.Workspace);
              }}
            >
              <Maximize2 size={13} />
            </IconButton>
          )}
          {canStandalone && (
            <IconButton size="xs"
              type="button"
              className={styles.iconBtn}
              aria-label="弹出为独立窗口（不刷新）" title="弹出为独立窗口（不刷新）"
              onClick={() => void getOrbitClient().hub.switchMode(app.appId, WorkspaceDisplayMode.Standalone)}
            >
              <ExternalLink size={13} />
            </IconButton>
          )}
          <IconButton size="xs"
            type="button"
            className={styles.iconBtn}
            aria-label="打开开发者调试台 (DevTools)" title="打开开发者调试台 (DevTools)"
            onClick={() => void getOrbitClient().hub.openDevTools(app.appId)}
          >
            <Bug size={13} />
          </IconButton>
          <IconButton size="xs"
            type="button"
            className={`${styles.iconBtn} ${styles.closeBtn}`}
            aria-label="关闭右侧应用" title="关闭右侧应用"
            onClick={() => void getOrbitClient().hub.close(app.appId)}
          >
            <X size={14} />
          </IconButton>
        </div>
      </header>

      <div ref={viewportRef} className={styles.viewport}>
        {(!isDesktopRuntime() || app.overlayHidden || app.error) && (
          <div className={styles.placeholder}>
            <p className={styles.placeholderTitle}>
              {resolveMiniAppSidepanelHost()}
            </p>
            <p className={styles.placeholderSub}>
              {app.overlayHidden ? '关闭弹窗后自动恢复原界面与状态' : `${app.name} · v${app.version}`}
            </p>
          </div>
        )}
      </div>
    </aside>
  );
}
