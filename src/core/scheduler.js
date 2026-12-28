// src/core/scheduler.js — Scheduler（状态机本体；FR-B-03；FR-E-02：多站点顺序途经）
// 契约见 docs/plan/技术方案蓝图.md §4、§5.6：
//   new Scheduler({queue, map, router, carrier, config, emit, onRecord})
//   dispatch() / onEvent(event) / tick() / interrupt(reason) / getState()
// 状态：IDLE 待命 → PLANNING 规划 → EXECUTING 执行 →（AVOIDING 避让）→ DONE 完成 → IDLE
// 多站点（FR-E-02）：任务可带有序 stops（途经站），规划时按 from → stops[0] → … → to 分段调用 router.plan()
//   并把各段路径首尾相接成一条完整路径；到每一站停靠（kDwellTicks）后再走下一段；避让重规划时
//   从当前位置按剩余路点重新分段规划，保证先后顺序不变。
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
    // FR-E-02：waypoints = [...stops, to]；waypointIndex 指向正在前往的路点下标；
    // segmentEnds 为当前路径中各段终点下标（与 waypoints[waypointIndex..] 一一对应）
    this.waypoints = [];
    this.waypointIndex = 0;
    this.segmentEnds = [];
    this.stopsTotal = 0;
    this.stopsVisited = 0;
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
    this.waypoints = [];
    this.waypointIndex = 0;
    this.segmentEnds = [];
    this.stopsTotal = 0;
    this.stopsVisited = 0;
  }

  _recordOf(status, reason) {
    const record = {
      taskId: this.currentTask.id,
      status,
      ticks: this.tickCount - this.dispatchTick + 1,
      pathPoints: this.path.length,
      waitTicks: this.waitTicks,
      reason,
    };
    // 带途经站的任务额外带站点计数；普通任务记录结构不变（老用例与台账字段保持兼容）
    if (this.stopsTotal > 0) {
      record.stopsTotal = this.stopsTotal;
      record.stopsVisited = this.stopsVisited;
    }
    return record;
  }

  /**
   * 多站点分段规划（FR-E-02）：从 start 依次经过 targets 的每一站，各段首尾相接成一条完整路径。
   * @param {{r:number,c:number}} start
   * @param {Array<{r:number,c:number}>} targets 有序路点（含最后一站 to）
   * @returns {{ok:true, path:Array, steps:number, explored:number, costMs:number, segmentEnds:number[]}
   *          | {ok:false, reason:string, failedAt:number}}
   */
  _planRoute(start, targets) {
    const path = [{ r: start.r, c: start.c }];
    const segmentEnds = [];
    let steps = 0;
    let explored = 0;
    let costMs = 0;
    let cursor = { r: start.r, c: start.c };

    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i];
      const result = this.router.plan(cursor, target, { algorithm: this.algorithm });
      if (!result.ok) {
        return { ok: false, reason: result.reason, failedAt: i };
      }
      for (let k = 1; k < result.path.length; k += 1) {
        path.push({ r: result.path[k].r, c: result.path[k].c });
      }
      segmentEnds.push(path.length - 1);
      steps += result.steps;
      explored += result.explored ?? 0;
      costMs += result.costMs ?? 0;
      cursor = { r: target.r, c: target.c };
    }

    return { ok: true, path, steps, explored, costMs: Number(costMs.toFixed(4)), segmentEnds };
  }

  /**
   * 结算"已到达的路点"：小车当前路径下标越过某段终点即视为到达该路点。
   * 到达途经站时发 STOP_ARRIVED 并返回 true（由调用方决定停靠/继续）。
   */
  _consumeArrivals() {
    let arrivedStop = false;
    const index = this.carrier.reportState().index;
    while (this.segmentEnds.length > 0 && index >= this.segmentEnds[0]) {
      this.segmentEnds.shift();
      const waypointIndex = this.waypointIndex;
      this.waypointIndex += 1;
      if (waypointIndex < this.stopsTotal) {
        const point = this.waypoints[waypointIndex];
        this.stopsVisited += 1;
        arrivedStop = true;
        this._emit('STOP_ARRIVED', {
          taskId: this.currentTask.id,
          message: `到达途经站 ${this.stopsVisited}/${this.stopsTotal}：(${point.r},${point.c})`,
        });
      }
    }
    return arrivedStop;
  }

  /** 途经站停靠（与终点停靠共用 kDwellTicks；为 0 则到站即继续） */
  _startStopDwell() {
    const dwell = Number.isFinite(this.config.kDwellTicks) ? this.config.kDwellTicks : 0;
    if (dwell <= 0) return;
    const point = this.waypoints[this.waypointIndex - 1];
    this.dwellStarted = true;
    this.dwellLeft = dwell;
    this._emit('DWELL', {
      taskId: this.currentTask.id,
      message: `到达途经站 ${this.stopsVisited}/${this.stopsTotal} (${point.r},${point.c})，停靠 ${dwell} tick`,
    });
  }

  /** 停靠结束：还有后续路点则继续执行，否则任务完成 */
  _finishDwell() {
    this.dwellStarted = false;
    this.dwellLeft = 0;
    if (this.segmentEnds.length > 0) {
      this._emit('STOP_DEPARTED', {
        taskId: this.currentTask.id,
        message: `离开途经站 ${this.stopsVisited}/${this.stopsTotal}，前往下一站`,
      });
      return;
    }
    this._finishDone();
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
    const stops = Array.isArray(task.stops) ? task.stops.map((point) => ({ r: point.r, c: point.c })) : [];
    this.waypoints = [...stops, { r: task.to.r, c: task.to.c }];
    this.waypointIndex = 0;
    this.segmentEnds = [];
    this.stopsTotal = stops.length;
    this.stopsVisited = 0;
    this._emit('DISPATCHED', {
      taskId: task.id,
      message:
        stops.length > 0
          ? `派发任务 ${task.id}：(${task.from.r},${task.from.c}) → (${task.to.r},${task.to.c})，途经 ${stops.length} 站：${stops
              .map((point) => `(${point.r},${point.c})`)
              .join('→')}`
          : `派发任务 ${task.id}：(${task.from.r},${task.from.c}) → (${task.to.r},${task.to.c})`,
    });
    return { ...task, from: { ...task.from }, to: { ...task.to } };
  }

  _tickPlanning() {
    const task = this.currentTask;
    const route = this._planRoute(task.from, this.waypoints);
    if (!route.ok) {
      this._failTask(route.reason, `规划失败：${route.reason}`);
      return;
    }
    const assigned = this.carrier.assign(route.path);
    if (!assigned.ok) {
      this._failTask(assigned.reason ?? 'NO_PATH', `规划失败：${assigned.reason}`);
      return;
    }
    this.path = route.path.map((point) => ({ r: point.r, c: point.c }));
    this.segmentEnds = route.segmentEnds.slice();
    this.waypointIndex = 0;
    this.progress = { done: 1, total: this.path.length };
    this.state = 'EXECUTING';
    this._emit('PLAN_OK', {
      taskId: task.id,
      message: `规划成功：${route.steps} 步 / ${this.path.length} 个路径点（${this.algorithm}${
        this.stopsTotal > 0 ? `，途经 ${this.stopsTotal} 站` : ''
      }）`,
    });
  }

  _tickExecuting() {
    const task = this.currentTask;

    // 停靠中：每 tick 减 1；途经站停靠结束继续执行，终点停靠结束转 DONE
    if (this.dwellStarted) {
      this.dwellLeft -= 1;
      if (this.dwellLeft <= 0) this._finishDwell();
      return;
    }

    // 先结算已在脚下的路点（原地任务 / 零步段 / 避让重规划后起点即当前站）
    const arrivedAtStart = this._consumeArrivals();

    // 所有路点都已到达（不含途经站的普通任务即"已到终点"）
    if (this.segmentEnds.length === 0) {
      this._startDwellOrFinish();
      return;
    }
    if (arrivedAtStart) {
      this._startStopDwell();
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

    const arrivedAtStop = this._consumeArrivals();
    if (this.segmentEnds.length === 0) {
      this._startDwellOrFinish();
    } else if (arrivedAtStop) {
      this._startStopDwell();
    }
  }

  _tickAvoiding() {
    const task = this.currentTask;
    this.waitTicks += 1;
    const pos = this.carrier.reportState().pos;
    // 从当前位置出发，按"尚未到达的路点"重新分段规划（途经站顺序不变）
    const targets = this.waypoints.slice(this.waypointIndex);
    const route = this._planRoute(pos, targets);
    if (!route.ok) {
      this._failTask(route.reason, `重规划失败：${route.reason}`);
      return;
    }
    const assigned = this.carrier.assign(route.path);
    if (!assigned.ok) {
      this._failTask(assigned.reason ?? 'NO_PATH', `重规划失败：${assigned.reason}`);
      return;
    }
    this.path = route.path.map((point) => ({ r: point.r, c: point.c }));
    this.segmentEnds = route.segmentEnds.slice();
    this.progress = { done: 1, total: this.path.length };
    this.state = 'EXECUTING';
    this._emit('REPLANNED', {
      taskId: task.id,
      message: `重规划成功：${route.steps} 步 / ${this.path.length} 个路径点`,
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
    const task = this.currentTask;
    return {
      tick: this.tickCount,
      state: this.state,
      stateLabel: STATE_LABELS[this.state],
      algorithm: this.algorithm,
      currentTaskId: task ? task.id : null,
      // 当前任务完整起终点与途经站（看板按当前任务画起点/终点，不按地图站台全画）
      currentTask: task
        ? {
            id: task.id,
            from: { r: task.from.r, c: task.from.c },
            to: { r: task.to.r, c: task.to.c },
            stops: Array.isArray(task.stops) ? task.stops.map((p) => ({ r: p.r, c: p.c })) : [],
          }
        : null,
      progress: { done: this.progress.done, total: this.progress.total },
      completedCount: this.completedCount,
      failedCount: this.failedCount,
      abortedCount: this.abortedCount,
      lastError: this.lastError ? { ...this.lastError } : null,
      waitTicks: this.waitTicks,
      // FR-E-02：途经站进度（普通任务 total=0）
      stops: { total: this.stopsTotal, visited: this.stopsVisited },
    };
  }
}
