// src/public/app.js — 调度看板前端（D 段 + DB-07）
// 数据流：每 kRefreshMs 轮询 Promise.all([GET /api/state, GET /api/history]) → 整页重绘；
// 不做本地步进、不做本地寻路、不存示例任务——页面只是服务端快照的"显示器"。
// 请求失败：保留上次成功数据，只在右上角提示"数据过期"；业务拒绝显示服务端 message。
const $ = (id) => document.getElementById(id);

const view = {
  config: null,
  snapshot: null,
  history: null,
  busy: false, // 有请求在途时置灰按钮，防重复提交
  seq: 0, // 请求序号：只认最新一次轮询的响应
  gridKey: '',
  gridHtml: '',
};

const PRIORITY_TEXT = { high: '高', normal: '中', low: '低' };
const STATUS_TEXT = { DONE: '完成', FAILED: '失败', ABORTED: '中断' };
const STOP_TEXT = { QUEUE_EMPTY: '队列空', ROUNDS_DONE: '轮满', ABORTED: '中止' };

const refreshMs = () => (view.config && view.config.kRefreshMs) || 500;
const stepMs = () => (view.config && view.config.kStepMs) || 1000;

const coord = (p) => `(${p.r},${p.c})`;
const xOf = (p) => 48 + 48 * p.c;
const yOf = (p) => 48 + 48 * p.r;
const secs = (ms) => (ms === null || ms === undefined ? '—' : `${(ms / 1000).toFixed(1)} s`);

function esc(text) {
  return String(text ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function fmtTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function setMsg(text, isError = false) {
  $('msg').textContent = text;
  $('msg').classList.toggle('err', isError === true);
}

function setNet(ok) {
  const net = $('net');
  net.textContent = ok ? '●　在线' : '○　数据过期（保留上次数据）';
  net.classList.toggle('ok', ok);
  net.classList.toggle('stale', !ok);
}

// ---------- 轮询 ----------

async function loadAll() {
  const seq = (view.seq += 1);
  try {
    const [stateRes, historyRes] = await Promise.all([fetch('/api/state'), fetch('/api/history')]);
    if (!stateRes.ok || !historyRes.ok) throw new Error(`HTTP ${stateRes.status}/${historyRes.status}`);
    const [snapshot, history] = await Promise.all([stateRes.json(), historyRes.json()]);
    if (seq !== view.seq) return; // 忽略过期响应
    view.snapshot = snapshot;
    view.history = history;
    setNet(true);
    render();
  } catch (err) {
    if (seq !== view.seq) return;
    setNet(false); // 失败时保留上次数据，仅提示过期
  }
}

async function post(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (!json) return { ok: false, reason: 'BAD_RESPONSE', message: `服务端返回异常（HTTP ${res.status}）` };
  return json;
}

function resultMessage(res, okText) {
  if (!res || res.ok === false) {
    return { message: (res && (res.message || res.reason)) || '操作被拒绝', error: true };
  }
  return { message: typeof okText === 'function' ? okText(res) : okText, error: false };
}

/** 统一动作包装：请求期间置灰按钮 → 显示服务端 message → 立刻刷新一次 */
async function act(fn) {
  if (view.busy) return;
  view.busy = true;
  renderControls();
  try {
    const result = (await fn()) || {};
    if (result.message) setMsg(result.message, result.error === true);
  } catch (err) {
    setMsg(`请求失败：${err.message}`, true);
  } finally {
    view.busy = false;
    await loadAll();
    renderControls();
  }
}

// ---------- 渲染：顶部两行 + 当前任务卡 ----------

function renderStatus() {
  const s = view.snapshot;
  if (!s) return;

  // 第 1、2 行严格由快照字段直接拼出，不在页面二次推算
  $('line1').textContent = `当前任务：${s.currentTaskId ?? '—'} ｜ 状态：${s.stateLabel}`;
  const stopTip = s.stops && s.stops.total > 0 ? ` ｜ 途经站：${s.stops.visited}/${s.stops.total}` : '';
  $('line2').textContent = `进度：${s.progress.done}/${s.progress.total} 个路径点${stopTip} ｜ 累计完成：${s.completedCount}`;

  $('task').textContent = s.currentTaskId ?? '—';
  $('state').textContent = s.stateLabel;
  $('state').style.background = s.state === 'AVOIDING' ? '#fff0df' : s.state === 'DONE' ? '#def7ef' : '';

  const total = s.progress.total;
  const percent = total > 0 ? Math.round((s.progress.done / total) * 100) : 0;
  $('steps').textContent = `路径点　${s.progress.done} / ${total}`;
  $('progress').textContent = `${percent}%`;
  $('bar').value = percent;
  const routeText = s.path.length > 0
    ? `${coord(s.path[0])} → ${coord(s.path[s.path.length - 1])}`
    : s.currentTask
      ? `${coord(s.currentTask.from)} → ${coord(s.currentTask.to)}`
      : '暂无任务';
  const stopsText = s.stops && s.stops.total > 0 ? ` ｜ 途经 ${s.stops.visited}/${s.stops.total} 站` : '';
  $('route').textContent = `${routeText}${stopsText}`;

  const active = ['PLANNING', 'EXECUTING', 'AVOIDING'].includes(s.state);
  $('done').textContent = s.completedCount;
  $('left').textContent = s.queueSize + (s.currentTaskId && active ? 1 : 0);
  $('fail').textContent = s.failedCount;
  $('pos').textContent = s.carrier ? `小车位置　${coord(s.carrier)}` : '小车位置　—';
  $('size').textContent = `${s.queueSize} / ${(view.config && view.config.kQueueCapacity) || 50}`;

  const st = s.stats;
  $('st-total').textContent = st.total;
  $('st-totalMs').textContent = secs(st.totalMs);
  $('st-avgMs').textContent = secs(st.avgMs);
  $('st-maxMs').textContent = secs(st.maxMs);
  $('st-minMs').textContent = secs(st.minMs);

  let extra = '';
  if (s.lastError) {
    extra = `最近异常：${s.lastError.taskId ?? '—'} ｜ ${s.lastError.code}${s.lastError.reason ? `（${s.lastError.reason}）` : ''}`;
  } else if (s.stopReason) {
    extra = `上次停止：${STOP_TEXT[s.stopReason] || s.stopReason}`;
  }
  $('err').textContent = extra;

  $('algo').textContent = `${s.algorithm === 'astar' ? 'A*' : 'BFS'}　⇄`;
}

// ---------- 渲染：地图（按 state.map / carrier / path / obstacles 画） ----------

function buildGrid(map) {
  const parts = [];
  for (let r = 0; r < map.rows; r += 1) {
    for (let c = 0; c < map.cols; c += 1) {
      const ch = map.cells[r][c];
      const px = 48 + 48 * c;
      const py = 48 + 48 * r;
      let cell = '<rect x="-24" y="-24" width="48" height="48" fill="#f6f9fd" stroke="#dbe4ef"/>';
      if (ch === '#') {
        cell += '<rect x="-20" y="-21" width="40" height="42" rx="5" fill="#8296af"/><rect x="-20" y="-21" width="40" height="38" rx="5" fill="#afc0d4"/><path d="M-14 -11H14 M-14 0H14 M-14 11H14" stroke="#889fb9" stroke-width="4"/>';
      }
      const labels = `<g text-anchor="middle" fill="#73859c" font-size="14">${r === 0 ? `<text y="-31">${c}</text>` : ''}${c === 0 ? `<text x="-37" y="5">${r}</text>` : ''}</g>`;
      const name = ch === '#' ? '货架' : ch === 'S' ? '拣货站' : ch === 'G' ? '打包站' : '通道';
      parts.push(`<g transform="translate(${px} ${py})" data-r="${r}" data-c="${c}" data-ch="${ch}"><title>(${r},${c}) ${name}</title>${cell}${labels}</g>`);
    }
  }
  return parts.join('');
}

function renderMap() {
  const s = view.snapshot;
  if (!s) return;
  const key = `${s.map.rows}x${s.map.cols}:${s.map.cells.join('|')}`;
  if (view.gridKey !== key) {
    view.gridHtml = buildGrid(s.map);
    view.gridKey = key;
  }

  const at = (p) => `translate(${xOf(p)} ${yOf(p)})`;
  let overlay = '';

  if (s.path.length > 0) {
    overlay += `<polyline points="${s.path.map((p) => `${xOf(p)},${yOf(p)}`).join(' ')}" fill="none" stroke="#3776ef" stroke-width="5" stroke-dasharray="9 6"/>`;
  }

  // 起点 / 途经站 / 终点只按「当前任务」画；待命或无任务时不画任何起终点
  const task = s.currentTask;
  const from = task ? task.from : s.path.length > 0 ? s.path[0] : null;
  const to = task ? task.to : s.path.length > 0 ? s.path[s.path.length - 1] : null;
  if (from && to) {
    const stops = task && Array.isArray(task.stops) ? task.stops : [];
    const visited = (s.stops && s.stops.visited) || 0;
    overlay += `<circle transform="${at(from)}" r="20" fill="#ccf6eb" stroke="#039982" stroke-width="4"/>`;
    stops.forEach((p, i) => {
      const done = i < visited;
      overlay += `<g transform="${at(p)}"><circle r="12" fill="${done ? '#e5e0ff' : '#6b5ce7'}" stroke="white" stroke-width="2"/><text text-anchor="middle" y="4.5" font-size="13" font-weight="700" fill="${done ? '#4b3bb8' : 'white'}">${i + 1}</text></g>`;
    });
    overlay += `<path transform="${at(to)}" d="M0 -19L19 0 0 19 -19 0Z" fill="#ee9033" stroke="white" stroke-width="3"/>`;
  }

  for (const ob of s.obstacles) {
    overlay += `<g transform="${at(ob)}"><circle r="15" fill="#e2563f" stroke="white" stroke-width="2"/><path d="M-6 -6L6 6M6 -6L-6 6" stroke="white" stroke-width="4" stroke-linecap="round"/></g>`;
  }

  if (s.carrier) {
    overlay += `<g transform="${at(s.carrier)}"><rect x="-17" y="-15" width="34" height="30" rx="9" fill="#153f98"/><rect x="-14" y="-17" width="28" height="32" rx="7" fill="#2464e7" stroke="white" stroke-width="2"/><rect x="-10" y="-10" width="20" height="10" rx="4" fill="#112f69"/><path d="M-6 -5h3 M3 -5h3 M-6 8H6" stroke="white" stroke-width="3"/></g>`;
  }

  // 覆盖层不接收鼠标事件，点击穿透到下面带 data-r/data-c 的格子（用于点选加/删障碍）
  $('map').innerHTML = view.gridHtml + (overlay ? `<g pointer-events="none">${overlay}</g>` : '');
}

// ---------- 渲染：任务队列 ----------

function renderQueue() {
  const s = view.snapshot;
  if (!s) return;
  const rowsHtml = s.queue
    .map((t, i) => {
      const via = Array.isArray(t.stops) && t.stops.length > 0 ? `<small>经 ${t.stops.map(coord).join('→')}</small>` : '';
      return `<tr><td>${i + 1}. ${esc(t.id)}</td><td>${coord(t.from)}</td><td>${coord(t.to)}${via}</td><td><span class="tag ${esc(t.priority)}">${PRIORITY_TEXT[t.priority] || esc(t.priority)}</span></td></tr>`;
    })
    .join('');
  $('rows').innerHTML = rowsHtml || '<tr><td colspan="4">暂无排队任务</td></tr>';
}

// ---------- 渲染：历史台账 ----------

function renderHistory() {
  const h = view.history;
  if (!h) return;
  const st = h.stats;

  $('hstats').innerHTML = [
    ['完成', st.done],
    ['失败', st.failed],
    ['中断', st.aborted],
    ['记录数', st.total],
    ['平均耗时', secs(st.avgMs)],
    ['最长耗时', secs(st.maxMs)],
    ['最短耗时', secs(st.minMs)],
    ['总耗时', secs(st.totalMs)],
  ]
    .map(([label, value]) => `<div>${label}<b>${value}</b></div>`)
    .join('');

  $('hrecords').innerHTML =
    h.records
      .map(
        (r) =>
          `<tr><td>${fmtTime(r.createdAt)}</td><td>${esc(r.taskId)}</td><td><span class="badge ${esc(r.status)}">${STATUS_TEXT[r.status] || esc(r.status)}</span></td><td>${((r.ticks * stepMs()) / 1000).toFixed(1)} s</td><td>${r.pathPoints}</td><td>${esc(r.algorithm)}</td></tr>`,
      )
      .join('') || '<tr><td colspan="6" class="empty">暂无历史记录</td></tr>';

  $('hruns').innerHTML =
    h.runs
      .map(
        (run) =>
          `<tr><td>#${run.id}</td><td>${esc(run.algorithm)}</td><td>${run.roundsDone}/${run.roundsPlanned}</td><td>${STOP_TEXT[run.stopReason] || (run.stopReason ? esc(run.stopReason) : '进行中')}</td><td>${run.completedCount}</td></tr>`,
      )
      .join('') || '<tr><td colspan="5" class="empty">暂无批次</td></tr>';

  $('history-meta').textContent = `记录 ${st.total} 条 ｜ 当前显示 ${h.records.length} 条 ｜ 批次 ${h.runs.length} 个`;
}

// ---------- 渲染：按钮可用状态 ----------

function renderControls() {
  const s = view.snapshot;
  const busy = view.busy;
  const ready = !!s;
  const active = !!(s && s.currentTaskId && ['PLANNING', 'EXECUTING', 'AVOIDING'].includes(s.state));
  const multiCurrent = !!(s && s.currentTask && Array.isArray(s.currentTask.stops) && s.currentTask.stops.length > 0);
  const multiCount = s
    ? s.queue.filter((t) => Array.isArray(t.stops) && t.stops.length > 0).length + (multiCurrent ? 1 : 0)
    : 0;
  const hasMulti = multiCount > 0;

  $('load').disabled = !ready || busy || s.running;
  $('load-multi').disabled = !ready || busy || s.running;
  $('load-multi').classList.toggle('on', hasMulti);
  $('load-multi').setAttribute('aria-pressed', hasMulti ? 'true' : 'false');
  const badge = $('queue-mode');
  badge.hidden = !hasMulti;
  badge.textContent = hasMulti ? `多站点 ×${multiCount}` : '';
  $('run').disabled = !ready || busy || (!s.running && s.queueSize === 0 && !s.currentTaskId);
  $('run').textContent = s && s.running ? '■　停止' : '▶　开始';
  $('step').disabled = !ready || busy || s.running;
  $('interrupt').disabled = !ready || busy || !active;
  $('reset').disabled = !ready || busy;
  $('auto').disabled = !ready || busy || s.running || s.queueSize === 0;
  $('rounds').disabled = !ready || busy || s.running;
  $('algo').disabled = !ready || busy;
  $('history-clear').disabled = !ready || busy;
}

function render() {
  renderStatus();
  renderMap();
  renderQueue();
  renderHistory();
  renderControls();
}

// ---------- 按钮动作（全部映射到 HTTP 接口） ----------

$('load').onclick = () =>
  act(async () => {
    const res = await post('/api/tasks/load-sample');
    return resultMessage(
      res,
      (r) => `已载入示例：受理 ${r.added.length} 条，重复 ${r.duplicates.length} 条，拒绝 ${r.rejected.length} 条，队列 ${r.queueSize} 条`,
    );
  });

$('load-multi').onclick = () =>
  act(async () => {
    const snap = view.snapshot;
    const queuedMulti = snap ? snap.queue.filter((t) => Array.isArray(t.stops) && t.stops.length > 0).length : 0;
    const runningMulti = !!(snap && snap.currentTask && Array.isArray(snap.currentTask.stops) && snap.currentTask.stops.length > 0);
    if (queuedMulti > 0) {
      const res = await post('/api/tasks/load-sample', { sample: 'multistop', cancel: true });
      return resultMessage(
        res,
        (r) => `已取消载入多站点：移除 ${r.removed.length} 条（${r.removed.join('、')}），队列 ${r.queueSize} 条`,
      );
    }
    if (runningMulti) return { message: '当前任务正带着途经站执行中，无法取消；可等它完成或点「重置」', error: true };
    const res = await post('/api/tasks/load-sample', { sample: 'multistop' });
    return resultMessage(
      res,
      (r) => `已载入多站点示例：受理 ${r.added.length} 条，重复 ${r.duplicates.length} 条，拒绝 ${r.rejected.length} 条，队列 ${r.queueSize} 条（再点一次可取消载入）`,
    );
  });

$('run').onclick = () =>
  act(async () => {
    const running = !!(view.snapshot && view.snapshot.running);
    const res = running ? await post('/api/stop') : await post('/api/run');
    return resultMessage(res, running ? `已停止（${res.stopReason}）` : '已开始运行');
  });

$('step').onclick = () =>
  act(async () => {
    const res = await post('/api/step');
    return resultMessage(res, (r) => `单步推进：tick ${r.tick} ｜ 状态：${r.stateLabel}`);
  });

$('interrupt').onclick = () =>
  act(async () => {
    const res = await post('/api/interrupt', { reason: 'MANUAL' });
    return resultMessage(res, (r) => `已中断 ${r.lastError.taskId}（${r.lastError.reason}）`);
  });

$('reset').onclick = () =>
  act(async () => {
    const res = await post('/api/reset');
    return resultMessage(res, '已重置会话（任务 / 记录 / 事件 / 障碍清空，历史台账保留）');
  });

$('auto').onclick = () => {
  const rounds = $('rounds').valueAsNumber;
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 50) {
    setMsg('执行轮数请输入 1 至 50 的整数', true);
    return;
  }
  act(async () => {
    const res = await post('/api/auto', { rounds });
    return resultMessage(res, `自动调度 ${rounds} 轮已开始`);
  });
};

$('algo').onclick = () =>
  act(async () => {
    const current = (view.snapshot && view.snapshot.algorithm) || 'bfs';
    const next = current === 'bfs' ? 'astar' : 'bfs';
    const res = await post('/api/config', { algorithm: next });
    return resultMessage(res, `路径算法已切换为 ${next.toUpperCase()}`);
  });

$('history-clear').onclick = () => {
  if (view.busy) return;
  // 取消不发请求；确认后才带 {confirm:true}
  if (!window.confirm('确定清空全部历史台账（批次 / 任务 / 记录 / 事件）？此操作不可恢复。')) return;
  act(async () => {
    const res = await post('/api/history/clear', { confirm: true });
    return resultMessage(res, '历史台账已清空');
  });
};

// 点地图通道空格：加 / 删动态障碍（POST /api/obstacles；货架、起终点、小车所在格不可加）
$('map').addEventListener('click', (ev) => {
  const s = view.snapshot;
  if (!s) return;
  const g = ev.target && ev.target.closest ? ev.target.closest('g[data-r]') : null;
  if (!g) return;
  const r = Number(g.dataset.r);
  const c = Number(g.dataset.c);
  const ch = g.dataset.ch;
  if (ch === '#' || ch === 'S' || ch === 'G') {
    const name = ch === '#' ? '货架' : ch === 'S' ? '拣货站（起点）' : '打包站（终点）';
    setMsg(`${name}上不能放障碍，请点通道空格`, true);
    return;
  }
  if (s.carrier && s.carrier.r === r && s.carrier.c === c) {
    setMsg(`小车当前位置 ${coord({ r, c })} 不能放障碍`, true);
    return;
  }
  const existing = s.obstacles.some((o) => o.r === r && o.c === c);
  act(async () => {
    const res = await post('/api/obstacles', { op: existing ? 'remove' : 'add', cell: { r, c } });
    return resultMessage(res, existing ? `已移除障碍 ${coord({ r, c })}` : `已添加障碍 ${coord({ r, c })}`);
  });
});

// ---------- 启动 ----------

function clock() {
  $('clock').textContent = new Date().toTimeString().slice(0, 8);
}

async function init() {
  try {
    const res = await fetch('/api/config');
    if (res.ok) view.config = await res.json();
  } catch {
    // 取不到配置就用默认刷新间隔
  }
  clock();
  setInterval(clock, 1000);
  await loadAll();
  setInterval(loadAll, refreshMs());
}

init();
