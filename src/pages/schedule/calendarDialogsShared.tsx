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

export interface EventTaskEditorDialogProps {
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
