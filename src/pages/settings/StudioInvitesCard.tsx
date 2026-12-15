import { InviteCodeState } from '../../shared/business-enums';
import { CopyButton } from '@lec-space/ui/copy-button';
import { Tag } from '@lec-space/ui/tag';
import { Callout } from '@lec-space/ui/callout';
import { Input, Textarea } from '@lec-space/ui/input';
import { Card } from '@lec-space/ui/plain-card';
import { Button } from '@lec-space/ui/plain-button';
import { useEffect, useRef, useState, type FormEvent } from 'react';

import { getOrbitEndpoints } from '@shared/env';
import type { StudioInvite } from '@shared/ipc';
import { getOrbitClient } from '@/services/orbitClient';
import styles from './Settings.module.css';

const statusLabel = { active: '生效中', expired: '已过期', revoked: '已作废', exhausted: '已用完' };
const messageOf = (error: unknown) => error instanceof Error && error.message
  ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
  : '邀请码操作失败，请重试。';

export function StudioInvitesCard() {
  const api = getOrbitClient().auth;
  const [items, setItems] = useState<StudioInvite[] | null>(null);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState<string | null>('list');
  const busy = pending !== null;
  const locked = useRef(false);
  const mounted = useRef(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [label, setLabel] = useState('');
  const [uses, setUses] = useState('25');
  const [days, setDays] = useState('14');
  const [whitelist, setWhitelist] = useState('');
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let current = true;
    mounted.current = true;
    locked.current = true;
    setPending('list');
    setNotice('');
    setError('');
    setItems(null);
    api.listStudioInvites().then(list => { if (current) setItems(list); })
      .catch(error => { if (current) setError(messageOf(error)); })
      .finally(() => { if (current) finish(); });
    return () => { current = false; mounted.current = false; };
  }, [api, revision]);

  function begin(action: string) {
    if (locked.current) return false;
    locked.current = true;
    setPending(action);
    setNotice('');
    setError('');
    return true;
  }

  function finish() {
    if (!mounted.current) return;
    locked.current = false;
    setPending(null);
  }

  function refresh() {
    if (begin('list')) setRevision(n => n + 1);
  }

  function failedMutation(cause: unknown) {
    if (!mounted.current) return;
    setError(messageOf(cause));
  }

  /** 创建和列表复制共用相同的注册链接及 Electron 剪贴板。 */
  function inviteUrl(code: string) {
    const url = new URL('/join', getOrbitEndpoints().ssoEndpoint);
    url.searchParams.set('invite', code);
    return url.href;
  }

  async function writeLink(text: string) {
    if (window.orbit) await getOrbitClient().system.copyText(text);
    else await navigator.clipboard.writeText(text);
  }

  async function copy(code: string) {
    const url = inviteUrl(code);
    try {
      await writeLink(url);
      if (mounted.current) setNotice(`已复制 ${code} 的注册链接，可发送给受邀人。`);
    } catch {
      if (mounted.current) setNotice(`请手动复制注册链接：${url}`);
    }
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (busy || !items) return;
    if (!label.trim()) { setError('请填写批次名称。'); return; }
    if (!begin('create')) return;
    try {
      const invite = await api.createStudioInvite({ label: label.trim(), maxUses: uses ? Number(uses) : null,
        expiresInDays: days ? Number(days) : null, allowedStudentNumbers: whitelist.trim() || null });
      if (!mounted.current) return;
      if (invite === null) return setItems(null);
      setItems(list => [invite, ...(list ?? [])]);
      setLabel('');
      setWhitelist('');
      await copy(invite.code);
    } catch (error) { failedMutation(error); }
    finally { finish(); }
  }

  async function revoke(id: string) {
    if (!begin(`revoke:${id}`)) return;
    try {
      const updated = await api.revokeStudioInvite(id);
      if (!mounted.current) return;
      if (updated === null) return setItems(null);
      setItems(list => list?.map(item => item.id === id ? updated : item) ?? null);
      setNotice(`已作废 ${updated.code}。`);
    } catch (error) { failedMutation(error); }
    finally { finish(); }
  }

  if (items === null) {
    if (!error) return null;
    return <Card title="工作室邀请码">
      <div className={styles.settingList}>
        <Callout tone="danger">{error}</Callout>
        <Button disabled={busy} onClick={refresh}>重试</Button>
      </div>
    </Card>;
  }

  // 仅在列表获准后展示展开入口，刷新时保留原来的展开状态和表单内容。
  return <details className={styles.invitePanel} open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>工作室邀请码</summary>
    {expanded && <div className={styles.settingList}>
    <span className={styles.settingDesc}>为录取批次生成注册链接，复制后发送给受邀人。</span>
    <form className={styles.dialogForm} onSubmit={create}>
      <label className={styles.field}>批次名称<Input required maxLength={128} value={label} disabled={busy} placeholder="例如：2026 级秋季招新" onValueChange={setLabel} /></label>
      <div className={styles.inviteLimits}>
      <label className={styles.field}>次数上限（留空不限）<Input type="number" min={1} max={500} value={uses} disabled={busy} onValueChange={setUses} /></label>
      <label className={styles.field}>有效天数（留空长期有效）<Input type="number" min={1} max={365} value={days} disabled={busy} onValueChange={setDays} /></label>
      </div>
      <label className={styles.field}>预录取学号白名单（选填）<Textarea rows={2} placeholder="12 位学号，以逗号或换行分隔" value={whitelist} disabled={busy} onValueChange={setWhitelist} /></label>
      <div className={styles.accountActions}>
        <Button type="submit" variant="primary" aria-busy={pending === 'create'} disabled={busy}>生成邀请码并复制注册链接</Button>
        <Button aria-busy={pending === 'list'} disabled={busy} onClick={refresh}>刷新列表</Button>
      </div>
    </form>
    {error && <Callout tone="danger">{error}</Callout>}
    {notice && <Callout className={styles.inviteNotice}>{notice}</Callout>}
    {items.length === 0 && <span className={styles.settingDesc}>暂无已创建的邀请码</span>}
    <div className={styles.socialList}>{items.map(item => <div className={styles.socialRow} key={item.id}>
      <div className={styles.socialInfo}>
        <div className={styles.socialTitleRow}><strong className={styles.inviteLabel}>{item.label}</strong><Tag tone={item.status === InviteCodeState.Active ? 'success' : 'neutral'}>{statusLabel[item.status]}</Tag></div>
        <code>{item.code}</code>
        <span className={styles.settingDesc}>已用 {item.usedCount} / {item.maxUses ?? '不限'} · {item.expiresAt ? `有效期至 ${new Date(item.expiresAt).toLocaleDateString('zh-CN')}` : '长期有效'}{item.allowedStudentNumbers.length > 0 && ` · 白名单 ${item.allowedStudentNumbers.length} 人`}</span>
      </div>
      {item.status === InviteCodeState.Active && <div className={styles.accountActions}>
        <CopyButton label="复制注册链接" aria-label="复制注册链接" value={() => inviteUrl(item.code)} disabled={busy}
          onClick={event => { if (!begin('copy')) event.preventDefault(); }} copyText={writeLink}
          onCopied={() => { if (mounted.current) setNotice('已复制 ' + item.code + ' 的注册链接，可发送给受邀人。'); finish(); }}
          onError={() => { if (mounted.current) setNotice('请手动复制注册链接：' + inviteUrl(item.code)); finish(); }} />
        <Button size="sm" variant="destructive" aria-busy={pending === `revoke:${item.id}`} disabled={busy} onClick={() => void revoke(item.id)}>作废</Button>
      </div>}
    </div>)}</div>
    </div>}
  </details>;
}
