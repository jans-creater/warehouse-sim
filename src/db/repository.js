// src/db/repository.js — 仓储层（DB-03）
// 纯函数（入参 db 句柄由 database.js 的 openDb 提供），不持有连接状态，便于单测与复用。
// 约定（数据库设计 §6）：
//   - 值一律用占位符 `?` 绑定，不拼 SQL 字符串（防注入）
//   - 只绑定 number / string / null；boolean / undefined 由调用方转换
//   - 时间列一律 UTC ISO 字符串；这里只给默认值，允许调用方传入固定时间便于测试
//   - getStats 把 task_records 行转成 TaskRecord 后调 core/stats.js 的 summary（口径不另起一套）
import { CONFIG } from '../core/constants.js';
import { summary } from '../core/stats.js';

function nowIso() {
  return new Date().toISOString();
}

function toNumber(value) {
  return typeof value === 'bigint' ? Number(value) : Number(value);
}

function mapRecordRow(row) {
  return {
    id: row.id,
    runId: row.run_id,
    taskId: row.task_id,
    status: row.status,
    ticks: row.ticks,
    pathPoints: row.path_points,
    waitTicks: row.wait_ticks,
    reason: row.reason,
    algorithm: row.algorithm,
    createdAt: row.created_at,
  };
}

function mapEventRow(row) {
  return {
    id: row.id,
    runId: row.run_id,
    seq: row.seq,
    tick: row.tick,
    type: row.type,
    taskId: row.task_id,
    message: row.message,
    createdAt: row.created_at,
  };
}

function mapRunRow(row) {
  return {
    id: row.id,
    mode: row.mode,
    algorithm: row.algorithm,
    roundsPlanned: row.rounds_planned,
    roundsDone: row.rounds_done,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    stopReason: row.stop_reason,
    completedCount: row.completed_count,
    failedCount: row.failed_count,
    abortedCount: row.aborted_count,
  };
}

function mapTaskRow(row) {
  return {
    id: row.id,
    runId: row.run_id,
    round: row.round,
    taskId: row.task_id,
    from: { r: row.from_r, c: row.from_c },
    to: { r: row.to_r, c: row.to_c },
    priority: row.priority,
    status: row.status,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}

/**
 * 新增运行批次。
 * @returns {number} runs.id
 */
export function insertRun(db, { mode, algorithm, roundsPlanned = 1, startedAt = nowIso() } = {}) {
  const info = db
    .prepare('INSERT INTO runs (mode, algorithm, rounds_planned, started_at) VALUES (?, ?, ?, ?)')
    .run(mode, algorithm, roundsPlanned, startedAt);
  return toNumber(info.lastInsertRowid);
}

/**
 * 收尾运行批次（停表 / 队列空 / 轮满 / 中断）。
 * @returns {number} 受影响行数（runId 为空时返回 0）
 */
export function finishRun(
  db,
  runId,
  { stopReason = null, roundsDone = 0, completedCount = 0, failedCount = 0, abortedCount = 0, endedAt = nowIso() } = {},
) {
  if (runId === null || runId === undefined) return 0;
  const info = db
    .prepare(
      `UPDATE runs
          SET ended_at = ?, stop_reason = ?, rounds_done = ?,
              completed_count = ?, failed_count = ?, aborted_count = ?
        WHERE id = ?`,
    )
    .run(endedAt, stopReason, roundsDone, completedCount, failedCount, abortedCount, runId);
  return toNumber(info.changes);
}

/**
 * 新增受理任务台账行（status 默认 QUEUED）。
 * @returns {number} tasks.id
 */
export function insertTask(
  db,
  { runId = null, round = 1, taskId, from, to, priority = 'normal', status = 'QUEUED', createdAt = nowIso() } = {},
) {
  const info = db
    .prepare(
      `INSERT INTO tasks (run_id, round, task_id, from_r, from_c, to_r, to_c, priority, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(runId, round, taskId, from.r, from.c, to.r, to.c, priority, status, createdAt);
  return toNumber(info.lastInsertRowid);
}

/**
 * 更新某任务最近一条未终态行（QUEUED/RUNNING）的状态；到终态时补 finished_at。
 * @returns {number} 受影响行数（0 或 1）
 */
export function updateTaskStatus(db, { taskId, status, finishedAt = null } = {}) {
  const row = db
    .prepare(`SELECT id FROM tasks WHERE task_id = ? AND status IN ('QUEUED','RUNNING') ORDER BY id DESC LIMIT 1`)
    .get(taskId);
  if (!row) return 0;

  const isFinal = status === 'DONE' || status === 'FAILED' || status === 'ABORTED';
  const info = db
    .prepare('UPDATE tasks SET status = ?, finished_at = ? WHERE id = ?')
    .run(status, isFinal ? finishedAt ?? nowIso() : null, row.id);
  return toNumber(info.changes);
}

/**
 * 新增终态执行记录（对应 TaskRecord）。
 * @returns {number} task_records.id
 */
export function insertRecord(
  db,
  {
    runId = null,
    taskId,
    status,
    ticks,
    pathPoints,
    waitTicks = 0,
    reason = null,
    algorithm,
    createdAt = nowIso(),
  } = {},
) {
  const info = db
    .prepare(
      `INSERT INTO task_records (run_id, task_id, status, ticks, path_points, wait_ticks, reason, algorithm, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(runId, taskId, status, ticks, pathPoints, waitTicks, reason ?? null, algorithm, createdAt);
  return toNumber(info.lastInsertRowid);
}

/**
 * 新增事件日志行。
 * @returns {number} events.id
 */
export function insertEvent(
  db,
  { runId = null, seq, tick, type, taskId = null, message = null, createdAt = nowIso() } = {},
) {
  const info = db
    .prepare('INSERT INTO events (run_id, seq, tick, type, task_id, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(runId, seq, tick, type, taskId ?? null, message ?? null, createdAt);
  return toNumber(info.lastInsertRowid);
}

/**
 * 历史统计：把 task_records 全部行转成 TaskRecord 后调 Stats.summary（与 /api/state.stats 同一口径）。
 */
export function getStats(db, stepMs = CONFIG.kStepMs) {
  const rows = db
    .prepare('SELECT task_id, status, ticks, path_points, wait_ticks, reason FROM task_records ORDER BY id')
    .all();
  const records = rows.map((row) => ({
    taskId: row.task_id,
    status: row.status,
    ticks: row.ticks,
    pathPoints: row.path_points,
    waitTicks: row.wait_ticks,
    reason: row.reason,
  }));
  return summary(records, { stepMs });
}

function buildRecordFilter({ status, taskId } = {}) {
  const clauses = [];
  const params = [];
  if (status !== undefined && status !== null) {
    clauses.push('status = ?');
    params.push(status);
  }
  if (taskId !== undefined && taskId !== null) {
    clauses.push('task_id = ?');
    params.push(taskId);
  }
  return { where: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

/**
 * 执行记录列表：按 id DESC（新的在前）；支持 limit/offset/status/taskId 过滤。
 * @returns {Array<object>}
 */
export function listRecords(db, { limit = CONFIG.kHistoryLimit, offset = 0, status, taskId } = {}) {
  const { where, params } = buildRecordFilter({ status, taskId });
  const rows = db
    .prepare(`SELECT * FROM task_records ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset);
  return rows.map(mapRecordRow);
}

/**
 * 执行记录总数（与 listRecords 同一过滤条件，供分页 total 用）。
 */
export function countRecords(db, { status, taskId } = {}) {
  const { where, params } = buildRecordFilter({ status, taskId });
  const row = db.prepare(`SELECT COUNT(*) AS total FROM task_records ${where}`).get(...params);
  return toNumber(row.total);
}

/**
 * 事件日志：取最近 limit 条（可按 runId 过滤），返回按 seq 升序。
 */
export function listEvents(db, { limit = 50, runId } = {}) {
  const hasRun = runId !== undefined && runId !== null;
  const sql = hasRun
    ? 'SELECT * FROM events WHERE run_id = ? ORDER BY id DESC LIMIT ?'
    : 'SELECT * FROM events ORDER BY id DESC LIMIT ?';
  const rows = hasRun ? db.prepare(sql).all(runId, limit) : db.prepare(sql).all(limit);
  return rows.reverse().map(mapEventRow);
}

/**
 * 运行批次列表：按 id DESC（最近的在最前）。
 */
export function listRuns(db, limit = 10) {
  const rows = db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT ?').all(limit);
  return rows.map(mapRunRow);
}

/**
 * 清空历史台账：4 表全清并把自增序列归零；单事务，失败回滚。
 * @returns {{runs:number, tasks:number, records:number, events:number}} 各表删除前的行数
 */
export function clearHistory(db) {
  const count = (table) => toNumber(db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c);
  const before = {
    runs: count('runs'),
    tasks: count('tasks'),
    records: count('task_records'),
    events: count('events'),
  };

  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM events');
    db.exec('DELETE FROM task_records');
    db.exec('DELETE FROM tasks');
    db.exec('DELETE FROM runs');
    db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('runs','tasks','task_records','events')").run();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return before;
}

/**
 * 按任务号查受理台账（按 id DESC）——测试与排错用。
 */
export function listTasks(db, { limit = 50, taskId } = {}) {
  const hasTask = taskId !== undefined && taskId !== null;
  const sql = hasTask
    ? 'SELECT * FROM tasks WHERE task_id = ? ORDER BY id DESC LIMIT ?'
    : 'SELECT * FROM tasks ORDER BY id DESC LIMIT ?';
  const rows = hasTask ? db.prepare(sql).all(taskId, limit) : db.prepare(sql).all(limit);
  return rows.map(mapTaskRow);
}
