// tests/router-astar.test.js — A*（FR-E-05 冲刺）单测：与 BFS 同步数 / 无解同样 NO_PATH / explored 有值
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadMap } from '../src/core/map.js';
import { createRouter } from '../src/core/router.js';

const mapData = JSON.parse(readFileSync(new URL('../data/maps/default.json', import.meta.url), 'utf8'));
const defaultMap = () => loadMap(mapData);

const pairs = [
  [{ r: 0, c: 0 }, { r: 0, c: 11 }],
  [{ r: 0, c: 0 }, { r: 9, c: 11 }],
  [{ r: 1, c: 3 }, { r: 2, c: 0 }],
  [{ r: 9, c: 0 }, { r: 0, c: 11 }],
  [{ r: 6, c: 3 }, { r: 3, c: 6 }],
  [{ r: 9, c: 11 }, { r: 0, c: 0 }],
];

function assertValidPath(map, start, goal, path, obstacles = new Set()) {
  assert.deepEqual(path[0], start, '路径起点 = start');
  assert.deepEqual(path.at(-1), goal, '路径终点 = goal');
  for (let i = 0; i < path.length; i += 1) {
    const p = path[i];
    assert.ok(map.isWalkable(p), `路径点 (${p.r},${p.c}) 应可走`);
    assert.ok(!obstacles.has(`${p.r},${p.c}`), `路径点 (${p.r},${p.c}) 不应是动态障碍`);
    if (i > 0) {
      const step = Math.abs(p.r - path[i - 1].r) + Math.abs(p.c - path[i - 1].c);
      assert.equal(step, 1, '相邻两步曼哈顿距离为 1');
    }
  }
}

test('A* 与 BFS 步数一致（默认图多组起终点 + 动态障碍）', () => {
  const map = defaultMap();
  const obstacles = new Set(['0,5']);
  const router = createRouter({ map, obstacles });

  for (const [start, goal] of pairs) {
    const bfs = router.plan(start, goal, { algorithm: 'bfs' });
    const astar = router.plan(start, goal, { algorithm: 'astar' });
    assert.equal(bfs.ok, true, `BFS 应可达 (${start.r},${start.c})→(${goal.r},${goal.c})`);
    assert.equal(astar.ok, true, `A* 应可达 (${start.r},${start.c})→(${goal.r},${goal.c})`);
    assert.equal(astar.steps, bfs.steps, `(${start.r},${start.c})→(${goal.r},${goal.c}) 步数应与 BFS 相同`);
    assert.equal(astar.steps, astar.path.length - 1);
    assertValidPath(map, start, goal, bfs.path, obstacles);
    assertValidPath(map, start, goal, astar.path, obstacles);
  }

  // 手算对照：(1,3)→(2,0) 曼哈顿 4 被货架挡住，最短路 6 步；绕障碍 (0,5) 的 (0,0)→(0,11) 为 17 步
  assert.equal(router.plan({ r: 1, c: 3 }, { r: 2, c: 0 }, { algorithm: 'astar' }).steps, 6);
  assert.equal(router.plan({ r: 0, c: 0 }, { r: 0, c: 11 }, { algorithm: 'astar' }).steps, 17);
});

test('无解同样返回 NO_PATH 且不抛异常（堵死图 + 默认图封死出口）', () => {
  const deadMap = loadMap({ rows: 1, cols: 3, cells: ['S#G'] });
  const deadRouter = createRouter({ map: deadMap });
  const dead = deadRouter.plan({ r: 0, c: 0 }, { r: 0, c: 2 }, { algorithm: 'astar' });
  assert.equal(dead.ok, false);
  assert.equal(dead.reason, 'NO_PATH');
  assert.equal(dead.explored, 1);
  assert.equal(typeof dead.costMs, 'number');

  const map = defaultMap();
  const blockedRouter = createRouter({ map, obstacles: new Set(['0,1', '1,0']) });
  const res = blockedRouter.plan({ r: 0, c: 0 }, { r: 0, c: 11 }, { algorithm: 'astar' });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'NO_PATH');
  assert.ok(res.explored >= 1, '无解时也应报告扩展过的节点数');
  assert.equal(typeof res.costMs, 'number');
  const bfsRes = blockedRouter.plan({ r: 0, c: 0 }, { r: 0, c: 11 }, { algorithm: 'bfs' });
  assert.equal(bfsRes.ok, false);
  assert.equal(bfsRes.reason, 'NO_PATH');
});

test('explored 有返回且 A* 在默认图上通常少于 BFS；边界与失败码与 BFS 一致；结果确定可复现', () => {
  const map = defaultMap();
  const router = createRouter({ map });

  const bfs = router.plan({ r: 0, c: 0 }, { r: 9, c: 11 }, { algorithm: 'bfs' });
  const astar = router.plan({ r: 0, c: 0 }, { r: 9, c: 11 }, { algorithm: 'astar' });
  assert.ok(Number.isInteger(astar.explored) && astar.explored >= 1, 'explored 应为正整数');
  assert.ok(astar.explored <= map.rows * map.cols);
  assert.ok(astar.explored <= bfs.explored, `A* 扩展节点数 ${astar.explored} 不应多于 BFS ${bfs.explored}`);
  assert.equal(typeof astar.costMs, 'number');
  assert.ok(astar.costMs >= 0);

  // 结果确定：同一输入连续两次路径完全一致
  const again = router.plan({ r: 0, c: 0 }, { r: 9, c: 11 }, { algorithm: 'astar' });
  assert.deepEqual(again.path, astar.path);
  assert.equal(again.explored, astar.explored);

  // 起终点相同：单点路径，不算失败
  const same = router.plan({ r: 3, c: 3 }, { r: 3, c: 3 }, { algorithm: 'astar' });
  assert.equal(same.ok, true);
  assert.deepEqual(same.path, [{ r: 3, c: 3 }]);
  assert.equal(same.steps, 0);
  assert.equal(same.explored, 1);
  assert.equal(typeof same.costMs, 'number');

  // 失败码与 BFS 同口径
  assert.equal(router.plan({ r: -1, c: 0 }, { r: 0, c: 1 }, { algorithm: 'astar' }).reason, 'OUT_OF_BOUNDS');
  assert.equal(router.plan({ r: 1, c: 1 }, { r: 0, c: 1 }, { algorithm: 'astar' }).reason, 'BLOCKED_START');
  assert.equal(router.plan({ r: 0, c: 1 }, { r: 1, c: 1 }, { algorithm: 'astar' }).reason, 'BLOCKED_GOAL');
  assert.equal(router.plan({ r: 0, c: 0 }, { r: 0, c: 1 }, { algorithm: 'dijkstra' }).reason, 'UNSUPPORTED_ALGORITHM');

  // 动态障碍：A* 绕开障碍 (0,5)
  const obs = new Set(['0,5']);
  const withObstacle = createRouter({ map, obstacles: obs });
  const res = withObstacle.plan({ r: 0, c: 0 }, { r: 0, c: 11 }, { algorithm: 'astar' });
  assert.equal(res.ok, true);
  assert.equal(res.steps, 17);
  assertValidPath(map, { r: 0, c: 0 }, { r: 0, c: 11 }, res.path, obs);
});
