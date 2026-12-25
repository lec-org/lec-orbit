import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { PunchApiError, punchApi } from '@/services/punchApi';

import type { AuthState } from '@shared/ipc';
import type { CardGameActionResponse, CardGameView } from '@shared/punch';
import { usePunchStore, useSessionStore } from '@/stores/useOrbitStore';

const boostTierSchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
const singleRequestSchema = z.object({
  action: z.enum(['fuse', 'split']),
  requestKey: z.string().uuid(),
  cardId: z.string().min(1),
  secondCardId: z.string().min(1).optional(),
  boost: z.boolean().optional(),
  boostTier: boostTierSchema.optional(),
})
  .refine((request) => (request.action === 'fuse') === (request.secondCardId !== undefined))
  .refine(
    (request) =>
      request.boost === undefined ||
      request.boostTier === undefined ||
      request.boost === (request.boostTier > 0),
  );

const batchRequestSchema = z.object({
  action: z.literal('fuse-batch'),
  requestKey: z.string().uuid(),
  rarity: z.enum(['N', 'R', 'SR']),
  pairs: z.array(z.object({
    cardId: z.string().min(1),
    secondCardId: z.string().min(1),
  })).min(1).max(10),
  boostTier: boostTierSchema.optional(),
});
const requestSchema = z.union([singleRequestSchema, batchRequestSchema]);

type PendingRequest = z.infer<typeof requestSchema>;
export type CardConversionDraft = Omit<z.infer<typeof singleRequestSchema>, 'requestKey'> |
  Omit<z.infer<typeof batchRequestSchema>, 'requestKey'>;

const recordSchema = z.object({
  request: requestSchema,
  expiresAt: z.number().int().positive(),
});
type PendingRecord = z.infer<typeof recordSchema>;
const RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;

interface RecoverySession {
  scope: string;
  storageKey: string;
  inFlight: boolean;
}

interface RecoveryState {
  session: RecoverySession;
  pending: PendingRecord | null;
  ready: boolean;
  busy: boolean;
  missing: boolean;
  error: string;
}

export function getCardConversionScope(auth: AuthState, game: CardGameView | null): string | undefined {
  const viewer = game?.conversionViewer;
  return auth.authenticated && viewer && viewer.subject === auth.profile?.subject ? viewer.scope : undefined;
}

function readStoredJson(storage: Storage, key: string): unknown {
  const raw = storage.getItem(key);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    storage.removeItem(key);
    return undefined;
  }
}

function loadPending(storageKey: string): PendingRecord | null {
  const stored = readStoredJson(localStorage, storageKey);
  if (stored !== undefined) {
    const decoded = recordSchema.safeParse(stored);
    return decoded.success ? decoded.data : null;
  }

  // Migrate requests saved by the previous version when the original window is still open.
  const decoded = requestSchema.safeParse(readStoredJson(sessionStorage, storageKey));
  if (!decoded.success) return null;
  const record = { request: decoded.data, expiresAt: Date.now() + RETRY_WINDOW_MS };
  localStorage.setItem(storageKey, JSON.stringify(record));
  sessionStorage.removeItem(storageKey);
  return record;
}

export function useCardConversion(
  scope: string | undefined,
  onSettled: (response: CardGameActionResponse) => void,
) {
  const [state, setState] = useState<RecoveryState | null>(null);
  const active = useRef<RecoverySession | null>(null);
  const recovery = state?.session.scope === scope ? state : null;
  const pending = recovery?.pending;

  const isCurrent = useCallback((session: RecoverySession) => {
    const sessionState = useSessionStore.getState();
    const punchState = usePunchStore.getState();
    return active.current === session && getCardConversionScope(sessionState.auth, punchState.cardGame) === session.scope;
  }, []);

  const update = useCallback((session: RecoverySession, change: Partial<Omit<RecoveryState, 'session'>>) => {
    setState((current) => current?.session === session ? { ...current, ...change } : current);
  }, []);

  const clear = useCallback((session: RecoverySession) => {
    localStorage.removeItem(session.storageKey);
    update(session, { pending: null, missing: false });
  }, [update]);

  const run = useCallback(async (session: RecoverySession, task: () => Promise<unknown>) => {
    if (session.inFlight || !isCurrent(session)) return;
    session.inFlight = true;
    update(session, { busy: true, error: '' });
    try {
      await task();
    } catch (err) {
      if (isCurrent(session)) {
        update(session, { error: err instanceof Error ? err.message : '暂时无法确认融卡或拆卡结果。' });
      }
    } finally {
      session.inFlight = false;
      if (isCurrent(session)) update(session, { busy: false });
    }
  }, [isCurrent, update]);

  const finish = useCallback((session: RecoverySession, response: CardGameActionResponse) => {
    if (!isCurrent(session)) return;
    clear(session);
    onSettled(response);
  }, [clear, isCurrent, onSettled]);

  const lookup = useCallback(async (session: RecoverySession, request: PendingRequest) => {
    if (!isCurrent(session)) return;
    update(session, { missing: false });
    let response;
    try {
      response = await punchApi.getCardActionStatus(request.requestKey, session.scope);
    } catch (err) {
      if (!isCurrent(session)) return;
      if (err instanceof PunchApiError && err.status === 404) {
        update(session, { missing: true });
        return false;
      }
      throw err;
    }
    finish(session, response);
    return true;
  }, [finish, isCurrent, update]);

  useEffect(() => {
    if (!scope) {
      setState(null);
      return;
    }
    const session = { scope, storageKey: `orbit:punch:card-conversion:${scope}`, inFlight: false };
    active.current = session;
    try {
      const restored = loadPending(session.storageKey);
      setState({ session, pending: restored, ready: true, busy: false, missing: false, error: '' });
      if (restored) void run(session, () => lookup(session, restored.request));
    } catch {
      setState({
        session, pending: null, ready: false, busy: false, missing: false,
        error: '无法读取待确认记录，请恢复应用存储后刷新。',
      });
    }
    return () => { active.current = null; };
  }, [scope, lookup, run]);

  function check() {
    if (!recovery || !pending) return;
    const { session } = recovery;
    void run(session, () => lookup(session, pending.request));
  }

  const send = async (session: RecoverySession, request: PendingRequest, isRetry: boolean) => {
    let response;
    try {
      response = await punchApi.performCardAction({ ...request, conversionScope: session.scope });
    } catch (err) {
      if (!isCurrent(session)) return;
      const status = err instanceof PunchApiError ? err.status : undefined;
      if (!isRetry && status !== undefined && status >= 400 && status < 500 && status !== 408) {
        clear(session);
        throw err;
      }
      const found = await lookup(session, request);
      if (found === false && isCurrent(session)) {
        update(session, { error: err instanceof Error ? err.message : '暂时无法确认融卡或拆卡结果。' });
      }
      return;
    }
    finish(session, response);
  };

  function submit(draft: CardConversionDraft) {
    if (!recovery?.ready || pending) return;
    const { session } = recovery;
    void run(session, async () => {
      const request = { ...draft, requestKey: crypto.randomUUID() };
      const record = { request, expiresAt: Date.now() + RETRY_WINDOW_MS };
      try {
        localStorage.setItem(session.storageKey, JSON.stringify(record));
      } catch {
        throw new Error('无法保存待确认操作，请恢复应用存储后重试。');
      }
      update(session, { pending: record });
      await send(session, request, false);
    });
  }

  function retry() {
    if (!recovery?.missing || !pending) return;
    const { session } = recovery;
    if (pending.expiresAt <= Date.now()) {
      update(session, { error: '这笔操作已超过重试期限，请查询原回执。' });
      return;
    }
    void run(session, () => send(session, pending.request, true));
  }

  function abandon() {
    if (!recovery?.missing || !pending) return;
    const { session } = recovery;
    void run(session, async () => clear(session));
  }

  function clearError() {
    if (recovery?.ready && !pending && recovery.error) {
      update(recovery.session, { error: '' });
    }
  }

  return {
    pending: pending?.request,
    expired: Boolean(pending && pending.expiresAt <= Date.now()),
    ready: recovery?.ready ?? false,
    busy: recovery?.busy ?? false,
    missing: recovery?.missing ?? false,
    error: recovery?.error ?? '',
    check, submit, retry, abandon, clearError,
  };
}
