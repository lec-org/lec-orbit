import { PunchMemberState } from '../../common/business-enums.js';

/**
 * 工作室称号系统服务（PostgreSQL TypeORM 版，完整实现 29 项自动判定称号、
 * 课表快照与兜底接入、GitHub Release PR 贡献者统计、长期称号原子持久化、显隐开关、30 秒团队快照 single-flight 缓存与全员亮牌徽章映射）。
 */
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Logger,
  Patch,
  UseGuards,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';

import { In, MoreThanOrEqual, Not, Repository } from 'typeorm';

import { z } from 'zod';

import { getShanghaiWeekKey } from '../../common/utils/week-key.js';

import {
  MemberBusySnapshotEntity,
  type BusyScheduleSnapshot,
} from '../calendar/entities/member-busy-snapshot.entity.js';

import { EconomyLedgerService } from '../economy/economy-ledger.service.js';

import { OrbitMemberEntity } from '../roster/entities/orbit-member.entity.js';

import {
  PunchAttendanceSessionEntity,
  PunchDurationAdjustmentEntity,
} from './entities/punch-attendance.entities.js';

import {
  PunchCardActionArchiveEntity,
  PunchCardGameEntity,
  PunchCardWeekArchiveEntity,
} from './entities/punch-cards.entities.js';

import { PunchUserEntity } from './entities/punch-core.entities.js';

import { PunchTitleAchievementEntity } from './entities/punch-title-achievement.entity.js';

import { GitHubContributorSyncService } from './github-contributor-sync.service.js';

import { PunchAuthGuard, PunchCurrentUser, type PunchAuthUser } from './punch-auth.guard.js';

import { CARD_CATALOG } from './punch-card-engine.js';

import { assessmentEnrollYears } from './punch-shared.util.js';

import {
  TITLE_BY_ID,
  TITLE_CATALOG,
  TITLE_TIER_BASE,
  computeTitleAchievementTier,
  formatTitleTierText,
  toMemberTitleBadge,
  type MemberTitleBadge,
  type TitleAchievementTier,
  type TitleDefinition,
  type TitleEvaluationItem,
} from './punch-title-catalog.js';

import {
  addShanghaiDays,
  evaluateTeamTitles,
  extractAngelDevilEventFromReceipt,
  extractCardInteractionsFromReceipt,
  extractGambleEventFromReceipt,
  extractNonOverlappingStreakKeys,
  getTitleLookbackStartDate,
  hasSsrPityInReceipt,
  projectMemberTitleDisplay,
  shanghaiDayStartMs,
  type MemberTitleEvaluation,
  type TitleEngineAngelDevilEvent,
  type TitleEngineCardInteraction,
  type TitleEngineGambleEvent,
  type TitleEngineSession,
} from './punch-title-engine.js';

import { PunchUsersService } from './punch-users.service.js';



export const TEAM_CACHE_TTL_MS = 30_000;

export interface CachedTeamTitles {
  computedAt: number;
  weekKey: string;
  byUserId: Map<string, MemberTitleEvaluation>;
}

export const EquipTitleSchema = z.object({
  titleId: z.string().trim().nullable().optional(),
});

export const ToggleTitleVisibilitySchema = z.object({
  titleId: z.string().trim().min(1),
  hidden: z.boolean(),
});

export interface CardTitleDataBundle {
  currentWeekCardInteractions: TitleEngineCardInteraction[];
  gambleEventsByUser: Map<string, TitleEngineGambleEvent[]>;
  angelDevilEventsByUser: Map<string, TitleEngineAngelDevilEvent[]>;
  ssrPityUsers: Set<string>;
  ssrPityReceiptKeysByUser: Map<string, string[]>;
  discoveredCardCountByUser: Map<string, number>;
  entertainmentByUserWeek: Map<string, number>;
}
