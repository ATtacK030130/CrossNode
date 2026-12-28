# Crossnode 跨厂商多 Agent `/swarm` 协作架构与实现设计规范（v2.0）

> 版本：v2.0（截至 2026-12-01 已落地架构基线；承接并升级 [SWARM_COLLABORATION_DESIGN_20261128.md](SWARM_COLLABORATION_DESIGN_20261128.md) v1.1 初版方案）  
> 基线日期：2026-12-01（Asia/Shanghai）  
> 唯一源码目录：`D:/PythonCode/Agent/work`  
> 状态分级（严格区分静态代码、自动化测试与真实 CLI 实测）：
> - **代码实现**：Batch A–D 核心领域内核、Coordinator 编排、12 个 Agent MCP 工具、18 个 Owner RPC、四厂商逃生口封堵、多分支 Staging 合流、0-Token Watchdog 与 Workbench 前端 4-Tab 交互面板均已编码落地。
> - **自动化测试**：已覆盖 14 份专项测试套件（见 [第 8 章](#8-测试验证矩阵实机验收现状与后续演进台账)）。
> - **实机验证**：已完成跨厂商实机链路验证（本地 Antigravity Coordinator + 远端 SSH `美8-Claude Code` Worker 委派创建文件、越界路径 `SCOPE_DENIED` 拦截、Host 认证证据采集与独立验收，记录见 [swarm-work-log-4dd61e80c0cb482a.md](../swarm-work-log-4dd61e80c0cb482a.md)）；其余四厂商极限并发、DSH 双开与重启恢复实机项保留在 [第 8.2 节](#82-待实机验证与演进台账) 台账中，不以单测代替全矩阵实机验收。

---

## 目录

- [0. 定位、五层源码架构与 v1.1 → v2.0 演进摘要](#0-定位五层源码架构与-v11--v20-演进摘要)
- [1. 拓扑结构、跨厂商槽位授权、权限收敛与四厂商逃生口封堵](#1-拓扑结构跨厂商槽位授权权限收敛与四厂商逃生口封堵)
- [2. 双轴状态机、双轨唤醒投递与三层防死循环引擎](#2-双轴状态机双轨唤醒投递与三层防死循环引擎)
- [3. 共享留言板协议、两级上下文迁移与证据真相分离](#3-共享留言板协议两级上下文迁移与证据真相分离)
- [4. 工作区隔离、本机防越狱与四阶段 Staging 合流流水线](#4-工作区隔离本机防越狱与四阶段-staging-合流流水线)
- [5. 分布式容错、unknown 局部屏障、0-Token Watchdog 与调度隔离](#5-分布式容错unknown-局部屏障0-token-watchdog-与调度隔离)
- [6. 完整协议契约、SSE 事件流与 SQLite 10 表数据模型](#6-完整协议契约sse-事件流与-sqlite-10-表数据模型)
- [7. Workbench 前端 `/swarm` 交互与 `SwarmPane` 架构](#7-workbench-前端-swarm-交互与-swarmpane-架构)
- [8. 测试验证矩阵、实机验收现状与后续演进台账](#8-测试验证矩阵实机验收现状与后续演进台账)

---

## 0. 定位、五层源码架构与 v1.1 → v2.0 演进摘要

### 0.1 与现有多 Agent 机制的边界

| 机制 | 核心入口 | 协作形态与边界 |
|---|---|---|
| **Teams / Squads** | [packages/teams/src/contracts.ts](../packages/teams/src/contracts.ts)、[team-service.ts](../packages/coordinator/src/team-service.ts)、[SQUAD_COLLABORATION_DESIGN.md](SQUAD_COLLABORATION_DESIGN.md) | 偏重主管派单 + DAG 任务队列 + 每次新建会话 + 长期编队评价，适合结构化固定流水线。 |
| **Inline Call（侧车呼唤）** | [conversation-calls.ts](../packages/coordinator/src/conversation-calls.ts) | 主对话驱动的同步批次侧车咨询，无共享留言板、无自主互 `@` 唤醒与工作树合流。 |
| **Swarm（`/swarm`，本文规范）** | `packages/swarm` + [swarm-service.ts](../packages/coordinator/src/swarm-service.ts) + [ui-swarm-pane.tsx](../packages/workbench/src/ui-swarm-pane.tsx) | 挂载于任意项目单聊会话的**常驻对话态 + 1 级扁平共享留言板 + 树状动态派生（0/1/2 层）+ 独立 Git Worktree 暂存合流**独立协作内核，不破坏现有单聊与 Teams/Squads 记录。 |

### 0.2 五层源码架构总览

```mermaid
flowchart TD
    UI["Workbench 前端层<br/>ConversationDetail / lib-swarm-core / lib-swarm / ui-swarm-pane"]
    API["HTTP RPC & SSE 控制传输层<br/>POST /api/v1/rpc (18 Owner RPCs) · GET /api/v1/events & system-events"]
    Coord["Coordinator 编排调度层<br/>swarm-service.ts · backend-dispatch.ts · execution-scheduler.ts · checkout-leases.ts · workspaces.ts"]
    Domain["Swarm 纯领域内核 (packages/swarm)<br/>contracts · store (10 SQLite 表) · router · evidence · handoff · landing · watchdog"]
    Host["P0 Host 鉴权与 MCP 裁剪层<br/>p0-host/host.ts · contracts/swarm-tools.ts · contracts/tool-scope.ts · mcp-bridge/main.ts"]
    Runtime["四厂商 Agent Runtime 与硬封堵层 (packages/agent-host)<br/>swarm-controls.ts · claude / claude-sdk · codex · antigravity · dsh"]

    UI <-->|"JSON-RPC / SSE swarmTicks"| API
    API <--> Coord
    Coord <--> Domain
    Coord <-->|"单轮 grant_id / 唤醒 / 插话 / Worktree"| Host
    Host <-->|"按 depth 裁剪 12 个 swarm_* MCP 工具"| Runtime
```

### 0.3 复用的 Crossnode 底座清单

| 底座能力 | 源码入口 | 在 Swarm 中的复用方式 |
|---|---|---|
| 四厂商能力单一真相源 | [provider-capabilities.ts](../packages/coordinator/src/provider-capabilities.ts) | 统一判定 `native_fork`、`live_inference_update`、`native_interjection`、`requires_exclusive_home` |
| 常驻会话与会话权柄 | [conversation-runtimes.ts](../packages/coordinator/src/conversation-runtimes.ts)、[sessions.ts](../packages/coordinator/src/sessions.ts) | 常驻暖池按 `member.conversation_id` 复用；单轮 `grant_id` 结算即撤，闲置进程零项目写权；暖池按 `depth` 分级保活 |
| 原生运行中插话 | [native-interjection.ts](../packages/agent-host/src/native-interjection.ts)、[conversation-runtimes.ts](../packages/coordinator/src/conversation-runtimes.ts) | 仅用于 `priority = 'urgent'` 抢占轨，遵循 `accepted / rejected / unknown` 诚实回执 |
| Git Worktree 与独占写租约 | [workspaces.ts](../packages/coordinator/src/workspaces.ts)、[checkout-leases.ts](../packages/coordinator/src/checkout-leases.ts) | 独立工作树 `swarm/<short_id>/<slug>`、`LeaseOwnerKind` 扩展 `'swarm_member' | 'swarm_verification' | 'swarm_landing'` |
| 自适应执行调度器 | [execution-scheduler.ts](../packages/coordinator/src/execution-scheduler.ts) | 叠加 `P0–P3` 优先级泳道、`SWARM_CONTROL_PLANE_RESERVED` 与 `SWARM_WORKER_CAP` 准入约束 |
| 不可变制品与 Host 操作台账 | [artifacts.ts](../packages/coordinator/src/artifacts.ts)、[host.ts](../packages/p0-host/src/host.ts) | 承载大附件与长文本，以及不可伪造的 `<host_attested_evidence>` 与操作回执分页查证 |

### 0.4 相对 v1.1（2026-11-28）设计基线的核心演进

| 维度 | v1.1 初版设计（2026-11-28） | v2.0 已落地实现（2026-12-01） |
|---|---|---|
| **SQLite 数据模型** | 8 张核心表；`swarms.host_conversation_id` 无条件 `UNIQUE` | **10 张表**：新增 `swarm_intents`、`swarm_start_intents` 幂等表；`swarms` 改用部分唯一索引 `WHERE status IN ('active','paused','needs_attention')`（支持同一单聊先后开启多轮 Swarm）；`swarm_members` 新增 `wake_counted_seq` 防重复计费 |
| **Owner 控制面 RPC** | 8 个基础 RPC | **18 个 Owner RPC**：新增 `swarm.list`、`landing_confirm`、`landing_abort`、`member_cancel`、`member_kill`、`member_switch_model`、`land_plan`、`land_execute`、`board_read`、`inspect_evidence`，并支持 `swarm.send` 携带 `attachments`、`from_main_chat`、`await_dispatch` |
| **正文与防循环阈值** | 正文上限 `12,000`；纯文本互 `@` `5/6` 跳；单对硬顶 `12–16` 跳 | 正文/Brief 上限提升至 **`16,000`**；纯文本互 `@` 软/硬阈值调至 **`7 / 9` 跳**；单对硬顶调至 **`28` 跳**；速率限制 `12 次 / 60s` |
| **Worktree 本机防越狱** | Claude 禁 `Edit/Write/NotebookEdit` | Claude 额外禁原生 **`Bash`** 并对全员 Swarm 传 `--allowedTools mcp__crossnode__*`；Worker 额外禁 `EnterPlanMode/ExitPlanMode`；Codex/DSH 在 `worktree_jailed_writes` 下将原生沙盒钳制为 `read-only` + `approval_policy: 'never'` |
| **Watchdog 与恢复** | 静默停滞发板唤醒；本机重启双证明 | `nudge_quiescent_stall` 支持 `silent: true` 内部静默唤醒减少板上噪音；重启恢复新增 `SESSION_ALREADY_TERMINAL` 清洁自动降级规则 |
| **前端布局与 Tab** | 右栏 3 Tab（Overview / Board / 成员钻取） | 右栏复用 `TaskBrowser` 抽屉持久化零闪烁恢复，落地 **4 Tab**：`Overview`、`Board`、`Members`、`Graph`（三层 SVG 拓扑图），且支持将草稿中的 Call 胶囊自动提升为 `/swarm` 内联 `@` 槽位 |

---

## 1. 拓扑结构、跨厂商槽位授权、权限收敛与四厂商逃生口封堵

### 1.1 控制树（同厂商锁 + `@` 跨厂商槽位）× 1 级扁平留言板

```mermaid
flowchart TD
    User["User（唯一人机交互源）"] --> Coord["@coordinator (depth=0, 主会话厂商 P0)"]

    Coord -->|"自主 swarm_spawn（硬锁同 Profile / P0）"| W1["Worker-A (depth=1, P0)"]
    Coord -->|"凭 authorized_slot_id（用户 @ 胶囊授权跨厂商）"| W2["Worker-B (depth=1, P1)"]
    W1 -.->|"原生 subagent（按 subagent_policy）"| S1["Worker-A 的 subagent（不是 Swarm 成员）"]

    Coord <--> Board["Shared Message Board（1 级扁平公共留言板，不可变递增 seq）"]
    W1 <--> Board
    W2 <--> Board
```

### 1.2 七条架构硬不变量（代码级强制）

1. **唯一根节点**：`@coordinator` 固定为发起 `/swarm` 的主会话本身（`depth = 0`，`origin = 'host_conversation'`），独享成员管理工具（`swarm_spawn`、`swarm_models`、`swarm_switch_model`、`swarm_cancel_turn`、`swarm_kill`）与全局控制工具（`swarm_overview_update`、`swarm_land_plan`、`swarm_land_execute`）、`mentions: ["all"]`、`priority: "urgent"` 与跨厂商槽位可见性。
2. **双模起盘与同 Profile 派生硬锁**：
   - 未传 `authorized_slot_id` 时，[store.ts](../packages/swarm/src/store.ts#L1155-L1161) 强制锁定 Coordinator 自身的 `agent_profile_id`、`provider`、`node_id`（`origin = 'autonomous_spawn'`），仅允许切换同 Profile 下的 `model` 与 `reasoning_effort`；`swarm_models` 默认返回 Coordinator 自身 Profile 的可用模型，传 `target_name` 时返回该成员的。
   - 传入 `authorized_slot_id` 时，原子校验 `spawned_count + batch_size <= max_instances`（否则抛 `AUTHORIZED_SLOT_EXHAUSTED`），且**禁止覆盖用户在该 `@` 胶囊中锁定的 `model` 与 `reasoning_effort`**（否则抛 `SCOPE_DENIED`）。
   - 运行期用户可在主聊继续输入 `@外部Agent` 追加新槽位（[store.ts](../packages/swarm/src/store.ts#L786-L807) 按同 `(agent_profile_id, provider, node_id, model, reasoning_effort)` 自动合并增额，并对同 Profile 变更模型/思考强度的旧未用尽槽位做结清封口）。
3. **只有 Coordinator 增减成员，`kill` 不级联**（2026-12-24 用户决定，取代原来的 `0 → 1 → 2`）：
   - 层级为 `@coordinator → worker → 原生 subagent`。Worker 需要加人时用 `swarm_post` 向 `@coordinator` 说明想怎么拆；自己切片内的并行子任务用自带 subagent。单批 `swarm_spawn` 上限 `SWARM_LIMIT_MAX_SPAWN_BATCH = 8`（支持单人、`n` 副本或 `tasks[]` 分片，命名 `<name>-1..k`）。
   - Worker 只有 `swarm_status`、`swarm_post`、`swarm_read_board`、`swarm_inspect_evidence`。其余 8 个工具只在 `SWARM_COORDINATOR_ONLY_TOOLS`（[tool-scope.ts](../packages/contracts/src/tool-scope.ts)）定义一次，MCP 清单与服务端共用。
   - 部分 worker 用不了自带 subagent（Pi 不支持，DSH 取决于已装版本，或用户把子任务设为 `off`）。这时 Coordinator 每轮会收到 `<swarm_workers_without_subagents>`，提醒它先数清独立部分，再按份数派 worker；没有这类 Agent 时不注入。
   - 旧 Swarm 里已有的 `depth = 2` 成员继续可用，由 Coordinator 管理。
   - `swarm_kill` **不级联销毁**下级成员，返回值明确列出 `orphaned_children`；管理鉴权统一为 `canManage(actor) = (actor === 'coordinator')`。
4. **扁平通信**：全体成员接入同一张 1 级共享留言板，任意跨厂商、跨层级成员可直接通过结构化 `mentions[]` 点对点交接。
5. **人机交互隔离**：仅 `@coordinator` 可进入 `waiting_for_user` 并向用户发起提问或审批；所有 Worker 强制标记 `unattended: true`，任何原生提问、计划模式切换或审批请求在 Host 与厂商适配器两层均被硬拒绝，引导其回板 `@coordinator`。
6. **二值权限与单调收敛**：
   - 权限档位仅 `read_only (0)` 与 `workspace_full (1)`，派生时强制满足 `child_perm <= parent_perm <= swarm.permission_ceiling`。
   - `read_only` 成员禁止申请 `workspace: 'worktree'`（抛 `INVALID_REQUEST`）。
   - 主会话为 `read_only` 时天花板锁死 `read_only`；为 `full_access` 时直通 `workspace_full`；为 `ask` / `auto` 时由前端弹出一次性写上限确认框记录 `write_ceiling_confirmed`。
7. **单轮独立身份与防冒充**：
   - 每次派发回合均签发独立 `session_id` + 独立 3600s `grant_id`（附带 `grant.swarm: { swarm_id, member_id, member_name, role, depth, unattended }`），回合结算立即撤销。
   - [swarm-service.ts](../packages/coordinator/src/swarm-service.ts#L1511-L1535) 的 `authenticateCaller` 100% 从 `grant.swarm` 推导调用者身份，并校验 `member.active_grant_id === grant.id` 与 `swarm.project_id === grant.workspace_id`，彻底杜绝子代理冒充。

### 1.3 四厂商原生逃生口硬封堵与隔离矩阵

核心实现位于 [packages/agent-host/src/swarm-controls.ts](../packages/agent-host/src/swarm-controls.ts)、[packages/p0-host/src/host.ts](../packages/p0-host/src/host.ts#L68-L91) 及各厂商适配器：

| 层级 / 厂商 | 硬封堵与隔离手段 | 必禁清单与行为约束 | 精确例外与关键补丁 |
|---|---|---|---|
| **P0 Host & MCP 桥** | `grant.workspace_jailed`（2026-12-23 用户决定：仅 `read_only` 成员或主会话非 `full_access` 时的 Worker 为 `true`；`workspace_full` 且主会话 `full_access` 的 Worker 为 `false`，等同主会话）+ `grant.swarm.unattended` + `ScopedExtensionTools.discover()` | 拒绝 `agent_user_input` / `agent_native_approval` 及需弹窗审批的 `mutate()`；jailed 时硬拒工作区外绝对路径读写；按 `swarm_role`/`swarm_depth` 动态过滤内置 MCP 工具清单；全体成员沿用主会话的扩展选择（`extension_ids`/`disabled_extension_ids`），主会话关掉的 MCP/Skill 成员也用不了 | `TaskBrowsers` 仅接受 `conversation_turns`/`team_jobs` 目标，Swarm Worker 运行于 `sws_*` 会话且 `browser_ids: []`，自动隔离主聊任务浏览器持久化 |
| **Claude** | `--disallowedTools`（[claude.ts](../packages/agent-host/src/claude.ts)）+ SDK `disallowedTools`（[claude-sdk-runtime.ts](../packages/agent-host/src/claude-sdk-runtime.ts)）+ `PreToolUse` `^Agent$` 与 `^SendMessage$` 钩子 + `can_use_tool` 拦截 | **全员**：`ListAgents`、`EnterWorktree`、`ExitWorktree`、`Workflow`、`CronCreate`/`CronDelete`/`CronList`、`ScheduleWakeup`、`Monitor`、`RemoteTrigger`（2026-12-23 用户决定：Worker 的 `Agent` 不再写死禁用，改由 `PreToolUse` 钩子按用户 `subagent_policy` 控制）；`SendMessage` 只能发给本会话自己派生的 subagent，subagent 只能回报 `main`（2026-12-24 用户决定），发给其他会话会被拒绝并指向 `swarm_post`<br>**Worker（`unattended`）**：额外禁 `AskUserQuestion`、`EnterPlanMode`、`ExitPlanMode`；拒绝 `request_user_dialog` 与 `elicitation`<br>**独立 Worktree 写 Worker（`worktree_jailed_writes`）**：额外禁 `Edit`、`Write`、`NotebookEdit`、`Bash`（进程级 `disallowedTools` 被 `Agent` 子代理继承） | 全员 Swarm 显式传 `--allowedTools mcp__crossnode__*`（保障 `read_only` 对应受限/只读模式下 MCP 工具免交互放行）；`unattended` 下 `can_use_tool` 仅自动放行 `mcp__crossnode__*` 与 `TodoWrite`，其余拒绝 |
| **Codex** | `-c features.multi_agent=false`（仅 `subagent_policy === 'off'` 时启用，[codex.ts](../packages/agent-host/src/codex.ts)）+ 启动后 `assertCodexMultiAgentDisabled` 复核 | 2026-12-23 用户决定：Worker 遵循用户 `subagent_policy`（`off` 关闭多代理，`balanced`/`aggressive` 放行并继承线程级沙盒）；`unattended` 仍设 `features.default_mode_request_user_input=false`，并拒绝 `mcpServer/elicitation/request`、`item/tool/requestUserInput` 及命令/文件审批请求 | `read_only` 或 `worktree_jailed_writes` 下 `clampSwarmNativeControls` 将 Codex 原生沙盒钳制为 `read-only` + `approval_policy: 'never'`（子线程继承），写/执行全走 Crossnode MCP |
| **Antigravity (`agy`)** | 遵循用户 `subagent_policy`（2026-12-23 用户决定：Worker 与 Coordinator 统一走 `resolveEffectiveSubagentPolicy`）+ 独立运行目录 fail-closed `PreToolUse` Hook（[antigravity-subagents.ts](../packages/agent-host/src/antigravity-subagents.ts)）+ 策略注入 `antigravitySwarmPolicyContext` | `send_message`、`manage_subagents` 只能用于自己派生的 subagent，subagent 可回报父会话（2026-12-24 用户决定；按 `brain/<父会话>/.system_generated/subagents/<子会话>.json` 核对）；拦截 `define_subagent`、`run_workflow`、`schedule`、`swarm` 及 MCP-less 类型（`research`/`explore`/`DeepInvestigator`/`DeepCoder`/`BrowserSubagent`）与非 `Workspace="inherit"`；`unattended` 额外拦截 `ask_question` 并关闭 `askHandler` | **精确放行 `invoke_subagent(TypeName === 'image-generator')`**；`balanced`/`aggressive` 下允许 `TypeName="self"` + `Workspace="inherit"`（继承 Crossnode MCP 与成员 grant）；Swarm 下策略文件损坏/丢失严格 fail-closed 为 `off` |
| **DSH** | [dsh.ts](../packages/agent-host/src/dsh.ts) + [dsh-session-controls.ts](../packages/agent-host/src/dsh-session-controls.ts) 策略控制与缺能力降级 + 独立 `ephemeral_dsh_home` | 2026-12-23 用户决定：Worker 同样加载 `subagents` 插件并按 `subagent_policy` 开关（缺生命周期能力时降级关闭并硬拦截子代理工具）；`unattended` 移除 `nativeState`/`userQuestions` 并对父子会话双层拒绝提问与审批 RPC；`read_only`/`worktree_jailed_writes` 钳制原生沙盒为 `read-only` + `never` 且 `agent/pre-step` 对所有子会话只收窄不放宽 | `prepareEphemeralDshHome` 分配 `<state_dir>/swarm-dsh-homes/<swarmId>/<memberId[_eN]>`（`0o700` + `.crossnode-home` 标记，零凭据复制，严禁 `.credentials.yaml`/`.env`/`cordis.patch.yml`），突破独占目录锁；每轮结束后 `crossnode/waitChildren` 等待子代理收尾 |

---

## 2. 双轴状态机、双轨唤醒投递与三层防死循环引擎

### 2.1 逻辑成员态 × 正交物理运行态

```mermaid
stateDiagram-v2
    [*] --> spawning
    spawning --> queued : 初始 brief / 指令入板
    queued --> working : 调度器准入 + 签发单轮 grant_id
    working --> waiting : 回合成功且无未读唤醒（立刻撤销 grant_id）
    working --> queued : 回合成功但 pending_wake_seq > delivered_seq
    working --> waiting_for_user : 仅 depth=0 Coordinator 允许
    waiting_for_user --> queued : 用户 swarm.send 或审批完成
    waiting --> queued : 新 @mention 唤醒（经防抖合并）
    working --> stopped : 显式暂停 / 取消 / 重启清洁恢复
    waiting --> stopped : 暂停或冷休眠
    stopped --> queued : 新 @mention 或 swarm.resume 复活
    working --> failed : 确定性失败（配额/认证/崩溃）
    failed --> queued : swarm.resume 或切模型后重唤
    working --> unknown : 失联 / urgent steer 未确认 / 存在未决写回执（局部隔离）
    unknown --> stopped : 重启双证明清洁恢复 或 swarm.reconcile_unknown(stopped)
    unknown --> failed : swarm.reconcile_unknown(failed)
    unknown --> killed : swarm.reconcile_unknown(kill)
    waiting --> killing : swarm_kill（通过未合流护栏）
    stopped --> killing : swarm_kill（通过未合流护栏）
    failed --> killing : swarm_kill（通过未合流护栏）
    killing --> killed : 清理 Worktree / ephemeral_dsh_home
    killed --> [*]
```

| 物理态 `runtime_state` | 语义与资源保护 |
|---|---|
| `warm` | 常驻 CLI 在空闲池待命（单轮 `grant_id` 已撤销，零项目写权）。暖池驱逐分（[swarm-service.ts](../packages/coordinator/src/swarm-service.ts#L4369-L4395)）：活跃 Swarm `Coordinator = 300`、`depth=1 Worker = 200`、`depth=2 Helper = 100`、普通单聊 `= 0`，超容优先冷存深层 Helper |
| `cold` | 进程已回收、失败、取消或切换模型后待冷恢复，持久化保留 `native_session_id` 与板游标 |
| `active` | 正在执行回合，持有单轮 `grant_id`、`SessionAuthority` 及必要的写租约 |
| `reconnecting` | Linux SSH Durable Worker 通道闪断重连中，逻辑态保持 `working`，绝不触发重复唤醒 |

### 2.2 双轨唤醒、游标合并、主聊路由与附件透传

每个成员维护 4 个单调板序号游标：`delivered_seq`（已投递进上下文）、`acked_seq`（已结算确认）、`pending_wake_seq`（最高有效唤醒序号）、`wake_counted_seq`（已计入 Epoch 预算的最高序号，防止队列/派发重复扣预算）。

1. **Normal 轨道（默认，四厂商 100% 统一语义）**：
   - 成员处于 `waiting | stopped | failed`：更新 `pending_wake_seq` → 经防抖（同级互 `@` **`350ms`** `SWARM_PEER_WAKE_DEBOUNCE_MS`；用户指令/`brief`/`urgent` 为 `0ms`）→ 入 `queued` → 经调度器准入 → 一次性打包 `(delivered_seq, board_head_seq]` 为 `<swarm_board_delta>` 派发新回合。
   - 成员处于 `working | queued`：**绝不中途调用原生 `interject()` 打断**；在成员执行任意 `swarm_*` 工具时通过返回字段 **`piggyback_delta`** 零额外回合捎带最新增量并推进 `delivered_seq`；回合结束若仍存在 `pending_wake_seq > delivered_seq` 则无缝转入下一轮 `queued`。
   - **静默回合零 Token 兜底**：Worker 回合成功结算且本轮未发任何 `swarm_post` 时，`handleSilentTurnEnd` 自动抽取末轮最终助手文本以 `kind: 'system_fallback'` 上板并唤醒 `wakeOriginMember ?? spawned_by ?? coordinator`。
2. **Urgent 轨道（`priority = 'urgent'`，仅 Coordinator / User）**：
   - `deliverUrgentToWorkingTargets` 查询 `interjectionCapabilityForSession`：
     - 支持原生插话（Claude / Codex / AGY）：以确定性 `steerId` 发送合并增量（`depth=0` 同步附 `<swarm_authorized_slots>`）；`accepted` 推进 `delivered_seq`（`mid_turn_steer`），`rejected` 无损降级 `queued_next_turn`，`unknown` 或通信异常立即将该成员隔离为 `unknown / cold`（`URGENT_STEER_UNCONFIRMED`）。
     - 不支持原生插话（如 DSH）：默认返回 `queued_next_turn (unsupported_by_provider)`；仅当调用方显式传 `interrupt_if_unsteerable: true` 时取消当前回合后立即重排（`cancelled_and_requeued`）。
3. **主聊追问与附件透传**：
   - `swarm.start` 与 `swarm.send` 均支持结构化 `attachments: [{ artifact_id }]`（最多 20 项，附带 `swarm_spawn` / `swarm_post` 的 `artifact_ids` 传递到 Worker 派发上下文）。
   - 主聊发送在 Swarm 活跃期自动经 `conversations.send` / `swarm.send(from_main_chat: true)` 入板并唤醒 `@coordinator`（含主聊气泡关联 `turn.swarm` 元数据与 `is_followup_report` 折叠渲染）。

### 2.3 三层防死循环与防振荡引擎（代码实际常数）

实现位于 [packages/swarm/src/router.ts](../packages/swarm/src/router.ts#L221-L701) 与 [packages/swarm/src/contracts.ts](../packages/swarm/src/contracts.ts#L25-L39)：

1. **第 1 层 · 协议层消除假唤醒**：
   - 仅消费结构化 `mentions[]`（最多 32 个），禁用正文 `@` 正则扫描；自动剔除自指；`mentions: ["all"]` 仅 `depth = 0` 与 Host 系统允许；`ack` / `status_update` 强制免唤醒（`skipped_non_waking`）；提及 `unknown` / `killed` 成员立即返回 `skipped_unknown_fenced` / `skipped_killed`。
2. **第 2 层 · 两类正交循环检测器**：
   - **纯文本无新证据互 `@`（`PING_PONG_TEXT_ONLY`，兼容纯 `read_only` 深挖分析）**：检测发送方本轮是否调用过非 `swarm_*` 的外部信息获取/产出工具（`had_external_evidence`）；若有外部工具调用则清零 `text_only_streak`，否则累加。同一无序成员对 `{A, B}` 连续纯文本往返达 **第 7 跳**信封软提醒收敛，达 **第 9 跳**硬暂停该边并发 `circuit_breaker` 唤醒 `@coordinator`。
   - **写/执行状态振荡（`WRITE_EXEC_OSCILLATION`）**：`recordTurnOutcome` 记录每轮 `tree_hash` 与归一化失败命令签名 `fail_cmd_signature`（去 ANSI 与 ISO 时间戳，限 160 字符）。在最近 **`K = 4`** 轮窗口内若 `tree_hash` 重访旧态（`X → Y → X`），或同一失败命令签名连续出现 **`>= 4`** 轮，立即暂停对应边并发 `circuit_breaker` 升级给 `@coordinator`。
3. **第 3 层 · 全局绝对安全阀**：
   - **单对硬顶（`PAIR_HARD_CAP`）**：同一 User Epoch 内任意 `{A, B}` 无论是否调用工具，累计自动互 `@` 达 **`28` 跳**即硬暂停该边并交 Coordinator 汇总。
   - **自适应 Epoch 唤醒预算**：`epoch_wake_limit = clamp(24 + 6 * active_workers, 30, 100)`（随活跃 Worker 扩编动态上调，不降额）；达 `80%` 在信封预警，达 `100%` 将 Swarm 转入 `needs_attention (EPOCH_WAKE_BUDGET_EXHAUSTED)` 等待用户一键续杯（`swarm.refill_budget`）或开新 Epoch。
   - **单成员滑动速率限制**：内存级滑动窗口 **`12 次 / 60s`**，超限返回 `skipped_rate_limited`。

---

## 3. 共享留言板协议、两级上下文迁移与证据真相分离

### 3.1 不可变追加账本与 Overview 侧通道

- **不可变账本**：`swarm_board_messages` 的 `(swarm_id, seq)` 落盘后永不改写，保持各厂商 KV Cache 前缀稳定；单条正文与 `brief` 硬上限 **`16,000` 字符**，长文本/大产物通过 `artifact_ids[]` 引用 Crossnode 不可变 `Artifact`。
- **增量信封折叠（`buildWakeDeltaEnvelope`）**：当未读 `(delivered_seq, board_head_seq]` 超过 **`20` 条**或 **`16,000` 字符**时，完整保留最新 **`5` 条**、直指 `@me` 的帖子、Coordinator `brief`/`directive` 以及系统/熔断告警，其余旧旁白折叠为单行 `<folded_post>` 索引（成员可随时用 `swarm_read_board` 按区间拉全文）。
- **Overview 侧通道（`swarm_overview_update`，仅 `depth=0`）**：维护 `title`、`goal`、`workstreams[]`（最多 64 条，状态含 `pending | in_progress | review | verified | blocked | landed | failed | cancelled`，附 `owner`、`checkout_id`、`verified_tree_oid`、`summary`）与 `decisions[]`（最多 64 条）。

### 3.2 两级上下文迁移算法（[handoff.ts](../packages/swarm/src/handoff.ts)）

| 场景与级别 | 触发判定链 | 确定性行为与诚实回执 |
|---|---|---|
| **`swarm_spawn(context_mode='fork')` · Tier 1 原生分叉** | 依次校验 `source_missing` → `cross_vendor` → `cross_node` → `cross_profile` → `provider_no_native_fork` → `no_settled_turn` → `source_mid_turn_head_only` → `source_fork_ineligible` 全部通过（Claude / Codex 支持轮中 `T-1` 截断；AGY `>= 1.5.23` 为 `native_fork_scope: 'head_only'`，仅空闲 head 源成员通过） | 按源成员最新已结算回合 `boundary: 'after'` 执行原生会话分叉，继承 `source_settled_board_seq`；Claude / Codex 轮中 `fork` 时自动拼接 `<fork_boundary_delta>`（默认 6,000 字符上限）；AGY 空闲成员直接走 ACP `session/fork`，唤醒期失败保持 fail-closed（不做运行时静默改口）。回执标注 `context_transfer: "native_fork"`。 |
| **`swarm_spawn(fork / user_specified)` · Tier 2 结构化交接包** | 命中任一事前降级条件（DSH `provider_no_native_fork`、AGY 轮中 `source_mid_turn_head_only`、源锚点不可用 `source_fork_ineligible`、跨厂商 `@` 槽位、跨节点、无已结算回合） | 零额外 LLM 总结，由 Host 拼装 5 段式 `<swarm_structured_handoff_pack>`：① `<swarm_overview>`；② `<assignment_brief>`；③ `<host_attested_workspace_state>`（分支/HEAD/脏文件哈希）；④ `<relevant_board_window>`（优先重要类型 + 最新 8 条，上限 10,000 字符）；⑤ 显式认知边界声明。回执标明 `context_transfer: "structured_handoff"` 与精确 `degrade_reason`。 |
| **`swarm_switch_model` · Claude / Codex / AGY** | 目标非 `working/unknown` 且同厂商 | 更新模型/思考强度，冷置进程待下次唤醒 resume 原 `native_session_id`（`mode: "native_session_resumed"`）。 |
| **`swarm_switch_model` · DSH** | DSH 受会话哈希绑定约束无法原地 resume | **原子交接重生**：保留原名册名，`member_epoch += 1`，分配全新 `ephemeral_dsh_home` 并注入 `<swarm_self_handoff_pack>`（含重生身份、Overview、原 brief、工作区态、板窗口与自身最近 2 条发帖），回执标注 `mode: "handoff_reincarnated"`。 |

### 3.3 证据真相分离与只读跨成员查证（[evidence.ts](../packages/swarm/src/evidence.ts)）

1. **不可伪造 `<host_attested_evidence>`**：
   - 成员发送 `result` / `handoff` / `review_request`（或显式传 `evidence_op_ids`）时，Host 校验所有 `op_id` 确属该成员在本 Swarm 签发过的 `grant_id`（不存在或属他人则记入 `unverified_refs`），并合并当前活跃 `grant` 最近最多 `20` 条 `changes_*`/`commands_*` 操作（总上限 100 条），读取实时 `getCheckoutTree(member.checkout_id)` 生成 `head_oid`、`tree_oid`、`changed_paths`（最多 20 条）及 `stale_against_current_tree`（若验证命令早于后续写操作，或 `verified_tree_oid !== current_tree_oid` 则标为过期）。
   - 当 `target_checkout` 只读 Verifier 发表非过期且全部命令通过的 `result` 时，[swarm-service.ts](../packages/coordinator/src/swarm-service.ts#L1807-L1965) 自动将对应编码成员的 `verified_tree_oid` 锚定为当前树 OID。
2. **Swarm 内无总量窄限只读查证（`swarm_inspect_evidence`）**：
   - 同 `swarm_id` + 同 `project_id` 成员可按 UTF-16 偏移游标分页拉取目标成员的命令 `stdout`/`stderr` 与 `changes_*` 合并 Diff（单次 `limit` 1–65536，默认 16384），始终附带 `source_member_log_not_independent_verification` 溯源提醒，绝不泄凭据与私有原生日志。
3. **防提示词注入边界**：所有同行内容包裹在 `<swarm_board_delta>` 不可信声明块中；一切写权限、派生、销毁、切模型与合流鉴权仅认 `grant_id` 与 SQLite 真相。

---

## 4. 工作区隔离、本机防越狱与四阶段 Staging 合流流水线

### 4.1 三档工作区映射与防越狱护栏

| `workspace` 档位 | 底层实现 | 适用场景与并发/防越狱约束 |
|---|---|---|
| **`inherit`**（默认） | 继承调用者当前 `checkout_id` | `read_only` 成员默认零开销复用；写成员仅非 Git 或显式同树协作使用 |
| **`worktree`** | `Workspaces.create()` 建独立 Git Worktree（分支 `swarm/<short_id>/<slug>`） | 并行编码 Worker 推荐；`read_only` 禁建；非 Git 项目诚实返回 `NON_GIT_WORKTREE_UNAVAILABLE`；开启 `worktree_jailed_writes`（Claude 禁 `Edit/Write/NotebookEdit/Bash`，Codex/DSH 钳制原生沙盒为 `read-only`，全员写/执行走锁定 `checkout_id` 的 Crossnode MCP）并持有 `CheckoutLeases` 独占写租约 |
| **`target_checkout`** | 零拷贝绑定同 Swarm 内另一成员的 `checkout_id` | 允许跨厂商 Verifier 直接审查/验证编码 Worker 的 `wt_xxx`，以 `P2` 优先级调度 |

### 4.2 四阶段 Staging Integration 多分支合流（[landing.ts](../packages/swarm/src/landing.ts)）

```mermaid
flowchart LR
    W["待合流 Worktrees<br/>(wt_1 .. wt_N)"] --> S1["Stage 1 · swarm_land_plan<br/>稳态检查 + verified_tree_oid 新鲜度 + git merge-tree 冲突矩阵"]
    S1 --> S2["Stage 2 · swarm_land_execute<br/>按序锁定多树租约 + 建独立 wt_integrate 顺序合入（原树完好）"]
    S2 -->|"存在合并冲突"| Conflict["status = conflict<br/>保留 wt_integrate 供解决冲突后按 resume_staging_checkout_id 续跑"]
    Conflict --> S3
    S2 -->|"无冲突"| S3["Stage 3 · 验证门禁<br/>stage_only 停 verifying 供整体验证并锚定 verified_tree_oid"]
    S3 --> S4["Stage 4 · 主目录安全落地<br/>检查 livePrimary 脏草稿重叠"]
    S4 -->|"与主目录脏改动重叠"| Held["status = held_for_user<br/>待用户 swarm.landing_confirm / landing_abort"]
    S4 -->|"无重叠"| Landed["status = landed<br/>主目录干净走 merge；有无关脏文件先 stash 备份再 scoped integrate"]
    Landed --> Clean["自动结算过期暂存记录 + 清理 wt_integrate + 解锁原树 swarm_kill"]
```

- **Git 版本兼容**：内存三方预演优先 `git merge-tree --write-tree`，并内置 Git 2.38–2.39 `--merge-base` 回退路径。
- **验证新鲜度门禁**：默认要求每个待合流 Worktree 具备与当前 `tree_oid` 一致的 `verified_tree_oid`（否则拦截 `VERIFICATION_STALE`）；允许 Coordinator 显式传 `allow_stale_verification: true` 跳过。
- **未合流防误删护栏**：`swarm_kill` 与 `swarm.shutdown` 默认使用 `worktree_action: 'require_landed'`，检测到独立 Worktree 含未合流提交或脏文件时直接拒绝并报 `UNLANDED_WORKTREE_CHANGES`，除非显式指定 `keep_branch` 或 `force_discard`。

---

## 5. 分布式容错、`unknown` 局部屏障、0-Token Watchdog 与调度隔离

### 5.1 故障分桶与 Host 重启 6 条有序恢复规则

| 故障桶 | 运行态与隔离策略 |
|---|---|
| **瞬态断连（`reconnecting`）** | Linux SSH Durable Worker 通道闪断重连期间逻辑态保持 `working`，不重复唤醒 |
| **确定性失败（`failed`）** | 立即撤销 `grant_id`、释放写租约、冷置进程并上板通知 `@coordinator`，支持 `swarm.resume` 或切模型恢复 |
| **诚实未知（`unknown` 局部屏障）** | **切片级隔离**：仅锁死该成员及其 `physical_checkout_key`（禁重唤、禁他写、禁删树、阻断 `swarm.shutdown`），其他健康切片照常推进；须经 `swarm.reconcile_unknown` 核对释放并强制清理租约 |

Host 启动后调用 `evaluateRestartMemberRecovery`（[watchdog.ts](../packages/swarm/src/watchdog.ts#L849-L1008)）对在途 `working` 成员执行 **6 条严格有序裁决**：
1. `is_durable_live === true` → `keep_durable_reconnecting`（只读重挂并同步恢复 `checkout_physical_key` 写租约护栏）；
2. `unreconciled_unknown_ops_count > 0` → `fence_unknown`；
3. `checkout_busy || running_commands > 0` → `fence_unknown`；
4. `session_status` 已终态（`succeeded | failed | cancelled`）且操作清洁 → `auto_reconcile_stopped (SESSION_ALREADY_TERMINAL)`；
5. 远端节点（`node_id !== 'local'`）非 Durable 失联 → `fence_unknown`；
6. 本机节点若满足**双证明**（① `local_process_proof.checked && stopped` 证实 OS 进程已灭活 AND ② 无未决 `unknown` 写操作）→ 自动减震降级 `auto_reconcile_stopped (DUAL_PROOF_LOCAL_CLEAN)`，否则保守落 `fence_unknown`。

### 5.2 0-Token Host Watchdog（[watchdog.ts](../packages/swarm/src/watchdog.ts#L251-L646)）

每 `15s`（`SWARM_WATCHDOG_DEFAULT_INTERVAL_MS`）在 Host 侧确定性巡检，**0 LLM Token 消耗**：
- 自动跳过非 `active` Swarm、`Coordinator === waiting_for_user`、正常流式输出（`< 180s`）、在跑 Host 命令、`reconnecting` 及正常排队（`< 120s`）。
- 捕获 3 类真实异常：
  1. **`QUEUE_STARVATION`（排队 ≥ `120s`）**：透出真实调度 `constraint_source` 与 `blocked_by` 持有者上板通知 `@coordinator`。
  2. **`SILENT_WORKING_HANG`（Worker 无流式/工具活动软阈值 `180s`、硬阈值 `360s`）**：结合本机进程探活 `local_process_alive` 报 `@coordinator`。
  3. **`GLOBAL_QUIESCENT_STALL`（全员休眠 ≥ `15s` 且 Overview 存在未完成 Workstream，无忙碌/`failed`/`unknown`/`reconnecting` 成员）**：按 `computeSwarmStallFingerprint()` 指纹去重，选出唯一解锁者（优先有未读唤醒的未完工作流负责人，否则 `@coordinator`）执行 1 次静默唤醒（`silent: true`）；宽限期后仍无指纹推进则转 `needs_attention (STALL_UNRESOLVED)` 交用户。

### 5.3 四级优先级调度与账号级配额隔离

- **四级优先级泳道（[execution-scheduler.ts](../packages/coordinator/src/execution-scheduler.ts#L762-L808)）**：`P0`（用户交互/止损）> `P1`（Coordinator 回合）> `P2`（`target_checkout` Verifier 与合流）> `P3`（普通 Worker/Helper）。
- **控制面预留槽位**：当 `max_active_tasks >= 2` 时，Swarm 执行成员并发硬封顶于 `max_active_tasks - 1`（返回 `SWARM_CONTROL_PLANE_RESERVED`），叠加单 Swarm 并发上限 `SWARM_WORKER_CAP`，确保 Coordinator 永不饥饿。
- **账号级 429 冷却（`SwarmQuotaCooldownTracker`）**：按 `(provider, account_identity)` 独立做指数退避（基准 `15s`，上限 `300s`，优先尊重 `Retry-After`），单厂商限流绝不拖累其他厂商成员。

---

## 6. 完整协议契约、SSE 事件流与 SQLite 10 表数据模型

### 6.1 Agent 侧 12 个 MCP 工具契约（[swarm-tools.ts](../packages/contracts/src/swarm-tools.ts)）

所有 7 个写工具强制携带 `idempotency_key`（经请求 SHA-256 哈希做重放/冲突校验）；任意工具返回时若存在未读板增量自动注入 `piggyback_delta` 并推进 `delivered_seq`：

| 工具名 | 写操作 | 暴露范围 | 核心参数与硬校验摘要 |
|---|---|---|---|
| `swarm_status` | 否 | depth 0 / 1 / 2 | 返回 Swarm 元信息、Overview、全体名册、预算余量、活跃熔断边（`authorized_slots` 仅对 `depth=0` 返回） |
| `swarm_post` | **是** | depth 0 / 1 / 2 | `{ idempotency_key, kind, body(<=16k), mentions?(<=32), priority?, reply_to_seq?, evidence_op_ids?(<=50), artifact_ids?(<=20), interrupt_if_unsteerable? }` |
| `swarm_read_board` | 否 | depth 0 / 1 / 2 | `{ from_seq?, to_seq?, limit?(1–200, 默认50), sender?, mentions_me? }`，读取并推进 `delivered_seq` |
| `swarm_inspect_evidence` | 否 | depth 0 / 1 / 2 | `{ member_name, op_id?, include_output?, stdout_offset?, stderr_offset?, limit?(1–65536, 默认16384) }` |
| `swarm_models` | 否 | **仅 depth 0** | `{ target_name? }`，列出自身或该成员 `agent_profile_id` 的同厂商模型与思考强度 |
| `swarm_spawn` | **是** | **仅 depth 0** | `{ idempotency_key, name, brief(<=16k), permission, workspace, target_checkout_id?, authorized_slot_id?, model?, reasoning_effort?, context_mode?, fork_from?, n?(<=8), tasks?(<=8), artifact_ids?(<=32) }` |
| `swarm_switch_model` | **是** | **仅 depth 0** | `{ idempotency_key, target_name, model, reasoning_effort?, reason }`（`canManage` + 同厂商 + 非 `working/unknown`） |
| `swarm_cancel_turn` | **是** | **仅 depth 0** | `{ idempotency_key, target_name, reason }`（`canManage`；先撤单轮 `grant_id` 再原生中断） |
| `swarm_kill` | **是** | **仅 depth 0** | `{ idempotency_key, target_name, worktree_action?: 'require_landed' \| 'keep_branch' \| 'force_discard' }` |
| `swarm_overview_update` | **是** | **仅 depth 0** | `{ idempotency_key, title?, goal?, workstreams?(<=64), decisions?(<=64) }` |
| `swarm_land_plan` | 否 | **仅 depth 0** | `{ member_names[](1–32) }`；稳态校验、验证新鲜度检查与内存冲突矩阵 |
| `swarm_land_execute` | **是** | **仅 depth 0** | `{ idempotency_key, member_names[](1–32), stage_only?, allow_stale_verification? }` |

### 6.2 Owner 控制面 18 个 RPC 与 SSE 实时事件流

Owner RPC 统一通过 `POST /api/v1/rpc` 调度至 `SwarmService.ownerInvoke`（[contracts.ts](../packages/swarm/src/contracts.ts#L626-L803)、[backend-dispatch.ts](../packages/coordinator/src/backend-dispatch.ts#L270)），**不暴露给任何 Agent**：

- **只读与查询类（5 个，升级维护期可用）**：`swarm.snapshot`、`swarm.list`、`swarm.board_read`、`swarm.inspect_evidence`、`swarm.land_plan`。
- **生命周期与预算控制（6 个）**：`swarm.start`、`swarm.send`、`swarm.pause`、`swarm.resume`、`swarm.refill_budget`、`swarm.shutdown`。
- **成员运维与容错介入（4 个）**：`swarm.reconcile_unknown`、`swarm.member_cancel`、`swarm.member_kill`、`swarm.member_switch_model`。
- **合流控制（3 个）**：`swarm.land_execute`、`swarm.landing_confirm`（支持 `overwrite_primary_conflicts`）、`swarm.landing_abort`。

**SSE 实时事件流**（通过 `GET /api/v1/events?project_id=...` 与 `GET /api/v1/system-events` 推送，未使用 WebSocket）：
- 生命周期：`swarm.started`、`swarm.paused`、`swarm.resumed`、`swarm.budget_updated`、`swarm.overview_updated`、`swarm.shutdown`
- 留言与成员：`swarm.board.posted`、`swarm.members.spawned`、`swarm.member.state_changed`、`swarm.member.killed`、`swarm.member.turn_cancelled`、`swarm.member.model_switched`、`swarm.member.reconciled`、`swarm.member.reconnecting`、`swarm.member.reconnected`
- 合流与调度：`swarm.landing.<stage>`（`staging/conflict/verifying/landed/held_for_user/aborted`）、`swarm.dispatch.error`、`swarm.quota.deferred`、`swarm.quota.cooldown`、`swarm.recovery.durable_reconnecting`
- Watchdog：`swarm.watchdog.nudge`、`swarm.watchdog.stall_unresolved`、`swarm.watchdog.silent_hang`、`swarm.watchdog.queue_starvation`

### 6.3 SQLite 10 张持久化表（与 [store.ts](../packages/swarm/src/store.ts#L245-L420) 对齐）

```sql
-- 1. Swarm 主表（允许同一单聊在关闭旧 Swarm 后开启新 Swarm）
CREATE TABLE IF NOT EXISTS swarms (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  host_conversation_id TEXT NOT NULL,
  title TEXT,
  goal TEXT,
  status TEXT NOT NULL,                    -- active|paused|needs_attention|completed|cancelled|shutdown
  attention_reason TEXT,
  permission_ceiling TEXT NOT NULL,        -- read_only|workspace_full
  write_ceiling_confirmed INTEGER NOT NULL DEFAULT 0,
  base_oid TEXT,
  base_mode TEXT NOT NULL DEFAULT 'head',
  epoch INTEGER NOT NULL DEFAULT 1,
  epoch_wake_count INTEGER NOT NULL DEFAULT 0,
  epoch_wake_limit INTEGER NOT NULL,
  max_active_workers INTEGER NOT NULL DEFAULT 6,
  overview_json TEXT NOT NULL,
  board_head_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS swarms_project_idx ON swarms(project_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS swarms_one_active_per_conversation
  ON swarms(host_conversation_id)
  WHERE status IN ('active', 'paused', 'needs_attention');

-- 2. 成员名册与双轴态/游标表
CREATE TABLE IF NOT EXISTS swarm_members (
  swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  member_id TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL,                      -- coordinator|worker
  depth INTEGER NOT NULL,                  -- 0|1（2 仅见于旧 Swarm）
  spawned_by TEXT,
  origin TEXT NOT NULL,                    -- host_conversation|user_specified|autonomous_spawn
  agent_profile_id TEXT NOT NULL,
  provider TEXT NOT NULL,                  -- claude|codex|antigravity|dsh
  node_id TEXT NOT NULL,
  model TEXT,
  reasoning_effort TEXT,
  permission TEXT NOT NULL,                -- read_only|workspace_full
  workspace_mode TEXT NOT NULL,            -- inherit|worktree|target_checkout
  checkout_id TEXT NOT NULL,
  physical_checkout_key TEXT,
  ephemeral_dsh_home TEXT,
  member_epoch INTEGER NOT NULL DEFAULT 1,
  conversation_id TEXT NOT NULL,
  native_session_id TEXT,
  active_session_id TEXT,
  active_grant_id TEXT,
  member_state TEXT NOT NULL,
  runtime_state TEXT NOT NULL,
  delivered_seq INTEGER NOT NULL DEFAULT 0,
  acked_seq INTEGER NOT NULL DEFAULT 0,
  pending_wake_seq INTEGER NOT NULL DEFAULT 0,
  wake_counted_seq INTEGER NOT NULL DEFAULT 0,
  verified_tree_oid TEXT,
  last_error_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (swarm_id, name)
);

-- 3. 不可变共享留言板
CREATE TABLE IF NOT EXISTS swarm_board_messages (
  swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  id TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  sender_name TEXT,                        -- NULL 表示 Host/Owner 系统消息
  sender_provider TEXT,
  sender_depth INTEGER,
  kind TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal',
  mentions_json TEXT NOT NULL,
  reply_to_seq INTEGER,
  body TEXT NOT NULL,
  artifact_ids_json TEXT NOT NULL DEFAULT '[]',
  attested_evidence_json TEXT,
  delivery_receipts_json TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (swarm_id, seq),
  UNIQUE (swarm_id, sender_name, idempotency_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS swarm_board_messages_system_idem
  ON swarm_board_messages(swarm_id, idempotency_key)
  WHERE sender_name IS NULL;

-- 4. 无序成员对防死循环边
CREATE TABLE IF NOT EXISTS swarm_loop_edges (
  swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL,
  pair_key TEXT NOT NULL,                  -- canonical "min(A,B)|max(A,B)"
  text_only_streak INTEGER NOT NULL DEFAULT 0,
  total_pair_hops INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0,
  pause_reason TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (swarm_id, epoch, pair_key)
);

-- 5. 写/执行振荡历史
CREATE TABLE IF NOT EXISTS swarm_oscillation_history (
  swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
  member_name TEXT NOT NULL,
  turn_seq INTEGER NOT NULL,
  tree_hash TEXT,
  fail_cmd_signature TEXT,
  had_external_evidence INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (swarm_id, member_name, turn_seq)
);

-- 6. 多分支暂存合流记录
CREATE TABLE IF NOT EXISTS swarm_landings (
  id TEXT PRIMARY KEY,
  swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  member_names_json TEXT NOT NULL,
  staging_checkout_id TEXT,
  staging_tree_oid TEXT,
  verified_tree_oid TEXT,
  status TEXT NOT NULL,                    -- planning|staging|conflict|verifying|landed|held_for_user|failed|aborted
  conflict_files_json TEXT,
  landed_commit_oid TEXT,
  error_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (swarm_id, idempotency_key)
);

-- 7. Watchdog 状态去重表
CREATE TABLE IF NOT EXISTS swarm_watchdog_state (
  swarm_id TEXT PRIMARY KEY REFERENCES swarms(id) ON DELETE CASCADE,
  last_stall_fingerprint TEXT,
  last_nudge_at TEXT,
  unresolved_stall INTEGER NOT NULL DEFAULT 0
);

-- 8. 用户 @ 胶囊授权的跨厂商槽位表
CREATE TABLE IF NOT EXISTS swarm_authorized_slots (
  slot_id TEXT PRIMARY KEY,
  swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL,
  agent_profile_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  node_id TEXT NOT NULL,
  model TEXT,
  reasoning_effort TEXT,
  max_instances INTEGER NOT NULL DEFAULT 1,
  spawned_count INTEGER NOT NULL DEFAULT 0,
  display_label TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 9. 成员写操作幂等意图账本（spawn / kill / overview_update / landing / owner_send）
CREATE TABLE IF NOT EXISTS swarm_intents (
  swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
  caller_name TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  operation TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (swarm_id, caller_name, idempotency_key)
);

-- 10. swarm.start 幂等意图账本
CREATE TABLE IF NOT EXISTS swarm_start_intents (
  project_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, idempotency_key)
);
```

---

## 7. Workbench 前端 `/swarm` 交互与 `SwarmPane` 架构

前端遵循 [DESIGN.md](../DESIGN.md)（*Graphite Dispatch Desk*）与 [PRODUCT.md](../PRODUCT.md)，核心分布在 [lib-swarm-core.ts](../packages/workbench/src/lib-swarm-core.ts)、[lib-swarm.ts](../packages/workbench/src/lib-swarm.ts)、[ui-swarm-pane.tsx](../packages/workbench/src/ui-swarm-pane.tsx) 与 [ConversationDetail.tsx](../packages/workbench/src/sessions/ConversationDetail.tsx)：

### 7.1 `/swarm` 斜杠激活、`@` 授权胶囊与写上限确认

1. **斜杠拦截与芯片化**：`/swarm` 作为 Crossnode 内置斜杠命令（[ui-session-controls.tsx](../packages/workbench/src/ui-session-controls.tsx#L403-L420)）在输入前缀确认后转为 `.chat-slash-chip`，绝不以原始文本透传给底层 CLI。
2. **内联 `@` 槽位胶囊与 Call 胶囊自动提升**：
   - 在 `/swarm` 编排态或活跃 Swarm 主聊输入 `@` 时调起候选非归档四厂商 Profile，插入原子 `mentionQuoteItem` 胶囊；点击胶囊经 `CallSeatMenu (mode="swarm")` 就地覆盖 `model` / `effort` 或移除。
   - 若用户先前已勾选 Inline Call 席位，切入 `/swarm` 时自动经 `appendInlineMentions` 与 `mergeCallSeatsIntoSwarmInput` 无损提升为 Swarm 内联 `@` 授权胶囊并迁移附件草稿。
   - 发送后通过 `extractSwarmSlots` 去重生成 `authorized_slots[]`，仅启动 `@coordinator`（外部成员不提前冷启），并在用户气泡中以 `UserMentionChip` 还原呈现。
3. **写权限上限确认**：主会话为 `read_only` 时直启只读 Swarm；为 `full_access` 时直启 `workspace_full`；其余（`ask` / `auto`）弹出一次性确认框（*"May the swarm change files?"*），列出已授权 `@` 槽位与附件数量，由用户择一点击 `Read-only` 或 `Allow writes`。
4. **运行期主聊追问路由**：活跃 Swarm（`active | needs_attention`）期间在主聊直接发新消息、追问带新 `@` 胶囊或附件时，自动路由至 `swarm.send`（`from_main_chat: true`），并在 Coordinator 后续报告回合通过 `shouldHideSwarmUserBubble` 消除空用户气泡。

### 7.2 状态同步与 `SwarmPane` 4-Tab 结构

- **实时同步与零闪烁抽屉恢复**：SSE `swarm.*` 事件触发 `bumpSwarmSignal` 递增 `swarmTicks[projectId]`，前端按 `250ms`（`swarm.snapshot`）/ `300ms`（`swarm.list`）防抖拉取，并配 `8000ms` 可见态轮询兜底；右栏复用 `TaskBrowser` 抽屉（`tool: 'swarm'`），切换会话返回活跃 Swarm 时经 `resolveInitialTaskBrowserState` 零闪烁自动恢复。
- **4 个平铺 Tab（[ui-swarm-pane.tsx](../packages/workbench/src/ui-swarm-pane.tsx#L270-L297)）**：
  1. **`Overview`（总览与人工介入中心）**：顶部 **Needs you** 介入区（聚合预算耗尽一键 `+20` 续杯、`failed` 成员重试、`unknown` 局部屏障核对 `stopped / kill+keep_branch`、`held_for_user` 合流确认/中止、合并冲突文件列表、熔断边跳转）+ **目标** + **可折叠的任务列表**（状态图标与执行计划相同，点击负责人跳 Board 过滤）+ **成员聚光灯与头像切换条** + **Decisions & Landings 列表**。
  2. **`Board`（1 级扁平留言板）**：支持关键词搜索（`#seq`/发送方/提及/类型/正文/改动路径）、`All / Attention` 筛选、`@member` 胶囊过滤、历史分页加载（`swarm.board_read`）、超长正文自动折叠（>158px），以及可展开的 **Host 认证证据抽屉**（显示 `Host-verified` / `Evidence stale`、操作 `exit_code`/`op_id` 与可点击文件芯片）。
  3. **`Members`（成员运维列表）**：展示 Epoch 预算条与按深度排序的名册行（角色/模型/双轴状态/错误/工作区模式/权限/派生父级），提供确定性运维按钮：**Board**、**Retry**（`swarm.resume`）、**Stop turn**（`swarm.member_cancel`）、**Remove**（`swarm.member_kill` 附带 `keep_branch / require_landed / force_discard` 三选）。
  4. **`Graph`（协作图，[ui-swarm-graph.tsx](../packages/workbench/src/ui-swarm-graph.tsx)，2026-12-28 用户确认的设计）**：
     - 一行放得下时（默认宽度下 6 个成员以内）是树状图：主控在上、成员在下，成员之间的来往画成下方的弧线并写明次数。
     - 放不下时改为“一批一行”：同一次启动的成员（`<名字>-1`、`<名字>-2`…）排在一行，左侧写这一批最要紧的两种状态和人数；单独起名的成员带名字排在最后。不横向滚动，头像用静态图。
     - 来往取自 `active_loop_edges`（本轮互相唤醒的次数）。平时只画被防循环机制暂停的一对；点一个成员或一批，才画它们和谁有来往。主控和所有人都有来往，只在被暂停时画线。
     - 状态筛选让其余成员变暗，不移动位置；“需处理”包含失败、失联和被暂停的一对。整批都已待命时收进“往期”。
     - 点成员在底部显示简介、来往和对话／状态／切换模型／查看消息；右键菜单与别处相同。
- **外观**：面板、成员对话和「状态」浮层的头部沿用 Overview 面板的写法（[styles-overview.css](../packages/workbench/src/styles-overview.css)：平铺分区、细分隔线、同一套标题、文字链接、搜索与筛选），成员对话里的步骤和回复沿用主对话的样式。[styles-swarm.css](../packages/workbench/src/styles-swarm.css) 只写 Swarm 特有的头像和看板，协作图的样式在 [styles-swarm-graph.css](../packages/workbench/src/styles-swarm-graph.css)，三处共用的部件在 [ui-swarm-parts.tsx](../packages/workbench/src/ui-swarm-parts.tsx)。
- **Worker 自带 subagent 的显示（[ui-swarm-subagents.tsx](../packages/workbench/src/ui-swarm-subagents.tsx)，2026-12-24 用户确认的设计）**：subagent 不是 Swarm 成员，不进成员列表、看板和关系图。
  - Overview：成员头像角标显示运行中数量（最多 `99+`）；聚焦卡片一行显示“N 个子任务运行中”，1 个直接进入它的对话，2–5 个原地展开，更多时只列最近 5 个，其余到成员对话中查看。
  - 成员对话：轮次最新在最上；每轮标题显示总数、运行中、失败、待核对，展开后默认 5 行，失败与待核对优先；点击后原位切换为该 subagent 的完整对话，运行中的可单独停止。跨轮续用的 subagent 只算在最近一轮。
  - 后台任务列表：缩进在所属成员下，每个成员最多 3 行，其余合并为一行。
  - 数据：归属经 `swarm_member_sessions` 由 session 推出；`subagents.swarm.get` 返回各轮数量，`subagents.turn.get` 分批返回一轮的行，`subagents.family.get` 返回单个 subagent 及其上下级。`@coordinator` 的 subagent 归宿主会话，仍显示在会话的 Overview。Grok、MiniMax、ZCode 尚未上报 subagent 状态，因此不显示。
- **安全解散对话框（`ShutdownDialog`）**：存在未核对 `unknown` 成员时直接禁用确认按钮；存在未合流 Worktree 时强制用户统一选择 `WorktreeChoice` 后才调用 `swarm.shutdown`。

---

## 8. 测试验证矩阵、实机验收现状与后续演进台账

### 8.1 自动化测试覆盖矩阵（16 份专项套件）

| 批次 / 领域 | 专项测试文件 | 核心覆盖内容 |
|---|---|---|
| **Batch A · 内核与编排** | [swarm-store-router.test.ts](../tests/swarm-store-router.test.ts)、[swarm-service.test.ts](../tests/swarm-service.test.ts) | 10 表持久化与幂等、部分唯一索引、深度/权限/槽位硬校验、双轴状态机、防抖合并、三层防死循环与静默兜底 |
| **安全与四厂商逃生口封堵** | [swarm-host-mcp-guards.test.ts](../tests/swarm-host-mcp-guards.test.ts)、[swarm-claude-unattended-mcp.test.ts](../tests/swarm-claude-unattended-mcp.test.ts) | `tool-scope` 按深度裁剪、P0 Host `workspace_jailed`/`unattended` 拦截、四厂商原生逃生口封堵、Claude `--allowedTools mcp__crossnode__*` 与 `EnterPlanMode/ExitPlanMode` 禁用、DSH `ephemeral_dsh_home` 校验 |
| **Batch B · 跨厂商与证据** | [swarm-batch-b.test.ts](../tests/swarm-batch-b.test.ts)、[swarm-attachments.test.ts](../tests/swarm-attachments.test.ts)、[swarm-follow-up-slots.test.ts](../tests/swarm-follow-up-slots.test.ts) | 两级 `fork/handoff`、DSH 原子重生切模型、`<host_attested_evidence>` 与分页查证、`urgent` 双轨插话、附件透传与运行期追加 `@` 授权槽位 |
| **Batch C · Worktree 与合流** | [swarm-batch-c.test.ts](../tests/swarm-batch-c.test.ts) | 独立 Worktree 隔离、多分支 `swarm_land_plan/execute`、`wt_integrate` 冲突保留与续跑、验证新鲜度拦截、主目录草稿保护与 `held_for_user` 确认/中止 |
| **Batch D · 容错与调度** | [swarm-batch-d.test.ts](../tests/swarm-batch-d.test.ts)、[swarm-watchdog-activity.test.ts](../tests/swarm-watchdog-activity.test.ts)、[swarm-worker-resilience.test.ts](../tests/swarm-worker-resilience.test.ts) | 0-Token Watchdog 三类异常与静默唤醒、重启 6 规则与双证明自动减震、`P0–P3` 调度控制面预留、账号级 429 冷却、Worker 异常容错 |
| **Worker 的 subagent** | [swarm-subagents.test.ts](../tests/swarm-subagents.test.ts)、[swarm-subagents-browser.test.ts](../tests/swarm-subagents-browser.test.ts) | 归属与计数、跨轮续用、分批读取、角标与聚焦卡片、成员对话内的筛选与直达、单独停止、后台任务跳转 |
| **协作图** | [swarm-graph.test.ts](../tests/swarm-graph.test.ts)、[swarm-graph-browser.test.ts](../tests/swarm-graph-browser.test.ts) | 分批与来往统计、小队树状图、上百成员不横向滚动、选中成员或整批的连线、状态筛选、往期折叠、右键菜单 |
| **前端与抽屉持久化** | [swarm-frontend-readiness.test.ts](../tests/swarm-frontend-readiness.test.ts)、[swarm-workbench.test.ts](../tests/swarm-workbench.test.ts)、[task-browser-swarm-persist.test.ts](../tests/task-browser-swarm-persist.test.ts) | MCP JSON Schema 兼容与端到端前后端就绪契约、`/swarm` 槽位解析与 Call 提升、Board 过滤与静默待命判断、`TaskBrowser` Swarm 抽屉无闪烁恢复 |

### 8.2 待实机验证与演进台账

已完成实机验证项：
- **跨厂商实机协作基础闭环（2026-11-30 已实测）**：本机 Antigravity (`@coordinator`) 凭授权槽位拉起远端 SSH `美8-Claude Code` (`haiku`, `@claude-writer`)，实测验证了越界绝对路径触发 `SCOPE_DENIED`、改用相对路径经 `changes_apply` 成功写入、`<host_attested_evidence>` 与 `swarm_inspect_evidence` 独立复核及多 Epoch 主聊追问（见 [swarm-work-log-4dd61e80c0cb482a.md](../swarm-work-log-4dd61e80c0cb482a.md)）。

仍需在真实 CLI / 多节点环境中持续补齐实机验收的条目：
1. **Codex 实机复核**：在目标版本 Codex CLI 下确认 `-c features.multi_agent=false` 经 `config/read` 生效且不破坏 `guardian_subagent`，并验证 Worker 侧 `elicitation` 拦截后回合顺畅继续。
2. **Antigravity (`agy acp`) 实机复核**：在真实 Worker 模式下验证 PreToolUse Hook 精确拦截原生 Subagent/`ask_question` 且 `image-generator` 保持可用。
3. **DSH 多开与重生实机复核**：两个 Swarm DSH Worker 分别使用独立 `ephemeral_dsh_home` 并发运行验证无独占锁争抢，并实测 `swarm_switch_model` 触发的 `handoff_reincarnated` 无旧进程残留。
4. **多厂商并发 Worktree 写隔离与 Staging 合流实机复核**：双编码 Worker（含本机 Claude `worktree_jailed_writes`）并发修改同名与不同名文件，实测主目录未跟踪草稿零损坏与 `wt_integrate` 冲突解决闭环。
5. **Worker subagent 显示实机复核**：真实 Worker 派生 subagent，核对角标、轮次计数、跨轮续用和单独停止。目前只有接真实投影与内存库的自动化测试。
5. **跨主机断连与重启恢复实机复核**：实测 Linux SSH Durable Worker 断连重连期间零重复唤醒，以及 Host 重启后同步恢复 `checkout_physical_key` 写租约与本机双证明减震。
