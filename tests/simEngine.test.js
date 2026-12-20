// tests/simEngine.test.js — SimEngine（组合根）单测：批量录入 / 自动轮次 / 停止 / 重置 / 动态障碍 / 快照
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONFIG } from '../src/core/constants.js';
import { SimEngine } from '../src/core/simEngine.js';

const defaultMap = JSON.parse(readFileSync(new URL('../data/maps/default.json', import.meta.url), 'utf8'));
const sampleTasks = JSON.parse(readFileSync(new URL('../data/tasks/sample-tasks.json', import.meta.url), 'utf8'));

function makeEngine(extra = {}) {
  return new SimEngine({ config: CONFIG, mapObj: defaultMap, sampleTasks, ...extra });
}

function runUntilStopped(engine, maxTicks = 5000) {
  let ticks = 0;
  while (engine.isRunning() && ticks < maxTicks) {
    engine.tick();
    ticks += 1;
  }
  assert.ok(ticks < maxTicks, '应在 maxTicks 内自动停表');
  return ticks;
}

const task = (id, from, to, priority = 'normal') => ({ id, from, to, priority });

test('批量 12 条（含 2 重复）→ 队列 10 条；重复不重复派发；高优先级先出', () => {
  const engine = makeEngine();
  const result = engine.loadSampleTasks();
  assert.equal(result.ok, true);
  assert.equal(result.added.length, 10);
  assert.equal(result.duplicates.length, 2);
  assert.deepEqual(result.duplicates.map((d) => d.id).sort(), ['T-005', 'T-012']);
  assert.equal(result.rejected.length, 0);
  assert.equal(result.queueSize, 10);

  const snap = engine.getSnapshot();
  assert.equal(snap.queueSize, 10);
  const priorities = snap.queue.map((t) => t.priority);
  assert.deepEqual(
    { high: priorities.filter((p) => p === 'high').length, normal: priorities.filter((p) => p === 'normal').length, low: priorities.filter((p) => p === 'low').length },
    { high: 3, normal: 4, low: 3 },
  );

  engine.start();
  runUntilStopped(engine);

  const final = engine.getSnapshot();
  assert.equal(final.running, false);
  assert.equal(final.stopReason, 'QUEUE_EMPTY');
  assert.equal(final.completedCount, 10);
  assert.equal(final.failedCount, 0);
  assert.equal(final.stats.total, 10);
  assert.equal(final.stats.done, 10);

  const dispatched = final.events.filter((e) => e.type === 'DISPATCHED');
  // 事件只保留最近 kEventsKeep=50 条，这里用统计 + 记录核对不重复派发
  const records = engine.scheduler.records;
  assert.equal(records.length, 10);
  assert.equal(new Set(records.map((r) => r.taskId)).size, 10, '10 个任务各只完成一次');
  assert.ok(!records.some((r) => r.taskId === 'T-005' || r.taskId === 'T-012'), '重复任务不应被派发');
  assert.ok(dispatched.length <= 10);
});

test('重复录入不重复派发；重复但更高优先级则提升原任务', () => {
  const engine = makeEngine();
  const first = engine.enqueue(task('D-1', { r: 0, c: 0 }, { r: 0, c: 2 }, 'normal'));
  assert.deepEqual(first.added, ['D-1']);

  const dup = engine.enqueue(task('D-1-dup', { r: 0, c: 0 }, { r: 0, c: 2 }, 'normal'));
  assert.equal(dup.added.length, 0);
  assert.equal(dup.duplicates.length, 1);
  assert.equal(dup.duplicates[0].duplicateOf, 'D-1');
  assert.equal(dup.duplicates[0].upgraded, false);
  assert.equal(dup.queueSize, 1);

  const upgraded = engine.enqueue(task('D-1-high', { r: 0, c: 0 }, { r: 0, c: 2 }, 'high'));
  assert.equal(upgraded.duplicates[0].upgraded, true);
  assert.equal(engine.getSnapshot().queue[0].priority, 'high', '原任务优先级被提升');
  assert.equal(engine.getSnapshot().queueSize, 1);

  engine.enqueue(task('D-2', { r: 0, c: 0 }, { r: 0, c: 3 }, 'low'));
  engine.start();
  runUntilStopped(engine);

  const records = engine.scheduler.records;
  assert.deepEqual(records.map((r) => r.taskId), ['D-1', 'D-2']);
  const snap = engine.getSnapshot();
  assert.equal(snap.events.filter((e) => e.type === 'TASK_REJECTED').length >= 0, true);
  assert.equal(snap.stats.total, 2);
});

test('startAuto({rounds:3}) 跑满自动停 ROUNDS_DONE，每轮重装任务集，统计跨轮累计', () => {
  const engine = makeEngine();
  engine.enqueue([task('A-1', { r: 0, c: 0 }, { r: 0, c: 1 }, 'high'), task('A-2', { r: 0, c: 0 }, { r: 0, c: 2 }, 'normal')]);

  const started = engine.startAuto({ rounds: 3 });
  assert.equal(started.ok, true);
  assert.deepEqual(started.auto, { rounds: 3, round: 1 });
  assert.equal(engine.isRunning(), true);

  runUntilStopped(engine);

  const snap = engine.getSnapshot();
  assert.equal(snap.running, false);
  assert.equal(snap.stopReason, 'ROUNDS_DONE');
  assert.deepEqual(snap.auto, { active: false, round: 3, rounds: 3 });
  assert.equal(snap.stats.total, 6, '3 轮 × 2 条 = 6 条记录');
  assert.equal(snap.stats.done, 6);
  assert.equal(snap.completedCount, 6, 'completedCount 跨轮累计');
  assert.equal(snap.queueSize, 0);

  const allEvents = engine.events;
  assert.equal(allEvents.filter((e) => e.type === 'RUN_STARTED').length, 1);
  assert.equal(allEvents.filter((e) => e.type === 'RUN_STOPPED').length, 1);
  assert.equal(allEvents.filter((e) => e.type === 'AUTO_ROUND_START').length, 3);
  assert.equal(allEvents.filter((e) => e.type === 'AUTO_ROUND_END').length, 3);
  assert.equal(allEvents.filter((e) => e.type === 'AUTO_STOPPED').length, 1);
  assert.equal(allEvents.filter((e) => e.type === 'TASK_ENQUEUED').length, 2, '只有首轮入队发 TASK_ENQUEUED，重装靠 AUTO_ROUND_START');
  assert.equal(allEvents.filter((e) => e.type === 'DISPATCHED').length, 6, '每轮重装后都重新派发 2 条');
  const roundStarts = allEvents.filter((e) => e.type === 'AUTO_ROUND_START').map((e) => e.message);
  assert.deepEqual(roundStarts, ['自动调度第 1/3 轮开始', '自动调度第 2/3 轮开始', '自动调度第 3/3 轮开始']);
  assert.equal(engine.scheduler.records.length, 6);
  assert.deepEqual(engine.scheduler.records.map((r) => r.taskId), ['A-1', 'A-2', 'A-1', 'A-2', 'A-1', 'A-2']);
});

test('自动调度中途 stop() → ABORTED，当前任务记 ABORTED；未运行再 stop 被拒', () => {
  const engine = makeEngine();
  assert.deepEqual(engine.stop(), { ok: false, reason: 'NOT_RUNNING' });

  engine.enqueue([task('B-1', { r: 0, c: 0 }, { r: 0, c: 11 }, 'high'), task('B-2', { r: 0, c: 0 }, { r: 0, c: 9 }, 'normal')]);
  engine.startAuto({ rounds: 3 });
  engine.tick(); // 派发 B-1
  engine.tick(); // 规划
  engine.tick(); // 移动一步
  assert.equal(engine.getSnapshot().state, 'EXECUTING');

  const stopped = engine.stop();
  assert.deepEqual(stopped, { ok: true, stopReason: 'ABORTED' });
  const snap = engine.getSnapshot();
  assert.equal(snap.running, false);
  assert.equal(snap.stopReason, 'ABORTED');
  assert.equal(snap.auto.active, false);
  assert.equal(snap.lastError.code, 'INTERRUPTED');
  assert.equal(snap.lastError.reason, 'ABORTED');
  assert.equal(snap.state, 'IDLE');
  assert.equal(snap.stats.aborted, 1);
  assert.equal(snap.stats.done, 0);
  assert.equal(engine.scheduler.records.length, 1);
  assert.equal(engine.scheduler.records[0].status, 'ABORTED');
  assert.equal(engine.events.filter((e) => e.type === 'AUTO_STOPPED').length, 1);
  assert.equal(snap.queueSize, 1, '剩余任务留在队列里，不自动重试');
});

test('reset() 清空任务/记录/事件/障碍并计数清零；历史记录不残留', () => {
  const engine = makeEngine();
  engine.enqueue(task('R-1', { r: 0, c: 0 }, { r: 0, c: 2 }, 'high'));
  engine.addObstacle({ r: 3, c: 5 });
  engine.start();
  runUntilStopped(engine);
  assert.equal(engine.getSnapshot().stats.total, 1);
  assert.equal(engine.getSnapshot().obstacles.length, 1);

  engine.reset();
  const snap = engine.getSnapshot();
  assert.equal(snap.tick, 0);
  assert.equal(snap.running, false);
  assert.equal(snap.stopReason, null);
  assert.equal(snap.state, 'IDLE');
  assert.equal(snap.stateLabel, '待命');
  assert.equal(snap.currentTaskId, null);
  assert.deepEqual(snap.progress, { done: 0, total: 0 });
  assert.equal(snap.completedCount, 0);
  assert.equal(snap.failedCount, 0);
  assert.equal(snap.queueSize, 0);
  assert.equal(snap.carrier, null);
  assert.deepEqual(snap.path, []);
  assert.deepEqual(snap.obstacles, []);
  assert.equal(snap.lastError, null);
  assert.deepEqual(snap.auto, { active: false, round: 0, rounds: 0 });
  assert.equal(snap.stats.total, 0);
  assert.equal(snap.stats.avgMs, null);
  assert.deepEqual(snap.events.map((e) => e.type), ['RESET']);
  assert.equal(engine.scheduler.records.length, 0);

  // 重置后可重新使用
  engine.enqueue(task('R-2', { r: 0, c: 0 }, { r: 0, c: 1 }));
  engine.start();
  runUntilStopped(engine);
  assert.equal(engine.getSnapshot().stats.done, 1);
});

test('动态障碍：执行中加障碍触发 AVOIDING → REPLANNED → EXECUTING，绕行完成且不穿障', () => {
  const engine = makeEngine();
  engine.enqueue(task('O-1', { r: 0, c: 0 }, { r: 0, c: 11 }, 'high'));
  engine.start();
  engine.tick(); // 派发
  engine.tick(); // 规划
  assert.equal(engine.getSnapshot().state, 'EXECUTING');

  const added = engine.addObstacle({ r: 0, c: 1 });
  assert.equal(added.ok, true);
  assert.deepEqual(added.obstacles, [{ r: 0, c: 1 }]);

  engine.tick(); // 下一步被占 → AVOIDING
  let snap = engine.getSnapshot();
  assert.equal(snap.state, 'AVOIDING');
  assert.equal(snap.events.at(-1).type, 'YIELD_START');

  engine.tick(); // 重规划成功 → EXECUTING
  snap = engine.getSnapshot();
  assert.equal(snap.state, 'EXECUTING');
  const types = snap.events.map((e) => e.type);
  assert.ok(types.includes('REPLANNED'));
  assert.ok(types.includes('YIELD_END'));
  assert.equal(snap.progress.done, 1);
  assert.equal(snap.progress.total, 18);
  assert.ok(!snap.path.some((p) => p.r === 0 && p.c === 1), '新路径不经过障碍格');

  runUntilStopped(engine);
  snap = engine.getSnapshot();
  assert.equal(snap.stopReason, 'QUEUE_EMPTY');
  assert.equal(snap.completedCount, 1);
  const record = engine.scheduler.records[0];
  assert.equal(record.status, 'DONE');
  assert.equal(record.waitTicks, 2);
  assert.equal(record.pathPoints, 18);
  assert.deepEqual(snap.carrier, { r: 0, c: 11 });
});

test('障碍校验：站台/越界/小车所在格/非整数均 INVALID_CELL；可走格可加可删', () => {
  const engine = makeEngine();
  assert.deepEqual(engine.addObstacle({ r: 0, c: 0 }), { ok: false, reason: 'INVALID_CELL' }, 'S 站台');
  assert.deepEqual(engine.addObstacle({ r: 9, c: 11 }), { ok: false, reason: 'INVALID_CELL' }, 'G 站台');
  assert.deepEqual(engine.addObstacle({ r: -1, c: 0 }), { ok: false, reason: 'INVALID_CELL' });
  assert.deepEqual(engine.addObstacle({ r: 10, c: 0 }), { ok: false, reason: 'INVALID_CELL' });
  assert.deepEqual(engine.addObstacle({ r: 1, c: 1 }), { ok: false, reason: 'INVALID_CELL' }, '货架格不可走');
  assert.deepEqual(engine.addObstacle({ r: 0.5, c: 1 }), { ok: false, reason: 'INVALID_CELL' });
  assert.deepEqual(engine.addObstacle(null), { ok: false, reason: 'INVALID_CELL' });

  const ok = engine.addObstacle({ r: 3, c: 5 });
  assert.deepEqual(ok, { ok: true, obstacles: [{ r: 3, c: 5 }] });
  assert.equal(engine.addObstacle({ r: 3, c: 5 }).ok, true, '重复添加幂等');

  // 小车所在格不能当障碍
  engine.enqueue(task('C-1', { r: 0, c: 0 }, { r: 0, c: 11 }));
  engine.start();
  engine.tick();
  engine.tick();
  engine.tick(); // 移动到 (0,1)
  assert.deepEqual(engine.getSnapshot().carrier, { r: 0, c: 1 });
  assert.deepEqual(engine.addObstacle({ r: 0, c: 1 }), { ok: false, reason: 'INVALID_CELL' });

  assert.deepEqual(engine.removeObstacle({ r: 3, c: 5 }), { ok: true, obstacles: [] });
  assert.deepEqual(engine.removeObstacle({ r: 99, c: 0 }), { ok: false, reason: 'INVALID_CELL' });
  assert.deepEqual(engine.removeObstacle('x'), { ok: false, reason: 'INVALID_CELL' });
});

test('运行前置校验：空队列 start/auto 被拒、重复启动、轮数非法、算法非法、SAMPLE_MISSING', () => {
  const engine = makeEngine();
  assert.deepEqual(engine.start(), { ok: false, reason: 'QUEUE_EMPTY' });
  assert.deepEqual(engine.startAuto({ rounds: 3 }), { ok: false, reason: 'QUEUE_EMPTY' });

  for (const rounds of [0, 51, 1.5, '3', null, undefined, NaN]) {
    assert.deepEqual(engine.startAuto({ rounds }), { ok: false, reason: 'INVALID_ROUNDS' }, `rounds=${rounds}`);
  }
  assert.deepEqual(engine.setAlgorithm('dijkstra'), { ok: false, reason: 'INVALID_ALGORITHM' });
  assert.equal(engine.setAlgorithm('astar').ok, true);
  assert.equal(engine.getSnapshot().algorithm, 'astar');
  assert.equal(engine.setAlgorithm('bfs').ok, true);

  engine.enqueue(task('Q-1', { r: 0, c: 0 }, { r: 0, c: 1 }));
  assert.deepEqual(engine.startAuto({ rounds: 2, algorithm: 'dijkstra' }), { ok: false, reason: 'INVALID_ALGORITHM' });
  assert.equal(engine.start().ok, true);
  assert.deepEqual(engine.start(), { ok: false, reason: 'ALREADY_RUNNING' });
  assert.deepEqual(engine.startAuto({ rounds: 2 }), { ok: false, reason: 'ALREADY_RUNNING' });

  const noSample = new SimEngine({ config: CONFIG, mapObj: defaultMap });
  assert.deepEqual(noSample.loadSampleTasks(), { ok: false, reason: 'SAMPLE_MISSING' });
});

test('快照字段齐全（蓝图 §3.5），事件最多保留 kEventsKeep 条，单步中断与自动停表', () => {
  const engine = makeEngine();
  engine.enqueue(task('S-1', { r: 0, c: 0 }, { r: 0, c: 2 }, 'high'));

  // 未启动时手动 tick 也能单步推进
  engine.tick();
  assert.equal(engine.getSnapshot().state, 'PLANNING');
  assert.equal(engine.getSnapshot().running, false);

  engine.start();
  runUntilStopped(engine);
  const snap = engine.getSnapshot();
  assert.equal(snap.stopReason, 'QUEUE_EMPTY');
  assert.equal(snap.completedCount, 1);

  const expectedKeys = [
    'tick', 'running', 'stopReason', 'state', 'stateLabel', 'algorithm', 'currentTaskId',
    'progress', 'completedCount', 'failedCount', 'queueSize', 'carrier', 'path', 'map',
    'obstacles', 'lastError', 'auto', 'queue', 'events', 'stats',
  ];
  for (const key of expectedKeys) assert.ok(key in snap, `快照应包含字段 ${key}`);
  assert.equal(snap.stateLabel, '待命');
  assert.equal(snap.map.rows, 10);
  assert.equal(snap.map.cols, 12);
  assert.equal(snap.map.cells.length, 10);
  assert.deepEqual(snap.carrier, { r: 0, c: 2 });
  assert.deepEqual(snap.stats, {
    total: 1, done: 1, failed: 0, aborted: 0,
    totalTicks: 6, totalMs: 6000, avgMs: 6000, maxMs: 6000, minMs: 6000,
  });
  // 单条任务 1 步 + 停靠 2：tick1 派发、tick2 规划、tick3 移动到达、tick4-5 停靠、tick6 DONE、tick7 回 IDLE 停表
  assert.equal(snap.tick, 7);
  assert.ok(snap.events.length <= CONFIG.kEventsKeep);
  assert.deepEqual(snap.events.map((e) => e.type).slice(0, 3), ['TASK_ENQUEUED', 'DISPATCHED', 'RUN_STARTED']);
  assert.equal(snap.events.at(-1).type, 'RUN_STOPPED');
});
