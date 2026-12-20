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

// ── 1. 统一创建 / 编辑「日程 / 任务」弹窗 ──────────────────────────────────

export interface ItemEditorDraft {
  kind: `${CalendarItemKind}`;
  editingEvent?: CalendarEvent | null;
  editingTask?: CalendarTask | null;
  defaultDate: string;
  /** 全天区或月格创建时预选全天，普通新建保留时间输入。 */
  defaultAllDay?: boolean;
  defaultStartTime?: string;
  defaultEndTime?: string;
  /** 新建日程时预选的日历分组 ID */
  defaultCalendarId?: string;
  /** 新建日程时预选的参与人 userId 列表（如从成员名片点击「约 Ta 日程」） */
  defaultAttendeeUserIds?: string[];
}

export interface EditorCurrentUser {
  userId: string;
  displayName: string;
  avatar: string;
}

interface EventTaskEditorDialogProps {
  canManageCalendar?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: ItemEditorDraft | null;
  categories: CalendarCategory[];
  studioMembers?: StudioMemberCard[];
  currentUser?: EditorCurrentUser | null;
  activeScheduleDetail?: ScheduleDetail | null;
  localEvents?: CalendarEvent[];
  studioEvents?: CalendarEvent[];
  onSaveEvent: (input: UpsertCalendarEventInput) => Promise<unknown>;
  onDeleteEvent: (eventId: string) => Promise<void>;
  onSaveTask: (input: UpsertCalendarTaskInput) => Promise<unknown>;
  onDeleteTask: (taskId: string) => Promise<void>;
  onSwitchToAddCourse?: () => void;
}

const REMINDER_OPTIONS = [
  { value: 'none', label: '不提醒' },
  { value: '0', label: '准时提醒' },
  { value: '5', label: '提前 5 分钟' },
  { value: '10', label: '提前 10 分钟' },
  { value: '15', label: '提前 15 分钟' },
  { value: '30', label: '提前 30 分钟' },
  { value: '60', label: '提前 1 小时' },
];

const SAFE_DOC_PATH_PART_RE = /^[^/\\\u0000-\u001f]+$/u;

type MeetingSettingsFormState = ReturnType<typeof meetingFormValues>;

/** 校验工作室日程重复周期与会议云文档配置字段，拦截空值、非法路径分隔符与倒挂截止日。 */
export function validateStudioMeetingSettings(params: {
  isStudioTarget: boolean;
  canManageCalendar: boolean;
  startDate: string;
  meetingSettings: MeetingSettingsFormState;
}): string | null {
  if (!params.isStudioTarget) return null;
  const { meetingSettings, startDate, canManageCalendar } = params;
  if (
    meetingSettings.recurrenceType !== CalendarRecurrenceType.NONE &&
    meetingSettings.recurrenceUntilDate &&
    meetingSettings.recurrenceUntilDate < startDate
  ) {
    return '重复截止日期不能早于首次日程日期';
  }
  if (!canManageCalendar || !meetingSettings.autoDocEnabled) {
    return null;
  }
  const rootFolder = meetingSettings.autoDocRootFolder.trim();
  if (!rootFolder) {
    return '请输入云文档根目录';
  }
  if (!SAFE_DOC_PATH_PART_RE.test(rootFolder)) {
    return '云文档根目录不能包含 /、\\ 或控制字符';
  }
  const titlePrefix = meetingSettings.autoDocTitlePrefix.trim();
  if (!titlePrefix) {
    return '请输入云文档标题前缀';
  }
  if (!SAFE_DOC_PATH_PART_RE.test(titlePrefix)) {
    return '云文档标题前缀不能包含 /、\\ 或控制字符';
  }
  return null;
}

/**
 * 构造提交给工作室日程接口的周期与自动文档字段：
 * - 仅在日程管理员开启 autoDocEnabled 时提交完整 autoDoc* 字段；
 * - 关闭状态不提交隐藏的根目录/标题前缀，仅当编辑原已开启的日程并关闭时显式提交 autoDocEnabled: false。
 */
export function buildStudioMeetingSettingsPayload(params: {
  isStudioTarget: boolean;
  canManageCalendar: boolean;
  meetingSettings: MeetingSettingsFormState;
  previouslyAutoDocEnabled: boolean;
  attendeeUserIds: string[];
  attendeeGrades: number[];
}): Partial<UpsertCalendarEventInput> {
  if (!params.isStudioTarget) return {};
  const { meetingSettings, canManageCalendar, previouslyAutoDocEnabled, attendeeUserIds, attendeeGrades } = params;
  const base: Partial<UpsertCalendarEventInput> = {
    recurrenceType: meetingSettings.recurrenceType,
    recurrenceUntilDate:
      meetingSettings.recurrenceType === CalendarRecurrenceType.NONE
        ? null
        : meetingSettings.recurrenceUntilDate,
    attendeeUserIds,
    attendeeGrades,
  };
  if (!canManageCalendar) {
    return base;
  }
  if (meetingSettings.autoDocEnabled) {
    return {
      ...base,
      autoDocEnabled: true,
      autoDocCreateWeekday: meetingSettings.autoDocCreateWeekday,
      autoDocCreateTime: meetingSettings.autoDocCreateTime,
      autoDocRootFolder: meetingSettings.autoDocRootFolder.trim(),
      autoDocTitlePrefix: meetingSettings.autoDocTitlePrefix.trim(),
    };
  }
  if (previouslyAutoDocEnabled) {
    return {
      ...base,
      autoDocEnabled: false,
    };
  }
  return base;
}

import { useEventTaskEditorDialogPart1 } from './CalendarItemDialogsEventTaskEditorDialogPart1';
import { useEventTaskEditorDialogPart2 } from './CalendarItemDialogsEventTaskEditorDialogPart2';
import { useEventTaskEditorDialogPart3 } from './CalendarItemDialogsEventTaskEditorDialogPart3';
import { useEventTaskEditorDialogPart4 } from './CalendarItemDialogsEventTaskEditorDialogPart4';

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
      description={
        showTimelineSplit
          ? '按年级或单独挑选参与人，右侧实时对比大家的课表与日程，点击空闲时间格即可快速排期。'
          : '统一管理个人日程、工作室会议、全天事件与带截止时间的待办任务。'
      }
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
      description={`共 ${courses.length} 节课程 · ${events.length} 条日程 · ${tasks.length} 项任务`}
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
              这一天暂时没有安排，可以在下方快捷新建日程或任务。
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
