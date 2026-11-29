import { useCallback, useRef, useState } from 'react';
import { Button, Dialog, Input, Message, SegmentedControl, Select, Tag, TextArea } from '@lec-space/liquidglass';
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

export function LedgerAdminPanel() {
  const [section, setSection] = useState('entries');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [type, setType] = useState('all');
  const [status, setStatus] = useState('active');
  const [category, setCategory] = useState('');
  const [granularity, setGranularity] = useState<'day' | 'month'>('month');
  const [editor, setEditor] = useState(false);
  const [proof, setProof] = useState<AdminLedgerEntry | null>(null);
  const [mutation, setMutation] = useState<{ entry: AdminLedgerEntry; kind: 'void' | 'reversal' } | null>(null);
  const [reason, setReason] = useState('');
  const dateFrom = from ? new Date(from + 'T00:00:00').toISOString() : undefined;
  const dateTo = to ? new Date(to + 'T23:59:59.999').toISOString() : undefined;
  const validRange = !from || !to || from <= to;
  const ledgerType = type === 'income' || type === 'expense' ? type : undefined;
  const ledgerStatus = status === 'active' || status === 'voided' ? status : undefined;
  const loadEntries = useCallback(() => punchApi.fetchAdminLedgerEntries({
    from: dateFrom, to: dateTo, type: ledgerType, status: ledgerStatus, category: category.trim() || undefined, limit: 500,
  }), [dateFrom, dateTo, ledgerType, ledgerStatus, category]);
  const loadSummary = useCallback(() => punchApi.fetchAdminLedgerSummary({ from: dateFrom, to: dateTo, status: 'active' }), [dateFrom, dateTo]);
  const loadTrend = useCallback(() => punchApi.fetchAdminLedgerTrend({
    from: dateFrom, to: dateTo, type: ledgerType, category: category.trim() || undefined, granularity,
  }), [dateFrom, dateTo, ledgerType, category, granularity]);
  const entries = useAdminQuery(loadEntries, '加载账本明细失败', validRange && section === 'entries');
  const summary = useAdminQuery(loadSummary, '加载账本汇总失败', validRange);
  const trend = useAdminQuery(loadTrend, '加载收支趋势失败', validRange && section === 'trend');
  const action = useAdminAction();
  const refresh = () => { entries.reload(); summary.reload(); trend.reload(); };
  const rows = trend.data ?? [];
  const maximum = Math.max(1, ...rows.map((row) => Math.max(row.incomeCents, row.expenseCents)));

  return <div className={surfaceStyles.adminStack}>
    <div className={surfaceStyles.adminToolbar}>
      <label>开始日期<Input type="date" value={from} onValueChange={setFrom} /></label>
      <label>结束日期<Input type="date" value={to} onValueChange={setTo} /></label>
      <label>收支类型<Select options={[{ value: 'all', label: '全部类型' }, ...types]} value={type} onValueChange={setType} /></label>
      {section === 'entries' && <label>流水状态<Select options={statuses} value={status} onValueChange={setStatus} /></label>}
      <label>分类<Input value={category} onValueChange={setCategory} maxLength={64} /></label>
    </div>
    {!validRange && <Message tone="error">结束日期须晚于或等于开始日期。</Message>}
    <div className={surfaceStyles.adminToolbar}>
      <Button size="small" variant="filled" onClick={() => setEditor(true)}>新增记账</Button>
      <Button size="small" disabled={action.busy} onClick={() => void action.run(async () => {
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
    <SegmentedControl value={section} onValueChange={setSection}
      items={[{ value: 'entries', label: '明细台账' }, { value: 'trend', label: '收支趋势' }]} />
    {validRange && (section === 'entries' ? <AdminQueryState {...entries}>
      {entries.data?.length ? <table className={styles.adminTable} aria-label="明细台账">
        <thead><tr><th>发生时间</th><th>类型</th><th>金额</th><th>分类</th><th>往来对象</th><th>备注</th><th>状态</th><th className={styles.adminActionsCol}>操作</th></tr></thead>
        <tbody>{entries.data.map((entry) => <tr key={entry.id}>
          <td data-label="发生时间">{formatAdminTime(entry.occurredAt)}</td>
          <td data-label="类型"><Tag tone={entry.type === 'income' ? 'success' : 'danger'}>{entry.type === 'income' ? '收入' : '支出'}</Tag></td>
          <td data-label="金额" className={entry.type === 'income' ? styles.phase2Income : styles.phase2Expense}>
            {entry.type === 'income' ? '+¥' : '-¥'}{formatLedgerYuan(entry.amountCents)}
          </td>
          <td data-label="分类">{entry.category}</td><td data-label="往来对象">{entry.counterparty || '—'}</td>
          <td data-label="备注">{entry.note || '—'}</td>
          <td data-label="状态">{entry.status === 'active' ? '有效' : '已作废'}
            {entry.voidReason && <p className={surfaceStyles.adminHint}>{entry.voidReason}</p>}
            {entry.reversalOfEntryId && <p className={surfaceStyles.adminHint}>冲正原流水 {entry.reversalOfEntryId}</p>}
          </td>
          <td data-label="操作"><div className={surfaceStyles.adminToolbar}>
            {entry.proofFileBase64 && <Button size="small" onClick={() => setProof(entry)}>凭证</Button>}
            {entry.status === 'active' && <>
              <Button size="small" onClick={() => { setReason(''); setMutation({ entry, kind: 'reversal' }); }}>冲正</Button>
              <Button size="small" destructive onClick={() => { setReason(''); setMutation({ entry, kind: 'void' }); }}>作废</Button>
            </>}
          </div></td>
        </tr>)}</tbody>
      </table> : <AdminEmpty title="没有符合条件的流水" />}
      {entries.data?.length === 500 && <Message tone="info">这里显示最近 500 笔匹配流水，可缩小日期范围查看历史记录。</Message>}
    </AdminQueryState> : <div className={surfaceStyles.adminStack}>
      <SegmentedControl value={granularity} onValueChange={(value) => setGranularity(value === 'day' ? 'day' : 'month')}
        items={[{ value: 'month', label: '按月' }, { value: 'day', label: '按日' }]} />
      <AdminQueryState {...trend}>
        {rows.length ? <table className={styles.adminTable} aria-label="收支趋势">
          <thead><tr><th>期间</th><th>收入</th><th>支出</th><th>净额</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={row.bucketKey}>
            <td data-label="期间">{row.bucketKey}</td>
            <td data-label="收入"><div>¥{formatLedgerYuan(row.incomeCents)}<progress className={styles.phase2Income} value={row.incomeCents} max={maximum} aria-label="收入比例" /></div></td>
            <td data-label="支出"><div>¥{formatLedgerYuan(row.expenseCents)}<progress className={styles.phase2Expense} value={row.expenseCents} max={maximum} aria-label="支出比例" /></div></td>
            <td data-label="净额">¥{formatLedgerYuan(row.netCents)}</td>
          </tr>)}</tbody>
        </table> : <AdminEmpty title="该范围没有收支数据" />}
      </AdminQueryState>
    </div>)}
    {editor && <LedgerEditor busy={action.busy} onClose={() => setEditor(false)} onSave={(input) => action.run(async () => {
      await punchApi.createAdminLedgerEntry(input);
      setEditor(false);
      refresh();
    }, '新增流水失败', '流水已记账')} />}
    {proof && <LedgerProof entry={proof} onClose={() => setProof(null)} />}
    {mutation && <Dialog open title={mutation.kind === 'void' ? '确认作废流水' : '确认红字冲正'}
      description={`${mutation.entry.category} · ¥${formatLedgerYuan(mutation.entry.amountCents)}`}
      dismissible={!action.busy} onOpenChange={(open) => { if (!open) setMutation(null); }}
      footer={<><Button disabled={action.busy} onClick={() => setMutation(null)}>取消</Button>
        <Button destructive loading={action.busy} disabled={mutation.kind === 'void' && !reason.trim()}
          onClick={() => void action.run(async () => {
            if (mutation.kind === 'void') await punchApi.voidAdminLedgerEntry(mutation.entry.id, reason.trim());
            else await punchApi.reverseAdminLedgerEntry(mutation.entry.id, reason.trim() || undefined);
            setMutation(null);
            refresh();
          }, '更新流水失败', '流水已更新')}>确认{mutation.kind === 'void' ? '作废' : '冲正'}</Button></>}>
      <label>{mutation.kind === 'void' ? '作废原因' : '冲正备注'}<TextArea rows={3} maxLength={500} value={reason} onValueChange={setReason} /></label>
    </Dialog>}
  </div>;
}

function LedgerEditor({ busy, onClose, onSave }: { busy: boolean; onClose: () => void; onSave: (input: CreateAdminLedgerInput) => Promise<void> }) {
  const [type, setType] = useState<LedgerType>('expense');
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
  return <Dialog open title="新增记账" dismissible={!busy} onOpenChange={(open) => { if (!open) onClose(); }}
    footer={<><Button disabled={busy} onClick={onClose}>取消</Button>
      <Button variant="filled" loading={busy} disabled={reading || !cents || cents > 2147483647 || !category.trim() || !Number.isFinite(date.getTime())}
        onClick={() => { if (cents) {
          requestKey.current ??= crypto.randomUUID();
          void onSave({ type, amountCents: cents, occurredAt: date.toISOString(), category: category.trim(),
            counterparty: counterparty.trim() || undefined, note: note.trim() || undefined, requestKey: requestKey.current, ...proof });
        } }}>确认记账</Button></>}>
    <div className={surfaceStyles.adminStack}>
      <div className={surfaceStyles.adminFields}>
        <label>收支类型<Select options={types} value={type} onValueChange={(value) => { requestKey.current = undefined; setType(value === 'income' ? 'income' : 'expense'); }} /></label>
        <label>金额（元）<Input inputMode="decimal" value={amount} onValueChange={(value) => { requestKey.current = undefined; setAmount(value); }} placeholder="例如 12.50" /></label>
        <label>发生时间<Input type="datetime-local" value={time} onValueChange={(value) => { requestKey.current = undefined; setTime(value); }} /></label>
        <label>分类<Input list="ledger-categories" value={category} maxLength={64} onValueChange={(value) => { requestKey.current = undefined; setCategory(value); }} />
          <datalist id="ledger-categories">{categories.map((item) => <option key={item} value={item} />)}</datalist>
        </label>
      </div>
      <label>往来对象<Input maxLength={120} value={counterparty} onValueChange={(value) => { requestKey.current = undefined; setCounterparty(value); }} /></label>
      <label>备注<TextArea rows={3} maxLength={500} value={note} onValueChange={(value) => { requestKey.current = undefined; setNote(value); }} /></label>
      <label>凭证（可选，最大 2 MB）<input type="file" disabled={busy || reading} onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (!file) return;
        if (file.size > 2 * 1024 * 1024 || file.name.length > 160 || file.type.length > 80) {
          notifyToast({ tone: 'error', title: '凭证大小或文件名超出限制' });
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
      {proof && <div className={surfaceStyles.adminToolbar}>{proof.proofFileName}<Button size="small" onClick={() => { requestKey.current = undefined; setProof(undefined); }}>移除</Button></div>}
    </div>
  </Dialog>;
}

function LedgerProof({ entry, onClose }: { entry: AdminLedgerEntry; onClose: () => void }) {
  const action = useAdminAction();
  const mime = entry.proofFileMimeType || 'application/octet-stream';
  const image = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mime);
  const name = entry.proofFileName || 'ledger-proof';
  return <Dialog open title="流水凭证" onOpenChange={(open) => { if (!open) onClose(); }}
    footer={<Button loading={action.busy} onClick={() => void action.run(async () => {
      const binary = atob(entry.proofFileBase64 ?? '');
      const bytes = Uint8Array.from(binary, (value) => value.charCodeAt(0));
      downloadFile(new Blob([bytes], { type: 'application/octet-stream' }), name);
    }, '下载凭证失败')}>下载凭证</Button>}>
    {image ? <img className={styles.phase2LargeImage} src={`data:${mime};base64,${entry.proofFileBase64}`} alt={name} /> : <p>{name}</p>}
  </Dialog>;
}
