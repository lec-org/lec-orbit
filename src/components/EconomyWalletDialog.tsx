import { useCallback, useState } from 'react';
import { Button, Dialog, SegmentedControl, Select, Tag } from '@lec-space/liquidglass';
import type { EconomyAsset } from '@shared/economy';
import { orbitServerApi } from '@/services/orbitServerApi';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { AdminEmpty, AdminQueryState, formatAdminTime, useAdminQuery } from '@/pages/captain-admin/adminPanelShared';
import { EconomyTransferForm } from './EconomyTransferForm';
import styles from '@/components/AdminSurface.module.css';

const assets = { coin: '乐币', punch_minutes: '打卡分钟' };
const sections = [
  { value: 'ledger', label: '钱包账单' }, { value: 'orders', label: '托管订单' }, { value: 'tip', label: '打赏成员' },
];
const statusLabels: Record<string, string> = {
  pending: '待接受', locked: '托管中', disputed: '争议中', settled: '已结算', refunded: '已退款', cancelled: '已取消',
};

export function EconomyWalletDialog() {
  const [open, setOpen] = useState(false);
  return <>
    <Button size="small" onClick={() => setOpen(true)}>钱包账单 / 打赏</Button>
    {open && <WalletView onClose={() => setOpen(false)} />}
  </>;
}

function WalletView({ onClose }: { onClose: () => void }) {
  const [section, setSection] = useState('ledger');
  const [asset, setAsset] = useState('all');
  const wallet = useAdminQuery(orbitServerApi.getMyEconomyWallet, '加载钱包失败');
  const loadLedger = useCallback(() => orbitServerApi.listMyEconomyLedger({
    asset: asset === 'all' ? undefined : asset as EconomyAsset, limit: 100,
  }), [asset]);
  const ledger = useAdminQuery(loadLedger, '加载钱包账单失败', section === 'ledger');
  const orders = useAdminQuery(orbitServerApi.listMyEconomyOrders, '加载托管订单失败', section === 'orders');
  const refreshCardGame = useOrbitStore((state) => state.refreshCardGame);
  const info = wallet.data;
  return <Dialog open title="乐币钱包" size="large" onOpenChange={(open) => { if (!open) onClose(); }}
    footer={<Button onClick={onClose}>关闭</Button>}>
    <div className={styles.adminStack}>
      <AdminQueryState {...wallet}>{info && <dl className={styles.phase2Metrics}>
        <div><dt>可用乐币</dt><dd>{info.coinBalance}</dd></div>
        <div><dt>冻结乐币</dt><dd>{info.frozenCoins}</dd></div>
        <div><dt>累计获得</dt><dd>{info.lifetimeEarnedCoins}</dd></div>
        <div><dt>本周打卡交易</dt><dd>{info.weeklyTradeMinutes} 分钟</dd></div>
        <div><dt>本周剩余转入</dt><dd>{info.quotas.weeklyPunchGainRemaining} 分钟</dd></div>
        <div><dt>本周剩余转出</dt><dd>{info.quotas.weeklyPunchLossRemaining} 分钟</dd></div>
        <div><dt>今日剩余乐币额度</dt><dd>{info.quotas.dailyCoinRemaining}</dd></div>
      </dl>}</AdminQueryState>
      <SegmentedControl items={sections} value={section} onValueChange={setSection} />
      {section === 'ledger' && <div className={styles.adminStack}>
        <div className={styles.adminToolbar}><Select aria-label="筛选账单资产" value={asset} onValueChange={setAsset}
          options={[{ value: 'all', label: '全部资产' }, { value: 'coin', label: '乐币' }, { value: 'punch_minutes', label: '打卡分钟' }]} /></div>
        <AdminQueryState {...ledger}>{ledger.data?.length ? <ul className={styles.adminDetailList}>
          {ledger.data.map((item) => <li className={styles.phase2WalletRow} key={item.entryId}>
            <div><strong>{item.title}</strong><p className={styles.adminHint}>{item.appId} · {formatAdminTime(item.createdAt)}</p></div>
            <Tag tone={item.delta < 0 ? 'danger' : 'success'}>{item.delta > 0 ? '+' : ''}{item.delta} {assets[item.asset]}</Tag>
          </li>)}
        </ul> : <AdminEmpty title="暂无账单记录" />}</AdminQueryState>
      </div>}
      {section === 'orders' && <AdminQueryState {...orders}>{orders.data?.length ? <ul className={styles.adminDetailList}>
        {orders.data.map((order) => <li className={styles.phase2WalletRow} key={order.orderId}>
          <div><strong>{order.title}</strong><p className={styles.adminHint}>{order.appId} · {formatAdminTime(new Date(order.createdAt).toISOString())}</p>
            <p className={styles.adminHint}>{order.orderId}{order.summary && ` · ${order.summary}`}</p></div>
          <Tag tone="neutral">{statusLabels[order.status] ?? order.status} · {order.amount} {assets[order.asset]}</Tag>
        </li>)}
      </ul> : <AdminEmpty title="暂无托管订单" />}</AdminQueryState>}
      {section === 'tip' && <AdminQueryState {...wallet}>{info && <EconomyTransferForm mode="tip"
        max={Math.min(info.coinBalance, info.quotas.maxCoinPerOrder, info.quotas.dailyCoinRemaining)}
        onSubmit={async (toUserId, amount, note, idempotencyKey) => {
          await orbitServerApi.tipEconomyCoin({ toUserId, amount, note, idempotencyKey });
          wallet.reload();
          ledger.reload();
          orders.reload();
          void refreshCardGame({ silent: true });
        }} />}</AdminQueryState>}
    </div>
  </Dialog>;
}
