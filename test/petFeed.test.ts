import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OrbitHttpError } from '../src/services/dutySync';
import { orbitServerApi } from '../src/services/orbitServerApi';
import { usePetFeed } from '../src/services/petFeed';
import { useSessionStore } from '../src/stores/useOrbitStore';

const storage = new Map<string, string>();
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const keys: string[] = [];
let subject: string;
let failure: Error | undefined;

function mountFeed() {
  let feed!: ReturnType<typeof usePetFeed>;
  function Probe() {
    feed = usePetFeed();
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return feed;
}

beforeEach(() => {
  storage.clear();
  keys.length = 0;
  subject = 'alice';
  failure = new Error('timeout');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } });
  const state = useSessionStore.getState();
  spyOn(useSessionStore, 'getState').mockImplementation(() => ({
    ...state, auth: { ...state.auth, authenticated: !!subject, profile: { ...state.auth.profile!, subject } },
  }));
  spyOn(orbitServerApi, 'feedPet').mockImplementation(async (_, key) => {
    keys.push(key);
    if (failure) throw failure;
    return {} as Awaited<ReturnType<typeof orbitServerApi.feedPet>>;
  });
});

afterEach(() => {
  mock.restore();
  for (const [name, descriptor] of [['localStorage', originalStorage], ['window', originalWindow]] as const) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

async function attempt(price = 7) {
  await expect(mountFeed()('bento', price)).rejects.toBe(failure);
}

test('412 retires the pending key before a new price is confirmed', async () => {
  await attempt();
  failure = new OrbitHttpError('price changed', 412);
  await attempt();
  expect(keys[1]).toBe(keys[0]);
  expect(storage.size).toBe(0);
  failure = undefined;
  await mountFeed()('bento', 9);
  expect(keys[2]).not.toBe(keys[1]);
  expect(orbitServerApi.feedPet).toHaveBeenCalledWith('bento', keys[2], 9);
});

for (const status of [undefined, 408, 429, 500]) {
  test(`fresh mount reuses pending feed after ${status ?? 'timeout'}`, async () => {
    if (status) failure = new OrbitHttpError('retry', status);
    await attempt();
    await attempt();
    expect(keys[1]).toBe(keys[0]);
  });
}

test('desktop auth resolves the same account and isolates other subjects', async () => {
  await attempt();
  subject = 'bob';
  await attempt();
  expect(keys[1]).not.toBe(keys[0]);
  subject = '';
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { orbit: {
    auth: { getState: async () => ({ authenticated: true, profile: { subject: 'alice' } }) },
  } } });
  await attempt();
  expect(keys[2]).toBe(keys[0]);
});

test('success and definitive 400 both retire the pending key', async () => {
  await attempt();
  failure = undefined;
  await mountFeed()('bento', 7);
  expect(keys[1]).toBe(keys[0]);
  failure = new OrbitHttpError('invalid', 400);
  await attempt();
  await attempt();
  expect(keys[2]).not.toBe(keys[1]);
  expect(keys[3]).not.toBe(keys[2]);
  expect(storage.size).toBe(0);
});

test('pending feed expires 24 hours after first attempt', async () => {
  let now = Date.now();
  spyOn(Date, 'now').mockImplementation(() => now);
  await attempt();
  now += 86_399_999;
  await attempt();
  expect(keys[1]).toBe(keys[0]);
  now++;
  await attempt();
  expect(keys[2]).not.toBe(keys[0]);
});

test('corrupt storage is replaced with a usable request key', async () => {
  await attempt();
  const key = [...storage.keys()][0];
  storage.set(key, '{');
  await attempt();
  expect(keys[1]).not.toBe(keys[0]);
  expect(JSON.parse(storage.get(key)!).requestKey).toBe(keys[1]);
});
