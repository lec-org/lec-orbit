import { GrowthPanelKey, WeeklyReportState } from '../../shared/business-enums';
/**
 * LecPunch 成长与记录页（一页高密度总览 + 飞书式右侧极细图标栏与滑出侧栏）：
 * - 主区一页呈现：顶部 4 项核心指标条 + 左栏月度打卡热力图 + 右栏本周周报工作台（SQLite 防丢草稿）；
 * - 右边缘提供飞书风格竖排图标栏，按需滑出「打卡明细」「称号图鉴」「历史周考核」三类侧栏，避免多 Tab 分散与大片留白。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { Card } from '@lec-space/ui/plain-card';
import { Empty } from '@lec-space/ui/empty';
import { Tag } from '@lec-space/ui/tag';
import { Drawer, DrawerBackdrop, DrawerContent, DrawerTitle } from '@lec-space/ui/drawer';
import { Field, FieldLabel } from '@lec-space/ui/field';
import { Textarea } from '@lec-space/ui/input';
import { Callout } from '@lec-space/ui/callout';
import { Skeleton } from '@lec-space/ui/skeleton';
import { Statistic } from '@lec-space/ui/statistic';
import { Progress, ProgressTrack, ProgressIndicator } from '@lec-space/ui/progress';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@lec-space/ui/table';
import { WeeklyTrend } from './WeeklyTrend';
import { GrowthCalendar } from './GrowthCalendar';
import { belongsToWeek, dailyMinutes, loadRecordsSince, punchDay, trendHours, type GrowthResult } from './growthData';
import { useGrowthRows } from './useGrowthRows';
import { Save } from '@lec-space/icons';
import {
  Award,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Crown,
  FileText,
  Info,
  Moon,
  Sparkles,
  Star,
  Sun,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  computeTitleAchievementTier,
  formatReadableDuration,
  formatTitleTierText,
  getCurrentPunchIsoWeek,
} from '@shared/punch';
import { TitleBadge, TitleBadgeList, TitleTierIcons } from '@/components/TitleBadge';
import { getOrbitClient } from '@/services/orbitClient';
import { notifyToast } from '@/services/orbitToast';
import { punchApi } from '@/services/punchApi';
import { useOrbitStore } from '@/stores/useOrbitStore';
import styles from './PunchGrowth.module.css';

import { GrowthDrawerPanel, Status, type GrowthDrawerKind } from './GrowthDrawerParts';

const fetchHistory = () => punchApi.fetchMyWeeklyHistory(12);
const todayIso = () => punchDay(new Date().toISOString());

export function PunchGrowthPage(): JSX.Element {
  const auth = useOrbitStore((s) => s.auth);
  const shell = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(true);
  useEffect(() => {
    if (!shell.current) return;
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < 1040));
    observer.observe(shell.current);
    return () => observer.disconnect();
  }, []);
  const weeklyStats = useOrbitStore((s) => s.weeklyStats);
  const points = useOrbitStore((s) => s.points);
  // 背包 collection 每项对应一种卡牌，quantity 包含该种卡牌的重复持有张数。
  const cardsCount = useOrbitStore(s => s.cardGame?.collection?.reduce((sum, item) => sum + item.quantity, 0));
  const myTitles = useOrbitStore((s) => s.myTitles);
  const equipTitle = useOrbitStore((s) => s.equipTitle);
  const setTitleVisibility = useOrbitStore((s) => s.setTitleVisibility);
  const segment = useOrbitStore((s) => s.growthSegment);
  const setSegment = useOrbitStore((s) => s.setGrowthSegment);

  const [drawer, setDrawer] = useState<GrowthDrawerKind>(null);
  const [recordFilterDate, setRecordFilterDate] = useState<string | null>(null);
  const [equippingId, setEquippingId] = useState<string | null>(null);
  const [tierRulesOpen, setTierRulesOpen] = useState(true);
  const [month, setMonth] = useState(() => todayIso().slice(0, 7));
  const [selectedDate, setSelectedDate] = useState(todayIso);

  const [recordWeek, setRecordWeek] = useState<string | null>(null);
  const account = auth.authenticated ? auth.profile?.subject ?? 'authenticated' : null;
  const history = useGrowthRows(account, fetchHistory);
  const chartRows = useMemo(() => trendHours(history.result.state === 'ready' ? history.result.rows : []), [history.result]);
  // 查看全部才拉完分页；翻月、按周下钻只翻到视图所需的最早日期。
  const rangeStart = drawer === 'records' && !recordFilterDate && !recordWeek ? '' : [month + '-01', recordWeek ?? month + '-01', recordFilterDate ?? month + '-01'].sort()[0];
  const fetchRecords = useCallback((active: () => boolean) => loadRecordsSince(rangeStart, page => punchApi.fetchMyRecords(100, page), active), [rangeStart]);
  const detail = useGrowthRows(account === null ? null : `${account}:${rangeStart}`, fetchRecords);
  const records = detail.result.state === 'ready' ? detail.result.rows : [];

  const currentWeek = useMemo(() => getCurrentPunchIsoWeek(), []);
  const draftKey = `orbit:growth-draft:${account ?? 'guest'}:${currentWeek}`;
  const draftRevision = useRef(0);
  const [draftDirty, setDraftDirty] = useState(false);
  const [draftError, setDraftError] = useState(false);
  const [reportText, setReportText] = useState('');
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(null);
  const [submittedAt, setSubmittedAt] = useState<string | null>(null);
  const [submittingReport, setSubmittingReport] = useState(false);

  // 兼容从工作室点击「我的称号」跳转：自动滑出右侧「称号图鉴」侧栏
  useEffect(() => {
    if (segment === GrowthPanelKey.Titles) {
      setDrawer('titles');
      setSegment(GrowthPanelKey.Calendar);
    } else if (segment === 'assessment') {
      setDrawer('history');
      setSegment(GrowthPanelKey.Calendar);
    }
  }, [segment, setSegment]);

  // Esc 快捷键收起右侧滑出侧栏
  useEffect(() => {
    if (!drawer || narrow) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawer(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer, narrow]);

  // 输入先写账号隔离的恢复副本，再防抖同步 SQLite；关闭页面不丢最后一次输入（包括清空正文）。
  const updateReport = (text: string) => {
    draftRevision.current++;
    setReportText(text);
    setDraftDirty(true);
    try { localStorage.setItem(draftKey, text); } catch { setDraftError(true); }
  };
  useEffect(() => {
    let active = true;
    const revision = ++draftRevision.current;
    let recovery: string | null = null;
    try { recovery = localStorage.getItem(draftKey); } catch { /* 仍可从 SQLite 恢复。 */ }
    setReportText(recovery ?? '');
    setSubmittedAt(null);
    setDraftSavedAt(null);
    setDraftDirty(recovery !== null);
    setDraftError(false);
    void (async () => {
      const local = await getOrbitClient().storage.getWeeklyDraft(currentWeek).catch(() => null);
      if (!active) return;
      if (local && recovery === null && draftRevision.current === revision) {
        setReportText(local.content);
        setDraftSavedAt(local.updatedAt);
      }
      if (!account) return;
      const remote = await punchApi.fetchWeeklyReport(currentWeek).catch(() => null);
      if (!active || !remote) return;
      if (remote.status === WeeklyReportState.Generated) setSubmittedAt(remote.submittedAt ?? remote.generatedAt ?? remote.updatedAt ?? null);
      if (recovery === null && !local && draftRevision.current === revision && remote.content) setReportText(remote.content);
    })();
    return () => { active = false; };
  }, [draftKey, currentWeek, account]);

  useEffect(() => {
    if (!draftDirty) return;
    let active = true;
    const revision = draftRevision.current;
    const timer = window.setTimeout(async () => {
      try {
        const saved = await getOrbitClient().storage.saveWeeklyDraft(currentWeek, reportText);
        if (!active || revision !== draftRevision.current) return;
        setDraftSavedAt(saved.updatedAt);
        setDraftDirty(false);
        setDraftError(false);
        if (window.orbit) localStorage.removeItem(draftKey);
      } catch { if (active) setDraftError(true); }
    }, 600);
    return () => { active = false; window.clearTimeout(timer); };
  }, [reportText, currentWeek, draftKey, draftDirty]);

  const calendarDays = useMemo(() => dailyMinutes(records), [records]);
  const selectedDayRecords = records.filter(rec => punchDay(rec.checkInTime) === selectedDate);
  const drawerRecords = records.filter(rec => {
    const day = punchDay(rec.checkInTime);
    return recordWeek ? belongsToWeek(day, recordWeek) : !recordFilterDate || day === recordFilterDate;
  });
  /** 周考核的实际时长还可能包含人工调整；这里只下钻原始打卡明细。 */
  const openWeek = (week: string) => { setRecordFilterDate(null); setRecordWeek(week); setDrawer('records'); };

  const weekTotalSeconds = weeklyStats?.totalDurationSeconds ?? 0;
  const weekTargetSeconds = weeklyStats?.targetDurationSeconds ?? 0;
  const progressPct =
    weekTargetSeconds > 0
      ? Math.min(100, Math.floor((weekTotalSeconds / weekTargetSeconds) * 100))
      : null;
  const remainingSeconds = Math.max(0, weekTargetSeconds - weekTotalSeconds);
  const unlockedTitleCount = myTitles?.catalog.filter((c) => c.unlocked).length ?? 0;
  const everAchievedTitleCount =
    myTitles?.catalog.filter((c) => c.unlocked || (c.unlockCount ?? 0) > 0).length ?? 0;
  const totalTitleCount = myTitles?.catalog.length ?? 0;
  const isTitleEligible = myTitles?.eligible !== false;

  const toggleDrawer = (kind: Exclude<GrowthDrawerKind, null>) => {
    if (drawer === kind) {
      setDrawer(null);
      return;
    }
    if (kind === 'records') {
      setRecordFilterDate(null);
      setRecordWeek(null);
    }
    setDrawer(kind);
  };

  const handleCalendarSelect = (date: string) => {
    setSelectedDate(date);
    setRecordWeek(null);
    setRecordFilterDate(date);
    setDrawer('records');
  };

  const handleSubmitReport = async () => {
    if (submittingReport || !reportText.trim()) return;
    setSubmittingReport(true);
    try {
      const savedDraft = await getOrbitClient().storage.saveWeeklyDraft(currentWeek, reportText);
      setDraftSavedAt(savedDraft.updatedAt);
      const savedRemote = await punchApi.saveWeeklyReport(currentWeek, reportText);
      setSubmittedAt(
        savedRemote.submittedAt ?? savedRemote.generatedAt ?? savedRemote.updatedAt ?? new Date().toISOString(),
      );
      notifyToast({
        tone: 'success',
        title: '周报已提交',
        description: '已同步至服务端，并保留本地 SQLite 备份。',
      });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '周报提交失败（草稿已安全保留）',
        description: err instanceof Error ? err.message : '请检查网络连接后重试。',
      });
    } finally {
      setSubmittingReport(false);
    }
  };

  const pending = account ? '待同步' : '未登录';
  const renderWeeklyReportSubmission = () => {
    if (submittedAt) {
      return `已提交于 ${new Date(submittedAt).toLocaleString('zh-CN')}${
                        draftSavedAt
          ? ` · 本地草稿保存于 ${new Date(draftSavedAt).toLocaleTimeString('zh-CN')}`
          : ''
        }`;
    }
    if (draftSavedAt) {
      return `SQLite 本地草稿自动保存于 ${new Date(draftSavedAt).toLocaleTimeString('zh-CN')}`;
    }
    return '输入自动防抖保存至本地 SQLite，断网或重启不丢字';
  };
  const resolvePunchGrowthPage = () => {
    if (selectedDayRecords.length === 0) {
      return <div className={styles.dayPreviewEmpty}>当天暂无打卡记录，点击有色日期可快速查看</div>;
    }
    return <div className={styles.dayPreviewList}>
      {selectedDayRecords.slice(0, 3).map((rec) => (
        <div key={rec.id} className={styles.dayPreviewRow}>
          <span className={styles.dayPreviewTime}>
            {new Date(rec.checkInTime).toLocaleTimeString('zh-CN', {
              timeZone: 'Asia/Shanghai',
              hour: '2-digit',
              minute: '2-digit',
            })}
            {' — '}
            {rec.checkOutTime
              ? new Date(rec.checkOutTime).toLocaleTimeString('zh-CN', {
                timeZone: 'Asia/Shanghai',
                hour: '2-digit',
                minute: '2-digit',
              })
              : '进行中'}
          </span>
          <span className={styles.dayPreviewDur}>
            {formatReadableDuration(rec.durationSeconds)}
          </span>
        </div>
      ))}
    </div>;
  };
  const resolveDescription = () => {
    if (account && weeklyStats) {
      if (weekTargetSeconds > 0) {
        return <><span className={styles.metricPhrase}>目标 {formatReadableDuration(weekTargetSeconds)}</span>{' · '}
          <span className={styles.metricPhrase}>还差 {formatReadableDuration(remainingSeconds)}</span></>;
      }
      return '本周未设置时长目标';
    }
    return undefined;
  };
  const resolveStatisticValue = () => {
    if (account && weeklyStats) {
      if (weeklyStats.qualified) {
        return '已达标';
      }
      return '未达标';
    }
    return pending;
  };
  const drawerPanelProps = {
    drawer,
    recordFilterDate,
    recordWeek,
    myTitles,
    account,
    isTitleEligible,
    unlockedTitleCount,
    everAchievedTitleCount,
    totalTitleCount,
    equippingId,
    tierRulesOpen,
    setTierRulesOpen,
    setEquippingId,
    onEquipTitle: equipTitle,
    onSetTitleVisibility: setTitleVisibility,
    onClearFilter: () => { setRecordFilterDate(null); setRecordWeek(null); },
    onClose: () => setDrawer(null),
    history,
    detail,
    drawerRecords,
    onOpenWeek: openWeek,
  };
  return (
    <div ref={shell} className={styles.shell}>
      {/* 主区：高密度一页总览 */}
      <div className={styles.workspace}>
        <header className={styles.header}>
          <div>
            <div className={styles.titleRow}>
              <h1 className={styles.heading}>成长与记录</h1>
              <span className={styles.weekPill}>{weeklyStats?.week ?? currentWeek}</span>
            </div>
            <p className={styles.subheading}>
              本周考核进度、打卡热力图与防丢周报一页总览 · 点击右上角或卡片可滑出右侧明细、称号图鉴与历史考核
            </p>
          </div>
          <div className={styles.headerQuickActions}>
            <Button variant="ghost" size="sm"
              type="button"
              className={`${styles.quickChip} ${drawer === 'records' ? styles.quickChipActive : ''}`}
              onClick={() => toggleDrawer('records')}
            >
              <Clock size={13} />
              <span>打卡明细</span>
            </Button>
            <Button variant="ghost" size="sm"
              type="button"
              className={`${styles.quickChip} ${drawer === 'titles' ? styles.quickChipActive : ''}`}
              onClick={() => toggleDrawer('titles')}
            >
              <Award size={13} />
              <span>称号图鉴</span>
            </Button>
            <Button variant="ghost" size="sm"
              type="button"
              className={`${styles.quickChip} ${drawer === 'history' ? styles.quickChipActive : ''}`}
              onClick={() => toggleDrawer('history')}
            >
              <TrendingUp size={13} />
              <span>历史考核</span>
            </Button>
          </div>
        </header>

        {/* 顶部 4 卡紧凑指标条 */}
        <section className={styles.kpiStrip} aria-label="核心成长指标">
          <Card className={styles.kpiCard}>
            <Statistic size="sm" label="本周累计专注" value={account && weeklyStats ? formatReadableDuration(weekTotalSeconds) : pending} />
            {account && weeklyStats && progressPct !== null && <Progress tone={progressPct >= 100 ? 'success' : 'brand'} value={progressPct} aria-label={`考核进度 ${progressPct}%`}><ProgressTrack className={styles.progressTrack}><ProgressIndicator /></ProgressTrack></Progress>}
          </Card>
          <Card className={styles.kpiCard}>
            <Statistic size="sm" label="考核状态" value={resolveStatisticValue()}
              description={resolveDescription()} />
          </Card>
          <Card className={styles.kpiCard}><Statistic size="sm" label="可用乐币" value={account && points ? points.totalPoints : pending}
            suffix={account && points ? '枚' : undefined} description={account && Number.isFinite(cardsCount) ? `持有卡牌 ${cardsCount} 张` : undefined} /></Card>
          <Card className={styles.kpiCard}>
            <Statistic size="sm" label="对外亮牌称号" value={account && myTitles ? myTitles.displayTitles.length : pending} />
            <div className={styles.titleFooter}>
              {account && myTitles && <TitleBadgeList titles={myTitles.displayTitles} size="xs" maxVisible={2} />}
              <Button className={styles.titleLink} size="sm" variant="ghost" onClick={() => toggleDrawer('titles')}>查看称号图鉴</Button>
            </div>
          </Card>
        </section>

        {/* 主区双栏：左打卡热力图 + 右周报工作台 */}
        <div className={styles.bentoGrid}>
          <Card className={styles.panel}>
            <div className={styles.panelHead}>
              <span className={styles.panelTitle}>月度打卡热力图</span>
              <Button variant="ghost" size="sm"
                type="button"
                className={styles.panelLink}
                onClick={() => {
                  setRecordFilterDate(null);
                  setRecordWeek(null);
                  setDrawer('records');
                }}
              >
                全部明细 →
              </Button>
            </div>
            {account && <GrowthCalendar month={month} minutes={detail.result.state === 'ready' ? calendarDays : undefined} today={todayIso()}
              selected={selectedDate} onSelect={handleCalendarSelect} onMonth={setMonth} />}
            {detail.result.state !== 'ready' && <Status {...detail} />}
            {detail.result.state === 'ready' && <div className={styles.dayPreview}>
              <div className={styles.dayPreviewHead}>
                <span className={styles.dayPreviewTitle}>{selectedDate} 打卡摘要</span>
                {selectedDayRecords.length > 0 && (
                  <Button variant="ghost" size="sm"
                    type="button"
                    className={styles.panelLink}
                    onClick={() => {
                      setRecordWeek(null);
                      setRecordFilterDate(selectedDate);
                      setDrawer('records');
                    }}
                  >
                    侧栏展开 ({selectedDayRecords.length})
                  </Button>
                )}
              </div>
              {resolvePunchGrowthPage()}
            </div>}
          </Card>

          <Card className={styles.panel}>
            <div className={styles.panelHead}>
              <div className={styles.panelTitleWrap}>
                <span className={styles.panelTitle}>
                  <FileText size={14} /> 本周周报工作台（{currentWeek}）
                </span>
                <span className={styles.draftHint}>
                  {renderWeeklyReportSubmission()}
                </span>
              </div>
              <Button
                className={styles.submitReport}
                variant={reportText.trim() && auth.authenticated ? 'primary' : 'secondary'}
                size="sm"
                icon={<Save size={14} />}
                aria-busy={submittingReport}
                disabled={submittingReport || !auth.authenticated || !reportText.trim()}
                onClick={() => void handleSubmitReport()}
              >
                提交周报
              </Button>
            </div>
            <div className={styles.reportBody}>
              <Field><FieldLabel>周报正文</FieldLabel>
              <Textarea
                rows={13}
                placeholder="记录本周完成的代码提交、算法训练、文档沉淀与下周计划..."
                value={reportText}
                onValueChange={updateReport}
              /></Field>
              {draftError && <Callout tone="warning">未能确认本地草稿已保存，请先复制正文备份。</Callout>}
            </div>
          </Card>
        </div>
        {history.result.state === 'ready' && chartRows.length
          ? <WeeklyTrend rows={chartRows} onSelectWeek={openWeek} />
          : <Card className={styles.panel} title="历史考核趋势"><Status {...history} /></Card>}
      </div>

      {narrow ? <Drawer side="right" open={drawer !== null} onOpenChange={open => { if (!open) setDrawer(null); }}>
        <DrawerBackdrop /><DrawerContent className={styles.narrowDrawer}><DrawerTitle className={styles.srOnly}>成长详情</DrawerTitle><GrowthDrawerPanel {...drawerPanelProps} /></DrawerContent>
      </Drawer> : drawer && <aside className={styles.sideDrawer} aria-label="成长详情侧栏"><GrowthDrawerPanel {...drawerPanelProps} /></aside>}
    </div>
  );
}
