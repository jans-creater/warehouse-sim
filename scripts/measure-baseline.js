// scripts/measure-baseline.js — FR-B-05 基准测定（程序步进耗时 + 落库开销 + 参数标定）
// 用法：node scripts/measure-baseline.js   （等价于 npm run sim）
// 输出为 Markdown，直接重定向保存：node scripts/measure-baseline.js > docs/benchmark/基准测定-原始记录.md
// 数据全部来自本次运行实测，不手填；固定随机种子保证 20 组起终点可复现。
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

import { CONFIG } from '../src/core/constants.js';
import { loadMap } from '../src/core/map.js';
import { createRouter } from '../src/core/router.js';
import { SimEngine } from '../src/core/simEngine.js';
import { openDb, closeDb } from '../src/db/database.js';
import { insertRun, insertRecord, insertEvent, finishRun } from '../src/db/repository.js';

const kHere = path.dirname(fileURLToPath(import.meta.url));
const kRoot = path.resolve(kHere, '..');
const kRounds = 5;
const kIterations = 1000;
const kPairCount = 20;
const kSeed = 20261220;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function readJson(relPath) {
  return JSON.parse(readFileSync(path.join(kRoot, relPath), 'utf8'));
}

function gitInfo() {
  try {
    const commit = execSync('git rev-parse --short HEAD', { cwd: kRoot, encoding: 'utf8' }).trim();
    const dirty = execSync('git status --porcelain', { cwd: kRoot, encoding: 'utf8' }).trim() !== '';
    return dirty ? `${commit}（工作区有未提交改动）` : commit;
  } catch {
    return 'unknown';
  }
}

const f4 = (n) => n.toFixed(4);
const pct = (n) => `${(n * 100).toFixed(4)}%`;

function summarize(values) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return { mean, min: Math.min(...values), max: Math.max(...values) };
}

// ---------- 准备：地图、路由、20 组可达起终点 ----------
const mapObj = readJson('data/maps/default.json');
const samples = readJson('data/tasks/sample-tasks.json');
const map = loadMap(mapObj);
const router = createRouter({ map });

const walkable = [];
for (let r = 0; r < map.rows; r += 1) {
  for (let c = 0; c < map.cols; c += 1) {
    if (map.isWalkable({ r, c })) walkable.push({ r, c });
  }
}

const rand = mulberry32(kSeed);
const pairs = [];
const seenPairs = new Set();
while (pairs.length < kPairCount) {
  const from = walkable[Math.floor(rand() * walkable.length)];
  const to = walkable[Math.floor(rand() * walkable.length)];
  if (from.r === to.r && from.c === to.c) continue;
  const key = `${from.r},${from.c}->${to.r},${to.c}`;
  if (seenPairs.has(key)) continue;
  const res = router.plan(from, to);
  if (!res.ok) continue;
  seenPairs.add(key);
  pairs.push({ from, to, steps: res.steps });
}

// 先统计示例任务入队结果（12 条里有 2 条 from→to 重复，实际受理 10 条），tick 基准使用同一份数据
const probe = new SimEngine({ mapObj, sampleTasks: samples });
const probeEnqueue = probe.enqueue(samples);
const acceptedSamples = probeEnqueue.added.length;
const duplicateSamples = probeEnqueue.duplicates.length;

// ---------- 一、程序步进耗时：plan() 与 tick() ----------
function runPlanRound() {
  const t0 = performance.now();
  for (let i = 0; i < kIterations; i += 1) {
    const pair = pairs[i % pairs.length];
    router.plan(pair.from, pair.to);
  }
  return performance.now() - t0;
}

function runTickRound() {
  const engine = new SimEngine({ mapObj, sampleTasks: samples });
  engine.enqueue(samples);
  engine.start();
  let restarts = 0;
  const t0 = performance.now();
  for (let i = 0; i < kIterations; i += 1) {
    if (!engine.isRunning()) {
      engine.enqueue(samples);
      engine.start();
      restarts += 1;
    }
    engine.tick();
  }
  const total = performance.now() - t0;
  return { total, restarts };
}

runPlanRound(); // 预热 1 轮，不计入
runTickRound();
const planRounds = [];
const tickRounds = [];
for (let round = 1; round <= kRounds; round += 1) {
  const planTotal = runPlanRound();
  planRounds.push({ round, total: planTotal, perCall: planTotal / kIterations });
  const tick = runTickRound();
  tickRounds.push({ round, total: tick.total, perCall: tick.total / kIterations, restarts: tick.restarts });
}

const planPerCall = summarize(planRounds.map((r) => r.perCall));
const tickPerCall = summarize(tickRounds.map((r) => r.perCall));
const planTotalSum = planRounds.reduce((a, r) => a + r.total, 0);
const tickTotalSum = tickRounds.reduce((a, r) => a + r.total, 0);
const totalRestarts = tickRounds.reduce((a, r) => a + r.restarts, 0);

// ---------- 二、落库开销：insertEvent / insertRecord ----------
const tempDir = mkdtempSync(path.join(os.tmpdir(), 'warehouse-bench-'));
const dbFile = path.join(tempDir, 'baseline.db');
let db = null;
let eventRows = 0;
let recordRows = 0;
let eventWrite = null;
let recordWrite = null;

try {
  db = openDb(dbFile);
  const runId = insertRun(db, { mode: 'manual', algorithm: 'bfs', roundsPlanned: 1 });
  const createdAt = new Date().toISOString();

  let seq = 0;
  const writeEvents = () => {
    const t0 = performance.now();
    for (let i = 0; i < kIterations; i += 1) {
      seq += 1;
      insertEvent(db, {
        runId,
        seq,
        tick: i + 1,
        type: 'MOVED',
        taskId: 'T-001',
        message: '基准测定',
        createdAt,
      });
    }
    return performance.now() - t0;
  };

  const writeRecords = () => {
    const t0 = performance.now();
    for (let i = 0; i < kIterations; i += 1) {
      insertRecord(db, {
        runId,
        taskId: `BENCH-${i + 1}`,
        status: 'DONE',
        ticks: 15,
        pathPoints: 12,
        waitTicks: 0,
        algorithm: 'bfs',
        createdAt,
      });
    }
    return performance.now() - t0;
  };

  writeEvents(); // 预热 1 轮，不计入
  writeRecords();
  const eventRounds = [];
  const recordRounds = [];
  for (let round = 1; round <= kRounds; round += 1) {
    const evTotal = writeEvents();
    eventRounds.push({ round, total: evTotal, perCall: evTotal / kIterations });
    const recTotal = writeRecords();
    recordRounds.push({ round, total: recTotal, perCall: recTotal / kIterations });
  }

  eventWrite = { rounds: eventRounds, ...summarize(eventRounds.map((r) => r.perCall)) };
  recordWrite = { rounds: recordRounds, ...summarize(recordRounds.map((r) => r.perCall)) };

  eventRows = Number(db.prepare('SELECT COUNT(*) AS n FROM events').get().n);
  recordRows = Number(db.prepare('SELECT COUNT(*) AS n FROM task_records').get().n);
  finishRun(db, runId, {
    stopReason: 'QUEUE_EMPTY',
    roundsDone: 1,
    completedCount: recordRows,
    endedAt: createdAt,
  });
} finally {
  closeDb(db);
  rmSync(tempDir, { recursive: true, force: true });
}

// ---------- 三、参数标定（非实物实测） ----------
const derivedStepMs = (CONFIG.kCellSize / CONFIG.kCruiseSpeed) * 1000;

// ---------- 输出 Markdown ----------
const lines = [];
const out = (line = '') => lines.push(line);

out('# 基准测定原始记录（FR-B-05）');
out();
out('> 本文件由 `node scripts/measure-baseline.js`（等价于 `npm run sim`）直接输出并重定向保存，');
out('> 表中数字均为本次运行实测，未手工填写。');
out(`> 生成时间（UTC）：${new Date().toISOString()} ｜ commit：${gitInfo()} ｜ 命令：\`node scripts/measure-baseline.js\``);
out(
  `> 运行环境：${os.type()} ${os.release()} ${os.arch()} ｜ CPU：${(os.cpus()[0]?.model ?? 'unknown').trim()}（${os.cpus().length} 逻辑核）｜ Node：${process.version}`,
);
out();
out('## 一、程序步进耗时（实测）');
out();
out(
  `**测定方法**：默认地图 \`data/maps/default.json\`（${map.cols}×${map.rows}，即 ${map.rows} 行 × ${map.cols} 列，可走 ${walkable.length} 格），用固定种子 ${kSeed} 随机取 ${pairs.length} 组互不相同且经 BFS 校验可达的起终点（步数 ${pairs.map((p) => p.steps).join('/')}）。`,
);
out(
  `- \`plan()\`：单轮连续调用 ${kIterations} 次（${pairs.length} 组循环 ${kIterations / pairs.length} 遍），路由为默认算法（\`${CONFIG.kPlanner}\`）。`,
);
out(
  `- \`tick()\`：每轮新建 \`SimEngine\`，入队示例任务（文件 ${samples.length} 条，受理 ${acceptedSamples} 条、重复 ${duplicateSamples} 条）并 \`start()\` 后连续调用 ${kIterations} 次；队列跑空即重新入队并 \`start()\`（${kRounds} 轮共重开 ${totalRestarts} 次），保证 ${kIterations} 次 tick 都在有任务的状态下进行。`,
);
out(
  `- 先预热 1 轮（不计入），再测 ${kRounds} 轮；每轮记录总耗时，单次均值 = 轮总耗时 ÷ ${kIterations}；「最小 / 最大」为 ${kRounds} 轮单次均值中的最小 / 最大值（ms，保留 4 位小数）。`,
);
out();
out('| 轮次 | plan() 1000 次总耗时 (ms) | plan() 单次均值 (ms) | tick() 1000 次总耗时 (ms) | tick() 单次均值 (ms) | tick 轮内重开次数 |');
out('|---|---:|---:|---:|---:|---:|');
for (let i = 0; i < kRounds; i += 1) {
  out(
    `| 第 ${planRounds[i].round} 轮 | ${f4(planRounds[i].total)} | ${f4(planRounds[i].perCall)} | ${f4(tickRounds[i].total)} | ${f4(tickRounds[i].perCall)} | ${tickRounds[i].restarts} |`,
  );
}
out('| **5 轮汇总** | — | — | — | — | — |');
out('| 单次均值 (ms) | — | ' + f4(planPerCall.mean) + ' | — | ' + f4(tickPerCall.mean) + ' | — |');
out('| 单次最小 (ms) | — | ' + f4(planPerCall.min) + ' | — | ' + f4(tickPerCall.min) + ' | — |');
out('| 单次最大 (ms) | — | ' + f4(planPerCall.max) + ' | — | ' + f4(tickPerCall.max) + ' | — |');
out(`| 5 轮总耗时 (ms) | ${f4(planTotalSum)} | — | ${f4(tickTotalSum)} | — | — |`);
out();
out(
  `**结果解读**：单次 \`tick()\` 均值 ${f4(tickPerCall.mean)} ms，仅占 \`kStepMs\` = ${CONFIG.kStepMs} ms 的 ${pct(tickPerCall.mean / CONFIG.kStepMs)}（${CONFIG.kStepMs} ms ≫ ${f4(tickPerCall.mean)} ms），说明服务端定时推进的实时性充足，\`kStepMs\` 可以放心用来控制仿真节奏；单次 \`plan()\` 均值 ${f4(planPerCall.mean)} ms，相对 ${CONFIG.kStepMs} ms 的步进间隔同样可忽略。`,
);
out(
  `5 轮波动：plan() 单次均值范围 ${f4(planPerCall.min)} ~ ${f4(planPerCall.max)} ms，tick() 单次均值范围 ${f4(tickPerCall.min)} ~ ${f4(tickPerCall.max)} ms。`,
);
out();
out('## 二、落库开销（新增）');
out();
out(
  `**测定方法**：使用**临时文件库**（非 \`:memory:\`）：在系统临时目录新建 \`${path.basename(tempDir)}/baseline.db\`，经 \`openDb()\` 走与生产相同的 schema（WAL + 外键）建库，测完关闭并删除临时目录；先 \`insertRun()\` 开一个批次，\`insertEvent()\` 与 \`insertRecord()\` 各先预热 1 轮（1000 次，不计入）再测 ${kRounds} 轮 × ${kIterations} 次，每轮记录总耗时；单次均值 = 轮总耗时 ÷ ${kIterations}，「最小 / 最大」为 ${kRounds} 轮单次均值的极值。`,
);
out();
out('| 操作 | 轮次 | 1000 次总耗时 (ms) | 单次均值 (ms) |');
out('|---|---|---:|---:|');
for (let i = 0; i < kRounds; i += 1) {
  out(`| insertEvent | 第 ${eventWrite.rounds[i].round} 轮 | ${f4(eventWrite.rounds[i].total)} | ${f4(eventWrite.rounds[i].perCall)} |`);
}
out(`| insertEvent | **5 轮单次均值** | — | ${f4(eventWrite.mean)} |`);
out(`| insertEvent | 单次最小 | — | ${f4(eventWrite.min)} |`);
out(`| insertEvent | 单次最大 | — | ${f4(eventWrite.max)} |`);
for (let i = 0; i < kRounds; i += 1) {
  out(`| insertRecord | 第 ${recordWrite.rounds[i].round} 轮 | ${f4(recordWrite.rounds[i].total)} | ${f4(recordWrite.rounds[i].perCall)} |`);
}
out(`| insertRecord | **5 轮单次均值** | — | ${f4(recordWrite.mean)} |`);
out(`| insertRecord | 单次最小 | — | ${f4(recordWrite.min)} |`);
out(`| insertRecord | 单次最大 | — | ${f4(recordWrite.max)} |`);
out();
out(
  `- 与 \`kStepMs\` = ${CONFIG.kStepMs} ms 对比：单次 \`insertEvent\` 均值占 ${pct(eventWrite.mean / CONFIG.kStepMs)}，单次 \`insertRecord\` 均值占 ${pct(recordWrite.mean / CONFIG.kStepMs)}。`,
);
out(
  `- 测后核对行数：events 表 ${eventRows} 行（含预热 1000 行 + 实测 ${kRounds * kIterations} 行），task_records 表 ${recordRows} 行（含预热 1000 行 + 实测 ${kRounds * kIterations} 行）。`,
);
out(
  `- 解读：单次落库写入在 ${f4(Math.min(eventWrite.mean, recordWrite.mean))} ~ ${f4(Math.max(eventWrite.mean, recordWrite.mean))} ms 量级，远小于 ${CONFIG.kStepMs} ms 的步进间隔；仿真每个 tick 只产生少量事件、每个任务终态只写 1 条记录，持久化不会拖慢 1 s/步 的仿真节奏。`,
);
out();
out('## 三、仿真参数标定（非实物实测，如实说明）');
out();
out('| 参数 | 取值 | 依据（公开资料 + 换算） |');
out('|---|---|---|');
out(`| \`kCellSize\` | ${CONFIG.kCellSize} m | 通道 1.2 m 双向 2 格；公开产品外形宽约 0.7~1.0 m |`);
out(`| \`kCruiseSpeed\` | ${CONFIG.kCruiseSpeed} m/s | 公开规格空载最高约 2.0 m/s、满载约 1.6 m/s，仓储内限速与启停频繁，取 ${CONFIG.kCruiseSpeed} m/s |`);
out(
  `| \`kStepMs\` | ${CONFIG.kStepMs} ms | 由 \`kCellSize / kCruiseSpeed × 1000\` 推得：${CONFIG.kCellSize} / ${CONFIG.kCruiseSpeed} × 1000 = ${derivedStepMs} ms，与配置值${derivedStepMs === CONFIG.kStepMs ? '一致' : '不一致（需检查配置）'} |`,
);
out(`| \`kDwellTicks\` | ${CONFIG.kDwellTicks} | 到站停靠 ${CONFIG.kDwellTicks} s（${CONFIG.kDwellTicks} 个 tick） |`);
out();
out(
  `- **停靠精度**：仿真中「到达」= 路径终点格，误差 0 格（≤ ${CONFIG.kCellSize} m 量级）；真实 AGV 有二维码 / 激光定位，公开规格停靠精度 < ±10 mm。仿真不能验证定位误差，只能验证调度逻辑层面的「按点停靠、不越站」。`,
);
out(
  `- **任务耗时**：单趟耗时 ≈ 步数 × \`kStepMs\` + \`kDwellTicks\` × \`kStepMs\`（例：11 步 + ${CONFIG.kDwellTicks} tick 停靠 = ${(11 + CONFIG.kDwellTicks) * (CONFIG.kStepMs / 1000)} s）；\`kCellSize\` 减半或 \`kCruiseSpeed\` 翻倍 → 耗时同比例缩短；\`kStepMs\` 取整造成的舍入误差 ≤ 0.5 格/步。`,
);
out(
  `- **差异声明**：本仿真不含加速度、转弯、定位误差、通信延迟、电量与安全避障，绝对耗时不能代表真实吞吐，只用于同条件对比（如 BFS vs A*、优化前后）。`,
);
out();
out('## 四、复现方式');
out();
out('```bash');
out('npm run sim');
out('# 或直接重定向保存：node scripts/measure-baseline.js > docs/benchmark/基准测定-原始记录.md');
out('```');

process.stdout.write(`${lines.join('\n')}\n`);
