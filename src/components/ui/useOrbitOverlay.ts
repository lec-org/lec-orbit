import { useLayoutEffect } from 'react';
import { useSessionStore } from '@/stores/useOrbitStore';

/** 登记一次遮挡并返回对应的释放函数，允许指针取消和组件卸载走同一清理路径。 */
function acquireOverlay() {
  const { pushOverlay, popOverlay } = useSessionStore.getState();
  pushOverlay();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    popOverlay();
  };
}

/** 轻浮层按开关登记；需要在指针事件内同步隐藏原生视图的拖拽可手动获取并释放遮挡。 */
export function useOrbitOverlay(open = true) {
  useLayoutEffect(() => {
    if (open) return acquireOverlay();
  }, [open]);
  return acquireOverlay;
}
