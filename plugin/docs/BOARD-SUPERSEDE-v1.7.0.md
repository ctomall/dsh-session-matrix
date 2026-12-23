# Session Matrix v1.7.0：任务终态、主控全局看板与陈旧清理

## 背景

历史已完成任务可能仍被显示为活动指派；已经被后续工作覆盖的旧任务没有“被取代”终态，只能继续挂在看板上，并按旧的 `_seatHasActiveWork`/`activeAssignment` 语义阻塞对应席位的自动领取与手动 `claim`。同时，`matrix_state` 只返回分配给当前席位的任务；主控名下全是已完成任务时，看不到其他席位的未完成工作。v1.7.0 在不自动关闭、不自动改写任何任务的前提下补齐读取、终态和清理能力。

## 1. 主控全局看板

- `matrix_state` 仍返回当前席位的任务；每行现在包含：
  - `assigned`：是否曾有非 superseded 指派（含历史）。
  - `activeAssignment`：该席位拥有非 superseded 指派，且任务不是 `done`/`cancelled`/`superseded` 或被验收终态。
  - `activeWork`：更窄的“当前在办工作”，即任务为 `open`/`in_progress`/`blocked`、有该席位活动指派、未被验收、且不是拆分父容器；这正是会阻塞 claim/auto-claim 的集合。
  - `terminal`、`pendingAcceptance`、`health`（派生）。
- 主控的 `matrix_state` 额外返回当前团体的 `board`：
  - `summary`：总任务、按状态、终态/未完成、`activeWork`、`activeAssignment`、待验收、未分派、`stale`、疑似覆盖、`superseded`、在办席位 ID。
  - `unfinished`、`activeWork`、`pendingAcceptance`、`stale`、`possibleCovered` 分节；每节带 `total`、`truncated` 和最多 50/20 条任务行。
  - `hint` 提示使用 `matrix_board` 获取完整筛选结果。
- 新增只读工具 **`matrix_board`**（仅主控）：
  - `status`：`open`、`in_progress`、`blocked`、`review`、`done`、`cancelled`、`superseded`、`unfinished`、`all`。
  - `seatId`、`unassigned`、`stale`、`includeTerminal`、`limit`（1–200，默认 100）、`offset`。
  - 返回 `scope:"group"`、`matrixId`、`filters`、`summary`、`matched`、`offset`、`limit`、`hasMore`、`tasks`。
- 权限：`matrix_board` 只允许当前团体的主控；普通成员和评审席调用返回 `permission_denied`。普通成员的 `matrix_state` 不带 `board`，仍只看到自己曾被指派的任务。MatrixHub 按绑定会话定位团体；`seatId` 等筛选不会跨团体。
- 成员的 `matrix_state` 也增加 `summary`（`scope:"seat"`），避免把“我名下全 done”误当成团体收口。

## 2. `superseded`（被取代）终态

- 新状态：`status = "superseded"`，终态。任务记录：
  - `supersededAt` 时间；
  - `supersededBy`（`owner` 或 `agent`）与 `supersededBySeatId`（主控操作时）；
  - `supersededReason`（必填，1–1000 字符）；
  - `replacedBy`（可选替代任务 ID，必须存在、不能是自身）；
  - `supersededFromStatus`（进入终态前的状态）。
- 入口：
  - 主控：`matrix_task action=supersede taskId reason replacedBy? taskVersion?`，仅自动模式、主控未接管，且 `reason` 必填。
  - owner：`task.supersede { taskId, reason, replacedBy?, version? }`；Web 任务卡与监控中心“标记被取代”。
  - 只允许未完成的叶子任务进入；父容器、`done`、`cancelled`、已被验收或已 superseded 的任务拒绝（`task_not_open` / `task_has_subtasks`）。
- 语义：
  - 不计入 `activeWork` / `activeAssignment`，不阻塞成员 claim 与 Host auto-claim。
  - 依赖检查视为已了结（`_isTaskSettled` 包含 superseded），可解锁后续任务。
  - 子任务被取代后按已了结参与父任务汇总；父任务全部子任务完成/验收/被取代后仍按既有规则自动完成。
  - 不代替评审席/owner 验收：`acceptance` 保留历史值，但任务不再处于 `review`，不再计入待验收；评审席 `accept` 会得到 `task_not_in_review`。
  - 被取代任务不能 dispatch、reassign、claim、report、accept、split、再次 supersede；owner 的 `task.update` 也不能改其状态/验收。
  - 指派记录保留在历史中（不会被标成 `supersededAt`）；终态判断以任务状态为准。这样席位筛选仍可追溯历史负责人，而 `activeAssignment`/`activeWork` 明确为 false。
- 时间线/操作者写入审计 `task.superseded`；`reason`、`replacedBy`、原状态都会记录。

## 3. 任务健康检查（仅派生，不自动关任务）

- 配置项 `staleTaskMs` 加入团体 `state.limits`，默认 **12 小时**（60 秒–7 天），配置页“自动调度”分区可改，`limits.update`/`limits.reset` 兼容。
- `_taskHealth(task)` 只对当前 `activeWork` 任务计算：
  - `no_progress`：最近一次报告/进展（`lastReportedAt`、`lastProgressAt`、stage 时间、活动指派创建时间、回退 `updatedAt`/`createdAt`）距今超过 `staleTaskMs`。
  - `possibly_covered`：后续任务（非 cancelled/superseded，已了结或在办）、同一席位或同一规范化角色前缀（`P1前端` 归一为 `前端`）、标题 token 至少 2 个重合（ASCII 词与中文 bigram）。只给出疑似替代任务，不修改任务。
- 派生结果出现在：
  - `matrix_state` 主控 `board.summary.stale` / `possibleCovered` / `board.stale`；
  - `matrix_board { stale: true }`；
  - 快照 `snapshot.board.summary`、`snapshot.board.staleTaskIds` 等，以及每个任务的 `task.health`（紧凑快照也保留）；
  - 监控中心“任务健康”面板与任务页“陈旧任务告警”。
- 健康结果不写入持久任务；不自动关闭、验收、重派或删除任务。清理需要主控/owner 显式 `supersede`。
## 4. Web UI

- 监控中心：新增“任务健康”面板，显示未完成/在办占用/待验收/陈旧告警数量、疑似覆盖原因和逐条“标记被取代”。
- 任务页：工具栏健康计数；“陈旧任务告警”区块；任务状态筛选与看板新增“被取代”列；任务卡显示被取代原因/操作者/时间/替代任务；陈旧任务显示派生告警。
- 被取代任务卡不再显示“人工验收”“退回”“拆分为子任务”“分派/重派/添加成果”；状态下拉替换为只读“已取代”。
- 新增 owner 弹窗“标记被取代”，必填原因，可选替代任务，调用 `task.supersede`。
- 概览协作任务筛选新增“被取代”；“已了结”计数包含 done/cancelled/superseded，避免把“完成数”当作全部收口。
- 紧凑快照保留 `health`、`lastProgressAt`、`lastReportedAt`、`supersededAt`、`supersededBy`、`supersededBySeatId`、`supersededReason`、`replacedBy`、`supersededFromStatus`。

## 5. 兼容性与迁移

- 数据结构只增字段，`schemaVersion` 仍为 3；旧任务无需重写。读取时派生 `health`，`staleTaskMs` 通过 `init` 与默认 limits 合并。
- 旧 `acceptance=accepted` 迁移仍把未完成状态修正为 `done`；若任务已是 `superseded`，迁移不再把它改回 done。
- `activeAssignment` 是有意修正的语义：任何 API/脚本若曾把“非 superseded 指派”当“在办”，应改用 `assigned` 看历史、`activeAssignment` 看非终态指派、`activeWork`/`matrix_state.summary` 看在办。评审中的任务 `activeAssignment=true` 但 `activeWork=false`。
- `staleTaskMs` 是新增默认 limits 字段；旧团体加载时补齐，`limits.reset` 会恢复默认。
- 旧任务没有 `lastProgressAt`/`lastReportedAt` 时按 stage/指派/updatedAt/createdAt 推导；新任务和 report/claim/dispatch/accept 等路径会写入进度时间。
- 本版本只打包，未安装到任何 DSH profile。

## 6. 低优先级事项处理

### 6.1 已绑定席位补写 persona（已实现）

- owner 命令 `seat.persona { seatId, persona }`：
  - 已绑定：调用 `DshBridge.injectPersona` 向现有会话追加 `developer/message`（source `matrix-persona`），成功后更新 `seat.persona`、`personaUpdatedAt`、`personaUpdatedBy`；不创建/重建/重启会话。
  - 未绑定：只保存席位元数据，返回 `personaApplied:false`，不触碰会话。
  - 会话不可写（例如不 live）时命令失败，席位元数据不变，避免“页面显示已改但会话未收到”。
- 关系中心和监控席位操作区增加“编辑人设”；仍只有 owner 可改，主控不能修改既有席位。

### 6.2 工作区文件成果引用（已实现）

- `matrix_task action=report` 的 `artifactRefs` 现支持 `{ docId, revision }` 或 `{ kind:"file", path:"相对项目目录路径" }`。
- owner 命令 `task.addArtifact { taskId, version?, artifactRefs }`；任务卡“添加成果”可选择资料修订和/或填写工作区相对路径。
- Host 在读取时：
  - 拒绝绝对路径、`..` 逃逸、指向项目外的符号链接、目录、缺失文件；
  - 读取普通文件（受 `maxAttachmentBytes` 限制）并记录 `kind:"file"`、规范化相对路径、`sha256`、`bytes`；
  - 不把文件正文写入任务或模型上下文；重复引用按路径+摘要去重。
- 评审通知文本会列出文件路径和摘要前缀；不适用于该文件的二进制读取限制保持不变。

### 6.3 Matrix 任务与 DSH Timeline 双轨映射（仅方案，未改 DSH/其他项目）

- 建议在插件侧增加只读关联，不改 DSH 核心：
  1. Task 增加可选 `externalRefs: [{ system:"dsh-timeline", treeId, taskId }]`，由 owner/主控显式写入；
  2. 插件只保存引用，不反写 Timeline 的任务树；需要展示时由 Host 通过 DSH 的只读接口解析标题/状态；
  3. 回填只在明确 owner 命令下进行，不做自动猜测；映射冲突保留原值并返回冲突；
  4. 验收权仍归 Matrix 评审席/owner，Timeline 状态不会自动验收 Matrix 任务。
- 该事项需要了解当前 DSH Timeline 的只读 API 和跨项目边界，v1.7.0 不改 DSH 核心或 WhatsApp Rust 项目，待用户确认后再实施。

## 7. 验证

- Host：`node --test tests/*.test.mjs`
- UI：`cd ui-test && node --test *.test.mjs`
- 构建：`cd plugin && npm run check && npm run build`
- 本轮新增 `tests/v170.test.mjs` 覆盖：supersede 终态/元数据/审计、依赖解锁、手动/自动领取、评审验收不受破坏、activeAssignment/activeWork、主控全局 board、matrix_board 筛选与权限、跨团体隔离、陈旧/疑似覆盖派生、阈值配置、supersede 权限/原因/replacedBy 校验、父子任务汇总、tool schema 注册、persona 补写、工作区文件 SHA-256 与路径逃逸拒绝。
- UI 新增覆盖：健康面板/任务页告警/被取代卡片/owner 清理、关系页编辑人设、成果文件 modal。
