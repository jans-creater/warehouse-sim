# warehouse-sim · 智慧仓储任务调度与路径规划

> 《项目生产实训1》题目一（B 级综合案例）· **个人独立完成（1 人组）**
> 学生：李俊豪（202410089111）· 周期：2026-12-14 ~ 2026-12-31

一个"能接任务、能规划路径、能按状态执行、能显示进度、能查历史台账"的仓储调度仿真系统：
**任务队列 → 栅格地图路径规划（BFS / A*）→ 状态机执行（停靠 / 避让 / 重规划）→ 网页看板 + SQLite 历史台账**。

- 技术栈：Node.js 22（ESM）+ Express 5 + 原生 HTML/CSS/JS + `node:sqlite`（Node 内置）+ `node:test` + GitHub Actions
- 零构建工具、零前端框架；`npm install` 只装一个包（Express），数据库不新增任何 npm 依赖
- 当前状态：**终版 V1.0.0（2026-12-30，提交11 最终交付候选包）**——核心模块、服务端 17 条路由、看板与 SQLite 历史台账、基准/对比脚本与 **113 例**单测（含 FR-E-02 多站点 16 例）；`FR-B-01~05` 与 `FR-E-01/02/03/05` 全部实现（`FR-E-04` 明确不做）；功能与 12/28 重新冻结的 `v1.0.0-rc.2` 一致（含看板交互补丁 PR #74/#75/#76：「载入多站点」按钮可再点取消、点地图通道空格加/删动态障碍、快照 `currentTask` 与按当前任务画起终点/途经站编号、工具栏分组），互测未触发代码整改；**连续 3 次回归全部通过**（单测 113/113、隔离实例 52/52、看板交互 4/4、真实服务 10 条 DONE、基准/对比各 3 次结论不变）；提交05~12 文档包已成稿，终版标签 `v1.0.0` 打于提交11 合并后的 `main`（`v1.0.0-rc.1`、`v1.0.0-rc.2` 保留不移动）

## 目录

- [功能范围与完成状态](#功能范围与完成状态)
- [快速开始](#快速开始)
- [复现步骤（验收演示）](#复现步骤验收演示)
- [技术栈与选型理由](#技术栈与选型理由)
- [配置常量（十二个）](#配置常量十二个)
- [数据库说明（SQLite 台账）](#数据库说明sqlite-台账)
- [目录结构](#目录结构)
- [接口与看板](#接口与看板)
- [测试与基准](#测试与基准)
- [三周节点与仓库产物](#三周节点与仓库产物)
- [开发规范与流程](#开发规范与流程)
- [文档索引](#文档索引)
- [AI 使用声明](#ai-使用声明)

## 功能范围与完成状态

> 范围：FR-B-01~05 全做；FR-E-01、FR-E-03 保底；FR-E-05 冲刺；**FR-E-02 多站点路线表于 2026-12-28 增补实现（PR #70，随 `v1.0.0-rc.2` 冻结；看板入口与交互见 PR #74/#75/#76）**；仅 FR-E-04 明确不做（Issue #18）。
> 说明：原「不做数据库」的口径在 2026-12-20 按《开发任务清单》修订为 **SQLite 单文件台账**（`node:sqlite` 内置驱动，不新增 npm 依赖），落库范围与不落库边界见 [`docs/design/数据库设计.md`](docs/design/数据库设计.md)。

### 基础功能（必做，FR-B）

| 编号 | 功能 | 负责模块 | 计划完成 | 当前状态（2026-12-20） |
|---|---|---|---|---|
| FR-B-01 | 任务录入与队列管理（≥10 条批量录入、优先级、去重、空/满边界） | `taskQueue.js` | 12/19 | ✅ 已实现 + 13 例单测 + `POST /api/tasks` |
| FR-B-02 | 地图建模与路径规划（12×10 栅格、不穿障、无解返回原因） | `map.js`、`router.js` | 12/19 | ✅ 已实现 + 19 例单测（含 A* 3 例）+ `GET /api/state` 地图 |
| FR-B-03 | 任务执行与状态流转（待命→规划→执行→避让→完成，异常回待命并记原因） | `carrier.js`、`scheduler.js`、`simEngine.js` | 12/20 | ✅ 已实现 + 19 例单测 + 中断/避让/重规划 |
| FR-B-04 | 状态看板实时显示（第 1 行任务+状态，第 2 行进度+累计完成） | `server.js`、`public/` | 12/22 | ✅ 已实现（提前）：500 ms 轮询 `/api/state`，页面文案由快照字段直接拼出 |
| FR-B-05 | 基准测定与参数固化（单步耗时、栅格尺度、巡航速度写进配置常量并说明） | `config/default.json`、`scripts/measure-baseline.js` | 12/20 | ✅ 已实现：十二常量 + 基准脚本（含落库开销）+ 原始记录 |

### 扩展功能（选做，FR-E）

| 编号 | 功能 | 定位 | 计划完成 | 当前状态（2026-12-28） |
|---|---|---|---|---|
| FR-E-01 | 定时自动调度 `AutoDispatch(rounds)`：一键启动、跑完 N 轮自动停、可强制中止 | **保底** | 12/25 | ✅ 已实现（提前）：`POST /api/auto` + 看板「轮数 + 执行」+ 中途可停 |
| FR-E-03 | 调度统计：总任务数、总耗时、平均、最长、最短每趟耗时 | **保底** | 12/25 | ✅ 已实现（提前）：`stats.js` 接入看板会话统计卡 + 历史累计卡 |
| FR-E-05 | 动态重规划 + 双算法对比（BFS / A* 可切换，同图同任务集量化对比） | **冲刺** | 12/26 | ✅ 已实现（提前）：动态障碍 → 避让 → 重规划；`compare-algorithms.js` + 对比记录 |
| FR-E-02 | 多站点路线表（可选 `stops` 1~4 个有序途经站） | **增补**（12/28） | 12/28 | ✅ 已实现（PR #70）：分段规划拼接、到站停靠 `kDwellTicks`、避让后按剩余站点重规划、事件 `STOP_ARRIVED` / `STOP_DEPARTED`、快照 `stops` 进度；`npm run demo:multistop` + 16 例单测 + 4 条接口回归 |
| FR-E-04 | 多执行单元并发与冲突避让 | 本轮不做 | — | —（Issue #18，写进总结报告「不足与展望」） |

> 代码与测试在 12/19~20 周末提前完成，**提交节点仍按三周排期走**：12/21 交 05，12/22 起依次交 06~12（文档、截图/录屏、互测、总结报告与答辩按排期推进）。

## 快速开始

环境要求：**Node.js ≥ 22.5**（`node:sqlite` 需要；本机实测 Node v22.23.4、npm 10.9.9、Windows 11 x64）。

```bash
npm install        # 安装依赖（仅 express 5.3.0）
npm test           # 运行全部单元测试（node --test，当前 113 例）
npm start          # 启动服务，浏览器打开 http://localhost:3000
npm run sim        # 基准测定：5 轮 × 1000 次 plan()/tick() + 落库开销，输出 Markdown
npm run compare    # 双算法对比：默认地图 × 50 任务 × BFS/A* 各 3 次
npm run demo:multistop   # FR-E-02 多站点路线演示（3 条含途经站示例任务；可加 --astar / --obstacle=r,c）
```

首次运行说明：

- 首次 `npm start` 会自动创建 `data/runtime/warehouse.db`（目录不存在时自动建目录），并执行 `src/db/schema.sql` 建 4 张表 + 4 个索引（幂等，重复启动不报错）。
- 终端会先打印一行 `ExperimentalWarning: SQLite is an experimental feature and might change at any time`——这是 Node 22 对内置 `node:sqlite` 的提示，**属正常现象，不影响功能**；如需隐藏可用 `node --disable-warning=ExperimentalWarning src/server.js`。
- 首次启动日志（实测）：
  ```text
  (node:62564) ExperimentalWarning: SQLite is an experimental feature and might change at any time
  [warehouse-sim v1.0.0] 已启动: http://localhost:3000/  （健康检查 /health）
  ```
  `curl http://localhost:3000/health` → `{"ok":true,"name":"warehouse-sim","version":"1.0.0","db":"ok"}`。（日志与 `/health` 的版本号随 `package.json` 变化：12/21 工程基线时为 `v0.1.0`，终版为 `v1.0.0`；示例文本已按终版更新。）
- `Ctrl+C` 会优雅关闭（清定时器、中止运行中的批次并收尾 `runs` 行、关库）；`data/runtime/` 已被 `.gitignore` 忽略，库文件不入仓库。
- 完整首次运行记录（命令、输出、commit）见 [`docs/submissions/05-工程基线包/05-工程基线包.md`](docs/submissions/05-工程基线包/05-工程基线包.md)。

## 复现步骤（验收演示）

> 终版实测环境（提交11，连续 3 次回归）：Windows 11 x64、Node `v22.23.4`、npm `10.9.9`、Chrome `159.0.8154.113`；终版 `v1.0.0` 的代码与 `v1.0.0-rc.2`（`de44f41`）一致，仅版本号与 README 版本示例更新（见 [`docs/submissions/11-最终交付候选包/连续3次回归记录.md`](docs/submissions/11-最终交付候选包/连续3次回归记录.md)）。提交07 的历史截图与自测数据取自 `v0.1.0`（`4fa6ab1`），完整说明见 [`docs/submissions/07-可运行原型包/07-可运行原型包.md`](docs/submissions/07-可运行原型包/07-可运行原型包.md) §7；提交09 测试材料见 [`docs/submissions/09-测试与优化包/09-测试与优化包.md`](docs/submissions/09-测试与优化包/09-测试与优化包.md)。

### 从零启动（约 1 分钟）

1. 安装 Node.js ≥ 22.5；`git clone https://github.com/jans-creater/warehouse-sim.git && cd warehouse-sim`（或 `git checkout v1.0.0`）。
2. `npm install` → 约 10 s，仅安装 `express@5.3.0`。
3. `npm test` → 预期 `tests 113 / pass 113 / fail 0`（约 1~5 s，随机器波动）。
4. `npm start` → 终端出现 `ExperimentalWarning`（属正常提示）+ `[warehouse-sim v1.0.0] 已启动: http://localhost:3000/`；浏览器打开 <http://localhost:3000/>；`curl http://localhost:3000/health` 返回 `{"ok":true,"name":"warehouse-sim","version":"1.0.0","db":"ok"}`。
5. 需要清空历史时：点看板「清空历史」→ 原生 `confirm` → 确定；或 `curl -X POST http://localhost:3000/api/history/clear -H "Content-Type: application/json" -d '{"confirm":true}'`。

### 看板演示（验收路径）

| # | 操作 | 预期（2026-12-23 实测） |
|---:|---|---|
| 1 | 点「↧ 载入示例」 | 新增 10 条、重复 2 条；队列 `10/50`，顺序 T-001、T-003、T-010（高）→ T-002、T-006、T-008、T-011（中）→ T-004、T-007、T-009（低）；状态「待命」 |
| 2 | 点「▶ 开始」 | 顶部两行变为「当前任务：T-001 ｜ 状态：执行中」「进度：x/12 个路径点 ｜ 累计完成：0」；地图小车沿蓝色虚线路径移动 |
| 3 | 等待约 2 分 47 秒（167 s） | 自动停：状态「待命」、累计完成 10；总任务 10 / 总耗时 157.0 s / 平均 15.7 s / 最长 24.0 s / 最短 10.0 s / 上次停止「队列空」；历史台账 10 条 DONE、最近批次 `#1 bfs 1/1 队列空 10` |
| 4 | 刷新页面；`Ctrl+C` 后重新 `npm start` | 重启后运行态归零（待命、队列空、会话统计 0）；历史台账累计仍为 10 条、总耗时 157.0 s（`GET /api/history` 同样返回 10 条 DONE） |
| 5 | 「↺ 重置」→ 轮数填 `1` → 点「执行」 | 自动跑 1 轮后自动停（`ROUNDS_DONE`，10 条完成，约 2 分 47 秒）；填 `3` 可跑 3 轮（30 条记录）；运行中点「停止」可中止 |
| 6 | 载入示例 → 「▶ 开始」→ 执行中点「⚠ 中断」 | 回「待命」；`/api/state` 的 `lastError` 为 `{taskId, code:"INTERRUPTED", reason:"MANUAL"}`；历史新增 1 条「中断」记录；任务不自动重试 |
| 7 | **动态障碍（看板点击）**：运行中直接点地图上通道空格（再点一次移除）；或接口 `curl -X POST http://localhost:3000/api/obstacles -H "Content-Type: application/json" -d '{"op":"add","cell":{"r":0,"c":3}}'` | 下一格被占 → 状态进入 `AVOIDING`（避让）→ 下一 tick `REPLANNED` 重规划绕行 → 回 `EXECUTING` 完成（`/api/history/events` 可查 `YIELD_START/REPLANNED/YIELD_END`）；自测中 `(0,2)` 加 `(0,3)` 后绕行 20 点/19 步，T-001 共 27 tick 完成；货架 / 起终点 / 小车所在格点击会被拒绝并在消息栏提示 |
| 8 | 点导航栏「算法」按钮（BFS ⇄ A*）或 `POST /api/config {"algorithm":"astar"}` | 规划事件标注 `astar`；T-001 仍 12 点/11 步；`npm run compare` 复现路径总长均 417、`explored` BFS 39.66 vs A* 10.26（少 74.1%） |
| 9 | 「清空历史」→ confirm 确定 | 历史台账归零；点取消不发请求；缺 `confirm:true` 返回 `400 CONFIRM_REQUIRED` |
| 10 | 终端 `npm run sim` / `npm run compare` | 输出基准 5 轮表与双算法对比表（原始记录在 `docs/benchmark/`；12/28 复跑 3 次见 [`docs/benchmark/基准与对比复跑记录-20261228.md`](docs/benchmark/基准与对比复跑记录-20261228.md)） |
| 11 | 终端 `npm run demo:multistop`（可加 `--astar` 或 `--obstacle=4,0`） | 3 条多站点示例按 `from → 途经站 → to` 依次到达，每站停靠 2 tick：M-001 46 tick / 39 点（2 站）、M-002 42 tick / 33 点（3 站）、M-003 43 tick / 32 点（4 站），合计 134 tick；加 `--obstacle=4,0` 时 tick6 避让 → tick7 重规划 41 步 / 42 点，M-001 54 tick 完成、途经站 2/2，合计 142 tick |
| 12 | **点「↧ 载入多站点」**（看板）→ 「▶ 开始」 | 受理 3 条（M-001 / M-002 / M-003，0 重复 0 拒绝），按钮变蓝底并显示「多站点 ×3」，队列带「经 (9,0)→(0,11)」等途经站标记；**再点一次按钮即取消载入**（移除未派发的多站点任务，队列与徽标恢复）；顶部状态行追加「途经站：已到/总数」；到站停 2 tick（事件 `STOP_ARRIVED` / `STOP_DEPARTED`），3 条合计 134 tick；运行中再点地图通道空格放障碍可看到「避让 → 按剩余站点重规划」 |

> 命令说明：Git Bash 可直接执行；PowerShell 5.x 中 `curl` 是 `Invoke-WebRequest` 别名，请改用 `curl.exe`（JSON 用单引号包裹）。动态障碍要求目标格可走、非站台、非小车所在格，否则返回 `400 INVALID_CELL`。
> 自测表（22 条）与 3 张运行截图：[`docs/submissions/07-可运行原型包/自测表.md`](docs/submissions/07-可运行原型包/自测表.md)、[`docs/submissions/07-可运行原型包/evidence/`](docs/submissions/07-可运行原型包/evidence/)。

## 技术栈与选型理由

| 层 | 选择 | 理由 |
|---|---|---|
| 运行时 | Node.js 22，ESM（`"type": "module"`） | 与前端课一致；`import/export` 已用熟；内置 `node:sqlite` 与 `node:test` |
| 后端 | Express 5 | 只需要 REST 接口 + 静态文件托管 |
| 核心逻辑 | 纯 JS 模块（不依赖 Express / 定时器 / 数据库） | 可单测、可复现：`tick()` 手动推进，测试不靠 `sleep`；`core` 不出现 `node:sqlite`/SQL |
| 前端看板 | 原生 HTML + CSS + JS（`fetch` 轮询） | 不学新框架；轮询 500 ms 足够 FR-B-04「一个刷新周期内体现」 |
| 数据 | `config/*.json`、`data/*.json` + SQLite 台账（`node:sqlite`） | 静态配置/地图/示例任务用 JSON；运行台账、历史统计用单文件 SQLite，零新增依赖 |
| 测试 | Node 内置 `node:test` + `node:assert` | 零依赖；`npm test` 即 `node --test "tests/*.test.js"`，113 例 |
| CI | GitHub Actions：`npm test` | 每次 PR 自动跑测试，`test` 绿才允许合并 |

## 配置常量（十二个）

全部可调参数只放在 `config/default.json` 一处，由 `src/config.js` 读取、`src/core/constants.js` 冻结导出为 `CONFIG`；业务代码不散写同一常量数字。

| 常量 | 默认值 | 说明 |
|---|---|---|
| `kPort` | `3000` | HTTP 服务端口 |
| `kCellSize` | `0.6` | 栅格边长（m），通道 1.2 m = 双向 2 格 |
| `kCruiseSpeed` | `0.6` | 巡航速度（m/s），公开资料标定值（非实物实测） |
| `kStepMs` | `1000` | 仿真 1 tick 对应毫秒，由 `kCellSize / kCruiseSpeed × 1000` 推得 |
| `kDwellTicks` | `2` | 到站停靠 tick 数（2 s） |
| `kQueueCapacity` | `50` | 任务队列容量上限 |
| `kRefreshMs` | `500` | 看板轮询间隔（ms） |
| `kPlanner` | `"bfs"` | 默认寻路算法：`bfs` / `astar` |
| `kEventsKeep` | `50` | 快照 `/api/state` 保留的最近事件条数 |
| `kDbPath` | `"data/runtime/warehouse.db"` | SQLite 库文件路径（`":memory:"` 仅测试用） |
| `kHistoryLimit` | `20` | 历史记录列表默认条数 |
| `kHistoryMax` | `200` | 历史接口 `limit` 上限 |

标定依据、停靠精度与任务耗时影响见 [`docs/benchmark/基准测定-原始记录.md`](docs/benchmark/基准测定-原始记录.md) §三。

## 数据库说明（SQLite 台账）

- **库文件**：`data/runtime/warehouse.db`（WAL 模式 + 外键，`PRAGMA user_version = 1`），首次启动自动建目录、建表、建索引；`data/runtime/` 不入库。
- **驱动**：Node 22 内置 `node:sqlite`（`DatabaseSync`），**零新增 npm 依赖**；`src/db/*` 只被 `server.js` 与测试引用，`src/core/*` 不出现 `node:sqlite` / SQL（核心层可脱离数据库单测）。
- **4 张表**：`runs`（运行批次）、`tasks`（受理任务台账）、`task_records`（终态执行记录）、`events`（事件日志），全部值用占位符 `?` 绑定；表结构以 [`src/db/schema.sql`](src/db/schema.sql) 为准，说明见 [`docs/design/数据库设计.md`](docs/design/数据库设计.md)。
- **落库 / 不落库**：落库 = 批次、受理任务、终态记录、事件；不落库 = 当前任务、小车位置、路径、内存队列、障碍、当前 tick。**重启后历史台账与累计统计仍在，运行态归零**（引擎回待命）。
- **清空历史**：`POST /api/history/clear { "confirm": true }`（看板「清空历史」先弹原生 `confirm`，取消不发请求）；缺 `confirm` 返回 `400 CONFIRM_REQUIRED`。
- **重置**：`POST /api/reset` 只清内存态，**不清历史库**。
- **单测用库**：`':memory:'` 或系统临时目录临时文件，不碰真实库。
- **写库失败**：运行中单条写库失败被捕获计数，`GET /health` 的 `db` 变 `"error"`，仿真不被拖死；启动时打不开库则打印原因并非零退出。
- **落库开销**：临时文件库实测单次 `insertEvent` 约 0.41 ms、`insertRecord` 约 0.45 ms，各占 `kStepMs=1000 ms` 的 0.05% 以下（见基准原始记录 §二）。

## 目录结构

```text
warehouse-sim/
├─ README.md / CHANGELOG.md / LICENSE / .gitignore / package.json
├─ .github/                         PR 模板、Issue 模板、CI（npm test）
├─ config/
│  └─ default.json                  十二个可调常量
├─ data/
│  ├─ maps/default.json             12 列 × 10 行栅格地图（可走 72 格）
│  ├─ tasks/sample-tasks.json       12 条示例任务（含 2 条 from→to 重复）
│  ├─ tasks/sample-multistop.json   3 条多站点示例任务（途经 2 / 3 / 4 站，FR-E-02）
│  └─ runtime/                      运行期数据库目录（自动创建，不入库）
├─ src/
│  ├─ config.js                     唯一读配置文件的入口
│  ├─ core/
│  │  ├─ constants.js               冻结导出 CONFIG
│  │  ├─ taskQueue.js               TaskQueue（优先级 / FIFO / 去重提升 / 容量）
│  │  ├─ map.js                     GridMap（校验 / 可走 / 四邻域固定顺序 / 站台）
│  │  ├─ router.js                  Router：BFS（默认）+ A*（可切换），动态障碍
│  │  ├─ carrier.js                 Carrier（路径执行 / 停靠 / 中断）
│  │  ├─ scheduler.js               Scheduler（状态机 / 避让 / 重规划 / 途经站分段与停靠 / 记录）
│  │  ├─ stats.js                   Stats（summary / formatSummary）
│  │  └─ simEngine.js               SimEngine（组合根 / 运行控制 / 自动轮次 / 快照）
│  ├─ db/
│  │  ├─ schema.sql                 4 表 + 4 索引 + PRAGMA
│  │  ├─ database.js                openDb / closeDb
│  │  ├─ repository.js              仓储层查询/写入函数（占位符绑定）
│  │  └─ persister.js               store 适配器（openRun/closeRun/saveTask/saveRecord/saveEvent/health）
│  ├─ server.js                     Express：17 条路由 + 静态托管 + tick 定时器
│  └─ public/                       看板 index.html / app.js（原生 HTML/CSS/JS）
├─ scripts/
│  ├─ measure-baseline.js           基准测定（FR-B-05，含落库开销）
│  ├─ compare-algorithms.js         BFS vs A* 对比（FR-E-05）
│  └─ demo-multistop.js             多站点路线离线演示（FR-E-02）
├─ tests/                           node:test 单测（12 个文件，113 例）
└─ docs/                            计划、设计、提交包、模板、会议记录、基准原始记录
```

## 接口与看板

- **接口契约**：[`docs/design/接口设计.md`](docs/design/接口设计.md)——17 条路由（健康检查、状态快照、配置、任务、运行/自动/停止/单步/中断、动态障碍、算法切换、重置、历史总览/记录/事件/清空）、StateSnapshot 字段（含 `currentTask {id,from,to,stops}`）、错误码表（含 `INVALID_SAMPLE`）、20 种事件类型（含 FR-E-02 的 `STOP_ARRIVED` / `STOP_DEPARTED`）、看板两行文本格式与状态文案映射；§11 为 12/28 多站点增补（`stops` 字段、快照 `stops` 进度、看板入口）。
- **看板**：`http://localhost:3000/`，每 `kRefreshMs`（500 ms）并行轮询 `/api/state` 与 `/api/history`；显示两行状态（多站点任务追加「途经站：已到/总数」）、地图（路径/当前任务起点与终点/途经站编号/障碍/小车；待命无任务时不画起终点）、当前任务卡、会话统计卡、队列（多站点任务标出途经站）、历史台账（累计卡 + 最近 20 条记录 + 最近 10 个批次）；按钮：载入示例、载入多站点（`POST /api/tasks/load-sample {sample:"multistop"}`，3 条带 2~4 个途经站的示例；队列含多站点任务时按钮高亮并显示「多站点 ×N」徽标，**再点一次即取消载入**，带 `{sample:"multistop", cancel:true}`）、开始/停止、单步、中断、重置、执行轮数、路径算法（BFS ⇄ A*）、清空历史（原生 `confirm`）；**运行中点击地图通道空格可加 / 删动态障碍**（再点一次移除）。请求失败保留上次数据并提示「数据过期」，业务拒绝显示服务端 `message`。
- **动态障碍**：`POST /api/obstacles {op:"add"|"remove", cell:{r,c}}` 立即生效；执行中加障碍 → `AVOIDING` → 重规划绕行 → 完成（现场可演示：看板直接点通道空格，或接口/curl）。

## 测试与基准

- **单元测试**：`npm test` → `node --test "tests/*.test.js"`，共 **113 例**，2026-12-28 晚（rc.2 基线）实测全绿（113/113，约 1 s；原始日志见 [`docs/submissions/09-测试与优化包/evidence/npm-test-rc2-原始日志.txt`](docs/submissions/09-测试与优化包/evidence/npm-test-rc2-原始日志.txt)）：

  | 测试文件 | 例数 | 覆盖 |
  |---|---|---:|
  | `tests/database.test.js` | 7 | schema 幂等、WAL/外键、4 表 4 索引、user_version、`:memory:` 与临时文件库 |
  | `tests/taskQueue.test.js` | 13 | 入队/批量/优先级/FIFO/去重提升/满/空/非法任务/peek |
  | `tests/map.test.js` | 7 | 行列校验、越界、可走/不可走、四邻域顺序、站台 |
  | `tests/router.test.js` | 12 | BFS 最短步数、不穿障、失败码、动态障碍、SAME_POINT |
  | `tests/router-astar.test.js` | 3 | A* 与 BFS 路径长度一致、explored、非法算法码 |
  | `tests/scheduler.test.js` | 10 | 状态机全流程、停靠、中断、避让重规划、连续任务 |
  | `tests/stats.test.js` | 7 | 空集/完成/失败/中断/极值/格式化/非法入参 |
  | `tests/simEngine.test.js` | 9 | 入队/示例/手动与自动运行/停止/中断/障碍/重置/快照 |
  | `tests/db.test.js` | 12 | 仓储层：插入/查询/过滤/分页/统计/清空 |
  | `tests/persist.test.js` | 8 | persister 写入顺序、事件 seq 连续、自动 3 轮任务行、库故障不抛 |
  | `tests/api.test.js` | 9 | 17 条路由主流程、错误码、重启历史仍在、清空需确认、自动 1 轮 |
  | `tests/multistop.test.js` | 16 | FR-E-02：stops 校验/去重键、2~4 站分段与停靠、BFS/A* 一致、避让重规划、失败码、快照/记录 stops 进度、API 受理与拒绝、示例文件 |

- **基准测定**：[`docs/benchmark/基准测定-原始记录.md`](docs/benchmark/基准测定-原始记录.md)（`npm run sim` 原始输出）——单次 `plan()` 约 0.01 ms、单次 `tick()` 约 0.003 ms，远小于 `kStepMs=1000 ms`；落库开销约 0.4~0.5 ms/次。
- **双算法对比**：[`docs/benchmark/双算法对比.md`](docs/benchmark/双算法对比.md)（`npm run compare` 原始输出）——同图 × 50 任务 × 3 次：路径总长一致（417 步）；平均 `explored` BFS 39.66 vs A* 10.26（少 74.1%）；成功率均 100%；`costMs` 在 0.0x ms/任务量级、轮间波动明显（文中已说明代价与适用场景）。
- **12/28 复跑**：[`docs/benchmark/基准与对比复跑记录-20261228.md`](docs/benchmark/基准与对比复跑记录-20261228.md)——白天（`v1.0.0-rc.1`，`254b629`）与晚间（`v1.0.0-rc.2`，`de44f41`）各连跑 3 次，共 12 份原始输出（`复跑-20261228/` 与 `复跑-20261228-rc2/`）。rc.2 基线：`plan()` 0.0095~0.0124 ms、`tick()` 0.0029~0.0040 ms、落库 0.3754~0.4173 ms/次，均远小于 `kStepMs=1000 ms`；对比 3 次路径总长均 417、成功 150/150、`explored` 39.66 vs 10.26（少 74.1%）不变，`costMs` 倍率 0.41× / 0.45× / 0.72× 随宿主负载波动；与白天结论一致。
- **v1.0.0 连续 3 次回归**：[`docs/submissions/11-最终交付候选包/连续3次回归记录.md`](docs/submissions/11-最终交付候选包/连续3次回归记录.md)——终版 `v1.0.0` 同一功能连续执行 3 次：`npm test` 3 次均 113/113、隔离回归 3 次均 52/52、看板交互 3 次均 4/4、真实服务 3 次均 167 tick / 10 条 DONE / 统计 157.0 s、基准与双算法对比各 3 次结论一致；原始输出在 `docs/submissions/11-最终交付候选包/evidence/`。
- **隔离回归与看板交互**：提交09 隔离实例（临时库 + `kStepMs=1000` 手动 `POST /api/step` 推进）**52 条全过**（FR-B 01~05 28 条、FR-E 01/02/03/05 10 条、数据库 13 条、文档一致性 1 条；含 `load-sample` 多站点/取消 2 条与快照 `currentTask` 1 条）+ 无头 Chrome CDP **看板交互 4 条全过**（「载入多站点」按钮三态与徽标、点地图通道加/删障碍与货架/站台拒绝、运行中点击前方格避让→重规划→完成、按当前任务画起终点/途经站编号与工具栏三组同排）；逐条实际结果见 [`docs/submissions/09-测试与优化包/测试用例集.md`](docs/submissions/09-测试与优化包/测试用例集.md)。

## 三周节点与仓库产物

| 节点 | 日期 | 提交材料 | 仓库产物 | 版本标签 |
|---|---|---|---|---|
| 提交01 | 12/14 一（**12/15 补交**） | 项目立项包 | `docs/submissions/01-项目立项包/` | — |
| 提交02 | 12/15 二 | 调研原始材料包 | `docs/submissions/02-调研原始材料包/` | — |
| 提交03 | 12/16 三 | 需求与问题分析包 | `docs/submissions/03-需求与问题分析包/` | — |
| 提交04 | 12/17 四 | 周报1 + 调研设计包 + 答辩 PPT | `docs/submissions/04-周报1与调研设计包/`、`docs/design/` | — |
| 提交05 | 12/21 一 | 工程基线包（环境、依赖、骨架、接口设计、数据库设计初稿、配置说明、README V0.1、首次运行记录） | `docs/submissions/05-工程基线包/`、`src/`、`config/`、`data/`、`tests/`、`scripts/` | `v0.1.0`（12/21 已打） |
| 提交06 | 12/22 二 | 核心模块开发包 | `docs/submissions/06-核心模块开发包/` | — |
| 提交07 | 12/23 三 | 可运行原型包（原型 V0.1） | `docs/submissions/07-可运行原型包/`、截图/录屏 | — |
| 提交08 | 12/24 四 | 周报2 + 中期成果包（原型 V0.2、设计文档 V2、自测报告、完成矩阵、整改清单、最后一周计划、PPT） | `docs/submissions/08-周报2与中期成果包/`、`docs/design/系统设计文档V2.md` | `v0.2.0`（12/23 已打） |
| 提交09 | 12/28 一 | 测试与优化包（候选 V1.0、互测方案、56 条回归 + 113 例单测、基准复跑） | `docs/submissions/09-测试与优化包/`、`docs/benchmark/` | `v1.0.0-rc.2`（12/28 晚重新冻结；`v1.0.0-rc.1` 保留） |
| 提交10 | 12/29 二（12/30 整理入包） | 交叉互测报告包（互测方案、模拟互测记录 3+3 组、缺陷清单与整改回复） | `docs/submissions/10-交叉互测报告包/` | — |
| 提交11 | 12/30 三 | 最终交付候选包（终版 + 连续 3 次回归 + 答辩 PPT 终稿 + 演示脚本） | `docs/submissions/11-最终交付候选包/` | `v1.0.0`（12/30 已打） |
| 提交12 | 12/31 四 | 课程最终成果包（周报3、三份报告定稿、最终设计文档、答辩记录） | `docs/submissions/12-课程最终成果包/` | `v1.0.1`（如整改；无代码整改则终版仍为 `v1.0.0`） |

完整逐日排期见 [`docs/plan/三周排期与提交清单.md`](docs/plan/三周排期与提交清单.md)，提交台账见 [`docs/submissions/README.md`](docs/submissions/README.md)。

## 仓库流程入口

- **Issues**（22 个：提交 12 + 功能 8 + 明确不做 2，分布在 3 个 Milestone）：<https://github.com/jans-creater/warehouse-sim/issues>
- **Pull requests**（全部改动经 PR 合并，`main` 禁止直推）：<https://github.com/jans-creater/warehouse-sim/pulls>
- **Actions**（每个 PR 自动跑 `npm test`）：<https://github.com/jans-creater/warehouse-sim/actions>
- **Tags / Releases**（`v0.1.0` → `v0.2.0` → `v1.0.0-rc.1` → `v1.0.0-rc.2` → `v1.0.0`）：<https://github.com/jans-creater/warehouse-sim/tags>
- 分支命名：`feat/<scope>`、`fix/<scope>`、`docs/<scope>`、`chore/<scope>`；PR 描述写 `Closes #编号`（或 `Refs #编号`），CI `test` 绿后 **Squash merge**（保持线性历史），合并后删分支。

## 开发规范与流程

- **不直接提交 main**：`main` 已开启分支保护——必须走 PR、CI `test` 通过、线性历史，禁止 force push 与删除。
- 分支命名：`feat/fr-b-01-task-queue`、`fix/queue-dedup`、`docs/submission-05`；生命周期尽量短，合并后即删。
- 提交信息：Conventional Commits，`feat(queue): 任务入队去重与容量上限`，一个提交只做一件事。
- 每个功能点对应一个 Issue（含验收标准），PR 描述里写 `Closes #编号`。
- 版本标签：`v0.1.0`（提交05）→ `v0.2.0`（提交08）→ `v1.0.0-rc.1`（提交09 首次冻结，保留）→ `v1.0.0-rc.2`（提交09 重新冻结，含看板交互补丁，保留）→ `v1.0.0`（提交11/12 终版）。
- 详见 [`docs/plan/git工作流.md`](docs/plan/git工作流.md)。

## 文档索引

| 文档 | 说明 |
|---|---|
| [`docs/plan/三周排期与提交清单.md`](docs/plan/三周排期与提交清单.md) | **主计划**：逐日任务、12 个提交节点、验收自查、风险应对 |
| [`docs/plan/技术方案蓝图.md`](docs/plan/技术方案蓝图.md) | 模块划分、数据模型、状态机、接口契约、测试计划、需求对应矩阵 |
| [`docs/plan/开发任务清单.md`](docs/plan/开发任务清单.md) | 看板修复、后端接入与数据库持久化（DB-00~DB-09）逐条清单 |
| [`docs/plan/git工作流.md`](docs/plan/git工作流.md) | 分支 / PR / 提交信息 / 标签 / 事故急救 |
| [`docs/design/接口设计.md`](docs/design/接口设计.md) | **REST API 契约 V1.0**：17 条路由、快照字段、错误码、事件、看板两行文本与状态映射 |
| [`docs/design/数据库设计.md`](docs/design/数据库设计.md) | SQLite 4 表 4 索引、ER、写入时机、约定、保留清理与迁移约定（定稿，随提交08） |
| [`docs/design/系统设计文档V1.md`](docs/design/系统设计文档V1.md) | 系统设计文档 V1 + 4 张设计图（`docs/design/assets/`）；第 1 周设计基线 |
| [`docs/design/系统设计文档V2.md`](docs/design/系统设计文档V2.md) | 系统设计文档 V2（12/24）：按实际实现对齐接口与状态图、五层架构、配置常量、数据库范围变更说明、完成矩阵 |
| [`docs/design/前端看板需求文档.md`](docs/design/前端看板需求文档.md) | 看板需求与验收口径（含历史台账区块） |
| [`docs/benchmark/基准测定-原始记录.md`](docs/benchmark/基准测定-原始记录.md) | FR-B-05 基准实测原始输出（含落库开销、参数标定与差异声明） |
| [`docs/benchmark/双算法对比.md`](docs/benchmark/双算法对比.md) | FR-E-05 BFS vs A* 对比原始输出与代价说明 |
| [`docs/debug-log.md`](docs/debug-log.md) | 调试记录（现象 → 定位 → 根因 → 修法 → 验证） |
| [`docs/AI使用记录.md`](docs/AI使用记录.md) | AI 工具、介入环节、验证方式台账（课程合规要求） |
| [`docs/submissions/README.md`](docs/submissions/README.md) | 12 次提交台账：材料清单、状态、仓库位置 |
| [`docs/submissions/05-工程基线包/`](docs/submissions/05-工程基线包/) | 提交05 成稿：环境记录、依赖与许可、骨架说明、首次运行记录、个人贡献记录 |
| [`docs/submissions/06-核心模块开发包/`](docs/submissions/06-核心模块开发包/) | 提交06 成稿：模块源码与提交记录、功能—模块—接口对应表、单元测试记录、典型调试记录、接口变更说明、AI 使用及验证记录 |
| [`docs/submissions/07-可运行原型包/`](docs/submissions/07-可运行原型包/) | 提交07 成稿：可运行原型 V0.1 说明、基础功能自测表（22 条）、3 张运行截图、测试日志、已知问题、功能完成度统计、更新后的 README 与复现步骤 |
| [`docs/submissions/08-周报2与中期成果包/`](docs/submissions/08-周报2与中期成果包/) | 提交08 成稿：周报2、原型 V0.2 说明、自测报告、功能完成矩阵、提交记录、整改清单、最后一周计划、答辩 PPT（7 页） |
| [`docs/submissions/09-测试与优化包/`](docs/submissions/09-测试与优化包/) | 提交09 成稿（rc.2 重做）：互测方案、测试用例集（隔离 52 条 + 看板交互 4 条 + 真实服务/演示 4 条 + 单测 113 例）、互测检查单、测试环境与数据说明、预期结果、回归自测记录、候选 V1.0 冻结说明、外出互测记录表 3 份、evidence 原始证据 |
| [`docs/submissions/10-交叉互测报告包/`](docs/submissions/10-交叉互测报告包/) | 提交10：交叉互测报告（互测方案、模拟互测 3+3 组记录、缺陷清单与整改回复、个人贡献） |
| [`docs/submissions/11-最终交付候选包/`](docs/submissions/11-最终交付候选包/) | 提交11：终版 v1.0.0 说明、缺陷整改闭环表、连续 3 次回归记录与原始证据、演示脚本、答辩 PPT 终稿、个人贡献 |
| [`docs/submissions/12-课程最终成果包/`](docs/submissions/12-课程最终成果包/) | 提交12：周报3、最终成果索引、个人贡献说明（全周期）、答辩问题及修改记录 |
| [`docs/benchmark/基准与对比复跑记录-20261228.md`](docs/benchmark/基准与对比复跑记录-20261228.md) | 基准测定与双算法对比各 3 次复跑汇总（rc.1 与 rc.2 两次基线共 12 份原始输出、波动解读） |

## AI 使用声明

本项目允许并鼓励使用 AI 工具，但所有 AI 产出的代码与文档须经本人核对、理解、改写并能现场解释。使用情况逐条记录在 [`docs/AI使用记录.md`](docs/AI使用记录.md)，并在《总结报告》"AI 融入与合规"章节汇总。

## License

[MIT](LICENSE)
