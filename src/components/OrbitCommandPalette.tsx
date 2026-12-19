import { useEffect } from 'react';
import {
  CommandPalette, CommandInput, CommandList, CommandGroup, CommandGroupLabel, CommandItem, CommandEmpty,
} from '@lec-space/ui/command-palette';
import { getOrbitClient } from '@/services/orbitClient';
import { notifyToast } from '@/services/orbitToast';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { getOrbitCommands, runGlobalShortcut } from './orbitCommands';

interface OrbitCommandPaletteProps {
  /** 侧栏由主壳持久化，命令面板复用同一切换入口。 */
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
}

/** 主渲染窗口处理 DOM 快捷键；原生子视图通过 preload 请求同一个受控面板。 */
export function OrbitCommandPalette({ sidebarCollapsed, toggleSidebar }: OrbitCommandPaletteProps) {
  const open = useOrbitStore((s) => s.commandPaletteOpen);
  const setOpen = useOrbitStore((s) => s.setCommandPaletteOpen);
  const auth = useOrbitStore((s) => s.auth);
  const recents = useOrbitStore((s) => s.docRecents);

  useEffect(() => {
    // 恢复登录可能慢于工作台初始化。仅启动时等待登录浮层退出，普通弹窗内的按键不延后执行。
    function subscribeWhenReady() {
      const state = useOrbitStore.getState();
      if (!state.ready || state.auth.restoreStatus === 'restoring' ||
          (state.auth.authenticated && state.uiProviderOverlayCount > 0)) return;
      unsubscribe();
      unsubscribe = getOrbitClient().system.onGlobalShortcut(runGlobalShortcut);
    }
    let unsubscribe = useOrbitStore.subscribe(subscribeWhenReady);
    subscribeWhenReady();
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    const orbit = getOrbitClient();
    const onKeyDown = (event: KeyboardEvent) => {
      const modifier = orbit.platform === 'darwin' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!modifier || event.altKey || event.shiftKey || event.repeat || event.isComposing ||
          event.defaultPrevented || event.key.toLowerCase() !== 'k') return;
      const state = useOrbitStore.getState();
      if (!state.ready || state.loginModalOpen || state.uiProviderOverlayCount > 0) return;
      event.preventDefault();
      setOpen(!state.commandPaletteOpen);
    };
    const unsubscribe = orbit.system.onCommandPaletteRequested(() => {
      if (useOrbitStore.getState().ready) setOpen(true);
    });
    window.addEventListener('keydown', onKeyDown);
    return () => {
      unsubscribe();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [setOpen]);

  const groups = getOrbitCommands(auth, recents, sidebarCollapsed, toggleSidebar);
  return (
    <CommandPalette open={open} onOpenChange={setOpen} shortcut={false} label="工作台命令面板">
      <CommandInput aria-label="搜索命令或文档" placeholder="搜索页面、最近文档或快捷动作…" />
      <CommandList>
        {groups.filter((group) => group.items.length > 0).map(({ label, items }) => (
          <CommandGroup key={label}>
            <CommandGroupLabel>{label}</CommandGroupLabel>
            {items.map((item) => (
              <CommandItem key={item.id} value={item.id} label={item.label} keywords={item.keywords}
                onSelect={() => {
                  Promise.resolve(item.run()).catch((error: unknown) => notifyToast({
                    tone: 'error', title: '无法执行命令', description: error instanceof Error ? error.message : undefined,
                  }));
                }}>{item.label}</CommandItem>
            ))}
          </CommandGroup>
        ))}
        <CommandEmpty />
      </CommandList>
    </CommandPalette>
  );
}
