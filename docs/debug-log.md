# 调试记录（现象 → 定位 → 根因 → 修法 → 验证）

> 课程要求：记录至少一个典型问题的定位与解决过程（提交06）；第 3 周的《总结报告》也可引用。
> 写法：**当天遇到当天记**，5~10 分钟写完；每条对应一个 `fix/*` 或 `feat/*` 提交。排错顺序建议：看原文 → 分层定位（数据/逻辑/接口/界面）→ 最小复现 → 二分法 → 打点或断点 → 验证判据 → 记这三行。

---

## 模板（复制下面这一段追加）

### 【日期】#序号 【一句话现象】

- **现象 / 报错原文**：
  ```text
  【把报错或错误输出原样贴这里，不要转述】
  ```
- **复现步骤（最小）**：1. 【】 2. 【】 3. 【】　（预期：【】；实际：【】）
- **定位过程**：先怀疑【】，用【console.log / 断点 / 单元测试】看到【】；缩小到【文件:函数/行】；二分法排除了【】
- **根因**：【一句话：比如"BFS 把节点入队时没标记 visited，同一格被重复入队导致绕路"】
- **修法**：改了【文件/函数】的【】；对应提交【`fix(xxx): ...` / commit 】
- **验证**：修前【测试失败/截图】→ 修后【测试通过/截图】；新增回归用例【`tests/xxx.test.js` 用例名】
- **教训（一句话）**：【】

---

## 2026-12-20 #1 【执行中加动态障碍，路径仍然穿过障碍格】

- **现象 / 报错原文**：
  ```text
  tests/scheduler.test.js 初跑 4 例失败；其中动态障碍用例：addObstacle 后计划路径仍包含被占格，
  预期进入 AVOIDING 并重规划绕行，实际仍按原路径 MOVED 穿过障碍。
  ```
- **复现步骤（最小）**：1. 建 `SimEngine({mapObj})`，入队任务并 `start()`；2. 执行中 `addObstacle(cell)` 占住小车下一步格；3. 继续 `tick()`　（预期：`state='AVOIDING'` 并重规划绕行；实际：`router.isBlocked(cell)` 仍为 `false`，未进入避让、直接按原路径走）
- **定位过程**：先怀疑 `Scheduler._isBlocked` 判断顺序，单测里直接调 `router.isBlocked(被占格)` 也返回 `false`；缩小到 `router.js` 的 `toObstacleKeys(obstacles)`：`createRouter` 构造时把传入的 `Set` 又复制成了新的 `Set`，`SimEngine.addObstacle` 改的是 `this.obstacles`，路由手里的副本没变；二分法排除了 `Scheduler` 状态机与 `Carrier`。
- **根因**：`toObstacleKeys()` 对 `Set` 入参也新建了副本（`new Set()`），动态增删障碍对已创建的路由不可见。
- **修法**：`src/core/router.js` 的 `toObstacleKeys()` 改为「入参是 `Set` 时直接复用引用」：`if (obstacles instanceof Set) return obstacles;`，与 `SimEngine` 共享同一个 `Set`；对应 PR #52（`feat(core): carrier 与 scheduler 状态机…`）。
- **验证**：修前 `tests/scheduler.test.js` 4 例失败 → 修后 10 例全绿；`tests/simEngine.test.js` 中避让/重规划用例通过；`npm test` 97 例全绿。
- **教训（一句话）**：把集合传进别的模块前先问一句「对方是复用引用还是拷贝」——拷贝一次，动态更新就全部失效。

## 2026-12-20 #2 【事件落库后 `runId` 为空，测试断言失败】

- **现象 / 报错原文**：
  ```text
  tests/persist.test.js 失败：断言所有事件的 runId === 当前批次 id 不成立；
  实际 events 表中 TASK_ENQUEUED 行的 run_id 为 NULL。
  ```
- **复现步骤（最小）**：1. `createPersister(db)`；2. `engine.enqueue(sampleTasks)`（此时尚未 `start()`）；3. `engine.start()` 打开批次；4. 查 `events` 表　（预期：全部事件都有批次号；实际：入队阶段的 `TASK_ENQUEUED` 的 `run_id` 是 `NULL`）
- **定位过程**：先怀疑 `saveEvent` 没带 `runId`，读 `persister.js` 发现它取 `currentRunId`；对照调用顺序发现 `enqueue` 发生在 `openRun` 之前，`currentRunId` 本来就是 `null`；再查 `schema.sql`：`events.run_id` 允许为空、外键 `ON DELETE CASCADE`；结论是时序约定没写清，不是数据丢失。
- **根因**：批次从「启动运行」才开始，而任务入队发生在启动之前；`run_id` 为 `NULL` 是正确语义，但测试把「所有事件都有 runId」当成了断言。
- **修法**：在 `docs/design/数据库设计.md` 写明「入队时无打开批次则 `run_id=NULL`」；`tests/persist.test.js` 改为断言非 `TASK_ENQUEUED` 事件 `runId === runs[0].id`，并单独断言 `TASK_ENQUEUED.runId === null`；对应 PR #54（`feat(db): DB-04/05 persister 适配器…`）。
- **验证**：修前 persist 用例失败 → 修后 `tests/persist.test.js` 8 例全绿；`npm test` 97 例全绿；`/api/history/events` 实测返回事件 `runId` 与批次对应关系正确。
- **教训（一句话）**：先分清「数据写错了」还是「断言假设错了」——把时序约定写进文档，测试才是在验证约定而不是碰运气。

## 2026-12-20 #3 【加障碍单测返回 `INVALID_CELL`：测试格选成了货架】

- **现象 / 报错原文**：
  ```text
  tests/simEngine.test.js 失败：addObstacle({r:5,c:5}) 返回 {ok:false, reason:'INVALID_CELL'}，
  预期 {ok:true, obstacles:[…]}。
  ```
- **复现步骤（最小）**：1. 读 `data/maps/default.json`；2. `new SimEngine({mapObj})`；3. 调 `addObstacle({r:5,c:5})`　（预期：加障碍成功；实际：返回 `INVALID_CELL`）
- **定位过程**：先看 `SimEngine.addObstacle` 的校验条件（整数、界内、`map.isWalkable`、非站台、非小车位置）；逐条对照 `(5,5)`：界内、非站台、小车不在那；查地图第 6 行 `".##.##.####."` 第 6 列是 `#` —— 货架格本来就不可走，校验按设计拒绝。
- **根因**：测试用例选点失误（选到了 `#` 货架），不是实现缺陷；`INVALID_CELL` 正是设计预期。
- **修法**：`tests/simEngine.test.js` 改选通道格 `(3,5)`（第 4 行全为 `.`）；对应 PR #53（`feat(core): simEngine 组合根…`）。
- **验证**：修后 `tests/simEngine.test.js` 9 例全绿；`npm test` 97 例全绿。
- **教训（一句话）**：测试数据也要按地图事实来选——先查地图字符，再写坐标。
