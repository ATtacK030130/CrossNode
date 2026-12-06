# Claude Agent SDK TypeScript：完整声明索引

基准：`@anthropic-ai/claude-agent-sdk@0.3.312`，核对日期 2026-11-09。由 `scripts/claude-reference-sdk.mjs` 解析发行包声明生成；没有启动 CLI、调用模型或读取账号。返回[SDK 使用指南](SDK.md)。

此表覆盖 package.json 的全部导出入口；类型不是 CLI 命令，控制类型不等于稳定 wire 协议。重复导出指向一个定义，别名不重复展开。`{…}` 表示字段表展开；未展开第三方依赖、标准库和私有类成员。本包非导出依赖列为“形状依赖”，不是公共调用入口。

## 覆盖计数

| 项目 | 数量 |
| --- | ---: |
| entrypoints | 7 |
| unique_exported_definitions | 378 |
| referenced_shape_dependencies | 53 |
| export_entries | 747 |
| public_member_declarations | 3634 |
| options_top_level | 69 |
| query_top_level | 30 |

## 官方页面与固定发行包差异

页面核对范围是 Options 表和 Query 示例接口，不把示例未列出等同于 API 不存在；本包全部声明仍在下表。

- options：仅页面列出 `outputStyle`；仅固定包列出 `onUserDialog`、`supportedDialogKinds`、`perTaskStopAffordance`、`pluginDelivery`。
- query：仅页面列出 无；仅固定包列出 `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET`。

## 运行文件导出核对

只读导入模块并枚举 Object.keys，未调用任何函数。未声明的额外导出仅作为版本观察，不把它们当作公开／稳定接口。

| 入口 | 运行导出数 | 有类型值导出数 | 声明有而运行无 | 运行有而声明无 |
| --- | ---: | ---: | --- | --- |
| `.` | 34 | 29 | 无 | `CommandMatcher`、`DirectConnectError`、`DirectConnectTransport`、`FileIndex`、`parseDirectConnectUrl` |
| `./core` | 19 | 19 | 无 | 无 |
| `./extract` | 1 | 1 | 无 | 无 |
| `./browser` | 12 | 9 | 无 | `CommandMatcher`、`FileIndex`、`z` |
| `./bridge` | 6 | 6 | 无 | 无 |

## 入口与去重映射

### `.`

类型文件 `sdk.d.ts`；运行文件 `./sdk.mjs`。

| 导出名 | 可用形式 | 规范定义 |
| --- | --- | --- |
| `AbortError` | 值／运行时 | [sdk.d.ts#AbortError](#sdk-sdk-d-ts-aborterror-318d84be) |
| `AccountInfo` | 仅类型 | [sdk.d.ts#AccountInfo](#sdk-sdk-d-ts-accountinfo-0fbcbffa) |
| `AgentDefinition` | 仅类型 | [sdk.d.ts#AgentDefinition](#sdk-sdk-d-ts-agentdefinition-d5c7e2a7) |
| `AgentInfo` | 仅类型 | [sdk.d.ts#AgentInfo](#sdk-sdk-d-ts-agentinfo-ebbeee99) |
| `AgentMcpServerSpec` | 仅类型 | [sdk.d.ts#AgentMcpServerSpec](#sdk-sdk-d-ts-agentmcpserverspec-13516fb1) |
| `AnyZodRawShape` | 仅类型 | [sdk.d.ts#AnyZodRawShape](#sdk-sdk-d-ts-anyzodrawshape-72aa2b66) |
| `ApiKeySource` | 仅类型 | [sdk.d.ts#ApiKeySource](#sdk-sdk-d-ts-apikeysource-75a12435) |
| `AsyncHookJSONOutput` | 仅类型 | [sdk.d.ts#AsyncHookJSONOutput](#sdk-sdk-d-ts-asynchookjsonoutput-45cb367b) |
| `BackgroundTaskSummary` | 仅类型 | [sdk.d.ts#BackgroundTaskSummary](#sdk-sdk-d-ts-backgroundtasksummary-3650547f) |
| `BaseHookInput` | 仅类型 | [sdk.d.ts#BaseHookInput](#sdk-sdk-d-ts-basehookinput-2b3faa92) |
| `BaseOutputFormat` | 仅类型 | [sdk.d.ts#BaseOutputFormat](#sdk-sdk-d-ts-baseoutputformat-e31a9ea5) |
| `BUILTIN_TOOL_NAMES` | 值／运行时 | [sdk.d.ts#BUILTIN_TOOL_NAMES](#sdk-sdk-d-ts-builtin_tool_names-8ae07720) |
| `CanUseTool` | 仅类型 | [sdk.d.ts#CanUseTool](#sdk-sdk-d-ts-canusetool-44afe84b) |
| `ClaimOptions` | 仅类型 | [sdk.d.ts#ClaimOptions](#sdk-sdk-d-ts-claimoptions-c2d82895) |
| `ConfigChangeHookInput` | 仅类型 | [sdk.d.ts#ConfigChangeHookInput](#sdk-sdk-d-ts-configchangehookinput-c9cbd673) |
| `ConfigScope` | 仅类型 | [sdk.d.ts#ConfigScope](#sdk-sdk-d-ts-configscope-d7b8f6c9) |
| `createSdkMcpServer` | 值／运行时 | [sdk.d.ts#createSdkMcpServer](#sdk-sdk-d-ts-createsdkmcpserver-a9370416) |
| `CwdChangedHookInput` | 仅类型 | [sdk.d.ts#CwdChangedHookInput](#sdk-sdk-d-ts-cwdchangedhookinput-f764e5be) |
| `CwdChangedHookSpecificOutput` | 仅类型 | [sdk.d.ts#CwdChangedHookSpecificOutput](#sdk-sdk-d-ts-cwdchangedhookspecificoutput-94d28508) |
| `deleteSession` | 值／运行时 | [sdk.d.ts#deleteSession](#sdk-sdk-d-ts-deletesession-8c0ec47b) |
| `DirectoryAddedHookInput` | 仅类型 | [sdk.d.ts#DirectoryAddedHookInput](#sdk-sdk-d-ts-directoryaddedhookinput-41dbd5fd) |
| `EffortLevel` | 仅类型 | [sdk.d.ts#EffortLevel](#sdk-sdk-d-ts-effortlevel-034d501e) |
| `ElicitationHookInput` | 仅类型 | [sdk.d.ts#ElicitationHookInput](#sdk-sdk-d-ts-elicitationhookinput-86f52fec) |
| `ElicitationHookSpecificOutput` | 仅类型 | [sdk.d.ts#ElicitationHookSpecificOutput](#sdk-sdk-d-ts-elicitationhookspecificoutput-c44b606b) |
| `ElicitationRequest` | 仅类型 | [sdk.d.ts#ElicitationRequest](#sdk-sdk-d-ts-elicitationrequest-3bd14d58) |
| `ElicitationResult` | 仅类型 | [sdk.d.ts#ElicitationResult](#sdk-sdk-d-ts-elicitationresult-c52c2dfa) |
| `ElicitationResultHookInput` | 仅类型 | [sdk.d.ts#ElicitationResultHookInput](#sdk-sdk-d-ts-elicitationresulthookinput-8e5e5373) |
| `ElicitationResultHookSpecificOutput` | 仅类型 | [sdk.d.ts#ElicitationResultHookSpecificOutput](#sdk-sdk-d-ts-elicitationresulthookspecificoutput-b964694f) |
| `EXIT_REASONS` | 值／运行时 | [sdk.d.ts#EXIT_REASONS](#sdk-sdk-d-ts-exit_reasons-0378feaf) |
| `ExitReason` | 仅类型 | [sdk.d.ts#ExitReason](#sdk-sdk-d-ts-exitreason-17308c64) |
| `FastModeDisabledReason` | 仅类型 | [sdk.d.ts#FastModeDisabledReason](#sdk-sdk-d-ts-fastmodedisabledreason-aa49a16a) |
| `FastModeState` | 仅类型 | [sdk.d.ts#FastModeState](#sdk-sdk-d-ts-fastmodestate-6ed53ca8) |
| `FileChangedHookInput` | 仅类型 | [sdk.d.ts#FileChangedHookInput](#sdk-sdk-d-ts-filechangedhookinput-509ae4ee) |
| `FileChangedHookSpecificOutput` | 仅类型 | [sdk.d.ts#FileChangedHookSpecificOutput](#sdk-sdk-d-ts-filechangedhookspecificoutput-2ed6fd89) |
| `filterEscalatingDefaultMode` | 值／运行时 | [sdk.d.ts#filterEscalatingDefaultMode](#sdk-sdk-d-ts-filterescalatingdefaultmode-fecad1d6) |
| `foldSessionSummary` | 值／运行时 | [sdk.d.ts#foldSessionSummary](#sdk-sdk-d-ts-foldsessionsummary-8390c027) |
| `forkSession` | 值／运行时 | [sdk.d.ts#forkSession](#sdk-sdk-d-ts-forksession-26aa0419) |
| `ForkSessionOptions` | 仅类型 | [sdk.d.ts#ForkSessionOptions](#sdk-sdk-d-ts-forksessionoptions-b1a3ab80) |
| `ForkSessionResult` | 仅类型 | [sdk.d.ts#ForkSessionResult](#sdk-sdk-d-ts-forksessionresult-cde54a30) |
| `getSessionInfo` | 值／运行时 | [sdk.d.ts#getSessionInfo](#sdk-sdk-d-ts-getsessioninfo-9acaf027) |
| `GetSessionInfoOptions` | 仅类型 | [sdk.d.ts#GetSessionInfoOptions](#sdk-sdk-d-ts-getsessioninfooptions-e9204e4b) |
| `getSessionMessages` | 值／运行时 | [sdk.d.ts#getSessionMessages](#sdk-sdk-d-ts-getsessionmessages-493de898) |
| `GetSessionMessagesOptions` | 仅类型 | [sdk.d.ts#GetSessionMessagesOptions](#sdk-sdk-d-ts-getsessionmessagesoptions-2e3f4862) |
| `getSubagentMessages` | 值／运行时 | [sdk.d.ts#getSubagentMessages](#sdk-sdk-d-ts-getsubagentmessages-dceaff05) |
| `GetSubagentMessagesOptions` | 仅类型 | [sdk.d.ts#GetSubagentMessagesOptions](#sdk-sdk-d-ts-getsubagentmessagesoptions-f5fa95db) |
| `HOOK_EVENTS` | 值／运行时 | [sdk.d.ts#HOOK_EVENTS](#sdk-sdk-d-ts-hook_events-3bdc0543) |
| `HookCallback` | 仅类型 | [sdk.d.ts#HookCallback](#sdk-sdk-d-ts-hookcallback-730dd8de) |
| `HookCallbackMatcher` | 仅类型 | [sdk.d.ts#HookCallbackMatcher](#sdk-sdk-d-ts-hookcallbackmatcher-270fab30) |
| `HookEvent` | 仅类型 | [sdk.d.ts#HookEvent](#sdk-sdk-d-ts-hookevent-3c325557) |
| `HookInput` | 仅类型 | [sdk.d.ts#HookInput](#sdk-sdk-d-ts-hookinput-f2e9d394) |
| `HookJSONOutput` | 仅类型 | [sdk.d.ts#HookJSONOutput](#sdk-sdk-d-ts-hookjsonoutput-3a599e4c) |
| `HookPermissionDecision` | 仅类型 | [sdk.d.ts#HookPermissionDecision](#sdk-sdk-d-ts-hookpermissiondecision-814678ac) |
| `importSessionToStore` | 值／运行时 | [sdk.d.ts#importSessionToStore](#sdk-sdk-d-ts-importsessiontostore-8fc38994) |
| `ImportSessionToStoreOptions` | 仅类型 | [sdk.d.ts#ImportSessionToStoreOptions](#sdk-sdk-d-ts-importsessiontostoreoptions-de8f940b) |
| `InferShape` | 仅类型 | [sdk.d.ts#InferShape](#sdk-sdk-d-ts-infershape-46de5f66) |
| `InMemorySessionStore` | 值／运行时 | [sdk.d.ts#InMemorySessionStore](#sdk-sdk-d-ts-inmemorysessionstore-e1ba5ba7) |
| `InstructionsLoadedHookInput` | 仅类型 | [sdk.d.ts#InstructionsLoadedHookInput](#sdk-sdk-d-ts-instructionsloadedhookinput-356ae7ec) |
| `JsonSchemaOutputFormat` | 仅类型 | [sdk.d.ts#JsonSchemaOutputFormat](#sdk-sdk-d-ts-jsonschemaoutputformat-37ff749b) |
| `LEGACY_TOOL_NAME_ALIASES` | 值／运行时 | [sdk.d.ts#LEGACY_TOOL_NAME_ALIASES](#sdk-sdk-d-ts-legacy_tool_name_aliases-3b49dc19) |
| `listSessions` | 值／运行时 | [sdk.d.ts#listSessions](#sdk-sdk-d-ts-listsessions-d1ca4abf) |
| `ListSessionsOptions` | 仅类型 | [sdk.d.ts#ListSessionsOptions](#sdk-sdk-d-ts-listsessionsoptions-cbdffa6e) |
| `listSubagents` | 值／运行时 | [sdk.d.ts#listSubagents](#sdk-sdk-d-ts-listsubagents-d8450588) |
| `ListSubagentsOptions` | 仅类型 | [sdk.d.ts#ListSubagentsOptions](#sdk-sdk-d-ts-listsubagentsoptions-e8eb7a81) |
| `McpClaudeAIProxyServerConfig` | 仅类型 | [sdk.d.ts#McpClaudeAIProxyServerConfig](#sdk-sdk-d-ts-mcpclaudeaiproxyserverconfig-0a32656f) |
| `McpHttpServerConfig` | 仅类型 | [sdk.d.ts#McpHttpServerConfig](#sdk-sdk-d-ts-mcphttpserverconfig-0f3367a3) |
| `McpSdkServerConfig` | 仅类型 | [sdk.d.ts#McpSdkServerConfig](#sdk-sdk-d-ts-mcpsdkserverconfig-e0629237) |
| `McpSdkServerConfigWithInstance` | 仅类型 | [sdk.d.ts#McpSdkServerConfigWithInstance](#sdk-sdk-d-ts-mcpsdkserverconfigwithinstance-8e357c8f) |
| `McpServerConfig` | 仅类型 | [sdk.d.ts#McpServerConfig](#sdk-sdk-d-ts-mcpserverconfig-200c38c9) |
| `McpServerConfigForProcessTransport` | 仅类型 | [sdk.d.ts#McpServerConfigForProcessTransport](#sdk-sdk-d-ts-mcpserverconfigforprocesstransport-e25b7230) |
| `McpServerProvenance` | 仅类型 | [sdk.d.ts#McpServerProvenance](#sdk-sdk-d-ts-mcpserverprovenance-e443bfb3) |
| `McpServerStatus` | 仅类型 | [sdk.d.ts#McpServerStatus](#sdk-sdk-d-ts-mcpserverstatus-17f44fb9) |
| `McpServerStatusConfig` | 仅类型 | [sdk.d.ts#McpServerStatusConfig](#sdk-sdk-d-ts-mcpserverstatusconfig-3fc7573c) |
| `McpServerToolPolicy` | 仅类型 | [sdk.d.ts#McpServerToolPolicy](#sdk-sdk-d-ts-mcpservertoolpolicy-7a9f3c65) |
| `McpSetServersResult` | 仅类型 | [sdk.d.ts#McpSetServersResult](#sdk-sdk-d-ts-mcpsetserversresult-85433f89) |
| `McpSSEServerConfig` | 仅类型 | [sdk.d.ts#McpSSEServerConfig](#sdk-sdk-d-ts-mcpsseserverconfig-1a3a5ce8) |
| `McpStdioServerConfig` | 仅类型 | [sdk.d.ts#McpStdioServerConfig](#sdk-sdk-d-ts-mcpstdioserverconfig-e2dbf2ea) |
| `MessageDisplayHookInput` | 仅类型 | [sdk.d.ts#MessageDisplayHookInput](#sdk-sdk-d-ts-messagedisplayhookinput-b3af5deb) |
| `MessageDisplayHookSpecificOutput` | 仅类型 | [sdk.d.ts#MessageDisplayHookSpecificOutput](#sdk-sdk-d-ts-messagedisplayhookspecificoutput-30a1abcb) |
| `ModelInfo` | 仅类型 | [sdk.d.ts#ModelInfo](#sdk-sdk-d-ts-modelinfo-61313fe5) |
| `ModelUsage` | 仅类型 | [sdk.d.ts#ModelUsage](#sdk-sdk-d-ts-modelusage-c3845379) |
| `NonNullableUsage` | 仅类型 | [sdk.d.ts#NonNullableUsage](#sdk-sdk-d-ts-nonnullableusage-851bbf76) |
| `NotificationHookInput` | 仅类型 | [sdk.d.ts#NotificationHookInput](#sdk-sdk-d-ts-notificationhookinput-c07aa010) |
| `NotificationHookSpecificOutput` | 仅类型 | [sdk.d.ts#NotificationHookSpecificOutput](#sdk-sdk-d-ts-notificationhookspecificoutput-13f122c8) |
| `OnElicitation` | 仅类型 | [sdk.d.ts#OnElicitation](#sdk-sdk-d-ts-onelicitation-27712e49) |
| `OnUserDialog` | 仅类型 | [sdk.d.ts#OnUserDialog](#sdk-sdk-d-ts-onuserdialog-8aeb56a5) |
| `Options` | 仅类型 | [sdk.d.ts#Options](#sdk-sdk-d-ts-options-c5e7a98f) |
| `ORG_POLICY_LIMIT_PREFIXES` | 值／运行时 | [sdk.d.ts#ORG_POLICY_LIMIT_PREFIXES](#sdk-sdk-d-ts-org_policy_limit_prefixes-780bcf69) |
| `OutputFormat` | 仅类型 | [sdk.d.ts#OutputFormat](#sdk-sdk-d-ts-outputformat-9eb852ee) |
| `OutputFormatType` | 仅类型 | [sdk.d.ts#OutputFormatType](#sdk-sdk-d-ts-outputformattype-6678424c) |
| `PermissionBehavior` | 仅类型 | [sdk.d.ts#PermissionBehavior](#sdk-sdk-d-ts-permissionbehavior-32062bfc) |
| `PermissionDecisionClassification` | 仅类型 | [sdk.d.ts#PermissionDecisionClassification](#sdk-sdk-d-ts-permissiondecisionclassification-30af9e46) |
| `PermissionDeniedHookInput` | 仅类型 | [sdk.d.ts#PermissionDeniedHookInput](#sdk-sdk-d-ts-permissiondeniedhookinput-07dc0c02) |
| `PermissionDeniedHookSpecificOutput` | 仅类型 | [sdk.d.ts#PermissionDeniedHookSpecificOutput](#sdk-sdk-d-ts-permissiondeniedhookspecificoutput-24a82232) |
| `PermissionMode` | 仅类型 | [sdk.d.ts#PermissionMode](#sdk-sdk-d-ts-permissionmode-003db70f) |
| `PermissionRequestHookInput` | 仅类型 | [sdk.d.ts#PermissionRequestHookInput](#sdk-sdk-d-ts-permissionrequesthookinput-a1a2c32e) |
| `PermissionRequestHookSpecificOutput` | 仅类型 | [sdk.d.ts#PermissionRequestHookSpecificOutput](#sdk-sdk-d-ts-permissionrequesthookspecificoutput-048b7880) |
| `PermissionResult` | 仅类型 | [sdk.d.ts#PermissionResult](#sdk-sdk-d-ts-permissionresult-51164f68) |
| `PermissionRuleValue` | 仅类型 | [sdk.d.ts#PermissionRuleValue](#sdk-sdk-d-ts-permissionrulevalue-e0184404) |
| `PermissionUpdate` | 仅类型 | [sdk.d.ts#PermissionUpdate](#sdk-sdk-d-ts-permissionupdate-3b8cf192) |
| `PermissionUpdateDestination` | 仅类型 | [sdk.d.ts#PermissionUpdateDestination](#sdk-sdk-d-ts-permissionupdatedestination-ab420ac1) |
| `PolicySettingsOrigin` | 仅类型 | [sdk.d.ts#PolicySettingsOrigin](#sdk-sdk-d-ts-policysettingsorigin-3102feed) |
| `PostCompactHookInput` | 仅类型 | [sdk.d.ts#PostCompactHookInput](#sdk-sdk-d-ts-postcompacthookinput-b84da314) |
| `PostModelSwitchHookInput` | 仅类型 | [sdk.d.ts#PostModelSwitchHookInput](#sdk-sdk-d-ts-postmodelswitchhookinput-caef921f) |
| `PostModelSwitchHookSpecificOutput` | 仅类型 | [sdk.d.ts#PostModelSwitchHookSpecificOutput](#sdk-sdk-d-ts-postmodelswitchhookspecificoutput-79815c24) |
| `PostToolBatchHookInput` | 仅类型 | [sdk.d.ts#PostToolBatchHookInput](#sdk-sdk-d-ts-posttoolbatchhookinput-96201d05) |
| `PostToolBatchHookSpecificOutput` | 仅类型 | [sdk.d.ts#PostToolBatchHookSpecificOutput](#sdk-sdk-d-ts-posttoolbatchhookspecificoutput-1862b969) |
| `PostToolBatchToolCall` | 仅类型 | [sdk.d.ts#PostToolBatchToolCall](#sdk-sdk-d-ts-posttoolbatchtoolcall-b45c953e) |
| `PostToolUseFailureHookInput` | 仅类型 | [sdk.d.ts#PostToolUseFailureHookInput](#sdk-sdk-d-ts-posttoolusefailurehookinput-e42f8336) |
| `PostToolUseFailureHookSpecificOutput` | 仅类型 | [sdk.d.ts#PostToolUseFailureHookSpecificOutput](#sdk-sdk-d-ts-posttoolusefailurehookspecificoutput-55d64aab) |
| `PostToolUseHookInput` | 仅类型 | [sdk.d.ts#PostToolUseHookInput](#sdk-sdk-d-ts-posttoolusehookinput-4f662934) |
| `PostToolUseHookSpecificOutput` | 仅类型 | [sdk.d.ts#PostToolUseHookSpecificOutput](#sdk-sdk-d-ts-posttoolusehookspecificoutput-c27638c9) |
| `PreCompactHookInput` | 仅类型 | [sdk.d.ts#PreCompactHookInput](#sdk-sdk-d-ts-precompacthookinput-f3209294) |
| `PreModelSwitchHookInput` | 仅类型 | [sdk.d.ts#PreModelSwitchHookInput](#sdk-sdk-d-ts-premodelswitchhookinput-b89b8adb) |
| `PreModelSwitchHookSpecificOutput` | 仅类型 | [sdk.d.ts#PreModelSwitchHookSpecificOutput](#sdk-sdk-d-ts-premodelswitchhookspecificoutput-4d0d5f90) |
| `PreToolUseHookInput` | 仅类型 | [sdk.d.ts#PreToolUseHookInput](#sdk-sdk-d-ts-pretoolusehookinput-5394f7e8) |
| `PreToolUseHookSpecificOutput` | 仅类型 | [sdk.d.ts#PreToolUseHookSpecificOutput](#sdk-sdk-d-ts-pretoolusehookspecificoutput-c2887bfd) |
| `prewarm` | 值／运行时 | [sdk.d.ts#prewarm](#sdk-sdk-d-ts-prewarm-25ca5ab6) |
| `ProvenanceEntry` | 仅类型 | [sdk.d.ts#ProvenanceEntry](#sdk-sdk-d-ts-provenanceentry-95695957) |
| `query` | 值／运行时 | [sdk.d.ts#query](#sdk-sdk-d-ts-query-36273e1f) |
| `Query` | 仅类型 | [sdk.d.ts#Query](#sdk-sdk-d-ts-query-821a5016) |
| `renameSession` | 值／运行时 | [sdk.d.ts#renameSession](#sdk-sdk-d-ts-renamesession-d74d9461) |
| `ResolvedSettings` | 仅类型 | [sdk.d.ts#ResolvedSettings](#sdk-sdk-d-ts-resolvedsettings-77903ad8) |
| `ResolvedSettingSource` | 仅类型 | [sdk.d.ts#ResolvedSettingSource](#sdk-sdk-d-ts-resolvedsettingsource-62adc0c6) |
| `resolveSettings` | 值／运行时 | [sdk.d.ts#resolveSettings](#sdk-sdk-d-ts-resolvesettings-3c749f16) |
| `ResolveSettingsOptions` | 仅类型 | [sdk.d.ts#ResolveSettingsOptions](#sdk-sdk-d-ts-resolvesettingsoptions-e363f5fe) |
| `RewindFilesResult` | 仅类型 | [sdk.d.ts#RewindFilesResult](#sdk-sdk-d-ts-rewindfilesresult-f0facf5a) |
| `SandboxCredentialsConfig` | 仅类型 | [sdk.d.ts#SandboxCredentialsConfig](#sdk-sdk-d-ts-sandboxcredentialsconfig-569965d7) |
| `SandboxFilesystemConfig` | 仅类型 | [sdk.d.ts#SandboxFilesystemConfig](#sdk-sdk-d-ts-sandboxfilesystemconfig-02fbe2ac) |
| `SandboxIgnoreViolations` | 仅类型 | [sdk.d.ts#SandboxIgnoreViolations](#sdk-sdk-d-ts-sandboxignoreviolations-700c056d) |
| `SandboxNetworkConfig` | 仅类型 | [sdk.d.ts#SandboxNetworkConfig](#sdk-sdk-d-ts-sandboxnetworkconfig-594d7fc9) |
| `SandboxSettings` | 仅类型 | [sdk.d.ts#SandboxSettings](#sdk-sdk-d-ts-sandboxsettings-d463040e) |
| `SDKActiveGoalMessage` | 仅类型 | [sdk.d.ts#SDKActiveGoalMessage](#sdk-sdk-d-ts-sdkactivegoalmessage-d6587607) |
| `SDKAPIRetryMessage` | 仅类型 | [sdk.d.ts#SDKAPIRetryMessage](#sdk-sdk-d-ts-sdkapiretrymessage-c7274c7a) |
| `SDKAssistantMessage` | 仅类型 | [sdk.d.ts#SDKAssistantMessage](#sdk-sdk-d-ts-sdkassistantmessage-1d0aa1b8) |
| `SDKAssistantMessageError` | 仅类型 | [sdk.d.ts#SDKAssistantMessageError](#sdk-sdk-d-ts-sdkassistantmessageerror-1a2af19c) |
| `SDKAuthStatusMessage` | 仅类型 | [sdk.d.ts#SDKAuthStatusMessage](#sdk-sdk-d-ts-sdkauthstatusmessage-9f35e460) |
| `SDKBackgroundTasksChangedMessage` | 仅类型 | [sdk.d.ts#SDKBackgroundTasksChangedMessage](#sdk-sdk-d-ts-sdkbackgroundtaskschangedmessage-998ee5fc) |
| `SdkBeta` | 仅类型 | [sdk.d.ts#SdkBeta](#sdk-sdk-d-ts-sdkbeta-c713bbe8) |
| `SDKCommandsChangedMessage` | 仅类型 | [sdk.d.ts#SDKCommandsChangedMessage](#sdk-sdk-d-ts-sdkcommandschangedmessage-182b8995) |
| `SDKCompactBoundaryMessage` | 仅类型 | [sdk.d.ts#SDKCompactBoundaryMessage](#sdk-sdk-d-ts-sdkcompactboundarymessage-bf77cb7a) |
| `SDKContextUsage` | 仅类型 | [sdk.d.ts#SDKContextUsage](#sdk-sdk-d-ts-sdkcontextusage-7bbc3a0e) |
| `SDKContextUsageCategory` | 仅类型 | [sdk.d.ts#SDKContextUsageCategory](#sdk-sdk-d-ts-sdkcontextusagecategory-886e15dd) |
| `SDKControlGetContextUsageResponse` | 仅类型 | [sdk.d.ts#SDKControlGetContextUsageResponse](#sdk-sdk-d-ts-sdkcontrolgetcontextusageresponse-2bb6b755) |
| `SDKControlGetUsageResponse` | 仅类型 | [sdk.d.ts#SDKControlGetUsageResponse](#sdk-sdk-d-ts-sdkcontrolgetusageresponse-aa223d14) |
| `SDKControlInitializeResponse` | 仅类型 | [sdk.d.ts#SDKControlInitializeResponse](#sdk-sdk-d-ts-sdkcontrolinitializeresponse-8d045e4b) |
| `SDKControlInterruptResponse` | 仅类型 | [sdk.d.ts#SDKControlInterruptResponse](#sdk-sdk-d-ts-sdkcontrolinterruptresponse-adc51669) |
| `SDKControlListPermissionRulesResponse` | 仅类型 | [sdk.d.ts#SDKControlListPermissionRulesResponse](#sdk-sdk-d-ts-sdkcontrollistpermissionrulesresponse-c2603c0b) |
| `SDKControlMcpReadResourceResponse` | 仅类型 | [sdk.d.ts#SDKControlMcpReadResourceResponse](#sdk-sdk-d-ts-sdkcontrolmcpreadresourceresponse-3c0379f2) |
| `SDKControlPermissionRulesState` | 仅类型 | [sdk.d.ts#SDKControlPermissionRulesState](#sdk-sdk-d-ts-sdkcontrolpermissionrulesstate-37ca78db) |
| `SDKControlReadFileResponse` | 仅类型 | [sdk.d.ts#SDKControlReadFileResponse](#sdk-sdk-d-ts-sdkcontrolreadfileresponse-3290039b) |
| `SDKControlReloadOutputStylesResponse` | 仅类型 | [sdk.d.ts#SDKControlReloadOutputStylesResponse](#sdk-sdk-d-ts-sdkcontrolreloadoutputstylesresponse-dad5fb4d) |
| `SDKControlReloadPluginsResponse` | 仅类型 | [sdk.d.ts#SDKControlReloadPluginsResponse](#sdk-sdk-d-ts-sdkcontrolreloadpluginsresponse-bf5216ca) |
| `SDKControlReloadSkillsResponse` | 仅类型 | [sdk.d.ts#SDKControlReloadSkillsResponse](#sdk-sdk-d-ts-sdkcontrolreloadskillsresponse-102daecf) |
| `SDKControlRequest` | 仅类型 | [sdk.d.ts#SDKControlRequest](#sdk-sdk-d-ts-sdkcontrolrequest-f6284abd) |
| `SDKControlRequestProgressMessage` | 仅类型 | [sdk.d.ts#SDKControlRequestProgressMessage](#sdk-sdk-d-ts-sdkcontrolrequestprogressmessage-c03bf55f) |
| `SDKControlResponse` | 仅类型 | [sdk.d.ts#SDKControlResponse](#sdk-sdk-d-ts-sdkcontrolresponse-3decc99a) |
| `SDKConversationResetMessage` | 仅类型 | [sdk.d.ts#SDKConversationResetMessage](#sdk-sdk-d-ts-sdkconversationresetmessage-63b4dce9) |
| `SDKDeferredToolUse` | 仅类型 | [sdk.d.ts#SDKDeferredToolUse](#sdk-sdk-d-ts-sdkdeferredtooluse-b8dbafde) |
| `SDKElicitationCompleteMessage` | 仅类型 | [sdk.d.ts#SDKElicitationCompleteMessage](#sdk-sdk-d-ts-sdkelicitationcompletemessage-38c05aad) |
| `SDKFilesPersistedEvent` | 仅类型 | [sdk.d.ts#SDKFilesPersistedEvent](#sdk-sdk-d-ts-sdkfilespersistedevent-3da13a3a) |
| `SDKHookProgressMessage` | 仅类型 | [sdk.d.ts#SDKHookProgressMessage](#sdk-sdk-d-ts-sdkhookprogressmessage-6e8bfcdd) |
| `SDKHookResponseMessage` | 仅类型 | [sdk.d.ts#SDKHookResponseMessage](#sdk-sdk-d-ts-sdkhookresponsemessage-0f0ea465) |
| `SDKHookStartedMessage` | 仅类型 | [sdk.d.ts#SDKHookStartedMessage](#sdk-sdk-d-ts-sdkhookstartedmessage-6dbbcb90) |
| `SDKInformationalMessage` | 仅类型 | [sdk.d.ts#SDKInformationalMessage](#sdk-sdk-d-ts-sdkinformationalmessage-60abf41a) |
| `SDKLocalCommandOutputMessage` | 仅类型 | [sdk.d.ts#SDKLocalCommandOutputMessage](#sdk-sdk-d-ts-sdklocalcommandoutputmessage-4ae7c94d) |
| `SDKMcpResourceLink` | 仅类型 | [sdk.d.ts#SDKMcpResourceLink](#sdk-sdk-d-ts-sdkmcpresourcelink-97ddb9d5) |
| `SdkMcpToolDefinition` | 仅类型 | [sdk.d.ts#SdkMcpToolDefinition](#sdk-sdk-d-ts-sdkmcptooldefinition-20066522) |
| `SDKMemoryRecallMessage` | 仅类型 | [sdk.d.ts#SDKMemoryRecallMessage](#sdk-sdk-d-ts-sdkmemoryrecallmessage-ca1dffca) |
| `SDKMessage` | 仅类型 | [sdk.d.ts#SDKMessage](#sdk-sdk-d-ts-sdkmessage-3015da62) |
| `SDKMessageOrigin` | 仅类型 | [sdk.d.ts#SDKMessageOrigin](#sdk-sdk-d-ts-sdkmessageorigin-fdf812b8) |
| `SDKMirrorErrorMessage` | 仅类型 | [sdk.d.ts#SDKMirrorErrorMessage](#sdk-sdk-d-ts-sdkmirrorerrormessage-2ba53083) |
| `SDKModelRefusalFallbackMessage` | 仅类型 | [sdk.d.ts#SDKModelRefusalFallbackMessage](#sdk-sdk-d-ts-sdkmodelrefusalfallbackmessage-79341d43) |
| `SDKModelRefusalNoFallbackMessage` | 仅类型 | [sdk.d.ts#SDKModelRefusalNoFallbackMessage](#sdk-sdk-d-ts-sdkmodelrefusalnofallbackmessage-d2ad9a89) |
| `SDKNotificationMessage` | 仅类型 | [sdk.d.ts#SDKNotificationMessage](#sdk-sdk-d-ts-sdknotificationmessage-b600fc71) |
| `SDKPartialAssistantMessage` | 仅类型 | [sdk.d.ts#SDKPartialAssistantMessage](#sdk-sdk-d-ts-sdkpartialassistantmessage-08766cac) |
| `SDKPermissionDenial` | 仅类型 | [sdk.d.ts#SDKPermissionDenial](#sdk-sdk-d-ts-sdkpermissiondenial-8b22be70) |
| `SDKPermissionDeniedMessage` | 仅类型 | [sdk.d.ts#SDKPermissionDeniedMessage](#sdk-sdk-d-ts-sdkpermissiondeniedmessage-2bb21b2d) |
| `SDKPermissionRuleDescription` | 仅类型 | [sdk.d.ts#SDKPermissionRuleDescription](#sdk-sdk-d-ts-sdkpermissionruledescription-9d632069) |
| `SDKPermissionRuleEntry` | 仅类型 | [sdk.d.ts#SDKPermissionRuleEntry](#sdk-sdk-d-ts-sdkpermissionruleentry-23440002) |
| `SDKPermissionWorkspaceDirectory` | 仅类型 | [sdk.d.ts#SDKPermissionWorkspaceDirectory](#sdk-sdk-d-ts-sdkpermissionworkspacedirectory-23dde2bf) |
| `SdkPluginConfig` | 仅类型 | [sdk.d.ts#SdkPluginConfig](#sdk-sdk-d-ts-sdkpluginconfig-2d519290) |
| `SDKPluginInstallMessage` | 仅类型 | [sdk.d.ts#SDKPluginInstallMessage](#sdk-sdk-d-ts-sdkplugininstallmessage-050ff509) |
| `SDKPromptSuggestionMessage` | 仅类型 | [sdk.d.ts#SDKPromptSuggestionMessage](#sdk-sdk-d-ts-sdkpromptsuggestionmessage-96cc5c7d) |
| `SDKRateLimitEvent` | 仅类型 | [sdk.d.ts#SDKRateLimitEvent](#sdk-sdk-d-ts-sdkratelimitevent-ec373980) |
| `SDKRateLimitInfo` | 仅类型 | [sdk.d.ts#SDKRateLimitInfo](#sdk-sdk-d-ts-sdkratelimitinfo-f5483a54) |
| `SDKResultError` | 仅类型 | [sdk.d.ts#SDKResultError](#sdk-sdk-d-ts-sdkresulterror-36e15985) |
| `SDKResultMessage` | 仅类型 | [sdk.d.ts#SDKResultMessage](#sdk-sdk-d-ts-sdkresultmessage-b99c679e) |
| `SDKResultSuccess` | 仅类型 | [sdk.d.ts#SDKResultSuccess](#sdk-sdk-d-ts-sdkresultsuccess-ff93f7c3) |
| `SDKSessionInfo` | 仅类型 | [sdk.d.ts#SDKSessionInfo](#sdk-sdk-d-ts-sdksessioninfo-d6734da3) |
| `SDKSessionStateChangedMessage` | 仅类型 | [sdk.d.ts#SDKSessionStateChangedMessage](#sdk-sdk-d-ts-sdksessionstatechangedmessage-e1654577) |
| `SDKSettingsParseError` | 仅类型 | [sdk.d.ts#SDKSettingsParseError](#sdk-sdk-d-ts-sdksettingsparseerror-fe827861) |
| `SDKStartupFailureReason` | 仅类型 | [sdk.d.ts#SDKStartupFailureReason](#sdk-sdk-d-ts-sdkstartupfailurereason-1f2495b7) |
| `SDKStatus` | 仅类型 | [sdk.d.ts#SDKStatus](#sdk-sdk-d-ts-sdkstatus-6494bd34) |
| `SDKStatusMessage` | 仅类型 | [sdk.d.ts#SDKStatusMessage](#sdk-sdk-d-ts-sdkstatusmessage-626f7de2) |
| `SDKSystemMessage` | 仅类型 | [sdk.d.ts#SDKSystemMessage](#sdk-sdk-d-ts-sdksystemmessage-eac9518d) |
| `SDKTaskNotificationMessage` | 仅类型 | [sdk.d.ts#SDKTaskNotificationMessage](#sdk-sdk-d-ts-sdktasknotificationmessage-6906fb85) |
| `SDKTaskProgressMessage` | 仅类型 | [sdk.d.ts#SDKTaskProgressMessage](#sdk-sdk-d-ts-sdktaskprogressmessage-02f17608) |
| `SDKTaskStartedMessage` | 仅类型 | [sdk.d.ts#SDKTaskStartedMessage](#sdk-sdk-d-ts-sdktaskstartedmessage-d569a864) |
| `SDKTaskUpdatedMessage` | 仅类型 | [sdk.d.ts#SDKTaskUpdatedMessage](#sdk-sdk-d-ts-sdktaskupdatedmessage-a3528790) |
| `SDKThinkingTokensMessage` | 仅类型 | [sdk.d.ts#SDKThinkingTokensMessage](#sdk-sdk-d-ts-sdkthinkingtokensmessage-9882e23a) |
| `SDKToolProgressMessage` | 仅类型 | [sdk.d.ts#SDKToolProgressMessage](#sdk-sdk-d-ts-sdktoolprogressmessage-b96a0d90) |
| `SDKToolUseSummaryMessage` | 仅类型 | [sdk.d.ts#SDKToolUseSummaryMessage](#sdk-sdk-d-ts-sdktoolusesummarymessage-efdb3640) |
| `SDKUsageReport` | 仅类型 | [sdk.d.ts#SDKUsageReport](#sdk-sdk-d-ts-sdkusagereport-4f7cc591) |
| `SDKUserMessage` | 仅类型 | [sdk.d.ts#SDKUserMessage](#sdk-sdk-d-ts-sdkusermessage-f53a2da7) |
| `SDKUserMessageReplay` | 仅类型 | [sdk.d.ts#SDKUserMessageReplay](#sdk-sdk-d-ts-sdkusermessagereplay-4547f296) |
| `SDKWorkerShuttingDownMessage` | 仅类型 | [sdk.d.ts#SDKWorkerShuttingDownMessage](#sdk-sdk-d-ts-sdkworkershuttingdownmessage-b0182715) |
| `SessionCronSummary` | 仅类型 | [sdk.d.ts#SessionCronSummary](#sdk-sdk-d-ts-sessioncronsummary-c0f9867c) |
| `SessionEndHookInput` | 仅类型 | [sdk.d.ts#SessionEndHookInput](#sdk-sdk-d-ts-sessionendhookinput-d5b47a21) |
| `SessionKey` | 仅类型 | [sdk.d.ts#SessionKey](#sdk-sdk-d-ts-sessionkey-b06a3f38) |
| `SessionMessage` | 仅类型 | [sdk.d.ts#SessionMessage](#sdk-sdk-d-ts-sessionmessage-b285ad78) |
| `SessionMutationOptions` | 仅类型 | [sdk.d.ts#SessionMutationOptions](#sdk-sdk-d-ts-sessionmutationoptions-ea7fe697) |
| `SessionStartHookInput` | 仅类型 | [sdk.d.ts#SessionStartHookInput](#sdk-sdk-d-ts-sessionstarthookinput-650863e1) |
| `SessionStartHookSpecificOutput` | 仅类型 | [sdk.d.ts#SessionStartHookSpecificOutput](#sdk-sdk-d-ts-sessionstarthookspecificoutput-44e453b7) |
| `SessionStore` | 仅类型 | [sdk.d.ts#SessionStore](#sdk-sdk-d-ts-sessionstore-0f4b7560) |
| `SessionStoreEntry` | 仅类型 | [sdk.d.ts#SessionStoreEntry](#sdk-sdk-d-ts-sessionstoreentry-64df08fd) |
| `SessionStoreFlush` | 仅类型 | [sdk.d.ts#SessionStoreFlush](#sdk-sdk-d-ts-sessionstoreflush-616562e7) |
| `SessionSummaryEntry` | 仅类型 | [sdk.d.ts#SessionSummaryEntry](#sdk-sdk-d-ts-sessionsummaryentry-9408f219) |
| `Settings` | 仅类型 | [sdk.d.ts#Settings](#sdk-sdk-d-ts-settings-b00f9d36) |
| `SettingSource` | 仅类型 | [sdk.d.ts#SettingSource](#sdk-sdk-d-ts-settingsource-a52b09cd) |
| `SetupHookInput` | 仅类型 | [sdk.d.ts#SetupHookInput](#sdk-sdk-d-ts-setuphookinput-0e252c0c) |
| `SetupHookSpecificOutput` | 仅类型 | [sdk.d.ts#SetupHookSpecificOutput](#sdk-sdk-d-ts-setuphookspecificoutput-985a5c2c) |
| `SlashCommand` | 仅类型 | [sdk.d.ts#SlashCommand](#sdk-sdk-d-ts-slashcommand-debfce6b) |
| `SpareProcess` | 仅类型 | [sdk.d.ts#SpareProcess](#sdk-sdk-d-ts-spareprocess-12472bc7) |
| `SpawnedProcess` | 仅类型 | [sdk.d.ts#SpawnedProcess](#sdk-sdk-d-ts-spawnedprocess-21d98d21) |
| `SpawnOptions` | 仅类型 | [sdk.d.ts#SpawnOptions](#sdk-sdk-d-ts-spawnoptions-43fbe2b7) |
| `startup` | 值／运行时 | [sdk.d.ts#startup](#sdk-sdk-d-ts-startup-c051b967) |
| `StopFailureHookInput` | 仅类型 | [sdk.d.ts#StopFailureHookInput](#sdk-sdk-d-ts-stopfailurehookinput-d8c82ce1) |
| `StopHookInput` | 仅类型 | [sdk.d.ts#StopHookInput](#sdk-sdk-d-ts-stophookinput-bd997134) |
| `StopHookSpecificOutput` | 仅类型 | [sdk.d.ts#StopHookSpecificOutput](#sdk-sdk-d-ts-stophookspecificoutput-35b8197b) |
| `SubagentStartHookInput` | 仅类型 | [sdk.d.ts#SubagentStartHookInput](#sdk-sdk-d-ts-subagentstarthookinput-e0980d54) |
| `SubagentStartHookSpecificOutput` | 仅类型 | [sdk.d.ts#SubagentStartHookSpecificOutput](#sdk-sdk-d-ts-subagentstarthookspecificoutput-48a6224b) |
| `SubagentStopHookInput` | 仅类型 | [sdk.d.ts#SubagentStopHookInput](#sdk-sdk-d-ts-subagentstophookinput-6226c5c1) |
| `SubagentStopHookSpecificOutput` | 仅类型 | [sdk.d.ts#SubagentStopHookSpecificOutput](#sdk-sdk-d-ts-subagentstophookspecificoutput-0537598b) |
| `SyncHookJSONOutput` | 仅类型 | [sdk.d.ts#SyncHookJSONOutput](#sdk-sdk-d-ts-synchookjsonoutput-1ae634b0) |
| `SYSTEM_PROMPT_DYNAMIC_BOUNDARY` | 值／运行时 | [sdk.d.ts#SYSTEM_PROMPT_DYNAMIC_BOUNDARY](#sdk-sdk-d-ts-system_prompt_dynamic_boundary-1fd415e6) |
| `tagSession` | 值／运行时 | [sdk.d.ts#tagSession](#sdk-sdk-d-ts-tagsession-f53f3607) |
| `TaskCompletedHookInput` | 仅类型 | [sdk.d.ts#TaskCompletedHookInput](#sdk-sdk-d-ts-taskcompletedhookinput-55e38c64) |
| `TaskCreatedHookInput` | 仅类型 | [sdk.d.ts#TaskCreatedHookInput](#sdk-sdk-d-ts-taskcreatedhookinput-b4a2497d) |
| `TeammateIdleHookInput` | 仅类型 | [sdk.d.ts#TeammateIdleHookInput](#sdk-sdk-d-ts-teammateidlehookinput-299adffd) |
| `TerminalReason` | 仅类型 | [sdk.d.ts#TerminalReason](#sdk-sdk-d-ts-terminalreason-005c31eb) |
| `ThinkingAdaptive` | 仅类型 | [sdk.d.ts#ThinkingAdaptive](#sdk-sdk-d-ts-thinkingadaptive-91099145) |
| `ThinkingConfig` | 仅类型 | [sdk.d.ts#ThinkingConfig](#sdk-sdk-d-ts-thinkingconfig-e1ea4d94) |
| `ThinkingDisabled` | 仅类型 | [sdk.d.ts#ThinkingDisabled](#sdk-sdk-d-ts-thinkingdisabled-2ffbe2f9) |
| `ThinkingEnabled` | 仅类型 | [sdk.d.ts#ThinkingEnabled](#sdk-sdk-d-ts-thinkingenabled-a57f254b) |
| `tool` | 值／运行时 | [sdk.d.ts#tool](#sdk-sdk-d-ts-tool-0b22cef5) |
| `ToolConfig` | 仅类型 | [sdk.d.ts#ToolConfig](#sdk-sdk-d-ts-toolconfig-89ac4a53) |
| `Transport` | 仅类型 | [sdk.d.ts#Transport](#sdk-sdk-d-ts-transport-db40561d) |
| `USAGE_LIMIT_ERROR_PREFIXES` | 值／运行时 | [sdk.d.ts#USAGE_LIMIT_ERROR_PREFIXES](#sdk-sdk-d-ts-usage_limit_error_prefixes-868ba6db) |
| `USAGE_TRANSITION_PREFIXES` | 值／运行时 | [sdk.d.ts#USAGE_TRANSITION_PREFIXES](#sdk-sdk-d-ts-usage_transition_prefixes-b2040176) |
| `USAGE_WARNING_PREFIXES` | 值／运行时 | [sdk.d.ts#USAGE_WARNING_PREFIXES](#sdk-sdk-d-ts-usage_warning_prefixes-08cc851b) |
| `UserDialogRequest` | 仅类型 | [sdk.d.ts#UserDialogRequest](#sdk-sdk-d-ts-userdialogrequest-dd326f1d) |
| `UserDialogResult` | 仅类型 | [sdk.d.ts#UserDialogResult](#sdk-sdk-d-ts-userdialogresult-7994b840) |
| `UserPromptExpansionHookInput` | 仅类型 | [sdk.d.ts#UserPromptExpansionHookInput](#sdk-sdk-d-ts-userpromptexpansionhookinput-7d96e0c9) |
| `UserPromptExpansionHookSpecificOutput` | 仅类型 | [sdk.d.ts#UserPromptExpansionHookSpecificOutput](#sdk-sdk-d-ts-userpromptexpansionhookspecificoutput-3e0fab8e) |
| `UserPromptSubmitHookInput` | 仅类型 | [sdk.d.ts#UserPromptSubmitHookInput](#sdk-sdk-d-ts-userpromptsubmithookinput-da072957) |
| `UserPromptSubmitHookSpecificOutput` | 仅类型 | [sdk.d.ts#UserPromptSubmitHookSpecificOutput](#sdk-sdk-d-ts-userpromptsubmithookspecificoutput-4a2e0b19) |
| `WarmQuery` | 仅类型 | [sdk.d.ts#WarmQuery](#sdk-sdk-d-ts-warmquery-af86b06c) |
| `WorktreeCreateHookInput` | 仅类型 | [sdk.d.ts#WorktreeCreateHookInput](#sdk-sdk-d-ts-worktreecreatehookinput-cf66fb73) |
| `WorktreeCreateHookSpecificOutput` | 仅类型 | [sdk.d.ts#WorktreeCreateHookSpecificOutput](#sdk-sdk-d-ts-worktreecreatehookspecificoutput-01bd895a) |
| `WorktreeRemoveHookInput` | 仅类型 | [sdk.d.ts#WorktreeRemoveHookInput](#sdk-sdk-d-ts-worktreeremovehookinput-1cf4e356) |

### `./core`

类型文件 `core.d.ts`；运行文件 `./core.mjs`。

/core 的 export type * 不会把未显式导出的运行时函数变成可调用 API；“仅类型”与“值”必须区分。

| 导出名 | 可用形式 | 规范定义 |
| --- | --- | --- |
| `AbortError` | 值／运行时 | [sdk.d.ts#AbortError](#sdk-sdk-d-ts-aborterror-318d84be) |
| `AccountInfo` | 仅类型 | [sdk.d.ts#AccountInfo](#sdk-sdk-d-ts-accountinfo-0fbcbffa) |
| `AgentDefinition` | 仅类型 | [sdk.d.ts#AgentDefinition](#sdk-sdk-d-ts-agentdefinition-d5c7e2a7) |
| `AgentInfo` | 仅类型 | [sdk.d.ts#AgentInfo](#sdk-sdk-d-ts-agentinfo-ebbeee99) |
| `AgentMcpServerSpec` | 仅类型 | [sdk.d.ts#AgentMcpServerSpec](#sdk-sdk-d-ts-agentmcpserverspec-13516fb1) |
| `AnyZodRawShape` | 仅类型 | [sdk.d.ts#AnyZodRawShape](#sdk-sdk-d-ts-anyzodrawshape-72aa2b66) |
| `ApiKeySource` | 仅类型 | [sdk.d.ts#ApiKeySource](#sdk-sdk-d-ts-apikeysource-75a12435) |
| `AsyncHookJSONOutput` | 仅类型 | [sdk.d.ts#AsyncHookJSONOutput](#sdk-sdk-d-ts-asynchookjsonoutput-45cb367b) |
| `BackgroundTaskSummary` | 仅类型 | [sdk.d.ts#BackgroundTaskSummary](#sdk-sdk-d-ts-backgroundtasksummary-3650547f) |
| `BaseHookInput` | 仅类型 | [sdk.d.ts#BaseHookInput](#sdk-sdk-d-ts-basehookinput-2b3faa92) |
| `BaseOutputFormat` | 仅类型 | [sdk.d.ts#BaseOutputFormat](#sdk-sdk-d-ts-baseoutputformat-e31a9ea5) |
| `BUILTIN_TOOL_NAMES` | 值／运行时 | [sdk.d.ts#BUILTIN_TOOL_NAMES](#sdk-sdk-d-ts-builtin_tool_names-8ae07720) |
| `CanUseTool` | 仅类型 | [sdk.d.ts#CanUseTool](#sdk-sdk-d-ts-canusetool-44afe84b) |
| `ClaimOptions` | 仅类型 | [sdk.d.ts#ClaimOptions](#sdk-sdk-d-ts-claimoptions-c2d82895) |
| `ConfigChangeHookInput` | 仅类型 | [sdk.d.ts#ConfigChangeHookInput](#sdk-sdk-d-ts-configchangehookinput-c9cbd673) |
| `ConfigScope` | 仅类型 | [sdk.d.ts#ConfigScope](#sdk-sdk-d-ts-configscope-d7b8f6c9) |
| `createSdkMcpServer` | 值／运行时 | [sdk.d.ts#createSdkMcpServer](#sdk-sdk-d-ts-createsdkmcpserver-a9370416) |
| `CwdChangedHookInput` | 仅类型 | [sdk.d.ts#CwdChangedHookInput](#sdk-sdk-d-ts-cwdchangedhookinput-f764e5be) |
| `CwdChangedHookSpecificOutput` | 仅类型 | [sdk.d.ts#CwdChangedHookSpecificOutput](#sdk-sdk-d-ts-cwdchangedhookspecificoutput-94d28508) |
| `deleteSession` | 值／运行时 | [sdk.d.ts#deleteSession](#sdk-sdk-d-ts-deletesession-8c0ec47b) |
| `DirectoryAddedHookInput` | 仅类型 | [sdk.d.ts#DirectoryAddedHookInput](#sdk-sdk-d-ts-directoryaddedhookinput-41dbd5fd) |
| `EffortLevel` | 仅类型 | [sdk.d.ts#EffortLevel](#sdk-sdk-d-ts-effortlevel-034d501e) |
| `ElicitationHookInput` | 仅类型 | [sdk.d.ts#ElicitationHookInput](#sdk-sdk-d-ts-elicitationhookinput-86f52fec) |
| `ElicitationHookSpecificOutput` | 仅类型 | [sdk.d.ts#ElicitationHookSpecificOutput](#sdk-sdk-d-ts-elicitationhookspecificoutput-c44b606b) |
| `ElicitationRequest` | 仅类型 | [sdk.d.ts#ElicitationRequest](#sdk-sdk-d-ts-elicitationrequest-3bd14d58) |
| `ElicitationResult` | 仅类型 | [sdk.d.ts#ElicitationResult](#sdk-sdk-d-ts-elicitationresult-c52c2dfa) |
| `ElicitationResultHookInput` | 仅类型 | [sdk.d.ts#ElicitationResultHookInput](#sdk-sdk-d-ts-elicitationresulthookinput-8e5e5373) |
| `ElicitationResultHookSpecificOutput` | 仅类型 | [sdk.d.ts#ElicitationResultHookSpecificOutput](#sdk-sdk-d-ts-elicitationresulthookspecificoutput-b964694f) |
| `EXIT_REASONS` | 值／运行时 | [sdk.d.ts#EXIT_REASONS](#sdk-sdk-d-ts-exit_reasons-0378feaf) |
| `ExitReason` | 仅类型 | [sdk.d.ts#ExitReason](#sdk-sdk-d-ts-exitreason-17308c64) |
| `FastModeDisabledReason` | 仅类型 | [sdk.d.ts#FastModeDisabledReason](#sdk-sdk-d-ts-fastmodedisabledreason-aa49a16a) |
| `FastModeState` | 仅类型 | [sdk.d.ts#FastModeState](#sdk-sdk-d-ts-fastmodestate-6ed53ca8) |
| `FileChangedHookInput` | 仅类型 | [sdk.d.ts#FileChangedHookInput](#sdk-sdk-d-ts-filechangedhookinput-509ae4ee) |
| `FileChangedHookSpecificOutput` | 仅类型 | [sdk.d.ts#FileChangedHookSpecificOutput](#sdk-sdk-d-ts-filechangedhookspecificoutput-2ed6fd89) |
| `filterEscalatingDefaultMode` | 值／运行时 | [sdk.d.ts#filterEscalatingDefaultMode](#sdk-sdk-d-ts-filterescalatingdefaultmode-fecad1d6) |
| `foldSessionSummary` | 仅类型 | [sdk.d.ts#foldSessionSummary](#sdk-sdk-d-ts-foldsessionsummary-8390c027) |
| `forkSession` | 仅类型 | [sdk.d.ts#forkSession](#sdk-sdk-d-ts-forksession-26aa0419) |
| `ForkSessionOptions` | 仅类型 | [sdk.d.ts#ForkSessionOptions](#sdk-sdk-d-ts-forksessionoptions-b1a3ab80) |
| `ForkSessionResult` | 仅类型 | [sdk.d.ts#ForkSessionResult](#sdk-sdk-d-ts-forksessionresult-cde54a30) |
| `getSessionInfo` | 仅类型 | [sdk.d.ts#getSessionInfo](#sdk-sdk-d-ts-getsessioninfo-9acaf027) |
| `GetSessionInfoOptions` | 仅类型 | [sdk.d.ts#GetSessionInfoOptions](#sdk-sdk-d-ts-getsessioninfooptions-e9204e4b) |
| `getSessionMessages` | 仅类型 | [sdk.d.ts#getSessionMessages](#sdk-sdk-d-ts-getsessionmessages-493de898) |
| `GetSessionMessagesOptions` | 仅类型 | [sdk.d.ts#GetSessionMessagesOptions](#sdk-sdk-d-ts-getsessionmessagesoptions-2e3f4862) |
| `getSubagentMessages` | 仅类型 | [sdk.d.ts#getSubagentMessages](#sdk-sdk-d-ts-getsubagentmessages-dceaff05) |
| `GetSubagentMessagesOptions` | 仅类型 | [sdk.d.ts#GetSubagentMessagesOptions](#sdk-sdk-d-ts-getsubagentmessagesoptions-f5fa95db) |
| `HOOK_EVENTS` | 值／运行时 | [sdk.d.ts#HOOK_EVENTS](#sdk-sdk-d-ts-hook_events-3bdc0543) |
| `HookCallback` | 仅类型 | [sdk.d.ts#HookCallback](#sdk-sdk-d-ts-hookcallback-730dd8de) |
| `HookCallbackMatcher` | 仅类型 | [sdk.d.ts#HookCallbackMatcher](#sdk-sdk-d-ts-hookcallbackmatcher-270fab30) |
| `HookEvent` | 仅类型 | [sdk.d.ts#HookEvent](#sdk-sdk-d-ts-hookevent-3c325557) |
| `HookInput` | 仅类型 | [sdk.d.ts#HookInput](#sdk-sdk-d-ts-hookinput-f2e9d394) |
| `HookJSONOutput` | 仅类型 | [sdk.d.ts#HookJSONOutput](#sdk-sdk-d-ts-hookjsonoutput-3a599e4c) |
| `HookPermissionDecision` | 仅类型 | [sdk.d.ts#HookPermissionDecision](#sdk-sdk-d-ts-hookpermissiondecision-814678ac) |
| `importSessionToStore` | 仅类型 | [sdk.d.ts#importSessionToStore](#sdk-sdk-d-ts-importsessiontostore-8fc38994) |
| `ImportSessionToStoreOptions` | 仅类型 | [sdk.d.ts#ImportSessionToStoreOptions](#sdk-sdk-d-ts-importsessiontostoreoptions-de8f940b) |
| `InferShape` | 仅类型 | [sdk.d.ts#InferShape](#sdk-sdk-d-ts-infershape-46de5f66) |
| `InMemorySessionStore` | 仅类型 | [sdk.d.ts#InMemorySessionStore](#sdk-sdk-d-ts-inmemorysessionstore-e1ba5ba7) |
| `InstructionsLoadedHookInput` | 仅类型 | [sdk.d.ts#InstructionsLoadedHookInput](#sdk-sdk-d-ts-instructionsloadedhookinput-356ae7ec) |
| `JsonSchemaOutputFormat` | 仅类型 | [sdk.d.ts#JsonSchemaOutputFormat](#sdk-sdk-d-ts-jsonschemaoutputformat-37ff749b) |
| `LEGACY_TOOL_NAME_ALIASES` | 值／运行时 | [sdk.d.ts#LEGACY_TOOL_NAME_ALIASES](#sdk-sdk-d-ts-legacy_tool_name_aliases-3b49dc19) |
| `listSessions` | 仅类型 | [sdk.d.ts#listSessions](#sdk-sdk-d-ts-listsessions-d1ca4abf) |
| `ListSessionsOptions` | 仅类型 | [sdk.d.ts#ListSessionsOptions](#sdk-sdk-d-ts-listsessionsoptions-cbdffa6e) |
| `listSubagents` | 仅类型 | [sdk.d.ts#listSubagents](#sdk-sdk-d-ts-listsubagents-d8450588) |
| `ListSubagentsOptions` | 仅类型 | [sdk.d.ts#ListSubagentsOptions](#sdk-sdk-d-ts-listsubagentsoptions-e8eb7a81) |
| `McpClaudeAIProxyServerConfig` | 仅类型 | [sdk.d.ts#McpClaudeAIProxyServerConfig](#sdk-sdk-d-ts-mcpclaudeaiproxyserverconfig-0a32656f) |
| `McpHttpServerConfig` | 仅类型 | [sdk.d.ts#McpHttpServerConfig](#sdk-sdk-d-ts-mcphttpserverconfig-0f3367a3) |
| `McpSdkServerConfig` | 仅类型 | [sdk.d.ts#McpSdkServerConfig](#sdk-sdk-d-ts-mcpsdkserverconfig-e0629237) |
| `McpSdkServerConfigWithInstance` | 仅类型 | [sdk.d.ts#McpSdkServerConfigWithInstance](#sdk-sdk-d-ts-mcpsdkserverconfigwithinstance-8e357c8f) |
| `McpServerConfig` | 仅类型 | [sdk.d.ts#McpServerConfig](#sdk-sdk-d-ts-mcpserverconfig-200c38c9) |
| `McpServerConfigForProcessTransport` | 仅类型 | [sdk.d.ts#McpServerConfigForProcessTransport](#sdk-sdk-d-ts-mcpserverconfigforprocesstransport-e25b7230) |
| `McpServerProvenance` | 仅类型 | [sdk.d.ts#McpServerProvenance](#sdk-sdk-d-ts-mcpserverprovenance-e443bfb3) |
| `McpServerStatus` | 仅类型 | [sdk.d.ts#McpServerStatus](#sdk-sdk-d-ts-mcpserverstatus-17f44fb9) |
| `McpServerStatusConfig` | 仅类型 | [sdk.d.ts#McpServerStatusConfig](#sdk-sdk-d-ts-mcpserverstatusconfig-3fc7573c) |
| `McpServerToolPolicy` | 仅类型 | [sdk.d.ts#McpServerToolPolicy](#sdk-sdk-d-ts-mcpservertoolpolicy-7a9f3c65) |
| `McpSetServersResult` | 仅类型 | [sdk.d.ts#McpSetServersResult](#sdk-sdk-d-ts-mcpsetserversresult-85433f89) |
| `McpSSEServerConfig` | 仅类型 | [sdk.d.ts#McpSSEServerConfig](#sdk-sdk-d-ts-mcpsseserverconfig-1a3a5ce8) |
| `McpStdioServerConfig` | 仅类型 | [sdk.d.ts#McpStdioServerConfig](#sdk-sdk-d-ts-mcpstdioserverconfig-e2dbf2ea) |
| `MessageDisplayHookInput` | 仅类型 | [sdk.d.ts#MessageDisplayHookInput](#sdk-sdk-d-ts-messagedisplayhookinput-b3af5deb) |
| `MessageDisplayHookSpecificOutput` | 仅类型 | [sdk.d.ts#MessageDisplayHookSpecificOutput](#sdk-sdk-d-ts-messagedisplayhookspecificoutput-30a1abcb) |
| `ModelInfo` | 仅类型 | [sdk.d.ts#ModelInfo](#sdk-sdk-d-ts-modelinfo-61313fe5) |
| `ModelUsage` | 仅类型 | [sdk.d.ts#ModelUsage](#sdk-sdk-d-ts-modelusage-c3845379) |
| `NonNullableUsage` | 仅类型 | [sdk.d.ts#NonNullableUsage](#sdk-sdk-d-ts-nonnullableusage-851bbf76) |
| `NotificationHookInput` | 仅类型 | [sdk.d.ts#NotificationHookInput](#sdk-sdk-d-ts-notificationhookinput-c07aa010) |
| `NotificationHookSpecificOutput` | 仅类型 | [sdk.d.ts#NotificationHookSpecificOutput](#sdk-sdk-d-ts-notificationhookspecificoutput-13f122c8) |
| `OnElicitation` | 仅类型 | [sdk.d.ts#OnElicitation](#sdk-sdk-d-ts-onelicitation-27712e49) |
| `OnUserDialog` | 仅类型 | [sdk.d.ts#OnUserDialog](#sdk-sdk-d-ts-onuserdialog-8aeb56a5) |
| `Options` | 仅类型 | [sdk.d.ts#Options](#sdk-sdk-d-ts-options-c5e7a98f) |
| `ORG_POLICY_LIMIT_PREFIXES` | 值／运行时 | [sdk.d.ts#ORG_POLICY_LIMIT_PREFIXES](#sdk-sdk-d-ts-org_policy_limit_prefixes-780bcf69) |
| `OutputFormat` | 仅类型 | [sdk.d.ts#OutputFormat](#sdk-sdk-d-ts-outputformat-9eb852ee) |
| `OutputFormatType` | 仅类型 | [sdk.d.ts#OutputFormatType](#sdk-sdk-d-ts-outputformattype-6678424c) |
| `PermissionBehavior` | 仅类型 | [sdk.d.ts#PermissionBehavior](#sdk-sdk-d-ts-permissionbehavior-32062bfc) |
| `PermissionDecisionClassification` | 仅类型 | [sdk.d.ts#PermissionDecisionClassification](#sdk-sdk-d-ts-permissiondecisionclassification-30af9e46) |
| `PermissionDeniedHookInput` | 仅类型 | [sdk.d.ts#PermissionDeniedHookInput](#sdk-sdk-d-ts-permissiondeniedhookinput-07dc0c02) |
| `PermissionDeniedHookSpecificOutput` | 仅类型 | [sdk.d.ts#PermissionDeniedHookSpecificOutput](#sdk-sdk-d-ts-permissiondeniedhookspecificoutput-24a82232) |
| `PermissionMode` | 仅类型 | [sdk.d.ts#PermissionMode](#sdk-sdk-d-ts-permissionmode-003db70f) |
| `PermissionRequestHookInput` | 仅类型 | [sdk.d.ts#PermissionRequestHookInput](#sdk-sdk-d-ts-permissionrequesthookinput-a1a2c32e) |
| `PermissionRequestHookSpecificOutput` | 仅类型 | [sdk.d.ts#PermissionRequestHookSpecificOutput](#sdk-sdk-d-ts-permissionrequesthookspecificoutput-048b7880) |
| `PermissionResult` | 仅类型 | [sdk.d.ts#PermissionResult](#sdk-sdk-d-ts-permissionresult-51164f68) |
| `PermissionRuleValue` | 仅类型 | [sdk.d.ts#PermissionRuleValue](#sdk-sdk-d-ts-permissionrulevalue-e0184404) |
| `PermissionUpdate` | 仅类型 | [sdk.d.ts#PermissionUpdate](#sdk-sdk-d-ts-permissionupdate-3b8cf192) |
| `PermissionUpdateDestination` | 仅类型 | [sdk.d.ts#PermissionUpdateDestination](#sdk-sdk-d-ts-permissionupdatedestination-ab420ac1) |
| `PolicySettingsOrigin` | 仅类型 | [sdk.d.ts#PolicySettingsOrigin](#sdk-sdk-d-ts-policysettingsorigin-3102feed) |
| `PostCompactHookInput` | 仅类型 | [sdk.d.ts#PostCompactHookInput](#sdk-sdk-d-ts-postcompacthookinput-b84da314) |
| `PostModelSwitchHookInput` | 仅类型 | [sdk.d.ts#PostModelSwitchHookInput](#sdk-sdk-d-ts-postmodelswitchhookinput-caef921f) |
| `PostModelSwitchHookSpecificOutput` | 仅类型 | [sdk.d.ts#PostModelSwitchHookSpecificOutput](#sdk-sdk-d-ts-postmodelswitchhookspecificoutput-79815c24) |
| `PostToolBatchHookInput` | 仅类型 | [sdk.d.ts#PostToolBatchHookInput](#sdk-sdk-d-ts-posttoolbatchhookinput-96201d05) |
| `PostToolBatchHookSpecificOutput` | 仅类型 | [sdk.d.ts#PostToolBatchHookSpecificOutput](#sdk-sdk-d-ts-posttoolbatchhookspecificoutput-1862b969) |
| `PostToolBatchToolCall` | 仅类型 | [sdk.d.ts#PostToolBatchToolCall](#sdk-sdk-d-ts-posttoolbatchtoolcall-b45c953e) |
| `PostToolUseFailureHookInput` | 仅类型 | [sdk.d.ts#PostToolUseFailureHookInput](#sdk-sdk-d-ts-posttoolusefailurehookinput-e42f8336) |
| `PostToolUseFailureHookSpecificOutput` | 仅类型 | [sdk.d.ts#PostToolUseFailureHookSpecificOutput](#sdk-sdk-d-ts-posttoolusefailurehookspecificoutput-55d64aab) |
| `PostToolUseHookInput` | 仅类型 | [sdk.d.ts#PostToolUseHookInput](#sdk-sdk-d-ts-posttoolusehookinput-4f662934) |
| `PostToolUseHookSpecificOutput` | 仅类型 | [sdk.d.ts#PostToolUseHookSpecificOutput](#sdk-sdk-d-ts-posttoolusehookspecificoutput-c27638c9) |
| `PreCompactHookInput` | 仅类型 | [sdk.d.ts#PreCompactHookInput](#sdk-sdk-d-ts-precompacthookinput-f3209294) |
| `PreModelSwitchHookInput` | 仅类型 | [sdk.d.ts#PreModelSwitchHookInput](#sdk-sdk-d-ts-premodelswitchhookinput-b89b8adb) |
| `PreModelSwitchHookSpecificOutput` | 仅类型 | [sdk.d.ts#PreModelSwitchHookSpecificOutput](#sdk-sdk-d-ts-premodelswitchhookspecificoutput-4d0d5f90) |
| `PreToolUseHookInput` | 仅类型 | [sdk.d.ts#PreToolUseHookInput](#sdk-sdk-d-ts-pretoolusehookinput-5394f7e8) |
| `PreToolUseHookSpecificOutput` | 仅类型 | [sdk.d.ts#PreToolUseHookSpecificOutput](#sdk-sdk-d-ts-pretoolusehookspecificoutput-c2887bfd) |
| `prewarm` | 仅类型 | [sdk.d.ts#prewarm](#sdk-sdk-d-ts-prewarm-25ca5ab6) |
| `ProvenanceEntry` | 仅类型 | [sdk.d.ts#ProvenanceEntry](#sdk-sdk-d-ts-provenanceentry-95695957) |
| `query` | 值／运行时 | [sdk.d.ts#query](#sdk-sdk-d-ts-query-36273e1f) |
| `Query` | 仅类型 | [sdk.d.ts#Query](#sdk-sdk-d-ts-query-821a5016) |
| `renameSession` | 值／运行时 | [sdk.d.ts#renameSession](#sdk-sdk-d-ts-renamesession-d74d9461) |
| `ResolvedSettings` | 仅类型 | [sdk.d.ts#ResolvedSettings](#sdk-sdk-d-ts-resolvedsettings-77903ad8) |
| `ResolvedSettingSource` | 仅类型 | [sdk.d.ts#ResolvedSettingSource](#sdk-sdk-d-ts-resolvedsettingsource-62adc0c6) |
| `resolveSettings` | 值／运行时 | [sdk.d.ts#resolveSettings](#sdk-sdk-d-ts-resolvesettings-3c749f16) |
| `ResolveSettingsOptions` | 仅类型 | [sdk.d.ts#ResolveSettingsOptions](#sdk-sdk-d-ts-resolvesettingsoptions-e363f5fe) |
| `RewindFilesResult` | 仅类型 | [sdk.d.ts#RewindFilesResult](#sdk-sdk-d-ts-rewindfilesresult-f0facf5a) |
| `SandboxCredentialsConfig` | 仅类型 | [sdk.d.ts#SandboxCredentialsConfig](#sdk-sdk-d-ts-sandboxcredentialsconfig-569965d7) |
| `SandboxFilesystemConfig` | 仅类型 | [sdk.d.ts#SandboxFilesystemConfig](#sdk-sdk-d-ts-sandboxfilesystemconfig-02fbe2ac) |
| `SandboxIgnoreViolations` | 仅类型 | [sdk.d.ts#SandboxIgnoreViolations](#sdk-sdk-d-ts-sandboxignoreviolations-700c056d) |
| `SandboxNetworkConfig` | 仅类型 | [sdk.d.ts#SandboxNetworkConfig](#sdk-sdk-d-ts-sandboxnetworkconfig-594d7fc9) |
| `SandboxSettings` | 仅类型 | [sdk.d.ts#SandboxSettings](#sdk-sdk-d-ts-sandboxsettings-d463040e) |
| `SDKActiveGoalMessage` | 仅类型 | [sdk.d.ts#SDKActiveGoalMessage](#sdk-sdk-d-ts-sdkactivegoalmessage-d6587607) |
| `SDKAPIRetryMessage` | 仅类型 | [sdk.d.ts#SDKAPIRetryMessage](#sdk-sdk-d-ts-sdkapiretrymessage-c7274c7a) |
| `SDKAssistantMessage` | 仅类型 | [sdk.d.ts#SDKAssistantMessage](#sdk-sdk-d-ts-sdkassistantmessage-1d0aa1b8) |
| `SDKAssistantMessageError` | 仅类型 | [sdk.d.ts#SDKAssistantMessageError](#sdk-sdk-d-ts-sdkassistantmessageerror-1a2af19c) |
| `SDKAuthStatusMessage` | 仅类型 | [sdk.d.ts#SDKAuthStatusMessage](#sdk-sdk-d-ts-sdkauthstatusmessage-9f35e460) |
| `SDKBackgroundTasksChangedMessage` | 仅类型 | [sdk.d.ts#SDKBackgroundTasksChangedMessage](#sdk-sdk-d-ts-sdkbackgroundtaskschangedmessage-998ee5fc) |
| `SdkBeta` | 仅类型 | [sdk.d.ts#SdkBeta](#sdk-sdk-d-ts-sdkbeta-c713bbe8) |
| `SDKCommandsChangedMessage` | 仅类型 | [sdk.d.ts#SDKCommandsChangedMessage](#sdk-sdk-d-ts-sdkcommandschangedmessage-182b8995) |
| `SDKCompactBoundaryMessage` | 仅类型 | [sdk.d.ts#SDKCompactBoundaryMessage](#sdk-sdk-d-ts-sdkcompactboundarymessage-bf77cb7a) |
| `SDKContextUsage` | 仅类型 | [sdk.d.ts#SDKContextUsage](#sdk-sdk-d-ts-sdkcontextusage-7bbc3a0e) |
| `SDKContextUsageCategory` | 仅类型 | [sdk.d.ts#SDKContextUsageCategory](#sdk-sdk-d-ts-sdkcontextusagecategory-886e15dd) |
| `SDKControlGetContextUsageResponse` | 仅类型 | [sdk.d.ts#SDKControlGetContextUsageResponse](#sdk-sdk-d-ts-sdkcontrolgetcontextusageresponse-2bb6b755) |
| `SDKControlGetUsageResponse` | 仅类型 | [sdk.d.ts#SDKControlGetUsageResponse](#sdk-sdk-d-ts-sdkcontrolgetusageresponse-aa223d14) |
| `SDKControlInitializeResponse` | 仅类型 | [sdk.d.ts#SDKControlInitializeResponse](#sdk-sdk-d-ts-sdkcontrolinitializeresponse-8d045e4b) |
| `SDKControlInterruptResponse` | 仅类型 | [sdk.d.ts#SDKControlInterruptResponse](#sdk-sdk-d-ts-sdkcontrolinterruptresponse-adc51669) |
| `SDKControlListPermissionRulesResponse` | 仅类型 | [sdk.d.ts#SDKControlListPermissionRulesResponse](#sdk-sdk-d-ts-sdkcontrollistpermissionrulesresponse-c2603c0b) |
| `SDKControlMcpReadResourceResponse` | 仅类型 | [sdk.d.ts#SDKControlMcpReadResourceResponse](#sdk-sdk-d-ts-sdkcontrolmcpreadresourceresponse-3c0379f2) |
| `SDKControlPermissionRulesState` | 仅类型 | [sdk.d.ts#SDKControlPermissionRulesState](#sdk-sdk-d-ts-sdkcontrolpermissionrulesstate-37ca78db) |
| `SDKControlReadFileResponse` | 仅类型 | [sdk.d.ts#SDKControlReadFileResponse](#sdk-sdk-d-ts-sdkcontrolreadfileresponse-3290039b) |
| `SDKControlReloadOutputStylesResponse` | 仅类型 | [sdk.d.ts#SDKControlReloadOutputStylesResponse](#sdk-sdk-d-ts-sdkcontrolreloadoutputstylesresponse-dad5fb4d) |
| `SDKControlReloadPluginsResponse` | 仅类型 | [sdk.d.ts#SDKControlReloadPluginsResponse](#sdk-sdk-d-ts-sdkcontrolreloadpluginsresponse-bf5216ca) |
| `SDKControlReloadSkillsResponse` | 仅类型 | [sdk.d.ts#SDKControlReloadSkillsResponse](#sdk-sdk-d-ts-sdkcontrolreloadskillsresponse-102daecf) |
| `SDKControlRequest` | 仅类型 | [sdk.d.ts#SDKControlRequest](#sdk-sdk-d-ts-sdkcontrolrequest-f6284abd) |
| `SDKControlRequestProgressMessage` | 仅类型 | [sdk.d.ts#SDKControlRequestProgressMessage](#sdk-sdk-d-ts-sdkcontrolrequestprogressmessage-c03bf55f) |
| `SDKControlResponse` | 仅类型 | [sdk.d.ts#SDKControlResponse](#sdk-sdk-d-ts-sdkcontrolresponse-3decc99a) |
| `SDKConversationResetMessage` | 仅类型 | [sdk.d.ts#SDKConversationResetMessage](#sdk-sdk-d-ts-sdkconversationresetmessage-63b4dce9) |
| `SDKDeferredToolUse` | 仅类型 | [sdk.d.ts#SDKDeferredToolUse](#sdk-sdk-d-ts-sdkdeferredtooluse-b8dbafde) |
| `SDKElicitationCompleteMessage` | 仅类型 | [sdk.d.ts#SDKElicitationCompleteMessage](#sdk-sdk-d-ts-sdkelicitationcompletemessage-38c05aad) |
| `SDKFilesPersistedEvent` | 仅类型 | [sdk.d.ts#SDKFilesPersistedEvent](#sdk-sdk-d-ts-sdkfilespersistedevent-3da13a3a) |
| `SDKHookProgressMessage` | 仅类型 | [sdk.d.ts#SDKHookProgressMessage](#sdk-sdk-d-ts-sdkhookprogressmessage-6e8bfcdd) |
| `SDKHookResponseMessage` | 仅类型 | [sdk.d.ts#SDKHookResponseMessage](#sdk-sdk-d-ts-sdkhookresponsemessage-0f0ea465) |
| `SDKHookStartedMessage` | 仅类型 | [sdk.d.ts#SDKHookStartedMessage](#sdk-sdk-d-ts-sdkhookstartedmessage-6dbbcb90) |
| `SDKInformationalMessage` | 仅类型 | [sdk.d.ts#SDKInformationalMessage](#sdk-sdk-d-ts-sdkinformationalmessage-60abf41a) |
| `SDKLocalCommandOutputMessage` | 仅类型 | [sdk.d.ts#SDKLocalCommandOutputMessage](#sdk-sdk-d-ts-sdklocalcommandoutputmessage-4ae7c94d) |
| `SDKMcpResourceLink` | 仅类型 | [sdk.d.ts#SDKMcpResourceLink](#sdk-sdk-d-ts-sdkmcpresourcelink-97ddb9d5) |
| `SdkMcpToolDefinition` | 仅类型 | [sdk.d.ts#SdkMcpToolDefinition](#sdk-sdk-d-ts-sdkmcptooldefinition-20066522) |
| `SDKMemoryRecallMessage` | 仅类型 | [sdk.d.ts#SDKMemoryRecallMessage](#sdk-sdk-d-ts-sdkmemoryrecallmessage-ca1dffca) |
| `SDKMessage` | 仅类型 | [sdk.d.ts#SDKMessage](#sdk-sdk-d-ts-sdkmessage-3015da62) |
| `SDKMessageOrigin` | 仅类型 | [sdk.d.ts#SDKMessageOrigin](#sdk-sdk-d-ts-sdkmessageorigin-fdf812b8) |
| `SDKMirrorErrorMessage` | 仅类型 | [sdk.d.ts#SDKMirrorErrorMessage](#sdk-sdk-d-ts-sdkmirrorerrormessage-2ba53083) |
| `SDKModelRefusalFallbackMessage` | 仅类型 | [sdk.d.ts#SDKModelRefusalFallbackMessage](#sdk-sdk-d-ts-sdkmodelrefusalfallbackmessage-79341d43) |
| `SDKModelRefusalNoFallbackMessage` | 仅类型 | [sdk.d.ts#SDKModelRefusalNoFallbackMessage](#sdk-sdk-d-ts-sdkmodelrefusalnofallbackmessage-d2ad9a89) |
| `SDKNotificationMessage` | 仅类型 | [sdk.d.ts#SDKNotificationMessage](#sdk-sdk-d-ts-sdknotificationmessage-b600fc71) |
| `SDKPartialAssistantMessage` | 仅类型 | [sdk.d.ts#SDKPartialAssistantMessage](#sdk-sdk-d-ts-sdkpartialassistantmessage-08766cac) |
| `SDKPermissionDenial` | 仅类型 | [sdk.d.ts#SDKPermissionDenial](#sdk-sdk-d-ts-sdkpermissiondenial-8b22be70) |
| `SDKPermissionDeniedMessage` | 仅类型 | [sdk.d.ts#SDKPermissionDeniedMessage](#sdk-sdk-d-ts-sdkpermissiondeniedmessage-2bb21b2d) |
| `SDKPermissionRuleDescription` | 仅类型 | [sdk.d.ts#SDKPermissionRuleDescription](#sdk-sdk-d-ts-sdkpermissionruledescription-9d632069) |
| `SDKPermissionRuleEntry` | 仅类型 | [sdk.d.ts#SDKPermissionRuleEntry](#sdk-sdk-d-ts-sdkpermissionruleentry-23440002) |
| `SDKPermissionWorkspaceDirectory` | 仅类型 | [sdk.d.ts#SDKPermissionWorkspaceDirectory](#sdk-sdk-d-ts-sdkpermissionworkspacedirectory-23dde2bf) |
| `SdkPluginConfig` | 仅类型 | [sdk.d.ts#SdkPluginConfig](#sdk-sdk-d-ts-sdkpluginconfig-2d519290) |
| `SDKPluginInstallMessage` | 仅类型 | [sdk.d.ts#SDKPluginInstallMessage](#sdk-sdk-d-ts-sdkplugininstallmessage-050ff509) |
| `SDKPromptSuggestionMessage` | 仅类型 | [sdk.d.ts#SDKPromptSuggestionMessage](#sdk-sdk-d-ts-sdkpromptsuggestionmessage-96cc5c7d) |
| `SDKRateLimitEvent` | 仅类型 | [sdk.d.ts#SDKRateLimitEvent](#sdk-sdk-d-ts-sdkratelimitevent-ec373980) |
| `SDKRateLimitInfo` | 仅类型 | [sdk.d.ts#SDKRateLimitInfo](#sdk-sdk-d-ts-sdkratelimitinfo-f5483a54) |
| `SDKResultError` | 仅类型 | [sdk.d.ts#SDKResultError](#sdk-sdk-d-ts-sdkresulterror-36e15985) |
| `SDKResultMessage` | 仅类型 | [sdk.d.ts#SDKResultMessage](#sdk-sdk-d-ts-sdkresultmessage-b99c679e) |
| `SDKResultSuccess` | 仅类型 | [sdk.d.ts#SDKResultSuccess](#sdk-sdk-d-ts-sdkresultsuccess-ff93f7c3) |
| `SDKSessionInfo` | 仅类型 | [sdk.d.ts#SDKSessionInfo](#sdk-sdk-d-ts-sdksessioninfo-d6734da3) |
| `SDKSessionStateChangedMessage` | 仅类型 | [sdk.d.ts#SDKSessionStateChangedMessage](#sdk-sdk-d-ts-sdksessionstatechangedmessage-e1654577) |
| `SDKSettingsParseError` | 仅类型 | [sdk.d.ts#SDKSettingsParseError](#sdk-sdk-d-ts-sdksettingsparseerror-fe827861) |
| `SDKStartupFailureReason` | 仅类型 | [sdk.d.ts#SDKStartupFailureReason](#sdk-sdk-d-ts-sdkstartupfailurereason-1f2495b7) |
| `SDKStatus` | 仅类型 | [sdk.d.ts#SDKStatus](#sdk-sdk-d-ts-sdkstatus-6494bd34) |
| `SDKStatusMessage` | 仅类型 | [sdk.d.ts#SDKStatusMessage](#sdk-sdk-d-ts-sdkstatusmessage-626f7de2) |
| `SDKSystemMessage` | 仅类型 | [sdk.d.ts#SDKSystemMessage](#sdk-sdk-d-ts-sdksystemmessage-eac9518d) |
| `SDKTaskNotificationMessage` | 仅类型 | [sdk.d.ts#SDKTaskNotificationMessage](#sdk-sdk-d-ts-sdktasknotificationmessage-6906fb85) |
| `SDKTaskProgressMessage` | 仅类型 | [sdk.d.ts#SDKTaskProgressMessage](#sdk-sdk-d-ts-sdktaskprogressmessage-02f17608) |
| `SDKTaskStartedMessage` | 仅类型 | [sdk.d.ts#SDKTaskStartedMessage](#sdk-sdk-d-ts-sdktaskstartedmessage-d569a864) |
| `SDKTaskUpdatedMessage` | 仅类型 | [sdk.d.ts#SDKTaskUpdatedMessage](#sdk-sdk-d-ts-sdktaskupdatedmessage-a3528790) |
| `SDKThinkingTokensMessage` | 仅类型 | [sdk.d.ts#SDKThinkingTokensMessage](#sdk-sdk-d-ts-sdkthinkingtokensmessage-9882e23a) |
| `SDKToolProgressMessage` | 仅类型 | [sdk.d.ts#SDKToolProgressMessage](#sdk-sdk-d-ts-sdktoolprogressmessage-b96a0d90) |
| `SDKToolUseSummaryMessage` | 仅类型 | [sdk.d.ts#SDKToolUseSummaryMessage](#sdk-sdk-d-ts-sdktoolusesummarymessage-efdb3640) |
| `SDKUsageReport` | 仅类型 | [sdk.d.ts#SDKUsageReport](#sdk-sdk-d-ts-sdkusagereport-4f7cc591) |
| `SDKUserMessage` | 仅类型 | [sdk.d.ts#SDKUserMessage](#sdk-sdk-d-ts-sdkusermessage-f53a2da7) |
| `SDKUserMessageReplay` | 仅类型 | [sdk.d.ts#SDKUserMessageReplay](#sdk-sdk-d-ts-sdkusermessagereplay-4547f296) |
| `SDKWorkerShuttingDownMessage` | 仅类型 | [sdk.d.ts#SDKWorkerShuttingDownMessage](#sdk-sdk-d-ts-sdkworkershuttingdownmessage-b0182715) |
| `SessionCronSummary` | 仅类型 | [sdk.d.ts#SessionCronSummary](#sdk-sdk-d-ts-sessioncronsummary-c0f9867c) |
| `SessionEndHookInput` | 仅类型 | [sdk.d.ts#SessionEndHookInput](#sdk-sdk-d-ts-sessionendhookinput-d5b47a21) |
| `SessionKey` | 仅类型 | [sdk.d.ts#SessionKey](#sdk-sdk-d-ts-sessionkey-b06a3f38) |
| `SessionMessage` | 仅类型 | [sdk.d.ts#SessionMessage](#sdk-sdk-d-ts-sessionmessage-b285ad78) |
| `SessionMutationOptions` | 仅类型 | [sdk.d.ts#SessionMutationOptions](#sdk-sdk-d-ts-sessionmutationoptions-ea7fe697) |
| `SessionStartHookInput` | 仅类型 | [sdk.d.ts#SessionStartHookInput](#sdk-sdk-d-ts-sessionstarthookinput-650863e1) |
| `SessionStartHookSpecificOutput` | 仅类型 | [sdk.d.ts#SessionStartHookSpecificOutput](#sdk-sdk-d-ts-sessionstarthookspecificoutput-44e453b7) |
| `SessionStore` | 仅类型 | [sdk.d.ts#SessionStore](#sdk-sdk-d-ts-sessionstore-0f4b7560) |
| `SessionStoreEntry` | 仅类型 | [sdk.d.ts#SessionStoreEntry](#sdk-sdk-d-ts-sessionstoreentry-64df08fd) |
| `SessionStoreFlush` | 仅类型 | [sdk.d.ts#SessionStoreFlush](#sdk-sdk-d-ts-sessionstoreflush-616562e7) |
| `SessionSummaryEntry` | 仅类型 | [sdk.d.ts#SessionSummaryEntry](#sdk-sdk-d-ts-sessionsummaryentry-9408f219) |
| `Settings` | 仅类型 | [sdk.d.ts#Settings](#sdk-sdk-d-ts-settings-b00f9d36) |
| `SettingSource` | 仅类型 | [sdk.d.ts#SettingSource](#sdk-sdk-d-ts-settingsource-a52b09cd) |
| `SetupHookInput` | 仅类型 | [sdk.d.ts#SetupHookInput](#sdk-sdk-d-ts-setuphookinput-0e252c0c) |
| `SetupHookSpecificOutput` | 仅类型 | [sdk.d.ts#SetupHookSpecificOutput](#sdk-sdk-d-ts-setuphookspecificoutput-985a5c2c) |
| `SlashCommand` | 仅类型 | [sdk.d.ts#SlashCommand](#sdk-sdk-d-ts-slashcommand-debfce6b) |
| `SpareProcess` | 仅类型 | [sdk.d.ts#SpareProcess](#sdk-sdk-d-ts-spareprocess-12472bc7) |
| `SpawnedProcess` | 仅类型 | [sdk.d.ts#SpawnedProcess](#sdk-sdk-d-ts-spawnedprocess-21d98d21) |
| `SpawnOptions` | 仅类型 | [sdk.d.ts#SpawnOptions](#sdk-sdk-d-ts-spawnoptions-43fbe2b7) |
| `startup` | 值／运行时 | [sdk.d.ts#startup](#sdk-sdk-d-ts-startup-c051b967) |
| `StopFailureHookInput` | 仅类型 | [sdk.d.ts#StopFailureHookInput](#sdk-sdk-d-ts-stopfailurehookinput-d8c82ce1) |
| `StopHookInput` | 仅类型 | [sdk.d.ts#StopHookInput](#sdk-sdk-d-ts-stophookinput-bd997134) |
| `StopHookSpecificOutput` | 仅类型 | [sdk.d.ts#StopHookSpecificOutput](#sdk-sdk-d-ts-stophookspecificoutput-35b8197b) |
| `SubagentStartHookInput` | 仅类型 | [sdk.d.ts#SubagentStartHookInput](#sdk-sdk-d-ts-subagentstarthookinput-e0980d54) |
| `SubagentStartHookSpecificOutput` | 仅类型 | [sdk.d.ts#SubagentStartHookSpecificOutput](#sdk-sdk-d-ts-subagentstarthookspecificoutput-48a6224b) |
| `SubagentStopHookInput` | 仅类型 | [sdk.d.ts#SubagentStopHookInput](#sdk-sdk-d-ts-subagentstophookinput-6226c5c1) |
| `SubagentStopHookSpecificOutput` | 仅类型 | [sdk.d.ts#SubagentStopHookSpecificOutput](#sdk-sdk-d-ts-subagentstophookspecificoutput-0537598b) |
| `SyncHookJSONOutput` | 仅类型 | [sdk.d.ts#SyncHookJSONOutput](#sdk-sdk-d-ts-synchookjsonoutput-1ae634b0) |
| `SYSTEM_PROMPT_DYNAMIC_BOUNDARY` | 值／运行时 | [sdk.d.ts#SYSTEM_PROMPT_DYNAMIC_BOUNDARY](#sdk-sdk-d-ts-system_prompt_dynamic_boundary-1fd415e6) |
| `tagSession` | 值／运行时 | [sdk.d.ts#tagSession](#sdk-sdk-d-ts-tagsession-f53f3607) |
| `TaskCompletedHookInput` | 仅类型 | [sdk.d.ts#TaskCompletedHookInput](#sdk-sdk-d-ts-taskcompletedhookinput-55e38c64) |
| `TaskCreatedHookInput` | 仅类型 | [sdk.d.ts#TaskCreatedHookInput](#sdk-sdk-d-ts-taskcreatedhookinput-b4a2497d) |
| `TeammateIdleHookInput` | 仅类型 | [sdk.d.ts#TeammateIdleHookInput](#sdk-sdk-d-ts-teammateidlehookinput-299adffd) |
| `TerminalReason` | 仅类型 | [sdk.d.ts#TerminalReason](#sdk-sdk-d-ts-terminalreason-005c31eb) |
| `ThinkingAdaptive` | 仅类型 | [sdk.d.ts#ThinkingAdaptive](#sdk-sdk-d-ts-thinkingadaptive-91099145) |
| `ThinkingConfig` | 仅类型 | [sdk.d.ts#ThinkingConfig](#sdk-sdk-d-ts-thinkingconfig-e1ea4d94) |
| `ThinkingDisabled` | 仅类型 | [sdk.d.ts#ThinkingDisabled](#sdk-sdk-d-ts-thinkingdisabled-2ffbe2f9) |
| `ThinkingEnabled` | 仅类型 | [sdk.d.ts#ThinkingEnabled](#sdk-sdk-d-ts-thinkingenabled-a57f254b) |
| `tool` | 值／运行时 | [sdk.d.ts#tool](#sdk-sdk-d-ts-tool-0b22cef5) |
| `ToolConfig` | 仅类型 | [sdk.d.ts#ToolConfig](#sdk-sdk-d-ts-toolconfig-89ac4a53) |
| `Transport` | 仅类型 | [sdk.d.ts#Transport](#sdk-sdk-d-ts-transport-db40561d) |
| `USAGE_LIMIT_ERROR_PREFIXES` | 值／运行时 | [sdk.d.ts#USAGE_LIMIT_ERROR_PREFIXES](#sdk-sdk-d-ts-usage_limit_error_prefixes-868ba6db) |
| `USAGE_TRANSITION_PREFIXES` | 值／运行时 | [sdk.d.ts#USAGE_TRANSITION_PREFIXES](#sdk-sdk-d-ts-usage_transition_prefixes-b2040176) |
| `USAGE_WARNING_PREFIXES` | 值／运行时 | [sdk.d.ts#USAGE_WARNING_PREFIXES](#sdk-sdk-d-ts-usage_warning_prefixes-08cc851b) |
| `UserDialogRequest` | 仅类型 | [sdk.d.ts#UserDialogRequest](#sdk-sdk-d-ts-userdialogrequest-dd326f1d) |
| `UserDialogResult` | 仅类型 | [sdk.d.ts#UserDialogResult](#sdk-sdk-d-ts-userdialogresult-7994b840) |
| `UserPromptExpansionHookInput` | 仅类型 | [sdk.d.ts#UserPromptExpansionHookInput](#sdk-sdk-d-ts-userpromptexpansionhookinput-7d96e0c9) |
| `UserPromptExpansionHookSpecificOutput` | 仅类型 | [sdk.d.ts#UserPromptExpansionHookSpecificOutput](#sdk-sdk-d-ts-userpromptexpansionhookspecificoutput-3e0fab8e) |
| `UserPromptSubmitHookInput` | 仅类型 | [sdk.d.ts#UserPromptSubmitHookInput](#sdk-sdk-d-ts-userpromptsubmithookinput-da072957) |
| `UserPromptSubmitHookSpecificOutput` | 仅类型 | [sdk.d.ts#UserPromptSubmitHookSpecificOutput](#sdk-sdk-d-ts-userpromptsubmithookspecificoutput-4a2e0b19) |
| `WarmQuery` | 仅类型 | [sdk.d.ts#WarmQuery](#sdk-sdk-d-ts-warmquery-af86b06c) |
| `WorktreeCreateHookInput` | 仅类型 | [sdk.d.ts#WorktreeCreateHookInput](#sdk-sdk-d-ts-worktreecreatehookinput-cf66fb73) |
| `WorktreeCreateHookSpecificOutput` | 仅类型 | [sdk.d.ts#WorktreeCreateHookSpecificOutput](#sdk-sdk-d-ts-worktreecreatehookspecificoutput-01bd895a) |
| `WorktreeRemoveHookInput` | 仅类型 | [sdk.d.ts#WorktreeRemoveHookInput](#sdk-sdk-d-ts-worktreeremovehookinput-1cf4e356) |

### `./extract`

类型文件 `extractFromBunfs.d.ts`；运行文件 `./extractFromBunfs.js`。

| 导出名 | 可用形式 | 规范定义 |
| --- | --- | --- |
| `extractFromBunfs` | 值／运行时 | [extractFromBunfs.d.ts#extractFromBunfs](#sdk-extractfrombunfs-d-ts-extractfrombunfs-d2837e44) |

### `./browser`

类型文件 `browser-sdk.d.ts`；运行文件 `./browser-sdk.js`。

| 导出名 | 可用形式 | 规范定义 |
| --- | --- | --- |
| `AuthMessage` | 仅类型 | [browser-sdk.d.ts#AuthMessage](#sdk-browser-sdk-d-ts-authmessage-ca586263) |
| `BrowserQueryOptions` | 仅类型 | [browser-sdk.d.ts#BrowserQueryOptions](#sdk-browser-sdk-d-ts-browserqueryoptions-0f5f79e2) |
| `CanUseTool` | 仅类型 | [sdk.d.ts#CanUseTool](#sdk-sdk-d-ts-canusetool-44afe84b) |
| `createSdkMcpServer` | 值／运行时 | [sdk.d.ts#createSdkMcpServer](#sdk-sdk-d-ts-createsdkmcpserver-a9370416) |
| `ElicitationRequest` | 仅类型 | [sdk.d.ts#ElicitationRequest](#sdk-sdk-d-ts-elicitationrequest-3bd14d58) |
| `ElicitationResult` | 仅类型 | [sdk.d.ts#ElicitationResult](#sdk-sdk-d-ts-elicitationresult-c52c2dfa) |
| `G4_TEXT_ENVELOPE_ARM_PORTED` | 值／运行时 | [browser-sdk.d.ts#G4_TEXT_ENVELOPE_ARM_PORTED](#sdk-browser-sdk-d-ts-g4_text_envelope_arm_ported-7406695d) |
| `getCcrEvent` | 值／运行时 | [browser-sdk.d.ts#getCcrEvent](#sdk-browser-sdk-d-ts-getccrevent-bdef4a39) |
| `getSseDropCounts` | 值／运行时 | [browser-sdk.d.ts#getSseDropCounts](#sdk-browser-sdk-d-ts-getssedropcounts-f4bdcb58) |
| `getSseLastSequenceNum` | 值／运行时 | [browser-sdk.d.ts#getSseLastSequenceNum](#sdk-browser-sdk-d-ts-getsselastsequencenum-92d2f0f4) |
| `HookCallbackMatcher` | 仅类型 | [sdk.d.ts#HookCallbackMatcher](#sdk-sdk-d-ts-hookcallbackmatcher-270fab30) |
| `HookEvent` | 仅类型 | [sdk.d.ts#HookEvent](#sdk-sdk-d-ts-hookevent-3c325557) |
| `McpSdkServerConfigWithInstance` | 仅类型 | [sdk.d.ts#McpSdkServerConfigWithInstance](#sdk-sdk-d-ts-mcpsdkserverconfigwithinstance-8e357c8f) |
| `McpServerConfig` | 仅类型 | [sdk.d.ts#McpServerConfig](#sdk-sdk-d-ts-mcpserverconfig-200c38c9) |
| `OAuthCredential` | 仅类型 | [browser-sdk.d.ts#OAuthCredential](#sdk-browser-sdk-d-ts-oauthcredential-13517ea8) |
| `OnElicitation` | 仅类型 | [sdk.d.ts#OnElicitation](#sdk-sdk-d-ts-onelicitation-27712e49) |
| `OnUserDialog` | 仅类型 | [sdk.d.ts#OnUserDialog](#sdk-sdk-d-ts-onuserdialog-8aeb56a5) |
| `query` | 值／运行时 | [browser-sdk.d.ts#query](#sdk-browser-sdk-d-ts-query-2735ca33) |
| `Query` | 仅类型 | [sdk.d.ts#Query](#sdk-sdk-d-ts-query-821a5016) |
| `resumeSseStream` | 值／运行时 | [browser-sdk.d.ts#resumeSseStream](#sdk-browser-sdk-d-ts-resumessestream-db9de34e) |
| `SDKAssistantMessage` | 仅类型 | [sdk.d.ts#SDKAssistantMessage](#sdk-sdk-d-ts-sdkassistantmessage-1d0aa1b8) |
| `SDKMessage` | 仅类型 | [sdk.d.ts#SDKMessage](#sdk-sdk-d-ts-sdkmessage-3015da62) |
| `SDKResultMessage` | 仅类型 | [sdk.d.ts#SDKResultMessage](#sdk-sdk-d-ts-sdkresultmessage-b99c679e) |
| `SDKSystemMessage` | 仅类型 | [sdk.d.ts#SDKSystemMessage](#sdk-sdk-d-ts-sdksystemmessage-eac9518d) |
| `SDKUserMessage` | 仅类型 | [sdk.d.ts#SDKUserMessage](#sdk-sdk-d-ts-sdkusermessage-f53a2da7) |
| `SSEOptions` | 仅类型 | [browser-sdk.d.ts#SSEOptions](#sdk-browser-sdk-d-ts-sseoptions-32c3b221) |
| `suspendSseStream` | 值／运行时 | [browser-sdk.d.ts#suspendSseStream](#sdk-browser-sdk-d-ts-suspendssestream-7daff45e) |
| `tool` | 值／运行时 | [sdk.d.ts#tool](#sdk-sdk-d-ts-tool-0b22cef5) |
| `UserDialogRequest` | 仅类型 | [sdk.d.ts#UserDialogRequest](#sdk-sdk-d-ts-userdialogrequest-dd326f1d) |
| `UserDialogResult` | 仅类型 | [sdk.d.ts#UserDialogResult](#sdk-sdk-d-ts-userdialogresult-7994b840) |
| `WebSocketOptions` | 仅类型 | [browser-sdk.d.ts#WebSocketOptions](#sdk-browser-sdk-d-ts-websocketoptions-12999666) |

### `./bridge`

类型文件 `bridge.d.ts`；运行文件 `./bridge.mjs`。

| 导出名 | 可用形式 | 规范定义 |
| --- | --- | --- |
| `attachBridgeSession` | 值／运行时 | [bridge.d.ts#attachBridgeSession](#sdk-bridge-d-ts-attachbridgesession-a329cab4) |
| `AttachBridgeSessionOptions` | 仅类型 | [bridge.d.ts#AttachBridgeSessionOptions](#sdk-bridge-d-ts-attachbridgesessionoptions-4cd22d33) |
| `BranchDropLogDedup` | 仅类型 | [bridge.d.ts#BranchDropLogDedup](#sdk-bridge-d-ts-branchdroplogdedup-e525d696) |
| `BridgeSessionHandle` | 仅类型 | [bridge.d.ts#BridgeSessionHandle](#sdk-bridge-d-ts-bridgesessionhandle-24ff2c34) |
| `CodeSessionGitContext` | 仅类型 | [bridge.d.ts#CodeSessionGitContext](#sdk-bridge-d-ts-codesessiongitcontext-3aae6a93) |
| `createCodeSession` | 值／运行时 | [bridge.d.ts#createCodeSession](#sdk-bridge-d-ts-createcodesession-0ca9e1f2) |
| `CreateSessionFailure` | 仅类型 | [bridge.d.ts#CreateSessionFailure](#sdk-bridge-d-ts-createsessionfailure-caabea99) |
| `CredentialsFailure` | 仅类型 | [bridge.d.ts#CredentialsFailure](#sdk-bridge-d-ts-credentialsfailure-c68f97cf) |
| `CredentialsRejection` | 仅类型 | [bridge.d.ts#CredentialsRejection](#sdk-bridge-d-ts-credentialsrejection-e5e8caff) |
| `fetchRemoteCredentials` | 值／运行时 | [bridge.d.ts#fetchRemoteCredentials](#sdk-bridge-d-ts-fetchremotecredentials-24381593) |
| `isCreateSessionFailure` | 值／运行时 | [bridge.d.ts#isCreateSessionFailure](#sdk-bridge-d-ts-iscreatesessionfailure-31130854) |
| `isCredentialsFailure` | 值／运行时 | [bridge.d.ts#isCredentialsFailure](#sdk-bridge-d-ts-iscredentialsfailure-d5a493fa) |
| `isCredentialsRejection` | 值／运行时 | [bridge.d.ts#isCredentialsRejection](#sdk-bridge-d-ts-iscredentialsrejection-4637ec7b) |
| `RemoteCredentials` | 仅类型 | [bridge.d.ts#RemoteCredentials](#sdk-bridge-d-ts-remotecredentials-410df9ed) |
| `SessionState` | 仅类型 | [bridge.d.ts#SessionState](#sdk-bridge-d-ts-sessionstate-314298a5) |

### `./sdk-tools`

类型文件 `sdk-tools.d.ts`；运行文件 无（仅类型入口）。

| 导出名 | 可用形式 | 规范定义 |
| --- | --- | --- |
| `AgentInput` | 仅类型 | [sdk-tools.d.ts#AgentInput](#sdk-sdk-tools-d-ts-agentinput-7b9be38f) |
| `AgentOutput` | 仅类型 | [sdk-tools.d.ts#AgentOutput](#sdk-sdk-tools-d-ts-agentoutput-28769ae3) |
| `ArtifactInput` | 仅类型 | [sdk-tools.d.ts#ArtifactInput](#sdk-sdk-tools-d-ts-artifactinput-f4b04d2d) |
| `ArtifactOutput` | 仅类型 | [sdk-tools.d.ts#ArtifactOutput](#sdk-sdk-tools-d-ts-artifactoutput-8fcade96) |
| `AskUserQuestionInput` | 仅类型 | [sdk-tools.d.ts#AskUserQuestionInput](#sdk-sdk-tools-d-ts-askuserquestioninput-7e7c8ede) |
| `AskUserQuestionOutput` | 仅类型 | [sdk-tools.d.ts#AskUserQuestionOutput](#sdk-sdk-tools-d-ts-askuserquestionoutput-58000442) |
| `BashInput` | 仅类型 | [sdk-tools.d.ts#BashInput](#sdk-sdk-tools-d-ts-bashinput-df64f72e) |
| `BashOutput` | 仅类型 | [sdk-tools.d.ts#BashOutput](#sdk-sdk-tools-d-ts-bashoutput-c4dbcaaf) |
| `ClaudeDesignInput` | 仅类型 | [sdk-tools.d.ts#ClaudeDesignInput](#sdk-sdk-tools-d-ts-claudedesigninput-52d1a4ec) |
| `ClaudeDesignOutput` | 仅类型 | [sdk-tools.d.ts#ClaudeDesignOutput](#sdk-sdk-tools-d-ts-claudedesignoutput-f3558ea5) |
| `CronCreateInput` | 仅类型 | [sdk-tools.d.ts#CronCreateInput](#sdk-sdk-tools-d-ts-croncreateinput-186b2536) |
| `CronCreateOutput` | 仅类型 | [sdk-tools.d.ts#CronCreateOutput](#sdk-sdk-tools-d-ts-croncreateoutput-7df41fca) |
| `CronDeleteInput` | 仅类型 | [sdk-tools.d.ts#CronDeleteInput](#sdk-sdk-tools-d-ts-crondeleteinput-1ac8dea2) |
| `CronDeleteOutput` | 仅类型 | [sdk-tools.d.ts#CronDeleteOutput](#sdk-sdk-tools-d-ts-crondeleteoutput-656c9d8f) |
| `CronListInput` | 仅类型 | [sdk-tools.d.ts#CronListInput](#sdk-sdk-tools-d-ts-cronlistinput-01de967e) |
| `CronListOutput` | 仅类型 | [sdk-tools.d.ts#CronListOutput](#sdk-sdk-tools-d-ts-cronlistoutput-c22e2e5b) |
| `EnterPlanModeInput` | 仅类型 | [sdk-tools.d.ts#EnterPlanModeInput](#sdk-sdk-tools-d-ts-enterplanmodeinput-27a57151) |
| `EnterPlanModeOutput` | 仅类型 | [sdk-tools.d.ts#EnterPlanModeOutput](#sdk-sdk-tools-d-ts-enterplanmodeoutput-9bbcaefe) |
| `EnterWorktreeInput` | 仅类型 | [sdk-tools.d.ts#EnterWorktreeInput](#sdk-sdk-tools-d-ts-enterworktreeinput-97fdd859) |
| `EnterWorktreeOutput` | 仅类型 | [sdk-tools.d.ts#EnterWorktreeOutput](#sdk-sdk-tools-d-ts-enterworktreeoutput-f1790fd3) |
| `ExitPlanModeInput` | 仅类型 | [sdk-tools.d.ts#ExitPlanModeInput](#sdk-sdk-tools-d-ts-exitplanmodeinput-2542cc9c) |
| `ExitPlanModeOutput` | 仅类型 | [sdk-tools.d.ts#ExitPlanModeOutput](#sdk-sdk-tools-d-ts-exitplanmodeoutput-2b6f4258) |
| `ExitWorktreeInput` | 仅类型 | [sdk-tools.d.ts#ExitWorktreeInput](#sdk-sdk-tools-d-ts-exitworktreeinput-1899aa1c) |
| `ExitWorktreeOutput` | 仅类型 | [sdk-tools.d.ts#ExitWorktreeOutput](#sdk-sdk-tools-d-ts-exitworktreeoutput-a8fc0ff1) |
| `FileEditInput` | 仅类型 | [sdk-tools.d.ts#FileEditInput](#sdk-sdk-tools-d-ts-fileeditinput-60f83d20) |
| `FileEditOutput` | 仅类型 | [sdk-tools.d.ts#FileEditOutput](#sdk-sdk-tools-d-ts-fileeditoutput-79ad4f17) |
| `FileReadInput` | 仅类型 | [sdk-tools.d.ts#FileReadInput](#sdk-sdk-tools-d-ts-filereadinput-47707b15) |
| `FileReadOutput` | 仅类型 | [sdk-tools.d.ts#FileReadOutput](#sdk-sdk-tools-d-ts-filereadoutput-f100b836) |
| `FileWriteInput` | 仅类型 | [sdk-tools.d.ts#FileWriteInput](#sdk-sdk-tools-d-ts-filewriteinput-6266d114) |
| `FileWriteOutput` | 仅类型 | [sdk-tools.d.ts#FileWriteOutput](#sdk-sdk-tools-d-ts-filewriteoutput-552613b6) |
| `GlobInput` | 仅类型 | [sdk-tools.d.ts#GlobInput](#sdk-sdk-tools-d-ts-globinput-07e878e3) |
| `GlobOutput` | 仅类型 | [sdk-tools.d.ts#GlobOutput](#sdk-sdk-tools-d-ts-globoutput-a64e0041) |
| `GrepInput` | 仅类型 | [sdk-tools.d.ts#GrepInput](#sdk-sdk-tools-d-ts-grepinput-b8ce2233) |
| `GrepOutput` | 仅类型 | [sdk-tools.d.ts#GrepOutput](#sdk-sdk-tools-d-ts-grepoutput-cbc25541) |
| `ListMcpResourcesInput` | 仅类型 | [sdk-tools.d.ts#ListMcpResourcesInput](#sdk-sdk-tools-d-ts-listmcpresourcesinput-2c017e4d) |
| `ListMcpResourcesOutput` | 仅类型 | [sdk-tools.d.ts#ListMcpResourcesOutput](#sdk-sdk-tools-d-ts-listmcpresourcesoutput-c7c14304) |
| `McpInput` | 仅类型 | [sdk-tools.d.ts#McpInput](#sdk-sdk-tools-d-ts-mcpinput-8d39c1cb) |
| `McpOutput` | 仅类型 | [sdk-tools.d.ts#McpOutput](#sdk-sdk-tools-d-ts-mcpoutput-4e3c6ced) |
| `MonitorInput` | 仅类型 | [sdk-tools.d.ts#MonitorInput](#sdk-sdk-tools-d-ts-monitorinput-62ca008b) |
| `MonitorOutput` | 仅类型 | [sdk-tools.d.ts#MonitorOutput](#sdk-sdk-tools-d-ts-monitoroutput-080a5491) |
| `NotebookEditInput` | 仅类型 | [sdk-tools.d.ts#NotebookEditInput](#sdk-sdk-tools-d-ts-notebookeditinput-b9d9281a) |
| `NotebookEditOutput` | 仅类型 | [sdk-tools.d.ts#NotebookEditOutput](#sdk-sdk-tools-d-ts-notebookeditoutput-65690323) |
| `OfferChromeSetupInput` | 仅类型 | [sdk-tools.d.ts#OfferChromeSetupInput](#sdk-sdk-tools-d-ts-offerchromesetupinput-bfc47b91) |
| `OfferChromeSetupOutput` | 仅类型 | [sdk-tools.d.ts#OfferChromeSetupOutput](#sdk-sdk-tools-d-ts-offerchromesetupoutput-903a6ed2) |
| `ProjectsInput` | 仅类型 | [sdk-tools.d.ts#ProjectsInput](#sdk-sdk-tools-d-ts-projectsinput-40836538) |
| `ProjectsOutput` | 仅类型 | [sdk-tools.d.ts#ProjectsOutput](#sdk-sdk-tools-d-ts-projectsoutput-7eee074f) |
| `ProposeGoalInput` | 仅类型 | [sdk-tools.d.ts#ProposeGoalInput](#sdk-sdk-tools-d-ts-proposegoalinput-ad84bad2) |
| `ProposeGoalOutput` | 仅类型 | [sdk-tools.d.ts#ProposeGoalOutput](#sdk-sdk-tools-d-ts-proposegoaloutput-e3f16c45) |
| `ProposeSkillsInput` | 仅类型 | [sdk-tools.d.ts#ProposeSkillsInput](#sdk-sdk-tools-d-ts-proposeskillsinput-2bd38f6a) |
| `ProposeSkillsOutput` | 仅类型 | [sdk-tools.d.ts#ProposeSkillsOutput](#sdk-sdk-tools-d-ts-proposeskillsoutput-70005e84) |
| `PushNotificationInput` | 仅类型 | [sdk-tools.d.ts#PushNotificationInput](#sdk-sdk-tools-d-ts-pushnotificationinput-e505c43e) |
| `PushNotificationOutput` | 仅类型 | [sdk-tools.d.ts#PushNotificationOutput](#sdk-sdk-tools-d-ts-pushnotificationoutput-85ad69a3) |
| `ReadMcpResourceDirInput` | 仅类型 | [sdk-tools.d.ts#ReadMcpResourceDirInput](#sdk-sdk-tools-d-ts-readmcpresourcedirinput-4dee3e97) |
| `ReadMcpResourceDirOutput` | 仅类型 | [sdk-tools.d.ts#ReadMcpResourceDirOutput](#sdk-sdk-tools-d-ts-readmcpresourcediroutput-cc08a28e) |
| `ReadMcpResourceInput` | 仅类型 | [sdk-tools.d.ts#ReadMcpResourceInput](#sdk-sdk-tools-d-ts-readmcpresourceinput-383d26ef) |
| `ReadMcpResourceOutput` | 仅类型 | [sdk-tools.d.ts#ReadMcpResourceOutput](#sdk-sdk-tools-d-ts-readmcpresourceoutput-85def0a6) |
| `ReadNotificationsInput` | 仅类型 | [sdk-tools.d.ts#ReadNotificationsInput](#sdk-sdk-tools-d-ts-readnotificationsinput-13e19e68) |
| `ReadNotificationsOutput` | 仅类型 | [sdk-tools.d.ts#ReadNotificationsOutput](#sdk-sdk-tools-d-ts-readnotificationsoutput-4b73ee9b) |
| `RefreshMcpToolsInput` | 仅类型 | [sdk-tools.d.ts#RefreshMcpToolsInput](#sdk-sdk-tools-d-ts-refreshmcptoolsinput-c6836941) |
| `RefreshMcpToolsOutput` | 仅类型 | [sdk-tools.d.ts#RefreshMcpToolsOutput](#sdk-sdk-tools-d-ts-refreshmcptoolsoutput-2e4b10aa) |
| `RemoteTriggerInput` | 仅类型 | [sdk-tools.d.ts#RemoteTriggerInput](#sdk-sdk-tools-d-ts-remotetriggerinput-4e7cac8c) |
| `RemoteTriggerOutput` | 仅类型 | [sdk-tools.d.ts#RemoteTriggerOutput](#sdk-sdk-tools-d-ts-remotetriggeroutput-673c21a2) |
| `ReportFindingsInput` | 仅类型 | [sdk-tools.d.ts#ReportFindingsInput](#sdk-sdk-tools-d-ts-reportfindingsinput-2527ffbe) |
| `ReportFindingsOutput` | 仅类型 | [sdk-tools.d.ts#ReportFindingsOutput](#sdk-sdk-tools-d-ts-reportfindingsoutput-7d610c6f) |
| `ScheduleWakeupInput` | 仅类型 | [sdk-tools.d.ts#ScheduleWakeupInput](#sdk-sdk-tools-d-ts-schedulewakeupinput-65e040cb) |
| `ScheduleWakeupOutput` | 仅类型 | [sdk-tools.d.ts#ScheduleWakeupOutput](#sdk-sdk-tools-d-ts-schedulewakeupoutput-3cc347bc) |
| `SendFeedbackInput` | 仅类型 | [sdk-tools.d.ts#SendFeedbackInput](#sdk-sdk-tools-d-ts-sendfeedbackinput-73ec6383) |
| `SendFeedbackOutput` | 仅类型 | [sdk-tools.d.ts#SendFeedbackOutput](#sdk-sdk-tools-d-ts-sendfeedbackoutput-c38c3c78) |
| `ShowOnboardingRolePickerInput` | 仅类型 | [sdk-tools.d.ts#ShowOnboardingRolePickerInput](#sdk-sdk-tools-d-ts-showonboardingrolepickerinput-e88a9aac) |
| `ShowOnboardingRolePickerOutput` | 仅类型 | [sdk-tools.d.ts#ShowOnboardingRolePickerOutput](#sdk-sdk-tools-d-ts-showonboardingrolepickeroutput-72098285) |
| `TaskCreateInput` | 仅类型 | [sdk-tools.d.ts#TaskCreateInput](#sdk-sdk-tools-d-ts-taskcreateinput-2a4ef18e) |
| `TaskCreateOutput` | 仅类型 | [sdk-tools.d.ts#TaskCreateOutput](#sdk-sdk-tools-d-ts-taskcreateoutput-efad7915) |
| `TaskGetInput` | 仅类型 | [sdk-tools.d.ts#TaskGetInput](#sdk-sdk-tools-d-ts-taskgetinput-123816ed) |
| `TaskGetOutput` | 仅类型 | [sdk-tools.d.ts#TaskGetOutput](#sdk-sdk-tools-d-ts-taskgetoutput-d6e6da59) |
| `TaskListInput` | 仅类型 | [sdk-tools.d.ts#TaskListInput](#sdk-sdk-tools-d-ts-tasklistinput-b0a5fc0c) |
| `TaskListOutput` | 仅类型 | [sdk-tools.d.ts#TaskListOutput](#sdk-sdk-tools-d-ts-tasklistoutput-392bbf68) |
| `TaskStopInput` | 仅类型 | [sdk-tools.d.ts#TaskStopInput](#sdk-sdk-tools-d-ts-taskstopinput-e358bc96) |
| `TaskStopOutput` | 仅类型 | [sdk-tools.d.ts#TaskStopOutput](#sdk-sdk-tools-d-ts-taskstopoutput-3a694067) |
| `TaskUpdateInput` | 仅类型 | [sdk-tools.d.ts#TaskUpdateInput](#sdk-sdk-tools-d-ts-taskupdateinput-283a4ec8) |
| `TaskUpdateOutput` | 仅类型 | [sdk-tools.d.ts#TaskUpdateOutput](#sdk-sdk-tools-d-ts-taskupdateoutput-3b2d9d17) |
| `TodoWriteInput` | 仅类型 | [sdk-tools.d.ts#TodoWriteInput](#sdk-sdk-tools-d-ts-todowriteinput-dbab091e) |
| `TodoWriteOutput` | 仅类型 | [sdk-tools.d.ts#TodoWriteOutput](#sdk-sdk-tools-d-ts-todowriteoutput-b419e629) |
| `ToolInputSchemas` | 仅类型 | [sdk-tools.d.ts#ToolInputSchemas](#sdk-sdk-tools-d-ts-toolinputschemas-7af13e49) |
| `ToolOutputSchemas` | 仅类型 | [sdk-tools.d.ts#ToolOutputSchemas](#sdk-sdk-tools-d-ts-tooloutputschemas-918f5f0a) |
| `WebFetchInput` | 仅类型 | [sdk-tools.d.ts#WebFetchInput](#sdk-sdk-tools-d-ts-webfetchinput-66ee8679) |
| `WebFetchOutput` | 仅类型 | [sdk-tools.d.ts#WebFetchOutput](#sdk-sdk-tools-d-ts-webfetchoutput-e50fd04c) |
| `WebSearchInput` | 仅类型 | [sdk-tools.d.ts#WebSearchInput](#sdk-sdk-tools-d-ts-websearchinput-c1833515) |
| `WebSearchOutput` | 仅类型 | [sdk-tools.d.ts#WebSearchOutput](#sdk-sdk-tools-d-ts-websearchoutput-d1705762) |
| `WorkflowInput` | 仅类型 | [sdk-tools.d.ts#WorkflowInput](#sdk-sdk-tools-d-ts-workflowinput-51e02ac3) |
| `WorkflowOutput` | 仅类型 | [sdk-tools.d.ts#WorkflowOutput](#sdk-sdk-tools-d-ts-workflowoutput-e31308c3) |

### `./sdk-tools.js`

类型文件 `sdk-tools.d.ts`；运行文件 无（仅类型入口）。

| 导出名 | 可用形式 | 规范定义 |
| --- | --- | --- |
| `AgentInput` | 仅类型 | [sdk-tools.d.ts#AgentInput](#sdk-sdk-tools-d-ts-agentinput-7b9be38f) |
| `AgentOutput` | 仅类型 | [sdk-tools.d.ts#AgentOutput](#sdk-sdk-tools-d-ts-agentoutput-28769ae3) |
| `ArtifactInput` | 仅类型 | [sdk-tools.d.ts#ArtifactInput](#sdk-sdk-tools-d-ts-artifactinput-f4b04d2d) |
| `ArtifactOutput` | 仅类型 | [sdk-tools.d.ts#ArtifactOutput](#sdk-sdk-tools-d-ts-artifactoutput-8fcade96) |
| `AskUserQuestionInput` | 仅类型 | [sdk-tools.d.ts#AskUserQuestionInput](#sdk-sdk-tools-d-ts-askuserquestioninput-7e7c8ede) |
| `AskUserQuestionOutput` | 仅类型 | [sdk-tools.d.ts#AskUserQuestionOutput](#sdk-sdk-tools-d-ts-askuserquestionoutput-58000442) |
| `BashInput` | 仅类型 | [sdk-tools.d.ts#BashInput](#sdk-sdk-tools-d-ts-bashinput-df64f72e) |
| `BashOutput` | 仅类型 | [sdk-tools.d.ts#BashOutput](#sdk-sdk-tools-d-ts-bashoutput-c4dbcaaf) |
| `ClaudeDesignInput` | 仅类型 | [sdk-tools.d.ts#ClaudeDesignInput](#sdk-sdk-tools-d-ts-claudedesigninput-52d1a4ec) |
| `ClaudeDesignOutput` | 仅类型 | [sdk-tools.d.ts#ClaudeDesignOutput](#sdk-sdk-tools-d-ts-claudedesignoutput-f3558ea5) |
| `CronCreateInput` | 仅类型 | [sdk-tools.d.ts#CronCreateInput](#sdk-sdk-tools-d-ts-croncreateinput-186b2536) |
| `CronCreateOutput` | 仅类型 | [sdk-tools.d.ts#CronCreateOutput](#sdk-sdk-tools-d-ts-croncreateoutput-7df41fca) |
| `CronDeleteInput` | 仅类型 | [sdk-tools.d.ts#CronDeleteInput](#sdk-sdk-tools-d-ts-crondeleteinput-1ac8dea2) |
| `CronDeleteOutput` | 仅类型 | [sdk-tools.d.ts#CronDeleteOutput](#sdk-sdk-tools-d-ts-crondeleteoutput-656c9d8f) |
| `CronListInput` | 仅类型 | [sdk-tools.d.ts#CronListInput](#sdk-sdk-tools-d-ts-cronlistinput-01de967e) |
| `CronListOutput` | 仅类型 | [sdk-tools.d.ts#CronListOutput](#sdk-sdk-tools-d-ts-cronlistoutput-c22e2e5b) |
| `EnterPlanModeInput` | 仅类型 | [sdk-tools.d.ts#EnterPlanModeInput](#sdk-sdk-tools-d-ts-enterplanmodeinput-27a57151) |
| `EnterPlanModeOutput` | 仅类型 | [sdk-tools.d.ts#EnterPlanModeOutput](#sdk-sdk-tools-d-ts-enterplanmodeoutput-9bbcaefe) |
| `EnterWorktreeInput` | 仅类型 | [sdk-tools.d.ts#EnterWorktreeInput](#sdk-sdk-tools-d-ts-enterworktreeinput-97fdd859) |
| `EnterWorktreeOutput` | 仅类型 | [sdk-tools.d.ts#EnterWorktreeOutput](#sdk-sdk-tools-d-ts-enterworktreeoutput-f1790fd3) |
| `ExitPlanModeInput` | 仅类型 | [sdk-tools.d.ts#ExitPlanModeInput](#sdk-sdk-tools-d-ts-exitplanmodeinput-2542cc9c) |
| `ExitPlanModeOutput` | 仅类型 | [sdk-tools.d.ts#ExitPlanModeOutput](#sdk-sdk-tools-d-ts-exitplanmodeoutput-2b6f4258) |
| `ExitWorktreeInput` | 仅类型 | [sdk-tools.d.ts#ExitWorktreeInput](#sdk-sdk-tools-d-ts-exitworktreeinput-1899aa1c) |
| `ExitWorktreeOutput` | 仅类型 | [sdk-tools.d.ts#ExitWorktreeOutput](#sdk-sdk-tools-d-ts-exitworktreeoutput-a8fc0ff1) |
| `FileEditInput` | 仅类型 | [sdk-tools.d.ts#FileEditInput](#sdk-sdk-tools-d-ts-fileeditinput-60f83d20) |
| `FileEditOutput` | 仅类型 | [sdk-tools.d.ts#FileEditOutput](#sdk-sdk-tools-d-ts-fileeditoutput-79ad4f17) |
| `FileReadInput` | 仅类型 | [sdk-tools.d.ts#FileReadInput](#sdk-sdk-tools-d-ts-filereadinput-47707b15) |
| `FileReadOutput` | 仅类型 | [sdk-tools.d.ts#FileReadOutput](#sdk-sdk-tools-d-ts-filereadoutput-f100b836) |
| `FileWriteInput` | 仅类型 | [sdk-tools.d.ts#FileWriteInput](#sdk-sdk-tools-d-ts-filewriteinput-6266d114) |
| `FileWriteOutput` | 仅类型 | [sdk-tools.d.ts#FileWriteOutput](#sdk-sdk-tools-d-ts-filewriteoutput-552613b6) |
| `GlobInput` | 仅类型 | [sdk-tools.d.ts#GlobInput](#sdk-sdk-tools-d-ts-globinput-07e878e3) |
| `GlobOutput` | 仅类型 | [sdk-tools.d.ts#GlobOutput](#sdk-sdk-tools-d-ts-globoutput-a64e0041) |
| `GrepInput` | 仅类型 | [sdk-tools.d.ts#GrepInput](#sdk-sdk-tools-d-ts-grepinput-b8ce2233) |
| `GrepOutput` | 仅类型 | [sdk-tools.d.ts#GrepOutput](#sdk-sdk-tools-d-ts-grepoutput-cbc25541) |
| `ListMcpResourcesInput` | 仅类型 | [sdk-tools.d.ts#ListMcpResourcesInput](#sdk-sdk-tools-d-ts-listmcpresourcesinput-2c017e4d) |
| `ListMcpResourcesOutput` | 仅类型 | [sdk-tools.d.ts#ListMcpResourcesOutput](#sdk-sdk-tools-d-ts-listmcpresourcesoutput-c7c14304) |
| `McpInput` | 仅类型 | [sdk-tools.d.ts#McpInput](#sdk-sdk-tools-d-ts-mcpinput-8d39c1cb) |
| `McpOutput` | 仅类型 | [sdk-tools.d.ts#McpOutput](#sdk-sdk-tools-d-ts-mcpoutput-4e3c6ced) |
| `MonitorInput` | 仅类型 | [sdk-tools.d.ts#MonitorInput](#sdk-sdk-tools-d-ts-monitorinput-62ca008b) |
| `MonitorOutput` | 仅类型 | [sdk-tools.d.ts#MonitorOutput](#sdk-sdk-tools-d-ts-monitoroutput-080a5491) |
| `NotebookEditInput` | 仅类型 | [sdk-tools.d.ts#NotebookEditInput](#sdk-sdk-tools-d-ts-notebookeditinput-b9d9281a) |
| `NotebookEditOutput` | 仅类型 | [sdk-tools.d.ts#NotebookEditOutput](#sdk-sdk-tools-d-ts-notebookeditoutput-65690323) |
| `OfferChromeSetupInput` | 仅类型 | [sdk-tools.d.ts#OfferChromeSetupInput](#sdk-sdk-tools-d-ts-offerchromesetupinput-bfc47b91) |
| `OfferChromeSetupOutput` | 仅类型 | [sdk-tools.d.ts#OfferChromeSetupOutput](#sdk-sdk-tools-d-ts-offerchromesetupoutput-903a6ed2) |
| `ProjectsInput` | 仅类型 | [sdk-tools.d.ts#ProjectsInput](#sdk-sdk-tools-d-ts-projectsinput-40836538) |
| `ProjectsOutput` | 仅类型 | [sdk-tools.d.ts#ProjectsOutput](#sdk-sdk-tools-d-ts-projectsoutput-7eee074f) |
| `ProposeGoalInput` | 仅类型 | [sdk-tools.d.ts#ProposeGoalInput](#sdk-sdk-tools-d-ts-proposegoalinput-ad84bad2) |
| `ProposeGoalOutput` | 仅类型 | [sdk-tools.d.ts#ProposeGoalOutput](#sdk-sdk-tools-d-ts-proposegoaloutput-e3f16c45) |
| `ProposeSkillsInput` | 仅类型 | [sdk-tools.d.ts#ProposeSkillsInput](#sdk-sdk-tools-d-ts-proposeskillsinput-2bd38f6a) |
| `ProposeSkillsOutput` | 仅类型 | [sdk-tools.d.ts#ProposeSkillsOutput](#sdk-sdk-tools-d-ts-proposeskillsoutput-70005e84) |
| `PushNotificationInput` | 仅类型 | [sdk-tools.d.ts#PushNotificationInput](#sdk-sdk-tools-d-ts-pushnotificationinput-e505c43e) |
| `PushNotificationOutput` | 仅类型 | [sdk-tools.d.ts#PushNotificationOutput](#sdk-sdk-tools-d-ts-pushnotificationoutput-85ad69a3) |
| `ReadMcpResourceDirInput` | 仅类型 | [sdk-tools.d.ts#ReadMcpResourceDirInput](#sdk-sdk-tools-d-ts-readmcpresourcedirinput-4dee3e97) |
| `ReadMcpResourceDirOutput` | 仅类型 | [sdk-tools.d.ts#ReadMcpResourceDirOutput](#sdk-sdk-tools-d-ts-readmcpresourcediroutput-cc08a28e) |
| `ReadMcpResourceInput` | 仅类型 | [sdk-tools.d.ts#ReadMcpResourceInput](#sdk-sdk-tools-d-ts-readmcpresourceinput-383d26ef) |
| `ReadMcpResourceOutput` | 仅类型 | [sdk-tools.d.ts#ReadMcpResourceOutput](#sdk-sdk-tools-d-ts-readmcpresourceoutput-85def0a6) |
| `ReadNotificationsInput` | 仅类型 | [sdk-tools.d.ts#ReadNotificationsInput](#sdk-sdk-tools-d-ts-readnotificationsinput-13e19e68) |
| `ReadNotificationsOutput` | 仅类型 | [sdk-tools.d.ts#ReadNotificationsOutput](#sdk-sdk-tools-d-ts-readnotificationsoutput-4b73ee9b) |
| `RefreshMcpToolsInput` | 仅类型 | [sdk-tools.d.ts#RefreshMcpToolsInput](#sdk-sdk-tools-d-ts-refreshmcptoolsinput-c6836941) |
| `RefreshMcpToolsOutput` | 仅类型 | [sdk-tools.d.ts#RefreshMcpToolsOutput](#sdk-sdk-tools-d-ts-refreshmcptoolsoutput-2e4b10aa) |
| `RemoteTriggerInput` | 仅类型 | [sdk-tools.d.ts#RemoteTriggerInput](#sdk-sdk-tools-d-ts-remotetriggerinput-4e7cac8c) |
| `RemoteTriggerOutput` | 仅类型 | [sdk-tools.d.ts#RemoteTriggerOutput](#sdk-sdk-tools-d-ts-remotetriggeroutput-673c21a2) |
| `ReportFindingsInput` | 仅类型 | [sdk-tools.d.ts#ReportFindingsInput](#sdk-sdk-tools-d-ts-reportfindingsinput-2527ffbe) |
| `ReportFindingsOutput` | 仅类型 | [sdk-tools.d.ts#ReportFindingsOutput](#sdk-sdk-tools-d-ts-reportfindingsoutput-7d610c6f) |
| `ScheduleWakeupInput` | 仅类型 | [sdk-tools.d.ts#ScheduleWakeupInput](#sdk-sdk-tools-d-ts-schedulewakeupinput-65e040cb) |
| `ScheduleWakeupOutput` | 仅类型 | [sdk-tools.d.ts#ScheduleWakeupOutput](#sdk-sdk-tools-d-ts-schedulewakeupoutput-3cc347bc) |
| `SendFeedbackInput` | 仅类型 | [sdk-tools.d.ts#SendFeedbackInput](#sdk-sdk-tools-d-ts-sendfeedbackinput-73ec6383) |
| `SendFeedbackOutput` | 仅类型 | [sdk-tools.d.ts#SendFeedbackOutput](#sdk-sdk-tools-d-ts-sendfeedbackoutput-c38c3c78) |
| `ShowOnboardingRolePickerInput` | 仅类型 | [sdk-tools.d.ts#ShowOnboardingRolePickerInput](#sdk-sdk-tools-d-ts-showonboardingrolepickerinput-e88a9aac) |
| `ShowOnboardingRolePickerOutput` | 仅类型 | [sdk-tools.d.ts#ShowOnboardingRolePickerOutput](#sdk-sdk-tools-d-ts-showonboardingrolepickeroutput-72098285) |
| `TaskCreateInput` | 仅类型 | [sdk-tools.d.ts#TaskCreateInput](#sdk-sdk-tools-d-ts-taskcreateinput-2a4ef18e) |
| `TaskCreateOutput` | 仅类型 | [sdk-tools.d.ts#TaskCreateOutput](#sdk-sdk-tools-d-ts-taskcreateoutput-efad7915) |
| `TaskGetInput` | 仅类型 | [sdk-tools.d.ts#TaskGetInput](#sdk-sdk-tools-d-ts-taskgetinput-123816ed) |
| `TaskGetOutput` | 仅类型 | [sdk-tools.d.ts#TaskGetOutput](#sdk-sdk-tools-d-ts-taskgetoutput-d6e6da59) |
| `TaskListInput` | 仅类型 | [sdk-tools.d.ts#TaskListInput](#sdk-sdk-tools-d-ts-tasklistinput-b0a5fc0c) |
| `TaskListOutput` | 仅类型 | [sdk-tools.d.ts#TaskListOutput](#sdk-sdk-tools-d-ts-tasklistoutput-392bbf68) |
| `TaskStopInput` | 仅类型 | [sdk-tools.d.ts#TaskStopInput](#sdk-sdk-tools-d-ts-taskstopinput-e358bc96) |
| `TaskStopOutput` | 仅类型 | [sdk-tools.d.ts#TaskStopOutput](#sdk-sdk-tools-d-ts-taskstopoutput-3a694067) |
| `TaskUpdateInput` | 仅类型 | [sdk-tools.d.ts#TaskUpdateInput](#sdk-sdk-tools-d-ts-taskupdateinput-283a4ec8) |
| `TaskUpdateOutput` | 仅类型 | [sdk-tools.d.ts#TaskUpdateOutput](#sdk-sdk-tools-d-ts-taskupdateoutput-3b2d9d17) |
| `TodoWriteInput` | 仅类型 | [sdk-tools.d.ts#TodoWriteInput](#sdk-sdk-tools-d-ts-todowriteinput-dbab091e) |
| `TodoWriteOutput` | 仅类型 | [sdk-tools.d.ts#TodoWriteOutput](#sdk-sdk-tools-d-ts-todowriteoutput-b419e629) |
| `ToolInputSchemas` | 仅类型 | [sdk-tools.d.ts#ToolInputSchemas](#sdk-sdk-tools-d-ts-toolinputschemas-7af13e49) |
| `ToolOutputSchemas` | 仅类型 | [sdk-tools.d.ts#ToolOutputSchemas](#sdk-sdk-tools-d-ts-tooloutputschemas-918f5f0a) |
| `WebFetchInput` | 仅类型 | [sdk-tools.d.ts#WebFetchInput](#sdk-sdk-tools-d-ts-webfetchinput-66ee8679) |
| `WebFetchOutput` | 仅类型 | [sdk-tools.d.ts#WebFetchOutput](#sdk-sdk-tools-d-ts-webfetchoutput-e50fd04c) |
| `WebSearchInput` | 仅类型 | [sdk-tools.d.ts#WebSearchInput](#sdk-sdk-tools-d-ts-websearchinput-c1833515) |
| `WebSearchOutput` | 仅类型 | [sdk-tools.d.ts#WebSearchOutput](#sdk-sdk-tools-d-ts-websearchoutput-d1705762) |
| `WorkflowInput` | 仅类型 | [sdk-tools.d.ts#WorkflowInput](#sdk-sdk-tools-d-ts-workflowinput-51e02ac3) |
| `WorkflowOutput` | 仅类型 | [sdk-tools.d.ts#WorkflowOutput](#sdk-sdk-tools-d-ts-workflowoutput-e31308c3) |

## 公共导出定义

<a id="sdk-bridge-d-ts-attachbridgesession-a329cab4"></a>

### `bridge.d.ts#attachBridgeSession`

接入远程会话的工作端传输。。alpha。来源：[`bridge.d.ts:254`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L254)。

```ts
attachBridgeSession(opts: AttachBridgeSessionOptions): Promise<BridgeSessionHandle>
```

<a id="sdk-bridge-d-ts-attachbridgesessionoptions-4cd22d33"></a>

### `bridge.d.ts#AttachBridgeSessionOptions`

会话读取、分支或恢复。alpha。来源：[`bridge.d.ts:100`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L100)。

```ts
type AttachBridgeSessionOptions = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `sessionId` | `sessionId: string` | 指定 UUID；计划值不是已创建成功的证据。 | [`bridge.d.ts:105`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L105) |
| `ingressToken` | `ingressToken: string` | 类型字段／方法；按签名使用 | [`bridge.d.ts:107`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L107) |
| `apiBaseUrl` | `apiBaseUrl: string` | 类型字段／方法；按签名使用 | [`bridge.d.ts:109`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L109) |
| `epoch` | `epoch?: number` | 类型字段／方法；按签名使用 | [`bridge.d.ts:116`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L116) |
| `initialSequenceNum` | `initialSequenceNum?: number` | 类型字段／方法；按签名使用 | [`bridge.d.ts:123`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L123) |
| `heartbeatIntervalMs` | `heartbeatIntervalMs?: number` | 类型字段／方法；按签名使用 | [`bridge.d.ts:128`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L128) |
| `outboundOnly` | `outboundOnly?: boolean` | 类型字段／方法；按签名使用 | [`bridge.d.ts:137`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L137) |
| `claudeCodeVersion` | `claudeCodeVersion?: string` | 类型字段／方法；按签名使用 | [`bridge.d.ts:144`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L144) |
| `onInboundMessage` | `onInboundMessage?: (msg: SDKMessage) => void \| Promise<void>` | 类型字段／方法；按签名使用 | [`bridge.d.ts:150`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L150) |
| `onPermissionResponse` | `onPermissionResponse?: (res: SDKControlResponse) => boolean \| void` | 类型字段／方法；按签名使用 | [`bridge.d.ts:157`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L157) |
| `onInterrupt` | `onInterrupt?: () => void` | 类型字段／方法；按签名使用 | [`bridge.d.ts:159`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L159) |
| `onStopTask` | `onStopTask?: (taskId: string) => Promise<void>` | 类型字段／方法；按签名使用 | [`bridge.d.ts:171`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L171) |
| `onBackgroundTasks` | `onBackgroundTasks?: (toolUseId: string \| undefined) => boolean \| Promise<boolean>` | 类型字段／方法；按签名使用 | [`bridge.d.ts:181`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L181) |
| `onSetModel` | `onSetModel?: (model: string \| undefined) => {…} \| {…} \| void \| Promise<{…} \| {…}>` | 类型字段／方法；按签名使用 | [`bridge.d.ts:182`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L182) |
| `onSetModel.return<union:0>.ok` | `ok: true` | 类型字段／方法；按签名使用 | [`bridge.d.ts:183`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L183) |
| `onSetModel.return<union:0>.notices` | `notices?: string[]` | 类型字段／方法；按签名使用 | [`bridge.d.ts:184`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L184) |
| `onSetModel.return<union:1>.ok` | `ok: false` | 类型字段／方法；按签名使用 | [`bridge.d.ts:186`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L186) |
| `onSetModel.return<union:1>.error` | `error: string` | 类型字段／方法；按签名使用 | [`bridge.d.ts:187`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L187) |
| `onSetModel.return<union:3><arg:0><union:0>.ok` | `ok: true` | 类型字段／方法；按签名使用 | [`bridge.d.ts:189`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L189) |
| `onSetModel.return<union:3><arg:0><union:0>.notices` | `notices?: string[]` | 类型字段／方法；按签名使用 | [`bridge.d.ts:190`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L190) |
| `onSetModel.return<union:3><arg:0><union:1>.ok` | `ok: false` | 类型字段／方法；按签名使用 | [`bridge.d.ts:192`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L192) |
| `onSetModel.return<union:3><arg:0><union:1>.error` | `error: string` | 类型字段／方法；按签名使用 | [`bridge.d.ts:193`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L193) |
| `onSetMaxThinkingTokens` | `onSetMaxThinkingTokens?: (tokens: number \| null \| undefined, thinkingDisplay?: 'summarized' \| 'omitted' \| 'highlights' \| null) => {…} \| {…} \| void \| Promise<{…} \| {…} \| void>` | 类型字段／方法；按签名使用 | [`bridge.d.ts:195`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L195) |
| `onSetMaxThinkingTokens.return<union:0>.ok` | `ok: true` | 类型字段／方法；按签名使用 | [`bridge.d.ts:196`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L196) |
| `onSetMaxThinkingTokens.return<union:1>.ok` | `ok: false` | 类型字段／方法；按签名使用 | [`bridge.d.ts:198`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L198) |
| `onSetMaxThinkingTokens.return<union:1>.error` | `error: string` | 类型字段／方法；按签名使用 | [`bridge.d.ts:199`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L199) |
| `onSetMaxThinkingTokens.return<union:3><arg:0><union:0>.ok` | `ok: true` | 类型字段／方法；按签名使用 | [`bridge.d.ts:201`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L201) |
| `onSetMaxThinkingTokens.return<union:3><arg:0><union:1>.ok` | `ok: false` | 类型字段／方法；按签名使用 | [`bridge.d.ts:203`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L203) |
| `onSetMaxThinkingTokens.return<union:3><arg:0><union:1>.error` | `error: string` | 类型字段／方法；按签名使用 | [`bridge.d.ts:204`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L204) |
| `onSetPermissionMode` | `onSetPermissionMode?: (mode: PermissionMode) => {…} \| {…}` | 类型字段／方法；按签名使用 | [`bridge.d.ts:212`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L212) |
| `onSetPermissionMode.return<union:0>.ok` | `ok: true` | 类型字段／方法；按签名使用 | [`bridge.d.ts:213`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L213) |
| `onSetPermissionMode.return<union:1>.ok` | `ok: false` | 类型字段／方法；按签名使用 | [`bridge.d.ts:215`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L215) |
| `onSetPermissionMode.return<union:1>.error` | `error: string` | 类型字段／方法；按签名使用 | [`bridge.d.ts:216`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L216) |
| `onRenameSession` | `onRenameSession?: (title: string) => {…} \| {…}` | 类型字段／方法；按签名使用 | [`bridge.d.ts:219`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L219) |
| `onRenameSession.return<union:0>.ok` | `ok: true` | 类型字段／方法；按签名使用 | [`bridge.d.ts:220`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L220) |
| `onRenameSession.return<union:1>.ok` | `ok: false` | 类型字段／方法；按签名使用 | [`bridge.d.ts:222`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L222) |
| `onRenameSession.return<union:1>.error` | `error: string` | 类型字段／方法；按签名使用 | [`bridge.d.ts:223`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L223) |
| `onClose` | `onClose?: (code?: number) => void` | 类型字段／方法；按签名使用 | [`bridge.d.ts:241`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L241) |

<a id="sdk-bridge-d-ts-branchdroplogdedup-e525d696"></a>

### `bridge.d.ts#BranchDropLogDedup`

公开声明；具体约束按所列类型与源位置核对。alpha。来源：[`bridge.d.ts:352`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L352)。

```ts
type BranchDropLogDedup = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `lastKey` | `lastKey?: string \| null` | 类型字段／方法；按签名使用 | [`bridge.d.ts:353`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L353) |

<a id="sdk-bridge-d-ts-bridgesessionhandle-24ff2c34"></a>

### `bridge.d.ts#BridgeSessionHandle`

会话读取、分支或恢复。alpha。来源：[`bridge.d.ts:31`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L31)。

```ts
type BridgeSessionHandle = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `sessionId` | `readonly sessionId: string` | 指定 UUID；计划值不是已创建成功的证据。 | [`bridge.d.ts:32`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L32) |
| `getSequenceNum` | `getSequenceNum(): number` | 读取事件序号。 | [`bridge.d.ts:39`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L39) |
| `getEpoch` | `getEpoch(): number \| undefined` | 读取工作端 epoch。 | [`bridge.d.ts:46`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L46) |
| `isConnected` | `isConnected(): boolean` | 查询传输状态，不代表模型完成。 | [`bridge.d.ts:48`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L48) |
| `write` | `write(msg: SDKMessage): void` | 类型字段／方法；按签名使用 | [`bridge.d.ts:50`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L50) |
| `sendResult` | `sendResult(): void` | 类型字段／方法；按签名使用 | [`bridge.d.ts:52`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L52) |
| `sendControlRequest` | `sendControlRequest(req: SDKControlRequest): void` | 类型字段／方法；按签名使用 | [`bridge.d.ts:54`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L54) |
| `sendControlResponse` | `sendControlResponse(res: SDKControlResponse): void` | 类型字段／方法；按签名使用 | [`bridge.d.ts:56`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L56) |
| `sendControlCancelRequest` | `sendControlCancelRequest(requestId: string): void` | 类型字段／方法；按签名使用 | [`bridge.d.ts:61`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L61) |
| `reconnectTransport` | `reconnectTransport(opts: {…}): Promise<void>` | 换新凭据并接续传输。 | [`bridge.d.ts:75`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L75) |
| `reconnectTransport.parameter.opts.ingressToken` | `ingressToken: string` | 类型字段／方法；按签名使用 | [`bridge.d.ts:76`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L76) |
| `reconnectTransport.parameter.opts.apiBaseUrl` | `apiBaseUrl: string` | 类型字段／方法；按签名使用 | [`bridge.d.ts:77`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L77) |
| `reconnectTransport.parameter.opts.epoch` | `epoch?: number` | 类型字段／方法；按签名使用 | [`bridge.d.ts:79`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L79) |
| `reportState` | `reportState(state: SessionState): void` | 类型字段／方法；按签名使用 | [`bridge.d.ts:86`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L86) |
| `reportMetadata` | `reportMetadata(metadata: Record<string, unknown>): void` | 类型字段／方法；按签名使用 | [`bridge.d.ts:88`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L88) |
| `reportDelivery` | `reportDelivery(eventId: string, status: 'processing' \| 'processed'): void` | 类型字段／方法；按签名使用 | [`bridge.d.ts:94`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L94) |
| `flush` | `flush(): Promise<void>` | 类型字段／方法；按签名使用 | [`bridge.d.ts:96`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L96) |
| `close` | `close(): void` | 关闭运行器及其资源。 | [`bridge.d.ts:97`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L97) |

<a id="sdk-bridge-d-ts-codesessiongitcontext-3aae6a93"></a>

### `bridge.d.ts#CodeSessionGitContext`

会话读取、分支或恢复。alpha。来源：[`bridge.d.ts:330`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L330)。

```ts
type CodeSessionGitContext = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `gitRepoUrl` | `gitRepoUrl: string` | 类型字段／方法；按签名使用 | [`bridge.d.ts:331`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L331) |
| `branch` | `branch: string` | 类型字段／方法；按签名使用 | [`bridge.d.ts:332`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L332) |
| `defaultBranch` | `defaultBranch?: string` | 类型字段／方法；按签名使用 | [`bridge.d.ts:343`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L343) |

<a id="sdk-bridge-d-ts-createcodesession-0ca9e1f2"></a>

### `bridge.d.ts#createCodeSession`

创建远程 Code 会话。。alpha。来源：[`bridge.d.ts:389`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L389)。

```ts
createCodeSession(baseUrl: string, accessToken: string, title: string, timeoutMs: number, tags?: string[], gitContext?: CodeSessionGitContext, cwd?: string, model?: string, sessionGroupingId?: string, dropLogDedup?: BranchDropLogDedup): Promise<string | CreateSessionFailure | CredentialsRejection | null>
```

<a id="sdk-bridge-d-ts-createsessionfailure-caabea99"></a>

### `bridge.d.ts#CreateSessionFailure`

会话读取、分支或恢复。alpha。来源：[`bridge.d.ts:365`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L365)。

```ts
type CreateSessionFailure = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `terminal` | `terminal: true` | 类型字段／方法；按签名使用 | [`bridge.d.ts:366`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L366) |
| `reason` | `reason: 'grouping_rejected' \| 'request_rejected' \| 'malformed_response'` | 类型字段／方法；按签名使用 | [`bridge.d.ts:367`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L367) |
| `status` | `status: number` | 类型字段／方法；按签名使用 | [`bridge.d.ts:368`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L368) |
| `detail` | `detail: string \| undefined` | 类型字段／方法；按签名使用 | [`bridge.d.ts:370`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L370) |

<a id="sdk-bridge-d-ts-credentialsfailure-c68f97cf"></a>

### `bridge.d.ts#CredentialsFailure`

远程接入／凭据与会话生命周期。alpha。来源：[`bridge.d.ts:281`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L281)。

```ts
type CredentialsFailure = {…} | {…} | {…}
```

联合分支：`{…}`、`{…}`、`{…}`。

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<union:0>.terminal` | `terminal: true` | 类型字段／方法；按签名使用 | [`bridge.d.ts:282`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L282) |
| `<union:0>.reason` | `reason: 'untrusted_device' \| 'session_stale_relogin' \| 'invalid_session_id'` | 类型字段／方法；按签名使用 | [`bridge.d.ts:283`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L283) |
| `<union:1>.terminal` | `terminal: true` | 类型字段／方法；按签名使用 | [`bridge.d.ts:285`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L285) |
| `<union:1>.reason` | `reason: 'request_rejected'` | 类型字段／方法；按签名使用 | [`bridge.d.ts:286`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L286) |
| `<union:1>.status` | `status: number` | 类型字段／方法；按签名使用 | [`bridge.d.ts:288`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L288) |
| `<union:1>.source` | `source?: 'origin' \| 'nonorigin_cf' \| 'nonorigin_other'` | 类型字段／方法；按签名使用 | [`bridge.d.ts:295`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L295) |
| `<union:2>.terminal` | `terminal: true` | 类型字段／方法；按签名使用 | [`bridge.d.ts:297`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L297) |
| `<union:2>.reason` | `reason: 'malformed_response'` | 类型字段／方法；按签名使用 | [`bridge.d.ts:298`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L298) |
| `<union:2>.status` | `status: number` | 类型字段／方法；按签名使用 | [`bridge.d.ts:300`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L300) |

<a id="sdk-bridge-d-ts-credentialsrejection-e5e8caff"></a>

### `bridge.d.ts#CredentialsRejection`

远程接入／凭据与会话生命周期。alpha。来源：[`bridge.d.ts:310`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L310)。

```ts
type CredentialsRejection = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `terminal` | `terminal: false` | 类型字段／方法；按签名使用 | [`bridge.d.ts:311`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L311) |
| `reason` | `reason: 'oauth_rejected'` | 类型字段／方法；按签名使用 | [`bridge.d.ts:312`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L312) |

<a id="sdk-bridge-d-ts-fetchremotecredentials-24381593"></a>

### `bridge.d.ts#fetchRemoteCredentials`

取得远程会话短期凭据。。alpha。来源：[`bridge.d.ts:404`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L404)。

```ts
fetchRemoteCredentials(sessionId: string, baseUrl: string, accessToken: string, timeoutMs: number, trustedDeviceToken?: string): Promise<RemoteCredentials | CredentialsFailure | CredentialsRejection | null>
```

<a id="sdk-bridge-d-ts-iscreatesessionfailure-31130854"></a>

### `bridge.d.ts#isCreateSessionFailure`

会话读取、分支或恢复。alpha。来源：[`bridge.d.ts:377`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L377)。

```ts
isCreateSessionFailure(r: string | CreateSessionFailure | CredentialsRejection | null): r is CreateSessionFailure
```

<a id="sdk-bridge-d-ts-iscredentialsfailure-d5a493fa"></a>

### `bridge.d.ts#isCredentialsFailure`

远程接入／凭据与会话生命周期。alpha。来源：[`bridge.d.ts:318`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L318)。

```ts
isCredentialsFailure(r: RemoteCredentials | CredentialsFailure | CredentialsRejection | null): r is CredentialsFailure
```

<a id="sdk-bridge-d-ts-iscredentialsrejection-4637ec7b"></a>

### `bridge.d.ts#isCredentialsRejection`

远程接入／凭据与会话生命周期。alpha。来源：[`bridge.d.ts:325`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L325)。

```ts
isCredentialsRejection(r: unknown): r is CredentialsRejection
```

<a id="sdk-bridge-d-ts-remotecredentials-410df9ed"></a>

### `bridge.d.ts#RemoteCredentials`

远程接入／凭据与会话生命周期。alpha。来源：[`bridge.d.ts:260`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L260)。

```ts
type RemoteCredentials = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `worker_jwt` | `worker_jwt: string` | 类型字段／方法；按签名使用 | [`bridge.d.ts:261`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L261) |
| `api_base_url` | `api_base_url: string` | 类型字段／方法；按签名使用 | [`bridge.d.ts:262`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L262) |
| `expires_in` | `expires_in: number` | 类型字段／方法；按签名使用 | [`bridge.d.ts:263`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L263) |
| `worker_epoch` | `worker_epoch: number` | 类型字段／方法；按签名使用 | [`bridge.d.ts:264`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L264) |

<a id="sdk-bridge-d-ts-sessionstate-314298a5"></a>

### `bridge.d.ts#SessionState`

会话读取、分支或恢复。alpha。来源：[`bridge.d.ts:22`](../../node_modules/@anthropic-ai/claude-agent-sdk/bridge.d.ts#L22)。

```ts
type SessionState = 'idle' | 'running' | 'requires_action'
```

联合分支：`'idle'`、`'running'`、`'requires_action'`。

<a id="sdk-browser-sdk-d-ts-authmessage-ca586263"></a>

### `browser-sdk.d.ts#AuthMessage`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`browser-sdk.d.ts:18`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L18)。

```ts
type AuthMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'auth'` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:19`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L19) |
| `credential` | `credential: OAuthCredential` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:20`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L20) |

<a id="sdk-browser-sdk-d-ts-browserqueryoptions-0f5f79e2"></a>

### `browser-sdk.d.ts#BrowserQueryOptions`

运行器／初始化选项。声明导出（不额外保证 wire 稳定）。来源：[`browser-sdk.d.ts:105`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L105)。

```ts
type BrowserQueryOptions = BrowserQueryOptionsBase & {…} | {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1><union:0>.websocket` | `websocket: WebSocketOptions` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:106`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L106) |
| `<intersection:1><union:0>.sse` | `sse?: never` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:107`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L107) |
| `<intersection:1><union:1>.sse` | `sse: SSEOptions` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:109`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L109) |
| `<intersection:1><union:1>.websocket` | `websocket?: never` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:110`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L110) |

<a id="sdk-browser-sdk-d-ts-g4_text_envelope_arm_ported-7406695d"></a>

### `browser-sdk.d.ts#G4_TEXT_ENVELOPE_ARM_PORTED`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`browser-sdk.d.ts:141`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L141)。

```ts
const G4_TEXT_ENVELOPE_ARM_PORTED = boolean
```

<a id="sdk-browser-sdk-d-ts-getccrevent-bdef4a39"></a>

### `browser-sdk.d.ts#getCcrEvent`

访问消息对应的 CCR 事件。。声明导出（不额外保证 wire 稳定）。来源：[`browser-sdk.d.ts:186`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L186)。

```ts
getCcrEvent(query: Query, message: SDKMessage): {…} | undefined
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `.return<union:0>.event_id` | `event_id: string` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:187`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L187) |
| `.return<union:0>.sequence_num` | `sequence_num: number` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:188`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L188) |
| `.return<union:0>.created_at` | `created_at?: string` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:189`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L189) |
| `.return<union:0>.source` | `source?: string` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:190`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L190) |

<a id="sdk-browser-sdk-d-ts-getssedropcounts-f4bdcb58"></a>

### `browser-sdk.d.ts#getSseDropCounts`

读取传输丢弃统计。。声明导出（不额外保证 wire 稳定）。来源：[`browser-sdk.d.ts:148`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L148)。

```ts
getSseDropCounts(query: Query): Readonly<Record<string, number>> | undefined
```

<a id="sdk-browser-sdk-d-ts-getsselastsequencenum-92d2f0f4"></a>

### `browser-sdk.d.ts#getSseLastSequenceNum`

取得已交付的 SSE 同步位置。。声明导出（不额外保证 wire 稳定）。来源：[`browser-sdk.d.ts:165`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L165)。

```ts
getSseLastSequenceNum(query: Query): number | undefined
```

<a id="sdk-browser-sdk-d-ts-oauthcredential-13517ea8"></a>

### `browser-sdk.d.ts#OAuthCredential`

远程接入／凭据与会话生命周期。声明导出（不额外保证 wire 稳定）。来源：[`browser-sdk.d.ts:14`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L14)。

```ts
type OAuthCredential = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'oauth'` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:15`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L15) |
| `token` | `token: string` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:16`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L16) |

<a id="sdk-browser-sdk-d-ts-query-2735ca33"></a>

### `browser-sdk.d.ts#query`

创建消息异步流并控制 Agent 运行；本地入口会启动 CLI。。声明导出（不额外保证 wire 稳定）。来源：[`browser-sdk.d.ts:133`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L133)。

```ts
query(options: BrowserQueryOptions): Query
```

<a id="sdk-browser-sdk-d-ts-resumessestream-db9de34e"></a>

### `browser-sdk.d.ts#resumeSseStream`

恢复 SSE 接收。。声明导出（不额外保证 wire 稳定）。来源：[`browser-sdk.d.ts:208`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L208)。

```ts
resumeSseStream(query: Query): boolean
```

<a id="sdk-browser-sdk-d-ts-sseoptions-32c3b221"></a>

### `browser-sdk.d.ts#SSEOptions`

运行器／初始化选项。声明导出（不额外保证 wire 稳定）。来源：[`browser-sdk.d.ts:27`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L27)。

```ts
type SSEOptions = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `streamUrl` | `streamUrl: string` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:29`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L29) |
| `sendUrl` | `sendUrl: string` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:31`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L31) |
| `sessionId` | `sessionId: string` | 指定 UUID；计划值不是已创建成功的证据。 | [`browser-sdk.d.ts:36`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L36) |
| `headers` | `headers?: Record<string, string>` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:42`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L42) |
| `fromSequenceNum` | `fromSequenceNum?: number` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:52`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L52) |
| `onCatchUpTruncated` | `onCatchUpTruncated?: () => void` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:60`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L60) |
| `onDeliveryUpdate` | `onDeliveryUpdate?: (update: {…}) => void` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:72`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L72) |
| `onDeliveryUpdate.parameter.update.event_id` | `event_id: string` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:73`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L73) |
| `onDeliveryUpdate.parameter.update.status` | `status: string` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:74`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L74) |
| `onDeliveryUpdate.parameter.update.timestamp` | `timestamp?: string` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:75`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L75) |

<a id="sdk-browser-sdk-d-ts-suspendssestream-7daff45e"></a>

### `browser-sdk.d.ts#suspendSseStream`

暂停 SSE 接收。。声明导出（不额外保证 wire 稳定）。来源：[`browser-sdk.d.ts:202`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L202)。

```ts
suspendSseStream(query: Query): boolean
```

<a id="sdk-browser-sdk-d-ts-websocketoptions-12999666"></a>

### `browser-sdk.d.ts#WebSocketOptions`

运行器／初始化选项。声明导出（不额外保证 wire 稳定）。来源：[`browser-sdk.d.ts:22`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L22)。

```ts
type WebSocketOptions = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `url` | `url: string` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:23`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L23) |
| `headers` | `headers?: Record<string, string>` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:24`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L24) |
| `authMessage` | `authMessage?: AuthMessage` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:25`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L25) |

<a id="sdk-extractfrombunfs-d-ts-extractfrombunfs-d2837e44"></a>

### `extractFromBunfs.d.ts#extractFromBunfs`

解析 Bun 嵌入文件的执行路径。。声明导出（不额外保证 wire 稳定）。来源：[`extractFromBunfs.d.ts:1`](../../node_modules/@anthropic-ai/claude-agent-sdk/extractFromBunfs.d.ts#L1)。

```ts
extractFromBunfs(embeddedPath: string): string
```

<a id="sdk-sdk-tools-d-ts-agentinput-7b9be38f"></a>

### `sdk-tools.d.ts#AgentInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:774`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L774)。

```ts
interface AgentInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:778`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L778) |
| `prompt` | `prompt: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:782`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L782) |
| `subagent_type` | `subagent_type?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:786`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L786) |
| `model` | `model?: "sonnet" \| "opus" \| "haiku" \| "fable"` | 模型名或别名。 | [`sdk-tools.d.ts:790`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L790) |
| `effort` | `effort?: "low" \| "medium" \| "high" \| "xhigh" \| "max"` | 思考强度。 | [`sdk-tools.d.ts:794`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L794) |
| `run_in_background` | `run_in_background?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:798`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L798) |
| `name` | `name?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:802`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L802) |
| `team_name` | `team_name?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:806`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L806) |
| `mode` | `mode?: "acceptEdits" \| "auto" \| "bypassPermissions" \| "default" \| "dontAsk" \| "plan"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:810`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L810) |
| `isolation` | `isolation?: "worktree" \| "remote"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:814`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L814) |

<a id="sdk-sdk-tools-d-ts-agentoutput-28769ae3"></a>

### `sdk-tools.d.ts#AgentOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:102`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L102)。

```ts
type AgentOutput = {…} | {…} | {…}
```

联合分支：`{…}`、`{…}`、`{…}`。

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<union:0>.agentId` | `agentId: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:104`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L104) |
| `<union:0>.agentType` | `agentType?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:105`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L105) |
| `<union:0>.content` | `content: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:106`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L106) |
| `<union:0>.content[].type` | `type: "text"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:107`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L107) |
| `<union:0>.content[].text` | `text: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:108`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L108) |
| `<union:0>.content[].citations` | `citations?: unknown[] \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:109`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L109) |
| `<union:0>.resolvedModel` | `resolvedModel?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:111`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L111) |
| `<union:0>.modelsUsed` | `modelsUsed?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:112`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L112) |
| `<union:0>.totalToolUseCount` | `totalToolUseCount: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:113`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L113) |
| `<union:0>.totalDurationMs` | `totalDurationMs: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:114`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L114) |
| `<union:0>.totalTokens` | `totalTokens: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:115`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L115) |
| `<union:0>.usage` | `usage: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:116`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L116) |
| `<union:0>.usage.input_tokens` | `input_tokens: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:117`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L117) |
| `<union:0>.usage.output_tokens` | `output_tokens: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:118`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L118) |
| `<union:0>.usage.cache_creation_input_tokens` | `cache_creation_input_tokens: number \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:119`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L119) |
| `<union:0>.usage.cache_read_input_tokens` | `cache_read_input_tokens: number \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:120`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L120) |
| `<union:0>.usage.server_tool_use` | `server_tool_use: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:121`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L121) |
| `<union:0>.usage.server_tool_use<union:0>.web_search_requests` | `web_search_requests: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:122`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L122) |
| `<union:0>.usage.server_tool_use<union:0>.web_fetch_requests` | `web_fetch_requests: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:123`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L123) |
| `<union:0>.usage.service_tier` | `service_tier: string \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:125`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L125) |
| `<union:0>.usage.cache_creation` | `cache_creation: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:126`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L126) |
| `<union:0>.usage.cache_creation<union:0>.ephemeral_1h_input_tokens` | `ephemeral_1h_input_tokens: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:127`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L127) |
| `<union:0>.usage.cache_creation<union:0>.ephemeral_5m_input_tokens` | `ephemeral_5m_input_tokens: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:128`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L128) |
| `<union:0>.usage.inference_geo` | `inference_geo?: string \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:130`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L130) |
| `<union:0>.usage.speed` | `speed?: string \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:131`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L131) |
| `<union:0>.usage.iterations` | `iterations?: unknown` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:132`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L132) |
| `<union:0>.usage.output_tokens_details` | `output_tokens_details?: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:133`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L133) |
| `<union:0>.usage.output_tokens_details<union:0>.thinking_tokens` | `thinking_tokens?: number \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:134`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L134) |
| `<union:0>.usage.fallback_credit` | `fallback_credit?: unknown` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:136`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L136) |
| `<union:0>.toolsUsed` | `toolsUsed?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:138`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L138) |
| `<union:0>.toolStats` | `toolStats?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:139`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L139) |
| `<union:0>.toolStats.readCount` | `readCount: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:140`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L140) |
| `<union:0>.toolStats.searchCount` | `searchCount: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:141`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L141) |
| `<union:0>.toolStats.bashCount` | `bashCount: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:142`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L142) |
| `<union:0>.toolStats.editFileCount` | `editFileCount: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:143`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L143) |
| `<union:0>.toolStats.linesAdded` | `linesAdded: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:144`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L144) |
| `<union:0>.toolStats.linesRemoved` | `linesRemoved: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:145`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L145) |
| `<union:0>.toolStats.otherToolCount` | `otherToolCount: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:146`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L146) |
| `<union:0>.toolStats.frameCount` | `frameCount?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:147`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L147) |
| `<union:0>.status` | `status: "completed"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:149`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L149) |
| `<union:0>.prompt` | `prompt: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:150`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L150) |
| `<union:0>.worktreePath` | `worktreePath?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:151`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L151) |
| `<union:0>.worktreeBranch` | `worktreeBranch?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:152`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L152) |
| `<union:1>.status` | `status: "async_launched"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:155`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L155) |
| `<union:1>.isAsync` | `isAsync?: true` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:156`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L156) |
| `<union:1>.agentId` | `agentId: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:160`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L160) |
| `<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:164`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L164) |
| `<union:1>.resolvedModel` | `resolvedModel?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:168`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L168) |
| `<union:1>.modelsUsed` | `modelsUsed?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:172`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L172) |
| `<union:1>.prompt` | `prompt: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:176`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L176) |
| `<union:1>.outputFile` | `outputFile: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:180`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L180) |
| `<union:1>.canReadOutputFile` | `canReadOutputFile?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:184`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L184) |
| `<union:2>.status` | `status: "remote_launched"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:187`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L187) |
| `<union:2>.taskId` | `taskId: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:191`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L191) |
| `<union:2>.sessionUrl` | `sessionUrl: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:195`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L195) |
| `<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:199`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L199) |
| `<union:2>.prompt` | `prompt: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:203`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L203) |
| `<union:2>.outputFile` | `outputFile: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:207`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L207) |

<a id="sdk-sdk-tools-d-ts-artifactinput-f4b04d2d"></a>

### `sdk-tools.d.ts#ArtifactInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3161`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3161)。

```ts
interface ArtifactInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `action` | `action?: "publish" \| "list" \| "read" \| "list_types" \| "watch" \| "unwatch" \| "status" \| "upload_asset" \| "list_assets" \| "read_asset" \| "delete_asset" \| "pin" \| "unpin"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3165`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3165) |
| `file_path` | `file_path?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3182`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3182) |
| `favicon` | `favicon?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3186`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3186) |
| `icon` | `icon?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3190`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3190) |
| `limit` | `limit?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3194`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3194) |
| `scope` | `scope?: "mine" \| "shared" \| "all"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3198`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3198) |
| `title` | `title?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3202`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3202) |
| `description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3206`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3206) |
| `label` | `label?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3210`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3210) |
| `url` | `url?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3214`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3214) |
| `prompt` | `prompt?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3218`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3218) |
| `force` | `force?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3222`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3222) |
| `pin` | `pin?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3226`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3226) |
| `out_dir` | `out_dir?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3230`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3230) |
| `file_paths` | `file_paths?: [string, ...string[]]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3237`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3237) |
| `asset_id` | `asset_id?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3241`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3241) |
| `after` | `after?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3245`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3245) |
| `capabilities` | `capabilities?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3249`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3249) |
| `capabilities.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3250`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3250) |
| `contract` | `contract?: "latest" \| string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3255`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3255) |

<a id="sdk-sdk-tools-d-ts-artifactoutput-8fcade96"></a>

### `sdk-tools.d.ts#ArtifactOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:429`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L429)。

```ts
type ArtifactOutput = {…} | {…} | {…} | {…} | {…} | {…} | {…} | {…} | {…} | {…} | {…} | {…}
```

联合分支：`{…}`、`{…}`、`{…}`、`{…}`、`{…}`、`{…}`、`{…}`、`{…}`、`{…}`、`{…}`、`{…}`、`{…}`。

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<union:0>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:431`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L431) |
| `<union:0>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:432`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L432) |
| `<union:0>.artifact_id` | `artifact_id?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:433`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L433) |
| `<union:0>.title` | `title?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:434`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L434) |
| `<union:0>.version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:435`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L435) |
| `<union:0>.capabilities` | `capabilities?: unknown` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:436`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L436) |
| `<union:0>.stored` | `stored?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:437`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L437) |
| `<union:0>.stored.contract` | `contract: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:438`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L438) |
| `<union:0>.stored.preferredContract` | `preferredContract?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:439`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L439) |
| `<union:0>.stored.capabilities` | `capabilities?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:440`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L440) |
| `<union:0>.stored.capabilities.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:441`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L441) |
| `<union:0>.stored.carried` | `carried?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:443`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L443) |
| `<union:0>.stored.read` | `read?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:444`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L444) |
| `<union:0>.warnings` | `warnings?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:446`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L446) |
| `<union:0>.publishesRemaining` | `publishesRemaining?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:447`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L447) |
| `<union:0>.publishesResetAt` | `publishesResetAt?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:448`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L448) |
| `<union:0>.contract` | `contract?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:449`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L449) |
| `<union:0>.updated` | `updated?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:450`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L450) |
| `<union:0>.owned` | `owned?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:451`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L451) |
| `<union:0>.icon` | `icon?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:452`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L452) |
| `<union:0>.faviconSent` | `faviconSent?: true` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:453`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L453) |
| `<union:0>.iconDropped` | `iconDropped?: true` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:454`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L454) |
| `<union:0>.audience` | `audience?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:455`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L455) |
| `<union:0>.seq` | `seq?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:456`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L456) |
| `<union:0>.unchanged` | `unchanged?: true` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:457`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L457) |
| `<union:0>.liveSubscription` | `liveSubscription?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:458`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L458) |
| `<union:0>.pinned` | `pinned?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:459`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L459) |
| `<union:1>.artifacts` | `artifacts: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:462`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L462) |
| `<union:1>.artifacts[].title` | `title: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:463`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L463) |
| `<union:1>.artifacts[].url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:464`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L464) |
| `<union:1>.artifacts[].favicon` | `favicon?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:465`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L465) |
| `<union:1>.artifacts[].updatedAt` | `updatedAt?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:466`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L466) |
| `<union:1>.artifacts[].rel` | `rel?: "mine" \| "shared"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:467`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L467) |
| `<union:1>.artifacts[].external` | `external?: true` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:468`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L468) |
| `<union:1>.artifacts[].role` | `role?: "editor" \| "commenter" \| "reader" \| "viewer"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:469`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L469) |
| `<union:1>.artifacts[].pinned` | `pinned?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:470`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L470) |
| `<union:1>.truncated` | `truncated?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:472`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L472) |
| `<union:1>.total` | `total?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:473`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L473) |
| `<union:1>.total_at_least` | `total_at_least?: true` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:474`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L474) |
| `<union:1>.pins_enabled` | `pins_enabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:475`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L475) |
| `<union:1>.scope` | `scope?: "shared" \| "all"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:476`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L476) |
| `<union:1>.external_listed` | `external_listed?: true` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:477`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L477) |
| `<union:2>.read` | `read: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:480`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L480) |
| `<union:2>.read.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:481`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L481) |
| `<union:2>.read.bytes` | `bytes: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:482`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L482) |
| `<union:2>.read.code` | `code: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:483`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L483) |
| `<union:2>.read.codeText` | `codeText: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:484`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L484) |
| `<union:2>.read.result` | `result: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:485`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L485) |
| `<union:2>.read.durationMs` | `durationMs: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:486`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L486) |
| `<union:2>.read.title` | `title?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:487`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L487) |
| `<union:2>.owned` | `owned?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:489`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L489) |
| `<union:2>.artifactRead` | `artifactRead?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:490`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L490) |
| `<union:2>.artifactRead.slug` | `slug: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:491`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L491) |
| `<union:2>.artifactRead.ver` | `ver?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:492`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L492) |
| `<union:2>.artifactRead.seeded` | `seeded?: false` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:493`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L493) |
| `<union:3>.watch` | `watch: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:497`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L497) |
| `<union:3>.watch.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:498`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L498) |
| `<union:3>.watch.watching` | `watching: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:499`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L499) |
| `<union:3>.watch.outcome` | `outcome: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:500`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L500) |
| `<union:3>.watch.reason` | `reason?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:501`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L501) |
| `<union:3>.watch.durable_skip_reason` | `durable_skip_reason?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:502`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L502) |
| `<union:3>.watch.task_id` | `task_id?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:503`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L503) |
| `<union:3>.watch.since` | `since?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:504`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L504) |
| `<union:3>.watch.token_expires_at` | `token_expires_at?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:505`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L505) |
| `<union:3>.watch.rail` | `rail?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:506`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L506) |
| `<union:3>.watch.trigger_id` | `trigger_id?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:507`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L507) |
| `<union:3>.watch.durable_since` | `durable_since?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:508`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L508) |
| `<union:3>.watch.status` | `status?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:509`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L509) |
| `<union:3>.watch.detail` | `detail?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:510`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L510) |
| `<union:3>.watch.note` | `note?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:511`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L511) |
| `<union:3>.watch.events` | `events?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:512`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L512) |
| `<union:4>.unwatch` | `unwatch: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:516`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L516) |
| `<union:4>.unwatch.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:517`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L517) |
| `<union:4>.unwatch.was_watching` | `was_watching: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:518`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L518) |
| `<union:5>.watches` | `watches: {…} \| {…} \| {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:522`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L522) |
| `<union:5>.watches[]<union:0>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:524`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L524) |
| `<union:5>.watches[]<union:0>.task_id` | `task_id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:525`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L525) |
| `<union:5>.watches[]<union:0>.since` | `since: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:526`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L526) |
| `<union:5>.watches[]<union:0>.explicit` | `explicit: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:527`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L527) |
| `<union:5>.watches[]<union:0>.connected` | `connected: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:528`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L528) |
| `<union:5>.watches[]<union:0>.connecting` | `connecting?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:529`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L529) |
| `<union:5>.watches[]<union:0>.token_expires_at` | `token_expires_at: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:530`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L530) |
| `<union:5>.watches[]<union:0>.armed_via` | `armed_via?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:531`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L531) |
| `<union:5>.watches[]<union:1>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:534`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L534) |
| `<union:5>.watches[]<union:1>.rail` | `rail: "durable_wake"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:535`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L535) |
| `<union:5>.watches[]<union:1>.trigger_id` | `trigger_id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:536`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L536) |
| `<union:5>.watches[]<union:1>.since` | `since: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:537`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L537) |
| `<union:5>.watches[]<union:1>.events` | `events?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:538`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L538) |
| `<union:5>.watches[]<union:1>.restored` | `restored?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:539`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L539) |
| `<union:5>.watches[]<union:2>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:542`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L542) |
| `<union:5>.watches[]<union:2>.rail` | `rail: "live_stopped"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:543`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L543) |
| `<union:5>.watches[]<union:2>.since` | `since?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:544`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L544) |
| `<union:5>.watches[]<union:2>.explicit` | `explicit?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:545`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L545) |
| `<union:5>.watches[]<union:2>.armed_via` | `armed_via?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:546`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L546) |
| `<union:5>.watches[]<union:2>.stop_kind` | `stop_kind: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:547`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L547) |
| `<union:5>.filter_url` | `filter_url?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:550`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L550) |
| `<union:5>.arms` | `arms?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:551`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L551) |
| `<union:5>.arms[].url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:552`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L552) |
| `<union:5>.arms[].rail` | `rail?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:553`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L553) |
| `<union:5>.arms[].state` | `state: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:554`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L554) |
| `<union:5>.arms[].reconnect` | `reconnect?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:555`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L555) |
| `<union:5>.arms[].failures` | `failures?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:556`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L556) |
| `<union:5>.arms[].max_failures` | `max_failures?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:557`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L557) |
| `<union:5>.arms[].next_in_s` | `next_in_s?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:558`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L558) |
| `<union:5>.arms[].last_failure` | `last_failure?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:559`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L559) |
| `<union:5>.arms[].reason` | `reason?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:560`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L560) |
| `<union:5>.arms[].detail` | `detail?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:561`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L561) |
| `<union:5>.arms[].server_message` | `server_message?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:562`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L562) |
| `<union:5>.arms[].at` | `at?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:563`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L563) |
| `<union:6>.written` | `written?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:567`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L567) |
| `<union:6>.written.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:568`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L568) |
| `<union:6>.owned` | `owned?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:570`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L570) |
| `<union:6>.asset_upload` | `asset_upload: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:571`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L571) |
| `<union:6>.asset_upload.id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:572`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L572) |
| `<union:6>.asset_upload.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:573`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L573) |
| `<union:6>.asset_upload.size_bytes` | `size_bytes: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:574`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L574) |
| `<union:6>.asset_upload.content_type` | `content_type: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:575`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L575) |
| `<union:6>.asset_upload.sha256` | `sha256?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:576`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L576) |
| `<union:6>.asset_upload.file_name` | `file_name: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:577`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L577) |
| `<union:7>.written` | `written?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:581`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L581) |
| `<union:7>.written.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:582`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L582) |
| `<union:7>.owned` | `owned?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:584`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L584) |
| `<union:7>.asset_uploads` | `asset_uploads: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:585`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L585) |
| `<union:7>.asset_uploads.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:586`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L586) |
| `<union:7>.asset_uploads.results` | `results: [ ( \| { file_path: string; status: "uploaded"; id: string; url: string; size_bytes: number; content_type: string; sha256?: string; file_name: string; } \| { file_path: string; status: "failed" \| "not_attempted"; reason: string; message: string; may_be_stored?: true; } ), ...( \| { file_path: string; status: "uploaded"; id: string; url: string; size_bytes: number; content_type: string; sha256?: string; file_name: string; } \| { file_path: string; status: "failed" \| "not_attempted"; reason: string; message: string; may_be_stored?: true; } )[] ]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:591`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L591) |
| `<union:7>.asset_uploads.results<union:0>.file_path` | `file_path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:594`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L594) |
| `<union:7>.asset_uploads.results<union:0>.status` | `status: "uploaded"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:595`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L595) |
| `<union:7>.asset_uploads.results<union:0>.id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:596`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L596) |
| `<union:7>.asset_uploads.results<union:0>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:597`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L597) |
| `<union:7>.asset_uploads.results<union:0>.size_bytes` | `size_bytes: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:598`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L598) |
| `<union:7>.asset_uploads.results<union:0>.content_type` | `content_type: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:599`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L599) |
| `<union:7>.asset_uploads.results<union:0>.sha256` | `sha256?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:600`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L600) |
| `<union:7>.asset_uploads.results<union:0>.file_name` | `file_name: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:601`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L601) |
| `<union:7>.asset_uploads.results<union:1>.file_path` | `file_path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:604`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L604) |
| `<union:7>.asset_uploads.results<union:1>.status` | `status: "failed" \| "not_attempted"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:605`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L605) |
| `<union:7>.asset_uploads.results<union:1>.reason` | `reason: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:606`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L606) |
| `<union:7>.asset_uploads.results<union:1>.message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:607`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L607) |
| `<union:7>.asset_uploads.results<union:1>.may_be_stored` | `may_be_stored?: true` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:608`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L608) |
| `<union:7>.asset_uploads.results[]<union:0>.file_path` | `file_path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:613`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L613) |
| `<union:7>.asset_uploads.results[]<union:0>.status` | `status: "uploaded"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:614`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L614) |
| `<union:7>.asset_uploads.results[]<union:0>.id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:615`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L615) |
| `<union:7>.asset_uploads.results[]<union:0>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:616`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L616) |
| `<union:7>.asset_uploads.results[]<union:0>.size_bytes` | `size_bytes: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:617`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L617) |
| `<union:7>.asset_uploads.results[]<union:0>.content_type` | `content_type: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:618`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L618) |
| `<union:7>.asset_uploads.results[]<union:0>.sha256` | `sha256?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:619`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L619) |
| `<union:7>.asset_uploads.results[]<union:0>.file_name` | `file_name: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:620`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L620) |
| `<union:7>.asset_uploads.results[]<union:1>.file_path` | `file_path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:623`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L623) |
| `<union:7>.asset_uploads.results[]<union:1>.status` | `status: "failed" \| "not_attempted"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:624`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L624) |
| `<union:7>.asset_uploads.results[]<union:1>.reason` | `reason: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:625`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L625) |
| `<union:7>.asset_uploads.results[]<union:1>.message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:626`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L626) |
| `<union:7>.asset_uploads.results[]<union:1>.may_be_stored` | `may_be_stored?: true` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:627`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L627) |
| `<union:8>.asset_list` | `asset_list: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:634`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L634) |
| `<union:8>.asset_list.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:635`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L635) |
| `<union:8>.asset_list.assets` | `assets: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:639`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L639) |
| `<union:8>.asset_list.assets[].id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:640`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L640) |
| `<union:8>.asset_list.assets[].url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:641`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L641) |
| `<union:8>.asset_list.assets[].content_type` | `content_type: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:642`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L642) |
| `<union:8>.asset_list.assets[].size_bytes` | `size_bytes: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:643`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L643) |
| `<union:8>.asset_list.assets[].sha256` | `sha256?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:644`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L644) |
| `<union:8>.asset_list.assets[].created_at` | `created_at: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:645`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L645) |
| `<union:8>.asset_list.usage` | `usage: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:647`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L647) |
| `<union:8>.asset_list.usage.files` | `files: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:648`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L648) |
| `<union:8>.asset_list.usage.bytes` | `bytes: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:649`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L649) |
| `<union:8>.asset_list.usage.max_files` | `max_files: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:650`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L650) |
| `<union:8>.asset_list.usage.max_bytes` | `max_bytes: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:651`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L651) |
| `<union:8>.asset_list.next` | `next?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:653`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L653) |
| `<union:8>.asset_list.cowritten` | `cowritten?: true` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:654`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L654) |
| `<union:8>.asset_list.outside_writer` | `outside_writer?: true` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:655`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L655) |
| `<union:9>.asset_read` | `asset_read: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:659`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L659) |
| `<union:9>.asset_read.id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:660`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L660) |
| `<union:9>.asset_read.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:661`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L661) |
| `<union:9>.asset_read.size_bytes` | `size_bytes: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:662`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L662) |
| `<union:9>.asset_read.content_type` | `content_type: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:663`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L663) |
| `<union:9>.asset_read.sha256` | `sha256: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:664`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L664) |
| `<union:9>.asset_read.cowritten` | `cowritten?: true` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:665`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L665) |
| `<union:9>.asset_read.outside_writer` | `outside_writer?: true` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:666`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L666) |
| `<union:9>.asset_read.public_read` | `public_read?: true` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:667`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L667) |
| `<union:9>.asset_read.foreign` | `foreign?: true` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:668`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L668) |
| `<union:10>.written` | `written?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:672`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L672) |
| `<union:10>.written.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:673`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L673) |
| `<union:10>.owned` | `owned?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:675`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L675) |
| `<union:10>.asset_delete` | `asset_delete: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:676`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L676) |
| `<union:10>.asset_delete.id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:677`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L677) |
| `<union:10>.asset_delete.deleted` | `deleted: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:678`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L678) |
| `<union:11>.pin` | `pin: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:682`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L682) |
| `<union:11>.pin.action` | `action: "pin" \| "unpin"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:683`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L683) |
| `<union:11>.pin.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:684`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L684) |
| `<union:11>.pin.pinned` | `pinned: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:685`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L685) |
| `<union:11>.pin.title` | `title?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:686`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L686) |

<a id="sdk-sdk-tools-d-ts-askuserquestioninput-7e7c8ede"></a>

### `sdk-tools.d.ts#AskUserQuestionInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:1138`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1138)。

```ts
interface AskUserQuestionInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `questions` | `questions: [ { question: string; header: string; options: \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]; multiSelect: boolean; } ] \| [ { question: string; header: string; options: \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]; multiSelect: boolean; }, { question: string; header: string; options: \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]; multiSelect: boolean; } ] \| [ { question: string; header: string; options: \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]; multiSelect: boolean; }, { question: string; header: string; options: \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]; multiSelect: boolean; }, { question: string; header: string; options: \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: str …（完整约束见来源行；字段在下表展开） \| [ { question: string; header: string; options: \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]; multiSelect: boolean; }, { question: string; header: string; options: \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]; multiSelect: boolean; }, { question: string; header: string; options: \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: str …（完整约束见来源行；字段在下表展开）` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1145`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1145) |
| `questions<union:0>.question` | `question: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1151`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1151) |
| `questions<union:0>.header` | `header: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1155`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1155) |
| `questions<union:0>.options` | `options: [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1162`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1162) |
| `questions<union:0>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1168`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1168) |
| `questions<union:0>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1172`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1172) |
| `questions<union:0>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1176`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1176) |
| `questions<union:0>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1182`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1182) |
| `questions<union:0>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1186`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1186) |
| `questions<union:0>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1190`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1190) |
| `questions<union:0>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1198`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1198) |
| `questions<union:0>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1202`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1202) |
| `questions<union:0>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1206`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1206) |
| `questions<union:0>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1212`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1212) |
| `questions<union:0>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1216`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1216) |
| `questions<union:0>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1220`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1220) |
| `questions<union:0>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1226`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1226) |
| `questions<union:0>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1230`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1230) |
| `questions<union:0>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1234`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1234) |
| `questions<union:0>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1242`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1242) |
| `questions<union:0>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1246`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1246) |
| `questions<union:0>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1250`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1250) |
| `questions<union:0>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1256`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1256) |
| `questions<union:0>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1260`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1260) |
| `questions<union:0>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1264`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1264) |
| `questions<union:0>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1270`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1270) |
| `questions<union:0>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1274`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1274) |
| `questions<union:0>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1278`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1278) |
| `questions<union:0>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1284`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1284) |
| `questions<union:0>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1288`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1288) |
| `questions<union:0>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1292`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1292) |
| `questions<union:0>.multiSelect` | `multiSelect: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1298`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1298) |
| `questions<union:1>.question` | `question: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1306`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1306) |
| `questions<union:1>.header` | `header: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1310`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1310) |
| `questions<union:1>.options` | `options: [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1317`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1317) |
| `questions<union:1>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1323`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1323) |
| `questions<union:1>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1327`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1327) |
| `questions<union:1>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1331`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1331) |
| `questions<union:1>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1337`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1337) |
| `questions<union:1>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1341`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1341) |
| `questions<union:1>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1345`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1345) |
| `questions<union:1>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1353`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1353) |
| `questions<union:1>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1357`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1357) |
| `questions<union:1>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1361`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1361) |
| `questions<union:1>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1367`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1367) |
| `questions<union:1>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1371`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1371) |
| `questions<union:1>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1375`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1375) |
| `questions<union:1>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1381`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1381) |
| `questions<union:1>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1385`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1385) |
| `questions<union:1>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1389`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1389) |
| `questions<union:1>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1397`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1397) |
| `questions<union:1>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1401`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1401) |
| `questions<union:1>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1405`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1405) |
| `questions<union:1>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1411`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1411) |
| `questions<union:1>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1415`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1415) |
| `questions<union:1>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1419`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1419) |
| `questions<union:1>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1425`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1425) |
| `questions<union:1>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1429`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1429) |
| `questions<union:1>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1433`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1433) |
| `questions<union:1>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1439`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1439) |
| `questions<union:1>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1443`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1443) |
| `questions<union:1>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1447`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1447) |
| `questions<union:1>.multiSelect` | `multiSelect: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1453`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1453) |
| `questions<union:1>.question` | `question: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1459`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1459) |
| `questions<union:1>.header` | `header: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1463`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1463) |
| `questions<union:1>.options` | `options: [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1470`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1470) |
| `questions<union:1>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1476`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1476) |
| `questions<union:1>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1480`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1480) |
| `questions<union:1>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1484`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1484) |
| `questions<union:1>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1490`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1490) |
| `questions<union:1>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1494`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1494) |
| `questions<union:1>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1498`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1498) |
| `questions<union:1>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1506`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1506) |
| `questions<union:1>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1510`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1510) |
| `questions<union:1>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1514`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1514) |
| `questions<union:1>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1520`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1520) |
| `questions<union:1>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1524`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1524) |
| `questions<union:1>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1528`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1528) |
| `questions<union:1>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1534`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1534) |
| `questions<union:1>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1538`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1538) |
| `questions<union:1>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1542`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1542) |
| `questions<union:1>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1550`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1550) |
| `questions<union:1>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1554`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1554) |
| `questions<union:1>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1558`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1558) |
| `questions<union:1>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1564`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1564) |
| `questions<union:1>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1568`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1568) |
| `questions<union:1>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1572`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1572) |
| `questions<union:1>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1578`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1578) |
| `questions<union:1>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1582`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1582) |
| `questions<union:1>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1586`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1586) |
| `questions<union:1>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1592`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1592) |
| `questions<union:1>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1596`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1596) |
| `questions<union:1>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1600`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1600) |
| `questions<union:1>.multiSelect` | `multiSelect: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1606`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1606) |
| `questions<union:2>.question` | `question: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1614`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1614) |
| `questions<union:2>.header` | `header: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1618`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1618) |
| `questions<union:2>.options` | `options: [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1625`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1625) |
| `questions<union:2>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1631`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1631) |
| `questions<union:2>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1635`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1635) |
| `questions<union:2>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1639`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1639) |
| `questions<union:2>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1645`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1645) |
| `questions<union:2>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1649`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1649) |
| `questions<union:2>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1653`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1653) |
| `questions<union:2>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1661`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1661) |
| `questions<union:2>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1665`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1665) |
| `questions<union:2>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1669`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1669) |
| `questions<union:2>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1675`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1675) |
| `questions<union:2>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1679`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1679) |
| `questions<union:2>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1683`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1683) |
| `questions<union:2>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1689`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1689) |
| `questions<union:2>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1693`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1693) |
| `questions<union:2>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1697`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1697) |
| `questions<union:2>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1705`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1705) |
| `questions<union:2>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1709`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1709) |
| `questions<union:2>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1713`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1713) |
| `questions<union:2>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1719`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1719) |
| `questions<union:2>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1723`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1723) |
| `questions<union:2>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1727`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1727) |
| `questions<union:2>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1733`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1733) |
| `questions<union:2>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1737`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1737) |
| `questions<union:2>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1741`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1741) |
| `questions<union:2>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1747`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1747) |
| `questions<union:2>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1751`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1751) |
| `questions<union:2>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1755`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1755) |
| `questions<union:2>.multiSelect` | `multiSelect: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1761`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1761) |
| `questions<union:2>.question` | `question: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1767`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1767) |
| `questions<union:2>.header` | `header: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1771`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1771) |
| `questions<union:2>.options` | `options: [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1778`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1778) |
| `questions<union:2>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1784`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1784) |
| `questions<union:2>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1788`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1788) |
| `questions<union:2>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1792`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1792) |
| `questions<union:2>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1798`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1798) |
| `questions<union:2>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1802`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1802) |
| `questions<union:2>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1806`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1806) |
| `questions<union:2>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1814`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1814) |
| `questions<union:2>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1818`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1818) |
| `questions<union:2>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1822`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1822) |
| `questions<union:2>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1828`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1828) |
| `questions<union:2>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1832`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1832) |
| `questions<union:2>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1836`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1836) |
| `questions<union:2>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1842`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1842) |
| `questions<union:2>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1846`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1846) |
| `questions<union:2>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1850`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1850) |
| `questions<union:2>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1858`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1858) |
| `questions<union:2>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1862`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1862) |
| `questions<union:2>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1866`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1866) |
| `questions<union:2>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1872`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1872) |
| `questions<union:2>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1876`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1876) |
| `questions<union:2>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1880`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1880) |
| `questions<union:2>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1886`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1886) |
| `questions<union:2>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1890`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1890) |
| `questions<union:2>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1894`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1894) |
| `questions<union:2>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1900`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1900) |
| `questions<union:2>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1904`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1904) |
| `questions<union:2>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1908`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1908) |
| `questions<union:2>.multiSelect` | `multiSelect: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1914`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1914) |
| `questions<union:2>.question` | `question: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1920`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1920) |
| `questions<union:2>.header` | `header: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1924`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1924) |
| `questions<union:2>.options` | `options: [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1931`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1931) |
| `questions<union:2>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1937`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1937) |
| `questions<union:2>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1941`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1941) |
| `questions<union:2>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1945`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1945) |
| `questions<union:2>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1951`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1951) |
| `questions<union:2>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1955`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1955) |
| `questions<union:2>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1959`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1959) |
| `questions<union:2>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1967`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1967) |
| `questions<union:2>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1971`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1971) |
| `questions<union:2>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1975`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1975) |
| `questions<union:2>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1981`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1981) |
| `questions<union:2>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1985`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1985) |
| `questions<union:2>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1989`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1989) |
| `questions<union:2>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1995`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1995) |
| `questions<union:2>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1999`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1999) |
| `questions<union:2>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2003`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2003) |
| `questions<union:2>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2011`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2011) |
| `questions<union:2>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2015`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2015) |
| `questions<union:2>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2019`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2019) |
| `questions<union:2>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2025`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2025) |
| `questions<union:2>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2029`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2029) |
| `questions<union:2>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2033`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2033) |
| `questions<union:2>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2039`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2039) |
| `questions<union:2>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2043`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2043) |
| `questions<union:2>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2047`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2047) |
| `questions<union:2>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2053`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2053) |
| `questions<union:2>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2057`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2057) |
| `questions<union:2>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2061`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2061) |
| `questions<union:2>.multiSelect` | `multiSelect: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2067`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2067) |
| `questions<union:3>.question` | `question: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2075`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2075) |
| `questions<union:3>.header` | `header: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2079`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2079) |
| `questions<union:3>.options` | `options: [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2086`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2086) |
| `questions<union:3>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2092`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2092) |
| `questions<union:3>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2096`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2096) |
| `questions<union:3>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2100`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2100) |
| `questions<union:3>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2106`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2106) |
| `questions<union:3>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2110`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2110) |
| `questions<union:3>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2114`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2114) |
| `questions<union:3>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2122`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2122) |
| `questions<union:3>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2126`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2126) |
| `questions<union:3>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2130`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2130) |
| `questions<union:3>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2136`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2136) |
| `questions<union:3>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2140`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2140) |
| `questions<union:3>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2144`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2144) |
| `questions<union:3>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2150`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2150) |
| `questions<union:3>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2154`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2154) |
| `questions<union:3>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2158`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2158) |
| `questions<union:3>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2166`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2166) |
| `questions<union:3>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2170`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2170) |
| `questions<union:3>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2174`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2174) |
| `questions<union:3>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2180`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2180) |
| `questions<union:3>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2184`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2184) |
| `questions<union:3>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2188`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2188) |
| `questions<union:3>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2194`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2194) |
| `questions<union:3>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2198`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2198) |
| `questions<union:3>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2202`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2202) |
| `questions<union:3>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2208`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2208) |
| `questions<union:3>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2212`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2212) |
| `questions<union:3>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2216`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2216) |
| `questions<union:3>.multiSelect` | `multiSelect: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2222`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2222) |
| `questions<union:3>.question` | `question: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2228`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2228) |
| `questions<union:3>.header` | `header: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2232`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2232) |
| `questions<union:3>.options` | `options: [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2239`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2239) |
| `questions<union:3>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2245`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2245) |
| `questions<union:3>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2249`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2249) |
| `questions<union:3>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2253`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2253) |
| `questions<union:3>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2259`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2259) |
| `questions<union:3>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2263`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2263) |
| `questions<union:3>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2267`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2267) |
| `questions<union:3>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2275`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2275) |
| `questions<union:3>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2279`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2279) |
| `questions<union:3>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2283`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2283) |
| `questions<union:3>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2289`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2289) |
| `questions<union:3>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2293`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2293) |
| `questions<union:3>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2297`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2297) |
| `questions<union:3>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2303`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2303) |
| `questions<union:3>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2307`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2307) |
| `questions<union:3>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2311`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2311) |
| `questions<union:3>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2319`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2319) |
| `questions<union:3>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2323`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2323) |
| `questions<union:3>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2327`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2327) |
| `questions<union:3>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2333`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2333) |
| `questions<union:3>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2337`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2337) |
| `questions<union:3>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2341`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2341) |
| `questions<union:3>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2347`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2347) |
| `questions<union:3>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2351`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2351) |
| `questions<union:3>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2355`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2355) |
| `questions<union:3>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2361`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2361) |
| `questions<union:3>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2365`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2365) |
| `questions<union:3>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2369`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2369) |
| `questions<union:3>.multiSelect` | `multiSelect: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2375`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2375) |
| `questions<union:3>.question` | `question: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2381`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2381) |
| `questions<union:3>.header` | `header: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2385`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2385) |
| `questions<union:3>.options` | `options: [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2392`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2392) |
| `questions<union:3>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2398`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2398) |
| `questions<union:3>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2402`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2402) |
| `questions<union:3>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2406`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2406) |
| `questions<union:3>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2412`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2412) |
| `questions<union:3>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2416`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2416) |
| `questions<union:3>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2420`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2420) |
| `questions<union:3>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2428`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2428) |
| `questions<union:3>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2432`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2432) |
| `questions<union:3>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2436`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2436) |
| `questions<union:3>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2442`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2442) |
| `questions<union:3>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2446`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2446) |
| `questions<union:3>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2450`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2450) |
| `questions<union:3>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2456`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2456) |
| `questions<union:3>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2460`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2460) |
| `questions<union:3>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2464`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2464) |
| `questions<union:3>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2472`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2472) |
| `questions<union:3>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2476`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2476) |
| `questions<union:3>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2480`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2480) |
| `questions<union:3>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2486`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2486) |
| `questions<union:3>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2490`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2490) |
| `questions<union:3>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2494`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2494) |
| `questions<union:3>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2500`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2500) |
| `questions<union:3>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2504`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2504) |
| `questions<union:3>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2508`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2508) |
| `questions<union:3>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2514`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2514) |
| `questions<union:3>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2518`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2518) |
| `questions<union:3>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2522`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2522) |
| `questions<union:3>.multiSelect` | `multiSelect: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2528`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2528) |
| `questions<union:3>.question` | `question: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2534`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2534) |
| `questions<union:3>.header` | `header: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2538`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2538) |
| `questions<union:3>.options` | `options: [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2545`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2545) |
| `questions<union:3>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2551`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2551) |
| `questions<union:3>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2555`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2555) |
| `questions<union:3>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2559`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2559) |
| `questions<union:3>.options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2565`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2565) |
| `questions<union:3>.options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2569`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2569) |
| `questions<union:3>.options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2573`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2573) |
| `questions<union:3>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2581`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2581) |
| `questions<union:3>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2585`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2585) |
| `questions<union:3>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2589`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2589) |
| `questions<union:3>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2595`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2595) |
| `questions<union:3>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2599`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2599) |
| `questions<union:3>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2603`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2603) |
| `questions<union:3>.options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2609`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2609) |
| `questions<union:3>.options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2613`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2613) |
| `questions<union:3>.options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2617`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2617) |
| `questions<union:3>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2625`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2625) |
| `questions<union:3>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2629`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2629) |
| `questions<union:3>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2633`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2633) |
| `questions<union:3>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2639`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2639) |
| `questions<union:3>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2643`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2643) |
| `questions<union:3>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2647`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2647) |
| `questions<union:3>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2653`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2653) |
| `questions<union:3>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2657`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2657) |
| `questions<union:3>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2661`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2661) |
| `questions<union:3>.options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2667`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2667) |
| `questions<union:3>.options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2671`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2671) |
| `questions<union:3>.options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2675`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2675) |
| `questions<union:3>.multiSelect` | `multiSelect: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2681`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2681) |
| `answers` | `answers?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2687`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2687) |
| `answers.[index]` | `[k: string]: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2688`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2688) |
| `annotations` | `annotations?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2693`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2693) |
| `annotations.[index]` | `[k: string]: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2694`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2694) |
| `annotations.[index].preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2698`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2698) |
| `annotations.[index].notes` | `notes?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2702`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2702) |
| `metadata` | `metadata?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2708`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2708) |
| `metadata.source` | `source?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2712`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2712) |

<a id="sdk-sdk-tools-d-ts-askuserquestionoutput-58000442"></a>

### `sdk-tools.d.ts#AskUserQuestionOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3801`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3801)。

```ts
interface AskUserQuestionOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `questions` | `questions: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3805`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3805) |
| `questions[].question` | `question: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3809`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3809) |
| `questions[].header` | `header: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3813`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3813) |
| `questions[].options` | `options: [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ] \| [ { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; }, { label: string; description: string; preview?: string; } ]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3820`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3820) |
| `questions[].options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3826`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3826) |
| `questions[].options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3830`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3830) |
| `questions[].options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3834`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3834) |
| `questions[].options<union:0>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3840`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3840) |
| `questions[].options<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3844`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3844) |
| `questions[].options<union:0>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3848`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3848) |
| `questions[].options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3856`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3856) |
| `questions[].options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3860`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3860) |
| `questions[].options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3864`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3864) |
| `questions[].options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3870`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3870) |
| `questions[].options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3874`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3874) |
| `questions[].options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3878`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3878) |
| `questions[].options<union:1>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3884`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3884) |
| `questions[].options<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3888`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3888) |
| `questions[].options<union:1>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3892`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3892) |
| `questions[].options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3900`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3900) |
| `questions[].options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3904`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3904) |
| `questions[].options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3908`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3908) |
| `questions[].options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3914`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3914) |
| `questions[].options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3918`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3918) |
| `questions[].options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3922`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3922) |
| `questions[].options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3928`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3928) |
| `questions[].options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3932`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3932) |
| `questions[].options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3936`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3936) |
| `questions[].options<union:2>.label` | `label: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3942`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3942) |
| `questions[].options<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3946`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3946) |
| `questions[].options<union:2>.preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3950`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3950) |
| `questions[].multiSelect` | `multiSelect: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3956`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3956) |
| `answers` | `answers: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3961`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3961) |
| `answers.[index]` | `[k: string]: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3962`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3962) |
| `response` | `response?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3967`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3967) |
| `annotations` | `annotations?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3971`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3971) |
| `annotations.[index]` | `[k: string]: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3972`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3972) |
| `annotations.[index].preview` | `preview?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3976`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3976) |
| `annotations.[index].notes` | `notes?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3980`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3980) |
| `annotations.[index].unanswered` | `unanswered?: "skipped" \| "replied_in_chat" \| "dismissed"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3984`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3984) |
| `afkTimeoutMs` | `afkTimeoutMs?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3990`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3990) |

<a id="sdk-sdk-tools-d-ts-bashinput-df64f72e"></a>

### `sdk-tools.d.ts#BashInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:816`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L816)。

```ts
interface BashInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `command` | `command: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:820`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L820) |
| `timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:824`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L824) |
| `description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:840`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L840) |
| `run_in_background` | `run_in_background?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:844`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L844) |
| `dangerouslyDisableSandbox` | `dangerouslyDisableSandbox?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:848`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L848) |

<a id="sdk-sdk-tools-d-ts-bashoutput-c4dbcaaf"></a>

### `sdk-tools.d.ts#BashOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3284`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3284)。

```ts
interface BashOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `stdout` | `stdout: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3288`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3288) |
| `stderr` | `stderr: string` | 接收 CLI 诊断，可能包含私密内容。 | [`sdk-tools.d.ts:3292`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3292) |
| `rawOutputPath` | `rawOutputPath?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3296`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3296) |
| `interrupted` | `interrupted: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3300`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3300) |
| `isImage` | `isImage?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3304`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3304) |
| `backgroundTaskId` | `backgroundTaskId?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3308`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3308) |
| `backgroundedByUser` | `backgroundedByUser?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3312`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3312) |
| `timedOutAfterMs` | `timedOutAfterMs?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3316`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3316) |
| `backgroundCwdHint` | `backgroundCwdHint?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3320`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3320) |
| `backgroundEndsWithFinalResponse` | `backgroundEndsWithFinalResponse?: true` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3324`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3324) |
| `dangerouslyDisableSandbox` | `dangerouslyDisableSandbox?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3328`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3328) |
| `returnCodeInterpretation` | `returnCodeInterpretation?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3332`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3332) |
| `noOutputExpected` | `noOutputExpected?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3336`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3336) |
| `structuredContent` | `structuredContent?: unknown[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3340`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3340) |
| `persistedOutputPath` | `persistedOutputPath?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3344`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3344) |
| `persistedOutputSize` | `persistedOutputSize?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3348`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3348) |
| `staleReadFileStateHint` | `staleReadFileStateHint?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3352`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3352) |
| `ghRateLimitHint` | `ghRateLimitHint?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3356`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3356) |
| `gitOperation` | `gitOperation?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3360`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3360) |
| `gitOperation.commit` | `commit?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3361`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3361) |
| `gitOperation.commit.sha` | `sha: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3362`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3362) |
| `gitOperation.commit.kind` | `kind: "committed" \| "amended" \| "cherry-picked"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3363`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3363) |
| `gitOperation.commit.branch` | `branch?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3364`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3364) |
| `gitOperation.push` | `push?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3366`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3366) |
| `gitOperation.push.branch` | `branch: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3367`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3367) |
| `gitOperation.branch` | `branch?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3369`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3369) |
| `gitOperation.branch.ref` | `ref: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3370`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3370) |
| `gitOperation.branch.action` | `action: "merged" \| "rebased"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3371`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3371) |
| `gitOperation.pr` | `pr?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3373`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3373) |
| `gitOperation.pr.number` | `number: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3374`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3374) |
| `gitOperation.pr.url` | `url?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3375`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3375) |
| `gitOperation.pr.action` | `action: "created" \| "edited" \| "merged" \| "commented" \| "closed" \| "reopened" \| "ready" \| "draft" \| "auto-merge-enabled" \| "auto-merge-disabled"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3376`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3376) |

<a id="sdk-sdk-tools-d-ts-claudedesigninput-52d1a4ec"></a>

### `sdk-tools.d.ts#ClaudeDesignInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2757`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2757)。

```ts
interface ClaudeDesignInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `operation` | `operation: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2761`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2761) |
| `arguments` | `arguments: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2765`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2765) |
| `arguments.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2766`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2766) |

<a id="sdk-sdk-tools-d-ts-claudedesignoutput-f3558ea5"></a>

### `sdk-tools.d.ts#ClaudeDesignOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4222`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4222)。

```ts
interface ClaudeDesignOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `operation` | `operation: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4223`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4223) |
| `content` | `content: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4224`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4224) |
| `content[].[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4225`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4225) |
| `isError` | `isError?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4227`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4227) |

<a id="sdk-sdk-tools-d-ts-croncreateinput-186b2536"></a>

### `sdk-tools.d.ts#CronCreateInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2903`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2903)。

```ts
interface CronCreateInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `cron` | `cron: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2907`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2907) |
| `prompt` | `prompt: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2911`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2911) |
| `recurring` | `recurring?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2915`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2915) |
| `durable` | `durable?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2919`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2919) |

<a id="sdk-sdk-tools-d-ts-croncreateoutput-7df41fca"></a>

### `sdk-tools.d.ts#CronCreateOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4185`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4185)。

```ts
interface CronCreateOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4186`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4186) |
| `humanSchedule` | `humanSchedule: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4187`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4187) |
| `recurring` | `recurring: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4188`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4188) |
| `durable` | `durable?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4189`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4189) |
| `nextFireAt` | `nextFireAt?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4193`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4193) |

<a id="sdk-sdk-tools-d-ts-crondeleteinput-1ac8dea2"></a>

### `sdk-tools.d.ts#CronDeleteInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2921`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2921)。

```ts
interface CronDeleteInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2925`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2925) |

<a id="sdk-sdk-tools-d-ts-crondeleteoutput-656c9d8f"></a>

### `sdk-tools.d.ts#CronDeleteOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4195`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4195)。

```ts
interface CronDeleteOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4196`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4196) |

<a id="sdk-sdk-tools-d-ts-cronlistinput-01de967e"></a>

### `sdk-tools.d.ts#CronListInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2927`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2927)。

```ts
interface CronListInput
```

<a id="sdk-sdk-tools-d-ts-cronlistoutput-c22e2e5b"></a>

### `sdk-tools.d.ts#CronListOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4198`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4198)。

```ts
interface CronListOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `jobs` | `jobs: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4199`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4199) |
| `jobs[].id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4200`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4200) |
| `jobs[].cron` | `cron: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4201`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4201) |
| `jobs[].humanSchedule` | `humanSchedule: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4202`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4202) |
| `jobs[].prompt` | `prompt: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4203`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4203) |
| `jobs[].recurring` | `recurring?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4204`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4204) |
| `jobs[].durable` | `durable?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4205`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4205) |
| `jobs[].nextFireAt` | `nextFireAt?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4209`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4209) |

<a id="sdk-sdk-tools-d-ts-enterplanmodeinput-27a57151"></a>

### `sdk-tools.d.ts#EnterPlanModeInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2803`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2803)。

```ts
interface EnterPlanModeInput
```

<a id="sdk-sdk-tools-d-ts-enterplanmodeoutput-9bbcaefe"></a>

### `sdk-tools.d.ts#EnterPlanModeOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4142`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4142)。

```ts
interface EnterPlanModeOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4146`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4146) |

<a id="sdk-sdk-tools-d-ts-enterworktreeinput-97fdd859"></a>

### `sdk-tools.d.ts#EnterWorktreeInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3264`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3264)。

```ts
interface EnterWorktreeInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `name` | `name?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3268`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3268) |
| `path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3272`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3272) |

<a id="sdk-sdk-tools-d-ts-enterworktreeoutput-f1790fd3"></a>

### `sdk-tools.d.ts#EnterWorktreeOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3996`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3996)。

```ts
interface EnterWorktreeOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `worktreePath` | `worktreePath: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3997`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3997) |
| `worktreeBranch` | `worktreeBranch?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3998`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3998) |
| `message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3999`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3999) |

<a id="sdk-sdk-tools-d-ts-exitplanmodeinput-2542cc9c"></a>

### `sdk-tools.d.ts#ExitPlanModeInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:850`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L850)。

```ts
interface ExitPlanModeInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `allowedPrompts` | `allowedPrompts?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:854`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L854) |
| `allowedPrompts[].tool` | `tool: "Bash"` | 定义 SDK 托管的 MCP 工具及输入校验。 | [`sdk-tools.d.ts:858`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L858) |
| `allowedPrompts[].prompt` | `prompt: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:862`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L862) |
| `[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:864`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L864) |

<a id="sdk-sdk-tools-d-ts-exitplanmodeoutput-2b6f4258"></a>

### `sdk-tools.d.ts#ExitPlanModeOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3390`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3390)。

```ts
interface ExitPlanModeOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `plan` | `plan: string \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3394`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3394) |
| `isAgent` | `isAgent: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3395`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3395) |
| `filePath` | `filePath?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3399`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3399) |
| `hasTaskTool` | `hasTaskTool?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3403`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3403) |
| `planWasEdited` | `planWasEdited?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3407`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3407) |
| `awaitingLeaderApproval` | `awaitingLeaderApproval?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3411`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3411) |
| `requestId` | `requestId?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3415`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3415) |

<a id="sdk-sdk-tools-d-ts-exitworktreeinput-1899aa1c"></a>

### `sdk-tools.d.ts#ExitWorktreeInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3274`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3274)。

```ts
interface ExitWorktreeInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `action` | `action: "keep" \| "remove"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3278`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3278) |
| `discard_changes` | `discard_changes?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3282`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3282) |

<a id="sdk-sdk-tools-d-ts-exitworktreeoutput-a8fc0ff1"></a>

### `sdk-tools.d.ts#ExitWorktreeOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4001`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4001)。

```ts
interface ExitWorktreeOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `action` | `action: "keep" \| "remove"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4002`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4002) |
| `originalCwd` | `originalCwd: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4003`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4003) |
| `worktreePath` | `worktreePath: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4004`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4004) |
| `worktreeBranch` | `worktreeBranch?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4005`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4005) |
| `tmuxSessionName` | `tmuxSessionName?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4006`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4006) |
| `discardedFiles` | `discardedFiles?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4007`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4007) |
| `discardedCommits` | `discardedCommits?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4008`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4008) |
| `message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4009`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4009) |

<a id="sdk-sdk-tools-d-ts-fileeditinput-60f83d20"></a>

### `sdk-tools.d.ts#FileEditInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:866`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L866)。

```ts
interface FileEditInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `file_path` | `file_path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:870`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L870) |
| `old_string` | `old_string: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:874`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L874) |
| `new_string` | `new_string: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:878`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L878) |
| `replace_all` | `replace_all?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:882`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L882) |

<a id="sdk-sdk-tools-d-ts-fileeditoutput-79ad4f17"></a>

### `sdk-tools.d.ts#FileEditOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3417`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3417)。

```ts
interface FileEditOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `filePath` | `filePath: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3421`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3421) |
| `oldString` | `oldString: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3425`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3425) |
| `newString` | `newString: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3429`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3429) |
| `originalFile` | `originalFile: string \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3433`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3433) |
| `structuredPatch` | `structuredPatch: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3437`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3437) |
| `structuredPatch[].oldStart` | `oldStart: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3438`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3438) |
| `structuredPatch[].oldLines` | `oldLines: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3439`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3439) |
| `structuredPatch[].newStart` | `newStart: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3440`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3440) |
| `structuredPatch[].newLines` | `newLines: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3441`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3441) |
| `structuredPatch[].lines` | `lines: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3442`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3442) |
| `userModified` | `userModified: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3447`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3447) |
| `replaceAll` | `replaceAll: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3451`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3451) |
| `gitDiff` | `gitDiff?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3452`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3452) |
| `gitDiff.filename` | `filename: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3453`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3453) |
| `gitDiff.status` | `status: "modified" \| "added"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3454`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3454) |
| `gitDiff.additions` | `additions: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3455`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3455) |
| `gitDiff.deletions` | `deletions: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3456`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3456) |
| `gitDiff.changes` | `changes: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3457`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3457) |
| `gitDiff.patch` | `patch: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3458`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3458) |
| `gitDiff.repository` | `repository?: string \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3462`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3462) |
| `staged` | `staged?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3467`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3467) |

<a id="sdk-sdk-tools-d-ts-filereadinput-47707b15"></a>

### `sdk-tools.d.ts#FileReadInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:884`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L884)。

```ts
interface FileReadInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `file_path` | `file_path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:888`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L888) |
| `offset` | `offset?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:892`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L892) |
| `limit` | `limit?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:896`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L896) |
| `pages` | `pages?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:900`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L900) |
| `allow_large` | `allow_large?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:904`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L904) |

<a id="sdk-sdk-tools-d-ts-filereadoutput-f100b836"></a>

### `sdk-tools.d.ts#FileReadOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:209`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L209)。

```ts
type FileReadOutput = {…} | {…} | {…} | {…} | {…} | {…}
```

联合分支：`{…}`、`{…}`、`{…}`、`{…}`、`{…}`、`{…}`。

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<union:0>.type` | `type: "text"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:211`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L211) |
| `<union:0>.file` | `file: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:212`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L212) |
| `<union:0>.file.filePath` | `filePath: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:216`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L216) |
| `<union:0>.file.content` | `content: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:220`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L220) |
| `<union:0>.file.numLines` | `numLines: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:224`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L224) |
| `<union:0>.file.startLine` | `startLine: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:228`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L228) |
| `<union:0>.file.totalLines` | `totalLines: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:232`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L232) |
| `<union:0>.file.truncatedByTokenCap` | `truncatedByTokenCap?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:236`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L236) |
| `<union:0>.artifactRead` | `artifactRead?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:241`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L241) |
| `<union:0>.artifactRead.slug` | `slug: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:242`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L242) |
| `<union:0>.artifactRead.ver` | `ver: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:243`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L243) |
| `<union:1>.type` | `type: "image"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:247`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L247) |
| `<union:1>.file` | `file: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:248`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L248) |
| `<union:1>.file.base64` | `base64: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:252`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L252) |
| `<union:1>.file.type` | `type: "image/jpeg" \| "image/png" \| "image/gif" \| "image/webp"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:256`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L256) |
| `<union:1>.file.originalSize` | `originalSize: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:260`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L260) |
| `<union:1>.file.dimensions` | `dimensions?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:264`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L264) |
| `<union:1>.file.dimensions.originalWidth` | `originalWidth?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:268`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L268) |
| `<union:1>.file.dimensions.originalHeight` | `originalHeight?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:272`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L272) |
| `<union:1>.file.dimensions.displayWidth` | `displayWidth?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:276`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L276) |
| `<union:1>.file.dimensions.displayHeight` | `displayHeight?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:280`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L280) |
| `<union:2>.type` | `type: "notebook"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:285`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L285) |
| `<union:2>.file` | `file: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:286`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L286) |
| `<union:2>.file.filePath` | `filePath: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:290`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L290) |
| `<union:2>.file.cells` | `cells: unknown[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:294`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L294) |
| `<union:3>.type` | `type: "pdf"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:298`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L298) |
| `<union:3>.file` | `file: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:299`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L299) |
| `<union:3>.file.filePath` | `filePath: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:303`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L303) |
| `<union:3>.file.base64` | `base64: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:307`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L307) |
| `<union:3>.file.originalSize` | `originalSize: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:311`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L311) |
| `<union:4>.type` | `type: "parts"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:315`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L315) |
| `<union:4>.file` | `file: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:316`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L316) |
| `<union:4>.file.filePath` | `filePath: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:320`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L320) |
| `<union:4>.file.originalSize` | `originalSize: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:324`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L324) |
| `<union:4>.file.count` | `count: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:328`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L328) |
| `<union:4>.file.outputDir` | `outputDir: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:332`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L332) |
| `<union:4>.firstPage` | `firstPage?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:337`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L337) |
| `<union:4>.pages` | `pages?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:341`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L341) |
| `<union:4>.pages[].base64` | `base64: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:345`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L345) |
| `<union:4>.pages[].mediaType` | `mediaType: "image/jpeg" \| "image/png" \| "image/gif" \| "image/webp"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:349`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L349) |
| `<union:4>.pages[].error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:353`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L353) |
| `<union:5>.type` | `type: "file_unchanged"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:357`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L357) |
| `<union:5>.file` | `file: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:358`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L358) |
| `<union:5>.file.filePath` | `filePath: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:362`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L362) |
| `<union:5>.source` | `source?: "seeded"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:367`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L367) |

<a id="sdk-sdk-tools-d-ts-filewriteinput-6266d114"></a>

### `sdk-tools.d.ts#FileWriteInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:906`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L906)。

```ts
interface FileWriteInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `file_path` | `file_path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:910`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L910) |
| `content` | `content: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:914`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L914) |

<a id="sdk-sdk-tools-d-ts-filewriteoutput-552613b6"></a>

### `sdk-tools.d.ts#FileWriteOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3469`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3469)。

```ts
interface FileWriteOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: "create" \| "update"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3473`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3473) |
| `filePath` | `filePath: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3477`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3477) |
| `content` | `content: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3481`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3481) |
| `structuredPatch` | `structuredPatch: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3485`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3485) |
| `structuredPatch[].oldStart` | `oldStart: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3486`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3486) |
| `structuredPatch[].oldLines` | `oldLines: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3487`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3487) |
| `structuredPatch[].newStart` | `newStart: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3488`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3488) |
| `structuredPatch[].newLines` | `newLines: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3489`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3489) |
| `structuredPatch[].lines` | `lines: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3490`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3490) |
| `originalFile` | `originalFile: string \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3495`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3495) |
| `gitDiff` | `gitDiff?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3496`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3496) |
| `gitDiff.filename` | `filename: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3497`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3497) |
| `gitDiff.status` | `status: "modified" \| "added"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3498`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3498) |
| `gitDiff.additions` | `additions: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3499`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3499) |
| `gitDiff.deletions` | `deletions: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3500`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3500) |
| `gitDiff.changes` | `changes: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3501`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3501) |
| `gitDiff.patch` | `patch: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3502`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3502) |
| `gitDiff.repository` | `repository?: string \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3506`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3506) |
| `userModified` | `userModified?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3511`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3511) |
| `staged` | `staged?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3515`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3515) |

<a id="sdk-sdk-tools-d-ts-globinput-07e878e3"></a>

### `sdk-tools.d.ts#GlobInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:916`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L916)。

```ts
interface GlobInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `pattern` | `pattern: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:920`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L920) |
| `path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:924`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L924) |

<a id="sdk-sdk-tools-d-ts-globoutput-a64e0041"></a>

### `sdk-tools.d.ts#GlobOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3517`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3517)。

```ts
interface GlobOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `durationMs` | `durationMs: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3521`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3521) |
| `numFiles` | `numFiles: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3525`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3525) |
| `filenames` | `filenames: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3529`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3529) |
| `truncated` | `truncated: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3533`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3533) |
| `totalMatches` | `totalMatches?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3537`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3537) |
| `countIsComplete` | `countIsComplete?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3541`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3541) |

<a id="sdk-sdk-tools-d-ts-grepinput-b8ce2233"></a>

### `sdk-tools.d.ts#GrepInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:926`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L926)。

```ts
interface GrepInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `pattern` | `pattern: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:930`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L930) |
| `path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:934`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L934) |
| `glob` | `glob?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:938`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L938) |
| `output_mode` | `output_mode?: "content" \| "files_with_matches" \| "count"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:942`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L942) |
| `-B` | `-B?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:946`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L946) |
| `-A` | `-A?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:950`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L950) |
| `-C` | `-C?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:954`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L954) |
| `context` | `context?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:958`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L958) |
| `-n` | `-n?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:962`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L962) |
| `-i` | `-i?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:966`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L966) |
| `-o` | `-o?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:970`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L970) |
| `type` | `type?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:974`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L974) |
| `head_limit` | `head_limit?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:978`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L978) |
| `offset` | `offset?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:982`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L982) |
| `multiline` | `multiline?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:986`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L986) |

<a id="sdk-sdk-tools-d-ts-grepoutput-cbc25541"></a>

### `sdk-tools.d.ts#GrepOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3543`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3543)。

```ts
interface GrepOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `mode` | `mode?: "content" \| "files_with_matches" \| "count"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3544`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3544) |
| `numFiles` | `numFiles: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3545`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3545) |
| `filenames` | `filenames: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3546`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3546) |
| `content` | `content?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3547`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3547) |
| `numLines` | `numLines?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3548`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3548) |
| `numMatches` | `numMatches?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3549`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3549) |
| `totalFiles` | `totalFiles?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3550`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3550) |
| `totalLines` | `totalLines?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3551`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3551) |
| `appliedLimit` | `appliedLimit?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3552`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3552) |
| `appliedOffset` | `appliedOffset?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3553`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3553) |

<a id="sdk-sdk-tools-d-ts-listmcpresourcesinput-2c017e4d"></a>

### `sdk-tools.d.ts#ListMcpResourcesInput`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:998`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L998)。

```ts
interface ListMcpResourcesInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `server` | `server?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1002`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1002) |

<a id="sdk-sdk-tools-d-ts-listmcpresourcesoutput-c7c14304"></a>

### `sdk-tools.d.ts#ListMcpResourcesOutput`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:369`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L369)。

```ts
type ListMcpResourcesOutput = {…}[]
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `[].uri` | `uri: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:373`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L373) |
| `[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:377`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L377) |
| `[].mimeType` | `mimeType?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:381`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L381) |
| `[].description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:385`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L385) |
| `[].server` | `server: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:389`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L389) |

<a id="sdk-sdk-tools-d-ts-mcpinput-8d39c1cb"></a>

### `sdk-tools.d.ts#McpInput`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:1010`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1010)。

```ts
interface McpInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1011`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1011) |

<a id="sdk-sdk-tools-d-ts-mcpoutput-4e3c6ced"></a>

### `sdk-tools.d.ts#McpOutput`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:420`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L420)。

```ts
type McpOutput = string | {…}[] | {…}
```

联合分支：`string`、`{…}[]`、`{…}`。

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<union:1>[].type` | `type: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:423`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L423) |
| `<union:1>[].[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:424`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L424) |
| `<union:2>.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:427`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L427) |

<a id="sdk-sdk-tools-d-ts-monitorinput-62ca008b"></a>

### `sdk-tools.d.ts#MonitorInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2979`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2979)。

```ts
interface MonitorInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2983`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2983) |
| `timeout_ms` | `timeout_ms: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2987`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2987) |
| `command` | `command?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2991`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2991) |
| `ws` | `ws?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2995`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2995) |
| `ws.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2996`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2996) |
| `ws.protocols` | `protocols?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2997`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2997) |

<a id="sdk-sdk-tools-d-ts-monitoroutput-080a5491"></a>

### `sdk-tools.d.ts#MonitorOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4112`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4112)。

```ts
interface MonitorOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `taskId` | `taskId: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4116`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4116) |
| `timeoutMs` | `timeoutMs: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4120`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4120) |
| `persistent` | `persistent?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4124`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4124) |

<a id="sdk-sdk-tools-d-ts-notebookeditinput-b9d9281a"></a>

### `sdk-tools.d.ts#NotebookEditInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:1013`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1013)。

```ts
interface NotebookEditInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `notebook_path` | `notebook_path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1017`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1017) |
| `cell_id` | `cell_id?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1021`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1021) |
| `new_source` | `new_source: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1025`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1025) |
| `cell_type` | `cell_type?: "code" \| "markdown"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1029`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1029) |
| `edit_mode` | `edit_mode?: "replace" \| "insert" \| "delete"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1033`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1033) |

<a id="sdk-sdk-tools-d-ts-notebookeditoutput-65690323"></a>

### `sdk-tools.d.ts#NotebookEditOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3573`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3573)。

```ts
interface NotebookEditOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `new_source` | `new_source: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3577`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3577) |
| `old_source` | `old_source?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3581`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3581) |
| `cell_id` | `cell_id?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3585`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3585) |
| `cell_type` | `cell_type: "code" \| "markdown"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3589`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3589) |
| `language` | `language: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3593`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3593) |
| `edit_mode` | `edit_mode: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3597`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3597) |
| `error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3601`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3601) |
| `notebook_path` | `notebook_path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3605`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3605) |
| `original_file` | `original_file: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3609`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3609) |
| `updated_file` | `updated_file: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3613`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3613) |

<a id="sdk-sdk-tools-d-ts-offerchromesetupinput-bfc47b91"></a>

### `sdk-tools.d.ts#OfferChromeSetupInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2972`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2972)。

```ts
interface OfferChromeSetupInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `reason` | `reason?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2976`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2976) |

<a id="sdk-sdk-tools-d-ts-offerchromesetupoutput-903a6ed2"></a>

### `sdk-tools.d.ts#OfferChromeSetupOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4055`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4055)。

```ts
interface OfferChromeSetupOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `outcome` | `outcome: "connected" \| "not_now" \| "no_attempt_yet"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4056`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4056) |

<a id="sdk-sdk-tools-d-ts-projectsinput-40836538"></a>

### `sdk-tools.d.ts#ProjectsInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2769`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2769)。

```ts
interface ProjectsInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `method` | `method: "project_info" \| "project_read" \| "project_search" \| "project_write" \| "project_delete" \| "project_memory_list" \| "project_memory_read"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2770`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2770) |
| `path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2781`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2781) |
| `content` | `content?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2785`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2785) |
| `local_path` | `local_path?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2789`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2789) |
| `present_to_user` | `present_to_user?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2793`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2793) |
| `query` | `query?: string` | 创建消息异步流并控制 Agent 运行；本地入口会启动 CLI。 | [`sdk-tools.d.ts:2797`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2797) |
| `n` | `n?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2801`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2801) |

<a id="sdk-sdk-tools-d-ts-projectsoutput-7eee074f"></a>

### `sdk-tools.d.ts#ProjectsOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:689`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L689)。

```ts
type ProjectsOutput = {…} | {…} | {…} | {…} | {…} | {…} | {…}
```

联合分支：`{…}`、`{…}`、`{…}`、`{…}`、`{…}`、`{…}`、`{…}`。

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<union:0>.method` | `method: "project_info"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:691`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L691) |
| `<union:0>.notice` | `notice?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:692`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L692) |
| `<union:0>.local_file` | `local_file?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:693`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L693) |
| `<union:0>.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:694`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L694) |
| `<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:695`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L695) |
| `<union:0>.instructions` | `instructions: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:696`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L696) |
| `<union:0>.docs` | `docs: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:697`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L697) |
| `<union:0>.docs[].path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:698`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L698) |
| `<union:0>.docs[].created_at` | `created_at: string \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:699`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L699) |
| `<union:0>.files` | `files?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:701`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L701) |
| `<union:0>.files[].path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:702`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L702) |
| `<union:0>.files[].file_kind` | `file_kind: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:703`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L703) |
| `<union:0>.files[].created_at` | `created_at: string \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:704`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L704) |
| `<union:0>.sync_sources` | `sync_sources?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:706`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L706) |
| `<union:0>.sync_sources[].type` | `type: string \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:707`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L707) |
| `<union:0>.sync_sources[].config` | `config: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:708`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L708) |
| `<union:0>.sync_sources[].config.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:709`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L709) |
| `<union:0>.knowledge` | `knowledge: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:712`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L712) |
| `<union:0>.knowledge.knowledge_size` | `knowledge_size: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:713`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L713) |
| `<union:0>.knowledge.max_knowledge_size` | `max_knowledge_size: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:714`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L714) |
| `<union:1>.method` | `method: "project_read"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:718`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L718) |
| `<union:1>.notice` | `notice?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:719`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L719) |
| `<union:1>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:720`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L720) |
| `<union:1>.file_kind` | `file_kind?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:721`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L721) |
| `<union:1>.content` | `content?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:722`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L722) |
| `<union:1>.local_file` | `local_file?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:723`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L723) |
| `<union:1>.created_at` | `created_at: string \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:724`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L724) |
| `<union:2>.method` | `method: "project_search"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:727`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L727) |
| `<union:2>.notice` | `notice?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:728`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L728) |
| `<union:2>.rag` | `rag: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:729`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L729) |
| `<union:2>.hits` | `hits?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:730`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L730) |
| `<union:2>.hits[].name` | `name?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:731`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L731) |
| `<union:2>.hits[].doc_uuid` | `doc_uuid?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:732`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L732) |
| `<union:2>.hits[].text` | `text?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:733`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L733) |
| `<union:2>.docs` | `docs?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:735`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L735) |
| `<union:3>.method` | `method: "project_write"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:738`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L738) |
| `<union:3>.notice` | `notice?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:739`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L739) |
| `<union:3>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:740`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L740) |
| `<union:3>.doc_uuid` | `doc_uuid: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:741`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L741) |
| `<union:3>.replaced` | `replaced: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:742`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L742) |
| `<union:3>.present_to_user` | `present_to_user?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:743`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L743) |
| `<union:3>.local_path` | `local_path?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:744`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L744) |
| `<union:4>.method` | `method: "project_delete"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:747`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L747) |
| `<union:4>.notice` | `notice?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:748`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L748) |
| `<union:4>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:749`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L749) |
| `<union:4>.deleted` | `deleted: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:750`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L750) |
| `<union:5>.method` | `method: "project_memory_list"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:753`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L753) |
| `<union:5>.notice` | `notice?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:754`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L754) |
| `<union:5>.files` | `files: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:755`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L755) |
| `<union:5>.files[].path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:756`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L756) |
| `<union:5>.files[].size_bytes` | `size_bytes: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:757`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L757) |
| `<union:5>.files[].updated_at` | `updated_at: string \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:758`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L758) |
| `<union:5>.files[].truncated` | `truncated: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:759`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L759) |
| `<union:5>.truncated` | `truncated: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:761`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L761) |
| `<union:6>.method` | `method: "project_memory_read"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:764`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L764) |
| `<union:6>.notice` | `notice?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:765`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L765) |
| `<union:6>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:766`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L766) |
| `<union:6>.content` | `content?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:767`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L767) |
| `<union:6>.local_file` | `local_file?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:768`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L768) |
| `<union:6>.size_bytes` | `size_bytes: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:769`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L769) |
| `<union:6>.updated_at` | `updated_at: string \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:770`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L770) |
| `<union:6>.truncated` | `truncated: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:771`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L771) |

<a id="sdk-sdk-tools-d-ts-proposegoalinput-ad84bad2"></a>

### `sdk-tools.d.ts#ProposeGoalInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3151`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3151)。

```ts
interface ProposeGoalInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `condition` | `condition: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3155`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3155) |
| `ask_user` | `ask_user?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3159`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3159) |

<a id="sdk-sdk-tools-d-ts-proposegoaloutput-e3f16c45"></a>

### `sdk-tools.d.ts#ProposeGoalOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4132`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4132)。

```ts
interface ProposeGoalOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `condition` | `condition: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4136`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4136) |
| `askUser` | `askUser: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4140`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4140) |

<a id="sdk-sdk-tools-d-ts-proposeskillsinput-2bd38f6a"></a>

### `sdk-tools.d.ts#ProposeSkillsInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3000`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3000)。

```ts
interface ProposeSkillsInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `proposals` | `proposals: [ { name: string; kind: "new" \| "improvement"; target?: string; description: string; evidence?: string[]; skillMd: string; } ] \| [ { name: string; kind: "new" \| "improvement"; target?: string; description: string; evidence?: string[]; skillMd: string; }, { name: string; kind: "new" \| "improvement"; target?: string; description: string; evidence?: string[]; skillMd: string; } ] \| [ { name: string; kind: "new" \| "improvement"; target?: string; description: string; evidence?: string[]; skillMd: string; }, { name: string; kind: "new" \| "improvement"; target?: string; description: string; evidence?: string[]; skillMd: string; }, { name: string; kind: "new" \| "improvement"; target?: string; description: string; evidence?: string[]; skillMd: string; } ]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3005`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3005) |
| `proposals<union:0>.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3011`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3011) |
| `proposals<union:0>.kind` | `kind: "new" \| "improvement"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3012`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3012) |
| `proposals<union:0>.target` | `target?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3016`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3016) |
| `proposals<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3020`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3020) |
| `proposals<union:0>.evidence` | `evidence?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3024`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3024) |
| `proposals<union:0>.skillMd` | `skillMd: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3028`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3028) |
| `proposals<union:1>.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3036`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3036) |
| `proposals<union:1>.kind` | `kind: "new" \| "improvement"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3037`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3037) |
| `proposals<union:1>.target` | `target?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3041`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3041) |
| `proposals<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3045`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3045) |
| `proposals<union:1>.evidence` | `evidence?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3049`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3049) |
| `proposals<union:1>.skillMd` | `skillMd: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3053`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3053) |
| `proposals<union:1>.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3059`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3059) |
| `proposals<union:1>.kind` | `kind: "new" \| "improvement"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3060`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3060) |
| `proposals<union:1>.target` | `target?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3064`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3064) |
| `proposals<union:1>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3068`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3068) |
| `proposals<union:1>.evidence` | `evidence?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3072`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3072) |
| `proposals<union:1>.skillMd` | `skillMd: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3076`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3076) |
| `proposals<union:2>.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3084`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3084) |
| `proposals<union:2>.kind` | `kind: "new" \| "improvement"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3085`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3085) |
| `proposals<union:2>.target` | `target?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3089`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3089) |
| `proposals<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3093`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3093) |
| `proposals<union:2>.evidence` | `evidence?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3097`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3097) |
| `proposals<union:2>.skillMd` | `skillMd: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3101`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3101) |
| `proposals<union:2>.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3107`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3107) |
| `proposals<union:2>.kind` | `kind: "new" \| "improvement"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3108`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3108) |
| `proposals<union:2>.target` | `target?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3112`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3112) |
| `proposals<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3116`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3116) |
| `proposals<union:2>.evidence` | `evidence?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3120`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3120) |
| `proposals<union:2>.skillMd` | `skillMd: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3124`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3124) |
| `proposals<union:2>.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3130`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3130) |
| `proposals<union:2>.kind` | `kind: "new" \| "improvement"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3131`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3131) |
| `proposals<union:2>.target` | `target?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3135`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3135) |
| `proposals<union:2>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3139`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3139) |
| `proposals<union:2>.evidence` | `evidence?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3143`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3143) |
| `proposals<union:2>.skillMd` | `skillMd: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3147`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3147) |

<a id="sdk-sdk-tools-d-ts-proposeskillsoutput-70005e84"></a>

### `sdk-tools.d.ts#ProposeSkillsOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4126`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4126)。

```ts
interface ProposeSkillsOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `proposalCount` | `proposalCount: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4130`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4130) |

<a id="sdk-sdk-tools-d-ts-pushnotificationinput-e505c43e"></a>

### `sdk-tools.d.ts#PushNotificationInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3257`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3257)。

```ts
interface PushNotificationInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3261`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3261) |
| `status` | `status: "proactive"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3262`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3262) |

<a id="sdk-sdk-tools-d-ts-pushnotificationoutput-85ad69a3"></a>

### `sdk-tools.d.ts#PushNotificationOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4212`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4212)。

```ts
interface PushNotificationOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4213`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4213) |
| `pushSent` | `pushSent?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4214`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4214) |
| `localSent` | `localSent?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4215`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4215) |
| `disabledReason` | `disabledReason?: "config_off" \| "user_present" \| "no_transport"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4216`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4216) |
| `sentAt` | `sentAt?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4220`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4220) |

<a id="sdk-sdk-tools-d-ts-readmcpresourcedirinput-4dee3e97"></a>

### `sdk-tools.d.ts#ReadMcpResourceDirInput`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:1035`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1035)。

```ts
interface ReadMcpResourceDirInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `server` | `server: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1039`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1039) |
| `uri` | `uri: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1043`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1043) |

<a id="sdk-sdk-tools-d-ts-readmcpresourcediroutput-cc08a28e"></a>

### `sdk-tools.d.ts#ReadMcpResourceDirOutput`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3615`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3615)。

```ts
interface ReadMcpResourceDirOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `resources` | `resources: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3619`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3619) |
| `resources[].uri` | `uri: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3623`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3623) |
| `resources[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3627`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3627) |
| `resources[].mimeType` | `mimeType?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3631`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3631) |
| `error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3636`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3636) |

<a id="sdk-sdk-tools-d-ts-readmcpresourceinput-383d26ef"></a>

### `sdk-tools.d.ts#ReadMcpResourceInput`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:1045`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1045)。

```ts
interface ReadMcpResourceInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `server` | `server: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1049`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1049) |
| `uri` | `uri: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1053`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1053) |

<a id="sdk-sdk-tools-d-ts-readmcpresourceoutput-85def0a6"></a>

### `sdk-tools.d.ts#ReadMcpResourceOutput`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3638`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3638)。

```ts
interface ReadMcpResourceOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `contents` | `contents: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3639`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3639) |
| `contents[].uri` | `uri: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3643`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3643) |
| `contents[].mimeType` | `mimeType?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3647`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3647) |
| `contents[].text` | `text?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3651`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3651) |
| `contents[].blobSavedTo` | `blobSavedTo?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3655`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3655) |
| `error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3660`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3660) |

<a id="sdk-sdk-tools-d-ts-readnotificationsinput-13e19e68"></a>

### `sdk-tools.d.ts#ReadNotificationsInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2978`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2978)。

```ts
interface ReadNotificationsInput
```

<a id="sdk-sdk-tools-d-ts-readnotificationsoutput-4b73ee9b"></a>

### `sdk-tools.d.ts#ReadNotificationsOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4058`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4058)。

```ts
interface ReadNotificationsOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `notifications` | `notifications: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4059`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4059) |
| `notifications[].notification_id` | `notification_id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4063`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4063) |
| `notifications[].origin` | `origin: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4067`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4067) |
| `notifications[].queued_at` | `queued_at: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4071`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4071) |
| `notifications[].content` | `content: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4075`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4075) |
| `notifications[].arrived_at` | `arrived_at?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4079`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4079) |
| `remaining` | `remaining: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4084`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4084) |
| `read_at` | `read_at?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4088`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4088) |

<a id="sdk-sdk-tools-d-ts-refreshmcptoolsinput-c6836941"></a>

### `sdk-tools.d.ts#RefreshMcpToolsInput`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:1004`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1004)。

```ts
interface RefreshMcpToolsInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `server` | `server?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1008`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1008) |

<a id="sdk-sdk-tools-d-ts-refreshmcptoolsoutput-2e4b10aa"></a>

### `sdk-tools.d.ts#RefreshMcpToolsOutput`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:391`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L391)。

```ts
type RefreshMcpToolsOutput = {…}[]
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `[].server` | `server: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:395`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L395) |
| `[].status` | `status: "refreshed" \| "error" \| "not_connected"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:399`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L399) |
| `[].toolCount` | `toolCount?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:403`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L403) |
| `[].added` | `added?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:407`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L407) |
| `[].removed` | `removed?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:411`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L411) |
| `[].error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:415`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L415) |

<a id="sdk-sdk-tools-d-ts-remotetriggerinput-4e7cac8c"></a>

### `sdk-tools.d.ts#RemoteTriggerInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2950`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2950)。

```ts
interface RemoteTriggerInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `action` | `action: "list" \| "get" \| "create" \| "update" \| "run" \| "create_webhook_trigger" \| "list_runs" \| "get_run_log"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2951`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2951) |
| `trigger_id` | `trigger_id?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2955`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2955) |
| `session_id` | `session_id?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2959`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2959) |
| `cursor` | `cursor?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2963`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2963) |
| `body` | `body?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2967`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2967) |
| `body.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2968`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2968) |

<a id="sdk-sdk-tools-d-ts-remotetriggeroutput-673c21a2"></a>

### `sdk-tools.d.ts#RemoteTriggerOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4046`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4046)。

```ts
interface RemoteTriggerOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `status` | `status: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4047`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4047) |
| `json` | `json: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4048`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4048) |
| `summary` | `summary?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4049`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4049) |

<a id="sdk-sdk-tools-d-ts-reportfindingsinput-2527ffbe"></a>

### `sdk-tools.d.ts#ReportFindingsInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:1055`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1055)。

```ts
interface ReportFindingsInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `level` | `level?: "low" \| "medium" \| "high" \| "xhigh" \| "max"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1059`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1059) |
| `findings` | `findings: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1065`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1065) |
| `findings[].file` | `file: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1069`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1069) |
| `findings[].line` | `line?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1073`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1073) |
| `findings[].summary` | `summary: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1077`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1077) |
| `findings[].short_summary` | `short_summary?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1081`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1081) |
| `findings[].failure_scenario` | `failure_scenario: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1085`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1085) |
| `findings[].category` | `category?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1089`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1089) |
| `findings[].verdict` | `verdict?: "CONFIRMED" \| "PLAUSIBLE"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1093`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1093) |
| `findings[].outcome` | `outcome?: "fixed" \| "skipped" \| "no_change_needed"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1097`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1097) |

<a id="sdk-sdk-tools-d-ts-reportfindingsoutput-7d610c6f"></a>

### `sdk-tools.d.ts#ReportFindingsOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3662`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3662)。

```ts
interface ReportFindingsOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `count` | `count: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3666`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3666) |
| `level` | `level?: "low" \| "medium" \| "high" \| "xhigh" \| "max"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3670`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3670) |
| `findings` | `findings: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3674`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3674) |
| `findings[].file` | `file: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3678`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3678) |
| `findings[].line` | `line?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3682`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3682) |
| `findings[].summary` | `summary: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3686`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3686) |
| `findings[].short_summary` | `short_summary?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3690`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3690) |
| `findings[].failure_scenario` | `failure_scenario: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3694`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3694) |
| `findings[].category` | `category?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3698`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3698) |
| `findings[].verdict` | `verdict?: "CONFIRMED" \| "PLAUSIBLE"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3702`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3702) |
| `findings[].outcome` | `outcome?: "fixed" \| "skipped" \| "no_change_needed"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3706`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3706) |

<a id="sdk-sdk-tools-d-ts-schedulewakeupinput-65e040cb"></a>

### `sdk-tools.d.ts#ScheduleWakeupInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2928`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2928)。

```ts
interface ScheduleWakeupInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `delaySeconds` | `delaySeconds?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2932`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2932) |
| `reason` | `reason?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2936`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2936) |
| `prompt` | `prompt?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2940`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2940) |
| `stop` | `stop?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2944`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2944) |
| `noop` | `noop?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2948`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2948) |

<a id="sdk-sdk-tools-d-ts-schedulewakeupoutput-3cc347bc"></a>

### `sdk-tools.d.ts#ScheduleWakeupOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4090`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4090)。

```ts
interface ScheduleWakeupOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `scheduledFor` | `scheduledFor: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4094`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4094) |
| `clampedDelaySeconds` | `clampedDelaySeconds: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4098`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4098) |
| `wasClamped` | `wasClamped: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4102`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4102) |
| `stopped` | `stopped?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4106`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4106) |
| `cancelledWakeups` | `cancelledWakeups?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4110`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4110) |

<a id="sdk-sdk-tools-d-ts-sendfeedbackinput-73ec6383"></a>

### `sdk-tools.d.ts#SendFeedbackInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2715`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2715)。

```ts
interface SendFeedbackInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: "bug" \| "idea" \| "missing_capability"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2719`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2719) |
| `title` | `title: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2723`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2723) |
| `details` | `details: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2727`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2727) |
| `area` | `area?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2731`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2731) |
| `failure_mode` | `failure_mode?: "instruction_following" \| "destructive_actions" \| "code_quality" \| "repetition_and_looping" \| "model_regression" \| "overconfidence_and_hallucination" \| "context_and_memory" \| "overeager" \| "over_correction" \| "stopping_short" \| "dispute_or_decline" \| "subagent_overspawn" \| "tone_or_preachiness" \| "excessive_questions" \| "unwanted_scope" \| "other"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2735`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2735) |
| `task_category` | `task_category?: "code_edit" \| "debug" \| "explain" \| "plan" \| "shell" \| "search" \| "review" \| "other"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2755`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2755) |

<a id="sdk-sdk-tools-d-ts-sendfeedbackoutput-c38c3c78"></a>

### `sdk-tools.d.ts#SendFeedbackOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3992`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3992)。

```ts
interface SendFeedbackOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `success` | `success: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3993`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3993) |
| `message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3994`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3994) |

<a id="sdk-sdk-tools-d-ts-showonboardingrolepickerinput-e88a9aac"></a>

### `sdk-tools.d.ts#ShowOnboardingRolePickerInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2971`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2971)。

```ts
interface ShowOnboardingRolePickerInput
```

<a id="sdk-sdk-tools-d-ts-showonboardingrolepickeroutput-72098285"></a>

### `sdk-tools.d.ts#ShowOnboardingRolePickerOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4051`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4051)。

```ts
interface ShowOnboardingRolePickerOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `role` | `role?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4052`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4052) |
| `dismissed` | `dismissed?: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4053`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4053) |

<a id="sdk-sdk-tools-d-ts-taskcreateinput-2a4ef18e"></a>

### `sdk-tools.d.ts#TaskCreateInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2804`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2804)。

```ts
interface TaskCreateInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subject` | `subject: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2808`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2808) |
| `description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2812`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2812) |
| `activeForm` | `activeForm?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2816`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2816) |
| `metadata` | `metadata?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2820`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2820) |
| `metadata.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2821`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2821) |

<a id="sdk-sdk-tools-d-ts-taskcreateoutput-efad7915"></a>

### `sdk-tools.d.ts#TaskCreateOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4011`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4011)。

```ts
interface TaskCreateOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `task` | `task: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4012`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4012) |
| `task.id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4013`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4013) |
| `task.subject` | `subject: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4014`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4014) |

<a id="sdk-sdk-tools-d-ts-taskgetinput-123816ed"></a>

### `sdk-tools.d.ts#TaskGetInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2824`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2824)。

```ts
interface TaskGetInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `taskId` | `taskId: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2828`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2828) |

<a id="sdk-sdk-tools-d-ts-taskgetoutput-d6e6da59"></a>

### `sdk-tools.d.ts#TaskGetOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4017`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4017)。

```ts
interface TaskGetOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `task` | `task: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4018`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4018) |
| `task<union:0>.id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4019`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4019) |
| `task<union:0>.subject` | `subject: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4020`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4020) |
| `task<union:0>.description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4021`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4021) |
| `task<union:0>.status` | `status: "pending" \| "in_progress" \| "completed"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4022`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4022) |
| `task<union:0>.blocks` | `blocks: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4023`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4023) |
| `task<union:0>.blockedBy` | `blockedBy: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4024`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4024) |

<a id="sdk-sdk-tools-d-ts-tasklistinput-b0a5fc0c"></a>

### `sdk-tools.d.ts#TaskListInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2870`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2870)。

```ts
interface TaskListInput
```

<a id="sdk-sdk-tools-d-ts-tasklistoutput-392bbf68"></a>

### `sdk-tools.d.ts#TaskListOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4037`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4037)。

```ts
interface TaskListOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `tasks` | `tasks: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4038`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4038) |
| `tasks[].id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4039`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4039) |
| `tasks[].subject` | `subject: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4040`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4040) |
| `tasks[].status` | `status: "pending" \| "in_progress" \| "completed"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4041`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4041) |
| `tasks[].owner` | `owner?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4042`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4042) |
| `tasks[].blockedBy` | `blockedBy: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4043`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4043) |

<a id="sdk-sdk-tools-d-ts-taskstopinput-e358bc96"></a>

### `sdk-tools.d.ts#TaskStopInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:988`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L988)。

```ts
interface TaskStopInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `task_id` | `task_id?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:992`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L992) |
| `shell_id` | `shell_id?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:996`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L996) |

<a id="sdk-sdk-tools-d-ts-taskstopoutput-3a694067"></a>

### `sdk-tools.d.ts#TaskStopOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3555`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3555)。

```ts
interface TaskStopOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3559`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3559) |
| `task_id` | `task_id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3563`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3563) |
| `task_type` | `task_type: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3567`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3567) |
| `command` | `command?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3571`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3571) |

<a id="sdk-sdk-tools-d-ts-taskupdateinput-283a4ec8"></a>

### `sdk-tools.d.ts#TaskUpdateInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2830`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2830)。

```ts
interface TaskUpdateInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `taskId` | `taskId: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2834`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2834) |
| `subject` | `subject?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2838`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2838) |
| `description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2842`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2842) |
| `activeForm` | `activeForm?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2846`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2846) |
| `status` | `status?: "pending" \| "in_progress" \| "completed" \| "deleted"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2850`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2850) |
| `addBlocks` | `addBlocks?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2854`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2854) |
| `addBlockedBy` | `addBlockedBy?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2858`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2858) |
| `owner` | `owner?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2862`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2862) |
| `metadata` | `metadata?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2866`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2866) |
| `metadata.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2867`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2867) |

<a id="sdk-sdk-tools-d-ts-taskupdateoutput-3b2d9d17"></a>

### `sdk-tools.d.ts#TaskUpdateOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4027`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4027)。

```ts
interface TaskUpdateOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `success` | `success: boolean` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4028`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4028) |
| `taskId` | `taskId: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4029`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4029) |
| `updatedFields` | `updatedFields: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4030`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4030) |
| `error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4031`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4031) |
| `statusChange` | `statusChange?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4032`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4032) |
| `statusChange.from` | `from: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4033`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4033) |
| `statusChange.to` | `to: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4034`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4034) |

<a id="sdk-sdk-tools-d-ts-todowriteinput-dbab091e"></a>

### `sdk-tools.d.ts#TodoWriteInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:1100`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1100)。

```ts
interface TodoWriteInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `todos` | `todos: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1104`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1104) |
| `todos[].content` | `content: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1105`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1105) |
| `todos[].status` | `status: "pending" \| "in_progress" \| "completed"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1106`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1106) |
| `todos[].activeForm` | `activeForm: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1107`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1107) |

<a id="sdk-sdk-tools-d-ts-todowriteoutput-b419e629"></a>

### `sdk-tools.d.ts#TodoWriteOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3709`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3709)。

```ts
interface TodoWriteOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `oldTodos` | `oldTodos: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3713`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3713) |
| `oldTodos[].content` | `content: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3714`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3714) |
| `oldTodos[].status` | `status: "pending" \| "in_progress" \| "completed"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3715`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3715) |
| `oldTodos[].activeForm` | `activeForm: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3716`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3716) |
| `newTodos` | `newTodos: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3721`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3721) |
| `newTodos[].content` | `content: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3722`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3722) |
| `newTodos[].status` | `status: "pending" \| "in_progress" \| "completed"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3723`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3723) |
| `newTodos[].activeForm` | `activeForm: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3724`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3724) |

<a id="sdk-sdk-tools-d-ts-toolinputschemas-7af13e49"></a>

### `sdk-tools.d.ts#ToolInputSchemas`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:11`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L11)。

```ts
type ToolInputSchemas = AgentInput | BashInput | ExitPlanModeInput | FileEditInput | FileReadInput | FileWriteInput | GlobInput | GrepInput | TaskStopInput | ListMcpResourcesInput | RefreshMcpToolsInput | McpInput | NotebookEditInput | ReadMcpResourceDirInput | ReadMcpResourceInput | ReportFindingsInput | TodoWriteInput | WebFetchInput | WebSearchInput | AskUserQuestionInput | SendFeedbackInput | ClaudeDesignInput | ProjectsInput | EnterPlanModeInput | TaskCreateInput | TaskGetInput | TaskUpdateInput | TaskListInput | WorkflowInput | CronCreateInput | CronDeleteInput | CronListInput | ScheduleWakeupInput | RemoteTriggerInput | ShowOnboardingRolePickerInput | OfferChromeSetupInput | ReadNotificationsInput | MonitorInput | ProposeSkillsInput | ProposeGoalInput | ArtifactInput | PushNotificationInput | EnterWorktreeInput | ExitWorktreeInput | ToolOutputSchemas
```

联合分支：`AgentInput`、`BashInput`、`ExitPlanModeInput`、`FileEditInput`、`FileReadInput`、`FileWriteInput`、`GlobInput`、`GrepInput`、`TaskStopInput`、`ListMcpResourcesInput`、`RefreshMcpToolsInput`、`McpInput`、`NotebookEditInput`、`ReadMcpResourceDirInput`、`ReadMcpResourceInput`、`ReportFindingsInput`、`TodoWriteInput`、`WebFetchInput`、`WebSearchInput`、`AskUserQuestionInput`、`SendFeedbackInput`、`ClaudeDesignInput`、`ProjectsInput`、`EnterPlanModeInput`、`TaskCreateInput`、`TaskGetInput`、`TaskUpdateInput`、`TaskListInput`、`WorkflowInput`、`CronCreateInput`、`CronDeleteInput`、`CronListInput`、`ScheduleWakeupInput`、`RemoteTriggerInput`、`ShowOnboardingRolePickerInput`、`OfferChromeSetupInput`、`ReadNotificationsInput`、`MonitorInput`、`ProposeSkillsInput`、`ProposeGoalInput`、`ArtifactInput`、`PushNotificationInput`、`EnterWorktreeInput`、`ExitWorktreeInput`、`ToolOutputSchemas`。

<a id="sdk-sdk-tools-d-ts-tooloutputschemas-918f5f0a"></a>

### `sdk-tools.d.ts#ToolOutputSchemas`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:57`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L57)。

```ts
type ToolOutputSchemas = AgentOutput | BashOutput | ExitPlanModeOutput | FileEditOutput | FileReadOutput | FileWriteOutput | GlobOutput | GrepOutput | TaskStopOutput | ListMcpResourcesOutput | RefreshMcpToolsOutput | McpOutput | NotebookEditOutput | ReadMcpResourceDirOutput | ReadMcpResourceOutput | ReportFindingsOutput | TodoWriteOutput | WebFetchOutput | WebSearchOutput | AskUserQuestionOutput | SendFeedbackOutput | EnterWorktreeOutput | ExitWorktreeOutput | TaskCreateOutput | TaskGetOutput | TaskUpdateOutput | TaskListOutput | ArtifactOutput | RemoteTriggerOutput | ShowOnboardingRolePickerOutput | OfferChromeSetupOutput | ReadNotificationsOutput | ScheduleWakeupOutput | MonitorOutput | ProposeSkillsOutput | ProposeGoalOutput | EnterPlanModeOutput | WorkflowOutput | CronCreateOutput | CronDeleteOutput | CronListOutput | PushNotificationOutput | ClaudeDesignOutput | ProjectsOutput
```

联合分支：`AgentOutput`、`BashOutput`、`ExitPlanModeOutput`、`FileEditOutput`、`FileReadOutput`、`FileWriteOutput`、`GlobOutput`、`GrepOutput`、`TaskStopOutput`、`ListMcpResourcesOutput`、`RefreshMcpToolsOutput`、`McpOutput`、`NotebookEditOutput`、`ReadMcpResourceDirOutput`、`ReadMcpResourceOutput`、`ReportFindingsOutput`、`TodoWriteOutput`、`WebFetchOutput`、`WebSearchOutput`、`AskUserQuestionOutput`、`SendFeedbackOutput`、`EnterWorktreeOutput`、`ExitWorktreeOutput`、`TaskCreateOutput`、`TaskGetOutput`、`TaskUpdateOutput`、`TaskListOutput`、`ArtifactOutput`、`RemoteTriggerOutput`、`ShowOnboardingRolePickerOutput`、`OfferChromeSetupOutput`、`ReadNotificationsOutput`、`ScheduleWakeupOutput`、`MonitorOutput`、`ProposeSkillsOutput`、`ProposeGoalOutput`、`EnterPlanModeOutput`、`WorkflowOutput`、`CronCreateOutput`、`CronDeleteOutput`、`CronListOutput`、`PushNotificationOutput`、`ClaudeDesignOutput`、`ProjectsOutput`。

<a id="sdk-sdk-tools-d-ts-webfetchinput-66ee8679"></a>

### `sdk-tools.d.ts#WebFetchInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:1110`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1110)。

```ts
interface WebFetchInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1114`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1114) |
| `prompt` | `prompt: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1118`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1118) |
| `offset` | `offset?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1122`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1122) |

<a id="sdk-sdk-tools-d-ts-webfetchoutput-e50fd04c"></a>

### `sdk-tools.d.ts#WebFetchOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3727`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3727)。

```ts
interface WebFetchOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `bytes` | `bytes: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3731`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3731) |
| `code` | `code: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3735`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3735) |
| `codeText` | `codeText: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3739`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3739) |
| `result` | `result: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3743`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3743) |
| `durationMs` | `durationMs: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3747`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3747) |
| `url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3751`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3751) |
| `artifactRead` | `artifactRead?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3752`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3752) |
| `artifactRead.slug` | `slug: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3753`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3753) |
| `artifactRead.ver` | `ver?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3754`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3754) |
| `artifactRead.seeded` | `seeded?: false` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3755`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3755) |

<a id="sdk-sdk-tools-d-ts-websearchinput-c1833515"></a>

### `sdk-tools.d.ts#WebSearchInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:1124`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1124)。

```ts
interface WebSearchInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `query` | `query: string` | 创建消息异步流并控制 Agent 运行；本地入口会启动 CLI。 | [`sdk-tools.d.ts:1128`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1128) |
| `allowed_domains` | `allowed_domains?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1132`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1132) |
| `blocked_domains` | `blocked_domains?: string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:1136`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L1136) |

<a id="sdk-sdk-tools-d-ts-websearchoutput-d1705762"></a>

### `sdk-tools.d.ts#WebSearchOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:3758`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3758)。

```ts
interface WebSearchOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `query` | `query: string` | 创建消息异步流并控制 Agent 运行；本地入口会启动 CLI。 | [`sdk-tools.d.ts:3762`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3762) |
| `results` | `results: {…} \| string[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3766`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3766) |
| `results[]<union:0>.tool_use_id` | `tool_use_id: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3771`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3771) |
| `results[]<union:0>.content` | `content: {…}[]` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3775`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3775) |
| `results[]<union:0>.content[].title` | `title: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3779`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3779) |
| `results[]<union:0>.content[].url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3783`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3783) |
| `results[]<union:0>.content[].snippet` | `snippet?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3787`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3787) |
| `durationSeconds` | `durationSeconds: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3795`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3795) |
| `searchCount` | `searchCount?: number` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:3799`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L3799) |

<a id="sdk-sdk-tools-d-ts-workflowinput-51e02ac3"></a>

### `sdk-tools.d.ts#WorkflowInput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:2871`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2871)。

```ts
interface WorkflowInput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `script` | `script?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2875`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2875) |
| `name` | `name?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2879`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2879) |
| `description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2883`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2883) |
| `title` | `title?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2887`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2887) |
| `args` | `args?: {…}` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2891`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2891) |
| `args.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2892`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2892) |
| `scriptPath` | `scriptPath?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2897`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2897) |
| `resumeFromRunId` | `resumeFromRunId?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:2901`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L2901) |

<a id="sdk-sdk-tools-d-ts-workflowoutput-e31308c3"></a>

### `sdk-tools.d.ts#WorkflowOutput`

原生工具输入／输出 schema。声明导出（不额外保证 wire 稳定）。来源：[`sdk-tools.d.ts:4148`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4148)。

```ts
interface WorkflowOutput
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `status` | `status: "async_launched" \| "remote_launched"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4149`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4149) |
| `taskId` | `taskId: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4150`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4150) |
| `taskType` | `taskType?: "local_workflow" \| "remote_agent"` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4154`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4154) |
| `workflowName` | `workflowName?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4158`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4158) |
| `runId` | `runId?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4162`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4162) |
| `summary` | `summary?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4163`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4163) |
| `transcriptDir` | `transcriptDir?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4167`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4167) |
| `scriptPath` | `scriptPath?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4171`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4171) |
| `sessionUrl` | `sessionUrl?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4175`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4175) |
| `warning` | `warning?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4179`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4179) |
| `error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk-tools.d.ts:4183`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts#L4183) |

<a id="sdk-sdk-d-ts-aborterror-318d84be"></a>

### `sdk.d.ts#AbortError`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:17`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L17)。

```ts
class AbortError extends Error
```

<a id="sdk-sdk-d-ts-accountinfo-0fbcbffa"></a>

### `sdk.d.ts#AccountInfo`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:23`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L23)。

```ts
type AccountInfo = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `email` | `email?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:24`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L24) |
| `organization` | `organization?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:25`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L25) |
| `subscriptionType` | `subscriptionType?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:26`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L26) |
| `tokenSource` | `tokenSource?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:27`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L27) |
| `apiKeySource` | `apiKeySource?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:28`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L28) |
| `apiProvider` | `apiProvider?: 'firstParty' \| 'bedrock' \| 'vertex' \| 'foundry' \| 'anthropicAws' \| 'anthropicGoogleCloud' \| 'mantle' \| 'gateway'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:32`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L32) |

<a id="sdk-sdk-d-ts-agentdefinition-d5c7e2a7"></a>

### `sdk.d.ts#AgentDefinition`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:38`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L38)。

```ts
type AgentDefinition = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:42`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L42) |
| `tools` | `tools?: string[]` | 本次工具集合。 | [`sdk.d.ts:46`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L46) |
| `disallowedTools` | `disallowedTools?: string[]` | 工具禁止规则。 | [`sdk.d.ts:50`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L50) |
| `prompt` | `prompt: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:54`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L54) |
| `model` | `model?: string` | 模型名或别名。 | [`sdk.d.ts:58`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L58) |
| `mcpServers` | `mcpServers?: AgentMcpServerSpec[]` | 本次 MCP 配置。 | [`sdk.d.ts:59`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L59) |
| `criticalSystemReminder_EXPERIMENTAL` | `criticalSystemReminder_EXPERIMENTAL?: string` | 类型字段／方法；按签名使用；experimental | [`sdk.d.ts:63`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L63) |
| `skills` | `skills?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:67`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L67) |
| `initialPrompt` | `initialPrompt?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:71`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L71) |
| `maxTurns` | `maxTurns?: number` | 轮数上限。 | [`sdk.d.ts:75`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L75) |
| `autoCompactWindow` | `autoCompactWindow?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:79`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L79) |
| `background` | `background?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:83`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L83) |
| `omitClaudeMd` | `omitClaudeMd?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:87`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L87) |
| `memory` | `memory?: 'user' \| 'project' \| 'local'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:91`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L91) |
| `effort` | `effort?: 'low' \| 'medium' \| 'high' \| 'xhigh' \| 'max' \| number` | 思考强度。 | [`sdk.d.ts:95`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L95) |
| `permissionMode` | `permissionMode?: PermissionMode` | 初始原生权限模式。 | [`sdk.d.ts:99`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L99) |
| `observer` | `observer?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:103`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L103) |
| `observerMessage` | `observerMessage?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:107`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L107) |

<a id="sdk-sdk-d-ts-agentinfo-ebbeee99"></a>

### `sdk.d.ts#AgentInfo`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:113`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L113)。

```ts
type AgentInfo = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:117`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L117) |
| `description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:121`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L121) |
| `model` | `model?: string` | 模型名或别名。 | [`sdk.d.ts:125`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L125) |

<a id="sdk-sdk-d-ts-agentmcpserverspec-13516fb1"></a>

### `sdk.d.ts#AgentMcpServerSpec`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:128`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L128)。

```ts
type AgentMcpServerSpec = string | Record<string, McpServerConfigForProcessTransport>
```

联合分支：`string`、`Record<string, McpServerConfigForProcessTransport>`。

<a id="sdk-sdk-d-ts-anyzodrawshape-72aa2b66"></a>

### `sdk.d.ts#AnyZodRawShape`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:130`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L130)。

```ts
type AnyZodRawShape = ZodRawShape | ZodRawShape_2
```

联合分支：`ZodRawShape`、`ZodRawShape_2`。

<a id="sdk-sdk-d-ts-apikeysource-75a12435"></a>

### `sdk.d.ts#ApiKeySource`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:135`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L135)。

```ts
type ApiKeySource = 'ANTHROPIC_API_KEY' | 'apiKeyHelper' | '/login managed key' | 'none' | 'user' | 'project' | 'org' | 'temporary' | 'oauth'
```

联合分支：`'ANTHROPIC_API_KEY'`、`'apiKeyHelper'`、`'/login managed key'`、`'none'`、`'user'`、`'project'`、`'org'`、`'temporary'`、`'oauth'`。

<a id="sdk-sdk-d-ts-asynchookjsonoutput-45cb367b"></a>

### `sdk.d.ts#AsyncHookJSONOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:137`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L137)。

```ts
type AsyncHookJSONOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `async` | `async: true` | 类型字段／方法；按签名使用 | [`sdk.d.ts:138`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L138) |
| `asyncTimeout` | `asyncTimeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:139`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L139) |

<a id="sdk-sdk-d-ts-backgroundtasksummary-3650547f"></a>

### `sdk.d.ts#BackgroundTaskSummary`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:142`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L142)。

```ts
type BackgroundTaskSummary = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:143`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L143) |
| `type` | `type: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:147`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L147) |
| `status` | `status: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:148`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L148) |
| `description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:152`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L152) |
| `command` | `command?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:156`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L156) |
| `agent_type` | `agent_type?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:160`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L160) |
| `server` | `server?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:164`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L164) |
| `tool` | `tool?: string` | 定义 SDK 托管的 MCP 工具及输入校验。 | [`sdk.d.ts:168`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L168) |
| `name` | `name?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:172`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L172) |

<a id="sdk-sdk-d-ts-basehookinput-2b3faa92"></a>

### `sdk.d.ts#BaseHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:175`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L175)。

```ts
type BaseHookInput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:176`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L176) |
| `transcript_path` | `transcript_path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:177`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L177) |
| `cwd` | `cwd: string` | 运行目录，影响项目配置和历史定位。 | [`sdk.d.ts:178`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L178) |
| `prompt_id` | `prompt_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:182`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L182) |
| `permission_mode` | `permission_mode?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:183`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L183) |
| `agent_id` | `agent_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:187`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L187) |
| `agent_type` | `agent_type?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:191`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L191) |
| `effort` | `effort?: {…}` | 思考强度。 | [`sdk.d.ts:195`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L195) |
| `effort.level` | `level: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:199`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L199) |

<a id="sdk-sdk-d-ts-baseoutputformat-e31a9ea5"></a>

### `sdk.d.ts#BaseOutputFormat`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:203`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L203)。

```ts
type BaseOutputFormat = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: OutputFormatType` | 类型字段／方法；按签名使用 | [`sdk.d.ts:204`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L204) |

<a id="sdk-sdk-d-ts-builtin_tool_names-8ae07720"></a>

### `sdk.d.ts#BUILTIN_TOOL_NAMES`

公开声明；具体约束按所列类型与源位置核对。alpha。来源：[`sdk.d.ts:216`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L216)。

```ts
const BUILTIN_TOOL_NAMES = readonly ['Agent', 'Artifact', 'AskUserQuestion', 'Bash', 'ClaudeDesign', 'CronCreate', 'CronDelete', 'CronList', 'Edit', 'EndConversation', 'EnterPlanMode', 'EnterWorktree', 'ExitPlanMode', 'ExitWorktree', 'Glob', 'Grep', 'ListAgents', 'ListMcpResourcesTool', 'LSP', 'Monitor', 'NotebookEdit', 'OfferChromeSetup', 'PowerShell', 'Projects', 'propose_skills', 'ProposeGoal', 'PushNotification', 'Read', 'ReadMcpResourceDirTool', 'ReadMcpResourceTool', 'ReadNotifications', 'RemoteTrigger', 'ReportFindings', 'ScheduleWakeup', 'SendFeedback', 'SendMessage', 'SendUserFile', 'SendUserMessage', 'ShareOnboardingGuide', 'ShowOnboardingRolePicker', 'Skill', 'SubagentHandback', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskStop', 'TaskUpdate', 'TodoWrite', 'ToolSearch', 'WaitForMcpServers', 'WebFetch', 'WebSearch', 'Workflow', 'Write']
```

<a id="sdk-sdk-d-ts-canusetool-44afe84b"></a>

### `sdk.d.ts#CanUseTool`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:228`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L228)。

```ts
type CanUseTool = (toolName: string, input: Record<string, unknown>, options: {…}) => Promise<PermissionResult | null>
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `.parameter.options.signal` | `signal: AbortSignal` | 类型字段／方法；按签名使用 | [`sdk.d.ts:230`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L230) |
| `.parameter.options.suggestions` | `suggestions?: PermissionUpdate[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:239`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L239) |
| `.parameter.options.blockedPath` | `blockedPath?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:244`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L244) |
| `.parameter.options.mcpServer` | `mcpServer?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:256`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L256) |
| `.parameter.options.mcpServer.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:257`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L257) |
| `.parameter.options.mcpServer.source` | `source: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:258`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L258) |
| `.parameter.options.decisionReason` | `decisionReason?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:261`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L261) |
| `.parameter.options.title` | `title?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:270`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L270) |
| `.parameter.options.displayName` | `displayName?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:275`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L275) |
| `.parameter.options.description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:280`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L280) |
| `.parameter.options.defaultToNo` | `defaultToNo?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:285`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L285) |
| `.parameter.options.suppressAlwaysAllowRule` | `suppressAlwaysAllowRule?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:290`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L290) |
| `.parameter.options.toolUseID` | `toolUseID: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:295`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L295) |
| `.parameter.options.agentID` | `agentID?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:297`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L297) |
| `.parameter.options.requestId` | `requestId: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:304`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L304) |
| `.parameter.options.matchedAskRule` | `matchedAskRule?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:312`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L312) |
| `.parameter.options.matchedAskRule.source` | `source: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:313`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L313) |
| `.parameter.options.matchedAskRule.toolName` | `toolName: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:314`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L314) |
| `.parameter.options.matchedAskRule.ruleContent` | `ruleContent?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:315`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L315) |

<a id="sdk-sdk-d-ts-claimoptions-c2d82895"></a>

### `sdk.d.ts#ClaimOptions`

运行器／初始化选项。alpha。来源：[`sdk.d.ts:332`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L332)。

```ts
type ClaimOptions = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `cwd` | `cwd: string` | 运行目录，影响项目配置和历史定位。 | [`sdk.d.ts:337`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L337) |
| `env` | `env?: Record<string, string>` | CLI 环境；凭据不得输出到日志。 | [`sdk.d.ts:344`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L344) |
| `additionalDirectories` | `additionalDirectories?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:346`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L346) |
| `model` | `model?: string` | 模型名或别名。 | [`sdk.d.ts:347`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L347) |
| `permissionMode` | `permissionMode?: PermissionMode` | 初始原生权限模式。 | [`sdk.d.ts:356`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L356) |
| `maxThinkingTokens` | `maxThinkingTokens?: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:357`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L357) |
| `settings` | `settings?: Parameters<Query['applyFlagSettings']>[0]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:382`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L382) |
| `appendSystemPrompt` | `appendSystemPrompt?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:383`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L383) |
| `title` | `title?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:384`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L384) |
| `agents` | `agents?: Record<string, AgentDefinition>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:385`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L385) |

<a id="sdk-sdk-d-ts-configchangehookinput-c9cbd673"></a>

### `sdk.d.ts#ConfigChangeHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:389`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L389)。

```ts
type ConfigChangeHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'ConfigChange'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:390`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L390) |
| `<intersection:1>.source` | `source: 'user_settings' \| 'project_settings' \| 'local_settings' \| 'policy_settings' \| 'skills'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:391`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L391) |
| `<intersection:1>.file_path` | `file_path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:392`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L392) |

<a id="sdk-sdk-d-ts-configscope-d7b8f6c9"></a>

### `sdk.d.ts#ConfigScope`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:398`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L398)。

```ts
type ConfigScope = 'local' | 'user' | 'project'
```

联合分支：`'local'`、`'user'`、`'project'`。

<a id="sdk-sdk-d-ts-createsdkmcpserver-a9370416"></a>

### `sdk.d.ts#createSdkMcpServer`

创建内嵌 MCP server；工具仍受权限处理。。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:639`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L639)。

```ts
createSdkMcpServer(_options: CreateSdkMcpServerOptions): McpSdkServerConfigWithInstance
```

<a id="sdk-sdk-d-ts-cwdchangedhookinput-f764e5be"></a>

### `sdk.d.ts#CwdChangedHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:671`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L671)。

```ts
type CwdChangedHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'CwdChanged'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:672`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L672) |
| `<intersection:1>.old_cwd` | `old_cwd: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:673`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L673) |
| `<intersection:1>.new_cwd` | `new_cwd: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:674`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L674) |

<a id="sdk-sdk-d-ts-cwdchangedhookspecificoutput-94d28508"></a>

### `sdk.d.ts#CwdChangedHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:677`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L677)。

```ts
type CwdChangedHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'CwdChanged'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:678`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L678) |
| `watchPaths` | `watchPaths?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:679`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L679) |

<a id="sdk-sdk-d-ts-deletesession-8c0ec47b"></a>

### `sdk.d.ts#deleteSession`

删除持久化会话，不是停止任务。。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:696`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L696)。

```ts
deleteSession(_sessionId: string, _options?: SessionMutationOptions): Promise<void>
```

<a id="sdk-sdk-d-ts-directoryaddedhookinput-41dbd5fd"></a>

### `sdk.d.ts#DirectoryAddedHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:698`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L698)。

```ts
type DirectoryAddedHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'DirectoryAdded'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:699`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L699) |
| `<intersection:1>.directory` | `directory: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:703`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L703) |
| `<intersection:1>.source` | `source: 'slash_command' \| 'register_repo_root'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:707`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L707) |

<a id="sdk-sdk-d-ts-effortlevel-034d501e"></a>

### `sdk.d.ts#EffortLevel`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:715`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L715)。

```ts
type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
```

联合分支：`'low'`、`'medium'`、`'high'`、`'xhigh'`、`'max'`。

<a id="sdk-sdk-d-ts-elicitationhookinput-86f52fec"></a>

### `sdk.d.ts#ElicitationHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:720`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L720)。

```ts
type ElicitationHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'Elicitation'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:721`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L721) |
| `<intersection:1>.mcp_server_name` | `mcp_server_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:722`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L722) |
| `<intersection:1>.message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:723`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L723) |
| `<intersection:1>.mode` | `mode?: 'form' \| 'url'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:724`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L724) |
| `<intersection:1>.url` | `url?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:725`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L725) |
| `<intersection:1>.elicitation_id` | `elicitation_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:726`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L726) |
| `<intersection:1>.requested_schema` | `requested_schema?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:727`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L727) |

<a id="sdk-sdk-d-ts-elicitationhookspecificoutput-c44b606b"></a>

### `sdk.d.ts#ElicitationHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:733`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L733)。

```ts
type ElicitationHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'Elicitation'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:734`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L734) |
| `action` | `action?: 'accept' \| 'decline' \| 'cancel'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:735`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L735) |
| `content` | `content?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:736`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L736) |

<a id="sdk-sdk-d-ts-elicitationrequest-3bd14d58"></a>

### `sdk.d.ts#ElicitationRequest`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:742`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L742)。

```ts
type ElicitationRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `serverName` | `serverName: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:744`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L744) |
| `message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:746`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L746) |
| `mode` | `mode?: 'form' \| 'url'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:748`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L748) |
| `url` | `url?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:750`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L750) |
| `elicitationId` | `elicitationId?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:752`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L752) |
| `requestedSchema` | `requestedSchema?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:754`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L754) |
| `title` | `title?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:756`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L756) |
| `displayName` | `displayName?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:758`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L758) |
| `description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:760`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L760) |

<a id="sdk-sdk-d-ts-elicitationresult-c52c2dfa"></a>

### `sdk.d.ts#ElicitationResult`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:767`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L767)。

```ts
type ElicitationResult = ElicitResult
```

<a id="sdk-sdk-d-ts-elicitationresulthookinput-8e5e5373"></a>

### `sdk.d.ts#ElicitationResultHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:772`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L772)。

```ts
type ElicitationResultHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'ElicitationResult'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:773`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L773) |
| `<intersection:1>.mcp_server_name` | `mcp_server_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:774`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L774) |
| `<intersection:1>.elicitation_id` | `elicitation_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:775`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L775) |
| `<intersection:1>.mode` | `mode?: 'form' \| 'url'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:776`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L776) |
| `<intersection:1>.action` | `action: 'accept' \| 'decline' \| 'cancel'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:777`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L777) |
| `<intersection:1>.content` | `content?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:778`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L778) |

<a id="sdk-sdk-d-ts-elicitationresulthookspecificoutput-b964694f"></a>

### `sdk.d.ts#ElicitationResultHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:784`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L784)。

```ts
type ElicitationResultHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'ElicitationResult'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:785`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L785) |
| `action` | `action?: 'accept' \| 'decline' \| 'cancel'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:786`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L786) |
| `content` | `content?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:787`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L787) |

<a id="sdk-sdk-d-ts-exit_reasons-0378feaf"></a>

### `sdk.d.ts#EXIT_REASONS`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:790`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L790)。

```ts
const EXIT_REASONS = readonly ['clear', 'resume', 'logout', 'prompt_input_exit', 'other']
```

<a id="sdk-sdk-d-ts-exitreason-17308c64"></a>

### `sdk.d.ts#ExitReason`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:792`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L792)。

```ts
type ExitReason = 'clear' | 'resume' | 'logout' | 'prompt_input_exit' | 'other'
```

联合分支：`'clear'`、`'resume'`、`'logout'`、`'prompt_input_exit'`、`'other'`。

<a id="sdk-sdk-d-ts-fastmodedisabledreason-aa49a16a"></a>

### `sdk.d.ts#FastModeDisabledReason`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:797`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L797)。

```ts
type FastModeDisabledReason = 'free' | 'preference' | 'extra_usage_disabled' | 'network_error' | 'unknown' | 'not_first_party' | 'disabled_by_env' | 'model_not_allowed' | 'sdk_opt_in_required' | 'pending'
```

联合分支：`'free'`、`'preference'`、`'extra_usage_disabled'`、`'network_error'`、`'unknown'`、`'not_first_party'`、`'disabled_by_env'`、`'model_not_allowed'`、`'sdk_opt_in_required'`、`'pending'`。

<a id="sdk-sdk-d-ts-fastmodestate-6ed53ca8"></a>

### `sdk.d.ts#FastModeState`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:802`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L802)。

```ts
type FastModeState = 'off' | 'cooldown' | 'on'
```

联合分支：`'off'`、`'cooldown'`、`'on'`。

<a id="sdk-sdk-d-ts-filechangedhookinput-509ae4ee"></a>

### `sdk.d.ts#FileChangedHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:804`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L804)。

```ts
type FileChangedHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'FileChanged'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:805`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L805) |
| `<intersection:1>.file_path` | `file_path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:806`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L806) |
| `<intersection:1>.event` | `event: 'change' \| 'add' \| 'unlink'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:807`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L807) |

<a id="sdk-sdk-d-ts-filechangedhookspecificoutput-2ed6fd89"></a>

### `sdk.d.ts#FileChangedHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:810`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L810)。

```ts
type FileChangedHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'FileChanged'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:811`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L811) |
| `watchPaths` | `watchPaths?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:812`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L812) |

<a id="sdk-sdk-d-ts-filterescalatingdefaultmode-fecad1d6"></a>

### `sdk.d.ts#filterEscalatingDefaultMode`

过滤可能提升默认权限的设置。。alpha。来源：[`sdk.d.ts:823`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L823)。

```ts
filterEscalatingDefaultMode(_resolved: ResolvedSettings): Settings
```

<a id="sdk-sdk-d-ts-foldsessionsummary-8390c027"></a>

### `sdk.d.ts#foldSessionSummary`

根据新增记录更新摘要，不代替原历史。。alpha。来源：[`sdk.d.ts:844`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L844)。

```ts
foldSessionSummary(prev: SessionSummaryEntry | undefined, key: SessionKey, entries: SessionStoreEntry[], options?: {…}): SessionSummaryEntry
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `.parameter.options.mtime` | `mtime?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:845`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L845) |

<a id="sdk-sdk-d-ts-forksession-26aa0419"></a>

### `sdk.d.ts#forkSession`

独立函数复制并重映射历史；Options 同名字段是启动时分支开关。。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:862`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L862)。

```ts
forkSession(_sessionId: string, _options?: ForkSessionOptions): Promise<ForkSessionResult>
```

<a id="sdk-sdk-d-ts-forksessionoptions-b1a3ab80"></a>

### `sdk.d.ts#ForkSessionOptions`

会话读取、分支或恢复。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:867`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L867)。

```ts
type ForkSessionOptions = SessionMutationOptions & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.upToMessageId` | `upToMessageId?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:874`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L874) |
| `<intersection:1>.title` | `title?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:876`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L876) |

<a id="sdk-sdk-d-ts-forksessionresult-cde54a30"></a>

### `sdk.d.ts#ForkSessionResult`

会话读取、分支或恢复。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:882`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L882)。

```ts
type ForkSessionResult = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `sessionId` | `sessionId: string` | 指定 UUID；计划值不是已创建成功的证据。 | [`sdk.d.ts:884`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L884) |

<a id="sdk-sdk-d-ts-getsessioninfo-9acaf027"></a>

### `sdk.d.ts#getSessionInfo`

读取单个会话元信息。。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:896`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L896)。

```ts
getSessionInfo(_sessionId: string, _options?: GetSessionInfoOptions): Promise<SDKSessionInfo | undefined>
```

<a id="sdk-sdk-d-ts-getsessioninfooptions-e9204e4b"></a>

### `sdk.d.ts#GetSessionInfoOptions`

会话读取、分支或恢复。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:901`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L901)。

```ts
type GetSessionInfoOptions = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `dir` | `dir?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:906`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L906) |
| `sessionStore` | `sessionStore?: SessionStore` | 外部持久化适配器；load 返回完整有序记录。；alpha | [`sdk.d.ts:912`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L912) |

<a id="sdk-sdk-d-ts-getsessionmessages-493de898"></a>

### `sdk.d.ts#getSessionMessages`

读取有效消息链；不保证返回压缩前原始记录。。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:926`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L926)。

```ts
getSessionMessages(_sessionId: string, _options?: GetSessionMessagesOptions): Promise<SessionMessage[]>
```

<a id="sdk-sdk-d-ts-getsessionmessagesoptions-2e3f4862"></a>

### `sdk.d.ts#GetSessionMessagesOptions`

会话读取、分支或恢复。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:931`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L931)。

```ts
type GetSessionMessagesOptions = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `dir` | `dir?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:933`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L933) |
| `limit` | `limit?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:935`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L935) |
| `offset` | `offset?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:937`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L937) |
| `includeSystemMessages` | `includeSystemMessages?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:943`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L943) |
| `sessionStore` | `sessionStore?: SessionStore` | 外部持久化适配器；load 返回完整有序记录。；alpha | [`sdk.d.ts:949`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L949) |

<a id="sdk-sdk-d-ts-getsubagentmessages-dceaff05"></a>

### `sdk.d.ts#getSubagentMessages`

读取子 Agent 的原生记录。。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:963`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L963)。

```ts
getSubagentMessages(_sessionId: string, _agentId: string, _options?: GetSubagentMessagesOptions): Promise<SessionMessage[]>
```

<a id="sdk-sdk-d-ts-getsubagentmessagesoptions-f5fa95db"></a>

### `sdk.d.ts#GetSubagentMessagesOptions`

运行器／初始化选项。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:968`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L968)。

```ts
type GetSubagentMessagesOptions = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `dir` | `dir?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:970`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L970) |
| `limit` | `limit?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:972`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L972) |
| `offset` | `offset?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:974`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L974) |
| `sessionStore` | `sessionStore?: SessionStore` | 外部持久化适配器；load 返回完整有序记录。；alpha | [`sdk.d.ts:980`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L980) |

<a id="sdk-sdk-d-ts-hook_events-3bdc0543"></a>

### `sdk.d.ts#HOOK_EVENTS`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:983`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L983)。

```ts
const HOOK_EVENTS = readonly ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PostToolBatch', 'Notification', 'UserPromptSubmit', 'UserPromptExpansion', 'SessionStart', 'SessionEnd', 'Stop', 'StopFailure', 'SubagentStart', 'SubagentStop', 'PreCompact', 'PostCompact', 'PreModelSwitch', 'PostModelSwitch', 'PermissionRequest', 'PermissionDenied', 'Setup', 'TeammateIdle', 'TaskCreated', 'TaskCompleted', 'Elicitation', 'ElicitationResult', 'ConfigChange', 'WorktreeCreate', 'WorktreeRemove', 'InstructionsLoaded', 'CwdChanged', 'FileChanged', 'DirectoryAdded', 'MessageDisplay']
```

<a id="sdk-sdk-d-ts-hookcallback-730dd8de"></a>

### `sdk.d.ts#HookCallback`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:988`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L988)。

```ts
type HookCallback = (input: HookInput, toolUseID: string | undefined, options: {…}) => Promise<HookJSONOutput>
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `.parameter.options.signal` | `signal: AbortSignal` | 类型字段／方法；按签名使用 | [`sdk.d.ts:989`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L989) |

<a id="sdk-sdk-d-ts-hookcallbackmatcher-270fab30"></a>

### `sdk.d.ts#HookCallbackMatcher`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:995`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L995)。

```ts
interface HookCallbackMatcher
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `matcher` | `matcher?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:996`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L996) |
| `hooks` | `hooks: HookCallback[]` | Hook 回调定义。 | [`sdk.d.ts:997`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L997) |
| `timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:999`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L999) |

<a id="sdk-sdk-d-ts-hookevent-3c325557"></a>

### `sdk.d.ts#HookEvent`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1002`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1002)。

```ts
type HookEvent = 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure' | 'PostToolBatch' | 'Notification' | 'UserPromptSubmit' | 'UserPromptExpansion' | 'SessionStart' | 'SessionEnd' | 'Stop' | 'StopFailure' | 'SubagentStart' | 'SubagentStop' | 'PreCompact' | 'PostCompact' | 'PreModelSwitch' | 'PostModelSwitch' | 'PermissionRequest' | 'PermissionDenied' | 'Setup' | 'TeammateIdle' | 'TaskCreated' | 'TaskCompleted' | 'Elicitation' | 'ElicitationResult' | 'ConfigChange' | 'WorktreeCreate' | 'WorktreeRemove' | 'InstructionsLoaded' | 'CwdChanged' | 'FileChanged' | 'DirectoryAdded' | 'MessageDisplay'
```

联合分支：`'PreToolUse'`、`'PostToolUse'`、`'PostToolUseFailure'`、`'PostToolBatch'`、`'Notification'`、`'UserPromptSubmit'`、`'UserPromptExpansion'`、`'SessionStart'`、`'SessionEnd'`、`'Stop'`、`'StopFailure'`、`'SubagentStart'`、`'SubagentStop'`、`'PreCompact'`、`'PostCompact'`、`'PreModelSwitch'`、`'PostModelSwitch'`、`'PermissionRequest'`、`'PermissionDenied'`、`'Setup'`、`'TeammateIdle'`、`'TaskCreated'`、`'TaskCompleted'`、`'Elicitation'`、`'ElicitationResult'`、`'ConfigChange'`、`'WorktreeCreate'`、`'WorktreeRemove'`、`'InstructionsLoaded'`、`'CwdChanged'`、`'FileChanged'`、`'DirectoryAdded'`、`'MessageDisplay'`。

<a id="sdk-sdk-d-ts-hookinput-f2e9d394"></a>

### `sdk.d.ts#HookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1004`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1004)。

```ts
type HookInput = PreToolUseHookInput | PostToolUseHookInput | PostToolUseFailureHookInput | PostToolBatchHookInput | PermissionDeniedHookInput | NotificationHookInput | UserPromptSubmitHookInput | UserPromptExpansionHookInput | SessionStartHookInput | SessionEndHookInput | StopHookInput | StopFailureHookInput | SubagentStartHookInput | SubagentStopHookInput | PreCompactHookInput | PostCompactHookInput | PreModelSwitchHookInput | PostModelSwitchHookInput | PermissionRequestHookInput | SetupHookInput | TeammateIdleHookInput | TaskCreatedHookInput | TaskCompletedHookInput | ElicitationHookInput | ElicitationResultHookInput | ConfigChangeHookInput | InstructionsLoadedHookInput | WorktreeCreateHookInput | WorktreeRemoveHookInput | CwdChangedHookInput | FileChangedHookInput | DirectoryAddedHookInput | MessageDisplayHookInput
```

联合分支：`PreToolUseHookInput`、`PostToolUseHookInput`、`PostToolUseFailureHookInput`、`PostToolBatchHookInput`、`PermissionDeniedHookInput`、`NotificationHookInput`、`UserPromptSubmitHookInput`、`UserPromptExpansionHookInput`、`SessionStartHookInput`、`SessionEndHookInput`、`StopHookInput`、`StopFailureHookInput`、`SubagentStartHookInput`、`SubagentStopHookInput`、`PreCompactHookInput`、`PostCompactHookInput`、`PreModelSwitchHookInput`、`PostModelSwitchHookInput`、`PermissionRequestHookInput`、`SetupHookInput`、`TeammateIdleHookInput`、`TaskCreatedHookInput`、`TaskCompletedHookInput`、`ElicitationHookInput`、`ElicitationResultHookInput`、`ConfigChangeHookInput`、`InstructionsLoadedHookInput`、`WorktreeCreateHookInput`、`WorktreeRemoveHookInput`、`CwdChangedHookInput`、`FileChangedHookInput`、`DirectoryAddedHookInput`、`MessageDisplayHookInput`。

<a id="sdk-sdk-d-ts-hookjsonoutput-3a599e4c"></a>

### `sdk.d.ts#HookJSONOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1006`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1006)。

```ts
type HookJSONOutput = AsyncHookJSONOutput | SyncHookJSONOutput
```

联合分支：`AsyncHookJSONOutput`、`SyncHookJSONOutput`。

<a id="sdk-sdk-d-ts-hookpermissiondecision-814678ac"></a>

### `sdk.d.ts#HookPermissionDecision`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1008`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1008)。

```ts
type HookPermissionDecision = 'allow' | 'deny' | 'ask' | 'defer'
```

联合分支：`'allow'`、`'deny'`、`'ask'`、`'defer'`。

<a id="sdk-sdk-d-ts-importsessiontostore-8fc38994"></a>

### `sdk.d.ts#importSessionToStore`

把磁盘会话导入外部存储。。alpha。来源：[`sdk.d.ts:1024`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1024)。

```ts
importSessionToStore(_sessionId: string, _store: SessionStore, _options?: ImportSessionToStoreOptions): Promise<void>
```

<a id="sdk-sdk-d-ts-importsessiontostoreoptions-de8f940b"></a>

### `sdk.d.ts#ImportSessionToStoreOptions`

会话读取、分支或恢复。alpha。来源：[`sdk.d.ts:1030`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1030)。

```ts
type ImportSessionToStoreOptions = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `dir` | `dir?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1036`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1036) |
| `includeSubagents` | `includeSubagents?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1040`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1040) |
| `batchSize` | `batchSize?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1046`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1046) |

<a id="sdk-sdk-d-ts-infershape-46de5f66"></a>

### `sdk.d.ts#InferShape`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1049`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1049)。

```ts
type InferShape = { [K in keyof T]: T[K] extends { _output: infer O; } ? O : never; } & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:0>._output` | `_output: infer O` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1051`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1051) |

<a id="sdk-sdk-d-ts-inmemorysessionstore-e1ba5ba7"></a>

### `sdk.d.ts#InMemorySessionStore`

会话持久化契约。alpha。来源：[`sdk.d.ts:1061`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1061)。

```ts
class InMemorySessionStore implements SessionStore
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `append` | `append(key: SessionKey, entries: SessionStoreEntry[]): Promise<void>` | 按序保存原生记录。 | [`sdk.d.ts:1067`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1067) |
| `load` | `load(key: SessionKey): Promise<SessionStoreEntry[] \| null>` | 读取完整历史，不仅是 UI 可见消息。 | [`sdk.d.ts:1068`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1068) |
| `listSessions` | `listSessions(projectKey: string): Promise<Array<{…}>>` | 列出指定工作目录的会话摘要。 | [`sdk.d.ts:1069`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1069) |
| `listSessions.return<arg:0><arg:0>.sessionId` | `sessionId: string` | 指定 UUID；计划值不是已创建成功的证据。 | [`sdk.d.ts:1070`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1070) |
| `listSessions.return<arg:0><arg:0>.mtime` | `mtime: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1071`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1071) |
| `listSessionSummaries` | `listSessionSummaries(projectKey: string): Promise<SessionSummaryEntry[]>` | 列预计算摘要。 | [`sdk.d.ts:1073`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1073) |
| `delete` | `delete(key: SessionKey): Promise<void>` | 删除存储项。 | [`sdk.d.ts:1074`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1074) |
| `listSubkeys` | `listSubkeys(key: {…}): Promise<string[]>` | 列附属记录。 | [`sdk.d.ts:1075`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1075) |
| `listSubkeys.parameter.key.projectKey` | `projectKey: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1076`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1076) |
| `listSubkeys.parameter.key.sessionId` | `sessionId: string` | 指定 UUID；计划值不是已创建成功的证据。 | [`sdk.d.ts:1077`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1077) |
| `getEntries` | `getEntries(key: SessionKey): SessionStoreEntry[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1080`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1080) |
| `size` | `size(): number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1082`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1082) |
| `clear` | `clear(): void` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1084`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1084) |

<a id="sdk-sdk-d-ts-instructionsloadedhookinput-356ae7ec"></a>

### `sdk.d.ts#InstructionsLoadedHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1087`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1087)。

```ts
type InstructionsLoadedHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'InstructionsLoaded'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1088`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1088) |
| `<intersection:1>.file_path` | `file_path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1089`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1089) |
| `<intersection:1>.memory_type` | `memory_type: 'User' \| 'Project' \| 'Local' \| 'Managed'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1090`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1090) |
| `<intersection:1>.load_reason` | `load_reason: 'session_start' \| 'nested_traversal' \| 'path_glob_match' \| 'include' \| 'compact'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1091`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1091) |
| `<intersection:1>.globs` | `globs?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1092`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1092) |
| `<intersection:1>.trigger_file_path` | `trigger_file_path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1093`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1093) |
| `<intersection:1>.parent_file_path` | `parent_file_path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1094`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1094) |

<a id="sdk-sdk-d-ts-jsonschemaoutputformat-37ff749b"></a>

### `sdk.d.ts#JsonSchemaOutputFormat`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1097`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1097)。

```ts
type JsonSchemaOutputFormat = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'json_schema'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1098`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1098) |
| `schema` | `schema: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1099`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1099) |

<a id="sdk-sdk-d-ts-legacy_tool_name_aliases-3b49dc19"></a>

### `sdk.d.ts#LEGACY_TOOL_NAME_ALIASES`

公开声明；具体约束按所列类型与源位置核对。alpha。来源：[`sdk.d.ts:1109`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1109)。

```ts
const LEGACY_TOOL_NAME_ALIASES = Readonly<Record<string, string>>
```

<a id="sdk-sdk-d-ts-listsessions-d1ca4abf"></a>

### `sdk.d.ts#listSessions`

列出指定工作目录的会话摘要。。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1130`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1130)。

```ts
listSessions(_options?: ListSessionsOptions): Promise<SDKSessionInfo[]>
```

<a id="sdk-sdk-d-ts-listsessionsoptions-cbdffa6e"></a>

### `sdk.d.ts#ListSessionsOptions`

会话读取、分支或恢复。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1135`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1135)。

```ts
type ListSessionsOptions = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `dir` | `dir?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1141`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1141) |
| `limit` | `limit?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1143`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1143) |
| `offset` | `offset?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1148`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1148) |
| `includeWorktrees` | `includeWorktrees?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1155`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1155) |
| `includeProgrammatic` | `includeProgrammatic?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1166`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1166) |
| `sessionStore` | `sessionStore?: SessionStore` | 外部持久化适配器；load 返回完整有序记录。；alpha | [`sdk.d.ts:1172`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1172) |

<a id="sdk-sdk-d-ts-listsubagents-d8450588"></a>

### `sdk.d.ts#listSubagents`

枚举会话保存的子 Agent 标识。。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1185`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1185)。

```ts
listSubagents(_sessionId: string, _options?: ListSubagentsOptions): Promise<string[]>
```

<a id="sdk-sdk-d-ts-listsubagentsoptions-e8eb7a81"></a>

### `sdk.d.ts#ListSubagentsOptions`

运行器／初始化选项。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1190`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1190)。

```ts
type ListSubagentsOptions = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `dir` | `dir?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1192`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1192) |
| `sessionStore` | `sessionStore?: SessionStore` | 外部持久化适配器；load 返回完整有序记录。；alpha | [`sdk.d.ts:1198`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1198) |

<a id="sdk-sdk-d-ts-mcpclaudeaiproxyserverconfig-0a32656f"></a>

### `sdk.d.ts#McpClaudeAIProxyServerConfig`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1201`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1201)。

```ts
type McpClaudeAIProxyServerConfig = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'claudeai-proxy'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1202`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1202) |
| `url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1203`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1203) |
| `id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1204`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1204) |
| `timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1208`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1208) |

<a id="sdk-sdk-d-ts-mcphttpserverconfig-0f3367a3"></a>

### `sdk.d.ts#McpHttpServerConfig`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1211`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1211)。

```ts
type McpHttpServerConfig = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'http'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1212`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1212) |
| `url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1213`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1213) |
| `headers` | `headers?: Record<string, string>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1214`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1214) |
| `tools` | `tools?: McpServerToolPolicy[]` | 本次工具集合。 | [`sdk.d.ts:1215`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1215) |
| `timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1219`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1219) |
| `alwaysLoad` | `alwaysLoad?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1224`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1224) |

<a id="sdk-sdk-d-ts-mcpsdkserverconfig-e0629237"></a>

### `sdk.d.ts#McpSdkServerConfig`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1228`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1228)。

```ts
type McpSdkServerConfig = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'sdk'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1229`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1229) |
| `name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1230`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1230) |
| `timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1234`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1234) |
| `tools` | `tools?: McpServerToolPolicy[]` | 本次工具集合。 | [`sdk.d.ts:1240`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1240) |

<a id="sdk-sdk-d-ts-mcpsdkserverconfigwithinstance-8e357c8f"></a>

### `sdk.d.ts#McpSdkServerConfigWithInstance`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1247`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1247)。

```ts
type McpSdkServerConfigWithInstance = McpSdkServerConfig & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.instance` | `instance: McpServer` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1248`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1248) |

<a id="sdk-sdk-d-ts-mcpserverconfig-200c38c9"></a>

### `sdk.d.ts#McpServerConfig`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1254`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1254)。

```ts
type McpServerConfig = McpStdioServerConfig | McpSSEServerConfig | McpHttpServerConfig | McpSdkServerConfigWithInstance
```

联合分支：`McpStdioServerConfig`、`McpSSEServerConfig`、`McpHttpServerConfig`、`McpSdkServerConfigWithInstance`。

<a id="sdk-sdk-d-ts-mcpserverconfigforprocesstransport-e25b7230"></a>

### `sdk.d.ts#McpServerConfigForProcessTransport`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1256`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1256)。

```ts
type McpServerConfigForProcessTransport = McpStdioServerConfig | McpSSEServerConfig | McpHttpServerConfig | McpSdkServerConfig
```

联合分支：`McpStdioServerConfig`、`McpSSEServerConfig`、`McpHttpServerConfig`、`McpSdkServerConfig`。

<a id="sdk-sdk-d-ts-mcpserverprovenance-e443bfb3"></a>

### `sdk.d.ts#McpServerProvenance`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1261`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1261)。

```ts
type McpServerProvenance = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1262`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1262) |
| `source` | `source: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1266`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1266) |

<a id="sdk-sdk-d-ts-mcpserverstatus-17f44fb9"></a>

### `sdk.d.ts#McpServerStatus`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1272`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1272)。

```ts
type McpServerStatus = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1276`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1276) |
| `status` | `status: 'connected' \| 'failed' \| 'needs-auth' \| 'pending' \| 'disabled'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1280`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1280) |
| `serverInfo` | `serverInfo?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1284`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1284) |
| `serverInfo.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1285`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1285) |
| `serverInfo.version` | `version: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1286`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1286) |
| `error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1291`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1291) |
| `config` | `config?: McpServerStatusConfig` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1296`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1296) |
| `scope` | `scope?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1303`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1303) |
| `source` | `source?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1307`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1307) |
| `tools` | `tools?: {…}[]` | 本次工具集合。 | [`sdk.d.ts:1311`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1311) |
| `tools[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1312`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1312) |
| `tools[].description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1313`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1313) |
| `tools[].annotations` | `annotations?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1314`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1314) |
| `tools[].annotations.readOnly` | `readOnly?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1315`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1315) |
| `tools[].annotations.destructive` | `destructive?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1316`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1316) |
| `tools[].annotations.openWorld` | `openWorld?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1317`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1317) |
| `tools[]._meta` | `_meta?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1322`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1322) |

<a id="sdk-sdk-d-ts-mcpserverstatusconfig-3fc7573c"></a>

### `sdk.d.ts#McpServerStatusConfig`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1327`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1327)。

```ts
type McpServerStatusConfig = McpServerConfigForProcessTransport | McpClaudeAIProxyServerConfig
```

联合分支：`McpServerConfigForProcessTransport`、`McpClaudeAIProxyServerConfig`。

<a id="sdk-sdk-d-ts-mcpservertoolpolicy-7a9f3c65"></a>

### `sdk.d.ts#McpServerToolPolicy`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1332`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1332)。

```ts
type McpServerToolPolicy = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1333`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1333) |
| `permission_policy` | `permission_policy?: 'always_allow' \| 'always_ask' \| 'always_deny'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1334`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1334) |
| `org_max_permission` | `org_max_permission?: 'allow' \| 'ask' \| 'blocked'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1338`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1338) |

<a id="sdk-sdk-d-ts-mcpsetserversresult-85433f89"></a>

### `sdk.d.ts#McpSetServersResult`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1344`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1344)。

```ts
type McpSetServersResult = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `added` | `added: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1348`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1348) |
| `removed` | `removed: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1352`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1352) |
| `errors` | `errors: Record<string, string>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1356`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1356) |

<a id="sdk-sdk-d-ts-mcpsseserverconfig-1a3a5ce8"></a>

### `sdk.d.ts#McpSSEServerConfig`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1359`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1359)。

```ts
type McpSSEServerConfig = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'sse'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1360`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1360) |
| `url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1361`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1361) |
| `headers` | `headers?: Record<string, string>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1362`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1362) |
| `tools` | `tools?: McpServerToolPolicy[]` | 本次工具集合。 | [`sdk.d.ts:1363`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1363) |
| `timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1367`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1367) |
| `alwaysLoad` | `alwaysLoad?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1372`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1372) |

<a id="sdk-sdk-d-ts-mcpstdioserverconfig-e2dbf2ea"></a>

### `sdk.d.ts#McpStdioServerConfig`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1376`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1376)。

```ts
type McpStdioServerConfig = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type?: 'stdio'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1377`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1377) |
| `command` | `command: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1378`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1378) |
| `args` | `args?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1379`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1379) |
| `env` | `env?: Record<string, string>` | CLI 环境；凭据不得输出到日志。 | [`sdk.d.ts:1380`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1380) |
| `timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1384`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1384) |
| `alwaysLoad` | `alwaysLoad?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1388`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1388) |

<a id="sdk-sdk-d-ts-messagedisplayhookinput-b3af5deb"></a>

### `sdk.d.ts#MessageDisplayHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1395`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1395)。

```ts
type MessageDisplayHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'MessageDisplay'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1396`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1396) |
| `<intersection:1>.turn_id` | `turn_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1400`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1400) |
| `<intersection:1>.message_id` | `message_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1404`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1404) |
| `<intersection:1>.index` | `index: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1408`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1408) |
| `<intersection:1>.final` | `final: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1412`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1412) |
| `<intersection:1>.delta` | `delta: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1416`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1416) |

<a id="sdk-sdk-d-ts-messagedisplayhookspecificoutput-30a1abcb"></a>

### `sdk.d.ts#MessageDisplayHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1422`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1422)。

```ts
type MessageDisplayHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'MessageDisplay'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1423`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1423) |
| `displayContent` | `displayContent?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1427`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1427) |

<a id="sdk-sdk-d-ts-modelinfo-61313fe5"></a>

### `sdk.d.ts#ModelInfo`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1433`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1433)。

```ts
type ModelInfo = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `value` | `value: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1437`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1437) |
| `resolvedModel` | `resolvedModel?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1441`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1441) |
| `displayName` | `displayName: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1445`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1445) |
| `description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1449`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1449) |
| `supportsEffort` | `supportsEffort?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1453`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1453) |
| `supportedEffortLevels` | `supportedEffortLevels?: 'low' \| 'medium' \| 'high' \| 'xhigh' \| 'max'[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1457`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1457) |
| `supportsAdaptiveThinking` | `supportsAdaptiveThinking?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1461`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1461) |
| `supportsFastMode` | `supportsFastMode?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1465`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1465) |
| `supportsAutoMode` | `supportsAutoMode?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1469`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1469) |

<a id="sdk-sdk-d-ts-modelusage-c3845379"></a>

### `sdk.d.ts#ModelUsage`

用量／限制信息。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1475`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1475)。

```ts
type ModelUsage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `inputTokens` | `inputTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1476`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1476) |
| `outputTokens` | `outputTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1477`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1477) |
| `thinkingTokens` | `thinkingTokens?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1481`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1481) |
| `cacheReadInputTokens` | `cacheReadInputTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1482`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1482) |
| `cacheCreationInputTokens` | `cacheCreationInputTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1483`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1483) |
| `cacheCreationEphemeral5mInputTokens` | `cacheCreationEphemeral5mInputTokens?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1487`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1487) |
| `cacheCreationEphemeral1hInputTokens` | `cacheCreationEphemeral1hInputTokens?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1491`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1491) |
| `webSearchRequests` | `webSearchRequests: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1492`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1492) |
| `costUSD` | `costUSD: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1493`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1493) |
| `contextWindow` | `contextWindow: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1494`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1494) |
| `maxOutputTokens` | `maxOutputTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1495`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1495) |
| `canonicalModel` | `canonicalModel?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1499`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1499) |
| `provider` | `provider?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1503`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1503) |
| `costBasis` | `costBasis?: 'list' \| 'managed' \| 'unknown'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1507`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1507) |

<a id="sdk-sdk-d-ts-nonnullableusage-851bbf76"></a>

### `sdk.d.ts#NonNullableUsage`

用量／限制信息。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1510`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1510)。

```ts
type NonNullableUsage = { [K in keyof BetaUsage]: K extends 'fallback_credit' ? BetaUsage[K] : NonNullable<BetaUsage[K]>; }
```

<a id="sdk-sdk-d-ts-notificationhookinput-c07aa010"></a>

### `sdk.d.ts#NotificationHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1514`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1514)。

```ts
type NotificationHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'Notification'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1515`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1515) |
| `<intersection:1>.message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1516`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1516) |
| `<intersection:1>.title` | `title?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1517`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1517) |
| `<intersection:1>.notification_type` | `notification_type: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1518`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1518) |

<a id="sdk-sdk-d-ts-notificationhookspecificoutput-13f122c8"></a>

### `sdk.d.ts#NotificationHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1521`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1521)。

```ts
type NotificationHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'Notification'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1522`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1522) |
| `additionalContext` | `additionalContext?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1523`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1523) |

<a id="sdk-sdk-d-ts-onelicitation-27712e49"></a>

### `sdk.d.ts#OnElicitation`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1536`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1536)。

```ts
type OnElicitation = (request: ElicitationRequest, options: {…}) => Promise<ElicitationResult | null>
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `.parameter.options.signal` | `signal: AbortSignal` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1537`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1537) |
| `.parameter.options.requestId` | `requestId: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1543`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1543) |

<a id="sdk-sdk-d-ts-onuserdialog-8aeb56a5"></a>

### `sdk.d.ts#OnUserDialog`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1558`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1558)。

```ts
type OnUserDialog = (request: UserDialogRequest, options: {…}) => Promise<UserDialogResult | null>
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `.parameter.options.signal` | `signal: AbortSignal` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1559`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1559) |
| `.parameter.options.requestId` | `requestId: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1565`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1565) |

<a id="sdk-sdk-d-ts-options-c5e7a98f"></a>

### `sdk.d.ts#Options`

运行器／初始化选项。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:1572`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1572)。

```ts
type Options = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `abortController` | `abortController?: AbortController` | 取消控制。 | [`sdk.d.ts:1577`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1577) |
| `additionalDirectories` | `additionalDirectories?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1582`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1582) |
| `projectConfigRoot` | `projectConfigRoot?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1592`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1592) |
| `agent` | `agent?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1611`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1611) |
| `agents` | `agents?: Record<string, AgentDefinition>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1627`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1627) |
| `allowedTools` | `allowedTools?: string[]` | 自动许可规则。 | [`sdk.d.ts:1635`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1635) |
| `canUseTool` | `canUseTool?: CanUseTool` | 工具授权回调。 | [`sdk.d.ts:1640`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1640) |
| `continue` | `continue?: boolean` | 恢复当前目录最近会话。 | [`sdk.d.ts:1645`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1645) |
| `cwd` | `cwd?: string` | 运行目录，影响项目配置和历史定位。 | [`sdk.d.ts:1649`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1649) |
| `disallowedTools` | `disallowedTools?: string[]` | 工具禁止规则。 | [`sdk.d.ts:1655`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1655) |
| `toolAliases` | `toolAliases?: Record<string, string>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1681`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1681) |
| `tools` | `tools?: string[] \| {…}` | 本次工具集合。 | [`sdk.d.ts:1692`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1692) |
| `tools<union:1>.type` | `type: 'preset'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1693`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1693) |
| `tools<union:1>.preset` | `preset: 'claude_code'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1694`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1694) |
| `env` | `env?: {…}` | CLI 环境；凭据不得输出到日志。 | [`sdk.d.ts:1712`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1712) |
| `env.[index]` | `[envVar: string]: string \| undefined` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1713`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1713) |
| `executable` | `executable?: 'bun' \| 'deno' \| 'node'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1719`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1719) |
| `executableArgs` | `executableArgs?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1723`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1723) |
| `extraArgs` | `extraArgs?: Record<string, string \| null>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1729`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1729) |
| `fallbackModel` | `fallbackModel?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1736`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1736) |
| `enableFileCheckpointing` | `enableFileCheckpointing?: boolean` | 启用文件检查点。 | [`sdk.d.ts:1745`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1745) |
| `toolConfig` | `toolConfig?: ToolConfig` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1756`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1756) |
| `forkSession` | `forkSession?: boolean` | 独立函数复制并重映射历史；Options 同名字段是启动时分支开关。 | [`sdk.d.ts:1761`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1761) |
| `betas` | `betas?: SdkBeta[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1768`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1768) |
| `hooks` | `hooks?: Partial<Record<HookEvent, HookCallbackMatcher[]>>` | Hook 回调定义。 | [`sdk.d.ts:1782`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1782) |
| `onElicitation` | `onElicitation?: OnElicitation` | 处理 MCP 信息收集请求。 | [`sdk.d.ts:1803`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1803) |
| `onUserDialog` | `onUserDialog?: OnUserDialog` | 处理用户交互。 | [`sdk.d.ts:1817`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1817) |
| `supportedDialogKinds` | `supportedDialogKinds?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1839`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1839) |
| `perTaskStopAffordance` | `perTaskStopAffordance?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1859`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1859) |
| `persistSession` | `persistSession?: boolean` | 是否持久保存会话。 | [`sdk.d.ts:1869`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1869) |
| `sessionStore` | `sessionStore?: SessionStore` | 外部持久化适配器；load 返回完整有序记录。；alpha | [`sdk.d.ts:1881`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1881) |
| `sessionStoreFlush` | `sessionStoreFlush?: SessionStoreFlush` | 外部存储刷写时机。；alpha | [`sdk.d.ts:1889`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1889) |
| `loadTimeoutMs` | `loadTimeoutMs?: number` | 类型字段／方法；按签名使用；alpha | [`sdk.d.ts:1899`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1899) |
| `includeHookEvents` | `includeHookEvents?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1909`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1909) |
| `includePartialMessages` | `includePartialMessages?: boolean` | 包含增量输出，不等于最终完成。 | [`sdk.d.ts:1914`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1914) |
| `forwardSubagentText` | `forwardSubagentText?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1921`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1921) |
| `verbatimPrompts` | `verbatimPrompts?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1945`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1945) |
| `thinking` | `thinking?: ThinkingConfig` | 思考模式。 | [`sdk.d.ts:1958`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1958) |
| `effort` | `effort?: EffortLevel` | 思考强度。 | [`sdk.d.ts:1965`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1965) |
| `maxThinkingTokens` | `maxThinkingTokens?: number` | 类型字段／方法；按签名使用；deprecated | [`sdk.d.ts:1974`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1974) |
| `maxTurns` | `maxTurns?: number` | 轮数上限。 | [`sdk.d.ts:1979`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1979) |
| `maxBudgetUsd` | `maxBudgetUsd?: number` | 预算限制。 | [`sdk.d.ts:1984`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1984) |
| `taskBudget` | `taskBudget?: {…}` | 类型字段／方法；按签名使用；alpha | [`sdk.d.ts:1992`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1992) |
| `taskBudget.total` | `total: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:1993`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L1993) |
| `mcpServers` | `mcpServers?: Record<string, McpServerConfig>` | 本次 MCP 配置。 | [`sdk.d.ts:2009`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2009) |
| `model` | `model?: string` | 模型名或别名。 | [`sdk.d.ts:2014`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2014) |
| `outputFormat` | `outputFormat?: OutputFormat` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2027`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2027) |
| `pathToClaudeCodeExecutable` | `pathToClaudeCodeExecutable?: string` | 显式指定 CLI。 | [`sdk.d.ts:2031`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2031) |
| `permissionMode` | `permissionMode?: PermissionMode` | 初始原生权限模式。 | [`sdk.d.ts:2046`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2046) |
| `planModeInstructions` | `planModeInstructions?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2053`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2053) |
| `allowDangerouslySkipPermissions` | `allowDangerouslySkipPermissions?: boolean` | 允许之后切换 bypass，并非已启用 bypass。 | [`sdk.d.ts:2058`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2058) |
| `permissionPromptToolName` | `permissionPromptToolName?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2063`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2063) |
| `permissionPrompts` | `permissionPrompts?: 'host' \| 'none'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2072`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2072) |
| `plugins` | `plugins?: SdkPluginConfig[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2087`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2087) |
| `pluginDelivery` | `pluginDelivery?: 'argv' \| 'initialize'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2102`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2102) |
| `promptSuggestions` | `promptSuggestions?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2124`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2124) |
| `agentProgressSummaries` | `agentProgressSummaries?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2134`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2134) |
| `resume` | `resume?: string` | 要恢复的原生会话 ID。 | [`sdk.d.ts:2139`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2139) |
| `sessionId` | `sessionId?: string` | 指定 UUID；计划值不是已创建成功的证据。 | [`sdk.d.ts:2145`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2145) |
| `resumeSessionAt` | `resumeSessionAt?: string` | 保留到指定 chain UUID（含目标）；用于 headless 恢复。 | [`sdk.d.ts:2153`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2153) |
| `resumeDropsTurn` | `resumeDropsTurn?: string` | 声明要丢弃的用户轮 UUID；混入其它输入时拒绝。 | [`sdk.d.ts:2204`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2204) |
| `sandbox` | `sandbox?: SandboxSettings` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2260`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2260) |
| `settings` | `settings?: string \| Settings` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2278`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2278) |
| `managedSettings` | `managedSettings?: Settings` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2319`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2319) |
| `settingSources` | `settingSources?: SettingSource[]` | 选择用户／项目等设置来源。 | [`sdk.d.ts:2330`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2330) |
| `skills` | `skills?: string[] \| 'all'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2353`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2353) |
| `debug` | `debug?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2361`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2361) |
| `debugFile` | `debugFile?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2366`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2366) |
| `stderr` | `stderr?: (data: string) => void` | 接收 CLI 诊断，可能包含私密内容。 | [`sdk.d.ts:2371`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2371) |
| `strictMcpConfig` | `strictMcpConfig?: boolean` | 限制本次 MCP 来源。 | [`sdk.d.ts:2379`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2379) |
| `systemPrompt` | `systemPrompt?: string \| string[] \| {…} \| {…}` | 系统提示配置。 | [`sdk.d.ts:2481`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2481) |
| `systemPrompt<union:2>.type` | `type: 'custom'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2482`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2482) |
| `systemPrompt<union:2>.prompt` | `prompt: string \| string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2483`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2483) |
| `systemPrompt<union:2>.snapshot` | `snapshot?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2484`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2484) |
| `systemPrompt<union:3>.type` | `type: 'preset'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2486`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2486) |
| `systemPrompt<union:3>.preset` | `preset: 'claude_code'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2487`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2487) |
| `systemPrompt<union:3>.append` | `append?: string` | 按序保存原生记录。 | [`sdk.d.ts:2488`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2488) |
| `systemPrompt<union:3>.excludeDynamicSections` | `excludeDynamicSections?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2489`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2489) |
| `systemPrompt<union:3>.snapshot` | `snapshot?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2490`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2490) |
| `title` | `title?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2500`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2500) |
| `spawnClaudeCodeProcess` | `spawnClaudeCodeProcess?: (options: SpawnOptions) => SpawnedProcess` | 自定义进程传输。 | [`sdk.d.ts:2522`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2522) |

<a id="sdk-sdk-d-ts-org_policy_limit_prefixes-780bcf69"></a>

### `sdk.d.ts#ORG_POLICY_LIMIT_PREFIXES`

公开声明；具体约束按所列类型与源位置核对。alpha。来源：[`sdk.d.ts:2532`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2532)。

```ts
const ORG_POLICY_LIMIT_PREFIXES = readonly ['This service is disabled for your org']
```

<a id="sdk-sdk-d-ts-outputformat-9eb852ee"></a>

### `sdk.d.ts#OutputFormat`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2534`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2534)。

```ts
type OutputFormat = JsonSchemaOutputFormat
```

<a id="sdk-sdk-d-ts-outputformattype-6678424c"></a>

### `sdk.d.ts#OutputFormatType`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2536`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2536)。

```ts
type OutputFormatType = 'json_schema'
```

<a id="sdk-sdk-d-ts-permissionbehavior-32062bfc"></a>

### `sdk.d.ts#PermissionBehavior`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2538`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2538)。

```ts
type PermissionBehavior = 'allow' | 'deny' | 'ask'
```

联合分支：`'allow'`、`'deny'`、`'ask'`。

<a id="sdk-sdk-d-ts-permissiondecisionclassification-30af9e46"></a>

### `sdk.d.ts#PermissionDecisionClassification`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2543`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2543)。

```ts
type PermissionDecisionClassification = 'user_temporary' | 'user_permanent' | 'user_reject'
```

联合分支：`'user_temporary'`、`'user_permanent'`、`'user_reject'`。

<a id="sdk-sdk-d-ts-permissiondeniedhookinput-07dc0c02"></a>

### `sdk.d.ts#PermissionDeniedHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2545`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2545)。

```ts
type PermissionDeniedHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'PermissionDenied'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2546`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2546) |
| `<intersection:1>.tool_name` | `tool_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2547`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2547) |
| `<intersection:1>.tool_input` | `tool_input: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2548`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2548) |
| `<intersection:1>.tool_use_id` | `tool_use_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2549`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2549) |
| `<intersection:1>.reason` | `reason: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2550`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2550) |
| `<intersection:1>.mcp_server` | `mcp_server?: McpServerProvenance` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2551`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2551) |

<a id="sdk-sdk-d-ts-permissiondeniedhookspecificoutput-24a82232"></a>

### `sdk.d.ts#PermissionDeniedHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2554`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2554)。

```ts
type PermissionDeniedHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'PermissionDenied'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2555`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2555) |
| `retry` | `retry?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2556`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2556) |

<a id="sdk-sdk-d-ts-permissionmode-003db70f"></a>

### `sdk.d.ts#PermissionMode`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2562`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2562)。

```ts
type PermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'dontAsk' | 'auto'
```

联合分支：`'default'`、`'acceptEdits'`、`'bypassPermissions'`、`'plan'`、`'dontAsk'`、`'auto'`。

<a id="sdk-sdk-d-ts-permissionrequesthookinput-a1a2c32e"></a>

### `sdk.d.ts#PermissionRequestHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2564`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2564)。

```ts
type PermissionRequestHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'PermissionRequest'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2565`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2565) |
| `<intersection:1>.tool_name` | `tool_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2566`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2566) |
| `<intersection:1>.tool_input` | `tool_input: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2567`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2567) |
| `<intersection:1>.permission_suggestions` | `permission_suggestions?: PermissionUpdate[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2568`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2568) |
| `<intersection:1>.mcp_server` | `mcp_server?: McpServerProvenance` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2569`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2569) |

<a id="sdk-sdk-d-ts-permissionrequesthookspecificoutput-048b7880"></a>

### `sdk.d.ts#PermissionRequestHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2572`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2572)。

```ts
type PermissionRequestHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'PermissionRequest'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2573`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2573) |
| `decision` | `decision: {…} \| {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2574`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2574) |
| `decision<union:0>.behavior` | `behavior: 'allow'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2575`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2575) |
| `decision<union:0>.updatedInput` | `updatedInput?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2576`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2576) |
| `decision<union:0>.updatedPermissions` | `updatedPermissions?: PermissionUpdate[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2577`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2577) |
| `decision<union:1>.behavior` | `behavior: 'deny'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2579`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2579) |
| `decision<union:1>.message` | `message?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2580`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2580) |
| `decision<union:1>.interrupt` | `interrupt?: boolean` | 中断当前轮；回执不等于所有操作已经结束。 | [`sdk.d.ts:2581`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2581) |

<a id="sdk-sdk-d-ts-permissionresult-51164f68"></a>

### `sdk.d.ts#PermissionResult`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2585`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2585)。

```ts
type PermissionResult = {…} | {…}
```

联合分支：`{…}`、`{…}`。

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<union:0>.behavior` | `behavior: 'allow'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2586`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2586) |
| `<union:0>.updatedInput` | `updatedInput?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2587`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2587) |
| `<union:0>.updatedPermissions` | `updatedPermissions?: PermissionUpdate[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2588`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2588) |
| `<union:0>.toolUseID` | `toolUseID?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2589`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2589) |
| `<union:0>.decisionClassification` | `decisionClassification?: PermissionDecisionClassification` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2590`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2590) |
| `<union:1>.behavior` | `behavior: 'deny'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2592`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2592) |
| `<union:1>.message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2593`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2593) |
| `<union:1>.interrupt` | `interrupt?: boolean` | 中断当前轮；回执不等于所有操作已经结束。 | [`sdk.d.ts:2594`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2594) |
| `<union:1>.toolUseID` | `toolUseID?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2595`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2595) |
| `<union:1>.decisionClassification` | `decisionClassification?: PermissionDecisionClassification` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2596`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2596) |

<a id="sdk-sdk-d-ts-permissionrulevalue-e0184404"></a>

### `sdk.d.ts#PermissionRuleValue`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2599`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2599)。

```ts
type PermissionRuleValue = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `toolName` | `toolName: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2600`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2600) |
| `ruleContent` | `ruleContent?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2601`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2601) |

<a id="sdk-sdk-d-ts-permissionupdate-3b8cf192"></a>

### `sdk.d.ts#PermissionUpdate`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2604`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2604)。

```ts
type PermissionUpdate = {…} | {…} | {…} | {…} | {…} | {…}
```

联合分支：`{…}`、`{…}`、`{…}`、`{…}`、`{…}`、`{…}`。

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<union:0>.type` | `type: 'addRules'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2605`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2605) |
| `<union:0>.rules` | `rules: PermissionRuleValue[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2606`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2606) |
| `<union:0>.behavior` | `behavior: PermissionBehavior` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2607`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2607) |
| `<union:0>.destination` | `destination: PermissionUpdateDestination` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2608`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2608) |
| `<union:1>.type` | `type: 'replaceRules'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2610`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2610) |
| `<union:1>.rules` | `rules: PermissionRuleValue[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2611`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2611) |
| `<union:1>.behavior` | `behavior: PermissionBehavior` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2612`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2612) |
| `<union:1>.destination` | `destination: PermissionUpdateDestination` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2613`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2613) |
| `<union:2>.type` | `type: 'removeRules'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2615`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2615) |
| `<union:2>.rules` | `rules: PermissionRuleValue[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2616`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2616) |
| `<union:2>.behavior` | `behavior: PermissionBehavior` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2617`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2617) |
| `<union:2>.destination` | `destination: PermissionUpdateDestination` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2618`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2618) |
| `<union:3>.type` | `type: 'setMode'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2620`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2620) |
| `<union:3>.mode` | `mode: PermissionMode` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2621`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2621) |
| `<union:3>.destination` | `destination: PermissionUpdateDestination` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2622`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2622) |
| `<union:4>.type` | `type: 'addDirectories'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2624`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2624) |
| `<union:4>.directories` | `directories: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2625`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2625) |
| `<union:4>.destination` | `destination: PermissionUpdateDestination` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2626`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2626) |
| `<union:5>.type` | `type: 'removeDirectories'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2628`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2628) |
| `<union:5>.directories` | `directories: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2629`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2629) |
| `<union:5>.destination` | `destination: PermissionUpdateDestination` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2630`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2630) |

<a id="sdk-sdk-d-ts-permissionupdatedestination-ab420ac1"></a>

### `sdk.d.ts#PermissionUpdateDestination`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2633`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2633)。

```ts
type PermissionUpdateDestination = 'userSettings' | 'projectSettings' | 'localSettings' | 'session' | 'cliArg'
```

联合分支：`'userSettings'`、`'projectSettings'`、`'localSettings'`、`'session'`、`'cliArg'`。

<a id="sdk-sdk-d-ts-policysettingsorigin-3102feed"></a>

### `sdk.d.ts#PolicySettingsOrigin`

公开声明；具体约束按所列类型与源位置核对。alpha。来源：[`sdk.d.ts:2639`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2639)。

```ts
type PolicySettingsOrigin = 'helper' | 'remote' | 'plist' | 'hklm' | 'file' | 'parent' | 'hkcu'
```

联合分支：`'helper'`、`'remote'`、`'plist'`、`'hklm'`、`'file'`、`'parent'`、`'hkcu'`。

<a id="sdk-sdk-d-ts-postcompacthookinput-b84da314"></a>

### `sdk.d.ts#PostCompactHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2641`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2641)。

```ts
type PostCompactHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'PostCompact'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2642`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2642) |
| `<intersection:1>.trigger` | `trigger: 'manual' \| 'auto'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2643`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2643) |
| `<intersection:1>.compact_summary` | `compact_summary: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2647`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2647) |

<a id="sdk-sdk-d-ts-postmodelswitchhookinput-caef921f"></a>

### `sdk.d.ts#PostModelSwitchHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2650`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2650)。

```ts
type PostModelSwitchHookInput = BaseHookInput & {…} & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:0><intersection:1>.hook_event_name` | `hook_event_name: 'PostModelSwitch'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2651`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2651) |
| `<intersection:1>.from_model` | `from_model: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2656`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2656) |
| `<intersection:1>.to_model` | `to_model: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2660`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2660) |
| `<intersection:1>.requested_model` | `requested_model: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2664`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2664) |
| `<intersection:1>.source` | `source: 'command' \| 'picker' \| 'sdk' \| 'auto' \| 'resume'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2668`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2668) |
| `<intersection:1>.context_tokens` | `context_tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2672`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2672) |
| `<intersection:1>.prompt_cache_warm` | `prompt_cache_warm: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2676`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2676) |
| `<intersection:1>.cache_ttl` | `cache_ttl: '5m' \| '1h'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2677`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2677) |
| `<intersection:1>.estimated_cache_write_usd` | `estimated_cache_write_usd: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2681`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2681) |
| `<intersection:1>.pricing` | `pricing: 'configured' \| 'catalog' \| 'default'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2685`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2685) |

<a id="sdk-sdk-d-ts-postmodelswitchhookspecificoutput-79815c24"></a>

### `sdk.d.ts#PostModelSwitchHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2688`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2688)。

```ts
type PostModelSwitchHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'PostModelSwitch'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2689`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2689) |
| `additionalContext` | `additionalContext?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2693`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2693) |

<a id="sdk-sdk-d-ts-posttoolbatchhookinput-96201d05"></a>

### `sdk.d.ts#PostToolBatchHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2699`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2699)。

```ts
type PostToolBatchHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'PostToolBatch'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2700`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2700) |
| `<intersection:1>.tool_calls` | `tool_calls: PostToolBatchToolCall[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2701`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2701) |

<a id="sdk-sdk-d-ts-posttoolbatchhookspecificoutput-1862b969"></a>

### `sdk.d.ts#PostToolBatchHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2704`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2704)。

```ts
type PostToolBatchHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'PostToolBatch'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2705`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2705) |
| `additionalContext` | `additionalContext?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2706`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2706) |

<a id="sdk-sdk-d-ts-posttoolbatchtoolcall-b45c953e"></a>

### `sdk.d.ts#PostToolBatchToolCall`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2709`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2709)。

```ts
type PostToolBatchToolCall = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `tool_name` | `tool_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2710`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2710) |
| `tool_input` | `tool_input: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2711`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2711) |
| `tool_use_id` | `tool_use_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2712`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2712) |
| `tool_response` | `tool_response?: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2713`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2713) |

<a id="sdk-sdk-d-ts-posttoolusefailurehookinput-e42f8336"></a>

### `sdk.d.ts#PostToolUseFailureHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2716`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2716)。

```ts
type PostToolUseFailureHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'PostToolUseFailure'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2717`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2717) |
| `<intersection:1>.tool_name` | `tool_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2718`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2718) |
| `<intersection:1>.tool_input` | `tool_input: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2719`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2719) |
| `<intersection:1>.tool_use_id` | `tool_use_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2720`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2720) |
| `<intersection:1>.error` | `error: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2721`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2721) |
| `<intersection:1>.is_interrupt` | `is_interrupt?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2722`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2722) |
| `<intersection:1>.duration_ms` | `duration_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2726`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2726) |
| `<intersection:1>.mcp_server` | `mcp_server?: McpServerProvenance` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2727`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2727) |

<a id="sdk-sdk-d-ts-posttoolusefailurehookspecificoutput-55d64aab"></a>

### `sdk.d.ts#PostToolUseFailureHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2730`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2730)。

```ts
type PostToolUseFailureHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'PostToolUseFailure'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2731`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2731) |
| `additionalContext` | `additionalContext?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2732`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2732) |

<a id="sdk-sdk-d-ts-posttoolusehookinput-4f662934"></a>

### `sdk.d.ts#PostToolUseHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2735`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2735)。

```ts
type PostToolUseHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'PostToolUse'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2736`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2736) |
| `<intersection:1>.tool_name` | `tool_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2737`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2737) |
| `<intersection:1>.tool_input` | `tool_input: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2738`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2738) |
| `<intersection:1>.tool_response` | `tool_response: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2739`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2739) |
| `<intersection:1>.tool_use_id` | `tool_use_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2740`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2740) |
| `<intersection:1>.duration_ms` | `duration_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2744`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2744) |
| `<intersection:1>.mcp_server` | `mcp_server?: McpServerProvenance` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2745`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2745) |

<a id="sdk-sdk-d-ts-posttoolusehookspecificoutput-c27638c9"></a>

### `sdk.d.ts#PostToolUseHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2748`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2748)。

```ts
type PostToolUseHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'PostToolUse'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2749`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2749) |
| `additionalContext` | `additionalContext?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2750`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2750) |
| `classifierContext` | `classifierContext?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2754`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2754) |
| `updatedToolOutput` | `updatedToolOutput?: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2758`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2758) |
| `updatedMCPToolOutput` | `updatedMCPToolOutput?: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2762`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2762) |

<a id="sdk-sdk-d-ts-precompacthookinput-f3209294"></a>

### `sdk.d.ts#PreCompactHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2765`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2765)。

```ts
type PreCompactHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'PreCompact'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2766`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2766) |
| `<intersection:1>.trigger` | `trigger: 'manual' \| 'auto'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2767`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2767) |
| `<intersection:1>.custom_instructions` | `custom_instructions: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2768`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2768) |

<a id="sdk-sdk-d-ts-premodelswitchhookinput-b89b8adb"></a>

### `sdk.d.ts#PreModelSwitchHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2771`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2771)。

```ts
type PreModelSwitchHookInput = BaseHookInput & {…} & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:0><intersection:1>.hook_event_name` | `hook_event_name: 'PreModelSwitch'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2772`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2772) |
| `<intersection:1>.from_model` | `from_model: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2777`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2777) |
| `<intersection:1>.to_model` | `to_model: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2781`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2781) |
| `<intersection:1>.requested_model` | `requested_model: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2785`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2785) |
| `<intersection:1>.source` | `source: 'command' \| 'picker' \| 'sdk'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2789`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2789) |
| `<intersection:1>.context_tokens` | `context_tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2793`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2793) |
| `<intersection:1>.prompt_cache_warm` | `prompt_cache_warm: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2797`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2797) |
| `<intersection:1>.cache_ttl` | `cache_ttl: '5m' \| '1h'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2798`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2798) |
| `<intersection:1>.estimated_cache_write_usd` | `estimated_cache_write_usd: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2802`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2802) |
| `<intersection:1>.pricing` | `pricing: 'configured' \| 'catalog' \| 'default'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2806`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2806) |

<a id="sdk-sdk-d-ts-premodelswitchhookspecificoutput-4d0d5f90"></a>

### `sdk.d.ts#PreModelSwitchHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2809`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2809)。

```ts
type PreModelSwitchHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'PreModelSwitch'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2810`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2810) |
| `permissionDecision` | `permissionDecision?: 'allow' \| 'deny' \| 'ask'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2814`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2814) |
| `permissionDecisionReason` | `permissionDecisionReason?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2815`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2815) |

<a id="sdk-sdk-d-ts-pretoolusehookinput-5394f7e8"></a>

### `sdk.d.ts#PreToolUseHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2818`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2818)。

```ts
type PreToolUseHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'PreToolUse'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2819`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2819) |
| `<intersection:1>.tool_name` | `tool_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2820`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2820) |
| `<intersection:1>.tool_input` | `tool_input: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2821`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2821) |
| `<intersection:1>.tool_use_id` | `tool_use_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2822`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2822) |
| `<intersection:1>.mcp_server` | `mcp_server?: McpServerProvenance` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2823`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2823) |

<a id="sdk-sdk-d-ts-pretoolusehookspecificoutput-c2887bfd"></a>

### `sdk.d.ts#PreToolUseHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2826`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2826)。

```ts
type PreToolUseHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'PreToolUse'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2827`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2827) |
| `permissionDecision` | `permissionDecision?: HookPermissionDecision` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2828`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2828) |
| `permissionDecisionReason` | `permissionDecisionReason?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2829`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2829) |
| `updatedInput` | `updatedInput?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2830`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2830) |
| `additionalContext` | `additionalContext?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2831`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2831) |

<a id="sdk-sdk-d-ts-prewarm-25ca5ab6"></a>

### `sdk.d.ts#prewarm`

提前准备无会话进程；不等于恢复某个旧会话。。alpha。来源：[`sdk.d.ts:2904`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2904)。

```ts
prewarm(_params?: {…}): Promise<SpareProcess>
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `.parameter._params.options` | `options?: Options` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2905`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2905) |
| `.parameter._params.initializeTimeoutMs` | `initializeTimeoutMs?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2910`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2910) |

<a id="sdk-sdk-d-ts-provenanceentry-95695957"></a>

### `sdk.d.ts#ProvenanceEntry`

公开声明；具体约束按所列类型与源位置核对。alpha。来源：[`sdk.d.ts:2917`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2917)。

```ts
type ProvenanceEntry = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `source` | `source: ResolvedSettingSource` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2918`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2918) |
| `path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2920`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2920) |
| `policyOrigin` | `policyOrigin?: PolicySettingsOrigin` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2922`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2922) |

<a id="sdk-sdk-d-ts-query-36273e1f"></a>

### `sdk.d.ts#query`

创建消息异步流并控制 Agent 运行；本地入口会启动 CLI。。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3336`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3336)。

```ts
query(_params: {…}): Query
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `.parameter._params.prompt` | `prompt: string \| AsyncIterable<SDKUserMessage>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3337`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3337) |
| `.parameter._params.options` | `options?: Options` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3338`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3338) |

<a id="sdk-sdk-d-ts-query-821a5016"></a>

### `sdk.d.ts#Query`

运行器／初始化选项。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:2929`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2929)。

```ts
interface Query extends AsyncGenerator<SDKMessage, void>
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `interrupt` | `interrupt(): Promise<SDKControlInterruptResponse \| undefined>` | 中断当前轮；回执不等于所有操作已经结束。 | [`sdk.d.ts:2943`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2943) |
| `setPermissionMode` | `setPermissionMode(mode: PermissionMode): Promise<void>` | 切换原生权限模式并等待确认。 | [`sdk.d.ts:2950`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2950) |
| `setMcpPermissionModeOverride` | `setMcpPermissionModeOverride(serverName: string, mode: 'default' \| 'auto' \| null): Promise<{…}>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2967`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2967) |
| `setMcpPermissionModeOverride.return<arg:0>.warning` | `warning?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:2968`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2968) |
| `setModel` | `setModel(model?: string): Promise<void>` | 修改后续调用的模型。 | [`sdk.d.ts:2979`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L2979) |
| `setMaxThinkingTokens` | `setMaxThinkingTokens(maxThinkingTokens: number \| null, thinkingDisplay?: 'summarized' \| 'omitted' \| 'highlights' \| null): Promise<void>` | 调整后续思考 token 限制。；deprecated | [`sdk.d.ts:3006`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3006) |
| `applyFlagSettings` | `applyFlagSettings(settings: { [K in keyof Settings]?: K extends 'effortLevel' ? EffortLevel \| null : Settings[K] \| null; }): Promise<void>` | 更新启动参数层设置。 | [`sdk.d.ts:3034`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3034) |
| `updateSettings` | `updateSettings(source: 'localSettings' \| 'userSettings', settings: Record<string, unknown>): Promise<void>` | 更新指定作用域设置。 | [`sdk.d.ts:3049`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3049) |
| `initializationResult` | `initializationResult(): Promise<SDKControlInitializeResponse>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3058`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3058) |
| `reinitialize` | `reinitialize(): Promise<SDKControlInitializeResponse>` | 重新初始化可变配置。 | [`sdk.d.ts:3084`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3084) |
| `supportedCommands` | `supportedCommands(): Promise<SlashCommand[]>` | 列当前命令。 | [`sdk.d.ts:3090`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3090) |
| `supportedModels` | `supportedModels(): Promise<ModelInfo[]>` | 列当前可用模型。 | [`sdk.d.ts:3096`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3096) |
| `supportedAgents` | `supportedAgents(): Promise<AgentInfo[]>` | 列可用 Agent。 | [`sdk.d.ts:3102`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3102) |
| `mcpServerStatus` | `mcpServerStatus(): Promise<McpServerStatus[]>` | 读取 MCP 连接状态。 | [`sdk.d.ts:3108`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3108) |
| `getContextUsage` | `getContextUsage(opts?: {…}): Promise<SDKControlGetContextUsageResponse>` | 查询上下文占用；full 与 summary 成本不同。 | [`sdk.d.ts:3119`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3119) |
| `getContextUsage.parameter.opts.detail` | `detail?: 'summary' \| 'full'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3120`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3120) |
| `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET` | `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(opts?: {…}): Promise<SDKControlGetUsageResponse>` | 类型字段／方法；按签名使用；experimental | [`sdk.d.ts:3139`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3139) |
| `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET.parameter.opts.skipBehaviors` | `skipBehaviors?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3140`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3140) |
| `readFile` | `readFile(path: string, options?: {…}): Promise<SDKControlReadFileResponse \| null>` | 按会话读取权限读文件。 | [`sdk.d.ts:3161`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3161) |
| `readFile.parameter.options.maxBytes` | `maxBytes?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3162`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3162) |
| `readFile.parameter.options.encoding` | `encoding?: 'utf-8' \| 'base64'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3163`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3163) |
| `reloadPlugins` | `reloadPlugins(options?: {…}): Promise<SDKControlReloadPluginsResponse>` | 刷新插件，可能影响工具集与缓存。 | [`sdk.d.ts:3184`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3184) |
| `reloadPlugins.parameter.options.holdOnCacheImpact` | `holdOnCacheImpact?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3185`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3185) |
| `reloadPlugins.parameter.options.addPlugins` | `addPlugins?: SdkPluginConfig[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3186`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3186) |
| `reloadSkills` | `reloadSkills(): Promise<SDKControlReloadSkillsResponse>` | 刷新 skills。 | [`sdk.d.ts:3193`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3193) |
| `reloadOutputStyles` | `reloadOutputStyles(): Promise<SDKControlReloadOutputStylesResponse>` | 刷新输出样式。 | [`sdk.d.ts:3203`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3203) |
| `accountInfo` | `accountInfo(): Promise<AccountInfo>` | 读取运行身份信息。 | [`sdk.d.ts:3209`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3209) |
| `rewindFiles` | `rewindFiles(userMessageId: string, options?: {…}): Promise<RewindFilesResult>` | 只回退受跟踪文件，不回退对话。 | [`sdk.d.ts:3218`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3218) |
| `rewindFiles.parameter.options.dryRun` | `dryRun?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3219`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3219) |
| `seedReadState` | `seedReadState(path: string, mtime: number): Promise<void>` | 用路径和 mtime 恢复读缓存条目。 | [`sdk.d.ts:3231`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3231) |
| `reconnectMcpServer` | `reconnectMcpServer(serverName: string): Promise<void>` | 按名称重连 MCP。 | [`sdk.d.ts:3247`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3247) |
| `toggleMcpServer` | `toggleMcpServer(serverName: string, enabled: boolean): Promise<void>` | 启停 MCP server。 | [`sdk.d.ts:3255`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3255) |
| `readMcpResource` | `readMcpResource(serverName: string, uri: string): Promise<SDKControlMcpReadResourceResponse>` | 读取 MCP Apps 资源。；alpha | [`sdk.d.ts:3268`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3268) |
| `setMcpServers` | `setMcpServers(servers: Record<string, McpServerConfig>): Promise<McpSetServersResult>` | 配置动态 MCP 集合；不删除所有插件 server。 | [`sdk.d.ts:3297`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3297) |
| `streamInput` | `streamInput(stream: AsyncIterable<SDKUserMessage>): Promise<void>` | 持续输入消息，需关联 UUID 与接收回执。 | [`sdk.d.ts:3304`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3304) |
| `stopTask` | `stopTask(taskId: string): Promise<void>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3309`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3309) |
| `backgroundTasks` | `backgroundTasks(toolUseId?: string): Promise<boolean>` | 查询背景任务。 | [`sdk.d.ts:3324`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3324) |
| `close` | `close(): void` | 关闭运行器及其资源。 | [`sdk.d.ts:3333`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3333) |

<a id="sdk-sdk-d-ts-renamesession-d74d9461"></a>

### `sdk.d.ts#renameSession`

更新会话标题。。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3347`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3347)。

```ts
renameSession(_sessionId: string, _title: string, _options?: SessionMutationOptions): Promise<void>
```

<a id="sdk-sdk-d-ts-resolvedsettings-77903ad8"></a>

### `sdk.d.ts#ResolvedSettings`

公开声明；具体约束按所列类型与源位置核对。alpha。来源：[`sdk.d.ts:3353`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3353)。

```ts
type ResolvedSettings = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `effective` | `effective: Settings` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3355`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3355) |
| `provenance` | `provenance: Partial<Record<keyof Settings, ProvenanceEntry>>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3357`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3357) |
| `sources` | `sources: Array<{…}>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3362`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3362) |
| `sources<arg:0>.source` | `source: ResolvedSettingSource` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3363`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3363) |
| `sources<arg:0>.settings` | `settings: Settings` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3364`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3364) |
| `sources<arg:0>.path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3365`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3365) |
| `sources<arg:0>.policyOrigin` | `policyOrigin?: PolicySettingsOrigin` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3366`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3366) |

<a id="sdk-sdk-d-ts-resolvedsettingsource-62adc0c6"></a>

### `sdk.d.ts#ResolvedSettingSource`

公开声明；具体约束按所列类型与源位置核对。alpha。来源：[`sdk.d.ts:3377`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3377)。

```ts
type ResolvedSettingSource = SettingSource | 'managed' | 'flag'
```

联合分支：`SettingSource`、`'managed'`、`'flag'`。

<a id="sdk-sdk-d-ts-resolvesettings-3c749f16"></a>

### `sdk.d.ts#resolveSettings`

按原生来源与优先级解析设置。。alpha。来源：[`sdk.d.ts:3403`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3403)。

```ts
resolveSettings(_opts?: ResolveSettingsOptions): Promise<ResolvedSettings>
```

<a id="sdk-sdk-d-ts-resolvesettingsoptions-e363f5fe"></a>

### `sdk.d.ts#ResolveSettingsOptions`

运行器／初始化选项。alpha。来源：[`sdk.d.ts:3409`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3409)。

```ts
type ResolveSettingsOptions = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `cwd` | `cwd?: string` | 运行目录，影响项目配置和历史定位。 | [`sdk.d.ts:3414`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3414) |
| `settingSources` | `settingSources?: SettingSource[]` | 选择用户／项目等设置来源。 | [`sdk.d.ts:3420`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3420) |
| `managedSettings` | `managedSettings?: Settings` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3428`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3428) |
| `serverManagedSettings` | `serverManagedSettings?: Settings` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3436`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3436) |

<a id="sdk-sdk-d-ts-rewindfilesresult-f0facf5a"></a>

### `sdk.d.ts#RewindFilesResult`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3442`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3442)。

```ts
type RewindFilesResult = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `canRewind` | `canRewind: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3443`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3443) |
| `error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3444`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3444) |
| `filesChanged` | `filesChanged?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3445`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3445) |
| `insertions` | `insertions?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3446`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3446) |
| `deletions` | `deletions?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3447`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3447) |
| `skippedLinks` | `skippedLinks?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3451`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3451) |

<a id="sdk-sdk-d-ts-sandboxcredentialsconfig-569965d7"></a>

### `sdk.d.ts#SandboxCredentialsConfig`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3454`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3454)。

```ts
type SandboxCredentialsConfig = NonNullable<z.infer<ReturnType<typeof SandboxCredentialsConfigSchema>>>
```

<a id="sdk-sdk-d-ts-sandboxfilesystemconfig-02fbe2ac"></a>

### `sdk.d.ts#SandboxFilesystemConfig`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3516`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3516)。

```ts
type SandboxFilesystemConfig = NonNullable<z.infer<ReturnType<typeof SandboxFilesystemConfigSchema>>>
```

<a id="sdk-sdk-d-ts-sandboxignoreviolations-700c056d"></a>

### `sdk.d.ts#SandboxIgnoreViolations`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3530`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3530)。

```ts
type SandboxIgnoreViolations = NonNullable<SandboxSettings['ignoreViolations']>
```

<a id="sdk-sdk-d-ts-sandboxnetworkconfig-594d7fc9"></a>

### `sdk.d.ts#SandboxNetworkConfig`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3532`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3532)。

```ts
type SandboxNetworkConfig = NonNullable<z.infer<ReturnType<typeof SandboxNetworkConfigSchema>>>
```

<a id="sdk-sdk-d-ts-sandboxsettings-d463040e"></a>

### `sdk.d.ts#SandboxSettings`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3554`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3554)。

```ts
type SandboxSettings = z.infer<ReturnType<typeof SandboxSettingsSchema>>
```

<a id="sdk-sdk-d-ts-sdkactivegoalmessage-d6587607"></a>

### `sdk.d.ts#SDKActiveGoalMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3664`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3664)。

```ts
type SDKActiveGoalMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'active_goal'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3665`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3665) |
| `value` | `value: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3666`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3666) |
| `value<union:0>.condition` | `condition: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3667`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3667) |
| `value<union:0>.iterations` | `iterations: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3668`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3668) |
| `value<union:0>.set_at` | `set_at: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3669`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3669) |
| `value<union:0>.tokens_at_start` | `tokens_at_start: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3670`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3670) |
| `value<union:0>.last_reason` | `last_reason?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3671`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3671) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3673`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3673) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3674`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3674) |

<a id="sdk-sdk-d-ts-sdkapiretrymessage-c7274c7a"></a>

### `sdk.d.ts#SDKAPIRetryMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3680`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3680)。

```ts
type SDKAPIRetryMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3681`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3681) |
| `subtype` | `subtype: 'api_retry'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3682`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3682) |
| `attempt` | `attempt: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3683`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3683) |
| `max_retries` | `max_retries: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3684`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3684) |
| `retry_delay_ms` | `retry_delay_ms: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3685`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3685) |
| `error_status` | `error_status: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3686`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3686) |
| `error` | `error: SDKAssistantMessageError` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3687`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3687) |
| `no_response` | `no_response?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3691`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3691) |
| `no_response.waited_ms` | `waited_ms: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3692`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3692) |
| `no_response.retry_wait_ms` | `retry_wait_ms: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3693`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3693) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3695`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3695) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3696`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3696) |

<a id="sdk-sdk-d-ts-sdkassistantmessage-1d0aa1b8"></a>

### `sdk.d.ts#SDKAssistantMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3702`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3702)。

```ts
type SDKAssistantMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'assistant'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3703`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3703) |
| `message` | `message: BetaMessage` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3707`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3707) |
| `parent_tool_use_id` | `parent_tool_use_id: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3708`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3708) |
| `error` | `error?: SDKAssistantMessageError` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3709`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3709) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3710`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3710) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3712`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3712) |
| `request_id` | `request_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3713`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3713) |
| `user_message_uuid` | `user_message_uuid?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3718`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3718) |
| `user_message_uuids` | `user_message_uuids?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3722`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3722) |
| `resume_reason` | `resume_reason?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3726`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3726) |
| `resumed_from_incomplete_thinking` | `resumed_from_incomplete_thinking?: true` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3730`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3730) |
| `supersedes` | `supersedes?: UUID[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3734`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3734) |
| `aborted` | `aborted?: true` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3738`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3738) |
| `agent_id` | `agent_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3742`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3742) |
| `subagent_type` | `subagent_type?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3746`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3746) |
| `task_description` | `task_description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3750`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3750) |
| `timestamp` | `timestamp?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3759`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3759) |
| `context_usage` | `context_usage?: SDKContextUsage` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3764`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3764) |
| `usage_report` | `usage_report?: SDKUsageReport` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3768`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3768) |

<a id="sdk-sdk-d-ts-sdkassistantmessageerror-1a2af19c"></a>

### `sdk.d.ts#SDKAssistantMessageError`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3791`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3791)。

```ts
type SDKAssistantMessageError = 'authentication_failed' | 'oauth_org_not_allowed' | 'account_on_hold' | 'verification_required' | 'billing_error' | 'rate_limit' | 'overloaded' | 'invalid_request' | 'model_not_found' | 'server_error' | 'unknown' | 'max_output_tokens' | 'cloud_credential_error'
```

联合分支：`'authentication_failed'`、`'oauth_org_not_allowed'`、`'account_on_hold'`、`'verification_required'`、`'billing_error'`、`'rate_limit'`、`'overloaded'`、`'invalid_request'`、`'model_not_found'`、`'server_error'`、`'unknown'`、`'max_output_tokens'`、`'cloud_credential_error'`。

<a id="sdk-sdk-d-ts-sdkauthstatusmessage-9f35e460"></a>

### `sdk.d.ts#SDKAuthStatusMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3793`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3793)。

```ts
type SDKAuthStatusMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'auth_status'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3794`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3794) |
| `isAuthenticating` | `isAuthenticating: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3795`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3795) |
| `output` | `output: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3796`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3796) |
| `error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3797`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3797) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3798`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3798) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3799`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3799) |

<a id="sdk-sdk-d-ts-sdkbackgroundtaskschangedmessage-998ee5fc"></a>

### `sdk.d.ts#SDKBackgroundTasksChangedMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3805`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3805)。

```ts
type SDKBackgroundTasksChangedMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3806`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3806) |
| `subtype` | `subtype: 'background_tasks_changed'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3807`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3807) |
| `tasks` | `tasks: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3811`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3811) |
| `tasks[].task_id` | `task_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3812`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3812) |
| `tasks[].run_id` | `run_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3816`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3816) |
| `tasks[].task_type` | `task_type: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3817`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3817) |
| `tasks[].subagent_type` | `subagent_type?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3821`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3821) |
| `tasks[].description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3822`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3822) |
| `tasks[].parent_task_id` | `parent_task_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3826`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3826) |
| `tasks[].ambient` | `ambient?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3830`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3830) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3833`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3833) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3834`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3834) |

<a id="sdk-sdk-d-ts-sdkbeta-c713bbe8"></a>

### `sdk.d.ts#SdkBeta`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3837`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3837)。

```ts
type SdkBeta = 'context-1m-2025-08-07'
```

<a id="sdk-sdk-d-ts-sdkcommandschangedmessage-182b8995"></a>

### `sdk.d.ts#SDKCommandsChangedMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3842`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3842)。

```ts
type SDKCommandsChangedMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3843`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3843) |
| `subtype` | `subtype: 'commands_changed'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3844`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3844) |
| `commands` | `commands: SlashCommand[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3845`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3845) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3846`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3846) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3847`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3847) |

<a id="sdk-sdk-d-ts-sdkcompactboundarymessage-bf77cb7a"></a>

### `sdk.d.ts#SDKCompactBoundaryMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3850`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3850)。

```ts
type SDKCompactBoundaryMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3851`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3851) |
| `subtype` | `subtype: 'compact_boundary'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3852`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3852) |
| `compact_metadata` | `compact_metadata: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3853`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3853) |
| `compact_metadata.trigger` | `trigger: 'manual' \| 'auto'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3854`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3854) |
| `compact_metadata.pre_tokens` | `pre_tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3855`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3855) |
| `compact_metadata.post_tokens` | `post_tokens?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3856`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3856) |
| `compact_metadata.duration_ms` | `duration_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3858`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3858) |
| `compact_metadata.preserved_segment` | `preserved_segment?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3867`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3867) |
| `compact_metadata.preserved_segment.head_uuid` | `head_uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3868`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3868) |
| `compact_metadata.preserved_segment.anchor_uuid` | `anchor_uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3869`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3869) |
| `compact_metadata.preserved_segment.tail_uuid` | `tail_uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3870`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3870) |
| `compact_metadata.preserved_messages` | `preserved_messages?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3875`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3875) |
| `compact_metadata.preserved_messages.anchor_uuid` | `anchor_uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3876`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3876) |
| `compact_metadata.preserved_messages.uuids` | `uuids: UUID[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3877`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3877) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3882`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3882) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3883`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3883) |

<a id="sdk-sdk-d-ts-sdkcontextusage-7bbc3a0e"></a>

### `sdk.d.ts#SDKContextUsage`

用量／限制信息。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3890`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3890)。

```ts
type SDKContextUsage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `model` | `model: string` | 模型名或别名。 | [`sdk.d.ts:3894`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3894) |
| `total_tokens` | `total_tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3898`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3898) |
| `raw_max_tokens` | `raw_max_tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3902`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3902) |
| `percentage` | `percentage: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3906`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3906) |
| `over_limit` | `over_limit?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3910`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3910) |
| `over_limit.tokens_over` | `tokens_over: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3911`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3911) |
| `over_limit.kind` | `kind: 'hard_limit' \| 'compaction_window'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3912`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3912) |
| `categories` | `categories: SDKContextUsageCategory[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3914`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3914) |
| `mcp_tools` | `mcp_tools: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3915`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3915) |
| `mcp_tools[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3919`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3919) |
| `mcp_tools[].server_name` | `server_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3920`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3920) |
| `mcp_tools[].tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3921`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3921) |
| `memory_files` | `memory_files: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3923`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3923) |
| `memory_files[].path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3924`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3924) |
| `memory_files[].type` | `type: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3928`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3928) |
| `memory_files[].tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3929`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3929) |
| `agents` | `agents: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3931`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3931) |
| `agents[].agent_type` | `agent_type: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3932`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3932) |
| `agents[].source` | `source: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3936`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3936) |
| `agents[].tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3937`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3937) |
| `skills` | `skills?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3942`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3942) |
| `skills[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3943`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3943) |
| `skills[].source` | `source: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3947`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3947) |
| `skills[].plugin_name` | `plugin_name?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3948`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3948) |
| `skills[].tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3949`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3949) |

<a id="sdk-sdk-d-ts-sdkcontextusagecategory-886e15dd"></a>

### `sdk.d.ts#SDKContextUsageCategory`

用量／限制信息。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3956`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3956)。

```ts
type SDKContextUsageCategory = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3960`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3960) |
| `tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3961`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3961) |
| `kind` | `kind: 'used' \| 'free' \| 'buffer' \| 'deferred'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3965`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3965) |

<a id="sdk-sdk-d-ts-sdkcontrolgetcontextusageresponse-2bb6b755"></a>

### `sdk.d.ts#SDKControlGetContextUsageResponse`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4064`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4064)。

```ts
type SDKControlGetContextUsageResponse = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `categories` | `categories: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4065`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4065) |
| `categories[].id` | `id?: 'system_prompt' \| 'system_tools' \| 'mcp_tools' \| 'mcp_instructions' \| 'mcp_tools_deferred' \| 'system_tools_deferred' \| 'custom_agents' \| 'memory_files' \| 'skills' \| 'messages' \| 'autocompact_buffer' \| 'compact_buffer' \| 'free_space'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4069`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4069) |
| `categories[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4070`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4070) |
| `categories[].tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4071`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4071) |
| `categories[].color` | `color: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4072`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4072) |
| `categories[].isDeferred` | `isDeferred?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4073`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4073) |
| `categories[].kind` | `kind: 'used' \| 'free' \| 'buffer' \| 'deferred'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4077`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4077) |
| `totalTokens` | `totalTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4079`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4079) |
| `maxTokens` | `maxTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4080`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4080) |
| `rawMaxTokens` | `rawMaxTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4081`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4081) |
| `percentage` | `percentage: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4082`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4082) |
| `gridRows` | `gridRows: {…}[][]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4083`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4083) |
| `gridRows[][].color` | `color: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4084`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4084) |
| `gridRows[][].isFilled` | `isFilled: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4085`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4085) |
| `gridRows[][].categoryName` | `categoryName: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4086`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4086) |
| `gridRows[][].tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4087`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4087) |
| `gridRows[][].percentage` | `percentage: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4088`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4088) |
| `gridRows[][].squareFullness` | `squareFullness: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4089`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4089) |
| `model` | `model: string` | 模型名或别名。 | [`sdk.d.ts:4091`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4091) |
| `memoryFiles` | `memoryFiles: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4092`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4092) |
| `memoryFiles[].path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4093`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4093) |
| `memoryFiles[].type` | `type: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4094`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4094) |
| `memoryFiles[].tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4095`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4095) |
| `mcpTools` | `mcpTools: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4097`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4097) |
| `mcpTools[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4098`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4098) |
| `mcpTools[].serverName` | `serverName: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4099`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4099) |
| `mcpTools[].tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4100`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4100) |
| `mcpTools[].isLoaded` | `isLoaded?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4101`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4101) |
| `mcpInstructions` | `mcpInstructions?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4106`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4106) |
| `mcpInstructions[].serverName` | `serverName: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4110`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4110) |
| `mcpInstructions[].tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4111`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4111) |
| `deferredBuiltinTools` | `deferredBuiltinTools?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4113`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4113) |
| `deferredBuiltinTools[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4114`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4114) |
| `deferredBuiltinTools[].tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4115`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4115) |
| `deferredBuiltinTools[].isLoaded` | `isLoaded: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4116`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4116) |
| `systemTools` | `systemTools?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4118`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4118) |
| `systemTools[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4119`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4119) |
| `systemTools[].tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4120`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4120) |
| `systemPromptSections` | `systemPromptSections?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4122`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4122) |
| `systemPromptSections[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4123`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4123) |
| `systemPromptSections[].tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4124`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4124) |
| `agents` | `agents: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4126`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4126) |
| `agents[].agentType` | `agentType: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4127`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4127) |
| `agents[].source` | `source: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4128`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4128) |
| `agents[].pluginId` | `pluginId?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4132`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4132) |
| `agents[].path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4136`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4136) |
| `agents[].tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4137`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4137) |
| `slashCommands` | `slashCommands?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4139`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4139) |
| `slashCommands.totalCommands` | `totalCommands: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4140`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4140) |
| `slashCommands.includedCommands` | `includedCommands: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4141`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4141) |
| `slashCommands.tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4142`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4142) |
| `skills` | `skills?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4144`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4144) |
| `skills.totalSkills` | `totalSkills: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4145`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4145) |
| `skills.includedSkills` | `includedSkills: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4146`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4146) |
| `skills.tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4147`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4147) |
| `skills.skillFrontmatter` | `skillFrontmatter: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4148`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4148) |
| `skills.skillFrontmatter[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4149`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4149) |
| `skills.skillFrontmatter[].source` | `source: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4150`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4150) |
| `skills.skillFrontmatter[].pluginName` | `pluginName?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4154`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4154) |
| `skills.skillFrontmatter[].pluginId` | `pluginId?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4158`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4158) |
| `skills.skillFrontmatter[].path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4162`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4162) |
| `skills.skillFrontmatter[].tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4163`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4163) |
| `autoCompactThreshold` | `autoCompactThreshold?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4166`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4166) |
| `isAutoCompactEnabled` | `isAutoCompactEnabled: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4167`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4167) |
| `messageBreakdown` | `messageBreakdown?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4168`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4168) |
| `messageBreakdown.toolCallTokens` | `toolCallTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4169`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4169) |
| `messageBreakdown.toolResultTokens` | `toolResultTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4170`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4170) |
| `messageBreakdown.attachmentTokens` | `attachmentTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4171`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4171) |
| `messageBreakdown.assistantMessageTokens` | `assistantMessageTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4172`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4172) |
| `messageBreakdown.userMessageTokens` | `userMessageTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4173`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4173) |
| `messageBreakdown.redirectedContextTokens` | `redirectedContextTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4174`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4174) |
| `messageBreakdown.unattributedTokens` | `unattributedTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4175`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4175) |
| `messageBreakdown.toolCallsByType` | `toolCallsByType: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4176`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4176) |
| `messageBreakdown.toolCallsByType[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4177`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4177) |
| `messageBreakdown.toolCallsByType[].callTokens` | `callTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4178`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4178) |
| `messageBreakdown.toolCallsByType[].resultTokens` | `resultTokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4179`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4179) |
| `messageBreakdown.attachmentsByType` | `attachmentsByType: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4181`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4181) |
| `messageBreakdown.attachmentsByType[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4182`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4182) |
| `messageBreakdown.attachmentsByType[].tokens` | `tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4183`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4183) |
| `apiUsage` | `apiUsage: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4186`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4186) |
| `apiUsage<union:0>.input_tokens` | `input_tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4187`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4187) |
| `apiUsage<union:0>.output_tokens` | `output_tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4188`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4188) |
| `apiUsage<union:0>.cache_creation_input_tokens` | `cache_creation_input_tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4189`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4189) |
| `apiUsage<union:0>.cache_read_input_tokens` | `cache_read_input_tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4190`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4190) |

<a id="sdk-sdk-d-ts-sdkcontrolgetusageresponse-aa223d14"></a>

### `sdk.d.ts#SDKControlGetUsageResponse`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4400`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4400)。

```ts
type SDKControlGetUsageResponse = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `session` | `session: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4404`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4404) |
| `session.total_cost_usd` | `total_cost_usd: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4405`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4405) |
| `session.total_api_duration_ms` | `total_api_duration_ms: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4406`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4406) |
| `session.total_duration_ms` | `total_duration_ms: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4407`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4407) |
| `session.total_lines_added` | `total_lines_added: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4408`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4408) |
| `session.total_lines_removed` | `total_lines_removed: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4409`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4409) |
| `session.model_usage` | `model_usage: Record<string, coreTypes.ModelUsage>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4410`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4410) |
| `subscription_type` | `subscription_type: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4415`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4415) |
| `rate_limits_available` | `rate_limits_available: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4419`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4419) |
| `rate_limits` | `rate_limits: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4423`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4423) |
| `rate_limits<union:0>.five_hour` | `five_hour?: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4424`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4424) |
| `rate_limits<union:0>.five_hour<union:0>.utilization` | `utilization: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4428`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4428) |
| `rate_limits<union:0>.five_hour<union:0>.resets_at` | `resets_at: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4432`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4432) |
| `rate_limits<union:0>.seven_day` | `seven_day?: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4434`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4434) |
| `rate_limits<union:0>.seven_day<union:0>.utilization` | `utilization: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4438`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4438) |
| `rate_limits<union:0>.seven_day<union:0>.resets_at` | `resets_at: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4442`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4442) |
| `rate_limits<union:0>.seven_day_oauth_apps` | `seven_day_oauth_apps?: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4444`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4444) |
| `rate_limits<union:0>.seven_day_oauth_apps<union:0>.utilization` | `utilization: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4448`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4448) |
| `rate_limits<union:0>.seven_day_oauth_apps<union:0>.resets_at` | `resets_at: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4452`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4452) |
| `rate_limits<union:0>.seven_day_opus` | `seven_day_opus?: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4454`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4454) |
| `rate_limits<union:0>.seven_day_opus<union:0>.utilization` | `utilization: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4458`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4458) |
| `rate_limits<union:0>.seven_day_opus<union:0>.resets_at` | `resets_at: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4462`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4462) |
| `rate_limits<union:0>.seven_day_sonnet` | `seven_day_sonnet?: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4464`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4464) |
| `rate_limits<union:0>.seven_day_sonnet<union:0>.utilization` | `utilization: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4468`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4468) |
| `rate_limits<union:0>.seven_day_sonnet<union:0>.resets_at` | `resets_at: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4472`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4472) |
| `rate_limits<union:0>.model_scoped` | `model_scoped?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4477`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4477) |
| `rate_limits<union:0>.model_scoped[].display_name` | `display_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4481`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4481) |
| `rate_limits<union:0>.model_scoped[].utilization` | `utilization: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4482`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4482) |
| `rate_limits<union:0>.model_scoped[].resets_at` | `resets_at: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4483`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4483) |
| `rate_limits<union:0>.extra_usage` | `extra_usage?: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4485`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4485) |
| `rate_limits<union:0>.extra_usage<union:0>.is_enabled` | `is_enabled: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4486`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4486) |
| `rate_limits<union:0>.extra_usage<union:0>.monthly_limit` | `monthly_limit: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4487`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4487) |
| `rate_limits<union:0>.extra_usage<union:0>.used_credits` | `used_credits: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4488`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4488) |
| `rate_limits<union:0>.extra_usage<union:0>.utilization` | `utilization: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4489`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4489) |
| `rate_limits<union:0>.extra_usage<union:0>.currency` | `currency?: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4490`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4490) |
| `behaviors` | `behaviors: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4496`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4496) |
| `behaviors<union:0>.day` | `day: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4500`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4500) |
| `behaviors<union:0>.day.request_count` | `request_count: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4504`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4504) |
| `behaviors<union:0>.day.session_count` | `session_count: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4508`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4508) |
| `behaviors<union:0>.day.behaviors` | `behaviors: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4512`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4512) |
| `behaviors<union:0>.day.behaviors[].key` | `key: 'cache_miss' \| 'long_context' \| 'subagent_heavy' \| 'high_parallel' \| 'cron' \| 'max_effort' \| 'workflow' \| 'always_on_context' \| 'large_tool_results'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4513`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4513) |
| `behaviors<union:0>.day.behaviors[].pct` | `pct: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4517`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4517) |
| `behaviors<union:0>.day.behaviors[].count` | `count: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4521`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4521) |
| `behaviors<union:0>.day.recommendations` | `recommendations?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4526`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4526) |
| `behaviors<union:0>.day.recommendations[].key` | `key: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4530`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4530) |
| `behaviors<union:0>.day.recommendations[].pct` | `pct: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4534`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4534) |
| `behaviors<union:0>.day.recommendations[].title` | `title: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4538`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4538) |
| `behaviors<union:0>.day.recommendations[].detail` | `detail?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4542`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4542) |
| `behaviors<union:0>.day.fix` | `fix?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4547`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4547) |
| `behaviors<union:0>.day.fix.keys` | `keys: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4551`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4551) |
| `behaviors<union:0>.day.fix.messages` | `messages: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4555`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4555) |
| `behaviors<union:0>.day.agents` | `agents: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4557`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4557) |
| `behaviors<union:0>.day.agents[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4558`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4558) |
| `behaviors<union:0>.day.agents[].pct` | `pct: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4562`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4562) |
| `behaviors<union:0>.day.skills` | `skills: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4564`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4564) |
| `behaviors<union:0>.day.skills[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4565`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4565) |
| `behaviors<union:0>.day.skills[].pct` | `pct: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4569`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4569) |
| `behaviors<union:0>.day.plugins` | `plugins: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4571`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4571) |
| `behaviors<union:0>.day.plugins[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4572`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4572) |
| `behaviors<union:0>.day.plugins[].pct` | `pct: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4576`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4576) |
| `behaviors<union:0>.day.mcp_servers` | `mcp_servers: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4578`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4578) |
| `behaviors<union:0>.day.mcp_servers[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4579`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4579) |
| `behaviors<union:0>.day.mcp_servers[].pct` | `pct: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4583`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4583) |
| `behaviors<union:0>.week` | `week: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4589`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4589) |
| `behaviors<union:0>.week.request_count` | `request_count: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4593`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4593) |
| `behaviors<union:0>.week.session_count` | `session_count: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4597`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4597) |
| `behaviors<union:0>.week.behaviors` | `behaviors: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4601`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4601) |
| `behaviors<union:0>.week.behaviors[].key` | `key: 'cache_miss' \| 'long_context' \| 'subagent_heavy' \| 'high_parallel' \| 'cron' \| 'max_effort' \| 'workflow' \| 'always_on_context' \| 'large_tool_results'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4602`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4602) |
| `behaviors<union:0>.week.behaviors[].pct` | `pct: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4606`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4606) |
| `behaviors<union:0>.week.behaviors[].count` | `count: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4610`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4610) |
| `behaviors<union:0>.week.recommendations` | `recommendations?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4615`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4615) |
| `behaviors<union:0>.week.recommendations[].key` | `key: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4619`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4619) |
| `behaviors<union:0>.week.recommendations[].pct` | `pct: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4623`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4623) |
| `behaviors<union:0>.week.recommendations[].title` | `title: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4627`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4627) |
| `behaviors<union:0>.week.recommendations[].detail` | `detail?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4631`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4631) |
| `behaviors<union:0>.week.fix` | `fix?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4636`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4636) |
| `behaviors<union:0>.week.fix.keys` | `keys: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4640`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4640) |
| `behaviors<union:0>.week.fix.messages` | `messages: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4644`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4644) |
| `behaviors<union:0>.week.agents` | `agents: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4646`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4646) |
| `behaviors<union:0>.week.agents[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4647`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4647) |
| `behaviors<union:0>.week.agents[].pct` | `pct: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4651`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4651) |
| `behaviors<union:0>.week.skills` | `skills: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4653`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4653) |
| `behaviors<union:0>.week.skills[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4654`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4654) |
| `behaviors<union:0>.week.skills[].pct` | `pct: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4658`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4658) |
| `behaviors<union:0>.week.plugins` | `plugins: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4660`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4660) |
| `behaviors<union:0>.week.plugins[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4661`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4661) |
| `behaviors<union:0>.week.plugins[].pct` | `pct: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4665`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4665) |
| `behaviors<union:0>.week.mcp_servers` | `mcp_servers: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4667`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4667) |
| `behaviors<union:0>.week.mcp_servers[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4668`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4668) |
| `behaviors<union:0>.week.mcp_servers[].pct` | `pct: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4672`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4672) |

<a id="sdk-sdk-d-ts-sdkcontrolinitializeresponse-8d045e4b"></a>

### `sdk.d.ts#SDKControlInitializeResponse`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4774`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4774)。

```ts
type SDKControlInitializeResponse = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `commands` | `commands: coreTypes.SlashCommand[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4775`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4775) |
| `agents` | `agents: coreTypes.AgentInfo[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4776`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4776) |
| `output_style` | `output_style: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4777`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4777) |
| `available_output_styles` | `available_output_styles: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4778`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4778) |
| `models` | `models: coreTypes.ModelInfo[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4780`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4780) |
| `account` | `account: coreTypes.AccountInfo` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4785`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4785) |
| `hooks_applied` | `hooks_applied?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4793`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4793) |
| `plugins_applied` | `plugins_applied?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4798`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4798) |
| `sdk_mcp_manifests_parked` | `sdk_mcp_manifests_parked?: Record<string, 'parked' \| 'already_connected' \| 'protocol_version_mismatch' \| 'malformed' \| 'not_honoured'>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4804`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4804) |
| `claude_code_version` | `claude_code_version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4811`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4811) |
| `fast_mode_state` | `fast_mode_state?: coreTypes.FastModeState` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4812`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4812) |
| `fast_mode_disabled_reason` | `fast_mode_disabled_reason?: coreTypes.FastModeDisabledReason` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4813`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4813) |

<a id="sdk-sdk-d-ts-sdkcontrolinterruptresponse-adc51669"></a>

### `sdk.d.ts#SDKControlInterruptResponse`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4848`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4848)。

```ts
type SDKControlInterruptResponse = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `still_queued` | `still_queued: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4852`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4852) |
| `cancelled` | `cancelled?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4859`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4859) |

<a id="sdk-sdk-d-ts-sdkcontrollistpermissionrulesresponse-c2603c0b"></a>

### `sdk.d.ts#SDKControlListPermissionRulesResponse`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4879`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4879)。

```ts
type SDKControlListPermissionRulesResponse = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `state` | `state: SDKControlPermissionRulesState` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4883`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4883) |

<a id="sdk-sdk-d-ts-sdkcontrolmcpreadresourceresponse-3c0379f2"></a>

### `sdk.d.ts#SDKControlMcpReadResourceResponse`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4970`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4970)。

```ts
type SDKControlMcpReadResourceResponse = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `contents` | `contents: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4971`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4971) |
| `contents[].uri` | `uri: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4972`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4972) |
| `contents[].mimeType` | `mimeType?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4973`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4973) |
| `contents[].text` | `text?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4974`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4974) |
| `contents[].blob` | `blob?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4978`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4978) |
| `contents[]._meta` | `_meta?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4982`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4982) |

<a id="sdk-sdk-d-ts-sdkcontrolpermissionrulesstate-37ca78db"></a>

### `sdk.d.ts#SDKControlPermissionRulesState`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5089`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5089)。

```ts
type SDKControlPermissionRulesState = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `rules` | `rules: SDKPermissionRuleEntry[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5090`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5090) |
| `workspaceDirectories` | `workspaceDirectories: SDKPermissionWorkspaceDirectory[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5091`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5091) |
| `originalCwd` | `originalCwd: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5095`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5095) |
| `managedOnly` | `managedOnly: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5099`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5099) |
| `errors` | `errors?: coreTypes.SDKSettingsParseError[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5103`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5103) |

<a id="sdk-sdk-d-ts-sdkcontrolreadfileresponse-3290039b"></a>

### `sdk.d.ts#SDKControlReadFileResponse`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5123`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5123)。

```ts
type SDKControlReadFileResponse = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `contents` | `contents: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5124`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5124) |
| `absPath` | `absPath: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5125`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5125) |
| `truncated` | `truncated?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5126`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5126) |
| `encoding` | `encoding?: 'base64'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5130`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5130) |

<a id="sdk-sdk-d-ts-sdkcontrolreloadoutputstylesresponse-dad5fb4d"></a>

### `sdk.d.ts#SDKControlReloadOutputStylesResponse`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5155`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5155)。

```ts
type SDKControlReloadOutputStylesResponse = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `available_output_styles` | `available_output_styles: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5156`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5156) |

<a id="sdk-sdk-d-ts-sdkcontrolreloadpluginsresponse-bf5216ca"></a>

### `sdk.d.ts#SDKControlReloadPluginsResponse`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5177`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5177)。

```ts
type SDKControlReloadPluginsResponse = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `commands` | `commands: coreTypes.SlashCommand[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5178`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5178) |
| `agents` | `agents: coreTypes.AgentInfo[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5179`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5179) |
| `plugins` | `plugins: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5180`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5180) |
| `plugins[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5181`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5181) |
| `plugins[].path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5182`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5182) |
| `plugins[].source` | `source?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5183`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5183) |
| `plugins[].version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5187`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5187) |
| `mcpServers` | `mcpServers: coreTypes.McpServerStatus[]` | 本次 MCP 配置。 | [`sdk.d.ts:5189`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5189) |
| `error_count` | `error_count: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5190`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5190) |
| `held` | `held?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5194`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5194) |
| `cache_impact` | `cache_impact?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5198`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5198) |
| `cache_impact.mcp_servers_added` | `mcp_servers_added: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5199`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5199) |
| `cache_impact.mcp_servers_removed` | `mcp_servers_removed: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5200`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5200) |
| `cache_impact.lsp_tool_change` | `lsp_tool_change: 'adds' \| 'may-add' \| 'removes' \| 'may-remove' \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5201`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5201) |

<a id="sdk-sdk-d-ts-sdkcontrolreloadskillsresponse-102daecf"></a>

### `sdk.d.ts#SDKControlReloadSkillsResponse`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5215`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5215)。

```ts
type SDKControlReloadSkillsResponse = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `skills` | `skills: coreTypes.SlashCommand[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5216`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5216) |

<a id="sdk-sdk-d-ts-sdkcontrolrequest-f6284abd"></a>

### `sdk.d.ts#SDKControlRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5238`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5238)。

```ts
type SDKControlRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'control_request'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5239`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5239) |
| `request_id` | `request_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5243`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5243) |
| `request` | `request: SDKControlRequestInner` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5244`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5244) |

<a id="sdk-sdk-d-ts-sdkcontrolrequestprogressmessage-c03bf55f"></a>

### `sdk.d.ts#SDKControlRequestProgressMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5254`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5254)。

```ts
type SDKControlRequestProgressMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5255`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5255) |
| `subtype` | `subtype: 'control_request_progress'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5256`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5256) |
| `request_id` | `request_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5260`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5260) |
| `status` | `status: 'started' \| 'api_retry'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5261`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5261) |
| `attempt` | `attempt?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5262`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5262) |
| `max_retries` | `max_retries?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5263`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5263) |
| `retry_delay_ms` | `retry_delay_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5264`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5264) |
| `error_status` | `error_status?: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5265`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5265) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5266`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5266) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5267`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5267) |

<a id="sdk-sdk-d-ts-sdkcontrolresponse-3decc99a"></a>

### `sdk.d.ts#SDKControlResponse`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5289`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5289)。

```ts
type SDKControlResponse = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'control_response'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5290`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5290) |
| `response` | `response: ControlResponse \| ControlErrorResponse` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5291`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5291) |

<a id="sdk-sdk-d-ts-sdkconversationresetmessage-63b4dce9"></a>

### `sdk.d.ts#SDKConversationResetMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5381`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5381)。

```ts
type SDKConversationResetMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'conversation_reset'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5382`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5382) |
| `new_conversation_id` | `new_conversation_id: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5383`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5383) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5384`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5384) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5385`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5385) |
| `trigger` | `trigger?: 'clear' \| 'plan_mode_exit' \| 'fresh_session' \| 'onboarding'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5389`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5389) |
| `user_message_uuid` | `user_message_uuid?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5393`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5393) |
| `timestamp` | `timestamp?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5397`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5397) |

<a id="sdk-sdk-d-ts-sdkdeferredtooluse-b8dbafde"></a>

### `sdk.d.ts#SDKDeferredToolUse`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5400`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5400)。

```ts
type SDKDeferredToolUse = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5401`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5401) |
| `name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5402`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5402) |
| `input` | `input: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5403`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5403) |

<a id="sdk-sdk-d-ts-sdkelicitationcompletemessage-38c05aad"></a>

### `sdk.d.ts#SDKElicitationCompleteMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5409`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5409)。

```ts
type SDKElicitationCompleteMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5410`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5410) |
| `subtype` | `subtype: 'elicitation_complete'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5411`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5411) |
| `mcp_server_name` | `mcp_server_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5412`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5412) |
| `elicitation_id` | `elicitation_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5413`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5413) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5414`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5414) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5415`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5415) |

<a id="sdk-sdk-d-ts-sdkfilespersistedevent-3da13a3a"></a>

### `sdk.d.ts#SDKFilesPersistedEvent`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5418`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5418)。

```ts
type SDKFilesPersistedEvent = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5419`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5419) |
| `subtype` | `subtype: 'files_persisted'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5420`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5420) |
| `files` | `files: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5421`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5421) |
| `files[].filename` | `filename: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5422`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5422) |
| `files[].file_id` | `file_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5423`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5423) |
| `failed` | `failed: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5425`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5425) |
| `failed[].filename` | `filename: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5426`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5426) |
| `failed[].error` | `error: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5427`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5427) |
| `processed_at` | `processed_at: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5429`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5429) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5430`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5430) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5431`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5431) |

<a id="sdk-sdk-d-ts-sdkhookprogressmessage-6e8bfcdd"></a>

### `sdk.d.ts#SDKHookProgressMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5458`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5458)。

```ts
type SDKHookProgressMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5459`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5459) |
| `subtype` | `subtype: 'hook_progress'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5460`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5460) |
| `hook_id` | `hook_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5461`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5461) |
| `hook_name` | `hook_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5462`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5462) |
| `hook_event` | `hook_event: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5463`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5463) |
| `stdout` | `stdout: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5464`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5464) |
| `stderr` | `stderr: string` | 接收 CLI 诊断，可能包含私密内容。 | [`sdk.d.ts:5465`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5465) |
| `output` | `output: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5466`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5466) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5467`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5467) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5468`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5468) |

<a id="sdk-sdk-d-ts-sdkhookresponsemessage-0f0ea465"></a>

### `sdk.d.ts#SDKHookResponseMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5471`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5471)。

```ts
type SDKHookResponseMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5472`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5472) |
| `subtype` | `subtype: 'hook_response'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5473`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5473) |
| `hook_id` | `hook_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5474`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5474) |
| `hook_name` | `hook_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5475`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5475) |
| `hook_event` | `hook_event: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5476`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5476) |
| `output` | `output: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5477`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5477) |
| `stdout` | `stdout: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5478`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5478) |
| `stderr` | `stderr: string` | 接收 CLI 诊断，可能包含私密内容。 | [`sdk.d.ts:5479`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5479) |
| `exit_code` | `exit_code?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5480`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5480) |
| `outcome` | `outcome: 'success' \| 'error' \| 'cancelled'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5481`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5481) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5482`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5482) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5483`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5483) |

<a id="sdk-sdk-d-ts-sdkhookstartedmessage-6dbbcb90"></a>

### `sdk.d.ts#SDKHookStartedMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5486`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5486)。

```ts
type SDKHookStartedMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5487`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5487) |
| `subtype` | `subtype: 'hook_started'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5488`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5488) |
| `hook_id` | `hook_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5489`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5489) |
| `hook_name` | `hook_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5490`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5490) |
| `hook_event` | `hook_event: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5491`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5491) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5492`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5492) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5493`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5493) |

<a id="sdk-sdk-d-ts-sdkinformationalmessage-60abf41a"></a>

### `sdk.d.ts#SDKInformationalMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5499`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5499)。

```ts
type SDKInformationalMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5500`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5500) |
| `subtype` | `subtype: 'informational'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5501`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5501) |
| `content` | `content: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5502`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5502) |
| `level` | `level: 'info' \| 'notice' \| 'suggestion' \| 'warning'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5506`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5506) |
| `tool_use_id` | `tool_use_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5510`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5510) |
| `prevent_continuation` | `prevent_continuation?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5514`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5514) |
| `tag` | `tag?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5518`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5518) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5520`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5520) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5521`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5521) |

<a id="sdk-sdk-d-ts-sdklocalcommandoutputmessage-4ae7c94d"></a>

### `sdk.d.ts#SDKLocalCommandOutputMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5534`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5534)。

```ts
type SDKLocalCommandOutputMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5535`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5535) |
| `subtype` | `subtype: 'local_command_output'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5536`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5536) |
| `content` | `content: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5537`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5537) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5538`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5538) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5539`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5539) |

<a id="sdk-sdk-d-ts-sdkmcpresourcelink-97ddb9d5"></a>

### `sdk.d.ts#SDKMcpResourceLink`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5542`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5542)。

```ts
type SDKMcpResourceLink = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `uri` | `uri: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5543`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5543) |
| `name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5544`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5544) |
| `title` | `title?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5545`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5545) |
| `description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5546`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5546) |
| `mimeType` | `mimeType?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5547`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5547) |
| `size` | `size?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5548`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5548) |
| `annotations` | `annotations?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5549`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5549) |

<a id="sdk-sdk-d-ts-sdkmcptooldefinition-20066522"></a>

### `sdk.d.ts#SdkMcpToolDefinition`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5557`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5557)。

```ts
type SdkMcpToolDefinition = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5558`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5558) |
| `description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5559`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5559) |
| `inputSchema` | `inputSchema: Schema` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5560`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5560) |
| `annotations` | `annotations?: ToolAnnotations` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5561`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5561) |
| `_meta` | `_meta?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5562`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5562) |
| `handler` | `handler: (args: InferShape<Schema>, extra: unknown) => Promise<CallToolResult>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5563`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5563) |

<a id="sdk-sdk-d-ts-sdkmemoryrecallmessage-ca1dffca"></a>

### `sdk.d.ts#SDKMemoryRecallMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5569`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5569)。

```ts
type SDKMemoryRecallMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5570`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5570) |
| `subtype` | `subtype: 'memory_recall'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5571`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5571) |
| `mode` | `mode: 'select' \| 'synthesize'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5575`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5575) |
| `memories` | `memories: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5576`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5576) |
| `memories[].path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5580`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5580) |
| `memories[].scope` | `scope: 'personal' \| 'team' \| 'organization'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5581`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5581) |
| `memories[].content` | `content?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5585`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5585) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5587`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5587) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5588`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5588) |

<a id="sdk-sdk-d-ts-sdkmessage-3015da62"></a>

### `sdk.d.ts#SDKMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5594`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5594)。

```ts
type SDKMessage = SDKAssistantMessage | SDKUserMessage | SDKUserMessageReplay | SDKResultMessage | SDKSystemMessage | SDKPartialAssistantMessage | SDKCompactBoundaryMessage | SDKStatusMessage | SDKAPIRetryMessage | SDKControlRequestProgressMessage | SDKModelRefusalFallbackMessage | SDKModelRefusalNoFallbackMessage | SDKLocalCommandOutputMessage | SDKHookStartedMessage | SDKHookProgressMessage | SDKHookResponseMessage | SDKPluginInstallMessage | SDKToolProgressMessage | SDKAuthStatusMessage | SDKTaskNotificationMessage | SDKTaskStartedMessage | SDKTaskUpdatedMessage | SDKTaskProgressMessage | SDKBackgroundTasksChangedMessage | SDKThinkingTokensMessage | SDKSessionStateChangedMessage | SDKWorkerShuttingDownMessage | SDKCommandsChangedMessage | SDKNotificationMessage | SDKFilesPersistedEvent | SDKToolUseSummaryMessage | SDKMemoryRecallMessage | SDKRateLimitEvent | SDKElicitationCompleteMessage | SDKPermissionDeniedMessage | SDKPromptSuggestionMessage | SDKMirrorErrorMessage | SDKInformationalMessage | SDKConversationResetMessage
```

联合分支：`SDKAssistantMessage`、`SDKUserMessage`、`SDKUserMessageReplay`、`SDKResultMessage`、`SDKSystemMessage`、`SDKPartialAssistantMessage`、`SDKCompactBoundaryMessage`、`SDKStatusMessage`、`SDKAPIRetryMessage`、`SDKControlRequestProgressMessage`、`SDKModelRefusalFallbackMessage`、`SDKModelRefusalNoFallbackMessage`、`SDKLocalCommandOutputMessage`、`SDKHookStartedMessage`、`SDKHookProgressMessage`、`SDKHookResponseMessage`、`SDKPluginInstallMessage`、`SDKToolProgressMessage`、`SDKAuthStatusMessage`、`SDKTaskNotificationMessage`、`SDKTaskStartedMessage`、`SDKTaskUpdatedMessage`、`SDKTaskProgressMessage`、`SDKBackgroundTasksChangedMessage`、`SDKThinkingTokensMessage`、`SDKSessionStateChangedMessage`、`SDKWorkerShuttingDownMessage`、`SDKCommandsChangedMessage`、`SDKNotificationMessage`、`SDKFilesPersistedEvent`、`SDKToolUseSummaryMessage`、`SDKMemoryRecallMessage`、`SDKRateLimitEvent`、`SDKElicitationCompleteMessage`、`SDKPermissionDeniedMessage`、`SDKPromptSuggestionMessage`、`SDKMirrorErrorMessage`、`SDKInformationalMessage`、`SDKConversationResetMessage`。

<a id="sdk-sdk-d-ts-sdkmessageorigin-fdf812b8"></a>

### `sdk.d.ts#SDKMessageOrigin`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5599`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5599)。

```ts
type SDKMessageOrigin = {…} | {…} | {…} | {…} | {…} | {…} | {…} | {…} | {…}
```

联合分支：`{…}`、`{…}`、`{…}`、`{…}`、`{…}`、`{…}`、`{…}`、`{…}`、`{…}`。

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<union:0>.kind` | `kind: 'human'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5600`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5600) |
| `<union:1>.kind` | `kind: 'channel'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5602`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5602) |
| `<union:1>.server` | `server: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5603`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5603) |
| `<union:2>.kind` | `kind: 'peer'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5605`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5605) |
| `<union:2>.from` | `from: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5606`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5606) |
| `<union:2>.fromMode` | `fromMode?: 'bypass' \| 'prompting'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5610`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5610) |
| `<union:2>.name` | `name?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5614`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5614) |
| `<union:2>.fromSession` | `fromSession?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5618`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5618) |
| `<union:2>.senderTaskId` | `senderTaskId?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5623`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5623) |
| `<union:2>.body` | `body?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5627`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5627) |
| `<union:2>.verifiedPeerPid` | `verifiedPeerPid?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5631`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5631) |
| `<union:3>.kind` | `kind: 'task-notification'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5638`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5638) |
| `<union:3>.subkind` | `subkind?: 'scheduled-trigger' \| 'peer-send-message' \| 'projects-relay' \| 'session-inbox'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5642`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5642) |
| `<union:3>.fireReason` | `fireReason?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5646`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5646) |
| `<union:3>.runId` | `runId?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5651`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5651) |
| `<union:4>.kind` | `kind: 'coordinator'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5654`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5654) |
| `<union:5>.kind` | `kind: 'unclassified'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5656`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5656) |
| `<union:6>.kind` | `kind: 'observer'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5658`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5658) |
| `<union:6>.from` | `from: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5659`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5659) |
| `<union:6>.senderTaskId` | `senderTaskId: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5660`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5660) |
| `<union:7>.kind` | `kind: 'auto-continuation'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5662`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5662) |
| `<union:8>.kind` | `kind: 'observer-activity'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5664`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5664) |

<a id="sdk-sdk-d-ts-sdkmirrorerrormessage-2ba53083"></a>

### `sdk.d.ts#SDKMirrorErrorMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5670`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5670)。

```ts
type SDKMirrorErrorMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5671`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5671) |
| `subtype` | `subtype: 'mirror_error'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5672`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5672) |
| `error` | `error: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5673`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5673) |
| `key` | `key: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5674`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5674) |
| `key.projectKey` | `projectKey: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5675`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5675) |
| `key.sessionId` | `sessionId: string` | 指定 UUID；计划值不是已创建成功的证据。 | [`sdk.d.ts:5676`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5676) |
| `key.subpath` | `subpath?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5677`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5677) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5679`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5679) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5680`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5680) |

<a id="sdk-sdk-d-ts-sdkmodelrefusalfallbackmessage-79341d43"></a>

### `sdk.d.ts#SDKModelRefusalFallbackMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5686`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5686)。

```ts
type SDKModelRefusalFallbackMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5687`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5687) |
| `subtype` | `subtype: 'model_refusal_fallback'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5688`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5688) |
| `trigger` | `trigger: 'refusal'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5689`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5689) |
| `direction` | `direction: 'retry' \| 'revert' \| 'sticky'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5690`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5690) |
| `scope` | `scope?: 'session' \| 'local'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5694`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5694) |
| `original_model` | `original_model: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5695`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5695) |
| `fallback_model` | `fallback_model: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5696`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5696) |
| `request_id` | `request_id: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5697`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5697) |
| `api_refusal_category` | `api_refusal_category?: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5701`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5701) |
| `api_refusal_explanation` | `api_refusal_explanation?: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5706`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5706) |
| `retracted_message_uuids` | `retracted_message_uuids?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5710`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5710) |
| `refused_user_message_uuid` | `refused_user_message_uuid?: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5714`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5714) |
| `content` | `content: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5715`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5715) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5716`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5716) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5717`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5717) |

<a id="sdk-sdk-d-ts-sdkmodelrefusalnofallbackmessage-d2ad9a89"></a>

### `sdk.d.ts#SDKModelRefusalNoFallbackMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5723`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5723)。

```ts
type SDKModelRefusalNoFallbackMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5724`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5724) |
| `subtype` | `subtype: 'model_refusal_no_fallback'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5725`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5725) |
| `original_model` | `original_model: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5726`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5726) |
| `request_id` | `request_id: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5727`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5727) |
| `api_refusal_category` | `api_refusal_category?: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5728`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5728) |
| `api_refusal_explanation` | `api_refusal_explanation?: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5729`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5729) |
| `refused_user_message_uuid` | `refused_user_message_uuid?: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5730`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5730) |
| `content` | `content: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5731`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5731) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5732`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5732) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5733`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5733) |

<a id="sdk-sdk-d-ts-sdknotificationmessage-b600fc71"></a>

### `sdk.d.ts#SDKNotificationMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5739`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5739)。

```ts
type SDKNotificationMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5740`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5740) |
| `subtype` | `subtype: 'notification'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5741`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5741) |
| `key` | `key: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5742`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5742) |
| `text` | `text: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5743`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5743) |
| `priority` | `priority: 'low' \| 'medium' \| 'high' \| 'immediate'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5744`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5744) |
| `color` | `color?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5745`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5745) |
| `timeout_ms` | `timeout_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5746`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5746) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5747`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5747) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5748`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5748) |

<a id="sdk-sdk-d-ts-sdkpartialassistantmessage-08766cac"></a>

### `sdk.d.ts#SDKPartialAssistantMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5754`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5754)。

```ts
type SDKPartialAssistantMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'stream_event'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5755`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5755) |
| `event` | `event: BetaRawMessageStreamEvent` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5759`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5759) |
| `parent_tool_use_id` | `parent_tool_use_id: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5760`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5760) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5761`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5761) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5762`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5762) |
| `ttft_ms` | `ttft_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5763`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5763) |
| `user_message_uuid` | `user_message_uuid?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5771`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5771) |
| `user_message_uuids` | `user_message_uuids?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5775`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5775) |
| `resume_reason` | `resume_reason?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5779`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5779) |

<a id="sdk-sdk-d-ts-sdkpermissiondenial-8b22be70"></a>

### `sdk.d.ts#SDKPermissionDenial`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5782`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5782)。

```ts
type SDKPermissionDenial = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `tool_name` | `tool_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5783`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5783) |
| `tool_use_id` | `tool_use_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5784`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5784) |
| `tool_input` | `tool_input: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5785`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5785) |

<a id="sdk-sdk-d-ts-sdkpermissiondeniedmessage-2bb21b2d"></a>

### `sdk.d.ts#SDKPermissionDeniedMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5791`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5791)。

```ts
type SDKPermissionDeniedMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5792`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5792) |
| `subtype` | `subtype: 'permission_denied'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5793`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5793) |
| `tool_name` | `tool_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5794`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5794) |
| `tool_use_id` | `tool_use_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5795`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5795) |
| `agent_id` | `agent_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5799`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5799) |
| `decision_reason_type` | `decision_reason_type?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5803`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5803) |
| `decision_reason` | `decision_reason?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5808`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5808) |
| `message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5812`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5812) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5813`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5813) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5814`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5814) |

<a id="sdk-sdk-d-ts-sdkpermissionruledescription-9d632069"></a>

### `sdk.d.ts#SDKPermissionRuleDescription`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5820`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5820)。

```ts
type SDKPermissionRuleDescription = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `prefix` | `prefix: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5821`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5821) |
| `emphasis` | `emphasis?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5822`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5822) |
| `suffix` | `suffix?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5823`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5823) |

<a id="sdk-sdk-d-ts-sdkpermissionruleentry-23440002"></a>

### `sdk.d.ts#SDKPermissionRuleEntry`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5829`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5829)。

```ts
type SDKPermissionRuleEntry = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `behavior` | `behavior: 'allow' \| 'deny' \| 'ask'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5830`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5830) |
| `source` | `source: 'userSettings' \| 'projectSettings' \| 'localSettings' \| 'flagSettings' \| 'policySettings' \| 'cliArg' \| 'command' \| 'session' \| 'mcpMount' \| 'toolsNarrowing' \| 'mcpServerPolicy' \| 'hostCredential'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5834`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5834) |
| `rule` | `rule: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5838`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5838) |
| `description` | `description?: SDKPermissionRuleDescription` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5842`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5842) |
| `editability` | `editability: 'persistent' \| 'session' \| 'readonly'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5846`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5846) |
| `notInEffect` | `notInEffect?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5850`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5850) |

<a id="sdk-sdk-d-ts-sdkpermissionworkspacedirectory-23dde2bf"></a>

### `sdk.d.ts#SDKPermissionWorkspaceDirectory`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5856`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5856)。

```ts
type SDKPermissionWorkspaceDirectory = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5857`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5857) |
| `source` | `source: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5861`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5861) |

<a id="sdk-sdk-d-ts-sdkpluginconfig-2d519290"></a>

### `sdk.d.ts#SdkPluginConfig`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5867`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5867)。

```ts
type SdkPluginConfig = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'local'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5871`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5871) |
| `path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5875`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5875) |
| `skipMcpDiscovery` | `skipMcpDiscovery?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5879`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5879) |

<a id="sdk-sdk-d-ts-sdkplugininstallmessage-050ff509"></a>

### `sdk.d.ts#SDKPluginInstallMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5885`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5885)。

```ts
type SDKPluginInstallMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5886`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5886) |
| `subtype` | `subtype: 'plugin_install'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5887`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5887) |
| `status` | `status: 'started' \| 'installed' \| 'failed' \| 'completed'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5888`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5888) |
| `name` | `name?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5889`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5889) |
| `error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5890`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5890) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5891`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5891) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5892`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5892) |

<a id="sdk-sdk-d-ts-sdkpromptsuggestionmessage-96cc5c7d"></a>

### `sdk.d.ts#SDKPromptSuggestionMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5898`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5898)。

```ts
type SDKPromptSuggestionMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'prompt_suggestion'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5899`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5899) |
| `suggestion` | `suggestion: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5900`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5900) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5901`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5901) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5902`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5902) |

<a id="sdk-sdk-d-ts-sdkratelimitevent-ec373980"></a>

### `sdk.d.ts#SDKRateLimitEvent`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5908`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5908)。

```ts
type SDKRateLimitEvent = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'rate_limit_event'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5909`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5909) |
| `rate_limit_info` | `rate_limit_info: SDKRateLimitInfo` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5913`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5913) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5914`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5914) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5915`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5915) |

<a id="sdk-sdk-d-ts-sdkratelimitinfo-f5483a54"></a>

### `sdk.d.ts#SDKRateLimitInfo`

用量／限制信息。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5921`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5921)。

```ts
type SDKRateLimitInfo = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `status` | `status: 'allowed' \| 'allowed_warning' \| 'rejected'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5922`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5922) |
| `resetsAt` | `resetsAt?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5923`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5923) |
| `rateLimitType` | `rateLimitType?: 'five_hour' \| 'seven_day' \| 'seven_day_opus' \| 'seven_day_sonnet' \| 'seven_day_overage_included' \| 'overage'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5924`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5924) |
| `utilization` | `utilization?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5925`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5925) |
| `overageStatus` | `overageStatus?: 'allowed' \| 'allowed_warning' \| 'rejected'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5927`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5927) |
| `overageResetsAt` | `overageResetsAt?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5928`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5928) |
| `overageDisabledReason` | `overageDisabledReason?: 'overage_not_provisioned' \| 'org_level_disabled' \| 'org_level_disabled_until' \| 'out_of_credits' \| 'seat_tier_level_disabled' \| 'member_level_disabled' \| 'seat_tier_zero_credit_limit' \| 'group_zero_credit_limit' \| 'member_zero_credit_limit' \| 'org_service_level_disabled' \| 'no_limits_configured' \| 'fetch_error' \| 'unknown'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5929`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5929) |
| `isUsingOverage` | `isUsingOverage?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5930`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5930) |
| `overageInUse` | `overageInUse?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5931`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5931) |
| `overageEnabled` | `overageEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5932`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5932) |
| `surpassedThreshold` | `surpassedThreshold?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5933`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5933) |
| `limitScope` | `limitScope?: 'service' \| 'channel' \| 'group_pool'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5940`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5940) |
| `errorCode` | `errorCode?: 'credits_required'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5941`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5941) |
| `canUserPurchaseCredits` | `canUserPurchaseCredits?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5942`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5942) |
| `hasChargeableSavedPaymentMethod` | `hasChargeableSavedPaymentMethod?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5943`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5943) |

<a id="sdk-sdk-d-ts-sdkresulterror-36e15985"></a>

### `sdk.d.ts#SDKResultError`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5948`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5948)。

```ts
type SDKResultError = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'result'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5949`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5949) |
| `subtype` | `subtype: 'error_during_execution' \| 'error_max_turns' \| 'error_max_budget_usd' \| 'error_max_structured_output_retries'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5950`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5950) |
| `duration_ms` | `duration_ms: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5951`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5951) |
| `duration_api_ms` | `duration_api_ms: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5952`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5952) |
| `is_error` | `is_error: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5953`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5953) |
| `num_turns` | `num_turns: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5954`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5954) |
| `stop_reason` | `stop_reason: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5955`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5955) |
| `total_cost_usd` | `total_cost_usd: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5959`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5959) |
| `usage` | `usage: NonNullableUsage` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5963`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5963) |
| `modelUsage` | `modelUsage: Record<string, ModelUsage>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5967`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5967) |
| `permission_denials` | `permission_denials: SDKPermissionDenial[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5971`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5971) |
| `queued_turn_count` | `queued_turn_count?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5975`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5975) |
| `errors` | `errors: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5976`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5976) |
| `startup_failure_reason` | `startup_failure_reason?: SDKStartupFailureReason` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5981`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5981) |
| `user_message_uuid` | `user_message_uuid?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5985`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5985) |
| `user_message_uuids` | `user_message_uuids?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5989`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5989) |
| `resume_reason` | `resume_reason?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5993`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5993) |
| `terminal_reason` | `terminal_reason?: TerminalReason` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5997`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5997) |
| `result_index` | `result_index?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6002`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6002) |
| `fast_mode_state` | `fast_mode_state?: FastModeState` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6003`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6003) |
| `fast_mode_disabled_reason` | `fast_mode_disabled_reason?: FastModeDisabledReason` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6004`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6004) |
| `origin` | `origin?: SDKMessageOrigin` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6005`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6005) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6006`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6006) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6007`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6007) |

<a id="sdk-sdk-d-ts-sdkresultmessage-b99c679e"></a>

### `sdk.d.ts#SDKResultMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6013`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6013)。

```ts
type SDKResultMessage = SDKResultSuccess | SDKResultError
```

联合分支：`SDKResultSuccess`、`SDKResultError`。

<a id="sdk-sdk-d-ts-sdkresultsuccess-ff93f7c3"></a>

### `sdk.d.ts#SDKResultSuccess`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6015`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6015)。

```ts
type SDKResultSuccess = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'result'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6016`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6016) |
| `subtype` | `subtype: 'success'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6017`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6017) |
| `duration_ms` | `duration_ms: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6018`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6018) |
| `duration_api_ms` | `duration_api_ms: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6019`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6019) |
| `ttft_ms` | `ttft_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6020`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6020) |
| `ttft_stream_ms` | `ttft_stream_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6021`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6021) |
| `time_to_request_ms` | `time_to_request_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6022`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6022) |
| `user_message_uuid` | `user_message_uuid?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6049`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6049) |
| `user_message_uuids` | `user_message_uuids?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6050`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6050) |
| `resume_reason` | `resume_reason?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6051`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6051) |
| `local_command` | `local_command?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6052`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6052) |
| `request_sent_wall_ms` | `request_sent_wall_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6053`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6053) |
| `first_content_frame_ms` | `first_content_frame_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6056`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6056) |
| `first_stream_post_ms` | `first_stream_post_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6057`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6057) |
| `first_stream_post_ack_ms` | `first_stream_post_ack_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6058`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6058) |
| `first_stream_post_queue_wait_ms` | `first_stream_post_queue_wait_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6059`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6059) |
| `first_stream_post_queued_behind` | `first_stream_post_queued_behind?: 'durable_post' \| 'ephemeral_post' \| 'retry_backoff' \| 'hold' \| 'none'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6060`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6060) |
| `first_stream_post_wall_ms` | `first_stream_post_wall_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6061`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6061) |
| `first_text_post_ms` | `first_text_post_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6068`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6068) |
| `first_text_post_queue_wait_ms` | `first_text_post_queue_wait_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6069`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6069) |
| `first_text_post_queued_behind` | `first_text_post_queued_behind?: 'durable_post' \| 'ephemeral_post' \| 'retry_backoff' \| 'hold' \| 'none'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6070`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6070) |
| `first_text_post_wall_ms` | `first_text_post_wall_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6071`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6071) |
| `time_to_request_from_spawn_ms` | `time_to_request_from_spawn_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6072`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6072) |
| `warm_spare_claimed` | `warm_spare_claimed?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6073`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6073) |
| `time_origin_ms` | `time_origin_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6075`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6075) |
| `is_error` | `is_error: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6079`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6079) |
| `api_error_status` | `api_error_status?: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6080`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6080) |
| `num_turns` | `num_turns: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6084`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6084) |
| `result` | `result: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6085`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6085) |
| `stop_reason` | `stop_reason: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6086`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6086) |
| `total_cost_usd` | `total_cost_usd: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6090`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6090) |
| `usage` | `usage: NonNullableUsage` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6094`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6094) |
| `modelUsage` | `modelUsage: Record<string, ModelUsage>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6098`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6098) |
| `permission_denials` | `permission_denials: SDKPermissionDenial[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6102`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6102) |
| `queued_turn_count` | `queued_turn_count?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6106`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6106) |
| `structured_output` | `structured_output?: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6107`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6107) |
| `deferred_tool_use` | `deferred_tool_use?: SDKDeferredToolUse` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6108`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6108) |
| `terminal_reason` | `terminal_reason?: TerminalReason` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6109`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6109) |
| `result_index` | `result_index?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6114`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6114) |
| `fast_mode_state` | `fast_mode_state?: FastModeState` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6115`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6115) |
| `fast_mode_disabled_reason` | `fast_mode_disabled_reason?: FastModeDisabledReason` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6116`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6116) |
| `origin` | `origin?: SDKMessageOrigin` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6117`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6117) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6118`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6118) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6119`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6119) |

<a id="sdk-sdk-d-ts-sdksessioninfo-d6734da3"></a>

### `sdk.d.ts#SDKSessionInfo`

会话读取、分支或恢复。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6125`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6125)。

```ts
type SDKSessionInfo = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `sessionId` | `sessionId: string` | 指定 UUID；计划值不是已创建成功的证据。 | [`sdk.d.ts:6129`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6129) |
| `summary` | `summary: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6133`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6133) |
| `lastModified` | `lastModified: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6137`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6137) |
| `fileSize` | `fileSize?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6141`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6141) |
| `customTitle` | `customTitle?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6145`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6145) |
| `firstPrompt` | `firstPrompt?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6149`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6149) |
| `gitBranch` | `gitBranch?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6153`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6153) |
| `cwd` | `cwd?: string` | 运行目录，影响项目配置和历史定位。 | [`sdk.d.ts:6157`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6157) |
| `tag` | `tag?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6161`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6161) |
| `createdAt` | `createdAt?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6165`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6165) |

<a id="sdk-sdk-d-ts-sdksessionstatechangedmessage-e1654577"></a>

### `sdk.d.ts#SDKSessionStateChangedMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6171`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6171)。

```ts
type SDKSessionStateChangedMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6172`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6172) |
| `subtype` | `subtype: 'session_state_changed'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6173`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6173) |
| `state` | `state: 'idle' \| 'running' \| 'requires_action'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6174`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6174) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6175`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6175) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6176`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6176) |

<a id="sdk-sdk-d-ts-sdksettingsparseerror-fe827861"></a>

### `sdk.d.ts#SDKSettingsParseError`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6182`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6182)。

```ts
type SDKSettingsParseError = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `file` | `file?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6186`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6186) |
| `path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6190`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6190) |
| `message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6194`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6194) |

<a id="sdk-sdk-d-ts-sdkstartupfailurereason-1f2495b7"></a>

### `sdk.d.ts#SDKStartupFailureReason`

运行器／初始化选项。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6200`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6200)。

```ts
type SDKStartupFailureReason = 'org_pin_api_key_conflict' | 'provider_not_allowed' | 'org_verify_failed' | 'org_pin_mismatch' | 'managed_settings_invalid' | 'remote_settings_required_unavailable' | 'gateway_signin_required' | 'gateway_access_denied' | 'proxy_invalid' | 'temp_dir_unusable' | 'cwd_unavailable' | 'shell_tool_missing' | 'session_held_by_background' | 'worktree_resume_refused' | 'worktree_unverified' | 'cli_version_too_old' | 'bypass_root' | 'org_config_required_unavailable' | 'org_config_refused'
```

联合分支：`'org_pin_api_key_conflict'`、`'provider_not_allowed'`、`'org_verify_failed'`、`'org_pin_mismatch'`、`'managed_settings_invalid'`、`'remote_settings_required_unavailable'`、`'gateway_signin_required'`、`'gateway_access_denied'`、`'proxy_invalid'`、`'temp_dir_unusable'`、`'cwd_unavailable'`、`'shell_tool_missing'`、`'session_held_by_background'`、`'worktree_resume_refused'`、`'worktree_unverified'`、`'cli_version_too_old'`、`'bypass_root'`、`'org_config_required_unavailable'`、`'org_config_refused'`。

<a id="sdk-sdk-d-ts-sdkstatus-6494bd34"></a>

### `sdk.d.ts#SDKStatus`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6202`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6202)。

```ts
type SDKStatus = 'compacting' | 'requesting' | null
```

联合分支：`'compacting'`、`'requesting'`、`null`。

<a id="sdk-sdk-d-ts-sdkstatusmessage-626f7de2"></a>

### `sdk.d.ts#SDKStatusMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6204`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6204)。

```ts
type SDKStatusMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6205`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6205) |
| `subtype` | `subtype: 'status'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6206`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6206) |
| `status` | `status: SDKStatus` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6207`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6207) |
| `permissionMode` | `permissionMode?: PermissionMode` | 初始原生权限模式。 | [`sdk.d.ts:6208`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6208) |
| `compact_result` | `compact_result?: 'success' \| 'failed'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6209`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6209) |
| `compact_error` | `compact_error?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6210`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6210) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6214`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6214) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6215`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6215) |

<a id="sdk-sdk-d-ts-sdksystemmessage-eac9518d"></a>

### `sdk.d.ts#SDKSystemMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6221`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6221)。

```ts
type SDKSystemMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6222`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6222) |
| `subtype` | `subtype: 'init'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6223`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6223) |
| `agents` | `agents?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6224`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6224) |
| `apiKeySource` | `apiKeySource: ApiKeySource` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6228`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6228) |
| `betas` | `betas?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6230`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6230) |
| `claude_code_version` | `claude_code_version: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6231`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6231) |
| `cwd` | `cwd: string` | 运行目录，影响项目配置和历史定位。 | [`sdk.d.ts:6232`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6232) |
| `tools` | `tools: string[]` | 本次工具集合。 | [`sdk.d.ts:6233`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6233) |
| `mcp_servers` | `mcp_servers: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6234`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6234) |
| `mcp_servers[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6235`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6235) |
| `mcp_servers[].status` | `status: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6236`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6236) |
| `mcp_servers[].source` | `source?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6240`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6240) |
| `model` | `model: string` | 模型名或别名。 | [`sdk.d.ts:6242`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6242) |
| `permissionMode` | `permissionMode: PermissionMode` | 初始原生权限模式。 | [`sdk.d.ts:6246`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6246) |
| `slash_commands` | `slash_commands: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6247`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6247) |
| `terminal_slash_commands` | `terminal_slash_commands?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6251`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6251) |
| `output_style` | `output_style: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6252`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6252) |
| `skills` | `skills: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6253`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6253) |
| `plugins` | `plugins: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6254`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6254) |
| `plugins[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6255`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6255) |
| `plugins[].path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6256`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6256) |
| `plugins[].version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6261`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6261) |
| `plugin_errors` | `plugin_errors?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6266`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6266) |
| `plugin_errors[].plugin` | `plugin: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6267`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6267) |
| `plugin_errors[].type` | `type: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6268`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6268) |
| `plugin_errors[].message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6269`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6269) |
| `plugin_errors[].path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6273`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6273) |
| `fast_mode_state` | `fast_mode_state?: FastModeState` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6277`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6277) |
| `fast_mode_disabled_reason` | `fast_mode_disabled_reason?: FastModeDisabledReason` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6278`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6278) |
| `effort` | `effort?: 'low' \| 'medium' \| 'high' \| 'xhigh' \| 'max' \| null` | 思考强度。 | [`sdk.d.ts:6283`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6283) |
| `view_mode` | `view_mode?: 'focus' \| 'default'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6288`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6288) |
| `capabilities` | `capabilities?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6292`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6292) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6304`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6304) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6305`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6305) |

<a id="sdk-sdk-d-ts-sdktasknotificationmessage-6906fb85"></a>

### `sdk.d.ts#SDKTaskNotificationMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6308`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6308)。

```ts
type SDKTaskNotificationMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6309`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6309) |
| `subtype` | `subtype: 'task_notification'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6310`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6310) |
| `task_id` | `task_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6311`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6311) |
| `run_id` | `run_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6315`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6315) |
| `tool_use_id` | `tool_use_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6316`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6316) |
| `status` | `status: 'completed' \| 'failed' \| 'stopped'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6317`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6317) |
| `reason` | `reason?: 'worker_restart'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6321`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6321) |
| `output_file` | `output_file: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6322`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6322) |
| `summary` | `summary: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6323`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6323) |
| `usage` | `usage?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6324`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6324) |
| `usage.total_tokens` | `total_tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6325`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6325) |
| `usage.tool_uses` | `tool_uses: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6326`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6326) |
| `usage.duration_ms` | `duration_ms: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6327`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6327) |
| `resource_links` | `resource_links?: SDKMcpResourceLink[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6332`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6332) |
| `skip_transcript` | `skip_transcript?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6335`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6335) |
| `ambient` | `ambient?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6339`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6339) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6340`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6340) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6341`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6341) |

<a id="sdk-sdk-d-ts-sdktaskprogressmessage-02f17608"></a>

### `sdk.d.ts#SDKTaskProgressMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6344`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6344)。

```ts
type SDKTaskProgressMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6345`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6345) |
| `subtype` | `subtype: 'task_progress'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6346`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6346) |
| `task_id` | `task_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6347`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6347) |
| `run_id` | `run_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6351`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6351) |
| `tool_use_id` | `tool_use_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6352`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6352) |
| `description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6353`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6353) |
| `subagent_type` | `subagent_type?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6357`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6357) |
| `usage` | `usage: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6358`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6358) |
| `usage.total_tokens` | `total_tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6359`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6359) |
| `usage.tool_uses` | `tool_uses: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6360`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6360) |
| `usage.duration_ms` | `duration_ms: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6361`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6361) |
| `last_tool_name` | `last_tool_name?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6363`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6363) |
| `summary` | `summary?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6367`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6367) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6369`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6369) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6370`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6370) |

<a id="sdk-sdk-d-ts-sdktaskstartedmessage-d569a864"></a>

### `sdk.d.ts#SDKTaskStartedMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6373`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6373)。

```ts
type SDKTaskStartedMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6374`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6374) |
| `subtype` | `subtype: 'task_started'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6375`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6375) |
| `task_id` | `task_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6376`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6376) |
| `run_id` | `run_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6380`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6380) |
| `tool_use_id` | `tool_use_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6381`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6381) |
| `description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6382`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6382) |
| `subagent_type` | `subagent_type?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6386`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6386) |
| `is_backgrounded` | `is_backgrounded?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6390`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6390) |
| `spawn_depth` | `spawn_depth?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6395`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6395) |
| `parent_task_id` | `parent_task_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6399`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6399) |
| `task_type` | `task_type?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6400`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6400) |
| `workflow_name` | `workflow_name?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6404`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6404) |
| `prompt` | `prompt?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6405`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6405) |
| `skip_transcript` | `skip_transcript?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6409`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6409) |
| `ambient` | `ambient?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6413`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6413) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6414`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6414) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6415`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6415) |

<a id="sdk-sdk-d-ts-sdktaskupdatedmessage-a3528790"></a>

### `sdk.d.ts#SDKTaskUpdatedMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6418`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6418)。

```ts
type SDKTaskUpdatedMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6419`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6419) |
| `subtype` | `subtype: 'task_updated'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6420`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6420) |
| `task_id` | `task_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6421`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6421) |
| `run_id` | `run_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6425`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6425) |
| `patch` | `patch: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6429`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6429) |
| `patch.status` | `status?: 'pending' \| 'running' \| 'completed' \| 'failed' \| 'killed' \| 'paused'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6430`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6430) |
| `patch.description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6431`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6431) |
| `patch.end_time` | `end_time?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6432`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6432) |
| `patch.total_paused_ms` | `total_paused_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6433`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6433) |
| `patch.error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6434`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6434) |
| `patch.is_backgrounded` | `is_backgrounded?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6435`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6435) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6437`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6437) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6438`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6438) |

<a id="sdk-sdk-d-ts-sdkthinkingtokensmessage-9882e23a"></a>

### `sdk.d.ts#SDKThinkingTokensMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6444`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6444)。

```ts
type SDKThinkingTokensMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6445`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6445) |
| `subtype` | `subtype: 'thinking_tokens'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6446`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6446) |
| `estimated_tokens` | `estimated_tokens: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6447`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6447) |
| `estimated_tokens_delta` | `estimated_tokens_delta: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6448`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6448) |
| `user_message_uuid` | `user_message_uuid?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6452`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6452) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6453`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6453) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6454`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6454) |

<a id="sdk-sdk-d-ts-sdktoolprogressmessage-b96a0d90"></a>

### `sdk.d.ts#SDKToolProgressMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6457`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6457)。

```ts
type SDKToolProgressMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'tool_progress'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6458`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6458) |
| `tool_use_id` | `tool_use_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6459`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6459) |
| `tool_name` | `tool_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6460`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6460) |
| `parent_tool_use_id` | `parent_tool_use_id: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6461`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6461) |
| `elapsed_time_seconds` | `elapsed_time_seconds: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6462`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6462) |
| `task_id` | `task_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6463`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6463) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6464`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6464) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6465`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6465) |
| `heartbeat` | `heartbeat?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6466`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6466) |
| `subagent_type` | `subagent_type?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6467`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6467) |
| `subagent_retry` | `subagent_retry?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6468`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6468) |
| `subagent_retry.agent_id` | `agent_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6469`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6469) |
| `subagent_retry.attempt` | `attempt: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6470`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6470) |
| `subagent_retry.max_retries` | `max_retries: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6471`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6471) |
| `subagent_retry.retry_delay_ms` | `retry_delay_ms: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6472`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6472) |
| `subagent_retry.error_status` | `error_status: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6473`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6473) |
| `subagent_retry.error_category` | `error_category: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6474`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6474) |

<a id="sdk-sdk-d-ts-sdktoolusesummarymessage-efdb3640"></a>

### `sdk.d.ts#SDKToolUseSummaryMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6478`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6478)。

```ts
type SDKToolUseSummaryMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'tool_use_summary'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6479`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6479) |
| `summary` | `summary: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6480`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6480) |
| `preceding_tool_use_ids` | `preceding_tool_use_ids: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6481`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6481) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6482`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6482) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6483`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6483) |

<a id="sdk-sdk-d-ts-sdkusagereport-4f7cc591"></a>

### `sdk.d.ts#SDKUsageReport`

用量／限制信息。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6490`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6490)。

```ts
type SDKUsageReport = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `session` | `session: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6494`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6494) |
| `session.total_cost_usd` | `total_cost_usd: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6495`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6495) |
| `session.total_api_duration_ms` | `total_api_duration_ms: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6496`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6496) |
| `session.total_duration_ms` | `total_duration_ms: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6497`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6497) |
| `session.total_lines_added` | `total_lines_added: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6498`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6498) |
| `session.total_lines_removed` | `total_lines_removed: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6499`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6499) |
| `session.model_usage` | `model_usage: Record<string, ModelUsage>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6500`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6500) |
| `rate_limits` | `rate_limits: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6505`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6505) |
| `rate_limits<union:0>.limits` | `limits: {…}[] \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6509`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6509) |
| `rate_limits<union:0>.limits<union:0>[].kind` | `kind: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6513`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6513) |
| `rate_limits<union:0>.limits<union:0>[].group` | `group: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6517`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6517) |
| `rate_limits<union:0>.limits<union:0>[].percent` | `percent: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6521`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6521) |
| `rate_limits<union:0>.limits<union:0>[].resets_at` | `resets_at: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6525`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6525) |
| `rate_limits<union:0>.limits<union:0>[].scope` | `scope?: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6529`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6529) |
| `rate_limits<union:0>.limits<union:0>[].scope<union:0>.model` | `model?: {…} \| null` | 模型名或别名。 | [`sdk.d.ts:6530`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6530) |
| `rate_limits<union:0>.limits<union:0>[].scope<union:0>.model<union:0>.display_name` | `display_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6531`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6531) |
| `rate_limits<union:0>.limits<union:0>[].scope<union:0>.surface` | `surface?: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6533`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6533) |
| `rate_limits<union:0>.limits<union:0>[].scope<union:0>.surface<union:0>.display_name` | `display_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6534`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6534) |
| `rate_limits<union:0>.limits<union:0>[].severity` | `severity: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6540`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6540) |
| `rate_limits<union:0>.limits<union:0>[].is_active` | `is_active: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6544`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6544) |
| `rate_limits<union:0>.extra_usage` | `extra_usage?: {…} \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6549`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6549) |
| `rate_limits<union:0>.extra_usage<union:0>.is_enabled` | `is_enabled: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6550`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6550) |
| `rate_limits<union:0>.extra_usage<union:0>.monthly_limit` | `monthly_limit: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6551`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6551) |
| `rate_limits<union:0>.extra_usage<union:0>.used_credits` | `used_credits: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6552`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6552) |
| `rate_limits<union:0>.extra_usage<union:0>.utilization` | `utilization: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6553`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6553) |
| `rate_limits<union:0>.extra_usage<union:0>.currency` | `currency?: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6554`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6554) |

<a id="sdk-sdk-d-ts-sdkusermessage-f53a2da7"></a>

### `sdk.d.ts#SDKUserMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6562`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6562)。

```ts
type SDKUserMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'user'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6563`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6563) |
| `message` | `message: MessageParam` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6567`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6567) |
| `parent_tool_use_id` | `parent_tool_use_id: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6568`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6568) |
| `isSynthetic` | `isSynthetic?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6569`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6569) |
| `tool_use_result` | `tool_use_result?: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6573`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6573) |
| `priority` | `priority?: 'now' \| 'next' \| 'later'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6574`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6574) |
| `origin` | `origin?: SDKMessageOrigin` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6576`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6576) |
| `shouldQuery` | `shouldQuery?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6607`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6607) |
| `timestamp` | `timestamp?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6611`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6611) |
| `client_composed` | `client_composed?: true` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6617`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6617) |
| `uuid` | `uuid?: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6634`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6634) |
| `pasted_content` | `pasted_content?: MessageParam['content'][]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6638`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6638) |
| `inline_pastes` | `inline_pastes?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6642`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6642) |
| `session_id` | `session_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6643`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6643) |
| `agent_id` | `agent_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6647`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6647) |
| `subagent_type` | `subagent_type?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6651`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6651) |
| `task_description` | `task_description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6655`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6655) |

<a id="sdk-sdk-d-ts-sdkusermessagereplay-4547f296"></a>

### `sdk.d.ts#SDKUserMessageReplay`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6659`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6659)。

```ts
type SDKUserMessageReplay = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'user'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6660`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6660) |
| `message` | `message: MessageParam` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6664`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6664) |
| `parent_tool_use_id` | `parent_tool_use_id: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6665`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6665) |
| `isSynthetic` | `isSynthetic?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6666`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6666) |
| `tool_use_result` | `tool_use_result?: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6670`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6670) |
| `priority` | `priority?: 'now' \| 'next' \| 'later'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6671`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6671) |
| `origin` | `origin?: SDKMessageOrigin` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6673`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6673) |
| `shouldQuery` | `shouldQuery?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6704`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6704) |
| `timestamp` | `timestamp?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6708`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6708) |
| `client_composed` | `client_composed?: true` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6714`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6714) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6731`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6731) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6732`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6732) |
| `isReplay` | `isReplay: true` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6733`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6733) |
| `file_attachments` | `file_attachments?: unknown[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6734`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6734) |

<a id="sdk-sdk-d-ts-sdkworkershuttingdownmessage-b0182715"></a>

### `sdk.d.ts#SDKWorkerShuttingDownMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6740`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6740)。

```ts
type SDKWorkerShuttingDownMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6741`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6741) |
| `subtype` | `subtype: 'worker_shutting_down'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6742`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6742) |
| `reason` | `reason: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6746`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6746) |
| `uuid` | `uuid: UUID` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6747`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6747) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6748`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6748) |

<a id="sdk-sdk-d-ts-sessioncronsummary-c0f9867c"></a>

### `sdk.d.ts#SessionCronSummary`

会话读取、分支或恢复。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6751`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6751)。

```ts
type SessionCronSummary = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6752`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6752) |
| `schedule` | `schedule: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6756`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6756) |
| `recurring` | `recurring: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6760`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6760) |
| `prompt` | `prompt: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6764`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6764) |

<a id="sdk-sdk-d-ts-sessionendhookinput-d5b47a21"></a>

### `sdk.d.ts#SessionEndHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6767`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6767)。

```ts
type SessionEndHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'SessionEnd'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6768`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6768) |
| `<intersection:1>.reason` | `reason: ExitReason` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6769`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6769) |

<a id="sdk-sdk-d-ts-sessionkey-b06a3f38"></a>

### `sdk.d.ts#SessionKey`

会话持久化契约。alpha。来源：[`sdk.d.ts:6778`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6778)。

```ts
type SessionKey = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `projectKey` | `projectKey: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6783`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6783) |
| `sessionId` | `sessionId: string` | 指定 UUID；计划值不是已创建成功的证据。 | [`sdk.d.ts:6784`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6784) |
| `subpath` | `subpath?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6788`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6788) |

<a id="sdk-sdk-d-ts-sessionmessage-b285ad78"></a>

### `sdk.d.ts#SessionMessage`

会话读取、分支或恢复。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6795`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6795)。

```ts
type SessionMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'user' \| 'assistant' \| 'system'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6796`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6796) |
| `uuid` | `uuid: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6797`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6797) |
| `session_id` | `session_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6798`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6798) |
| `message` | `message: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6799`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6799) |
| `parent_tool_use_id` | `parent_tool_use_id: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6800`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6800) |
| `parent_agent_id` | `parent_agent_id: string \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6807`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6807) |

<a id="sdk-sdk-d-ts-sessionmutationoptions-ea7fe697"></a>

### `sdk.d.ts#SessionMutationOptions`

会话读取、分支或恢复。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6814`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6814)。

```ts
type SessionMutationOptions = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `dir` | `dir?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6819`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6819) |
| `sessionStore` | `sessionStore?: SessionStore` | 外部持久化适配器；load 返回完整有序记录。；alpha | [`sdk.d.ts:6825`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6825) |

<a id="sdk-sdk-d-ts-sessionstarthookinput-650863e1"></a>

### `sdk.d.ts#SessionStartHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6828`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6828)。

```ts
type SessionStartHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'SessionStart'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6829`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6829) |
| `<intersection:1>.source` | `source: 'startup' \| 'resume' \| 'clear' \| 'compact' \| 'fork'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6830`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6830) |
| `<intersection:1>.agent_type` | `agent_type?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6831`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6831) |
| `<intersection:1>.model` | `model?: string` | 模型名或别名。 | [`sdk.d.ts:6832`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6832) |
| `<intersection:1>.session_title` | `session_title?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6833`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6833) |
| `<intersection:1>.seconds_since_last_response` | `seconds_since_last_response?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6837`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6837) |
| `<intersection:1>.context_tokens` | `context_tokens?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6841`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6841) |
| `<intersection:1>.prompt_cache_likely_expired` | `prompt_cache_likely_expired?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6845`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6845) |
| `<intersection:1>.estimated_cache_write_usd` | `estimated_cache_write_usd?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6849`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6849) |

<a id="sdk-sdk-d-ts-sessionstarthookspecificoutput-44e453b7"></a>

### `sdk.d.ts#SessionStartHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:6852`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6852)。

```ts
type SessionStartHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'SessionStart'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6853`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6853) |
| `additionalContext` | `additionalContext?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6854`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6854) |
| `initialUserMessage` | `initialUserMessage?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6855`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6855) |
| `sessionTitle` | `sessionTitle?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6856`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6856) |
| `watchPaths` | `watchPaths?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6857`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6857) |
| `reloadSkills` | `reloadSkills?: boolean` | 刷新 skills。 | [`sdk.d.ts:6861`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6861) |

<a id="sdk-sdk-d-ts-sessionstore-0f4b7560"></a>

### `sdk.d.ts#SessionStore`

会话持久化契约。alpha。来源：[`sdk.d.ts:6877`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6877)。

```ts
type SessionStore = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `append` | `append(key: SessionKey, entries: SessionStoreEntry[]): Promise<void>` | 按序保存原生记录。 | [`sdk.d.ts:6899`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6899) |
| `load` | `load(key: SessionKey): Promise<SessionStoreEntry[] \| null>` | 读取完整历史，不仅是 UI 可见消息。 | [`sdk.d.ts:6912`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6912) |
| `listSessions` | `listSessions?(projectKey: string): Promise<Array<{…}>>` | 列出指定工作目录的会话摘要。 | [`sdk.d.ts:6921`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6921) |
| `listSessions.return<arg:0><arg:0>.sessionId` | `sessionId: string` | 指定 UUID；计划值不是已创建成功的证据。 | [`sdk.d.ts:6922`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6922) |
| `listSessions.return<arg:0><arg:0>.mtime` | `mtime: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6923`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6923) |
| `listSessionSummaries` | `listSessionSummaries?(projectKey: string): Promise<SessionSummaryEntry[]>` | 列预计算摘要。；alpha | [`sdk.d.ts:6940`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6940) |
| `delete` | `delete?(key: SessionKey): Promise<void>` | 删除存储项。 | [`sdk.d.ts:6945`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6945) |
| `listSubkeys` | `listSubkeys?(key: {…}): Promise<string[]>` | 列附属记录。 | [`sdk.d.ts:6951`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6951) |
| `listSubkeys.parameter.key.projectKey` | `projectKey: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6952`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6952) |
| `listSubkeys.parameter.key.sessionId` | `sessionId: string` | 指定 UUID；计划值不是已创建成功的证据。 | [`sdk.d.ts:6953`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6953) |

<a id="sdk-sdk-d-ts-sessionstoreentry-64df08fd"></a>

### `sdk.d.ts#SessionStoreEntry`

会话持久化契约。alpha。来源：[`sdk.d.ts:6970`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6970)。

```ts
type SessionStoreEntry = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6971`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6971) |
| `uuid` | `uuid?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6972`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6972) |
| `timestamp` | `timestamp?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6973`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6973) |
| `[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:6974`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6974) |

<a id="sdk-sdk-d-ts-sessionstoreflush-616562e7"></a>

### `sdk.d.ts#SessionStoreFlush`

会话持久化契约。alpha。来源：[`sdk.d.ts:6989`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L6989)。

```ts
type SessionStoreFlush = 'batched' | 'eager'
```

联合分支：`'batched'`、`'eager'`。

<a id="sdk-sdk-d-ts-sessionsummaryentry-9408f219"></a>

### `sdk.d.ts#SessionSummaryEntry`

会话持久化契约。alpha。来源：[`sdk.d.ts:7000`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7000)。

```ts
type SessionSummaryEntry = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `sessionId` | `sessionId: string` | 指定 UUID；计划值不是已创建成功的证据。 | [`sdk.d.ts:7001`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7001) |
| `mtime` | `mtime: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7011`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7011) |
| `data` | `data: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7013`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7013) |

<a id="sdk-sdk-d-ts-settings-b00f9d36"></a>

### `sdk.d.ts#Settings`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:7024`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7024)。

```ts
interface Settings
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `$schema` | `$schema?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7028`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7028) |
| `apiKeyHelper` | `apiKeyHelper?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7032`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7032) |
| `proxyAuthHelper` | `proxyAuthHelper?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7036`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7036) |
| `awsCredentialExport` | `awsCredentialExport?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7040`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7040) |
| `awsAuthRefresh` | `awsAuthRefresh?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7044`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7044) |
| `gcpAuthRefresh` | `gcpAuthRefresh?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7048`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7048) |
| `processWrapper` | `processWrapper?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7052`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7052) |
| `policyHelper` | `policyHelper?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7056`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7056) |
| `policyHelper.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7060`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7060) |
| `policyHelper.timeoutMs` | `timeoutMs?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7061`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7061) |
| `policyHelper.refreshIntervalMs` | `refreshIntervalMs?: 0 \| number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7062`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7062) |
| `fileSuggestion` | `fileSuggestion?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7068`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7068) |
| `fileSuggestion.type` | `type: 'command'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7069`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7069) |
| `fileSuggestion.command` | `command: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7070`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7070) |
| `respectGitignore` | `respectGitignore?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7075`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7075) |
| `cleanupPeriodDays` | `cleanupPeriodDays?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7081`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7081) |
| `desktopSessionCleanupPeriodDays` | `desktopSessionCleanupPeriodDays?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7085`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7085) |
| `syncClaudeAiSkills` | `syncClaudeAiSkills?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7089`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7089) |
| `syncClaudeAiPlugins` | `syncClaudeAiPlugins?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7093`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7093) |
| `skillListingMaxDescChars` | `skillListingMaxDescChars?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7097`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7097) |
| `skillListingBudgetFraction` | `skillListingBudgetFraction?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7101`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7101) |
| `wslInheritsWindowsSettings` | `wslInheritsWindowsSettings?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7105`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7105) |
| `env` | `env?: {…}` | CLI 环境；凭据不得输出到日志。 | [`sdk.d.ts:7109`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7109) |
| `env.[index]` | `[k: string]: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7110`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7110) |
| `attribution` | `attribution?: boolean \| {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7115`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7115) |
| `attribution<union:1>.commit` | `commit?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7119`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7119) |
| `attribution<union:1>.pr` | `pr?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7123`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7123) |
| `attribution<union:1>.sessionUrl` | `sessionUrl?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7127`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7127) |
| `attribution<union:1>.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7128`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7128) |
| `attributionProject` | `attributionProject?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7133`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7133) |
| `attributionProjectPolicy` | `attributionProjectPolicy?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7137`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7137) |
| `attributionProjectPolicy.default` | `default?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7141`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7141) |
| `includeCoAuthoredBy` | `includeCoAuthoredBy?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7146`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7146) |
| `includeGitInstructions` | `includeGitInstructions?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7150`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7150) |
| `permissions` | `permissions?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7154`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7154) |
| `permissions.allow` | `allow?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7158`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7158) |
| `permissions.deny` | `deny?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7162`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7162) |
| `permissions.ask` | `ask?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7166`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7166) |
| `permissions.defaultMode` | `defaultMode?: 'acceptEdits' \| 'auto' \| 'bypassPermissions' \| 'default' \| 'dontAsk' \| 'plan'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7170`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7170) |
| `permissions.disableBypassPermissionsMode` | `disableBypassPermissionsMode?: 'disable'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7174`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7174) |
| `permissions.blockReadsOutsideWorkingDirectories` | `blockReadsOutsideWorkingDirectories?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7178`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7178) |
| `permissions.disableAutoMode` | `disableAutoMode?: 'disable'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7182`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7182) |
| `permissions.additionalDirectories` | `additionalDirectories?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7186`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7186) |
| `permissions.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7187`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7187) |
| `model` | `model?: string` | 模型名或别名。 | [`sdk.d.ts:7192`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7192) |
| `fallbackModel` | `fallbackModel?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7196`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7196) |
| `availableModels` | `availableModels?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7200`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7200) |
| `enforceAvailableModels` | `enforceAvailableModels?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7204`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7204) |
| `availableModelsMatch` | `availableModelsMatch?: 'prefix' \| 'exact'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7208`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7208) |
| `deniedModels` | `deniedModels?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7212`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7212) |
| `modelOverrides` | `modelOverrides?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7216`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7216) |
| `modelOverrides.[index]` | `[k: string]: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7217`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7217) |
| `modelPicker` | `modelPicker?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7222`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7222) |
| `modelPicker.options` | `options: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7226`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7226) |
| `modelPicker.options[].model` | `model: string` | 模型名或别名。 | [`sdk.d.ts:7230`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7230) |
| `modelPicker.options[].label` | `label?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7234`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7234) |
| `modelPicker.options[].description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7238`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7238) |
| `modelPicker.options[].behavesAs` | `behavesAs?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7242`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7242) |
| `modelPicker.replaceBuiltInOptions` | `replaceBuiltInOptions?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7247`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7247) |
| `modelPricing` | `modelPricing?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7252`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7252) |
| `modelPricing.multiplier` | `multiplier?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7253`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7253) |
| `modelPricing.overrides` | `overrides?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7254`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7254) |
| `modelPricing.overrides.[index]` | `[k: string]: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7255`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7255) |
| `modelPricing.overrides.[index].input` | `input: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7256`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7256) |
| `modelPricing.overrides.[index].output` | `output: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7257`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7257) |
| `modelPricing.overrides.[index].cacheRead` | `cacheRead: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7258`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7258) |
| `modelPricing.overrides.[index].cacheWrite` | `cacheWrite: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7259`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7259) |
| `enableAllProjectMcpServers` | `enableAllProjectMcpServers?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7266`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7266) |
| `enabledMcpjsonServers` | `enabledMcpjsonServers?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7270`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7270) |
| `disabledMcpjsonServers` | `disabledMcpjsonServers?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7274`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7274) |
| `disableClaudeAiConnectors` | `disableClaudeAiConnectors?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7278`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7278) |
| `skillOverrides` | `skillOverrides?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7282`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7282) |
| `skillOverrides.[index]` | `[k: string]: 'on' \| 'name-only' \| 'user-invocable-only' \| 'off'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7283`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7283) |
| `disableBundledSkills` | `disableBundledSkills?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7288`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7288) |
| `managedMcpServers` | `managedMcpServers?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7292`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7292) |
| `managedMcpServers.[index]` | `[k: string]: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7293`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7293) |
| `managedMcpServers.[index].[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7294`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7294) |
| `allowedMcpServers` | `allowedMcpServers?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7300`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7300) |
| `allowedMcpServers[].serverName` | `serverName?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7304`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7304) |
| `allowedMcpServers[].serverCommand` | `serverCommand?: [string, ...string[]]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7310`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7310) |
| `allowedMcpServers[].serverUrl` | `serverUrl?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7314`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7314) |
| `deniedMcpServers` | `deniedMcpServers?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7319`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7319) |
| `deniedMcpServers[].serverName` | `serverName?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7323`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7323) |
| `deniedMcpServers[].serverCommand` | `serverCommand?: [string, ...string[]]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7329`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7329) |
| `deniedMcpServers[].serverUrl` | `serverUrl?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7333`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7333) |
| `hooks` | `hooks?: {…}` | Hook 回调定义。 | [`sdk.d.ts:7338`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7338) |
| `hooks.[index]` | `[k: string]: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7339`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7339) |
| `hooks.[index][].matcher` | `matcher?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7343`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7343) |
| `hooks.[index][].hooks` | `hooks: {…} \| {…} \| {…} \| {…} \| {…}[]` | Hook 回调定义。 | [`sdk.d.ts:7347`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7347) |
| `hooks.[index][].hooks[]<union:0>.type` | `type: 'command'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7351`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7351) |
| `hooks.[index][].hooks[]<union:0>.command` | `command: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7355`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7355) |
| `hooks.[index][].hooks[]<union:0>.args` | `args?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7359`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7359) |
| `hooks.[index][].hooks[]<union:0>.if` | `if?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7363`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7363) |
| `hooks.[index][].hooks[]<union:0>.shell` | `shell?: 'bash' \| 'powershell'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7367`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7367) |
| `hooks.[index][].hooks[]<union:0>.timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7371`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7371) |
| `hooks.[index][].hooks[]<union:0>.onFailure` | `onFailure?: 'continue' \| 'block'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7375`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7375) |
| `hooks.[index][].hooks[]<union:0>.statusMessage` | `statusMessage?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7379`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7379) |
| `hooks.[index][].hooks[]<union:0>.once` | `once?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7383`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7383) |
| `hooks.[index][].hooks[]<union:0>.async` | `async?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7387`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7387) |
| `hooks.[index][].hooks[]<union:0>.asyncRewake` | `asyncRewake?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7391`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7391) |
| `hooks.[index][].hooks[]<union:1>.type` | `type: 'prompt'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7399`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7399) |
| `hooks.[index][].hooks[]<union:1>.prompt` | `prompt: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7403`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7403) |
| `hooks.[index][].hooks[]<union:1>.if` | `if?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7407`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7407) |
| `hooks.[index][].hooks[]<union:1>.timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7411`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7411) |
| `hooks.[index][].hooks[]<union:1>.model` | `model?: string` | 模型名或别名。 | [`sdk.d.ts:7415`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7415) |
| `hooks.[index][].hooks[]<union:1>.continueOnBlock` | `continueOnBlock?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7419`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7419) |
| `hooks.[index][].hooks[]<union:1>.statusMessage` | `statusMessage?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7423`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7423) |
| `hooks.[index][].hooks[]<union:1>.once` | `once?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7427`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7427) |
| `hooks.[index][].hooks[]<union:2>.type` | `type: 'agent'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7432`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7432) |
| `hooks.[index][].hooks[]<union:2>.prompt` | `prompt: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7436`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7436) |
| `hooks.[index][].hooks[]<union:2>.if` | `if?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7440`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7440) |
| `hooks.[index][].hooks[]<union:2>.timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7444`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7444) |
| `hooks.[index][].hooks[]<union:2>.model` | `model?: string` | 模型名或别名。 | [`sdk.d.ts:7448`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7448) |
| `hooks.[index][].hooks[]<union:2>.statusMessage` | `statusMessage?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7452`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7452) |
| `hooks.[index][].hooks[]<union:2>.once` | `once?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7456`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7456) |
| `hooks.[index][].hooks[]<union:3>.type` | `type: 'http'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7461`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7461) |
| `hooks.[index][].hooks[]<union:3>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7465`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7465) |
| `hooks.[index][].hooks[]<union:3>.if` | `if?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7469`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7469) |
| `hooks.[index][].hooks[]<union:3>.timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7473`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7473) |
| `hooks.[index][].hooks[]<union:3>.onFailure` | `onFailure?: 'continue' \| 'block'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7477`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7477) |
| `hooks.[index][].hooks[]<union:3>.headers` | `headers?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7481`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7481) |
| `hooks.[index][].hooks[]<union:3>.headers.[index]` | `[k: string]: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7482`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7482) |
| `hooks.[index][].hooks[]<union:3>.allowedEnvVars` | `allowedEnvVars?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7487`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7487) |
| `hooks.[index][].hooks[]<union:3>.statusMessage` | `statusMessage?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7491`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7491) |
| `hooks.[index][].hooks[]<union:3>.once` | `once?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7495`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7495) |
| `hooks.[index][].hooks[]<union:4>.type` | `type: 'mcp_tool'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7501`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7501) |
| `hooks.[index][].hooks[]<union:4>.server` | `server: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7505`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7505) |
| `hooks.[index][].hooks[]<union:4>.tool` | `tool: string` | 定义 SDK 托管的 MCP 工具及输入校验。 | [`sdk.d.ts:7509`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7509) |
| `hooks.[index][].hooks[]<union:4>.input` | `input?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7513`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7513) |
| `hooks.[index][].hooks[]<union:4>.input.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7514`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7514) |
| `hooks.[index][].hooks[]<union:4>.if` | `if?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7519`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7519) |
| `hooks.[index][].hooks[]<union:4>.timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7523`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7523) |
| `hooks.[index][].hooks[]<union:4>.statusMessage` | `statusMessage?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7527`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7527) |
| `hooks.[index][].hooks[]<union:4>.once` | `once?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7531`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7531) |
| `worktree` | `worktree?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7538`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7538) |
| `worktree.symlinkDirectories` | `symlinkDirectories?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7542`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7542) |
| `worktree.sparsePaths` | `sparsePaths?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7546`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7546) |
| `worktree.baseRef` | `baseRef?: 'fresh' \| 'head'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7550`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7550) |
| `worktree.bgIsolation` | `bgIsolation?: 'worktree' \| 'none'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7554`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7554) |
| `worktree.location` | `location?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7558`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7558) |
| `disableAllHooks` | `disableAllHooks?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7563`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7563) |
| `disableAgentView` | `disableAgentView?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7567`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7567) |
| `disableRemoteControl` | `disableRemoteControl?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7571`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7571) |
| `disableWorkflows` | `disableWorkflows?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7575`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7575) |
| `disableArtifact` | `disableArtifact?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7579`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7579) |
| `enableArtifact` | `enableArtifact?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7583`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7583) |
| `enableWorkflows` | `enableWorkflows?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7587`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7587) |
| `workflowSizeGuideline` | `workflowSizeGuideline?: 'unrestricted' \| 'small' \| 'medium' \| 'large'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7591`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7591) |
| `workflowKeywordTriggerEnabled` | `workflowKeywordTriggerEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7595`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7595) |
| `disableSkillShellExecution` | `disableSkillShellExecution?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7599`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7599) |
| `defaultShell` | `defaultShell?: 'bash' \| 'powershell'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7603`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7603) |
| `bashEditDiffEnabled` | `bashEditDiffEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7607`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7607) |
| `bashOutputMaxChars` | `bashOutputMaxChars?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7611`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7611) |
| `taskOutputMaxChars` | `taskOutputMaxChars?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7615`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7615) |
| `respondToBashCommands` | `respondToBashCommands?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7619`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7619) |
| `allowManagedHooksOnly` | `allowManagedHooksOnly?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7623`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7623) |
| `allowedHttpHookUrls` | `allowedHttpHookUrls?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7627`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7627) |
| `httpHookAllowedEnvVars` | `httpHookAllowedEnvVars?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7631`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7631) |
| `allowManagedPermissionRulesOnly` | `allowManagedPermissionRulesOnly?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7635`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7635) |
| `allowManagedMcpServersOnly` | `allowManagedMcpServersOnly?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7639`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7639) |
| `allowAllClaudeAiMcps` | `allowAllClaudeAiMcps?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7643`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7643) |
| `allowClaudeInChromeWithManagedMcp` | `allowClaudeInChromeWithManagedMcp?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7647`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7647) |
| `strictPluginOnlyCustomization` | `strictPluginOnlyCustomization?: boolean \| 'skills' \| 'agents' \| 'hooks' \| 'mcp'[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7651`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7651) |
| `statusLine` | `statusLine?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7655`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7655) |
| `statusLine.type` | `type: 'command'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7656`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7656) |
| `statusLine.command` | `command: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7657`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7657) |
| `statusLine.padding` | `padding?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7658`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7658) |
| `statusLine.refreshInterval` | `refreshInterval?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7662`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7662) |
| `statusLine.hideVimModeIndicator` | `hideVimModeIndicator?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7666`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7666) |
| `prUrlTemplate` | `prUrlTemplate?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7671`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7671) |
| `footerLinksRegexes` | `footerLinksRegexes?: {…} \| {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7675`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7675) |
| `footerLinksRegexes[]<union:0>.type` | `type: 'regex'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7679`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7679) |
| `footerLinksRegexes[]<union:0>.pattern` | `pattern: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7683`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7683) |
| `footerLinksRegexes[]<union:0>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7687`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7687) |
| `footerLinksRegexes[]<union:0>.label` | `label?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7691`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7691) |
| `footerLinksRegexes[]<union:0>.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7692`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7692) |
| `footerLinksRegexes[]<union:1>.type` | `type: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7697`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7697) |
| `footerLinksRegexes[]<union:1>.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7698`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7698) |
| `subagentStatusLine` | `subagentStatusLine?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7703`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7703) |
| `subagentStatusLine.type` | `type: 'command'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7704`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7704) |
| `subagentStatusLine.command` | `command: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7705`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7705) |
| `enabledPlugins` | `enabledPlugins?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7710`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7710) |
| `enabledPlugins.[index]` | `[k: string]: string[] \| boolean \| {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7711`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7711) |
| `enabledPlugins.[index]<union:2>.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7712`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7712) |
| `prependPlugins` | `prependPlugins?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7718`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7718) |
| `appendPlugins` | `appendPlugins?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7722`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7722) |
| `extraKnownMarketplaces` | `extraKnownMarketplaces?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7726`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7726) |
| `extraKnownMarketplaces.[index]` | `[k: string]: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7727`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7727) |
| `extraKnownMarketplaces.[index].source` | `source: {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7731`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7731) |
| `extraKnownMarketplaces.[index].source<union:0>.source` | `source: 'url'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7732`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7732) |
| `extraKnownMarketplaces.[index].source<union:0>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7736`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7736) |
| `extraKnownMarketplaces.[index].source<union:0>.headers` | `headers?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7740`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7740) |
| `extraKnownMarketplaces.[index].source<union:0>.headers.[index]` | `[k: string]: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7741`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7741) |
| `extraKnownMarketplaces.[index].source<union:0>.headersHelper` | `headersHelper?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7746`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7746) |
| `extraKnownMarketplaces.[index].source<union:1>.source` | `source: 'github'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7748`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7748) |
| `extraKnownMarketplaces.[index].source<union:1>.repo` | `repo: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7752`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7752) |
| `extraKnownMarketplaces.[index].source<union:1>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7756`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7756) |
| `extraKnownMarketplaces.[index].source<union:1>.path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7760`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7760) |
| `extraKnownMarketplaces.[index].source<union:1>.sparsePaths` | `sparsePaths?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7764`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7764) |
| `extraKnownMarketplaces.[index].source<union:1>.skipLfs` | `skipLfs?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7768`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7768) |
| `extraKnownMarketplaces.[index].source<union:2>.source` | `source: 'git'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7770`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7770) |
| `extraKnownMarketplaces.[index].source<union:2>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7774`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7774) |
| `extraKnownMarketplaces.[index].source<union:2>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7778`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7778) |
| `extraKnownMarketplaces.[index].source<union:2>.path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7782`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7782) |
| `extraKnownMarketplaces.[index].source<union:2>.sparsePaths` | `sparsePaths?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7786`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7786) |
| `extraKnownMarketplaces.[index].source<union:2>.skipLfs` | `skipLfs?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7790`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7790) |
| `extraKnownMarketplaces.[index].source<union:3>.source` | `source: 'npm'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7792`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7792) |
| `extraKnownMarketplaces.[index].source<union:3>.package` | `package: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7796`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7796) |
| `extraKnownMarketplaces.[index].source<union:3>.version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7800`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7800) |
| `extraKnownMarketplaces.[index].source<union:3>.registry` | `registry?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7804`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7804) |
| `extraKnownMarketplaces.[index].source<union:4>.source` | `source: 'file'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7806`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7806) |
| `extraKnownMarketplaces.[index].source<union:4>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7810`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7810) |
| `extraKnownMarketplaces.[index].source<union:5>.source` | `source: 'directory'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7812`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7812) |
| `extraKnownMarketplaces.[index].source<union:5>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7816`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7816) |
| `extraKnownMarketplaces.[index].source<union:6>.source` | `source: 'skills-dir'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7818`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7818) |
| `extraKnownMarketplaces.[index].source<union:7>.source` | `source: 'hostPattern'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7820`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7820) |
| `extraKnownMarketplaces.[index].source<union:7>.hostPattern` | `hostPattern: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7824`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7824) |
| `extraKnownMarketplaces.[index].source<union:8>.source` | `source: 'pathPattern'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7826`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7826) |
| `extraKnownMarketplaces.[index].source<union:8>.pathPattern` | `pathPattern: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7830`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7830) |
| `extraKnownMarketplaces.[index].source<union:9>.source` | `source: 'settings'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7832`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7832) |
| `extraKnownMarketplaces.[index].source<union:9>.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7836`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7836) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins` | `plugins: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7840`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7840) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7844`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7844) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source` | `source: string \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7848`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7848) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:1>.source` | `source: 'npm'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7849`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7849) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:1>.package` | `package: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7853`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7853) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:1>.version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7857`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7857) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:1>.registry` | `registry?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7861`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7861) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:2>.source` | `source: 'url'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7863`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7863) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:2>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7867`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7867) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:2>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7871`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7871) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:2>.sha` | `sha?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7875`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7875) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:3>.source` | `source: 'github'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7877`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7877) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:3>.repo` | `repo: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7881`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7881) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:3>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7885`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7885) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:3>.sha` | `sha?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7889`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7889) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:4>.source` | `source: 'git-subdir'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7891`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7891) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:4>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7895`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7895) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:4>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7899`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7899) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:4>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7903`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7903) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:4>.sha` | `sha?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7907`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7907) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:5>.source` | `source: 'archive'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7909`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7909) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:5>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7913`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7913) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:5>.sha256` | `sha256?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7917`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7917) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:6>.source` | `source: 'command'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7919`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7919) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:6>.command` | `command: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7923`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7923) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:6>.timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7927`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7927) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:6>.mode` | `mode?: 'copy' \| 'link'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7931`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7931) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:7>.source` | `source: 'unsupported'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7933`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7933) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].source<union:7>.error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7934`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7934) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7936`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7936) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7937`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7937) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].strict` | `strict?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7938`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7938) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].headers` | `headers?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7942`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7942) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].headers.[index]` | `[k: string]: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7943`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7943) |
| `extraKnownMarketplaces.[index].source<union:9>.plugins[].headersHelper` | `headersHelper?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7948`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7948) |
| `extraKnownMarketplaces.[index].source<union:9>.owner` | `owner?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7950`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7950) |
| `extraKnownMarketplaces.[index].source<union:9>.owner.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7954`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7954) |
| `extraKnownMarketplaces.[index].source<union:9>.owner.email` | `email?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7958`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7958) |
| `extraKnownMarketplaces.[index].source<union:9>.owner.url` | `url?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7962`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7962) |
| `extraKnownMarketplaces.[index].installLocation` | `installLocation?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7968`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7968) |
| `extraKnownMarketplaces.[index].autoUpdate` | `autoUpdate?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7972`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7972) |
| `extraKnownMarketplaces.[index].pluginDigests` | `pluginDigests?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7976`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7976) |
| `extraKnownMarketplaces.[index].pluginDigests.[index]` | `[k: string]: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7977`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7977) |
| `additionalMarketplaces` | `additionalMarketplaces?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7984`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7984) |
| `additionalMarketplaces.[index]` | `[k: string]: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7985`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7985) |
| `additionalMarketplaces.[index].source` | `source: {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7989`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7989) |
| `additionalMarketplaces.[index].source<union:0>.source` | `source: 'url'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7990`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7990) |
| `additionalMarketplaces.[index].source<union:0>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7994`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7994) |
| `additionalMarketplaces.[index].source<union:0>.headers` | `headers?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7998`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7998) |
| `additionalMarketplaces.[index].source<union:0>.headers.[index]` | `[k: string]: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:7999`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L7999) |
| `additionalMarketplaces.[index].source<union:0>.headersHelper` | `headersHelper?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8004`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8004) |
| `additionalMarketplaces.[index].source<union:1>.source` | `source: 'github'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8006`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8006) |
| `additionalMarketplaces.[index].source<union:1>.repo` | `repo: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8010`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8010) |
| `additionalMarketplaces.[index].source<union:1>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8014`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8014) |
| `additionalMarketplaces.[index].source<union:1>.path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8018`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8018) |
| `additionalMarketplaces.[index].source<union:1>.sparsePaths` | `sparsePaths?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8022`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8022) |
| `additionalMarketplaces.[index].source<union:1>.skipLfs` | `skipLfs?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8026`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8026) |
| `additionalMarketplaces.[index].source<union:2>.source` | `source: 'git'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8028`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8028) |
| `additionalMarketplaces.[index].source<union:2>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8032`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8032) |
| `additionalMarketplaces.[index].source<union:2>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8036`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8036) |
| `additionalMarketplaces.[index].source<union:2>.path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8040`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8040) |
| `additionalMarketplaces.[index].source<union:2>.sparsePaths` | `sparsePaths?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8044`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8044) |
| `additionalMarketplaces.[index].source<union:2>.skipLfs` | `skipLfs?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8048`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8048) |
| `additionalMarketplaces.[index].source<union:3>.source` | `source: 'npm'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8050`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8050) |
| `additionalMarketplaces.[index].source<union:3>.package` | `package: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8054`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8054) |
| `additionalMarketplaces.[index].source<union:3>.version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8058`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8058) |
| `additionalMarketplaces.[index].source<union:3>.registry` | `registry?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8062`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8062) |
| `additionalMarketplaces.[index].source<union:4>.source` | `source: 'file'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8064`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8064) |
| `additionalMarketplaces.[index].source<union:4>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8068`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8068) |
| `additionalMarketplaces.[index].source<union:5>.source` | `source: 'directory'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8070`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8070) |
| `additionalMarketplaces.[index].source<union:5>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8074`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8074) |
| `additionalMarketplaces.[index].source<union:6>.source` | `source: 'skills-dir'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8076`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8076) |
| `additionalMarketplaces.[index].source<union:7>.source` | `source: 'hostPattern'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8078`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8078) |
| `additionalMarketplaces.[index].source<union:7>.hostPattern` | `hostPattern: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8082`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8082) |
| `additionalMarketplaces.[index].source<union:8>.source` | `source: 'pathPattern'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8084`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8084) |
| `additionalMarketplaces.[index].source<union:8>.pathPattern` | `pathPattern: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8088`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8088) |
| `additionalMarketplaces.[index].source<union:9>.source` | `source: 'settings'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8090`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8090) |
| `additionalMarketplaces.[index].source<union:9>.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8094`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8094) |
| `additionalMarketplaces.[index].source<union:9>.plugins` | `plugins: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8098`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8098) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8102`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8102) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source` | `source: string \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8106`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8106) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:1>.source` | `source: 'npm'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8107`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8107) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:1>.package` | `package: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8111`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8111) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:1>.version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8115`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8115) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:1>.registry` | `registry?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8119`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8119) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:2>.source` | `source: 'url'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8121`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8121) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:2>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8125`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8125) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:2>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8129`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8129) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:2>.sha` | `sha?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8133`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8133) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:3>.source` | `source: 'github'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8135`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8135) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:3>.repo` | `repo: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8139`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8139) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:3>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8143`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8143) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:3>.sha` | `sha?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8147`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8147) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:4>.source` | `source: 'git-subdir'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8149`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8149) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:4>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8153`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8153) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:4>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8157`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8157) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:4>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8161`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8161) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:4>.sha` | `sha?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8165`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8165) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:5>.source` | `source: 'archive'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8167`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8167) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:5>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8171`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8171) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:5>.sha256` | `sha256?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8175`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8175) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:6>.source` | `source: 'command'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8177`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8177) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:6>.command` | `command: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8181`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8181) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:6>.timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8185`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8185) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:6>.mode` | `mode?: 'copy' \| 'link'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8189`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8189) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:7>.source` | `source: 'unsupported'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8191`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8191) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].source<union:7>.error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8192`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8192) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8194`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8194) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8195`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8195) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].strict` | `strict?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8196`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8196) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].headers` | `headers?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8200`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8200) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].headers.[index]` | `[k: string]: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8201`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8201) |
| `additionalMarketplaces.[index].source<union:9>.plugins[].headersHelper` | `headersHelper?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8206`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8206) |
| `additionalMarketplaces.[index].source<union:9>.owner` | `owner?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8208`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8208) |
| `additionalMarketplaces.[index].source<union:9>.owner.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8212`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8212) |
| `additionalMarketplaces.[index].source<union:9>.owner.email` | `email?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8216`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8216) |
| `additionalMarketplaces.[index].source<union:9>.owner.url` | `url?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8220`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8220) |
| `additionalMarketplaces.[index].installLocation` | `installLocation?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8226`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8226) |
| `additionalMarketplaces.[index].autoUpdate` | `autoUpdate?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8230`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8230) |
| `additionalMarketplaces.[index].pluginDigests` | `pluginDigests?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8234`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8234) |
| `additionalMarketplaces.[index].pluginDigests.[index]` | `[k: string]: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8235`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8235) |
| `strictKnownMarketplaces` | `strictKnownMarketplaces?: {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8242`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8242) |
| `strictKnownMarketplaces[]<union:0>.source` | `source: 'url'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8243`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8243) |
| `strictKnownMarketplaces[]<union:0>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8247`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8247) |
| `strictKnownMarketplaces[]<union:0>.headers` | `headers?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8251`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8251) |
| `strictKnownMarketplaces[]<union:0>.headers.[index]` | `[k: string]: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8252`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8252) |
| `strictKnownMarketplaces[]<union:0>.headersHelper` | `headersHelper?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8257`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8257) |
| `strictKnownMarketplaces[]<union:1>.source` | `source: 'github'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8259`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8259) |
| `strictKnownMarketplaces[]<union:1>.repo` | `repo: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8263`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8263) |
| `strictKnownMarketplaces[]<union:1>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8267`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8267) |
| `strictKnownMarketplaces[]<union:1>.path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8271`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8271) |
| `strictKnownMarketplaces[]<union:1>.sparsePaths` | `sparsePaths?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8275`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8275) |
| `strictKnownMarketplaces[]<union:1>.skipLfs` | `skipLfs?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8279`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8279) |
| `strictKnownMarketplaces[]<union:2>.source` | `source: 'git'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8281`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8281) |
| `strictKnownMarketplaces[]<union:2>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8285`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8285) |
| `strictKnownMarketplaces[]<union:2>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8289`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8289) |
| `strictKnownMarketplaces[]<union:2>.path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8293`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8293) |
| `strictKnownMarketplaces[]<union:2>.sparsePaths` | `sparsePaths?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8297`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8297) |
| `strictKnownMarketplaces[]<union:2>.skipLfs` | `skipLfs?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8301`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8301) |
| `strictKnownMarketplaces[]<union:3>.source` | `source: 'npm'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8303`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8303) |
| `strictKnownMarketplaces[]<union:3>.package` | `package: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8307`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8307) |
| `strictKnownMarketplaces[]<union:3>.version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8311`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8311) |
| `strictKnownMarketplaces[]<union:3>.registry` | `registry?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8315`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8315) |
| `strictKnownMarketplaces[]<union:4>.source` | `source: 'file'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8317`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8317) |
| `strictKnownMarketplaces[]<union:4>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8321`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8321) |
| `strictKnownMarketplaces[]<union:5>.source` | `source: 'directory'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8323`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8323) |
| `strictKnownMarketplaces[]<union:5>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8327`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8327) |
| `strictKnownMarketplaces[]<union:6>.source` | `source: 'skills-dir'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8329`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8329) |
| `strictKnownMarketplaces[]<union:7>.source` | `source: 'hostPattern'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8331`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8331) |
| `strictKnownMarketplaces[]<union:7>.hostPattern` | `hostPattern: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8335`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8335) |
| `strictKnownMarketplaces[]<union:8>.source` | `source: 'pathPattern'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8337`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8337) |
| `strictKnownMarketplaces[]<union:8>.pathPattern` | `pathPattern: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8341`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8341) |
| `strictKnownMarketplaces[]<union:9>.source` | `source: 'settings'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8343`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8343) |
| `strictKnownMarketplaces[]<union:9>.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8347`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8347) |
| `strictKnownMarketplaces[]<union:9>.plugins` | `plugins: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8351`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8351) |
| `strictKnownMarketplaces[]<union:9>.plugins[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8355`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8355) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source` | `source: string \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8359`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8359) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:1>.source` | `source: 'npm'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8360`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8360) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:1>.package` | `package: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8364`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8364) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:1>.version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8368`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8368) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:1>.registry` | `registry?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8372`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8372) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:2>.source` | `source: 'url'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8374`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8374) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:2>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8378`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8378) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:2>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8382`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8382) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:2>.sha` | `sha?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8386`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8386) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:3>.source` | `source: 'github'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8388`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8388) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:3>.repo` | `repo: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8392`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8392) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:3>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8396`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8396) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:3>.sha` | `sha?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8400`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8400) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:4>.source` | `source: 'git-subdir'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8402`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8402) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:4>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8406`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8406) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:4>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8410`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8410) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:4>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8414`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8414) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:4>.sha` | `sha?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8418`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8418) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:5>.source` | `source: 'archive'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8420`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8420) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:5>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8424`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8424) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:5>.sha256` | `sha256?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8428`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8428) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:6>.source` | `source: 'command'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8430`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8430) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:6>.command` | `command: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8434`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8434) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:6>.timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8438`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8438) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:6>.mode` | `mode?: 'copy' \| 'link'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8442`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8442) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:7>.source` | `source: 'unsupported'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8444`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8444) |
| `strictKnownMarketplaces[]<union:9>.plugins[].source<union:7>.error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8445`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8445) |
| `strictKnownMarketplaces[]<union:9>.plugins[].description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8447`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8447) |
| `strictKnownMarketplaces[]<union:9>.plugins[].version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8448`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8448) |
| `strictKnownMarketplaces[]<union:9>.plugins[].strict` | `strict?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8449`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8449) |
| `strictKnownMarketplaces[]<union:9>.plugins[].headers` | `headers?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8453`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8453) |
| `strictKnownMarketplaces[]<union:9>.plugins[].headers.[index]` | `[k: string]: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8454`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8454) |
| `strictKnownMarketplaces[]<union:9>.plugins[].headersHelper` | `headersHelper?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8459`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8459) |
| `strictKnownMarketplaces[]<union:9>.owner` | `owner?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8461`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8461) |
| `strictKnownMarketplaces[]<union:9>.owner.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8465`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8465) |
| `strictKnownMarketplaces[]<union:9>.owner.email` | `email?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8469`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8469) |
| `strictKnownMarketplaces[]<union:9>.owner.url` | `url?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8473`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8473) |
| `allowedMarketplaces` | `allowedMarketplaces?: {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8479`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8479) |
| `allowedMarketplaces[]<union:0>.source` | `source: 'url'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8480`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8480) |
| `allowedMarketplaces[]<union:0>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8484`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8484) |
| `allowedMarketplaces[]<union:0>.headers` | `headers?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8488`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8488) |
| `allowedMarketplaces[]<union:0>.headers.[index]` | `[k: string]: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8489`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8489) |
| `allowedMarketplaces[]<union:0>.headersHelper` | `headersHelper?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8494`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8494) |
| `allowedMarketplaces[]<union:1>.source` | `source: 'github'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8496`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8496) |
| `allowedMarketplaces[]<union:1>.repo` | `repo: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8500`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8500) |
| `allowedMarketplaces[]<union:1>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8504`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8504) |
| `allowedMarketplaces[]<union:1>.path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8508`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8508) |
| `allowedMarketplaces[]<union:1>.sparsePaths` | `sparsePaths?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8512`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8512) |
| `allowedMarketplaces[]<union:1>.skipLfs` | `skipLfs?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8516`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8516) |
| `allowedMarketplaces[]<union:2>.source` | `source: 'git'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8518`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8518) |
| `allowedMarketplaces[]<union:2>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8522`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8522) |
| `allowedMarketplaces[]<union:2>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8526`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8526) |
| `allowedMarketplaces[]<union:2>.path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8530`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8530) |
| `allowedMarketplaces[]<union:2>.sparsePaths` | `sparsePaths?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8534`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8534) |
| `allowedMarketplaces[]<union:2>.skipLfs` | `skipLfs?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8538`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8538) |
| `allowedMarketplaces[]<union:3>.source` | `source: 'npm'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8540`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8540) |
| `allowedMarketplaces[]<union:3>.package` | `package: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8544`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8544) |
| `allowedMarketplaces[]<union:3>.version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8548`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8548) |
| `allowedMarketplaces[]<union:3>.registry` | `registry?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8552`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8552) |
| `allowedMarketplaces[]<union:4>.source` | `source: 'file'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8554`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8554) |
| `allowedMarketplaces[]<union:4>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8558`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8558) |
| `allowedMarketplaces[]<union:5>.source` | `source: 'directory'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8560`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8560) |
| `allowedMarketplaces[]<union:5>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8564`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8564) |
| `allowedMarketplaces[]<union:6>.source` | `source: 'skills-dir'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8566`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8566) |
| `allowedMarketplaces[]<union:7>.source` | `source: 'hostPattern'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8568`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8568) |
| `allowedMarketplaces[]<union:7>.hostPattern` | `hostPattern: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8572`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8572) |
| `allowedMarketplaces[]<union:8>.source` | `source: 'pathPattern'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8574`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8574) |
| `allowedMarketplaces[]<union:8>.pathPattern` | `pathPattern: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8578`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8578) |
| `allowedMarketplaces[]<union:9>.source` | `source: 'settings'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8580`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8580) |
| `allowedMarketplaces[]<union:9>.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8584`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8584) |
| `allowedMarketplaces[]<union:9>.plugins` | `plugins: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8588`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8588) |
| `allowedMarketplaces[]<union:9>.plugins[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8592`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8592) |
| `allowedMarketplaces[]<union:9>.plugins[].source` | `source: string \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8596`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8596) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:1>.source` | `source: 'npm'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8597`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8597) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:1>.package` | `package: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8601`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8601) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:1>.version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8605`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8605) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:1>.registry` | `registry?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8609`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8609) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:2>.source` | `source: 'url'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8611`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8611) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:2>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8615`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8615) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:2>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8619`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8619) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:2>.sha` | `sha?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8623`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8623) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:3>.source` | `source: 'github'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8625`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8625) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:3>.repo` | `repo: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8629`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8629) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:3>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8633`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8633) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:3>.sha` | `sha?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8637`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8637) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:4>.source` | `source: 'git-subdir'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8639`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8639) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:4>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8643`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8643) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:4>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8647`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8647) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:4>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8651`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8651) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:4>.sha` | `sha?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8655`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8655) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:5>.source` | `source: 'archive'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8657`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8657) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:5>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8661`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8661) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:5>.sha256` | `sha256?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8665`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8665) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:6>.source` | `source: 'command'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8667`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8667) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:6>.command` | `command: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8671`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8671) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:6>.timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8675`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8675) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:6>.mode` | `mode?: 'copy' \| 'link'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8679`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8679) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:7>.source` | `source: 'unsupported'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8681`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8681) |
| `allowedMarketplaces[]<union:9>.plugins[].source<union:7>.error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8682`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8682) |
| `allowedMarketplaces[]<union:9>.plugins[].description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8684`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8684) |
| `allowedMarketplaces[]<union:9>.plugins[].version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8685`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8685) |
| `allowedMarketplaces[]<union:9>.plugins[].strict` | `strict?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8686`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8686) |
| `allowedMarketplaces[]<union:9>.plugins[].headers` | `headers?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8690`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8690) |
| `allowedMarketplaces[]<union:9>.plugins[].headers.[index]` | `[k: string]: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8691`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8691) |
| `allowedMarketplaces[]<union:9>.plugins[].headersHelper` | `headersHelper?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8696`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8696) |
| `allowedMarketplaces[]<union:9>.owner` | `owner?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8698`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8698) |
| `allowedMarketplaces[]<union:9>.owner.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8702`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8702) |
| `allowedMarketplaces[]<union:9>.owner.email` | `email?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8706`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8706) |
| `allowedMarketplaces[]<union:9>.owner.url` | `url?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8710`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8710) |
| `blockedMarketplaces` | `blockedMarketplaces?: {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8716`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8716) |
| `blockedMarketplaces[]<union:0>.source` | `source: 'url'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8717`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8717) |
| `blockedMarketplaces[]<union:0>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8721`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8721) |
| `blockedMarketplaces[]<union:0>.headers` | `headers?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8725`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8725) |
| `blockedMarketplaces[]<union:0>.headers.[index]` | `[k: string]: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8726`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8726) |
| `blockedMarketplaces[]<union:0>.headersHelper` | `headersHelper?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8731`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8731) |
| `blockedMarketplaces[]<union:1>.source` | `source: 'github'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8733`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8733) |
| `blockedMarketplaces[]<union:1>.repo` | `repo: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8737`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8737) |
| `blockedMarketplaces[]<union:1>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8741`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8741) |
| `blockedMarketplaces[]<union:1>.path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8745`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8745) |
| `blockedMarketplaces[]<union:1>.sparsePaths` | `sparsePaths?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8749`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8749) |
| `blockedMarketplaces[]<union:1>.skipLfs` | `skipLfs?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8753`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8753) |
| `blockedMarketplaces[]<union:2>.source` | `source: 'git'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8755`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8755) |
| `blockedMarketplaces[]<union:2>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8759`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8759) |
| `blockedMarketplaces[]<union:2>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8763`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8763) |
| `blockedMarketplaces[]<union:2>.path` | `path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8767`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8767) |
| `blockedMarketplaces[]<union:2>.sparsePaths` | `sparsePaths?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8771`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8771) |
| `blockedMarketplaces[]<union:2>.skipLfs` | `skipLfs?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8775`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8775) |
| `blockedMarketplaces[]<union:3>.source` | `source: 'npm'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8777`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8777) |
| `blockedMarketplaces[]<union:3>.package` | `package: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8781`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8781) |
| `blockedMarketplaces[]<union:3>.version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8785`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8785) |
| `blockedMarketplaces[]<union:3>.registry` | `registry?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8789`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8789) |
| `blockedMarketplaces[]<union:4>.source` | `source: 'file'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8791`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8791) |
| `blockedMarketplaces[]<union:4>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8795`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8795) |
| `blockedMarketplaces[]<union:5>.source` | `source: 'directory'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8797`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8797) |
| `blockedMarketplaces[]<union:5>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8801`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8801) |
| `blockedMarketplaces[]<union:6>.source` | `source: 'skills-dir'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8803`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8803) |
| `blockedMarketplaces[]<union:7>.source` | `source: 'hostPattern'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8805`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8805) |
| `blockedMarketplaces[]<union:7>.hostPattern` | `hostPattern: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8809`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8809) |
| `blockedMarketplaces[]<union:8>.source` | `source: 'pathPattern'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8811`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8811) |
| `blockedMarketplaces[]<union:8>.pathPattern` | `pathPattern: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8815`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8815) |
| `blockedMarketplaces[]<union:9>.source` | `source: 'settings'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8817`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8817) |
| `blockedMarketplaces[]<union:9>.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8821`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8821) |
| `blockedMarketplaces[]<union:9>.plugins` | `plugins: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8825`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8825) |
| `blockedMarketplaces[]<union:9>.plugins[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8829`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8829) |
| `blockedMarketplaces[]<union:9>.plugins[].source` | `source: string \| {…} \| {…} \| {…} \| {…} \| {…} \| {…} \| {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8833`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8833) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:1>.source` | `source: 'npm'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8834`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8834) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:1>.package` | `package: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8838`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8838) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:1>.version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8842`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8842) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:1>.registry` | `registry?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8846`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8846) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:2>.source` | `source: 'url'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8848`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8848) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:2>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8852`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8852) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:2>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8856`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8856) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:2>.sha` | `sha?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8860`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8860) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:3>.source` | `source: 'github'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8862`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8862) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:3>.repo` | `repo: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8866`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8866) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:3>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8870`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8870) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:3>.sha` | `sha?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8874`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8874) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:4>.source` | `source: 'git-subdir'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8876`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8876) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:4>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8880`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8880) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:4>.path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8884`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8884) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:4>.ref` | `ref?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8888`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8888) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:4>.sha` | `sha?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8892`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8892) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:5>.source` | `source: 'archive'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8894`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8894) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:5>.url` | `url: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8898`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8898) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:5>.sha256` | `sha256?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8902`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8902) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:6>.source` | `source: 'command'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8904`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8904) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:6>.command` | `command: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8908`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8908) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:6>.timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8912`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8912) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:6>.mode` | `mode?: 'copy' \| 'link'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8916`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8916) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:7>.source` | `source: 'unsupported'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8918`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8918) |
| `blockedMarketplaces[]<union:9>.plugins[].source<union:7>.error` | `error?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8919`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8919) |
| `blockedMarketplaces[]<union:9>.plugins[].description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8921`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8921) |
| `blockedMarketplaces[]<union:9>.plugins[].version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8922`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8922) |
| `blockedMarketplaces[]<union:9>.plugins[].strict` | `strict?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8923`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8923) |
| `blockedMarketplaces[]<union:9>.plugins[].headers` | `headers?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8927`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8927) |
| `blockedMarketplaces[]<union:9>.plugins[].headers.[index]` | `[k: string]: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8928`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8928) |
| `blockedMarketplaces[]<union:9>.plugins[].headersHelper` | `headersHelper?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8933`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8933) |
| `blockedMarketplaces[]<union:9>.owner` | `owner?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8935`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8935) |
| `blockedMarketplaces[]<union:9>.owner.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8939`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8939) |
| `blockedMarketplaces[]<union:9>.owner.email` | `email?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8943`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8943) |
| `blockedMarketplaces[]<union:9>.owner.url` | `url?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8947`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8947) |
| `disableCommandPluginSources` | `disableCommandPluginSources?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8953`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8953) |
| `disableSideloadFlags` | `disableSideloadFlags?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8957`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8957) |
| `pluginSuggestionMarketplaces` | `pluginSuggestionMarketplaces?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8961`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8961) |
| `forceLoginMethod` | `forceLoginMethod?: 'claudeai' \| 'console' \| 'gateway'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8965`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8965) |
| `forceLoginGatewayUrl` | `forceLoginGatewayUrl?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8969`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8969) |
| `gatewayInternalNetworks` | `gatewayInternalNetworks?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8973`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8973) |
| `parentSettingsBehavior` | `parentSettingsBehavior?: 'first-wins' \| 'merge'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8977`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8977) |
| `managedSourcesBehavior` | `managedSourcesBehavior?: 'first-wins' \| 'merge'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8981`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8981) |
| `forceLoginOrgUUID` | `forceLoginOrgUUID?: string \| string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8985`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8985) |
| `allowedProviders` | `allowedProviders?: 'anthropic' \| 'customEndpoint' \| 'bedrock' \| 'vertex' \| 'foundry' \| 'anthropicAws' \| 'mantle' \| 'gateway'[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8989`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8989) |
| `forceRemoteSettingsRefresh` | `forceRemoteSettingsRefresh?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8993`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8993) |
| `otelHeadersHelper` | `otelHeadersHelper?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:8997`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L8997) |
| `outputStyle` | `outputStyle?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9001`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9001) |
| `viewMode` | `viewMode?: 'default' \| 'verbose' \| 'focus'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9005`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9005) |
| `language` | `language?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9009`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9009) |
| `skipWebFetchPreflight` | `skipWebFetchPreflight?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9013`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9013) |
| `sandbox` | `sandbox?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9014`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9014) |
| `sandbox.enabled` | `enabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9018`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9018) |
| `sandbox.failIfUnavailable` | `failIfUnavailable?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9022`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9022) |
| `sandbox.autoAllowBashIfSandboxed` | `autoAllowBashIfSandboxed?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9023`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9023) |
| `sandbox.allowUnsandboxedCommands` | `allowUnsandboxedCommands?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9027`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9027) |
| `sandbox.network` | `network?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9028`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9028) |
| `sandbox.network.allowedDomains` | `allowedDomains?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9032`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9032) |
| `sandbox.network.deniedDomains` | `deniedDomains?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9036`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9036) |
| `sandbox.network.strictAllowlist` | `strictAllowlist?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9040`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9040) |
| `sandbox.network.allowManagedDomainsOnly` | `allowManagedDomainsOnly?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9044`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9044) |
| `sandbox.network.allowUnixSockets` | `allowUnixSockets?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9048`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9048) |
| `sandbox.network.allowAllUnixSockets` | `allowAllUnixSockets?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9052`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9052) |
| `sandbox.network.allowLocalBinding` | `allowLocalBinding?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9056`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9056) |
| `sandbox.network.allowMachLookup` | `allowMachLookup?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9060`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9060) |
| `sandbox.network.httpProxyPort` | `httpProxyPort?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9064`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9064) |
| `sandbox.network.socksProxyPort` | `socksProxyPort?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9068`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9068) |
| `sandbox.network.tlsTerminate` | `tlsTerminate?: {…}` | 类型字段／方法；按签名使用；experimental | [`sdk.d.ts:9072`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9072) |
| `sandbox.network.tlsTerminate.caCertPath` | `caCertPath?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9073`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9073) |
| `sandbox.network.tlsTerminate.caKeyPath` | `caKeyPath?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9074`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9074) |
| `sandbox.filesystem` | `filesystem?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9077`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9077) |
| `sandbox.filesystem.allowWrite` | `allowWrite?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9081`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9081) |
| `sandbox.filesystem.denyWrite` | `denyWrite?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9085`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9085) |
| `sandbox.filesystem.denyRead` | `denyRead?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9089`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9089) |
| `sandbox.filesystem.allowRead` | `allowRead?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9093`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9093) |
| `sandbox.filesystem.allowManagedReadPathsOnly` | `allowManagedReadPathsOnly?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9097`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9097) |
| `sandbox.filesystem.disabled` | `disabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9101`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9101) |
| `sandbox.credentials` | `credentials?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9103`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9103) |
| `sandbox.credentials.files` | `files?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9107`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9107) |
| `sandbox.credentials.files[].path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9111`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9111) |
| `sandbox.credentials.files[].mode` | `mode: 'deny' \| 'mask'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9115`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9115) |
| `sandbox.credentials.files[].extract` | `extract?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9119`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9119) |
| `sandbox.credentials.files[].onExtractNoMatch` | `onExtractNoMatch?: 'warn' \| 'deny' \| 'error'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9123`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9123) |
| `sandbox.credentials.files[].decode` | `decode?: 'jwt'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9127`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9127) |
| `sandbox.credentials.files[].maskClaims` | `maskClaims?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9131`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9131) |
| `sandbox.credentials.files[].maskDuplicates` | `maskDuplicates?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9135`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9135) |
| `sandbox.credentials.files[].injectHosts` | `injectHosts?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9139`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9139) |
| `sandbox.credentials.envVars` | `envVars?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9144`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9144) |
| `sandbox.credentials.envVars[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9148`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9148) |
| `sandbox.credentials.envVars[].mode` | `mode: 'deny' \| 'mask'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9152`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9152) |
| `sandbox.credentials.envVars[].extract` | `extract?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9156`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9156) |
| `sandbox.credentials.envVars[].onExtractNoMatch` | `onExtractNoMatch?: 'warn' \| 'deny' \| 'error'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9160`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9160) |
| `sandbox.credentials.envVars[].decode` | `decode?: 'jwt'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9164`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9164) |
| `sandbox.credentials.envVars[].maskClaims` | `maskClaims?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9168`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9168) |
| `sandbox.credentials.envVars[].injectHosts` | `injectHosts?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9172`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9172) |
| `sandbox.credentials.allowPlaintextInject` | `allowPlaintextInject?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9177`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9177) |
| `sandbox.credentials.awsPairs` | `awsPairs?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9181`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9181) |
| `sandbox.credentials.awsPairs[].accessKeyIdVar` | `accessKeyIdVar: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9185`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9185) |
| `sandbox.credentials.awsPairs[].secretAccessKeyVar` | `secretAccessKeyVar: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9189`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9189) |
| `sandbox.credentials.awsPairs[].sessionTokenVar` | `sessionTokenVar?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9193`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9193) |
| `sandbox.credentials.sigv4` | `sigv4?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9198`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9198) |
| `sandbox.credentials.sigv4.streaming` | `streaming?: 'deny' \| 'passthrough'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9202`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9202) |
| `sandbox.credentials.sigv4.presigned` | `presigned?: 'deny' \| 'passthrough'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9206`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9206) |
| `sandbox.credentials.sigv4.sigv4a` | `sigv4a?: 'deny' \| 'passthrough'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9210`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9210) |
| `sandbox.ignoreViolations` | `ignoreViolations?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9216`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9216) |
| `sandbox.ignoreViolations.[index]` | `[k: string]: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9217`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9217) |
| `sandbox.enableWeakerNestedSandbox` | `enableWeakerNestedSandbox?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9222`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9222) |
| `sandbox.allowNestedUserNamespaces` | `allowNestedUserNamespaces?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9226`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9226) |
| `sandbox.enableWeakerNetworkIsolation` | `enableWeakerNetworkIsolation?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9230`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9230) |
| `sandbox.allowAppleEvents` | `allowAppleEvents?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9234`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9234) |
| `sandbox.excludedCommands` | `excludedCommands?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9238`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9238) |
| `sandbox.ripgrep` | `ripgrep?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9242`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9242) |
| `sandbox.ripgrep.command` | `command: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9243`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9243) |
| `sandbox.ripgrep.args` | `args?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9244`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9244) |
| `sandbox.bwrapPath` | `bwrapPath?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9249`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9249) |
| `sandbox.socatPath` | `socatPath?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9253`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9253) |
| `sandbox.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9254`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9254) |
| `feedbackSurveyRate` | `feedbackSurveyRate?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9259`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9259) |
| `feedbackDrafts` | `feedbackDrafts?: 'notify' \| 'quiet' \| 'off'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9263`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9263) |
| `spinnerTipsEnabled` | `spinnerTipsEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9267`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9267) |
| `spinnerVerbs` | `spinnerVerbs?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9271`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9271) |
| `spinnerVerbs.mode` | `mode: 'append' \| 'replace'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9272`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9272) |
| `spinnerVerbs.verbs` | `verbs: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9273`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9273) |
| `spinnerTipsOverride` | `spinnerTipsOverride?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9278`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9278) |
| `spinnerTipsOverride.excludeDefault` | `excludeDefault?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9279`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9279) |
| `spinnerTipsOverride.tips` | `tips?: string \| {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9280`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9280) |
| `spinnerTipsOverride.tips[]<union:1>.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9281`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9281) |
| `spinnerTipsOverride.tipsFile` | `tipsFile?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9286`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9286) |
| `spinnerTipsOverride.label` | `label?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9290`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9290) |
| `spinnerTipsOverride.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9291`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9291) |
| `syntaxHighlightingDisabled` | `syntaxHighlightingDisabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9296`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9296) |
| `maxProseWidth` | `maxProseWidth?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9300`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9300) |
| `spellcheck` | `spellcheck?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9304`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9304) |
| `spellcheck.enabled` | `enabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9308`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9308) |
| `spellcheck.checker` | `checker?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9312`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9312) |
| `spellcheck.language` | `language?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9316`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9316) |
| `spellcheck.color` | `color?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9320`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9320) |
| `spellcheck.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9321`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9321) |
| `terminalTitleFromRename` | `terminalTitleFromRename?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9326`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9326) |
| `promptCacheTtl` | `promptCacheTtl?: '5m' \| '1h'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9330`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9330) |
| `subagentPromptCacheTtl` | `subagentPromptCacheTtl?: '5m' \| '1h'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9334`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9334) |
| `alwaysThinkingEnabled` | `alwaysThinkingEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9338`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9338) |
| `effortLevel` | `effortLevel?: 'low' \| 'medium' \| 'high' \| 'xhigh'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9342`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9342) |
| `maxEffortLevel` | `maxEffortLevel?: 'low' \| 'medium' \| 'high' \| 'xhigh' \| 'max'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9346`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9346) |
| `modelSettings` | `modelSettings?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9350`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9350) |
| `modelSettings.[index]` | `[k: string]: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9351`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9351) |
| `modelSettings.[index].effortLevel` | `effortLevel?: 'low' \| 'medium' \| 'high' \| 'xhigh'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9355`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9355) |
| `modelSettings.[index].maxEffortLevel` | `maxEffortLevel?: 'low' \| 'medium' \| 'high' \| 'xhigh' \| 'max'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9359`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9359) |
| `modelSettings.[index].autoCompactWindow` | `autoCompactWindow?: 'auto' \| number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9363`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9363) |
| `modelSettings.[index].[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9364`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9364) |
| `ultracode` | `ultracode?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9370`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9370) |
| `autoCompactWindow` | `autoCompactWindow?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9374`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9374) |
| `advisorModel` | `advisorModel?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9378`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9378) |
| `fastMode` | `fastMode?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9382`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9382) |
| `fastModePerSessionOptIn` | `fastModePerSessionOptIn?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9386`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9386) |
| `promptSuggestionEnabled` | `promptSuggestionEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9390`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9390) |
| `emojiCompletionEnabled` | `emojiCompletionEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9394`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9394) |
| `showClearContextOnPlanAccept` | `showClearContextOnPlanAccept?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9399`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9399) |
| `askUserQuestionTimeout` | `askUserQuestionTimeout?: '60s' \| '5m' \| '10m' \| 'never'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9403`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9403) |
| `dialogExpiry` | `dialogExpiry?: '60s' \| '5m' \| '10m' \| 'never'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9407`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9407) |
| `agent` | `agent?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9411`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9411) |
| `companyAnnouncements` | `companyAnnouncements?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9416`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9416) |
| `pluginConfigs` | `pluginConfigs?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9420`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9420) |
| `pluginConfigs.[index]` | `[k: string]: {…} \| {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9421`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9421) |
| `pluginConfigs.[index]<union:0>.mcpServers` | `mcpServers?: {…}` | 本次 MCP 配置。 | [`sdk.d.ts:9425`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9425) |
| `pluginConfigs.[index]<union:0>.mcpServers.[index]` | `[k: string]: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9426`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9426) |
| `pluginConfigs.[index]<union:0>.mcpServers.[index].[index]` | `[k: string]: string \| number \| boolean \| string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9427`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9427) |
| `pluginConfigs.[index]<union:0>.options` | `options?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9433`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9433) |
| `pluginConfigs.[index]<union:0>.options.[index]` | `[k: string]: string \| number \| boolean \| string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9434`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9434) |
| `pluginConfigs.[index]<union:1>.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9437`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9437) |
| `remote` | `remote?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9443`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9443) |
| `remote.defaultEnvironmentId` | `defaultEnvironmentId?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9447`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9447) |
| `autoUpdatesChannel` | `autoUpdatesChannel?: 'latest' \| 'stable' \| 'rc'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9452`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9452) |
| `minimumVersion` | `minimumVersion?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9456`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9456) |
| `requiredMinimumVersion` | `requiredMinimumVersion?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9460`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9460) |
| `requiredMaximumVersion` | `requiredMaximumVersion?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9464`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9464) |
| `plansDirectory` | `plansDirectory?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9468`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9468) |
| `tui` | `tui?: 'default' \| 'fullscreen'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9472`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9472) |
| `voice` | `voice?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9476`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9476) |
| `voice.enabled` | `enabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9477`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9477) |
| `voice.mode` | `mode?: 'hold' \| 'tap'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9481`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9481) |
| `voice.autoSubmit` | `autoSubmit?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9485`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9485) |
| `channelsEnabled` | `channelsEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9490`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9490) |
| `allowedChannelPlugins` | `allowedChannelPlugins?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9494`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9494) |
| `allowedChannelPlugins[].marketplace` | `marketplace: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9495`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9495) |
| `allowedChannelPlugins[].plugin` | `plugin: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9496`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9496) |
| `prefersReducedMotion` | `prefersReducedMotion?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9501`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9501) |
| `timeFormat` | `timeFormat?: 'auto' \| '12-hour' \| '24-hour' \| '24-hour-utc' \| string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9505`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9505) |
| `timeZone` | `timeZone?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9509`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9509) |
| `autoMemoryEnabled` | `autoMemoryEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9517`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9517) |
| `autoMemoryDirectory` | `autoMemoryDirectory?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9521`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9521) |
| `autoDreamEnabled` | `autoDreamEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9525`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9525) |
| `showThinkingSummaries` | `showThinkingSummaries?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9529`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9529) |
| `skipDangerousModePermissionPrompt` | `skipDangerousModePermissionPrompt?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9533`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9533) |
| `disableAutoMode` | `disableAutoMode?: 'disable'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9538`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9538) |
| `sshConfigs` | `sshConfigs?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9543`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9543) |
| `sshConfigs[].id` | `id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9547`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9547) |
| `sshConfigs[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9551`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9551) |
| `sshConfigs[].sshHost` | `sshHost: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9555`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9555) |
| `sshConfigs[].sshPort` | `sshPort?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9559`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9559) |
| `sshConfigs[].sshIdentityFile` | `sshIdentityFile?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9563`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9563) |
| `sshConfigs[].startDirectory` | `startDirectory?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9567`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9567) |
| `sshHostCommands` | `sshHostCommands?: unknown[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9572`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9572) |
| `claudeMd` | `claudeMd?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9576`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9576) |
| `claudeMdExcludes` | `claudeMdExcludes?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9580`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9580) |
| `pluginTrustMessage` | `pluginTrustMessage?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9584`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9584) |
| `theme` | `theme?: 'auto' \| 'dark' \| 'light' \| 'light-daltonized' \| 'dark-daltonized' \| 'light-ansi' \| 'dark-ansi' \| string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9588`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9588) |
| `editorMode` | `editorMode?: 'normal' \| 'vim'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9592`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9592) |
| `keybindingFlavor` | `keybindingFlavor?: 'classic' \| 'readline'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9596`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9596) |
| `vimInsertModeRemaps` | `vimInsertModeRemaps?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9600`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9600) |
| `vimInsertModeRemaps.[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9601`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9601) |
| `verbose` | `verbose?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9606`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9606) |
| `preferredNotifChannel` | `preferredNotifChannel?: 'auto' \| 'iterm2' \| 'terminal_bell' \| 'iterm2_with_bell' \| 'kitty' \| 'ghostty' \| 'notifications_disabled'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9610`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9610) |
| `autoCompactEnabled` | `autoCompactEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9614`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9614) |
| `precomputeCompactionEnabled` | `precomputeCompactionEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9618`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9618) |
| `idleCompaction` | `idleCompaction?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9622`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9622) |
| `switchModelsOnFlag` | `switchModelsOnFlag?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9626`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9626) |
| `autoContinueAtUsageLimit` | `autoContinueAtUsageLimit?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9630`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9630) |
| `autoScrollEnabled` | `autoScrollEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9634`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9634) |
| `wheelScrollAccelerationEnabled` | `wheelScrollAccelerationEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9638`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9638) |
| `fileCheckpointingEnabled` | `fileCheckpointingEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9642`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9642) |
| `showTurnDuration` | `showTurnDuration?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9646`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9646) |
| `showMessageTimestamps` | `showMessageTimestamps?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9650`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9650) |
| `terminalProgressBarEnabled` | `terminalProgressBarEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9654`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9654) |
| `todoFeatureEnabled` | `todoFeatureEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9658`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9658) |
| `teammateMode` | `teammateMode?: 'auto' \| 'tmux' \| 'iterm2' \| 'in-process'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9662`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9662) |
| `remoteControlAtStartup` | `remoteControlAtStartup?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9666`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9666) |
| `isolatePeerMachines` | `isolatePeerMachines?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9671`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9671) |
| `daemonColdStart` | `daemonColdStart?: 'transient' \| 'ask'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9675`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9675) |
| `crossSessionInbound` | `crossSessionInbound?: 'accept' \| 'hold' \| 'refuse'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9679`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9679) |
| `autoUploadSessions` | `autoUploadSessions?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9683`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9683) |
| `inputNeededNotifEnabled` | `inputNeededNotifEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9687`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9687) |
| `agentPushNotifEnabled` | `agentPushNotifEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9691`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9691) |
| `skipAutoPermissionPrompt` | `skipAutoPermissionPrompt?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9695`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9695) |
| `useAutoModeDuringPlan` | `useAutoModeDuringPlan?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9699`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9699) |
| `autoMode` | `autoMode?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9703`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9703) |
| `autoMode.allow` | `allow?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9707`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9707) |
| `autoMode.soft_deny` | `soft_deny?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9711`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9711) |
| `autoMode.hard_deny` | `hard_deny?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9715`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9715) |
| `autoMode.environment` | `environment?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9719`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9719) |
| `autoMode.classifyAllShell` | `classifyAllShell?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9723`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9723) |
| `disableDeepLinkRegistration` | `disableDeepLinkRegistration?: 'disable'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9728`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9728) |
| `voiceEnabled` | `voiceEnabled?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9732`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9732) |
| `defaultView` | `defaultView?: 'chat' \| 'transcript'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9736`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9736) |
| `[index]` | `[k: string]: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9737`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9737) |

<a id="sdk-sdk-d-ts-settingsource-a52b09cd"></a>

### `sdk.d.ts#SettingSource`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:9743`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9743)。

```ts
type SettingSource = 'user' | 'project' | 'local'
```

联合分支：`'user'`、`'project'`、`'local'`。

<a id="sdk-sdk-d-ts-setuphookinput-0e252c0c"></a>

### `sdk.d.ts#SetupHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:9745`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9745)。

```ts
type SetupHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'Setup'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9746`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9746) |
| `<intersection:1>.trigger` | `trigger: 'init' \| 'maintenance'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9747`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9747) |

<a id="sdk-sdk-d-ts-setuphookspecificoutput-985a5c2c"></a>

### `sdk.d.ts#SetupHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:9750`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9750)。

```ts
type SetupHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'Setup'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9751`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9751) |
| `additionalContext` | `additionalContext?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9752`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9752) |

<a id="sdk-sdk-d-ts-slashcommand-debfce6b"></a>

### `sdk.d.ts#SlashCommand`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:9758`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9758)。

```ts
type SlashCommand = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9762`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9762) |
| `description` | `description: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9766`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9766) |
| `argumentHint` | `argumentHint: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9770`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9770) |
| `aliases` | `aliases?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9774`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9774) |
| `builtin` | `builtin?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9778`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9778) |

<a id="sdk-sdk-d-ts-spareprocess-12472bc7"></a>

### `sdk.d.ts#SpareProcess`

运行器／初始化选项。alpha。来源：[`sdk.d.ts:9788`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9788)。

```ts
interface SpareProcess extends AsyncDisposable
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `claim` | `claim(params: {…}): Query` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9827`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9827) |
| `claim.parameter.params.prompt` | `prompt: string \| AsyncIterable<SDKUserMessage>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9828`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9828) |
| `claim.parameter.params.options` | `options: ClaimOptions` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9829`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9829) |
| `claimed` | `readonly claimed: Promise<{…}>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9852`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9852) |
| `claimed<arg:0>.cwd` | `cwd: string` | 运行目录，影响项目配置和历史定位。 | [`sdk.d.ts:9853`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9853) |
| `claimed<arg:0>.sessionId` | `sessionId: string` | 指定 UUID；计划值不是已创建成功的证据。 | [`sdk.d.ts:9854`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9854) |
| `claimed<arg:0>.parkedMs` | `parkedMs?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9855`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9855) |
| `claimed<arg:0>.sdkMcpSettled` | `sdkMcpSettled: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9856`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9856) |
| `exited` | `readonly exited: Promise<void>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9859`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9859) |
| `close` | `close(): void` | 关闭运行器及其资源。 | [`sdk.d.ts:9864`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9864) |

<a id="sdk-sdk-d-ts-spawnedprocess-21d98d21"></a>

### `sdk.d.ts#SpawnedProcess`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:9872`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9872)。

```ts
interface SpawnedProcess
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `stdin` | `stdin: Writable` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9874`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9874) |
| `stdout` | `stdout: Readable` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9876`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9876) |
| `killed` | `readonly killed: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9878`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9878) |
| `exitCode` | `readonly exitCode: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9880`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9880) |
| `signalCode` | `readonly signalCode?: NodeJS.Signals \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9886`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9886) |
| `kill` | `kill(signal: NodeJS.Signals): boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9891`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9891) |
| `on` | `on(event: 'exit', listener: (code: number \| null, signal: NodeJS.Signals \| null) => void): void` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9902`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9902) |
| `on` | `on(event: 'error', listener: (error: Error) => void): void` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9908`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9908) |
| `once` | `once(event: 'exit', listener: (code: number \| null, signal: NodeJS.Signals \| null) => void): void` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9912`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9912) |
| `once` | `once(event: 'error', listener: (error: Error) => void): void` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9913`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9913) |
| `off` | `off(event: 'exit', listener: (code: number \| null, signal: NodeJS.Signals \| null) => void): void` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9917`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9917) |
| `off` | `off(event: 'error', listener: (error: Error) => void): void` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9918`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9918) |

<a id="sdk-sdk-d-ts-spawnoptions-43fbe2b7"></a>

### `sdk.d.ts#SpawnOptions`

运行器／初始化选项。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:9924`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9924)。

```ts
interface SpawnOptions
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `command` | `command: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9926`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9926) |
| `args` | `args: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9928`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9928) |
| `cwd` | `cwd?: string` | 运行目录，影响项目配置和历史定位。 | [`sdk.d.ts:9930`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9930) |
| `env` | `env: {…}` | CLI 环境；凭据不得输出到日志。 | [`sdk.d.ts:9932`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9932) |
| `env.[index]` | `[envVar: string]: string \| undefined` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9933`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9933) |
| `signal` | `signal: AbortSignal` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9957`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9957) |

<a id="sdk-sdk-d-ts-startup-c051b967"></a>

### `sdk.d.ts#startup`

先完成初始化、配置与恢复，后续再提交 prompt。。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:9964`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9964)。

```ts
startup(_params?: {…}): Promise<WarmQuery>
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `.parameter._params.options` | `options?: Options` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9965`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9965) |
| `.parameter._params.initializeTimeoutMs` | `initializeTimeoutMs?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9974`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9974) |

<a id="sdk-sdk-d-ts-stopfailurehookinput-d8c82ce1"></a>

### `sdk.d.ts#StopFailureHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:9982`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9982)。

```ts
type StopFailureHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'StopFailure'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9983`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9983) |
| `<intersection:1>.error` | `error: SDKAssistantMessageError` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9984`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9984) |
| `<intersection:1>.error_details` | `error_details?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9985`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9985) |
| `<intersection:1>.last_assistant_message` | `last_assistant_message?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9986`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9986) |

<a id="sdk-sdk-d-ts-stophookinput-bd997134"></a>

### `sdk.d.ts#StopHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:9989`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9989)。

```ts
type StopHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'Stop'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9990`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9990) |
| `<intersection:1>.stop_hook_active` | `stop_hook_active: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9991`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9991) |
| `<intersection:1>.last_assistant_message` | `last_assistant_message?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9995`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9995) |
| `<intersection:1>.background_tasks` | `background_tasks?: BackgroundTaskSummary[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:9999`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9999) |
| `<intersection:1>.session_crons` | `session_crons?: SessionCronSummary[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10003`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10003) |

<a id="sdk-sdk-d-ts-stophookspecificoutput-35b8197b"></a>

### `sdk.d.ts#StopHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10011`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10011)。

```ts
type StopHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'Stop'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10012`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10012) |
| `additionalContext` | `additionalContext?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10013`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10013) |

<a id="sdk-sdk-d-ts-subagentstarthookinput-e0980d54"></a>

### `sdk.d.ts#SubagentStartHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10016`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10016)。

```ts
type SubagentStartHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'SubagentStart'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10017`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10017) |
| `<intersection:1>.agent_id` | `agent_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10018`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10018) |
| `<intersection:1>.agent_type` | `agent_type: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10019`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10019) |

<a id="sdk-sdk-d-ts-subagentstarthookspecificoutput-48a6224b"></a>

### `sdk.d.ts#SubagentStartHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10022`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10022)。

```ts
type SubagentStartHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'SubagentStart'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10023`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10023) |
| `additionalContext` | `additionalContext?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10024`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10024) |

<a id="sdk-sdk-d-ts-subagentstophookinput-6226c5c1"></a>

### `sdk.d.ts#SubagentStopHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10027`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10027)。

```ts
type SubagentStopHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'SubagentStop'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10028`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10028) |
| `<intersection:1>.stop_hook_active` | `stop_hook_active: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10029`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10029) |
| `<intersection:1>.agent_id` | `agent_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10030`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10030) |
| `<intersection:1>.agent_transcript_path` | `agent_transcript_path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10031`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10031) |
| `<intersection:1>.agent_type` | `agent_type: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10032`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10032) |
| `<intersection:1>.last_assistant_message` | `last_assistant_message?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10036`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10036) |
| `<intersection:1>.background_tasks` | `background_tasks?: BackgroundTaskSummary[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10040`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10040) |
| `<intersection:1>.session_crons` | `session_crons?: SessionCronSummary[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10044`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10044) |

<a id="sdk-sdk-d-ts-subagentstophookspecificoutput-0537598b"></a>

### `sdk.d.ts#SubagentStopHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10052`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10052)。

```ts
type SubagentStopHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'SubagentStop'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10053`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10053) |
| `additionalContext` | `additionalContext?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10054`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10054) |

<a id="sdk-sdk-d-ts-synchookjsonoutput-1ae634b0"></a>

### `sdk.d.ts#SyncHookJSONOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10057`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10057)。

```ts
type SyncHookJSONOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `continue` | `continue?: boolean` | 恢复当前目录最近会话。 | [`sdk.d.ts:10058`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10058) |
| `suppressOutput` | `suppressOutput?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10059`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10059) |
| `stopReason` | `stopReason?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10060`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10060) |
| `decision` | `decision?: 'approve' \| 'block'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10061`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10061) |
| `systemMessage` | `systemMessage?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10062`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10062) |
| `terminalSequence` | `terminalSequence?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10066`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10066) |
| `reason` | `reason?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10067`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10067) |
| `hookSpecificOutput` | `hookSpecificOutput?: PreToolUseHookSpecificOutput \| UserPromptSubmitHookSpecificOutput \| UserPromptExpansionHookSpecificOutput \| SessionStartHookSpecificOutput \| SetupHookSpecificOutput \| PreModelSwitchHookSpecificOutput \| PostModelSwitchHookSpecificOutput \| SubagentStartHookSpecificOutput \| PostToolUseHookSpecificOutput \| PostToolUseFailureHookSpecificOutput \| PostToolBatchHookSpecificOutput \| StopHookSpecificOutput \| SubagentStopHookSpecificOutput \| PermissionDeniedHookSpecificOutput \| NotificationHookSpecificOutput \| PermissionRequestHookSpecificOutput \| ElicitationHookSpecificOutput \| ElicitationResultHookSpecificOutput \| CwdChangedHookSpecificOutput \| FileChangedHookSpecificOutput \| WorktreeCreateHookSpecificOutput \| MessageDisplayHookSpecificOutput` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10070`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10070) |

<a id="sdk-sdk-d-ts-system_prompt_dynamic_boundary-1fd415e6"></a>

### `sdk.d.ts#SYSTEM_PROMPT_DYNAMIC_BOUNDARY`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10082`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10082)。

```ts
const SYSTEM_PROMPT_DYNAMIC_BOUNDARY = "__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__"
```

<a id="sdk-sdk-d-ts-tagsession-f53f3607"></a>

### `sdk.d.ts#tagSession`

设置或清除会话标签。。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10090`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10090)。

```ts
tagSession(_sessionId: string, _tag: string | null, _options?: SessionMutationOptions): Promise<void>
```

<a id="sdk-sdk-d-ts-taskcompletedhookinput-55e38c64"></a>

### `sdk.d.ts#TaskCompletedHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10092`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10092)。

```ts
type TaskCompletedHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'TaskCompleted'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10093`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10093) |
| `<intersection:1>.task_id` | `task_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10094`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10094) |
| `<intersection:1>.task_subject` | `task_subject: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10095`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10095) |
| `<intersection:1>.task_description` | `task_description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10096`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10096) |
| `<intersection:1>.teammate_name` | `teammate_name?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10097`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10097) |
| `<intersection:1>.team_name` | `team_name?: string` | 类型字段／方法；按签名使用；deprecated | [`sdk.d.ts:10101`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10101) |

<a id="sdk-sdk-d-ts-taskcreatedhookinput-b4a2497d"></a>

### `sdk.d.ts#TaskCreatedHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10104`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10104)。

```ts
type TaskCreatedHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'TaskCreated'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10105`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10105) |
| `<intersection:1>.task_id` | `task_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10106`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10106) |
| `<intersection:1>.task_subject` | `task_subject: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10107`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10107) |
| `<intersection:1>.task_description` | `task_description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10108`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10108) |
| `<intersection:1>.teammate_name` | `teammate_name?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10109`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10109) |
| `<intersection:1>.team_name` | `team_name?: string` | 类型字段／方法；按签名使用；deprecated | [`sdk.d.ts:10113`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10113) |

<a id="sdk-sdk-d-ts-teammateidlehookinput-299adffd"></a>

### `sdk.d.ts#TeammateIdleHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10116`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10116)。

```ts
type TeammateIdleHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'TeammateIdle'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10117`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10117) |
| `<intersection:1>.teammate_name` | `teammate_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10118`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10118) |
| `<intersection:1>.team_name` | `team_name: string` | 类型字段／方法；按签名使用；deprecated | [`sdk.d.ts:10122`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10122) |

<a id="sdk-sdk-d-ts-terminalreason-005c31eb"></a>

### `sdk.d.ts#TerminalReason`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10128`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10128)。

```ts
type TerminalReason = 'blocking_limit' | 'rapid_refill_breaker' | 'prompt_too_long' | 'image_error' | 'model_error' | 'api_error' | 'malformed_tool_use_exhausted' | 'aborted_streaming' | 'aborted_tools' | 'stop_hook_prevented' | 'hook_stopped' | 'tool_deferred' | 'max_turns' | 'background_requested' | 'completed' | 'budget_exhausted' | 'structured_output_retry_exhausted' | 'tool_deferred_unavailable' | 'turn_setup_failed'
```

联合分支：`'blocking_limit'`、`'rapid_refill_breaker'`、`'prompt_too_long'`、`'image_error'`、`'model_error'`、`'api_error'`、`'malformed_tool_use_exhausted'`、`'aborted_streaming'`、`'aborted_tools'`、`'stop_hook_prevented'`、`'hook_stopped'`、`'tool_deferred'`、`'max_turns'`、`'background_requested'`、`'completed'`、`'budget_exhausted'`、`'structured_output_retry_exhausted'`、`'tool_deferred_unavailable'`、`'turn_setup_failed'`。

<a id="sdk-sdk-d-ts-thinkingadaptive-91099145"></a>

### `sdk.d.ts#ThinkingAdaptive`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10133`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10133)。

```ts
type ThinkingAdaptive = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'adaptive'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10134`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10134) |
| `display` | `display?: 'summarized' \| 'omitted'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10135`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10135) |

<a id="sdk-sdk-d-ts-thinkingconfig-e1ea4d94"></a>

### `sdk.d.ts#ThinkingConfig`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10141`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10141)。

```ts
type ThinkingConfig = ThinkingAdaptive | ThinkingEnabled | ThinkingDisabled
```

联合分支：`ThinkingAdaptive`、`ThinkingEnabled`、`ThinkingDisabled`。

<a id="sdk-sdk-d-ts-thinkingdisabled-2ffbe2f9"></a>

### `sdk.d.ts#ThinkingDisabled`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10146`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10146)。

```ts
type ThinkingDisabled = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'disabled'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10147`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10147) |

<a id="sdk-sdk-d-ts-thinkingenabled-a57f254b"></a>

### `sdk.d.ts#ThinkingEnabled`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10153`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10153)。

```ts
type ThinkingEnabled = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'enabled'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10154`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10154) |
| `budgetTokens` | `budgetTokens?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10155`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10155) |
| `display` | `display?: 'summarized' \| 'omitted'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10156`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10156) |

<a id="sdk-sdk-d-ts-tool-0b22cef5"></a>

### `sdk.d.ts#tool`

定义 SDK 托管的 MCP 工具及输入校验。。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10159`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10159)。

```ts
tool<Schema extends AnyZodRawShape>(_name: string, _description: string, _inputSchema: Schema, _handler: (args: InferShape<Schema>, extra: unknown) => Promise<CallToolResult>, _extras?: {…}): SdkMcpToolDefinition<Schema>
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `.parameter._extras.annotations` | `annotations?: ToolAnnotations` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10160`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10160) |
| `.parameter._extras.searchHint` | `searchHint?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10161`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10161) |
| `.parameter._extras.alwaysLoad` | `alwaysLoad?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10162`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10162) |

<a id="sdk-sdk-d-ts-toolconfig-89ac4a53"></a>

### `sdk.d.ts#ToolConfig`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10169`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10169)。

```ts
type ToolConfig = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `askUserQuestion` | `askUserQuestion?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10170`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10170) |
| `askUserQuestion.previewFormat` | `previewFormat?: 'markdown' \| 'html'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10181`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10181) |

<a id="sdk-sdk-d-ts-transport-db40561d"></a>

### `sdk.d.ts#Transport`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10191`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10191)。

```ts
interface Transport
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `write` | `write(data: string): void \| Promise<void>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10196`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10196) |
| `close` | `close(): void` | 关闭运行器及其资源。 | [`sdk.d.ts:10201`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10201) |
| `isReady` | `isReady(): boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10205`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10205) |
| `readMessages` | `readMessages(): AsyncGenerator<StdoutMessage, void, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10210`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10210) |
| `expectControlResponse` | `expectControlResponse?(requestId: string): void` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10217`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10217) |
| `markDelivered` | `markDelivered?(message: object): void` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10225`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10225) |
| `endInput` | `endInput(): void` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10229`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10229) |
| `waitForExit` | `waitForExit?(): Promise<void>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10237`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10237) |
| `Symbol.dispose` | `Symbol.dispose?(): void` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10244`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10244) |

<a id="sdk-sdk-d-ts-usage_limit_error_prefixes-868ba6db"></a>

### `sdk.d.ts#USAGE_LIMIT_ERROR_PREFIXES`

公开声明；具体约束按所列类型与源位置核对。alpha。来源：[`sdk.d.ts:10254`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10254)。

```ts
const USAGE_LIMIT_ERROR_PREFIXES = readonly ["You've hit your", "You've reached your", "You're out of usage credits", 'Your org is out of usage · add funds to continue', 'Your org is out of usage · contact your admin', "Your seat type doesn't include usage credits", "Your seat type doesn't include usage", 'Your usage allocation has been disabled by your admin', "Your group's usage limit is set to $0", 'Fable 5 requires usage credits', "You're out of extra usage", "Your seat type doesn't include extra usage"]
```

<a id="sdk-sdk-d-ts-usage_transition_prefixes-b2040176"></a>

### `sdk.d.ts#USAGE_TRANSITION_PREFIXES`

公开声明；具体约束按所列类型与源位置核对。alpha。来源：[`sdk.d.ts:10262`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10262)。

```ts
const USAGE_TRANSITION_PREFIXES = readonly ["You're now using usage credits", "You're now using your usage allocation", 'Now using your usage allocation', 'Now using usage credits', 'Now using credits', "You're now using extra usage", 'Now using extra usage']
```

<a id="sdk-sdk-d-ts-usage_warning_prefixes-08cc851b"></a>

### `sdk.d.ts#USAGE_WARNING_PREFIXES`

公开声明；具体约束按所列类型与源位置核对。alpha。来源：[`sdk.d.ts:10272`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10272)。

```ts
const USAGE_WARNING_PREFIXES = readonly ["You've used", "You're close to"]
```

<a id="sdk-sdk-d-ts-userdialogrequest-dd326f1d"></a>

### `sdk.d.ts#UserDialogRequest`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10280`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10280)。

```ts
type UserDialogRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `dialogKind` | `dialogKind: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10286`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10286) |
| `payload` | `payload: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10288`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10288) |
| `toolUseID` | `toolUseID?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10293`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10293) |

<a id="sdk-sdk-d-ts-userdialogresult-7994b840"></a>

### `sdk.d.ts#UserDialogResult`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10300`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10300)。

```ts
type UserDialogResult = {…} | {…}
```

联合分支：`{…}`、`{…}`。

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<union:0>.behavior` | `behavior: 'completed'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10301`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10301) |
| `<union:0>.result` | `result: unknown` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10302`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10302) |
| `<union:1>.behavior` | `behavior: 'cancelled'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10304`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10304) |

<a id="sdk-sdk-d-ts-userpromptexpansionhookinput-7d96e0c9"></a>

### `sdk.d.ts#UserPromptExpansionHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10307`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10307)。

```ts
type UserPromptExpansionHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'UserPromptExpansion'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10308`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10308) |
| `<intersection:1>.expansion_type` | `expansion_type: 'slash_command' \| 'mcp_prompt'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10309`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10309) |
| `<intersection:1>.command_name` | `command_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10310`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10310) |
| `<intersection:1>.command_args` | `command_args: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10311`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10311) |
| `<intersection:1>.command_source` | `command_source?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10312`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10312) |
| `<intersection:1>.prompt` | `prompt: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10313`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10313) |

<a id="sdk-sdk-d-ts-userpromptexpansionhookspecificoutput-3e0fab8e"></a>

### `sdk.d.ts#UserPromptExpansionHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10316`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10316)。

```ts
type UserPromptExpansionHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'UserPromptExpansion'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10317`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10317) |
| `additionalContext` | `additionalContext?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10318`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10318) |
| `suppressOriginalPrompt` | `suppressOriginalPrompt?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10322`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10322) |

<a id="sdk-sdk-d-ts-userpromptsubmithookinput-da072957"></a>

### `sdk.d.ts#UserPromptSubmitHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10325`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10325)。

```ts
type UserPromptSubmitHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'UserPromptSubmit'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10326`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10326) |
| `<intersection:1>.prompt` | `prompt: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10327`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10327) |
| `<intersection:1>.source` | `source?: 'user' \| 'sdk' \| 'system' \| 'loop_wakeup' \| 'schedule_wakeup' \| 'poll_event'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10331`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10331) |
| `<intersection:1>.session_title` | `session_title?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10332`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10332) |

<a id="sdk-sdk-d-ts-userpromptsubmithookspecificoutput-4a2e0b19"></a>

### `sdk.d.ts#UserPromptSubmitHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10335`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10335)。

```ts
type UserPromptSubmitHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'UserPromptSubmit'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10336`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10336) |
| `additionalContext` | `additionalContext?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10337`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10337) |
| `sessionTitle` | `sessionTitle?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10338`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10338) |
| `suppressOriginalPrompt` | `suppressOriginalPrompt?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10342`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10342) |

<a id="sdk-sdk-d-ts-warmquery-af86b06c"></a>

### `sdk.d.ts#WarmQuery`

运行器／初始化选项。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10351`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10351)。

```ts
interface WarmQuery extends AsyncDisposable
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `query` | `query(prompt: string \| AsyncIterable<SDKUserMessage>): Query` | 创建消息异步流并控制 Agent 运行；本地入口会启动 CLI。 | [`sdk.d.ts:10356`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10356) |
| `close` | `close(): void` | 关闭运行器及其资源。 | [`sdk.d.ts:10361`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10361) |

<a id="sdk-sdk-d-ts-worktreecreatehookinput-cf66fb73"></a>

### `sdk.d.ts#WorktreeCreateHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10364`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10364)。

```ts
type WorktreeCreateHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'WorktreeCreate'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10365`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10365) |
| `<intersection:1>.name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10366`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10366) |

<a id="sdk-sdk-d-ts-worktreecreatehookspecificoutput-01bd895a"></a>

### `sdk.d.ts#WorktreeCreateHookSpecificOutput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10372`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10372)。

```ts
type WorktreeCreateHookSpecificOutput = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `hookEventName` | `hookEventName: 'WorktreeCreate'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10373`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10373) |
| `worktreePath` | `worktreePath: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10374`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10374) |

<a id="sdk-sdk-d-ts-worktreeremovehookinput-1cf4e356"></a>

### `sdk.d.ts#WorktreeRemoveHookInput`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:10377`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10377)。

```ts
type WorktreeRemoveHookInput = BaseHookInput & {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `<intersection:1>.hook_event_name` | `hook_event_name: 'WorktreeRemove'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10378`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10378) |
| `<intersection:1>.worktree_path` | `worktree_path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:10379`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L10379) |

## 本包形状依赖（非导出，禁止当作公共 API）

<a id="sdk-browser-sdk-d-ts-browserqueryoptionsbase-7cfdbc7e"></a>

### `browser-sdk.d.ts#BrowserQueryOptionsBase`

运行器／初始化选项。声明导出（不额外保证 wire 稳定）。来源：[`browser-sdk.d.ts:78`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L78)。

```ts
type BrowserQueryOptionsBase = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `prompt` | `prompt: AsyncIterable<SDKUserMessage>` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:79`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L79) |
| `abortController` | `abortController?: AbortController` | 取消控制。 | [`browser-sdk.d.ts:80`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L80) |
| `canUseTool` | `canUseTool?: CanUseTool` | 工具授权回调。 | [`browser-sdk.d.ts:81`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L81) |
| `hooks` | `hooks?: Partial<Record<HookEvent, HookCallbackMatcher[]>>` | Hook 回调定义。 | [`browser-sdk.d.ts:82`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L82) |
| `mcpServers` | `mcpServers?: Record<string, McpServerConfig>` | 本次 MCP 配置。 | [`browser-sdk.d.ts:83`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L83) |
| `jsonSchema` | `jsonSchema?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:84`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L84) |
| `onElicitation` | `onElicitation?: OnElicitation` | 处理 MCP 信息收集请求。 | [`browser-sdk.d.ts:85`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L85) |
| `onUserDialog` | `onUserDialog?: OnUserDialog` | 处理用户交互。 | [`browser-sdk.d.ts:86`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L86) |
| `promptSuggestions` | `promptSuggestions?: boolean` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:91`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L91) |
| `supportedDialogKinds` | `supportedDialogKinds?: string[]` | 类型字段／方法；按签名使用 | [`browser-sdk.d.ts:98`](../../node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.d.ts#L98) |

<a id="sdk-sdk-d-ts-controlerrorresponse-f9651f4a"></a>

### `sdk.d.ts#ControlErrorResponse`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:403`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L403)。

```ts
type ControlErrorResponse = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'error'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:404`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L404) |
| `request_id` | `request_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:408`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L408) |
| `error` | `error: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:412`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L412) |
| `pending_permission_requests` | `pending_permission_requests?: SDKControlRequest[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:418`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L418) |
| `pending_user_dialog_requests` | `pending_user_dialog_requests?: SDKControlRequest[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:422`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L422) |

<a id="sdk-sdk-d-ts-controlresponse-14f3446a"></a>

### `sdk.d.ts#ControlResponse`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:428`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L428)。

```ts
type ControlResponse = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'success'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:429`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L429) |
| `request_id` | `request_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:433`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L433) |
| `response` | `response?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:437`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L437) |
| `pending_permission_requests` | `pending_permission_requests?: SDKControlRequest[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:441`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L441) |
| `pending_user_dialog_requests` | `pending_user_dialog_requests?: SDKControlRequest[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:445`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L445) |

<a id="sdk-sdk-d-ts-createsdkmcpserveroptions-8636cf57"></a>

### `sdk.d.ts#CreateSdkMcpServerOptions`

MCP 连接、工具或服务定义。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:641`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L641)。

```ts
type CreateSdkMcpServerOptions = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:642`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L642) |
| `version` | `version?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:643`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L643) |
| `instructions` | `instructions?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:650`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L650) |
| `tools` | `tools?: Array<SdkMcpToolDefinition<any>>` | 本次工具集合。 | [`sdk.d.ts:651`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L651) |
| `alwaysLoad` | `alwaysLoad?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:659`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L659) |
| `timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:668`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L668) |

<a id="sdk-sdk-d-ts-sandboxcredentialsconfigschema-83b06db5"></a>

### `sdk.d.ts#SandboxCredentialsConfigSchema`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3456`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3456)。

```ts
const SandboxCredentialsConfigSchema = () => z.ZodOptional<z.ZodObject<{…}, z.core.$strip>>
```

<a id="sdk-sdk-d-ts-sandboxfilesystemconfigschema-570f84bd"></a>

### `sdk.d.ts#SandboxFilesystemConfigSchema`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3521`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3521)。

```ts
const SandboxFilesystemConfigSchema = () => z.ZodOptional<z.ZodObject<{…}, z.core.$strip>>
```

<a id="sdk-sdk-d-ts-sandboxnetworkconfigschema-47f710b1"></a>

### `sdk.d.ts#SandboxNetworkConfigSchema`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3537`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3537)。

```ts
const SandboxNetworkConfigSchema = () => z.ZodOptional<z.ZodObject<{…}, z.core.$strip>>
```

<a id="sdk-sdk-d-ts-sandboxsettingsschema-51867147"></a>

### `sdk.d.ts#SandboxSettingsSchema`

权限／隔离策略。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3559`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3559)。

```ts
const SandboxSettingsSchema = () => z.ZodObject<{…}, z.core.$loose>
```

<a id="sdk-sdk-d-ts-sdkcontrolapplyflagsettingsrequest-b7bf59d8"></a>

### `sdk.d.ts#SDKControlApplyFlagSettingsRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3971`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3971)。

```ts
type SDKControlApplyFlagSettingsRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'apply_flag_settings'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3972`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3972) |
| `settings` | `settings: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3973`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3973) |

<a id="sdk-sdk-d-ts-sdkcontrolbackgroundtasksrequest-39f46f3a"></a>

### `sdk.d.ts#SDKControlBackgroundTasksRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3979`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3979)。

```ts
type SDKControlBackgroundTasksRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'background_tasks'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3980`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3980) |
| `tool_use_id` | `tool_use_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3984`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3984) |

<a id="sdk-sdk-d-ts-sdkcontrolcancelasyncmessagerequest-62d3c63b"></a>

### `sdk.d.ts#SDKControlCancelAsyncMessageRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3990`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3990)。

```ts
type SDKControlCancelAsyncMessageRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'cancel_async_message'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3991`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3991) |
| `message_uuid` | `message_uuid: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3992`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3992) |

<a id="sdk-sdk-d-ts-sdkcontrolcancelrequest-e78907dd"></a>

### `sdk.d.ts#SDKControlCancelRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:3998`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3998)。

```ts
type SDKControlCancelRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'control_cancel_request'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:3999`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L3999) |
| `request_id` | `request_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4003`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4003) |

<a id="sdk-sdk-d-ts-sdkcontrolelicitationrequest-ca243eee"></a>

### `sdk.d.ts#SDKControlElicitationRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4009`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4009)。

```ts
type SDKControlElicitationRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'elicitation'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4010`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4010) |
| `mcp_server_name` | `mcp_server_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4011`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4011) |
| `message` | `message: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4012`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4012) |
| `mode` | `mode?: 'form' \| 'url'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4013`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4013) |
| `url` | `url?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4014`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4014) |
| `elicitation_id` | `elicitation_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4015`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4015) |
| `requested_schema` | `requested_schema?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4016`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4016) |
| `property_order` | `property_order?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4020`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4020) |
| `title` | `title?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4024`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4024) |
| `display_name` | `display_name?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4028`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4028) |
| `description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4032`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4032) |

<a id="sdk-sdk-d-ts-sdkcontrolfilesuggestionsrequest-716e5092"></a>

### `sdk.d.ts#SDKControlFileSuggestionsRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4038`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4038)。

```ts
type SDKControlFileSuggestionsRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'file_suggestions'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4039`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4039) |
| `query` | `query: string` | 创建消息异步流并控制 Agent 运行；本地入口会启动 CLI。 | [`sdk.d.ts:4040`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4040) |

<a id="sdk-sdk-d-ts-sdkcontrolgetbinaryversionrequest-e1e90da8"></a>

### `sdk.d.ts#SDKControlGetBinaryVersionRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4046`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4046)。

```ts
type SDKControlGetBinaryVersionRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'get_binary_version'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4047`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4047) |

<a id="sdk-sdk-d-ts-sdkcontrolgetcontextusagerequest-4243726a"></a>

### `sdk.d.ts#SDKControlGetContextUsageRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4053`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4053)。

```ts
type SDKControlGetContextUsageRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'get_context_usage'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4054`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4054) |
| `detail` | `detail?: 'summary' \| 'full'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4058`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4058) |

<a id="sdk-sdk-d-ts-sdkcontrolgethookslistingrequest-9b0ec0ef"></a>

### `sdk.d.ts#SDKControlGetHooksListingRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4197`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4197)。

```ts
type SDKControlGetHooksListingRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'get_hooks_listing'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4198`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4198) |

<a id="sdk-sdk-d-ts-sdkcontrolgetsessioncostrequest-1729c621"></a>

### `sdk.d.ts#SDKControlGetSessionCostRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4346`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4346)。

```ts
type SDKControlGetSessionCostRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'get_session_cost'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4347`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4347) |

<a id="sdk-sdk-d-ts-sdkcontrolgetsettingsrequest-84c7fb89"></a>

### `sdk.d.ts#SDKControlGetSettingsRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4353`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4353)。

```ts
type SDKControlGetSettingsRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'get_settings'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4354`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4354) |

<a id="sdk-sdk-d-ts-sdkcontrolgettaskoutputrequest-42439f8c"></a>

### `sdk.d.ts#SDKControlGetTaskOutputRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4360`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4360)。

```ts
type SDKControlGetTaskOutputRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'get_task_output'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4361`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4361) |
| `task_id` | `task_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4365`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4365) |

<a id="sdk-sdk-d-ts-sdkcontrolgetusagerequest-604503c5"></a>

### `sdk.d.ts#SDKControlGetUsageRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4389`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4389)。

```ts
type SDKControlGetUsageRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'get_usage'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4390`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4390) |
| `skip_behaviors` | `skip_behaviors?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4394`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4394) |

<a id="sdk-sdk-d-ts-sdkcontrolinitializerequest-f2959845"></a>

### `sdk.d.ts#SDKControlInitializeRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4681`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4681)。

```ts
type SDKControlInitializeRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'initialize'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4682`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4682) |
| `hooks` | `hooks?: Partial<Record<coreTypes.HookEvent, SDKHookCallbackMatcher[]>>` | Hook 回调定义。 | [`sdk.d.ts:4683`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4683) |
| `sdkMcpServers` | `sdkMcpServers?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4684`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4684) |
| `sdkMcpServerConfigs` | `sdkMcpServerConfigs?: Record<string, {…}>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4688`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4688) |
| `sdkMcpServerConfigs<arg:1>.timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4692`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4692) |
| `sdkMcpServerConfigs<arg:1>.tools` | `tools?: coreTypes.McpServerToolPolicy[]` | 本次工具集合。 | [`sdk.d.ts:4698`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4698) |
| `sdkMcpServerManifests` | `sdkMcpServerManifests?: Record<string, {…}>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4703`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4703) |
| `sdkMcpServerManifests<arg:1>.initializeResult` | `initializeResult: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4707`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4707) |
| `sdkMcpServerManifests<arg:1>.toolsListResult` | `toolsListResult?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4711`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4711) |
| `sdkMcpServerManifestsOrigin` | `sdkMcpServerManifestsOrigin?: 'host_per_send'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4716`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4716) |
| `jsonSchema` | `jsonSchema?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4717`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4717) |
| `systemPrompt` | `systemPrompt?: string[]` | 系统提示配置。 | [`sdk.d.ts:4718`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4718) |
| `appendSystemPrompt` | `appendSystemPrompt?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4719`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4719) |
| `systemPromptSnapshot` | `systemPromptSnapshot?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4723`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4723) |
| `planModeInstructions` | `planModeInstructions?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4727`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4727) |
| `toolAliases` | `toolAliases?: Record<string, string>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4732`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4732) |
| `excludeDynamicSections` | `excludeDynamicSections?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4737`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4737) |
| `agents` | `agents?: Record<string, coreTypes.AgentDefinition>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4738`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4738) |
| `title` | `title?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4742`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4742) |
| `skills` | `skills?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4746`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4746) |
| `promptSuggestions` | `promptSuggestions?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4748`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4748) |
| `agentProgressSummaries` | `agentProgressSummaries?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4749`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4749) |
| `forwardSubagentText` | `forwardSubagentText?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4750`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4750) |
| `supportedDialogKinds` | `supportedDialogKinds?: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4754`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4754) |
| `perTaskStopAffordance` | `perTaskStopAffordance?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4759`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4759) |
| `plugins` | `plugins?: coreTypes.SdkPluginConfig[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4765`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4765) |

<a id="sdk-sdk-d-ts-sdkcontrolinterruptrequest-94278460"></a>

### `sdk.d.ts#SDKControlInterruptRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4832`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4832)。

```ts
type SDKControlInterruptRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'interrupt'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4833`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4833) |
| `cancel_queued` | `cancel_queued?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4838`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4838) |

<a id="sdk-sdk-d-ts-sdkcontrollistmodelsrequest-e9f0b47b"></a>

### `sdk.d.ts#SDKControlListModelsRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4865`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4865)。

```ts
type SDKControlListModelsRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'list_models'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4866`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4866) |

<a id="sdk-sdk-d-ts-sdkcontrollistpermissionrulesrequest-9a3d46c2"></a>

### `sdk.d.ts#SDKControlListPermissionRulesRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4872`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4872)。

```ts
type SDKControlListPermissionRulesRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'list_permission_rules'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4873`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4873) |

<a id="sdk-sdk-d-ts-sdkcontrolmcpcallrequest-aebc8d30"></a>

### `sdk.d.ts#SDKControlMcpCallRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4889`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4889)。

```ts
type SDKControlMcpCallRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'mcp_call'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4890`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4890) |
| `tool` | `tool: string` | 定义 SDK 托管的 MCP 工具及输入校验。 | [`sdk.d.ts:4894`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4894) |
| `arguments` | `arguments?: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4898`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4898) |
| `expires_at` | `expires_at?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4902`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4902) |
| `timeout_ms` | `timeout_ms?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4906`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4906) |
| `result_not_for_model` | `result_not_for_model?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4910`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4910) |
| `input_files` | `input_files?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4914`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4914) |
| `input_files[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4918`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4918) |
| `input_files[].lane_path` | `lane_path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4922`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4922) |
| `output_files` | `output_files?: {…}[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4924`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4924) |
| `output_files[].name` | `name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4928`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4928) |
| `output_files[].lane_path` | `lane_path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4932`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4932) |
| `output_files[].if_match` | `if_match?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4936`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4936) |

<a id="sdk-sdk-d-ts-sdkcontrolmcpmessagerequest-5eae0cd7"></a>

### `sdk.d.ts#SDKControlMcpMessageRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4943`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4943)。

```ts
type SDKControlMcpMessageRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'mcp_message'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4944`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4944) |
| `server_name` | `server_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4945`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4945) |
| `message` | `message: JSONRPCMessage` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4949`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4949) |

<a id="sdk-sdk-d-ts-sdkcontrolmcpreadresourcerequest-1292380e"></a>

### `sdk.d.ts#SDKControlMcpReadResourceRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4955`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4955)。

```ts
type SDKControlMcpReadResourceRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'mcp_read_resource'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4956`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4956) |
| `serverName` | `serverName: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4960`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4960) |
| `uri` | `uri: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4964`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4964) |

<a id="sdk-sdk-d-ts-sdkcontrolmcpreconnectrequest-ef6c8eea"></a>

### `sdk.d.ts#SDKControlMcpReconnectRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4989`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4989)。

```ts
type SDKControlMcpReconnectRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'mcp_reconnect'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4990`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4990) |
| `serverName` | `serverName: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4991`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4991) |

<a id="sdk-sdk-d-ts-sdkcontrolmcpsetserversrequest-aa4b4f17"></a>

### `sdk.d.ts#SDKControlMcpSetServersRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:4997`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4997)。

```ts
type SDKControlMcpSetServersRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'mcp_set_servers'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4998`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4998) |
| `servers` | `servers: Record<string, coreTypes.McpServerConfigForProcessTransport>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:4999`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4999) |

<a id="sdk-sdk-d-ts-sdkcontrolmcpstatusrequest-b5a91ab5"></a>

### `sdk.d.ts#SDKControlMcpStatusRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5008`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5008)。

```ts
type SDKControlMcpStatusRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'mcp_status'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5009`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5009) |
| `liveReply` | `liveReply?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5013`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5013) |

<a id="sdk-sdk-d-ts-sdkcontrolmcptogglerequest-91fa99d8"></a>

### `sdk.d.ts#SDKControlMcpToggleRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5019`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5019)。

```ts
type SDKControlMcpToggleRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'mcp_toggle'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5020`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5020) |
| `serverName` | `serverName: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5021`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5021) |
| `enabled` | `enabled: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5022`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5022) |

<a id="sdk-sdk-d-ts-sdkcontrolpermissionrequest-98165162"></a>

### `sdk.d.ts#SDKControlPermissionRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5028`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5028)。

```ts
type SDKControlPermissionRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'can_use_tool'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5029`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5029) |
| `tool_name` | `tool_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5030`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5030) |
| `mcp_server` | `mcp_server?: coreTypes.McpServerProvenance` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5031`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5031) |
| `input` | `input: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5032`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5032) |
| `permission_suggestions` | `permission_suggestions?: coreTypes.PermissionUpdate[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5033`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5033) |
| `blocked_path` | `blocked_path?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5034`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5034) |
| `decision_reason` | `decision_reason?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5038`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5038) |
| `decision_reason_type` | `decision_reason_type?: 'rule' \| 'mode' \| 'subcommandResults' \| 'permissionPromptTool' \| 'hook' \| 'asyncAgent' \| 'sandboxOverride' \| 'workingDir' \| 'safetyCheck' \| 'classifier' \| 'other'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5042`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5042) |
| `classifier_approvable` | `classifier_approvable?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5052`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5052) |
| `suppress_always_allow_rule` | `suppress_always_allow_rule?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5056`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5056) |
| `default_to_no` | `default_to_no?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5060`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5060) |
| `matched_ask_rule` | `matched_ask_rule?: {…}` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5064`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5064) |
| `matched_ask_rule.source` | `source: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5065`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5065) |
| `matched_ask_rule.tool_name` | `tool_name: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5066`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5066) |
| `matched_ask_rule.rule_content` | `rule_content?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5067`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5067) |
| `title` | `title?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5069`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5069) |
| `display_name` | `display_name?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5070`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5070) |
| `tool_use_id` | `tool_use_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5071`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5071) |
| `agent_id` | `agent_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5072`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5072) |
| `description` | `description?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5074`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5074) |
| `requires_user_interaction` | `requires_user_interaction?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5078`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5078) |

<a id="sdk-sdk-d-ts-sdkcontrolreadfilerequest-af0334c8"></a>

### `sdk.d.ts#SDKControlReadFileRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5109`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5109)。

```ts
type SDKControlReadFileRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'read_file'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5110`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5110) |
| `path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5111`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5111) |
| `max_bytes` | `max_bytes?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5112`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5112) |
| `encoding` | `encoding?: 'utf-8' \| 'base64'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5116`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5116) |

<a id="sdk-sdk-d-ts-sdkcontrolregisterreporootrequest-e476220e"></a>

### `sdk.d.ts#SDKControlRegisterRepoRootRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5137`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5137)。

```ts
type SDKControlRegisterRepoRootRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'register_repo_root'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5138`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5138) |
| `directory` | `directory: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5139`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5139) |
| `reload_claude_md` | `reload_claude_md?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5140`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5140) |
| `reload_plugins` | `reload_plugins?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5141`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5141) |
| `reload_skills` | `reload_skills?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5142`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5142) |

<a id="sdk-sdk-d-ts-sdkcontrolreloadoutputstylesrequest-0eeac3af"></a>

### `sdk.d.ts#SDKControlReloadOutputStylesRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5148`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5148)。

```ts
type SDKControlReloadOutputStylesRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'reload_output_styles'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5149`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5149) |

<a id="sdk-sdk-d-ts-sdkcontrolreloadpluginsrequest-42324f01"></a>

### `sdk.d.ts#SDKControlReloadPluginsRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5162`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5162)。

```ts
type SDKControlReloadPluginsRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'reload_plugins'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5163`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5163) |
| `hold_on_cache_impact` | `hold_on_cache_impact?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5167`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5167) |
| `add_plugins` | `add_plugins?: coreTypes.SdkPluginConfig[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5171`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5171) |

<a id="sdk-sdk-d-ts-sdkcontrolreloadskillsrequest-dac1d92b"></a>

### `sdk.d.ts#SDKControlReloadSkillsRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5208`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5208)。

```ts
type SDKControlReloadSkillsRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'reload_skills'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5209`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5209) |

<a id="sdk-sdk-d-ts-sdkcontrolrenamesessionrequest-6e84fd63"></a>

### `sdk.d.ts#SDKControlRenameSessionRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5222`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5222)。

```ts
type SDKControlRenameSessionRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'rename_session'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5223`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5223) |
| `title` | `title: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5224`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5224) |
| `source` | `source?: 'remote' \| 'host'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5228`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5228) |
| `session_id` | `session_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5232`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5232) |

<a id="sdk-sdk-d-ts-sdkcontrolrequestinner-fc58729c"></a>

### `sdk.d.ts#SDKControlRequestInner`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5249`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5249)。

```ts
type SDKControlRequestInner = SDKControlInterruptRequest | SDKControlPermissionRequest | SDKControlInitializeRequest | SDKControlSetPermissionModeRequest | SDKControlSetModelRequest | SDKControlSetMaxThinkingTokensRequest | SDKControlRenameSessionRequest | SDKControlSetColorRequest | SDKControlMcpStatusRequest | SDKControlGetContextUsageRequest | SDKControlGetSessionCostRequest | SDKControlListModelsRequest | SDKControlGetUsageRequest | SDKControlGetBinaryVersionRequest | SDKControlMcpCallRequest | SDKControlFileSuggestionsRequest | SDKHookCallbackRequest | SDKControlMcpMessageRequest | SDKControlRewindFilesRequest | SDKControlCancelAsyncMessageRequest | SDKControlReadFileRequest | SDKControlSeedReadStateRequest | SDKControlMcpSetServersRequest | SDKControlRegisterRepoRootRequest | SDKControlReloadPluginsRequest | SDKControlReloadSkillsRequest | SDKControlReloadOutputStylesRequest | SDKControlMcpReconnectRequest | SDKControlMcpToggleRequest | SDKControlStopTaskRequest | SDKControlBackgroundTasksRequest | SDKControlGetTaskOutputRequest | SDKControlApplyFlagSettingsRequest | SDKControlGetSettingsRequest | SDKControlGetHooksListingRequest | SDKControlUpdateSettingsRequest | SDKControlElicitationRequest | SDKControlRequestUserDialogRequest | SDKControlListPermissionRulesRequest | SDKControlMcpReadResourceRequest
```

联合分支：`SDKControlInterruptRequest`、`SDKControlPermissionRequest`、`SDKControlInitializeRequest`、`SDKControlSetPermissionModeRequest`、`SDKControlSetModelRequest`、`SDKControlSetMaxThinkingTokensRequest`、`SDKControlRenameSessionRequest`、`SDKControlSetColorRequest`、`SDKControlMcpStatusRequest`、`SDKControlGetContextUsageRequest`、`SDKControlGetSessionCostRequest`、`SDKControlListModelsRequest`、`SDKControlGetUsageRequest`、`SDKControlGetBinaryVersionRequest`、`SDKControlMcpCallRequest`、`SDKControlFileSuggestionsRequest`、`SDKHookCallbackRequest`、`SDKControlMcpMessageRequest`、`SDKControlRewindFilesRequest`、`SDKControlCancelAsyncMessageRequest`、`SDKControlReadFileRequest`、`SDKControlSeedReadStateRequest`、`SDKControlMcpSetServersRequest`、`SDKControlRegisterRepoRootRequest`、`SDKControlReloadPluginsRequest`、`SDKControlReloadSkillsRequest`、`SDKControlReloadOutputStylesRequest`、`SDKControlMcpReconnectRequest`、`SDKControlMcpToggleRequest`、`SDKControlStopTaskRequest`、`SDKControlBackgroundTasksRequest`、`SDKControlGetTaskOutputRequest`、`SDKControlApplyFlagSettingsRequest`、`SDKControlGetSettingsRequest`、`SDKControlGetHooksListingRequest`、`SDKControlUpdateSettingsRequest`、`SDKControlElicitationRequest`、`SDKControlRequestUserDialogRequest`、`SDKControlListPermissionRulesRequest`、`SDKControlMcpReadResourceRequest`。

<a id="sdk-sdk-d-ts-sdkcontrolrequestuserdialogrequest-379189a8"></a>

### `sdk.d.ts#SDKControlRequestUserDialogRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5273`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5273)。

```ts
type SDKControlRequestUserDialogRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'request_user_dialog'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5274`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5274) |
| `dialog_kind` | `dialog_kind: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5278`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5278) |
| `payload` | `payload: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5282`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5282) |
| `tool_use_id` | `tool_use_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5283`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5283) |

<a id="sdk-sdk-d-ts-sdkcontrolrewindfilesrequest-c5d631c5"></a>

### `sdk.d.ts#SDKControlRewindFilesRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5300`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5300)。

```ts
type SDKControlRewindFilesRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'rewind_files'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5301`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5301) |
| `user_message_id` | `user_message_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5302`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5302) |
| `dry_run` | `dry_run?: boolean` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5303`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5303) |

<a id="sdk-sdk-d-ts-sdkcontrolseedreadstaterequest-fe2dcdc3"></a>

### `sdk.d.ts#SDKControlSeedReadStateRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5309`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5309)。

```ts
type SDKControlSeedReadStateRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'seed_read_state'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5310`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5310) |
| `path` | `path: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5311`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5311) |
| `mtime` | `mtime: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5312`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5312) |

<a id="sdk-sdk-d-ts-sdkcontrolsetcolorrequest-408cf72c"></a>

### `sdk.d.ts#SDKControlSetColorRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5318`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5318)。

```ts
type SDKControlSetColorRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'set_color'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5319`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5319) |
| `color` | `color: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5320`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5320) |

<a id="sdk-sdk-d-ts-sdkcontrolsetmaxthinkingtokensrequest-992fc204"></a>

### `sdk.d.ts#SDKControlSetMaxThinkingTokensRequest`

消息／控制类型；以判别字段选择分支。experimental。来源：[`sdk.d.ts:5326`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5326)。

```ts
type SDKControlSetMaxThinkingTokensRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'set_max_thinking_tokens'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5327`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5327) |
| `max_thinking_tokens` | `max_thinking_tokens?: number \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5328`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5328) |
| `thinking_display` | `thinking_display?: 'summarized' \| 'omitted' \| 'highlights' \| null` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5329`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5329) |

<a id="sdk-sdk-d-ts-sdkcontrolsetmodelrequest-9ca858dc"></a>

### `sdk.d.ts#SDKControlSetModelRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5335`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5335)。

```ts
type SDKControlSetModelRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'set_model'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5336`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5336) |
| `model` | `model?: string \| null` | 模型名或别名。 | [`sdk.d.ts:5340`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5340) |

<a id="sdk-sdk-d-ts-sdkcontrolsetpermissionmoderequest-cfb34fc0"></a>

### `sdk.d.ts#SDKControlSetPermissionModeRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5348`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5348)。

```ts
type SDKControlSetPermissionModeRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'set_permission_mode'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5349`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5349) |
| `mode` | `mode: coreTypes.PermissionMode` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5353`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5353) |

<a id="sdk-sdk-d-ts-sdkcontrolstoptaskrequest-f1d33ba5"></a>

### `sdk.d.ts#SDKControlStopTaskRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5361`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5361)。

```ts
type SDKControlStopTaskRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'stop_task'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5362`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5362) |
| `task_id` | `task_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5363`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5363) |

<a id="sdk-sdk-d-ts-sdkcontrolupdatesettingsrequest-c51cab5e"></a>

### `sdk.d.ts#SDKControlUpdateSettingsRequest`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5369`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5369)。

```ts
type SDKControlUpdateSettingsRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'update_settings'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5370`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5370) |
| `source` | `source: 'localSettings' \| 'userSettings'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5374`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5374) |
| `settings` | `settings: Record<string, unknown>` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5375`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5375) |

<a id="sdk-sdk-d-ts-sdkhookcallbackmatcher-20ee460b"></a>

### `sdk.d.ts#SDKHookCallbackMatcher`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5437`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5437)。

```ts
type SDKHookCallbackMatcher = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `matcher` | `matcher?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5438`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5438) |
| `hookCallbackIds` | `hookCallbackIds: string[]` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5442`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5442) |
| `timeout` | `timeout?: number` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5443`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5443) |

<a id="sdk-sdk-d-ts-sdkhookcallbackrequest-1ef6c7ca"></a>

### `sdk.d.ts#SDKHookCallbackRequest`

Hook 事件、输入输出或回调契约。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5449`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5449)。

```ts
type SDKHookCallbackRequest = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `subtype` | `subtype: 'hook_callback'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5450`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5450) |
| `callback_id` | `callback_id: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5451`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5451) |
| `input` | `input: coreTypes.HookInput` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5452`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5452) |
| `tool_use_id` | `tool_use_id?: string` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5453`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5453) |

<a id="sdk-sdk-d-ts-sdkkeepalivemessage-5992672f"></a>

### `sdk.d.ts#SDKKeepAliveMessage`

消息／控制类型；以判别字段选择分支。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:5527`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5527)。

```ts
type SDKKeepAliveMessage = {…}
```

| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |
| --- | --- | --- | --- |
| `type` | `type: 'keep_alive'` | 类型字段／方法；按签名使用 | [`sdk.d.ts:5528`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L5528) |

<a id="sdk-sdk-d-ts-stdoutmessage-620e42f3"></a>

### `sdk.d.ts#StdoutMessage`

公开声明；具体约束按所列类型与源位置核对。声明导出（不额外保证 wire 稳定）。来源：[`sdk.d.ts:9980`](../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L9980)。

```ts
type StdoutMessage = coreTypes.SDKMessage | coreTypes.SDKActiveGoalMessage | SDKControlResponse | SDKControlRequest | SDKControlCancelRequest | SDKKeepAliveMessage
```

联合分支：`coreTypes.SDKMessage`、`coreTypes.SDKActiveGoalMessage`、`SDKControlResponse`、`SDKControlRequest`、`SDKControlCancelRequest`、`SDKKeepAliveMessage`。

