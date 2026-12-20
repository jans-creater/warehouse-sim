// tests/scheduler.test.js — 状态机（FR-B-03）单测：正常流转 / 停靠 / 规划失败 / 中断 / 避让 / 重规划失败 / 连续任务
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONFIG } from '../src/core/constants.js';
import { loadMap } from '../src/core/map.js';
import { TaskQueue } from '../src/core/taskQueue.js';
import { createRouter } from '../src/core/router.js';
import { Carrier } from '../src/core/carrier.js';
import { Scheduler, STATE_LABELS } from '../src/core/scheduler.js';

const defaultMap = JSON.parse(readFileSync(new URL('../data/maps/default.json', import.meta.url), 'utf8'));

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

const task = (id, from, to, priority = 'normal') => ({ id, from, to, priority });
const statesOf = (events, type) => events.filter((e) => e.type === type);

test('正常跑完：状态序列 IDLE→PLANNING→EXECUTING→DONE→IDLE，进度单调到 total/total', () => {
  const { queue, scheduler, events, records } = makeScheduler();
  queue.enqueue(task('T-001', { r: 0, c: 0 }, { r: 0, c: 11 }, 'high'));

  const states = [];
  const progress = [];
  for (let i = 0; i < 16; i += 1) {
    const s = scheduler.tick();
    states.push(s.state);
    progress.push(`${s.progress.done}/${s.progress.total}`);
  }

  // 1 派发(PLANNING) → 2 规划(EXECUTING 1/12) → 3..13 移动(2..12/12) → 14 停靠 → 15 DONE → 16 IDLE
  assert.deepEqual(states, [
    'PLANNING',
    ...Array(13).fill('EXECUTING'),
    'DONE',
    'IDLE',
  ]);
  assert.equal(states[0], 'PLANNING');
  assert.equal(states[13], 'EXECUTING'); // 停靠中仍显示执行中
  assert.equal(states[14], 'DONE');
  assert.equal(states[15], 'IDLE');

  // 进度单调不减，到终点时 done === total（只看到 DONE 为止；回 IDLE 后清空为 0/0 属预期）
  const nums = progress.slice(1, 15).map((p) => p.split('/').map(Number));
  for (let i = 1; i < nums.length; i += 1) {
    assert.ok(nums[i][0] >= nums[i - 1][0], `进度不应回退：${progress[i]} → ${progress[i + 1]}`);
  }
  assert.equal(progress[1], '1/12');
  assert.equal(progress[12], '12/12');

  // 事件顺序与记录
  const types = events.map((e) => e.type);
  assert.deepEqual(types.filter((t) => t !== 'MOVED'), ['DISPATCHED', 'PLAN_OK', 'DWELL', 'TASK_DONE']);
  assert.equal(statesOf(events, 'MOVED').length, 11, '11 步移动 = 11 条 MOVED');
  assert.equal(scheduler.getState().completedCount, 1);
  assert.equal(records.length, 1);
  assert.deepEqual(records[0], { taskId: 'T-001', status: 'DONE', ticks: 15, pathPoints: 12, waitTicks: 0, reason: null });
  assert.equal(scheduler.getState().currentTaskId, null, '回到 IDLE 后清空当前任务显示');
  assert.equal(STATE_LABELS.DONE, '完成');
});

test('到站停靠：kDwellTicks=2 时 DWELL 与 TASK_DONE 相隔 2 tick；kDwellTicks=0 时到达即 DONE', () => {
  // 默认 kDwellTicks = 2
  const a = makeScheduler();
  a.queue.enqueue(task('T-001', { r: 0, c: 0 }, { r: 0, c: 11 }));
  for (let i = 0; i < 16; i += 1) a.scheduler.tick();
  const dwell = statesOf(a.events, 'DWELL')[0];
  const done = statesOf(a.events, 'TASK_DONE')[0];
  assert.equal(dwell.tick, 13, '第 13 tick 到达终点开始停靠');
  assert.equal(done.tick, 15, '停靠 2 tick 后第 15 tick 才 DONE');
  assert.equal(done.tick - dwell.tick, 2);
  assert.equal(statesOf(a.events, 'DWELL').length, 1, 'DWELL 事件只在开始时发一次');

  // kDwellTicks = 0：到达当 tick 直接 DONE
  const b = makeScheduler({ config: { ...CONFIG, kDwellTicks: 0 } });
  b.queue.enqueue(task('T-001', { r: 0, c: 0 }, { r: 0, c: 11 }));
  for (let i = 0; i < 13; i += 1) b.scheduler.tick();
  assert.equal(b.scheduler.getState().state, 'DONE');
  assert.equal(statesOf(b.events, 'DWELL').length, 0);
  assert.equal(statesOf(b.events, 'TASK_DONE')[0].tick, 13);
  assert.equal(b.records[0].ticks, 13);
});

test('kDwellTicks=3：停靠 3 tick 才 DONE（ticks 含停靠）', () => {
  const { queue, scheduler, events, records } = makeScheduler({ config: { ...CONFIG, kDwellTicks: 3 } });
  queue.enqueue(task('T-001', { r: 0, c: 0 }, { r: 0, c: 2 })); // 2 步 / 3 点
  for (let i = 0; i < 20; i += 1) scheduler.tick();
  const dwell = statesOf(events, 'DWELL')[0];
  const done = statesOf(events, 'TASK_DONE')[0];
  assert.equal(dwell.tick, 4, 'tick1 派发、tick2 规划、tick3 移动、tick4 到达开始停靠');
  assert.equal(done.tick, 7);
  assert.equal(records[0].ticks, 7, 'ticks = 7 - 1 + 1');
  assert.equal(records[0].pathPoints, 3);
});

test('规划失败：回 IDLE、lastError.code=NO_PATH、记 FAILED 记录、failedCount++', () => {
  const { queue, scheduler, events, records } = makeScheduler({ mapObj: { rows: 1, cols: 3, cells: ['S#G'] } });
  queue.enqueue(task('X-1', { r: 0, c: 0 }, { r: 0, c: 2 }));

  const s1 = scheduler.tick();
  assert.equal(s1.state, 'PLANNING');
  const s2 = scheduler.tick();
  assert.equal(s2.state, 'IDLE');
  assert.deepEqual(s2.lastError, { taskId: 'X-1', code: 'NO_PATH' });
  assert.equal(s2.failedCount, 1);
  assert.equal(s2.completedCount, 0);
  assert.equal(s2.currentTaskId, null);

  assert.deepEqual(records, [{ taskId: 'X-1', status: 'FAILED', ticks: 2, pathPoints: 0, waitTicks: 0, reason: 'NO_PATH' }]);
  assert.deepEqual(events.map((e) => e.type), ['DISPATCHED', 'PLAN_FAILED']);
  assert.equal(statesOf(events, 'PLAN_FAILED')[0].tick, 2);
});

test('执行中 interrupt：回 IDLE、记原因、写 ABORTED、位置保留；无任务时返回 NOT_RUNNING', () => {
  const { queue, scheduler, carrier, events, records } = makeScheduler();
  assert.deepEqual(scheduler.interrupt('X'), { ok: false, reason: 'NOT_RUNNING' }, '空队列无任务时中断被拒');

  queue.enqueue(task('T-001', { r: 0, c: 0 }, { r: 0, c: 11 }, 'high'));
  scheduler.tick(); // 派发
  scheduler.tick(); // 规划
  scheduler.tick(); // 移动到 (0,1)
  scheduler.tick(); // 移动到 (0,2)
  assert.equal(scheduler.getState().state, 'EXECUTING');
  assert.equal(scheduler.getState().progress.done, 3);

  const res = scheduler.interrupt('E-STOP');
  assert.equal(res.ok, true);
  assert.deepEqual(res.lastError, { taskId: 'T-001', code: 'INTERRUPTED', reason: 'E-STOP' });

  const s = scheduler.getState();
  assert.equal(s.state, 'IDLE');
  assert.equal(s.lastError.code, 'INTERRUPTED');
  assert.equal(s.lastError.reason, 'E-STOP');
  assert.equal(s.abortedCount, 1);
  assert.equal(s.completedCount, 0);
  assert.equal(s.currentTaskId, null);
  assert.equal(carrier.reportState().pos.r, 0, '位置保留在 (0,2)');
  assert.equal(carrier.reportState().pos.c, 2);
  assert.equal(carrier.reportState().total, 0, '路径已清空');

  assert.deepEqual(records, [{ taskId: 'T-001', status: 'ABORTED', ticks: 4, pathPoints: 12, waitTicks: 0, reason: 'E-STOP' }]);
  assert.equal(statesOf(events, 'INTERRUPTED').length, 1);
  assert.equal(scheduler.interrupt('AGAIN').ok, false, '已回 IDLE，再次中断被拒');
});

test('避让：下一步被临时占用 → AVOIDING → 障碍空出后重规划回 EXECUTING 并完成', () => {
  const { queue, scheduler, carrier, events, records, obstacles } = makeScheduler();
  queue.enqueue(task('T-001', { r: 0, c: 0 }, { r: 0, c: 11 }));
  scheduler.tick(); // 派发
  scheduler.tick(); // 规划（此时无障碍，12 点）
  assert.equal(scheduler.getState().state, 'EXECUTING');

  obstacles.add('0,1'); // 执行中，下一步 (0,1) 被临时占用
  const s3 = scheduler.tick();
  assert.equal(s3.state, 'AVOIDING');
  assert.equal(statesOf(events, 'YIELD_START').length, 1);
  assert.equal(s3.progress.done, 1, '被挡时没有移动');

  obstacles.delete('0,1'); // 障碍空出
  const s4 = scheduler.tick();
  assert.equal(s4.state, 'EXECUTING');
  assert.equal(s4.progress.done, 1, '重规划后从 1 起算');
  assert.equal(s4.progress.total, 12, '绕开后恢复原路径');
  assert.equal(s4.waitTicks, 2);
  const tail = events.slice(-2).map((e) => e.type);
  assert.deepEqual(tail, ['REPLANNED', 'YIELD_END']);

  // 继续跑完
  for (let i = 0; i < 30 && records.length === 0; i += 1) scheduler.tick();
  assert.equal(records.length, 1);
  assert.equal(records[0].status, 'DONE');
  assert.equal(records[0].waitTicks, 2);
  assert.equal(records[0].pathPoints, 12);
  assert.deepEqual(carrier.reportState().pos, { r: 0, c: 11 });
});

test('避让后重规划绕行：障碍一直在 → 路径变长且不穿障，最终仍完成', () => {
  const { queue, scheduler, events, records, obstacles, map } = makeScheduler();
  queue.enqueue(task('T-001', { r: 0, c: 0 }, { r: 0, c: 11 }));
  scheduler.tick();
  scheduler.tick();
  obstacles.add('0,1'); // 永久障碍（本轮不移除）

  assert.equal(scheduler.tick().state, 'AVOIDING');
  const s4 = scheduler.tick();
  assert.equal(s4.state, 'EXECUTING');
  assert.equal(s4.progress.total, 18, '绕第 3 行主通道：3 下 + 11 右 + 3 上 = 17 步 / 18 点');
  assert.equal(s4.progress.done, 1);

  for (let i = 0; i < 40 && records.length === 0; i += 1) scheduler.tick();
  assert.equal(records.length, 1);
  assert.equal(records[0].status, 'DONE');
  assert.equal(records[0].pathPoints, 18);
  assert.equal(records[0].waitTicks, 2);
  assert.equal(records[0].ticks, 23);

  // 重规划后的路径不包含障碍格，且每步可走、相邻步长 1
  const path = scheduler.path;
  assert.equal(path.length, 18);
  assert.ok(!path.some((p) => p.r === 0 && p.c === 1), '路径不能经过障碍 (0,1)');
  for (let i = 0; i < path.length; i += 1) {
    assert.ok(map.isWalkable(path[i]));
    if (i > 0) assert.equal(Math.abs(path[i].r - path[i - 1].r) + Math.abs(path[i].c - path[i - 1].c), 1);
  }
  assert.equal(events.filter((e) => e.type === 'REPLANNED').length, 1);
});

test('避让后重规划失败（出口全被堵）：记 FAILED、lastError.code=NO_PATH、回 IDLE', () => {
  const { queue, scheduler, events, records, obstacles } = makeScheduler();
  queue.enqueue(task('T-001', { r: 0, c: 0 }, { r: 0, c: 11 }));
  scheduler.tick();
  scheduler.tick();
  obstacles.add('0,1');
  obstacles.add('1,0'); // (0,0) 的两个出口都被堵

  assert.equal(scheduler.tick().state, 'AVOIDING');
  const s4 = scheduler.tick();
  assert.equal(s4.state, 'IDLE');
  assert.deepEqual(s4.lastError, { taskId: 'T-001', code: 'NO_PATH' });
  assert.equal(s4.failedCount, 1);
  assert.deepEqual(records, [{ taskId: 'T-001', status: 'FAILED', ticks: 4, pathPoints: 12, waitTicks: 2, reason: 'NO_PATH' }]);
  assert.equal(events.filter((e) => e.type === 'PLAN_FAILED').length, 1);
});

test('队列空时 tick() 不动：状态保持 IDLE、无事件、无记录', () => {
  const { scheduler, events, records } = makeScheduler();
  for (let i = 0; i < 5; i += 1) scheduler.tick();
  const s = scheduler.getState();
  assert.equal(s.state, 'IDLE');
  assert.equal(s.tick, 5);
  assert.equal(s.currentTaskId, null);
  assert.equal(events.length, 0);
  assert.equal(records.length, 0);
  assert.equal(scheduler.dispatch(), null, '空队列 dispatch() 返回 null');
});

test('连续两个任务按序完成；同一任务不重复派发', () => {
  const { queue, scheduler, events, records } = makeScheduler();
  queue.enqueue(task('T-B', { r: 0, c: 0 }, { r: 0, c: 3 }, 'normal'));
  queue.enqueue(task('T-A', { r: 0, c: 0 }, { r: 0, c: 2 }, 'high'));

  let ticks = 0;
  while (ticks < 100 && !(records.length === 2 && scheduler.getState().state === 'IDLE')) {
    scheduler.tick();
    ticks += 1;
  }

  assert.deepEqual(records.map((r) => r.taskId), ['T-A', 'T-B'], '高优先级先派发，同级按入队顺序');
  assert.ok(records.every((r) => r.status === 'DONE'));
  assert.deepEqual(records.map((r) => r.ticks), [6, 7]);
  assert.equal(statesOf(events, 'DISPATCHED').length, 2, '每个任务只派发一次');
  assert.equal(statesOf(events, 'TASK_DONE').length, 2);
  assert.equal(scheduler.getState().completedCount, 2);
  assert.equal(scheduler.getState().currentTaskId, null);
  assert.equal(queue.size(), 0);
});
