import { OrbitAlertDialog } from '@/components/ui';
import { Callout } from '@lec-space/ui/callout';
import { Field, FieldLabel } from '@lec-space/ui/field';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { Input, Textarea } from '@lec-space/ui/input';
import { MemberCombobox } from '@/components/MemberCombobox';
import { useSessionStore } from '@/stores/useOrbitStore';
import { notifyToast } from '@/services/orbitToast';
import styles from '@/components/AdminSurface.module.css';

/** 队长发奖和成员打赏共用整数乐币输入，max 来自当前账户及服务端限额。 */
export function EconomyTransferForm({ mode, max, onSubmit }: {
  mode: 'grant' | 'tip';
  max: number;
  onSubmit: (userId: string, amount: number, description: string, idempotencyKey: string) => Promise<void>;
}) {
  const members = useSessionStore((state) => state.studioMembers);
  const subject = useSessionStore((state) => state.auth.profile?.subject);
  const loading = useSessionStore((state) => state.studioMembersLoading);
  const loadError = useSessionStore((state) => state.studioMembersError);
  const refresh = useSessionStore((state) => state.refreshStudioMembers);
  const [target, setTarget] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [confirm, setConfirm] = useState(false);
  // 网络失败重试复用同一笔转赠的键，修改收款人、金额或备注时才重置。
  const idempotencyKey = useRef<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
  const resolveConfirmDescription = () => {
    if (recipient) {
      if (mode === 'tip') {
        return `向 ${recipient.name}${recipient.username ? `（@${recipient.username}）` : ''} 打赏 ${coins} 乐币。实际到账金额按平台规则结算。留言：${description.trim()}`;
      }
      return `向 ${recipient.name}${recipient.username ? `（@${recipient.username}）` : ''} 发放 ${coins} 乐币。备注：${description.trim()}`;
    }
    return '';
  };
  const confirmDescription = resolveConfirmDescription();

  return <div className={styles.adminSurface} style={{ fontVariantNumeric: 'tabular-nums' }}>
    <MemberCombobox label={mode === 'grant' ? '获奖成员' : '收款成员'} value={target} disabled={busy}
      onChange={(value) => { idempotencyKey.current = undefined; setTarget(value); }} options={options} />
    {loading && <p role="status" className={styles.adminHint}>正在加载工作室成员…</p>}
    {loadError && <div className={styles.adminToolbar}><Callout tone="danger">{loadError}</Callout>
      <Button size="sm" onClick={() => void refresh(true)}>重试</Button></div>}
    <Field><FieldLabel>乐币数额</FieldLabel><Input aria-label="乐币数额" type="number" min={1} max={max} step={1} value={amount} disabled={busy}
      onValueChange={(value) => { idempotencyKey.current = undefined; setAmount(value); }} /></Field>
    <Field><FieldLabel>{mode === 'grant' ? '发放理由（公开审计）' : '打赏留言'}</FieldLabel><Textarea aria-label={mode === 'grant' ? '发放理由（公开审计）' : '打赏留言'} rows={3} maxLength={120} value={description} disabled={busy}
      onValueChange={(value) => { idempotencyKey.current = undefined; setDescription(value); }} /></Field>
    <div><Button variant="primary" disabled={!valid || busy} onClick={() => { setError(null); setConfirm(true); }}>{label}</Button></div>
    {confirm && recipient && <OrbitAlertDialog open confirmVariant="primary" title={`确认${label}`}
      description={confirmDescription}
      confirmLabel={`确认${label}`} error={error} onOpenChange={setConfirm}
      onConfirm={async () => {
        if (!valid || busy) return;
        setBusy(true);
        setError(null);
        idempotencyKey.current ??= crypto.randomUUID();
        try {
          await onSubmit(recipient.id, coins, description.trim(), idempotencyKey.current);
          idempotencyKey.current = undefined;
          setAmount('');
          setDescription('');
          notifyToast({ tone: 'success', title: label + '成功' });
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : label + '失败');
          throw cause;
        } finally {
          setBusy(false);
        }
      }} />}
  </div>;
}
