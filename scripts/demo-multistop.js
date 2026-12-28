// scripts/demo-multistop.js — FR-E-02 多站点路线演示（离线跑示例任务，不启动 HTTP、不落库）
// 用法：npm run demo:multistop   （可加 --astar 切换算法；可加 --obstacle=r,c 在运行中注入一次障碍）
// 输出：每条任务的途经站顺序、路径步数（与逐段参考值核对）、到站事件、终态记录。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from '../src/core/constants.js';
import { SimEngine } from '../src/core/simEngine.js';
import { loadMap } from '../src/core/map.js';
import { createRouter } from '../src/core/router.js';

const kRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mapObj = JSON.parse(readFileSync(path.join(kRoot, 'data', 'maps', 'default.json'), 'utf8'));
const sampleTasks = JSON.parse(readFileSync(path.join(kRoot, 'data', 'tasks', 'sample-multistop.json'), 'utf8'));

const args = new Set(process.argv.slice(2));
const algorithm = args.has('--astar') ? 'astar' : 'bfs';
const obstacleArg = [...args].find((a) => a.startsWith('--obstacle='));
const obstacle = obstacleArg
  ? obstacleArg.slice('--obstacle='.length).split(',').map(Number)
  : null;

const engine = new SimEngine({ config: CONFIG, mapObj, sampleTasks });
engine.setAlgorithm(algorithm);
engine.loadSampleTasks();
const accepted = engine.getSnapshot().queue;
console.log(`FR-E-02 多站点路线演示：${accepted.length} 条示例任务，算法 ${algorithm}${obstacle ? `，运行中在 (${obstacle[0]},${obstacle[1]}) 注入障碍` : ''}\n`);

for (const t of accepted) {
  console.log(`  ${t.id}  (${t.from.r},${t.from.c}) → 途经 [${t.stops.map((p) => `(${p.r},${p.c})`).join(' → ')}] → (${t.to.r},${t.to.c})  [${t.priority}]`);
}
console.log('');

// 参考核对：逐段调用 router.plan 的最短步数之和
const router = createRouter({ map: loadMap(mapObj) });
const reference = new Map();
for (const t of accepted) {
  let steps = 0;
  let points = 1;
  let prev = t.from;
  for (const target of [...t.stops, t.to]) {
    const res = router.plan(prev, target, { algorithm });
    steps += res.steps;
    points += res.path.length - 1;
    prev = target;
  }
  reference.set(t.id, { steps, points });
}

engine.start();
let injected = false;
let ticks = 0;
const stopEvents = [];
const types = ['STOP_ARRIVED', 'STOP_DEPARTED', 'YIELD_START', 'REPLANNED', 'YIELD_END', 'DWELL', 'TASK_DONE', 'PLAN_FAILED'];
engine.on((event) => {
  if (!types.includes(event.type)) return;
  if (event.type === 'STOP_ARRIVED' || event.type === 'STOP_DEPARTED' || event.type === 'YIELD_START' || event.type === 'REPLANNED') {
    stopEvents.push(event);
  }
});

while (engine.isRunning() && ticks < 5000) {
  if (obstacle && !injected && engine.getSnapshot().carrier) {
    const pos = engine.getSnapshot().carrier;
    if (pos.r === 3 && pos.c === 0) {
      const res = engine.addObstacle({ r: obstacle[0], c: obstacle[1] });
      console.log(`[tick ${ticks}] 注入动态障碍 (${obstacle[0]},${obstacle[1]}) → ${res.ok ? '成功' : res.reason}\n`);
      injected = true;
    }
  }
  engine.tick();
  ticks += 1;
}

console.log('到站 / 避让事件：');
for (const e of stopEvents) console.log(`  tick ${String(e.tick).padStart(3)}  ${e.type.padEnd(13)} ${e.taskId ?? '—'}  ${e.message}`);
console.log('');

console.log('终态记录：');
for (const r of engine.scheduler.records) {
  const ref = reference.get(r.taskId);
  const ok = r.status === 'DONE' ? (r.pathPoints === ref.points ? '与逐段参考一致' : `≠ 参考 ${ref.points}`) : '';
  const stopInfo = r.stopsTotal > 0 ? `途经站 ${r.stopsVisited}/${r.stopsTotal}` : '无途经站';
  console.log(
    `  ${r.taskId}  ${r.status.padEnd(5)}  ticks=${String(r.ticks).padStart(3)}  pathPoints=${String(r.pathPoints).padStart(3)}（参考 ${String(ref.points).padStart(3)}，${ref.steps} 步）  waitTicks=${r.waitTicks}  ${stopInfo}  ${ok}`,
  );
}
console.log(`\n合计 ${ticks} tick；完成 ${engine.scheduler.completedCount} / 失败 ${engine.scheduler.failedCount}`);
