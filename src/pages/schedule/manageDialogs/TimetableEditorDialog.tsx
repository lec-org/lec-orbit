import { Field, FieldLabel } from '@lec-space/ui/field';
import { useScheduleConfirmation } from '../useScheduleConfirmation';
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
import styles from '../Schedule.module.css';

// ── 1. 已添课程管理弹窗 ────────────────────────────────────────────────────


interface TimetableEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  timetable: ScheduleTimetable;
  onSave: (input: {
    id: string;
    name: string;
    fixedDurationEnabled: boolean;
    defaultDurationMinutes: number;
    slots: TimetableSlot[];
  }) => Promise<void>;
}

export function TimetableEditorDialog({
  open,
  onOpenChange,
  timetable,
  onSave,
}: TimetableEditorDialogProps): JSX.Element {
  const [name, setName] = useState(timetable.name);
  const [fixedDurationEnabled, setFixedDurationEnabled] = useState(timetable.fixedDurationEnabled);
  const [defaultDurationMinutes, setDefaultDurationMinutes] = useState(
    timetable.defaultDurationMinutes,
  );
  const [slots, setSlots] = useState<TimetableSlot[]>(timetable.slots);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(timetable.name);
    setFixedDurationEnabled(timetable.fixedDurationEnabled);
    setDefaultDurationMinutes(timetable.defaultDurationMinutes);
    setSlots(timetable.slots.map((s) => ({ ...s })));
  }, [open, timetable]);

  const handleStartChange = (section: number, newStart: string) => {
    setSlots((prev) =>
      applyFixedDurationToSlot(prev, section, newStart, defaultDurationMinutes, fixedDurationEnabled),
    );
  };

  const handleEndChange = (section: number, newEnd: string) => {
    setSlots((prev) => prev.map((s) => (s.section === section ? { ...s, endTime: newEnd } : s)));
  };

  const handleDurationChange = (minutes: number) => {
    const safe = Math.max(15, Math.min(180, minutes));
    setDefaultDurationMinutes(safe);
    if (fixedDurationEnabled) {
      setSlots((prev) =>
        prev.map((s) => ({
          ...s,
          endTime: addMinutesToTime(s.startTime, safe),
        })),
      );
    }
  };

  const handleAddSlot = () => {
    if (slots.length >= 24) return;
    const last = slots[slots.length - 1];
    const nextSection = (last?.section ?? 0) + 1;
    const startTime = last ? addMinutesToTime(last.endTime, 5) : '08:00';
    setSlots((prev) => [
      ...prev,
      {
        section: nextSection,
        startTime,
        endTime: addMinutesToTime(startTime, defaultDurationMinutes),
      },
    ]);
  };

  const handleRemoveLast = (section: number) => {
    if (slots.length <= 1) return;
    setSlots((prev) =>
      prev
        .filter((s) => s.section !== section)
        .map((s, idx) => ({ ...s, section: idx + 1 })),
    );
  };

  const handleResetSwpu = () => {
    setFixedDurationEnabled(true);
    setDefaultDurationMinutes(45);
    setSlots(SWPU_CHENGDU_DEFAULT_SLOTS.map((s) => ({ ...s })));
  };

  const handleSubmit = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await onSave({
        id: timetable.id,
        name: name.trim() || timetable.name,
        fixedDurationEnabled,
        defaultDurationMinutes,
        slots,
      });
      onOpenChange(false);
      notifyToast({ tone: 'success', title: '时间表已保存' });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '保存时间表失败',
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
      title="编辑时间表"
      description="24 小时制，开启「固定上课时长」后修改上课时间会自动联动下课时间。"
    >
      <div className={styles.dialogContainer}>
        <div className={styles.dialogBody}>
        <Field className={styles.field}>
          <FieldLabel className={styles.fieldLabel}>时间表名称</FieldLabel>
          <Input aria-label="时间表名称"  value={name} onValueChange={setName} />
        </Field>

        <div className={styles.settingRow}>
          <div className={styles.settingMeta}>
            <span className={styles.settingTitle}>固定上课时长</span>
            <span className={styles.settingDesc}>修改开始时间时自动按每节时长推算结束时间</span>
          </div>
          <Switch checked={fixedDurationEnabled} onCheckedChange={setFixedDurationEnabled} />
        </div>

        <div className={styles.settingRow}>
          <div className={styles.settingMeta}>
            <span className={styles.settingTitle}>每节课上课时长</span>
            <span className={styles.settingDesc}>西南石油大学标准单节时长为 45 分钟</span>
          </div>
          <div className={styles.inlineRow}>
            <span className={styles.stepperValue}>{defaultDurationMinutes} 分钟</span>
            <Stepper
              min={15}
              max={180}
              step={5}
              value={defaultDurationMinutes}
              onValueChange={value => { if (value !== null) handleDurationChange(value); }}
            />
          </div>
        </div>

        <div className={styles.inlineRow} style={{ justifyContent: 'space-between' }}>
          <span className={styles.fieldLabel}>共 {slots.length} 节（24 小时制）</span>
          <div className={styles.inlineRow}>
            <Button variant="default" size="sm" icon={<RotateCcw size={13} />} onClick={handleResetSwpu}>
              西柚默认预设
            </Button>
            <Button
              variant="default"
              size="sm"
              icon={<Plus size={13} />}
              disabled={slots.length >= 24}
              onClick={handleAddSlot}
            >
              添加节次
            </Button>
          </div>
        </div>

        <div className={styles.slotList}>
          {slots.map((slot) => (
            <div key={slot.section} className={styles.slotRow}>
              <span className={styles.slotLabel}>第 {slot.section} 节课</span>
              <TimeInput hourCycle={24}
                size="sm"

                value={slot.startTime}
                onValueChange={(v) => v && handleStartChange(slot.section, v)}
                aria-label={`第 ${slot.section} 节开始时间`}
              />
              <span className={styles.slotDash}>-</span>
              <TimeInput hourCycle={24}
                size="sm"

                value={slot.endTime}
                onValueChange={(v) => v && handleEndChange(slot.section, v)}
                aria-label={`第 ${slot.section} 节结束时间`}
              />
              <Button variant="ghost" size="sm"
                type="button"
                className={styles.iconBtn}
                disabled={slots.length <= 1}
                aria-label={`删除第 ${slot.section} 节`}
                onClick={() => handleRemoveLast(slot.section)}
              >
                <Trash2 size={13} />
              </Button>
            </div>
          ))}
        </div>
        </div>

        <div className={styles.dialogFooter}>
          <div className={styles.dialogFooterRight}>
            <Button variant="default" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button variant="primary" aria-busy={saving} disabled={saving} onClick={() => void handleSubmit()}>
              保存时间表
            </Button>
          </div>
        </div>
      </div>
    </OrbitModalDialog>
  );
}

// ── 3. 课表设置弹窗（开学日期、当前周联动、节数/周数、节假日、提醒） ─────────

