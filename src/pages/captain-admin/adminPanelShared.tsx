import { canAccessAdminWorkspace, hasOrbitPermission, type OrbitPermission } from '@shared/permissions';
import { orbitQueries, queryKey } from '@/services/queryCache';
import { useSessionStore, selectAccountScope } from '@/stores/useOrbitStore';
import { Spinner } from '@lec-space/ui/progress';
import { Skeleton } from '@lec-space/ui/skeleton';
import { Callout } from '@lec-space/ui/callout';
import { Calendar } from '@lec-space/ui/calendar';
import { parseIsoWeek, isoDateToWeekInfo } from '@lec-space/ui/date-picker';
import { GlassPopover, GlassPopoverTrigger, GlassPopoverContent } from '@lec-space/ui/popover';
import { CalendarDays } from 'lucide-react';
import { Empty } from '@lec-space/ui/empty';
import { OrbitAlertDialog } from '@/components/ui';
import { Button } from '@lec-space/ui/plain-button';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

import { getCurrentIsoWeek, getCurrentPunchIsoWeek, isoWeekToMondayKey } from '@shared/punch';
import { notifyToast } from '@/services/orbitToast';
import { PunchApiError } from '@/services/punchApi';
import { OrbitHttpError } from '@/services/dutySync';

export { formatAdminAdjustment } from '@shared/punch';
import styles from '@/components/AdminSurface.module.css';

export function notifyAdminError(title: string, error: unknown): string {
  const status = error instanceof PunchApiError || error instanceof OrbitHttpError ? error.status : undefined;
  const resolveDescription = () => {
    if (status === 401) {
      return '登录已失效，请重新登录后再试。';
    }
    if (status === 403) {
      return (error instanceof Error && error.message) || '当前账号没有权限执行此操作。';
    }
    if (error instanceof Error) {
      return error.message;
    }
    return '请稍后重试。';
  };
  const description = resolveDescription();
  notifyToast({ tone: 'error', title, description });
  return description;
}

interface AdminQueryOptions {
  permission?: OrbitPermission;
  /** 第一项是可定向失效的业务域，其余项是周次、分页等请求参数。 */
  cacheKey?: readonly [string, ...unknown[]];
  /** 省略时只合并在途读取，不保存结果。 */
  ttlMs?: number;
}

export function useAdminQuery<T>(
  load: (isCurrent: () => boolean) => Promise<T>, errorTitle: string, requested = true, { permission, cacheKey, ttlMs = 0 }: AdminQueryOptions = {},
) {
  const scope = useSessionStore(selectAccountScope);
  const authorized = useSessionStore(({ auth }) =>
    permission ? hasOrbitPermission(auth, permission) : canAccessAdminWorkspace(auth));
  const enabled = requested && authorized;
  const domain = authorized && cacheKey ? 'admin/' + cacheKey[0] : undefined;
  const key = domain && cacheKey && queryKey(scope, domain, cacheKey.slice(1));
  const [revision, setRevision] = useState(0);
  const force = useRef(false);
  const [result, setResult] = useState<{ scope: string; load: typeof load; revision: number; data?: T; error?: string }>();
  const snapshot = () => enabled && key ? orbitQueries.peek<T>(key) : undefined;
  const cached = useSyncExternalStore(orbitQueries.subscribe, snapshot, snapshot);

  useEffect(() => {
    if (!enabled) return;
    let mounted = true;
    const release = key ? orbitQueries.retain(key) : undefined;
    const task = key ? orbitQueries.read(key, load, ttlMs, force.current) : load(() => mounted);
    force.current = false;
    task.then(
      data => { if (mounted) setResult({ scope, load, revision, data }); },
      error => { if (mounted) setResult({ scope, load, revision, error: notifyAdminError(errorTitle, error) }); },
    );
    const unsubscribe = domain && orbitQueries.onInvalidate(domain, () => {
      mounted = false;
      setRevision(previous => previous + 1);
    });
    return () => { mounted = false; release?.(); if (unsubscribe) unsubscribe(); };
  }, [scope, domain, key, load, revision, errorTitle, enabled, ttlMs]);

  const current = enabled && result?.scope === scope && result.load === load && result.revision === revision ? result : undefined;
  return {
    data: key && ttlMs ? cached?.value : current?.data,
    error: cached ? undefined : current?.error,
    loading: enabled && !cached && !current,
    reload: () => { force.current = true; setRevision(previous => previous + 1); },
  };
}

export function useAdminAction() {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  const run = async (task: () => Promise<void>, errorTitle: string, successTitle?: string, propagateError = false) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await task();
      if (successTitle) notifyToast({ tone: 'success', title: successTitle });
    } catch (error) {
      notifyAdminError(errorTitle, error);
      if (propagateError) throw error;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return { busy, run };
}

/** 根据当前请求展示加载、错误重试或已加载的内容。 */
export function AdminQueryState({ loading, error, reload, children }: {
  loading: boolean;
  error?: string;
  reload: () => void;
  children: ReactNode;
}) {
  if (loading) return <div className={styles.adminStack}><Spinner label="正在加载" /><Skeleton /></div>;
  if (error) {
    return <div className={styles.adminStack}>
      <Callout tone="danger">{error}</Callout>
      <div><Button size="sm" onClick={reload}>重试</Button></div>
    </div>;
  }
  return <>{children}</>;
}

export function AdminEmpty({ title }: { title: string }) {
  return <Empty title={title} />;
}

/** 提交期间禁止重复操作，成功后由调用方关闭。 */
export function AdminConfirm({ title, description, confirmLabel, destructive = true, requireSlideToConfirm, busy, onClose, onConfirm }: {
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  requireSlideToConfirm?: boolean;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
}) {
  return (
    <OrbitAlertDialog open title={title} description={description} confirmLabel={confirmLabel}
      requireSlideToConfirm={requireSlideToConfirm} confirmVariant={destructive ? 'destructive' : 'primary'} busy={busy}
      onOpenChange={(open) => { if (!open && !busy) onClose(); }} onConfirm={onConfirm} />
  );
}

export function AdminWeekPicker({ week, onChange, label = '周次' }: {
  week: string;
  onChange: (week: string) => void;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const info = parseIsoWeek(week);
  const shift = (days: number) => {
    const monday = new Date(isoWeekToMondayKey(week) + 'T12:00:00');
    monday.setDate(monday.getDate() + days);
    onChange(getCurrentIsoWeek(monday));
  };
  return (
    <div className={styles.weekControls} role="group" aria-label={label}>
      <Button size="sm" onClick={() => shift(-7)}>上一周</Button>
      <GlassPopover open={open} onOpenChange={setOpen}>
        <GlassPopoverTrigger data-glass-fill="" className={styles.weekTrigger} aria-label={label}>
          <CalendarDays size={14} aria-hidden="true" />
          {info ? `${info.year} 年第 ${info.week} 周（${info.startDate.slice(5)}–${info.endDate.slice(5)}）` : '选择周次'}
        </GlassPopoverTrigger>
        <GlassPopoverContent over="edge" side="bottom" align="start" aria-label="选择考勤周次">
          <Calendar size="sm" bordered={false} weekStartsOn={1} value={info?.startDate ?? null}
            defaultMonth={info?.startDate.slice(0, 7)} onValueChange={(date) => {
              const selected = typeof date === 'string' && isoDateToWeekInfo(date);
              if (selected) { onChange(selected.isoWeek); setOpen(false); }
            }} />
        </GlassPopoverContent>
      </GlassPopover>
      <Button size="sm" onClick={() => onChange(getCurrentPunchIsoWeek())}>本周</Button>
      <Button size="sm" onClick={() => shift(7)}>下一周</Button>
    </div>
  );
}

export function formatAdminTime(value?: string | null) {
  return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—';
}
