# 更新日志

本文件记录每个版本标签对应的主要变更。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循语义化版本 `主版本.次版本.修订号`。

## [1.0.0] - 2026-12-30

> 对应提交11 · 最终交付候选包（**终版**）。功能与 `v1.0.0-rc.2`（`de44f41`）一致：模拟互测（桌面推演，详见提交10）未发现 S1/S2 缺陷；仅按互测建议修正 README 中残留的旧版本示例（文档勘误，DEF-01）并把版本号由 `1.0.0-rc.2` 升为 `1.0.0`。**路由仍为 17 条，核心算法、状态机与看板代码未改**。`v1.0.0-rc.1`、`v1.0.0-rc.2` 标签保留不移动；终版标签 `v1.0.0` 打于提交11 合并后的 `main`。

### Changed
- 版本号 `1.0.0-rc.2` → `1.0.0`（`package.json`、`package-lock.json`、`tests/api.test.js` 的 `/health` 断言；`GET /health.version` 与启动日志同步变为 `1.0.0`）
- README：当前状态与「复现步骤」更新为 `v1.0.0`（`git checkout v1.0.0`、启动日志与 `/health` 示例）；修正「首次启动日志（实测）」中残留的 `v0.1.0` 版本示例（`v0.1.0` 是 12/21 工程基线的版本，终版实际输出为 `v1.0.0`）——对应互测建议 DEF-01

### Added（文档）
- 提交10 · 交叉互测报告包：`docs/submissions/10-交叉互测报告包/`（互测报告、模拟互测 3+3 组记录、交叉互测缺陷清单、确认记录与整改回复、个人贡献）
- 提交11 · 最终交付候选包：`docs/submissions/11-最终交付候选包/`（终版说明、缺陷整改闭环表、连续 3 次回归记录与原始证据、演示脚本、答辩 PPT 终稿、个人贡献）

## [1.0.0-rc.2] - 2026-12-28

> 对应提交09 · 测试与优化包（**重新冻结的互测候选版**）。在 `v1.0.0-rc.1`（`90df35a`）基础上合入 12/28 晚三笔看板交互补丁（PR #74 / #75 / #76）：补齐看板上的多站点入口（可再点取消）与点地图加 / 删动态障碍，修正工具栏排版、多站点激活态与按当前任务绘制起终点；快照新增 `currentTask`、`load-sample` 新增可选 `sample` 参数与错误码 `INVALID_SAMPLE`。**路由仍为 17 条**，核心算法与状态机未改；版本号升为 `1.0.0-rc.2`，提交09 的测试用例、回归证据、真实服务实跑与基准复跑全部按本基线重做。`v1.0.0-rc.1` 标签保留不移动；12/29 交叉互测的候选版以本版本为准。

### Added
- **看板「↧ 载入多站点」按钮**：`POST /api/tasks/load-sample` 新增可选请求体 `{sample:"multistop"}`（缺省仍为 12 条普通示例），载入 `data/tasks/sample-multistop.json` 的 3 条带 2~4 个途经站的示例任务；非法 `sample` 返回 `400 INVALID_SAMPLE`。队列显示「经 (9,0)→(0,11)」等途经站标记，运行后顶部状态行显示「途经站：已到/总数」。
- **看板点地图通道空格加 / 删动态障碍**：页面把点击映射到既有 `POST /api/obstacles {op:"add"|"remove", cell}`（再点一次已放障碍的格子即移除）；货架 / 起终点 / 小车所在格给出提示不发送；运行中在前方加障碍可看到「避让（`AVOIDING`）→ `REPLANNED` 重规划 → 完成」。
- `tests/multistop.test.js` 既有 HTTP 用例补充 `load-sample {sample:"multistop"}` 与非法 `sample` 断言（仍 16 例；全量 `npm test` 113/113 不变）。
- **「载入多站点」可取消（再点一次切换）**：`POST /api/tasks/load-sample {sample:"multistop", cancel:true}` 移除队列中未派发的多站点（带 `stops`）任务并返回 `{canceled:true, removed:[id…], queueSize}`；看板按钮在已载入时再点一次即取消载入，队列清空后按钮恢复普通样式、徽标消失。

### Changed（看板显示）
- **工具栏分组排版**：操作按钮 / 执行轮数 / 路径算法分为三组，组内不拆开、窄屏整组换行（修复「路径算法」标签与 BFS 按钮分处两行）。
- **多站点激活态**：队列含多站点任务（或当前任务带途经站）时「↧ 载入多站点」按钮蓝底高亮（`aria-pressed="true"`），任务队列标题旁显示「多站点 ×N」徽标；全部完成后恢复。
- **地图按当前任务画起终点**：快照新增 `currentTask {id,from,to,stops}`；地图不再把 4 个站台都画成起终点，仅当有当前任务时画 1 个起点、按序编号的途经站与 1 个终点，待命无任务时不画；图例补「途经站」。

## [1.0.0-rc.1] - 2026-12-28

> 对应提交09 · 测试与优化包；候选发布版，供 12/29 交叉互测。功能在 `v0.2.0`（FR-B-01~05 + FR-E-01/03/05）基础上**增补 FR-E-02 多站点路线表**（PR #70），本版本为**候选冻结**：版本号升为 `1.0.0-rc.1`，新增测试与互测材料、基准复跑记录与回归证据。

### Added（功能）
- **FR-E-02 多站点路线表**（PR #70）：任务可选 `stops`（1~4 个有序途经站，校验/去重键含途经站）；`from → stops → to` 逐段规划拼接、到站停靠 `kDwellTicks`、避让时从当前位置按剩余站点重规划；新增事件 `STOP_ARRIVED` / `STOP_DEPARTED`，快照 `stops` 进度与队列/看板途经站显示；`data/tasks/sample-multistop.json`、`scripts/demo-multistop.js`（`npm run demo:multistop`）、`tests/multistop.test.js` 16 例（全量 113/113）

### Changed
- 版本号 `0.2.0` → `1.0.0-rc.1`（`package.json`、`package-lock.json`；`GET /health` 的 `version` 与启动日志同步变为 `1.0.0-rc.1`）
- `tests/api.test.js` 的 `/health` 断言随版本号更新

### Added（文档）
- 提交09 测试与优化包：`docs/submissions/09-测试与优化包/`（互测方案、测试用例集 47 条、互测检查单、测试环境与数据说明、预期结果、回归自测记录、候选 V1.0 冻结说明、外出互测记录表 3 份与证据）。12/28 隔离实例回归 47/47 通过、`npm test` 113/113 通过、真实服务默认配置 167 s 跑完 10 条任务（与 12/23 结果一致）
- 基准与双算法对比各复跑 3 次：`docs/benchmark/基准与对比复跑记录-20261228.md` 与 `docs/benchmark/复跑-20261228/` 原始输出
- 提交08 答辩 PPT 增补第 5 页 BFS / A* 检索过程对比动图（7 页，12/24 答辩问答后按本人要求补充）

## [0.2.0] - 2026-12-24

> 对应提交08 · 周报2 与中期成果包；标签 `v0.2.0`。原型 V0.2：功能与 `v0.1.0` 相同（本版本未新增产品功能），差异是版本号升为 `0.2.0`、设计文档更新到 V2、补充提交06/07 文档包。

### Changed
- 版本号 `0.1.0` → `0.2.0`（`package.json`、`package-lock.json`；`GET /health` 的 `version` 与启动日志同步变为 `0.2.0`）
- `tests/api.test.js` 的 `/health` 断言随版本号更新

### Added（文档）
- 提交06 核心模块开发包：`docs/submissions/06-核心模块开发包/`
- 提交07 可运行原型包：`docs/submissions/07-可运行原型包/`（自测表 22 条、3 张运行截图、测试日志、三次复现与重启核对原始输出）
- README「复现步骤（验收演示）」与预期数值核对表

## [0.1.0] - 2026-12-21

> 对应提交05 · 工程基线包；标签 `v0.1.0` 指向 `4fa6ab1`。

### Added
- 仓库初始化：README、LICENSE（MIT）、.gitignore、.gitattributes
- 项目流程：PR 模板、Issue 模板（缺陷 / 功能点）、CI（`npm test`）
- 计划文档：三周排期与提交清单、git 工作流、技术方案蓝图、开发任务清单、排期看板 HTML
- 提交01：项目立项包（补交稿）
- 提交02：调研原始材料包、参考资料清单（GB/T 7714）
- 文档模板：个人贡献记录、周报、答辩问题与修改记录、自测与回归记录、提交03/04 模板
- AI 使用记录台账
- 工程基线：`package.json`（ESM、`start/test/sim/compare`）、`config/default.json` 十二常量、`data/` 地图与示例任务、`src/config.js` + `src/core/constants.js`
- 核心模块：`taskQueue.js`、`map.js`、`router.js`（BFS + A* + 动态障碍）、`carrier.js`、`scheduler.js`、`stats.js`、`simEngine.js`
- 数据库（SQLite 台账，`node:sqlite` 零新增 npm 依赖）：`src/db/schema.sql`（4 表 4 索引）、`database.js`、`repository.js`、`persister.js`
- 服务端与看板：`src/server.js`（17 条路由 + 静态托管 + tick 定时器 + 优雅关闭）、`src/public/index.html` 与 `app.js`（`/api/state` 轮询 + 历史台账区块 + 清空历史确认）
- 基准与对比脚本：`scripts/measure-baseline.js`（含落库开销）、`scripts/compare-algorithms.js`；原始记录写入 `docs/benchmark/`
- 测试：11 个文件 97 例（`npm test` 全绿）
- 设计文档：`docs/design/接口设计.md`（V1.0）、`docs/design/数据库设计.md`（初稿）、`README.md`（V0.1）
- 提交05 工程基线包：`docs/submissions/05-工程基线包/`（环境记录、依赖与许可、骨架说明、首次运行记录、个人贡献记录）
- 调试记录 3 条：`docs/debug-log.md`

## 版本规划

| 标签 | 日期 | 对应节点 | 含义 |
|---|---|---|---|
| `v0.1.0` | 2026-12-21 | 提交05 | 工程基线：骨架、常量、`npm start` / `npm test` 可运行 |
| `v0.2.0` | 2026-12-24 | 提交08 | 可运行原型：FR-B 全部 + 看板可用 |
| `v1.0.0-rc.1` | 2026-12-28 | 提交09 | 候选版：扩展功能冻结，供互测 |
| `v1.0.0-rc.2` | 2026-12-28 晚 | 提交09 | 重新冻结的互测候选版：在 rc.1 上合入看板交互补丁 PR #74/#75/#76 与版本号 PR #77（`v1.0.0-rc.1` 保留不移动，12/29 互测以此版为准） |
| `v1.0.0` | 2026-12-30 | 提交11 | 终版：互测无 S1/S2 缺陷（仅文档勘误），连续 3 次回归通过（标签打于提交11 合并后的 `main`） |
| `v1.0.1` | 2026-12-31 前 | 提交12 | 答辩后整改归档（如有代码改动才打；本次无代码整改，终版保持 `v1.0.0`） |
