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

import { useEventTaskEditorDialogPart1 } from './CalendarItemDialogsEventTaskEditorDialogPart1';
import { useEventTaskEditorDialogPart2 } from './CalendarItemDialogsEventTaskEditorDialogPart2';
import { useEventTaskEditorDialogPart3 } from './CalendarItemDialogsEventTaskEditorDialogPart3';
export type { ItemEditorDraft, EditorCurrentUser } from './calendarDialogsShared';

export function useEventTaskEditorDialogPart4(prev: ReturnType<typeof useEventTaskEditorDialogPart1> & ReturnType<typeof useEventTaskEditorDialogPart2> & ReturnType<typeof useEventTaskEditorDialogPart3>) {
  const { open, onOpenChange, draft, categories, canManageCalendar, studioMembers, currentUser, activeScheduleDetail, localEvents, studioEvents, onSaveEvent, onDeleteEvent, onSaveTask, onDeleteTask, onSwitchToAddCourse, confirm, dialog, isEditing, kind, setKind, meetingSettings, setMeetingSettings, evTitle, setEvTitle, evCalendarId, setEvCalendarId, evAllDay, setEvAllDay, evStartDate, setEvStartDate, evEndDate, setEvEndDate, evStartTime, setEvStartTime, evEndTime, setEvEndTime, evLocation, setEvLocation, evReminder, setEvReminder, evDesc, setEvDesc, selectedGrades, setSelectedGrades, selectedUserIds, setSelectedUserIds, hiddenUserIds, setHiddenUserIds, expandedGrades, setExpandedGrades, memberSearch, setMemberSearch, memberSearchOpen, setMemberSearchOpen, timelineExpanded, setTimelineExpanded, freeBusyLoading, setFreeBusyLoading, freeBusyMembers, setFreeBusyMembers, freeBusyFallback, setFreeBusyFallback, freeBusyReloadTick, setFreeBusyReloadTick, tskTitle, setTskTitle, tskDueDate, setTskDueDate, tskDueTime, setTskDueTime, tskPriority, setTskPriority, tskCompleted, setTskCompleted, tskReminder, setTskReminder, tskDesc, setTskDesc, error, setError, saving, setSaving, deleting, setDeleting, normalizedMembers, memberById, gradeGroups, categoriesRef, resolvedAttendeeIds, showTimelineSplit, searchCandidates, buildLocalFallbackTimelines, buildLocalFallbackTimelinesRef, apiQueryUserIds, visibleTimelineMembers, conflictAnalysis, toggleGrade, selectAllActiveMembers, addIndividualUser, removeIndividualUser, toggleHideUser, toggleHideGrade, categoryOptions, handleSubmit, selectedGradeMemberSet, standaloneUsers, resolveFormContent } = prev;
  const formContent = (
    <>
      {!isEditing && (
        <div className={styles.inlineRow} style={{ justifyContent: 'space-between' }}>
          <SegmentedControl
            value={kind}
            onValueChange={(v) => {
              setKind(v as `${CalendarItemKind}`);
              setError(null);
            }}
            options={[
              { value: CalendarItemKind.Event, label: '新建日程' },
              { value: CalendarItemKind.Task, label: '创建任务' },
            ]}
          />
          <div className={styles.inlineRow}>
            {kind === CalendarItemKind.Event && (
              <Button
                variant="default"
                size="sm"
                icon={<Users size={13} />}
                onClick={() => setTimelineExpanded((v) => !v)}
              >
                {showTimelineSplit ? '收起时间轴' : '对比参与人时间'}
              </Button>
            )}
            {onSwitchToAddCourse && (
              <Button
                variant="default"
                size="sm"
                icon={<Plus size={13} />}
                onClick={() => {
                  onOpenChange(false);
                  onSwitchToAddCourse();
                }}
              >
                添加课程
              </Button>
            )}
          </div>
        </div>
      )}

      {resolveFormContent()}

      {error && <Callout tone="danger">{error}</Callout>}
    </>
  );
  const resolveFooterNode = () => {
    if (draft?.editingEvent) {
      const isOccurrenceSeries = Boolean(draft.editingEvent.occurrenceId);
      const deleteLabel = isOccurrenceSeries ? '删除整个日程' : '删除日程';
      const deleteDetail = isOccurrenceSeries
        ? '将永久删除该日程及其所有场次。'
        : '将永久删除这条日程。';
      return <Button
        variant="destructive"
        aria-busy={deleting}
        disabled={saving || deleting}
        icon={<Trash2 size={14} />}
        onClick={() => confirm(deleteLabel, deleteDetail, async () => {
          if (deleting || saving) return;
          setDeleting(true);
          setError(null);
          try {
            await onDeleteEvent(draft.editingEvent!.id);
            onOpenChange(false);
          } catch (err) {
            setError(err instanceof Error ? err.message : '删除日程失败，请稍后重试');
          } finally {
            setDeleting(false);
          }
        })}
      >
        {deleteLabel}
      </Button>;
    }
    if (draft?.editingTask) {
      return <Button
        variant="destructive"
        aria-busy={deleting}
        disabled={saving || deleting}
        icon={<Trash2 size={14} />}
        onClick={() => confirm('删除任务', '将永久删除这条待办任务。', async () => {
          if (deleting || saving) return;
          setDeleting(true);
          setError(null);
          try {
            await onDeleteTask(draft.editingTask!.id);
            onOpenChange(false);
          } catch (err) {
            setError(err instanceof Error ? err.message : '删除任务失败，请稍后重试');
          } finally {
            setDeleting(false);
          }
        })}
      >
        删除任务
      </Button>;
    }
    return <span />;
  };
  const footerNode = (
    <div className={styles.dialogFooterBar}>
      {resolveFooterNode()}

      <div className={styles.dialogFooterRight}>
        <Button variant="default" disabled={saving || deleting} onClick={() => onOpenChange(false)}>
          取消
        </Button>
        <Button variant="primary" aria-busy={saving} disabled={deleting || saving} onClick={() => void handleSubmit()}>
          {kind === CalendarItemKind.Event ? '保存日程' : '保存任务'}
        </Button>
      </div>
    </div>
  );
  const resolveOrbitModalDialogTitle = () => {
    if (isEditing) {
      if (draft?.editingEvent) {
        return '编辑日程';
      }
      return '编辑任务';
    }
    return '新建安排';
  };
  return { formContent, resolveFooterNode, footerNode, resolveOrbitModalDialogTitle };
}
