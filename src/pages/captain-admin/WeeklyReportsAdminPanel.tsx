import { useCallback, useState } from 'react';
import { Button, Dialog, Input, Select, Tag } from '@lec-space/liquidglass';
import { getCurrentPunchIsoWeek, type AdminWeeklyReportRow } from '@shared/punch';
import { getOrbitClient } from '@/services/orbitClient';
import { punchApi } from '@/services/punchApi';
import {
  AdminEmpty, AdminQueryState, AdminWeekPicker, formatAdminAdjustment, formatAdminTime,
  useAdminAction, useAdminQuery,
} from './adminPanelShared';
import styles from './CaptainAdmin.module.css';
import surfaceStyles from '@/components/AdminSurface.module.css';

const statuses = [
  { value: 'all', label: '全部状态' },
  { value: 'submitted', label: '已提交' },
  { value: 'unsubmitted', label: '未提交' },
];
const reportStatus = { generated: '已提交', pending: '待生成', missing: '未提交' };

export function WeeklyReportsAdminPanel() {
  const [week, setWeek] = useState(getCurrentPunchIsoWeek);
  const [search, setSearch] = useState('');
  const [grade, setGrade] = useState('all');
  const [status, setStatus] = useState('all');
  const [selected, setSelected] = useState<AdminWeeklyReportRow | null>(null);
  const load = useCallback(() => punchApi.fetchAdminWeeklyReports(week), [week]);
  const reports = useAdminQuery(load, '加载成员周报失败');
  const external = useAdminAction();
  const rows = reports.data?.items ?? [];
  const grades = [...new Set(rows.map((row) => row.enrollYear))].sort((a, b) => b - a);
  const submitted = rows.filter((row) => row.status === 'generated').length;
  const term = search.trim().toLowerCase();
  const visible = rows.filter((row) => {
    const isSubmitted = row.status === 'generated';
    return (grade === 'all' || String(row.enrollYear) === grade)
      && (status === 'all' || isSubmitted === (status === 'submitted'))
      && [row.displayName, row.username, String(row.enrollYear)].some((value) => (value ?? '').toLowerCase().includes(term));
  });

  return (
    <div className={surfaceStyles.adminStack}>
      <AdminWeekPicker week={week} onChange={(value) => { setWeek(value); setGrade('all'); }} />
      <div className={surfaceStyles.adminToolbar}>
        <Input type="search" value={search} onValueChange={setSearch} aria-label="搜索周报成员" placeholder="姓名、用户名或年级" />
        <Select aria-label="按年级筛选周报" value={grade} onValueChange={setGrade}
          options={[{ value: 'all', label: '全部年级' }, ...grades.map((year) => ({ value: String(year), label: year ? `${year} 级` : '未填写' }))]} />
        <Select aria-label="按提交状态筛选" options={statuses} value={status} onValueChange={setStatus} />
      </div>
      <AdminQueryState {...reports}>
        <div className={surfaceStyles.adminToolbar}>
          <Tag tone="success">已交 {submitted} 人</Tag>
          <Tag tone="neutral">共 {rows.length} 人</Tag>
          <Tag tone="info">提交率 {rows.length ? Math.round(submitted / rows.length * 100) : 0}%</Tag>
        </div>
        {visible.length ? (
          <table className={styles.adminTable} aria-label="成员周报">
            <thead><tr><th>成员</th><th>年级</th><th>状态</th><th>日报</th><th>调时</th><th>更新时间</th></tr></thead>
            <tbody>{visible.map((row) => (
              <tr className={styles.adminClickableRow} key={row.userId} onClick={() => setSelected(row)}>
                <td data-label="成员">
                  <Button size="small" onClick={(event) => { event.stopPropagation(); setSelected(row); }}>{row.displayName || row.username}</Button>
                </td>
                <td data-label="年级">{row.enrollYear || '—'}</td>
                <td data-label="状态"><Tag tone={row.status === 'generated' ? 'success' : 'neutral'}>{reportStatus[row.status]}</Tag></td>
                <td data-label="日报">{row.dailyLogCount} 篇</td>
                <td data-label="调时">{formatAdminAdjustment(row.attendanceAdjustment.manualAdjustmentSeconds)}</td>
                <td data-label="更新时间">{formatAdminTime(row.report?.updatedAt)}</td>
              </tr>
            ))}</tbody>
          </table>
        ) : <AdminEmpty title="没有符合条件的周报成员" />}
      </AdminQueryState>
      {selected && (
        <Dialog open title={`${selected.displayName || selected.username} · ${week}`}
          onOpenChange={(open) => { if (!open) setSelected(null); }}
          footer={<Button onClick={() => setSelected(null)}>关闭</Button>}
        >
          <div className={surfaceStyles.adminStack}>
            <dl className={styles.adminDetails}>
              <dt>提交状态</dt><dd>{reportStatus[selected.status]}</dd>
              <dt>GitHub 路径</dt><dd>{selected.githubPath || '—'}</dd>
              <dt>生成时间</dt><dd>{formatAdminTime(selected.generatedAt)}</dd>
            </dl>
            {selected.rawUrl && <div><Button size="small" loading={external.busy} onClick={() => {
              const url = selected.rawUrl;
              if (url) void external.run(async () => { await getOrbitClient().system.openExternal(url); }, '打开周报失败');
            }}>在浏览器查看原文</Button></div>}
            <h2>调时明细</h2>
            {selected.attendanceAdjustment.items.length ? (
              <ul className={surfaceStyles.adminDetailList}>
                {selected.attendanceAdjustment.items.map((item) => (
                  <li key={item.adjustmentId}>
                    <strong>{formatAdminAdjustment(item.signedDurationSeconds)}</strong>
                    <span>{item.reason || '未填写原因'}</span>
                    <time dateTime={item.createdAt}>{formatAdminTime(item.createdAt)}</time>
                  </li>
                ))}
              </ul>
            ) : <AdminEmpty title="该成员本周没有调时记录" />}
          </div>
        </Dialog>
      )}
    </div>
  );
}
