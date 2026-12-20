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

import { type HomeWidgetRenderContext, type WidgetProps } from '../homeWidgetShared';
export type { HomeWidgetRenderContext } from '../homeWidgetShared';

/** 根据小组件类型分发对应内容渲染器 */

export function FocusReminderWidget({ placement, ctx }: WidgetProps): JSX.Element {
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
        {ctx.remindersEnabled ? '已按日程开启轻柔桌面通知' : '当前已暂停本地桌面提醒'}
      </p>
    </div>
  );
}

