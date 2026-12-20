// src/server.js — HTTP 接口层（Express 5）
// 提交05 最小骨架：只提供 GET /health；其余 17 条路由在 C 段（接入 SimEngine）逐个补上。
import express from 'express';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from './core/constants.js';

const kHere = path.dirname(fileURLToPath(import.meta.url));
const kPublicDir = path.join(kHere, 'public');
const pkg = JSON.parse(readFileSync(path.join(kHere, '..', 'package.json'), 'utf8'));

/**
 * 组装 Express 应用（不监听端口，便于测试直接 import）。
 * @returns {import('express').Express}
 */
export function createApp() {
  const app = express();

  app.use(express.json());
  app.use(express.static(kPublicDir));

  app.get('/health', (req, res) => {
    res.json({ ok: true, name: pkg.name, version: pkg.version });
  });

  return app;
}

// 只有直接 `node src/server.js` / `npm start` 时才监听端口；被 import 时不启动
const isMain = typeof process.argv[1] === 'string' && import.meta.filename === path.resolve(process.argv[1]);

if (isMain) {
  const app = createApp();
  app.listen(CONFIG.kPort, () => {
    console.log(`[warehouse-sim v${pkg.version}] 已启动: http://localhost:${CONFIG.kPort}/health`);
  });
}
