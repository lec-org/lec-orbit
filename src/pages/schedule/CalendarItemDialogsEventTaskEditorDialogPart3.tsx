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

export function useEventTaskEditorDialogPart3(prev: ReturnType<typeof useEventTaskEditorDialogPart1> & ReturnType<typeof useEventTaskEditorDialogPart2>) {
  const { open, onOpenChange, draft, categories, canManageCalendar, studioMembers, currentUser, activeScheduleDetail, localEvents, studioEvents, onSaveEvent, onDeleteEvent, onSaveTask, onDeleteTask, onSwitchToAddCourse, confirm, dialog, isEditing, kind, setKind, meetingSettings, setMeetingSettings, evTitle, setEvTitle, evCalendarId, setEvCalendarId, evAllDay, setEvAllDay, evStartDate, setEvStartDate, evEndDate, setEvEndDate, evStartTime, setEvStartTime, evEndTime, setEvEndTime, evLocation, setEvLocation, evReminder, setEvReminder, evDesc, setEvDesc, selectedGrades, setSelectedGrades, selectedUserIds, setSelectedUserIds, hiddenUserIds, setHiddenUserIds, expandedGrades, setExpandedGrades, memberSearch, setMemberSearch, memberSearchOpen, setMemberSearchOpen, timelineExpanded, setTimelineExpanded, freeBusyLoading, setFreeBusyLoading, freeBusyMembers, setFreeBusyMembers, freeBusyFallback, setFreeBusyFallback, freeBusyReloadTick, setFreeBusyReloadTick, tskTitle, setTskTitle, tskDueDate, setTskDueDate, tskDueTime, setTskDueTime, tskPriority, setTskPriority, tskCompleted, setTskCompleted, tskReminder, setTskReminder, tskDesc, setTskDesc, error, setError, saving, setSaving, deleting, setDeleting, normalizedMembers, memberById, gradeGroups, categoriesRef, resolvedAttendeeIds, showTimelineSplit, searchCandidates, buildLocalFallbackTimelines, buildLocalFallbackTimelinesRef, apiQueryUserIds, visibleTimelineMembers, conflictAnalysis, toggleGrade, selectAllActiveMembers, addIndividualUser, removeIndividualUser, toggleHideUser, toggleHideGrade, categoryOptions, handleSubmit, selectedGradeMemberSet, standaloneUsers } = prev;
  const resolveFormContent = () => {
    if (kind === CalendarItemKind.Event) {
      const renderTimeConflicts = () => {
        if (conflictAnalysis.conflictNames.length === 0) {
          return <span>
            当前时段全员空闲（已核对 {visibleTimelineMembers.length} 人）
          </span>;
        }
        return <>
          <span>
            当前时段 {conflictAnalysis.conflictNames.length} 人冲突：
            {conflictAnalysis.conflictNames.slice(0, 4).join('、')}
            {conflictAnalysis.conflictNames.length > 4 ? ' 等' : ''}
          </span>
          {conflictAnalysis.suggestions.length > 0 && (
            <div className={styles.conflictSlotRow}>
              <span>推荐共同空闲：</span>
              {conflictAnalysis.suggestions.map((slot) => (
                <Button variant="ghost" size="sm"
                  key={`${slot.startTime}-${slot.endTime}`}
                  type="button"
                  className={styles.conflictSlotBtn}
                  onClick={() => {
                    setEvStartTime(slot.startTime);
                    setEvEndTime(slot.endTime);
                  }}
                >
                  {slot.startTime}–{slot.endTime}
                </Button>
              ))}
            </div>
          )}
        </>;
      };
      return <>
        <div className={styles.fieldRowTitle}>
          <Field className={styles.field}>
            <FieldLabel className={styles.fieldLabel}>日程标题 *</FieldLabel>
            <Input aria-label="日程标题 *"

              value={evTitle}
              onValueChange={setEvTitle}
              placeholder="例如：2024 级项目评审 / 工作室周会"
            />
          </Field>
          <div className={styles.field}>
            <span className={styles.fieldLabel}>归属日历</span>
            <Select
              aria-label="归属日历" disabled={Boolean(draft?.editingEvent?.occurrenceId)} options={categoryOptions}
              value={evCalendarId}
              onValueChange={(nextId) => {
                if (nextId === null) return;
                setEvCalendarId(nextId);
                if (nextId === DEFAULT_STUDIO_CALENDAR_ID) {
                  setTimelineExpanded(true);
                }
              }}
            />
          </div>
        </div>

        {evCalendarId === DEFAULT_STUDIO_CALENDAR_ID && <MeetingSettingsFields date={evStartDate} canManageCalendar={canManageCalendar}
          values={meetingSettings} onChange={setMeetingSettings} />}

        {/* 参与人选择（按年级批量 + 单独挑人，自动展开右侧时间轴） */}
        <div className={styles.attendeeSection}>
          <div className={styles.attendeeSectionHead}>
            <span className={styles.attendeeTitle}>
              <Users size={13} />
              参与人（{resolvedAttendeeIds.length || 1}）
            </span>
            {evCalendarId === DEFAULT_STUDIO_CALENDAR_ID && (
              <Tag tone="brand">工作室云端共享</Tag>
            )}
          </div>

          {/* 单独挑人搜索框 */}
          <div className={styles.attendeeSearchWrap}>
            <Input
              value={memberSearch}
              onValueChange={(val) => {
                setMemberSearch(val);
                setMemberSearchOpen(true);
              }}
              onFocus={() => setMemberSearchOpen(true)}
              onBlur={() => window.setTimeout(() => setMemberSearchOpen(false), 160)}
              placeholder="搜索成员姓名、用户名或年级（如 2024）单独添加…"
            />
            {memberSearchOpen && searchCandidates.length > 0 && (
              <div className={styles.attendeeDropdown}>
                {searchCandidates.map((m) => {
                  const already = resolvedAttendeeIds.includes(m.userId);
                  return (
                    <Button variant="ghost" size="sm"
                      key={m.userId}
                      type="button"
                      className={styles.attendeeOptionBtn}
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => {
                        if (already) {
                          removeIndividualUser(m.userId);
                        } else {
                          addIndividualUser(m.userId);
                        }
                      }}
                    >
                      <Avatar size="sm" src={m.avatar || undefined} alt={m.displayName} fallback={(m.displayName)?.slice(0, 1)} />
                      <span>{m.displayName}</span>
                      {m.enrollYear && (
                        <Tag tone="neutral">{m.enrollYear}级</Tag>
                      )}
                      <span className={styles.attendeeOptionMeta}>
                        {already ? '已添加' : '+ 添加'}
                      </span>
                    </Button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 按年级一键批量选择 */}
          {(gradeGroups.length > 0 || evCalendarId === DEFAULT_STUDIO_CALENDAR_ID) && (
            <div className={styles.gradeChipRow}>
              <Button variant="ghost" size="sm"
                type="button"
                className={`${styles.gradeChip} ${
                    selectedGrades.length === 0 && selectedUserIds.length === 0
                    ? styles.gradeChipActive
                    : ''
                  }`}
                onClick={selectAllActiveMembers}
              >
                全员 ({normalizedMembers.length})
              </Button>
              {gradeGroups.map((g) => {
                const active = selectedGrades.includes(g.grade);
                return (
                  <Button variant="ghost" size="sm"
                    key={g.grade}
                    type="button"
                    className={`${styles.gradeChip} ${active ? styles.gradeChipActive : ''}`}
                    onClick={() => toggleGrade(g.grade)}
                  >
                    {g.grade}级 ({g.members.length})
                  </Button>
                );
              })}
            </div>
          )}

          {/* 已选参与人胶囊列表（年级组 + 单独成员，仿飞书眼睛显隐/移除） */}
          {(selectedGrades.length > 0 || standaloneUsers.length > 0) && (
            <div className={styles.attendeeSelectedList}>
              {selectedGrades.map((grade) => {
                const grp = gradeGroups.find((g) => g.grade === grade);
                const members = grp?.members ?? [];
                const expanded = expandedGrades.includes(grade);
                const allHidden =
                  members.length > 0 &&
                  members.every((m) => hiddenUserIds.includes(m.userId));
                return (
                  <div key={grade} className={styles.attendeeGroupCard}>
                    <div className={styles.attendeeGroupRow}>
                      <span className={styles.attendeeGroupIcon}>
                        {String(grade).slice(-2)}
                      </span>
                      <Button variant="ghost" size="sm"
                        type="button"
                        className={styles.attendeeMiniBtn}
                        style={{ width: 'auto', flex: 1, justifyContent: 'flex-start', gap: 4 }}
                        onClick={() =>
                          setExpandedGrades((prev) =>
                            prev.includes(grade)
                              ? prev.filter((x) => x !== grade)
                              : [...prev, grade],
                          )
                        }
                      >
                        <span className={styles.attendeeRowLabel}>
                          {grade} 级成员 ({members.length})
                        </span>
                        {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      </Button>
                      <div className={styles.attendeeMiniActions}>
                        <Button variant="ghost" size="sm"
                          type="button"
                          className={styles.attendeeMiniBtn}
                          title={allHidden ? '在右侧时间轴显示该年级' : '在右侧时间轴隐藏该年级'}
                          onClick={() => toggleHideGrade(grade)}
                        >
                          {allHidden ? <EyeOff size={13} /> : <Eye size={13} />}
                        </Button>
                        <Button variant="ghost" size="sm"
                          type="button"
                          className={styles.attendeeMiniBtn}
                          title="移除该年级"
                          onClick={() => toggleGrade(grade)}
                        >
                          <X size={13} />
                        </Button>
                      </div>
                    </div>
                    {expanded && members.length > 0 && (
                      <div className={styles.attendeeGroupMembers}>
                        {members.map((m) => {
                          const isHidden = hiddenUserIds.includes(m.userId);
                          return (
                            <Button variant="ghost" size="sm"
                              key={m.userId}
                              type="button"
                              className={`${styles.attendeeSubPill} ${
                                  isHidden ? styles.attendeeSubPillHidden : ''
                                }`}
                              title={isHidden ? '点击在右侧时间轴显示' : '点击在右侧时间轴隐藏'}
                              onClick={() => toggleHideUser(m.userId)}
                            >
                              <Avatar size="sm" src={m.avatar || undefined} alt={m.displayName} fallback={(m.displayName)?.slice(0, 1)} />
                              <span>{m.displayName}</span>
                            </Button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}

              {standaloneUsers.map((m) => {
                const isMe = m.userId === currentUser?.userId;
                const isHidden = hiddenUserIds.includes(m.userId);
                return (
                  <div key={m.userId} className={styles.attendeeItemRow}>
                    <Avatar size="sm" src={m.avatar || undefined} alt={m.displayName} fallback={(m.displayName)?.slice(0, 1)} />
                    <span className={styles.attendeeRowLabel}>
                      {m.displayName}
                      {isMe && <span className={styles.attendeeRowSub}>（我）</span>}
                      {!isMe && m.enrollYear && (
                        <span className={styles.attendeeRowSub}>{m.enrollYear}级</span>
                      )}
                    </span>
                    <div className={styles.attendeeMiniActions}>
                      <Button variant="ghost" size="sm"
                        type="button"
                        className={styles.attendeeMiniBtn}
                        title={isHidden ? '在右侧时间轴显示此人' : '在右侧时间轴隐藏此人'}
                        onClick={() => toggleHideUser(m.userId)}
                      >
                        {isHidden ? <EyeOff size={13} /> : <Eye size={13} />}
                      </Button>
                      {!isMe && (
                        <Button variant="ghost" size="sm"
                          type="button"
                          className={styles.attendeeMiniBtn}
                          title="移除参与人"
                          onClick={() => removeIndividualUser(m.userId)}
                        >
                          <X size={13} />
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className={styles.settingRow}>
          <div className={styles.settingMeta}>
            <span className={styles.settingTitle}>全天日程</span>
            <span className={styles.settingDesc}>开启后以胶囊条展示在日期顶部，支持跨多天</span>
          </div>
          <Switch aria-label="全天日程" checked={evAllDay} onCheckedChange={setEvAllDay} />
        </div>

        <div className={styles.fieldRow}>
          <div className={styles.field}>
            <span className={styles.fieldLabel}>开始日期</span>
            <DatePicker
              value={evStartDate}
              clearable={false}
              onValueChange={(v) => {
                if (!v) return;
                setEvStartDate(v);
                if (!evEndDate || evEndDate < v) setEvEndDate(v);
              }}
              aria-label="日程开始日期"
            />
          </div>
          <div className={styles.field}>
            <span className={styles.fieldLabel}>结束日期</span>
            <DatePicker
              value={evEndDate}
              min={evStartDate}
              clearable={false}
              onValueChange={(v) => v && setEvEndDate(v)}
              aria-label="日程结束日期"
            />
          </div>
        </div>

        {!evAllDay && (
          <div className={styles.fieldRow}>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>开始时间</span>
              <TimeInput hourCycle={24}

                value={evStartTime}
                onValueChange={(v) => v && setEvStartTime(v)}
                aria-label="日程开始时间"
              />
            </div>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>结束时间</span>
              <TimeInput hourCycle={24}

                value={evEndTime}
                onValueChange={(v) => v && setEvEndTime(v)}
                aria-label="日程结束时间"
              />
            </div>
          </div>
        )}

        {/* 实时冲突提示 + 一键推荐空档 */}
        {showTimelineSplit && visibleTimelineMembers.length > 0 && (
          <div
            className={`${styles.conflictBar} ${
                conflictAnalysis.conflictNames.length === 0 ? styles.conflictBarFree : ''
              }`}
          >
            {renderTimeConflicts()}
          </div>
        )}

        <div className={styles.fieldRow}>
          <Field className={styles.field}>
            <FieldLabel className={styles.fieldLabel}>地点 / 会议室（可选）</FieldLabel>
            <Input aria-label="地点 / 会议室（可选）"

              value={evLocation}
              onValueChange={setEvLocation}
              placeholder="例如：明理楼 B305 / 线上"
            />
          </Field>
          <div className={styles.field}>
            <span className={styles.fieldLabel}>系统提醒</span>
            <Select
              options={REMINDER_OPTIONS}
              value={evReminder}
              onValueChange={(value) => { if (value !== null) setEvReminder(value); }}
            />
          </div>
        </div>

        <Field className={styles.field}>
          <FieldLabel className={styles.fieldLabel}>备注（可选）</FieldLabel>
          <Textarea aria-label="备注（可选）"

            rows={2}
            value={evDesc}
            onValueChange={setEvDesc}
            placeholder="议程、链接或准备工作…"
          />
        </Field>
      </>;
    }
    return <>
      <Field className={styles.field}>
        <FieldLabel className={styles.fieldLabel}>任务标题 *</FieldLabel>
        <Input aria-label="任务标题 *"

          value={tskTitle}
          onValueChange={setTskTitle}
          placeholder="例如：提交操作系统实验报告 / 整理本周周报"
        />
      </Field>

      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>截止日期（留空则为无日期收集箱）</span>
          <DatePicker
            value={tskDueDate}
            clearable
            onValueChange={value => setTskDueDate(value ?? '')}
            placeholder="选择截止日期"
            aria-label="任务截止日期"
          />
        </div>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>截止时间（可选）</span>
          <TimeInput hourCycle={24}

            value={tskDueTime}
            onValueChange={value => setTskDueTime(value ?? '')}
            aria-label="任务截止时间"
          />
        </div>
      </div>

      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>优先级</span>
          <SegmentedControl
            value={tskPriority}
            onValueChange={(v) => setTskPriority(v as CalendarTaskPriority)}
            options={[
              { value: 'low', label: '低' },
              { value: 'medium', label: '中' },
              { value: 'high', label: '高' },
            ]}
          />
        </div>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>截止前提醒</span>
          <Select
            options={REMINDER_OPTIONS}
            value={tskReminder}
            onValueChange={(value) => { if (value !== null) setTskReminder(value); }}
          />
        </div>
      </div>

      {draft?.editingTask && (
        <div className={styles.settingRow}>
          <span className={styles.settingTitle}>标记为已完成</span>
          <Switch aria-label="标记为已完成" checked={tskCompleted} onCheckedChange={setTskCompleted} />
        </div>
      )}

      <Field className={styles.field}>
        <FieldLabel className={styles.fieldLabel}>任务说明（可选）</FieldLabel>
        <Textarea aria-label="任务说明（可选）"

          rows={3}
          value={tskDesc}
          onValueChange={setTskDesc}
          placeholder="拆解步骤或提交要求…"
        />
      </Field>
    </>;
  };
  return { resolveFormContent };
}
