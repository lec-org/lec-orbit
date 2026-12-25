import { useEffect, useRef } from 'react';
import { getOrbitEndpoints } from '@shared/env';
import { useSessionStore } from '@/stores/useOrbitStore';
import { getOrbitClient } from './orbitClient';
import type { PetFoodId } from '@shared/pet';
import { OrbitHttpError } from './dutySync';
import { orbitServerApi } from './orbitServerApi';

export function isBotApiUnavailable(error: unknown) {
  return (error instanceof OrbitHttpError && error.status === 404)
    || (error instanceof Error && error.message.includes('Cannot GET /api/v1/bot/'));
}

type PendingFeed = { requestKey: string; expiresAt: number };

function readPending(key: string): PendingFeed | undefined {
  const raw = localStorage.getItem(key);
  if (raw === null) return;
  try {
    const value = JSON.parse(raw);
    if (typeof value?.requestKey === 'string' && value.requestKey.length === 36
      && typeof value.expiresAt === 'number' && value.expiresAt > Date.now()) return value;
  } catch {
    // Discard malformed entries just like expired ones.
  }
  localStorage.removeItem(key);
}

export function usePetFeed() {
  const fallback = useRef(new Map<PetFoodId, PendingFeed>());
  useEffect(() => getOrbitClient().auth.onStateChanged(() => fallback.current.clear()), []);
  return async (id: PetFoodId, expectedCostCoins: number) => {
    const { auth, authEpoch } = useSessionStore.getState();
    let subject = auth.authenticated && auth.profile?.subject;
    if (!subject) {
      const current = await getOrbitClient().auth.getState().catch(() => null);
      if (authEpoch !== useSessionStore.getState().authEpoch) throw new Error('账号已切换，请重新确认投喂。');
      subject = current?.authenticated && current.profile?.subject;
    }
    const storageKey = subject && `orbit:pet-feed-pending:v1:${getOrbitEndpoints().orbitApiBase}:${subject}:${id}`;
    const memory = fallback.current;
    if (storageKey) memory.clear();
    const previous = storageKey ? readPending(storageKey) : memory.get(id);
    const pending = previous && previous.expiresAt > Date.now() ? previous
      : { requestKey: crypto.randomUUID(), expiresAt: Date.now() + 86_400_000 };
    if (storageKey) localStorage.setItem(storageKey, JSON.stringify(pending));
    else memory.set(id, pending);

    function clearPending() {
      if (storageKey) {
        if (readPending(storageKey)?.requestKey === pending.requestKey) localStorage.removeItem(storageKey);
      } else if (memory.get(id) === pending) memory.delete(id);
    }
    try {
      const result = await orbitServerApi.feedPet(id, pending.requestKey, expectedCostCoins);
      clearPending();
      return result;
    } catch (error) {
      const status = error instanceof OrbitHttpError ? error.status : undefined;
      if (status && status >= 400 && status < 500 && status !== 408 && status !== 429) clearPending();
      throw error;
    }
  };
}
