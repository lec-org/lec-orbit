import { GlassButton } from '@lec-space/ui/button';
import { Empty } from '@lec-space/ui/empty';
import { Skeleton } from '@lec-space/ui/progress';
import { Statistic } from '@lec-space/ui/statistic';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { OrbitModalDialog } from '@/components/ui';
import { Callout } from '@lec-space/ui/callout';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Select } from '@lec-space/ui/plain-select';
import { Tag } from '@lec-space/ui/tag';
import type { EconomyAsset } from '@shared/economy';
import { orbitServerApi } from '@/services/orbitServerApi';
import { usePunchStore, useSessionStore } from '@/stores/useOrbitStore';
import { formatAdminTime } from '@/pages/captain-admin/adminPanelShared';
import { usePersonalQuery } from '@/pages/settings/usePersonalResource';
import { EconomyTransferForm } from './EconomyTransferForm';
import styles from '@/components/AdminSurface.module.css';

const assets = { coin: '乐币', punch_minutes: '打卡分钟' };
const sections = [
  { value: 'ledger', label: '钱包账单' }, { value: 'orders', label: '交易订单' }, { value: 'tip', label: '打赏成员' },
];
const orderTypeLabels: Record<string, string> = {
  miniapp_spend: '应用消费',
  p2p_tip: '乐币打赏',
  escrow_wager: '托管赌约',
  bounty_escrow: '悬赏托管',
  pool_escrow: '多人奖池',
};
const statusLabels: Record<string, string> = {
  pending_accept: '待接受', expired: '已过期', locked: '托管中', disputed: '争议中', settled: '已结算', refunded: '已退款', cancelled: '已取消',
};

export function EconomyWalletDialog() {
  const [open, setOpen] = useState(false);
  return <>
    <GlassButton material="tinted" size="sm" onClick={() => setOpen(true)}>钱包账单 / 打赏</GlassButton>
    {open && <WalletView onClose={() => setOpen(false)} />}
  </>;
}

/** 钱包、账单和订单独立加载，失败时只重试当前查询。 */
function WalletQueryState({ loading, error, reload, children }: { loading: boolean; error?: string; reload: () => void; children: ReactNode }) {
  if (loading) return <Skeleton height={48} aria-label="正在加载钱包数据" />;
  if (error) return <Callout tone="danger" action={<Button size="sm" onClick={reload}>重试</Button>}>{error}</Callout>;
  return <>{children}</>;
}

const loadMyWallet = () => orbitServerApi.getMyEconomyWallet();
const loadWalletOrders = () => orbitServerApi.listMyEconomyOrders();

function WalletView({ onClose }: { onClose: () => void }) {
  const [section, setSection] = useState('ledger');
  const [asset, setAsset] = useState('all');
  const signedIn = useSessionStore((state) => state.auth.authenticated);
  // 个人钱包、账单与交易订单面向所有已登录成员开放，不能复用仅限管理员工作台的 useAdminQuery
  const wallet = usePersonalQuery(loadMyWallet, '加载钱包失败', signedIn);
  const loadLedger = useCallback(() => orbitServerApi.listMyEconomyLedger({
    asset: asset === 'all' ? undefined : asset as EconomyAsset, limit: 100,
  }), [asset]);
  const ledger = usePersonalQuery(loadLedger, '加载钱包账单失败', signedIn && section === 'ledger');
  const reloadWallet = wallet.reload;
  const reloadLedger = ledger.reload;
  useEffect(() => {
    function refresh() {
      reloadWallet();
      if (section === 'ledger') reloadLedger();
    }
    window.addEventListener('orbit:wallet-changed', refresh);
    return () => window.removeEventListener('orbit:wallet-changed', refresh);
  }, [reloadWallet, reloadLedger, section]);
  const orders = usePersonalQuery(loadWalletOrders, '加载交易订单失败', signedIn && section === 'orders');
  const refreshCardGame = usePunchStore((state) => state.refreshCardGame);
  const info = wallet.data;
  const tipLimit = info ? Math.min(info.coinBalance, info.quotas.maxCoinPerOrder, info.quotas.dailyCoinRemaining) : 0;
  const resolveWalletView = () => {
    if (ledger.data?.length) {
      return <ul className={styles.adminDetailList}>
        {ledger.data.map((item) => <li className={styles.phase2WalletRow} key={item.entryId}>
          <div><strong>{item.title}</strong><p className={styles.adminHint}>{item.appId} · {formatAdminTime(item.createdAt)}</p></div>
          <Tag tone={item.delta < 0 ? 'danger' : 'success'}>{item.delta > 0 ? '+' : ''}{item.delta} {assets[item.asset]}</Tag>
        </li>)}
      </ul>;
    }
    return <Empty title="暂无账单记录" />;
  };
  return <OrbitModalDialog open title="乐币钱包" size="lg" onOpenChange={(open) => { if (!open) onClose(); }}
    transitionKey={section}
    transitionPending={ledger.loading || orders.loading}
    footer={<Button onClick={onClose}>关闭</Button>}>
    <div className={styles.adminStack} style={{ fontVariantNumeric: 'tabular-nums' }}>
      <WalletQueryState {...wallet}>{info && <div className={styles.phase2Metrics}>
        <Statistic size="sm" label="可用乐币" value={info.coinBalance} suffix="乐币" />
        <Statistic size="sm" label="冻结乐币" value={info.frozenCoins} suffix="乐币" />
        <Statistic size="sm" label="累计获得" value={info.lifetimeEarnedCoins} suffix="乐币" />
        <Statistic size="sm" label="本周打卡交易" value={info.weeklyTradeMinutes} suffix="分钟" />
        <Statistic size="sm" label="本周还可转入" value={info.quotas.weeklyPunchGainRemaining} suffix="分钟" />
        <Statistic size="sm" label="本周还可转出" value={info.quotas.weeklyPunchLossRemaining} suffix="分钟" />
        <Statistic size="sm" label="今日剩余乐币额度" value={info.quotas.dailyCoinRemaining} suffix="乐币" />
      </div>}</WalletQueryState>
      <SegmentedControl options={sections} value={section} onValueChange={setSection} />
      {section === 'ledger' && <div className={styles.adminStack}>
        <div className={styles.adminToolbar}><Select aria-label="筛选账单资产" value={asset} onValueChange={(value) => { if (value !== null) setAsset(value); }}
          options={[{ value: 'all', label: '全部资产' }, { value: 'coin', label: '乐币' }, { value: 'punch_minutes', label: '打卡分钟' }]} /></div>
        <WalletQueryState {...ledger}>{resolveWalletView()}</WalletQueryState>
      </div>}
      {section === 'orders' && <WalletQueryState {...orders}>{orders.data?.length ? <ul className={styles.adminDetailList}>
        {orders.data.map((order) => {
          const typePrefix = order.orderType ? `${orderTypeLabels[order.orderType] ?? order.orderType} · ` : '';
          return <li className={styles.phase2WalletRow} key={order.orderId}>
            <div><strong>{order.title}</strong><p className={styles.adminHint}>{typePrefix}{order.appId} · {formatAdminTime(new Date(order.createdAt).toISOString())}</p>
              <p className={styles.adminHint}>{order.orderId}{order.summary && ` · ${order.summary}`}</p></div>
            <Tag tone="neutral">{statusLabels[order.status] ?? order.status} · {order.amount} {assets[order.asset]}</Tag>
          </li>;
        })}
      </ul> : <Empty title="暂无交易订单" />}</WalletQueryState>}
      {section === 'tip' && <WalletQueryState {...wallet}>{info && (tipLimit === 0
        ? <Callout tone="info">当前可用打赏额度为 0 乐币。</Callout>
        : <EconomyTransferForm mode="tip" max={tipLimit}
        onSubmit={async (toUserId, amount, note, idempotencyKey) => {
          await orbitServerApi.tipEconomyCoin({ toUserId, amount, note, idempotencyKey });
          wallet.reload();
          ledger.reload();
          orders.reload();
          void refreshCardGame({ silent: true, afterWrite: true });
        }} />)}</WalletQueryState>}
    </div>
  </OrbitModalDialog>;
}
