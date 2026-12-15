import { expect, test } from 'bun:test';
import { act } from 'react';
import { SettingsPage } from '../src/pages/settings';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { mount, setupDom } from './helpers/queryDom';
import { flush, member } from './helpers/orbitQueries';

test('修改密码时从 A 切换到 B 会关闭弹窗并清除三个密码字段', async () => {
  setupDom();
  Object.assign(globalThis, {
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  });
  useOrbitStore.setState({ auth: member('A'), authEpoch: 1 });
  const page = await mount(<SettingsPage theme="light" />);
  const fields = () => [...document.querySelectorAll<HTMLInputElement>('input[autocomplete$="-password"]')];
  const open = () => act(async () => {
    [...page.el.querySelectorAll('button')].find(button => button.textContent === '修改密码')!.click();
    await flush();
  });
  try {
    await open();
    expect(fields()).toHaveLength(3);
    await act(async () => {
      for (const input of fields()) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'example-A');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await page.render(<SettingsPage theme="dark" />);
    expect(fields().map(input => input.value)).toEqual(Array(3).fill('example-A'));
    await act(async () => { useOrbitStore.setState({ auth: member('B'), authEpoch: 2 }); });
    expect(fields().some(input => input.value)).toBe(false);
    await open();
    expect(fields().map(input => input.value)).toEqual(['', '', '']);

    // 手动关闭弹窗同样清除已输入密码
    await act(async () => {
      for (const input of fields()) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'example-B');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await act(async () => {
      [...document.querySelectorAll('button')].find(button => button.textContent === '取消')!.click();
      await flush();
    });
    await open();
    expect(fields().map(input => input.value)).toEqual(['', '', '']);

    // 登出后立即关闭弹窗并清空三个密码字段
    await act(async () => {
      for (const input of fields()) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'secret-B');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await act(async () => {
      useOrbitStore.setState({ auth: { authenticated: false, profile: null, isStudioMember: false, isAdmin: false }, authEpoch: 3 });
    });
    expect(fields().some(input => input.value)).toBe(false);
  } finally {
    await page.unmount();
    useOrbitStore.setState(useOrbitStore.getInitialState(), true);
  }
});
