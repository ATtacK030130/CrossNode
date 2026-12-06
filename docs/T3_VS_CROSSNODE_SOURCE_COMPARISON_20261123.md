# T3 Code 与 Crossnode 源码级对比

日期：2026-11-23  
工作目录：`D:/PythonCode/Agent/work`  
T3 参照仓库：[`pingdotgg/t3code`](https://github.com/pingdotgg/t3code)  
T3 源码快照：[`f1e390665a119c59ca01492713fa161a5e07200b`](https://github.com/pingdotgg/t3code/commit/f1e390665a119c59ca01492713fa161a5e07200b)  
Crossnode 源码目录：`D:/PythonCode/Agent/work`

## 1. 阅读范围与证据等级

本报告针对用户要求的“把 T3 源码和 Crossnode 做一次详细对比”，重点覆盖控制平面、Agent 生命周期、远端连接、线程和工作区、事件恢复、权限、Git、客户端、持久化、性能和测试。

报告使用以下证据等级。

| 标记 | 含义 |
|---|---|
| `[T3-SRC]` | 已从 T3 固定源码快照、目录清单或指定源码文件核实 |
| `[T3-PUBLIC]` | T3 README、官网或公开产品资料中的声明 |
| `[CN-SRC]` | 已从 Crossnode 当前源码核实 |
| `[CN-DOC]` | Crossnode 当前设计或实现文档中记录的事实 |
| `[REC]` | 基于两边源码差异提出的建议 |
| `[LIMIT]` | 当前证据不能支持更强结论的地方 |

T3 公开仓库的 `main` 在本次检查时指向固定提交 `f1e390665a119c59ca01492713fa161a5e07200b`。报告使用固定提交链接来避免后续 `main` 漂移。部分 T3 文件很大，分析通过 GitHub 公开源码、目录清单和关键文件摘要完成。没有把未读区域推断为不存在的功能。

Crossnode 本轮只做源码和文档对比，没有修改业务代码，也没有把 T3 代码复制到 Crossnode。

## 2. 结论先行

T3 和 Crossnode 解决的问题有交集，但中心责任不同。

| 维度 | T3 Code | Crossnode |
|---|---|---|
| 产品中心 | 控制用户机器上运行的多个 coding Agent，并让桌面、Web、移动端共享线程 | 让远端或本地 Agent 在明确的执行节点上受控操作用户项目 |
| 主要信任根 | Environment Server、会话认证、权限 scope、Provider policy 和本机 Agent | 本地 Coordinator、P0 Host、项目 grant、审批、操作账本和执行节点 Host |
| Agent 位置 | 公开产品定位是 Agent 在用户自己的机器运行 | Agent 可以在 Linux 远端，工具和项目执行可以在 Windows 本地 |
| 事件来源 | Provider/Orchestration 事件写入事件存储和投影 | Agent Host durable journal、Coordinator 事件和本地操作证据共同组成事实链 |
| 远端能力 | LAN、Tailscale、SSH、T3 Connect 和 Relay 多路由 | SSH 反向隧道、托管连接服务、CNS 控制服务和共享 tool tunnel |
| 工作区模型 | 项目、环境、`cwd`、线程 worktree、Git/PR | Project、Workspace、Node、Session、Task、Grant、Change Set，worktree 是可选能力 |
| 权限重点 | Provider capability、server scope、配对级别和人工审批模式 | 本地 Host 最终决定路径、命令、授权、版本条件和执行证据 |
| 客户端重点 | 多客户端共享同一服务和线程，包含桌面、Web、移动端 | Workbench 和原生桌面优先，连接服务和 Host 是本地长期运行基础 |

最重要的结论如下。

1. Crossnode 不需要因为 T3 而整体改成 T3 的服务结构。Crossnode 已经拥有 T3 不直接替代的本地执行授权、lease、owner、unknown outcome 保护和跨机器执行边界。
2. Crossnode 最值得吸收的是 T3 的状态组织方式。包括 `ThreadShell` 与完整投影分离、事件存储加投影的单事务路径、snapshot plus cursor 恢复、连接 generation、路由优先级、Provider capability contract 和多客户端共享协议。
3. Crossnode 当前的 CNS 和 durable runtime 不应被 T3 的普通 WebSocket 会话模型替换。CNS 解决的是远端准备、控制连接复用、运行时所有权和恢复证据，T3 的环境连接主要解决客户端如何找到并连接用户机器上的 Agent。
4. T3 的 provider policy 和 Crossnode 的本地 Host grant 不在同一层。即使 T3 暴露了 `full-access`、`auto` 等运行模式，Crossnode 也不能把远端 Agent 的模式当成本地执行授权。
5. 最实际的融合路径是保留 Crossnode 的执行安全和 durable 语义，在 Coordinator 与 Workbench 上增加 T3 式的统一投影、多客户端连接状态和线程级工作区视图。

## 3. 两套系统的源码地图

### 3.1 T3 关键源码

| 责任 | T3 路径 | 已核实内容 |
|---|---|---|
| 服务入口和路由 | `apps/server/src/server.ts` | Node HTTP、HTTP API、WebSocket、MCP、Cloud、Relay、Project、Pull Request、Preview 和认证层组合 |
| WebSocket 与 RPC | `apps/server/src/ws.ts`、`packages/client-runtime/src/rpc/{client,session,protocol}.ts` | typed RPC、连接 session、线程和 shell 订阅、协议版本、断线恢复入口 |
| 运行时启动 | `apps/server/src/serverRuntimeStartup.ts` | provider runtime 恢复、delegated task 恢复、command gate、worker 和 relay 生命周期 |
| 编排事件 | `apps/server/src/orchestration-v2/EventSink.ts` | event store、projection、receipt、outbox 在同一事务中提交后再发布 |
| 编排投影 | `apps/server/src/orchestration-v2/ProjectionStore.ts` | thread、run、attempt、node、provider session、message、turn item、runtime request、checkpoint 等 SQLite 投影 |
| Agent 会话 | `apps/server/src/orchestration-v2/ProviderSessionManager.ts` | provider session 打开、busy/idle、释放和锁定 |
| 启动恢复 | `apps/server/src/orchestration-v2/ProviderRuntimeRecoveryService.ts` | 未完成 run、runtime request、provider thread/session 恢复和有限重试 |
| Provider 抽象 | `packages/provider-core/src/server/ProviderAdapter.ts`、`ProviderHost.ts`、`driver.ts` | provider capability、session、thread、turn、steer、interrupt、resume、rollback、fork 和错误联合类型 |
| 连接监督 | `packages/client-runtime/src/connection/supervisor.ts`、`driver.ts`、`routes.ts` | 多环境、多路由、退避、generation、健康检查、凭据变化和恢复 |
| 认证授权 | `apps/server/src/auth/EnvironmentAuth.ts`、`RpcAuthorization.ts`、`dpop.ts` | Bearer、DPoP、Cookie、配对、设备审批、WebSocket ticket 和 RPC scope |
| 线程和工作树 | `apps/server/src/worktreesDirectory.ts`、`apps/server/src/orchestration-v2/Orchestrator.ts` | 管理根校验、线程级锁、run 队列、worktree setup 状态和上下文交接 |
| Git 与 PR | `apps/server/src/vcs/*`、`packages/source-control-core/src/server/*`、`packages/contracts/src/git.ts` | VCS driver、仓库状态、worktree、diff、push、PR、issue 和 provider 解耦 |
| 桌面 | `apps/desktop/src/main.ts`、`preload.ts`、`boot.ts` | Electron 主进程、IPC、环境池、SSH、WSL、Tailscale Serve、预览和系统能力 |
| 移动端 | `apps/mobile/src/App.tsx`、`connection/*`、`state/*`、`persistence/*` | 连接初始化、设备审批、配对、状态和本地持久化 |
| 云端 Relay | `infra/relay/src/*`、`apps/server/src/relay/*` | OAuth/DPoP、环境链接、托管端点、推送、队列和隧道维护 |
| 性能与测试 | 根 `package.json`、`test:perf:v2-wire`、`apps/server/src/*test.ts`、`packages/client-runtime/src/*test.ts` | 编排协议、WebSocket、客户端同步、移动端、启动和性能测试线索 |

T3 相关源码入口可从固定提交浏览。[
服务入口](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/apps/server/src/server.ts)、[WebSocket](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/apps/server/src/ws.ts)、[编排目录](https://github.com/pingdotgg/t3code/tree/f1e390665a119c59ca01492713fa161a5e07200b/apps/server/src/orchestration-v2)、[Provider Adapter](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/packages/provider-core/src/server/ProviderAdapter.ts)、[客户端连接监督器](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/packages/client-runtime/src/connection/supervisor.ts)。

### 3.2 Crossnode 关键源码

| 责任 | Crossnode 路径 | 已核实内容 |
|---|---|---|
| Coordinator | `packages/coordinator/src/backend.ts`、`backend-dispatch.ts`、`sessions.ts` | 项目、会话、任务、操作、审批、事件和运行时聚合 |
| Agent Host | `packages/agent-host/src/remote-control-service.ts`、`durable-runtime.ts`、`durable-runtime-observer.ts` | 固定控制方法、durable journal、owner、lease、seq/offset、观察和回放 |
| 远端运行时 | `packages/coordinator/src/conversation-runtimes.ts`、`remote-controlled-runtime.ts`、`remote-durable-runtime.ts` | Agent 进程复用、CNS preparation、tool tunnel、durable runtime 和 retirement |
| CNS 客户端 | `packages/coordinator/src/remote-control-client.ts` | hello、RPC、订阅、请求预算、连接复用、连接轮换和 unknown result |
| Bundle | `packages/coordinator/src/remote-runtime-bundles.ts`、`cns-bundle-lifecycle.ts` | 内容寻址 bundle、远端 seed、完整性验证、repair 和清理保护 |
| 本地执行授权 | `packages/p0-host/src/host.ts`、`files.ts`、`commands.ts`、`store.ts` | workspace、grant、路径检查、版本条件、命令、操作和 reconciliation |
| 本地 Git | `packages/p0-host/src/git.ts` | 受 workspace 根约束的 status、diff、输出截断和本地执行证据 |
| 连接服务 | `packages/connection-service/src/manager.ts`、`runtime.ts`、`control.ts` | Windows named pipe、Unix socket、worker/supervisor、健康、授权期限和 SSH broker |
| Workbench API | `packages/workbench/server.ts`、`packages/workbench/src/*` | Owner API、SSE、前端状态、预览和终端展示 |
| 本地设计边界 | `PROJECT_DESIGN.md`、`docs/CLOUD_CONTROL_SERVICE.md`、`docs/CONNECTION_SERVICE.md` | 本地优先、跨节点执行、权限边界、恢复语义和性能目标 |

## 4. 总体拓扑与信任边界

### 4.1 T3 的边界

T3 的公开产品定位是 Agent 在用户机器上运行，桌面、Web 和移动端连接同一个 server 并共享线程。公开资料还声明支持 LAN、Tailscale 和 T3 Connect。源码可以核实 `apps/server/src/server.ts` 将 HTTP API、WebSocket、MCP、Cloud、Relay、Project、Pull Request 和认证层组合到同一个服务运行时中。桌面主进程通过 Electron IPC 管理本地环境、SSH、WSL、预览和窗口能力。

T3 的连接监督器把 loopback、LAN、tailnet/VPN、public、SSH 和 relay 作为候选路由，按状态和优先级尝试。Relay 负责环境链接、DPoP token、托管端点、推送和活动状态。Agent 执行仍位于环境端，Relay 更像连接和通知层。

这形成了以下逻辑边界。

```text
Web / Desktop / Mobile client
              │
              ▼
    Environment server / typed RPC
       │              │
       │              ├── SQLite event store + projections
       │              ├── Provider adapters and local processes
       │              └── Project / Git / worktree services
       │
       └── LAN / Tailscale / SSH / Relay routes
```

T3 的认证和权限是服务器侧的会话、设备、配对、scope、permission 和 Provider policy。`RpcAuthorization.ts` 对 RPC 方法检查 scope，并可以根据输入资源增加动态 scope。Provider policy 还定义 approval、sandbox、运行模式和 capability。T3 的这些机制解决客户端访问环境和 Agent capability 的授权问题。

T3 公开资料与源码不能证明 Relay 承担了项目文件执行，也不能证明所有产品宣传的连接场景都在当前源码快照中完整验收。源码能确认的是连接路由、认证、环境访问和服务端编排边界。

### 4.2 Crossnode 的边界

Crossnode 的本地优先设计把 Coordinator、P0 Host、Workbench、SQLite 和项目工作目录放在用户侧。远端 Linux 节点运行 Agent Host、厂商 Agent 和 CNS。远端 Agent 提出的工具请求经 MCP bridge 或控制通道到达本地 Host，由本地 Host 根据 project、workspace、grant、approval、expected version 和 execution node 重新判断。

```text
Windows / macOS / Linux local machine
┌────────────────────────────────────────────┐
│ Workbench / Desktop                        │
│ Coordinator + SQLite + task/session state  │
│ P0 Host + grant + approval + operation log │
│ Local project workspace                    │
│ Connection Service + SSH broker            │
└───────────────┬────────────────────────────┘
                │ authenticated SSH / reverse tunnel
                ▼
Remote Linux node
┌────────────────────────────────────────────┐
│ CNS control service                        │
│ Agent Host + durable runtime               │
│ Vendor Agent and native session            │
│ private runtime/bundle directories         │
└────────────────────────────────────────────┘
```

Crossnode 的重要安全事实是，远端 Agent 的自然语言、Provider policy 或远端系统权限都不能替代本地 Host 的执行授权。项目、工作区、会话、执行节点和 grant 在本地绑定。`PROJECT_DESIGN.md` 明确要求 Windows 验证来自 Windows 执行记录，断线后查询原操作状态，未知写入结果不能盲目重放。

CNS 的服务入口是固定控制方法，不接受 caller-supplied program，也不提供 generic shell execution RPC。控制服务使用私有 Unix socket、UID-owned 目录、owner record、lease、固定 framing 和执行用户校验。它替代重复 SSH execution channel，但不替代本地 Host、每个 conversation worker、原生 Agent session 或 operation ledger。

### 4.3 边界结论

| 结论 | 依据 |
|---|---|
| T3 更像 Agent environment control plane | T3 server、Provider runtime、客户端 RPC、环境连接和 Relay 组合在一个产品面内 |
| Crossnode 更像 execution authority plane plus Agent control plane | 本地 Host 是工具操作最终授权者，CNS 是远端准备和 durable runtime 控制面 |
| T3 的 Relay 不能直接替换 CNS | Relay 解决环境可达、认证、端点和活动通知。CNS 还承担 bundle、owner、lease、stage/commit 和 worker 恢复 |
| Crossnode 的本地 Host 不能被 T3 provider policy 取代 | 两者分别位于 Provider capability 层和本地执行授权层 |
| 两者可以共享客户端和事件设计 | 两者都需要线程、运行、事件、连接状态和恢复视图，但数据权威不同 |

## 5. Agent 进程和会话生命周期

### 5.1 T3 的实现

T3 的 Provider 抽象把具体 Agent 的差异压缩到 `ProviderAdapter`、`ProviderHost` 和 driver。统一接口覆盖 capability、selection transition、open/resume session、ensure/resume thread、start/resume turn、steer、interrupt、compact、rollback、fork、runtime request 和事件订阅。

`ProviderSessionManager` 负责打开、标记 busy、标记 idle 和释放 provider session。源码摘要显示 native resume 会话默认 idle 时间约为两分钟，其他会话约为三十分钟。会话、thread 和 MCP 资源使用锁串行化，释放时写入 `provider-session.updated` 并清理 runtime request 和 background work。

`ProviderRuntimeRecoveryService` 在 server 启动阶段 reconcile 未完成的 run、runtime request、provider thread 和 session。源码支持有限的 restart-resend，最多三次。只有被判定为安全的 effect 才能重放。涉及 process-bound effect 的运行时会退休，不能把进程退出误判为命令已完成。

`ProviderTurnStartService` 在启动回合前检查 run、workspace、policy 和 provider session。若打开或恢复失败，适配器可以创建新 session 并通过 context handoff 延续上下文。拒绝重试用于避免重复执行。

T3 运行时的优势是 Provider 统一抽象和恢复策略集中。它允许 Claude、Codex、Cursor、OpenCode、ACP 等不同 provider 共享线程和回合投影。它的进程生命周期与 environment server 的 Effect scope、worker fiber 和 shutdown finalizer 结合。

### 5.2 Crossnode 的实现

Crossnode 的 Agent 生命周期分成几层。

1. `conversation-runtimes.ts` 管理会话入口、runtime reuse、CNS preparation、Agent 进程启动、native session 和关闭。
2. `remote-control-client.ts` 管理共享控制连接、请求窗口、取消、连接轮换和未知响应。
3. `remote-controlled-runtime.ts` 管理相同 node/runtime/control identity 的控制客户端和 tool tunnel 复用。
4. `remote-durable-runtime.ts`、`durable-runtime.ts` 和 observer 管理 lease、owner、journal、seq/offset、cursor 和断线观察。
5. `agent-host` 内的 Claude、Codex、DSH 等适配器保留各自 native session 和原生事件。

Crossnode 不把共享控制连接等同于共享 Agent session。不同项目、Host、worker、native context、turn grant、endpoint file、subscription 和 durable cursor 保持独立。连接断开时不自动重新发送已经发出的 start、stage、commit 或 model command。未知状态先通过原操作账本、owner 和 durable journal 查询。

### 5.3 对照

| 方面 | T3 | Crossnode | 判断 |
|---|---|---|---|
| Provider 抽象 | 统一 Adapter/Driver | 多厂商 Agent Host 适配器，保留更多原生路径 | T3 更适合统一 capability，Crossnode 更适合保留原生安全差异 |
| 会话复用 | Provider session manager 管理 busy/idle | conversation runtime 和 native session 复用 | 两者都避免每回合冷启动 |
| 启动恢复 | event/projection/recovery service | durable journal、owner、lease、operation lookup | Crossnode 对执行副作用和未知结果约束更强 |
| 重试 | 仅安全 effect 有限重试 | 已发送未知写操作禁止自动重放 | Crossnode 的保守语义必须保留 |
| 进程退出 | provider runtime 状态和后台任务恢复 | worker owner、runtime directory、stop proof | 两者都需要区分 server、worker、provider session 和 turn |
| 取消 | Provider interrupt、后台任务和运行时请求 | request cancellation、SSH/forward/probe/worker 取消传播 | Crossnode 的 transport 级取消更细 |

### 5.4 建议

Crossnode 可以引入 T3 的 capability matrix 和统一 provider adapter contract，把现有 Claude、Codex、DSH、Antigravity 等能力用结构化字段表达。适配器至少应声明 session resume、steer、interrupt、compact、fork、rollback、MCP request、background work 和 native context handoff 是否支持。

这项工作不应把不同 Agent 的原生权限和恢复语义强行压成同一个通用状态机。统一的是能力查询、错误分类和投影字段，具体执行仍由 agent-host 的原生适配器负责。[REC]

## 6. Thread、Run、Task、Workspace 与 Worktree

### 6.1 T3 的模型

T3 的 `AppThread` 是完整线程实体，包含 project、title、model、run mode、branch、worktree、tags、archive、pin、sleep、resume、source、parent/child relationship 等字段。`ThreadShell` 是轻量列表视图，包含最新运行、活动状态、错误、待处理请求、后台任务、最新消息和可见项目数量。

一个 thread 可以包含多个 `Run`，一个 run 可以包含多个 `RunAttempt`。`ExecutionNode` 统一表示根回合、消息、推理、计划、工具、审批、用户输入、子代理、hook 和系统节点。Provider 原生 thread、turn、item 和 request 用 `ProviderRef` 保存，允许强、弱或缺失的原生 ID。

T3 的 Orchestrator 使用 thread-level keyed lock，并管理 queue、active run 和 worktree setup pending。`worktreesDirectory.ts` 对 worktree 管理根、绝对路径、真实祖先和 repo/branch 两段路径做检查。README 还公开声明每个 Agent thread 可以使用独立 worktree，并支持 diff、commit、push 和 PR。

### 6.2 Crossnode 的模型

Crossnode 的设计域模型把以下对象分开。

```text
Node → Provider → Agent Runtime
Project → Workspace → Session → Turn
Task → Operation → Change Set → Artifact
Grant → Approval → Execution evidence
```

这套模型比普通聊天线程更强调执行位置和权限。Session 创建时绑定 runtime node，工具授权绑定 execution node、project 和 workspace。工具参数不能任意切换目标节点。Workspace 是真实工作目录，明确属于一台 Node。Operation 保存幂等键、目标节点、执行记录和未知结果。Change Set 保存前后版本和来源。

`conversation-runtimes.ts` 以 conversation、node、runtime identity、control version、project 和 Host port 管理远端 runtime。`remote-runtime-files.ts` 支持多文件暂存和最后一次 command-last commit。Crossnode 的 worktree 是工作流选项，不应因为 T3 支持 per-thread worktree 就强制所有线程建立 worktree。

### 6.3 对照

| 方面 | T3 | Crossnode |
|---|---|---|
| 列表性能 | `ThreadShell` 作为轻量投影，详情另取 `ThreadProjection` | 当前 Coordinator 和 Workbench 已有不同摘要和事件入口，但投影边界还没有 T3 那样统一 |
| 运行层次 | Thread → Run → Attempt → ExecutionNode | Session → Turn → Task → Operation，并保留 native event |
| Provider 关联 | `ProviderRef` 支持原生 ID、指纹和弱引用 | `native_session_id`、runtime identity、control identity 和 durable record 分开保存 |
| 工作区 | project workspace、tracked folders、thread worktree | node-bound workspace、grant、expected version、可选 worktree |
| 子代理 | thread lineage、subagent、workflow step | sidecar conversation、team、called collaborator、session fork |
| 恢复 | run、attempt、provider session、context handoff | operation lookup、owner proof、journal cursor、native session resume |

### 6.4 建议

Crossnode 应补一个面向 Workbench 的统一 `ThreadShell`。它可以聚合最新 Turn、运行状态、待审批项、未决 unknown、后台任务、最后一条可见事件和执行节点摘要。完整会话仍由现有 Coordinator 查询。

同时，将现有 `session`、`turn`、`task`、`operation` 的关系以稳定的 projection contract 暴露给前端。目标是减少 Workbench 为了绘制一个列表而分别读取多个服务，不是删除这些领域对象。[REC]

## 7. 事件、投影、游标与断线恢复

### 7.1 T3 的事件路径

T3 `EventSink` 将 event store append、projection update、command receipt 和 outbox 放在同一个 SQL transaction 中。事务提交后才 publish。这样客户端不会先收到一个已经公开但投影尚未落盘的事件。

线程订阅先按 sequence catch-up，再接入 live stream。服务端根据 `afterSequence`、最新 sequence、裁剪位置和回放大小决定增量回放或发送完整 snapshot。回放完成后从 high-water 位置接入实时流，避免并发发布时漏事件。

线程事件使用 coalesce 和 dedupe。Shell 事件用有界 grouping，最多按一定条数和时间窗口合并。消息体、snapshot body 和 enrichment 也有去重器。客户端 `RpcSession` 使用一个 WebSocket，5 秒发送 ping，连续 15 秒没有帧时关闭。session 自身不自动重连，由 supervisor 创建新 session。流订阅在会话替换后重新建立，并有 1 秒到 30 秒的退避。

T3 还有一个值得单独记录的分层事实。`eventStreamResponse.ts` 提供 SSE 时使用 20 秒 ping，但该响应本身没有事件 ID、`Last-Event-ID` 或断点续传。完整线程和 shell 恢复主要由 WebSocket orchestration v2 完成，不能把普通 SSE 端点误写成完整 durable stream。

### 7.2 Crossnode 的事件路径

Crossnode Agent Host 的 `DurableRuntimeJournal.append()` 为每个 frame 写入 version、lease hash、seq、offset 和 frame，然后执行 `fdatasyncSync`。observer 按 seq/offset 读取，支持 cursor 恢复、owner handoff、heartbeat、背压和取消。Coordinator 只有在本地 projection 和 cursor transaction 完成后推进 durable cursor。

Remote control service 将 durable attach stream 和普通 response 放在同一控制通道上，但已有 socket backpressure、pending frame、request window、runtime lane 和连接轮换。Coordinator 区分 `not_sent`、`unknown` 和 `rejected`，不会因为连接丢失就自动重放已经发送的副作用。

Workbench SSE 已有 after cursor、epoch/reset、历史截断和背压。前端资源请求支持单资源并发合并，避免同一 cursor 被多个请求同时推进。CNS 控制连接和 Coordinator 事件链路仍然是两层协议，需要统一 trace 和更明确的 snapshot/cursor contract。

### 7.3 对照

| 能力 | T3 | Crossnode | 结论 |
|---|---|---|---|
| 提交顺序 | SQL event、projection、receipt、outbox 同事务 | durable journal 先落盘，Coordinator projection/cursor 再推进 | 两者都保护“可见事件不能领先事实”，层次不同 |
| 回放 | sequence catch-up、high-water live tail、snapshot-required | seq/offset、lease、owner、cursor、unknown lookup | Crossnode 对执行副作用的恢复证据更细 |
| 多客户端 | Thread shell、projection、WS 多客户端订阅 | Workbench SSE 和 observer，已有共享事件但多客户端统一投影仍可加强 | T3 在产品化多客户端方面更完整 |
| 慢消费者 | bounded stream、coalesce、dedupe、groupedWithin | socket backpressure、pending frames、SSE backpressure | 两者都不能删背压，Crossnode 需要继续压测共享 control socket |
| 普通 SSE | ping，缺少 ID/replay | after cursor、epoch/reset、历史截断 | Crossnode 的 SSE 恢复语义更接近 durable UI stream |
| ACK 语义 | 事务提交后 publish | journal fsync、operation ledger、cursor commit | Crossnode 的同步刷盘开销是主要性能成本 |

### 7.4 建议

Crossnode 最值得吸收 T3 的部分是统一的事件投影边界。

建议新增或收敛以下内部责任。

1. `EventStore` 只负责有序追加、cursor 和历史截断。
2. `ProjectionStore` 负责 session shell、turn、task、operation、approval、runtime 和 evidence 的当前视图。
3. `EventPublisher` 只在事实提交后向 SSE、Workbench、observer 和多客户端分发。
4. `SnapshotCursorContract` 统一 epoch、after、high-water、reset、history-truncated 和 snapshot-required。
5. `UnknownOutcomeProjection` 单独显示 unknown、partial、reconciliation required，不把它混成普通失败。

这些责任可以从现有 Coordinator、P0 Host 和 Agent Host 中逐步抽出，不需要把 Crossnode 的 SQLite schema 重写成 T3 的 schema。[REC]

## 8. 连接、SSH、Relay、Tailscale 与 CNS

### 8.1 T3 连接层

T3 客户端连接层以 environment 为单位创建 supervisor。每个环境维护目标、连接意图、当前 session、准备好的连接和状态流。路由可以是 loopback、LAN、tailnet/VPN、public、SSH 或 relay。

Supervisor 具有以下状态和机制。

- `available`、`offline`、`connecting`、`connected`、`backoff` 和 `blocked`。
- 每个成功会话有 generation，旧探测结果不能覆盖新连接。
- 路由预检可以并发执行，失败路径使用指数退避和抖动。
- 网络变化、应用恢复、凭据变化、手动重试和审批状态变化可以中断当前尝试。
- 稳定连接会重置退避计数。
- 更优路由检查不会无限积压，关闭时先中断 fiber、信号队列和 session。

T3 Relay 通过 Clerk JWT、OAuth token exchange、DPoP access token 和 environment credential 连接环境。Relay 侧有环境链接、托管 endpoint、Cloudflare Tunnel、设备注册、推送和活动状态。Relay 还拥有独立的数据库、队列和清理任务。

### 8.2 Crossnode 连接层

Crossnode `ConnectionManager` 运行本地主管和每连接 worker。Windows 使用 named pipe，其他平台使用状态目录内 Unix socket。每条连接拥有独立的 queue 和 serialize，worker heartbeat、supervisor watchdog、授权期限、SSH broker、反向隧道、Host、远端 MCP probe 分开记录。

`ConnectionRuntime` 保证单个连接内没有重叠握手、重试或 probe。失败会区分 auth、grant expired、grant revoked、terminal 和 transient 状态。重试使用退避，未知 operation 保持 unresolved，不自动重放。`ConnectionManager.recover()` 当前仍按 catalogue 顺序串行启动 desired running 连接，这已经在性能报告中列为可优化路径。

CNS 不是普通连接探测器。`remote-control-client.ts` 共享 hello、RPC、订阅和连接预算。`remote-controlled-runtime.ts` 按 node/runtime/control identity 共享客户端和 tool tunnel。`CLOUD_CONTROL_SERVICE.md` 规定固定方法、私有 Unix socket、服务 owner、runtime lease、stage/commit、bundle 验证和 stop proof。

### 8.3 对照

| 方面 | T3 | Crossnode |
|---|---|---|
| 路由选择 | 多候选路由、健康探测、优先级和学习 | SSH 节点配置、反向隧道、共享 forward、CNS 控制连接 |
| 连接监督 | 客户端 supervisor 管理 environment session | 本地 connection-service 管理 worker 和 grant 生命周期 |
| 认证 | Bearer、DPoP、Cookie、设备、pairing、scope | 本地 Owner API、SSH host key、capability、grant、Host token |
| 远程服务 | Environment server 是主要连接目标 | 远端 CNS 只承担固定控制面，工具执行仍受 Host 授权 |
| 连接失败 | route fallback、generation、backoff | connection state、worker recovery、operation lookup、未知结果保护 |
| 云 Relay | 产品级远程访问和活动通知 | 当前设计不把公网 Relay 作为首发核心路径 |

### 8.4 建议

Crossnode 应吸收 T3 supervisor 的状态机和 generation 语义，但放在已有 `connection-service` 之内。优先级如下。

1. 为每个 connection 增加明确的 generation 和 attempt identity，防止旧 worker、旧 SSH probe 或旧 credentials callback 覆盖新状态。
2. 将“本地 service IPC ready”和“远端连接 recovery complete”分离。服务先能查询，连接按 2–3 个并发恢复。
3. 为同一 Node 保存候选 SSH、CNS、LAN 或未来 relay route 的健康和冷却状态，但不把不安全明文 token route 加入 fallback。
4. 保留 Host、SSH、tunnel、MCP、grant 五层健康，不用一个 `connected` 替代这些状态。
5. 将连接切换和 runtime/client retirement 关联到 generation，防止旧 route 的 late callback 关闭新 route。

不要为模仿 T3 立即引入公共 Relay、DPoP SaaS、Cloudflare Tunnel 或一套新的云数据库。当前 Crossnode 的首要需求是本地授权和跨节点执行，Relay 只有在用户明确需要公网多端访问时才应成为独立工作包。[REC]

## 9. 权限、认证、Secret 与审批

### 9.1 T3 的权限层

T3 `EnvironmentAuth` 支持 Bearer、DPoP、Cookie、bootstrap pairing、session、access token、WebSocket ticket、MCP session、设备审批和撤销。`RpcAuthorization` 通过 `RPC_REQUIRED_SCOPES` 做方法级授权，并可以根据资源输入添加动态 scope。

T3 contract 中的权限覆盖 orchestration、settings、provider、environment maintain、preview、diagnostics、terminal、source control、filesystem、access management、relay 和 relay configuration。旧 `scopes` 与新 `permissions` 并存，用于兼容旧客户端。

Provider policy 另有一层。它定义 `untrusted`、`on-failure`、`on-request`、`never` 审批策略，read-only、workspace-write、full-access sandbox，以及 `approval-required`、`auto-accept-edits`、`auto`、`full-access` 运行模式。源码可以确认这些是 Provider capability 和远端环境策略字段，不能把它们当成本地操作系统的最终权限。

T3 的公开 contract 摘要显示 MCP pairing level 可以映射到只读、需审批、自动接受编辑、自动和完全访问。源码没有证明所有权限组合在每个 provider 上等价生效。

### 9.2 Crossnode 的权限层

Crossnode 将权限拆成多个必须同时成立的边界。

```text
远端 Agent / Provider policy
        ∩ Project grant
        ∩ Host approval and operation state
        ∩ Workspace path and expected version
        ∩ Local operating system capability
```

P0 Host 对文件、命令、Git 和工具请求重新执行路径检查、root identity、symlink/hardlink 约束、expected hash/version、grant、approval 和 operation recording。Agent 不能通过自报身份扩大权限。`packages/p0-host/src/store.ts` 保存 operation 和 reconciliation evidence。`packages/coordinator/src/backend.ts` 负责项目、审批、问题和状态汇总。

Connection service 的 credential vault 只在用户选择 remember credentials 时使用 Windows DPAPI 保存。SSH host key、远端端口、execution user、remote root、grant 和 Host state binding 一起参与连接身份。CNS 通过 execution UID、private directory、owner record、control identity 和 lease 绑定远端控制服务。

### 9.3 对照结论

| 方面 | T3 | Crossnode |
|---|---|---|
| 用户访问 | 环境 session、device、pairing、scope、permission | Owner API、项目 grant、连接授权和本地用户身份 |
| Agent capability | Provider policy 和 adapter capability | agent-host 原生能力加本地 Host 工具目录 |
| 最终文件权限 | Environment server 和其进程环境 | P0 Host 路径和操作授权 |
| Secret | server secret、provider credential、DPoP、MCP OAuth | 本地 credential vault、SSH 凭据、Host capability、CNS lease |
| 审批 | T3 RPC scope、MCP access level、Provider approval policy | project/session/task grant、每操作 approval、版本条件和审计 |
| 未知结果 | T3 runtime recovery 和 receipt | Crossnode 明确区分 not sent、unknown、partial，并禁止盲目重放 |

Crossnode 不应采用“云端 Agent 的权限和本地 Host 权限取并集”的模型。远端 Agent 可以决定它愿意请求什么，本地 Host 决定请求是否有权执行。T3 的 provider policy 可以作为请求来源的约束，但不能覆盖 Crossnode grant 或操作系统边界。[REC]

## 10. 文件、工具与工作区性能

### 10.1 T3 的文件和 Git 形态

T3 的 Project contract 以 `workspaceRoot` 为主目录，以 `trackedFolders` 扩展目录。文件读取、目录浏览、内容搜索和写入通过 `cwd` 和结构化错误返回。Git contract 提供仓库状态、引用、worktree、diff、commit、push 和 PR 状态。

T3 的 worktree 管理有独立根目录校验、真实祖先解析和 thread-level lock。Worktree setup 可以作为线程创建和 run 启动的一部分。源码还提供 `worktreeCheckoutCache`、worktree removal 和 cleanup 相关实现入口。

Crossnode P0 Host 的 `files.ts` 同时承担更强的路径安全和版本条件。`git.ts` 通过 `GIT_CONFIG_GLOBAL`、固定 Git 参数、workspace root、相对路径和输出上限执行本地 Git。它返回 `execution_node: local` 和 `read_only: true` 等执行证据。

Crossnode 当前的性能审查确认以下文件工具成本。

- 大 workspace search 先完整枚举 candidates，再启动扫描 worker。
- `readBytes()` 多次执行 resolve、lstat、realpath、open、stat 和最终身份检查。
- `files_list` 对普通文件串行 lstat。
- commands stdout/stderr 逐 chunk 使用 `Buffer.concat`。
- 大结果的 durable tool receipt 分块读取会重复加载和 hash 完整响应。

这些安全校验不能为了性能直接删除。应采用验证上下文复用、有界 producer/consumer、按区间读取和 Buffer[] 聚合。[CN-DOC]

### 10.2 对照结论

T3 的主要优化方向是把文件和 Git 能力变成统一的 project/environment RPC，并用 worktree、diff、PR 和线程投影直接服务用户界面。Crossnode 的主要成本来自跨机器工具往返和本地安全校验层叠加。

Crossnode 更适合新增批量工具 contract。

```text
batch_read(paths, expected_versions)
batch_stat(paths)
search(workspace, query, limit, cursor)
batch_patch(files, expected_versions)
```

每个 item 应返回 hash、version、content 或 not_modified、error 和 execution evidence。批量失败不能把已成功项变成自动重放。大结果应分页或返回 artifact reference。这样能减少远端 Agent 连续发起十几个小工具调用的 RTT，同时保留逐项审计和未知结果语义。[REC]

## 11. Git、Change Set 与 Pull Request

### 11.1 T3

T3 的 Git contract 直接建模仓库、local/remote ref、upstream、worktree、diff、commit、push 和 PR。Source Control provider 把 provider 细节封装在统一 driver 下，Pull Request、Issue、媒体读取、认证和限流能力可以按 provider 提供或缺省。

T3 的 project 和 thread 视图可以将 worktree、diff、commit、push 和 PR 作为 Agent thread 的后续操作。它的源代码管理面因此更接近完整开发工作流。

### 11.2 Crossnode

Crossnode P0 Host 当前明确执行本地 Git，并将输出与 execution node、workspace scope 和 operation evidence 绑定。`gitStatus()` 和 `gitDiff()` 会先做根检查、相对路径校验、文件 resolve 和结果上限。`ChangeSet` 在设计域模型中记录前后版本、文件列表和来源。

Crossnode 更强调修改是否发生在用户选择的真实工作区，以及写入前版本条件是否仍然成立。它当前的 Git provider 抽象和 PR 工作流没有 T3 那样完整的统一 contract。

### 11.3 建议

Crossnode 可以借鉴 T3 的 source-control driver 分层。

- `LocalGitDriver` 只处理本地节点和 workspace。
- `ChangeSetProjection` 负责 diff、前后 hash、operation、验证结果和 artifact。
- `RemoteProviderDriver` 负责 GitHub、GitLab 等 PR 和 issue，不能直接取得本地 Host grant。
- `ThreadSourceControlView` 将当前分支、worktree、变更集、测试和 PR 状态统一展示。

Git 命令仍应由本地 P0 Host 执行。远端 Agent 只能请求操作，不能绕过本地 workspace 和 grant。[REC]

## 12. 桌面、Web、移动端与多客户端

### 12.1 T3

T3 有 Electron desktop、Web、iOS 和 Android 客户端。服务端线程是共享事实，客户端主要通过 typed RPC、snapshot、事件流和 projection 读取。桌面主进程通过 `contextBridge` 暴露 `desktopBridge`，页面不能直接取得 `ipcRenderer`。桌面端还集成 SSH、WSL、Tailscale Serve、浏览器预览、窗口和系统权限。

移动端源码入口是 `apps/mobile/src/App.tsx`，并有 `connection`、`state`、`persistence`、`native` 和 `widgets` 目录。当前可确认连接初始化、设备审批、配对和状态管理存在源码入口，但每个功能的完整执行路径需要继续按目录展开，不能只凭目录名断言实现完整度。

### 12.2 Crossnode

Crossnode 的 Workbench 位于 `packages/workbench/src`，Workbench server 提供 Owner API、RPC、SSE、preview、terminal 和事件展示。原生桌面使用工作目录内的 `dist/workbench` 和 `dist/native/workbench-host.mjs`。Connection service 是本地常驻后台服务，窗口关闭不应结束托管连接或 durable runtime。

Crossnode 当前设计更偏向一个本地桌面工作站。多客户端共享已经有 SSE cursor、epoch/reset、事件和 Owner API 基础，但没有 T3 那种已经明确以 Web、桌面和移动端共同连接同一 environment server 为产品核心的客户端矩阵。

### 12.3 建议

Crossnode 如果增加 Web 或移动端，应先把以下能力固定成版本化 contract。

1. `EnvironmentSnapshot` 和 `ThreadShell`。
2. `after`、`epoch`、`high_water`、`snapshot_required` 和 `history_truncated`。
3. `execution_node`、`workspace_id`、`grant_state`、`approval_state` 和 `unknown_outcome`。
4. read-only observer 与 mutating Owner API 的独立权限。
5. 本地客户端断开不影响 Agent Host、CNS 或连接服务生命周期。

T3 的 IPC、RPC 和多客户端方法可以借鉴，T3 的默认 full-access Provider policy 不应作为 Crossnode 客户端默认授权。[REC]

## 13. 持久化、数据库与事实来源

### 13.1 T3

T3 environment server 使用 SQLite persistence。`DatabaseStorage`、`ProjectionStoreV2`、`ProjectStore`、`ThreadSearch`、`CheckpointStore`、`ProviderSessionRuntime` 和 `OrchestrationEventStore` 分别承担数据库、投影、项目、搜索、检查点、Provider runtime 和事件职责。

编排事件使用追加式 event store 和 SQLite projection。客户端拿到的 thread shell、thread projection 和 shell enrichment 都是从服务端事实计算出的视图。旧字段有 schema defaults，未知联合成员和兼容字段用于跨版本解码。

T3 Relay 使用独立的 Postgres 体系和 Cloudflare 运行组件。Relay 主要保存环境链接、设备、token、隧道、活动、投递和移动遥测相关状态。它不是 Agent 本地项目文件的唯一事实来源。

### 13.2 Crossnode

Crossnode 本地 Coordinator、P0 Host 和 connection-service 使用 SQLite 保存项目、操作、审批、连接、事件、grant 和恢复记录。Agent Host durable runtime 使用每个 runtime 私有目录中的 bootstrap、owner、lease 和 journal 文件。CNS bundle、stage、commit 和 remote runtime files 位于远端受保护目录。

Crossnode 的事实来源是分层的。

```text
Local operation and grant ledger
        + P0 Host execution receipt
        + Agent Host durable journal
        + Coordinator session/task projection
        + CNS owner and runtime evidence
```

不能简单把所有事件复制到一个云端数据库后删除本地 operation ledger。跨机器执行要求本地 Host 能在远端连接断开时继续判断原操作状态。

### 13.3 建议

Crossnode 可以引入 T3 式单事务投影，但应保持本地事实优先。

- P0 Host 的 operation receipt 仍是本地执行事实。
- Agent Host journal 仍是远端 Agent durable 事实。
- Coordinator 负责关联 session、turn、task、operation、approval 和 evidence。
- Workbench 只读取稳定 projection，不自行拼接多个底层表。
- Relay 或未来云端只保存连接、通知和经过授权的同步状态。

## 14. 性能、背压和可观测性

### 14.1 T3 已确认的性能设计信号

T3 源码和脚本显示以下性能方向。

- orchestration v2、WebSocket transport、contracts、client runtime、thread history、sync 和 shell 有专门性能测试线索。
- 线程回放按 sequence 分页，默认页大小可见为 256 的级别。
- Shell live stream 使用有界 grouping，例如 512 项或 50ms 窗口。
- thread live events 使用 coalesce 和 dedupe，避免重复消息体和 enrichment。
- client runtime 有 `remotePerformance.bench.ts` 和 `performance.bench.ts`。
- server 有 startup profiling、OS jank 检测、socket heartbeat 和 server metrics。
- Provider process 输出有 8MiB 默认流缓存，支持 error 或 truncate 模式。
- supervisor 对路由探测和重试进行有界管理。

T3 README 将性能称为产品特性，并把掉帧视为缺陷。README 没有给出普遍延迟、吞吐、CPU、RSS 或 P95/P99 数字，不能把源码结构转成 T3 的性能承诺。[T3-PUBLIC]

### 14.2 Crossnode 已确认的性能成本

现有 Crossnode 性能报告确认以下结构性成本。

1. durable journal 每个高频事件执行 JSON stringify、write 和 `fdatasyncSync`。
2. durable event 在 observer、control service、Coordinator 和 projection 之间多次 parse、stringify 和 Buffer 化。
3. bundle preparation 在同一启动生命周期内可能重复读取和 hash。
4. runtime retirement 使用固定轮询，并可能串行阻塞新 runtime 启动。
5. 多连接 recovery 完全串行。
6. 大工具结果分块读取会重复加载和 hash 完整响应。
7. workspace search 先枚举再扫描。
8. files list 和普通 read 路径存在重复 metadata 校验。
9. Owner snapshot reconciliation 有 N+1 查询。
10. commands 输出收集逐 chunk `Buffer.concat`。

这些路径的安全、完整性、owner、lease、unknown outcome 和 root binding 不能通过直接删除校验来换吞吐。现有报告建议 `BundleSnapshot`、`DurableEventPipeline`、`RetirementScheduler`、批量工具 API、snapshot plus cursor 和统一 trace。[CN-DOC]

### 14.3 性能对照

| 方向 | T3 的做法 | Crossnode 当前做法 | 推荐动作 |
|---|---|---|---|
| 事件合并 | coalesce、dedupe、bounded grouped stream | durable journal、逐 frame framing、backpressure | 保留 durable ACK 语义，先做事件分类和有限 group commit |
| 回放 | event store sequence + snapshot fallback | seq/offset + cursor + epoch/reset | 统一 Crossnode snapshot/cursor contract |
| 连接恢复 | supervisor route/generation/backoff | manager/runtime/worker recovery | 将 T3 generation 和 route policy 放入已有 connection-service |
| Agent 复用 | Provider session manager idle reuse | conversation runtime、control client、tool tunnel reuse | 保留现有复用，补 runtime retirement scheduler |
| 大结果 | bounded stream output、truncate | receipt 全量重读和重复 hash | 按区间读取，独立保存 size/digest |
| 多文件 | project/file/Git API | 远端 file batch 已支持，P0 工具仍有多次 RTT | 优先批量 read/search/patch，不做大协议重写 |
| 观测 | startup profile、jank、metrics、bench | control timing、CNS timing、历史性能夹具 | 统一 trace_id、request_id、node、runtime 和 phase |

### 14.4 平台判断

Crossnode 性能报告已经按 Windows、Linux 和 macOS 分开列出基准建议。

- Windows 重点是 named pipe、PowerShell/CIM、NTFS metadata、Defender 和 OneDrive。
- Linux 重点是 Unix socket、SSH RTT、`fdatasync`、`/proc`、overlayfs、NFS 和远端磁盘。
- macOS 重点是 Unix socket、APFS、隐私权限、原生进程启动和关闭。

T3 源码展示了客户端同步和多客户端性能方法，但没有提供可直接代替 Crossnode 三平台基准的数字。两者不能用单次平均值或模型响应时间互相替代。

## 15. 测试、CI、发布和可维护性

### 15.1 T3

T3 的公开 package scripts 和源码测试显示出较完整的分层验证。

- TypeScript 和 Effect 相关类型检查。
- server、Web、mobile 和 desktop 的单元测试。
- browser tests、截图测试、移动端行为和端到端测试。
- WebSocket、shell stream、orchestration v2、thread transport performance 和 startup profile。
- provider-specific tests 覆盖 Claude、Codex、Antigravity、OpenCode、ACP 和其他 provider。
- source-control driver、Git、PR、rate limit、worktree 和 diff tests。

这些测试证明的是测试存在和实现边界，不能证明所有网络、平台和云 Relay 场景已经通过真实环境验收。

### 15.2 Crossnode

Crossnode 当前已有针对 CNS、remote-control-client、remote-control-server、remote-controlled-runtime、slow frame、durable observer、backend durable turns、session durable turns、runtime bridge gate、bundle 和 prewarm 的测试。

连接服务已有真实 SSH fixture、MCP 子进程、worker crash recovery、supervisor restart、认证错误、授权到期、撤销、续期去重和操作不重放测试。P0 Host 已有文件、命令、Git、权限、审批、版本条件和 receipt 测试。

当前非 CNS 报告还确认了六项待修复缺陷，包括 preview SSE scope、trash clear cleanup、execution ticket leak、team cancellation state 和 pending summary reconciliation。沙箱降级问题已按用户要求从当前性能和 T3 对比主线排除，但它仍记录在独立非 CNS 报告中。

### 15.3 维护性判断

T3 的优势是把 provider、connection、contracts、source-control、desktop、mobile 和 relay 分成清晰包，并用 Effect layer 组合 server。Crossnode 的优势是对执行、权限和恢复边界做了更细的显式建模。

Crossnode 不应为了形式上对齐 T3 而整体引入 Effect、同样的包划分或 Relay 运行时。更有价值的是把已经存在但分散的 Crossnode 责任边界写成稳定 contract，并为每条边界补上 snapshot、cursor、generation、capability 和 evidence 的测试。[REC]

## 16. Crossnode 应吸收的 T3 设计

### A. 统一 ThreadShell 与完整投影

把 Workbench 列表需要的状态聚合为轻量 shell。Shell 只包含最新活动、最后事件、待审批、unknown、后台任务和执行位置。完整 session projection 按需读取。

收益是减少 Workbench 的 N+1 查询，降低历史回放成本，并为 Web、桌面和未来移动端复用同一 contract。

### B. 事件存储、投影和发布分层

以现有 Coordinator event、P0 Host operation 和 Agent Host journal 为基础，补充明确的 event store、projection store、publisher 和 cursor contract。发布只能发生在事实提交后。

收益是避免 SSE、CNS observer、Workbench refresh 和会话摘要各自定义恢复语义。

### C. Connection supervisor 的 generation 和 route policy

将 T3 的 generation、候选路由、冷却、退避和状态流加入已有 connection-service。服务 IPC ready 与远端恢复分开，多个连接使用 2–3 路有界并行恢复。

收益是改善断线切换和多连接冷启动，不需要改变本地权限模型。

### D. Provider capability contract

对现有 Agent Host 适配器统一表达 resume、steer、interrupt、compact、fork、rollback、MCP、background work、native session 和 context handoff。未支持的能力要结构化返回，而不是由 Coordinator 猜测。

收益是让跨厂商交接和 UI 能力显示更准确。

### E. 可选的 thread worktree 生命周期

补充 thread worktree 的创建、状态、路径、清理、失败恢复和 Git 关联，但保持项目直接工作区作为默认选项。Worktree 创建必须受本地 Host、项目 grant 和 workspace root 保护。

收益是支持并行 Agent，而不改变单用户日常路径。

### F. Source-control driver

将本地 Git、远端 PR provider、diff、Change Set 和验证证据拆成可替换 driver。远端 Agent 只提交请求，本地 Host 仍执行本地 Git 和文件变更。

收益是未来接入多个 Git 平台，同时保持执行位置可审计。

### G. 多客户端只读观察器

先支持第二客户端对同一 thread 的 snapshot plus cursor 只读观察，之后再开放显式 Owner 操作。客户端断开不影响 Agent Host、CNS、连接服务和 durable runtime。

收益是获得 T3 式共享线程体验，同时不扩大远端客户端的执行权限。

## 17. Crossnode 不应直接复制的 T3 设计

| T3 机制 | Crossnode 的处理 |
|---|---|
| Provider policy 的 `full-access` 默认模式 | 不能作为本地 Host 默认授权。远端 Agent policy 只能限制请求，不能扩大本地 grant |
| Environment server 直接成为执行事实来源 | Crossnode 仍以本地 P0 Host 和远端 durable journal 作为分层事实来源 |
| 公共 Relay、Cloudflare Tunnel、DPoP SaaS | 只有在公网多端访问成为明确需求时单独引入，不能替换 CNS 或本地 Owner API |
| 强制每个 thread 使用 worktree | 保持可选。单用户直接工作区和版本条件路径仍是首发主路径 |
| Provider 统一成同一套原生协议 | 统一 capability 和 projection，保留 Claude、Codex、DSH 等原生会话差异 |
| 用 WebSocket session 重建代替 durable operation lookup | 连接重建不能推断写操作结果，必须查询原 operation、owner 和 journal |
| 复制 T3 的 Effect layer 和全套包结构 | 借鉴责任边界和测试方法，不为架构外观重写现有 TypeScript 模块 |
| 删除 `fdatasync`、lease、owner 或完整性 hash | 这些是 Crossnode 的执行和恢复语义。性能改造必须先区分 ACK 前 durable 事件和可重建中间事件 |

## 18. 推荐实施顺序

### 阶段 0 先固定证据和契约

- 固定 T3 参考 commit 和 Crossnode 当前源码版本。
- 为 Crossnode 事件、snapshot、cursor、generation、capability 和 evidence 建立契约样例。
- 在 trace 中加入 `trace_id`、`request_id`、`session_id`、`operation_id`、`node_id`、`runtime_id`、`platform`、`transport`、`phase`、`queue_ms`、`server_ms`、`reused`、`shared` 和 `outcome`。
- 不记录 prompt、文件内容、token、密码或环境变量。

### 阶段 1 先做低风险高收益改造

- Workbench 引入统一 ThreadShell。
- `pending.summary`、Owner snapshot 和 reconciliation 使用批量查询。
- connection-service 服务 ready 与连接 recovery 分离。
- 多连接恢复改成固定 2–3 路并发。
- 大工具结果改为按区间读取。
- P0 Host search 使用有界 producer/consumer。
- commands 输出使用 Buffer[]，避免逐 chunk concat。

### 阶段 2 做协议和运行时边界

- 引入 Provider capability contract。
- 引入 connection generation 和 route health。
- 收敛 EventStore、ProjectionStore、Publisher 和 SnapshotCursorContract。
- 将 durable event 分为 ACK 前强持久化事件与可短窗口 group commit 事件。
- 依据慢消费者基准决定是否拆 control/data channel。

### 阶段 3 做用户可见的 T3 式体验

- thread worktree 作为可选模式。
- Source-control driver 和 Change Set view。
- 第二客户端只读观察同一 thread。
- 多客户端恢复、慢消费者、history truncation 和 snapshot-required 的真实测试。
- 未来再评估 Web、移动端和公网 Relay。

### 阶段 4 用基准决定 CNS 细节重构

- `BundleSnapshot` 减少同一生命周期内的重复读取和 hash。
- `DurableEventPipeline` 管理 append、group commit、seq/offset 和 fan-out。
- `RetirementScheduler` 管理 idle runtime、control client、bundle 引用和容量 reservation。
- 只有基准证明共享 control socket 存在队头阻塞时，才引入有限 control/data channel 分离。

## 19. 最终判断

T3 是值得借鉴的成熟控制平面参考，尤其适合 Crossnode 学习以下产品化能力。

```text
Provider capability abstraction
+ ThreadShell and full projection
+ Event store and projection transaction
+ Snapshot plus cursor recovery
+ Multi-route connection supervisor
+ Multi-client shared thread
+ Source-control and worktree view
+ Continuous performance tests
```

Crossnode 的独特价值在另一条链路。

```text
Local Host authority
+ Project and workspace grants
+ Expected-version writes
+ Operation ledger
+ Unknown-outcome protection
+ Remote CNS preparation reuse
+ Durable owner and lease proof
+ Native session preservation
+ Cross-platform execution evidence
```

因此最合适的方向是局部融合，不是整体重构。

```text
保留 Crossnode 的本地执行权威和 durable recovery
            ↓
吸收 T3 的 projection、cursor、supervisor、provider capability
            ↓
以批量工具和多客户端观察降低跨机器 RTT
            ↓
用三平台 P95/P99 基准决定 CNS data path 是否继续拆分
```

本报告没有声称 T3 的内部实现覆盖其公开产品的所有能力，也没有把 T3 未公开的性能数字当成事实。T3 的普通 SSE 端点没有从源码摘要中确认事件 ID 和断点续传，完整恢复语义来自 orchestration WebSocket 和事件存储。Crossnode 的非 CNS 六项缺陷仍属于独立修复范围，本报告只将其作为对比背景，没有在本轮修改业务代码。

## 20. 主要来源

### T3

- [T3 README](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/README.md)
- [T3 server](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/apps/server/src/server.ts)
- [T3 WebSocket and RPC](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/apps/server/src/ws.ts)
- [T3 orchestration v2](https://github.com/pingdotgg/t3code/tree/f1e390665a119c59ca01492713fa161a5e07200b/apps/server/src/orchestration-v2)
- [T3 provider core](https://github.com/pingdotgg/t3code/tree/f1e390665a119c59ca01492713fa161a5e07200b/packages/provider-core/src/server)
- [T3 client runtime](https://github.com/pingdotgg/t3code/tree/f1e390665a119c59ca01492713fa161a5e07200b/packages/client-runtime/src)
- [T3 contracts](https://github.com/pingdotgg/t3code/tree/f1e390665a119c59ca01492713fa161a5e07200b/packages/contracts/src)
- [T3 source control](https://github.com/pingdotgg/t3code/tree/f1e390665a119c59ca01492713fa161a5e07200b/packages/source-control-core/src/server)
- [T3 desktop](https://github.com/pingdotgg/t3code/tree/f1e390665a119c59ca01492713fa161a5e07200b/apps/desktop/src)
- [T3 mobile](https://github.com/pingdotgg/t3code/tree/f1e390665a119c59ca01492713fa161a5e07200b/apps/mobile/src)
- [T3 relay](https://github.com/pingdotgg/t3code/tree/f1e390665a119c59ca01492713fa161a5e07200b/infra/relay/src)

### Crossnode

- [项目设计书](../PROJECT_DESIGN.md)
- [CNS 托管连接服务](CLOUD_CONTROL_SERVICE.md)
- [Connection Service](CONNECTION_SERVICE.md)
- [Crossnode 本地与 CNS 性能报告](CROSSNODE_PERFORMANCE_REVIEW_20261123.md)
- [CNS 设计排查报告](CNS_DESIGN_REVIEW_20261123.md)
- [非 CNS 设计排查报告](NON_CNS_DESIGN_REVIEW_20261123.md)
- [Coordinator conversation runtimes](../packages/coordinator/src/conversation-runtimes.ts)
- [CNS preparation](../packages/coordinator/src/cns-preparation.ts)
- [Remote control client](../packages/coordinator/src/remote-control-client.ts)
- [Remote controlled runtime](../packages/coordinator/src/remote-controlled-runtime.ts)
- [Remote control service](../packages/agent-host/src/remote-control-service.ts)
- [Durable runtime journal](../packages/agent-host/src/durable-runtime.ts)
- [Durable runtime observer](../packages/agent-host/src/durable-runtime-observer.ts)
- [P0 Host files](../packages/p0-host/src/files.ts)
- [P0 Host Git](../packages/p0-host/src/git.ts)
- [Connection manager](../packages/connection-service/src/manager.ts)
- [Connection runtime](../packages/connection-service/src/runtime.ts)
- [Workbench server](../packages/workbench/server.ts)
