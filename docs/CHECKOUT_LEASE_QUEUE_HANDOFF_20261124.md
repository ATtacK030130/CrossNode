# 工作区写锁排队：现状、已完成改动与后续优化（2026-11-24 交接）

> 用途：交给下一个对话继续优化。本文记录问题证据、根因、已经落地的 P0 改动、没有验证的部分，以及剩余 P1 项的设计建议。
> 行号会随改动漂移，定位请以函数名 / 关键字为准。

## 1. 问题

用户反馈：只有两个对话，一个在运行，另一个发消息后一直显示「等待资源」，很久才开始，且看不出原因。

### 1.1 实际发生的事（本机 `catalogue.sqlite` 的 `session_events`，北京时间）

数据库：`%LOCALAPPDATA%\CrossnodeWorkstation\workbenches\a8663b27001fec0f595faeb0\state\catalogue.sqlite`（只读查询即可）。

| 时间 | 会话 | 事件 |
|---|---|---|
| 21:19:07 | `session-e84acda5fb9c4341`（Antigravity，「Antigravity 插话机制分析」） | 开始，拿到项目 primary checkout 写锁 |
| 21:19:27 | `session-3fdab4fa34db417d`（Antigravity，「Crossnode Subagent Architecture Review」） | `session.queued`，reason=`CHECKOUT_WRITE_LEASE_BUSY` |
| 21:22:28 | `session-491ae261521e4a84`（Claude，用户问本问题的那一轮） | 同样排队，同一原因 |
| 21:24:12 | e84a 结束 → 3fda 放行 | 3fda 排队 **284 秒** |
| 21:24:22 | 3fda | 模型启动 5 秒后被取消 |
| 21:24:24 | 491a 放行 | 排队 **116 秒** |

结论：调度器反应很快（释放后 4ms 内放行下一个），慢是策略导致的。界面显示的是通用兜底文案「等待资源」。

更早的排队记录还有 `NODE_CAPACITY`（<1s）、`PROJECT_CAPACITY`（23s，旧策略）、`NODE_MEMORY_PRESSURE`（10月底，已经不再产生）。

### 1.2 根因

1. **锁粒度太粗，同项目实际串行**
   - `sessions.ts` 的 `launch()`：`isWriter = turnGrant.modes.some(m => m !== 'read')`。Full access 永远是写入者，哪怕这一轮只是问答。
   - 写锁在进入调度时就要拿（`scheduler.acquire` 的 `tryClaimCheckoutLease`），一直持有到整轮结束（`launch()` 的 `finally`），包括模型思考时间。
   - 所以全局上限、节点窗口（默认 2）对同项目多会话不起作用。
2. **界面不说明等待原因**：`WAIT_REASON` 里没有 `CHECKOUT_*`，也不显示持锁者、时长和可执行操作。**已修复，见 §2。**
3. **draining 锁可能永远不释放**：`completeRelease` 只在一轮结束时调一次。如果当时还有命令在跑（没有满足 `host_quiescent`），锁就进入 `draining`，之后没有任何代码重试，只能调 `workspaces.leases.reconcile` 手动释放。Coordinator 崩溃后留下的 `active` 锁也一样。**已修复，见 §2。**

### 1.3 设计里合理、应该保留的部分

- 同一工作目录必须写互斥，否则两个 Agent 会互相覆盖文件。
- 锁按物理目录（`physical_checkout_key`）记，有递增 epoch 做 fencing。
- 排队时不先占名额再等锁（zero hold-and-wait），多锁按字典序获取，不会死锁。
- 同项目先来先服务，释放后立刻叫醒下一个。
- 三项证明释放（grant 已撤销 / Host 安静 / worker 已停止）。结果为 `unknown` 的会话不自动释放，这个保护是故意的，不要去掉。

## 2. 已完成的改动（P0）

### 2.1 排队时说清楚在等谁

**调度器 `packages/coordinator/src/execution-scheduler.ts`**
- 新增导出类型 `SchedulingHolder`（`owner_kind / owner_id / checkout_id / lease_state / drain_reason / since`）。
- `CheckoutLeaseClaimResult` 失败分支和 `AdmissionBlock` 都可以带 `holder`。
- `evaluateBlock`：`AGENT_RUNTIME_BUSY` 和调度器内部的 `CHECKOUT_WRITE_LEASE_BUSY` 会把对应的 active 条目当作 holder。
- `Ticket.blocked_by` 在 `pump()` 里维护。`session()` 和 `status().queued[]` 会返回 `blocked_by`；已放行时返回 `{ state:'admitted', reason:null, blocked_by:null }`。

**会话 `packages/coordinator/src/sessions.ts`**
- `tryClaimCheckoutLease` 失败时，把 `claimed.holder`（数据库中的写锁记录）转成 `holder` 返回。
- `get()` 的 `scheduling` 改为 `schedulingView(id)`，多一个 `blocker: SchedulingBlocker | null` 字段：
  - 持锁会话状态、`conversation_id`、`conversation_title`；
  - `needs_owner_reconcile`：持锁者状态为 `unknown`，且不在 live、不在 recoveredSlots。
- 新增钩子 `conversationTitle?: (conversationId) => string | null`。

**`packages/coordinator/src/backend.ts`**：在 `conversationForSession` 旁边接上 `conversationTitle`（`SELECT title FROM conversations`）。

**前端**
- `packages/workbench/src/lib-connections.ts`
  - `WAIT_REASON` 补上 `CHECKOUT_WRITE_LEASE_BUSY`（等待工作区空闲）、`CHECKOUT_LEASE_DRAINING`（等待工作区收尾）、`CHECKOUT_UNAVAILABLE`（工作区暂不可用）。
  - `describeWaitReason` 增加两种 CHECKOUT 原因的分支。
  - 新增 `QueueBlocker` / `QueueScheduling` 类型，以及 `queueWaitLabel()`、`describeQueueBlocker()`、`elapsedSince()`。
- `packages/workbench/src/lib-agent-localization.ts`：加了 3 条英文对照。
- 新组件 `packages/workbench/src/sessions/QueueBlockerNotice.tsx`：
  - 文案示例：「等待「X」释放工作区」 + 已占用时长；
  - **查看对方**：跳到对方对话或执行记录；
  - **停止对方**：持锁者状态为 accepted/preparing/running 时出现，优先调 `conversations.cancel`，没有对话时调 `sessions.cancel`；
  - **确认并释放**：`needs_owner_reconcile` 为 true 时出现，调 `workspaces.leases.reconcile`；
  - 两个破坏性操作都会先弹 `confirm`。
- `ConversationDetail.tsx`：排队文案改用 `queueWaitLabel()`，排队中的那一轮回复里会渲染 `QueueBlockerNotice`（只在有 blocker 时显示）。
- `ExecutionSessionsPanel.tsx`：原来的排队 Notice 换成 `QueueBlockerNotice`（带 `fallbackTitle`，没有 blocker 也会显示）。

### 2.2 已经收尾的锁会自动释放

- `Sessions.releaseSettledCheckoutLeases()`：遍历 `owner_kind='session'` 的写锁。
  - **跳过**：持锁者仍在 `live` / `recoveredSlots` 中；会话状态不是 succeeded/failed/cancelled（包括 running 和 `unknown`）。
  - 会话记录不存在时视为已停止。
  - Host 安静性：如果记得当时的 Host（`drainingLeaseHosts`），就检查 `isCheckoutBusy` 和 `runningCommandsForCheckout`；不记得则说明锁是重启前留下的，视为安静。
  - 释放成功后调 `scheduler.wake()`。
- `launch()` 的 `finally` 里，如果 `completeRelease` 没能释放，就把 Host 记到 `drainingLeaseHosts`。
- `startCheckoutLeaseSweeper()`：启动时先跑一次，之后每 2 秒（`CHECKOUT_LEASE_SWEEP_MS`）跑一次，定时器已 `unref`，`close()` 时清理。由 `backend.ts` 在构造阶段启动。

### 2.3 验证情况

- 已通过：
  - `npx tsc --noEmit` 和 `npx tsc -p tsconfig.workbench.json --noEmit`；
  - 改动文件的 eslint；
  - 新测试 `tests/checkout-lease-queue-visibility.test.ts`（4 个）；
  - 以下现有测试一起共 38 个全部通过：`execution-scheduler`、`execution-admission-availability`、`batch-b-checkout-isolation`、`automatic-scheduling-integration`、`frontend-startup-activity`、`chat-localization`。
- **没有验证**：
  - 没有重新构建、重启工作台，也没在真实界面里看过新的排队提示；
  - 没有端到端复现「命令未结束导致 draining」的场景；
  - 没有跑全量 `npm test`。
- 手动验收建议：
  1. 重启后，在同一项目的两个对话里先后发消息，确认第二个显示「等待「X」释放工作区」，并且按钮可用；
  2. 让一轮启动一个后台命令后结束，确认命令结束后 2 秒内锁被释放，排队会话开始。可以用 `SELECT * FROM checkout_write_leases` 观察。

### 2.4 注意事项

- 仓库里这些文件全是未跟踪（`??`）状态，`git diff` 看不出改动。本次所有改动都通过 Crossnode `changes_apply` 写入，可以在该对话的变更记录里撤回。
- 对外数据形状有变化：`sessions.get().scheduling` 多了 `blocked_by`、`blocker`，admitted 分支多了 `blocked_by:null`。前端类型由 `ReturnType` 推导，已经跟上。本次没有重新生成 `packages/contracts/generated/*`（`npm run contracts`）；如果契约文件包含返回结构，需要补跑并检查。
- 「已占用 X 分 X 秒」不是每秒刷新的，只在界面重新拉取数据时更新。
- 重启恢复的 durable turn（`trackRecovered`）**不会**重新登记写锁；另外 `CheckoutLeases.restoreRecovered()` 目前没有任何调用方。这是一个已知缺口（见 §3.4）。

## 3. 待做（优先级从高到低）

### 3.1 P1：延迟拿写锁（**已被 §5 的「主目录默认并行」取代，不再实施**）

目标：纯问答、只读分析的轮次永远不排队。

建议方案：
1. `launch()` 进入调度时一律按 `checkout_access:'read'` 放行，不再传 `tryClaimCheckoutLease`。
2. 第一次写操作时再去拿锁，写操作包括 `changes_apply`、`changes_restore`、`commands_exec/start`、git 写操作，以及其他 Host 侧变更工具。
   - 入口大概在 p0-host 的工具分发处，和现有 lease epoch fencing（`LEASE_FENCED`）的校验放在一起。
   - 拿到后持有到这一轮结束，释放仍走现有的三项证明和本次加的 sweeper。
3. 拿不到锁时，工具直接返回结构化错误（例如 `CHECKOUT_WRITE_LEASE_BUSY` + holder 的对话标题和已占用时长），让 Agent 自己决定先继续读、稍后重试，或者告诉用户。不要在工具内部长时间阻塞。

要注意的坑：
- Native Agent 自己的写工具（例如 Claude 原生 Edit 在 bypassPermissions 下直接写本地文件）不经过 Crossnode，延迟拿锁管不到它们。需要先确认当前各 provider 是否只通过 Crossnode 工具写项目（参考 `docs/NATIVE_AUTOMATIC_EXECUTION_20261113.md`、`docs/CLAUDE_NATIVE_COMPATIBILITY.md`）。如果不是，就对这类 provider 保留现在「入场即拿锁」的行为。
- 只拿一把锁，就不会引入死锁。但 team job 等多锁场景要继续走 `tryAcquireMultiple` 的有序获取。
- 一轮中途拿到锁时，要把 `lease_epoch` 写回 grant（现在是在 `tryClaimCheckoutLease` 里做的），否则 Host 侧 fencing 会拒绝。
- 前端「等待工作区」的展示要从「排队状态」扩展到「工具被锁拒绝」的事件。
- `batch-b-checkout-isolation.test.ts` 里有依赖「入场即拿锁」语义的断言，需要同步调整。

### 3.2 P1：主工作区被占时自动或一键使用 git worktree

- 在 `QueueBlockerNotice` 加「在独立工作区运行」：为当前对话分配或绑定一个 worktree checkout，然后用新的 grant 重新排队。调度器已经支持不同物理 checkout 并行。
- 已有设计文档（本次未阅读，继续前请先看）：`docs/PROJECT_GIT_WORKTREE_DESIGN_20261124.md`、`docs/PROJECT_GIT_WORKTREE_BACKEND_SPEC_20261124.md`。对话的 `work_location` 可以参考 Batch B6 测试。

### 3.3 P2：「先以只读方式运行」按钮

- 对排队中的那一轮用 read-only grant 重新提交。如果 3.1 落地，这个按钮基本就不需要了，优先级最低。

### 3.4 其他发现，未处理

- **重启恢复的 durable turn 没有写锁**：`Sessions` 构造时的 `trackRecovered` 不带 checkout 信息，`restoreRecovered()` 也没人调用。结果是 Coordinator 重启后，仍在远端运行的写入者不受写锁保护，其他会话可能并发写入。建议在重启恢复时调用 `restoreRecovered` 并带上 `checkout_physical_key/access`。
- **`unknown` 状态的锁只能人工释放**：硬重启后所有非 durable 的在途会话都会变成 `unknown`，它们的锁要靠用户点「确认并释放」。可以考虑：如果能证明 native 进程已经不存在（本机用 job object，远端用 runtime 探活），就自动补上 `worker_stopped_or_reconciled`。
- **每轮都有两次 `connection.preparing`**（拿锁前 `prepareNode` 一次，放行后 `ensureConnected` 一次）。不影响正确性，但事件有冗余，可以顺手整理。
- 未对照：`docs/CONNECTIONS_AUTOMATIC_SCHEDULING_PLAN_20261124.md` 是同一天的调度规划文档，本次没有和它对照。继续前建议先读，避免方向冲突。

## 5. 第二轮（同日）：主目录默认并行 + worktree 一键可用

判断：原设计对主目录过度防御。Claude Code / Codex 都不给同目录多会话加锁，冲突靠写入前的版本校验发现，需要隔离时由用户选 worktree。本轮按这个思路改，§3.1 的延迟拿锁不再需要（它本来也管不到 native 写工具）。

### 5.1 后端
- `workspaces.ts`
  - `project_worktree_policies` 新增两列（带迁移）：`primary_write_policy`（`parallel` 默认 / `exclusive`）、`default_work_location`（`primary` 默认 / `new_worktree`）；`workspaces.policy.get/set` 透传，契约见 `contracts.ts`。
  - 子目录项目的 **sparse** 建树不再要求 `workspaces.authorize_repo`（只检出本项目目录，不暴露兄弟目录）；`checkout_mode:'full'` 仍要 `full_repo` 授权。
  - 仓库本地 Git filter 不再拒绝建树，改为结果里的 `warnings`。
  - 产生检出的 git 命令（`worktree add`、`sparse-checkout`、`checkout`）使用用户自己的 Git 配置（LFS、autocrlf、longpaths 与终端一致），hooks / fsmonitor / ext 协议仍强制关闭。其余 git 调用保持隔离配置。
  - 支持项目根目录的 `.worktreeinclude`（gitignore 语法），匹配到的未跟踪文件复制进新树；单文件 >4 MiB 或超过 200 个时跳过并给 warning，不让建树失败。
  - `create()` 在写入 workspaces 行和运行 git 之前的校验失败标记为确定拒绝（`markRequestRejected`），界面可以直接改参数重试，不会卡在「结果未知」。不是 Git 仓库时给出明确报错。
- `sessions.ts`
  - 新增导出 `requiresExclusiveCheckoutLease()`：只有绑定 worktree，或项目设为 `exclusive` 时，写入轮次才拿整轮独占写锁。主目录默认按 `checkout_access:'read'` 放行。
  - 新钩子 `primaryWritePolicy`，在 `backend.ts` 接到 `workspaces.policyGet`。
  - 放锁的「Host 安静」只看是否有进行中的 Crossnode 写操作（`isCheckoutBusy`），**不再要求后台命令全部结束**。原来一轮里起的 dev server 会让锁一直 draining，连同一对话的下一轮都排不上。`launch()` 的 finally 和 sweeper 同步修改。
  - `sessions.get()` 新增 `checkout_peers`：同项目、同 checkout、已放行的其他写入轮次（含对话标题）。

### 5.2 前端
- 新建会话弹窗（`ui-conversation.tsx` 的 `NewConversationDialog`，`view-sessions-entry.tsx` 传 `projectId`）加「工作位置：当前目录 / 新工作树」，默认值取项目设置。选新工作树时走已有的 `conversations.create` + `work_location:{kind:'new_worktree'}`。
- 新组件 `sessions/CheckoutPeersNotice.tsx`：运行中的轮次如果同目录还有别的写入对话，显示软提示，提供「查看对方」和「在新工作树开对话」（同 Agent、同设置）。`ConversationDetail.tsx` 中把原来的新建会话逻辑抽成 `createSiblingConversation`。
- 「环境 → 工作区」顶部加两项项目设置；手动新建工作区时目录改为可选（自动放到 `.crossnode-worktrees`），默认建分支；去掉「自定义 filter 不支持」的过时文案。
- 已有对话不能中途换目录（native 会话按 cwd 恢复），所以「改到工作树」做成新开对话。

### 5.3 验证
- `tests/primary-parallel-worktree.test.ts`（新，4 个）+ `checkout-lease-queue-visibility`（4 个，sweeper 断言改为「后台命令不卡锁、进行中的写操作才卡」）+ `batch-b-checkout-isolation`（6 个，B4 改为 sparse 免授权、full 仍需授权）：14/14 通过。
- `npx tsc --noEmit`、`tsc -p tsconfig.workbench.json --noEmit`、改动文件 eslint 通过；已重新运行 `npm run contracts`。
- 相关子集（49 个测试文件，会话 / 调度 / 工作区 / 对话 / checkout）：369 个里 23 个失败。其中两个与本轮有关，已修复并重跑通过：
  - `session-fork-source`：`checkoutPeers` 碰到没有 `host` 的 live 条目时崩溃，已加防御。
  - `execution-scheduler-performance`：期望值缺上一轮 P0 加的 `blocked_by: null`，已补。
- 剩余失败经核对与本轮无关（没有修）：
  - `conversation-changes`（9 个）、`session-activity`：测试里手写的 `operations` 表比现在少两列（Batch B 加了 checkout 列）。
  - `session-compact-jobs`：假 Host 缺 `endSessionAuthority`。
  - `session-recovery`（3 个）、`workspace-recovery`（3 个）、`team-scheduler`（1 个）、`session-images`（提示词里缺 `extensions_list`）。
  - `sessions.test` 的合成 CLI 用例：只读会话已放行，卡在 `initializing_agent`；假 CLI 要等 stdin 关闭才输出结果，和现在的 runner 协议不匹配。`session-startup-progress` 的 boot 次数 3≠1 属于预热逻辑。
  - `agent-profile-api` 两个（在全量开头发现）：创建后立刻查询，会话还没进调度器；加 1.5 秒延迟的临时副本两个都通过。属于测试时序竞争。
- **没有验证**：全量 680 个测试文件没有跑完（太慢，跑了约 4 分钟后停掉）；没有重启工作台做真实界面验收；没有用真实 LFS 仓库测试建树。

### 5.4 已知取舍与后续
- 主目录并行后，两个 Agent 可能同时改同一文件，或者一个 Agent 跑 `git checkout` / `git stash` 打乱另一个。Crossnode 自己的 `changes_apply` 有 `expected_hash`；native 写工具依赖各 CLI 自己的「读后写」检查。想要旧行为可把项目设为「排队」。
- `unknown` 状态的 worktree 锁仍要手动确认释放（§3.4 未变）。
- 还没做：交付（提交 / 合并回主目录 / 归档时清理）的简化流程，即上一轮方案的第三步。

## 4. 关键代码位置速查

| 位置 | 内容 |
|---|---|
| `coordinator/src/execution-scheduler.ts` `evaluateBlock` / `pump` / `session` | 准入判断、公平轮转、排队状态 |
| `coordinator/src/sessions.ts` `launch()` | `isWriter` 判定、`scheduler.acquire` + `tryClaimCheckoutLease`、`finally` 里的 `completeRelease` |
| `coordinator/src/sessions.ts` `releaseSettledCheckoutLeases` / `startCheckoutLeaseSweeper` / `schedulingView` / `describeBlocker` | 本次新增 |
| `coordinator/src/checkout-leases.ts` | 写锁表、epoch、三项证明释放、`forceReleaseByOwnerReconcile` |
| `coordinator/src/backend-dispatch-project.ts` `workspaces.leases.*` | 列出和人工释放写锁的接口 |
| `p0-host/src/host.ts` `isCheckoutBusy` / `runningCommandsForCheckout` | Host 安静性判断 |
| `workbench/src/lib-connections.ts` | 等待原因文案、`queueWaitLabel` / `describeQueueBlocker` |
| `workbench/src/sessions/QueueBlockerNotice.tsx` | 排队提示与操作按钮 |
| `tests/checkout-lease-queue-visibility.test.ts` | 本次新增的测试 |
