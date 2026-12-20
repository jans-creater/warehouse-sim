// scripts/compare-algorithms.js — FR-E-05 双算法对比（BFS vs A*）
// 用法：node scripts/compare-algorithms.js > docs/benchmark/双算法对比.md
// 同一张默认地图 × 同一批 50 个任务（固定种子生成、起终点不同且可达）× BFS / A* 各 3 次；
// 先预热 1 次不计入；输出 Markdown，数字全部来自本次运行实测，不手填。
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

import { CONFIG } from '../src/core/constants.js';
import { loadMap } from '../src/core/map.js';
import { createRouter } from '../src/core/router.js';

const kHere = path.dirname(fileURLToPath(import.meta.url));
const kRoot = path.resolve(kHere, '..');
const kTaskCount = 50;
const kRuns = 3;
const kSeed = 20261220;
const kAlgorithms = ['bfs', 'astar'];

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

const mapObj = JSON.parse(readFileSync(path.join(kRoot, 'data/maps/default.json'), 'utf8'));
const map = loadMap(mapObj);
const router = createRouter({ map });

const walkable = [];
for (let r = 0; r < map.rows; r += 1) {
  for (let c = 0; c < map.cols; c += 1) {
    if (map.isWalkable({ r, c })) walkable.push({ r, c });
  }
}

// 生成 50 个任务：固定种子随机取起终点，要求 from≠to、from→to 不重复、且经 BFS 校验可达
const rand = mulberry32(kSeed);
const tasks = [];
const seen = new Set();
while (tasks.length < kTaskCount) {
  const from = walkable[Math.floor(rand() * walkable.length)];
  const to = walkable[Math.floor(rand() * walkable.length)];
  if (from.r === to.r && from.c === to.c) continue;
  const key = `${from.r},${from.c}->${to.r},${to.c}`;
  if (seen.has(key)) continue;
  const check = router.plan(from, to, { algorithm: 'bfs' });
  if (!check.ok) continue;
  seen.add(key);
  tasks.push({ id: `C-${String(tasks.length + 1).padStart(3, '0')}`, from, to });
}

function runOnce(algorithm) {
  let success = 0;
  let totalSteps = 0;
  let totalExplored = 0;
  let totalCostMs = 0;
  const perTaskSteps = [];
  const t0 = performance.now();
  for (const task of tasks) {
    const res = router.plan(task.from, task.to, { algorithm });
    if (res.ok) {
      success += 1;
      totalSteps += res.steps;
      totalExplored += res.explored;
      totalCostMs += res.costMs;
      perTaskSteps.push(res.steps);
    } else {
      perTaskSteps.push(null);
    }
  }
  const wallMs = performance.now() - t0;
  return { success, totalSteps, totalExplored, totalCostMs, wallMs, perTaskSteps };
}

// 每个算法先预热 1 次（不计入），再测 3 次
const results = {};
for (const algorithm of kAlgorithms) {
  runOnce(algorithm);
  const runs = [];
  for (let i = 1; i <= kRuns; i += 1) {
    runs.push({ run: i, ...runOnce(algorithm) });
  }
  results[algorithm] = runs;
}

// 正确性断言：同一任务两种算法路径长度必须逐一相同（都是最短路径）
const bfsSteps = results.bfs[0].perTaskSteps;
const astarSteps = results.astar[0].perTaskSteps;
for (let i = 0; i < tasks.length; i += 1) {
  if (bfsSteps[i] !== astarSteps[i]) {
    throw new Error(
      `路径长度不一致：${tasks[i].id} BFS=${bfsSteps[i]} A*=${astarSteps[i]}，请检查 A* 实现（启发式须可采纳）`,
    );
  }
}

function aggregate(algorithm) {
  const runs = results[algorithm];
  const totalTasks = kRuns * kTaskCount;
  const success = runs.reduce((a, r) => a + r.success, 0);
  const exploredSum = runs.reduce((a, r) => a + r.totalExplored, 0);
  const costSum = runs.reduce((a, r) => a + r.totalCostMs, 0);
  const wallSum = runs.reduce((a, r) => a + r.wallMs, 0);
  const stepsPerRun = runs.map((r) => r.totalSteps);
  const stepsEqual = stepsPerRun.every((s) => s === stepsPerRun[0]);
  return {
    success,
    totalTasks,
    successRate: (success / totalTasks) * 100,
    stepsPerRun: stepsPerRun[0],
    stepsEqual,
    avgExplored: exploredSum / totalTasks,
    avgCostMs: costSum / totalTasks,
    avgWallMs: wallSum / kRuns,
  };
}

const aggBfs = aggregate('bfs');
const aggAstar = aggregate('astar');

const exploredDiffPct = ((aggBfs.avgExplored - aggAstar.avgExplored) / aggBfs.avgExplored) * 100;
const costRatio = aggAstar.avgCostMs / aggBfs.avgCostMs;
const wallRatio = aggAstar.avgWallMs / aggBfs.avgWallMs;
const pathTotalsEqual = aggBfs.stepsPerRun === aggAstar.stepsPerRun && aggBfs.stepsEqual && aggAstar.stepsEqual;

const lines = [];
const out = (line = '') => lines.push(line);

out('# 双算法对比（FR-E-05 冲刺）');
out();
out('> 本文件由 `node scripts/compare-algorithms.js > docs/benchmark/双算法对比.md` 直接生成，数字均为脚本实测，未手工填写。');
out(`> 生成时间（UTC）：${new Date().toISOString()} ｜ commit：${gitInfo()} ｜ 命令：\`node scripts/compare-algorithms.js\``);
out(
  `> 运行环境：${os.type()} ${os.release()} ${os.arch()} ｜ CPU：${(os.cpus()[0]?.model ?? 'unknown').trim()}（${os.cpus().length} 逻辑核）｜ Node：${process.version}`,
);
out();
out('## 对比条件');
out();
out(`- 地图：默认地图 \`data/maps/default.json\`（${map.cols}×${map.rows}，即 ${map.rows} 行 × ${map.cols} 列，可走 ${walkable.length} 格），无动态障碍。`);
out(`- 任务：固定种子 ${kSeed} 随机生成 ${tasks.length} 个任务，起终点不同、from→to 不重复、经 BFS 校验均可达；BFS 与 A* 使用同一批任务。`);
out(`- 方式：每个算法先预热 1 次（不计入），再测 ${kRuns} 次；每次对 ${tasks.length} 个任务各调用一次 \`router.plan(start, goal, {algorithm})\`。`);
out('- 指标：路径总长（各任务 \`steps\` 之和）、平均 \`explored\`（每个任务扩展节点数）、平均 \`costMs\`（\`plan()\` 内置计时，保留 4 位小数后累加再平均）、成功率；另记每次墙钟耗时作参考。');
out();
out('## 原始结果');
out();
out('| 算法 | 轮次 | 成功数 | 成功率 | 路径总长（步） | 平均 explored | 平均 costMs（ms） | 墙钟耗时（ms） |');
out('|---|---|---:|---:|---:|---:|---:|---:|');
for (const algorithm of kAlgorithms) {
  for (const r of results[algorithm]) {
    out(
      `| ${algorithm === 'bfs' ? 'BFS' : 'A*'} | 第 ${r.run} 次 | ${r.success}/${tasks.length} | ${((r.success / tasks.length) * 100).toFixed(1)}% | ${r.totalSteps} | ${f4(r.totalExplored / tasks.length)} | ${f4(r.totalCostMs / tasks.length)} | ${f4(r.wallMs)} |`,
    );
  }
}
out();
out('## 对比汇总');
out();
out('| 指标 | BFS | A* | 差异 |');
out('|---|---:|---:|---|');
out(
  `| 路径总长（步 / 次，${kRuns} 次${pathTotalsEqual ? '一致' : '不一致'}） | ${aggBfs.stepsPerRun} | ${aggAstar.stepsPerRun} | ${pathTotalsEqual ? '相同（均为最短路径）' : '不一致，需排查'} |`,
);
out(
  `| 平均 explored（每任务，${kRuns} 次合计平均） | ${f4(aggBfs.avgExplored)} | ${f4(aggAstar.avgExplored)} | A* ${exploredDiffPct >= 0 ? '少' : '多'} ${Math.abs(exploredDiffPct).toFixed(1)}% |`,
);
out(
  `| 平均 costMs（ms / 任务） | ${f4(aggBfs.avgCostMs)} | ${f4(aggAstar.avgCostMs)} | A* 为 BFS 的 ${costRatio.toFixed(2)} 倍 |`,
);
out(
  `| 成功率（${kRuns} 次 × ${tasks.length} 任务） | ${aggBfs.success}/${aggBfs.totalTasks}（${aggBfs.successRate.toFixed(1)}%） | ${aggAstar.success}/${aggAstar.totalTasks}（${aggAstar.successRate.toFixed(1)}%） | 持平 |`,
);
out(
  `| 平均墙钟耗时（ms / 次，含循环与断言开销） | ${f4(aggBfs.avgWallMs)} | ${f4(aggAstar.avgWallMs)} | A* 为 BFS 的 ${wallRatio.toFixed(2)} 倍 |`,
);
out();
out('## 代价说明');
out();
out(
  `- **结果正确性**：${tasks.length} 个任务两种算法逐一路径长度相同（脚本内断言通过，不一致会直接抛错退出），说明 A* 在本图上同样给出最短路径；两者路径节点序列可以不同（同长度），不影响调度结果。`,
);
out(
  `- **explored（搜索规模）**：本次实测 A* 平均每个任务扩展 ${f4(aggAstar.avgExplored)} 个节点，BFS 为 ${f4(aggBfs.avgExplored)} 个，A* ${exploredDiffPct >= 0 ? '少' : '多'} ${Math.abs(exploredDiffPct).toFixed(1)}%——启发式（曼哈顿距离）把搜索往终点方向拉，这是 A* 的主要收益。`,
);
out(
  `- **costMs（实际耗时）**：本次实测 A* 平均每个任务 ${f4(aggAstar.avgCostMs)} ms，BFS 为 ${f4(aggBfs.avgCostMs)} ms，A* 是 BFS 的 ${costRatio.toFixed(2)} 倍${costRatio > 1 ? '（更慢）' : '（略快）'}，两者绝对差约 ${f4(Math.abs(aggAstar.avgCostMs - aggBfs.avgCostMs))} ms/任务（${costRatio > 1 ? 'A* 扩展节点更少，但 open 表用线性扫描选最小 f（O(n)，地图只有 ' + walkable.length + ' 个可走格，未引入二叉堆），省下的节点扩展被线性选点与数组操作抵消，所以反而更慢' : 'A* 扩展节点大幅减少，即使 open 表用线性扫描选最小 f（O(n)，地图只有 ' + walkable.length + ' 个可走格，未引入二叉堆），耗时仍略低'}；相对 kStepMs = ${CONFIG.kStepMs} ms 两者都可忽略）。BFS 用 \`Int32Array\` 队列，常数更小。注意单次耗时都在 0.0x ms 量级，轮间波动明显，倍率仅供参考；稳定可复现的差异是 explored（少 ${Math.abs(exploredDiffPct).toFixed(1)}%）与路径总长（相同）。`,
);
out(
  `- **代码复杂度**：A* 明显比 BFS 复杂（多出 g 值表、closed 表、启发式函数与 f 并列规则），且正确性依赖启发式可采纳（四邻域单位代价下曼哈顿距离可采纳，所以路径长度与 BFS 一致）；BFS 无启发式依赖、更易验证。`,
);
out(
  `- **选择建议**：默认仍用 BFS（\`config/default.json\` 的 \`kPlanner="bfs"\`）；A* 保留为可切换算法（\`POST /api/config {algorithm:"astar"}\` 或看板「算法」按钮）。地图扩大、障碍更复杂时，A* 的 explored 优势才更可能转化为耗时优势，届时可把 open 表换成二叉堆再对比。`,
);
out();
out('## 复现方式');
out();
out('```bash');
out('node scripts/compare-algorithms.js > docs/benchmark/双算法对比.md');
out('```');
out();
out(`> 默认配置 \`kPlanner\` = \`${CONFIG.kPlanner}\`；切换算法只影响 \`plan()\` 的搜索方式，不改变步进、停靠、避让与统计口径。`);

process.stdout.write(`${lines.join('\n')}\n`);
