// tests/db.test.js — 仓储层（DB-03）单测：全部用 ':memory:' 或系统临时目录，不碰真实库
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, closeDb } from '../src/db/database.js';
import {
  insertRun,
  finishRun,
  insertTask,
  updateTaskStatus,
  insertRecord,
  insertEvent,
  getStats,
  listRecords,
  countRecords,
  listEvents,
  listRuns,
  clearHistory,
  listTasks,
} from '../src/db/repository.js';

const T0 = '2026-12-20T12:00:00.000Z';
const T1 = '2026-12-20T12:00:05.000Z';

function withDb(fn) {
  const db = openDb(':memory:');
  try {
    return fn(db);
  } finally {
    closeDb(db);
  }
}

test('内存库：4 张表 + 4 个索引建齐，user_version = 1', () => {
  withDb((db) => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((row) => row.name);
    assert.deepEqual(tables, ['events', 'runs', 'task_records', 'tasks']);

    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%' ORDER BY name")
      .all()
      .map((row) => row.name);
    assert.deepEqual(indexes, ['idx_events_run_seq', 'idx_records_created', 'idx_records_status', 'idx_tasks_run']);

    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
  });
});

test('insertRun / finishRun：写入与收尾字段一致', () => {
  withDb((db) => {
    const runId = insertRun(db, { mode: 'auto', algorithm: 'bfs', roundsPlanned: 3, startedAt: T0 });
    assert.equal(typeof runId, 'number');

    let run = listRuns(db, 10)[0];
    assert.equal(run.id, runId);
    assert.equal(run.mode, 'auto');
    assert.equal(run.algorithm, 'bfs');
    assert.equal(run.roundsPlanned, 3);
    assert.equal(run.roundsDone, 0);
    assert.equal(run.startedAt, T0);
    assert.equal(run.endedAt, null);
    assert.equal(run.stopReason, null);

    const changes = finishRun(db, runId, {
      stopReason: 'ROUNDS_DONE',
      roundsDone: 3,
      completedCount: 30,
      failedCount: 0,
      abortedCount: 0,
      endedAt: T1,
    });
    assert.equal(changes, 1);
    run = listRuns(db, 10)[0];
    assert.equal(run.stopReason, 'ROUNDS_DONE');
    assert.equal(run.roundsDone, 3);
    assert.equal(run.completedCount, 30);
    assert.equal(run.endedAt, T1);

    assert.equal(finishRun(db, null, { stopReason: 'ABORTED' }), 0, 'runId 为空时安静返回 0');
  });
});

test('insertTask / updateTaskStatus：QUEUED → RUNNING → DONE，终态补 finished_at', () => {
  withDb((db) => {
    const runId = insertRun(db, { mode: 'manual', algorithm: 'bfs', startedAt: T0 });
    const id = insertTask(db, {
      runId,
      round: 1,
      taskId: 'T-001',
      from: { r: 0, c: 0 },
      to: { r: 0, c: 11 },
      priority: 'high',
      createdAt: T0,
    });
    assert.equal(typeof id, 'number');

    let row = listTasks(db, { taskId: 'T-001' })[0];
    assert.deepEqual(
      { taskId: row.taskId, from: row.from, to: row.to, priority: row.priority, status: row.status, runId: row.runId, round: row.round },
      { taskId: 'T-001', from: { r: 0, c: 0 }, to: { r: 0, c: 11 }, priority: 'high', status: 'QUEUED', runId, round: 1 },
    );
    assert.equal(row.finishedAt, null);

    assert.equal(updateTaskStatus(db, { taskId: 'T-001', status: 'RUNNING' }), 1);
    row = listTasks(db, { taskId: 'T-001' })[0];
    assert.equal(row.status, 'RUNNING');
    assert.equal(row.finishedAt, null);

    assert.equal(updateTaskStatus(db, { taskId: 'T-001', status: 'DONE', finishedAt: T1 }), 1);
    row = listTasks(db, { taskId: 'T-001' })[0];
    assert.equal(row.status, 'DONE');
    assert.equal(row.finishedAt, T1);

    assert.equal(updateTaskStatus(db, { taskId: 'T-001', status: 'ABORTED' }), 0, '已终态的行不再被改写');
    assert.equal(updateTaskStatus(db, { taskId: 'NOT-EXIST', status: 'DONE' }), 0);
  });
});

test('4 类写入查回字段一致：runs / tasks / task_records / events', () => {
  withDb((db) => {
    const runId = insertRun(db, { mode: 'manual', algorithm: 'astar', roundsPlanned: 1, startedAt: T0 });
    insertTask(db, { runId, round: 1, taskId: 'T-003', from: { r: 0, c: 0 }, to: { r: 9, c: 11 }, priority: 'normal', createdAt: T0 });
    const recordId = insertRecord(db, {
      runId,
      taskId: 'T-003',
      status: 'DONE',
      ticks: 20,
      pathPoints: 21,
      waitTicks: 2,
      reason: null,
      algorithm: 'astar',
      createdAt: T1,
    });
    const eventId = insertEvent(db, {
      runId,
      seq: 12,
      tick: 7,
      type: 'MOVED',
      taskId: 'T-003',
      message: '移动到 (3,4)',
      createdAt: T1,
    });
    assert.equal(typeof recordId, 'number');
    assert.equal(typeof eventId, 'number');

    const record = listRecords(db)[0];
    assert.deepEqual(record, {
      id: recordId,
      runId,
      taskId: 'T-003',
      status: 'DONE',
      ticks: 20,
      pathPoints: 21,
      waitTicks: 2,
      reason: null,
      algorithm: 'astar',
      createdAt: T1,
    });

    const event = listEvents(db)[0];
    assert.deepEqual(event, {
      id: eventId,
      runId,
      seq: 12,
      tick: 7,
      type: 'MOVED',
      taskId: 'T-003',
      message: '移动到 (3,4)',
      createdAt: T1,
    });

    const run = listRuns(db)[0];
    assert.equal(run.id, runId);
    assert.equal(run.algorithm, 'astar');
    const task = listTasks(db)[0];
    assert.equal(task.taskId, 'T-003');
    assert.equal(task.priority, 'normal');
  });
});

test('空表统计：全 0 且均值为 null，不出现 NaN', () => {
  withDb((db) => {
    const stats = getStats(db, 1000);
    assert.deepEqual(stats, {
      total: 0, done: 0, failed: 0, aborted: 0,
      totalTicks: 0, totalMs: 0, avgMs: null, maxMs: null, minMs: null,
    });
    for (const value of Object.values(stats)) assert.ok(!Number.isNaN(value));
  });
});

test('getStats：3 条手算核对（与 Stats.summary 同一口径）', () => {
  withDb((db) => {
    insertRecord(db, { taskId: 'T-1', status: 'DONE', ticks: 13, pathPoints: 12, algorithm: 'bfs', createdAt: T0 });
    insertRecord(db, { taskId: 'T-2', status: 'FAILED', ticks: 5, pathPoints: 0, reason: 'NO_PATH', algorithm: 'bfs', createdAt: T0 });
    insertRecord(db, { taskId: 'T-3', status: 'ABORTED', ticks: 9, pathPoints: 4, waitTicks: 2, reason: 'INTERRUPTED', algorithm: 'bfs', createdAt: T0 });

    // 手算：13 + 5 + 9 = 27 ticks → 27000 ms；平均 9000；最长 13000；最短 5000
    const stats = getStats(db, 1000);
    assert.deepEqual(stats, {
      total: 3, done: 1, failed: 1, aborted: 1,
      totalTicks: 27, totalMs: 27000, avgMs: 9000, maxMs: 13000, minMs: 5000,
    });
  });
});

test('listRecords：limit / offset / status / taskId 过滤与越界', () => {
  withDb((db) => {
    const statuses = ['DONE', 'DONE', 'FAILED', 'ABORTED', 'DONE'];
    statuses.forEach((status, index) => {
      insertRecord(db, {
        taskId: `T-${index + 1}`,
        status,
        ticks: index + 1,
        pathPoints: 1,
        reason: status === 'DONE' ? null : 'X',
        algorithm: 'bfs',
        createdAt: T0,
      });
    });

    const all = listRecords(db, { limit: 10 });
    assert.equal(all.length, 5);
    assert.deepEqual(all.map((r) => r.taskId), ['T-5', 'T-4', 'T-3', 'T-2', 'T-1'], '按 id DESC');

    assert.equal(countRecords(db), 5);
    assert.equal(countRecords(db, { status: 'DONE' }), 3);
    assert.equal(countRecords(db, { taskId: 'T-3' }), 1);
    assert.equal(countRecords(db, { status: 'DONE', taskId: 'T-1' }), 1);
    assert.equal(countRecords(db, { status: 'DONE', taskId: 'T-3' }), 0);

    const page = listRecords(db, { limit: 2, offset: 1 });
    assert.deepEqual(page.map((r) => r.taskId), ['T-4', 'T-3']);
    assert.deepEqual(listRecords(db, { limit: 2, offset: 99 }), [], 'offset 越界返回空数组');
    assert.equal(listRecords(db, { limit: 0 }).length, 0, 'limit 0 返回空');

    const done = listRecords(db, { status: 'DONE', limit: 10 });
    assert.deepEqual(done.map((r) => r.taskId), ['T-5', 'T-2', 'T-1']);

    const byTask = listRecords(db, { taskId: 'T-4', limit: 10 });
    assert.deepEqual(byTask.map((r) => r.status), ['ABORTED']);

    // 默认 limit = kHistoryLimit（20）
    assert.equal(listRecords(db).length, 5);
  });
});

test('listEvents：取最近 N 条后按 seq 升序；runId 过滤', () => {
  withDb((db) => {
    const run1 = insertRun(db, { mode: 'manual', algorithm: 'bfs', startedAt: T0 });
    const run2 = insertRun(db, { mode: 'manual', algorithm: 'bfs', startedAt: T0 });
    for (let seq = 1; seq <= 8; seq += 1) {
      insertEvent(db, { runId: seq <= 5 ? run1 : run2, seq, tick: seq, type: 'MOVED', taskId: 'T-1', message: `m${seq}`, createdAt: T0 });
    }

    const recent = listEvents(db, { limit: 3 });
    assert.deepEqual(recent.map((e) => e.seq), [6, 7, 8], '取最近 3 条，按 seq 升序');

    const ofRun1 = listEvents(db, { limit: 50, runId: run1 });
    assert.deepEqual(ofRun1.map((e) => e.seq), [1, 2, 3, 4, 5]);
    assert.ok(ofRun1.every((e) => e.runId === run1));

    const ofRun2 = listEvents(db, { limit: 2, runId: run2 });
    assert.deepEqual(ofRun2.map((e) => e.seq), [7, 8], 'runId 过滤 + limit 取最近 2 条');
  });
});

test('listRuns：按 id DESC 取最近 limit 个批次', () => {
  withDb((db) => {
    for (let i = 1; i <= 12; i += 1) insertRun(db, { mode: 'manual', algorithm: 'bfs', startedAt: T0 });
    const runs = listRuns(db, 10);
    assert.equal(runs.length, 10);
    assert.deepEqual(runs.map((r) => r.id), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
    assert.equal(listRuns(db)[0].id, 12);
  });
});

test('clearHistory：4 表清零、自增序列归零、返回删除前计数', () => {
  withDb((db) => {
    const runId = insertRun(db, { mode: 'manual', algorithm: 'bfs', startedAt: T0 });
    insertTask(db, { runId, taskId: 'T-1', from: { r: 0, c: 0 }, to: { r: 0, c: 1 }, createdAt: T0 });
    insertRecord(db, { runId, taskId: 'T-1', status: 'DONE', ticks: 3, pathPoints: 2, algorithm: 'bfs', createdAt: T0 });
    insertEvent(db, { runId, seq: 1, tick: 1, type: 'MOVED', taskId: 'T-1', message: 'm', createdAt: T0 });

    const cleared = clearHistory(db);
    assert.deepEqual(cleared, { runs: 1, tasks: 1, records: 1, events: 1 });

    assert.equal(listRuns(db).length, 0);
    assert.equal(listTasks(db).length, 0);
    assert.equal(countRecords(db), 0);
    assert.equal(listEvents(db).length, 0);
    assert.equal(getStats(db).total, 0);

    // 自增归零：下一条记录 id 重新从 1 开始
    const newRunId = insertRun(db, { mode: 'manual', algorithm: 'bfs', startedAt: T0 });
    assert.equal(newRunId, 1);
    const newRecordId = insertRecord(db, { runId: newRunId, taskId: 'T-9', status: 'DONE', ticks: 1, pathPoints: 1, algorithm: 'bfs' });
    assert.equal(newRecordId, 1);
  });
});

test('SQL 注入字符串只当文本：taskId="x\'; DROP TABLE task_records;--" 后表还在', () => {
  withDb((db) => {
    const evil = "x'; DROP TABLE task_records;--";
    insertRecord(db, { taskId: evil, status: 'DONE', ticks: 1, pathPoints: 1, algorithm: 'bfs', createdAt: T0 });

    const rows = listRecords(db, { taskId: evil });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].taskId, evil);
    assert.equal(countRecords(db, { taskId: evil }), 1);

    // 表仍存在且可继续写入
    const stillThere = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'task_records'").get();
    assert.ok(stillThere, 'task_records 表应仍然存在');
    insertRecord(db, { taskId: 'T-ok', status: 'DONE', ticks: 1, pathPoints: 1, algorithm: 'bfs' });
    assert.equal(countRecords(db), 2);
  });
});

test('关闭重开同一临时文件库：数据仍在', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'warehouse-db-'));
  const dbPath = path.join(dir, 'nested', 'history.db');
  try {
    let db = openDb(dbPath);
    const runId = insertRun(db, { mode: 'manual', algorithm: 'bfs', startedAt: T0 });
    finishRun(db, runId, { stopReason: 'QUEUE_EMPTY', roundsDone: 1, completedCount: 1, endedAt: T1 });
    insertRecord(db, { runId, taskId: 'T-777', status: 'DONE', ticks: 11, pathPoints: 12, algorithm: 'bfs', createdAt: T1 });
    insertEvent(db, { runId, seq: 1, tick: 1, type: 'RUN_STARTED', message: '开始', createdAt: T0 });
    closeDb(db);

    db = openDb(dbPath);
    assert.equal(listRuns(db).length, 1);
    assert.equal(listRuns(db)[0].stopReason, 'QUEUE_EMPTY');
    assert.equal(countRecords(db), 1);
    assert.equal(listRecords(db)[0].taskId, 'T-777');
    assert.equal(listEvents(db).length, 1);
    assert.equal(getStats(db, 1000).totalTicks, 11);
    closeDb(db);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
