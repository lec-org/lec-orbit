import { CalendarEventSource, OrbitNavKey } from '../../shared/business-enums';
/**
 * Orbit「今日专注」10 类首页小组件内容渲染器：
 * 每个小组件均感知自身当前在网格中的占位 `(w, h)`，自动在紧凑 / 标准 / 宽大密度间切换排版，
 * 列表类小组件内部采用局部滚动，确保外层首页画布零离屏滚动。
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type JSX, type MouseEvent as ReactMouseEvent } from 'react';
import { Avatar } from '@lec-space/ui/avatar';
import { Badge } from '@lec-space/ui/plain-badge';
import { GlassButton } from '@lec-space/ui/button';
import { Button } from '@lec-space/ui/plain-button';
import { Progress, ProgressTrack, ProgressIndicator, Spinner } from '@lec-space/ui/progress';
import { Statistic } from '@lec-space/ui/statistic';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Switch } from '@lec-space/ui/plain-switch';
import { Tag } from '@lec-space/ui/tag';
import { Clock3, Flame, Users } from '@lec-space/icons';
import {
  Bell,
  BellOff,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Circle,
  Coins,
  Crown,
  IdCard,
  MapPin,
} from 'lucide-react';
import {
  formatClockDuration,
  formatAdminAdjustment,
  remainingExtraDraws,
  getCurrentPunchIsoWeek,
  isoWeekToMondayKey,
  type CardGameView,
  formatReadableDuration,
  type AttendanceSnapshot,
  type NetworkPolicyStatus,
  type PointsSummary,
  type TeamActiveMember,
  type TeamWeeklyRankingItem,
} from '@shared/punch';
import { expandCoursesForDate, eventCoversDate, type CalendarEvent, type CalendarTask } from '@shared/calendar';
import { formatLocalDate, type ScheduleDetail } from '@shared/schedule';
import {
  dutyWeekDetails,
  isDutyMemberMatch,
  normalizeDutyMemberName,
  type DutySchedule,
} from '@shared/duty';
import type { HomeWidgetPlacement } from '@shared/homeWidgets';
import { TitleBadgeList } from '@/components/TitleBadge';
import { getOrbitClient } from '@/services/orbitClient';
import type { OrbitNavTab } from '@/stores/useOrbitStore';
import type { MemberProfileSeed } from '@/components/MemberProfileDialog';
import styles from './PunchToday.module.css';

const GlyphEmber = lazy(() => import('./GlyphEmber'));

export interface HomeWidgetRenderContext {
  nowMs: number;
  authenticated: boolean;
  isStudioMember: boolean;
  currentSubject: string | null;
  currentUsername: string | null;
  currentDisplayName?: string | null;
  resolvedTheme: 'light' | 'dark';
  editMode: boolean;

  attendance: AttendanceSnapshot | null;
  liveSessionSeconds: number;
  todayTotalSeconds: number;
  weekTotalSeconds: number | null;
  cardGame: CardGameView | null;
  weekTargetSeconds: number;
  weekPercent: number;
  frenzyActive: boolean;
  frenzyFlamesEnabled: boolean;
  networkStatus: NetworkPolicyStatus | null;
  punchBusy: boolean;
  onTogglePunch: () => void;

  points: PointsSummary | null;
  remindersEnabled: boolean;
  onToggleReminders: (checked: boolean) => void;

  teamActive: TeamActiveMember[];
  selectedMemberId: string | null;
  /** 值日名单和周榜共用工作室成员名片。 */
  onOpenProfile: (seed: MemberProfileSeed) => void;
  onSelectMember: (member: TeamActiveMember, e: ReactMouseEvent<HTMLElement>) => void;

  duty: { index: number; dates: string };
  dutySchedule: DutySchedule | null;
  dutyMessage: string;

  scheduleDetail: ScheduleDetail | null;
  scheduleLoadError?: string | null;
  scheduleLoading?: boolean;
  onRetrySchedule?: () => void;
  calendarEvents: CalendarEvent[];
  studioEvents: CalendarEvent[];
  calendarTasks: CalendarTask[];
  calendarLoadError?: string | null;
  calendarLoading?: boolean;
  onRetryCalendar?: () => void;
  onToggleTask: (taskId: string, completed: boolean) => void;

  teamRanking: TeamWeeklyRankingItem[];
  onNavigateTab: (tab: OrbitNavTab) => void;
}

interface WidgetProps {
  placement: HomeWidgetPlacement;
  ctx: HomeWidgetRenderContext;
}

/** 根据小组件类型分发对应内容渲染器 */
export function HomeWidgetContent({ placement, ctx }: WidgetProps): JSX.Element {
  switch (placement.id) {
    case 'punch-timer':
      return <PunchTimerWidget placement={placement} ctx={ctx} />;
    case 'duty-roster':
      return <DutyRosterWidget placement={placement} ctx={ctx} />;
    case 'studio-presence':
      return <StudioPresenceWidget placement={placement} ctx={ctx} />;
    case 'weekly-progress':
      return <WeeklyProgressWidget placement={placement} ctx={ctx} />;
    case 'entertainment-time': {
      const game = ctx.cardGame?.week === isoWeekToMondayKey(getCurrentPunchIsoWeek(new Date(ctx.nowMs)))
        ? ctx.cardGame : null;
      return <div className={styles.widgetFill}>
        <span className={styles.widgetTitle}>本周卡牌娱乐时长</span>
        <strong className={styles.kpiValue}>{game ? formatAdminAdjustment(game.entertainmentSeconds) : '待同步'}</strong>
        <span className={styles.widgetSubHint}>额外抽卡次数：{game ? remainingExtraDraws(game) : '—'} 次</span>
      </div>;
    }
    case 'team-points':
      return <CoinBalanceWidget placement={placement} ctx={ctx} />;
    case 'focus-reminder':
      return <FocusReminderWidget placement={placement} ctx={ctx} />;
    case 'today-courses':
      return <TodayCoursesWidget placement={placement} ctx={ctx} />;
    case 'today-agenda':
      return <TodayAgendaWidget placement={placement} ctx={ctx} />;
    case 'weekly-ranking':
      return <WeeklyRankingWidget placement={placement} ctx={ctx} />;
  }
}

function PunchTimerWidget({ placement, ctx }: WidgetProps): JSX.Element {
  const compact = placement.w <= 2;
  const spacious = placement.w >= 4 || placement.h >= 3;
  const networkDenied = ctx.networkStatus?.allowed === false;
  const checksWifi = Boolean(ctx.networkStatus?.wifiFingerprintEnabled);
  const legacyNetworkBlock = ctx.networkStatus?.isAllowlisted === undefined && networkDenied && !checksWifi;
  const showEnvHint = ctx.authenticated && networkDenied && checksWifi;
  const showEmber = ctx.frenzyActive && ctx.frenzyFlamesEnabled;
  const resolveActionLabel = () => {
    if (ctx.punchBusy) {
      if (ctx.attendance?.isCheckedIn) {
        return '签退中…';
      }
      return '签到中…';
    }
    if (!ctx.authenticated) {
      return '登录 LecSSO 签到';
    }
    if (ctx.attendance?.isCheckedIn) {
      return '结束专注并签退';
    }
    return '开始今日签到';
  };
  const actionLabel = resolveActionLabel();
  const actionProps = {
    onClick: ctx.onTogglePunch,
    icon: ctx.punchBusy ? <Spinner size="sm" aria-hidden="true" /> : undefined,
    'data-checkout': ctx.attendance?.isCheckedIn || undefined,
    disabled: ctx.editMode || ctx.punchBusy || (ctx.authenticated && !ctx.attendance?.isCheckedIn && legacyNetworkBlock),
    'aria-busy': ctx.punchBusy,
  };
  const hintText =
    ctx.networkStatus?.scanError ||
    ctx.networkStatus?.reason ||
    '请确认在工作室内并开启 Wi-Fi 开关（无需连接热点）';

  /** 渲染打卡主操作按钮（火焰已改为 Canvas 2D，不再需要回避液态玻璃）。 */
  const resolvePunchTimerWidget = () => (
    <GlassButton {...actionProps} size={compact ? 'sm' : 'md'} material="tinted"
      className={styles.focusAction} iconPosition="start">{actionLabel}</GlassButton>
  );
  const resolveTone = () => {
    if (ctx.attendance?.isCheckedIn) {
      if (ctx.frenzyActive) {
        return 'warning';
      }
      return 'success';
    }
    return 'neutral';
  };
  return (
    <div className={`${styles.widgetFill} ${styles.punchWidget}`}>
      {showEmber && (
        <Suspense fallback={null}>
          <GlyphEmber
            className={styles.emberBackground}
            backgroundColor="var(--lg-surface)"
            mode={ctx.resolvedTheme === 'dark' ? 'glow' : 'ink'}
            interactive={false}
            glyphSize={10.5}
            height={(0.7 * 2) / 3}
            quality={0.8}
          />
        </Suspense>
      )}

      <div className={styles.heroTop}>
        <div className={styles.punchBadges}>
          <Tag
            tone={resolveTone()}
            icon={<Clock3 size={13} />}
          >
            {ctx.attendance?.isCheckedIn ? '专注计时中' : '尚未签到'}
          </Tag>
          {ctx.frenzyActive && (
            <Tag tone="warning" icon={<Flame size={13} />}>
              狂热打卡
            </Tag>
          )}
        </div>
        <span className={styles.todayHint}>今日 {formatReadableDuration(ctx.todayTotalSeconds)}</span>
      </div>

      <div
        className={`${styles.clockDisplay} ${compact ? styles.clockCompact : ''} ${
          spacious ? styles.clockSpacious : ''
        }`}
      >
        {ctx.attendance?.isCheckedIn ? formatClockDuration(ctx.liveSessionSeconds) : '00:00:00'}
      </div>

      <div className={styles.heroFooter}>
        {resolvePunchTimerWidget()}

        {showEnvHint && (
          <div className={styles.envHint}>
            <span className={styles.envHintText} title={hintText}>
              {hintText}
            </span>
            {ctx.networkStatus?.scanPermissionDenied && (
              <Button
                variant="secondary"
                size="sm"
                disabled={ctx.editMode}
                onClick={() => void getOrbitClient().system.openLocationSettings()}
              >
                打开定位设置
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 根据 WheelEvent.deltaMode 将滚轮增量换算为像素缩放系数。
 */
import { DutyRosterWidget } from './widgets/DutyRosterWidget';
import { FocusReminderWidget } from './widgets/FocusReminderWidget';
function StudioPresenceWidget({ placement, ctx }: WidgetProps): JSX.Element {
  const compact = placement.h <= 1;

  const resolveStudioPresenceWidget = () => {
    if (ctx.teamActive.length === 0) {
      return <div className={styles.compactEmpty}>
        <Users size={22} className={styles.compactEmptyIcon} />
        <div>
          <div className={styles.compactEmptyTitle}>
            {ctx.authenticated ? '此刻暂无伙伴在线打卡' : '登录后查看在岗伙伴'}
          </div>
          {!compact && (
            <div className={styles.compactEmptyDesc}>
              {ctx.authenticated ? '成为今天第一位点亮工作室的人吧' : '点击打卡按钮使用 LecSSO 登录'}
            </div>
          )}
        </div>
      </div>;
    }
    return <div className={styles.presenceList}>
      {ctx.teamActive.map((member) => (
        <Button variant="ghost" size="sm"
          key={member.userId}
          type="button"
          data-presence-chip="true"
          disabled={ctx.editMode}
          className={`${styles.presenceChip} ${
                  ctx.selectedMemberId === member.userId ? styles.presenceChipActive : ''
            }`}
          onClick={(e) => ctx.onSelectMember(member, e)}
        >
          <Avatar src={member.avatar ?? undefined} alt={member.realName || member.displayName} fallback={member.displayName.slice(0, 1)} size="sm" />
          <div className={styles.presenceMeta}>
            <div className={styles.presenceNameRow}>
              <span className={styles.presenceName}>{member.displayName}</span>
              <TitleBadgeList titles={member.titles} size="xs" maxVisible={1} />
            </div>
            <span className={styles.presenceSub}>
              <Flame size={11} /> {member.teamName || '工作室成员'}
            </span>
          </div>
        </Button>
      ))}
    </div>;
  };
  return (
    <div className={styles.widgetFill}>
      <div className={styles.widgetHeaderRow}>
        <span className={styles.widgetTitle}>
          <Users size={15} /> 工作室实时在岗
          <span className={styles.countPill}>{ctx.teamActive.length}</span>
        </span>
        {!compact && <span className={styles.widgetSubHint}>点击头像查看详情</span>}
      </div>

      <div className={styles.widgetScrollArea}>
        {resolveStudioPresenceWidget()}
      </div>
    </div>
  );
}

function WeeklyProgressWidget({ placement, ctx }: WidgetProps): JSX.Element {
  const tall = placement.h >= 2;
  return (
    <div className={styles.widgetFill}>
      <div className={styles.widgetHeaderRow}>
        <span className={styles.widgetTitle}>本周考核</span>
        <Tag tone={ctx.weekPercent >= 100 ? 'success' : 'brand'}>{ctx.weekTotalSeconds === null ? '待同步' : `${ctx.weekPercent}%`}</Tag>
      </div>

      <div className={styles.kpiMainRow}>
        <strong className={tall ? styles.kpiValueLarge : styles.kpiValue}>
          {ctx.weekTotalSeconds === null ? '—' : formatReadableDuration(ctx.weekTotalSeconds)}
        </strong>
        <span className={styles.kpiSub}>/ 目标 {formatReadableDuration(ctx.weekTargetSeconds)}</span>
      </div>

      {ctx.weekTotalSeconds !== null && <Progress tone={ctx.weekPercent >= 100 ? 'success' : 'brand'} value={ctx.weekPercent} aria-label="本周考核完成比例"><ProgressTrack className={styles.progressTrack}><ProgressIndicator /></ProgressTrack></Progress>}

      {tall && ctx.weekTotalSeconds !== null && (
        <p className={styles.widgetSubHint} style={{ marginTop: 'auto' }}>
          {ctx.weekPercent >= 100
            ? '本周目标已达标，继续保持节奏！'
            : `距离本周达标还差 ${formatReadableDuration(
                Math.max(0, ctx.weekTargetSeconds - ctx.weekTotalSeconds),
              )}`}
        </p>
      )}
    </div>
  );
}

function CoinBalanceWidget({ placement, ctx }: WidgetProps): JSX.Element {
  const mini = placement.w === 1 && placement.h === 1;
  const total = ctx.points?.totalPoints ?? '—';

  if (mini) {
    return (
      <div className={`${styles.widgetFill} ${styles.miniTile}`}>
        <div className={styles.miniTileHead}>
          <Coins size={15} className={styles.accentIcon} />
          <span className={styles.miniTileLabel}>乐币</span>
        </div>
        <div className={styles.miniTileValue}>
          <strong>{total}</strong>
          <span>枚</span>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.widgetFill}>
      <div className={styles.widgetHeaderRow}>
        <span className={styles.widgetTitle}>
          <Coins size={15} className={styles.accentIcon} /> 乐币
        </span>
        {typeof ctx.points?.weekPoints === 'number' && ctx.points.weekPoints > 0 && (
          <Tag tone="success">本周收入 {ctx.points.weekPoints} 枚</Tag>
        )}
      </div>
      <div className={styles.kpiMainRow}>
        <Statistic size="md" value={total} label="可用乐币" suffix="枚" />
      </div>
    </div>
  );
}
function TodayCoursesWidget({ ctx }: WidgetProps): JSX.Element {
  const nowDate = useMemo(() => new Date(ctx.nowMs), [Math.floor(ctx.nowMs / 60_000)]);
  const todayStr = useMemo(() => formatLocalDate(nowDate), [nowDate]);
  const nowMinutes = nowDate.getHours() * 60 + nowDate.getMinutes();

  const courses = useMemo(
    () => expandCoursesForDate(ctx.scheduleDetail, todayStr),
    [ctx.scheduleDetail, todayStr],
  );

  const resolveTodayCoursesWidget = () => {
    if (ctx.scheduleLoadError && !ctx.scheduleDetail) {
      return <div className={styles.compactEmpty}>
        <BookOpen size={20} className={styles.compactEmptyIcon} />
        <div>
          <div className={styles.compactEmptyTitle}>课表加载失败</div>
          <div className={styles.compactEmptyDesc}>{ctx.scheduleLoadError}</div>
          {ctx.onRetrySchedule && (
            <div style={{ marginTop: 8 }}>
              <Button
                size="sm"
                variant="secondary"
                aria-busy={Boolean(ctx.scheduleLoading)}
                disabled={ctx.editMode}
                onClick={ctx.onRetrySchedule}
              >
                重试加载
              </Button>
            </div>
          )}
        </div>
      </div>;
    }
    if (!ctx.scheduleDetail) {
      return <div className={styles.compactEmpty}>
        <BookOpen size={20} className={styles.compactEmptyIcon} />
        <div>
          <div className={styles.compactEmptyTitle}>暂未导入课表</div>
          <div className={styles.compactEmptyDesc}>前往「日程课表」一键导入教务课表</div>
        </div>
      </div>;
    }
    if (courses.length === 0) {
      return <div className={styles.compactEmpty}>
        <BookOpen size={20} className={styles.compactEmptyIcon} />
        <div>
          <div className={styles.compactEmptyTitle}>今天没有排课</div>
          <div className={styles.compactEmptyDesc}>可以安心投入工作室项目或自习啦</div>
        </div>
      </div>;
    }
    return <div className={styles.listStack}>
      {courses.map((item) => {
        const ongoing = nowMinutes >= item.startMinutes && nowMinutes < item.endMinutes;
        const finished = nowMinutes >= item.endMinutes;
        return (
          <div
            key={`${item.course.id}-${item.meeting.id}`}
            className={`${styles.courseRow} ${ongoing ? styles.courseRowActive : ''} ${
                    finished ? styles.rowMuted : ''
              }`}
          >
            <span
              className={styles.courseColorBar}
              style={{ backgroundColor: item.course.color || 'var(--lg-brand)' }}
            />
            <div className={styles.listItemMain}>
              <div className={styles.listItemTitleRow}>
                <span className={styles.listItemTitle}>{item.course.name}</span>
                {ongoing && <Tag tone="success">进行中</Tag>}
              </div>
              <div className={styles.listItemMeta}>
                <span>
                  {item.startTime}–{item.endTime} · 第{item.meeting.startSection}–{item.meeting.endSection}节
                </span>
                {item.meeting.location && (
                  <span className={styles.inlineMeta}>
                    <MapPin size={11} /> {item.meeting.location}
                  </span>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>;
  };
  return (
    <div className={styles.widgetFill}>
      <div className={styles.widgetHeaderRow}>
        <span className={styles.widgetTitle}>
          <BookOpen size={15} /> 今日课表
          {courses.length > 0 && <Badge size="sm" count={courses.length} />}
        </span>
        <Button variant="ghost" size="sm"
          type="button"
          className={styles.widgetLinkBtn}
          disabled={ctx.editMode}
          onClick={() => ctx.onNavigateTab(OrbitNavKey.Schedule)}
        >
          完整课表 <ChevronRight size={13} />
        </Button>
      </div>

      <div className={styles.widgetScrollArea}>
        {resolveTodayCoursesWidget()}
      </div>
    </div>
  );
}

function TodayAgendaWidget({ ctx }: WidgetProps): JSX.Element {
  const todayStr = useMemo(
    () => formatLocalDate(new Date(ctx.nowMs)),
    [Math.floor(ctx.nowMs / 60_000)],
  );

  const todayEvents = useMemo(() => {
    const merged = [...ctx.calendarEvents, ...ctx.studioEvents].filter((ev) =>
      eventCoversDate(ev, todayStr),
    );
    merged.sort(
      (a, b) =>
        Number(b.allDay) - Number(a.allDay) || a.startTime.localeCompare(b.startTime),
    );
    return merged;
  }, [ctx.calendarEvents, ctx.studioEvents, todayStr]);

  // 优先展示未完成任务（今日/逾期排前，高优先级排前），保留少量已完成用于即时反馈
  const displayTasks = useMemo(() => {
    const priorityRank = { high: 0, medium: 1, low: 2 } as const;
    const pending = ctx.calendarTasks
      .filter((t) => !t.completed)
      .sort((a, b) => {
        const aDueToday = a.dueDate && a.dueDate <= todayStr ? 0 : 1;
        const bDueToday = b.dueDate && b.dueDate <= todayStr ? 0 : 1;
        if (aDueToday !== bDueToday) return aDueToday - bDueToday;
        return priorityRank[a.priority] - priorityRank[b.priority];
      });
    const completedToday = ctx.calendarTasks.filter(
      (t) => t.completed && t.dueDate === todayStr,
    );
    return [...pending.slice(0, 6), ...completedToday.slice(0, 2)];
  }, [ctx.calendarTasks, todayStr]);

  const totalCount = todayEvents.length + displayTasks.filter((t) => !t.completed).length;

  const resolveTodayAgendaWidget = () => {
    if (ctx.calendarLoadError && todayEvents.length === 0 && displayTasks.length === 0) {
      return <div className={styles.compactEmpty}>
        <Calendar size={20} className={styles.compactEmptyIcon} />
        <div>
          <div className={styles.compactEmptyTitle}>日程加载失败</div>
          <div className={styles.compactEmptyDesc}>{ctx.calendarLoadError}</div>
          {ctx.onRetryCalendar && (
            <div style={{ marginTop: 8 }}>
              <Button
                size="sm"
                variant="secondary"
                aria-busy={Boolean(ctx.calendarLoading)}
                disabled={ctx.editMode}
                onClick={ctx.onRetryCalendar}
              >
                重试加载
              </Button>
            </div>
          )}
        </div>
      </div>;
    }
    if (todayEvents.length === 0 && displayTasks.length === 0) {
      return <div className={styles.compactEmpty}>
        <Calendar size={20} className={styles.compactEmptyIcon} />
        <div>
          <div className={styles.compactEmptyTitle}>今日暂无待办或日程</div>
          <div className={styles.compactEmptyDesc}>可在「日程课表」中新建任务或安排</div>
        </div>
      </div>;
    }
    return <div className={styles.listStack}>
      {todayEvents.map((ev) => (
        <div key={`ev-${ev.id}`} className={styles.agendaEventRow}>
          <span className={styles.agendaTimeBadge}>
            {ev.allDay ? '全天' : ev.startTime}
          </span>
          <div className={styles.listItemMain}>
            <div className={styles.listItemTitleRow}>
              <span className={styles.listItemTitle}>{ev.title}</span>
              {ev.source === CalendarEventSource.Studio && <Tag tone="brand">工作室</Tag>}
            </div>
            {ev.location && (
              <div className={styles.listItemMeta}>
                <MapPin size={11} /> {ev.location}
              </div>
            )}
          </div>
        </div>
      ))}

      {displayTasks.map((task) => {
        const overdue = Boolean(!task.completed && task.dueDate && task.dueDate < todayStr);
        const getAgendaTaskLabel = () => {
          if (task.completed) {
            return <CheckCircle2 size={15} className={styles.taskCheckedIcon} />;
          }
          return <Circle
            size={15}
            className={
              task.priority === 'high' ? styles.taskHighIcon : styles.taskCheckIcon
            }
          />;
        };
        return (
          <Button variant="ghost" size="sm"
            key={`task-${task.id}`}
            type="button"
            disabled={ctx.editMode}
            className={`${styles.taskRow} ${task.completed ? styles.rowMuted : ''}`}
            onClick={() => ctx.onToggleTask(task.id, !task.completed)}
          >
            {getAgendaTaskLabel()}
            <span className={`${styles.listItemTitle} ${task.completed ? styles.lineThrough : ''}`}>
              {task.title}
            </span>
            {task.dueDate && (
              <span className={`${styles.taskDueTag} ${overdue ? styles.taskOverdue : ''}`}>
                {task.dueDate === todayStr ? task.dueTime || '今日' : task.dueDate.slice(5)}
              </span>
            )}
          </Button>
        );
      })}
    </div>;
  };
  return (
    <div className={styles.widgetFill}>
      <div className={styles.widgetHeaderRow}>
        <span className={styles.widgetTitle}>
          <Calendar size={15} /> 今日日程与任务
          {totalCount > 0 && <span className={styles.countPill}>{totalCount}</span>}
        </span>
        <Button variant="ghost" size="sm"
          type="button"
          className={styles.widgetLinkBtn}
          disabled={ctx.editMode}
          onClick={() => ctx.onNavigateTab(OrbitNavKey.Schedule)}
        >
          全部 <ChevronRight size={13} />
        </Button>
      </div>

      <div className={styles.widgetScrollArea}>
        {resolveTodayAgendaWidget()}
      </div>
    </div>
  );
}

function WeeklyRankingWidget({ ctx }: WidgetProps): JSX.Element {
  // 不做固定条数截断：根据卡片高度自然铺满，超出区域支持内部平滑滚动查看完整榜单
  const rankingList = ctx.teamRanking;
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const myRowRef = useRef<HTMLButtonElement | null>(null);

  const myEntry = useMemo(() => {
    if (!ctx.currentSubject && !ctx.currentUsername) return null;
    const idx = rankingList.findIndex(
      (item) =>
        (ctx.currentSubject && item.userId === ctx.currentSubject) ||
        (ctx.currentUsername && item.username === ctx.currentUsername),
    );
    if (idx < 0) return null;
    return { item: rankingList[idx]!, rank: rankingList[idx]!.rank ?? idx + 1 };
  }, [rankingList, ctx.currentSubject, ctx.currentUsername]);

  const handleLocateMe = () => {
    if (ctx.editMode) return;
    const container = scrollAreaRef.current;
    const row = myRowRef.current;
    if (!container || !row) return;
    // 仅滚动排行榜卡片内部容器并居中定位，避免 scrollIntoView 沿祖先链牵动外层看板整页滚动
    const top =
      row.getBoundingClientRect().top -
      container.getBoundingClientRect().top +
      container.scrollTop -
      (container.clientHeight - row.clientHeight) / 2;
    container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  };

  const resolveWeeklyRankingWidget = () => {
    if (rankingList.length === 0) {
      return <div className={styles.compactEmpty}>
        <Crown size={20} className={styles.compactEmptyIcon} />
        <div>
          <div className={styles.compactEmptyTitle}>
            {ctx.authenticated ? '本周榜单暂无排行数据' : '登录后查看本周排行'}
          </div>
          <div className={styles.compactEmptyDesc}>完成签到后实时统计工作室专注时长</div>
        </div>
      </div>;
    }
    return <div className={styles.listStack}>
      {rankingList.map((member, index) => {
        const rank = member.rank ?? index + 1;
        const isMe = myEntry?.item.userId === member.userId;
        const resolveSpanClassName = () => {
          if (rank === 1) {
            return styles.rankGold;
          }
          if (rank === 2) {
            return styles.rankSilver;
          }
          if (rank === 3) {
            return styles.rankBronze;
          }
          return '';
        };
        return (
          <button
            type="button"
            disabled={ctx.editMode}
            onClick={() => ctx.onOpenProfile({ id: member.userId, displayName: member.displayName, username: member.username, ranking: member })}
            key={member.userId}
            ref={isMe ? myRowRef : undefined}
            className={`${styles.rankRow} ${isMe ? styles.rankRowMe : ''}`}
          >
            <span
              className={`${styles.rankNum} ${
                      resolveSpanClassName()
                }`}
            >
              {rank}
            </span>
            <Avatar
              src={member.avatar ?? undefined}
              alt={member.realName || member.displayName} fallback={member.displayName.slice(0, 1)}
              size="sm"
            />
            <span className={styles.rankName}>{member.displayName}</span>
            <span className={styles.rankDuration}>
              {formatReadableDuration(member.totalDurationSeconds)}
            </span>
          </button>
        );
      })}
    </div>;
  };
  return (
    <div className={styles.widgetFill}>
      <div className={styles.widgetHeaderRow}>
        <span className={styles.widgetTitle}>
          <Crown size={15} className={styles.accentIcon} /> 本周专注排行
          {rankingList.length > 0 && (
            <span className={styles.countPill}>{rankingList.length}</span>
          )}
        </span>
        <Button variant="ghost" size="sm"
          type="button"
          className={styles.widgetLinkBtn}
          disabled={ctx.editMode}
          onClick={() => ctx.onNavigateTab(OrbitNavKey.PunchStudio)}
        >
          完整榜单 <ChevronRight size={13} />
        </Button>
      </div>

      <div ref={scrollAreaRef} className={styles.widgetScrollArea}>
        {resolveWeeklyRankingWidget()}
      </div>

      {myEntry && (
        <Button variant="ghost" size="sm"
          type="button"
          className={styles.myRankFooter}
          disabled={ctx.editMode}
          title="点击定位到我的排名"
          onClick={handleLocateMe}
        >
          <span>我的排名：第 {myEntry.rank} 名</span>
          <strong>{formatReadableDuration(myEntry.item.totalDurationSeconds)}</strong>
        </Button>
      )}
    </div>
  );
}
