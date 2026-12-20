// src/db/database.js — SQLite 连接层（DB-02）
// 职责：打开数据库（自动建目录）→ 执行 schema（建表/索引/PRAGMA）→ 返回句柄；关闭句柄。
// 驱动用 Node 22 内置 node:sqlite（DatabaseSync），零新增 npm 依赖；启动时会有一行 ExperimentalWarning，属正常。
// 只被 server.js 与测试引用；src/core/* 不 import 本文件（口径 4 / DB-05）。
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const kHere = path.dirname(fileURLToPath(import.meta.url));
const kSchemaPath = path.join(kHere, 'schema.sql');

/**
 * 读 schema.sql 原文（测试里验证「重复执行不报错」时也用它）。
 * @returns {string}
 */
export function readSchemaSql() {
  return readFileSync(kSchemaPath, 'utf8');
}

/**
 * 打开数据库并确保表结构就绪。
 * - dbPath 为 ':memory:'：内存库，单测用，不落盘
 * - 其他路径：自动创建父目录（含多层不存在的情况），建 WAL 与表；库文件不入库（data/runtime/ 已被忽略）
 * 失败直接抛出（启动期错误，由调用方决定退出）；不在这里吞异常。
 * @param {string} dbPath
 * @returns {DatabaseSync}
 */
export function openDb(dbPath) {
  if (typeof dbPath !== 'string' || dbPath.trim() === '') {
    throw new TypeError('openDb(dbPath): dbPath 必须是非空字符串（文件路径或 \':memory:\'）');
  }

  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  try {
    db.exec(readSchemaSql());
  } catch (err) {
    // schema 执行失败不要把半成品连接泄漏出去
    db.close();
    throw err;
  }
  return db;
}

/**
 * 关闭连接。传入 null/undefined 时安静返回；重复关闭由调用方保证只调一次。
 * @param {DatabaseSync | null | undefined} db
 */
export function closeDb(db) {
  if (db) db.close();
}
