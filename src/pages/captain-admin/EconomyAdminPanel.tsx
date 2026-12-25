import { OrbitPermission } from '@shared/permissions';
import { GlassButton } from '@lec-space/ui/button';
import { GlassTabs } from '@lec-space/ui/tabs';
import { Table } from '@lec-space/ui/table';
import { CopyButton } from '@lec-space/ui/copy-button';
import { notifyToast } from '@/services/orbitToast';
import { Tag } from '@lec-space/ui/tag';
import { Switch } from '@lec-space/ui/plain-switch';
import { Select } from '@lec-space/ui/plain-select';
import { Input, Textarea } from '@lec-space/ui/input';
import { OrbitModalDialog } from '@/components/ui';
import { Button } from '@lec-space/ui/plain-button';
import { useEffect, useState } from 'react';

import type { EconomyAsset, EconomyCredential, EconomyCredentialInput, EconomyIssuedCredential, EconomyOrder, EconomyResolveInput } from '@shared/economy';
import { EconomyTransferForm } from '@/components/EconomyTransferForm';
import { getOrbitClient } from '@/services/orbitClient';
import { orbitServerApi } from '@/services/orbitServerApi';
import { useSessionStore } from '@/stores/useOrbitStore';
import { AdminConfirm, AdminEmpty, AdminQueryState, useAdminAction, useAdminQuery } from './adminPanelShared';
import styles from './CaptainAdmin.module.css';
import surfaceStyles from '@/components/AdminSurface.module.css';

const sections = [
  { value: 'credentials', label: '小应用凭证' }, { value: 'orders', label: '争议订单仲裁' }, { value: 'grant', label: '活动手动发奖' },
];
const assets = { coin: '乐币', punch_minutes: '打卡分钟' };
const settleOptions = [{ value: 'win', label: '判定胜方' }, { value: 'draw', label: '平局' }, { value: 'refund', label: '退款' }];

export function EconomyAdminPanel() {
  const [section, setSection] = useState('credentials');
  return <div className={surfaceStyles.adminStack}>
    <GlassTabs aria-label="经济管理区" options={sections} value={section} onValueChange={setSection} />
    {section === 'credentials' && <Credentials />}
    {section === 'orders' && <Disputes />}
    {section === 'grant' && <EconomyTransferForm mode="grant" max={10000}
      onSubmit={(userId, amount, title, idempotencyKey) => orbitServerApi.grantEconomyCoins({ userId, amount, title, idempotencyKey })} />}
  </div>;
}

function Credentials() {
  const credentials = useAdminQuery(orbitServerApi.listEconomyCredentials, '加载小应用凭证失败', true, { permission: OrbitPermission.EconomyAdmin });
  const [editor, setEditor] = useState<EconomyCredential | 'new' | null>(null);
  const [revoking, setRevoking] = useState<EconomyCredential | null>(null);
  const [issued, setIssued] = useState<EconomyIssuedCredential | null>(null);
  const action = useAdminAction();
  const resolveCredentials = () => {
    if (credentials.data?.length) {
      return <Table className={styles.adminTable} aria-label="工坊应用凭证">
        <thead><tr><th>应用 ID</th><th>允许资产</th><th>单笔配额</th><th>每日订单上限</th><th>状态</th><th className={styles.adminActionsCol}>操作</th></tr></thead>
        <tbody>{credentials.data.map((value) => <tr key={value.appId}>
          <td data-label="应用 ID">{value.appId}</td><td data-label="允许资产">{value.allowedAssets.map((asset) => assets[asset]).join('、')}</td>
          <td data-label="单笔配额">{value.maxCoinPerOrder} 乐币 / {value.maxPunchPerOrder} 分钟</td>
          <td data-label="每日订单上限">{value.dailyOrderLimit}</td>
          <td data-label="状态"><Tag tone={value.status === 'active' ? 'success' : 'neutral'}>{(function getCredentialStatusLabel() {
            if (value.status === 'active') {
              return '有效';
            }
            if (value.status === 'revoked') {
              return '已吊销';
            }
            return value.status;
          })()}</Tag></td>
          <td data-label="操作"><div className={surfaceStyles.adminToolbar}>
            <Button className={styles.rowAction} size="sm" onClick={() => setEditor(value)}>轮换</Button>
            {value.status !== 'revoked' && <Button className={styles.rowDanger} size="sm" variant="destructive" onClick={() => setRevoking(value)}>吊销</Button>}
          </div></td>
        </tr>)}</tbody>
      </Table>;
    }
    return <AdminEmpty title="暂无已签发凭证" />;
  };
  return <div className={surfaceStyles.adminStack}>
    <div><GlassButton material="tinted" className={surfaceStyles.adminPrimary} size="sm" onClick={() => setEditor('new')}>签发 / 轮换凭证</GlassButton></div>
    <AdminQueryState {...credentials}>
      {resolveCredentials()}
    </AdminQueryState>
    {editor && <CredentialEditor credential={editor === 'new' ? undefined : editor} busy={action.busy}
      onClose={() => setEditor(null)} onSave={(appId, input) => void action.run(async () => {
        const result = await orbitServerApi.issueOrRotateEconomyCredential(appId, input);
        setEditor(null);
        if (result.secret) setIssued(result);
        credentials.reload();
      }, '签发凭证失败', '应用凭证已更新')} />}
    {revoking && <AdminConfirm title="确认吊销凭证" description={`吊销后，${revoking.appId} 的当前凭证将失效。`}
      confirmLabel="确认吊销" busy={action.busy} onClose={() => setRevoking(null)}
      onConfirm={() => void action.run(async () => {
        await orbitServerApi.revokeEconomyCredential(revoking.appId);
        setRevoking(null);
        credentials.reload();
      }, '吊销凭证失败', '凭证已吊销')} />}
    {issued && <OrbitModalDialog open title="复制新的应用密钥" description="密钥仅展示一次，关闭前请妥善保存。"
      onOpenChange={(open) => { if (!open) setIssued(null); }}
      footer={<><Button onClick={() => setIssued(null)}>关闭</Button>
        <CopyButton label="复制密钥" aria-label="复制密钥" value={issued.secret ?? ''} disabled={!issued.secret}
          copyText={window.orbit ? (text) => getOrbitClient().system.copyText(text) : undefined}
          onCopied={() => notifyToast({ tone: 'success', title: '密钥已复制' })}
          onError={() => notifyToast({ tone: 'error', title: '复制密钥失败' })} /></>}>
      <code className={styles.phase2Secret}>{issued.secret}</code>
    </OrbitModalDialog>}
  </div>;
}

const loadCredentialApps = () => orbitServerApi.listMiniApps();

function CredentialEditor({ credential, busy, onClose, onSave }: {
  credential?: EconomyCredential; busy: boolean; onClose: () => void;
  onSave: (appId: string, input: EconomyCredentialInput) => void;
}) {
  const [appId, setAppId] = useState(credential?.appId ?? '');
  const [allowed, setAllowed] = useState<EconomyAsset[]>(credential?.allowedAssets ?? ['coin']);
  const [coin, setCoin] = useState(String(credential?.maxCoinPerOrder ?? 50));
  const [minutes, setMinutes] = useState(String(credential?.maxPunchPerOrder ?? 30));
  const [daily, setDaily] = useState(String(credential?.dailyOrderLimit ?? 200));
  const apps = useAdminQuery(loadCredentialApps, '加载工坊应用失败', !credential, { permission: OrbitPermission.EconomyAdmin });
  const valid = appId.trim() && allowed.length > 0 && [[coin, 500], [minutes, 60], [daily, 2000]].every(([text, max]) =>
    /^\d+$/.test(String(text)) && Number(text) >= 1 && Number(text) <= Number(max));
  return <OrbitModalDialog open title="签发 / 轮换凭证" description="为已有应用轮换密钥会使旧密钥失效。"
    dismissible={!busy} onOpenChange={(open) => { if (!open) onClose(); }}
    footer={<><Button disabled={busy} onClick={onClose}>取消</Button>
      <Button variant="primary" disabled={!valid || busy} aria-busy={busy} onClick={() => onSave(appId.trim(), {
        allowedAssets: allowed, maxCoinPerOrder: Number(coin), maxPunchPerOrder: Number(minutes), dailyOrderLimit: Number(daily),
      })}>确认签发</Button></>}>
    <div className={surfaceStyles.adminStack}>
      {!credential && Boolean(apps.data?.length) && <label>选择工坊应用<Select
        value={apps.data?.some((item) => item.id === appId) ? appId : ''}
        options={(apps.data ?? []).map((item) => ({ value: item.id, label: item.name }))}
        onValueChange={(value) => { if (value !== null) setAppId(value); }} disabled={busy} placeholder="从工坊选择" /></label>}
      <label>应用 ID<Input value={appId} maxLength={64} onValueChange={setAppId} disabled={Boolean(credential) || busy} /></label>
      <div className={surfaceStyles.adminToolbar}>{(Object.keys(assets) as EconomyAsset[]).map((asset) =>
        <label key={asset} className={surfaceStyles.phase2Switch}>
          <Switch disabled={busy} checked={allowed.includes(asset)} onCheckedChange={(checked) =>
            setAllowed((current) => checked ? [...current, asset] : current.filter((value) => value !== asset))} />{assets[asset]}
        </label>)}</div>
      <div className={surfaceStyles.adminFields}>
        <label>单笔乐币上限<Input type="number" min={1} max={500} value={coin} onValueChange={setCoin} disabled={busy} /></label>
        <label>单笔打卡时长上限（分钟）<Input type="number" min={1} max={60} value={minutes} onValueChange={setMinutes} disabled={busy} /></label>
        <label>每日订单上限<Input type="number" min={1} max={2000} value={daily} onValueChange={setDaily} disabled={busy} /></label>
      </div>
    </div>
  </OrbitModalDialog>;
}

function Disputes() {
  const members = useSessionStore((state) => state.studioMembers);
  const refreshMembers = useSessionStore((state) => state.refreshStudioMembers);
  useEffect(() => { void refreshMembers(); }, [refreshMembers]);
  const memberById = new Map(members.map((member) => [member.id, member]));
  const participantLabel = (userId: string) => {
    const member = memberById.get(userId);
    const name = member?.name?.trim();
    const handle = member?.username?.trim();
    if (name && handle) return name + ' (@' + handle + ')';
    return name || (handle ? '@' + handle : userId);
  };
  const orders = useAdminQuery(orbitServerApi.listDisputedEconomyOrders, '加载争议订单失败', true, { permission: OrbitPermission.EconomyAdmin });
  const [selection, setSelection] = useState<{ order: EconomyOrder; force: boolean } | null>(null);
  return <div className={surfaceStyles.adminStack}>
    <AdminQueryState {...orders}>
      {orders.data?.length ? <ul className={surfaceStyles.adminDetailList}>{orders.data.map((order) => <li key={order.orderId}>
        <div className={surfaceStyles.adminStack}>
          <strong>{order.title}</strong><span>{order.orderId} · {order.appId}</span>
          <div className={surfaceStyles.adminToolbar}><Tag tone="warning">{order.amount} {assets[order.asset]}</Tag>
            <time>{new Date(order.createdAt).toLocaleString('zh-CN')}</time></div>
          <span>参与方：{order.participants.map((participant) => participantLabel(participant.userId)).join('、') || '—'}</span>
          <span>争议原因：{order.summary || '—'}</span>
          <div className={surfaceStyles.adminToolbar}>
            <Button size="sm" onClick={() => setSelection({ order, force: false })}>裁决订单</Button>
            <Button size="sm" variant="destructive" onClick={() => setSelection({ order, force: true })}>强制退款</Button>
          </div>
        </div>
      </li>)}</ul> : <AdminEmpty title="暂无争议订单" />}
    </AdminQueryState>
    {selection && <OrderDecision {...selection} participantLabel={participantLabel} onClose={() => setSelection(null)}
      onSaved={() => { setSelection(null); orders.reload(); }} />}
  </div>;
}

function OrderDecision({ order, force, participantLabel, onClose, onSaved }: {
  order: EconomyOrder; force: boolean; participantLabel: (userId: string) => string; onClose: () => void; onSaved: () => void;
}) {
  const [result, setResult] = useState<EconomyResolveInput['result']>('refund');
  const [winner, setWinner] = useState('');
  const [note, setNote] = useState('');
  const action = useAdminAction();
  return <OrbitModalDialog open title={force ? '确认强制退款' : '确认裁决订单'} description={`${order.title} · ${order.amount} ${assets[order.asset]}`}
    dismissible={!action.busy} onOpenChange={(open) => { if (!open) onClose(); }}
    footer={<><Button onClick={onClose} disabled={action.busy}>取消</Button>
      <Button variant="destructive" aria-busy={action.busy} disabled={!force && result === 'win' && !winner || action.busy}
        onClick={() => void action.run(async () => {
          if (force) await orbitServerApi.forceRefundEconomyOrder(order.orderId, note.trim());
          else await orbitServerApi.resolveEconomyOrder(order.orderId, {
            result, note: note.trim() || undefined, winnerUserId: result === 'win' ? winner : undefined,
          });
          onSaved();
        }, '更新订单失败', '订单已处理')}>{force ? '确认退款' : '确认裁决'}</Button></>}>
    <div className={surfaceStyles.adminStack}>
      {!force && <label>裁决结果<Select disabled={action.busy} options={settleOptions} value={result}
        onValueChange={(value) => setResult(value === 'win' || value === 'draw' ? value : 'refund')} /></label>}
      {!force && result === 'win' && <label>胜方<Select disabled={action.busy} value={winner} onValueChange={(value) => { if (value !== null) setWinner(value); }}
        options={order.participants.map((participant) => ({ value: participant.userId, label: participantLabel(participant.userId) }))} /></label>}
      <label>说明<Textarea disabled={action.busy} rows={3} maxLength={200} value={note} onValueChange={setNote} /></label>
    </div>
  </OrbitModalDialog>;
}
