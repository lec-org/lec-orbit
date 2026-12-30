import { DataSource, type DataSourceOptions } from 'typeorm';
import type { AppConfig } from '../config/env.config.js';
import { OrbitMemberEntity } from '../modules/roster/entities/orbit-member.entity.js';
import { AnnouncementEntity } from '../modules/announcements/entities/announcement.entity.js';
import { AnnouncementReceiptEntity } from '../modules/announcements/entities/announcement-receipt.entity.js';
import { StudioCalendarEventEntity } from '../modules/calendar/entities/studio-calendar-event.entity.js';
import { MemberBusySnapshotEntity } from '../modules/calendar/entities/member-busy-snapshot.entity.js';
import { NotificationEntity } from '../modules/notifications/entities/notification.entity.js';
import { NotificationReadEntity } from '../modules/notifications/entities/notification-read.entity.js';
import { MiniAppEntity } from '../modules/miniapps/entities/mini-app.entity.js';
import { MiniAppVersionEntity } from '../modules/miniapps/entities/mini-app-version.entity.js';
import { MiniAppKvEntity } from '../modules/miniapps/entities/mini-app-kv.entity.js';
import { MiniAppPlayRecordEntity } from '../modules/miniapps/entities/mini-app-play-record.entity.js';
import { MiniAppPlayDailyEntity } from '../modules/miniapps/entities/mini-app-play-daily.entity.js';
import { MiniAppRatingEntity } from '../modules/miniapps/entities/mini-app-rating.entity.js';
import { UserBotTokenEntity } from '../modules/bot-pet/entities/user-bot-token.entity.js';
import { UserPetProfileEntity } from '../modules/bot-pet/entities/user-pet-profile.entity.js';
import { AddUserBotTokensAndPetProfiles1766100000000 } from './migrations/1766100000000-AddUserBotTokensAndPetProfiles.js';
import { AddMiniAppWorkshopVisibility1766200000000 } from './migrations/1766200000000-AddMiniAppWorkshopVisibility.js';
import { AddMiniAppVersionRequestedVisibility1766300000000 } from './migrations/1766300000000-AddMiniAppVersionRequestedVisibility.js';
import { EconomyAccountEntity } from '../modules/economy/entities/economy-account.entity.js';
import { EconomyHoldEntity } from '../modules/economy/entities/economy-hold.entity.js';
import { EconomyLedgerEntryEntity } from '../modules/economy/entities/economy-ledger-entry.entity.js';
import { MiniAppCredentialEntity } from '../modules/economy/entities/mini-app-credential.entity.js';
import { EconomyOrderEntity } from '../modules/economy/entities/economy-order.entity.js';
import { EconomyOrderParticipantEntity } from '../modules/economy/entities/economy-order-participant.entity.js';
import {
  PunchMemberEligibilityEntity,
  PunchNetworkPolicyEntity,
  PunchTeamEntity,
  PunchUserEntity,
} from '../modules/punch/entities/punch-core.entities.js';
import {
  PunchAdjustmentBucketEntity,
  PunchAttendanceSessionEntity,
  PunchDurationAdjustmentEntity,
  PunchPointLedgerEntity,
} from '../modules/punch/entities/punch-attendance.entities.js';
import {
  PunchCardActionArchiveEntity,
  PunchCardGameEntity,
  PunchCardWeekArchiveEntity,
} from '../modules/punch/entities/punch-cards.entities.js';
import {
  PunchAssessmentMembershipEntity,
  PunchAssessmentWeekEntity,
} from '../modules/punch/entities/punch-assessment.entities.js';
import {
  PunchGitHubSourceEntity,
  PunchNotificationEntity,
  PunchNotificationReceiptEntity,
  PunchReportEntity,
  PunchSkinUnlockEntity,
  PunchTeamEventEntity,
  PunchTeamLedgerEntryEntity,
  PunchWeeklyReportRefEntity,
} from '../modules/punch/entities/punch-collab.entities.js';
import { OrbitReleaseContributorEntity } from '../modules/punch/entities/orbit-release-contributor.entity.js';
import { PunchTitleAchievementEntity } from '../modules/punch/entities/punch-title-achievement.entity.js';
import {
  MiniAppFunctionBundleEntity,
  MiniAppGlobalKvEntity,
  MiniAppSecretEntity,
} from '../modules/functions/entities/functions.entities.js';
import { MailMessageEntity } from '../modules/mail/entities/mail-message.entity.js';
import { MailTemplateEntity } from '../modules/mail/entities/mail-template.entity.js';
import { InitialSchema1764000000000 } from './migrations/1764000000000-InitialSchema.js';
import { AddPunchTables1764100000000 } from './migrations/1764100000000-AddPunchTables.js';
import { AddMiniAppVersionIconUrl1764200000000 } from './migrations/1764200000000-AddMiniAppVersionIconUrl.js';
import { AddMiniAppFunctions1764300000000 } from './migrations/1764300000000-AddMiniAppFunctions.js';
import { AddOrbitMemberProfileFields1764400000000 } from './migrations/1764400000000-AddOrbitMemberProfileFields.js';
import { AddMiniAppEngagementTables1764500000000 } from './migrations/1764500000000-AddMiniAppEngagementTables.js';
import { AddMiniAppPlayDaily1764600000000 } from './migrations/1764600000000-AddMiniAppPlayDaily.js';
import { AddDutySchedule1764800000000 } from './migrations/1764800000000-AddDutySchedule.js';
import { AddStudioCalendarAndFreeBusy1764900000000 } from './migrations/1764900000000-AddStudioCalendarAndFreeBusy.js';
import { AddTitleUnlocksAndReleaseContributors1765000000000 } from './migrations/1765000000000-AddTitleUnlocksAndReleaseContributors.js';
import { AddTitleAchievementRecords1765100000000 } from './migrations/1765100000000-AddTitleAchievementRecords.js';
import { AddMailOutboxTable1765200000000 } from './migrations/1765200000000-AddMailOutboxTable.js';
import { AddOrbitMemberTestAccountFlag1765300000000 } from './migrations/1765300000000-AddOrbitMemberTestAccountFlag.js';
import { AddMailTemplatesTable1765400000000 } from './migrations/1765400000000-AddMailTemplatesTable.js';
import { IndexMailBatchKeys1765500000000 } from './migrations/1765500000000-IndexMailBatchKeys.js';
import { AddAttendanceNetworkExemption1765600000000 } from './migrations/1765600000000-AddAttendanceNetworkExemption.js';
import { AddWeeklyReportContent1765700000000 } from './migrations/1765700000000-AddWeeklyReportContent.js';
import { IndexAngelDevilCardReceipts1765800000000 } from './migrations/1765800000000-IndexAngelDevilCardReceipts.js';

import { CalendarOccurrenceEntity } from '../modules/calendar/entities/calendar-occurrence.entity.js';
import { AddCalendarOccurrences1765900000000 } from './migrations/1765900000000-AddCalendarOccurrences.js';

import { CapsuleChannelEntity } from '../modules/capsules/entities/capsule-channel.entity.js';
import { CapsuleReleaseEntity } from '../modules/capsules/entities/capsule-release.entity.js';
import { AddCapsuleRegistryTables1766000000000 } from './migrations/1766000000000-AddCapsuleRegistryTables.js';

export const ALL_ENTITIES = [
  CapsuleChannelEntity,
  CapsuleReleaseEntity,
  OrbitMemberEntity,
  AnnouncementEntity,
  AnnouncementReceiptEntity,
  StudioCalendarEventEntity,
  CalendarOccurrenceEntity,
  MemberBusySnapshotEntity,
  NotificationEntity,
  NotificationReadEntity,
  MiniAppEntity,
  MiniAppVersionEntity,
  MiniAppKvEntity,
  MiniAppPlayRecordEntity,
  MiniAppPlayDailyEntity,
  MiniAppRatingEntity,
  UserBotTokenEntity,
  UserPetProfileEntity,
  EconomyAccountEntity,
  EconomyHoldEntity,
  EconomyLedgerEntryEntity,
  MiniAppCredentialEntity,
  EconomyOrderEntity,
  EconomyOrderParticipantEntity,
  // LecPunch 21 张融合业务表
  PunchTeamEntity,
  PunchUserEntity,
  PunchNetworkPolicyEntity,
  PunchMemberEligibilityEntity,
  PunchAttendanceSessionEntity,
  PunchDurationAdjustmentEntity,
  PunchAdjustmentBucketEntity,
  PunchPointLedgerEntity,
  PunchCardGameEntity,
  PunchCardActionArchiveEntity,
  PunchCardWeekArchiveEntity,
  PunchAssessmentWeekEntity,
  PunchAssessmentMembershipEntity,
  PunchNotificationEntity,
  PunchNotificationReceiptEntity,
  PunchReportEntity,
  PunchGitHubSourceEntity,
  PunchWeeklyReportRefEntity,
  PunchTeamEventEntity,
  PunchTeamLedgerEntryEntity,
  PunchSkinUnlockEntity,
  OrbitReleaseContributorEntity,
  PunchTitleAchievementEntity,
  // Orbit 托管云函数 FaaS 3 张核心表
  MiniAppFunctionBundleEntity,
  MiniAppGlobalKvEntity,
  MiniAppSecretEntity,
  // Orbit 统一发信发件箱与模板库
  MailMessageEntity,
  MailTemplateEntity,
];

export const ALL_MIGRATIONS = [
  InitialSchema1764000000000,
  AddPunchTables1764100000000,
  AddMiniAppVersionIconUrl1764200000000,
  AddMiniAppFunctions1764300000000,
  AddOrbitMemberProfileFields1764400000000,
  AddMiniAppEngagementTables1764500000000,
  AddMiniAppPlayDaily1764600000000,
  AddDutySchedule1764800000000,
  AddStudioCalendarAndFreeBusy1764900000000,
  AddTitleUnlocksAndReleaseContributors1765000000000,
  AddTitleAchievementRecords1765100000000,
  AddMailOutboxTable1765200000000,
  AddOrbitMemberTestAccountFlag1765300000000,
  AddMailTemplatesTable1765400000000,
  IndexMailBatchKeys1765500000000,
  AddAttendanceNetworkExemption1765600000000,
  AddWeeklyReportContent1765700000000,
  IndexAngelDevilCardReceipts1765800000000,
  AddCalendarOccurrences1765900000000,
  AddCapsuleRegistryTables1766000000000,
  AddUserBotTokensAndPetProfiles1766100000000,
  AddMiniAppWorkshopVisibility1766200000000,
  AddMiniAppVersionRequestedVisibility1766300000000,
];

export function buildTypeOrmOptions(cfg: AppConfig): DataSourceOptions {
  if (!cfg.databaseUrl) {
    throw new Error('必须配置 DATABASE_URL（PostgreSQL 连接串）');
  }
  return {
    type: 'postgres',
    url: cfg.databaseUrl,
    entities: ALL_ENTITIES,
    migrations: ALL_MIGRATIONS,
    migrationsRun: cfg.dbRunMigrations,
    synchronize: cfg.dbSynchronize,
    logging: cfg.nodeEnv === 'development' ? ['error', 'warn'] : ['error'],
    extra: {
      max: 20,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    },
  };
}

/** 供 TypeORM CLI 与独立迁移脚本使用的 DataSource 实例。 */
export function createStandaloneDataSource(cfg: AppConfig): DataSource {
  return new DataSource(buildTypeOrmOptions(cfg));
}
