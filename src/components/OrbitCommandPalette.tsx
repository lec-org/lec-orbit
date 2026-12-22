import { useEffect } from 'react';
import {
  CommandPalette, CommandInput, CommandList, CommandGroup, CommandGroupLabel, CommandItem, CommandEmpty,
} from '@lec-space/ui/command-palette';
import { getOrbitClient } from '@/services/orbitClient';
import { notifyToast } from '@/services/orbitToast';
import { useSessionStore } from '@/stores/useOrbitStore';
import { getOrbitCommands } from './orbitCommands';

interface OrbitCommandPaletteProps {
  /** 侧栏由主壳持久化，命令面板复用同一切换入口。 */
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
}

/** 主渲染窗口处理 DOM 快捷键；原生子视图通过 preload 请求同一个受控面板。 */
export function OrbitCommandPalette({ sidebarCollapsed, toggleSidebar }: OrbitCommandPaletteProps) {
  const open = useSessionStore((s) => s.commandPaletteOpen);
  const setOpen = useSessionStore((s) => s.setCommandPaletteOpen);
  const auth = useSessionStore((s) => s.auth);
  const recents = useSessionStore((s) => s.docRecents);

  useEffect(() => {
    const orbit = getOrbitClient();
    const onKeyDown = (event: KeyboardEvent) => {
      const modifier = orbit.platform === 'darwin' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!modifier || event.altKey || event.shiftKey || event.repeat || event.isComposing ||
          event.defaultPrevented || event.key.toLowerCase() !== 'k') return;
      const state = useSessionStore.getState();
      if (!state.ready || state.loginModalOpen || state.uiProviderOverlayCount > 0) return;
      event.preventDefault();
      setOpen(!state.commandPaletteOpen);
    };
    const unsubscribe = orbit.system.onCommandPaletteRequested(() => {
      const state = useSessionStore.getState();
      if (state.ready && !state.loginModalOpen && !state.uiProviderOverlayCount) setOpen(!state.commandPaletteOpen);
    });
    window.addEventListener('keydown', onKeyDown);
    return () => {
      unsubscribe();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [setOpen]);

  const groups = getOrbitCommands(auth, recents, sidebarCollapsed, toggleSidebar);
  return (
    <CommandPalette open={open} onOpenChange={setOpen} shortcut={false} label="快捷命令">
      <CommandInput aria-label="搜索页面、最近文档或快捷动作" placeholder="搜索页面、最近文档或快捷动作…" />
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
