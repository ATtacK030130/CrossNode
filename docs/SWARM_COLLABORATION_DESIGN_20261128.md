# Crossnode 跨厂商多 Agent `/swarm` 协作架构与算法设计规范

> 版本：v1.1（Phase 1–6 核心算法 + 前端 `/swarm` 交互 UX 设计收敛基线）  
> 基线日期：2026-11-28（Asia/Shanghai）  
> 唯一源码目录：`D:/PythonCode/Agent/work`  
> 状态：**设计基线（尚未实施编码）**。本文严格区分**现有代码基线事实**、**已拍板设计决策**与**待实机验证项**；文档收敛不代表能力已上线或已实测。

---

## 目录

- [0. 定位与现有底座复用](#0-定位与现有底座复用)
- [1. Phase 1：拓扑、同厂商边界、权限模型与逃生口硬封堵](#1-phase-1拓扑同厂商边界权限模型与逃生口硬封堵)
- [2. Phase 2：双轴状态机、跨厂商唤醒投递与统一防死循环引擎](#2-phase-2双轴状态机跨厂商唤醒投递与统一防死循环引擎)
- [3. Phase 3：共享消息板协议、两级上下文迁移与证据真相分离](#3-phase-3共享消息板协议两级上下文迁移与证据真相分离)
- [4. Phase 4：工作区隔离、本机防越狱与多分支 Staging 合流](#4-phase-4工作区隔离本机防越狱与多分支-staging-合流)
- [5. Phase 5：分布式容错、unknown 局部屏障、混合 Watchdog 与优先级调度](#5-phase-5分布式容错unknown-局部屏障混合-watchdog-与优先级调度)
- [6. Phase 6：完整协议契约、SQLite 数据模型与四批次落地路线](#6-phase-6完整协议契约sqlite-数据模型与四批次落地路线)
- [7. 待实机验证台账](#7-待实机验证台账)
- [8. 前端与 `/swarm` 斜杠交互 UX 设计](#8-前端与-swarm-斜杠交互-ux-设计)

---

## 0. 定位与现有底座复用

### 0.1 与现有多 Agent 机制的边界关系

| 现有能力 | 代码/文档基线 | 与 `/swarm` 的关系 |
|---|---|---|
| **Teams / Squads** | [packages/teams/src/contracts.ts](../packages/teams/src/contracts.ts)、[team-service.ts](../packages/coordinator/src/team-service.ts)、[SQUAD_COLLABORATION_DESIGN.md](SQUAD_COLLABORATION_DESIGN.md) | 偏主管派单 + DAG 任务队列 + 每次新建会话 + 长期编队评价，形态偏重；Swarm 是更灵活的**常驻对话态 + 共享留言板 + 动态扩缩容 + 独立工作树**协作内核。 |
| **Conversation Calls（侧车呼唤）** | [conversation-calls.ts](../packages/coordinator/src/conversation-calls.ts) | 主对话驱动的同步批次侧车咨询，无共享板和自主唤醒。 |
| **Swarm（本文设计）** | 新建独立领域包 `packages/swarm` + `coordinator/src/swarm-service.ts` | 作为独立内核落地，**不破坏现有 `Teams / Squads` 及普通单聊存量记录**，最大程度复用现有底座。 |

### 0.2 复用的 Crossnode 现有核心底座

| 底座能力 | 现有入口 | 在 Swarm 中的复用方式 |
|---|---|---|
| 四厂商能力单一真相源 | [provider-capabilities.ts](../packages/coordinator/src/provider-capabilities.ts) | 统一判定 `native_fork`、`live_inference_update`、`native_interjection`、`requires_exclusive_home` |
| 常驻会话与会话权柄 | [conversation-runtimes.ts](../packages/coordinator/src/conversation-runtimes.ts)、[PERSISTENT_CONVERSATION_RUNTIMES.md](PERSISTENT_CONVERSATION_RUNTIMES.md)、[SESSION_LIFECYCLE_AUTHORITY_20261113.md](SESSION_LIFECYCLE_AUTHORITY_20261113.md) | 进程寿命与单轮 `grant_id` 解耦；闲置进程零项目写权；Linux SSH Durable Worker 断连无重放重挂 |
| 原生运行中插话契约 | [native-interjection.ts](../packages/agent-host/src/native-interjection.ts)、[antigravity-runtime.ts](../packages/agent-host/src/antigravity-runtime.ts)、[claude-runtime.ts](../packages/agent-host/src/claude-runtime.ts) | 仅在 `priority = 'urgent'` 抢占轨道复用，遵循各厂商实测回执语义 |
| 原生会话分叉锚点 | [session-fork.ts](../packages/coordinator/src/session-fork.ts)、[dsh-resume-compatibility.ts](../packages/agent-host/src/dsh-resume-compatibility.ts) | Claude / Codex 走原生分叉；DSH 依哈希绑定约束自动走交接重生 |
| Git Worktree 与独占写租约 | [workspaces.ts](../packages/coordinator/src/workspaces.ts)、[checkout-leases.ts](../packages/coordinator/src/checkout-leases.ts)、[PROJECT_GIT_WORKTREE_BACKEND_SPEC_20261124.md](PROJECT_GIT_WORKTREE_BACKEND_SPEC_20261124.md) | 稀疏子目录建树、`.worktreeinclude`、`physical_checkout_key` 写租约与三证明释放、`integrate` / `merge` 保草稿合流 |
| 自适应执行调度器 | [execution-scheduler.ts](../packages/coordinator/src/execution-scheduler.ts)、[CONNECTIONS_AUTOMATIC_SCHEDULING_PLAN_20261124.md](CONNECTIONS_AUTOMATIC_SCHEDULING_PLAN_20261124.md) | 复用节点窗口（`BASE_NODE_WINDOW=8`）、CPU 95% 暂停、`max_active_tasks`，叠加 Swarm `P0–P3` 优先级泳道 |
| 不可变制品与操作回执 | [artifacts.ts](../packages/coordinator/src/artifacts.ts)、`p0-host` `operations` | 承载超长报告/日志制品，以及不可伪造的 `<host_attested_evidence>` |

---

## 1. Phase 1：拓扑、同厂商边界、权限模型与逃生口硬封堵

### 1.1 控制树（同厂商边界）与通信平面（扁平跨厂商）

```mermaid
flowchart TD
    User["User (唯一人机交互源)"] --> Coord["Coordinator (主会话, depth=0, Provider=P0)"]

    Coord -->|"自主派生 (锁定同 Profile / P0)"| W1["Worker-A (depth=1, P0)"]
    Coord -->|"用户显式指定 (可跨厂商)"| W2["Worker-B (depth=1, P1)"]
    W1 -->|"拉起 Helper (锁定同 Profile / P0)"| H1["Helper-A1 (depth=2, P0, 禁再派生)"]
    W2 -->|"拉起 Helper (锁定同 Profile / P1)"| H2["Helper-B1 (depth=2, P1, 禁再派生)"]

    Coord <--> Board["Shared Message Board (1级扁平公共留言板)"]
    W1 <--> Board
    W2 <--> Board
    H1 <--> Board
    H2 <--> Board
```

### 1.2 七条硬不变量（已拍板）

1. **唯一根节点**：Coordinator 固定为发起 `/swarm` 的主对话本身（`depth = 0`，厂商固定为主会话厂商 `P0`），独享全局控制权（`title`、Overview 更新、查看与管理任意成员、与用户交互、最终合流收口）。
2. **双模起盘与同 Profile 派生锁**：
   - **用户未指定外部成员**：全群仅使用 `P0`，由 Coordinator 自主决定人数、角色、模型与思考强度；
   - **用户显式指定外部成员**：按用户指定挂载跨厂商 Worker（`P1`, `P2`...）；
   - **自主派生硬锁**：无论是 Coordinator 自主建队员，还是任意 Worker 拉起 Helper，都**严格锁定在调用者自身的同一个 `agent_profile_id`（同厂商、同节点、同账号）**，仅允许调整 `model` 与 `reasoning_effort`。
3. **树状归属、硬限深度与非级联销毁**：
   - 协议层仅 `coordinator | worker` 两种身份（Execution Worker / Verifier / Monitor 靠 Brief 与 Skill 软分化），名册记录 `spawned_by` 与 `depth`。
   - **硬限深度**：`Coordinator (0) → Worker (1) → Helper (2)`；`depth = 2` 的 MCP 工具清单中**不暴露** `swarm_spawn`。
   - **批量分片**：`swarm_spawn` 支持 `n` 或 `tasks[]` 一次拉起 `<name>-1 .. <name>-k`，归属同为调用者名下平级节点。
   - **非级联 `kill` 与孤儿接管**：`kill` 某 Worker **不自动级联销毁**其拉起的 Helper；管理鉴权统一为：
     ```text
     canManage(actor, target) = (actor == coordinator) || (target.spawned_by == actor)
     ```
     保证父 Worker 被销毁后，Coordinator 仍可全权切换模型、取消回合或清理孤儿 Helper。
4. **扁平通信**：所有成员无论层级与厂商，接入同一张 1 级 Shared Message Board，允许任意跨厂商点对点寻址交接（如 Verifier 直接打回 Worker）。
5. **人机交互隔离**：**仅 Coordinator（`depth = 0`）可与用户会话交互（提问、审批、等待回复）**；所有 Worker/Helper 运行于 `swarm_worker_unattended = true` 无人值守态，在适配器层硬拦截一切原生提问/审批弹窗，遇阻只能上板 `@coordinator`。
6. **二值权限与单调收敛**：
   - Worker / Helper 权限由派发者通过 MCP 在两档间指定：
     - `read_only`：只读目标工作区/Worktree；
     - `workspace_full`：在分配给它的目标项目目录或独立 Worktree 内免审批读写与执行命令，**严禁越出该工作区访问/写入外部路径**，越界直接由 Host 硬拒绝（不弹窗）并提示上板找 Coordinator。
   - 单调收敛：`child_perm <= parent_perm <= swarm_ceiling`。
   - **天花板确认**：主会话为 `read_only` 时上限锁死 `read_only`；主会话为 `ask` / `auto` 时，开启 `/swarm` 需用户一次性确认本次 Swarm 的免审批工作区写上限。
7. **独立身份与防冒充**：每个成员签发独立 `session_id` + `grant_id` + MCP 桥；发言人身份、深度、权限、工作区根 100% 由 Host 从 `grant_id` 权威推导，彻底消除原生子代理继承父 `grant_id` 冒充调用 `swarm_*` 的安全隐患。

### 1.3 四厂商原生并发/定时/Worktree/交互逃生口硬禁用清单

全员（Coordinator + Worker + Helper）默认硬禁用通用原生 Subagent 及隐式并发、定时、野生 Worktree 逃生口，仅保留极少数功能型内置子代理精确例外（如 AGY 的 `image-generator`）；Worker/Helper 额外硬禁用原生用户提问与审批通道：

| 厂商 | 硬禁用手段 | 必禁清单（含逃生口） | 精确例外与实现补丁 |
|---|---|---|---|
| **Claude** | `--disallowedTools`（[claude.ts](../packages/agent-host/src/claude.ts)）+ SDK `disallowedTools`（[claude-sdk-runtime.ts](../packages/agent-host/src/claude-sdk-runtime.ts)）；不依赖 `can_use_tool` | **全员**（已按本机 Claude Code 2.1.328 隔离探针核实）：`Agent`（可移除线名 `Task`）、`SendMessage`、`ListAgents`、`EnterWorktree`、`ExitWorktree`、`Workflow`、`CronCreate`/`CronDelete`/`CronList`/`ScheduleWakeup`、`Monitor`、`RemoteTrigger`<br>**Worker 额外**：`AskUserQuestion`；绑定独立 Worktree 的本机写 Worker 额外禁 `Edit`/`Write`/`NotebookEdit`（统一走 MCP `changes_apply`） | 禁用清单纳入 `RuntimeSettings` 哈希，确保 SDK prewarm 与普通单聊完全隔离不串用 |
| **Codex** | `-c features.multi_agent=false`（[codex.ts](../packages/agent-host/src/codex.ts)）+ `thread/*.config` | 关闭全部 9 个 `CollabAgentTool`；**Worker 额外**在适配器层拦截 `elicitation` / approval 透传给 UI，按权限档位放行或同步返回拒绝并引导 `@coordinator` | 启动后通过 `experimentalFeature/list` 或 `config/read` 核验生效，防用户 `config.toml` 覆写；隔离复测不影响 `guardian_subagent` |
| **Antigravity (`agy`)** | 独立 `runtime_directory` 内的 PreToolUse Hook（[antigravity-subagents.ts](../packages/agent-host/src/antigravity-subagents.ts)） | **全员**：拦截 `invoke_subagent`、`define_subagent`、`manage_subagents`、`send_message`、`run_workflow`、`schedule`、`swarm`（含现有斜杠护栏）<br>**Worker 额外**：从 Worker 的 `SAFE_ANTIGRAVITY_BUILTINS` 移除 `'ask_question'`，并在适配器层对 `request_permission` 按档位静默裁决或直接拒绝 | ① 精确放行 `TypeName === 'image-generator'`；<br>② 修复 `readSubagentPolicy()` 读/解析异常回退 `'balanced'` 的 fail-open 漏洞，Swarm 模式异常必须 fail-closed；<br>③ 覆写 `'off'` 提示文案避免与 Swarm 委派提示冲突 |
| **DSH** | [dsh.ts](../packages/agent-host/src/dsh.ts) 生成隔离 Cordis profile 时直接省略 `subagents` 插件 | 零副作用移除 `subagent`/`subagent_fork`；Worker 同步卸载 `native-goal`/`native-tool-goal` 并禁用交互式 plan admission | Crossnode 的 DSH 凭据走环境变量 + 只读 `nativeConfig`、`dsh.home` 不存凭据；为每个 Swarm DSH 成员分配独立空目录作 **ephemeral `dsh.home`**，零凭据复制突破 4 层独占目录锁 |

---

## 2. Phase 2：双轴状态机、跨厂商唤醒投递与统一防死循环引擎

### 2.1 逻辑协作态 × 物理运行态双轴解耦

将逻辑成员态与物理进程/连接态彻底拆分，避免 LRU 回收空闲进程或 SSH 闪断被误判为成员死亡。

```mermaid
stateDiagram-v2
    [*] --> spawning
    spawning --> queued : 初始 brief 入板
    queued --> working : 调度准入 + 签发单轮 grant_id
    working --> waiting : 回合成功且无未读唤醒 (立刻撤回 grant_id)
    working --> queued : 回合成功但 pending_wake_seq > delivered_seq
    working --> waiting_for_user : 仅 depth=0 Coordinator 允许
    waiting_for_user --> queued : 用户回复或审批完成
    waiting --> queued : 新 @mention 唤醒 (经突发合并防抖)
    working --> stopped : 显式暂停或 Host 重启冷休眠
    waiting --> stopped : 显式暂停或 Host 重启冷休眠
    stopped --> queued : 新 @mention 复活
    working --> failed : 确定性失败 (配额/认证/无未决写崩溃)
    failed --> queued : 显式重唤或切换模型后恢复
    working --> unknown : 失联/steer回执未确认/存在未决写回执 (局部屏障)
    unknown --> stopped : 双证明灭活且无未知写回执 / 人工核对释放
    unknown --> failed : 人工核对标为失败
    waiting --> killing : swarm_kill (通过未合流护栏)
    stopped --> killing : swarm_kill (通过未合流护栏)
    failed --> killing : swarm_kill (通过未合流护栏)
    killing --> killed : 清理 Worktree / ephemeral home
    killed --> [*]
```

| 正交物理态 `runtime_state` | 语义 | 对逻辑态的影响 |
|---|---|---|
| `warm` | 常驻 CLI 在空闲池待命（**单轮 Grant 已撤销，零项目写能力**） | `waiting` 唤醒时热续轮 |
| `cold` | 被 LRU 池回收或 Host 重启，持久化保留 `native_session_id` + 游标 | 逻辑保持 `waiting`/`stopped`，下次唤醒透明冷恢复 |
| `active` | 正在执行回合，持有单轮 `grant_id` 与 `SessionAuthority` | 逻辑 `working` |
| `reconnecting` | Linux SSH Durable Worker 通道闪断重连中 | 逻辑保持 `working`（带子标记），**绝不触发重复唤醒** |

### 2.2 双轨投递与游标合并算法

每个成员持久化 `delivered_seq`（已确认进入其上下文的最高板序号）与 `pending_wake_seq`（含有效唤醒触发的最高板序号）：

1. **轨道 1：`priority = 'normal'`（默认轨道，四厂商 100% 统一语义）**
   - **目标处于 `waiting` / `stopped`**：更新 `pending_wake_seq` → 经突发合并防抖（同级互 `@` 300–500ms；初始 `brief` / 用户消息 0ms）→ 进 `queued` → 经调度器准入 → 一次性将 `(delivered_seq, board_head_seq]` 打包成一个增量信封起新回合 → 派发落盘时原子推进 `delivered_seq = snapshot_head_seq`。
   - **目标处于 `working` / `queued`**：**绝不调用原生 `interject()` 中途打断**（规避 AGY 截断已规划步骤、63/64 steer 上限与 Claude 握手断连 `unknown` 毒化），仅更新 `pending_wake_seq`：
     - **MCP 顺风车（Piggyback）**：`working` 期间成员调用任意 `swarm_*` 工具时，返回值自动捎带最新未读增量并推进 `delivered_seq`（零额外回合、DSH 同样实时可见）；
     - **回合结算检查**：回合结束时若 `pending_wake_seq > delivered_seq`，不回 `waiting`，无缝带着合并增量进入下一次 `queued`；否则立刻撤销 `grant_id` 并进入 `waiting`。
2. **轨道 2：`priority = 'urgent'`（仅 Coordinator / User 可发）**
   - **Claude / Codex / AGY**：查询 `runtime.interjectionCapability.supported`，支持则发送单次合并原生 `interject()`；`accepted` 推进 `delivered_seq`，`rejected`（如回合刚结束、AGY `CONTROL_IN_PROGRESS`、达上限）无损降级为 `queued_next_turn`，`unknown` 立刻进该成员局部 `unknown` 屏障（严禁换新 key 重发）。
   - **DSH（`native_interjection: false`）**：默认排进下一轮并如实返回 `queued_next_turn (provider_no_native_steer)`；**仅当调用方显式传 `interrupt_if_unsteerable: true` 时**，先 `cancel` 当前回合再立刻携带紧急增量重启下一轮。
3. **静默结束回合零消耗兜底（已选 1.A）**
   - 被唤醒的 Worker 结束回合且本轮 `swarm_post` 次数为 `0` 时，不额外补发 LLM 纠错回合；Host 自动提取该轮最终助手文本，以 `kind = 'system_fallback'` 明确标注后上板并唤醒调用者 / Coordinator。

### 2.3 统一三层防死循环引擎（兼容写代码 + 纯 `read_only` 分析）

1. **协议层砍除假唤醒**
   - 仅结构化 `mentions[]` 数组触发唤醒，禁用正文 `@` 正则扫描；自动剔除自指；仅 Coordinator 允许 `mentions: ["all"]`。
   - `ack` / `status_update` 强制免唤醒；`question` / `review_request` / `result` / `handoff` 对 `read_only` 成员完全放行。
   - 提及 `unknown` / `killed` 成员时，在 `swarm_post` 回执里即时返回 `skipped_unknown_fenced` / `skipped_killed`。
2. **两类正交死循环检测器（互不误伤）**
   - **检测器 A · 纯文本无新证据互 `@`（防复读机与无止境口水战，兼顾纯分析蜂群）**
     - 判定：本轮**未调用任何外部信息获取或产出工具**（既无 Crossnode MCP 非 swarm 工具，也无已观测的厂商原生读/搜/改/执行工具），纯文本回帖并 `@` 对方。
     - 阈值：无序成员对 `{A, B}` 连续纯文本往返 **第 5 跳信封软提醒收敛，第 6 跳（3 个完整来回）硬暂停该边并唤醒 Coordinator**（若 Coordinator 自己在边内，则提示收敛或转 `waiting_for_user`）。只要分析师还在读新文件、搜新证据、更新制品，绝不误触发。
   - **检测器 B · 写/执行状态振荡（仅对含写/执行能力的轨道生效）**
     - 判定：Worktree `tree_hash` 回到最近 `K = 4` 轮已见历史状态（`X → Y → X`），或同一失败命令签名（`cmd_hash + exit_code + normalized_stderr_head`）连续复现。
     - 阈值：连续 **4 跳（2 轮改→测同错）** 暂停该边并交由 Coordinator 介入（换思路 / 换模型 / 问用户）。
3. **全类型统一绝对安全阀**
   - **单对硬顶（Pair Hard Cap）**：同一 User Epoch 内任意 `{A, B}`（无论是否调用工具）累计自动互 `@` 达 **12–16 跳（6–8 个完整来回）**，自动暂停该边交 Coordinator 汇总（Coordinator 显式介入或新 Epoch 清零）。
   - **User Epoch 总自动唤醒上限**：规模自适应 `clamp(24 + 6 * active_workers, 30, 100)`，80% 预警、100% 暂停等用户一键续杯；叠加单成员 60 秒唤醒速率防抖。

---

## 3. Phase 3：共享消息板协议、两级上下文迁移与证据真相分离

### 3.1 缓存友好的增量留言板与 Overview 侧通道

- **不可变追加账本**：`seq` 落盘后永不修改，维持各厂商前缀 KV Cache 稳定；单条正文硬上限 `12,000 chars`，超长载荷写入 Crossnode 不可变 `Artifact` 并引用 `artifact_ids[]`。
- **增量信封（`<swarm_board_delta>`）**：每次唤醒仅注入 `(delivered_seq, board_head_seq]`。当未读增量超出 `16,000 chars` 或 `20` 条时，全量保留直指 `@me` 帖子、Coordinator 指令、系统告警与最新若干条，其余旧旁白折叠为 1 行索引（支持随时调用 `swarm_read_board` 拉全文）。
- **结构化 Overview 侧通道（`swarm_overview_update`，仅 Coordinator）**：维护 `goal`、`workstreams[{id, title, owner, status, checkout_id, verified_tree_oid}]`、`decisions[]`，同步驱动前端总览与跨厂商交接。

### 3.2 两级上下文迁移算法（`fork` 与 `switch_model`）

| 动作与级别 | 触发条件 | 确定性行为与诚实回执 |
|---|---|---|
| **`swarm_spawn(fork)` · Tier 1 原生分叉** | 同厂商 + 同节点 + 同 Profile + `native_fork === true`（Claude / Codex：`native_fork_scope: 'turn_cut'`；AGY `>= 1.5.23`：`native_fork_scope: 'head_only'`，仅空闲 head）且源成员存在符合条件的已结算回合锚点（[session-fork.ts](../packages/coordinator/src/session-fork.ts)） | 按源成员最新已结算回合 `T_anchor`（`boundary: 'after'`）执行原生分叉并继承 `delivered_seq`；Claude / Codex 在回合 `T` 中途调用 `fork` 时从 `T-1` 分叉并补拼 `[Fork Boundary Delta]`；AGY 空闲成员直接经 ACP `session/fork` 原生分叉，唤醒期 `session/fork` 失败保持 fail-closed。回执标 `context_transfer: "native_fork"`。 |
| **`swarm_spawn(fork)` · Tier 2 结构化交接包** | 任一事前条件触发：DSH（`provider_no_native_fork`）、用户指定跨厂商 Worker（`cross_vendor`）、跨节点（`cross_node`）、跨 Profile（`cross_profile`）、源成员尚无已结算回合（`no_settled_turn`）、AGY 轮中不支持切 `T-1`（`source_mid_turn_head_only`）或源回合锚点不可分叉（`source_fork_ineligible`） | 透明降级（已选 1.A）：启动干净新会话，由 Host **零额外 LLM 总结**组装 5 段确定性交接包：① Overview 卡；② 调用方 `brief`；③ Host 认证工作区状态（分支/`HEAD`/脏文件哈希）；④ 相关留言板窗口与游标；⑤ **显式认知边界声明**（明确告知未克隆原生历史，改动前须实读文件）。回执诚实标明 `context_transfer: "structured_handoff"` 与精确 `degrade_reason`。 |
| **`swarm_switch_model` · Claude / Codex / AGY** | 目标处于 `waiting \| stopped \| failed` 且目标模型属同厂商 | 更新模型/思考强度，重启常驻进程并 resume 原 `native_session_id`，下次唤醒附切换说明。 |
| **`swarm_switch_model` · DSH** | 目标处于 `waiting \| stopped \| failed` 且受 [dsh-resume-compatibility.ts](../packages/agent-host/src/dsh-resume-compatibility.ts) 哈希绑定无法原地 resume | **原子交接重生（已选 3.A）**：保留原名册名（`member_epoch += 1`），分配新 ephemeral `dsh.home` 并注入 Self-Handoff Pack 续接任务，回执诚实标明 `handoff_reincarnated`。 |

### 3.3 证据真相源分离、跨成员只读查证与防注入

1. **不可伪造 `<host_attested_evidence>`**：成员发 `result` / `handoff` / `review_request`（或显式引用 `evidence_op_ids`）时，Host 校验引用归属当前成员在当前 Swarm 的会话，并自动附加本轮真实 Host 台账（`checkout_id`、`head_oid`、`tree_oid`、改动路径列表、命令回执 `{op_id, tool, status, exit_code, timed_out, cancelled, reconciled}`、以及 `stale_against_current_tree`）。
2. **Swarm 作用域无窄限只读查证（`swarm_inspect_evidence`，已按第 2 点修订）**：
   - 同 `swarm_id` + 同 `project_id` 内的跨厂商成员可按游标分页只读拉取操作输出与 diff（**不设武断总量窄限**）；
   - 仅保留三条兜底护栏：① 严禁越出本 Swarm/本项目，绝不暴露凭据与私有原生日志；② 单次调用按标准 UTF-16 偏移分页窗口返回（对齐 `commands_output`）防单次撑爆上下文；③ 返回附 `source_member_log_not_independent_verification` 溯源标记，提醒最终签收仍应独立复测。
3. **结构化防提示词注入防火墙**：所有同行留言包裹在 `<swarm_board_delta>` 不可信声明块内；所有控制操作（派生、销毁、切模型、写路径）均由 Host 依据调用者自身 `grant_id` 硬鉴权，绝不听信板上文本声明。

---

## 4. Phase 4：工作区隔离、本机防越狱与多分支 Staging 合流

### 4.1 三档工作区映射

| 档位 | Crossnode 底层实现 | 适用角色与约束 |
|---|---|---|
| **`inherit`**（默认） | 继承调用者当前 `checkout_id` | 所有 `read_only` 成员默认优先（零建树开销）；写成员仅非 Git 或显式同树协作使用 |
| **`worktree`** | `Workspaces.create()` 建受管 Git Worktree（分支 `swarm/<short_id>/<name>`，子目录默认 `sparse_subproject_only` + `.worktreeinclude`） | 并行编码 Worker 推荐默认；`read_only` 禁建新树；非 Git 项目诚实返回 `NON_GIT_WORKTREE_UNAVAILABLE` |
| **`target_checkout`** | 零拷贝绑定同 Swarm 内另一成员的 `checkout_id` | 允许异构 `read_only` Verifier 直接挂接编码 Worker 的 `wt_xxx` 审查与验证；跑会写缓存的验证命令时借用短时 `verification_lease` 与写者互斥 |

### 4.2 四项工作区边界护栏

1. **工作树起点**：`swarm_spawn(worktree)` 默认 `worktree_base = 'current'`，从主目录当前内容开始，包含已暂存、未暂存和未跟踪的改动；主目录干净时就是当前 `HEAD`。快照是一个不挂分支的提交，生成时不改主目录的文件、索引和 `HEAD`。Git 忽略的文件、凭据类文件（如 `.env`）和嵌套仓库不进快照，后两类在回执 `worktree_base.excluded_paths` 列出。要推送分支或开 PR 时用 `worktree_base = 'head'`，未提交改动不会带进去。每个成员的起点记在自己的 `checkout.base_oid`，合入时按各自起点计算改动。
   - **准备命令**：项目设置了 `bootstrap_command`（如 `npm ci`）时，每个新成员工作树先跑完它，成员才启动，等待期间状态仍是启动中或排队中。命令失败不阻止成员启动，首条提示带失败原因。`<workspace>` 的 `worktree_setup` 告诉 @coordinator 有这条命令。`wt_integrate` 只在 `stage_only` 时跑，因为只有这时会有人在里面跑验证；`swarm_land_execute` 不等它跑完，回执的 `note` 会说明。
2. **本机写 Worker 强防越狱（已选 1.A）**：
   - 进程 `cwd` 与原生工作区根切到 `<wt_root>/<subproject_prefix>`；
   - `grant_id` 单根锁死 `(checkout_id, checkout_generation, physical_checkout_key)`；
   - 对原生写工具可能无视 `cwd` 写任意绝对路径的本机独立 Worktree 写 Worker（尤其本机 Claude），硬禁用原生文件写工具（`Edit/Write/NotebookEdit`），强制文件编辑统一走 Crossnode MCP `changes_apply`；
   - 写回合强制持有 `CheckoutLeases` 独占写租约与 `lease_epoch` 护栏。
3. **同树并发仲裁**：同 Worktree 内 `read_only` Helper 可与父 Worker 真并行；带写权限的 Helper 必须再开子 Worktree 或经 `CheckoutLeases` 串行排队。
4. **验证新鲜度锚定**：Verifier 签收自动锚定被检 Worktree 当时的 `verified_tree_oid`；合流前实时比对，发生过后续改动直接拦截并返回 `VERIFICATION_STALE`。

### 4.3 四阶段 Staging Integration 多分支合流流水线

```mermaid
flowchart LR
    W1["Worker-1 (wt_1)"] --> Plan["1. swarm_land_plan: 稳态检查 + git merge-tree 内存冲突预演"]
    W2["Worker-2 (wt_2)"] --> Plan
    W3["Worker-3 (wt_3)"] --> Plan
    Plan --> Stage["2. 独立暂存树 wt_integrate 顺序合入 (原树完好留底)"]
    Stage -->|"冲突"| Resolve["在 wt_integrate 解决冲突"]
    Resolve --> Gate
    Stage -->|"无冲突"| Gate["3. 整体验证 Gate: 跑构建/测试并锚定 integrated_tree_oid"]
    Gate --> Land["4. 自动安全落地 primary (主目录草稿重叠则停 wt_integrate 待用户确认)"]
    Land --> Clean["解锁 swarm_kill 清理 wt_1..3 与 wt_integrate"]
```

- **从快照开始的成员**：`wt_integrate` 建在主目录当前内容的新快照上，只合入成员自己的改动，与用户的未提交改动合并。主目录没有已跟踪的改动时，落成一个只含成员改动的提交；否则写回主目录文件，保持未提交。同一行两边都改过时停在 `conflict`，主目录不变。`wt_integrate` 建好后用户又改了要合入的文件，则停在 `held_for_user`；放弃后重新合入即可带上新改动。
- **从 `HEAD` 开始的成员：自动落地与草稿保护（已选 2.A）**：整体验证通过后，主目录无重叠脏改动时通过 `Workspaces.merge` / `Workspaces.integrate` 自动落地并完整保留未跟踪草稿与 CRLF；若检测到与用户主目录脏草稿重叠冲突，立刻停在 `wt_integrate` 等待用户确认。
- **`swarm_kill` 未合流防误删护栏**：目标拥有未合流提交或脏改动的独立 Worktree 时，默认拒绝删树并返回 `UNLANDED_WORKTREE_CHANGES`，除非已落地确认、传 `worktree_action: 'keep_branch'` 或显式 `force_discard: true`。

---

## 5. Phase 5：分布式容错、`unknown` 局部屏障、混合 Watchdog 与优先级调度

### 5.1 四类故障与局部隔离屏障

| 故障桶 | 状态与处置 |
|---|---|
| **瞬态断连（`reconnecting`）** | Linux SSH Durable Worker 按字节游标续传 + HTTP 幂等工具门；逻辑态保持 `working`，绝不重复唤醒。 |
| **确定性失败（`failed`）** | 立刻撤销 `grant_id` 并按三证明释放 `CheckoutLease`；由 Host 以 `system_fallback` 上板报给派生它的成员（不可用时报 Coordinator），写明原因、是否动过工具和下一步，不盲目重试。同一项任务只报一次，用户手动重试同一任务不再重复。登录失效、配置变更只影响提示文字，不暂停同账号的其他成员。 |
| **诚实未知（`unknown`）** | **切片级局部隔离**：仅锁死该成员及其 `physical_checkout_key`（禁重唤、禁他写、禁删树），**其他健康 Worktree 与只读切片继续运行不连坐**。 |
| **Host 重启 / 休眠恢复** | 原 `SessionAuthority` 失效；原 `waiting` 成员落 `stopped (cold)`；在途 Linux Durable Worker 只读重挂并**同步恢复其 `checkout_physical_key` 写租约护栏**（补齐 [CHECKOUT_LEASE_QUEUE_HANDOFF_20261124.md](CHECKOUT_LEASE_QUEUE_HANDOFF_20261124.md) 遗留洞）；本机非 Durable 在途成员采用**双证明安全自动减震（已选 2.A）**——仅当同时证实 **① 原 OS 进程已灭活（Job Object 证据）AND ② 本地 `operations` 表中该 `grant_id` 无任何 `unknown` 写回执**时自动降级 `stopped`，否则严格保持 `unknown` 等人工核对。 |

### 5.2 两层混合 Monitor（已认可）

- **第 1 层：0-Token 确定性 Host Watchdog（每 15s 巡检真实状态）**
  - 先排除全部健康态（流式输出中、`commands_exec` 跑着、`reconnecting`、合法排队、`Coordinator == waiting_for_user`）。
  - 精准捕获 3 类真异常：① **`GLOBAL_QUIESCENT_STALL`**（全员休眠但 Overview 有未完成项 > 15s → 确定性唤醒唯一解锁者）；② **`SILENT_WORKING_HANG`**（无输出且无在跑子进程超 180s/360s → 底层探活后报 Coordinator）；③ **`QUEUE_STARVATION`**（排队 > 120s 透出真实 `ConstraintSource` 与 `SchedulingHolder`）。
  - **状态指纹去重**：对同一 `hash(workstreams + board_head_seq + member_states)` 最多唤醒 1 次；仍无推进则转 `needs_attention (STALL_UNRESOLVED)` 交用户。
  - **自动收尾**：工作项全部结束并闲置 30 分钟后，Host 把 Swarm 置为 `paused (ROUND_COMPLETE)`，主会话回到普通对话，成员和记录保留。没有工作项、有成员在跑或失败、有合入在进行或等用户、防循环暂停、额度用完时都不收尾。闲置时间取最近一次板上消息、Swarm 更新和成员回合，Host 重启不重新计时。发送 `/swarm` 或在主会话里 `@Agent` 会自动恢复，点「继续」也可以；收尾后不带 `@` 的消息仍是普通对话，`@` 不会变成独立的协作者 Call（选择新上下文时除外）。用户自己暂停的只能由用户恢复。规则在 [standby.ts](../packages/swarm/src/standby.ts)，Host 与界面共用。
  - **恢复时的上下文**：暂停或收尾期间主会话又有普通回合时，Coordinator 从最新的那个会话续接，不能续接时再用自己上次的会话；普通回合还在运行时先排队等它结束。
- **第 2 层（可选）**：仅在长跑复杂任务确需语义审视时按需挂载低频只读 Worker，且仅在 `board_head_seq` 有推进时触发，空闲期 0 消耗。

### 5.3 四级优先级调度、暖池权重与配额隔离

1. **四级优先级泳道（接入 [execution-scheduler.ts](../packages/coordinator/src/execution-scheduler.ts)）**：
   - `P0`：User 对 Coordinator 交互、止损控制（`cancel` / `kill` / `land`）；
   - `P1`：Coordinator 唤醒回合；
   - `P2`：Verifier 与 `wt_integrate` 合流回合；
   - `P3`：普通 Worker / Helper 回合。
   - **控制面保留槽位**：`max_active_tasks >= 2` 时，Swarm 执行成员并发封顶为 `min(swarm_max_workers, max_active_tasks - 1)`，永不饿死 Coordinator。
2. **暖池 LRU 权重**：活跃 Swarm `waiting` 成员权重高于闲置单聊；超容时按 `depth` 降序先冷存 Helper，完整保留 `native_session_id` 与游标。
3. **按 `(provider, account_identity)` 限流隔离退避**：单厂商 429 / Quota Exhausted 仅对该账号挂起冷却，绝不连坐其他厂商成员。
4. **挂起与解散**：`swarm_pause` 冻结新唤醒并完整保留现场；`swarm_shutdown` 强制结清未合流 Worktree 与 `unknown` 成员后再回收所有 ephemeral `dsh.home` 并将消息板归档只读。

---

## 6. Phase 6：完整协议契约、SQLite 数据模型与四批次落地路线

### 6.1 MCP 工具集契约（按 `depth` 动态裁剪暴露）

所有写工具强制携带 `idempotency_key`，所有返回存在未读增量时自动注入 `piggyback_delta` 并推进 `delivered_seq`：

| 工具名 | 暴露范围 | 核心参数与确定性硬校验 |
|---|---|---|
| `swarm_status` | depth 0 / 1 / 2 | 返回 Swarm 元信息、Overview 卡、全体名册状态、预算余量、活跃熔断边 |
| `swarm_post` | depth 0 / 1 / 2 | `{ idempotency_key, kind, body, mentions?, priority?, reply_to_seq?, evidence_op_ids?, artifact_ids?, interrupt_if_unsteerable? }`；发言人从 `grant_id` 推导；`ack`/`status_update` 禁唤醒；`mentions:["all"]` 与 `urgent` 仅 depth 0 允许；自动附 `<host_attested_evidence>` |
| `swarm_read_board` | depth 0 / 1 / 2 | `{ from_seq?, to_seq?, limit?, sender?, mentions_me? }`；按需拉取历史并推进 `delivered_seq` |
| `swarm_inspect_evidence` | depth 0 / 1 / 2 | `{ member_name, op_id?, include_output?, stdout_offset?, stderr_offset?, limit? }`；同 Swarm 同项目无总量窄限游标分页只读查证（不泄凭据/私有原生日志，带 `source_member_log_not_independent_verification` 标记） |
| `swarm_models` | depth 0 / 1 | 仅返回调用者自身 `agent_profile_id` 的同厂商模型与思考强度清单 |
| `swarm_spawn` | depth 0 / 1（**depth 2 不暴露**） | `{ idempotency_key, name, brief, permission: 'read_only' \| 'workspace_full', workspace: 'inherit' \| 'worktree' \| 'target_checkout', worktree_base?: 'current' \| 'head', target_checkout_id?, authorized_slot_id?, model?, reasoning_effort?, context_mode?: 'fresh' \| 'fork', fork_from?, n?, tasks? }`；未传 `authorized_slot_id` 时硬锁调用者自身 `agent_profile_id`；传入 `authorized_slot_id`（仅 depth 0 允许）时强制核验 `swarm_authorized_slots` 归属与剩余名额，且首次启动严格锁定用户在该 `@` 胶囊选定的 `agent_profile_id / model / reasoning_effort` |
| `swarm_switch_model` | depth 0 / 1 | `{ idempotency_key, target_name, model, reasoning_effort?, reason }`；`canManage` + 同厂商 + 非 `working/unknown`；DSH 自动走 `handoff_reincarnated` |
| `swarm_cancel_turn` | depth 0 / 1 | `{ idempotency_key, target_name, reason }`；`canManage`；先撤单轮 `grant_id` 再原生中断 |
| `swarm_kill` | depth 0 / 1 | `{ idempotency_key, target_name, worktree_action?: 'require_landed' \| 'keep_branch' \| 'force_discard' }`；`canManage` + 非 `unknown` + 未合流护栏；不级联销毁下级 |
| `swarm_overview_update` | **仅 depth 0** | `{ idempotency_key, title?, goal?, workstreams?, decisions? }` |
| `swarm_land_plan` | **仅 depth 0** | `{ member_names[] }`；稳态校验、`verified_tree_oid` 新鲜度检查与 `git merge-tree --write-tree` 冲突矩阵 |
| `swarm_land_execute` | **仅 depth 0** | `{ idempotency_key, member_names[], stage_only?, allow_stale_verification? }`；驱动 `wt_integrate` 合流、验证与自动/安全落地 |

**Owner 控制面 RPC（仅用户/前端调用，不暴露给任何 Agent）**：`swarm.start`（接收主控交代文本与结构化 `authorized_slots[]` 及写上限确认）、`swarm.send`（运行期向 Coordinator 发消息，支持携带新增 `@` 胶囊的 `authorized_slots[]` 动态追加跨厂商授权槽位）、`swarm.pause`、`swarm.resume`、`swarm.refill_budget`、`swarm.reconcile_unknown`、`swarm.shutdown`、`swarm.snapshot`。

### 6.2 SQLite 持久化数据模型（8 张核心表）

```sql
CREATE TABLE swarms (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  host_conversation_id TEXT NOT NULL UNIQUE,
  title TEXT,
  goal TEXT,
  status TEXT NOT NULL,                 -- active|paused|needs_attention|completed|cancelled|shutdown
  attention_reason TEXT,
  permission_ceiling TEXT NOT NULL,     -- read_only|workspace_full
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

CREATE TABLE swarm_members (
  swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  member_id TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL,                   -- coordinator|worker
  depth INTEGER NOT NULL,               -- 0|1|2
  spawned_by TEXT,
  origin TEXT NOT NULL,                 -- host_conversation|user_specified|autonomous_spawn
  agent_profile_id TEXT NOT NULL,
  provider TEXT NOT NULL,               -- claude|codex|antigravity|dsh
  node_id TEXT NOT NULL,
  model TEXT,
  reasoning_effort TEXT,
  permission TEXT NOT NULL,             -- read_only|workspace_full
  workspace_mode TEXT NOT NULL,         -- inherit|worktree|target_checkout
  checkout_id TEXT NOT NULL,
  physical_checkout_key TEXT,
  ephemeral_dsh_home TEXT,
  member_epoch INTEGER NOT NULL DEFAULT 1,
  conversation_id TEXT NOT NULL,
  native_session_id TEXT,
  active_session_id TEXT,
  active_grant_id TEXT,
  member_state TEXT NOT NULL,           -- spawning|queued|working|waiting|waiting_for_user|stopped|failed|unknown|killing|killed
  runtime_state TEXT NOT NULL,          -- warm|cold|active|reconnecting
  delivered_seq INTEGER NOT NULL DEFAULT 0,
  acked_seq INTEGER NOT NULL DEFAULT 0,
  pending_wake_seq INTEGER NOT NULL DEFAULT 0,
  verified_tree_oid TEXT,
  last_error_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (swarm_id, name)
);

CREATE TABLE swarm_board_messages (
  swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  id TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  sender_name TEXT,                     -- NULL 表示 Host 系统消息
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

CREATE TABLE swarm_loop_edges (
  swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL,
  pair_key TEXT NOT NULL,               -- canonical "min(A,B)|max(A,B)"
  text_only_streak INTEGER NOT NULL DEFAULT 0,
  total_pair_hops INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0,
  pause_reason TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (swarm_id, epoch, pair_key)
);

CREATE TABLE swarm_oscillation_history (
  swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
  member_name TEXT NOT NULL,
  turn_seq INTEGER NOT NULL,
  tree_hash TEXT,
  fail_cmd_signature TEXT,
  had_external_evidence INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (swarm_id, member_name, turn_seq)
);

CREATE TABLE swarm_landings (
  id TEXT PRIMARY KEY,
  swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  member_names_json TEXT NOT NULL,
  staging_checkout_id TEXT,
  staging_tree_oid TEXT,
  verified_tree_oid TEXT,
  status TEXT NOT NULL,                 -- planning|staging|conflict|verifying|landed|held_for_user|failed|aborted
  conflict_files_json TEXT,
  landed_commit_oid TEXT,
  error_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (swarm_id, idempotency_key)
);

CREATE TABLE swarm_watchdog_state (
  swarm_id TEXT PRIMARY KEY REFERENCES swarms(id) ON DELETE CASCADE,
  last_stall_fingerprint TEXT,
  last_nudge_at TEXT,
  unresolved_stall INTEGER NOT NULL DEFAULT 0
);

-- 8. 用户通过 /swarm 输入框 @ 胶囊显式授权的跨厂商槽位（Coordinator 跨厂商 spawn 的唯一凭证）
CREATE TABLE swarm_authorized_slots (
  slot_id TEXT PRIMARY KEY,
  swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL,
  agent_profile_id TEXT NOT NULL,
  provider TEXT NOT NULL,               -- claude|codex|antigravity|dsh
  node_id TEXT NOT NULL,
  model TEXT,
  reasoning_effort TEXT,
  max_instances INTEGER NOT NULL DEFAULT 1, -- 默认 1 枚 @ 胶囊 = 1 个顶层 Worker（可在胶囊调 ×2/×3）
  spawned_count INTEGER NOT NULL DEFAULT 0,
  display_label TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX swarm_authorized_slots_swarm ON swarm_authorized_slots(swarm_id, epoch);
```

### 6.3 源码改造落点清单

- **新建核心包**：`packages/swarm/src/{contracts,store,router,handoff,evidence,landing,watchdog}.ts`
- **Coordinator 接线**：`packages/coordinator/src/swarm-service.ts`、`execution-scheduler.ts`（`P0–P3` 与控制面保留槽位）、`checkout-leases.ts`（扩展 `LeaseOwnerKind`）、`session-recovery.ts`（Durable 租约恢复 + 本机双证明减震）、`contracts.ts` & `backend.ts`
- **Host 与 MCP 桥**：`packages/contracts/src/index.ts`、`packages/p0-host/src/host.ts`（`Grant` 扩展与 `workspace_jailed` 硬拒越界）、`packages/mcp-bridge/src/main.ts`（按 `depth` 暴露工具 + `piggyback_delta`）
- **四厂商适配器**：`packages/agent-host/src/{claude,claude-sdk-runtime,codex,antigravity-subagents,antigravity-runtime,dsh}.ts`

### 6.4 四批次增量落地与验收门禁

| 批次 | 范围与核心交付 | 独立放行条件 |
|---|---|---|
| **Batch A · 单厂商常驻内核与硬封堵** | `packages/swarm` 核心 7 表 + `swarm_status/post/read_board/spawn/kill` + 双轴状态机 + 默认合并投递 + 静默回合兜底 + 四厂商逃生口硬禁用 + 独立 `grant_id` | 隔离测试验证四家原生 Subagent/Workflow/Cron/Worktree/AskUserQuestion 全拦且 AGY `image-generator` 可用；同厂商双 Worker 并发无身份冒充、depth 2 不可再派生 |
| **Batch B · 跨厂商协作、上下文迁移与证据真相** | 用户显式挂载跨厂商 Worker（含本地 Windows + 远端 Linux SSH）+ 两级 `fork/handoff` + DSH ephemeral `dsh.home` 双开与原子切模型 + `<host_attested_evidence>` & 分页 `swarm_inspect_evidence` + `urgent` 双轨插话 + 三层防死循环器 | 实机跑通 Claude(Coordinator) + Codex(Worker) + AGY(Verifier) 与 DSH 双 Worker 并发；验证纯 `read_only` 深挖不误熔断、纯嘴炮 6 跳精准暂停；验证 DSH `provider_no_native_fork` 降级与 AGY 空闲 head 原生 `fork` / 轮中 `source_mid_turn_head_only` 降级 |
| **Batch C · Worktree 隔离与 Staging 合流流水线** | `worktree`/`target_checkout` + 本机写工具防越狱 + `verified_tree_oid` 新鲜度门禁 + `swarm_land_plan/execute`（`wt_integrate` + 冲突解决 + 自动/保护性落地 + `kill` 防误删） | 双厂商编码 Worker 并发改同名与不同名文件，主目录未跟踪草稿零损坏；验证改后未重测被 `VERIFICATION_STALE` 拦截；验证冲突在 `wt_integrate` 解决且原树完好保留 |
| **Batch D · 容错、Watchdog、优先级调度与 UI** | 0-Token Host Watchdog + `unknown` 局部屏障与双证明减震 + `P0–P3` 调度与配额退避 + Workbench Swarm 总览视图 | 模拟 SSH 断连重连零重复唤醒；模拟 Host 崩溃重开验证双证明减震与局部隔离不拖死健康切片；验证 `max_active_tasks=2` 时 Coordinator 永不饥饿；实测全员静默 15s 后 Watchdog 单次解锁 |

---

## 7. 待实机验证台账

以下事项属于设计阶段已识别、在对应批次实施前必须用隔离/真实 CLI 实测确认的验证点：

1. **Codex**：`-c features.multi_agent=false` 在真实目标版本 Codex CLI 下经 `experimentalFeature/list` / `config/read` 复核生效，且不破坏 `guardian_subagent` 路由；Worker 侧 `elicitation` 拦截后不阻塞回合。
2. **Antigravity (`agy acp`)**：PreToolUse Hook 在 Worker 模式下移除 `'ask_question'` 且拦截 `invoke_subagent`/`run_workflow`/`schedule` 时，确认 `TypeName === 'image-generator'` 仍完全可用，且 `readSubagentPolicy()` 损坏文件时 fail-closed 生效。
3. **DSH**：多个 Swarm DSH 成员分别挂载独立 ephemeral `dsh.home`（零凭据复制）并发执行时，验证完全绕开原 4 层独占目录互斥锁，且 `swarm_switch_model` 触发的原子交接重生无旧进程残留。
4. **本机 Claude Worktree 写隔离**：禁用本机写 Worker 的 `Edit/Write/NotebookEdit` 并引导走 MCP `changes_apply` 后，实测本机多 Worker 并行编辑主目录零越界篡改。
5. **Crossnode 重启恢复补丁**：验证重启重挂在途 Linux Durable Worker 时同步恢复 `checkout_physical_key` 独占租约，阻止新会话并发踩入同一 Worktree。

---

## 8. 前端与 `/swarm` 斜杠交互 UX 设计

> 本章遵循 [DESIGN.md](../DESIGN.md)（*Graphite Dispatch Desk* 克制排布、1px 细线分隔与五色功能体系）与 [PRODUCT.md](../PRODUCT.md)（保留现有厂商角色立绘资产、诚实状态优先）。当前方案作为预览版基线，待交互预览版产出后按实测手感继续微调。

### 8.1 `/swarm` 控件激活与语义化 `@` 成员授权胶囊

**核心前提**：`/swarm` 是 **Crossnode 拦截处理的内置斜杠命令**（复用 [lib-composer-slash.ts](../packages/workbench/src/lib-composer-slash.ts) 胶囊体系），绝不作为原始文本转发给 AGY / Claude / Codex / DSH CLI。

1. **进入 Swarm 编排态**：
   - 在任意单聊输入框敲 `/swarm` 并回车确认 → 调出 **Swarm 编排控件（Swarm Composer Frame）**：输入框亮起 1px 暖柿色（`primary #c96442`）细边，顶部贴合 1 行精简状态条：
     ```text
     Swarm 编排 · 主控: <当前会话厂商> · 输入 @ 指定跨厂商成员与模型（仅交主控统筹，不直接启动）   [Esc 退出]
     ```
   - 当主会话处于 `Ask` / `Auto` 时，状态条右侧顺带展示一次性内联确认开关：`[✓ 允许编码成员在独立 Worktree 内免审批写入]`；主会话已是 `Full access` 或 `Read only` 时直接沿用天花板，零额外打断。
2. **交代正文内联 `@` 成员授权（与「协助者 / Inline Call `@`」严格区分）**：
   - 用户直接书写给 Coordinator 的自然语言任务交代，并在正文中通过 `@` 选择对应外部厂商 Agent 及其**模型与思考强度**（模型与思考强度选配控件直接参考现有 **Call / 协助者** 选座与配置交互，零重新发明控件）：
     > 例：`重构支付模块，先理清接口边界，再让 [@美8-Codex · gpt-5.4 · 高] 负责重构 packages/billing 后端并补单测，让 [@本机-AGY · Gemini 4 · 高] 检查前端收银台页面并截图验收，最后由你合流验证。`
   - **关键行为边界对比**：

| 维度 | 普通单聊的 `@`（协助者 / Inline Call） | `/swarm` 控件内的 `@`（Swarm 成员授权） |
|---|---|---|
| **发送瞬间行为** | 立即并发拉起被 `@` 侧车 Agent 回答 | **只启动 Coordinator**；被 `@` 外部 Agent 绝不提前冷启，等 Coordinator 读完项目规划好后按需通过 `swarm_spawn` 正式拉起 |
| **配置项** | 选定侧车席位与模型/思考强度 | 参考 Call 控件选定外部 Agent Profile + **模型 + 思考强度**，默认授权名额 `×1`（点击胶囊可原地修改模型/思考强度或调 `×2/×3`） |
| **底层凭证** | 派发 `ConversationCallRun` 批次 | 序列化为结构化 `authorized_slots[]` 落盘 `swarm_authorized_slots`，在主控 Prompt 中注入确定性 `slot_id` 锚点 |

3. **严格遵守与运行期统一复用**：
   - **名额与模型锁定**：1 枚 `@` 胶囊默认授权 Coordinator 拉起 **1 个顶层 Worker（`depth = 1`）**（该 Worker 自己按需可拉同厂商 `depth = 2` Helper）；Coordinator 首次 `swarm_spawn(authorized_slot_id)` **必须严格按用户选定的 `model` 与 `reasoning_effort` 启动**，不可擅自篡改（仅在运行中遇限流/失败时可走 `swarm_switch_model` 同厂商救火）。
   - **运行中追加外部成员**：Swarm 启动后，用户在底部输入框继续与 Coordinator 对话时，**同样输入 `@外部Agent`** 即可追加新槽位交由主控统筹，无需单独做“挂载外部成员”模态表单。

### 8.2 会话内双视图空间布局

启动 `/swarm` 后留在当前会话内（不跳走页面），沿用 [ui-native-subagents.tsx](../packages/workbench/src/ui-native-subagents.tsx) 的空间语法平滑展开为双视图：

- **左栏（主对话流，严格纯净）**：仅渲染“用户 ↔ Coordinator”对话与 Coordinator 发起的提问/审批卡；底部输入框永远指向 Coordinator（支持插话、切 Coordinator 模型/思考强度、以及继续 `@` 追加外部授权槽位）。顶栏挂 1 条轻量 Swarm 控制条（`状态 · 活跃数` + `[暂停]` `[续杯]` `[合流 N]` `[解散]`）。
- **右栏（Swarm 协作面板，默认随 `/swarm` 自动展开）**：与现有右侧「环境」抽屉共享右栏，顶部一键切换 **`[Swarm 协作]` / `[环境]`**（避免笔记本挤出 4 列），内部 3 个平铺下划线 Tab：
  1. **总览（Overview）**：Goal、Workstreams 进度（带 `checkout_id` 与 `verified_tree_oid` 新鲜度勾标）、**缩进名册树**（直观展示 `Coordinator → Worker → Helper` 派生层级、跨厂商阵营、本机/远端节点与 `只读/写` 角标）；
  2. **留言板（Board）**：1 级扁平全员流，每条消息视觉上严格拆分**“模型自述正文”**与 1px 细线隔开的 **`<Host 认证证据>` 等宽信息条**（`checkout_id`、改动文件数、`exit_code`、过期亮琥珀色标），点击 Artifact / `op_id` 侧滑查看分页输出与 Diff；
  3. **成员钻取（点名册任意成员进入）**：查看该 Worker/Helper 的内部工具时间线与 Worktree Diff（复用现有 `ChangesCard`），提供确定性运维按钮：**`切换模型` / `取消本轮` / `销毁` / `核对 unknown`**（用户不在留言板绕过 Coordinator 直接给 Worker 发帖，保持单指挥链）。
- **左侧会话列表**：活跃 Swarm 会话仅在标题旁显示轻量状态圆点与活跃人数角标（如 `·3`）。

### 8.3 双轴状态视觉编码与厂商角色资产

名册卡复用 Crossnode 现有四厂商缩小版角色头像资产（`packages/workbench/src/assets/`）+ 厂商徽章 + **颜色与几何图形双重编码**（严格支持 `prefers-reduced-motion`）：

| 状态 | 几何图标 + 语义色 | 副标题（物理态 / 真实阻塞源） |
|---|---|---|
| `working`（`active`） | 实心脉冲点 · 暖柿色 `primary #c96442` | `工作中 · 本机` / `工作中 · US-5 SSH` |
| `working`（`reconnecting`） | 虚线环 · 琥珀色 `saffron #c98a1c` | `断线重连中（不重复执行）` |
| `queued` | 空心环 · 中性灰 `ink-muted` | `排队中 · 节点 CPU 高` / `排队中 · 等待写租约` |
| `waiting`（`warm`/`cold`） | 静态淡灰点 | `休眠（零消耗）`（hover 显示热常驻/冷存） |
| `waiting_for_user` | 问号菱形 · 琥珀色 `saffron #c98a1c` | `等待你拍板`（仅 Coordinator） |
| `verified / landed` | 实心勾标 · 苔藓绿 `moss #2f8a57` | `已验证 a1b2c3d` / `已合流` |
| 熔断边 / 预算 80% | 双竖线暂停标 · 琥珀色 `saffron #c98a1c` | `防循环已暂停（纯文本 6 跳）` / `预算 80%` |
| `failed` | 实心叉号 · 砖红色 `brick #d0393e` | `额度耗尽 429` / `启动失败`（附一键切模型恢复） |
| `unknown`（局部屏障） | 实心警告三角 · 砖红色 `brick #d0393e` | `结果未知 · 已隔离 wt_xxx`（其他健康切片照常运行） |

### 8.4 四类高风险人机介入动作卡

1. **预算 / 防死循环熔断卡（`saffron`）**：明示熔断原因（如纯文本 6 跳或 Epoch 达上限），一键 **`[续杯 +20 轮]`** / **`[让主控收口]`** / **`[暂停整群]`**。
2. **`unknown` 局部屏障核对卡（`brick`）**：展示该 `grant_id` 未决操作、OS/远端灭活证据与 Worktree 实时 `git status`，一键 **`[确认已停并解除锁定]`** 或 **`[保留分支并废弃]`**。
3. **Staging 合流确认卡（顶栏 `[合流待确认 · N]`）**：逐棵呈现 `verified_tree_oid` 新鲜度、冲突文件与主目录草稿保护状态，提供 **`[查看合并 Diff]`** / **`[确认落地到主目录]`** / **`[保留在 wt_integrate]`**。
4. **安全解散清单（`swarm_shutdown`）**：存在未合流 Worktree 或 `unknown` 成员时逐项勾选 `合流` / `保留分支` / `丢弃`，杜绝手滑丢代码。

### 8.5 与 `Teams / Squads` 共存及预览版切入点

- 现有侧边栏 **Squads / 编队** 入口保持不变；`/swarm` 挂载在任意项目单聊中，解散后平滑退回普通单聊并保留只读 Swarm 历史记录。
- 实施时建议在 **Batch A/D 前期先产出可交互的纯前端预览态（复用 Mock Swarm Snapshot）**，便于在实际桌面端里实测 `/swarm` 控件、`@` 授权胶囊选型、右栏切换与名册树信息密度后再冻结终版样式。
