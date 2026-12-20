// src/core/simEngine.js — SimEngine（组合根；FR-B-01~03、FR-E-01、FR-E-05）
// 契约见 docs/plan/技术方案蓝图.md §5.8、§3.5：
//   new SimEngine({config, mapObj, tasks?, sampleTasks?})
//   enqueue / loadSampleTasks / tick / start / stop / startAuto / addObstacle / removeObstacle
//   setAlgorithm / reset / getSnapshot / on
// 纯逻辑：不读文件、不读时钟、不碰数据库（示例任务由调用方读好传入；落库由 DB-05 的可选 store 负责）。
// 仿真时钟：1 tick = 1 个动作步（1 格）；kStepMs 只决定 server 定时器间隔与 ticks→ms 换算。
import { CONFIG } from './constants.js';
import { loadMap } from './map.js';
import { TaskQueue } from './taskQueue.js';
import { createRouter } from './router.js';
import { Carrier } from './carrier.js';
import { Scheduler } from './scheduler.js';
import { summary } from './stats.js';

const kAlgorithms = Object.freeze(['bfs', 'astar']);
const kMaxRounds = 50;
const kMaxEventsInMemory = 2000;

function isCell(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Number.isInteger(value.r) &&
    Number.isInteger(value.c)
  );
}

export class SimEngine {
  /**
   * @param {object} options
   * @param {object} [options.config] 常量（默认 CONFIG）
   * @param {{rows:number, cols:number, cells:string[]}} options.mapObj 地图对象（loadMap 校验）
   * @param {Array<object>} [options.tasks] 构造后立即入队的任务
   * @param {Array<object>} [options.sampleTasks] 示例任务集（loadSampleTasks 用；由调用方读好传入）
   */
  constructor({ config = CONFIG, mapObj, tasks, sampleTasks } = {}) {
    if (!mapObj) throw new TypeError('SimEngine: 需要 mapObj（{rows, cols, cells}）');
    this.config = config;
    this.map = loadMap(mapObj);
    this.queue = new TaskQueue({ capacity: config.kQueueCapacity, rows: this.map.rows, cols: this.map.cols });
    this.obstacles = new Set(); // Set<"r,c">，与 router 共用同一个引用（动态增删立刻生效）
    this.router = createRouter({ map: this.map, obstacles: this.obstacles });
    this.carrier = new Carrier(this.map);
    this.sampleTasks = Array.isArray(sampleTasks) ? sampleTasks : null;
    this.algorithm = config.kPlanner ?? 'bfs';
    this.running = false;
    this.stopReason = null;
    this.auto = { active: false, round: 0, rounds: 0 };
    this._autoSnapshot = null;
    this._roundsDone = 0;
    this._runMode = null;
    this.events = [];
    this.listeners = [];
    this._seq = 0;

    this.scheduler = new Scheduler({
      queue: this.queue,
      map: this.map,
      router: this.router,
      carrier: this.carrier,
      config,
      emit: (event) => this._recordEvent(event),
      onRecord: (record) => this._onRecord(record),
    });
    this.scheduler.setAlgorithm(this.algorithm);

    if (Array.isArray(tasks) && tasks.length > 0) this.enqueue(tasks);
  }

  // ---------- 事件 ----------

  _recordEvent(event) {
    event.seq = (this._seq += 1);
    this.events.push(event);
    if (this.events.length > kMaxEventsInMemory) {
      this.events.splice(0, this.events.length - kMaxEventsInMemory);
    }
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // 订阅者异常不影响引擎
      }
    }
    return event;
  }

  _emit(type, { taskId = null, message = '' } = {}) {
    return this._recordEvent({ seq: 0, tick: this.scheduler.tickCount, type, taskId, message });
  }

  _onRecord(record) {
    // 终态记录已由 Scheduler 推入 scheduler.records；DB-05 在这里接 store.saveRecord
  }

  /**
   * 订阅事件（可选）。
   * @param {(event:object)=>void} listener
   * @returns {()=>void} 取消订阅
   */
  on(listener) {
    if (typeof listener !== 'function') return () => {};
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((item) => item !== listener);
    };
  }

  // ---------- 任务录入 ----------

  /**
   * 批量或单条录入任务。
   * @returns {{added:string[], duplicates:Array<object>, rejected:Array<{index:number,reason:string}>, queueSize:number}}
   */
  enqueue(taskOrTasks) {
    const list = Array.isArray(taskOrTasks) ? taskOrTasks : [taskOrTasks];
    const added = [];
    const duplicates = [];
    const rejected = [];

    list.forEach((task, index) => {
      const result = this.queue.enqueue(task);
      if (result.added) {
        added.push(result.task.id);
        this._emit('TASK_ENQUEUED', {
          taskId: result.task.id,
          message: `任务 ${result.task.id} 入队（${result.task.priority}）`,
        });
      } else if (result.reason === 'DUPLICATE') {
        const id = task && typeof task.id === 'string' ? task.id : null;
        duplicates.push({
          index,
          id,
          reason: 'DUPLICATE',
          duplicateOf: result.duplicateOf,
          upgraded: result.upgraded === true,
        });
        this._emit('TASK_REJECTED', {
          taskId: id,
          message: result.upgraded
            ? `任务 ${id} 与 ${result.duplicateOf} 重复，已提升优先级为 ${task.priority}`
            : `任务 ${id} 与 ${result.duplicateOf} 重复，已忽略`,
        });
      } else {
        const id = task && typeof task.id === 'string' ? task.id : null;
        rejected.push({ index, reason: result.reason });
        this._emit('TASK_REJECTED', { taskId: id, message: `任务被拒绝：${result.reason}` });
      }
    });

    return { added, duplicates, rejected, queueSize: this.queue.size() };
  }

  /**
   * 批量录入示例任务集（sampleTasks 由调用方读 data/tasks/sample-tasks.json 后传入）。
   * @returns {{ok:true, added:string[], duplicates:Array<object>, rejected:Array<object>, queueSize:number} | {ok:false, reason:'SAMPLE_MISSING'}}
   */
  loadSampleTasks() {
    if (!this.sampleTasks) return { ok: false, reason: 'SAMPLE_MISSING' };
    return { ok: true, ...this.enqueue(this.sampleTasks) };
  }

  // ---------- 运行控制 ----------

  isRunning() {
    return this.running;
  }

  getAlgorithm() {
    return this.algorithm;
  }

  /**
   * 开始手动运行：仅置 running=true（由 server 定时器每 kStepMs 调 tick()）。
   * @returns {{ok:true, running:true} | {ok:false, reason:'QUEUE_EMPTY'|'ALREADY_RUNNING'}}
   */
  start() {
    if (this.running) return { ok: false, reason: 'ALREADY_RUNNING' };
    if (this.queue.isEmpty() && this.scheduler.currentTask === null) {
      return { ok: false, reason: 'QUEUE_EMPTY' };
    }
    this.running = true;
    this.stopReason = null;
    this._runMode = 'manual';
    this.auto = { active: false, round: 0, rounds: 0 };
    this._roundsDone = 0;
    this._emit('RUN_STARTED', { message: `开始运行（手动，算法 ${this.algorithm}）` });
    return { ok: true, running: true };
  }

  /**
   * 自动调度：快照当前队列任务集，每轮重装，跑满 rounds 轮自动停（ROUNDS_DONE）。
   * @returns {{ok:true, running:true, auto:{rounds:number, round:number}} | {ok:false, reason:string}}
   */
  startAuto({ rounds, algorithm } = {}) {
    if (!Number.isInteger(rounds) || rounds < 1 || rounds > kMaxRounds) {
      return { ok: false, reason: 'INVALID_ROUNDS' };
    }
    if (algorithm !== undefined && !kAlgorithms.includes(algorithm)) {
      return { ok: false, reason: 'INVALID_ALGORITHM' };
    }
    if (this.running) return { ok: false, reason: 'ALREADY_RUNNING' };
    if (this.scheduler.state !== 'IDLE') return { ok: false, reason: 'ALREADY_RUNNING' };
    if (this.queue.isEmpty()) return { ok: false, reason: 'QUEUE_EMPTY' };

    if (algorithm !== undefined) this.setAlgorithm(algorithm);

    this._autoSnapshot = this.queue.toSnapshot();
    this.auto = { active: true, round: 1, rounds };
    this.running = true;
    this.stopReason = null;
    this._runMode = 'auto';
    this._roundsDone = 0;
    this._emit('RUN_STARTED', { message: `开始运行（自动 ${rounds} 轮，算法 ${this.algorithm}）` });
    this._emit('AUTO_ROUND_START', { message: `自动调度第 1/${rounds} 轮开始` });
    return { ok: true, running: true, auto: { rounds, round: 1 } };
  }

  _stopInternal(reason) {
    const wasAuto = this.auto.active;
    const s = this.scheduler.getState();
    if (s.state === 'PLANNING' || s.state === 'EXECUTING' || s.state === 'AVOIDING') {
      this.scheduler.interrupt(reason);
    }
    this.running = false;
    this.stopReason = reason;
    this.auto = { active: false, round: this.auto.round, rounds: this.auto.rounds };
    if (this._runMode === 'manual' && reason === 'QUEUE_EMPTY') this._roundsDone = 1;
    if (wasAuto) {
      this._emit('AUTO_STOPPED', {
        message:
          reason === 'ROUNDS_DONE'
            ? `自动调度完成 ${this.auto.rounds} 轮，已停止`
            : `自动调度被中止（${reason}）`,
      });
    }
    this._emit('RUN_STOPPED', { message: `停止运行：${reason}` });
    return wasAuto;
  }

  /**
   * 停止 / 中止运行（自动调度中同样有效）。
   * @param {string} [reason]
   * @returns {{ok:true, stopReason:string} | {ok:false, reason:'NOT_RUNNING'}}
   */
  stop(reason = 'ABORTED') {
    if (!this.running) return { ok: false, reason: 'NOT_RUNNING' };
    const reasonText = typeof reason === 'string' && reason.trim() !== '' ? reason : 'ABORTED';
    this._stopInternal(reasonText);
    return { ok: true, stopReason: reasonText };
  }

  /**
   * 推进 1 tick：先走状态机，再处理自动停表 / 自动调度轮次切换。
   * @returns {object} Scheduler.getState() 轻量快照
   */
  tick() {
    this.scheduler.tick();
    if (this.running) this._afterTick();
    return this.scheduler.getState();
  }

  _afterTick() {
    const s = this.scheduler.getState();
    if (s.state !== 'IDLE' || !this.queue.isEmpty()) return;

    if (this.auto.active) {
      this._emit('AUTO_ROUND_END', { message: `自动调度第 ${this.auto.round}/${this.auto.rounds} 轮结束` });
      this._roundsDone += 1;
      if (this.auto.round >= this.auto.rounds) {
        this._stopInternal('ROUNDS_DONE');
        return;
      }
      this.auto.round += 1;
      const reloaded = this.queue.load(this._autoSnapshot);
      void reloaded;
      this._emit('AUTO_ROUND_START', { message: `自动调度第 ${this.auto.round}/${this.auto.rounds} 轮开始` });
      return;
    }

    // 手动运行：队列跑空且回到 IDLE → 自动停表
    this._stopInternal('QUEUE_EMPTY');
  }

  // ---------- 中断 / 障碍 / 算法 / 重置 ----------

  /**
   * 模拟异常中断：回 IDLE、记 lastError、写 ABORTED 记录。
   */
  interrupt(reason = 'MANUAL') {
    const result = this.scheduler.interrupt(reason);
    if (!result.ok) return result;
    return { ok: true, lastError: result.lastError };
  }

  _validObstacleCell(cell) {
    if (!isCell(cell)) return false;
    const { r, c } = cell;
    if (r < 0 || r >= this.map.rows || c < 0 || c >= this.map.cols) return false;
    if (!this.map.isWalkable(cell)) return false;
    if (this.map.isStation(this.map.get(r, c))) return false; // 站台不能当障碍
    const pos = this.carrier.reportState().pos;
    if (pos && pos.r === r && pos.c === c) return false; // 小车当前所在格不能当障碍
    return true;
  }

  getObstacles() {
    return [...this.obstacles]
      .map((key) => {
        const [r, c] = key.split(',').map(Number);
        return { r, c };
      })
      .sort((a, b) => a.r - b.r || a.c - b.c);
  }

  /**
   * 添加动态障碍（FR-E-05）。非法格返回 {ok:false, reason:'INVALID_CELL'}。
   */
  addObstacle(cell) {
    if (!this._validObstacleCell(cell)) return { ok: false, reason: 'INVALID_CELL' };
    this.obstacles.add(`${cell.r},${cell.c}`);
    return { ok: true, obstacles: this.getObstacles() };
  }

  /**
   * 移除动态障碍。
   */
  removeObstacle(cell) {
    if (!isCell(cell)) return { ok: false, reason: 'INVALID_CELL' };
    if (cell.r < 0 || cell.r >= this.map.rows || cell.c < 0 || cell.c >= this.map.cols) {
      return { ok: false, reason: 'INVALID_CELL' };
    }
    this.obstacles.delete(`${cell.r},${cell.c}`);
    return { ok: true, obstacles: this.getObstacles() };
  }

  /**
   * 切换寻路算法（'bfs' | 'astar'）；下一条规划起生效。
   */
  setAlgorithm(algorithm) {
    if (!kAlgorithms.includes(algorithm)) return { ok: false, reason: 'INVALID_ALGORITHM' };
    this.algorithm = algorithm;
    this.scheduler.setAlgorithm(algorithm);
    return { ok: true, algorithm };
  }

  /**
   * 清空内存态（任务/记录/事件/障碍），恢复初始状态；不清历史库。
   */
  reset() {
    if (this.running) this._stopInternal('ABORTED');
    this.running = false;
    this.stopReason = null;
    this._runMode = null;
    this.auto = { active: false, round: 0, rounds: 0 };
    this._autoSnapshot = null;
    this._roundsDone = 0;
    this.queue.load([]);
    this.obstacles.clear();
    this.carrier.reset();
    this.scheduler.reset();
    this.scheduler.setAlgorithm(this.algorithm);
    this.events = [];
    this._seq = 0;
    this._emit('RESET', { message: '已重置：清空任务、记录、事件与障碍（历史库不清）' });
  }

  // ---------- 快照 ----------

  /**
   * 完整状态快照（GET /api/state 的返回，看板唯一数据源；字段见蓝图 §3.5）。
   */
  getSnapshot() {
    const s = this.scheduler.getState();
    const carrier = this.carrier.reportState();
    return {
      tick: s.tick,
      running: this.running,
      stopReason: this.stopReason,
      state: s.state,
      stateLabel: s.stateLabel,
      algorithm: this.algorithm,
      currentTaskId: s.currentTaskId,
      progress: { done: s.progress.done, total: s.progress.total },
      completedCount: s.completedCount,
      failedCount: s.failedCount,
      abortedCount: s.abortedCount,
      queueSize: this.queue.size(),
      carrier: carrier.pos,
      path: this.scheduler.path.map((point) => ({ r: point.r, c: point.c })),
      map: { rows: this.map.rows, cols: this.map.cols, cells: this.map.cells.slice() },
      obstacles: this.getObstacles(),
      lastError: s.lastError,
      auto: { active: this.auto.active, round: this.auto.round, rounds: this.auto.rounds },
      queue: this.queue.list(),
      events: this.events.slice(-this.config.kEventsKeep),
      stats: summary(this.scheduler.records, { stepMs: this.config.kStepMs }),
    };
  }
}
