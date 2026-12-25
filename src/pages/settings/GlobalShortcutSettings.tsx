import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { formatShortcut, normalizeShortcut, shortcutFromEvent, withShortcutPositions, type GlobalShortcutAction } from '@shared/shortcuts';
import { getOrbitClient, isDesktopRuntime } from '@/services/orbitClient';
import { useSessionStore } from '@/stores/useOrbitStore';
import styles from './Settings.module.css';

const modifiers = [
  ['Control', 'ctrlKey', 'Ctrl'], ['Alt', 'altKey', 'Alt'],
  ['Shift', 'shiftKey', 'Shift'], ['Meta', 'metaKey', 'Super'],
] as const;

function shortcutError(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function ShortcutRecorder({ action, label }: { action: GlobalShortcutAction; label: string }) {
  const client = getOrbitClient();
  const desktop = isDesktopRuntime();
  const shortcut = useSessionStore((s) => s.config.globalShortcuts[action]);
  const [mode, setMode] = useState<'idle' | 'recording' | 'saving'>('idle');
  const [preview, setPreview] = useState('');
  const draft = useRef({ keys: new Set<string>(), accelerator: '' });
  const [activationError, setActivationError] = useState('');
  const [error, setError] = useState('');
  const recording = mode === 'recording';
  const saving = mode === 'saving';

  useEffect(() => {
    // 录制时主进程会暂时释放旧键，等退出录制、恢复注册后再检查。
    if (!desktop || !shortcut || mode !== 'idle') return;
    let cancelled = false;
    void client.system.isGlobalShortcutActive(action).then(
      (active) => {
        if (!cancelled) setActivationError(active ? '' : '快捷键未生效，请重设或清除。');
      },
      (err: unknown) => {
        if (!cancelled) setActivationError(shortcutError(err, '无法检查快捷键是否生效'));
      },
    );
    return () => { cancelled = true; };
  }, [action, client, desktop, mode, shortcut]);

  function clearDraft() {
    draft.current.keys.clear();
    draft.current.accelerator = '';
    setPreview('');
  }

  function cancelRecording() {
    clearDraft();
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
      useSessionStore.setState(({ config }) => ({
        config: { ...config, globalShortcuts: { ...config.globalShortcuts, [action]: accelerator } },
      }));
      setActivationError('');
    } catch (err) {
      setError(shortcutError(err, '保存快捷键失败，请重试'));
    } finally {
      setMode('idle');
    }
  }

  function rejectDraft(message: string) {
    // 保留仍按住的普通键，避免把无效组合的前半段或后半段单独保存。
    draft.current.accelerator = '';
    setPreview('');
    setError(message);
  }

  function record(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'Tab') {
      cancelRecording();
      return;
    }
    // 空格在 keyup 也可能触发按钮的默认点击。
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      cancelRecording();
      return;
    }
    if (event.repeat) return;
    const { keys, accelerator } = draft.current;
    const key = event.code || event.key.toUpperCase();
    const modifier = event.key === 'AltGraph' ? 'Alt' : modifiers.find(([name]) => name === event.key)?.[2];
    const composing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.key === 'Process';
    if (composing) {
      if (event.type === 'keyup') keys.delete(key);
      if (accelerator) rejectDraft('请结束输入后重新按下快捷键');
      return;
    }

    if (modifier && !keys.size) {
      setPreview(modifiers.filter(([, flag]) => event[flag]).map(([, , name]) => name).join('+'));
      return;
    }
    const recordedModifier = modifier && accelerator.split('+').includes(modifier);
    if (event.type === 'keyup') {
      if (!accelerator) {
        // macOS 按住 ⌘ 时可能不派发普通键的 keyup，松开 ⌘ 后允许重新录制。
        if (client.platform === 'darwin' && modifier === 'Super') keys.clear();
        else keys.delete(key);
        return;
      }
      if (modifier ? !recordedModifier : !keys.has(key)) return;
      try {
        // 按下顺序与显示字符一一对应，必须保留刚松开的键位。
        const positioned = withShortcutPositions(accelerator, keys, client.platform);
        void save(normalizeShortcut(positioned, client.platform));
      } catch (err) {
        setError(shortcutError(err, '请换一个快捷键'));
      } finally {
        clearDraft();
      }
      return;
    }
    if (modifier) {
      if (accelerator && !recordedModifier) rejectDraft('请先按住修饰键，再按其他键');
      return;
    }
    const rejected = keys.size > 0 && !accelerator;
    keys.add(key);
    if (rejected) return;
    try {
      const next = shortcutFromEvent(event, client.platform, accelerator);
      if (!next) return;
      draft.current.accelerator = next;
      setPreview(next);
      setError('');
    } catch (err) {
      rejectDraft(shortcutError(err, '请换一个快捷键'));
    }
  }

  const id = `shortcut-${action}`;
  const activationIssue = mode === 'idle' && shortcut && activationError;
  const buttonLabel = recording ? '取消' : shortcut ? '重设' : '设置';
  const value = recording ? preview : shortcut;
  const primaryKey = client.platform === 'darwin' ? '⌘' : 'Ctrl';
  return (
    <div className={`${styles.settingTile} ${styles.shortcutTile}`} role="group" aria-labelledby={id}>
      <div className={styles.settingTileInfo}>
        <div id={id} className={styles.settingTitle}>{label}</div>
        <div id={`${id}-hint`} className={styles.settingDesc}>
          {!desktop ? '仅可在桌面客户端设置' : recording
            ? `按住 ${primaryKey}+K+V 等组合或 F1–F24，松开保存，Esc 取消。`
            : `按住 ${primaryKey} 等修饰键，再按 1–3 个不同的字母或数字。`}
          {desktop && <div>多键组合可能同时触发其他应用的快捷键。</div>}
        </div>
        {error && <div className={styles.shortcutError} role="alert">{error}</div>}
        {activationIssue && <div className={styles.shortcutError} role="alert">{activationIssue}</div>}
      </div>
      <div className={styles.shortcutActions}>
        <span id={`${id}-value`} role="status" data-recording={recording}>
          {saving ? '正在保存…' : value ? <kbd>{formatShortcut(value, client.platform)}</kbd> : recording ? '请按下快捷键' : '未设置'}
        </span>
        <div className={styles.shortcutButtons}>
          <Button type="button" size="sm" disabled={!desktop || saving}
            aria-label={`${recording ? '取消录制' : buttonLabel}${label}快捷键`} aria-describedby={`${id}-value ${id}-hint`}
            onClick={(event) => {
              if (recording) return cancelRecording();
              event.currentTarget.focus();
              setError('');
              setActivationError('');
              setMode('recording');
            }}
            onBlur={recording ? cancelRecording : undefined}
            onKeyDown={recording ? record : undefined}
            onKeyUp={recording ? record : undefined}>
            {buttonLabel}
          </Button>
          {shortcut && (
            <Button type="button" size="sm" variant="ghost" disabled={!desktop || saving}
              aria-label={`清除${label}快捷键`} onClick={() => void save('')}>清除</Button>
          )}
        </div>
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
