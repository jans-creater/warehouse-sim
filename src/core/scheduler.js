// src/core/scheduler.js — Scheduler（状态机本体；FR-B-03）
// 契约见 docs/plan/技术方案蓝图.md §4、§5.6：
//   new Scheduler({queue, map, router, carrier, config, emit, onRecord})
//   dispatch() / onEvent(event) / tick() / interrupt(reason) / getState()
// 状态：IDLE 待命 → PLANNING 规划 → EXECUTING 执行 →（AVOIDING 避让）→ DONE 完成 → IDLE
// 纯逻辑：一次 tick() 只推进一个状态转移；不读时钟、不碰文件/数据库（落库由 SimEngine 的可选 store 负责）。
// 业务失败一律用返回值/事件/记录表达，不 throw。
import { CONFIG } from './constants.js';

export const STATE_LABELS = Object.freeze({
  IDLE: '待命',
  PLANNING: '规划',
  EXECUTING: '执行中',
  AVOIDING: '避让',
  DONE: '完成',
});

const kActiveStates = Object.freeze(['PLANNING', 'EXECUTING', 'AVOIDING']);

export class Scheduler {
  /**
   * @param {object} deps
   * @param {import('./taskQueue.js').TaskQueue} deps.queue
   * @param {import('./map.js').GridMap} deps.map
   * @param {{plan:Function,isBlocked?:Function}} deps.router
   * @param {import('./carrier.js').Carrier} deps.carrier
   * @param {object} [deps.config] 常量（默认 CONFIG）
   * @param {(event:object)=>void} [deps.emit] 事件回调（写事件日志/驱动看板）
   * @param {(record:object, meta:{algorithm:string})=>void} [deps.onRecord] 终态记录回调（落库用）
   */
  constructor({ queue, map, router, carrier, config = CONFIG, emit, onRecord } = {}) {
    if (!queue || !map || !router || !carrier) {
      throw new TypeError('Scheduler: 需要注入 queue / map / router / carrier');
    }
    this.queue = queue;
    this.map = map;
    this.router = router;
    this.carrier = carrier;
    this.config = config;
    this.emit = typeof emit === 'function' ? emit : () => {};
    this.onRecord = typeof onRecord === 'function' ? onRecord : null;
    this.algorithm = config.kPlanner ?? CONFIG.kPlanner;
    this.reset();
  }

  /** 重置到初始状态（引擎 reset 用）；不改变当前算法 */
  reset() {
    this.state = 'IDLE';
    this.tickCount = 0;
    this.currentTask = null;
    this.path = [];
    this.progress = { done: 0, total: 0 };
    this.lastError = null;
    this.waitTicks = 0;
    this.dwellLeft = 0;
    this.dwellStarted = false;
    this.dispatchTick = 0;
    this.completedCount = 0;
    this.failedCount = 0;
    this.abortedCount = 0;
    this.records = [];
    this._seq = 0;
  }

  /** 切换寻路算法（'bfs' | 'astar'）；由 SimEngine 校验后调用 */
  setAlgorithm(algorithm) {
    this.algorithm = algorithm;
  }

  _emit(type, payload = {}) {
    const event = {
      seq: (this._seq += 1),
      tick: this.tickCount,
      type,
      taskId: payload.taskId ?? (this.currentTask ? this.currentTask.id : null),
      message: payload.message ?? '',
    };
    this.onEvent(event);
    return event;
  }

  /** 把内部事件转发给 emit（单测可覆写记录事件序列） */
  onEvent(event) {
    this.emit(event);
  }

  _pushRecord(record) {
    this.records.push(record);
    if (this.onRecord) this.onRecord(record, { algorithm: this.algorithm });
  }

  _isBlocked(point) {
    if (typeof this.router.isBlocked === 'function') return this.router.isBlocked(point);
    return !this.map.isWalkable(point);
  }

  _resetTaskFields() {
    this.currentTask = null;
    this.path = [];
    this.progress = { done: 0, total: 0 };
    this.dwellLeft = 0;
    this.dwellStarted = false;
  }

  _recordOf(status, reason) {
    return {
      taskId: this.currentTask.id,
      status,
      ticks: this.tickCount - this.dispatchTick + 1,
      pathPoints: this.path.length,
      waitTicks: this.waitTicks,
      reason,
    };
  }

  _failTask(code, message) {
    const task = this.currentTask;
    const record = this._recordOf('FAILED', code);
    this.lastError = { taskId: task.id, code };
    this.failedCount += 1;
    this._emit('PLAN_FAILED', { taskId: task.id, message: message ?? `任务 ${task.id} 失败：${code}` });
    this._pushRecord(record);
    this.carrier.interrupt();
    this._resetTaskFields();
    this.state = 'IDLE';
  }

  _finishDone() {
    const task = this.currentTask;
    const record = this._recordOf('DONE', null);
    this.completedCount += 1;
    this.state = 'DONE';
    this.dwellLeft = 0;
    this._emit('TASK_DONE', { taskId: task.id, message: `任务 ${task.id} 完成，用时 ${record.ticks} tick` });
    this._pushRecord(record);
  }

  _startDwellOrFinish() {
    const dwell = Number.isFinite(this.config.kDwellTicks) ? this.config.kDwellTicks : 0;
    if (dwell > 0 && !this.dwellStarted) {
      this.dwellStarted = true;
      this.dwellLeft = dwell;
      this._emit('DWELL', { message: `到达终点，停靠 ${dwell} tick` });
      return;
    }
    this._finishDone();
  }

  /**
   * 从队列取任务并进入 PLANNING（由 tick() 内部调用；也可单独测试）。
   * @returns {object|null} 取出的任务副本；非 IDLE 或队列空返回 null
   */
  dispatch() {
    if (this.state !== 'IDLE') return null;
    const task = this.queue.dequeue();
    if (!task) return null;

    this.currentTask = task;
    this.state = 'PLANNING';
    this.path = [];
    this.progress = { done: 0, total: 0 };
    this.waitTicks = 0;
    this.dwellLeft = 0;
    this.dwellStarted = false;
    this.dispatchTick = this.tickCount;
    this._emit('DISPATCHED', {
      taskId: task.id,
      message: `派发任务 ${task.id}：(${task.from.r},${task.from.c}) → (${task.to.r},${task.to.c})`,
    });
    return { ...task, from: { ...task.from }, to: { ...task.to } };
  }

  _tickPlanning() {
    const task = this.currentTask;
    const result = this.router.plan(task.from, task.to, { algorithm: this.algorithm });
    if (!result.ok) {
      this._failTask(result.reason, `规划失败：${result.reason}`);
      return;
    }
    const assigned = this.carrier.assign(result.path);
    if (!assigned.ok) {
      this._failTask(assigned.reason ?? 'NO_PATH', `规划失败：${assigned.reason}`);
      return;
    }
    this.path = result.path.map((point) => ({ r: point.r, c: point.c }));
    this.progress = { done: 1, total: this.path.length };
    this.state = 'EXECUTING';
    this._emit('PLAN_OK', {
      taskId: task.id,
      message: `规划成功：${result.steps} 步 / ${this.path.length} 个路径点（${this.algorithm}）`,
    });
  }

  _tickExecuting() {
    const task = this.currentTask;

    // 停靠中：每 tick 减 1，减到 0 转 DONE
    if (this.dwellStarted) {
      this.dwellLeft -= 1;
      if (this.dwellLeft <= 0) this._finishDone();
      return;
    }

    // 已到终点（含原地任务：done=total=1）但还没开始停靠
    if (this.progress.done >= this.progress.total) {
      this._startDwellOrFinish();
      return;
    }

    const next = this.carrier.nextPosition();
    if (!next) {
      this._startDwellOrFinish();
      return;
    }

    // 下一步格被临时障碍占用 → 避让
    if (this._isBlocked(next)) {
      this.state = 'AVOIDING';
      this.waitTicks += 1;
      this._emit('YIELD_START', {
        taskId: task.id,
        message: `下一步 (${next.r},${next.c}) 被占用，进入避让`,
      });
      return;
    }

    const moved = this.carrier.step();
    if (!moved.ok) {
      this._failTask(moved.reason ?? 'NO_PATH', `执行失败：${moved.reason}`);
      return;
    }
    this.progress = { done: moved.done, total: moved.total };
    this._emit('MOVED', { taskId: task.id, message: `移动到 (${moved.pos.r},${moved.pos.c})` });

    if (this.progress.done >= this.progress.total) {
      this._startDwellOrFinish();
    }
  }

  _tickAvoiding() {
    const task = this.currentTask;
    this.waitTicks += 1;
    const pos = this.carrier.reportState().pos;
    const result = this.router.plan(pos, task.to, { algorithm: this.algorithm });
    if (!result.ok) {
      this._failTask(result.reason, `重规划失败：${result.reason}`);
      return;
    }
    const assigned = this.carrier.assign(result.path);
    if (!assigned.ok) {
      this._failTask(assigned.reason ?? 'NO_PATH', `重规划失败：${assigned.reason}`);
      return;
    }
    this.path = result.path.map((point) => ({ r: point.r, c: point.c }));
    this.progress = { done: 1, total: this.path.length };
    this.state = 'EXECUTING';
    this._emit('REPLANNED', {
      taskId: task.id,
      message: `重规划成功：${result.steps} 步 / ${this.path.length} 个路径点`,
    });
    this._emit('YIELD_END', { taskId: task.id, message: '避让结束，恢复执行' });
  }

  /**
   * 推进 1 tick：按蓝图 §4 转移表执行一次状态转移。
   * @returns {object} getState() 的轻量快照
   */
  tick() {
    this.tickCount += 1;
    switch (this.state) {
      case 'IDLE':
        if (!this.queue.isEmpty()) this.dispatch();
        break;
      case 'PLANNING':
        this._tickPlanning();
        break;
      case 'EXECUTING':
        this._tickExecuting();
        break;
      case 'AVOIDING':
        this._tickAvoiding();
        break;
      case 'DONE':
        // 停留 1 tick 供看板显示完成态，下一 tick 回 IDLE 清空当前任务显示
        this.state = 'IDLE';
        this._resetTaskFields();
        break;
      default:
        break;
    }
    return this.getState();
  }

  /**
   * 模拟异常中断：回 IDLE、记 lastError、写 ABORTED 记录、发 INTERRUPTED；任务不自动重试。
   * @param {string} [reason]
   * @returns {{ok:true, lastError:object} | {ok:false, reason:'NOT_RUNNING'}}
   */
  interrupt(reason = 'MANUAL') {
    if (!this.currentTask || !kActiveStates.includes(this.state)) {
      return { ok: false, reason: 'NOT_RUNNING' };
    }
    const task = this.currentTask;
    const reasonText = typeof reason === 'string' && reason.trim() !== '' ? reason.trim() : 'MANUAL';
    const record = this._recordOf('ABORTED', reasonText);
    this.lastError = { taskId: task.id, code: 'INTERRUPTED', reason: reasonText };
    this.abortedCount += 1;
    this.carrier.interrupt(); // 清空路径，位置保留
    this.state = 'IDLE';
    this._emit('INTERRUPTED', { taskId: task.id, message: `任务 ${task.id} 被中断：${reasonText}` });
    this._pushRecord(record);
    this._resetTaskFields();
    return { ok: true, lastError: { ...this.lastError } };
  }

  /**
   * 状态快照（不含 map / queue 等大字段）。
   */
  getState() {
    return {
      tick: this.tickCount,
      state: this.state,
      stateLabel: STATE_LABELS[this.state],
      algorithm: this.algorithm,
      currentTaskId: this.currentTask ? this.currentTask.id : null,
      progress: { done: this.progress.done, total: this.progress.total },
      completedCount: this.completedCount,
      failedCount: this.failedCount,
      abortedCount: this.abortedCount,
      lastError: this.lastError ? { ...this.lastError } : null,
      waitTicks: this.waitTicks,
    };
  }
}
