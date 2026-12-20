// src/core/constants.js — 配置加载（Calibration）的唯一出口
// 读文件的实现在 src/config.js（core 内保持纯逻辑，满足口径 4 的自查判据）；
// 本文件把配置加载一次并冻结导出，同时转出 loadConfig 供测试/脚本传自定义路径。
// 其他文件不得再散写同一常量数字，一律从 CONFIG 取。
import { loadConfig } from '../config.js';

export { loadConfig };

export const CONFIG = Object.freeze(loadConfig());
