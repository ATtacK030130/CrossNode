# Grok (Grok Build) 官方原生接口与 Crossnode 接入档案

核对日期：2026-12-09（Asia/Shanghai）。本文遵循 Crossnode 工程规范，分别记录官方公开文档、本机安装二进制帮助、真实登录态隔离协议验证与 Crossnode 接入映射；文档核对、静态探测与实机线缆验证分开标注，不互相替代。本文未记录任何凭据原文。

## 1. 产品与版本边界

**Grok Build** 是 SpaceXAI（xAI）官方编程智能体套件（包含原 Cursor 桌面端升级更名后的 Agents Window，以及终端 TUI / ACP 运行时 `grok`）。在 Crossnode 中统一采用 `provider: 'grok'`（展示名 `Grok`）。

| 层级 | 用途 | 与 Crossnode 的关系 |
|---|---|---|
| Grok API (`api.x.ai`) | 模型推理 HTTP API | 不负责本地项目执行、Agent 进程或完整会话生命周期 |
| **Grok Build CLI (`grok`)** | 终端 TUI + **原生 ACP v1 (stdio / WebSocket)** + Headless CLI + 账号/额度查询 | **Crossnode `provider: 'grok'` 的核心接入对象** |
| Grok Build Desktop (`Cursor.exe`, 原 Cursor) | 桌面 IDE + Agents Window | 同属 The X Subscription 共享额度池，不是 Crossnode 的子进程运行时 |
| `agent-host` 内部 Daemon | CLI/Desktop 内部 Node.js ConnectRPC / Protobuf 服务（Windows Named Pipe / Unix Socket） | 无公开外部集成文档，不作为 Crossnode 协议入口 |
| Grok Bot (`xAI.GrokBot`) | 24/7 云端自主办公队友（需 Premium 及以上） | 独立产品线，不属于本次编程 Agent 接入范围 |

本机核对版本证据（2026-12-09）：

- **Grok Build CLI**：`D:\GrokCLI\bin\grok.exe --version` → `grok 2.0.15 (f5c6f2a85b5a, public 1.0.106) [unified]`；原生单文件可执行程序（293,966,992 bytes，`grok.exe` / `agent.exe` / `agent-host.exe` / `gork.exe` 为同体二进制），可直接 `shell: false` 启动，无 `.cmd` / Node shim 包装层。
- **配置与数据目录**：默认 `%USERPROFILE%\.grok`，支持 `GROK_HOME` 环境变量重定向（本机已设为 `D:\GrokCLI`）。`auth.json`、`config.toml`、`sessions/` 随 `GROK_HOME` 落盘；解包的内置 Node/Deno 运行时 `runtime/<sha>/` 位于 `%USERPROFILE%\.grok\runtime`。
- **Grok Build Desktop**：`D:\GrokBuild\Cursor.exe`（`3.33.23`），仅作对照参考。
- **官方公开文档快照**：`https://docs.x.ai/build/overview.md`、`cli/reference.md`、`cli/headless-scripting.md`、`settings/reference.md`、`agents-window/models-and-pricing.md` 及本机随包解包的 `D:\GrokCLI\docs\user-guide\01-*.md` ~ `29-*.md`。

## 2. 推荐接入协议：原生 ACP v1 (`grok agent stdio`)

Crossnode 接入 `grok` 采用**常驻 ACP v1 进程**路径（与 `minimax-runtime.ts` / `antigravity-runtime.ts` 同构）：

- **启动命令**：`grok.exe agent --no-leader stdio`（`shell: false`）。
- **传输层**：NDJSON JSON-RPC 2.0 over stdin/stdout。
- **代理与环境隔离（实机验证结论）**：
  - **Windows 代理透传（必须）**：`grok models` 与子进程内部 Node/网络请求不会可靠继承 Windows 系统代理；未设置 `HTTP_PROXY` / `HTTPS_PROXY` 时 `grok models` 会超时，显式注入系统代理后全部命令与 ACP 握手均在秒级完成。Crossnode 必须像 Antigravity 一样在 Windows 探测系统代理并注入 `HTTP_PROXY` / `HTTPS_PROXY`。
  - **外部 MCP / Hooks / Skills 隔离（实机验证结论）**：`grok` 默认会自动读取 `~/.claude.json`、`~/.cursor/mcp.json`、`~/.claude/settings.json`（hooks）与 `~/.agents/skills`。实机探针证实，注入 `GROK_CLAUDE_MCPS_ENABLED=false`、`GROK_CURSOR_MCPS_ENABLED=false`、`GROK_CLAUDE_HOOKS_ENABLED=false`、`GROK_CLAUDE_SKILLS_ENABLED=false` 可阻断外部全局 stop hook 与未受控 MCP 的自动加载，避免绕过 Crossnode 权限与 MCP 边界。
  - **保留 `GROK_HOME`**：若用户通过 `GROK_HOME` 将 CLI 装在自定义路径（如 `D:\GrokCLI`），需保持环境变量透传或通过 Profile `native_config.grok_home` 覆盖。

## 3. 实机线缆验证清单（2026-12-09，Plus 账号，真机 `grok 2.0.15`）

以下均已在真实登录态（`A_ttack` / `Plus`）下通过隔离临时目录实机验证：

### 3.1 CLI 账号、套餐与每周额度查询（无需调用模型）

| 命令 | 实机退出码 | 实测返回结构（脱敏） | 用途 |
|---|---|---|---|
| `grok whoami --format json` | `0` | `{ status: "authenticated"\|"unauthenticated", isAuthenticated, hasAccessToken, hasRefreshToken, userInfo: { email, userId, firstName, createdAt } }` | 账号与登录态探测 |
| `grok about --json` | `0` | `{ cliVersion, latestStatus, latestVersion, agentHost, model, subscriptionTier, osPlatform, osArch, userEmail, ... }` | 套餐档位（如 `"Plus"`）与版本核对 |
| `grok usage --json` | `0`（需已登录） | `{ status: "ok", plan: "Plus", period: "weekly", usedPercent: 0.0, resetsAt: "2026-12-15T06:22:31Z", payAsYouGo: { mode, usedCents }, partialFailure: null }` | 独立进程额度读取（首次冷启动 daemon 约需 5-25s） |
| `grok models` | `0`（需代理） | 文本列表（`grok-4.7`, `grok-4.6`, `composer-2.5`, `grok-4.5`） | 辅助参考；优先走 ACP `initialize` / `_x.ai/models/list` |

### 3.2 ACP JSON-RPC 方法实测矩阵

| 方向 | 方法 | 实测状态 | 精确线缆合同与已踩坑记录 |
|---|---|---|---|
| Host → Grok | `initialize` | **已实测通过** | 参数 `{ protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo }`。返回 `agentCapabilities`（`loadSession: true`, `promptCapabilities: { image: true, audio: false, embeddedContext: true }`, `mcpCapabilities: { http: true, sse: true }`, `sessionCapabilities: { list, resume, close }`）、`authMethods`（`cached_token`, `grok.com`）与 `_meta.modelState.availableModels`（含 `totalContextTokens`）。 |
| Host → Grok | `authenticate` | **已实测通过** | `{ methodId: "cached_token", _meta: { headless: true } }` → 返回 `{ _meta: { auth_mode, backend_billed, ... } }`。 |
| Host → Grok | `_x.ai/account/usage` | **已实测通过** | **注意前导下划线 `_x.ai/`**（不带下划线返回 `-32601`）。返回 `{ kind: "planUsage", plan: "Plus", period: "weekly", usedPercent: 0, resetsAtMs: 1797315751570, onDemand: { mode: "unlimited", usedCents: 0 }, partialFailure: null }`。常驻会话中可毫秒级刷新额度。 |
| Host → Grok | `_x.ai/models/list` | **已实测通过** | 注意前导下划线。返回 `{ result: { currentModelId, availableModels: [{ modelId, name, description, _meta: { agentType, totalContextTokens } }], _meta: { acceptsUnlistedModelIds } } }`。 |
| Host → Grok | `session/new` | **已实测通过** | `{ cwd, mcpServers, _meta?: { yoloMode, autoMode, rules, systemPromptOverride } }` → 返回 `{ sessionId, modes: { currentModeId, availableModes: [default, plan, ask] }, models, configOptions: [{ id: "model", ... }] }`。支持动态注入 Stdio/HTTP/SSE `mcpServers`。 |
| Host → Grok | `session/set_config_option` | **已实测通过（有文档坑）** | **实测坑**：`value` 必须传**纯字符串**（`{ sessionId, configId: "model", value: "composer-2.5" }`）；按文档传 `{ value: "..." }` 对象会报 `-32602 Invalid params`！Plus 账号在 `configOptions` 中仅暴露 `model`（固定 medium effort）；Premium+ 账号可能额外暴露 `reasoning_effort`，代码需按 `configOptions` 动态检测。 |
| Host → Grok | `session/set_mode` | **已实测通过** | `{ sessionId, modeId: "plan" \| "default" \| "ask" }` → `{}`。 |
| Host → Grok | `session/prompt` | **已实测通过** | `{ sessionId, prompt: [{ type: "text", text }] }`（支持 `image` 块，由 `promptCapabilities.image: true` 确认）→ 返回 `{ stopReason: "end_turn", _meta: { sessionId, requestId, promptId, modelId, totalTokens, inputTokens, outputTokens, cachedReadTokens, reasoningTokens, usage: { ..., modelUsage } } }`。 |
| Host → Grok | `/compact` via `session/prompt` | **已实测通过** | 发送文本 `"/compact"`，依次触发 `_x.ai/session_notification` (`auto_compact_started` → `session_summary_generated` → `auto_compact_completed` → `turn_completed`) 与 `session/update` (`session_info_update`)。 |
| Host → Grok | `session/resume` | 本机握手已通告，模拟恢复已通过 | 2026-12-12 普通历史优先免回放。隔离空环境 `session/new` 返回 -32000，尚无真实 Grok 恢复结果。见[首发优化](AGENT_STARTUP_ROUNDS_1_2.md)。 |
| Host → Grok | `session/load` | **已实测通过** | 关闭后重新 `{ sessionId, cwd, mcpServers }` 加载成功，`_meta["x.ai/resumeQuality"].replay_disposition === "full"`，后续轮次准确保留上下文。**注意**：加载期间会推送 `user_message_chunk` / `agent_thought_chunk` / `agent_message_chunk` 重放通知，Runtime 必须在 `session/load` 期间置 `replaying = true` 屏蔽重复投递。 |
| Host → Grok | `_x.ai/session/fork` | **已实测通过（有参数坑）** | 标准 `session/fork` 返回 `-32601`；原生扩展为 **`_x.ai/session/fork`**，必填参数 `{ sourceSessionId, sourceCwd, newCwd, mcpServers }`，返回 `{ newSessionId, chatMessagesCopied, updatesCopied, planStateCopied, newCwd, parentSessionId }`（注意字段名为 `newSessionId` 而非 `sessionId`，分叉后需 `session/load` 激活）。 |
| Host → Grok | `session/close` | **已实测通过** | `{ sessionId }` → `{ _meta: { "x.ai/closeOutcome": "closed" } }`。 |
| Grok → Host | `session/request_permission` | **已实测通过（MCP 匹配坑）** | **关键实测发现**：当 Grok 调用通过 `mcpServers` 注入的 MCP 工具时，`toolCall._meta["x.ai/tool"].name` 为 `"use_tool"`，而真正的 MCP 工具名位于 `toolCall.title`（如 `"probe_mcp__ping_probe"`）与 `toolCall.rawInput.tool_name`（且 `rawInput.variant === "MCPTool"`）。Crossnode Bridge 工具白名单放行必须检查 `rawInput.variant === "MCPTool"` + `rawInput.tool_name` / `title` 匹配 `crossnode__` 前缀！响应格式为 `{ outcome: { outcome: "selected", optionId: "allow-once" \| "always-allow" \| "reject-once" } }`。 |
| Grok → Host | `session/update` 通知 | **已实测通过** | `agent_thought_chunk`、`agent_message_chunk`、`tool_call`、`tool_call_update`、`plan`、`available_commands_update`、`config_option_update`、`session_info_update`（自动生成会话标题）。 |
| Grok → Host | `_x.ai/session_notification` 通知 | **已实测通过** | `model_changed`、`session_summary_generated`、`auto_compact_started`、`auto_compact_completed`、`turn_completed`（含完整 `usage` 和 `elapsed_ms`）、`hook_run_started`、`hook_execution`。 |

### 3.3 待后续验证项（台账保留）

- `session/cancel` 在流式生成中取消的精确 `stopReason` 与进程恢复状态。
- `ask_user_question` 工具触发时在 ACP 通道的帧格式（是走 `session/request_permission` 还是专用请求）。
- 轮内插话（steering / `_x.ai/queue/*`）是否支持在 `session/prompt` 进行中追加消息。
- Premium+ 账号下 `reasoning_effort` 与第三方模型在 `configOptions` 中的精确字段与切换表现。
- Linux / macOS 远端节点上 `grok` 的路径发现与 ACP 行为验收。

## 4. Crossnode 能力映射设计

| Crossnode 能力 | Grok 映射方案 |
|---|---|
| `provider` ID / 展示名 | `grok` / `Grok` |
| 运行时模式 | `persistent-runner.ts` 常驻 ACP v1（`grok-runtime.ts`，无独立 one-shot runner） |
| 权限模式映射 | `read_only`: `yoloMode: false, autoMode: false` + 拒绝所有非 bridge 原生工具；`default`: `yoloMode: false, autoMode: false` + 非 bridge 工具走 Crossnode 审批/自动回应；`plan`: `session/set_mode('plan')`；`auto`: `autoMode: true`；`full_access`: `yoloMode: true`（或 `--always-approve`） |
| Crossnode MCP 透传 | `RuntimeBridgeGate` scoped `.mcp.json` → 解析为 ACP `mcpServers` 传入 `session/new`、`session/resume` 或 `session/load`；`session/request_permission` 识别 `rawInput.variant === 'MCPTool'` 且 `tool_name` / `title` 匹配 Crossnode bridge 前缀自动 `allow-once` |
| 账号与额度读取 | 账号：`grok-account.ts`（`grok whoami --format json` + `grok about --json` + `auth.json` / `XAI_API_KEY`）；额度：`quota-grok.ts`（优先常驻 ACP `_x.ai/account/usage` 或 `grok usage --json`，返回标准 `weekly` 窗口 `used_percent` + `resets_at` + `plan_type`） |
| 模型目录与热切换 | `grok-model-catalog.ts`（ACP `initialize` / `_x.ai/models/list` + 静态 fallback）；运行中通过 `session/set_config_option`（纯字符串 `value`）原地切换，支持 `grok_live_settings: true` |
| 会话恢复 / 分叉 / 压缩 | 恢复优先 `session/resume`，旧端使用 `session/load`，保留 `replaying` 保护；分叉：`_x.ai/session/fork` + `session/load`；压缩：`session/prompt('/compact')` |
| 二进制发现 | `agent-discovery-adapters.ts` 注册 `grokAdapter`：`binaries: ['grok']`，扫描 `GROK_HOME/bin`、`D:\GrokCLI\bin`、`~/.grok/bin`、`PATH` |

## 5. 2026-12-13 目录容错与模型热切换

`availableModels` 与 `configOptions` 按模型 ID 逐项过滤，保留合法条目、有效默认模型及最终目录校验。模型与推理档位接受 ACP 分组。启动及热切换使用同一个选择规则。模型选择器可用且 `initialize._meta.modelState._meta.acceptsUnlistedModelIds` 为 `true` 时，允许提交符合模型 ID 契约的自定义值。推理档位仍需实际通告。

- **真实 CLI**。Windows Grok 2.0.15 隔离执行 `initialize`，协议为 1，上述能力值为 `true`。未发起认证、会话或模型请求。
- **隔离测试**。模拟 ACP 覆盖混合非法条目、启动自定义模型、切回列表内模型、再切回自定义模型，以及未通告、缺少选择器和 RPC 拒绝。真实自定义模型切换未实测。

## 6. 自带 subagent（2026-12-24）

- **工具**：`spawn_subagent`。随包文档写明 `run_in_background` 默认 `true`；Crossnode 在父会话回答后结束本轮，所以策略提示要求本轮内取回结果。
- **关闭**：`subagent_policy` 为 `off` 时，以环境变量 `GROK_SUBAGENTS=0` 启动。该变量只在启动时读取，因此 `off` 与其他档位互换会更换进程（`runtime-config-stamp.ts`）。
- **子会话通知**：Grok 会把 subagent 自己会话的正文和标题也发到同一条连接，`params.sessionId` 是子会话 ID。运行时只处理本会话的通知；子会话的权限请求仍走权限检查。
- **真实 CLI 2.0.15**：完全访问的 worker 权限下派发一次，结果在本轮内返回；`GROK_SUBAGENTS=0` 时没有派发。显示与单独停止未接入。

## 7. 快速模式 Fast（2026-12-31，真实 CLI 2.0.25）

第 3.2 节“Plus 只通告 `model`”是 2.0.15 上的结果。以下在 2.0.25 上用已登录账号实测。另用 `grok-runtime.ts` 对 Composer 2.5 各跑了一轮开启和关闭，都正常回答；开启后的实际速度和计费未验收。

- **会话配置项**：`configOptions` 里有独立的 `{ id: "fast", name: "Speed", type: "select" }`，取值是字符串 `"false"`（Standard）和 `"true"`（Fast）。用 `session/set_config_option` 切换，会话中途可改，不用重启进程。
- **按模型通告**：模型列表每一行的 `_meta.modelOptions` 写明该模型有没有 `fast`。实测 Grok 4.7、4.6 和 Composer 2.5 有；Auto、Claude Opus 5.6 没有，切到这类模型后 `configOptions` 里也没有这一项。
- **换模型会重置**：从开着 Fast 的 Grok 4.7 切走再切回，`fast` 变回 `"false"`。
- **其他写法**：`model` 的值也接受 `grok-4.7[fast=true]` 和 `grok-4.7-high-fast`，结果同样体现在 `fast` 项上。Crossnode 不用这两种写法，模型 ID 校验也不接受方括号。
- **费用和套餐（官方文档 `agents-window/models-and-pricing.md`）**：Grok 4.7、4.6 的 Fast 单价是标准价的 2 倍，Composer 2.5 的输入、输出是 6 倍。Plus 固定关闭 Fast，Premium 及以上可选。

Crossnode 的接法：

- 选择保存在 `native_controls.fast_mode`，界面和 `/fast` 与 Codex 共用。Host 用 `grok_modes.fast_mode` 表示能保存这个选择；开关只在目录写明当前模型支持时出现。
- `grok-runtime.ts` 在每轮发送前把 `fast` 设成所选值，换模型后因此会自动补设；没选过就是 Standard。`/compact` 不改动它。
- 当前会话没有通告 `fast` 时按 Standard 正常回答。Grok 拒绝开启时也按 Standard 继续；拒绝关闭时本轮不发送，避免按更高的价格计费。
- 旧版 CLI 不通告 `modelOptions`，支持情况记为未知，开关不出现。

## 8. 上下文占用（2026-12-31，真实 CLI 2.0.25，Composer 2.5）

三个来源的含义不同，不能混用：

| 来源 | 含义 | 实测 |
|---|---|---|
| `turn_completed.usage`、`session/prompt` 的 `_meta.usage` | 本轮所有模型调用的累计用量，用于计量 | 连续读四个文件，5 次调用，`inputTokens` 为 120134；恢复会话后的首轮只有 1 次调用也报了 36364 |
| `session/prompt` 的 `_meta.totalTokens` | 本轮结束时的窗口占用 | 同两轮分别为 28635、18200；`/compact` 和 `/context` 返回 0 |
| `_x.ai/session/info` 的 `context` | 窗口占用、窗口大小和分类 | `used` 与上一行一致，压缩、恢复后也正确；耗时约 60–150 ms |

- **`context` 的字段**：`used`、`total`、`systemPromptTokens`、`toolDefinitionsTokens`、`messageTokens`、`freeTokens`，以及 `usageCategories`（`Skills`、`MCP servers`）。各项之和小于 `used`，差额约 5.4k，Grok 没有说明。会话的首次模型调用结束前 `used` 为 0。
- **`MCP servers`**：只含服务说明。接入一个工具描述约 4,500 token 的测试服务，这一项只增加 22。
- **压缩通知不可靠**：`auto_compact_completed.tokens_after` 仍等于 `tokens_before`（28635），实际已降到 18108。
- **`/context-window`**：经 `session/prompt` 发送时被当成普通消息交给模型，不会改窗口。

Crossnode 的接法：本轮结束先用 `_meta.totalTokens` 更新占用，再后台读取 `_x.ai/session/info`，换成 Grok 的窗口大小和分类，差额记为“其他”。读取失败时保留占用，分类按本地消息估算。消息内部的构成（用户、回复、工具）由 Crossnode 按看到的内容折算；恢复或压缩过的会话看不到全部消息，不显示这一层。计量仍用整轮累计的 `usage`。
