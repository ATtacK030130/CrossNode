# Antigravity CLI 会话模式兼容分析与优化改动说明（供 Codex 审查）

- **日期**：2026-11-23
- **工作区**：`D:/PythonCode/Agent/work`
- **背景触发问题**：远端 Windows 节点（`学校主机 · Antigravity`，`远端 Windows · Antigravity CLI`）在既有会话中执行 `/compact` 时，底部提示 `压缩未完成`，报错 `Durable turn context is invalid.`。
- **目标**：彻底修复远端持久 `/compact` 拦截，并系统性补齐 Crossnode 对 Antigravity CLI（`agy acp`）会话模式在恢复、常驻复用、热切配置、实时标题、目录种子、子任务投影与远端重登方面的兼容缺口。

---

## 一、问题分析总览

### 1. 直接故障根因（P0.1）：远端 Windows `/compact` 触发 `Durable turn context is invalid.`

1. 触发链路：
   - `Conversations` 发起 `/compact` 控制轮（`request.control = 'compact'`，`turn.kind = 'compact'`，`resume_from = <已落定父轮次>`）。
   - `ConversationRuntimes.run()`（`packages/coordinator/src/conversation-runtimes.ts`）仅将**非 Windows 远端 Claude** 的 `/compact` 分流到独立 `compactJobs`；远端 Windows Antigravity（以及远端非 Claude）的 `/compact` 进入 `runOwned()` 并开启 `transport.durable = true`。
   - `runOwned()` 写入持久命令前调用 `Sessions.registerDurableTurn()` → `Sessions.durableBinding()`（`packages/coordinator/src/sessions.ts`）。
   - 原 `durableBinding()` 第 431 行存在无条件拦截：`if (request.control || (request.fork_from && record.native_session_id)) fail('SCOPE_DENIED', 'Durable turn context is invalid.');`。
2. 次生缺口：
   - `Sessions.interruptedCompactParent()` 原先仅覆盖 `['claude', 'codex', 'dsh']`，未包含 `'antigravity'`，若远端 `/compact` 在收到自身 `native_session_id` 前断连，将无法从已落定父轮次恢复上下文。

### 2. 系统性盘点出的其余会话模式兼容缺口

| 优先级 | 问题项 | 原有行为与根因 |
| --- | --- | --- |
| **P0.2** | 断线恢复误判 `native_effects = 'unconfirmed'` | `packages/coordinator/src/session-recovery.ts` 未将 Antigravity 桥接只读工具 `mcp_crossnode_<readOnlyOp>` 识别为只读；未按 `[sessionId, toolCallId]` 记住首个 `tool_call` 宣告的工具名（ACP 后续 `tool_call_update` 常省略 `name`）；此外，当 Crossnode ACP 权限门拒绝原生工具调用（发出 `native_permission_blocked`）导致 ACP 上报 `status: 'failed'` 时，原逻辑一律置 `invalid = true`，导致整段会话被阻塞无法恢复。 |
| **P1.1** | 切模型 / 切思考强度每次冷重启 `agy acp` | 虽已实现 `antigravity-runtime.ts` 的 `configure()`（`session/set_config_option`），但 `agent-runtime.ts` 缺少 `antigravityLiveRuntimeHash`，`runtime-config-stamp.ts` 的 `inferenceInvariantStamp` 未包含 `'antigravity'`，`persistent-runner.ts` 也未接入 Antigravity `configureTurn` 分支，导致改模型或 `reasoning_effort` 均触发 `decision: 'replace'` 杀进程重启并重放 `session/load`。 |
| **P1.2** | 停止生成后常驻进程未复用 & 首轮缺少 `promptAnchor` 收据 | `conversation-runtimes.ts` 的 `nativeIdentity` 与 `cancelledReusable` 仅接了 Claude/Codex；`runtime-context-receipt.ts` / `durable-runtime.ts` / `sessions.ts` 未支持 `antigravity` 的 `crossnode/promptAnchor`；持久任务因 `PERSISTENT_RUNTIME_FAILED` 失败时，结算逻辑未对 Antigravity 提取底层诊断错误。 |
| **P1.3** | 轮次结束后异步 `session_info_update` 误杀常驻 Worker & 单轮标题不刷新 | **隐蔽高危 Bug**：`antigravity-runtime.ts` 原 `const emit = (value) => (active?.options.emit ?? options.emit)?.(value)` 在首轮结束后（`!active`）仍回退调用启动期传入的 Turn 1 `options.emit` 闭包！当 `agy acp` 在 `end_turn` 后异步推送生成的标题（`session_info_update`）时，`persistent-runner.ts` 会在 `crossnode.runtime.done` 之后发出游离 `crossnode.runtime.event`，触发 `conversation-runtimes.ts` 的 `if (!turn) void this.drop(entry)` 直接**杀掉常驻 Worker**，且标题无法在单轮会话实时更新（停留在「新会话」）。 |
| **P2.1** | 冷目录探测缺失命令 & 常驻会话未反哺目录缓存 | `persistent-runner.ts` 未为 Antigravity 绑定 `catalogReader` 发送 `model_catalog_seed`；`readAntigravityModelCatalog()` 在 `session/new` 返回后立刻 `session/close`，易漏掉紧随其后到达的 `available_commands_update`；`backend.ts` 查历史 `available_commands` 严格绑死 `agent_profile_id + revision`，改配置后需重新探测。 |
| **P2.2** | `invoke_subagent` 未投影到原生子任务面板 | `nativeSubagentUpdateSchema` 与 `ui-native-subagents.tsx` 未包含 `'antigravity'`，`antigravity-runtime.ts` 未将 ACP `invoke_subagent` 工具生命周期投影为 `crossnode/subagent`。 |
| **P2.3** | 远端 Windows 节点无法在 UI 内联重登 Google 账号 | `backend-dispatch.ts` 与前端重登横幅/弹窗原先仅允许 `profile.node_id === 'local'` 发起内联登录，远端 Windows 过期后只能让用户手动 SSH 敲命令。 |

### 3. 明确保留的非目标与安全红线（未放宽）

- **原生 `fork` / `rewind`**：经 `agy 1.5.14` 实机 `initialize` 与 `available_commands_update` 核实，上游仍未提供原生 `fork`/`rewind` 能力，维持 `CONVERSATION_FORK_UNAVAILABLE` 拦截，不伪造分支。
- **斜杠命令合规白名单**：维持 `caps.functions.compact.accepts_instructions === false` 及 `ANTIGRAVITY_ALLOWED_INTERACTIVE_WORKFLOW_COMMANDS` 过滤，不暴露非交互或自动化命令（`tests/antigravity-slash-commands.test.ts` 契约不变）。
- **可见终端弹窗登录 `openAgentLogin`（`agent_profiles.antigravity_login`）**：继续限制为本机专用，远端调用仍返回 `AGENT_PLATFORM_UNSUPPORTED`（`tests/antigravity-access.test.ts` 契约不变）；远端仅启用无头 stdio 内联登录通道 `agent_profiles.antigravity_login.{start,status,submit,cancel}`。
- **未经权限门控的原生工具失败**：对于未被 Crossnode 权限门拦截且非已知只读桥接工具的任意 `status: 'failed'`，`deriveNativeRecoveryEffects` 仍返回 `'unconfirmed'`（`tests/antigravity-output-recovery.test.ts` 安全契约不变）。

---

## 二、逐项改动明细

### Phase 1（P0）

#### 1.1 远端持久 `/compact` 绑定与中断恢复
- `packages/coordinator/src/sessions.ts`
  - `durableBinding()`（约 L425-L471）：
    - 放行 `request.control === 'compact'`，但仍拒绝其他 `control`、`control && fork_from`、`fork_from && record.native_session_id`。
    - 对 `request.control === 'compact'` 强制校验：`request.resume_from` 为字符串、父轮次存在且已有 `native_session_id`、父轮次 `project_id / provider / node_id / node_runtime_hash` 与当前一致、父轮次状态属于 `['succeeded', 'failed', 'cancelled']`、`record.native_session_id === parent.native_session_id`。
    - 若存在 `conversation_turns` 记录，强制要求 `(request.control === 'compact') === (turn.kind === 'compact')` 且 `!turn.context_reset`。
    - `owner` 仅在 `request.control` 有值时附加 `control: request.control`，确保普通非控制轮次既有持久化 `binding_json` 字节完全不变。
  - `interruptedCompactParent()`（约 L1298-L1335）：将允许列表扩展为 `['claude', 'codex', 'dsh', 'antigravity']`。
- `packages/agent-host/src/durable-runtime.ts`
  - `claim()`（约 L119）：`!value.control` 守卫，防止控制轮次误注册用户 prompt 锚点上下文。

#### 1.2 Antigravity 断线恢复工具副作用分类
- `packages/coordinator/src/session-recovery.ts`
  - `nativeReadOnly()`（L116-L127）：新增 `provider === 'antigravity' && name.startsWith('mcp_crossnode_')` → 查 `readOnlyOperations.has(name.slice(14))`（精确匹配 Host 已知只读工具，绝不从任意名称猜测）。
  - `deriveNativeRecoveryEffects()`（L141-L238）：
    - 维护 `antigravityToolNames: Map<string, string | null>`（键为 `[sessionId, toolCallId]`）：首个非空 `update.name` 写入，若同一 `toolCallId` 后续出现不同名称则退化为 `null`（防伪造/改名借用只读权限）。
    - 维护 `antigravityBlockedByHost: Set<string>`：观测 `method === 'crossnode/antigravity'` 且 `event` 为 `'native_permission_blocked'` 或 `'native_permission_cancelled'` 时记录 `[sessionId, toolCallId]` 并 `end()` 结束挂起状态。
    - 处理 `session/update` (`tool_call` / `tool_call_update`)：
      - `status === 'completed'` → `end()`；
      - `status === 'failed' | 'cancelled'` → 仅当 `nativeReadOnly(provider, toolName)` 或 `antigravityBlockedByHost.has(callIdentity)` 时 `end()`，否则 `invalid = true`（返回 `'unconfirmed'`）；
      - 其他状态（且未被门控拦截）→ `begin(sessionId, toolCallId, toolName)`。

---

### Phase 2（P1）

#### 2.1 会话内热切模型与思考强度
- `packages/agent-host/src/runtime-config-stamp.ts`
  - `runtimeConfigurationSnapshot()`（L139）：将 `inferenceInvariantStamp` 扩展至 `['claude', 'codex', 'antigravity']`，排除 `model` 与 `runtime.reasoning_effort`，使常驻 Worker 可识别「仅推理参数变化」。
- `packages/coordinator/src/agent-runtime.ts`
  - 新增 `antigravityLiveRuntimeHash(snapshot)`（L157-L160），复用 `liveInferenceRuntimeHash()`。
- `packages/agent-host/src/antigravity-runtime.ts`
  - 启动期记录 `initialDefaultModel`、`initialDefaultThoughtLevel` 及 `explicitThoughtLevelApplied`。
  - `configure(settings, signal)`（L594-L660）：
    - `model` 变化时校验目标值在当前通告选项内后调用 `session/set_config_option`，切模型后再按**新模型返回的 `configOptions`** 校验并设置 `thought_level`。
    - 当 `settings.model === undefined` 或 `settings.reasoningEffort === undefined` 时尝试恢复启动期初始默认值；若无法安全恢复或选项未通告则返回 `false`，由 `persistent-runner.ts` 回退至 `decision: 'replace'` 冷替换。
- `packages/agent-host/src/persistent-runner.ts`
  - `crossnode.runtime.ready` 增加 `antigravity_live_settings: true`。
  - `execute()`（L841-L861）：对满足 `runtimeStamp !== nextStamp && runtimeInferenceInvariant === nextInvariant && command.input.resume === runtime.sessionId` 的 Antigravity 轮次调用 `runtime.configureTurn()`，成功后更新 `runtimeStamp`、重绑 `catalogReader` 并发出 `decision: 'reconfigure'`。
- `packages/coordinator/src/conversation-runtimes.ts`
  - `run()`（L1463）：`inferenceIndependent` 纳入 `antigravityLiveRuntimeHash(profile)`；
  - `ready` 握手（L1789）：识别 `entry.provider === 'antigravity' && frame.antigravity_live_settings === true`。

#### 2.2 停止后常驻复用、首轮 `promptAnchor` 收据与持久失败诊断
- `packages/agent-host/src/runtime-context-receipt.ts`
  - 新增 `antigravityPromptAnchorSchema`、`AntigravityPromptAnchor`、`readAntigravityPromptAnchor()`，并将 `'antigravity'` 加入 `runtimeContextReceiptSchema` 与 `retainedRuntimeContext()`。
- `packages/agent-host/src/durable-runtime.ts`
  - `DurableRuntimeJournal.append()`（L86-L100）与 `claim()`（L119）：支持为 `'antigravity'` 写入和校验 `runtime-durable-owner.json` 中的 `RuntimeContextReceipt`。
- `packages/agent-host/src/persistent-runner.ts`
  - `emit()`（L674-L692）：在非 `control` 的 Antigravity 轮次收到 `crossnode/antigravity` `turn_started`（携带 `sessionId` 与 `nativeInputId`）时，立即通过 `emitNative` 发出 `crossnode/promptAnchor`（`provider: 'antigravity'`, `prompt_sha256` 来自 `command.input.prompt`）并触发 `seedInitializedCatalog(command.id)`。
  - 注：特意放在 `persistent-runner.ts` 而非 `antigravity-runtime.ts`，既保证 `createAntigravityRuntime()` 直接调用方（及 `tests/antigravity-runtime.test.ts`）维持纯净 ACP 生命周期序列 `[session_started, turn_started, session/update, ...]`，又确保 `prompt_sha256` 严格对应 Worker 收到的完整 `command.input.prompt`。
- `packages/coordinator/src/conversation-runtimes.ts`
  - 接入 Antigravity `nativeIdentity` 跟踪（L1609-L1630、L2070-L2125）、`cancelledReusable` 判定（L2168，允许经 `interrupt_receipt` 确认停止的 Antigravity 常驻进程复用）以及 `stopped?.context` 停机收据保存（L2838）。
- `packages/coordinator/src/sessions.ts`
  - 新增 `savedRuntimeFailureReason()`（L712-L736），在 `reconcileDurableFrame()` 结算 `status === 'failed'` 时还原 `PERSISTENT_RUNTIME_FAILED`（`diagnostic_version === 1`）的底层错误码与消息。
  - 在实时帧与 `reconcileDurableFrame()` / `retainStoppedDurableContext()` 中纳入 `'antigravity'` 的 `promptAnchor` 与 `retainedRuntimeContext` 校验。

#### 2.3 空闲期 `session_info_update` 护栏与实时原生标题推送
- `packages/agent-host/src/antigravity-runtime.ts`
  - 增加 `initializing` 状态标志，将 `emit` 改为 `(active ? active.options.emit : initializing ? options.emit : undefined)?.(value)`（L345），彻底杜绝首轮结束后向陈旧 `options.emit` 回调吐出游离帧。
  - 新增 `onSessionInfo` 回调：在 `!active && !replaying` 收到 `session_info_update` 时直接通知 `persistent-runner.ts`（仅当未提供 `onSessionInfo` 时保留旧 `lateSessionInfo` 缓存行为，保证 `antigravity-runtime.test.ts` 向后兼容）。
- `packages/agent-host/src/persistent-runner.ts`
  - 增加 `turnFinished` 标记并在写入 `crossnode.runtime.done` 前清零 `activeId`；`emitNative` 入口检查 `if (turnFinished || activeId !== command.id) return;`（L658-L661）。
  - 通过 `onSessionInfo` 在空闲态发送带 `lease` 与 `dashboardSessionId` 的 `crossnode.runtime.native_title` 帧（L527-L539）。
- `packages/coordinator/src/conversation-runtimes.ts`、`sessions.ts`、`conversations.ts`
  - `conversation-runtimes.ts`（L1946-L1962）：在进入 `if (!turn) drop(entry)` 前独立消费 `crossnode.runtime.native_title`，校验 `controlVersion === 3`、`frame.lease === entry.lease`、`frame.id === entry.lastSessionId`、匹配 `entry.completedNativeId` 及帧长 `<= 8192` 后回调 `onNativeTitle`。
  - `sessions.ts`：新增 `recordLateNativeTitle()`（L738-L744），并在 `reconcileDurableFrame()`（L844-L849）同步支持回放 `crossnode.runtime.native_title`。
  - `conversations.ts`：`applyNativeTitle()` 在 `!this.sessions.live.has(id)` 时主动发送 `conversation.updated` 事件，让单轮对话 UI 立即刷新侧边栏与顶部标题。

---

### Phase 3（P2）

#### 3.1 常驻目录种子、250ms 命令捕获窗口与跨修订命令匹配
- `packages/agent-host/src/antigravity-model-catalog.ts`
  - 新增 `buildAntigravityResidentCatalog(nativeSession)`（L145-L157）：基于常驻 ACP 会话的 `configOptions`、`models.availableModels`、`_meta.antigravity.tier` 与 `availableCommands` 零开销构建 `ModelCatalog`。
  - `readAntigravityModelCatalog()`：若 `session/new` 返回时尚未收到 `available_commands_update`，增加最多 250ms 的有界等待（收到即刻唤醒，超时即走正常 `session/close`）。
- `packages/agent-host/src/antigravity-runtime.ts` & `persistent-runner.ts`
  - 新增 `onAvailableCommands` 回调，延迟到达 `available_commands_update` 时清除已播种标记并补发一次 `model_catalog_seed`；`persistent-runner.ts` 绑定 Antigravity `catalogReader`。
- `packages/coordinator/src/agent-models.ts` & `backend.ts`
  - `agent-models.ts` 允许 Antigravity 冷目录读取复用常驻 `readResident`；
  - `backend.ts`：`onModelCatalog` 同步刷新 Antigravity 套餐信息；`readAntigravityCommandSupport()` 先查 `ModelCatalogCache`，再查当前 `profile_id` 历史，最后按 `(node_id, executable)` 跨修订回查同 CLI 的历史 `available_commands`。

#### 3.2 `invoke_subagent` 原生子任务面板投影
- `packages/contracts/src/native-subagents.ts`：`nativeSubagentUpdateSchema.shape.provider` 增加 `'antigravity'`。
- `packages/agent-host/src/antigravity-runtime.ts`（L455-L489、L905-L917）：
  - 跟踪 `invoke_subagent` 的 `toolCallId`，提取 `Role` / `TypeName`、`Prompt`、`Model` 并发出符合 `nativeSubagentUpdateSchema` 的 `crossnode/subagent`（`running` → `completed` / `failed` / `cancelled`）。
  - 对 `TypeName === 'image-generator'` 特殊处理：ACP `tool_call_update(completed)` 仅表示异步生图启动，保持子任务为 `running` 直至 `collectGeneratedImages()` 完成图片采集后再统一由 `settleTurnSubagents()` 置为终态。
- `packages/workbench/src/ui-native-subagents.tsx`：`providers` 映射表补充 `antigravity: 'Antigravity'`。

#### 3.3 远端 Windows 节点内联重登
- `packages/agent-host/src/antigravity-login.ts`
  - 抽象 `AntigravityLoginProcess` 与 `AntigravityCustomLoginLaunch`，新增 `startCustom(launch)`，并在 `hasActive(executable, scopeKey)` / `activeFor(executable, scopeKey)` 中支持按 `(node_id, executable, gemini_dir, app_data_dir)` 隔离登录会话；`onSucceeded` 仅在自定义/远端会话附加 `nodeId` 与 `scopeKey`（保持本地旧回调签名 100% 兼容）。
  - `attachSession()` 支持 `alreadySpawned: true`，避免 `await launch.spawn()` 异步建链完成后错过 `'spawn'` 事件导致挂起。
- `packages/coordinator/src/agent-models.ts`
  - 新增 `validateRemoteWindowsAntigravityExecutable()`、`antigravityLoginScopeKey()` 与 `prepareRemoteAntigravityLogin(profile, nodes, deps?)`（L132-L248）：
    - 校验目标节点为 `remote_platform === 'windows'`、未手动停用、可执行文件为合法绝对 Windows 路径且无非法元字符。
    - 通过 `execRemoteNodeChannel` 在远端 Windows 上执行隔离的 Node 包装脚本启动 `agy acp --login --gemini-dir ... --app-data-dir ...`（自动读取远端 Windows 注册表系统代理），优先 `useWindowsLogon: true`；若在产生业务输出前以 `WINDOWS_LOGON_EXEC_FAILED_EXIT`（`197`）退出，自动抑制内部诊断 stderr 并回退 `useWindowsLogon: false` + `SSH_CONNECTION='1'` 文件凭据模式。
- `packages/coordinator/src/backend.ts` & `backend-dispatch.ts`
  - 新增 `backend.startAntigravityLogin()` 与 `backend.activeAntigravityLogin()`，按 `node_id === 'local'` 与远端 Windows 分流；登录成功回调、认证熔断判断（`isAntigravityAuthBlocked`）与账户刷新均支持远端 `scopeKey` / `nodeId`。
- 前端 Workbench UI：
  - `packages/workbench/src/sessions/ConversationDetail.tsx`、`ui-antigravity-relogin.tsx`、`ui-antigravity-account.tsx`、`ui-agent-access.tsx`：对本地及远端 Windows Antigravity Profile 开放内联登录横幅/弹窗，并针对远端节点展示对应操作提示与代理/浏览器复制说明。

---

## 三、改动文件清单

### 源码改动（21 个文件）
1. `packages/contracts/src/native-subagents.ts`
2. `packages/agent-host/src/runtime-context-receipt.ts`
3. `packages/agent-host/src/durable-runtime.ts`
4. `packages/agent-host/src/runtime-config-stamp.ts`
5. `packages/agent-host/src/antigravity-model-catalog.ts`
6. `packages/agent-host/src/antigravity-runtime.ts`
7. `packages/agent-host/src/persistent-runner.ts`
8. `packages/agent-host/src/antigravity-login.ts`
9. `packages/coordinator/src/session-recovery.ts`
10. `packages/coordinator/src/agent-runtime.ts`
11. `packages/coordinator/src/conversation-runtimes.ts`
12. `packages/coordinator/src/sessions.ts`
13. `packages/coordinator/src/conversations.ts`
14. `packages/coordinator/src/agent-models.ts`
15. `packages/coordinator/src/backend.ts`
16. `packages/coordinator/src/backend-dispatch.ts`
17. `packages/workbench/src/ui-native-subagents.tsx`
18. `packages/workbench/src/ui-antigravity-account.tsx`
19. `packages/workbench/src/sessions/ConversationDetail.tsx`
20. `packages/workbench/src/ui-antigravity-relogin.tsx`
21. `packages/workbench/src/ui-agent-access.tsx`

### 新增测试与文档（2 个文件）
- `tests/antigravity-session-compatibility.test.ts`（新增 6 项覆盖 P0/P1/P2 全路径的集成与单元测试）
- `docs/ANTIGRAVITY_NATIVE_INTERFACES.md`（追加 2026-11-23 优化说明与验证等级）

---

## 四、建议 Codex 重点审查清单（Review Focus）

1. **持久 `/compact` 血缘与绑定不可变性**（`packages/coordinator/src/sessions.ts:425-471`、`1298-1335`）：
   - 审查 `durableBinding()` 放行 `control === 'compact'` 后，是否存在跨分支、跨节点、跨 Provider、或用普通消息伪造 `compact` 绕过校验的可能；
   - 核对非 `compact` 轮次 `owner` 对象不新增 `control` 字段，确保升级前后已有 `session_durable_turns.binding_json` 哈希兼容；
   - 核对远端 Windows 路径前缀检查（`!record.runtime_directory.startsWith(remoteRoot + '/')`）在 Windows 大小写/规范化斜杠场景下是否与 `supportsRemoteControl` 一致（注：`Nodes` 已将 Windows `remote_root` 规范化为正斜杠 `C:/...`，可复查是否存在盘符大小写差异风险）。
2. **`session-recovery.ts` 安全边界**（`packages/coordinator/src/session-recovery.ts:116-238`）：
   - 审查 `antigravityToolNames` 与 `antigravityBlockedByHost` 是否存在 `toolCallId` 复用、跨 session 串扰、或原生工具被放行后失败却误判 `settled` 的漏洞；
   - 确认 `mcp_crossnode_` 前缀提取逻辑是否会被恶意/第三方同名 MCP server 借用（提示：ACP 桥接命名规则为 `mcp_<server>_<tool>`，Crossnode 在 `crossnode_only` 策略下只挂载 owned `crossnode` server，但仍可审查第三方扩展场景）。
3. **热切模型与默认配置重置**（`antigravity-runtime.ts:594-660`、`runtime-config-stamp.ts:139`、`persistent-runner.ts:841-861`）：
   - 审查 `model` 从显式值切回 `undefined`（默认）、或 `thought_level` 切回 `undefined` 时，是否可能保留旧值导致与用户选择不一致；
   - 审查 `configureTurn` 失败返回 `false` 后，是否一定会正确走到 `decision: 'replace'` 且不会泄漏损坏的 `runtimeStamp` 或 `catalogReader`。
4. **空闲态 `session_info_update` 与 `crossnode.runtime.native_title` 竞态**（`antigravity-runtime.ts:344-346,440-446`、`persistent-runner.ts:527-539,658-661`、`conversation-runtimes.ts:1946-1962`）：
   - 审查当 `turnFinished` / `activeId` 刚切换、或 Turn 2 正在 `preparingPrompt` 尚未进入 `active` 期间收到 Turn 1 迟到的 `session_info_update` 时，帧归属与 `entry.lastSessionId` 校验是否严密、是否绝对不会触发 `drop(entry)`；
   - 审查 `reconcileDurableFrame()` 处理 `crossnode.runtime.native_title` 时，若该帧的 `frame.id` 指向前一个已落定轮次（而当前正在观测后续轮次），是否被 `if (frame.id !== record.session_id) return;` 静默忽略（属安全保守还是有改进空间）。
5. **远端 Windows 内联重登安全性与生命周期**（`agent-models.ts:100-248`、`antigravity-login.ts:300-505`、`backend.ts:1138-1225`）：
   - 审查 `REMOTE_WIN_AGY_LOGIN_EVAL` 参数传递（通过 `process.argv` 而非字符串拼接）是否完全免疫命令注入；
   - 审查 `launchAttempt(true)` 在 `WINDOWS_LOGON_EXEC_FAILED_EXIT (197)` 回退 `launchAttempt(false)` 期间，若用户提前 `cancel()` 或超时 `terminate()`，是否存在竞态导致回退子进程变成孤儿进程；
   - 审查 `scopeKey`（含 `nodeId`、规范化路径、`gemini_dir`、`app_data_dir`）在 `start` / `status` / `hasActive` / `onSucceeded` / `isAntigravityAuthBlocked` 全链路是否完全一致、无大小写或斜杠不一致导致查不到活跃登录态。
6. **`invoke_subagent` 投影与 `image-generator` 终态收口**（`antigravity-runtime.ts:455-489,905-917`）：
   - 审查 `invoke_subagent` 若被中断或异常抛出时，`settleTurnSubagents` 是否总能发出终态事件避免前端卡片永久卡在 `running`。

---

## 五、验证记录与当前状态

- **静态检查与 Lint**：
  - `npm run check`（`tsc --noEmit && tsc -p tsconfig.workbench.json --noEmit`）：通过（0 error）。
  - `eslint`（21 个修改的 `packages/*` 源码文件）：通过（0 error, 0 warning）。
- **自动化测试（隔离本地 Fake ACP / 模拟 SSH 通道）**：
  - `tests/antigravity-session-compatibility.test.ts`：**6/6 通过**。
  - 其余 19 个 Antigravity、持久会话、恢复与原生子任务回归套件：**182/182 通过**（合计 **188/188 通过**）。
- **构建产物**：
  - `npm run build:remote` → `dist/remote/*` 已重建。
  - `npm run build:workbench` → `dist/workbench/*` 已重建。
  - `buildDesktopHost()` + `npm run build:desktop` → `dist/native/workbench-host.mjs` 已重建，`dist/native/crossnode-desktop.pending.exe` 已暂存（重启 Crossnode 自动替换生效）。
- **尚未完成的实机验收**：
  - 未在真实远端 Windows 学校主机上执行带真实网络/模型计费的 `/compact`、热切模型、停止复用及真实 Google OAuth 登录端到端验收；需在 Codex 审查并重启 Crossnode 后实机验证。
