# Session Matrix

DeepSeek Harness（DSH）的原生 Host + Web 插件：把独立的普通 DSH 会话绑定为平级席位，在一个项目内协调席位、消息、任务、资料和评审。

当前版本为 **v1.10.0**，插件包名为 `@local/dsh-session-matrix`（`private: true`，未发布到 npm）。

> 本仓库是源码仓库，包含插件源码、Host/UI 测试、隔离验收脚本和插件文档。生产环境使用的 `evidence/`、本机 DSH profile、运行数据、构建产物和 tarball 不包含在仓库中；历史生产部署记录和内部运维资料也不包含在仓库中。

## v1.9.0 新增

- 任务新增可选 `requiredRole`，按席位标签匹配负责职务；任务页“新建任务”和“设置职务”可配置，主控 `matrix_task` 与 owner `task.create/update/split` 也可配置。
- `matrix_state.claimableTasks` 列出成员当前可领取任务；成员手动 `claim` 不再要求 Matrix 消息锚点，按职务、依赖和在办状态判定。自动领取与主控自动派单同样匹配职务。
- 成员提交 `review` 时必须填写 `report` 完成汇报；汇报保存为 `task.reports`（最多 20 条），直接进入任务快照、主控看板、`matrix_state`、`matrix_board`、任务页、会话内任务入口和评审席自动通知。
- 任务页显示负责职务、最新汇报和汇报历史；会话内任务入口显示职务、最新汇报和职务匹配的可领取提示，仍保持只读。
- 同时支持 DSH `0.3.0-rc.2` 与 `0.4.0-alpha.1`。详细说明见 [docs/ROLE-REPORT-v1.9.0.md](docs/ROLE-REPORT-v1.9.0.md)。

## v1.10.0 新增

- 主控 `matrix_task action=split` 可设置 `autoProvision:true`，按子任务 `requiredRole` 自动创建或补绑缺失成员；已有已绑定同职务成员复用，已有同职务未绑定席位创建会话并绑定，每次拆分最多 8 个新成员。
- 子任务可提供 `persona` 与 `agentPreset`；创建失败不回滚已创建的子任务。自动创建的成员仍是独立普通 DSH 会话，不是子 Agent；子任务继续走职务匹配自动领取。
- 兼容 DSH 0.4 工作区：会话工作区目录从 `defaultEnvironmentId` / `environments.mainDirectory` 解析；同时保留 DSH 0.3 的 `workspace.path`。
- 详细说明见 [docs/AUTO-PROVISION-v1.10.0.md](docs/AUTO-PROVISION-v1.10.0.md)。

## 功能

- **多团体**：一项目一团体；每个团体拥有独立的项目目录、席位、绑定、任务、资料、消息、评审和自动调度。支持团体归档与恢复。
- **席位与绑定**：绑定已有的普通顶层 DSH 会话，区分主控、评审席和成员；支持换绑、解绑、接管，以及人工控制和自动控制模式。主控在自动模式下可通过 `matrix_member` 创建独立普通会话并绑定为成员。
- **定向消息与回执**：人工或 `matrix_send` 发送跨会话消息；记录“已交给 DSH、已入收件箱、已取走、已写入会话、轮次结束”等真实回执。同目标的自动消息进入持久化 FIFO 队列，支持逐条人工放行；重启后结果不明的消息标记为 `uncertain`，不自动重投。
- **任务中心**：任务依赖、分派/重派、成员领取、提交报告、评审与验收、任务拆分、成果引用、被取代终态、陈旧健康告警和主控全局看板；支持自动派单、成员自动领取、自动评审流转。任务可声明负责职务 `requiredRole`，成员按席位职务领取；成员提交 `review` 时必须附带完成汇报，汇报直接回流任务看板与评审席通知，无需主控转发。
- **资料中心**：不可变文本修订、附件上传下载、修订撤回、版本历史和会话只读访问。任务可引用工作区文件，由 Host 记录 SHA-256 与字节数。
- **DSH Timeline 只读映射**：任务可关联 Timeline 任务，Host 通过非激活投影读取标题和状态；不写入 Timeline、不唤醒会话、不会因 Timeline 完成而自动验收任务。
- **Web 界面**：监控中心、任务中心、资料中心、关系中心、配置中心和项目团体管理。
- **会话内“任务”入口**：普通会话头部的 View 标签行提供只读“任务”页；按当前 DSH 工作区的精确路径匹配团体，展示当前会话职责、本组进度和任务流程。未绑定、无工作区、无团体和归档状态都有明确提示。
- **在线热更新**：发布清单支持版本、tarball 和 SHA-256 校验；DSH 启用 HMR 时可通过插件管理器在线替换 Host 与前端模块。
- **权限与边界**：HTTP、上传、配置和 WebSocket 仅 owner 可访问；插件不修改 DSH 核心、默认模型或 Agent 预设，不使用子 Agent、子会话或 Workflow。

完整行为说明见 [docs/PLUGIN.md](docs/PLUGIN.md)，详细接口与约束见 [docs/DETAIL.md](docs/DETAIL.md)。

## 环境要求

- DSH：`0.3.0-rc.2` 或 `0.4.0-alpha.1`（插件 `engines.dsh: ^0.3.0-rc.2 || ^0.4.0-alpha.1`）
- Node.js：本项目在 Node.js 24.22.3 下验证
- pnpm：用于安装插件构建依赖和 UI 测试依赖
- 可选：`dsh` CLI（用于隔离 E2E 和浏览器验收）；Playwright + Chromium（用于浏览器验收）

## 构建与安装

从仓库根目录执行：

```sh
pnpm install
pnpm run build
pnpm run check
pnpm pack --pack-destination dist
```

将生成的 tarball 安装到**专用的隔离 DSH profile**，不要指向生产 profile：

```sh
export DSH_HOME=/absolute/path/to/isolated-dsh-home
dsh --profile matrix-test --from-default-profile web --dump-config
dsh plugin --profile matrix-test add "$PWD/dist/local-dsh-session-matrix-1.9.0.tgz"
dsh --profile matrix-test --no-open --host 127.0.0.1 --port 0
```

也可以直接使用 GitHub 地址安装（仓库根目录即 DSH 组合包，仓库已包含构建好的 `client.js`）：

```sh
dsh plugin --profile matrix-test add 'https://github.com/ctomall/dsh-session-matrix'
```

在 DSH Web 的插件管理页面添加同一 Git 仓库地址也可。

打开 DSH Web UI 后，左侧会出现 **Session Matrix** 入口；普通会话头部的 View 标签行会出现只读 **任务** 标签。Host API 位于 `/session-matrix/api/v1`，WebSocket 位于 `/session-matrix/api/v1/stream`。

也可以直接以仓库目录的绝对路径安装，但需要先在仓库根目录执行 `pnpm install --prod`，否则本地目录链接不会安装该目录自己的依赖。

## 测试

Host 测试（先完成上面的 `pnpm install`）：

```sh
node --test tests/*.test.mjs
```

当前基线：**147 项通过**。

Web UI 的 jsdom 渲染测试：

```sh
cd ui-test
pnpm install
node --test *.test.mjs
```

当前基线：**20 项通过**。

隔离 DSH 的 E2E 和真实 Chromium 验收脚本位于 `scripts/`，会使用确定性测试模型和临时 `DSH_HOME`。它们需要先构建 tarball，且本机已有 `dsh` CLI。示例：

```sh
node scripts/e2e.mjs
node scripts/package-smoke.mjs
node scripts/session-task-entry-acceptance.mjs
```

浏览器验收脚本需要设置 `MATRIX_PLAYWRIGHT_PATH` 指向可用的 Playwright 包，必要时通过 `MATRIX_CHROMIUM_EXECUTABLE` 指定 Chromium 可执行文件。所有验收脚本只应操作隔离的 `DSH_HOME`。

## 目录

```text
.
├── index.js         # Host 插件入口
├── host/            # Host API、状态、桥接和自动调度
├── client.js        # Web 客户端构建产物
├── src/             # Web 客户端 JSX 源码
├── locale/          # 插件标题、描述和图标资源
├── docs/            # 插件详细说明与设计文档
├── tests/           # Host 单元、工具、静态约束和桥接测试
├── ui-test/         # jsdom Web UI 渲染测试
├── tests-support/   # 隔离 E2E 使用的确定性测试辅助插件
└── scripts/         # 隔离 DSH E2E、浏览器验收、打包和回滚脚本
```

## 关键文档

- [详细行为说明](docs/PLUGIN.md)
- [变更记录](CHANGELOG.md)
- [详细接口与约束](docs/DETAIL.md)
- [会话内“任务”入口重新设计（v1.8.1）](docs/SESSION-TASK-ENTRY-REDESIGN-v1.8.1.md)
- [会话内“任务”入口（v1.8.0）](docs/SESSION-TASK-ENTRY-v1.8.0.md)
- [DSH Timeline 只读映射（v1.8.0）](docs/TIMELINE-MAPPING-v1.8.0.md)
- [任务终态、主控看板与陈旧清理（v1.7.0）](docs/BOARD-SUPERSEDE-v1.7.0.md)

## 安全与数据说明

- 插件的协调数据保存在 DSH 插件存储域中；删除插件或 profile 不会删除 DSH 会话本身。
- 测试脚本使用隔离的 `DSH_HOME`，不会读取或写入生产 profile。
- 自动模式在重启后会回到人工控制，未完成的自动投递标记为 `uncertain`，不会自动重放。
- 本仓库不包含任何生产会话、消息、任务或凭据。请在本地环境中自行提供测试数据和 DSH 凭据。

## 许可证

本仓库尚未添加 `LICENSE` 文件，当前未授予开源许可证。如需开源或接受外部贡献，请先确定并添加许可证。
