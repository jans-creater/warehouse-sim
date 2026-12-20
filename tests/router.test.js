// tests/router.test.js — FR-B-02 / Router BFS（蓝图 §5.4、§6、§11）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMap } from '../src/core/map.js';
import { createRouter } from '../src/core/router.js';

const kRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function defaultMap() {
  return loadMap(JSON.parse(readFileSync(path.join(kRepoRoot, 'data/maps/default.json'), 'utf8')));
}

/** 手动最短路断言工具：首尾、相邻曼哈顿距离 1、全程可走且不穿 '#'、不与障碍重合 */
function assertValidPath(map, result, start, goal, obstacles = new Set()) {
  assert.equal(result.ok, true);
  const { path: p } = result;
  assert.ok(Array.isArray(p) && p.length >= 1);
  assert.deepEqual(p[0], start);
  assert.deepEqual(p[p.length - 1], goal);
  assert.equal(result.steps, p.length - 1);
  assert.equal(result.explored > 0, true);
  assert.equal(typeof result.costMs, 'number');
  for (let i = 0; i < p.length; i += 1) {
    assert.equal(map.isWalkable(p[i]), true, `路径点 ${i} ${JSON.stringify(p[i])} 不可走`);
    assert.equal(obstacles.has(`${p[i].r},${p[i].c}`), false, `路径点 ${i} 落在障碍上`);
    if (i > 0) {
      const dist = Math.abs(p[i].r - p[i - 1].r) + Math.abs(p[i].c - p[i - 1].c);
      assert.equal(dist, 1, `第 ${i - 1}→${i} 步不是相邻格`);
    }
  }
}

test('T-001 沿首行直走：(0,0)→(0,11) 为 11 步 12 个路径点（与 V1 口径一致）', () => {
  const map = defaultMap();
  const { plan } = createRouter({ map });
  const res = plan({ r: 0, c: 0 }, { r: 0, c: 11 });

  assertValidPath(map, res, { r: 0, c: 0 }, { r: 0, c: 11 });
  assert.equal(res.steps, 11);
  assert.equal(res.path.length, 12);
  assert.equal(res.path.every((p) => p.r === 0), true);
});

test('相邻一步：(0,0)→(0,1) 只走 1 步', () => {
  const map = defaultMap();
  const { plan } = createRouter({ map });
  const res = plan({ r: 0, c: 0 }, { r: 0, c: 1 });

  assertValidPath(map, res, { r: 0, c: 0 }, { r: 0, c: 1 });
  assert.equal(res.steps, 1);
});

test('步数 = 手算最短路：对角 (0,0)→(9,11) 为 20 步（曼哈顿下界可达）', () => {
  const map = defaultMap();
  const { plan } = createRouter({ map });
  const res = plan({ r: 0, c: 0 }, { r: 9, c: 11 });

  assertValidPath(map, res, { r: 0, c: 0 }, { r: 9, c: 11 });
  assert.equal(res.steps, 9 + 11);
});

test('绕障正确：(1,3)→(2,0) 曼哈顿 4 被货架挡住，实际 6 步且不穿 #', () => {
  const map = defaultMap();
  const { plan } = createRouter({ map });
  const res = plan({ r: 1, c: 3 }, { r: 2, c: 0 });

  assertValidPath(map, res, { r: 1, c: 3 }, { r: 2, c: 0 });
  assert.equal(res.steps, 6);
  assert.equal(res.path.some((p) => map.get(p.r, p.c) === '#'), false);
});

test('起终点相同：返回单点路径、steps=0，不算失败', () => {
  const map = defaultMap();
  const { plan } = createRouter({ map });
  const res = plan({ r: 3, c: 3 }, { r: 3, c: 3 });

  assert.equal(res.ok, true);
  assert.deepEqual(res.path, [{ r: 3, c: 3 }]);
  assert.equal(res.steps, 0);
});

test('起点是障碍（静态 # 或动态障碍）→ BLOCKED_START', () => {
  const map = defaultMap();
  const resStatic = createRouter({ map }).plan({ r: 1, c: 1 }, { r: 0, c: 11 });
  assert.deepEqual(resStatic, { ok: false, reason: 'BLOCKED_START' });

  const resDynamic = createRouter({ map, obstacles: new Set(['0,0']) }).plan({ r: 0, c: 0 }, { r: 0, c: 11 });
  assert.deepEqual(resDynamic, { ok: false, reason: 'BLOCKED_START' });
});

test('终点是障碍（静态 # 或动态障碍）→ BLOCKED_GOAL', () => {
  const map = defaultMap();
  const resStatic = createRouter({ map }).plan({ r: 0, c: 0 }, { r: 1, c: 1 });
  assert.deepEqual(resStatic, { ok: false, reason: 'BLOCKED_GOAL' });

  const resDynamic = createRouter({ map, obstacles: new Set(['0,11']) }).plan({ r: 0, c: 0 }, { r: 0, c: 11 });
  assert.deepEqual(resDynamic, { ok: false, reason: 'BLOCKED_GOAL' });
});

test('越界 → OUT_OF_BOUNDS：起点/终点越界或非整数坐标', () => {
  const map = defaultMap();
  const { plan } = createRouter({ map });

  assert.equal(plan({ r: -1, c: 0 }, { r: 0, c: 11 }).reason, 'OUT_OF_BOUNDS');
  assert.equal(plan({ r: 0, c: 0 }, { r: 0, c: 12 }).reason, 'OUT_OF_BOUNDS');
  assert.equal(plan({ r: 0, c: 0 }, { r: 10, c: 11 }).reason, 'OUT_OF_BOUNDS');
  assert.equal(plan({ r: 0.5, c: 0 }, { r: 0, c: 11 }).reason, 'OUT_OF_BOUNDS');
});

test('不连通 → NO_PATH，只返回结果不抛异常（自建堵死图 + 动态障碍封路）', () => {
  // 自建图：S 与 G 之间被 # 完全隔开
  const walled = loadMap({ rows: 1, cols: 3, cells: ['S#G'] });
  const resWalled = createRouter({ map: walled }).plan({ r: 0, c: 0 }, { r: 0, c: 2 });
  assert.equal(resWalled.ok, false);
  assert.equal(resWalled.reason, 'NO_PATH');

  // 默认图上用动态障碍把 (0,0) 的两个出口都堵死
  const map = defaultMap();
  const blocked = createRouter({ map, obstacles: new Set(['0,1', '1,0']) });
  let res = null;
  assert.doesNotThrow(() => {
    res = blocked.plan({ r: 0, c: 0 }, { r: 9, c: 11 });
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'NO_PATH');
});

test('动态障碍：路线绕开障碍格 (0,5)，仍到达终点且不穿障碍', () => {
  const map = defaultMap();
  const obstacles = new Set(['0,5']);
  const { plan } = createRouter({ map, obstacles });
  const res = plan({ r: 0, c: 0 }, { r: 0, c: 11 });

  assertValidPath(map, res, { r: 0, c: 0 }, { r: 0, c: 11 }, obstacles);
  assert.equal(res.steps, 17, '绕过 (0,5) 需下行到第 3 行主通道再回第 0 行，手算 17 步');
  assert.equal(res.path.some((p) => p.r === 0 && p.c === 5), false);
});

test('确定性：同图同起终点两次调用路径完全一致；不修改地图与障碍集合', () => {
  const map = defaultMap();
  const obstacles = new Set(['0,5']);
  const router = createRouter({ map, obstacles });
  const a = router.plan({ r: 0, c: 0 }, { r: 9, c: 11 });
  const b = router.plan({ r: 0, c: 0 }, { r: 9, c: 11 });

  assert.equal(a.ok && b.ok, true);
  assert.deepEqual(a.path, b.path);
  assert.equal(a.steps, b.steps);
  assert.equal(obstacles.size, 1);
  assert.equal(map.cells[0], 'S..........G');
});

test('算法参数：缺省 bfs；传未支持的算法如实返回 UNSUPPORTED_ALGORITHM（A* 见 router-astar.test.js）', () => {
  const map = defaultMap();
  const router = createRouter({ map });
  const resDefault = router.plan({ r: 0, c: 0 }, { r: 0, c: 1 });
  assert.equal(resDefault.ok, true);

  const resUnknown = router.plan({ r: 0, c: 0 }, { r: 0, c: 1 }, { algorithm: 'dijkstra' });
  assert.deepEqual(resUnknown, { ok: false, reason: 'UNSUPPORTED_ALGORITHM' });
});
