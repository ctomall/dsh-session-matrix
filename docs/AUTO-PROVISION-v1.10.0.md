# Session Matrix v1.10.0：拆解时自动创建成员

## 目标

主控在把一个任务拆成子任务时，可以按子任务所需的职务自动创建并绑定缺失成员，不再逐个调用 `matrix_member`，也不用手工绑定新会话。

## 使用

主控在自动模式下调用 `matrix_task action=split`，并为需要新成员的子任务提供 `requiredRole`，同时设置 `autoProvision: true`：

```json
{
  "action": "split",
  "taskId": "task_xxx",
  "autoProvision": true,
  "subtasks": [
    { "title": "实现登录页", "requiredRole": "前端", "persona": "你是资深前端工程师。" },
    { "title": "实现会话接口", "requiredRole": "后端" },
    { "title": "回归测试", "requiredRole": "审查" }
  ]
}
```

- `requiredRole` 必须与目标成员的席位标签一致（规范化后忽略大小写和多余空格）。
- `persona` 与 `agentPreset` 可选；同一职务有多个子任务时，使用第一个提供的 persona/preset。未提供 persona 时由 Host 按职务和子任务标题/说明生成。
- 自动创建的新成员是独立普通 DSH 会话，不是子 Agent、子会话或 Fork；创建、绑定和工具安装沿用 `matrix_member` 的现有路径。
- 子任务创建后仍走正常的职务匹配自动领取流程；新成员空闲后由 Host 自动领取并唤醒，不需要主控再转发。若关闭了自动领取，主控可稍后手动 `dispatch`。
- `autoProvision` 仅主控可用，且要求自动控制模式；owner 的人工拆分仍按原逻辑执行。

## 成员复用规则

- 已有同职务且已绑定成员：直接复用，不创建新会话。
- 已有同职务但未绑定的席位：创建一个新会话并绑定到该席位，不新建重复席位。
- 没有同职务席位：创建席位、独立会话和绑定。
- 已有同职务席位被人工接管：跳过，不自动创建重复成员。
- 职务对应主控席位：跳过；主控不会被当作新成员创建。
- 父任务已有显式目标席位（`claimSeatId`）：子任务继承该目标，跳过自动创建并返回 `parent_claim_target`。

## 限制与返回

- 一次拆分最多新建/绑定 8 个成员；超出的职务在 `autoProvision.skipped` 中返回 `limit_reached`，其余子任务仍会创建。可再次拆分或使用 `matrix_member` 创建。
- 子任务没有 `requiredRole` 时不创建成员，返回 `no_required_roles`。
- 单个成员创建失败不会回滚已创建的子任务或其它成员；结果在 `autoProvision.skipped` 中包含 `provision_failed` 及错误码/消息。
- 自动创建结果包含每个职务的 `status`、`seatId`、`sessionId`、`bindingId`、`personaSource` 等；子任务结果包含 `requiredRole` 与 `autoProvisionedSeatId`。
- 本功能不改变任务职务、自动领取、完成汇报、评审和验收语义；没有配置新的持久化字段。

## 主控读取会话上下文

- 主控席位绑定的那个会话就是主控自己，它天然拥有自己的会话上下文。
- 当前 Matrix 工具不向主控暴露其他成员/其他席位会话的原始上下文；主控只能看到 Matrix 消息、任务、完成汇报、资料和任务看板。
- owner 的监控界面可以查看绑定会话最近的有界活动（公开活动），但这不等于主控 Agent 获得其它会话历史。
- 若需要主控读取成员会话历史，需要另设受控的只读工具和明确的权限/审计边界；本版本未开放。
