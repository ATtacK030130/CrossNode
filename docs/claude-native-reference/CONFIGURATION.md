# Claude 原生配置、权限与扩展接口档案

采集日期：2026-11-09（Asia/Shanghai）。[返回主档案](../CLAUDE_NATIVE_INTERFACES.md) · [CLI](./CLI.md) · [SDK](./SDK.md)。

本档案保存接口名称、数据类型、作用域、取值标记和官方定位，不复制整篇官方教程。配置键的定义按完整路径去重；Hook、插件和事件中同名字段属于不同对象，使用限定上下文区分。字段目录并不是启用建议，尤其不能从名称直接推断允许范围、默认值或生效版本。

SDK `Options`、运行中 `Query` 方法和类型声明见 SDK 档案；Shell 命令、参数、交互斜杠命令和快捷键见 CLI 档案。这里的原生工具是模型可调用工具，不等于宿主可以直接调用的 RPC。

2026-12-16 适配注记（不改变下方官方快照）：只读 Claude 启动时，已绑定用户设置中的 `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_API_KEY` 与可选的 `ANTHROPIC_BASE_URL`、模型别名一起使用，不与显式环境中的其他认证或服务地址拼接。参见[主档案](../CLAUDE_NATIVE_INTERFACES.md)。

## 设计前的接口选择

| 需求 | 优先查阅 | 不能混同 |
|---|---|---|
| 固定启动参数 | CLI / SDK Options | 用户环境与受管策略不一定允许覆盖 |
| 运行中修改模式或MCP | SDK Query公开方法 | 修改settings文件不代表当前进程立即应用 |
| 检查/阻止执行 | permissions + PreToolUse / PermissionRequest | Hook结束、工具结果、模型结果是不同边界 |
| 外部事件进入会话 | channels-reference | channel notification不是用户输入授权 |
| 工具运行较久 | MCP异步任务、进度和idle timeout | 无输出不一定退出；传输未知不等于可重放 |
| 压缩/恢复/编辑重发 | SDK会话与文件检查点接口 | 文件回滚、对话回退、独立fork不同 |
| 插件内UI或细粒度拦截 | Mods事件与$ API | 插件进程内API不是可任意发送的stdin控制请求 |
| 持久并行任务 | Agent/Workflow/self-hosted runner | 本机会话定时器不能替代守护服务 |

## 配置层、身份与权限

配置先明确执行用户、HOME、CLAUDE_CONFIG_DIR、cwd与项目根，再解析作用域。用户配置、项目共享配置、项目私有配置和受管配置不是同一文件；原生会话历史也随配置目录与项目键定位。Crossnode的SSH登录用户和Claude执行用户可以不同，因此禁止从root登录身份推断Claude使用root配置。

权限规则和操作系统隔离分层：permissions约束工具使用；sandbox约束命令实际可触及的文件与网络；本地Crossnode授权仍须独立校验。allow/ask/deny、权限模式和受管禁止项一起决定结果，不能用bypass名称推断项目工具自动获得所有权限。认证凭据由选定执行环境读取，档案只记录变量名，不存密钥。

官方入口：[配置优先级](https://code.claude.com/docs/en/settings.md)、[权限](https://code.claude.com/docs/en/permissions.md)、[权限模式](https://code.claude.com/docs/en/permission-modes.md)、[身份认证](https://code.claude.com/docs/en/authentication.md)、[网络配置](https://code.claude.com/docs/en/network-config.md)。

## settings.json 与全局偏好键

| 完整键名 | 用途/主题 | 类型与原文取值标记（含示例） | 作用域 | 条目提及版本/官方定位 |
|---|---|---|---|---|
| `advisorModel` | 选择顾问模型 | string；"fable" / "opus" / "sonnet" / "claude-opus-5-5" | Any file | [官方](https://code.claude.com/docs/en/settings-reference#advisormodel) · L19 |
| `agent` | 默认Agent | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#agent) · L20 |
| `agentPushNotifEnabled` | 远程、桌面与通知：agentPushNotifEnabled | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#agentpushnotifenabled) · L21 |
| `allowAllClaudeAiMcps` | MCP：allowAllClaudeAiMcps | boolean | Managed | [官方](https://code.claude.com/docs/en/settings-reference#allowallclaudeaimcps) · L22 |
| `allowClaudeInChromeWithManagedMcp` | MCP：allowClaudeInChromeWithManagedMcp | boolean | Managed | 提及 2.1.282；[官方](https://code.claude.com/docs/en/settings-reference#allowclaudeinchromewithmanagedmcp) · L23 |
| `allowedChannelPlugins` | 插件与技能：allowedChannelPlugins | array；marketplace / plugin / "plugin@marketplace" / "telegram@claude-plugins-official" / allowedChannelPlugins | Managed | 提及 2.1.267；[官方](https://code.claude.com/docs/en/settings-reference#allowedchannelplugins) · L24 |
| `allowedHttpHookUrls` | HTTP Hook目标范围 | array；* | Any file | [官方](https://code.claude.com/docs/en/settings-reference#allowedhttphookurls) · L25 |
| `allowedMcpServers` | MCP允许集合 | array；serverName / serverCommand / serverUrl / * | Any file | 提及 2.1.268/2.1.259；[官方](https://code.claude.com/docs/en/settings-reference#allowedmcpservers) · L26 |
| `allowedProviders` | 身份认证与供应商：allowedProviders | array | Managed | 提及 2.1.285；[官方](https://code.claude.com/docs/en/settings-reference#allowedproviders) · L27 |
| `allowManagedHooksOnly` | Hook与自动化：allowManagedHooksOnly | boolean | Managed | 提及 2.1.310/2.1.238；[官方](https://code.claude.com/docs/en/settings-reference#allowmanagedhooksonly) · L28 |
| `allowManagedMcpServersOnly` | MCP：allowManagedMcpServersOnly | boolean | Managed | [官方](https://code.claude.com/docs/en/settings-reference#allowmanagedmcpserversonly) · L29 |
| `allowManagedPermissionRulesOnly` | 权限：allowManagedPermissionRulesOnly | boolean | Managed | 提及 2.1.257/2.1.282/2.1.305；[官方](https://code.claude.com/docs/en/settings-reference#allowmanagedpermissionrulesonly) · L30 |
| `alwaysThinkingEnabled` | 扩展思考开关 | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#alwaysthinkingenabled) · L31 |
| `apiKeyHelper` | 凭据提供命令 | string | Any file | 提及 2.1.318/2.1.246；[官方](https://code.claude.com/docs/en/settings-reference#apikeyhelper) · L32 |
| `askUserQuestionTimeout` | 界面与终端：askUserQuestionTimeout | string；"60s" / "5m" / "10m" / "never" | User or managed | [官方](https://code.claude.com/docs/en/settings-reference#askuserquestiontimeout) · L33 |
| `appendPlugins` | 插件与技能：appendPlugins | array；plugin-name@marketplace-name | User or managed | [官方](https://code.claude.com/docs/en/settings-reference#appendplugins) · L34 |
| `attribution` | Git与署名：attribution | object；commit / pr / sessionUrl / false / false | Any file | 提及 2.1.281；[官方](https://code.claude.com/docs/en/settings-reference#attribution) · L35 |
| `attribution.commit` | Git与署名：attribution.commit | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#attribution-commit) · L36 |
| `attribution.pr` | Git与署名：attribution.pr | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#attribution-pr) · L37 |
| `attribution.sessionUrl` | Git与署名：attribution.sessionUrl | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#attribution-sessionurl) · L38 |
| `autoCompactEnabled` | 自动压缩开关 | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#autocompactenabled) · L39 |
| `autoCompactWindow` | 自动压缩窗口 | number；100000 / 1000000 | Any file | [官方](https://code.claude.com/docs/en/settings-reference#autocompactwindow) · L40 |
| `autoConnectIde` | 全局偏好：autoConnectIde | boolean | Global config | [官方](https://code.claude.com/docs/en/settings-reference#autoconnectide) · L41 |
| `autoContinueAtUsageLimit` | 界面与终端：autoContinueAtUsageLimit | boolean | User or managed | 提及 2.1.234；[官方](https://code.claude.com/docs/en/settings-reference#autocontinueatusagelimit) · L42 |
| `autoInstallIdeExtension` | 全局偏好：autoInstallIdeExtension | boolean | Global config | 提及 2.1.318；[官方](https://code.claude.com/docs/en/settings-reference#autoinstallideextension) · L43 |
| `autoMemoryDirectory` | 自动记忆目录 | string；~/ | Any file | [官方](https://code.claude.com/docs/en/settings-reference#automemorydirectory) · L44 |
| `autoMemoryEnabled` | 自动记忆开关 | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#automemoryenabled) · L45 |
| `autoMode` | 权限：autoMode | object；environment / allow / soft_deny / hard_deny / classifyAllShell | User or managed | [官方](https://code.claude.com/docs/en/settings-reference#automode) · L46 |
| `autoMode.classifyAllShell` | 权限：autoMode.classifyAllShell | boolean | User or managed | 提及 2.1.193；[官方](https://code.claude.com/docs/en/settings-reference#automode-classifyallshell) · L47 |
| `autoScrollEnabled` | 界面与终端：autoScrollEnabled | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#autoscrollenabled) · L48 |
| `autoUpdatesChannel` | 更新与版本：autoUpdatesChannel | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#autoupdateschannel) · L49 |
| `availableModels` | 可选模型集合 | array | Any file | [官方](https://code.claude.com/docs/en/settings-reference#availablemodels) · L50 |
| `availableModelsMatch` | 模型与响应：availableModelsMatch | string | Managed | 提及 2.1.283；[官方](https://code.claude.com/docs/en/settings-reference#availablemodelsmatch) · L51 |
| `awaySummaryEnabled` | 远程、桌面与通知：awaySummaryEnabled | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#awaysummaryenabled) · L52 |
| `awsAuthRefresh` | 身份认证与供应商：awsAuthRefresh | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#awsauthrefresh) · L53 |
| `awsCredentialExport` | 身份认证与供应商：awsCredentialExport | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#awscredentialexport) · L54 |
| `axScreenReader` | 界面与终端：axScreenReader | boolean | User or managed | [官方](https://code.claude.com/docs/en/settings-reference#axscreenreader) · L55 |
| `bashEditDiffEnabled` | 界面与终端：bashEditDiffEnabled | boolean | User or managed | 提及 2.1.269；[官方](https://code.claude.com/docs/en/settings-reference#basheditdiffenabled) · L56 |
| `bashOutputMaxChars` | 记忆与上下文：bashOutputMaxChars | number；4000 / 128000 | Any file | 提及 2.1.261；[官方](https://code.claude.com/docs/en/settings-reference#bashoutputmaxchars) · L57 |
| `blockedMarketplaces` | 禁用的插件市场 | array；strictKnownMarketplaces | Managed | 提及 2.1.223；[官方](https://code.claude.com/docs/en/settings-reference#blockedmarketplaces) · L58 |
| `browserExternalPageTools` | 配置：browserExternalPageTools | string；"disabled" / "disable" | Managed | [官方](https://code.claude.com/docs/en/settings-reference#browserexternalpagetools) · L59 |
| `channelsEnabled` | 入站通道开关 | boolean | Managed | [官方](https://code.claude.com/docs/en/settings-reference#channelsenabled) · L60 |
| `claudeInChromeDefaultEnabled` | 全局偏好：claudeInChromeDefaultEnabled | boolean | Global config | 提及 2.1.287；[官方](https://code.claude.com/docs/en/settings-reference#claudeinchromedefaultenabled) · L61 |
| `claudeMd` | 记忆与上下文：claudeMd | string；\n | Managed | [官方](https://code.claude.com/docs/en/settings-reference#claudemd) · L62 |
| `claudeMdExcludes` | 记忆与上下文：claudeMdExcludes | array | Any file | [官方](https://code.claude.com/docs/en/settings-reference#claudemdexcludes) · L63 |
| `cleanupPeriodDays` | 会话保留期限 | number；1 | Any file | [官方](https://code.claude.com/docs/en/settings-reference#cleanupperioddays) · L64 |
| `companyAnnouncements` | 界面与终端：companyAnnouncements | array | Any file | [官方](https://code.claude.com/docs/en/settings-reference#companyannouncements) · L65 |
| `copyFullResponse` | 全局偏好：copyFullResponse | boolean | Global config | [官方](https://code.claude.com/docs/en/settings-reference#copyfullresponse) · L66 |
| `copyOnSelect` | 全局偏好：copyOnSelect | boolean | Global config | [官方](https://code.claude.com/docs/en/settings-reference#copyonselect) · L67 |
| `crossSessionInbound` | 跨会话收信策略 | string | Any file | 提及 2.1.224/2.1.232/2.1.248；[官方](https://code.claude.com/docs/en/settings-reference#crosssessioninbound) · L68 |
| `defaultShell` | 默认Shell | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#defaultshell) · L69 |
| `defaultToAgentsView` | 全局偏好：defaultToAgentsView | boolean | Global config | [官方](https://code.claude.com/docs/en/settings-reference#defaulttoagentsview) · L70 |
| `deniedMcpServers` | MCP拒绝集合 | array；serverName / "claude.ai Slack" / serverCommand / serverUrl / * | Any file | [官方](https://code.claude.com/docs/en/settings-reference#deniedmcpservers) · L71 |
| `deniedModels` | 禁用模型集合 | array | Managed | 提及 2.1.283；[官方](https://code.claude.com/docs/en/settings-reference#deniedmodels) · L72 |
| `desktopSessionCleanupPeriodDays` | 配置：desktopSessionCleanupPeriodDays | number；0 | User or managed | 提及 2.1.248；[官方](https://code.claude.com/docs/en/settings-reference#desktopsessioncleanupperioddays) · L73 |
| `dialogExpiry` | 界面与终端：dialogExpiry | string；"60s" / "5m" / "10m" / "never" | User or managed | 提及 2.1.236/2.1.224/2.1.232；[官方](https://code.claude.com/docs/en/settings-reference#dialogexpiry) · L74 |
| `diffTool` | 全局偏好：diffTool | string | Global config | [官方](https://code.claude.com/docs/en/settings-reference#difftool) · L75 |
| `disableAgentView` | Agent、会话与工作树：disableAgentView | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#disableagentview) · L76 |
| `disableAllHooks` | 关闭全部Hook | boolean | Any file | 提及 2.1.309/2.1.242；[官方](https://code.claude.com/docs/en/settings-reference#disableallhooks) · L77 |
| `disableArtifact` | 远程、桌面与通知：disableArtifact | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#disableartifact) · L78 |
| `disableAutoMode` | 权限：disableAutoMode | the string "disable"；"disable" | Any file | [官方](https://code.claude.com/docs/en/settings-reference#disableautomode) · L79 |
| `disableBrowserExternalNavigation` | 配置：disableBrowserExternalNavigation | boolean；true | Managed | [官方](https://code.claude.com/docs/en/settings-reference#disablebrowserexternalnavigation) · L80 |
| `disableBundledSkills` | 插件与技能：disableBundledSkills | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#disablebundledskills) · L81 |
| `disableClaudeAiConnectors` | MCP：disableClaudeAiConnectors | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#disableclaudeaiconnectors) · L82 |
| `disableCommandPluginSources` | 插件与技能：disableCommandPluginSources | boolean | Managed | 提及 2.1.229/2.1.238；[官方](https://code.claude.com/docs/en/settings-reference#disablecommandpluginsources) · L83 |
| `disableDeepLinkRegistration` | 远程、桌面与通知：disableDeepLinkRegistration | the string "disable"；"disable" | Any file | [官方](https://code.claude.com/docs/en/settings-reference#disabledeeplinkregistration) · L84 |
| `disableDesktopLocalSessions` | 远程、桌面与通知：disableDesktopLocalSessions | boolean；true | Managed | 提及 1.37937.0；[官方](https://code.claude.com/docs/en/settings-reference#disabledesktoplocalsessions) · L85 |
| `disabledMcpjsonServers` | 项目MCP禁用名单 | array；.mcp.json | Any file | [官方](https://code.claude.com/docs/en/settings-reference#disabledmcpjsonservers) · L86 |
| `disableMobileSimulatorTools` | 配置：disableMobileSimulatorTools | boolean；true | Managed | [官方](https://code.claude.com/docs/en/settings-reference#disablemobilesimulatortools) · L87 |
| `disableRemoteControl` | 远程、桌面与通知：disableRemoteControl | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#disableremotecontrol) · L88 |
| `disableSideloadFlags` | 配置：disableSideloadFlags | boolean | Managed | 提及 2.1.193/2.1.280/2.1.301/2.1.268/2.1.239/1.37937.0/1.44121.0；[官方](https://code.claude.com/docs/en/settings-reference#disablesideloadflags) · L89 |
| `disableSkillShellExecution` | 插件与技能：disableSkillShellExecution | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#disableskillshellexecution) · L90 |
| `disableWorkflows` | 禁用工作流 | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#disableworkflows) · L91 |
| `editorMode` | 界面与终端：editorMode | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#editormode) · L92 |
| `effortLevel` | 默认思考强度 | string | Any file | 提及 2.1.251；[官方](https://code.claude.com/docs/en/settings-reference#effortlevel) · L93 |
| `emojiCompletionEnabled` | 界面与终端：emojiCompletionEnabled | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#emojicompletionenabled) · L94 |
| `enableAllProjectMcpServers` | 项目MCP默认启用 | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#enableallprojectmcpservers) · L95 |
| `enableArtifact` | 远程、桌面与通知：enableArtifact | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#enableartifact) · L96 |
| `enabledMcpjsonServers` | 项目MCP启用名单 | array；.mcp.json | Any file | [官方](https://code.claude.com/docs/en/settings-reference#enabledmcpjsonservers) · L97 |
| `enabledPlugins` | 启用插件集合 | object；plugin-name@marketplace-name | Any file | [官方](https://code.claude.com/docs/en/settings-reference#enabledplugins) · L98 |
| `enableWorkflows` | 启用工作流 | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#enableworkflows) · L99 |
| `enforceAvailableModels` | 模型与响应：enforceAvailableModels | boolean | Any file | 提及 2.1.175；[官方](https://code.claude.com/docs/en/settings-reference#enforceavailablemodels) · L100 |
| `env` | 子进程环境变量 | object | Any file | 提及 2.1.246/2.1.282/2.1.251/2.1.290/2.1.224/2.1.228/2.1.234/2.1.283/2.1.304；[官方](https://code.claude.com/docs/en/settings-reference#env) · L101 |
| `externalEditorContext` | 全局偏好：externalEditorContext | boolean | Global config | [官方](https://code.claude.com/docs/en/settings-reference#externaleditorcontext) · L102 |
| `extraKnownMarketplaces` | 附加插件市场 | object；source / autoUpdate | Any file | 提及 2.1.228/2.1.238/2.1.274/2.1.232；[官方](https://code.claude.com/docs/en/settings-reference#extraknownmarketplaces) · L103 |
| `fallbackModel` | 备用模型 | array；"default" | Any file | [官方](https://code.claude.com/docs/en/settings-reference#fallbackmodel) · L104 |
| `fastMode` | 模型与响应：fastMode | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#fastmode) · L105 |
| `fastModePerSessionOptIn` | 模型与响应：fastModePerSessionOptIn | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#fastmodepersessionoptin) · L106 |
| `feedbackDrafts` | 配置：feedbackDrafts | string；"notify" / "quiet" / "off" | User or managed | [官方](https://code.claude.com/docs/en/settings-reference#feedbackdrafts) · L107 |
| `feedbackSurveyRate` | 配置：feedbackSurveyRate | number；0 / 1 | Any file | [官方](https://code.claude.com/docs/en/settings-reference#feedbacksurveyrate) · L108 |
| `fileCheckpointingEnabled` | 文件检查点开关 | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#filecheckpointingenabled) · L109 |
| `fileSuggestion` | 界面与终端：fileSuggestion | object；type / "command" / command | Any file | [官方](https://code.claude.com/docs/en/settings-reference#filesuggestion) · L110 |
| `footerLinksRegexes` | 界面与终端：footerLinksRegexes | array；type / "regex" / pattern / url / label / {name} / url / label | User or managed | [官方](https://code.claude.com/docs/en/settings-reference#footerlinksregexes) · L111 |
| `forceLoginGatewayUrl` | 限定登录网关 | string | User or managed | 提及 2.1.295；[官方](https://code.claude.com/docs/en/settings-reference#forcelogingatewayurl) · L112 |
| `forceLoginMethod` | 限定登录方式 | string | Any file | 提及 2.1.212/2.1.261；[官方](https://code.claude.com/docs/en/settings-reference#forceloginmethod) · L113 |
| `forceLoginOrgUUID` | 限定组织 | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#forceloginorguuid) · L114 |
| `forceRemoteSettingsRefresh` | 配置：forceRemoteSettingsRefresh | boolean | Managed | [官方](https://code.claude.com/docs/en/settings-reference#forceremotesettingsrefresh) · L115 |
| `gatewayInternalNetworks` | 身份认证与供应商：gatewayInternalNetworks | array；/8 / /32 | Managed | 提及 2.1.268；[官方](https://code.claude.com/docs/en/settings-reference#gatewayinternalnetworks) · L116 |
| `gcpAuthRefresh` | 身份认证与供应商：gcpAuthRefresh | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#gcpauthrefresh) · L117 |
| `hooks` | 事件处理器 | object；{ "matcher", "hooks" } / hooks / type / "command" / "prompt" / "agent" / "http" / "mcp_tool" | Any file | [官方](https://code.claude.com/docs/en/settings-reference#hooks) · L118 |
| `httpHookAllowedEnvVars` | HTTP Hook可展开的变量 | array | Any file | [官方](https://code.claude.com/docs/en/settings-reference#httphookallowedenvvars) · L119 |
| `idleCompaction` | 记忆与上下文：idleCompaction | boolean | Any file | 提及 2.1.302/2.1.314/2.1.290；[官方](https://code.claude.com/docs/en/settings-reference#idlecompaction) · L120 |
| `includeCoAuthoredBy` | Git与署名：includeCoAuthoredBy | boolean | Any file | 提及 2.0.62；[官方](https://code.claude.com/docs/en/settings-reference#includecoauthoredby) · L121 |
| `includeGitInstructions` | Git与署名：includeGitInstructions | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#includegitinstructions) · L122 |
| `inputNeededNotifEnabled` | 远程、桌面与通知：inputNeededNotifEnabled | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#inputneedednotifenabled) · L123 |
| `isolatePeerMachines` | 隔离对等主机 | boolean | Any file | 提及 2.1.224；[官方](https://code.claude.com/docs/en/settings-reference#isolatepeermachines) · L124 |
| `keybindingFlavor` | 界面与终端：keybindingFlavor | string；"classic" / "readline" | Any file | 提及 2.1.261/2.1.238/2.1.260；[官方](https://code.claude.com/docs/en/settings-reference#keybindingflavor) · L125 |
| `language` | 回答语言 | string；"japanese" / "spanish" / "french" | Any file | [官方](https://code.claude.com/docs/en/settings-reference#language) · L126 |
| `leftArrowOpensAgents` | 全局偏好：leftArrowOpensAgents | boolean | Global config | [官方](https://code.claude.com/docs/en/settings-reference#leftarrowopensagents) · L127 |
| `managedMcpServers` | 受管MCP服务器 | object；.mcp.json / http / sse / https:// / url / headers / oauth | Managed | 提及 2.1.259；[官方](https://code.claude.com/docs/en/settings-reference#managedmcpservers) · L128 |
| `managedSourcesBehavior` | 配置：managedSourcesBehavior | string | Managed | 提及 2.1.242/2.1.257；[官方](https://code.claude.com/docs/en/settings-reference#managedsourcesbehavior) · L129 |
| `maxEffortLevel` | 思考强度上限 | string；"low" / "medium" / "high" / "xhigh" / "max" / "max" | Any file | 提及 2.1.267；[官方](https://code.claude.com/docs/en/settings-reference#maxeffortlevel) · L130 |
| `maxProseWidth` | 界面与终端：maxProseWidth | number；40 | Any file | 提及 2.1.282；[官方](https://code.claude.com/docs/en/settings-reference#maxprosewidth) · L131 |
| `minimumVersion` | 最低版本要求 | string；"2.1.100" | Any file | [官方](https://code.claude.com/docs/en/settings-reference#minimumversion) · L132 |
| `model` | 默认模型 | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#model) · L133 |
| `modelOverrides` | 模型映射 | object | Any file | [官方](https://code.claude.com/docs/en/settings-reference#modeloverrides) · L134 |
| `modelPicker` | 模型选择器条目 | object；options / replaceBuiltInOptions | User or managed | 提及 2.1.242/2.1.257；[官方](https://code.claude.com/docs/en/settings-reference#modelpicker) · L135 |
| `modelPricing` | 自定义模型计价 | object；multiplier / overrides | Managed | 提及 2.1.242/2.1.246/2.1.271；[官方](https://code.claude.com/docs/en/settings-reference#modelpricing) · L136 |
| `modelSettings` | 逐模型选项 | object | Any file | 提及 2.1.251/2.1.267/2.1.288；[官方](https://code.claude.com/docs/en/settings-reference#modelsettings) · L137 |
| `otelHeadersHelper` | 身份认证与供应商：otelHeadersHelper | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#otelheadershelper) · L138 |
| `outputStyle` | 输出风格 | string | Any file | 提及 2.1.251；[官方](https://code.claude.com/docs/en/settings-reference#outputstyle) · L139 |
| `parentSettingsBehavior` | 配置：parentSettingsBehavior | string | Managed | [官方](https://code.claude.com/docs/en/settings-reference#parentsettingsbehavior) · L140 |
| `permissionExplainerEnabled` | 全局偏好：permissionExplainerEnabled | boolean | Global config | 已移除 2.1.257；[官方](https://code.claude.com/docs/en/settings-reference#permissionexplainerenabled) · L141 |
| `permissions` | 工具权限策略 | object；allow / ask / deny / additionalDirectories / blockReadsOutsideWorkingDirectories / blockWritesOutsideWorkingDirectories / defaultMode / disableBypassPermissionsMode | Any file | [官方](https://code.claude.com/docs/en/settings-reference#permissions) · L142 |
| `permissions.additionalDirectories` | 额外工作目录 | array | Any file | [官方](https://code.claude.com/docs/en/settings-reference#permissions-additionaldirectories) · L143 |
| `permissions.allow` | 允许规则 | array | Any file | [官方](https://code.claude.com/docs/en/settings-reference#permissions-allow) · L144 |
| `permissions.ask` | 询问规则 | array | Any file | [官方](https://code.claude.com/docs/en/settings-reference#permissions-ask) · L145 |
| `permissions.blockReadsOutsideWorkingDirectories` | 阻止工作目录外读取 | boolean | Any file | 提及 2.1.257；[官方](https://code.claude.com/docs/en/settings-reference#permissions-blockreadsoutsideworkingdirectories) · L146 |
| `permissions.blockWritesOutsideWorkingDirectories` | 阻止工作目录外写入 | boolean | Any file | 提及 2.1.314；[官方](https://code.claude.com/docs/en/settings-reference#permissions-blockwritesoutsideworkingdirectories) · L147 |
| `permissions.defaultMode` | 初始权限模式 | string | Any file | 提及 2.1.257；[官方](https://code.claude.com/docs/en/settings-reference#permissions-defaultmode) · L148 |
| `permissions.deny` | 拒绝规则 | array | Any file | [官方](https://code.claude.com/docs/en/settings-reference#permissions-deny) · L149 |
| `permissions.disableBypassPermissionsMode` | 禁用权限绕过模式 | the string "disable"；"disable" | Any file | 提及 2.1.223；[官方](https://code.claude.com/docs/en/settings-reference#permissions-disablebypasspermissionsmode) · L150 |
| `plansDirectory` | 计划文件目录 | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#plansdirectory) · L151 |
| `pluginConfigs` | 插件与技能：pluginConfigs | object；options / mcpServers | User or managed | 提及 2.1.285；[官方](https://code.claude.com/docs/en/settings-reference#pluginconfigs) · L152 |
| `pluginSuggestionMarketplaces` | 插件与技能：pluginSuggestionMarketplaces | array | Managed | [官方](https://code.claude.com/docs/en/settings-reference#pluginsuggestionmarketplaces) · L153 |
| `pluginTrustMessage` | 插件与技能：pluginTrustMessage | string | Managed | [官方](https://code.claude.com/docs/en/settings-reference#plugintrustmessage) · L154 |
| `policyHelper` | 配置：policyHelper | object；path / timeoutMs / refreshIntervalMs | Managed | [官方](https://code.claude.com/docs/en/settings-reference#policyhelper) · L155 |
| `policyHelper.path` | 配置：policyHelper.path | string；. / .. / .exe | Managed | [官方](https://code.claude.com/docs/en/settings-reference#policyhelper-path) · L156 |
| `policyHelper.refreshIntervalMs` | 配置：policyHelper.refreshIntervalMs | number；0 / 60000 | Managed | [官方](https://code.claude.com/docs/en/settings-reference#policyhelper-refreshintervalms) · L157 |
| `policyHelper.timeoutMs` | 配置：policyHelper.timeoutMs | number；1000 | Managed | [官方](https://code.claude.com/docs/en/settings-reference#policyhelper-timeoutms) · L158 |
| `preferredNotifChannel` | 远程、桌面与通知：preferredNotifChannel | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#preferrednotifchannel) · L159 |
| `prefersReducedMotion` | 界面与终端：prefersReducedMotion | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#prefersreducedmotion) · L160 |
| `prependPlugins` | 插件与技能：prependPlugins | array；plugin-name@marketplace-name | User or managed | [官方](https://code.claude.com/docs/en/settings-reference#prependplugins) · L161 |
| `processWrapper` | 原生进程包装器 | string | User or managed | 提及 2.1.210；[官方](https://code.claude.com/docs/en/settings-reference#processwrapper) · L162 |
| `promptCacheTtl` | 主会话提示缓存期限 | string | Any file | 提及 2.1.242；[官方](https://code.claude.com/docs/en/settings-reference#promptcachettl) · L163 |
| `promptSuggestionEnabled` | 界面与终端：promptSuggestionEnabled | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#promptsuggestionenabled) · L164 |
| `prStatusFooterEnabled` | 全局偏好：prStatusFooterEnabled | boolean | Global config | [官方](https://code.claude.com/docs/en/settings-reference#prstatusfooterenabled) · L165 |
| `prUrlTemplate` | Git与署名：prUrlTemplate | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#prurltemplate) · L166 |
| `remote.defaultEnvironmentId` | 远程、桌面与通知：remote.defaultEnvironmentId | string；env_... / ccpool_... | Any file | [官方](https://code.claude.com/docs/en/settings-reference#remote-defaultenvironmentid) · L167 |
| `remoteControlAtStartup` | 启动时远程控制 | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#remotecontrolatstartup) · L168 |
| `requiredMaximumVersion` | 受管最高版本 | string；"2.1.150" | Managed | 提及 2.1.163；[官方](https://code.claude.com/docs/en/settings-reference#requiredmaximumversion) · L169 |
| `requiredMinimumVersion` | 受管最低版本 | string；"2.1.150" | Managed | 提及 2.1.163；[官方](https://code.claude.com/docs/en/settings-reference#requiredminimumversion) · L170 |
| `respectGitignore` | 界面与终端：respectGitignore | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#respectgitignore) · L171 |
| `respondToBashCommands` | 界面与终端：respondToBashCommands | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#respondtobashcommands) · L172 |
| `sandbox` | 执行隔离配置 | object；enabled / failIfUnavailable / autoAllowBashIfSandboxed / excludedCommands / allowUnsandboxedCommands / enableWeakerNestedSandbox / enableWeakerNetworkIsolation / allowAppleEvents | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox) · L173 |
| `sandbox.allowAppleEvents` | 沙箱：sandbox.allowAppleEvents | boolean | User or managed | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-allowappleevents) · L174 |
| `sandbox.allowNestedUserNamespaces` | 沙箱：sandbox.allowNestedUserNamespaces | boolean | User or managed | 提及 2.1.305；[官方](https://code.claude.com/docs/en/settings-reference#sandbox-allownestedusernamespaces) · L175 |
| `sandbox.allowUnsandboxedCommands` | 沙箱：sandbox.allowUnsandboxedCommands | boolean | Any file | 提及 2.1.285；[官方](https://code.claude.com/docs/en/settings-reference#sandbox-allowunsandboxedcommands) · L176 |
| `sandbox.autoAllowBashIfSandboxed` | 沙箱：sandbox.autoAllowBashIfSandboxed | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-autoallowbashifsandboxed) · L177 |
| `sandbox.bwrapPath` | 沙箱：sandbox.bwrapPath | string；PATH | Managed | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-bwrappath) · L178 |
| `sandbox.credentials` | 沙箱：sandbox.credentials | object；files / envVars / allowPlaintextInject / awsPairs / sigv4 | Any file | 提及 2.1.191/2.1.221；[官方](https://code.claude.com/docs/en/settings-reference#sandbox-credentials) · L179 |
| `sandbox.credentials.allowPlaintextInject` | 沙箱：sandbox.credentials.allowPlaintextInject | boolean | User or managed | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-credentials-allowplaintextinject) · L180 |
| `sandbox.credentials.awsPairs` | 沙箱：sandbox.credentials.awsPairs | array；accessKeyIdVar / secretAccessKeyVar / sessionTokenVar / sandbox.credentials.envVars | User or managed | 提及 2.1.224；[官方](https://code.claude.com/docs/en/settings-reference#sandbox-credentials-awspairs) · L181 |
| `sandbox.credentials.envVars` | 沙箱：sandbox.credentials.envVars | array；name / mode / "deny" / "mask" | Any file | 提及 2.1.224；[官方](https://code.claude.com/docs/en/settings-reference#sandbox-credentials-envvars) · L182 |
| `sandbox.credentials.files` | 沙箱：sandbox.credentials.files | array；path / mode / "deny" / "mask" | Any file | 提及 2.1.221/2.1.224；[官方](https://code.claude.com/docs/en/settings-reference#sandbox-credentials-files) · L183 |
| `sandbox.credentials.sigv4` | 沙箱：sandbox.credentials.sigv4 | object；streaming / presigned / sigv4a | User or managed | 提及 2.1.224；[官方](https://code.claude.com/docs/en/settings-reference#sandbox-credentials-sigv4) · L184 |
| `sandbox.enabled` | 启用执行隔离 | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-enabled) · L185 |
| `sandbox.enableWeakerNestedSandbox` | 沙箱：sandbox.enableWeakerNestedSandbox | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-enableweakernestedsandbox) · L186 |
| `sandbox.enableWeakerNetworkIsolation` | 沙箱：sandbox.enableWeakerNetworkIsolation | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-enableweakernetworkisolation) · L187 |
| `sandbox.excludedCommands` | 沙箱：sandbox.excludedCommands | array | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-excludedcommands) · L188 |
| `sandbox.failIfUnavailable` | 隔离不可用时拒绝执行 | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-failifunavailable) · L189 |
| `sandbox.filesystem` | 沙箱：sandbox.filesystem | object；allowWrite / denyWrite / denyRead / allowRead / allowManagedReadPathsOnly / disabled | Any file | 提及 2.1.224/2.1.304；[官方](https://code.claude.com/docs/en/settings-reference#sandbox-filesystem) · L190 |
| `sandbox.filesystem.allowManagedReadPathsOnly` | 沙箱：sandbox.filesystem.allowManagedReadPathsOnly | boolean | Managed | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-filesystem-allowmanagedreadpathsonly) · L191 |
| `sandbox.filesystem.allowRead` | 沙箱：sandbox.filesystem.allowRead | array | Any file | 提及 2.1.236；[官方](https://code.claude.com/docs/en/settings-reference#sandbox-filesystem-allowread) · L192 |
| `sandbox.filesystem.allowWrite` | 沙箱：sandbox.filesystem.allowWrite | array | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-filesystem-allowwrite) · L193 |
| `sandbox.filesystem.denyRead` | 沙箱：sandbox.filesystem.denyRead | array | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-filesystem-denyread) · L194 |
| `sandbox.filesystem.denyWrite` | 沙箱：sandbox.filesystem.denyWrite | array | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-filesystem-denywrite) · L195 |
| `sandbox.filesystem.disabled` | 沙箱：sandbox.filesystem.disabled | boolean | User or managed | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-filesystem-disabled) · L196 |
| `sandbox.ignoreViolations` | 沙箱：sandbox.ignoreViolations | object | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-ignoreviolations) · L197 |
| `sandbox.network` | 沙箱：sandbox.network | object | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-network) · L198 |
| `sandbox.network.allowAllUnixSockets` | 沙箱：sandbox.network.allowAllUnixSockets | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-network-allowallunixsockets) · L199 |
| `sandbox.network.allowedDomains` | 沙箱：sandbox.network.allowedDomains | array；:port | Any file | 提及 2.1.229；[官方](https://code.claude.com/docs/en/settings-reference#sandbox-network-alloweddomains) · L200 |
| `sandbox.network.allowLocalBinding` | 沙箱：sandbox.network.allowLocalBinding | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-network-allowlocalbinding) · L201 |
| `sandbox.network.allowMachLookup` | 沙箱：sandbox.network.allowMachLookup | array；* / "*" | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-network-allowmachlookup) · L202 |
| `sandbox.network.allowManagedDomainsOnly` | 沙箱：sandbox.network.allowManagedDomainsOnly | boolean | Managed | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-network-allowmanageddomainsonly) · L203 |
| `sandbox.network.allowUnixSockets` | 沙箱：sandbox.network.allowUnixSockets | array | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-network-allowunixsockets) · L204 |
| `sandbox.network.deniedDomains` | 沙箱：sandbox.network.deniedDomains | array；:port | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-network-denieddomains) · L205 |
| `sandbox.network.httpProxyPort` | 沙箱：sandbox.network.httpProxyPort | number | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-network-httpproxyport) · L206 |
| `sandbox.network.socksProxyPort` | 沙箱：sandbox.network.socksProxyPort | number | Any file | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-network-socksproxyport) · L207 |
| `sandbox.network.strictAllowlist` | 沙箱：sandbox.network.strictAllowlist | boolean | User or managed | 提及 2.1.219；[官方](https://code.claude.com/docs/en/settings-reference#sandbox-network-strictallowlist) · L208 |
| `sandbox.network.tlsTerminate` | 沙箱：sandbox.network.tlsTerminate | object；caCertPath / caKeyPath | User or managed | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-network-tlsterminate) · L209 |
| `sandbox.ripgrep` | 沙箱：sandbox.ripgrep | object；command / args | User or managed | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-ripgrep) · L210 |
| `sandbox.socatPath` | 沙箱：sandbox.socatPath | string；PATH | Managed | [官方](https://code.claude.com/docs/en/settings-reference#sandbox-socatpath) · L211 |
| `showClearContextOnPlanAccept` | 界面与终端：showClearContextOnPlanAccept | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#showclearcontextonplanaccept) · L212 |
| `showThinkingSummaries` | 模型与响应：showThinkingSummaries | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#showthinkingsummaries) · L213 |
| `showTurnDuration` | 界面与终端：showTurnDuration | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#showturnduration) · L214 |
| `skillListingBudgetFraction` | 记忆与上下文：skillListingBudgetFraction | number；0 / 1 | Any file | [官方](https://code.claude.com/docs/en/settings-reference#skilllistingbudgetfraction) · L215 |
| `skillListingMaxDescChars` | 记忆与上下文：skillListingMaxDescChars | number | Any file | [官方](https://code.claude.com/docs/en/settings-reference#skilllistingmaxdescchars) · L216 |
| `skillOverrides` | 逐技能可见性 | object | Any file | [官方](https://code.claude.com/docs/en/settings-reference#skilloverrides) · L217 |
| `skipAutoPermissionPrompt` | 权限：skipAutoPermissionPrompt | boolean | User or managed | [官方](https://code.claude.com/docs/en/settings-reference#skipautopermissionprompt) · L218 |
| `skipDangerousModePermissionPrompt` | 权限：skipDangerousModePermissionPrompt | boolean | User, local, or managed | [官方](https://code.claude.com/docs/en/settings-reference#skipdangerousmodepermissionprompt) · L219 |
| `skipWebFetchPreflight` | 配置：skipWebFetchPreflight | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#skipwebfetchpreflight) · L220 |
| `spellcheck` | 界面与终端：spellcheck | object；enabled / checker / "aspell" / "hunspell" / "ispell" / "auto" / language / color | User or managed | 提及 2.1.235；[官方](https://code.claude.com/docs/en/settings-reference#spellcheck) · L221 |
| `spinnerTipsEnabled` | 界面与终端：spinnerTipsEnabled | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#spinnertipsenabled) · L222 |
| `spinnerTipsOverride` | 界面与终端：spinnerTipsOverride | object；tips / tipsFile / label / excludeDefault | Any file | 提及 2.1.247；[官方](https://code.claude.com/docs/en/settings-reference#spinnertipsoverride) · L223 |
| `spinnerVerbs` | 界面与终端：spinnerVerbs | object；verbs / mode | Any file | [官方](https://code.claude.com/docs/en/settings-reference#spinnerverbs) · L224 |
| `sshConfigs` | 远程、桌面与通知：sshConfigs | array；id / name / sshHost / sshPort / sshIdentityFile | User or managed | [官方](https://code.claude.com/docs/en/settings-reference#sshconfigs) · L225 |
| `sshHostAllowlist` | 远程、桌面与通知：sshHostAllowlist | array | Managed | 提及 3.1623.0/2.26454.0；[官方](https://code.claude.com/docs/en/settings-reference#sshhostallowlist) · L226 |
| `sshHostCommands` | 远程、桌面与通知：sshHostCommands | array；id / name / command / sshIdentityFile / startDirectory / command | User or managed | 提及 3.6556.0/4.16336.0/2.1.307；[官方](https://code.claude.com/docs/en/settings-reference#sshhostcommands) · L227 |
| `statusLine` | 终端状态栏命令 | object；type / "command" / command / padding / refreshInterval / 1 / hideVimModeIndicator | Any file | [官方](https://code.claude.com/docs/en/settings-reference#statusline) · L228 |
| `strictKnownMarketplaces` | 允许的插件市场 | array | Managed | 提及 2.1.234/2.1.223；[官方](https://code.claude.com/docs/en/settings-reference#strictknownmarketplaces) · L229 |
| `strictPluginOnlyCustomization` | 插件与技能：strictPluginOnlyCustomization | 结构见字段条目；true / "skills" / "agents" / "hooks" / "mcp" | Managed | [官方](https://code.claude.com/docs/en/settings-reference#strictpluginonlycustomization) · L230 |
| `strictPluginOnlyCustomization.agents` | 插件与技能：strictPluginOnlyCustomization.agents | the string "agents" in the strictPluginOnlyCustomization array；"agents" / strictPluginOnlyCustomization | Managed | [官方](https://code.claude.com/docs/en/settings-reference#strictpluginonlycustomization-agents) · L231 |
| `strictPluginOnlyCustomization.hooks` | 插件与技能：strictPluginOnlyCustomization.hooks | the string "hooks" in the strictPluginOnlyCustomization array；"hooks" / strictPluginOnlyCustomization | Managed | [官方](https://code.claude.com/docs/en/settings-reference#strictpluginonlycustomization-hooks) · L232 |
| `strictPluginOnlyCustomization.mcp` | 插件与技能：strictPluginOnlyCustomization.mcp | the string "mcp" in the strictPluginOnlyCustomization array；"mcp" / strictPluginOnlyCustomization | Managed | [官方](https://code.claude.com/docs/en/settings-reference#strictpluginonlycustomization-mcp) · L233 |
| `strictPluginOnlyCustomization.skills` | 插件与技能：strictPluginOnlyCustomization.skills | the string "skills" in the strictPluginOnlyCustomization array；"skills" / strictPluginOnlyCustomization | Managed | [官方](https://code.claude.com/docs/en/settings-reference#strictpluginonlycustomization-skills) · L234 |
| `subagentPromptCacheTtl` | 子Agent提示缓存期限 | string | Any file | 提及 2.1.242；[官方](https://code.claude.com/docs/en/settings-reference#subagentpromptcachettl) · L235 |
| `subagentStatusLine` | 子Agent状态栏命令 | object；type / "command" / command | Any file | [官方](https://code.claude.com/docs/en/settings-reference#subagentstatusline) · L236 |
| `switchModelsOnFlag` | 模型与响应：switchModelsOnFlag | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#switchmodelsonflag) · L237 |
| `syncClaudeAiPlugins` | 插件与技能：syncClaudeAiPlugins | boolean | User, local, or managed | 提及 2.1.273；[官方](https://code.claude.com/docs/en/settings-reference#syncclaudeaiplugins) · L238 |
| `syncClaudeAiSkills` | 插件与技能：syncClaudeAiSkills | boolean | User, local, or managed | [官方](https://code.claude.com/docs/en/settings-reference#syncclaudeaiskills) · L239 |
| `syntaxHighlightingDisabled` | 界面与终端：syntaxHighlightingDisabled | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#syntaxhighlightingdisabled) · L240 |
| `taskOutputMaxChars` | 记忆与上下文：taskOutputMaxChars | 见该键条目 | Any file | 已移除 2.1.277；[官方](https://code.claude.com/docs/en/settings-reference#taskoutputmaxchars) · L241 |
| `teammateDefaultModel` | 团队默认模型 | string；null | Global config | 已移除 2.1.234；[官方](https://code.claude.com/docs/en/settings-reference#teammatedefaultmodel) · L242 |
| `teammateMode` | 团队显示模式 | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#teammatemode) · L243 |
| `terminalProgressBarEnabled` | 界面与终端：terminalProgressBarEnabled | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#terminalprogressbarenabled) · L244 |
| `terminalTitleFromRename` | 界面与终端：terminalTitleFromRename | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#terminaltitlefromrename) · L245 |
| `theme` | 显示主题 | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#theme) · L246 |
| `timeFormat` | 界面与终端：timeFormat | string | Any file | 提及 2.1.257；[官方](https://code.claude.com/docs/en/settings-reference#timeformat) · L247 |
| `timeZone` | 界面与终端：timeZone | string | Any file | 提及 2.1.257；[官方](https://code.claude.com/docs/en/settings-reference#timezone) · L248 |
| `tui` | 终端渲染模式 | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#tui) · L249 |
| `ultracode` | 模型与响应：ultracode | boolean | Any file | 提及 2.1.284；[官方](https://code.claude.com/docs/en/settings-reference#ultracode) · L250 |
| `useAutoModeDuringPlan` | 权限：useAutoModeDuringPlan | boolean | User, local, or managed | 提及 2.1.314；[官方](https://code.claude.com/docs/en/settings-reference#useautomodeduringplan) · L251 |
| `verbose` | 界面与终端：verbose | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#verbose) · L252 |
| `viewMode` | 显示模式 | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#viewmode) · L253 |
| `vimInsertModeRemaps` | 界面与终端：vimInsertModeRemaps | object；"<Esc>" | User or managed | [官方](https://code.claude.com/docs/en/settings-reference#viminsertmoderemaps) · L254 |
| `voice` | 界面与终端：voice | object；enabled / autoSubmit / mode | Any file | [官方](https://code.claude.com/docs/en/settings-reference#voice) · L255 |
| `voiceEnabled` | 界面与终端：voiceEnabled | boolean | Any file | 提及 2.1.92；[官方](https://code.claude.com/docs/en/settings-reference#voiceenabled) · L256 |
| `wheelScrollAccelerationEnabled` | 界面与终端：wheelScrollAccelerationEnabled | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#wheelscrollaccelerationenabled) · L257 |
| `workflowKeywordTriggerEnabled` | Hook与自动化：workflowKeywordTriggerEnabled | boolean | Any file | [官方](https://code.claude.com/docs/en/settings-reference#workflowkeywordtriggerenabled) · L258 |
| `workflowSizeGuideline` | Hook与自动化：workflowSizeGuideline | string | Any file | 提及 2.1.271；[官方](https://code.claude.com/docs/en/settings-reference#workflowsizeguideline) · L259 |
| `worktree` | 工作树策略 | object；baseRef / symlinkDirectories / sparsePaths / bgIsolation | Any file | [官方](https://code.claude.com/docs/en/settings-reference#worktree) · L260 |
| `worktree.baseRef` | 工作树基准引用 | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#worktree-baseref) · L261 |
| `worktree.bgIsolation` | Agent、会话与工作树：worktree.bgIsolation | string | Any file | [官方](https://code.claude.com/docs/en/settings-reference#worktree-bgisolation) · L262 |
| `worktree.location` | 工作树位置 | string；~/ | User | 提及 1.44121.0；[官方](https://code.claude.com/docs/en/settings-reference#worktree-location) · L263 |
| `worktree.sparsePaths` | Agent、会话与工作树：worktree.sparsePaths | array | Any file | [官方](https://code.claude.com/docs/en/settings-reference#worktree-sparsepaths) · L264 |
| `worktree.symlinkDirectories` | Agent、会话与工作树：worktree.symlinkDirectories | array | Any file | [官方](https://code.claude.com/docs/en/settings-reference#worktree-symlinkdirectories) · L265 |
| `wslInheritsWindowsSettings` | 配置：wslInheritsWindowsSettings | boolean | Managed | 提及 2.1.282；[官方](https://code.claude.com/docs/en/settings-reference#wslinheritswindowssettings) · L266 |

`Global config` 行属于原生全局偏好文件；不可原样写入项目 settings.json。嵌套对象中动态的模型名、市场名、插件名不是固定schema字段。完整成员及对象规则在后面的限定字段表中列出。

类型列保留的代码值可能是示例或关联字段，不是穷尽枚举，也不是默认值。提及版本可能限定子功能、行为变更或修复，不等于整个键的首次支持版本。官方文档自己有不一致时保留两条来源：例如设置目录把 taskOutputMaxChars 标为已移除，但工具参考仍列 TaskOutput；开发时以目标CLI实际能力和对应版本说明复核，不自行统一为“支持”或“不支持”。

## 环境变量全集

| 变量 | 用途/领域 | 文档中关联的代码值（不是默认值清单） | 官方定位 |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | 直接API密钥；非交互启动会优先使用 | `X-Api-Key`、`-p`、`unset ANTHROPIC_API_KEY` | [官方](https://code.claude.com/docs/en/env-vars) · L133 |
| `ANTHROPIC_AUTH_TOKEN` | Bearer认证值 | `Authorization`、`Bearer ` | [官方](https://code.claude.com/docs/en/env-vars) · L134 |
| `ANTHROPIC_AWS_API_KEY` | 供应商接入控制项；ANTHROPIC_AWS_API_KEY | `x-api-key` | [官方](https://code.claude.com/docs/en/env-vars) · L135 |
| `ANTHROPIC_AWS_BASE_URL` | 供应商接入控制项；ANTHROPIC_AWS_BASE_URL | `https://aws-external-anthropic.{region}.api.aws` | [官方](https://code.claude.com/docs/en/env-vars) · L136 |
| `ANTHROPIC_AWS_WORKSPACE_ID` | 供应商接入控制项；ANTHROPIC_AWS_WORKSPACE_ID | `anthropic-workspace-id` | [官方](https://code.claude.com/docs/en/env-vars) · L137 |
| `ANTHROPIC_BASE_URL` | API服务入口 | `api.anthropic.com` | 提及 2.1.196；[官方](https://code.claude.com/docs/en/env-vars) · L138 |
| `ANTHROPIC_BEDROCK_BASE_URL` | 供应商接入控制项；ANTHROPIC_BEDROCK_BASE_URL |  | [官方](https://code.claude.com/docs/en/env-vars) · L139 |
| `ANTHROPIC_BEDROCK_MANTLE_BASE_URL` | 供应商接入控制项；ANTHROPIC_BEDROCK_MANTLE_BASE_URL |  | [官方](https://code.claude.com/docs/en/env-vars) · L140 |
| `ANTHROPIC_BEDROCK_REGION_PREFIX` | 供应商接入控制项；ANTHROPIC_BEDROCK_REGION_PREFIX | `us`、`eu`、`apac`、`jp`、`au`、`global` | 提及 2.1.224；[官方](https://code.claude.com/docs/en/env-vars) · L141 |
| `ANTHROPIC_BEDROCK_SERVICE_TIER` | 供应商接入控制项；ANTHROPIC_BEDROCK_SERVICE_TIER | `default`、`flex`、`priority` | [官方](https://code.claude.com/docs/en/env-vars) · L142 |
| `ANTHROPIC_BETAS` | 模型与推理控制项；ANTHROPIC_BETAS | `anthropic-beta`、`--betas` | [官方](https://code.claude.com/docs/en/env-vars) · L143 |
| `ANTHROPIC_CUSTOM_HEADERS` | 运行环境控制项；ANTHROPIC_CUSTOM_HEADERS | `Name: Value`、`Authorization`、`Host`、`env` | 提及 2.1.227；[官方](https://code.claude.com/docs/en/env-vars) · L144 |
| `ANTHROPIC_CUSTOM_MODEL_OPTION` | 模型与推理控制项；ANTHROPIC_CUSTOM_MODEL_OPTION | `/model` | [官方](https://code.claude.com/docs/en/env-vars) · L145 |
| `ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION` | 模型与推理控制项；ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION | `/model`、`Custom model (<model-id>)` | [官方](https://code.claude.com/docs/en/env-vars) · L146 |
| `ANTHROPIC_CUSTOM_MODEL_OPTION_NAME` | 模型与推理控制项；ANTHROPIC_CUSTOM_MODEL_OPTION_NAME | `/model` | [官方](https://code.claude.com/docs/en/env-vars) · L147 |
| `ANTHROPIC_CUSTOM_MODEL_OPTION_SUPPORTED_CAPABILITIES` | 模型与推理控制项；ANTHROPIC_CUSTOM_MODEL_OPTION_SUPPORTED_CAPABILITIES | `effort,thinking` | [官方](https://code.claude.com/docs/en/env-vars) · L148 |
| `ANTHROPIC_DEFAULT_FABLE_MODEL` | 模型与推理控制项；ANTHROPIC_DEFAULT_FABLE_MODEL | `fable` | [官方](https://code.claude.com/docs/en/env-vars) · L149 |
| `ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION` | 模型与推理控制项；ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION | `/model`、`Custom Fable model` | [官方](https://code.claude.com/docs/en/env-vars) · L150 |
| `ANTHROPIC_DEFAULT_FABLE_MODEL_NAME` | 模型与推理控制项；ANTHROPIC_DEFAULT_FABLE_MODEL_NAME | `/model` | [官方](https://code.claude.com/docs/en/env-vars) · L151 |
| `ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES` | 模型与推理控制项；ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES | `effort,thinking` | [官方](https://code.claude.com/docs/en/env-vars) · L152 |
| `ANTHROPIC_DEFAULT_HAIKU_MODEL` | 模型与推理控制项；ANTHROPIC_DEFAULT_HAIKU_MODEL | `haiku` | [官方](https://code.claude.com/docs/en/env-vars) · L153 |
| `ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION` | 模型与推理控制项；ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION | `/model`、`Custom Haiku model` | [官方](https://code.claude.com/docs/en/env-vars) · L154 |
| `ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME` | 模型与推理控制项；ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME | `/model` | [官方](https://code.claude.com/docs/en/env-vars) · L155 |
| `ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES` | 模型与推理控制项；ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES | `effort,thinking` | [官方](https://code.claude.com/docs/en/env-vars) · L156 |
| `ANTHROPIC_DEFAULT_MODEL` | 模型与推理控制项；ANTHROPIC_DEFAULT_MODEL |  | 提及 2.1.236；[官方](https://code.claude.com/docs/en/env-vars) · L157 |
| `ANTHROPIC_DEFAULT_OPUS_MODEL` | 模型与推理控制项；ANTHROPIC_DEFAULT_OPUS_MODEL | `opus`、`opusplan` | [官方](https://code.claude.com/docs/en/env-vars) · L158 |
| `ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION` | 模型与推理控制项；ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION | `/model`、`Custom Opus model` | [官方](https://code.claude.com/docs/en/env-vars) · L159 |
| `ANTHROPIC_DEFAULT_OPUS_MODEL_NAME` | 模型与推理控制项；ANTHROPIC_DEFAULT_OPUS_MODEL_NAME | `/model` | [官方](https://code.claude.com/docs/en/env-vars) · L160 |
| `ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES` | 模型与推理控制项；ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES | `effort,thinking` | [官方](https://code.claude.com/docs/en/env-vars) · L161 |
| `ANTHROPIC_DEFAULT_SONNET_MODEL` | 模型与推理控制项；ANTHROPIC_DEFAULT_SONNET_MODEL | `sonnet`、`opusplan` | [官方](https://code.claude.com/docs/en/env-vars) · L162 |
| `ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION` | 模型与推理控制项；ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION | `/model`、`Custom Sonnet model` | [官方](https://code.claude.com/docs/en/env-vars) · L163 |
| `ANTHROPIC_DEFAULT_SONNET_MODEL_NAME` | 模型与推理控制项；ANTHROPIC_DEFAULT_SONNET_MODEL_NAME | `/model` | [官方](https://code.claude.com/docs/en/env-vars) · L164 |
| `ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES` | 模型与推理控制项；ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES | `effort,thinking` | [官方](https://code.claude.com/docs/en/env-vars) · L165 |
| `ANTHROPIC_FEDERATION_RULE_ID` | 运行环境控制项；ANTHROPIC_FEDERATION_RULE_ID | `ANTHROPIC_ORGANIZATION_ID`、`/login` | [官方](https://code.claude.com/docs/en/env-vars) · L166 |
| `ANTHROPIC_FOUNDRY_API_KEY` | 供应商接入控制项；ANTHROPIC_FOUNDRY_API_KEY |  | [官方](https://code.claude.com/docs/en/env-vars) · L167 |
| `ANTHROPIC_FOUNDRY_AUTH_TOKEN` | 供应商接入控制项；ANTHROPIC_FOUNDRY_AUTH_TOKEN | `Authorization: Bearer`、`ANTHROPIC_FOUNDRY_API_KEY` | 提及 2.1.203；[官方](https://code.claude.com/docs/en/env-vars) · L168 |
| `ANTHROPIC_FOUNDRY_BASE_URL` | 供应商接入控制项；ANTHROPIC_FOUNDRY_BASE_URL | `https://my-resource.services.ai.azure.com/anthropic`、`ANTHROPIC_FOUNDRY_RESOURCE` | [官方](https://code.claude.com/docs/en/env-vars) · L169 |
| `ANTHROPIC_FOUNDRY_RESOURCE` | 供应商接入控制项；ANTHROPIC_FOUNDRY_RESOURCE | `my-resource`、`ANTHROPIC_FOUNDRY_BASE_URL` | [官方](https://code.claude.com/docs/en/env-vars) · L170 |
| `ANTHROPIC_MODEL` | 模型与推理控制项；ANTHROPIC_MODEL |  | [官方](https://code.claude.com/docs/en/env-vars) · L171 |
| `ANTHROPIC_ORGANIZATION_ID` | 运行环境控制项；ANTHROPIC_ORGANIZATION_ID | `ANTHROPIC_FEDERATION_RULE_ID` | [官方](https://code.claude.com/docs/en/env-vars) · L172 |
| `ANTHROPIC_PROFILE` | 供应商接入控制项；ANTHROPIC_PROFILE | `ant auth login` | [官方](https://code.claude.com/docs/en/env-vars) · L173 |
| `ANTHROPIC_SMALL_FAST_MODEL` | 模型与推理控制项；ANTHROPIC_SMALL_FAST_MODEL |  | [官方](https://code.claude.com/docs/en/env-vars) · L174 |
| `ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION` | 供应商接入控制项；ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION | `ANTHROPIC_DEFAULT_HAIKU_MODEL`、`ANTHROPIC_SMALL_FAST_MODEL` | [官方](https://code.claude.com/docs/en/env-vars) · L175 |
| `ANTHROPIC_VERTEX_BASE_URL` | 供应商接入控制项；ANTHROPIC_VERTEX_BASE_URL |  | [官方](https://code.claude.com/docs/en/env-vars) · L176 |
| `ANTHROPIC_VERTEX_PROJECT_ID` | 供应商接入控制项；ANTHROPIC_VERTEX_PROJECT_ID |  | [官方](https://code.claude.com/docs/en/env-vars) · L177 |
| `ANTHROPIC_WORKSPACE_ID` | 运行环境控制项；ANTHROPIC_WORKSPACE_ID |  | [官方](https://code.claude.com/docs/en/env-vars) · L178 |
| `API_FORCE_IDLE_TIMEOUT` | 强制空闲超时策略 | `0`、`1`、`CLAUDE_ENABLE_BYTE_WATCHDOG_BEDROCK=1` | [官方](https://code.claude.com/docs/en/env-vars) · L179 |
| `API_TIMEOUT_MS` | 请求总超时 | `0` | 提及 2.1.305；[官方](https://code.claude.com/docs/en/env-vars) · L180 |
| `AWS_BEARER_TOKEN_BEDROCK` | 供应商接入控制项；AWS_BEARER_TOKEN_BEDROCK |  | [官方](https://code.claude.com/docs/en/env-vars) · L181 |
| `BASH_DEFAULT_TIMEOUT_MS` | 网络与等待控制项；BASH_DEFAULT_TIMEOUT_MS |  | 提及 2.1.285；[官方](https://code.claude.com/docs/en/env-vars) · L182 |
| `BASH_MAX_OUTPUT_LENGTH` | 界面与终端控制项；BASH_MAX_OUTPUT_LENGTH | `bashOutputMaxChars` | [官方](https://code.claude.com/docs/en/env-vars) · L183 |
| `BASH_MAX_TIMEOUT_MS` | 网络与等待控制项；BASH_MAX_TIMEOUT_MS | `BASH_DEFAULT_TIMEOUT_MS` | 提及 2.1.285；[官方](https://code.claude.com/docs/en/env-vars) · L184 |
| `BETA_TRACING_ENDPOINT` | 观测与诊断控制项；BETA_TRACING_ENDPOINT | `ENABLE_BETA_TRACING_DETAILED=1` | [官方](https://code.claude.com/docs/en/env-vars) · L185 |
| `CCR_FORCE_BUNDLE` | 运行环境控制项；CCR_FORCE_BUNDLE | `1`、`claude --cloud` | [官方](https://code.claude.com/docs/en/env-vars) · L186 |
| `CLAUDECODE` | 运行环境控制项；CLAUDECODE | `1`、`CLAUDE_CODE_CHILD_SESSION` | [官方](https://code.claude.com/docs/en/env-vars) · L187 |
| `CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS` | Agent与任务控制项；CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS | `1`、`-p`、`general-purpose`、`subagent_type`、`subagent_type is required` | [官方](https://code.claude.com/docs/en/env-vars) · L188 |
| `CLAUDE_AGENT_SDK_MCP_NO_PREFIX` | MCP与工具发现控制项；CLAUDE_AGENT_SDK_MCP_NO_PREFIX | `1`、`mcp__<server>__` | [官方](https://code.claude.com/docs/en/env-vars) · L189 |
| `CLAUDE_ASYNC_AGENT_STALL_TIMEOUT_MS` | 网络与等待控制项；CLAUDE_ASYNC_AGENT_STALL_TIMEOUT_MS | `600000`、`CLAUDE_STREAM_IDLE_TIMEOUT_MS` | 提及 2.1.286；[官方](https://code.claude.com/docs/en/env-vars) · L190 |
| `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` | 上下文与缓存控制项；CLAUDE_AUTOCOMPACT_PCT_OVERRIDE | `50` | [官方](https://code.claude.com/docs/en/env-vars) · L191 |
| `CLAUDE_AUTO_BACKGROUND_TASKS` | Agent与任务控制项；CLAUDE_AUTO_BACKGROUND_TASKS | `1` | 提及 2.1.212；[官方](https://code.claude.com/docs/en/env-vars) · L192 |
| `CLAUDE_AX_PREPARK_MS` | 界面与终端控制项；CLAUDE_AX_PREPARK_MS | `0`、`50`、`5000` | 提及 2.1.287/2.1.233；[官方](https://code.claude.com/docs/en/env-vars) · L193 |
| `CLAUDE_AX_SCREEN_READER` | 界面与终端控制项；CLAUDE_AX_SCREEN_READER | `1`、`0`、`axScreenReader`、`true`、`--ax-screen-reader` | 提及 2.1.181；[官方](https://code.claude.com/docs/en/env-vars) · L194 |
| `CLAUDE_AX_STARTUP_QUIET_MS` | 界面与终端控制项；CLAUDE_AX_STARTUP_QUIET_MS | `3000`、`0`、`600000` | 提及 2.1.217；[官方](https://code.claude.com/docs/en/env-vars) · L195 |
| `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR` | 本机执行控制项；CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR |  | [官方](https://code.claude.com/docs/en/env-vars) · L196 |
| `CLAUDE_BYTE_STREAM_IDLE_TIMEOUT_MS` | 字节流空闲等待 | `CLAUDE_STREAM_IDLE_TIMEOUT_MS` | 提及 2.1.210；[官方](https://code.claude.com/docs/en/env-vars) · L197 |
| `CLAUDE_CLIENT_PRESENCE_FILE` | 运行环境控制项；CLAUDE_CLIENT_PRESENCE_FILE |  | 提及 2.1.181；[官方](https://code.claude.com/docs/en/env-vars) · L198 |
| `CLAUDE_CODE_ACCESSIBILITY` | 运行环境控制项；CLAUDE_CODE_ACCESSIBILITY | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L199 |
| `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD` | 运行环境控制项；CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD | `1`、`--add-dir`、`CLAUDE.md`、`.claude/CLAUDE.md`、`.claude/rules/*.md`、`CLAUDE.local.md` | [官方](https://code.claude.com/docs/en/env-vars) · L200 |
| `CLAUDE_CODE_ALT_SCREEN_FULL_REPAINT` | 界面与终端控制项；CLAUDE_CODE_ALT_SCREEN_FULL_REPAINT | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L201 |
| `CLAUDE_CODE_ALWAYS_ENABLE_EFFORT` | 模型与推理控制项；CLAUDE_CODE_ALWAYS_ENABLE_EFFORT | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L202 |
| `CLAUDE_CODE_API_KEY_HELPER_TTL_MS` | 身份认证控制项；CLAUDE_CODE_API_KEY_HELPER_TTL_MS | `apiKeyHelper` | [官方](https://code.claude.com/docs/en/env-vars) · L203 |
| `CLAUDE_CODE_ARTIFACT_AUTO_OPEN` | 运行环境控制项；CLAUDE_CODE_ARTIFACT_AUTO_OPEN | `0` | [官方](https://code.claude.com/docs/en/env-vars) · L204 |
| `CLAUDE_CODE_ARTIFACT_COMMENTS` | 运行环境控制项；CLAUDE_CODE_ARTIFACT_COMMENTS | `0`、`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | 提及 2.1.221；[官方](https://code.claude.com/docs/en/env-vars) · L205 |
| `CLAUDE_CODE_ARTIFACT_COMMENTS_AUTOREACT` | 运行环境控制项；CLAUDE_CODE_ARTIFACT_COMMENTS_AUTOREACT | `0` | 提及 2.1.228；[官方](https://code.claude.com/docs/en/env-vars) · L206 |
| `CLAUDE_CODE_ARTIFACT_PUBLISH_EDITS` | 运行环境控制项；CLAUDE_CODE_ARTIFACT_PUBLISH_EDITS | `0` | 提及 2.1.300；[官方](https://code.claude.com/docs/en/env-vars) · L207 |
| `CLAUDE_CODE_ATTRIBUTION_HEADER` | 运行环境控制项；CLAUDE_CODE_ATTRIBUTION_HEADER | `0` | 提及 2.1.181；[官方](https://code.claude.com/docs/en/env-vars) · L208 |
| `CLAUDE_CODE_AUTO_BACKGROUND_WORKER_CHECKIN_SECONDS` | 运行环境控制项；CLAUDE_CODE_AUTO_BACKGROUND_WORKER_CHECKIN_SECONDS | `CLAUDE_CODE_WORKER_CHECKIN_SCHEDULE` | 提及 2.1.283；[官方](https://code.claude.com/docs/en/env-vars) · L209 |
| `CLAUDE_CODE_AUTO_COMPACT_WINDOW` | 上下文与缓存控制项；CLAUDE_CODE_AUTO_COMPACT_WINDOW | `100000`、`1000000`、`200k`、`used_percentage` | 提及 2.1.304；[官方](https://code.claude.com/docs/en/env-vars) · L210 |
| `CLAUDE_CODE_AUTO_CONNECT_IDE` | 网络与等待控制项；CLAUDE_CODE_AUTO_CONNECT_IDE | `false`、`true`、`autoConnectIde` | [官方](https://code.claude.com/docs/en/env-vars) · L211 |
| `CLAUDE_CODE_AUTO_MODE_MODEL` | 模型与推理控制项；CLAUDE_CODE_AUTO_MODE_MODEL | `claude-sonnet-4-6` | 提及 2.1.302；[官方](https://code.claude.com/docs/en/env-vars) · L212 |
| `CLAUDE_CODE_AUTO_MODE_SERVER` | 运行环境控制项；CLAUDE_CODE_AUTO_MODE_SERVER | `0` | 提及 2.1.281/2.1.271；[官方](https://code.claude.com/docs/en/env-vars) · L213 |
| `CLAUDE_CODE_AWS_CHAIN_RESOLVE_TIMEOUT_MS` | 供应商接入控制项；CLAUDE_CODE_AWS_CHAIN_RESOLVE_TIMEOUT_MS | `AWS default-chain credential resolve timed out`、`60000`、`aws-vault` | 提及 2.1.207；[官方](https://code.claude.com/docs/en/env-vars) · L214 |
| `CLAUDE_CODE_BASH_EDIT_DIFF` | 本机执行控制项；CLAUDE_CODE_BASH_EDIT_DIFF | `0`、`1`、`bashEditDiffEnabled` | 提及 2.1.269；[官方](https://code.claude.com/docs/en/env-vars) · L215 |
| `CLAUDE_CODE_BG_TASKS_REPORT_RUNNING` | Agent与任务控制项；CLAUDE_CODE_BG_TASKS_REPORT_RUNNING | `0`、`1` | 提及 2.1.269；[官方](https://code.claude.com/docs/en/env-vars) · L216 |
| `CLAUDE_CODE_BRIDGE_SESSION_ID` | 会话与恢复控制项；CLAUDE_CODE_BRIDGE_SESSION_ID | `session_`、`claude.ai/code`、`CLAUDE_CODE_REMOTE_SESSION_ID` | 提及 2.1.199；[官方](https://code.claude.com/docs/en/env-vars) · L217 |
| `CLAUDE_CODE_BS_AS_CTRL_BACKSPACE` | 运行环境控制项；CLAUDE_CODE_BS_AS_CTRL_BACKSPACE | `0`、`0x08`、`^H`、`1`、`TERM_PROGRAM`、`mintty`、`TERM`、`cygwin` | [官方](https://code.claude.com/docs/en/env-vars) · L218 |
| `CLAUDE_CODE_CERT_STORE` | 网络与等待控制项；CLAUDE_CODE_CERT_STORE | `bundled`、`system`、`tls.getCACertificates`、`bundled,system` | [官方](https://code.claude.com/docs/en/env-vars) · L219 |
| `CLAUDE_CODE_CHILD_SESSION` | 会话与恢复控制项；CLAUDE_CODE_CHILD_SESSION | `1`、`CLAUDECODE`、`claude`、`--resume`、`--continue`、`claude agents`、`claude -p`、`CLAUDE_CODE_FORCE_SESSION_PERSISTENCE=1` | 提及 2.1.172；[官方](https://code.claude.com/docs/en/env-vars) · L220 |
| `CLAUDE_CODE_CLIENT_CERT` | 网络与等待控制项；CLAUDE_CODE_CLIENT_CERT |  | [官方](https://code.claude.com/docs/en/env-vars) · L221 |
| `CLAUDE_CODE_CLIENT_KEY` | 运行环境控制项；CLAUDE_CODE_CLIENT_KEY |  | [官方](https://code.claude.com/docs/en/env-vars) · L222 |
| `CLAUDE_CODE_CLIENT_KEY_PASSPHRASE` | 运行环境控制项；CLAUDE_CODE_CLIENT_KEY_PASSPHRASE |  | [官方](https://code.claude.com/docs/en/env-vars) · L223 |
| `CLAUDE_CODE_CONFIG_LOCK_WAIT_MS` | 运行环境控制项；CLAUDE_CODE_CONFIG_LOCK_WAIT_MS | `user`、`local`、`claude mcp add`、`~/.claude.json` | 提及 2.1.318；[官方](https://code.claude.com/docs/en/env-vars) · L224 |
| `CLAUDE_CODE_CONNECT_TIMEOUT_MS` | API连接超时 | `API_TIMEOUT_MS`、`CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS` | 提及 2.1.186；[官方](https://code.claude.com/docs/en/env-vars) · L225 |
| `CLAUDE_CODE_DEBUG_LOGS_DIR` | 观测与诊断控制项；CLAUDE_CODE_DEBUG_LOGS_DIR | `--debug`、`/debug`、`DEBUG`、`--debug-file`、`~/.claude/debug/<session-id>.txt` | [官方](https://code.claude.com/docs/en/env-vars) · L226 |
| `CLAUDE_CODE_DEBUG_LOG_LEVEL` | 观测与诊断控制项；CLAUDE_CODE_DEBUG_LOG_LEVEL | `verbose`、`debug`、`info`、`warn`、`error` | [官方](https://code.claude.com/docs/en/env-vars) · L227 |
| `CLAUDE_CODE_DISABLE_1M_CONTEXT` | 上下文与缓存控制项；CLAUDE_CODE_DISABLE_1M_CONTEXT | `1`、`[1m]` | [官方](https://code.claude.com/docs/en/env-vars) · L228 |
| `CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING` | 模型与推理控制项；CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING | `1`、`MAX_THINKING_TOKENS` | [官方](https://code.claude.com/docs/en/env-vars) · L229 |
| `CLAUDE_CODE_DISABLE_ADVISOR_TOOL` | 运行环境控制项；CLAUDE_CODE_DISABLE_ADVISOR_TOOL | `1`、`/advisor`、`advisorModel`、`--advisor` | [官方](https://code.claude.com/docs/en/env-vars) · L230 |
| `CLAUDE_CODE_DISABLE_AGENT_VIEW` | Agent与任务控制项；CLAUDE_CODE_DISABLE_AGENT_VIEW | `1`、`claude agents`、`--bg`、`/background`、`disableAgentView` | [官方](https://code.claude.com/docs/en/env-vars) · L231 |
| `CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN` | 界面与终端控制项；CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN | `1`、`Cmd+f`、`CLAUDE_CODE_NO_FLICKER`、`tui`、`/tui default` | [官方](https://code.claude.com/docs/en/env-vars) · L232 |
| `CLAUDE_CODE_DISABLE_ARTIFACT` | 运行环境控制项；CLAUDE_CODE_DISABLE_ARTIFACT | `1`、`enableArtifact`、`false`、`disableArtifact` | [官方](https://code.claude.com/docs/en/env-vars) · L233 |
| `CLAUDE_CODE_DISABLE_ATTACHMENTS` | 运行环境控制项；CLAUDE_CODE_DISABLE_ATTACHMENTS | `1`、`@` | [官方](https://code.claude.com/docs/en/env-vars) · L234 |
| `CLAUDE_CODE_DISABLE_AUTH_REFRESH_LOCK` | 身份认证控制项；CLAUDE_CODE_DISABLE_AUTH_REFRESH_LOCK | `1`、`gcpAuthRefresh`、`awsAuthRefresh` | 提及 2.1.286；[官方](https://code.claude.com/docs/en/env-vars) · L235 |
| `CLAUDE_CODE_DISABLE_AUTO_MEMORY` | 运行环境控制项；CLAUDE_CODE_DISABLE_AUTO_MEMORY | `1`、`0`、`--bare`、`autoMemoryEnabled: false` | [官方](https://code.claude.com/docs/en/env-vars) · L236 |
| `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS` | Agent与任务控制项；CLAUDE_CODE_DISABLE_BACKGROUND_TASKS | `1`、`run_in_background`、`CLAUDE_CODE_DISABLE_AGENT_VIEW` | [官方](https://code.claude.com/docs/en/env-vars) · L237 |
| `CLAUDE_CODE_DISABLE_BEDROCK_CONTENT_TYPE_DEFAULT` | 供应商接入控制项；CLAUDE_CODE_DISABLE_BEDROCK_CONTENT_TYPE_DEFAULT | `1`、`Content-Type` | 提及 2.1.239；[官方](https://code.claude.com/docs/en/env-vars) · L238 |
| `CLAUDE_CODE_DISABLE_BEDROCK_CONTENT_TYPE_GUARD` | 供应商接入控制项；CLAUDE_CODE_DISABLE_BEDROCK_CONTENT_TYPE_GUARD | `1`、`application/vnd.amazon.eventstream`、`Content-Type` | 提及 2.1.208；[官方](https://code.claude.com/docs/en/env-vars) · L239 |
| `CLAUDE_CODE_DISABLE_BG_EXIT_HANDOFF` | 运行环境控制项；CLAUDE_CODE_DISABLE_BG_EXIT_HANDOFF | `1`、`←`、`/background` | 提及 2.1.198/2.1.196；[官方](https://code.claude.com/docs/en/env-vars) · L240 |
| `CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP` | 本机执行控制项；CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP | `1` | 提及 2.1.193；[官方](https://code.claude.com/docs/en/env-vars) · L241 |
| `CLAUDE_CODE_DISABLE_BG_STABLE_PATH` | 运行环境控制项；CLAUDE_CODE_DISABLE_BG_STABLE_PATH | `1`、`~/.local/share/claude/ClaudeCode.app`、`env`、`ClaudeCode.app` | 提及 2.1.295；[官方](https://code.claude.com/docs/en/env-vars) · L242 |
| `CLAUDE_CODE_DISABLE_BUNDLED_SKILLS` | 扩展与指令控制项；CLAUDE_CODE_DISABLE_BUNDLED_SKILLS | `1`、`/init`、`/doctor`、`DISABLE_DOCTOR_COMMAND`、`.claude/skills/`、`.claude/commands/`、`disableBundledSkills` | [官方](https://code.claude.com/docs/en/env-vars) · L243 |
| `CLAUDE_CODE_DISABLE_CFC_PROMPT` | 运行环境控制项；CLAUDE_CODE_DISABLE_CFC_PROMPT | `1`、`/claude-in-chrome` | 提及 2.1.314/2.1.257；[官方](https://code.claude.com/docs/en/env-vars) · L244 |
| `CLAUDE_CODE_DISABLE_CLAUDE_MDS` | 扩展与指令控制项；CLAUDE_CODE_DISABLE_CLAUDE_MDS | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L245 |
| `CLAUDE_CODE_DISABLE_CRON` | Agent与任务控制项；CLAUDE_CODE_DISABLE_CRON | `1`、`/loop` | [官方](https://code.claude.com/docs/en/env-vars) · L246 |
| `CLAUDE_CODE_DISABLE_DANGEROUS_RM_TIMEOUT` | 网络与等待控制项；CLAUDE_CODE_DISABLE_DANGEROUS_RM_TIMEOUT | `1`、`auto`、`bypassPermissions`、`env` | 提及 2.1.281；[官方](https://code.claude.com/docs/en/env-vars) · L247 |
| `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` | 模型与推理控制项；CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS | `1`、`anthropic-beta`、`defer_loading`、`eager_input_streaming`、`Unexpected value(s)`、`Extra inputs are not permitted` | [官方](https://code.claude.com/docs/en/env-vars) · L248 |
| `CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS` | Agent与任务控制项；CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS | `1`、`Explore`、`Plan`、`CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS` | 提及 2.1.198；[官方](https://code.claude.com/docs/en/env-vars) · L249 |
| `CLAUDE_CODE_DISABLE_FAST_MODE` | 运行环境控制项；CLAUDE_CODE_DISABLE_FAST_MODE | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L250 |
| `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY` | 运行环境控制项；CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY | `1`、`DISABLE_TELEMETRY`、`DO_NOT_TRACK`、`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`、`CLAUDE_CODE_ENABLE_FEEDBACK_SURVEY_FOR_OTEL`、`feedbackSurveyRate` | [官方](https://code.claude.com/docs/en/env-vars) · L251 |
| `CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING` | 运行环境控制项；CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING | `1`、`/rewind`、`fileCheckpointingEnabled` | [官方](https://code.claude.com/docs/en/env-vars) · L252 |
| `CLAUDE_CODE_DISABLE_FILE_MENTIONS` | 运行环境控制项；CLAUDE_CODE_DISABLE_FILE_MENTIONS | `1`、`@` | 提及 2.1.299；[官方](https://code.claude.com/docs/en/env-vars) · L253 |
| `CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS` | 运行环境控制项；CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS | `1`、`includeGitInstructions` | [官方](https://code.claude.com/docs/en/env-vars) · L254 |
| `CLAUDE_CODE_DISABLE_INLINE_SHELL_RM_PROMPT` | 本机执行控制项；CLAUDE_CODE_DISABLE_INLINE_SHELL_RM_PROMPT | `1`、`-c`、`bash -c 'rm -rf ~'`、`env` | 提及 2.1.288；[官方](https://code.claude.com/docs/en/env-vars) · L255 |
| `CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP` | 模型与推理控制项；CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L256 |
| `CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND` | MCP与工具发现控制项；CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND | `1` | 提及 2.1.304；[官方](https://code.claude.com/docs/en/env-vars) · L257 |
| `CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK` | 模型与推理控制项；CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK | `1` | 提及 2.1.285；[官方](https://code.claude.com/docs/en/env-vars) · L258 |
| `CLAUDE_CODE_DISABLE_MOUNTED_DRIVE_RM_PROMPT` | 运行环境控制项；CLAUDE_CODE_DISABLE_MOUNTED_DRIVE_RM_PROMPT | `1`、`/Volumes/USB`、`env` | 提及 2.1.304；[官方](https://code.claude.com/docs/en/env-vars) · L259 |
| `CLAUDE_CODE_DISABLE_MOUSE` | 界面与终端控制项；CLAUDE_CODE_DISABLE_MOUSE | `1`、`PgUp`、`PgDn` | [官方](https://code.claude.com/docs/en/env-vars) · L260 |
| `CLAUDE_CODE_DISABLE_MOUSE_CLICKS` | 界面与终端控制项；CLAUDE_CODE_DISABLE_MOUSE_CLICKS | `1`、`CLAUDE_CODE_DISABLE_MOUSE` | 提及 2.1.195；[官方](https://code.claude.com/docs/en/env-vars) · L261 |
| `CLAUDE_CODE_DISABLE_MTLS_RELOAD_ON_STALE_CONNECTION` | 网络与等待控制项；CLAUDE_CODE_DISABLE_MTLS_RELOAD_ON_STALE_CONNECTION | `1` | 提及 2.1.232；[官方](https://code.claude.com/docs/en/env-vars) · L262 |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | 运行环境控制项；CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC | `1`、`/feedback`、`command`、`0`、`false`、`CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL` | [官方](https://code.claude.com/docs/en/env-vars) · L263 |
| `CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK` | 运行环境控制项；CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L264 |
| `CLAUDE_CODE_DISABLE_NOTIFICATION_PRESENCE_CHECK` | 运行环境控制项；CLAUDE_CODE_DISABLE_NOTIFICATION_PRESENCE_CHECK | `1`、`PushNotification` | 提及 2.1.193；[官方](https://code.claude.com/docs/en/env-vars) · L265 |
| `CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL` | 安装更新控制项；CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL | `1`、`claude plugin marketplace add anthropics/claude-plugins-official` | [官方](https://code.claude.com/docs/en/env-vars) · L266 |
| `CLAUDE_CODE_DISABLE_PERMISSION_PROMPT_NOTIFY_HOOKS` | 权限策略控制项；CLAUDE_CODE_DISABLE_PERMISSION_PROMPT_NOTIFY_HOOKS | `1`、`Notification`、`canUseTool` | 提及 2.1.233；[官方](https://code.claude.com/docs/en/env-vars) · L267 |
| `CLAUDE_CODE_DISABLE_POLICY_SKILLS` | 扩展与指令控制项；CLAUDE_CODE_DISABLE_POLICY_SKILLS | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L268 |
| `CLAUDE_CODE_DISABLE_POWERSHELL_CMD_RM_DENY` | 本机执行控制项；CLAUDE_CODE_DISABLE_POWERSHELL_CMD_RM_DENY | `1`、`cmd`、`rd`、`rmdir`、`del`、`erase`、`env` | 提及 2.1.283；[官方](https://code.claude.com/docs/en/env-vars) · L269 |
| `CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK` | 运行环境控制项；CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK | `1`、`switchModelsOnFlag` | [官方](https://code.claude.com/docs/en/env-vars) · L270 |
| `CLAUDE_CODE_DISABLE_STRUCTURED_OUTPUTS` | 运行环境控制项；CLAUDE_CODE_DISABLE_STRUCTURED_OUTPUTS | `1`、`output_config.format`、`anthropic-beta`、`CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` | 提及 2.1.288；[官方](https://code.claude.com/docs/en/env-vars) · L271 |
| `CLAUDE_CODE_DISABLE_SUBSTITUTION_RM_PROMPT` | 运行环境控制项；CLAUDE_CODE_DISABLE_SUBSTITUTION_RM_PROMPT | `1`、`rm`、`rm -rf "$(pwd)"`、`env` | 提及 2.1.281；[官方](https://code.claude.com/docs/en/env-vars) · L272 |
| `CLAUDE_CODE_DISABLE_TERMINAL_TITLE` | 界面与终端控制项；CLAUDE_CODE_DISABLE_TERMINAL_TITLE | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L273 |
| `CLAUDE_CODE_DISABLE_THINKING` | 模型与推理控制项；CLAUDE_CODE_DISABLE_THINKING | `1`、`thinking`、`MAX_THINKING_TOKENS=0` | [官方](https://code.claude.com/docs/en/env-vars) · L274 |
| `CLAUDE_CODE_DISABLE_ULTRAREVIEW_TRUST_CHECK` | 运行环境控制项；CLAUDE_CODE_DISABLE_ULTRAREVIEW_TRUST_CHECK | `1`、`claude ultrareview`、`Error: Workspace not trusted`、`env` | 提及 2.1.309；[官方](https://code.claude.com/docs/en/env-vars) · L275 |
| `CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT` | 模型与推理控制项；CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT | `1`、`CLAUDE_CODE_MAX_CONTEXT_TOKENS` | 提及 2.1.223；[官方](https://code.claude.com/docs/en/env-vars) · L276 |
| `CLAUDE_CODE_DISABLE_VIRTUAL_SCROLL` | 界面与终端控制项；CLAUDE_CODE_DISABLE_VIRTUAL_SCROLL | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L277 |
| `CLAUDE_CODE_DISABLE_WEB_FETCH` | 运行环境控制项；CLAUDE_CODE_DISABLE_WEB_FETCH | `1` | 提及 2.1.285；[官方](https://code.claude.com/docs/en/env-vars) · L278 |
| `CLAUDE_CODE_DISABLE_WINDOWS_SHELL_LAUNCHER` | 本机执行控制项；CLAUDE_CODE_DISABLE_WINDOWS_SHELL_LAUNCHER | `1`、`cmd.exe` | 提及 2.1.269；[官方](https://code.claude.com/docs/en/env-vars) · L279 |
| `CLAUDE_CODE_DISABLE_WORKFLOWS` | Agent与任务控制项；CLAUDE_CODE_DISABLE_WORKFLOWS | `1`、`disableWorkflows` | [官方](https://code.claude.com/docs/en/env-vars) · L280 |
| `CLAUDE_CODE_DROP_UNAVAILABLE_DEFERRED_TOOL` | 运行环境控制项；CLAUDE_CODE_DROP_UNAVAILABLE_DEFERRED_TOOL | `1`、`-p` | 提及 2.1.319；[官方](https://code.claude.com/docs/en/env-vars) · L281 |
| `CLAUDE_CODE_EFFORT_LEVEL` | 模型与推理控制项；CLAUDE_CODE_EFFORT_LEVEL | `low`、`medium`、`high`、`xhigh`、`max`、`--effort`、`/effort`、`modelSettings`、`effortLevel`、`maxEffortLevel` | [官方](https://code.claude.com/docs/en/env-vars) · L282 |
| `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS` | 会话状态事件输出 | `1`、`session_state_changed`、`--print`、`--output-format stream-json`、`--verbose` | [官方](https://code.claude.com/docs/en/env-vars) · L283 |
| `CLAUDE_CODE_ENABLE_AUTO_MODE` | 运行环境控制项；CLAUDE_CODE_ENABLE_AUTO_MODE | `1` | 提及 2.1.158/2.1.206；[官方](https://code.claude.com/docs/en/env-vars) · L284 |
| `CLAUDE_CODE_ENABLE_AWAY_SUMMARY` | 运行环境控制项；CLAUDE_CODE_ENABLE_AWAY_SUMMARY | `0`、`/config`、`1`、`awaySummaryEnabled`、`false` | [官方](https://code.claude.com/docs/en/env-vars) · L285 |
| `CLAUDE_CODE_ENABLE_BACKGROUND_PLUGIN_REFRESH` | 扩展与指令控制项；CLAUDE_CODE_ENABLE_BACKGROUND_PLUGIN_REFRESH | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L286 |
| `CLAUDE_CODE_ENABLE_CFC` | 运行环境控制项；CLAUDE_CODE_ENABLE_CFC | `1`、`0`、`claudeInChromeDefaultEnabled`、`--chrome`、`--no-chrome` | [官方](https://code.claude.com/docs/en/env-vars) · L287 |
| `CLAUDE_CODE_ENABLE_FEEDBACK_SURVEY_FOR_OTEL` | 观测与诊断控制项；CLAUDE_CODE_ENABLE_FEEDBACK_SURVEY_FOR_OTEL | `1`、`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`、`DISABLE_TELEMETRY`、`DO_NOT_TRACK`、`CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY` | [官方](https://code.claude.com/docs/en/env-vars) · L288 |
| `CLAUDE_CODE_ENABLE_FINE_GRAINED_TOOL_STREAMING` | 运行环境控制项；CLAUDE_CODE_ENABLE_FINE_GRAINED_TOOL_STREAMING | `0`、`1`、`ANTHROPIC_BASE_URL`、`ANTHROPIC_VERTEX_BASE_URL`、`ANTHROPIC_BEDROCK_BASE_URL` | [官方](https://code.claude.com/docs/en/env-vars) · L289 |
| `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY` | 模型与推理控制项；CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY | `1`、`/model`、`/v1/models`、`ANTHROPIC_BASE_URL`、`availableModels` | [官方](https://code.claude.com/docs/en/env-vars) · L290 |
| `CLAUDE_CODE_ENABLE_OPUS_4_7_FAST_MODE` | 运行环境控制项；CLAUDE_CODE_ENABLE_OPUS_4_7_FAST_MODE |  | 提及 2.1.142；[官方](https://code.claude.com/docs/en/env-vars) · L291 |
| `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION` | 运行环境控制项；CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION | `false`、`promptSuggestionEnabled`、`/config`、`true` | 提及 2.1.238；[官方](https://code.claude.com/docs/en/env-vars) · L292 |
| `CLAUDE_CODE_ENABLE_SHARE_BUNDLE` | 运行环境控制项；CLAUDE_CODE_ENABLE_SHARE_BUNDLE | `1`、`/share`、`~/.claude/feedback-bundles/` | 提及 2.1.299；[官方](https://code.claude.com/docs/en/env-vars) · L293 |
| `CLAUDE_CODE_ENABLE_TASKS` | Agent与任务控制项；CLAUDE_CODE_ENABLE_TASKS | `TaskCreate`、`TaskUpdate`、`TaskGet`、`TaskList`、`0`、`TodoWrite` | [官方](https://code.claude.com/docs/en/env-vars) · L294 |
| `CLAUDE_CODE_ENABLE_TELEMETRY` | 观测与诊断控制项；CLAUDE_CODE_ENABLE_TELEMETRY | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L295 |
| `CLAUDE_CODE_ENABLE_TODO_TOOLS` | 运行环境控制项；CLAUDE_CODE_ENABLE_TODO_TOOLS | `1`、`CLAUDE_CODE_ENABLE_TASKS`、`TodoWrite` | 提及 2.1.233；[官方](https://code.claude.com/docs/en/env-vars) · L296 |
| `CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS` | 权限策略控制项；CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS | `1`、`rm`、`bypassPermissions`、`env` | 提及 2.1.311；[官方](https://code.claude.com/docs/en/env-vars) · L297 |
| `CLAUDE_CODE_EXIT_AFTER_STOP_DELAY` | 运行环境控制项；CLAUDE_CODE_EXIT_AFTER_STOP_DELAY |  | [官方](https://code.claude.com/docs/en/env-vars) · L298 |
| `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` | Agent与任务控制项；CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L299 |
| `CLAUDE_CODE_EXTRA_BODY` | 运行环境控制项；CLAUDE_CODE_EXTRA_BODY | `/model`、`claude agents`、`--bg` | 提及 2.1.206；[官方](https://code.claude.com/docs/en/env-vars) · L300 |
| `CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS` | 身份认证控制项；CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS | `allow_large` | [官方](https://code.claude.com/docs/en/env-vars) · L301 |
| `CLAUDE_CODE_FORCE_SESSION_PERSISTENCE` | 强制历史持久化 | `1`、`claude agents`、`claude`、`CLAUDE_CODE_CHILD_SESSION`、`screen` | 提及 2.1.178/2.1.169/2.1.170/2.1.171；[官方](https://code.claude.com/docs/en/env-vars) · L302 |
| `CLAUDE_CODE_FORCE_STRIKETHROUGH` | 运行环境控制项；CLAUDE_CODE_FORCE_STRIKETHROUGH | `1`、`~~text~~`、`TERM_PROGRAM`、`~~` | 提及 2.1.186；[官方](https://code.claude.com/docs/en/env-vars) · L303 |
| `CLAUDE_CODE_FORCE_SYNC_OUTPUT` | 运行环境控制项；CLAUDE_CODE_FORCE_SYNC_OUTPUT | `1`、`eat`、`CLAUDE_CODE_NO_FLICKER` | [官方](https://code.claude.com/docs/en/env-vars) · L304 |
| `CLAUDE_CODE_FORCE_TERMINAL_IMAGES` | 界面与终端控制项；CLAUDE_CODE_FORCE_TERMINAL_IMAGES | `1`、`Image`、`alt` | [官方](https://code.claude.com/docs/en/env-vars) · L305 |
| `CLAUDE_CODE_FORK_SUBAGENT` | Agent与任务控制项；CLAUDE_CODE_FORK_SUBAGENT | `0` | [官方](https://code.claude.com/docs/en/env-vars) · L306 |
| `CLAUDE_CODE_FORWARD_SUBAGENT_TEXT` | Agent与任务控制项；CLAUDE_CODE_FORWARD_SUBAGENT_TEXT | `1`、`claude -p --output-format stream-json`、`--forward-subagent-text`、`claude` | 提及 2.1.211；[官方](https://code.claude.com/docs/en/env-vars) · L307 |
| `CLAUDE_CODE_GATEWAY_HINT_HEADERS` | 运行环境控制项；CLAUDE_CODE_GATEWAY_HINT_HEADERS | `1`、`x-claude-code-request-class`、`x-claude-code-compaction`、`0` | 提及 2.1.273；[官方](https://code.claude.com/docs/en/env-vars) · L308 |
| `CLAUDE_CODE_GATEWAY_MODEL_DISCOVERY_TIMEOUT_MS` | 网络与等待控制项；CLAUDE_CODE_GATEWAY_MODEL_DISCOVERY_TIMEOUT_MS | `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY`、`3000`、`/v1/models`、`0` | 提及 2.1.269；[官方](https://code.claude.com/docs/en/env-vars) · L309 |
| `CLAUDE_CODE_GIT_BASH_PATH` | 本机执行控制项；CLAUDE_CODE_GIT_BASH_PATH | `bash.exe`、`sh.exe`、`bash`、`sh`、`--debug` | 提及 2.1.219；[官方](https://code.claude.com/docs/en/env-vars) · L310 |
| `CLAUDE_CODE_GLOB_HIDDEN` | 运行环境控制项；CLAUDE_CODE_GLOB_HIDDEN | `false`、`@`、`ls` | [官方](https://code.claude.com/docs/en/env-vars) · L311 |
| `CLAUDE_CODE_GLOB_NO_IGNORE` | 运行环境控制项；CLAUDE_CODE_GLOB_NO_IGNORE | `false`、`.gitignore`、`@`、`respectGitignore` | [官方](https://code.claude.com/docs/en/env-vars) · L312 |
| `CLAUDE_CODE_GLOB_TIMEOUT_SECONDS` | 网络与等待控制项；CLAUDE_CODE_GLOB_TIMEOUT_SECONDS |  | [官方](https://code.claude.com/docs/en/env-vars) · L313 |
| `CLAUDE_CODE_GOAL_CHECKIN_MINUTES` | 运行环境控制项；CLAUDE_CODE_GOAL_CHECKIN_MINUTES | `30`、`0`、`10080` | 提及 2.1.234；[官方](https://code.claude.com/docs/en/env-vars) · L314 |
| `CLAUDE_CODE_GZIP_REQUEST_BODIES` | 运行环境控制项；CLAUDE_CODE_GZIP_REQUEST_BODIES | `0`、`api.anthropic.com`、`NODE_EXTRA_CA_CERTS` | [官方](https://code.claude.com/docs/en/env-vars) · L315 |
| `CLAUDE_CODE_HIDE_CWD` | 运行环境控制项；CLAUDE_CODE_HIDE_CWD | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L316 |
| `CLAUDE_CODE_IDE_HOST_OVERRIDE` | 运行环境控制项；CLAUDE_CODE_IDE_HOST_OVERRIDE |  | [官方](https://code.claude.com/docs/en/env-vars) · L317 |
| `CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL` | 安装更新控制项；CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL | `1`、`/ide`、`autoInstallIdeExtension`、`false`、`claude` | 提及 2.1.318；[官方](https://code.claude.com/docs/en/env-vars) · L318 |
| `CLAUDE_CODE_IDE_SKIP_VALID_CHECK` | 运行环境控制项；CLAUDE_CODE_IDE_SKIP_VALID_CHECK | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L319 |
| `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` | 身份认证控制项；CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS | `200000`、`100000`、`idleCompaction`、`false` | 提及 2.1.290；[官方](https://code.claude.com/docs/en/env-vars) · L320 |
| `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` | Agent与任务控制项；CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS |  | 提及 2.1.217；[官方](https://code.claude.com/docs/en/env-vars) · L321 |
| `CLAUDE_CODE_MAX_CONTEXT_TOKENS` | 身份认证控制项；CLAUDE_CODE_MAX_CONTEXT_TOKENS | `ANTHROPIC_BASE_URL` | 提及 2.1.193；[官方](https://code.claude.com/docs/en/env-vars) · L322 |
| `CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH` | MCP与工具发现控制项；CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH |  | 提及 2.1.280；[官方](https://code.claude.com/docs/en/env-vars) · L323 |
| `CLAUDE_CODE_MAX_OUTPUT_TOKENS` | 身份认证控制项；CLAUDE_CODE_MAX_OUTPUT_TOKENS |  | [官方](https://code.claude.com/docs/en/env-vars) · L324 |
| `CLAUDE_CODE_MAX_RETRIES` | API重试上限 | `529`、`CLAUDE_CODE_RETRY_WATCHDOG` | 提及 2.1.186/2.1.199；[官方](https://code.claude.com/docs/en/env-vars) · L325 |
| `CLAUDE_CODE_MAX_SUBAGENTS_PER_SESSION` | Agent与任务控制项；CLAUDE_CODE_MAX_SUBAGENTS_PER_SESSION | `Subagent spawn limit reached` | 提及 2.1.224；[官方](https://code.claude.com/docs/en/env-vars) · L326 |
| `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH` | Agent与任务控制项；CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH | `1` | 提及 2.1.217/2.1.218/2.1.219；[官方](https://code.claude.com/docs/en/env-vars) · L327 |
| `CLAUDE_CODE_MAX_TURNS` | 界面与终端控制项；CLAUDE_CODE_MAX_TURNS | `--max-turns` | [官方](https://code.claude.com/docs/en/env-vars) · L328 |
| `CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION` | 会话与恢复控制项；CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION |  | 提及 2.1.212；[官方](https://code.claude.com/docs/en/env-vars) · L329 |
| `CLAUDE_CODE_MCP_ALLOWLIST_ENV` | MCP与工具发现控制项；CLAUDE_CODE_MCP_ALLOWLIST_ENV | `1`、`env` | [官方](https://code.claude.com/docs/en/env-vars) · L330 |
| `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS` | MCP与工具发现控制项；CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS | `0` | 提及 2.1.212；[官方](https://code.claude.com/docs/en/env-vars) · L331 |
| `CLAUDE_CODE_MCP_STARTUP_WAIT_MS` | 启动等待MCP的时间 | `0` | 提及 2.1.274；[官方](https://code.claude.com/docs/en/env-vars) · L332 |
| `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT` | MCP调用无进展超时 | `MCP_TOOL_TIMEOUT`、`0`、`timeout`、`.mcp.json` | 提及 2.1.187/2.1.203；[官方](https://code.claude.com/docs/en/env-vars) · L333 |
| `CLAUDE_CODE_MESSAGING_SOCKET` | 运行环境控制项；CLAUDE_CODE_MESSAGING_SOCKET | `env` | 提及 2.1.224；[官方](https://code.claude.com/docs/en/env-vars) · L334 |
| `CLAUDE_CODE_MESSAGING_TOKEN` | 身份认证控制项；CLAUDE_CODE_MESSAGING_TOKEN | `CLAUDE_CODE_MESSAGING_SOCKET`、`{"type":"auth","token":"<token>"}`、`env` | 提及 2.1.228；[官方](https://code.claude.com/docs/en/env-vars) · L335 |
| `CLAUDE_CODE_NATIVE_CURSOR` | 界面与终端控制项；CLAUDE_CODE_NATIVE_CURSOR | `1`、`0` | [官方](https://code.claude.com/docs/en/env-vars) · L336 |
| `CLAUDE_CODE_NEW_INIT` | 运行环境控制项；CLAUDE_CODE_NEW_INIT | `1`、`/init` | [官方](https://code.claude.com/docs/en/env-vars) · L337 |
| `CLAUDE_CODE_NONBLOCKING_STDOUT` | 运行环境控制项；CLAUDE_CODE_NONBLOCKING_STDOUT | `1` | 提及 2.1.261；[官方](https://code.claude.com/docs/en/env-vars) · L338 |
| `CLAUDE_CODE_NONSTREAMING_TIMEOUT_RETRIES` | 网络与等待控制项；CLAUDE_CODE_NONSTREAMING_TIMEOUT_RETRIES | `0` | 提及 2.1.285；[官方](https://code.claude.com/docs/en/env-vars) · L339 |
| `CLAUDE_CODE_NO_FLICKER` | 运行环境控制项；CLAUDE_CODE_NO_FLICKER | `1`、`tui`、`/tui fullscreen` | [官方](https://code.claude.com/docs/en/env-vars) · L340 |
| `CLAUDE_CODE_OAUTH_REFRESH_TOKEN` | OAuth刷新凭据 | `claude auth login`、`CLAUDE_CODE_OAUTH_SCOPES` | [官方](https://code.claude.com/docs/en/env-vars) · L341 |
| `CLAUDE_CODE_OAUTH_SCOPES` | 身份认证控制项；CLAUDE_CODE_OAUTH_SCOPES | `"user:profile user:inference user:sessions:claude_code"`、`CLAUDE_CODE_OAUTH_REFRESH_TOKEN` | [官方](https://code.claude.com/docs/en/env-vars) · L342 |
| `CLAUDE_CODE_OAUTH_TOKEN` | 预置OAuth访问令牌 | `/login`、`claude setup-token` | [官方](https://code.claude.com/docs/en/env-vars) · L343 |
| `CLAUDE_CODE_OPUS_4_6_FAST_MODE_OVERRIDE` | 运行环境控制项；CLAUDE_CODE_OPUS_4_6_FAST_MODE_OVERRIDE |  | 提及 2.1.160；[官方](https://code.claude.com/docs/en/env-vars) · L344 |
| `CLAUDE_CODE_OTEL_CONTENT_MAX_LENGTH` | 观测与诊断控制项；CLAUDE_CODE_OTEL_CONTENT_MAX_LENGTH |  | 提及 2.1.214；[官方](https://code.claude.com/docs/en/env-vars) · L345 |
| `CLAUDE_CODE_OTEL_DIAG_STDERR` | 观测与诊断控制项；CLAUDE_CODE_OTEL_DIAG_STDERR | `1`、`--debug` | 提及 2.1.179；[官方](https://code.claude.com/docs/en/env-vars) · L346 |
| `CLAUDE_CODE_OTEL_FLUSH_TIMEOUT_MS` | 网络与等待控制项；CLAUDE_CODE_OTEL_FLUSH_TIMEOUT_MS |  | [官方](https://code.claude.com/docs/en/env-vars) · L347 |
| `CLAUDE_CODE_OTEL_HEADERS_HELPER_DEBOUNCE_MS` | 观测与诊断控制项；CLAUDE_CODE_OTEL_HEADERS_HELPER_DEBOUNCE_MS |  | [官方](https://code.claude.com/docs/en/env-vars) · L348 |
| `CLAUDE_CODE_OTEL_SHUTDOWN_TIMEOUT_MS` | 网络与等待控制项；CLAUDE_CODE_OTEL_SHUTDOWN_TIMEOUT_MS |  | [官方](https://code.claude.com/docs/en/env-vars) · L349 |
| `CLAUDE_CODE_OVERLOADED_RETRY_BASE_DELAY_MS` | 网络与等待控制项；CLAUDE_CODE_OVERLOADED_RETRY_BASE_DELAY_MS | `529`、`CLAUDE_CODE_RETRY_WATCHDOG`、`1` | 提及 2.1.292；[官方](https://code.claude.com/docs/en/env-vars) · L350 |
| `CLAUDE_CODE_OVERLOADED_RETRY_MAX_DELAY_MS` | 网络与等待控制项；CLAUDE_CODE_OVERLOADED_RETRY_MAX_DELAY_MS | `529`、`CLAUDE_CODE_RETRY_WATCHDOG`、`1` | 提及 2.1.296；[官方](https://code.claude.com/docs/en/env-vars) · L351 |
| `CLAUDE_CODE_PACKAGE_MANAGER_AUTO_UPDATE` | 安装更新控制项；CLAUDE_CODE_PACKAGE_MANAGER_AUTO_UPDATE | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L352 |
| `CLAUDE_CODE_PERFORCE_MODE` | 运行环境控制项；CLAUDE_CODE_PERFORCE_MODE | `1`、`p4 edit <file>`、`p4 edit` | [官方](https://code.claude.com/docs/en/env-vars) · L353 |
| `CLAUDE_CODE_PLUGIN_CACHE_DIR` | 扩展与指令控制项；CLAUDE_CODE_PLUGIN_CACHE_DIR | `~/.claude/plugins` | [官方](https://code.claude.com/docs/en/env-vars) · L354 |
| `CLAUDE_CODE_PLUGIN_DIRS` | 扩展与指令控制项；CLAUDE_CODE_PLUGIN_DIRS | `--plugin-dir`、`:`、`;`、`~` | 提及 2.1.280；[官方](https://code.claude.com/docs/en/env-vars) · L355 |
| `CLAUDE_CODE_PLUGIN_DIR_WATCH` | 扩展与指令控制项；CLAUDE_CODE_PLUGIN_DIR_WATCH | `--plugin-dir`、`1`、`0` | 提及 2.1.287；[官方](https://code.claude.com/docs/en/env-vars) · L356 |
| `CLAUDE_CODE_PLUGIN_GIT_TIMEOUT_MS` | 网络与等待控制项；CLAUDE_CODE_PLUGIN_GIT_TIMEOUT_MS |  | [官方](https://code.claude.com/docs/en/env-vars) · L357 |
| `CLAUDE_CODE_PLUGIN_KEEP_MARKETPLACE_ON_FAILURE` | 扩展与指令控制项；CLAUDE_CODE_PLUGIN_KEEP_MARKETPLACE_ON_FAILURE | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L358 |
| `CLAUDE_CODE_PLUGIN_PREFER_HTTPS` | 扩展与指令控制项；CLAUDE_CODE_PLUGIN_PREFER_HTTPS | `1`、`owner/repo`、`/plugin marketplace add`、`update`、`github.com` | [官方](https://code.claude.com/docs/en/env-vars) · L359 |
| `CLAUDE_CODE_PLUGIN_SEED_DIR` | 扩展与指令控制项；CLAUDE_CODE_PLUGIN_SEED_DIR | `:`、`;` | [官方](https://code.claude.com/docs/en/env-vars) · L360 |
| `CLAUDE_CODE_POWERSHELL_RESPECT_EXECUTION_POLICY` | 本机执行控制项；CLAUDE_CODE_POWERSHELL_RESPECT_EXECUTION_POLICY | `1`、`-ExecutionPolicy Bypass`、`.ps1`、`MachinePolicy`、`UserPolicy` | [官方](https://code.claude.com/docs/en/env-vars) · L361 |
| `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` | 运行环境控制项；CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS | `-p`、`600000`、`0` | 提及 2.1.182；[官方](https://code.claude.com/docs/en/env-vars) · L362 |
| `CLAUDE_CODE_PROCESS_WRAPPER` | CLI启动包装器 | `/opt/corp/launcher`、`env`、`processWrapper`、`claudeProcessWrapper` | 提及 2.1.210/2.1.208；[官方](https://code.claude.com/docs/en/env-vars) · L363 |
| `CLAUDE_CODE_PROJECT_DIR_NAME` | 项目历史目录键 | `CLAUDE_CONFIG_DIR`、`projects/`、`CLAUDE_CONFIG_DIR=/srv/tenant-a CLAUDE_CODE_PROJECT_DIR_NAME=work claude`、`/srv/tenant-a/projects/work/`、`claude`、`env` | 提及 2.1.234；[官方](https://code.claude.com/docs/en/env-vars) · L364 |
| `CLAUDE_CODE_PROMPT_CACHE_TTL` | 上下文与缓存控制项；CLAUDE_CODE_PROMPT_CACHE_TTL | `5m`、`1h`、`-p`、`promptCacheTtl`、`ENABLE_PROMPT_CACHING_1H`、`FORCE_PROMPT_CACHING_5M` | 提及 2.1.242；[官方](https://code.claude.com/docs/en/env-vars) · L365 |
| `CLAUDE_CODE_PROPAGATE_TRACEPARENT` | 观测与诊断控制项；CLAUDE_CODE_PROPAGATE_TRACEPARENT | `1`、`ANTHROPIC_BASE_URL`、`traceparent`、`TRACEPARENT` | 提及 2.1.152；[官方](https://code.claude.com/docs/en/env-vars) · L366 |
| `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST` | 运行环境控制项；CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST | `CLAUDE_CODE_USE_BEDROCK`、`ANTHROPIC_BASE_URL`、`ANTHROPIC_API_KEY`、`model`、`fallbackModel`、`modelOverrides`、`ANTHROPIC_MODEL`、`ANTHROPIC_DEFAULT_*_MODEL`、`env`、`availableModels` | [官方](https://code.claude.com/docs/en/env-vars) · L367 |
| `CLAUDE_CODE_PROXY_RESOLVES_HOSTS` | 网络与等待控制项；CLAUDE_CODE_PROXY_RESOLVES_HOSTS | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L368 |
| `CLAUDE_CODE_REMOTE` | 运行环境控制项；CLAUDE_CODE_REMOTE | `true` | [官方](https://code.claude.com/docs/en/env-vars) · L369 |
| `CLAUDE_CODE_REMOTE_SESSION_ID` | 会话与恢复控制项；CLAUDE_CODE_REMOTE_SESSION_ID |  | [官方](https://code.claude.com/docs/en/env-vars) · L370 |
| `CLAUDE_CODE_RESTRICTED` | 受限模式 | `1`、`--restricted`、`env` | 提及 2.1.248；[官方](https://code.claude.com/docs/en/env-vars) · L371 |
| `CLAUDE_CODE_RESUME_INTERRUPTED_TURN` | 中断轮恢复策略 | `1`、`0` | [官方](https://code.claude.com/docs/en/env-vars) · L372 |
| `CLAUDE_CODE_RESUME_INTERRUPTED_TURN_MAX_AGE_MS` | 中断轮恢复时效 | `CLAUDE_CODE_RESUME_INTERRUPTED_TURN`、`CLAUDE_CODE_RESUME_PROMPT`、`0` | 提及 2.1.211；[官方](https://code.claude.com/docs/en/env-vars) · L373 |
| `CLAUDE_CODE_RESUME_PROMPT` | 会话与恢复控制项；CLAUDE_CODE_RESUME_PROMPT | `CLAUDE_CODE_RESUME_INTERRUPTED_TURN`、`-p`、`Continue from where you left off.` | [官方](https://code.claude.com/docs/en/env-vars) · L374 |
| `CLAUDE_CODE_RESUME_SHOWS_CUT_OFF_CALLS` | 会话与恢复控制项；CLAUDE_CODE_RESUME_SHOWS_CUT_OFF_CALLS | `1`、`CLAUDE_CODE_RESUME_INTERRUPTED_TURN` | 提及 2.1.309；[官方](https://code.claude.com/docs/en/env-vars) · L375 |
| `CLAUDE_CODE_RETRY_WATCHDOG` | 网络与等待控制项；CLAUDE_CODE_RETRY_WATCHDOG | `1`、`429`、`529`、`CLAUDE_CODE_MAX_RETRIES` | 提及 2.1.239/2.1.199/2.1.186；[官方](https://code.claude.com/docs/en/env-vars) · L376 |
| `CLAUDE_CODE_RETRY_WATCHDOG_MAX_WAIT_MS` | 网络与等待控制项；CLAUDE_CODE_RETRY_WATCHDOG_MAX_WAIT_MS | `429`、`529`、`CLAUDE_CODE_RETRY_WATCHDOG`、`1800000` | 提及 2.1.295；[官方](https://code.claude.com/docs/en/env-vars) · L377 |
| `CLAUDE_CODE_RETRY_WATCHDOG_USAGE_LIMIT_RECHECK_MS` | 网络与等待控制项；CLAUDE_CODE_RETRY_WATCHDOG_USAGE_LIMIT_RECHECK_MS | `CLAUDE_CODE_RETRY_WATCHDOG`、`60000`、`10800000`、`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | 提及 2.1.305；[官方](https://code.claude.com/docs/en/env-vars) · L378 |
| `CLAUDE_CODE_SAFE_MODE` | 安全模式 | `1`、`--safe-mode` | [官方](https://code.claude.com/docs/en/env-vars) · L379 |
| `CLAUDE_CODE_SCRIPT_CAPS` | 运行环境控制项；CLAUDE_CODE_SCRIPT_CAPS | `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`、`{"deploy.sh": 2}`、`deploy.sh`、`./scripts/deploy.sh $(evil)`、`xargs`、`find -exec` | [官方](https://code.claude.com/docs/en/env-vars) · L380 |
| `CLAUDE_CODE_SCROLL_SPEED` | 界面与终端控制项；CLAUDE_CODE_SCROLL_SPEED | `0.5`、`3`、`vim` | [官方](https://code.claude.com/docs/en/env-vars) · L381 |
| `CLAUDE_CODE_SEND_FEEDBACK` | 运行环境控制项；CLAUDE_CODE_SEND_FEEDBACK | `0`、`1`、`DISABLE_FEEDBACK_COMMAND`、`feedbackDrafts`、`off` | [官方](https://code.claude.com/docs/en/env-vars) · L382 |
| `CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS` | 网络与等待控制项；CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS | `timeout`、`/clear`、`/resume` | [官方](https://code.claude.com/docs/en/env-vars) · L383 |
| `CLAUDE_CODE_SESSION_ID` | 当前会话身份 | `session_id`、`/clear`、`--resume <session-id>`、`--continue`、`--resume` | [官方](https://code.claude.com/docs/en/env-vars) · L384 |
| `CLAUDE_CODE_SHELL` | 本机执行控制项；CLAUDE_CODE_SHELL | `bash`、`zsh`、`/opt/homebrew/bin/bash`、`fish`、`$SHELL`、`PATH` | [官方](https://code.claude.com/docs/en/env-vars) · L385 |
| `CLAUDE_CODE_SHELL_PREFIX` | 本机执行控制项；CLAUDE_CODE_SHELL_PREFIX | `/path/to/logger.sh`、`/path/to/logger.sh '<command>'`、`$1`、`exec bash -c "$1"`、`npx -y <package>` | [官方](https://code.claude.com/docs/en/env-vars) · L386 |
| `CLAUDE_CODE_SIMPLE` | 运行环境控制项；CLAUDE_CODE_SIMPLE | `1`、`--mcp-config`、`--add-dir`、`ANTHROPIC_API_KEY`、`apiKeyHelper`、`--settings`、`--bare` | [官方](https://code.claude.com/docs/en/env-vars) · L387 |
| `CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT` | 运行环境控制项；CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT | `1`、`0`、`false`、`no`、`off` | [官方](https://code.claude.com/docs/en/env-vars) · L388 |
| `CLAUDE_CODE_SKIP_ANTHROPIC_AWS_AUTH` | 供应商接入控制项；CLAUDE_CODE_SKIP_ANTHROPIC_AWS_AUTH |  | [官方](https://code.claude.com/docs/en/env-vars) · L389 |
| `CLAUDE_CODE_SKIP_AWS_CRED_CACHE` | 供应商接入控制项；CLAUDE_CODE_SKIP_AWS_CRED_CACHE | `1` | 提及 2.1.207；[官方](https://code.claude.com/docs/en/env-vars) · L390 |
| `CLAUDE_CODE_SKIP_BEDROCK_AUTH` | 供应商接入控制项；CLAUDE_CODE_SKIP_BEDROCK_AUTH |  | [官方](https://code.claude.com/docs/en/env-vars) · L391 |
| `CLAUDE_CODE_SKIP_FAST_MODE_NETWORK_ERRORS` | 运行环境控制项；CLAUDE_CODE_SKIP_FAST_MODE_NETWORK_ERRORS | `1`、`api.anthropic.com` | [官方](https://code.claude.com/docs/en/env-vars) · L392 |
| `CLAUDE_CODE_SKIP_FAST_MODE_ORG_CHECK` | 运行环境控制项；CLAUDE_CODE_SKIP_FAST_MODE_ORG_CHECK | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L393 |
| `CLAUDE_CODE_SKIP_FOUNDRY_AUTH` | 供应商接入控制项；CLAUDE_CODE_SKIP_FOUNDRY_AUTH | `Authorization`、`ANTHROPIC_CUSTOM_HEADERS`、`ANTHROPIC_FOUNDRY_API_KEY`、`ANTHROPIC_FOUNDRY_AUTH_TOKEN` | 提及 2.1.203；[官方](https://code.claude.com/docs/en/env-vars) · L394 |
| `CLAUDE_CODE_SKIP_MANTLE_AUTH` | 供应商接入控制项；CLAUDE_CODE_SKIP_MANTLE_AUTH |  | [官方](https://code.claude.com/docs/en/env-vars) · L395 |
| `CLAUDE_CODE_SKIP_MODEL_ACCESS_MEMORY` | 模型与推理控制项；CLAUDE_CODE_SKIP_MODEL_ACCESS_MEMORY | `1` | 提及 2.1.285；[官方](https://code.claude.com/docs/en/env-vars) · L396 |
| `CLAUDE_CODE_SKIP_PROMPT_HISTORY` | 提示历史写入策略 | `1`、`--resume`、`--continue` | [官方](https://code.claude.com/docs/en/env-vars) · L397 |
| `CLAUDE_CODE_SKIP_VERTEX_AUTH` | 供应商接入控制项；CLAUDE_CODE_SKIP_VERTEX_AUTH |  | [官方](https://code.claude.com/docs/en/env-vars) · L398 |
| `CLAUDE_CODE_STARTUP_FAILURE_RESULTS` | 启动拒绝结果输出 | `1`、`--output-format stream-json` | 提及 2.1.274；[官方](https://code.claude.com/docs/en/env-vars) · L399 |
| `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` | 运行环境控制项；CLAUDE_CODE_STOP_HOOK_BLOCK_CAP | `0` | [官方](https://code.claude.com/docs/en/env-vars) · L400 |
| `CLAUDE_CODE_SUBAGENT_MODEL` | 模型与推理控制项；CLAUDE_CODE_SUBAGENT_MODEL | `haiku`、`model`、`inherit`、`CLAUDE_CODE_SUBAGENT_MODEL_FORCE` | 提及 2.1.251；[官方](https://code.claude.com/docs/en/env-vars) · L401 |
| `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` | 模型与推理控制项；CLAUDE_CODE_SUBAGENT_MODEL_FORCE | `1` | 提及 2.1.257；[官方](https://code.claude.com/docs/en/env-vars) · L402 |
| `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` | 上下文与缓存控制项；CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL | `5m`、`1h`、`subagentPromptCacheTtl`、`ENABLE_PROMPT_CACHING_1H`、`FORCE_PROMPT_CACHING_5M` | 提及 2.1.242；[官方](https://code.claude.com/docs/en/env-vars) · L403 |
| `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` | 子进程环境清理 | `1`、`claude-code-action`、`allowed_non_write_users` | [官方](https://code.claude.com/docs/en/env-vars) · L404 |
| `CLAUDE_CODE_SYNC_PLUGIN_INSTALL` | 扩展与指令控制项；CLAUDE_CODE_SYNC_PLUGIN_INSTALL | `1`、`-p`、`CLAUDE_CODE_SYNC_PLUGIN_INSTALL_TIMEOUT_MS` | [官方](https://code.claude.com/docs/en/env-vars) · L405 |
| `CLAUDE_CODE_SYNC_PLUGIN_INSTALL_TIMEOUT_MS` | 网络与等待控制项；CLAUDE_CODE_SYNC_PLUGIN_INSTALL_TIMEOUT_MS |  | [官方](https://code.claude.com/docs/en/env-vars) · L406 |
| `CLAUDE_CODE_SYNC_SKILLS` | 扩展与指令控制项；CLAUDE_CODE_SYNC_SKILLS | `1`、`-p`、`CLAUDE_CODE_SYNC_SKILLS_WAIT_TIMEOUT_MS` | [官方](https://code.claude.com/docs/en/env-vars) · L407 |
| `CLAUDE_CODE_SYNC_SKILLS_INSTALL_TIMEOUT_MS` | 网络与等待控制项；CLAUDE_CODE_SYNC_SKILLS_INSTALL_TIMEOUT_MS |  | [官方](https://code.claude.com/docs/en/env-vars) · L408 |
| `CLAUDE_CODE_SYNC_SKILLS_WAIT_TIMEOUT_MS` | 网络与等待控制项；CLAUDE_CODE_SYNC_SKILLS_WAIT_TIMEOUT_MS | `CLAUDE_CODE_SYNC_SKILLS` | [官方](https://code.claude.com/docs/en/env-vars) · L409 |
| `CLAUDE_CODE_SYNTAX_HIGHLIGHT` | 界面与终端控制项；CLAUDE_CODE_SYNTAX_HIGHLIGHT | `false`、`syntaxHighlightingDisabled` | [官方](https://code.claude.com/docs/en/env-vars) · L410 |
| `CLAUDE_CODE_TASK_LIST_ID` | Agent与任务控制项；CLAUDE_CODE_TASK_LIST_ID |  | [官方](https://code.claude.com/docs/en/env-vars) · L411 |
| `CLAUDE_CODE_TMPDIR` | 运行环境控制项；CLAUDE_CODE_TMPDIR | `/claude-{uid}/`、`/claude/`、`/tmp`、`os.tmpdir()`、`$TMPDIR`、`%TEMP%` | [官方](https://code.claude.com/docs/en/env-vars) · L412 |
| `CLAUDE_CODE_TMUX_TRUECOLOR` | 运行环境控制项；CLAUDE_CODE_TMUX_TRUECOLOR | `1`、`0`、`false`、`$TMUX`、`set -ga terminal-overrides ',*:Tc'`、`~/.tmux.conf` | [官方](https://code.claude.com/docs/en/env-vars) · L413 |
| `CLAUDE_CODE_TOOL_MEMORY_CGROUP_EXCLUDE` | 运行环境控制项；CLAUDE_CODE_TOOL_MEMORY_CGROUP_EXCLUDE | `mcp`、`lsp`、`none`、`all-new` | 提及 2.1.246；[官方](https://code.claude.com/docs/en/env-vars) · L414 |
| `CLAUDE_CODE_TOOL_MEMORY_LIMIT` | 运行环境控制项；CLAUDE_CODE_TOOL_MEMORY_LIMIT | `4G`、`K`、`M`、`G`、`T`、`0`、`off`、`claude` | 提及 2.1.246/2.1.233；[官方](https://code.claude.com/docs/en/env-vars) · L415 |
| `CLAUDE_CODE_TRANSCRIPT_LOCAL_GC` | 会话与恢复控制项；CLAUDE_CODE_TRANSCRIPT_LOCAL_GC | `1`、`-p`、`env` | 提及 2.1.296/2.1.287；[官方](https://code.claude.com/docs/en/env-vars) · L416 |
| `CLAUDE_CODE_USER_DIALOG_TIMEOUT_MS` | 网络与等待控制项；CLAUDE_CODE_USER_DIALOG_TIMEOUT_MS | `AskUserQuestion`、`dialogExpiry`、`0` | 提及 2.1.236；[官方](https://code.claude.com/docs/en/env-vars) · L417 |
| `CLAUDE_CODE_USE_ANTHROPIC_AWS` | 供应商接入控制项；CLAUDE_CODE_USE_ANTHROPIC_AWS |  | [官方](https://code.claude.com/docs/en/env-vars) · L418 |
| `CLAUDE_CODE_USE_BEDROCK` | 供应商接入控制项；CLAUDE_CODE_USE_BEDROCK |  | [官方](https://code.claude.com/docs/en/env-vars) · L419 |
| `CLAUDE_CODE_USE_FOUNDRY` | 供应商接入控制项；CLAUDE_CODE_USE_FOUNDRY |  | [官方](https://code.claude.com/docs/en/env-vars) · L420 |
| `CLAUDE_CODE_USE_MANTLE` | 供应商接入控制项；CLAUDE_CODE_USE_MANTLE |  | [官方](https://code.claude.com/docs/en/env-vars) · L421 |
| `CLAUDE_CODE_USE_POWERSHELL_TOOL` | 本机执行控制项；CLAUDE_CODE_USE_POWERSHELL_TOOL | `0`、`1`、`pwsh`、`PATH` | [官方](https://code.claude.com/docs/en/env-vars) · L422 |
| `CLAUDE_CODE_USE_VERTEX` | 供应商接入控制项；CLAUDE_CODE_USE_VERTEX |  | [官方](https://code.claude.com/docs/en/env-vars) · L423 |
| `CLAUDE_CODE_WARN_DISK_FREE_GIB` | 运行环境控制项；CLAUDE_CODE_WARN_DISK_FREE_GIB | `10`、`0`、`env` | 提及 2.1.304；[官方](https://code.claude.com/docs/en/env-vars) · L424 |
| `CLAUDE_CODE_WARN_MEMORY_FREE_GIB` | 运行环境控制项；CLAUDE_CODE_WARN_MEMORY_FREE_GIB | `4`、`0`、`env` | 提及 2.1.304；[官方](https://code.claude.com/docs/en/env-vars) · L425 |
| `CLAUDE_CODE_WEBFETCH_CACHE_TTL_MS` | 运行环境控制项；CLAUDE_CODE_WEBFETCH_CACHE_TTL_MS | `900000`、`0`、`env`、`claude` | 提及 2.1.233；[官方](https://code.claude.com/docs/en/env-vars) · L426 |
| `CLAUDE_CODE_WEBFETCH_DEADLINE_MS` | 运行环境控制项；CLAUDE_CODE_WEBFETCH_DEADLINE_MS | `300000`、`0` | 提及 2.1.268；[官方](https://code.claude.com/docs/en/env-vars) · L427 |
| `CLAUDE_CODE_WEB_SEARCH_REFILLS_PER_HOUR` | 运行环境控制项；CLAUDE_CODE_WEB_SEARCH_REFILLS_PER_HOUR | `100`、`0` | 提及 2.1.290；[官方](https://code.claude.com/docs/en/env-vars) · L428 |
| `CLAUDE_CODE_WORKER_CHECKIN_SCHEDULE` | 运行环境控制项；CLAUDE_CODE_WORKER_CHECKIN_SCHEDULE | `CLAUDE_AUTO_BACKGROUND_TASKS`、`1`、`86400`、`600`、`600,1800,3600` | 提及 2.1.283；[官方](https://code.claude.com/docs/en/env-vars) · L429 |
| `CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS` | Agent与任务控制项；CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS | `1`、`256`、`agent()` | 提及 2.1.269；[官方](https://code.claude.com/docs/en/env-vars) · L430 |
| `CLAUDE_CODE_WORKFLOW_PREFIX_STAGGER_MS` | Agent与任务控制项；CLAUDE_CODE_WORKFLOW_PREFIX_STAGGER_MS | `5000`、`0`、`DISABLE_PROMPT_CACHING` | 提及 2.1.229；[官方](https://code.claude.com/docs/en/env-vars) · L431 |
| `CLAUDE_CODE_YOU_SHOULD_KNOW_DEBUG` | 观测与诊断控制项；CLAUDE_CODE_YOU_SHOULD_KNOW_DEBUG | `1` | 提及 2.1.287；[官方](https://code.claude.com/docs/en/env-vars) · L432 |
| `CLAUDE_CONFIG_DIR` | 原生配置/历史根目录 | `~/.claude`、`alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work claude'` | [官方](https://code.claude.com/docs/en/env-vars) · L433 |
| `CLAUDE_EFFORT` | 模型与推理控制项；CLAUDE_EFFORT | `low`、`medium`、`high`、`xhigh`、`max`、`effort.level` | [官方](https://code.claude.com/docs/en/env-vars) · L434 |
| `CLAUDE_ENABLE_BYTE_WATCHDOG` | 网络与等待控制项；CLAUDE_ENABLE_BYTE_WATCHDOG | `1`、`0`、`ANTHROPIC_BASE_URL`、`ANTHROPIC_AWS_BASE_URL` | 提及 2.1.222；[官方](https://code.claude.com/docs/en/env-vars) · L435 |
| `CLAUDE_ENABLE_BYTE_WATCHDOG_BEDROCK` | 供应商接入控制项；CLAUDE_ENABLE_BYTE_WATCHDOG_BEDROCK | `1`、`vnd.amazon.eventstream`、`CLAUDE_STREAM_IDLE_TIMEOUT_MS` | [官方](https://code.claude.com/docs/en/env-vars) · L436 |
| `CLAUDE_ENABLE_STREAM_WATCHDOG` | 网络与等待控制项；CLAUDE_ENABLE_STREAM_WATCHDOG | `0`、`1`、`CLAUDE_STREAM_IDLE_TIMEOUT_MS` | 提及 2.1.196；[官方](https://code.claude.com/docs/en/env-vars) · L437 |
| `CLAUDE_ENV_FILE` | 运行环境控制项；CLAUDE_ENV_FILE |  | 提及 2.1.296；[官方](https://code.claude.com/docs/en/env-vars) · L438 |
| `CLAUDE_JOB_DIR` | 运行环境控制项；CLAUDE_JOB_DIR | `~/.claude/jobs/<id>`、`$CLAUDE_JOB_DIR/tmp`、`Write`、`Edit` | [官方](https://code.claude.com/docs/en/env-vars) · L439 |
| `CLAUDE_PID` | 运行环境控制项；CLAUDE_PID | `pkill` | 提及 2.1.214；[官方](https://code.claude.com/docs/en/env-vars) · L440 |
| `CLAUDE_REMOTE_CONTROL_SESSION_NAME_PREFIX` | 会话与恢复控制项；CLAUDE_REMOTE_CONTROL_SESSION_NAME_PREFIX | `myhost-graceful-unicorn`、`--remote-control-session-name-prefix` | [官方](https://code.claude.com/docs/en/env-vars) · L441 |
| `CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS` | 首个响应字节等待 |  | 提及 2.1.242；[官方](https://code.claude.com/docs/en/env-vars) · L442 |
| `CLAUDE_STREAM_IDLE_TIMEOUT_MS` | 流事件空闲等待 | `300000`、`CLAUDE_BYTE_STREAM_IDLE_TIMEOUT_MS` | [官方](https://code.claude.com/docs/en/env-vars) · L443 |
| `CLAUDE_SUBAGENT_BG_SHELL_MAX_MS` | Agent与任务控制项；CLAUDE_SUBAGENT_BG_SHELL_MAX_MS |  | 提及 2.1.260；[官方](https://code.claude.com/docs/en/env-vars) · L444 |
| `DEBUG` | 观测与诊断控制项；DEBUG | `1`、`--debug`、`~/.claude/debug/<session-id>.txt`、`CLAUDE_CODE_DEBUG_LOGS_DIR`、`true`、`yes`、`on`、`DEBUG=express:*` | [官方](https://code.claude.com/docs/en/env-vars) · L445 |
| `DISABLE_AUTOUPDATER` | 关闭自动更新 | `1`、`claude update`、`DISABLE_UPDATES` | [官方](https://code.claude.com/docs/en/env-vars) · L446 |
| `DISABLE_AUTO_COMPACT` | 上下文与缓存控制项；DISABLE_AUTO_COMPACT | `1`、`/compact`、`autoCompactEnabled` | [官方](https://code.claude.com/docs/en/env-vars) · L447 |
| `DISABLE_COMPACT` | 上下文与缓存控制项；DISABLE_COMPACT | `1`、`/compact` | [官方](https://code.claude.com/docs/en/env-vars) · L448 |
| `DISABLE_COST_WARNINGS` | 运行环境控制项；DISABLE_COST_WARNINGS | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L449 |
| `DISABLE_DOCTOR_COMMAND` | 扩展与指令控制项；DISABLE_DOCTOR_COMMAND | `1`、`/doctor`、`/checkup`、`claude doctor` | 提及 2.1.205；[官方](https://code.claude.com/docs/en/env-vars) · L450 |
| `DISABLE_ERROR_REPORTING` | 运行环境控制项；DISABLE_ERROR_REPORTING | `1`、`0`、`false` | [官方](https://code.claude.com/docs/en/env-vars) · L451 |
| `DISABLE_EXTRA_USAGE_COMMAND` | 扩展与指令控制项；DISABLE_EXTRA_USAGE_COMMAND | `1`、`/usage-credits` | [官方](https://code.claude.com/docs/en/env-vars) · L452 |
| `DISABLE_FEEDBACK_COMMAND` | 扩展与指令控制项；DISABLE_FEEDBACK_COMMAND | `1`、`/feedback`、`/bug`、`/share`、`DISABLE_BUG_COMMAND` | 提及 2.1.212；[官方](https://code.claude.com/docs/en/env-vars) · L453 |
| `DISABLE_GROWTHBOOK` | 运行环境控制项；DISABLE_GROWTHBOOK | `1`、`true`、`0`、`false`、`DISABLE_TELEMETRY` | [官方](https://code.claude.com/docs/en/env-vars) · L454 |
| `DISABLE_INSTALLATION_CHECKS` | 安装更新控制项；DISABLE_INSTALLATION_CHECKS | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L455 |
| `DISABLE_INSTALL_GITHUB_APP_COMMAND` | 扩展与指令控制项；DISABLE_INSTALL_GITHUB_APP_COMMAND | `1`、`/install-github-app` | [官方](https://code.claude.com/docs/en/env-vars) · L456 |
| `DISABLE_INTERLEAVED_THINKING` | 模型与推理控制项；DISABLE_INTERLEAVED_THINKING | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L457 |
| `DISABLE_LOGIN_COMMAND` | 观测与诊断控制项；DISABLE_LOGIN_COMMAND | `1`、`/login`、`apiKeyHelper` | [官方](https://code.claude.com/docs/en/env-vars) · L458 |
| `DISABLE_LOGOUT_COMMAND` | 观测与诊断控制项；DISABLE_LOGOUT_COMMAND | `1`、`/logout` | [官方](https://code.claude.com/docs/en/env-vars) · L459 |
| `DISABLE_PROMPT_CACHING` | 上下文与缓存控制项；DISABLE_PROMPT_CACHING | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L460 |
| `DISABLE_PROMPT_CACHING_FABLE` | 上下文与缓存控制项；DISABLE_PROMPT_CACHING_FABLE | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L461 |
| `DISABLE_PROMPT_CACHING_HAIKU` | 上下文与缓存控制项；DISABLE_PROMPT_CACHING_HAIKU | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L462 |
| `DISABLE_PROMPT_CACHING_OPUS` | 上下文与缓存控制项；DISABLE_PROMPT_CACHING_OPUS | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L463 |
| `DISABLE_PROMPT_CACHING_SONNET` | 上下文与缓存控制项；DISABLE_PROMPT_CACHING_SONNET | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L464 |
| `DISABLE_TELEMETRY` | 关闭遥测 | `1`、`0`、`false` | [官方](https://code.claude.com/docs/en/env-vars) · L465 |
| `DISABLE_UPDATES` | 安装更新控制项；DISABLE_UPDATES | `1`、`claude update`、`claude install`、`DISABLE_AUTOUPDATER` | [官方](https://code.claude.com/docs/en/env-vars) · L466 |
| `DISABLE_UPGRADE_COMMAND` | 扩展与指令控制项；DISABLE_UPGRADE_COMMAND | `1`、`/upgrade` | [官方](https://code.claude.com/docs/en/env-vars) · L467 |
| `DO_NOT_TRACK` | 观测与诊断控制项；DO_NOT_TRACK | `1`、`DISABLE_TELEMETRY`、`0` | [官方](https://code.claude.com/docs/en/env-vars) · L468 |
| `ENABLE_BETA_TRACING_DETAILED` | 观测与诊断控制项；ENABLE_BETA_TRACING_DETAILED | `1`、`BETA_TRACING_ENDPOINT`、`claude_code.hook` | [官方](https://code.claude.com/docs/en/env-vars) · L469 |
| `ENABLE_CLAUDEAI_MCP_SERVERS` | MCP与工具发现控制项；ENABLE_CLAUDEAI_MCP_SERVERS | `false`、`disableClaudeAiConnectors` | [官方](https://code.claude.com/docs/en/env-vars) · L470 |
| `ENABLE_PROMPT_CACHING_1H` | 上下文与缓存控制项；ENABLE_PROMPT_CACHING_1H | `1`、`CLAUDE_CODE_PROMPT_CACHE_TTL`、`CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` | [官方](https://code.claude.com/docs/en/env-vars) · L471 |
| `ENABLE_PROMPT_CACHING_1H_BEDROCK` | 供应商接入控制项；ENABLE_PROMPT_CACHING_1H_BEDROCK | `ENABLE_PROMPT_CACHING_1H` | [官方](https://code.claude.com/docs/en/env-vars) · L472 |
| `ENABLE_TOOL_SEARCH` | 工具搜索启用/阈值 | `true`、`auto`、`auto:N`、`auto:5`、`false` | [官方](https://code.claude.com/docs/en/env-vars) · L473 |
| `FORCE_AUTOUPDATE_PLUGINS` | 扩展与指令控制项；FORCE_AUTOUPDATE_PLUGINS | `1`、`DISABLE_AUTOUPDATER` | [官方](https://code.claude.com/docs/en/env-vars) · L474 |
| `FORCE_HYPERLINK` | 运行环境控制项；FORCE_HYPERLINK | `1`、`0`、`false`、`no`、`off` | 提及 2.1.314；[官方](https://code.claude.com/docs/en/env-vars) · L475 |
| `FORCE_PROMPT_CACHING_5M` | 上下文与缓存控制项；FORCE_PROMPT_CACHING_5M | `1`、`CLAUDE_CODE_PROMPT_CACHE_TTL`、`CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL`、`ENABLE_PROMPT_CACHING_1H`、`promptCacheTtl`、`subagentPromptCacheTtl` | [官方](https://code.claude.com/docs/en/env-vars) · L476 |
| `HTTP_PROXY` | HTTP代理 |  | [官方](https://code.claude.com/docs/en/env-vars) · L477 |
| `HTTPS_PROXY` | HTTPS代理 |  | [官方](https://code.claude.com/docs/en/env-vars) · L478 |
| `IS_DEMO` | 运行环境控制项；IS_DEMO | `1`、`/status`、`0`、`false` | [官方](https://code.claude.com/docs/en/env-vars) · L479 |
| `MAX_MCP_OUTPUT_TOKENS` | MCP与工具发现控制项；MAX_MCP_OUTPUT_TOKENS | `anthropic/maxResultSizeChars` | [官方](https://code.claude.com/docs/en/env-vars) · L480 |
| `MAX_STRUCTURED_OUTPUT_RETRIES` | 网络与等待控制项；MAX_STRUCTURED_OUTPUT_RETRIES | `--json-schema`、`-p` | [官方](https://code.claude.com/docs/en/env-vars) · L481 |
| `MAX_THINKING_TOKENS` | 身份认证控制项；MAX_THINKING_TOKENS | `CLAUDE_CODE_MAX_OUTPUT_TOKENS`、`0`、`thinking`、`high`、`CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING` | [官方](https://code.claude.com/docs/en/env-vars) · L482 |
| `MCP_CLIENT_SECRET` | MCP与工具发现控制项；MCP_CLIENT_SECRET | `--client-secret` | [官方](https://code.claude.com/docs/en/env-vars) · L483 |
| `MCP_CONNECTION_NONBLOCKING` | MCP后台连接 | `0`、`alwaysLoad: true`、`-p`、`--input-format stream-json`、`--mcp-config` | [官方](https://code.claude.com/docs/en/env-vars) · L484 |
| `MCP_CONNECT_TIMEOUT_MS` | MCP连接超时 | `MCP_CONNECTION_NONBLOCKING=0`、`alwaysLoad: true`、`MCP_TIMEOUT` | [官方](https://code.claude.com/docs/en/env-vars) · L485 |
| `MCP_DISCOVERY_CACHE` | MCP与工具发现控制项；MCP_DISCOVERY_CACHE | `cached`、`1`、`0` | 提及 2.1.238/2.1.221；[官方](https://code.claude.com/docs/en/env-vars) · L486 |
| `MCP_DISCOVERY_CACHE_MAX_STALE_S` | MCP与工具发现控制项；MCP_DISCOVERY_CACHE_MAX_STALE_S |  | 提及 2.1.238；[官方](https://code.claude.com/docs/en/env-vars) · L487 |
| `MCP_DISCOVERY_CACHE_STRIKES` | MCP与工具发现控制项；MCP_DISCOVERY_CACHE_STRIKES | `MCP_DISCOVERY_CACHE_TTL_S` | 提及 2.1.238；[官方](https://code.claude.com/docs/en/env-vars) · L488 |
| `MCP_DISCOVERY_CACHE_TTL_S` | MCP与工具发现控制项；MCP_DISCOVERY_CACHE_TTL_S | `MCP_DISCOVERY_CACHE_MAX_STALE_S` | 提及 2.1.238；[官方](https://code.claude.com/docs/en/env-vars) · L489 |
| `MCP_OAUTH_CALLBACK_PORT` | MCP与工具发现控制项；MCP_OAUTH_CALLBACK_PORT | `--callback-port` | [官方](https://code.claude.com/docs/en/env-vars) · L490 |
| `MCP_PROTOCOL_NEGOTIATION` | MCP与工具发现控制项；MCP_PROTOCOL_NEGOTIATION | `legacy`、`auto` | 提及 2.1.221；[官方](https://code.claude.com/docs/en/env-vars) · L491 |
| `MCP_REMOTE_SERVER_CONNECTION_BATCH_SIZE` | MCP与工具发现控制项；MCP_REMOTE_SERVER_CONNECTION_BATCH_SIZE |  | [官方](https://code.claude.com/docs/en/env-vars) · L492 |
| `MCP_SDK_GENERATION` | MCP与工具发现控制项；MCP_SDK_GENERATION | `v1`、`v2`、`Issuer mismatch in authorization response` | 提及 2.1.221/2.1.218；[官方](https://code.claude.com/docs/en/env-vars) · L493 |
| `MCP_SERVER_CONNECTION_BATCH_SIZE` | MCP与工具发现控制项；MCP_SERVER_CONNECTION_BATCH_SIZE |  | [官方](https://code.claude.com/docs/en/env-vars) · L494 |
| `MCP_TIMEOUT` | MCP启动超时 |  | [官方](https://code.claude.com/docs/en/env-vars) · L495 |
| `MCP_TOOL_TIMEOUT` | MCP调用超时 | `timeout`、`.mcp.json`、`CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT` | 提及 2.1.203；[官方](https://code.claude.com/docs/en/env-vars) · L496 |
| `NO_PROXY` | 绕过代理的目标 |  | [官方](https://code.claude.com/docs/en/env-vars) · L497 |
| `OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT` | 观测与诊断控制项；OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT | `CLAUDE_CODE_OTEL_CONTENT_MAX_LENGTH`、`OTEL_LOGRECORD_ATTRIBUTE_VALUE_LENGTH_LIMIT`、`OTEL_SPAN_ATTRIBUTE_VALUE_LENGTH_LIMIT` | 提及 2.1.214；[官方](https://code.claude.com/docs/en/env-vars) · L498 |
| `OTEL_LOG_ASSISTANT_RESPONSES` | 观测与诊断控制项；OTEL_LOG_ASSISTANT_RESPONSES | `1`、`assistant_response`、`OTEL_LOG_USER_PROMPTS`、`0` | 提及 2.1.193；[官方](https://code.claude.com/docs/en/env-vars) · L499 |
| `OTEL_LOG_MANAGED_SETTINGS` | 观测与诊断控制项；OTEL_LOG_MANAGED_SETTINGS | `1`、`managed_settings_resolved` | 提及 2.1.274；[官方](https://code.claude.com/docs/en/env-vars) · L500 |
| `OTEL_LOG_RAW_API_BODIES` | 观测与诊断控制项；OTEL_LOG_RAW_API_BODIES | `api_request_body`、`api_response_body`、`1`、`file:<dir>`、`body_ref`、`CLAUDE_CODE_OTEL_CONTENT_MAX_LENGTH` | [官方](https://code.claude.com/docs/en/env-vars) · L501 |
| `OTEL_LOG_TOOL_CONTENT` | 观测与诊断控制项；OTEL_LOG_TOOL_CONTENT | `1`、`tool.output` | [官方](https://code.claude.com/docs/en/env-vars) · L502 |
| `OTEL_LOG_TOOL_DETAILS` | 观测与诊断控制项；OTEL_LOG_TOOL_DETAILS | `1`、`category`、`api_refusal` | [官方](https://code.claude.com/docs/en/env-vars) · L503 |
| `OTEL_LOG_USER_PROMPTS` | 观测与诊断控制项；OTEL_LOG_USER_PROMPTS | `1` | [官方](https://code.claude.com/docs/en/env-vars) · L504 |
| `OTEL_METRICS_INCLUDE_ACCOUNT_UUID` | 观测与诊断控制项；OTEL_METRICS_INCLUDE_ACCOUNT_UUID | `false` | [官方](https://code.claude.com/docs/en/env-vars) · L505 |
| `OTEL_METRICS_INCLUDE_ENTRYPOINT` | 观测与诊断控制项；OTEL_METRICS_INCLUDE_ENTRYPOINT | `true` | 提及 2.1.152；[官方](https://code.claude.com/docs/en/env-vars) · L506 |
| `OTEL_METRICS_INCLUDE_REPOSITORY` | 观测与诊断控制项；OTEL_METRICS_INCLUDE_REPOSITORY | `true`、`vcs.*` | 提及 2.1.269；[官方](https://code.claude.com/docs/en/env-vars) · L507 |
| `OTEL_METRICS_INCLUDE_RESOURCE_ATTRIBUTES` | 观测与诊断控制项；OTEL_METRICS_INCLUDE_RESOURCE_ATTRIBUTES | `OTEL_RESOURCE_ATTRIBUTES`、`false` | 提及 2.1.161；[官方](https://code.claude.com/docs/en/env-vars) · L508 |
| `OTEL_METRICS_INCLUDE_SESSION_ID` | 观测与诊断控制项；OTEL_METRICS_INCLUDE_SESSION_ID | `false` | [官方](https://code.claude.com/docs/en/env-vars) · L509 |
| `OTEL_METRICS_INCLUDE_VERSION` | 观测与诊断控制项；OTEL_METRICS_INCLUDE_VERSION | `true` | [官方](https://code.claude.com/docs/en/env-vars) · L510 |
| `SLASH_COMMAND_TOOL_CHAR_BUDGET` | 扩展与指令控制项；SLASH_COMMAND_TOOL_CHAR_BUDGET |  | [官方](https://code.claude.com/docs/en/env-vars) · L511 |
| `TASK_MAX_OUTPUT_LENGTH` | Agent与任务控制项；TASK_MAX_OUTPUT_LENGTH | `TaskOutput`、`Read` | 提及 2.1.277；[官方](https://code.claude.com/docs/en/env-vars) · L512 |
| `USE_BUILTIN_RIPGREP` | 本机执行控制项；USE_BUILTIN_RIPGREP | `0`、`rg` | [官方](https://code.claude.com/docs/en/env-vars) · L513 |
| `VERTEX_REGION_CLAUDE_3_5_HAIKU` | 供应商接入控制项；VERTEX_REGION_CLAUDE_3_5_HAIKU |  | [官方](https://code.claude.com/docs/en/env-vars) · L514 |
| `VERTEX_REGION_CLAUDE_3_5_SONNET` | 供应商接入控制项；VERTEX_REGION_CLAUDE_3_5_SONNET |  | [官方](https://code.claude.com/docs/en/env-vars) · L515 |
| `VERTEX_REGION_CLAUDE_3_7_SONNET` | 供应商接入控制项；VERTEX_REGION_CLAUDE_3_7_SONNET |  | [官方](https://code.claude.com/docs/en/env-vars) · L516 |
| `VERTEX_REGION_CLAUDE_4_0_OPUS` | 供应商接入控制项；VERTEX_REGION_CLAUDE_4_0_OPUS |  | [官方](https://code.claude.com/docs/en/env-vars) · L517 |
| `VERTEX_REGION_CLAUDE_4_0_SONNET` | 供应商接入控制项；VERTEX_REGION_CLAUDE_4_0_SONNET |  | [官方](https://code.claude.com/docs/en/env-vars) · L518 |
| `VERTEX_REGION_CLAUDE_4_1_OPUS` | 供应商接入控制项；VERTEX_REGION_CLAUDE_4_1_OPUS |  | [官方](https://code.claude.com/docs/en/env-vars) · L519 |
| `VERTEX_REGION_CLAUDE_4_5_OPUS` | 供应商接入控制项；VERTEX_REGION_CLAUDE_4_5_OPUS |  | [官方](https://code.claude.com/docs/en/env-vars) · L520 |
| `VERTEX_REGION_CLAUDE_4_5_SONNET` | 供应商接入控制项；VERTEX_REGION_CLAUDE_4_5_SONNET |  | [官方](https://code.claude.com/docs/en/env-vars) · L521 |
| `VERTEX_REGION_CLAUDE_4_6_OPUS` | 供应商接入控制项；VERTEX_REGION_CLAUDE_4_6_OPUS |  | [官方](https://code.claude.com/docs/en/env-vars) · L522 |
| `VERTEX_REGION_CLAUDE_4_6_SONNET` | 供应商接入控制项；VERTEX_REGION_CLAUDE_4_6_SONNET |  | [官方](https://code.claude.com/docs/en/env-vars) · L523 |
| `VERTEX_REGION_CLAUDE_4_7_OPUS` | 供应商接入控制项；VERTEX_REGION_CLAUDE_4_7_OPUS |  | [官方](https://code.claude.com/docs/en/env-vars) · L524 |
| `VERTEX_REGION_CLAUDE_4_8_OPUS` | 供应商接入控制项；VERTEX_REGION_CLAUDE_4_8_OPUS |  | [官方](https://code.claude.com/docs/en/env-vars) · L525 |
| `VERTEX_REGION_CLAUDE_5_5_OPUS` | 供应商接入控制项；VERTEX_REGION_CLAUDE_5_5_OPUS |  | 提及 2.1.280；[官方](https://code.claude.com/docs/en/env-vars) · L526 |
| `VERTEX_REGION_CLAUDE_5_5_SONNET` | 供应商接入控制项；VERTEX_REGION_CLAUDE_5_5_SONNET |  | 提及 2.1.284；[官方](https://code.claude.com/docs/en/env-vars) · L527 |
| `VERTEX_REGION_CLAUDE_5_OPUS` | 供应商接入控制项；VERTEX_REGION_CLAUDE_5_OPUS |  | 提及 2.1.219；[官方](https://code.claude.com/docs/en/env-vars) · L528 |
| `VERTEX_REGION_CLAUDE_5_SONNET` | 供应商接入控制项；VERTEX_REGION_CLAUDE_5_SONNET |  | 提及 2.1.197；[官方](https://code.claude.com/docs/en/env-vars) · L529 |
| `VERTEX_REGION_CLAUDE_FABLE_5` | 供应商接入控制项；VERTEX_REGION_CLAUDE_FABLE_5 |  | 提及 2.1.170；[官方](https://code.claude.com/docs/en/env-vars) · L530 |
| `VERTEX_REGION_CLAUDE_FABLE_5_1` | 供应商接入控制项；VERTEX_REGION_CLAUDE_FABLE_5_1 |  | 提及 2.1.257；[官方](https://code.claude.com/docs/en/env-vars) · L531 |
| `VERTEX_REGION_CLAUDE_HAIKU_4_5` | 供应商接入控制项；VERTEX_REGION_CLAUDE_HAIKU_4_5 |  | [官方](https://code.claude.com/docs/en/env-vars) · L532 |
| `VERTEX_REGION_CLAUDE_HAIKU_5_5` | 供应商接入控制项；VERTEX_REGION_CLAUDE_HAIKU_5_5 |  | 提及 2.1.293；[官方](https://code.claude.com/docs/en/env-vars) · L533 |

环境变量中既有配置输入，也有CLI向子进程注入的上下文。不要给只读身份变量赋值来伪造会话；不要把所有变量带入模型进程。MCP连接超时、工具执行超时、字节空闲超时、API总超时的计时边界不同，调大其中一个并不能修复另一层的断线。

## 原生工具全集

| 名称 | 用途 | 官方权限列 | 官方定位 |
|---|---|---|---|
| `Agent` | 启动子Agent | No | [官方](https://code.claude.com/docs/en/tools-reference) · L21 |
| `Artifact` | 发布会话产物 | Yes | [官方](https://code.claude.com/docs/en/tools-reference) · L22 |
| `AskUserQuestion` | 向用户提出结构化问题 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L23 |
| `Bash` | 执行Shell命令 | Yes | [官方](https://code.claude.com/docs/en/tools-reference) · L24 |
| `CronCreate` | 创建会话内定时任务 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L25 |
| `CronDelete` | 删除会话内定时任务 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L26 |
| `CronList` | 列举会话内定时任务 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L27 |
| `Edit` | 精确编辑文件 | Yes | [官方](https://code.claude.com/docs/en/tools-reference) · L28 |
| `EndConversation` | 结束当前对话 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L29 |
| `EnterPlanMode` | 进入计划模式 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L30 |
| `EnterWorktree` | 进入隔离工作树 | Yes | [官方](https://code.claude.com/docs/en/tools-reference) · L31 |
| `ExitPlanMode` | 申请退出计划模式 | Yes | [官方](https://code.claude.com/docs/en/tools-reference) · L32 |
| `ExitWorktree` | 离开工作树 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L33 |
| `Glob` | 按路径模式查找文件 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L34 |
| `Grep` | 检索文件内容 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L35 |
| `ListAgents` | 列举可联系Agent | No | [官方](https://code.claude.com/docs/en/tools-reference) · L36 |
| `ListMcpResourcesTool` | 列举MCP资源 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L37 |
| `LSP` | 语言服务代码分析 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L38 |
| `Monitor` | 订阅命令或WebSocket事件 | Yes | [官方](https://code.claude.com/docs/en/tools-reference) · L39 |
| `NotebookEdit` | 修改Notebook单元 | Yes | [官方](https://code.claude.com/docs/en/tools-reference) · L40 |
| `PowerShell` | 执行PowerShell命令 | Yes | [官方](https://code.claude.com/docs/en/tools-reference) · L41 |
| `PushNotification` | 发送通知 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L42 |
| `Read` | 读取文件/多媒体 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L43 |
| `ReadMcpResourceTool` | 读取MCP资源 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L44 |
| `RemoteTrigger` | 触发远程任务 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L45 |
| `ReportFindings` | 提交结构化发现 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L46 |
| `ScheduleWakeup` | 安排会话唤醒 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L47 |
| `SendFeedback` | 提交反馈 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L48 |
| `SendMessage` | 向Agent发送消息 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L49 |
| `SendUserFile` | 向用户交付文件 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L50 |
| `ShareOnboardingGuide` | 展示上手指南 | Yes | [官方](https://code.claude.com/docs/en/tools-reference) · L51 |
| `Skill` | 调用技能 | Yes | [官方](https://code.claude.com/docs/en/tools-reference) · L52 |
| `SubagentHandback` | 子Agent交还执行 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L53 |
| `TaskCreate` | 新建任务 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L54 |
| `TaskGet` | 读取任务 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L55 |
| `TaskList` | 列举任务 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L56 |
| `TaskOutput` | 获取后台任务输出 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L57 |
| `TaskStop` | 停止任务 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L58 |
| `TaskUpdate` | 更新任务状态 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L59 |
| `TodoWrite` | 维护待办清单 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L60 |
| `ToolSearch` | 搜索并加载工具 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L61 |
| `WaitForMcpServers` | 等待MCP就绪 | No | [官方](https://code.claude.com/docs/en/tools-reference) · L62 |
| `WebFetch` | 获取网页 | Yes | [官方](https://code.claude.com/docs/en/tools-reference) · L63 |
| `WebSearch` | 搜索网页 | Yes | [官方](https://code.claude.com/docs/en/tools-reference) · L64 |
| `Workflow` | 运行工作流 | Yes | [官方](https://code.claude.com/docs/en/tools-reference) · L65 |
| `Write` | 写入文件 | Yes | [官方](https://code.claude.com/docs/en/tools-reference) · L66 |

此表是官方工具目录的快照。实际会话提供的工具受平台、模型、账号、权限模式、功能开关和插件影响；列表中的“无需普通权限提示”不代表绕过环境或组织边界。具体参数字段见后文Hook/工具输入限定表及 SDK 工具类型。

## Hook 事件全集

| 事件 | 发生时点 | 官方定位 |
|---|---|---|
| `SessionStart` | 会话启动/恢复 | [官方](https://code.claude.com/docs/en/hooks) · L33 |
| `Setup` | 初始化或维护 | [官方](https://code.claude.com/docs/en/hooks) · L34 |
| `UserPromptSubmit` | 提交用户输入 | [官方](https://code.claude.com/docs/en/hooks) · L35 |
| `UserPromptExpansion` | 命令展开成提示 | [官方](https://code.claude.com/docs/en/hooks) · L36 |
| `PreToolUse` | 工具执行前 | [官方](https://code.claude.com/docs/en/hooks) · L37 |
| `PermissionRequest` | 工具授权请求 | [官方](https://code.claude.com/docs/en/hooks) · L38 |
| `PermissionDenied` | 工具被策略拒绝 | [官方](https://code.claude.com/docs/en/hooks) · L39 |
| `PostToolUse` | 工具成功后 | [官方](https://code.claude.com/docs/en/hooks) · L40 |
| `PostToolUseFailure` | 工具失败后 | [官方](https://code.claude.com/docs/en/hooks) · L41 |
| `PostToolBatch` | 并行工具批结束 | [官方](https://code.claude.com/docs/en/hooks) · L42 |
| `Notification` | 通知 | [官方](https://code.claude.com/docs/en/hooks) · L43 |
| `MessageDisplay` | 助手消息展示 | [官方](https://code.claude.com/docs/en/hooks) · L44 |
| `SubagentStart` | 子Agent启动 | [官方](https://code.claude.com/docs/en/hooks) · L45 |
| `SubagentStop` | 子Agent结束 | [官方](https://code.claude.com/docs/en/hooks) · L46 |
| `TaskCreated` | 创建任务 | [官方](https://code.claude.com/docs/en/hooks) · L47 |
| `TaskCompleted` | 完成任务 | [官方](https://code.claude.com/docs/en/hooks) · L48 |
| `Stop` | 当前响应结束 | [官方](https://code.claude.com/docs/en/hooks) · L49 |
| `StopFailure` | API错误终止 | [官方](https://code.claude.com/docs/en/hooks) · L50 |
| `TeammateIdle` | 团队成员空闲 | [官方](https://code.claude.com/docs/en/hooks) · L51 |
| `InstructionsLoaded` | 加载指令 | [官方](https://code.claude.com/docs/en/hooks) · L52 |
| `ConfigChange` | 配置变更 | [官方](https://code.claude.com/docs/en/hooks) · L53 |
| `CwdChanged` | 工作目录变更 | [官方](https://code.claude.com/docs/en/hooks) · L54 |
| `DirectoryAdded` | 加入工作目录 | [官方](https://code.claude.com/docs/en/hooks) · L55 |
| `FileChanged` | 观察文件变更 | [官方](https://code.claude.com/docs/en/hooks) · L56 |
| `WorktreeCreate` | 创建工作树 | [官方](https://code.claude.com/docs/en/hooks) · L57 |
| `WorktreeRemove` | 移除工作树 | [官方](https://code.claude.com/docs/en/hooks) · L58 |
| `PreCompact` | 压缩前 | [官方](https://code.claude.com/docs/en/hooks) · L59 |
| `PostCompact` | 压缩后 | [官方](https://code.claude.com/docs/en/hooks) · L60 |
| `PreModelSwitch` | 切换模型前 | [官方](https://code.claude.com/docs/en/hooks) · L61 |
| `PostModelSwitch` | 切换模型后 | [官方](https://code.claude.com/docs/en/hooks) · L62 |
| `Elicitation` | MCP询问用户 | [官方](https://code.claude.com/docs/en/hooks) · L63 |
| `ElicitationResult` | MCP询问结果 | [官方](https://code.claude.com/docs/en/hooks) · L64 |
| `SessionEnd` | 会话结束 | [官方](https://code.claude.com/docs/en/hooks) · L65 |

Hook入口支持命令、HTTP、MCP工具、提示和Agent等处理器，Mods的JavaScript函数Hook另有进程内契约。命令Hook从stdin接收JSON；返回码与JSON决策共同解释，不可把所有事件的exit 2都当同一种阻止方式。只在对应事件允许的返回字段中给出决策，不能用PostToolUse的返回值倒推工具未执行。具体事件的input/output字段按其对象作用域分别列举。

## MCP、技能、子Agent与插件接入

MCP连接配置、工具权限和工具结果是三层接口。stdio启动本地子进程；HTTP/SSE连接服务端；OAuth和动态头提供认证。工具名称、资源URI、提示与后台任务各自有协议身份；请求超时或SSH断线后先核实原任务，不换幂等键重复执行。MCP注册、登录与诊断命令见CLI档案；SDK管理在Query方法目录。

技能和子Agent由Markdown前置字段定义；插件通过manifest装载它们以及Hook、MCP、LSP、Monitor和Mods。目录、相对路径、默认扫描和显式替换规则不同；不能把技能目录当可执行程序，也不能把plugin自身的userConfig值当作组织授权。

## MCP传输对象成员

| 限定成员 | 用途 | 官方定位 |
|---|---|---|
| `stdio.type` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `stdio.command` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `stdio.args` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `stdio.env` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `stdio.timeout` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `stdio.alwaysLoad` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `http.type` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `http.url` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `http.headers` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `http.headersHelper` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `http.timeout` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `http.alwaysLoad` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `http.oauth` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `sse.type` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `sse.url` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `sse.headers` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `sse.headersHelper` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `sse.timeout` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `sse.alwaysLoad` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `sse.oauth` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `ws.type` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `ws.url` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `ws.headers` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `ws.headersHelper` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `ws.timeout` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `ws.alwaysLoad` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `oauth.clientId` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `oauth.callbackPort` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `oauth.authServerMetadataUrl` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |
| `oauth.scopes` | MCP连接配置 | [官方](https://code.claude.com/docs/en/mcp) · L— |

## MCP消息与工具元数据

| 协议标识 | 用途/支持边界 | 官方定位 |
|---|---|---|
| `roots/list` | 读取当前获准目录根 | [官方](https://code.claude.com/docs/en/mcp) · L119 |
| `notifications/roots/list_changed` | 目录根集合变更通知 | [官方](https://code.claude.com/docs/en/mcp) · L119 |
| `tasks/get` | 查询异步任务状态与结果 | [官方](https://code.claude.com/docs/en/mcp) · L620 |
| `tasks/update` | 提交异步任务询问的答复 | [官方](https://code.claude.com/docs/en/mcp) · L651 |
| `tasks/cancel` | 取消异步任务；退出时不保证发送 | [官方](https://code.claude.com/docs/en/mcp) · L655 |
| `tasks/result` | 官方明确未使用，不接入为Claude支持接口 | [官方](https://code.claude.com/docs/en/mcp) · L656 |
| `tasks/list` | 官方明确未使用，不接入为Claude支持接口 | [官方](https://code.claude.com/docs/en/mcp) · L656 |
| `notifications/tasks` | 官方明确未使用，不接入为Claude支持接口 | [官方](https://code.claude.com/docs/en/mcp) · L656 |
| `elicitation/create` | MCP向用户询问信息 | [官方](https://code.claude.com/docs/en/mcp) · L652 |
| `anthropic/maxResultSizeChars` | 工具结果长度标记 | [官方](https://code.claude.com/docs/en/mcp) · L1518 |
| `anthropic/requiresUserInteraction` | 工具需要用户交互的标记 | [官方](https://code.claude.com/docs/en/mcp) · L1614 |
| `anthropic/alwaysLoad` | 工具提前加载标记 | [官方](https://code.claude.com/docs/en/mcp) · L1771 |
| `notifications/claude/channel` | 向会话推送通道事件 | [官方](https://code.claude.com/docs/en/channels-reference) · L46 |
| `notifications/claude/channel/permission_request` | 通道收到远程权限请求 | [官方](https://code.claude.com/docs/en/channels-reference) · L459 |
| `notifications/claude/channel/permission` | 通道回传权限决定 | [官方](https://code.claude.com/docs/en/channels-reference) · L459 |

## Mods 进程内 API 成员

| 限定名称 | 接口类别 | 官方定位 |
|---|---|---|
| `$.plugin.name` | 插件身份属性 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L214 |
| `$.plugin.root` | 插件身份属性 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L214 |
| `$.ui.resolve` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L215 |
| `$.ui.invalidate` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L215 |
| `$.ui.open` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L215 |
| `$.ui.close` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L215 |
| `$.ui.panes` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L215 |
| `$.ui.focus` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L215 |
| `$.ui.scroll` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L215 |
| `$.ui.toast` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L215 |
| `$.ui.notify` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L215 |
| `$.ui.status` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L215 |
| `$.ui.log` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L215 |
| `$.ui.notice` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L215 |
| `$.ui.ask` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L215 |
| `$.ui.copy` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L215 |
| `$.ui.selection` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L215 |
| `$.ui.blit` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L215 |
| `$.command.register` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L216 |
| `$.command.run` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L216 |
| `$.command.list` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L216 |
| `$.tool.register` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L217 |
| `$.tool.call` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L217 |
| `$.tool.check` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L217 |
| `$.tool.list` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L217 |
| `$.agent.register` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L218 |
| `$.agent.spawn` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L218 |
| `$.agent.list` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L218 |
| `$.model.complete` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L219 |
| `$.model.fork` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L219 |
| `$.model.classify` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L219 |
| `$.prompt.submit` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L220 |
| `$.prompt.read` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L220 |
| `$.prompt.fill` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L220 |
| `$.prompt.suggest` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L220 |
| `$.prompt.compose` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L220 |
| `$.turn.abort` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L221 |
| `$.session.messages` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L222 |
| `$.session.cwd` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L222 |
| `$.session.root` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L222 |
| `$.session.model` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L222 |
| `$.session.turns` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L222 |
| `$.session.id` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L222 |
| `$.session.repo` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L222 |
| `$.session.surfaces` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L222 |
| `$.session.usage` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L222 |
| `$.session.version` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L222 |
| `$.session.compact` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L222 |
| `$.session.send` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L222 |
| `$.session.append` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L222 |
| `$.session.authorize` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L222 |
| `$.config.list` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L223 |
| `$.config.set` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L223 |
| `$.settings.read` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L224 |
| `$.env.get` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L225 |
| `$.env.set` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L225 |
| `$.fs.read` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L226 |
| `$.fs.write` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L226 |
| `$.fs.list` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L226 |
| `$.fs.exists` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L226 |
| `$.fs.stat` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L226 |
| `$.fs.ancestors` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L226 |
| `$.store.get` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L227 |
| `$.store.set` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L227 |
| `$.store.delete` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L227 |
| `$.store.keys` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L227 |
| `$.state.get` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L228 |
| `$.state.set` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L228 |
| `claude-code::atom` | claude-code模块导入的状态辅助函数；不是$.state方法 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L228 |
| `claude-code::read` | claude-code模块导入的状态辅助函数；不是$.state方法 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L228 |
| `claude-code::update` | claude-code模块导入的状态辅助函数；不是$.state方法 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L228 |
| `claude-code::derive` | claude-code模块导入的状态辅助函数；不是$.state方法 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L228 |
| `claude-code::memberOf` | claude-code模块导入的状态辅助函数；不是$.state方法 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L228 |
| `$.clock.now` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L229 |
| `$.clock.sleep` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L229 |
| `$.clock.after` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L229 |
| `$.clock.every` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L229 |
| `$.http.fetch` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L230 |
| `$.process.run` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L231 |
| `$.process.spawn` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L231 |
| `$.mcp.call` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L232 |
| `$.mcp.connect` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L232 |
| `$.audio.play` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L233 |
| `$.audio.speak` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L233 |
| `$.telemetry.log` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L234 |
| `$.telemetry.mark` | 进程内扩展接口 | [官方](https://code.claude.com/docs/en/plugins/mods/reference) · L234 |

Mods的`$`对象属于官方插件执行环境；不能假设Node.js进程或Crossnode自身可直接取得。`$.model.*`可能调用模型，`$.process.*`执行程序，`$.http.fetch`访问网络，`$.session.send`发送消息，均具有实际副作用。UI render site和element由surface决定；不同客户端能力不可互相替代。

## 限定对象、事件载荷和扩展配置字段

以下按官方页面与对象层次组织；相同名字在不同事件或配置对象中保留各自条目。关联代码值帮助检索枚举/参数名称，不应当作完整默认值或自由可组合的选项。示例表和权限匹配矩阵没有伪装成新的API，其入口集中在末尾来源导航。

### All settings > Model and responses > modelPicker > Fields for modelPicker

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `options` | 配置或协议成员 | array | `model`、`label`、`description`、`behavesAs` | [官方](https://code.claude.com/docs/en/settings-reference#fields-for-modelpicker) · L592 |
| `replaceBuiltInOptions` | 配置或协议成员 | boolean | `false`、`true` | [官方](https://code.claude.com/docs/en/settings-reference#fields-for-modelpicker) · L593 |

### All settings > Model and responses > modelPricing > Fields for modelPricing

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `multiplier` | 配置或协议成员 | number | `overrides` | [官方](https://code.claude.com/docs/en/settings-reference#fields-for-modelpricing) · L643 |
| `overrides` | 配置或协议成员 | 结构见字段条目 | `input`、`output`、`cacheRead`、`cacheWrite` | [官方](https://code.claude.com/docs/en/settings-reference#fields-for-modelpricing) · L644 |

### All settings > Sandbox settings > sandbox.credentials.files > Mask fields for files

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `extract` | 配置或协议成员 | string | `decode` | [官方](https://code.claude.com/docs/en/settings-reference#mask-fields-for-files) · L1821 |
| `onExtractNoMatch` | 配置或协议成员 | "warn", "deny", or "error"; default "warn" | `"warn"`、`"deny"`、`"error"`、`extract`、`decode`、`warn`、`deny`、`error`、`sandbox.filesystem.allowRead` | [官方](https://code.claude.com/docs/en/settings-reference#mask-fields-for-files) · L1822 |
| `decode` | 配置或协议成员 | the string "jwt" | `"jwt"`、`extract`、`onExtractNoMatch` | [官方](https://code.claude.com/docs/en/settings-reference#mask-fields-for-files) · L1823 |
| `maskClaims` | 配置或协议成员 | array | `decode`、`onExtractNoMatch` | [官方](https://code.claude.com/docs/en/settings-reference#mask-fields-for-files) · L1824 |
| `maskDuplicates` | 配置或协议成员 | boolean | `false`、`extract`、`decode` | [官方](https://code.claude.com/docs/en/settings-reference#mask-fields-for-files) · L1825 |
| `injectHosts` | 配置或协议成员 | array | `sandbox.network.allowedDomains` | [官方](https://code.claude.com/docs/en/settings-reference#mask-fields-for-files) · L1826 |

### All settings > Sandbox settings > sandbox.credentials.envVars > Mask fields for environment variables

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `extract` | 配置或协议成员 | string | `DATABASE_URL` | [官方](https://code.claude.com/docs/en/settings-reference#mask-fields-for-environment-variables) · L1882 |
| `onExtractNoMatch` | 配置或协议成员 | 结构见字段条目 | `"warn"`、`"deny"`、`"error"`、`decode`、`extract`、`warn`、`deny`、`error` | [官方](https://code.claude.com/docs/en/settings-reference#mask-fields-for-environment-variables) · L1883 |
| `decode` | 配置或协议成员 | the string "jwt" | `"jwt"` | [官方](https://code.claude.com/docs/en/settings-reference#mask-fields-for-environment-variables) · L1884 |
| `maskClaims` | 配置或协议成员 | array | `decode` | [官方](https://code.claude.com/docs/en/settings-reference#mask-fields-for-environment-variables) · L1885 |
| `injectHosts` | 配置或协议成员 | array | `sandbox.network.allowedDomains`、`"::1"`、`injectHosts` | [官方](https://code.claude.com/docs/en/settings-reference#mask-fields-for-environment-variables) · L1886 |

### All settings > Interface and terminal > spinnerTipsOverride

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `id` | 配置或协议成员 | Yes | `.`、`_`、`-` | [官方](https://code.claude.com/docs/en/settings-reference#spinnertipsoverride) · L3023 |
| `text` | 配置或协议成员 | Yes |  | [官方](https://code.claude.com/docs/en/settings-reference#spinnertipsoverride) · L3024 |
| `cooldownSessions` | 配置或协议成员 | No | `0`、`1000` | [官方](https://code.claude.com/docs/en/settings-reference#spinnertipsoverride) · L3025 |
| `priority` | 配置或协议成员 | No | `-10`、`10`、`0` | [官方](https://code.claude.com/docs/en/settings-reference#spinnertipsoverride) · L3026 |

### Hooks reference > Configuration > Matcher patterns

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `"*", ""` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L279 |
| `_, -, ,, \&#124;` | 配置或协议成员 |  | `\&#124;`、`,`、`Bash`、`PreToolUse`、`PermissionRequest`、`Edit\&#124;Write`、`Edit, Write`、`code-reviewer` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L280 |
| `Contains any other character` | 配置或协议成员 |  | `^Notebook`、`Notebook`、`mcp__memory__.*`、`memory` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L281 |
| `PreToolUse, PostToolUse, PostToolUseFailure, PermissionRequest, PermissionDenied` | 进程内事件 |  | `Bash`、`Edit\&#124;Write`、`mcp__.*` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L293 |
| `SessionStart` | 进程内事件 |  | `startup`、`resume`、`clear`、`compact`、`fork` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L294 |
| `Setup` | 进程内事件 |  | `init`、`maintenance` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L295 |
| `SessionEnd` | 进程内事件 |  | `clear`、`resume`、`logout`、`prompt_input_exit`、`other` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L296 |
| `Notification` | 进程内事件 |  | `permission_prompt`、`idle_prompt`、`auth_success`、`auth_storage_failure`、`elicitation_dialog`、`elicitation_url_dialog`、`elicitation_complete`、`elicitation_response`、`agent_needs_input`、`agent_completed` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L297 |
| `SubagentStart` | 进程内事件 |  | `general-purpose`、`Explore`、`Plan`、`^my-plugin:reviewer$` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L298 |
| `PreCompact, PostCompact` | 进程内事件 |  | `manual`、`auto` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L299 |
| `PreModelSwitch, PostModelSwitch` | 进程内事件 |  | `claude-opus-5`、`claude-opus-4-6\&#124;claude-opus-5`、`.*opus.*` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L300 |
| `SubagentStop` | 进程内事件 |  | `SubagentStart` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L301 |
| `ConfigChange` | 进程内事件 |  | `user_settings`、`project_settings`、`local_settings`、`policy_settings`、`skills` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L302 |
| `CwdChanged` | 进程内事件 |  |  | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L303 |
| `DirectoryAdded` | 进程内事件 |  | `slash_command`、`register_repo_root` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L304 |
| `FileChanged` | 进程内事件 |  | `.envrc\&#124;.env` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L305 |
| `StopFailure` | 进程内事件 |  | `rate_limit`、`overloaded`、`authentication_failed`、`oauth_org_not_allowed`、`account_on_hold`、`billing_error`、`invalid_request`、`model_not_found`、`server_error`、`max_output_tokens` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L306 |
| `InstructionsLoaded` | 进程内事件 |  | `session_start`、`nested_traversal`、`path_glob_match`、`include`、`compact` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L307 |
| `UserPromptExpansion` | 进程内事件 |  |  | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L308 |
| `Elicitation` | 进程内事件 |  |  | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L309 |
| `ElicitationResult` | 进程内事件 |  | `Elicitation` | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L310 |
| `UserPromptSubmit, PostToolBatch, Stop, TeammateIdle, TaskCreated, TaskCompleted, WorktreeCreate, WorktreeRemove, MessageDisplay` | 进程内事件 |  |  | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L311 |

### Hooks reference > Configuration > Hook handler fields > Common fields

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `type` | 配置或协议成员 | yes | `"command"`、`"http"`、`"mcp_tool"`、`"prompt"`、`"agent"` | [官方](https://code.claude.com/docs/en/hooks#common-fields) · L421 |
| `if` | 配置或协议成员 | no | `"Bash(git *)"`、`"Edit(*.ts)"`、`$()`、`PreToolUse`、`PostToolUse`、`PostToolUseFailure`、`PermissionRequest`、`PermissionDenied`、`if` | [官方](https://code.claude.com/docs/en/hooks#common-fields) · L422 |
| `timeout` | 配置或协议成员 | no | `async: true`、`command`、`http`、`mcp_tool`、`prompt`、`agent`、`UserPromptSubmit`、`PreModelSwitch`、`PostModelSwitch`、`MessageDisplay` | [官方](https://code.claude.com/docs/en/hooks#common-fields) · L423 |
| `statusMessage` | 配置或协议成员 | no |  | [官方](https://code.claude.com/docs/en/hooks#common-fields) · L424 |
| `once` | 配置或协议成员 | no | `true` | [官方](https://code.claude.com/docs/en/hooks#common-fields) · L425 |

### Hooks reference > Configuration > Hook handler fields > Command hook fields

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `command` | 配置或协议成员 | yes | `args` | [官方](https://code.claude.com/docs/en/hooks#command-hook-fields) · L451 |
| `args` | 配置或协议成员 | no | `command`、`args` | [官方](https://code.claude.com/docs/en/hooks#command-hook-fields) · L452 |
| `async` | 配置或协议成员 | no | `true` | [官方](https://code.claude.com/docs/en/hooks#command-hook-fields) · L453 |
| `asyncRewake` | 配置或协议成员 | no | `true` | [官方](https://code.claude.com/docs/en/hooks#command-hook-fields) · L454 |
| `shell` | 配置或协议成员 | no | `"bash"`、`"powershell"`、`CLAUDE_CODE_USE_POWERSHELL_TOOL`、`args` | [官方](https://code.claude.com/docs/en/hooks#command-hook-fields) · L455 |
| `onFailure` | 配置或协议成员 | no | `"continue"`、`"block"` | [官方](https://code.claude.com/docs/en/hooks#command-hook-fields) · L456 |

### Hooks reference > Configuration > Hook handler fields > HTTP hook fields

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `url` | 配置或协议成员 | yes |  | [官方](https://code.claude.com/docs/en/hooks#http-hook-fields) · L505 |
| `headers` | 配置或协议成员 | no | `$VAR_NAME`、`${VAR_NAME}`、`allowedEnvVars` | [官方](https://code.claude.com/docs/en/hooks#http-hook-fields) · L506 |
| `allowedEnvVars` | 配置或协议成员 | no |  | [官方](https://code.claude.com/docs/en/hooks#http-hook-fields) · L507 |
| `onFailure` | 配置或协议成员 | no | `"continue"`、`"block"` | [官方](https://code.claude.com/docs/en/hooks#http-hook-fields) · L508 |

### Hooks reference > Configuration > Hook handler fields > MCP tool hook fields

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `server` | 配置或协议成员 | yes | `plugin:<plugin-name>:<server-name>`、`plugin:my-plugin:db` | [官方](https://code.claude.com/docs/en/hooks#mcp-tool-hook-fields) · L545 |
| `tool` | 配置或协议成员 | yes |  | [官方](https://code.claude.com/docs/en/hooks#mcp-tool-hook-fields) · L546 |
| `input` | 配置或协议成员 | no | `${path}`、`"${tool_input.file_path}"` | [官方](https://code.claude.com/docs/en/hooks#mcp-tool-hook-fields) · L547 |

### Hooks reference > Configuration > Hook handler fields > Prompt and agent hook fields

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `prompt` | 配置或协议成员 | yes | `$ARGUMENTS`、`\$1.00`、`$1.00` | [官方](https://code.claude.com/docs/en/hooks#prompt-and-agent-hook-fields) · L591 |
| `model` | 配置或协议成员 | no |  | [官方](https://code.claude.com/docs/en/hooks#prompt-and-agent-hook-fields) · L592 |

### Hooks reference > Hook input and output > Common input fields

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L741 |
| `prompt_id` | 事件输入字段 |  | `prompt.id` | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L742 |
| `transcript_path` | 事件输入字段 |  | `last_assistant_message` | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L743 |
| `cwd` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L744 |
| `scratchpad_dir` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L745 |
| `permission_mode` | 事件输入字段 |  | `"default"`、`"plan"`、`"acceptEdits"`、`"auto"`、`"dontAsk"`、`"bypassPermissions"`、`"manual"` | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L746 |
| `effort` | 事件输入字段 |  | `level`、`ultrathink`、`"low"`、`"medium"`、`"high"`、`"xhigh"`、`"max"`、`PreToolUse`、`PostToolUse`、`Stop` | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L747 |
| `hook_event_name` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L748 |
| `agent_id` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L754 |
| `agent_type` | 事件输入字段 |  | `"Explore"`、`"security-reviewer"`、`--agent` | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L755 |

### Hooks reference > Hook input and output > JSON output

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `continue` | 事件返回/决策字段 |  | `true`、`false` | [官方](https://code.claude.com/docs/en/hooks#json-output) · L1076 |
| `stopReason` | 事件返回/决策字段 |  | `continue`、`false` | [官方](https://code.claude.com/docs/en/hooks#json-output) · L1077 |
| `suppressOutput` | 事件返回/决策字段 |  | `false` | [官方](https://code.claude.com/docs/en/hooks#json-output) · L1078 |
| `systemMessage` | 事件返回/决策字段 |  | `--output-format stream-json`、`SDKInformationalMessage` | [官方](https://code.claude.com/docs/en/hooks#json-output) · L1079 |
| `terminalSequence` | 事件返回/决策字段 |  | `0`、`1`、`2`、`9`、`99`、`777`、`/dev/tty` | [官方](https://code.claude.com/docs/en/hooks#json-output) · L1080 |

### Hooks reference > Hook input and output > JSON output > Decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `UserPromptSubmit, UserPromptExpansion, PostToolUse, PostToolUseFailure, PostToolBatch, Stop, SubagentStop, ConfigChange, PreCompact` | 事件返回/决策字段 |  | `decision`、`decision: "block"`、`reason`、`hookSpecificOutput.additionalContext` | [官方](https://code.claude.com/docs/en/hooks#decision-control) · L1170 |
| `TeammateIdle, TaskCompleted` | 事件返回/决策字段 |  | `continue: false`、`{"continue": false, "stopReason": "..."}`、`Stop`、`TaskUpdate` | [官方](https://code.claude.com/docs/en/hooks#decision-control) · L1171 |
| `TaskCreated` | 事件返回/决策字段 |  | `decision`、`decision: "block"`、`continue: false` | [官方](https://code.claude.com/docs/en/hooks#decision-control) · L1172 |
| `PreToolUse` | 事件返回/决策字段 |  | `hookSpecificOutput`、`permissionDecision`、`permissionDecisionReason` | [官方](https://code.claude.com/docs/en/hooks#decision-control) · L1173 |
| `PreModelSwitch` | 事件返回/决策字段 |  | `hookSpecificOutput`、`decision`、`permissionDecision`、`permissionDecisionReason`、`decision: "block"` | [官方](https://code.claude.com/docs/en/hooks#decision-control) · L1174 |
| `PermissionRequest` | 事件返回/决策字段 |  | `hookSpecificOutput`、`decision.behavior` | [官方](https://code.claude.com/docs/en/hooks#decision-control) · L1175 |
| `PermissionDenied` | 事件返回/决策字段 |  | `hookSpecificOutput`、`retry: true` | [官方](https://code.claude.com/docs/en/hooks#decision-control) · L1176 |
| `WorktreeCreate` | 事件返回/决策字段 |  | `hookSpecificOutput.worktreePath` | [官方](https://code.claude.com/docs/en/hooks#decision-control) · L1177 |
| `WorktreeRemove` | 事件返回/决策字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#decision-control) · L1178 |
| `Elicitation, ElicitationResult` | 事件返回/决策字段 |  | `hookSpecificOutput`、`decision`、`action`、`content`、`decision: "block"` | [官方](https://code.claude.com/docs/en/hooks#decision-control) · L1179 |
| `MessageDisplay` | 事件返回/决策字段 |  | `hookSpecificOutput`、`displayContent` | [官方](https://code.claude.com/docs/en/hooks#decision-control) · L1180 |
| `SessionStart, SubagentStart, PostModelSwitch` | 事件返回/决策字段 |  | `hookSpecificOutput.additionalContext`、`initialUserMessage`、`watchPaths`、`sessionTitle`、`reloadSkills` | [官方](https://code.claude.com/docs/en/hooks#decision-control) · L1181 |
| `Setup, Notification, SessionEnd, PostCompact, InstructionsLoaded, StopFailure, CwdChanged, DirectoryAdded, FileChanged` | 事件返回/决策字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#decision-control) · L1182 |

### Hooks reference > Hook events > SessionStart

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `startup` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart) · L1254 |
| `resume` | 配置或协议成员 |  | `--resume`、`--continue`、`/resume` | [官方](https://code.claude.com/docs/en/hooks#sessionstart) · L1255 |
| `clear` | 配置或协议成员 |  | `/clear` | [官方](https://code.claude.com/docs/en/hooks#sessionstart) · L1256 |
| `compact` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart) · L1257 |
| `fork` | 配置或协议成员 |  | `--fork-session`、`--resume`、`--continue`、`/fork`、`/branch` | [官方](https://code.claude.com/docs/en/hooks#sessionstart) · L1258 |

### Hooks reference > Hook events > SessionStart > SessionStart input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `source` | 事件输入字段 |  | `"startup"`、`"resume"`、`"clear"`、`/clear`、`"compact"`、`"fork"` | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1274 |
| `model` | 事件输入字段 |  | `/clear` | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1275 |
| `agent_type` | 事件输入字段 |  | `claude --agent <name>` | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1276 |
| `session_title` | 事件输入字段 |  | `--name`、`/rename`、`sessionTitle`、`renameSession()` | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1277 |
| `seconds_since_last_response` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1285 |
| `context_tokens` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1286 |
| `prompt_cache_likely_expired` | 事件输入字段 |  | `true` | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1287 |
| `estimated_cache_write_usd` | 事件输入字段 |  | `context_tokens` | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1288 |

### Hooks reference > Hook events > SessionStart > SessionStart decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `additionalContext` | 事件返回/决策字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-decision-control) · L1313 |
| `initialUserMessage` | 事件返回/决策字段 |  | `-p` | [官方](https://code.claude.com/docs/en/hooks#sessionstart-decision-control) · L1314 |
| `sessionTitle` | 事件返回/决策字段 |  | `/rename`、`source`、`"startup"`、`"resume"`、`"fork"` | [官方](https://code.claude.com/docs/en/hooks#sessionstart-decision-control) · L1315 |
| `watchPaths` | 事件返回/决策字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-decision-control) · L1316 |
| `reloadSkills` | 事件返回/决策字段 |  | `true` | [官方](https://code.claude.com/docs/en/hooks#sessionstart-decision-control) · L1317 |

### Hooks reference > Hook events > Setup

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `init` | 配置或协议成员 |  | `claude --init-only`、`claude -p --init` | [官方](https://code.claude.com/docs/en/hooks#setup) · L1412 |
| `maintenance` | 配置或协议成员 |  | `claude -p --maintenance` | [官方](https://code.claude.com/docs/en/hooks#setup) · L1413 |

### Hooks reference > Hook events > InstructionsLoaded > InstructionsLoaded input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `file_path` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#instructionsloaded-input) · L1457 |
| `memory_type` | 事件输入字段 |  | `"User"`、`"Project"`、`"Local"`、`"Managed"` | [官方](https://code.claude.com/docs/en/hooks#instructionsloaded-input) · L1458 |
| `load_reason` | 事件输入字段 |  | `"session_start"`、`"nested_traversal"`、`"path_glob_match"`、`"include"`、`"compact"` | [官方](https://code.claude.com/docs/en/hooks#instructionsloaded-input) · L1459 |
| `globs` | 事件输入字段 |  | `paths:`、`path_glob_match` | [官方](https://code.claude.com/docs/en/hooks#instructionsloaded-input) · L1460 |
| `trigger_file_path` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#instructionsloaded-input) · L1461 |
| `parent_file_path` | 事件输入字段 |  | `include` | [官方](https://code.claude.com/docs/en/hooks#instructionsloaded-input) · L1462 |

### Hooks reference > Hook events > UserPromptSubmit > UserPromptSubmit decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `decision` | 事件返回/决策字段 |  | `"block"` | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-decision-control) · L1538 |
| `reason` | 事件返回/决策字段 |  | `decision`、`"block"` | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-decision-control) · L1539 |
| `additionalContext` | 事件返回/决策字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-decision-control) · L1540 |
| `sessionTitle` | 事件返回/决策字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-decision-control) · L1541 |
| `suppressOriginalPrompt` | 事件返回/决策字段 |  | `true` | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-decision-control) · L1542 |

### Hooks reference > Hook events > UserPromptExpansion > UserPromptExpansion decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `decision` | 事件返回/决策字段 |  | `"block"` | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-decision-control) · L1598 |
| `reason` | 事件返回/决策字段 |  | `decision`、`"block"` | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-decision-control) · L1599 |
| `additionalContext` | 事件返回/决策字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-decision-control) · L1600 |

### Hooks reference > Hook events > MessageDisplay > MessageDisplay input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `turn_id` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#messagedisplay-input) · L1639 |
| `message_id` | 事件输入字段 |  | `msg_…` | [官方](https://code.claude.com/docs/en/hooks#messagedisplay-input) · L1640 |
| `index` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#messagedisplay-input) · L1641 |
| `final` | 事件输入字段 |  | `true` | [官方](https://code.claude.com/docs/en/hooks#messagedisplay-input) · L1642 |
| `delta` | 事件输入字段 |  | `final`、`claude -p` | [官方](https://code.claude.com/docs/en/hooks#messagedisplay-input) · L1643 |

### Hooks reference > Hook events > MessageDisplay > MessageDisplay output

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `displayContent` | 事件返回/决策字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#messagedisplay-output) · L1665 |

### Hooks reference > Hook events > PreToolUse > PreToolUse input > Bash

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `command` | 配置或协议成员 | string | `"npm test"` | [官方](https://code.claude.com/docs/en/hooks#bash) · L1799 |
| `description` | 配置或协议成员 | string | `"Run test suite"` | [官方](https://code.claude.com/docs/en/hooks#bash) · L1800 |
| `timeout` | 配置或协议成员 | number | `120000` | [官方](https://code.claude.com/docs/en/hooks#bash) · L1801 |
| `run_in_background` | 配置或协议成员 | boolean | `false` | [官方](https://code.claude.com/docs/en/hooks#bash) · L1802 |
| `changedFiles` | 配置或协议成员 | array | `["/path/to/src/app.ts"]`、`files`、`moreFiles` | [官方](https://code.claude.com/docs/en/hooks#bash) · L1816 |
| `files` | 配置或协议成员 | array | `[{"filePath": "/path/to/src/app.ts", "hunks": [...]}]`、`created`、`deleted`、`true` | [官方](https://code.claude.com/docs/en/hooks#bash) · L1817 |
| `moreFiles` | 配置或协议成员 | number | `2`、`files` | [官方](https://code.claude.com/docs/en/hooks#bash) · L1818 |
| `unavailable` | 配置或协议成员 | boolean | `true` | [官方](https://code.claude.com/docs/en/hooks#bash) · L1819 |
| `skipped` | 配置或协议成员 | boolean | `true`、`git checkout`、`git stash` | [官方](https://code.claude.com/docs/en/hooks#bash) · L1820 |
| `shared` | 配置或协议成员 | boolean | `true` | [官方](https://code.claude.com/docs/en/hooks#bash) · L1821 |

### Hooks reference > Hook events > PreToolUse > PreToolUse input > PowerShell

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `command` | 配置或协议成员 | string | `"Get-ChildItem -Recurse"` | [官方](https://code.claude.com/docs/en/hooks#powershell) · L1831 |
| `description` | 配置或协议成员 | string | `"List files recursively"` | [官方](https://code.claude.com/docs/en/hooks#powershell) · L1832 |
| `timeout` | 配置或协议成员 | number | `120000` | [官方](https://code.claude.com/docs/en/hooks#powershell) · L1833 |
| `run_in_background` | 配置或协议成员 | boolean | `false` | [官方](https://code.claude.com/docs/en/hooks#powershell) · L1834 |

### Hooks reference > Hook events > PreToolUse > PreToolUse input > Write

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `file_path` | 配置或协议成员 | string | `"/path/to/file.txt"` | [官方](https://code.claude.com/docs/en/hooks#write) · L1848 |
| `content` | 配置或协议成员 | string | `"file content"` | [官方](https://code.claude.com/docs/en/hooks#write) · L1849 |

### Hooks reference > Hook events > PreToolUse > PreToolUse input > Edit

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `file_path` | 配置或协议成员 | string | `"/path/to/file.txt"` | [官方](https://code.claude.com/docs/en/hooks#edit) · L1857 |
| `old_string` | 配置或协议成员 | string | `"original text"` | [官方](https://code.claude.com/docs/en/hooks#edit) · L1858 |
| `new_string` | 配置或协议成员 | string | `"replacement text"` | [官方](https://code.claude.com/docs/en/hooks#edit) · L1859 |
| `replace_all` | 配置或协议成员 | boolean | `false` | [官方](https://code.claude.com/docs/en/hooks#edit) · L1860 |

### Hooks reference > Hook events > PreToolUse > PreToolUse input > Read

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `file_path` | 配置或协议成员 | string | `"/path/to/file.txt"` | [官方](https://code.claude.com/docs/en/hooks#read) · L1868 |
| `offset` | 配置或协议成员 | number | `10` | [官方](https://code.claude.com/docs/en/hooks#read) · L1869 |
| `limit` | 配置或协议成员 | number | `50` | [官方](https://code.claude.com/docs/en/hooks#read) · L1870 |

### Hooks reference > Hook events > PreToolUse > PreToolUse input > Glob

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `pattern` | 配置或协议成员 | string | `"**/*.ts"` | [官方](https://code.claude.com/docs/en/hooks#glob) · L1878 |
| `path` | 配置或协议成员 | string | `"/path/to/dir"` | [官方](https://code.claude.com/docs/en/hooks#glob) · L1879 |

### Hooks reference > Hook events > PreToolUse > PreToolUse input > Grep

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `pattern` | 配置或协议成员 | string | `"TODO.*fix"` | [官方](https://code.claude.com/docs/en/hooks#grep) · L1887 |
| `path` | 配置或协议成员 | string | `"/path/to/dir"` | [官方](https://code.claude.com/docs/en/hooks#grep) · L1888 |
| `glob` | 配置或协议成员 | string | `"*.ts"` | [官方](https://code.claude.com/docs/en/hooks#grep) · L1889 |
| `output_mode` | 配置或协议成员 | string | `"content"`、`"files_with_matches"`、`"count"` | [官方](https://code.claude.com/docs/en/hooks#grep) · L1890 |
| `-i` | 配置或协议成员 | boolean | `true` | [官方](https://code.claude.com/docs/en/hooks#grep) · L1891 |
| `multiline` | 配置或协议成员 | boolean | `false` | [官方](https://code.claude.com/docs/en/hooks#grep) · L1892 |

### Hooks reference > Hook events > PreToolUse > PreToolUse input > WebFetch

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `url` | 配置或协议成员 | string | `"https://example.com/api"` | [官方](https://code.claude.com/docs/en/hooks#webfetch) · L1900 |
| `prompt` | 配置或协议成员 | string | `"Extract the API endpoints"` | [官方](https://code.claude.com/docs/en/hooks#webfetch) · L1901 |
| `offset` | 配置或协议成员 | number | `100000` | [官方](https://code.claude.com/docs/en/hooks#webfetch) · L1902 |

### Hooks reference > Hook events > PreToolUse > PreToolUse input > WebSearch

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `query` | 配置或协议成员 | string | `"react hooks best practices"` | [官方](https://code.claude.com/docs/en/hooks#websearch) · L1910 |
| `allowed_domains` | 配置或协议成员 | array | `["docs.example.com"]` | [官方](https://code.claude.com/docs/en/hooks#websearch) · L1911 |
| `blocked_domains` | 配置或协议成员 | array | `["spam.example.com"]` | [官方](https://code.claude.com/docs/en/hooks#websearch) · L1912 |
| `mode` | 配置或协议成员 | string | `"extended"`、`"standard"`、`mode` | [官方](https://code.claude.com/docs/en/hooks#websearch) · L1913 |

### Hooks reference > Hook events > PreToolUse > PreToolUse input > Agent

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `prompt` | 配置或协议成员 | string | `"Find all API endpoints"` | [官方](https://code.claude.com/docs/en/hooks#agent) · L1921 |
| `description` | 配置或协议成员 | string | `"Find API endpoints"` | [官方](https://code.claude.com/docs/en/hooks#agent) · L1922 |
| `subagent_type` | 配置或协议成员 | string | `"Explore"` | [官方](https://code.claude.com/docs/en/hooks#agent) · L1923 |
| `model` | 配置或协议成员 | string | `"sonnet"` | [官方](https://code.claude.com/docs/en/hooks#agent) · L1924 |
| `status` | 配置或协议成员 | string | `"completed"`、`"async_launched"` | [官方](https://code.claude.com/docs/en/hooks#agent) · L1930 |
| `agentId` | 配置或协议成员 | string | `"a4d2c8f1e0b3a297"` | [官方](https://code.claude.com/docs/en/hooks#agent) · L1931 |
| `content` | 配置或协议成员 | array | `[{"type": "text", "text": "Found 12 endpoints..."}]`、`SubagentHandback` | [官方](https://code.claude.com/docs/en/hooks#agent) · L1932 |
| `resolvedModel` | 配置或协议成员 | string | `"claude-sonnet-4-5"` | [官方](https://code.claude.com/docs/en/hooks#agent) · L1933 |
| `modelsUsed` | 配置或协议成员 | array | `["claude-sonnet-4-5", "claude-haiku-4-5"]` | [官方](https://code.claude.com/docs/en/hooks#agent) · L1934 |
| `totalTokens` | 配置或协议成员 | number | `12450` | [官方](https://code.claude.com/docs/en/hooks#agent) · L1935 |
| `totalDurationMs` | 配置或协议成员 | number | `48211` | [官方](https://code.claude.com/docs/en/hooks#agent) · L1936 |
| `totalToolUseCount` | 配置或协议成员 | number | `7` | [官方](https://code.claude.com/docs/en/hooks#agent) · L1937 |
| `usage` | 配置或协议成员 | object | `{"input_tokens": 8320, ...}`、`input_tokens`、`output_tokens`、`cache_creation_input_tokens`、`cache_read_input_tokens` | [官方](https://code.claude.com/docs/en/hooks#agent) · L1938 |

### Hooks reference > Hook events > PreToolUse > PreToolUse input > AskUserQuestion

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `questions` | 配置或协议成员 | array | `question`、`header`、`options`、`multiSelect` | [官方](https://code.claude.com/docs/en/hooks#askuserquestion) · L1952 |
| `answers` | 配置或协议成员 | object | `{"Which framework?": "React"}`、`updatedInput` | [官方](https://code.claude.com/docs/en/hooks#askuserquestion) · L1953 |

### Hooks reference > Hook events > PreToolUse > PreToolUse input > ExitPlanMode

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `plan` | 配置或协议成员 | string | `"## Refactor auth\n1. Extract..."` | [官方](https://code.claude.com/docs/en/hooks#exitplanmode) · L1961 |
| `planFilePath` | 配置或协议成员 | string | `"/Users/.../plans/refactor-auth.md"` | [官方](https://code.claude.com/docs/en/hooks#exitplanmode) · L1962 |
| `allowedPrompts` | 配置或协议成员 | array | `[{"tool": "Bash", "prompt": "run tests"}]` | [官方](https://code.claude.com/docs/en/hooks#exitplanmode) · L1963 |

### Hooks reference > Hook events > PreToolUse > PreToolUse decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `permissionDecision` | 事件返回/决策字段 |  | `"allow"`、`always_ask`、`AskUserQuestion`、`ExitPlanMode`、`updatedInput`、`"deny"`、`"ask"`、`"defer"`、`-p` | [官方](https://code.claude.com/docs/en/hooks#pretooluse-decision-control) · L1973 |
| `permissionDecisionReason` | 事件返回/决策字段 |  | `"ask"`、`-p`、`"deny"`、`"allow"`、`"defer"` | [官方](https://code.claude.com/docs/en/hooks#pretooluse-decision-control) · L1974 |
| `updatedInput` | 事件返回/决策字段 |  | `"allow"`、`"ask"`、`"defer"`、`permissionDecision` | [官方](https://code.claude.com/docs/en/hooks#pretooluse-decision-control) · L1975 |
| `additionalContext` | 事件返回/决策字段 |  | `permissionDecision`、`"defer"` | [官方](https://code.claude.com/docs/en/hooks#pretooluse-decision-control) · L1976 |

### Hooks reference > Hook events > PermissionRequest > PermissionRequest decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `behavior` | 事件返回/决策字段 |  | `"allow"`、`"deny"` | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-decision-control) · L2168 |
| `updatedInput` | 事件返回/决策字段 |  | `"allow"`、`AskUserQuestion`、`ExitPlanMode` | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-decision-control) · L2169 |
| `updatedPermissions` | 事件返回/决策字段 |  | `"allow"` | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-decision-control) · L2170 |
| `message` | 事件返回/决策字段 |  | `"deny"` | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-decision-control) · L2171 |
| `interrupt` | 事件返回/决策字段 |  | `"deny"`、`true` | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-decision-control) · L2172 |

### Hooks reference > Hook events > PostToolUse > PostToolUse input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `duration_ms` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-input) · L2272 |

### Hooks reference > Hook events > PostToolUse > PostToolUse decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `decision` | 事件返回/决策字段 |  | `"block"`、`reason`、`updatedToolOutput` | [官方](https://code.claude.com/docs/en/hooks#posttooluse-decision-control) · L2280 |
| `reason` | 事件返回/决策字段 |  | `decision`、`"block"` | [官方](https://code.claude.com/docs/en/hooks#posttooluse-decision-control) · L2281 |
| `additionalContext` | 事件返回/决策字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-decision-control) · L2282 |
| `classifierContext` | 事件返回/决策字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-decision-control) · L2283 |
| `updatedToolOutput` | 事件返回/决策字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-decision-control) · L2284 |
| `updatedMCPToolOutput` | 事件返回/决策字段 |  | `updatedToolOutput` | [官方](https://code.claude.com/docs/en/hooks#posttooluse-decision-control) · L2285 |

### Hooks reference > Hook events > PostToolUseFailure > PostToolUseFailure input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `error` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-input) · L2376 |
| `is_interrupt` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-input) · L2377 |
| `duration_ms` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-input) · L2378 |

### Hooks reference > Hook events > PostToolUseFailure > PostToolUseFailure decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `additionalContext` | 事件返回/决策字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-decision-control) · L2392 |

### Hooks reference > Hook events > PostToolBatch > PostToolBatch decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `additionalContext` | 事件返回/决策字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#posttoolbatch-decision-control) · L2447 |

### Hooks reference > Hook events > PermissionDenied > PermissionDenied input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `reason` | 事件输入字段 |  | `[Data Exfiltration]`、`Auto mode could not evaluate this action and is blocking it for safety`、`Classifier unavailable` | [官方](https://code.claude.com/docs/en/hooks#permissiondenied-input) · L2489 |

### Hooks reference > Hook events > Notification

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `permission_prompt` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#notification) · L2516 |
| `idle_prompt` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#notification) · L2517 |
| `auth_success` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#notification) · L2518 |
| `auth_storage_failure` | 配置或协议成员 |  | `auth_success` | [官方](https://code.claude.com/docs/en/hooks#notification) · L2519 |
| `elicitation_dialog` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#notification) · L2520 |
| `elicitation_url_dialog` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#notification) · L2521 |
| `elicitation_complete` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#notification) · L2522 |
| `elicitation_response` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#notification) · L2523 |
| `agent_needs_input` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#notification) · L2524 |
| `agent_completed` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#notification) · L2525 |
| `quota_auto_resume_fired` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#notification) · L2526 |
| `quota_auto_resume_stale` | 配置或协议成员 |  | `Enter`、`quota_auto_resume_fired` | [官方](https://code.claude.com/docs/en/hooks#notification) · L2527 |
| `quota_auto_resume_disabled` | 配置或协议成员 |  | `autoContinueAtUsageLimit`、`Esc`、`Ctrl+C` | [官方](https://code.claude.com/docs/en/hooks#notification) · L2528 |
| `plugin_notification` | 配置或协议成员 |  | `$.ui.notify`、`title` | [官方](https://code.claude.com/docs/en/hooks#notification) · L2529 |

### Hooks reference > Hook events > SubagentStart > SubagentStart input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `additionalContext` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#subagentstart-input) · L2627 |

### Hooks reference > Hook events > TaskCreated > TaskCreated input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `task_id` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#taskcreated-input) · L2701 |
| `task_subject` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#taskcreated-input) · L2702 |
| `task_description` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#taskcreated-input) · L2703 |
| `teammate_name` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#taskcreated-input) · L2704 |
| `team_name` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#taskcreated-input) · L2705 |
| `agent_id` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#taskcreated-input) · L2706 |

### Hooks reference > Hook events > TaskCompleted > TaskCompleted input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `task_id` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#taskcompleted-input) · L2757 |
| `task_subject` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#taskcompleted-input) · L2758 |
| `task_description` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#taskcompleted-input) · L2759 |
| `teammate_name` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#taskcompleted-input) · L2760 |
| `team_name` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#taskcompleted-input) · L2761 |
| `agent_id` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#taskcompleted-input) · L2762 |

### Hooks reference > Hook events > Stop > Stop input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `id` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2811 |
| `type` | 事件输入字段 |  | `shell`、`subagent`、`monitor`、`workflow`、`teammate`、`cloud session`、`MCP task` | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2812 |
| `status` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2813 |
| `description` | 事件输入字段 |  | `… [+N chars]` | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2814 |
| `command` | 事件输入字段 |  | `shell` | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2815 |
| `agent_type` | 事件输入字段 |  | `subagent` | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2816 |
| `server` | 事件输入字段 |  | `monitor`、`MCP task` | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2817 |
| `tool` | 事件输入字段 |  | `monitor`、`MCP task` | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2818 |
| `name` | 事件输入字段 |  | `workflow` | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2819 |
| `schedule` | 事件输入字段 |  | `0 9 * * 1-5` | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2826 |
| `recurring` | 事件输入字段 |  | `false`、`true` | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2827 |
| `prompt` | 事件输入字段 |  | `… [+N chars]` | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2828 |

### Hooks reference > Hook events > Stop > Stop decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `decision` | 事件返回/决策字段 |  | `"block"` | [官方](https://code.claude.com/docs/en/hooks#stop-decision-control) · L2867 |
| `reason` | 事件返回/决策字段 |  | `decision`、`"block"` | [官方](https://code.claude.com/docs/en/hooks#stop-decision-control) · L2868 |
| `hookSpecificOutput.additionalContext` | 事件返回/决策字段 |  | `decision: "block"` | [官方](https://code.claude.com/docs/en/hooks#stop-decision-control) · L2869 |

### Hooks reference > Hook events > StopFailure > StopFailure input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `error` | 事件输入字段 |  | `rate_limit`、`overloaded`、`authentication_failed`、`oauth_org_not_allowed`、`account_on_hold`、`billing_error`、`invalid_request`、`model_not_found`、`server_error`、`max_output_tokens` | [官方](https://code.claude.com/docs/en/hooks#stopfailure-input) · L2901 |
| `error_details` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#stopfailure-input) · L2902 |
| `last_assistant_message` | 事件输入字段 |  | `Stop`、`SubagentStop`、`StopFailure`、`"API Error: Rate limit reached"` | [官方](https://code.claude.com/docs/en/hooks#stopfailure-input) · L2903 |

### Hooks reference > Hook events > TeammateIdle > TeammateIdle input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `teammate_name` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#teammateidle-input) · L2943 |
| `team_name` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#teammateidle-input) · L2944 |
| `agent_id` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#teammateidle-input) · L2945 |

### Hooks reference > Hook events > ConfigChange

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `user_settings` | 配置或协议成员 |  | `~/.claude/settings.json` | [官方](https://code.claude.com/docs/en/hooks#configchange) · L2977 |
| `project_settings` | 配置或协议成员 |  | `.claude/settings.json` | [官方](https://code.claude.com/docs/en/hooks#configchange) · L2978 |
| `local_settings` | 配置或协议成员 |  | `.claude/settings.local.json` | [官方](https://code.claude.com/docs/en/hooks#configchange) · L2979 |
| `policy_settings` | 配置或协议成员 |  | `managed-settings.json`、`managed-settings.d/` | [官方](https://code.claude.com/docs/en/hooks#configchange) · L2980 |
| `skills` | 配置或协议成员 |  | `.claude/skills/` | [官方](https://code.claude.com/docs/en/hooks#configchange) · L2981 |

### Hooks reference > Hook events > ConfigChange > ConfigChange decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `decision` | 事件返回/决策字段 |  | `"block"` | [官方](https://code.claude.com/docs/en/hooks#configchange-decision-control) · L3024 |
| `reason` | 事件返回/决策字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#configchange-decision-control) · L3025 |

### Hooks reference > Hook events > CwdChanged > CwdChanged output

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `watchPaths` | 事件返回/决策字段 |  | `matcher` | [官方](https://code.claude.com/docs/en/hooks#cwdchanged-output) · L3067 |

### Hooks reference > Hook events > DirectoryAdded

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `slash_command` | 配置或协议成员 |  | `/add-dir` | [官方](https://code.claude.com/docs/en/hooks#directoryadded) · L3091 |
| `register_repo_root` | 配置或协议成员 |  | `register_repo_root` | [官方](https://code.claude.com/docs/en/hooks#directoryadded) · L3092 |

### Hooks reference > Hook events > DirectoryAdded > DirectoryAdded input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `directory` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#directoryadded-input) · L3100 |
| `source` | 事件输入字段 |  | `"slash_command"`、`/add-dir`、`"register_repo_root"` | [官方](https://code.claude.com/docs/en/hooks#directoryadded-input) · L3101 |

### Hooks reference > Hook events > FileChanged > FileChanged input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `file_path` | 事件输入字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#filechanged-input) · L3170 |
| `event` | 事件输入字段 |  | `"change"`、`"add"`、`"unlink"` | [官方](https://code.claude.com/docs/en/hooks#filechanged-input) · L3171 |

### Hooks reference > Hook events > FileChanged > FileChanged output

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `watchPaths` | 事件返回/决策字段 |  | `matcher` | [官方](https://code.claude.com/docs/en/hooks#filechanged-output) · L3190 |

### Hooks reference > Hook events > PreCompact

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `manual` | 配置或协议成员 |  | `/compact` | [官方](https://code.claude.com/docs/en/hooks#precompact) · L3343 |
| `auto` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#precompact) · L3344 |

### Hooks reference > Hook events > PostCompact

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `manual` | 配置或协议成员 |  | `/compact` | [官方](https://code.claude.com/docs/en/hooks#postcompact) · L3379 |
| `auto` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#postcompact) · L3380 |

### Hooks reference > Hook events > PreModelSwitch > PreModelSwitch input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `from_model` | 事件输入字段 | string |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3489 |
| `to_model` | 事件输入字段 | string |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3490 |
| `requested_model` | 事件输入字段 | string | `null`、`opus` | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3491 |
| `source` | 事件输入字段 | string | `"command"`、`/model <name>`、`/config`、`"picker"`、`"sdk"`、`set_model`、`apply_flag_settings` | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3492 |
| `context_tokens` | 事件输入字段 | number | `0` | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3493 |
| `prompt_cache_warm` | 事件输入字段 | boolean |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3494 |
| `cache_ttl` | 事件输入字段 | string | `"5m"`、`"1h"` | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3495 |
| `estimated_cache_write_usd` | 事件输入字段 | number | `context_tokens`、`to_model`、`cache_ttl` | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3496 |
| `pricing` | 事件输入字段 | string | `estimated_cache_write_usd`、`"configured"`、`"catalog"`、`"default"`、`to_model` | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3497 |

### Hooks reference > Hook events > PreModelSwitch > PreModelSwitch decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `permissionDecision` | 事件返回/决策字段 |  | `"allow"`、`"deny"`、`"ask"` | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-decision-control) · L3527 |
| `permissionDecisionReason` | 事件返回/决策字段 |  | `"deny"`、`set_model`、`"ask"`、`"allow"` | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-decision-control) · L3528 |

### Hooks reference > Hook events > PostModelSwitch > PostModelSwitch decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `additionalContext` | 事件返回/决策字段 |  |  | [官方](https://code.claude.com/docs/en/hooks#postmodelswitch-decision-control) · L3603 |

### Hooks reference > Hook events > SessionEnd

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `clear` | 配置或协议成员 |  | `/clear` | [官方](https://code.claude.com/docs/en/hooks#sessionend) · L3616 |
| `resume` | 配置或协议成员 |  | `/resume` | [官方](https://code.claude.com/docs/en/hooks#sessionend) · L3617 |
| `logout` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#sessionend) · L3618 |
| `prompt_input_exit` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#sessionend) · L3619 |
| `other` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/hooks#sessionend) · L3620 |
| `bypass_permissions_disabled` | 配置或协议成员 |  | `SessionEnd` | [官方](https://code.claude.com/docs/en/hooks#sessionend) · L3621 |

### Hooks reference > Prompt-based hooks > Prompt hook configuration

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `type` | 配置或协议成员 | yes | `"prompt"` | [官方](https://code.claude.com/docs/en/hooks#prompt-hook-configuration) · L4007 |
| `prompt` | 配置或协议成员 | yes | `$ARGUMENTS` | [官方](https://code.claude.com/docs/en/hooks#prompt-hook-configuration) · L4008 |
| `model` | 配置或协议成员 | no |  | [官方](https://code.claude.com/docs/en/hooks#prompt-hook-configuration) · L4009 |
| `timeout` | 配置或协议成员 | no |  | [官方](https://code.claude.com/docs/en/hooks#prompt-hook-configuration) · L4010 |
| `continueOnBlock` | 配置或协议成员 | no | `true`、`ok: false`、`false` | [官方](https://code.claude.com/docs/en/hooks#prompt-hook-configuration) · L4011 |

### Hooks reference > Prompt-based hooks > Response schema

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `ok` | 配置或协议成员 |  | `true`、`false` | [官方](https://code.claude.com/docs/en/hooks#response-schema) · L4027 |
| `reason` | 配置或协议成员 |  | `ok`、`false` | [官方](https://code.claude.com/docs/en/hooks#response-schema) · L4028 |
| `impossible` | 配置或协议成员 |  | `ok: false`、`Stop`、`SubagentStop` | [官方](https://code.claude.com/docs/en/hooks#response-schema) · L4029 |

### hooks > How a hook resolves

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#how-a-hook-resolves) · L205 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#how-a-hook-resolves) · L205 |
| `hookSpecificOutput.permissionDecision` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#how-a-hook-resolves) · L205 |
| `hookSpecificOutput.permissionDecisionReason` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#how-a-hook-resolves) · L205 |

### hooks > Matcher patterns

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L319 |
| `hooks.PostToolUse` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L319 |
| `hooks.PostToolUse[*].matcher` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L319 |
| `hooks.PostToolUse[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L319 |
| `hooks.PostToolUse[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L319 |
| `hooks.PostToolUse[*].hooks[*].command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#matcher-patterns) · L319 |

### hooks > Match MCP tools

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#match-mcp-tools) · L361 |
| `hooks.PreToolUse` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#match-mcp-tools) · L361 |
| `hooks.PreToolUse[*].matcher` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#match-mcp-tools) · L361 |
| `hooks.PreToolUse[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#match-mcp-tools) · L361 |
| `hooks.PreToolUse[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#match-mcp-tools) · L361 |
| `hooks.PreToolUse[*].hooks[*].command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#match-mcp-tools) · L361 |

### hooks > Exec form and shell form

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#exec-form-and-shell-form) · L472 |
| `command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#exec-form-and-shell-form) · L472 |
| `args` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#exec-form-and-shell-form) · L472 |

### hooks > HTTP hook fields

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#http-hook-fields) · L516 |
| `hooks.PreToolUse` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#http-hook-fields) · L516 |
| `hooks.PreToolUse[*].matcher` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#http-hook-fields) · L516 |
| `hooks.PreToolUse[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#http-hook-fields) · L516 |
| `hooks.PreToolUse[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#http-hook-fields) · L516 |
| `hooks.PreToolUse[*].hooks[*].url` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#http-hook-fields) · L516 |
| `hooks.PreToolUse[*].hooks[*].timeout` | 官方JSON示例中的载荷字段；非完整schema声明 | number |  | [官方](https://code.claude.com/docs/en/hooks#http-hook-fields) · L516 |
| `hooks.PreToolUse[*].hooks[*].headers` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#http-hook-fields) · L516 |
| `hooks.PreToolUse[*].hooks[*].allowedEnvVars` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#http-hook-fields) · L516 |

### hooks > MCP tool hook fields

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#mcp-tool-hook-fields) · L551 |
| `hooks.PostToolUse` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#mcp-tool-hook-fields) · L551 |
| `hooks.PostToolUse[*].matcher` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#mcp-tool-hook-fields) · L551 |
| `hooks.PostToolUse[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#mcp-tool-hook-fields) · L551 |
| `hooks.PostToolUse[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#mcp-tool-hook-fields) · L551 |
| `hooks.PostToolUse[*].hooks[*].server` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#mcp-tool-hook-fields) · L551 |
| `hooks.PostToolUse[*].hooks[*].tool` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#mcp-tool-hook-fields) · L551 |
| `hooks.PostToolUse[*].hooks[*].input` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#mcp-tool-hook-fields) · L551 |
| `hooks.PostToolUse[*].hooks[*].input.file_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#mcp-tool-hook-fields) · L551 |

### hooks > Common input fields

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L765 |
| `prompt_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L765 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L765 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L765 |
| `scratchpad_dir` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L765 |
| `permission_mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L765 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L765 |
| `tool_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L765 |
| `tool_input` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L765 |
| `tool_use_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#common-input-fields) · L765 |

### hooks > Block the action when a hook fails

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#block-the-action-when-a-hook-fails) · L924 |
| `hooks.PreToolUse` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#block-the-action-when-a-hook-fails) · L924 |
| `hooks.PreToolUse[*].matcher` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#block-the-action-when-a-hook-fails) · L924 |
| `hooks.PreToolUse[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#block-the-action-when-a-hook-fails) · L924 |
| `hooks.PreToolUse[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#block-the-action-when-a-hook-fails) · L924 |
| `hooks.PreToolUse[*].hooks[*].command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#block-the-action-when-a-hook-fails) · L924 |
| `hooks.PreToolUse[*].hooks[*].args` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#block-the-action-when-a-hook-fails) · L924 |
| `hooks.PreToolUse[*].hooks[*].onFailure` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#block-the-action-when-a-hook-fails) · L924 |

### hooks > JSON output

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `continue` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/hooks#json-output) · L1084 |
| `stopReason` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#json-output) · L1084 |

### hooks > Add context for Claude

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#add-context-for-claude) · L1129 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#add-context-for-claude) · L1129 |
| `hookSpecificOutput.additionalContext` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#add-context-for-claude) · L1129 |

### hooks > SessionStart input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1292 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1292 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1292 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1292 |
| `source` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1292 |
| `model` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1292 |
| `seconds_since_last_response` | 官方JSON示例中的载荷字段；非完整schema声明 | number |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1292 |
| `context_tokens` | 官方JSON示例中的载荷字段；非完整schema声明 | number |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1292 |
| `prompt_cache_likely_expired` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1292 |
| `estimated_cache_write_usd` | 官方JSON示例中的载荷字段；非完整schema声明 | number |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-input) · L1292 |

### hooks > SessionStart decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-decision-control) · L1321 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-decision-control) · L1321 |
| `hookSpecificOutput.additionalContext` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-decision-control) · L1321 |
| `hookSpecificOutput.sessionTitle` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#sessionstart-decision-control) · L1321 |

### hooks > Setup input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#setup-input) · L1427 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#setup-input) · L1427 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#setup-input) · L1427 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#setup-input) · L1427 |
| `trigger` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#setup-input) · L1427 |

### hooks > InstructionsLoaded input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#instructionsloaded-input) · L1464 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#instructionsloaded-input) · L1464 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#instructionsloaded-input) · L1464 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#instructionsloaded-input) · L1464 |
| `file_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#instructionsloaded-input) · L1464 |
| `memory_type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#instructionsloaded-input) · L1464 |
| `load_reason` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#instructionsloaded-input) · L1464 |

### hooks > UserPromptSubmit input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-input) · L1510 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-input) · L1510 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-input) · L1510 |
| `permission_mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-input) · L1510 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-input) · L1510 |
| `prompt` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-input) · L1510 |

### hooks > UserPromptSubmit decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `decision` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-decision-control) · L1546 |
| `reason` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-decision-control) · L1546 |
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-decision-control) · L1546 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-decision-control) · L1546 |
| `hookSpecificOutput.additionalContext` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-decision-control) · L1546 |
| `hookSpecificOutput.sessionTitle` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-decision-control) · L1546 |
| `hookSpecificOutput.suppressOriginalPrompt` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/hooks#userpromptsubmit-decision-control) · L1546 |

### hooks > UserPromptExpansion input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-input) · L1577 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-input) · L1577 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-input) · L1577 |
| `permission_mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-input) · L1577 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-input) · L1577 |
| `expansion_type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-input) · L1577 |
| `command_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-input) · L1577 |
| `command_args` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-input) · L1577 |
| `command_source` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-input) · L1577 |
| `prompt` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-input) · L1577 |

### hooks > UserPromptExpansion decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `decision` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-decision-control) · L1604 |
| `reason` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-decision-control) · L1604 |
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-decision-control) · L1604 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-decision-control) · L1604 |
| `hookSpecificOutput.additionalContext` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#userpromptexpansion-decision-control) · L1604 |

### hooks > MessageDisplay input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#messagedisplay-input) · L1645 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#messagedisplay-input) · L1645 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#messagedisplay-input) · L1645 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#messagedisplay-input) · L1645 |
| `turn_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#messagedisplay-input) · L1645 |
| `message_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#messagedisplay-input) · L1645 |
| `index` | 官方JSON示例中的载荷字段；非完整schema声明 | number |  | [官方](https://code.claude.com/docs/en/hooks#messagedisplay-input) · L1645 |
| `final` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/hooks#messagedisplay-input) · L1645 |
| `delta` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#messagedisplay-input) · L1645 |

### hooks > PreToolUse decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#pretooluse-decision-control) · L1984 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#pretooluse-decision-control) · L1984 |
| `hookSpecificOutput.permissionDecision` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#pretooluse-decision-control) · L1984 |
| `hookSpecificOutput.permissionDecisionReason` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#pretooluse-decision-control) · L1984 |
| `hookSpecificOutput.updatedInput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#pretooluse-decision-control) · L1984 |
| `hookSpecificOutput.additionalContext` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#pretooluse-decision-control) · L1984 |

### hooks > Tools that require user interaction

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#tools-that-require-user-interaction) · L2042 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#tools-that-require-user-interaction) · L2042 |
| `hookSpecificOutput.permissionDecision` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#tools-that-require-user-interaction) · L2042 |
| `hookSpecificOutput.updatedInput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#tools-that-require-user-interaction) · L2042 |

### hooks > Defer a tool call for later

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later) · L2083 |
| `subtype` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later) · L2083 |
| `stop_reason` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later) · L2083 |
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later) · L2083 |
| `deferred_tool_use` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later) · L2083 |
| `deferred_tool_use.id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later) · L2083 |
| `deferred_tool_use.name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later) · L2083 |
| `deferred_tool_use.input` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later) · L2083 |
| `deferred_tool_use.input.questions` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later) · L2083 |
| `deferred_tool_use.input.questions[*].question` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later) · L2083 |
| `deferred_tool_use.input.questions[*].header` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later) · L2083 |
| `deferred_tool_use.input.questions[*].options` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later) · L2083 |
| `deferred_tool_use.input.questions[*].options[*].label` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later) · L2083 |
| `deferred_tool_use.input.questions[*].options[*].description` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later) · L2083 |
| `deferred_tool_use.input.questions[*].multiSelect` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later) · L2083 |

### hooks > PermissionRequest input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-input) · L2139 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-input) · L2139 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-input) · L2139 |
| `permission_mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-input) · L2139 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-input) · L2139 |
| `tool_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-input) · L2139 |
| `tool_input` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-input) · L2139 |
| `permission_suggestions` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-input) · L2139 |
| `permission_suggestions[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-input) · L2139 |
| `permission_suggestions[*].rules` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-input) · L2139 |
| `permission_suggestions[*].rules[*].toolName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-input) · L2139 |
| `permission_suggestions[*].rules[*].ruleContent` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-input) · L2139 |
| `permission_suggestions[*].behavior` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-input) · L2139 |
| `permission_suggestions[*].destination` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-input) · L2139 |

### hooks > PermissionRequest decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-decision-control) · L2178 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-decision-control) · L2178 |
| `hookSpecificOutput.decision` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-decision-control) · L2178 |
| `hookSpecificOutput.decision.behavior` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-decision-control) · L2178 |
| `hookSpecificOutput.decision.updatedInput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#permissionrequest-decision-control) · L2178 |

### hooks > PostToolUse input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-input) · L2249 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-input) · L2249 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-input) · L2249 |
| `permission_mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-input) · L2249 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-input) · L2249 |
| `tool_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-input) · L2249 |
| `tool_input` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-input) · L2249 |
| `tool_response` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-input) · L2249 |
| `tool_use_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-input) · L2249 |
| `duration_ms` | 官方JSON示例中的载荷字段；非完整schema声明 | number |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-input) · L2249 |

### hooks > PostToolUse decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-decision-control) · L2289 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-decision-control) · L2289 |
| `hookSpecificOutput.additionalContext` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-decision-control) · L2289 |
| `hookSpecificOutput.updatedToolOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-decision-control) · L2289 |
| `hookSpecificOutput.updatedToolOutput.stdout` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-decision-control) · L2289 |
| `hookSpecificOutput.updatedToolOutput.stderr` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-decision-control) · L2289 |
| `hookSpecificOutput.updatedToolOutput.interrupted` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-decision-control) · L2289 |
| `hookSpecificOutput.updatedToolOutput.isImage` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/hooks#posttooluse-decision-control) · L2289 |

### hooks > Annotate a result for the auto mode classifier

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#annotate-a-result-for-the-auto-mode-classifier) · L2316 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#annotate-a-result-for-the-auto-mode-classifier) · L2316 |
| `hookSpecificOutput.classifierContext` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#annotate-a-result-for-the-auto-mode-classifier) · L2316 |

### hooks > PostToolUseFailure input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-input) · L2355 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-input) · L2355 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-input) · L2355 |
| `permission_mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-input) · L2355 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-input) · L2355 |
| `tool_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-input) · L2355 |
| `tool_input` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-input) · L2355 |
| `tool_use_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-input) · L2355 |
| `error` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-input) · L2355 |
| `is_interrupt` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-input) · L2355 |
| `duration_ms` | 官方JSON示例中的载荷字段；非完整schema声明 | number |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-input) · L2355 |

### hooks > PostToolUseFailure decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-decision-control) · L2394 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-decision-control) · L2394 |
| `hookSpecificOutput.additionalContext` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolusefailure-decision-control) · L2394 |

### hooks > PostToolBatch input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolbatch-input) · L2411 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolbatch-input) · L2411 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolbatch-input) · L2411 |
| `permission_mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolbatch-input) · L2411 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolbatch-input) · L2411 |
| `tool_calls` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#posttoolbatch-input) · L2411 |
| `tool_calls[*].tool_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolbatch-input) · L2411 |
| `tool_calls[*].tool_input` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#posttoolbatch-input) · L2411 |
| `tool_calls[*].tool_use_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolbatch-input) · L2411 |
| `tool_calls[*].tool_response` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolbatch-input) · L2411 |

### hooks > PostToolBatch decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#posttoolbatch-decision-control) · L2449 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolbatch-decision-control) · L2449 |
| `hookSpecificOutput.additionalContext` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#posttoolbatch-decision-control) · L2449 |

### hooks > PermissionDenied input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissiondenied-input) · L2470 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissiondenied-input) · L2470 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissiondenied-input) · L2470 |
| `permission_mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissiondenied-input) · L2470 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissiondenied-input) · L2470 |
| `tool_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissiondenied-input) · L2470 |
| `tool_input` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#permissiondenied-input) · L2470 |
| `tool_use_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissiondenied-input) · L2470 |
| `reason` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissiondenied-input) · L2470 |

### hooks > PermissionDenied decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#permissiondenied-decision-control) · L2495 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#permissiondenied-decision-control) · L2495 |
| `hookSpecificOutput.retry` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/hooks#permissiondenied-decision-control) · L2495 |

### hooks > Notification

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#notification) · L2557 |
| `hooks.Notification` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#notification) · L2557 |
| `hooks.Notification[*].matcher` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#notification) · L2557 |
| `hooks.Notification[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#notification) · L2557 |
| `hooks.Notification[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#notification) · L2557 |
| `hooks.Notification[*].hooks[*].command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#notification) · L2557 |

### hooks > Notification input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#notification-input) · L2588 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#notification-input) · L2588 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#notification-input) · L2588 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#notification-input) · L2588 |
| `message` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#notification-input) · L2588 |
| `title` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#notification-input) · L2588 |
| `notification_type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#notification-input) · L2588 |

### hooks > SubagentStart input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstart-input) · L2612 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstart-input) · L2612 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstart-input) · L2612 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstart-input) · L2612 |
| `agent_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstart-input) · L2612 |
| `agent_type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstart-input) · L2612 |
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#subagentstart-input) · L2629 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstart-input) · L2629 |
| `hookSpecificOutput.additionalContext` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstart-input) · L2629 |

### hooks > SubagentStop input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstop-input) · L2656 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstop-input) · L2656 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstop-input) · L2656 |
| `permission_mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstop-input) · L2656 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstop-input) · L2656 |
| `stop_hook_active` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/hooks#subagentstop-input) · L2656 |
| `agent_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstop-input) · L2656 |
| `agent_type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstop-input) · L2656 |
| `agent_transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstop-input) · L2656 |
| `last_assistant_message` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#subagentstop-input) · L2656 |
| `background_tasks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#subagentstop-input) · L2656 |
| `session_crons` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#subagentstop-input) · L2656 |

### hooks > TaskCreated input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcreated-input) · L2685 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcreated-input) · L2685 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcreated-input) · L2685 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcreated-input) · L2685 |
| `task_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcreated-input) · L2685 |
| `task_subject` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcreated-input) · L2685 |
| `task_description` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcreated-input) · L2685 |
| `teammate_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcreated-input) · L2685 |
| `team_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcreated-input) · L2685 |

### hooks > TaskCompleted input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcompleted-input) · L2740 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcompleted-input) · L2740 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcompleted-input) · L2740 |
| `permission_mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcompleted-input) · L2740 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcompleted-input) · L2740 |
| `task_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcompleted-input) · L2740 |
| `task_subject` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcompleted-input) · L2740 |
| `task_description` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcompleted-input) · L2740 |
| `teammate_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcompleted-input) · L2740 |
| `team_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#taskcompleted-input) · L2740 |

### hooks > Stop input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `permission_mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `stop_hook_active` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `last_assistant_message` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `background_tasks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `background_tasks[*].id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `background_tasks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `background_tasks[*].status` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `background_tasks[*].description` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `background_tasks[*].command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `session_crons` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `session_crons[*].id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `session_crons[*].schedule` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `session_crons[*].recurring` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |
| `session_crons[*].prompt` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-input) · L2832 |

### hooks > Stop decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `decision` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-decision-control) · L2873 |
| `reason` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-decision-control) · L2873 |
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#stop-decision-control) · L2882 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-decision-control) · L2882 |
| `hookSpecificOutput.additionalContext` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stop-decision-control) · L2882 |

### hooks > StopFailure input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stopfailure-input) · L2905 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stopfailure-input) · L2905 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stopfailure-input) · L2905 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stopfailure-input) · L2905 |
| `error` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stopfailure-input) · L2905 |
| `error_details` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stopfailure-input) · L2905 |
| `last_assistant_message` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#stopfailure-input) · L2905 |

### hooks > TeammateIdle input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#teammateidle-input) · L2929 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#teammateidle-input) · L2929 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#teammateidle-input) · L2929 |
| `permission_mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#teammateidle-input) · L2929 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#teammateidle-input) · L2929 |
| `teammate_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#teammateidle-input) · L2929 |
| `team_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#teammateidle-input) · L2929 |

### hooks > ConfigChange

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#configchange) · L2985 |
| `hooks.ConfigChange` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#configchange) · L2985 |
| `hooks.ConfigChange[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#configchange) · L2985 |
| `hooks.ConfigChange[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#configchange) · L2985 |
| `hooks.ConfigChange[*].hooks[*].command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#configchange) · L2985 |
| `hooks.ConfigChange[*].hooks[*].args` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#configchange) · L2985 |

### hooks > ConfigChange input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#configchange-input) · L3007 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#configchange-input) · L3007 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#configchange-input) · L3007 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#configchange-input) · L3007 |
| `source` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#configchange-input) · L3007 |
| `file_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#configchange-input) · L3007 |

### hooks > ConfigChange decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `decision` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#configchange-decision-control) · L3027 |
| `reason` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#configchange-decision-control) · L3027 |

### hooks > CwdChanged input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#cwdchanged-input) · L3050 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#cwdchanged-input) · L3050 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#cwdchanged-input) · L3050 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#cwdchanged-input) · L3050 |
| `old_cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#cwdchanged-input) · L3050 |
| `new_cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#cwdchanged-input) · L3050 |

### hooks > DirectoryAdded input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#directoryadded-input) · L3103 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#directoryadded-input) · L3103 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#directoryadded-input) · L3103 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#directoryadded-input) · L3103 |
| `directory` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#directoryadded-input) · L3103 |
| `source` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#directoryadded-input) · L3103 |

### hooks > FileChanged

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#filechanged) · L3130 |
| `hooks.FileChanged` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#filechanged) · L3130 |
| `hooks.FileChanged[*].matcher` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#filechanged) · L3130 |
| `hooks.FileChanged[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#filechanged) · L3130 |
| `hooks.FileChanged[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#filechanged) · L3130 |
| `hooks.FileChanged[*].hooks[*].command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#filechanged) · L3130 |

### hooks > FileChanged input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#filechanged-input) · L3173 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#filechanged-input) · L3173 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#filechanged-input) · L3173 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#filechanged-input) · L3173 |
| `file_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#filechanged-input) · L3173 |
| `event` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#filechanged-input) · L3173 |

### hooks > WorktreeCreate

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#worktreecreate) · L3222 |
| `hooks.WorktreeCreate` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#worktreecreate) · L3222 |
| `hooks.WorktreeCreate[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#worktreecreate) · L3222 |
| `hooks.WorktreeCreate[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#worktreecreate) · L3222 |
| `hooks.WorktreeCreate[*].hooks[*].command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#worktreecreate) · L3222 |

### hooks > WorktreeCreate input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#worktreecreate-input) · L3245 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#worktreecreate-input) · L3245 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#worktreecreate-input) · L3245 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#worktreecreate-input) · L3245 |
| `name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#worktreecreate-input) · L3245 |

### hooks > WorktreeRemove

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#worktreeremove) · L3298 |
| `hooks.WorktreeRemove` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#worktreeremove) · L3298 |
| `hooks.WorktreeRemove[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#worktreeremove) · L3298 |
| `hooks.WorktreeRemove[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#worktreeremove) · L3298 |
| `hooks.WorktreeRemove[*].hooks[*].command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#worktreeremove) · L3298 |

### hooks > WorktreeRemove input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#worktreeremove-input) · L3319 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#worktreeremove-input) · L3319 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#worktreeremove-input) · L3319 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#worktreeremove-input) · L3319 |
| `worktree_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#worktreeremove-input) · L3319 |

### hooks > PreCompact input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#precompact-input) · L3356 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#precompact-input) · L3356 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#precompact-input) · L3356 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#precompact-input) · L3356 |
| `trigger` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#precompact-input) · L3356 |
| `custom_instructions` | 官方JSON示例中的载荷字段；非完整schema声明 | null |  | [官方](https://code.claude.com/docs/en/hooks#precompact-input) · L3356 |

### hooks > PostCompact input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#postcompact-input) · L3386 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#postcompact-input) · L3386 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#postcompact-input) · L3386 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#postcompact-input) · L3386 |
| `trigger` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#postcompact-input) · L3386 |
| `compact_summary` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#postcompact-input) · L3386 |

### hooks > PreModelSwitch input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3501 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3501 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3501 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3501 |
| `from_model` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3501 |
| `to_model` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3501 |
| `requested_model` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3501 |
| `source` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3501 |
| `context_tokens` | 官方JSON示例中的载荷字段；非完整schema声明 | number |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3501 |
| `prompt_cache_warm` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3501 |
| `cache_ttl` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3501 |
| `estimated_cache_write_usd` | 官方JSON示例中的载荷字段；非完整schema声明 | number |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3501 |
| `pricing` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-input) · L3501 |

### hooks > PreModelSwitch decision control

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-decision-control) · L3534 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-decision-control) · L3534 |
| `hookSpecificOutput.permissionDecision` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-decision-control) · L3534 |
| `hookSpecificOutput.permissionDecisionReason` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#premodelswitch-decision-control) · L3534 |

### hooks > PostModelSwitch

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#postmodelswitch) · L3571 |
| `hooks.PostModelSwitch` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#postmodelswitch) · L3571 |
| `hooks.PostModelSwitch[*].matcher` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#postmodelswitch) · L3571 |
| `hooks.PostModelSwitch[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#postmodelswitch) · L3571 |
| `hooks.PostModelSwitch[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#postmodelswitch) · L3571 |
| `hooks.PostModelSwitch[*].hooks[*].command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#postmodelswitch) · L3571 |

### hooks > SessionEnd input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#sessionend-input) · L3627 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#sessionend-input) · L3627 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#sessionend-input) · L3627 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#sessionend-input) · L3627 |
| `reason` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#sessionend-input) · L3627 |

### hooks > Elicitation input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitation-input) · L3666 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitation-input) · L3666 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitation-input) · L3666 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitation-input) · L3666 |
| `mcp_server_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitation-input) · L3666 |
| `message` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitation-input) · L3666 |
| `mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitation-input) · L3666 |
| `requested_schema` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#elicitation-input) · L3666 |
| `requested_schema.type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitation-input) · L3666 |
| `requested_schema.properties` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#elicitation-input) · L3666 |
| `url` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitation-input) · L3686 |

### hooks > Elicitation output

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#elicitation-output) · L3712 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitation-output) · L3712 |
| `hookSpecificOutput.action` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitation-output) · L3712 |
| `hookSpecificOutput.content` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#elicitation-output) · L3712 |
| `hookSpecificOutput.content.username` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitation-output) · L3712 |

### hooks > ElicitationResult input

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session_id` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitationresult-input) · L3862 |
| `transcript_path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitationresult-input) · L3862 |
| `cwd` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitationresult-input) · L3862 |
| `hook_event_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitationresult-input) · L3862 |
| `mcp_server_name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitationresult-input) · L3862 |
| `action` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitationresult-input) · L3862 |
| `content` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#elicitationresult-input) · L3862 |
| `content.username` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitationresult-input) · L3862 |
| `mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitationresult-input) · L3862 |

### hooks > ElicitationResult output

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hookSpecificOutput` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#elicitationresult-output) · L3888 |
| `hookSpecificOutput.hookEventName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitationresult-output) · L3888 |
| `hookSpecificOutput.action` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitationresult-output) · L3888 |
| `hookSpecificOutput.content` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#elicitationresult-output) · L3888 |
| `hookSpecificOutput.content.username` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#elicitationresult-output) · L3888 |

### hooks > Prompt hook configuration

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#prompt-hook-configuration) · L3988 |
| `hooks.Stop` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#prompt-hook-configuration) · L3988 |
| `hooks.Stop[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#prompt-hook-configuration) · L3988 |
| `hooks.Stop[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#prompt-hook-configuration) · L3988 |
| `hooks.Stop[*].hooks[*].prompt` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#prompt-hook-configuration) · L3988 |

### hooks > Check multiple conditions before stopping

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#check-multiple-conditions-before-stopping) · L4049 |
| `hooks.Stop` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#check-multiple-conditions-before-stopping) · L4049 |
| `hooks.Stop[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#check-multiple-conditions-before-stopping) · L4049 |
| `hooks.Stop[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#check-multiple-conditions-before-stopping) · L4049 |
| `hooks.Stop[*].hooks[*].prompt` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#check-multiple-conditions-before-stopping) · L4049 |
| `hooks.Stop[*].hooks[*].timeout` | 官方JSON示例中的载荷字段；非完整schema声明 | number |  | [官方](https://code.claude.com/docs/en/hooks#check-multiple-conditions-before-stopping) · L4049 |

### hooks > Agent hook configuration

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#agent-hook-configuration) · L4094 |
| `hooks.Stop` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#agent-hook-configuration) · L4094 |
| `hooks.Stop[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#agent-hook-configuration) · L4094 |
| `hooks.Stop[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#agent-hook-configuration) · L4094 |
| `hooks.Stop[*].hooks[*].prompt` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#agent-hook-configuration) · L4094 |
| `hooks.Stop[*].hooks[*].timeout` | 官方JSON示例中的载荷字段；非完整schema声明 | number |  | [官方](https://code.claude.com/docs/en/hooks#agent-hook-configuration) · L4094 |

### hooks > Configure an async hook

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#configure-an-async-hook) · L4122 |
| `hooks.PostToolUse` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#configure-an-async-hook) · L4122 |
| `hooks.PostToolUse[*].matcher` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#configure-an-async-hook) · L4122 |
| `hooks.PostToolUse[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#configure-an-async-hook) · L4122 |
| `hooks.PostToolUse[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#configure-an-async-hook) · L4122 |
| `hooks.PostToolUse[*].hooks[*].command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#configure-an-async-hook) · L4122 |
| `hooks.PostToolUse[*].hooks[*].async` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/hooks#configure-an-async-hook) · L4122 |

### hooks > Run tests after file changes

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#run-tests-after-file-changes) · L4194 |
| `hooks.PostToolUse` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#run-tests-after-file-changes) · L4194 |
| `hooks.PostToolUse[*].matcher` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#run-tests-after-file-changes) · L4194 |
| `hooks.PostToolUse[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#run-tests-after-file-changes) · L4194 |
| `hooks.PostToolUse[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#run-tests-after-file-changes) · L4194 |
| `hooks.PostToolUse[*].hooks[*].command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#run-tests-after-file-changes) · L4194 |
| `hooks.PostToolUse[*].hooks[*].args` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#run-tests-after-file-changes) · L4194 |
| `hooks.PostToolUse[*].hooks[*].async` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/hooks#run-tests-after-file-changes) · L4194 |

### hooks > Windows PowerShell tool

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/hooks#windows-powershell-tool) · L4253 |
| `hooks.PostToolUse` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#windows-powershell-tool) · L4253 |
| `hooks.PostToolUse[*].matcher` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#windows-powershell-tool) · L4253 |
| `hooks.PostToolUse[*].hooks` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/hooks#windows-powershell-tool) · L4253 |
| `hooks.PostToolUse[*].hooks[*].type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#windows-powershell-tool) · L4253 |
| `hooks.PostToolUse[*].hooks[*].shell` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#windows-powershell-tool) · L4253 |
| `hooks.PostToolUse[*].hooks[*].command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#windows-powershell-tool) · L4253 |

### hooks > Reference scripts by path in PowerShell hooks

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#reference-scripts-by-path-in-powershell-hooks) · L4280 |
| `shell` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#reference-scripts-by-path-in-powershell-hooks) · L4280 |
| `command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/hooks#reference-scripts-by-path-in-powershell-hooks) · L4280 |

### Configure permissions > Permission modes

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `default` | 配置或协议成员 |  | `manual` | [官方](https://code.claude.com/docs/en/permissions#permission-modes) · L76 |
| `acceptEdits` | 配置或协议成员 |  | `mkdir`、`touch`、`mv`、`cp`、`additionalDirectories` | [官方](https://code.claude.com/docs/en/permissions#permission-modes) · L77 |
| `plan` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/permissions#permission-modes) · L78 |
| `auto` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/permissions#permission-modes) · L79 |
| `dontAsk` | 配置或协议成员 |  | `/permissions`、`permissions.allow`、`AskUserQuestion`、`requiresUserInteraction`、`ask` | [官方](https://code.claude.com/docs/en/permissions#permission-modes) · L80 |
| `bypassPermissions` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/permissions#permission-modes) · L81 |

### Tools reference > Monitor tool > WebSocket source

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `url` | 配置或协议成员 | Yes | `ws://`、`wss://` | [官方](https://code.claude.com/docs/en/tools-reference#websocket-source) · L415 |
| `protocols` | 配置或协议成员 | No |  | [官方](https://code.claude.com/docs/en/tools-reference#websocket-source) · L416 |

### Connect Claude Code to tools via MCP > Installing MCP servers > MCP tasks for server authors > Answer the call with a task

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `resultType` | 配置或协议成员 |  | `"task"` | [官方](https://code.claude.com/docs/en/mcp#answer-the-call-with-a-task) · L616 |
| `taskId` | 配置或协议成员 |  | `MCP server "<name>" returned a malformed task handle for tool "<tool>"` | [官方](https://code.claude.com/docs/en/mcp#answer-the-call-with-a-task) · L617 |
| `status` | 配置或协议成员 |  | `working`、`input_required`、`completed`、`failed`、`cancelled`、`Unsupported result type` | [官方](https://code.claude.com/docs/en/mcp#answer-the-call-with-a-task) · L618 |
| `createdAt, lastUpdatedAt, ttlMs` | 配置或协议成员 |  | `ttlMs`、`null` | [官方](https://code.claude.com/docs/en/mcp#answer-the-call-with-a-task) · L619 |
| `pollIntervalMs` | 配置或协议成员 |  | `tasks/get`、`null` | [官方](https://code.claude.com/docs/en/mcp#answer-the-call-with-a-task) · L620 |
| `statusMessage` | 配置或协议成员 |  | `/tasks`、`tasks/get` | [官方](https://code.claude.com/docs/en/mcp#answer-the-call-with-a-task) · L621 |

### Connect Claude Code to tools via MCP > Authenticate with remote MCP servers > Use dynamic headers for custom authentication

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `CLAUDE_CODE_MCP_SERVER_NAME` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/mcp#use-dynamic-headers-for-custom-authentication) · L1219 |
| `CLAUDE_CODE_MCP_SERVER_URL` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/mcp#use-dynamic-headers-for-custom-authentication) · L1220 |
| `CLAUDE_PLUGIN_ROOT` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/mcp#use-dynamic-headers-for-custom-authentication) · L1221 |

### Extend Claude with skills > Configure skills > Frontmatter reference

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `name` | Markdown前置配置字段 | No | `/` | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L397 |
| `description` | Markdown前置配置字段 | Recommended | `description`、`when_to_use`、`&lt;`、`&gt;` | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L398 |
| `when_to_use` | Markdown前置配置字段 | No | `description` | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L399 |
| `argument-hint` | Markdown前置配置字段 | No | `[issue-number]`、`[filename] [format]` | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L400 |
| `arguments` | Markdown前置配置字段 | No | `$name` | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L401 |
| `disable-model-invocation` | Markdown前置配置字段 | No | `true`、`/name`、`false` | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L402 |
| `user-invocable` | Markdown前置配置字段 | No | `false`、`/`、`/name`、`true` | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L403 |
| `allowed-tools` | Markdown前置配置字段 | No |  | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L404 |
| `disallowed-tools` | Markdown前置配置字段 | No | `AskUserQuestion`、`EndConversation` | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L405 |
| `model` | Markdown前置配置字段 | No | `/model`、`inherit`、`availableModels`、`context: fork` | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L406 |
| `effort` | Markdown前置配置字段 | No | `CLAUDE_CODE_EFFORT_LEVEL`、`context: fork`、`low`、`medium`、`high`、`xhigh`、`max` | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L407 |
| `context` | Markdown前置配置字段 | No | `fork` | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L408 |
| `agent` | Markdown前置配置字段 | No | `context: fork` | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L409 |
| `background` | Markdown前置配置字段 | No | `context: fork`、`false`、`true` | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L410 |
| `hooks` | Markdown前置配置字段 | No | `once` | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L411 |
| `paths` | Markdown前置配置字段 | No |  | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L412 |
| `shell` | Markdown前置配置字段 | No | ` !`、` `、` and `、`! `、`bash`、`powershell`、`CLAUDE_CODE_USE_POWERSHELL_TOOL=1`、`0` | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L413 |
| `metadata` | Markdown前置配置字段 | No | `SKILL.md`、`paths` | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L414 |
| `license` | Markdown前置配置字段 | No |  | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L415 |
| `compatibility` | Markdown前置配置字段 | No |  | [官方](https://code.claude.com/docs/en/skills#frontmatter-reference) · L416 |

### Extend Claude with skills > Configure skills > Frontmatter reference > Available string substitutions

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `$ARGUMENTS` | 配置或协议成员 |  | `ARGUMENTS: <value>` | [官方](https://code.claude.com/docs/en/skills#available-string-substitutions) · L483 |
| `$ARGUMENTS[N]` | 配置或协议成员 |  | `$ARGUMENTS[0]` | [官方](https://code.claude.com/docs/en/skills#available-string-substitutions) · L484 |
| `$N` | 配置或协议成员 |  | `$ARGUMENTS[N]`、`$0`、`$1` | [官方](https://code.claude.com/docs/en/skills#available-string-substitutions) · L485 |
| `$name` | 配置或协议成员 |  | `arguments`、`arguments: [issue, branch]`、`$issue`、`$branch` | [官方](https://code.claude.com/docs/en/skills#available-string-substitutions) · L486 |
| `${CLAUDE_SESSION_ID}` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/skills#available-string-substitutions) · L487 |
| `${CLAUDE_EFFORT}` | 配置或协议成员 |  | `low`、`medium`、`high`、`xhigh`、`max` | [官方](https://code.claude.com/docs/en/skills#available-string-substitutions) · L488 |
| `${CLAUDE_SKILL_DIR}` | 配置或协议成员 |  | `SKILL.md` | [官方](https://code.claude.com/docs/en/skills#available-string-substitutions) · L489 |
| `${CLAUDE_PROJECT_DIR}` | 配置或协议成员 |  | `CLAUDE_PROJECT_DIR`、`${CLAUDE_PROJECT_DIR}/.claude/hooks/helper.sh` | [官方](https://code.claude.com/docs/en/skills#available-string-substitutions) · L490 |
| `${CLAUDE_PLUGIN_ROOT}` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/skills#available-string-substitutions) · L491 |
| `${CLAUDE_PLUGIN_DATA}` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/skills#available-string-substitutions) · L492 |

### Create custom subagents > Configure subagents > Frontmatter reference

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `name` | Markdown前置配置字段 | Yes | `code-reviewer`、`reviewer-v2`、`agent_type`、`:`、`my-plugin:reviewer` | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L298 |
| `description` | Markdown前置配置字段 | Yes |  | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L299 |
| `tools` | Markdown前置配置字段 | No | `Read, Grep, Bash`、`skills`、`Skill` | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L300 |
| `disallowedTools` | Markdown前置配置字段 | No | `tools`、`Bash(git push *)` | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L301 |
| `model` | Markdown前置配置字段 | No | `sonnet`、`opus`、`haiku`、`fable`、`claude-opus-5-5`、`inherit` | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L302 |
| `permissionMode` | Markdown前置配置字段 | No | `default`、`acceptEdits`、`auto`、`dontAsk`、`bypassPermissions`、`plan`、`manual` | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L303 |
| `maxTurns` | Markdown前置配置字段 | No |  | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L304 |
| `autoCompactWindow` | Markdown前置配置字段 | No | `100000`、`1000000` | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L305 |
| `skills` | Markdown前置配置字段 | No |  | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L306 |
| `mcpServers` | Markdown前置配置字段 | No | `"slack"` | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L307 |
| `hooks` | Markdown前置配置字段 | No |  | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L308 |
| `memory` | Markdown前置配置字段 | No | `user`、`project`、`local` | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L309 |
| `background` | Markdown前置配置字段 | No | `true` | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L310 |
| `omitClaudeMd` | Markdown前置配置字段 | No | `true`、`--agent`、`agent` | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L311 |
| `effort` | Markdown前置配置字段 | No | `CLAUDE_CODE_EFFORT_LEVEL`、`low`、`medium`、`high`、`xhigh`、`max` | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L312 |
| `isolation` | Markdown前置配置字段 | No | `worktree`、`HEAD` | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L313 |
| `color` | Markdown前置配置字段 | No | `red`、`blue`、`green`、`yellow`、`purple`、`orange`、`pink`、`cyan` | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L314 |
| `initialPrompt` | Markdown前置配置字段 | No | `--agent`、`agent` | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L315 |
| `experimental` | Markdown前置配置字段 | No | `cacheTtl`、`5m`、`1h` | [官方](https://code.claude.com/docs/en/sub-agents#frontmatter-reference) · L316 |

### Create custom subagents > Configure subagents > Control subagent capabilities > Permission modes

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `default` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/sub-agents#permission-modes) · L604 |
| `acceptEdits` | 配置或协议成员 |  | `additionalDirectories` | [官方](https://code.claude.com/docs/en/sub-agents#permission-modes) · L605 |
| `auto` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/sub-agents#permission-modes) · L606 |
| `dontAsk` | 配置或协议成员 |  | `AskUserQuestion`、`requiresUserInteraction`、`ask` | [官方](https://code.claude.com/docs/en/sub-agents#permission-modes) · L607 |
| `bypassPermissions` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/sub-agents#permission-modes) · L608 |
| `plan` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/sub-agents#permission-modes) · L609 |

### Create custom subagents > Configure subagents > Define hooks for subagents > Hooks in subagent frontmatter

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `PreToolUse` | 进程内事件 |  |  | [官方](https://code.claude.com/docs/en/sub-agents#hooks-in-subagent-frontmatter) · L775 |
| `PostToolUse` | 进程内事件 |  |  | [官方](https://code.claude.com/docs/en/sub-agents#hooks-in-subagent-frontmatter) · L776 |
| `Stop` | 进程内事件 |  | `SubagentStop` | [官方](https://code.claude.com/docs/en/sub-agents#hooks-in-subagent-frontmatter) · L777 |

### Create custom subagents > Configure subagents > Define hooks for subagents > Project-level hooks for subagent events

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `SubagentStart` | 进程内事件 |  |  | [官方](https://code.claude.com/docs/en/sub-agents#project-level-hooks-for-subagent-events) · L807 |
| `SubagentStop` | 进程内事件 |  |  | [官方](https://code.claude.com/docs/en/sub-agents#project-level-hooks-for-subagent-events) · L808 |

### Output styles > Create a custom output style > Frontmatter reference

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `name` | Markdown前置配置字段 | No | `/config` | [官方](https://code.claude.com/docs/en/output-styles#frontmatter-reference) · L164 |
| `description` | Markdown前置配置字段 | No | `/config` | [官方](https://code.claude.com/docs/en/output-styles#frontmatter-reference) · L165 |
| `keep-coding-instructions` | Markdown前置配置字段 | No | `true`、`false` | [官方](https://code.claude.com/docs/en/output-styles#frontmatter-reference) · L166 |
| `force-for-plugin` | Markdown前置配置字段 | No | `true`、`outputStyle`、`false` | [官方](https://code.claude.com/docs/en/output-styles#frontmatter-reference) · L167 |

### Plugin manifest reference > Fields

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `$schema` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L126 |
| `name` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L127 |
| `displayName` | 配置或协议成员 | string | `name` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L128 |
| `version` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L129 |
| `description` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L130 |
| `author` | 配置或协议成员 | object | `name`、`email`、`url` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L131 |
| `homepage` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L132 |
| `repository` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L133 |
| `license` | 配置或协议成员 | string | `MIT`、`Apache-2.0` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L134 |
| `keywords` | 配置或协议成员 | array |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L135 |
| `metadata` | 配置或协议成员 | object |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L136 |
| `icon` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L137 |
| `documentationUrl` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L138 |
| `supportUrl` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L139 |
| `privacyPolicyUrl` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L140 |
| `termsOfServiceUrl` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L141 |
| `defaultEnabled` | 配置或协议成员 | boolean | `true` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L142 |
| `dependencies` | 配置或协议成员 | array |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L143 |
| `settings` | 配置或协议成员 | object | `agent`、`subagentStatusLine` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L144 |
| `userConfig` | 配置或协议成员 | object |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L145 |
| `types` | 配置或协议成员 | path | `.d.ts`、`$.state`、`$` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L146 |
| `channels` | 配置或协议成员 | array |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L147 |
| `skills` | 配置或协议成员 | Path, or array of paths | `<name>/SKILL.md`、`SKILL.md`、`"."`、`skills/` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L148 |
| `commands` | 配置或协议成员 | Path, array of paths, or object | `.md`、`source`、`content`、`commands/` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L149 |
| `agents` | 配置或协议成员 | Path, or array of paths | `.md`、`agents/` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L150 |
| `hooks` | 配置或协议成员 | Path, object, or array of either | `.json`、`hooks/hooks.json` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L151 |
| `mcpServers` | 配置或协议成员 | Path, object, or array of either | `.json`、`.mcpb`、`.dxt`、`.mcp.json` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L152 |
| `lspServers` | 配置或协议成员 | Path, object, or array of either | `.json`、`.lsp.json` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L153 |
| `outputStyles` | 配置或协议成员 | Path, or array of paths | `output-styles/` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L154 |
| `workflows` | 配置或协议成员 | Path, or array of paths | `.js`、`workflows/` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L155 |
| `experimental` | 配置或协议成员 | object | `themes`、`monitors`、`evals` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L156 |
| `experimental.themes` | 配置或协议成员 | Path, or array of paths | `themes/`、`themes`、`claude plugin validate` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L157 |
| `experimental.monitors` | 配置或协议成员 | Path, or inline array | `.json`、`monitors/monitors.json`、`monitors`、`claude plugin validate`、`-p` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L158 |
| `experimental.evals` | 配置或协议成员 | Path, or array of paths | `evals/`、`claude plugin eval --eval-dir` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields) · L159 |

### Plugin manifest reference > Component path forms > commands

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `source` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#commands) · L242 |
| `content` | 配置或协议成员 | string | `source` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#commands) · L243 |
| `description` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#commands) · L244 |
| `argumentHint` | 配置或协议成员 | string | `[file]` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#commands) · L245 |
| `model` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#commands) · L246 |
| `allowedTools` | 配置或协议成员 | array |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#commands) · L247 |

### Plugin manifest reference > Component path forms > lspServers

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `command` | 配置或协议成员 | Yes | `/`、`args` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#lspservers) · L330 |
| `extensionToLanguage` | 配置或协议成员 | Yes | `".go"` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#lspservers) · L331 |
| `args` | 配置或协议成员 | No |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#lspservers) · L332 |
| `transport` | 配置或协议成员 | No | `stdio`、`socket` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#lspservers) · L333 |
| `env` | 配置或协议成员 | No |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#lspservers) · L334 |
| `initializationOptions` | 配置或协议成员 | No |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#lspservers) · L335 |
| `settings` | 配置或协议成员 | No | `workspace/didChangeConfiguration` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#lspservers) · L336 |
| `workspaceFolder` | 配置或协议成员 | No |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#lspservers) · L337 |
| `startupTimeout` | 配置或协议成员 | No |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#lspservers) · L338 |
| `shutdownTimeout` | 配置或协议成员 | No |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#lspservers) · L339 |
| `requestTimeout` | 配置或协议成员 | No | `60000` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#lspservers) · L340 |
| `restartOnCrash` | 配置或协议成员 | No | `true`、`false` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#lspservers) · L341 |
| `maxRestarts` | 配置或协议成员 | No |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#lspservers) · L342 |
| `diagnostics` | 配置或协议成员 | No | `true` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#lspservers) · L343 |

### Plugin manifest reference > Component path forms > monitors

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `name` | 配置或协议成员 | Yes |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#monitors) · L369 |
| `command` | 配置或协议成员 | Yes |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#monitors) · L370 |
| `description` | 配置或协议成员 | Yes |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#monitors) · L371 |
| `when` | 配置或协议成员 | No | `"always"`、`"on-skill-invoke:<skill>"` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#monitors) · L372 |

### Plugin manifest reference > User configuration

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `type` | 配置或协议成员 | Yes | `string`、`number`、`boolean`、`directory`、`file` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#user-configuration) · L433 |
| `title` | 配置或协议成员 | Yes |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#user-configuration) · L434 |
| `description` | 配置或协议成员 | Yes |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#user-configuration) · L435 |
| `required` | 配置或协议成员 | No | `true` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#user-configuration) · L436 |
| `default` | 配置或协议成员 | No |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#user-configuration) · L437 |
| `options` | 配置或协议成员 | No | `string`、`/config` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#user-configuration) · L438 |
| `multiple` | 配置或协议成员 | No | `string` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#user-configuration) · L439 |
| `sensitive` | 配置或协议成员 | No | `true`、`settings.json` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#user-configuration) · L440 |
| `min, max` | 配置或协议成员 | No | `number` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#user-configuration) · L441 |

### Plugin manifest reference > User configuration > Fields that run through a shell

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `Shell-form hook commands` | 配置或协议成员 |  | `args`、`CLAUDE_PLUGIN_OPTION_<KEY>` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields-that-run-through-a-shell) · L508 |
| `Monitor commands` | 配置或协议成员 |  | `CLAUDE_PLUGIN_OPTION_<KEY>` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields-that-run-through-a-shell) · L509 |
| `headersHelper` | 配置或协议成员 |  | `CLAUDE_PLUGIN_ROOT`、`CLAUDE_CODE_MCP_SERVER_NAME`、`CLAUDE_CODE_MCP_SERVER_URL` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#fields-that-run-through-a-shell) · L510 |

### Plugin manifest reference > Channels

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `server` | 配置或协议成员 | Yes | `mcpServers` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#channels) · L520 |
| `displayName` | 配置或协议成员 | No |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#channels) · L521 |
| `userConfig` | 配置或协议成员 | No | `userConfig`、`${user_config.KEY}`、`env` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#channels) · L522 |

### Plugin manifest reference > Environment variables

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `${CLAUDE_PLUGIN_ROOT}` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#environment-variables) · L558 |
| `${CLAUDE_PLUGIN_DATA}` | 配置或协议成员 |  | `~/.claude/plugins/data/<id>/`、`<id>`、`_`、`-`、`node_modules` | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#environment-variables) · L559 |
| `${CLAUDE_PROJECT_DIR}` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/plugins/manifest-reference#environment-variables) · L560 |

### Marketplace reference > Top-level fields

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `name` | 配置或协议成员 | string | `.`、`_`、`-`、`..`、`claude plugin validate`、`@`、`my-plugin@my-marketplace` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#top-level-fields) · L64 |
| `owner` | 配置或协议成员 | object | `name`、`email`、`url` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#top-level-fields) · L65 |
| `plugins` | 配置或协议成员 | array |  | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#top-level-fields) · L66 |
| `$schema` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#top-level-fields) · L67 |
| `description` | 配置或协议成员 | string | `claude plugin validate` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#top-level-fields) · L68 |
| `version` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#top-level-fields) · L69 |
| `metadata.description, metadata.version` | 配置或协议成员 | string | `description`、`version` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#top-level-fields) · L70 |
| `metadata.pluginRoot` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#top-level-fields) · L71 |
| `forceRemoveDeletedPlugins` | 配置或协议成员 | boolean | `true`、`plugins` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#top-level-fields) · L72 |
| `allowCrossMarketplaceDependenciesOn` | 配置或协议成员 | array |  | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#top-level-fields) · L73 |
| `renames` | 配置或协议成员 | object | `name`、`null` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#top-level-fields) · L74 |

### Marketplace reference > Plugin entries

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `name` | 配置或协议成员 | string | `.`、`_`、`-`、`claude plugin validate`、`@`、`plugin.json`、`name` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#plugin-entries) · L86 |
| `source` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#plugin-entries) · L87 |
| `description` | 配置或协议成员 | string | `/plugin` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#plugin-entries) · L88 |
| `version` | 配置或协议成员 | string | `plugin.json`、`version`、`claude plugin validate` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#plugin-entries) · L89 |
| `category` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#plugin-entries) · L90 |
| `tags` | 配置或协议成员 | array |  | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#plugin-entries) · L91 |
| `strict` | 配置或协议成员 | boolean | `true`、`plugin.json` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#plugin-entries) · L92 |
| `relevance` | 配置或协议成员 | object |  | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#plugin-entries) · L93 |
| `dependencies` | 配置或协议成员 | array | `"name"`、`"name@marketplace"` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#plugin-entries) · L94 |
| `defaultEnabled` | 配置或协议成员 | boolean | `true`、`enabledPlugins`、`plugin.json` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#plugin-entries) · L95 |
| `displayName` | 配置或协议成员 | string | `plugin.json`、`name` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#plugin-entries) · L96 |
| `metadata` | 配置或协议成员 | object |  | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#plugin-entries) · L97 |
| `headers` | 配置或协议成员 | object | `headers` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#plugin-entries) · L98 |
| `headersHelper` | 配置或协议成员 | string | `"strict": false` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#plugin-entries) · L99 |

### Marketplace reference > Marketplace sources > Fields by type

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `url` | 配置或协议成员 |  | `url`、`marketplace.json` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#fields-by-type) · L403 |
| `headers` | 配置或协议成员 |  | `url` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#fields-by-type) · L405 |
| `headersHelper` | 配置或协议成员 |  | `url`、`headers` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#fields-by-type) · L406 |
| `repo` | 配置或协议成员 |  | `github`、`marketplace add`、`extraKnownMarketplaces`、`repo`、`owner/*`、`owner/repo` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#fields-by-type) · L407 |
| `ref` | 配置或协议成员 |  | `github`、`git` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#fields-by-type) · L408 |
| `path` | 配置或协议成员 |  | `github`、`git`、`.claude-plugin/marketplace.json` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#fields-by-type) · L409 |
| `sparsePaths` | 配置或协议成员 |  | `github`、`git`、`[".claude-plugin", "plugins"]`、`claude plugin marketplace add --sparse` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#fields-by-type) · L412 |
| `skipLfs` | 配置或协议成员 |  | `github`、`git` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#fields-by-type) · L413 |
| `name` | 配置或协议成员 |  | `settings`、`extraKnownMarketplaces` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#fields-by-type) · L414 |
| `plugins` | 配置或协议成员 |  | `settings`、`name`、`source`、`description`、`version`、`strict`、`headers`、`headersHelper` | [官方](https://code.claude.com/docs/en/plugins/marketplace-reference#fields-by-type) · L415 |

### Mods reference > Events > Tools

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `tool.call` | 进程内事件 |  | `next(e)`、`{ deny: reason }`、`{ result }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#tools) · L58 |
| `tool.check` | 进程内事件 |  | `tool.call`、`PreToolUse`、`next(e)`、`{ decision }`、`decision`、`allow`、`ask`、`deny`、`reason` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#tools) · L59 |
| `tool.describe` | 进程内事件 |  | `e.description`、`{ description }`、`isDeferred`、`true`、`false` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#tools) · L60 |

### Mods reference > Events > Prompts and what Claude reads

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `prompt.submit` | 进程内事件 |  | `next({ ...e, text })`、`next({ ...e, context })`、`{ drop: reason }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#prompts-and-what-claude-reads) · L83 |
| `prompt.fill, prompt.suggest` | 进程内事件 |  | `next(e)` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#prompts-and-what-claude-reads) · L84 |
| `prompt.edit` | 进程内事件 |  | `next(e)` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#prompts-and-what-claude-reads) · L85 |
| `prompt.autocomplete` | 进程内事件 |  | `e.token`、`{ suggestions }`、`{ text, label, description }`、`text` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#prompts-and-what-claude-reads) · L86 |
| `prompt.compose` | 进程内事件 |  | `{ sections }`、`{ id, text, scope }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#prompts-and-what-claude-reads) · L87 |
| `prompt.section` | 进程内事件 |  | `e.name`、`id`、`prompt.compose`、`{ text }`、`{ text: null }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#prompts-and-what-claude-reads) · L88 |
| `prompt.context` | 进程内事件 |  | `{ blocks }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#prompts-and-what-claude-reads) · L89 |
| `prompt.attachment` | 进程内事件 |  | `e.type`、`e.detail`、`{ text }`、`{ text: null }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#prompts-and-what-claude-reads) · L90 |
| `prompt.mention` | 进程内事件 |  | `next({ ...e, path })`、`{ deny: reason }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#prompts-and-what-claude-reads) · L91 |
| `skill.prompt` | 进程内事件 |  | `{ text }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#prompts-and-what-claude-reads) · L92 |
| `attribution.text` | 进程内事件 |  | `{ text }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#prompts-and-what-claude-reads) · L93 |

### Mods reference > Events > Prompts and what Claude reads > Source and frontmatter fields on skill.prompt

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `e.source` | 配置或协议成员 | string | `policySettings`、`userSettings`、`projectSettings`、`plugin`、`mcp`、`syncedSkills`、`built-in` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#source-and-frontmatter-fields-on-skillprompt) · L101 |
| `e.pluginName` | 配置或协议成员 | string | `e.source`、`plugin` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#source-and-frontmatter-fields-on-skillprompt) · L102 |
| `e.path` | 配置或协议成员 | string | `SKILL.md`、`.md` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#source-and-frontmatter-fields-on-skillprompt) · L103 |
| `e.frontmatter` | 配置或协议成员 | object |  | [官方](https://code.claude.com/docs/en/plugins/mods/reference#source-and-frontmatter-fields-on-skillprompt) · L104 |
| `e.frontmatterProblem` | 配置或协议成员 | string | `e.frontmatter`、`is a list or a single value, not a table` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#source-and-frontmatter-fields-on-skillprompt) · L105 |

### Mods reference > Events > Commands and configuration

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `command.run` | 进程内事件 |  | `{ text }`、`{}`、`next(e)` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#commands-and-configuration) · L115 |
| `command.describe` | 进程内事件 |  | `{ description, argumentHint, isHidden }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#commands-and-configuration) · L116 |
| `config.set` | 进程内事件 |  | `/config`、`next({ ...e, value })`、`{ deny: reason }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#commands-and-configuration) · L117 |
| `config.describe` | 进程内事件 |  | `/config`、`{ label, description, isHidden }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#commands-and-configuration) · L118 |
| `settings.read` | 进程内事件 |  | `$.settings.read`、`e.layers`、`next(e)`、`{ value }`、`{ deny: reason }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#commands-and-configuration) · L119 |

### Mods reference > Events > Turns

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `turn.start` | 进程内事件 |  | `next(e)` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#turns) · L132 |
| `turn.step` | 进程内事件 |  | `yield* next(e)`、`next({ ...e, model })`、`next({ ...e, effort })` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#turns) · L133 |
| `turn.complete` | 进程内事件 |  | `next(e)`、`{ text }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#turns) · L134 |

### Mods reference > Events > Session

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session.start` | 进程内事件 |  | `/clear`、`/resume`、`/branch`、`next(e)` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#session) · L142 |
| `session.end` | 进程内事件 |  | `/clear`、`/resume`、`/branch`、`e.reason`、`clear`、`resume`、`logout`、`prompt_input_exit`、`other`、`next(e)` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#session) · L143 |
| `session.compact` | 进程内事件 |  | `{ skip: reason }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#session) · L144 |
| `session.receive, session.send` | 进程内事件 |  | `{ consumed: reason }`、`receive`、`{ isDelivered: false, reason }`、`send` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#session) · L145 |
| `session.append` | 进程内事件 |  | `next({ ...e, message })`、`message.content`、`content`、`tool_result` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#session) · L146 |
| `session.attach, session.detach` | 进程内事件 |  | `next(e)` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#session) · L147 |
| `session.measure` | 进程内事件 |  | `next(e)` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#session) · L148 |

### Mods reference > Events > Subagents

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `agent.offer` | 进程内事件 |  | `{ isOffered: false }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#subagents) · L156 |
| `agent.spawn` | 进程内事件 |  | `e.isTeammate`、`true`、`e.resume`、`next({ ...e, model })`、`{ deny: reason }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#subagents) · L157 |

### Mods reference > Events > Interface

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `ui.render` | 进程内事件 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/reference#interface) · L173 |
| `ui.resolve` | 进程内事件 |  | `$.ui.resolve(e)` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#interface) · L174 |
| `ui.press, ui.input, ui.select` | 进程内事件 |  | `Button`、`Input`、`Select` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#interface) · L175 |
| `ui.focus, ui.scroll` | 进程内事件 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/reference#interface) · L176 |
| `ui.close` | 进程内事件 |  | `e.id`、`e.origin.kind`、`plugin`、`person`、`unload` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#interface) · L177 |
| `ui.message` | 进程内事件 |  | `Client` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#interface) · L178 |
| `ui.fault` | 进程内事件 |  | `Client`、`e.phase`、`load`、`render`、`run`、`e.reason` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#interface) · L179 |

### Mods reference > Events > Other mods

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `plugin.register` | 进程内事件 |  | `e.uses`、`claude plugin validate`、`$.`、`fs.read`、`{ refuse: reason }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#other-mods) · L187 |
| `engine.create` | 进程内事件 |  | `user` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#other-mods) · L188 |

### Mods reference > Events > Telemetry

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `telemetry.log, telemetry.mark` | 进程内事件 |  | `{ to: 'collector' }`、`on('telemetry.log', { to: 'collector' }, hook)`、`claude plugin validate`、`*`、`next(e)`、`{ deny: reason }` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#telemetry) · L198 |

### Mods reference > Render sites

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `Pane` | 界面扩展结构 |  | `title`、`isFocused`、`bodyColumns`、`placement`、`scroll`、`view`、`id` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#render-sites) · L244 |
| `AbovePrompt` | 界面扩展结构 |  | `hasSurvey`、`isWorking`、`maxRows`、`bodyColumns`、`scroll`、`view` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#render-sites) · L245 |
| `UserMessage` | 界面扩展结构 |  | `text`、`origin`、`isExpanded`、`task`、`from` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#render-sites) · L246 |
| `AssistantMessage` | 界面扩展结构 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/reference#render-sites) · L247 |
| `ToolUse, ToolResult, ToolGroup` | 界面扩展结构 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/reference#render-sites) · L248 |
| `CommandOutput` | 界面扩展结构 |  | `command`、`text` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#render-sites) · L249 |
| `AskUserQuestion` | 界面扩展结构 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/reference#render-sites) · L250 |
| `ToolProgress` | 界面扩展结构 |  | `kind` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#render-sites) · L251 |
| `Spinner` | 界面扩展结构 |  | `word`、`message`、`suffix`、`mode` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#render-sites) · L252 |
| `TurnDuration` | 界面扩展结构 |  | `word`、`durationMs` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#render-sites) · L253 |
| `InfoNotice` | 界面扩展结构 |  | `text`、`command` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#render-sites) · L254 |
| `SessionMode` | 界面扩展结构 |  | `modes` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#render-sites) · L255 |
| `PromptHint` | 界面扩展结构 |  | `isDraft`、`isWorking`、`hint` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#render-sites) · L256 |

### Mods reference > Elements

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `Box` | 界面扩展结构 |  | `key`、`gap`、`padding`、`margin`、`width`、`height`、`minWidth`、`minHeight`、`borderStyle`、`borderColor` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#elements) · L274 |
| `Text` | 界面扩展结构 |  | `color`、`backgroundColor`、`bold`、`italic`、`underline`、`strikethrough`、`dimColor`、`inverse`、`wrap`、`size` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#elements) · L275 |
| `Button` | 界面扩展结构 |  | `key`、`label`、`children`、`onPress`、`hotkey`、`plain`、`dimColor`、`autoFocus`、`action`、`variant` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#elements) · L276 |
| `Link` | 界面扩展结构 |  | `href`、`label` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#elements) · L277 |
| `Code` | 界面扩展结构 |  | `source`、`language`、`path`、`startLine`、`format`、`wrap` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#elements) · L278 |
| `Markdown` | 界面扩展结构 |  | `text`、`key`、`dimColor`、`onLinkPress`、`pressableLinks` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#elements) · L279 |
| `Input` | 界面扩展结构 |  | `key`、`label`、`placeholder`、`value`、`submitLabel`、`rows`、`onSubmit`、`onInput`、`autoFocus` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#elements) · L280 |
| `Select` | 界面扩展结构 |  | `key`、`label`、`options`、`value`、`onSelect`、`autoFocus` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#elements) · L281 |
| `Svg` | 界面扩展结构 |  | `source`、`alt`、`width`、`height`、`isInteractive` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#elements) · L282 |
| `Client` | 界面扩展结构 |  | `module`、`key`、`props`、`width`、`height`、`flexGrow` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#elements) · L283 |
| `Raster` | 界面扩展结构 |  | `key`、`columns`、`rows`、`cells` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#elements) · L284 |
| `Image` | 界面扩展结构 |  | `key`、`source`、`columns`、`rows`、`alt` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#elements) · L285 |

### Mods reference > Elements > Text typography props

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `size` | 界面扩展结构 |  | `'caption'`、`'footnote'`、`'body'`、`'heading'`、`'title'` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#text-typography-props) · L359 |
| `weight` | 界面扩展结构 |  | `'regular'`、`'medium'`、`'semibold'`、`'bold'`、`semibold`、`bold` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#text-typography-props) · L360 |
| `mono` | 界面扩展结构 |  | `true` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#text-typography-props) · L361 |
| `tabular` | 界面扩展结构 |  | `true` | [官方](https://code.claude.com/docs/en/plugins/mods/reference#text-typography-props) · L362 |

### Use the mods API > Send and receive messages between sessions

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `session.receive` | 进程内事件 |  | `e.text`、`e.origin.kind`、`peer`、`peer-send-message`、`task-notification`、`scheduled-trigger`、`{ consumed: reason }` | [官方](https://code.claude.com/docs/en/plugins/mods/api#send-and-receive-messages-between-sessions) · L401 |
| `session.send` | 进程内事件 |  | `e.to`、`e.text`、`e.origin.kind`、`model`、`plugin` | [官方](https://code.claude.com/docs/en/plugins/mods/api#send-and-receive-messages-between-sessions) · L402 |

### Use the mods API > Reach files, processes, and the network

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `$.fs` | 配置或协议成员 |  | `read(path)`、`write(path, text)`、`exists(path)`、`stat(path)`、`list(path)` | [官方](https://code.claude.com/docs/en/plugins/mods/api#reach-files-processes-and-the-network) · L414 |
| `$.process` | 配置或协议成员 |  | `run(['git', 'status'])`、`spawn` | [官方](https://code.claude.com/docs/en/plugins/mods/api#reach-files-processes-and-the-network) · L415 |
| `$.http` | 配置或协议成员 |  | `fetch(url, init)`、`http`、`https`、`{ status, ok, headers, text }` | [官方](https://code.claude.com/docs/en/plugins/mods/api#reach-files-processes-and-the-network) · L416 |
| `$.store` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/api#reach-files-processes-and-the-network) · L417 |
| `$.env` | 配置或协议成员 |  | `get`、`set` | [官方](https://code.claude.com/docs/en/plugins/mods/api#reach-files-processes-and-the-network) · L418 |
| `$.settings` | 配置或协议成员 |  | `read()`、`{ source }`、`{ key }` | [官方](https://code.claude.com/docs/en/plugins/mods/api#reach-files-processes-and-the-network) · L419 |
| `$.session` | 配置或协议成员 |  | `messages()`、`{ role, text, toolUses }`、`usage()` | [官方](https://code.claude.com/docs/en/plugins/mods/api#reach-files-processes-and-the-network) · L420 |
| `$.mcp` | 配置或协议成员 |  | `call` | [官方](https://code.claude.com/docs/en/plugins/mods/api#reach-files-processes-and-the-network) · L421 |

### React to events with a mod > Hook what Claude is doing > Follow a turn

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `turn.start` | 进程内事件 |  | `e.turnId` | [官方](https://code.claude.com/docs/en/plugins/mods/events#follow-a-turn) · L290 |
| `turn.step` | 进程内事件 |  | `e.agentId`、`next({ ...e, model })` | [官方](https://code.claude.com/docs/en/plugins/mods/events#follow-a-turn) · L291 |
| `turn.complete` | 进程内事件 |  | `e.isAborted`、`true`、`e.answer`、`e.durationMs`、`e.usage`、`e.agentId`、`text`、`{ text: 'Done in 12 seconds' }` | [官方](https://code.claude.com/docs/en/plugins/mods/events#follow-a-turn) · L292 |

### React to events with a mod > Hook what Claude is doing > Change or refuse a settings read > What a settings.read hook receives

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `e.layers` | 配置或协议成员 | array | `{ source, settings }`、`plugin`、`user`、`project`、`local`、`flag`、`policy`、`claude plugin test` | [官方](https://code.claude.com/docs/en/plugins/mods/events#what-a-settingsread-hook-receives) · L338 |
| `e.source` | 配置或协议成员 | string | `$.settings.read({ source: 'policy' })`、`e.layers` | [官方](https://code.claude.com/docs/en/plugins/mods/events#what-a-settingsread-hook-receives) · L339 |

### Draw in the interface with a mod > Pick where to draw > Change what Claude Code already draws

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `UserMessage, AssistantMessage` | 界面扩展结构 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/interface#change-what-claude-code-already-draws) · L206 |
| `ToolUse, ToolResult, ToolGroup` | 界面扩展结构 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/interface#change-what-claude-code-already-draws) · L207 |
| `CommandOutput` | 界面扩展结构 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/interface#change-what-claude-code-already-draws) · L208 |
| `AskUserQuestion` | 界面扩展结构 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/interface#change-what-claude-code-already-draws) · L209 |
| `Spinner, ToolProgress, TurnDuration` | 界面扩展结构 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/interface#change-what-claude-code-already-draws) · L210 |
| `InfoNotice, SessionMode, PromptHint` | 界面扩展结构 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/interface#change-what-claude-code-already-draws) · L211 |

### Draw in the interface with a mod > Pick where to draw > Open a pane at the right time

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `title` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/interface#open-a-pane-at-the-right-time) · L304 |
| `focus` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/interface#open-a-pane-at-the-right-time) · L305 |
| `closeOnEscape` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/interface#open-a-pane-at-the-right-time) · L306 |
| `holdToasts` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/interface#open-a-pane-at-the-right-time) · L307 |
| `rows` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/interface#open-a-pane-at-the-right-time) · L308 |
| `columns` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/interface#open-a-pane-at-the-right-time) · L309 |

### Draw in the interface with a mod > Build a tree from elements

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `Box` | 界面扩展结构 |  | `flexDirection`、`borderStyle`、`width`、`columnGap`、`padding`、`'xs'`、`'xl'` | [官方](https://code.claude.com/docs/en/plugins/mods/interface#build-a-tree-from-elements) · L430 |
| `Text` | 界面扩展结构 |  | `color`、`bold`、`dimColor`、`italic`、`wrap`、`weight`、`'red'`、`'wrap'`、`'truncate'`、`'truncate-start'` | [官方](https://code.claude.com/docs/en/plugins/mods/interface#build-a-tree-from-elements) · L431 |
| `Button` | 界面扩展结构 |  | `onPress` | [官方](https://code.claude.com/docs/en/plugins/mods/interface#build-a-tree-from-elements) · L432 |
| `Link, Code, Markdown` | 界面扩展结构 |  | `href`、`label`、`Markdown`、`text`、`children`、`key`、`onLinkPress` | [官方](https://code.claude.com/docs/en/plugins/mods/interface#build-a-tree-from-elements) · L433 |
| `Input, Select` | 界面扩展结构 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/interface#build-a-tree-from-elements) · L434 |
| `Svg` | 界面扩展结构 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/interface#build-a-tree-from-elements) · L435 |
| `Client` | 界面扩展结构 |  | `ui.message`、`ui.fault` | [官方](https://code.claude.com/docs/en/plugins/mods/interface#build-a-tree-from-elements) · L436 |
| `Raster, Image` | 界面扩展结构 |  |  | [官方](https://code.claude.com/docs/en/plugins/mods/interface#build-a-tree-from-elements) · L437 |

### Draw in the interface with a mod > Respond to presses and typing > Take typed input and draw a row for each item

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `label` | 事件输入字段 |  | `Note`、`: ` | [官方](https://code.claude.com/docs/en/plugins/mods/interface#take-typed-input-and-draw-a-row-for-each-item) · L681 |
| `placeholder` | 事件输入字段 |  | `Type a note and press Enter` | [官方](https://code.claude.com/docs/en/plugins/mods/interface#take-typed-input-and-draw-a-row-for-each-item) · L682 |
| `value` | 事件输入字段 |  | `''` | [官方](https://code.claude.com/docs/en/plugins/mods/interface#take-typed-input-and-draw-a-row-for-each-item) · L683 |
| `submitLabel` | 事件输入字段 |  | `add`、`⏎` | [官方](https://code.claude.com/docs/en/plugins/mods/interface#take-typed-input-and-draw-a-row-for-each-item) · L684 |

### Channels reference > Server options

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `capabilities.experimental['claude/channel']` | 配置或协议成员 | object | `object`、`{}` | [官方](https://code.claude.com/docs/en/channels-reference#server-options) · L198 |
| `capabilities.experimental['claude/channel/permission']` | 配置或协议成员 | object | `object`、`false`、`{}` | [官方](https://code.claude.com/docs/en/channels-reference#server-options) · L199 |
| `capabilities.tools` | 配置或协议成员 | object | `object`、`{}` | [官方](https://code.claude.com/docs/en/channels-reference#server-options) · L200 |
| `instructions` | 配置或协议成员 | string | `string`、`<channel>`、`chat_id` | [官方](https://code.claude.com/docs/en/channels-reference#server-options) · L201 |

### Channels reference > Notification format

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `content` | 配置或协议成员 | string | `string`、`<channel>` | [官方](https://code.claude.com/docs/en/channels-reference#notification-format) · L227 |
| `meta` | 配置或协议成员 | Record | `Record<string, string>`、`<channel>` | [官方](https://code.claude.com/docs/en/channels-reference#notification-format) · L228 |

### Channels reference > Relay permission prompts > Permission request fields

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `request_id` | 配置或协议成员 |  | `a`、`z`、`l`、`1`、`I` | [官方](https://code.claude.com/docs/en/channels-reference#permission-request-fields) · L463 |
| `tool_name` | 配置或协议成员 |  | `Bash`、`Write` | [官方](https://code.claude.com/docs/en/channels-reference#permission-request-fields) · L464 |
| `description` | 配置或协议成员 |  | `Run shell command`、`input_preview` | [官方](https://code.claude.com/docs/en/channels-reference#permission-request-fields) · L465 |
| `input_preview` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/channels-reference#permission-request-fields) · L466 |

### channels-reference > Example: build a webhook receiver

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `mcpServers` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/channels-reference#example-build-a-webhook-receiver) · L121 |
| `mcpServers.webhook` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/channels-reference#example-build-a-webhook-receiver) · L121 |
| `mcpServers.webhook.command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/channels-reference#example-build-a-webhook-receiver) · L121 |
| `mcpServers.webhook.args` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/channels-reference#example-build-a-webhook-receiver) · L121 |

### Launch sessions from links > Build a link

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `q` | 配置或协议成员 |  | `%0A` | [官方](https://code.claude.com/docs/en/deep-links#build-a-link) · L55 |
| `cwd` | 配置或协议成员 |  | `..` | [官方](https://code.claude.com/docs/en/deep-links#build-a-link) · L56 |
| `repo` | 配置或协议成员 |  | `owner/name` | [官方](https://code.claude.com/docs/en/deep-links#build-a-link) · L57 |

### Customize your status line > Available data

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `model.id, model.display_name` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L174 |
| `cwd, workspace.current_dir` | 配置或协议成员 |  | `workspace.current_dir`、`workspace.project_dir` | [官方](https://code.claude.com/docs/en/statusline#available-data) · L175 |
| `workspace.project_dir` | 配置或协议成员 |  | `cwd` | [官方](https://code.claude.com/docs/en/statusline#available-data) · L176 |
| `workspace.added_dirs` | 配置或协议成员 |  | `/add-dir`、`--add-dir` | [官方](https://code.claude.com/docs/en/statusline#available-data) · L177 |
| `workspace.git_worktree` | 配置或协议成员 |  | `git worktree add`、`worktree.*` | [官方](https://code.claude.com/docs/en/statusline#available-data) · L178 |
| `workspace.repo.host, workspace.repo.owner, workspace.repo.name` | 配置或协议成员 |  | `origin`、`"github.com"`、`"anthropics"`、`"claude-code"`、`owner`、`"group/subgroup"`、`workspace.repo` | [官方](https://code.claude.com/docs/en/statusline#available-data) · L179 |
| `cost.total_cost_usd` | 配置或协议成员 |  | `modelPricing`、`/clear` | [官方](https://code.claude.com/docs/en/statusline#available-data) · L180 |
| `cost.total_duration_ms` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L181 |
| `cost.total_api_duration_ms` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L182 |
| `cost.total_lines_added, cost.total_lines_removed` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L183 |
| `context_window.total_input_tokens, context_window.total_output_tokens` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L184 |
| `context_window.context_window_size` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L185 |
| `context_window.used_percentage` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L186 |
| `context_window.remaining_percentage` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L187 |
| `context_window.current_usage` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L188 |
| `exceeds_200k_tokens` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L189 |
| `fast_mode` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L190 |
| `effort.level` | 配置或协议成员 |  | `low`、`medium`、`high`、`xhigh`、`max`、`ultrathink`、`CLAUDE_CODE_EFFORT_LEVEL` | [官方](https://code.claude.com/docs/en/statusline#available-data) · L191 |
| `thinking.enabled` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L192 |
| `rate_limits.five_hour.used_percentage, rate_limits.seven_day.used_percentage` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L193 |
| `rate_limits.five_hour.resets_at, rate_limits.seven_day.resets_at` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L194 |
| `rate_limits.spend_limit.used_percentage, rate_limits.spend_limit.resets_at` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L195 |
| `rate_limits.spend_limit.used_usd, rate_limits.spend_limit.limit_usd, rate_limits.spend_limit.period` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L196 |
| `prompt_cache` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L197 |
| `session_id` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L198 |
| `session_name` | 配置或协议成员 |  | `--name`、`/rename`、`my-app-3f` | [官方](https://code.claude.com/docs/en/statusline#available-data) · L199 |
| `prompt_id` | 配置或协议成员 |  | `prompt.id` | [官方](https://code.claude.com/docs/en/statusline#available-data) · L200 |
| `transcript_path` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L201 |
| `version` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L202 |
| `output_style.name` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L203 |
| `vim.mode` | 配置或协议成员 |  | `NORMAL`、`INSERT`、`VISUAL`、`VISUAL LINE` | [官方](https://code.claude.com/docs/en/statusline#available-data) · L204 |
| `agent.name` | 配置或协议成员 |  | `--agent` | [官方](https://code.claude.com/docs/en/statusline#available-data) · L205 |
| `pr.number, pr.url` | 配置或协议成员 |  | `pr.number` | [官方](https://code.claude.com/docs/en/statusline#available-data) · L206 |
| `pr.review_state` | 配置或协议成员 |  | `approved`、`pending`、`changes_requested`、`draft`、`pr` | [官方](https://code.claude.com/docs/en/statusline#available-data) · L207 |
| `pr.kind` | 配置或协议成员 |  | `mr`、`pr`、`review_state`、`approved`、`pending`、`draft` | [官方](https://code.claude.com/docs/en/statusline#available-data) · L208 |
| `worktree.name` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L209 |
| `worktree.path` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L210 |
| `worktree.branch` | 配置或协议成员 |  | `"worktree-my-feature"` | [官方](https://code.claude.com/docs/en/statusline#available-data) · L211 |
| `worktree.original_cwd` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L212 |
| `worktree.original_branch` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#available-data) · L213 |

### Customize your status line > Available data > Prompt cache fields

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `warm` | 配置或协议成员 |  | `false`、`caching_observed`、`true` | [官方](https://code.claude.com/docs/en/statusline#prompt-cache-fields) · L395 |
| `caching_observed` | 配置或协议成员 |  | `false` | [官方](https://code.claude.com/docs/en/statusline#prompt-cache-fields) · L396 |
| `ttl` | 配置或协议成员 |  | `"5m"`、`"1h"` | [官方](https://code.claude.com/docs/en/statusline#prompt-cache-fields) · L397 |
| `expires_at` | 配置或协议成员 |  | `null` | [官方](https://code.claude.com/docs/en/statusline#prompt-cache-fields) · L398 |
| `requests` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#prompt-cache-fields) · L399 |
| `misses` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#prompt-cache-fields) · L400 |
| `expected_rebuilds` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#prompt-cache-fields) · L401 |
| `hit_ratio` | 配置或协议成员 |  | `null` | [官方](https://code.claude.com/docs/en/statusline#prompt-cache-fields) · L402 |
| `cache_write_tokens` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#prompt-cache-fields) · L403 |
| `miss_recache_tokens` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#prompt-cache-fields) · L404 |
| `last_miss_at` | 配置或协议成员 |  | `null` | [官方](https://code.claude.com/docs/en/statusline#prompt-cache-fields) · L405 |
| `last_miss_cause` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/statusline#prompt-cache-fields) · L406 |
| `miss_causes` | 配置或协议成员 |  | `last_miss_cause` | [官方](https://code.claude.com/docs/en/statusline#prompt-cache-fields) · L407 |
| `recache_tokens_if_cold` | 配置或协议成员 |  | `null` | [官方](https://code.claude.com/docs/en/statusline#prompt-cache-fields) · L408 |

### Customize your status line > Subagent status lines > Task fields

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `id` | 配置或协议成员 | string | `id` | [官方](https://code.claude.com/docs/en/statusline#task-fields) · L1113 |
| `name` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/statusline#task-fields) · L1114 |
| `type` | 配置或协议成员 | string | `local_agent` | [官方](https://code.claude.com/docs/en/statusline#task-fields) · L1115 |
| `agentType` | 配置或协议成员 | string | `Explore`、`code-reviewer`、`agent_type` | [官方](https://code.claude.com/docs/en/statusline#task-fields) · L1116 |
| `status` | 配置或协议成员 | string | `running`、`completed`、`failed`、`killed` | [官方](https://code.claude.com/docs/en/statusline#task-fields) · L1117 |
| `description` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/statusline#task-fields) · L1118 |
| `label` | 配置或协议成员 | string | `description` | [官方](https://code.claude.com/docs/en/statusline#task-fields) · L1119 |
| `startTime` | 配置或协议成员 | number |  | [官方](https://code.claude.com/docs/en/statusline#task-fields) · L1120 |
| `model` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/statusline#task-fields) · L1121 |
| `effort` | 配置或协议成员 | string | `low`、`medium`、`high`、`xhigh`、`max` | [官方](https://code.claude.com/docs/en/statusline#task-fields) · L1122 |
| `contextWindowSize` | 配置或协议成员 | number | `model`、`context_window.context_window_size`、`tokenCount` | [官方](https://code.claude.com/docs/en/statusline#task-fields) · L1123 |
| `tokenCount` | 配置或协议成员 | number |  | [官方](https://code.claude.com/docs/en/statusline#task-fields) · L1124 |
| `tokenSamples` | 配置或协议成员 | array | `tokenCount` | [官方](https://code.claude.com/docs/en/statusline#task-fields) · L1125 |
| `cwd` | 配置或协议成员 | string |  | [官方](https://code.claude.com/docs/en/statusline#task-fields) · L1126 |

### Self-hosted environments reference > Prometheus metrics

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `claude_code_self_hosted_runner_info{runner_id,version,client_label}` | 监控指标 |  | `1` | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L168 |
| `claude_code_self_hosted_runner_capacity` | 监控指标 |  | `--capacity` | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L169 |
| `claude_code_self_hosted_runner_active_sessions` | 监控指标 |  |  | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L170 |
| `claude_code_self_hosted_runner_locked_account{email}` | 监控指标 |  | `act.email`、`metric_relabel_configs` | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L171 |
| `claude_code_self_hosted_runner_last_poll_age_seconds` | 监控指标 |  |  | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L172 |
| `claude_code_self_hosted_runner_poll_errors_total{error_kind}` | 监控指标 |  | `transport`、`timeout`、`5xx`、`429`、`4xx`、`rate(...[5m]) > 0` | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L173 |
| `claude_code_self_hosted_runner_sessions_started_total{client_platform}` | 监控指标 |  | `web_claude_ai`、`ios`、`android`、`desktop_app`、`claude_code_cli`、`unknown`、`claude_in_slack`、`claude-in-slack`、`{client_platform=~"claude[-_]in[-_]slack"}`、`sum()` | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L174 |
| `claude_code_self_hosted_runner_sessions_completed_total{client_platform}` | 监控指标 |  |  | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L175 |
| `claude_code_self_hosted_runner_sessions_failed_total{client_platform}` | 监控指标 |  |  | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L176 |
| `claude_code_self_hosted_runner_sessions_interrupted_total{client_platform}` | 监控指标 |  |  | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L177 |
| `claude_code_self_hosted_runner_initializing_sessions` | 监控指标 |  |  | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L178 |
| `claude_code_self_hosted_runner_session_init_duration_seconds` | 监控指标 |  |  | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L179 |
| `claude_code_self_hosted_runner_session_init_errors_total` | 监控指标 |  |  | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L180 |
| `claude_code_self_hosted_runner_session_start_hook_errors_total` | 监控指标 |  | `SessionStart` | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L181 |
| `claude_code_self_hosted_runner_session_idle_seconds{session_id,client_platform}` | 监控指标 |  |  | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L182 |
| `claude_code_self_hosted_orchestrator_info{version,pool_id,orchestrator_uuid,hostname}` | 监控指标 |  | `1` | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L188 |
| `claude_code_self_hosted_orchestrator_connected` | 监控指标 |  | `1`、`0` | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L189 |
| `claude_code_self_hosted_orchestrator_last_poll_age_seconds` | 监控指标 |  | `connected`、`--hook-timeout` | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L190 |
| `claude_code_self_hosted_orchestrator_poll_errors_total{error_kind}` | 监控指标 |  | `transport`、`timeout`、`5xx`、`429`、`4xx`、`rate(...[5m]) > 0` | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L191 |
| `claude_code_self_hosted_orchestrator_queue_pending_sessions` | 监控指标 |  |  | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L192 |
| `claude_code_self_hosted_orchestrator_queue_backing_off_sessions` | 监控指标 |  |  | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L193 |
| `claude_code_self_hosted_orchestrator_queue_circuit_broken_sessions` | 监控指标 |  |  | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L194 |
| `claude_code_self_hosted_orchestrator_pool_pending_sessions` | 监控指标 |  | `MAX`、`SUM` | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L195 |
| `claude_code_self_hosted_orchestrator_pool_active_sessions` | 监控指标 |  | `MAX`、`SUM` | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L196 |
| `claude_code_self_hosted_orchestrator_spawn_hooks_total{result}` | 监控指标 |  | `spawn-runner`、`ok`、`retryable`、`non_retryable`、`sessions_started_total` | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L197 |
| `claude_code_self_hosted_orchestrator_spawn_hook_duration_seconds` | 监控指标 |  |  | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L198 |
| `claude_code_self_hosted_orchestrator_warm_hints_dispatched_total` | 监控指标 |  |  | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L199 |
| `claude_code_self_hosted_orchestrator_session_queue_wait_seconds` | 监控指标 |  |  | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L200 |
| `claude_code_self_hosted_orchestrator_clock_skew_seconds` | 监控指标 |  |  | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L201 |
| `claude_code_self_hosted_orchestrator_scm_connector_connected` | 监控指标 |  | `1`、`0`、`--scm-connector-host` | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L202 |
| `claude_code_self_hosted_orchestrator_scm_connector_requests_forwarded_total` | 监控指标 |  | `--scm-connector-host` | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics) · L203 |

### sandboxing > Configure sandboxing

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `sandbox` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#configure-sandboxing) · L266 |
| `sandbox.enabled` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/sandboxing#configure-sandboxing) · L266 |
| `sandbox.filesystem` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#configure-sandboxing) · L266 |
| `sandbox.filesystem.allowWrite` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#configure-sandboxing) · L266 |
| `sandbox.filesystem.denyRead` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#configure-sandboxing) · L297 |
| `sandbox.filesystem.allowRead` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#configure-sandboxing) · L297 |

### sandboxing > Run commands outside the sandbox with excludedCommands

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `sandbox` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#run-commands-outside-the-sandbox-with-excludedcommands) · L319 |
| `sandbox.enabled` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/sandboxing#run-commands-outside-the-sandbox-with-excludedcommands) · L319 |
| `sandbox.excludedCommands` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#run-commands-outside-the-sandbox-with-excludedcommands) · L319 |

### sandboxing > Disable filesystem isolation

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `sandbox` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#disable-filesystem-isolation) · L353 |
| `sandbox.enabled` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/sandboxing#disable-filesystem-isolation) · L353 |
| `sandbox.filesystem` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#disable-filesystem-isolation) · L353 |
| `sandbox.filesystem.disabled` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/sandboxing#disable-filesystem-isolation) · L353 |
| `sandbox.network` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#disable-filesystem-isolation) · L353 |
| `sandbox.network.allowedDomains` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#disable-filesystem-isolation) · L353 |

### sandboxing > Protect credentials

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `sandbox` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#protect-credentials) · L410 |
| `sandbox.enabled` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/sandboxing#protect-credentials) · L410 |
| `sandbox.credentials` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#protect-credentials) · L410 |
| `sandbox.credentials.files` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#protect-credentials) · L410 |
| `sandbox.credentials.files[*].path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/sandboxing#protect-credentials) · L410 |
| `sandbox.credentials.files[*].mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/sandboxing#protect-credentials) · L410 |
| `sandbox.credentials.envVars` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#protect-credentials) · L410 |
| `sandbox.credentials.envVars[*].name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/sandboxing#protect-credentials) · L410 |
| `sandbox.credentials.envVars[*].mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/sandboxing#protect-credentials) · L410 |

### sandboxing > Mask environment variables

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `sandbox` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-environment-variables) · L459 |
| `sandbox.enabled` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-environment-variables) · L459 |
| `sandbox.network` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-environment-variables) · L459 |
| `sandbox.network.tlsTerminate` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-environment-variables) · L459 |
| `sandbox.network.allowedDomains` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-environment-variables) · L459 |
| `sandbox.credentials` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-environment-variables) · L459 |
| `sandbox.credentials.envVars` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-environment-variables) · L459 |
| `sandbox.credentials.envVars[*].name` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-environment-variables) · L459 |
| `sandbox.credentials.envVars[*].mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-environment-variables) · L459 |
| `sandbox.credentials.envVars[*].injectHosts` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-environment-variables) · L459 |

### sandboxing > Mask credential files

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `sandbox` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-credential-files) · L503 |
| `sandbox.enabled` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-credential-files) · L503 |
| `sandbox.network` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-credential-files) · L503 |
| `sandbox.network.tlsTerminate` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-credential-files) · L503 |
| `sandbox.network.allowedDomains` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-credential-files) · L503 |
| `sandbox.credentials` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-credential-files) · L503 |
| `sandbox.credentials.files` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-credential-files) · L503 |
| `sandbox.credentials.files[*].path` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-credential-files) · L503 |
| `sandbox.credentials.files[*].mode` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-credential-files) · L503 |
| `sandbox.credentials.files[*].extract` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-credential-files) · L503 |
| `sandbox.credentials.files[*].injectHosts` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#mask-credential-files) · L503 |

### sandboxing > Enforce sandboxing with managed settings

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `sandbox` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#enforce-sandboxing-with-managed-settings) · L718 |
| `sandbox.enabled` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/sandboxing#enforce-sandboxing-with-managed-settings) · L718 |
| `sandbox.failIfUnavailable` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/sandboxing#enforce-sandboxing-with-managed-settings) · L718 |
| `sandbox.allowUnsandboxedCommands` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/sandboxing#enforce-sandboxing-with-managed-settings) · L718 |

### sandboxing > Custom proxy configuration

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `sandbox` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#custom-proxy-configuration) · L811 |
| `sandbox.network` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#custom-proxy-configuration) · L811 |
| `sandbox.network.httpProxyPort` | 官方JSON示例中的载荷字段；非完整schema声明 | number |  | [官方](https://code.claude.com/docs/en/sandboxing#custom-proxy-configuration) · L811 |
| `sandbox.network.socksProxyPort` | 官方JSON示例中的载荷字段；非完整schema声明 | number |  | [官方](https://code.claude.com/docs/en/sandboxing#custom-proxy-configuration) · L811 |

### sandboxing > git over SSH fails with the sandbox on

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `sandbox` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#git-over-ssh-fails-with-the-sandbox-on) · L969 |
| `sandbox.excludedCommands` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#git-over-ssh-fails-with-the-sandbox-on) · L969 |

### sandboxing > A database client or other non-HTTP tool fails to reach an allowed host

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `sandbox` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#a-database-client-or-other-non-http-tool-fails-to-reach-an-allowed-host) · L994 |
| `sandbox.excludedCommands` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#a-database-client-or-other-non-http-tool-fails-to-reach-an-allowed-host) · L994 |
| `permissions` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#a-database-client-or-other-non-http-tool-fails-to-reach-an-allowed-host) · L994 |
| `permissions.ask` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#a-database-client-or-other-non-http-tool-fails-to-reach-an-allowed-host) · L994 |

### sandboxing > A command fails to reach a server on localhost

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `sandbox` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#a-command-fails-to-reach-a-server-on-localhost) · L1016 |
| `sandbox.network` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#a-command-fails-to-reach-a-server-on-localhost) · L1016 |
| `sandbox.network.allowLocalBinding` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/sandboxing#a-command-fails-to-reach-a-server-on-localhost) · L1016 |

### sandboxing > An allowed hostname is refused with resolved to a loopback address

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `sandbox` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#an-allowed-hostname-is-refused-with-resolved-to-a-loopback-address) · L1034 |
| `sandbox.network` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#an-allowed-hostname-is-refused-with-resolved-to-a-loopback-address) · L1034 |
| `sandbox.network.allowedDomains` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/sandboxing#an-allowed-hostname-is-refused-with-resolved-to-a-loopback-address) · L1034 |

### sandboxing > /sandbox prints Sandbox settings not changed

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `sandbox` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/sandboxing#sandbox-prints-sandbox-settings-not-changed) · L1084 |
| `sandbox.enabled` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/sandboxing#sandbox-prints-sandbox-settings-not-changed) · L1084 |

### Deploy managed settings > Check that a policy is in force > Find entries Claude Code dropped > Keys that fail closed

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `allowedMcpServers` | 配置或协议成员 |  | `managedMcpServers`、`managed-mcp.json` | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L359 |
| `allowedProviders` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L360 |
| `allowedHttpHookUrls` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L361 |
| `httpHookAllowedEnvVars` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L362 |
| `allowedChannelPlugins` | 配置或协议成员 |  | `--channels` | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L363 |
| `strictKnownMarketplaces` | 配置或协议成员 |  | `hostPattern` | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L364 |
| `availableModels` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L365 |
| `availableModelsMatch` | 配置或协议成员 |  | `exact` | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L366 |
| `forceLoginOrgUUID` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L367 |
| `gatewayInternalNetworks` | 配置或协议成员 |  | `/login` | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L368 |
| `crossSessionInbound` | 配置或协议成员 |  | `refuse` | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L369 |
| `deniedMcpServers` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L370 |
| `deniedModels` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L371 |
| `blockedMarketplaces` | 配置或协议成员 |  | `hostPattern` | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L372 |
| `sandbox` | 配置或协议成员 |  | `sandbox` | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L373 |
| `sandbox.credentials` | 配置或协议成员 |  | `mode: "deny"` | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L374 |
| `strictPluginOnlyCustomization` | 配置或协议成员 |  | `true` | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L375 |
| `enabledPlugins` | 配置或协议成员 |  |  | [官方](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed) · L376 |

### managed-mcp > Deploy managed-mcp.json

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `mcpServers` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/managed-mcp#deploy-managed-mcpjson) · L70 |
| `mcpServers.github` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/managed-mcp#deploy-managed-mcpjson) · L70 |
| `mcpServers.github.type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/managed-mcp#deploy-managed-mcpjson) · L70 |
| `mcpServers.github.url` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/managed-mcp#deploy-managed-mcpjson) · L70 |
| `mcpServers.sentry` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/managed-mcp#deploy-managed-mcpjson) · L70 |
| `mcpServers.sentry.type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/managed-mcp#deploy-managed-mcpjson) · L70 |
| `mcpServers.sentry.url` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/managed-mcp#deploy-managed-mcpjson) · L70 |
| `mcpServers.company-internal` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/managed-mcp#deploy-managed-mcpjson) · L70 |
| `mcpServers.company-internal.type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/managed-mcp#deploy-managed-mcpjson) · L70 |
| `mcpServers.company-internal.command` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/managed-mcp#deploy-managed-mcpjson) · L70 |
| `mcpServers.company-internal.args` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/managed-mcp#deploy-managed-mcpjson) · L70 |
| `mcpServers.company-internal.env` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/managed-mcp#deploy-managed-mcpjson) · L70 |

### managed-mcp > Disable MCP entirely

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `mcpServers` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/managed-mcp#disable-mcp-entirely) · L134 |

### managed-mcp > Provide servers through managed settings

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `managedMcpServers` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/managed-mcp#provide-servers-through-managed-settings) · L164 |
| `managedMcpServers.search` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/managed-mcp#provide-servers-through-managed-settings) · L164 |
| `managedMcpServers.search.type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/managed-mcp#provide-servers-through-managed-settings) · L164 |
| `managedMcpServers.search.url` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/managed-mcp#provide-servers-through-managed-settings) · L164 |
| `managedMcpServers.records` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/managed-mcp#provide-servers-through-managed-settings) · L164 |
| `managedMcpServers.records.type` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/managed-mcp#provide-servers-through-managed-settings) · L164 |
| `managedMcpServers.records.url` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/managed-mcp#provide-servers-through-managed-settings) · L164 |
| `managedMcpServers.records.headers` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/managed-mcp#provide-servers-through-managed-settings) · L164 |

### managed-mcp > Example configuration

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `allowedMcpServers` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/managed-mcp#example-configuration) · L380 |
| `allowedMcpServers[*].serverUrl` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/managed-mcp#example-configuration) · L380 |
| `allowedMcpServers[*].serverCommand` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/managed-mcp#example-configuration) · L380 |
| `deniedMcpServers` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/managed-mcp#example-configuration) · L380 |
| `deniedMcpServers[*].serverName` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/managed-mcp#example-configuration) · L380 |
| `deniedMcpServers[*].serverCommand` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/managed-mcp#example-configuration) · L380 |
| `deniedMcpServers[*].serverUrl` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/managed-mcp#example-configuration) · L380 |

### managed-mcp > Restrict the allowlist to managed settings only

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `allowManagedMcpServersOnly` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/managed-mcp#restrict-the-allowlist-to-managed-settings-only) · L501 |
| `allowedMcpServers` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/managed-mcp#restrict-the-allowlist-to-managed-settings-only) · L501 |
| `allowedMcpServers[*].serverUrl` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/managed-mcp#restrict-the-allowlist-to-managed-settings-only) · L501 |

### auto-mode-config > Add a human checkpoint

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `permissions` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/auto-mode-config#add-a-human-checkpoint) · L39 |
| `permissions.ask` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/auto-mode-config#add-a-human-checkpoint) · L39 |

### auto-mode-config > Define trusted infrastructure

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `autoMode` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/auto-mode-config#define-trusted-infrastructure) · L108 |
| `autoMode.environment` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/auto-mode-config#define-trusted-infrastructure) · L108 |

### auto-mode-config > Turn off /auto-mode-setup

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `skillOverrides` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/auto-mode-config#turn-off-auto-mode-setup) · L195 |
| `skillOverrides.auto-mode-setup` | 官方JSON示例中的载荷字段；非完整schema声明 | string |  | [官方](https://code.claude.com/docs/en/auto-mode-config#turn-off-auto-mode-setup) · L195 |

### auto-mode-config > Override the block and allow rules

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `autoMode` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/auto-mode-config#override-the-block-and-allow-rules) · L240 |
| `autoMode.environment` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/auto-mode-config#override-the-block-and-allow-rules) · L240 |
| `autoMode.allow` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/auto-mode-config#override-the-block-and-allow-rules) · L240 |
| `autoMode.soft_deny` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/auto-mode-config#override-the-block-and-allow-rules) · L240 |
| `autoMode.hard_deny` | 官方JSON示例中的载荷字段；非完整schema声明 | array |  | [官方](https://code.claude.com/docs/en/auto-mode-config#override-the-block-and-allow-rules) · L240 |

### auto-mode-config > Route all shell commands through the classifier

| 字段/事件 | 角色 | 类型/必填 | 关联协议值 | 来源 |
|---|---|---|---|---|
| `autoMode` | 官方JSON示例中的载荷字段；非完整schema声明 | object |  | [官方](https://code.claude.com/docs/en/auto-mode-config#route-all-shell-commands-through-the-classifier) · L288 |
| `autoMode.classifyAllShell` | 官方JSON示例中的载荷字段；非完整schema声明 | boolean |  | [官方](https://code.claude.com/docs/en/auto-mode-config#route-all-shell-commands-through-the-classifier) · L288 |

## 结构化覆盖与维护边界

本文件的逐项覆盖范围为下面26个核心参考页，不是主档案203个来源的全部字段。固定来源中的设置索引、环境变量表、工具表、Hook事件表和Mods方法表逐行进入清单；限定成员按“页面＋对象层级＋名称”去重。JSON示例载荷单独标记，并非新增正式API。完整性只针对本快照公开资料，不能覆盖服务端灰度、未公开接口或未来版本。表格外的说明、代码示例、返回码语义和版本差异必须阅读对应章节；不能把仅出现于示例的对象推断成稳定完整schema。

`sandboxing`、`managed-mcp`和`auto-mode-config`是行为与嵌套对象补充；其示例字段另列。`authentication`、`network-config`和`workflows`以行为指南/功能入口为主，已有设置与环境变量在统一目录登记，未将自然语言流程、超时矩阵或示例脚本伪装为额外稳定API。新的字段若出现在这些章节而未进入主参考表，应先追加来源与作用域，再接入实现。

配置源文件均记录SHA-256。使用 `node scripts/claude-reference-config.mjs` 从已审核快照重新生成；刷新网页之后，应比较 config-inventory.json 中的 ID 集合和来源哈希。SDK方法/类型差异由SDK清单负责，CLI命令/flag差异由CLI清单负责。

| 类别 | 唯一条目数 |
|---|---:|
| setting | 248 |
| qualified_member | 736 |
| environment | 401 |
| hook_event | 33 |
| example_member | 602 |
| tool | 46 |
| mods_api | 86 |
| mcp_member | 30 |
| mcp_protocol | 15 |

## 官方来源与补充章节

### settings-reference

[官方页面](https://code.claude.com/docs/en/settings-reference.md) · SHA-256 `93c77ec892dd42dbe94cb5f47995ffb61e3cbd8ddb2d9b6fdd54878006b71747`

- [All settings](https://code.claude.com/docs/en/settings-reference#all-settings)（快照 L5）
- [Settings index](https://code.claude.com/docs/en/settings-reference#settings-index)（快照 L13）
- [Model and responses](https://code.claude.com/docs/en/settings-reference#model-and-responses)（快照 L268）
- [advisorModel](https://code.claude.com/docs/en/settings-reference#advisormodel)（快照 L272）
- [alwaysThinkingEnabled](https://code.claude.com/docs/en/settings-reference#alwaysthinkingenabled)（快照 L293）
- [availableModels](https://code.claude.com/docs/en/settings-reference#availablemodels)（快照 L312）
- [availableModelsMatch](https://code.claude.com/docs/en/settings-reference#availablemodelsmatch)（快照 L330）
- [deniedModels](https://code.claude.com/docs/en/settings-reference#deniedmodels)（快照 L351）
- [effortLevel](https://code.claude.com/docs/en/settings-reference#effortlevel)（快照 L374）
- [enforceAvailableModels](https://code.claude.com/docs/en/settings-reference#enforceavailablemodels)（快照 L401）
- [fallbackModel](https://code.claude.com/docs/en/settings-reference#fallbackmodel)（快照 L426）
- [fastMode](https://code.claude.com/docs/en/settings-reference#fastmode)（快照 L447）
- [fastModePerSessionOptIn](https://code.claude.com/docs/en/settings-reference#fastmodepersessionoptin)（快照 L466）
- [language](https://code.claude.com/docs/en/settings-reference#language)（快照 L486）
- [maxEffortLevel](https://code.claude.com/docs/en/settings-reference#maxeffortlevel)（快照 L500）
- [model](https://code.claude.com/docs/en/settings-reference#model)（快照 L524）
- [modelOverrides](https://code.claude.com/docs/en/settings-reference#modeloverrides)（快照 L541）
- [modelPicker](https://code.claude.com/docs/en/settings-reference#modelpicker)（快照 L561）
- [Fields for modelPicker](https://code.claude.com/docs/en/settings-reference#fields-for-modelpicker)（快照 L586）
- [modelPricing](https://code.claude.com/docs/en/settings-reference#modelpricing)（快照 L607）
- [Fields for modelPricing](https://code.claude.com/docs/en/settings-reference#fields-for-modelpricing)（快照 L639）
- [Which models a modelPricing row applies to](https://code.claude.com/docs/en/settings-reference#which-models-a-modelpricing-row-applies-to)（快照 L648）
- [modelSettings](https://code.claude.com/docs/en/settings-reference#modelsettings)（快照 L656）
- [outputStyle](https://code.claude.com/docs/en/settings-reference#outputstyle)（快照 L691）
- [promptCacheTtl](https://code.claude.com/docs/en/settings-reference#promptcachettl)（快照 L709）
- [showThinkingSummaries](https://code.claude.com/docs/en/settings-reference#showthinkingsummaries)（快照 L731）
- [subagentPromptCacheTtl](https://code.claude.com/docs/en/settings-reference#subagentpromptcachettl)（快照 L749）
- [switchModelsOnFlag](https://code.claude.com/docs/en/settings-reference#switchmodelsonflag)（快照 L770）
- [ultracode](https://code.claude.com/docs/en/settings-reference#ultracode)（快照 L788）
- [Permission settings](https://code.claude.com/docs/en/settings-reference#permission-settings)（快照 L807）
- [allowManagedPermissionRulesOnly](https://code.claude.com/docs/en/settings-reference#allowmanagedpermissionrulesonly)（快照 L811）
- [autoMode](https://code.claude.com/docs/en/settings-reference#automode)（快照 L848）
- [autoMode.classifyAllShell](https://code.claude.com/docs/en/settings-reference#automodeclassifyallshell)（快照 L868）
- [disableAutoMode](https://code.claude.com/docs/en/settings-reference#disableautomode)（快照 L888）
- [permissions](https://code.claude.com/docs/en/settings-reference#permissions)（快照 L902）
- [useAutoModeDuringPlan](https://code.claude.com/docs/en/settings-reference#useautomodeduringplan)（快照 L925）
- [permissions.allow](https://code.claude.com/docs/en/settings-reference#permissionsallow)（快照 L942）
- [Permission rule syntax](https://code.claude.com/docs/en/settings-reference#permission-rule-syntax)（快照 L963）
- [permissions.ask](https://code.claude.com/docs/en/settings-reference#permissionsask)（快照 L978）
- [permissions.deny](https://code.claude.com/docs/en/settings-reference#permissionsdeny)（快照 L994）
- [permissions.additionalDirectories](https://code.claude.com/docs/en/settings-reference#permissionsadditionaldirectories)（快照 L1023）
- [permissions.blockReadsOutsideWorkingDirectories](https://code.claude.com/docs/en/settings-reference#permissionsblockreadsoutsideworkingdirectories)（快照 L1042）
- [Sandboxed commands under the block](https://code.claude.com/docs/en/settings-reference#sandboxed-commands-under-the-block)（快照 L1075）
- [permissions.blockWritesOutsideWorkingDirectories](https://code.claude.com/docs/en/settings-reference#permissionsblockwritesoutsideworkingdirectories)（快照 L1099）
- [What the write block refuses and what stays writable](https://code.claude.com/docs/en/settings-reference#what-the-write-block-refuses-and-what-stays-writable)（快照 L1123）
- [Let one directory through the read or write block](https://code.claude.com/docs/en/settings-reference#let-one-directory-through-the-read-or-write-block)（快照 L1136）
- [permissions.defaultMode](https://code.claude.com/docs/en/settings-reference#permissionsdefaultmode)（快照 L1140）
- [permissions.disableBypassPermissionsMode](https://code.claude.com/docs/en/settings-reference#permissionsdisablebypasspermissionsmode)（快照 L1166）
- [skipAutoPermissionPrompt](https://code.claude.com/docs/en/settings-reference#skipautopermissionprompt)（快照 L1185）
- [skipDangerousModePermissionPrompt](https://code.claude.com/docs/en/settings-reference#skipdangerousmodepermissionprompt)（快照 L1201）
- [Sandbox settings](https://code.claude.com/docs/en/settings-reference#sandbox-settings)（快照 L1217）
- [sandbox](https://code.claude.com/docs/en/settings-reference#sandbox)（快照 L1221）
- [sandbox.enabled](https://code.claude.com/docs/en/settings-reference#sandboxenabled)（快照 L1250）
- [sandbox.failIfUnavailable](https://code.claude.com/docs/en/settings-reference#sandboxfailifunavailable)（快照 L1270）
- [sandbox.autoAllowBashIfSandboxed](https://code.claude.com/docs/en/settings-reference#sandboxautoallowbashifsandboxed)（快照 L1295）
- [sandbox.excludedCommands](https://code.claude.com/docs/en/settings-reference#sandboxexcludedcommands)（快照 L1318）
- [sandbox.allowUnsandboxedCommands](https://code.claude.com/docs/en/settings-reference#sandboxallowunsandboxedcommands)（快照 L1351）
- [sandbox.filesystem](https://code.claude.com/docs/en/settings-reference#sandboxfilesystem)（快照 L1378）
- [Sandbox path prefixes](https://code.claude.com/docs/en/settings-reference#sandbox-path-prefixes)（快照 L1405）
- [sandbox.filesystem.allowWrite](https://code.claude.com/docs/en/settings-reference#sandboxfilesystemallowwrite)（快照 L1454）
- [sandbox.filesystem.denyWrite](https://code.claude.com/docs/en/settings-reference#sandboxfilesystemdenywrite)（快照 L1476）
- [sandbox.filesystem.denyRead](https://code.claude.com/docs/en/settings-reference#sandboxfilesystemdenyread)（快照 L1498）
- [sandbox.filesystem.allowRead](https://code.claude.com/docs/en/settings-reference#sandboxfilesystemallowread)（快照 L1518）
- [sandbox.filesystem.allowManagedReadPathsOnly](https://code.claude.com/docs/en/settings-reference#sandboxfilesystemallowmanagedreadpathsonly)（快照 L1541）
- [sandbox.filesystem.disabled](https://code.claude.com/docs/en/settings-reference#sandboxfilesystemdisabled)（快照 L1567）
- [sandbox.ignoreViolations](https://code.claude.com/docs/en/settings-reference#sandboxignoreviolations)（快照 L1595）
- [sandbox.enableWeakerNestedSandbox](https://code.claude.com/docs/en/settings-reference#sandboxenableweakernestedsandbox)（快照 L1613）
- [sandbox.enableWeakerNetworkIsolation](https://code.claude.com/docs/en/settings-reference#sandboxenableweakernetworkisolation)（快照 L1634）
- [sandbox.allowAppleEvents](https://code.claude.com/docs/en/settings-reference#sandboxallowappleevents)（快照 L1655）
- [sandbox.allowNestedUserNamespaces](https://code.claude.com/docs/en/settings-reference#sandboxallownestedusernamespaces)（快照 L1676）
- [sandbox.ripgrep](https://code.claude.com/docs/en/settings-reference#sandboxripgrep)（快照 L1699）
- [sandbox.bwrapPath](https://code.claude.com/docs/en/settings-reference#sandboxbwrappath)（快照 L1717）
- [sandbox.socatPath](https://code.claude.com/docs/en/settings-reference#sandboxsocatpath)（快照 L1736）
- [sandbox.credentials](https://code.claude.com/docs/en/settings-reference#sandboxcredentials)（快照 L1755）
- [Invalid credential entries in managed settings](https://code.claude.com/docs/en/settings-reference#invalid-credential-entries-in-managed-settings)（快照 L1778）
- [sandbox.credentials.files](https://code.claude.com/docs/en/settings-reference#sandboxcredentialsfiles)（快照 L1788）
- [Mask fields for files](https://code.claude.com/docs/en/settings-reference#mask-fields-for-files)（快照 L1815）
- [sandbox.credentials.envVars](https://code.claude.com/docs/en/settings-reference#sandboxcredentialsenvvars)（快照 L1849）
- [Mask fields for environment variables](https://code.claude.com/docs/en/settings-reference#mask-fields-for-environment-variables)（快照 L1876）
- [sandbox.credentials.allowPlaintextInject](https://code.claude.com/docs/en/settings-reference#sandboxcredentialsallowplaintextinject)（快照 L1913）
- [sandbox.credentials.awsPairs](https://code.claude.com/docs/en/settings-reference#sandboxcredentialsawspairs)（快照 L1933）
- [sandbox.credentials.sigv4](https://code.claude.com/docs/en/settings-reference#sandboxcredentialssigv4)（快照 L1965）
- [sandbox.network](https://code.claude.com/docs/en/settings-reference#sandboxnetwork)（快照 L1991）
- [sandbox.network.allowUnixSockets](https://code.claude.com/docs/en/settings-reference#sandboxnetworkallowunixsockets)（快照 L2015）
- [sandbox.network.allowAllUnixSockets](https://code.claude.com/docs/en/settings-reference#sandboxnetworkallowallunixsockets)（快照 L2035）
- [sandbox.network.allowLocalBinding](https://code.claude.com/docs/en/settings-reference#sandboxnetworkallowlocalbinding)（快照 L2057）
- [sandbox.network.allowMachLookup](https://code.claude.com/docs/en/settings-reference#sandboxnetworkallowmachlookup)（快照 L2077）
- [sandbox.network.allowedDomains](https://code.claude.com/docs/en/settings-reference#sandboxnetworkalloweddomains)（快照 L2097）
- [sandbox.network.deniedDomains](https://code.claude.com/docs/en/settings-reference#sandboxnetworkdenieddomains)（快照 L2119）
- [sandbox.network.strictAllowlist](https://code.claude.com/docs/en/settings-reference#sandboxnetworkstrictallowlist)（快照 L2141）
- [sandbox.network.allowManagedDomainsOnly](https://code.claude.com/docs/en/settings-reference#sandboxnetworkallowmanageddomainsonly)（快照 L2163）
- [sandbox.network.httpProxyPort](https://code.claude.com/docs/en/settings-reference#sandboxnetworkhttpproxyport)（快照 L2190）
- [sandbox.network.socksProxyPort](https://code.claude.com/docs/en/settings-reference#sandboxnetworksocksproxyport)（快照 L2210）
- [sandbox.network.tlsTerminate](https://code.claude.com/docs/en/settings-reference#sandboxnetworktlsterminate)（快照 L2230）
- [Memory and context](https://code.claude.com/docs/en/settings-reference#memory-and-context)（快照 L2250）
- [autoCompactEnabled](https://code.claude.com/docs/en/settings-reference#autocompactenabled)（快照 L2254）
- [autoCompactWindow](https://code.claude.com/docs/en/settings-reference#autocompactwindow)（快照 L2273）
- [autoMemoryDirectory](https://code.claude.com/docs/en/settings-reference#automemorydirectory)（快照 L2290）
- [autoMemoryEnabled](https://code.claude.com/docs/en/settings-reference#automemoryenabled)（快照 L2306）
- [bashOutputMaxChars](https://code.claude.com/docs/en/settings-reference#bashoutputmaxchars)（快照 L2323）
- [claudeMd](https://code.claude.com/docs/en/settings-reference#claudemd)（快照 L2339）
- [claudeMdExcludes](https://code.claude.com/docs/en/settings-reference#claudemdexcludes)（快照 L2357）
- [env](https://code.claude.com/docs/en/settings-reference#env)（快照 L2373）
- [How env values interact with your shell](https://code.claude.com/docs/en/settings-reference#how-env-values-interact-with-your-shell)（快照 L2392）
- [When Claude Code applies env values](https://code.claude.com/docs/en/settings-reference#when-claude-code-applies-env-values)（快照 L2400）
- [Variables Claude Code ignores in env](https://code.claude.com/docs/en/settings-reference#variables-claude-code-ignores-in-env)（快照 L2407）
- [fileCheckpointingEnabled](https://code.claude.com/docs/en/settings-reference#filecheckpointingenabled)（快照 L2444）
- [idleCompaction](https://code.claude.com/docs/en/settings-reference#idlecompaction)（快照 L2463）
- [Change the idle compaction threshold](https://code.claude.com/docs/en/settings-reference#change-the-idle-compaction-threshold)（快照 L2501）
- [Idle compaction in VS Code and the desktop app](https://code.claude.com/docs/en/settings-reference#idle-compaction-in-vs-code-and-the-desktop-app)（快照 L2515）
- [plansDirectory](https://code.claude.com/docs/en/settings-reference#plansdirectory)（快照 L2525）
- [skillListingBudgetFraction](https://code.claude.com/docs/en/settings-reference#skilllistingbudgetfraction)（快照 L2544）
- [skillListingMaxDescChars](https://code.claude.com/docs/en/settings-reference#skilllistingmaxdescchars)（快照 L2560）
- [taskOutputMaxChars](https://code.claude.com/docs/en/settings-reference#taskoutputmaxchars)（快照 L2576）
- [Interface and terminal](https://code.claude.com/docs/en/settings-reference#interface-and-terminal)（快照 L2584）
- [askUserQuestionTimeout](https://code.claude.com/docs/en/settings-reference#askuserquestiontimeout)（快照 L2588）
- [autoContinueAtUsageLimit](https://code.claude.com/docs/en/settings-reference#autocontinueatusagelimit)（快照 L2604）
- [autoScrollEnabled](https://code.claude.com/docs/en/settings-reference#autoscrollenabled)（快照 L2622）
- [axScreenReader](https://code.claude.com/docs/en/settings-reference#axscreenreader)（快照 L2640）
- [bashEditDiffEnabled](https://code.claude.com/docs/en/settings-reference#basheditdiffenabled)（快照 L2657）
- [companyAnnouncements](https://code.claude.com/docs/en/settings-reference#companyannouncements)（快照 L2676）
- [defaultShell](https://code.claude.com/docs/en/settings-reference#defaultshell)（快照 L2692）
- [dialogExpiry](https://code.claude.com/docs/en/settings-reference#dialogexpiry)（快照 L2712）
- [editorMode](https://code.claude.com/docs/en/settings-reference#editormode)（快照 L2729）
- [emojiCompletionEnabled](https://code.claude.com/docs/en/settings-reference#emojicompletionenabled)（快照 L2747）
- [fileSuggestion](https://code.claude.com/docs/en/settings-reference#filesuggestion)（快照 L2765）
- [Command input and output](https://code.claude.com/docs/en/settings-reference#command-input-and-output)（快照 L2784）
- [footerLinksRegexes](https://code.claude.com/docs/en/settings-reference#footerlinksregexes)（快照 L2809）
- [Badge constraints](https://code.claude.com/docs/en/settings-reference#badge-constraints)（快照 L2834）
- [keybindingFlavor](https://code.claude.com/docs/en/settings-reference#keybindingflavor)（快照 L2850）
- [maxProseWidth](https://code.claude.com/docs/en/settings-reference#maxprosewidth)（快照 L2862）
- [prefersReducedMotion](https://code.claude.com/docs/en/settings-reference#prefersreducedmotion)（快照 L2876）
- [promptSuggestionEnabled](https://code.claude.com/docs/en/settings-reference#promptsuggestionenabled)（快照 L2892）
- [respectGitignore](https://code.claude.com/docs/en/settings-reference#respectgitignore)（快照 L2911）
- [respondToBashCommands](https://code.claude.com/docs/en/settings-reference#respondtobashcommands)（快照 L2927）
- [showClearContextOnPlanAccept](https://code.claude.com/docs/en/settings-reference#showclearcontextonplanaccept)（快照 L2945）
- [showTurnDuration](https://code.claude.com/docs/en/settings-reference#showturnduration)（快照 L2961）
- [spellcheck](https://code.claude.com/docs/en/settings-reference#spellcheck)（快照 L2977）
- [spinnerTipsEnabled](https://code.claude.com/docs/en/settings-reference#spinnertipsenabled)（快照 L2991）
- [spinnerTipsOverride](https://code.claude.com/docs/en/settings-reference#spinnertipsoverride)（快照 L3007）
- [spinnerVerbs](https://code.claude.com/docs/en/settings-reference#spinnerverbs)（快照 L3069）
- [statusLine](https://code.claude.com/docs/en/settings-reference#statusline)（快照 L3092）
- [subagentStatusLine](https://code.claude.com/docs/en/settings-reference#subagentstatusline)（快照 L3114）
- [syntaxHighlightingDisabled](https://code.claude.com/docs/en/settings-reference#syntaxhighlightingdisabled)（快照 L3133）
- [terminalProgressBarEnabled](https://code.claude.com/docs/en/settings-reference#terminalprogressbarenabled)（快照 L3149）
- [terminalTitleFromRename](https://code.claude.com/docs/en/settings-reference#terminaltitlefromrename)（快照 L3167）
- [theme](https://code.claude.com/docs/en/settings-reference#theme)（快照 L3185）
- [timeFormat](https://code.claude.com/docs/en/settings-reference#timeformat)（快照 L3209）
- [timeZone](https://code.claude.com/docs/en/settings-reference#timezone)（快照 L3246）
- [tui](https://code.claude.com/docs/en/settings-reference#tui)（快照 L3260）
- [verbose](https://code.claude.com/docs/en/settings-reference#verbose)（快照 L3279）
- [viewMode](https://code.claude.com/docs/en/settings-reference#viewmode)（快照 L3298）
- [vimInsertModeRemaps](https://code.claude.com/docs/en/settings-reference#viminsertmoderemaps)（快照 L3316）
- [voice](https://code.claude.com/docs/en/settings-reference#voice)（快照 L3334）
- [voiceEnabled](https://code.claude.com/docs/en/settings-reference#voiceenabled)（快照 L3357）
- [wheelScrollAccelerationEnabled](https://code.claude.com/docs/en/settings-reference#wheelscrollaccelerationenabled)（快照 L3377）
- [Git and attribution](https://code.claude.com/docs/en/settings-reference#git-and-attribution)（快照 L3393）
- [attribution](https://code.claude.com/docs/en/settings-reference#attribution)（快照 L3397）
- [includeCoAuthoredBy](https://code.claude.com/docs/en/settings-reference#includecoauthoredby)（快照 L3423）
- [includeGitInstructions](https://code.claude.com/docs/en/settings-reference#includegitinstructions)（快照 L3445）
- [prUrlTemplate](https://code.claude.com/docs/en/settings-reference#prurltemplate)（快照 L3469）
- [attribution.commit](https://code.claude.com/docs/en/settings-reference#attributioncommit)（快照 L3485）
- [attribution.pr](https://code.claude.com/docs/en/settings-reference#attributionpr)（快照 L3505）
- [attribution.sessionUrl](https://code.claude.com/docs/en/settings-reference#attributionsessionurl)（快照 L3521）
- [Hooks and automation](https://code.claude.com/docs/en/settings-reference#hooks-and-automation)（快照 L3539）
- [allowedHttpHookUrls](https://code.claude.com/docs/en/settings-reference#allowedhttphookurls)（快照 L3543）
- [allowManagedHooksOnly](https://code.claude.com/docs/en/settings-reference#allowmanagedhooksonly)（快照 L3563）
- [What runs under allowManagedHooksOnly](https://code.claude.com/docs/en/settings-reference#what-runs-under-allowmanagedhooksonly)（快照 L3579）
- [disableAllHooks](https://code.claude.com/docs/en/settings-reference#disableallhooks)（快照 L3593）
- [Status line and file suggestion gates](https://code.claude.com/docs/en/settings-reference#status-line-and-file-suggestion-gates)（快照 L3626）
- [disableWorkflows](https://code.claude.com/docs/en/settings-reference#disableworkflows)（快照 L3635）
- [enableWorkflows](https://code.claude.com/docs/en/settings-reference#enableworkflows)（快照 L3652）
- [hooks](https://code.claude.com/docs/en/settings-reference#hooks)（快照 L3671）
- [httpHookAllowedEnvVars](https://code.claude.com/docs/en/settings-reference#httphookallowedenvvars)（快照 L3698）
- [workflowKeywordTriggerEnabled](https://code.claude.com/docs/en/settings-reference#workflowkeywordtriggerenabled)（快照 L3718）
- [workflowSizeGuideline](https://code.claude.com/docs/en/settings-reference#workflowsizeguideline)（快照 L3736）
- [Plugins and skills](https://code.claude.com/docs/en/settings-reference#plugins-and-skills)（快照 L3754）
- [disableBundledSkills](https://code.claude.com/docs/en/settings-reference#disablebundledskills)（快照 L3758）
- [disableSkillShellExecution](https://code.claude.com/docs/en/settings-reference#disableskillshellexecution)（快照 L3777）
- [skillOverrides](https://code.claude.com/docs/en/settings-reference#skilloverrides)（快照 L3795）
- [syncClaudeAiSkills](https://code.claude.com/docs/en/settings-reference#syncclaudeaiskills)（快照 L3822）
- [syncClaudeAiPlugins](https://code.claude.com/docs/en/settings-reference#syncclaudeaiplugins)（快照 L3840）
- [allowedChannelPlugins](https://code.claude.com/docs/en/settings-reference#allowedchannelplugins)（快照 L3860）
- [blockedMarketplaces](https://code.claude.com/docs/en/settings-reference#blockedmarketplaces)（快照 L3883）
- [channelsEnabled](https://code.claude.com/docs/en/settings-reference#channelsenabled)（快照 L3905）
- [disableCommandPluginSources](https://code.claude.com/docs/en/settings-reference#disablecommandpluginsources)（快照 L3923）
- [pluginSuggestionMarketplaces](https://code.claude.com/docs/en/settings-reference#pluginsuggestionmarketplaces)（快照 L3941）
- [pluginTrustMessage](https://code.claude.com/docs/en/settings-reference#plugintrustmessage)（快照 L3957）
- [strictKnownMarketplaces](https://code.claude.com/docs/en/settings-reference#strictknownmarketplaces)（快照 L3971）
- [Allowed source types](https://code.claude.com/docs/en/settings-reference#allowed-source-types)（快照 L3995）
- [Owner wildcards](https://code.claude.com/docs/en/settings-reference#owner-wildcards)（快照 L4023）
- [Exact matching](https://code.claude.com/docs/en/settings-reference#exact-matching)（快照 L4048）
- [Allow only the official marketplace](https://code.claude.com/docs/en/settings-reference#allow-only-the-official-marketplace)（快照 L4061）
- [Combine with extraKnownMarketplaces](https://code.claude.com/docs/en/settings-reference#combine-with-extraknownmarketplaces)（快照 L4081）
- [strictPluginOnlyCustomization](https://code.claude.com/docs/en/settings-reference#strictpluginonlycustomization)（快照 L4111）
- [strictPluginOnlyCustomization.skills](https://code.claude.com/docs/en/settings-reference#strictpluginonlycustomizationskills)（快照 L4131）
- [strictPluginOnlyCustomization.agents](https://code.claude.com/docs/en/settings-reference#strictpluginonlycustomizationagents)（快照 L4145）
- [strictPluginOnlyCustomization.hooks](https://code.claude.com/docs/en/settings-reference#strictpluginonlycustomizationhooks)（快照 L4159）
- [strictPluginOnlyCustomization.mcp](https://code.claude.com/docs/en/settings-reference#strictpluginonlycustomizationmcp)（快照 L4182）
- [enabledPlugins](https://code.claude.com/docs/en/settings-reference#enabledplugins)（快照 L4196）
- [extraKnownMarketplaces](https://code.claude.com/docs/en/settings-reference#extraknownmarketplaces)（快照 L4227）
- [Marketplace source types](https://code.claude.com/docs/en/settings-reference#marketplace-source-types)（快照 L4262）
- [Marketplace key aliases](https://code.claude.com/docs/en/settings-reference#marketplace-key-aliases)（快照 L4318）
- [pluginConfigs](https://code.claude.com/docs/en/settings-reference#pluginconfigs)（快照 L4327）
- [prependPlugins](https://code.claude.com/docs/en/settings-reference#prependplugins)（快照 L4353）
- [appendPlugins](https://code.claude.com/docs/en/settings-reference#appendplugins)（快照 L4373）
- [MCP](https://code.claude.com/docs/en/settings-reference#mcp)（快照 L4393）
- [allowAllClaudeAiMcps](https://code.claude.com/docs/en/settings-reference#allowallclaudeaimcps)（快照 L4397）
- [allowClaudeInChromeWithManagedMcp](https://code.claude.com/docs/en/settings-reference#allowclaudeinchromewithmanagedmcp)（快照 L4415）
- [allowedMcpServers](https://code.claude.com/docs/en/settings-reference#allowedmcpservers)（快照 L4433）
- [allowManagedMcpServersOnly](https://code.claude.com/docs/en/settings-reference#allowmanagedmcpserversonly)（快照 L4457）
- [deniedMcpServers](https://code.claude.com/docs/en/settings-reference#deniedmcpservers)（快照 L4480）
- [disableClaudeAiConnectors](https://code.claude.com/docs/en/settings-reference#disableclaudeaiconnectors)（快照 L4498）
- [disabledMcpjsonServers](https://code.claude.com/docs/en/settings-reference#disabledmcpjsonservers)（快照 L4517）
- [enableAllProjectMcpServers](https://code.claude.com/docs/en/settings-reference#enableallprojectmcpservers)（快照 L4533）
- [enabledMcpjsonServers](https://code.claude.com/docs/en/settings-reference#enabledmcpjsonservers)（快照 L4551）
- [managedMcpServers](https://code.claude.com/docs/en/settings-reference#managedmcpservers)（快照 L4569）
- [Agents, sessions, and worktrees](https://code.claude.com/docs/en/settings-reference#agents-sessions-and-worktrees)（快照 L4592）
- [agent](https://code.claude.com/docs/en/settings-reference#agent)（快照 L4596）
- [crossSessionInbound](https://code.claude.com/docs/en/settings-reference#crosssessioninbound)（快照 L4613）
- [disableAgentView](https://code.claude.com/docs/en/settings-reference#disableagentview)（快照 L4636）
- [isolatePeerMachines](https://code.claude.com/docs/en/settings-reference#isolatepeermachines)（快照 L4653）
- [processWrapper](https://code.claude.com/docs/en/settings-reference#processwrapper)（快照 L4671）
- [teammateMode](https://code.claude.com/docs/en/settings-reference#teammatemode)（快照 L4688）
- [worktree](https://code.claude.com/docs/en/settings-reference#worktree)（快照 L4707）
- [worktree.baseRef](https://code.claude.com/docs/en/settings-reference#worktreebaseref)（快照 L4728）
- [worktree.symlinkDirectories](https://code.claude.com/docs/en/settings-reference#worktreesymlinkdirectories)（快照 L4748）
- [worktree.sparsePaths](https://code.claude.com/docs/en/settings-reference#worktreesparsepaths)（快照 L4766）
- [worktree.bgIsolation](https://code.claude.com/docs/en/settings-reference#worktreebgisolation)（快照 L4786）
- [worktree.location](https://code.claude.com/docs/en/settings-reference#worktreelocation)（快照 L4806）
- [Remote, desktop, and notifications](https://code.claude.com/docs/en/settings-reference#remote-desktop-and-notifications)（快照 L4826）
- [agentPushNotifEnabled](https://code.claude.com/docs/en/settings-reference#agentpushnotifenabled)（快照 L4830）
- [awaySummaryEnabled](https://code.claude.com/docs/en/settings-reference#awaysummaryenabled)（快照 L4850）
- [disableArtifact](https://code.claude.com/docs/en/settings-reference#disableartifact)（快照 L4869）
- [disableDeepLinkRegistration](https://code.claude.com/docs/en/settings-reference#disabledeeplinkregistration)（快照 L4892）
- [disableDesktopLocalSessions](https://code.claude.com/docs/en/settings-reference#disabledesktoplocalsessions)（快照 L4906）
- [disableRemoteControl](https://code.claude.com/docs/en/settings-reference#disableremotecontrol)（快照 L4933）
- [enableArtifact](https://code.claude.com/docs/en/settings-reference#enableartifact)（快照 L4949）
- [inputNeededNotifEnabled](https://code.claude.com/docs/en/settings-reference#inputneedednotifenabled)（快照 L4967）
- [preferredNotifChannel](https://code.claude.com/docs/en/settings-reference#preferrednotifchannel)（快照 L4983）
- [remote.defaultEnvironmentId](https://code.claude.com/docs/en/settings-reference#remotedefaultenvironmentid)（快照 L5006）
- [remoteControlAtStartup](https://code.claude.com/docs/en/settings-reference#remotecontrolatstartup)（快照 L5025）
- [sshConfigs](https://code.claude.com/docs/en/settings-reference#sshconfigs)（快照 L5044）
- [sshHostAllowlist](https://code.claude.com/docs/en/settings-reference#sshhostallowlist)（快照 L5066）
- [sshHostCommands](https://code.claude.com/docs/en/settings-reference#sshhostcommands)（快照 L5088）
- [Authentication and providers](https://code.claude.com/docs/en/settings-reference#authentication-and-providers)（快照 L5116）
- [allowedProviders](https://code.claude.com/docs/en/settings-reference#allowedproviders)（快照 L5120）
- [Endpoints that need a pin in managed env](https://code.claude.com/docs/en/settings-reference#endpoints-that-need-a-pin-in-managed-env)（快照 L5146）
- [apiKeyHelper](https://code.claude.com/docs/en/settings-reference#apikeyhelper)（快照 L5161）
- [awsAuthRefresh](https://code.claude.com/docs/en/settings-reference#awsauthrefresh)（快照 L5186）
- [awsCredentialExport](https://code.claude.com/docs/en/settings-reference#awscredentialexport)（快照 L5204）
- [forceLoginMethod](https://code.claude.com/docs/en/settings-reference#forceloginmethod)（快照 L5220）
- [forceLoginGatewayUrl](https://code.claude.com/docs/en/settings-reference#forcelogingatewayurl)（快照 L5243）
- [forceLoginOrgUUID](https://code.claude.com/docs/en/settings-reference#forceloginorguuid)（快照 L5261）
- [gatewayInternalNetworks](https://code.claude.com/docs/en/settings-reference#gatewayinternalnetworks)（快照 L5281）
- [gcpAuthRefresh](https://code.claude.com/docs/en/settings-reference#gcpauthrefresh)（快照 L5301）
- [otelHeadersHelper](https://code.claude.com/docs/en/settings-reference#otelheadershelper)（快照 L5319）
- [Updates and versioning](https://code.claude.com/docs/en/settings-reference#updates-and-versioning)（快照 L5335）
- [autoUpdatesChannel](https://code.claude.com/docs/en/settings-reference#autoupdateschannel)（快照 L5339）
- [minimumVersion](https://code.claude.com/docs/en/settings-reference#minimumversion)（快照 L5357）
- [requiredMaximumVersion](https://code.claude.com/docs/en/settings-reference#requiredmaximumversion)（快照 L5376）
- [requiredMinimumVersion](https://code.claude.com/docs/en/settings-reference#requiredminimumversion)（快照 L5392）
- [Tools](https://code.claude.com/docs/en/settings-reference#tools)（快照 L5408）
- [browserExternalPageTools](https://code.claude.com/docs/en/settings-reference#browserexternalpagetools)（快照 L5412）
- [disableBrowserExternalNavigation](https://code.claude.com/docs/en/settings-reference#disablebrowserexternalnavigation)（快照 L5428）
- [disableMobileSimulatorTools](https://code.claude.com/docs/en/settings-reference#disablemobilesimulatortools)（快照 L5448）
- [Privacy and telemetry](https://code.claude.com/docs/en/settings-reference#privacy-and-telemetry)（快照 L5466）
- [cleanupPeriodDays](https://code.claude.com/docs/en/settings-reference#cleanupperioddays)（快照 L5470）
- [desktopSessionCleanupPeriodDays](https://code.claude.com/docs/en/settings-reference#desktopsessioncleanupperioddays)（快照 L5486）
- [feedbackDrafts](https://code.claude.com/docs/en/settings-reference#feedbackdrafts)（快照 L5500）
- [feedbackSurveyRate](https://code.claude.com/docs/en/settings-reference#feedbacksurveyrate)（快照 L5520）
- [skipWebFetchPreflight](https://code.claude.com/docs/en/settings-reference#skipwebfetchpreflight)（快照 L5537）
- [Enterprise and managed settings](https://code.claude.com/docs/en/settings-reference#enterprise-and-managed-settings)（快照 L5555）
- [disableSideloadFlags](https://code.claude.com/docs/en/settings-reference#disablesideloadflags)（快照 L5559）
- [forceRemoteSettingsRefresh](https://code.claude.com/docs/en/settings-reference#forceremotesettingsrefresh)（快照 L5589）
- [managedSourcesBehavior](https://code.claude.com/docs/en/settings-reference#managedsourcesbehavior)（快照 L5609）
- [parentSettingsBehavior](https://code.claude.com/docs/en/settings-reference#parentsettingsbehavior)（快照 L5654）
- [policyHelper](https://code.claude.com/docs/en/settings-reference#policyhelper)（快照 L5672）
- [Write the helper output](https://code.claude.com/docs/en/settings-reference#write-the-helper-output)（快照 L5696）
- [Helper failures](https://code.claude.com/docs/en/settings-reference#helper-failures)（快照 L5714）
- [policyHelper.path](https://code.claude.com/docs/en/settings-reference#policyhelperpath)（快照 L5736）
- [policyHelper.timeoutMs](https://code.claude.com/docs/en/settings-reference#policyhelpertimeoutms)（快照 L5752）
- [policyHelper.refreshIntervalMs](https://code.claude.com/docs/en/settings-reference#policyhelperrefreshintervalms)（快照 L5769）
- [wslInheritsWindowsSettings](https://code.claude.com/docs/en/settings-reference#wslinheritswindowssettings)（快照 L5788）
- [Global config settings](https://code.claude.com/docs/en/settings-reference#global-config-settings)（快照 L5808）
- [autoConnectIde](https://code.claude.com/docs/en/settings-reference#autoconnectide)（快照 L5812）
- [autoInstallIdeExtension](https://code.claude.com/docs/en/settings-reference#autoinstallideextension)（快照 L5831）
- [claudeInChromeDefaultEnabled](https://code.claude.com/docs/en/settings-reference#claudeinchromedefaultenabled)（快照 L5852）
- [copyFullResponse](https://code.claude.com/docs/en/settings-reference#copyfullresponse)（快照 L5873）
- [copyOnSelect](https://code.claude.com/docs/en/settings-reference#copyonselect)（快照 L5891）
- [defaultToAgentsView](https://code.claude.com/docs/en/settings-reference#defaulttoagentsview)（快照 L5909）
- [diffTool](https://code.claude.com/docs/en/settings-reference#difftool)（快照 L5927）
- [externalEditorContext](https://code.claude.com/docs/en/settings-reference#externaleditorcontext)（快照 L5945）
- [leftArrowOpensAgents](https://code.claude.com/docs/en/settings-reference#leftarrowopensagents)（快照 L5977）
- [permissionExplainerEnabled](https://code.claude.com/docs/en/settings-reference#permissionexplainerenabled)（快照 L5995）
- [prStatusFooterEnabled](https://code.claude.com/docs/en/settings-reference#prstatusfooterenabled)（快照 L6007）
- [teammateDefaultModel](https://code.claude.com/docs/en/settings-reference#teammatedefaultmodel)（快照 L6025）
- [See also](https://code.claude.com/docs/en/settings-reference#see-also)（快照 L6037）

### env-vars

[官方页面](https://code.claude.com/docs/en/env-vars.md) · SHA-256 `beabde23068f2c32990964f61670bd26b505637a28776dd940e2901553311e5c`

- [Environment variables](https://code.claude.com/docs/en/env-vars#environment-variables)（快照 L5）
- [Set environment variables](https://code.claude.com/docs/en/env-vars#set-environment-variables)（快照 L18）
- [Set variables in your shell](https://code.claude.com/docs/en/env-vars#set-variables-in-your-shell)（快照 L22）
- [Set variables in settings files](https://code.claude.com/docs/en/env-vars#set-variables-in-settings-files)（快照 L73）
- [Precedence](https://code.claude.com/docs/en/env-vars#precedence)（快照 L99）
- [Variables](https://code.claude.com/docs/en/env-vars#variables)（快照 L113）
- [What the subprocess environment scrub removes](https://code.claude.com/docs/en/env-vars#what-the-subprocess-environment-scrub-removes)（快照 L539）
- [Features that need feature-flag fetching](https://code.claude.com/docs/en/env-vars#features-that-need-feature-flag-fetching)（快照 L567）
- [First session after an install or upgrade](https://code.claude.com/docs/en/env-vars#first-session-after-an-install-or-upgrade)（快照 L593）
- [See also](https://code.claude.com/docs/en/env-vars#see-also)（快照 L602）

### hooks

[官方页面](https://code.claude.com/docs/en/hooks.md) · SHA-256 `302eb7b421958a10745425535de466903450dc2f4ee601ab182d54e1f747fa56`

- [Hooks reference](https://code.claude.com/docs/en/hooks#hooks-reference)（快照 L5）
- [Hook lifecycle](https://code.claude.com/docs/en/hooks#hook-lifecycle)（快照 L17）
- [How a hook resolves](https://code.claude.com/docs/en/hooks#how-a-hook-resolves)（快照 L67）
- [Configuration](https://code.claude.com/docs/en/hooks#configuration)（快照 L223）
- [Hook locations](https://code.claude.com/docs/en/hooks#hook-locations)（快照 L237）
- [Matcher patterns](https://code.claude.com/docs/en/hooks#matcher-patterns)（快照 L273）
- [Match MCP tools](https://code.claude.com/docs/en/hooks#match-mcp-tools)（快照 L341）
- [Match Monitor commands](https://code.claude.com/docs/en/hooks#match-monitor-commands)（快照 L388）
- [Hook handler fields](https://code.claude.com/docs/en/hooks#hook-handler-fields)（快照 L397）
- [Common fields](https://code.claude.com/docs/en/hooks#common-fields)（快照 L415）
- [How if patterns match Bash commands](https://code.claude.com/docs/en/hooks#how-if-patterns-match-bash-commands)（快照 L431）
- [Command hook fields](https://code.claude.com/docs/en/hooks#command-hook-fields)（快照 L445）
- [HTTP hook fields](https://code.claude.com/docs/en/hooks#http-hook-fields)（快照 L499）
- [MCP tool hook fields](https://code.claude.com/docs/en/hooks#mcp-tool-hook-fields)（快照 L539）
- [Prompt and agent hook fields](https://code.claude.com/docs/en/hooks#prompt-and-agent-hook-fields)（快照 L585）
- [Reference scripts by path](https://code.claude.com/docs/en/hooks#reference-scripts-by-path)（快照 L594）
- [Hooks in skills and agents](https://code.claude.com/docs/en/hooks#hooks-in-skills-and-agents)（快照 L665）
- [Limits on skill hooks](https://code.claude.com/docs/en/hooks#limits-on-skill-hooks)（快照 L693）
- [The /hooks menu](https://code.claude.com/docs/en/hooks#the-hooks-menu)（快照 L709）
- [Disable or remove hooks](https://code.claude.com/docs/en/hooks#disable-or-remove-hooks)（快照 L717）
- [Hook input and output](https://code.claude.com/docs/en/hooks#hook-input-and-output)（快照 L727）
- [Common input fields](https://code.claude.com/docs/en/hooks#common-input-fields)（快照 L735）
- [Exit code output](https://code.claude.com/docs/en/hooks#exit-code-output)（快照 L787）
- [Exit code 0](https://code.claude.com/docs/en/hooks#exit-code-0)（快照 L813）
- [Exit code 2](https://code.claude.com/docs/en/hooks#exit-code-2)（快照 L830）
- [Other exit codes](https://code.claude.com/docs/en/hooks#other-exit-codes)（快照 L863）
- [Timeouts](https://code.claude.com/docs/en/hooks#timeouts)（快照 L887）
- [Hooks that start a background process](https://code.claude.com/docs/en/hooks#hooks-that-start-a-background-process)（快照 L893）
- [Block the action when a hook fails](https://code.claude.com/docs/en/hooks#block-the-action-when-a-hook-fails)（快照 L914）
- [Failed hooks on Windows without Git Bash](https://code.claude.com/docs/en/hooks#failed-hooks-on-windows-without-git-bash)（快照 L968）
- [PowerShell started no program](https://code.claude.com/docs/en/hooks#powershell-started-no-program)（快照 L988）
- [Exit code 2 behavior per event](https://code.claude.com/docs/en/hooks#exit-code-2-behavior-per-event)（快照 L997）
- [HTTP response handling](https://code.claude.com/docs/en/hooks#http-response-handling)（快照 L1039）
- [JSON output](https://code.claude.com/docs/en/hooks#json-output)（快照 L1052）
- [Emit terminal notifications](https://code.claude.com/docs/en/hooks#emit-terminal-notifications)（快照 L1090）
- [Add context for Claude](https://code.claude.com/docs/en/hooks#add-context-for-claude)（快照 L1123）
- [Decision control](https://code.claude.com/docs/en/hooks#decision-control)（快照 L1164）
- [Hook events](https://code.claude.com/docs/en/hooks#hook-events)（快照 L1240）
- [SessionStart](https://code.claude.com/docs/en/hooks#sessionstart)（快照 L1244）
- [SessionStart input](https://code.claude.com/docs/en/hooks#sessionstart-input)（快照 L1268）
- [SessionStart decision control](https://code.claude.com/docs/en/hooks#sessionstart-decision-control)（快照 L1307）
- [Reload skills that a hook installs](https://code.claude.com/docs/en/hooks#reload-skills-that-a-hook-installs)（快照 L1335）
- [Persist environment variables](https://code.claude.com/docs/en/hooks#persist-environment-variables)（快照 L1352）
- [Setup](https://code.claude.com/docs/en/hooks#setup)（快照 L1404）
- [Setup input](https://code.claude.com/docs/en/hooks#setup-input)（快照 L1423）
- [Setup decision control](https://code.claude.com/docs/en/hooks#setup-decision-control)（快照 L1437）
- [InstructionsLoaded](https://code.claude.com/docs/en/hooks#instructionsloaded)（快照 L1443）
- [InstructionsLoaded input](https://code.claude.com/docs/en/hooks#instructionsloaded-input)（快照 L1451）
- [InstructionsLoaded decision control](https://code.claude.com/docs/en/hooks#instructionsloaded-decision-control)（快照 L1476）
- [UserPromptSubmit](https://code.claude.com/docs/en/hooks#userpromptsubmit)（快照 L1480）
- [Esc during a prompt check](https://code.claude.com/docs/en/hooks#esc-during-a-prompt-check)（快照 L1498）
- [UserPromptSubmit input](https://code.claude.com/docs/en/hooks#userpromptsubmit-input)（快照 L1504）
- [UserPromptSubmit decision control](https://code.claude.com/docs/en/hooks#userpromptsubmit-decision-control)（快照 L1523）
- [What a blocked prompt leaves behind](https://code.claude.com/docs/en/hooks#what-a-blocked-prompt-leaves-behind)（快照 L1559）
- [UserPromptExpansion](https://code.claude.com/docs/en/hooks#userpromptexpansion)（快照 L1565）
- [UserPromptExpansion input](https://code.claude.com/docs/en/hooks#userpromptexpansion-input)（快照 L1573）
- [UserPromptExpansion decision control](https://code.claude.com/docs/en/hooks#userpromptexpansion-decision-control)（快照 L1592）
- [MessageDisplay](https://code.claude.com/docs/en/hooks#messagedisplay)（快照 L1615）
- [MessageDisplay input](https://code.claude.com/docs/en/hooks#messagedisplay-input)（快照 L1633）
- [MessageDisplay output](https://code.claude.com/docs/en/hooks#messagedisplay-output)（快照 L1659）
- [PreToolUse](https://code.claude.com/docs/en/hooks#pretooluse)（快照 L1745）
- [PreToolUse input](https://code.claude.com/docs/en/hooks#pretooluse-input)（快照 L1764）
- [PreToolUse decision control](https://code.claude.com/docs/en/hooks#pretooluse-decision-control)（快照 L1967）
- [PreToolUse updatedInput in auto mode](https://code.claude.com/docs/en/hooks#pretooluse-updatedinput-in-auto-mode)（快照 L2002）
- [PreToolUse ask decisions in auto mode](https://code.claude.com/docs/en/hooks#pretooluse-ask-decisions-in-auto-mode)（快照 L2019）
- [Tools that require user interaction](https://code.claude.com/docs/en/hooks#tools-that-require-user-interaction)（快照 L2028）
- [Defer a tool call for later](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later)（快照 L2064）
- [PermissionRequest](https://code.claude.com/docs/en/hooks#permissionrequest)（快照 L2120）
- [PermissionRequest input](https://code.claude.com/docs/en/hooks#permissionrequest-input)（快照 L2131）
- [PermissionRequest decision control](https://code.claude.com/docs/en/hooks#permissionrequest-decision-control)（快照 L2162）
- [Permission update entries](https://code.claude.com/docs/en/hooks#permission-update-entries)（快照 L2192）
- [PostToolUse](https://code.claude.com/docs/en/hooks#posttooluse)（快照 L2222）
- [PostToolUse after an interrupt](https://code.claude.com/docs/en/hooks#posttooluse-after-an-interrupt)（快照 L2233）
- [PostToolUse input](https://code.claude.com/docs/en/hooks#posttooluse-input)（快照 L2245）
- [PostToolUse decision control](https://code.claude.com/docs/en/hooks#posttooluse-decision-control)（快照 L2274）
- [Annotate a result for the auto mode classifier](https://code.claude.com/docs/en/hooks#annotate-a-result-for-the-auto-mode-classifier)（快照 L2310）
- [PostToolUseFailure](https://code.claude.com/docs/en/hooks#posttoolusefailure)（快照 L2341）
- [PostToolUseFailure input](https://code.claude.com/docs/en/hooks#posttoolusefailure-input)（快照 L2351）
- [PostToolUseFailure decision control](https://code.claude.com/docs/en/hooks#posttoolusefailure-decision-control)（快照 L2386）
- [PostToolBatch](https://code.claude.com/docs/en/hooks#posttoolbatch)（快照 L2403）
- [PostToolBatch input](https://code.claude.com/docs/en/hooks#posttoolbatch-input)（快照 L2407）
- [PostToolBatch decision control](https://code.claude.com/docs/en/hooks#posttoolbatch-decision-control)（快照 L2441）
- [PermissionDenied](https://code.claude.com/docs/en/hooks#permissiondenied)（快照 L2460）
- [PermissionDenied input](https://code.claude.com/docs/en/hooks#permissiondenied-input)（快照 L2466）
- [PermissionDenied decision control](https://code.claude.com/docs/en/hooks#permissiondenied-decision-control)（快照 L2491）
- [Notification](https://code.claude.com/docs/en/hooks#notification)（快照 L2508）
- [Notification input](https://code.claude.com/docs/en/hooks#notification-input)（快照 L2584）
- [SubagentStart](https://code.claude.com/docs/en/hooks#subagentstart)（快照 L2602）
- [SubagentStart input](https://code.claude.com/docs/en/hooks#subagentstart-input)（快照 L2608）
- [SubagentStop](https://code.claude.com/docs/en/hooks#subagentstop)（快照 L2640）
- [SubagentStop input](https://code.claude.com/docs/en/hooks#subagentstop-input)（快照 L2644）
- [TaskCreated](https://code.claude.com/docs/en/hooks#taskcreated)（快照 L2675）
- [TaskCreated input](https://code.claude.com/docs/en/hooks#taskcreated-input)（快照 L2681）
- [TaskCreated decision control](https://code.claude.com/docs/en/hooks#taskcreated-decision-control)（快照 L2708）
- [TaskCompleted](https://code.claude.com/docs/en/hooks#taskcompleted)（快照 L2730）
- [TaskCompleted input](https://code.claude.com/docs/en/hooks#taskcompleted-input)（快照 L2736）
- [TaskCompleted decision control](https://code.claude.com/docs/en/hooks#taskcompleted-decision-control)（快照 L2764）
- [Stop](https://code.claude.com/docs/en/hooks#stop)（快照 L2787）
- [Stop input](https://code.claude.com/docs/en/hooks#stop-input)（快照 L2797）
- [Stop decision control](https://code.claude.com/docs/en/hooks#stop-decision-control)（快照 L2861）
- [StopFailure](https://code.claude.com/docs/en/hooks#stopfailure)（快照 L2891）
- [StopFailure input](https://code.claude.com/docs/en/hooks#stopfailure-input)（快照 L2895）
- [TeammateIdle](https://code.claude.com/docs/en/hooks#teammateidle)（快照 L2919）
- [TeammateIdle input](https://code.claude.com/docs/en/hooks#teammateidle-input)（快照 L2925）
- [TeammateIdle decision control](https://code.claude.com/docs/en/hooks#teammateidle-decision-control)（快照 L2947）
- [ConfigChange](https://code.claude.com/docs/en/hooks#configchange)（快照 L2967）
- [ConfigChange input](https://code.claude.com/docs/en/hooks#configchange-input)（快照 L3003）
- [ConfigChange decision control](https://code.claude.com/docs/en/hooks#configchange-decision-control)（快照 L3018）
- [CwdChanged](https://code.claude.com/docs/en/hooks#cwdchanged)（快照 L3038）
- [CwdChanged input](https://code.claude.com/docs/en/hooks#cwdchanged-input)（快照 L3046）
- [CwdChanged output](https://code.claude.com/docs/en/hooks#cwdchanged-output)（快照 L3061）
- [DirectoryAdded](https://code.claude.com/docs/en/hooks#directoryadded)（快照 L3073）
- [DirectoryAdded input](https://code.claude.com/docs/en/hooks#directoryadded-input)（快照 L3094）
- [FileChanged](https://code.claude.com/docs/en/hooks#filechanged)（快照 L3119）
- [FileChanged input](https://code.claude.com/docs/en/hooks#filechanged-input)（快照 L3164）
- [FileChanged output](https://code.claude.com/docs/en/hooks#filechanged-output)（快照 L3184）
- [WorktreeCreate](https://code.claude.com/docs/en/hooks#worktreecreate)（快照 L3196）
- [WorktreeCreate input](https://code.claude.com/docs/en/hooks#worktreecreate-input)（快照 L3241）
- [WorktreeCreate output](https://code.claude.com/docs/en/hooks#worktreecreate-output)（快照 L3255）
- [WorktreeRemove](https://code.claude.com/docs/en/hooks#worktreeremove)（快照 L3266）
- [WorktreeRemove input](https://code.claude.com/docs/en/hooks#worktreeremove-input)（快照 L3315）
- [PreCompact](https://code.claude.com/docs/en/hooks#precompact)（快照 L3335）
- [PreCompact input](https://code.claude.com/docs/en/hooks#precompact-input)（快照 L3352）
- [PreCompact output](https://code.claude.com/docs/en/hooks#precompact-output)（快照 L3367）
- [PostCompact](https://code.claude.com/docs/en/hooks#postcompact)（快照 L3371）
- [PostCompact input](https://code.claude.com/docs/en/hooks#postcompact-input)（快照 L3382）
- [PreModelSwitch](https://code.claude.com/docs/en/hooks#premodelswitch)（快照 L3399）
- [PreModelSwitch input](https://code.claude.com/docs/en/hooks#premodelswitch-input)（快照 L3483）
- [PreModelSwitch decision control](https://code.claude.com/docs/en/hooks#premodelswitch-decision-control)（快照 L3519）
- [PreModelSwitch timeouts and other exit codes](https://code.claude.com/docs/en/hooks#premodelswitch-timeouts-and-other-exit-codes)（快照 L3548）
- [PostModelSwitch](https://code.claude.com/docs/en/hooks#postmodelswitch)（快照 L3554）
- [PostModelSwitch input](https://code.claude.com/docs/en/hooks#postmodelswitch-input)（快照 L3591）
- [PostModelSwitch decision control](https://code.claude.com/docs/en/hooks#postmodelswitch-decision-control)（快照 L3597）
- [SessionEnd](https://code.claude.com/docs/en/hooks#sessionend)（快照 L3607）
- [SessionEnd input](https://code.claude.com/docs/en/hooks#sessionend-input)（快照 L3623）
- [Elicitation](https://code.claude.com/docs/en/hooks#elicitation)（快照 L3652）
- [Elicitation input](https://code.claude.com/docs/en/hooks#elicitation-input)（快照 L3660）
- [Elicitation output](https://code.claude.com/docs/en/hooks#elicitation-output)（快照 L3699）
- [Other ways to decline an elicitation](https://code.claude.com/docs/en/hooks#other-ways-to-decline-an-elicitation)（快照 L3741）
- [Answer a form request from a script](https://code.claude.com/docs/en/hooks#answer-a-form-request-from-a-script)（快照 L3763）
- [ElicitationResult](https://code.claude.com/docs/en/hooks#elicitationresult)（快照 L3850）
- [ElicitationResult input](https://code.claude.com/docs/en/hooks#elicitationresult-input)（快照 L3858）
- [ElicitationResult output](https://code.claude.com/docs/en/hooks#elicitationresult-output)（快照 L3875）
- [Prompt-based hooks](https://code.claude.com/docs/en/hooks#prompt-based-hooks)（快照 L3928）
- [How prompt-based hooks work](https://code.claude.com/docs/en/hooks#how-prompt-based-hooks-work)（快照 L3972）
- [Prompt hook configuration](https://code.claude.com/docs/en/hooks#prompt-hook-configuration)（快照 L3980）
- [Response schema](https://code.claude.com/docs/en/hooks#response-schema)（快照 L4013）
- [Check multiple conditions before stopping](https://code.claude.com/docs/en/hooks#check-multiple-conditions-before-stopping)（快照 L4045）
- [Agent-based hooks](https://code.claude.com/docs/en/hooks#agent-based-hooks)（快照 L4067）
- [How agent hooks work](https://code.claude.com/docs/en/hooks#how-agent-hooks-work)（快照 L4075）
- [Agent hook configuration](https://code.claude.com/docs/en/hooks#agent-hook-configuration)（快照 L4086）
- [Run hooks in the background](https://code.claude.com/docs/en/hooks#run-hooks-in-the-background)（快照 L4112）
- [Configure an async hook](https://code.claude.com/docs/en/hooks#configure-an-async-hook)（快照 L4116）
- [How async hooks execute](https://code.claude.com/docs/en/hooks#how-async-hooks-execute)（快照 L4148）
- [Run tests after file changes](https://code.claude.com/docs/en/hooks#run-tests-after-file-changes)（快照 L4163）
- [Limitations](https://code.claude.com/docs/en/hooks#limitations)（快照 L4214）
- [Security considerations](https://code.claude.com/docs/en/hooks#security-considerations)（快照 L4222）
- [Disclaimer](https://code.claude.com/docs/en/hooks#disclaimer)（快照 L4224）
- [Workspace trust](https://code.claude.com/docs/en/hooks#workspace-trust)（快照 L4230）
- [Security best practices](https://code.claude.com/docs/en/hooks#security-best-practices)（快照 L4239）
- [Windows PowerShell tool](https://code.claude.com/docs/en/hooks#windows-powershell-tool)（快照 L4249）
- [Reference scripts by path in PowerShell hooks](https://code.claude.com/docs/en/hooks#reference-scripts-by-path-in-powershell-hooks)（快照 L4272）
- [Debug hooks](https://code.claude.com/docs/en/hooks#debug-hooks)（快照 L4288）

### permissions

[官方页面](https://code.claude.com/docs/en/permissions.md) · SHA-256 `70a451a0e032374fd76562607b8b5cdffd8896c2ff52b69e90c644118df42384`

- [Configure permissions](https://code.claude.com/docs/en/permissions#configure-permissions)（快照 L5）
- [Permission system](https://code.claude.com/docs/en/permissions#permission-system)（快照 L11）
- [Add a comment when you answer a permission prompt](https://code.claude.com/docs/en/permissions#add-a-comment-when-you-answer-a-permission-prompt)（快照 L33）
- [Manage permissions](https://code.claude.com/docs/en/permissions#manage-permissions)（快照 L48）
- [Permission modes](https://code.claude.com/docs/en/permissions#permission-modes)（快照 L70）
- [Permission rule syntax](https://code.claude.com/docs/en/permissions#permission-rule-syntax)（快照 L89）
- [Match all uses of a tool](https://code.claude.com/docs/en/permissions#match-all-uses-of-a-tool)（快照 L93）
- [Use specifiers for fine-grained control](https://code.claude.com/docs/en/permissions#use-specifiers-for-fine-grained-control)（快照 L107）
- [Match by input parameter](https://code.claude.com/docs/en/permissions#match-by-input-parameter)（快照 L117）
- [Wildcard patterns](https://code.claude.com/docs/en/permissions#wildcard-patterns)（快照 L144）
- [Tool name wildcards](https://code.claude.com/docs/en/permissions#tool-name-wildcards)（快照 L191）
- [Tool-specific permission rules](https://code.claude.com/docs/en/permissions#tool-specific-permission-rules)（快照 L209）
- [Bash](https://code.claude.com/docs/en/permissions#bash)（快照 L211）
- [Compound commands](https://code.claude.com/docs/en/permissions#compound-commands)（快照 L215）
- [Wrappers](https://code.claude.com/docs/en/permissions#wrappers)（快照 L227）
- [Exec wrappers and find actions](https://code.claude.com/docs/en/permissions#exec-wrappers-and-find-actions)（快照 L237）
- [What a Bash rule doesn't match](https://code.claude.com/docs/en/permissions#what-a-bash-rule-doesnt-match)（快照 L248）
- [Read-only commands](https://code.claude.com/docs/en/permissions#read-only-commands)（快照 L262）
- [Redirections](https://code.claude.com/docs/en/permissions#redirections)（快照 L302）
- [PowerShell](https://code.claude.com/docs/en/permissions#powershell)（快照 L313）
- [Read and Edit](https://code.claude.com/docs/en/permissions#read-and-edit)（快照 L335）
- [What Read and Edit rules cover](https://code.claude.com/docs/en/permissions#what-read-and-edit-rules-cover)（快照 L339）
- [Write(path), Glob(path), and Grep(path) rules don't match](https://code.claude.com/docs/en/permissions#writepath-globpath-and-greppath-rules-dont-match)（快照 L356）
- [How path patterns match](https://code.claude.com/docs/en/permissions#how-path-patterns-match)（快照 L365）
- [Special characters and ! negation](https://code.claude.com/docs/en/permissions#special-characters-and-negation)（快照 L446）
- [Symlinks](https://code.claude.com/docs/en/permissions#symlinks)（快照 L463）
- [Network paths](https://code.claude.com/docs/en/permissions#network-paths)（快照 L514）
- [WebFetch](https://code.claude.com/docs/en/permissions#webfetch)（快照 L531）
- [Allow or deny every fetch](https://code.claude.com/docs/en/permissions#allow-or-deny-every-fetch)（快照 L543）
- [MCP](https://code.claude.com/docs/en/permissions#mcp)（快照 L572）
- [Agent (subagents)](https://code.claude.com/docs/en/permissions#agent-subagents)（快照 L592）
- [Cd](https://code.claude.com/docs/en/permissions#cd)（快照 L610）
- [Extend permissions with hooks](https://code.claude.com/docs/en/permissions#extend-permissions-with-hooks)（快照 L626）
- [Precedence among rules, hooks, and mods](https://code.claude.com/docs/en/permissions#precedence-among-rules-hooks-and-mods)（快照 L630）
- [Hook approvals in plan mode](https://code.claude.com/docs/en/permissions#hook-approvals-in-plan-mode)（快照 L656）
- [Working directories](https://code.claude.com/docs/en/permissions#working-directories)（快照 L662）
- [Block file-tool reads and writes outside the working directories](https://code.claude.com/docs/en/permissions#block-file-tool-reads-and-writes-outside-the-working-directories)（快照 L676）
- [Move the session to another directory](https://code.claude.com/docs/en/permissions#move-the-session-to-another-directory)（快照 L685）
- [Additional directories grant file access, not configuration](https://code.claude.com/docs/en/permissions#additional-directories-grant-file-access-not-configuration)（快照 L702）
- [Where output styles, hooks, and local settings load from](https://code.claude.com/docs/en/permissions#where-output-styles-hooks-and-local-settings-load-from)（快照 L722）
- [How permissions interact with sandboxing](https://code.claude.com/docs/en/permissions#how-permissions-interact-with-sandboxing)（快照 L734）
- [Managed settings](https://code.claude.com/docs/en/permissions#managed-settings)（快照 L754）
- [Settings precedence](https://code.claude.com/docs/en/permissions#settings-precedence)（快照 L762）
- [Project allow rules and workspace trust](https://code.claude.com/docs/en/permissions#project-allow-rules-and-workspace-trust)（快照 L774）
- [When your local settings file needs trust](https://code.claude.com/docs/en/permissions#when-your-local-settings-file-needs-trust)（快照 L788）
- [What runs before you trust a folder](https://code.claude.com/docs/en/permissions#what-runs-before-you-trust-a-folder)（快照 L801）
- [Example configurations](https://code.claude.com/docs/en/permissions#example-configurations)（快照 L823）
- [See also](https://code.claude.com/docs/en/permissions#see-also)（快照 L827）

### tools-reference

[官方页面](https://code.claude.com/docs/en/tools-reference.md) · SHA-256 `026f6372203b928bbf1d8e1707e5ba9d9bc93d835008c1f90a0a94f1d8ca6665`

- [Tools reference](https://code.claude.com/docs/en/tools-reference#tools-reference)（快照 L5）
- [Configure tools with permission rules and hooks](https://code.claude.com/docs/en/tools-reference#configure-tools-with-permission-rules-and-hooks)（快照 L68）
- [Agent tool behavior](https://code.claude.com/docs/en/tools-reference#agent-tool-behavior)（快照 L97）
- [AskUserQuestion tool behavior](https://code.claude.com/docs/en/tools-reference#askuserquestion-tool-behavior)（快照 L126）
- [Question auto-continue timeout](https://code.claude.com/docs/en/tools-reference#question-auto-continue-timeout)（快照 L132）
- [Bash tool behavior](https://code.claude.com/docs/en/tools-reference#bash-tool-behavior)（快照 L140）
- [What persists between commands](https://code.claude.com/docs/en/tools-reference#what-persists-between-commands)（快照 L144）
- [Timeout and output limits](https://code.claude.com/docs/en/tools-reference#timeout-and-output-limits)（快照 L155）
- [Output limits](https://code.claude.com/docs/en/tools-reference#output-limits)（快照 L166）
- [Background commands](https://code.claude.com/docs/en/tools-reference#background-commands)（快照 L181）
- [When a background command stops](https://code.claude.com/docs/en/tools-reference#when-a-background-command-stops)（快照 L185）
- [Time limit for background commands](https://code.claude.com/docs/en/tools-reference#time-limit-for-background-commands)（快照 L191）
- [Raise the time limit for background commands](https://code.claude.com/docs/en/tools-reference#raise-the-time-limit-for-background-commands)（快照 L206）
- [Foreground commands that move to the background](https://code.claude.com/docs/en/tools-reference#foreground-commands-that-move-to-the-background)（快照 L213）
- [Memory limit on Linux and WSL](https://code.claude.com/docs/en/tools-reference#memory-limit-on-linux-and-wsl)（快照 L224）
- [Edit tool behavior](https://code.claude.com/docs/en/tools-reference#edit-tool-behavior)（快照 L249）
- [Non-UTF-8 files](https://code.claude.com/docs/en/tools-reference#non-utf-8-files)（快照 L265）
- [EndConversation tool behavior](https://code.claude.com/docs/en/tools-reference#endconversation-tool-behavior)（快照 L273）
- [EnterWorktree tool behavior](https://code.claude.com/docs/en/tools-reference#enterworktree-tool-behavior)（快照 L302）
- [Glob tool behavior](https://code.claude.com/docs/en/tools-reference#glob-tool-behavior)（快照 L311）
- [Grep tool behavior](https://code.claude.com/docs/en/tools-reference#grep-tool-behavior)（快照 L335）
- [LSP tool behavior](https://code.claude.com/docs/en/tools-reference#lsp-tool-behavior)（快照 L355）
- [Monitor tool](https://code.claude.com/docs/en/tools-reference#monitor-tool)（快照 L371）
- [WebSocket source](https://code.claude.com/docs/en/tools-reference#websocket-source)（快照 L402）
- [NotebookEdit tool behavior](https://code.claude.com/docs/en/tools-reference#notebookedit-tool-behavior)（快照 L424）
- [PowerShell tool](https://code.claude.com/docs/en/tools-reference#powershell-tool)（快照 L438）
- [Enable the PowerShell tool](https://code.claude.com/docs/en/tools-reference#enable-the-powershell-tool)（快照 L450）
- [Bash deny rules also turn off the PowerShell tool](https://code.claude.com/docs/en/tools-reference#bash-deny-rules-also-turn-off-the-powershell-tool)（快照 L468）
- [Shell selection in settings, hooks, and skills](https://code.claude.com/docs/en/tools-reference#shell-selection-in-settings-hooks-and-skills)（快照 L479）
- [Exit code 1 from searches and git diff in PowerShell](https://code.claude.com/docs/en/tools-reference#exit-code-1-from-searches-and-git-diff-in-powershell)（快照 L491）
- [Windows encoding and exit codes](https://code.claude.com/docs/en/tools-reference#windows-encoding-and-exit-codes)（快照 L497）
- [Preview limitations](https://code.claude.com/docs/en/tools-reference#preview-limitations)（快照 L506）
- [Read tool behavior](https://code.claude.com/docs/en/tools-reference#read-tool-behavior)（快照 L513）
- [Large files](https://code.claude.com/docs/en/tools-reference#large-files)（快照 L533）
- [SendFeedback tool behavior](https://code.claude.com/docs/en/tools-reference#sendfeedback-tool-behavior)（快照 L542）
- [What you see when Claude drafts](https://code.claude.com/docs/en/tools-reference#what-you-see-when-claude-drafts)（快照 L551）
- [Review and edit a draft](https://code.claude.com/docs/en/tools-reference#review-and-edit-a-draft)（快照 L557）
- [Send a draft](https://code.claude.com/docs/en/tools-reference#send-a-draft)（快照 L567）
- [Discard or keep a draft](https://code.claude.com/docs/en/tools-reference#discard-or-keep-a-draft)（快照 L582）
- [Turn Claude-drafted feedback off](https://code.claude.com/docs/en/tools-reference#turn-claude-drafted-feedback-off)（快照 L586）
- [Sessions without Claude-drafted feedback](https://code.claude.com/docs/en/tools-reference#sessions-without-claude-drafted-feedback)（快照 L590）
- [Task tool availability](https://code.claude.com/docs/en/tools-reference#task-tool-availability)（快照 L600）
- [Task-tracking tools in subagents and agent teams](https://code.claude.com/docs/en/tools-reference#task-tracking-tools-in-subagents-and-agent-teams)（快照 L617）
- [WebFetch tool behavior](https://code.claude.com/docs/en/tools-reference#webfetch-tool-behavior)（快照 L628）
- [WebFetch availability](https://code.claude.com/docs/en/tools-reference#webfetch-availability)（快照 L660）
- [WebSearch tool behavior](https://code.claude.com/docs/en/tools-reference#websearch-tool-behavior)（快照 L668）
- [Session search limit](https://code.claude.com/docs/en/tools-reference#session-search-limit)（快照 L684）
- [Write tool behavior](https://code.claude.com/docs/en/tools-reference#write-tool-behavior)（快照 L698）
- [Check which tools are available](https://code.claude.com/docs/en/tools-reference#check-which-tools-are-available)（快照 L714）
- [See also](https://code.claude.com/docs/en/tools-reference#see-also)（快照 L728）

### mcp

[官方页面](https://code.claude.com/docs/en/mcp.md) · SHA-256 `08a59d3eeeb80da9f94a4f79f1f1179b5cd165c464e7805f8fdc8843ab9c6db7`

- [Connect Claude Code to tools via MCP](https://code.claude.com/docs/en/mcp#connect-claude-code-to-tools-via-mcp)（快照 L5）
- [What you can do with MCP](https://code.claude.com/docs/en/mcp#what-you-can-do-with-mcp)（快照 L15）
- [Find and build MCP servers](https://code.claude.com/docs/en/mcp#find-and-build-mcp-servers)（快照 L26）
- [Installing MCP servers](https://code.claude.com/docs/en/mcp#installing-mcp-servers)（快照 L61）
- [Option 1: Add a remote HTTP server](https://code.claude.com/docs/en/mcp#option-1-add-a-remote-http-server)（快照 L65）
- [Option 2: Add a remote SSE server](https://code.claude.com/docs/en/mcp#option-2-add-a-remote-sse-server)（快照 L91）
- [Option 3: Add a local stdio server](https://code.claude.com/docs/en/mcp#option-3-add-a-local-stdio-server)（快照 L113）
- [How Claude Code stops a stdio server](https://code.claude.com/docs/en/mcp#how-claude-code-stops-a-stdio-server)（快照 L145）
- [Option 4: Add a remote WebSocket server](https://code.claude.com/docs/en/mcp#option-4-add-a-remote-websocket-server)（快照 L154）
- [Add a server from setup instructions written for another client](https://code.claude.com/docs/en/mcp#add-a-server-from-setup-instructions-written-for-another-client)（快照 L167）
- [Add a server from a URL](https://code.claude.com/docs/en/mcp#add-a-server-from-a-url)（快照 L177）
- [Add a server from an npx, uvx, or binary command](https://code.claude.com/docs/en/mcp#add-a-server-from-an-npx-uvx-or-binary-command)（快照 L187）
- [Add a server from an mcpServers JSON block](https://code.claude.com/docs/en/mcp#add-a-server-from-an-mcpservers-json-block)（快照 L197）
- [Managing your servers](https://code.claude.com/docs/en/mcp#managing-your-servers)（快照 L227）
- [Server status](https://code.claude.com/docs/en/mcp#server-status)（快照 L247）
- [Project server approvals and workspace trust](https://code.claude.com/docs/en/mcp#project-server-approvals-and-workspace-trust)（快照 L260）
- [Server status detail](https://code.claude.com/docs/en/mcp#server-status-detail)（快照 L274）
- [Configuration warnings](https://code.claude.com/docs/en/mcp#configuration-warnings)（快照 L296）
- [Tool availability](https://code.claude.com/docs/en/mcp#tool-availability)（快照 L305）
- [Disable a server without removing it](https://code.claude.com/docs/en/mcp#disable-a-server-without-removing-it)（快照 L329）
- [MCP client runtimes](https://code.claude.com/docs/en/mcp#mcp-client-runtimes)（快照 L342）
- [Dynamic tool updates](https://code.claude.com/docs/en/mcp#dynamic-tool-updates)（快照 L366）
- [Notification streams on the v2 runtime](https://code.claude.com/docs/en/mcp#notification-streams-on-the-v2-runtime)（快照 L375）
- [Automatic reconnection](https://code.claude.com/docs/en/mcp#automatic-reconnection)（快照 L384）
- [Mid-session drops of a remote server](https://code.claude.com/docs/en/mcp#mid-session-drops-of-a-remote-server)（快照 L388）
- [Failed first connections](https://code.claude.com/docs/en/mcp#failed-first-connections)（快照 L397）
- [Stdio servers that exit or fail to start](https://code.claude.com/docs/en/mcp#stdio-servers-that-exit-or-fail-to-start)（快照 L407）
- [Failed discovery requests](https://code.claude.com/docs/en/mcp#failed-discovery-requests)（快照 L417）
- [Retry failed servers yourself](https://code.claude.com/docs/en/mcp#retry-failed-servers-yourself)（快照 L421）
- [How Claude learns that a server failed](https://code.claude.com/docs/en/mcp#how-claude-learns-that-a-server-failed)（快照 L425）
- [Push messages with channels](https://code.claude.com/docs/en/mcp#push-messages-with-channels)（快照 L432）
- [Time limits on MCP tool calls](https://code.claude.com/docs/en/mcp#time-limits-on-mcp-tool-calls)（快照 L455）
- [Automatic backgrounding of long tool calls](https://code.claude.com/docs/en/mcp#automatic-backgrounding-of-long-tool-calls)（快照 L472）
- [MCP tasks that run on the server](https://code.claude.com/docs/en/mcp#mcp-tasks-that-run-on-the-server)（快照 L495）
- [Stop an MCP task or get its result](https://code.claude.com/docs/en/mcp#stop-an-mcp-task-or-get-its-result)（快照 L505）
- [Answer a question from an MCP task](https://code.claude.com/docs/en/mcp#answer-a-question-from-an-mcp-task)（快照 L517）
- [Exit, clear, or resume while an MCP task runs](https://code.claude.com/docs/en/mcp#exit-clear-or-resume-while-an-mcp-task-runs)（快照 L523）
- [What a call needs to become an MCP task](https://code.claude.com/docs/en/mcp#what-a-call-needs-to-become-an-mcp-task)（快照 L535）
- [Status messages on an MCP task](https://code.claude.com/docs/en/mcp#status-messages-on-an-mcp-task)（快照 L553）
- [Time limits on MCP tasks](https://code.claude.com/docs/en/mcp#time-limits-on-mcp-tasks)（快照 L570）
- [Make Claude wait for the result of an MCP task](https://code.claude.com/docs/en/mcp#make-claude-wait-for-the-result-of-an-mcp-task)（快照 L574）
- [MCP tasks for server authors](https://code.claude.com/docs/en/mcp#mcp-tasks-for-server-authors)（快照 L593）
- [Answer the call with a task](https://code.claude.com/docs/en/mcp#answer-the-call-with-a-task)（快照 L597）
- [Report status, results, and questions](https://code.claude.com/docs/en/mcp#report-status-results-and-questions)（快照 L627）
- [Plugin-provided MCP servers](https://code.claude.com/docs/en/mcp#plugin-provided-mcp-servers)（快照 L658）
- [MCP installation scopes](https://code.claude.com/docs/en/mcp#mcp-installation-scopes)（快照 L738）
- [Local scope](https://code.claude.com/docs/en/mcp#local-scope)（快照 L748）
- [Project scope](https://code.claude.com/docs/en/mcp#project-scope)（快照 L781）
- [User scope](https://code.claude.com/docs/en/mcp#user-scope)（快照 L813）
- [Scope hierarchy and precedence](https://code.claude.com/docs/en/mcp#scope-hierarchy-and-precedence)（快照 L822）
- [Environment variable expansion in .mcp.json](https://code.claude.com/docs/en/mcp#environment-variable-expansion-in-mcpjson)（快照 L840）
- [Example with variable expansion](https://code.claude.com/docs/en/mcp#example-with-variable-expansion)（快照 L849）
- [Unset variables without a default](https://code.claude.com/docs/en/mcp#unset-variables-without-a-default)（快照 L867）
- [Variables set to an empty string](https://code.claude.com/docs/en/mcp#variables-set-to-an-empty-string)（快照 L871）
- [Credential variables that read as empty](https://code.claude.com/docs/en/mcp#credential-variables-that-read-as-empty)（快照 L875）
- [How references appear in /mcp and CLI output](https://code.claude.com/docs/en/mcp#how-references-appear-in-mcp-and-cli-output)（快照 L891）
- [Practical examples](https://code.claude.com/docs/en/mcp#practical-examples)（快照 L904）
- [Example: Connect to GitHub for code reviews](https://code.claude.com/docs/en/mcp#example-connect-to-github-for-code-reviews)（快照 L906）
- [Example: Query your PostgreSQL database](https://code.claude.com/docs/en/mcp#example-query-your-postgresql-database)（快照 L931）
- [Authenticate with remote MCP servers](https://code.claude.com/docs/en/mcp#authenticate-with-remote-mcp-servers)（快照 L956）
- [Authenticate from the command line](https://code.claude.com/docs/en/mcp#authenticate-from-the-command-line)（快照 L1014）
- [Use a fixed OAuth callback port](https://code.claude.com/docs/en/mcp#use-a-fixed-oauth-callback-port)（快照 L1030）
- [Use pre-configured OAuth credentials](https://code.claude.com/docs/en/mcp#use-pre-configured-oauth-credentials)（快照 L1043）
- [Override OAuth metadata discovery](https://code.claude.com/docs/en/mcp#override-oauth-metadata-discovery)（快照 L1113）
- [Restrict OAuth scopes](https://code.claude.com/docs/en/mcp#restrict-oauth-scopes)（快照 L1135）
- [Use OAuth with a server behind an authenticating proxy](https://code.claude.com/docs/en/mcp#use-oauth-with-a-server-behind-an-authenticating-proxy)（快照 L1163）
- [Use dynamic headers for custom authentication](https://code.claude.com/docs/en/mcp#use-dynamic-headers-for-custom-authentication)（快照 L1170）
- [Where the helper runs](https://code.claude.com/docs/en/mcp#where-the-helper-runs)（快照 L1227）
- [Which variables a helper can read](https://code.claude.com/docs/en/mcp#which-variables-a-helper-can-read)（快照 L1240）
- [Trust a folder before its headersHelper runs](https://code.claude.com/docs/en/mcp#trust-a-folder-before-its-headershelper-runs)（快照 L1251）
- [Sign in to an MCP server behind a gateway that requires a header](https://code.claude.com/docs/en/mcp#sign-in-to-an-mcp-server-behind-a-gateway-that-requires-a-header)（快照 L1261）
- [Add MCP servers from JSON configuration](https://code.claude.com/docs/en/mcp#add-mcp-servers-from-json-configuration)（快照 L1273）
- [Import MCP servers from Claude Desktop](https://code.claude.com/docs/en/mcp#import-mcp-servers-from-claude-desktop)（快照 L1307）
- [Use MCP servers from claude.ai](https://code.claude.com/docs/en/mcp#use-mcp-servers-from-claudeai)（快照 L1340）
- [How connectors reach Claude Code](https://code.claude.com/docs/en/mcp#how-connectors-reach-claude-code)（快照 L1392）
- [Organization controls on connector tools](https://code.claude.com/docs/en/mcp#organization-controls-on-connector-tools)（快照 L1407）
- [Disable claude.ai connectors](https://code.claude.com/docs/en/mcp#disable-claudeai-connectors)（快照 L1416）
- [Use Claude Code as an MCP server](https://code.claude.com/docs/en/mcp#use-claude-code-as-an-mcp-server)（快照 L1436）
- [Read a background command's output as an MCP client](https://code.claude.com/docs/en/mcp#read-a-background-commands-output-as-an-mcp-client)（快照 L1496）
- [MCP output limits and warnings](https://code.claude.com/docs/en/mcp#mcp-output-limits-and-warnings)（快照 L1511）
- [Raise the limit for a specific tool](https://code.claude.com/docs/en/mcp#raise-the-limit-for-a-specific-tool)（快照 L1535）
- [Images in tool results](https://code.claude.com/docs/en/mcp#images-in-tool-results)（快照 L1553）
- [Tool input schemas with a root-level combinator](https://code.claude.com/docs/en/mcp#tool-input-schemas-with-a-root-level-combinator)（快照 L1561）
- [Tools with invalid input schemas](https://code.claude.com/docs/en/mcp#tools-with-invalid-input-schemas)（快照 L1574）
- [Tools whose input schema the API refuses](https://code.claude.com/docs/en/mcp#tools-whose-input-schema-the-api-refuses)（快照 L1596）
- [Tools with names longer than 128 characters](https://code.claude.com/docs/en/mcp#tools-with-names-longer-than-128-characters)（快照 L1606）
- [Require approval for a specific tool](https://code.claude.com/docs/en/mcp#require-approval-for-a-specific-tool)（快照 L1612）
- [Mark tools that are safe to call twice](https://code.claude.com/docs/en/mcp#mark-tools-that-are-safe-to-call-twice)（快照 L1638）
- [Respond to MCP elicitation requests](https://code.claude.com/docs/en/mcp#respond-to-mcp-elicitation-requests)（快照 L1658）
- [Answer an elicitation request in a cloud session](https://code.claude.com/docs/en/mcp#answer-an-elicitation-request-in-a-cloud-session)（快照 L1673）
- [Elicitation modes Claude Code declares](https://code.claude.com/docs/en/mcp#elicitation-modes-claude-code-declares)（快照 L1684）
- [Use MCP resources](https://code.claude.com/docs/en/mcp#use-mcp-resources)（快照 L1695）
- [Reference MCP resources](https://code.claude.com/docs/en/mcp#reference-mcp-resources)（快照 L1699）
- [Scale with MCP tool search](https://code.claude.com/docs/en/mcp#scale-with-mcp-tool-search)（快照 L1736）
- [Tool search for MCP server authors](https://code.claude.com/docs/en/mcp#tool-search-for-mcp-server-authors)（快照 L1744）
- [Change the description length limits](https://code.claude.com/docs/en/mcp#change-the-description-length-limits)（快照 L1763）
- [Mark a tool to load upfront or stay deferred](https://code.claude.com/docs/en/mcp#mark-a-tool-to-load-upfront-or-stay-deferred)（快照 L1769）
- [Configure tool search](https://code.claude.com/docs/en/mcp#configure-tool-search)（快照 L1790）
- [Tool search through an LLM gateway](https://code.claude.com/docs/en/mcp#tool-search-through-an-llm-gateway)（快照 L1837）
- [Tools that stay deferred below the ENABLETOOLSEARCH=auto threshold](https://code.claude.com/docs/en/mcp#tools-that-stay-deferred-below-the-enabletoolsearchauto-threshold)（快照 L1850）
- [Exempt a server from deferral](https://code.claude.com/docs/en/mcp#exempt-a-server-from-deferral)（快照 L1854）
- [Defer a server's tools](https://code.claude.com/docs/en/mcp#defer-a-servers-tools)（快照 L1876）
- [Use MCP prompts as commands](https://code.claude.com/docs/en/mcp#use-mcp-prompts-as-commands)（快照 L1880）
- [Execute MCP prompts](https://code.claude.com/docs/en/mcp#execute-mcp-prompts)（快照 L1886）
- [Managed MCP configuration](https://code.claude.com/docs/en/mcp#managed-mcp-configuration)（快照 L1919）

### skills

[官方页面](https://code.claude.com/docs/en/skills.md) · SHA-256 `977bb9f8d6a004c37e6731afd94bc3ad7bba1e64a2b2d7e7f22df910d4b06287`

- [Extend Claude with skills](https://code.claude.com/docs/en/skills#extend-claude-with-skills)（快照 L5）
- [Bundled skills](https://code.claude.com/docs/en/skills#bundled-skills)（快照 L21）
- [Check your setup with /doctor](https://code.claude.com/docs/en/skills#check-your-setup-with-doctor)（快照 L37）
- [Run and verify your app](https://code.claude.com/docs/en/skills#run-and-verify-your-app)（快照 L51）
- [Run your checks before each commit](https://code.claude.com/docs/en/skills#run-your-checks-before-each-commit)（快照 L69）
- [Work on Claude API projects](https://code.claude.com/docs/en/skills#work-on-claude-api-projects)（快照 L77）
- [Getting started](https://code.claude.com/docs/en/skills#getting-started)（快照 L98）
- [Create your first skill](https://code.claude.com/docs/en/skills#create-your-first-skill)（快照 L100）
- [Choose where skills load](https://code.claude.com/docs/en/skills#choose-where-skills-load)（快照 L152）
- [Load skills in monorepos and subdirectories](https://code.claude.com/docs/en/skills#load-skills-in-monorepos-and-subdirectories)（快照 L175）
- [Load skills from a directory outside the project](https://code.claude.com/docs/en/skills#load-skills-from-a-directory-outside-the-project)（快照 L188）
- [Run a same-named skill from an added directory](https://code.claude.com/docs/en/skills#run-a-same-named-skill-from-an-added-directory)（快照 L196）
- [Resolve skills that share a name](https://code.claude.com/docs/en/skills#resolve-skills-that-share-a-name)（快照 L205）
- [Use skills in Cowork and cloud sessions](https://code.claude.com/docs/en/skills#use-skills-in-cowork-and-cloud-sessions)（快照 L221）
- [Skills synced from claude.ai](https://code.claude.com/docs/en/skills#skills-synced-from-claudeai)（快照 L232）
- [Where synced skills load](https://code.claude.com/docs/en/skills#where-synced-skills-load)（快照 L238）
- [When a synced skill name matches another command](https://code.claude.com/docs/en/skills#when-a-synced-skill-name-matches-another-command)（快照 L272）
- [Names reserved for synced skills](https://code.claude.com/docs/en/skills#names-reserved-for-synced-skills)（快照 L293）
- [How Claude Code handles the frontmatter of a synced skill](https://code.claude.com/docs/en/skills#how-claude-code-handles-the-frontmatter-of-a-synced-skill)（快照 L301）
- [How Claude Code handles the body of a synced skill](https://code.claude.com/docs/en/skills#how-claude-code-handles-the-body-of-a-synced-skill)（快照 L308）
- [Edit a skill during a session](https://code.claude.com/docs/en/skills#edit-a-skill-during-a-session)（快照 L316）
- [Remove a skill](https://code.claude.com/docs/en/skills#remove-a-skill)（快照 L324）
- [Configure skills](https://code.claude.com/docs/en/skills#configure-skills)（快照 L336）
- [Types of skill content](https://code.claude.com/docs/en/skills#types-of-skill-content)（快照 L340）
- [Frontmatter reference](https://code.claude.com/docs/en/skills#frontmatter-reference)（快照 L376）
- [Using skill frontmatter outside Claude Code](https://code.claude.com/docs/en/skills#using-skill-frontmatter-outside-claude-code)（快照 L418）
- [How a skill gets its command name](https://code.claude.com/docs/en/skills#how-a-skill-gets-its-command-name)（快照 L437）
- [Characters a skill name can't hold](https://code.claude.com/docs/en/skills#characters-a-skill-name-cant-hold)（快照 L460）
- [Available string substitutions](https://code.claude.com/docs/en/skills#available-string-substitutions)（快照 L477）
- [Add supporting files](https://code.claude.com/docs/en/skills#add-supporting-files)（快照 L529）
- [Control who invokes a skill](https://code.claude.com/docs/en/skills#control-who-invokes-a-skill)（快照 L555）
- [Where you write the skill's name](https://code.claude.com/docs/en/skills#where-you-write-the-skills-name)（快照 L594）
- [Skill content lifecycle](https://code.claude.com/docs/en/skills#skill-content-lifecycle)（快照 L605）
- [Pre-approve tools for a skill](https://code.claude.com/docs/en/skills#pre-approve-tools-for-a-skill)（快照 L615）
- [When managed settings lock hooks to plugins](https://code.claude.com/docs/en/skills#when-managed-settings-lock-hooks-to-plugins)（快照 L634）
- [When only managed permission rules apply](https://code.claude.com/docs/en/skills#when-only-managed-permission-rules-apply)（快照 L641）
- [Pass arguments to skills](https://code.claude.com/docs/en/skills#pass-arguments-to-skills)（快照 L647）
- [Stack several skills in one message](https://code.claude.com/docs/en/skills#stack-several-skills-in-one-message)（快照 L697）
- [Advanced patterns](https://code.claude.com/docs/en/skills#advanced-patterns)（快照 L703）
- [Inject dynamic context](https://code.claude.com/docs/en/skills#inject-dynamic-context)（快照 L705）
- [How injected commands run](https://code.claude.com/docs/en/skills#how-injected-commands-run)（快照 L751）
- [When an injected command fails](https://code.claude.com/docs/en/skills#when-an-injected-command-fails)（快照 L768）
- [When no shell command was run](https://code.claude.com/docs/en/skills#when-no-shell-command-was-run)（快照 L781）
- [Permission checks on injected commands](https://code.claude.com/docs/en/skills#permission-checks-on-injected-commands)（快照 L785）
- [Run skills in a subagent](https://code.claude.com/docs/en/skills#run-skills-in-a-subagent)（快照 L793）
- [Example: Research skill using Explore agent](https://code.claude.com/docs/en/skills#example-research-skill-using-explore-agent)（快照 L831）
- [Restrict Claude's skill access](https://code.claude.com/docs/en/skills#restrict-claudes-skill-access)（快照 L859）
- [Override skill visibility from settings](https://code.claude.com/docs/en/skills#override-skill-visibility-from-settings)（快照 L909）
- [Find unused skills](https://code.claude.com/docs/en/skills#find-unused-skills)（快照 L943）
- [Evaluate and iterate on a skill](https://code.claude.com/docs/en/skills#evaluate-and-iterate-on-a-skill)（快照 L951）
- [Run evals with skill-creator](https://code.claude.com/docs/en/skills#run-evals-with-skill-creator)（快照 L964）
- [Share skills](https://code.claude.com/docs/en/skills#share-skills)（快照 L989）
- [Generate visual output](https://code.claude.com/docs/en/skills#generate-visual-output)（快照 L997）
- [Troubleshooting](https://code.claude.com/docs/en/skills#troubleshooting)（快照 L1188）
- [Skill not triggering](https://code.claude.com/docs/en/skills#skill-not-triggering)（快照 L1190）
- [Skill triggers too often](https://code.claude.com/docs/en/skills#skill-triggers-too-often)（快照 L1207）
- [Claude stops following a skill](https://code.claude.com/docs/en/skills#claude-stops-following-a-skill)（快照 L1214）
- [Skill descriptions are cut short](https://code.claude.com/docs/en/skills#skill-descriptions-are-cut-short)（快照 L1222）
- [Angle brackets in a skill description show as &lt; and &gt;](https://code.claude.com/docs/en/skills#angle-brackets-in-a-skill-description-show-as-lt-and-gt)（快照 L1232）
- [Personal skills disappeared](https://code.claude.com/docs/en/skills#personal-skills-disappeared)（快照 L1239）
- [Related resources](https://code.claude.com/docs/en/skills#related-resources)（快照 L1247）

### sub-agents

[官方页面](https://code.claude.com/docs/en/sub-agents.md) · SHA-256 `db8a532d4c04d8cec27622b3afd68f86f8d96efa121f4b498dcb430e2bc543b8`

- [Create custom subagents](https://code.claude.com/docs/en/sub-agents#create-custom-subagents)（快照 L5）
- [Built-in subagents](https://code.claude.com/docs/en/sub-agents#built-in-subagents)（快照 L29）
- [Quickstart: create your first subagent](https://code.claude.com/docs/en/sub-agents#quickstart-create-your-first-subagent)（快照 L92）
- [Configure subagents](https://code.claude.com/docs/en/sub-agents#configure-subagents)（快照 L150）
- [Choose the subagent scope](https://code.claude.com/docs/en/sub-agents#choose-the-subagent-scope)（快照 L154）
- [Write subagent files](https://code.claude.com/docs/en/sub-agents#write-subagent-files)（快照 L240）
- [Frontmatter reference](https://code.claude.com/docs/en/sub-agents#frontmatter-reference)（快照 L287）
- [Subagent files Claude Code skips](https://code.claude.com/docs/en/sub-agents#subagent-files-claude-code-skips)（快照 L329）
- [Choose a model](https://code.claude.com/docs/en/sub-agents#choose-a-model)（快照 L347）
- [Run every subagent on one model](https://code.claude.com/docs/en/sub-agents#run-every-subagent-on-one-model)（快照 L388）
- [Choose an effort level](https://code.claude.com/docs/en/sub-agents#choose-an-effort-level)（快照 L413）
- [When a subagent has no effort field or parameter](https://code.claude.com/docs/en/sub-agents#when-a-subagent-has-no-effort-field-or-parameter)（快照 L419）
- [Control subagent capabilities](https://code.claude.com/docs/en/sub-agents#control-subagent-capabilities)（快照 L423）
- [Available tools](https://code.claude.com/docs/en/sub-agents#available-tools)（快照 L427）
- [Restrict which tools a subagent can use](https://code.claude.com/docs/en/sub-agents#restrict-which-tools-a-subagent-can-use)（快照 L448）
- [Restrict which subagents can be spawned](https://code.claude.com/docs/en/sub-agents#restrict-which-subagents-can-be-spawned)（快照 L501）
- [Scope MCP servers to a subagent](https://code.claude.com/docs/en/sub-agents#scope-mcp-servers-to-a-subagent)（快照 L529）
- [Trust required for inline MCP servers](https://code.claude.com/docs/en/sub-agents#trust-required-for-inline-mcp-servers)（快照 L575）
- [Permission modes](https://code.claude.com/docs/en/sub-agents#permission-modes)（快照 L588）
- [Preload skills into subagents](https://code.claude.com/docs/en/sub-agents#preload-skills-into-subagents)（快照 L611）
- [Enable persistent memory](https://code.claude.com/docs/en/sub-agents#enable-persistent-memory)（快照 L637）
- [Conditional rules with hooks](https://code.claude.com/docs/en/sub-agents#conditional-rules-with-hooks)（快照 L682）
- [Disable specific subagents](https://code.claude.com/docs/en/sub-agents#disable-specific-subagents)（快照 L730）
- [Define hooks for subagents](https://code.claude.com/docs/en/sub-agents#define-hooks-for-subagents)（快照 L750）
- [Hooks in subagent frontmatter](https://code.claude.com/docs/en/sub-agents#hooks-in-subagent-frontmatter)（快照 L759）
- [Project-level hooks for subagent events](https://code.claude.com/docs/en/sub-agents#project-level-hooks-for-subagent-events)（快照 L801）
- [Work with subagents](https://code.claude.com/docs/en/sub-agents#work-with-subagents)（快照 L838）
- [Understand automatic delegation](https://code.claude.com/docs/en/sub-agents#understand-automatic-delegation)（快照 L840）
- [Invoke subagents explicitly](https://code.claude.com/docs/en/sub-agents#invoke-subagents-explicitly)（快照 L848）
- [Run subagents in foreground or background](https://code.claude.com/docs/en/sub-agents#run-subagents-in-foreground-or-background)（快照 L911）
- [Which subagents run in the background](https://code.claude.com/docs/en/sub-agents#which-subagents-run-in-the-background)（快照 L918）
- [Let Claude wait for a subagent](https://code.claude.com/docs/en/sub-agents#let-claude-wait-for-a-subagent)（快照 L927）
- [Tools, permissions, and results of background subagents](https://code.claude.com/docs/en/sub-agents#tools-permissions-and-results-of-background-subagents)（快照 L947）
- [Finished subagents in the panel and task list](https://code.claude.com/docs/en/sub-agents#finished-subagents-in-the-panel-and-task-list)（快照 L957）
- [Subagent names](https://code.claude.com/docs/en/sub-agents#subagent-names)（快照 L966）
- [API errors in subagents](https://code.claude.com/docs/en/sub-agents#api-errors-in-subagents)（快照 L972）
- [Subagent output scanning](https://code.claude.com/docs/en/sub-agents#subagent-output-scanning)（快照 L991）
- [Common patterns](https://code.claude.com/docs/en/sub-agents#common-patterns)（快照 L1004）
- [Isolate high-volume operations](https://code.claude.com/docs/en/sub-agents#isolate-high-volume-operations)（快照 L1006）
- [Run parallel research](https://code.claude.com/docs/en/sub-agents#run-parallel-research)（快照 L1014）
- [Chain subagents](https://code.claude.com/docs/en/sub-agents#chain-subagents)（快照 L1030）
- [Choose between subagents and main conversation](https://code.claude.com/docs/en/sub-agents#choose-between-subagents-and-main-conversation)（快照 L1038）
- [Let subagents spawn their own subagents](https://code.claude.com/docs/en/sub-agents#let-subagents-spawn-their-own-subagents)（快照 L1057）
- [Concurrent subagent limit](https://code.claude.com/docs/en/sub-agents#concurrent-subagent-limit)（快照 L1082）
- [Manage subagent context](https://code.claude.com/docs/en/sub-agents#manage-subagent-context)（快照 L1095）
- [What loads at startup](https://code.claude.com/docs/en/sub-agents#what-loads-at-startup)（快照 L1097）
- [Resume subagents](https://code.claude.com/docs/en/sub-agents#resume-subagents)（快照 L1122）
- [Auto-compaction](https://code.claude.com/docs/en/sub-agents#auto-compaction)（快照 L1176）
- [Fork the current conversation](https://code.claude.com/docs/en/sub-agents#fork-the-current-conversation)（快照 L1216）
- [Observe and steer running forks](https://code.claude.com/docs/en/sub-agents#observe-and-steer-running-forks)（快照 L1234）
- [How forks differ from other subagents](https://code.claude.com/docs/en/sub-agents#how-forks-differ-from-other-subagents)（快照 L1256）
- [Turn fork mode off](https://code.claude.com/docs/en/sub-agents#turn-fork-mode-off)（快照 L1271）
- [Example subagents](https://code.claude.com/docs/en/sub-agents#example-subagents)（快照 L1280）
- [Code reviewer](https://code.claude.com/docs/en/sub-agents#code-reviewer)（快照 L1293）
- [Debugger](https://code.claude.com/docs/en/sub-agents#debugger)（快照 L1330）
- [Data scientist](https://code.claude.com/docs/en/sub-agents#data-scientist)（快照 L1367）
- [Database query validator](https://code.claude.com/docs/en/sub-agents#database-query-validator)（快照 L1404）
- [Next steps](https://code.claude.com/docs/en/sub-agents#next-steps)（快照 L1470）

### output-styles

[官方页面](https://code.claude.com/docs/en/output-styles.md) · SHA-256 `74bc7dfd0e61dc4a2cd5ffaca349f40702b49c33f9fba7cb4334b1d623a1bda1`

- [Output styles](https://code.claude.com/docs/en/output-styles#output-styles)（快照 L5）
- [Built-in output styles](https://code.claude.com/docs/en/output-styles#built-in-output-styles)（快照 L24）
- [Default](https://code.claude.com/docs/en/output-styles#default)（快照 L37）
- [Proactive](https://code.claude.com/docs/en/output-styles#proactive)（快照 L43）
- [Concise](https://code.claude.com/docs/en/output-styles#concise)（快照 L51）
- [Explanatory](https://code.claude.com/docs/en/output-styles#explanatory)（快照 L60）
- [Learning](https://code.claude.com/docs/en/output-styles#learning)（快照 L73）
- [Change your output style](https://code.claude.com/docs/en/output-styles#change-your-output-style)（快照 L91）
- [Create a custom output style](https://code.claude.com/docs/en/output-styles#create-a-custom-output-style)（快照 L116）
- [Frontmatter reference](https://code.claude.com/docs/en/output-styles#frontmatter-reference)（快照 L158）
- [Choose between an output style and other features](https://code.claude.com/docs/en/output-styles#choose-between-an-output-style-and-other-features)（快照 L169）
- [How output styles work](https://code.claude.com/docs/en/output-styles#how-output-styles-work)（快照 L186）
- [Related resources](https://code.claude.com/docs/en/output-styles#related-resources)（快照 L199）

### plugins/manifest-reference

[官方页面](https://code.claude.com/docs/en/plugins/manifest-reference.md) · SHA-256 `b0f8e2f9c1e5c05b3fd975f15a6c85fb9bae15cc81b07b90137b065af09b7fce`

- [Plugin manifest reference](https://code.claude.com/docs/en/plugins/manifest-reference#plugin-manifest-reference)（快照 L5）
- [Manifest file](https://code.claude.com/docs/en/plugins/manifest-reference#manifest-file)（快照 L28）
- [Unrecognized fields](https://code.claude.com/docs/en/plugins/manifest-reference#unrecognized-fields)（快照 L92）
- [Validate the manifest](https://code.claude.com/docs/en/plugins/manifest-reference#validate-the-manifest)（快照 L99）
- [Fields](https://code.claude.com/docs/en/plugins/manifest-reference#fields)（快照 L118）
- [name](https://code.claude.com/docs/en/plugins/manifest-reference#name)（快照 L163）
- [displayName](https://code.claude.com/docs/en/plugins/manifest-reference#displayname)（快照 L180）
- [version](https://code.claude.com/docs/en/plugins/manifest-reference#version)（快照 L186）
- [metadata](https://code.claude.com/docs/en/plugins/manifest-reference#metadata)（快照 L190）
- [Directory listing fields](https://code.claude.com/docs/en/plugins/manifest-reference#directory-listing-fields)（快照 L194）
- [defaultEnabled](https://code.claude.com/docs/en/plugins/manifest-reference#defaultenabled)（快照 L204）
- [dependencies](https://code.claude.com/docs/en/plugins/manifest-reference#dependencies)（快照 L210）
- [settings](https://code.claude.com/docs/en/plugins/manifest-reference#settings)（快照 L214）
- [Component path forms](https://code.claude.com/docs/en/plugins/manifest-reference#component-path-forms)（快照 L218）
- [Path-only fields](https://code.claude.com/docs/en/plugins/manifest-reference#path-only-fields)（快照 L222）
- [commands](https://code.claude.com/docs/en/plugins/manifest-reference#commands)（快照 L234）
- [hooks](https://code.claude.com/docs/en/plugins/manifest-reference#hooks)（快照 L260）
- [mcpServers](https://code.claude.com/docs/en/plugins/manifest-reference#mcpservers)（快照 L303）
- [lspServers](https://code.claude.com/docs/en/plugins/manifest-reference#lspservers)（快照 L320）
- [monitors](https://code.claude.com/docs/en/plugins/manifest-reference#monitors)（快照 L361）
- [Path rules](https://code.claude.com/docs/en/plugins/manifest-reference#path-rules)（快照 L393）
- [Containment and existence](https://code.claude.com/docs/en/plugins/manifest-reference#containment-and-existence)（快照 L402）
- [How each key combines with its default location](https://code.claude.com/docs/en/plugins/manifest-reference#how-each-key-combines-with-its-default-location)（快照 L411）
- [User configuration](https://code.claude.com/docs/en/plugins/manifest-reference#user-configuration)（快照 L423）
- [Limit a field to fixed options](https://code.claude.com/docs/en/plugins/manifest-reference#limit-a-field-to-fixed-options)（快照 L465）
- [Where values are stored](https://code.claude.com/docs/en/plugins/manifest-reference#where-values-are-stored)（快照 L489）
- [Reference a saved value](https://code.claude.com/docs/en/plugins/manifest-reference#reference-a-saved-value)（快照 L493）
- [Fields that run through a shell](https://code.claude.com/docs/en/plugins/manifest-reference#fields-that-run-through-a-shell)（快照 L500）
- [Channels](https://code.claude.com/docs/en/plugins/manifest-reference#channels)（快照 L512）
- [Environment variables](https://code.claude.com/docs/en/plugins/manifest-reference#environment-variables)（快照 L552）
- [Where each variable resolves](https://code.claude.com/docs/en/plugins/manifest-reference#where-each-variable-resolves)（快照 L566）
- [Quoting and path separators](https://code.claude.com/docs/en/plugins/manifest-reference#quoting-and-path-separators)（快照 L581）
- [Standard layout](https://code.claude.com/docs/en/plugins/manifest-reference#standard-layout)（快照 L611）
- [Marketplace entries and the manifest](https://code.claude.com/docs/en/plugins/manifest-reference#marketplace-entries-and-the-manifest)（快照 L667）
- [How entry fields combine with plugin.json](https://code.claude.com/docs/en/plugins/manifest-reference#how-entry-fields-combine-with-pluginjson)（快照 L673）
- [Metadata precedence](https://code.claude.com/docs/en/plugins/manifest-reference#metadata-precedence)（快照 L683）
- [Next steps](https://code.claude.com/docs/en/plugins/manifest-reference#next-steps)（快照 L693）

### plugins/marketplace-reference

[官方页面](https://code.claude.com/docs/en/plugins/marketplace-reference.md) · SHA-256 `ad61be88190946aaa69d5629d217fb9ba1001aaee94f2b86435b280dc9d5f4a3`

- [Marketplace reference](https://code.claude.com/docs/en/plugins/marketplace-reference#marketplace-reference)（快照 L5）
- [Marketplace file](https://code.claude.com/docs/en/plugins/marketplace-reference#marketplace-file)（快照 L29）
- [Reserved names](https://code.claude.com/docs/en/plugins/marketplace-reference#reserved-names)（快照 L39）
- [Top-level fields](https://code.claude.com/docs/en/plugins/marketplace-reference#top-level-fields)（快照 L58）
- [Plugin entries](https://code.claude.com/docs/en/plugins/marketplace-reference#plugin-entries)（快照 L76）
- [How an entry combines with plugin.json](https://code.claude.com/docs/en/plugins/marketplace-reference#how-an-entry-combines-with-pluginjson)（快照 L101）
- [Hooks in an entry](https://code.claude.com/docs/en/plugins/marketplace-reference#hooks-in-an-entry)（快照 L108）
- [Display fields](https://code.claude.com/docs/en/plugins/marketplace-reference#display-fields)（快照 L112）
- [Strict mode](https://code.claude.com/docs/en/plugins/marketplace-reference#strict-mode)（快照 L121）
- [Plugin sources](https://code.claude.com/docs/en/plugins/marketplace-reference#plugin-sources)（快照 L132）
- [Relative path plugin source](https://code.claude.com/docs/en/plugins/marketplace-reference#relative-path-plugin-source)（快照 L159）
- [Git submodules in the marketplace repository](https://code.claude.com/docs/en/plugins/marketplace-reference#git-submodules-in-the-marketplace-repository)（快照 L175）
- [Bare names under pluginRoot](https://code.claude.com/docs/en/plugins/marketplace-reference#bare-names-under-pluginroot)（快照 L205）
- [github plugin source](https://code.claude.com/docs/en/plugins/marketplace-reference#github-plugin-source)（快照 L215）
- [url plugin source](https://code.claude.com/docs/en/plugins/marketplace-reference#url-plugin-source)（快照 L231）
- [git-subdir plugin source](https://code.claude.com/docs/en/plugins/marketplace-reference#git-subdir-plugin-source)（快照 L246）
- [npm plugin source](https://code.claude.com/docs/en/plugins/marketplace-reference#npm-plugin-source)（快照 L261）
- [archive plugin source](https://code.claude.com/docs/en/plugins/marketplace-reference#archive-plugin-source)（快照 L291）
- [command plugin source](https://code.claude.com/docs/en/plugins/marketplace-reference#command-plugin-source)（快照 L310）
- [What the command must do](https://code.claude.com/docs/en/plugins/marketplace-reference#what-the-command-must-do)（快照 L333）
- [Output that fails the install or update](https://code.claude.com/docs/en/plugins/marketplace-reference#output-that-fails-the-install-or-update)（快照 L341）
- [Copy mode and link mode](https://code.claude.com/docs/en/plugins/marketplace-reference#copy-mode-and-link-mode)（快照 L350）
- [Marketplace sources](https://code.claude.com/docs/en/plugins/marketplace-reference#marketplace-sources)（快照 L366）
- [Fields by type](https://code.claude.com/docs/en/plugins/marketplace-reference#fields-by-type)（快照 L397）
- [Source values valid only in policy lists](https://code.claude.com/docs/en/plugins/marketplace-reference#source-values-valid-only-in-policy-lists)（快照 L417）
- [Source objects in settings](https://code.claude.com/docs/en/plugins/marketplace-reference#source-objects-in-settings)（快照 L427）
- [Validation messages](https://code.claude.com/docs/en/plugins/marketplace-reference#validation-messages)（快照 L456）
- [Invalid input on a source](https://code.claude.com/docs/en/plugins/marketplace-reference#invalid-input-on-a-source)（快照 L506）
- [Failures that validation doesn't catch](https://code.claude.com/docs/en/plugins/marketplace-reference#failures-that-validation-doesnt-catch)（快照 L516）
- [Next steps](https://code.claude.com/docs/en/plugins/marketplace-reference#next-steps)（快照 L522）

### plugins/mods/reference

[官方页面](https://code.claude.com/docs/en/plugins/mods/reference.md) · SHA-256 `c71ef5bafef19a9cdcd61408a1c9459555927937769e5b2c38ef0674438587f6`

- [Mods reference](https://code.claude.com/docs/en/plugins/mods/reference#mods-reference)（快照 L5）
- [Files](https://code.claude.com/docs/en/plugins/mods/reference#files)（快照 L15）
- [The hook function](https://code.claude.com/docs/en/plugins/mods/reference#the-hook-function)（快照 L29）
- [Events](https://code.claude.com/docs/en/plugins/mods/reference#events)（快照 L46）
- [Tools](https://code.claude.com/docs/en/plugins/mods/reference#tools)（快照 L52）
- [Agent and organization fields on tool.check](https://code.claude.com/docs/en/plugins/mods/reference#agent-and-organization-fields-on-toolcheck)（快照 L62）
- [The e.isReadOnly field on tool.check](https://code.claude.com/docs/en/plugins/mods/reference#the-eisreadonly-field-on-toolcheck)（快照 L71）
- [Prompts and what Claude reads](https://code.claude.com/docs/en/plugins/mods/reference#prompts-and-what-claude-reads)（快照 L77）
- [Source and frontmatter fields on skill.prompt](https://code.claude.com/docs/en/plugins/mods/reference#source-and-frontmatter-fields-on-skillprompt)（快照 L95）
- [Commands and configuration](https://code.claude.com/docs/en/plugins/mods/reference#commands-and-configuration)（快照 L111）
- [e.layers and e.source on settings.read](https://code.claude.com/docs/en/plugins/mods/reference#elayers-and-esource-on-settingsread)（快照 L121）
- [Turns](https://code.claude.com/docs/en/plugins/mods/reference#turns)（快照 L126）
- [Session](https://code.claude.com/docs/en/plugins/mods/reference#session)（快照 L136）
- [Subagents](https://code.claude.com/docs/en/plugins/mods/reference#subagents)（快照 L150）
- [Interface](https://code.claude.com/docs/en/plugins/mods/reference#interface)（快照 L167）
- [Other mods](https://code.claude.com/docs/en/plugins/mods/reference#other-mods)（快照 L181）
- [Telemetry](https://code.claude.com/docs/en/plugins/mods/reference#telemetry)（快照 L192）
- [Settings hook events](https://code.claude.com/docs/en/plugins/mods/reference#settings-hook-events)（快照 L200）
- [Mods API calls](https://code.claude.com/docs/en/plugins/mods/reference#mods-api-calls)（快照 L204）
- [Mods API methods](https://code.claude.com/docs/en/plugins/mods/reference#mods-api-methods)（快照 L208）
- [Render sites](https://code.claude.com/docs/en/plugins/mods/reference#render-sites)（快照 L236）
- [Elements](https://code.claude.com/docs/en/plugins/mods/reference#elements)（快照 L268）
- [Box border styles](https://code.claude.com/docs/en/plugins/mods/reference#box-border-styles)（快照 L318）
- [Box spacing steps](https://code.claude.com/docs/en/plugins/mods/reference#box-spacing-steps)（快照 L337）
- [Text typography props](https://code.claude.com/docs/en/plugins/mods/reference#text-typography-props)（快照 L353）
- [Replace bold with weight](https://code.claude.com/docs/en/plugins/mods/reference#replace-bold-with-weight)（快照 L366）
- [Limits](https://code.claude.com/docs/en/plugins/mods/reference#limits)（快照 L372）
- [Settings and environment variables](https://code.claude.com/docs/en/plugins/mods/reference#settings-and-environment-variables)（快照 L409）
- [Commands](https://code.claude.com/docs/en/plugins/mods/reference#commands)（快照 L429）

### plugins/mods/api

[官方页面](https://code.claude.com/docs/en/plugins/mods/api.md) · SHA-256 `b64550f6fce51563796e5a54fa1e5eb2c66734fb59669f6e1736daa3e001a545`

- [Use the mods API](https://code.claude.com/docs/en/plugins/mods/api#use-the-mods-api)（快照 L5）
- [Add a command or a tool](https://code.claude.com/docs/en/plugins/mods/api#add-a-command-or-a-tool)（快照 L13）
- [Add a command](https://code.claude.com/docs/en/plugins/mods/api#add-a-command)（快照 L17）
- [Add a tool](https://code.claude.com/docs/en/plugins/mods/api#add-a-tool)（快照 L41）
- [Call a model](https://code.claude.com/docs/en/plugins/mods/api#call-a-model)（快照 L72）
- [Send one prompt](https://code.claude.com/docs/en/plugins/mods/api#send-one-prompt)（快照 L90）
- [Use prompt caching](https://code.claude.com/docs/en/plugins/mods/api#use-prompt-caching)（快照 L119）
- [Choose between prompt and system](https://code.claude.com/docs/en/plugins/mods/api#choose-between-prompt-and-system)（快照 L151）
- [Check for cache hits](https://code.claude.com/docs/en/plugins/mods/api#check-for-cache-hits)（快照 L161）
- [What a model.complete hook receives](https://code.claude.com/docs/en/plugins/mods/api#what-a-modelcomplete-hook-receives)（快照 L174）
- [Run work in the background](https://code.claude.com/docs/en/plugins/mods/api#run-work-in-the-background)（快照 L184）
- [Show something without starting a turn](https://code.claude.com/docs/en/plugins/mods/api#show-something-without-starting-a-turn)（快照 L205）
- [Start a turn from a background job](https://code.claude.com/docs/en/plugins/mods/api#start-a-turn-from-a-background-job)（快照 L253）
- [Stop background work](https://code.claude.com/docs/en/plugins/mods/api#stop-background-work)（快照 L257）
- [Calls and background work after the user interrupts a turn](https://code.claude.com/docs/en/plugins/mods/api#calls-and-background-work-after-the-user-interrupts-a-turn)（快照 L261）
- [Retry a refused or dropped call](https://code.claude.com/docs/en/plugins/mods/api#retry-a-refused-or-dropped-call)（快照 L267）
- [What refused calls return](https://code.claude.com/docs/en/plugins/mods/api#what-refused-calls-return)（快照 L314）
- [Work your mod started before the interruption](https://code.claude.com/docs/en/plugins/mods/api#work-your-mod-started-before-the-interruption)（快照 L329）
- [Calls refused in claude -p runs and Agent SDK sessions](https://code.claude.com/docs/en/plugins/mods/api#calls-refused-in-claude--p-runs-and-agent-sdk-sessions)（快照 L345）
- [A claude -p run with your mod never exits](https://code.claude.com/docs/en/plugins/mods/api#a-claude--p-run-with-your-mod-never-exits)（快照 L356）
- [Send and receive messages between sessions](https://code.claude.com/docs/en/plugins/mods/api#send-and-receive-messages-between-sessions)（快照 L370）
- [Reach files, processes, and the network](https://code.claude.com/docs/en/plugins/mods/api#reach-files-processes-and-the-network)（快照 L408）
- [Read all settings, one source, or one key](https://code.claude.com/docs/en/plugins/mods/api#read-all-settings-one-source-or-one-key)（快照 L437）
- [Next steps](https://code.claude.com/docs/en/plugins/mods/api#next-steps)（快照 L458）

### plugins/mods/events

[官方页面](https://code.claude.com/docs/en/plugins/mods/events.md) · SHA-256 `389cb2bae3d78cea39b4f2c5ee8f9d0596c0bc6b1f35622c4f27b875b2fd94bb`

- [React to events with a mod](https://code.claude.com/docs/en/plugins/mods/events#react-to-events-with-a-mod)（快照 L5）
- [How a hook handles an event](https://code.claude.com/docs/en/plugins/mods/events#how-a-hook-handles-an-event)（快照 L13）
- [Observe an event](https://code.claude.com/docs/en/plugins/mods/events#observe-an-event)（快照 L17）
- [Rewrite an event](https://code.claude.com/docs/en/plugins/mods/events#rewrite-an-event)（快照 L47）
- [Answer an event](https://code.claude.com/docs/en/plugins/mods/events#answer-an-event)（快照 L60）
- [Filter which events a hook handles](https://code.claude.com/docs/en/plugins/mods/events#filter-which-events-a-hook-handles)（快照 L73）
- [Hook what Claude is doing](https://code.claude.com/docs/en/plugins/mods/events#hook-what-claude-is-doing)（快照 L94）
- [Guard or change a tool call](https://code.claude.com/docs/en/plugins/mods/events#guard-or-change-a-tool-call)（快照 L98）
- [Hold a tool call until the user decides](https://code.claude.com/docs/en/plugins/mods/events#hold-a-tool-call-until-the-user-decides)（快照 L145）
- [Approve or refuse a tool call before the user is asked](https://code.claude.com/docs/en/plugins/mods/events#approve-or-refuse-a-tool-call-before-the-user-is-asked)（快照 L186）
- [Check whether a tool call is read-only](https://code.claude.com/docs/en/plugins/mods/events#check-whether-a-tool-call-is-read-only)（快照 L222）
- [Filter a tool.check hook by whether the call is read-only](https://code.claude.com/docs/en/plugins/mods/events#filter-a-toolcheck-hook-by-whether-the-call-is-read-only)（快照 L244）
- [Rewrite or add to a prompt](https://code.claude.com/docs/en/plugins/mods/events#rewrite-or-add-to-a-prompt)（快照 L251）
- [Follow a turn](https://code.claude.com/docs/en/plugins/mods/events#follow-a-turn)（快照 L284）
- [Send a request to a different model](https://code.claude.com/docs/en/plugins/mods/events#send-a-request-to-a-different-model)（快照 L316）
- [Change or refuse a settings read](https://code.claude.com/docs/en/plugins/mods/events#change-or-refuse-a-settings-read)（快照 L322）
- [What a settings.read hook receives](https://code.claude.com/docs/en/plugins/mods/events#what-a-settingsread-hook-receives)（快照 L334）
- [Tell Claude Code's own read from a mod's read](https://code.claude.com/docs/en/plugins/mods/events#tell-claude-codes-own-read-from-a-mods-read)（快照 L343）
- [What a settings.read hook can return](https://code.claude.com/docs/en/plugins/mods/events#what-a-settingsread-hook-can-return)（快照 L350）
- [What next(e) gives a settings.read hook](https://code.claude.com/docs/en/plugins/mods/events#what-nexte-gives-a-settingsread-hook)（快照 L361）
- [Change one setting from a settings.read hook](https://code.claude.com/docs/en/plugins/mods/events#change-one-setting-from-a-settingsread-hook)（快照 L368）
- [Handle the settings hook events](https://code.claude.com/docs/en/plugins/mods/events#handle-the-settings-hook-events)（快照 L387）
- [Run alongside other mods](https://code.claude.com/docs/en/plugins/mods/events#run-alongside-other-mods)（快照 L404）
- [The order mods run in](https://code.claude.com/docs/en/plugins/mods/events#the-order-mods-run-in)（快照 L408）
- [Where settings hooks run in the order](https://code.claude.com/docs/en/plugins/mods/events#where-settings-hooks-run-in-the-order)（快照 L421）
- [Handle a hook that fails](https://code.claude.com/docs/en/plugins/mods/events#handle-a-hook-that-fails)（快照 L430）
- [Next steps](https://code.claude.com/docs/en/plugins/mods/events#next-steps)（快照 L467）

### plugins/mods/interface

[官方页面](https://code.claude.com/docs/en/plugins/mods/interface.md) · SHA-256 `1deecedffc218c3507f30f63d73f931a65403990d16811a7e4c8b74d0e26a423`

- [Draw in the interface with a mod](https://code.claude.com/docs/en/plugins/mods/interface#draw-in-the-interface-with-a-mod)（快照 L5）
- [Build a pane with tabs](https://code.claude.com/docs/en/plugins/mods/interface#build-a-pane-with-tabs)（快照 L23）
- [Pick where to draw](https://code.claude.com/docs/en/plugins/mods/interface#pick-where-to-draw)（快照 L178）
- [Change what Claude Code already draws](https://code.claude.com/docs/en/plugins/mods/interface#change-what-claude-code-already-draws)（快照 L200）
- [Open a pane at the right time](https://code.claude.com/docs/en/plugins/mods/interface#open-a-pane-at-the-right-time)（快照 L284）
- [Hold toasts behind a dialog](https://code.claude.com/docs/en/plugins/mods/interface#hold-toasts-behind-a-dialog)（快照 L322）
- [When a pane waits for a wider terminal](https://code.claude.com/docs/en/plugins/mods/interface#when-a-pane-waits-for-a-wider-terminal)（快照 L328）
- [Draw in the VS Code extension](https://code.claude.com/docs/en/plugins/mods/interface#draw-in-the-vs-code-extension)（快照 L337）
- [Build a tree from elements](https://code.claude.com/docs/en/plugins/mods/interface#build-a-tree-from-elements)（快照 L352）
- [Link in the Desktop app and VS Code](https://code.claude.com/docs/en/plugins/mods/interface#link-in-the-desktop-app-and-vs-code)（快照 L447）
- [When a Client fails](https://code.claude.com/docs/en/plugins/mods/interface#when-a-client-fails)（快照 L457）
- [Draw a grid of colored cells](https://code.claude.com/docs/en/plugins/mods/interface#draw-a-grid-of-colored-cells)（快照 L463）
- [Respond to presses and typing](https://code.claude.com/docs/en/plugins/mods/interface#respond-to-presses-and-typing)（快照 L507）
- [Which controls need a key](https://code.claude.com/docs/en/plugins/mods/interface#which-controls-need-a-key)（快照 L515）
- [Keyboard focus and hotkeys](https://code.claude.com/docs/en/plugins/mods/interface#keyboard-focus-and-hotkeys)（快照 L526）
- [How a pane gets keyboard focus](https://code.claude.com/docs/en/plugins/mods/interface#how-a-pane-gets-keyboard-focus)（快照 L532）
- [What each key does](https://code.claude.com/docs/en/plugins/mods/interface#what-each-key-does)（快照 L542）
- [Set a hotkey and the first focus](https://code.claude.com/docs/en/plugins/mods/interface#set-a-hotkey-and-the-first-focus)（快照 L560）
- [When the user collapses the band](https://code.claude.com/docs/en/plugins/mods/interface#when-the-user-collapses-the-band)（快照 L574）
- [Take typed input and draw a row for each item](https://code.claude.com/docs/en/plugins/mods/interface#take-typed-input-and-draw-a-row-for-each-item)（快照 L591）
- [Redraw a site](https://code.claude.com/docs/en/plugins/mods/interface#redraw-a-site)（快照 L688）
- [When Claude Code redraws without being asked](https://code.claude.com/docs/en/plugins/mods/interface#when-claude-code-redraws-without-being-asked)（快照 L692）
- [Redraw when your data changes](https://code.claude.com/docs/en/plugins/mods/interface#redraw-when-your-data-changes)（快照 L696）
- [Redraw on a timer](https://code.claude.com/docs/en/plugins/mods/interface#redraw-on-a-timer)（快照 L729）
- [How often a site can redraw](https://code.claude.com/docs/en/plugins/mods/interface#how-often-a-site-can-redraw)（快照 L743）
- [Keep state](https://code.claude.com/docs/en/plugins/mods/interface#keep-state)（快照 L749）
- [Keep a value in $.state](https://code.claude.com/docs/en/plugins/mods/interface#keep-a-value-in-state)（快照 L761）
- [Declare the values](https://code.claude.com/docs/en/plugins/mods/interface#declare-the-values)（快照 L767）
- [Point the manifest at the declaration](https://code.claude.com/docs/en/plugins/mods/interface#point-the-manifest-at-the-declaration)（快照 L782）
- [Define, read, and write a value](https://code.claude.com/docs/en/plugins/mods/interface#define-read-and-write-a-value)（快照 L796）
- [Change hello-tabs to use $.state](https://code.claude.com/docs/en/plugins/mods/interface#change-hello-tabs-to-use-state)（快照 L822）
- [Load a saved value again after /clear](https://code.claude.com/docs/en/plugins/mods/interface#load-a-saved-value-again-after-clear)（快照 L833）
- [Save from more than one session](https://code.claude.com/docs/en/plugins/mods/interface#save-from-more-than-one-session)（快照 L865）
- [Next steps](https://code.claude.com/docs/en/plugins/mods/interface#next-steps)（快照 L888）

### channels-reference

[官方页面](https://code.claude.com/docs/en/channels-reference.md) · SHA-256 `adf652f0f8a65c1895b02259add675e7e9ea461501815c49ebd0655daa65eccc`

- [Channels reference](https://code.claude.com/docs/en/channels-reference#channels-reference)（快照 L5）
- [Overview](https://code.claude.com/docs/en/channels-reference#overview)（快照 L30）
- [What you need](https://code.claude.com/docs/en/channels-reference#what-you-need)（快照 L39）
- [Example: build a webhook receiver](https://code.claude.com/docs/en/channels-reference#example-build-a-webhook-receiver)（快照 L53）
- [Test during the research preview](https://code.claude.com/docs/en/channels-reference#test-during-the-research-preview)（快照 L172）
- [Server options](https://code.claude.com/docs/en/channels-reference#server-options)（快照 L192）
- [Notification format](https://code.claude.com/docs/en/channels-reference#notification-format)（快照 L221）
- [Expose a reply tool](https://code.claude.com/docs/en/channels-reference#expose-a-reply-tool)（快照 L256）
- [Gate inbound messages](https://code.claude.com/docs/en/channels-reference#gate-inbound-messages)（快照 L416）
- [Relay permission prompts](https://code.claude.com/docs/en/channels-reference#relay-permission-prompts)（快照 L436）
- [How relay works](https://code.claude.com/docs/en/channels-reference#how-relay-works)（快照 L444）
- [Permission request fields](https://code.claude.com/docs/en/channels-reference#permission-request-fields)（快照 L457）
- [Add relay to a chat bridge](https://code.claude.com/docs/en/channels-reference#add-relay-to-a-chat-bridge)（快照 L488）
- [Full example](https://code.claude.com/docs/en/channels-reference#full-example)（快照 L591）
- [Package as a plugin](https://code.claude.com/docs/en/channels-reference#package-as-a-plugin)（快照 L770）
- [See also](https://code.claude.com/docs/en/channels-reference#see-also)（快照 L778）

### deep-links

[官方页面](https://code.claude.com/docs/en/deep-links.md) · SHA-256 `9a2ba767a17696ddcfe7f1cc0b6d3f8da82882922555fd605045b6e18eeb3f8f`

- [Launch sessions from links](https://code.claude.com/docs/en/deep-links#launch-sessions-from-links)（快照 L5）
- [How deep links work](https://code.claude.com/docs/en/deep-links#how-deep-links-work)（快照 L22）
- [What a launched session shows](https://code.claude.com/docs/en/deep-links#what-a-launched-session-shows)（快照 L35）
- [Build a link](https://code.claude.com/docs/en/deep-links#build-a-link)（快照 L41）
- [Choose between cwd and repo](https://code.claude.com/docs/en/deep-links#choose-between-cwd-and-repo)（快照 L76）
- [Examples](https://code.claude.com/docs/en/deep-links#examples)（快照 L87）
- [Embed a link in a runbook](https://code.claude.com/docs/en/deep-links#embed-a-link-in-a-runbook)（快照 L91）
- [Open a link from the shell](https://code.claude.com/docs/en/deep-links#open-a-link-from-the-shell)（快照 L109）
- [Registration and supported platforms](https://code.claude.com/docs/en/deep-links#registration-and-supported-platforms)（快照 L149）
- [Open a VS Code tab instead of a terminal](https://code.claude.com/docs/en/deep-links#open-a-vs-code-tab-instead-of-a-terminal)（快照 L168）
- [Open a Claude Desktop session on an SSH connection](https://code.claude.com/docs/en/deep-links#open-a-claude-desktop-session-on-an-ssh-connection)（快照 L172）
- [Troubleshooting](https://code.claude.com/docs/en/deep-links#troubleshooting)（快照 L176）
- [Clicking the link does nothing](https://code.claude.com/docs/en/deep-links#clicking-the-link-does-nothing)（快照 L178）
- [xdg-open is not found on Linux](https://code.claude.com/docs/en/deep-links#xdg-open-is-not-found-on-linux)（快照 L182）
- [The link renders as plain text instead of being clickable](https://code.claude.com/docs/en/deep-links#the-link-renders-as-plain-text-instead-of-being-clickable)（快照 L186）
- [The session opens in my home directory instead of the repo](https://code.claude.com/docs/en/deep-links#the-session-opens-in-my-home-directory-instead-of-the-repo)（快照 L190）
- [The link opens the wrong terminal](https://code.claude.com/docs/en/deep-links#the-link-opens-the-wrong-terminal)（快照 L194）
- [Learn more](https://code.claude.com/docs/en/deep-links#learn-more)（快照 L198）

### statusline

[官方页面](https://code.claude.com/docs/en/statusline.md) · SHA-256 `6da886d1d49d40461586165d5f246cd8a049123b194caa1ebc755d8b33038cff`

- [Customize your status line](https://code.claude.com/docs/en/statusline#customize-your-status-line)（快照 L5）
- [Set up a status line](https://code.claude.com/docs/en/statusline#set-up-a-status-line)（快照 L26）
- [Use the /statusline command](https://code.claude.com/docs/en/statusline#use-the-statusline-command)（快照 L30）
- [Manually configure a status line](https://code.claude.com/docs/en/statusline#manually-configure-a-status-line)（快照 L40）
- [Disable the status line](https://code.claude.com/docs/en/statusline#disable-the-status-line)（快照 L71）
- [Build a status line step by step](https://code.claude.com/docs/en/statusline#build-a-status-line-step-by-step)（快照 L75）
- [How status lines work](https://code.claude.com/docs/en/statusline#how-status-lines-work)（快照 L131）
- [When the status line updates](https://code.claude.com/docs/en/statusline#when-the-status-line-updates)（快照 L139）
- [What your script can output](https://code.claude.com/docs/en/statusline#what-your-script-can-output)（快照 L156）
- [Size output to the terminal](https://code.claude.com/docs/en/statusline#size-output-to-the-terminal)（快照 L164）
- [Available data](https://code.claude.com/docs/en/statusline#available-data)（快照 L168）
- [Context window fields](https://code.claude.com/docs/en/statusline#context-window-fields)（快照 L354）
- [Spend limit fields](https://code.claude.com/docs/en/statusline#spend-limit-fields)（快照 L376）
- [Prompt cache fields](https://code.claude.com/docs/en/statusline#prompt-cache-fields)（快照 L385）
- [Last miss cause](https://code.claude.com/docs/en/statusline#last-miss-cause)（快照 L412）
- [Examples](https://code.claude.com/docs/en/statusline#examples)（快照 L421）
- [Context window usage](https://code.claude.com/docs/en/statusline#context-window-usage)（快照 L431）
- [Git status with colors](https://code.claude.com/docs/en/statusline#git-status-with-colors)（快照 L494）
- [Cost and duration tracking](https://code.claude.com/docs/en/statusline#cost-and-duration-tracking)（快照 L584）
- [Display multiple lines](https://code.claude.com/docs/en/statusline#display-multiple-lines)（快照 L641）
- [Clickable links](https://code.claude.com/docs/en/statusline#clickable-links)（快照 L744）
- [Rate limit usage](https://code.claude.com/docs/en/statusline#rate-limit-usage)（快照 L820）
- [Cache expensive operations](https://code.claude.com/docs/en/statusline#cache-expensive-operations)（快照 L905）
- [Windows configuration](https://code.claude.com/docs/en/statusline#windows-configuration)（快照 L1037）
- [Subagent status lines](https://code.claude.com/docs/en/statusline#subagent-status-lines)（快照 L1088）
- [Task fields](https://code.claude.com/docs/en/statusline#task-fields)（快照 L1107）
- [Tips](https://code.claude.com/docs/en/statusline#tips)（快照 L1128）
- [Troubleshooting](https://code.claude.com/docs/en/statusline#troubleshooting)（快照 L1136）
- [Status line not appearing](https://code.claude.com/docs/en/statusline#status-line-not-appearing)（快照 L1140）
- [Status line shows -- or empty values](https://code.claude.com/docs/en/statusline#status-line-shows----or-empty-values)（快照 L1153）
- [Context percentage shows unexpected values](https://code.claude.com/docs/en/statusline#context-percentage-shows-unexpected-values)（快照 L1157）
- [OSC 8 links not clickable](https://code.claude.com/docs/en/statusline#osc-8-links-not-clickable)（快照 L1161）
- [Display glitches with escape sequences](https://code.claude.com/docs/en/statusline#display-glitches-with-escape-sequences)（快照 L1185）
- [Workspace trust required](https://code.claude.com/docs/en/statusline#workspace-trust-required)（快照 L1191）
- [Script errors or hangs](https://code.claude.com/docs/en/statusline#script-errors-or-hangs)（快照 L1197）
- [Notifications share the status line row](https://code.claude.com/docs/en/statusline#notifications-share-the-status-line-row)（快照 L1206）

### self-hosted-environments-reference

[官方页面](https://code.claude.com/docs/en/self-hosted-environments-reference.md) · SHA-256 `094a12dd1585674b4bad7f70f2351951a35e9b7115b8c2c84e9791fa2e43e8ca`

- [Self-hosted environments reference](https://code.claude.com/docs/en/self-hosted-environments-reference#self-hosted-environments-reference)（快照 L5）
- [Runner CLI flags](https://code.claude.com/docs/en/self-hosted-environments-reference#runner-cli-flags)（快照 L17）
- [Session startup timeout](https://code.claude.com/docs/en/self-hosted-environments-reference#session-startup-timeout)（快照 L66）
- [Auto mode rule lists](https://code.claude.com/docs/en/self-hosted-environments-reference#auto-mode-rule-lists)（快照 L72）
- [Orchestrator CLI flags](https://code.claude.com/docs/en/self-hosted-environments-reference#orchestrator-cli-flags)（快照 L88）
- [SCM connector flags](https://code.claude.com/docs/en/self-hosted-environments-reference#scm-connector-flags)（快照 L101）
- [Environment-variable-only settings](https://code.claude.com/docs/en/self-hosted-environments-reference#environment-variable-only-settings)（快照 L117）
- [Telemetry](https://code.claude.com/docs/en/self-hosted-environments-reference#telemetry)（快照 L134）
- [Health endpoint](https://code.claude.com/docs/en/self-hosted-environments-reference#health-endpoint)（快照 L142）
- [Prometheus metrics](https://code.claude.com/docs/en/self-hosted-environments-reference#prometheus-metrics)（快照 L162）
- [Sample alert rules](https://code.claude.com/docs/en/self-hosted-environments-reference#sample-alert-rules)（快照 L243）
- [Alert on lost runners and waiting sessions](https://code.claude.com/docs/en/self-hosted-environments-reference#alert-on-lost-runners-and-waiting-sessions)（快照 L318）
- [Alert when a fixed fleet loses runners](https://code.claude.com/docs/en/self-hosted-environments-reference#alert-when-a-fixed-fleet-loses-runners)（快照 L325）
- [Alert when sessions wait for on-demand runners](https://code.claude.com/docs/en/self-hosted-environments-reference#alert-when-sessions-wait-for-on-demand-runners)（快照 L347）
- [Alert when the orchestrator is down](https://code.claude.com/docs/en/self-hosted-environments-reference#alert-when-the-orchestrator-is-down)（快照 L381）
- [Pass through session-child metrics](https://code.claude.com/docs/en/self-hosted-environments-reference#pass-through-session-child-metrics)（快照 L402）
- [Join a session's metrics to the runner's](https://code.claude.com/docs/en/self-hosted-environments-reference#join-a-sessions-metrics-to-the-runners)（快照 L408）
- [Session lifecycle counter semantics](https://code.claude.com/docs/en/self-hosted-environments-reference#session-lifecycle-counter-semantics)（快照 L426）
- [What's next](https://code.claude.com/docs/en/self-hosted-environments-reference#whats-next)（快照 L455）

### workflows

[官方页面](https://code.claude.com/docs/en/workflows.md) · SHA-256 `b940968734f59d5e7f3b58c9513d1b90c69c9a429436eadf6b9d1d95873bf4c5`

- [Orchestrate subagents at scale with dynamic workflows](https://code.claude.com/docs/en/workflows#orchestrate-subagents-at-scale-with-dynamic-workflows)（快照 L5）
- [When to use a workflow](https://code.claude.com/docs/en/workflows#when-to-use-a-workflow)（快照 L17）
- [Run a bundled workflow](https://code.claude.com/docs/en/workflows#run-a-bundled-workflow)（快照 L34）
- [Bundled workflows](https://code.claude.com/docs/en/workflows#bundled-workflows)（快照 L70）
- [Watch the run](https://code.claude.com/docs/en/workflows#watch-the-run)（快照 L82）
- [Have Claude write a workflow](https://code.claude.com/docs/en/workflows#have-claude-write-a-workflow)（快照 L104）
- [Ask for a workflow in your prompt](https://code.claude.com/docs/en/workflows#ask-for-a-workflow-in-your-prompt)（快照 L113）
- [Dismiss or turn off the keyword](https://code.claude.com/docs/en/workflows#dismiss-or-turn-off-the-keyword)（快照 L125）
- [Where the keyword works](https://code.claude.com/docs/en/workflows#where-the-keyword-works)（快照 L129）
- [Let Claude decide with ultracode](https://code.claude.com/docs/en/workflows#let-claude-decide-with-ultracode)（快照 L138）
- [Approve the plan before it runs](https://code.claude.com/docs/en/workflows#approve-the-plan-before-it-runs)（快照 L160）
- [Save the workflow for reuse](https://code.claude.com/docs/en/workflows#save-the-workflow-for-reuse)（快照 L192）
- [Distribute a workflow in a plugin](https://code.claude.com/docs/en/workflows#distribute-a-workflow-in-a-plugin)（快照 L212）
- [Pass input to a saved workflow](https://code.claude.com/docs/en/workflows#pass-input-to-a-saved-workflow)（快照 L218）
- [Example workflow prompts](https://code.claude.com/docs/en/workflows#example-workflow-prompts)（快照 L230）
- [Audit many files for the same issue](https://code.claude.com/docs/en/workflows#audit-many-files-for-the-same-issue)（快照 L234）
- [Keep fixing until a check passes](https://code.claude.com/docs/en/workflows#keep-fixing-until-a-check-passes)（快照 L242）
- [Migrate many files in parallel](https://code.claude.com/docs/en/workflows#migrate-many-files-in-parallel)（快照 L250）
- [Review every changed file and write one summary](https://code.claude.com/docs/en/workflows#review-every-changed-file-and-write-one-summary)（快照 L258）
- [Research a topic across many sources](https://code.claude.com/docs/en/workflows#research-a-topic-across-many-sources)（快照 L266）
- [Find issues until the list stops growing](https://code.claude.com/docs/en/workflows#find-issues-until-the-list-stops-growing)（快照 L274）
- [What the saved script looks like](https://code.claude.com/docs/en/workflows#what-the-saved-script-looks-like)（快照 L282）
- [Edit a saved script](https://code.claude.com/docs/en/workflows#edit-a-saved-script)（快照 L313）
- [How a workflow runs](https://code.claude.com/docs/en/workflows#how-a-workflow-runs)（快照 L328）
- [Prompt caching in a fan-out](https://code.claude.com/docs/en/workflows#prompt-caching-in-a-fan-out)（快照 L338）
- [Behavior and limits](https://code.claude.com/docs/en/workflows#behavior-and-limits)（快照 L346）
- [Manage runs](https://code.claude.com/docs/en/workflows#manage-runs)（快照 L360）
- [Resume after a pause](https://code.claude.com/docs/en/workflows#resume-after-a-pause)（快照 L366）
- [Which agents run again](https://code.claude.com/docs/en/workflows#which-agents-run-again)（快照 L370）
- [Resume after you leave the session](https://code.claude.com/docs/en/workflows#resume-after-you-leave-the-session)（快照 L384）
- [When a run hits your usage limit](https://code.claude.com/docs/en/workflows#when-a-run-hits-your-usage-limit)（快照 L396）
- [When an agent stalls and restarts](https://code.claude.com/docs/en/workflows#when-an-agent-stalls-and-restarts)（快照 L409）
- [Cost](https://code.claude.com/docs/en/workflows#cost)（快照 L433）
- [Set a size guideline](https://code.claude.com/docs/en/workflows#set-a-size-guideline)（快照 L455）
- [Turn workflows off](https://code.claude.com/docs/en/workflows#turn-workflows-off)（快照 L474）
- [Related resources](https://code.claude.com/docs/en/workflows#related-resources)（快照 L495）

### sandboxing

[官方页面](https://code.claude.com/docs/en/sandboxing.md) · SHA-256 `5052f33f5c9ad369712da4a21e794f9e7b5fc87b9123deb9cb7e4919245e3bca`

- [Configure the sandboxed Bash tool](https://code.claude.com/docs/en/sandboxing#configure-the-sandboxed-bash-tool)（快照 L5）
- [What the sandbox restricts](https://code.claude.com/docs/en/sandboxing#what-the-sandbox-restricts)（快照 L23）
- [What runs outside the sandbox](https://code.claude.com/docs/en/sandboxing#what-runs-outside-the-sandbox)（快照 L38）
- [Get started](https://code.claude.com/docs/en/sandboxing#get-started)（快照 L54）
- [Confirm commands run inside the sandbox](https://code.claude.com/docs/en/sandboxing#confirm-commands-run-inside-the-sandbox)（快照 L103）
- [Set up Linux and WSL2](https://code.claude.com/docs/en/sandboxing#set-up-linux-and-wsl2)（快照 L114）
- [Add an AppArmor profile for bubblewrap](https://code.claude.com/docs/en/sandboxing#add-an-apparmor-profile-for-bubblewrap)（快照 L150）
- [Sandbox modes](https://code.claude.com/docs/en/sandboxing#sandbox-modes)（快照 L181）
- [Auto-allow mode](https://code.claude.com/docs/en/sandboxing#auto-allow-mode)（快照 L185）
- [Regular permissions mode](https://code.claude.com/docs/en/sandboxing#regular-permissions-mode)（快照 L215）
- [The unsandboxed retry escape hatch](https://code.claude.com/docs/en/sandboxing#the-unsandboxed-retry-escape-hatch)（快照 L219）
- [Turn off the retry with strict sandbox mode](https://code.claude.com/docs/en/sandboxing#turn-off-the-retry-with-strict-sandbox-mode)（快照 L239）
- [Temporary directories](https://code.claude.com/docs/en/sandboxing#temporary-directories)（快照 L254）
- [Configure sandboxing](https://code.claude.com/docs/en/sandboxing#configure-sandboxing)（快照 L260）
- [Run commands outside the sandbox with excludedCommands](https://code.claude.com/docs/en/sandboxing#run-commands-outside-the-sandbox-with-excludedcommands)（快照 L313）
- [Disable filesystem isolation](https://code.claude.com/docs/en/sandboxing#disable-filesystem-isolation)（快照 L349）
- [Which settings can disable it](https://code.claude.com/docs/en/sandboxing#which-settings-can-disable-it)（快照 L375）
- [What changes when filesystem isolation is off](https://code.claude.com/docs/en/sandboxing#what-changes-when-filesystem-isolation-is-off)（快照 L385）
- [Protect credentials](https://code.claude.com/docs/en/sandboxing#protect-credentials)（快照 L402）
- [Mask credentials](https://code.claude.com/docs/en/sandboxing#mask-credentials)（快照 L443）
- [Mask environment variables](https://code.claude.com/docs/en/sandboxing#mask-environment-variables)（快照 L453）
- [Re-sign AWS requests](https://code.claude.com/docs/en/sandboxing#re-sign-aws-requests)（快照 L486）
- [Mask credential files](https://code.claude.com/docs/en/sandboxing#mask-credential-files)（快照 L494）
- [How sandboxing works](https://code.claude.com/docs/en/sandboxing#how-sandboxing-works)（快照 L535）
- [Filesystem isolation](https://code.claude.com/docs/en/sandboxing#filesystem-isolation)（快照 L537）
- [Protected paths](https://code.claude.com/docs/en/sandboxing#protected-paths)（快照 L548）
- [When the sandbox deletes HEAD, objects, or refs](https://code.claude.com/docs/en/sandboxing#when-the-sandbox-deletes-head-objects-or-refs)（快照 L569）
- [Denied paths that pass through a symlink](https://code.claude.com/docs/en/sandboxing#denied-paths-that-pass-through-a-symlink)（快照 L575）
- [Network isolation](https://code.claude.com/docs/en/sandboxing#network-isolation)（快照 L581）
- [Hosts outside your allowed domains](https://code.claude.com/docs/en/sandboxing#hosts-outside-your-allowed-domains)（快照 L611）
- [Hostnames that resolve to local addresses](https://code.claude.com/docs/en/sandboxing#hostnames-that-resolve-to-local-addresses)（快照 L624）
- [Per-command allowed domains in auto mode](https://code.claude.com/docs/en/sandboxing#per-command-allowed-domains-in-auto-mode)（快照 L632）
- [IPv6 addresses in domain lists](https://code.claude.com/docs/en/sandboxing#ipv6-addresses-in-domain-lists)（快照 L644）
- [OS-level enforcement](https://code.claude.com/docs/en/sandboxing#os-level-enforcement)（快照 L655）
- [How sandboxing relates to permissions and permission modes](https://code.claude.com/docs/en/sandboxing#how-sandboxing-relates-to-permissions-and-permission-modes)（快照 L665）
- [Permission rules](https://code.claude.com/docs/en/sandboxing#permission-rules)（快照 L669）
- [Permission modes](https://code.claude.com/docs/en/sandboxing#permission-modes)（快照 L696）
- [Configure the sandbox for your organization](https://code.claude.com/docs/en/sandboxing#configure-the-sandbox-for-your-organization)（快照 L708）
- [Enforce sandboxing with managed settings](https://code.claude.com/docs/en/sandboxing#enforce-sandboxing-with-managed-settings)（快照 L712）
- [Keep developers from widening the policy](https://code.claude.com/docs/en/sandboxing#keep-developers-from-widening-the-policy)（快照 L745）
- [Repository settings under an admin-required sandbox](https://code.claude.com/docs/en/sandboxing#repository-settings-under-an-admin-required-sandbox)（快照 L762）
- [Locks that apply without an admin-required sandbox](https://code.claude.com/docs/en/sandboxing#locks-that-apply-without-an-admin-required-sandbox)（快照 L791）
- [Custom proxy configuration](https://code.claude.com/docs/en/sandboxing#custom-proxy-configuration)（快照 L803）
- [Troubleshooting](https://code.claude.com/docs/en/sandboxing#troubleshooting)（快照 L836）
- [Commands fail with a host-not-allowed error](https://code.claude.com/docs/en/sandboxing#commands-fail-with-a-host-not-allowed-error)（快照 L844）
- [jest hangs or fails](https://code.claude.com/docs/en/sandboxing#jest-hangs-or-fails)（快照 L848）
- [Go-based CLIs fail TLS verification on macOS](https://code.claude.com/docs/en/sandboxing#go-based-clis-fail-tls-verification-on-macos)（快照 L852）
- [open, osascript, or browser-based auth flows fail with error -600 on macOS](https://code.claude.com/docs/en/sandboxing#open-osascript-or-browser-based-auth-flows-fail-with-error--600-on-macos)（快照 L856）
- [docker commands fail](https://code.claude.com/docs/en/sandboxing#docker-commands-fail)（快照 L862）
- [Chromium or rootless Podman fails inside the sandbox on Linux](https://code.claude.com/docs/en/sandboxing#chromium-or-rootless-podman-fails-inside-the-sandbox-on-linux)（快照 L866）
- [pbcopy, xclip, or wl-copy doesn't update the clipboard](https://code.claude.com/docs/en/sandboxing#pbcopy-xclip-or-wl-copy-doesnt-update-the-clipboard)（快照 L888）
- [A git command fails with unable to unlink old](https://code.claude.com/docs/en/sandboxing#a-git-command-fails-with-unable-to-unlink-old)（快照 L896）
- [A folder named objects or refs disappears after a command](https://code.claude.com/docs/en/sandboxing#a-folder-named-objects-or-refs-disappears-after-a-command)（快照 L906）
- [Bubblewrap fails to start inside a container](https://code.claude.com/docs/en/sandboxing#bubblewrap-fails-to-start-inside-a-container)（快照 L912）
- [Ubuntu's AppArmor restriction stops bubblewrap](https://code.claude.com/docs/en/sandboxing#ubuntus-apparmor-restriction-stops-bubblewrap)（快照 L916）
- [Sandboxed commands fail with bwrap: setting up uid map: Permission denied](https://code.claude.com/docs/en/sandboxing#sandboxed-commands-fail-with-bwrap-setting-up-uid-map-permission-denied)（快照 L929）
- [0-byte read-only files appear at .claude settings paths, and "Yes, and don't ask again" doesn't save](https://code.claude.com/docs/en/sandboxing#0-byte-read-only-files-appear-at-claude-settings-paths-and-yes-and-dont-ask-again-doesnt-save)（快照 L938）
- [git over SSH fails with the sandbox on](https://code.claude.com/docs/en/sandboxing#git-over-ssh-fails-with-the-sandbox-on)（快照 L951）
- [A database client or other non-HTTP tool fails to reach an allowed host](https://code.claude.com/docs/en/sandboxing#a-database-client-or-other-non-http-tool-fails-to-reach-an-allowed-host)（快照 L981）
- [A command fails to reach a server on localhost](https://code.claude.com/docs/en/sandboxing#a-command-fails-to-reach-a-server-on-localhost)（快照 L1007）
- [An allowed hostname is refused with resolved to a loopback address](https://code.claude.com/docs/en/sandboxing#an-allowed-hostname-is-refused-with-resolved-to-a-loopback-address)（快照 L1028）
- [Commands are refused with Sandbox is required](https://code.claude.com/docs/en/sandboxing#commands-are-refused-with-sandbox-is-required)（快照 L1048）
- [/sandbox fails with Sandbox settings are overridden by a higher-priority configuration](https://code.claude.com/docs/en/sandboxing#sandbox-fails-with-sandbox-settings-are-overridden-by-a-higher-priority-configuration)（快照 L1063）
- [/sandbox prints Sandbox settings not changed](https://code.claude.com/docs/en/sandboxing#sandbox-prints-sandbox-settings-not-changed)（快照 L1072）
- [Limitations](https://code.claude.com/docs/en/sandboxing#limitations)（快照 L1094）
- [Security limitations](https://code.claude.com/docs/en/sandboxing#security-limitations)（快照 L1098）
- [Scope](https://code.claude.com/docs/en/sandboxing#scope)（快照 L1113）
- [See also](https://code.claude.com/docs/en/sandboxing#see-also)（快照 L1127）

### authentication

[官方页面](https://code.claude.com/docs/en/authentication.md) · SHA-256 `86c28d9f9a994974ca6ad7bd6050fd0d9bc7fc5e7172ac79af7ca98bc7b92278`

- [Authentication](https://code.claude.com/docs/en/authentication#authentication)（快照 L5）
- [Log in to Claude Code](https://code.claude.com/docs/en/authentication#log-in-to-claude-code)（快照 L11）
- [Login prompt still appears after an earlier sign-in](https://code.claude.com/docs/en/authentication#login-prompt-still-appears-after-an-earlier-sign-in)（快照 L38）
- [Log in with multiple accounts](https://code.claude.com/docs/en/authentication#log-in-with-multiple-accounts)（快照 L47）
- [Set up team authentication](https://code.claude.com/docs/en/authentication#set-up-team-authentication)（快照 L57）
- [Claude for Teams or Enterprise](https://code.claude.com/docs/en/authentication#claude-for-teams-or-enterprise)（快照 L68）
- [Claude Console authentication](https://code.claude.com/docs/en/authentication#claude-console-authentication)（快照 L87）
- [Sign in without an API key](https://code.claude.com/docs/en/authentication#sign-in-without-an-api-key)（快照 L118）
- [Stop offering the keyless sign-in on managed machines](https://code.claude.com/docs/en/authentication#stop-offering-the-keyless-sign-in-on-managed-machines)（快照 L144）
- [Cloud provider authentication](https://code.claude.com/docs/en/authentication#cloud-provider-authentication)（快照 L154）
- [Restrict login to your organization](https://code.claude.com/docs/en/authentication#restrict-login-to-your-organization)（快照 L170）
- [Restrict which API providers a machine may use](https://code.claude.com/docs/en/authentication#restrict-which-api-providers-a-machine-may-use)（快照 L196）
- [Credential management](https://code.claude.com/docs/en/authentication#credential-management)（快照 L214）
- [Renew an expiring login](https://code.claude.com/docs/en/authentication#renew-an-expiring-login)（快照 L232）
- [Authentication precedence](https://code.claude.com/docs/en/authentication#authentication-precedence)（快照 L246）
- [Anthropic profiles and federation credentials](https://code.claude.com/docs/en/authentication#anthropic-profiles-and-federation-credentials)（快照 L268）
- [Generate a long-lived token](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token)（快照 L293）

### network-config

[官方页面](https://code.claude.com/docs/en/network-config.md) · SHA-256 `f8772ba8eb25afded1255706e59abfee95ab4e3bf3ea456bbc564d32e3dc0921`

- [Enterprise network configuration](https://code.claude.com/docs/en/network-config#enterprise-network-configuration)（快照 L5）
- [Proxy configuration](https://code.claude.com/docs/en/network-config#proxy-configuration)（快照 L17）
- [Environment variables](https://code.claude.com/docs/en/network-config#environment-variables)（快照 L19）
- [Basic authentication](https://code.claude.com/docs/en/network-config#basic-authentication)（快照 L46）
- [CA certificate store](https://code.claude.com/docs/en/network-config#ca-certificate-store)（快照 L62）
- [Custom CA certificates](https://code.claude.com/docs/en/network-config#custom-ca-certificates)（快照 L84）
- [mTLS authentication](https://code.claude.com/docs/en/network-config#mtls-authentication)（快照 L99）
- [Verify your configuration](https://code.claude.com/docs/en/network-config#verify-your-configuration)（快照 L147）
- [Apply network settings to background agents](https://code.claude.com/docs/en/network-config#apply-network-settings-to-background-agents)（快照 L173）
- [Set network variables in settings, not the shell](https://code.claude.com/docs/en/network-config#set-network-variables-in-settings-not-the-shell)（快照 L177）
- [Configure a corporate launcher as a setting](https://code.claude.com/docs/en/network-config#configure-a-corporate-launcher-as-a-setting)（快照 L183）
- [Streaming idle watchdogs](https://code.claude.com/docs/en/network-config#streaming-idle-watchdogs)（快照 L193）
- [Network access requirements](https://code.claude.com/docs/en/network-config#network-access-requirements)（快照 L224）
- [Cloud provider and LLM gateway routing](https://code.claude.com/docs/en/network-config#cloud-provider-and-llm-gateway-routing)（快照 L254）
- [Organization IP allowlists and proxy egress](https://code.claude.com/docs/en/network-config#organization-ip-allowlists-and-proxy-egress)（快照 L260）
- [GitHub allow lists and firewalls](https://code.claude.com/docs/en/network-config#github-allow-lists-and-firewalls)（快照 L266）
- [Desktop and claude.ai](https://code.claude.com/docs/en/network-config#desktop-and-claudeai)（快照 L274）
- [Third-party hosts for artifact fonts and libraries](https://code.claude.com/docs/en/network-config#third-party-hosts-for-artifact-fonts-and-libraries)（快照 L280）
- [Additional resources](https://code.claude.com/docs/en/network-config#additional-resources)（快照 L286）

### managed-settings

[官方页面](https://code.claude.com/docs/en/managed-settings.md) · SHA-256 `a4c62e6cf3186beaa0101a9ba97bee3b9eaf90b46806377fd931f7663fabc5c3`

- [Deploy managed settings](https://code.claude.com/docs/en/managed-settings#deploy-managed-settings)（快照 L5）
- [Deploy a managed settings file](https://code.claude.com/docs/en/managed-settings#deploy-a-managed-settings-file)（快照 L13）
- [Choose a delivery mechanism](https://code.claude.com/docs/en/managed-settings#choose-a-delivery-mechanism)（快照 L48）
- [Where and when a policy applies](https://code.claude.com/docs/en/managed-settings#where-and-when-a-policy-applies)（快照 L76）
- [Where each mechanism stores the policy](https://code.claude.com/docs/en/managed-settings#where-each-mechanism-stores-the-policy)（快照 L96）
- [Split a file-based policy across teams](https://code.claude.com/docs/en/managed-settings#split-a-file-based-policy-across-teams)（快照 L108）
- [How Claude Code combines managed sources](https://code.claude.com/docs/en/managed-settings#how-claude-code-combines-managed-sources)（快照 L123）
- [When an admin document counts as present](https://code.claude.com/docs/en/managed-settings#when-an-admin-document-counts-as-present)（快照 L146）
- [Keys read from every admin source](https://code.claude.com/docs/en/managed-settings#keys-read-from-every-admin-source)（快照 L155）
- [Which managed source supplies login keys](https://code.claude.com/docs/en/managed-settings#which-managed-source-supplies-login-keys)（快照 L187）
- [Compose every managed source](https://code.claude.com/docs/en/managed-settings#compose-every-managed-source)（快照 L198）
- [Compute the policy with a helper program](https://code.claude.com/docs/en/managed-settings#compute-the-policy-with-a-helper-program)（快照 L220）
- [Let an embedding host add policy](https://code.claude.com/docs/en/managed-settings#let-an-embedding-host-add-policy)（快照 L228）
- [Keep Cowork folder access when only managed rules apply](https://code.claude.com/docs/en/managed-settings#keep-cowork-folder-access-when-only-managed-rules-apply)（快照 L251）
- [What a developer can change](https://code.claude.com/docs/en/managed-settings#what-a-developer-can-change)（快照 L270）
- [Check that a policy is in force](https://code.claude.com/docs/en/managed-settings#check-that-a-policy-is-in-force)（快照 L280）
- [Read the source in /status](https://code.claude.com/docs/en/managed-settings#read-the-source-in-status)（快照 L284）
- [Find entries Claude Code dropped](https://code.claude.com/docs/en/managed-settings#find-entries-claude-code-dropped)（快照 L307）
- [Keys that fail closed](https://code.claude.com/docs/en/managed-settings#keys-that-fail-closed)（快照 L336）
- [Invalid values inside sandbox](https://code.claude.com/docs/en/managed-settings#invalid-values-inside-sandbox)（快照 L386）
- [Keys only a managed source can set](https://code.claude.com/docs/en/managed-settings#keys-only-a-managed-source-can-set)（快照 L399）
- [Turn telemetry off for your organization](https://code.claude.com/docs/en/managed-settings#turn-telemetry-off-for-your-organization)（快照 L439）
- [See also](https://code.claude.com/docs/en/managed-settings#see-also)（快照 L459）

### managed-mcp

[官方页面](https://code.claude.com/docs/en/managed-mcp.md) · SHA-256 `7fa96a6bd2f495fea0596d5a0cb8d7a404558acee97b34f231a4ce639cc79859`

- [Control MCP server access for your organization](https://code.claude.com/docs/en/managed-mcp#control-mcp-server-access-for-your-organization)（快照 L5）
- [Choose a pattern](https://code.claude.com/docs/en/managed-mcp#choose-a-pattern)（快照 L26）
- [Exclusive control with managed-mcp.json](https://code.claude.com/docs/en/managed-mcp#exclusive-control-with-managed-mcpjson)（快照 L45）
- [Deploy managed-mcp.json](https://code.claude.com/docs/en/managed-mcp#deploy-managed-mcpjson)（快照 L56）
- [Authenticate with per-user credentials](https://code.claude.com/docs/en/managed-mcp#authenticate-with-per-user-credentials)（快照 L93）
- [Servers passed with --mcp-config or --strict-mcp-config](https://code.claude.com/docs/en/managed-mcp#servers-passed-with---mcp-config-or---strict-mcp-config)（快照 L101）
- [How allowlists and denylists apply to the managed set](https://code.claude.com/docs/en/managed-mcp#how-allowlists-and-denylists-apply-to-the-managed-set)（快照 L110）
- [Validate the configuration](https://code.claude.com/docs/en/managed-mcp#validate-the-configuration)（快照 L121）
- [Disable MCP entirely](https://code.claude.com/docs/en/managed-mcp#disable-mcp-entirely)（快照 L130）
- [Allow claude.ai connectors alongside the managed set](https://code.claude.com/docs/en/managed-mcp#allow-claudeai-connectors-alongside-the-managed-set)（快照 L142）
- [Allow Claude in Chrome alongside the managed set](https://code.claude.com/docs/en/managed-mcp#allow-claude-in-chrome-alongside-the-managed-set)（快照 L152）
- [Provide servers through managed settings](https://code.claude.com/docs/en/managed-mcp#provide-servers-through-managed-settings)（快照 L158）
- [What an entry can contain](https://code.claude.com/docs/en/managed-mcp#what-an-entry-can-contain)（快照 L184）
- [How provided servers load](https://code.claude.com/docs/en/managed-mcp#how-provided-servers-load)（快照 L198）
- [What users can see and change](https://code.claude.com/docs/en/managed-mcp#what-users-can-see-and-change)（快照 L214）
- [Where managedMcpServers applies](https://code.claude.com/docs/en/managed-mcp#where-managedmcpservers-applies)（快照 L224）
- [When provided servers connect](https://code.claude.com/docs/en/managed-mcp#when-provided-servers-connect)（快照 L230）
- [Policy-based control with allowlists and denylists](https://code.claude.com/docs/en/managed-mcp#policy-based-control-with-allowlists-and-denylists)（快照 L245）
- [Match servers by URL, command, or name](https://code.claude.com/docs/en/managed-mcp#match-servers-by-url-command-or-name)（快照 L265）
- [How serverName entries match](https://code.claude.com/docs/en/managed-mcp#how-servername-entries-match)（快照 L284）
- [How serverCommand entries match](https://code.claude.com/docs/en/managed-mcp#how-servercommand-entries-match)（快照 L299）
- [How serverUrl entries match](https://code.claude.com/docs/en/managed-mcp#how-serverurl-entries-match)（快照 L306）
- [Environment variables in serverCommand and serverUrl entries](https://code.claude.com/docs/en/managed-mcp#environment-variables-in-servercommand-and-serverurl-entries)（快照 L331）
- [How a server is evaluated](https://code.claude.com/docs/en/managed-mcp#how-a-server-is-evaluated)（快照 L353）
- [Servers that skip the allowlist check](https://code.claude.com/docs/en/managed-mcp#servers-that-skip-the-allowlist-check)（快照 L366）
- [Example configuration](https://code.claude.com/docs/en/managed-mcp#example-configuration)（快照 L376）
- [Restrict the allowlist to managed settings only](https://code.claude.com/docs/en/managed-mcp#restrict-the-allowlist-to-managed-settings-only)（快照 L497）
- [How restrictions appear to users](https://code.claude.com/docs/en/managed-mcp#how-restrictions-appear-to-users)（快照 L513）
- [Monitor MCP usage](https://code.claude.com/docs/en/managed-mcp#monitor-mcp-usage)（快照 L530）
- [Configuration summary](https://code.claude.com/docs/en/managed-mcp#configuration-summary)（快照 L534）
- [Related resources](https://code.claude.com/docs/en/managed-mcp#related-resources)（快照 L548）

### auto-mode-config

[官方页面](https://code.claude.com/docs/en/auto-mode-config.md) · SHA-256 `ed00ec1d87312e76b74e3bbc66e70d05c01017577163f70a724f2d3786d77a1c`

- [Configure auto mode](https://code.claude.com/docs/en/auto-mode-config#configure-auto-mode)（快照 L5）
- [Common boundaries](https://code.claude.com/docs/en/auto-mode-config#common-boundaries)（快照 L29）
- [Add a human checkpoint](https://code.claude.com/docs/en/auto-mode-config#add-a-human-checkpoint)（快照 L35）
- [Where the classifier reads configuration](https://code.claude.com/docs/en/auto-mode-config#where-the-classifier-reads-configuration)（快照 L60）
- [Define trusted infrastructure](https://code.claude.com/docs/en/auto-mode-config#define-trusted-infrastructure)（快照 L80）
- [Generate environment entries with /auto-mode-setup](https://code.claude.com/docs/en/auto-mode-config#generate-environment-entries-with-auto-mode-setup)（快照 L158）
- [What /auto-mode-setup reads](https://code.claude.com/docs/en/auto-mode-config#what-auto-mode-setup-reads)（快照 L166）
- [Review and save the draft](https://code.claude.com/docs/en/auto-mode-config#review-and-save-the-draft)（快照 L179）
- [Turn off /auto-mode-setup](https://code.claude.com/docs/en/auto-mode-config#turn-off-auto-mode-setup)（快照 L189）
- [/auto-mode-setup returns "Unknown command"](https://code.claude.com/docs/en/auto-mode-config#auto-mode-setup-returns-unknown-command)（快照 L205）
- [Override the block and allow rules](https://code.claude.com/docs/en/auto-mode-config#override-the-block-and-allow-rules)（快照 L215）
- [Edit rules from /permissions](https://code.claude.com/docs/en/auto-mode-config#edit-rules-from-permissions)（快照 L276）
- [Route all shell commands through the classifier](https://code.claude.com/docs/en/auto-mode-config#route-all-shell-commands-through-the-classifier)（快照 L282）
- [Inspect the defaults and your effective config](https://code.claude.com/docs/en/auto-mode-config#inspect-the-defaults-and-your-effective-config)（快照 L300）
- [Review denials](https://code.claude.com/docs/en/auto-mode-config#review-denials)（快照 L356）
- [Fix a denial with an allow rule, an environment entry, or a retry](https://code.claude.com/docs/en/auto-mode-config#fix-a-denial-with-an-allow-rule-an-environment-entry-or-a-retry)（快照 L389）
- [Fix repeated denials](https://code.claude.com/docs/en/auto-mode-config#fix-repeated-denials)（快照 L409）
- [See also](https://code.claude.com/docs/en/auto-mode-config#see-also)（快照 L413）

