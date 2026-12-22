import type { LocalDbHost } from './types';

export function initSchema(host: LocalDbHost): void {
    if (!host.db) return;
    host.db.exec('PRAGMA journal_mode = WAL;');
    host.db.exec('PRAGMA synchronous = NORMAL;');
    const row = host.db.prepare('PRAGMA user_version').get();
    const version = Number(row?.user_version ?? 0);

    if (version < 1) {
      host.withWriteTx(() => {
        host.db!.exec(`
          CREATE TABLE IF NOT EXISTS kv_cache (
            scope TEXT NOT NULL,
            key TEXT NOT NULL,
            value TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (scope, key)
          );
          CREATE TABLE IF NOT EXISTS weekly_report_drafts (
            scope TEXT NOT NULL,
            week TEXT NOT NULL,
            content TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (scope, week)
          );
          CREATE TABLE IF NOT EXISTS doc_recents (
            scope TEXT NOT NULL,
            url TEXT NOT NULL,
            title TEXT NOT NULL,
            visited_at INTEGER NOT NULL,
            PRIMARY KEY (scope, url)
          );
          CREATE INDEX IF NOT EXISTS idx_doc_recents_visited
            ON doc_recents (scope, visited_at DESC);
          PRAGMA user_version = 1;
        `);
      });
    }

    if (version < 2) {
      host.withWriteTx(() => {
        host.db!.exec(`
          CREATE TABLE IF NOT EXISTS mini_app_installed (
            app_id TEXT PRIMARY KEY,
            version TEXT NOT NULL,
            sha256 TEXT NOT NULL,
            size_bytes INTEGER NOT NULL DEFAULT 0,
            install_dir TEXT NOT NULL,
            manifest_json TEXT NOT NULL,
            installed_at INTEGER NOT NULL,
            last_opened_at INTEGER NOT NULL
          );
          CREATE TABLE IF NOT EXISTS mini_app_prefs (
            scope TEXT NOT NULL,
            app_id TEXT NOT NULL,
            preferred_mode TEXT,
            sidepanel_width INTEGER,
            pinned INTEGER NOT NULL DEFAULT 0,
            granted_scopes_json TEXT NOT NULL DEFAULT '[]',
            last_opened_at INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (scope, app_id)
          );
          CREATE TABLE IF NOT EXISTS mini_app_kv_cache (
            scope TEXT NOT NULL,
            app_id TEXT NOT NULL,
            key TEXT NOT NULL,
            value TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (scope, app_id, key)
          );
          PRAGMA user_version = 2;
        `);
      });
    }

    if (version < 3) {
      host.withWriteTx(() => {
        host.db!.exec(`
          CREATE TABLE IF NOT EXISTS schedule_timetables (
            scope TEXT NOT NULL,
            id TEXT NOT NULL,
            name TEXT NOT NULL,
            fixed_duration_enabled INTEGER NOT NULL DEFAULT 1,
            default_duration_minutes INTEGER NOT NULL DEFAULT 45,
            slots_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (scope, id)
          );
          CREATE TABLE IF NOT EXISTS schedules (
            scope TEXT NOT NULL,
            id TEXT NOT NULL,
            name TEXT NOT NULL,
            term_code TEXT NOT NULL DEFAULT '',
            timetable_id TEXT NOT NULL,
            start_date TEXT NOT NULL,
            week_start_day INTEGER NOT NULL DEFAULT 1,
            total_weeks INTEGER NOT NULL DEFAULT 20,
            max_sections INTEGER NOT NULL DEFAULT 12,
            compact_mode INTEGER NOT NULL DEFAULT 0,
            reminder_enabled INTEGER NOT NULL DEFAULT 1,
            reminder_minutes INTEGER NOT NULL DEFAULT 15,
            holidays_json TEXT NOT NULL DEFAULT '[]',
            is_active INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (scope, id)
          );
          CREATE INDEX IF NOT EXISTS idx_schedules_scope
            ON schedules (scope, is_active DESC, updated_at DESC);
          CREATE TABLE IF NOT EXISTS schedule_courses (
            scope TEXT NOT NULL,
            id TEXT NOT NULL,
            schedule_id TEXT NOT NULL,
            name TEXT NOT NULL,
            course_code TEXT NOT NULL DEFAULT '',
            credit REAL,
            category TEXT NOT NULL DEFAULT '',
            color TEXT NOT NULL,
            note TEXT NOT NULL DEFAULT '',
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (scope, id)
          );
          CREATE INDEX IF NOT EXISTS idx_schedule_courses_sched
            ON schedule_courses (scope, schedule_id);
          CREATE TABLE IF NOT EXISTS schedule_meetings (
            scope TEXT NOT NULL,
            id TEXT NOT NULL,
            schedule_id TEXT NOT NULL,
            course_id TEXT NOT NULL,
            teacher TEXT NOT NULL DEFAULT '',
            location TEXT NOT NULL DEFAULT '',
            campus TEXT NOT NULL DEFAULT '',
            day_of_week INTEGER NOT NULL,
            start_section INTEGER NOT NULL,
            end_section INTEGER NOT NULL,
            start_time_override TEXT,
            end_time_override TEXT,
            weeks_json TEXT NOT NULL,
            weeks_text TEXT NOT NULL DEFAULT '',
            is_adjusted INTEGER NOT NULL DEFAULT 0,
            source TEXT NOT NULL DEFAULT 'manual',
            PRIMARY KEY (scope, id)
          );
          CREATE INDEX IF NOT EXISTS idx_schedule_meetings_sched
            ON schedule_meetings (scope, schedule_id);
          CREATE INDEX IF NOT EXISTS idx_schedule_meetings_course
            ON schedule_meetings (scope, course_id);
          PRAGMA user_version = 3;
        `);
      });
    }

    if (version < 4) {
      host.withWriteTx(() => {
        host.db!.exec(`
          CREATE TABLE IF NOT EXISTS calendar_categories (
            scope TEXT NOT NULL,
            id TEXT NOT NULL,
            name TEXT NOT NULL,
            color TEXT NOT NULL,
            visible INTEGER NOT NULL DEFAULT 1,
            is_builtin INTEGER NOT NULL DEFAULT 0,
            sort_order INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (scope, id)
          );
          CREATE TABLE IF NOT EXISTS calendar_events (
            scope TEXT NOT NULL,
            id TEXT NOT NULL,
            calendar_id TEXT NOT NULL,
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            location TEXT NOT NULL DEFAULT '',
            all_day INTEGER NOT NULL DEFAULT 0,
            start_date TEXT NOT NULL,
            end_date TEXT NOT NULL,
            start_time TEXT NOT NULL DEFAULT '09:00',
            end_time TEXT NOT NULL DEFAULT '10:00',
            reminder_minutes INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (scope, id)
          );
          CREATE INDEX IF NOT EXISTS idx_calendar_events_scope_date
            ON calendar_events (scope, start_date, end_date);
          CREATE TABLE IF NOT EXISTS calendar_tasks (
            scope TEXT NOT NULL,
            id TEXT NOT NULL,
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            due_date TEXT,
            due_time TEXT,
            priority TEXT NOT NULL DEFAULT 'medium',
            completed INTEGER NOT NULL DEFAULT 0,
            completed_at INTEGER,
            reminder_minutes INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (scope, id)
          );
          CREATE INDEX IF NOT EXISTS idx_calendar_tasks_scope_due
            ON calendar_tasks (scope, completed, due_date);
          PRAGMA user_version = 4;
        `);
      });
    }

    if (version < 5) {
      host.withWriteTx(() => {
        host.db!.exec(`
          CREATE TABLE IF NOT EXISTS calendar_subscriptions (
            scope TEXT NOT NULL,
            id TEXT NOT NULL,
            name TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'ics-url',
            url TEXT NOT NULL DEFAULT '',
            color TEXT NOT NULL,
            visible INTEGER NOT NULL DEFAULT 1,
            is_builtin INTEGER NOT NULL DEFAULT 0,
            last_synced_at INTEGER,
            last_error TEXT,
            sort_order INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (scope, id)
          );
          CREATE TABLE IF NOT EXISTS calendar_subscription_items (
            scope TEXT NOT NULL,
            id TEXT NOT NULL,
            subscription_id TEXT NOT NULL,
            uid TEXT NOT NULL,
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            location TEXT NOT NULL DEFAULT '',
            all_day INTEGER NOT NULL DEFAULT 1,
            start_date TEXT NOT NULL,
            end_date TEXT NOT NULL,
            start_time TEXT NOT NULL DEFAULT '00:00',
            end_time TEXT NOT NULL DEFAULT '23:59',
            badge TEXT,
            PRIMARY KEY (scope, id)
          );
          CREATE INDEX IF NOT EXISTS idx_calendar_sub_items_sub
            ON calendar_subscription_items (scope, subscription_id, start_date);
          PRAGMA user_version = 5;
        `);
      });
    }

    if (version < 6) {
      host.withWriteTx(() => {
        host.db!.exec(`
          CREATE TABLE IF NOT EXISTS capsule_channels (
            environment TEXT NOT NULL, channel TEXT NOT NULL,
            highest_policy_seq INTEGER NOT NULL DEFAULT 0,
            accepted_policy TEXT, payload_sha256 TEXT, etag TEXT,
            staged_artifact_id TEXT, active_artifact_id TEXT,
            last_known_good_id TEXT, previous_good_id TEXT,
            pending_boot TEXT, last_successful_check_at INTEGER,
            last_policy_changed_at INTEGER, last_check_error TEXT,
            PRIMARY KEY (environment, channel)
          );
          CREATE TABLE IF NOT EXISTS capsule_artifacts (
            environment TEXT NOT NULL, channel TEXT NOT NULL,
            artifact_id TEXT NOT NULL, revision INTEGER NOT NULL,
            signed_policy TEXT NOT NULL, files_sha256 TEXT NOT NULL,
            installed_at INTEGER NOT NULL, healthy_at INTEGER,
            failed_versions TEXT, gc_pending INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (environment, channel, artifact_id),
            UNIQUE (environment, channel, revision)
          );
          PRAGMA user_version = 6;
        `);
      });
    }

    if (version < 7) {
      // 旧缓存中的标题可能属于上一篇文档。保留访问地址和时间，重新访问后再以标题参与搜索。
      host.withWriteTx(() => {
        host.db!.exec(`
          ALTER TABLE doc_recents ADD COLUMN title_confirmed INTEGER NOT NULL DEFAULT 0;
          PRAGMA user_version = 7;
        `);
      });
    }
  }
