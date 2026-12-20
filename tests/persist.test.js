// tests/persist.test.js — 持久化适配器（DB-04）与引擎 store 注入（DB-05）单测
// 全部用 ':memory:' 库，不碰真实库文件。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONFIG } from '../src/core/constants.js';
import { SimEngine } from '../src/core/simEngine.js';
import { openDb, closeDb } from '../src/db/database.js';
import { createPersister } from '../src/db/persister.js';
import { listRuns, listRecords, countRecords, listEvents, listTasks } from '../src/db/repository.js';

const defaultMap = JSON.parse(readFileSync(new URL('../data/maps/default.json', import.meta.url), 'utf8'));

const task = (id, from, to, priority = 'normal') => ({ id, from, to, priority });

function makeStack({ mapObj = defaultMap, config = CONFIG } = {}) {
  const db = openDb(':memory:');
  const store = createPersister(db);
  const engine = new SimEngine({ config, mapObj, store });
  return { db, store, engine };
}

function tickUntilStopped(engine, maxTicks = 3000) {
  let ticks = 0;
  while (engine.isRunning() && ticks < maxTicks) {
    engine.tick();
    ticks += 1;
  }
  assert.ok(ticks < maxTicks, '应在 maxTicks 内停表');
  return ticks;
}

test('跑完 1 个任务：runs 1 行、records 1 行 DONE、tasks 终态 DONE、events ≥1 条', () => {
  const { db, store, engine } = makeStack();
  try {
    engine.enqueue(task('P-001', { r: 0, c: 0 }, { r: 0, c: 2 }, 'high'));
    engine.start();
    tickUntilStopped(engine);

    const runs = listRuns(db, 10);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].mode, 'manual');
    assert.equal(runs[0].algorithm, 'bfs');
    assert.equal(runs[0].roundsPlanned, 1);
    assert.equal(runs[0].roundsDone, 1);
    assert.equal(runs[0].stopReason, 'QUEUE_EMPTY');
    assert.equal(runs[0].completedCount, 1);
    assert.equal(runs[0].failedCount, 0);
    assert.equal(runs[0].abortedCount, 0);
    assert.ok(runs[0].startedAt && runs[0].endedAt);

    const records = listRecords(db, { limit: 10 });
    assert.equal(records.length, 1);
    assert.equal(records[0].taskId, 'P-001');
    assert.equal(records[0].status, 'DONE');
    assert.equal(records[0].ticks, 6);
    assert.equal(records[0].pathPoints, 3);
    assert.equal(records[0].waitTicks, 0);
    assert.equal(records[0].reason, null);
    assert.equal(records[0].algorithm, 'bfs');
    assert.equal(records[0].runId, runs[0].id);

    const tasks = listTasks(db, { taskId: 'P-001' });
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].status, 'DONE');
    assert.ok(tasks[0].finishedAt, '终态应回填 finished_at');
    assert.equal(tasks[0].priority, 'high');

    const events = listEvents(db, { limit: 200 });
    assert.ok(events.length >= 1);
    assert.ok(events.some((e) => e.type === 'RUN_STARTED'));
    assert.ok(events.some((e) => e.type === 'TASK_DONE'));
    assert.ok(events.some((e) => e.type === 'RUN_STOPPED'));
    assert.ok(events.some((e) => e.type === 'MOVED'));
    assert.ok(events.filter((e) => e.type !== 'TASK_ENQUEUED').every((e) => e.runId === runs[0].id), '批次内事件都挂到 runId 上');
    assert.equal(events.find((e) => e.type === 'TASK_ENQUEUED').runId, null, '入队发生在启动前，不挂批次');
    const seqs = events.map((e) => e.seq);
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), '事件按 seq 升序');
    assert.equal(new Set(seqs).size, seqs.length, 'seq 不重复');

    assert.deepEqual(store.health(), { ok: true, errors: 0, lastError: null, runId: null });
  } finally {
    closeDb(db);
  }
});

test('自动 3 轮（10 条任务）：runs 1 行 ROUNDS_DONE、records 30 行、tasks 30 行', () => {
  const { db, engine } = makeStack();
  try {
    // 10 条互异起终点、步数 1..10
    const tasks = Array.from({ length: 10 }, (_, i) =>
      task(`A-${String(i + 1).padStart(3, '0')}`, { r: 0, c: 0 }, { r: 0, c: i + 1 }, i % 3 === 0 ? 'high' : 'normal'),
    );
    engine.enqueue(tasks);
    const started = engine.startAuto({ rounds: 3 });
    assert.equal(started.ok, true);
    tickUntilStopped(engine, 3000);

    const runs = listRuns(db, 10);
    assert.equal(runs.length, 1, '3 轮算一个批次，只写 1 行 runs');
    assert.equal(runs[0].mode, 'auto');
    assert.equal(runs[0].roundsPlanned, 3);
    assert.equal(runs[0].roundsDone, 3);
    assert.equal(runs[0].stopReason, 'ROUNDS_DONE');
    assert.equal(runs[0].completedCount, 30);
    assert.equal(runs[0].failedCount, 0);

    assert.equal(countRecords(db), 30, '3 轮 × 10 条 = 30 条记录');
    const records = listRecords(db, { limit: 50 });
    assert.equal(records.length, 30);
    assert.ok(records.every((r) => r.status === 'DONE' && r.runId === runs[0].id));
    assert.deepEqual(
      records.slice(0, 10).map((r) => r.taskId).sort(),
      tasks.map((t) => t.id),
      '每轮 10 条都执行到',
    );

    const allTasks = listTasks(db, { limit: 100 });
    assert.equal(allTasks.length, 30, '首轮 10 条 + 两轮重装各 10 条 = 30 行');
    assert.ok(allTasks.every((t) => t.status === 'DONE'));
    assert.deepEqual(allTasks.map((t) => t.round).sort((a, b) => a - b), [...Array(30)].map((_, i) => Math.floor(i / 10) + 1));
  } finally {
    closeDb(db);
  }
});

test('中断：records 1 行 ABORTED、runs stop_reason=ABORTED、tasks 行 ABORTED', () => {
  const { db, engine } = makeStack();
  try {
    engine.enqueue(task('P-100', { r: 0, c: 0 }, { r: 0, c: 11 }, 'high'));
    engine.start();
    engine.tick(); // 派发
    engine.tick(); // 规划
    engine.tick(); // 移动一步
    const stopped = engine.stop('ABORTED');
    assert.deepEqual(stopped, { ok: true, stopReason: 'ABORTED' });

    const runs = listRuns(db, 10);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].stopReason, 'ABORTED');
    assert.equal(runs[0].roundsDone, 0);
    assert.equal(runs[0].abortedCount, 1);
    assert.equal(runs[0].completedCount, 0);

    const records = listRecords(db, { limit: 10 });
    assert.equal(records.length, 1);
    assert.equal(records[0].status, 'ABORTED');
    assert.equal(records[0].reason, 'ABORTED');
    assert.equal(records[0].taskId, 'P-100');

    const tasks = listTasks(db, { taskId: 'P-100' });
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].status, 'ABORTED');
    assert.ok(tasks[0].finishedAt);
  } finally {
    closeDb(db);
  }
});

test('规划失败：records 1 行 FAILED 且 reason 非空、runs failed_count=1', () => {
  const { db, engine } = makeStack({ mapObj: { rows: 1, cols: 3, cells: ['S#G'] } });
  try {
    engine.enqueue(task('F-001', { r: 0, c: 0 }, { r: 0, c: 2 }, 'normal'));
    engine.start();
    tickUntilStopped(engine, 50);

    const records = listRecords(db, { limit: 10 });
    assert.equal(records.length, 1);
    assert.equal(records[0].status, 'FAILED');
    assert.equal(records[0].reason, 'NO_PATH');
    assert.equal(records[0].ticks, 2);
    assert.equal(records[0].pathPoints, 0);

    const runs = listRuns(db, 10);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].failedCount, 1);
    assert.equal(runs[0].stopReason, 'QUEUE_EMPTY');

    const tasks = listTasks(db, { taskId: 'F-001' });
    assert.equal(tasks[0].status, 'FAILED');
  } finally {
    closeDb(db);
  }
});

test('reset() 后库不清零；再次运行追加新批次与新记录', () => {
  const { db, engine } = makeStack();
  try {
    engine.enqueue(task('R-1', { r: 0, c: 0 }, { r: 0, c: 1 }, 'high'));
    engine.start();
    tickUntilStopped(engine);
    const eventsBefore = listEvents(db, { limit: 500 }).length;
    assert.equal(listRuns(db).length, 1);
    assert.equal(countRecords(db), 1);

    engine.reset();
    assert.equal(listRuns(db).length, 1, 'reset 不清 runs');
    assert.equal(countRecords(db), 1, 'reset 不清 task_records');
    assert.equal(listTasks(db).length, 1, 'reset 不清 tasks');
    assert.ok(listEvents(db, { limit: 500 }).length >= eventsBefore, 'reset 不清 events');

    engine.enqueue(task('R-2', { r: 0, c: 0 }, { r: 0, c: 2 }, 'normal'));
    engine.start();
    tickUntilStopped(engine);
    assert.equal(listRuns(db).length, 2, '第二次运行新增一个批次');
    assert.equal(countRecords(db), 2, '第二次运行新增一条记录');
    assert.equal(listTasks(db).length, 2, 'reset 后的入队不挂旧批次（run_id 为 NULL）');
  } finally {
    closeDb(db);
  }
});

test('写库失败兜底：库关闭后继续 tick 不抛异常、health().ok=false、仿真仍跑完', () => {
  const db = openDb(':memory:');
  const store = createPersister(db);
  const engine = new SimEngine({ config: CONFIG, mapObj: defaultMap, store });
  engine.enqueue(task('E-001', { r: 0, c: 0 }, { r: 0, c: 2 }, 'high'));
  engine.start();
  engine.tick(); // 派发（库还正常）

  closeDb(db); // 模拟库坏掉/被关

  assert.doesNotThrow(() => {
    tickUntilStopped(engine, 100);
  });
  const health = store.health();
  assert.equal(health.ok, false);
  assert.ok(health.errors > 0);
  assert.ok(typeof health.lastError === 'string' && health.lastError.length > 0);
  assert.equal(engine.getSnapshot().stopReason, 'QUEUE_EMPTY');
  assert.equal(engine.getSnapshot().completedCount, 1, '模拟不受写库失败影响');
  assert.equal(store.saveEvent({ seq: 999, tick: 0, type: 'X' }), null, '失败时返回 null 而不是抛出');
  assert.equal(store.openRun({ mode: 'manual', algorithm: 'bfs', rounds: 1 }), null);
});

test('DB-05 假 store：调用次数与顺序（openRun → saveTask → saveEvent → saveRecord → closeRun），RESET 不清库', () => {
  const calls = [];
  const fake = {
    openRun(info) {
      calls.push({ method: 'openRun', info });
      return 42;
    },
    closeRun(runId, info) {
      calls.push({ method: 'closeRun', runId, info });
      return 1;
    },
    saveTask(taskArg, meta) {
      calls.push({ method: 'saveTask', taskId: taskArg.id, meta });
      return 1;
    },
    saveRecord(record, meta) {
      calls.push({ method: 'saveRecord', record, meta });
      return 1;
    },
    saveEvent(event) {
      calls.push({ method: 'saveEvent', type: event.type, seq: event.seq });
      return 1;
    },
  };

  const engine = new SimEngine({ config: CONFIG, mapObj: defaultMap, store: fake });
  engine.enqueue(task('S-001', { r: 0, c: 0 }, { r: 0, c: 1 }, 'high'));
  engine.start();
  tickUntilStopped(engine, 100);

  const methods = calls.map((c) => c.method);
  assert.equal(methods.filter((m) => m === 'openRun').length, 1);
  assert.equal(methods.filter((m) => m === 'closeRun').length, 1);
  assert.equal(methods.filter((m) => m === 'saveTask').length, 1);
  assert.equal(methods.filter((m) => m === 'saveRecord').length, 1);

  assert.deepEqual(calls.find((c) => c.method === 'openRun').info, { mode: 'manual', algorithm: 'bfs', rounds: 1 });
  assert.deepEqual(calls.find((c) => c.method === 'saveTask').meta, { round: 1 });

  const idx = (method) => methods.indexOf(method);
  assert.ok(idx('saveTask') < idx('openRun'), '入队先于启动');
  assert.ok(idx('openRun') < idx('saveRecord'), '启动后才可能有终态记录');
  assert.ok(idx('saveRecord') < idx('closeRun'), '先写记录再收尾批次');
  assert.equal(methods.at(-1), 'closeRun', 'closeRun 是最后一个调用');

  const recordCall = calls.find((c) => c.method === 'saveRecord');
  assert.deepEqual(recordCall.record, { taskId: 'S-001', status: 'DONE', ticks: 5, pathPoints: 2, waitTicks: 0, reason: null });
  assert.deepEqual(recordCall.meta, { algorithm: 'bfs' });
  const closeCall = calls.find((c) => c.method === 'closeRun');
  assert.equal(closeCall.runId, 42);
  assert.deepEqual(closeCall.info, { stopReason: 'QUEUE_EMPTY', roundsDone: 1, completedCount: 1, failedCount: 0, abortedCount: 0 });

  const saveEventCalls = calls.filter((c) => c.method === 'saveEvent');
  assert.equal(saveEventCalls.length, engine.events.length, '每条事件都调一次 saveEvent');
  assert.ok(saveEventCalls.some((c) => c.type === 'RUN_STARTED'));
  assert.ok(saveEventCalls.some((c) => c.type === 'RUN_STOPPED'));
  const seqs = saveEventCalls.map((c) => c.seq);
  assert.deepEqual(seqs, [...Array(seqs.length)].map((_, i) => i + 1), '事件 seq 从 1 连续递增');

  // RESET：只发一条 RESET 事件（saveEvent），不调 openRun/closeRun/saveRecord，不清库
  const before = calls.length;
  engine.reset();
  const afterCalls = calls.slice(before);
  assert.deepEqual(afterCalls.map((c) => c.method), ['saveEvent']);
  assert.equal(afterCalls[0].type, 'RESET');
  assert.equal(engine.events.filter((e) => e.type === 'RESET').length, 1);
});

test('DB-05 假 store：自动 3 轮每轮重装都调 saveTask（round 递增），只 openRun/closeRun 一次', () => {
  const calls = [];
  const fake = {
    openRun(info) { calls.push({ method: 'openRun', info }); return 7; },
    closeRun(runId, info) { calls.push({ method: 'closeRun', runId, info }); return 1; },
    saveTask(t, meta) { calls.push({ method: 'saveTask', taskId: t.id, meta }); return 1; },
    saveRecord(record) { calls.push({ method: 'saveRecord', status: record.status }); return 1; },
    saveEvent() { return 1; },
  };
  const engine = new SimEngine({ config: CONFIG, mapObj: defaultMap, store: fake });
  engine.enqueue([task('M-1', { r: 0, c: 0 }, { r: 0, c: 1 }), task('M-2', { r: 0, c: 0 }, { r: 0, c: 2 })]);
  engine.startAuto({ rounds: 3 });
  tickUntilStopped(engine, 500);

  assert.equal(calls.filter((c) => c.method === 'openRun').length, 1);
  assert.equal(calls.filter((c) => c.method === 'closeRun').length, 1);
  const taskCalls = calls.filter((c) => c.method === 'saveTask');
  assert.equal(taskCalls.length, 6, '3 轮 × 2 条');
  assert.deepEqual(taskCalls.map((c) => c.meta.round), [1, 1, 2, 2, 3, 3]);
  assert.equal(calls.filter((c) => c.method === 'saveRecord').length, 6);
  const closeInfo = calls.find((c) => c.method === 'closeRun').info;
  assert.deepEqual(closeInfo, { stopReason: 'ROUNDS_DONE', roundsDone: 3, completedCount: 6, failedCount: 0, abortedCount: 0 });
});
