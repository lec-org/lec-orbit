import { describe, expect, mock, test } from 'bun:test';
import { GlobalShortcutBinding } from '../electron/globalShortcutBinding';
import { ShortcutUnavailableError } from '../electron/shortcutKeyState';

const first = 'Control+Shift+K';
const second = 'Control+Shift+L';

function setup() {
  const callbacks = new Map<string, () => void>();
  const events: string[] = [];
  const shortcuts = {
    register(key: string, callback: () => void) {
      events.push(`register ${key}`);
      if (callbacks.has(key)) return false;
      callbacks.set(key, callback);
      return true;
    },
    unregister(key: string) {
      events.push(`unregister ${key}`);
      callbacks.delete(key);
    },
  };
  const binding = new GlobalShortcutBinding(shortcuts, () => events.push('trigger'));
  const persist = () => events.push('persist');
  return { binding, shortcuts, callbacks, events, persist };
}

describe('GlobalShortcutBinding', () => {
  test('重录先释放旧单键，重设为原键、保存失败或改成多键后不会错误恢复', () => {
    const { binding, shortcuts, callbacks, persist } = setup();
    binding.restore('Ctrl+J');
    binding.setRecording(true);
    expect(callbacks.size).toBe(0);
    binding.replace('Ctrl+J', persist);
    binding.setRecording(false);
    expect([...callbacks.keys()]).toEqual(['Ctrl+J']);
    binding.setRecording(true);
    expect(() => binding.replace('F4', () => { throw new Error('写入失败'); })).toThrow('写入失败');
    binding.setRecording(false);
    expect([...callbacks.keys()]).toEqual(['Ctrl+J']);
    binding.replace('');
    const chord = new GlobalShortcutBinding(shortcuts, () => {}, () => ({ matches: () => false }));
    chord.restore('Ctrl+J');
    chord.setRecording(true);
    chord.replace('Ctrl+J+V', persist);
    chord.setRecording(false);
    expect(callbacks.size).toBe(0);
    expect(chord.activeChord?.keys).toEqual(['J', 'V']);
    chord.replace('');
  });

  test('组合内的 K 和 V 都不交给 Electron 注册；恢复时按住不触发，长按只触发一次', () => {
    const { shortcuts, events, persist } = setup();
    let held = true;
    const close = mock(() => {});
    const trigger = mock(() => {});
    const open = mock(() => ({ matches: () => held, close }));
    const binding = new GlobalShortcutBinding(shortcuts, trigger, open);
    binding.restore('Ctrl+K+V');
    binding.replace('Ctrl+K+V');
    expect(binding.active).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith({ modifiers: ['Ctrl'], keys: ['K', 'V'] });
    expect(binding.activeChord!.check()).toBe(true);
    expect(trigger).not.toHaveBeenCalled();
    for (const down of [false, true, true, true, false, true]) {
      held = down;
      binding.activeChord!.check();
    }
    expect(trigger).toHaveBeenCalledTimes(2);
    binding.replace('', persist);
    binding.replace('');
    expect(binding.active).toBe(false);
    expect(binding.activeChord).toBeUndefined();
    expect(close).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['persist']);
  });

  test('多键不可用、非法或写入失败时不退化为末键、不丢失旧绑定，换回单键释放检测', () => {
    const { callbacks, shortcuts, events, persist } = setup();
    const close = mock(() => {});
    const open = mock(() => ({ matches: () => false, close }));
    const binding = new GlobalShortcutBinding(shortcuts, () => {}, open);
    binding.restore('Ctrl+Tab');
    open.mockImplementationOnce(() => { throw new ShortcutUnavailableError('当前桌面不支持'); });
    expect(() => binding.replace('Ctrl+K+V', persist)).toThrow('当前桌面不支持');
    expect(() => binding.replace('Ctrl+K+K', persist)).toThrow('不同');
    expect(() => binding.replace('Ctrl+K+V', () => { throw new Error('写入失败'); })).toThrow('写入失败');
    expect(close).toHaveBeenCalledTimes(1);
    expect([...callbacks.keys()]).toEqual(['Ctrl+Tab']);
    expect(events).toEqual(['register Ctrl+Tab']);
    binding.replace('Ctrl+K+V', persist);
    expect(events).toEqual(['register Ctrl+Tab', 'persist', 'unregister Ctrl+Tab']);
    callbacks.set('F3', () => {});
    expect(() => binding.replace('F3', persist)).toThrow('占用');
    expect(binding.activeChord?.keys).toEqual(['K', 'V']);
    expect(close).toHaveBeenCalledTimes(1);
    binding.replace('F4', persist);
    expect([...callbacks.keys()]).toEqual(['F3', 'F4']);
    expect(close).toHaveBeenCalledTimes(2);
    expect(binding.activeChord).toBeUndefined();
  });

  test('启动时把旧版配置原样交给 Electron，不要求旧组合能用新录制器输入', () => {
    const { binding, callbacks, events } = setup();
    binding.restore('');
    binding.restore('Ctrl+Tab');
    callbacks.get('Ctrl+Tab')?.();
    expect(events).toEqual(['register Ctrl+Tab', 'trigger']);
  });

  test('默认和空配置不注册；恢复后同键不重复注册，按键触发回调', () => {
    const { binding, callbacks, events } = setup();
    binding.replace('');
    expect(binding.active).toBe(false);
    expect(events).toEqual([]);

    binding.replace(first);
    binding.replace(first);
    expect(binding.active).toBe(true);
    callbacks.get(first)?.();
    expect(events).toEqual([`register ${first}`, 'trigger']);
  });

  test('换键先注册再保存，最后释放旧键；退出只注销当前键一次', () => {
    const { binding, callbacks, events, persist } = setup();
    binding.replace(first);
    binding.replace(second, persist);
    expect([...callbacks.keys()]).toEqual([second]);
    callbacks.get(second)?.();
    binding.replace('');
    binding.replace('');
    expect(binding.active).toBe(false);
    expect(events).toEqual([
      `register ${first}`, `register ${second}`, 'persist', `unregister ${first}`,
      'trigger', `unregister ${second}`,
    ]);
  });

  test('冲突时不保存，也不注销旧键或被占用的键', () => {
    const { binding, callbacks, events, persist } = setup();
    binding.replace(first);
    callbacks.set(second, () => events.push('other'));
    expect(() => binding.replace(second, persist)).toThrow('占用');
    expect(binding.active).toBe(true);
    callbacks.get(first)?.();
    callbacks.get(second)?.();
    expect(events).toEqual([`register ${first}`, `register ${second}`, 'trigger', 'other']);
  });

  test('注册抛错时提示不支持，不保存并保留旧键', () => {
    const { binding, shortcuts, callbacks, events, persist } = setup();
    binding.replace(first);
    shortcuts.register = () => { throw new Error('unsupported'); };
    expect(() => binding.replace(second, persist)).toThrow('不支持');
    expect(binding.active).toBe(true);
    callbacks.get(first)?.();
    expect(events).toEqual([`register ${first}`, 'trigger']);
  });

  test('启动注册冲突后仍可清空未生效的配置', () => {
    const { binding, callbacks, events, persist } = setup();
    callbacks.set(first, () => {});
    expect(() => binding.replace(first)).toThrow('占用');
    expect(binding.active).toBe(false);
    binding.replace('', persist);
    expect(events).toEqual([`register ${first}`, 'persist']);
  });

  test('换键和清空保存失败均保留旧键，只回滚新注册；重试清空成功后释放旧键', () => {
    const { binding, callbacks, events, persist } = setup();
    const fail = () => { throw new Error('写入失败'); };
    binding.replace(first);
    expect(() => binding.replace(second, fail)).toThrow('写入失败');
    expect(() => binding.replace('', fail)).toThrow('写入失败');
    expect(binding.active).toBe(true);
    expect([...callbacks.keys()]).toEqual([first]);
    binding.replace('', persist);
    expect(binding.active).toBe(false);
    expect(events).toEqual([
      `register ${first}`, `register ${second}`, `unregister ${second}`, 'persist', `unregister ${first}`,
    ]);
  });
});
