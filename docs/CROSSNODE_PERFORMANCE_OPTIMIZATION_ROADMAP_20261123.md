# Crossnode 性能优化与内部重构路线图

日期：2026-11-23（2026-11-23 经源码复核修订）  
依据：

- [T3 与 Crossnode 源码级对比](T3_VS_CROSSNODE_SOURCE_COMPARISON_20261123.md)
- [Crossnode 本地与 CNS 性能评估](CROSSNODE_PERFORMANCE_REVIEW_20261123.md)
- [项目设计书](../PROJECT_DESIGN.md)
- [Cloud control service](CLOUD_CONTROL_SERVICE.md)
- [Connection service](CONNECTION_SERVICE.md)

## 1. 结论

### 1.1 不建议更换整体技术栈

当前证据不支持把 Crossnode 从 TypeScript/Node、SQLite、SSH、固定 framing、CNS 和本地 Host 迁移到另一套整体技术栈。

当前性能成本主要来自以下因素。

- 跨机器工具调用的网络往返次数。
- durable event 每事件同步刷盘。
- journal、observer、control service、Coordinator 和 Workbench 之间的重复编码与解析。
- SQLite reconciliation 和 Owner snapshot 的重复查询。
- bundle preparation 的重复读取和 hash。
- workspace search、files list、普通文件读取的重复 metadata 检查。
- 多连接恢复串行等待。
- idle runtime 退休和容量裁剪阻塞新启动。
- 大工具结果重复加载、复制和 hash。

这些问题主要属于数据路径、持久化边界、查询组织和资源调度。它们没有证明 JavaScript/TypeScript 本身是主要瓶颈。

T3 自身也使用 TypeScript 和 Effect 组织 server、provider、client runtime、desktop、mobile 和 relay。T3 的可借鉴点是事件投影、连接监督器、Provider capability、快照加游标和多客户端状态组织，不是更换语言。

### 1.2 需要一次内部架构级性能重构

“无需更换技术栈”不等于“只改几个函数”。Crossnode 需要对四条内部主链路做克制、有边界的结构性重构。

1. `DurableEventPipeline`，先在 `DurableRuntimeJournal` 内实现可重建事件的有限 group commit（保持 worker/observer 跨进程隔离与 JSONL 协议不变），再按基线逐步收敛 seq/offset、背压与事件 fan-out。
2. `ProjectionStore` 与 `ThreadShell`，统一 Coordinator、P0 Host、Agent Host 和 Workbench 的读模型，消除 N+1 和重复组装，并配合 Workbench 前端流式渲染节流。
3. 现有批量工具数据路径就地增强：Crossnode 已具备多文件 `files_read(paths[])`（最多 10 文件）与 `changes_preview`/`changes_apply(files[])`（最多 30 文件），重点是补齐 `files_read` 内部有界并发、每文件独立 `range`/`expected_hash`/`not_modified` 与部分结果返回、`files_search` cursor、轻量 `files_stat` 及 MCP Bridge 并行 in-flight，而非新增重复的 `batch_*` 工具别名。
4. 聚焦式资源协调（`BundleSnapshot` + retirement 退避轮询与 trim/start 共享 reservation + connection generation），按痛点分拆演进，避免过早将 9 类不同生命周期对象塞入单一巨型调度器。

这四部分属于内部责任边界重构。它们不改变用户已经确认的产品设计，也不改变本地授权和恢复语义。

### 1.3 保留的核心保证

性能改造必须保留以下能力。

- 本地 Host 是文件、命令和 Git 操作的最终授权者。
- project、workspace、node、session、grant 和 execution node 的绑定。
- expected hash/version 和 TOCTOU 所需的身份检查。
- operation ledger、reconciliation 和审计证据。
- `not_sent`、`unknown`、`rejected`、`partial` 的结果区分。
- durable runtime 的 lease、owner、seq、offset、cursor 和 process identity。
- runtime lane 保序、同目录互斥和 stage/commit 原子发布。
- bundle 完整性 hash、execution user、root binding 和远端最终验证。
- 连接服务的 host、SSH、tunnel、MCP、grant 五层状态。
- 取消传播、断线恢复和未知副作用不自动重放。

## 2. 目标架构

当前 Crossnode 的链路大致如下。

```text
Agent / Provider
      │
      ▼
Agent Host runtime
      │  journal + observer + control response
      ▼
CNS / SSH / reverse tunnel
      │
      ▼
Coordinator runtime and session state
      │  repeated query and event projection
      ▼
Workbench SSE / UI bootstrap / client refresh
```

目标结构如下。

```text
Agent / Provider
      │
      ▼
DurableEventPipeline
  ├── critical durable frames
  ├── rebuildable event frames
  ├── bounded append queue
  ├── seq/offset/cursor
  ├── control response priority
  └── observer fan-out
      │
      ├── fixed CNS control channel
      └── bounded runtime event channel
      │
      ▼
Coordinator EventStore
      │
      ▼
ProjectionStore
  ├── ThreadShell
  ├── Session / Turn / Task view
  ├── Operation / Approval view
  ├── Runtime / Node view
  └── Evidence / Reconciliation view
      │
      ├── snapshot + cursor
      ├── Workbench SSE
      └── second-client read-only observer
```

工具数据路径优先就地增强现有多文件接口并补齐轻量元数据/分页能力，同时保证 MCP Bridge 支持并行 in-flight 请求。

```text
Remote Agent
      │
      ├── files_read(paths[], per-item range / expected_hash / partial outcomes)
      ├── files_stat(paths[])
      ├── files_search(workspace, query, limit, cursor)
      └── changes_preview / changes_apply(files[], expected_hash preflight)
      │
      ▼
P0 Host verified batch executor (bounded internal concurrency)
      │
      ├── per-item scope check
      ├── per-item version check
      ├── per-item audit record
      └── per-item unknown outcome
      │
      ▼
One request or parallel in-flight calls, minimal round trips
```

控制数据和事件数据先在调度层分离。只有基准确认共享 socket 产生用户可见的队头阻塞后，才物理拆分 control channel 和 data channel。

## 3. 优先级总表

| 优先级 | 优化项 | 类型 | 主要收益 | 主要风险 |
|---|---|---|---|---|
| P0 | 轻量分段计时与基线（先 1 本地 + 1 远端，再扩矩阵） | 基准基础 | 快速获得真实基线数字，避免阻塞第一批高确定性热路径修复 | 避免过早陷入全排列测试框架建设 |
| P0 | 修复 scheduler ticket 泄漏、trash.clear 清理和 pending summary | 可靠性前置 | 防止长期运行容量下降、孤儿资源和假性状态 | 需要保持错误传播和幂等清理语义 |
| P1 | 大结果按区间/分块读取 | 局部重构 | 降低大工具结果首块延迟、SQLite I/O、重复 SHA 与 RSS | 兼容旧 inline 数据 |
| P1 | workspace search/list/read 并发化与验证上下文复用 | 局部重构 | 降低大项目首结果和小文件操作 P95 | 不能削弱路径和身份校验 |
| P1 | Owner snapshot/reconciliation 批量查询 | 局部重构 | 将单次 snapshot 从 200+ 次 reconciliation 查询降至 1 次 JOIN | 需要保持旧状态兼容 |
| P1 | Connection service 有界并行恢复 + daemon IPC 解耦 | 局部重构 | 降低多连接冷启动等待，慢/坏连接不阻塞其他连接 | 必须保持每连接 serialize 与关闭安全 |
| P1 | `Buffer[]` 输出收集（`commands.ts`、`git.ts`、`windows-executor.ts`） | 局部重构 | 降低命令与 Git 输出重复拷贝和 GC | 截断语义需要保持 |
| P2 | `DurableRuntimeJournal` 最小可行 group commit | 内部结构重构 | 保持跨进程 JSONL 协议不变，先吃掉 80% fsync 成本 | critical 与 promptAnchor 必须先落盘 |
| P2 | 现有批量工具就地增强（`files_read`、`files_search`、`files_stat` + Bridge 并发） | 协议增强 | 减少跨地域 RTT 与串行阻塞，避免新增重复工具名稀释模型选择 | 批量部分成功与 not_modified 语义 |
| P2 | `BundleSnapshot` | 内部结构重构 | 减少 bundle 重复读取和 hash | snapshot 失效和文件变化处理 |
| P2 | 轻量 `ThreadShell` + Workbench 流式节流 | 读模型与前端 | 尽早改善用户体感：消除列表冗余查询与高频重绘 | 新旧路径并行验证 |
| P2 | 聚焦式资源协调（retirement 退避/reservation + connection generation） | 局部调度重构 | 降低 runtime retirement 与容量裁剪竞态，避免巨型调度器 | 资源引用保护与 generation 隔离 |
| P2 | 完整 `ProjectionStore` 与 `Snapshot + cursor` 统一 | 主要内部重构 | 消除多客户端拼接、断线全量回放和状态漂移 | 投影一致性和迁移复杂度 |
| P2 | 事件与 control response 调度隔离 | 协议内部重构 | 避免慢消费者拖慢控制响应 | 只有压测证明需要时才实施 |
| P3 | Rust/native data path | 条件性局部替换 | 仅在 Node CPU/GC 证明确实成为瓶颈时使用 | 维护两套实现、跨平台复杂度和迁移风险 |

## 4. P0 基准和性能证据

### 4.1 先统一 trace

现有 `onControlTiming`、CNS timing、connection diagnostics、session timing 和 Workbench event timing 已经提供基础，不需要先引入第三方 telemetry。

统一字段建议为：

```text
trace_id
request_id
task_id
session_id
operation_id
node_id
runtime_id
platform
transport
method
phase
queue_ms
server_ms
local_io_ms
ssh_rtt_ms
bytes_in
bytes_out
reused
shared
outcome
first_output_ms
response_completed_ms
cleanup_ms
```

不得记录 prompt、文件内容、token、密码或完整环境变量。

### 4.2 渐进式测试矩阵

第一阶段不要求先搭完所有排列组合再动工：先固定 **1 条本机基线 + 1 条真实远端链路** 的分段计时（冷启动、首字、单次工具 RTT、snapshot、journal append/fsync），即可启动 Wave 1。随着 Wave 2/3 推进再逐步补齐下列完整回归矩阵：

| 维度 | 场景 |
|---|---|
| 平台 | Windows、Linux、macOS |
| 网络 | 本机 IPC、局域网 SSH、跨地域 SSH、CNS daemon |
| 状态 | cold、warm、reconnect、long-running |
| 会话 | 1、4、16 |
| 客户端 | 单客户端、第二客户端、慢消费者 |
| runtime | 单 runtime、多 runtime、capacity trim |
| 文件系统 | 本地 SSD、NFS/overlayfs、OneDrive/iCloud 独立标记 |
| 事件 | 256B、4KiB、64KiB、大 frame |
| 工具结果 | 1MiB、10MiB、50MiB |
| workspace | 20,000 文件、500MiB、依赖目录排除 |
| 连接 | 1、4、16 条连接，远端慢 0.5/5/20 秒 |

### 4.3 必测操作

```text
启动项目
→ 首次发送
→ 首段输出
→ 连续第二轮
→ 读取 1/10/100 个文件
→ search limit=10/100/1000
→ 5/10 个文件修改
→ 命令高频输出
→ 1,000/10,000 事件回放
→ 断网 10 秒
→ 恢复
→ cancel
→ close
```

### 4.4 验收目标

沿用项目设计书中的初始目标。

- 桌面冷启动到可操作 P95 不超过 5 秒。
- 不超过 64KiB 的本地小文件读取服务开销 P95 不超过 100ms。
- 10 文件、1MiB 小批修改 P95 不超过 500ms。
- 1,000 条事件首屏不超过 2 秒。
- 输出到 UI 的更新 P95 不超过 300ms。
- 常规断线识别不超过 15 秒。
- 重连恢复不超过 10 秒，待同步事件不超过 10,000 条时仍保持可用。
- UI、Host 和 bridge 基础 RSS 目标不超过 400MiB。
- 本地取消在 5 秒内进入明确状态。

新增的内部指标包括：

- 每个 durable event 的 `fdatasync` 次数。
- 每次事件从 journal 到 UI 的 parse/stringify 次数。
- SQLite statement 数和读取字节数。
- bundle 文件读取次数、hash 次数和远端验证次数。
- 普通 control RPC 在持续事件流下的 P95。
- runtime retirement 的 owner RPC 次数和等待时长。
- 每个连接恢复的 service-ready、connection-ready 和 overall-ready 时间。
- 每个批量工具请求减少的网络往返次数。

## 5. P0 可靠性前置

某些非 CNS 缺陷会让长期性能基准失真，必须在性能重构前处理。

### 5.1 execution scheduler ticket 泄漏

当等待 ticket 的 `onWait` 抛错时，ticket 当前可能从 rejected Promise 继续进入 active，导致容量永久被占用。

位置：

- `packages/coordinator/src/execution-scheduler.ts`
- [非 CNS 设计排查报告](NON_CNS_DESIGN_REVIEW_20261123.md)

处理要求：

- 回调失败时从 waiting 移除 ticket。
- 移除 abort listener。
- ticket 不得再次进入 active。
- 后续 ticket 能重新取得容量。

这是性能前置，因为长期运行的 scheduler 泄漏会表现为吞吐下降和任务排队增加。

### 5.2 trash clear 的资源清理

`trash.clear` 绕过普通 purge 的后处理时，sidecar、terminal、preview、runtime 和关联记录可能残留。它会让长期运行的数据库、进程和文件资源持续增长。

处理要求：

- 统一调用永久删除 finalizer。
- 每类资源清理必须幂等。
- 异步清理必须有 durable 状态和可恢复重试。
- 主记录删除和资源清理完成分开记录。

### 5.3 pending summary reconciliation

`pending.summary` 不能把 `reconciliation` 固定为 0。错误的状态汇总会让基准和现场诊断无法区分“没有未决操作”和“查询漏报”。

处理要求：

- 使用批量 reconciliation 查询。
- 保留 `unknown`、`partial` 和 `reconciliation required`。
- 将汇总查询纳入 ThreadShell 和 Owner snapshot 的统一 projection。

### 5.4 与性能无关但必须独立处理的缺陷

preview SSE scope、团队取消状态和原生沙箱降级仍属于独立正确性或安全工作。它们不能被性能重构覆盖，也不能因为本轮以性能为目标而标记为已解决。

## 6. P1 局部热路径优化

这些项目可以先做，收益明确，改动范围可控，不需要先完成主要架构重构。

### 6.1 大工具结果改为按区间读取

当前问题位于 `packages/p0-host/src/durable-tool-receipts.ts`。

现状：

- `completed()` 读取完整 `response_json`。
- 每次复制完整 Buffer。
- 每次重新计算完整 SHA-256。
- `readChunk()` 再从完整结果切当前范围。

目标结构：

```text
receipt metadata
├── response_size
├── response_sha256
├── encoding
├── storage_kind
└── blob reference

readChunk(offset, length)
└── direct range read
```

实现要求：

- 新结果保存 size 和整体 digest。
- 大结果放入独立 BLOB 或可按 offset 读取的文件。
- `readChunk()` 只读取目标区间。
- 小结果可以保留 SQLite inline 存储。
- 旧 inline 数据提供兼容读取路径。
- 整体 digest 仍由完成阶段计算，不能用分块 digest 替代完整结果证明。

验收：1MiB、10MiB、50MiB 结果，比较首块延迟、全量读取、SQLite bytes、SHA 次数、RSS 和 P99。

### 6.2 Search 改成有界 producer/consumer

当前问题位于 `packages/p0-host/src/files.ts` 的 `runSearch()`。

现状：

1. 递归完整枚举 candidates。
2. 遍历结束后才启动最多 16 个扫描 worker。
3. 每个候选还可能再次执行 lstat。
4. limit 很小时仍然等待完整枚举。

目标结构：

```text
bounded directory producer
        │
        ▼
verified candidate queue
        │
        ▼
bounded content workers
        │
        ▼
ordered result buffer + safe early stop
```

实现要求：

- 队列必须有上限。
- 目录遍历和内容读取重叠执行。
- limit 达到后只在不破坏路径排序和安全检查时早停。
- 保留 ignore、敏感路径、symlink、hardlink 和 root identity 检查。
- 对需要稳定排序的请求使用有界序号缓冲，不能无界保存全部结果。
- 取消时同时停止遍历和 worker。

验收：20,000 文件、500MiB、冷缓存和热缓存，limit=10/100/1000，比较首个结果和完整结果 P95。

### 6.3 复用文件验证上下文

当前 `readBytes()` 反复执行 resolve、root identity、逐级 lstat、realpath、open、handle stat 和最终检查。

目标是让解析阶段返回不可变的验证上下文。

```text
VerifiedPathContext
├── canonical path
├── root identity
├── parent identity
├── link checks
├── initial stat
└── permission decision
```

读取过程仍保留打开前后必须的身份验证，但不重复执行可以复用的检查。安全校验不能因为性能删除。

### 6.4 files list 的有界 metadata 并发

`readdir(withFileTypes)` 已提供一部分类型信息。需要对仍然必要的 nlink、identity 和 link checks 使用有界并发，并在分页达到安全条件后早停。

不得把所有 lstat 改成无检查，也不得用无界 `Promise.all`。

### 6.5 commands、git 与 windows-executor 输出使用 `Buffer[]`

当前 `packages/p0-host/src/commands.ts`（第 152–153 行）和 `packages/p0-host/src/git.ts`（第 43、46 行）对每个 chunk 使用 `Buffer.concat`；`packages/p0-host/src/windows-executor.ts`（第 50 行）在 `pending` 为空时也会不必要地拷贝。

目标：

- `commands.ts` 与 `git.ts` 使用 `Buffer[]` 保存 chunks，用累计字节数控制上限，达到上限后停止追加并保留 `truncated`，仅在实时读取或结束时合并（并在实时读取后就地压缩，避免重复拼接）。
- `windows-executor.ts` 在 `pending.length === 0` 时直接复用当前 `chunk`，避免常见路径的额外拷贝。
- stdout 和 stderr 分别维护上限和诊断。

### 6.6 Owner snapshot 和 reconciliation 批量查询

当前 `localList()`、`snapshot()` 和 `summary()` 存在重复 reconciliation 查询。

目标：

- 使用一次 `LEFT JOIN` 或一次批量查询取得 operation summary。
- 以 operation ID 建立内存 map。
- snapshot、pending summary、event summary 共享一次读取结果。
- 读取失败时保留明确 error，不把缺失当成 0。

这项优化同时解决 UI 刷新延迟、数据库 statement 数和状态误报。

### 6.7 Connection service 有界并行恢复

当前 `ConnectionManager.recover()` 按 catalogue 顺序逐个 `await start()`。

目标：

```text
Service IPC ready
        │
        ├── recovery lane 1
        ├── recovery lane 2
        └── recovery lane 3
```

实现要求：

- 服务 IPC ready 不等待全部连接恢复。
- 默认恢复并发 2–3，配置项必须有上限。
- 每条连接内部继续使用现有 `serialize()`。
- 单个慢连接不得阻塞其他连接 ready。
- 分开报告 service ready、connection ready 和 all recovery settled。
- 1、4、16 连接和远端慢 0.5/5/20 秒都要测试。

## 7. P1 内部结构重构

### 7.1 BundleSnapshot

当前 bundle preparation 可能在 `conversation-runtimes.ts`、`prepareCns()` 和 `remote-runtime-bundles.ts` 之间重复读取、hash 和计算版本。

新增不可变 snapshot。

```typescript
interface BundleSnapshot {
  nodeRuntimeHash: string;
  executionUser: string;
  rootBinding: string;
  files: readonly BundleFileSnapshot[];
  bundleVersion: string;
  controlDigest: string;
  totalBytes: number;
}
```

snapshot 负责：

- 一次读取文件。
- 一次生成 per-file digest。
- 一次计算 bundle version 和 control digest。
- 记录 stat 和 identity。
- 在 `startDurable`、`prepareCns` 和 `RemoteRuntimeBundles.ensure` 间传递。

必须保留：

- 远端最终完整性验证。
- execution UID/GID 和 root binding。
- repair bundle 的独立发布。
- 文件变化后的 snapshot 失效。
- active worker、preparation flight、durable turn 和 control client 的引用保护。

BundleSnapshot 是低风险的内部重构，建议在 DurableEventPipeline 之前实施，因为它能减少启动路径噪声并给后续基准提供稳定输入。

### 7.2 聚焦式资源协调（避免巨型调度器）

当前 runtime、control client、tool tunnel、bundle 和 capacity trim 分散在多个模块。但 runtime、control client、tool tunnel、bundle、preparation flight、stage、pending request、durable turn 和 observer 等 9 类对象生命周期与失败语义差异很大，**不建议过早塞入单一巨型 `RuntimeResourceScheduler`**，以免制造新的 God Object 和锁/状态机复杂度。

建议按具体痛点拆成三个独立、低耦合的边界逐步落地：

1. **Bundle 生命周期**：先以 `BundleSnapshot` + 现有安装 manifest 引用保护消除重复读盘和 hash。
2. **Retirement 与容量裁剪协调**：给 runtime retirement 增加分阶段退避轮询（替代固定 100ms 轮询）、有界并行退休，并仅在 capacity trim 与新 runtime start 之间共享轻量 reservation。
3. **连接代际隔离**：在 connection service 与 control client 中引入 `generation` 和 `attempt identity`，防止旧回调关闭新连接。

只有当上述边界稳定后仍观测到跨资源的复杂竞态时，再评估是否进一步收敛更高层的资源协调器。

必须持续保留的引用保护不变式：

- 不得删除或退休仍被 active worker、active observer、pending request、staged command、recoverable durable turn、preparation flight 或 live tool tunnel borrower 使用的资源。
- 进程退出事件或 owner 文件变化优先于远端轮询。

### 7.3 Provider capability contract

T3 的 Provider Adapter 值得借鉴，但不应把不同 Agent 的原生流程强行统一。

建议为 Crossnode 的 agent-host 适配器增加能力快照。

```text
session_resume
steer
interrupt
compact
fork
rollback
mcp_request
background_work
native_session
context_handoff
permission_approval
user_input
subagent_control
```

每个能力返回：

- supported
- unsupported
- temporarily_unavailable
- requires_restart
- requires_new_session

Coordinator 和 Workbench 读取能力快照决定按钮、恢复路径和错误提示，不再通过 provider 名称猜测能力。

这属于协议和读模型重构，不需要更换 Agent SDK 或 Node runtime。

## 8. P2 主要内部重构一 DurableEventPipeline

这是最值得“大刀阔斧”重做的部分，但重做的是事件数据路径，不是技术栈。

### 8.1 当前问题与跨进程约束

当前架构中，写 journal 的是独立存活的 **worker 进程**（`packages/agent-host/src/durable-runtime.ts`），读 journal 推送给 control service / Coordinator 的是 **observer**（`packages/agent-host/src/durable-runtime-observer.ts`，通过 `RuntimeDirectorySignal` + `fs.readSync` 读取文件）。这种跨进程隔离是 durable runtime 在断连或 control service 重启后不死的核心基础。

当前路径大致为：

```text
worker 进程:
  journal stringify（因 offset 嵌在 JSON 内需 do...while 二次 stringify）
  → writeSync → fdatasyncSync
  →（若命中 promptAnchor，再原子写盘 + fsyncSync 更新 runtime-durable-owner.json）
      │  跨进程文件边界（JSONL）
      ▼
observer / control service:
  fs.readSync → parseDurableFrame（JSON.parse）→ control Buffer → socket.write
      │
      ▼
coordinator / UI:
  coordinator parse → projection stringify → receiver parse
```

高频 token、工具事件、图片和大输出会放大：

- 每事件同步 `fdatasyncSync` 次数（最大瓶颈）。
- `offset` 自包含导致的写入端二次 `JSON.stringify`。
- 跨层重复 JSON parse/stringify 与 Buffer 分配复制。
- socket frame 数量与多订阅者 fan-out 成本。

**分阶段原则**：第一阶段只在 `DurableRuntimeJournal` 内部实现最小可行 group commit（高频可重建事件短窗口合并写入 + 单次 `fdatasyncSync`），**保持跨进程隔离与现有 JSONL 文件协议不变**，先拿到约 80% 的刷盘收益；不要为了省掉一次解析而破坏 worker 进程独立存活边界。

### 8.2 目标职责

`DurableEventPipeline` 统一负责：

- frame schema。
- seq/offset 分配。
- bounded append queue。
- critical event flush。
- rebuildable event group commit。
- cursor 推进。
- observer fan-out。
- socket backpressure。
- control response priority。
- crash recovery。
- metrics。

### 8.3 事件分类

第一类是 ACK 前必须稳定落盘的事件。

- operation accepted。
- command claim。
- stage accepted。
- commit claim。
- owner handoff。
- stop request。
- operation result。
- lease and authority changes。
- cursor commit。
- **携带原生 `promptAnchor` 的 `crossnode.runtime.event`**：`durable-runtime.ts` 在写入该类事件时会立即更新 `runtime-durable-owner.json` 的 `context` receipt；写入 owner receipt 之前必须保证该事件及其之前的 journal 均已稳定刷盘，不能归入可延迟合并的普通 delta。

第二类是短窗口内可重建的事件。

- token delta。
- 可从 provider/native stream 重建的中间输出。
- UI-only progress。
- 重复的 heartbeat 或 enrichment。
- 可由已持久化 operation state 推导的展示事件。

只有第二类允许 group commit、coalesce 或在 crash 后从源状态重建。不能把 operation claim、approval、commit 或 authority event 当成普通可丢事件。

### 8.4 ACK 和 group commit

建议的语义：

```text
critical append
→ write
→ fdatasync
→ advance durable seq/cursor
→ send ACK
```

```text
rebuildable append
→ bounded queue
→ time/size window
→ write batch
→ fdatasync
→ advance batch cursor
→ publish coalesced frames
```

窗口大小、batch bytes 和最大等待时间必须是可观测、可配置、可压测的参数。不能先写一个内存队列再无条件返回成功。

### 8.5 编码与跨进程边界

- **worker → observer 跨进程边界**：保留基于文件的 JSONL journal 协议以维持 durable runtime 的进程隔离；group commit 仅在 worker 写盘侧批量聚合 `write` 与 `fdatasyncSync`，observer 继续按现有 `seq/offset` 语义消费。
- **control service / Coordinator 同一进程内部边界**：传递已完成 lease、seq 和 cursor 验证的结构化 frame，避免同一进程内重复 parse/stringify。
- **跨 SSH 协议边界**：保留现有 JSON metadata 和 raw bytes framing，不因为性能猜测而立即换二进制协议。

事件批量发送可以保留 newline、seq 和 offset 解析语义，先合并相邻小事件。大 payload 仍然使用 raw bytes 或 artifact reference，不嵌入多份 base64 字符串。

### 8.6 慢消费者策略

第一阶段只在共享 socket 上加入优先级调度。

```text
control response
  > stop/owner/inspect response
  > critical durable event
  > rebuildable event stream
  > UI enrichment
```

每个 observer 都必须有界队列。达到上限后：

- 优先保留 cursor 和可恢复信息。
- 可以合并 UI-only event。
- 不能丢失 operation claim、authority、commit 和 result。
- 慢消费者需要收到 reset/snapshot-required，而不是静默落后。

只有基准确认普通 RPC 仍被 event stream 拖慢，才物理拆分 data channel。

### 8.7 兼容和恢复

新 pipeline 必须支持：

- 旧 journal frame。
- 旧 durable record 缺少新字段。
- 中途升级时的 seq/offset 连续性。
- group commit 进程崩溃。
- fdatasync 成功但 socket 发送失败。
- socket 发送成功但 projection 提交失败。
- observer 在批量 frame 中途取消。
- 旧 control service 和新 coordinator 互连。

核心测试：

- 256B、4KiB、64KiB event。
- 1、4、16 runtime。
- 高频 token。
- 大工具输出。
- 慢 observer。
- 中途 kill。
- fdatasync 失败。
- socket half-close。
- 断线重连。
- cursor 恢复。
- unknown result 不重放。

## 9. P2 主要内部重构二 ProjectionStore 与 ThreadShell

### 9.1 当前问题

Workbench 目前需要从 backend、sessions、teams、events、pending summary、runtime 和 operation 读取多个来源，容易形成：

- N+1 reconciliation。
- 重复读取 event 和 summary。
- bootstrap 过大。
- reconnect 后全量重读。
- 多客户端各自拼接状态。
- unknown/partial 被普通 failure 覆盖。

### 9.2 目标投影

建议维护以下稳定 read model。

```text
ThreadShell
├── project_id
├── session_id
├── node_id
├── runtime_id
├── latest_turn
├── latest_event
├── run_state
├── pending_approval_count
├── pending_question_count
├── unknown_operation_count
├── background_work_count
├── execution_location
└── last_cursor
```

```text
ThreadProjection
├── session
├── turns
├── tasks
├── operations
├── approvals
├── runtime
├── provider state
├── change sets
├── artifacts
├── evidence
└── cursor metadata
```

列表页只读取 ThreadShell。详情页按 cursor 获取 ThreadProjection 增量。大型历史和大 payload 使用 artifact/range reference。

### 9.3 Snapshot plus cursor contract

统一以下字段：

```text
epoch
after
high_water
snapshot_required
history_truncated
next_cursor
reset_reason
```

恢复逻辑：

1. 客户端携带已知 epoch 和 cursor。
2. Coordinator 判断历史是否仍在保留区间。
3. 可恢复时发送增量直到 high-water。
4. 增量完成后接入 live tail。
5. 无法恢复时发送 shell/projection snapshot 和新 cursor。
6. 慢消费者收到明确 reset，而不是继续消费不完整状态。

### 9.4 Workbench 前端流畅度与迁移方式

除后端读模型瘦身外，Workbench 前端体感流畅度还取决于两项容易被忽略的客户端路径：

- **流式增量批量节流**：高频 token/tool progress 在进入 React 状态树前按帧（如 `requestAnimationFrame` 或 30–50ms 窗口）合并，避免逐事件全树重绘。
- **长会话与大列表虚拟化**：侧栏会话列表只绑定轻量 `ThreadShell`，长对话消息区与大操作列表按视口虚拟化或分页渲染。

迁移不需要一次性重写所有 Coordinator 表：

1. 先从现有 session、turn、operation、approval、runtime 和 event 查询生成轻量 `ThreadShell`，并接入前端流式合并节流。
2. 对比现有 Workbench bootstrap 和 SSE 输出。
3. 新旧路径并行验证。
4. 将 Workbench 列表和恢复路径切换到 projection。
5. 最后减少旧的重复查询。

## 10. P2 现有批量工具数据路径就地增强

### 10.1 源码现状与真正短板

经核对 `packages/contracts/src/index.ts` 与 `packages/p0-host/src/host.ts`，**Crossnode 已经具备多文件批量工具**：

- `files_read` 已支持 `paths: string[]`（最多 10 文件，单次预算 512KiB）。
- `changes_preview` 与 `changes_apply` 已支持 `files` 数组（最多 30 文件），且每项自带独立 `expected_hash`、全量 preflight 和审计记录。

跨地域 Agent 真正卡顿的原因不是“完全没有批量 API”，而是以下四处现实短板：

1. `host.ts` 中 `files_read` 内部是 `for ... await` 串行逐文件读取，且不支持每文件独立的 `range` 或 `expected_hash`（条件读 `not_modified`）；单个文件出错或总字节超 512KiB 会导致整批失败。
2. `files_search` 缺少 `cursor` 分页续读。
3. 缺少轻量的 `files_stat`（批量查询 hash/size/mtime 而不传输正文）。
4. 远端 LLM 本身往往习惯并行发起多个单文件调用；如果再另造平行的 `batch_read` / `batch_patch` 工具名，反而增加模型选错工具的成本。决定并发工具 RTT 的关键同样包括 **MCP Bridge → P0 Host 是否允许并行 in-flight 请求**。

### 10.2 建议演进接口（就地增强，不造重复别名）

```text
files_read(paths | items[{ path, range?, expected_hash? }])  // 就地增强：内部有界并发、not_modified、per-item partial outcome
files_stat(paths[])                                           // 新增：轻量元数据 + hash，不传正文
files_search(workspace, query, limit, cursor?)                // 就地增强：补分页 cursor
changes_preview / changes_apply(files[])                      // 保留现有 30 文件批量语义，复核并行 preflight
```

`files_read` 增强后每个 item 返回：

```text
path
status        // ok | not_modified | error
hash
content       // not_modified 或 error 时省略
truncated
error         // 单项错误不导致整批已读项丢弃
execution_node
```

### 10.3 事务和失败语义

- 不新增与 `files_read` / `changes_apply` 重叠的 `batch_read` / `batch_patch` 工具名，保持模型工具目录精简。
- 每个 item 仍单独执行路径授权和版本检查。
- `changes_apply` 保持现有的全量 preflight、CAS 版本校验与 `changes_restore` 语义。
- 连接断开时保留每项 operation outcome；unknown item 先 `operations_lookup`，禁止整批盲目重放。
- 大结果返回分页 cursor 或 artifact/chunk reference。

### 10.4 收益

- 避免模型工具目录膨胀，同时让模型既有批读调用与并行调用都获得真实加速。
- 减少重复传输未修改文件正文（`not_modified`）与大目录重复读取。
- 允许 Host 在一次批量请求内复用 root 检查与验证上下文，并支持并行读取。

## 11. P2 聚焦式资源协调（替代巨型 RuntimeResourceScheduler）

### 11.1 按边界拆分的演进目标

不建议用一个大一统类同时接管 9 种资源；按依赖清晰度拆成三项聚焦改造：

1. **`BundleSnapshot`**（见 7.1）：一次读盘、一次 digest，在 `startDurable`、`prepareCns` 与 `RemoteRuntimeBundles.ensure` 之间传递。
2. **Retirement 退避与 Trim/Start 共享 Reservation**：
   - `retireRemoteDurableRuntime` 的 owner 检查改为分阶段退避（如 100ms → 250ms → 500ms → 1s → 2s），替代固定高频轮询。
   - 多个独立 idle runtime 允许有界并行退休。
   - capacity trim 与新 runtime start 共享轻量 reservation，消除裁剪与启动竞态。
   - 退休失败保留可恢复状态，不直接标成已停止。
3. **Connection Generation 与 Attempt Identity**：
   - connection service 与 remote control client 共享 `generation`、`attempt_id`、`route_health` 与 `recovery_state`。
   - 旧 generation 的 late callback 不得关闭新 generation 的连接或覆盖状态。

### 11.2 统一引用保护不变式

以下任一项存在时不能退休资源：

- active worker。
- active observer。
- pending control request。
- staged command。
- durable turn 可恢复。
- preparation flight。
- live tool tunnel borrower。
- rollback or compaction dependency。
- bundle installation manifest still active。

Service IPC ready、connection ready、CNS ready、Agent runtime ready 和 model ready 必须继续分开计时和展示。

## 12. 不建议做的重构

### 12.1 不迁移整个 Node/TypeScript 系统到 Rust

原因：

- 当前主要成本是网络、fsync、SQLite 查询、重复复制和调度，不是已证明的 JavaScript 算力瓶颈。
- Agent SDK、CLI、MCP、Provider 适配仍需要 Node/TypeScript 生态。
- 全量迁移会重做权限、恢复、跨平台进程、协议和测试，风险远大于当前收益。
- T3 的成熟参考本身也不是 Rust-only 架构。

可以保留一个决策门：如果 P1 和 P2 完成后，跨平台基准仍证明某个独立数据路径被 Node CPU、GC 或 event loop 限制，再为该单一路径增加 Rust/native helper。不能先迁移再寻找瓶颈。

### 12.2 不把 SSH 全部换成 WebSocket

现有 CNS fixed framing、SSH host identity、reverse tunnel 和 private socket 已经满足当前信任边界。性能瓶颈来自往返次数、event framing 和同步 I/O，不是“SSH 这个名字”。

### 12.3 不立刻拆成 Redis、Kafka 或分布式数据库

Crossnode 的目标负载是个人开发工作站和少量节点。SQLite、durable files、CNS 和本地 operation ledger 更符合本地事实与离线恢复要求。只有未来出现多用户、多协调器或公网大规模 fan-out，才重新评估外部队列或数据库。

### 12.4 不把所有事件改成内存流

内存流可以提高吞吐，但会破坏 unknown outcome、restart recovery 和本地 ACK 语义。应该按 durability class 分流，不能统一降级。

### 12.5 不强制所有线程建立 worktree

Worktree 会增加 checkout、磁盘占用、Git metadata 和同步成本。它适合并行 Agent 和隔离任务，应作为显式工作方式，而不是性能默认值。

### 12.6 不用全量项目复制换延迟

跨节点批量工具和 snapshot/cursor 可以减少 RTT。把整个项目常驻复制到云端会增加同步冲突、隐私暴露和存储成本，也不能替代本地 Host 执行证据。

## 13. 推荐实施顺序（经源码复核收敛，并与 T3 对比报告对齐）

### Wave 0 + Wave 1 可靠性前置、轻量基线与低风险热路径（立即落地）

1. 修复 3 项实锤前置缺陷：
   - `execution-scheduler.ts` 的 `onWait` 异常导致 ticket 容量泄漏。
   - `trash.clear` 统一走 coordinator 永久删除 finalizer（清理 runtime、sidecar、call/side-question 关联表、feedback、terminal、preview）。
   - `pending.summary.reconciliation` 改为统计未 reconcile 的 `unknown`/`partial` operation，恢复回归测试。
2. 落地第一批高确定性热路径优化：
   - `durable-tool-receipts.ts` 改为持久化 size/sha256 + 128KiB 分块 B-tree 直接区间读（消除 $O(N^2)$ 重复加载与哈希，兼容旧 inline 行）。
   - `store.ts` / `control.ts` 的 Owner snapshot 与 reconciliation 改为单次 `LEFT JOIN` 并复用结果（201 次查询降至 1 次）。
   - `connection-service` 改为 2–3 路有界并行恢复、单连接失败隔离，并支持 daemon IPC ready 与后台恢复解耦。
   - `files.ts` 的 `runSearch()` 改为有界 producer/consumer 与有序早停，`files_list` 改为有界并发 `lstat` + 安全早停，`readBytes()` 复用 `VerifiedPathContext`。
   - `commands.ts`、`git.ts` 改为 `Buffer[]` 输出收集，`windows-executor.ts` 避免空 `pending` 拷贝。
3. 补齐轻量分段计时日志（先固定 1 本地 + 1 真实远端基线），记录优化前后数字。

### Wave 2 高收益内部重构与用户体感提速

1. `DurableRuntimeJournal` 最小可行 group commit：仅高频可重建 delta 走短窗口批量 `write` + 单次 `fdatasyncSync`，critical 与 `promptAnchor` 保持强落盘，不破坏 worker/observer 跨进程 JSONL 协议。
2. 现有批量工具就地增强：`files_read` 内部有界并发、per-item `range`/`expected_hash`/`not_modified`/partial outcome、`files_search` cursor、`files_stat`、核查 MCP Bridge 并行 in-flight。
3. `BundleSnapshot` 消除 bundle 重复读盘与哈希。
4. 轻量 `ThreadShell`（收敛列表页读模型）+ Workbench 前端流式渲染节流。

### Wave 3 资源协调与完整读模型统一

1. Retirement 分阶段退避轮询、有界并行退休与 trim/start 共享 reservation。
2. connection generation 和 attempt identity。
3. Provider capability snapshot。
4. 完整 `EventStore` / `ProjectionStore` / `Snapshot + cursor` contract 统一与 Workbench 断线恢复切换。

### Wave 4 依据基准做协议细化

1. 慢消费者下 control response priority。
2. 大 frame 和大图片 command 的内存优化。
3. stage chunk pipeline。
4. bundle inventory 增量索引和后台清理。
5. 只有证明共享 socket 仍阻塞普通 RPC 时，才拆 control/data channel。
6. 只有证明 Node CPU/GC 是主要瓶颈时，才评估单点 native helper。

## 14. 文件和模块改造范围

### 第一批直接修改候选

- `packages/p0-host/src/durable-tool-receipts.ts`
- `packages/p0-host/src/files.ts`
- `packages/p0-host/src/commands.ts`
- `packages/p0-host/src/store.ts`
- `packages/p0-host/src/control.ts`
- `packages/connection-service/src/manager.ts`
- `packages/connection-service/src/control.ts`

### 第二批内部责任边界

- `packages/coordinator/src/remote-runtime-bundles.ts`
- `packages/coordinator/src/conversation-runtimes.ts`
- `packages/coordinator/src/remote-control-client.ts`
- `packages/coordinator/src/remote-controlled-runtime.ts`
- `packages/agent-host/src/durable-runtime.ts`
- `packages/agent-host/src/durable-runtime-observer.ts`
- `packages/agent-host/src/remote-control-service.ts`
- `packages/agent-host/src/remote-control-runtime.ts`

### 第三批读模型和客户端

- `packages/coordinator/src/backend.ts`
- `packages/coordinator/src/backend-dispatch.ts`
- `packages/coordinator/src/sessions.ts`
- Coordinator event and projection modules
- `packages/workbench/server.ts`
- `packages/workbench/src` 的 bootstrap、SSE、conversation、project 和 node state 模块

### 不需要在第一阶段修改的部分

- `packages/p0-host/src/sandbox.ts` 的降级策略，按用户当前范围单独处理。
- Tauri/native desktop 的整体技术栈。
- SSH 协议实现。
- Provider 原生 CLI 或 SDK 本身。
- CNS fixed framing 的整体替换。
- SQLite 到外部数据库的迁移。

## 15. 最终判断

Crossnode 不需要整体换技术栈，但需要一次以性能为目标的内部架构重构。

重构重点不是“把 TypeScript 改成 Rust”，而是把当前分散的重复工作集中到四条清晰的数据路径。

```text
Wave 0/1 热路径与前置修复
+ BundleSnapshot
+ 现有批量工具就地增强（files_read / files_search / files_stat）
+ DurableRuntimeJournal 最小可行 group commit
+ ThreadShell / ProjectionStore + Workbench 流式节流
+ 聚焦式资源协调（retirement reservation + generation）
```

优先级判断如下。

- 最快见效来自 Wave 0/1 的实锤缺陷与热路径修复（大结果分块读、200 次 N+1、串行搜索/恢复、3 个可靠性前置 Bug）。
- 最大结构吞吐收益来自 `DurableRuntimeJournal` 的最小可行 group commit（保留跨进程 JSONL 协议与 critical/promptAnchor 强落盘）。
- 最大跨地域 RTT 收益来自就地增强现有 `files_read`/`files_search`、补充 `files_stat` 与保障 MCP Bridge 并行 in-flight，而不是新增重复工具名。
- 最大前端体感与长期稳定性收益来自轻量 `ThreadShell` + Workbench 流式节流，再演进到完整 `ProjectionStore`。
- 多会话稳定性来自按痛点拆分的 `BundleSnapshot`、retirement reservation 和 connection generation，而非过早构造巨型统一调度器。
- 最低优先级是更换语言、换 WebSocket、引入外部数据库或引入公共 Relay。

正确的目标不是让可靠性层消失，而是让可靠性层只在建立、提交、恢复和异常路径支付成本。热路径应该表现为：

```text
一次准备
→ 复用 bundle、connection、runtime 和 tunnel
→ 一次批量工具请求
→ 有界事件批量落盘
→ snapshot + cursor 增量同步
→ 后台退休和清理
```

性能改造完成后，Crossnode 仍然保留本地 Host 权威、操作证据、unknown outcome 保护和跨平台执行边界。