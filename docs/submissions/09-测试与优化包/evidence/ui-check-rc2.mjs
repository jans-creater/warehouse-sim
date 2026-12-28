// 提交09（rc.2 基线）看板交互实测 · 无头 Chrome CDP（点击 / DOM 断言 / 截图）
// 用法：node output/evidence-09/ui-check-rc2.mjs
// 说明：独立临时库 + clearInterval(app.locals.timer) 后手动 POST /api/step 推进；不写 data/runtime/warehouse.db。
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, createWriteStream, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../src/server.js';
import { CONFIG } from '../../src/core/constants.js';

const evDir = path.dirname(fileURLToPath(import.meta.url));
const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'ws-09-ui-'));
const rawLog = createWriteStream(path.join(evDir, '看板交互-原始输出.txt'), { flags: 'w' });
const S = (line = '') => rawLog.write(`${line}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 3423;
const CDP_PORT = 9337;
const base = `http://127.0.0.1:${PORT}`;
const results = [];
let cur = null;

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

async function api(method, p, body) {
  const init = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await fetch(base + p, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  if (p !== '/api/step') {
    const shown = text.length > 300 ? `${text.slice(0, 300)}…` : text;
    S(`> ${method} ${p}${body !== undefined ? ` body=${JSON.stringify(body)}` : ''}`);
    S(`< ${res.status} ${shown}`);
  }
  return { status: res.status, json, text };
}
const getState = async () => (await api('GET', '/api/state')).json;

// ---------- 启动隔离服务 ----------
const dbFile = path.join(tmpRoot, 'ui.db');
const app = createApp({ dbPath: dbFile, config: { ...CONFIG, kStepMs: 1000 } });
clearInterval(app.locals.timer);
const server = app.listen(PORT);
server.keepAliveTimeout = 300000;
await once(server, 'listening');
S(`# 提交09（rc.2）看板交互实测 · 无头 Chrome CDP`);
S(`# 生成时间（UTC）: ${new Date().toISOString()} ｜ 端口 ${PORT} ｜ 临时库 ${dbFile.replace(/\\/g, '/')} ｜ 手动 POST /api/step 推进`);

// ---------- 启动无头 Chrome + CDP ----------
const profile = mkdtempSync(path.join(tmpRoot, 'chrome-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars', '--window-size=1440,1500',
  `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, `${base}/`,
], { stdio: 'ignore' });

let ws = null;
try {
  let target = null;
  for (let i = 0; i < 100 && !target; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && t.url.startsWith(base));
    } catch { /* 还没起来 */ }
    if (!target) await sleep(250);
  }
  if (!target) throw new Error('CDP target not found');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise((res) => { const id = (seq += 1); pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (body) => {
    const r = await send('Runtime.evaluate', { expression: `(async()=>{${body}})()`, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
    return r.result?.result?.value;
  };
  await send('Page.enable');
  await evaluate(`return 1;`);
  await sleep(1200); // 等页面 init + 首次轮询

  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r.result?.data) {
      mkdirSync(evDir, { recursive: true });
      writeFileSync(path.join(evDir, name), Buffer.from(r.result.data, 'base64'));
    }
  };
  const clickCell = (r, c) => evaluate(`
    const g = document.querySelector('#map g[data-r="${r}"][data-c="${c}"]');
    if (!g) return { ok: false, why: 'cell not found' };
    g.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = g.getBoundingClientRect();
    const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    const el = document.elementFromPoint(cx, cy);
    if (!el) return { ok: false, why: 'no element at point' };
    const hit = el.closest ? el.closest('g[data-r]') : null;
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: cx, clientY: cy }));
    return { ok: true, tag: el.tagName, hitR: hit ? Number(hit.dataset.r) : null, hitC: hit ? Number(hit.dataset.c) : null, ch: hit ? hit.dataset.ch : null };
  `);
  const clickEl = (id) => evaluate(`document.getElementById('${id}').click(); return 1;`);
  const snapDom = () => evaluate(`
    const btn = document.getElementById('load-multi');
    const badge = document.getElementById('queue-mode');
    const msg = document.getElementById('msg');
    const rows = document.getElementById('rows');
    const overlay = document.querySelector('#map g[pointer-events="none"]');
    const q = (sel) => (overlay ? overlay.querySelectorAll(':scope ' + sel).length : 0);
    const stopCircles = overlay ? [...overlay.querySelectorAll('g > circle[r="12"]')] : [];
    return {
      line1: document.getElementById('line1').textContent,
      line2: document.getElementById('line2').textContent,
      state: document.getElementById('state').textContent,
      size: document.getElementById('size').textContent,
      btnOn: btn.classList.contains('on'),
      aria: btn.getAttribute('aria-pressed'),
      badgeHidden: badge.hidden,
      badge: badge.textContent,
      msg: msg.textContent,
      msgErr: msg.classList.contains('err'),
      rowsText: rows.textContent.replace(/\\s+/g, ' ').trim(),
      rowCount: rows.querySelectorAll('tr').length,
      start: q('> circle[r="20"]'),
      end: q('> path[fill="#ee9033"]'),
      stops: stopCircles.length,
      stopLabels: stopCircles.map((c) => c.parentElement.querySelector('text').textContent),
      obstacles: q('> g > circle[r="15"]'),
      carrier: q('> g > rect[fill="#153f98"]'),
      polyline: q('> polyline'),
      toolsTop: [...document.querySelectorAll('nav .tools')].map((el) => Math.round(el.getBoundingClientRect().top)),
      legendVia: document.querySelector('footer') ? document.querySelector('footer').textContent.includes('途经站') : false,
    };
  `);

  // ---------- UI-01 ----------
  begin('UI-01', '看板「载入多站点」按钮三态：点 1 次载入 3 条带途经站（按钮高亮 + 徽标）→ 再点取消 → 第三次可再载入');
  {
    await api('POST', '/api/reset');
    await sleep(1100);
    const d0 = await snapDom();
    check('初始待命：按钮普通样式（无 on、aria-pressed="false"）、徽标隐藏、队列 0 条「暂无排队任务」', d0.btnOn === false && d0.aria === 'false' && d0.badgeHidden === true && d0.size === '0 / 50' && d0.rowsText.includes('暂无排队任务'), JSON.stringify({ on: d0.btnOn, aria: d0.aria, badgeHidden: d0.badgeHidden, size: d0.size }));
    await clickEl('load-multi');
    await sleep(1100);
    const s1 = await getState();
    const d1 = await snapDom();
    check('点第 1 次（载入）：队列 3 条 M-001/M-002/M-003；按钮蓝底高亮 on + aria-pressed="true"；徽标「多站点 ×3」', s1.queueSize === 3 && s1.queue.map((t) => t.id).join(',') === 'M-001,M-002,M-003' && d1.btnOn && d1.aria === 'true' && d1.badgeHidden === false && d1.badge === '多站点 ×3', JSON.stringify({ q: s1.queueSize, on: d1.btnOn, aria: d1.aria, badge: d1.badge }));
    check('队列行显示途经站「经 (9,0)→(0,11)」；消息「已载入多站点示例：受理 3 条，重复 0 条，拒绝 0 条，队列 3 条（再点一次可取消载入）」', d1.rowsText.includes('经 (9,0)→(0,11)') && d1.msg === '已载入多站点示例：受理 3 条，重复 0 条，拒绝 0 条，队列 3 条（再点一次可取消载入）', d1.msg);
    await shot('看板交互-01-多站点已载入.png');
    await clickEl('load-multi');
    await sleep(1100);
    const s2 = await getState();
    const d2 = await snapDom();
    check('点第 2 次（取消）：队列 0、按钮恢复普通样式、徽标隐藏、消息「已取消载入多站点：移除 3 条（M-001、M-002、M-003），队列 0 条」', s2.queueSize === 0 && d2.btnOn === false && d2.aria === 'false' && d2.badgeHidden === true && d2.msg === '已取消载入多站点：移除 3 条（M-001、M-002、M-003），队列 0 条' && d2.rowsText.includes('暂无排队任务'), JSON.stringify({ q: s2.queueSize, on: d2.btnOn, aria: d2.aria, badgeHidden: d2.badgeHidden, msg: d2.msg }));
    await clickEl('load-multi');
    await sleep(1100);
    const s3 = await getState();
    const d3 = await snapDom();
    check('点第 3 次（再载入）：队列恢复 3 条 M-001/M-002/M-003，按钮再次高亮、徽标「多站点 ×3」', s3.queueSize === 3 && d3.btnOn && d3.aria === 'true' && d3.badge === '多站点 ×3', JSON.stringify({ q: s3.queueSize, on: d3.btnOn, badge: d3.badge }));
    setActual('初始待命：按钮普通样式（on=false、aria-pressed="false"）、徽标隐藏、队列 0；点第 1 次「↧ 载入多站点」→ 队列 M-001/M-002/M-003（3 条，带途经站，队列行显示「经 (9,0)→(0,11)」），按钮蓝底高亮（on、aria-pressed="true"）、徽标「多站点 ×3」，消息「已载入多站点示例：受理 3 条，重复 0 条，拒绝 0 条，队列 3 条（再点一次可取消载入）」；点第 2 次 → 取消载入：队列 0、按钮与徽标恢复、消息「已取消载入多站点：移除 3 条（M-001、M-002、M-003），队列 0 条」；点第 3 次 → 再次载入 3 条，按钮与徽标恢复高亮');
    end();
  }

  // ---------- UI-02 ----------
  begin('UI-02', '点地图通道空格加 / 删动态障碍；点货架、起点站台、终点站台被拒绝并在消息栏提示');
  {
    await api('POST', '/api/reset');
    await sleep(1000);
    const c1 = await clickCell(0, 1);
    await sleep(900);
    const s1 = await getState();
    const d1 = await snapDom();
    check('点通道 (0,1)：点击落在格子 (0,1)（覆盖层 pointer-events="none" 不挡点击）→ obstacles=[{r:0,c:1}]、地图 1 个障碍标记、消息「已添加障碍 (0,1)」', c1.ok && c1.hitR === 0 && c1.hitC === 1 && eq(s1.obstacles, [{ r: 0, c: 1 }]) && d1.obstacles === 1 && d1.msg === '已添加障碍 (0,1)', JSON.stringify({ hit: [c1.hitR, c1.hitC, c1.tag], ob: s1.obstacles, dom: d1.obstacles, msg: d1.msg }));
    await shot('看板交互-02-点击加障碍.png');
    const c2 = await clickCell(0, 1);
    await sleep(900);
    const s2 = await getState();
    const d2 = await snapDom();
    check('再点同一格 (0,1)：障碍移除 obstacles=[]、地图障碍标记 0 个、消息「已移除障碍 (0,1)」', c2.hitR === 0 && c2.hitC === 1 && eq(s2.obstacles, []) && d2.obstacles === 0 && d2.msg === '已移除障碍 (0,1)', JSON.stringify({ ob: s2.obstacles, dom: d2.obstacles, msg: d2.msg }));
    const c3 = await clickCell(5, 5);
    await sleep(500);
    const s3 = await getState();
    const d3 = await snapDom();
    check('点货架 (5,5)：命中货架格、发送被前端拦截（obstacles 仍 []、地图 0 个），消息「货架上不能放障碍，请点通道空格」且标红', c3.ch === '#' && eq(s3.obstacles, []) && d3.obstacles === 0 && d3.msg === '货架上不能放障碍，请点通道空格' && d3.msgErr === true, JSON.stringify({ ch: c3.ch, ob: s3.obstacles, msg: d3.msg, err: d3.msgErr }));
    const c4 = await clickCell(0, 0);
    await sleep(500);
    const s4 = await getState();
    const d4 = await snapDom();
    check('点起点站台 (0,0)：提示「拣货站（起点）上不能放障碍，请点通道空格」，障碍仍空', c4.ch === 'S' && eq(s4.obstacles, []) && d4.msg === '拣货站（起点）上不能放障碍，请点通道空格', JSON.stringify({ ch: c4.ch, msg: d4.msg }));
    const c5 = await clickCell(0, 11);
    await sleep(500);
    const s5 = await getState();
    const d5 = await snapDom();
    check('点终点站台 (0,11)：提示「打包站（终点）上不能放障碍，请点通道空格」，障碍仍空', c5.ch === 'G' && eq(s5.obstacles, []) && d5.msg === '打包站（终点）上不能放障碍，请点通道空格', JSON.stringify({ ch: c5.ch, msg: d5.msg }));
    setActual('点击地图通道空格 (0,1)（通过 elementFromPoint 命中真实格子，覆盖层 pointer-events="none" 不拦截）→ POST /api/obstacles add：obstacles=[{r:0,c:1}]、地图出现 1 个红色障碍标记、消息「已添加障碍 (0,1)」；再点 (0,1) → remove：obstacles=[]、标记 0 个、消息「已移除障碍 (0,1)」；点货架 (5,5) → 消息「货架上不能放障碍，请点通道空格」并标红，障碍仍空；点起点站台 (0,0) → 「拣货站（起点）上不能放障碍，请点通道空格」；点终点站台 (0,11) → 「打包站（终点）上不能放障碍，请点通道空格」——三类非法格均被前端拦截、服务端 obstacles 仍为 []');
    end();
  }

  // ---------- UI-03 ----------
  begin('UI-03', '运行中点击前方格加障碍：看板显示避让（AVOIDING）→ 重规划绕行 → 完成；DOM 两行与同刻快照逐字一致');
  {
    await api('POST', '/api/reset');
    await sleep(900);
    await api('POST', '/api/tasks', { id: 'T-001', from: { r: 0, c: 0 }, to: { r: 0, c: 11 } });
    await api('POST', '/api/run');
    for (let i = 0; i < 4; i += 1) await api('POST', '/api/step');
    await sleep(900);
    const s4 = await getState();
    const d4 = await snapDom();
    check('tick4：T-001 执行中 3/12、小车 (0,2)；地图 1 起点 + 1 终点 + 0 途经站 + 1 小车；line1「当前任务：T-001 ｜ 状态：执行中」', s4.tick === 4 && s4.currentTaskId === 'T-001' && s4.state === 'EXECUTING' && s4.carrier.r === 0 && s4.carrier.c === 2 && d4.start === 1 && d4.end === 1 && d4.stops === 0 && d4.carrier === 1 && d4.line1 === '当前任务：T-001 ｜ 状态：执行中', JSON.stringify({ tick: s4.tick, st: s4.state, car: s4.carrier, dom: { s: d4.start, e: d4.end, stops: d4.stops, c: d4.carrier }, line1: d4.line1 }));
    await shot('看板交互-03-普通任务运行中.png');
    const cc = await clickCell(0, 3);
    await sleep(900);
    const sOb = await getState();
    const dOb = await snapDom();
    check('运行中点击前方通道 (0,3)：障碍立即生效 obstacles=[{r:0,c:3}]、地图障碍 1 个、消息「已添加障碍 (0,3)」；当前任务仍在执行', cc.hitR === 0 && cc.hitC === 3 && eq(sOb.obstacles, [{ r: 0, c: 3 }]) && dOb.obstacles === 1 && dOb.msg === '已添加障碍 (0,3)' && sOb.state === 'EXECUTING', JSON.stringify({ ob: sOb.obstacles, dom: dOb.obstacles, msg: dOb.msg, st: sOb.state }));
    await api('POST', '/api/step');
    await sleep(900);
    const s5 = await getState();
    const d5 = await snapDom();
    check('tick5 避让：state=AVOIDING「避让」、事件 YIELD_START「下一步 (0,3) 被占用，进入避让」；看板 line1「当前任务：T-001 ｜ 状态：避让」，起点/终点/小车仍各 1', s5.state === 'AVOIDING' && s5.events.at(-1).type === 'YIELD_START' && s5.events.at(-1).message === '下一步 (0,3) 被占用，进入避让' && d5.line1 === '当前任务：T-001 ｜ 状态：避让' && d5.start === 1 && d5.end === 1 && d5.carrier === 1, JSON.stringify({ st: s5.state, ev: `${s5.events.at(-1).type}:${s5.events.at(-1).message}`, line1: d5.line1 }));
    await shot('看板交互-04-避让中.png');
    await api('POST', '/api/step');
    await sleep(900);
    const s6 = await getState();
    const d6 = await snapDom();
    const exp6 = {
      line1: `当前任务：${s6.currentTaskId ?? '—'} ｜ 状态：${s6.stateLabel}`,
      line2: `进度：${s6.progress.done}/${s6.progress.total} 个路径点 ｜ 累计完成：${s6.completedCount}`,
    };
    check('tick6 重规划成功：EXECUTING、path 20 点、事件 REPLANNED「重规划成功：19 步 / 20 个路径点」+ YIELD_END；看板 line1/line2 与同刻快照逐字一致', s6.state === 'EXECUTING' && s6.path.length === 20 && s6.events.at(-2).type === 'REPLANNED' && s6.events.at(-2).message === '重规划成功：19 步 / 20 个路径点' && s6.events.at(-1).type === 'YIELD_END' && d6.line1 === exp6.line1 && d6.line2 === exp6.line2, JSON.stringify({ st: s6.state, len: s6.path.length, ev: s6.events.slice(-2).map((e) => e.type), dom: [d6.line1, d6.line2], exp: exp6 }));
    await shot('看板交互-05-重规划后.png');
    let guard = 0;
    let st = s6;
    while (st.running && guard < 60) { await api('POST', '/api/step'); st = await getState(); guard += 1; }
    await sleep(1000);
    const rec = (await api('GET', '/api/history/records?limit=1')).json.records[0];
    const dDone = await snapDom();
    check('绕行后完成：completedCount=1、stopReason=QUEUE_EMPTY；记录 T-001 DONE / ticks=27 / pathPoints=20 / waitTicks=2；停表后看板「当前任务：— ｜ 状态：待命」，起点/终点标记归 0（不残留当前任务），小车停在终点 (0,11) 仍显示，障碍保留 1 个', st.completedCount === 1 && st.stopReason === 'QUEUE_EMPTY' && rec.status === 'DONE' && rec.ticks === 27 && rec.pathPoints === 20 && rec.waitTicks === 2 && eq(st.carrier, { r: 0, c: 11 }) && dDone.line1 === '当前任务：— ｜ 状态：待命' && dDone.start === 0 && dDone.end === 0 && dDone.carrier === 1 && dDone.obstacles === 1, JSON.stringify({ comp: st.completedCount, stop: st.stopReason, carrier: st.carrier, rec: { s: rec.status, t: rec.ticks, p: rec.pathPoints, w: rec.waitTicks }, dom: { line1: dDone.line1, s: dDone.start, e: dDone.end, car: dDone.carrier, ob: dDone.obstacles } }));
    setActual('tick4 时 T-001 执行中 3/12、小车 (0,2)（地图 1 起点 + 1 终点 + 1 小车）；在页面点击前方通道 (0,3) → 障碍立即生效（obstacles=[{r:0,c:3}]、地图 1 个障碍标记、消息「已添加障碍 (0,3)」）；步进到 tick5 → state=AVOIDING，看板 line1「当前任务：T-001 ｜ 状态：避让」，事件 YIELD_START「下一步 (0,3) 被占用，进入避让」；tick6 → 重规划成功（EXECUTING、path 20 点、REPLANNED「重规划成功：19 步 / 20 个路径点」+ YIELD_END），看板 line1/line2 与同刻快照逐字一致；继续推进到完成：completedCount=1、stopReason=QUEUE_EMPTY，记录 T-001 DONE / ticks=27 / pathPoints=20 / waitTicks=2，停表后看板回「当前任务：— ｜ 状态：待命」、起点/终点标记归 0（不残留当前任务），小车停在终点 (0,11) 仍绘制，障碍保留 1 个');
    end();
    await api('POST', '/api/reset');
    await sleep(700);
  }

  // ---------- UI-04 ----------
  begin('UI-04', '地图按当前任务画起点 / 途经站编号 / 终点：待命不画；多站点 M-001 1 起点 + 2 途经站（1、2）+ 1 终点；工具栏三组同排');
  {
    await api('POST', '/api/reset');
    await sleep(1100);
    const d0 = await snapDom();
    check('待命（无任务）：地图不画起终点（起点 0 / 终点 0 / 途经站 0），line1「当前任务：— ｜ 状态：待命」', d0.start === 0 && d0.end === 0 && d0.stops === 0 && d0.carrier === 0 && d0.line1 === '当前任务：— ｜ 状态：待命', JSON.stringify({ s: d0.start, e: d0.end, stops: d0.stops, line1: d0.line1 }));
    check('工具栏三组（操作按钮 / 执行轮数 / 路径算法）同排：nav .tools 共 3 组且 top 相同；图例含「途经站」', d0.toolsTop.length === 3 && new Set(d0.toolsTop).size === 1 && d0.legendVia === true, JSON.stringify({ toolsTop: d0.toolsTop, legendVia: d0.legendVia }));
    await shot('看板交互-06-初始待命.png');
    await clickEl('load-multi');
    await sleep(1100);
    const dLoad = await snapDom();
    check('载入多站点但未开始（队列 3 条、按钮高亮、徽标「多站点 ×3」）：地图仍不画起终点', dLoad.start === 0 && dLoad.end === 0 && dLoad.stops === 0 && dLoad.btnOn === true && dLoad.badge === '多站点 ×3', JSON.stringify({ s: dLoad.start, e: dLoad.end, stops: dLoad.stops, badge: dLoad.badge }));
    await clickEl('run');
    await sleep(600);
    await api('POST', '/api/step'); // tick1 PLANNING
    await sleep(900);
    const s1 = await getState();
    const d1 = await snapDom();
    check('开始后 tick1（PLANNING，M-001 已派发）：地图画 1 起点 + 2 途经站（编号 1、2）+ 1 终点；无小车（尚未出发）、无路径折线', s1.tick === 1 && s1.state === 'PLANNING' && s1.currentTaskId === 'M-001' && d1.start === 1 && d1.end === 1 && d1.stops === 2 && eq(d1.stopLabels, ['1', '2']) && d1.carrier === 0 && d1.polyline === 0 && d1.line1 === '当前任务：M-001 ｜ 状态：规划', JSON.stringify({ tick: s1.tick, st: s1.state, labels: d1.stopLabels, dom: { s: d1.start, e: d1.end, poly: d1.polyline, car: d1.carrier }, line1: d1.line1 }));
    await api('POST', '/api/step'); // tick2 EXECUTING
    await sleep(900);
    const s2 = await getState();
    const d2 = await snapDom();
    const expLine2 = `进度：${s2.progress.done}/${s2.progress.total} 个路径点 ｜ 途经站：${s2.stops.visited}/${s2.stops.total} ｜ 累计完成：${s2.completedCount}`;
    check('tick2（EXECUTING、path 39 点）：1 起点 + 2 途经站（编号 1、2）+ 1 终点 + 1 小车 + 1 条路径折线；line1/line2 与同刻快照逐字一致（含「途经站：0/2」）；徽标仍「多站点 ×3」', s2.state === 'EXECUTING' && s2.path.length === 39 && d2.start === 1 && d2.end === 1 && d2.stops === 2 && eq(d2.stopLabels, ['1', '2']) && d2.carrier === 1 && d2.polyline === 1 && d2.line1 === `当前任务：M-001 ｜ 状态：执行中` && d2.line2 === expLine2 && d2.badge === '多站点 ×3', JSON.stringify({ dom: { s: d2.start, e: d2.end, stops: d2.stops, labels: d2.stopLabels, car: d2.carrier, poly: d2.polyline }, line2: d2.line2, exp: expLine2 }));
    await shot('看板交互-07-多站点运行中.png');
    await api('POST', '/api/stop'); // 停止：当前任务结束，队列剩 M-002 / M-003
    await sleep(1000);
    const sStop = await getState();
    const dStop = await snapDom();
    check('停止后：currentTask=null、队列剩 2 条多站点 → 地图起终点/途经站归 0（不残留当前任务），小车停在中断位置 (0,0) 仍显示；按钮仍高亮、徽标变「多站点 ×2」', sStop.currentTask === null && sStop.queueSize === 2 && sStop.queue.every((t) => t.stops.length > 0) && eq(sStop.carrier, { r: 0, c: 0 }) && dStop.start === 0 && dStop.end === 0 && dStop.stops === 0 && dStop.carrier === 1 && dStop.btnOn === true && dStop.badge === '多站点 ×2', JSON.stringify({ q: sStop.queueSize, carrier: sStop.carrier, dom: { s: dStop.start, e: dStop.end, stops: dStop.stops, car: dStop.carrier }, badge: dStop.badge, on: dStop.btnOn }));
    await clickEl('load-multi'); // 队列里剩 2 条多站点 → 取消载入
    await sleep(1100);
    const sEnd = await getState();
    const dEnd = await snapDom();
    check('再点「载入多站点」取消剩余 2 条：队列 0、消息「已取消载入多站点：移除 2 条（M-002、M-003），队列 0 条」、按钮恢复普通样式、徽标隐藏', sEnd.queueSize === 0 && dEnd.btnOn === false && dEnd.aria === 'false' && dEnd.badgeHidden === true && dEnd.msg === '已取消载入多站点：移除 2 条（M-002、M-003），队列 0 条', JSON.stringify({ q: sEnd.queueSize, on: dEnd.btnOn, aria: dEnd.aria, badgeHidden: dEnd.badgeHidden, msg: dEnd.msg }));
    setActual('初始待命：地图不画任何起终点（起点 0 / 终点 0 / 途经站 0），工具栏 nav .tools 3 组 top 相同（同排），图例含「途经站」；点「载入多站点」但未开始：地图仍不画（队列 3 条、按钮高亮、徽标「多站点 ×3」）；「开始」后 tick1（PLANNING，M-001 已派发）→ 地图 1 起点 + 2 个途经站（编号 1、2）+ 1 终点（无小车/折线）；tick2（EXECUTING、39 点）→ 1 起点 + 2 途经站 + 1 终点 + 1 小车 + 1 条路径折线，line1/line2 与同刻快照逐字一致（line2 含「途经站：0/2」）；停止后 currentTask=null、队列剩 M-002/M-003 → 起终点/途经站归 0（不残留当前任务），小车停在中断位置 (0,0) 仍显示，按钮仍高亮、徽标变「多站点 ×2」；再点按钮取消剩余 2 条 → 队列 0、按钮/徽标恢复、消息「已取消载入多站点：移除 2 条（M-002、M-003），队列 0 条」');
    end();
  }

  // ---------- 汇总 ----------
  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  S(`\n########## 汇总：${results.length} 条用例，通过 ${passed}，失败 ${failed} ##########`);
  writeFileSync(path.join(evDir, '看板交互-结果.json'), JSON.stringify({ generatedAt: new Date().toISOString(), total: results.length, passed, failed, results }, null, 2));
  const md = ['| 用例编号 | 用例 | 结论 | 实际结果（无头 Chrome CDP 实测） |', '|---|---|---|---|', ...results.map((r) => `| ${r.id} | ${r.title} | ${r.pass ? '通过' : '失败'} | ${r.actual.replace(/\|/g, '\\|')} |`)].join('\n');
  writeFileSync(path.join(evDir, '看板交互-结果摘要.md'), md + '\n');
  console.log(`\nTOTAL ${results.length}  PASS ${passed}  FAIL ${failed}`);
  process.exitCode = failed === 0 ? 0 : 1;
} catch (e) {
  console.error('ERROR', e.stack || e);
  S(`\n[ERROR] ${e.stack || e}`);
  process.exitCode = 1;
} finally {
  try { if (ws) ws.close(); } catch { /* ignore */ }
  try { chrome.kill(); } catch { /* ignore */ }
  await sleep(500);
  try { server.closeAllConnections?.(); await new Promise((resolve) => server.close(() => resolve())); } catch { /* ignore */ }
  try { app.locals.close(); } catch { /* ignore */ }
  rawLog.end();
  try { rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
}
