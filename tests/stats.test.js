// tests/stats.test.js — Stats（FR-E-03）单测：空集 / 单条 / 多条手算 / 乱序一致 / 格式化
import test from 'node:test';
import assert from 'node:assert/strict';
import { summary, formatSummary } from '../src/core/stats.js';

const rec = (taskId, status, ticks) => ({ taskId, status, ticks, pathPoints: 1, waitTicks: 0, reason: null });

test('空记录：计数与总耗时为 0，均值/极值为 null，不出现 NaN', () => {
  const s = summary([], { stepMs: 1000 });
  assert.deepEqual(s, {
    total: 0, done: 0, failed: 0, aborted: 0,
    totalTicks: 0, totalMs: 0, avgMs: null, maxMs: null, minMs: null,
  });
  for (const value of Object.values(s)) {
    assert.ok(!Number.isNaN(value), '结果里不应出现 NaN');
  }
  assert.equal(formatSummary(s), '总任务 0 ｜ 完成 0 ｜ 失败 0 ｜ 中断 0 ｜ 总耗时 0.0 s ｜ 平均 — ｜ 最长 — ｜ 最短 —');
});

test('单条记录：各项与手算一致', () => {
  const s = summary([rec('T-001', 'DONE', 13)], { stepMs: 1000 });
  assert.equal(s.total, 1);
  assert.equal(s.done, 1);
  assert.equal(s.failed, 0);
  assert.equal(s.aborted, 0);
  assert.equal(s.totalTicks, 13);
  assert.equal(s.totalMs, 13000);
  assert.equal(s.avgMs, 13000);
  assert.equal(s.maxMs, 13000);
  assert.equal(s.minMs, 13000);
});

test('多条记录：3 条手算核对（含 FAILED / ABORTED 计数）', () => {
  // 手算：ticks 9 + 14 + 5 = 28；总耗时 28000；平均 28000/3 = 9333.3333；最长 14000；最短 5000
  const s = summary([rec('T-001', 'DONE', 9), rec('T-002', 'FAILED', 14), rec('T-003', 'ABORTED', 5)], { stepMs: 1000 });
  assert.equal(s.total, 3);
  assert.equal(s.done, 1);
  assert.equal(s.failed, 1);
  assert.equal(s.aborted, 1);
  assert.equal(s.totalTicks, 28);
  assert.equal(s.totalMs, 28000);
  assert.equal(s.avgMs, 9333.3333);
  assert.equal(s.maxMs, 14000);
  assert.equal(s.minMs, 5000);
});

test('乱序输入结果一致', () => {
  const records = [rec('T-001', 'DONE', 21), rec('T-002', 'DONE', 13), rec('T-003', 'FAILED', 7)];
  const a = summary(records, { stepMs: 1000 });
  const b = summary([records[2], records[0], records[1]], { stepMs: 1000 });
  assert.deepEqual(a, b);
});

test('自定义 stepMs：换算按 ticks × stepMs', () => {
  const s = summary([rec('T-001', 'DONE', 4), rec('T-002', 'DONE', 6)], { stepMs: 250 });
  assert.equal(s.totalTicks, 10);
  assert.equal(s.totalMs, 2500);
  assert.equal(s.avgMs, 1250);
  assert.equal(s.maxMs, 1500);
  assert.equal(s.minMs, 1000);
});

test('formatSummary：一行文本按 0.1 s 精度输出', () => {
  const s = summary([rec('T-001', 'DONE', 11), rec('T-002', 'DONE', 13)], { stepMs: 1000 });
  assert.equal(formatSummary(s), '总任务 2 ｜ 完成 2 ｜ 失败 0 ｜ 中断 0 ｜ 总耗时 24.0 s ｜ 平均 12.0 s ｜ 最长 13.0 s ｜ 最短 11.0 s');
});

test('非法入参抛 TypeError（编程错误，不是业务错误）', () => {
  assert.throws(() => summary(null), TypeError);
  assert.throws(() => summary('x'), TypeError);
  assert.throws(() => summary([], { stepMs: -1 }), TypeError);
});
