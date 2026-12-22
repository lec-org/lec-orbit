import { CalendarItemKind } from '../../shared/business-enums';

import { AttendeeReply } from '../../shared/calendar-enums';

import { CalendarEventSource, CalendarViewKey } from '../../shared/business-enums';

import { hasOrbitPermission, OrbitPermission } from '@shared/permissions';

import { MeetingOccurrenceCard } from './MeetingOccurrenceCard';

import { Card } from '@lec-space/ui/plain-card';

import { useScheduleConfirmation } from './useScheduleConfirmation';

import { GlassDropdownMenuContent, GlassDropdownMenuItem, GlassDropdownMenuTrigger } from '@lec-space/ui/dropdown-menu';

import { GlassPopoverContent, GlassPopoverTrigger } from '@lec-space/ui/popover';

import { OrbitGlassDropdownMenu, OrbitGlassPopover } from '@/components/ui';

/**
 * Orbit 统一「日程课表」工作台（左主画布 + 右侧上下双栏联动布局）：
 * - 左/中主画布：
 *   - 默认「周」视图使用 Orbit 组合式排程器，
 *     将西南石油大学课程、个人/工作室日程、待办任务与节假日融于同一 7 天时间轴画布（同时支持月/日视图）；
 *   - 「节次」模式保留 WakeUp 1–12 节离散作息周视图与本周日程提示条，并依然与右侧联动面板无缝共存；
 * - 右侧可折叠联动双栏（ScheduleRightRail）：
 *   - 右上：官方 `<Calendar />` 迷你月历，点选任意日期即联动主画布日期与课表教学周；
 *   - 右下：三合一联动面板（当日议程 / 全部待办 / 搜索与图层筛选），支持直接勾选与回车速记待办。
 */
import { useEffect, useMemo, useState, type JSX } from 'react';

import { Button, CloseButton } from '@lec-space/ui/plain-button';

import { OrbitModalDialog } from '@/components/ui';

import { Empty } from '@lec-space/ui/empty';

import { calendarDates, OrbitScheduleCalendar, type ScheduleCalendarView, type ScheduleEvent, type ScheduleSlotSelection } from './OrbitScheduleCalendar';

import { GlassButtonGroup, GlassButtonGroupItem } from '@lec-space/ui/button-group';

import { GlassTabs } from '@lec-space/ui/tabs';

import { Slider } from '@lec-space/ui/plain-slider';

import { Tag } from '@lec-space/ui/tag';

import { layoutOverlappingIntervals } from '@shared/overlapLayout';

import {
  Bell,
  BellOff,
  BookOpen,
  CalendarDays,
  CalendarPlus,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Download,
  EyeOff,
  FolderKanban,
  FolderPlus,
  Moon,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  SlidersHorizontal,
  Sun,
  Trash2,
} from 'lucide-react';

import {
  buildMonthGrid,
  eventCoversDate,
  expandCoursesForDate,
  type CalendarCategory,
  type CalendarEvent,
  type CalendarSubscription,
  type CalendarTask,
} from '@shared/calendar';

import {
  addMinutesToTime,
  computeScheduleNowLineTop,
  computeWeekFromStartDate,
  ensureSlotsUpTo,
  formatLocalDate,
  getWeekDayColumns,
  getWeekdayName,
  parseLocalDate,
  type ScheduleCourseWithMeetings,
  type ScheduleMeeting,
} from '@shared/schedule';

import { orbitServerApi } from '@/services/orbitServerApi';

import { notifyToast } from '@/services/orbitToast';

import { useCalendarStore } from '@/stores/useCalendarStore';

import { useOrbitStore } from '@/stores/useOrbitStore';

import { useScheduleStore } from '@/stores/useScheduleStore';

import {
  CategoryEditorDialog,
  EventTaskEditorDialog,
  type CategoryEditorDraft,
  type ItemEditorDraft,
} from './CalendarItemDialogs';

import { CourseEditorDialog } from './CourseEditorDialog';

import {
  CourseListDialog,
  ScheduleListDialog,
  ScheduleSettingsDialog,
  ShareScheduleDialog,
  TimetableEditorDialog,
} from './ScheduleManageDialogs';

import { ScheduleRightRail } from './ScheduleRightRail';

import { SwpuImportDialog } from './SwpuImportDialog';

import styles from './Schedule.module.css';



export const SLOT_ROW_HEIGHT = 56;

export interface RenderMeetingCard {
  course: ScheduleCourseWithMeetings;
  meeting: ScheduleMeeting;
}
