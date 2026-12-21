import { isStudioCaptain } from '@shared/permissions';
import { CalendarItemKind, CalendarSubscriptionSource } from '../../shared/business-enums';
import { CalendarEventSource } from '@shared/business-enums';
import { CalendarRecurrenceType, AttendeeReply, BusyBlockKind } from '../../shared/calendar-enums';
import { MeetingSettingsFields, meetingFormValues } from './MeetingSettingsFields';
import { Field, FieldLabel } from '@lec-space/ui/field';
import { useScheduleConfirmation } from './useScheduleConfirmation';
/**
 * 统一日历业务弹窗集合：
 * 1. EventTaskEditorDialog（创建 / 编辑日程或待办任务，支持顶部一键切换类型）
 * 2. CategoryEditorDialog（新建自定义日历分组）
 * 3. DayDetailDialog（月视图点击某日「+N 项」或「N 节课」弹出当日完整时间线）
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react';
import { Avatar } from '@lec-space/ui/avatar';
import { Button } from '@lec-space/ui/plain-button';
import { Checkbox } from '@lec-space/ui/plain-checkbox';
import { OrbitColorSwatchPicker, OrbitModalDialog } from '@/components/ui';
import { DatePicker } from '@lec-space/ui/date-picker';
import { Input, Textarea } from '@lec-space/ui/input';
import { Callout } from '@lec-space/ui/callout';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Select } from '@lec-space/ui/plain-select';
import { Switch } from '@lec-space/ui/plain-switch';
import { Tag } from '@lec-space/ui/tag';
import { TimeInput } from '@lec-space/ui/time-input';
import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Clock3,
  Download,
  Eye,
  EyeOff,
  Globe,
  MapPin,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import {
  CALENDAR_COLOR_PALETTE,
  DEFAULT_PERSONAL_CALENDAR_ID,
  DEFAULT_STUDIO_CALENDAR_ID,
  eventCoversDate,
  expandCoursesForDate,
  type CalendarCategory,
  type CalendarEvent,
  type CalendarSubscription,
  type CalendarTask,
  type CalendarTaskPriority,
  type ExpandedCourseOccurrence,
  type ImportIcsFileInput,
  type ImportIcsFileResult,
  type SaveCalendarCategoryInput,
  type SaveCalendarSubscriptionInput,
  type UpsertCalendarEventInput,
  type UpsertCalendarTaskInput,
} from '@shared/calendar';
import { sliceFreeBusyEventForDate } from '@shared/freeBusy';
import type { StudioMemberCard } from '@shared/ipc';
import type { ScheduleCourseWithMeetings, ScheduleDetail } from '@shared/schedule';
import {
  orbitServerApi,
  type FreeBusyBlockDTO,
  type MemberFreeBusyTimelineDTO,
} from '@/services/orbitServerApi';
import {
  AttendeeTimelinePanel,
  findCommonFreeSlots,
  hasConflictInRange,
  parseHmToMinutes,
} from './AttendeeTimelinePanel';
import styles from './Schedule.module.css';
import { REMINDER_OPTIONS, validateStudioMeetingSettings, buildStudioMeetingSettingsPayload } from './calendarMeetingSettings';
export { validateStudioMeetingSettings, buildStudioMeetingSettingsPayload } from './calendarMeetingSettings';

import { useEventTaskEditorDialogPart1 } from './dialogs/event-task-editor/useEventTaskEditorForm';
import { useEventTaskEditorDialogPart2 } from './dialogs/event-task-editor/useEventTaskEditorSubmit';
import { useEventTaskEditorDialogPart3 } from './dialogs/event-task-editor/EventTaskEditorForm';
import { useEventTaskEditorDialogPart4 } from './dialogs/event-task-editor/EventTaskEditorFooter';
import type { EventTaskEditorDialogProps } from './calendarDialogsShared';
export type { ItemEditorDraft, EditorCurrentUser } from './calendarDialogsShared';

export function EventTaskEditorDialog({
  open,
  onOpenChange,
  draft,
  categories,
  canManageCalendar = false,
  studioMembers = [],
  currentUser = null,
  activeScheduleDetail = null,
  localEvents = [],
  studioEvents = [],
  onSaveEvent,
  onDeleteEvent,
  onSaveTask,
  onDeleteTask,
  onSwitchToAddCourse,
}: EventTaskEditorDialogProps): JSX.Element {
  const part1 = useEventTaskEditorDialogPart1({ open, onOpenChange, draft, categories, canManageCalendar, studioMembers, currentUser, activeScheduleDetail, localEvents, studioEvents, onSaveEvent, onDeleteEvent, onSaveTask, onDeleteTask, onSwitchToAddCourse });
  const part2 = useEventTaskEditorDialogPart2(part1);
  const part3 = useEventTaskEditorDialogPart3({ ...part1, ...part2 });
  const part4 = useEventTaskEditorDialogPart4({ ...part1, ...part2, ...part3 });
  const { confirm, dialog, isEditing, kind, setKind, meetingSettings, setMeetingSettings, evTitle, setEvTitle, evCalendarId, setEvCalendarId, evAllDay, setEvAllDay, evStartDate, setEvStartDate, evEndDate, setEvEndDate, evStartTime, setEvStartTime, evEndTime, setEvEndTime, evLocation, setEvLocation, evReminder, setEvReminder, evDesc, setEvDesc, selectedGrades, setSelectedGrades, selectedUserIds, setSelectedUserIds, hiddenUserIds, setHiddenUserIds, expandedGrades, setExpandedGrades, memberSearch, setMemberSearch, memberSearchOpen, setMemberSearchOpen, timelineExpanded, setTimelineExpanded, freeBusyLoading, setFreeBusyLoading, freeBusyMembers, setFreeBusyMembers, freeBusyFallback, setFreeBusyFallback, freeBusyReloadTick, setFreeBusyReloadTick, tskTitle, setTskTitle, tskDueDate, setTskDueDate, tskDueTime, setTskDueTime, tskPriority, setTskPriority, tskCompleted, setTskCompleted, tskReminder, setTskReminder, tskDesc, setTskDesc, error, setError, saving, setSaving, deleting, setDeleting, normalizedMembers, memberById, gradeGroups, categoriesRef, resolvedAttendeeIds, showTimelineSplit, searchCandidates, buildLocalFallbackTimelines, buildLocalFallbackTimelinesRef, apiQueryUserIds, visibleTimelineMembers, conflictAnalysis, toggleGrade, selectAllActiveMembers, addIndividualUser, removeIndividualUser, toggleHideUser, toggleHideGrade, categoryOptions, handleSubmit, selectedGradeMemberSet, standaloneUsers, resolveFormContent, formContent, resolveFooterNode, footerNode, resolveOrbitModalDialogTitle } = { ...part1, ...part2, ...part3, ...part4 };
  return (
    <OrbitModalDialog
      open={open}
      onOpenChange={onOpenChange}
      transitionKey={showTimelineSplit ? 'timeline' : kind}
      size={showTimelineSplit ? 'lg' : 'md'}
      className={showTimelineSplit ? styles.eventDialogWide : undefined}
      title={
        resolveOrbitModalDialogTitle()
      }
      description={showTimelineSplit ? '点击右侧时间轴上的空白处，可调整日程时间。' : undefined}
      footer={footerNode}
    >
      <div className={showTimelineSplit ? styles.eventSplitLayout : styles.eventSingleLayout}>
        <div className={showTimelineSplit ? styles.eventSplitLeft : styles.dialogBody}>{formContent}</div>
        {showTimelineSplit && (
          <div className={styles.eventSplitRight} data-dialog-view="secondary">
            <AttendeeTimelinePanel
              date={evStartDate}
              onDateChange={(nextDate) => {
                setEvStartDate(nextDate);
                if (!evEndDate || evEndDate < nextDate || evEndDate === evStartDate) {
                  setEvEndDate(nextDate);
                }
              }}
              allDay={evAllDay}
              startTime={evStartTime}
              endTime={evEndTime}
              onSelectTimeRange={(s, e) => {
                setEvAllDay(false);
                setEvStartTime(s);
                setEvEndTime(e);
              }}
              members={visibleTimelineMembers}
              loading={freeBusyLoading}
              fallbackNotice={freeBusyFallback}
              onRefresh={() => setFreeBusyReloadTick((t) => t + 1)}
              onHideMember={toggleHideUser}
            />
          </div>
        )}
      </div>
      {dialog}
    </OrbitModalDialog>
  );
}

// ── 2. 添加自定义日历分组弹窗 ──────────────────────────────────────────────

// ── 2. 统一「添加 / 编辑日历」弹窗（本地日历 / URL 订阅 / 导入 .ics） ────

export type { CalendarManageTab, CategoryEditorDraft } from './calendarCategoryDialog';
export { CategoryEditorDialog } from './calendarCategoryDialog';

interface DayDetailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dateStr: string;
  weekLabel?: string;
  courses: ExpandedCourseOccurrence[];
  events: CalendarEvent[];
  tasks: CalendarTask[];
  categoryColorMap: Map<string, string>;
  onEditCourse: (course: ScheduleCourseWithMeetings) => void;
  onEditEvent: (ev: CalendarEvent) => void;
  onEditTask: (task: CalendarTask) => void;
  onToggleTask: (taskId: string, completed: boolean) => void;
  onQuickCreate: (kind: `${CalendarItemKind}`, dateStr: string) => void;
}

export function DayDetailDialog({
  open,
  onOpenChange,
  dateStr,
  weekLabel,
  courses,
  events,
  tasks,
  categoryColorMap,
  onEditCourse,
  onEditEvent,
  onEditTask,
  onToggleTask,
  onQuickCreate,
}: DayDetailDialogProps): JSX.Element {
  return (
    <OrbitModalDialog
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title={`${dateStr}${weekLabel ? ` · ${weekLabel}` : ''}`}
    >
      <div className={styles.dialogContainer}>
        <div className={styles.dialogBody}>
          {courses.length > 0 && (
            <div className={styles.field}>
              <span className={styles.fieldLabel}>课程安排 ({courses.length})</span>
              <div className={styles.previewList} style={{ maxHeight: 'none' }}>
                {courses.map((item) => (
                  <div
                    key={`${item.meeting.id}-${item.dateStr}`}
                    className={styles.courseDirItem}
                    onClick={() => {
                      onOpenChange(false);
                      onEditCourse(item.course);
                   }}
                  >
                    <div className={styles.previewItemLeft}>
                      <span
                        className={styles.colorDot}
                        style={{ backgroundColor: item.course.color }}
                      />
                      <div style={{ minWidth: 0 }}>
                        <div className={styles.previewItemTitle}>{item.course.name}</div>
                        <div className={styles.previewItemSub}>
                          <Clock3 size={11} style={{ verticalAlign: -1 }} /> {item.startTime}–
                          {item.endTime}（第 {item.meeting.startSection}-{item.meeting.endSection} 节）
                          {item.meeting.location ? ` · ${item.meeting.location}` : ''}
                        </div>
                      </div>
                    </div>
                    <Tag tone="brand">课程</Tag>
                  </div>
                ))}
              </div>
            </div>
          )}

          {events.length > 0 && (
            <div className={styles.field}>
              <span className={styles.fieldLabel}>日程 ({events.length})</span>
              <div className={styles.previewList} style={{ maxHeight: 'none' }}>
                {events.map((ev) => {
                  const color = categoryColorMap.get(ev.calendarId) ?? '#2563EB';
                  return (
                    <div
                      key={ev.id}
                      className={styles.courseDirItem}
                      onClick={() => {
                        onOpenChange(false);
                        onEditEvent(ev);
                     }}
                    >
                      <div className={styles.previewItemLeft}>
                        <span className={styles.colorDot} style={{ backgroundColor: color }} />
                        <div style={{ minWidth: 0 }}>
                          <div className={styles.previewItemTitle}>{ev.title}</div>
                          <div className={styles.previewItemSub}>
                            {ev.allDay ? '全天' : `${ev.startTime}–${ev.endTime}`}
                            {ev.location ? (
                              <>
                                {' '}
                                · <MapPin size={11} style={{ verticalAlign: -1 }} /> {ev.location}
                              </>
                            ) : null}
                          </div>
                        </div>
                      </div>
                      <Tag tone="neutral">日程</Tag>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {tasks.length > 0 && (
            <div className={styles.field}>
              <span className={styles.fieldLabel}>任务 ({tasks.length})</span>
              <div className={styles.previewList} style={{ maxHeight: 'none' }}>
                {tasks.map((task) => (
                  <div
                    key={task.id}
                    className={styles.courseDirItem}
                    onClick={() => {
                      onOpenChange(false);
                      onEditTask(task);
                   }}
                  >
                    <div className={styles.previewItemLeft}>
                      <span onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          checked={task.completed}
                          onCheckedChange={state => onToggleTask(task.id, state === true)}
                        />
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div
                          className={styles.previewItemTitle}
                          style={
                            task.completed
                              ? { textDecoration: 'line-through', opacity: 0.55 }
                              : undefined
                          }
                        >
                          {task.title}
                        </div>
                        <div className={styles.previewItemSub}>
                          {task.dueTime ? `截止 ${task.dueTime}` : '全天待办'}
                        </div>
                      </div>
                    </div>
                    <Tag tone={task.priority === 'high' ? 'warning' : 'success'}>
                      {task.priority === 'high' ? '高优先' : '任务'}
                    </Tag>
                  </div>
                ))}
              </div>
            </div>
          )}

          {courses.length === 0 && events.length === 0 && tasks.length === 0 && (
            <Callout tone="info">
              <CalendarDays size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
              当天暂无安排。
            </Callout>
          )}
        </div>

        <div className={styles.dialogFooter}>
          <div className={styles.dialogFooterRight}>
            <Button
              variant="default"
              size="sm"
              icon={<Plus size={13} />}
              onClick={() => {
                onOpenChange(false);
                onQuickCreate(CalendarItemKind.Task, dateStr);
              }}
            >
              添加任务
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={<Plus size={13} />}
              onClick={() => {
                onOpenChange(false);
                onQuickCreate(CalendarItemKind.Event, dateStr);
              }}
            >
              新建日程
            </Button>
          </div>
        </div>
      </div>
    </OrbitModalDialog>
  );
}
