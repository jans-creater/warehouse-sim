-- src/db/schema.sql — 智慧仓储仿真 SQLite 结构（版本 1）
-- 口径 5：SQLite 单文件 + Node 内置 node:sqlite；台账落库、运行态不落库。
-- 幂等：全部使用 IF NOT EXISTS，重复执行不报错、不重复建表。
-- 调用方：src/db/database.js 的 openDb() 在每次打开连接后执行本文件。

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS runs (            -- 运行批次：每次 /api/run 或 /api/auto 成功启动一行
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mode TEXT NOT NULL CHECK (mode IN ('manual','auto')),
  algorithm TEXT NOT NULL CHECK (algorithm IN ('bfs','astar')),
  rounds_planned INTEGER NOT NULL DEFAULT 1,
  rounds_done INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,                  -- UTC ISO 字符串
  ended_at TEXT,
  stop_reason TEXT,                          -- QUEUE_EMPTY | ROUNDS_DONE | ABORTED
  completed_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  aborted_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tasks (           -- 受理任务台账：每次入队（含每轮重装）一行
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER REFERENCES runs(id) ON DELETE CASCADE,   -- 入队时无打开批次则 NULL
  round INTEGER NOT NULL DEFAULT 1,
  task_id TEXT NOT NULL,
  from_r INTEGER NOT NULL, from_c INTEGER NOT NULL,
  to_r INTEGER NOT NULL, to_c INTEGER NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('high','normal','low')),
  status TEXT NOT NULL DEFAULT 'QUEUED'
    CHECK (status IN ('QUEUED','RUNNING','DONE','FAILED','ABORTED')),
  created_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS task_records (    -- 终态记录：每个终态任务恰好一行（对应 TaskRecord）
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER REFERENCES runs(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('DONE','FAILED','ABORTED')),
  ticks INTEGER NOT NULL,
  path_points INTEGER NOT NULL,
  wait_ticks INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  algorithm TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (          -- 事件日志：引擎每条事件追加一行
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER REFERENCES runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  tick INTEGER NOT NULL,
  type TEXT NOT NULL,
  task_id TEXT,
  message TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_records_created ON task_records(created_at);
CREATE INDEX IF NOT EXISTS idx_records_status  ON task_records(status);
CREATE INDEX IF NOT EXISTS idx_events_run_seq  ON events(run_id, seq);
CREATE INDEX IF NOT EXISTS idx_tasks_run       ON tasks(run_id, status);

PRAGMA user_version = 1;                     -- 表结构版本；以后改表先读它
