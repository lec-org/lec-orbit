import { hasOrbitPermission, OrbitPermission } from '@shared/permissions';
import { ManagedMemberState } from '../../shared/business-enums';
import { AttendanceState } from '../../shared/business-enums';
import { invalidateAdminCache, orbitQueries, queryKey } from '@/services/queryCache';
import { GlassButton } from '@lec-space/ui/button';
import { GlassTabs } from '@lec-space/ui/tabs';
import { Statistic } from '@lec-space/ui/statistic';
import { Progress, ProgressTrack, ProgressIndicator } from '@lec-space/ui/progress';
import { Tag } from '@lec-space/ui/tag';
import { Table, TableHeader, TableBody, TableRow, TableCell, TableHead } from '@lec-space/ui/table';
import { Select } from '@lec-space/ui/plain-select';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Pagination } from '@lec-space/ui/pagination';
import { Callout } from '@lec-space/ui/callout';
import { Input, Textarea } from '@lec-space/ui/input';
import { Avatar } from '@lec-space/ui/avatar';
import { Button } from '@lec-space/ui/plain-button';
import { MemberProfileDialog, type MemberProfileSeed } from '@/components/MemberProfileDialog';
import { OrbitModalDialog } from '@/components/ui';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { resolveStudioMemberByHint } from '@shared/memberMatch';
import {
  buildAdminWeeklyDurationsCsv, enrichAttendanceExportCsv, formatAdminTimeRange, formatMemberDisplayName,
  formatReadableDuration, getCurrentPunchIsoWeek, needsAttendanceCsvMemberEnrichment,
  type AdminAdjustDurationInput, type AdminAttendanceRecord, type AdminMemberItem,
  type AdminWeeklyDurationMemberItem,
} from '@shared/punch';
import { MemberCombobox } from '@/components/MemberCombobox';
import { punchApi, PunchApiError } from '@/services/punchApi';
import { notifyToast } from '@/services/orbitToast';
import { selectAccountScope, useOrbitStore } from '@/stores/useOrbitStore';
import {
  AdminConfirm, AdminEmpty, AdminQueryState, AdminWeekPicker,
  formatAdminAdjustment, formatAdminTime, notifyAdminError, useAdminAction, useAdminQuery,
} from './adminPanelShared';
import styles from './CaptainAdmin.module.css';
import surfaceStyles from '@/components/AdminSurface.module.css';

const sections = [
  { value: 'durations', label: '时长统计' },
  { value: 'adjustments', label: '本周调时' },
  { value: 'records', label: '打卡记录核查' },
];
const operations = [
  { value: 'add', label: '增加' },
  { value: 'subtract', label: '扣减' },
];
const recordStatuses = { active: '进行中', completed: '已完成', invalidated: '已作废' };
const durationSorts = {
  recorded: (a: AdminWeeklyDurationMemberItem, b: AdminWeeklyDurationMemberItem) =>
    b.recordedDurationSeconds - a.recordedDurationSeconds || b.totalDurationSeconds - a.totalDurationSeconds,
  total: (a: AdminWeeklyDurationMemberItem, b: AdminWeeklyDurationMemberItem) => b.totalDurationSeconds - a.totalDurationSeconds,
  entertainmentDesc: (a: AdminWeeklyDurationMemberItem, b: AdminWeeklyDurationMemberItem) => b.entertainmentSeconds - a.entertainmentSeconds,
  entertainmentAsc: (a: AdminWeeklyDurationMemberItem, b: AdminWeeklyDurationMemberItem) => a.entertainmentSeconds - b.entertainmentSeconds,
};
const durationSortOptions = [
  { value: 'recorded', label: '实际时长降序' },
  { value: 'total', label: '综合时长降序' },
  { value: 'entertainmentDesc', label: '娱乐时长降序' },
  { value: 'entertainmentAsc', label: '娱乐时长升序' },
];

function downloadAttendanceCsv(content: string, filename: string) {
  const url = URL.createObjectURL(new Blob(['\ufeff', content], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function entertainmentClass(seconds: number) {
  if (seconds > 0) {
    return styles.phase2Income;
  }
  if (seconds < 0) {
    return styles.phase2Expense;
  }
  return undefined;
}

function formatTotalDuration(seconds: number) {
  return seconds < 0 ? formatAdminAdjustment(seconds) : formatReadableDuration(seconds);
}

export function AttendanceAdminPanel() {
  const [section, setSection] = useState('durations');
  const scope = useOrbitStore(selectAccountScope);
  const canReadMembers = useOrbitStore(s => hasOrbitPermission(s.auth, OrbitPermission.PunchMemberManage));
  const membersKey = queryKey(scope, 'admin/members', []);
  // 切换子页时保留聚合名单的在途读取，周时长仍可独立取消。
  useEffect(() => orbitQueries.retain(membersKey), [membersKey]);
  const snapshot = () => orbitQueries.peek<AdminMemberItem[]>(membersKey);
  const cachedMembers = useSyncExternalStore(orbitQueries.subscribe, snapshot, snapshot);
  const loadMembers = useCallback(() => {
    if (canReadMembers) return punchApi.fetchAdminMembers();
    // 首次读取复用时长页的在途请求。失败后只能通过聚合接口重试。
    const parts = punchApi.fetchAttendanceOverview(getCurrentPunchIsoWeek(), undefined, () => false);
    void parts.weeklyDurations.catch(() => undefined);
    return parts.members.catch((error) => {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new Error('当前服务端尚未升级考勤聚合接口，缺少成员管理权限时无法加载成员名单。');
      }
      throw error;
    });
  }, [canReadMembers]);
  const members = useAdminQuery(loadMembers, '加载正式成员失败', section !== 'durations', {
    permission: OrbitPermission.PunchAttendanceManage, cacheKey: ['members'], ttlMs: 60_000,
  });
  const memberList = section === 'durations' ? cachedMembers?.value : members.data;
  const studioMembers = useOrbitStore((s) => s.studioMembers);
  const [adjustmentMemberId, setAdjustmentMemberId] = useState('');
  const [adjusting, setAdjusting] = useState(false);
  const [recordMemberId, setRecordMemberId] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [exportAll, setExportAll] = useState(false);
  const [exportWeek, setExportWeek] = useState(getCurrentPunchIsoWeek);
  const exporting = useAdminAction();
  const membersRef = useRef<AdminMemberItem[] | undefined>(memberList);
  membersRef.current = memberList;
  const options = (memberList ?? []).map((member) => {
    const sso = resolveStudioMemberByHint({ handle: member.username, name: member.realName || member.displayName }, studioMembers);
    return {
      id: member.id,
      status: member.status,
      name: sso?.name || formatMemberDisplayName(member),
      username: sso?.username || member.username,
      enrollYear: sso?.enrollYear ?? member.enrollYear,
      avatar: sso?.avatar || member.avatarBase64 || member.avatarUrl || undefined,
    };
  });
  const recordMember = memberList?.find((member) => member.id === recordMemberId);

  const downloadCsv = () => exporting.run(async () => {
    const week = exportAll ? undefined : exportWeek;
    const content = await punchApi.exportAdminRecordsCsv(week);
    let enriched = content.startsWith('\ufeff') ? content.slice(1) : content;
    if (needsAttendanceCsvMemberEnrichment(content) && (membersRef.current || canReadMembers)) {
      let memberList = membersRef.current;
      if (!memberList) {
        try {
          memberList = await punchApi.fetchAdminMembers();
        } catch (err) {
          if (err instanceof PunchApiError && (err.status === 401 || err.status === 403)) {
            throw err;
          }
          throw new Error('成员名单尚未加载成功，无法补齐姓名列，请重试后再导出。');
        }
        membersRef.current = memberList;
        members.reload();
      }
      enriched = enrichAttendanceExportCsv(content, memberList);
    }
    downloadAttendanceCsv(enriched, `attendance-records-${week ?? 'all'}.csv`);
    setExportOpen(false);
  }, '导出打卡记录失败');

  const resolveAttendanceAdminPanel = () => {
    if (section === 'adjustments') {
      return <Adjustments userId={adjustmentMemberId} members={memberList ?? []} onBusyChange={setAdjusting} />;
    }
    const renderMemberRecords = () => {
      if (recordMember) {
        if (recordMember.memberKey) {
          return <MemberRecords key={recordMember.id} member={recordMember} />;
        }
        return <Callout tone="info">当前服务端尚未同步升级成员核查接口（缺少 memberKey），请先更新 Orbit 服务端后再核查成员打卡记录。</Callout>;
      }
      if (!members.loading && !members.error) {
        return <AdminEmpty title="请选择要核查的成员" />;
      }
      return null;
    };
    return section === 'records' && renderMemberRecords();
  };
  return (
    <div className={surfaceStyles.adminStack}>
      <div className={styles.attendanceHeader}>
        <GlassTabs aria-label="考勤管理区" value={section} onValueChange={setSection} options={sections} />
        <GlassButton material="tinted" className={surfaceStyles.adminPrimary} size="sm" onClick={() => setExportOpen(true)}>导出打卡记录 CSV</GlassButton>
      </div>
      <WeeklyDurations active={section === 'durations'} members={memberList ?? []} membersKey={membersKey} onAdjust={(userId) => {
        setAdjustmentMemberId(userId);
        setSection('adjustments');
      }} onReview={(userId) => {
        setRecordMemberId(userId);
        setSection('records');
      }} />
      {section !== 'durations' && <AdminQueryState {...members}>
        {section === 'adjustments' ? (
          <MemberCombobox label="调时成员" options={options.filter((member) => member.status === ManagedMemberState.Active)}
            value={adjustmentMemberId} disabled={adjusting} onChange={setAdjustmentMemberId} />
        ) : (
          <MemberCombobox label="核查成员" options={options} value={recordMemberId} onChange={setRecordMemberId} />
        )}
      </AdminQueryState>}
      {resolveAttendanceAdminPanel()}
      <OrbitModalDialog open={exportOpen} title="导出打卡记录" dismissible={!exporting.busy}
        onOpenChange={setExportOpen}
        footer={<>
          <Button disabled={exporting.busy} onClick={() => setExportOpen(false)}>取消</Button>
          <Button variant="primary" aria-busy={exporting.busy} disabled={exporting.busy} onClick={() => void downloadCsv()}>下载 CSV</Button>
        </>}
      >
        <div className={surfaceStyles.adminStack}>
          <SegmentedControl aria-label="导出时间范围" value={exportAll ? 'all' : 'week'} onValueChange={(value) => setExportAll(value === 'all')}
            options={[{ value: 'week', label: '指定周次' }, { value: 'all', label: '不限周次' }]} />
          {!exportAll && <AdminWeekPicker week={exportWeek} onChange={setExportWeek} />}
          <Callout tone="info">每次最多导出最近 2,000 条符合条件的记录。</Callout>
        </div>
      </OrbitModalDialog>
    </div>
  );
}

function WeeklyDurations({ active, members, membersKey, onAdjust, onReview }: {
  active: boolean;
  membersKey: string;
  members: AdminMemberItem[];
  onAdjust: (userId: string) => void;
  onReview: (userId: string) => void;
}) {
  const canReadMembers = useOrbitStore(s => hasOrbitPermission(s.auth, OrbitPermission.PunchMemberManage));
  const studioMembers = useOrbitStore((s) => s.studioMembers);
  const [profile, setProfile] = useState<MemberProfileSeed | null>(null);
  const [week, setWeek] = useState(getCurrentPunchIsoWeek);
  const [search, setSearch] = useState('');
  const [grade, setGrade] = useState('all');
  const [sort, setSort] = useState('recorded');
  const load = useCallback((isCurrent: () => boolean) => {
    const sameAccount = () => queryKey(selectAccountScope(useOrbitStore.getState()), 'admin/members', []) === membersKey;
    const parts = punchApi.fetchAttendanceOverview(week,
      (read, refresh) => orbitQueries.read(membersKey, async membersCurrent => {
        const current = () => membersCurrent() && sameAccount();
        // 考勤聚合自带名单，回退到独立成员接口才需要成员管理权限。
        try { return await read(() => canReadMembers && current()); }
        catch (error) {
          if (canReadMembers && current()) notifyAdminError('加载正式成员失败', error);
          if (!canReadMembers && error instanceof DOMException && error.name === 'AbortError') {
            throw new Error('当前服务端尚未升级考勤聚合接口，缺少成员管理权限时无法加载成员名单。');
          }
          throw error;
        }
      }, 60_000, refresh), () => isCurrent() && sameAccount());
    // 名单错误已单独提示，周时长仍可正常展示。
    void parts.members.catch(() => undefined);
    return parts.weeklyDurations;
  }, [membersKey, week, canReadMembers]);
  const durations = useAdminQuery(load, '加载时长统计失败', active, { permission: OrbitPermission.PunchAttendanceManage, cacheKey: ['attendance/durations', week], ttlMs: 20_000 });
  if (!active) return null;

  const data = durations.data;
  const rows = data?.items ?? [];
  const grades = [...new Set(rows.map((row) => row.enrollYear))].sort((a, b) => b - a);
  const term = search.trim().toLowerCase();
  const visible = rows.filter((row) =>
    (grade === 'all' || String(row.enrollYear) === grade)
    && [row.displayName, row.realName, row.username, row.studentId].some((value) => (value ?? '').toLowerCase().includes(term)),
  ).sort(durationSorts[sort as keyof typeof durationSorts]);
  const summary = data?.summary;
  const currentIsoWeek = getCurrentPunchIsoWeek();
  const displayedWeek = data?.week ?? week;
  const isCurrentWeek = week === currentIsoWeek && displayedWeek === currentIsoWeek;

  const resolveWeeklyDurations = () => {
    if (visible.length) {
      return <Table className={styles.adminTable} aria-label="成员时长明细">
        <thead><tr>
          <th>成员</th><th>实际时长</th><th>娱乐时长</th><th>手动调时</th><th>综合时长</th><th>考核状态</th>
          <th className={styles.adminActionsCol}>操作</th>
        </tr></thead>
        <tbody>{visible.map((row) => {
          const member = members.find((entry) => entry.id === row.userId);
          const sso = resolveStudioMemberByHint({ handle: row.username || member?.username, name: row.realName || row.displayName }, studioMembers);
          const name = sso?.name || formatMemberDisplayName(row);
          const avatar = sso?.avatar || member?.avatarBase64 || member?.avatarUrl || undefined;
          const getAssessmentLabel = () => {
            if (!row.isAssessmentRequired) {
              return <Tag tone="neutral">免考</Tag>;
            }
            if (row.assessmentComplete) {
              return <Tag tone="success">达标</Tag>;
            }
            return <Tag tone="warning">未达标</Tag>;
          };
          return (
            <tr key={row.userId}>
              <td data-label="成员"><div className={styles.memberCellStack}>
                <button type="button" className={styles.memberIdentity} onClick={() => setProfile({
                  id: sso?.id, username: sso?.username || row.username, displayName: name, realName: sso?.name || row.realName || undefined,
                  avatar, studioMember: sso,
                })}>
                  <Avatar size="sm" src={avatar} alt="" fallback={member?.avatarEmoji || name.slice(0, 1)} />
                  {name}
                </button>
                <div className={surfaceStyles.adminToolbar}>
                  <Tag tone="neutral">{row.enrollYear ? `${row.enrollYear} 级` : '未填写'}</Tag>
                  <span className={surfaceStyles.adminHint}>打卡 {row.sessionsCount} 次</span>
                </div>
              </div></td>
              <td data-label="实际时长">{formatReadableDuration(row.recordedDurationSeconds)}</td>
              <td data-label="娱乐时长"><div>
                <span className={entertainmentClass(row.entertainmentSeconds)}>{formatAdminAdjustment(row.entertainmentSeconds)}</span>
                {row.tradeMinutes !== 0 && <div className={surfaceStyles.adminHint}>
                  卡牌 {formatAdminAdjustment(row.cardEntertainmentSeconds)} · 交易 {formatAdminAdjustment(row.tradeMinutes * 60)}
                  {!data?.affectsAssessmentByTrade && '（未计入）'}
                </div>}
              </div></td>
              <td data-label="手动调时">{formatAdminAdjustment(row.manualAdjustmentSeconds)}</td>
              <td data-label="综合时长">{formatTotalDuration(row.totalDurationSeconds)}</td>
              <td data-label="考核状态">
                {getAssessmentLabel()}
              </td>
              <td data-label="操作"><div className={surfaceStyles.adminToolbar}>
                <Button className={styles.rowAction}
                  size="sm"
                  disabled={!isCurrentWeek}
                  title={!isCurrentWeek ? '调时仅支持本周，历史周不可调时' : undefined}
                  onClick={() => {
                    const liveWeek = getCurrentPunchIsoWeek();
                    if (week !== liveWeek || (data?.week ?? week) !== liveWeek) {
                      notifyToast({ tone: 'info', title: '调时仅支持本周，请切换到本周后再操作' });
                      return;
                    }
                    onAdjust(row.userId);
                  }}
                >
                  调时
                </Button>
                <Button className={styles.rowAction} size="sm" onClick={() => onReview(row.userId)}>核查</Button>
              </div></td>
            </tr>
          );
        })}</tbody>
      </Table>;
    }
    return <AdminEmpty title={rows.length ? '没有符合条件的成员' : '暂无成员时长统计'} />;
  };
  return (
    <div className={surfaceStyles.adminStack}>
      <div className={styles.attendanceFilters}>
        <AdminWeekPicker week={week} onChange={(value) => { setWeek(value); setGrade('all'); }} label="时长统计周次" />
        <Input type="search" aria-label="搜索时长统计成员" placeholder="姓名或学号" value={search} onValueChange={setSearch} />
        <Select aria-label="按年级筛选时长" value={grade} onValueChange={(value) => { if (value !== null) setGrade(value); }}
          options={[{ value: 'all', label: '全部年级' }, ...grades.map((year) => ({ value: String(year), label: year ? `${year} 级` : '未填写' }))]} />
        <Select aria-label="时长排序" value={sort} onValueChange={(value) => { if (value !== null) setSort(value); }} options={durationSortOptions} />
        <Button size="sm" disabled={!visible.length} onClick={() => {
          if (data) downloadAttendanceCsv(buildAdminWeeklyDurationsCsv({ ...data, items: visible }), `attendance-durations-${data.week}.csv`);
        }} aria-label="导出时长汇总 CSV">导出汇总</Button>
      </div>
      {!isCurrentWeek && (
        <Callout tone="info">
          当前查看的是历史周（{week}），手动调时仅支持本周，历史周行内「调时」入口已禁用。
        </Callout>
      )}
      <AdminQueryState {...durations}>
        {summary && <div className={surfaceStyles.phase2Metrics}>
          <Statistic label="全队实际总时长" value={formatReadableDuration(summary.recordedDurationSeconds)} />
          <Statistic label="全队娱乐净时长" value={formatAdminAdjustment(summary.entertainmentSeconds)} className={entertainmentClass(summary.entertainmentSeconds)} />
          <Statistic label="全队手动调时" value={formatAdminAdjustment(summary.manualAdjustmentSeconds)} />
          <Statistic label="考核达标" value={summary.qualifiedCount + ' / ' + summary.requiredCount}>
            {summary.requiredCount > 0 && <Progress tone={summary.qualifiedCount >= summary.requiredCount ? 'success' : 'brand'} value={summary.qualifiedCount} max={summary.requiredCount} aria-label="考核达标人数">
              <ProgressTrack><ProgressIndicator /></ProgressTrack>
            </Progress>}
          </Statistic>
        </div>}
        {resolveWeeklyDurations()}
      </AdminQueryState>
      <MemberProfileDialog seed={profile} onClose={() => setProfile(null)} />
    </div>
  );
}

function Adjustments({ userId, members, onBusyChange }: { userId: string; members: AdminMemberItem[]; onBusyChange: (busy: boolean) => void }) {
  const studioMembers = useOrbitStore((s) => s.studioMembers);
  const [profile, setProfile] = useState<MemberProfileSeed | null>(null);
  const [week, setWeek] = useState(getCurrentPunchIsoWeek);
  const [operation, setOperation] = useState<AdminAdjustDurationInput['operation']>('add');
  const [minutes, setMinutes] = useState('');
  const [reason, setReason] = useState('');
  const pending = useRef<{ payload: string; requestKey: string } | null>(null);
  const loadContext = useCallback(() => punchApi.fetchAdminAdjustmentContext(userId), [userId]);
  const loadAdjustments = useCallback(() => punchApi.fetchAdminWeeklyAdjustments(week), [week]);
  const context = useAdminQuery(loadContext, '加载成员调时数据失败', Boolean(userId), { permission: OrbitPermission.PunchAttendanceManage, cacheKey: ['attendance/context', userId] });
  const adjustments = useAdminQuery(loadAdjustments, '加载调时流水失败', true, { permission: OrbitPermission.PunchAttendanceManage, cacheKey: ['attendance/adjustments', week] });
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
        invalidateAdminCache('attendance');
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

  const resolveAdjustments = () => {
    if (adjustments.data?.items.length) {
      return <Table className={styles.adminTable} aria-label="全员调时流水">
        <thead><tr><th>成员</th><th>调时</th><th>调整后</th><th>原因</th><th>时间</th></tr></thead>
        <tbody>{adjustments.data.items.map((item) => {
          const member = members.find((entry) => entry.id === item.userId);
          const sso = resolveStudioMemberByHint({ handle: member?.username || item.username, name: member?.realName || member?.displayName }, studioMembers);
          const name = sso?.name || (member ? formatMemberDisplayName(member) : item.username);
          const avatar = sso?.avatar || member?.avatarBase64 || member?.avatarUrl || undefined;
          return (
            <tr key={item.id}>
              <td data-label="成员">
                <button type="button" className={styles.memberIdentity} onClick={() => setProfile({
                  id: sso?.id, username: sso?.username || member?.username || item.username, displayName: name, realName: sso?.name || member?.realName || undefined,
                  avatar, studioMember: sso,
                })}>
                  <Avatar size="sm" src={avatar} alt="" fallback={member?.avatarEmoji || name.slice(0, 1)} />
                  {name}
                </button>
              </td>
              <td data-label="调时">{formatAdminAdjustment(item.signedDurationSeconds)}</td>
              <td data-label="调整后">{formatReadableDuration(item.resultingDurationSeconds)}</td>
              <td data-label="原因">{item.reason || '—'}</td>
              <td data-label="时间">{formatAdminTime(item.createdAt)}</td>
            </tr>
          );
        })}</tbody>
      </Table>;
    }
    return <AdminEmpty title="该周暂无调时记录" />;
  };
  const resolveTone = () => {
    if ((current?.entertainmentSeconds ?? 0) > 0) {
      return 'success';
    }
    if ((current?.entertainmentSeconds ?? 0) < 0) {
      return 'warning';
    }
    return 'neutral';
  };
  return (
    <div className={surfaceStyles.adminStack}>
      {userId && <AdminQueryState {...context}>
        {current && (
          <form className={surfaceStyles.adminSurface} onSubmit={(event) => { event.preventDefault(); submit(); }}>
            <div className={surfaceStyles.adminToolbar}>
              <Tag tone="neutral">基础 {formatReadableDuration(current.recordedDurationSeconds)}</Tag>
              <Tag tone="neutral">调时 {formatAdminAdjustment(current.manualAdjustmentSeconds)}</Tag>
              {current.entertainmentSeconds !== undefined && <Tag tone={resolveTone()}>
                娱乐 {formatAdminAdjustment(current.entertainmentSeconds)}
              </Tag>}
              {current.comprehensiveDurationSeconds !== undefined
                ? <Tag tone="brand">综合 {formatTotalDuration(current.comprehensiveDurationSeconds)}</Tag>
                : <Tag tone="brand">合计 {formatReadableDuration(current.totalDurationSeconds)}</Tag>}
            </div>
            <div className={surfaceStyles.adminFields}>
              <label>操作<Select options={operations} value={operation} disabled={action.busy}
                onValueChange={(value) => setOperation(value === 'subtract' ? 'subtract' : 'add')} /></label>
              <label>分钟数<Input type="number" min={1} max={600} step={1} required value={minutes}
                disabled={action.busy} onValueChange={setMinutes} /></label>
            </div>
            <label>原因<Textarea rows={2} maxLength={200} value={reason} disabled={action.busy} onValueChange={setReason} /></label>
            <div><Button type="submit" variant="primary" disabled={!validMinutes || action.busy} aria-busy={action.busy}>提交调时</Button></div>
          </form>
        )}
      </AdminQueryState>}
      <div className={surfaceStyles.adminToolbar}>
        <h2>全员调时流水</h2>
        <AdminWeekPicker week={week} onChange={setWeek} label="调时流水周次" />
      </div>
      <AdminQueryState {...adjustments}>
        {resolveAdjustments()}
      </AdminQueryState>
      <MemberProfileDialog seed={profile} onClose={() => setProfile(null)} />
    </div>
  );
}

function MemberRecords({ member }: { member: AdminMemberItem }) {
  const [page, setPage] = useState(1);
  const [confirm, setConfirm] = useState<{ kind: 'mark' | 'delete'; record: AdminAttendanceRecord } | null>(null);
  const load = useCallback(() => punchApi.fetchMemberRecords(member.memberKey, page), [member.memberKey, page]);
  const records = useAdminQuery(load, '加载成员打卡记录失败', true, { permission: OrbitPermission.PunchAttendanceManage, cacheKey: ['attendance/records', member.memberKey, page] });
  const action = useAdminAction();

  const mark = (record: AdminAttendanceRecord, marked: boolean) => action.run(async () => {
    await punchApi.markAdminRecord(record.id, marked);
    invalidateAdminCache('attendance/records');
    setConfirm(null);
    records.reload();
  }, '更新异常标记失败', marked ? '已标记异常' : '已取消标记');

  const remove = (record: AdminAttendanceRecord) => action.run(async () => {
    await punchApi.deleteAdminRecord(record.id);
    invalidateAdminCache('attendance');
    setConfirm(null);
    if (page > 1 && records.data?.items.length === 1) setPage(page - 1);
    else records.reload();
  }, '删除打卡记录失败', '打卡记录已删除');

  const data = records.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  useEffect(() => {
    if (data && page > pages) {
      setPage(pages);
    }
  }, [data, page, pages]);
  const columns = [
    {
      key: 'time',
      title: '签到至签退',
      render: (record: AdminAttendanceRecord) => (
        <span className={styles.recordTimeRange}>{formatAdminTimeRange(record.checkInAt, record.checkOutAt)}</span>
      ),
    },
    {
      key: 'duration',
      title: '时长',
      render: (record: AdminAttendanceRecord) => record.durationSeconds == null ? '—' : formatReadableDuration(record.durationSeconds),
    },
    {
      key: 'status',
      title: '状态',
      render: (record: AdminAttendanceRecord) => (
        <span className={styles.recordStatusGroup}>
          <Tag tone={record.status === AttendanceState.Active ? 'brand' : 'neutral'}>{recordStatuses[record.status]}</Tag>
          {record.isMarked && <Tag tone="warning">异常</Tag>}
        </span>
      ),
    },
    {
      key: 'actions',
      title: '操作',
      render: (record: AdminAttendanceRecord) => (
        <span className={styles.recordActions}>
          <Button size="sm" disabled={action.busy} onClick={() => {
            if (record.isMarked) void mark(record, false);
            else setConfirm({ kind: 'mark', record });
          }}>{record.isMarked ? '取消标记' : '标记异常'}</Button>
          <Button size="sm" variant="destructive" disabled={record.status === AttendanceState.Active || action.busy}
            onClick={() => setConfirm({ kind: 'delete', record })}>删除</Button>
        </span>
      ),
    },
  ];

  return (
    <AdminQueryState {...records}>
      <div className={styles.compactRecordsWrap}>
        {data?.items.length ? (
          <Table compact aria-label="成员打卡记录" className={styles.compactRecordsTable}>
            <TableHeader><TableRow>{columns.map(column => <TableHead key={column.key}>{column.title}</TableHead>)}</TableRow></TableHeader>
            <TableBody>{data.items.map(record => <TableRow key={record.id}>
              {columns.map(column => <TableCell key={column.key}>{column.render(record)}</TableCell>)}
            </TableRow>)}</TableBody>
          </Table>
        ) : <AdminEmpty title="暂无打卡记录" />}
        {data && (pages > 1 || page > 1) && (
          <Pagination
            total={data.total}
            page={page}
            pageSize={data.pageSize}
            onPageChange={setPage}
            disabled={action.busy}
            aria-label="打卡记录分页"
          />
        )}
      </div>
      {confirm?.kind === 'mark' && (
        <OrbitModalDialog open title="标记异常打卡" description="首次标记会向该成员发送站内通知。" dismissible={!action.busy}
          onOpenChange={(open) => { if (!open) setConfirm(null); }}
          footer={<>
            <Button disabled={action.busy} onClick={() => setConfirm(null)}>取消</Button>
            <Button variant="primary" aria-busy={action.busy} disabled={action.busy} onClick={() => void mark(confirm.record, true)}>确认标记</Button>
          </>}
        />
      )}
      {confirm?.kind === 'delete' && (
        <AdminConfirm title="删除打卡记录" description="删除后会同步冲正关联的乐币记录，此操作无法撤销。"
          confirmLabel="确认删除" busy={action.busy} onClose={() => setConfirm(null)}
          onConfirm={() => void remove(confirm.record)} />
      )}
    </AdminQueryState>
  );
}
