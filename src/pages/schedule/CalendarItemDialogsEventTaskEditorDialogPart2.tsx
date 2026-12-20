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

export function useEventTaskEditorDialogPart2(prev: ReturnType<typeof useEventTaskEditorDialogPart1>) {
  const { open, onOpenChange, draft, categories, canManageCalendar, studioMembers, currentUser, activeScheduleDetail, localEvents, studioEvents, onSaveEvent, onDeleteEvent, onSaveTask, onDeleteTask, onSwitchToAddCourse, confirm, dialog, isEditing, kind, setKind, meetingSettings, setMeetingSettings, evTitle, setEvTitle, evCalendarId, setEvCalendarId, evAllDay, setEvAllDay, evStartDate, setEvStartDate, evEndDate, setEvEndDate, evStartTime, setEvStartTime, evEndTime, setEvEndTime, evLocation, setEvLocation, evReminder, setEvReminder, evDesc, setEvDesc, selectedGrades, setSelectedGrades, selectedUserIds, setSelectedUserIds, hiddenUserIds, setHiddenUserIds, expandedGrades, setExpandedGrades, memberSearch, setMemberSearch, memberSearchOpen, setMemberSearchOpen, timelineExpanded, setTimelineExpanded, freeBusyLoading, setFreeBusyLoading, freeBusyMembers, setFreeBusyMembers, freeBusyFallback, setFreeBusyFallback, freeBusyReloadTick, setFreeBusyReloadTick, tskTitle, setTskTitle, tskDueDate, setTskDueDate, tskDueTime, setTskDueTime, tskPriority, setTskPriority, tskCompleted, setTskCompleted, tskReminder, setTskReminder, tskDesc, setTskDesc, error, setError, saving, setSaving, deleting, setDeleting, normalizedMembers, memberById, gradeGroups, categoriesRef, resolvedAttendeeIds, showTimelineSplit, searchCandidates, buildLocalFallbackTimelines, buildLocalFallbackTimelinesRef, apiQueryUserIds, visibleTimelineMembers, conflictAnalysis, toggleGrade, selectAllActiveMembers, addIndividualUser, removeIndividualUser, toggleHideUser, toggleHideGrade, categoryOptions } = prev;
  const handleSubmit = async () => {
    if (saving) return;
    setError(null);
    if (kind === CalendarItemKind.Event) {
      if (!evTitle.trim()) {
        setError('请输入日程标题');
        return;
      }
      if (!evStartDate) {
        setError('请选择开始日期');
        return;
      }
      const safeEndDate = evEndDate && evEndDate >= evStartDate ? evEndDate : evStartDate;
      if (!evAllDay && safeEndDate === evStartDate && evEndTime <= evStartTime) {
        setError('同一天的结束时间必须晚于开始时间');
        return;
      }
      const isStudioTarget = evCalendarId === DEFAULT_STUDIO_CALENDAR_ID;
      const meetingError = validateStudioMeetingSettings({
        isStudioTarget,
        canManageCalendar,
        startDate: evStartDate,
        meetingSettings,
      });
      if (meetingError) {
        setError(meetingError);
        return;
      }
      setSaving(true);
      try {
        const studioSettings = buildStudioMeetingSettingsPayload({
          isStudioTarget,
          canManageCalendar,
          meetingSettings,
          previouslyAutoDocEnabled: Boolean(draft?.editingEvent?.autoDocEnabled),
          attendeeUserIds: selectedUserIds,
          attendeeGrades: selectedGrades,
        });
        await onSaveEvent({
          id: draft?.editingEvent?.id,
          calendarId: evCalendarId,
          title: evTitle.trim(),
          description: evDesc.trim(),
          location: evLocation.trim(),
          allDay: evAllDay,
          startDate: evStartDate,
          endDate: safeEndDate,
          startTime: evStartTime,
          endTime: evEndTime,
          reminderMinutes: evReminder === 'none' ? null : Number(evReminder),
          ...studioSettings,
        });
        onOpenChange(false);
      } catch (err) {
        setError(err instanceof Error ? err.message : '保存日程失败');
      } finally {
        setSaving(false);
      }
      return;
    }

    if (!tskTitle.trim()) {
      setError('请输入任务标题');
      return;
    }
    setSaving(true);
    try {
      await onSaveTask({
        id: draft?.editingTask?.id,
        title: tskTitle.trim(),
        description: tskDesc.trim(),
        dueDate: tskDueDate.trim() || null,
        dueTime: tskDueTime.trim() || null,
        priority: tskPriority,
        completed: tskCompleted,
        reminderMinutes: tskReminder === 'none' ? null : Number(tskReminder),
      });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存任务失败');
    } finally {
      setSaving(false);
    }
  };
  const selectedGradeMemberSet = useMemo(() => {
    const s = new Set<string>();
    for (const g of selectedGrades) {
      const grp = gradeGroups.find((item) => item.grade === g);
      grp?.members.forEach((m) => s.add(m.userId));
    }
    return s;
  }, [selectedGrades, gradeGroups]);
  const standaloneUsers = useMemo(
    () =>
      selectedUserIds
        .filter((id) => id === currentUser?.userId || !selectedGradeMemberSet.has(id))
        .map((id) => memberById.get(id))
        .filter((m): m is NonNullable<typeof m> => Boolean(m)),
    [selectedUserIds, currentUser?.userId, selectedGradeMemberSet, memberById],
  );
  return { handleSubmit, selectedGradeMemberSet, standaloneUsers };
}
