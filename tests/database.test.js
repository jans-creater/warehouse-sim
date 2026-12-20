// tests/database.test.js — DB-01 表结构 + DB-02 连接层
// 只碰 ':memory:' 与系统临时目录，不碰真实库 data/runtime/warehouse.db。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeDb, openDb, readSchemaSql } from '../src/db/database.js';

const kRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTmpDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'warehouse-db-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function listTables(db) {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => row.name);
}

function listIndexes(db) {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => row.name);
}

test('DB-01 openDb(\':memory:\') 建出 4 张表、4 个索引，user_version=1', () => {
  const db = openDb(':memory:');
  try {
    assert.deepEqual(listTables(db), ['events', 'runs', 'task_records', 'tasks']);
    assert.deepEqual(listIndexes(db), [
      'idx_events_run_seq',
      'idx_records_created',
      'idx_records_status',
      'idx_tasks_run',
    ]);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
  } finally {
    closeDb(db);
  }
});

test('DB-01 schema.sql 重复执行两次不报错、不重复建表', () => {
  const db = openDb(':memory:');
  try {
    const schemaSql = readSchemaSql();
    assert.doesNotThrow(() => db.exec(schemaSql));
    assert.doesNotThrow(() => db.exec(schemaSql));
    assert.equal(listTables(db).length, 4);
    assert.equal(listIndexes(db).length, 4);
  } finally {
    closeDb(db);
  }
});

test('DB-01 PRAGMA table_info(task_records) 与数据库设计文档字段一一对应', () => {
  const db = openDb(':memory:');
  try {
    const cols = db.prepare("PRAGMA table_info('task_records')").all().map((c) => c.name);
    assert.deepEqual(cols, [
      'id',
      'run_id',
      'task_id',
      'status',
      'ticks',
      'path_points',
      'wait_ticks',
      'reason',
      'algorithm',
      'created_at',
    ]);

    // 文档 docs/design/数据库设计.md 的 task_records 字段表必须逐列写出这 10 个字段
    const doc = readFileSync(path.join(kRepoRoot, 'docs/design/数据库设计.md'), 'utf8');
    const section = doc.split('### `task_records`')[1]?.split('###')[0] ?? '';
    for (const col of cols) {
      assert.ok(section.includes('`' + col + '`'), `数据库设计.md 的 task_records 表缺字段 ${col}`);
    }
  } finally {
    closeDb(db);
  }
});

test('DB-01 schema 的外键与 CHECK 约束确实生效', () => {
  const db = openDb(':memory:');
  try {
    db.prepare(
      "INSERT INTO task_records (task_id, status, ticks, path_points, wait_ticks, reason, algorithm, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).run('T-001', 'DONE', 11, 12, 0, null, 'bfs', '2026-12-20T00:00:00.000Z');
    // status 只允许 DONE/FAILED/ABORTED
    assert.throws(() =>
      db
        .prepare(
          "INSERT INTO task_records (task_id, status, ticks, path_points, wait_ticks, reason, algorithm, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .run('T-002', 'RUNNING', 1, 1, 0, null, 'bfs', '2026-12-20T00:00:00.000Z')
    );
    // 外键：不存在的 run_id 不许插入
    assert.throws(() =>
      db
        .prepare(
          "INSERT INTO task_records (run_id, task_id, status, ticks, path_points, wait_ticks, reason, algorithm, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .run(999, 'T-003', 'DONE', 1, 1, 0, null, 'bfs', '2026-12-20T00:00:00.000Z')
    );
  } finally {
    closeDb(db);
  }
});

test('DB-02 首次启动自动建父目录与库文件，PRAGMA 生效', (t) => {
  const dir = makeTmpDir(t);
  const dbPath = path.join(dir, 'a', 'b', 'c', 'warehouse.db');

  const db = openDb(dbPath);
  try {
    assert.ok(existsSync(dbPath), '深层目录应被自动创建并生成库文件');
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.deepEqual(listTables(db), ['events', 'runs', 'task_records', 'tasks']);
  } finally {
    closeDb(db);
  }
});

test('DB-02 关闭重开同一库文件不丢数据，也不重复建表', (t) => {
  const dir = makeTmpDir(t);
  const dbPath = path.join(dir, 'warehouse.db');

  const db1 = openDb(dbPath);
  db1
    .prepare(
      'INSERT INTO runs (mode, algorithm, rounds_planned, started_at) VALUES (?, ?, ?, ?)'
    )
    .run('manual', 'bfs', 1, '2026-12-20T01:00:00.000Z');
  closeDb(db1);

  const db2 = openDb(dbPath);
  try {
    const rows = db2.prepare('SELECT mode, algorithm, rounds_planned, stop_reason FROM runs').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].mode, 'manual');
    assert.equal(rows[0].algorithm, 'bfs');
    assert.equal(rows[0].rounds_planned, 1);
    assert.equal(rows[0].stop_reason, null);
    assert.equal(listTables(db2).length, 4);
  } finally {
    closeDb(db2);
  }
});

test('DB-02 空 dbPath 抛出 TypeError；closeDb 传空安静返回', () => {
  assert.throws(() => openDb(''), TypeError);
  assert.throws(() => openDb('   '), TypeError);
  assert.throws(() => openDb(null), TypeError);
  assert.doesNotThrow(() => closeDb(null));
});
