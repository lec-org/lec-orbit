import { AssessmentMemberState, AssessmentResultState } from '../../common/business-enums.js';

import { AttendanceState, PunchMemberState } from '../../common/business-enums.js';

/**
 * 周统计、团队排行榜与周考核服务（PostgreSQL TypeORM 版）：
 * - 原生融合 Economy punch_minutes 交易时长与卡牌工坊娱乐时长（含历史周归档与待触发加速结算）；
 * - 内置 60 秒后台周考核观测与跨周自动结算任务（配置 ASSESSMENT_START_WEEK 后自动生效），
 *   与原 LecPunch AssessmentService 100% 规则等价；
 * - 暴露 /stats/* 与 /assessment/* 全部兼容接口。
 */
import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';

import { In, IsNull, Not, Repository } from 'typeorm';

import { getShanghaiWeekKey } from '../../common/utils/week-key.js';

import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';

import { OrbitPermission } from '../auth/auth.types.js';

import { EconomyLedgerService } from '../economy/economy-ledger.service.js';

import {
  PunchAssessmentMembershipEntity,
  PunchAssessmentWeekEntity,
} from './entities/punch-assessment.entities.js';

import {
  PunchAttendanceSessionEntity,
  PunchDurationAdjustmentEntity,
} from './entities/punch-attendance.entities.js';

import { PunchCardGameEntity } from './entities/punch-cards.entities.js';

import { PunchUserEntity } from './entities/punch-core.entities.js';

import {
  ASSESSMENT_SETTLEMENT_DELAY_MS,
  createAssessmentWeek,
  finalizeAssessmentWeek,
  observeAssessmentWeek,
  validateAssessmentStartWeek,
  type AssessmentMemberSnapshot,
  type AssessmentTotals,
  type AssessmentWeekState,
} from './punch-assessment-engine.js';

import { RequirePunchPermissions, PunchAuthGuard, PunchCurrentUser, type PunchAuthUser } from './punch-auth.guard.js';

import { PunchCardsService } from './punch-cards.service.js';

import {
  ATTENDANCE_MAX_SECONDS,
  assessmentEnrollYears,
  comprehensiveDurationSeconds,
  isValidEnrollmentYear,
  mondayKeyToIsoWeek,
  newObjectIdHex,
  parseIsoWeekToMondayKey,
  requiresWeeklyAssessment,
  weeklyGoalSeconds,
} from './punch-shared.util.js';

import { addShanghaiDays } from './punch-title-engine.js';

import { PunchTitlesService } from './punch-titles.service.js';

import { PunchUsersService } from './punch-users.service.js';



export const OBSERVE_INTERVAL_MS = 60_000;
