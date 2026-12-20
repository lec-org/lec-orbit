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
    return '签到并开始专注';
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
    '请确认你在工作室内，并打开 Wi-Fi（无需连接热点）。';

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
function resolveWheelDeltaScale(deltaMode: number, pageSize: number): number {
  if (deltaMode === 1) {
    return 16;
  }
  if (deltaMode === 2) {
    return pageSize;
  }
  return 1;
}

type DutyRosterTab = 'this' | 'next' | 'all';

function DutyRosterWidget({ placement, ctx }: WidgetProps): JSX.Element {
  const [tab, setTab] = useState<DutyRosterTab>('this');
  const dutyRootRef = useRef<HTMLDivElement | null>(null);
  const horizontalScrollRef = useRef<HTMLDivElement | null>(null);

  const nowMinute = Math.floor(ctx.nowMs / 60_000);
  const details = useMemo(
    () => dutyWeekDetails(nowMinute * 60_000, ctx.dutySchedule),
    [nowMinute, ctx.dutySchedule],
  );

  // 合并在线成员与本周排行榜，提取头像与实时在岗状态
  const memberMetaMap = useMemo(() => {
    const map = new Map<string, MemberProfileSeed>();
    const register = (member: TeamWeeklyRankingItem | TeamActiveMember, profile: MemberProfileSeed) => {
      for (const raw of [member.realName, member.displayName, member.nickname, member.username]) {
        const key = normalizeDutyMemberName(raw);
        if (!key) continue;
        const previous = map.get(key);
        map.set(key, { ...previous, ...profile, id: member.userId, username: member.username,
          avatar: member.avatar || previous?.avatar, realName: member.realName, displayName: member.displayName });
      }
    };
    for (const member of ctx.teamRanking) register(member, { ranking: member });
    for (const member of ctx.teamActive) register(member, { active: member });
    return map;
  }, [ctx.teamActive, ctx.teamRanking]);

  const currentUserCandidates = useMemo(
    () => [ctx.currentDisplayName, ctx.currentUsername],
    [ctx.currentDisplayName, ctx.currentUsername],
  );

  const groups = ctx.dutySchedule?.groups ?? [];
  const hasSchedule = ctx.authenticated && ctx.isStudioMember && Boolean(ctx.dutySchedule) && details.index >= 0;
  const currentGroup = hasSchedule ? groups[details.index] ?? [] : [];
  const nextGroup = hasSchedule && details.nextIndex >= 0 ? groups[details.nextIndex] ?? [] : [];
  const isCurrentUserOnDuty = useMemo(
    () => hasSchedule && currentGroup.some((name) => isDutyMemberMatch(name, currentUserCandidates)),
    [hasSchedule, currentGroup, currentUserCandidates],
  );

  const resolveFallbackText = () => {
    if (!ctx.authenticated) {
      return '登录后查看值日安排';
    }
    if (!ctx.isStudioMember) {
      return '仅工作室成员可查看';
    }
    if (!ctx.dutySchedule) {
      return ctx.dutyMessage || '正在读取排班…';
    }
    return '本周暂未安排值日生';
  };
  const fallbackText = resolveFallbackText();

  const singleRow = placement.h <= 1;
  const ultraCompact = singleRow && placement.w <= 2;
  const wideSingleRow = singleRow && placement.w >= 4;
  const spacious = placement.h >= 2;

  useEffect(() => {
    if (!singleRow) return;
    const root = dutyRootRef.current;
    if (!root) return;

    // 在单行值日卡片内拦截纵向鼠标滚轮，转换为名单条的横向滚动
    const handleWheel = (event: WheelEvent) => {
      const scroller = horizontalScrollRef.current;
      if (!scroller) return;
      const maxScrollLeft = scroller.scrollWidth - scroller.clientWidth;
      if (maxScrollLeft <= 1) return;

      const scale = resolveWheelDeltaScale(event.deltaMode, scroller.clientWidth);
      const dx = event.deltaX * scale;
      const dy = event.deltaY * scale;
      if (Math.abs(dy) <= Math.abs(dx) || dy === 0) return;

      const nextScrollLeft = Math.min(maxScrollLeft, Math.max(0, scroller.scrollLeft + dy));
      if (nextScrollLeft === scroller.scrollLeft) return;

      event.preventDefault();
      scroller.scrollLeft = nextScrollLeft;
    };

    root.addEventListener('wheel', handleWheel, { passive: false });
    return () => root.removeEventListener('wheel', handleWheel);
  }, [singleRow]);

  const activeTab: DutyRosterTab = singleRow && !wideSingleRow && tab === 'all' ? 'this' : tab;
  const showingThis = activeTab === 'this';
  const activeGroupIndex = showingThis ? details.index : details.nextIndex;
  const activeMembers = showingThis ? currentGroup : nextGroup;
  const activeDates = showingThis ? details.dates : details.nextDates;

  const segmentItems = useMemo(
    () =>
      {
        if (singleRow) {
          if (wideSingleRow) {
            return [
              { value: 'this', label: '本周' },
              { value: 'next', label: '下周' },
              { value: 'all', label: '全部' },
            ];
          }
          return [
              { value: 'this', label: '本周' },
              { value: 'next', label: '下周' },
            ];
        }
        return [
            { value: 'this', label: '本周值日' },
            { value: 'next', label: '下周预告' },
            { value: 'all', label: '全部排班' },
          ];
      },
    [singleRow, wideSingleRow],
  );

  const resolveProgressSummary = () => {
    if (showingThis) {
      if (details.beforeAnchor) {
        return '值日尚未开始';
      }
      if (details.daysRemaining === 0) {
        return `${details.weekdayLabel} · 今晚交接`;
      }
      return `${details.weekdayLabel} · 剩 ${details.daysRemaining} 天`;
    }
    return '下周一 00:00 自动轮换';
  };
  const progressSummary = resolveProgressSummary();

  const hasStatusNotice = Boolean(
    ctx.authenticated && ctx.isStudioMember && ctx.dutySchedule && ctx.dutyMessage,
  );

  const renderMemberChip = (name: string, index: number, mini = false) => {
    const meta = memberMetaMap.get(normalizeDutyMemberName(name));
    const isMe = isDutyMemberMatch(name, currentUserCandidates);
    const isOnline = Boolean(meta?.active);
    return (
      <button
        type="button"
        disabled={ctx.editMode}
        onClick={() => ctx.onOpenProfile(meta ?? { displayName: name })}
        key={`${name}-${index}`}
        className={`${styles.dutyMemberChip} ${mini ? styles.dutyMemberChipMini : ''} ${
          isMe ? styles.dutyMemberChipMine : ''
        }`}
        title={`${name}${isMe ? '（我）' : ''}${isOnline ? ' · 当前在岗' : ' · 暂未打卡'}`}
      >
        <span className={styles.dutyAvatarWrap}>
          <Avatar src={meta?.avatar ?? undefined} alt={name} fallback={name.slice(0, 1)} size="sm" style={{ width: mini ? 20 : 28, height: mini ? 20 : 28 }} />
          {isOnline && <span className={styles.dutyOnlineDot} aria-label="当前在岗" />}
        </span>
        <span className={styles.dutyMemberMeta}>
          <span className={styles.dutyMemberName}>
            {name}
            {isMe ? ' (我)' : ''}
          </span>
          {!mini && spacious && (
            <span className={isOnline ? styles.dutyStatusOnline : styles.dutyStatusOffline}>
              {isOnline ? '当前在岗' : '暂未打卡'}
            </span>
          )}
        </span>
      </button>
    );
  };

  const renderDutyNotice = () => {
    if (hasStatusNotice) {
      return <div className={styles.dutySingleNotice} role="status" title={ctx.dutyMessage}>
        {ctx.dutyMessage}
      </div>;
    }
    return <div className={`${styles.dutyProgressFooter} ${singleRow ? styles.dutyProgressCompact : ''}`}>
      <Progress
        className={styles.dutyProgressBar} tone="brand"
        max={1} value={showingThis ? details.progress : 0}
        aria-label="本周值日进度"
      ><ProgressTrack className={styles.progressTrack}><ProgressIndicator /></ProgressTrack></Progress>
      <span className={styles.dutyProgressText}>
        {ultraCompact ? activeDates : `${activeDates} · ${progressSummary}`}
      </span>
    </div>;
  };
  const renderDutySchedule = () => {
    if (!hasSchedule) {
      return <div className={styles.dutyEmptyBox}>
        <span className={styles.dutyBody}>{fallbackText}</span>
        {!singleRow && ctx.authenticated && ctx.isStudioMember && (
          <span className={styles.widgetSubHint}>队长可在「管理中心 → 值日排班管理」设置轮换名单</span>
        )}
      </div>;
    }
    if (activeTab === 'all') {
      return <div
        ref={singleRow ? horizontalScrollRef : undefined}
        className={`${styles.dutyAllGrid} ${singleRow ? styles.dutyAllGridRow : ''}`}
      >
        {groups.map((group, idx) => {
          const isThisWeek = idx === details.index;
          const isNextWeek = idx === details.nextIndex && groups.length > 1;
          if (singleRow) {
            const getWeekLabel = () => {
              if (isThisWeek) {
                return '·本周';
              }
              if (isNextWeek) {
                return '·下周';
              }
              return '';
            };
            return (
              <div
                key={`group-${idx}`}
                className={`${styles.dutyAllInlineItem} ${isThisWeek ? styles.dutyAllItemCurrent : ''}`}
              >
                <span className={styles.dutyAllGroupLabel}>
                  第 {idx + 1} 组{getWeekLabel()}
                </span>
                <div className={styles.dutyAllInlineMembers}>
                  {group.map((member, mIdx) => renderMemberChip(member, mIdx, true))}
                </div>
              </div>
            );
          }
          const renderWeekTag = () => {
            if (isThisWeek) {
              return <Tag tone="brand">本周</Tag>;
            }
            if (isNextWeek) {
              return <Tag tone="neutral">下周</Tag>;
            }
            return <span className={styles.dutyAllGroupCount}>{group.length} 人</span>;
          };
          return (
            <div
              key={`group-${idx}`}
              className={`${styles.dutyAllItem} ${isThisWeek ? styles.dutyAllItemCurrent : ''}`}
            >
              <div className={styles.dutyAllItemHead}>
                <span className={styles.dutyAllGroupLabel}>第 {idx + 1} 组</span>
                {renderWeekTag()}
              </div>
              <div className={styles.dutyAllMembers}>
                {group.map((member, mIdx) => renderMemberChip(member, mIdx, true))}
              </div>
            </div>
          );
        })}
      </div>;
    }
    if (singleRow) {
      return <div className={styles.dutySingleRowBody}>
        <div ref={horizontalScrollRef} className={styles.dutyMembersStrip}>
          {activeMembers.map((member, idx) => renderMemberChip(member, idx, true))}
        </div>
        {wideSingleRow && (
          <span className={styles.dutyDates} title={progressSummary}>
            {activeDates} · {progressSummary}
          </span>
        )}
      </div>;
    }
    return <div className={styles.dutyDualBody}>
      <div className={styles.dutyGroupBadgeCard}>
        <div className={styles.dutyGroupNumber}>
          <span className={styles.dutyGroupPrefix}>GRP</span>
          <span className={styles.dutyGroupDigits}>
            {String(activeGroupIndex + 1).padStart(2, '0')}
          </span>
        </div>
        <div className={styles.dutyGroupInfo}>
          <span className={styles.dutyGroupTitle}>
            {showingThis ? `第 ${activeGroupIndex + 1} 组 · 本周` : `第 ${activeGroupIndex + 1} 组 · 下周`}
          </span>
          <span className={styles.dutyDates}>{activeDates}</span>
        </div>
      </div>

      <div className={styles.dutyMembersWrap}>
        {activeMembers.map((member, idx) => renderMemberChip(member, idx, false))}
      </div>
    </div>;
  };
  const getDutyScheduleLabel = () => {
    if (hasSchedule) {
      return <SegmentedControl
        shape="pill"
        size={singleRow ? "sm" : "md"}
        options={segmentItems}
        value={activeTab}
        onValueChange={(next: string) => setTab(next as DutyRosterTab)}
        aria-label="值日排班视图切换"
      />;
    }
    return <span className={styles.dutyDates}>{details.dates}</span>;
  };
  const resolveDutyRosterWidget = () => {
    if (ultraCompact) {
      if (hasSchedule) {
        return `第 ${activeGroupIndex + 1} 组`;
      }
      return '值日生';
    }
    if (singleRow) {
      return '本周值日';
    }
    return '工作室值日轮换';
  };
  return (
    <div
      ref={dutyRootRef}
      className={`${styles.widgetFill} ${styles.dutyCardRoot} ${
        singleRow ? styles.dutyCardSingleRow : ''
      }`}
    >
      <div className={styles.dutyHeaderRow}>
        <div className={styles.dutyTitleGroup}>
          <span className={styles.widgetTitle}>
            <IdCard size={14} />{' '}
            {resolveDutyRosterWidget()}
          </span>
          {hasSchedule && !ultraCompact && singleRow && (
            <span className={styles.dutyInlineBadge}>
              {activeTab === 'all' ? `共 ${groups.length} 组` : `第 ${activeGroupIndex + 1} 组`}
            </span>
          )}
          {hasSchedule && !singleRow && (
            <Tag tone={isCurrentUserOnDuty ? 'success' : 'brand'}>
              {isCurrentUserOnDuty ? '你在本组中' : `共 ${groups.length} 组`}
            </Tag>
          )}
          {hasSchedule && singleRow && isCurrentUserOnDuty && !ultraCompact && (
            <span className={styles.dutyMinePill}>轮到你</span>
          )}
        </div>

        {getDutyScheduleLabel()}
      </div>

      {renderDutySchedule()}

      {hasSchedule && activeTab !== 'all' && renderDutyNotice()}

      {(!hasSchedule || activeTab === 'all') && hasStatusNotice && (
        <span className={styles.dutySingleNotice} role="status" title={ctx.dutyMessage}>
          {ctx.dutyMessage}
        </span>
      )}
    </div>
  );
}

function StudioPresenceWidget({ placement, ctx }: WidgetProps): JSX.Element {
  const compact = placement.h <= 1;

  const resolveStudioPresenceWidget = () => {
    if (ctx.teamActive.length === 0) {
      return <div className={styles.compactEmpty}>
        <Users size={22} className={styles.compactEmptyIcon} />
        <div>
          <div className={styles.compactEmptyTitle}>
            {ctx.authenticated ? '暂时没有伙伴在岗' : '登录后查看在岗伙伴'}
          </div>
          {!compact && !ctx.authenticated && (
            <div className={styles.compactEmptyDesc}>点击打卡按钮使用 LecSSO 登录</div>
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
            ? '本周已达标'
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

function FocusReminderWidget({ placement, ctx }: WidgetProps): JSX.Element {
  const mini = placement.w === 1 && placement.h === 1;

  if (mini) {
    return (
      <div className={`${styles.widgetFill} ${styles.miniTile}`}>
        <div className={styles.miniTileHead}>
          {ctx.remindersEnabled ? (
            <Bell size={15} className={styles.accentIcon} />
          ) : (
            <BellOff size={15} className={styles.mutedIcon} />
          )}
          <span className={styles.miniTileLabel}>提醒</span>
        </div>
        <div className={styles.miniSwitchWrap}>
          <Switch aria-label="专注提醒"
            checked={ctx.remindersEnabled}
            disabled={ctx.editMode}
            onCheckedChange={ctx.onToggleReminders}
          />
        </div>
      </div>
    );
  }

  return (
    <div className={styles.widgetFill}>
      <div className={styles.widgetHeaderRow}>
        <span className={styles.widgetTitle}>
          {ctx.remindersEnabled ? <Bell size={15} /> : <BellOff size={15} />} 专注提醒
        </span>
        <Switch aria-label="专注提醒"
          checked={ctx.remindersEnabled}
          disabled={ctx.editMode}
          onCheckedChange={ctx.onToggleReminders}
        />
      </div>
      <p className={styles.widgetSubHint}>
        {ctx.remindersEnabled ? '按日程发送桌面提醒' : '已暂停本机的桌面提醒'}
      </p>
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
          <div className={styles.compactEmptyDesc}>可在「日程课表」导入教务课表</div>
        </div>
      </div>;
    }
    if (courses.length === 0) {
      return <div className={styles.compactEmpty}>
        <BookOpen size={20} className={styles.compactEmptyIcon} />
        <div>
          <div className={styles.compactEmptyTitle}>今天没有排课</div>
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
          <div className={styles.compactEmptyDesc}>可在「日程课表」新建任务或日程</div>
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
            {ctx.authenticated ? '本周暂无排名' : '登录后查看本周排行'}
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
