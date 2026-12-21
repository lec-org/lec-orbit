import { isStudioCaptain } from '@shared/permissions';
import { CalendarItemKind, CalendarSubscriptionSource } from '../../../../shared/business-enums';
import { CalendarEventSource } from '@shared/business-enums';
import { CalendarRecurrenceType, AttendeeReply, BusyBlockKind } from '../../../../shared/calendar-enums';
import { MeetingSettingsFields, meetingFormValues } from '../../MeetingSettingsFields';
import { Field, FieldLabel } from '@lec-space/ui/field';
import { useScheduleConfirmation } from '../../useScheduleConfirmation';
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
} from '../../AttendeeTimelinePanel';
import styles from '../../Schedule.module.css';
import { REMINDER_OPTIONS, validateStudioMeetingSettings, buildStudioMeetingSettingsPayload } from '../../calendarMeetingSettings';

import { useEventTaskEditorDialogPart1 } from './useEventTaskEditorForm';
export type { ItemEditorDraft, EditorCurrentUser } from '../../calendarDialogsShared';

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
