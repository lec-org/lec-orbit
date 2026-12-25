import { OrbitPermission } from '@shared/permissions';
import { LedgerDirection } from '../../shared/business-enums';
import { LedgerEntryState } from '../../shared/business-enums';
import { invalidateAdminCache, orbitQueries, queryKey } from '@/services/queryCache';
import { useSessionStore, selectAccountScope } from '@/stores/useOrbitStore';
import { DatePicker } from '@lec-space/ui/date-picker';
import { formatLocalDate } from '@shared/schedule';
import { GlassButton } from '@lec-space/ui/button';
import { GlassTabs } from '@lec-space/ui/tabs';
import { Table } from '@lec-space/ui/table';
import { ComposedChart } from '@lec-space/ui/charts/composed';
import { Tag } from '@lec-space/ui/tag';
import { Select } from '@lec-space/ui/plain-select';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Callout } from '@lec-space/ui/callout';
import { Input, Textarea } from '@lec-space/ui/input';
import { OrbitModalDialog } from '@/components/ui';
import { Button } from '@lec-space/ui/plain-button';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { AdminLedgerEntry, CreateAdminLedgerInput, LedgerType } from '@shared/punch';
import { formatLedgerYuan, yuanToCents } from '@shared/punchAdminPhase2';
import { punchApi } from '@/services/punchApi';
import { notifyToast } from '@/services/orbitToast';
import { AdminEmpty, AdminQueryState, formatAdminTime, useAdminAction, useAdminQuery } from './adminPanelShared';
import styles from './CaptainAdmin.module.css';
import surfaceStyles from '@/components/AdminSurface.module.css';

const types = [{ value: 'income', label: '收入' }, { value: 'expense', label: '支出' }];
const statuses = [{ value: 'active', label: '有效' }, { value: 'voided', label: '已作废' }, { value: 'all', label: '全部状态' }];
const categories = ['活动经费', '物资采购', '团队建设', '报销'];

function downloadFile(data: Blob, filename: string) {
  const url = URL.createObjectURL(data);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const trendSeries = [
  { key: 'income', label: '收入', type: 'bar' },
  { key: 'expense', label: '支出', type: 'bar' },
  { key: 'net', label: '净额', type: 'line', symbol: 'circle' },
] as const;
const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const amountColumns = [
  { key: 'period', label: '期间' },
  ...trendSeries.map(({ key, label }) => ({ key, label, numeric: true, format: (value: unknown) => currency.format(Number(value)) })),
];

function unwrapLedgerPart<T>(part: PromiseSettledResult<T>): T {
  if (part.status === 'rejected') throw part.reason;
  return part.value;
}

export function LedgerAdminPanel() {
  const scope = useSessionStore(selectAccountScope);
  const [section, setSection] = useState('entries');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [type, setType] = useState('all');
  const [status, setStatus] = useState('active');
  const [category, setCategory] = useState('');
  const [granularity, setGranularity] = useState<'day' | 'month'>('month');
  const [editor, setEditor] = useState(false);
  const [proof, setProof] = useState<AdminLedgerEntry | null>(null);
  const reversalRequest = useRef<{ entryId: string; note: string; key: string } | null>(null);
  const [mutation, setMutation] = useState<{ entry: AdminLedgerEntry; kind: 'void' | 'reversal' } | null>(null);
  const [reason, setReason] = useState('');
  const datePresets = [{ label: '今天', value: formatLocalDate(new Date()) }];
  const dateFrom = from ? new Date(from + 'T00:00:00').toISOString() : undefined;
  const dateTo = to ? new Date(to + 'T23:59:59.999').toISOString() : undefined;
  const validRange = !from || !to || from <= to;
  const ledgerType = type === 'income' || type === 'expense' ? type : undefined;
  const ledgerStatus = status === 'active' || status === 'voided' ? status : undefined;
  const view = section === 'trend' ? 'trend' : 'entries';
  const filters = [view, dateFrom, dateTo, ledgerType, ledgerStatus, category.trim(), granularity];
  const batchKey = queryKey(scope, 'admin/ledger/overview', filters);
  // 共享聚合跟随当前筛选视图，离开后停止各分段的旧接口回退。
  useEffect(() => {
    if (validRange) return orbitQueries.retain(batchKey);
  }, [batchKey, validRange]);
  const load = useCallback(() => orbitQueries.read(batchKey, current => {
    const parts = punchApi.fetchLedgerOverview({
      view, from: dateFrom, to: dateTo, type: ledgerType, status: ledgerStatus,
      category: category.trim() || undefined, granularity, limit: 500,
    }, current);
    return Promise.allSettled([parts.summary, parts.entries, parts.trend] as const);
  }), [batchKey, view, dateFrom, dateTo, ledgerType, ledgerStatus, category, granularity]);
  // 三个展示状态共用在途读取，旧服务端单段失败时保留另一段可用数据。
  const loadSummary = useCallback(async () => unwrapLedgerPart((await load())[0]), [load]);
  const loadEntries = useCallback(async () => unwrapLedgerPart((await load())[1]) ?? [], [load]);
  const loadTrend = useCallback(async () => unwrapLedgerPart((await load())[2]) ?? [], [load]);
  const summary = useAdminQuery(loadSummary, '加载账本汇总失败', validRange, { permission: OrbitPermission.PunchLedgerManage, cacheKey: ['ledger/summary', ...filters] });
  const entries = useAdminQuery(loadEntries, '加载账本明细失败', validRange && view === 'entries', { permission: OrbitPermission.PunchLedgerManage, cacheKey: ['ledger/entries', ...filters] });
  const trend = useAdminQuery(loadTrend, '加载收支趋势失败', validRange && view === 'trend', { permission: OrbitPermission.PunchLedgerManage, cacheKey: ['ledger/trend', ...filters] });
  const action = useAdminAction();
  const refresh = () => { invalidateAdminCache('ledger'); };
  const rows = trend.data ?? [];
  const reversedIds = new Set((entries.data ?? [])
    .filter((entry) => entry.status === LedgerEntryState.Active && entry.reversalOfEntryId)
    .map((entry) => entry.reversalOfEntryId));
  // 接口以分记账，转换一次后图轴、键盘读数和数据表共用人民币元。
  const chartRows = rows.map(row => ({
    period: row.bucketKey, income: row.incomeCents / 100, expense: row.expenseCents / 100, net: row.netCents / 100,
  }));

  const resolveLedgerAdminPanel = () => {
    if (section === 'entries') {
      const renderLedgerEntries = () => {
        if (entries.data?.length) {
          return <Table className={styles.adminTable} aria-label="明细台账">
            <thead><tr><th>发生时间</th><th>类型</th><th>金额</th><th>分类</th><th>往来对象</th><th>备注</th><th>状态</th><th className={styles.adminActionsCol}>操作</th></tr></thead>
            <tbody>{entries.data.map((entry) => <tr key={entry.id}>
              <td data-label="发生时间">{formatAdminTime(entry.occurredAt)}</td>
              <td data-label="类型"><Tag tone={entry.type === LedgerDirection.Income ? 'success' : 'danger'}>{entry.type === LedgerDirection.Income ? '收入' : '支出'}</Tag></td>
              <td data-label="金额" className={entry.type === LedgerDirection.Income ? styles.phase2Income : styles.phase2Expense}>
                {entry.type === LedgerDirection.Income ? '+¥' : '-¥'}{formatLedgerYuan(entry.amountCents)}
              </td>
              <td data-label="分类">{entry.category}</td><td data-label="往来对象">{entry.counterparty || '—'}</td>
              <td data-label="备注">{entry.note || '—'}</td>
              <td data-label="状态">{entry.status === LedgerEntryState.Active ? '有效' : '已作废'}
                {entry.voidReason && <p className={surfaceStyles.adminHint}>{entry.voidReason}</p>}
                {entry.reversalOfEntryId && <p className={surfaceStyles.adminHint}>冲正原流水 {entry.reversalOfEntryId}</p>}
              </td>
              <td data-label="操作"><div className={surfaceStyles.adminToolbar}>
                {entry.proofFileBase64 && <Button className={styles.rowAction} size="sm" onClick={() => setProof(entry)}>凭证</Button>}
                {entry.status === LedgerEntryState.Active && <>
                  {!entry.reversalOfEntryId && !reversedIds.has(entry.id) &&
                    <Button className={styles.rowAction} size="sm" onClick={() => { setReason(''); setMutation({ entry, kind: 'reversal' }); }}>冲正</Button>}
                  <Button className={styles.rowDanger} size="sm" variant="destructive" disabled={reversedIds.has(entry.id)} onClick={() => { setReason(''); setMutation({ entry, kind: 'void' }); }}>作废</Button>
                </>}
              </div></td>
            </tr>)}</tbody>
          </Table>;
        }
        return <AdminEmpty title="没有符合条件的流水" />;
      };
      return <AdminQueryState {...entries}>
        {renderLedgerEntries()}
        {entries.data?.length === 500 && <Callout tone="info">只显示符合条件的最近 500 笔流水。要查看更早的记录，请缩小日期范围。</Callout>}
      </AdminQueryState>;
    }
    const renderLedgerSummary = () => {
      if (rows.length) {
        return <ComposedChart title="收支趋势" data={chartRows} xKey="period" series={trendSeries}
          renderer="svg" curve="linear" yAxisSide="right" zeroBaseline referenceLines={[{ value: 0, dashed: false }]}
          xAxisLabel={granularity === 'month' ? '月份' : '日期'} yAxisLabel="金额（元）" unit="元"
          valueFormatter={currency.format} tickFormatter={currency.format} dataTableColumns={amountColumns}
          showDataTableToggle tableMaxRows={rows.length} />;
      }
      return <AdminEmpty title="该范围没有收支数据" />;
    };
    return <div className={surfaceStyles.adminStack}>
      <SegmentedControl aria-label="趋势汇总周期" value={granularity} onValueChange={(value) => setGranularity(value === 'day' ? 'day' : 'month')}
        options={[{ value: 'month', label: '按月' }, { value: 'day', label: '按日' }]} />
      <AdminQueryState {...trend}>
        {renderLedgerSummary()}
      </AdminQueryState>
    </div>;
  };
  return <div className={surfaceStyles.adminStack}>
    <div className={surfaceStyles.adminToolbar}>
      <div className={styles.dateFilter}><span>开始日期</span><DatePicker aria-label="开始日期" placeholder="选择开始日期"
        value={from || null} onValueChange={(value) => setFrom(value ?? '')} presets={datePresets} /></div>
      <div className={styles.dateFilter}><span>结束日期</span><DatePicker aria-label="结束日期" placeholder="选择结束日期"
        value={to || null} onValueChange={(value) => setTo(value ?? '')} presets={datePresets} /></div>
      <label>收支类型<Select options={[{ value: 'all', label: '全部类型' }, ...types]} value={type} onValueChange={(value) => { if (value !== null) setType(value); }} /></label>
      {section === 'entries' && <label>流水状态<Select options={statuses} value={status} onValueChange={(value) => { if (value !== null) setStatus(value); }} /></label>}
      <label>分类<Input value={category} onValueChange={setCategory} maxLength={64} /></label>
    </div>
    {!validRange && <Callout tone="danger">结束日期不能早于开始日期。</Callout>}
    <div className={surfaceStyles.adminToolbar}>
      <GlassButton material="tinted" className={surfaceStyles.adminPrimary} size="sm" onClick={() => setEditor(true)}>新增记账</GlassButton>
      <Button size="sm" disabled={action.busy} onClick={() => void action.run(async () => {
        const csv = await punchApi.exportAdminLedgerCsv();
        downloadFile(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }), 'team-ledger.csv');
      }, '导出账本失败')}>导出全部流水 CSV</Button>
    </div>
    {validRange && <AdminQueryState {...summary}>{summary.data && <dl className={surfaceStyles.phase2Metrics}>
      <div><dt>总收入</dt><dd>¥{formatLedgerYuan(summary.data.incomeCents)}</dd></div>
      <div><dt>总支出</dt><dd>¥{formatLedgerYuan(summary.data.expenseCents)}</dd></div>
      <div><dt>净结余</dt><dd>¥{formatLedgerYuan(summary.data.netCents)}</dd></div>
      <div><dt>有效笔数</dt><dd>{summary.data.entryCount}</dd></div>
    </dl>}</AdminQueryState>}
    <GlassTabs aria-label="账本视图" value={section} onValueChange={setSection}
      options={[{ value: 'entries', label: '明细台账' }, { value: 'trend', label: '收支趋势' }]} />
    {validRange && resolveLedgerAdminPanel()}
    {editor && <LedgerEditor busy={action.busy} onClose={() => setEditor(false)} onSave={(input) => action.run(async () => {
      await punchApi.createAdminLedgerEntry(input);
      setEditor(false);
      refresh();
    }, '新增流水失败', '流水已记账')} />}
    {proof && <LedgerProof entry={proof} onClose={() => setProof(null)} />}
    {mutation && <OrbitModalDialog open title={mutation.kind === 'void' ? '确认作废流水' : '确认红字冲正'}
      description={`${mutation.entry.category} · ¥${formatLedgerYuan(mutation.entry.amountCents)}`}
      dismissible={!action.busy} onOpenChange={(open) => { if (!open) setMutation(null); }}
      footer={<><Button disabled={action.busy} onClick={() => setMutation(null)}>取消</Button>
        <Button variant="destructive" aria-busy={action.busy} disabled={mutation.kind === 'void' && !reason.trim() || action.busy}
          onClick={() => void action.run(async () => {
            if (mutation.kind === 'void') await punchApi.voidAdminLedgerEntry(mutation.entry.id, reason.trim());
            else {
              const entryId = mutation.entry.id;
              const note = reason.trim();
              if (reversalRequest.current?.entryId !== entryId || reversalRequest.current.note !== note) {
                reversalRequest.current = { entryId, note, key: crypto.randomUUID() };
              }
              await punchApi.reverseAdminLedgerEntry(entryId, reversalRequest.current.key, note || undefined);
              reversalRequest.current = null;
            }
            setMutation(null);
            refresh();
          }, '更新流水失败', '流水已更新')}>确认{mutation.kind === 'void' ? '作废' : '冲正'}</Button></>}>
      <label>{mutation.kind === 'void' ? '作废原因' : '冲正备注'}<Textarea rows={3} maxLength={500} value={reason} onValueChange={setReason} /></label>
    </OrbitModalDialog>}
  </div>;
}

function LedgerEditor({ busy, onClose, onSave }: { busy: boolean; onClose: () => void; onSave: (input: CreateAdminLedgerInput) => Promise<void> }) {
  const [type, setType] = useState<LedgerType>(LedgerDirection.Expense);
  const [amount, setAmount] = useState('');
  const [time, setTime] = useState(() => {
    const now = new Date();
    return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  });
  const [category, setCategory] = useState('');
  const [counterparty, setCounterparty] = useState('');
  const [note, setNote] = useState('');
  const [proof, setProof] = useState<Pick<CreateAdminLedgerInput, 'proofFileName' | 'proofFileMimeType' | 'proofFileBase64'>>();
  const [reading, setReading] = useState(false);
  const requestKey = useRef<string | undefined>(undefined);
  const cents = yuanToCents(amount);
  const date = new Date(time);
  return <OrbitModalDialog open title="新增记账" dismissible={!busy && !reading} onOpenChange={(open) => { if (!open) onClose(); }}
    footer={<><Button disabled={busy || reading} onClick={onClose}>取消</Button>
      <Button variant="primary" aria-busy={busy} disabled={reading || !cents || cents > 2147483647 || !category.trim() || !Number.isFinite(date.getTime()) || busy}
        onClick={() => { if (cents) {
          requestKey.current ??= crypto.randomUUID();
          void onSave({ type, amountCents: cents, occurredAt: date.toISOString(), category: category.trim(),
            counterparty: counterparty.trim() || undefined, note: note.trim() || undefined, requestKey: requestKey.current, ...proof });
        } }}>确认记账</Button></>}>
    <div className={surfaceStyles.adminStack}>
      <div className={surfaceStyles.adminFields}>
        <label>收支类型<Select options={types} value={type} onValueChange={(value) => { requestKey.current = undefined; setType(value === 'income' ? LedgerDirection.Income : LedgerDirection.Expense); }} /></label>
        <label>金额（元）<Input inputMode="decimal" value={amount} onValueChange={(value) => { requestKey.current = undefined; setAmount(value); }} placeholder="例如 12.50" /></label>
        <label>发生时间<Input type="datetime-local" value={time} onValueChange={(value) => { requestKey.current = undefined; setTime(value); }} /></label>
        <label>分类<Input list="ledger-categories" value={category} maxLength={64} onValueChange={(value) => { requestKey.current = undefined; setCategory(value); }} />
          <datalist id="ledger-categories">{categories.map((item) => <option key={item} value={item} />)}</datalist>
        </label>
      </div>
      <label>往来对象<Input maxLength={120} value={counterparty} onValueChange={(value) => { requestKey.current = undefined; setCounterparty(value); }} /></label>
      <label>备注<Textarea rows={3} maxLength={500} value={note} onValueChange={(value) => { requestKey.current = undefined; setNote(value); }} /></label>
      <label>凭证（可选，最大 2 MB）<input type="file" disabled={busy || reading} onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (!file) return;
        if (file.size === 0 || file.size > 2 * 1024 * 1024 || file.name.length > 160 || file.type.length > 80) {
          notifyToast({ tone: 'error', title: '凭证文件为空、文件过大或文件名过长' });
          return;
        }
        const reader = new FileReader();
        setReading(true);
        reader.onload = () => {
          requestKey.current = undefined;
          setProof({ proofFileName: file.name, proofFileMimeType: file.type || 'application/octet-stream', proofFileBase64: String(reader.result).split(',')[1] });
        };
        reader.onerror = () => notifyToast({ tone: 'error', title: '读取凭证失败' });
        reader.onloadend = () => setReading(false);
        reader.readAsDataURL(file);
      }} /></label>
      {proof && <div className={surfaceStyles.adminToolbar}>{proof.proofFileName}<Button size="sm" onClick={() => { requestKey.current = undefined; setProof(undefined); }}>移除</Button></div>}
    </div>
  </OrbitModalDialog>;
}

function LedgerProof({ entry, onClose }: { entry: AdminLedgerEntry; onClose: () => void }) {
  const action = useAdminAction();
  const mime = entry.proofFileMimeType || 'application/octet-stream';
  const image = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mime);
  const name = entry.proofFileName || 'ledger-proof';
  return <OrbitModalDialog open title="流水凭证" onOpenChange={(open) => { if (!open) onClose(); }}
    footer={<Button aria-busy={action.busy} disabled={action.busy} onClick={() => void action.run(async () => {
      const binary = atob(entry.proofFileBase64 ?? '');
      const bytes = Uint8Array.from(binary, (value) => value.charCodeAt(0));
      downloadFile(new Blob([bytes], { type: 'application/octet-stream' }), name);
    }, '下载凭证失败')}>下载凭证</Button>}>
    {image ? <img className={styles.phase2LargeImage} src={`data:${mime};base64,${entry.proofFileBase64}`} alt={name} /> : <p>{name}</p>}
  </OrbitModalDialog>;
}
