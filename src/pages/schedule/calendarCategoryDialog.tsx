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


export type CalendarManageTab = 'local' | 'subscribe' | 'import';

export interface CategoryEditorDraft {
  initialTab?: CalendarManageTab;
  editingCategory?: CalendarCategory | null;
  editingSubscription?: CalendarSubscription | null;
}

interface CategoryEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft?: CategoryEditorDraft | null;
  onSaveCategory: (input: SaveCalendarCategoryInput) => Promise<void>;
  onDeleteCategory: (categoryId: string) => Promise<void>;
  onSaveSubscription: (input: SaveCalendarSubscriptionInput) => Promise<void>;
  onRefreshSubscription: (subscriptionId: string) => Promise<void>;
  onDeleteSubscription: (subscriptionId: string) => Promise<void>;
  onImportIcsFile: (input: ImportIcsFileInput) => Promise<ImportIcsFileResult>;
}

const PRESET_SUBSCRIPTIONS = [
  {
    label: 'Apple 中国节日与节气',
    name: '中国传统节日与节气',
    url: 'https://calendars.icloud.com/holidays/cn_zh.ics',
    color: '#EC4899',
  },
] as const;

export function CategoryEditorDialog({
  open,
  onOpenChange,
  draft,
  onSaveCategory,
  onDeleteCategory,
  onSaveSubscription,
  onRefreshSubscription,
  onDeleteSubscription,
  onImportIcsFile,
}: CategoryEditorDialogProps): JSX.Element {
  const { confirm, dialog } = useScheduleConfirmation();
  const editingCategory = draft?.editingCategory ?? null;
  const editingSubscription = draft?.editingSubscription ?? null;
  const isEditing = Boolean(editingCategory || editingSubscription);

  const [tab, setTab] = useState<CalendarManageTab>('local');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [color, setColor] = useState<string>(CALENDAR_COLOR_PALETTE[2]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    setError(null);
    if (editingCategory) {
      setTab('local');
      setName(editingCategory.name);
      setUrl('');
      setColor(editingCategory.color);
    } else if (editingSubscription) {
      setTab('subscribe');
      setName(editingSubscription.name);
      setUrl(editingSubscription.url);
      setColor(editingSubscription.color);
    } else {
      setTab(draft?.initialTab ?? 'local');
      setName('');
      setUrl('');
      setColor(CALENDAR_COLOR_PALETTE[Math.floor(Math.random() * CALENDAR_COLOR_PALETTE.length)]!);
    }
  }, [open, draft, editingCategory, editingSubscription]);

  const handleSubmitLocal = async () => {
    if (!name.trim()) {
      setError('请输入日历名称');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await onSaveCategory({
        id: editingCategory?.id,
        name: name.trim(),
        color,
        visible: editingCategory?.visible ?? true,
      });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存日历失败');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitSubscribe = async () => {
    const isBuiltinHoliday = editingSubscription?.kind === CalendarSubscriptionSource.CnHoliday;
    if (!isBuiltinHoliday && !url.trim()) {
      setError('请输入 https:// 或 webcal:// 日历订阅链接');
      return;
    }
    const finalName = name.trim() || (isBuiltinHoliday ? '中国法定节假日与调休' : '外部订阅日历');
    setError(null);
    setBusy(true);
    try {
      await onSaveSubscription({
        id: editingSubscription?.id,
        name: finalName,
        url: isBuiltinHoliday ? editingSubscription.url : url.trim(),
        color,
        visible: editingSubscription?.visible ?? true,
      });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '拉取订阅日历失败，请检查链接是否可访问');
    } finally {
      setBusy(false);
    }
  };

  const handleImportFile = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await onImportIcsFile({
        name: name.trim() || undefined,
        color,
      });
      if (!res.canceled) {
        onOpenChange(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入 .ics 文件失败');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    setError(null);
    setBusy(true);
    try {
      if (editingCategory && !editingCategory.isBuiltin) {
        await onDeleteCategory(editingCategory.id);
        onOpenChange(false);
      } else if (editingSubscription && !editingSubscription.isBuiltin) {
        await onDeleteSubscription(editingSubscription.id);
        onOpenChange(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusy(false);
    }
  };

  const resolveDialogTitle = () => {
    if (editingCategory) {
      return '编辑本地日历';
    }
    if (editingSubscription) {
      return '管理订阅日历';
    }
    return '添加日历';
  };
  const dialogTitle = resolveDialogTitle();

  const resolveDialogDesc = () => {
    if (tab === 'subscribe') {
      return '订阅外部 .ics / webcal:// 日历（支持 Apple 日历、校历、赛事安排），自动只读同步。';
    }
    if (tab === 'import') {
      return '从本机导入 .ics 文件生成独立本地日历，导入后的日程可自由编辑。';
    }
    return '新建本地日程分类（如比赛、社团、面试），新建日程时可选归属并在图层中独立显隐或删除。';
  };
  const dialogDesc = resolveDialogDesc();

  const resolvePlaceholder = () => {
    if (tab === 'subscribe') {
      return '例如：中国传统节日与节气 / 学校校历';
    }
    if (tab === 'import') {
      return '留空则使用 .ics 内部日历名';
    }
    return '例如：竞赛项目 / 社团活动 / 面试安排';
  };
  return (
    <OrbitModalDialog
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      transitionKey={tab}
      title={dialogTitle}
      description={dialogDesc}
    >
      <div className={styles.dialogContainer}>
        <div className={styles.dialogBody}>
          {!isEditing && (
            <SegmentedControl
              value={tab}
              onValueChange={(v) => {
                setTab(v as CalendarManageTab);
                setError(null);
              }}
              options={[
                { value: 'local', label: '本地日历' },
                { value: 'subscribe', label: '订阅 URL' },
                { value: 'import', label: '导入 .ics' },
              ]}
            />
          )}

          {tab === 'subscribe' && editingSubscription?.kind !== CalendarSubscriptionSource.CnHoliday && (
            <>
              <Field className={styles.field}>
                <FieldLabel className={styles.fieldLabel}>订阅地址（https:// 或 webcal://）*</FieldLabel>
                <Input aria-label="订阅地址（https:// 或 webcal://）*"

                  value={url}
                  onValueChange={setUrl}
                  placeholder="https://.../*.ics 或 webcal://..."
                />
              </Field>

              {!editingSubscription && (
                <div className={styles.field}>
                  <span className={styles.fieldLabel}>常用公开订阅快捷填入</span>
                  <div className={styles.inlineRow}>
                    {PRESET_SUBSCRIPTIONS.map((preset) => (
                      <Button
                        key={preset.url}
                        variant="default"
                        size="sm"
                        icon={<Globe size={12} />}
                        onClick={() => {
                          setName(preset.name);
                          setUrl(preset.url);
                          setColor(preset.color);
                          setError(null);
                       }}
                      >
                        {preset.label}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {editingSubscription?.kind === CalendarSubscriptionSource.CnHoliday && (
            <Callout tone="info">
              全员默认订阅的中国法定节假日与调休源，首次进入自动拉取并持久化到本地，之后每 7 天自动同步更新；放假日自动标「休」并跳过上课提醒，补班日标「班」。
            </Callout>
          )}

          <Field className={styles.field}>
            <FieldLabel className={styles.fieldLabel}>
              {tab === 'import' ? '导入后日历名称（留空自动读取文件）' : '日历名称 *'}
            </FieldLabel>
            <Input
              value={name}
              onValueChange={setName}
              placeholder={
                resolvePlaceholder()
              }
            />
          </Field>

          <div className={styles.field}>
            <span className={styles.fieldLabel}>日历色标</span>
            <OrbitColorSwatchPicker
              colors={CALENDAR_COLOR_PALETTE}
              value={color}
              onValueChange={setColor}
              aria-label="选择日历色标"
            />
          </div>

          {editingSubscription?.lastError && (
            <Callout tone="info">上次同步提示：{editingSubscription.lastError}</Callout>
          )}
          {error && <Callout tone="danger">{error}</Callout>}
        </div>

        <div className={styles.dialogFooter}>
          <div>
            {editingCategory && !editingCategory.isBuiltin && (
              <Button
                variant="destructive"
                size="sm"
                icon={<Trash2 size={13} />}
                aria-busy={busy} disabled={busy}
                onClick={() => confirm('删除日历', '该日历分组将删除，其中的日程将移入个人日程。', handleDelete)}
              >
                删除日历
              </Button>
            )}
            {editingSubscription && !editingSubscription.isBuiltin && (
              <Button
                variant="destructive"
                size="sm"
                icon={<Trash2 size={13} />}
                aria-busy={busy} disabled={busy}
                onClick={() => confirm('退订日历', '将删除该订阅及已同步的日程。', handleDelete)}
              >
                退订删除
              </Button>
            )}
            {editingSubscription?.isBuiltin && (
              <Button
                variant="default"
                size="sm"
                icon={<RefreshCw size={13} />}
                aria-busy={busy} disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onRefreshSubscription(editingSubscription.id);
                    onOpenChange(false);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : '同步失败');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                立即同步
              </Button>
            )}
          </div>

          <div className={styles.dialogFooterRight}>
            <Button variant="default" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            {tab === 'local' && (
              <Button
                variant="primary"
                aria-busy={busy}
                disabled={!name.trim() || busy}
                onClick={() => void handleSubmitLocal()}
              >
                {editingCategory ? '保存修改' : '创建日历'}
              </Button>
            )}
            {tab === 'subscribe' && (
              <Button
                variant="primary"
                icon={<Download size={14} />}
                aria-busy={busy}
                disabled={(
                  editingSubscription?.kind === CalendarSubscriptionSource.CnHoliday
                    ? !name.trim()
                    : !url.trim()
                ) || busy}
                onClick={() => void handleSubmitSubscribe()}
              >
                {editingSubscription ? '保存设置' : '订阅并同步'}
              </Button>
            )}
            {tab === 'import' && (
              <Button
                variant="primary"
                icon={<Upload size={14} />}
                aria-busy={busy} disabled={busy}
                onClick={() => void handleImportFile()}
              >
                选择 .ics 文件并导入
              </Button>
            )}
          </div>
        </div>
      </div>
      {dialog}
    </OrbitModalDialog>
  );
}

// ── 3. 单日全部事项详情弹窗（月视图点开更多 / 课程胶囊） ───────────────────

