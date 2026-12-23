# 01 会话续接与运行时兼容

> 适用范围：决定“旧对话还能不能续接、能不能自动重发、从哪里分支”的全部逻辑。主要文件：
> - `packages/coordinator/src/` 下的 `runtime-compatibility.ts`、`runtime-compatibility-reader.ts`、`agent-runtime.ts`、`session-recovery.ts`、`conversation-branches.ts`、`conversation-forks.ts`、`session-fork.ts`
> - `packages/agent-host/src/` 下的 `codex-config-binding.ts`、`dsh-resume-compatibility.ts`、`runtime-compatibility-runner.ts`、`runtime-config-stamp.ts`
>
> 通用原则见 [README](README.md) 第 3 节。本模块最容易违反的是 G2（用表面特征判断）、G3（把版本变化当身份变化）和 G12（不兼容旧数据）。

## 1. 本模块的判据：什么才算“换了运行环境”

**参与绑定。** 下列内容发生变化时，可以拒绝续接或要求确认：

- provider。
- `profile_id` 只绑定压缩轮、Swarm/编队成员、插话、后台续跑等沿用旧授权的场景。用户主动发起的普通续接可以换档案（RS-13）。
- 执行节点和它的运行身份：主机、端口、SSH 账号、执行用户、主机指纹。主机密钥轮换有单独的处理，见第 4 节。
- 可执行程序的真实启动目标和启动参数。区分主动保存受管理 CLI 的路径与程序自行寻找替代目标。
- 账号目录（account home）和凭据引用（环境变量键、DSH connection）。比较的是配置，不验证当前登录的是哪个账号：同一目录里换登录账号不拦（RS-13）。
- 权限相关配置，包括 `approval_policy` 和沙箱。
- 端点和路由，例如 `base_url`，以及 DSH 在节点上解析出的实际 connection/model 指纹。
- 生效的环境变量键。
- 可执行的配置项：`notify`、命令、`mcp_servers`、provider 定义。
- **未知配置项。** 不认识的一律保守地计入。

**不参与绑定。** 下列内容变化时应静默放行：

- 档案的 revision 和保存时间。
- 配置文件的格式：注释、空白、键顺序，以及引用顺序（`environment_keys` 先排序再比较）。
- 偏好类项目：推理强度（`model_reasoning_*`）、`service_tier`、`model_verbosity`、`personality`、上下文窗口、自动压缩阈值、`[tui]` 主题、`[notice]` 提示开关。
- Codex 自己追加的 `[projects.*]`，前提是该节只包含 `trust_level`。
- 档案的名称、显示名和描述。
- Windows 本机 Codex 同一档案向前保存时，隐式使用默认 `.codex` 后显式绑定同一目录和摘要，不算换账号。无额外参数且目录一致时，允许从本用户 OpenAI Codex 版本目录迁到已保存的 Crossnode Codex CLI 目录，以及这些受管理目录间的版本迁移。不得据此自行替换启动文件。
- Windows Store 官方 Codex 通知程序在受保护安装根下仅包版本变化，包身份、架构、程序相对路径和参数不变。旧摘要须能由旧版本号完整复算，版本号线索本身不能用于放行。
- 基础层的 `model`。具名 overlay 里指定的 `model` 仍然参与绑定。
- 单轮/默认运行偏好项：`web_search`、`max_turns`（无论通过会话级 `runtime_options` 切换，还是修改 Agent 档案默认值，均不改变原生会话存储或账号身份，应静默放行；Claude/Codex 切换 `web_search` 时由常驻进程指纹触发重启并续接原会话）。
- 档案级及会话级推理控制项：在 `allowInferenceChange` 放行下（所有基于 Agent 档案发起的续接默认放行），`model`、`reasoning_effort`、`subagent_policy` 变更不阻断续接；DSH 跨路由切换仍保留 `allowInferenceChange && allowProviderChange` 双闸及语义证据校验（RS-8）。
- 展示与只读/辅助会话状态（原生标题读取 `conversationMetadata`、原生 MCP 状态检查 `ConversationMcp`、Codex 权限展示 `codexPermissionState`）仅校验会话身份修订（`matchesSessionIdentityRevision`），不因 `model`/`reasoning_effort`/`subagent_policy`/`web_search`/`max_turns` 偏好修改而失效。
- 同一安装根目录下的版本化目录与稳定启动器之间的切换（Claude 自动更新属于这种情况）。

要新增或调整上面两张清单时，先改本节，再改代码。

## 2. 规则

### RS-1 摘要只覆盖语义，不覆盖字节
- 要求：先解析配置，再规范化（表键排序、数组保持原序、区分 TOML 类型），剔除偏好字段后取摘要。
- 反例：对整个 `config.toml` 的原始字节取 sha256。
- 正例：`codex-config-binding.ts` 的 v2 语义摘要。

### RS-2 偏好字段按白名单剔除，未知键保留
- 要求：只剔除“已经确认是偏好”的键，其余全部保留在摘要里。不认识的键按保守处理。
- 反例：反过来只比较几个“已知重要”的键。这样会把上游新增的执行类配置（比如新的命令钩子）静默放过，变成欠防御。

### RS-3 同一个 id 加上 revision 递增，就是同一配置的后续版本
- 只适用于同一档案。不同档案的 revision 没有先后关系，摘要必须本来就相同。
- 要求：同一 provider、同一 `profile_id`、当前 revision 大于快照里的 revision 时，把旧摘要当作同一配置的旧版本。
- 只修改用于比较的临时副本，不改写持久化的快照。
- revision 倒序不适用这条规则，仍然拒绝。
- 正例：`runtime-compatibility.ts` 的 `alignSavedCodexPin`。

### RS-4 补全不是变更
- 要求：字段从 `null` 变成确定值，或从隐式变成显式时，先判断这是不是“同一对象的确定化”。满足确定化条件的放行。
- 案例：插话触发 `ensureBranch()` 后，`branch_id: null` 变成 `branch-original-*`。只有同时满足以下条件才当作同一个 owner：无父分支、没有其他分支、路径一致、最后一轮仍是当前运行、其余绑定字段完全一致。详见 `docs/INTERJECTION_BRANCH_IDENTITY_20261111.md`。
- 不适用：字段从一个确定值变成另一个确定值。

### RS-5 比较实际生效的内容，不比较引用名
- 要求：路由、安装、节点这类“引用”，要在执行节点上解析成实际生效的对象后再比较。
- 正例：
  - DSH 比较的是 `connection_hash`、`model_hash` 和生效的 env key，不比较路由名。`name`、`displayName`、`description` 不进入摘要。
  - Claude 的可执行路径不同但安装根相同，且两边都没有启动参数时，当作同一安装（`managedAgentInstallation`）。
  - 节点运行哈希不同时，如果当前配置哈希能验证，就当作同一节点（`nodeRuntimeMatches`）。

### RS-6 改格式时旧格式必须继续可用，但只接受能证明是“前身”的数据
- 要求：摘要算法或快照格式升级后，旧格式必须仍能匹配。如果旧数据和当前状态之间只有“已知的无害追加”，也要接受。
- 正例：Codex v1 字节摘要仍然有效。“旧文件末尾追加若干条 `[projects.*]` 信任记录”的情况，先用增量哈希逐点校验前缀，再用语义层确认一致。
- DSH 旧快照里只有 `provider_sha256`。只有能复算出同一指纹时才迁移，否则返回 `null`，不改写任何已存设置（`restoreLegacyDshResumeEvidence`）。

### RS-7 解析失败时退回旧的判断方式
- 要求：TOML 或 JSON 解析失败时，退回原来的字节摘要。既不放宽，也不新增拦截。
- 报错信息里不能带用户配置的原文。解析器抛出的异常不要直接向外传。

### RS-8 缺证据时可以 fail-closed，但必须有补证据的渠道
- 要求：要求证据的拒绝（如 `DSH_EVIDENCE_REQUIRED`）必须配一个可以自动或手动补采证据的入口。不能让用户只剩“新建上下文”这一条路。
- 换路由需要 `allowInferenceChange` 和 `allowProviderChange` 两个显式选项同时为真。这是有意设计的双闸，不要合并成一个。

### RS-9 只要能找到属于这个对话的原生会话，用户就能续聊
- 要求：用户主动发消息时，只有三类情况可以拦截续接：
  1. 找不到确定属于自己的原生会话。包括没有会话编号、CLI 明确说不存在（`NATIVE_SESSION_NOT_FOUND`），以及编号对不上（`NATIVE_SESSION_MISMATCH`）。
  2. 还不能证明旧进程已停止。两个进程同时写一个会话会损坏它。
  3. 仍有命令在运行，或审批还没处理。
- 其余查不清的事（中断原因、消息是否送达、原生写入是否完成、Host 操作结果为 `unknown`/`partial`）写进 `recovery.unconfirmed` 或 `context_recovery.reason`，告诉用户，不拦截。原始证据照常保留。
- 不自动重发、不自动重做。自动续接（审批、后台命令、排队消息、goal）遇到结果未知的轮次仍然停下，只有用户的新消息能恢复。
- 普通消息没拿到会话编号就中断时，沿已接受的 `resume_from` 接回父会话，但不把父会话编号写到这条消息上。
- 未确认送达的插话在用户继续后记 `acknowledged_at`，状态仍是 `unknown`。不要改成已送达或已拒绝。
- “会话不存在”只认 CLI 的明确答复，其他报错不能当作会话丢失，更不能因此静默新建会话。
- Codex 服务端明确返回 `invalid_encrypted_content` 时报 `NATIVE_CONTEXT_UNREADABLE`。会话仍在，保留编号，不拦截下一条消息；可切回原账号或服务商后重试，或由用户改用新上下文。只认结构化 code，不按文字匹配，也不断言一定是换了账号。
- 分支消息没拿到会话编号就中断时，用户的新消息按已记录的来源和边界重新 fork；已有新会话编号或 materialized 会话时接回它。绝不 resume 来源会话，那会把分支内容写进原对话。CLI 明确拒绝过的分支点不重复提交，系统自动续接也不触发重新 fork。
- 下面的分类只决定要不要写“部分操作未确认”：
- 下列调用不应让整段会话变成 `unconfirmed`：
  - 只读工具。判定依据是 `mcp_crossnode_<op>` 中的 `<op>` 精确属于 `readOnlyOperations`。
  - 被 Crossnode 权限门拦下的调用（`native_permission_blocked/cancelled`）。
- 工具名按 `[sessionId, toolCallId]` 记住首次宣告的名字。后续的 update 没带名字时，仍能识别出来。
- 同一个 id 前后出现不同名字时，降为未知，防止改名借用只读身份。
- 正例：`session-recovery.ts`。

### RS-10 维护轮不是用户输入
- 要求：`control:compact`、`resume_from` 这类维护轮不作为分支或重发的锚点。
- 案例：压缩轮被当成 `fork_from`，云端找不到锚点，报 `NATIVE_FORK_UNAVAILABLE`。详见 `docs/RESEND_COMPACTION_BOUNDARY_20261113.md`。

### RS-11 新增 runtime 字段时，必须登记它是否参与绑定
- 现状：`runtime-compatibility.ts` 的 `binding()` 遇到 `runtimeFieldsV1` 以外的字段时会报 `UNSUPPORTED_COMPATIBILITY_VERSION`。这是有意为之，防止旧版本静默忽略新的执行字段。
- 要求：
  - 纯偏好字段不要放进 runtime 快照。否则用户回退到旧版本后，会因为一个偏好字段而续接不了整段对话。
  - 新增执行字段时，在 `binding()` 和本文件第 1 节同步登记。

### RS-12 改比较逻辑前后，都用真实快照做只读回放
- 拿真实对话最近几次成功运行时的配置快照，分别在修改前和修改后回放。
- 不改写历史，也不向模型发消息。
- 人造的数据很难碰到“重新保存同一配置”这类问题。

### RS-13 续接看会话在不在，不看登录的是哪个账号
- 账号决定付费和权限，不决定会话属于谁。不要新增“账号是否变化”的前置检查：账号不同不代表读不了，账号相同也可能读不了。服务端拒绝时再按 RS-9 提示。
- 用户主动续接时可以换 Agent 档案，条件是同一 provider、同一节点、同一会话目录，且其余执行配置按现有规则兼容（`allowProfileChange`）。权限和模型以新档案为准，不继承旧档案的授权和模型选择。
- 目录按实际生效的位置比较。本机省略的默认目录可以补齐；远程节点的默认目录不能用本机推断，确定不了就拦。
- 目录不同时仍拦，提示“这个会话保存在另一个账号目录”（`session_store`），不笼统说配置变了，也不显示完整路径。

## 3. 必须保留的防线

- 下列情况仍然拒绝续接：换了 `home` 等会话目录、压缩轮和 Swarm/编队成员换了 profile、同一 profile 的 revision 倒序、缺少摘要、快照被篡改（`exactHashMatches` 或 `binding_hash` 复算不等）。
- 下列变化仍然报 `NATIVE_CONFIG_CHANGED`：改 `base_url`、添加或替换 `notify` 命令、改变参数（仅上述官方版本目录变化除外）、改 `approval_policy`、新增 `mcp_servers`、出现未知键、TOML 损坏。
- `NATIVE_SESSION_MISMATCH`：会话 ID 不同会导致上下文串线，必须保留。
- 旧进程的停止证明，以及运行中命令和待审批的拦截（RS-9 第 2、3 类）。不认识的操作状态按仍在运行处理。
- 恢复分类的保守默认：数据被截断、payload 不是对象、解析失败、缺少 `sessionId`、未被权限门拦下的 `failed` 调用，都算 `unconfirmed`。它只影响提示，不影响续聊。
- 下列变化仍然报 `VERSION_CONFLICT`：真实的分支切换、新轮次，以及 grant、profile、node、lease、native ID 任一变化。
- 同一 profile 的 revision 或 model 变了以后，允许只读历史，但不继承旧的执行权限。详见 `docs/RESTRICTIONS_REVIEW.md`。

## 4. 已修复案例

| 现象 | 位置 | 原写法 | 修复 | 来源 |
|---|---|---|---|---|
| Store 升级后普通聊天和 Swarm 同时失败，较早的默认档案无法续接 | `codex-config-binding.ts`、`runtime-compatibility.ts` | 把通知程序的包版本、默认目录显式化和已保存的 CLI 升级当成身份变化 | 仅对齐确认过的版本路径和同一默认目录。保留命令、参数、跨账号和快照校验 | 2026-12-13，`tests/native-agent-config.test.ts`、`tests/codex-runtime-update-recovery.test.ts` |
| 重新保存同一份 Codex 档案后，旧对话报 `AGENT_PROFILE_CHANGED` | `runtime-compatibility.ts`、`agent-runtime.ts` | 档案每保存一次 revision 就变，摘要也跟着变 | `alignSavedCodexPin`（RS-3） | 提交 `82c76e9`，发布于 v0.3.1 |
| 注释、空白、信任记录或偏好一变，续接就失效 | `codex-config-binding.ts` | 对原始字节取哈希 | v2 语义摘要，并兼容 v1（RS-1、RS-6） | 同上 |
| Claude 自动更新后可执行路径变了，报 `RUNTIME_CHANGED` | `runtime-compatibility.ts` | 直接比较 `executable` 字符串 | 安装根相同且无启动参数时对齐（RS-5） | 代码注释 |
| 节点配置重新保存或主机密钥轮换后，旧会话全部失效 | `nodeRuntimeMatches` | 哈希不同就拒绝 | 当前哈希可验证时当作同一节点 | `tests/host-key-rotation-continuity.test.ts` |
| 插话以后报 `VERSION_CONFLICT: Durable turn owner changed` | 持久运行的 owner | `branch_id` 从 `null` 变成 `branch-original-*` 被当作换了 owner | 确定化时放行（RS-4） | `docs/INTERJECTION_BRANCH_IDENTITY_20261111.md` |
| 压缩之后重发，报 `NATIVE_FORK_UNAVAILABLE` | `resumeBoundary()` | 压缩轮被当成用户输入的分支点 | 排除维护轮（RS-10） | `docs/RESEND_COMPACTION_BOUNDARY_20261113.md` |
| 一次被权限门拒绝的调用，让整段会话“无法恢复” | `session-recovery.ts` | 只要出现 `failed` 就是 `unconfirmed` | 只读调用和被门拦下的调用不计为副作用（RS-9） | `docs/ANTIGRAVITY_SESSION_COMPAT_REVIEW_20261123.md` |
| 档案只改了名字、或别的 provider 用不到的路径变了，就不能续聊 | 续接比较 | 整份档案参与比较 | 不再阻断 | `docs/RESTRICTIONS_REVIEW.md` |
| agy 档案补齐默认目录后无法续接 | `runtime-compatibility.ts` | 比较省略值和显式值 | 先验证原始快照及 v1 摘要，仅在比较副本补齐默认应用目录。更换目录仍拒绝 | 2026-12-13，`tests/runtime-compatibility.test.ts` |
| 修改 Agent 档案默认联网搜索（`web_search`）、`max_turns` 或默认模型/推理强度后，旧会话报 `AGENT_PROFILE_CHANGED: 运行设置` 无法续接，且原生标题/MCP 状态一并失效 | `runtime-compatibility.ts`、`sessions.ts`、`inference-options.ts`、`agent-profiles.ts` | `web_search` 仅在会话级显式覆盖时放行，`max_turns` 从未放行，无 `runtime_options` 时档案默认推理参数也不放行；标题/MCP 用 `matchesExecutionRevision` 拦截偏好修改 | 在比较副本中无条件剔除 `web_search` 与 `max_turns`（保留历史快照哈希校验）；基于档案续接默认启用 `allowInferenceChange`（保留 DSH 路由双闸与账号/节点/目录校验）；标题/MCP/Codex 权限展示改用 `matchesSessionIdentityRevision` | 2026-12-22，`tests/runtime-compatibility.test.ts`、`tests/agent-profile-api.test.ts` |
| Windows 本机 Codex 常驻进程在已有 `turn.id` 但未收到 `turn/completed` 时提前退出后，续聊报未分类或被 `RUNTIME_OWNER_UNVERIFIED` 永久拦截，且前端无新上下文出口（issue #50） | `codex.ts`、`conversation-runtimes.ts`、`sessions.ts`、`lib-context-continuation.ts`、`ConversationDetail.tsx` | `codex.ts` 退出/stdin 报错无 `code` 导致 `unclassified`；`drop()` 删 `runtime-owner.json` 前未写停止证明导致非 DSH 本机 provider 恒报 `RUNTIME_OWNER_UNVERIFIED`；前端 `sendError` 无 `requestId` 时被吞且无可选新上下文入口 | `codex.ts` 排空通知后仅对已有 `turn.id` 的非控制轮次标 `NATIVE_RUNTIME_EXITED`/`NATIVE_INPUT_IO_FAILED`（超限帧标 `NATIVE_PROTOCOL_INVALID`）；`drop()` 先落盘 `session.runtime_stopped` 证明再删 owner，并对 Windows 本机已清理旧记录做 5 条件+同会话进程完整性兜底核验（按运行目录匹配和“命令行不可读”判定只用于这类旧记录，已有 owner 的核验不变；同目录连续多轮中断、各自已清理时可一起恢复，不互相阻塞）；前端展示原因、保留草稿并提供默认不勾选的新上下文回退 | 2026-12-22，`tests/codex-interruption-exit.test.ts`、`tests/local-runtime-recovery.test.ts`、`tests/conversation-interruption-recovery.test.ts`、`tests/conversation-send-recovery-browser.test.ts` |
| 会话还在，但中断原因没记录、消息是否送达不明、有未完成的原生写入，或插话送达未知，就只能新建上下文；其中插话未知没有任何入口能了结 | `session-recovery.ts`、`sessions.ts`、`conversations.ts`、`conversation-interjections.ts`、`codex.ts`、`claude-startup.ts`、`ConversationDetail.tsx` | 把“查不清”当成“不能继续” | 只保留 RS-9 的三类拦截，其余改为提示；普通消息可接回父会话；Codex/Claude 明确答复会话不存在时报 `NATIVE_SESSION_NOT_FOUND`，可重试或改用新上下文 | 2026-12-23，`tests/session-recovery.test.ts`、`tests/conversation-interruption-recovery.test.ts`、`tests/codex-thread-standby.test.ts`、`tests/claude-startup.test.ts` |
| 换成同目录的另一个 Agent 档案后报 `AGENT_PROFILE_CHANGED`；换目录只提示“配置变化” | `runtime-compatibility.ts`、`agent-runtime.ts`、`sessions.ts`、`SessionDialogs.tsx` | 把 `profile_id` 当成会话身份 | 普通续接改为比较实际会话目录和执行配置，目录不同时单独说明（RS-13） | 2026-12-23，`tests/runtime-compatibility.test.ts`、`tests/agent-profile-api.test.ts` |
| 换账号后服务端读不了加密内容，只显示原始 400，还可能带出密文 | `codex-native-error.ts`、`lib-context-continuation.ts`、`lib-steps.ts` | 没有识别 `invalid_encrypted_content` | 报 `NATIVE_CONTEXT_UNREADABLE`，保留会话，给出重试和新上下文两条出路（RS-9） | 2026-12-23，`tests/codex-unreadable-context.test.ts` |
| 新分支的首条消息中断后，只能重新分支或改用新上下文 | `session-fork.ts`、`conversations.ts`、`sessions.ts` | 恢复判断只认 `resume_from`，不认已记录的 `fork_from` | `interruptedFork()` 找回原分支点，用户再发消息时重新 fork（RS-9） | 2026-12-23，`tests/conversation-fork-interruption.test.ts` |

## 5. 现存疑点和待决策

改到相关代码时顺手核实，并更新这里的状态。

1. **其他 provider 是否也有“重存档案导致摘要变化”的问题？** 目前 `alignSavedCodexPin` 只覆盖 `native_config.kind === 'codex'`。修改其他 provider 的档案保存逻辑时，先用“保存两次同一档案再续接”的真实快照验证一遍。（状态：未核实）
   - **部分核实（2026-12-13）**。已修复 Antigravity 的 `app_data_dir` 从省略到显式 `crossnode` 的续接误拦。其余 Provider 仍按各自的执行身份判断。
2. **版本回退时的报错文案。** 新版本写入新的 runtime 字段后，旧版本打开会话会报 `UNSUPPORTED_COMPATIBILITY_VERSION`。拦截本身应保留，但提示文案应该说“需要较新版本的 Crossnode”，而不是让人误以为“快照损坏”。（状态：建议，未改）
3. **分支的第一条消息在拿到新会话编号前中断。** （状态：已处理，2026-12-23，`tests/conversation-fork-interruption.test.ts`）Grok 和未 materialize 的 Antigravity 只能从最新位置分支，来源会话推进后仍需改用新上下文。
4. **macOS/Linux 上没有 owner 记录的旧中断。** 无法证明旧进程已停，仍会拦截；Windows 本机有兜底核验。（状态：未处理）

## 6. 测试要求

每条比较规则都要双向测试，放行和拒绝两个方向成对新增。现有参考：

- `tests/native-agent-config.test.ts`
  - 放行：注释和换行、基础层 `model`、`model_reasoning_effort`、`service_tier`、`trust_level`、`[tui]`、`[notice]`。
  - 仍拦：`base_url`、`notify`、`approval_policy`、`mcp_servers`、未知键、TOML 损坏。
- `tests/runtime-compatibility.test.ts`
  - 放行：同一档案 revision 递增，且不改写快照。
  - 放行：同目录换档案，包括一侧省略本机默认目录。
  - 仍拦：revision 倒序、换 `home`、未声明 `allowProfileChange` 时换 profile、换档案且执行配置不同、缺摘要、快照被篡改。
- `tests/session-recovery.test.ts`、`tests/conversation-interruption-recovery.test.ts`
  - 放行：原因未分类、送达未知、原生写入未完成、操作结果未知、无编号消息接回父会话。同时断言旧消息没有重发。
  - 仍拦：会话编号冲突、进程未停、命令运行中、待审批、换节点/档案/目录、跨对话、跨重置点。
- `tests/codex-runtime-update-recovery.test.ts`：重启并保存档案后能续接一次；之后再追加 `args` 仍报 `NATIVE_CONFIG_CHANGED`。
- `tests/dsh-resume-compatibility.test.ts`、`tests/antigravity-session-compatibility.test.ts`、`tests/host-key-rotation-continuity.test.ts`、`tests/conversation-resend.test.ts`。

## 7. 评审自查（本模块特有）

- [ ] 这次加入或移出比较的字段，在第 1 节的哪一列？是否已经同步登记？
- [ ] 用户点一次“保存”但内容没变，续接还能成功吗？
- [ ] CLI 自动升级、节点主机密钥轮换、应用升级之后，续接还能成功吗？
- [ ] 拒绝时，用户除了新建上下文，还有没有别的出路（补证据、只读查看历史、切回原配置）？
- [ ] 比较时有没有改写持久化的快照？应该没有。
