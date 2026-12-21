import { EconomyCredentialState, OrderParticipantRole, OrderState, PunchMemberState } from '../../common/business-enums.js';
/**
 * Orbit 通用交易网关服务：
 * - 强制校验工坊应用上架状态、已审核 Manifest scope 与一应用一密钥凭证；
 * - 执行 5 道防刷硬风控（零和守恒、单笔上限、日/周净限额、同对手频次、真实打卡门槛）；
 * - 维护托管单状态机（pending_accept -> locked -> settled / refunded / cancelled / expired）；
 * - 提供 S2S 全要素 HMAC-SHA256 + Nonce 防重放结算、双超时与跨周自动流局回收、经济管理员密钥管理与仲裁退款。
 */
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { generateAppSecret, openAppSecret, sealAppSecret } from '../../common/utils/crypto-secret.js';
import { InMemoryNonceStore, verifyS2SSignature } from '../../common/utils/hmac.js';
import { getShanghaiDayBounds, getShanghaiWeekKey } from '../../common/utils/week-key.js';
import { isTestAccountIdentity } from '../auth/auth.service.js';
import { PunchUserEntity } from '../punch/entities/punch-core.entities.js';
import { OrbitMemberEntity } from '../roster/entities/orbit-member.entity.js';
import { hasPermission, OrbitPermission, type AuthUser } from '../auth/auth.types.js';
import { MiniAppEntity } from '../miniapps/entities/mini-app.entity.js';
import { MiniAppVersionEntity } from '../miniapps/entities/mini-app-version.entity.js';
import { RealtimeHub } from '../realtime/realtime.hub.js';
import type { EconomyAsset } from './entities/economy-hold.entity.js';
import { MiniAppCredentialEntity } from './entities/mini-app-credential.entity.js';
import { EconomyOrderEntity } from './entities/economy-order.entity.js';
import { EconomyOrderParticipantEntity } from './entities/economy-order-participant.entity.js';
import { EconomyLedgerService } from './economy-ledger.service.js';
import {
  evaluateParticipantRisk,
  type AdminResolveOrderInput,
  type CreateWagerInput,
  type EconomyOrderDTO,
  type InternalDisputeWagerInput,
  type InternalSettleWagerInput,
  type IssueCredentialInput,
  type SettleWagerS2SInput,
  type SpendCoinInput,
  type TipCoinInput,
} from './economy.types.js';
import { economyGatewayService_acceptWager, economyGatewayService_createWager, economyGatewayService_executeWagerSettleCore } from './economyGatewayWagerMethods.js';
import { economyGatewayService_tipCoin, economyGatewayService_spendCoin } from './economyGatewayCoinMethods.js';

@Injectable()
export class EconomyGatewayService {
  readonly logger = new Logger(EconomyGatewayService.name);
  readonly nonceStore = new InMemoryNonceStore();

  constructor(
    readonly dataSource: DataSource,
    @Inject(APP_CONFIG) readonly cfg: AppConfig,
    readonly ledger: EconomyLedgerService,
    readonly hub: RealtimeHub,
  ) {}

  // ── 应用权限与一应用一密钥校验 ──

  /**
   * 后端强校验：目标工坊应用必须存在、已上架（published）、其生效版本 Manifest 确实声明了对应 scope，
   * 且已由经济管理员在 mini_app_credentials 签发有效密钥并授权该资产类型。
   */
  async assertAppAuthorizedForEconomy(
    manager: EntityManager,
    appId: string,
    requiredScope: string,
    asset?: EconomyAsset,
    requireActiveCredential = true,
  ): Promise<{ app: MiniAppEntity; credential: MiniAppCredentialEntity | null }> {
    const app = await manager.findOne(MiniAppEntity, { where: { id: appId } });
    if (!app || app.status !== 'published' || !app.activeVersionId) {
      throw new ForbiddenException('该工坊应用未上架或未通过审核，禁止发起交易');
    }

    const activeVersion = await manager.findOne(MiniAppVersionEntity, {
      where: { id: app.activeVersionId, appId: app.id, status: 'approved' },
    });
    if (!activeVersion) {
      throw new ForbiddenException('该工坊应用缺少已审核通过的生效版本');
    }

    const manifestPerms = (activeVersion.manifestJson?.permissions ?? {}) as {
      scopes?: unknown;
    };
    const scopes = Array.isArray(manifestPerms.scopes)
      ? manifestPerms.scopes.filter((s): s is string => typeof s === 'string')
      : [];

    if (!scopes.includes(requiredScope)) {
      throw new ForbiddenException(`应用生效版本未获批 ${requiredScope} 权限`);
    }

    const cred = await manager.findOne(MiniAppCredentialEntity, { where: { appId: app.id } });
    // 若经济管理员已显式吊销凭证则一律拒绝；若未单独签发 S2S 凭证，已过审声明了对应 scope 的应用可直接走 Nakama 通用赌约房
    if (cred && cred.status === EconomyCredentialState.Revoked) {
      throw new ForbiddenException('该工坊应用的交易权限已被经济管理员吊销');
    }
    if (requireActiveCredential) {
      if (!cred || cred.status !== EconomyCredentialState.Active) {
        throw new ForbiddenException('经济管理员尚未为该工坊应用签发有效交易凭证或凭证已吊销');
      }
    }
    if (cred && cred.status === EconomyCredentialState.Active && asset && !cred.allowedAssets.includes(asset)) {
      throw new ForbiddenException(`该工坊应用未被授权使用 ${asset} 资产`);
    }

    return { app, credential: cred && cred.status === EconomyCredentialState.Active ? cred : null };
  }

  /** 统计同一对成员在指定时间窗内的同资产托管对局次数（防串通高频互刷）。 */
  async countSameOpponentMatches(
    manager: EntityManager,
    userA: string,
    userB: string,
    asset: EconomyAsset,
    weekKey: string,
    now: Date,
  ): Promise<number> {
    if (!userA || !userB || userA === userB) return 0;

    if (asset === 'punch_minutes') {
      const [row] = (await manager.query(
        `SELECT COUNT(DISTINCT o.id)::int AS cnt
         FROM economy_orders o
         JOIN economy_order_participants p1 ON p1.order_id = o.id AND p1.user_id = $1
         JOIN economy_order_participants p2 ON p2.order_id = o.id AND p2.user_id = $2
         WHERE o.asset = 'punch_minutes' AND o.week_key = $3
           AND o.status IN ('locked', 'settled')`,
        [userA, userB, weekKey],
      )) as [{ cnt: number }];
      return Number(row?.cnt ?? 0);
    }

    const { startUtc, endUtc } = getShanghaiDayBounds(now);
    const [row] = (await manager.query(
      `SELECT COUNT(DISTINCT o.id)::int AS cnt
       FROM economy_orders o
       JOIN economy_order_participants p1 ON p1.order_id = o.id AND p1.user_id = $1
       JOIN economy_order_participants p2 ON p2.order_id = o.id AND p2.user_id = $2
       WHERE o.asset = 'coin'
         AND o.status IN ('locked', 'settled')
         AND o.created_at >= $3 AND o.created_at < $4`,
      [userA, userB, startUtc, endUtc],
    )) as [{ cnt: number }];
    return Number(row?.cnt ?? 0);
  }

  assertTradingAccount(user: AuthUser): void {
    if (user.isTestAccount) {
      throw new ForbiddenException('受控测试账号不可发起或接受经济交易');
    }
  }

  async assertTradingCounterparty(userId: string, manager: EntityManager = this.dataSource.manager): Promise<void> {
    const member = await manager.findOne(OrbitMemberEntity, {
      where: { userId },
      select: { username: true, isTestAccount: true },
    });
    // 同步复核 punch_users（兼容按 logto_user_id 或历史 punch_users.id 传入的对手标识），
    // 防止仅在考勤表标为 test 而尚未同步至 orbit_members 的测试号绕过交易隔离
    const punchUsers = await manager.find(PunchUserEntity, {
      where: [{ logtoUserId: userId }, { id: userId }],
      select: { username: true, status: true },
    });
    if (
      member?.isTestAccount ||
      punchUsers.some(
        (pu) =>
          pu.status === PunchMemberState.Test ||
          isTestAccountIdentity({
            userId,
            username: pu.username,
            configuredIds: this.cfg.testAccountIdentifiers,
          }),
      ) ||
      isTestAccountIdentity({
        userId,
        username: member?.username,
        configuredIds: this.cfg.testAccountIdentifiers,
      })
    ) {
      throw new ForbiddenException('受控测试账号不可参与经济交易');
    }
  }

  // ── 托管赌约（escrow_wager）全生命周期 ──

  async createWager(user: AuthUser, appId: string, input: CreateWagerInput): Promise<EconomyOrderDTO> { return economyGatewayService_createWager.call(this, user, appId, input); }

  async getWager(user: AuthUser, appId: string, orderId: string): Promise<EconomyOrderDTO> {
    const order = await this.dataSource.getRepository(EconomyOrderEntity).findOne({
      where: { id: orderId, appId },
    });
    if (!order) {
      throw new NotFoundException('托管赌约单不存在');
    }
    const participants = await this.dataSource
      .getRepository(EconomyOrderParticipantEntity)
      .find({ where: { orderId: order.id } });

    // 待应战的公开约战允许任意工作室成员查看详情以确认画押；其余状态仅参与方或经济管理员可见
    const isParticipant = participants.some((p) => p.userId === user.userId);
    const hasDesignatedOpponent = participants.some((p) => p.role === OrderParticipantRole.Opponent);
    const isPublic = order.status === OrderState.PendingAccept && !hasDesignatedOpponent;
    if (!isParticipant && (user.isTestAccount || (!isPublic && !hasPermission(user, OrbitPermission.EconomyAdmin)))) {
      throw new ForbiddenException('无权查看该托管单详情');
    }

    return this.toOrderDTO(order, participants);
  }

  async acceptWager(user: AuthUser, appId: string, orderId: string): Promise<EconomyOrderDTO> { return economyGatewayService_acceptWager.call(this, user, appId, orderId); }

  async cancelWager(user: AuthUser, appId: string, orderId: string): Promise<{ ok: true }> {
    const now = new Date();
    await this.dataSource.transaction(async (manager) => {
      const target = await manager
        .createQueryBuilder(EconomyOrderEntity, 'o')
        .setLock('pessimistic_write')
        .where('o.id = :id AND o.app_id = :appId', { id: orderId, appId })
        .getOne();

      if (!target) {
        throw new NotFoundException('托管赌约单不存在');
      }
      if (user.isTestAccount && target.creatorUserId !== user.userId) {
        throw new ForbiddenException('受控测试账号仅可取消自己发起的历史赌约');
      }
      if (
        target.status === OrderState.Cancelled ||
        target.status === OrderState.Refunded ||
        target.status === OrderState.Expired
      ) {
        return;
      }
      if (target.status !== OrderState.PendingAccept) {
        throw new ConflictException('赌约已锁定开局，无法单方面取消');
      }

      const parts = await manager.find(EconomyOrderParticipantEntity, {
        where: { orderId: target.id },
      });
      const canCancel =
        (!user.isTestAccount && hasPermission(user, OrbitPermission.EconomyAdmin)) ||
        target.creatorUserId === user.userId ||
        parts.some((p) => p.userId === user.userId);
      if (!canCancel) {
        throw new ForbiddenException('无权取消该托管赌约');
      }

      await this.refundOrderTx(manager, target, parts, OrderState.Cancelled, '成员主动取消并退还筹码', now);
    });

    return { ok: true };
  }

  // ── 成员即时打赏（p2p_tip） ──

  async tipCoin(user: AuthUser, appId: string, input: TipCoinInput, viaMiniApp: boolean): Promise<EconomyOrderDTO> { return economyGatewayService_tipCoin.call(this, user, appId, input, viaMiniApp); }

  // ── 工坊应用内乐币消费销毁（miniapp_spend，纯销毁不涉及 P2P 互转） ──

  async spendCoin(user: AuthUser, appId: string, input: SpendCoinInput): Promise<EconomyOrderDTO> { return economyGatewayService_spendCoin.call(this, user, appId, input); }

  // ── 第三方小游戏后端 S2S 全要素验签结算 ──

  async settleWagerS2S(params: {
    orderId: string;
    requestPath: string;
    appIdHeader: string;
    timestampHeader: string;
    nonceHeader: string;
    signatureHeader: string;
    rawBody: Buffer;
    body: SettleWagerS2SInput;
  }): Promise<EconomyOrderDTO> {
    const appId = params.appIdHeader.trim();
    if (!appId) {
      throw new UnauthorizedException('缺少 X-Orbit-App-Id 请求头');
    }

    const cred = await this.dataSource
      .getRepository(MiniAppCredentialEntity)
      .findOne({ where: { appId } });
    if (!cred || cred.status !== EconomyCredentialState.Active) {
      throw new UnauthorizedException('该应用尚未签发有效 S2S 凭证或已被吊销');
    }

    let plainSecret: string;
    try {
      plainSecret = openAppSecret(cred.secretSealed, this.cfg.economy.credentialMasterKey);
    } catch {
      throw new UnauthorizedException('应用凭证解密失败，请检查服务端主密钥配置');
    }

    const sigCheck = verifyS2SSignature(
      plainSecret,
      {
        method: 'POST',
        path: params.requestPath,
        appId,
        timestampMs: params.timestampHeader,
        nonce: params.nonceHeader,
        rawBody: params.rawBody,
      },
      params.signatureHeader,
    );
    if (!sigCheck.ok) {
      throw new UnauthorizedException(sigCheck.reason);
    }

    if (!this.nonceStore.consume(appId, params.nonceHeader.trim())) {
      throw new UnauthorizedException('检测到重复的 X-Orbit-Nonce，已拒绝重放请求');
    }

    return this.executeWagerSettleCore({
      orderId: params.orderId,
      expectedAppId: appId,
      expectedMatchId: params.body.matchId,
      result: params.body.result,
      winnerUserId: params.body.winnerUserId,
      summary: params.body.summary,
      allowDisputed: false,
    });
  }

  // ── 内部服务（Nakama 通用赌约房插件）核验、结算与争议挂起 ──

  /** 内部服务读取单笔托管赌约单详情（供 Nakama 建房前校验双方身份与 locked 状态）。 */
  async getWagerInternal(orderId: string): Promise<EconomyOrderDTO> {
    const order = await this.dataSource.getRepository(EconomyOrderEntity).findOne({
      where: { id: orderId },
    });
    if (!order) {
      throw new NotFoundException('托管赌约单不存在');
    }
    const participants = await this.dataSource
      .getRepository(EconomyOrderParticipantEntity)
      .find({ where: { orderId: order.id } });
    return this.toOrderDTO(order, participants);
  }

  /** 内部服务（如 Orbit FaaS 云函数权威验单）读取单笔经济订单详情。 */
  async getOrderInternal(orderId: string): Promise<EconomyOrderDTO> {
    const order = await this.dataSource.getRepository(EconomyOrderEntity).findOne({
      where: { id: orderId },
    });
    if (!order) {
      throw new NotFoundException('经济订单不存在');
    }
    const participants = await this.dataSource
      .getRepository(EconomyOrderParticipantEntity)
      .find({ where: { orderId: order.id } });
    return this.toOrderDTO(order, participants);
  }

  /** 内部服务（如 Nakama 通用赌约房插件）触发原子结算，免外部 App Secret。 */
  async settleWagerInternal(
    orderId: string,
    input: InternalSettleWagerInput,
  ): Promise<EconomyOrderDTO> {
    return this.executeWagerSettleCore({
      orderId,
      expectedAppId: input.appId,
      expectedMatchId: input.matchId,
      result: input.result,
      winnerUserId: input.winnerUserId,
      summary: input.summary,
      allowDisputed: false,
    });
  }

  /** 内部服务标记双方上报冲突，挂起该笔订单并推送双方等待经济管理员裁决。 */
  async disputeWagerInternal(
    orderId: string,
    input: InternalDisputeWagerInput,
  ): Promise<EconomyOrderDTO> {
    const now = new Date();
    const { order, participants, notifyUsers } = await this.dataSource.transaction(
      async (manager) => {
        const qb = manager
          .createQueryBuilder(EconomyOrderEntity, 'o')
          .setLock('pessimistic_write')
          .where('o.id = :id', { id: orderId });
        if (input.appId) {
          qb.andWhere('o.app_id = :appId', { appId: input.appId });
        }
        const target = await qb.getOne();
        if (!target) {
          throw new NotFoundException('托管赌约单不存在');
        }
        const parts = await manager.find(EconomyOrderParticipantEntity, {
          where: { orderId: target.id },
        });

        // 幂等：已处于争议态或已终态则直接返回
        if (
          target.status === OrderState.Disputed ||
          target.status === OrderState.Settled ||
          target.status === OrderState.Refunded
        ) {
          return { order: target, participants: parts, notifyUsers: [] as string[] };
        }
        if (target.status !== OrderState.Locked) {
          throw new ConflictException(`托管单当前状态（${target.status}）不可进入争议态`);
        }

        target.status = OrderState.Disputed;
        target.summary = input.reason.slice(0, 200);
        target.updatedAt = now;
        await manager.save(EconomyOrderEntity, target);

        return {
          order: target,
          participants: parts,
          notifyUsers: parts.map((p) => p.userId),
        };
      },
    );

    const dto = this.toOrderDTO(order, participants);
    for (const uid of notifyUsers) {
      void this.hub.pushToUser(uid, { type: 'economy.order.disputed', payload: dto });
    }
    return dto;
  }

  /** 共享的原子结算核心事务（S2S、Nakama 内部结算、经济管理员后台裁决统一走此零和事务）。 */
  async executeWagerSettleCore(params: {
    orderId: string;
    expectedAppId?: string;
    expectedMatchId?: string;
    result: 'win' | 'draw' | 'refund';
    winnerUserId?: string;
    summary?: string;
    allowDisputed: boolean;
  }): Promise<EconomyOrderDTO> { return economyGatewayService_executeWagerSettleCore.call(this, params); }

  // ── 经济管理：密钥签发/轮换/吊销 & 仲裁退款 ──

  async issueOrRotateCredential(
    operator: AuthUser,
    appId: string,
    input: IssueCredentialInput,
  ): Promise<{
    appId: string;
    secret: string;
    secretPrefix: string;
    allowedAssets: EconomyAsset[];
    maxCoinPerOrder: number;
    maxPunchPerOrder: number;
    dailyOrderLimit: number;
    status: string;
    rotatedAt: Date;
  }> {
    const app = await this.dataSource.getRepository(MiniAppEntity).findOne({
      where: { id: appId },
    });
    if (!app) {
      throw new NotFoundException('工坊应用不存在');
    }

    const now = new Date();
    const { plain, prefix } = generateAppSecret();
    const sealed = sealAppSecret(plain, this.cfg.economy.credentialMasterKey);

    const repo = this.dataSource.getRepository(MiniAppCredentialEntity);
    const existing = await repo.findOne({ where: { appId } });

    const record = repo.create({
      appId,
      secretSealed: sealed,
      secretPrefix: prefix,
      allowedAssets: input.allowedAssets,
      maxCoinPerOrder: input.maxCoinPerOrder,
      maxPunchPerOrder: input.maxPunchPerOrder,
      dailyOrderLimit: input.dailyOrderLimit,
      status: EconomyCredentialState.Active,
      rotatedAt: now,
      createdBy: existing?.createdBy ?? operator.userId,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    await repo.save(record);

    return {
      appId,
      secret: plain, // 明文仅在签发/轮换本次响应中返回一次
      secretPrefix: prefix,
      allowedAssets: record.allowedAssets,
      maxCoinPerOrder: record.maxCoinPerOrder,
      maxPunchPerOrder: record.maxPunchPerOrder,
      dailyOrderLimit: record.dailyOrderLimit,
      status: record.status,
      rotatedAt: record.rotatedAt,
    };
  }

  async revokeCredential(appId: string): Promise<{ ok: true; appId: string; status: 'revoked' }> {
    const repo = this.dataSource.getRepository(MiniAppCredentialEntity);
    const cred = await repo.findOne({ where: { appId } });
    if (!cred) {
      throw new NotFoundException('该应用尚未签发交易凭证');
    }
    cred.status = EconomyCredentialState.Revoked;
    cred.updatedAt = new Date();
    await repo.save(cred);
    return { ok: true, appId, status: 'revoked' };
  }

  async listCredentials(): Promise<
    Array<{
      appId: string;
      secretPrefix: string;
      allowedAssets: EconomyAsset[];
      maxCoinPerOrder: number;
      maxPunchPerOrder: number;
      dailyOrderLimit: number;
      status: string;
      rotatedAt: Date;
    }>
  > {
    const rows = await this.dataSource
      .getRepository(MiniAppCredentialEntity)
      .find({ order: { updatedAt: 'DESC' } });
    return rows.map((r) => ({
      appId: r.appId,
      secretPrefix: r.secretPrefix,
      allowedAssets: r.allowedAssets,
      maxCoinPerOrder: r.maxCoinPerOrder,
      maxPunchPerOrder: r.maxPunchPerOrder,
      dailyOrderLimit: r.dailyOrderLimit,
      status: r.status,
      rotatedAt: r.rotatedAt,
    }));
  }

  /** 经济管理员查看全部处于争议挂起（disputed）状态的托管赌约单，便于后台仲裁。 */
  async listDisputedOrders(limit = 50): Promise<EconomyOrderDTO[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const orderRows = await this.dataSource.getRepository(EconomyOrderEntity).find({
      where: { status: OrderState.Disputed },
      order: { updatedAt: 'DESC' },
      take: safeLimit,
    });
    if (orderRows.length === 0) return [];
    const orderIds = orderRows.map((o) => o.id);
    const allParts = await this.dataSource
      .getRepository(EconomyOrderParticipantEntity)
      .createQueryBuilder('p')
      .where('p.order_id IN (:...ids)', { ids: orderIds })
      .getMany();
    const byOrder = new Map<string, EconomyOrderParticipantEntity[]>();
    for (const p of allParts) {
      const list = byOrder.get(p.orderId) ?? [];
      list.push(p);
      byOrder.set(p.orderId, list);
    }
    return orderRows.map((o) => this.toOrderDTO(o, byOrder.get(o.id) ?? []));
  }

  /** 经济管理员仲裁锁定或争议订单（可判某方胜、平局或流局退款）。 */
  async adminResolveOrder(
    operator: AuthUser,
    orderId: string,
    input: AdminResolveOrderInput,
  ): Promise<EconomyOrderDTO> {
    const actor = operator.displayName || operator.username || operator.userId;
    const summary = input.note?.trim()
      ? `经济管理员仲裁（${actor}）：${input.note.trim()}`
      : `经济管理员仲裁（${actor}）`;
    return this.executeWagerSettleCore({
      orderId,
      result: input.result,
      winnerUserId: input.winnerUserId,
      summary,
      allowDisputed: true,
    });
  }

  /** 经济管理员强制仲裁流局退款（处理小游戏服务端宕机、争议或恶意判负等异常订单）。 */
  async adminForceRefund(orderId: string, note: string): Promise<EconomyOrderDTO> {
    const now = new Date();
    const { order, participants } = await this.dataSource.transaction(async (manager) => {
      const target = await manager
        .createQueryBuilder(EconomyOrderEntity, 'o')
        .setLock('pessimistic_write')
        .where('o.id = :id', { id: orderId })
        .getOne();

      if (!target) {
        throw new NotFoundException('订单不存在');
      }
      if (
        target.status !== OrderState.PendingAccept &&
        target.status !== OrderState.Locked &&
        target.status !== OrderState.Disputed
      ) {
        throw new ConflictException(`订单当前状态为 ${target.status}，无法强制解冻`);
      }

      const parts = await manager.find(EconomyOrderParticipantEntity, {
        where: { orderId: target.id },
      });
      await this.refundOrderTx(
        manager,
        target,
        parts,
        OrderState.Refunded,
        note.trim() || '经济管理员仲裁流局退款',
        now,
      );
      return { order: target, participants: parts };
    });

    const dto = this.toOrderDTO(order, participants);
    for (const p of participants) {
      void this.hub.pushToUser(p.userId, { type: 'economy.order.settled', payload: dto });
    }
    return dto;
  }

  /** 成员查看自己参与的托管单与交易单列表。 */
  async listUserOrders(userId: string, limit = 50): Promise<EconomyOrderDTO[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const orderRows = await this.dataSource
      .getRepository(EconomyOrderEntity)
      .createQueryBuilder('o')
      .innerJoin(
        EconomyOrderParticipantEntity,
        'p',
        'p.order_id = o.id AND p.user_id = :userId',
        { userId },
      )
      .orderBy('o.created_at', 'DESC')
      .take(safeLimit)
      .getMany();

    if (orderRows.length === 0) return [];

    const orderIds = orderRows.map((o) => o.id);
    const allParts = await this.dataSource
      .getRepository(EconomyOrderParticipantEntity)
      .createQueryBuilder('p')
      .where('p.order_id IN (:...ids)', { ids: orderIds })
      .getMany();

    const byOrder = new Map<string, EconomyOrderParticipantEntity[]>();
    for (const p of allParts) {
      const list = byOrder.get(p.orderId) ?? [];
      list.push(p);
      byOrder.set(p.orderId, list);
    }

    return orderRows.map((o) => this.toOrderDTO(o, byOrder.get(o.id) ?? []));
  }

  /**
   * 定时扫描并回收所有超时未应战（pending_accept）、超时未结算（locked）以及跨周未结的 punch_minutes 订单，
   * 彻底消除冻结资金永久卡死风险。
   */
  async reapExpiredOrders(): Promise<number> {
    const now = new Date();
    const currentWeekKey = getShanghaiWeekKey(now);

    const candidates = await this.dataSource
      .getRepository(EconomyOrderEntity)
      .createQueryBuilder('o')
      .where(
        `(o.status = 'pending_accept' AND o.accept_expires_at <= :now)
         OR (o.status = 'locked' AND o.settle_expires_at IS NOT NULL AND o.settle_expires_at <= :now)
         OR (o.status IN ('pending_accept', 'locked') AND o.asset = 'punch_minutes' AND o.week_key <> :weekKey)`,
        { now, weekKey: currentWeekKey },
      )
      .take(50)
      .getMany();

    let reaped = 0;
    for (const cand of candidates) {
      try {
        await this.dataSource.transaction(async (manager) => {
          const target = await manager
            .createQueryBuilder(EconomyOrderEntity, 'o')
            .setLock('pessimistic_write')
            .where('o.id = :id', { id: cand.id })
            .getOne();

          if (!target || (target.status !== OrderState.PendingAccept && target.status !== OrderState.Locked)) {
            return;
          }
          // 持行锁后按最新状态复检过期或跨周条件，防止扫描与加锁窗口内刚被应战进入 locked 的订单被误回收
          const crossWeekPunch =
            target.asset === 'punch_minutes' && target.weekKey !== currentWeekKey;
          const isStillExpired =
            crossWeekPunch ||
            (target.status === OrderState.PendingAccept && target.acceptExpiresAt <= now) ||
            (target.status === OrderState.Locked &&
              target.settleExpiresAt !== null &&
              target.settleExpiresAt <= now);
          if (!isStillExpired) {
            return;
          }
          const parts = await manager.find(EconomyOrderParticipantEntity, {
            where: { orderId: target.id },
          });
          const reason =
            target.status === OrderState.PendingAccept
              ? '超时未应战自动解冻退还'
              : '对局超时未收到裁判结算，自动流局退还';
          await this.refundOrderTx(manager, target, parts, OrderState.Expired, reason, now);
          reaped += 1;
        });
      } catch (err) {
        this.logger.warn(
          `自动回收超时托管单 ${cand.id} 失败: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return reaped;
  }

  async refundOrderTx(
    manager: EntityManager,
    order: EconomyOrderEntity,
    parts: EconomyOrderParticipantEntity[],
    nextStatus: OrderState.Cancelled | OrderState.Refunded | OrderState.Expired,
    summary: string,
    now: Date,
  ): Promise<void> {
    const sortedParts = [...parts].sort((a, b) => a.userId.localeCompare(b.userId));
    for (const p of sortedParts) {
      if (p.holdId) {
        await this.ledger.releaseHoldTx(manager, p.holdId, now);
      }
      p.outcome = 'refund';
      p.payoutDelta = 0;
      await manager.save(EconomyOrderParticipantEntity, p);
    }

    order.status = nextStatus;
    order.summary = summary;
    order.settledAt = now;
    order.updatedAt = now;
    await manager.save(EconomyOrderEntity, order);
  }

  toOrderDTO(
    order: EconomyOrderEntity,
    participants: EconomyOrderParticipantEntity[],
  ): EconomyOrderDTO {
    const opponent = participants.find((p) => p.role === OrderParticipantRole.Opponent || p.role === OrderParticipantRole.Recipient);
    const winner = participants.find((p) => p.outcome === 'win');
    const loser = participants.find((p) => p.outcome === 'loss');

    return {
      orderId: order.id,
      appId: order.appId,
      orderType: order.orderType,
      matchId: order.externalMatchId,
      title: order.title,
      asset: order.asset,
      amount: order.amount,
      weekKey: order.weekKey,
      status: order.status,
      creatorUserId: order.creatorUserId,
      opponentUserId: opponent?.userId,
      winnerUserId: winner?.userId,
      loserUserId: loser?.userId,
      summary: order.summary || undefined,
      acceptExpiresAt: order.acceptExpiresAt.getTime(),
      settleExpiresAt: order.settleExpiresAt?.getTime(),
      settledAt: order.settledAt?.getTime(),
      createdAt: order.createdAt.getTime(),
      participants: participants.map((p) => ({
        userId: p.userId,
        role: p.role,
        stakeAmount: p.stakeAmount,
        outcome: p.outcome,
        payoutDelta: p.payoutDelta,
        acceptedAt: p.acceptedAt?.toISOString(),
      })),
    };
  }
}

