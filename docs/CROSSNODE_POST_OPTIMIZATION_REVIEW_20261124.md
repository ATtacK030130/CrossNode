# Crossnode 优化后复审 · 2026-11-24

针对 `work` 当前源码，按用户实际会做的事检查了协作发送、长对话翻页、远端 Agent 操作本地文件、CNS 提交和恢复、团队取消。优先修三处会改变用户结果的问题：协作调用可能重复执行，聊天记录在翻页后出现缺口，大日志按工具给出的游标读取会漏字。最值得优先做的性能改动是侧栏刷新和长对话查询。两处都有随历史长度增长的额外工作，修复可在现有 TypeScript、SQLite 和 CNS 协议内完成。

## 修复顺序

| 顺序 | 用户操作 | 当前可观察的结果 |
|---|---|---|
| 1 · P1 | 协作胶囊发送后丢失回执，再次发送 | 同一份草稿生成新的调用 ID 和幂等键，满足准入条件时可启动第二次任务 |
| 2 · P1 | 加载了更早消息，然后收到新一轮 | 已经看过的一轮从当前聊天记录中消失 |
| 3 · P1 | 用 `files_read` 连续翻页读大日志 | 被截断行的后半段无法经返回的游标读到 |
| 4 · P2 | 搜索一个可正常读取的 UTF-16 文件 | 返回零命中，并把扫描计数报为零 |
| 5 · P2 | 展开较多旧会话，保持侧栏可见 | 40 条个人加 40 条团队旧会话，一次刷新增加 80 个详情 RPC |
| 6 · P2 | 在长对话中持续接收输出 | 请求最新 1 轮，后端仍取回整条会话路径的摘要行 |
| 7 · P2 | 接收远端 journal，或从持久化游标追赶 | 每帧重新读取历史轮次 ID 或完整分支路径来验证末轮 |
| 8 · P2 | 常驻池已满，同时新开两个会话 | 同一批容量缺口被重复计数，多关闭了可复用 worker |
| 9 · P2 | 在 CNS 控制连接轮换时发送 | 旧连接可能在暂存成功和登记暂存结果之间关闭，提交前发送失败 |
| 10 · P2 | 在团队任务提交模型前取消 | 已确认取消的任务被记为失败，并触发团队关注提示 |
| 11 · P2 | 断线后重取一个大文件工具结果的清单 | Host 从 SQLite 取出并解析全部响应块，再返回很小的清单 |

P1 优先处理重复执行或无提示的内容遗漏；P2 中建议先修第 4–7 项，覆盖搜索、查看列表和持续对话。以下数字是当前实现的工作量或隔离夹具结果。耗时、内存和跨网收益需要端到端测量。

## 会影响结果的三条路径

### 1. 协作胶囊恢复时没有沿用原调用身份

普通聊天的内联恢复栏只选取 `conversations.send`。协作走 `conversations.calls.send`，但全局待确认托盘又过滤掉当前活动会话的请求。发送失败时胶囊草稿保留，点发送会重新生成 `batch_id`、每个调用的 `id` 和 `idempotency_key`。Coordinator 以调用 ID 或幂等键查重，已有任务仍忙时可拒绝新任务，一旦空闲则可接受它。隔离夹具确认了两次发送产生不同身份；未向真实模型重复发单。[草稿发送](../packages/workbench/src/sessions/ConversationDetail.tsx:1486) · [内联恢复](../packages/workbench/src/sessions/ConversationDetail.tsx:617) · [全局托盘](../packages/workbench/src/view-shell.tsx:867) · [服务端判重](../packages/coordinator/src/conversation-calls.ts:490)

**建议与验收**　第一次点击时保存整个协作批次。结果待确认时，按原调用 ID 查询已有记录，对仍需确认的请求沿用原参数和键。模拟服务端已记账、客户端丢回复、切走再切回，点击核对或重试后只应有一个协作轮次。真正修改草稿并有意发起新任务时，再产生新身份。

### 2. 最新一页移动时会挤掉一条已加载历史

当前聊天把最新页和已加载的旧页合并。新轮次到达、最新 ID 变化时，前端整页替换最新 40 轮，旧页仍停在原位置。夹具先加载 1–60，再增加第 61 轮。旧页为 1–20，新页为 22–61，合并结果缺第 21 轮。此时更早历史已加载完，当前界面没有补这个缺口的入口。受影响的是显示，持久化消息还在。[后端页边界](../packages/coordinator/src/conversations.ts:1954) · [最新页替换](../packages/workbench/src/sessions/ConversationDetail.tsx:319) · [渲染合并](../packages/workbench/src/sessions/ConversationDetail.tsx:667)

**建议与验收**　在同一会话、同一分支的已加载区间中，保留从最新页滑出的记录，按 ID 更新重叠项。切换分支、重建消息范围时沿用现有清空逻辑。测试追加一轮、多轮和后台补刷，均应连续显示，读者向上滚动的位置应保持稳定。

### 3. 大文件行内截断，下一页却从下一行开始

超过 2 MiB 的文本走独立的流式行读取分支。若一行超出 `max_chars`，这次只返回能放下的前缀，同时把 `next_line` 设为当前行加一，`next_offset` 返回 `null`。该分支还拒绝 `start_offset`。临时日志第一行为 70,000 个字符，使用支持的最大窗口读回 65,536 个，按返回的续读位置会跳过剩余 4,464 个字符。构建日志、单行 JSON 和压缩后的文本都可能触发。[入口限制](../packages/p0-host/src/files.ts:419) · [截断](../packages/p0-host/src/files.ts:465) · [续读位置](../packages/p0-host/src/files.ts:515)

**建议与验收**　为大文件返回可从行中继续的游标，包括明确的偏移单位和文件版本校验。按游标拼接同一份文件，应逐字还原原文。覆盖 CRLF、非 ASCII、最后一行无换行和两页之间文件变化。当前工具另有行号装饰，验收原文时关闭该选项。

## 文件工具和工作台性能

### 4. 搜索把带 BOM 的 UTF-16 文本提前当成二进制

共享解码器已识别 UTF-16LE/BE 的 BOM。搜索却先检查前 8 KiB 中有没有零字节，遇到即跳过。夹具中的 UTF-16LE `notes.txt` 可被 `files_read` 解码，搜索其中的 `Release marker` 得到零命中、`files_scanned: 0`、`truncated: false`。从 Agent 的角度看，结果像一次完整的空搜索。Windows 项目中的旧配置和导出文件容易遇到。[BOM 解码](../packages/p0-host/src/files.ts:225) · [搜索过滤](../packages/p0-host/src/files.ts:1483)

**建议与验收**　让搜索和普通文本读取共用 BOM 优先的解码判断。增加 UTF-16LE、BE 和含 NUL 的二进制对照，在原有大小、忽略规则和扫描预算内校验命中与计数。

### 5. 展开旧侧栏后，后台轮询重新获取每一行的详情

侧栏首屏使用列表接口。向下翻页后，`reload` 对每一条旧记录发一次 `conversations.get` 或 `team_conversations.get`，可见文档每 12 秒触发一次，也可能被项目或系统变更触发。40 条个人和 40 条团队旧记录的夹具在一次刷新中产生 80 个额外详情调用。个人详情接口还对在线远端节点进入组件预热路径，CNS 可以合并准备任务，但详情读取和入口调用已经发生。当前 `projections.thread_shells` 存在，生产端仍从两个既有列表映射，还缺少该场景需要的旧页续读参数。[侧栏请求](../packages/workbench/src/sessions/ConversationSidebar.tsx:204) · [轮询](../packages/workbench/src/sessions/ConversationSidebar.tsx:249) · [预热入口](../packages/coordinator/src/backend-dispatch.ts:664) · [ThreadShell](../packages/coordinator/src/projection-store.ts:131)

**建议与验收**　让侧栏用可分页的轻量列表，或给已加载 ID 提供一条批量摘要刷新。实际点进会话时再触发详情和预热。用同样 80 条旧记录验收：单次刷新逐行详情调用为零，改名、归档、删除和列表顺序仍正确。

### 6. 前端只取最后一轮，Coordinator 仍读取整条消息路径

Workbench 流式刷新已会请求 `conversations.messages(limit: 1)`。后端先 `pathRows()` 读整条路径，再切片与投影。对 200 轮内存 SQLite 会话，隐式历史和已建立分支两种形态都实际返回 1 轮，但路径查询都取回 200 行。这是每次刷新时发生的成本；刷新节流会减少次数。[前端最新轮查询](../packages/workbench/src/sessions/ConversationDetail.tsx:319) · [路径查询](../packages/coordinator/src/conversations.ts:412) · [切片](../packages/coordinator/src/conversations.ts:1954)

**建议与验收**　隐式历史按现有会话与顺序索引直接取一页。显式分支先从所选分支确定所需 ID 区间，再查这部分行。测试 `limit: 1`、历史页 `before`、共享前缀和切换分支。检查数据库返回的摘要行数随页大小增长，同时保持缺失或无效游标的现有语义。

### 7. 远端每个持久化帧都重新读取历史来核对分支末端

远端 worker 已合并部分流式刷盘，本地 Coordinator 仍对每个前进的 journal cursor 调用 `durableBinding()`。这里只需要核对当前分支及末轮，却在隐式历史中取出所有轮次 ID，在显式分支中取出并解析整个 `path_json`。在 200 轮、100 个连续帧的内存数据库夹具中，隐式分支累计取回 **20,000 个轮次 ID**，显式分支读取 **100 次完整路径**。两者 cursor 均正确推进至 100。夹具用空投影回调隔离了绑定成本。[远端帧入口](../packages/coordinator/src/conversation-runtimes.ts:3070) · [绑定核对](../packages/coordinator/src/sessions.ts:481) · [事务与游标](../packages/coordinator/src/sessions.ts:597)

**建议与验收**　隐式路径通过倒序索引取最后一轮；显式分支在更新路径的同一事务维护可单查的末轮并兼容旧数据。仍须在每次提交时核对节点、授权、选中分支和末轮身份。分别测试热输出、重启回放、同末轮的另一分支，以及投影失败时游标回滚。第 6 项位于 UI 读取链，第 7 项位于持久化写入链，两处可独立验收。

## CNS、运行时和团队状态

### 8. 两个并发的容量回收会重复计算需要释放的名额

默认常驻容量为 8。新会话分别登记 reservation，然后各自调用 `trimResidentCapacity`。正在回收的 entry 会被其他调用跳过，但其即将释放的名额仍算入另一次调用的超额数。夹具放入 8 个空闲 worker 和 2 个新会话预留，用延迟完成的关闭操作模拟回收。两次并发 trim 实际挑中 4 个不同 worker；剩余常驻加预留为 6。下一次切回多关闭的两个会话会多付启动成本。[缺口计算与选取](../packages/coordinator/src/conversation-runtimes.ts:1066) · [新会话入口](../packages/coordinator/src/conversation-runtimes.ts:1823) · [现有并发测试](../tests/wave3-architecture-performance.test.ts:90)

**建议与验收**　让同一池共享一次正在进行的 trim，或在缺口中扣除已认领的回收名额；关闭失败后重新计算。8 个空闲加 2 个新预留，正常成功时应恰好关 2 个。另覆盖回收失败、目标会话收到新输入以及多个启动者同时等待。

### 9. 连接轮换会抢在暂存成功登记之前关掉原通道

暂存响应完成时，客户端先从 `pending` 删除请求并检查旧连接是否空闲。`stage()` 要等 Promise 恢复后才把 `stage_id` 登记为仍占用旧通道的资源。隔离双通道测试先让 `finish` 回复等待，另一请求触发正常轮换，再交付成功回复。旧连接随即关闭，`stage()` 报 `DISCONNECTED / not_sent`，本轮未进入 commit。现有测试覆盖了先拿到 `stage_id`、之后再轮换，两个顺序结果不同。适用于旧版 daemon 达到默认 60,000 请求阈值，或显式设置连接预算的部署。支持 `bounded_request_window` 的新版默认不按请求数轮换。[预算](../packages/coordinator/src/remote-control-client.ts:243) · [响应完成](../packages/coordinator/src/remote-control-client.ts:525) · [暂存登记](../packages/coordinator/src/remote-control-client.ts:719) · [已有测试](../tests/cns-design-optimizations.test.ts:456)

**建议与验收**　将 pending stage 到已登记 stage 的所有权转移放进同一次响应处理，之后再判断旧连接是否可关闭。将轮换分别放在 `finish` 回复之前和之后，两个用例都应允许在原通道恰好 commit 一次；真正断线时仍保留交付不确定性。

### 10. 团队在模型提交前接受取消，任务仍显示失败

`TeamService` 在授权或启动过程中复查取消状态，确认没有提交模型时返回 `rejected/CANCELLED`。调度器把全部 `rejected` 都记作 `failed`，并调用 `needsAttention`。当前调度器夹具在 launch 等待期间标记 `cancel_requested`，结果是 `state: failed`、`LAUNCH_REJECTED:CANCELLED`。这是旧报告 N5 在当前源码中的再次确认。[启动前复查](../packages/coordinator/src/team-service.ts:720) · [结果映射](../packages/coordinator/src/team-service.ts:789) · [调度器](../packages/coordinator/src/team-scheduler.ts:387)

**建议与验收**　依据持久化的用户取消状态和 `model_started: false` 确认正常取消，记录为 `cancelled`。同一测试中真正的配置拒绝继续产生关注提示，模型已启动或结果未知的情况沿用现有核对流程。

### 11. 工具的分块读取已生效，首次清单丢失后的恢复仍重读全量

已完成请求以原 ID 回到 Host 时，入口先走 `invoke()`，读取全部块、拼接并解析原响应，随后才通过 `describe()` 决定返回清单。在 loopback 夹具中，同一 `files_read` 重取的是一份 191 字节清单，SQLite 实际读出 4 块，共 420,332 字节。单独请求某一块时已能用索引直接读取。影响集中在第一次响应丢失或客户端恢复时，未发现工具重复执行。[Host 分发](../packages/p0-host/src/host.ts:1880) · [已完成回执](../packages/p0-host/src/durable-tool-receipts.ts:161) · [单块索引读取](../packages/p0-host/src/durable-tool-receipts.ts:125)

**建议与验收**　为已完成且可走分块协议的成功结果提供元数据快路径，保留 scope、请求摘要和响应状态校验。重取大清单应读取 0 个内容块；旧 inline 数据、错误回执和要求完整响应的调用者仍能获取原结果。

## 对上一轮规划的核对

- **CNS 与事件持久化。** 可重建增量的短窗口合并、关键帧和原生锚点屏障、BundleSnapshot 字节与摘要复用、连接代次、按运行时调度、回复优先级、stage 分块协商及增量组件清理都能在当前源码和定向测试中找到。第 8、9 项针对的是具体并发交接时序。[Journal](../packages/agent-host/src/durable-runtime.ts:223) · [快照](../packages/coordinator/src/runtime-bundle-version.ts:72) · [Wave 3](../tests/wave3-architecture-performance.test.ts) · [Wave 4](../tests/wave4-protocol-memory-pipeline.test.ts)
- **Host 与工具。** 已有逐文件范围、`if_none_match`、部分失败、批量 stat、搜索游标、Bridge 并发和分块回执。旧版等待队列异常清理、待核对计数也已有对应实现。第 3、4、11 项分别涉及大文件续读、文本编码和恢复入口。[工具回归](../tests/wave2-file-tools.test.ts) · [批次回归](../tests/batch1-performance-fixes.test.ts) · [调度器清理](../packages/coordinator/src/execution-scheduler.ts:151) · [待核对计数](../packages/coordinator/src/backend.ts:1986)
- **Workbench 与内嵌浏览器。** 已有 ThreadShell 投影、会话事件订阅、最新轮刷新，以及浏览器弹窗处理、终端预览来源和元素点选实现。第 2、5、6 项说明某些日常入口仍会丢失显示区间或放大读取量。浏览器三批方案已有代码和测试文件，本轮没有逐项操作桌面浏览器验收。[投影](../packages/coordinator/src/projection-store.ts:131) · [消息订阅](../packages/workbench/src/sessions/ConversationDetail.tsx:1026) · [弹窗](../packages/coordinator/src/browsers.ts:402) · [预览来源](../packages/coordinator/src/task-browsers.ts:561) · [元素点选](../packages/coordinator/src/browsers.ts:672)
- **旧报告 N2。** 从防御性代码审查看，预览事件订阅入口仍应检查目标资源所属项目。默认预览另开 fixture Host 和独立状态目录；本轮未建立生产项目数据可达的证据。建议将项目级订阅授权作为单独的验收项，以两项目隔离测试核对允许与拒绝的边界。[预览初始化](../packages/coordinator/src/frontend-preview.ts:212) · [订阅处理](../packages/workbench/server.ts:415) · [数据库位置](../packages/coordinator/src/backend.ts:466)

## 验证范围与平台判断

环境为 Windows 11、Node 24.19.0。`npm run check` 通过。直接运行当前源码的 8 个定向测试文件：Wave 2 后半、Wave 3、Wave 4 共 **17/17**；文件工具、第一批性能改动、durable turn 共 **60/60**；协作草稿与滚动共 **8/8**。合计 **85/85**。额外的内存 SQLite、进程内消息/调度夹具和 loopback Host 用于观察上述边界；双通道轮换用的是协议测试替身。未运行全量套件、真实云端模型或三平台性能矩阵。

工作区 `dist/native/workbench-host.mjs` 含 ThreadShell 方法相关标记，`dist/remote` 控制组件含 `stage_chunk_256k`、`control_response_priority`，远端 worker 含批次刷盘计数。`dist/workbench/chunks` 中也有协作发送的资源。这些证据只说明工作区存在带相应功能的产物。当前桌面进程、已安装副本和云端节点加载的版本未核对。本次只新增此报告。

**三平台下一轮最值得量的指标**：在 Windows、Linux、macOS 用同一份 200 轮会话和侧栏数据测翻页、最新轮更新与查询行数；在典型的 Windows 项目 + Linux Agent 拓扑上，用同一段持久化事件流测回放到界面可见的 P95/P99。独立记录 CNS `queue_ms/server_ms`、本地投影耗时和可见更新时间。对 Windows CNS 节点，observer 定期做同步的进程身份核对，原生 helper 和 PowerShell 回退路径应分别量事件循环延迟后再决定是否改异步。当前没有跨平台耗时或整套换栈收益的数据。[Windows observer](../packages/agent-host/src/durable-runtime-observer.ts:164) · [身份查询](../packages/agent-host/src/windows-control-platform.ts:218) · [项目验收目标](../PROJECT_DESIGN.md)
