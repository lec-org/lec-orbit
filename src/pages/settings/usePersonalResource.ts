import { useCallback, useEffect, useRef, useState } from 'react';
import { notifyToast } from '@/services/orbitToast';
import { OrbitHttpError } from '@/services/dutySync';
import { PunchApiError } from '@/services/punchApi';
import { useSessionStore, selectAccountScope } from '@/stores/useOrbitStore';

function formatActionError(error: unknown): string {
  const status = error instanceof PunchApiError || error instanceof OrbitHttpError ? error.status : undefined;
  if (status === 401) return '登录已失效，请重新登录后再试。';
  if (status === 403) return (error instanceof Error && error.message) || '当前账号没有权限执行此操作。';
  if (error instanceof Error && error.message) return error.message;
  return '请稍后重试。';
}

export function usePersonalQuery<T>(
  load: () => Promise<T>,
  errorTitle: string,
  enabled = true,
  scopedByAccount = true,
) {
  const accountScope = useSessionStore(selectAccountScope);
  const scope = scopedByAccount ? accountScope : 'local';
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    scope: string;
    load: typeof load;
    revision: number;
    data?: T;
    error?: string;
  }>();

  useEffect(() => {
    if (!enabled) return;
    let mounted = true;
    load().then(
      (data) => {
        if (mounted) setResult({ scope, load, revision, data });
      },
      (error) => {
        if (!mounted) return;
        const description = formatActionError(error);
        notifyToast({ tone: 'error', title: errorTitle, description });
        setResult({ scope, load, revision, error: description });
      },
    );
    return () => {
      mounted = false;
    };
  }, [enabled, scope, load, revision, errorTitle]);

  const current =
    enabled && result?.scope === scope && result.load === load && result.revision === revision
      ? result
      : undefined;
  const reload = useCallback(() => setRevision((previous) => previous + 1), []);

  return {
    data: current?.data,
    error: current?.error,
    loading: enabled && !current,
    reload,
  };
}

export function usePersonalAction() {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  const run = useCallback(
    async (task: () => Promise<void>, errorTitle: string, successTitle?: string, propagateError = false) => {
      if (pending.current) return;
      pending.current = true;
      setBusy(true);
      try {
        await task();
        if (successTitle) notifyToast({ tone: 'success', title: successTitle });
      } catch (error) {
        notifyToast({ tone: 'error', title: errorTitle, description: formatActionError(error) });
        if (propagateError) throw error;
      } finally {
        pending.current = false;
        setBusy(false);
      }
    },
    [],
  );

  return { busy, run };
}
