# Google Antigravity Python SDK 接口档案

资料日期：2026-11-10。固定官方包 `google-antigravity==0.1.23`；Python `>=3.10`；PyPI 标记 Alpha。**仅下载并静态解析官方 wheel，未安装、导入、登录、运行编译运行时或调用模型。**

本档与 Gemini CLI、Google Gen AI SDK、Antigravity 云端 REST/gRPC Agent API 分开维护。不能把它们的认证、会话 ID、停止语义或消息协议互相套用。

## 资料入口与证据

| ID | 官方入口 | 本次用途 |
| --- | --- | --- |
| sdk-overview | https://antigravity.google/docs/sdk/overview | Python SDK 定位与导航 |
| sdk-pypi | https://pypi.org/project/google-antigravity/0.1.23/ | 版本、平台、许可证、依赖 |
| sdk-package-json | https://pypi.org/pypi/google-antigravity/0.1.23/json | 可复查分发物与哈希 |
| sdk-repo | https://github.com/Google-Antigravity/antigravity-sdk-python | 官方源码与 examples |
| sdk-local-models | https://antigravity.google/docs/sdk/local-models/ | 本地模型连接方式 |
| sdk-personas | https://antigravity.google/docs/sdk/personas/ | system instructions |
| sdk-tools | https://antigravity.google/docs/sdk/tools/ | tools、skills |
| sdk-mcp | https://antigravity.google/docs/sdk/mcp/ | stdio / Streamable HTTP MCP |
| sdk-policies | https://antigravity.google/docs/sdk/policies/ | 权限策略和用户审批 |
| sdk-subagents | https://antigravity.google/docs/sdk/subagents/ | 子 Agent 隔离与配置 |
| sdk-output | https://antigravity.google/docs/sdk/structured-output/ | 多媒体、流式与结构化输出 |
| sdk-lifecycle | https://antigravity.google/docs/sdk/lifecycle/ | hooks、triggers、持久化 |

源码证据是 Linux x64 wheel：`google_antigravity-0.1.23-py3-none-manylinux_2_17_x86_64.musllinux_1_1_x86_64.whl`，45,219,152 字节，SHA-256 `6b1dfa14090ce8cf10395074eecab2bf20cb49ceed3a2603d39803951c9884e2`。仅解出 Python 文本和分发元数据；原包仍含所需平台编译运行时，不应从源码仓库 checkout 推断可直接运行。

机器清单：[sdk-inventory.json](sdk-inventory.json)。完整签名与字段：[SDK-INVENTORY.md](SDK-INVENTORY.md)。源码条目来自 Copyright 2026 Google LLC、Apache-2.0 分发内容，许可证保留在 [SDK-LICENSE.txt](SDK-LICENSE.txt)。此文是 Crossnode 的独立整理，不是 Google 官方承诺。

## 清单范围

静态扫描 43 个非测试、非生成 protobuf 的 Python 源文件，得到 865 个唯一声明键：156 class、263 field、181 method、56 property、47 module alias/constant、72 function、90 class value。根 `google.antigravity.__all__` 有 39 项。键为 module/owner/name/kind，重载归并；不同对象同名成员保留。

声明中的非私有名称包括基础协议和实现辅助类，不能全部视为推荐稳定入口。继承字段沿 bases 查阅；私有基类的继承字段、多态生成方法、Pydantic 自动成员及懒加载 beta 的运行时完整展开不包含在“865”中。未执行运行时 introspection，故不宣称枚举所有可能动态属性。尤其不能用“清单未出现某方法”证明所有版本都不支持该能力。

## 分层结构

| 层 | 对象 | 责任与限制 |
| --- | --- | --- |
| 高层 | `Agent(config)` | async context 生命周期、工具/hook/策略接线；`chat()` 返回可流式消费响应 |
| 会话层 | `Conversation.create(strategy)` | send、receive、history、usage、cancel、disconnect；可控制连接生命周期 |
| 后端协议 | `Connection` / `ConnectionStrategy` | 统一会话发送接收和取消接口；不代表有公开可重连任意远端服务的客户端 |
| 默认本地后端 | `LocalAgentConfig` / `LocalConnectionStrategy` | 包内 localharness 编译进程 + 本地 WebSocket；生命周期由 SDK 管理 |
| 其他本地后端 | `LocalOpenAIAgentConfig` / `LiteRTAgentConfig` / `LiteRTBackend` | 本地 OpenAI-compatible 与 LiteRT 模型路径，支持范围不能套用默认后端 |
| 扩展 | ToolRunner、hooks、policy、triggers | 应用工具执行和交互；不会自动获得 Crossnode grant |

`ANTIGRAVITY_HARNESS_PATH` 可以覆盖默认运行时路径；源码优先检查传入 env，再环境变量，再 wheel 元数据和 resources。它是编译运行时路径，不是 `agy` CLI 路径。不要把内部 protobuf/WebSocket 消息当成 CLI 的公开协议。

## Agent 与 Conversation

| API | 返回/用途 | Crossnode 设计约束 |
| --- | --- | --- |
| `Agent.__aenter__()` / `__aexit__()` | 建立/释放完整 Agent | 不能在本机 SSH 断开时自动退出云端 context，造成云任务被杀 |
| `Agent.chat(prompt)` | `ChatResponse` | 返回 wrapper 不等于本轮已完成；须读至终态 |
| `Agent.conversation` | 底层会话 | 需要准确连接和 native session 绑定 |
| `Agent.conversation_id` | 未启动可为 None | 原生确认 ID 与本地预分配 ID 分开保存 |
| `Agent.sandbox_status` | `SandboxStatus` 或 None | 观察到 unavailable 时须按 Crossnode 权限约束处理 |
| `Agent.beta.run_workflow(...)` | beta 工作流结果 | 静态 `@beta` 方法，不当作无 beta 前缀的稳定方法 |
| `Conversation.create(strategy,...)` | 异步创建会话 | 低层方式必须明确 own/close 责任 |
| `send(prompt,...)` | 发送 Content | 不能因为传输错误无条件重发 mutation |
| `receive_steps()` / `receive_chunks()` | 语义完整步骤/增量块 | 同一结果的增量和终态不得重复渲染 |
| `chat()` | 便捷发送与响应包装 | 仍应有同一输入的幂等与确认账本 |
| `history` / `last_response` / `turn_count` | 客户端会话观察 | 不是跨进程恢复的唯一权威存储 |
| `compaction_indices` | 压缩边界 | 仅观察，不等于公开 `/compact` RPC |
| `clear_history()` | 清客户端历史 | 不等于恢复会话回退、分支或文件回滚 |
| `is_idle` / `wait_for_idle()` | 空闲判断与等待 | 必须和 Crossnode 未完成工具/审批一起判断 |
| `wait_for_wakeup(timeout=300.0)` | 后台唤醒等待 | 不是网络重连确认 |
| `cancel()` | 取消当前轮 | 需要验收确认后才能向 UI 宣告停止完成 |
| `disconnect()` | 释放后端连接 | 与临时本机观察通道断开严格区分 |
| `total_usage` / `trajectory_usages` / `last_turn_usage` | 用量累计/轨迹/本轮 | 不等于账号订阅额度或套餐 |

### 停止与断线的关键区别

0.1.23 的 `LocalConnection.cancel()` 发送 `halt_request=True`；`disconnect()` 则会取消读取任务、关闭 WebSocket、关闭编译进程 stdin，再等待退出，必要时 terminate/kill。意外 WebSocket 关闭会产生 `AntigravityConnectionError`，并结束步骤队列。因此 **SDK 的 disconnect 不是“保留云任务、仅断开观察者”**。这一结论来自版本源码；没有真实故障注入验收。

建议将 SDK Agent 放在 CNS 所拥有的独立云端进程中，由 Crossnode 的 durable journal/lease 控制本地观察与恢复。先验证真正的 halt/idle/持续复用行为，再把 cancel 接入“停止当前回复”；不要因本地主机关闭 observation 就调用 SDK disconnect。

## 配置与身份

`AgentConfig` 声明的基础字段：`system_instructions`、`capabilities`、`tools`、`policies`、`hooks`、`triggers`、`mcp_servers`、`workspaces`、`conversation_id`、`session_continuation_mode`、`save_dir`、`app_data_dir`、`response_schema`、`skills_paths`、`inline_skills`、`subagents`、`debug_config`、`retry_config`、`budget_config`、`compaction_config`。`BaseLocalAgentConfig` 添加 `env`，`LocalAgentConfig` 添加 `model/models/api_key/vertex/project/location`。各字段默认表达式和所有构造签名见机器/签名清单。

| 配置组 | 详细说明 |
| --- | --- |
| `workspaces` | 默认本地配置为当前工作目录；转为规范化路径。不能让云端 workspace 假装是 Windows 本地项目 |
| `env` | localharness 子进程环境；仅传明确允许的凭据引用，不能把本机所有环境跨服务器复制 |
| `system_instructions` | 字符串、`CustomSystemInstructions` 或 `TemplatedSystemInstructions`/sections；不能代替工具授权 |
| `save_dir` | 未设置时可创建临时目录，不适合要求重启恢复的产品默认值 |
| `app_data_dir` | 显式提供时要求绝对路径；源码默认位于 `~/.gemini/antigravity` |
| `debug_config` | tracing/logging；原始日志可能含工具参数、提示和运行时错误，不宜直传前端 |
| `retry_config` | API 与模型输出重试，不是项目命令幂等保障 |
| `budget_config` | model/tool calls、input/output/total tokens 上限；LIFETIME/FORWARD_LOOKING |
| `compaction_config` | `token_threshold`；不能假设存在 Claude 的 resume-at/fork/compact 控制接口 |
| `.lightweight()` | 返回轻量预设副本，可能调整工具、subagents、压缩阈值 |
| `.eval()` | 评测预设包括 `allow_all`、daemon command 等；不能直接用于普通 Crossnode 会话 |

### 官方 Python SDK 认证范围

本次声明确认 `GeminiAPIEndpoint` 使用 `api_key` 或 `GEMINI_API_KEY`；`VertexEndpoint` 支持 API key Express 或 project+location/ADC，不能混用两套模式。环境包括 `GOOGLE_GENAI_USE_VERTEXAI`、`GOOGLE_GENAI_USE_ENTERPRISE`、`GOOGLE_CLOUD_PROJECT`、`GOOGLE_CLOUD_LOCATION`。显式配置覆盖环境变量的细节应按固定版本实际构造核验。

**未在这一 Python SDK 的公开配置中确认可直接继承 `agy` 的 Google 订阅 OAuth 登录、读取用户邮箱/套餐/剩余额度的 API。** 不把 CLI 登录、SDK API key、ADC 当成同一身份；不从 usage 推套餐。官方概览还链接到 Gemini API Antigravity Agent 的托管服务，该 REST/gRPC 产品需另建档，不能把其接口计入本地 SDK。

## 模型与思考强度

`ModelTarget(name, types, endpoint)` 绑定模型用途与端点，types 枚举为 TEXT/IMAGE。`GeminiAPIEndpoint.options` 与 `VertexEndpoint.options` 使用 `GeminiModelOptions(thinking_level,service_tier,max_output_tokens)`。`thinking_level` 枚举为 minimal/low/medium/high/extra_high；service tier 为 standard/priority/flex。枚举出现不保证任意模型和账号都支持。

源码默认模型字符串属于版本预设，不是账号可用模型目录；不能用它替代原生查询或强行给用户承诺可调用型号。未确认与 Claude 常驻进程相同的公开运行中 `setModel/setEffort` 方法，若设计运行中切换必须先核实后端支持或冷恢复边界。

## 流事件、返回类型与多媒体

`ChatResponse` 自身 async iterator 只给 Text 字符串；`.chunks` 给 `StreamChunk | ToolCall | ToolResult`，`.thoughts` 给推理文本，`.tool_calls` 给工具调用。`resolve()` 消费完整流；`text()` 聚合正文；`structured_output()` 消费并取结构化结果；`usage_metadata` 与 `stop_reason` 是观察属性；`cancel()` 取消活动轮。源码通过共享缓存和独立 cursor 支持多个消费者，已保存流错误会在到达末尾时重新抛出；这不是断网事件日志的持久化。

`Step` 包括 `id/step_index/trajectory_id/parent_trajectory_id/depth`、type/source/target/status、正文及增量、thinking及增量、tool_calls/error、`is_complete_response`、structured_output、workflow_progress、usage_metadata。StepType 为 TEXT_RESPONSE/TOOL_CALL/SYSTEM_MESSAGE/COMPACTION/FINISH/THINKING/UNKNOWN；StepStatus 为 ACTIVE/DONE/WAITING_FOR_USER/ERROR/CANCELED/UNKNOWN。`step_index` 不能脱离 trajectory_id 作全局唯一键。

`ToolCall` 有 name/args/id/step_id/canonical_path/server_name；`ToolResult` 有 name/id/step_id/result/error/exception/server_name。前端用两者关联生命周期；观察到错误结果不代表可更换幂等键重试。`StopReason` 有预算耗尽和 QUOTA_EXHAUSTED 等，UNSPECIFIED 不自动等价成功。

`Image/Document/Audio/Video` 从私有 `_BaseMedia` 继承 data:bytes、mime_type、description 及 `from_file`；这些继承项不在仅非私有定义的自动清单中展开，故在此明确补齐。顶层 `from_file`、`from_bytes` 也可建立 Content。读路径发生在 Python SDK 所在主机，不会自动访问 Windows 本地文件。

## 工具、权限与交互

| 类型/入口 | 作用 |
| --- | --- |
| `CapabilitiesConfig` | enabled_tools/disabled_tools、subagent限制、command配置、输出截断、MCP最大输出等 |
| `BuiltinTools` | 文件、命令、subagent、workflow、image、web、finish；read_only/nondestructive/minimal/default 等预设 |
| `RunCommandConfig` | enable_daemons、timeout_seconds、enable_sandbox |
| `ToolRunner.register/unregister/execute/process_tool_calls` | Python工具 schema 与执行管线 |
| `ToolContext.conversation_id` | 将调用关联原生会话；不是 Crossnode grant |
| policy `allow/deny/ask_user/enforce` | 允许、拒绝、审批及组合，存在重载与工具路径匹配 |
| `allow_all/deny_all/safe_defaults/confirm_run_command/workspace_only/auto` | 策略预设；自动授权不适合未经审阅的本地工具 |
| `HookResult` | allow/message/modified_args |
| `AskQuestionInteractionSpec` / QuestionResponse / QuestionHookResult | 多选/自由输入/跳过/取消；可映射既有持久用户问答链 |
| `StopArgs/StopHookResult/StopDecision` | 结束行为及允许继续，不把 stop hook 当停止按钮 |

**版本差异：** PyPI README 的一处说明称 Agent 默认只读；0.1.23 wheel 的 `BaseLocalAgentConfig` 实际默认 `CapabilitiesConfig()`、policies 为 `confirm_run_command`，`LocalAgentConfig` docstring 也明确 all tools enabled，shell 需许可。接入必须显式指定工具能力与策略；不要依赖这两种描述中的任一默认值来保证权限。

**沙箱边界：** `RunCommandConfig.enable_sandbox` 默认 False；`Agent.sandbox_status` 注释说明请求沙箱但不可用时可能发生 unsandboxed 执行。Crossnode 若承诺必须沙箱，应在执行前确认可用并拒绝不满足的运行，不能只读到配置开关就向用户显示隔离完成。

## MCP、skills、subagents 与 hooks

MCP 的公共配置是 `McpStdioServer(name,command,args,env,...)` 或 `McpStreamableHttpServer(name,url,headers,timeout,sse_read_timeout,terminate_on_close,...)`。共用 BaseMcpServerConfig 的 timeout_seconds、enabled_tools、disabled_tools、force_all_tools_eager。两种 enabled/disabled 选择的互斥、名称命名和HTTP认证都需按固定类型验证。

stdio MCP 在 SDK 所在主机启动。Crossnode 的本地项目工具仍须经过原 Host、grant、审批与幂等账本；不能因为可接 MCP 就开放云端原生命令访问本机。未确认独立的运行中 MCP 定向重连/状态诊断公有 API，不能照搬 Claude 接口名称。

Skills 使用 `skills_paths` 或 `InlineSkill`；Local 配置不支持同时设置 inline_skills 与 skills_paths。InlineSkill 声明 allowed_tools、dependent_tools、dependent_skills、metadata，但这些说明不自动替代 Crossnode 授权。`SubagentConfig` 包括名称、说明、system instructions、capabilities、tools、model、skills_config；allowed_subagents 必须匹配已声明名称。

公开 hook decorators：`on_session_start/on_session_end/pre_turn/post_turn/pre_tool_call_decide/post_tool_call/on_tool_error/on_interaction/on_compaction/stop`，对应上下文 SessionContext/TurnContext/OperationContext 及 Decide/Inspect/Transform 分类。`on_interaction` 是重要人机入口；不要在 SDK worker 的终端直接等 stdin 而丢失本地持久请求。

Triggers 包含 `every` 等背景调度，TriggerRunner 负责发送触发通知。触发可能在用户未主动发送时继续产生工作，默认接入应保持关闭，显式功能授权后再与 Crossnode 后台任务账本整合。

## 保存、恢复与缺口

官方生命周期指南要求 conversation_id 至少32字符，仅字母数字和连字符，不允许下划线。恢复需同时绑定同一身份、save_dir、app_data_dir、workspaces 与工具/权限配置。`SessionContinuationMode` 声明 RESUME、CREATE_OR_RESUME、CREATE_ONLY；明确恢复已存在会话时优先核实 RESUME，避免“恢复失败悄悄新建”的误导。

本次未确认公共接口支持：任意消息 ID 编辑分支、原生历史 fork、文件 rewind、查询服务器执行中的任务并重新附着、断线后的 exactly-once 输入确认、动态更换模型与强度、账号订阅目录、quota端点。这里标的是档案缺口，不是对未来版本“不存在”的断言。

接入前至少隔离验收：同ID正常恢复与错误ID拒绝、cancel后同上下文下一轮、工具执行前后断线/ACK丢失、交互等待和Host重启、不同执行用户配置隔离、沙箱不可用、MCP图像大结果、API输出限流重试。SDK默认连接负责回收进程，Crossnode应验证常驻容器边界后再让其承接真实会话。
