# Changelog

## v1.10.0 — 2026-12-31

- 主控 `matrix_task action=split` 新增 `autoProvision: true`：按子任务 `requiredRole` 自动创建并绑定缺失成员，不再逐个调用 `matrix_member`；自动模式、主控专属，每次拆分最多新建/绑定 8 个成员。
- 已有已绑定同职务成员直接复用；已有同职务未绑定席位直接创建会话并绑定到原席位；没有同职务席位时创建席位、会话与绑定；被接管席位、主控席位和带继承目标席位的父任务跳过。
- 子任务可提供 `persona` 与 `agentPreset`；未提供 persona 时按职务和子任务标题/说明生成。新成员创建失败不回滚已创建的子任务；结果列表返回成功、复用、跳过和错误。
- 自动创建的成员仍是独立普通 DSH 会话，不是子 Agent/子会话/Fork；子任务继续走职务匹配的自动领取，不改变任务汇报、评审和验收语义。
- 兼容 DSH 0.4 工作区：`describeSessionWorkspace` 在 DSH 0.3 的 `workspace.path` 与新版的 `defaultEnvironmentId`/`environments.mainDirectory` 之间自动解析，会话任务入口继续按工作区精确匹配团体。
- 测试：新增 `tests/v1100.test.mjs` 6 项（新建、复用、补绑未绑定席位、失败隔离、8 人上限、无角色/继承目标/无项目路径、DSH 0.4 工作区解析），Host 全套 147 项、UI 全套 20 项通过。设计说明见 `docs/AUTO-PROVISION-v1.10.0.md`。

## v1.9.0 — 2026-12-31

- 任务新增可选 `requiredRole`，按席位标签匹配负责职务；owner 创建/更新/拆分、主控 `matrix_task create/split` 和任务页均可设置；未显式设置时展示回退到目标席位或标题前缀。
- 成员 `matrix_state` 新增 `claimableTasks`，只列出职务和依赖均满足、当前可领取的任务；成员有在办任务或被接管时为空。
- 成员手动 `claim` 不再要求 Matrix 消息锚点；任意已绑定成员活动轮次可在自动模式下按职务领取匹配任务。主控仍不能领取。
- 自动领取和主控创建时的自动派单按 `requiredRole` 唯一匹配同职务席位；自动领取消息写明职务并提示直接提交 review 汇报。
- `matrix_task report` 支持 `report` 正文（兼容 `text`）；成员提交 `review` 必须带非空汇报，先校验再修改任务状态，失败返回 `report_required` 且不污染任务。
- 汇报保存为 `task.reports`（最多 20 条，含席位、时间、状态、正文和本次成果引用）；`latestReport`/`reportCount` 进入任务快照、主控看板、`matrix_state`、`matrix_board` 和会话任务入口。
- 评审席自动通知携带最新完成汇报；任务页显示职务、最新汇报和可展开的历史，并新增“设置职务”模态框；会话任务入口显示职务、最新汇报与职务匹配的可领取提示。
- 兼容性：旧任务初始化补空 `reports` 数组；成员 `status=review` 的旧调用需要补充 `report` 正文。
- 测试：Host 全套 141 项、UI 全套 20 项、构建/检查通过。设计说明见 `docs/ROLE-REPORT-v1.9.0.md`。

## v1.8.1 — 2026-12-22

- 重新设计会话内只读“任务”入口：紧凑页头合并工作区/团体/控制模式/只读信息；当前会话负责与本组进度改为双列摘要；主控统计改为无嵌套卡片的分隔行。
- 任务流程改为三个活跃泳道（待处理 / 进行中 / 待复核）+ 全宽“完成”折叠带，保留四个阶段和四个 `.stv-stage` 语义节点；已取消/已被取代仍独立折叠。
- 任务卡标题优先，移除与泳道重复的状态标签；保留当前会话、阻塞、待验收、已退回、已验收、健康告警等增量标签；更新时间压缩为 `MM/DD HH:mm`，完整时间保留在提示中。
- 使用具名容器查询按会话视图实际宽度布局：摘要区 `<=900px` 单列，活跃泳道 `<=820px` 单列，完成/终态网格 `<=760px` 单列；桌面、中等宽度、手机和深色/浅色均通过真实浏览器验收。
- 补充语义化 `header/section/article/dl`、`aria-label`、`aria-expanded` 和 `role="progressbar"`；新增完成带和终态折叠 UI 测试。
- 测试：Host 全套 136 项、UI 全套 18 项、真实隔离 DSH + Chromium 5 步、安装包冒烟全部通过。详见 `docs/SESSION-TASK-ENTRY-REDESIGN-v1.8.1.md` 与 `evidence/v1.8.1/`。

## v1.8.0 — 2026-12-22

- 新增 Matrix 任务与 DSH Timeline 的只读映射：任务可选 `externalRefs: [{ system:"dsh-timeline", sessionId, treeId, taskId }]`，最多 8 条；owner 用 `task.setExternalRefs`/`task.create`，自动模式主控用 `matrix_task action=setExternalRefs`/`create` 写入。
- Host 通过 DSH `sessionController.projections` 非激活投影只读回读 Timeline 任务的标题/状态/优先级/父任务 ID 作为派生 `resolved`，不持久化、不反写 Timeline、不唤醒会话；bootstrap、`matrix_state`、`matrix_board` 与任务卡展示解析结果，失败逐引用返回原因。
- 权限/冲突：只允许当前团体有效绑定会话；同一 Timeline 任务只能关联一个 Matrix 任务；成员不可写、手动模式主控不可写；版本冲突、格式错误、未绑定会话和未知系统拒绝。Timeline 完成不会自动验收或关闭 Matrix 任务，验收权仍归 owner/评审席。
- 兼容性：`schemaVersion` 仍为 3，旧任务缺少 `externalRefs` 读取为 `[]`；派生结果不落盘，重启后重新解析；DSH Timeline 未启用或投影迁移时只返回 `unavailable`。
- 测试：新增 `tests/timeline-mapping.test.mjs` 8 项；Host 全套 136 项通过。设计说明见 `docs/TIMELINE-MAPPING-v1.8.0.md`。
- 新增会话内只读“任务”入口：普通会话头部 View 标签行注册 `conversation.view` id `session-matrix-tasks`、order 50、标签“任务”；只按当前 DSH Workspace 精确匹配绑定团体，展示当前会话职责、本组进度和“待处理 → 进行中 → 待复核 → 完成”流程。
- Host 新增 owner-only `GET /session-matrix/api/v1/session-tasks?sessionId=` 与 `MatrixService.sessionTaskEntry`；覆盖无工作区、无团体、归档、未绑定角色和拆分父任务进度；不返回跨团体数据，不写任务或消息，不唤醒会话。
- Web 无团体提示可打开创建团体并按工作区预填项目目录；无任务、未绑定、无工作区、归档和读取失败均有提示；通过现有修订流刷新，不增加高频轮询。
- 测试：新增 `tests/v180.test.mjs` 2 项、`ui-test/session-task-view.test.mjs` 6 项和 `scripts/session-task-entry-acceptance.mjs`（真实 Chromium 三工作区）。设计说明见 `docs/SESSION-TASK-ENTRY-v1.8.0.md`。

## v1.7.1 — 2026-12-22

- 修复 DSH 0.3.0-rc.2 兼容性：空闲成员的初始人设不再作为合成 `developer/message` 写入会话历史（新校验要求该事件位于已打开的 turn/step 内，旧写法会导致 `stored log is corrupt: developer/message does not match an open turn and step`）。
- 人设改为保存在席位状态中，并由 Matrix 在每条投递给该席位的消息封套中携带；新建成员会话、owner 编辑人设和 Host 重启后都继续生效。
- 已损坏的旧成员会话无法通过简单追加修复；需要解绑并换绑到新建的普通会话。插件测试 126 项通过。

## v1.7.0 — 2026-12-21

- 主控全局任务看板：`matrix_state` 全局摘要与分节，新增只读 `matrix_board`（仅主控、仅当前团体、支持状态/席位/未分派/stale 筛选）。
- 任务终态 `superseded`：原因、replacedBy、操作者/时间；主控与 owner 可标记；不计在办、不阻塞领取、依赖按已了结；验收权仍归评审席/owner。
- `activeAssignment` 语义修正：区分历史指派与当前在办（`activeAssignment` / `activeWork` / `assigned`），done/cancelled/superseded 不再为 active。
- 派生任务健康检查：超过 `staleTaskMs`（默认 12 小时）无进展、疑似被后续任务覆盖；只告警不自动关任务；监控中心与任务页可见。
- owner `seat.persona`：给已绑定席位编辑 persona 并追加 developer message，不重建会话。
- 工作区文件成果引用：`{kind:"file", path}` + 服务端 SHA-256；限制在当前团体项目目录内。
- 兼容性：schemaVersion 仍为 3；新增 limits 字段；`activeAssignment` 是有意修正的语义；旧任务读取时派生健康。

完整说明见 `docs/BOARD-SUPERSEDE-v1.7.0.md`。
