import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { Window } from 'happy-dom';

let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

test('useOrbitStore 由独立会话/Punch/Hub 三个 Zustand 域 Store 聚合，跨域更新互不触发重渲染', async () => {
  const dom = new Window({ url: 'http://localhost/' });
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: dom });
  for (const [key, value] of Object.entries(dom)) {
    if (/^HTML|^SVG/.test(key) || ['Event', 'Node', 'Element', 'MutationObserver'].includes(key)) {
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
  }
  Object.assign(globalThis, {
    document: dom.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });

  const { createRoot } = await import('react-dom/client');
  const { useOrbitStore, useSessionStore, usePunchStore, useHubStore, getHubLaunchState } = await import(
    '../src/stores/useOrbitStore'
  );
  useOrbitStore.setState(useOrbitStore.getInitialState(), true);

  const counts = { session: 0, punch: 0, hub: 0 };
  function SessionProbe() {
    counts.session += 1;
    useSessionStore((s) => s.ready);
    return null;
  }
  function PunchProbe() {
    counts.punch += 1;
    usePunchStore((s) => s.punchLoading);
    return null;
  }
  function HubProbe() {
    counts.hub += 1;
    useHubStore((s) => s.hubLoading);
    return null;
  }

  const el = dom.document.createElement('div');
  dom.document.body.append(el);
  const root = createRoot(el);
  cleanup = async () => {
    await act(async () => root.unmount());
    dom.close();
  };
  await act(async () => {
    root.render(
      <>
        <SessionProbe />
        <PunchProbe />
        <HubProbe />
      </>,
    );
  });
  expect(counts).toEqual({ session: 1, punch: 1, hub: 1 });

  await act(async () => {
    useOrbitStore.setState({ punchLoading: true });
  });
  expect(counts).toEqual({ session: 1, punch: 2, hub: 1 });

  await act(async () => {
    useOrbitStore.setState({ ready: true });
  });
  expect(counts).toEqual({ session: 2, punch: 2, hub: 1 });

  await act(async () => {
    useOrbitStore.setState({ hubLoading: true });
  });
  expect(counts).toEqual({ session: 2, punch: 2, hub: 2 });

  // 旧调用方仍可通过聚合 facade 读取/写入所有域状态与动作。
  const state = useOrbitStore.getState();
  expect(state.punchLoading).toBe(true);
  expect(state.ready).toBe(true);
  expect(state.hubLoading).toBe(true);
  expect(typeof state.refreshPunchData).toBe('function');
  expect(typeof state.refreshHubData).toBe('function');
  expect(typeof state.setActiveTab).toBe('function');
  const launchState = getHubLaunchState();
  expect(launchState.authEpoch).toBe(state.authEpoch);
  expect(launchState.hubRuntime).toEqual(state.hubRuntime);
  expect(typeof launchState.refreshHubLocal).toBe('function');
  expect(typeof launchState.refreshHubPresence).toBe('function');
  expect(typeof launchState.setActiveTab).toBe('function');

  // zod 校验拒绝非法载荷与未知键，不会污染任何域 Store。
  expect(Reflect.apply(useOrbitStore.setState, undefined, [null])).toBeUndefined();
  expect(() =>
    Reflect.apply(useOrbitStore.setState, undefined, [{ notAStoreKey: true }]),
  ).toThrow(/未知键/);
  expect(useOrbitStore.getState().punchLoading).toBe(true);
});
