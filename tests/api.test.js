// tests/api.test.js — HTTP 接口（C 段 17 条路由 + DB-06）测试：端口 0 起服务，全部用 ':memory:' 或临时文件库
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.js';

async function startServer(opts = {}) {
  const app = createApp({ dbPath: ':memory:', ...opts });
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const api = async (method, urlPath, body) => {
    const init = { method };
    if (body !== undefined) {
      init.headers = { 'Content-Type': 'application/json' };
      init.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const res = await fetch(base + urlPath, init);
    let json = null;
    try {
      json = await res.json();
    } catch {
      // 非 JSON 响应（如静态页）
    }
    return { status: res.status, body: json };
  };
  const close = async () => {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    app.locals.close();
  };
  return { app, server, base, api, close };
}

const task = (id, from, to, priority = 'normal') => ({ id, from, to, priority });

/** 反复 POST /api/step 直到停表（running=false 且回到 IDLE 且队列空） */
async function runToEnd(api, maxSteps = 200) {
  let steps = 0;
  while (steps < maxSteps) {
    const st = await api('GET', '/api/state');
    if (!st.body.running && st.body.state === 'IDLE' && st.body.queueSize === 0 && st.body.currentTaskId === null) {
      return steps;
    }
    const step = await api('POST', '/api/step');
    assert.equal(step.status, 200);
    steps += 1;
  }
  throw new Error('runToEnd 超时');
}

test('GET /health：{ok:true, name, version, db:"ok"}', async () => {
  const s = await startServer();
  try {
    const res = await s.api('GET', '/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true, name: 'warehouse-sim', version: '1.0.0-rc.1', db: 'ok' });
  } finally {
    await s.close();
  }
});

test('GET /api/state 初始字段齐全；GET /api/config；静态首页可访问；未知 /api 404', async () => {
  const s = await startServer();
  try {
    const state = await s.api('GET', '/api/state');
    assert.equal(state.status, 200);
    const b = state.body;
    for (const key of [
      'tick', 'running', 'stopReason', 'state', 'stateLabel', 'algorithm', 'currentTaskId', 'currentTask', 'progress',
      'completedCount', 'failedCount', 'queueSize', 'carrier', 'path', 'map', 'obstacles', 'lastError',
      'auto', 'queue', 'events', 'stats',
    ]) {
      assert.ok(key in b, `快照应包含 ${key}`);
    }
    assert.equal(b.tick, 0);
    assert.equal(b.running, false);
    assert.equal(b.state, 'IDLE');
    assert.equal(b.stateLabel, '待命');
    assert.equal(b.algorithm, 'bfs');
    assert.equal(b.currentTask, null);
    assert.deepEqual(b.progress, { done: 0, total: 0 });
    assert.equal(b.queueSize, 0);
    assert.equal(b.carrier, null);
    assert.deepEqual(b.path, []);
    assert.equal(b.map.rows, 10);
    assert.equal(b.map.cols, 12);
    assert.equal(b.map.cells.length, 10);
    assert.deepEqual(b.obstacles, []);
    assert.deepEqual(b.auto, { active: false, round: 0, rounds: 0 });
    assert.deepEqual(b.queue, []);
    assert.deepEqual(b.events, []);
    assert.equal(b.stats.total, 0);
    assert.ok(!('db' in b), '/api/state 不含数据库字段');

    const config = await s.api('GET', '/api/config');
    assert.equal(config.status, 200);
    assert.equal(config.body.ok, true);
    assert.equal(config.body.kStepMs, 1000);
    assert.equal(config.body.kCellSize, 0.6);
    assert.equal(config.body.kCruiseSpeed, 0.6);
    assert.equal(config.body.kQueueCapacity, 50);
    assert.equal(config.body.kRefreshMs, 500);
    assert.equal(config.body.kPlanner, 'bfs');
    assert.equal(config.body.algorithm, 'bfs');

    const html = await fetch(`${s.base}/`);
    assert.equal(html.status, 200);
    const text = await html.text();
    assert.ok(text.includes('智慧仓储'));

    const nf = await s.api('GET', '/api/nope');
    assert.equal(nf.status, 404);
    assert.equal(nf.body.reason, 'NOT_FOUND');
  } finally {
    await s.close();
  }
});

test('POST /api/tasks：load-sample 受理 10 重复 2；单条录入；非法请求体 400 INVALID_BODY', async () => {
  const s = await startServer();
  try {
    const sample = await s.api('POST', '/api/tasks/load-sample');
    assert.equal(sample.status, 200);
    assert.equal(sample.body.ok, true);
    assert.equal(sample.body.added.length, 10);
    assert.equal(sample.body.duplicates.length, 2);
    assert.equal(sample.body.rejected.length, 0);
    assert.equal(sample.body.queueSize, 10);

    const single = await s.api('POST', '/api/tasks', task('T-901', { r: 0, c: 0 }, { r: 0, c: 5 }, 'high'));
    assert.equal(single.status, 200);
    assert.deepEqual(single.body.added, ['T-901']);
    assert.equal(single.body.queueSize, 11);

    const dup = await s.api('POST', '/api/tasks', task('T-902', { r: 0, c: 0 }, { r: 0, c: 5 }, 'low'));
    assert.equal(dup.status, 200);
    assert.equal(dup.body.added.length, 0);
    assert.equal(dup.body.duplicates.length, 1);
    assert.equal(dup.body.duplicates[0].duplicateOf, 'T-901');

    const invalidTask = await s.api('POST', '/api/tasks', { tasks: [{ id: 'BAD', from: { r: 99, c: 0 }, to: { r: 0, c: 1 } }] });
    assert.equal(invalidTask.status, 200);
    assert.deepEqual(invalidTask.body.rejected, [{ index: 0, reason: 'INVALID_TASK' }]);
    assert.equal(invalidTask.body.added.length, 0);

    for (const bad of [{}, { tasks: [] }, { tasks: 'x' }, [], 'not-object']) {
      const res = await s.api('POST', '/api/tasks', bad);
      assert.equal(res.status, 400, `请求体 ${JSON.stringify(bad)} 应 400`);
      assert.equal(res.body.reason, 'INVALID_BODY');
      assert.equal(res.body.ok, false);
    }

    const badJson = await s.api('POST', '/api/tasks', '{"tasks": [');
    assert.equal(badJson.status, 400);
    assert.equal(badJson.body.reason, 'INVALID_BODY');
  } finally {
    await s.close();
  }
});

test('业务拒绝 4xx：空队列 run/auto 409、未运行 stop/interrupt 409、轮数/算法/障碍非法 400', async () => {
  const s = await startServer();
  try {
    const run = await s.api('POST', '/api/run');
    assert.equal(run.status, 409);
    assert.equal(run.body.reason, 'QUEUE_EMPTY');
    assert.equal(typeof run.body.message, 'string');

    const stop = await s.api('POST', '/api/stop');
    assert.equal(stop.status, 409);
    assert.equal(stop.body.reason, 'NOT_RUNNING');

    const interrupt = await s.api('POST', '/api/interrupt');
    assert.equal(interrupt.status, 409);
    assert.equal(interrupt.body.reason, 'NOT_RUNNING');

    const autoEmpty = await s.api('POST', '/api/auto', { rounds: 3 });
    assert.equal(autoEmpty.status, 409);
    assert.equal(autoEmpty.body.reason, 'QUEUE_EMPTY');

    for (const rounds of [0, 51, 1.5, '3', null]) {
      const res = await s.api('POST', '/api/auto', { rounds });
      assert.equal(res.status, 400, `rounds=${rounds}`);
      assert.equal(res.body.reason, 'INVALID_ROUNDS');
    }

    const badAlgo = await s.api('POST', '/api/config', { algorithm: 'dijkstra' });
    assert.equal(badAlgo.status, 400);
    assert.equal(badAlgo.body.reason, 'INVALID_ALGORITHM');
    const goodAlgo = await s.api('POST', '/api/config', { algorithm: 'astar' });
    assert.equal(goodAlgo.status, 200);
    assert.equal(goodAlgo.body.algorithm, 'astar');
    assert.equal((await s.api('GET', '/api/state')).body.algorithm, 'astar');

    const badObs = await s.api('POST', '/api/obstacles', { op: 'add', cell: { r: 0, c: 0 } });
    assert.equal(badObs.status, 400);
    assert.equal(badObs.body.reason, 'INVALID_CELL');
    const badOp = await s.api('POST', '/api/obstacles', { op: 'zap', cell: { r: 3, c: 5 } });
    assert.equal(badOp.status, 400);
    assert.equal(badOp.body.reason, 'INVALID_CELL');
    const addObs = await s.api('POST', '/api/obstacles', { op: 'add', cell: { r: 3, c: 5 } });
    assert.equal(addObs.status, 200);
    assert.deepEqual(addObs.body.obstacles, [{ r: 3, c: 5 }]);
    const rmObs = await s.api('POST', '/api/obstacles', { op: 'remove', cell: { r: 3, c: 5 } });
    assert.equal(rmObs.status, 200);
    assert.deepEqual(rmObs.body.obstacles, []);
  } finally {
    await s.close();
  }
});

test('手动运行 1 条任务：/api/run → /api/step 推进 → 自动停表；/api/history 统计与记录各 1', async () => {
  const s = await startServer();
  try {
    const add = await s.api('POST', '/api/tasks', { tasks: [task('H-001', { r: 0, c: 0 }, { r: 0, c: 1 }, 'high')] });
    assert.deepEqual(add.body.added, ['H-001']);

    const run = await s.api('POST', '/api/run');
    assert.equal(run.status, 200);
    assert.deepEqual(run.body, { ok: true, running: true });
    const again = await s.api('POST', '/api/run');
    assert.equal(again.status, 409);
    assert.equal(again.body.reason, 'ALREADY_RUNNING');

    const step1 = await s.api('POST', '/api/step');
    assert.equal(step1.status, 200);
    assert.equal(step1.body.ok, true);
    assert.equal(step1.body.tick, 1);
    assert.equal(step1.body.state, 'PLANNING');

    await runToEnd(s.api);
    const st = await s.api('GET', '/api/state');
    assert.equal(st.body.running, false);
    assert.equal(st.body.stopReason, 'QUEUE_EMPTY');
    assert.equal(st.body.completedCount, 1);
    assert.equal(st.body.stats.total, 1);
    assert.equal(st.body.stats.done, 1);
    assert.equal(st.body.stats.totalTicks, 5);
    assert.equal(st.body.stats.totalMs, 5000);
    assert.ok(st.body.events.some((e) => e.type === 'RUN_STARTED'));
    assert.ok(st.body.events.some((e) => e.type === 'RUN_STOPPED'));

    const hist = await s.api('GET', '/api/history');
    assert.equal(hist.status, 200);
    assert.equal(hist.body.ok, true);
    assert.equal(hist.body.stats.total, 1);
    assert.equal(hist.body.stats.done, 1);
    assert.equal(hist.body.stats.totalTicks, 5);
    assert.equal(hist.body.stats.avgMs, 5000);
    assert.equal(hist.body.records.length, 1);
    assert.equal(hist.body.records[0].taskId, 'H-001');
    assert.equal(hist.body.records[0].status, 'DONE');
    assert.equal(hist.body.records[0].ticks, 5);
    assert.equal(hist.body.records[0].pathPoints, 2);
    assert.equal(hist.body.records[0].algorithm, 'bfs');
    assert.equal(hist.body.runs.length, 1);
    assert.equal(hist.body.runs[0].mode, 'manual');
    assert.equal(hist.body.runs[0].stopReason, 'QUEUE_EMPTY');
    assert.equal(hist.body.runs[0].roundsDone, 1);
    assert.equal(hist.body.runs[0].completedCount, 1);

    // 记录查询：过滤 / 分页 / 非法参数
    const byStatus = await s.api('GET', '/api/history/records?status=DONE&limit=1');
    assert.equal(byStatus.status, 200);
    assert.equal(byStatus.body.total, 1);
    assert.equal(byStatus.body.limit, 1);
    assert.equal(byStatus.body.offset, 0);
    assert.equal(byStatus.body.records.length, 1);

    const byTask = await s.api('GET', '/api/history/records?taskId=H-001');
    assert.equal(byTask.body.total, 1);
    const outOfRange = await s.api('GET', '/api/history/records?offset=10');
    assert.equal(outOfRange.status, 200);
    assert.equal(outOfRange.body.total, 1);
    assert.deepEqual(outOfRange.body.records, []);

    for (const qs of ['limit=0', 'limit=201', 'limit=abc', 'limit=1.5', 'offset=-1', 'offset=x', 'status=FOO']) {
      const res = await s.api('GET', `/api/history/records?${qs}`);
      assert.equal(res.status, 400, `查询 ${qs} 应 400`);
      assert.equal(res.body.reason, 'INVALID_QUERY');
    }

    // 事件查询：按 seq 升序、最近 limit 条、runId 过滤
    const ev = await s.api('GET', '/api/history/events?limit=5');
    assert.equal(ev.status, 200);
    assert.equal(ev.body.events.length, 5);
    const seqs = ev.body.events.map((e) => e.seq);
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));

    const runId = hist.body.runs[0].id;
    const byRun = await s.api('GET', `/api/history/events?limit=200&runId=${runId}`);
    assert.equal(byRun.status, 200);
    assert.ok(byRun.body.events.length >= 1);
    assert.ok(byRun.body.events.every((e) => e.runId === runId));

    for (const qs of ['limit=0', 'limit=999', 'limit=x', 'runId=0', 'runId=abc']) {
      const res = await s.api('GET', `/api/history/events?${qs}`);
      assert.equal(res.status, 400, `查询 ${qs} 应 400`);
      assert.equal(res.body.reason, 'INVALID_QUERY');
    }
  } finally {
    await s.close();
  }
});

test('POST /api/reset 只清内存态，history 不变', async () => {
  const s = await startServer();
  try {
    await s.api('POST', '/api/tasks', { tasks: [task('R-001', { r: 0, c: 0 }, { r: 0, c: 1 })] });
    await s.api('POST', '/api/run');
    await runToEnd(s.api);
    assert.equal((await s.api('GET', '/api/history')).body.stats.total, 1);

    const reset = await s.api('POST', '/api/reset');
    assert.equal(reset.status, 200);
    assert.deepEqual(reset.body, { ok: true });

    const st = await s.api('GET', '/api/state');
    assert.equal(st.body.tick, 0);
    assert.equal(st.body.queueSize, 0);
    assert.equal(st.body.completedCount, 0);
    assert.equal(st.body.stats.total, 0);
    assert.equal(st.body.running, false);
    assert.equal(st.body.stopReason, null);
    assert.deepEqual(st.body.events.map((e) => e.type), ['RESET']);

    const hist = await s.api('GET', '/api/history');
    assert.equal(hist.body.stats.total, 1, 'reset 后历史仍在');
    assert.equal(hist.body.records.length, 1);
    assert.equal(hist.body.runs.length, 1);
  } finally {
    await s.close();
  }
});

test('POST /api/history/clear：缺 confirm 400 CONFIRM_REQUIRED；confirm:true 后清空为 0', async () => {
  const s = await startServer();
  try {
    await s.api('POST', '/api/tasks', { tasks: [task('C-001', { r: 0, c: 0 }, { r: 0, c: 1 })] });
    await s.api('POST', '/api/run');
    await runToEnd(s.api);

    const noBody = await s.api('POST', '/api/history/clear');
    assert.equal(noBody.status, 400);
    assert.equal(noBody.body.reason, 'CONFIRM_REQUIRED');
    const falseConfirm = await s.api('POST', '/api/history/clear', { confirm: false });
    assert.equal(falseConfirm.status, 400);
    assert.equal(falseConfirm.body.reason, 'CONFIRM_REQUIRED');
    const wrongType = await s.api('POST', '/api/history/clear', { confirm: 'true' });
    assert.equal(wrongType.status, 400);
    assert.equal(wrongType.body.reason, 'CONFIRM_REQUIRED');
    assert.equal((await s.api('GET', '/api/history')).body.stats.total, 1, '缺确认时历史不动');

    const cleared = await s.api('POST', '/api/history/clear', { confirm: true });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.ok, true);
    assert.equal(cleared.body.cleared.runs, 1);
    assert.equal(cleared.body.cleared.records, 1);

    const hist = await s.api('GET', '/api/history');
    assert.equal(hist.body.stats.total, 0);
    assert.equal(hist.body.stats.avgMs, null);
    assert.deepEqual(hist.body.records, []);
    assert.deepEqual(hist.body.runs, []);
    assert.equal((await s.api('GET', '/api/history/records')).body.total, 0);
    assert.deepEqual((await s.api('GET', '/api/history/events')).body.events, []);
  } finally {
    await s.close();
  }
});

test('同一库文件关服务再起服务：历史仍在，会话统计与队列归零', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'warehouse-api-'));
  const dbPath = path.join(dir, 'data', 'runtime', 'warehouse.db');
  let s1;
  let s2;
  try {
    s1 = await startServer({ dbPath });
    assert.equal((await s1.api('GET', '/health')).body.db, 'ok');
    await s1.api('POST', '/api/tasks', { tasks: [task('P-001', { r: 0, c: 0 }, { r: 0, c: 2 })] });
    await s1.api('POST', '/api/run');
    await runToEnd(s1.api);
    const before = (await s1.api('GET', '/api/history')).body;
    assert.equal(before.stats.total, 1);
    assert.equal(before.records[0].taskId, 'P-001');
    await s1.close();
    s1 = null;

    s2 = await startServer({ dbPath });
    const st = await s2.api('GET', '/api/state');
    assert.equal(st.body.tick, 0, '运行态不持久化：tick 归零');
    assert.equal(st.body.queueSize, 0, '队列归零');
    assert.equal(st.body.stats.total, 0, '会话统计归零');
    assert.equal(st.body.state, 'IDLE');

    const after = (await s2.api('GET', '/api/history')).body;
    assert.deepEqual(after.stats, before.stats, '历史统计与重启前一致');
    assert.equal(after.records.length, 1);
    assert.equal(after.records[0].taskId, 'P-001');
    assert.equal(after.records[0].status, 'DONE');
    assert.equal(after.runs.length, 1);
    assert.equal(after.runs[0].stopReason, 'QUEUE_EMPTY');
    assert.equal((await s2.api('GET', '/health')).body.db, 'ok');
  } finally {
    if (s1) await s1.close();
    if (s2) await s2.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('自动调度 1 轮：/api/auto → ROUNDS_DONE，runs.mode=auto；中途 /api/stop 与 /api/interrupt', async () => {
  const s = await startServer();
  try {
    await s.api('POST', '/api/tasks', { tasks: [task('A-001', { r: 0, c: 0 }, { r: 0, c: 1 })] });
    const auto = await s.api('POST', '/api/auto', { rounds: 1 });
    assert.equal(auto.status, 200);
    assert.equal(auto.body.ok, true);
    assert.equal(auto.body.running, true);
    assert.deepEqual(auto.body.auto, { rounds: 1, round: 1 });
    await runToEnd(s.api);

    const st = await s.api('GET', '/api/state');
    assert.equal(st.body.stopReason, 'ROUNDS_DONE');
    const hist = (await s.api('GET', '/api/history')).body;
    assert.equal(hist.runs.length, 1);
    assert.equal(hist.runs[0].mode, 'auto');
    assert.equal(hist.runs[0].stopReason, 'ROUNDS_DONE');
    assert.equal(hist.runs[0].roundsDone, 1);
    assert.equal(hist.records.length, 1);
  } finally {
    await s.close();
  }

  // 中途中断 + 停止
  const s2 = await startServer();
  try {
    await s2.api('POST', '/api/tasks', { tasks: [task('I-001', { r: 0, c: 0 }, { r: 0, c: 11 }, 'high')] });
    await s2.api('POST', '/api/run');
    await s2.api('POST', '/api/step'); // 派发
    await s2.api('POST', '/api/step'); // 规划
    await s2.api('POST', '/api/step'); // 移动一步
    assert.equal((await s2.api('GET', '/api/state')).body.state, 'EXECUTING');

    const intr = await s2.api('POST', '/api/interrupt', { reason: 'E-STOP' });
    assert.equal(intr.status, 200);
    assert.equal(intr.body.ok, true);
    assert.deepEqual(intr.body.lastError, { taskId: 'I-001', code: 'INTERRUPTED', reason: 'E-STOP' });

    const st = (await s2.api('GET', '/api/state')).body;
    assert.equal(st.state, 'IDLE');
    assert.equal(st.lastError.code, 'INTERRUPTED');
    assert.equal(st.lastError.reason, 'E-STOP');
    assert.equal(st.running, true, '中断当前任务不自动停表');

    const stop = await s2.api('POST', '/api/stop');
    assert.equal(stop.status, 200);
    assert.equal(stop.body.stopReason, 'ABORTED');

    const hist = (await s2.api('GET', '/api/history')).body;
    assert.equal(hist.records.length, 1);
    assert.equal(hist.records[0].status, 'ABORTED');
    assert.equal(hist.records[0].reason, 'E-STOP');
    assert.equal(hist.runs[0].stopReason, 'ABORTED');
    assert.equal(hist.runs[0].abortedCount, 1);
  } finally {
    await s2.close();
  }
});
