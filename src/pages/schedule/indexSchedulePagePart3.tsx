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
import { useSchedulePagePart2 } from './indexSchedulePagePart2';

export function useSchedulePagePart3(prev: ReturnType<typeof useSchedulePagePart1> & ReturnType<typeof useSchedulePagePart2>) {
  const { confirm, dialog, auth, canManageCalendar, config, studioMembers, refreshStudioMembers, updateConfig, scheduleLoaded, scheduleLoadedSubject, schedules, timetables, activeDetail, viewingWeek, importSuccessNotice, loadSchedules, setViewingWeek, jumpToCurrentWeek, dismissImportSuccessNotice, selectSchedule, createSchedule, updateSchedule, deleteSchedule, clearCourses, upsertCourse, deleteCourses, saveTimetable, calendarLoaded, calendarLoadedSubject, categories, localEvents, studioEvents, studioSyncing, calTasks, subscriptions, subscriptionItems, syncingSubscriptionIds, viewMode, selectedDate, rightRailOpen, searchQuery, showCoursesLayer, showTasksLayer, loadCalendar, syncStudioEvents, setViewMode, setSelectedDate, stepSelectedDate, stepSelectedMonth, jumpToToday, toggleRightRail, setSearchQuery, setShowCoursesLayer, setShowTasksLayer, saveCategory, setCategoryVisible, deleteCategory, upsertEvent, rsvpStudioEvent, deleteEvent, upsertTask, toggleTask, deleteTask, pendingCreateDraft, consumePendingCreateDraft, saveSubscription, refreshSubscription, setSubscriptionVisible, deleteSubscription, importIcsFile, calSubView, setCalSubView, workspaceMode, quickPanelOpen, setQuickPanelOpen, importDialogOpen, setImportDialogOpen, courseEditorOpen, setCourseEditorOpen, editingCourse, setEditingCourse, initialSlot, setInitialSlot, courseListOpen, setCourseListOpen, timetableDialogOpen, setTimetableDialogOpen, settingsDialogOpen, setSettingsDialogOpen, scheduleListOpen, setScheduleListOpen, shareDialogOpen, setShareDialogOpen, itemDialogOpen, setItemDialogOpen, itemDraft, setItemDraft, categoryDialogOpen, setCategoryDialogOpen, categoryDraft, setCategoryDraft, nowMinutes, setNowMinutes, now, todayStr, focusTeachWeek, handleSelectDateSynced, handleJumpTodaySynced, handleStepPeriod, calEvents, eventById, taskById, courseById, categoryColorMap, visibleCatSet, subscriptionById, subscriptionItemById, holidayOffDateSet, holidayWorkDateSet, unifiedEvents, currentActualWeek, weekColumns, slots, meetingsByDay, holidaySet, isDarkTheme, openNewCourse, openEditCourse, openCreateItem, openCategoryDialog, handleDeleteCategoryQuick, handleRefreshSubscriptionQuick, handleDeleteSubscriptionQuick, canManageEvent, openEditEvent, handleRefreshStudioQuick, openEditTask, handleSlotClick, handleQuickAddTask, handleToggleCompact, handleToggleReminder, handleToggleTheme, createMenuItems } = prev;
  const renderEventPopover = (
    ev: ScheduleEvent,
    { close }: { close: () => void },
  ): JSX.Element => {
    if (ev.id.startsWith('evt:')) {
      const real = eventById.get(ev.id.slice(4));
      const color = real ? (categoryColorMap.get(real.calendarId) ?? '#2563EB') : '#2563EB';
      const editable = real ? canManageEvent(real) : false;
      const renderManagementActions = () => {
        if (!real) return null;
        if (editable) {
          return <>
            <Button
              variant="default"
              size="sm"
              icon={<Pencil size={12} />}
              onClick={() => {
                close();
                openEditEvent(real);
              }}
            >
              {real.occurrenceId ? '编辑整个日程' : '编辑日程'}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              icon={<Trash2 size={12} />}
              onClick={() => {
                close();
                const label = real.occurrenceId ? '删除整个日程' : '删除日程';
                const detail = real.occurrenceId ? `将永久删除「${real.title}」及其所有场次。` : `将永久删除「${real.title}」。`;
                confirm(label, detail, () => deleteEvent(real.id));
              }}
            >
              删除
            </Button>
          </>;
        }
        return <span className={styles.hintText}>仅发起人或日程管理员可修改</span>;
      };
      const renderInvitationScope = () => {
        if (!real) return null;
        if (real.attendeeGrades?.length || real.attendeeUserIds?.length) {
          return <>
            {' · 参与范围：'}
            {[
              ...(real.attendeeGrades ?? []).map((g) => `${g}级`),
              ...(real.attendeeUserIds?.length
                ? [`${real.attendeeUserIds.length} 名指定成员`]
                : []),
            ].join('、')}
          </>;
        }
        return ' · 全员';
      };
      const resolveRenderEventPopover = () => {
        if (real?.allDay) {
          return ' · 全天';
        }
        if (real) {
          return ` · ${real.startTime}–${real.endTime}`;
        }
        return '';
      };
      return (
        <div className={styles.popoverCard}>
          <div className={styles.popoverCardHead}>
            <span className={styles.colorDot} style={{ backgroundColor: color }} />
            <strong className={styles.popoverCardTitle}>{ev.title}</strong>
            <CloseButton size="sm" variant="ghost" onClick={close} />
          </div>
          <div className={styles.popoverCardMeta}>
            <div>
              {real?.startDate}
              {real && real.endDate !== real.startDate ? ` 至 ${real.endDate}` : ''}
              {resolveRenderEventPopover()}
            </div>
            {real?.source === CalendarEventSource.Studio && (
              <div>
                工作室共享日程 · 发起人：{real.creatorName || '团队成员'}
                {renderInvitationScope()}
              </div>
            )}
            {real?.location && <div>地点：{real.location}</div>}
            {real?.description && <div className={styles.popoverCardDesc}>{real.description}</div>}
          </div>
          {real?.occurrenceId && <MeetingOccurrenceCard key={real.occurrenceId} event={real} editable={editable} canManageCalendar={canManageCalendar} close={close} confirm={confirm} />}
          {real?.source === CalendarEventSource.Studio && auth.profile?.subject && (
            <div className={styles.popoverCardActions}>
              {(
                [
                  { value: AttendeeReply.Accepted, label: '接受' },
                  { value: AttendeeReply.Tentative, label: '待定' },
                  { value: AttendeeReply.Declined, label: '谢绝' },
                ] as const
              ).map((opt) => {
                const curStatus =
                  real.attendeeResponses?.[auth.profile!.subject] ??
                  (real.creatorId === auth.profile!.subject ? AttendeeReply.Accepted : AttendeeReply.Tentative);
                return (
                  <Button
                    key={opt.value}
                    variant={curStatus === opt.value ? 'primary' : 'default'}
                    size="sm"
                    onClick={async () => {
                      try {
                        await rsvpStudioEvent(real.id, opt.value);
                        notifyToast({ tone: 'success', title: `已更新参会状态为「${opt.label}」` });
                      } catch (err) {
                        notifyToast({
                          tone: 'error',
                          title: '更新参会状态失败',
                          description: err instanceof Error ? err.message : '请稍后重试',
                        });
                      }
                    }}
                  >
                    {opt.label}
                  </Button>
                );
              })}
            </div>
          )}
          {real && (
            <div className={styles.popoverCardActions}>
              {renderManagementActions()}
            </div>
          )}
        </div>
      );
    }

    if (ev.id.startsWith('tsk:')) {
      const real = taskById.get(ev.id.slice(4));
      return (
        <div className={styles.popoverCard}>
          <div className={styles.popoverCardHead}>
            <span className={styles.colorDot} style={{ backgroundColor: '#10B981' }} />
            <strong className={styles.popoverCardTitle}>{real?.title ?? ev.title}</strong>
            <CloseButton size="sm" variant="ghost" onClick={close} />
          </div>
          <div className={styles.popoverCardMeta}>
            <div>
              截止：{real?.dueDate ?? '无日期'} {real?.dueTime ?? '全天'}
            </div>
            {real?.description && <div className={styles.popoverCardDesc}>{real.description}</div>}
          </div>
          {real && (
            <div className={styles.popoverCardActions}>
              <Button
                variant="primary"
                size="sm"
                icon={<Check size={12} />}
                onClick={() => {
                  void toggleTask(real.id, !real.completed);
                  close();
                }}
              >
                {real.completed ? '标记未完成' : '标记完成'}
              </Button>
              <Button
                variant="default"
                size="sm"
                icon={<Pencil size={12} />}
                onClick={() => {
                  close();
                  openEditTask(real);
                }}
              >
                编辑
              </Button>
              <Button
                size="sm"
                variant="destructive"
                icon={<Trash2 size={12} />}
                onClick={() => {
                  close();
                  confirm('删除待办', `将永久删除「${real.title}」。`, () => deleteTask(real.id));
                }}
              >
                删除
              </Button>
            </div>
          )}
        </div>
      );
    }

    if (ev.id.startsWith('crs:')) {
      const courseId = ev.id.split(':')[1] ?? '';
      const course = courseById.get(courseId);
      return (
        <div className={styles.popoverCard}>
          <div className={styles.popoverCardHead}>
            <span className={styles.colorDot} style={{ backgroundColor: ev.color ?? '#6366F1' }} />
            <strong className={styles.popoverCardTitle}>{ev.title}</strong>
            <CloseButton size="sm" variant="ghost" onClick={close} />
          </div>
          <div className={styles.popoverCardMeta}>
            {ev.description && <div>{ev.description}</div>}
            {ev.location && <div>地点：{ev.location}</div>}
            {ev.attendees?.[0] && <div>教师：{ev.attendees[0]}</div>}
          </div>
          {course && (
            <div className={styles.popoverCardActions}>
              <Button
                variant="default"
                size="sm"
                icon={<Pencil size={12} />}
                onClick={() => {
                  close();
                  openEditCourse(course);
                }}
              >
                编辑课程
              </Button>
              <Button
                variant="default"
                size="sm"
                onClick={() => {
                  close();
                  setViewMode(CalendarViewKey.Schedule);
                }}
              >
                切至节次表
              </Button>
            </div>
          )}
        </div>
      );
    }

    if (ev.id.startsWith('sub:')) {
      const item = subscriptionItemById.get(ev.id.slice(4));
      const sub = item ? subscriptionById.get(item.subscriptionId) : undefined;
      const getSubscriptionTimeLabel = () => {
        if (item?.allDay) {
          return ' · 全天';
        }
        if (item) {
          return ` · ${item.startTime}–${item.endTime}`;
        }
        return '';
      };
      return (
        <div className={styles.popoverCard}>
          <div className={styles.popoverCardHead}>
            <span className={styles.colorDot} style={{ backgroundColor: ev.color ?? '#F59E0B' }} />
            <strong className={styles.popoverCardTitle}>{ev.title}</strong>
            <CloseButton size="sm" variant="ghost" onClick={close} />
          </div>
          <div className={styles.popoverCardMeta}>
            <div>
              {item?.startDate ?? ev.start}
              {item && item.endDate !== item.startDate ? ` 至 ${item.endDate}` : ''}
              {getSubscriptionTimeLabel()}
            </div>
            {sub && <div>来源订阅：{sub.name}</div>}
            {item?.location && <div>地点：{item.location}</div>}
            {item?.description && <div className={styles.popoverCardDesc}>{item.description}</div>}
          </div>
          {sub && (
            <div className={styles.popoverCardActions}>
              <Button
                variant="default"
                size="sm"
                onClick={() => {
                  close();
                  void handleRefreshSubscriptionQuick(sub.id);
                }}
              >
                刷新同步
              </Button>
              <Button
                variant="default"
                size="sm"
                onClick={() => {
                  close();
                  openCategoryDialog({ editingSubscription: sub });
                }}
              >
                管理订阅
              </Button>
            </div>
          )}
        </div>
      );
    }

    return (
      <div className={styles.popoverCard}>
        <div className={styles.popoverCardHead}>
          <span className={styles.colorDot} style={{ backgroundColor: '#F59E0B' }} />
          <strong className={styles.popoverCardTitle}>{ev.title}</strong>
          <CloseButton size="sm" variant="ghost" onClick={close} />
        </div>
        <div className={styles.popoverCardMeta}>
          <div>{ev.start} · 当日自动跳过课表提醒</div>
        </div>
      </div>
    );
  };
  const monthNumber = weekColumns[0]?.month ?? now.getMonth() + 1;
  const totalHeight = slots.length * SLOT_ROW_HEIGHT;
  const scheduleNowLineTop = useMemo(
    () => computeScheduleNowLineTop(slots, nowMinutes, SLOT_ROW_HEIGHT),
    [slots, nowMinutes],
  );
  const isViewingActualWeek =
    activeDetail != null &&
    viewingWeek === Math.max(1, Math.min(activeDetail.schedule.totalWeeks, currentActualWeek));
  const calendarWeekStartsOn = activeDetail?.schedule.weekStartDay === 7 ? 0 : 1;
  const toolbarHeading = useMemo(() => {
    if (workspaceMode === 'schedule' && weekColumns.length > 0) {
      const first = weekColumns[0]!;
      return `${first.dateStr.slice(0, 4)} 年 ${first.month} 月`;
    }
    const parsed = parseLocalDate(selectedDate);
    if (Number.isNaN(parsed.getTime())) return selectedDate;
    if (viewMode === CalendarViewKey.Week) {
      const dates = calendarDates(selectedDate, 'week', calendarWeekStartsOn);
      return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' })
        .formatRange(parseLocalDate(dates[0]!), parseLocalDate(dates[6]!));
    }
    const y = parsed.getFullYear();
    const m = parsed.getMonth() + 1;
    const d = parsed.getDate();
    if (viewMode === 'day') {
      const isoDay = parsed.getDay() === 0 ? 7 : parsed.getDay();
      return `${y} 年 ${m} 月 ${d} 日 · ${getWeekdayName(isoDay)}`;
    }
    return `${y} 年 ${m} 月`;
  }, [workspaceMode, weekColumns, selectedDate, viewMode, calendarWeekStartsOn]);
  const resolveActiveTeachWeekBadge = () => {
    if (workspaceMode === 'schedule') {
      if (activeDetail) {
        return viewingWeek;
      }
      return null;
    }
    return focusTeachWeek;
  };
  const activeTeachWeekBadge = resolveActiveTeachWeekBadge();
  const weekHeaderExtrasMap = useMemo(() => {
    const map = new Map<
      string,
      {
        subs: Array<{ id: string; title: string; color: string; sub?: CalendarSubscription }>;
        evs: CalendarEvent[];
        tsks: CalendarTask[];
      }
    >();
    if (workspaceMode !== 'schedule' || weekColumns.length === 0) return map;

    const q = searchQuery.trim().toLowerCase();
    const matchQuery = (...parts: Array<string | undefined>) =>
      !q || parts.some((p) => (p ?? '').toLowerCase().includes(q));

    for (const col of weekColumns) {
      const coveredHoliday = new Set<string>();
      const subs: Array<{ id: string; title: string; color: string; sub?: CalendarSubscription }> = [];

      for (const item of subscriptionItems) {
        const sub = subscriptionById.get(item.subscriptionId);
        if (!sub || !sub.visible) continue;
        if (!eventCoversDate(item, col.dateStr)) continue;
        if (!matchQuery(item.title, item.location, item.description, sub.name)) continue;
        if (item.badge === 'off') coveredHoliday.add(col.dateStr);
        subs.push({
          id: item.id,
          title: item.title,
          color: item.badge === 'work' ? '#EF4444' : sub.color,
          sub,
        });
      }

      if (
        activeDetail?.schedule.holidays.includes(col.dateStr) &&
        !coveredHoliday.has(col.dateStr) &&
        matchQuery('自定义停课', '休', col.dateStr)
      ) {
        subs.push({
          id: `hol:${col.dateStr}`,
          title: '自定义停课 · 休',
          color: '#F59E0B',
        });
      }

      const evs = calEvents.filter(
        (e) =>
          visibleCatSet.has(e.calendarId) &&
          eventCoversDate(e, col.dateStr) &&
          matchQuery(e.title, e.location, e.description),
      );
      const tsks = showTasksLayer
        ? calTasks.filter((t) => t.dueDate === col.dateStr && matchQuery(t.title, t.description))
        : [];

      if (subs.length > 0 || evs.length > 0 || tsks.length > 0) {
        map.set(col.dateStr, { subs, evs, tsks });
      }
    }
    return map;
  }, [
    workspaceMode,
    weekColumns,
    searchQuery,
    subscriptionItems,
    subscriptionById,
    activeDetail?.schedule.holidays,
    calEvents,
    visibleCatSet,
    showTasksLayer,
    calTasks,
  ]);
  const rightRailToggleBtn = (
    <Button
      variant="default"
      size="sm"
      icon={rightRailOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
      aria-label={rightRailOpen ? '收起右侧联动栏' : '展开右侧联动栏'}
      title={rightRailOpen ? '收起右侧月历与议程' : '展开右侧月历与议程'}
      onClick={toggleRightRail}
    />
  );
  const canStepPrev = workspaceMode !== 'schedule' || viewingWeek > 1;
  const canStepNext =
    workspaceMode !== 'schedule' || !activeDetail || viewingWeek < activeDetail.schedule.totalWeeks;
  return { renderEventPopover, monthNumber, totalHeight, scheduleNowLineTop, isViewingActualWeek, calendarWeekStartsOn: calendarWeekStartsOn as 0 | 1, toolbarHeading, resolveActiveTeachWeekBadge, activeTeachWeekBadge, weekHeaderExtrasMap, rightRailToggleBtn, canStepPrev, canStepNext };
}
