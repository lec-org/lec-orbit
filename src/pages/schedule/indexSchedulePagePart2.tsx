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

const SLOT_ROW_HEIGHT = 56;

interface RenderMeetingCard {
  course: ScheduleCourseWithMeetings;
  meeting: ScheduleMeeting;
}

import { useSchedulePagePart1 } from './indexSchedulePagePart1';

export function useSchedulePagePart2(prev: ReturnType<typeof useSchedulePagePart1>) {
  const { confirm, dialog, auth, canManageCalendar, config, studioMembers, refreshStudioMembers, updateConfig, scheduleLoaded, scheduleLoadedSubject, schedules, timetables, activeDetail, viewingWeek, importSuccessNotice, loadSchedules, setViewingWeek, jumpToCurrentWeek, dismissImportSuccessNotice, selectSchedule, createSchedule, updateSchedule, deleteSchedule, clearCourses, upsertCourse, deleteCourses, saveTimetable, calendarLoaded, calendarLoadedSubject, categories, localEvents, studioEvents, studioSyncing, calTasks, subscriptions, subscriptionItems, syncingSubscriptionIds, viewMode, selectedDate, rightRailOpen, searchQuery, showCoursesLayer, showTasksLayer, loadCalendar, syncStudioEvents, setViewMode, setSelectedDate, stepSelectedDate, stepSelectedMonth, jumpToToday, toggleRightRail, setSearchQuery, setShowCoursesLayer, setShowTasksLayer, saveCategory, setCategoryVisible, deleteCategory, upsertEvent, rsvpStudioEvent, deleteEvent, upsertTask, toggleTask, deleteTask, pendingCreateDraft, consumePendingCreateDraft, saveSubscription, refreshSubscription, setSubscriptionVisible, deleteSubscription, importIcsFile, calSubView, setCalSubView, workspaceMode, quickPanelOpen, setQuickPanelOpen, importDialogOpen, setImportDialogOpen, courseEditorOpen, setCourseEditorOpen, editingCourse, setEditingCourse, initialSlot, setInitialSlot, courseListOpen, setCourseListOpen, timetableDialogOpen, setTimetableDialogOpen, settingsDialogOpen, setSettingsDialogOpen, scheduleListOpen, setScheduleListOpen, shareDialogOpen, setShareDialogOpen, itemDialogOpen, setItemDialogOpen, itemDraft, setItemDraft, categoryDialogOpen, setCategoryDialogOpen, categoryDraft, setCategoryDraft, nowMinutes, setNowMinutes, now, todayStr, focusTeachWeek, handleSelectDateSynced, handleJumpTodaySynced, handleStepPeriod, calEvents, eventById, taskById, courseById, categoryColorMap, visibleCatSet, subscriptionById, subscriptionItemById, holidayOffDateSet, holidayWorkDateSet, unifiedEvents, currentActualWeek, weekColumns, slots } = prev;
  const meetingsByDay = useMemo(() => {
    const map = new Map<number, RenderMeetingCard[]>();
    if (!activeDetail) return map;
    for (const course of activeDetail.courses) {
      for (const meeting of course.meetings) {
        if (!meeting.weeks.includes(viewingWeek)) continue;
        const list = map.get(meeting.dayOfWeek) ?? [];
        list.push({ course, meeting });
        map.set(meeting.dayOfWeek, list);
      }
    }
    return map;
  }, [activeDetail, viewingWeek]);
  const holidaySet = useMemo(
    () => new Set(activeDetail?.schedule.holidays ?? []),
    [activeDetail?.schedule.holidays],
  );
  const isDarkTheme =
    config.theme === 'dark' ||
    (config.theme === 'system' &&
      (window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false));
  const openNewCourse = (slot?: { dayOfWeek: number; section: number }) => {
    if (!activeDetail) {
      void createSchedule({ name: '我的课表', setActive: true }).then(() => {
        setEditingCourse(null);
        setInitialSlot(slot ?? null);
        setCourseEditorOpen(true);
      });
      return;
    }
    setEditingCourse(null);
    setInitialSlot(slot ?? null);
    setCourseEditorOpen(true);
  };
  const openEditCourse = (course: ScheduleCourseWithMeetings) => {
    setEditingCourse(course);
    setInitialSlot(null);
    setCourseEditorOpen(true);
  };
  const openCreateItem = (
    kind: `${CalendarItemKind}`,
    dateStr = selectedDate,
    startTime?: string,
    endTime?: string,
    defaultCalendarId?: string,
    defaultAllDay = false,
  ) => {
    setItemDraft({
      kind,
      defaultDate: dateStr,
      defaultStartTime: startTime,
      defaultEndTime: endTime,
      defaultCalendarId,
      defaultAllDay,
    });
    setItemDialogOpen(true);
  };
  const openCategoryDialog = (draft?: CategoryEditorDraft) => {
    setCategoryDraft(draft ?? { initialTab: 'local' });
    setCategoryDialogOpen(true);
  };
  const handleDeleteCategoryQuick = async (cat: CalendarCategory) => {
    if (cat.isBuiltin) return;
    await deleteCategory(cat.id);
    notifyToast({
      tone: 'info',
      title: `已删除日历「${cat.name}」`,
      description: '该日历下原有日程已安全移入「个人日程」。',
    });
  };
  const handleRefreshSubscriptionQuick = async (subscriptionId: string) => {
    try {
      const res = await refreshSubscription(subscriptionId);
      notifyToast({
        tone: res.warning ? 'warning' : 'success',
        title: `已同步「${res.subscription.name}」（共 ${res.itemCount} 条）`,
        description: res.warning,
      });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '同步订阅日历失败',
        description: err instanceof Error ? err.message : '请检查网络后重试',
      });
    }
  };
  const handleDeleteSubscriptionQuick = async (sub: CalendarSubscription) => {
    if (sub.isBuiltin) return;
    await deleteSubscription(sub.id);
    notifyToast({ tone: 'info', title: `已退订「${sub.name}」` });
  };
  const canManageEvent = (ev: CalendarEvent): boolean => {
    if (ev.source !== CalendarEventSource.Studio) return true;
    if (canManageCalendar) return true;
    return Boolean(auth.authenticated && auth.profile?.subject && ev.creatorId === auth.profile.subject);
  };
  const openEditEvent = (ev: CalendarEvent) => {
    if (!canManageEvent(ev)) {
      notifyToast({
        tone: 'info',
        title: '团队共享日程（只读）',
        description: `由「${ev.creatorName || '团队成员'}」发起，仅发起人或日程管理员可修改。`,
      });
      return;
    }
    setItemDraft({ kind: CalendarItemKind.Event, editingEvent: ev, defaultDate: ev.startDate });
    setItemDialogOpen(true);
  };
  const handleRefreshStudioQuick = async () => {
    try {
      await syncStudioEvents({ silent: false });
      notifyToast({
        tone: 'success',
        title: `已同步工作室共享日程（共 ${useCalendarStore.getState().studioEvents.length} 条）`,
      });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '同步工作室日程失败',
        description: err instanceof Error ? err.message : '请检查 Orbit 服务连接',
      });
    }
  };
  const openEditTask = (task: CalendarTask) => {
    setItemDraft({ kind: CalendarItemKind.Task, editingTask: task, defaultDate: task.dueDate ?? selectedDate });
    setItemDialogOpen(true);
  };
  const handleSlotClick = (slot: ScheduleSlotSelection) => {
    handleSelectDateSynced(slot.date);
    const startTime = slot.time;
    const endTime = startTime ? addMinutesToTime(startTime, 60) : undefined;
    openCreateItem(CalendarItemKind.Event, slot.date, startTime, endTime, undefined, slot.allDay);
  };
  const handleQuickAddTask = async (title: string, dueDate: string | null) => {
    await upsertTask({
      title,
      dueDate,
      dueTime: null,
      priority: 'medium',
      reminderMinutes: null,
    });
    notifyToast({ tone: 'success', title: `已添加待办「${title}」` });
  };
  const handleToggleCompact = async () => {
    if (!activeDetail) return;
    await updateSchedule({
      id: activeDetail.schedule.id,
      compactMode: !activeDetail.schedule.compactMode,
    });
  };
  const handleToggleReminder = async () => {
    if (!activeDetail) return;
    const next = !activeDetail.schedule.reminderEnabled;
    await updateSchedule({ id: activeDetail.schedule.id, reminderEnabled: next });
    notifyToast({
      tone: 'info',
      title: next
        ? `已开启课前 ${activeDetail.schedule.reminderMinutes} 分钟提醒`
        : '已关闭当前课表上课提醒',
    });
  };
  const handleToggleTheme = () => {
    void updateConfig({ theme: isDarkTheme ? 'light' : 'dark' });
  };
  const createMenuItems = useMemo(
    () => [
      {
        label: '新建日程',
        icon: <CalendarPlus size={14} />,
        onSelect: () => openCreateItem(CalendarItemKind.Event, selectedDate),
      },
      {
        label: '新建待办任务',
        icon: <CheckSquare size={14} />,
        onSelect: () => openCreateItem(CalendarItemKind.Task, selectedDate),
      },
      {
        label: '添加课程',
        icon: <BookOpen size={14} />,
        onSelect: () => openNewCourse(),
      },
      {
        label: '导入西柚课表',
        icon: <Download size={14} />,
        onSelect: () => setImportDialogOpen(true),
      },
      {
        label: '添加 / 订阅日历',
        icon: <FolderPlus size={14} />,
        onSelect: () => openCategoryDialog({ initialTab: 'subscribe' }),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedDate, activeDetail],
  );
  return { meetingsByDay, holidaySet, isDarkTheme, openNewCourse, openEditCourse, openCreateItem, openCategoryDialog, handleDeleteCategoryQuick, handleRefreshSubscriptionQuick, handleDeleteSubscriptionQuick, canManageEvent, openEditEvent, handleRefreshStudioQuick, openEditTask, handleSlotClick, handleQuickAddTask, handleToggleCompact, handleToggleReminder, handleToggleTheme, createMenuItems };
}
