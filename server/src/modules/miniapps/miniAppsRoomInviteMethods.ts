import { NotificationKind, WorkspaceDisplayMode } from '../../common/business-enums.js';
import { BadRequestException, Inject, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Redis } from 'ioredis';
import { DataSource, In, Repository } from 'typeorm';
import { APP_CONFIG } from '../../config/env.config.js';
import type { AppConfig } from '../../config/env.config.js';
import type { AuthUser } from '../auth/auth.types.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { RealtimeHub } from '../realtime/realtime.hub.js';
import { OrbitMemberEntity } from '../roster/entities/orbit-member.entity.js';
import { MiniAppEntity } from './entities/mini-app.entity.js';
import { MiniAppPlayDailyEntity } from './entities/mini-app-play-daily.entity.js';
import { MiniAppPlayRecordEntity } from './entities/mini-app-play-record.entity.js';
import { MiniAppRatingEntity } from './entities/mini-app-rating.entity.js';
import type { MiniAppsEngagementService } from './miniapps-engagement.service.js';
import { DAILY_MAX_RATINGS_GLOBAL, DAILY_MAX_RATINGS_PER_APP, INVITE_RATE_WINDOW_MS, INVITE_RATE_MAX_SENT, shanghaiDateKey } from './miniappsEngagementShared.js';
import type { MiniAppReviewDTO, MiniAppPlayerStatDTO, MiniAppDailyTrendPointDTO, MiniAppStatsDTO } from './miniappsEngagementShared.js';
export { DAILY_MAX_RATINGS_GLOBAL, DAILY_MAX_RATINGS_PER_APP, shanghaiDateKey, computeBayesianScore } from './miniappsEngagementShared.js';
export type { ActiveHubPlayerDTO, MiniAppCatalogEngagementSummary, MiniAppReviewDTO, MiniAppPlayerStatDTO, MiniAppDailyTrendPointDTO, MiniAppStatsDTO, MiniAppLeaderboardItemDTO } from './miniappsEngagementShared.js';

export async function miniAppsEngagementService_sendRoomInvites(this: MiniAppsEngagementService, user: AuthUser, appId: string, input: {
      toUserIds: string[];
      roomId: string;
      roomName?: string;
      message?: string;
      mode?: `${WorkspaceDisplayMode}`;
      expiresInSeconds?: number;
      meta?: Record<string, unknown>;
      appNameHint?: string;
    }): Promise<{
    ok: true;
    appId: string;
    roomId: string;
    expiresAt: string;
    sent: Array<{ userId: string; displayName: string; inviteId: string }>;
  }> {
    const roomId = input.roomId.trim();
    if (!roomId || roomId.length > 128) {
      throw new BadRequestException('房间号长度需在 1~128 字符之间');
    }
    if (user.isTestAccount) {
      throw new BadRequestException('受控测试账号不可向正式成员发送组队邀请');
    }

    const targets = Array.from(
      new Set(input.toUserIds.map((id) => id.trim()).filter((id) => id && id !== user.userId)),
    );
    if (targets.length === 0) {
      throw new BadRequestException('请至少选择一位其他工作室成员发起邀请');
    }
    if (targets.length > 8) {
      throw new BadRequestException('单次最多同时邀请 8 位队友');
    }

    // 简单滑动窗口防刷（10 分钟最多发送 15 份组队邀请）
    const nowMs = Date.now();
    const recent = (this.inviteRateMap.get(user.userId) ?? []).filter(
      (ts) => nowMs - ts < INVITE_RATE_WINDOW_MS,
    );
    if (recent.length + targets.length > INVITE_RATE_MAX_SENT) {
      throw new BadRequestException('发送组队邀请过于频繁，请稍后再试（10 分钟内最多 15 人次）');
    }

    const [app, validMembers] = await Promise.all([
      this.appRepo.findOne({ where: { id: appId } }),
      this.memberRepo.find({
        where: { userId: In(targets), isActive: true },
        select: { userId: true, username: true, displayName: true, avatar: true },
      }),
    ]);

    if (app?.status === 'deleted') throw new NotFoundException('工坊作品不存在');
    if (validMembers.length === 0) {
      throw new BadRequestException('未找到有效的受邀工作室成员');
    }

    const appName = app?.name || input.appNameHint?.trim() || appId;
    const appIconUrl = app?.iconUrl || '';
    const roomName = (input.roomName ?? '').trim().slice(0, 64);
    const customMsg = (input.message ?? '').trim().slice(0, 140);
    const ttlSeconds = Math.min(3600, Math.max(60, Math.round(input.expiresInSeconds ?? 600)));
    const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();

    const sent: Array<{ userId: string; displayName: string; inviteId: string }> = [];
    for (const member of validMembers) {
      const notif = await this.notifications.createAndPush({
        sourceApp: 'orbit',
        eventType: NotificationKind.HubRoomInvite,
        title: `${user.displayName} 邀请你组队玩《${appName}》`,
        body: customMsg || `房间：${roomName || roomId}`,
        payload: {
          appId,
          appName,
          appIconUrl,
          roomId,
          roomName: roomName || undefined,
          mode: input.mode,
          message: customMsg || undefined,
          meta: input.meta ?? undefined,
          inviterId: user.userId,
          inviterUsername: user.username,
          inviterName: user.displayName,
          inviterAvatar: user.avatar,
          expiresAt,
        },
        targetUserId: member.userId,
        actionStatus: 'pending',
      });
      sent.push({
        userId: member.userId,
        displayName: member.displayName || member.username,
        inviteId: notif.id,
      });
      recent.push(nowMs);
    }

    this.inviteRateMap.set(user.userId, recent);

    return {
      ok: true,
      appId,
      roomId,
      expiresAt,
      sent,
    };
  }
