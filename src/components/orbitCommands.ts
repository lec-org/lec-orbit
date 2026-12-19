import { canAccessAdminWorkspace } from '@shared/permissions';
import { OrbitNavKey } from '../shared/business-enums';
import type { AuthState, DocRecentItem, ThemePreference } from '@shared/ipc';
import type { GlobalShortcutAction } from '@shared/shortcuts';
import { getOrbitClient } from '@/services/orbitClient';
import { useOrbitStore, type OrbitNavTab } from '@/stores/useOrbitStore';

interface OrbitCommand {
  /** 稳定的命令标识与供搜索、读屏展示的名称。 */
  id: string;
  label: string;
  keywords?: string[];
  run: () => void | Promise<void>;
}

const pages: readonly [OrbitNavTab, string, 'public' | 'member' | 'admin'][] = [
  [OrbitNavKey.PunchToday, '今日专注', 'public'], [OrbitNavKey.Schedule, '日程课表', 'public'],
  [OrbitNavKey.PunchGrowth, '成长记录', 'member'], [OrbitNavKey.PunchCards, '卡牌工坊', 'member'],
  [OrbitNavKey.PunchStudio, '工作室', 'member'], [OrbitNavKey.Blogs, '成员博客', 'member'],
  [OrbitNavKey.Doc, '团队文档', 'member'], [OrbitNavKey.Hub, '工坊', 'public'], [OrbitNavKey.Inbox, '通知中心', 'public'],
  [OrbitNavKey.Products, '应用导航', 'public'], [OrbitNavKey.Settings, '设置', 'public'], [OrbitNavKey.CaptainAdmin, '管理中心', 'admin'],
];

const themes: readonly [ThemePreference, string][] = [
  ['light', '切换为浅色'], ['dark', '切换为深色'], ['system', '主题跟随系统'],
];

const shortcutPages = {
  openToday: OrbitNavKey.PunchToday,
  openSchedule: OrbitNavKey.Schedule,
  openDoc: OrbitNavKey.Doc,
  openInbox: OrbitNavKey.Inbox,
  openSettings: OrbitNavKey.Settings,
} as const;

/** 全局快捷键只打开页面，不代替用户执行签到等业务操作，也不打断已打开的对话框。 */
export function runGlobalShortcut(action: GlobalShortcutAction): void {
  const state = useOrbitStore.getState();
  if (!state.ready || state.loginModalOpen || state.commandPaletteOpen || state.activeOverlayCount || state.uiProviderOverlayCount) return;
  if (action === 'toggleMainWindow') return;
  if (action === 'openCommandPalette') return state.setCommandPaletteOpen(true);
  const page = shortcutPages[action];
  if (page === OrbitNavKey.Doc && !state.auth.authenticated) return state.setLoginModalOpen(true);
  state.setActiveTab(page);
}

/** 同一次渲染使用当前身份筛选导航和访问记录；执行时沿用工作台已有的 IPC 与配置入口。 */
export function getOrbitCommands(auth: AuthState, recents: DocRecentItem[], collapsed: boolean, toggleSidebar: () => void):
    { label: string; items: OrbitCommand[] }[] {
  const state = useOrbitStore.getState();
  return [
    { label: '页面导航', items: pages
      .filter(([, , access]) => access === 'public' || (auth.authenticated && (access === 'member' || canAccessAdminWorkspace(auth))))
      .map(([tab, label]) => ({ id: tab, label, run: () => state.setActiveTab(tab) })) },
    { label: '最近文档', items: auth.authenticated ? recents.map(({ url, title }) => ({
      id: `recent:${url}`, label: title || url, keywords: [url],
      run: () => {
        state.setActiveTab(OrbitNavKey.Doc);
        return getOrbitClient().doc.navigate(url);
      },
    })) : [] },
    { label: '快捷动作', items: [
      ...themes.map(([theme, label]) => ({ id: `theme:${theme}`, label, run: () => state.updateConfig({ theme }) })),
      { id: 'sidebar', label: collapsed ? '展开侧边栏' : '收起侧边栏', run: toggleSidebar },
      { id: 'open-settings', label: '打开设置', run: () => state.setActiveTab(OrbitNavKey.Settings) },
      ...(!auth.authenticated ? [{ id: 'login', label: '登录 LecSSO', run: () => state.setLoginModalOpen(true) }] : []),
    ] },
  ];
}
