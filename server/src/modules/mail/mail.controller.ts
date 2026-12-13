import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator.js';
import { PermissionsGuard } from '../../common/guards/permissions.guard.js';
import { SsoAuthGuard } from '../../common/guards/sso-auth.guard.js';
import { OrbitPermission, type AuthUser } from '../auth/auth.types.js';
import type { MailMessageStatus } from './entities/mail-message.entity.js';
import { isValidBannerThemeValue } from './mail-templates.js';
import { MailService } from './mail.service.js';

const UuidSchema = z.string().uuid('无效的邮件或批次 ID');

const EmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('请填写有效的邮箱地址'));

const OptionalEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .optional()
  .refine(
    (v) => !v || z.email().safeParse(v).success,
    { message: '回信邮箱格式无效' },
  )
  .transform((v) => (v && v.length > 0 ? v : undefined));

const TemplateCodeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9_-]{1,63}$/, '模板编码仅支持 2~64 位小写字母、数字、短横线或下划线');

const BannerThemeSchema = z
  .string()
  .trim()
  .max(256, '横幅配色表达式过长（最多 256 字符）')
  .refine((v) => isValidBannerThemeValue(v), {
    message: '横幅配色仅支持预设主题、#RRGGBB 纯色、多色 HEX 逗号列表或安全的 CSS linear/radial-gradient 表达式',
  });

const VariableDefSchema = z.object({
  key: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_]{1,40}$/, '变量键仅支持字母、数字与下划线'),
  label: z.string().trim().min(1, '变量中文名不能为空').max(40),
  placeholder: z.string().trim().max(120).optional(),
  sample: z.string().max(400).default(''),
  required: z.boolean().optional(),
  kind: z.enum(['text', 'textarea', 'url', 'boolean', 'select']).optional(),
  options: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  advanced: z.boolean().optional(),
  batchColumn: z.enum(['extra1', 'extra2']).optional(),
});

const InfoRowSchema = z.object({
  label: z.string().trim().min(1).max(32),
  value: z.string().trim().min(1).max(200),
});

const SaveTemplateSchema = z.object({
  code: TemplateCodeSchema.optional(),
  name: z.string().trim().min(1, '模板名称不能为空').max(80),
  description: z.string().trim().max(240).optional(),
  defaultTag: z.string().trim().max(64).optional(),
  bannerTheme: BannerThemeSchema.default('ocean'),
  bannerSubtitle: z.string().trim().min(1, '顶部小标不能为空').max(80),
  bannerSlogan: z.string().trim().min(1, '横幅主标语不能为空').max(120),
  subjectTemplate: z.string().trim().min(1, '邮件主题模板不能为空').max(200),
  bodyTemplate: z.string().trim().min(1, '邮件正文模板不能为空').max(10000),
  infoRows: z.array(InfoRowSchema).max(16).default([]),
  signature: z.string().trim().min(1, '落款署名不能为空').max(80),
  disclaimer: z.string().trim().max(500).optional(),
  variables: z.array(VariableDefSchema).max(30).default([]),
});

export const MailVarsSchema = z
  .record(z.string().max(64, '变量键名最长 64 字符'), z.unknown())
  .refine(
    (obj) =>
      Object.keys(obj).every(
        (k) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype',
      ),
    '模板变量键名包含不允许的保留字',
  )
  .refine((obj) => Object.keys(obj).length <= 60, '单封邮件最多允许 60 个模板变量')
  .refine(
    (obj) =>
      Object.values(obj).every((v) => {
        if (v === null || v === undefined) return true;
        try {
          const text = typeof v === 'string' ? v : JSON.stringify(v);
          return typeof text === 'string' && text.length <= 4000;
        } catch {
          return false;
        }
      }),
    '单个模板变量值长度不能超过 4000 字符',
  )
  .refine((obj) => {
    try {
      return Buffer.byteLength(JSON.stringify(obj), 'utf8') <= 32_768;
    } catch {
      return false;
    }
  }, '模板变量总大小不能超过 32KB');

const PreviewMailSchema = z.object({
  templateId: TemplateCodeSchema,
  subjectOverride: z.string().trim().max(200).optional(),
  vars: MailVarsSchema,
});

const SendMailSchema = z.object({
  idempotencyKey: z.string().trim().min(1, '必须提供幂等键 idempotencyKey').max(200),
  templateId: TemplateCodeSchema,
  toEmail: EmailSchema,
  toName: z.string().trim().max(64).optional(),
  subjectOverride: z.string().trim().max(200).optional(),
  replyTo: OptionalEmailSchema,
  tagName: z.string().trim().max(64).optional(),
  vars: MailVarsSchema,
});

const SendBatchMailSchema = z.object({
  batchKey: z.string().trim().min(1, '必须提供批次幂等前缀 batchKey').max(120),
  templateId: TemplateCodeSchema,
  replyTo: OptionalEmailSchema,
  tagName: z.string().trim().max(64).optional(),
  recipients: z
    .array(
      z.object({
        toEmail: EmailSchema,
        toName: z.string().trim().max(64).optional(),
        idempotencyKey: z.string().trim().max(200).optional(),
        subjectOverride: z.string().trim().max(200).optional(),
        vars: MailVarsSchema,
      }),
    )
    .min(1, '至少需要 1 位收件人')
    .max(1000, '单次批量发信最多支持 1000 位收件人'),
});

const StatusFilterSchema = z
  .enum(['pending', 'sending', 'sent', 'failed', 'dead', 'cancelled'])
  .optional();

/**
 * 工作室官方发信接口（需邮件管理权限）：
 * 支持独立模板库 CRUD、发前预览、单封/批量幂等入队、投递状态查询与死信重投。
 */
@Controller('api/v1/mail')
@UseGuards(SsoAuthGuard, PermissionsGuard)
@RequirePermissions(OrbitPermission.MailManage)
export class MailController {
  constructor(private readonly mailService: MailService) {}

  /**
   * 邮件模板库与官方发信队列属于工作室全局正式资源（直接触发真实外发），
   * 遵循受控测试账号单向隔离原则：允许已授权测试账号只读巡检与预览，但一律拒绝任何模板写操作与发信。
   */
  private assertWritable(user: AuthUser): void {
    if (user.isTestAccount) {
      throw new ForbiddenException('受控测试账号不可修改正式邮件模板或触发官方发信');
    }
  }

  @Get('status')
  async getStatus(@CurrentUser() user: AuthUser) {
    return { ...await this.mailService.getStatus(), readOnly: Boolean(user.isTestAccount) };
  }

  @Get('templates')
  async listTemplates() {
    return { items: await this.mailService.listTemplates() };
  }

  @Post('templates')
  @HttpCode(HttpStatus.CREATED)
  createTemplate(@CurrentUser() user: AuthUser, @Body() rawBody: unknown) {
    this.assertWritable(user);
    const input = SaveTemplateSchema.parse(rawBody);
    return this.mailService.createTemplate(input, {
      userId: user.userId,
      displayName: user.displayName || user.username,
      source: 'orbit-captain',
    });
  }

  @Put('templates/:code')
  @HttpCode(HttpStatus.OK)
  updateTemplate(
    @CurrentUser() user: AuthUser,
    @Param('code') code: string,
    @Body() rawBody: unknown,
  ) {
    this.assertWritable(user);
    const parsedCode = TemplateCodeSchema.parse(code);
    const input = SaveTemplateSchema.parse(rawBody);
    return this.mailService.upsertTemplate(parsedCode, input, {
      userId: user.userId,
      displayName: user.displayName || user.username,
      source: 'orbit-captain',
    });
  }

  @Delete('templates/:code')
  @HttpCode(HttpStatus.OK)
  deleteOrResetTemplate(@CurrentUser() user: AuthUser, @Param('code') code: string) {
    this.assertWritable(user);
    return this.mailService.deleteOrResetTemplate(TemplateCodeSchema.parse(code));
  }

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  preview(@Body() rawBody: unknown) {
    const input = PreviewMailSchema.parse(rawBody);
    return this.mailService.previewTemplate(input);
  }

  @Post('send')
  @HttpCode(HttpStatus.ACCEPTED)
  send(@CurrentUser() user: AuthUser, @Body() rawBody: unknown) {
    this.assertWritable(user);
    const input = SendMailSchema.parse(rawBody);
    return this.mailService.enqueue(input, {
      userId: user.userId,
      displayName: user.displayName || user.username,
      source: 'orbit-captain',
    });
  }

  @Post('send-batch')
  @HttpCode(HttpStatus.ACCEPTED)
  sendBatch(@CurrentUser() user: AuthUser, @Body() rawBody: unknown) {
    this.assertWritable(user);
    const input = SendBatchMailSchema.parse(rawBody);
    return this.mailService.enqueueBatch(input, {
      userId: user.userId,
      displayName: user.displayName || user.username,
      source: 'orbit-captain',
    });
  }

  private assertOutboxAccess(user: AuthUser): void {
    if (user.isTestAccount) {
      throw new ForbiddenException('受控测试账号不可查看正式发件箱');
    }
  }

  @Get('messages')
  listMessages(
    @CurrentUser() user: AuthUser,
    @Query('status') rawStatus?: string,
    @Query('batchId') rawBatchId?: string,
    @Query('templateId') templateId?: string,
    @Query('toEmail') toEmail?: string,
    @Query('limit') rawLimit?: string,
    @Query('offset') rawOffset?: string,
  ) {
    this.assertOutboxAccess(user);
    const status = rawStatus ? (StatusFilterSchema.parse(rawStatus) as MailMessageStatus) : undefined;
    const batchId = rawBatchId ? UuidSchema.parse(rawBatchId) : undefined;
    const limit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
    const offset = rawOffset ? Number.parseInt(rawOffset, 10) : undefined;
    return this.mailService.listMessages({
      status,
      batchId,
      templateId: templateId?.trim() || undefined,
      toEmail: toEmail?.trim() || undefined,
      limit: Number.isFinite(limit) ? limit : undefined,
      offset: Number.isFinite(offset) ? offset : undefined,
    });
  }

  @Get('messages/:id')
  getMessage(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    this.assertOutboxAccess(user);
    return this.mailService.getMessage(UuidSchema.parse(id));
  }

  @Post('messages/:id/retry')
  @HttpCode(HttpStatus.OK)
  retryMessage(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    this.assertWritable(user);
    return this.mailService.retryMessage(UuidSchema.parse(id));
  }

  @Post('messages/:id/cancel')
  @HttpCode(HttpStatus.OK)
  cancelMessage(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    this.assertWritable(user);
    return this.mailService.cancelMessage(UuidSchema.parse(id));
  }

  @Get('batches/:batchId')
  getBatch(@CurrentUser() user: AuthUser, @Param('batchId') batchId: string) {
    this.assertOutboxAccess(user);
    return this.mailService.getBatchSummary(UuidSchema.parse(batchId));
  }

  @Post('batches/:batchId/retry')
  @HttpCode(HttpStatus.OK)
  retryBatch(@CurrentUser() user: AuthUser, @Param('batchId') batchId: string) {
    this.assertWritable(user);
    return this.mailService.retryBatchFailed(UuidSchema.parse(batchId));
  }
}
