import { useEffect, useLayoutEffect, useState, type KeyboardEvent } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { formatShortcut, shortcutFromEvent, type GlobalShortcutAction } from '@shared/shortcuts';
import { getOrbitClient, isDesktopRuntime } from '@/services/orbitClient';
import { useOrbitStore } from '@/stores/useOrbitStore';
import styles from './Settings.module.css';

function ShortcutRecorder({ action, label }: { action: GlobalShortcutAction; label: string }) {
  const client = getOrbitClient();
  const desktop = isDesktopRuntime();
  const shortcut = useOrbitStore((s) => s.config.globalShortcuts[action]);
  const [mode, setMode] = useState<'idle' | 'recording' | 'saving'>('idle');
  const [activationError, setActivationError] = useState('');
  const [error, setError] = useState('');
  const recording = mode === 'recording';
  const saving = mode === 'saving';

  useEffect(() => {
    if (!desktop || !shortcut) return;
    let cancelled = false;
    void client.system.isGlobalShortcutActive(action).then(
      (active) => {
        if (!cancelled) setActivationError(active ? '' : '快捷键未生效，可能已被其他应用占用，请重设或清除。');
      },
      (err: unknown) => {
        if (!cancelled) setActivationError(err instanceof Error ? err.message : '无法检查快捷键是否生效');
      },
    );
    return () => { cancelled = true; };
  }, [action, client, desktop, shortcut]);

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
      await client.system.setGlobalShortcut(action, accelerator);
      useOrbitStore.setState(({ config }) => ({
        config: { ...config, globalShortcuts: { ...config.globalShortcuts, [action]: accelerator } },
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
      if (accelerator) void save(accelerator);
    } catch (err) {
      setError(err instanceof Error ? err.message : '请换一个快捷键');
    }
  }

  const id = `shortcut-${action}`;
  const issue = error || (mode === 'idle' && activationError);
  const buttonLabel = recording ? '取消' : shortcut ? '重设' : '设置';
  const currentValue = shortcut ? <kbd>{formatShortcut(shortcut, client.platform)}</kbd> : '未设置';
  return (
    <div className={`${styles.settingTile} ${styles.shortcutTile}`} role="group" aria-labelledby={id}>
      <div className={styles.settingTileInfo}>
        <div id={id} className={styles.settingTitle}>{label}</div>
        <div id={`${id}-hint`} className={styles.settingDesc}>
          {!desktop ? '仅可在桌面客户端设置' : recording ? '按下组合键或 F1–F24 即可保存，按 Esc 取消' : '在其他应用中也能使用'}
        </div>
        {issue && <div className={styles.shortcutError} role="alert">{issue}</div>}
      </div>
      <div className={styles.shortcutActions}>
        <span id={`${id}-value`} role="status" data-recording={recording}>
          {saving ? '正在保存…' : recording ? '请按下快捷键' : currentValue}
        </span>
        <Button type="button" size="sm" disabled={!desktop || saving}
          aria-label={`${recording ? '取消录制' : buttonLabel}${label}快捷键`} aria-describedby={`${id}-value ${id}-hint`}
          onClick={(event) => {
            event.currentTarget.focus();
            setError('');
            setMode(recording ? 'idle' : 'recording');
          }}
          onBlur={recording ? cancelRecording : undefined}
          onKeyDown={recording ? record : undefined}>
          {buttonLabel}
        </Button>
        {shortcut && (
          <Button type="button" size="sm" variant="ghost" disabled={!desktop || saving}
            aria-label={`清除${label}快捷键`} onClick={() => void save('')}>清除</Button>
        )}
      </div>
    </div>
  );
}

export function GlobalShortcutSettings() {
  return (
    <section aria-labelledby="global-shortcuts-title">
      <h2 className={styles.groupTitle} id="global-shortcuts-title">全局快捷键</h2>
      <div className={styles.settingGrid}>
        <ShortcutRecorder action="toggleMainWindow" label="呼出/隐藏主界面" />
      </div>
    </section>
  );
}
