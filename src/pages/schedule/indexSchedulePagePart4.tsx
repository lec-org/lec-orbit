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
import { useSchedulePagePart3 } from './indexSchedulePagePart3';

export function useSchedulePagePart4(prev: ReturnType<typeof useSchedulePagePart1> & ReturnType<typeof useSchedulePagePart2> & ReturnType<typeof useSchedulePagePart3>) {
  const { confirm, dialog, auth, canManageCalendar, config, studioMembers, refreshStudioMembers, updateConfig, scheduleLoaded, scheduleLoadedSubject, schedules, timetables, activeDetail, viewingWeek, importSuccessNotice, loadSchedules, setViewingWeek, jumpToCurrentWeek, dismissImportSuccessNotice, selectSchedule, createSchedule, updateSchedule, deleteSchedule, clearCourses, upsertCourse, deleteCourses, saveTimetable, calendarLoaded, calendarLoadedSubject, categories, localEvents, studioEvents, studioSyncing, calTasks, subscriptions, subscriptionItems, syncingSubscriptionIds, viewMode, selectedDate, rightRailOpen, searchQuery, showCoursesLayer, showTasksLayer, loadCalendar, syncStudioEvents, setViewMode, setSelectedDate, stepSelectedDate, stepSelectedMonth, jumpToToday, toggleRightRail, setSearchQuery, setShowCoursesLayer, setShowTasksLayer, saveCategory, setCategoryVisible, deleteCategory, upsertEvent, rsvpStudioEvent, deleteEvent, upsertTask, toggleTask, deleteTask, pendingCreateDraft, consumePendingCreateDraft, saveSubscription, refreshSubscription, setSubscriptionVisible, deleteSubscription, importIcsFile, calSubView, setCalSubView, workspaceMode, quickPanelOpen, setQuickPanelOpen, importDialogOpen, setImportDialogOpen, courseEditorOpen, setCourseEditorOpen, editingCourse, setEditingCourse, initialSlot, setInitialSlot, courseListOpen, setCourseListOpen, timetableDialogOpen, setTimetableDialogOpen, settingsDialogOpen, setSettingsDialogOpen, scheduleListOpen, setScheduleListOpen, shareDialogOpen, setShareDialogOpen, itemDialogOpen, setItemDialogOpen, itemDraft, setItemDraft, categoryDialogOpen, setCategoryDialogOpen, categoryDraft, setCategoryDraft, nowMinutes, setNowMinutes, now, todayStr, focusTeachWeek, handleSelectDateSynced, handleJumpTodaySynced, handleStepPeriod, calEvents, eventById, taskById, courseById, categoryColorMap, visibleCatSet, subscriptionById, subscriptionItemById, holidayOffDateSet, holidayWorkDateSet, unifiedEvents, currentActualWeek, weekColumns, slots, meetingsByDay, holidaySet, isDarkTheme, openNewCourse, openEditCourse, openCreateItem, openCategoryDialog, handleDeleteCategoryQuick, handleRefreshSubscriptionQuick, handleDeleteSubscriptionQuick, canManageEvent, openEditEvent, handleRefreshStudioQuick, openEditTask, handleSlotClick, handleQuickAddTask, handleToggleCompact, handleToggleReminder, handleToggleTheme, createMenuItems, renderEventPopover, monthNumber, totalHeight, scheduleNowLineTop, isViewingActualWeek, calendarWeekStartsOn, toolbarHeading, resolveActiveTeachWeekBadge, activeTeachWeekBadge, weekHeaderExtrasMap, rightRailToggleBtn, canStepPrev, canStepNext } = prev;
  const resolveSchedulePage = () => {
    if (workspaceMode === 'calendar') {
      return <div className={styles.scheduleCalendarHost}>
        <OrbitScheduleCalendar
          externalToolbar
          nowMinutes={nowMinutes}
          events={unifiedEvents}
          view={calSubView}
          onViewChange={(next) => {
            setCalSubView(next);
            setViewMode(next);
          }}
          date={selectedDate}
          onDateChange={handleSelectDateSynced}
          today={todayStr}
          weekStartsOn={calendarWeekStartsOn}
          maxEventsPerDay={Number.POSITIVE_INFINITY}
          onSlotClick={handleSlotClick}
          renderEventPopover={renderEventPopover}
        />
      </div>;
    }
    if (!activeDetail) {
      return <div className={styles.emptyState}>
        <Empty
          title="导入西南石油大学课表"
          description="登录西南石油大学统一身份认证即可一键导入本学期课程、成都校区作息与开学日期，并与日程、待办任务统一呈现。"
        >
          <div className={styles.emptyActions}>
            <Button
              variant="primary"
              icon={<Download size={15} />}
              onClick={() => setImportDialogOpen(true)}
            >
              一键导入西柚课表
            </Button>
            <Button
              variant="default"
              icon={<Plus size={15} />}
              onClick={() => openNewCourse()}
            >
              手动新建课表
            </Button>
          </div>
        </Empty>
      </div>;
    }
    return <>
      <div className={styles.dayHeaderRow}>
        <div className={styles.monthCell}>
          <span>{monthNumber}</span>
          <span>月</span>
        </div>
        {weekColumns.map((col) => {
          const isOffDay = holidayOffDateSet.has(col.dateStr);
          const isWorkDay = holidayWorkDateSet.has(col.dateStr);
          const isSelected = col.dateStr === selectedDate;
          const extras = weekHeaderExtrasMap.get(col.dateStr);
          return (
            <div
              key={col.dateStr}
              role="button"
              tabIndex={0}
              className={`${styles.dayHeaderCell} ${styles.dayHeaderClickable} ${
                            col.isToday ? styles.dayHeaderToday : ''
                } ${isSelected && !col.isToday ? styles.dayHeaderSelected : ''}`}
              onClick={() => setSelectedDate(col.dateStr)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSelectedDate(col.dateStr);
                }
              }}
            >
              <span className={styles.dayHeaderLabel}>
                {col.label}
                {isOffDay && <span className={styles.holidayDot}> 休</span>}
                {!isOffDay && isWorkDay && (
                  <span className={styles.workdayDot}> 班</span>
                )}
              </span>
              <span className={styles.dayHeaderDate}>{col.dayOfMonth}</span>

              {extras && (
                <div className={styles.scheduleHeaderPills}>
                  {extras.subs.map((entry) => (
                    <Button variant="ghost" size="sm"
                      key={entry.id}
                      type="button"
                      className={styles.scheduleHeaderPill}
                      style={
                        { '--pill-color': entry.color } as React.CSSProperties
                      }
                      title={entry.title}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedDate(col.dateStr);
                        if (entry.sub) {
                          openCategoryDialog({ editingSubscription: entry.sub });
                        }
                      }}
                    >
                      <span>{entry.title}</span>
                    </Button>
                  ))}

                  {extras.evs.map((ev) => {
                    const color = categoryColorMap.get(ev.calendarId) ?? '#2563EB';
                    return (
                      <Button variant="ghost" size="sm"
                        key={ev.id}
                        type="button"
                        className={styles.scheduleHeaderPill}
                        style={{ '--pill-color': color } as React.CSSProperties}
                        title={`${ev.allDay ? '全天' : ev.startTime} ${ev.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedDate(col.dateStr);
                          openEditEvent(ev);
                        }}
                      >
                        <span>
                          {ev.allDay ? '' : `${ev.startTime} `}
                          {ev.title}
                        </span>
                      </Button>
                    );
                  })}

                  {extras.tsks.map((t) => (
                    <div
                      key={t.id}
                      className={`${styles.monthLineItem} ${
                                    t.completed ? styles.monthItemDone : ''
                        }`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedDate(col.dateStr);
                        openEditTask(t);
                      }}
                    >
                      <Button variant="ghost" size="sm"
                        type="button"
                        className={`${styles.miniTaskCheck} ${
                                      t.completed ? styles.miniTaskCheckDone : ''
                          }`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void toggleTask(t.id, !t.completed);
                        }}
                      >
                        {t.completed && <Check size={9} strokeWidth={3} />}
                      </Button>
                      <span className={styles.monthItemText}>{t.title}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className={styles.gridScroll}>
        <div
          className={`${styles.gridBody} ${
                        activeDetail.schedule.compactMode ? styles.compactGrid : ''
            }`}
          style={{ minHeight: totalHeight }}
        >
          <div className={styles.timeAxisCol}>
            {slots.map((slot) => (
              <div
                key={slot.section}
                className={styles.timeSlotCell}
                style={{ height: SLOT_ROW_HEIGHT }}
              >
                <span className={styles.sectionNumber}>{slot.section}</span>
                {!activeDetail.schedule.compactMode && (
                  <>
                    <span className={styles.sectionClock}>{slot.startTime}</span>
                    <span className={styles.sectionClock}>{slot.endTime}</span>
                  </>
                )}
              </div>
            ))}
          </div>

          {weekColumns.map((col) => {
            const dayItems = meetingsByDay.get(col.dayOfWeek) ?? [];
            const courseOverlapMap = layoutOverlappingIntervals(
              dayItems.map(({ meeting }) => ({
                id: meeting.id,
                start: meeting.startSection,
                end: Math.max(meeting.startSection + 1, meeting.endSection + 1),
              })),
            );
            return (
              <div
                key={col.dateStr}
                className={`${styles.dayCol} ${col.isToday ? styles.dayColToday : ''}`}
                style={{ height: totalHeight }}
              >
                {slots.map((slot) => (
                  <div
                    key={slot.section}
                    className={styles.gridRowCell}
                    style={{ height: SLOT_ROW_HEIGHT }}
                    onClick={() => setSelectedDate(col.dateStr)}
                    onDoubleClick={() =>
                      openNewCourse({
                        dayOfWeek: col.dayOfWeek,
                        section: slot.section,
                      })
                    }
                    title="单击选中当日议程，双击此格添加课程"
                  />
                ))}

                {dayItems.map(({ course, meeting }) => {
                  const startIdx = Math.max(0, meeting.startSection - 1);
                  const span = Math.max(
                    1,
                    Math.min(slots.length, meeting.endSection) -
                    meeting.startSection +
                    1,
                  );
                  const top = startIdx * SLOT_ROW_HEIGHT + 3;
                  const height = span * SLOT_ROW_HEIGHT - 6;
                  const box = courseOverlapMap.get(meeting.id);
                  const leftPct = box?.leftPercent ?? 0;
                  const widthPct = box?.widthPercent ?? 100;
                  return (
                    <Button variant="ghost" size="sm"
                      key={meeting.id}
                      type="button"
                      className={styles.courseCard}
                      style={{
                        top,
                        height,
                        left: `calc(${leftPct}% + 3px)`,
                        width: `calc(${widthPct}% - 6px)`,
                        zIndex: box?.zIndex ?? 2,
                        background: `linear-gradient(160deg, ${course.color}ee, ${course.color}cc)`,
                      }}
                      onClick={() => {
                        setSelectedDate(col.dateStr);
                        openEditCourse(course);
                      }}
                    >
                      <span className={styles.courseCardName}>{course.name}</span>
                      {meeting.location && (
                        <span className={styles.courseCardMeta}>
                          @{meeting.location}
                        </span>
                      )}
                      {!activeDetail.schedule.compactMode &&
                        meeting.teacher &&
                        span >= 2 && (
                          <span className={styles.courseCardTeacher}>
                            {meeting.teacher}
                          </span>
                        )}
                    </Button>
                  );
                })}

                {col.isToday && scheduleNowLineTop !== null && (
                  <div
                    className={styles.scheduleNowLine}
                    style={{ top: scheduleNowLineTop }}
                    aria-hidden="true"
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    </>;
  };
  return { resolveSchedulePage };
}
