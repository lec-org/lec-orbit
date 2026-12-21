import { LedgerDirection, PunchNotificationKind, ReceiptFilter, LedgerEntryState, PunchMemberState, TeamEventState } from '../../common/business-enums.js';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Inject, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Param, Patch, Post, Query, Req, Res, UnsupportedMediaTypeException, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-node';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Raw, Repository } from 'typeorm';
import { z } from 'zod';
import { collectOverview } from '../../common/overview.js';
import { APP_CONFIG } from '../../config/env.config.js';
import type { AppConfig } from '../../config/env.config.js';
import { hasPermission, OrbitPermission } from '../auth/auth.types.js';
import { S3StorageService } from '../storage/s3-storage.service.js';
import { PunchNotificationEntity, PunchNotificationReceiptEntity, PunchReportEntity, PunchTeamEventEntity, PunchTeamLedgerEntryEntity } from './entities/punch-collab.entities.js';
import type { PunchReportImageMeta } from './entities/punch-collab.entities.js';
import { PunchUserEntity } from './entities/punch-core.entities.js';
import { RequirePunchPermissions, PunchAuthGuard, PunchCurrentUser } from './punch-auth.guard.js';
import type { PunchAuthUser } from './punch-auth.guard.js';
import { newObjectIdHex } from './punch-shared.util.js';
import type { PunchTeamOpsController } from './punch-team-ops.controller.js';
import { ReverseLedgerSchema, CreateReportSchema, AdminNoticeSchema, ALLOWED_REPORT_IMAGE_TYPES, matchesImageMagic, excludeTestLedgerAuthor, formatShanghaiBucket } from './punchTeamOpsShared.js';
import type { UploadedBinaryFile } from './punchTeamOpsShared.js';

export async function punchTeamOpsController_createReport(this: PunchTeamOpsController, user: PunchAuthUser, rawBody: unknown, rawFiles: UploadedBinaryFile[] = []) {
    const input = CreateReportSchema.parse(rawBody);
    const files = Array.isArray(rawFiles) ? rawFiles.filter((f) => f?.buffer && f.buffer.length > 0) : [];
    if (files.length > 3) {
      throw new UnsupportedMediaTypeException('最多上传 3 张图片');
    }

    for (const f of files) {
      const mime = f.mimetype ?? '';
      if (!ALLOWED_REPORT_IMAGE_TYPES.has(mime) || !f.buffer || !matchesImageMagic(f.buffer, mime)) {
        throw new UnsupportedMediaTypeException('仅支持上传 JPEG / PNG / WebP 格式图片（单张不超过 3MB）');
      }
    }

    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          description: input.description,
          files: files.map((f) => ({
            type: f.mimetype,
            digest: createHash('sha256').update(f.buffer!).digest('hex'),
          })),
        }),
      )
      .digest('hex');

    if (input.requestKey) {
      const existing = await this.reportRepo.findOne({
        where: { teamId: user.teamId, reporterUserId: user.userId, requestKey: input.requestKey },
      });
      if (existing) {
        if (existing.requestHash && existing.requestHash !== requestHash) {
          throw new ConflictException('同一请求标识不能提交不同消息');
        }
        return existing;
      }
    }

    const uploaded: PunchReportImageMeta[] = [];
    const prefix = this.cfg.punchStorage.reportImagesPrefix;
    try {
      for (const f of files) {
        const id = randomUUID();
        const ext = ALLOWED_REPORT_IMAGE_TYPES.get(f.mimetype!)!;
        const filename = `${id}${ext}`;
        await this.s3Storage.putPunchPrivateObject(`${prefix}/${filename}`, f.buffer!, f.mimetype!);
        uploaded.push({
          id,
          filename,
          contentType: f.mimetype!,
          sizeBytes: f.buffer!.length,
        });
      }
    } catch (err) {
      await Promise.all(
        uploaded.map((img) => this.s3Storage.deletePunchPrivateObject(`${prefix}/${img.filename}`)),
      );
      throw err;
    }

    const now = new Date();
    const retentionMs = this.cfg.punchStorage.reportImageRetentionHours * 3600 * 1000;
    const imagesExpireAt = uploaded.length > 0 ? new Date(now.getTime() + retentionMs) : null;

    const rec = this.reportRepo.create({
      id: newObjectIdHex(),
      teamId: user.teamId,
      reporterUserId: user.userId,
      reporterUsername: user.username,
      reporterDisplayName: user.displayName,
      description: input.description,
      images: uploaded,
      imagesExpireAt,
      imagesPurgedAt: null,
      requestKey: input.requestKey ?? null,
      requestHash,
      notificationPending: false,
      processingStatus: 'open',
      processingNote: null,
      processedBy: null,
      processedByDisplayName: null,
      processedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    const saved = await this.reportRepo.save(rec);

    // 同步向管理员生成站内提醒并触发 SSE 刷新（受控测试账号提交的反馈不打扰正式管理员）
    if (!user.isTestAccount) {
      const notifId = newObjectIdHex();
      await this.notifRepo.save(
        this.notifRepo.create({
          id: notifId,
          teamId: user.teamId,
          userId: null,
          audience: 'team_admin',
          recipientUserIds: null,
          deliveryKey: `report:${saved.id}`,
          requestHash: null,
          type: PunchNotificationKind.ReportSubmitted,
          title: `${user.displayName} 提交了新反馈`,
          message: input.description.slice(0, 120),
          payload: {
            reportId: saved.id,
            imageCount: uploaded.length,
            imagesExpireAt: imagesExpireAt?.toISOString() ?? null,
          },
          sourceType: 'report',
          sourceId: saved.id,
          createdBy: user.userId,
          acknowledgedAt: null,
          createdAt: now,
        }),
      );
      this.broadcastNotificationChange(user.teamId, { permission: OrbitPermission.PunchReportManage });
    }

    return saved;
  }
