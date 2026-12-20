// src/core/stats.js — Stats（FR-E-03：调度统计）
// 纯逻辑：输入 TaskRecord[]，输出汇总与一行文本；不碰文件/数据库/时钟。
// 口径（蓝图 §5.7）：
//   summary(records, { stepMs }) → { total, done, failed, aborted, totalTicks, totalMs, avgMs, maxMs, minMs }
//   - 0 条记录时：计数与 totalMs 为 0，均值/极值返回 null（不返回 NaN）
//   - 单条耗时 ms = ticks × stepMs；avgMs = totalMs / total（保留 4 位小数）
//   - 输入乱序不影响结果（只做累加/比较，不依赖顺序）
import { CONFIG } from './constants.js';

const kStatuses = Object.freeze(['DONE', 'FAILED', 'ABORTED']);

function round4(value) {
  return Number(value.toFixed(4));
}

/**
 * 汇总任务记录（FR-E-03）。
 * @param {Array<{taskId:string,status:'DONE'|'FAILED'|'ABORTED',ticks:number,pathPoints?:number,waitTicks?:number,reason?:string|null}>} records
 * @param {{stepMs?: number}} [options]
 * @returns {{total:number,done:number,failed:number,aborted:number,totalTicks:number,totalMs:number,avgMs:number|null,maxMs:number|null,minMs:number|null}}
 */
export function summary(records, { stepMs = CONFIG.kStepMs } = {}) {
  if (!Array.isArray(records)) {
    throw new TypeError('summary: records 应为数组');
  }
  if (!Number.isFinite(stepMs) || stepMs < 0) {
    throw new TypeError(`summary: stepMs 应为非负数，收到 ${stepMs}`);
  }

  const counts = { DONE: 0, FAILED: 0, ABORTED: 0 };
  let totalTicks = 0;
  let maxTicks = 0;
  let minTicks = null;

  for (const record of records) {
    if (record && kStatuses.includes(record.status)) counts[record.status] += 1;
    const ticks = record && Number.isFinite(record.ticks) ? record.ticks : 0;
    totalTicks += ticks;
    if (minTicks === null || ticks < minTicks) minTicks = ticks;
    if (ticks > maxTicks) maxTicks = ticks;
  }

  const total = records.length;
  const totalMs = round4(totalTicks * stepMs);
  const empty = total === 0;

  return {
    total,
    done: counts.DONE,
    failed: counts.FAILED,
    aborted: counts.ABORTED,
    totalTicks,
    totalMs,
    avgMs: empty ? null : round4(totalMs / total),
    maxMs: empty ? null : round4(maxTicks * stepMs),
    minMs: empty ? null : round4(minTicks * stepMs),
  };
}

function formatSeconds(ms) {
  if (ms === null || ms === undefined) return '—';
  return `${(ms / 1000).toFixed(1)} s`;
}

/**
 * 把 summary() 的结果拼成一行文本（看板统计卡 / 日志用）。
 * 例：`总任务 5 ｜ 完成 5 ｜ 失败 0 ｜ 中断 0 ｜ 总耗时 58.0 s ｜ 平均 11.6 s ｜ 最长 14.0 s ｜ 最短 9.0 s`
 * @param {ReturnType<typeof summary>} s
 * @returns {string}
 */
export function formatSummary(s) {
  if (!s || typeof s !== 'object') return '';
  return [
    `总任务 ${s.total}`,
    `完成 ${s.done}`,
    `失败 ${s.failed}`,
    `中断 ${s.aborted}`,
    `总耗时 ${formatSeconds(s.totalMs)}`,
    `平均 ${formatSeconds(s.avgMs)}`,
    `最长 ${formatSeconds(s.maxMs)}`,
    `最短 ${formatSeconds(s.minMs)}`,
  ].join(' ｜ ');
}
