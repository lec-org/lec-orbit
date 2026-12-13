/**
 * 乐币管理接口（需通过 LecSSO 鉴权并具备经济管理权限）：
 * - 一应用一密钥签发、轮换、列表、一键吊销；
 * - 异常托管订单强制仲裁退款；
 * - 工作室活动手动发奖（带审计理由）。
 */
import { randomUUID } from 'node:crypto';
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
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator.js';
import { PermissionsGuard } from '../../common/guards/permissions.guard.js';
import { SsoAuthGuard } from '../../common/guards/sso-auth.guard.js';
import { OrbitPermission, type AuthUser } from '../auth/auth.types.js';
import { EconomyGatewayService } from './economy-gateway.service.js';
import { EconomyLedgerService } from './economy-ledger.service.js';
import { AdminResolveOrderSchema, IssueCredentialSchema } from './economy.types.js';

const UuidSchema = z.string().uuid('无效的订单 ID');

const AdminGrantSchema = z.object({
  userId: z.string().trim().min(1, '缺少目标成员 userId').max(64),
  amount: z.number().int().min(1).max(10_000),
  title: z.string().trim().min(1, '请填写发奖理由（将记入公开审计账单）').max(120),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

const AdminRefundSchema = z.object({
  note: z.string().trim().max(200).optional(),
});

@Controller('api/v1/admin/economy')
@UseGuards(SsoAuthGuard, PermissionsGuard)
@RequirePermissions(OrbitPermission.EconomyAdmin)
export class EconomyAdminController {
  constructor(
    private readonly gateway: EconomyGatewayService,
    private readonly ledger: EconomyLedgerService,
  ) {}

  private assertProductionActor(actor: AuthUser) {
    if (actor.isTestAccount) throw new ForbiddenException('受控测试账号不可管理正式经济数据');
  }

  @Get('credentials')
  async listCredentials(@CurrentUser() actor: AuthUser) {
    this.assertProductionActor(actor);
    const items = await this.gateway.listCredentials();
    return { items };
  }

  @Post('apps/:appId/credential')
  @HttpCode(HttpStatus.OK)
  issueOrRotateCredential(
    @CurrentUser() actor: AuthUser,
    @Param('appId') appId: string,
    @Body() rawBody: unknown,
  ) {
    this.assertProductionActor(actor);
    const input = IssueCredentialSchema.parse(rawBody);
    return this.gateway.issueOrRotateCredential(actor, appId.trim(), input);
  }

  @Delete('apps/:appId/credential')
  @HttpCode(HttpStatus.OK)
  revokeCredential(@CurrentUser() actor: AuthUser, @Param('appId') appId: string) {
    this.assertProductionActor(actor);
    return this.gateway.revokeCredential(appId.trim());
  }

  @Get('orders/disputed')
  async listDisputedOrders(@CurrentUser() actor: AuthUser) {
    this.assertProductionActor(actor);
    const items = await this.gateway.listDisputedOrders();
    return { items };
  }

  @Post('orders/:orderId/resolve')
  @HttpCode(HttpStatus.OK)
  resolveOrder(
    @CurrentUser() actor: AuthUser,
    @Param('orderId') orderId: string,
    @Body() rawBody: unknown,
  ) {
    this.assertProductionActor(actor);
    const input = AdminResolveOrderSchema.parse(rawBody ?? {});
    return this.gateway.adminResolveOrder(actor, UuidSchema.parse(orderId.trim()), input);
  }

  @Post('orders/:orderId/refund')
  @HttpCode(HttpStatus.OK)
  forceRefundOrder(@CurrentUser() actor: AuthUser, @Param('orderId') orderId: string, @Body() rawBody: unknown) {
    this.assertProductionActor(actor);
    const body = AdminRefundSchema.parse(rawBody ?? {});
    return this.gateway.adminForceRefund(UuidSchema.parse(orderId.trim()), body.note ?? '');
  }

  @Post('grant')
  @HttpCode(HttpStatus.CREATED)
  async grantActivityCoins(@CurrentUser() actor: AuthUser, @Body() rawBody: unknown) {
    this.assertProductionActor(actor);
    const input = AdminGrantSchema.parse(rawBody);
    await this.gateway.assertTradingCounterparty(input.userId);
    return this.ledger.mintCoins({
      userId: input.userId,
      amount: input.amount,
      reason: 'admin_grant',
      title: `${input.title}（发奖人：${actor.displayName || actor.username}）`,
      idempotencyKey: `admin-grant:${input.idempotencyKey ?? randomUUID()}`,
      appId: 'orbit-admin',
    });
  }
}
