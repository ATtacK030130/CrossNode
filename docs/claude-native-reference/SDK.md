# Claude Agent SDK：原生接口选型与使用边界

核对日期：2026-11-09。固定发行包：`@anthropic-ai/claude-agent-sdk@0.3.312`。本章面向 Crossnode 的 Claude Code 集成，不把 Anthropic Messages API、Managed Agents REST 或 Claude 网页产品内部接口当成 Claude CLI 的同一种接口。

## 先查什么

1. **查公开功能与适用场景**：使用下方导航和[官方 TypeScript 参考](https://code.claude.com/docs/en/agent-sdk/typescript)。
2. **查当前固定版本是否真的声明、参数是什么**：打开 [SDK-INVENTORY.md](SDK-INVENTORY.md)。它包含本包所有导出和公开成员，不只列常用功能。
3. **查 CLI 是否支持、模式是否适用**：SDK 选项最终可能转换成 CLI 启动参数或控制请求。确认 CLI 版本、print/headless 模式和实际能力回执，不能仅看 `--help` 是否出现该名字。
4. **查版本差异**：官方网页滚动更新，发行包是固定快照；二者差异见本章末尾。缺失字段不能凭网页直接加进当前版本。
5. **查 Crossnode 证据**：原生启动、上下文、授权、事件持久化和恢复是不同验收项目。函数存在不意味着跨 SSH 重连就已实现。

## 档案范围与完整性

本版清单从 `package.json.exports` 出发，解析每个入口对应的 TypeScript 声明 AST，追踪显式导出、类型导出、星号重导出和本包类型依赖。结果是 **7 个入口、378 个去重公开定义、747 个入口映射、3634 个公开成员声明（含嵌套字段）**，另有 **53 个非导出的形状依赖**。

- 每个公开定义只展开一次。`/core`、`/browser` 的重导出和 `/sdk-tools.js` 别名只指向规范定义。
- 对象内联字段递归列出；联合分支用 `<union:n>` 区分，交叉类型用 `<intersection:n>` 区分。这些是文档路径，不是运行时字段名。
- 命名类型的继承／引用保持为引用，不把相同基类字段反复抄入每个派生定义。
- 第三方依赖类型和 JavaScript 标准库不在此处复制；类的 private/protected 成员不属于公共 API。
- “非导出形状依赖”用于读懂公开类型，例如 `Settings` 引用的 schema；不能据此调用该内部函数。
- “声明导出”不自动表示稳定。`@alpha`、`@deprecated`、experimental 标记保留，控制类型也不等于官方承诺稳定的原始 wire 协议。
- 运行文件另作只读导出核验。源码包中存在但没有 `.d.ts` 的额外导出单列，不伪装为已公开能力。

**“完整”限定于以上固定发行包和记录的官方资料快照。** 不声称列尽未发布、内部开关、账号下发功能或未来版本。动态工具、skills、插件和 MCP 的最终可用性应读取运行时能力列表。

## 包入口

| 入口 | 用途 | 选型注意 |
| --- | --- | --- |
| `@anthropic-ai/claude-agent-sdk` | 本地进程运行、会话管理、MCP 与配置 API | 主要集成入口；18 个声明函数，另有类和常量 |
| `…/core` | 适合打包的核心运行入口及类型重导出 | 19 个声明运行值；没有显式值导出的函数不能因 `export type *` 就当作可调用 |
| `…/extract` | `extractFromBunfs` | Bun 单文件打包路径处理；不是会话接口 |
| `…/browser` | 基于 WebSocket/SSE 的远程 Query 客户端 | 浏览器传输需要相应服务端；并非任意 SSH CLI 的直接替代 |
| `…/bridge` | 远程 Code 会话工作端、凭据和传输句柄 | alpha 接口；需符合远程服务的身份及生命周期要求 |
| `…/sdk-tools` | 原生工具输入／输出类型 | 仅类型入口，不启动工具 |
| `…/sdk-tools.js` | 上一入口的兼容导入路径 | 与 `/sdk-tools` 同一声明文件；不重复算第二套 schema |

完整入口导出映射见[规范索引](SDK-INVENTORY.md#入口与去重映射)。不要把 `/browser` 的 `query` 与根入口的 `query` 混用：名称相同，传输与初始化条件不同。

## 顶层函数导航

下表是用途导航；唯一签名和字段定义在完整索引中。

| 工作内容 | 公开入口 |
| --- | --- |
| 启动并运行 | `query`、`startup`、`prewarm` |
| 定义内嵌 MCP 服务 | `tool`、`createSdkMcpServer` |
| 会话枚举和读取 | `listSessions`、`getSessionInfo`、`getSessionMessages` |
| 子 Agent 历史 | `listSubagents`、`getSubagentMessages` |
| 会话修改 | `forkSession`、`renameSession`、`tagSession`、`deleteSession` |
| 外部存储 | `importSessionToStore`、`foldSessionSummary`；配套 `SessionStore`、`InMemorySessionStore` |
| 配置解析 | `resolveSettings`、`filterEscalatingDefaultMode` |

本地常量与错误类型也在清单内：`AbortError`、`BUILTIN_TOOL_NAMES`、`LEGACY_TOOL_NAME_ALIASES`、`HOOK_EVENTS`、`EXIT_REASONS`、`SYSTEM_PROMPT_DYNAMIC_BOUNDARY`、`ORG_POLICY_LIMIT_PREFIXES`、`USAGE_LIMIT_ERROR_PREFIXES`、`USAGE_TRANSITION_PREFIXES`、`USAGE_WARNING_PREFIXES`。工具名和 Hook 名应以该版本枚举为准，不自行拼写或假定旧别名永远存在。

## 启动、热准备与持续会话

`query` 返回异步消息流，同时暴露 `Query` 控制方法。输入可为单条提示或异步用户消息流；持续进程与每次重新启动 CLI 的成本不同。[官方流式输入](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode)

`startup` 把初始化与发送提示分开，得到 `WarmQuery`；`prewarm` 只准备尚未绑定会话的进程，得到 `SpareProcess`，随后 claim。`prewarm` 不能直接带 `resume`、`continue` 或 `forkSession` 当作已恢复会话。初始化成功也不等于模型已接收用户输入。

### Crossnode 的 SDK 预热接入（2026-11-10）

固定 SDK `0.3.312` 使用根入口导出的 alpha `prewarm()`；该固定版本的 `/core` 入口没有此导出。`SpareProcess` 没有将底层进程移交现有适配器的公共方法。Crossnode 让 SDK 保持唯一的原生标准输入输出所有权，通过内部适配将公开 `Query` 方法、消息及回调交给原有回合状态机；未实现私有 `claim_session` wire。

- 只为显式新建或选中的空远程 Linux Claude 会话准备进程；同节点最多保留一个未交给真实回合的空会话，最长五分钟。读取历史、界面轮询、恢复、分支和压缩不会创建备用。
- 固定执行身份、配置与凭据范围、项目目录、原生权限、模型及 MCP 模板。准备时没有本轮项目 grant；首次输入先按现有持久命令规则接纳，再核对配置并领取。尚未准备好或配置不匹配时走原冷启动。
- 2026-11-11 起，新 Host 会在首条消息前用公开 `claim()` 绑定正式目录和会话，再读取 `Query.getContextUsage({detail:'summary'})`；持续输入队列保持开放，在权限确认前不 yield 用户消息。旧 Host 未声明请求时沿用首次真实回合才 claim 的行为。默认 `settingSources` 与原 CLI 的 user/project/local 来源保持一致，保留显式排除配置来源的设置。原生 claim 与 Crossnode 回合领用是两个阶段，不能把已绑定初始会话当成已获项目权限。见 [初始上下文](../CLAUDE_INITIAL_CONTEXT_20261111.md)。
- `CanUseTool` 的 `matchedAskRule` 表示显式审批规则，不等于原始协议的 `requires_user_interaction`；不能把前者映射为后者而让合法审批被直接拒绝。AskUserQuestion、执行审批和 MCP elicitation 继续分别处理。
- 仅确认是 `cwd_not_found`、`env_key_not_claimable`、`project_settings_not_claimable`、`permission_mode_not_claimable`，且未成功认领、未交出用户输入时，允许同一已接纳命令冷启动一次。`option_not_applied`、设置应用失败、一般认领失败及传输未知都不授权重发；没有用户输入也不代表 SessionStart hooks 没有副作用。
- SDK `interrupt()` 没有取消排队输入的参数。无排队输入时，仍须真实中断收据、当前输入取消生命周期、关联结果和工具排空才能保留进程；有未清除队列则保留原关闭兜底，不补造 `cancelled` 字段。
- 断线恢复继续依赖 Crossnode 的原 worker、lease、持久事件和原操作对账，SDK 的 `resume` 不替代这些职责。已结束旧会话保持原生 ID 和运行路径。
- 取消时观察通道可能落后于本地工具请求。原 owner 小记录保存本轮已持久的真实 promptAnchor；确认停止后按 command/lease/提示哈希补回上下文身份，不重读整份历史、不虚构完成或恢复权限。新命令清除旧回执，新持久记录保存实际提示哈希以支持 Host 重启后的取消恢复。

原生接口与实现边界分别见[官方 prewarm](https://code.claude.com/docs/en/agent-sdk/typescript#prewarm)、[主档案](../CLAUDE_NATIVE_INTERFACES.md)。验证版本、场景、构建和加载状态以本次 [接入验收报告](../../.scratch/claude-sdk-prewarm-integration-20261110/REPAIR_REPORT.md) 为准；接口枚举通过不代表运行验收通过。

`WarmQuery` 的本版公开成员是 `query`、`close`；`SpareProcess` 是 `claim`、`claimed`、`exited`、`close`，并继承资源释放协议。不要把这些不同对象都写成一个臆造的 `send` 方法。

`Query` 继承 `AsyncGenerator<SDKMessage, void>`；迭代器关闭、CLI 关闭、当前轮中断和后台任务停止是不同动作。

## Options 全字段查阅

本版有 **69 个顶层 Options 字段**。完整签名与嵌套字段在 [Options 定义](SDK-INVENTORY.md#sdk-sdk-d-ts-options)，这里按设计问题导航，不引入第二份字段定义。

| 设计问题 | 相关字段 |
| --- | --- |
| 会话选择、分支和原生身份 | `continue`、`resume`、`resumeSessionAt`、`resumeDropsTurn`、`forkSession`、`sessionId`、`persistSession`、`title` |
| CLI 进程与目录 | `cwd`、`additionalDirectories`、`projectConfigRoot`、`env`、`executable`、`executableArgs`、`pathToClaudeCodeExecutable`、`spawnClaudeCodeProcess`、`extraArgs`、`abortController` |
| 模型和执行预算 | `model`、`fallbackModel`、`thinking`、`effort`、`maxThinkingTokens`、`maxTurns`、`maxBudgetUsd`、`taskBudget`、`betas` |
| 工具和权限 | `tools`、`toolAliases`、`toolConfig`、`allowedTools`、`disallowedTools`、`canUseTool`、`permissionMode`、`allowDangerouslySkipPermissions`、`permissionPromptToolName`、`permissionPrompts`、`planModeInstructions`、`sandbox` |
| Agent、提示和扩展 | `agent`、`agents`、`systemPrompt`、`verbatimPrompts`、`skills`、`plugins`、`pluginDelivery`、`mcpServers`、`strictMcpConfig`、`hooks` |
| 原生用户交互 | `onElicitation`、`onUserDialog`、`supportedDialogKinds`、`perTaskStopAffordance` |
| 配置来源和持久化 | `settings`、`managedSettings`、`settingSources`、`sessionStore`、`sessionStoreFlush`、`loadTimeoutMs`、`enableFileCheckpointing` |
| 输出和观测 | `outputFormat`、`includePartialMessages`、`includeHookEvents`、`forwardSubagentText`、`promptSuggestions`、`agentProgressSummaries`、`debug`、`debugFile`、`stderr` |

不要把 CLI 的允许切换 bypass 开关误当成当前已选 bypass。也不要把测试用 `maxTurns` 隐式带入普通长任务。`settings` 与 `settingSources`、`systemPrompt` 字符串与原生预设都有不同语义，不能只按名字替换。[官方权限说明](https://code.claude.com/docs/en/agent-sdk/permissions)

## Query：全部 30 个本版直接成员

| 类别 | 成员 |
| --- | --- |
| 当前轮与进程 | `interrupt`、`streamInput`、`close` |
| 权限和模型 | `setPermissionMode`、`setMcpPermissionModeOverride`、`setModel`、`setMaxThinkingTokens` |
| 初始化和设置 | `initializationResult`、`reinitialize`、`applyFlagSettings`、`updateSettings` |
| 能力和身份 | `supportedCommands`、`supportedModels`、`supportedAgents`、`accountInfo` |
| 用量 | `getContextUsage`、`usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET` |
| 文件 | `readFile`、`rewindFiles`、`seedReadState` |
| MCP | `mcpServerStatus`、`reconnectMcpServer`、`toggleMcpServer`、`setMcpServers`、`readMcpResource` |
| 热加载 | `reloadPlugins`、`reloadSkills`、`reloadOutputStyles` |
| 后台任务 | `stopTask`、`backgroundTasks` |

每个成员的参数与返回值见 [Query 定义](SDK-INVENTORY.md#sdk-sdk-d-ts-query)。名称带 `EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET` 的方法必须按实验接口处理，不包装成稳定产品承诺。

`setMcpServers({})` 不能据此推断插件来源的 MCP 全被删除；`getContextUsage({detail:"summary"})` 和完整 token 计算有不同成本。`interrupt` 的结果不是命令已撤销的保证，宿主还要确认执行器最终状态。

## 会话恢复、编辑重发和分支：容易混淆的四条路径

| 用户意图 | 原生表达 | 边界 |
| --- | --- | --- |
| 在原会话末尾继续 | `resume: sourceId` | 追加新轮；不是替换旧输入 |
| 复制一个独立历史文件 | 顶层函数 `forkSession(sourceId,{upToMessageId})` | 包含目标记录；重映射 UUID；不复制原文件撤销历史 |
| 启动时从指定记录建立新上下文 | `resume + resumeSessionAt + forkSession:true`，可指定 `sessionId` | CLI 处理恢复／截断；不是上面同名函数 |
| 交互式回退再编辑 | CLI `/rewind` 或双 Esc 的对话恢复 | 交互 UI 行为；不能假定与 SDK 独立复制过程相同 |

`resumeSessionAt` 和 `upToMessageId` 均包含目标。编辑用户输入 U 时，传 U 会保留要替换的旧输入；应确定最后一条需要保留的链记录 P。P 可能是 system、tool_result carrier 或 structured_output attachment，而不一定是最后一个 assistant 文本。

本版 `resumeDropsTurn` 是**被丢弃轮的用户消息 UUID 字符串**。CLI 会检查被丢弃区间是否混入另一条用户输入、排队消息或通知；拒绝后不能自动去掉该保护重试，也不能把替换语义偷偷变为在源会话末尾追加。

`resumeSessionAt/resumeDropsTurn` 在 print/headless 启动路径使用，不能照搬到交互式 `claude --resume` 或原生后台 worker 模式。CLI 没把选项列在 `--help`，不足以证明 SDK 选项不存在；必须再核对声明与适用模式。[官方 Options](https://code.claude.com/docs/en/agent-sdk/typescript#options)

`rewindFiles` 只回退文件。当前本版公开 `Query` 未声明 `rewindConversation()`；内部出现 `rewind_conversation` 字符串不代表宿主可以依赖它。

## 消息、结果和原始控制流

本版 `SDKMessage` 的完整联合分支见 [SDKMessage](SDK-INVENTORY.md#sdk-sdk-d-ts-sdkmessage)。每个分支的 `type`/`subtype`、ID、工具和输出字段均在其规范定义展开。

设计时必须区分：

- **CLI 初始化**、**输入已写入**、**原生输入回显**、**模型输出开始**、**最终 result**、**后台任务结束**。一个阶段不能冒充另一个。
- `SDKUserMessage` 与 `SDKUserMessageReplay`；`type:"user"` 中也可能承载工具结果，不能一律当作用户文本丢弃。
- `SDKPartialAssistantMessage` 是增量；重放或拼接时须按原生身份去重。
- 成功／错误 result、压缩边界、任务状态变化、速率限制、权限拒绝、存储镜像错误、用户提示建议等是不同事件，不把它们都归为聊天文本。
- `SDKControlRequest`、`SDKControlResponse` 及其联合分支是声明层的协议结构；优先调用对应公开 `Query` 方法。需要直接适配 stdio 时，应固定版本并单独测试握手、请求 ID、取消和最终确认。
- 子 Agent 消息有自己的关联字段；不能让其会话 ID 覆盖主会话 ID。

目前 CLI 的原始传输与远程 Browser/Bridge 的传输并不共用所有保证。WebSocket/SSE 自动重连、SSH 重连、原生进程持久化、工具操作幂等是四件事；不能因为其中一个存在就声称整体不会重复执行。

## SessionStore 与历史格式

本版公开契约包含 `append`、`load`、`listSessions`、`listSessionSummaries`、`delete`、`listSubkeys`；字段和可选性见 [SessionStore](SDK-INVENTORY.md#sdk-sdk-d-ts-sessionstore)。

- `append` 保存有序原生记录；`load` 返回语义相同的完整记录。不能拿省略图片／工具结果的 UI 投影代替。
- `getSessionMessages` 构造的是恢复时有效链，自动压缩后可能只返回摘要后的内容。原始历史不等于当前模型输入。
- 独立 `forkSession` 会读取条目、重写会话和消息标识再保存，不能以对象存储复制或截断字节冒充它的全部语义。
- 子 Agent／附属记录涉及 `subpath` 和 `listSubkeys`。只存主 JSONL 不代表跨机器恢复了所有附属数据。
- 外部 store 的刷写、重试、去重、镜像错误与保留周期需要按官方契约实现；不能仅凭本地文件存在就推断外部存储完整。

[官方持久化契约](https://code.claude.com/docs/en/agent-sdk/session-storage)

## Hook、MCP、原生工具 schema

- Hook 的规范入口是 `HOOK_EVENTS`、`HookEvent`、`HookInput`、`HookJSONOutput`、`HookCallback`、`HookCallbackMatcher`；事件输入和特定输出由联合分支继续展开。不要把所有 Hook 都当成允许拦截的同步事件。
- MCP 配置联合类型覆盖本版声明的进程、HTTP/SSE、SDK 内嵌及其它原生支持形态；某个类型存在并不保证用户当前账号和 CLI 已启用它。
- `CanUseTool`、`PermissionResult`、`OnElicitation` 与 `OnUserDialog` 用于不同的授权／信息收集／界面交互，不能用“一律同意”回调代替。
- `/sdk-tools` 的 `ToolInputSchemas`、输出联合类型以及所有工具 Input/Output 定义已完整列入[索引](SDK-INVENTORY.md)。它们描述模型工具载荷，不是宿主可以直接调用的 SDK 方法。

更高层的设置字段、环境变量、完整 Hook 事件解释与插件配置由本档案的配置章节维护；这里只保留 SDK 类型入口，避免两处维护相互矛盾的参数表。

## Browser 与 Bridge

`/browser` 的公开自有定义涵盖 `OAuthCredential`、`AuthMessage`、`WebSocketOptions`、`SSEOptions`、`BrowserQueryOptions` 以及查询、序号、丢弃统计和暂停／恢复函数。`fromSequenceNum`、catch-up 截断和 delivery update 的语义不同：接收状态通知不一定持久重放。完整定义见[入口映射](SDK-INVENTORY.md#入口与去重映射)。

`/bridge` 的会话句柄涉及工作端 epoch、序号、短期凭据、重连、消息／控制请求以及退出；这是远程服务工作端协议，不应当作普通本地 CLI 的长期后台服务管理接口。固定版本类型中所有 alpha 标记保留。

仅在运行包出现但未在本版类型声明的导出：根入口的 `CommandMatcher`、`DirectConnectError`、`DirectConnectTransport`、`FileIndex`、`parseDirectConnectUrl`；浏览器入口的 `CommandMatcher`、`FileIndex`、`z`。**记录存在，不承诺稳定，不推荐直接接入。**

## 已发现的官方页面／固定版本差异

这是实际快照对照，不是按名称猜测：

| 对照位置 | 官方页面有、本包未声明 | 本包有、页面对应表／示例未列 |
| --- | --- | --- |
| Options 表 | `outputStyle` | `onUserDialog`、`supportedDialogKinds`、`perTaskStopAffordance`、`pluginDelivery` |
| Query 示例接口 | 无 | `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET` |

页面示例未列出不代表功能不存在；本包未声明的页面字段也不能直接认为在 0.3.312 可用。更新包版本后应重新生成清单并阅读差异，而不是合并两份资料当成同一版事实。

## 更新与核验

~~~text
node scripts/claude-reference-sdk.mjs --verify-runtime
~~~

该命令只解析 `.d.ts`，并在指定参数下只读导入模块枚举导出名；不会启动 CLI、发消息、登录或操作账户。它生成：

- [SDK-INVENTORY.md](SDK-INVENTORY.md)：完整可检索规范索引。
- [sdk-inventory.json](sdk-inventory.json)：来源哈希、入口映射、定义／成员、官方页面差异和运行导出核验。

生成器使用现有 Prettier TypeScript AST 解析器，不靠仅匹配顶层函数的正则来宣称覆盖所有接口。复核包版本、声明哈希、未知导出与缺失导出；API 声明存在只完成“可用性调查”，真实 CLI、原会话恢复、权限和故障行为仍需对应验收。
