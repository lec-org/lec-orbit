import { useEffect, useRef, useState } from 'react';
import { Button, Input, TextArea } from '@lec-space/liquidglass';
import { MemberCombobox } from '@/components/MemberCombobox';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { AdminConfirm, useAdminAction } from '@/pages/captain-admin/adminPanelShared';
import styles from '@/components/AdminSurface.module.css';

export function EconomyTransferForm({ mode, max, onSubmit }: {
  mode: 'grant' | 'tip';
  max: number;
  onSubmit: (userId: string, amount: number, description: string, idempotencyKey: string) => Promise<void>;
}) {
  const members = useOrbitStore((state) => state.studioMembers);
  const subject = useOrbitStore((state) => state.auth.profile?.subject);
  const loading = useOrbitStore((state) => state.studioMembersLoading);
  const loadError = useOrbitStore((state) => state.studioMembersError);
  const refresh = useOrbitStore((state) => state.refreshStudioMembers);
  const [target, setTarget] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [confirm, setConfirm] = useState(false);
  const idempotencyKey = useRef<string | undefined>(undefined);
  const action = useAdminAction();
  const label = mode === 'grant' ? '发放奖励' : '打赏成员';
  useEffect(() => { void refresh(); }, [refresh]);
  const options = members.filter((member) => mode === 'grant' || member.id !== subject).map((member) => ({
    id: member.id,
    name: member.name || member.username || member.id,
    username: member.username || undefined,
    enrollYear: member.enrollYear ?? undefined,
    avatar: member.avatar,
  }));
  const recipient = options.find((member) => member.id === target);
  const coins = /^\d+$/.test(amount.trim()) ? Number(amount) : 0;
  const valid = recipient && Number.isSafeInteger(coins) && coins >= 1 && coins <= max && description.trim();
  const confirmDescription = recipient
    ? mode === 'tip'
      ? `向 ${recipient.name}${recipient.username ? `（@${recipient.username}）` : ''} 打赏 ${coins} 乐币（实际到账按平台规则结算）。备注：${description.trim()}`
      : `向 ${recipient.name}${recipient.username ? `（@${recipient.username}）` : ''} 发放 ${coins} 乐币。备注：${description.trim()}`
    : '';

  return <div className={styles.adminSurface}>
    <MemberCombobox label={mode === 'grant' ? '获奖成员' : '收款成员'} value={target}
      onChange={(value) => { idempotencyKey.current = undefined; setTarget(value); }} options={options} />
    {loading && <p role="status" className={styles.adminHint}>正在加载工作室成员…</p>}
    {loadError && <div className={styles.adminToolbar}><p className={styles.adminHint}>{loadError}</p>
      <Button size="small" onClick={() => void refresh(true)}>重试</Button></div>}
    <label>乐币数额<Input type="number" min={1} max={max} step={1} value={amount}
      onValueChange={(value) => { idempotencyKey.current = undefined; setAmount(value); }} /></label>
    <label>{mode === 'grant' ? '公开审计理由' : '打赏留言'}<TextArea rows={3} maxLength={120} value={description}
      onValueChange={(value) => { idempotencyKey.current = undefined; setDescription(value); }} /></label>
    <div><Button variant="filled" disabled={!valid || action.busy} onClick={() => setConfirm(true)}>{label}</Button></div>
    {confirm && recipient && <AdminConfirm title={`确认${label}`}
      description={confirmDescription}
      confirmLabel={`确认${label}`} busy={action.busy} onClose={() => setConfirm(false)}
      onConfirm={() => { if (valid) void action.run(async () => {
        idempotencyKey.current ??= crypto.randomUUID();
        await onSubmit(recipient.id, coins, description.trim(), idempotencyKey.current);
        idempotencyKey.current = undefined;
        setConfirm(false);
        setAmount('');
        setDescription('');
      }, `${label}失败`, `${label}成功`); }} />}
  </div>;
}
