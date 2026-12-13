import { DatePicker } from '@lec-space/ui/date-picker';
import { Input } from '@lec-space/ui/input';
import { Select } from '@lec-space/ui/plain-select';
import { Switch } from '@lec-space/ui/plain-switch';
import { TimeInput } from '@lec-space/ui/time-input';
import type { CalendarMeetingSettings } from '@shared/calendar';
import { CalendarRecurrenceType as Frequency, CalendarWeekday } from '@shared/calendar-enums';
import styles from './Schedule.module.css';

export function meetingFormValues(event?: CalendarMeetingSettings | null) {
  return {
    recurrenceType: event?.recurrenceType ?? Frequency.NONE,
    recurrenceUntilDate: event?.recurrenceUntilDate ?? null,
    autoDocEnabled: event?.autoDocEnabled ?? false,
    autoDocCreateWeekday: event?.autoDocCreateWeekday ?? Number(CalendarWeekday.Wednesday),
    autoDocCreateTime: event?.autoDocCreateTime ?? '09:00',
    autoDocRootFolder: event?.autoDocRootFolder ?? '双周会',
    autoDocTitlePrefix: event?.autoDocTitlePrefix ?? '乐程双周会',
  };
}
type FormValues = ReturnType<typeof meetingFormValues>;
const frequencies = [
  { value: Frequency.NONE, label: '不重复' }, { value: Frequency.WEEKLY, label: '每周' },
  { value: Frequency.BIWEEKLY, label: '每两周' }, { value: Frequency.MONTHLY, label: '每月' },
];
const weekdays = Object.values(CalendarWeekday).map((value, index) => ({ value, label: '周' + '一二三四五六日'[index] }));

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 严格校验 YYYY-MM-DD 格式及真实日历日期，防止空值或非法日期渲染出 NaN 年 / NaN 月。 */
function parseValidDateParts(date: string): [number, number, number] | null {
  const match = ISO_DATE_PATTERN.exec(date.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return [year, month, day];
}

/** 归档预览使用当前表单的首次开会日期，后续场次按照实际改期日期生成。 */
export function MeetingSettingsFields({ date, canManageCalendar, values, onChange }: {
  date: string; canManageCalendar: boolean; values: FormValues; onChange: (next: FormValues) => void;
}) {
  const set = <K extends keyof FormValues>(key: K, value: FormValues[K]) => onChange({ ...values, [key]: value });
  const dateParts = parseValidDateParts(date);
  return <section className={styles.attendeeSection} aria-label="重复与会议文档">
    <label className={styles.field}>重复周期<Select aria-label="重复周期" options={frequencies} value={values.recurrenceType}
      onValueChange={value => value && set('recurrenceType', value as Frequency)} /></label>
    {values.recurrenceType !== Frequency.NONE && <label className={styles.field}>重复截止日期
      <DatePicker aria-label="重复截止日期" min={dateParts ? date : undefined} value={values.recurrenceUntilDate} clearable
        onValueChange={v => set('recurrenceUntilDate', v || null)} /></label>}
    {canManageCalendar && <label className={styles.inlineRow}><Switch aria-label="会前自动创建云文档" checked={values.autoDocEnabled}
      onCheckedChange={v => set('autoDocEnabled', v)} />会前自动创建云文档</label>}
    {canManageCalendar && values.autoDocEnabled && <>
      <div className={styles.fieldRow}>
        <label className={styles.field}>提前创建日<Select aria-label="提前创建日" options={weekdays}
          value={String(values.autoDocCreateWeekday)} onValueChange={v => v && set('autoDocCreateWeekday', Number(v))} /></label>
        <label className={styles.field}>北京时间<TimeInput aria-label="文档创建时间" hourCycle={24} value={values.autoDocCreateTime}
          onValueChange={v => v && set('autoDocCreateTime', v)} /></label>
      </div>
      <label className={styles.field}>根目录<Input aria-label="文档根目录" value={values.autoDocRootFolder}
        onValueChange={v => set('autoDocRootFolder', v)} /></label>
      <label className={styles.field}>标题前缀<Input aria-label="文档标题前缀" value={values.autoDocTitlePrefix}
        onValueChange={v => set('autoDocTitlePrefix', v)} /></label>
      {dateParts && <small>团队空间 / {values.autoDocRootFolder} / {dateParts[0]}年 / {dateParts[1]}月 / {values.autoDocTitlePrefix}-{dateParts[0]}.{dateParts[1]}.{dateParts[2]}</small>}
    </>}
  </section>;
}
