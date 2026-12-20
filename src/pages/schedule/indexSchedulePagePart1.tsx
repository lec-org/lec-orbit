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


export function useSchedulePagePart1() {
  const { confirm, dialog } = useScheduleConfirmation();
  const auth = useOrbitStore((s) => s.auth);
  const canManageCalendar = hasOrbitPermission(auth, OrbitPermission.CalendarManage);
  const config = useOrbitStore((s) => s.config);
  const studioMembers = useOrbitStore((s) => s.studioMembers);
  const refreshStudioMembers = useOrbitStore((s) => s.refreshStudioMembers);
  const updateConfig = useOrbitStore((s) => s.updateConfig);
  const scheduleLoaded = useScheduleStore((s) => s.loaded);
  const scheduleLoadedSubject = useScheduleStore((s) => s.loadedSubject);
  const schedules = useScheduleStore((s) => s.schedules);
  const timetables = useScheduleStore((s) => s.timetables);
  const activeDetail = useScheduleStore((s) => s.activeDetail);
  const viewingWeek = useScheduleStore((s) => s.viewingWeek);
  const importSuccessNotice = useScheduleStore((s) => s.importSuccessNotice);
  const loadSchedules = useScheduleStore((s) => s.loadAll);
  const setViewingWeek = useScheduleStore((s) => s.setViewingWeek);
  const jumpToCurrentWeek = useScheduleStore((s) => s.jumpToCurrentWeek);
  const dismissImportSuccessNotice = useScheduleStore((s) => s.dismissImportSuccessNotice);
  const selectSchedule = useScheduleStore((s) => s.selectSchedule);
  const createSchedule = useScheduleStore((s) => s.createSchedule);
  const updateSchedule = useScheduleStore((s) => s.updateSchedule);
  const deleteSchedule = useScheduleStore((s) => s.deleteSchedule);
  const clearCourses = useScheduleStore((s) => s.clearCourses);
  const upsertCourse = useScheduleStore((s) => s.upsertCourse);
  const deleteCourses = useScheduleStore((s) => s.deleteCourses);
  const saveTimetable = useScheduleStore((s) => s.saveTimetable);
  const calendarLoaded = useCalendarStore((s) => s.loaded);
  const calendarLoadedSubject = useCalendarStore((s) => s.loadedSubject);
  const categories = useCalendarStore((s) => s.categories);
  const localEvents = useCalendarStore((s) => s.events);
  const studioEvents = useCalendarStore((s) => s.studioEvents);
  const studioSyncing = useCalendarStore((s) => s.studioSyncing);
  const calTasks = useCalendarStore((s) => s.tasks);
  const subscriptions = useCalendarStore((s) => s.subscriptions);
  const subscriptionItems = useCalendarStore((s) => s.subscriptionItems);
  const syncingSubscriptionIds = useCalendarStore((s) => s.syncingSubscriptionIds);
  const viewMode = useCalendarStore((s) => s.viewMode);
  const selectedDate = useCalendarStore((s) => s.selectedDate);
  const rightRailOpen = useCalendarStore((s) => s.sidebarOpen);
  const searchQuery = useCalendarStore((s) => s.searchQuery);
  const showCoursesLayer = useCalendarStore((s) => s.showCoursesLayer);
  const showTasksLayer = useCalendarStore((s) => s.showTasksLayer);
  const loadCalendar = useCalendarStore((s) => s.loadSnapshot);
  const syncStudioEvents = useCalendarStore((s) => s.syncStudioEvents);
  const setViewMode = useCalendarStore((s) => s.setViewMode);
  const setSelectedDate = useCalendarStore((s) => s.setSelectedDate);
  const stepSelectedDate = useCalendarStore((s) => s.stepSelectedDate);
  const stepSelectedMonth = useCalendarStore((s) => s.stepSelectedMonth);
  const jumpToToday = useCalendarStore((s) => s.jumpToToday);
  const toggleRightRail = useCalendarStore((s) => s.toggleSidebar);
  const setSearchQuery = useCalendarStore((s) => s.setSearchQuery);
  const setShowCoursesLayer = useCalendarStore((s) => s.setShowCoursesLayer);
  const setShowTasksLayer = useCalendarStore((s) => s.setShowTasksLayer);
  const saveCategory = useCalendarStore((s) => s.saveCategory);
  const setCategoryVisible = useCalendarStore((s) => s.setCategoryVisible);
  const deleteCategory = useCalendarStore((s) => s.deleteCategory);
  const upsertEvent = useCalendarStore((s) => s.upsertEvent);
  const rsvpStudioEvent = useCalendarStore((s) => s.rsvpStudioEvent);
  const deleteEvent = useCalendarStore((s) => s.deleteEvent);
  const upsertTask = useCalendarStore((s) => s.upsertTask);
  const toggleTask = useCalendarStore((s) => s.toggleTask);
  const deleteTask = useCalendarStore((s) => s.deleteTask);
  const pendingCreateDraft = useCalendarStore((s) => s.pendingCreateDraft);
  const consumePendingCreateDraft = useCalendarStore((s) => s.consumePendingCreateDraft);
  const saveSubscription = useCalendarStore((s) => s.saveSubscription);
  const refreshSubscription = useCalendarStore((s) => s.refreshSubscription);
  const setSubscriptionVisible = useCalendarStore((s) => s.setSubscriptionVisible);
  const deleteSubscription = useCalendarStore((s) => s.deleteSubscription);
  const importIcsFile = useCalendarStore((s) => s.importIcsFile);
  const [calSubView, setCalSubView] = useState<ScheduleCalendarView>(() =>
    viewMode === CalendarViewKey.Month || viewMode === 'day' ? viewMode : 'week',
  );
  const workspaceMode: 'calendar' | 'schedule' =
    viewMode === CalendarViewKey.Schedule ? 'schedule' : 'calendar';
  const [quickPanelOpen, setQuickPanelOpen] = useState(false);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [courseEditorOpen, setCourseEditorOpen] = useState(false);
  const [editingCourse, setEditingCourse] = useState<ScheduleCourseWithMeetings | null>(null);
  const [initialSlot, setInitialSlot] = useState<{ dayOfWeek: number; section: number } | null>(null);
  const [courseListOpen, setCourseListOpen] = useState(false);
  const [timetableDialogOpen, setTimetableDialogOpen] = useState(false);
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [scheduleListOpen, setScheduleListOpen] = useState(false);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [itemDialogOpen, setItemDialogOpen] = useState(false);
  const [itemDraft, setItemDraft] = useState<ItemEditorDraft | null>(null);
  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false);
  const [categoryDraft, setCategoryDraft] = useState<CategoryEditorDraft | null>(null);
  useEffect(() => {
    void Promise.all([loadSchedules(), loadCalendar()]);
  }, [loadSchedules, loadCalendar]);
  useEffect(() => {
    if (auth.authenticated && studioMembers.length === 0) {
      void refreshStudioMembers();
    }
  }, [auth.authenticated, studioMembers.length, refreshStudioMembers]);
  useEffect(() => {
    if (!pendingCreateDraft) return;
    const draft = consumePendingCreateDraft();
    if (!draft) return;
    setSelectedDate(draft.date);
    setItemDraft({
      kind: CalendarItemKind.Event,
      defaultDate: draft.date,
      defaultStartTime: draft.startTime ?? '14:00',
      defaultEndTime: draft.endTime ?? '15:00',
      defaultCalendarId: draft.calendarId,
      defaultAttendeeUserIds: draft.attendeeUserIds,
    });
    setItemDialogOpen(true);
  }, [pendingCreateDraft, consumePendingCreateDraft, setSelectedDate]);
  useEffect(() => {
    const currentSubject = auth.profile?.subject ?? null;
    if (
      !auth.authenticated ||
      !currentSubject ||
      !scheduleLoaded ||
      !calendarLoaded ||
      scheduleLoadedSubject !== currentSubject ||
      calendarLoadedSubject !== currentSubject
    ) {
      return;
    }
    const catById = new Map(categories.map((c) => [c.id, c]));
    const timer = window.setTimeout(() => {
      const schedulePayload = activeDetail
        ? {
            scheduleName: activeDetail.schedule.name.slice(0, 100),
            startDate: activeDetail.schedule.startDate,
            totalWeeks: Math.max(1, Math.min(30, activeDetail.schedule.totalWeeks)),
            weekStartDay: activeDetail.schedule.weekStartDay,
            slots: activeDetail.timetable.slots.slice(0, 30).map((s) => ({
              section: s.section,
              startTime: s.startTime,
              endTime: s.endTime,
            })),
            courses: activeDetail.courses.slice(0, 120).map((c) => ({
              id: c.id.slice(0, 100),
              name: c.name.slice(0, 120),
              color: (c.color || '#6366F1').slice(0, 32),
              meetings: c.meetings.slice(0, 30).map((m) => ({
                id: m.id.slice(0, 100),
                dayOfWeek: m.dayOfWeek,
                startSection: Math.max(1, Math.min(24, m.startSection)),
                endSection: Math.max(1, Math.min(24, m.endSection)),
                weeks: m.weeks.filter((w) => w >= 1 && w <= 30).slice(0, 30),
                location: (m.location || '').slice(0, 120),
                teacher: (m.teacher || '').slice(0, 80),
              })),
            })),
          }
        : null;

      const now = new Date();
      const winStart = formatLocalDate(
        new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7),
      );
      const winEnd = formatLocalDate(
        new Date(now.getFullYear(), now.getMonth(), now.getDate() + 90),
      );

      const personalEvents = localEvents
        .filter((ev) => {
          const cat = catById.get(ev.calendarId);
          // 跳过用户已隐藏的私有日历分类，且仅上报近期滑动窗口内活跃日程
          if (cat && !cat.visible) return false;
          return ev.endDate >= winStart && ev.startDate <= winEnd;
        })
        .slice(0, 400)
        .map((ev) => {
          const cat = catById.get(ev.calendarId);
          return {
            id: ev.id.slice(0, 100),
            // 个人私有日程默认仅共享忙碌时段，避免无提示明文上报私人标题与地点
            title: '忙碌',
            location: '',
            allDay: ev.allDay,
            startDate: ev.startDate,
            endDate: ev.endDate,
            startTime: ev.startTime,
            endTime: ev.endTime,
            color: (cat?.color ?? '#2563EB').slice(0, 32),
            calendarName: '个人日程',
          };
        });

      void orbitServerApi
        .upsertFreeBusySnapshot({ schedule: schedulePayload, personalEvents })
        .catch(() => undefined);
    }, 1400);

    return () => window.clearTimeout(timer);
  }, [
    auth.authenticated,
    auth.profile?.subject,
    scheduleLoaded,
    scheduleLoadedSubject,
    calendarLoaded,
    calendarLoadedSubject,
    activeDetail,
    localEvents,
    categories,
  ]);
  const [nowMinutes, setNowMinutes] = useState<number>(() => {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  });
  useEffect(() => {
    const tick = () => {
      const d = new Date();
      setNowMinutes(d.getHours() * 60 + d.getMinutes());
    };
    tick();
    const timer = window.setInterval(tick, 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const now = useMemo(() => new Date(), [selectedDate, viewingWeek, nowMinutes]);
  const todayStr = formatLocalDate(now);
  const focusTeachWeek = useMemo(() => {
    if (!activeDetail) return null;
    const dateObj = parseLocalDate(selectedDate);
    if (Number.isNaN(dateObj.getTime())) return null;
    const w = computeWeekFromStartDate(
      activeDetail.schedule.startDate,
      dateObj,
      activeDetail.schedule.weekStartDay,
    );
    return w >= 1 && w <= activeDetail.schedule.totalWeeks ? w : null;
  }, [activeDetail, selectedDate]);
  const handleSelectDateSynced = (dateStr: string) => {
    setSelectedDate(dateStr);
    if (!activeDetail) return;
    const parsed = parseLocalDate(dateStr);
    if (Number.isNaN(parsed.getTime())) return;
    const w = computeWeekFromStartDate(
      activeDetail.schedule.startDate,
      parsed,
      activeDetail.schedule.weekStartDay,
    );
    if (w >= 1 && w <= activeDetail.schedule.totalWeeks) {
      setViewingWeek(w);
    }
  };
  const handleJumpTodaySynced = () => {
    jumpToToday();
    jumpToCurrentWeek();
  };
  const handleStepPeriod = (dir: -1 | 1) => {
    if (workspaceMode === 'schedule') {
      if (!activeDetail) return;
      const nextWeek = Math.max(1, Math.min(activeDetail.schedule.totalWeeks, viewingWeek + dir));
      if (nextWeek === viewingWeek) return;
      setViewingWeek(nextWeek);
      stepSelectedDate(dir * 7);
      return;
    }

    const base = parseLocalDate(selectedDate);
    if (Number.isNaN(base.getTime())) return;
    if (viewMode === CalendarViewKey.Day) {
      base.setDate(base.getDate() + dir);
      handleSelectDateSynced(formatLocalDate(base));
    } else if (viewMode === 'week') {
      base.setDate(base.getDate() + dir * 7);
      handleSelectDateSynced(formatLocalDate(base));
    } else {
      stepSelectedMonth(dir);
      const nextDateStr = useCalendarStore.getState().selectedDate;
      handleSelectDateSynced(nextDateStr);
    }
  };
  const calEvents = useMemo(
    () => [...localEvents, ...studioEvents],
    [localEvents, studioEvents],
  );
  const eventById = useMemo(() => new Map(calEvents.map((e) => [e.id, e])), [calEvents]);
  const taskById = useMemo(() => new Map(calTasks.map((t) => [t.id, t])), [calTasks]);
  const courseById = useMemo(
    () => new Map((activeDetail?.courses ?? []).map((c) => [c.id, c])),
    [activeDetail?.courses],
  );
  const categoryColorMap = useMemo(
    () => new Map(categories.map((c) => [c.id, c.color])),
    [categories],
  );
  const visibleCatSet = useMemo(
    () => new Set(categories.filter((c) => c.visible).map((c) => c.id)),
    [categories],
  );
  const subscriptionById = useMemo(
    () => new Map(subscriptions.map((s) => [s.id, s])),
    [subscriptions],
  );
  const subscriptionItemById = useMemo(
    () => new Map(subscriptionItems.map((i) => [i.id, i])),
    [subscriptionItems],
  );
  const { holidayOffDateSet, holidayWorkDateSet } = useMemo(() => {
    const offSet = new Set<string>(activeDetail?.schedule.holidays ?? []);
    const workSet = new Set<string>();
    for (const item of subscriptionItems) {
      const sub = subscriptionById.get(item.subscriptionId);
      if (!sub || !sub.visible) continue;
      if (item.badge === 'off') {
        offSet.add(item.startDate);
      } else if (item.badge === 'work') {
        workSet.add(item.startDate);
      }
    }
    return { holidayOffDateSet: offSet, holidayWorkDateSet: workSet };
  }, [activeDetail?.schedule.holidays, subscriptionItems, subscriptionById]);
  const unifiedEvents = useMemo<ScheduleEvent[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    const matchQuery = (...parts: Array<string | undefined>) =>
      !q || parts.some((p) => (p ?? '').toLowerCase().includes(q));

    const list: ScheduleEvent[] = [];

    // 1. 本地日程 + 工作室共享日程
    const mySubject = auth.profile?.subject;
    for (const ev of calEvents) {
      if (!visibleCatSet.has(ev.calendarId)) continue;
      if (!matchQuery(ev.title, ev.location, ev.description)) continue;
      const resolveMyStatus = () => {
        if (ev.source === CalendarEventSource.Studio && mySubject) {
          return ev.attendeeResponses?.[mySubject] ??
            (ev.creatorId === mySubject ? AttendeeReply.Accepted : AttendeeReply.Tentative);
        }
        return AttendeeReply.Accepted;
      };
      const myStatus = resolveMyStatus();
      list.push({
        id: `evt:${ev.id}`,
        title: ev.title,
        color: categoryColorMap.get(ev.calendarId) ?? '#2563EB',
        allDay: ev.allDay,
        start: ev.allDay ? ev.startDate : `${ev.startDate}T${ev.startTime}`,
        end: ev.allDay ? ev.endDate : `${ev.endDate}T${ev.endTime}`,
        location: ev.location || undefined,
        description: ev.description || undefined,
        status: myStatus,
      });
    }

    // 2. 带截止日期的待办任务
    if (showTasksLayer) {
      for (const task of calTasks) {
        if (!task.dueDate) continue;
        if (!matchQuery(task.title, task.description)) continue;
        const hasTime = Boolean(task.dueTime);
        const endTime = hasTime ? addMinutesToTime(task.dueTime!, 30) : undefined;
        const resolveStatus = () => {
          if (task.completed) {
            return AttendeeReply.Declined;
          }
          if (task.priority === 'high') {
            return AttendeeReply.Tentative;
          }
          return AttendeeReply.Accepted;
        };
        list.push({
          id: `tsk:${task.id}`,
          title: `${task.completed ? '✓' : '☐'} ${task.title}`,
          color: '#10B981',
          allDay: !hasTime,
          start: hasTime ? `${task.dueDate}T${task.dueTime}` : task.dueDate,
          end: hasTime && endTime ? `${task.dueDate}T${endTime}` : task.dueDate,
          description: task.description || undefined,
          status: resolveStatus(),
        });
      }
    }

    // 3. 当前浏览月份（42 格）内的课表展开（自动跳过法定与手动休假日）
    if (activeDetail && showCoursesLayer) {
      const focusObj = parseLocalDate(selectedDate);
      const year = Number.isNaN(focusObj.getTime()) ? now.getFullYear() : focusObj.getFullYear();
      const month = Number.isNaN(focusObj.getTime()) ? now.getMonth() + 1 : focusObj.getMonth() + 1;
      const gridCells = buildMonthGrid(year, month, activeDetail.schedule.weekStartDay, now);
      for (const cell of gridCells) {
        const occs = expandCoursesForDate(activeDetail, cell.dateStr, holidayOffDateSet);
        for (const occ of occs) {
          if (!matchQuery(occ.course.name, occ.meeting.location, occ.meeting.teacher)) continue;
          list.push({
            id: `crs:${occ.course.id}:${occ.meeting.id}:${cell.dateStr}`,
            title: occ.course.name,
            color: occ.course.color,
            allDay: false,
            start: `${cell.dateStr}T${occ.startTime}`,
            end: `${cell.dateStr}T${occ.endTime}`,
            location: occ.meeting.location || undefined,
            attendees: occ.meeting.teacher ? [occ.meeting.teacher] : undefined,
            description: `第 ${occ.week} 周 · 第 ${occ.meeting.startSection}-${occ.meeting.endSection} 节（${occ.meeting.weeksText}）`,
            status: AttendeeReply.Accepted,
          });
        }
      }
    }

    // 4. 订阅日历（包含默认的「中国法定节假日与调休」以及用户订阅的外部 .ics 日历）
    const coveredHolidayDates = new Set<string>();
    for (const item of subscriptionItems) {
      const sub = subscriptionById.get(item.subscriptionId);
      if (!sub || !sub.visible) continue;
      if (!matchQuery(item.title, item.location, item.description, sub.name)) continue;
      if (item.badge === 'off') coveredHolidayDates.add(item.startDate);
      const color = item.badge === 'work' ? '#EF4444' : sub.color;
      list.push({
        id: `sub:${item.id}`,
        title: item.title,
        color,
        allDay: item.allDay,
        start: item.allDay ? item.startDate : `${item.startDate}T${item.startTime}`,
        end: item.allDay ? item.endDate : `${item.endDate}T${item.endTime}`,
        location: item.location || undefined,
        description: item.description || sub.name,
        status: AttendeeReply.Accepted,
      });
    }

    // 5. 课表设置中额外手动追加的停课/放假日（避免与法定节假日重复）
    if (activeDetail) {
      for (const holidayDate of activeDetail.schedule.holidays) {
        if (coveredHolidayDates.has(holidayDate)) continue;
        if (!matchQuery('节假日', '休', holidayDate)) continue;
        list.push({
          id: `hol:${holidayDate}`,
          title: '自定义停课 · 休',
          color: '#F59E0B',
          allDay: true,
          start: holidayDate,
          end: holidayDate,
          status: AttendeeReply.Accepted,
        });
      }
    }

    return list;
  }, [
    calEvents,
    calTasks,
    activeDetail,
    selectedDate,
    now,
    searchQuery,
    visibleCatSet,
    categoryColorMap,
    showTasksLayer,
    showCoursesLayer,
    subscriptionItems,
    subscriptionById,
    holidayOffDateSet,
    auth.profile?.subject,
  ]);
  const currentActualWeek = useMemo(() => {
    if (!activeDetail) return 1;
    return computeWeekFromStartDate(
      activeDetail.schedule.startDate,
      now,
      activeDetail.schedule.weekStartDay,
    );
  }, [activeDetail, now]);
  const weekColumns = useMemo(() => {
    if (!activeDetail) return [];
    return getWeekDayColumns(
      activeDetail.schedule.startDate,
      viewingWeek,
      activeDetail.schedule.weekStartDay,
      now,
    );
  }, [activeDetail, viewingWeek, now]);
  const slots = useMemo(() => {
    if (!activeDetail) return [];
    return ensureSlotsUpTo(
      activeDetail.timetable.slots,
      activeDetail.schedule.maxSections,
      activeDetail.timetable.defaultDurationMinutes,
    );
  }, [activeDetail]);
  return { confirm, dialog, auth, canManageCalendar, config, studioMembers, refreshStudioMembers, updateConfig, scheduleLoaded, scheduleLoadedSubject, schedules, timetables, activeDetail, viewingWeek, importSuccessNotice, loadSchedules, setViewingWeek, jumpToCurrentWeek, dismissImportSuccessNotice, selectSchedule, createSchedule, updateSchedule, deleteSchedule, clearCourses, upsertCourse, deleteCourses, saveTimetable, calendarLoaded, calendarLoadedSubject, categories, localEvents, studioEvents, studioSyncing, calTasks, subscriptions, subscriptionItems, syncingSubscriptionIds, viewMode, selectedDate, rightRailOpen, searchQuery, showCoursesLayer, showTasksLayer, loadCalendar, syncStudioEvents, setViewMode, setSelectedDate, stepSelectedDate, stepSelectedMonth, jumpToToday, toggleRightRail, setSearchQuery, setShowCoursesLayer, setShowTasksLayer, saveCategory, setCategoryVisible, deleteCategory, upsertEvent, rsvpStudioEvent, deleteEvent, upsertTask, toggleTask, deleteTask, pendingCreateDraft, consumePendingCreateDraft, saveSubscription, refreshSubscription, setSubscriptionVisible, deleteSubscription, importIcsFile, calSubView, setCalSubView, workspaceMode, quickPanelOpen, setQuickPanelOpen, importDialogOpen, setImportDialogOpen, courseEditorOpen, setCourseEditorOpen, editingCourse, setEditingCourse, initialSlot, setInitialSlot, courseListOpen, setCourseListOpen, timetableDialogOpen, setTimetableDialogOpen, settingsDialogOpen, setSettingsDialogOpen, scheduleListOpen, setScheduleListOpen, shareDialogOpen, setShareDialogOpen, itemDialogOpen, setItemDialogOpen, itemDraft, setItemDraft, categoryDialogOpen, setCategoryDialogOpen, categoryDraft, setCategoryDraft, nowMinutes, setNowMinutes, now, todayStr, focusTeachWeek, handleSelectDateSynced, handleJumpTodaySynced, handleStepPeriod, calEvents, eventById, taskById, courseById, categoryColorMap, visibleCatSet, subscriptionById, subscriptionItemById, holidayOffDateSet, holidayWorkDateSet, unifiedEvents, currentActualWeek, weekColumns, slots };
}
