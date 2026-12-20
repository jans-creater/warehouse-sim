// tests/map.test.js — FR-B-02 / GridMap（蓝图 §5.3、§11）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMap } from '../src/core/map.js';

const kRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadDefaultMap() {
  const mapObj = JSON.parse(readFileSync(path.join(kRepoRoot, 'data/maps/default.json'), 'utf8'));
  return loadMap(mapObj);
}

test('加载默认图：12×10、可走 72 格，S/G 位置与字符画一致', () => {
  const map = loadDefaultMap();
  assert.equal(map.rows, 10);
  assert.equal(map.cols, 12);
  assert.equal(map.cells.length, 10);
  assert.equal(map.cells.every((row) => row.length === 12), true);

  let walkable = 0;
  for (let r = 0; r < map.rows; r += 1) {
    for (let c = 0; c < map.cols; c += 1) {
      if (map.isWalkable({ r, c })) walkable += 1;
    }
  }
  assert.equal(walkable, 72);

  assert.deepEqual(map.getStartPositions(), [{ r: 0, c: 0 }, { r: 9, c: 0 }]);
  assert.deepEqual(map.getGoalPositions(), [{ r: 0, c: 11 }, { r: 9, c: 11 }]);
});

test('越界与非法坐标不可走：负坐标、超出 cols/rows、非整数、非对象', () => {
  const map = loadDefaultMap();
  assert.equal(map.isWalkable({ r: -1, c: 0 }), false);
  assert.equal(map.isWalkable({ r: 0, c: -1 }), false);
  assert.equal(map.isWalkable({ r: 10, c: 0 }), false);
  assert.equal(map.isWalkable({ r: 0, c: 12 }), false);
  assert.equal(map.isWalkable({ r: 1.5, c: 0 }), false);
  assert.equal(map.isWalkable({ r: '0', c: 0 }), false);
  assert.equal(map.isWalkable(null), false);
});

test('"#" 不可走；"." / "S" / "G" 可走', () => {
  const map = loadDefaultMap();
  // 第 1 行 ".##.##.####." → (1,1)、(1,4) 等是货架
  assert.equal(map.isWalkable({ r: 1, c: 1 }), false);
  assert.equal(map.isWalkable({ r: 1, c: 4 }), false);
  assert.equal(map.isWalkable({ r: 7, c: 10 }), false);
  // 通道
  assert.equal(map.isWalkable({ r: 0, c: 1 }), true);
  assert.equal(map.isWalkable({ r: 3, c: 5 }), true);
  // 站台
  assert.equal(map.isWalkable({ r: 0, c: 0 }), true); // S
  assert.equal(map.isWalkable({ r: 0, c: 11 }), true); // G
  assert.equal(map.isWalkable({ r: 9, c: 0 }), true); // S
  assert.equal(map.isWalkable({ r: 9, c: 11 }), true); // G
});

test('四邻域：不含对角线，顺序固定为上→右→下→左，且只含可走格', () => {
  const map = loadDefaultMap();

  // (3,3) 在横向主通道上，四个方向都可走
  const center = map.neighbors({ r: 3, c: 3 });
  assert.deepEqual(center, [
    { r: 2, c: 3 },
    { r: 3, c: 4 },
    { r: 4, c: 3 },
    { r: 3, c: 2 },
  ]);
  for (const n of center) {
    assert.equal(Math.abs(n.r - 3) + Math.abs(n.c - 3), 1, '不得含对角线');
  }

  // 障碍过滤：(1,3) 上、下可走，右 (1,4) 与左 (1,2) 是 '#'
  assert.deepEqual(map.neighbors({ r: 1, c: 3 }), [
    { r: 0, c: 3 },
    { r: 2, c: 3 },
  ]);

  // 边界过滤：(0,0) 只有右、下
  assert.deepEqual(map.neighbors({ r: 0, c: 0 }), [
    { r: 0, c: 1 },
    { r: 1, c: 0 },
  ]);

  // 不可走/越界点没有邻居
  assert.deepEqual(map.neighbors({ r: 1, c: 1 }), []);
  assert.deepEqual(map.neighbors({ r: -1, c: 0 }), []);
});

test('isStation：S/G 为站台，./# 不是', () => {
  const map = loadDefaultMap();
  assert.equal(map.isStation('S'), true);
  assert.equal(map.isStation('G'), true);
  assert.equal(map.isStation('.'), false);
  assert.equal(map.isStation('#'), false);
  assert.equal(map.isStation(undefined), false);
});

test('loadMap 校验非法地图抛 TypeError：行列数不符、非法字符、非对象', () => {
  assert.throws(() => loadMap(null), TypeError);
  assert.throws(() => loadMap('S.G'), TypeError);
  assert.throws(() => loadMap({ rows: 1, cols: 3, cells: ['S..', 'G..'] }), TypeError); // 行数不符
  assert.throws(() => loadMap({ rows: 1, cols: 4, cells: ['S..'] }), TypeError); // 列数不符
  assert.throws(() => loadMap({ rows: 1, cols: 3, cells: ['S.X'] }), TypeError); // 非法字符
  assert.throws(() => loadMap({ rows: 0, cols: 3, cells: [] }), TypeError); // 行数非正
  assert.throws(() => loadMap({ rows: 1, cols: 3, cells: [123] }), TypeError); // 非字符串行
});

test('loadMap 返回不可变对象：改不动 rows/cells，get() 越界返回 undefined', () => {
  const map = loadDefaultMap();
  assert.throws(() => {
    map.rows = 99;
  }, TypeError);
  assert.equal(map.get(0, 0), 'S');
  assert.equal(map.get(0, 11), 'G');
  assert.equal(map.get(1, 1), '#');
  assert.equal(map.get(10, 0), undefined);
  assert.equal(map.get(0, 12), undefined);
});
