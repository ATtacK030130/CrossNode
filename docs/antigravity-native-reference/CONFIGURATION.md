# Antigravity CLI 配置、权限、Hooks 与 MCP

快照：2026-11-10。只整理公开接口事实；未执行登录、安装扩展或启动模型；CLI 帮助探测的特殊行为见 CLI.md，不将其当成功功能验收。官方滚动文档不等于本机 1.3.2 的实现版本。机器清单见 [config-inventory.json](config-inventory.json)。

## 1. 设置字段

来源：[官方 JSON Schema](https://antigravity.google/schemas/v1/settings.json)；`$defs` 名称是 schema 定义位置，不是直接写进 settings.json 的根键。`$ref` 应按定义解析，字段嵌套不能铺平成错误配置。

| 路径 | 类型 / 引用 | 默认值 | 枚举 / 状态 |
| --- | --- | --- | --- |
| `$schema` | `string` | 未声明 |  |
| `agentMode` | `string` | `""` | `["", "accept-edits", "auto", "plan"]` |
| `allowNonWorkspaceAccess` | `boolean` | `false` |  |
| `altScreenMode` | `string` | `"default"` | `["default", "always", "never"]` |
| `artifactReviewPolicy` | `string` | `"asks-for-review"` | `["asks-for-review", "agent-decides", "always-proceed"]` |
| `clearScrollbackOnResize` | `boolean` | `true` |  |
| `colorScheme` | `string` | `"terminal"` | `["terminal", "light", "solarized light", "colorblind-friendly light", "dark", "solarized dark", "colorblind-friendly dark", "tokyo night"]` |
| `copyOnSelect` | `boolean` | `true` |  |
| `customModelsConfig` | `#/$defs/customModelsConfig` | 未声明 |  |
| `disableSlashCommands` | `boolean` | `false` |  |
| `editor` | `string` | `"auto"` |  |
| `editorMode` | `string` | `"default"` | `["default", "vim"]` |
| `enableTelemetry` | `组合类型` | 未声明 |  deprecated |
| `enableTerminalSandbox` | `boolean` | `false` |  |
| `gcp` | `#/$defs/gcpConfig` | 未声明 |  |
| `hideActiveItems` | `boolean` | `false` |  |
| `historySize` | `integer` | `2000` |  |
| `hooks` | `组合类型` | 未声明 |  deprecated |
| `model` | `string` | `""` |  |
| `modelProvider` | `string` | `""` | `["", "gemini"]` |
| `notifications` | `boolean` | `false` |  |
| `permissions` | `#/$defs/permissions` | 未声明 |  |
| `pickerGrouping` | `string` | `"none"` | `["none", "grouped"]` |
| `queuedMessages` | `string` | `"queue"` | `["queue", "send-immediately"]` |
| `runningLightSpeed` | `string` | `"medium"` | `["fast", "medium", "slow", "off"]` |
| `sandboxProxy` | `#/$defs/sandboxProxy` | 未声明 |  |
| `showFeedbackSurvey` | `boolean` | `true` |  |
| `showTips` | `boolean` | `true` |  |
| `statusLine` | `组合类型` | 未声明 |  |
| `title` | `组合类型` | 未声明 |  |
| `toolPermission` | `string` | `"request-review"` | `["request-review", "proceed-in-sandbox", "always-proceed", "strict"]` |
| `trustedWorkspaces` | `array` | `[]` |  |
| `useG1Credits` | `boolean` | `false` |  |
| `useTerminalCursor` | `boolean` | `false` |  |
| `verbosity` | `string` | `"medium"` | `["high", "medium", "low"]` |
| `vimInsertFirst` | `boolean` | `false` |  |
| `$defs.permissions.allow` | `array` | 未声明 |  |
| `$defs.permissions.ask` | `array` | 未声明 |  |
| `$defs.permissions.deny` | `array` | 未声明 |  |
| `$defs.statusLine.type` | `string` | `"command"` | `["command"]` |
| `$defs.statusLine.command` | `string` | 未声明 |  |
| `$defs.statusLine.padding` | `integer` | `0` |  |
| `$defs.statusLine.enabled` | `boolean` | `true` |  |
| `$defs.statusLine.stack_with_default` | `boolean` | `false` |  |
| `$defs.title.type` | `string` | `"command"` | `["command"]` |
| `$defs.title.command` | `string` | 未声明 |  |
| `$defs.title.enabled` | `boolean` | `true` |  |
| `$defs.customModelsConfig.customModels` | `object` | 未声明 |  |
| `$defs.customModel.modelName` | `string` | 未声明 |  |
| `$defs.customModel.label` | `string` | 未声明 |  |
| `$defs.customModel.maxTokens` | `integer` | 未声明 |  |
| `$defs.customModel.modelFeatures` | `object` | 未声明 |  |
| `$defs.customModel.modelFeatures.supportsImages` | `boolean` | `true` |  |
| `$defs.customModel.modelFeatures.supportsVideo` | `boolean` | `true` |  |
| `$defs.customModel.modelFeatures.supportsPdf` | `boolean` | `true` |  |
| `$defs.customModel.modelFeatures.supportsAudio` | `boolean` | `true` |  |
| `$defs.customModel.modelFeatures.supportsToolCalls` | `boolean` | `true` |  |
| `$defs.customModel.modelFeatures.supportsThinking` | `boolean` | `true` |  |
| `$defs.customModel.modelFeatures.zeroShotCapable` | `boolean` | `true` |  |
| `$defs.customModel.toolFormatterType` | `string` | `"TOOL_FORMATTER_TYPE_XML"` | `["TOOL_FORMATTER_TYPE_XML", "TOOL_FORMATTER_TYPE_NONE", "TOOL_FORMATTER_TYPE_HERMES", "TOOL_FORMATTER_TYPE_LLAMA_3", "TOOL_FORMATTER_TYPE_CHAT_TRANSCRIPT", "TOOL_FORMATTER_TYPE_UNSPECIFIED"]` |
| `$defs.customModel.apiProvider` | `string` | 未声明 |  |
| `$defs.customModel.modelId` | `string` | 未声明 |  deprecated |
| `$defs.sandboxProxy.http` | `object` | 未声明 |  |
| `$defs.sandboxProxy.http.address` | `string` | 未声明 |  |
| `$defs.sandboxProxy.http.certFile` | `string` | 未声明 |  |
| `$defs.sandboxProxy.http.username` | `string` | 未声明 |  |
| `$defs.sandboxProxy.http.password` | `string` | 未声明 |  |
| `$defs.gcpConfig.project` | `string` | 未声明 |  |
| `$defs.gcpConfig.location` | `string` | 未声明 | `["global", "us", "eu"]` |


## 2. 配置位置和更新边界

官方：[设置说明](https://antigravity.google/docs/settings?tab=cli)、[CLI 设置](https://antigravity.google/docs/cli/using/)。

| 内容 | 位置 |
| --- | --- |
| CLI 偏好 | `~/.gemini/antigravity-cli/settings.json` |
| 快捷键 | `~/.gemini/antigravity-cli/keybindings.json` |
| 全局 Hooks | `~/.gemini/config/hooks.json` |
| 工作区 Hooks | `<workspace>/.agents/hooks.json` |
| 全局 MCP | `~/.gemini/config/mcp_config.json` |
| 工作区 MCP | `<workspace>/.agents/mcp_config.json` |
| 全局插件 | `~/.gemini/config/plugins/<plugin>/` |
| 工作区插件 | `<workspace>/.agents/plugins/<plugin>/` |
| CLI transcript（Hook 提供路径） | `~/.gemini/antigravity-cli/brain/<conversationId>/.system_generated/logs/transcript.jsonl` |

CLI 会在启动/保存时规范化 settings，省略默认值并保留未知键；异常值的交互恢复可能重置权限，因此不能让 Host 自动选择覆盖。命令行覆盖当前进程，改磁盘值不一定改变该进程。`hooks` 与 `enableTelemetry` 虽在 schema 中保留为 deprecated，但不是有效 settings 配置入口。

原生目录、配置与凭据必须绑定执行用户，不等于 root 的 SSH 登录身份。配置是本机用户共享范围，未来实现不能为某个 Crossnode 会话偷偷修改全局 permissions。账号换号也不能仅凭旧缓存确认当前可用性。

## 3. 权限与沙箱

官方：[权限](https://antigravity.google/docs/permissions/)。CLI 有自身细粒度 `permissions.allow/ask/deny` 和 `action(target)` 语法，优先级 deny > ask > allow。动作包括 `read_file`,`write_file`,`read_url`,`execute_url`,`command`,`unsandboxed`,`mcp`；范围与路径匹配属于原生权限，不能用 Crossnode 的 grant 字符串直接替代。

`toolPermission` 不是 `agentMode`：前者决定工具审批，后者决定执行方式；artifactReviewPolicy 另管产物审阅。`--dangerously-skip-permissions` 代表广泛预先批准，不能为解决 headless 无审批随意启用。`auto` 的官网版本要求：macOS/Linux 1.3.5+，Windows 1.4.4+，且依赖可用终端沙箱与账户条件。本机 Windows 1.3.2 help 只有 accept-edits/plan，尚未验证 auto。沙箱 flag 在新版本上不可用时可能无效，需检查真实生效状态。

CLI 原生 file/shell 操作作用于 CLI 所在云端主机。MCP 接入不会自动把这些内置工具路由到 Windows 项目；必须先验证原生工具限制与批准机制，保留本机项目 grant 检查。

## 4. MCP 字段与生命周期

官方：[MCP](https://antigravity.google/docs/mcp/)。CLI 的 stdio 和 Streamable HTTP 是不同配置；远端用 `serverUrl`（`url` 亦可），不接受旧 `httpUrl` 或 legacy HTTP+SSE。SDK 支持面更广，不能把 SDK 的 SSE 支持推给 CLI。

| mcpServers.<name> 字段 | 用途 / 取值 |
| --- | --- |
| command,args,env,cwd | stdio 启动环境 |
| serverUrl / url,headers | Streamable HTTP 地址与请求头 |
| authProviderType | 可为 google_credentials（ADC） |
| oauth.clientId, oauth.clientSecret | 手动 OAuth 客户端配置，后者可选 |
| disabled | 停用而保留配置 |
| enabledTools,disabledTools | 工具可见范围 |
| tools.<name>.eager | 是否预先装载完整 schema |
| tools.<name>.background | off / always |
| timeoutSeconds | 0/省略用默认值；正值同时覆盖连接和调用超时；负值关闭超时 |

文档默认连接/列工具为 300 秒，工具调用 180 秒。CLI 默认 lazy schema 缓存；eager 会增加上下文占用。schema 缓存不代表连接可复用，也不代替执行时权限。全局/工作区同名服务器不能假设后者覆盖前者，官方说明已运行实例可能保留名字；应为每个授权快照使用清楚的实例身份。

## 5. Hooks 和内置工具

官方：[Hooks](https://antigravity.google/docs/hooks/)。Hook 根对象按命名定义组织；公共输入使用 camelCase，与 headless snake_case 区分。事件：`SessionStart`,`PreToolUse`,`PostToolUse`,`PreInvocation`,`PostInvocation`,`Stop`。Tool 事件 matcher 匹配工具名，其他事件忽略 matcher。handler 的 type 当前为 command，command 必需，timeout 默认 30 秒。Hook 可能执行脚本、注入上下文或改变参数，不因文件存在就获得 Crossnode 额外授权。

公共输入：conversationId/workspacePaths/transcriptPath/artifactDirectoryPath/modelName/lastUserInput。PreToolUse 可给 decision（allow/auto_approve/deny/ask/force_ask/deny_unless_prior_grant）、reason、overwrite、permissionOverrides；allow 是继续默认政策，不等价强制批准。PreInvocation 可注入步骤，或用 terminationBehavior=terminate 在模型调用前终止。不要把普通 deny/ask 当作 Crossnode 已收到可交互审批的证明。

官方工具名及参数索引：

| 工具 | 参数标识 |
| --- | --- |
| view_file | AbsolutePath,StartLine,EndLine,IsSkillFile |
| write_to_file | TargetFile,Overwrite,CodeContent,Description,IsArtifact,ArtifactMetadata |
| replace_file_content | TargetFile,Instruction,Description,AllowMultiple,TargetContent,ReplacementContent,StartLine,EndLine,TargetLintErrorIds |
| multi_replace_file_content | TargetFile,Instruction,Description,ReplacementChunks,TargetLintErrorIds,ArtifactMetadata |
| list_dir | DirectoryPath |
| find_by_name | SearchDirectory,Pattern,Type,Excludes,Extensions,FullPath,MaxDepth |
| grep_search | SearchPath,Query,IsRegex,CaseInsensitive,Includes,MatchPerLine |
| search_web | query,domain |
| read_url_content | Url |
| run_command | CommandLine,Cwd,WaitMsBeforeAsync,RunPersistent,RequestedTerminalID |
| manage_task | Action(list/kill/status/send_input),TaskId,Input |
| schedule | DurationSeconds,CronExpression,MaxIterations,Prompt |
| list_permissions | 无 |
| ask_permission | Action,Target,Reason |
| invoke_subagent | Subagents[].Prompt/Role/TypeName/Workspace |
| define_subagent | name,description,system_prompt,enable_mcp_tools,enable_write_tools,enable_subagent_tools |
| send_message | Recipient,Message |
| manage_subagents | Action(list/kill/kill_all),ConversationIds |
| ask_question | questions[].question/options/is_multi_select |
| generate_image | Prompt,ImageName,ImagePaths |

这里是文档参数标识，不把所有字段都标为必填；必填性及随版本变化仍需目标 runtime schema 验证。

## 6. 认证与环境变量

官方：[认证](https://antigravity.google/docs/install/)。本地账户路径利用系统 keyring；远程 SSH 有 URL/一次性代码登录。不要假设复制 Gemini CLI 的 token 文件即可复用，也不要把原始 keyring/token 发往 Crossnode 前端。headless 未登录应报错而不是等待浏览器。

| 环境变量 | 范围 |
| --- | --- |
| GEMINI_API_KEY | CLI 还需 modelProvider=gemini；单独设置不启用该认证 |
| GOOGLE_GEMINI_BASE_URL | Gemini API 路线的自定义端点 |
| AGY_ADC_AUTH | CLI ADC 选择 |
| GOOGLE_CLOUD_QUOTA_PROJECT, GOOGLE_CLOUD_LOCATION | ADC 附加范围 |
| EDITOR | 外部编辑器 |
| GOOGLE_GENAI_USE_VERTEXAI, GOOGLE_CLOUD_PROJECT | SDK 文档环境；不能未经验证当作 CLI 等价选择 |

CLI 不自动读取 `.env`；`GOOGLE_API_KEY` 不能替代该入口的 GEMINI_API_KEY。API key 模式没有存储的账户会话，`/logout` 不等价撤销 key。只读账号/套餐查询能力尚未建立像 Claude auth status 的跨版本契约，后续不得用额度推测套餐。

## 7. 来源与覆盖边界

`config-inventory.json` 枚举设置 schema properties/defs、MCP 与 Hook 字段表及明确记录的 env。未声称所有隐藏环境变量、所有模型、未公开内置工具或全平台兼容已覆盖。原始网页仅作资料；不授权执行其中示例脚本。
