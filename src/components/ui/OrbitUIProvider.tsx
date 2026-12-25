import { useEffect, type ReactNode } from 'react';
import { UIProvider, type ColorScheme } from '@lec-space/ui/provider';
import { GlassToastRegion } from '@lec-space/ui/glass-toast';
import { useSessionStore } from '@/stores/useOrbitStore';

export interface OrbitUIProviderProps {
  children: ReactNode;
  /** 当前窗口读取的 Orbit 主题，文档属性仍由 App 同步。 */
  colorScheme: ColorScheme;
  /** 仅主工作台可向主进程登记原生视图遮挡。 */
  syncNativeOverlay?: boolean;
  /** 主工作台和 SSO 授权窗各自展示本窗口的操作通知。 */
  withToastRegion?: boolean;
}

/** 四类渲染窗口共用的主题、模态计数与通知入口。 */
export function OrbitUIProvider({
  children, colorScheme, syncNativeOverlay = false, withToastRegion = false,
}: OrbitUIProviderProps) {
  const setCount = useSessionStore((state) => state.setUiProviderOverlayCount);
  useEffect(() => {
    if (syncNativeOverlay) return () => setCount(0);
  }, [syncNativeOverlay, setCount]);

  return (
    <UIProvider locale="zh-CN" colorScheme={colorScheme} syncDocumentTheme={false}
      onOverlayChange={syncNativeOverlay ? setCount : undefined}>
      {children}
      {withToastRegion && (
        <GlassToastRegion blur={5} tint={0.76} side="top" align="end" maxVisible={3} className="orbit-toast-region" aria-label="通知" />
      )}
    </UIProvider>
  );
}
