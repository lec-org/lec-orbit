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

import { useEventTaskEditorDialogPart1 } from './dialogs/event-task-editor/useEventTaskEditorForm';
import { useEventTaskEditorDialogPart2 } from './dialogs/event-task-editor/useEventTaskEditorSubmit';
import { useEventTaskEditorDialogPart3 } from './dialogs/event-task-editor/EventTaskEditorForm';
import { useEventTaskEditorDialogPart4 } from './dialogs/event-task-editor/EventTaskEditorFooter';
export type { ItemEditorDraft, EditorCurrentUser } from './calendarDialogsShared';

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
      setError(err instanceof Error ? err.message : '同步订阅日历失败，请检查链接能否打开');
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
      return '可通过 .ics 或 webcal:// 订阅 Apple 日历、校历和赛事安排。日程会自动同步，只能查看。';
    }
    if (tab === 'import') {
      return '导入后会新建一个本地日历，其中的日程可以编辑。';
    }
    return '新建日程时可以选择所属日历。自建日历可以单独显示、隐藏或删除。';
  };
  const dialogDesc = resolveDialogDesc();

  const resolvePlaceholder = () => {
    if (tab === 'subscribe') {
      return '例如：中国传统节日与节气 / 学校校历';
    }
    if (tab === 'import') {
      return '留空则使用 .ics 文件中的日历名称';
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
                  <span className={styles.fieldLabel}>选择公开日历，自动填写订阅信息</span>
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
              所有成员默认订阅中国法定节假日与调休安排。首次打开时自动保存到本机，之后每 7 天同步一次。放假日标「休」，不发送上课提醒；补班日标「班」。
            </Callout>
          )}

          <Field className={styles.field}>
            <FieldLabel className={styles.fieldLabel}>
              {tab === 'import' ? '日历名称（选填）' : '日历名称 *'}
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
                onClick={() => confirm('删除日历', '删除此日历后，其中的日程将移至「个人日程」。', handleDelete)}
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
                退订并删除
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

