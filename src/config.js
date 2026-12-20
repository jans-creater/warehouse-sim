// src/config.js — 配置读取（唯一接触文件系统的配置入口）
// 口径 4：src/core/* 是纯逻辑，不出现 fs / sqlite / SQL；读 config/default.json 的动作放在 core 之外，
// src/core/constants.js 只负责把加载结果冻结导出并转出 loadConfig，接口与蓝图 §5.1 一致。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const kHere = path.dirname(fileURLToPath(import.meta.url));
const kDefaultConfigPath = path.resolve(kHere, '../config/default.json');

/**
 * 读配置文件并返回常量对象（未冻结的副本）。
 * 默认读 config/default.json；测试可传入自定义路径。
 * 配置缺失或不是合法 JSON 属于启动期错误，直接抛出，让问题在启动时暴露。
 * @param {string} [configPath]
 * @returns {object}
 */
export function loadConfig(configPath = kDefaultConfigPath) {
  const file = path.resolve(configPath);

  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`读取配置失败: ${file} (${err.code})`);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`配置不是合法 JSON: ${file} (${err.message})`);
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`配置根节点应为对象: ${file}`);
  }

  return parsed;
}
