# Crossnode 本地性能与 CNS 性能评估

日期：2026-11-23  
范围：Crossnode 本地 Windows/Linux/macOS 性能路径、托管连接服务、远端 CNS/控制面、持久运行时和事件传输  
参照：T3 Code（https://t3.codes/、公开仓库 https://github.com/pingdotgg/t3code）  
明确排除：用户已要求忽略的“原生沙箱不可用时降级”问题；本报告不把它作为性能阻断项，也没有修改业务源码。

## 结论先行

**Crossnode 目前不需要整体重构，但需要做局部性能重构，并补齐跨平台、多会话和长时间运行的统一基准。**

当前性能基础已经明显高于“每次请求都重新 SSH、重新上传、重新启动 Agent”的简单远程执行器：

- Agent 空白会话不冷启动，首次发送才启动；连续回合复用驻留进程。
- CNS preparation 按节点、执行身份和完整组件版本共享 promise。
- runtime bundle 内容寻址、远程文件缓存、控制连接和 tool tunnel 已复用。
- 控制服务当前按 runtime lane 保序，并有重校验/启动有界并发、请求窗口、背压和连接轮换。
- durable runtime 使用 lease、owner、seq/offset 和断线恢复，不自动重放未知副作用。
- 前端使用 SSE 增量游标、epoch/reset、背压和单资源并发请求合并。
- 远端文件 turn 已支持并行暂存、最后一次 commit/rename，而不是每个文件立即发布。

但源码审查确认了若干热路径的重复 I/O、同步刷盘、串行等待和多次编码。它们会在以下场景放大：高频 token/工具事件、多个 durable runtime、大 workspace、大工具结果、多个连接同时恢复、容量满时退休旧 runtime、跨地域 SSH 和多客户端观察同一线程。

最值得优先做的四件事是：

1. **先建立统一 trace 和跨平台 P95/P99 基准**，把本地 Host、IPC、SSH、CNS、Agent runtime 和 UI 分段计时。
2. **减少热路径重复工作**：bundle snapshot 复用、durable event 编码/写入合并、工具结果按区间读取、批量文件工具。
3. **把后台维护从用户启动路径中移出**：多连接恢复有界并发，runtime retirement 不固定高频轮询，bundle inventory/cleanup 低优先级执行。
4. **按需做协议层改造**：只有慢消费者压测证明共享 socket 队头阻塞，或 stage 吞吐证明 64KiB 顺序窗口不足时，才拆 data channel 或引入有限流水窗口。

不建议整体重写 CNS、立即改成 Rust/WebSocket、删除完整性校验、取消 runtime 保序或自动重放未知结果。

## 1. T3 参照：能确认什么，不能确认什么

T3 官网和公开 README 能确认的公开事实：

- T3 Code 将自己定位为 coding agent 的 open-source control plane。
- Agent 运行在用户自己的机器上；桌面端、Web 端和手机端连接同一服务器并看到相同线程。
- 支持连接其他机器，包括局域网、Tailscale 和 T3 Connect。
- 每个 Agent thread 可以使用独立 worktree。
- 公开资料把性能视为产品特性，并称会测量性能、把掉帧视为缺陷。
- 支持驱动用户已经安装和登录的 Claude Code、Codex 等 Agent。

T3 公开资料没有给出以下实现细节，不能当作事实引用：

- 具体网络协议、连接池、事件格式、重放和流控；
- Agent 进程启动、暂停、重启、回收策略；
- 客户端同步算法、缓存失效规则和移动端后台策略；
- 延迟、吞吐、CPU、RSS、P95/P99 或跨地域基准；
- worktree 的具体生命周期和冲突处理实现。

因此，本报告借鉴的是可验证的产品原则，而不是假定 T3 内部采用了某种未知实现：

```text
本地 Agent 工作节点
       + 多客户端共享线程状态
       + 线程级工作区隔离
       + 事件增量同步
       + 性能持续测量
```

Crossnode 在权限、Host 审计、lease、unknown outcome、durable runtime 和恢复方面有更强的本地控制要求；性能目标应是让这些额外的可靠性层在连接/恢复时支付一次，热路径保持复用和增量，而不是把可靠性删掉。

## 2. 现有性能基础与历史证据

### 2.1 已经做对、不要重复重构的部分

| 领域 | 当前机制 | 结论 |
|---|---|---|
| Agent 生命周期 | 空白会话不启动；首次发送启动；连续回合复用驻留进程 | 正确，避免每轮冷启动 |
| CNS preparation | 同一节点/key 共享 preparation promise；等待者独立取消 | 正确，保留 |
| Bundle | 内容寻址目录、文件 hash cache、远端 seed、并发 flight | 正确，但同一启动生命周期仍有重复本地读取/哈希 |
| 控制连接 | 同一 node/runtime identity/control version 共享 `RemoteControlClient` | 正确，不应改成每会话新连接 |
| Tool tunnel | 同一 node/runtime hash/project/Host port 的 forward 共享 borrower | 正确，取消一个 borrower 不关闭其他 borrower |
| 控制并发 | runtime lane 保序；verify/start 有界并发；请求窗口和连接轮换 | 正确，不应改成无界 `Promise.all` |
| Durable runtime | lease、owner、claim、seq/offset、journal、恢复观察 | 正确，不能为了吞吐删除 owner/lease 或未知结果保护 |
| 事件流 | SSE cursor、epoch/reset、背压、单资源请求合并 | 正确，建议扩展快照+cursor，不要全量重读 |
| 远端文件发布 | 多文件并行暂存，最后 command inbox 原子发布 | 正确，不能改成逐文件立即发布 |
| 取消/关闭 | 取消传播到 SSH、读取、forward、探测和 worker；不同连接可并行停止 | 正确，应延伸到所有维护任务 |

### 2.2 已有测量，不能误读为统一性能承诺

仓库历史记录提供了有价值但不等价的基线：

- CNS 已部署组件的 preparation 复用曾测到约 1–2ms。
- 远端完整组件校验加隔离 worker 启动回执曾测到约 266–406ms；请求数由 2 次降为 1 次。
- 旧版本地隔离初始化样例约从 10.74s 降至 4.01s；DSH 本地冷启动样例仍约 6–12s。
- 真实关闭卡顿曾约 9.7s，修复取消传播和并行停止后，两个真实场景约 1.9–2.9s。
- 本地模拟 CLI 的正文首段保存到可见约 85ms。
- 某次隔离的原生恢复分支约 4.85s。
- Codex/DSH 历史记录中曾出现 58s/68s 的模型启动前内存压力等待；模型终态后进程收尾也曾延迟约 8.7–9s。

这些数字来自不同时间、不同夹具和不同网络/模型条件：

- 不包含真实供应商模型响应时间；
- 不能直接比较 Windows、Linux、macOS；
- 不能当作所有用户的固定保证；
- 不能证明多会话、高负载、长期运行的 P95/P99。

因此“模型等待、runtime 启动、首段输出、回复终态、cleanup、CNS 连接”必须分开计时，不能用一个总耗时归因给 CNS。

## 3. 已确认的本地性能结构性开销

这些是源码直接确认的重复工作或串行路径。它们是性能改进项，不都代表已发生的用户可见故障；正式优先级仍应由基准中的 P95/P99、CPU、RSS、I/O 和请求次数确认。

### L1：大工具结果分块读取会重复加载和哈希完整响应

**优先级：高。**

位置：

- [`packages/p0-host/src/durable-tool-receipts.ts:28`](../packages/p0-host/src/durable-tool-receipts.ts:28)
- [`packages/p0-host/src/durable-tool-receipts.ts`](../packages/p0-host/src/durable-tool-receipts.ts)

`completed()` 每次从 SQLite 读取完整 `response_json`，复制到新的 Buffer，再计算完整 SHA-256。`readChunk()` 每次 128KiB 分块读取时又调用 `completed()`，然后才截取当前块。

例如 10MiB 结果需要约 80 个块；当前路径可能对同一完整响应重复读取、复制和哈希。影响包括 SQLite I/O、CPU、内存带宽和大结果首块延迟。

**建议：**完成结果时持久化 size 和整体摘要；使用独立 BLOB 或可按 byte offset 读取的存储；`readChunk()` 只读取目标区间并计算该区间所需摘要。进程内缓存可作为优化，但不能替代重启后的持久化结构。

**验收：**1MiB/10MiB/50MiB 结果，1/128KiB/1MiB chunk；记录首块、全量读取、SQLite read bytes、SHA 次数、RSS 和 P99。

### L2：大 workspace 递归搜索先完整枚举，再开始扫描

**优先级：高。**

位置：

- [`packages/p0-host/src/files.ts:1092`](../packages/p0-host/src/files.ts:1092)
- [`packages/p0-host/src/files.ts:1139`](../packages/p0-host/src/files.ts:1139)

`runSearch()` 先由递归 `walk()` 完整构建 candidates，之后才启动最多 16 个 worker 扫描文件。目录遍历本身串行等待子目录；每个候选还会再次 `lstat()`。即使 limit 很小，也要先完成候选枚举。

**建议：**改为有界 producer/consumer，让遍历和读取重叠；若必须保留路径排序，用稳定序号和“较早序号完成后再输出”的有界结果缓冲。对 limit 很小的请求，应支持安全早停。

**验收：**20,000 文件、500MiB、依赖/构建目录排除；比较冷缓存、热缓存、limit=10/100/1000 的首个结果和完整结果 P95。

### L3：普通文件读取重复执行路径与元数据校验

**优先级：中高。**

位置：

- [`packages/p0-host/src/files.ts:579`](../packages/p0-host/src/files.ts:579)

`readBytes()` 先调用 `resolve()`，执行 root identity、逐级 `lstat`、`realpath` 和链接检查；随后又进行文件 `lstat`、open、句柄 stat、读取，再次 `resolve` 和最终 `lstat`。

这会在深路径、大量小文件、`files_read_range`、批量修改准备和 reconciliation 检查中产生多轮串行 metadata syscall。

**建议：**让解析阶段返回可复用的已验证路径和初始 identity；读取过程复用验证上下文，仅保留打开前后必须的身份检查。不能因性能删除 symlink、hardlink、root identity 和 TOCTOU 所需的必要校验。

### L4：目录列表对每个普通文件串行 `lstat`

**优先级：中高。**

位置：[`packages/p0-host/src/files.ts:892`](../packages/p0-host/src/files.ts:892)

`readdir(withFileTypes)` 已有类型信息，但仍对每个普通文件串行 `lstat`，主要为了验证 `nlink===1`；小 limit 也可能先检查整个目录。

**建议：**使用有界并发执行必要身份检查；在安全语义允许且分页已达到时安全早停；对大目录增加分页和首屏延迟测试。

### L5：Owner snapshot 对 reconciliation 存在 N+1/重复查询

**优先级：中高。**

位置：

- [`packages/p0-host/src/store.ts:410`](../packages/p0-host/src/store.ts:410)
- [`packages/p0-host/src/control.ts:67`](../packages/p0-host/src/control.ts:67)
- [`packages/p0-host/src/control.ts:97`](../packages/p0-host/src/control.ts:97)

`localList()` 查询最多 100 条 operation 后，对每条调用一次 `reconciliation()`；`snapshot()` 对每个结果的 `summary()` 又再次调用 `reconciliation()`。最多可能出现：1 次 operation 列表查询、200 次 reconciliation 查询、1 次 count、1 次 event 查询。

**建议：**用一次 `LEFT JOIN` 带出 reconciliation，或一次批量查询后按 operation ID 映射；删除 `localList()` 与 `summary()` 之间的重复读取。

**验收：**统计 SQLite statement 次数、snapshot P50/P95、100/1000/10000 条 operation、Owner 刷新频率。

### L6：连接服务恢复多个连接完全串行

**优先级：高。**

位置：

- [`packages/connection-service/src/manager.ts:170`](../packages/connection-service/src/manager.ts:170)
- [`packages/connection-service/src/control.ts:128`](../packages/connection-service/src/control.ts:128)

`ConnectionManager.recover()` 对每个 desired running connection 逐个 `await start()`。`ServiceControl.open()` 在 manager.recover 完成前才返回服务打开结果，因此多个连接的 Host、SSH、SFTP、forward 和 MCP probe 延迟会近似累加。

**建议：**使用固定 2–3 个连接的有界并行恢复；每个连接内部仍由已有 `serialize()` 保证互斥。服务 IPC ready 与连接恢复状态分离：本地 Owner 应能立即查询服务，而不是等待所有远端连接恢复。

**验收：**1/4/16 个连接，冷启动、远端慢 0.5/5/20s、部分失败；记录 service ready、每个 connection ready 和总体恢复 P95。

### L7：命令输出收集逐 chunk `Buffer.concat`

**优先级：中。**

位置：[`packages/p0-host/src/commands.ts:149`](../packages/p0-host/src/commands.ts:149)

stdout/stderr 每收到一个 chunk 就 `Buffer.concat`。达到 `max_output_bytes` 后，仍可能对已保存的完整缓冲重复复制，持续细粒度输出会放大 CPU 和内存带宽成本。

**建议：**使用 Buffer[] 和累计字节数，结束时只合并一次；达到上限后停止追加但保留 truncated 标记。Windows/POSIX 共用该路径，改动可统一收益。

### L8：事件流每个 JSONL event 单独持久化和发送

**优先级：高。**

位置：

- [`packages/agent-host/src/durable-runtime.ts:72`](../packages/agent-host/src/durable-runtime.ts:72)
- [`packages/agent-host/src/remote-control-service.ts:145`](../packages/agent-host/src/remote-control-service.ts:145)
- [`packages/agent-host/src/remote-control-service.ts:235`](../packages/agent-host/src/remote-control-service.ts:235)

`append()` 对每个 event 做 JSON stringify、write 和 `fdatasyncSync`。observer 及 control service 又对每行单独编码、Buffer 分配和 `socket.write`。高频 token/工具事件会受存储 IOPS、同步调用阻塞、frame 数和 callback 调度限制。

**语义限制：**这不是简单删除 fsync 的理由。当前实现明确要求本地 ACK 不领先于已经持久化的数据；accepted/result/command claim 可能必须保留强持久化。

**建议分两步：**

1. 先按 event 类型区分必须在 ACK 前落盘和可短窗口 group commit 的事件；用有限 append queue，组刷盘后再推进对应 cursor/ACK。
2. 在网络协议边界把相邻小事件按有限字节/时间窗口合并成一个控制帧，仍按 newline/seq/offset 解析，保留背压和取消。

**验收：**256B/4KiB/64KiB event，1/4/16 runtime；记录 append throughput、event p99、fdatasync 次数、CPU、GC、RSS、崩溃后可恢复窗口。任何批量语义都必须有 crash/recovery 测试。

### L9：durable event 在多层被重复 parse/stringify/Buffer 化

**优先级：高。**

位置：

- [`packages/agent-host/src/durable-runtime-observer.ts:100`](../packages/agent-host/src/durable-runtime-observer.ts:100)
- [`packages/agent-host/src/remote-control-service.ts:230`](../packages/agent-host/src/remote-control-service.ts:230)
- [`packages/coordinator/src/remote-controlled-runtime.ts:294`](../packages/coordinator/src/remote-controlled-runtime.ts:294)
- [`packages/coordinator/src/conversation-runtimes.ts:1975`](../packages/coordinator/src/conversation-runtimes.ts:1975)

典型路径为：journal stringify → observer parse → control Buffer → coordinator parse → projection stringify → receiver parse。大事件、图片、工具输出和多订阅会放大对象分配、字符串复制、Buffer 复制和 GC。

**建议：**同一进程边界传递已解析且已经完成 lease/seq/cursor 验证的结构化 frame；或让 `parseDurableFrame` 接受已经解析的对象。跨 SSH 协议暂不必改成二进制，先消除本地重复 parse/stringify。

### L10：Bundle preparation 在同一启动生命周期中重复读和哈希

**优先级：高。**

位置：

- [`packages/coordinator/src/conversation-runtimes.ts:694`](../packages/coordinator/src/conversation-runtimes.ts:694)
- [`packages/coordinator/src/conversation-runtimes.ts:887`](../packages/coordinator/src/conversation-runtimes.ts:887)
- [`packages/coordinator/src/conversation-runtimes.ts:2898`](../packages/coordinator/src/conversation-runtimes.ts:2898)
- [`packages/coordinator/src/remote-runtime-bundles.ts:96`](../packages/coordinator/src/remote-runtime-bundles.ts:96)
- [`packages/coordinator/src/remote-runtime-bundles.ts:178`](../packages/coordinator/src/remote-runtime-bundles.ts:178)
- [`packages/coordinator/src/remote-runtime-bundles.ts:216`](../packages/coordinator/src/remote-runtime-bundles.ts:216)

典型 controlled durable 启动路径会先 `bundleFiles()`，进入 `prepareCns()` 后再次读取；随后再次计算文件 hash/version；cache miss/repair/最终发布验证还可能在远端重复读取和 hash。

**建议：**引入不可变 `BundleSnapshot`，一次取得 filename、bytes、size、per-file digest、bundle version、control digest；`startDurable`、`prepareCns` 和 `RemoteRuntimeBundles.ensure` 共享 snapshot。远端最终完整性验证保留，不能用本地 snapshot 代替远端验证。

### L11：容量裁剪/退休固定 100ms 轮询，且串行阻塞新启动

**优先级：高。**

位置：

- [`packages/coordinator/src/remote-controlled-runtime.ts:343`](../packages/coordinator/src/remote-controlled-runtime.ts:343)
- [`packages/coordinator/src/remote-controlled-runtime.ts:367`](../packages/coordinator/src/remote-controlled-runtime.ts:367)
- [`packages/agent-host/src/remote-control-runtime.ts:67`](../packages/agent-host/src/remote-control-runtime.ts:67)
- [`packages/coordinator/src/conversation-runtimes.ts:985`](../packages/coordinator/src/conversation-runtimes.ts:985)
- [`packages/coordinator/src/conversation-runtimes.ts:1711`](../packages/coordinator/src/conversation-runtimes.ts:1711)

`closeIfIdle()`/显式 close 发送 stop 后约每 100ms 请求 owner；每次可能读取 bootstrap/owner、检查 Linux `/proc` 或 Windows 进程身份。`trimResidentCapacity()` 又逐个等待 idle runtime 退休；新 runtime 创建前会等待完整 trim。

**影响：**远端 RTT、慢停止或多个 idle runtime 会叠加到新会话启动 P95/P99。

**建议：**采用分阶段/指数退避；优先使用 owner 文件变化、进程退出事件或服务状态通知；互不相关的 idle runtime 做有界并行退休；容量裁剪保留 reservation，避免回收和新启动竞态。记录每次 retirement 的 owner RPC 次数和总等待。

## 4. 本地性能候选：需要基准确认

### C1：共享 control socket 上 durable stream 的队头阻塞

位置：

- [`packages/coordinator/src/remote-controlled-runtime.ts:141`](../packages/coordinator/src/remote-controlled-runtime.ts:141)
- [`packages/agent-host/src/remote-control-service.ts:145`](../packages/agent-host/src/remote-control-service.ts:145)
- [`packages/agent-host/src/remote-control-service.ts:291`](../packages/agent-host/src/remote-control-service.ts:291)

多个 runtime 共享 control client/channel；attach stream、普通 RPC 和 response 共用 socket 输出。慢读端或高频 event 可能让普通 inspect/write/stop/owner response 等待同一发送窗口。当前背压能阻止 observer 无限读取，因此不能直接称为无限队列或内存泄漏。

**基准：**慢读端、1/4/16 subscriptions、持续 event、并发 stop/owner；记录 `socket.writableLength`、普通 RPC p99、event latency、RSS。

**只有确认控制响应被事件流拖住时，才考虑：**独立 data channel、有限订阅队列、控制 response 优先级、慢消费者阈值断开。

### C2：大图片 command JSON 多份中间字符串

位置：[`packages/coordinator/src/conversation-runtimes.ts:306`](../packages/coordinator/src/conversation-runtimes.ts:306)

图片 JSON 先保存在数组，再 `join`，再拼到 fields，最后再构造 command JSON，可能同时保留多份大字符串和 Buffer。约 50MiB image batch 会产生峰值 RSS/GC 和 event-loop 阻塞。

**建议：**先测量 1/10/50MiB，多图片并发；若明显超标，再使用流式 JSON writer/分段 command writer，或协议分块传输。不要在未测量前大改该路径。

### C3：Stage 64KiB 顺序写限制高 RTT 吞吐

位置：

- [`packages/coordinator/src/remote-control-client.ts:604`](../packages/coordinator/src/remote-control-client.ts:604)
- [`packages/agent-host/src/remote-control-runtime.ts:128`](../packages/agent-host/src/remote-control-runtime.ts:128)

每个文件切 64KiB，并等待每个 socket write callback 后再发下一块；agent-host 逐块 `writeSync`，finish 时逐文件 fsync、commit 时逐个 rename。

**建议：**先测量 1/10/50MiB、RTT、远端磁盘；若 channel pipeline 未充分利用，再引入有界 chunk window，同时保留 offset、大小、取消和错误回收。

### C4：Durable observer 对碎片化大 frame 重复 `Buffer.concat`

位置：[`packages/agent-host/src/durable-runtime-observer.ts:107`](../packages/agent-host/src/durable-runtime-observer.ts:107)

未发现换行前，`pending=Buffer.concat([pending, bytes])` 会反复复制已有前缀；接近 10MiB 单 frame 且碎片很多时可能近似 O(n²)。

**建议：**chunk list + offset，发现 newline 后一次合并；用 1/5/10MiB、不同碎片大小基准后再改。

### C5：Bundle inventory/cleanup 随历史版本线性增长

位置：[`packages/coordinator/src/cns-bundle-lifecycle.ts:267`](../packages/coordinator/src/cns-bundle-lifecycle.ts:267)

inventory 遍历 runtime-bundles、逐文件 `lstat`/hash、遍历 cache blobs；cleanup 逐目录/文件/blob 删除。它不是每 turn 热路径，但会和远端磁盘争用，影响诊断、维护和恢复。

**建议：**发布/删除时维护增量 manifest/index；非紧急 cleanup 低优先级后台运行；index 不可信时才全量 inventory。继续保护 active worker、preparation flight、durable turn 和 control client 引用。

## 5. 跨平台本地性能建议

### 5.1 共同指标

项目设计目标已经给出合理初始门槛：

- 桌面冷启动至可操作：P95 ≤5s；
- ≤64KiB 本地小文件读取服务开销：P95 ≤100ms；
- ≤10 文件/1MiB 小批修改：P95 ≤500ms；
- 1000 条事件首屏回放：≤2s；
- 输出更新到 UI：无网络拥塞时 P95 ≤300ms；
- 常规断线识别：≤15s；
- 重连后恢复：≤10s，≤10000 待同步事件；
- UI + Host + bridge 基础 RSS：目标 ≤400MiB；
- 本地取消：≤5s 进入明确状态。

统一 trace 至少应包含：

```text
trace_id, request_id, task_id, session_id, operation_id,
node_id, runtime_id, platform, transport, method, phase,
queue_ms, server_ms, local_io_ms, ssh_rtt_ms,
bytes_in, bytes_out, reused, shared, outcome,
first_output_ms, response_completed_ms, cleanup_ms
```

不要记录 prompt、文件内容、token、密码或环境变量。已有 `onControlTiming`、CNS diagnostic 和会话 timing 足以扩展，不必先引入第三方 telemetry。

### 5.2 Windows

已知路径：

- 本地连接服务使用 Windows named pipe；
- Windows 远端控制/执行使用 framing，避免命令行长度和 EOF 问题；
- Windows 进程身份查询可能涉及 PowerShell/CIM；当前代码已经做过每个进程生命周期只观测一次启动标识的优化；
- NTFS、Defender、索引器、OneDrive/网络盘会显著影响小文件 metadata 和 process start。

建议优先测量：

- named pipe 热请求 vs service/Host 启动；
- PowerShell/CIM 观测次数和耗时；
- 20,000 文件项目下 files_read/list/search 的 metadata P95；
- command output 细粒度高频时 CPU/RSS；
- Defender/OneDrive 开启和关闭的差异。

不要因为 Windows 进程启动慢就跨授权复用 Agent 进程；应复用同一会话内、相同授权和相同 runtime identity 的驻留进程。

### 5.3 Linux

已知路径：

- 本地服务使用 Unix socket；远端 CNS 使用 SSH/Unix socket/控制 daemon；
- remote control 已减少重复 SSH execution channel；
- Linux `/proc` owner 检查和 `fdatasync` 会进入 durable/retirement 热路径；
- NFS、overlayfs、容器磁盘和跨地域 SSH 的行为不能用本机 SSD 结果代替。

建议优先测量：

- Unix socket 热请求、SSH RTT、CNS control frame 和远端文件 I/O 分段；
- ext4/XFS、overlayfs、NFS 下 journal append、bundle hash、search；
- 多 runtime 并发时 `fdatasync` 争用和 event p99；
- 容量满时 retirement 对新启动的阻塞。

### 5.4 macOS

本轮没有发现与 Windows/Linux 同等置信度的常驻性能缺陷。macOS 原生 Host/bootstrap 已放在独立线程，帧读取有容量上限；停止流程的 25ms 轮询只发生在关闭路径。

仍应独立测量：

- Unix socket 和 Host IPC 热请求；
- APFS/外置盘/iCloud 目录的 metadata、search、bundle hash；
- Agent 原生进程冷/热启动和停止；
- 系统隐私权限首次提示对冷启动的影响；
- 关闭/取消 P95。

不要把“没有确认缺陷”误写成“macOS 已实测达到目标”；当前只是源码审查未找到同等高信心的常驻瓶颈。

## 6. 托管连接服务的维护降载

当前连接服务有：

- supervisor 每 2 秒检查 worker；
- worker 每秒 heartbeat；
- 默认每 10 秒做一次真实端到端只读 probe；
- 应用 lease 每 5 秒 heartbeat；
- 每连接内部 serialize；不同连接可并行维护；
- 最多 16 个连接 worker；
- 断线指数退避和有限重试。

这些机制是可靠性保证，不应直接删除。高价值优化是使用已有 `health_interval_ms` 做状态自适应：

- 活跃、刚恢复或 Owner 正在观察的连接：短间隔；
- 长时间稳定且无活跃消费者的连接：逐步退避到更长间隔；
- 连接事件、桌面重新可见、用户操作或网络恢复：立即恢复高频；
- host/ssh/tunnel/mcp/grant 五层状态仍分开报告。

还可把服务 IPC ready 与多连接 recovery 分离；服务先可查询，连接恢复按 2–3 个并发 worker 执行。探测是否应该启动短命 MCP 进程，必须用 Windows/Linux/macOS 的 CPU、进程数、失败发现 P95 做 A/B，不能只凭直觉改成低频。

## 7. CNS 局部重构建议

### 7.1 `BundleSnapshot`

责任：一次读取 bundle files，产生不可变 bytes/size/hash/version/control digest；在 `startDurable`、`prepareCns`、`RemoteRuntimeBundles.ensure` 间传递。

必须保留：

- node runtime identity；
- 完整 component set；
- 文件 stat/identity；
- 远端最终完整性 hash；
- execution user 和 root binding。

### 7.2 `DurableEventPipeline`

责任：append、有限 group commit、seq/offset、cursor、event fan-out、backpressure。

必须明确两类语义：

- ACK 前必须已经稳定落盘的 accepted/result/claim/关键状态；
- 允许在短窗口内批量刷盘的可重建中间事件。

group commit 只能在对应的 durable ACK/cursor 语义下推进；不能先 ACK 再把数据留在不稳定的内存队列。

### 7.3 `RetirementScheduler`

责任：idle runtime、control client、bundle 的引用判断、取消、并发上限、capacity reservation 和可恢复依赖保护。

建议：

- 用引用计数和最后使用状态，而非单纯按时间杀；
- 多个不相关 idle runtime 有界并行退休；
- 退休与新启动共享 reservation，避免容量竞态；
- owner 轮询使用分阶段/指数退避；
- active consumer、stage、pending request、recoverable durable turn、preparation flight 都继续保护。

### 7.4 批量本地工具 API

针对跨地域 Agent 最可能的用户感知瓶颈，应优先提供批量文件读/目录元数据/search/多文件 patch：

- 一次 request ID；
- 每项返回 hash、version、content/not_modified/error；
- 大结果分页或 artifact 引用；
- expected hash/version 保留；
- 已成功项不因其他项失败而自动重放；
- audit、审批和未知结果语义保持逐项可见。

这比直接优化 JSON stringify 更可能降低连续工具调用的跨地域 RTT。

## 8. “直接改 / 先测量 / 不要动”

### 直接改，优先级高

1. 大结果 `readChunk()` 改为按区间读取，避免完整 response 重读/重哈希。
2. `localList()`/`summary()` 用 JOIN 或批量 reconciliation 查询。
3. 连接服务多连接恢复使用 2–3 路有界并行，服务 IPC ready 与连接 recovery 分离。
4. 大 workspace search 使用有界 producer/consumer；files list 的身份检查使用有界并发。
5. `commands.ts` 输出收集使用 Buffer[]，达到上限后停止复制。
6. 为 bundle snapshot、durable event pipeline、retirement scheduler 建立内部责任边界和计数指标。

### 先测量，再决定

1. durable `fdatasync` group commit 的吞吐、恢复窗口和 event p99。
2. durable event 重复 parse/stringify、逐事件 framing 的 CPU/GC/RSS。
3. bundle snapshot 对 cold/warm/repair/concurrent start 的读取/hash 次数和 P95。
4. 共享 control socket 慢消费者是否阻塞普通 RPC。
5. stage 64KiB 顺序写是否受 RTT/远端磁盘限制。
6. 大图片 command 的峰值 RSS 和 event-loop pause。
7. observer 大 frame `Buffer.concat` 的复制成本。
8. bundle inventory/cleanup 对长期远端磁盘和维护 P95 的影响。
9. 连接探测频率、短命 MCP 进程和三平台空闲 CPU/磁盘写入。
10. Windows/Linux/macOS 文件系统、IPC、进程启动和关闭路径的真实 P95/P99。

### 不要为了性能直接动

- 完整组件 hash、执行 UID、root binding 和 lease；
- atomic publish、temporary file、command-last commit；
- unknown publication/start/commit 的“不自动重放”语义；
- runtime lane 保序和同目录互斥；
- durable owner、seq/offset、cursor 证明；
- 控制请求与事件流的背压；
- 本地 Host 的 grant、审批、审计和项目范围；
- 未确认活动引用就按时间删除 bundle、runtime、journal 或 client；
- 未测量就把所有控制方法改成无界并发；
- 把整个项目内容常驻复制到云端来换延迟；
- 强制所有线程使用 worktree。

## 9. 建议基准矩阵

### 平台与拓扑

```text
平台：Windows / Linux / macOS
本地拓扑：Host + local Agent
远端拓扑：同局域网 SSH / 跨地域 SSH / CNS daemon
文件系统：本地 SSD、网络盘/NFS/overlayfs、OneDrive/iCloud（独立标记）
```

### 状态与并发

```text
状态：cold / warm / reconnect / long-running
会话：1 / 4 / 16
客户端：单客户端 / 第二客户端接入同一线程 / 慢消费者
runtime：单 runtime / 多 runtime / capacity trim
```

### 操作与指标

```text
打开项目 → 首轮发送 → 首段输出 → 连续第二轮
读取 1/10/100 个文件 → search → 5/10 个文件修改 → 命令输出
历史 1,000/10,000 事件回放 → 断网 10s → 恢复 → cancel → close
```

记录：

- P50/P95/P99；
- CPU、RSS、GC pause、磁盘读写和进程数；
- 本地 syscall/SQLite statement 数；
- SSH/CNS 请求次数、bytes、queue/server/client elapsed；
- event backlog、socket writable length、fdatasync 次数；
- 首段、首 token、回复完成、cleanup 和恢复时间；
- 失败、取消、unknown 和重连结果。

### 验收原则

- 先建立 cold/warm 基线，再做单项 A/B。
- 不用模型响应时间替代 Host/CNS 性能证据。
- 不用单次平均值替代 P95/P99。
- 不把本地模拟 CLI、隔离服务器或单次真实服务器数据描述为普遍承诺。
- 改动后运行 `npm run check` 和受影响测试；远端/Host/前端分别构建，报告源码、构建和运行中加载状态。

## 10. 最终建议顺序

### 阶段 A：基准和 trace

统一 `trace_id/request_id/session_id/node_id/runtime_id`，补全本地 IO、SSH RTT、CNS queue/server、bytes、reused/shared、首段和 cleanup 指标。建立三平台和 cold/warm/reconnect 基线。

### 阶段 B：低风险热路径

先做：

- BundleSnapshot；
- 大结果按区间读取；
- Owner reconciliation 批量查询；
- Buffer[] 输出收集；
- 多连接恢复有界并行；
- 大 workspace search/list 的 producer/consumer 和有界 metadata 并发。

### 阶段 C：CNS 事件和资源维护

依据基准决定：

- event group commit；
- 重复 parse/stringify 消除；
- 有界 event frame 合并；
- retirement scheduler；
- inventory/cleanup 后台增量化；
- 慢消费者 channel/队列隔离。

### 阶段 D：批量工具和多客户端体验

补批量 read/search/patch、快照+cursor、第二客户端快速接入、慢消费者测试。worktree 作为工作流选项而非默认性能方案。

## 11. 最终判断

对当前常见场景“Windows 本地项目 + Linux 远端 CNS + 一个 Agent”而言，Crossnode 的架构已经具备接近本地 Agent 的性能基础，不需要整体推倒重来。它的主要性能成本来自跨网络工具往返、远端准备/恢复、durable event 强持久化、多层 JSON/Buffer 处理以及后台连接/资源维护；这些都可以在不改变权限和恢复语义的前提下局部优化。

如果目标是 T3 式的成熟体验，最值得追求的不是“每个函数更快”，而是：

```text
一次建立连接与准备
→ 复用 Agent/runtime/CNS
→ 本地批量执行工具
→ 快照 + 增量事件同步
→ 断线按 cursor/owner 恢复
→ 后台完成退休和清理
```

当前缺少的是统一、跨平台、多会话、长期运行的性能证据，而不是一个需要立即整体重构的单一架构缺陷。

本轮没有修改业务源码，没有运行新增基准，也没有声称 T3 的内部实现或性能数字。