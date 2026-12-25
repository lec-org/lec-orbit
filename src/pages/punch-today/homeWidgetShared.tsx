import { lazy, type MouseEvent as ReactMouseEvent } from 'react';
import type {
  AttendanceSnapshot,
  CardGameView,
  NetworkPolicyStatus,
  PointsSummary,
  TeamActiveMember,
  TeamWeeklyRankingItem,
} from '@shared/punch';
import type { CalendarEvent, CalendarTask } from '@shared/calendar';
import type { ScheduleDetail } from '@shared/schedule';
import type { DutySchedule } from '@shared/duty';
import type { HomeWidgetPlacement } from '@shared/homeWidgets';
import type { OrbitNavTab } from '@/stores/useOrbitStore';
import type { MemberProfileSeed } from '@/components/MemberProfileDialog';

export const GlyphEmber = lazy(() => import('./GlyphEmber'));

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

export interface WidgetProps {
  placement: HomeWidgetPlacement;
  ctx: HomeWidgetRenderContext;
}
