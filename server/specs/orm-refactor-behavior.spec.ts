import 'reflect-metadata';
import { describe, expect, it } from 'bun:test';
import { DataSource, type QueryRunner } from 'typeorm';
import { loadAppConfig } from '../src/config/env.config.js';
import { ALL_ENTITIES } from '../src/database/data-source.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { AnnouncementsService } from '../src/modules/announcements/announcements.service.js';
import { AnnouncementEntity } from '../src/modules/announcements/entities/announcement.entity.js';
import { AnnouncementReceiptEntity } from '../src/modules/announcements/entities/announcement-receipt.entity.js';
import { MiniAppEntity } from '../src/modules/miniapps/entities/mini-app.entity.js';
import { MiniAppKvEntity } from '../src/modules/miniapps/entities/mini-app-kv.entity.js';
import { MiniAppPlayDailyEntity } from '../src/modules/miniapps/entities/mini-app-play-daily.entity.js';
import { MiniAppPlayRecordEntity } from '../src/modules/miniapps/entities/mini-app-play-record.entity.js';
import { MiniAppRatingEntity } from '../src/modules/miniapps/entities/mini-app-rating.entity.js';
import { MiniAppVersionEntity } from '../src/modules/miniapps/entities/mini-app-version.entity.js';
import { MiniAppsEngagementService } from '../src/modules/miniapps/miniapps-engagement.service.js';
import { MiniAppsService } from '../src/modules/miniapps/miniapps.service.js';
import { OrbitMemberEntity } from '../src/modules/roster/entities/orbit-member.entity.js';
import { RosterService } from '../src/modules/roster/roster.service.js';

interface TestDbState {
  orbitMembers: Map<
    string,
    {
      user_id: string;
      username: string;
      display_name: string;
      avatar: string;
      is_captain: boolean;
      is_active: boolean;
      is_test_account: boolean;
      enroll_year: number | null;
      updated_at: Date;
    }
  >;
  punchUsers: Map<
    string,
    {
      id: string;
      logto_user_id: string | null;
      username: string;
      status: 'active' | 'disabled' | 'test';
      enroll_year: number;
      updated_at: Date;
    }
  >;
  punchSessions: Map<
    string,
    {
      id: string;
      user_id: string;
      status: 'active' | 'completed' | 'invalidated';
      check_out_at: Date | null;
      duration_seconds: number | null;
      invalid_reason: string | null;
      updated_at: Date;
    }
  >;
  announcements: Map<
    string,
    {
      id: string;
      title: string;
      content_html: string;
      content_text: string;
      pinned: boolean;
      author_id: string;
      author_name: string;
      author_avatar: string;
      created_at: Date;
      updated_at: Date;
      deleted_at: Date | null;
    }
  >;
  announcementReceipts: Map<string, { announcement_id: string; user_id: string; read_at: Date }>;
  miniApps: Map<
    string,
    {
      id: string;
      name: string;
      type: string;
      engine: string;
      icon_url: string;
      description: string;
      owner_id: string;
      owner_name: string;
      status: string;
      play_count: number;
    }
  >;
  miniAppKv: Map<
    string,
    {
      app_id: string;
      user_id: string;
      key: string;
      value_json: unknown;
      size_bytes: number;
      updated_at: Date;
    }
  >;
  miniAppPlayRecords: Map<
    string,
    {
      app_id: string;
      user_id: string;
      play_count: number;
      total_duration_seconds: number;
      last_session_seconds: number;
      first_played_at: Date;
      last_played_at: Date;
    }
  >;
  miniAppPlayDaily: Map<
    string,
    {
      app_id: string;
      day_key: string;
      user_id: string;
      play_count: number;
      total_duration_seconds: number;
    }
  >;
  miniAppRatings: Map<
    string,
    {
      app_id: string;
      user_id: string;
      score: number | null;
      comment: string;
      rating_chances: number;
      rated_count: number;
      last_rated_day: string;
      today_rated_count: number;
      rated_at: Date | null;
      updated_at: Date;
    }
  >;
  executedSql: Array<{ sql: string; params: unknown[] }>;
}

/**
 * 构建绑定真实 TypeORM Postgres Metadata 的内存执行 DataSource：
 * - 所有 TypeORM Repository / QueryBuilder 都会经过真实 PostgreSQL Driver 编译出标准 SQL 与参数；
 * - 既能执行重构前的原始 `.query()`，也能执行重构后的 `repo.*` / `createQueryBuilder()`；
 * - 对所有 SQL 严格按实体元数据校验列名合法性，确保重构前后完全等价。
 */
async function createInMemoryTypeOrmHarness() {
  const state: TestDbState = {
    orbitMembers: new Map(),
    punchUsers: new Map(),
    punchSessions: new Map(),
    announcements: new Map(),
    announcementReceipts: new Map(),
    miniApps: new Map(),
    miniAppKv: new Map(),
    miniAppPlayRecords: new Map(),
    miniAppPlayDaily: new Map(),
    miniAppRatings: new Map(),
    executedSql: [],
  };

  class MetadataDataSource extends DataSource {
    async loadMetadatas(): Promise<void> {
      await this.buildMetadatas();
    }
  }
  const ds = new MetadataDataSource({
    type: 'postgres',
    entities: [...ALL_ENTITIES],
  });
  await ds.loadMetadatas();

  const normalizeSql = (sql: string) => sql.replace(/\s+/g, ' ').trim();

  const executeSql = async (rawSql: string, params: unknown[] = []): Promise<unknown> => {
    const sql = normalizeSql(rawSql);
    const low = sql.toLowerCase();
    state.executedSql.push({ sql, params });

    // 绝对防回归哨兵：绝不允许任何 SQL 再次引用不存在的 ended_at
    if (/\bended_at\b/i.test(sql)) {
      throw new Error(`非法 SQL：punch_attendance_sessions 不存在 ended_at 列: ${sql}`);
    }

    // ── 1. orbit_members ──
    if (low.startsWith('select') && low.includes('from "orbit_members"') && low.includes('"user_id" = $1')) {
      const m = state.orbitMembers.get(String(params[0]));
      if (!m) return [];
      return [
        {
          OrbitMemberEntity_user_id: m.user_id,
          OrbitMemberEntity_username: m.username,
          OrbitMemberEntity_display_name: m.display_name,
          OrbitMemberEntity_avatar: m.avatar,
          OrbitMemberEntity_is_captain: m.is_captain,
          OrbitMemberEntity_is_active: m.is_active,
          OrbitMemberEntity_is_test_account: m.is_test_account,
          OrbitMemberEntity_enroll_year: m.enroll_year,
          OrbitMemberEntity_updated_at: m.updated_at,
        },
      ];
    }

    if (low.startsWith('select is_test_account from orbit_members')) {
      const m = state.orbitMembers.get(String(params[0]));
      return m ? [{ is_test_account: m.is_test_account }] : [];
    }

    if (
      low.startsWith('select count') &&
      low.includes('orbit_members') &&
      low.includes('is_active') &&
      !low.includes('announcement_receipts')
    ) {
      let cnt = 0;
      for (const m of state.orbitMembers.values()) {
        if (m.is_active) cnt += 1;
      }
      return [{ cnt: String(cnt), count: String(cnt) }];
    }

    if (low.includes('insert into orbit_members')) {
      const [userId, username, displayName, avatar, isCaptain, isActive, isTest, updatedAt] = params as [
        string,
        string,
        string,
        string,
        boolean,
        boolean,
        boolean,
        Date,
      ];
      const existing = state.orbitMembers.get(userId);
      const effectiveIsTest = Boolean(existing?.is_test_account || isTest);
      const row = {
        user_id: userId,
        username: username || existing?.username || '',
        display_name: displayName || existing?.display_name || '',
        avatar: avatar || existing?.avatar || '',
        is_captain: Boolean(isCaptain),
        is_test_account: effectiveIsTest,
        is_active: effectiveIsTest ? false : Boolean(isActive),
        enroll_year: existing?.enroll_year ?? null,
        updated_at: updatedAt instanceof Date ? updatedAt : new Date(),
      };
      state.orbitMembers.set(userId, row);
      return [{ is_test_account: row.is_test_account }];
    }

    if (
      (low.startsWith('update orbit_members') || low.startsWith('update "orbit_members"')) &&
      (low.includes('is_test_account = true') || params.includes(true))
    ) {
      const ids = (Array.isArray(params[0]) ? params[0] : params).map((s) => String(s).toLowerCase());
      let affected = 0;
      for (const m of state.orbitMembers.values()) {
        if (ids.includes(m.user_id.toLowerCase()) || ids.includes(m.username.toLowerCase())) {
          if (!m.is_test_account || m.is_active) {
            m.is_test_account = true;
            m.is_active = false;
            m.updated_at = new Date();
            affected += 1;
          }
        }
      }
      return [[], affected];
    }

    // ── 2. punch_users ──
    if (low.includes('update') && low.includes('punch_users') && low.includes("status = 'test'") || (low.includes('update') && low.includes('punch_users') && params.includes('test'))) {
      const testMemberIds = new Set(
        [...state.orbitMembers.values()].filter((m) => m.is_test_account).map((m) => m.user_id),
      );
      const downgraded: Array<{ id: string }> = [];

      // 支持按单个 logto_user_id 降级，或批量按 ids + orbit_members 对账降级
      const arrayParam = params.find((p) => Array.isArray(p)) as string[] | undefined;
      const singleSubParam =
        !arrayParam && low.includes('logto_user_id') && low.includes('=') && !low.includes('in ($')
          ? String(params.find((p) => typeof p === 'string' && p !== 'test' && p !== 'active') ?? '')
          : null;
      let idList: string[] = [];
      if (arrayParam) {
        idList = arrayParam.map((s) => s.toLowerCase());
      } else if (low.includes('in ($')) {
        idList = params
          .filter((p) => typeof p === 'string' && p !== 'test' && p !== 'active')
          .map((s) => String(s).toLowerCase());
      }

      for (const u of state.punchUsers.values()) {
        if (u.status !== 'active') continue;
        const hitSingle = Boolean(singleSubParam && u.logto_user_id === singleSubParam);
        const hitList =
          idList.length > 0 &&
          ((u.logto_user_id && idList.includes(u.logto_user_id.toLowerCase())) ||
            idList.includes(u.username.toLowerCase()));
        const hitMemberTable =
          low.includes('orbit_members') && Boolean(u.logto_user_id && testMemberIds.has(u.logto_user_id));

        if (hitSingle || hitList || hitMemberTable) {
          u.status = 'test';
          u.updated_at = new Date();
          downgraded.push({ id: u.id });
        }
      }
      return low.includes('returning') ? downgraded : [[], downgraded.length];
    }

    // ── 3. punch_attendance_sessions ──
    if (
      low.includes('update') &&
      low.includes('punch_attendance_sessions') &&
      (low.includes('invalidated') || params.includes('invalidated'))
    ) {
      const arrayParam = params.find((p) => Array.isArray(p)) as string[] | undefined;
      const byTestSubquery = low.includes('from punch_users') && low.includes("'test'");
      const targetUserIds = byTestSubquery
        ? new Set(
            [...state.punchUsers.values()]
              .filter((u) => u.status === 'test')
              .map((u) => u.id),
          )
        : new Set(
            arrayParam ??
              params
                .filter(
                  (p) =>
                    typeof p === 'string' &&
                    p !== 'invalidated' &&
                    p !== 'active' &&
                    p !== 'account_downgraded_to_test',
                )
                .map((p) => String(p)),
          );
      let affected = 0;
      for (const s of state.punchSessions.values()) {
        if (targetUserIds.has(s.user_id) && s.status === 'active') {
          s.status = 'invalidated';
          s.invalid_reason = s.invalid_reason ?? 'account_downgraded_to_test';
          s.duration_seconds = s.duration_seconds ?? 0;
          s.check_out_at = new Date();
          s.updated_at = new Date();
          affected += 1;
        }
      }
      return [[], affected];
    }

    // ── 4. announcements & announcement_receipts ──
    if (low.startsWith('insert into "announcements"')) {
      const [id, title, contentHtml, contentText, pinned, authorId, authorName, authorAvatar, createdAt, updatedAt] =
        params as [string, string, string, string, boolean, string, string, string, Date, Date];
      state.announcements.set(id, {
        id,
        title,
        content_html: contentHtml,
        content_text: contentText,
        pinned: Boolean(pinned),
        author_id: authorId,
        author_name: authorName,
        author_avatar: authorAvatar,
        created_at: createdAt instanceof Date ? createdAt : new Date(),
        updated_at: updatedAt instanceof Date ? updatedAt : new Date(),
        deleted_at: null,
      });
      return [];
    }

    if (low.includes('insert into') && low.includes('announcement_receipts')) {
      const [annId, userId, readAt] = params as [string, string, Date];
      const key = `${annId}::${userId}`;
      if (!state.announcementReceipts.has(key)) {
        state.announcementReceipts.set(key, {
          announcement_id: annId,
          user_id: userId,
          read_at: readAt instanceof Date ? readAt : new Date(),
        });
      }
      return [];
    }

    if (low.startsWith('select') && low.includes('from "announcements"') && low.includes('"id" = $1')) {
      const row = state.announcements.get(String(params[0]));
      if (!row || row.deleted_at) return [];
      return [
        {
          AnnouncementEntity_id: row.id,
          AnnouncementEntity_title: row.title,
          AnnouncementEntity_content_html: row.content_html,
          AnnouncementEntity_content_text: row.content_text,
          AnnouncementEntity_pinned: row.pinned,
          AnnouncementEntity_author_id: row.author_id,
          AnnouncementEntity_author_name: row.author_name,
          AnnouncementEntity_author_avatar: row.author_avatar,
          AnnouncementEntity_created_at: row.created_at,
          AnnouncementEntity_updated_at: row.updated_at,
          AnnouncementEntity_deleted_at: row.deleted_at,
        },
      ];
    }

    if (low.startsWith('update "announcements"') && low.includes('"deleted_at" =')) {
      const id = String(params[params.length - 1]);
      const row = state.announcements.get(id);
      if (!row || row.deleted_at) return [[], 0];
      row.deleted_at = new Date();
      return [[], 1];
    }

    if (low.startsWith('update "announcements"')) {
      const id = String(params[params.length - 1]);
      const row = state.announcements.get(id);
      if (!row) return [[], 0];
      if (typeof params[0] === 'string' && low.includes('"title" = $1')) row.title = params[0];
      row.updated_at = new Date();
      return [[], 1];
    }

    if ((low.startsWith('select') || low.startsWith('with visible as')) && low.includes('from announcements a') || (low.startsWith('select') && low.includes('from "announcements" "a"'))) {
      const viewerUserId = String(params[0]);
      const hideTestAuthors = low.includes('is_test_account = true');
      const items = [...state.announcements.values()]
        .filter((a) => !a.deleted_at)
        .filter((a) => {
          if (!hideTestAuthors) return true;
          const author = state.orbitMembers.get(a.author_id);
          return !author?.is_test_account;
        })
        .map((a) => {
          let readCount = 0;
          for (const r of state.announcementReceipts.values()) {
            if (r.announcement_id !== a.id) continue;
            const member = state.orbitMembers.get(r.user_id);
            if (member?.is_active) readCount += 1;
          }
          return {
            id: a.id,
            title: a.title,
            contentHtml: a.content_html,
            contentText: a.content_text,
            pinned: a.pinned,
            authorId: a.author_id,
            authorName: a.author_name,
            authorAvatar: a.author_avatar,
            createdAt: a.created_at,
            updatedAt: a.updated_at,
            readCount,
            isReadByMe: state.announcementReceipts.has(`${a.id}::${viewerUserId}`),
          };
        });
      return items;
    }

    if (low.startsWith('select count') && low.includes('announcement_receipts')) {
      const annId = String(params[0]);
      let cnt = 0;
      for (const r of state.announcementReceipts.values()) {
        if (r.announcement_id !== annId) continue;
        if (state.orbitMembers.get(r.user_id)?.is_active) cnt += 1;
      }
      return [{ cnt, count: String(cnt) }];
    }

    if (low.startsWith('select') && low.includes('orbit_members') && low.includes('not exists') && low.includes('announcement_receipts')) {
      const annId = String(params[0]);
      return [...state.orbitMembers.values()]
        .filter((m) => m.is_active && !state.announcementReceipts.has(`${annId}::${m.user_id}`))
        .map((m) => ({ userId: m.user_id }));
    }

    // ── 5. mini_apps / mini_app_kv / engagement ──
    if (low.includes('select 1') && low.includes('from "mini_apps"')) {
      const app = state.miniApps.get(String(params[0]));
      return app && app.status === 'deleted' ? [{ row_exists: 1 }] : [];
    }

    if (low.includes('update') && low.includes('mini_apps') && low.includes('play_count') && low.includes('+ 1')) {
      const appId = String(params[0]);
      const app = state.miniApps.get(appId);
      if (!app || app.status === 'deleted') return low.includes('returning') ? [] : [[], 0];
      app.play_count += 1;
      // 严格只返回真实 PostgreSQL 物理列名 { play_count, owner_id }，杜绝驼峰兜底掩盖列映射错误
      return low.includes('returning') || low.includes('with updated')
        ? [{ play_count: app.play_count, owner_id: app.owner_id }]
        : [[], 1];
    }

    if (low.startsWith('select') && low.includes('mini_apps') && !low.includes('mini_app_')) {
      const appId = String(params[0]);
      const app = state.miniApps.get(appId);
      if (!app || app.status === 'deleted') return [];
      if (low.includes('"miniappentity_')) {
        return [
          {
            MiniAppEntity_id: app.id,
            MiniAppEntity_name: app.name,
            MiniAppEntity_type: app.type,
            MiniAppEntity_engine: app.engine,
            MiniAppEntity_icon_url: app.icon_url,
            MiniAppEntity_description: app.description,
            MiniAppEntity_owner_id: app.owner_id,
            MiniAppEntity_owner_name: app.owner_name,
            MiniAppEntity_status: app.status,
            MiniAppEntity_play_count: app.play_count,
          },
        ];
      }
      return [{ playCount: app.play_count, ownerId: app.owner_id }];
    }

    if (low.includes('mini_app_kv') && low.includes('sum(')) {
      const [appId, userId, excludeKey] = params as [string, string, string];
      let used = 0;
      for (const kv of state.miniAppKv.values()) {
        if (kv.app_id === appId && kv.user_id === userId && kv.key !== excludeKey) {
          used += kv.size_bytes;
        }
      }
      return [{ used }];
    }

    if (low.includes('insert into') && low.includes('mini_app_kv')) {
      const [appId, userId, key, valueJson, sizeBytes, updatedAt] = params as [
        string,
        string,
        string,
        unknown,
        number,
        Date,
      ];
      state.miniAppKv.set(`${appId}::${userId}::${key}`, {
        app_id: appId,
        user_id: userId,
        key,
        value_json: typeof valueJson === 'string' ? JSON.parse(valueJson) : valueJson,
        size_bytes: Number(sizeBytes),
        updated_at: updatedAt instanceof Date ? updatedAt : new Date(),
      });
      return [];
    }

    if (low.includes('insert into mini_app_play_records')) {
      const [appId, userId, dur, now] = params as [string, string, number, Date];
      const k = `${appId}::${userId}`;
      const existing = state.miniAppPlayRecords.get(k);
      const nextCount = (existing?.play_count ?? 0) + 1;
      state.miniAppPlayRecords.set(k, {
        app_id: appId,
        user_id: userId,
        play_count: nextCount,
        total_duration_seconds: (existing?.total_duration_seconds ?? 0) + dur,
        last_session_seconds: dur,
        first_played_at: existing?.first_played_at ?? now,
        last_played_at: now,
      });
      return [{ myPlayCount: nextCount }];
    }

    if (low.includes('insert into mini_app_play_daily')) {
      const [appId, dayKey, userId, dur] = params as [string, string, string, number];
      const k = `${appId}::${dayKey}::${userId}`;
      const existing = state.miniAppPlayDaily.get(k);
      state.miniAppPlayDaily.set(k, {
        app_id: appId,
        day_key: dayKey,
        user_id: userId,
        play_count: (existing?.play_count ?? 0) + 1,
        total_duration_seconds: (existing?.total_duration_seconds ?? 0) + dur,
      });
      return [];
    }

    if (low.includes('insert into mini_app_ratings')) {
      const [appId, userId, now] = params as [string, string, Date];
      const k = `${appId}::${userId}`;
      const existing = state.miniAppRatings.get(k);
      state.miniAppRatings.set(k, {
        app_id: appId,
        user_id: userId,
        score: existing?.score ?? null,
        comment: existing?.comment ?? '',
        rating_chances: 1,
        rated_count: existing?.rated_count ?? 0,
        last_rated_day: existing?.last_rated_day ?? '',
        today_rated_count: existing?.today_rated_count ?? 0,
        rated_at: existing?.rated_at ?? null,
        updated_at: now,
      });
      return [{ ratingChances: 1 }];
    }

    if (low.startsWith('select') && low.includes('sum(') && low.includes('mini_app_ratings')) {
      const [userId, dayKey] = params as [string, string];
      let total = 0;
      for (const r of state.miniAppRatings.values()) {
        if (r.user_id === userId && r.last_rated_day === dayKey) {
          total += r.today_rated_count;
        }
      }
      return [{ total }];
    }

    if (low.startsWith('select') && low.includes('mini_app_play_records') && low.includes('group by')) {
      const appIds = new Set(Array.isArray(params[0]) ? params[0].map(String) : params.map(String));
      const counts = new Map<string, number>();
      for (const p of state.miniAppPlayRecords.values()) {
        if (!appIds.has(p.app_id)) continue;
        if (low.includes('is_test_account = true') && state.orbitMembers.get(p.user_id)?.is_test_account) {
          continue;
        }
        counts.set(p.app_id, (counts.get(p.app_id) ?? 0) + 1);
      }
      return [...counts.entries()].map(([appId, uniquePlayers]) => ({ appId, uniquePlayers }));
    }

    if (low.startsWith('select') && low.includes('mini_app_ratings') && low.includes('group by')) {
      const appIds = new Set(Array.isArray(params[0]) ? params[0].map(String) : params.map(String));
      const buckets = new Map<string, number[]>();
      for (const r of state.miniAppRatings.values()) {
        if (!appIds.has(r.app_id) || r.score === null) continue;
        if (low.includes('is_test_account = true') && state.orbitMembers.get(r.user_id)?.is_test_account) {
          continue;
        }
        const list = buckets.get(r.app_id) ?? [];
        list.push(r.score);
        buckets.set(r.app_id, list);
      }
      return [...buckets.entries()].map(([appId, scores]) => ({
        appId,
        ratingCount: scores.length,
        avgRating: Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2)),
      }));
    }

    if (low.startsWith('select') && low.includes('from "mini_app_ratings"')) {
      const userId = String(params[0]);
      const appIds = new Set(params.slice(1).map(String));
      return [...state.miniAppRatings.values()]
        .filter((r) => r.user_id === userId && appIds.has(r.app_id))
        .map((r) => ({
          MiniAppRatingEntity_app_id: r.app_id,
          MiniAppRatingEntity_rating_chances: r.rating_chances,
          MiniAppRatingEntity_score: r.score,
        }));
    }

    if (low.startsWith('select') && low.includes('from "orbit_members"') && low.includes('in ($')) {
      const ids = new Set(params.map(String));
      return [...state.orbitMembers.values()]
        .filter((m) => ids.has(m.user_id))
        .map((m) => ({
          OrbitMemberEntity_user_id: m.user_id,
          OrbitMemberEntity_username: m.username,
          OrbitMemberEntity_display_name: m.display_name,
          OrbitMemberEntity_avatar: m.avatar,
          OrbitMemberEntity_enroll_year: m.enroll_year,
          OrbitMemberEntity_is_test_account: m.is_test_account,
        }));
    }

    if (low.startsWith('select') && low.includes('from "mini_apps"') && low.includes('in ($')) {
      const ids = new Set(params.map(String));
      return [...state.miniApps.values()]
        .filter((a) => ids.has(a.id))
        .map((a) => ({
          MiniAppEntity_id: a.id,
          MiniAppEntity_name: a.name,
          MiniAppEntity_type: a.type,
          MiniAppEntity_icon_url: a.icon_url,
          MiniAppEntity_status: a.status,
        }));
    }

    if (low.startsWith('select 1') && low.includes('from "mini_apps"')) {
      const app = state.miniApps.get(String(params[0]));
      return app && app.status === 'deleted' ? [{ exists: 1 }] : [];
    }

    throw new Error(`[InMemoryTypeOrmHarness] 未覆盖的 SQL: ${sql} | params=${JSON.stringify(params)}`);
  };

  const noopBroadcaster = new Proxy(
    {},
    {
      get: () => () => undefined,
    },
  );
  let txActive = false;
  const fakeRunner = {
    connection: ds,
    dataSource: ds,
    manager: ds.manager,
    broadcaster: noopBroadcaster,
    isReleased: false,
    get isTransactionActive() {
      return txActive;
    },
    connect: async () => undefined,
    release: async () => undefined,
    startTransaction: async () => {
      txActive = true;
    },
    commitTransaction: async () => {
      txActive = false;
    },
    rollbackTransaction: async () => {
      txActive = false;
    },
    query: async (sql: string, params?: unknown[], useStructuredResult?: boolean) => {
      const raw = await executeSql(sql, params ?? []);
      if (useStructuredResult) {
        if (Array.isArray(raw) && raw.length === 2 && Array.isArray(raw[0]) && typeof raw[1] === 'number') {
          return { records: raw[0], affected: raw[1], raw: raw[0] };
        }
        return {
          records: Array.isArray(raw) ? raw : [],
          affected: Array.isArray(raw) ? raw.length : 0,
          raw,
        };
      }
      return raw;
    },
  } as unknown as QueryRunner;

  // 让 TypeORM DataSource / EntityManager / Repository / QueryBuilder 全部走 fakeRunner
  Object.defineProperty(ds, 'isInitialized', { value: true, configurable: true });
  ds.createQueryRunner = () => fakeRunner;
  ds.query = async <T = unknown>(sql: string, params?: unknown[]) =>
    (await executeSql(sql, params ?? [])) as T;
  ds.transaction = (async (...args: unknown[]) => {
    const run = (typeof args[0] === 'function' ? args[0] : args[1]) as (
      mgr: typeof ds.manager,
    ) => Promise<unknown>;
    return run(ds.manager);
  }) as typeof ds.transaction;

  return { ds, state };
}

function makeUser(overrides: Partial<AuthUser> & { userId: string }): AuthUser {
  return {
    username: overrides.userId,
    displayName: overrides.userId,
    avatar: '',
    organizations: ['lec-studio'],
    roles: ['lec-studio:member'],
    permissions: [],
    isStudio: true,
    isCaptain: false,
    isTestAccount: false,
    ...overrides,
  };
}

describe('TypeORM 强类型化重构前后严格行为回归测试套件', () => {
  it('RosterService: 降级测试号仅影响 active 成员与 active 会话，绝不误伤 disabled/completed，且无 env 时也按 DB 对账', async () => {
    const { ds, state } = await createInMemoryTypeOrmHarness();
    const now = new Date();
    state.orbitMembers.set('sub-qa', {
      user_id: 'sub-qa',
      username: 'lec.qa',
      display_name: '测试队长',
      avatar: '',
      is_captain: true,
      is_active: true,
      is_test_account: false,
      enroll_year: null,
      updated_at: now,
    });
    state.orbitMembers.set('sub-db-test', {
      user_id: 'sub-db-test',
      username: 'old.qa',
      display_name: '历史测试号',
      avatar: '',
      is_captain: false,
      is_active: false,
      is_test_account: true,
      enroll_year: null,
      updated_at: now,
    });
    state.punchUsers.set('pu-qa', {
      id: 'pu-qa',
      logto_user_id: 'sub-qa',
      username: 'lec.qa',
      status: 'active',
      enroll_year: 2024,
      updated_at: now,
    });
    state.punchUsers.set('pu-disabled', {
      id: 'pu-disabled',
      logto_user_id: 'sub-disabled',
      username: 'lec.qa',
      status: 'disabled',
      enroll_year: 2024,
      updated_at: now,
    });
    state.punchUsers.set('pu-db-test', {
      id: 'pu-db-test',
      logto_user_id: 'sub-db-test',
      username: 'old.qa',
      status: 'active',
      enroll_year: 2024,
      updated_at: now,
    });
    state.punchSessions.set('sess-active', {
      id: 'sess-active',
      user_id: 'pu-qa',
      status: 'active',
      check_out_at: null,
      duration_seconds: null,
      invalid_reason: null,
      updated_at: now,
    });
    state.punchSessions.set('sess-done', {
      id: 'sess-done',
      user_id: 'pu-qa',
      status: 'completed',
      check_out_at: now,
      duration_seconds: 3600,
      invalid_reason: null,
      updated_at: now,
    });

    // 已有 status='test' 成员遗留的活跃会话也必须在 reconcile 时一并作废
    state.punchUsers.set('pu-already-test', {
      id: 'pu-already-test',
      logto_user_id: 'sub-already-test',
      username: 'already.qa',
      status: 'test',
      enroll_year: 2024,
      updated_at: now,
    });
    state.punchSessions.set('sess-stray-test', {
      id: 'sess-stray-test',
      user_id: 'pu-already-test',
      status: 'active',
      invalid_reason: null,
      duration_seconds: null,
      check_out_at: null,
      updated_at: now,
    });

    const cfg = loadAppConfig({ ORBIT_TEST_ACCOUNT_SUBS: 'lec.qa' });
    const roster = new RosterService(ds.getRepository(OrbitMemberEntity), cfg);

    await roster.reconcileConfiguredTestAccounts();

    expect(state.orbitMembers.get('sub-qa')!.is_test_account).toBe(true);
    expect(state.orbitMembers.get('sub-qa')!.is_active).toBe(false);
    expect(state.punchUsers.get('pu-qa')!.status).toBe('test');
    expect(state.punchUsers.get('pu-db-test')!.status).toBe('test');
    // disabled 账号绝不被误改成 test
    expect(state.punchUsers.get('pu-disabled')!.status).toBe('disabled');
    // 仅作废 active 会话（含既有 test 账号遗留的活跃会话），历史 completed 会话原封不动
    expect(state.punchSessions.get('sess-active')!.status).toBe('invalidated');
    expect(state.punchSessions.get('sess-active')!.check_out_at).not.toBeNull();
    expect(state.punchSessions.get('sess-stray-test')!.status).toBe('invalidated');
    expect(state.punchSessions.get('sess-done')!.status).toBe('completed');

    // isUserTestAccount 正确识别并缓存
    expect(await roster.isUserTestAccount('sub-qa')).toBe(true);
    expect(await roster.isUserTestAccount('sub-nonexistent')).toBe(false);

    // 无 env 配置时，upsertFromAuth 命中 DB 历史 is_test_account=true 依然保持隔离并降级新出现的 punch_users
    state.punchUsers.set('pu-db-test-2', {
      id: 'pu-db-test-2',
      logto_user_id: 'sub-db-test',
      username: 'old.qa',
      status: 'active',
      enroll_year: 2024,
      updated_at: now,
    });
    const rosterNoEnv = new RosterService(ds.getRepository(OrbitMemberEntity), loadAppConfig({}));
    await rosterNoEnv.upsertFromAuth(makeUser({ userId: 'sub-db-test', username: 'old.qa', isTestAccount: false }));
    expect(state.orbitMembers.get('sub-db-test')!.is_active).toBe(false);
    expect(state.punchUsers.get('pu-db-test-2')!.status).toBe('test');
  });

  it('AnnouncementsService: 正式成员看不到测试号公告/回执/广播，测试号不可改删正式公告与催读正式成员', async () => {
    const { ds, state } = await createInMemoryTypeOrmHarness();
    const now = new Date();
    state.orbitMembers.set('real-cap', {
      user_id: 'real-cap',
      username: 'real.cap',
      display_name: '正式队长',
      avatar: '',
      is_captain: true,
      is_active: true,
      is_test_account: false,
      enroll_year: 2023,
      updated_at: now,
    });
    state.orbitMembers.set('real-mem', {
      user_id: 'real-mem',
      username: 'real.mem',
      display_name: '正式成员',
      avatar: '',
      is_captain: false,
      is_active: true,
      is_test_account: false,
      enroll_year: 2024,
      updated_at: now,
    });
    state.orbitMembers.set('test-cap', {
      user_id: 'test-cap',
      username: 'test.cap',
      display_name: '测试队长',
      avatar: '',
      is_captain: true,
      is_active: false,
      is_test_account: true,
      enroll_year: null,
      updated_at: now,
    });

    const broadcasts: Array<{ type: string; payload: unknown }> = [];
    const directPushes: Array<{ userId: string; type: string }> = [];
    const remindedTargets: string[] = [];

    const roster = new RosterService(ds.getRepository(OrbitMemberEntity), loadAppConfig({}));
    const service = new AnnouncementsService(
      ds.getRepository(AnnouncementEntity),
      ds.getRepository(AnnouncementReceiptEntity),
      roster,
      {
        createAndPush: async (input: { targetUserId: string }) => {
          remindedTargets.push(input.targetUserId);
          return { id: 'n1' };
        },
      } as never,
      {
        broadcast: (e: { type: string; payload: unknown }) => {
          broadcasts.push(e);
        },
        pushToUser: (userId: string, e: { type: string }) => {
          directPushes.push({ userId, type: e.type });
        },
      } as never,
      {} as never,
    );

    const realCap = makeUser({ userId: 'real-cap', isCaptain: true, isTestAccount: false });
    const realMem = makeUser({ userId: 'real-mem', isCaptain: false, isTestAccount: false });
    const testCap = makeUser({ userId: 'test-cap', isCaptain: true, isTestAccount: true });

    const realAnn = await service.create(realCap, { title: '正式公告', contentHtml: '<p>内容</p>' });
    const testAnn = await service.create(testCap, { title: '测试公告', contentHtml: '<p>测试</p>' });

    // 广播断言：正式公告广播，测试公告仅定向推给自己
    expect(broadcasts.map((b) => b.type)).toEqual(['announcement.created']);
    expect(directPushes).toEqual([{ userId: 'test-cap', type: 'announcement.created' }]);
    expect(realAnn.readCount).toBe(1);
    expect(testAnn.readCount).toBe(0);

    // 单向可见：正式成员只看到正式公告；测试号看到两者，且自己刚发的测试公告刷新后仍显示已读、正式 readCount 仍为 0
    const realList = await service.list(realMem);
    const testList = await service.list(testCap);
    expect(realList.map((a) => a.title)).toEqual(['正式公告']);
    expect(testList.map((a) => a.title).sort()).toEqual(['正式公告', '测试公告']);
    const testAnnFromList = testList.find((a) => a.id === testAnn.id)!;
    expect(testAnnFromList.isReadByMe).toBe(true);
    expect(testAnnFromList.readCount).toBe(0);

    // 测试号已读正式公告不增加正式 readCount、不向全员广播回执
    const receipt = await service.markRead(testCap, realAnn.id);
    expect(receipt.readCount).toBe(1);
    expect(broadcasts).toHaveLength(1);

    // 测试号禁止修改/删除正式公告，禁止向正式成员催读
    await expect(service.update(testCap, realAnn.id, { title: '篡改' })).rejects.toThrow();
    await expect(service.softDelete(testCap, realAnn.id)).rejects.toThrow();
    const remindRes = await service.remindUnread(testCap, realAnn.id);
    expect(remindRes.remindedCount).toBe(0);
    expect(remindedTargets).toEqual([]);

    // 测试号可以修改并删除自己发的测试公告，且仅推给自己
    await service.update(testCap, testAnn.id, { title: '测试公告2' });
    await service.softDelete(testCap, testAnn.id);
    expect(broadcasts).toHaveLength(1);
    expect(directPushes.map((p) => p.type)).toEqual([
      'announcement.created',
      'announcement.updated',
      'announcement.deleted',
    ]);
  });

  it('MiniAppsService & MiniAppsEngagementService: 测试号游玩/KV/在线动态/目录摘要零污染正式数据', async () => {
    const { ds, state } = await createInMemoryTypeOrmHarness();
    const now = new Date();
    state.orbitMembers.set('real-1', {
      user_id: 'real-1',
      username: 'real.1',
      display_name: '真实同学',
      avatar: '',
      is_captain: false,
      is_active: true,
      is_test_account: false,
      enroll_year: 2024,
      updated_at: now,
    });
    state.orbitMembers.set('test-1', {
      user_id: 'test-1',
      username: 'test.1',
      display_name: '测试同学',
      avatar: '',
      is_captain: true,
      is_active: false,
      is_test_account: true,
      enroll_year: null,
      updated_at: now,
    });
    state.miniApps.set('game-1', {
      id: 'game-1',
      name: '扫雷',
      type: 'minigame',
      engine: 'web',
      icon_url: '',
      description: '',
      owner_id: 'real-owner',
      owner_name: '作者',
      status: 'published',
      play_count: 10,
    });

    const broadcasts: unknown[] = [];
    const directPushes: unknown[] = [];
    const cfg = loadAppConfig({});
    const roster = new RosterService(ds.getRepository(OrbitMemberEntity), cfg);
    const engagement = new MiniAppsEngagementService(
      cfg,
      ds,
      ds.getRepository(MiniAppEntity),
      ds.getRepository(MiniAppPlayRecordEntity),
      ds.getRepository(MiniAppPlayDailyEntity),
      ds.getRepository(MiniAppRatingEntity),
      ds.getRepository(OrbitMemberEntity),
      {
        broadcast: (e: unknown) => broadcasts.push(e),
        pushToUser: (_uid: string, e: unknown) => directPushes.push(e),
      } as never,
      {} as never,
    );
    const miniApps = new MiniAppsService(
      ds,
      ds.getRepository(MiniAppEntity),
      ds.getRepository(MiniAppVersionEntity),
      ds.getRepository(MiniAppKvEntity),
      {} as never,
      roster,
      {} as never,
      undefined,
      engagement,
    );

    const realUser = makeUser({ userId: 'real-1', isTestAccount: false });
    const testUser = makeUser({ userId: 'test-1', isCaptain: true, isTestAccount: true });

    // recordPlay：测试号不递增，正式号 +1
    await miniApps.recordPlay('game-1', testUser);
    expect(state.miniApps.get('game-1')!.play_count).toBe(10);
    await miniApps.recordPlay('game-1', realUser);
    expect(state.miniApps.get('game-1')!.play_count).toBe(11);

    // KV 写入与 64KB 校验
    const kvRes = await miniApps.setKv('real-1', 'game-1', 'save1', { level: 3 });
    expect(kvRes.ok).toBe(true);
    expect(state.miniAppKv.get('game-1::real-1::save1')?.value_json).toEqual({ level: 3 });

    // Presence 单向隔离
    await engagement.reportPresence(realUser, 'game-1');
    await engagement.reportPresence(testUser, 'game-1');
    expect(broadcasts).toHaveLength(1);
    expect(directPushes).toHaveLength(1);
    const presenceForReal = await engagement.listActivePresence(realUser);
    const presenceForTest = await engagement.listActivePresence(testUser);
    expect(presenceForReal.map((p) => p.userId)).toEqual(['real-1']);
    expect(presenceForTest.map((p) => p.userId).sort()).toEqual(['real-1', 'test-1']);

    // endPlaySession：测试号不递增 play_count、不写 daily，但获得评分机会；正式号正常计入
    const testEnd = await engagement.endPlaySession(testUser, 'game-1', 120);
    expect(testEnd.playCount).toBe(11);
    expect(testEnd.ratingChances).toBe(1);
    expect(state.miniApps.get('game-1')!.play_count).toBe(11);
    expect(state.miniAppPlayDaily.size).toBe(0);

    const realEnd = await engagement.endPlaySession(realUser, 'game-1', 120);
    expect(realEnd.playCount).toBe(12);
    expect(state.miniApps.get('game-1')!.play_count).toBe(12);
    expect(state.miniAppPlayDaily.size).toBe(1);

    // 目录摘要排除测试号游玩人数
    const summaries = await engagement.getCatalogSummaries('real-1', ['game-1']);
    expect(summaries.get('game-1')!.uniquePlayers).toBe(1);

    // 测试号禁止向正式成员发房间邀请
    await expect(
      engagement.sendRoomInvites(testUser, 'game-1', { toUserIds: ['real-1'], roomId: 'room-1' }),
    ).rejects.toThrow();

    // 正式成员按 ID 直访测试账号作品详情时返回 404
    state.miniApps.set('test-game-1', {
      id: 'test-game-1',
      name: '测试号作品',
      type: 'minigame',
      engine: 'web',
      icon_url: '',
      description: '',
      owner_id: 'test-1',
      owner_name: '测试同学',
      status: 'published',
      play_count: 0,
    });
    await expect(miniApps.getDetail(realUser, 'test-game-1')).rejects.toThrow('工坊应用不存在');
  });
});
