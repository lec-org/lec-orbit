import { Field, FieldLabel } from '@lec-space/ui/field';
import { useScheduleConfirmation } from './useScheduleConfirmation';
/**
 * 课程表配套管理弹窗集合（完整对标 WakeUp 拆解清单）：
 * 1. CourseListDialog（已添课程汇总、批量编辑删除、清空当前课表、添加课程）
 * 2. TimetableEditorDialog（编辑时间表、固定上课时长 45 分钟联动、24 小时制、增删节次与西柚预设还原）
 * 3. ScheduleSettingsDialog（课表数据、开学日期、每周起始日、当前周联动、节假日、节数/周数、课前提醒）
 * 4. ScheduleListDialog（多课表新建、切换、删除管理）
 * 5. ShareScheduleDialog（导出标准 .ics 日历 + 一键复制 Orbit 分享文本）
 */
import { useEffect, useState, type JSX } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { Checkbox } from '@lec-space/ui/plain-checkbox';
import { DatePicker } from '@lec-space/ui/date-picker';
import { OrbitModalDialog } from '@/components/ui';
import { Input } from '@lec-space/ui/input';
import { Callout } from '@lec-space/ui/callout';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Select } from '@lec-space/ui/plain-select';
import { Stepper } from '@lec-space/ui/stepper';
import { Switch } from '@lec-space/ui/plain-switch';
import { Tag } from '@lec-space/ui/tag';
import { TimeInput } from '@lec-space/ui/time-input';
import { Calendar, Check, Copy, Plus, RotateCcw, Trash2 } from 'lucide-react';
import {
  SWPU_CHENGDU_DEFAULT_SLOTS,
  addMinutesToTime,
  applyFixedDurationToSlot,
  computeStartDateFromWeek,
  computeWeekFromStartDate,
  getWeekdayName,
  type ScheduleCourseWithMeetings,
  type ScheduleDetail,
  type ScheduleSummary,
  type ScheduleTimetable,
  type TimetableSlot,
} from '@shared/schedule';
import { getOrbitClient } from '@/services/orbitClient';
import { notifyToast } from '@/services/orbitToast';
import styles from './Schedule.module.css';

// ── 1. 已添课程管理弹窗 ────────────────────────────────────────────────────

export { CourseListDialog } from './manageDialogs/CourseListDialog';
export { TimetableEditorDialog } from './manageDialogs/TimetableEditorDialog';

interface ScheduleSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  detail: ScheduleDetail;
  timetables: ScheduleTimetable[];
  onSave: (patch: {
    id: string;
    name: string;
    timetableId: string;
    startDate: string;
    weekStartDay: 1 | 7;
    totalWeeks: number;
    maxSections: number;
    reminderEnabled: boolean;
    reminderMinutes: number;
    holidays: string[];
  }) => Promise<void>;
  onOpenTimetable: () => void;
}

export function ScheduleSettingsDialog({
  open,
  onOpenChange,
  detail,
  timetables,
  onSave,
  onOpenTimetable,
}: ScheduleSettingsDialogProps): JSX.Element {
  const s = detail.schedule;
  const [name, setName] = useState(s.name);
  const [timetableId, setTimetableId] = useState(s.timetableId);
  const [startDate, setStartDate] = useState(s.startDate);
  const [weekStartDay, setWeekStartDay] = useState<1 | 7>(s.weekStartDay);
  const [totalWeeks, setTotalWeeks] = useState(s.totalWeeks);
  const [maxSections, setMaxSections] = useState(s.maxSections);
  const [reminderEnabled, setReminderEnabled] = useState(s.reminderEnabled);
  const [reminderMinutes, setReminderMinutes] = useState(s.reminderMinutes);
  const [holidays, setHolidays] = useState<string[]>(s.holidays);
  const [newHolidayDate, setNewHolidayDate] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(s.name);
    setTimetableId(s.timetableId);
    setStartDate(s.startDate);
    setWeekStartDay(s.weekStartDay);
    setTotalWeeks(s.totalWeeks);
    setMaxSections(s.maxSections);
    setReminderEnabled(s.reminderEnabled);
    setReminderMinutes(s.reminderMinutes);
    setHolidays(s.holidays);
    setNewHolidayDate('');
  }, [open, s]);

  const derivedCurrentWeek = Math.max(
    1,
    Math.min(totalWeeks, computeWeekFromStartDate(startDate, new Date(), weekStartDay)),
  );

  const handleCurrentWeekChange = (nextWeek: number) => {
    setStartDate(computeStartDateFromWeek(nextWeek, new Date(), weekStartDay));
  };

  const handleAddHoliday = () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(newHolidayDate)) return;
    if (!holidays.includes(newHolidayDate)) {
      setHolidays((prev) => [...prev, newHolidayDate].sort());
    }
    setNewHolidayDate('');
  };

  const handleSubmit = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await onSave({
        id: s.id,
        name: name.trim() || s.name,
        timetableId,
        startDate,
        weekStartDay,
        totalWeeks: Math.max(1, Math.min(30, totalWeeks)),
        maxSections: Math.max(8, Math.min(24, maxSections)),
        reminderEnabled,
        reminderMinutes: Math.max(5, Math.min(60, reminderMinutes)),
        holidays,
      });
      onOpenChange(false);
      notifyToast({ tone: 'success', title: '课表设置已保存' });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '保存课表设置失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <OrbitModalDialog
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title="课表数据与设置"
      description="配置开学日期、当前周、作息时间表、节假日与课前提醒。"
    >
      <div className={styles.dialogContainer}>
        <div className={styles.dialogBody}>
        <div className={styles.fieldRow}>
          <Field className={styles.field}>
            <FieldLabel className={styles.fieldLabel}>课表名称</FieldLabel>
            <Input aria-label="课表名称"  value={name} onValueChange={setName} />
          </Field>
          <div className={styles.field}>
            <span className={styles.fieldLabel}>绑定上课时间表</span>
            <div className={styles.sectionRangeRow} style={{ gridTemplateColumns: 'minmax(0, 1fr) auto' }}>
              <Select
                options={timetables.map((tt) => ({ value: tt.id, label: tt.name }))}
                value={timetableId}
                onValueChange={(value) => { if (value !== null) setTimetableId(value); }}
              />
              <Button
                variant="default"
                size="sm"
                onClick={() => {
                  onOpenChange(false);
                  onOpenTimetable();
                }}
              >
                编辑
              </Button>
            </div>
          </div>
        </div>

        <div className={styles.fieldRow}>
          <div className={styles.field}>
            <span className={styles.fieldLabel}>开学日期（第 1 周第 1 天）</span>
            <DatePicker
              value={startDate}
              clearable={false}
              onValueChange={(v) => v && setStartDate(v)}
              aria-label="选择开学日期"
            />
          </div>
          <div className={styles.field}>
            <span className={styles.fieldLabel}>当前周（修改自动反推开学日期）</span>
            <Select
              options={Array.from({ length: totalWeeks }, (_, i) => ({
                value: String(i + 1),
                label: `第 ${i + 1} 周`,
              }))}
              value={String(derivedCurrentWeek)}
              onValueChange={(v) => { if (v === null) return; handleCurrentWeekChange(Number(v)); }}
            />
          </div>
        </div>

        <div className={styles.settingRow}>
          <div className={styles.settingMeta}>
            <span className={styles.settingTitle}>每周起始日</span>
            <span className={styles.settingDesc}>调整周视图第一列显示周一或周日</span>
          </div>
          <SegmentedControl
            value={String(weekStartDay)}
            onValueChange={(v) => setWeekStartDay(v === '7' ? 7 : 1)}
            options={[
              { value: '1', label: '周一' },
              { value: '7', label: '周日' },
            ]}
          />
        </div>

        <div className={styles.fieldRow}>
          <div className={styles.settingRow}>
            <div className={styles.settingMeta}>
              <span className={styles.settingTitle}>一天课程节数</span>
              <span className={styles.settingDesc}>8–24 节</span>
            </div>
            <div className={styles.inlineRow}>
              <span className={styles.stepperValue}>{maxSections} 节</span>
              <Stepper min={8} max={24} value={maxSections} onValueChange={value => { if (value !== null) setMaxSections(value); }} />
            </div>
          </div>
          <div className={styles.settingRow}>
            <div className={styles.settingMeta}>
              <span className={styles.settingTitle}>学期周数</span>
              <span className={styles.settingDesc}>1–30 周</span>
            </div>
            <div className={styles.inlineRow}>
              <span className={styles.stepperValue}>{totalWeeks} 周</span>
              <Stepper min={1} max={30} value={totalWeeks} onValueChange={value => { if (value !== null) setTotalWeeks(value); }} />
            </div>
          </div>
        </div>

        <div className={styles.settingRow}>
          <div className={styles.settingMeta}>
            <span className={styles.settingTitle}>课前系统提醒</span>
            <span className={styles.settingDesc}>节假日自动静默，上课前发送系统桌面通知</span>
          </div>
          <div className={styles.inlineRow}>
            {reminderEnabled && (
              <div style={{ width: 128 }}>
                <Select
                  options={[
                    { value: '5', label: '提前 5 分钟' },
                    { value: '10', label: '提前 10 分钟' },
                    { value: '15', label: '提前 15 分钟' },
                    { value: '20', label: '提前 20 分钟' },
                    { value: '30', label: '提前 30 分钟' },
                  ]}
                  value={String(reminderMinutes)}
                  onValueChange={(v) => { if (v === null) return; setReminderMinutes(Number(v)); }}
                />
              </div>
            )}
            <Switch checked={reminderEnabled} onCheckedChange={setReminderEnabled} />
          </div>
        </div>

        <div className={styles.field}>
          <span className={styles.fieldLabel}>节假日（表头显示「休」并自动跳过当日提醒与 .ics 导出）</span>
          <div className={styles.sectionRangeRow} style={{ gridTemplateColumns: 'minmax(0, 1fr) auto' }}>
            <DatePicker
              value={newHolidayDate}
              onValueChange={value => setNewHolidayDate(value ?? '')}
              placeholder="选择放假日期"
              aria-label="选择节假日日期"
            />
            <Button variant="default" size="sm" onClick={handleAddHoliday}>
              添加节假日
            </Button>
          </div>
          {holidays.length > 0 && (
            <div className={styles.holidayChips}>
              {holidays.map((d) => (
                <span key={d} className={styles.holidayChip}>
                  {d}
                  <Button variant="ghost" size="sm"
                    type="button"
                    className={styles.holidayChipRemove}
                    onClick={() => setHolidays((prev) => prev.filter((x) => x !== d))}
                  >
                    ×
                  </Button>
                </span>
              ))}
            </div>
          )}
        </div>
        </div>

        <div className={styles.dialogFooter}>
          <div className={styles.dialogFooterRight}>
            <Button variant="default" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button variant="primary" aria-busy={saving} disabled={saving} onClick={() => void handleSubmit()}>
              保存设置
            </Button>
          </div>
        </div>
      </div>
    </OrbitModalDialog>
  );
}

// ── 4. 多课表管理与新建弹窗 ────────────────────────────────────────────────

interface ScheduleListDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  schedules: ScheduleSummary[];
  onSelect: (id: string) => Promise<void>;
  onCreate: (name: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export function ScheduleListDialog({
  open,
  onOpenChange,
  schedules,
  onSelect,
  onCreate,
  onDelete,
}: ScheduleListDialogProps): JSX.Element {
  const { confirm, dialog } = useScheduleConfirmation();
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [selectingId, setSelectingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setDeletingId(null);
      setSelectingId(null);
    }
  }, [open]);

  const handleSelectSchedule = async (id: string, closeAfter: boolean) => {
    if (selectingId || deletingId) return;
    setSelectingId(id);
    try {
      await onSelect(id);
      if (closeAfter) onOpenChange(false);
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '切换课表失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setSelectingId(null);
    }
  };

  const handleCreate = async () => {
    const clean = newName.trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      await onCreate(clean);
      setNewName('');
      notifyToast({ tone: 'success', title: `已新建课表「${clean}」` });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '新建课表失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSchedule = async (item: ScheduleSummary) => {
    if (deletingId) return;
    setDeletingId(item.id);
    try {
      await onDelete(item.id);
      notifyToast({ tone: 'info', title: `已删除课表「${item.name}」` });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '删除课表失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <OrbitModalDialog
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title="管理课表"
      description="支持创建与切换多张课表（如不同学期、辅修或双学位课表）。"
    >
      <div className={styles.dialogBody}>
        <div className={styles.inlineRow}>
          <Input
            value={newName}
            onValueChange={setNewName}
            placeholder="输入新课表名称，如：2026春季课表"
          />
          <Button variant="primary" aria-busy={busy} disabled={busy} onClick={() => void handleCreate()}>
            新建
          </Button>
        </div>

        <div className={styles.previewList}>
          {schedules.map((item) => (
            <div key={item.id} className={styles.previewItem}>
              <div
                className={styles.previewItemLeft}
                style={{ flex: 1, cursor: 'pointer' }}
                onClick={() => void handleSelectSchedule(item.id, true)}
              >
                <div style={{ minWidth: 0 }}>
                  <div className={styles.previewItemTitle}>{item.name}</div>
                  <div className={styles.previewItemSub}>
                    {item.courseCount} 门课 · 开学 {item.startDate}
                  </div>
                </div>
              </div>
              <div className={styles.inlineRow}>
                {item.isActive ? (
                  <Tag tone="success">当前</Tag>
                ) : (
                  <Button
                    variant="default"
                    size="sm"
                    aria-busy={selectingId === item.id}
                    disabled={Boolean(selectingId || deletingId)}
                    icon={<Check size={13} />}
                    onClick={() => void handleSelectSchedule(item.id, false)}
                  >
                    切换
                  </Button>
                )}
                <Button size="sm" variant="destructive" disabled={Boolean(deletingId)} icon={<Trash2 size={13} />}
                  aria-label={'删除课表' + item.name} onClick={() => confirm('删除课表', `「${item.name}」及其中全部课程将永久删除。`, () => handleDeleteSchedule(item))} />
              </div>
            </div>
          ))}
        </div>
      </div>
      {dialog}
    </OrbitModalDialog>
  );
}

// ── 5. 分享当前课表 / 导出日历弹窗 ─────────────────────────────────────────

interface ShareScheduleDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  detail: ScheduleDetail;
}

export function ShareScheduleDialog({
  open,
  onOpenChange,
  detail,
}: ShareScheduleDialogProps): JSX.Element {
  const [busy, setBusy] = useState<'ics' | 'json' | null>(null);

  const handleExportIcs = async () => {
    setBusy('ics');
    try {
      const res = await getOrbitClient().schedule.exportIcs(detail.schedule.id);
      if (res.cancelled) return;
      if (res.ok) {
        notifyToast({
          tone: 'success',
          title: '已导出标准日历 (.ics)',
          description: res.filePath ? `保存至：${res.filePath}` : '可直接双击导入系统日历或飞书日历',
        });
        onOpenChange(false);
      } else {
        notifyToast({ tone: 'error', title: '导出失败', description: res.message });
      }
    } finally {
      setBusy(null);
    }
  };

  const handleCopyShare = async () => {
    setBusy('json');
    try {
      const res = await getOrbitClient().schedule.exportShareJson(detail.schedule.id);
      if (res.ok) {
        notifyToast({
          tone: 'success',
          title: '已复制课表分享内容',
          description: '好友在 Orbit 课表「导入 → 粘贴分享口令 / JSON」中粘贴即可同步整张课表。',
        });
        onOpenChange(false);
      } else {
        notifyToast({ tone: 'error', title: '复制分享失败', description: res.message });
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <OrbitModalDialog
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title="分享当前课表 / 导出日历"
      description={`课表「${detail.schedule.name}」· 共 ${detail.courses.length} 门课程`}
    >
      <div className={styles.dialogBody}>
        <div className={styles.settingRow}>
          <div className={styles.settingMeta}>
            <span className={styles.settingTitle}>导出标准日历 (.ics)</span>
            <span className={styles.settingDesc}>
              按单双周、跳周与节假日精准展开，可导入 Apple 日历 / 飞书日历 / Outlook
            </span>
          </div>
          <Button
            variant="primary"
            size="sm"
            icon={<Calendar size={14} />}
            aria-busy={busy === 'ics'} disabled={busy === 'ics'}
            onClick={() => void handleExportIcs()}
          >
            导出 .ics
          </Button>
        </div>

        <div className={styles.settingRow}>
          <div className={styles.settingMeta}>
            <span className={styles.settingTitle}>复制分享文本给同班同学</span>
            <span className={styles.settingDesc}>包含完整课程、时间段与作息时间表，免登录教务秒同步</span>
          </div>
          <Button
            variant="default"
            size="sm"
            icon={<Copy size={14} />}
            aria-busy={busy === 'json'} disabled={busy === 'json'}
            onClick={() => void handleCopyShare()}
          >
            复制分享
          </Button>
        </div>
      </div>
    </OrbitModalDialog>
  );
}
