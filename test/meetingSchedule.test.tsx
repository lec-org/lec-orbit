import { describe, expect, it, mock } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import * as clientCalendarEnums from '../src/shared/calendar-enums';
import * as serverCalendarEnums from '../server/src/modules/calendar/calendar.enums';
import * as clientBusinessEnums from '../src/shared/business-enums';
import * as serverBusinessEnums from '../server/src/common/business-enums';
import { CalendarRecurrenceType, MeetingDocStatus } from '../src/shared/calendar-enums';
import { CalendarEventSchema } from '../src/shared/calendar';
import { MeetingSettingsFields, meetingFormValues } from '../src/pages/schedule/MeetingSettingsFields';
import {
  MeetingOccurrenceCard,
  shiftOccurrenceStartDate,
  validateOccurrenceTimes,
} from '../src/pages/schedule/MeetingOccurrenceCard';
import {
  buildStudioMeetingSettingsPayload,
  validateStudioMeetingSettings,
} from '../src/pages/schedule/CalendarItemDialogs';
import { openMeetingDocument } from '../src/services/meetingDocument';

const event = CalendarEventSchema.parse({
  id: '场次', calendarId: '团队', title: '双周会', startDate: '2026-12-06', endDate: '2026-12-06', occurrenceId: '场次',
  autoDocEnabled: true, recurrenceType: CalendarRecurrenceType.BIWEEKLY, autoDocDueAt: '2026-12-02T09:00:00+08:00',
});

describe('周期日程的配置与场次卡片', () => {
  it('日程管理员看到归档预览，修改日期与前缀后同步更新；空或非法日期不渲染 NaN；成员只配置重复周期', () => {
    const values = meetingFormValues(event);
    const render = (date: string, canManageCalendar: boolean, title: string) => renderToStaticMarkup(
      <MeetingSettingsFields date={date} canManageCalendar={canManageCalendar} values={{ ...values, autoDocTitlePrefix: title }} onChange={() => {}} />,
    );
    expect(render('2026-12-06', true, '乐程双周会')).toContain('团队空间 / 双周会 / 2026年 / 12月 / 乐程双周会-2026.12.6');
    expect(render('2027-01-09', true, '评审')).toContain('团队空间 / 双周会 / 2027年 / 1月 / 评审-2027.1.9');
    // 空值或非法日期不应渲染出 NaN 年 / NaN 月
    expect(render('', true, '乐程双周会')).not.toContain('NaN');
    expect(render('2026-02-31', true, '乐程双周会')).not.toContain('NaN');
    expect(render('not-a-date', true, '乐程双周会')).not.toContain('团队空间');

    const member = render('2026-12-06', false, '评审');
    expect(member).toContain('重复周期');
    expect(member).not.toContain('文档创建时间');
  });

  it('按角色和场次状态提供预计生成时间、调整、取消、生成、重试及打开入口', () => {
    function render(canManageCalendar: boolean, overrides = {}) {
      return renderToStaticMarkup(<MeetingOccurrenceCard event={{ ...event, ...overrides }} canManageCalendar={canManageCalendar}
        editable={canManageCalendar} close={mock(() => {})} confirm={mock(() => {})} />);
    }
    expect(render(false)).toContain('预计于');
    expect(render(false)).not.toContain('立即生成文档');
    expect(render(true)).toContain('调整本次时间');
    expect(render(true)).toContain('取消本次');
    expect(render(true)).toContain('立即生成文档');
    expect(render(true, { docStatus: MeetingDocStatus.FAILED })).toContain('重试生成');
    const ready = render(false, { linkedDoc: { pageId: 'p', slugId: 's', title: '会议正文', pageUrl: '/team/p' } });
    expect(ready).toContain('会议正文');
    expect(ready).toContain('打开会议文档');
    expect(ready).not.toContain('预计于');
  });

  it('前端表单隐藏 autoDoc 字段时不提交非法隐藏值、不报错，仅关闭既有自动文档时发送 autoDocEnabled: false', () => {
    const disabledWithBadHidden = {
      ...meetingFormValues(),
      autoDocEnabled: false,
      autoDocRootFolder: '非法/根目录',
      autoDocTitlePrefix: '',
    };
    // 关闭状态下即使隐藏字段含非法字符也不报错，且不提交隐藏字段
    expect(
      validateStudioMeetingSettings({
        isStudioTarget: true,
        canManageCalendar: true,
        startDate: '2026-12-06',
        meetingSettings: disabledWithBadHidden,
      }),
    ).toBeNull();

    const payloadNew = buildStudioMeetingSettingsPayload({
      isStudioTarget: true,
      canManageCalendar: true,
      meetingSettings: disabledWithBadHidden,
      previouslyAutoDocEnabled: false,
      attendeeUserIds: [],
      attendeeGrades: [],
    });
    expect(payloadNew).not.toHaveProperty('autoDocEnabled');
    expect(payloadNew).not.toHaveProperty('autoDocRootFolder');
    expect(payloadNew).not.toHaveProperty('autoDocTitlePrefix');

    const payloadDisableExisting = buildStudioMeetingSettingsPayload({
      isStudioTarget: true,
      canManageCalendar: true,
      meetingSettings: disabledWithBadHidden,
      previouslyAutoDocEnabled: true,
      attendeeUserIds: [],
      attendeeGrades: [],
    });
    expect(payloadDisableExisting.autoDocEnabled).toBe(false);
    expect(payloadDisableExisting).not.toHaveProperty('autoDocRootFolder');

    // 开启状态校验非法根目录、空前缀与倒挂截止日期
    expect(
      validateStudioMeetingSettings({
        isStudioTarget: true,
        canManageCalendar: true,
        startDate: '2026-12-06',
        meetingSettings: { ...disabledWithBadHidden, autoDocEnabled: true },
      }),
    ).toContain('不能包含');
    expect(
      validateStudioMeetingSettings({
        isStudioTarget: true,
        canManageCalendar: true,
        startDate: '2026-12-06',
        meetingSettings: { ...meetingFormValues(), autoDocEnabled: true, autoDocTitlePrefix: '   ' },
      }),
    ).toContain('标题前缀');
    expect(
      validateStudioMeetingSettings({
        isStudioTarget: true,
        canManageCalendar: false,
        startDate: '2026-12-10',
        meetingSettings: {
          ...meetingFormValues(),
          recurrenceType: CalendarRecurrenceType.BIWEEKLY,
          recurrenceUntilDate: '2026-12-05',
        },
      }),
    ).toContain('截止日期');
  });

  it('跨天场次改期保持原跨天时长，并拦截同日非法结束时间', () => {
    const shifted = shiftOccurrenceStartDate(
      { startDate: '2026-12-05', endDate: '2026-12-07', startTime: '19:00', endTime: '21:00' },
      '2026-12-12',
    );
    expect(shifted.startDate).toBe('2026-12-12');
    expect(shifted.endDate).toBe('2026-12-14');

    expect(
      validateOccurrenceTimes(
        { startDate: '2026-12-12', endDate: '2026-12-12', startTime: '20:00', endTime: '19:00' },
        false,
      ),
    ).toContain('结束时间必须晚于开始时间');
    expect(
      validateOccurrenceTimes(
        { startDate: '2026-12-12', endDate: '2026-12-12', startTime: '20:00', endTime: '19:00' },
        true,
      ),
    ).toBeNull();
  });

  it('openMeetingDocument 拦截空路径、非法协议与跨域地址', async () => {
    await expect(openMeetingDocument('   ')).rejects.toThrow('会议文档地址无效');
    await expect(openMeetingDocument('javascript:alert(1)')).rejects.toThrow('协议不受支持');
    await expect(openMeetingDocument('https://evil.example.com/team/p')).rejects.toThrow('不属于 LecDoc 工作区');
  });

  it('前后端同名枚举（calendar.enums 与 business-enums）键值严格一致', () => {
    expect(Object.keys(clientCalendarEnums).sort()).toEqual(Object.keys(serverCalendarEnums).sort());
    for (const key of Object.keys(serverCalendarEnums) as Array<keyof typeof serverCalendarEnums>) {
      expect(clientCalendarEnums[key]).toEqual(serverCalendarEnums[key]);
    }

    const clientBiz = clientBusinessEnums as Record<string, Record<string, string>>;
    const serverBiz = serverBusinessEnums as Record<string, Record<string, string>>;
    const sharedNames = Object.keys(serverBiz).filter((name) => name in clientBiz);
    expect(sharedNames.length).toBeGreaterThan(10);
    for (const name of sharedNames) {
      expect(clientBiz[name]).toEqual(serverBiz[name]);
    }
  });
});
