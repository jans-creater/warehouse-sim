// tests/multistop.test.js — FR-E-02 多站点路线表单测
// 覆盖：任务校验与去重 / 分段规划拼接 / 到站停靠与顺序 / 行进中避让重规划 /
//       规划失败与重规划失败 / BFS 与 A* 一致 / 引擎快照 / 自动调度多轮 / HTTP 接口
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONFIG } from '../src/core/constants.js';
import { loadMap } from '../src/core/map.js';
import { TaskQueue, MAX_STOPS } from '../src/core/taskQueue.js';
import { createRouter } from '../src/core/router.js';
import { Carrier } from '../src/core/carrier.js';
import { Scheduler } from '../src/core/scheduler.js';
import { SimEngine } from '../src/core/simEngine.js';
import { createApp } from '../src/server.js';

const defaultMap = JSON.parse(readFileSync(new URL('../data/maps/default.json', import.meta.url), 'utf8'));
const sampleMulti = JSON.parse(readFileSync(new URL('../data/tasks/sample-multistop.json', import.meta.url), 'utf8'));
const P = (r, c) => ({ r, c });

function makeScheduler({ mapObj = defaultMap, config = CONFIG, obstacles = new Set() } = {}) {
  const map = loadMap(mapObj);
  const queue = new TaskQueue({ capacity: config.kQueueCapacity, rows: map.rows, cols: map.cols });
  const router = createRouter({ map, obstacles });
  const carrier = new Carrier(map);
  const events = [];
  const records = [];
  const scheduler = new Scheduler({
    queue,
    map,
    router,
    carrier,
    config,
    emit: (event) => events.push(event),
    onRecord: (record) => records.push(record),
  });
  return { map, queue, router, carrier, scheduler, events, records, obstacles };
}

const eventsOf = (events, type) => events.filter((e) => e.type === type);

/** 独立参考值：逐段调用 router.plan 后拼接，返回 { points, steps } */
function referenceRoute(map, segments) {
  const router = createRouter({ map });
  let points = 1;
  let steps = 0;
  for (const [a, b] of segments) {
    const res = router.plan(a, b);
    assert.equal(res.ok, true, `参考路径 ${JSON.stringify(a)}→${JSON.stringify(b)} 应可规划`);
    points += res.path.length - 1;
    steps += res.steps;
  }
  return { points, steps };
}

// ---------- 1. TaskQueue：录入、校验、去重 ----------

test('TaskQueue：合法 stops 原样保留且按顺序返回；缺省 stops 的任务结构不变', () => {
  const q = new TaskQueue({ capacity: 10, rows: 10, cols: 12 });
  const res = q.enqueue({
    id: 'M-001',
    from: P(0, 0),
    stops: [P(9, 0), P(0, 11)],
    to: P(9, 11),
    priority: 'high',
  });
  assert.equal(res.added, true);
  assert.deepEqual(res.task.stops, [P(9, 0), P(0, 11)]);
  assert.deepEqual(q.list()[0].stops, [P(9, 0), P(0, 11)], '出队/列表副本保留途经站顺序');

  q.enqueue({ id: 'T-001', from: P(0, 0), to: P(0, 11) });
  const plain = q.list().find((t) => t.id === 'T-001');
  assert.equal('stops' in plain, false, '不带途经站的任务不加 stops 字段，老结构不变');
  assert.deepEqual(Object.keys(plain).sort(), ['from', 'id', 'priority', 'to']);
});

test(`TaskQueue：非法 stops 一律 INVALID_TASK（非数组 / 超过 ${MAX_STOPS} 站 / 越界 / 连续重复 / 首站即起点 / 末站即终点）`, () => {
  const q = new TaskQueue({ capacity: 50, rows: 10, cols: 12 });
  const base = { id: 'X', from: P(0, 0), to: P(9, 11) };
  const bad = [
    { ...base, stops: 'x' },
    { ...base, stops: null },
    { ...base, stops: [P(9, 0), P(9, 0), P(0, 11), P(3, 3), P(6, 6)] }, // 5 站
    { ...base, stops: [P(10, 0)] },
    { ...base, stops: [P(0, 12)] },
    { ...base, stops: [P(-1, 0)] },
    { ...base, stops: [{ r: 1.5, c: 0 }] },
    { ...base, stops: [P(9, 0), P(9, 0)] }, // 连续重复
    { ...base, stops: [P(0, 0)] }, // 首站即起点
    { ...base, to: P(9, 11), stops: [P(9, 0), P(9, 11)] }, // 末站即终点
  ];
  for (const task of bad) {
    assert.deepEqual(q.enqueue(task), { added: false, reason: 'INVALID_TASK' }, JSON.stringify(task.stops));
  }
  assert.equal(q.size(), 0);
});

test('TaskQueue：同样的起终点、不同途经站不算重复；途经站也相同才算重复（可提优先级）', () => {
  const q = new TaskQueue({ capacity: 50, rows: 10, cols: 12 });
  const a = q.enqueue({ id: 'M-1', from: P(0, 0), to: P(9, 11), stops: [P(9, 0)], priority: 'normal' });
  const b = q.enqueue({ id: 'M-2', from: P(0, 0), to: P(9, 11), stops: [P(0, 11)], priority: 'normal' });
  const plain = q.enqueue({ id: 'T-1', from: P(0, 0), to: P(9, 11), priority: 'normal' });
  assert.equal(a.added, true);
  assert.equal(b.added, true, '不同途经站不判重');
  assert.equal(plain.added, true, '无途经站与带途经站不判重');
  assert.equal(q.size(), 3);

  const dup = q.enqueue({ id: 'M-3', from: P(0, 0), to: P(9, 11), stops: [P(9, 0)], priority: 'high' });
  assert.deepEqual(dup, { added: false, reason: 'DUPLICATE', duplicateOf: 'M-1', upgraded: true });
  assert.equal(q.list().find((t) => t.id === 'M-1').priority, 'high');
  assert.equal(q.size(), 3);
});

// ---------- 2. Scheduler：分段规划与顺序执行 ----------

test('多站点（2 站）：按 from → 站1 → 站2 → to 顺序到达；每站停靠后继续，路径点数=各段最短之和', () => {
  const { map, queue, scheduler, events, records } = makeScheduler();
  queue.enqueue({
    id: 'M-001',
    from: P(0, 0),
    stops: [P(9, 0), P(0, 11)],
    to: P(9, 11),
    priority: 'high',
  });

  const ref = referenceRoute(map, [
    [P(0, 0), P(9, 0)],
    [P(9, 0), P(0, 11)],
    [P(0, 11), P(9, 11)],
  ]);
  assert.deepEqual(ref, { points: 39, steps: 38 });

  const arrivedAt = []; // 每次 STOP_ARRIVED 时小车的实际位置
  for (let i = 0; i < 60; i += 1) {
    const before = events.length;
    const state = scheduler.tick();
    const fresh = events.slice(before);
    if (fresh.some((e) => e.type === 'STOP_ARRIVED')) {
      assert.equal(state.state, 'EXECUTING');
      arrivedAt.push(scheduler.carrier.reportState().pos);
    }
    if (state.state === 'IDLE' && i > 2) break;
  }

  // 到达顺序严格是 站1 → 站2
  assert.deepEqual(arrivedAt, [P(9, 0), P(0, 11)]);

  // 事件序列
  const stops = eventsOf(events, 'STOP_ARRIVED');
  assert.equal(stops.length, 2);
  assert.match(stops[0].message, /到达途经站 1\/2：\(9,0\)/);
  assert.match(stops[1].message, /到达途经站 2\/2：\(0,11\)/);
  assert.equal(stops[0].tick, 11, '第 1 段 9 步：tick1 派发、tick2 规划、tick3~11 移动');
  assert.equal(stops[1].tick, 33, '停靠 2 tick + 第 2 段 20 步：11 + 2 + 20 = 33');
  assert.equal(eventsOf(events, 'DWELL').length, 3, '两个途经站 + 终点各停靠一次');
  assert.equal(eventsOf(events, 'STOP_DEPARTED').length, 2);
  assert.equal(eventsOf(events, 'MOVED').length, ref.steps, 'MOVED 事件数 = 总步数');
  assert.equal(eventsOf(events, 'PLAN_OK').length, 1, '多站点一次规划完成（内部按段拼接）');
  assert.match(eventsOf(events, 'PLAN_OK')[0].message, /规划成功：38 步 \/ 39 个路径点（bfs，途经 2 站）/);
  assert.equal(eventsOf(events, 'TASK_DONE').length, 1);

  // 终态记录
  assert.equal(records.length, 1);
  assert.deepEqual(records[0], {
    taskId: 'M-001',
    status: 'DONE',
    ticks: 46, // 2 + 38 步 + 3 次停靠 × 2 tick
    pathPoints: ref.points,
    waitTicks: 0,
    reason: null,
    stopsTotal: 2,
    stopsVisited: 2,
  });
  assert.equal(scheduler.getState().completedCount, 1);
  assert.deepEqual(scheduler.getState().stops, { total: 0, visited: 0 }, '回到 IDLE 后清空站点进度');
});

test('多站点（3 站 / 4 站，含 kMaxStops）：顺序完整、步数与逐段参考值一致；kDwellTicks=0 到站即走', () => {
  const cases = [
    { stops: [P(3, 3), P(6, 6), P(9, 11)], to: P(0, 11) },
    { stops: [P(0, 9), P(3, 6), P(6, 3), P(9, 0)], to: P(9, 11) },
  ];
  for (const { stops, to } of cases) {
    const { map, queue, scheduler, events, records } = makeScheduler({ config: { ...CONFIG, kDwellTicks: 0 } });
    queue.enqueue({ id: 'M-X', from: P(0, 0), stops, to });

    const segs = [];
    let prev = P(0, 0);
    for (const stop of [...stops, to]) {
      segs.push([prev, stop]);
      prev = stop;
    }
    const ref = referenceRoute(map, segs);

    for (let i = 0; i < 200; i += 1) {
      const state = scheduler.tick();
      if (state.state === 'IDLE' && i > 2) break;
    }

    assert.equal(records[0].status, 'DONE');
    assert.equal(records[0].pathPoints, ref.points, `${stops.length} 站路径点数`);
    assert.equal(records[0].stopsVisited, stops.length);
    assert.equal(records[0].ticks, 2 + ref.steps, 'kDwellTicks=0：派发 1 + 规划 1 + 步数');
    assert.equal(eventsOf(events, 'STOP_ARRIVED').length, stops.length);
    assert.equal(eventsOf(events, 'DWELL').length, 0, 'kDwellTicks=0 不停靠');
    assert.equal(eventsOf(events, 'STOP_DEPARTED').length, 0);
    // 逐个站核对到达坐标顺序
    const arrived = eventsOf(events, 'STOP_ARRIVED').map((e) => e.message.match(/：\((\d+),(\d+)\)$/).slice(1, 3).map(Number));
    assert.deepEqual(arrived, stops.map((p) => [p.r, p.c]));
  }
});

test('BFS 与 A* 的多站点路线：步数、路径点数、到达站顺序完全一致', () => {
  const stops = [P(9, 0), P(0, 11)];
  const results = [];
  for (const algorithm of ['bfs', 'astar']) {
    const { queue, scheduler, records } = makeScheduler();
    queue.enqueue({ id: 'M-CMP', from: P(0, 0), stops, to: P(9, 11) });
    scheduler.setAlgorithm(algorithm);
    for (let i = 0; i < 80; i += 1) {
      if (scheduler.tick().state === 'IDLE' && i > 2) break;
    }
    results.push(records[0]);
  }
  assert.deepEqual(results[0], results[1], '同图同任务同途经顺序下两种算法结果一致');
  assert.equal(results[0].status, 'DONE');
});

// ---------- 3. 行进中动态障碍：避让重规划仍按剩余站序 ----------

test('多站点行进中加障碍：到达站1后避让 → 重规划按剩余路点继续 → 不踩障碍、站序不变、终态 DONE', () => {
  const { queue, scheduler, events, records, obstacles } = makeScheduler();
  queue.enqueue({ id: 'M-OBS', from: P(0, 0), stops: [P(0, 5)], to: P(0, 11) });
  const blockedCell = P(0, 7);
  let added = false;

  const positions = [];
  for (let i = 0; i < 120; i += 1) {
    const state = scheduler.tick();
    positions.push(scheduler.carrier.reportState().pos);
    const arrivedStop = eventsOf(events, 'STOP_ARRIVED').length === 1;
    const departedStop = eventsOf(events, 'STOP_DEPARTED').length === 1;
    if (!added && arrivedStop && departedStop) {
      // 站 1 停靠结束、正朝终点走的时候，在第二段必经之路上放障碍
      obstacles.add('0,7');
      added = true;
    }
    if (state.state === 'IDLE' && i > 2) break;
  }

  assert.equal(added, true, '障碍已在行进中注入');
  assert.equal(records[0].status, 'DONE');
  assert.equal(records[0].stopsVisited, 1);
  assert.equal(records[0].reason, null);
  assert.equal(eventsOf(events, 'STOP_ARRIVED').length, 1);
  assert.match(eventsOf(events, 'STOP_ARRIVED')[0].message, /\(0,5\)/);
  assert.equal(eventsOf(events, 'YIELD_START').length, 1);
  assert.equal(eventsOf(events, 'REPLANNED').length, 1);
  assert.equal(eventsOf(events, 'YIELD_END').length, 1);
  assert.equal(eventsOf(events, 'YIELD_START')[0].message, '下一步 (0,7) 被占用，进入避让');
  assert.ok(records[0].waitTicks >= 1);
  assert.equal(records[0].pathPoints, 12, '重规划后从 (0,6) 绕行到 (0,11)：11 步 / 12 点（直线只要 6 步）');
  assert.ok(
    positions.every((p) => !(p && p.r === blockedCell.r && p.c === blockedCell.c)),
    '小车全程不得进入障碍格',
  );
});

test('多站点行进中加障碍（尚未到达任何站时）：从当前位置经剩余全部站点重新分段，顺序不丢', () => {
  const { queue, scheduler, events, records, obstacles } = makeScheduler();
  queue.enqueue({ id: 'M-OBS2', from: P(0, 0), stops: [P(9, 0), P(0, 11)], to: P(9, 11) });

  // 第 1 段沿 (0,0)→(9,0) 走，走到 (3,0) 时在 (5,0) 放障碍
  const blockedCell = P(5, 0);
  let injected = false;
  const arrived = [];
  for (let i = 0; i < 160; i += 1) {
    const before = events.length;
    const state = scheduler.tick();
    const fresh = events.slice(before);
    if (fresh.some((e) => e.type === 'STOP_ARRIVED')) arrived.push(scheduler.carrier.reportState().pos);
    const pos = scheduler.carrier.reportState().pos;
    if (!injected && pos && pos.r === 3 && pos.c === 0) {
      obstacles.add('5,0');
      injected = true;
    }
    if (state.state === 'IDLE' && i > 2) break;
  }

  assert.equal(injected, true);
  assert.equal(records[0].status, 'DONE');
  assert.deepEqual(arrived, [P(9, 0), P(0, 11)], '重规划后仍按 站1 → 站2 顺序到达');
  assert.equal(records[0].stopsVisited, 2);
  assert.equal(eventsOf(events, 'STOP_ARRIVED').length, 2);
  assert.equal(eventsOf(events, 'REPLANNED').length, 1);
  assert.ok(records[0].waitTicks >= 1);
});

test('规划失败：途经站不可达 → FAILED / NO_PATH，记录带 stopsTotal 与 stopsVisited=0', () => {
  const { queue, scheduler, events, records } = makeScheduler({ mapObj: { rows: 1, cols: 5, cells: ['S#.G.'] } });
  queue.enqueue({ id: 'M-FAIL', from: P(0, 0), stops: [P(0, 2)], to: P(0, 4) });

  const s1 = scheduler.tick();
  assert.equal(s1.state, 'PLANNING');
  const s2 = scheduler.tick();
  assert.equal(s2.state, 'IDLE', '规划失败回 IDLE');
  assert.equal(s2.lastError.code, 'NO_PATH');
  assert.equal(eventsOf(events, 'PLAN_FAILED').length, 1);
  assert.deepEqual(records[0], {
    taskId: 'M-FAIL',
    status: 'FAILED',
    ticks: 2,
    pathPoints: 0,
    waitTicks: 0,
    reason: 'NO_PATH',
    stopsTotal: 1,
    stopsVisited: 0,
  });
});

test('同队列连续两条多站点任务：互不干扰，站点状态逐条重置', () => {
  const { queue, scheduler, records, events } = makeScheduler();
  queue.enqueue({ id: 'M-A', from: P(0, 0), stops: [P(0, 5)], to: P(0, 11) });
  queue.enqueue({ id: 'M-B', from: P(0, 0), stops: [P(0, 5), P(0, 8)], to: P(0, 11) });

  for (let i = 0; i < 120; i += 1) {
    const state = scheduler.tick();
    if (state.state === 'IDLE' && queue.isEmpty() && i > 2) break;
  }
  assert.deepEqual(
    records.map((r) => [r.taskId, r.status, r.stopsTotal, r.stopsVisited]),
    [
      ['M-A', 'DONE', 1, 1],
      ['M-B', 'DONE', 2, 2],
    ],
  );
  assert.equal(eventsOf(events, 'STOP_ARRIVED').length, 3, '1 站 + 2 站');
  assert.equal(eventsOf(events, 'TASK_DONE').length, 2);
});

test('引擎 · 途经站被障碍占用 → FAILED / BLOCKED_GOAL（真实 addObstacle 路径）', () => {
  const engine = new SimEngine({ mapObj: defaultMap });
  const added = engine.addObstacle({ r: 0, c: 5 });
  assert.equal(added.ok, true);
  engine.enqueue({ id: 'M-BLK', from: P(0, 0), stops: [P(0, 5)], to: P(0, 11) });
  for (let i = 0; i < 10; i += 1) engine.tick();
  assert.equal(engine.scheduler.records.length, 1);
  assert.equal(engine.scheduler.records[0].status, 'FAILED');
  assert.equal(engine.scheduler.records[0].reason, 'BLOCKED_GOAL');
  assert.equal(engine.scheduler.records[0].stopsVisited, 0);
  assert.equal(engine.getSnapshot().stats.failed, 1);
});

// ---------- 4. 引擎：快照、自动调度多轮、重置 ----------

test('SimEngine：队列快照带 stops、运行中 stops 进度可见、完成后记录 stopsVisited', () => {
  const engine = new SimEngine({ mapObj: defaultMap });
  const res = engine.enqueue({ id: 'M-ENG', from: P(0, 0), stops: [P(9, 0), P(0, 11)], to: P(9, 11) });
  assert.deepEqual(res.added, ['M-ENG']);

  let snap = engine.getSnapshot();
  assert.deepEqual(snap.queue[0].stops, [P(9, 0), P(0, 11)]);
  assert.deepEqual(snap.stops, { total: 0, visited: 0 }, '未派发时站点进度为 0/0');

  assert.equal(engine.start().ok, true);
  const seen = [];
  for (let i = 0; i < 100 && engine.isRunning(); i += 1) {
    engine.tick();
    snap = engine.getSnapshot();
    if (snap.currentTaskId === 'M-ENG') seen.push(snap.stops.visited);
  }
  assert.ok(seen.includes(1), '到达第 1 站后快照 visited=1');
  assert.equal(seen[seen.length - 1], 2, '到达终点前 visited=2');

  snap = engine.getSnapshot();
  assert.equal(snap.running, false);
  assert.equal(snap.stopReason, 'QUEUE_EMPTY');
  assert.equal(snap.stats.total, 1);
  assert.equal(snap.stats.done, 1);
  assert.equal(snap.stats.totalTicks, 46);
  const terminal = engine.scheduler.records[0];
  assert.equal(terminal.status, 'DONE');
  assert.equal(terminal.stopsTotal, 2);
  assert.equal(terminal.stopsVisited, 2);
});

test('SimEngine 自动调度：带途经站的任务跑 2 轮，每轮都按站序完成（快照重装不丢 stops）', () => {
  const engine = new SimEngine({ mapObj: defaultMap });
  engine.enqueue({ id: 'A-M1', from: P(0, 0), stops: [P(9, 0)], to: P(9, 11) });
  engine.enqueue({ id: 'A-M2', from: P(9, 0), stops: [P(0, 11)], to: P(0, 0) });

  const started = engine.startAuto({ rounds: 2, algorithm: 'astar' });
  assert.equal(started.ok, true);
  let guard = 0;
  while (engine.isRunning() && guard < 400) {
    engine.tick();
    guard += 1;
  }
  assert.equal(engine.isRunning(), false);
  const records = engine.scheduler.records;
  assert.equal(records.length, 4, '2 任务 × 2 轮');
  for (const record of records) {
    assert.equal(record.status, 'DONE');
    assert.equal(record.stopsVisited, 1);
    assert.equal(record.stopsTotal, 1);
  }
  assert.deepEqual(records.map((r) => r.taskId), ['A-M1', 'A-M2', 'A-M1', 'A-M2']);
});

test('SimEngine reset：清空队列后 stops 进度归零，再录入同 id 多站点任务可重新入队', () => {
  const engine = new SimEngine({ mapObj: defaultMap });
  engine.enqueue({ id: 'R-M1', from: P(0, 0), stops: [P(0, 5)], to: P(0, 11) });
  engine.tick();
  engine.reset();
  assert.deepEqual(engine.getSnapshot().stops, { total: 0, visited: 0 });
  assert.equal(engine.getSnapshot().queueSize, 0);
  const again = engine.enqueue({ id: 'R-M1', from: P(0, 0), stops: [P(0, 5)], to: P(0, 11) });
  assert.deepEqual(again.added, ['R-M1']);
  assert.equal(engine.getSnapshot().stops.visited, 0);
});

// ---------- 5. HTTP 接口 + 示例任务文件 ----------

test('POST /api/tasks：带 stops 的任务被受理，/api/state 的队列与 stops 进度字段可见；非法 stops 计入 rejected=INVALID_TASK', async () => {
  const app = createApp({ dbPath: ':memory:', sampleTasks: sampleMulti });
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const post = async (urlPath, body) => {
      const res = await fetch(base + urlPath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    const get = async (urlPath) => (await fetch(base + urlPath)).json();

    const bad = await post('/api/tasks', { id: 'BAD-1', from: P(0, 0), stops: [P(0, 0)], to: P(9, 11) });
    assert.equal(bad.status, 200);
    assert.deepEqual(bad.body.rejected, [{ index: 0, reason: 'INVALID_TASK' }]);
    assert.deepEqual(bad.body.added, []);

    const sample = await post('/api/tasks/load-sample', {});
    assert.equal(sample.body.ok, true);
    assert.equal(sample.body.added.length, sampleMulti.length);
    assert.equal(sample.body.rejected.length, 0);

    const state = await get('/api/state');
    assert.deepEqual(state.stops, { total: 0, visited: 0 });
    const first = state.queue.find((t) => t.id === 'M-001');
    assert.deepEqual(first.stops, [P(9, 0), P(0, 11)], '/api/state 队列快照保留途经站');

    // 跑到停表
    await post('/api/run', {});
    let guard = 0;
    while (guard < 3000) {
      const s = await get('/api/state');
      if (!s.running && s.state === 'IDLE' && s.queueSize === 0 && s.currentTaskId === null) break;
      await post('/api/step', {});
      guard += 1;
    }
    const done = await get('/api/state');
    assert.equal(done.running, false);
    assert.equal(done.completedCount, sampleMulti.length);
    assert.equal(done.failedCount, 0);
    const history = await get('/api/history');
    assert.equal(history.stats.total, sampleMulti.length);
    assert.equal(history.stats.done, sampleMulti.length);
    assert.ok(history.records.every((r) => r.status === 'DONE'));

    // 看板「载入多站点」按钮：load-sample 带 { sample: 'multistop' } 再载入同一批多站点示例
    const multi = await post('/api/tasks/load-sample', { sample: 'multistop' });
    assert.equal(multi.status, 200);
    assert.equal(multi.body.ok, true);
    assert.equal(multi.body.sample, 'multistop');
    assert.equal(multi.body.added.length, sampleMulti.length);
    assert.equal(multi.body.rejected.length, 0);
    const queued = await get('/api/state');
    assert.equal(queued.queueSize, sampleMulti.length);
    assert.deepEqual(queued.queue.find((t) => t.id === 'M-001').stops, [P(9, 0), P(0, 11)]);

    // sample 取值非法 → 400 INVALID_SAMPLE，不改队列
    const badSample = await post('/api/tasks/load-sample', { sample: 'nope' });
    assert.equal(badSample.status, 400);
    assert.equal(badSample.body.reason, 'INVALID_SAMPLE');
    assert.equal((await get('/api/state')).queueSize, sampleMulti.length);

    // 再点一次「载入多站点」= 取消：{ sample: 'multistop', cancel: true } 移除未派发的多站点任务
    const cancel = await post('/api/tasks/load-sample', { sample: 'multistop', cancel: true });
    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.canceled, true);
    assert.equal(cancel.body.removed.length, sampleMulti.length);
    assert.equal(cancel.body.queueSize, 0);
    const afterCancel = await get('/api/state');
    assert.equal(afterCancel.queueSize, 0);
    // 重复取消幂等：移除 0 条，不报错
    const cancelAgain = await post('/api/tasks/load-sample', { sample: 'multistop', cancel: true });
    assert.equal(cancelAgain.status, 200);
    assert.equal(cancelAgain.body.removed.length, 0);
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    app.locals.close();
  }
});

test('示例多站点任务文件：任务数 ≥3、每条都有 1~4 个途经站且互不连续重复、彼此不重复', () => {
  assert.ok(sampleMulti.length >= 3);
  const keys = new Set();
  for (const task of sampleMulti) {
    assert.ok(Array.isArray(task.stops) && task.stops.length >= 1 && task.stops.length <= MAX_STOPS, task.id);
    const waypoints = [task.from, ...task.stops, task.to];
    for (let i = 1; i < waypoints.length; i += 1) {
      assert.ok(
        !(waypoints[i].r === waypoints[i - 1].r && waypoints[i].c === waypoints[i - 1].c),
        `${task.id} 相邻路点不能相同`,
      );
    }
    const key = `${task.from.r},${task.from.c}->${task.to.r},${task.to.c}|${task.stops.map((p) => `${p.r},${p.c}`).join(';')}`;
    assert.equal(keys.has(key), false, `${task.id} 不应与其它示例任务重复`);
    keys.add(key);
  }
  // 用示例文件直接跑一遍引擎：全部 DONE
  const engine = new SimEngine({ mapObj: defaultMap, tasks: sampleMulti });
  assert.equal(engine.start().ok, true);
  let guard = 0;
  while (engine.isRunning() && guard < 1000) {
    engine.tick();
    guard += 1;
  }
  const records = engine.scheduler.records;
  assert.equal(records.length, sampleMulti.length);
  for (const record of records) {
    assert.equal(record.status, 'DONE', `${record.taskId} 应完成`);
    assert.equal(record.stopsVisited, record.stopsTotal);
  }
});

