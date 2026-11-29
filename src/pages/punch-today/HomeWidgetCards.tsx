/**
 * Orbit「今日专注」9 大首页小组件内容渲染器：
 * 每个小组件均感知自身当前在网格中的占位 `(w, h)`，自动在紧凑 / 标准 / 宽大密度间切换排版，
 * 列表类小组件内部采用局部滚动，确保外层首页画布零离屏滚动。
 */
import { lazy, Suspense, useMemo, useRef, useState, type JSX, type MouseEvent as ReactMouseEvent } from 'react';
import { Avatar, Button, Progress, SegmentedControl, Switch, Tag } from '@lec-space/liquidglass';
import { Clock3, Flame, Trophy, Users } from '@lec-space/icons';
import {
  Bell,
  BellOff,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Circle,
  Crown,
  IdCard,
  MapPin,
} from 'lucide-react';
import {
  formatClockDuration,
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
  weekTotalSeconds: number;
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
  onSelectMember: (member: TeamActiveMember, e: ReactMouseEvent<HTMLButtonElement>) => void;

  duty: { index: number; dates: string };
  dutySchedule: DutySchedule | null;
  dutyMessage: string;

  scheduleDetail: ScheduleDetail | null;
  calendarEvents: CalendarEvent[];
  studioEvents: CalendarEvent[];
  calendarTasks: CalendarTask[];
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
    case 'team-points':
      return <TeamPointsWidget placement={placement} ctx={ctx} />;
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
  const showEnvHint =
    ctx.authenticated &&
    Boolean(ctx.networkStatus?.wifiFingerprintEnabled) &&
    ctx.networkStatus?.allowed === false;
  const hintText =
    ctx.networkStatus?.scanError ||
    ctx.networkStatus?.reason ||
    '请确认在工作室内并开启 Wi-Fi 开关（无需连接热点）';

  return (
    <div className={`${styles.widgetFill} ${styles.punchWidget}`}>
      {ctx.frenzyActive && ctx.frenzyFlamesEnabled && (
        <Suspense fallback={null}>
          <GlyphEmber
            className={styles.emberBackground}
            backgroundColor={ctx.resolvedTheme === 'dark' ? '#161b26' : '#faf5ff'}
            mode={ctx.resolvedTheme === 'dark' ? 'glow' : 'ink'}
            interactive={false}
            glyphSize={8.8}
            height={(0.7 * 2) / 3}
            quality={0.8}
          />
        </Suspense>
      )}

      <div className={styles.heroTop}>
        <div className={styles.punchBadges}>
          <Tag
            tone={ctx.attendance?.isCheckedIn ? (ctx.frenzyActive ? 'warning' : 'success') : 'neutral'}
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
        <Button
          variant="filled"
          size={compact ? 'regular' : 'large'}
          destructive={Boolean(ctx.attendance?.isCheckedIn)}
          loading={ctx.punchBusy}
          onClick={ctx.onTogglePunch}
          disabled={
            ctx.editMode ||
            (!ctx.authenticated
              ? false
              : !ctx.attendance?.isCheckedIn &&
                ctx.networkStatus?.allowed === false &&
                !ctx.networkStatus?.wifiFingerprintEnabled)
          }
        >
          {!ctx.authenticated
            ? '登录 LecSSO 签到'
            : ctx.attendance?.isCheckedIn
              ? '结束专注并签退'
              : '开始今日签到'}
        </Button>

        {showEnvHint && (
          <div className={styles.envHint}>
            <span className={styles.envHintText} title={hintText}>
              {hintText}
            </span>
            {ctx.networkStatus?.scanPermissionDenied && (
              <Button
                variant="glass"
                size="small"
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

type DutyRosterTab = 'this' | 'next' | 'all';

function DutyRosterWidget({ placement, ctx }: WidgetProps): JSX.Element {
  const [tab, setTab] = useState<DutyRosterTab>('this');

  const details = useMemo(
    () => dutyWeekDetails(ctx.nowMs, ctx.dutySchedule),
    [Math.floor(ctx.nowMs / 60_000), ctx.dutySchedule],
  );

  // 合并在线成员与本周排行榜，提取头像与实时在岗状态
  const memberMetaMap = useMemo(() => {
    const map = new Map<string, { avatar?: string; online: boolean }>();
    const register = (
      names: readonly (string | undefined)[],
      avatar: string | undefined,
      online: boolean,
    ) => {
      for (const raw of names) {
        const key = normalizeDutyMemberName(raw);
        if (!key) continue;
        const prev = map.get(key);
        map.set(key, {
          avatar: avatar || prev?.avatar,
          online: online || Boolean(prev?.online),
        });
      }
    };
    for (const item of ctx.teamRanking) {
      register([item.realName, item.displayName, item.nickname, item.username], item.avatar, false);
    }
    for (const active of ctx.teamActive) {
      register([active.realName, active.displayName, active.nickname, active.username], active.avatar, true);
    }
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

  const fallbackText = !ctx.authenticated
    ? '登录后查看值日安排'
    : !ctx.isStudioMember
      ? '仅工作室成员可查看'
      : !ctx.dutySchedule
        ? ctx.dutyMessage || '正在读取排班…'
        : '本周暂未安排值日生';

  const singleRow = placement.h <= 1;
  const ultraCompact = singleRow && placement.w <= 2;
  const wideSingleRow = singleRow && placement.w >= 4;
  const spacious = placement.h >= 2;

  const activeTab: DutyRosterTab = singleRow && !wideSingleRow && tab === 'all' ? 'this' : tab;
  const showingThis = activeTab === 'this';
  const activeGroupIndex = showingThis ? details.index : details.nextIndex;
  const activeMembers = showingThis ? currentGroup : nextGroup;
  const activeDates = showingThis ? details.dates : details.nextDates;

  const segmentItems = useMemo(
    () =>
      singleRow
        ? wideSingleRow
          ? [
              { value: 'this', label: '本周' },
              { value: 'next', label: '下周' },
              { value: 'all', label: '全部' },
            ]
          : [
              { value: 'this', label: '本周' },
              { value: 'next', label: '下周' },
            ]
        : [
            { value: 'this', label: '本周值日' },
            { value: 'next', label: '下周预告' },
            { value: 'all', label: '全部排班' },
          ],
    [singleRow, wideSingleRow],
  );

  const progressSummary = showingThis
    ? details.beforeAnchor
      ? '尚未开始 · 即将启动'
      : details.daysRemaining === 0
        ? `${details.weekdayLabel} · 今晚交接`
        : `${details.weekdayLabel} · 剩 ${details.daysRemaining} 天`
    : '下周一 00:00 自动轮换';

  const hasStatusNotice = Boolean(
    ctx.authenticated && ctx.isStudioMember && ctx.dutySchedule && ctx.dutyMessage,
  );

  const renderMemberChip = (name: string, index: number, mini = false) => {
    const meta = memberMetaMap.get(normalizeDutyMemberName(name));
    const isMe = isDutyMemberMatch(name, currentUserCandidates);
    const isOnline = Boolean(meta?.online);
    return (
      <div
        key={`${name}-${index}`}
        className={`${styles.dutyMemberChip} ${mini ? styles.dutyMemberChipMini : ''} ${
          isMe ? styles.dutyMemberChipMine : ''
        }`}
        title={`${name}${isMe ? '（我）' : ''}${isOnline ? ' · 当前在岗' : ' · 暂未打卡'}`}
      >
        <span className={styles.dutyAvatarWrap}>
          <Avatar src={meta?.avatar} name={name} size={mini ? 18 : 26} />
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
      </div>
    );
  };

  return (
    <div
      className={`${styles.widgetFill} ${styles.dutyCardRoot} ${
        singleRow ? styles.dutyCardSingleRow : ''
      } ${isCurrentUserOnDuty ? styles.dutyCardMine : ''}`}
    >
      <div className={styles.dutyHeaderRow}>
        <div className={styles.dutyTitleGroup}>
          <span className={styles.widgetTitle}>
            <IdCard size={14} />{' '}
            {ultraCompact
              ? hasSchedule
                ? `第 ${activeGroupIndex + 1} 组`
                : '值日生'
              : singleRow
                ? '本周值日'
                : '工作室值日轮换'}
          </span>
          {hasSchedule && !ultraCompact && singleRow && (
            <span className={styles.dutyInlineBadge}>
              {activeTab === 'all' ? `共 ${groups.length} 组` : `第 ${activeGroupIndex + 1} 组`}
            </span>
          )}
          {hasSchedule && !singleRow && (
            <Tag tone={isCurrentUserOnDuty ? 'success' : 'info'}>
              {isCurrentUserOnDuty ? '你在本组中' : `共 ${groups.length} 组`}
            </Tag>
          )}
          {hasSchedule && singleRow && isCurrentUserOnDuty && !ultraCompact && (
            <span className={styles.dutyMinePill}>轮到你</span>
          )}
        </div>

        {hasSchedule ? (
          <SegmentedControl
            className={`${styles.dutySegmented} ${singleRow ? styles.dutySegmentedCompact : ''}`}
            items={segmentItems}
            value={activeTab}
            onValueChange={(next: string) => setTab(next as DutyRosterTab)}
            aria-label="值日排班视图切换"
          />
        ) : (
          <span className={styles.dutyDates}>{details.dates}</span>
        )}
      </div>

      {!hasSchedule ? (
        <div className={styles.dutyEmptyBox}>
          <span className={styles.dutyBody}>{fallbackText}</span>
          {!singleRow && ctx.authenticated && ctx.isStudioMember && (
            <span className={styles.widgetSubHint}>队长可在「队长管理 → 值日生管理」配置轮换名单</span>
          )}
        </div>
      ) : activeTab === 'all' ? (
        <div className={`${styles.dutyAllGrid} ${singleRow ? styles.dutyAllGridRow : ''}`}>
          {groups.map((group, idx) => {
            const isThisWeek = idx === details.index;
            const isNextWeek = idx === details.nextIndex && groups.length > 1;
            if (singleRow) {
              return (
                <div
                  key={`group-${idx}`}
                  className={`${styles.dutyAllInlineItem} ${isThisWeek ? styles.dutyAllItemCurrent : ''}`}
                >
                  <span className={styles.dutyAllGroupLabel}>
                    第 {idx + 1} 组{isThisWeek ? '·本周' : isNextWeek ? '·下周' : ''}
                  </span>
                  <div className={styles.dutyAllInlineMembers}>
                    {group.map((member, mIdx) => renderMemberChip(member, mIdx, true))}
                  </div>
                </div>
              );
            }
            return (
              <div
                key={`group-${idx}`}
                className={`${styles.dutyAllItem} ${isThisWeek ? styles.dutyAllItemCurrent : ''}`}
              >
                <div className={styles.dutyAllItemHead}>
                  <span className={styles.dutyAllGroupLabel}>第 {idx + 1} 组</span>
                  {isThisWeek ? (
                    <Tag tone="info">本周</Tag>
                  ) : isNextWeek ? (
                    <Tag tone="neutral">下周</Tag>
                  ) : (
                    <span className={styles.dutyAllGroupCount}>{group.length} 人</span>
                  )}
                </div>
                <div className={styles.dutyAllMembers}>
                  {group.map((member, mIdx) => renderMemberChip(member, mIdx, true))}
                </div>
              </div>
            );
          })}
        </div>
      ) : singleRow ? (
        <div className={styles.dutySingleRowBody}>
          <div className={styles.dutyMembersStrip}>
            {activeMembers.map((member, idx) => renderMemberChip(member, idx, true))}
          </div>
          {wideSingleRow && (
            <span className={styles.dutyDates} title={progressSummary}>
              {activeDates} · {progressSummary}
            </span>
          )}
        </div>
      ) : (
        <div className={styles.dutyDualBody}>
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
        </div>
      )}

      {hasSchedule && activeTab !== 'all' && (
        hasStatusNotice ? (
          <div className={styles.dutySingleNotice} role="status" title={ctx.dutyMessage}>
            {ctx.dutyMessage}
          </div>
        ) : (
          <div className={`${styles.dutyProgressFooter} ${singleRow ? styles.dutyProgressCompact : ''}`}>
            <Progress
              className={styles.dutyProgressBar}
              value={showingThis ? details.progress : 0}
              aria-label="本周值日进度"
            />
            <span className={styles.dutyProgressText}>
              {ultraCompact ? activeDates : `${activeDates} · ${progressSummary}`}
            </span>
          </div>
        )
      )}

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
        {ctx.teamActive.length === 0 ? (
          <div className={styles.compactEmpty}>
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
          </div>
        ) : (
          <div className={styles.presenceList}>
            {ctx.teamActive.map((member) => (
              <button
                key={member.userId}
                type="button"
                data-presence-chip="true"
                disabled={ctx.editMode}
                className={`${styles.presenceChip} ${
                  ctx.selectedMemberId === member.userId ? styles.presenceChipActive : ''
                }`}
                onClick={(e) => ctx.onSelectMember(member, e)}
              >
                <Avatar src={member.avatar} name={member.realName || member.displayName} size="small" />
                <div className={styles.presenceMeta}>
                  <div className={styles.presenceNameRow}>
                    <span className={styles.presenceName}>{member.displayName}</span>
                    <TitleBadgeList titles={member.titles} size="xs" maxVisible={1} />
                  </div>
                  <span className={styles.presenceSub}>
                    <Flame size={11} /> {member.teamName || '工作室成员'}
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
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
        <Tag tone={ctx.weekPercent >= 100 ? 'success' : 'info'}>{ctx.weekPercent}%</Tag>
      </div>

      <div className={styles.kpiMainRow}>
        <strong className={tall ? styles.kpiValueLarge : styles.kpiValue}>
          {formatReadableDuration(ctx.weekTotalSeconds)}
        </strong>
        <span className={styles.kpiSub}>/ 目标 {formatReadableDuration(ctx.weekTargetSeconds)}</span>
      </div>

      <div className={styles.progressTrack} aria-label="本周考核完成比例">
        <div className={styles.progressFill} style={{ width: `${ctx.weekPercent}%` }} />
      </div>

      {tall && (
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

function TeamPointsWidget({ placement, ctx }: WidgetProps): JSX.Element {
  const mini = placement.w === 1 && placement.h === 1;
  const total = ctx.points?.totalPoints ?? 0;

  if (mini) {
    return (
      <div className={`${styles.widgetFill} ${styles.miniTile}`}>
        <div className={styles.miniTileHead}>
          <Trophy size={15} className={styles.accentIcon} />
          <span className={styles.miniTileLabel}>积分</span>
        </div>
        <div className={styles.miniTileValue}>
          <strong>{total}</strong>
          <span>分</span>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.widgetFill}>
      <div className={styles.widgetHeaderRow}>
        <span className={styles.widgetTitle}>
          <Trophy size={15} className={styles.accentIcon} /> 团队积分
        </span>
        {typeof ctx.points?.weekPoints === 'number' && ctx.points.weekPoints > 0 && (
          <Tag tone="success">本周 +{ctx.points.weekPoints}</Tag>
        )}
      </div>
      <div className={styles.kpiMainRow}>
        <strong className={styles.kpiValueLarge}>{total}</strong>
        <span className={styles.kpiSub}>累计积分</span>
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
          <Switch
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
        <Switch
          checked={ctx.remindersEnabled}
          disabled={ctx.editMode}
          onCheckedChange={ctx.onToggleReminders}
        />
      </div>
      <p className={styles.widgetSubHint}>
        {ctx.remindersEnabled ? '已按日程开启轻柔桌面通知' : '当前已暂停本地桌面提醒'}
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

  return (
    <div className={styles.widgetFill}>
      <div className={styles.widgetHeaderRow}>
        <span className={styles.widgetTitle}>
          <BookOpen size={15} /> 今日课表
          {courses.length > 0 && <span className={styles.countPill}>{courses.length}</span>}
        </span>
        <button
          type="button"
          className={styles.widgetLinkBtn}
          disabled={ctx.editMode}
          onClick={() => ctx.onNavigateTab('schedule')}
        >
          完整课表 <ChevronRight size={13} />
        </button>
      </div>

      <div className={styles.widgetScrollArea}>
        {!ctx.scheduleDetail ? (
          <div className={styles.compactEmpty}>
            <BookOpen size={20} className={styles.compactEmptyIcon} />
            <div>
              <div className={styles.compactEmptyTitle}>暂未导入课表</div>
              <div className={styles.compactEmptyDesc}>前往「日程课表」一键导入教务课表</div>
            </div>
          </div>
        ) : courses.length === 0 ? (
          <div className={styles.compactEmpty}>
            <BookOpen size={20} className={styles.compactEmptyIcon} />
            <div>
              <div className={styles.compactEmptyTitle}>今天没有排课</div>
              <div className={styles.compactEmptyDesc}>可以安心投入工作室项目或自习啦</div>
            </div>
          </div>
        ) : (
          <div className={styles.listStack}>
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
                    style={{ backgroundColor: item.course.color || 'var(--orbit-accent)' }}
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
          </div>
        )}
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

  return (
    <div className={styles.widgetFill}>
      <div className={styles.widgetHeaderRow}>
        <span className={styles.widgetTitle}>
          <Calendar size={15} /> 今日日程与任务
          {totalCount > 0 && <span className={styles.countPill}>{totalCount}</span>}
        </span>
        <button
          type="button"
          className={styles.widgetLinkBtn}
          disabled={ctx.editMode}
          onClick={() => ctx.onNavigateTab('schedule')}
        >
          全部 <ChevronRight size={13} />
        </button>
      </div>

      <div className={styles.widgetScrollArea}>
        {todayEvents.length === 0 && displayTasks.length === 0 ? (
          <div className={styles.compactEmpty}>
            <Calendar size={20} className={styles.compactEmptyIcon} />
            <div>
              <div className={styles.compactEmptyTitle}>今日暂无待办或日程</div>
              <div className={styles.compactEmptyDesc}>可在「日程课表」中新建任务或安排</div>
            </div>
          </div>
        ) : (
          <div className={styles.listStack}>
            {todayEvents.map((ev) => (
              <div key={`ev-${ev.id}`} className={styles.agendaEventRow}>
                <span className={styles.agendaTimeBadge}>
                  {ev.allDay ? '全天' : ev.startTime}
                </span>
                <div className={styles.listItemMain}>
                  <div className={styles.listItemTitleRow}>
                    <span className={styles.listItemTitle}>{ev.title}</span>
                    {ev.source === 'studio' && <Tag tone="info">工作室</Tag>}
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
              return (
                <button
                  key={`task-${task.id}`}
                  type="button"
                  disabled={ctx.editMode}
                  className={`${styles.taskRow} ${task.completed ? styles.rowMuted : ''}`}
                  onClick={() => ctx.onToggleTask(task.id, !task.completed)}
                >
                  {task.completed ? (
                    <CheckCircle2 size={15} className={styles.taskCheckedIcon} />
                  ) : (
                    <Circle
                      size={15}
                      className={
                        task.priority === 'high' ? styles.taskHighIcon : styles.taskCheckIcon
                      }
                    />
                  )}
                  <span className={`${styles.listItemTitle} ${task.completed ? styles.lineThrough : ''}`}>
                    {task.title}
                  </span>
                  {task.dueDate && (
                    <span className={`${styles.taskDueTag} ${overdue ? styles.taskOverdue : ''}`}>
                      {task.dueDate === todayStr ? task.dueTime || '今日' : task.dueDate.slice(5)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function WeeklyRankingWidget({ ctx }: WidgetProps): JSX.Element {
  // 不做固定条数截断：根据卡片高度自然铺满，超出区域支持内部平滑滚动查看完整榜单
  const rankingList = ctx.teamRanking;
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const myRowRef = useRef<HTMLDivElement | null>(null);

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

  return (
    <div className={styles.widgetFill}>
      <div className={styles.widgetHeaderRow}>
        <span className={styles.widgetTitle}>
          <Crown size={15} className={styles.accentIcon} /> 本周专注排行
          {rankingList.length > 0 && (
            <span className={styles.countPill}>{rankingList.length}</span>
          )}
        </span>
        <button
          type="button"
          className={styles.widgetLinkBtn}
          disabled={ctx.editMode}
          onClick={() => ctx.onNavigateTab('punch-studio')}
        >
          完整榜单 <ChevronRight size={13} />
        </button>
      </div>

      <div ref={scrollAreaRef} className={styles.widgetScrollArea}>
        {rankingList.length === 0 ? (
          <div className={styles.compactEmpty}>
            <Crown size={20} className={styles.compactEmptyIcon} />
            <div>
              <div className={styles.compactEmptyTitle}>
                {ctx.authenticated ? '本周榜单暂无排行数据' : '登录后查看本周排行'}
              </div>
              <div className={styles.compactEmptyDesc}>完成签到后实时统计工作室专注时长</div>
            </div>
          </div>
        ) : (
          <div className={styles.listStack}>
            {rankingList.map((member, index) => {
              const rank = member.rank ?? index + 1;
              const isMe = myEntry?.item.userId === member.userId;
              return (
                <div
                  key={member.userId}
                  ref={isMe ? myRowRef : undefined}
                  className={`${styles.rankRow} ${isMe ? styles.rankRowMe : ''}`}
                >
                  <span
                    className={`${styles.rankNum} ${
                      rank === 1
                        ? styles.rankGold
                        : rank === 2
                          ? styles.rankSilver
                          : rank === 3
                            ? styles.rankBronze
                            : ''
                    }`}
                  >
                    {rank}
                  </span>
                  <Avatar
                    src={member.avatar}
                    name={member.realName || member.displayName}
                    size="small"
                  />
                  <span className={styles.rankName}>{member.displayName}</span>
                  <span className={styles.rankDuration}>
                    {formatReadableDuration(member.totalDurationSeconds)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {myEntry && (
        <button
          type="button"
          className={styles.myRankFooter}
          disabled={ctx.editMode}
          title="点击定位到我的排名"
          onClick={handleLocateMe}
        >
          <span>我的排名：第 {myEntry.rank} 名</span>
          <strong>{formatReadableDuration(myEntry.item.totalDurationSeconds)}</strong>
        </button>
      )}
    </div>
  );
}
