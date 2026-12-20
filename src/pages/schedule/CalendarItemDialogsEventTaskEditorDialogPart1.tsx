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


export function useEventTaskEditorDialogPart1({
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
}: EventTaskEditorDialogProps) {
  const { confirm, dialog } = useScheduleConfirmation();
  const isEditing = Boolean(draft?.editingEvent || draft?.editingTask);
  const [kind, setKind] = useState<`${CalendarItemKind}`>(CalendarItemKind.Event);
  const [meetingSettings, setMeetingSettings] = useState(() => meetingFormValues());
  const [evTitle, setEvTitle] = useState('');
  const [evCalendarId, setEvCalendarId] = useState(DEFAULT_PERSONAL_CALENDAR_ID);
  const [evAllDay, setEvAllDay] = useState(false);
  const [evStartDate, setEvStartDate] = useState('');
  const [evEndDate, setEvEndDate] = useState('');
  const [evStartTime, setEvStartTime] = useState('09:00');
  const [evEndTime, setEvEndTime] = useState('10:00');
  const [evLocation, setEvLocation] = useState('');
  const [evReminder, setEvReminder] = useState('15');
  const [evDesc, setEvDesc] = useState('');
  const [selectedGrades, setSelectedGrades] = useState<number[]>([]);
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [hiddenUserIds, setHiddenUserIds] = useState<string[]>([]);
  const [expandedGrades, setExpandedGrades] = useState<number[]>([]);
  const [memberSearch, setMemberSearch] = useState('');
  const [memberSearchOpen, setMemberSearchOpen] = useState(false);
  const [timelineExpanded, setTimelineExpanded] = useState(false);
  const [freeBusyLoading, setFreeBusyLoading] = useState(false);
  const [freeBusyMembers, setFreeBusyMembers] = useState<MemberFreeBusyTimelineDTO[]>([]);
  const [freeBusyFallback, setFreeBusyFallback] = useState<string | null>(null);
  const [freeBusyReloadTick, setFreeBusyReloadTick] = useState(0);
  const [tskTitle, setTskTitle] = useState('');
  const [tskDueDate, setTskDueDate] = useState('');
  const [tskDueTime, setTskDueTime] = useState('');
  const [tskPriority, setTskPriority] = useState<CalendarTaskPriority>('medium');
  const [tskCompleted, setTskCompleted] = useState(false);
  const [tskReminder, setTskReminder] = useState('15');
  const [tskDesc, setTskDesc] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const normalizedMembers = useMemo(() => {
    const byId = new Map<
      string,
      {
        userId: string;
        username: string;
        displayName: string;
        avatar: string;
        enrollYear: number | null;
        isCaptain: boolean;
      }
    >();
    for (const m of studioMembers) {
      byId.set(m.id, {
        userId: m.id,
        username: m.username ?? '',
        displayName: m.name || m.username || m.id,
        avatar: m.avatar ?? '',
        enrollYear: m.enrollYear ?? null,
        isCaptain: isStudioCaptain(m.roles ?? []),
      });
    }
    if (currentUser?.userId && !byId.has(currentUser.userId)) {
      byId.set(currentUser.userId, {
        userId: currentUser.userId,
        username: currentUser.displayName,
        displayName: currentUser.displayName || '我',
        avatar: currentUser.avatar || '',
        enrollYear: null,
        isCaptain: false,
      });
    }
    return Array.from(byId.values()).sort((a, b) => {
      if (a.userId === currentUser?.userId) return -1;
      if (b.userId === currentUser?.userId) return 1;
      const ya = a.enrollYear ?? 0;
      const yb = b.enrollYear ?? 0;
      if (ya !== yb) return yb - ya;
      return a.displayName.localeCompare(b.displayName, 'zh-CN');
    });
  }, [studioMembers, currentUser]);
  const memberById = useMemo(() => {
    const map = new Map<string, (typeof normalizedMembers)[number]>();
    for (const m of normalizedMembers) map.set(m.userId, m);
    return map;
  }, [normalizedMembers]);
  const gradeGroups = useMemo(() => {
    const map = new Map<number, typeof normalizedMembers>();
    for (const m of normalizedMembers) {
      if (m.enrollYear == null) continue;
      const list = map.get(m.enrollYear) ?? [];
      list.push(m);
      map.set(m.enrollYear, list);
    }
    return Array.from(map.entries())
      .sort((a, b) => b[0] - a[0])
      .map(([grade, members]) => ({ grade, members }));
  }, [normalizedMembers]);
  const categoriesRef = useRef(categories);
  categoriesRef.current = categories;
  useLayoutEffect(() => {
    if (!open || !draft) return;
    const latestCategories = categoriesRef.current;
    setError(null);
    setKind(draft.kind);
    setMemberSearch('');
    setMemberSearchOpen(false);
    setHiddenUserIds([]);
    setExpandedGrades([]);

    setMeetingSettings(meetingFormValues(draft.editingEvent));
    if (draft.editingEvent) {
      const e = draft.editingEvent;
      setEvTitle(e.title);
      setEvCalendarId(e.calendarId);
      setEvAllDay(e.allDay);
      const editSeries = e.recurrenceType && e.recurrenceType !== CalendarRecurrenceType.NONE;
      setEvStartDate(editSeries ? e.seriesStartDate ?? e.startDate : e.startDate);
      setEvEndDate(editSeries ? e.seriesEndDate ?? e.endDate : e.endDate);
      setEvStartTime(editSeries ? e.seriesStartTime ?? e.startTime : e.startTime);
      setEvEndTime(editSeries ? e.seriesEndTime ?? e.endTime : e.endTime);
      setEvLocation(e.location);
      setEvReminder(e.reminderMinutes == null ? 'none' : String(e.reminderMinutes));
      setEvDesc(e.description);
      const initGrades = e.attendeeGrades ?? [];
      const initUsers = e.attendeeUserIds ?? [];
      setSelectedGrades(initGrades);
      setSelectedUserIds(initUsers);
      setTimelineExpanded(
        e.calendarId === DEFAULT_STUDIO_CALENDAR_ID ||
          initGrades.length > 0 ||
          initUsers.length > 1,
      );
    } else {
      const initCalId =
        draft.defaultCalendarId && latestCategories.some((c) => c.id === draft.defaultCalendarId)
          ? draft.defaultCalendarId
          : latestCategories[0]?.id ?? DEFAULT_PERSONAL_CALENDAR_ID;
      setEvTitle('');
      setEvCalendarId(initCalId);
      setEvAllDay(draft.defaultAllDay ?? false);
      setEvStartDate(draft.defaultDate);
      setEvEndDate(draft.defaultDate);
      setEvStartTime(draft.defaultStartTime ?? '09:00');
      setEvEndTime(draft.defaultEndTime ?? '10:00');
      setEvLocation('');
      setEvReminder('15');
      setEvDesc('');
      const initUsers = Array.from(
        new Set([
          ...(currentUser?.userId ? [currentUser.userId] : []),
          ...(draft.defaultAttendeeUserIds ?? []),
        ]),
      );
      setSelectedGrades([]);
      setSelectedUserIds(initUsers);
      setTimelineExpanded(
        initCalId === DEFAULT_STUDIO_CALENDAR_ID || initUsers.length > 1,
      );
    }

    if (draft.editingTask) {
      const t = draft.editingTask;
      setTskTitle(t.title);
      setTskDueDate(t.dueDate ?? '');
      setTskDueTime(t.dueTime ?? '');
      setTskPriority(t.priority);
      setTskCompleted(t.completed);
      setTskReminder(t.reminderMinutes == null ? 'none' : String(t.reminderMinutes));
      setTskDesc(t.description);
    } else {
      setTskTitle('');
      setTskDueDate(draft.defaultDate);
      setTskDueTime(draft.defaultStartTime ?? '');
      setTskPriority('medium');
      setTskCompleted(false);
      setTskReminder('15');
      setTskDesc('');
    }
  }, [open, draft, currentUser?.userId]);
  const resolvedAttendeeIds = useMemo(() => {
    const ordered: string[] = [];
    const seen = new Set<string>();
    const push = (id: string) => {
      if (!id || seen.has(id)) return;
      seen.add(id);
      ordered.push(id);
    };
    if (currentUser?.userId && selectedUserIds.includes(currentUser.userId)) {
      push(currentUser.userId);
    }
    if (evCalendarId === DEFAULT_STUDIO_CALENDAR_ID && selectedUserIds.length === 0 && selectedGrades.length === 0) {
      return normalizedMembers.map(member => member.userId);
    }
    for (const id of selectedUserIds) push(id);
    for (const g of selectedGrades) {
      const grp = gradeGroups.find((item) => item.grade === g);
      if (grp) {
        for (const m of grp.members) push(m.userId);
      }
    }
    return ordered;
  }, [selectedUserIds, selectedGrades, gradeGroups, currentUser?.userId, evCalendarId, normalizedMembers]);
  const showTimelineSplit = kind === CalendarItemKind.Event && timelineExpanded;
  const searchCandidates = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    return normalizedMembers
      .filter((m) => {
        if (!q) return true;
        return (
          m.displayName.toLowerCase().includes(q) ||
          m.username.toLowerCase().includes(q) ||
          (m.enrollYear != null && `${m.enrollYear}级`.includes(q))
        );
      })
      .slice(0, 12);
  }, [normalizedMembers, memberSearch]);
  const buildLocalFallbackTimelines = useCallback(
    (dateStr: string, targetIds: string[]): MemberFreeBusyTimelineDTO[] => {
      const excludeId = draft?.editingEvent?.id;
      const categoryById = new Map(categories.map((c) => [c.id, c]));
      const dayStudioEvents = studioEvents.filter(
        (ev) => ev.id !== excludeId && eventCoversDate(ev, dateStr),
      );

      return targetIds.map((uid) => {
        const meta = memberById.get(uid);
        const isMe = Boolean(currentUser?.userId && uid === currentUser.userId);
        const blocks: FreeBusyBlockDTO[] = [];

        if (isMe && activeScheduleDetail) {
          const courseOccs = expandCoursesForDate(activeScheduleDetail, dateStr);
          for (const occ of courseOccs) {
            blocks.push({
              id: `crs:${occ.course.id}:${occ.meeting.id}`,
              kind: BusyBlockKind.Course,
              title: occ.course.name,
              location: occ.meeting.location || '',
              allDay: false,
              startTime: occ.startTime,
              endTime: occ.endTime,
              color: occ.course.color || '#6366F1',
              status: AttendeeReply.Accepted,
              meta: `第${occ.meeting.startSection}-${occ.meeting.endSection}节`,
            });
          }
        }

        if (isMe) {
          for (const ev of localEvents) {
            if (ev.id === excludeId) continue;
            if (!eventCoversDate(ev, dateStr)) continue;
            const cat = categoryById.get(ev.calendarId);
            const sliced = sliceFreeBusyEventForDate(ev, dateStr);
            blocks.push({
              id: `per:${ev.id}`,
              kind: BusyBlockKind.Personal,
              title: ev.title,
              location: ev.location || '',
              allDay: sliced.allDay,
              startTime: sliced.startTime,
              endTime: sliced.endTime,
              color: cat?.color ?? '#2563EB',
              status: AttendeeReply.Accepted,
              meta: cat?.name ?? '个人日程',
            });
          }
        }

        for (const ev of dayStudioEvents) {
          const uIds = ev.attendeeUserIds ?? [];
          const grds = ev.attendeeGrades ?? [];
          const involved =
            (uIds.length === 0 && grds.length === 0) ||
            ev.creatorId === uid ||
            uIds.includes(uid) ||
            (meta?.enrollYear != null && grds.includes(meta.enrollYear));
          if (!involved) continue;
          const resp =
            ev.attendeeResponses?.[uid] ??
            (ev.creatorId === uid ? AttendeeReply.Accepted : AttendeeReply.Tentative);
          const sliced = sliceFreeBusyEventForDate(ev, dateStr);
          blocks.push({
            id: `std:${ev.id}`,
            kind: BusyBlockKind.Studio,
            title: ev.title,
            location: ev.location || '',
            allDay: sliced.allDay,
            startTime: sliced.startTime,
            endTime: sliced.endTime,
            color: '#7C3AED',
            status: resp,
            meta: resp === AttendeeReply.Tentative ? '未回复' : '工作室',
          });
        }

        return {
          userId: uid,
          username: meta?.username ?? uid,
          displayName: meta?.displayName ?? (isMe ? currentUser?.displayName ?? '我' : uid),
          avatar: meta?.avatar ?? (isMe ? currentUser?.avatar ?? '' : ''),
          enrollYear: meta?.enrollYear ?? null,
          isCaptain: meta?.isCaptain ?? false,
          hasScheduleSynced: Boolean(isMe && activeScheduleDetail?.courses.length),
          snapshotUpdatedAt: null,
          blocks,
        };
      });
    },
    [
      draft?.editingEvent?.id,
      categories,
      studioEvents,
      memberById,
      currentUser,
      activeScheduleDetail,
      localEvents,
    ],
  );
  const buildLocalFallbackTimelinesRef = useRef(buildLocalFallbackTimelines);
  buildLocalFallbackTimelinesRef.current = buildLocalFallbackTimelines;
  const apiQueryUserIds = useMemo(() => {
    if (selectedGrades.length > 0) {
      return selectedUserIds
        .filter((id) => {
          const m = memberById.get(id);
          return !(m?.enrollYear != null && selectedGrades.includes(m.enrollYear));
        })
        .slice(0, 60);
    }
    const base =
      resolvedAttendeeIds.length > 0
        ? resolvedAttendeeIds
        : normalizedMembers.slice(0, 8).map((m) => m.userId);
    return base.slice(0, 60);
  }, [selectedGrades, selectedUserIds, memberById, resolvedAttendeeIds, normalizedMembers]);
  useEffect(() => {
    if (!open || !showTimelineSplit || !evStartDate) return;
    if (apiQueryUserIds.length === 0 && selectedGrades.length === 0) {
      setFreeBusyMembers([]);
      return;
    }
    const fallbackTargetIds =
      resolvedAttendeeIds.length > 0
        ? resolvedAttendeeIds
        : normalizedMembers.slice(0, 8).map((m) => m.userId);

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setFreeBusyLoading(true);
      try {
        const res = await orbitServerApi.queryFreeBusy({
          date: evStartDate,
          userIds: apiQueryUserIds,
          grades: selectedGrades,
          excludeEventId: draft?.editingEvent?.source === CalendarEventSource.Studio ? (draft.editingEvent.seriesId ?? draft.editingEvent.id) : undefined,
        });
        if (cancelled) return;

        // 对当前用户自己：若服务端尚未收到本机最新课表快照，自动用本机实时课表与个人日程补全合并
        const localSelf = currentUser?.userId
          ? buildLocalFallbackTimelinesRef.current(evStartDate, [currentUser.userId])[0]
          : undefined;
        const merged = (res.members ?? []).map((m) => {
          if (currentUser?.userId && m.userId === currentUser.userId && localSelf && !m.hasScheduleSynced) {
            const existingIds = new Set(m.blocks.map((b) => b.id));
            const extra = localSelf.blocks.filter((b) => !existingIds.has(b.id));
            return {
              ...m,
              hasScheduleSynced: localSelf.hasScheduleSynced,
              blocks: [...m.blocks, ...extra],
            };
          }
          return m;
        });

        setFreeBusyMembers(merged);
        setFreeBusyFallback(null);
      } catch {
        if (cancelled) return;
        setFreeBusyMembers(buildLocalFallbackTimelinesRef.current(evStartDate, fallbackTargetIds));
        setFreeBusyFallback('当前处于本地预览模式（已展示本机课表与工作室共享日程，服务端升级后自动拉取全员课表）');
      } finally {
        if (!cancelled) setFreeBusyLoading(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    open,
    showTimelineSplit,
    evStartDate,
    apiQueryUserIds,
    resolvedAttendeeIds,
    selectedGrades,
    normalizedMembers,
    draft?.editingEvent?.id,
    draft?.editingEvent?.source,
    currentUser?.userId,
    freeBusyReloadTick,
  ]);
  const visibleTimelineMembers = useMemo(
    () => freeBusyMembers.filter((m) => !hiddenUserIds.includes(m.userId)),
    [freeBusyMembers, hiddenUserIds],
  );
  const conflictAnalysis = useMemo(() => {
    if (!showTimelineSplit || visibleTimelineMembers.length === 0) {
      return { conflictNames: [] as string[], suggestions: [] as Array<{ startTime: string; endTime: string }> };
    }
    const sMin = parseHmToMinutes(evStartTime);
    const eMin = Math.max(sMin + 15, parseHmToMinutes(evEndTime));
    const conflictNames = visibleTimelineMembers
      .filter((m) => hasConflictInRange(m.blocks, sMin, eMin, evAllDay))
      .map((m) => m.displayName);
    const suggestions =
      conflictNames.length > 0 && !evAllDay
        ? findCommonFreeSlots(visibleTimelineMembers, Math.max(30, eMin - sMin), 3)
        : [];
    return { conflictNames, suggestions };
  }, [showTimelineSplit, visibleTimelineMembers, evStartTime, evEndTime, evAllDay]);
  const toggleGrade = (grade: number) => {
    const exists = selectedGrades.includes(grade);
    const next = exists
      ? selectedGrades.filter((g) => g !== grade)
      : [...selectedGrades, grade].sort((a, b) => b - a);
    setSelectedGrades(next);
    if (!exists) {
      setTimelineExpanded(true);
      if (evCalendarId !== DEFAULT_STUDIO_CALENDAR_ID) {
        setEvCalendarId(DEFAULT_STUDIO_CALENDAR_ID);
      }
    }
  };
  const selectAllActiveMembers = () => {
    setSelectedGrades([]);
    setSelectedUserIds([]);
    setTimelineExpanded(true);
    setEvCalendarId(DEFAULT_STUDIO_CALENDAR_ID);
  };
  const addIndividualUser = (userId: string) => {
    setSelectedUserIds((prev) => (prev.includes(userId) ? prev : [...prev, userId]));
    setHiddenUserIds((prev) => prev.filter((id) => id !== userId));
    setMemberSearch('');
    setMemberSearchOpen(false);
    setTimelineExpanded(true);
    if (userId !== currentUser?.userId && evCalendarId !== DEFAULT_STUDIO_CALENDAR_ID) {
      setEvCalendarId(DEFAULT_STUDIO_CALENDAR_ID);
    }
  };
  const removeIndividualUser = (userId: string) => {
    setSelectedUserIds((prev) => prev.filter((id) => id !== userId));
  };
  const toggleHideUser = (userId: string) => {
    setHiddenUserIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId],
    );
  };
  const toggleHideGrade = (grade: number) => {
    const grp = gradeGroups.find((g) => g.grade === grade);
    if (!grp) return;
    const ids = grp.members.map((m) => m.userId);
    const allHidden = ids.length > 0 && ids.every((id) => hiddenUserIds.includes(id));
    setHiddenUserIds((prev) =>
      allHidden
        ? prev.filter((id) => !ids.includes(id))
        : Array.from(new Set([...prev, ...ids])),
    );
  };
  const categoryOptions = useMemo(
    () => categories.map((c) => ({ value: c.id, label: c.name })),
    [categories],
  );
  return { open, onOpenChange, draft, categories, canManageCalendar, studioMembers, currentUser, activeScheduleDetail, localEvents, studioEvents, onSaveEvent, onDeleteEvent, onSaveTask, onDeleteTask, onSwitchToAddCourse, confirm, dialog, isEditing, kind, setKind, meetingSettings, setMeetingSettings, evTitle, setEvTitle, evCalendarId, setEvCalendarId, evAllDay, setEvAllDay, evStartDate, setEvStartDate, evEndDate, setEvEndDate, evStartTime, setEvStartTime, evEndTime, setEvEndTime, evLocation, setEvLocation, evReminder, setEvReminder, evDesc, setEvDesc, selectedGrades, setSelectedGrades, selectedUserIds, setSelectedUserIds, hiddenUserIds, setHiddenUserIds, expandedGrades, setExpandedGrades, memberSearch, setMemberSearch, memberSearchOpen, setMemberSearchOpen, timelineExpanded, setTimelineExpanded, freeBusyLoading, setFreeBusyLoading, freeBusyMembers, setFreeBusyMembers, freeBusyFallback, setFreeBusyFallback, freeBusyReloadTick, setFreeBusyReloadTick, tskTitle, setTskTitle, tskDueDate, setTskDueDate, tskDueTime, setTskDueTime, tskPriority, setTskPriority, tskCompleted, setTskCompleted, tskReminder, setTskReminder, tskDesc, setTskDesc, error, setError, saving, setSaving, deleting, setDeleting, normalizedMembers, memberById, gradeGroups, categoriesRef, resolvedAttendeeIds, showTimelineSplit, searchCandidates, buildLocalFallbackTimelines, buildLocalFallbackTimelinesRef, apiQueryUserIds, visibleTimelineMembers, conflictAnalysis, toggleGrade, selectAllActiveMembers, addIndividualUser, removeIndividualUser, toggleHideUser, toggleHideGrade, categoryOptions };
}
