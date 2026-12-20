// src/core/map.js — GridMap（FR-B-02：地图建模）
// 纯逻辑：把 {rows, cols, cells} 字符画校验并包装成可查询的栅格地图。
// 字符约定（蓝图 §3.2）：'#' 障碍（货架/墙）；'.' 通道；'S' 拣货站；'G' 打包站（S/G 均可走）。
// 加载非法地图抛 TypeError（配置错误属启动期错误，应当早失败，见蓝图 §5.3）；查询方法一律不抛。
const kCellChars = new Set(['#', '.', 'S', 'G']);
const kNeighborDeltas = Object.freeze([
  [-1, 0], // 上
  [0, 1], // 右
  [1, 0], // 下
  [0, -1], // 左
]);

function isInt(value) {
  return Number.isInteger(value);
}

export class GridMap {
  constructor(mapObj) {
    if (mapObj === null || typeof mapObj !== 'object' || Array.isArray(mapObj)) {
      throw new TypeError('loadMap: 入参应为 {rows, cols, cells} 对象');
    }
    const { rows, cols, cells } = mapObj;

    if (!isInt(rows) || rows < 1) throw new TypeError(`loadMap: rows 应为正整数，收到 ${rows}`);
    if (!isInt(cols) || cols < 1) throw new TypeError(`loadMap: cols 应为正整数，收到 ${cols}`);
    if (!Array.isArray(cells)) throw new TypeError('loadMap: cells 应为字符串数组');
    if (cells.length !== rows) {
      throw new TypeError(`loadMap: cells 应有 ${rows} 行，实际 ${cells.length} 行`);
    }

    for (let r = 0; r < rows; r += 1) {
      const row = cells[r];
      if (typeof row !== 'string') throw new TypeError(`loadMap: cells[${r}] 应为字符串`);
      if ([...row].length !== cols) {
        throw new TypeError(`loadMap: cells[${r}] 应有 ${cols} 列，实际 ${[...row].length} 列`);
      }
      for (let c = 0; c < cols; c += 1) {
        const ch = row[c];
        if (!kCellChars.has(ch)) {
          throw new TypeError(`loadMap: cells[${r}][${c}] 含非法字符 "${ch}"（只允许 # . S G）`);
        }
      }
    }

    this.rows = rows;
    this.cols = cols;
    this.cells = Object.freeze(cells.slice());
    Object.freeze(this);
  }

  /** 取格子的原始字符；越界返回 undefined */
  get(r, c) {
    if (!isInt(r) || !isInt(c) || r < 0 || r >= this.rows || c < 0 || c >= this.cols) return undefined;
    return this.cells[r][c];
  }

  /** 该格是否可走：在界内且不是 '#' */
  isWalkable(point) {
    if (point === null || typeof point !== 'object') return false;
    const { r, c } = point;
    if (!isInt(r) || !isInt(c)) return false;
    if (r < 0 || r >= this.rows || c < 0 || c >= this.cols) return false;
    return this.cells[r][c] !== '#';
  }

  /**
   * 四邻域中可走的格子，顺序固定：上 → 右 → 下 → 左（保证 BFS 结果确定、可复现）。
   * 入参本身不可走时返回空数组。
   */
  neighbors(point) {
    if (!this.isWalkable(point)) return [];
    const { r, c } = point;
    const out = [];
    for (const [dr, dc] of kNeighborDeltas) {
      const next = { r: r + dr, c: c + dc };
      if (this.isWalkable(next)) out.push(next);
    }
    return out;
  }

  /** 是否站台字符（S 拣货站 / G 打包站） */
  isStation(ch) {
    return ch === 'S' || ch === 'G';
  }

  /** 所有可站立点（'S' 或 'G'）：按行优先顺序返回 */
  getStationPositions() {
    const out = [];
    for (let r = 0; r < this.rows; r += 1) {
      for (let c = 0; c < this.cols; c += 1) {
        if (this.isStation(this.cells[r][c])) out.push({ r, c });
      }
    }
    return out;
  }

  /** 所有拣货站 'S' 坐标（行优先） */
  getStartPositions() {
    const out = [];
    for (let r = 0; r < this.rows; r += 1) {
      for (let c = 0; c < this.cols; c += 1) {
        if (this.cells[r][c] === 'S') out.push({ r, c });
      }
    }
    return out;
  }

  /** 所有打包站 'G' 坐标（行优先） */
  getGoalPositions() {
    const out = [];
    for (let r = 0; r < this.rows; r += 1) {
      for (let c = 0; c < this.cols; c += 1) {
        if (this.cells[r][c] === 'G') out.push({ r, c });
      }
    }
    return out;
  }
}

/**
 * 校验并加载地图（蓝图 §5.3）。
 * @param {{rows:number, cols:number, cells:string[]}} mapObj
 * @returns {GridMap}
 */
export function loadMap(mapObj) {
  return new GridMap(mapObj);
}
