import { useState } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { DatePicker } from '@lec-space/ui/date-picker';
import { TimeInput } from '@lec-space/ui/time-input';
import type { CalendarEvent } from '@shared/calendar';
import { MeetingDocStatus } from '@shared/calendar-enums';
import { orbitServerApi } from '@/services/orbitServerApi';
import { useCalendarStore } from '@/stores/useCalendarStore';
import { openMeetingDocument } from '@/services/meetingDocument';
import type { useScheduleConfirmation } from './useScheduleConfirmation';
import styles from './Schedule.module.css';

export interface OccurrenceTimesState {
  startDate: string;
  endDate: string;
  startTime: string;
  endTime: string;
}

const DAY_MS = 86_400_000;

function parseDateUtcMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

function addDaysUtc(date: string, days: number): string {
  return new Date(parseDateUtcMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** 调整场次开始日期时保留原跨天时长，避免跨天会议向后改期被压缩成单天。 */
export function shiftOccurrenceStartDate(
  times: OccurrenceTimesState,
  nextStartDate: string,
): OccurrenceTimesState {
  const startMs = parseDateUtcMs(times.startDate);
  const endMs = parseDateUtcMs(times.endDate);
  let durationDays = 0;
  if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
    durationDays = Math.round((endMs - startMs) / DAY_MS);
  }
  return {
    ...times,
    startDate: nextStartDate,
    endDate: addDaysUtc(nextStartDate, durationDays),
  };
}

/** 校验单次场次改期起止时间，同日非全天会议须保证结束时间晚于开始时间。 */
export function validateOccurrenceTimes(times: OccurrenceTimesState, allDay: boolean): string | null {
  if (times.endDate < times.startDate) {
    return '结束日期不能早于开始日期';
  }
  if (!allDay && times.endDate === times.startDate && times.endTime <= times.startTime) {
    return '同一天的结束时间必须晚于开始时间';
  }
  return null;
}

/** 所有操作均绑定卡片的场次 ID。取消需要确认，改期保留当前文档链接。 */
export function MeetingOccurrenceCard({ event, editable, canManageCalendar, close, confirm }: {
  confirm: ReturnType<typeof useScheduleConfirmation>['confirm'];
  event: CalendarEvent; editable: boolean; canManageCalendar: boolean; close: () => void;
}) {
  const id = event.occurrenceId!;
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [times, setTimes] = useState<OccurrenceTimesState>({
    startDate: event.startDate,
    endDate: event.endDate,
    startTime: event.startTime,
    endTime: event.endTime,
  });

  async function save(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
      await useCalendarStore.getState().syncStudioEvents();
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  const handleSaveTimes = () => {
    const validationError = validateOccurrenceTimes(times, event.allDay);
    if (validationError) {
      setError(validationError);
      return;
    }
    void save(() => orbitServerApi.changeStudioOccurrence(id, times));
  };

  const due = event.autoDocDueAt && new Date(event.autoDocDueAt).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit',
  });
  return <div className={styles.popoverCardMeta}>
    {event.linkedDoc && <><strong>{event.linkedDoc.title}</strong><Button size="sm" disabled={busy} onClick={async () => {
      try {
        await openMeetingDocument(event.linkedDoc!.pageUrl);
      } catch (e) {
        setError(e instanceof Error ? e.message : '打开会议文档失败');
      }
    }}>打开会议文档</Button></>}
    {event.autoDocEnabled && !event.linkedDoc && due && <span>会议文档预计于 {due}（北京时间）自动生成</span>}
    {event.docError && <span role="alert">{event.docError}</span>}
    {canManageCalendar && (!event.linkedDoc || event.docStatus === MeetingDocStatus.FAILED) &&
      <Button size="sm" disabled={busy} onClick={() => void save(() => orbitServerApi.generateMeetingDocument(id))}>
        {event.docStatus === MeetingDocStatus.FAILED ? '重试生成' : '立即生成文档'}</Button>}
    {editable && <div className={styles.inlineRow}>
      <Button size="sm" disabled={busy} onClick={() => setEditing(v => !v)}>调整本次时间</Button>
      <Button size="sm" variant="destructive" disabled={busy} onClick={() => confirm('取消本次日程',
        `取消 ${event.startDate} 的「${event.title}」？`, () => save(() => orbitServerApi.changeStudioOccurrence(id, { cancelled: true })))}>取消本次</Button>
    </div>}
    {editable && editing && <>
      <DatePicker aria-label="本次开始日期" value={times.startDate} clearable={false} onValueChange={v => {
        if (v) setTimes((prev) => shiftOccurrenceStartDate(prev, v));
      }} />
      <DatePicker aria-label="本次结束日期" value={times.endDate} min={times.startDate} clearable={false} onValueChange={v => v && setTimes({ ...times, endDate: v })} />
      {!event.allDay && <>
        <TimeInput aria-label="本次开始时间" hourCycle={24} value={times.startTime} onValueChange={v => v && setTimes({ ...times, startTime: v })} />
        <TimeInput aria-label="本次结束时间" hourCycle={24} value={times.endTime} onValueChange={v => v && setTimes({ ...times, endTime: v })} />
      </>}
      <Button size="sm" disabled={busy} onClick={handleSaveTimes}>保存本次时间</Button>
    </>}
    {error && <span role="alert">{error}</span>}
  </div>;
}
