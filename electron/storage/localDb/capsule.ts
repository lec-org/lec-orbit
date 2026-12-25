import { CalendarSubscriptionSource, TimetableSource } from '../../../src/shared/business-enums';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DocRecentItem, WeeklyDraftRecord } from '../../../src/shared/ipc';
import { getOrbitEndpoints } from '../../../src/shared/env';
import { recentDocPages } from '../../doc/docRoute';
import {
  OrbitAppManifestSchema,
  type InstalledMiniAppRecord,
  type MiniAppDisplayMode,
  type MiniAppPermissionScope,
  type MiniAppUserPref,
} from '../../../src/shared/miniapp';
import {
  COURSE_COLOR_PALETTE,
  DEFAULT_TIMETABLE_ID,
  DEFAULT_TIMETABLE_NAME,
  SWPU_CHENGDU_DEFAULT_SLOTS,
  formatLocalDate,
  formatWeeksCompact,
  getStartOfWeekLocal,
  type ApplySwpuImportInput,
  type CreateScheduleInput,
  type OrbitSharePackage,
  type SaveTimetableInput,
  type ScheduleCourse,
  type ScheduleCourseWithMeetings,
  type ScheduleDetail,
  type ScheduleMeeting,
  type ScheduleSummary,
  type ScheduleTimetable,
  type TimetableSlot,
  type UpdateScheduleInput,
  type UpsertCourseInput,
} from '../../../src/shared/schedule';
import {
  CALENDAR_COLOR_PALETTE,
  DEFAULT_CN_HOLIDAY_SUBSCRIPTION_ID,
  DEFAULT_PERSONAL_CALENDAR_ID,
  DEFAULT_STUDIO_CALENDAR_ID,
  type CalendarCategory,
  type CalendarEvent,
  type CalendarSnapshot,
  type CalendarSubscription,
  type CalendarSubscriptionItem,
  type CalendarTask,
  type SaveCalendarCategoryInput,
  type SaveCalendarSubscriptionInput,
  type UpsertCalendarEventInput,
  type UpsertCalendarTaskInput,
} from '../../../src/shared/calendar';
import type { ParsedCalendarEntry } from '../../../src/shared/icsParser';
import type { CapsuleArtifactRecord, CapsuleChannelState, CapsulePersistencePort, CapsuleScope } from '../../capsules/capsuleTypes';

import type { LocalDbHost, SqliteDatabaseLike } from './types';

export const capsuleRepo = {
  capsuleDb(this: LocalDbHost): SqliteDatabaseLike {
    if (!this.db || !this.isPersistent()) throw new Error('胶囊持久化不可用');
    return this.db;
  },

  getCapsuleChannel(this: LocalDbHost, { environment, channel }: CapsuleScope): CapsuleChannelState | null {
    const row = this.capsuleDb().prepare(
      'SELECT * FROM capsule_channels WHERE environment = ? AND channel = ?',
    ).get(environment, channel);
    if (!row) return null;
    return {
      environment, channel,
      highestPolicySeq: Number(row.highest_policy_seq),
      acceptedPolicy: row.accepted_policy == null ? null : JSON.parse(String(row.accepted_policy)),
      payloadSha256: row.payload_sha256 as string | null,
      etag: row.etag as string | null,
      stagedArtifactId: row.staged_artifact_id as string | null,
      activeArtifactId: row.active_artifact_id as string | null,
      lastKnownGoodId: row.last_known_good_id as string | null,
      previousGoodId: row.previous_good_id as string | null,
      pendingBoot: row.pending_boot == null ? null : JSON.parse(String(row.pending_boot)),
      lastSuccessfulCheckAt: row.last_successful_check_at as number | null,
      lastPolicyChangedAt: row.last_policy_changed_at as number | null,
      lastCheckError: row.last_check_error as string | null,
    };
  },

  listCapsuleArtifacts(this: LocalDbHost, { environment, channel }: CapsuleScope): CapsuleArtifactRecord[] {
    return this.capsuleDb().prepare(
      'SELECT * FROM capsule_artifacts WHERE environment = ? AND channel = ?',
    ).all(environment, channel).map((row) => ({
      environment, channel,
      artifactId: String(row.artifact_id),
      revision: Number(row.revision),
      signedPolicy: JSON.parse(String(row.signed_policy)),
      filesSha256: String(row.files_sha256),
      installedAt: Number(row.installed_at),
      healthyAt: row.healthy_at as number | null,
      failedVersions: JSON.parse(String(row.failed_versions ?? '[]')),
      gcPending: Boolean(row.gc_pending),
    }));
  },

  saveCapsuleChannel(this: LocalDbHost, state: CapsuleChannelState, records: CapsuleArtifactRecord[] = [], removeId?: string): void {
    const db = this.capsuleDb();
    const { environment, channel } = state;
    this.withWriteTx(() => {
      const prior = this.getCapsuleChannel(state);
      if (prior && (prior.highestPolicySeq > state.highestPolicySeq ||
          (prior.highestPolicySeq === state.highestPolicySeq && prior.payloadSha256 !== state.payloadSha256))) {
        throw new Error('胶囊策略序号倒退或摘要冲突');
      }
      for (const item of records) {
        if (item.environment !== environment || item.channel !== channel) throw new Error('制品作用域不匹配');
        db.prepare(`INSERT INTO capsule_artifacts
          (environment, channel, artifact_id, revision, signed_policy, files_sha256,
           installed_at, healthy_at, failed_versions, gc_pending)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(environment, channel, artifact_id) DO UPDATE SET
            signed_policy = excluded.signed_policy, installed_at = excluded.installed_at,
            healthy_at = excluded.healthy_at, failed_versions = excluded.failed_versions,
            gc_pending = excluded.gc_pending
          WHERE revision = excluded.revision AND files_sha256 = excluded.files_sha256`)
          .run(environment, channel, item.artifactId, item.revision, JSON.stringify(item.signedPolicy),
            item.filesSha256, item.installedAt, item.healthyAt, JSON.stringify(item.failedVersions), Number(item.gcPending));
        if (!db.prepare('SELECT changes() AS changed').get()?.changed) throw new Error('制品修订号或清单摘要冲突');
      }
      if (removeId) {
        db.prepare('DELETE FROM capsule_artifacts WHERE environment = ? AND channel = ? AND artifact_id = ?')
          .run(environment, channel, removeId);
      }
      for (const id of new Set([state.stagedArtifactId, state.activeArtifactId, state.lastKnownGoodId,
        state.previousGoodId, state.pendingBoot?.artifactId])) {
        if (id == null) continue;
        if (!db.prepare(`SELECT 1 FROM capsule_artifacts
            WHERE environment = ? AND channel = ? AND artifact_id = ? AND gc_pending = 0`).get(environment, channel, id)) {
          throw new Error('胶囊指针未指向本渠道可用制品');
        }
      }
      db.prepare(`INSERT INTO capsule_channels
        (environment, channel, highest_policy_seq, accepted_policy, payload_sha256, etag,
         staged_artifact_id, active_artifact_id, last_known_good_id, previous_good_id,
         pending_boot, last_successful_check_at, last_policy_changed_at, last_check_error)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(environment, channel) DO UPDATE SET
          highest_policy_seq = excluded.highest_policy_seq, accepted_policy = excluded.accepted_policy,
          payload_sha256 = excluded.payload_sha256, etag = excluded.etag,
          staged_artifact_id = excluded.staged_artifact_id, active_artifact_id = excluded.active_artifact_id,
          last_known_good_id = excluded.last_known_good_id, previous_good_id = excluded.previous_good_id,
          pending_boot = excluded.pending_boot, last_successful_check_at = excluded.last_successful_check_at,
          last_policy_changed_at = excluded.last_policy_changed_at, last_check_error = excluded.last_check_error`)
        .run(environment, channel, state.highestPolicySeq, state.acceptedPolicy && JSON.stringify(state.acceptedPolicy),
          state.payloadSha256, state.etag, state.stagedArtifactId, state.activeArtifactId, state.lastKnownGoodId,
          state.previousGoodId, state.pendingBoot && JSON.stringify(state.pendingBoot), state.lastSuccessfulCheckAt,
          state.lastPolicyChangedAt, state.lastCheckError);
    });
  },
};

export type CapsuleRepo = typeof capsuleRepo;
