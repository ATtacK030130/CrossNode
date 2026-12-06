# Crossnode 非 CNS 设计与可靠性排查报告

日期：2026-11-23  
范围：`packages/p0-host`、`packages/coordinator`、`packages/workbench/server.ts` 及相关测试  
排除范围：已在 `CNS_DESIGN_REVIEW_20261123.md` 记录、且正在由其他工作流处理的远端 CNS 五项问题

## 结论

本轮审查确认 6 个非 CNS 缺陷，分别涉及沙箱安全边界、永久删除清理、预览端点项目隔离、执行队列资源释放、团队任务取消状态和待处理状态汇总。

其中以下三项优先级最高：

1. `strict_offline` 或 `workspace_sandbox` 在 Linux/macOS 原生沙箱不可用时仍执行未隔离命令。
2. 预览环境的 SSE 事件端点没有执行 `rpcGuard`，可读取其他项目的会话或团队事件。
3. `trash.clear` 绕过普通永久删除的后处理，可能留下 sidecar、关联记录、终端、预览和 runtime。

其余三项会造成长期容量泄漏、错误的团队状态或错误的可靠性提示，也应一并修复。

本轮没有修改业务源码，只新增本报告。报告中的源码位置和复现结论均基于当前 `D:/PythonCode/Agent/work`。

## 发现总表

| 编号 | 优先级 | 模块 | 触发条件 | 实际结果 |
|---|---|---|---|---|
| N1 | P0 | P0 Host 沙箱 | Linux 缺少 bwrap，或 macOS 缺少 Seatbelt；请求 `strict_offline` / `workspace_sandbox` | 直接以原始 executable/argv 启动，网络和文件边界失效 |
| N2 | P1 | 预览 SSE | 已认证预览客户端请求其他项目的 `session-events`、`team-events` 或 `events` | `rpcGuard` 未运行，返回目标项目事件及 payload |
| N3 | P1 | 回收站永久清理 | 对包含 Called sidecar、side question、feedback、terminal、preview 或 runtime 的会话调用 `trash.clear` | 主会话被删除，但普通 `conversations.purge` 的资源清理链没有执行 |
| N4 | P1 | 执行调度 | 排队 ticket 的 `onWait` 回调抛异常 | Promise 被拒绝，但 ticket 之后仍会进入 active；release 不可达，容量永久泄漏 |
| N5 | P1 | 团队调度 | job 已请求取消，launch 返回 `rejected/CANCELLED` 且未创建 session | job 被写成 `failed`，团队被标记 attention |
| N6 | P1 | pending summary | 存在 `unknown` 或 `partial` operation | `pending.summary.reconciliation` 永远返回 0；当前回归测试失败 |

## N1：原生沙箱不可用时仍执行 `strict_offline`

### 证据

相关代码：

- [`packages/p0-host/src/sandbox.ts:349`](../packages/p0-host/src/sandbox.ts:349)
- [`packages/p0-host/src/sandbox.ts:394`](../packages/p0-host/src/sandbox.ts:394)
- [`packages/p0-host/src/sandbox.ts:417`](../packages/p0-host/src/sandbox.ts:417)
- [`packages/p0-host/src/commands.ts:180`](../packages/p0-host/src/commands.ts:180)
- [`packages/p0-host/src/commands.ts:197`](../packages/p0-host/src/commands.ts:197)

Linux 的 `strict_offline` 只在 `bwrap` 可用时加入 `--unshare-net`。macOS 的文件和网络限制只在 Seatbelt 可用时生效。两者缺失时，`preparePosixSandbox()` 的 fallback 返回：

- 原始 `executable`
- 原始 `args`
- 原始 `baseEnv`
- `native_sandbox: false`
- `sandbox_backend: 'posix-process-group'`

随后 `Commands.start()` 没有根据模式或 receipt 拒绝执行，而是继续 `spawn()` 该原始命令。`SandboxPolicy` 中虽然有 `allowDegradedFallback?: boolean`，但当前没有实际调用方使用该字段。

### 失败结果

已用隔离能力对象验证：

```json
{
  "native_sandbox": false,
  "backend": "posix-process-group",
  "mode": "strict_offline",
  "executes_original": true,
  "degraded_reason": "fixture unavailable"
}
```

因此：

- `strict_offline` 可能访问网络，尽管调用者明确选择了离线模式。
- `workspace_sandbox` 可能失去 OS 级写边界。
- receipt 虽然诚实报告降级，但报告发生在命令已经执行之后，不能恢复安全边界。

### 修复建议

1. `strict_offline` 在 Linux/macOS 缺少对应原生能力时直接拒绝启动，并返回明确的能力错误。
2. `workspace_sandbox` 也应根据产品契约选择硬失败，或要求调用者显式允许降级；不能把普通进程组当作等价沙箱。
3. `host_contained` 可以继续使用当前普通进程组语义，因为它本来就不承诺文件或网络隔离。
4. 如果保留 `allowDegradedFallback`，应让它成为真实、受授权边界控制的显式选项；默认不能替安全模式自动降级。

不应通过把 `native_sandbox` 改成 `true` 或隐藏 `sandbox_degraded_reason` 来修复。那会使 receipt 与实际隔离状态不一致。

### 验收标准

- Linux 无 bwrap 时启动 `strict_offline` 失败，目标命令没有被 spawn。
- macOS 无 Seatbelt 时启动 `strict_offline` 失败。
- 无原生能力时 `workspace_sandbox` 的行为符合明确的显式降级契约，且 receipt、错误码和 UI 提示一致。
- bwrap/AppContainer/Seatbelt 可用时，已有成功路径继续通过。

## N2：预览 SSE 端点绕过 `rpcGuard`

### 证据

相关代码：

- [`packages/coordinator/src/frontend-preview.ts:238`](../packages/coordinator/src/frontend-preview.ts:238)
- [`packages/coordinator/src/frontend-preview.ts:241`](../packages/coordinator/src/frontend-preview.ts:241)
- [`packages/workbench/server.ts:378`](../packages/workbench/server.ts:378)
- [`packages/workbench/server.ts:394`](../packages/workbench/server.ts:394)
- [`packages/workbench/server.ts:428`](../packages/workbench/server.ts:428)
- [`packages/workbench/server.ts:576`](../packages/workbench/server.ts:576)

`FrontendPreview` 创建 `WorkbenchServer` 时传入了只允许 acceptance fixture 项目的 `previewRpcGuard`。RPC POST、图片、附件、浏览器流等路径会显式调用该 guard，但 SSE 分支只做了：

- 解析目标 ID；
- `sessions.get(target)` 或 `teamStore.get(target)` 检查对象存在；
- 直接调用 `sessions.events()`、`teamStore.events()` 或 `host.store.localEvents()`。

`X-Crossnode-Control: 1` 只证明请求来自已认证的同源控制客户端，不能证明目标 ID 属于预览 fixture。`/api/v1/session-events`、`/api/v1/team-events` 和 `/api/v1/events` 因而缺少项目范围检查。

### 失败结果

在同一个 coordinator 数据库中准备另一个项目的有效 session 或 team 后，预览客户端请求：

```text
/api/v1/session-events?session_id=<other-project-session>&after=0
/api/v1/team-events?team_id=<other-project-team>&after=0
/api/v1/events?project_id=<other-project>&after=0
```

当前实现会建立 `200 text/event-stream`，并返回目标事件及其 payload；预期应在建立流前返回 `SCOPE_DENIED`。

### 修复建议

- 在创建流前对每个事件路由建立统一的目标范围解析。
- `project_id` 事件直接对 guard 使用 `events.list` 或等价的受保护方法。
- `session_id` 和 `team_id` 先解析其归属项目，再验证该项目等于 preview fixture；不能只验证对象存在。
- 让 SSE、RPC、WebSocket/浏览器流复用同一套 scope helper，避免每种传输方式各自实现一套授权。

### 验收标准

- fixture 项目的事件流继续可读。
- 其他项目的 project/session/team 事件流在写入任何 SSE header 前被拒绝。
- 不存在的目标继续返回原有 `NOT_FOUND` 语义，但不能通过错误顺序绕过范围检查。
- 新测试必须经过真实 `WorkbenchServer` HTTP 路由，并带上 preview guard；只测 guard 函数本身不够。

## N3：`trash.clear` 绕过永久删除后处理

### 证据

相关代码：

- [`packages/coordinator/src/trash.ts:121`](../packages/coordinator/src/trash.ts:121)
- [`packages/coordinator/src/trash.ts:138`](../packages/coordinator/src/trash.ts:138)
- [`packages/coordinator/src/backend-dispatch.ts:649`](../packages/coordinator/src/backend-dispatch.ts:649)
- [`packages/coordinator/src/backend-dispatch.ts:683`](../packages/coordinator/src/backend-dispatch.ts:683)
- [`packages/coordinator/src/backend-dispatch.ts:694`](../packages/coordinator/src/backend-dispatch.ts:694)
- [`packages/coordinator/src/backend-dispatch.ts:695`](../packages/coordinator/src/backend-dispatch.ts:695)
- [`packages/coordinator/src/conversation-calls.ts:1070`](../packages/coordinator/src/conversation-calls.ts:1070)
- [`packages/coordinator/src/conversation-side-questions.ts:671`](../packages/coordinator/src/conversation-side-questions.ts:671)

普通 `conversations.purge` RPC 在删除主会话后还会：

- 关闭 conversation runtime；
- 调用 `conversationCalls.onHostPurged()`，清理 Called sidecar、runs 和 seats；
- 调用 `conversationSideQuestions.onHostPurged()`，清理 side-question sidecar 和关联记录；
- 清理 conversation feedback；
- 关闭 terminal 和 terminal preview。

`trash.clear` 则直接调用 `Trash.clear()` 内的 `conversations.purge()` / `teamConversations.purge()`，而不是进入包含这些后处理的 backend dispatch 分支。`backend-dispatch.ts:649-656` 只做项目检查、批量清理和事件记录。

### 失败结果

当已删除会话包含 Called collaborator、side question、feedback、terminal、preview 或 live runtime 时：

- 主会话和 purge tombstone 被删除；
- `conversation_call_runs`、`conversation_call_seats` 或 side-question 关联记录可能残留；
- sidecar 因 `sidecar_of IS NULL` 被回收站查询排除，形成隐藏孤儿会话；
- runtime、terminal 或 preview 可能继续存在。

内存回收站测试已经通过，但它只验证计数、忙碌项和剩余数量，没有覆盖这些资源后处理。

### 修复建议

将“永久删除一个会话”的完整后处理收敛到唯一的 coordinator service/finalizer：

1. 先取得主会话所属项目和 revision；
2. 执行主记录 purge；
3. 统一执行 runtime、sidecar、关联表、feedback、terminal 和 preview 清理；
4. 每一项保持幂等，并允许重复清理已不存在的资源；
5. 批量回收站路径只调用这个 finalizer，不自行绕过 backend 语义。

如果部分清理必须异步，至少要把清理任务写入可恢复的 durable 状态，并让结果明确区分“主记录已删除”和“关联资源清理完成”。

### 验收标准

- 普通 `conversations.purge` 和 `trash.clear` 对同一种会话产生相同的资源终态。
- 侧车会话、call runs/seats、side questions、feedback、terminal、preview 和 runtime 均无孤儿。
- 中途单项清理失败后可安全重试，不会重复执行用户副作用。
- 新测试通过真实 RPC 先 delete，再 clear，并逐项查询关联表和运行资源。

## N4：执行调度等待回调抛错会泄漏 active ticket

### 证据

相关代码：

- [`packages/coordinator/src/execution-scheduler.ts:115`](../packages/coordinator/src/execution-scheduler.ts:115)
- [`packages/coordinator/src/execution-scheduler.ts:127`](../packages/coordinator/src/execution-scheduler.ts:127)
- [`packages/coordinator/src/execution-scheduler.ts:135`](../packages/coordinator/src/execution-scheduler.ts:135)
- [`packages/coordinator/src/execution-scheduler.ts:151`](../packages/coordinator/src/execution-scheduler.ts:151)
- [`packages/coordinator/src/execution-scheduler.ts:170`](../packages/coordinator/src/execution-scheduler.ts:170)
- [`packages/coordinator/src/execution-scheduler.ts:174`](../packages/coordinator/src/execution-scheduler.ts:174)
- [`packages/coordinator/src/sessions.ts:2054`](../packages/coordinator/src/sessions.ts:2054)
- [`packages/coordinator/src/sessions.ts:2067`](../packages/coordinator/src/sessions.ts:2067)

`acquire()` 将 ticket 放入 `waiting`，注册 abort listener，然后调用可选的 `onWait`。当 `onWait` 抛异常时，Promise executor 会使返回 Promise rejected，但当前代码没有：

- 从 `waiting` 移除 ticket；
- 移除 abort listener；
- 标记该 ticket 不再可被后续 admission。

旧 active ticket 释放后，`pump()` 仍会把该 ticket 放入 `active`。由于调用方已经收到了 rejected Promise，不会拿到 release 函数，active 条目永久占用容量。

当前直接调用者的 `onWait` 会调用 `startup()` 和 `event()`；事件 listener 没有统一吞掉异常，所以这是可达的异常路径，不是只存在于测试 API 的人为输入。

### 失败结果

隔离复现状态：

```text
before release: { queued: ["leaked"], active: ["held"] }
after release:  { queued: [], active: ["leaked"] }
waiting Promise: rejected
```

后续会话可能因容量不足长期停留在队列中。

### 修复建议

在调用 `onWait` 时使用明确的清理路径：

- 回调抛错时立即从 `waiting` 删除 ticket；
- 移除 abort listener；
- 保持 Promise rejected；
- 如需保留诊断，记录一次调度器事件，不要让 ticket 继续 admission。

也可以把等待通知设计成不会影响 admission 状态的 best-effort 通知，但仍必须在异常时清理 ticket。

### 验收标准

- `onWait` 抛异常后，ticket 不出现在 `queued` 或 `active`。
- 旧 ticket 释放后不会再次 admission 该 ticket。
- abort、queue full、scheduler close 和普通成功路径继续通过。
- 新测试需验证容量可被后续 ticket 重新使用。

## N5：取消竞态下 `rejected/CANCELLED` 被记为 failed

### 证据

相关代码：

- [`packages/coordinator/src/team-scheduler.ts:371`](../packages/coordinator/src/team-scheduler.ts:371)
- [`packages/coordinator/src/team-scheduler.ts:376`](../packages/coordinator/src/team-scheduler.ts:376)
- [`packages/coordinator/src/team-scheduler.ts:387`](../packages/coordinator/src/team-scheduler.ts:387)
- [`packages/coordinator/src/team-scheduler.ts:393`](../packages/coordinator/src/team-scheduler.ts:393)
- [`packages/coordinator/src/team-service.ts:488`](../packages/coordinator/src/team-service.ts:488)
- [`packages/coordinator/src/team-service.ts:686`](../packages/coordinator/src/team-service.ts:686)
- [`packages/coordinator/src/team-service.ts:775`](../packages/coordinator/src/team-service.ts:775)

`TeamScheduler` 已经处理了 claim 后、launch 前发现 `cancel_requested` 的路径，会写成 `cancelled`。但如果取消发生在异步 launch 内，launch 捕获 `CANCELLED` 并返回：

```text
{ kind: 'rejected', error.code: 'CANCELLED', model_started: false }
```

外层对所有 `rejected` 统一执行：

```text
finishJob(job.id, 'failed', ...)
needsAttention(team.id, 'LAUNCH_REJECTED:CANCELLED')
```

### 失败结果

任务已经由 owner 请求取消，且模型没有启动，却被展示为失败；团队可能被置为 attention。`teams.cancel_job` 会因此产生“取消后失败”的错误状态，`teams.cancel/stop` 也可能留下已取消团队中的失败任务。

隔离复现已得到：

```json
{
  "status": "failed",
  "cancel_requested": true,
  "result": {
    "error": { "code": "CANCELLED" },
    "model_started": false
  }
}
```

### 修复建议

在处理 `rejected` 时区分取消类拒绝和真正的 launch 失败：

- 当 `error.code === 'CANCELLED'`，或当前 job/team 已确认 `cancel_requested` / cancelled，写入 `cancelled`；
- 保留 `model_started: false` 及取消原因；
- 不为预期取消调用 `needsAttention`；
- 对 `CANCELLED` 但无法确认 owner 取消状态的情况，保留可诊断的状态错误，不能静默当作正常失败。

### 验收标准

- cancel 与 launch 同时发生、且没有 session 被创建时，job 最终为 `cancelled`。
- 团队不会因为预期取消进入 attention。
- 真正的配置拒绝、权限拒绝和启动失败仍为 `failed` 并保留 attention 语义。
- 已启动模型后的取消路径继续保持现有行为。

## N6：`pending.summary.reconciliation` 被硬编码为 0

### 证据

相关代码：

- [`packages/coordinator/src/backend.ts:1809`](../packages/coordinator/src/backend.ts:1809)
- [`packages/coordinator/src/backend.ts:1829`](../packages/coordinator/src/backend.ts:1829)
- [`packages/coordinator/src/backend.ts:1840`](../packages/coordinator/src/backend.ts:1840)
- [`packages/p0-host/src/store.ts:296`](../packages/p0-host/src/store.ts:296)
- [`packages/p0-host/src/store.ts:299`](../packages/p0-host/src/store.ts:299)
- [`tests/archive-trash-rpc.test.ts:102`](../tests/archive-trash-rpc.test.ts:102)
- [`tests/archive-trash-rpc.test.ts:104`](../tests/archive-trash-rpc.test.ts:104)

`Backend.pendingSummary()` 已经读取每个项目的 operations 数据库，但在构造项目结果时直接写入：

```text
reconciliation: 0
```

这与 `Store.reconcile()` 只接受 `unknown` / `partial` operation 的契约不一致。`Store.blockingMutations()` 返回空数组是有意的：历史 unknown/partial 不阻塞新 mutation；这不等于 summary 可以把它们报告为零。

### 失败结果

当前回归测试：

```text
archived conversations reject approval execution and native resume while keeping reconciliation evidence visible
actual: 0
expected: 1
```

触发序列是：

1. 创建一个 operation；
2. 将其完成为 `unknown`；
3. 调用 `pending.summary`；
4. 返回 `reconciliation: 0`，但契约预期为 `1`。

### 修复建议

在同一个只读事务中统计需要 reconciliation 的历史 operation，例如：

```sql
SELECT COUNT(*) AS n
FROM operations
WHERE status IN ('unknown', 'partial')
```

如果未来需要按项目或会话隐藏统计，应把过滤规则明确写入数据模型和测试；当前测试表明 archived conversation 关联的 unknown 仍应保留在 reconciliation 汇总中。

不要复用 `blockingMutations()` 作为计数来源，因为该方法明确表示历史 unknown/partial 不再阻塞新操作。

### 验收标准

- 一个 unknown 或 partial operation 使 summary 的 reconciliation 增加 1。
- 同一 operation 不被重复计数。
- archived/deleted conversation 的历史 reconciliation evidence 仍可见。
- 关闭项目或数据库不可读时继续返回 `STATE_UNAVAILABLE`，不能把不可读误报为空。
- `tests/archive-trash-rpc.test.ts` 中当前失败断言恢复通过。

## 验证记录

### 已通过

- CNS 定向测试：80/80 通过。
- 回收站内存 API 测试：6/6 通过；该套测试未覆盖 N3 的资源后处理。
- 非 CNS 聚焦测试中的客户端可靠性、事件流、沙箱成功路径和任务相关多数用例通过。
- N4、N5 的隔离复现分别确认了 active ticket 泄漏和取消任务落为 failed。
- N2 的隔离 HTTP 路径确认了带 preview guard 的 `WorkbenchServer` 仍会让跨项目事件流建立。

### 当前失败

聚焦测试命令：

```text
node --test --test-concurrency=1 --test-reporter=spec tests/os-sandbox.test.ts tests/client-reliability.test.ts tests/archive-trash-rpc.test.ts tests/tasks.test.ts
```

结果：10 项通过，1 项失败。

失败为 N6：

```text
tests/archive-trash-rpc.test.ts:77
archived conversations reject approval execution and native resume while keeping reconciliation evidence visible
actual: 0
expected: 1
```

调度审查相关测试为 40/41；唯一失败是现有 `TEAM_UNRESOLVED` 断言，与 N4/N5 隔离复现无关。该失败应在修复前另行确认测试基线和预期状态，不应把它当作 N4/N5 已修复的证据。

## 未列为确认缺陷的项目

本轮还检查了以下区域，但没有足够证据列为同等级缺陷：

- client SDK 的 HTTP 错误、未知结果和 SSE epoch/reset 处理；
- workbench 的 BroadcastChannel、Web Locks、队列溢出和 cursor 推进；
- external file read 的 TOCTOU 讨论；
- node command 的 executable/PATH、cwd 和 Windows 脚本限制；
- approvals.decide 的项目 Host 选择与 operation_id 隔离；
- `ownerToolMutation()` 的 operation idempotency ledger；
- durable runtime journal 的 owner、lease、seq/offset 和 claim 逻辑。

这些点可以在后续有新失败证据时再扩展，不应在当前报告中当作已确认漏洞。

## 推荐修复顺序

1. N1：先关闭安全模式在无原生能力时的错误降级。
2. N2：修复预览 SSE 的项目范围检查。
3. N3：统一 purge finalizer，补齐回收站资源清理。
4. N6：修复 pending summary，并恢复当前回归测试。
5. N4：修复调度 ticket 的异常清理。
6. N5：修复取消竞态的状态映射和 attention 记录。

每项修复都应先添加能触发真实失败路径的回归测试，再修改对应实现；完成后运行 `npm run check` 和受影响测试。
