# Session Matrix

DeepSeek Harness 原生 Host + Web 插件（v1.10.0）。它把已有普通会话绑定为平级席位，由人工指定主控，发送定向消息，记录真实投递回执，并提供按项目隔离的多团体、运行配置中心、任务中心、任务拆分与“被取代”终态、主控全局看板、陈旧任务健康告警、超时告警清理、资料中心、关系中心、监控中心、主控自动派单、任务页“创建并分派”、任务拆解自动创建成员、职务匹配的成员领取、完成汇报回流、自动评审流转、DSH Timeline 任务只读映射、会话内只读“任务”入口和在线一键热更新。一个团体只处理一个项目：项目目录、会话、任务、资料、消息、评审和自动扫描都相互独立。

v1.10.0 增加**拆解时自动创建成员**：主控调用 `matrix_task action=split` 时可设置 `autoProvision:true`，Host 按子任务 `requiredRole` 自动创建并绑定缺失成员；已有已绑定同职务成员直接复用，已有未绑定同职务席位直接创建会话并绑定，已有接管席位/主控席位/带继承目标席位的父任务跳过。子任务可带 `persona` 与 `agentPreset`，否则生成职务人设；每次拆分最多新建/绑定 8 个成员。自动创建的成员仍是独立普通 DSH 会话，不是子 Agent。详见 `docs/AUTO-PROVISION-v1.10.0.md`。

v1.9.0 增加**职务领取与完成汇报回流**：任务可声明 `requiredRole`，成员按席位标签/职务领取，`matrix_state.claimableTasks` 只列出当前可领取任务；成员在任意已绑定活动轮次即可手动领取，不再要求主控发 Matrix 消息锚点。成员提交 `review` 时必须附带 `report` 正文，汇报直接写入任务并出现在任务看板、会话任务入口和评审席通知中，主控无需转发。详见 `docs/ROLE-REPORT-v1.9.0.md`。

v1.8.1 重新设计**会话内“任务”入口**：将工作区/团体/模式/只读信息合并进紧凑页头；当前会话负责和本组进度改为双列摘要；主控关注项改为无嵌套卡片的统计行；任务流程改为三个活跃泳道 + 全宽“完成”折叠带，同时保留四个阶段语义；任务卡优先显示标题、移除与泳道重复的状态标签、压缩更新时间；使用具名容器查询适配实际会话宽度，并验证深色、浅色和手机宽度。Host API、权限、工作区范围、只读语义均不变。详见 `docs/SESSION-TASK-ENTRY-REDESIGN-v1.8.1.md`。

v1.8.0 增加**会话内“任务”入口**：在普通会话头部 View 标签行注册只读“任务”页，按当前 DSH 工作区只展示绑定团体的任务，并呈现当前会话职责、本组进度和四阶段流程；未绑定、无工作区、无团体、团体无任务均有提示。v1.8.0 还增加 **Matrix 任务与 DSH Timeline 的只读映射**：任务可保存 `externalRefs: [{ system:"dsh-timeline", sessionId, treeId, taskId }]`，由 owner 或自动模式主控显式写入；Host 在 bootstrap、`matrix_state`、`matrix_board` 和任务卡中通过 DSH 非激活 Session 投影读取 Timeline 任务的标题/状态，保存的引用不包含派生结果，也不向 Timeline 反写。只允许当前团体有效绑定会话，同一 Timeline 任务最多关联一个 Matrix 任务；读取失败逐引用显示原因，Timeline 任务完成不会自动验收或关闭 Matrix 任务。详见 `docs/TIMELINE-MAPPING-v1.8.0.md`。

v1.7.1 修复 **DSH 0.3.0-rc.2 成员会话损坏**：DSH 新校验要求 `developer/message` 位于已打开的 turn/step 内，空闲会话创建时写入的人设消息会让成员会话在升级后无法恢复。自 v1.7.1 起 persona 保存在席位状态中，并随每条 Matrix 消息封套投递，不再写入合成 developer/message。已经损坏的旧成员会话需要解绑并换绑到新建的普通会话。

v1.7.0 增加**任务终态、主控全局看板与陈旧清理**：主控 `matrix_state` 返回当前团体的全局摘要与未完成/在办/待验收/陈旧/疑似覆盖分节，并可用新只读工具 `matrix_board` 按状态、席位、未分派和 stale 筛选（仅主控、仅当前团体）；任务新增 `superseded` 终态，记录原因、替代任务、操作者与时间，不再计入在办、不阻塞 claim/auto-claim，依赖按已了结处理；`activeAssignment` 修正为只对非终态任务为 true，并新增 `activeWork` 区分当前在办；超过 `staleTaskMs`（默认 12 小时）无报告/进展或疑似被后续任务覆盖时给出派生健康告警，但**不会自动关闭任务**；监控中心与任务页可见并支持主控/owner 显式“标记被取代”。此外 owner 可为已绑定席位编辑 persona（追加现有会话 developer message，不重建会话），任务成果可引用项目目录内文件并记录服务端 SHA-256。

v1.6.1 进一步降低启动/刷新负载：Web 端 bootstrap 使用**紧凑快照**（消息只保留界面必需字段和最近 4 条回执，链只保留状态/熔断，任务去除未展示的历史与阶段字段），事件详情按需请求 `/messages/:id` 的完整回执；生产快照体积由约 593 KB 降至约 321 KB。

v1.6.0 修复插件启动/刷新慢与异常，并升级为**在线一键热更新**：DSH 会话列表增加短时缓存与单飞合并（并监听 DSH 会话创建/移除/状态事件立即失效缓存），分屏快照并行读取并按会话缓存，概览不再读取分屏快照（仅在“实时分屏/专注”按需读取）；升级状态短时缓存并与快照并行查询；Host 并行加载团体；客户端刷新单飞合并、30 秒超时并忽略其他团体的变更通知。页头可直接“一键热更新”，DSH HMR 热替换宿主与前端模块且不整页刷新，自动恢复 Session Matrix 面板、当前页签和监控模式；前端模块未自动热替换时 8 秒后提供“刷新页面”回退入口。

v1.5.5 重新优化**监控页的自动等待队列**：队列面板改为结构化分组，按目标展示 FIFO 顺序、队列摘要（总数/已冻结/等待空闲/目标数/控制模式）、逐条状态与冻结原因、长文本四行折叠与“展开全文/收起”、仅自动模式队首冻结项可“人工放行”，超过 6 条可展开全部。API 与放行语义不变。

v1.5.4 重新优化**监控页面**：新增监控中心工具栏、运行摘要和概览/实时分屏/专注模式切换；分屏席位选择区和专注控制区改为结构化控制卡；保留 Agent 网络、协作泳道、协作任务、事件检查、实时分屏、专注和所有席位操作。

v1.5.3 重新优化**关系页面**：关系中心工具栏、席位摘要、席位目录/搜索/筛选、改进关系图与图例、结构化选中席位详情和最近定向消息；保留席位选择、打开专注、原生会话、发消息和显式主控关系语义。

v1.5.2 重新设计**资料页面**：资料中心工具栏、状态摘要筛选、搜索、默认折叠的发布面板（发布共享文本/上传文件）、共享资料列表、选中资料详情与按版本倒序的修订历史；保留发布、追加、查看、下载、撤回文档/修订等原有操作。

v1.5.1 重新设计**任务页面**：任务中心工具栏、状态摘要筛选、搜索、列表/看板视图切换、默认折叠的“新建任务”面板、任务卡状态徽标和空状态；默认列表在宽屏为双列卡片，窄屏为单列。原有任务创建、依赖、分派/重派、验收/退回、拆分、成果和超时告警操作保持不变。

v1.5.0 增加**主控成员创建**：主控在自动模式下可以调用 `matrix_member`，按任务需要创建独立普通 DSH 会话（优先附加到当前项目 Workspace，否则使用项目目录 cwd），绑定为新的成员席位，并写入持久人设。persona 保存在席位状态中，并随 Matrix 消息封套投递（v1.7.1 起不再写入合成 `developer/message`）；新会话标题使用席位名称，可选指定 DSH `agentPreset`。只有主控可创建；标签必须唯一；人设最长 8000 字符；工具不派发任务、不修改现有席位/会话、不改变默认模型或配置。

v1.4.1 重新设计配置页：增加“配置中心”工具栏、当前团体的分组侧栏、真正的开关控件、未保存计数与分组脏点、紧凑双列字段、“已同步”状态、保存按钮仅在存在修改时可用，以及“重新载入”丢弃草稿。配置页按自动调度/自动链预算/内容与附件/超时告警四个分区切换，保留原有 `limits.update` / `limits.reset` API 和全部配置语义。

v1.4.0 增加**配置中心**：每个团体可持久化自动领取/自动评审/超时告警开关、自动并发、队列上限、自动链预算、消息/资料/附件限制和超时阈值。Session Matrix 新增“配置”页签，owner 可保存、恢复默认和重新载入；配置写入当前团体的 `state.limits`，不重载插件、不重启 DSH、不改变控制模式。配置按团体隔离；已有自动链保留创建时的跳数/消息/轮次/窗口预算。

v1.3.1 修复“任务已经验收通过但仍停留在待复核列”的状态流转：owner 或评审席验收通过后任务立即进入 `done`；Host 初始化会把历史上 `acceptance=accepted` 但尚未完成的任务迁移为完成；重派/分派被验收或待复核任务时会重新打开工作状态并等待新的验收。任务卡对已验收任务禁用状态下拉，保留“退回”入口；用户可见文案改为“验收通过后自动完成”。同时修复快照读取的并发一致性问题：bootstrap 在返回前深拷贝任务等可变状态，避免出现“旧状态 + 新自动指派”的混合视图。

- 目标版本：DSH `0.3.0-rc.2` 与 `0.4.0-alpha.1`（`engines.dsh: ^0.3.0-rc.2 || ^0.4.0-alpha.1`）
- 运行环境：DSH Web composition（Host 插件加 Client web 模块）
- 首版默认：**人工控制**
- 除主控在自动模式下显式调用 `matrix_member` 创建成员会话外，不创建会话；不使用子 Agent、子会话、Fork、Agent Teams 或 Workflow。
- 不把 DSH 的“使用智能体团队”（子代理 Team）当作 Matrix 团体；Matrix 团体是项目级协调边界。
- 不修改 DSH 核心、默认模型或 Agent 预设。
- 不处理审批和用户回答；不会自动批准操作或自动替人答题。

## 功能范围

- 按 ID 绑定已有普通顶层会话；主控在自动模式下通过 `matrix_member` 创建并绑定带预设人设的新会话；换绑；解绑；人工指定/取消主控。主控创建的新会话是独立普通顶层会话，不是子 Agent。
- 多团体：owner 可创建、编辑、归档和恢复团体；每个团体有独立项目目录、矩阵、席位、绑定、任务、资料、消息、评审与自动调度。拓扑上 `MatrixHub` 为每个团体持有独立 `MatrixService`，会话工具与 owner 命令按绑定或 `groupId` / `matrixId` 路由。成员会话只能绑定到本项目目录内的会话，一个会话同时只能属于一个团体。
- 运行配置：每个团体内独立保存 `state.limits`；`limits.update` 部分更新、服务器校验字段类型/范围/附件读取上限矛盾，`limits.reset` 恢复默认；`autoClaimEnabled`、`autoReviewEnabled`、`taskTimeoutAlertsEnabled` 控制对应扫描；配置页提供配置中心工具栏、分组侧栏、开关、未保存计数、分组脏点、已同步状态和 390px 响应式布局，并显示环境变量硬关闭警告。详见 `docs/DETAIL.md`。
- 主控、成员与只读共享资料。
- 人工通过 Matrix 发送消息；主控/成员调用 `matrix_send` 发送跨会话消息，使用 `session-matrix` 来源，不伪装成用户。
- 消息证据回执：已交给 DSH、已入收件箱、已取走、已写入会话记录、轮次结束、要求核对。轮次结束不等于任务完成。
- 人工控制、接管席位、普通停止（保留队列）、服务端签发且限时一次性的清队确认。
- 消息链跳数/消息数/唤醒预留/并发的保守限制和熔断；矩阵滚动窗口按外调前持久化的实际投递预留时间计数，不按 `createdAt`，实际轮次另计。
- 任务：依赖分派、主控工具分派/重派、人工验收与评审席验收、旧指派保留、任务拆分为子任务、共享资料版本的成果引用、DSH Timeline 只读外部引用、入队/开始/执行三段超时告警（仅告警）。任务中心支持状态摘要/筛选、搜索、列表与看板切换和折叠的“新建任务”面板；任务卡保留全部操作。主控创建任务时可显式传 `seatId`；未传且 `autoDispatch` 不为 `false` 时，服务器按标题前缀唯一匹配已绑定的非主控席位并立即派单。owner 可在任务页选择席位“创建并分派”，也可“仅创建”。自动模式下，Host 每 5 秒检查未分派、依赖已满足的待处理任务，把这些任务自动交给空闲成员；标题/显式目标席位优先，否则在空闲成员间轮转。每个成员最多一个在办执行任务（待复核不占执行名额）。任务进入 `review` 后，Host 自动通知评审席；评审席确认后任务自动置为 `accepted` 并完成（`status=done`），依赖任务可被自动领取；owner 可随时人工验收，验收通过后任务进入完成列，owner 仍可退回或重派。owner 或主控可把一个顶层任务拆成 2–20 个子任务；子任务继承依赖、独立分派和验收，父任务汇总进度并在所有未取消子任务完成或验收后自动完成。拆分只支持一层，父任务容器不接受直接分派、领取、报告或验收。
- 资料：不可变文本修订、附件上传下载、修订/文档撤回、绑定会话通过只读工具访问文本资料和有上限的文本附件。资料中心支持状态摘要/筛选、搜索、折叠发布面板、资料库列表、选中资料详情和修订历史；保留全部原有操作。
- 关系中心：席位摘要、席位目录、搜索/状态筛选、主控/成员/未绑定/人工接管图例、选中席位事实卡、人设、绑定会话、最近定向消息和“打开专注/原生会话/发消息”操作；关系图与席位目录同步选择。
- 监控中心：席位/运行中/会话用量/事件/任务/队列摘要、概览/实时分屏/专注模式切换、分屏席位选择卡和专注控制卡；保留 Agent 网络、协作泳道、协作任务筛选/搜索、事件检查及队列/待核对操作。
- 绑定会话工具：`matrix_state`、`matrix_board`、`matrix_send`、`matrix_task`、`matrix_doc`、`matrix_member`；主控可创建、分派、重派、拆分和标记被取代任务，也可在直接会话中没有 Matrix 消息锚点时创建自动链根来派单（`matrix_send` 仍要求当前轮次已有 Matrix 消息）；主控还可在自动模式下用 `matrix_member` 创建带人设的成员会话；成员可在 Matrix 消息触发的轮次中调用 `matrix_task action=claim` 领取未分派任务（不指定 taskId 时取其可领取的最早任务），也可报告自己当前任务；被指定的评审席可通过 `matrix_task action=accept` 验收 `review` 任务，验收后任务自动完成；owner 仍可人工验收或退回。主控拆分使用 `matrix_task action=split` 和 2–20 个 `subtasks`，可带 `autoProvision:true` 自动创建缺失职务成员；owner 使用 `task.split` 命令或任务卡“拆分为子任务”。主控 `matrix_state.tasks[]` 的 `activeAssignment` 只表示非终态指派，`activeWork` 才是当前会阻塞领取的在办；主控额外看到当前团体 `board`，成员仍只看到自己的任务和职务匹配的可领取任务。`matrix_task action=supersede` 与 owner `task.supersede` 需要原因，可关联 `replacedBy` 替代任务；`matrix_task action=report` 的 `artifactRefs` 支持 `{kind:"file", path}` 工作区文件引用。
- 自动等待队列：同目标自动消息持久化排队；放行前复核双方绑定/版本/角色/接管/控制版本/链预算并发；人工/席位接管冻结；换绑不改投；恢复自动或重启后不会自动放行，须逐条 `queue.release { messageId }`（带当前 `controlEpoch`）。监控页按目标分组展示 FIFO 队列、冻结原因和逐条状态；长文本可折叠展开；只有自动模式下已冻结的队首消息提供“人工放行”。
- 原生 Web 页面：侧栏入口、监控中心（概览/实时分屏/专注）、任务中心、资料中心、关系中心、配置中心。
- 会话内“任务”入口：普通会话头部 View 标签行提供只读“任务”页；只按当前 DSH Workspace 展示绑定团体的任务，呈现当前会话职责、本组进度和四阶段流程。v1.8.1 重新设计为紧凑页头、双列摘要（当前会话负责 + 本组进度）、三列活跃泳道 + 全宽完成折叠带；任务卡优先显示标题，去掉与泳道重复的状态标签，并支持深色、浅色、桌面和窄屏。未绑定、无工作区、无团体、团体无任务和归档状态各自有明确提示；任务入口不写 Matrix 状态、不发送消息、不唤醒会话。详见 `docs/SESSION-TASK-ENTRY-v1.8.0.md` 与 `docs/SESSION-TASK-ENTRY-REDESIGN-v1.8.1.md`。
- 在线一键热更新：页面顶部显示当前版本和可用更新；发现更新时页头直接提供“一键热更新”，也可打开“版本与在线热更新”对话框查看发布清单、版本、tarball 与 SHA-256 后一键安装。安装前只读校验包名、版本、路径和 SHA-256；Host 通过 DSH `pluginManager.installBundle()` 安装并热替换插件。启用 HMR 时，宿主插件与前端模块自动热更新，不需要重启 DSH 或整页刷新；Session Matrix 面板、当前页签和监控模式会自动恢复，并显示“已更新到 vX（DSH 未重启）”。如果前端模块没有自动热替换，8 秒后页面提供“刷新页面”回退入口；没有 HMR 的 profile 会报告需要重启。发布源为当前 `file:` 安装 tarball 所在目录的 `session-matrix-release.json`，registry 包通过 `listVersions()`/`updateBundle()` 检查与更新。升级管理器不直接修改默认模型；但安装完成后插件会重新组合，Session Matrix 重启初始化会把自动模式恢复为 `manual`、把未完成自动投递标为 `uncertain` 并冻结排队消息；应在自动调度空闲时升级，或升级后由 owner 恢复自动并逐条放行。
- 仪表盘布局：左上 **Agent 网络**（主控与成员节点、运行态、tokenUsage 用量构成、点击节点切换下方操作栏）；右上 **跨 Agent 协作**（泳道时间轴、搜索、最新/最早对照、点击标记联动事件详情）与 **协作任务**（状态页签、计数、搜索）；底部 **事件检查**（消息/回报/委派类型、来源筛选、搜索、发送方/接收方、完整回执链）。
- 宽屏布局：内容容器用 `width:100%` 与 `clamp(1500px, 90vw, 2400px)` 自适应；Agent 网络节点、协作泳道和任务列表随左/右栏伸展，四窗仍为两列，1000px 以下及 390px 窄屏保持单列无横向溢出。
- 仅 owner 可访问 HTTP、上传、配置命令与 WebSocket；跨会话工具按活动绑定和角色授权。

## 重要行为

1. **绑定不唤醒。** 看概览、打开分屏、查看历史不会发送消息或恢复会话。只有明确发送才可能调用 DSH 的用户消息或唤醒路径。
2. **主控只是插件角色。** 会话的模型、系统作用域内的工具和提示由插件临时赋权，会话之间不共享历史。主控不能读取成员的原始会话日志。
3. **切换主控、接管或换绑主控回到人工控制。** 换绑不会把待发消息转给新会话，也不会自动指定新主控。
4. **已受理的输入不能撤回。** 超过 Matrix 提交点的消息即使随后接管或换绑也不会消失；需要另用 DSH 停止或清队。
5. **同目标自动消息进入持久化 FIFO 队列。** 同时最多一条活动自动消息，其他自动发送进入 `queued`，默认每目标上限 8 条、总上限 32 条；人工接管/席位接管冻结队列，换绑只取消旧绑定队列而不改投。每次放行前复核双方活动绑定与版本、主控角色、接管、控制版本、链状态、预算和并发；恢复自动模式不会释放已冻结旧队列，必须逐条人工放行每目标队首。人工消息不进入此队列。
6. **外部调用前先持久化 dispatching 与滚动预算预留。** 立即发送、自动出队和人工逐条放行共用同一个持久化滚动预算。保存失败不会调用外部 followup，也不会消耗额度；调用结果不明（含重启后的 `uncertain`）不立即退还额度，重启保留窗口内有效预留。Host 在 dispatching/accepted/inbox/claimed 状态中断后恢复为 `uncertain`，只能凭 DSH 历史证据核对，不会自动重投。Host 重启会把控制模式恢复为人工。
7. **附件正文受控读取。** 文本类附件可通过 `matrix_doc` 读取最多 64 KiB 的 UTF-8 前缀；二进制返回元数据，含 NUL 的伪文本和已撤回版本拒绝。完整原件仍由人工在 Matrix 页面下载。
8. **任务超时只告警。** 入队/开始/执行三段各有持久化告警；不会自动取消、重派或代替评审席/owner 的验收决定。告警只描述当前活动指派：任务验收通过、完成、取消或重新分派后自动清理过期告警，历史事件仍保留在只追加审计中；Host 初始化会迁移清理已验收/完成/取消任务和已被替换指派上的历史告警。
9. **清队确认由服务端签发。** 确认绑定当前轮次、绑定版本、DSH 队列和 Matrix 自动队列快照，默认 60 秒过期且只能消费一次；快照变化必须重新确认。普通停止不会丢弃队列。
10. **自动派单目标明确或可唯一推断。** 主控 `matrix_task create` 优先使用显式 `seatId`；否则只在标题以某个已绑定、非主控、未接管席位标签开头且唯一匹配时自动派单。无匹配、歧义、依赖未满足、目标不可用或自动并发/配额限制时，任务保留为未分派，结果返回原因；但未分派任务仍可能被自动领取（见下一条）。owner 的“创建并分派”在创建前校验目标绑定和依赖，失败不会创建任务。主控不能把任务派给自己；验收权限属于 owner 与指定评审席。
11. **空闲成员自动领取。** 仅在 Matrix 自动模式下运行；条件是任务状态 `open`、无活动指派、依赖均已验收或完成，且目标成员已绑定、未接管、无在办执行任务、没有活动/排队 Matrix 消息、DSH 会话不在运行。标题或显式目标指定席位时只允许该席位领取；未指定时使用空闲成员。Host 以主控席位的自动链向成员发送带 `[自动领取]` 的任务消息，并把任务置为 `in_progress`；任务卡会标注“自动领取”，消息会写明职务并提示直接提交 review 汇报。成员手动 `claim` 可在任意已绑定成员活动轮次中调用（不再要求 Matrix 消息锚点），按职务匹配并只能领取指定给自己或职务匹配的任务；同职务任务优先自动领取，成员有在办任务时不能继续领取。隔离测试/运维可用 `SESSION_MATRIX_AUTO_CLAIM=0` 关闭 Host 自动领取扫描；生产默认开启。
12. **自动评审流转。** 仅在 Matrix 自动模式下运行。评审席由 owner 的 `reviewer.set { seatId }` 显式指定；未指定时按唯一非主控席位标签“审查”“审查席”“review”或“reviewer”自动识别，无法唯一识别时不自动通知。任务处于 `review` 且验收为 `pending` 时，Host 以主控席位的自动链向评审席发送带 `[自动评审]` 的任务摘要；每个任务版本只通知一次，目标忙时等待，不创建任务指派。评审席调用 `matrix_task action=accept` 后，Host 将任务置为 `accepted`（`acceptedBy=reviewer`）并完成（`status=done`），依赖任务可在后续自动领取扫描中启动。成员仍只能回复主控；owner 可在任务卡退回已验收任务。隔离测试/运维可用 `SESSION_MATRIX_AUTO_REVIEW=0` 关闭自动评审扫描；生产默认开启。
13. **任务拆分与父任务汇总。** owner 的 `task.split` 或主控的 `matrix_task action=split` 把一个顶层任务拆成 2–20 个子任务。子任务带 `parentTaskId`/`subtaskOrder` 并继承父任务依赖；指定席位的子任务立即分派，未指定的保持未分派并可被自动领取。父任务成为容器：不能直接分派、重派、领取、报告或验收（返回 `task_has_subtasks`），自动领取/自动评审跳过父任务。全部未取消子任务完成或验收后，父任务自动置为 `done`/`accepted`（`acceptedBy=subtasks`），依赖任务可继续；已验收子任务被退回时父任务自动重开。拆分时原活动指派被替换（`supersededReason=split`），排队旧消息取消，已交付消息无法撤回；结果用 `uncancelledMessages` 提示。已取消的子任务不计进度。只支持一层拆分。
14. **一项目一团体。** 新团体必须提供已存在的绝对项目目录；项目目录在团体间唯一。绑定席位时只接受 cwd 等于该目录的普通顶层会话；一个会话同时只能在一个团体活动。每个团体有独立矩阵、任务编号、资料、消息、自动链、冻结队列、评审席和控制模式；冻结或归档一个团体不会阻塞另一个团体。owner 归档前必须没有活动/排队消息且绑定会话不在运行；归档团体只读，恢复后方可继续。现有单矩阵状态无损迁移为默认团体，并在所有活动绑定会话的 cwd 唯一一致时回填项目目录。每个团体仍使用自己的 `maxAutoConcurrent`；当前版本不提供跨团体总并发预算。
15. **运行配置按团体持久化。** 配置保存在当前团体的 `state.limits`，不写入 DSH 核心或 profile 配置。保存只更新该团体并提升 Matrix 修订号；自动领取、自动评审、超时告警开关以及并发、队列、消息/资料/附件和超时阈值用于后续扫描或操作。已有自动链保留创建时的跳数/消息/轮次/窗口预算。`SESSION_MATRIX_AUTO_CLAIM=0` / `SESSION_MATRIX_AUTO_REVIEW=0` 仍是 Host 级硬关闭，页面不能覆盖。
16. **主控创建成员。** 仅主控、自动模式、主控未接管时可调用 `matrix_member action=create`。席位标签在当前团体必须唯一；persona 必须非空且不超过 8000 字符；`agentPreset` 可省略，省略时使用 DSH 默认预设，指定时必须存在且未损坏。Host 先创建普通顶层会话，把 persona 保存在席位元数据中（v1.7.1 起不再写合成 `developer/message`；persona 随后续 Matrix 消息封套投递），把会话标题设为席位标签，然后创建席位与绑定并安装 Matrix 工具。项目目录匹配 DSH Workspace 时把会话附加到该 Workspace，否则使用项目目录 cwd。主控创建成员不派发任务、不修改现有席位/会话、不改变默认模型或配置；失败时会尝试归档刚准备的会话。`matrix_member action=presets` 可在主控会话中列出可用 DSH Agent 预设。
17. **终态“被取代”与在办语义。** 任务终态为 `done`、`cancelled`、`superseded`（以及 `acceptance=accepted`）。`matrix_task action=supersede`（主控，自动模式）或 owner `task.supersede` 仅对未完成叶子任务生效，必须填写 `reason`，可带 `replacedBy`（当前团体中另一个任务，不能是自身）；写入 `supersededAt`、`supersededBy`、`supersededBySeatId`、`supersededReason`、`replacedBy`、`supersededFromStatus` 与 `task.superseded` 审计。被取代任务不计 `activeWork`/`activeAssignment`，不阻塞成员 claim 或 Host 自动领取，依赖与父任务汇总按已了结处理；不代替评审席/owner 验收，不能 dispatch/reassign/claim/report/accept/split 或再次 supersede。`matrix_state` 中 `assigned` 表示历史指派，`activeAssignment` 表示非终态任务上的未 superseded 指派，`activeWork` 表示当前会阻塞领取的在办集合（`open`/`in_progress`/`blocked`、未被验收、非拆分父容器）。历史 done/cancelled/superseded 任务不得再显示为 active；待复核任务 `activeAssignment=true` 但 `activeWork=false`。
18. **主控全局看板与健康告警。** 主控的 `matrix_state` 返回当前团体的 `board.summary` 及 unfinished/activeWork/pendingAcceptance/stale/possibleCovered 分节；`matrix_board` 只允许主控读取当前团体，支持 `status`、`seatId`、`unassigned`、`stale`、`includeTerminal`、`limit`、`offset`。成员和评审席仍只看到自己权限范围和 `claimableTasks`，不返回全局 `board`，调用 `matrix_board` 返回 `permission_denied`。任务健康只做派生：有活跃指派且在办的任务超过 `staleTaskMs`（默认 12 小时，配置项，60 秒–7 天）无报告/进展产生 `no_progress`；后续同席位或同规范化角色前缀、标题至少有 2 个 token 重合的非取消/取代任务产生 `possibly_covered`。健康不会自动关闭、验收、重派或删除任务，只显示在主控摘要、`matrix_board`、监控中心“任务健康”和任务页“陈旧任务告警”；清理必须显式 supersede。
19. **owner 补写 persona。** `seat.persona { seatId, persona }` 只允许 owner。已绑定席位会更新席位 `persona`、`personaUpdatedAt`、`personaUpdatedBy`；v1.7.1 起 persona 随后续 Matrix 消息封套投递，不再向会话历史追加合成 `developer/message`；不创建、重建或重启会话。未绑定席位只保存元数据并返回 `personaApplied:false`。主控仍不能修改既有席位；关系中心与监控席位操作区提供 owner“编辑人设”入口。
20. **工作区文件成果引用。** `matrix_task action=report` 的 `artifactRefs` 和 owner `task.addArtifact` 接受 `{docId, revision}` 或 `{kind:"file", path}`。文件路径必须是当前团体项目目录内的相对路径；Host 拒绝绝对路径、`..` 逃逸、指向项目外的符号链接、目录和缺失文件，读取普通文件（不超过 `maxAttachmentBytes`）并记录规范化相对路径、`sha256`、`bytes`，不复制正文到任务或模型上下文；重复引用按路径+摘要去重。任务卡“添加成果”可选择资料修订和/或填写工作区相对路径。
21. **DSH Timeline 只读引用。** 任务 `externalRefs` 只保存 `{system:"dsh-timeline", sessionId, treeId, taskId}`，最多 8 条；owner 用 `task.setExternalRefs`/`task.create`，自动模式主控用 `matrix_task action=setExternalRefs`/`create` 写入。`sessionId` 必须是当前团体有效绑定会话；同一 Timeline 任务只能关联一个 Matrix 任务；冲突、格式错误、未绑定会话或陈旧版本被拒绝。读取使用 DSH `sessionController.projections` 非激活投影，按引用解析 `resolved` 标题/状态/优先级等展示字段，只存在于读取结果、不落盘；读取失败逐引用返回原因。Matrix 不写 Timeline、不唤醒会话；Timeline 任务完成不会自动验收或关闭 Matrix 任务，验收权仍归 owner/评审席。详见 `docs/TIMELINE-MAPPING-v1.8.0.md`。
22. **会话内只读任务入口。** 普通会话的 `conversation.view` 注册 id `session-matrix-tasks`、order 50、标签“任务”。Host 通过 `GET /session-matrix/api/v1/session-tasks?sessionId=` 读取：先按 DSH Workspace 注册表的 `sessionIds` 确定当前会话工作区，再以规范路径完全相等匹配团体，不做前缀匹配、不按名称或席位反推。当前会话只能通过该团体内的活动绑定确定主控/评审席/成员/未绑定角色；未绑定仍可看当前工作区团体任务。返回 `ready`、`no_workspace`、`no_group` 或 `archived`，不返回其他团体任务。接口和页面均只读，不写任务、不发送消息、不唤醒会话；实际任务范围、职责字段和提示见 `docs/SESSION-TASK-ENTRY-v1.8.0.md`。

23. **职务领取与完成汇报回流。** 任务可选 `requiredRole`（最多 80 个字符），按规范化席位标签匹配；显式 `seatId` 分派优先于职务。`matrix_state` 对成员/评审席返回 `claimableTasks`（依赖已满足、未分派、职务匹配；有在办任务或接管时为空），成员可在任意已绑定活动轮次调用 `matrix_task action=claim`，不需要 Matrix 消息锚点。自动领取和主控创建时的自动派单按 `requiredRole` 唯一匹配同职务席位。`matrix_task action=report` 新增 `report` 文本（最多 8000 字符）；成员提交 `review` 必须提供非空汇报，缺少时返回 `report_required` 且不先修改任务状态。汇报保存为 `task.reports`（最多 20 条），`latestReport`/`reportCount` 进入快照、看板、`matrix_state`、`matrix_board` 和会话任务入口；评审席自动通知携带最新汇报。任务页可设置职务、查看最新汇报与历史；会话任务入口仍只读，只展示职务、匹配的可领取任务和汇报。详见 `docs/ROLE-REPORT-v1.9.0.md`。

24. **拆解自动创建成员。** 主控在自动模式下调用 `matrix_task action=split` 时可设置 `autoProvision:true`，为带 `requiredRole` 且没有已绑定同职务席位的子任务创建或补绑成员（每次拆分最多 8 个）。已有已绑定同职务成员直接复用；已有同职务未绑定席位创建新会话并绑定到原席位；没有同职务席位则创建席位、独立普通 DSH 会话和绑定；被接管席位、主控席位、没有 `requiredRole` 的子任务和父任务已有显式目标席位的情况跳过。子任务可提供 `persona` 与 `agentPreset`，否则按职务、父任务和子任务标题/说明生成。创建失败不回滚已创建的子任务；结果在 `autoProvision` 中逐项返回成功/复用/跳过/错误。自动创建不等于自动审批；子任务仍通过正常职务匹配自动领取，验收仍归评审席/owner。详见 `docs/AUTO-PROVISION-v1.10.0.md`。

## 安装（隔离测试环境）

先构建并打包：

```sh
cd plugin
pnpm install
pnpm run build
pnpm run check
pnpm pack --pack-destination ../dist
```

在一个**专用测试 DSH profile**安装，不要指向生产 profile：

```sh
export DSH_HOME=/absolute/path/to/isolated-dsh-home
dsh --profile matrix-test --from-default-profile web --dump-config
dsh plugin --profile matrix-test add /absolute/path/to/local-dsh-session-matrix-1.10.0.tgz
dsh --profile matrix-test --no-open --host 127.0.0.1 --port 0
```

也可以用不带 `.tgz` 的插件目录绝对路径安装；本地目录链接不会安装该目录自己的 `dependencies`，这种安装方式需在插件目录先运行 `pnpm install --prod`，或安装打包后的 tarball。

安装完成后打开 DSH Web UI，左侧出现 **Session Matrix** 入口；普通会话头部的 View 标签行还会出现只读 **任务** 标签。浏览器会自动加载 `client.js`，Host 的 owner-only API 注册在 `/session-matrix/api/v1`，只读事件流为 `/session-matrix/api/v1/stream`。

首版在插件页面内创建矩阵（或直接创建项目团体）、新增席位，然后粘贴已有普通会话 ID 进行绑定；指定主控后点击“恢复自动”才会允许会话工具自动收发。创建项目团体时会为该目录创建独立矩阵和初始席位；页面顶部可切换团体，编辑名称/项目目录，归档或恢复团体。

## 卸载

在隔离测试 profile 中：

```sh
dsh plugin --profile matrix-test remove @local/dsh-session-matrix
```

在支持 DSH HMR 的 profile 中，在线卸载会立刻移除插件路由、客户端入口、WebSocket 和活动会话的 Matrix 工具，不需要重启；DSH 会话本身以及会话日志不会因卸载而删除。插件存储域中的协调数据默认保留；删除插件目录或 profile 不会删除 DSH 会话。测试环境如需清空全部数据，直接删除整个隔离的 `DSH_HOME` 即可。

## 数据与接口

- 存储：插件的 `dsh_session_matrix` 存储域，一个带版本的注册表 `groups` 和每个团体的独立状态聚合；默认团体继续使用 `current` key 以兼容旧数据，新团体使用 `group:<groupId>` key。
- 重置/卸载不改变 DSH 会话。
- API：`/session-matrix/api/v1/bootstrap`（可带 `?groupId=`）、`GET /session-tasks?sessionId=`（当前会话工作区团体的只读任务入口）、`POST /commands`（命令可带 `groupId` 或 `matrixId`）、`GET /operations/{id}`、`GET /docs/{docId}/revisions/{rev}`、`PUT /uploads/{id}`、WebSocket `/stream`。
- 团体管理命令：`group.create`、`group.update`、`group.archive`、`group.restore`、`group.list`；团体操作记录在注册表中并幂等。普通命令带 `operationId` 幂等；重复同载荷返回原结果，同 ID 异载荷拒绝；操作进行中拒绝并查操作。控制、绑定和任务变更带版本检查。
- WebSocket 只推送修订变化通知和已授权会话活动；客户端收到变化后重新拉取快照，缺失时重新同步。

## 测试与证据

- Host 单元/专项测试：`node --test tests/*.test.mjs`（147 项，含多团体迁移/隔离/项目绑定/归档、自动派单、无锚点派单、组合创建、自动领取、依赖门禁、成员 claim、自动评审流转、评审席验收、任务拆分与父任务汇总、超时告警清理、验收即完成、历史迁移、配置校验/持久化/重置/开关、主控创建成员权限/人设/绑定/审计/自动领取路径、桥接会话创建与 persona 注入、会话列表缓存/失效/失败回退、分屏并行缓存、按需分屏、升级状态缓存、紧凑快照/按需回执，以及 v1.7.0 superseded/activeAssignment/主控全局 board/matrix_board/健康派生/跨团体隔离/seat.persona/工作区文件 SHA-256，v1.8.0 Timeline 只读引用与会话任务入口的工作区隔离、职责判定、空状态和只读回归）
- Web UI 渲染测试：`cd ui-test && node --test *.test.mjs`（20 项 jsdom；包含配置页加载与保存请求、拆分弹窗与父/子任务卡片、自动等待队列分组/展开/放行、刷新单飞合并、按需分屏快照、紧凑消息按需加载完整回执、任务健康/被取代清理、关系页编辑人设、成果文件 modal，以及会话任务入口的成员/评审/未绑定/无团体/无任务/无工作区；不是实际浏览器截图测试）
- 真实隔离环境 E2E：`node scripts/e2e.mjs`（26 步，含主控直接会话自动派单；该历史脚本显式设置 `SESSION_MATRIX_AUTO_CLAIM=0`、`SESSION_MATRIX_AUTO_REVIEW=0`，避免自动调度影响旧场景）
- 真实隔离成员自动领取验收：`node scripts/auto-claim-acceptance.mjs`（3 步：创建隔离会话/席位、自动领取定向与通用任务、依赖验收后由审查席位领取；测试辅助服务显式设置 `SESSION_MATRIX_AUTO_CLAIM=1`、`SESSION_MATRIX_AUTO_REVIEW=0`）
- 真实隔离自动评审验收：`node scripts/auto-review-acceptance.mjs`（3 步：真实 DSH 任务进入 review、Host 自动通知评审席并由评审席工具验收且任务进入 done、验收后依赖任务自动领取；测试辅助服务设置 `SESSION_MATRIX_AUTO_REVIEW=1`）
- 真实隔离任务拆分验收：`node scripts/split-acceptance.mjs`（5 步：owner 拆分并分派子任务、子任务 review、Host 自动通知并经评审席验收、父任务汇总完成、依赖任务自动领取、主控工具拆分并替换原指派）
- 真实隔离多团体验收：`node scripts/group-acceptance.mjs`（5 步：两个项目团体、独立项目目录/会话、跨团体绑定拒绝、任务与资料隔离、各团体自动领取、空团体归档/恢复）
- 真实隔离主控创建成员验收：`node scripts/member-provision-acceptance.mjs`（4 步：项目和主控/观察席位准备、主控通过 `matrix_member` 创建独立会话并绑定/写标题/写人设/挂 Workspace/安装工具、非主控创建被拒绝、新成员接收真实任务并通过 Matrix 工具报告）
- 真实进程中断：`node scripts/dispatch-interruptions.mjs`（2 个场景）
- 真实 Chromium 四窗/窄屏验收：`node scripts/browser-acceptance.mjs`（9 步；覆盖监控中心工具栏/模式、任务中心、资料中心、关系中心、创建面板和 390px 监控/任务/资料/关系页检查）
- 真实 Chromium 会话内“任务”入口验收：`node scripts/session-task-entry-acceptance.mjs`（5 步：3 个隔离工作区、深色/中等/手机宽度、35 任务密集场景；验证 View 标签、职责/进度/流程、无任务提示、无团体提示、创建团体项目目录预填和窄屏无横向溢出）
- 真实 Chromium 宽屏/窄屏布局验收：`node scripts/layout-acceptance.mjs`（1575、1920、2560、3440、390px）
- 真实 Chromium 仪表盘预览：`node scripts/dashboard-preview.mjs`（5 条消息、5 个任务、2 份资料）
- 真实 Chromium 配置页验收：`node scripts/config-acceptance.mjs`（3 步：安装候选 tarball 并创建矩阵、切换四个分组合并编辑并发与自动领取开关/保存 API 回读/恢复默认回读、390px 无横向溢出）
- 真实在线一键热更新验收：`node scripts/upgrade-acceptance.mjs`（v1.7.0 → 合成 v1.7.1；验证同一页面在 DSH HMR 热替换后显示新版本、面板自动恢复、无整页刷新且 Matrix 状态保留；本轮未对生产执行）
- v1.10.0 测试与打包证据目录：`evidence/v1.10.0/`（Host/UI 日志、真实隔离 auto-claim/auto-review 验收与包冒烟）；历史结果：`evidence/v1.8.0/`、`evidence/v1.7.0/`、`evidence/v1.7.1/`、`evidence/v1.6.1/`、`evidence/v1.6.0/`、`evidence/v1.5.5/`、`evidence/v1.5.4/`、`evidence/v1.5.3/`、`evidence/v1.5.2/`、`evidence/v1.5.1/`、`evidence/v1.5.0/`、`evidence/v1.4.1/`、`evidence/v1.4.0/`、`evidence/v1.3.1/`、`evidence/v1.3.0/`、`evidence/v1.2.12/`、`evidence/v1.2.11/`、`evidence/v1.2.10/`、`evidence/v1.2.9/`、`evidence/v1.2.8/`、`evidence/v1.2.7/`、`evidence/v1.2.6/`、`evidence/v1.2.5/`、`evidence/v1.2.4/`、`evidence/v1.2.3/`

上述脚本在独立的临时 `DSH_HOME` 中安装候选 `1.10.0` tarball，并由测试辅助插件创建普通测试会话；测试模型是确定性的脚本化提供者，不是生产模型。v1.10.0 本轮实际运行 Host 全套、UI 全套、构建/检查、v1.10.0 安装包冒烟，以及真实隔离 DSH 0.4.0-alpha.1 下的 member-provision、auto-claim 与 auto-review 验收；未重跑真实 Chromium 浏览器验收，历史浏览器/热更新/配置页脚本作为可选回归保留。本包的隔离验收没有修改生产默认模型和 Agent 预设，也没有安装到当前生产 web profile。

## 未在本次内容中验证的项目

- 真实生产模型的行为与稳定性；E2E 与浏览器验收使用确定性脚本化测试模型。
- 非 Owner 使用测试专用 DSH 凭据 provider 创建真实 `share-viewer` Peer，不是生产外部身份提供方登录链路。
- 浏览器验收为真实 headless Chromium 自动化（桌面与 390px 窄屏），不是人工视觉、真机触摸、无障碍或多浏览器组合签收。
- 进程在发送临界点被硬杀的全部状态组合；已做两个真实调度临界点、既有真实收件箱临界点、普通/异常重启和单元快照模拟。
- 任务入队/开始阶段只由单元覆盖，真实 E2E 覆盖执行阶段；超时只告警，没有自动重派。
- 主控自动派单只做唯一标题前缀匹配或显式 `seatId`，不做模糊意图推断；依赖未满足时该路径不会自动重试，但 v1.2.9+ 的空闲成员自动领取会在依赖满足后继续检查仍在未分派状态的任务。
- 自动评审必须在矩阵中解析出唯一的非主控评审席；无法唯一识别时不通知、不自动验收。评审席 Agent 必须实际调用 `matrix_task action=accept`；Host 不会代替评审席作决定，owner 仍可人工验收或退回。
- 任务拆分只支持一层；父任务由子任务自动汇总，不能直接被分派或验收。拆分时无法撤回已交付给原负责人的旧父任务消息；被替换的原负责人对父任务报告会收到 `task_has_subtasks`。
- 成员完成任务后通过 `matrix_task report` 直接写回任务看板并触发评审通知；成员仍只能回复主控，不能直接互发消息；v1.2.12 只修复过期超时告警清理，没有放开成员互发、主控定时巡检或自动派生独立审查任务。
- 多团体验收覆盖两个真实项目目录、两个团体、跨团体绑定拒绝、任务/资料隔离和独立自动领取。没有做跨团体全局自动总并发、多 Host、团体删除或多项目压力测试；归档仅支持保留数据的只读归档/恢复。
- 配置仅覆盖当前团体的运行参数；不提供跨团体统一配置、profile/cordis 配置写入、配置导入导出或配置历史版本回滚。修改自动链预算不回溯改写已有自动链。
- 主控创建成员依赖当前团体的项目目录和 DSH 的会话/Workspace 服务；主控不能在手动模式或已被 owner 接管时创建，也不能在团队没有项目目录时创建。主控写入的 persona 作为会话历史中的 developer message 保留；v1.7.0 只提供 owner `seat.persona` 补写入口，仍不提供主控运行时修改已有席位人设的单独工具。主控创建会话使用 DSH 默认模型，当前不为主控提供按成员覆盖模型的参数。
- 在线卸载只在隔离单 Host 的 HMR 路径验证；未覆盖多 Host、远程传输或生产 Profile。
- 附件读取只覆盖有上限的 UTF-8 文本；PDF、图片 OCR、压缩包和任意二进制不读取。
- 队列、历史分页和并行任务没有做生产规模或多 Host 压力测试。
