import { NotificationKind } from '../../common/business-enums.js';
import { randomUUID } from 'node:crypto';
import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { sanitizeAnnouncementHtml } from '../../common/utils/html-sanitizer.js';
import type { AuthUser } from '../auth/auth.types.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { RealtimeHub } from '../realtime/realtime.hub.js';
import { OrbitMemberEntity } from '../roster/entities/orbit-member.entity.js';
import { RosterService } from '../roster/roster.service.js';
import { S3StorageService } from '../storage/s3-storage.service.js';
import { AnnouncementEntity } from './entities/announcement.entity.js';
import { AnnouncementReceiptEntity } from './entities/announcement-receipt.entity.js';

export interface AnnouncementDTO {
  id: string;
  title: string;
  contentHtml: string;
  contentText: string;
  pinned: boolean;
  authorId: string;
  authorName: string;
  authorAvatar: string;
  readCount: number;
  totalCount: number;
  isReadByMe: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 通过文件头魔数检测图片真实格式，防止伪造 MIME。 */
export function detectImageType(buf: Buffer): { contentType: string; ext: string } | null {
  if (buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { contentType: 'image/png', ext: '.png' };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { contentType: 'image/jpeg', ext: '.jpg' };
  }
  // GIF: GIF87a / GIF89a
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    return { contentType: 'image/gif', ext: '.gif' };
  }
  // WEBP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { contentType: 'image/webp', ext: '.webp' };
  }
  return null;
}

@Injectable()
export class AnnouncementsService {
  constructor(
    @InjectRepository(AnnouncementEntity)
    private readonly annRepo: Repository<AnnouncementEntity>,
    @InjectRepository(AnnouncementReceiptEntity)
    private readonly receiptRepo: Repository<AnnouncementReceiptEntity>,
    private readonly roster: RosterService,
    private readonly notifications: NotificationsService,
    private readonly hub: RealtimeHub,
    private readonly s3: S3StorageService,
    @Optional()
    @InjectRepository(OrbitMemberEntity)
    private readonly memberRepo?: Repository<OrbitMemberEntity>,
  ) {}

  private getMemberRepository(): Repository<OrbitMemberEntity> {
    return this.memberRepo ?? this.annRepo.manager.getRepository(OrbitMemberEntity);
  }

  async list(user: AuthUser): Promise<AnnouncementDTO[]> {
    const total = await this.roster.countActive();
    // 单向可见：正式成员绝不看到测试账号发布的公告；测试账号可以看到正式公告 + 测试公告
    const visibilityClause = user.isTestAccount
      ? ''
      : `AND NOT EXISTS (
           SELECT 1 FROM orbit_members am
           WHERE am.user_id = a.author_id AND am.is_test_account = TRUE
         )`;
    const rows = (await this.annRepo.query(
      `WITH visible AS (
         SELECT a.id, a.title, a.content_html, a.content_text, a.pinned, a.author_id, a.author_name,
                a.author_avatar, a.created_at, a.updated_at
         FROM announcements a WHERE a.deleted_at IS NULL ${visibilityClause}
         ORDER BY a.pinned DESC, a.created_at DESC, a.id DESC LIMIT 50
       ), receipts AS (
         SELECT r.announcement_id, COUNT(m.user_id)::int AS reads, BOOL_OR(r.user_id = $1) AS mine
         FROM announcement_receipts r JOIN visible v ON v.id = r.announcement_id
         LEFT JOIN orbit_members m ON m.user_id = r.user_id AND m.is_active = TRUE AND m.is_test_account = FALSE
         GROUP BY r.announcement_id
       )
       SELECT a.id::text AS id, a.title, a.content_html AS "contentHtml", a.content_text AS "contentText",
              a.pinned, a.author_id AS "authorId", a.author_name AS "authorName", a.author_avatar AS "authorAvatar",
              a.created_at AS "createdAt", a.updated_at AS "updatedAt",
              COALESCE(r.reads, 0) AS "readCount", COALESCE(r.mine, FALSE) AS "isReadByMe"
       FROM visible a LEFT JOIN receipts r ON r.announcement_id = a.id
       ORDER BY a.pinned DESC, a.created_at DESC, a.id DESC`,
      [user.userId],
    )) as Array<{
      id: string;
      title: string;
      contentHtml: string;
      contentText: string;
      pinned: boolean;
      authorId: string;
      authorName: string;
      authorAvatar: string;
      createdAt: Date;
      updatedAt: Date;
      readCount: number;
      isReadByMe: boolean;
    }>;

    return rows.map((r) => {
      const readCount = Number(r.readCount ?? 0);
      return {
        id: r.id,
        title: r.title,
        contentHtml: r.contentHtml,
        contentText: r.contentText,
        pinned: Boolean(r.pinned),
        authorId: r.authorId,
        authorName: r.authorName,
        authorAvatar: r.authorAvatar,
        readCount,
        totalCount: Math.max(total, readCount),
        isReadByMe: Boolean(r.isReadByMe),
        createdAt: new Date(r.createdAt).toISOString(),
        updatedAt: new Date(r.updatedAt).toISOString(),
      };
    });
  }

  async create(
    user: AuthUser,
    input: { title: string; contentHtml: string; pinned?: boolean },
  ): Promise<AnnouncementDTO> {
    const title = input.title.trim();
    const { safeHtml, plainText } = sanitizeAnnouncementHtml(input.contentHtml);
    if (!title || !safeHtml) {
      throw new BadRequestException('公告标题和正文不能为空');
    }

    const now = new Date();
    const id = randomUUID();
    const record = this.annRepo.create({
      id,
      title,
      contentHtml: safeHtml,
      contentText: plainText,
      pinned: Boolean(input.pinned),
      authorId: user.userId,
      authorName: user.displayName,
      authorAvatar: user.avatar,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
    await this.annRepo.save(record);

    // 无论测试号还是正式号均写入作者自身回执（readCount 已按 orbit_members.is_active=TRUE 统计，绝不污染正式计数，同时保证测试号刷新后仍显示已读）
    await this.receiptRepo
      .createQueryBuilder()
      .insert()
      .into(AnnouncementReceiptEntity)
      .values({ announcementId: id, userId: user.userId, readAt: now })
      .orIgnore()
      .execute();

    const total = await this.roster.countActive();
    const dto: AnnouncementDTO = {
      id,
      title: record.title,
      contentHtml: record.contentHtml,
      contentText: record.contentText,
      pinned: record.pinned,
      authorId: record.authorId,
      authorName: record.authorName,
      authorAvatar: record.authorAvatar,
      readCount: user.isTestAccount ? 0 : 1,
      totalCount: total,
      isReadByMe: true,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };

    if (user.isTestAccount) {
      // 测试账号发公告仅实时推给自己，绝不广播给正式成员
      void this.hub.pushToUser(user.userId, { type: 'announcement.created', payload: dto });
    } else {
      void this.hub.broadcast({ type: 'announcement.created', payload: dto });
    }
    return dto;
  }

  async update(
    user: AuthUser,
    id: string,
    input: { title?: string; contentHtml?: string; pinned?: boolean },
  ) {
    const record = await this.annRepo.findOne({ where: { id } });
    if (!record) throw new NotFoundException('公告不存在');
    if (user.isTestAccount && record.authorId !== user.userId) {
      throw new ForbiddenException('受控测试账号仅可修改自己发布的测试公告，不可改动正式公告');
    }

    if (input.title !== undefined && input.title.trim()) {
      record.title = input.title.trim();
    }
    if (input.contentHtml !== undefined) {
      const { safeHtml, plainText } = sanitizeAnnouncementHtml(input.contentHtml);
      if (safeHtml) {
        record.contentHtml = safeHtml;
        record.contentText = plainText;
      }
    }
    if (input.pinned !== undefined) {
      record.pinned = input.pinned;
    }
    record.updatedAt = new Date();
    await this.annRepo.save(record);

    const event = {
      type: 'announcement.updated',
      payload: {
        id: record.id,
        title: record.title,
        contentHtml: record.contentHtml,
        contentText: record.contentText,
        pinned: record.pinned,
        updatedAt: record.updatedAt.toISOString(),
      },
    };
    if (user.isTestAccount) {
      void this.hub.pushToUser(user.userId, event);
    } else {
      void this.hub.broadcast(event);
    }
    return { ok: true, id: record.id, updatedAt: record.updatedAt.toISOString() };
  }

  async softDelete(user: AuthUser, id: string) {
    const record = await this.annRepo.findOne({ where: { id }, select: { id: true, authorId: true } });
    if (!record) {
      throw new NotFoundException('公告不存在或已删除');
    }
    if (user.isTestAccount && record.authorId !== user.userId) {
      throw new ForbiddenException('受控测试账号仅可删除自己发布的测试公告，不可删除正式公告');
    }
    const res = await this.annRepo.softDelete({ id });
    if (!res.affected) {
      throw new NotFoundException('公告不存在或已删除');
    }
    if (user.isTestAccount) {
      void this.hub.pushToUser(user.userId, { type: 'announcement.deleted', payload: { id } });
    } else {
      void this.hub.broadcast({ type: 'announcement.deleted', payload: { id } });
    }
    return { ok: true };
  }

  async markRead(user: AuthUser, id: string) {
    const now = new Date();
    await this.receiptRepo
      .createQueryBuilder()
      .insert()
      .into(AnnouncementReceiptEntity)
      .values({ announcementId: id, userId: user.userId, readAt: now })
      .orIgnore()
      .execute();

    const readCount = await this.receiptRepo
      .createQueryBuilder('r')
      .innerJoin(OrbitMemberEntity, 'm', 'm.user_id = r.user_id AND m.is_active = TRUE')
      .where('r.announcement_id = :id', { id })
      .getCount();
    const totalCount = Math.max(await this.roster.countActive(), readCount);

    const payload = {
      announcementId: id,
      userId: user.userId,
      displayName: user.displayName,
      avatar: user.avatar,
      readAt: now.toISOString(),
      readCount,
      totalCount,
    };
    // 测试账号已读回执不向全员广播，防止在实时通知面板暴露测试号
    if (!user.isTestAccount) {
      void this.hub.broadcast({ type: 'announcement.receipt', payload });
    }
    return payload;
  }

  async getReceipts(user: AuthUser, id: string) {
    if (user.isTestAccount) throw new ForbiddenException('受控测试账号不可查看正式公告回执');
    const announcement = await this.annRepo.findOne({ where: { id }, select: { authorId: true } });
    if (!announcement || await this.roster.isUserTestAccount(announcement.authorId)) {
      throw new NotFoundException('公告不存在');
    }
    const rows = (await this.getMemberRepository()
      .createQueryBuilder('m')
      .leftJoin(
        AnnouncementReceiptEntity,
        'r',
        'r.user_id = m.user_id AND r.announcement_id = :id',
        { id },
      )
      .select('m.user_id', 'userId')
      .addSelect('m.username', 'username')
      .addSelect('m.display_name', 'displayName')
      .addSelect('m.avatar', 'avatar')
      .addSelect('m.is_captain', 'isCaptain')
      .addSelect('r.read_at', 'readAt')
      .where('m.is_active = TRUE')
      .orderBy('(r.read_at IS NULL)', 'ASC')
      .addOrderBy('r.read_at', 'ASC')
      .addOrderBy('m.display_name', 'ASC')
      .getRawMany()) as Array<{
      userId: string;
      username: string;
      displayName: string;
      avatar: string;
      isCaptain: boolean;
      readAt: Date | null;
    }>;

    const read: unknown[] = [];
    const unread: unknown[] = [];
    for (const m of rows) {
      const item = {
        userId: m.userId,
        username: m.username,
        displayName: m.displayName,
        avatar: m.avatar,
        isCaptain: Boolean(m.isCaptain),
        ...(m.readAt ? { readAt: new Date(m.readAt).toISOString() } : {}),
      };
      if (m.readAt) read.push(item);
      else unread.push(item);
    }

    return {
      announcementId: id,
      readCount: read.length,
      unreadCount: unread.length,
      totalCount: read.length + unread.length,
      read,
      unread,
    };
  }

  async remindUnread(user: AuthUser, id: string) {
    const ann = await this.annRepo.findOne({ where: { id }, select: { id: true, title: true } });
    if (!ann) throw new NotFoundException('公告不存在');
    // 受控测试账号绝不向正式成员发送提醒通知，避免测试骚扰全员
    if (user.isTestAccount) {
      return { ok: true, remindedCount: 0 };
    }

    const unreadRows = (await this.getMemberRepository()
      .createQueryBuilder('m')
      .select('m.user_id', 'userId')
      .where('m.is_active = TRUE')
      .andWhere(
        `NOT EXISTS (
           SELECT 1 FROM announcement_receipts r
           WHERE r.announcement_id = :annId AND r.user_id = m.user_id
         )`,
        { annId: id },
      )
      .getRawMany()) as Array<{ userId: string }>;

    let remindedCount = 0;
    for (const row of unreadRows) {
      await this.notifications.createAndPush({
        sourceApp: 'orbit',
        eventType: NotificationKind.AnnouncementRemind,
        title: '公告阅读提醒',
        body: `${user.displayName} 提醒你阅读公告《${ann.title}》`,
        payload: { announcementId: id, title: ann.title },
        targetUserId: row.userId,
      });
      remindedCount += 1;
    }

    return { ok: true, remindedCount };
  }

  async uploadImage(user: AuthUser, buffer: Buffer): Promise<{ url: string }> {
    if (user.isTestAccount) throw new ForbiddenException('受控测试账号不可上传正式公告图片');
    if (!this.s3.isConfigured()) {
      throw new ServiceUnavailableException('RustFS 对象存储尚未配置');
    }
    if (buffer.length === 0 || buffer.length > 10 * 1024 * 1024) {
      throw new BadRequestException('单张图片不能超过 10MB');
    }
    const detected = detectImageType(buffer);
    if (!detected) {
      throw new BadRequestException('仅支持 PNG / JPG / WEBP / GIF 图片');
    }
    const now = new Date();
    const yyyy = now.getUTCFullYear();
    const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
    const relKey = `announcements/${yyyy}/${mm}/${randomUUID()}${detected.ext}`;

    try {
      const url = await this.s3.putPublicObject(relKey, buffer, detected.contentType);
      return { url };
    } catch (err) {
      throw new BadGatewayException(err instanceof Error ? err.message : '上传图片失败');
    }
  }
}
