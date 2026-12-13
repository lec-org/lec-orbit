import { expect, mock, test } from 'bun:test';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { setupDom } from './helpers/queryDom';

test('WS 更新提示只通过受限桥接发送渠道和序号，异常消息不转发', async () => {
  setupDom();
  const send = mock(() => {});
  mock.module('electron', () => ({
    contextBridge: {
      exposeInMainWorld(name: string, bridge: unknown) { Object.assign(window, { [name]: bridge }); },
    },
    ipcRenderer: { send },
  }));
  await import('../electron/preload');
  expect(Object.keys(window.orbit!.capsule)).toEqual(['notifyUpdated']);
  const { applyOrbitWsEvent } = useOrbitStore.getState();
  const hint = { channel: 'lec-doc', policySeq: 1 };
  for (const payload of [
    null, {}, { ...hint, channel: 'admin' }, { ...hint, channel: '../x' }, { ...hint, environment: 'staging' },
    { ...hint, policySeq: '2' }, { ...hint, policySeq: 0 }, { ...hint, policySeq: Number.MAX_SAFE_INTEGER + 1 },
  ]) applyOrbitWsEvent({ type: 'capsule.updated', payload } as never);
  expect(send).not.toHaveBeenCalled();
  applyOrbitWsEvent({ type: 'capsule.updated', payload: hint });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith('orbit:capsule:updated', hint);
  window.dispatchEvent(new Event('online'));
  expect(send).toHaveBeenLastCalledWith('orbit:capsule:networkRestored');
});
