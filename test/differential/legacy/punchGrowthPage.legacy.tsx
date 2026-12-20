// AUTO-GENERATED from 24707b1:src/pages/punch-growth/index.tsx by scripts/materialize-legacy.mjs
// 仅用于差分测试（legacy oracle）；拆分验收通过后请删除本文件。
import { GrowthPanelKey, WeeklyReportState } from '../../../src/shared/business-enums';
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
import { WeeklyTrend } from '../../../src/pages/punch-growth/WeeklyTrend';
import { GrowthCalendar } from '../../../src/pages/punch-growth/GrowthCalendar';
import { belongsToWeek, dailyMinutes, loadRecordsSince, punchDay, trendHours, type GrowthResult } from '../../../src/pages/punch-growth/growthData';
import { useGrowthRows } from '../../../src/pages/punch-growth/useGrowthRows';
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
import styles from '../../../src/pages/punch-growth/PunchGrowth.module.css';

type GrowthDrawerKind = 'records' | 'titles' | 'history' | null;

/** 只在请求成功后显示空态；失败保留请求原因和重试入口。 */
function Status({ result, retry }: { result: GrowthResult<unknown>; retry: () => void }) {
  if (result.state === 'error') return <Callout tone="danger" title="加载失败" action={<Button size="sm" onClick={retry}>重试</Button>}>{result.message}</Callout>;
  if (result.state === 'loading') return <Skeleton height={96} aria-label="正在加载" />;
  if (result.state === 'signed-out') return <Empty title="登录后查看" />;
  return <Empty title="暂无记录" />;
}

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
  const renderGrowthHistory = () => {
    if (history.result.state !== 'ready' || !history.result.rows.length) {
      return <Status {...history} />;
    }
    return <Table compact aria-label="各周考核原始汇总"><TableHeader><TableRow><TableHead>考核周</TableHead><TableHead>实际 / 目标</TableHead><TableHead>结果</TableHead></TableRow></TableHeader>
      <TableBody>{history.result.rows.map(row => <TableRow key={row.weekKey}>
        <TableCell><Button size="sm" variant="ghost" onClick={() => openWeek(row.weekKey)}>{row.weekKey}</Button></TableCell>
        <TableCell>{formatReadableDuration(row.totalDurationSeconds)} / {formatReadableDuration(row.weeklyGoalSeconds)}</TableCell>
        <TableCell><Tag tone={row.assessmentComplete ? 'success' : 'neutral'}>{row.assessmentComplete ? '达标' : '未达标'}</Tag></TableCell>
      </TableRow>)}</TableBody></Table>;
  };
  const renderTitleCollection = () => {
    if (!account || !myTitles || myTitles.catalog.length === 0) {
      const resolveEmptyTitle = () => {
        if (!account) {
          return '登录后查看称号图鉴';
        }
        if (!myTitles) {
          return '称号图鉴待同步';
        }
        return '暂无称号';
      };
      return <Empty
        title={resolveEmptyTitle()}
        description="同步完成后即可浏览工作室全部称号说明与达成条件"
      />;
    }
    return <div className={styles.drawerTitlesList}>
      <div className={styles.drawerSubBanner}>
        <Sparkles size={13} />
        <span>
          {isTitleEligible
            ? `当前生效 ${unlockedTitleCount} / ${totalTitleCount} · 历史点亮 ${everAchievedTitleCount} 项 · 佩戴后实时展示在周榜`
            : `共 ${totalTitleCount} 项工作室称号 · 当前届别仅作图鉴浏览（大一至大三可解锁佩戴）`}
        </span>
      </div>

      {/* 成就升阶规则说明卡（标准 5 进制：逢 5 进 1，星 → 月亮 → 太阳 → 皇冠） */}
      <Card className={styles.tierRulesCard} aria-label="称号成就升阶规则">
        <Button variant="ghost" size="sm"
          type="button"
          className={styles.tierRulesHead}
          onClick={() => setTierRulesOpen((v) => !v)}
          aria-expanded={tierRulesOpen}
        >
          <span className={styles.tierRulesTitle}>
            <Info size={13} />
            <span>成就升阶规则详情（逢 5 进 1）</span>
          </span>
          <span className={styles.tierRulesToggle}>
            {tierRulesOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </span>
        </Button>
        <div className={styles.tierLadderRow}>
          <span className={styles.tierLadderChip}>第 1 次 · 解锁</span>
          <span className={styles.tierLadderArrow}>→</span>
          <span className={styles.tierLadderChip}>
            <Star size={11} className={styles.tierRuleStar} fill="currentColor" />
            1–4 星（2–5 次）
          </span>
          <span className={styles.tierLadderArrow}>→</span>
          <span className={styles.tierLadderChip}>
            <Moon size={11} className={styles.tierRuleMoon} fill="currentColor" />
            1 月亮（6 次）
          </span>
          <span className={styles.tierLadderArrow}>→</span>
          <span className={styles.tierLadderChip}>
            <Sun size={11} className={styles.tierRuleSun} fill="currentColor" />
            1 太阳（26 次）
          </span>
          <span className={styles.tierLadderArrow}>→</span>
          <span className={styles.tierLadderChip}>
            <Crown size={11} className={styles.tierRuleCrown} fill="currentColor" />
            1 皇冠（126 次）
          </span>
        </div>
        {tierRulesOpen && (
          <ul className={styles.tierRulesList}>
            <li>
              <strong>进位方式（5 进制 · 逢 5 进 1）：</strong>
              达成 1 次解锁基础成就，第 2 次升为 1 星；每累计 5 颗同级图标自动进位（5 ⭐ = 1 🌙 月亮，5 🌙 = 1 ☀️ 太阳，5 ☀️ = 1 👑 皇冠）。
            </li>
            <li>
              <strong>适用范围：</strong>
              24 项周期 / 连胜 / 连续天数 / 事件称号均支持无限累计升阶；仅「收集者」「收集之王」为一次性图鉴里程碑。
            </li>
            <li>
              <strong>防刷去重口径：</strong>
              周/月类按考核周或自然月去重（每周期最多 +1）；连续 3 天类按不重叠 3 天段累计；赌王/戒赌按独立 5 连胜/5 连败轮次累计；大保底按每次抽卡回执累计；贡献王按连续 3 次正式发版 PR 轮次累计。
            </li>
            <li>
              <strong>强制状态称号：</strong>
              「求求你戒赌吧」「想吃紫蛋了」「相思了」「快思了」「体力不支」触发时强制亮牌并附带当前阶位；解除条件后撤下亮牌，但历史累计次数与阶位永久保留在图鉴中，下次触发直接延续升阶。
            </li>
          </ul>
        )}
      </Card>

      {myTitles.catalog.map((item) => {
        const isBusy = equippingId === item.id;
        const unlockCount = item.unlockCount ?? (item.unlocked ? 1 : 0);
        const stackable = item.stackable !== false;
        const tier = computeTitleAchievementTier(unlockCount, stackable);
        const hasHistory = unlockCount > 0;
        const remainingToNextMajor =
          stackable && tier.nextMajorTierCount !== null
            ? Math.max(0, tier.nextMajorTierCount - unlockCount)
            : null;
        const renderTitleEligibility = () => {
          if (!isTitleEligible) {
            return <Tag tone="neutral">{item.forced ? '状态类' : '荣誉图鉴'}</Tag>;
          }
          if (item.hidden && item.unlocked) {
            return <Tag tone="neutral">已关闭</Tag>;
          }
          if (item.forced) {
            return <Tag tone={item.unlocked ? 'warning' : 'neutral'}>
              {item.unlocked ? '自动亮牌中' : '状态预警'}
            </Tag>;
          }
          if (item.equipped) {
            return <Tag tone="success" icon={<Check size={12} />}>
              佩戴中
            </Tag>;
          }
          if (item.unlocked) {
            return <Button
              variant="primary"
              size="sm"
              aria-busy={isBusy}
              disabled={equippingId !== null}
              onClick={async () => {
                if (equippingId !== null) return;
                setEquippingId(item.id);
                try {
                  await equipTitle(item.id);
                } finally {
                  setEquippingId(null);
                }
              }}
            >
              佩戴
            </Button>;
          }
          return <Tag tone="neutral">未解锁</Tag>;
        };
        const renderTitleStack = () => {
          if (!stackable) {
            return <span className={styles.titleTierSummary}>
              一次性里程碑{hasHistory ? ' · 已永久点亮' : ''}
            </span>;
          }
          if (hasHistory) {
            return <div className={styles.titleTierLine}>
              {tier.points > 0 && (
                <TitleTierIcons count={unlockCount} stackable mode="full" size={12} />
              )}
              <span className={styles.titleTierSummary}>
                {tier.points > 0 ? `${formatTitleTierText(tier)} · ` : '基础解锁 · '}
                累计 {unlockCount} 次
                {remainingToNextMajor && tier.nextMajorTierLabel
                  ? `（再达成 ${remainingToNextMajor} 次升 ${tier.nextMajorTierLabel}）`
                  : ''}
              </span>
            </div>;
          }
          return <span className={styles.titleTierRule}>
            可升阶 · 尚未达成
          </span>;
        };
        const resolveCardClassName = () => {
          if (item.unlocked) {
            return styles.titleCardUnlocked;
          }
          if (hasHistory) {
            return styles.titleCardHistory;
          }
          return '';
        };
        return (
          <Card
            key={item.id}
            className={`${styles.titleCard} ${
                          resolveCardClassName()
              } ${item.equipped ? styles.titleCardEquipped : ''}`}
          >
            <div className={styles.titleCardTop}>
              <TitleBadge
                title={item}
                size="sm"
                dimmed={isTitleEligible && !item.unlocked}
              />
              <span className={styles.proposerTag}>提出：{item.proposer}</span>
            </div>
            <p className={styles.titleDesc}>{item.description}</p>
            <div className={styles.titleTierBox}>
              {renderTitleStack()}
              {item.stackRuleText && (
                <span className={styles.titleTierRule}>{item.stackRuleText}</span>
              )}
            </div>
            <div className={styles.titleCardFooter}>
              <span className={styles.titleProgress}>
                {item.progressText || (item.unlocked ? '已解锁' : '未解锁')}
              </span>
              <div className={styles.titleCardActions}>
                {isTitleEligible && item.unlocked && item.hideable && (
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-busy={equippingId === `vis:${item.id}`}
                    disabled={equippingId !== null}
                    onClick={async () => {
                      if (equippingId !== null) return;
                      setEquippingId(`vis:${item.id}`);
                      try {
                        await setTitleVisibility(item.id, !item.hidden);
                      } finally {
                        setEquippingId(null);
                      }
                    }}
                  >
                    {item.hidden ? '开启展示' : '关闭展示'}
                  </Button>
                )}
                {renderTitleEligibility()}
              </div>
            </div>
          </Card>
        );
      })}
    </div>;
  };
  const renderAssessmentDetail = () => {
    if (detail.result.state !== 'ready') {
      return <Status {...detail} />;
    }
    if (drawerRecords.length === 0) {
      return <Empty
        title="暂无打卡记录"
        description={recordFilterDate ? '该日期下暂无签退记录' : '完成一次签退后将在此展示'}
      />;
    }
    return <ul className={styles.recordList}>
      {drawerRecords.map((item) => (
        <li key={item.id}><Card variant="muted" padding="none" className={styles.recordRow}>
          <div>
            <div className={styles.recordDate}>
              {punchDay(item.checkInTime)}
            </div>
            <div className={styles.recordTime}>
              {new Date(item.checkInTime).toLocaleTimeString('zh-CN', {
                timeZone: 'Asia/Shanghai',
                hour: '2-digit',
                minute: '2-digit',
              })}
              {' — '}
              {item.checkOutTime
                ? new Date(item.checkOutTime).toLocaleTimeString('zh-CN', {
                  timeZone: 'Asia/Shanghai',
                  hour: '2-digit',
                  minute: '2-digit',
                })
                : '进行中'}
            </div>
          </div>
          <span className={styles.durationPill}>
            {formatReadableDuration(item.durationSeconds)}
          </span>
        </Card></li>
      ))}
    </ul>;
  };
  const resolveDetails = () => {
    if (recordWeek) {
      return `${recordWeek} 当周打卡`;
    }
    if (recordFilterDate) {
      return `${recordFilterDate} 打卡明细`;
    }
    return '全部打卡明细';
  };
  const details = <>
          <div className={styles.drawerHead}>
            <div className={styles.drawerTitle}>
              {drawer === 'records' && (
                <>
                  <Clock size={15} />
                  <span>{resolveDetails()}</span>
                </>
              )}
              {drawer === 'titles' && (
                <>
                  <Award size={15} />
                  <span>工作室称号图鉴</span>
                </>
              )}
              {drawer === 'history' && (
                <>
                  <TrendingUp size={15} />
                  <span>历史周考核记录</span>
                </>
              )}
            </div>
            <div className={styles.drawerHeadRight}>
              {drawer === 'records' && (recordFilterDate || recordWeek) && (
                <Button variant="ghost" size="sm"
                  type="button"
                  className={styles.panelLink}
                  onClick={() => { setRecordFilterDate(null); setRecordWeek(null); }}
                >
                  看全部
                </Button>
              )}
              {drawer === 'titles' && myTitles?.equippedTitleId && (
                <Button
                  variant="secondary"
                  size="sm"
                  aria-busy={equippingId === '__auto__'}
                  disabled={equippingId !== null}
                  onClick={async () => {
                    if (equippingId !== null) return;
                    setEquippingId('__auto__');
                    try {
                      await equipTitle(null);
                    } finally {
                      setEquippingId(null);
                    }
                  }}
                >
                  恢复自动
                </Button>
              )}
              <Button variant="ghost" size="sm"
                type="button"
                className={styles.drawerCloseBtn}
                aria-label="收起侧栏"
                onClick={() => setDrawer(null)}
              >
                <X size={15} />
              </Button>
            </div>
          </div>

          <div className={styles.drawerBody}>
            {drawer === 'records' && renderAssessmentDetail()}

            {drawer === 'titles' && renderTitleCollection()}

            {drawer === 'history' && renderGrowthHistory()}
          </div>
  </>;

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
        <DrawerBackdrop /><DrawerContent className={styles.narrowDrawer}><DrawerTitle className={styles.srOnly}>成长详情</DrawerTitle>{details}</DrawerContent>
      </Drawer> : drawer && <aside className={styles.sideDrawer} aria-label="成长详情侧栏">{details}</aside>}
    </div>
  );
}
