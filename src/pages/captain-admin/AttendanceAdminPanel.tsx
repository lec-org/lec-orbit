import { useCallback, useRef, useState } from 'react';
import { Button, Dialog, Input, Message, SegmentedControl, Select, Tag, TextArea } from '@lec-space/liquidglass';
import { formatMemberDisplayName, formatReadableDuration, getCurrentPunchIsoWeek, type AdminAdjustDurationInput, type AdminAttendanceRecord, type AdminMemberItem } from '@shared/punch';
import { MemberCombobox } from '@/components/MemberCombobox';
import { punchApi } from '@/services/punchApi';
import { notifyToast } from '@/services/orbitToast';
import {
  AdminConfirm, AdminEmpty, AdminQueryState, AdminWeekPicker,
  formatAdminAdjustment, formatAdminTime, useAdminAction, useAdminQuery,
} from './adminPanelShared';
import styles from './CaptainAdmin.module.css';
import surfaceStyles from '@/components/AdminSurface.module.css';

const sections = [
  { value: 'adjustments', label: '本周调时' },
  { value: 'records', label: '打卡记录核查' },
];
const operations = [
  { value: 'add', label: '增加' },
  { value: 'subtract', label: '扣减' },
];
const recordStatuses = { active: '进行中', completed: '已完成', invalidated: '已作废' };

export function AttendanceAdminPanel() {
  const members = useAdminQuery(punchApi.fetchAdminMembers, '加载正式成员失败');
  const [section, setSection] = useState('adjustments');
  const [adjustmentMemberId, setAdjustmentMemberId] = useState('');
  const [adjusting, setAdjusting] = useState(false);
  const [recordMemberId, setRecordMemberId] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [exportAll, setExportAll] = useState(false);
  const [exportWeek, setExportWeek] = useState(getCurrentPunchIsoWeek);
  const exporting = useAdminAction();
  const options = (members.data ?? []).map((member) => ({
    id: member.id,
    status: member.status,
    name: formatMemberDisplayName(member),
    username: member.username,
    enrollYear: member.enrollYear,
    avatar: member.avatarUrl,
  }));
  const recordMember = members.data?.find((member) => member.id === recordMemberId);

  const downloadCsv = () => exporting.run(async () => {
    const week = exportAll ? undefined : exportWeek;
    const content = await punchApi.exportAdminRecordsCsv(week);
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `attendance-records-${week ?? 'all'}.csv`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setExportOpen(false);
  }, '导出打卡记录失败');

  return (
    <div className={surfaceStyles.adminStack}>
      <div className={surfaceStyles.adminToolbar}>
        <SegmentedControl value={section} onValueChange={setSection} items={sections} />
        <Button size="small" onClick={() => setExportOpen(true)}>导出 CSV</Button>
      </div>
      <AdminQueryState {...members}>
        {section === 'adjustments' ? (
          <MemberCombobox label="调时成员" options={options.filter((member) => member.status === 'active')}
            value={adjustmentMemberId} disabled={adjusting} onChange={setAdjustmentMemberId} />
        ) : (
          <MemberCombobox label="核查成员" options={options} value={recordMemberId} onChange={setRecordMemberId} />
        )}
      </AdminQueryState>
      {section === 'adjustments' ? (
        <Adjustments userId={adjustmentMemberId} members={members.data ?? []} onBusyChange={setAdjusting} />
      ) : recordMember ? (
        recordMember.memberKey ? (
          <MemberRecords key={recordMember.id} member={recordMember} />
        ) : (
          <Message tone="info">当前服务端尚未同步升级成员核查接口（缺少 memberKey），请先更新 Orbit 服务端后再核查成员打卡记录。</Message>
        )
      ) : !members.loading && !members.error ? <AdminEmpty title="请选择要核查的成员" /> : null}
      <Dialog open={exportOpen} title="导出打卡记录" dismissible={!exporting.busy}
        onOpenChange={setExportOpen}
        footer={<>
          <Button disabled={exporting.busy} onClick={() => setExportOpen(false)}>取消</Button>
          <Button variant="filled" loading={exporting.busy} onClick={() => void downloadCsv()}>下载 CSV</Button>
        </>}
      >
        <div className={surfaceStyles.adminStack}>
          <SegmentedControl value={exportAll ? 'all' : 'week'} onValueChange={(value) => setExportAll(value === 'all')}
            items={[{ value: 'week', label: '指定周次' }, { value: 'all', label: '不限周次' }]} />
          {!exportAll && <AdminWeekPicker week={exportWeek} onChange={setExportWeek} />}
          <Message tone="info">每次最多导出最近 2,000 条符合条件的记录。</Message>
        </div>
      </Dialog>
    </div>
  );
}

function Adjustments({ userId, members, onBusyChange }: { userId: string; members: AdminMemberItem[]; onBusyChange: (busy: boolean) => void }) {
  const [week, setWeek] = useState(getCurrentPunchIsoWeek);
  const [operation, setOperation] = useState<AdminAdjustDurationInput['operation']>('add');
  const [minutes, setMinutes] = useState('');
  const [reason, setReason] = useState('');
  const pending = useRef<{ payload: string; requestKey: string } | null>(null);
  const loadContext = useCallback(() => punchApi.fetchAdminAdjustmentContext(userId), [userId]);
  const loadAdjustments = useCallback(() => punchApi.fetchAdminWeeklyAdjustments(week), [week]);
  const context = useAdminQuery(loadContext, '加载成员调时数据失败', Boolean(userId));
  const adjustments = useAdminQuery(loadAdjustments, '加载调时流水失败');
  const action = useAdminAction();
  const durationSeconds = Number(minutes) * 60;
  const validMinutes = Number.isInteger(Number(minutes)) && durationSeconds >= 1 && durationSeconds <= 36_000;
  const current = context.data;

  const submit = () => {
    if (!validMinutes || !current) return;
    if (current.isoWeek !== getCurrentPunchIsoWeek()) {
      notifyToast({ tone: 'info', title: '已进入新的一周，请核对更新后的考勤时长' });
      pending.current = null;
      context.reload();
      return;
    }
    const input = { userId, operation, durationSeconds, reason: reason.trim() || undefined };
    const payload = JSON.stringify([current.weekKey, input]);
    if (pending.current?.payload !== payload) pending.current = { payload, requestKey: crypto.randomUUID() };
    const { requestKey } = pending.current;
    void action.run(async () => {
      onBusyChange(true);
      try {
        await punchApi.createAdminDurationAdjustment({ ...input, requestKey });
        pending.current = null;
        setMinutes('');
        setReason('');
        context.reload();
        adjustments.reload();
      } finally {
        onBusyChange(false);
      }
    }, '提交调时失败', '调时已保存');
  };

  return (
    <div className={surfaceStyles.adminStack}>
      {userId && <AdminQueryState {...context}>
        {current && (
          <form className={surfaceStyles.adminSurface} onSubmit={(event) => { event.preventDefault(); submit(); }}>
            <div className={surfaceStyles.adminToolbar}>
              <Tag tone="neutral">基础 {formatReadableDuration(current.recordedDurationSeconds)}</Tag>
              <Tag tone="neutral">调时 {formatAdminAdjustment(current.manualAdjustmentSeconds)}</Tag>
              <Tag tone="info">合计 {formatReadableDuration(current.totalDurationSeconds)}</Tag>
            </div>
            <div className={surfaceStyles.adminFields}>
              <label>操作<Select options={operations} value={operation} disabled={action.busy}
                onValueChange={(value) => setOperation(value === 'subtract' ? 'subtract' : 'add')} /></label>
              <label>分钟数<Input type="number" min={1} max={600} step={1} required value={minutes}
                disabled={action.busy} onValueChange={setMinutes} /></label>
            </div>
            <label>原因<TextArea rows={2} maxLength={200} value={reason} disabled={action.busy} onValueChange={setReason} /></label>
            <div><Button type="submit" variant="filled" disabled={!validMinutes} loading={action.busy}>提交调时</Button></div>
          </form>
        )}
      </AdminQueryState>}
      <div className={surfaceStyles.adminToolbar}>
        <h2>全员调时流水</h2>
        <AdminWeekPicker week={week} onChange={setWeek} label="调时流水周次" />
      </div>
      <AdminQueryState {...adjustments}>
        {adjustments.data?.items.length ? (
          <table className={styles.adminTable} aria-label="全员调时流水">
            <thead><tr><th>成员</th><th>调时</th><th>调整后</th><th>原因</th><th>时间</th></tr></thead>
            <tbody>{adjustments.data.items.map((item) => {
              const member = members.find((entry) => entry.id === item.userId);
              return (
                <tr key={item.id}>
                  <td data-label="成员">{member ? formatMemberDisplayName(member) : item.username}</td>
                  <td data-label="调时">{formatAdminAdjustment(item.signedDurationSeconds)}</td>
                  <td data-label="调整后">{formatReadableDuration(item.resultingDurationSeconds)}</td>
                  <td data-label="原因">{item.reason || '—'}</td>
                  <td data-label="时间">{formatAdminTime(item.createdAt)}</td>
                </tr>
              );
            })}</tbody>
          </table>
        ) : <AdminEmpty title="该周暂无调时记录" />}
      </AdminQueryState>
    </div>
  );
}

function MemberRecords({ member }: { member: AdminMemberItem }) {
  const [page, setPage] = useState(1);
  const [confirm, setConfirm] = useState<{ kind: 'mark' | 'delete'; record: AdminAttendanceRecord } | null>(null);
  const load = useCallback(() => punchApi.fetchMemberRecords(member.memberKey, page), [member.memberKey, page]);
  const records = useAdminQuery(load, '加载成员打卡记录失败');
  const action = useAdminAction();

  const mark = (record: AdminAttendanceRecord, marked: boolean) => action.run(async () => {
    await punchApi.markAdminRecord(record.id, marked);
    setConfirm(null);
    records.reload();
  }, '更新异常标记失败', marked ? '已标记异常' : '已取消标记');

  const remove = (record: AdminAttendanceRecord) => action.run(async () => {
    await punchApi.deleteAdminRecord(record.id);
    setConfirm(null);
    if (page > 1 && records.data?.items.length === 1) setPage(page - 1);
    else records.reload();
  }, '删除打卡记录失败', '打卡记录已删除');

  const data = records.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <AdminQueryState {...records}>
      {data?.items.length ? (
        <table className={styles.adminTable} aria-label="成员打卡记录">
          <thead><tr><th>签到至签退</th><th>时长</th><th>状态</th><th className={styles.adminActionsCol}>操作</th></tr></thead>
          <tbody>{data.items.map((record) => (
            <tr key={record.id}>
              <td data-label="签到至签退"><span>{formatAdminTime(record.checkInAt)}<br />{formatAdminTime(record.checkOutAt)}</span></td>
              <td data-label="时长">{record.durationSeconds == null ? '—' : formatReadableDuration(record.durationSeconds)}</td>
              <td data-label="状态">
                <div className={surfaceStyles.adminToolbar}>
                  <Tag tone={record.status === 'active' ? 'info' : 'neutral'}>{recordStatuses[record.status]}</Tag>
                  {record.isMarked && <Tag tone="warning">异常</Tag>}
                </div>
              </td>
              <td data-label="操作"><div className={surfaceStyles.adminToolbar}>
                <Button size="small" disabled={action.busy} onClick={() => {
                  if (record.isMarked) void mark(record, false);
                  else setConfirm({ kind: 'mark', record });
                }}>{record.isMarked ? '取消标记' : '标记异常'}</Button>
                <Button size="small" destructive disabled={record.status === 'active' || action.busy}
                  onClick={() => setConfirm({ kind: 'delete', record })}>删除</Button>
              </div></td>
            </tr>
          ))}</tbody>
        </table>
      ) : <AdminEmpty title="暂无打卡记录" />}
      {data && (pages > 1 || page > 1) && (
        <div className={surfaceStyles.adminToolbar} aria-label="打卡记录分页">
          <Button size="small" disabled={page <= 1 || action.busy} onClick={() => setPage(page - 1)}>上一页</Button>
          <span>第 {page} / {pages} 页，共 {data.total} 条</span>
          <Button size="small" disabled={page >= pages || action.busy} onClick={() => setPage(page + 1)}>下一页</Button>
        </div>
      )}
      {confirm?.kind === 'mark' && (
        <Dialog open title="标记异常打卡" description="首次标记会向该成员发送站内通知。" dismissible={!action.busy}
          onOpenChange={(open) => { if (!open) setConfirm(null); }}
          footer={<>
            <Button disabled={action.busy} onClick={() => setConfirm(null)}>取消</Button>
            <Button variant="filled" loading={action.busy} onClick={() => void mark(confirm.record, true)}>确认标记</Button>
          </>}
        />
      )}
      {confirm?.kind === 'delete' && (
        <AdminConfirm title="删除打卡记录" description="删除后会同步冲正关联的积分与乐币，此操作无法撤销。"
          confirmLabel="确认删除" busy={action.busy} onClose={() => setConfirm(null)}
          onConfirm={() => void remove(confirm.record)} />
      )}
    </AdminQueryState>
  );
}
