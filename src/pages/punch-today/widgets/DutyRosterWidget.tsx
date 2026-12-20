import { CalendarEventSource, OrbitNavKey } from '../../../shared/business-enums';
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
import styles from '../PunchToday.module.css';

const GlyphEmber = lazy(() => import('../GlyphEmber'));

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

export function resolveWheelDeltaScale(deltaMode: number, pageSize: number): number {
  if (deltaMode === 1) {
    return 16;
  }
  if (deltaMode === 2) {
    return pageSize;
  }
  return 1;
}

type DutyRosterTab = 'this' | 'next' | 'all';

export function DutyRosterWidget({ placement, ctx }: WidgetProps): JSX.Element {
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
        return '尚未开始 · 即将启动';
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
          <span className={styles.widgetSubHint}>队长可在「队长管理 → 值日生管理」配置轮换名单</span>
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

