# warehouse-sim · 智慧仓储任务调度与路径规划

> 《项目生产实训1》题目一（B 级综合案例）· **个人独立完成（1 人组）**
> 学生：李俊豪（202410089111）· 周期：2026-12-14 ~ 2026-12-31

一个"能接任务、能规划路径、能按状态执行、能显示进度"的仓储调度仿真系统：
**任务队列 → 栅格地图路径规划 → 状态机执行 → 网页看板**。

- 技术栈：Node.js 22（ESM）+ Express 5 + 原生 HTML/CSS/JS + JSON 文件 + `node:test` + GitHub Actions
- 选型原则：**只用已经学过的内容**（HTML/CSS/JS、fetch/async、Node/npm、Express GET/POST、JSON 接口、Git 分支），不引入数据库、不引入前端框架、零构建工具，一条 `npm start` 能跑
- 当前阶段：**第 1 周「需求调研与方案设计」**（仓库里暂时只有文档与流程配置，源码从 12/18 工程基线开始）

## 目录

- [功能范围](#功能范围)
- [三周节点与仓库产物](#三周节点与仓库产物)
- [技术栈与选型理由](#技术栈与选型理由)
- [快速开始（12/18 后补全）](#快速开始12-18-后补全)
- [目录结构（规划）](#目录结构规划)
- [开发规范与流程](#开发规范与流程)
- [文档索引](#文档索引)
- [AI 使用声明](#ai-使用声明)

## 功能范围

### 基础功能（必做，FR-B）

| 编号 | 功能 | 负责模块 | 计划完成 | 当前状态 |
|---|---|---|---|---|
| FR-B-01 | 任务录入与队列管理（≥10 条批量录入、优先级、去重、空/满边界） | TaskQueue | 12/19 | 未开始 |
| FR-B-02 | 地图建模与路径规划（≥8×8 栅格、不穿障、无解返回原因） | GridMap / Router | 12/19 | 未开始 |
| FR-B-03 | 任务执行与状态流转（待命→规划→执行→避让→完成，异常回待命并记原因） | Scheduler / Carrier / SimEngine | 12/20 | 未开始 |
| FR-B-04 | 状态看板实时显示（第 1 行任务+状态，第 2 行进度+累计完成） | server + public 页面 | 12/22 | 未开始 |
| FR-B-05 | 基准测定与参数固化（单步耗时、栅格尺度、巡航速度写进配置常量并说明） | Calibration / scripts | 12/20 | 未开始 |

### 扩展功能（选做，FR-E）

| 编号 | 功能 | 定位 | 计划完成 | 当前状态 |
|---|---|---|---|---|
| FR-E-01 | 定时自动调度 `AutoDispatch(rounds)`：一键启动、跑完 N 轮自动停、可强制中止 | **保底** | 12/25 | 未开始 |
| FR-E-03 | 调度统计：总任务数、总耗时、平均、最长、最短每趟耗时 | **保底** | 12/25 | 未开始 |
| FR-E-05 | 动态重规划 + 双算法对比（BFS / A* 可切换，同图同任务集量化对比） | **冲刺**（有余力才做） | 12/26 | 未开始 |
| FR-E-02 | 多站点路线表 | 本轮不做 | — | — |
| FR-E-04 | 多执行单元并发与冲突避让 | 本轮不做 | — | — |

> 范围锁定原因：题目一为 B 级（建议 3~4 人），本项目为 1 人组且工作日每天只有 2~3 小时。**先保 FR-B 5/5 全过 + 2 项扩展保底**，冲刺项在 12/27 晚做取舍；不做的项写进《总结报告》"不足与展望"，不硬撑。

## 三周节点与仓库产物

| 节点 | 日期 | 提交材料 | 仓库产物 | 版本标签 |
|---|---|---|---|---|
| 提交01 | 12/14 一（**12/15 补交**） | 项目立项包 | `docs/submissions/01-项目立项包/` | — |
| 提交02 | 12/15 二 | 调研原始材料包 | `docs/submissions/02-调研原始材料包/` | — |
| 提交03 | 12/16 三 | 需求与问题分析包 | `docs/submissions/03-需求与问题分析包/` | — |
| 提交04 | 12/17 四 | 周报1 + 调研设计包 + 答辩 PPT | `docs/submissions/04-周报1与调研设计包/`、`docs/design/` | — |
| 提交05 | 12/21 一 | 工程基线包 | `src/`、`config/`、`tests/`、`README` | `v0.1.0` |
| 提交06 | 12/22 二 | 核心模块开发包 | `docs/submissions/06-核心模块开发包/` | — |
| 提交07 | 12/23 三 | 可运行原型包（原型 V0.1） | `docs/submissions/07-可运行原型包/`、截图/录屏 | — |
| 提交08 | 12/24 四 | 周报2 + 中期成果包（原型 V0.2） | `docs/submissions/08-周报2与中期成果包/` | `v0.2.0` |
| 提交09 | 12/28 一 | 测试与优化包（候选 V1.0） | `docs/submissions/09-测试与优化包/`、`docs/benchmark/` | `v1.0.0-rc.1` |
| 提交10 | 12/29 二 | 交叉互测报告包 | `docs/submissions/10-交叉互测报告包/` | — |
| 提交11 | 12/30 三 | 最终交付候选包 | `docs/submissions/11-最终交付候选包/` | `v1.0.0` |
| 提交12 | 12/31 四 | 课程最终成果包（终期答辩） | `docs/submissions/12-课程最终成果包/` | `v1.0.1`（如整改） |

完整逐日排期见 [`docs/plan/三周排期与提交清单.md`](docs/plan/三周排期与提交清单.md)，提交台账见 [`docs/submissions/README.md`](docs/submissions/README.md)。

## 仓库流程入口

- **Issues**（已预建 22 个：提交 12 个 + 功能 8 个 + 明确不做 2 个，分布在 3 个 Milestone）：<https://github.com/jans-creater/warehouse-sim/issues>
- **Pull requests**（全部改动经 PR 合并，`main` 禁止直推）：<https://github.com/jans-creater/warehouse-sim/pulls>
- **Actions**（每个 PR 自动跑 `npm test`）：<https://github.com/jans-creater/warehouse-sim/actions>
- **Tags / Releases**（`v0.1.0` → `v0.2.0` → `v1.0.0-rc.1` → `v1.0.0` → `v1.0.1`）：<https://github.com/jans-creater/warehouse-sim/tags>
- 分支命名：`feat/<scope>`、`fix/<scope>`、`docs/<scope>`、`chore/<scope>`；PR 描述写 `Closes #编号`，合并方式统一 **Rebase and merge**。

## 技术栈与选型理由

| 层 | 选择 | 理由 | 对应已学内容 |
|---|---|---|---|
| 运行时 | Node.js 22，ESM（`"type": "module"`） | 与前端课 lesson-12~14 一致；`import/export` 已用熟 | lesson-12 |
| 后端 | Express 5 | 只需要 REST 接口 + 静态文件托管 | lesson-13、14 |
| 核心逻辑 | 纯 JS 模块（不依赖 Express / 定时器） | 可单测、可复现：`tick()` 手动推进，测试不靠 `sleep` | lesson-06、lesson-12 |
| 前端看板 | 原生 HTML + CSS + JS（`fetch` 轮询） | 不学新框架；轮询 500ms 足够 FR-B-04 的"一个刷新周期内体现" | lesson-04、07、10 |
| 测试 | Node 内置 `node:test` + `node:assert` | 零依赖；`npm test` 即 `node --test` | 新增，30 分钟可上手 |
| 数据 | `config/*.json`、`data/*.json` | 3 周内不需要数据库；结构化 JSON 足以承载任务、地图、记录 | lesson-14（JSON） |
| CI | GitHub Actions：`npm test` | 每次 PR 自动跑测试，把"人肉保证"变成"流程保证" | 新增，配置已写好在 `.github/workflows/ci.yml` |

## 快速开始（12/18 后补全）

> 目前仓库处于需求与方案阶段，**还没有源码与 `package.json`**。以下命令在 12/18 工程基线完成后生效，由本人亲自执行：

```bash
npm install        # 安装依赖（仅 express）
npm test           # 运行全部单元测试
npm start          # 启动服务，浏览器打开 http://localhost:3000
node scripts/measure-baseline.js   # 基准测定
```

## 目录结构（规划）

```text
warehouse-sim/
├─ README.md / CHANGELOG.md / LICENSE / .gitignore
├─ .github/                     PR 模板、Issue 模板、CI
├─ config/
│  └─ default.json              全部可调常量（kStepMs、kCellSize、kCruiseSpeed…）
├─ data/
│  ├─ maps/default.json         12×10 栅格地图
│  └─ tasks/sample-tasks.json   批量任务样本（≥10 条）
├─ src/
│  ├─ core/
│  │  ├─ constants.js           读取并冻结配置常量（Calibration）
│  │  ├─ taskQueue.js           TaskQueue
│  │  ├─ map.js                 GridMap
│  │  ├─ router.js              Router：BFS（默认）/ A*（扩展）
│  │  ├─ carrier.js             Carrier
│  │  ├─ scheduler.js           Scheduler（状态机）
│  │  ├─ stats.js               Stats
│  │  └─ simEngine.js           SimEngine：组合模块、tick 驱动、AutoDispatch
│  ├─ server.js                 Express：REST + 静态托管
│  └─ public/                   看板页面 index.html / style.css / app.js
├─ scripts/
│  ├─ measure-baseline.js       基准测定
│  └─ compare-algorithms.js     BFS vs A* 对比（冲刺）
├─ tests/                       node:test 单元测试
└─ docs/                        计划、设计、提交包、模板、会议记录、基准数据
```

## 开发规范与流程

- **不直接提交 main**：`main` 已开启分支保护——必须走 PR、CI `test` 通过、线性历史（Rebase and merge），禁止 force push 与删除。
- 分支命名：`feat/fr-b-01-task-queue`、`fix/queue-dedup`、`docs/submission-03`；生命周期 ≤ 2 天，合并后即删。
- 提交信息：Conventional Commits，`feat(queue): 任务入队去重与容量上限`，一个提交只做一件事。
- 每个功能点对应一个 Issue（含验收标准），PR 描述里写 `Closes #编号`。
- 版本标签：`v0.1.0`（提交05）→ `v0.2.0`（提交08）→ `v1.0.0-rc.1`（提交09）→ `v1.0.0`（提交11/12）。
- 详见 [`docs/plan/git工作流.md`](docs/plan/git工作流.md)。

## 文档索引

| 文档 | 说明 |
|---|---|
| [`docs/plan/三周排期与提交清单.md`](docs/plan/三周排期与提交清单.md) | **主计划**：逐日任务、12 个提交节点、验收自查、风险应对 |
| [`docs/plan/技术方案蓝图.md`](docs/plan/技术方案蓝图.md) | 模块划分、数据模型、状态机、接口契约、测试计划、需求对应矩阵 |
| [`docs/plan/git工作流.md`](docs/plan/git工作流.md) | 分支 / PR / 提交信息 / 标签 / 事故急救 |
| [`docs/plan/排期看板.html`](docs/plan/排期看板.html) | 可勾选的排期看板（浏览器打开，进度存在本机） |
| [`docs/submissions/README.md`](docs/submissions/README.md) | 12 次提交台账：材料清单、状态、仓库位置 |
| [`docs/submissions/01-项目立项包/`](docs/submissions/01-项目立项包/) | 提交01 成稿 |
| [`docs/submissions/02-调研原始材料包/`](docs/submissions/02-调研原始材料包/) | 提交02 成稿 + 参考资料清单 |
| [`docs/submissions/03-需求与问题分析包/`](docs/submissions/03-需求与问题分析包/) | 提交03：需求与问题分析包 |
| [`docs/submissions/04-周报1与调研设计包/`](docs/submissions/04-周报1与调研设计包/) | 提交04：周报1、调研报告、8 页答辩 PPT、个人贡献记录 |
| [`docs/design/系统设计文档V1.md`](docs/design/系统设计文档V1.md) | 系统设计文档 V1 + 4 张设计图（`docs/design/assets/`） |
| [`docs/templates/`](docs/templates/) | 个人贡献记录、周报、答辩记录、自测/回归表、提交03/04 模板 |
| [`docs/AI使用记录.md`](docs/AI使用记录.md) | AI 工具、介入环节、验证方式台账（课程合规要求） |

## AI 使用声明

本项目允许并鼓励使用 AI 工具，但所有 AI 产出的代码与文档须经本人核对、理解、改写并能现场解释。使用情况逐条记录在 [`docs/AI使用记录.md`](docs/AI使用记录.md)，并在《总结报告》"AI 融入与合规"章节汇总。

## License

[MIT](LICENSE)
