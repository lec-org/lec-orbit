import 'reflect-metadata';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { DataSource } from 'typeorm';
import { ALL_ENTITIES } from '../src/database/data-source.js';

/**
 * 利用 TypeORM 真实元数据构建器（无需连接外部 PostgreSQL），解析全库全部实体表的物理表名与物理列名集合。
 * 这样任何手写 SQL 或 QueryBuilder 若引用了实体中不存在的物理列（如历史 bug `ended_at`），都会在 CI 阶段立刻失败。
 */
async function buildRealEntityColumnMap(): Promise<Map<string, Set<string>>> {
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

  const tableColumns = new Map<string, Set<string>>();
  for (const meta of ds.entityMetadatas) {
    const cols = new Set<string>(meta.columns.map((c) => c.databaseName));
    // PostgreSQL 隐式系统列（如 xmin 用于乐观锁版本）
    cols.add('xmin');
    tableColumns.set(meta.tableName, cols);
  }
  return tableColumns;
}

function collectTsFiles(dir: string): string[] {
  const result: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      result.push(...collectTsFiles(full));
    } else if (full.endsWith('.ts') && !full.endsWith('.d.ts')) {
      result.push(full);
    }
  }
  return result;
}

describe('TypeORM 真实实体 Schema 与 SQL 物理列名一致性门禁', () => {
  it('核心业务表物理列元数据与迁移定义严格一致（拦截不存在列如 ended_at）', async () => {
    const tableColumns = await buildRealEntityColumnMap();

    expect(tableColumns.get('capsule_channels')).toEqual(new Set([
      'channel', 'name', 'enabled', 'allowed_key_ids', 'supported_bridge_protocols',
      'supported_api_contracts', 'created_at', 'updated_at', 'xmin',
    ]));
    expect(tableColumns.get('capsule_releases')).toEqual(new Set([
      'environment', 'channel', 'policy_seq', 'revision', 'artifact_id', 'signed_policy',
      'payload_sha256', 'action', 'mode', 'git_sha', 'operator', 'deployment_name',
      'image_digest', 'created_at', 'xmin',
    ]));
    for (const name of ['id', 'user_id', 'name', 'token_hash', 'token_prefix', 'last_used_at', 'revoked_at', 'created_at']) {
      expect(tableColumns.get('user_bot_tokens')?.has(name)).toBe(true);
    }
    for (const name of ['user_id', 'level', 'exp', 'affection', 'satiety', 'total_fed_coins', 'feed_count', 'last_fed_at', 'updated_at']) {
      expect(tableColumns.get('user_pet_profiles')?.has(name)).toBe(true);
    }

    const occurrences = tableColumns.get('studio_calendar_occurrences');
    for (const name of ['id', 'event_id', 'original_date', 'override_start_date', 'override_end_date', 'override_start_time', 'override_end_time', 'cancelled', 'doc_status', 'doc_page_id', 'doc_actor_id', 'doc_slug_id', 'doc_title', 'doc_url', 'doc_error', 'doc_created_at', 'doc_updated_at', 'doc_syncing_until', 'doc_retry_count', 'doc_next_retry_at']) {
      expect(occurrences?.has(name)).toBe(true);
    }
    const events = tableColumns.get('studio_calendar_events');
    for (const name of ['recurrence_type', 'recurrence_interval', 'recurrence_weekday', 'recurrence_until_date', 'auto_doc_enabled', 'auto_doc_create_weekday', 'auto_doc_create_time', 'auto_doc_root_folder', 'auto_doc_title_prefix', 'auto_doc_section_prompts', 'auto_doc_actor_id']) {
      expect(events?.has(name)).toBe(true);
    }

    const sessionCols = tableColumns.get('punch_attendance_sessions');
    expect(sessionCols).toBeDefined();
    expect(sessionCols!.has('check_in_at')).toBe(true);
    expect(sessionCols!.has('check_out_at')).toBe(true);
    expect(sessionCols!.has('status')).toBe(true);
    expect(sessionCols!.has('invalid_reason')).toBe(true);
    expect(sessionCols!.has('duration_seconds')).toBe(true);
    expect(sessionCols!.has('ended_at')).toBe(false);

    const memberCols = tableColumns.get('orbit_members');
    expect(memberCols).toBeDefined();
    expect(memberCols!.has('user_id')).toBe(true);
    expect(memberCols!.has('is_active')).toBe(true);
    expect(memberCols!.has('is_captain')).toBe(true);
    expect(memberCols!.has('roles_json')).toBe(true);
    expect(memberCols!.has('is_test_account')).toBe(true);

    const mailCols = tableColumns.get('mail_messages');
    expect(mailCols).toBeDefined();
    expect(mailCols!.has('idempotency_key')).toBe(true);
    expect(mailCols!.has('locked_by')).toBe(true);
    expect(mailCols!.has('locked_at')).toBe(true);
    expect(mailCols!.has('sent_at')).toBe(true);
    expect(mailCols!.has('next_retry_at')).toBe(true);
    expect(mailCols!.has('provider_message_id')).toBe(true);

    const annCols = tableColumns.get('announcements');
    expect(annCols).toBeDefined();
    expect(annCols!.has('author_id')).toBe(true);
    expect(annCols!.has('deleted_at')).toBe(true);

    const miniAppCols = tableColumns.get('mini_apps');
    expect(miniAppCols).toBeDefined();
    expect(miniAppCols!.has('play_count')).toBe(true);
    expect(miniAppCols!.has('owner_id')).toBe(true);
    expect(miniAppCols!.has('visibility')).toBe(true);
    expect(miniAppCols!.has('publish_mode')).toBe(true);

    const reportCols = tableColumns.get('punch_reports');
    expect(reportCols).toBeDefined();
    expect(reportCols!.has('reporter_user_id')).toBe(true);
    expect(reportCols!.has('reporter_id')).toBe(false);

    const weeklyReportCols = tableColumns.get('punch_weekly_report_references');
    expect(weeklyReportCols).toBeDefined();
    expect(weeklyReportCols!.has('content')).toBe(true);
    expect(weeklyReportCols!.has('github_path')).toBe(true);
    expect(weeklyReportCols!.has('raw_url')).toBe(true);
  });

  it('扫描 src/modules 所有 UPDATE 语句的 SET 物理列名必须全部存在于真实 TypeORM 实体中', async () => {
    const tableColumns = await buildRealEntityColumnMap();
    const modulesRoot = join(import.meta.dir, '..', 'src', 'modules');
    const files = collectTsFiles(modulesRoot);
    const violations: string[] = [];

    // 匹配所有模板字符串或普通字符串中的 UPDATE <table> SET ... WHERE / RETURNING
    const updateRe = /UPDATE\s+([a-z_][a-z0-9_]*)(?:\s+[a-z_][a-z0-9_]*)?\s+SET\s+([\s\S]*?)(?:\bFROM\b|\bWHERE\b|\bRETURNING\b|`)/gi;

    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      let match: RegExpExecArray | null;
      while ((match = updateRe.exec(content)) !== null) {
        const table = match[1]!.toLowerCase();
        const setClause = match[2]!;
        const validCols = tableColumns.get(table);
        if (!validCols) continue;

        // 剥离括号内表达式再按逗号切分每个赋值左侧列名
        let depth = 0;
        let current = '';
        const assignments: string[] = [];
        for (const ch of setClause) {
          if (ch === '(') depth += 1;
          else if (ch === ')') depth = Math.max(0, depth - 1);
          if (ch === ',' && depth === 0) {
            assignments.push(current);
            current = '';
          } else {
            current += ch;
          }
        }
        if (current.trim()) assignments.push(current);

        for (const item of assignments) {
          const lhs = item.split('=')[0]?.trim().replace(/^"|"$/g, '');
          if (!lhs || !/^[a-z_][a-z0-9_]*$/i.test(lhs)) continue;
          if (!validCols.has(lhs.toLowerCase())) {
            violations.push(
              `${relative(modulesRoot, file)}: UPDATE ${table} 引用了不存在的列 "${lhs}"`,
            );
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('扫描 src/modules 所有实体表的简单 INSERT 列清单必须全部存在于真实 TypeORM 实体中', async () => {
    const tableColumns = await buildRealEntityColumnMap();
    const modulesRoot = join(import.meta.dir, '..', 'src', 'modules');
    const files = collectTsFiles(modulesRoot);
    const violations: string[] = [];

    const insertRe = /INSERT\s+INTO\s+([a-z_][a-z0-9_]*)\s*\(([^)]+)\)/gi;
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      let match: RegExpExecArray | null;
      while ((match = insertRe.exec(content)) !== null) {
        const table = match[1]!.toLowerCase();
        const validCols = tableColumns.get(table);
        if (!validCols) continue;

        const cols = match[2]!
          .split(',')
          .map((c) => c.trim().replace(/^"|"$/g, ''))
          .filter(Boolean);
        for (const col of cols) {
          if (!validCols.has(col.toLowerCase())) {
            violations.push(
              `${relative(modulesRoot, file)}: INSERT INTO ${table} 引用了不存在的列 "${col}"`,
            );
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
