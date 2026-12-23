# Crossnode 限制复核

日期：2026-10-30

2026-11-01 修订：独立 Codex/Claude 会话可共用档案并发；档案纯改名和其他 provider 未使用路径变化不阻断续聊。普通 `credentials.ts` 等源码可以正常访问；凭据存储文件、敏感目录和私钥仍受保护。文件权限/I/O 错误不再伪装成缺失；已记录命令的同键结果恢复不再依赖旧启动路径。SSH 可使用健康连接的空槽处理未派发请求，MCP 发现不再因未授权工具使总数超过 200 而整体拒绝。下文的静态清单和旧测试统计属于原审查时间点。

这份复核重新检查当前 checkout 中的执行权限、路径、输入输出、并发、会话生命周期、跨轮证据、浏览器、附件媒体、Skills/MCP/extensions、team/scheduler、节点、备份和恢复限制。它记录当前代码事实，不把自动测试、UI 显示或计划当成运行时保证。

## 复核范围和证据

- 只读检查 `packages/`、`scripts/` 和 `native/` 的版本化源码。没有访问服务器、项目运行目录、`.crossnode`、数据库、日志、环境文件、用户凭据或 token 文件。
- [静态候选清单](/D:/PythonCode/Agent/work/.scratch/restrictions-audit/inventory.json) 是 2026-10-30 生成的点时快照，记录每一条候选 guard 的 `path`、`line`、`kind`、原始 `lineText` 和当时的文件 SHA-256。随后源码发生改动时，清单自动视为 stale，必须重新生成；它是静态候选，不等价于每一条都是安全边界，注释和 UI 行也可能命中，需按语义解释。
- 清单本次包含 420 个源码文件、6247 条候选行：`explicit_rejection` 1899、`timeout_lifetime` 1314、`execution_policy` 1118、`schema_bound` 833、`transport_output` 574、`capacity_concurrency` 407、`pagination_window` 358、`path_credentials` 245。排除了依赖、`target`、`dist`、`build`、生成目录、`.scratch` 和声明/压缩文件。
- 版本库没有独立的 production Rust native executor；本次检查到的 native 源码是 `native/windows-executor`、`native/terminal-host`、`native/file-picker`、`native/desktop`。清单包含这些 native 源码，但排除 `native/**/target/**`；构建产物和运行时配置不作为证据。

## 结论摘要

## 本轮已移除的无效阻塞

- 同一会话后续 turn 可以读取前序 turn 的只读操作证据；范围仍限定在同项目、同会话、当前分支祖先和 context reset 边界内。
- 已确认的后台命令会等待终态后由服务端续接原生会话；不重复启动命令、不恢复旧历史任务，且没有固定 4 轮上限。用户新消息、停止、撤销、删除、分支或配置变化会取消续接。
- 文件写入不再因为项目里存在任意运行命令而整体失败：读命令和不相关的受控写入可以并行；依赖清单/lockfile/node_modules、未知副作用命令和未决结果仍按实际冲突处理。
- `commands_status(wait_ms)` 的 Bridge HTTP 窗口与后端等待时间对齐；工具回执会以轻量事件进入时间线，前端按操作号、幂等键和文件路径归并，不在没有证据时猜成功。
- Host 命令槽从硬编码改为 `hostConfig.command_slots`（默认 2，1–64），并在 `workspace_info` 返回容量和余量。

| 范围 | 当前真实限制 | 可配置性 | 本轮状态 |
|---|---|---|---|
| Crossnode grant | grant 绑定 workspace、session、token hash、模式、命令 profile、browser/artifact/visual scope；过期、撤销和 lease 失效拒绝 | Owner/会话设置可选范围；Agent 不能扩权 | 保留 |
| 原生权限 | Claude 原生模式与 Crossnode grant 分开；Codex/DSH 以 sandbox + approval policy 双轴校验；Claude 无原生模式时使用 restricted、strict MCP 和 `mcp__crossnode__*` | 选定 profile/turn 可配置，但必须经 provider 校验 | 保留；避免把两套审批合成一套 |
| 旧操作只读 | 当前 turn 只能读取同 project、同 conversation、当前 branch 的祖先 operation；`context_reset` 截断更早历史；source 正常结束/丢失/Host 关闭可读，用户主动撤销不可读 | 不由 Agent 配置 | 已接线并测试 |
| 命令 | 显式绝对 executable/argv，shell=false；Host 默认 2 个命令槽；profile timeout 可为 null；输出按 profile 封顶 | `hostConfig.command_slots` 可按节点设为 1–64；命令 profile 可由 Owner 配置 | 已去除无关写入阻塞；scheduler 仍需读取 Host 实际容量 |
| 写入并发 | workspace busy、未核对状态和受控写冲突会阻断；读命令可识别，unknown write 默认阻断；full_access unknown write 只允许 hash 保护的乐观路径 | full_access 和命令分类影响决策 | 本轮已调整并保留风险标记 |
| 路径/文件 | workspace 根目录真实目录、身份/realpath 检查；目标文件检查链接、特殊文件、敏感文件、ADS/设备名和越界；普通文本读 2 MiB | `readRange` 可分页，但底层普通 read 仍受 2 MiB | 路径安全保留；读取容量待流式接口 |
| 会话/队列 | scheduler 默认 global 4/node 2/provider 2/project 2，队列 256；runtime residency 默认 8；team 默认同队 2 个并发、40 jobs、8 supervisor rounds | Owner 可改 scheduler/team policy 范围 | 保留，多个层级不合并 |
| 会话时限 | session 默认 10 分钟，显式 null 无限；idle warning 默认 15 分钟且不自动终止；managed lease 5 分钟滚动，≤150 秒刷新 | 会话设置可配置 | 保留；无限总时长不代表无限单次资源 |
| 自动续接 | background continuation 等待已确认命令完成后持续续接；用户停止、新消息、撤销、分支、配置或未知结果会终止 | 无固定轮数上限；goal 自身仍可有用户设定轮数 | 本轮已移除固定 4 轮限制 |
| 浏览器/视觉 | task service 同源；public web 仅 HTTP(S) 公网，阻断私网、下载、弹窗、service worker、跨 origin WS；visual 仅已授予公开 HTTPS origin、每次单 capture | target/grant 可配置 origin、service ids、web_enabled | 保留 |
| 附件/图片 | Crossnode 每条消息最多 1500 文件、单项 20 MiB、总计 50 MiB；provider 图片上限取更小值；二进制是 artifact 引用 | provider/profile 可降低有效值 | 保留 |
| Skills/MCP/extensions | skill 路径/文件/总大小封顶；MCP 显式非 wildcard allow list、固定绝对 stdio 路径、HTTPS/loopback HTTP、独立 timeout/output cap；session snapshot 冻结，新增 allow 不追授 | Owner 配置 extension snapshot | 保留 |
| Team | member scope 必须显式 read；profile/session/project/job 绑定；旧 supervisor term、暂停、依赖、owner review 和未知结果都会阻断 | Team definition 可配置有限上限 | 保留 |
| 节点/SSH | host key SHA256 pin、绝对 remote root/node、无密码持久化；SSH pool 默认 3 connections × 8 channels、queue 256 | Owner 可改 node pool policy | 保留 |
| 备份/恢复 | busy/active/maintenance 禁止备份；manifest/hash、目录隔离；恢复到新目录，旧 grants 全部 revoke，不启动 runtime、不还原项目源码 | 目标路径可选但必须新目录 | 保留 |

## 1. 执行权限和审批

### 1.1 Crossnode grant 和 mode

依据：`packages/contracts/src/permissions.ts:5-43`、`packages/contracts/src/index.ts:387-408`、`packages/p0-host/src/host.ts:171-276`。

`read_only/ask/auto/full_access` 决定命令、编辑、浏览器和 MCP 的 Crossnode 范围。`permissionAuthorization` 为 read-only 清空 command profiles，其他模式才复制 Owner 允许的 profiles；`permissionRequiresApproval` 将审批工具集合和 configured resource policy 分开处理。Host 在认证时验证 token hash、撤销和过期；managed session 还验证内存 lease 的 session、完整 grant scope hash、5 分钟滚动期限。

这是**保留**的范围边界，不是建议删除的限制。`full_access` 只改变 Crossnode 命令/写入的授权路径，不给 Agent 签 grant、授 browser/artifact、读其他 project 或读其他 session 的能力。`read_only` 也不能通过 native provider 请求升级。

### 1.2 原生控制和旧的强制 MCP 限制

依据：`packages/agent-host/src/native-controls.ts:4-108`、`packages/agent-host/src/claude.ts:28-92`、`packages/agent-host/src/codex.ts:38-62,580-764`、`packages/agent-host/src/dsh.ts:35-98,157-318`。

- Claude 的 native control 只接受 provider 自己的 `default/acceptEdits/auto/dontAsk/bypassPermissions/plan`。没有 native control 的跨节点运行使用 `--restricted --permission-prompts none --strict-mcp-config --allowedTools mcp__crossnode__*`；`web_search=disabled` 会禁用 WebSearch/WebFetch。不能把 `crossnode_read_only` 当成 Claude 原生模式。
- Codex 对 sandbox 与 approval policy 同时发送，并验证 runtime 回执与请求一致；resume/turn 权限变更也要收到相同确认。Codex 配置里的 MCP/plugins 在无 native controls 时主动禁用。
- DSH 生成受控 home、`crossnodeGuard` 和 Crossnode-only profile；拒绝个人 home、外部 patch、`.env` 和未匹配的 provider。guard 是执行器检查，不是 prompt 提示；native tool 只有显式 native policy 才可放行。

这些是**保留**的“旧强制 MCP 限制”中仍然有效的部分：跨节点项目工作必须走 Crossnode；原生工具在 Agent 所在机运行，不能替代执行节点授权。当前没有证据证明任意 provider 的 native sandbox 可以隔离另一台机器上的 Crossnode command，因此不能放宽成“原生权限等价于项目权限”。

### 1.3 审批 double / 本轮审批修复边界

依据：`packages/p0-host/src/host.ts:302-346,389-486,553-610,1094-1177`、`packages/p0-host/src/command-conflicts.ts:257-273`、`packages/agent-host/src/native-approval.ts:15-31`。

原生审批只处理原生 tool request；Crossnode operation 仍由 Host grant、approval envelope、policy hash 和 operation id 校验。`NativeApprovalBroker` 拒绝 `ExitPlanMode` 和需要结构化用户回答的 `AskUserQuestion`，不会把一次“允许执行”伪装成用户回答。

本轮已调整的行为：

1. full_access 下，无法证明写入范围的 command 不再被 workspace blanket lock 直接挡住，而是进入 `optimistic:true` 的 hash 保护路径；事件会记录“command writes are not bounded”。
2. 非 full_access 下，unknown/lifecycle/shell-control-flow 的写命令仍然阻断；依赖安装涉及 package metadata、lockfile 或 dependency path 也仍阻断。hash 只检测 stale file content，不隔离命令副作用。
3. Owner approval 必须重新验证原始 operation 的 envelope、request hash、project/node/root identity 和 policy hash；旧的 legacy unknown 没有 owner revalidated 证据不能执行。

因此“允许 full_access unknown command”不等于取消审批、不等于取消 project lock、也不等于获得任意文件路径授权。对第三方 MCP，`effect_status=unknown` 仍会把 operation 记为 unknown，不能自动重试。

## 2. 路径、文件、命令和输出

### 2.1 文件路径和链接

依据：`packages/p0-host/src/files.ts:12-66,81-137,141-179`。

workspace 根必须是绝对、真实、非 symlink 的目录；Windows 下还检查 drive-letter、设备名和平台路径规则，其他平台接受对应的绝对路径。打开及每次 root check 都验证 `realpath` 和 workspace identity。相对路径最多 50 段，拒绝空段、`.`、`..`、尾随点/空格、Windows 设备名、ADS 字符，`.env/.git/.ssh/.aws/.azure/.crossnode`、credential、private key 和 `.pem/.key/.pfx/.p12`。目标文件会检查普通文件类型、链接和 hardlink；父级目录不宣称逐级 nlink 检查。解析后的目标必须仍在 workspace。

这些限制**保留**，因为它们阻止路径穿越和把项目工具变成凭据读取器。`commands_exec` 是明确的 execution-node command，不使用 Files 路径解析，要求 `shell:false` 并受项目命令沙箱模式控制（项目显式设置优先）：Linux/macOS 的 `ask`/`auto` 默认使用 `workspace_sandbox`，Windows 的 `ask`/`auto` 以及 `full_access`（含完全访问的 Swarm 成员）默认使用 `host_contained`（仅管理进程树并去掉多余系统特权，不隔离文件与网络，命令可写入当前账户有权限的任意位置；仅 `changes_apply` 等文件工具在 `ask`/`auto` 下修改工作区外文件仍需确认）。这个边界必须在产品说明中保持清楚。

### 2.2 文件读写、批量和搜索

依据：`packages/p0-host/src/files.ts:141-240,253-386,449-486`、`packages/contracts/src/index.ts:54-106,296-314`。

普通 read/readBytes 和 `readRange` 的底层文件上限是 2 MiB；range 单页最多 65536 UTF-16 code units，续读必须携带原 hash。batch read 最多 512 KiB；search 最多扫描 1000 个文件和 8 MiB，目录深度小于 20，ignore 规则总计 128 KiB。change 单文件 2 MiB、一个 changeset 总计 4 MiB、最多 10 files，replacements 最多 50 项；每次写入使用 expected hash/CAS。

“2 MiB text 和 read chunk”是当前内存/响应边界，不是路径安全边界，也不应被产品解释成项目文件的永久上限。当前 `readRange` 仍先调用受 2 MiB 限制的 `readBytes`；大于 2 MiB 的文本应使用 artifact/command。后续应提供带版本 hash 的受控 streaming handle；在该接口完成前不直接放大单次响应。

### 2.3 命令、超时和输出

依据：`packages/contracts/src/index.ts:326-370`、`packages/p0-host/src/commands.ts:42-190`、`packages/p0-host/src/node-command.ts:7-21`、`native/windows-executor/src/main.rs:45-108`。

- command executable、args、cwd 由 schema 限长，绝对 executable/cwd 必须存在；Node 环境只复制最小 PATH/SystemRoot/TEMP/LANG 等变量，不继承任意调用者环境。
- `CommandProfile.timeout_ms` 可为 null（不设置单命令 timer），否则 100ms–24h；`max_output_bytes` 1 KiB–1 MiB，stdout+stderr 共用 cap，超出只记 `truncated`。Windows 使用 Job Object kill-on-close；POSIX 使用 process group；没有通过保存 PID 杀进程的恢复路径。
- Host `Commands.start` 只有 **2 个并发 command slots**（`packages/p0-host/src/commands.ts:49`），是当前保留的实际限制。它与 coordinator `ExecutionScheduler` 的 global/node/provider/project admission 并不相同；scheduler 允许的 session 可能已 admitted，但 command 在 Host 仍返回 `BUSY`。这是未来需要统一配额语义的具体问题，不应写成“scheduler 已经覆盖命令并发”。
- command profile timeout null 只代表该命令没有单独 deadline；session 总时限、Host close、cancel、workspace unresolved mutation 和 process containment 仍可能结束它。外部 service 的 `max_duration_ms` 另有 1s–24h cap。

## 3. 会话、队列、配额和 cleanup

### 3.1 Coordinator scheduler 与 runtime residency

依据：`packages/coordinator/src/execution-scheduler.ts:7-23,72-118,140-219`、`packages/coordinator/src/conversation-runtimes.ts:168-180,351-380`。

ExecutionScheduler 默认 `global_limit=4`、`node_limit=2`、`provider_limit=2`、`project_limit=2`、`max_queue=256`，另按最近 15 秒 telemetry 做 memory reserve 256 MiB、estimated session 512 MiB、CPU pause 95%。策略可以由 Owner revisioned configure，队列满会 `QUEUE_FULL`，资源变化只影响尚未 admission 的 ticket。已 admitted 的 prompt/command 不会被 scheduler 驱逐或自动重放。

ConversationRuntimes 默认最多保留 8 个 idle runtime；活跃或 preparing runtime 不因 residency ceiling 被拒绝，idle runtime 按 idleAt 回收。相同 conversation 不允许并行 turn；DSH 同一 node/home 独占。这个 8 是进程 residency 上限，不是 model execution concurrency。

### 3.2 session 总时限、idle warning、lease

依据：`packages/agent-host/src/session-time-limit.ts:4-39`、`packages/coordinator/src/sessions.ts:90-110,1030-1063`、`packages/p0-host/src/host.ts:203-276`。

session 默认总时限 600000ms；显式 `timeout_ms:null` 表示不设 session 总时限，计时器使用分段 delay 防止 Node 超大 timeout 溢出。idle warning 默认 900000ms，等待审批和 active tool 不计为停滞；它只发 warning，不自动 kill。managed grant lease 在内存中 5 分钟滚动，剩余不超过 150 秒才 refresh，scope hash 改变或 Host 重启会失效/以 `session_lost` 撤销。

这是**可配置但不是无限资源**：命令、MCP、SSH、输出帧、浏览器和 runtime cleanup 各自仍有上限。无限 session 的实际风险是长期占用 scheduler/runtime/lease；future work 应在 UI 显示各层 deadline，而不是增加一个隐藏总时限。

### 3.3 cleanup 与未知结果

依据：`packages/coordinator/src/sessions.ts:430-470,1578-1620`、`packages/coordinator/src/conversation-runtimes.ts:1006-1020`、`packages/p0-host/src/host.ts:870-1085`。

取消先标记真实 session/operation，再 revoke grant、关闭 extension、停止 owned runtime；没有 live owned process handle 时不根据数据库 PID 杀进程。远端准备、DSH lease、remote secret cleanup 失败会记录 `cleanup.incomplete`/`cleanup_unconfirmed`，不能伪报 succeeded。Host close 会取消 live session、关闭 scheduler、关闭 runtime；重启时 active DB rows 进入 unknown 并 fenced。

这些限制**保留**。未解决操作 (`unknown/partial`) 会 fence 新 mutation，必须 owner reconciliation；这是可用性成本，也是避免盲目重放的安全边界。

### 3.4 自动后台续接

依据：`packages/coordinator/src/conversation-background.ts:25-36,188-230`。

后台 continuation 只从 terminal session 的已保存 `project_operations` 捕获 accepted/running command，确认每个 operation 属于原 grant、结果已终态且没有 owner stop/unknown；不会启动或重试旧 command。对同一已确认任务没有固定自动续接轮数；设置、profile、branch、删除状态变化、native context 不可用或 source grant 非正常结束都会取消续接。用户可以随时发送新消息或停止任务。

这里保留的是用户控制屏障，而不是隐藏次数上限。长任务会继续处理已确认的后台命令；UI 应显示等待、继续和取消状态，不把用户停止或配置变化写成模型失败。

## 4. 跨 turn 历史和授权

依据：`packages/coordinator/src/conversation-evidence.ts:27-157`、`packages/p0-host/src/host.ts:294-302`、`packages/coordinator/src/backend.ts:892-893`、`tests/conversation-evidence.test.ts`。

本轮已接线的只读策略每次动态查询：

1. current grant 必须已认证、未撤销、workspace 与 Host 一致；`conversation_turns.grant_id`、`agent_sessions.id/grant_id/project_id` 必须精确绑定 current session。
2. source operation 只从 Host `store.localGet(operationId)` 取得真实 grant；不信任 Claude native ID、用户 conversation id 或用户提供的 source grant。source 必须在同一 conversation 的唯一可信 turn 上。
3. current/source 必须同 project、同 provider、同 node、同 `profile_id`。同 profile 的 revision/model 改变允许**只读历史**，不继承旧执行权限；profile/provider/node 不一致、快照缺失或 malformed 均拒绝。
4. 只允许当前 selected branch path 上的祖先；切换 branch 立即生效，未来 turn、其他 branch、其他 conversation、team/standalone 无 conversation 归属均拒绝。
5. `context_reset=1` 是读取边界：后续 turn 仍可读 reset turn 及之后祖先，不能自动读取更早 operation receipts。历史数据不删除。
6. source `session_finished/session_lost/host_closed` 可只读；`owner_revoked/session_cancelled/task_cancelled/permission_changed/authorization_invalid/legacy_unknown` 拒绝。current grant 撤销由 Host 上层拒绝，不会被历史策略绕过。
7. 只读 hook 仅用于 `operations_get`/commands status/output/operations evidence；不能通过它 cancel、restore、approve、resume 或执行旧 operation。`changes_get` 若开放也必须是只读且不能转成 restore。

9 个隔离/分支/context reset/profile/revocation 测试通过。该限制是权限收窄而非历史删除；产品文案应明确“清上下文不删除记录，但自动历史注入从边界处截断”。

## 5. 浏览器、域、控制和视觉

### 5.1 task browser

依据：`packages/coordinator/src/task-browsers.ts:184-208,270-341`、`packages/coordinator/src/browsers.ts:206-323,400-430`、`packages/coordinator/src/browser-network.ts:31-68`、`packages/coordinator/src/browser-live.ts:120-128,306,696-706`。

service browser 的 URL 必须与已登记 service origin 相同；public web 只接受无 credential 的 HTTP/HTTPS 公网地址，阻断 localhost、`.local`、RFC1918/loopback/link-local/reserved。service worker、下载和弹窗关闭；service navigation 不能跨 origin，WebSocket 只允许同 host/协议。task `web_enabled=false` 禁止 Agent 公网标签；Owner 仍可操作。Agent 观察需要 read，打开/导航/输入需要 execute，并受 grant.browser_ids、service command profile 和 approval policy 限制。

交互输入队列最多 64，页面最多 4 个 live viewers，frame 2 MiB；snapshot compact/full 分别限制文本和元素数量。Native desktop browser 另外最多 16 surfaces、128 in-flight requests、frame 8 MiB/queued 16 MiB，并拒绝用户正在控制的 surface 输入。这些限制是实时资源保护，不应按“浏览器只读”理解为完整网络沙箱。

### 5.2 visual capture

依据：`packages/p0-host/src/visual.ts:39-56,75-149,184-213`、`packages/contracts/src/index.ts:229-239`。

visual origin 必须显式 grant、HTTPS、无 port/userinfo，并解析到 public IPv4；启动时 pinned DNS、`--no-proxy-server`、`MAP * ~NOTFOUND`、service worker block、跨 origin route block 和 popup close。单次 active capture 只有一个，整体 deadline 38s，DNS 5s、Chromium 15s、截图 10s；viewport/frame offsets/frames 有 schema cap。它是公开网页参考工具，不提供登录态，也不等于完整动效视频验收。

## 6. 附件、媒体和输出图像

依据：`packages/agent-host/src/image-input.ts:35-116`、`packages/coordinator/src/session-attachments.ts:20-64`、`packages/coordinator/src/artifacts.ts:10-20,48-90,122-150`、`packages/contracts/src/output-image.ts:3-24`、`packages/agent-host/src/output-images.ts:15-18,274-326`。

- Crossnode transport：最多 1500 attachments、每项 20 MiB、总计 50 MiB；artifact 文件只通过 project-scoped immutable ID 传递，不向 Agent 暴露任意本机路径。
- Provider image effective cap 取 native 与 transport 较小值：DSH 20 images/20 MiB each/200 MiB message，Codex 1500/512 MiB/512 MiB，Claude 100/10 MiB/32 MiB；Crossnode 最终仍限制到 1500/20 MiB/50 MiB。媒体类型通过 magic bytes/CRC/hash 验证，视频/PDF只作为文件引用，不宣称 native understanding。
- output images 每张 20 MiB、每 turn 100 MiB、最多 32 张；native image line/transport 另有 envelope buffer。超过上限终止该类输出并保留明确 truncation/error。
- character animation media 每项 20 MiB、存储 512 MiB、时长 120s、最多 3600 frames；sprite image/import 1 MiB，frame duration/geometry 另受 schema 约束。

这些数值是可解释的传输、内存和媒体解析上限，不是“可以随意删掉的 UI 限制”。需要更大文件时应走分块 artifact/独立上传协议，并逐层验证 native route，而不是只提高 schema `.max()`。

## 7. Skills、MCP 和 extensions

依据：`packages/extensions/src/contracts.ts:4-6,74-205,220-334`、`packages/extensions/src/mcp-runtime.ts:27-30,301-349,412-505,631-675`、`packages/extensions/src/registry.ts:137-172,278-350`、`packages/coordinator/src/extensions.ts:294-344,396-431`。

Skills：单 package 1 MiB、单 file 256 KiB、最多 128 files；要求根 `SKILL.md`，路径 normalized/NFC、relative、拒绝 `.env/.git/.ssh/.aws/.gnupg`、credentials、tokens、private keys、链接/父目录冲突。Skill 内容是资源，不自动执行。

MCP：stdio command/cwd 必须绝对路径，args 最多 128×4096 chars；环境只能引用经过过滤的键名；HTTP 只允许 HTTPS 或无 credentials/query/fragment 的 loopback HTTP；credential 通过 execution-node env reference，不存值。`allowed_tools` 必须显式、非 wildcard、最多 256；discovery 只保留并编译授权工具，发现过程受分页、大小和启动时限约束，message 2 MiB，arguments 256 KiB，result 1 MiB，schema 有独立上限；startup 100–120000ms、call 100–600000ms，默认 10s/30s。MCP allow snapshot 是 session authority，新增 allow 不追授，deny/archive/revoke 可立即关闭；MCP effect unknown 不重试。

这些限制**保留**，尤其是“owner_trusted”不是进程 sandbox 的声明。未来若需要任意 MCP，应增加真正的节点级沙箱/网络策略；不应靠放宽 wildcard、environment key 或 prompt 来假装隔离。

## 8. Team、scheduler 和 project writer

依据：`packages/teams/src/contracts.ts:8-83`、`packages/coordinator/src/team-scheduler.ts:268-327`、`packages/coordinator/src/team-service.ts:121-142,600-635,1511-1522`。

Team member scope 必须有 read，可选 execute/write，command/browser/artifact/visual IDs 必须是 project 中已知资源。默认 team limit 为 max_concurrent=2、max_jobs=40、max_supervisor_rounds=8，成员最多 32，scope/extension IDs 各有 256 上限。scheduler 检查依赖、同 member 单并发、DSH 共享 home 等真实运行资源互斥、同项目两个 writer 不并发、project open/fenced/write_busy；独立 Codex/Claude 会话可跨团队共用档案并发，旧 supervisor term 的 queued job 不会进入新 authority。

project 全局 writer lock 仍然是实际限制；read job 可在 writer busy 时继续，但 write/execute task 会等待或 fail。`availableSlots`、ExecutionScheduler queue 和 Host 两个 command slots 是三个不同层：目前不能把任意一个数字当成全局“剩余槽位”。这一点是未解决的可观测性/配额一致性问题，UI 应分别展示 admission、runtime residency、Host command slots 和 project writer。

## 9. 节点、SSH、远端安装和 secrets

依据：`packages/coordinator/src/nodes.ts:17-112`、`packages/coordinator/src/ssh-pool.ts:5-12,52-132,187-214`、`packages/coordinator/src/portable-node.ts:91-142`、`packages/coordinator/src/node-onboarding.ts:30-60,327-365,735-775`、`packages/connection-service/src/credential-vault.ts:245-260`。

Node 配置要求 host key `SHA256:` pin、合法 username、绝对 remote root/node/executables；private key path 不进入 public config/runtime hash。SSH pool 默认 min idle 1、max connections 3、每连接 8 channels、idle timeout 60s、queue timeout 30s、queue 256；control lane 保留一个 slot，避免长 PTY 吃掉所有控制通道。连接断开、host key mismatch、timeout/auth failure 会 fail closed；不会自动重放有副作用请求。

Portable runtime 下载有 metadata/archive/node/tar 的 100/160/384 MiB 上限和 180s bounded fetch，HTTPS、redirect error、hash manifest 验证；remote installer 使用 curl/wget 的 HTTPS-only、no redirect、10–30s metadata/180s payload timeout。Onboarding 修改 host identity、remote changes、saved credentials 都需要显式 confirmation；credential vault 文件必须 regular non-link file、nlink=1、最多 65536 bytes，DPAPI CurrentUser 保护；密码/passphrase 只在内存临时使用。

## 10. 备份、恢复和数据库一致性

依据：`packages/coordinator/src/backups.ts:26-70,100-211`、`packages/p0-host/src/store.ts:71-105`。

备份前所有 host 必须不 busy、无 running command、非 maintenance；随后设置 maintenance，SQLite backup 使用 WAL/FULL 和 busy_timeout 3000。manifest 明确不包含 project files/capability secrets，记录每个文件 hash/bytes，artifact 仅复制合法 `artifact_<id>` regular files。restore 必须到新目录、与 live project/state 不重叠，校验 manifest 和每个文件 hash；恢复后 runtime_directory 清空、所有旧 grants 插入 revoked，Host port=0、started=false，绝不重新启动 native runtime。

这些限制保留。备份仍可能包含 operation request、审批 envelope 和文件变化前版本（文档不能称为“加密备份”）；restore 是新的隔离 state，不是回滚 live project。SQLite `busy_timeout` 解决短暂锁等待，不是跨进程一致性或无限重试。

## 11. 当前未解决项和具体影响

1. **Host command capacity 与 scheduler admission 不统一**：session 可能已 admitted 但 command 仍 BUSY；`hostConfig.command_slots` 已可按节点设定，下一步应把实际余量接入 admission/UI，而不是增加无界并发。
2. **普通文本大于 2 MiB 无真正 streaming read**：`readRange` 仍先整读；需要 versioned streaming handle/offset protocol。
3. **无限 session 的资源可见性不足**：`timeout_ms:null` 合法，但 runtime residency、scheduler slots、SSH lease、单次 command/MCP deadline 分散展示；需要统一 runtime budget view。
4. **project writer / team / scheduler / Host busy 是多层锁**：它们分别保护不同事实，但错误可能都是 BUSY；需要把 lock owner、layer、retryability 结构化返回。
5. **容量层仍需统一**：`commands_status.wait_ms` 的 Bridge 传输窗口已按 `wait_ms + 5s` 对齐，并有长轮询回归；Host 的 2 个命令槽仍与 scheduler admission 分开。应把 Host slot 余量暴露给 admission/UI，并允许按节点资源配置，而不是让已 admitted 的 session 再收到笼统 BUSY。
6. **full_access 与 host_contained 不隔离文件与网络**：hash 只检测文件版本冲突，`host_contained`（Windows 上 `ask`/`auto` 及全平台 `full_access`、含完全访问的 Swarm 成员的默认模式）只管理进程树并去掉多余系统特权，不限制命令对工作区外路径、网络或副作用的访问；需要隔离时应在项目设置中显式启用 `workspace_sandbox` 或 `strict_offline`（项目显式设置优先于权限模式默认值）。
7. **浏览器“公网”不等于网站安全**：公网 origin、同源和私网阻断已实现，但页面内容、第三方脚本和外部服务仍是不可信输入；不能把截图/页面成功当成业务验收。
8. **provider 官方媒体/模型限制有 route drift**：代码保守取 provider 与 Crossnode 的较小值，但真实 subscription/relay 上限仍需实际 provider 验证；文档应继续区分 transport cap 与 model capability。
9. **远端 recovery 仍依赖未知状态**：cleanup/SSH/remote runtime 失败会保留 unknown/fenced；没有证据时不能自动重放或声称命令未执行。
10. **native/desktop release acceptance 不是源码 guard 的替代**：native browser/terminal 有额外 frame、queue、viewer、Job Object 限制，但完整桌面运行路径仍需实际构建/验收；不要把静态清单当桌面验收通过。

## 12. 安全不变量与可调运行预算

以下安全不变量不应为了减少用户等待而删除：

- token/grant/session/project/node 的精确绑定、撤销和 expiry；
- workspace root identity、realpath、目标文件的 symlink/hardlink、敏感文件和 Windows 设备名检查；
- operation idempotency、request hash、approval envelope、unknown/partial fence；
- branch ancestor、context reset、source revocation 和 current-turn historical read policy；
- shell=false、绝对 command、Job Object/process group 和不可凭 PID 恢复；
- browser origin/private-network/service-worker/download/popup/WS 限制；
- attachment/MCP/skill/output/media 的校验、总预算和 timeout 机制；具体 byte/count 默认值属于运行预算，可按节点/provider 协商或通过分块 artifact 扩展；
- team supervisor term、member/真实共享 runtime/project writer 和 owner review；
- host key pin、credential reference-only、backup manifest/hash、restore 全部旧 grant revoke。

以下是可调运行预算，应在 Owner/节点设置和 UI 中明确显示，而不是把失败都写成权限拒绝：Host command slots、scheduler/team 默认并发和队列、session 默认时限、SSH pool、浏览器 viewers/frames、MCP discovery/result、附件与输出大小。调整这些预算时仍需保留 backpressure、超时、内存/CPU观测和 owner stop。

本轮实现已经修改 Host、Coordinator、Bridge 和 Workbench：历史只读证据、后台续接、命令冲突判断、工具回执时间线和长轮询传输窗口均已更新。本文档与静态清单只描述当前源码事实；桌面产物仍需退出占用进程后重新构建并重启验收。
