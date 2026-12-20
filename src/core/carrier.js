// src/core/carrier.js — Carrier（骑行单元，仿真实现；FR-B-03）
// 契约见 docs/plan/技术方案蓝图.md §5.5：
//   new Carrier(map) / assign(path) / step() / reportState() / nextPosition() / interrupt()
// 纯逻辑：只保存"当前位置 + 当前路径 + 走到第几个点"，不读时钟、不碰文件。
// 换真实小车时新建 carrierHardware.js 实现同名方法即可（Scheduler 只依赖这组方法）。

function isPoint(point) {
  return point !== null && typeof point === 'object' && Number.isInteger(point.r) && Number.isInteger(point.c);
}

export class Carrier {
  /**
   * @param {import('./map.js').GridMap} map
   */
  constructor(map) {
    if (!map || typeof map.isWalkable !== 'function') {
      throw new TypeError('Carrier: map 必须是 loadMap() 返回的 GridMap');
    }
    this.map = map;
    this.pos = null; // 初始位置 null（还没接过任务）
    this.path = [];
    this.index = 0;
  }

  /**
   * 接收一条路径：放到起点 path[0]，index 归 0。
   * @param {Array<{r:number,c:number}>} path
   * @returns {{ok:true} | {ok:false, reason:'NO_PATH'|'INVALID_PATH'}}
   */
  assign(path) {
    if (!Array.isArray(path) || path.length === 0) {
      return { ok: false, reason: 'NO_PATH' };
    }
    for (const point of path) {
      if (!isPoint(point) || !this.map.isWalkable(point)) {
        return { ok: false, reason: 'INVALID_PATH' };
      }
    }
    this.path = path.map((point) => ({ r: point.r, c: point.c }));
    this.index = 0;
    this.pos = { r: this.path[0].r, c: this.path[0].c };
    return { ok: true };
  }

  /**
   * 沿路径前进一步（index + 1）。
   * @returns {{ok:true, pos:{r:number,c:number}, done:number, total:number} | {ok:false, reason:'NO_PATH'|'AT_GOAL'}}
   */
  step() {
    if (this.path.length === 0) {
      return { ok: false, reason: 'NO_PATH' };
    }
    if (this.index >= this.path.length - 1) {
      return { ok: false, reason: 'AT_GOAL' };
    }
    this.index += 1;
    const point = this.path[this.index];
    this.pos = { r: point.r, c: point.c };
    return { ok: true, pos: { ...this.pos }, done: this.index + 1, total: this.path.length };
  }

  /**
   * 看板 / 事件用状态：done = 已走过的路径点数（含起点）= index + 1。
   * @returns {{pos:{r:number,c:number}|null, index:number, done:number, total:number, moving:boolean}}
   */
  reportState() {
    const total = this.path.length;
    return {
      pos: this.pos ? { ...this.pos } : null,
      index: this.index,
      done: total === 0 ? 0 : this.index + 1,
      total,
      moving: total > 0 && this.index < total - 1,
    };
  }

  /**
   * 下一步目标格；没有路径或已到终点返回 null。
   * @returns {{r:number,c:number}|null}
   */
  nextPosition() {
    if (this.path.length === 0 || this.index >= this.path.length - 1) return null;
    const point = this.path[this.index + 1];
    return { r: point.r, c: point.c };
  }

  /**
   * 异常中断：清空当前路径，位置保留（小车停在原地）。
   */
  interrupt() {
    this.path = [];
    this.index = 0;
  }

  /**
   * 重置到初始状态（引擎 reset 用）：位置也清空。
   */
  reset() {
    this.path = [];
    this.index = 0;
    this.pos = null;
  }
}
