// src/server.js — HTTP 接口层（Express 5；C 段 17 条路由 + DB-06 接入）
// 启动顺序：openDb → createPersister → new SimEngine({..., store}) → 路由 → listen
// 统一返回 JSON；业务失败 4xx + {ok:false, reason, message}；只有历史查询遇到库坏了才 500 DB_ERROR。
// 定时器：setInterval(() => { if (engine.isRunning()) engine.tick(); }, kStepMs)，由本文件持有并在 close() 清理。
import express from 'express';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from './core/constants.js';
import { SimEngine } from './core/simEngine.js';
import { openDb, closeDb } from './db/database.js';
import { createPersister } from './db/persister.js';
import {
  getStats,
  listRecords,
  countRecords,
  listEvents,
  listRuns,
  clearHistory,
} from './db/repository.js';

const kHere = path.dirname(fileURLToPath(import.meta.url));
const kRoot = path.resolve(kHere, '..');
const kPublicDir = path.join(kHere, 'public');
const kMapPath = path.join(kRoot, 'data', 'maps', 'default.json');
const kSamplePath = path.join(kRoot, 'data', 'tasks', 'sample-tasks.json');
const kMultiSamplePath = path.join(kRoot, 'data', 'tasks', 'sample-multistop.json');
const pkg = JSON.parse(readFileSync(path.join(kRoot, 'package.json'), 'utf8'));

const kRecordStatuses = Object.freeze(['DONE', 'FAILED', 'ABORTED']);

function ok(res, data = {}) {
  return res.json({ ok: true, ...data });
}

function fail(res, status, reason, message) {
  return res.status(status).json({ ok: false, reason, message: message ?? reason });
}

/** 严格解析非负整数字符串 query；非法返回 null */
function parseUint(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * 组装 Express 应用（不监听端口，便于测试直接 import）。
 * 负责：打开数据库 → 创建 persister → 创建 SimEngine → 注册 17 条路由 → 启动 tick 定时器。
 * @param {object} [options]
 * @param {string} [options.dbPath] 库文件路径或 ':memory:'（默认 CONFIG.kDbPath）
 * @param {object} [options.config] 常量（默认 CONFIG）
 * @param {object} [options.mapObj] 地图对象（默认读 data/maps/default.json）
 * @param {Array<object>} [options.sampleTasks] 示例任务（默认读 data/tasks/sample-tasks.json）
 * @param {Array<object>} [options.multistopTasks] 多站点示例任务（默认读 data/tasks/sample-multistop.json）
 * @returns {import('express').Express} app（app.locals 上挂了 engine / db / store / close）
 */
export function createApp({ dbPath = CONFIG.kDbPath, config = CONFIG, mapObj, sampleTasks, multistopTasks } = {}) {
  const mapData = mapObj ?? JSON.parse(readFileSync(kMapPath, 'utf8'));
  const samples = sampleTasks ?? JSON.parse(readFileSync(kSamplePath, 'utf8'));
  const multiSamples = multistopTasks ?? JSON.parse(readFileSync(kMultiSamplePath, 'utf8'));

  // 启动顺序：openDb → createPersister → SimEngine({store})；openDb 失败直接抛出（启动即退出，不带坏库跑）
  const db = openDb(dbPath);
  const store = createPersister(db);
  const engine = new SimEngine({ config, mapObj: mapData, sampleTasks: samples, store });

  const app = express();
  app.locals.engine = engine;
  app.locals.db = db;
  app.locals.store = store;

  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(kPublicDir));

  // ---------- 1. 健康检查 ----------
  app.get('/health', (req, res) => {
    res.json({
      ok: true,
      name: pkg.name,
      version: pkg.version,
      db: store.health().ok ? 'ok' : 'error',
    });
  });

  // ---------- 2. 状态快照（看板唯一数据源，不含数据库字段） ----------
  app.get('/api/state', (req, res) => {
    res.json(engine.getSnapshot());
  });

  // ---------- 3. 配置常量 + 当前算法 ----------
  app.get('/api/config', (req, res) => {
    ok(res, {
      kStepMs: config.kStepMs,
      kCellSize: config.kCellSize,
      kCruiseSpeed: config.kCruiseSpeed,
      kDwellTicks: config.kDwellTicks,
      kQueueCapacity: config.kQueueCapacity,
      kRefreshMs: config.kRefreshMs,
      kPlanner: config.kPlanner,
      kEventsKeep: config.kEventsKeep,
      algorithm: engine.getAlgorithm(),
    });
  });

  // ---------- 4. 录入任务（{tasks:[…]} 或单条） ----------
  app.post('/api/tasks', (req, res) => {
    const body = req.body;
    let list;
    if (body !== null && typeof body === 'object' && !Array.isArray(body) && Array.isArray(body.tasks)) {
      if (body.tasks.length === 0) return fail(res, 400, 'INVALID_BODY', 'tasks 不能为空数组');
      list = body.tasks;
    } else if (
      body !== null &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      ('from' in body || 'to' in body || 'id' in body)
    ) {
      list = [body];
    } else {
      return fail(res, 400, 'INVALID_BODY', '请求体应为 {tasks:[…]} 或单条任务对象');
    }
    const result = engine.enqueue(list);
    return ok(res, result);
  });

  // ---------- 5. 载入示例任务（可选 body.sample: 'default' 普通示例 | 'multistop' 多站点示例） ----------
  app.post('/api/tasks/load-sample', (req, res) => {
    const body = req.body ?? {};
    const sample = body.sample ?? 'default';
    if (sample === 'multistop') {
      if (body.cancel === true) {
        const result = engine.cancelMultistopTasks();
        return ok(res, { sample: 'multistop', canceled: true, ...result });
      }
      if (!Array.isArray(multiSamples) || multiSamples.length === 0) {
        return fail(res, 500, 'SAMPLE_MISSING', '多站点示例任务文件未加载');
      }
      return ok(res, { sample: 'multistop', ...engine.enqueue(multiSamples) });
    }
    if (sample !== 'default') return fail(res, 400, 'INVALID_SAMPLE', "sample 只能是 'default' 或 'multistop'");
    const result = engine.loadSampleTasks();
    if (!result.ok) return fail(res, 500, 'SAMPLE_MISSING', '示例任务文件未加载');
    return res.json(result);
  });

  // ---------- 6. 开始手动运行 ----------
  app.post('/api/run', (req, res) => {
    const body = req.body ?? {};
    if (body.algorithm !== undefined) {
      const changed = engine.setAlgorithm(body.algorithm);
      if (!changed.ok) return fail(res, 400, 'INVALID_ALGORITHM', 'algorithm 只能是 bfs 或 astar');
    }
    const result = engine.start();
    if (!result.ok) {
      if (result.reason === 'QUEUE_EMPTY') return fail(res, 409, 'QUEUE_EMPTY', '队列为空，无法开始');
      if (result.reason === 'ALREADY_RUNNING') return fail(res, 409, 'ALREADY_RUNNING', '已在运行中');
      return fail(res, 400, result.reason, result.reason);
    }
    return ok(res, { running: true });
  });

  // ---------- 7. 自动调度（跑 N 轮自动停） ----------
  app.post('/api/auto', (req, res) => {
    const body = req.body ?? {};
    const result = engine.startAuto({ rounds: body.rounds, algorithm: body.algorithm });
    if (!result.ok) {
      const table = {
        INVALID_ROUNDS: [400, 'rounds 必须是 1~50 的整数'],
        INVALID_ALGORITHM: [400, 'algorithm 只能是 bfs 或 astar'],
        QUEUE_EMPTY: [409, '队列为空，无法执行'],
        ALREADY_RUNNING: [409, '已在运行中'],
      };
      const [status, message] = table[result.reason] ?? [400, result.reason];
      return fail(res, status, result.reason, message);
    }
    return ok(res, { running: true, auto: result.auto });
  });

  // ---------- 8. 停止 ----------
  app.post('/api/stop', (req, res) => {
    const result = engine.stop('ABORTED');
    if (!result.ok) return fail(res, 409, 'NOT_RUNNING', '当前未在运行');
    return ok(res, { stopReason: result.stopReason });
  });

  // ---------- 9. 手动推进 1 tick ----------
  app.post('/api/step', (req, res) => {
    const state = engine.tick();
    return ok(res, { tick: state.tick, state: state.state, stateLabel: state.stateLabel });
  });

  // ---------- 10. 模拟异常中断 ----------
  app.post('/api/interrupt', (req, res) => {
    const raw = req.body && typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
    const result = engine.interrupt(raw !== '' ? raw : 'MANUAL');
    if (!result.ok) return fail(res, 409, 'NOT_RUNNING', '没有进行中的任务');
    return ok(res, { lastError: result.lastError });
  });

  // ---------- 11. 动态障碍 ----------
  app.post('/api/obstacles', (req, res) => {
    const body = req.body ?? {};
    if (body.op !== 'add' && body.op !== 'remove') {
      return fail(res, 400, 'INVALID_CELL', "op 只能是 'add' 或 'remove'");
    }
    const result = body.op === 'add' ? engine.addObstacle(body.cell) : engine.removeObstacle(body.cell);
    if (!result.ok) {
      return fail(res, 400, 'INVALID_CELL', '格子非法：需在界内、可走、非站台、非小车当前位置');
    }
    return ok(res, { obstacles: result.obstacles });
  });

  // ---------- 12. 切换算法 ----------
  app.post('/api/config', (req, res) => {
    const body = req.body ?? {};
    const result = engine.setAlgorithm(body.algorithm);
    if (!result.ok) return fail(res, 400, 'INVALID_ALGORITHM', 'algorithm 只能是 bfs 或 astar');
    return ok(res, { algorithm: result.algorithm });
  });

  // ---------- 13. 重置内存态（不清历史库） ----------
  app.post('/api/reset', (req, res) => {
    engine.reset();
    return ok(res);
  });

  // ---------- 14. 历史总览 ----------
  app.get('/api/history', (req, res) => {
    try {
      const stats = getStats(db, config.kStepMs);
      const records = listRecords(db, { limit: config.kHistoryLimit });
      const runs = listRuns(db, 10);
      return ok(res, { stats, records, runs });
    } catch (err) {
      console.error('[history]', err && err.message);
      return fail(res, 500, 'DB_ERROR', '读取历史记录失败');
    }
  });

  // ---------- 15. 历史执行记录（分页 / 过滤） ----------
  app.get('/api/history/records', (req, res) => {
    const q = req.query;
    let limit = config.kHistoryLimit;
    if (q.limit !== undefined) {
      const parsed = parseUint(q.limit);
      if (parsed === null || parsed < 1 || parsed > config.kHistoryMax) {
        return fail(res, 400, 'INVALID_QUERY', `limit 需为 1~${config.kHistoryMax} 的整数`);
      }
      limit = parsed;
    }
    let offset = 0;
    if (q.offset !== undefined) {
      const parsed = parseUint(q.offset);
      if (parsed === null) return fail(res, 400, 'INVALID_QUERY', 'offset 需为 ≥0 的整数');
      offset = parsed;
    }
    let status;
    if (q.status !== undefined && q.status !== '') {
      if (typeof q.status !== 'string' || !kRecordStatuses.includes(q.status)) {
        return fail(res, 400, 'INVALID_QUERY', 'status 只能是 DONE / FAILED / ABORTED');
      }
      status = q.status;
    }
    let taskId;
    if (q.taskId !== undefined && q.taskId !== '') {
      if (typeof q.taskId !== 'string' || q.taskId.length > 100) {
        return fail(res, 400, 'INVALID_QUERY', 'taskId 需为不超过 100 字符的字符串');
      }
      taskId = q.taskId;
    }

    try {
      const total = countRecords(db, { status, taskId });
      const records = listRecords(db, { limit, offset, status, taskId });
      return ok(res, { total, limit, offset, records });
    } catch (err) {
      console.error('[history/records]', err && err.message);
      return fail(res, 500, 'DB_ERROR', '读取历史记录失败');
    }
  });

  // ---------- 16. 历史事件 ----------
  app.get('/api/history/events', (req, res) => {
    const q = req.query;
    let limit = 50;
    if (q.limit !== undefined) {
      const parsed = parseUint(q.limit);
      if (parsed === null || parsed < 1 || parsed > config.kHistoryMax) {
        return fail(res, 400, 'INVALID_QUERY', `limit 需为 1~${config.kHistoryMax} 的整数`);
      }
      limit = parsed;
    }
    let runId;
    if (q.runId !== undefined && q.runId !== '') {
      const parsed = parseUint(q.runId);
      if (parsed === null || parsed < 1) return fail(res, 400, 'INVALID_QUERY', 'runId 需为正整数');
      runId = parsed;
    }
    try {
      const events = listEvents(db, { limit, runId });
      return ok(res, { events });
    } catch (err) {
      console.error('[history/events]', err && err.message);
      return fail(res, 500, 'DB_ERROR', '读取历史事件失败');
    }
  });

  // ---------- 17. 清空历史（必须带 confirm:true） ----------
  app.post('/api/history/clear', (req, res) => {
    if (!req.body || req.body.confirm !== true) {
      return fail(res, 400, 'CONFIRM_REQUIRED', '需要 {confirm:true} 才会清空历史');
    }
    try {
      const cleared = clearHistory(db);
      return ok(res, { cleared });
    } catch (err) {
      console.error('[history/clear]', err && err.message);
      return fail(res, 500, 'DB_ERROR', '清空历史失败');
    }
  });

  // 未匹配的 /api/* → 404 JSON
  app.use('/api', (req, res) => fail(res, 404, 'NOT_FOUND', '接口不存在'));

  // 统一错误处理：JSON 解析失败 → 400 INVALID_BODY；其他 → 500
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
      return fail(res, 400, 'INVALID_BODY', '请求体不是合法 JSON');
    }
    console.error('[server]', err);
    return fail(res, 500, 'INTERNAL_ERROR', '服务器内部错误');
  });

  // tick 定时器：只在运行中推进；unref 避免测试进程被挂住
  const timer = setInterval(() => {
    if (engine.isRunning()) engine.tick();
  }, config.kStepMs);
  if (typeof timer.unref === 'function') timer.unref();

  let closed = false;
  app.locals.timer = timer;
  /** 关闭：先停表（清定时器 + 中止运行中的批次）再关库；可重复调用 */
  app.locals.close = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    if (engine.isRunning()) engine.stop('ABORTED');
    closeDb(db);
  };

  return app;
}

// 只有直接 `node src/server.js` / `npm start` 时才监听端口；被 import 时不启动
const isMain = typeof process.argv[1] === 'string' && import.meta.filename === path.resolve(process.argv[1]);

if (isMain) {
  let app;
  try {
    app = createApp({});
  } catch (err) {
    console.error(`[warehouse-sim] 启动失败（数据库无法打开）：${err && err.message}`);
    process.exit(1);
  }

  const server = app.listen(CONFIG.kPort, () => {
    console.log(`[warehouse-sim v${pkg.version}] 已启动: http://localhost:${CONFIG.kPort}/  （健康检查 /health）`);
  });

  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    console.log(`\n[warehouse-sim] 收到 ${signal}，正在关闭…`);
    app.locals.close();
    server.close(() => process.exit(0));
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
