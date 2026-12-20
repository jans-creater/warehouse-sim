// tests/taskQueue.test.js — FR-B-01 / TaskQueue（草案 蓝图 §5.2、§11）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskQueue } from '../src/core/taskQueue.js';
import { CONFIG } from '../src/core/constants.js';

/** 小工具：造一条合法任务 */
function mkTask(id, from, to, priority) {
  const task = { id, from: { r: from[0], c: from[1] }, to: { r: to[0], c: to[1] } };
  if (priority !== undefined) task.priority = priority;
  return task;
}

function newQueue(extra = {}) {
  return new TaskQueue({ rows: 10, cols: 12, ...extra });
}

test('单条入队：added=true，size=1，dequeue 取回同一条', () => {
  const queue = newQueue();
  const task = mkTask('T-001', [0, 0], [0, 11], 'high');
  const res = queue.enqueue(task);

  assert.equal(res.added, true);
  assert.deepEqual(res.task, task);
  assert.equal(queue.size(), 1);
  assert.equal(queue.isEmpty(), false);

  const got = queue.dequeue();
  assert.deepEqual(got, task);
  assert.equal(queue.size(), 0);
  assert.equal(queue.isEmpty(), true);
});

test('批量 10 条入队：逐条命中 added，size 累加到 10', () => {
  const queue = newQueue();
  const results = [];
  for (let i = 1; i <= 10; i += 1) {
    results.push(
      queue.enqueue(mkTask(`T-${String(i).padStart(3, '0')}`, [0, 0], [i % 10, 11], 'normal'))
    );
  }
  assert.equal(results.every((r) => r.added === true), true);
  assert.equal(queue.size(), 10);
});

test('高优先级先出：high → normal → low，与入队顺序无关', () => {
  const queue = newQueue();
  queue.enqueue(mkTask('T-normal', [0, 0], [0, 1], 'normal'));
  queue.enqueue(mkTask('T-low', [0, 0], [0, 2], 'low'));
  queue.enqueue(mkTask('T-high', [0, 0], [0, 3], 'high'));

  assert.deepEqual(
    [queue.dequeue().id, queue.dequeue().id, queue.dequeue().id],
    ['T-high', 'T-normal', 'T-low']
  );
});

test('同级先进先出：三条 normal 按入队顺序出队', () => {
  const queue = newQueue();
  queue.enqueue(mkTask('T-A', [0, 0], [0, 1], 'normal'));
  queue.enqueue(mkTask('T-B', [0, 1], [0, 2], 'normal'));
  queue.enqueue(mkTask('T-C', [0, 2], [0, 3], 'normal'));

  assert.deepEqual([queue.dequeue().id, queue.dequeue().id, queue.dequeue().id], ['T-A', 'T-B', 'T-C']);
});

test('from→to 重复被忽略：返回 DUPLICATE + duplicateOf，队列条数不变', () => {
  const queue = newQueue();
  queue.enqueue(mkTask('T-001', [0, 0], [0, 11], 'normal'));
  const res = queue.enqueue(mkTask('T-999', [0, 0], [0, 11], 'normal'));

  assert.equal(res.added, false);
  assert.equal(res.reason, 'DUPLICATE');
  assert.equal(res.duplicateOf, 'T-001');
  assert.equal(res.upgraded, false);
  assert.equal(queue.size(), 1);
  assert.equal(queue.peek().id, 'T-001');
});

test('重复但优先级更高则提升：原任务 priority 改为 high，仍只有 1 条', () => {
  const queue = newQueue();
  queue.enqueue(mkTask('T-005', [0, 0], [9, 11], 'normal'));
  const res = queue.enqueue(mkTask('T-003', [0, 0], [9, 11], 'high'));

  assert.equal(res.added, false);
  assert.equal(res.reason, 'DUPLICATE');
  assert.equal(res.duplicateOf, 'T-005');
  assert.equal(res.upgraded, true);
  assert.equal(queue.size(), 1);
  assert.equal(queue.list()[0].priority, 'high');
  assert.equal(queue.list()[0].id, 'T-005');
});

test('队列满返回 QUEUE_FULL：capacity=2，第 3 条被拒且不入队', () => {
  const queue = newQueue({ capacity: 2 });
  assert.equal(queue.enqueue(mkTask('T-001', [0, 0], [0, 1], 'high')).added, true);
  assert.equal(queue.enqueue(mkTask('T-002', [0, 0], [0, 2], 'normal')).added, true);
  assert.equal(queue.isFull(), true);

  const res = queue.enqueue(mkTask('T-003', [0, 0], [0, 3], 'low'));
  assert.equal(res.added, false);
  assert.equal(res.reason, 'QUEUE_FULL');
  assert.equal(queue.size(), 2);
});

test('空队列：dequeue()、peek() 返回 null，size=0、isEmpty=true', () => {
  const queue = newQueue();
  assert.equal(queue.isEmpty(), true);
  assert.equal(queue.size(), 0);
  assert.equal(queue.dequeue(), null);
  assert.equal(queue.peek(), null);
  assert.equal(queue.isFull(), false);
});

test('非法任务返回 INVALID_TASK：缺字段 / 坐标越界 / 负数 / 非法优先级 / 非对象', () => {
  const queue = newQueue();

  const cases = [
    null,
    'T-001',
    [],
    { from: { r: 0, c: 0 }, to: { r: 0, c: 1 }, priority: 'high' }, // 缺 id
    { id: '   ', from: { r: 0, c: 0 }, to: { r: 0, c: 1 } }, // id 空白
    { id: 'T-001', to: { r: 0, c: 1 }, priority: 'high' }, // 缺 from
    { id: 'T-001', from: { r: 0, c: 0 }, priority: 'high' }, // 缺 to
    { id: 'T-001', from: { r: 0.5, c: 0 }, to: { r: 0, c: 1 } }, // 非整数
    { id: 'T-001', from: { r: -1, c: 0 }, to: { r: 0, c: 1 } }, // 负坐标
    { id: 'T-001', from: { r: 10, c: 0 }, to: { r: 0, c: 1 } }, // 行越界 rows=10
    { id: 'T-001', from: { r: 0, c: 0 }, to: { r: 9, c: 12 } }, // 列越界 cols=12
    { id: 'T-001', from: { r: 0, c: 0 }, to: { r: 0, c: 1 }, priority: 'urgent' }, // 非法优先级
  ];

  for (const task of cases) {
    const res = queue.enqueue(task);
    assert.equal(res.added, false, `应拒收 ${JSON.stringify(task)}`);
    assert.equal(res.reason, 'INVALID_TASK', `应返回 INVALID_TASK ${JSON.stringify(task)}`);
  }
  assert.equal(queue.size(), 0);
});

test('priority 缺省按 normal 处理', () => {
  const queue = newQueue();
  const res = queue.enqueue({ id: 'T-001', from: { r: 0, c: 0 }, to: { r: 0, c: 1 } });
  assert.equal(res.added, true);
  assert.equal(res.task.priority, 'normal');
  assert.equal(queue.peek().priority, 'normal');
});

test('peek() 不取出；list() 是排序后的副本，外部改动不影响内部', () => {
  const queue = newQueue();
  queue.enqueue(mkTask('T-low', [0, 0], [0, 1], 'low'));
  queue.enqueue(mkTask('T-high', [0, 0], [0, 2], 'high'));

  assert.equal(queue.peek().id, 'T-high');
  assert.equal(queue.peek().id, 'T-high');
  assert.equal(queue.size(), 2);

  const list = queue.list();
  assert.deepEqual(list.map((t) => t.id), ['T-high', 'T-low']);
  list[0].priority = 'low';
  list[0].from.r = 99;
  assert.equal(queue.peek().priority, 'high');
  assert.equal(queue.peek().from.r, 0);
  assert.equal(queue.size(), 2);
});

test('toSnapshot()/load(tasks)：重装任务集后条数与顺序恢复', () => {
  const queue = newQueue();
  queue.enqueue(mkTask('T-004', [9, 0], [0, 11], 'low'));
  queue.enqueue(mkTask('T-003', [0, 0], [9, 11], 'high'));
  queue.enqueue(mkTask('T-002', [9, 0], [9, 11], 'normal'));

  const snapshot = queue.toSnapshot();
  assert.equal(snapshot.length, 3);
  assert.deepEqual(snapshot.map((t) => t.id), ['T-003', 'T-002', 'T-004']);

  queue.dequeue();
  queue.dequeue();
  queue.dequeue();
  assert.equal(queue.size(), 0);

  const loaded = queue.load(snapshot);
  assert.equal(loaded.length, 3);
  assert.equal(queue.size(), 3);
  assert.deepEqual(queue.list().map((t) => t.id), ['T-003', 'T-002', 'T-004']);
});

test('默认容量取 CONFIG.kQueueCapacity（50），可填满到 50 条', () => {
  const queue = new TaskQueue({ rows: 10, cols: 12 });
  assert.equal(queue.capacity, CONFIG.kQueueCapacity);
  assert.equal(queue.capacity, 50);

  for (let i = 0; i < 50; i += 1) {
    const res = queue.enqueue(
      mkTask(`T-${i}`, [Math.floor(i / 12), i % 12], [9, (i % 12 + 1) % 12], 'normal')
    );
    assert.equal(res.added, true, `第 ${i + 1} 条应能入队`);
  }
  assert.equal(queue.isFull(), true);
  assert.equal(queue.enqueue(mkTask('T-50', [0, 0], [9, 0], 'high')).reason, 'QUEUE_FULL');
});
