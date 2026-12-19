import { useEffect, useLayoutEffect, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import {
  findShortcutConflict, formatShortcut, GlobalShortcutActionSchema, globalShortcutLabels,
  shortcutFromEvent, withGlobalShortcut, type GlobalShortcutAction, type GlobalShortcutSlot,
} from '@shared/shortcuts';
import { getOrbitClient, isDesktopRuntime } from '@/services/orbitClient';
import { useOrbitStore } from '@/stores/useOrbitStore';
import styles from './Settings.module.css';

// 窄窗中，上一行失焦收起会把目标按钮移出鼠标下方。等 click 命中后再转移焦点。
function deferFocus(event: MouseEvent<HTMLButtonElement>) {
  if (event.button === 0) event.preventDefault();
}

function ShortcutRecorder({ action, slot, shortcut, showBoth }: {
  action: GlobalShortcutAction;
  slot: GlobalShortcutSlot;
  shortcut?: string;
  showBoth: boolean;
}) {
  const client = getOrbitClient();
  const desktop = isDesktopRuntime();
  const alternate = slot === 'alternate';
  const [mode, setMode] = useState<'idle' | 'recording' | 'saving'>('idle');
  const [activationError, setActivationError] = useState('');
  const [error, setError] = useState('');
  const recording = mode === 'recording';
  const saving = mode === 'saving';

  useEffect(() => {
    if (!desktop || !shortcut) return;
    let cancelled = false;
    const status = slot === 'alternate'
      ? client.system.isGlobalShortcutActive(action, slot)
      : client.system.isGlobalShortcutActive(action);
    void status.then(
      (active) => {
        if (!cancelled) setActivationError(active ? '' : '快捷键未生效，请重设或清除。');
      },
      () => {
        if (!cancelled) setActivationError('无法检查快捷键是否生效');
      },
    );
    return () => { cancelled = true; };
  }, [action, client, desktop, shortcut, slot]);

  function cancelRecording() {
    setMode('idle');
    setError('');
  }

  // 在显示录制提示前暂停原生快捷键，退出录制或卸载时统一恢复。
  useLayoutEffect(() => {
    if (!recording) return;
    client.system.setShortcutRecording(true);
    window.addEventListener('blur', cancelRecording);
    return () => {
      window.removeEventListener('blur', cancelRecording);
      client.system.setShortcutRecording(false);
    };
  }, [client, recording]);

  async function save(accelerator: string) {
    setMode('saving');
    setError('');
    try {
      if (alternate) await client.system.setGlobalShortcut(action, accelerator, slot);
      else await client.system.setGlobalShortcut(action, accelerator);
      useOrbitStore.setState(({ config }) => ({
        config: { ...config, globalShortcuts: withGlobalShortcut(config.globalShortcuts, action, slot, accelerator) },
      }));
      setActivationError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存快捷键失败，请重试');
    } finally {
      setMode('idle');
    }
  }

  function record(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'Tab') {
      cancelRecording();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      cancelRecording();
      return;
    }
    try {
      const accelerator = shortcutFromEvent(event, client.platform);
      if (!accelerator) return;
      const configured = useOrbitStore.getState().config.globalShortcuts;
      const conflict = findShortcutConflict(configured, action, slot, accelerator, client.platform);
      if (conflict) setError(conflict);
      else void save(accelerator);
    } catch (err) {
      setError(err instanceof Error ? err.message : '请换一个快捷键');
    }
  }

  const id = `shortcut-${action}-${slot}`;
  const label = `${globalShortcutLabels[action]}${alternate ? '备用' : ''}快捷键`;
  const slotName = alternate ? '备用快捷键' : '主快捷键';
  const issue = error || (mode === 'idle' && shortcut && activationError);
  const buttonLabel = recording ? '取消' : shortcut ? '重设' : '设置';
  const currentValue = shortcut
    ? <>{slotName}<kbd>{formatShortcut(shortcut, client.platform)}</kbd></>
    : showBoth ? null : '未设置';
  return (
    <div className={styles.shortcutSlot}>
      <div className={styles.shortcutActions}>
        <span id={`${id}-value`} role="status" data-recording={recording}>
          {saving ? '正在保存…' : recording ? '按下组合键或 F1–F24 保存，按 Esc 取消' : currentValue}
        </span>
        <div className={styles.shortcutButtons}>
          <Button type="button" size="sm" disabled={!desktop || saving}
            aria-label={`${recording ? '取消录制' : buttonLabel}${label}`}
            aria-describedby={issue ? `${id}-value ${id}-error` : `${id}-value`}
            onMouseDown={deferFocus}
            onClick={(event) => {
              event.currentTarget.focus();
              setError('');
              setMode(recording ? 'idle' : 'recording');
            }}
            onBlur={recording ? cancelRecording : undefined}
            onKeyDown={recording ? record : undefined}>
            {showBoth && !shortcut && !recording ? `设置${slotName}` : buttonLabel}
          </Button>
          {shortcut && (
            <Button type="button" size="sm" variant="ghost" disabled={!desktop || saving}
              aria-label={`清除${label}`} aria-describedby={`${id}-value`} onMouseDown={deferFocus}
              onClick={event => { event.currentTarget.focus(); void save(''); }}>清除</Button>
          )}
        </div>
      </div>
      {issue && <div className={styles.shortcutError} role="alert" id={`${id}-error`}>{issue}</div>}
    </div>
  );
}

export function GlobalShortcutSettings() {
  const shortcuts = useOrbitStore((s) => s.config.globalShortcuts);
  return (
    <section aria-labelledby="global-shortcuts-title" aria-describedby="global-shortcuts-hint">
      <h2 className={styles.groupTitle} id="global-shortcuts-title">全局快捷键</h2>
      <p className={styles.settingDesc} id="global-shortcuts-hint">
        {isDesktopRuntime() ? '每项最多可设置两组快捷键，在其他应用中也能使用。' : '请在桌面客户端设置快捷键。'}
      </p>
      <div className={styles.settingGrid}>
        {GlobalShortcutActionSchema.options.map(action => {
          const primary = shortcuts[action];
          const alternate = shortcuts.alternate?.[action];
          const showBoth = Boolean(primary || alternate);
          const id = `shortcut-${action}`;
          return (
            <div key={action} className={`${styles.settingTile} ${styles.shortcutTile}`} role="group" aria-labelledby={id}>
              <div id={id} className={styles.settingTitle}>{globalShortcutLabels[action]}</div>
              <div className={styles.shortcutSlots}>
                <ShortcutRecorder action={action} slot="primary" shortcut={primary} showBoth={showBoth} />
                {showBoth && <ShortcutRecorder action={action} slot="alternate" shortcut={alternate} showBoth />}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
