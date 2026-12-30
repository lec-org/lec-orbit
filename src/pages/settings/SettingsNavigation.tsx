import { useEffect, useState, type ReactNode } from 'react';
import { Bell, Bot, Keyboard, Layers, Palette, ShieldCheck } from 'lucide-react';
import { activateSwitchOnEnter } from '@/components/ui/switchKeyboard';
import type { SettingsCategory } from '@/stores/useOrbitStore';
import styles from './Settings.module.css';

const categories = [
  { value: 'account', label: '账号与安全', detail: '头像、密码与绑定', icon: ShieldCheck },
  { value: 'appearance', label: '外观与桌面', detail: '主题、程序坞与启动', icon: Palette },
  { value: 'reminders', label: '悬浮球与提醒', detail: '样式、久坐与饮水', icon: Bell },
  { value: 'extensions', label: '扩展管理', detail: '已安装扩展的启停、权限与卸载', icon: Layers },
  { value: 'pet', label: '桌宠与推送 Bot', detail: '形象包、投喂与令牌', icon: Bot },
  { value: 'storage', label: '快捷键与存储', detail: '快捷键、缓存与更新', icon: Keyboard },
] as const;

export function SettingsNavigation({ value, onChange }: {
  value: SettingsCategory;
  onChange: (category: SettingsCategory) => void;
}) {
  return <div role="tablist" aria-label="设置分类" className={styles.categories}>
    {categories.map(({ value: id, label, detail, icon: Icon }, index) => (
      <button type="button" role="tab" key={id} id={`settings-tab-${id}`}
        className={styles.category} aria-label={label} title={detail}
        aria-controls={`settings-panel-${id}`} aria-selected={id === value} tabIndex={id === value ? 0 : -1}
        onClick={event => { event.currentTarget.focus(); onChange(id); }}
        onKeyDown={event => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          const count = categories.length;
          let next: number;
          switch (event.key) {
            case 'Home': next = 0; break;
            case 'End': next = count - 1; break;
            case 'ArrowLeft': next = (index + count - 1) % count; break;
            case 'ArrowRight': next = (index + 1) % count; break;
            default: return;
          }
          event.preventDefault();
          event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
          onChange(categories[next]!.value);
        }}>
        <Icon size={17} aria-hidden="true" />
        <span>{label}</span>
      </button>
    ))}
  </div>;
}

/** 首次打开才读取该组的数据；之后只隐藏面板，保留表单、滚动位置和在途操作。 */
export function SettingsPanel({ id, current, children }: {
  id: SettingsCategory;
  current: SettingsCategory;
  children: ReactNode;
}) {
  const active = current === id;
  const [visited, setVisited] = useState(active);
  useEffect(() => { if (active) setVisited(true); }, [active]);
  return <div role="tabpanel" id={`settings-panel-${id}`} aria-labelledby={`settings-tab-${id}`}
    hidden={!active} tabIndex={0} className={styles.panel} onKeyDownCapture={activateSwitchOnEnter}>
    {(active || visited) && <div className={styles.sectionStack}>{children}</div>}
  </div>;
}
