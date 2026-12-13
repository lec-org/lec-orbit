import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { SsoAuthGuard } from '../../common/guards/sso-auth.guard.js';
import type { AuthUser } from '../auth/auth.types.js';
import { StudioCalendarService } from './studio-calendar.service.js';

import { AttendeeReply, CalendarRecurrenceType } from './calendar.enums.js';
import { CalendarOccurrenceService } from './calendar-occurrence.service.js';

const UuidSchema = z.string().uuid('无效的日程 ID');

/** 严格校验真实日历日期（拒绝 2026-02-31 等伪造日期）。 */
function isValidCalendarDate(val: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(val);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

const DateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期须为 YYYY-MM-DD')
  .refine(isValidCalendarDate, '无效的日历日期');

const TimeSchema = z
  .string()
  .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, '时间须为 00:00–23:59 格式的 HH:mm');

const UserIdItemSchema = z.string().trim().min(1).max(128);
const GradeSchema = z.number().int().min(2015).max(2099);

const ListQuerySchema = z.object({
  from: DateOnlySchema.optional(),
  to: DateOnlySchema.optional(),
});

const pathPart = z.string().trim().min(1).max(100).regex(/^[^/\\\\\u0000-\u001f]+$/u, '目录或标题不能包含分隔符');
const settings = {
  recurrenceType: z.enum(CalendarRecurrenceType).optional(),
  recurrenceInterval: z.number().int().min(1).max(52).optional(),
  recurrenceWeekday: z.number().int().min(1).max(7).nullable().optional(),
  recurrenceUntilDate: DateOnlySchema.nullable().optional(),
  autoDocEnabled: z.boolean().optional(),
  autoDocCreateWeekday: z.number().int().min(1).max(7).optional(),
  autoDocCreateTime: TimeSchema.optional(),
  autoDocRootFolder: pathPart.optional(),
  autoDocTitlePrefix: pathPart.optional(),
  autoDocSectionPrompts: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
};
const OccurrenceChangeSchema = z.object({
  startDate: DateOnlySchema.optional(), endDate: DateOnlySchema.optional(),
  startTime: TimeSchema.optional(), endTime: TimeSchema.optional(), cancelled: z.literal(true).optional(),
}).strict().refine(v => Object.keys(v).length > 0 && (!v.cancelled || Object.keys(v).length === 1), '请选择改期或取消');

const CreateStudioEventSchema = z
  .object({
    ...settings,
    title: z.string().trim().min(1, '请输入日程标题').max(120),
    description: z.string().max(1000).optional(),
    location: z.string().max(120).optional(),
    allDay: z.boolean().optional(),
    startDate: DateOnlySchema,
    endDate: DateOnlySchema.optional(),
    startTime: TimeSchema.optional(),
    endTime: TimeSchema.optional(),
    reminderMinutes: z.number().int().min(0).max(1440).nullable().optional(),
    attendeeUserIds: z.array(UserIdItemSchema).max(200).optional(),
    attendeeGrades: z.array(GradeSchema).max(20).optional(),
  })
  .refine((v) => !v.endDate || v.endDate >= v.startDate, '结束日期不能早于开始日期');

const UpdateStudioEventSchema = z
  .object({
    ...settings,
    title: z.string().trim().min(1, '日程标题不能为空').max(120).optional(),
    description: z.string().max(1000).optional(),
    location: z.string().max(120).optional(),
    allDay: z.boolean().optional(),
    startDate: DateOnlySchema.optional(),
    endDate: DateOnlySchema.optional(),
    startTime: TimeSchema.optional(),
    endTime: TimeSchema.optional(),
    reminderMinutes: z.number().int().min(0).max(1440).nullable().optional(),
    attendeeUserIds: z.array(UserIdItemSchema).max(200).optional(),
    attendeeGrades: z.array(GradeSchema).max(20).optional(),
  })
  .refine(
    (v) => !v.startDate || !v.endDate || v.endDate >= v.startDate,
    '结束日期不能早于开始日期',
  );

const RsvpSchema = z.object({
  status: z.enum(AttendeeReply),
});

const BusyScheduleSnapshotSchema = z.object({
  scheduleName: z.string().max(100),
  startDate: DateOnlySchema,
  totalWeeks: z.number().int().min(1).max(30),
  weekStartDay: z.number().int().min(1).max(7),
  slots: z
    .array(
      z.object({
        section: z.number().int().min(1).max(24),
        startTime: TimeSchema,
        endTime: TimeSchema,
      }),
    )
    .max(30),
  courses: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        name: z.string().min(1).max(120),
        color: z.string().max(32).default('#6366F1'),
        meetings: z
          .array(
            z.object({
              id: z.string().min(1).max(100),
              dayOfWeek: z.number().int().min(1).max(7),
              startSection: z.number().int().min(1).max(24),
              endSection: z.number().int().min(1).max(24),
              weeks: z.array(z.number().int().min(1).max(30)).max(30),
              location: z.string().max(120).default(''),
              teacher: z.string().max(80).default(''),
            }),
          )
          .max(30),
      }),
    )
    .max(120),
});

const BusyPersonalEventSchema = z.object({
  id: z.string().min(1).max(100),
  title: z.string().min(1).max(120),
  location: z.string().max(120).default(''),
  allDay: z.boolean().default(false),
  startDate: DateOnlySchema,
  endDate: DateOnlySchema,
  startTime: TimeSchema.default('09:00'),
  endTime: TimeSchema.default('10:00'),
  color: z.string().max(32).default('#2563EB'),
  calendarName: z.string().max(60).default('个人日程'),
});

const UpsertFreeBusySnapshotSchema = z.object({
  schedule: BusyScheduleSnapshotSchema.nullable().default(null),
  personalEvents: z.array(BusyPersonalEventSchema).max(500).default([]),
});

const QueryFreeBusySchema = z
  .object({
    date: DateOnlySchema,
    userIds: z.array(UserIdItemSchema).max(60).optional(),
    grades: z.array(GradeSchema).max(10).optional(),
    excludeEventId: z.string().uuid().optional(),
  })
  .refine(
    (v) => (v.userIds?.length ?? 0) > 0 || (v.grades?.length ?? 0) > 0,
    '请至少指定一名成员或一个年级进行忙闲查询',
  );

/** 工作室共享日历与成员公开忙闲接口（全员可读可发起，仅发起人或日历管理员可修改/删除）。 */
@Controller('api/v1/studio-calendar')
@UseGuards(SsoAuthGuard)
export class StudioCalendarController {
  constructor(private readonly service: StudioCalendarService, private readonly occurrences: CalendarOccurrenceService) {}

  @Patch('occurrences/:id')
  changeOccurrence(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.occurrences.synchronize(UuidSchema.parse(id), user, OccurrenceChangeSchema.parse(body));
  }

  @Post('occurrences/:id/document')
  @HttpCode(HttpStatus.OK)
  generateDocument(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.occurrences.synchronize(UuidSchema.parse(id), user);
  }

  @Get('events')
  async list(@CurrentUser() user: AuthUser, @Query() rawQuery: Record<string, unknown>) {
    const query = ListQuerySchema.parse(rawQuery);
    const items = await this.service.list(query, user);
    return { items };
  }

  @Post('events')
  @HttpCode(HttpStatus.CREATED)
  create(@CurrentUser() user: AuthUser, @Body() rawBody: unknown) {
    const input = CreateStudioEventSchema.parse(rawBody);
    return this.service.create(user, input);
  }

  @Patch('events/:id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() rawBody: unknown,
  ) {
    const input = UpdateStudioEventSchema.parse(rawBody);
    return this.service.update(user, UuidSchema.parse(id), input);
  }

  @Post('events/:id/rsvp')
  @HttpCode(HttpStatus.OK)
  rsvp(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() rawBody: unknown,
  ) {
    const { status } = RsvpSchema.parse(rawBody);
    return this.service.rsvp(user, UuidSchema.parse(id), status);
  }

  @Delete('events/:id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.softDelete(user, UuidSchema.parse(id));
  }

  @Put('freebusy/snapshot')
  @HttpCode(HttpStatus.OK)
  upsertFreeBusySnapshot(@CurrentUser() user: AuthUser, @Body() rawBody: unknown) {
    const input = UpsertFreeBusySnapshotSchema.parse(rawBody);
    return this.service.upsertFreeBusySnapshot(user, input);
  }

  @Post('freebusy/query')
  @HttpCode(HttpStatus.OK)
  queryFreeBusy(@Body() rawBody: unknown) {
    const input = QueryFreeBusySchema.parse(rawBody);
    return this.service.queryFreeBusy(input);
  }
}
