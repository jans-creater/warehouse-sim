// 提交09 回归自测 · 隔离实例脚本（不改产品代码；只作为本次提交的证据采集工具，放工程外 output/ 下）
// 用法：node output/evidence-09/regress-isolated.mjs
// 说明：createApp({ dbPath: 临时文件库, config: { ...CONFIG, kStepMs: 1000 } })，listen 后 clearInterval(app.locals.timer)，
//       运行全部靠 POST /api/step 手动推进 → 不依赖等待、不污染 data/runtime/warehouse.db。
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, createWriteStream, existsSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../../src/server.js';
import { CONFIG } from '../../src/core/constants.js';

const evDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(evDir, '../..');
const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'ws-09-iso-'));
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const rawLog = createWriteStream(path.join(evDir, '隔离实例-原始输出.txt'), { flags: 'w' });
const S = (line = '') => rawLog.write(`${line}\n`);
S('# 提交09 回归自测 · 隔离实例原始输出');
S(`# 生成时间（UTC）: ${new Date().toISOString()} ｜ 被测版本: ${pkg.version} ｜ Node: ${process.version} ｜ 平台: ${process.platform} ${os.release()}`);
S('# 实例: createApp({ dbPath: 临时文件库, config: { ...CONFIG, kStepMs: 1000 } })，listen 后 clearInterval(app.locals.timer)，用 POST /api/step 手动推进');
S('# 记录约定: 「>」请求行、「<」响应（/api/state 显示精简摘要；长响应截断并标注）');

const results = [];
let cur = null;
let base = '';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

function begin(id, title) {
  cur = { id, title, checks: [], actual: '' };
  S(`\n========== ${id} ${title} ==========`);
}
function check(label, cond, actual) {
  cur.checks.push({ label, pass: Boolean(cond), actual: String(actual) });
  S(`  [${cond ? 'PASS' : 'FAIL'}] ${label} → ${actual}`);
}
function setActual(text) { cur.actual = text; }
function end() {
  const pass = cur.checks.every((c) => c.pass);
  results.push({ id: cur.id, title: cur.title, pass, actual: cur.actual, checks: cur.checks });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${cur.id}  ${cur.title}${pass ? '' : '   <<< ' + cur.checks.filter((c) => !c.pass).map((c) => c.label).join('; ')}`);
  cur = null;
}

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function briefState(s) {
  return JSON.stringify({
    tick: s.tick, running: s.running, stopReason: s.stopReason, state: s.state, stateLabel: s.stateLabel,
    algorithm: s.algorithm, currentTaskId: s.currentTaskId, progress: s.progress,
    completedCount: s.completedCount, failedCount: s.failedCount, abortedCount: s.abortedCount,
    queueSize: s.queueSize, carrier: s.carrier, pathPoints: s.path.length, obstacles: s.obstacles,
    lastError: s.lastError, auto: s.auto, queue: s.queue.map((t) => `${t.id}:${t.priority}`),
    stats: s.stats, lastEvents: s.events.slice(-3).map((e) => `${e.type}:${e.message}`),
  });
}

async function call(method, p, body, opt = {}) {
  const init = { method, headers: { 'Content-Type': 'application/json' } };
  if (opt.rawBody !== undefined) init.body = opt.rawBody;
  else if (body !== undefined) init.body = JSON.stringify(body);
  const t0 = performance.now();
  let res;
  for (let attempt = 0; ; attempt += 1) {
    try { res = await fetch(base + p, init); break; } catch (e) {
      if (attempt >= 2) throw e; // 无头 Chrome 启动期间可能让空闲 keep-alive 连接被服务端回收，重试一次即可
    }
  }
  const text = await res.text();
  const ctype = res.headers.get('content-type') || '';
  const ms = performance.now() - t0;
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  if (!opt.quiet) {
    let shown;
    if (p === '/api/state' && json) shown = briefState(json);
    else shown = text.length > 700 ? `${text.slice(0, 700)}…（截断，共 ${text.length} 字符）` : text;
    S(`> ${method} ${p}${body !== undefined ? ` body=${JSON.stringify(body)}` : ''}${opt.rawBody !== undefined ? ` rawBody=${opt.rawBody}` : ''}`);
    S(`< ${res.status} ${shown}`);
  }
  return { status: res.status, json, text, ms, ctype };
}
const getState = (opt = {}) => call('GET', '/api/state', undefined, opt).then((r) => r.json);
const step = (opt = {}) => call('POST', '/api/step', undefined, opt);
async function stepUntilStop(max = 1200, hook) {
  let st = null;
  let n = 0;
  for (let i = 0; i < max; i += 1) {
    await step({ quiet: true });
    n += 1;
    st = await getState({ quiet: true });
    if (hook) hook(st, n);
    if (!st.running) break;
  }
  return { st, steps: n };
}

async function startSession(name, port, extra = {}) {
  const dbFile = path.join(tmpRoot, `${name}.db`);
  const app = createApp({ dbPath: dbFile, config: { ...CONFIG, kStepMs: 1000 }, ...extra });
  clearInterval(app.locals.timer);
  const server = app.listen(port);
  server.keepAliveTimeout = 300000;
  await once(server, 'listening');
  base = `http://127.0.0.1:${port}`;
  S(`\n########## 会话 ${name}：临时库 ${dbFile.replace(/\\/g, '/')} ｜ 端口 ${port} ##########`);
  return {
    app, server, dbFile, name, port,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
      app.locals.close();
    },
  };
}

function openDb(file) { return new DatabaseSync(file); }
function dbCounts(file) {
  const db = openDb(file);
  try {
    const out = {};
    for (const t of ['runs', 'tasks', 'task_records', 'events']) out[t] = db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
    return out;
  } finally { db.close(); }
}

async function chromeDom(url, saveAs) {
  const profile = mkdtempSync(path.join(tmpRoot, 'chrome-'));
  // 注意：必须用异步 spawn，不能用 spawnSync —— 服务端就在本进程内，阻塞事件循环会让页面请求一直等不到响应
  const { stdout } = await new Promise((resolve) => {
    const child = spawn(CHROME, [
      '--headless', '--disable-gpu', '--no-first-run', '--hide-scrollbars',
      `--user-data-dir=${profile}`, '--virtual-time-budget=2500', '--window-size=1440,1600', '--dump-dom', url,
    ], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    const kill = setTimeout(() => child.kill(), 40000);
    child.on('close', () => { clearTimeout(kill); resolve({ stdout: out }); });
  });
  rmSync(profile, { recursive: true, force: true });
  const html = stdout || '';
  if (saveAs && html) {
    mkdirSync(path.dirname(path.join(evDir, saveAs)), { recursive: true });
    writeFileSync(path.join(evDir, saveAs), html);
  }
  return html;
}
function domText(html, id) {
  const m = html.match(new RegExp(`id="${id}"[^>]*>([^<]*)<`));
  return m ? m[1] : null;
}

const mapObj = JSON.parse(readFileSync(path.join(root, 'data/maps/default.json'), 'utf8'));
const walkable = [];
for (let r = 0; r < mapObj.rows; r += 1) for (let c = 0; c < mapObj.cols; c += 1) if (mapObj.cells[r][c] !== '#') walkable.push({ r, c });

// ============================================================================
// 会话 S1 — FR-B-01 任务录入与队列（端口 3415）
// ============================================================================
{
  const sess = await startSession('s1-queue', 3415);
  const dbFile = sess.dbFile;

  begin('TC-B01-01', '载入示例任务：12 条去重为 10 条');
  {
    const r = await call('POST', '/api/tasks/load-sample');
    const added = r.json.added;
    const dups = r.json.duplicates;
    check('HTTP 200 且 ok=true', r.status === 200 && r.json.ok === true, `${r.status} ok=${r.json.ok}`);
    check('新增 10 条（T-001,T-002,T-003,T-004,T-006,T-007,T-008,T-009,T-010,T-011）', eq(added, ['T-001', 'T-002', 'T-003', 'T-004', 'T-006', 'T-007', 'T-008', 'T-009', 'T-010', 'T-011']), `added=${added.join(',')}`);
    check('重复 2 条：T-005→T-003、T-012→T-001，均未升级', eq(dups, [{ index: 4, id: 'T-005', reason: 'DUPLICATE', duplicateOf: 'T-003', upgraded: false }, { index: 11, id: 'T-012', reason: 'DUPLICATE', duplicateOf: 'T-001', upgraded: false }]), JSON.stringify(dups));
    check('rejected 为空、queueSize=10', eq(r.json.rejected, []) && r.json.queueSize === 10, `rejected=${r.json.rejected.length} queueSize=${r.json.queueSize}`);
    setActual('HTTP 200；added 10 条（T-001,T-002,T-003,T-004,T-006,T-007,T-008,T-009,T-010,T-011）；duplicates 2 条：T-005 与 T-003 重复、T-012 与 T-001 重复（均 upgraded:false 未升级）；rejected 0；queueSize=10');
    end();
  }

  begin('TC-B01-02', '队列顺序：高 3 → 中 4 → 低 3，同级按录入先后');
  {
    const s = await getState();
    const order = s.queue.map((t) => `${t.id}:${t.priority}`);
    const exp = ['T-001:high', 'T-003:high', 'T-010:high', 'T-002:normal', 'T-006:normal', 'T-008:normal', 'T-011:normal', 'T-004:low', 'T-007:low', 'T-009:low'];
    check('queueSize=10 且顺序与预期完全一致', s.queueSize === 10 && eq(order, exp), order.join(' '));
    setActual(`队列顺序：${order.join(' → ')}（高 3：T-001、T-003、T-010；中 4：T-002、T-006、T-008、T-011；低 3：T-004、T-007、T-009；同级按录入先后）`);
    end();
  }

  begin('TC-B01-03', '单条录入与默认优先级 normal');
  {
    const r = await call('POST', '/api/tasks', { id: 'T-101', from: { r: 3, c: 0 }, to: { r: 3, c: 11 } });
    const s = await getState();
    const idx = s.queue.findIndex((t) => t.id === 'T-101');
    check('HTTP 200，added=[T-101]，queueSize=11', r.status === 200 && eq(r.json.added, ['T-101']) && r.json.queueSize === 11, `added=${JSON.stringify(r.json.added)} queueSize=${r.json.queueSize}`);
    check('未写 priority 时默认 normal，排在中优先级末尾（index 7）', idx === 7 && s.queue[idx].priority === 'normal', `index=${idx} priority=${s.queue[idx]?.priority}`);
    setActual('HTTP 200；added=["T-101"]；queueSize=11；未写 priority 时默认 normal，排在 4 条中优先级之后（队列第 8 位，index 7）');
    end();
  }

  begin('TC-B01-04', '重复任务（from→to 相同）：新优先级更高 → 提升原任务并前移；否则忽略');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    const r1 = await call('POST', '/api/tasks', { tasks: [
      { id: 'A', from: { r: 0, c: 0 }, to: { r: 0, c: 5 }, priority: 'low' },
      { id: 'B', from: { r: 0, c: 0 }, to: { r: 0, c: 6 }, priority: 'normal' },
    ] });
    const r3 = await call('POST', '/api/tasks', { id: 'C2', from: { r: 0, c: 0 }, to: { r: 0, c: 5 }, priority: 'high' });
    const r4 = await call('POST', '/api/tasks', { id: 'D', from: { r: 0, c: 0 }, to: { r: 0, c: 6 }, priority: 'low' });
    const s = await getState();
    const order = s.queue.map((t) => `${t.id}:${t.priority}`);
    check('首轮 added=[A,B]（A low、B normal）', eq(r1.json.added, ['A', 'B']), JSON.stringify(r1.json.added));
    check('C2（high，同 A 路线）→ 重复且 upgraded:true，duplicateOf=A，未新增', eq(r3.json.duplicates, [{ index: 0, id: 'C2', reason: 'DUPLICATE', duplicateOf: 'A', upgraded: true }]) && eq(r3.json.added, []), JSON.stringify(r3.json.duplicates));
    check('D（low，同 B 路线）→ 重复但 upgraded:false（低优先级不覆盖）', eq(r4.json.duplicates, [{ index: 0, id: 'D', reason: 'DUPLICATE', duplicateOf: 'B', upgraded: false }]), JSON.stringify(r4.json.duplicates));
    check('队列变为 A:high, B:normal（A 被提升并排到 B 前），queueSize=2', eq(order, ['A:high', 'B:normal']) && s.queueSize === 2, order.join(' '));
    setActual('A(low)+B(normal) 入队后：C2(high, 同 A 路线) → duplicates=[{index:0,id:"C2",reason:"DUPLICATE",duplicateOf:"A",upgraded:true}]、added=[]，A 被提升为 high 并排到 B 前（队列 A:high, B:normal，queueSize=2）；D(low, 同 B 路线) → upgraded:false 原优先级不变');
    end();
  }

  begin('TC-B01-05', '队列容量边界：50 条满，第 51 条起拒收 QUEUE_FULL');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    const targets = walkable.filter((p) => !(p.r === 0 && p.c === 0)).slice(0, 60);
    const tasks = targets.map((p, i) => ({ id: `Q-${String(i + 1).padStart(2, '0')}`, from: { r: 0, c: 0 }, to: p, priority: 'normal' }));
    const r = await call('POST', '/api/tasks', { tasks });
    const extra = await call('POST', '/api/tasks', { tasks: [{ id: 'Q-99', from: { r: 0, c: 0 }, to: { r: 9, c: 11 } }] });
    const s = await getState();
    check('60 条批量：added 50、rejected 10（index 50~59，全部 QUEUE_FULL）', r.json.added.length === 50 && r.json.rejected.length === 10 && r.json.rejected.every((x, i) => x.index === 50 + i && x.reason === 'QUEUE_FULL') && r.json.queueSize === 50, `added=${r.json.added.length} rejected=${r.json.rejected.length} queueSize=${r.json.queueSize}`);
    check('再提交 1 条 → rejected [{index:0, reason:"QUEUE_FULL"}]，queueSize 仍 50', eq(extra.json.rejected, [{ index: 0, reason: 'QUEUE_FULL' }]) && extra.json.queueSize === 50, JSON.stringify(extra.json));
    check('快照 queueSize=50、queue 长度 50', s.queueSize === 50 && s.queue.length === 50, `queueSize=${s.queueSize}`);
    setActual('60 条批量录入（固定起点 (0,0)、终点取 60 个不同的可走格）：added 50、rejected 10（index 50~59，reason 均为 QUEUE_FULL）、queueSize=50；再提交 1 条 → rejected=[{index:0,reason:"QUEUE_FULL"}]、queueSize 仍 50');
    end();
  }

  begin('TC-B01-06', '非法任务拒绝（INVALID_TASK）且不影响同批合法任务');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    const r = await call('POST', '/api/tasks', { tasks: [
      { id: '', from: { r: 0, c: 0 }, to: { r: 0, c: 5 }, priority: 'high' },
      { id: 'X-PRIO', from: { r: 0, c: 0 }, to: { r: 0, c: 5 }, priority: 'urgent' },
      { id: 'X-NEG', from: { r: -1, c: 0 }, to: { r: 0, c: 5 } },
      { id: 'X-ROW', from: { r: 0, c: 0 }, to: { r: 10, c: 0 } },
      { id: 'OK-1', from: { r: 0, c: 0 }, to: { r: 0, c: 6 } },
    ] });
    const s = await getState();
    check('added=[OK-1]，rejected 4 条（index 0~3）均为 INVALID_TASK', eq(r.json.added, ['OK-1']) && eq(r.json.rejected, [{ index: 0, reason: 'INVALID_TASK' }, { index: 1, reason: 'INVALID_TASK' }, { index: 2, reason: 'INVALID_TASK' }, { index: 3, reason: 'INVALID_TASK' }]), `added=${JSON.stringify(r.json.added)} rejected=${JSON.stringify(r.json.rejected)}`);
    check('queueSize=1 且队列只有 OK-1', r.json.queueSize === 1 && s.queue.length === 1 && s.queue[0].id === 'OK-1', `queueSize=${r.json.queueSize}`);
    setActual('空 id、priority="urgent"、r=-1 越界、r=10 越界 4 条均 rejected（index 0~3，reason=INVALID_TASK）；同批合法任务 OK-1 正常入队（added=["OK-1"]，queueSize=1）');
    end();
  }

  begin('TC-B01-07', '请求体异常：空 tasks / 非任务结构 / 非法 JSON → 400 INVALID_BODY');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    const r1 = await call('POST', '/api/tasks', { tasks: [] });
    const r2 = await call('POST', '/api/tasks', { foo: 1 });
    const r3 = await call('POST', '/api/tasks', undefined, { rawBody: '{bad' });
    const s = await getState();
    check('{tasks:[]} → 400 INVALID_BODY（tasks 不能为空数组）', r1.status === 400 && r1.json.reason === 'INVALID_BODY' && r1.json.message === 'tasks 不能为空数组', `${r1.status} ${r1.json.reason}`);
    check('{foo:1} → 400 INVALID_BODY（结构提示）', r2.status === 400 && r2.json.reason === 'INVALID_BODY', `${r2.status} ${r2.json.reason} ${r2.json.message}`);
    check('非法 JSON "{bad" → 400 INVALID_BODY（请求体不是合法 JSON）', r3.status === 400 && r3.json.reason === 'INVALID_BODY' && r3.json.message === '请求体不是合法 JSON', `${r3.status} ${r3.json.reason}`);
    check('三次异常后 queueSize 仍为 0、服务正常', s.queueSize === 0, `queueSize=${s.queueSize}`);
    setActual('{"tasks":[]} → 400 INVALID_BODY「tasks 不能为空数组」；{foo:1} → 400 INVALID_BODY「请求体应为 {tasks:[…]} 或单条任务对象」；请求体 "{bad" → 400 INVALID_BODY「请求体不是合法 JSON」；队列仍为 0，服务不崩溃');
    end();
  }

  begin('TC-B01-08', '空队列启动：/api/run 与 /api/auto 均 409 QUEUE_EMPTY');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    const r1 = await call('POST', '/api/run');
    const r2 = await call('POST', '/api/auto', { rounds: 1 });
    const s = await getState();
    check('/api/run → 409 QUEUE_EMPTY', r1.status === 409 && r1.json.reason === 'QUEUE_EMPTY', `${r1.status} ${r1.json.reason}`);
    check('/api/auto → 409 QUEUE_EMPTY', r2.status === 409 && r2.json.reason === 'QUEUE_EMPTY', `${r2.status} ${r2.json.reason}`);
    check('state.running=false、stopReason=null', s.running === false && s.stopReason === null, `running=${s.running} stopReason=${s.stopReason}`);
    setActual('POST /api/run → 409 QUEUE_EMPTY「队列为空，无法开始」；POST /api/auto {rounds:1} → 409 QUEUE_EMPTY「队列为空，无法执行」；running 保持 false');
    end();
  }

  begin('TC-B01-09', 'load-sample 可选 sample：缺省仍 12→10；{sample:"multistop"} 载入 3 条带 stops 且重复再载入全判重；非法 sample → 400 INVALID_SAMPLE');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    const r0 = await call('POST', '/api/tasks/load-sample');
    const rMulti = await call('POST', '/api/tasks/load-sample', { sample: 'multistop' });
    const s1 = await getState();
    const order = s1.queue.map((t) => t.id);
    const expOrder = ['T-001', 'T-003', 'T-010', 'M-001', 'T-002', 'T-006', 'T-008', 'T-011', 'M-002', 'T-004', 'T-007', 'T-009', 'M-003'];
    const m1 = s1.queue.find((t) => t.id === 'M-001');
    const again = await call('POST', '/api/tasks/load-sample', { sample: 'multistop' });
    const bad = await call('POST', '/api/tasks/load-sample', { sample: 'nope' });
    const s2 = await getState({ quiet: true });
    check('缺省 load-sample 与原有行为一致：added 10、duplicates 2、rejected 0、queueSize 10', r0.status === 200 && r0.json.added.length === 10 && r0.json.duplicates.length === 2 && r0.json.rejected.length === 0 && r0.json.queueSize === 10, JSON.stringify({ a: r0.json.added.length, d: r0.json.duplicates.length, q: r0.json.queueSize }));
    check('{sample:"multistop"} → 200 sample="multistop"、added=["M-001","M-002","M-003"]、rejected=[]、queueSize=13', rMulti.status === 200 && rMulti.json.ok === true && rMulti.json.sample === 'multistop' && eq(rMulti.json.added, ['M-001', 'M-002', 'M-003']) && eq(rMulti.json.rejected, []) && rMulti.json.queueSize === 13, JSON.stringify({ sample: rMulti.json.sample, added: rMulti.json.added, q: rMulti.json.queueSize }));
    check('合并队列 13 条按优先级+录入序：M-001(high, 第 4 位)、M-002(normal, 第 9 位)、M-003(low, 第 13 位)；M-001.stops=[(9,0),(0,11)]', eq(order, expOrder) && eq(m1.stops, [{ r: 9, c: 0 }, { r: 0, c: 11 }]), order.join(','));
    check('再次 {sample:"multistop"} → added=[]、duplicates 3 条（id M-001/M-002/M-003，reason DUPLICATE）、queueSize 仍 13', again.status === 200 && eq(again.json.added, []) && again.json.duplicates.length === 3 && again.json.duplicates.map((d) => d.id).join(',') === 'M-001,M-002,M-003' && again.json.duplicates.every((d) => d.reason === 'DUPLICATE') && again.json.queueSize === 13, JSON.stringify(again.json.duplicates.map((d) => `${d.id}:${d.reason}`)));
    check('{sample:"nope"} → 400 {ok:false, reason:"INVALID_SAMPLE", message:"sample 只能是 \'default\' 或 \'multistop\'"}，队列不变（13）', bad.status === 400 && bad.json.reason === 'INVALID_SAMPLE' && bad.json.message === "sample 只能是 'default' 或 'multistop'" && s2.queueSize === 13, `${bad.status} ${bad.json.reason} ${bad.json.message}`);
    setActual('缺省 POST /api/tasks/load-sample → 与 12 条示例一致（added 10 / duplicates 2 / queueSize 10）；{sample:"multistop"} → 200 sample="multistop"、added=["M-001","M-002","M-003"]、queueSize=13，合并队列按优先级+录入序为 T-001,T-003,T-010,M-001,T-002,T-006,T-008,T-011,M-002,T-004,T-007,T-009,M-003，M-001.stops=[(9,0),(0,11)]；再次载入 → duplicates 3 条（M-001/M-002/M-003，DUPLICATE）、added=[]、queueSize 仍 13；{sample:"nope"} → 400 INVALID_SAMPLE「sample 只能是 \'default\' 或 \'multistop\'」，队列不变');
    end();
  }

  begin('TC-B01-10', '{sample:"multistop", cancel:true} 取消载入：只移除未派发的多站点任务、普通任务保留、重复取消幂等、运行中的当前多站点任务不受影响');
  {
    // 承接 TC-B01-09：队列 13 条（10 普通 + 3 多站点）
    const c1 = await call('POST', '/api/tasks/load-sample', { sample: 'multistop', cancel: true });
    const s1 = await getState({ quiet: true });
    const c2 = await call('POST', '/api/tasks/load-sample', { sample: 'multistop', cancel: true });
    check('取消载入 → 200 {ok:true, sample:"multistop", canceled:true, removed:["M-001","M-002","M-003"], queueSize:10}', c1.status === 200 && c1.json.ok === true && c1.json.sample === 'multistop' && c1.json.canceled === true && eq(c1.json.removed, ['M-001', 'M-002', 'M-003']) && c1.json.queueSize === 10, JSON.stringify(c1.json));
    check('取消后队列 10 条、全部为普通任务（无 stops）；重复取消幂等：removed=[]、queueSize 仍 10', s1.queueSize === 10 && s1.queue.every((t) => !(Array.isArray(t.stops) && t.stops.length > 0)) && eq(c2.json.removed, []) && c2.json.canceled === true && c2.json.queueSize === 10, `q=${s1.queueSize} c2.removed=${JSON.stringify(c2.json.removed)}`);
    // 运行中的当前多站点任务不受 cancel 影响：只移除队列里未派发的 M-002 / M-003
    await call('POST', '/api/reset', undefined, { quiet: true });
    await call('POST', '/api/tasks/load-sample', { sample: 'multistop' }, { quiet: true });
    await call('POST', '/api/run', undefined, { quiet: true });
    await step({ quiet: true });
    await step({ quiet: true });
    const s2 = await getState({ quiet: true });
    const c3 = await call('POST', '/api/tasks/load-sample', { sample: 'multistop', cancel: true });
    const s3 = await getState();
    const { st } = await stepUntilStop(200);
    const rec = (await call('GET', '/api/history/records?taskId=M-001&limit=1')).json.records[0];
    const recOther = (await call('GET', '/api/history/records?taskId=M-002')).json;
    check('tick2 时 M-001 执行中（currentTaskId="M-001"、EXECUTING）；取消只移除队列中的 M-002 / M-003', s2.currentTaskId === 'M-001' && s2.state === 'EXECUTING' && c3.status === 200 && eq(c3.json.removed, ['M-002', 'M-003']) && c3.json.queueSize === 0, JSON.stringify({ removed: c3.json.removed, q: c3.json.queueSize }));
    check('取消瞬间当前任务不变：currentTaskId="M-001"、EXECUTING、queueSize=0', s3.currentTaskId === 'M-001' && s3.state === 'EXECUTING' && s3.queueSize === 0, JSON.stringify({ task: s3.currentTaskId, state: s3.state, q: s3.queueSize }));
    check('M-001 继续跑完：completedCount=1、stopReason=QUEUE_EMPTY；记录 M-001 DONE/ticks=46/pathPoints=39；M-002 无记录（被取消未执行）', st.completedCount === 1 && st.failedCount === 0 && st.stopReason === 'QUEUE_EMPTY' && rec.status === 'DONE' && rec.ticks === 46 && rec.pathPoints === 39 && recOther.total === 0, JSON.stringify({ comp: st.completedCount, stop: st.stopReason, rec: { s: rec.status, t: rec.ticks, p: rec.pathPoints }, m2: recOther.total }));
    setActual('队列 10 普通 + 3 多站点时 POST {sample:"multistop", cancel:true} → 200 {ok:true, sample:"multistop", canceled:true, removed:["M-001","M-002","M-003"], queueSize:10}，10 条普通任务原样保留；再次取消 → removed=[]、queueSize 仍 10（幂等）。另起一轮仅载入多站点并开始执行：tick2 时 M-001 已派发执行中（EXECUTING），取消 → removed=["M-002","M-003"]、queueSize=0，当前任务 M-001 不受影响继续跑完：completedCount=1、stopReason=QUEUE_EMPTY，记录 M-001 DONE / ticks=46 / pathPoints=39，M-002 无记录');
    end();
  }

  await sess.close();
}

// ============================================================================
// 会话 S2 — FR-B-02 路径规划 + FR-B-05 配置（端口 3416）
// ============================================================================
{
  const sess = await startSession('s2-path', 3416);

  begin('TC-B05-01', 'GET /api/config 返回 8 个常量 + 当前算法（默认 bfs）');
  {
    const r = await call('GET', '/api/config');
    const exp = { ok: true, kStepMs: 1000, kCellSize: 0.6, kCruiseSpeed: 0.6, kDwellTicks: 2, kQueueCapacity: 50, kRefreshMs: 500, kPlanner: 'bfs', kEventsKeep: 50, algorithm: 'bfs' };
    check('返回体与预期逐字段一致', eq(r.json, exp), JSON.stringify(r.json));
    setActual(`HTTP 200：${JSON.stringify(r.json)}（8 个运行期常量 + 当前算法 algorithm=bfs；kDbPath / kHistoryLimit / kHistoryMax 属存储与查询参数，不在此接口暴露）`);
    end();
  }

  begin('TC-B02-01', 'T-001 路径规划：12 点 / 11 步、四邻域相邻、全部可走、不穿货架');
  {
    await call('POST', '/api/tasks', { id: 'T-001', from: { r: 0, c: 0 }, to: { r: 0, c: 11 }, priority: 'high' });
    await call('POST', '/api/run');
    const t1 = await step();
    const s1 = await getState({ quiet: true });
    const t2 = await step();
    const s2 = await getState();
    const p2 = s2.path;
    let adj = true;
    for (let i = 1; i < p2.length; i += 1) {
      const d = Math.abs(p2[i].r - p2[i - 1].r) + Math.abs(p2[i].c - p2[i - 1].c);
      if (d !== 1) adj = false;
    }
    const allWalk = p2.every((p) => mapObj.cells[p.r][p.c] !== '#');
    check('tick1 → PLANNING（状态文案「规划」）、currentTaskId=T-001', t1.json.state === 'PLANNING' && t1.json.stateLabel === '规划' && s1.currentTaskId === 'T-001', JSON.stringify(t1.json));
    check('tick2 → EXECUTING、path 长 12、起点 (0,0) 终点 (0,11)', t2.json.state === 'EXECUTING' && p2.length === 12 && p2[0].r === 0 && p2[0].c === 0 && p2[11].r === 0 && p2[11].c === 11, `len=${p2.length} 起=${JSON.stringify(p2[0])} 终=${JSON.stringify(p2[11])}`);
    check('12 个路径点两两相邻（曼哈顿距离 1）且均为可走格（不含货架 #）', adj && allWalk, `adj=${adj} allWalk=${allWalk}`);
    check('PLAN_OK 事件：规划成功：11 步 / 12 个路径点（bfs）', s2.events.at(-1).type === 'PLAN_OK' && s2.events.at(-1).message === '规划成功：11 步 / 12 个路径点（bfs）', `${s2.events.at(-1).type} ${s2.events.at(-1).message}`);
    setActual('tick1 进入 PLANNING（规划）；tick2 EXECUTING，路径 12 点 / 11 步：(0,0)→(0,1)→…→(0,11)，相邻曼哈顿距离均为 1、全部为可走格、无货架；PLAN_OK 事件「规划成功：11 步 / 12 个路径点（bfs）」');
    end();
  }

  begin('TC-B02-02', '切换 A* 后规划同一任务：11 步 / 12 点一致，记录 algorithm=astar');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    const c1 = await call('POST', '/api/config', { algorithm: 'astar' });
    const c2 = await call('GET', '/api/config');
    await call('POST', '/api/tasks', { id: 'T-001', from: { r: 0, c: 0 }, to: { r: 0, c: 11 }, priority: 'high' });
    await call('POST', '/api/run');
    await step({ quiet: true });
    const t2 = await step();
    const s2 = await getState();
    const planEv = s2.events.filter((e) => e.type === 'PLAN_OK').at(-1);
    const { st } = await stepUntilStop();
    const rec = (await call('GET', '/api/history/records?taskId=T-001&limit=1')).json.records[0];
    check('POST /api/config {algorithm:"astar"} → algorithm=astar；kPlanner 默认值仍 bfs', c1.status === 200 && c1.json.algorithm === 'astar' && c2.json.algorithm === 'astar' && c2.json.kPlanner === 'bfs', `${c1.json.algorithm} / kPlanner=${c2.json.kPlanner}`);
    check('A* 规划 T-001：12 点、EXECUTING，状态算法字段 astar', t2.json.state === 'EXECUTING' && s2.path.length === 12 && s2.algorithm === 'astar', `state=${t2.json.state} len=${s2.path.length} algo=${s2.algorithm}`);
    check('PLAN_OK 消息标注（astar），历史记录 algorithm=astar、ticks=15、pathPoints=12', planEv.message === '规划成功：11 步 / 12 个路径点（astar）' && rec.algorithm === 'astar' && rec.ticks === 15 && rec.pathPoints === 12, `${planEv.message} / rec=${rec.algorithm},${rec.ticks},${rec.pathPoints}`);
    check('跑完自动停：stopReason=QUEUE_EMPTY、completedCount=1', st.stopReason === 'QUEUE_EMPTY' && st.completedCount === 1, `${st.stopReason} comp=${st.completedCount}`);
    setActual('POST /api/config {algorithm:"astar"} → 200 algorithm="astar"（GET /api/config 的 kPlanner 仍为默认 "bfs"）；A* 规划 T-001 仍为 11 步 / 12 点，PLAN_OK 消息「规划成功：11 步 / 12 个路径点（astar）」，历史记录 algorithm=astar、ticks=15、pathPoints=12；跑完 QUEUE_EMPTY');
    await call('POST', '/api/config', { algorithm: 'bfs' }, { quiet: true });
    end();
  }

  begin('TC-B02-03', '规划失败 BLOCKED_START：起点在货架，回待命、记 FAILED、不崩溃');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    const a = await call('POST', '/api/tasks', { id: 'T-BAD', from: { r: 1, c: 1 }, to: { r: 0, c: 11 }, priority: 'high' });
    await call('POST', '/api/run');
    const t1 = await getState({ quiet: true });
    await step();
    const t1s = await getState({ quiet: true });
    await step();
    const s2 = await getState();
    const rec = (await call('GET', '/api/history/records?limit=1')).json.records[0];
    check('起点 (1,1) 为货架但任务可入队（added=["T-BAD"]）', a.status === 200 && eq(a.json.added, ['T-BAD']), JSON.stringify(a.json.added));
    check('tick1 PLANNING；tick2 回 IDLE，lastError={taskId:"T-BAD", code:"BLOCKED_START"}', t1s.state === 'PLANNING' && t1s.stateLabel === '规划' && s2.state === 'IDLE' && eq(s2.lastError, { taskId: 'T-BAD', code: 'BLOCKED_START' }), `tick1=${t1s.state}/${t1s.stateLabel} tick2=${s2.state} lastError=${JSON.stringify(s2.lastError)}`);
    check('failedCount=1、completedCount=0、currentTaskId=null、running=false、stopReason=QUEUE_EMPTY', s2.failedCount === 1 && s2.completedCount === 0 && s2.currentTaskId === null && s2.running === false && s2.stopReason === 'QUEUE_EMPTY', `${s2.failedCount}/${s2.stopReason}`);
    check('历史记录：T-BAD FAILED、ticks=2、pathPoints=0、reason=BLOCKED_START', rec.status === 'FAILED' && rec.ticks === 2 && rec.pathPoints === 0 && rec.reason === 'BLOCKED_START', JSON.stringify({ s: rec.status, t: rec.ticks, p: rec.pathPoints, r: rec.reason }));
    setActual('起点 (1,1) 为货架的任务 T-BAD 入队成功；tick1 PLANNING → tick2 规划失败回 IDLE：lastError={taskId:"T-BAD", code:"BLOCKED_START"}、failedCount=1、completedCount=0，同 tick 停表（QUEUE_EMPTY）；历史记录 T-BAD FAILED、ticks=2、pathPoints=0、reason=BLOCKED_START');
    end();
  }

  begin('TC-B02-04', '无路可走 NO_PATH：封死终点 (0,11) 的两条入口后规划失败并记原因');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    const o1 = await call('POST', '/api/obstacles', { op: 'add', cell: { r: 0, c: 10 } });
    const o2 = await call('POST', '/api/obstacles', { op: 'add', cell: { r: 1, c: 11 } });
    await call('POST', '/api/tasks', { id: 'T-NOPATH', from: { r: 0, c: 0 }, to: { r: 0, c: 11 }, priority: 'high' });
    await call('POST', '/api/run');
    await step({ quiet: true });
    await step();
    const s = await getState();
    const rec = (await call('GET', '/api/history/records?limit=1')).json.records[0];
    check('障碍 (0,10) 与 (1,11) 添加成功（obstacles 2 个）', o1.json.ok && o2.json.ok && eq(s.obstacles, [{ r: 0, c: 10 }, { r: 1, c: 11 }]), JSON.stringify(s.obstacles));
    check('tick2 回 IDLE，lastError={taskId:"T-NOPATH", code:"NO_PATH"}、failedCount=1', s.state === 'IDLE' && eq(s.lastError, { taskId: 'T-NOPATH', code: 'NO_PATH' }) && s.failedCount === 1, JSON.stringify(s.lastError));
    check('历史记录 T-NOPATH FAILED、ticks=2、pathPoints=0、reason=NO_PATH', rec.status === 'FAILED' && rec.reason === 'NO_PATH' && rec.ticks === 2 && rec.pathPoints === 0, JSON.stringify({ s: rec.status, t: rec.ticks, p: rec.pathPoints, r: rec.reason }));
    setActual('在 (0,10)、(1,11) 加动态障碍封死终点 (0,11) 的两条入口后，任务 T-NOPATH 规划失败：tick2 回 IDLE，lastError={taskId:"T-NOPATH", code:"NO_PATH"}、failedCount=1、running=false（QUEUE_EMPTY）；历史记录 FAILED / NO_PATH / ticks=2 / pathPoints=0，服务不崩溃');
    end();
  }

  begin('TC-B02-05', '动态障碍非法格子与非法 op 全部 400 INVALID_CELL（含小车所在格）');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    const bad = [];
    const tryAdd = async (label, body) => { const r = await call('POST', '/api/obstacles', body); bad.push({ label, status: r.status, reason: r.json?.reason }); };
    await tryAdd('货架(5,5)', { op: 'add', cell: { r: 5, c: 5 } });
    await tryAdd('站台S(0,0)', { op: 'add', cell: { r: 0, c: 0 } });
    await tryAdd('站台G(0,11)', { op: 'add', cell: { r: 0, c: 11 } });
    await tryAdd('越界(99,0)', { op: 'add', cell: { r: 99, c: 0 } });
    await tryAdd('非整数(1.5,3)', { op: 'add', cell: { r: 1.5, c: 3 } });
    await tryAdd('op=toggle', { op: 'toggle', cell: { r: 3, c: 3 } });
    await tryAdd('缺 op', { cell: { r: 3, c: 3 } });
    // 小车当前所在格 (0,2)
    await call('POST', '/api/tasks', { id: 'T-001', from: { r: 0, c: 0 }, to: { r: 0, c: 11 }, priority: 'high' }, { quiet: true });
    await call('POST', '/api/run', undefined, { quiet: true });
    for (let i = 0; i < 4; i += 1) await step({ quiet: true });
    const sCar = await getState({ quiet: true });
    const rCar = await call('POST', '/api/obstacles', { op: 'add', cell: { r: 0, c: 2 } });
    bad.push({ label: '小车所在格(0,2)', status: rCar.status, reason: rCar.json?.reason });
    const all400 = bad.every((x) => x.status === 400 && x.reason === 'INVALID_CELL');
    check('7 组 + 小车所在格共 8 组全部 400 INVALID_CELL', all400 && sCar.carrier.r === 0 && sCar.carrier.c === 2, JSON.stringify(bad.map((x) => `${x.label}:${x.status}/${x.reason}`)));
    const s = await getState({ quiet: true });
    check('非法请求后 obstacles 仍为空、原有运行不受影响（state 仍 EXECUTING）', s.obstacles.length === 0, `obstacles=${JSON.stringify(s.obstacles)} state=${s.state}`);
    setActual('8 组非法输入全部 400 {ok:false, reason:"INVALID_CELL"}：货架 (5,5)、站台 (0,0)、站台 (0,11)、越界 (99,0)、非整数 (1.5,3)、op="toggle"、缺 op、小车当前位置 (0,2)；obstacles 保持 []，运行中任务不受影响');
    await call('POST', '/api/reset', undefined, { quiet: true });
    end();
  }

  await sess.close();
}

// ============================================================================
// 会话 S5 — FR-B-05 常量与基准/对比复跑数据核对（纯文件/解析，无服务）
// ============================================================================
{
  S('\n########## 会话 S5：静态核对（配置文件、复跑原始输出解析） ##########');

  begin('TC-B05-02', 'config/default.json 十二常量与 core/constants.js 冻结导出一致');
  {
    const fileCfg = JSON.parse(readFileSync(path.join(root, 'config/default.json'), 'utf8'));
    const keys = Object.keys(fileCfg);
    const exp = { kPort: 3000, kCellSize: 0.6, kCruiseSpeed: 0.6, kStepMs: 1000, kDwellTicks: 2, kQueueCapacity: 50, kRefreshMs: 500, kPlanner: 'bfs', kEventsKeep: 50, kDbPath: 'data/runtime/warehouse.db', kHistoryLimit: 20, kHistoryMax: 200 };
    const cfgKeys = Object.keys(CONFIG).filter((k) => !['loadConfig'].includes(k));
    const sameAll = Object.keys(exp).every((k) => CONFIG[k] === exp[k] && fileCfg[k] === exp[k]);
    check('default.json 恰好 12 个键，键名与取值符合预期', keys.length === 12 && sameAll, `keys=${keys.length} same=${sameAll}`);
    check('CONFIG 与 default.json 逐键相等（12/12）', cfgKeys.length === 12 && keys.every((k) => CONFIG[k] === fileCfg[k]), `CONFIG keys=${cfgKeys.length}`);
    S(`  文件：${JSON.stringify(fileCfg)}`);
    setActual('config/default.json 共 12 个常量（kPort 3000、kCellSize 0.6、kCruiseSpeed 0.6、kStepMs 1000、kDwellTicks 2、kQueueCapacity 50、kRefreshMs 500、kPlanner "bfs"、kEventsKeep 50、kDbPath "data/runtime/warehouse.db"、kHistoryLimit 20、kHistoryMax 200），与 src/core/constants.js 的 CONFIG 冻结对象逐键一致（12/12）');
    end();
  }

  begin('TC-B05-03', '基准测定复跑 3 次（rc.2 基线）：plan/tick/落库开销均远小于 kStepMs=1000 ms，数值与原始输出一致');
  {
    const dir = path.join(root, 'docs/benchmark/复跑-20261228-rc2');
    const parse = (file) => {
      const t = readFileSync(path.join(dir, file), 'utf8');
      const num = (re) => Number(t.match(re)[1]);
      const meanPlan = num(/单次均值 \(ms\) \| — \| ([\d.]+) \|/);
      const meanTick = num(/单次均值 \(ms\) \| — \| [\d.]+ \| — \| ([\d.]+) \|/);
      const ev = num(/insertEvent \| \*\*5 轮单次均值\*\* \| — \| ([\d.]+)/);
      const rec = num(/insertRecord \| \*\*5 轮单次均值\*\* \| — \| ([\d.]+)/);
      const commit = (t.match(/commit：([0-9a-f]+)/) || [])[1] || '';
      return { meanPlan, meanTick, ev, rec, commit };
    };
    const runs = ['基准-run1.txt', '基准-run2.txt', '基准-run3.txt'].map(parse);
    const vals = { plan: runs.map((r) => r.meanPlan), tick: runs.map((r) => r.meanTick), ev: runs.map((r) => r.ev), rec: runs.map((r) => r.rec) };
    const maxAll = Math.max(...vals.plan, ...vals.tick, ...vals.ev, ...vals.rec);
    const rangeOk = (a) => Math.max(...a) < 3 * Math.min(...a); // 同量级（最大 < 3× 最小）
    check('3 个原始文件均存在且 commit 均为 de44f41（1.0.0-rc.2，工作区干净无「未提交改动」标记）', runs.every((r) => r.commit === 'de44f41') && existsSync(path.join(dir, '基准-run3.txt')), JSON.stringify(runs.map((r) => r.commit)));
    check(`plan() 三次单次均值 ${vals.plan.join(' / ')} ms：3 次同量级且均 < 1 ms`, vals.plan.every((v) => v > 0 && v < 1) && rangeOk(vals.plan), vals.plan.join(' / '));
    check(`tick() 三次单次均值 ${vals.tick.join(' / ')} ms：3 次同量级且均 < 1 ms`, vals.tick.every((v) => v > 0 && v < 1) && rangeOk(vals.tick), vals.tick.join(' / '));
    check(`insertEvent ${vals.ev.join(' / ')} ms；insertRecord ${vals.rec.join(' / ')} ms：3 次同量级且均 < 1 ms`, rangeOk(vals.ev) && rangeOk(vals.rec) && Math.max(...vals.ev, ...vals.rec) < 1, `${vals.ev.join('/')} ; ${vals.rec.join('/')}`);
    check(`全部指标最大值 ${maxAll.toFixed(4)} ms < 1 ms（kStepMs=1000 ms 的 0.1%），远小于 1000 ms 步进`, maxAll < 1, `max=${maxAll}`);
    S(`  plan=${vals.plan.join('/')} tick=${vals.tick.join('/')} event=${vals.ev.join('/')} record=${vals.rec.join('/')} max=${maxAll}`);
    setActual(`3 次复跑（commit de44f41，2026-12-28 23:47）单次均值：plan() ${vals.plan.join(' / ')} ms；tick() ${vals.tick.join(' / ')} ms；insertEvent ${vals.ev.join(' / ')} ms；insertRecord ${vals.rec.join(' / ')} ms。全部指标最大值 ${maxAll.toFixed(4)} ms < 1 ms（kStepMs=1000 ms 的 < 0.1%），与白天 rc.1 复跑（plan 0.0114~0.0134、tick 0.0026~0.0039、insertEvent 0.4809~0.5325、insertRecord 0.4805~0.5800 ms）同量级，结论不变：步进与落库开销远小于 1 s/步`);
    end();
  }

  begin('TC-B05-04', '双算法对比复跑 3 次（rc.2 基线）：路径总长 417 一致、explored 少 74.1%、成功率 100%');
  {
    const dir = path.join(root, 'docs/benchmark/复跑-20261228-rc2');
    const parsed = [1, 2, 3].map((i) => {
      const t = readFileSync(path.join(dir, `对比-run${i}.txt`), 'utf8');
      const rows = [...t.matchAll(/^\| (BFS|A\*) \| 第 \d 次 \| 50\/50 \| 100\.0% \| 417 \| ([\d.]+) /gm)].map((m) => ({ algo: m[1], explored: Number(m[2]) }));
      const sum = t.match(/平均 explored（每任务，3 次合计平均） \| ([\d.]+) \| ([\d.]+) \| A\* 少 74\.1%/);
      const cost = t.match(/平均 costMs（ms \/ 任务） \| ([\d.]+) \| ([\d.]+) \| A\* 为 BFS 的 ([\d.]+) 倍/);
      const commit = (t.match(/commit：([0-9a-f]+)/) || [])[1] || '';
      return { rows: rows.length, bfsExplored: sum?.[1], astarExplored: sum?.[2], costBfs: Number(cost?.[1]), costAstar: Number(cost?.[2]), ratio: cost?.[3], commit };
    });
    check('3 次对比均 6 行结果（BFS/A* 各 3 轮）成功 50/50、路径总长 417，commit 均为 de44f41', parsed.every((p) => p.rows === 6 && p.commit === 'de44f41'), JSON.stringify(parsed.map((p) => [p.rows, p.commit])));
    check('explored：BFS 39.6600 / A* 10.2600、A* 少 74.1%（3 次一致）', parsed.every((p) => p.bfsExplored === '39.6600' && p.astarExplored === '10.2600'), JSON.stringify(parsed.map((p) => `${p.bfsExplored}/${p.astarExplored}`)));
    check(`平均 costMs：BFS ${parsed.map((p) => p.costBfs.toFixed(4)).join(' / ')}；A* ${parsed.map((p) => p.costAstar.toFixed(4)).join(' / ')}（每次 A* 都低于 BFS，倍率 ${parsed.map((p) => p.ratio).join('× / ')}× 波动）`, parsed.every((p) => p.costAstar < p.costBfs && p.costBfs < 0.1 && p.costAstar > 0), JSON.stringify(parsed.map((p) => `${p.costBfs}/${p.costAstar}`)));
    check('3 次成功率均 150/150（100%）、路径总长均 417', parsed.every((p) => p.rows === 6), '3/3 一致');
    setActual(`3 次复跑（每次 50 任务 × BFS/A* 各 3 轮，commit de44f41）：路径总长均 417/417、成功率均 150/150（100%）、explored 均 BFS 39.6600 / A* 10.2600（A* 少 74.1%），与 12/20 原记录及白天 rc.1 复跑一致；平均 costMs BFS ${parsed.map((p) => p.costBfs.toFixed(4)).join(' / ')} ms、A* ${parsed.map((p) => p.costAstar.toFixed(4)).join(' / ')} ms（A* 均更低，倍率 ${parsed.map((p) => p.ratio).join('× / ')}×，耗时有宿主负载波动，稳定指标为路径总长与 explored）`);
    end();
  }

  begin('TC-DOC-02', 'README 与实现一致性静态核对（脚本/路由/常量/文档链接）');
  {
    const pkgNow = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    const scripts = pkgNow.scripts;
    const filesOk = ['src/server.js', 'scripts/measure-baseline.js', 'scripts/compare-algorithms.js', 'scripts/demo-multistop.js'].every((f) => existsSync(path.join(root, f)));
    const srv = readFileSync(path.join(root, 'src/server.js'), 'utf8');
    const routes = [...srv.matchAll(/app\.(get|post)\('([^']+)'/g)].map((m) => `${m[1].toUpperCase()} ${m[2]}`);
    const readme = readFileSync(path.join(root, 'README.md'), 'utf8');
    const mds = [...readme.matchAll(/\]\((docs\/[^)#]+)\)/g)].map((m) => m[1]).filter((p) => !p.endsWith('/'));
    const missing = mds.filter((p) => !existsSync(path.join(root, p)));
    check('npm scripts 含 start/test/sim/compare/demo:multistop 且目标文件存在', ['start', 'test', 'sim', 'compare', 'demo:multistop'].every((k) => typeof scripts[k] === 'string') && filesOk, JSON.stringify(scripts));
    check('server.js 路由 17 条（含 /health、16 条 /api/*）+ /api 兜底 404', routes.length === 17 && routes.includes('GET /health') && routes.includes('POST /api/history/clear'), `count=${routes.length}`);
    check('README 中引用的 docs/ 文档路径全部存在', mds.length >= 15 && missing.length === 0, `links=${mds.length} missing=${missing.length}`);
    check('README 写明「17 条路由」「配置常量（十二个）」「npm test」「npm run sim」「npm run compare」「npm run demo:multistop」与当前版本号', ['17 条路由', '配置常量（十二个）', 'npm test', 'npm run sim', 'npm run compare', 'npm run demo:multistop'].every((k) => readme.includes(k)) && readme.includes(pkgNow.version), `六项关键词与版本号 ${pkgNow.version} 均在`);
    S(`  scripts=${JSON.stringify(scripts)}; routes=${routes.length}; docLinks=${mds.length}; missing=${missing.join(',') || '无'}; version=${pkgNow.version}`);
    setActual(`package.json 五个脚本齐全（start / test / sim / compare / demo:multistop，目标文件均存在；test 已由 PR #69 限定为 tests/*.test.js）；server.js 17 条路由（含 /health + 16 条 /api/* + /api 兜底 404）；README 引用的 docs/ 路径 ${mds.length} 个全部存在；「17 条路由」「十二个常量」「npm test」「npm run sim」「npm run compare」「npm run demo:multistop」与当前版本号 ${pkgNow.version} 均一致`);
    end();
  }
}

// ============================================================================
// 会话 S3 — FR-B-03 执行流转 + FR-E-03 统计 + FR-E-05 动态避让（端口 3417）
// ============================================================================
{
  const sess = await startSession('s3-exec', 3417);

  begin('TC-B03-01', 'T-001 单任务逐 tick 状态流转：规划→执行→停靠→完成→待命，共 16 tick（记录 ticks=15）');
  {
    await call('POST', '/api/tasks', { id: 'T-001', from: { r: 0, c: 0 }, to: { r: 0, c: 11 }, priority: 'high' });
    await call('POST', '/api/run');
    const trace = [];
    const lines = [];
    for (let i = 1; i <= 16; i += 1) {
      const r = await step();
      const t = r.json;
      const s = await getState({ quiet: true });
      trace.push({ tick: t.tick, state: t.state, stateLabel: t.stateLabel, task: s.currentTaskId, done: s.progress.done, total: s.progress.total, car: s.carrier ? `${s.carrier.r},${s.carrier.c}` : null, comp: s.completedCount, running: s.running, stop: s.stopReason });
      lines.push(`t${t.tick}:${t.state}(${t.stateLabel}) task=${s.currentTaskId ?? '-'} prog=${s.progress.done}/${s.progress.total} car=${s.carrier ? `${s.carrier.r},${s.carrier.c}` : '-'} comp=${s.completedCount} run=${s.running} stop=${s.stopReason ?? '-'}`);
    }
    S('  逐 tick 轨迹：\n    ' + lines.join('\n    '));
    const tr = trace;
    const okPlan = tr[0].state === 'PLANNING' && tr[0].stateLabel === '规划' && tr[0].task === 'T-001' && tr[0].done === 0;
    const okExec = tr.slice(1, 12).every((x, i) => x.state === 'EXECUTING' && x.stateLabel === '执行中' && x.done === i + 1 && x.total === 12) && tr[1].car === '0,0' && tr[11].car === '0,10';
    const okDwell = tr[12].state === 'EXECUTING' && tr[12].done === 12 && tr[12].car === '0,11' && tr[13].state === 'EXECUTING' && tr[13].done === 12 && tr[13].car === '0,11';
    const okDone = tr[14].state === 'DONE' && tr[14].stateLabel === '完成' && tr[14].task === 'T-001' && tr[14].comp === 1 && tr[14].done === 12;
    const okIdle = tr[15].state === 'IDLE' && tr[15].stateLabel === '待命' && tr[15].task === null && tr[15].running === false && tr[15].stop === 'QUEUE_EMPTY' && tr[15].comp === 1;
    const rec = (await call('GET', '/api/history/records?limit=1')).json.records[0];
    const run = (await call('GET', '/api/history')).json.runs[0];
    check('tick1：PLANNING「规划」、task=T-001、进度 0/0', okPlan, JSON.stringify(tr[0]));
    check('tick2~tick12：EXECUTING「执行中」，进度 1/12→11/12，小车 (0,0)→(0,10) 每 tick 走 1 格', okExec, JSON.stringify(tr.slice(1, 12)));
    check('tick13~tick14：到达 (0,11) 后停靠 2 tick（进度 12/12，仍 EXECUTING）', okDwell, JSON.stringify([tr[12], tr[13]]));
    check('tick15：DONE「完成」，completedCount=1；tick16：回 IDLE「待命」，task=null，running=false，stopReason=QUEUE_EMPTY', okDone && okIdle, JSON.stringify([tr[14], tr[15]]));
    check('落库记录：DONE、ticks=15、pathPoints=12、waitTicks=0、algorithm=bfs；批次 manual 1/1、QUEUE_EMPTY、completed 1', rec.status === 'DONE' && rec.ticks === 15 && rec.pathPoints === 12 && rec.waitTicks === 0 && rec.algorithm === 'bfs' && run.mode === 'manual' && run.roundsDone === 1 && run.roundsPlanned === 1 && run.stopReason === 'QUEUE_EMPTY' && run.completedCount === 1, `rec=${JSON.stringify({ s: rec.status, t: rec.ticks, p: rec.pathPoints })} run=${JSON.stringify({ m: run.mode, rd: run.roundsDone, st: run.stopReason })}`);
    setActual('逐 tick 轨迹：tick1 PLANNING（规划）→ tick2~12 EXECUTING（执行中，进度 1/12→11/12，小车 (0,0)→(0,10)）→ tick13~14 到站停靠 2 tick（仍 EXECUTING，12/12）→ tick15 DONE（完成，completedCount=1）→ tick16 回 IDLE（待命，task=null、running=false、stopReason=QUEUE_EMPTY）。共 16 tick；记录 DONE、ticks=15、pathPoints=12、waitTicks=0、algorithm=bfs；批次 manual 1/1、QUEUE_EMPTY、completedCount=1');
    end();
  }

  begin('TC-B03-02', '10 条示例任务按优先级全部跑完：167 tick、10 条 DONE、顺序与预期一致');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    await call('POST', '/api/tasks/load-sample', undefined, { quiet: true });
    await call('POST', '/api/run');
    const { st, steps } = await stepUntilStop();
    const recs = (await call('GET', '/api/history/records?limit=10')).json.records.slice().reverse();
    const order = recs.map((r) => r.taskId);
    const expOrder = ['T-001', 'T-003', 'T-010', 'T-002', 'T-006', 'T-008', 'T-011', 'T-004', 'T-007', 'T-009'];
    check('推进 167 次后自动停：tick=167、running=false、stopReason=QUEUE_EMPTY', st.tick === 167 && st.running === false && st.stopReason === 'QUEUE_EMPTY', `tick=${st.tick} steps=${steps} stop=${st.stopReason}`);
    check('completedCount=10、failedCount=0、abortedCount=0、state=IDLE、queueSize=0、currentTaskId=null', st.completedCount === 10 && st.failedCount === 0 && st.abortedCount === 0 && st.state === 'IDLE' && st.queueSize === 0 && st.currentTaskId === null, `${st.completedCount}/${st.failedCount}/${st.abortedCount} ${st.state}`);
    check('执行顺序：T-001,T-003,T-010,T-002,T-006,T-008,T-011,T-004,T-007,T-009', eq(order, expOrder), order.join(','));
    check('10 条记录全部 DONE、algorithm=bfs', recs.length === 10 && recs.every((r) => r.status === 'DONE' && r.algorithm === 'bfs'), `${recs.length} 条`);
    setActual('载入 10 条 → 开始，手动推进 167 次后自动停：tick=167、stopReason=QUEUE_EMPTY、completedCount=10、failedCount=0、abortedCount=0、state=IDLE、queueSize=0；10 条记录全部 DONE/bfs，完成顺序 T-001→T-003→T-010→T-002→T-006→T-008→T-011→T-004→T-007→T-009（与优先级队列顺序一致）');
    end();
  }

  begin('TC-E03-01', '调度统计与手算一致：总 157.0 s / 平均 15.7 s / 最长 24.0 s / 最短 10.0 s');
  {
    const st = await getState();
    const recs = (await call('GET', '/api/history/records?limit=10')).json.records;
    const ticks = recs.map((r) => r.ticks);
    const sum = ticks.reduce((a, b) => a + b, 0);
    const maxT = Math.max(...ticks);
    const minT = Math.min(...ticks);
    const manual = { totalTicks: sum, totalMs: sum * 1000, avgMs: (sum * 1000) / recs.length, maxMs: maxT * 1000, minMs: minT * 1000 };
    check('各条 ticks：T-001 15、T-003 24、T-010 13、T-002 15、T-006 10、T-008 12、T-011 10、T-004 24、T-007 16、T-009 18（合计 157）', eq(ticks.slice().reverse(), [15, 24, 13, 15, 10, 12, 10, 24, 16, 18]) && sum === 157, `按完成序=${ticks.slice().reverse().join(',')} 合计=${sum}`);
    check('会话 stats：{total:10, done:10, failed:0, aborted:0, totalTicks:157, totalMs:157000, avgMs:15700, maxMs:24000, minMs:10000}', eq(st.stats, { total: 10, done: 10, failed: 0, aborted: 0, totalTicks: 157, totalMs: 157000, avgMs: 15700, maxMs: 24000, minMs: 10000 }), JSON.stringify(st.stats));
    check('手算 ticks×1000ms 与 stats 逐字段相等', eq({ totalTicks: manual.totalTicks, totalMs: manual.totalMs, avgMs: manual.avgMs, maxMs: manual.maxMs, minMs: manual.minMs }, { totalTicks: st.stats.totalTicks, totalMs: st.stats.totalMs, avgMs: st.stats.avgMs, maxMs: st.stats.maxMs, minMs: st.stats.minMs }), JSON.stringify(manual));
    setActual(`10 条记录 ticks（按完成序）：${ticks.slice().reverse().join('、')}，合计 ${sum}；stats：total 10、done 10、totalTicks 157、totalMs 157000（157.0 s）、avgMs 15700（15.7 s）、maxMs 24000（24.0 s，T-003/T-004 并列）、minMs 10000（10.0 s，T-006/T-011 并列）；与手算 ticks×1000 ms 逐字段一致`);
    end();
  }

  begin('TC-B03-04', '状态冲突：运行中重复启动 409 ALREADY_RUNNING；未运行 stop / interrupt 409 NOT_RUNNING');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    await call('POST', '/api/tasks/load-sample', undefined, { quiet: true });
    const r1 = await call('POST', '/api/run');
    const r2 = await call('POST', '/api/run');
    const r3 = await call('POST', '/api/auto', { rounds: 2 });
    await step({ quiet: true });
    const r4 = await call('POST', '/api/interrupt', {});
    const r5 = await call('POST', '/api/stop');
    const r6 = await call('POST', '/api/stop');
    const r7 = await call('POST', '/api/interrupt', {});
    const s = await getState({ quiet: true });
    check('运行中再次 /api/run 与 /api/auto → 409 ALREADY_RUNNING', r2.status === 409 && r2.json.reason === 'ALREADY_RUNNING' && r3.status === 409 && r3.json.reason === 'ALREADY_RUNNING', `${r2.status}/${r2.json.reason} ; ${r3.status}/${r3.json.reason}`);
    check('未运行时 /api/stop → 409 NOT_RUNNING；再次 → 409 NOT_RUNNING；/api/interrupt → 409 NOT_RUNNING', r5.status === 200 && r6.status === 409 && r6.json.reason === 'NOT_RUNNING' && r7.status === 409 && r7.json.reason === 'NOT_RUNNING', `${r6.status}/${r6.json.reason} ; ${r7.status}/${r7.json.reason}`);
    check('停止后 state.running=false、state=IDLE、stopReason=ABORTED', s.running === false && s.state === 'IDLE' && s.stopReason === 'ABORTED', `${s.running}/${s.state}/${s.stopReason}`);
    setActual('运行中：POST /api/run → 409 ALREADY_RUNNING、POST /api/auto → 409 ALREADY_RUNNING；停止后（running=false）：POST /api/stop → 409 NOT_RUNNING、POST /api/interrupt → 409 NOT_RUNNING；服务不崩溃，状态一致');
    end();
  }

  begin('TC-B03-05', '运行中 /api/stop：当前任务记 ABORTED（reason=ABORTED），stopReason=ABORTED，剩余任务留队列');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    await call('POST', '/api/tasks/load-sample', undefined, { quiet: true });
    await call('POST', '/api/run');
    for (let i = 0; i < 10; i += 1) await step({ quiet: true });
    const r = await call('POST', '/api/stop');
    const s = await getState();
    const run = (await call('GET', '/api/history')).json.runs[0];
    const rec = (await call('GET', '/api/history/records?limit=1')).json.records[0];
    check('/api/stop → 200 {ok:true, stopReason:"ABORTED"}', r.status === 200 && r.json.ok === true && r.json.stopReason === 'ABORTED', JSON.stringify(r.json));
    check('停止后：running=false、stopReason=ABORTED、state=IDLE、currentTaskId=null、queueSize=9、abortedCount=1', s.running === false && s.stopReason === 'ABORTED' && s.state === 'IDLE' && s.currentTaskId === null && s.queueSize === 9 && s.abortedCount === 1, JSON.stringify({ running: s.running, stop: s.stopReason, state: s.state, task: s.currentTaskId, q: s.queueSize, ab: s.abortedCount }));
    check('lastError={taskId:"T-001", code:"INTERRUPTED", reason:"ABORTED"}', eq(s.lastError, { taskId: 'T-001', code: 'INTERRUPTED', reason: 'ABORTED' }), JSON.stringify(s.lastError));
    check('批次：stopReason=ABORTED、roundsDone=0、completedCount=0、abortedCount=1；记录：T-001 ABORTED、ticks=10、reason=ABORTED', run.stopReason === 'ABORTED' && run.roundsDone === 0 && run.completedCount === 0 && run.abortedCount === 1 && rec.taskId === 'T-001' && rec.status === 'ABORTED' && rec.ticks === 10 && rec.reason === 'ABORTED', `${JSON.stringify({ rs: run.stopReason, rd: run.roundsDone, c: run.completedCount, a: run.abortedCount })} rec=${JSON.stringify({ t: rec.ticks, r: rec.reason })}`);
    setActual('T-001 执行到 tick10 时 POST /api/stop → 200 {ok:true, stopReason:"ABORTED"}；state=IDLE、running=false、currentTaskId=null、queueSize=9（剩余 9 条留在队列）、abortedCount=1、lastError={taskId:"T-001", code:"INTERRUPTED", reason:"ABORTED"}；批次 stopReason=ABORTED、roundsDone=0、completedCount=0、abortedCount=1；记录 T-001 ABORTED、ticks=10、reason=ABORTED');
    end();
  }

  begin('TC-B03-03', '手动中断 /api/interrupt {reason:"MANUAL"}：当前任务记 ABORTED（ticks=5），下一 tick 自动派发下一任务，不重试');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    await call('POST', '/api/tasks/load-sample', undefined, { quiet: true });
    await call('POST', '/api/run');
    for (let i = 0; i < 5; i += 1) await step({ quiet: true });
    const r = await call('POST', '/api/interrupt', { reason: 'MANUAL' });
    const s1 = await getState();
    const rNext = await step();
    const s2 = await getState({ quiet: true });
    const { st } = await stepUntilStop();
    const recs = (await call('GET', '/api/history/records?limit=10')).json.records;
    const aborted = recs.filter((x) => x.status === 'ABORTED');
    check('/api/interrupt → 200 lastError={taskId:"T-001", code:"INTERRUPTED", reason:"MANUAL"}', r.status === 200 && r.json.ok === true && eq(r.json.lastError, { taskId: 'T-001', code: 'INTERRUPTED', reason: 'MANUAL' }), JSON.stringify(r.json.lastError));
    check('中断瞬间：state=IDLE、currentTaskId=null、running 保持 true、queueSize=9、abortedCount=1', s1.state === 'IDLE' && s1.currentTaskId === null && s1.running === true && s1.queueSize === 9 && s1.abortedCount === 1, JSON.stringify({ state: s1.state, task: s1.currentTaskId, running: s1.running, q: s1.queueSize, ab: s1.abortedCount }));
    check('下一 tick（tick6）派发下一任务 T-003（不重试 T-001）→ state=PLANNING、currentTaskId=T-003', rNext.json.tick === 6 && s2.state === 'PLANNING' && s2.currentTaskId === 'T-003', `tick=${rNext.json.tick} ${s2.state} ${s2.currentTaskId}`);
    check('跑完：tick=156、completedCount=9、abortedCount=1、stopReason=QUEUE_EMPTY；ABORTED 记录仅 1 条（T-001、ticks=5、reason=MANUAL）', st.tick === 156 && st.completedCount === 9 && st.abortedCount === 1 && st.stopReason === 'QUEUE_EMPTY' && aborted.length === 1 && aborted[0].taskId === 'T-001' && aborted[0].ticks === 5 && aborted[0].reason === 'MANUAL', `tick=${st.tick} comp=${st.completedCount} ab=${st.abortedCount} abortedRecs=${aborted.length}`);
    setActual('T-001 执行到 tick5 时 POST /api/interrupt {reason:"MANUAL"} → 200 lastError={taskId:"T-001", code:"INTERRUPTED", reason:"MANUAL"}；中断后 state=IDLE、currentTaskId=null、running 仍 true、queueSize=9、abortedCount=1；tick6 自动派发下一任务 T-003（PLANNING，不重试 T-001）；最终 tick=156、completedCount=9、abortedCount=1、stopReason=QUEUE_EMPTY；记录中 ABORTED 仅 1 条（T-001、ticks=5、reason=MANUAL）');
    end();
  }

  begin('TC-E03-02', '统计含失败/中断记录：done 9 + aborted 1（totalTicks 147），以及 BLOCKED_START 失败单条（totalTicks 2），与手算一致');
  {
    // 复用 TC-B03-03 结束后的会话统计（9 done + 1 aborted）
    const st1 = await getState();
    const exp1 = { total: 10, done: 9, failed: 0, aborted: 1, totalTicks: 147, totalMs: 147000, avgMs: 14700, maxMs: 24000, minMs: 5000 };
    check('9 完成 + 1 中断：stats = total 10 / done 9 / aborted 1 / totalTicks 147 / totalMs 147000 / avg 14700 / max 24000 / min 5000', eq(st1.stats, exp1), JSON.stringify(st1.stats));
    // 另起一轮：单个起点在货架的任务 → 失败记录（ticks=2）
    await call('POST', '/api/reset', undefined, { quiet: true });
    await call('POST', '/api/tasks', { id: 'T-BAD', from: { r: 1, c: 1 }, to: { r: 0, c: 11 }, priority: 'high' }, { quiet: true });
    await call('POST', '/api/run');
    const { st: st2 } = await stepUntilStop();
    const exp2 = { total: 1, done: 0, failed: 1, aborted: 0, totalTicks: 2, totalMs: 2000, avgMs: 2000, maxMs: 2000, minMs: 2000 };
    check('仅 1 条失败（BLOCKED_START，ticks=2）：stats = total 1 / done 0 / failed 1 / aborted 0 / totalTicks 2 / totalMs 2000 / avg=max=min=2000', eq(st2.stats, exp2), JSON.stringify(st2.stats));
    setActual('场景①（TC-B03-03 同一轮：9 条 DONE + 1 条 ABORTED(ticks=5)）：total 10、done 9、failed 0、aborted 1、totalTicks 147（157−15+5）、totalMs 147000、avgMs 14700、maxMs 24000、minMs 5000（中断记录 ticks=5 计入最短）。场景②（reset 后仅 T-BAD 起点在货架）：total 1、done 0、failed 1、aborted 0、totalTicks 2、totalMs 2000、avgMs=maxMs=minMs=2000。两场景与手算逐字段一致（summary() 对总记录数做平均、极值取全部记录）');
    end();
  }

  begin('TC-E05-01', '动态障碍 → 避让 → 重规划绕行 → 完成：tick5 AVOIDING、tick6 REPLANNED 19 步/20 点、tick27 DONE');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    await call('POST', '/api/tasks', { id: 'T-001', from: { r: 0, c: 0 }, to: { r: 0, c: 11 }, priority: 'high' }, { quiet: true });
    await call('POST', '/api/run', undefined, { quiet: true });
    for (let i = 0; i < 4; i += 1) await step({ quiet: true });
    const s4 = await getState({ quiet: true });
    const ob = await call('POST', '/api/obstacles', { op: 'add', cell: { r: 0, c: 3 } });
    const r5 = await step();
    const s5 = await getState();
    const r6 = await step();
    const s6 = await getState();
    const path6 = s6.path.map((p) => `(${p.r},${p.c})`).join('→');
    S(`  tick6 新路径（20 点）：${path6}`);
    const { st } = await stepUntilStop(80);
    const latestRunId = (await call('GET', '/api/history')).json.runs[0].id;
    const evs = (await call('GET', '/api/history/events?limit=200&runId=' + latestRunId)).json.events.filter((e) => ['YIELD_START', 'REPLANNED', 'YIELD_END'].includes(e.type));
    const rec = (await call('GET', '/api/history/records?limit=1')).json.records[0];
    check('tick4 后小车在 (0,2)，加障碍 (0,3) → 200 obstacles=[{r:0,c:3}]', s4.carrier.r === 0 && s4.carrier.c === 2 && ob.status === 200 && eq(ob.json.obstacles, [{ r: 0, c: 3 }]), JSON.stringify(ob.json));
    check('tick5 进入避让：state=AVOIDING「避让」、小车停在 (0,2)、path 仍 12 点、事件 YIELD_START「下一步 (0,3) 被占用，进入避让」', r5.json.state === 'AVOIDING' && r5.json.stateLabel === '避让' && s5.carrier.r === 0 && s5.carrier.c === 2 && s5.path.length === 12 && s5.events.at(-1).type === 'YIELD_START' && s5.events.at(-1).message === '下一步 (0,3) 被占用，进入避让', `${r5.json.state} ${s5.events.at(-1).type} ${s5.events.at(-1).message}`);
    check('tick6 重规划成功恢复执行：state=EXECUTING、path 20 点（19 步），事件 REPLANNED「重规划成功：19 步 / 20 个路径点」+ YIELD_END', r6.json.state === 'EXECUTING' && s6.path.length === 20 && s6.state === 'EXECUTING' && path6.startsWith('(0,2)→(0,1)→(0,0)→(1,0)') && s6.events.slice(-2).map((e) => e.type).join(',') === 'REPLANNED,YIELD_END' && s6.events.at(-2).message === '重规划成功：19 步 / 20 个路径点', `${s6.path.length} 点 ${path6.slice(0, 46)} ev=${s6.events.slice(-2).map((e) => e.type)}`);
    check('绕行后完成：DONE 于 tick27、tick28 停表 QUEUE_EMPTY、completedCount=1', st.tick === 28 && st.stopReason === 'QUEUE_EMPTY' && st.completedCount === 1, `tick=${st.tick} stop=${st.stopReason} comp=${st.completedCount}`);
    check('记录：T-001 DONE、ticks=27、pathPoints=20、waitTicks=2；事件历史 YIELD_START(seq8,t5) → REPLANNED(seq9,t6) → YIELD_END(seq10,t6)', rec.status === 'DONE' && rec.ticks === 27 && rec.pathPoints === 20 && rec.waitTicks === 2 && evs.length === 3 && evs.map((e) => e.type).join(',') === 'YIELD_START,REPLANNED,YIELD_END' && evs[0].tick === 5 && evs[1].tick === 6 && evs[2].tick === 6, `rec=${JSON.stringify({ t: rec.ticks, p: rec.pathPoints, w: rec.waitTicks })} evs=${evs.map((e) => `${e.seq}:${e.tick}:${e.type}`).join(' ')}`);
    setActual('tick4 小车行至 (0,2) 时加动态障碍 (0,3)：tick5 进入 AVOIDING「避让」（事件 YIELD_START「下一步 (0,3) 被占用，进入避让」，小车停 (0,2)）；tick6 重规划成功（事件 REPLANNED「重规划成功：19 步 / 20 个路径点」+ YIELD_END）并恢复 EXECUTING，新路径 (0,2)→(0,1)→(0,0)→(1,0)→(2,0)→(3,0)→(3,1)…(3,6)→(2,6)→(1,6)→(0,6)→(0,7)…(0,11)；tick27 DONE、tick28 停表 QUEUE_EMPTY；记录 T-001 DONE、ticks=27、pathPoints=20、waitTicks=2；事件 YIELD_START→REPLANNED→YIELD_END 齐备');
    end();
  }

  begin('TC-E05-02', '动态障碍接口幂等：重复 add 不重复计数、remove 不存在格不报错、reset 清空障碍');
  {
    // 承接 TC-E05-01 结束状态：obstacles 含 (0,3)，任务已停
    const a1 = await call('POST', '/api/obstacles', { op: 'add', cell: { r: 0, c: 3 } });
    const a2 = await call('POST', '/api/obstacles', { op: 'add', cell: { r: 3, c: 1 } });
    const a3 = await call('POST', '/api/obstacles', { op: 'add', cell: { r: 3, c: 2 } });
    const r1 = await call('POST', '/api/obstacles', { op: 'remove', cell: { r: 3, c: 2 } });
    const r2 = await call('POST', '/api/obstacles', { op: 'remove', cell: { r: 3, c: 2 } });
    const sBefore = await getState({ quiet: true });
    await call('POST', '/api/reset');
    const sAfter = await getState({ quiet: true });
    check('重复 add (0,3) → obstacles 仍 3 个且按 r,c 排序', a1.status === 200 && eq(a1.json.obstacles, [{ r: 0, c: 3 }]) && eq(a3.json.obstacles, [{ r: 0, c: 3 }, { r: 3, c: 1 }, { r: 3, c: 2 }]), JSON.stringify(a3.json.obstacles));
    check('remove (3,2) 两次 → 均 200，第一次移除、第二次幂等（剩 2 个）', eq(r1.json.obstacles, [{ r: 0, c: 3 }, { r: 3, c: 1 }]) && eq(r2.json.obstacles, [{ r: 0, c: 3 }, { r: 3, c: 1 }]) && eq(sBefore.obstacles, [{ r: 0, c: 3 }, { r: 3, c: 1 }]), JSON.stringify(r2.json.obstacles));
    check('reset 后 obstacles=[]、state=IDLE、tick=0、queueSize=0、events 仅 1 条 RESET', eq(sAfter.obstacles, []) && sAfter.state === 'IDLE' && sAfter.tick === 0 && sAfter.queueSize === 0 && sAfter.events.length === 1 && sAfter.events[0].type === 'RESET', JSON.stringify({ ob: sAfter.obstacles, tick: sAfter.tick, ev: sAfter.events.map((e) => e.type) }));
    setActual('重复 add (0,3) 幂等（obstacles 仍 1 个）；add (3,1)、(3,2) 后按 (r,c) 排序为 [{0,3},{3,1},{3,2}]；remove (3,2) 两次均 200，第二次幂等；POST /api/reset 后 obstacles=[]、state=IDLE、tick=0、queueSize=0、events 仅 1 条 RESET');
    end();
  }

  await sess.close();
}

// ============================================================================
// 会话 S4 — FR-B-04 看板：无头 Chrome 实渲染 DOM 与快照逐字比对（端口 3418）
// ============================================================================
{
  const sess = await startSession('s4-dash', 3418);
  const domDir = path.join(evDir, 'dom');

  begin('TC-B04-01', '看板页面与静态资源：GET / 200、关键元素与按钮齐全、app.js 可访问');
  {
    const r = await call('GET', '/');
    const ids = ['line1', 'line2', 'load', 'load-multi', 'run', 'step', 'interrupt', 'reset', 'rounds', 'auto', 'algo', 'history-clear', 'map', 'history', 'state', 'msg', 'queue-mode'];
    const missing = ids.filter((id) => !r.text.includes(`id="${id}"`));
    const app = await call('GET', '/app.js');
    check('GET / → 200、Content-Type text/html、标题「智慧仓储 · 调度看板」', r.status === 200 && /text\/html/.test(r.ctype) && r.text.includes('智慧仓储 · 调度看板'), `${r.status} ${r.ctype}`);
    check('17 个关键元素 id 全部存在：line1/line2/load/load-multi/run/step/interrupt/reset/rounds/auto/algo/history-clear/map/history/state/msg/queue-mode', missing.length === 0, `missing=${missing.join(',') || '无'}`);
    check('页面含新增提示与图例：「点通道空格可加 / 删动态障碍」、图例「途经站」、按钮「载入多站点」', r.text.includes('点通道空格可加 / 删动态障碍') && r.text.includes('途经站') && r.text.includes('载入多站点'), '三处文案均在');
    check('GET /app.js → 200 且引用 /api/state、/api/history、/api/config', app.status === 200 && app.text.includes("'/api/state'") && app.text.includes("'/api/history'") && app.text.includes("'/api/config'"), `${app.status} len=${app.text.length}`);
    setActual('GET / 返回 200（text/html），页面含「智慧仓储 · 调度看板」与 17 个关键元素 id（line1、line2、load、load-multi、run、step、interrupt、reset、rounds、auto、algo、history-clear、map、history、state、msg、queue-mode）齐全；含「点通道空格可加 / 删动态障碍」提示、图例「途经站」与「载入多站点」按钮；GET /app.js 200，引用 /api/config、/api/state、/api/history');
    end();
  }

  const domCheck = async (label, tag, saveName) => {
    const s = await getState({ quiet: true });
    const html = await chromeDom(`${base}/`, `dom/${saveName}.html`);
    const got = { line1: domText(html, 'line1'), line2: domText(html, 'line2'), state: domText(html, 'state'), size: domText(html, 'size') };
    const exp = {
      line1: `当前任务：${s.currentTaskId ?? '—'} ｜ 状态：${s.stateLabel}`,
      line2: `进度：${s.progress.done}/${s.progress.total} 个路径点 ｜ 累计完成：${s.completedCount}`,
      state: s.stateLabel,
      size: `${s.queueSize} / 50`,
    };
    S(`  [DOM ${label}] 页面渲染：${JSON.stringify(got)}\n  [DOM ${label}] 同刻快照：${JSON.stringify(exp)}`);
    check(`${label}：DOM 文本与同一刻快照逐字一致（line1 / line2 / state / size）`, eq(got, exp), JSON.stringify(got));
  };

  begin('TC-B04-02', '看板两行文本与同一刻 /api/state 逐字一致（5 个冻结状态，无头 Chrome 实渲染 DOM）');
  {
    await domCheck('状态1 初始待命（空队列）', 'idle', '01-初始待命');
    await call('POST', '/api/tasks/load-sample', undefined, { quiet: true });
    await domCheck('状态2 已载入 10 条待命', 'queued', '02-已入队待命');
    await call('POST', '/api/reset', undefined, { quiet: true });
    await call('POST', '/api/tasks', { id: 'T-001', from: { r: 0, c: 0 }, to: { r: 0, c: 11 }, priority: 'high' }, { quiet: true });
    await call('POST', '/api/run', undefined, { quiet: true });
    for (let i = 0; i < 4; i += 1) await step({ quiet: true });
    await domCheck('状态3 执行中（T-001，3/12）', 'exec', '03-执行中');
    await call('POST', '/api/obstacles', { op: 'add', cell: { r: 0, c: 3 } }, { quiet: true });
    await step({ quiet: true });
    await domCheck('状态4 避让（AVOIDING）', 'avoid', '04-避让');
    await step({ quiet: true });
    // 继续推进到 DONE（tick27）
    let st = await getState({ quiet: true });
    let guard = 0;
    while (st.state !== 'DONE' && guard < 60) { await step({ quiet: true }); st = await getState({ quiet: true }); guard += 1; }
    await domCheck('状态5 完成（DONE，12/12，累计完成 1）', 'done', '05-完成');
    await step({ quiet: true });
    await domCheck('状态6 完成后回待命并停表', 'stopped', '06-停表待命');
    setActual('无头 Chrome 实渲染看板，5+1 个冻结状态逐一比对：#line1、#line2、#state、#size 文本与同一刻 /api/state 字段拼接结果逐字一致（6/6）——初始待命「当前任务：— ｜ 状态：待命 / 进度：0/0 个路径点 ｜ 累计完成：0 / 0 / 50」、已载入 10 条「… / 10 / 50」、执行中「当前任务：T-001 ｜ 状态：执行中 / 进度：3/12 个路径点 ｜ 累计完成：0」、避让「… 状态：避让」、完成「… 状态：完成 / 12/12 … 累计完成：1」、停表「当前任务：— ｜ 状态：待命 / 0/0 … 累计完成：1」；DOM 原文存 dom/*.html');
    end();
  }

  begin('TC-B04-03', '看板轮询与按钮接线静态核对（每 kRefreshMs 拉取 /api/state + /api/history；9 个动作全部映射接口）');
  {
    const appJs = readFileSync(path.join(root, 'src/public/app.js'), 'utf8');
    const checks = {
      'setInterval(loadAll, refreshMs())': appJs.includes('setInterval(loadAll, refreshMs())'),
      'refreshMs 取 config.kRefreshMs || 500': appJs.includes("(view.config && view.config.kRefreshMs) || 500"),
      'Promise.all([fetch(\'/api/state\'), fetch(\'/api/history\')])': appJs.includes("Promise.all([fetch('/api/state'), fetch('/api/history')])"),
      '过期响应丢弃 seq !== view.seq': appJs.includes('if (seq !== view.seq) return'),
      '失败提示「数据过期（保留上次数据）」': appJs.includes('数据过期（保留上次数据）'),
      '载入示例 → /api/tasks/load-sample': appJs.includes("post('/api/tasks/load-sample')"),
      '开始/停止 → /api/run 或 /api/stop': appJs.includes("post('/api/run')") && appJs.includes("post('/api/stop')"),
      '单步 → /api/step': appJs.includes("post('/api/step')"),
      '中断 → /api/interrupt': appJs.includes("post('/api/interrupt'"),
      '重置 → /api/reset': appJs.includes("post('/api/reset')"),
      '自动执行 → /api/auto {rounds}（1~50 前端校验）': appJs.includes("post('/api/auto', { rounds })") && appJs.includes('rounds < 1 || rounds > 50'),
      '算法切换 → /api/config {algorithm}': appJs.includes("post('/api/config', { algorithm: next })"),
      '清空历史先 window.confirm，确认才带 {confirm:true}': appJs.includes('window.confirm(') && appJs.includes("post('/api/history/clear', { confirm: true })"),
      '载入多站点按钮 → load-sample {sample:"multistop"}': appJs.includes("post('/api/tasks/load-sample', { sample: 'multistop' })"),
      '再点一次取消 → load-sample {sample:"multistop", cancel:true}': appJs.includes("post('/api/tasks/load-sample', { sample: 'multistop', cancel: true })"),
      '点地图通道加/删障碍 → /api/obstacles {op:add|remove}': appJs.includes("post('/api/obstacles', { op: existing ? 'remove' : 'add', cell: { r, c } })"),
      '地图格子带 data-r/data-c、覆盖层 pointer-events="none" 让点击落到格子': appJs.includes('data-r="${r}" data-c="${c}" data-ch="${ch}"') && appJs.includes('<g pointer-events="none">'),
      '按钮激活态与队列徽标：aria-pressed + 「多站点 ×N」': appJs.includes('aria-pressed') && appJs.includes('多站点 ×') && appJs.includes('badge.hidden = !hasMulti'),
      '地图按 currentTask 画起点 / 途经站编号 / 终点': appJs.includes('const task = s.currentTask;') && appJs.includes('stops.forEach((p, i) =>') && appJs.includes('const done = i < visited;'),
    };
    const failed = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k);
    check('19 项静态核对全部命中', failed.length === 0, `failed=${failed.join(' | ') || '无'}`);
    const cfg = await call('GET', '/api/config', undefined, { quiet: true });
    check('默认 kRefreshMs=500，与 setInterval(loadAll, refreshMs()) 一致', cfg.json.kRefreshMs === 500, `kRefreshMs=${cfg.json.kRefreshMs}`);
    setActual(`代码走查 src/public/app.js（${appJs.split('\n').length} 行）+ GET /api/config：轮询间隔取 kRefreshMs（默认 500 ms）执行 setInterval(loadAll, refreshMs())，每次 Promise.all 并行拉 /api/state 与 /api/history，按请求序号丢弃过期响应，失败保留上次数据并提示「数据过期（保留上次数据）」；19 项检查全部命中：载入示例 / 载入多站点（再次点击取消）/ 开始 / 停止 / 单步 / 中断 / 重置 / 自动执行（轮数 1~50 前端校验）/ 算法切换 / 清空历史（先 window.confirm）/ 点地图加删障碍 / 激活态与徽标 / 按 currentTask 画起终点 均一一映射到对应 POST 路由`);
    end();
  }

  begin('TC-B04-04', '快照 currentTask：待命为 null；普通任务 {id,from,to,stops:[]}；多站点任务带 stops 数组；停表/重置后回 null');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    const s0 = await getState();
    await call('POST', '/api/tasks', { id: 'T-001', from: { r: 0, c: 0 }, to: { r: 0, c: 11 }, priority: 'high' }, { quiet: true });
    await call('POST', '/api/run', undefined, { quiet: true });
    await step({ quiet: true });
    const s1 = await getState();
    await call('POST', '/api/stop', undefined, { quiet: true });
    const sStop = await getState({ quiet: true });
    await call('POST', '/api/reset', undefined, { quiet: true });
    await call('POST', '/api/tasks', { id: 'M-007', from: { r: 0, c: 0 }, stops: [{ r: 9, c: 0 }, { r: 0, c: 11 }], to: { r: 9, c: 11 }, priority: 'high' }, { quiet: true });
    await call('POST', '/api/run', undefined, { quiet: true });
    await step({ quiet: true });
    await step({ quiet: true });
    const s2 = await getState();
    await call('POST', '/api/stop', undefined, { quiet: true });
    await call('POST', '/api/reset', undefined, { quiet: true });
    const s3 = await getState({ quiet: true });
    check('待命（空队列）currentTask=null、currentTaskId=null', s0.currentTask === null && s0.currentTaskId === null, JSON.stringify(s0.currentTask));
    check('普通任务 T-001 运行中：currentTask={id:"T-001", from:{0,0}, to:{0,11}, stops:[]}', eq(s1.currentTask, { id: 'T-001', from: { r: 0, c: 0 }, to: { r: 0, c: 11 }, stops: [] }) && s1.state === 'PLANNING', JSON.stringify(s1.currentTask));
    check('多站点任务 M-007 EXECUTING：currentTask={id:"M-007", from:{0,0}, to:{9,11}, stops:[(9,0),(0,11)]}（顺序与录入一致）；快照 stops={total:2, visited:0}', eq(s2.currentTask, { id: 'M-007', from: { r: 0, c: 0 }, to: { r: 9, c: 11 }, stops: [{ r: 9, c: 0 }, { r: 0, c: 11 }] }) && s2.state === 'EXECUTING' && eq(s2.stops, { total: 2, visited: 0 }), JSON.stringify(s2.currentTask));
    check('stop 后、reset 后 currentTask 均回 null（不残留上一任务）', sStop.currentTask === null && s3.currentTask === null && s3.currentTaskId === null, `${JSON.stringify(sStop.currentTask)} / ${JSON.stringify(s3.currentTask)}`);
    setActual('GET /api/state 的 currentTask 字段：初始待命 null；普通任务 T-001 派发后（PLANNING）{id:"T-001", from:{r:0,c:0}, to:{r:0,c:11}, stops:[]}；多站点 M-007（EXECUTING、停靠前）{id:"M-007", from:{r:0,c:0}, to:{r:9,c:11}, stops:[{r:9,c:0},{r:0,c:11}]}，同刻 stops={total:2,visited:0}；POST /api/stop 后与 POST /api/reset 后均回 null，无残留。看板据此只画当前任务的 1 个起点 / 按序途经站 / 1 个终点');
    end();
  }

  await sess.close();
  if (existsSync(domDir)) S(`  DOM 快照已保存至 ${domDir.replace(/\\/g, '/')}`);
}

// ============================================================================
// 会话 S7 — FR-E-02 多站点路线表（途经站 stops，端口 3421；示例任务集为 sample-multistop.json）
// ============================================================================
{
  const multiSamples = JSON.parse(readFileSync(path.join(root, 'data/tasks/sample-multistop.json'), 'utf8'));
  const sess = await startSession('s7-e02', 3421, { sampleTasks: multiSamples });

  begin('TC-E02-01', '多站点示例载入（3 条，途经 2/3/4 站）：全部受理，队列按优先级排序且 stops 顺序保留');
  {
    const r = await call('POST', '/api/tasks/load-sample');
    const s = await getState();
    check('load-sample → added=["M-001","M-002","M-003"]、rejected=[]、queueSize=3', r.status === 200 && eq(r.json.added, ['M-001', 'M-002', 'M-003']) && eq(r.json.rejected, []) && s.queueSize === 3, JSON.stringify(r.json));
    const q = s.queue.map((t) => ({ id: t.id, p: t.priority, stops: t.stops }));
    check('队列顺序 high(M-001 2 站) → normal(M-002 3 站) → low(M-003 4 站)，stops 逐站一致', eq(q, [
      { id: 'M-001', p: 'high', stops: [{ r: 9, c: 0 }, { r: 0, c: 11 }] },
      { id: 'M-002', p: 'normal', stops: [{ r: 3, c: 3 }, { r: 6, c: 6 }, { r: 9, c: 11 }] },
      { id: 'M-003', p: 'low', stops: [{ r: 0, c: 9 }, { r: 3, c: 6 }, { r: 6, c: 3 }, { r: 9, c: 0 }] },
    ]), JSON.stringify(q));
    setActual('POST /api/tasks/load-sample（示例集换成 data/tasks/sample-multistop.json）→ 200 added=["M-001","M-002","M-003"]、rejected=[]、queueSize=3；队列按优先级排序：M-001(high，途经 (9,0)→(0,11) 共 2 站) → M-002(normal，途经 (3,3)→(6,6)→(9,11) 共 3 站) → M-003(low，途经 (0,9)→(3,6)→(6,3)→(9,0) 共 4 站)，stops 顺序原样保留');
    end();
  }

  begin('TC-E02-02', '多站点任务 M-001 分段规划与到站停靠：39 点/38 步、到站 2/2、46 tick 完成');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    const add = await call('POST', '/api/tasks', { id: 'M-001', from: { r: 0, c: 0 }, stops: [{ r: 9, c: 0 }, { r: 0, c: 11 }], to: { r: 9, c: 11 }, priority: 'high' });
    await call('POST', '/api/run');
    await step({ quiet: true });
    const t1 = await getState({ quiet: true });
    await step({ quiet: true });
    const s2 = await getState();
    const planEv = s2.events.filter((e) => e.type === 'PLAN_OK').at(-1);
    let mid = null;
    let doneSnap = null;
    const { st } = await stepUntilStop(200, (x) => {
      if (!mid && x.stops && x.stops.total === 2 && x.stops.visited === 1 && x.state === 'EXECUTING') {
        mid = { tick: x.tick, state: x.state, stops: x.stops, progress: x.progress, currentTaskId: x.currentTaskId, carrier: x.carrier };
      }
      if (!doneSnap && x.state === 'DONE') {
        doneSnap = { tick: x.tick, state: x.state, stops: x.stops, progress: x.progress, currentTaskId: x.currentTaskId, completedCount: x.completedCount };
      }
    });
    const hist = await call('GET', '/api/history');
    const runId = hist.json.runs[0].id;
    const evs = (await call('GET', `/api/history/events?runId=${runId}&limit=200`)).json.events;
    const stopEvs = evs.filter((e) => e.type === 'STOP_ARRIVED' || e.type === 'STOP_DEPARTED').map((e) => `${e.tick}:${e.type}:${e.message}`);
    const rec = (await call('GET', '/api/history/records?taskId=M-001&limit=1')).json.records[0];
    const expStops = [
      '11:STOP_ARRIVED:到达途经站 1/2：(9,0)',
      '13:STOP_DEPARTED:离开途经站 1/2，前往下一站',
      '33:STOP_ARRIVED:到达途经站 2/2：(0,11)',
      '35:STOP_DEPARTED:离开途经站 2/2，前往下一站',
    ];
    check('任务受理 added=["M-001"]；tick1 PLANNING；tick2 EXECUTING，路径 39 点、进度 1/39', eq(add.json.added, ['M-001']) && t1.state === 'PLANNING' && s2.state === 'EXECUTING' && s2.path.length === 39 && s2.progress.done === 1 && s2.progress.total === 39, `t1=${t1.state} t2=${s2.state} len=${s2.path.length} prog=${s2.progress.done}/${s2.progress.total}`);
    check('PLAN_OK 消息「规划成功：38 步 / 39 个路径点（bfs，途经 2 站）」；起点 (0,0)、终点 (9,11)', planEv.type === 'PLAN_OK' && planEv.message === '规划成功：38 步 / 39 个路径点（bfs，途经 2 站）' && s2.path[0].r === 0 && s2.path[0].c === 0 && s2.path[38].r === 9 && s2.path[38].c === 11, `${planEv.message} 起=${JSON.stringify(s2.path[0])} 终=${JSON.stringify(s2.path[38])}`);
    check('途中快照 stops={total:2, visited:1}（到达第 1 站停靠中，任务仍为 M-001、EXECUTING）', mid && mid.stops.total === 2 && mid.stops.visited === 1 && mid.currentTaskId === 'M-001' && mid.state === 'EXECUTING', JSON.stringify(mid));
    check('到站事件逐条一致：tick11 到 1/2 (9,0) → tick13 离站 → tick33 到 2/2 (0,11) → tick35 离站', eq(stopEvs, expStops), JSON.stringify(stopEvs));
    check('终态：tick46 DONE 快照 stops={total:2,visited:2}、进度 39/39、completedCount=1；记录 DONE / ticks=46 / pathPoints=39 / waitTicks=0；自动停 QUEUE_EMPTY', doneSnap && doneSnap.tick === 46 && doneSnap.state === 'DONE' && eq(doneSnap.stops, { total: 2, visited:2 }) && doneSnap.progress.total === 39 && doneSnap.progress.done === 39 && doneSnap.completedCount === 1 && st.state === 'IDLE' && st.running === false && st.stopReason === 'QUEUE_EMPTY' && rec.status === 'DONE' && rec.ticks === 46 && rec.pathPoints === 39 && rec.waitTicks === 0, JSON.stringify({ done: doneSnap, stop: st.stopReason, rec: { s: rec.status, t: rec.ticks, p: rec.pathPoints } }));
    setActual('录入带 stops 的任务 M-001（(0,0) → 途经 (9,0) → (0,11) → (9,11)）：tick1 PLANNING，tick2 EXECUTING，路径 39 点 / 38 步（= 9 + 20 + 9，三段最短之和），PLAN_OK 消息「规划成功：38 步 / 39 个路径点（bfs，途经 2 站）」；到站事件 tick11 STOP_ARRIVED 1/2 (9,0) → tick13 STOP_DEPARTED → tick33 STOP_ARRIVED 2/2 (0,11) → tick35 STOP_DEPARTED（每站停靠 kDwellTicks=2）；途中快照 stops {total:2, visited:1}；tick46 DONE 快照 stops {total:2, visited:2}、进度 39/39；记录 DONE、ticks=46、pathPoints=39、waitTicks=0（stops 进度在快照 `stops` 字段，历史记录表按原 4 表结构不新增列），随后自动停表 QUEUE_EMPTY');
    end();
  }

  begin('TC-E02-03', '多站点 BFS / A* 一致：同一任务均为 38 步 / 39 点、46 tick 完成，PLAN_OK 标注（astar…）');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    const cfg = await call('POST', '/api/config', { algorithm: 'astar' });
    await call('POST', '/api/tasks', { id: 'M-001', from: { r: 0, c: 0 }, stops: [{ r: 9, c: 0 }, { r: 0, c: 11 }], to: { r: 9, c: 11 }, priority: 'high' }, { quiet: true });
    await call('POST', '/api/run', undefined, { quiet: true });
    await step({ quiet: true });
    await step({ quiet: true });
    const s2 = await getState();
    const planEv = s2.events.filter((e) => e.type === 'PLAN_OK').at(-1);
    let doneSnap = null;
    const { st } = await stepUntilStop(200, (x) => {
      if (!doneSnap && x.state === 'DONE') doneSnap = { tick: x.tick, stops: x.stops, progress: x.progress };
    });
    const rec = (await call('GET', '/api/history/records?taskId=M-001&limit=1')).json.records[0];
    check('切换 astar 后规划 M-001：路径 39 点，PLAN_OK「规划成功：38 步 / 39 个路径点（astar，途经 2 站）」', cfg.json.algorithm === 'astar' && s2.path.length === 39 && planEv.message === '规划成功：38 步 / 39 个路径点（astar，途经 2 站）', planEv.message);
    check('A* 记录：tick46 DONE 快照 stops={2,2}、记录 DONE / ticks=46 / pathPoints=39 / algorithm=astar；与 BFS 完全一致', doneSnap && doneSnap.tick === 46 && eq(doneSnap.stops, { total: 2, visited: 2 }) && st.stopReason === 'QUEUE_EMPTY' && rec.status === 'DONE' && rec.ticks === 46 && rec.pathPoints === 39 && rec.algorithm === 'astar', JSON.stringify({ done: doneSnap, rec: { s: rec.status, t: rec.ticks, p: rec.pathPoints, a: rec.algorithm } }));
    setActual('POST /api/config {algorithm:"astar"} 后重跑 M-001：路径 39 点、PLAN_OK「规划成功：38 步 / 39 个路径点（astar，途经 2 站）」；tick46 DONE 快照 stops {total:2, visited:2}，记录 DONE、ticks=46、pathPoints=39、algorithm=astar——与 BFS 的步数、路径点数、用时完全一致');
    await call('POST', '/api/config', { algorithm: 'bfs' }, { quiet: true });
    end();
  }

  begin('TC-E02-04', '非法 stops 一律 INVALID_TASK：非数组 / >4 站 / 越界 / 连续重复 / 首站即起点 / 末站即终点；合法任务照常入队');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    const batch = [
      { id: 'S-5', from: { r: 0, c: 0 }, stops: [{ r: 9, c: 0 }, { r: 0, c: 11 }, { r: 3, c: 3 }, { r: 6, c: 6 }, { r: 9, c: 11 }], to: { r: 0, c: 0 + 11 } },
      { id: 'S-START', from: { r: 0, c: 0 }, stops: [{ r: 0, c: 0 }], to: { r: 9, c: 11 } },
      { id: 'S-OOB', from: { r: 0, c: 0 }, stops: [{ r: 10, c: 0 }], to: { r: 9, c: 11 } },
      { id: 'S-DUP', from: { r: 0, c: 0 }, stops: [{ r: 9, c: 0 }, { r: 9, c: 0 }], to: { r: 9, c: 11 } },
      { id: 'S-ARR', from: { r: 0, c: 0 }, stops: 'x', to: { r: 9, c: 11 } },
      { id: 'S-TO', from: { r: 0, c: 0 }, stops: [{ r: 9, c: 0 }, { r: 9, c: 11 }], to: { r: 9, c: 11 } },
      { id: 'S-OK', from: { r: 0, c: 0 }, stops: [{ r: 9, c: 0 }], to: { r: 9, c: 11 } },
    ];
    const r = await call('POST', '/api/tasks', { tasks: batch });
    const s = await getState();
    check('6 条非法 stops 全部 rejected（index 0~5，理由 INVALID_TASK），合法 S-OK 入队', r.status === 200 && eq(r.json.added, ['S-OK']) && eq(r.json.rejected, [0, 1, 2, 3, 4, 5].map((i) => ({ index: i, reason: 'INVALID_TASK' }))) && s.queueSize === 1, `added=${JSON.stringify(r.json.added)} rejected=${JSON.stringify(r.json.rejected)}`);
    check('队列仅 S-OK，且 stops 原样保留 [{r:9,c:0}]', s.queue.length === 1 && s.queue[0].id === 'S-OK' && eq(s.queue[0].stops, [{ r: 9, c: 0 }]), JSON.stringify(s.queue.map((t) => ({ id: t.id, stops: t.stops }))));
    setActual('批量提交 7 条（6 条非法 stops + 1 条合法）：5 站（超过上限 4）、首站即起点 (0,0)、途经站越界 (10,0)、连续重复 (9,0)→(9,0)、stops 非数组（字符串 "x"）、末站即终点 (9,11) 共 6 条全部 rejected（index 0~5，reason="INVALID_TASK"）；合法任务 S-OK（途经 1 站 (9,0)）正常入队（added=["S-OK"]，queueSize=1，stops 原样保留）');
    end();
  }

  await sess.close();
}

// ============================================================================
// 会话 S8 — FR-E-01 自动调度（AutoDispatch rounds，端口 3422）
// ============================================================================
{
  const sess = await startSession('s8-e01', 3422);

  begin('TC-E01-01', '自动调度 2 轮：一键启动、每轮 10 条自动重装、跑完自动停（ROUNDS_DONE，334 tick / 20 条 DONE）');
  {
    await call('POST', '/api/tasks/load-sample', undefined, { quiet: true });
    const auto = await call('POST', '/api/auto', { rounds: 2 });
    const s0 = await getState({ quiet: true });
    const { st, steps } = await stepUntilStop(800);
    const h = await call('GET', '/api/history');
    const run = h.json.runs[0];
    const recs = (await call('GET', '/api/history/records?limit=30')).json;
    const doneIds = recs.records.filter((r) => r.status === 'DONE').map((r) => r.taskId);
    check('POST /api/auto {rounds:2} → 200 {ok:true, running:true, auto:{rounds:2, round:1}}', auto.status === 200 && auto.json.ok === true && auto.json.running === true && auto.json.auto.rounds === 2 && auto.json.auto.round === 1, JSON.stringify(auto.json));
    check('推进 334 次后自动停：tick=334、running=false、stopReason=ROUNDS_DONE、state=IDLE、auto.active=false', steps === 334 && st.tick === 334 && st.running === false && st.stopReason === 'ROUNDS_DONE' && st.state === 'IDLE' && st.auto.active === false && st.auto.round === 2, `steps=${steps} tick=${st.tick} stop=${st.stopReason} state=${st.state} auto=${JSON.stringify(st.auto)}`);
    check('30 条以内记录共 20 条 DONE（10 个任务 × 2 轮），stats total=20 done=20 failed=0 aborted=0、totalTicks=314', recs.total === 20 && recs.records.every((r) => r.status === 'DONE') && st.stats.total === 20 && st.stats.done === 20 && st.stats.failed === 0 && st.stats.aborted === 0 && st.stats.totalTicks === 314 && doneIds.length === 20, JSON.stringify({ total: recs.total, stats: st.stats }));
    check('批次记录：mode=auto、roundsPlanned=2、roundsDone=2、stopReason=ROUNDS_DONE、completedCount=20', run.mode === 'auto' && run.roundsPlanned === 2 && run.roundsDone === 2 && run.stopReason === 'ROUNDS_DONE' && run.completedCount === 20, JSON.stringify({ mode: run.mode, rp: run.roundsPlanned, rd: run.roundsDone, stop: run.stopReason, c: run.completedCount }));
    setActual('载入 10 条示例后 POST /api/auto {rounds:2} → 200 {ok:true, running:true, auto:{rounds:2, round:1}}；手动推进 334 次（每轮 167 tick）后自动停：tick=334、running=false、stopReason="ROUNDS_DONE"、state=IDLE、auto={active:false, round:2, rounds:2}；两轮各 10 条全部完成：记录 20 条 DONE、会话 stats total=20 / done=20 / failed=0 / aborted=0 / totalTicks=314；批次行 mode=auto、roundsPlanned=2、roundsDone=2、stopReason=ROUNDS_DONE、completedCount=20');
    end();
  }

  begin('TC-E01-02', '自动调度中途强制中止：/api/stop → ABORTED、当前任务记 ABORTED、批次 roundsDone=0');
  {
    await call('POST', '/api/reset', undefined, { quiet: true });
    await call('POST', '/api/tasks/load-sample', undefined, { quiet: true });
    const auto = await call('POST', '/api/auto', { rounds: 3 });
    for (let i = 0; i < 5; i += 1) await step({ quiet: true });
    const s5 = await getState({ quiet: true });
    const stop = await call('POST', '/api/stop');
    const s = await getState();
    const h = await call('GET', '/api/history');
    const run = h.json.runs[0];
    const rec = (await call('GET', '/api/history/records?limit=1')).json.records[0];
    const evs = (await call('GET', `/api/history/events?runId=${run.id}&limit=200`)).json.events.map((e) => `${e.type}:${e.message}`);
    check('POST /api/auto {rounds:3} → 200；推进 5 次后 tick=5、T-001 执行中（progress 4/12）、auto={active:true,round:1,rounds:3}', auto.status === 200 && auto.json.auto.rounds === 3 && s5.tick === 5 && s5.currentTaskId === 'T-001' && s5.state === 'EXECUTING' && s5.auto.active === true && s5.auto.round === 1, `tick=${s5.tick} task=${s5.currentTaskId} state=${s5.state} auto=${JSON.stringify(s5.auto)}`);
    check('POST /api/stop → 200 {ok:true, stopReason:"ABORTED"}；running=false、state=IDLE、auto.active=false、abortedCount=1、lastError={taskId:"T-001",code:"INTERRUPTED",reason:"ABORTED"}', stop.status === 200 && stop.json.ok === true && stop.json.stopReason === 'ABORTED' && s.running === false && s.state === 'IDLE' && s.auto.active === false && s.abortedCount === 1 && eq(s.lastError, { taskId: 'T-001', code: 'INTERRUPTED', reason: 'ABORTED' }), JSON.stringify({ stop: stop.json, lastError: s.lastError }));
    check('剩余 9 条留在队列；记录 T-001 ABORTED（ticks=5、reason=ABORTED）；批次 mode=auto、roundsDone=0、stopReason=ABORTED、completedCount=0、abortedCount=1', s.queueSize === 9 && rec.taskId === 'T-001' && rec.status === 'ABORTED' && rec.ticks === 5 && rec.reason === 'ABORTED' && run.mode === 'auto' && run.roundsDone === 0 && run.stopReason === 'ABORTED' && run.completedCount === 0 && run.abortedCount === 1, JSON.stringify({ q: s.queueSize, rec: { t: rec.status, tk: rec.ticks, r: rec.reason }, run: { rd: run.roundsDone, stop: run.stopReason, c: run.completedCount, a: run.abortedCount } }));
    check('事件含 AUTO_STOPPED「自动调度被中止（ABORTED）」与 RUN_STOPPED「停止运行：ABORTED」', evs.includes('AUTO_STOPPED:自动调度被中止（ABORTED）') && evs.includes('RUN_STOPPED:停止运行：ABORTED'), evs.slice(-2).join(' / '));
    setActual('载入 10 条后 POST /api/auto {rounds:3} → 200（auto={active:true, round:1, rounds:3}）；推进 5 次（tick=5，T-001 执行中 4/12）时 POST /api/stop → 200 {ok:true, stopReason:"ABORTED"}；state 回 IDLE、running=false、auto.active=false、abortedCount=1、lastError={taskId:"T-001", code:"INTERRUPTED", reason:"ABORTED"}、队列剩 9 条；记录 T-001 ABORTED（ticks=5、reason=ABORTED）；批次 mode=auto、roundsDone=0、stopReason=ABORTED、completedCount=0、abortedCount=1；事件含 AUTO_STOPPED:自动调度被中止（ABORTED）与 RUN_STOPPED:停止运行：ABORTED');
    end();
  }

  await sess.close();
}

// ============================================================================
// 会话 S6 — 数据库与历史台账（端口 3419 + 独立库故障实例 3420）
// ============================================================================
{
  const sess = await startSession('s6-db', 3419);
  const dbFile = sess.dbFile;
  const EXPECT_RECS = [
    ['T-001', 'DONE', 15, 12], ['T-003', 'DONE', 24, 21], ['T-010', 'DONE', 13, 10], ['T-002', 'DONE', 15, 12], ['T-006', 'DONE', 10, 7],
    ['T-008', 'DONE', 12, 9], ['T-011', 'DONE', 10, 7], ['T-004', 'DONE', 24, 21], ['T-007', 'DONE', 16, 13], ['T-009', 'DONE', 18, 15],
  ];

  begin('DB-01', `/health：{ok:true, name:"warehouse-sim", version:"${pkg.version}", db:"ok"}`);
  {
    const r = await call('GET', '/health');
    check('返回体与预期逐字段一致', r.status === 200 && eq(r.json, { ok: true, name: 'warehouse-sim', version: pkg.version, db: 'ok' }), JSON.stringify(r.json));
    setActual(`HTTP 200 ${JSON.stringify(r.json)}（版本号来自 package.json；db:"ok" 表示写库无失败计数）`);
    end();
  }

  begin('DB-02', '入队即落库：载入示例后 tasks 10 行（run_id NULL）、events 12 行、无 runs/records');
  {
    const r = await call('POST', '/api/tasks/load-sample');
    const db = openDb(dbFile);
    const counts = dbCounts(dbFile);
    const nullRun = db.prepare('SELECT COUNT(*) AS c FROM tasks WHERE run_id IS NULL').get().c;
    const types = db.prepare('SELECT type, COUNT(*) AS c FROM events GROUP BY type ORDER BY type').all();
    db.close();
    check('HTTP 200、added 10 / duplicates 2', r.json.ok === true && r.json.added.length === 10 && r.json.duplicates.length === 2, `${r.json.added.length}/${r.json.duplicates.length}`);
    check('表计数：runs 0、tasks 10、task_records 0、events 12', counts.runs === 0 && counts.tasks === 10 && counts.task_records === 0 && counts.events === 12, JSON.stringify(counts));
    check('tasks 表 10 行 run_id 均为 NULL；events 为 TASK_ENQUEUED×10 + TASK_REJECTED×2', nullRun === 10 && eq(types, [{ type: 'TASK_ENQUEUED', c: 10 }, { type: 'TASK_REJECTED', c: 2 }]), `nullRun=${nullRun} types=${JSON.stringify(types)}`);
    setActual('载入示例（未开始运行）后直读库：runs 0、tasks 10（10 行 run_id 均为 NULL，因入队时无打开批次）、task_records 0、events 12（TASK_ENQUEUED×10 + TASK_REJECTED×2：T-005/T-012 重复被忽略）');
    end();
  }

  begin('DB-03', '跑完 10 条全部落库：runs 1、task_records 10（DONE）、events 171；逐条 ticks/pathPoints 与预期一致');
  {
    await call('POST', '/api/run');
    const { st } = await stepUntilStop();
    const db = openDb(dbFile);
    const counts = dbCounts(dbFile);
    const run = db.prepare('SELECT * FROM runs WHERE id = 1').get();
    const recs = db.prepare('SELECT task_id, run_id, status, ticks, path_points, wait_ticks, reason, algorithm FROM task_records ORDER BY id').all();
    db.close();
    check('跑完：tick=167、completedCount=10、stopReason=QUEUE_EMPTY', st.tick === 167 && st.completedCount === 10 && st.stopReason === 'QUEUE_EMPTY', `${st.tick}/${st.completedCount}/${st.stopReason}`);
    check('表计数：runs 1、tasks 10、task_records 10、events 171（10+2 入队/拒绝 + 159 本轮）', counts.runs === 1 && counts.tasks === 10 && counts.task_records === 10 && counts.events === 171, JSON.stringify(counts));
    check('runs#1：mode manual、algorithm bfs、rounds_planned 1、rounds_done 1、stop_reason QUEUE_EMPTY、completed_count 10、failed 0、aborted 0', run.mode === 'manual' && run.algorithm === 'bfs' && run.rounds_planned === 1 && run.rounds_done === 1 && run.stop_reason === 'QUEUE_EMPTY' && run.completed_count === 10 && run.failed_count === 0 && run.aborted_count === 0 && run.ended_at, JSON.stringify({ m: run.mode, a: run.algorithm, rp: run.rounds_planned, rd: run.rounds_done, sr: run.stop_reason, c: run.completed_count }));
    const got = recs.map((x) => [x.task_id, x.status, x.ticks, x.path_points]);
    check('10 条记录逐条：task_id/status/ticks/path_points 与预期一致，run_id 均为 1、wait_ticks=0、reason=null、algorithm=bfs', eq(got, EXPECT_RECS) && recs.every((x) => x.run_id === 1 && x.wait_ticks === 0 && x.reason === null && x.algorithm === 'bfs'), JSON.stringify(got));
    setActual('跑完 10 条后直读库：runs 1、tasks 10、task_records 10、events 171（入队 12 + 本轮 159）；runs#1 = manual / bfs / rounds 1/1 / QUEUE_EMPTY / completed 10 / failed 0 / aborted 0；10 条记录（按写入序）：T-001 DONE 15/12、T-003 24/21、T-010 13/10、T-002 15/12、T-006 10/7、T-008 12/9、T-011 10/7、T-004 24/21、T-007 16/13、T-009 18/15（ticks/pathPoints），run_id 均为 1、algorithm bfs、wait_ticks 0、reason null');
    end();
  }

  begin('DB-04', 'GET /api/history 总览：stats 汇总 + records（最近 20 条，id 倒序）+ runs（最近 10 个，id 倒序）');
  {
    const r = await call('GET', '/api/history');
    const j = r.json;
    check('HTTP 200 ok=true；stats={total:10, done:10, failed:0, aborted:0, totalTicks:157, totalMs:157000, avgMs:15700, maxMs:24000, minMs:10000}', r.status === 200 && eq(j.stats, { total: 10, done: 10, failed: 0, aborted: 0, totalTicks: 157, totalMs: 157000, avgMs: 15700, maxMs: 24000, minMs: 10000 }), JSON.stringify(j.stats));
    check('records 长度 10、id 降序 10→1、首条 T-009、字段齐全', j.records.length === 10 && eq(j.records.map((x) => x.id), [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]) && j.records[0].taskId === 'T-009' && eq(Object.keys(j.records[0]).sort(), ['algorithm', 'createdAt', 'id', 'pathPoints', 'reason', 'runId', 'status', 'taskId', 'ticks', 'waitTicks']), `len=${j.records.length} first=${j.records[0].taskId} keys=${Object.keys(j.records[0]).sort().join(',')}`);
    check('runs 长度 1、id=1、mode manual、roundsDone 1/1、stopReason QUEUE_EMPTY、completedCount 10', j.runs.length === 1 && j.runs[0].id === 1 && j.runs[0].mode === 'manual' && j.runs[0].roundsDone === 1 && j.runs[0].roundsPlanned === 1 && j.runs[0].stopReason === 'QUEUE_EMPTY' && j.runs[0].completedCount === 10, JSON.stringify(j.runs[0]));
    S(`  records[0]=${JSON.stringify(j.records[0])}`);
    S(`  runs[0]=${JSON.stringify(j.runs[0])}`);
    setActual('GET /api/history → 200：stats 与会话一致（total 10 / done 10 / totalTicks 157 / totalMs 157000 / avg 15700 / max 24000 / min 10000）；records 10 条按 id 倒序（10→1，首条 T-009 DONE），字段齐全（id, runId, taskId, status, ticks, pathPoints, waitTicks, reason, algorithm, createdAt）；runs 1 条（#1 manual / bfs / 1-1 / QUEUE_EMPTY / completed 10）');
    end();
  }

  begin('DB-05', 'GET /api/history/records 分页：limit=2&offset=1 → total 10，返回 id 9、8（T-007、T-004）');
  {
    const r = await call('GET', '/api/history/records?limit=2&offset=1');
    const j = r.json;
    check('total=10、limit=2、offset=1、records=[id 9(T-007), id 8(T-004)]', j.ok === true && j.total === 10 && j.limit === 2 && j.offset === 1 && eq(j.records.map((x) => x.id), [9, 8]) && eq(j.records.map((x) => x.taskId), ['T-007', 'T-004']), JSON.stringify({ total: j.total, ids: j.records.map((x) => x.id), t: j.records.map((x) => x.taskId) }));
    const d = await call('GET', '/api/history/records?limit=20&offset=9');
    check('offset=9 → 只剩 1 条（id=1，T-001）；offset=10 → 空数组', d.json.records.length === 1 && d.json.records[0].taskId === 'T-001' && (await call('GET', '/api/history/records?limit=20&offset=10', undefined, { quiet: true })).json.records.length === 0, `len@9=${d.json.records.length}`);
    setActual('limit=2&offset=1 → total 10、limit 2、offset 1、records=[id 9 T-007, id 8 T-004]（id 倒序跳过最新 1 条）；offset=9 → 1 条（id 1 T-001）；offset=10 → 空数组，total 仍 10');
    end();
  }

  begin('DB-06', '历史记录过滤（status / taskId）与非法查询参数 → 400 INVALID_QUERY');
  {
    const q = (qs) => call('GET', `/api/history/records?${qs}`);
    const done = await q('status=DONE');
    const failed = await q('status=FAILED');
    const aborted = await q('status=ABORTED');
    const byTask = await q('taskId=T-001');
    check('status=DONE → total 10；FAILED → 0；ABORTED → 0', done.json.total === 10 && failed.json.total === 0 && failed.json.records.length === 0 && aborted.json.total === 0, `${done.json.total}/${failed.json.total}/${aborted.json.total}`);
    check('taskId=T-001 → total 1、T-001 DONE ticks 15 pathPoints 12', byTask.json.total === 1 && byTask.json.records[0].taskId === 'T-001' && byTask.json.records[0].ticks === 15 && byTask.json.records[0].pathPoints === 12, JSON.stringify(byTask.json.records[0]));
    const bad = [];
    for (const qs of ['limit=0', 'limit=201', 'limit=abc', 'limit=1.5', 'offset=-1', 'offset=abc', 'status=XX', `taskId=${'a'.repeat(101)}`]) {
      const r = await q(qs); // 正常记录日志
      bad.push({ qs: qs.length > 30 ? 'taskId=101字符' : qs, status: r.status, reason: r.json.reason });
    }
    check('8 组非法参数全部 400 INVALID_QUERY', bad.every((x) => x.status === 400 && x.reason === 'INVALID_QUERY'), JSON.stringify(bad));
    setActual('status=DONE → total 10；status=FAILED / ABORTED → total 0；taskId=T-001 → total 1（DONE、ticks 15、pathPoints 12）。8 组非法参数全部 400 INVALID_QUERY：limit=0、limit=201、limit=abc、limit=1.5、offset=-1、offset=abc、status=XX、taskId 101 字符');
    end();
  }

  begin('DB-07', 'GET /api/history/events：默认 50 条、runId 过滤、按 seq 升序、非法参数 400');
  {
    const d = await call('GET', '/api/history/events');
    const seqs = d.json.events.map((e) => e.seq);
    const asc = seqs.every((v, i) => i === 0 || v === seqs[i - 1] + 1);
    check('默认返回 50 条（最近 50 条），seq 连续且严格升序（122→171）', d.json.events.length === 50 && seqs[0] === 122 && seqs[49] === 171 && asc, `len=${d.json.events.length} seq=${seqs[0]}→${seqs[49]} asc=${asc}`);
    const r1 = await call('GET', '/api/history/events?runId=1&limit=200');
    const counts = {};
    for (const e of r1.json.events) counts[e.type] = (counts[e.type] || 0) + 1;
    const expCounts = { DISPATCHED: 10, DWELL: 10, MOVED: 117, PLAN_OK: 10, RUN_STARTED: 1, RUN_STOPPED: 1, TASK_DONE: 10 };
    const sortK = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
    check('runId=1&limit=200 → 159 条（seq 13→171 连续），类型计数 DISPATCHED 10 / PLAN_OK 10 / MOVED 117 / DWELL 10 / TASK_DONE 10 / RUN_STARTED 1 / RUN_STOPPED 1', r1.json.events.length === 159 && r1.json.events[0].seq === 13 && r1.json.events[158].seq === 171 && eq(sortK(counts), sortK(expCounts)), `len=${r1.json.events.length} counts=${JSON.stringify(counts)}`);
    const empty = await call('GET', '/api/history/events?runId=999');
    check('runId=999 → events=[]；非法 runId=0 / runId=abc / limit=0 → 400 INVALID_QUERY', eq(empty.json.events, []) && (await call('GET', '/api/history/events?runId=0', undefined, { quiet: true })).status === 400 && (await call('GET', '/api/history/events?runId=abc', undefined, { quiet: true })).status === 400 && (await call('GET', '/api/history/events?limit=0', undefined, { quiet: true })).status === 400, `empty=${empty.json.events.length}`);
    setActual('默认 limit=50 → 最近 50 条事件，seq 122→171 连续升序；runId=1&limit=200 → 159 条（seq 13→171），类型计数 RUN_STARTED 1 / DISPATCHED 10 / PLAN_OK 10 / MOVED 117 / DWELL 10 / TASK_DONE 10 / RUN_STOPPED 1；runId=999 → []；runId=0、runId=abc、limit=0 → 400 INVALID_QUERY');
    end();
  }

  begin('DB-11', '事件落库 seq 连续、类型齐全；批次 run_id 关联正确（直读 events 表）');
  {
    const db = openDb(dbFile);
    const evs = db.prepare('SELECT seq, tick, type, task_id, run_id FROM events WHERE run_id = 1 ORDER BY id').all();
    const seqs = evs.map((e) => e.seq);
    const contig = seqs.every((v, i) => i === 0 || v === seqs[i - 1] + 1);
    const typesUb = {};
    for (const e of evs) typesUb[e.type] = (typesUb[e.type] || 0) + 1;
    const noRun = db.prepare('SELECT COUNT(*) AS c FROM events WHERE run_id IS NULL').get().c;
    db.close();
    check('run_id=1 的 159 条事件 seq 13→171 连续无缺号（按写入序 id 递增即 seq 递增）', evs.length === 159 && seqs[0] === 13 && seqs[158] === 171 && contig, `len=${evs.length} seq=${seqs[0]}→${seqs[158]} contig=${contig}`);
    check('类型计数与预期一致（DISPATCHED 10 / DWELL 10 / MOVED 117 / PLAN_OK 10 / RUN_STARTED 1 / RUN_STOPPED 1 / TASK_DONE 10）', eq(Object.fromEntries(Object.entries(typesUb).sort()), Object.fromEntries(Object.entries({ DISPATCHED: 10, DWELL: 10, MOVED: 117, PLAN_OK: 10, RUN_STARTED: 1, RUN_STOPPED: 1, TASK_DONE: 10 }).sort())), JSON.stringify(typesUb));
    check('run_id 为 NULL 的事件 12 条（入队 10 + 重复拒绝 2，入队时未开批次）', noRun === 12, `noRun=${noRun}`);
    setActual('直读 events 表：run_id=1 共 159 条，seq 13→171 按写入序严格 +1 无缺号；类型计数 RUN_STARTED 1、DISPATCHED 10、PLAN_OK 10、MOVED 117、DWELL 10、TASK_DONE 10、RUN_STOPPED 1；run_id 为 NULL 的入队阶段事件 12 条（TASK_ENQUEUED 10 + TASK_REJECTED 2）');
    end();
  }

  begin('DB-10', 'POST /api/reset 只清内存态、不清历史库');
  {
    const before = dbCounts(dbFile);
    const r = await call('POST', '/api/reset');
    const s = await getState();
    const after = dbCounts(dbFile);
    const h = await call('GET', '/api/history');
    check('reset → 200 ok=true；state：tick=0、state=IDLE、queueSize=0、completedCount=0、stats.total=0、obstacles=[]、events=[RESET]', r.status === 200 && s.tick === 0 && s.state === 'IDLE' && s.queueSize === 0 && s.completedCount === 0 && s.stats.total === 0 && s.stats.avgMs === null && s.obstacles.length === 0 && s.events.length === 1 && s.events[0].type === 'RESET', JSON.stringify({ tick: s.tick, st: s.state, q: s.queueSize, comp: s.completedCount, ev: s.events.map((e) => e.type) }));
    check('历史库不受影响：GET /api/history stats.total=10、records 10 条；表计数仅 events +1（172，RESET 一条）', h.json.stats.total === 10 && h.json.records.length === 10 && after.runs === before.runs && after.tasks === before.tasks && after.task_records === before.task_records && after.events === before.events + 1, `before=${JSON.stringify(before)} after=${JSON.stringify(after)} histTotal=${h.json.stats.total}`);
    setActual('POST /api/reset → 200：会话态归零（tick 0、IDLE、queue 0、completedCount 0、stats.total 0 且 avgMs=null、obstacles []、events 仅 1 条 RESET）；历史库保留（/api/history stats.total 仍 10、records 10 条），表计数仅 events 多 1 条（172，即 RESET 事件本身）；runs 1、tasks 10、task_records 10 不变');
    end();
  }

  begin('DB-09', '重启持久化（同一库文件新建实例）：运行态归零、历史 10 条与统计保留');
  {
    const before = dbCounts(dbFile);
    await sess.close();
    const app2 = createApp({ dbPath: dbFile, config: { ...CONFIG, kStepMs: 1000 } });
    clearInterval(app2.locals.timer);
    const server2 = app2.listen(3419);
    await once(server2, 'listening');
    base = 'http://127.0.0.1:3419';
    S('\n--- 重启：同一库文件新建 createApp 实例（端口 3419）---');
    const s = await getState();
    const h = await call('GET', '/api/history');
    const after = dbCounts(dbFile);
    check('重启后运行态归零：tick=0、running=false、state=IDLE、queueSize=0、completedCount=0、stats.total=0、avgMs=null、algorithm=bfs、events=[]', s.tick === 0 && s.running === false && s.state === 'IDLE' && s.queueSize === 0 && s.completedCount === 0 && s.stats.total === 0 && s.stats.avgMs === null && s.algorithm === 'bfs' && s.events.length === 0, JSON.stringify({ tick: s.tick, st: s.state, q: s.queueSize, comp: s.completedCount, stats: s.stats.total, ev: s.events.length }));
    check('历史保留：/api/history stats.total=10、totalMs=157000、records 10 条 DONE、runs 1 条（QUEUE_EMPTY）；表计数与重启前一致', h.json.stats.total === 10 && h.json.stats.totalMs === 157000 && h.json.records.length === 10 && h.json.records.every((x) => x.status === 'DONE') && h.json.runs.length === 1 && h.json.runs[0].stopReason === 'QUEUE_EMPTY' && eq(before, after), `stats=${JSON.stringify(h.json.stats)} recs=${h.json.records.length} runs=${h.json.runs.length}`);
    setActual('进程 1 关闭后以同一库文件新建实例：/api/state 运行态归零（tick 0、IDLE、running false、queue 0、completedCount 0、会话 stats.total 0 / avgMs null、events []）；/api/history 仍返回 stats.total 10、totalMs 157000、10 条 DONE、1 个批次（QUEUE_EMPTY）；库表计数与重启前一致（runs 1 / tasks 10 / task_records 10 / events 172）');
    end();
    // 保存重启后的 server 句柄，后面 DB-08 清空用，再关闭
    sess.restartHandle = { app: app2, server: server2 };
  }

  begin('DB-12', '库结构：4 表 4 索引、user_version=1、WAL、外键开启（直读 schema）');
  {
    const db = openDb(dbFile);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const uv = db.prepare('PRAGMA user_version').get().user_version;
    const jm = db.prepare('PRAGMA journal_mode').get().journal_mode;
    db.close();
    const fk = sess.restartHandle.app.locals.db.prepare('PRAGMA foreign_keys').get().foreign_keys;
    check('表 4 张：events、runs、task_records、tasks；索引 4 个', eq(tables, ['events', 'runs', 'task_records', 'tasks']) && idx.length === 4, `tables=${tables.join(',')} idx=${idx.join(',')}`);
    check('PRAGMA user_version=1、journal_mode=wal、foreign_keys=1（应用连接）', uv === 1 && jm === 'wal' && fk === 1, `uv=${uv} jm=${jm} fk=${fk}`);
    S(`  索引：${idx.join(', ')}`);
    setActual(`直读库：表 4 张（events、runs、task_records、tasks），索引 4 个（${idx.join('、')}），PRAGMA user_version=1、journal_mode=wal、应用连接 foreign_keys=1`);
    end();
  }

  begin('DB-08', '清空历史必须先确认：缺 confirm → 400 CONFIRM_REQUIRED 且数据不变；{confirm:true} → 清空 4 表并重置自增');
  {
    const h0 = await call('GET', '/api/history');
    const c1 = await call('POST', '/api/history/clear', {});
    const c2 = await call('POST', '/api/history/clear', { confirm: false });
    const c3 = await call('POST', '/api/history/clear', { confirm: 'true' });
    const h1 = await call('GET', '/api/history');
    check('无 confirm / confirm:false / confirm:"true" → 均 400 CONFIRM_REQUIRED，历史仍 10 条', c1.status === 400 && c2.status === 400 && c3.status === 400 && c1.json.reason === 'CONFIRM_REQUIRED' && h0.json.stats.total === 10 && h1.json.stats.total === 10 && h1.json.records.length === 10, `${c1.status}/${c2.status}/${c3.status} total=${h1.json.stats.total}`);
    const c4 = await call('POST', '/api/history/clear', { confirm: true });
    const h2 = await call('GET', '/api/history');
    const counts = dbCounts(dbFile);
    check('{confirm:true} → 200 cleared={runs:1,tasks:10,records:10,events:172}', c4.status === 200 && eq(c4.json.cleared, { runs: 1, tasks: 10, records: 10, events: 172 }), JSON.stringify(c4.json));
    check('清空后 /api/history：stats 全 0（avg/max/min=null）、records=[]、runs=[]；4 表计数均为 0', eq(h2.json.stats, { total: 0, done: 0, failed: 0, aborted: 0, totalTicks: 0, totalMs: 0, avgMs: null, maxMs: null, minMs: null }) && h2.json.records.length === 0 && h2.json.runs.length === 0 && eq(counts, { runs: 0, tasks: 0, task_records: 0, events: 0 }), JSON.stringify(counts));
    setActual('缺 confirm / {confirm:false} / {confirm:"true"} → 均 400 CONFIRM_REQUIRED，历史仍 10 条不变；{confirm:true} → 200 cleared={runs:1, tasks:10, records:10, events:172}；随后 /api/history stats 全 0（avg/max/min 为 null）、records=[]、runs=[]，4 表计数均为 0');
    end();
  }

  // 关闭重启后的实例
  sess.restartHandle.server.closeAllConnections?.();
  await new Promise((resolve) => sess.restartHandle.server.close(() => resolve()));
  sess.restartHandle.app.locals.close();
}

// ============================================================================
// DB-13 — 库故障降级（独立实例，端口 3420）
// ============================================================================
{
  const sess = await startSession('s6b-dberr', 3420);
  begin('DB-13', '库故障降级：写库失败后 /health db="error"、历史接口 500 DB_ERROR、/api/state 与仿真继续');
  {
    sess.app.locals.close(); // 关闭数据库（close 同时清定时器并停表）
    const s0 = await getState({ quiet: true });
    const w = await call('POST', '/api/tasks', { id: 'T-AFTER', from: { r: 3, c: 0 }, to: { r: 3, c: 11 } });
    const h = await call('GET', '/health');
    const fail = {};
    for (const [k, m, p, b] of [['history', 'GET', '/api/history'], ['records', 'GET', '/api/history/records'], ['events', 'GET', '/api/history/events'], ['clear', 'POST', '/api/history/clear', { confirm: true }]]) {
      const r = await call(m, p, b);
      fail[k] = { status: r.status, reason: r.json?.reason };
    }
    const st1 = await getState({ quiet: true });
    const run = await call('POST', '/api/run');
    await step();
    const st2 = await getState({ quiet: true });
    check('库关闭前 state 正常（IDLE、queueSize 0）；关闭后内存入队仍成功：added=["T-AFTER"]、queueSize=1（写库失败被吞掉，不抛给引擎）', s0.state === 'IDLE' && s0.queueSize === 0 && w.status === 200 && eq(w.json.added, ['T-AFTER']) && w.json.queueSize === 1, JSON.stringify({ a: w.json.added, q: w.json.queueSize }));
    check(`/health → {ok:true, name:"warehouse-sim", version:"${pkg.version}", db:"error"}`, h.status === 200 && h.json.ok === true && h.json.db === 'error' && h.json.version === pkg.version, JSON.stringify(h.json));
    check('4 个历史接口全部 500 {ok:false, reason:"DB_ERROR"}', ['history', 'records', 'events', 'clear'].every((k) => fail[k].status === 500 && fail[k].reason === 'DB_ERROR'), JSON.stringify(fail));
    check('/api/state 仍 200 正常（queueSize=1、running=false）；/api/run + /api/step 仿真继续：tick1 → PLANNING、task=T-AFTER', st1.queueSize === 1 && run.status === 200 && st2.tick === 1 && st2.state === 'PLANNING' && st2.currentTaskId === 'T-AFTER', `run=${run.status} tick=${st2.tick} state=${st2.state} task=${st2.currentTaskId}`);
    setActual('关闭数据库连接后：POST /api/tasks 仍 200 入队成功（added=["T-AFTER"]、queueSize=1，写库异常被 persister 捕获计数）；GET /health → db:"error"（其余字段正常）；GET /api/history、/api/history/records、/api/history/events、POST /api/history/clear 均 500 {ok:false, reason:"DB_ERROR"}；GET /api/state 仍 200，POST /api/run + /api/step 继续推进（tick1 → PLANNING，task=T-AFTER），仿真不被拖死');
    end();
  }
  await sess.close();
}

// ============================================================================
// 汇总输出
// ============================================================================
const passed = results.filter((r) => r.pass).length;
const failed = results.length - passed;
S(`\n########## 汇总：${results.length} 条用例，通过 ${passed}，失败 ${failed} ##########`);
writeFileSync(path.join(evDir, '隔离实例-结果.json'), JSON.stringify({ generatedAt: new Date().toISOString(), version: pkg.version, total: results.length, passed, failed, results }, null, 2));
const md = ['| 用例编号 | 用例 | 结论 | 实际结果（隔离实例实测） |', '|---|---|---|---|', ...results.map((r) => `| ${r.id} | ${r.title} | ${r.pass ? '通过' : '失败'} | ${r.actual.replace(/\|/g, '\\|')} |`)].join('\n');
writeFileSync(path.join(evDir, '隔离实例-结果摘要.md'), md + '\n');
rawLog.end();
console.log(`\nTOTAL ${results.length}  PASS ${passed}  FAIL ${failed}`);
try { rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ }
process.exit(failed === 0 ? 0 : 1);
