// src/core/taskQueue.js — TaskQueue（FR-B-01：任务录入与队列管理；FR-E-02：多站点途经点）
// 纯逻辑，不碰文件/数据库/时钟；所有业务失败一律用返回值表达，不 throw。
// 契约见 docs/plan/技术方案蓝图.md §5.2：
//   - 去重键 from.r,from.c->to.r,to.c（忽略 id 与 priority）；带途经站时追加 |via:r,c;r,c
//   - 出队顺序：priority 高优先（high > normal > low），同级按入队序号 seq 先进先出
//   - 队列内重复：新任务优先级更高 → 提升原任务优先级（upgraded:true），否则忽略
//   - 可选 stops（FR-E-02）：有序途经点数组，1~MAX_STOPS 个，按顺序经过后再到 to
import { CONFIG } from './constants.js';

const kPriorities = ['high', 'normal', 'low'];
const kRank = Object.freeze({ high: 0, normal: 1, low: 2 });

/** 单条任务最多途经站数量（FR-E-02） */
export const MAX_STOPS = 4;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isInt(value) {
  return Number.isInteger(value);
}

function isCell(value) {
  return isPlainObject(value) && isInt(value.r) && isInt(value.c);
}

function sameCell(a, b) {
  return a.r === b.r && a.c === b.c;
}

/** 去重键：from→to；带途经站时追加 |via:r,c;r,c */
export function duplicateKey(from, to, stops) {
  const base = `${from.r},${from.c}->${to.r},${to.c}`;
  if (!Array.isArray(stops) || stops.length === 0) return base;
  return `${base}|via:${stops.map((p) => `${p.r},${p.c}`).join(';')}`;
}

function cloneTask(task) {
  const cloned = {
    id: task.id,
    from: { r: task.from.r, c: task.from.c },
    to: { r: task.to.r, c: task.to.c },
    priority: task.priority,
  };
  if (Array.isArray(task.stops) && task.stops.length > 0) {
    cloned.stops = task.stops.map((point) => ({ r: point.r, c: point.c }));
  }
  return cloned;
}

export class TaskQueue {
  /**
   * @param {object} [options]
   * @param {number} [options.capacity] 队列容量，默认 CONFIG.kQueueCapacity
   * @param {number} [options.rows] 可选：地图行数，提供时校验 r 坐标上界
   * @param {number} [options.cols] 可选：地图列数，提供时校验 c 坐标上界
   */
  constructor({ capacity = CONFIG.kQueueCapacity, rows, cols } = {}) {
    if (!isInt(capacity) || capacity < 1) {
      throw new TypeError(`TaskQueue: capacity 必须是正整数，收到 ${capacity}`);
    }
    if (rows !== undefined && (!isInt(rows) || rows < 1)) {
      throw new TypeError(`TaskQueue: rows 必须是正整数，收到 ${rows}`);
    }
    if (cols !== undefined && (!isInt(cols) || cols < 1)) {
      throw new TypeError(`TaskQueue: cols 必须是正整数，收到 ${cols}`);
    }

    this.capacity = capacity;
    this.rows = rows;
    this.cols = cols;
    this._entries = []; // { seq, key, task }
    this._seq = 0;
  }

  /** 校验任务字段；合法返回 null，非法返回 INVALID_TASK */
  _validate(task) {
    if (!isPlainObject(task)) return 'INVALID_TASK';
    if (typeof task.id !== 'string' || task.id.trim() === '') return 'INVALID_TASK';

    for (const end of ['from', 'to']) {
      const point = task[end];
      if (!isPlainObject(point) || !isInt(point.r) || !isInt(point.c)) return 'INVALID_TASK';
      if (point.r < 0 || point.c < 0) return 'INVALID_TASK';
      if (this.rows !== undefined && point.r >= this.rows) return 'INVALID_TASK';
      if (this.cols !== undefined && point.c >= this.cols) return 'INVALID_TASK';
    }

    if (task.priority !== undefined && !kPriorities.includes(task.priority)) return 'INVALID_TASK';

    if (task.stops !== undefined) {
      if (!Array.isArray(task.stops)) return 'INVALID_TASK';
      if (task.stops.length > MAX_STOPS) return 'INVALID_TASK';
      let prev = task.from;
      for (const stop of task.stops) {
        if (!isCell(stop) || stop.r < 0 || stop.c < 0) return 'INVALID_TASK';
        if (this.rows !== undefined && stop.r >= this.rows) return 'INVALID_TASK';
        if (this.cols !== undefined && stop.c >= this.cols) return 'INVALID_TASK';
        if (sameCell(stop, prev)) return 'INVALID_TASK'; // 连续重复的途经站没有意义
        prev = stop;
      }
      // 最后一段：途经站不能就是终点（否则等于提前到达）
      if (task.stops.length > 0 && sameCell(prev, task.to)) return 'INVALID_TASK';
    }
    return null;
  }

  _normalize(task) {
    const normalized = {
      id: task.id,
      from: { r: task.from.r, c: task.from.c },
      to: { r: task.to.r, c: task.to.c },
      priority: task.priority === undefined ? 'normal' : task.priority,
    };
    if (Array.isArray(task.stops) && task.stops.length > 0) {
      normalized.stops = task.stops.map((point) => ({ r: point.r, c: point.c }));
    }
    return normalized;
  }

  /** 排序后的条目副本（不改内部数组）：高优先在前，同级按 seq 从小到大 */
  _sortedEntries() {
    return this._entries
      .slice()
      .sort((a, b) => kRank[a.task.priority] - kRank[b.task.priority] || a.seq - b.seq);
  }

  /**
   * 入队。
   * @returns {{added:true, task:object} | {added:false, reason:'QUEUE_FULL'|'DUPLICATE'|'INVALID_TASK', duplicateOf?:string, upgraded?:boolean}}
   */
  enqueue(task) {
    if (this._validate(task) !== null) {
      return { added: false, reason: 'INVALID_TASK' };
    }

    const normalized = this._normalize(task);
    const key = duplicateKey(normalized.from, normalized.to, normalized.stops);

    const existing = this._entries.find((entry) => entry.key === key);
    if (existing) {
      const upgraded = kRank[normalized.priority] < kRank[existing.task.priority];
      if (upgraded) existing.task.priority = normalized.priority;
      return { added: false, reason: 'DUPLICATE', duplicateOf: existing.task.id, upgraded };
    }

    if (this._entries.length >= this.capacity) {
      return { added: false, reason: 'QUEUE_FULL' };
    }

    this._seq += 1;
    this._entries.push({ seq: this._seq, key, task: normalized });
    return { added: true, task: cloneTask(normalized) };
  }

  /** 取出队首要派发的任务；空队列返回 null */
  dequeue() {
    const sorted = this._sortedEntries();
    if (sorted.length === 0) return null;
    const head = sorted[0];
    this._entries = this._entries.filter((entry) => entry.seq !== head.seq);
    return cloneTask(head.task);
  }

  /** 按条件移除队列中尚未派发的任务（返回被移除任务的副本数组，保持原顺序） */
  removeWhere(predicate) {
    const removed = [];
    this._entries = this._entries.filter((entry) => {
      if (predicate(entry.task)) {
        removed.push(cloneTask(entry.task));
        return false;
      }
      return true;
    });
    return removed;
  }

  /** 看队首但不取出；空队列返回 null */
  peek() {
    const head = this._sortedEntries()[0];
    return head ? cloneTask(head.task) : null;
  }

  /** 入队顺序的快照（数组），供自动调度每轮重装 */
  toSnapshot() {
    return this.list();
  }

  /** 重装任务集：清空后按给定顺序重新入队；返回重装后的队列数组（排序后的副本） */
  load(tasks) {
    this._entries = [];
    this._seq = 0;
    if (Array.isArray(tasks)) {
      for (const task of tasks) this.enqueue(task);
    }
    return this.list();
  }

  size() {
    return this._entries.length;
  }

  isFull() {
    return this._entries.length >= this.capacity;
  }

  isEmpty() {
    return this._entries.length === 0;
  }

  /** 排序后的任务副本数组（给看板展示用），不改内部 */
  list() {
    return this._sortedEntries().map((entry) => cloneTask(entry.task));
  }
}
