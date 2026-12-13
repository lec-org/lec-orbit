import { useRef } from 'react';
import type { PetFoodId } from '@shared/pet';
import { OrbitHttpError } from './dutySync';
import { orbitServerApi } from './orbitServerApi';

export function isBotApiUnavailable(error: unknown) {
  return (error instanceof OrbitHttpError && error.status === 404)
    || (error instanceof Error && error.message.includes('Cannot GET /api/v1/bot/'));
}

export function usePetFeed() {
  const pendingFeedKeyRef = useRef(new Map<PetFoodId, string>());
  return async (id: PetFoodId) => {
    const pending = pendingFeedKeyRef.current;
    const key = pending.get(id) ?? crypto.randomUUID();
    pending.set(id, key);
    try {
      const result = await orbitServerApi.feedPet(id, key);
      pending.delete(id);
      return result;
    } catch (error) {
      const status = error instanceof OrbitHttpError ? error.status : undefined;
      if (status && status >= 400 && status < 500) pending.delete(id);
      throw error;
    }
  };
}
