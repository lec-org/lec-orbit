import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Dialog, Empty, Input, Message } from '@lec-space/liquidglass';
import { getCurrentIsoWeek, getCurrentPunchIsoWeek, isoWeekToMondayKey, formatReadableDuration } from '@shared/punch';
import { notifyToast } from '@/services/orbitToast';
import { PunchApiError } from '@/services/punchApi';
import { OrbitHttpError } from '@/services/dutySync';
import styles from '@/components/AdminSurface.module.css';

export function notifyAdminError(title: string, error: unknown): string {
  const status = error instanceof PunchApiError || error instanceof OrbitHttpError ? error.status : undefined;
  const description = status === 401
    ? '登录已失效，请重新登录后再试。'
    : status === 403
      ? (error instanceof Error && error.message) || '当前账号没有权限执行此操作。'
      : error instanceof Error ? error.message : '请稍后重试。';
  notifyToast({ tone: 'error', title, description });
  return description;
}

export function useAdminQuery<T>(load: () => Promise<T>, errorTitle: string, enabled = true) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ load: typeof load; revision: number; data?: T; error?: string }>();

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    load().then(
      (data) => {
        if (active) setResult({ load, revision, data });
      },
      (error: unknown) => {
        if (active) setResult({ load, revision, error: notifyAdminError(errorTitle, error) });
      },
    );
    return () => { active = false; };
  }, [load, revision, errorTitle, enabled]);

  const current = enabled && result?.load === load && result.revision === revision ? result : undefined;
  return {
    data: current?.data,
    error: current?.error,
    loading: enabled && !current,
    reload: () => setRevision((previous) => previous + 1),
  };
}

export function useAdminAction() {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  const run = async (task: () => Promise<void>, errorTitle: string, successTitle?: string) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await task();
      if (successTitle) notifyToast({ tone: 'success', title: successTitle });
    } catch (error) {
      notifyAdminError(errorTitle, error);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return { busy, run };
}

export function AdminQueryState({ loading, error, reload, children }: {
  loading: boolean;
  error?: string;
  reload: () => void;
  children: ReactNode;
}) {
  if (loading) return <p role="status" className={styles.adminHint}>正在加载…</p>;
  if (error) {
    return <div className={styles.adminStack}>
      <Message tone="error">{error}</Message>
      <div><Button size="small" onClick={reload}>重试</Button></div>
    </div>;
  }
  return <>{children}</>;
}

export function AdminEmpty({ title }: { title: string }) {
  return <Empty title={title} />;
}

export function AdminConfirm({ title, description, confirmLabel, busy, onClose, onConfirm }: {
  title: string;
  description: string;
  confirmLabel: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open title={title} description={description} dismissible={!busy}
      onOpenChange={(open) => { if (!open) onClose(); }}
      footer={<>
        <Button disabled={busy} onClick={onClose}>取消</Button>
        <Button destructive variant="filled" loading={busy} onClick={onConfirm}>{confirmLabel}</Button>
      </>}
    />
  );
}

export function AdminWeekPicker({ week, onChange, label = '周次' }: {
  week: string;
  onChange: (week: string) => void;
  label?: string;
}) {
  const shift = (days: number) => {
    const monday = new Date(isoWeekToMondayKey(week) + 'T12:00:00');
    monday.setDate(monday.getDate() + days);
    onChange(getCurrentIsoWeek(monday));
  };
  return (
    <div className={styles.adminToolbar} role="group" aria-label={label}>
      <Button size="small" onClick={() => shift(-7)}>上一周</Button>
      <Input type="week" aria-label={label} value={week} onValueChange={(value) => {
        if (isoWeekToMondayKey(value)) onChange(value);
      }} />
      <Button size="small" onClick={() => onChange(getCurrentPunchIsoWeek())}>本周</Button>
      <Button size="small" onClick={() => shift(7)}>下一周</Button>
    </div>
  );
}

export function formatAdminTime(value?: string | null) {
  return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—';
}

export function formatAdminAdjustment(seconds: number) {
  if (!seconds) return '0 分钟';
  const magnitude = Math.abs(seconds);
  const display = magnitude < 60 ? `${magnitude} 秒` : formatReadableDuration(magnitude);
  return `${seconds > 0 ? '+' : '−'}${display}`;
}
