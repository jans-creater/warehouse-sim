// 提交09 真实服务全流程实跑取证（默认配置 kStepMs=1000：约 167 秒）
// 用法：node output/evidence-09/real-service-run.mjs
// 过程：删旧库 → node src/server.js → /health → 清空历史 → 载入示例 → 开始 → 每 500 ms 轮询 /api/state 记录关键节点
//       → 执行中/完成后各截一张看板截图 → 跑完自动停 → /api/history、records、events → Ctrl+C 优雅关闭
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const evDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(evDir, '../..');
const dbDir = path.join(root, 'data/runtime');
const dbFile = path.join(dbDir, 'warehouse.db');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 3000;
const base = `http://127.0.0.1:${PORT}`;
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

const lines = [];
const L = (s = '') => { lines.push(s); console.log(s); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, p, body) {
  const init = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await fetch(base + p, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: res.status, json, text };
}

function chromeShot(url, outFile) {
  return new Promise((resolve) => {
    const child = spawn(CHROME, [
      '--headless', '--disable-gpu', '--no-first-run', '--hide-scrollbars', '--window-size=1440,1500',
      `--user-data-dir=${path.join(evDir, 'tmp-chrome-shot')}`, '--virtual-time-budget=1500',
      `--screenshot=${outFile}`, url,
    ], { stdio: 'ignore' });
    const kill = setTimeout(() => child.kill(), 30000);
    child.on('close', () => { clearTimeout(kill); resolve(existsSync(outFile)); });
  });
}

// 清空旧运行库，保证从零开始
for (const suffix of ['', '-wal', '-shm']) {
  if (existsSync(dbFile + suffix)) rmSync(dbFile + suffix);
}

const t0 = Date.now();
L('# 提交09 · 真实服务全流程实跑记录（默认配置，实时时钟）');
L(`# 开始时间（本地）: ${new Date(t0).toLocaleString('zh-CN', { hour12: false })} ｜ 版本: ${pkg.version} ｜ Node: ${process.version} ｜ 平台: ${process.platform}`);
L(`# 命令: node src/server.js（端口 ${PORT}，库 data/runtime/warehouse.db，kStepMs=1000、kDwellTicks=2、kPlanner=bfs）`);

const srv = spawn(process.execPath, ['src/server.js'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
let srvOut = '';
srv.stdout.on('data', (d) => { srvOut += d.toString(); });
srv.stderr.on('data', (d) => { srvOut += d.toString(); });

try {
  // 等服务就绪
  let up = false;
  for (let i = 0; i < 60; i += 1) {
    try { const h = await api('GET', '/health'); if (h.status === 200) { up = true; break; } } catch { /* 还没起来 */ }
    await sleep(250);
  }
  if (!up) throw new Error('服务未在 15 秒内就绪: ' + srvOut);
  L(`\n[启动] 服务就绪耗时 ${Date.now() - t0} ms；服务器输出：`);
  for (const l of srvOut.trim().split(/\r?\n/)) L(`  | ${l}`);

  const health = await api('GET', '/health');
  L(`\n> GET /health\n< ${health.status} ${health.text}`);
  const cfg = await api('GET', '/api/config');
  L(`> GET /api/config\n< ${cfg.status} ${cfg.text}`);
  const clear = await api('POST', '/api/history/clear', { confirm: true });
  L(`> POST /api/history/clear {"confirm":true}\n< ${clear.status} ${clear.text}`);
  const reset = await api('POST', '/api/reset');
  L(`> POST /api/reset\n< ${reset.status} ${reset.text}`);

  const load = await api('POST', '/api/tasks/load-sample');
  L(`> POST /api/tasks/load-sample\n< ${load.status} 新增 ${load.json.added.length} 条、重复 ${load.json.duplicates.length} 条、拒绝 ${load.json.rejected.length} 条 ｜ 队列顺序: ${(await api('GET', '/api/state')).json.queue.map((t) => `${t.id}:${t.priority}`).join(' → ')}`);

  const runStart = Date.now();
  const run = await api('POST', '/api/run');
  L(`> POST /api/run\n< ${run.status} ${run.text}`);
  const states = [];
  let shotExec = false;
  let shotDone = false;
  let lastTick = -1;
  let st = null;
  for (let i = 0; i < 1200; i += 1) {
    await sleep(250);
    st = (await api('GET', '/api/state')).json;
    const elapsed = ((Date.now() - runStart) / 1000).toFixed(2);
    if (st.tick !== lastTick) {
      lastTick = st.tick;
      states.push({
        elapsedS: Number(elapsed), tick: st.tick, running: st.running, state: st.state, stateLabel: st.stateLabel,
        task: st.currentTaskId, progress: `${st.progress.done}/${st.progress.total}`, done: st.completedCount,
        carrier: st.carrier ? `${st.carrier.r},${st.carrier.c}` : null, queue: st.queueSize,
        lastEvent: st.events.at(-1) ? `${st.events.at(-1).type}:${st.events.at(-1).message}` : null,
      });
    }
    if (!shotExec && st.state === 'EXECUTING' && st.currentTaskId === 'T-001' && st.progress.done >= 6) {
      shotExec = await chromeShot(`${base}/`, path.join(evDir, '真实服务-执行中.png'));
      L(`\n[截图] t+${elapsed}s tick=${st.tick} 执行中（T-001 ${st.progress.done}/${st.progress.total}，小车 (${st.carrier.r},${st.carrier.c})）→ 截图${shotExec ? '成功' : '失败'}`);
    }
    if (!st.running && st.tick > 0) break;
  }
  const runEnd = Date.now();
  const wallS = ((runEnd - runStart) / 1000).toFixed(2);
  L(`\n[运行结束] 从 POST /api/run 到 running=false 实测墙钟 ${wallS} s；最终 tick=${st.tick}、stopReason=${st.stopReason}、state=${st.state}、completedCount=${st.completedCount}、queueSize=${st.queueSize}`);
  shotDone = await chromeShot(`${base}/`, path.join(evDir, '真实服务-全部完成.png'));
  L(`[截图] 全部完成后看板 → 截图${shotDone ? '成功' : '失败'}`);

  // 每 tick 轨迹（抽稀：前 20 个 tick + 关键事件 + 最后一个）
  L('\n[tick 轨迹·节选]（每 500 ms 轮询 /api/state；完整逐 tick 记录见 JSON）');
  const keyStates = states.filter((s, i) => i < 18 || s.state === 'DONE' || s.state === 'AVOIDING' || s.state === 'IDLE' || i >= states.length - 4);
  for (const s of keyStates) {
    L(`  t+${String(s.elapsedS).padStart(6)}s  tick ${String(s.tick).padStart(3)}  ${s.stateLabel.padEnd(4)} 任务 ${String(s.task ?? '—').padEnd(5)} 进度 ${s.progress.padEnd(6)} 完成 ${s.done} 小车 (${s.carrier ?? '—'}) 队列 ${s.queue} ｜ ${s.lastEvent}`);
  }
  L(`  （逐 tick 记录共 ${states.length} 条，另存 JSON）`);

  const finalState = await api('GET', '/api/state');
  L(`\n> GET /api/state（终态）\n< ${finalState.status} tick=${finalState.json.tick} state=${finalState.json.state} stopReason=${finalState.json.stopReason} completedCount=${finalState.json.completedCount} stats=${JSON.stringify(finalState.json.stats)}`);

  const hist = await api('GET', '/api/history');
  const runId = hist.json.runs[0].id;
  L(`\n> GET /api/history\n< stats=${JSON.stringify(hist.json.stats)}\n< runs[0]=${JSON.stringify(hist.json.runs[0])}`);
  const recs = await api('GET', '/api/history/records?limit=20');
  L(`\n> GET /api/history/records?limit=20（total=${recs.json.total}，按 id 倒序）`);
  for (const r of [...recs.json.records].reverse()) {
    L(`  #${r.id} ${r.taskId} ${r.status} ticks=${r.ticks} pathPoints=${r.pathPoints} wait=${r.waitTicks} algo=${r.algorithm}`);
  }
  const evs = await api('GET', `/api/history/events?runId=${runId}&limit=200`);
  const cnt = {};
  for (const e of evs.json.events) cnt[e.type] = (cnt[e.type] || 0) + 1;
  L(`\n> GET /api/history/events?runId=${runId}&limit=200\n< 共 ${evs.json.events.length} 条，seq ${evs.json.events[0].seq}→${evs.json.events.at(-1).seq}，类型计数 ${JSON.stringify(cnt)}`);

  // 优雅关闭（SIGTERM → server 的 SIGINT/SIGTERM 处理）
  const exitWait = new Promise((resolve) => srv.once('close', (code) => resolve(code)));
  srv.kill('SIGTERM');
  const code = await Promise.race([exitWait, sleep(5000).then(() => 'timeout')]);
  L(`\n[关闭] 发送 SIGTERM 后进程退出：${code}`);

  const summary = {
    version: pkg.version, node: process.version, platform: `${process.platform} ${process.release?.name ?? ''}`,
    runStartedAt: new Date(runStart).toISOString(), wallSeconds: Number(wallS),
    finalTick: st.tick, stopReason: st.stopReason, completedCount: st.completedCount,
    stats: hist.json.stats, records: [...recs.json.records].reverse(),
    eventCounts: cnt, eventsTotal: evs.json.events.length,
    shots: { exec: shotExec, done: shotDone }, states,
  };
  writeFileSync(path.join(evDir, '真实服务-实跑记录.txt'), lines.join('\n') + '\n');
  writeFileSync(path.join(evDir, '真实服务-实跑记录.json'), JSON.stringify(summary, null, 2));
  console.log('\n已写入 真实服务-实跑记录.txt / .json');
} catch (e) {
  L(`\n[错误] ${e.stack || e}`);
  writeFileSync(path.join(evDir, '真实服务-实跑记录.txt'), lines.join('\n') + '\n');
  try { srv.kill('SIGTERM'); } catch { /* ignore */ }
  process.exitCode = 1;
}
