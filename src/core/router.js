// src/core/router.js — Router（FR-B-02：BFS 最短路径规划；FR-E-05：A* 双算法）
// 契约见 docs/plan/技术方案蓝图.md §5.4、§6：
//   createRouter({map, obstacles?}) → { plan }
//   plan(start, goal, opts?) → {ok:true, path, steps, explored, costMs} | {ok:false, reason}
// 失败一律返回值表达、不 throw：OUT_OF_BOUNDS / BLOCKED_START / BLOCKED_GOAL / NO_PATH。
// SAME_POINT 不算失败：返回 path:[start]、steps:0。
// 纯逻辑：不读时钟以外的外部状态（costMs 用 performance.now() 仅作统计，不影响路径）。
import { CONFIG } from './constants.js';

/** 把障碍集合统一成 Set<"r,c">：Set<"r,c"> 直接复用引用（动态增删立刻生效），数组则转成新 Set */
function toObstacleKeys(obstacles) {
  if (obstacles instanceof Set) return obstacles;
  const keys = new Set();
  if (!obstacles) return keys;

  const add = (item) => {
    if (typeof item === 'string') {
      keys.add(item);
    } else if (item !== null && typeof item === 'object' && Number.isInteger(item.r) && Number.isInteger(item.c)) {
      keys.add(`${item.r},${item.c}`);
    }
  };

  if (obstacles instanceof Set || Array.isArray(obstacles)) {
    for (const item of obstacles) add(item);
  }
  return keys;
}

function roundMs(ms) {
  return Number(ms.toFixed(4));
}

function cellKey(point) {
  return `${point.r},${point.c}`;
}

/**
 * 创建路由器（蓝图 §5.4）。
 * @param {{map: import('./map.js').GridMap, obstacles?: Set<string> | Array<{r:number,c:number}>}} options
 * @returns {{plan: Function}}
 */
export function createRouter({ map, obstacles } = {}) {
  if (!map || typeof map.isWalkable !== 'function' || typeof map.neighbors !== 'function') {
    throw new TypeError('createRouter: map 必须是 loadMap() 返回的 GridMap');
  }

  const obstacleKeys = toObstacleKeys(obstacles);
  const { rows, cols } = map;

  const inBounds = (point) =>
    point !== null &&
    typeof point === 'object' &&
    Number.isInteger(point.r) &&
    Number.isInteger(point.c) &&
    point.r >= 0 &&
    point.r < rows &&
    point.c >= 0 &&
    point.c < cols;

  const isBlocked = (point) => !map.isWalkable(point) || obstacleKeys.has(cellKey(point));

  /** BFS：队列按层扩展，首次到达终点即最短步数；邻居顺序取自 map.neighbors（上右下左） */
  function bfs(start, goal) {
    const total = rows * cols;
    const visited = new Uint8Array(total);
    const parent = new Int32Array(total).fill(-1);
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;

    const toIndex = (p) => p.r * cols + p.c;
    const startIndex = toIndex(start);
    const goalIndex = toIndex(goal);

    visited[startIndex] = 1;
    queue[tail++] = startIndex;

    let explored = 0;
    let found = false;

    while (head < tail) {
      const current = queue[head++];
      explored += 1;
      if (current === goalIndex) {
        found = true;
        break;
      }

      const currentPoint = { r: Math.floor(current / cols), c: current % cols };
      for (const next of map.neighbors(currentPoint)) {
        if (obstacleKeys.has(cellKey(next))) continue; // 动态障碍：跳过
        const nextIndex = toIndex(next);
        if (visited[nextIndex]) continue;
        visited[nextIndex] = 1;
        parent[nextIndex] = current;
        queue[tail++] = nextIndex;
      }
    }

    if (!found) return { explored, path: null };

    const path = [];
    let cursor = goalIndex;
    while (cursor !== -1) {
      path.push({ r: Math.floor(cursor / cols), c: cursor % cols });
      cursor = parent[cursor];
    }
    path.reverse();
    return { explored, path };
  }

  /**
   * A*（FR-E-05 冲刺）：f = g + h，h 为曼哈顿距离；f 并列取 h 小，再并列取索引小（结果确定可复现）。
   * 同样四邻域 + 动态障碍跳过，最短步数与 BFS 一致；差别在 explored（扩展节点数）与耗时。
   */
  function astar(start, goal) {
    const total = rows * cols;
    const kInfinity = 1 << 30;
    const gScore = new Int32Array(total).fill(kInfinity);
    const parent = new Int32Array(total).fill(-1);
    const closed = new Uint8Array(total);
    const toIndex = (p) => p.r * cols + p.c;
    const startIndex = toIndex(start);
    const goalIndex = toIndex(goal);
    const heuristic = (index) => {
      const r = Math.floor(index / cols);
      const c = index % cols;
      return Math.abs(r - goal.r) + Math.abs(c - goal.c);
    };

    const open = [startIndex];
    gScore[startIndex] = 0;
    let explored = 0;

    while (open.length > 0) {
      // 线性选最小 f：地图 ≤ 120 格，无需堆；比较规则 (f, h, index) 保证确定性
      let bestPos = 0;
      let bestF = gScore[open[0]] + heuristic(open[0]);
      let bestH = heuristic(open[0]);
      for (let i = 1; i < open.length; i += 1) {
        const index = open[i];
        const f = gScore[index] + heuristic(index);
        const h = heuristic(index);
        if (f < bestF || (f === bestF && (h < bestH || (h === bestH && index < open[bestPos])))) {
          bestPos = i;
          bestF = f;
          bestH = h;
        }
      }
      const current = open.splice(bestPos, 1)[0];
      if (closed[current]) continue;
      closed[current] = 1;
      explored += 1;

      if (current === goalIndex) {
        const path = [];
        let cursor = goalIndex;
        while (cursor !== -1) {
          path.push({ r: Math.floor(cursor / cols), c: cursor % cols });
          cursor = parent[cursor];
        }
        path.reverse();
        return { explored, path };
      }

      const currentPoint = { r: Math.floor(current / cols), c: current % cols };
      for (const next of map.neighbors(currentPoint)) {
        if (obstacleKeys.has(cellKey(next))) continue;
        const nextIndex = toIndex(next);
        if (closed[nextIndex]) continue;
        const tentative = gScore[current] + 1;
        if (tentative < gScore[nextIndex]) {
          gScore[nextIndex] = tentative;
          parent[nextIndex] = current;
          if (!open.includes(nextIndex)) open.push(nextIndex);
        }
      }
    }

    return { explored, path: null };
  }

  /**
   * 规划从 start 到 goal 的最短路径。
   * @param {{r:number,c:number}} start
   * @param {{r:number,c:number}} goal
   * @param {{algorithm?: 'bfs'|'astar'}} [opts]
   */
  function plan(start, goal, opts = {}) {
    const algorithm = opts.algorithm ?? CONFIG.kPlanner;
    const t0 = performance.now();

    if (algorithm !== 'bfs' && algorithm !== 'astar') {
      // 未支持的算法如实返回，不悄悄回退到 BFS
      return { ok: false, reason: 'UNSUPPORTED_ALGORITHM' };
    }

    if (!inBounds(start) || !inBounds(goal)) {
      return { ok: false, reason: 'OUT_OF_BOUNDS' };
    }
    if (isBlocked(start)) {
      return { ok: false, reason: 'BLOCKED_START' };
    }
    if (isBlocked(goal)) {
      return { ok: false, reason: 'BLOCKED_GOAL' };
    }

    if (start.r === goal.r && start.c === goal.c) {
      return {
        ok: true,
        path: [{ r: start.r, c: start.c }],
        steps: 0,
        explored: 1,
        costMs: roundMs(performance.now() - t0),
      };
    }

    const { explored, path } = algorithm === 'astar' ? astar(start, goal) : bfs(start, goal);
    if (path === null) {
      return { ok: false, reason: 'NO_PATH', explored, costMs: roundMs(performance.now() - t0) };
    }

    return {
      ok: true,
      path,
      steps: path.length - 1,
      explored,
      costMs: roundMs(performance.now() - t0),
    };
  }

  // Scheduler 判断"下一步是否被临时障碍占用"用：地图不可走或命中动态障碍都算被占
  return { plan, isBlocked };
}
