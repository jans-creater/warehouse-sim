// src/db/persister.js — 持久化适配器（DB-04）
// 职责：把 SimEngine 的 5 个写入时机翻译成 repository 调用，并兜底：
//   - 单条写库失败只捕获、计数、记 lastError，绝不抛给引擎（模拟继续，/health 返回 db:'error'）
//   - 维护"当前打开的批次 runId"：openRun 设置、closeRun 清空；入队/事件/记录都挂到当前批次上
//   - tasks 台账：saveTask 写 QUEUED 行；saveEvent 看到 DISPATCHED 把对应行改 RUNNING；saveRecord 回填终态
// 只被 server.js 与测试引用；src/core/* 不 import 本文件。
import {
  insertRun,
  finishRun,
  insertTask,
  updateTaskStatus,
  insertRecord,
  insertEvent,
} from './repository.js';

/**
 * 创建持久化适配器（实现 SimEngine 的可选 store 契约）。
 * @param {import('node:sqlite').DatabaseSync} db openDb() 返回的句柄
 * @returns {{
 *   openRun: (info?: {mode?:string, algorithm?:string, rounds?:number}) => number|null,
 *   closeRun: (runId: number|null, info?: object) => number,
 *   saveTask: (task: object, meta?: {round?: number}) => number|null,
 *   saveRecord: (record: object, meta?: {algorithm?: string}) => number|null,
 *   saveEvent: (event: object) => number|null,
 *   health: () => {ok:boolean, errors:number, lastError:string|null, runId:number|null},
 *   getRunId: () => number|null
 * }}
 */
export function createPersister(db) {
  let currentRunId = null;
  let errors = 0;
  let lastError = null;

  function guard(fn, fallback = null) {
    try {
      return fn();
    } catch (err) {
      errors += 1;
      lastError = err && err.message ? err.message : String(err);
      return fallback;
    }
  }

  return {
    /** 启动一次运行：runs INSERT 一行，返回 runId */
    openRun({ mode = 'manual', algorithm = 'bfs', rounds = 1 } = {}) {
      return guard(() => {
        const id = insertRun(db, { mode, algorithm, roundsPlanned: rounds });
        currentRunId = id;
        return id;
      });
    },

    /** 停表收尾：runs UPDATE 并清空当前批次 */
    closeRun(runId, info = {}) {
      return guard(
        () => {
          const target = runId ?? currentRunId;
          const changes = target === null || target === undefined ? 0 : finishRun(db, target, info);
          currentRunId = null;
          return changes;
        },
        0,
      );
    },

    /** 受理任务入队：tasks INSERT 一行（QUEUED） */
    saveTask(task, { round = 1 } = {}) {
      return guard(() =>
        insertTask(db, {
          runId: currentRunId,
          round,
          taskId: task.id,
          from: task.from,
          to: task.to,
          priority: task.priority ?? 'normal',
        }),
      );
    },

    /** 任务终态：task_records INSERT 一行 + tasks 对应行回填终态 */
    saveRecord(record, { algorithm = 'bfs' } = {}) {
      return guard(() => {
        const id = insertRecord(db, {
          runId: currentRunId,
          taskId: record.taskId,
          status: record.status,
          ticks: record.ticks ?? 0,
          pathPoints: record.pathPoints ?? 0,
          waitTicks: record.waitTicks ?? 0,
          reason: record.reason ?? null,
          algorithm,
        });
        updateTaskStatus(db, { taskId: record.taskId, status: record.status });
        return id;
      });
    },

    /** 引擎每条事件：events INSERT 一行；DISPATCHED 事件同时把 tasks 行改 RUNNING */
    saveEvent(event) {
      return guard(() => {
        const id = insertEvent(db, {
          runId: currentRunId,
          seq: event.seq,
          tick: event.tick,
          type: event.type,
          taskId: event.taskId ?? null,
          message: event.message ?? null,
        });
        if (event.type === 'DISPATCHED' && event.taskId) {
          updateTaskStatus(db, { taskId: event.taskId, status: 'RUNNING' });
        }
        return id;
      });
    },

    /** 健康状态：/health 的 db 字段用 ok；任何一次写库失败后 ok=false */
    health() {
      return { ok: errors === 0, errors, lastError, runId: currentRunId };
    },

    getRunId() {
      return currentRunId;
    },
  };
}
