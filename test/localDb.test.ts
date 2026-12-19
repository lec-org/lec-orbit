import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LocalDB } from '../electron/storage/localDb';

test('LocalDB 支持按 scope 隔离 SWR 缓存、周报草稿与 LecDoc 最近访问检索', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lec-orbit-db-'));
  const db = new LocalDB(dir);
  try {
    assert.equal(db.engine, 'sqlite');
    const scopeA = 'campus:user-a';
    const scopeB = 'campus:user-b';

    db.setCache(scopeA, 'punch:attendance', { isCheckedIn: true, todayDurationSeconds: 3600 });
    assert.equal(db.getCache<{ isCheckedIn: boolean }>(scopeA, 'punch:attendance')?.value.isCheckedIn, true);
    assert.equal(db.getCache(scopeB, 'punch:attendance'), null);

    db.saveWeeklyDraft(scopeA, '2026-W47', '本周完成 Orbit Stage 1A');
    assert.equal(db.getWeeklyDraft(scopeA, '2026-W47')?.content, '本周完成 Orbit Stage 1A');

    db.recordDocVisit(scopeA, 'https://doc.lecspace.top/wiki/AbC123xYz9', '新人入场手册');
    db.recordDocVisit(scopeA, 'https://doc.lecspace.top/wiki/D0cPage002', '校园生产部署指南');
    const filtered = db.listDocRecents(scopeA, '部署');
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0]?.title, '校园生产部署指南');

    // 清理缓存时清空 kv 与 doc_recents，但保留周报草稿防丢字
    db.clearScope(scopeA);
    assert.equal(db.getCache(scopeA, 'punch:attendance'), null);
    assert.equal(db.listDocRecents(scopeA).length, 0);
    assert.equal(db.getWeeklyDraft(scopeA, '2026-W47')?.content, '本周完成 Orbit Stage 1A');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('升级旧版文档访问记录后保留链接与时间，不按错配标题搜索，重访后恢复标题', () => {
  const { Database } = require('bun:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-doc-v6-'));
  const url = 'https://doc.lecspace.top/wiki/D0cPage002';
  const legacy = new Database(path.join(dir, 'orbit.db'));
  legacy.exec(`BEGIN;
               CREATE TABLE doc_recents (scope TEXT, url TEXT, title TEXT, visited_at INTEGER, PRIMARY KEY (scope, url));
               PRAGMA user_version=6;`);
  const insert = legacy.query('INSERT INTO doc_recents VALUES (?, ?, ?, ?)');
  insert.run('甲', url, '上一篇', 123);
  for (let i = 0; i < 12; i++) {
    insert.run('甲', `https://doc.lecspace.top/s/${i}`, '工作区', 124 + i);
  }
  legacy.exec('COMMIT');
  legacy.close();
  let db = new LocalDB(dir);
  try {
    assert.deepEqual(db.listDocRecents('甲'), [{ url, title: '文档 D0cPage002', visitedAt: 123 }]);
    assert.deepEqual(db.listDocRecents('甲', '上一篇'), []);
    assert.equal(db.listDocRecents('甲', 'D0cPage002').length, 1);
    db.recordDocVisit('甲', url, '会议纪要');
    db.close();
    db = new LocalDB(dir);
    assert.equal(db.listDocRecents('甲', '会议')[0]?.title, '会议纪要');
    db.recordDocVisit('甲', url + '?q=1#next', '新版总结');
    assert.equal(db.listDocRecents('甲').length, 1);
    assert.equal(db.listDocRecents('甲')[0]?.url, url + '?q=1#next');
    assert.deepEqual(db.listDocRecents('甲', '会议'), []);
    assert.deepEqual(db.listDocRecents('乙'), []);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('从第五版升级，旧缓存、策略信封与制品跨重启保留', () => {
  const { Database } = require('bun:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-v5-'));
  const file = path.join(dir, 'orbit.db');
  let db = new LocalDB(dir);
  try {
    db.setCache('旧账号', '旧记录', 5);
    db.close();
    const legacy = new Database(file);
    legacy.exec('DROP TABLE capsule_channels; DROP TABLE capsule_artifacts; ALTER TABLE doc_recents DROP COLUMN title_confirmed; PRAGMA user_version=5;');
    legacy.close();
    db = new LocalDB(dir);
    assert.equal(db.isPersistent(), true);
    assert.equal(db.getCache('旧账号', '旧记录')?.value, 5);
    const vector = require('../server/scripts/capsule/policy-vector.json').samples[0];
    const scope = { environment: 'staging', channel: 'lec-doc' } as const;
    const { artifactId, filesSha256 } = vector.policy.target;
    const state = {
      ...scope, highestPolicySeq: 1, acceptedPolicy: vector.envelope, payloadSha256: vector.signedSha256,
      etag: '"一"', stagedArtifactId: artifactId, activeArtifactId: null, lastKnownGoodId: null,
      previousGoodId: null, pendingBoot: null, lastSuccessfulCheckAt: 1, lastPolicyChangedAt: 1, lastCheckError: null,
    };
    const empty = {
      ...state, highestPolicySeq: 0, acceptedPolicy: null, payloadSha256: null, etag: null, stagedArtifactId: null,
    };
    db.saveCapsuleChannel(empty);
    assert.deepEqual(db.getCapsuleChannel(scope), empty);
    const record = {
      ...scope, artifactId, filesSha256, signedPolicy: vector.envelope, revision: 1, installedAt: 4,
      healthyAt: null, failedVersions: [], gcPending: false,
    };
    assert.throws(() => db.saveCapsuleChannel(state), /指针/);
    db.saveCapsuleChannel(state, [record]);
    assert.throws(() => db.saveCapsuleChannel({ ...state, etag: null }, [{ ...record, artifactId: 'f'.repeat(64) }]));
    assert.throws(() => db.saveCapsuleChannel(state, [], artifactId), /指针/);
    assert.throws(() => db.saveCapsuleChannel({ ...state, environment: 'production' }), /指针/);
    assert.throws(() => db.saveCapsuleChannel(state, [{ ...record, revision: 2 }]), /冲突/);
    db.close();
    assert.equal(db.isPersistent(), false);
    db = new LocalDB(dir);
    assert.deepEqual(db.getCapsuleChannel(scope), state);
    assert.deepEqual(db.listCapsuleArtifacts(scope), [record]);
    assert.equal(db.getCapsuleChannel({ ...scope, environment: 'production' }), null);
    const upgraded = new Database(file);
    assert.equal(upgraded.query('PRAGMA user_version').get().user_version, 7);
    upgraded.close();
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('内存库与实际打开失败的回退库均不能作为防重放存储', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-fallback-'));
  try {
    for (const name of [':memory:', '缺失目录/orbit.db']) {
      const db = new LocalDB(dir, name);
      if (name !== ':memory:') assert.equal(db.engine, 'memory-fallback');
      assert.equal(db.isPersistent(), false);
      assert.throws(() => db.getCapsuleChannel({ environment: 'production', channel: 'lec-doc' }), /持久化/);
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
