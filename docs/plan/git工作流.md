# Git 工作流（单人也要走完整流程）

> 仓库：<https://github.com/jans-creater/warehouse-sim>（public）
> 原则：**`main` 永远是可运行、可交付的**；一切改动走"短分支 → PR → 自查 → 合并 → 删分支"。

---

## 1. 分支模型（简化版 Git Flow，单人够用）

| 分支 | 作用 | 保护 |
|---|---|---|
| `main` | 唯一长期分支，每个标签都在这里 | **受保护**：禁止直接 push / 禁止 force push / 禁止删除；必须经 PR；CI `test` 必须绿；要求线性历史（只允许 Rebase and merge 或 Squash）；要求所有 review 评论已解决（含自己留的自查评论） |
| `feat/<scope>` | 新功能：`feat/fr-b-01-task-queue`、`feat/fr-b-04-dashboard`、`feat/fr-e-01-auto-dispatch` | 生命周期 ≤ 2 天，合并后即删 |
| `fix/<scope>` | 修缺陷：`fix/queue-dedup`、`fix/board-progress` | 同上 |
| `docs/<scope>` | 纯文档：`docs/submission-03`、`docs/design-v2` | 同上 |
| `chore/<scope>` | 配置/脚手架：`chore/skeleton`、`chore/ci` | 同上 |

命名全小写 + 连字符，scope 用模块名或节点号；一个分支只做一件事（对应一个 Issue）。

## 2. 本地仓库已替你配好的东西

- `origin` = `https://github.com/jans-creater/warehouse-sim`
- 仓库级 `user.name = 李俊豪`、`user.email = 353610047+jans-creater@users.noreply.github.com` → 这样 commit 会挂到你的 GitHub 头像和贡献图上（全局配置没动，不影响 `photo_diary_new`）。
- `.gitignore` 已忽略 `node_modules/`、`.env`、日志、临时文件。
- 本机 Git Credential Manager 已保存 `jans-creater` 的凭据，`git push` 不需要每次输密码。

## 3. 一次完整流程（12 步，背下来）

以下以 FR-B-01 为例，Issue 编号以仓库 Issues 页面实际为准（假设是 `#7`）：

```bash
# ① 回到 main 并同步最新（每次开工第一件事）
git switch main
git pull

# ② 新建短分支（名字带功能/节点，不带中文）
git switch -c feat/fr-b-01-task-queue

# ③ 写代码 / 写文档 …（中途可以多次 add + commit）

# ④ 看自己改了什么（确认没有 node_modules、没有无关文件）
git status
git diff --stat

# ⑤ 暂存明确列出的文件（不要无脑 git add .）
git add src/core/taskQueue.js tests/taskQueue.test.js

# ⑥ 提交：类型(范围): 中文摘要；一个提交只做一件事
git commit -m "feat(queue): 任务入队校验与 from→to 去重"

# ⑦ 推送到远程分支（第一次 push 要 -u）
git push -u origin feat/fr-b-01-task-queue

# ⑧ 打开 GitHub 仓库首页 → 黄色横幅 "Compare & pull request"
#    标题同 commit 风格；描述里写 Closes #7；按模板勾自查清单（模板在 .github/PULL_REQUEST_TEMPLATE.md）

# ⑨ 等 CI：PR 页面下方 checks 里 "test" 变绿（约 1~2 分钟；红了点 Details 看日志修）

# ⑩ 自查（self-review）：Files changed 逐行看一遍；有问题 → 本地改 → commit → push（PR 自动更新）
#    在 PR 下方留一条评论："自查：改动仅含队列模块与测试；npm test 30/30 通过；未夹带无关文件。"（这条评论也要点 Resolve conversation 才算解决！）

# ⑪ 点 "Rebase and merge" → "Delete branch"（只允许线性历史，Merge commit / Squash 也可用，但本项目统一 Rebase）

# ⑫ 本地收尾
git switch main
git pull
git branch -d feat/fr-b-01-task-queue
```

> 小技巧：PR 描述写 `Closes #7`，合并后 Issue 自动关闭并把 commit 链到 Issue 上——这就是答辩时"可追溯"的证据。

## 4. 提交信息规范（Conventional Commits）

格式：`<type>(<scope>): <中文摘要>`，摘要 ≤ 50 字、句尾不加句号；需要解释"为什么"时空一行写 body。

| type | 用在 |
|---|---|
| `feat` | 新功能（对应 FR-[BE]-xx） |
| `fix` | 修缺陷 |
| `test` | 只增改测试 |
| `refactor` | 不改行为的重构 |
| `docs` | 文档、提交包 |
| `chore` | 配置、脚手架、CI |

`scope` 取值：`queue`、`map`、`router`、`scheduler`、`carrier`、`engine`、`stats`、`dashboard`、`server`、`config`、`ci`、`docs`、`submission`。

示例：

```text
feat(queue): 任务入队去重与容量上限
test(router): 补充不可达与越界用例
fix(scheduler): 中断后状态未回到待命
docs(submission): 提交03 需求与问题分析包
docs(plan): 补充第 2 周逐日排期
```

**反例**（会被老师看出来是糊弄）：`update`、`提交`、`改一下`、`最终版`、`111`。

## 5. 每个节点对应的分支、PR、标签

| 节点 | 分支名 | PR 要点 | 标签 |
|---|---|---|---|
| 提交01/02 | `docs/submission-02` | 补交 01 + 交 02；`Closes` 对应提交 issue | — |
| 提交03 | `docs/submission-03` | 03 文档 + 关闭 issue | — |
| 提交04 | `docs/submission-04` | 设计文档 V1 + 周报1 + PPT；答辩后 `docs/w1-defense-notes` | — |
| 提交05 | `chore/skeleton`、`feat/fr-b-02-router`、`feat/fr-b-01-task-queue`、`feat/fr-b-03-scheduler`、`feat/fr-b-05-baseline` + `docs/submission-05` | 每个 Issue 一个 PR；最后合并 docs 后打标 | `v0.1.0` |
| 提交06 | `docs/submission-06` | 含 debug-log、测试记录 | — |
| 提交07 | `feat/fr-b-04-dashboard` + `docs/submission-07` | 看板 PR 要带截图 | — |
| 提交08 | `docs/submission-08` | 设计文档 V2 + 周报2 + PPT | `v0.2.0` |
| 提交09 | `feat/fr-e-01-auto-dispatch`、`feat/fr-e-03-stats`、`feat/fr-e-05-replan-astar`（冲刺）+ `docs/submission-09` | 扩展冻结 | `v1.0.0-rc.1` |
| 提交10 | `fix/*` + `docs/submission-10` | 互测缺陷逐条 `fix` PR 或说明不修理由 | — |
| 提交11 | `docs/submission-11` | 整改闭环 + 回归记录 + 总结报告初稿 | `v1.0.0` |
| 提交12 | `docs/submission-12` | 终稿与归档 | `v1.0.1`（如答辩后有改） |

## 6. 版本标签（annotated tag + GitHub Release）

```bash
# 在 main 上、确认已 pull 到最新合并提交后：
git tag -a v0.1.0 -m "工程基线：骨架 + 常量 + 队列/地图/路径/状态机 + 基准脚本"
git push origin v0.1.0
```

| 标签 | 何时打 | 对应提交 | 说明 |
|---|---|---|---|
| `v0.1.0` | 12/21 早 | 提交05 | 工程基线，`npm start`/`npm test` 可运行 |
| `v0.2.0` | 12/24 早 | 提交08 | 原型 V0.2：FR-B 5/5 + 看板 |
| `v1.0.0-rc.1` | 12/27 晚 | 提交09 | 候选版，供他组互测 |
| `v1.0.0` | 12/30 早 | 提交11 | 终版候选：互测缺陷已修 + 回归通过 |
| `v1.0.1` | 12/31 答辩后（如有改动） | 提交12 | 存档修订 |

- 标签是**不可移动**的：打了之后发现问题，改完打 `v1.0.1`，不要删了重打（提交记录要真实）。
- 在 GitHub 仓库 `Releases` 页面用标签创建 Release，说明写 3 行：这一版能演示什么、已知问题、复现命令。答辩老师看 Releases 页面最直观。

## 7. Issue 用法

- 仓库里已建好：3 个 Milestone（第 1/2/3 周）、8 个功能 Issue（`[FR-B-01]`…`[FR-E-05]`）、12 个提交 Issue（`[提交01]`…`[提交12]`），每个都写了**验收标准**。
- 开发一个功能：看 Issue 的验收标准 → 分支名带上它 → PR 写 `Closes #编号` → 合并自动关。
- 提交类 Issue（文档类）：PR 合并后手动在 Issue 里回一条"已提交，对应 PR #xx / commit xxxxxxx"再 Close（点 `Close as completed`）。
- 发现缺陷：新建 Issue（用 `缺陷` 模板），标题 `[BUG] 简短现象`，贴复现步骤与证据；修复 PR 写 `Fixes #编号`。
- 看进度：仓库 `Issues` → Milestones 看每周完成度，答辩 PPT 的"完成矩阵"直接放这个截图。

## 8. 被保护规则拦住时怎么办（这其实是好事）

| 现象 | 原因 | 怎么办 |
|---|---|---|
| `git push` 被拒：`protected branch hook declined` / `Changes must be made through a pull request` | 你在 `main` 上直接 commit 了 | 把提交"搬"到分支：`git switch -c feat/xxx`（提交跟着走）→ `git push -u origin feat/xxx` → 开 PR；然后 `git switch main && git reset --hard origin/main` 让本地 main 与远程一致 |
| 在 GitHub 网页直接编辑文件提示不能提交到 main | 保护对网页编辑同样生效 | 点 "Create a new branch for this commit and start a pull request" |
| PR 不能点 Rebase and merge（灰的 / 提示 outdated） | 分支落后于 main 或 CI 红 | 本地 `git switch 分支名 && git pull --rebase origin main`，解决冲突后 `git push --force-with-lease`（只允许对功能分支用 `--force-with-lease`，**对 main 永远不行**） |
| PR 提示 "Review required" 或 conversation 未解决 | 保护要求所有评论已解决 | 在你自己留的自查评论下点 `Resolve conversation` |
| CI 红 | 测试挂了 / 语法错 | 点 `Details` 看日志；本地 `npm test` 先复现再修 |
| 改到一半要切分支 | 工作区脏 | `git stash`（或先提交到当前分支） |
| `git status` 里出现 `node_modules` | `.gitignore` 被改坏或已被跟踪 | 自己敲 `git rm -r --cached node_modules`，提交一次修复 |
| 提交信息写错 / 漏文件（未 push） | — | 漏文件：`git add` 后 `git commit --amend --no-edit`；已 push 的提交不改历史，追加一个新提交 |

> 记住：**保护拦你，说明流程在起作用**——答辩时如果被问"你怎么保证不直推主分支"，答案就是"main 开了保护规则，直推会被拒，我所有改动都在 PR 列表里"。

## 9. 复盘/答辩时可展示的"流程证据"

1. `Pull requests` → Closed：全部 PR 列表（标题、关联 Issue、合并时间、CI 绿勾）。
2. `Insights → Network` / `git log --oneline --graph`：线性历史 + 标签。
3. `Releases`：4~5 个版本与说明。
4. `Issues → Milestones`：三周完成度。
5. `Actions`：每次 PR 的 `ci / test` 运行记录。
6. `docs/AI使用记录.md`：AI 介入与人工验证。
