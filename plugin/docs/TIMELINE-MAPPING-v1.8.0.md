# Session Matrix 与 DSH Timeline 只读映射（v1.8.0）

- 版本：`@local/dsh-session-matrix 1.8.0`
- 目标 DSH：`0.3.0-rc.2`
- 日期：2026-12-22
- 范围：Session Matrix 插件源码、测试与文档。本版本不修改 DSH 核心、不修改其他项目、不安装或热更新到当前 Web profile、不读取或修改生产数据。
- 继承自 v1.7.0 方案：`docs/BOARD-SUPERSEDE-v1.7.0.md` 第 6.3 节；本版本把该方案落为可执行实现并补齐字段、权限、冲突、迁移与测试证据。

## 1. 目标

为 Session Matrix 任务增加可选的 DSH Timeline 引用，使 owner 或主控可以显式把 Matrix 任务关联到某个 Timeline 任务树中的任务，并在读取任务时看到 Timeline 侧的标题与状态。映射是**只读**的：

- Matrix 只保存引用身份；标题、状态、进度等 Timeline 数据在每次读取时由 Host 解析，不持久化、不回写。
- 不向 Timeline 写任务、状态、优先级或讨论，不改变 Timeline 任务树。
- Timeline 任务完成不会自动验收、关闭或改写 Matrix 任务；验收权仍归 Matrix 的 owner 与指定评审席。
- 不自动猜测映射；不扫描无关会话寻找 Timeline 任务。
- 读取不使用会恢复/激活会话的路径。

## 2. 字段模型

任务增加可选字段 `externalRefs`（缺省视为 `[]`）：

```json
{
  "externalRefs": [
    {
      "system": "dsh-timeline",
      "sessionId": "session-owner",
      "treeId": "tree-…",
      "taskId": "task-id"
    }
  ]
}
```

- `system`：当前只接受 `dsh-timeline`。其他系统返回 `external_ref_unsupported`，避免保存无法解析的引用。
- `sessionId`：拥有该 Timeline 任务树的 DSH 会话；必须是当前团体中有效绑定（未 `endedAt`）的会话。
- `treeId`：Timeline 任务树 ID（1–80 字符）。
- `taskId`：任务树内 Timeline 任务 ID（1–80 字符）。
- 每个任务最多 8 条；同一身份在写入时去重。
- 持久化状态只保存以上四个字段。解析结果、标题、状态等派生字段不进入状态。

读取时每条引用附带**派生**的 `resolved`（不持久化）：

```json
{
  "system": "dsh-timeline",
  "sessionId": "session-owner",
  "treeId": "tree-…",
  "taskId": "task-id",
  "resolved": {
    "status": "resolved",
    "asOfSeq": 42,
    "readAt": "2026-12-22T00:00:00.000Z",
    "treeTitle": "交付地图",
    "taskTitle": "设计映射",
    "taskStatus": "active",
    "taskPriority": "P1",
    "parentTaskId": null
  }
}
```

- `status`：`resolved` 或 `unavailable`。
- Timeline 任务状态原样保留 DSH 的枚举：`pending`、`active`、`paused`、`blocked`、`done`、`retired`；不映射成 Matrix 状态。
- `resolved` 只含界面/工具展示所需的身份、标题、状态、优先级、父任务 ID 与读取水位（`asOfSeq`）；不复制 Timeline 任务描述、详情、备注、历史、报告或讨论。

## 3. 写入路径与校验

写入方必须是 owner，或自动模式下的主控（且主控未接管）。成员不能写引用。

- owner 命令：`task.setExternalRefs { taskId, version?, externalRefs }`。空数组表示清空；`version` 提供时做任务版本冲突检查。
- owner 创建：`task.create` 支持可选 `externalRefs`。
- 主控工具：`matrix_task action=setExternalRefs { taskId, taskVersion?, externalRefs }`；`matrix_task action=create` 支持可选 `externalRefs`。仅在自动模式可用。
- Web 任务卡“关联 Timeline”：owner 通过 `task.setExternalRefs` 添加/移除引用；界面展示解析后的标题与状态，不提供 Timeline 编辑。

写入校验（任一失败都不保存该次引用）：

| 条件 | 错误码 |
|---|---|
| 非对象、缺少/空字段、超过 8 条 | `invalid_request` |
| `system` 不是 `dsh-timeline` | `external_ref_unsupported` |
| `sessionId` 不是当前团体有效绑定会话 | `session_not_bound` |
| 同一 Timeline 任务被另一个 Matrix 任务引用 | `external_ref_conflict`（`details.existingTaskId`） |
| 任务版本与 `version`/`taskVersion` 不一致 | `task_version_conflict` |
| 主控调用但当前为人工控制 | `manual_control_active` |
| 成员调用主控写入动作 | `permission_denied` |

- 相同身份在一次输入内重复出现时按首次出现去重，返回规范化列表。
- 写引用不要求 Timeline 侧当前可解析；解析失败不影响引用保存，由读取阶段按引用返回 `unavailable`。
- 写入后递增任务版本、更新 `updatedAt`，并记录审计事件 `task.external_refs_set`（含 `taskId`、`count`、规范化 `refs`；主控写入含 `seatId`）。引用不改变任务状态、验收、依赖或父任务汇总，不更新 `lastProgressAt`。
- 允许对已完成/已取消/被取代任务追加或清除引用，以保留追溯关系；引用不是验收或重开操作。

## 4. 只读解析与数据流

数据流：

1. owner/主控显式写入 `externalRefs`，Matrix 状态只持久化引用身份。
2. 读取时，Host 从当前团体有效绑定中取出引用涉及的会话，按会话合并 `treeIds`，并发读取 DSH Session 投影。
3. 对每条引用定位 `treeId` 与 `taskId`，生成派生 `resolved`；失败也逐条返回原因。
4. 派生结果随以下只读视图返回：owner `bootstrap` 快照中的 `tasks[].externalRefs`、主控 `matrix_state`、主控 `matrix_board`；Web 任务卡展示标题与状态。
5. 下一次读取重新解析；旧解析结果不会被写回 Matrix 状态。

DSH 侧接口：`sessionController.projections({ sessionId }, signal)`。这是 DSH 0.3.0-rc.2 提供的只读、非激活会话投影读取：返回 `kind: "sequenced"` 与 `values.timeline`（Timeline 插件注册的 `timeline` 投影视图），不恢复或唤醒会话。Matrix 的 `DshBridge.readTimelineSession` 只做读取和裁剪：

- 仅请求引用涉及的 `treeIds`；提取 `tree.id`、`tree.title` 与 `task.id`、`task.title`、`task.status`、`task.parent`、`task.priority`。
- 不读取/返回 `reports`、`annotations`、任务 `description`/`details`/`note`/`history` 等字段。
- 最多读取 100 棵树、每棵 1000 个任务；超出时标记 `truncated`，解析失败返回 `truncated: true` 以便区分。

逐条解析失败原因：

- `session_not_bound`：引用会话不再属于当前团体的有效绑定；此时**不会读取**该会话。
- `session_not_found`：DSH 投影读取返回空。
- `projection_migration_required`：DSH 返回 `migration-required`，不返回精确投影。
- `timeline_unavailable`：DSH 未安装/未启用 Timeline 插件，或当前 DSH 没有 `sessionController.projections` 能力。
- `tree_not_found` / `task_not_found`：引用对应的树/任务不存在（快照读取超限时附 `truncated: true`）。
- `read_failed`：投影读取抛错，附截断的错误文本。

读取错误不会让整个 bootstrap 或工具调用失败；`externalRefsError`/引用级 `unavailable` 会随快照返回。读取结果不会修改任务、审计或持久化引用。

## 5. 权限边界

- owner-only Matrix HTTP API / WebSocket 和 owner 命令仍由现有 owner 身份检查保护；`task.setExternalRefs` 是 owner 命令。
- 主控只能在自动模式且未被 take over 时通过 `matrix_task` 写入；手动模式或成员调用拒绝。主控不能读取其他团体的任务或会话；读取只按当前团体的绑定生效。
- 成员只看到自己的 `matrix_state` 任务；引用解析只针对其可见任务，仍受“当前团体有效绑定会话”限制。
- 引用只能指向当前团体有效绑定的会话；解绑、换绑、归档或跨团体会话均不解析（`session_not_bound`）。不会用 `sessionId` 跨团体读取；不会列举全机会话寻找树。
- Matrix 不写 Timeline、不调用 Timeline 工具/写接口，不改变 DSH 会话历史、模型或配置。读取使用非激活投影 API，不唤醒会话。
- 任务卡只展示解析后的只读信息；不提供 Timeline 编辑、验收或自动完成入口。

## 6. 冲突处理

写入冲突：

- 同一 Timeline 任务（`system + sessionId + treeId + taskId`）只能关联一个 Matrix 任务；歧义直接拒绝并返回现有任务 ID。
- 不自动猜测本地会话或标题相似的 Timeline 任务；必须显式给出 `sessionId`、`treeId`、`taskId`。
- 清空只属于当前任务的引用；不修改其他任务。

读取冲突：

- Timeline 标题/状态与 Matrix 标题/状态不一致是**预期**：两者是不同系统的状态机，Matrix 不会自动覆盖任何一侧。Matrix 任务状态只由 Matrix 规则（含 owner/评审席验收）改变。
- 读取失败保留原引用与 Matrix 原值，只返回派生 `unavailable`；下次读取重试，不自动删除引用。
- 同一个 `sessionId` 下多个引用共享一次投影读取；不同会话失败互不影响。

## 7. 验收权归属

- 只有 Matrix owner 或指定评审席可以验收/退回任务；主控可派单但不能验收。Timeline 状态（包括 `done`）不写入 Matrix 的 `status` 或 `acceptance`。
- 引用写入/更新的版本递增不影响既有验收语义；对已验收任务写引用不重新打开任务。
- 测试覆盖：Timeline 任务变为 `done` 后，Matrix 任务仍为 `open`/`pending`；只有 owner 验收后才变为 `done`/`accepted`。评审席验收路径继续由既有测试覆盖。

## 8. 迁移兼容

- Matrix 状态 `schemaVersion` 保持 3；新增字段是可选增量，无迁移。旧任务缺少 `externalRefs` 时读取为 `[]`。
- Host/插件重启或重新加载后引用持久化并重新解析；派生结果不落盘。
- 回退到 v1.7.1：旧版本会保留未知任务字段（不主动删除），不显示/不解析引用；重新升级后引用继续可用。回退不会改变 Timeline 或 DSH 核心。
- DSH Timeline 未启用、投影迁移中或未来 DSH 缺少 `sessionController.projections` 时，引用保持保存但读取返回 `timeline_unavailable`/`projection_migration_required`，不会使插件启动失败。
- 无新配置项，无需修改 profile 或默认模型。

## 9. 测试与证据

- Host 全套：`node --test tests/*.test.mjs`（136 项通过；v1.8.0 新增 `tests/timeline-mapping.test.mjs` 8 项，覆盖引用写入/解析、只读不回写、验收权、权限/校验/冲突、逐引用失败与解绑边界、`matrix_state`/`matrix_board` 回读、重载兼容、DshBridge 只读投影裁剪与不可用分支）。
- UI 构建/检查：`cd plugin && npm run build && npm run check` 通过；jsdom Web UI 全套 `cd ui-test && node --test *.test.mjs` 15 项通过（含并行进行的会话任务入口改版测试）。
- 隔离包冒烟：`MATRIX_VERSION=1.8.0 node scripts/package-smoke.mjs` 通过（全新隔离 DSH_HOME 安装 1.8.0 tarball、Host 激活无警告、owner bootstrap 200、客户端模块加载）。
- 证据目录：`evidence/v1.8.0/`：`unit-tests.log`（136 通过）、`ui-tests.log`（15 通过）、`build.log`、`check.log`、`package-smoke.log`、`package-smoke.json`。
- 未验证边界：真实 DSH Timeline 插件在运行时启用/禁用切换下的端到端交互未在本任务中重跑；本任务使用真实安装的 DSH 0.3.0-rc.2 投影 API 契约和单元级假桥验证，未修改 DSH 核心。真实生产 profile 未安装、未热更新、未读取/写生产数据。
