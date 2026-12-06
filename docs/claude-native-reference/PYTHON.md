# Python Agent SDK 官方接口档案

生成日期：2026-11-09。来源为当日官方文档快照；本机未安装或执行 Python SDK，因此不是某个已安装 Python 包的导出验收。TypeScript 见 [SDK.md](SDK.md)。

## 范围与规则

- 覆盖 Python 参考页的命名 API/类型章节、声明、参数表、成员表及工具结构；教程代码不是新增 API。
- 工具输入/输出是 CLI 消息约定，官方明确说明它们不作为 Python 类型导出。
- 同名项按所属对象区分；同一字段的声明/表格合并来源。跨章节引用不再定义一次。
- `Transport` 是官方文档公开的低层内部接口，不应当作跨版本稳定API。
- 外部会话存储从独立官方页补充；不得仅凭 TypeScript 名称猜测 Python 对应方法。

## 先选原生能力

| 需求 | 入口 | 设计边界 |
| --- | --- | --- |
| 单次任务 | `query()` | 返回异步消息流 |
| 常驻多轮 | `ClaudeSDKClient` | 负责连接、提交、接收和关闭 |
| 继续已有上下文 | `resume / continue_conversation` | 指定ID与最近会话不同 |
| 历史文件分支 | `fork_session()` | 包含指定记录；不是原地回退 |
| 启动时截断恢复 | `resume + resume_session_at + fork_session` | `resume_drops_turn`校验丢弃范围，不自动撤销校验重试 |
| 文件回滚 | `rewind_files()` | 不是对话回退 |
| 自定义工具 | `tool() + create_sdk_mcp_server()` | 行为提示与权限分开 |
| 外部历史存储 | `session_store` | 按完整有序原生记录保存/恢复 |

官方文档要求 `resume_session_at/resume_drops_turn` 使用 Python SDK ≥ 0.2.137，后者还需 CLI ≥ 2.1.223。Python HookEvent 不等同 TypeScript 全集；`ResultMessage.subtype == "success"` 也不免除 `is_error` 检查。来源：[Python参考](https://code.claude.com/docs/en/agent-sdk/python)、[存储说明](https://code.claude.com/docs/en/agent-sdk/session-storage)。

## Functions

### query

单次调用的异步消息流入口；持续对话需显式恢复或使用客户端。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#query)；快照 `pages/agent-sdk__python.md` 第 45 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `claude_agent_sdk.query` | `async def query( *, prompt: str \| AsyncIterable[dict[str, Any]], options: ClaudeAgentOptions \| None = None, transport: Transport \| None = None ) -> AsyncIterator[Message]` | 提交输入 | 50 |
| `query.prompt` | `str \| AsyncIterable[dict]` | 调用参数 | 62 |
| `query.options` | `ClaudeAgentOptions \| None` | 调用参数 | 63 |
| `query.transport` | `Transport \| None` | 调用参数 | 64 |

### tool

把异步 Python 函数注册为 SDK MCP 工具。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#tool)；快照 `pages/agent-sdk__python.md` 第 90 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `claude_agent_sdk.tool` | `def tool( name: str, description: str, input_schema: type \| dict[str, Any], annotations: ToolAnnotations \| None = None ) -> Callable[[Callable[[Any], Awaitable[dict[str, Any]]]], SdkMcpTool[Any]]` | 函数签名 | 95 |
| `tool.name` | `str` | 调用参数 | 107 |
| `tool.description` | `str` | 调用参数 | 108 |
| `tool.input_schema` | `type \| dict[str, Any]` | 调用参数 | 109 |
| `tool.annotations` | `ToolAnnotations \| None` | 调用参数 | 110 |

### ToolAnnotations

MCP 工具行为提示，不是权限授权。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#toolannotations)；快照 `pages/agent-sdk__python.md` 第 171 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ToolAnnotations.title` | `str \| None` | 默认：None | 181 |
| `ToolAnnotations.readOnlyHint` | `bool \| None` | 默认：False | 182 |
| `ToolAnnotations.destructiveHint` | `bool \| None` | 默认：True | 183 |
| `ToolAnnotations.idempotentHint` | `bool \| None` | 默认：False | 184 |
| `ToolAnnotations.openWorldHint` | `bool \| None` | 默认：True | 185 |
| `ToolAnnotations.maxResultSizeChars` | `int \| None` | 默认：None | 186 |

### create_sdk_mcp_server

将工具组成进程内 MCP 服务。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#create_sdk_mcp_server)；快照 `pages/agent-sdk__python.md` 第 203 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `claude_agent_sdk.create_sdk_mcp_server` | `def create_sdk_mcp_server( name: str, version: str = "1.0.0", tools: list[SdkMcpTool[Any]] \| None = None ) -> McpSdkServerConfig` | 函数签名 | 208 |
| `create_sdk_mcp_server.name` | `str` | 默认：- | 219 |
| `create_sdk_mcp_server.version` | `str` | 默认："1.0.0" | 220 |
| `create_sdk_mcp_server.tools` | `list[SdkMcpTool[Any]] \| None` | 默认：None；工具集合或预设 | 221 |

### list_sessions

枚举会话摘要，支持目录、分页和工作树范围。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#list_sessions)；快照 `pages/agent-sdk__python.md` 第 256 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `claude_agent_sdk.list_sessions` | `def list_sessions( directory: str \| None = None, limit: int \| None = None, offset: int = 0, include_worktrees: bool = True ) -> list[SDKSessionInfo]` | 函数签名 | 261 |
| `list_sessions.directory` | `str \| None` | 默认：None | 273 |
| `list_sessions.limit` | `int \| None` | 默认：None | 274 |
| `list_sessions.offset` | `int` | 默认：0 | 275 |
| `list_sessions.include_worktrees` | `bool` | 默认：True | 276 |

## Returned record types

### SDKSessionInfo

该类型的成员和签名索引。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#return-type-sdksessioninfo)；快照 `pages/agent-sdk__python.md` 第 278 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `SDKSessionInfo.session_id` | `str` | 指定新UUID，与恢复组合受fork限制 | 282 |
| `SDKSessionInfo.summary` | `str` | 类型数据成员 | 283 |
| `SDKSessionInfo.last_modified` | `int` | 类型数据成员 | 284 |
| `SDKSessionInfo.file_size` | `int \| None` | 类型数据成员 | 285 |
| `SDKSessionInfo.custom_title` | `str \| None` | 类型数据成员 | 286 |
| `SDKSessionInfo.first_prompt` | `str \| None` | 类型数据成员 | 287 |
| `SDKSessionInfo.git_branch` | `str \| None` | 类型数据成员 | 288 |
| `SDKSessionInfo.cwd` | `str \| None` | 工作目录 | 289 |
| `SDKSessionInfo.tag` | `str \| None` | 类型数据成员 | 290 |
| `SDKSessionInfo.created_at` | `int \| None` | 类型数据成员 | 291 |

## Functions

### get_session_messages

读取恢复后的有效消息链，不是原始历史全记录。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#get_session_messages)；快照 `pages/agent-sdk__python.md` 第 304 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `claude_agent_sdk.get_session_messages` | `def get_session_messages( session_id: str, directory: str \| None = None, limit: int \| None = None, offset: int = 0 ) -> list[SessionMessage]` | 函数签名 | 309 |
| `get_session_messages.session_id` | `str` | 默认：required；指定新UUID，与恢复组合受fork限制 | 321 |
| `get_session_messages.directory` | `str \| None` | 默认：None | 322 |
| `get_session_messages.limit` | `int \| None` | 默认：None | 323 |
| `get_session_messages.offset` | `int` | 默认：0 | 324 |

## Returned record types

### SessionMessage

该类型的成员和签名索引。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#return-type-sessionmessage)；快照 `pages/agent-sdk__python.md` 第 326 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `SessionMessage.type` | `Literal["user", "assistant"]` | 类型数据成员 | 330 |
| `SessionMessage.uuid` | `str` | 类型数据成员 | 331 |
| `SessionMessage.session_id` | `str` | 指定新UUID，与恢复组合受fork限制 | 332 |
| `SessionMessage.message` | `Any` | 类型数据成员 | 333 |
| `SessionMessage.parent_tool_use_id` | `str \| None` | 类型数据成员 | 334 |
| `SessionMessage.parent_agent_id` | `str \| None` | 类型数据成员 | 335 |

## Functions

### get_session_info

按会话 ID 读取元数据。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#get_session_info)；快照 `pages/agent-sdk__python.md` 第 349 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `claude_agent_sdk.get_session_info` | `def get_session_info( session_id: str, directory: str \| None = None, ) -> SDKSessionInfo \| None` | 函数签名 | 354 |
| `get_session_info.session_id` | `str` | 默认：required；指定新UUID，与恢复组合受fork限制 | 364 |
| `get_session_info.directory` | `str \| None` | 默认：None | 365 |

### rename_session

修改会话标题。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#rename_session)；快照 `pages/agent-sdk__python.md` 第 381 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `claude_agent_sdk.rename_session` | `def rename_session( session_id: str, title: str, directory: str \| None = None, ) -> None` | 函数签名 | 386 |
| `rename_session.session_id` | `str` | 默认：required；指定新UUID，与恢复组合受fork限制 | 397 |
| `rename_session.title` | `str` | 默认：required | 398 |
| `rename_session.directory` | `str \| None` | 默认：None | 399 |

### tag_session

设置或清除会话标签。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#tag_session)；快照 `pages/agent-sdk__python.md` 第 415 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `claude_agent_sdk.tag_session` | `def tag_session( session_id: str, tag: str \| None, directory: str \| None = None, ) -> None` | 函数签名 | 420 |
| `tag_session.session_id` | `str` | 默认：required；指定新UUID，与恢复组合受fork限制 | 431 |
| `tag_session.tag` | `str \| None` | 默认：required | 432 |
| `tag_session.directory` | `str \| None` | 默认：None | 433 |

### fork_session

生成独立会话；up_to_message_id 包含目标记录。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#fork_session)；快照 `pages/agent-sdk__python.md` 第 455 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `claude_agent_sdk.fork_session` | `def fork_session( session_id: str, directory: str \| None = None, up_to_message_id: str \| None = None, title: str \| None = None, ) -> ForkSessionResult` | 恢复时使用新会话ID | 460 |
| `fork_session.session_id` | `str` | 默认：required；指定新UUID，与恢复组合受fork限制 | 472 |
| `fork_session.directory` | `str \| None` | 默认：None | 473 |
| `fork_session.up_to_message_id` | `str \| None` | 默认：None | 474 |
| `fork_session.title` | `str \| None` | 默认：None | 475 |

## Classes

### ClaudeSDKClient

保持连接和会话的异步客户端；适合流式多轮交互。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#claudesdkclient)；快照 `pages/agent-sdk__python.md` 第 500 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ClaudeSDKClient` | `class ClaudeSDKClient:` | 类型声明 | 505 |
| `ClaudeSDKClient.__init__` | `def __init__(self, options: ClaudeAgentOptions \| None = None, transport: Transport \| None = None)`<br>`__init__(options)` | 可调用成员 | 506, 528 |
| `ClaudeSDKClient.connect` | `async def connect(self, prompt: str \| AsyncIterable[dict] \| None = None) -> None`<br>`connect(prompt)` | 建立连接 | 507, 529 |
| `ClaudeSDKClient.query` | `async def query(self, prompt: str \| AsyncIterable[dict], session_id: str = "default") -> None`<br>`query(prompt, session_id)` | 提交输入 | 508, 530 |
| `ClaudeSDKClient.receive_messages` | `async def receive_messages(self) -> AsyncIterator[Message]`<br>`receive_messages()` | 接收全部消息 | 509, 531 |
| `ClaudeSDKClient.receive_response` | `async def receive_response(self) -> AsyncIterator[Message]`<br>`receive_response()` | 接收到本轮结果 | 510, 532 |
| `ClaudeSDKClient.interrupt` | `async def interrupt(self) -> None`<br>`interrupt()` | 请求中断 | 511, 533 |
| `ClaudeSDKClient.set_permission_mode` | `async def set_permission_mode(self, mode: PermissionMode) -> None`<br>`set_permission_mode(mode)` | 修改权限模式 | 512, 534 |
| `ClaudeSDKClient.set_model` | `async def set_model(self, model: str \| None = None) -> None`<br>`set_model(model)` | 修改模型 | 513, 535 |
| `ClaudeSDKClient.rewind_files` | `async def rewind_files(self, user_message_id: str) -> None`<br>`rewind_files(user_message_id)` | 回滚文件，不回退对话 | 514, 536 |
| `ClaudeSDKClient.get_mcp_status` | `async def get_mcp_status(self) -> McpStatusResponse`<br>`get_mcp_status()` | 查询MCP状态 | 515, 537 |
| `ClaudeSDKClient.get_context_usage` | `async def get_context_usage(self) -> ContextUsageResponse`<br>`get_context_usage()` | 查询上下文占用 | 516, 538 |
| `ClaudeSDKClient.reconnect_mcp_server` | `async def reconnect_mcp_server(self, server_name: str) -> None`<br>`reconnect_mcp_server(server_name)` | 重连服务 | 517, 539 |
| `ClaudeSDKClient.toggle_mcp_server` | `async def toggle_mcp_server(self, server_name: str, enabled: bool) -> None`<br>`toggle_mcp_server(server_name, enabled)` | 开关服务 | 518, 540 |
| `ClaudeSDKClient.stop_task` | `async def stop_task(self, task_id: str) -> None`<br>`stop_task(task_id)` | 停止后台任务 | 519, 541 |
| `ClaudeSDKClient.get_server_info` | `async def get_server_info(self) -> dict[str, Any] \| None`<br>`get_server_info()` | 读取初始化信息 | 520, 542 |
| `ClaudeSDKClient.disconnect` | `async def disconnect(self) -> None`<br>`disconnect()` | 关闭连接 | 521, 543 |

## Types

### SdkMcpTool

SDK工具描述和处理器。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#sdkmcptool)；快照 `pages/agent-sdk__python.md` 第 747 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `SdkMcpTool` | `class SdkMcpTool(Generic[T]):` | 类型声明 | 753 |
| `SdkMcpTool.name` | `str` | 类型数据成员 | 754, 763 |
| `SdkMcpTool.description` | `str` | 类型数据成员 | 755, 764 |
| `SdkMcpTool.input_schema` | `type[T] \| dict[str, Any]` | 类型数据成员 | 756, 765 |
| `SdkMcpTool.handler` | `Callable[[T], Awaitable[dict[str, Any]]]` | 类型数据成员 | 757, 766 |
| `SdkMcpTool.annotations` | `ToolAnnotations \| None = None`<br>`ToolAnnotations \| None` | 类型数据成员 | 758, 767 |

### Transport

官方明确标为低层内部 API；跨版本可能变化，不能作为稳定协议承诺。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#transport)；快照 `pages/agent-sdk__python.md` 第 769 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `Transport` | `class Transport(ABC):` | 类型声明 | 783 |
| `Transport.connect` | `async def connect(self) -> None`<br>`connect()` | 建立连接 | 785, 805 |
| `Transport.write` | `async def write(self, data: str) -> None`<br>`write(data)` | 可调用成员 | 788, 806 |
| `Transport.read_messages` | `def read_messages(self) -> AsyncIterator[dict[str, Any]]`<br>`read_messages()` | 可调用成员 | 791, 807 |
| `Transport.close` | `async def close(self) -> None`<br>`close()` | 可调用成员 | 794, 808 |
| `Transport.is_ready` | `def is_ready(self) -> bool`<br>`is_ready()` | 可调用成员 | 797, 809 |
| `Transport.end_input` | `async def end_input(self) -> None`<br>`end_input()` | 可调用成员 | 800, 810 |

### ClaudeAgentOptions

启动与运行配置；字段之间的约束以选定版本官方说明为准。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#claudeagentoptions)；快照 `pages/agent-sdk__python.md` 第 814 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ClaudeAgentOptions` | `class ClaudeAgentOptions:` | 类型声明 | 820 |
| `ClaudeAgentOptions.tools` | `list[str] \| ToolsPreset \| None = None`<br>`list[str] \| ToolsPreset \| None` | 默认：None；工具集合或预设 | 821, 874 |
| `ClaudeAgentOptions.allowed_tools` | `list[str] = field(default_factory=list)`<br>`list[str]` | 默认：[]；自动允许规则，不是唯一可用工具白名单 | 822, 875 |
| `ClaudeAgentOptions.system_prompt` | `str \| SystemPromptPreset \| SystemPromptCustom \| SystemPromptFile \| None = None`<br>`str \| SystemPromptPreset \| SystemPromptCustom \| SystemPromptFile \| None` | 默认：None；系统提示词来源 | 823, 876 |
| `ClaudeAgentOptions.mcp_servers` | `dict[str, McpServerConfig] \| str \| Path = field(default_factory=dict)`<br>`dict[str, McpServerConfig] \| str \| Path` | 默认：{}；MCP服务配置或文件 | 824, 877 |
| `ClaudeAgentOptions.strict_mcp_config` | `bool = False`<br>`bool` | 默认：False；仅用显式MCP配置 | 825, 878 |
| `ClaudeAgentOptions.permission_mode` | `PermissionMode \| None = None`<br>`PermissionMode \| None` | 默认：None；原生权限模式 | 826, 879 |
| `ClaudeAgentOptions.continue_conversation` | `bool = False`<br>`bool` | 默认：False；继续最近会话 | 827, 880 |
| `ClaudeAgentOptions.resume` | `str \| None = None`<br>`str \| None` | 默认：None；恢复指定会话 | 828, 881 |
| `ClaudeAgentOptions.session_id` | `str \| None = None`<br>`str \| None` | 默认：None；指定新UUID，与恢复组合受fork限制 | 829, 882 |
| `ClaudeAgentOptions.max_turns` | `int \| None = None`<br>`int \| None` | 默认：None；代理轮次上限 | 830, 883 |
| `ClaudeAgentOptions.max_budget_usd` | `float \| None = None`<br>`float \| None` | 默认：None；客户端估计美元上限 | 831, 884 |
| `ClaudeAgentOptions.disallowed_tools` | `list[str] = field(default_factory=list)`<br>`list[str]` | 默认：[]；禁止工具或规则 | 832, 885 |
| `ClaudeAgentOptions.model` | `str \| None = None`<br>`str \| None` | 默认：None；主模型 | 833, 887 |
| `ClaudeAgentOptions.fallback_model` | `str \| None = None`<br>`str \| None` | 默认：None；备用模型 | 834, 888 |
| `ClaudeAgentOptions.betas` | `list[SdkBeta] = field(default_factory=list)`<br>`list[SdkBeta]` | 默认：[] | 835, 889 |
| `ClaudeAgentOptions.output_format` | `dict[str, Any] \| None = None`<br>`dict[str, Any] \| None` | 默认：None | 836, 890 |
| `ClaudeAgentOptions.permission_prompt_tool_name` | `str \| None = None`<br>`str \| None` | 默认：None | 837, 891 |
| `ClaudeAgentOptions.cwd` | `str \| Path \| None = None`<br>`str \| Path \| None` | 默认：None；工作目录 | 838, 892 |
| `ClaudeAgentOptions.cli_path` | `str \| Path \| None = None`<br>`str \| Path \| None` | 默认：None；CLI可执行文件 | 839, 893 |
| `ClaudeAgentOptions.settings` | `str \| None = None`<br>`str \| None` | 默认：None；配置文件或JSON | 840, 894 |
| `ClaudeAgentOptions.add_dirs` | `list[str \| Path] = field(default_factory=list)`<br>`list[str \| Path]` | 默认：[]；附加目录 | 841, 895 |
| `ClaudeAgentOptions.env` | `dict[str, str] = field(default_factory=dict)`<br>`dict[str, str]` | 默认：{}；叠加进程环境 | 842, 896 |
| `ClaudeAgentOptions.extra_args` | `dict[str, str \| None] = field(default_factory=dict)`<br>`dict[str, str \| None]` | 默认：{}；附加CLI参数 | 843, 897 |
| `ClaudeAgentOptions.max_buffer_size` | `int \| None = None`<br>`int \| None` | 默认：None；stdout缓冲上限 | 844, 898 |
| `ClaudeAgentOptions.debug_stderr` | `Any = sys.stderr`<br>`Any` | 默认：sys.stderr；已弃用，使用stderr | 845, 899 |
| `ClaudeAgentOptions.stderr` | `Callable[[str], None] \| None = None`<br>`Callable[[str], None] \| None` | 默认：None；错误输出回调 | 846, 900 |
| `ClaudeAgentOptions.can_use_tool` | `CanUseTool \| None = None`<br>`CanUseTool  \| None` | 默认：None；权限决策回调 | 847, 901 |
| `ClaudeAgentOptions.hooks` | `dict[HookEvent, list[HookMatcher]] \| None = None`<br>`dict[HookEvent, list[HookMatcher]] \| None` | 默认：None；Hook配置 | 848, 902 |
| `ClaudeAgentOptions.user` | `str \| None = None`<br>`str \| None` | 默认：None；POSIX执行身份，不自动修改HOME | 849, 903 |
| `ClaudeAgentOptions.include_partial_messages` | `bool = False`<br>`bool` | 默认：False；部分流事件 | 850, 904 |
| `ClaudeAgentOptions.include_hook_events` | `bool = False`<br>`bool` | 默认：False；Hook生命周期事件 | 851, 905 |
| `ClaudeAgentOptions.forward_subagent_text` | `bool = False`<br>`bool` | 默认：False；子Agent内容转发 | 852, 906 |
| `ClaudeAgentOptions.verbatim_prompts` | `bool = False`<br>`bool` | 默认：False；按宿主已组装文本提交 | 853, 907 |
| `ClaudeAgentOptions.fork_session` | `bool = False`<br>`bool` | 默认：False；恢复时使用新会话ID | 854, 908 |
| `ClaudeAgentOptions.resume_session_at` | `str \| None = None`<br>`str \| None` | 默认：None；包含式恢复边界 | 855, 909 |
| `ClaudeAgentOptions.resume_drops_turn` | `str \| None = None`<br>`str \| None` | 默认：None；待丢弃的一轮输入UUID | 856, 910 |
| `ClaudeAgentOptions.agents` | `dict[str, AgentDefinition] \| None = None`<br>`dict[str, AgentDefinition] \| None` | 默认：None；程序化Agent定义 | 857, 911 |
| `ClaudeAgentOptions.setting_sources` | `list[SettingSource] \| None = None`<br>`list[SettingSource] \| None` | 默认：None (CLI defaults: all sources)；配置来源 | 858, 914 |
| `ClaudeAgentOptions.skills` | `list[str] \| Literal["all"] \| None = None`<br>`list[str] \| Literal["all"] \| None` | 默认：None；技能集合 | 859, 915 |
| `ClaudeAgentOptions.sandbox` | `SandboxSettings \| None = None`<br>`SandboxSettings  \| None` | 默认：None；执行隔离 | 860, 913 |
| `ClaudeAgentOptions.plugins` | `list[SdkPluginConfig] = field(default_factory=list)`<br>`list[SdkPluginConfig]` | 默认：[]；本地插件 | 861, 912 |
| `ClaudeAgentOptions.max_thinking_tokens` | `int \| None = None`<br>`int \| None` | 默认：None；已弃用，使用thinking | 862, 916 |
| `ClaudeAgentOptions.thinking` | `ThinkingConfig \| None = None`<br>`ThinkingConfig  \| None` | 默认：None；思考模式 | 863, 917 |
| `ClaudeAgentOptions.effort` | `EffortLevel \| None = None`<br>`EffortLevel  \| None` | 默认：None；思考强度 | 864, 918 |
| `ClaudeAgentOptions.enable_file_checkpointing` | `bool = False`<br>`bool` | 默认：False；启用文件检查点 | 865, 886 |
| `ClaudeAgentOptions.session_store` | `SessionStore \| None = None`<br>`SessionStore  \| None` | 默认：None；外部历史存储 | 866, 919 |
| `ClaudeAgentOptions.session_store_flush` | `SessionStoreFlushMode = "batched"`<br>`Literal["batched", "eager"]` | 默认："batched"；镜像刷写模式 | 867, 920 |
| `ClaudeAgentOptions.load_timeout_ms` | `int = 60_000`<br>`int` | 默认：60000；存储恢复读取超时 | 868, 921 |
| `ClaudeAgentOptions.task_budget` | `TaskBudget \| None = None`<br>`TaskBudget \| None` | 默认：None；API token预算 | 869, 922 |

### OutputFormat

结构化输出格式。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#outputformat)；快照 `pages/agent-sdk__python.md` 第 951 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `OutputFormat.declaration.type` | `"json_schema"` | 工具消息结构字段 | 958 |
| `OutputFormat.declaration.schema` | `{...}` | 工具消息结构字段 | 959 |
| `OutputFormat.type` | `type` | 类型数据成员 | 965 |
| `OutputFormat.schema` | `schema` | 类型数据成员 | 966 |

### SystemPromptPreset

Claude Code 预设系统提示词，可追加内容。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#systempromptpreset)；快照 `pages/agent-sdk__python.md` 第 968 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `SystemPromptPreset` | `class SystemPromptPreset(TypedDict):` | 类型声明 | 973 |
| `SystemPromptPreset.type` | `Literal["preset"]`<br>`type` | 类型数据成员 | 974, 983 |
| `SystemPromptPreset.preset` | `Literal["claude_code"]`<br>`preset` | 类型数据成员 | 975, 984 |
| `SystemPromptPreset.append` | `NotRequired[str]`<br>`append` | 类型数据成员 | 976, 985 |
| `SystemPromptPreset.exclude_dynamic_sections` | `NotRequired[bool]`<br>`exclude_dynamic_sections` | 类型数据成员 | 977, 986 |
| `SystemPromptPreset.snapshot` | `NotRequired[bool]`<br>`snapshot` | 类型数据成员 | 978, 987 |

### SystemPromptCustom

自定义系统提示词及持久化选项。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#systempromptcustom)；快照 `pages/agent-sdk__python.md` 第 989 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `SystemPromptCustom` | `class SystemPromptCustom(TypedDict):` | 类型声明 | 994 |
| `SystemPromptCustom.type` | `Literal["custom"]`<br>`type` | 类型数据成员 | 995, 1002 |
| `SystemPromptCustom.prompt` | `str`<br>`prompt` | 类型数据成员 | 996, 1003 |
| `SystemPromptCustom.snapshot` | `NotRequired[bool]`<br>`snapshot` | 类型数据成员 | 997, 1004 |

### SystemPromptFile

从文件载入系统提示词。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#systempromptfile)；快照 `pages/agent-sdk__python.md` 第 1006 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `SystemPromptFile` | `class SystemPromptFile(TypedDict):` | 类型声明 | 1011 |
| `SystemPromptFile.type` | `Literal["file"]`<br>`type` | 类型数据成员 | 1012, 1018 |
| `SystemPromptFile.path` | `str`<br>`path` | 类型数据成员 | 1013, 1019 |

### SettingSource

配置层级来源；空列表不等于关闭组织策略。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#settingsource)；快照 `pages/agent-sdk__python.md` 第 1021 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `SettingSource` | `SettingSource = Literal["user", "project", "local"]` | 类型联合/枚举 | 1026 |

### AgentDefinition

程序化子 Agent 的提示词、工具、模型及执行选项。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#agentdefinition)；快照 `pages/agent-sdk__python.md` 第 1128 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `AgentDefinition` | `class AgentDefinition:` | 类型声明 | 1134 |
| `AgentDefinition.description` | `str`<br>`description` | 类型数据成员 | 1135, 1152 |
| `AgentDefinition.prompt` | `str`<br>`prompt` | 类型数据成员 | 1136, 1153 |
| `AgentDefinition.tools` | `list[str] \| None = None`<br>`tools` | 工具集合或预设 | 1137, 1154 |
| `AgentDefinition.disallowedTools` | `list[str] \| None = None`<br>`disallowedTools` | 类型数据成员 | 1138, 1155 |
| `AgentDefinition.model` | `str \| None = None`<br>`model` | 主模型 | 1139, 1156 |
| `AgentDefinition.skills` | `list[str] \| None = None`<br>`skills` | 技能集合 | 1140, 1157 |
| `AgentDefinition.memory` | `Literal["user", "project", "local"] \| None = None`<br>`memory` | 类型数据成员 | 1141, 1158 |
| `AgentDefinition.mcpServers` | `list[str \| dict[str, Any]] \| None = None`<br>`mcpServers` | 类型数据成员 | 1142, 1159 |
| `AgentDefinition.initialPrompt` | `str \| None = None`<br>`initialPrompt` | 类型数据成员 | 1143, 1160 |
| `AgentDefinition.maxTurns` | `int \| None = None`<br>`maxTurns` | 类型数据成员 | 1144, 1161 |
| `AgentDefinition.background` | `bool \| None = None`<br>`background` | 类型数据成员 | 1145, 1162 |
| `AgentDefinition.effort` | `EffortLevel \| int \| None = None`<br>`effort` | 思考强度 | 1146, 1163 |
| `AgentDefinition.permissionMode` | `PermissionMode \| None = None`<br>`permissionMode` | 类型数据成员 | 1147, 1164 |

### PermissionMode

权限模式枚举。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#permissionmode)；快照 `pages/agent-sdk__python.md` 第 1170 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `PermissionMode` | `PermissionMode = Literal[ "default", "acceptEdits", "plan", "dontAsk", "bypassPermissions", "auto", ]` | 类型联合/枚举 | 1175 |

### EffortLevel

思考强度枚举，受模型与 CLI 支持范围约束。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#effortlevel)；快照 `pages/agent-sdk__python.md` 第 1185 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `EffortLevel` | `EffortLevel = Literal[ "low", "medium", "high", "xhigh", "max", ]` | 类型联合/枚举 | 1190 |

### CanUseTool

权限流程进入询问分支时调用，不保证每次工具调用都触发。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#canusetool)；快照 `pages/agent-sdk__python.md` 第 1199 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `CanUseTool` | `CanUseTool = Callable[ [str, dict[str, Any], ToolPermissionContext], Awaitable[PermissionResult] ]` | 类型联合/枚举 | 1204 |

### ToolPermissionContext

权限回调上下文。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#toolpermissioncontext)；快照 `pages/agent-sdk__python.md` 第 1226 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ToolPermissionContext` | `class ToolPermissionContext:` | 类型声明 | 1232 |
| `ToolPermissionContext.signal` | `Any \| None = None`<br>`Any \| None` | 类型数据成员 | 1233, 1246 |
| `ToolPermissionContext.suggestions` | `list[PermissionUpdate] = field(default_factory=list)`<br>`list[PermissionUpdate]` | 类型数据成员 | 1234, 1247 |
| `ToolPermissionContext.tool_use_id` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1235, 1248 |
| `ToolPermissionContext.agent_id` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1236, 1249 |
| `ToolPermissionContext.blocked_path` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1237, 1250 |
| `ToolPermissionContext.decision_reason` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1238, 1251 |
| `ToolPermissionContext.title` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1239, 1252 |
| `ToolPermissionContext.display_name` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1240, 1253 |
| `ToolPermissionContext.description` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1241, 1254 |

### PermissionResult

允许或拒绝工具执行的联合结果。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#permissionresult)；快照 `pages/agent-sdk__python.md` 第 1256 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `PermissionResult` | `PermissionResult = PermissionResultAllow \| PermissionResultDeny` | 类型联合/枚举 | 1261 |

### PermissionResultAllow

允许结果及审核后的工具输入。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#permissionresultallow)；快照 `pages/agent-sdk__python.md` 第 1264 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `PermissionResultAllow` | `class PermissionResultAllow:` | 类型声明 | 1270 |
| `PermissionResultAllow.behavior` | `Literal["allow"] = "allow"`<br>`Literal["allow"]` | 默认："allow" | 1271, 1278 |
| `PermissionResultAllow.updated_input` | `dict[str, Any] \| None = None`<br>`dict[str, Any] \| None` | 默认：None | 1272, 1279 |
| `PermissionResultAllow.updated_permissions` | `list[PermissionUpdate] \| None = None`<br>`list[PermissionUpdate] \| None` | 默认：None | 1273, 1280 |

### PermissionResultDeny

拒绝结果及反馈。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#permissionresultdeny)；快照 `pages/agent-sdk__python.md` 第 1284 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `PermissionResultDeny` | `class PermissionResultDeny:` | 类型声明 | 1290 |
| `PermissionResultDeny.behavior` | `Literal["deny"] = "deny"`<br>`Literal["deny"]` | 默认："deny" | 1291, 1298 |
| `PermissionResultDeny.message` | `str = ""`<br>`str` | 默认："" | 1292, 1299 |
| `PermissionResultDeny.interrupt` | `bool = False`<br>`bool` | 默认：False；请求中断 | 1293, 1300 |

### PermissionUpdate

权限规则、范围和模式变更。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#permissionupdate)；快照 `pages/agent-sdk__python.md` 第 1302 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `PermissionUpdate` | `class PermissionUpdate:` | 类型声明 | 1308 |
| `PermissionUpdate.type` | `Literal[ "addRules", "replaceRules", "removeRules", "setMode", "addDirectories", "removeDirectories", ]`<br>`Literal[...]` | 类型数据成员 | 1309, 1328 |
| `PermissionUpdate.rules` | `list[PermissionRuleValue] \| None = None`<br>`list[PermissionRuleValue] \| None` | 类型数据成员 | 1317, 1329 |
| `PermissionUpdate.behavior` | `Literal["allow", "deny", "ask"] \| None = None`<br>`Literal["allow", "deny", "ask"] \| None` | 类型数据成员 | 1318, 1330 |
| `PermissionUpdate.mode` | `PermissionMode \| None = None`<br>`PermissionMode \| None` | 类型数据成员 | 1319, 1331 |
| `PermissionUpdate.directories` | `list[str] \| None = None`<br>`list[str] \| None` | 类型数据成员 | 1320, 1332 |
| `PermissionUpdate.destination` | `( Literal["userSettings", "projectSettings", "localSettings", "session"] \| None ) = None`<br>`Literal[...] \| None` | 类型数据成员 | 1321, 1333 |

### PermissionRuleValue

工具名及规则内容。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#permissionrulevalue)；快照 `pages/agent-sdk__python.md` 第 1335 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `PermissionRuleValue` | `class PermissionRuleValue:` | 类型声明 | 1341 |
| `PermissionRuleValue.tool_name` | `str` | 类型数据成员 | 1342 |
| `PermissionRuleValue.rule_content` | `str \| None = None` | 类型数据成员 | 1343 |

### ToolsPreset

原生工具预设。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#toolspreset)；快照 `pages/agent-sdk__python.md` 第 1346 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ToolsPreset` | `class ToolsPreset(TypedDict):` | 类型声明 | 1351 |
| `ToolsPreset.type` | `Literal["preset"]` | 类型数据成员 | 1352 |
| `ToolsPreset.preset` | `Literal["claude_code"]` | 类型数据成员 | 1353 |

### ThinkingConfig

thinking启用、关闭或自适应配置。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#thinkingconfig)；快照 `pages/agent-sdk__python.md` 第 1356 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ThinkingDisplay` | `ThinkingDisplay = Literal["summarized", "omitted"]` | 类型联合/枚举 | 1361 |
| `ThinkingConfigAdaptive` | `class ThinkingConfigAdaptive(TypedDict):` | 类型声明 | 1364 |
| `ThinkingConfigAdaptive.type` | `Literal["adaptive"]` | 类型数据成员 | 1365 |
| `ThinkingConfigAdaptive.display` | `NotRequired[ThinkingDisplay]` | 类型数据成员 | 1366 |
| `ThinkingConfigEnabled` | `class ThinkingConfigEnabled(TypedDict):` | 类型声明 | 1369 |
| `ThinkingConfigEnabled.type` | `Literal["enabled"]` | 类型数据成员 | 1370 |
| `ThinkingConfigEnabled.budget_tokens` | `int` | 类型数据成员 | 1371 |
| `ThinkingConfigEnabled.display` | `NotRequired[ThinkingDisplay]` | 类型数据成员 | 1372 |
| `ThinkingConfigDisabled` | `class ThinkingConfigDisabled(TypedDict):` | 类型声明 | 1375 |
| `ThinkingConfigDisabled.type` | `Literal["disabled"]` | 类型数据成员 | 1376 |
| `ThinkingConfig` | `ThinkingConfig = ThinkingConfigAdaptive \| ThinkingConfigEnabled \| ThinkingConfigDisabled` | 类型联合/枚举 | 1379 |

### TaskBudget

API token预算，与客户端美元预算不同。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#taskbudget)；快照 `pages/agent-sdk__python.md` 第 1404 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `TaskBudget` | `class TaskBudget(TypedDict):` | 类型声明 | 1409 |
| `TaskBudget.total` | `int` | 类型数据成员 | 1410, 1415 |

### SdkBeta

显式启用的beta标识。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#sdkbeta)；快照 `pages/agent-sdk__python.md` 第 1419 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `SdkBeta` | `SdkBeta = Literal["context-1m-2025-08-07"]` | 类型联合/枚举 | 1424 |

### McpSdkServerConfig

进程内SDK MCP服务引用。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#mcpsdkserverconfig)；快照 `pages/agent-sdk__python.md` 第 1433 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `McpSdkServerConfig` | `class McpSdkServerConfig(TypedDict):` | 类型声明 | 1438 |
| `McpSdkServerConfig.type` | `Literal["sdk"]` | 类型数据成员 | 1439 |
| `McpSdkServerConfig.name` | `str` | 类型数据成员 | 1440 |
| `McpSdkServerConfig.instance` | `Any` | 类型数据成员 | 1441 |

### McpServerConfig

stdio、SSE、HTTP服务配置联合。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#mcpserverconfig)；快照 `pages/agent-sdk__python.md` 第 1444 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `McpServerConfig` | `McpServerConfig = ( McpStdioServerConfig \| McpSSEServerConfig \| McpHttpServerConfig \| McpSdkServerConfig )` | 类型联合/枚举 | 1449 |

### McpStdioServerConfig

子进程命令、参数及环境。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#mcpstdioserverconfig)；快照 `pages/agent-sdk__python.md` 第 1454 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `McpStdioServerConfig` | `class McpStdioServerConfig(TypedDict):` | 类型声明 | 1457 |
| `McpStdioServerConfig.type` | `NotRequired[Literal["stdio"]]` | 类型数据成员 | 1458 |
| `McpStdioServerConfig.command` | `str` | 类型数据成员 | 1459 |
| `McpStdioServerConfig.args` | `NotRequired[list[str]]` | 类型数据成员 | 1460 |
| `McpStdioServerConfig.env` | `NotRequired[dict[str, str]]` | 叠加进程环境 | 1461 |

### McpSSEServerConfig

SSE连接配置。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#mcpsseserverconfig)；快照 `pages/agent-sdk__python.md` 第 1464 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `McpSSEServerConfig` | `class McpSSEServerConfig(TypedDict):` | 类型声明 | 1467 |
| `McpSSEServerConfig.type` | `Literal["sse"]` | 类型数据成员 | 1468 |
| `McpSSEServerConfig.url` | `str` | 类型数据成员 | 1469 |
| `McpSSEServerConfig.headers` | `NotRequired[dict[str, str]]` | 类型数据成员 | 1470 |

### McpHttpServerConfig

HTTP连接配置。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#mcphttpserverconfig)；快照 `pages/agent-sdk__python.md` 第 1473 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `McpHttpServerConfig` | `class McpHttpServerConfig(TypedDict):` | 类型声明 | 1476 |
| `McpHttpServerConfig.type` | `Literal["http"]` | 类型数据成员 | 1477 |
| `McpHttpServerConfig.url` | `str` | 类型数据成员 | 1478 |
| `McpHttpServerConfig.headers` | `NotRequired[dict[str, str]]` | 类型数据成员 | 1479 |

### McpServerStatusConfig

状态回报中的服务配置。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#mcpserverstatusconfig)；快照 `pages/agent-sdk__python.md` 第 1482 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `McpServerStatusConfig` | `McpServerStatusConfig = ( McpStdioServerConfig \| McpSSEServerConfig \| McpHttpServerConfig \| McpSdkServerConfigStatus \| McpClaudeAIProxyServerConfig )` | 类型联合/枚举 | 1487 |

### McpStatusResponse

MCP状态响应。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#mcpstatusresponse)；快照 `pages/agent-sdk__python.md` 第 1498 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `McpStatusResponse` | `class McpStatusResponse(TypedDict):` | 类型声明 | 1503 |
| `McpStatusResponse.mcpServers` | `list[McpServerStatus]` | 类型数据成员 | 1504 |

### McpServerStatus

单个服务连接状态及工具信息。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#mcpserverstatus)；快照 `pages/agent-sdk__python.md` 第 1507 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `McpServerStatus` | `class McpServerStatus(TypedDict):` | 类型声明 | 1512 |
| `McpServerStatus.name` | `str` | 类型数据成员 | 1513, 1524 |
| `McpServerStatus.status` | `McpServerConnectionStatus`<br>`str` | 类型数据成员 | 1514, 1525 |
| `McpServerStatus.serverInfo` | `NotRequired[McpServerInfo]`<br>`dict (optional)` | 类型数据成员 | 1515, 1526 |
| `McpServerStatus.error` | `NotRequired[str]`<br>`str (optional)` | 类型数据成员 | 1516, 1527 |
| `McpServerStatus.config` | `NotRequired[McpServerStatusConfig]`<br>`McpServerStatusConfig (optional)` | 类型数据成员 | 1517, 1528 |
| `McpServerStatus.scope` | `NotRequired[str]`<br>`str (optional)` | 类型数据成员 | 1518, 1529 |
| `McpServerStatus.tools` | `NotRequired[list[McpToolInfo]]`<br>`list (optional)` | 工具集合或预设 | 1519, 1530 |

### ContextUsageResponse

上下文占用分类；可能产生额外token-count请求。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#contextusageresponse)；快照 `pages/agent-sdk__python.md` 第 1532 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ContextUsageResponse` | `class ContextUsageResponse(TypedDict):` | 类型声明 | 1539 |
| `ContextUsageResponse.categories` | `list[ContextUsageCategory]` | 类型数据成员 | 1540 |
| `ContextUsageResponse.totalTokens` | `int` | 类型数据成员 | 1541 |
| `ContextUsageResponse.maxTokens` | `int` | 类型数据成员 | 1542 |
| `ContextUsageResponse.rawMaxTokens` | `int` | 类型数据成员 | 1543 |
| `ContextUsageResponse.percentage` | `float` | 类型数据成员 | 1544 |
| `ContextUsageResponse.model` | `str` | 主模型 | 1545 |
| `ContextUsageResponse.isAutoCompactEnabled` | `bool` | 类型数据成员 | 1546 |
| `ContextUsageResponse.memoryFiles` | `list[dict[str, Any]]` | 类型数据成员 | 1547 |
| `ContextUsageResponse.mcpTools` | `list[dict[str, Any]]` | 类型数据成员 | 1548 |
| `ContextUsageResponse.agents` | `list[dict[str, Any]]` | 程序化Agent定义 | 1549 |
| `ContextUsageResponse.gridRows` | `list[list[dict[str, Any]]]` | 类型数据成员 | 1550 |
| `ContextUsageResponse.autoCompactThreshold` | `NotRequired[int]` | 类型数据成员 | 1551 |
| `ContextUsageResponse.deferredBuiltinTools` | `NotRequired[list[dict[str, Any]]]` | 类型数据成员 | 1552 |
| `ContextUsageResponse.systemTools` | `NotRequired[list[dict[str, Any]]]` | 类型数据成员 | 1553 |
| `ContextUsageResponse.systemPromptSections` | `NotRequired[list[dict[str, Any]]]` | 类型数据成员 | 1554 |
| `ContextUsageResponse.slashCommands` | `NotRequired[dict[str, Any]]` | 类型数据成员 | 1555 |
| `ContextUsageResponse.skills` | `NotRequired[dict[str, Any]]` | 技能集合 | 1556 |
| `ContextUsageResponse.messageBreakdown` | `NotRequired[dict[str, Any]]` | 类型数据成员 | 1557 |
| `ContextUsageResponse.apiUsage` | `NotRequired[dict[str, Any] \| None]` | 类型数据成员 | 1558 |

### SdkPluginConfig

本地插件路径配置。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#sdkpluginconfig)；快照 `pages/agent-sdk__python.md` 第 1563 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `SdkPluginConfig` | `class SdkPluginConfig(TypedDict):` | 类型声明 | 1568 |
| `SdkPluginConfig.type` | `Literal["local"]` | 类型数据成员 | 1569, 1575 |
| `SdkPluginConfig.path` | `str` | 类型数据成员 | 1570, 1576 |

## Message Types

### Message

用户、助手、系统、结果、流事件和任务通知的联合。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#message)；快照 `pages/agent-sdk__python.md` 第 1591 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `Message` | `Message = ( UserMessage \| AssistantMessage \| SystemMessage \| ResultMessage \| StreamEvent \| RateLimitEvent \| ConversationResetMessage )` | 类型联合/枚举 | 1596 |

### UserMessage

用户输入或工具结果载体；user不必然是独立用户轮。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#usermessage)；快照 `pages/agent-sdk__python.md` 第 1607 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `UserMessage` | `class UserMessage:` | 类型声明 | 1613 |
| `UserMessage.content` | `str \| list[ContentBlock]` | 类型数据成员 | 1614, 1623 |
| `UserMessage.uuid` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1615, 1624 |
| `UserMessage.parent_tool_use_id` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1616, 1625 |
| `UserMessage.tool_use_result` | `dict[str, Any] \| None = None`<br>`dict[str, Any] \| None` | 类型数据成员 | 1617, 1626 |
| `UserMessage.origin` | `MessageOrigin \| None = None`<br>`MessageOrigin \| None` | 类型数据成员 | 1618, 1627 |

### AssistantMessage

助手内容与关联信息。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#assistantmessage)；快照 `pages/agent-sdk__python.md` 第 1633 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `AssistantMessage` | `class AssistantMessage:` | 类型声明 | 1639 |
| `AssistantMessage.content` | `list[ContentBlock]` | 类型数据成员 | 1640, 1653 |
| `AssistantMessage.model` | `str` | 主模型 | 1641, 1654 |
| `AssistantMessage.parent_tool_use_id` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1642, 1655 |
| `AssistantMessage.error` | `AssistantMessageError \| None = None`<br>`AssistantMessageError  \| None` | 类型数据成员 | 1643, 1656 |
| `AssistantMessage.usage` | `dict[str, Any] \| None = None`<br>`dict[str, Any] \| None` | 类型数据成员 | 1644, 1657 |
| `AssistantMessage.message_id` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1645, 1658 |
| `AssistantMessage.stop_reason` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1646, 1659 |
| `AssistantMessage.session_id` | `str \| None = None`<br>`str \| None` | 指定新UUID，与恢复组合受fork限制 | 1647, 1660 |
| `AssistantMessage.uuid` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1648, 1661 |

### AssistantMessageError

助手消息级错误枚举。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#assistantmessageerror)；快照 `pages/agent-sdk__python.md` 第 1663 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `AssistantMessageError` | `AssistantMessageError = Literal[ "authentication_failed", "billing_error", "rate_limit", "invalid_request", "server_error", "unknown", ]` | 类型联合/枚举 | 1668 |

### SystemMessage

系统事件，subtype决定data含义。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#systemmessage)；快照 `pages/agent-sdk__python.md` 第 1680 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `SystemMessage` | `class SystemMessage:` | 类型声明 | 1686 |
| `SystemMessage.subtype` | `str` | 类型数据成员 | 1687 |
| `SystemMessage.data` | `dict[str, Any]` | 类型数据成员 | 1688 |

### ResultMessage

执行终态；success仍要检查is_error和stop_reason。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#resultmessage)；快照 `pages/agent-sdk__python.md` 第 1693 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ResultMessage` | `class ResultMessage:` | 类型声明 | 1699 |
| `ResultMessage.subtype` | `str` | 类型数据成员 | 1700 |
| `ResultMessage.duration_ms` | `int` | 类型数据成员 | 1701 |
| `ResultMessage.duration_api_ms` | `int` | 类型数据成员 | 1702 |
| `ResultMessage.is_error` | `bool` | 类型数据成员 | 1703 |
| `ResultMessage.num_turns` | `int` | 类型数据成员 | 1704 |
| `ResultMessage.session_id` | `str` | 指定新UUID，与恢复组合受fork限制 | 1705 |
| `ResultMessage.stop_reason` | `str \| None = None` | 类型数据成员 | 1706 |
| `ResultMessage.total_cost_usd` | `float \| None = None` | 类型数据成员 | 1707 |
| `ResultMessage.usage` | `dict[str, Any] \| None = None` | 类型数据成员 | 1708 |
| `ResultMessage.result` | `str \| None = None` | 类型数据成员 | 1709 |
| `ResultMessage.structured_output` | `Any = None` | 类型数据成员 | 1710 |
| `ResultMessage.model_usage` | `dict[str, ModelUsage] \| None = None` | 类型数据成员 | 1711 |
| `ResultMessage.permission_denials` | `list[Any] \| None = None` | 类型数据成员 | 1712 |
| `ResultMessage.deferred_tool_use` | `DeferredToolUse \| None = None` | 类型数据成员 | 1713 |
| `ResultMessage.errors` | `list[str] \| None = None` | 类型数据成员 | 1714 |
| `ResultMessage.api_error_status` | `int \| None = None` | 类型数据成员 | 1715 |
| `ResultMessage.uuid` | `str \| None = None` | 类型数据成员 | 1716 |
| `ResultMessage.terminal_reason` | `str \| None = None` | 类型数据成员 | 1717 |
| `ResultMessage.origin` | `MessageOrigin \| None = None` | 类型数据成员 | 1718 |

### StreamEvent

部分流输出，不是完整回复或成功凭证。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#streamevent)；快照 `pages/agent-sdk__python.md` 第 1769 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `StreamEvent` | `class StreamEvent:` | 类型声明 | 1775 |
| `StreamEvent.uuid` | `str` | 类型数据成员 | 1776, 1784 |
| `StreamEvent.session_id` | `str` | 指定新UUID，与恢复组合受fork限制 | 1777, 1785 |
| `StreamEvent.event` | `dict[str, Any]` | 类型数据成员 | 1778, 1786 |
| `StreamEvent.parent_tool_use_id` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1779, 1787 |

### RateLimitEvent

额度/限流事件。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#ratelimitevent)；快照 `pages/agent-sdk__python.md` 第 1789 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `RateLimitEvent` | `class RateLimitEvent:` | 类型声明 | 1795 |
| `RateLimitEvent.rate_limit_info` | `RateLimitInfo` | 类型数据成员 | 1796, 1803 |
| `RateLimitEvent.uuid` | `str` | 类型数据成员 | 1797, 1804 |
| `RateLimitEvent.session_id` | `str` | 指定新UUID，与恢复组合受fork限制 | 1798, 1805 |

### RateLimitInfo

限流分类和窗口。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#ratelimitinfo)；快照 `pages/agent-sdk__python.md` 第 1807 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `RateLimitStatus` | `RateLimitStatus = Literal["allowed", "allowed_warning", "rejected"]` | 类型联合/枚举 | 1812 |
| `RateLimitType` | `RateLimitType = Literal[ "five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "overage" ]` | 类型联合/枚举 | 1813 |
| `RateLimitInfo` | `class RateLimitInfo:` | 类型声明 | 1819 |
| `RateLimitInfo.status` | `RateLimitStatus` | 类型数据成员 | 1820, 1832 |
| `RateLimitInfo.resets_at` | `int \| None = None`<br>`int \| None` | 类型数据成员 | 1821, 1833 |
| `RateLimitInfo.rate_limit_type` | `RateLimitType \| None = None`<br>`RateLimitType \| None` | 类型数据成员 | 1822, 1834 |
| `RateLimitInfo.utilization` | `float \| None = None`<br>`float \| None` | 类型数据成员 | 1823, 1835 |
| `RateLimitInfo.overage_status` | `RateLimitStatus \| None = None`<br>`RateLimitStatus \| None` | 类型数据成员 | 1824, 1836 |
| `RateLimitInfo.overage_resets_at` | `int \| None = None`<br>`int \| None` | 类型数据成员 | 1825, 1837 |
| `RateLimitInfo.overage_disabled_reason` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1826, 1838 |
| `RateLimitInfo.raw` | `dict[str, Any] = field(default_factory=dict)`<br>`dict[str, Any]` | 类型数据成员 | 1827, 1839 |

### ConversationResetMessage

会话重置通知。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#conversationresetmessage)；快照 `pages/agent-sdk__python.md` 第 1841 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ConversationResetMessage` | `class ConversationResetMessage:` | 类型声明 | 1847 |
| `ConversationResetMessage.new_conversation_id` | `str` | 类型数据成员 | 1848, 1855 |
| `ConversationResetMessage.uuid` | `str` | 类型数据成员 | 1849, 1856 |
| `ConversationResetMessage.session_id` | `str` | 指定新UUID，与恢复组合受fork限制 | 1850, 1857 |

### TaskStartedMessage

后台任务启动。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#taskstartedmessage)；快照 `pages/agent-sdk__python.md` 第 1859 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `TaskStartedMessage` | `class TaskStartedMessage(SystemMessage):` | 类型声明 | 1865 |
| `TaskStartedMessage.task_id` | `str` | 类型数据成员 | 1866, 1876 |
| `TaskStartedMessage.description` | `str` | 类型数据成员 | 1867, 1877 |
| `TaskStartedMessage.uuid` | `str` | 类型数据成员 | 1868, 1878 |
| `TaskStartedMessage.session_id` | `str` | 指定新UUID，与恢复组合受fork限制 | 1869, 1879 |
| `TaskStartedMessage.tool_use_id` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1870, 1880 |
| `TaskStartedMessage.task_type` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1871, 1881 |

### TaskUsage

任务用量。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#taskusage)；快照 `pages/agent-sdk__python.md` 第 1883 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `TaskUsage` | `class TaskUsage(TypedDict):` | 类型声明 | 1888 |
| `TaskUsage.total_tokens` | `int` | 类型数据成员 | 1889 |
| `TaskUsage.tool_uses` | `int` | 类型数据成员 | 1890 |
| `TaskUsage.duration_ms` | `int` | 类型数据成员 | 1891 |

### TaskProgressMessage

后台任务进度。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#taskprogressmessage)；快照 `pages/agent-sdk__python.md` 第 1894 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `TaskProgressMessage` | `class TaskProgressMessage(SystemMessage):` | 类型声明 | 1900 |
| `TaskProgressMessage.task_id` | `str` | 类型数据成员 | 1901, 1912 |
| `TaskProgressMessage.description` | `str` | 类型数据成员 | 1902, 1913 |
| `TaskProgressMessage.usage` | `TaskUsage` | 类型数据成员 | 1903, 1914 |
| `TaskProgressMessage.uuid` | `str` | 类型数据成员 | 1904, 1915 |
| `TaskProgressMessage.session_id` | `str` | 指定新UUID，与恢复组合受fork限制 | 1905, 1916 |
| `TaskProgressMessage.tool_use_id` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1906, 1917 |
| `TaskProgressMessage.last_tool_name` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1907, 1918 |

### TaskNotificationMessage

后台任务完成、失败或停止。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#tasknotificationmessage)；快照 `pages/agent-sdk__python.md` 第 1920 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `TaskNotificationMessage` | `class TaskNotificationMessage(SystemMessage):` | 类型声明 | 1926 |
| `TaskNotificationMessage.task_id` | `str` | 类型数据成员 | 1927, 1939 |
| `TaskNotificationMessage.status` | `TaskNotificationStatus` | 类型数据成员 | 1928, 1940 |
| `TaskNotificationMessage.output_file` | `str` | 类型数据成员 | 1929, 1941 |
| `TaskNotificationMessage.summary` | `str` | 类型数据成员 | 1930, 1942 |
| `TaskNotificationMessage.uuid` | `str` | 类型数据成员 | 1931, 1943 |
| `TaskNotificationMessage.session_id` | `str` | 指定新UUID，与恢复组合受fork限制 | 1932, 1944 |
| `TaskNotificationMessage.tool_use_id` | `str \| None = None`<br>`str \| None` | 类型数据成员 | 1933, 1945 |
| `TaskNotificationMessage.usage` | `TaskUsage \| None = None`<br>`TaskUsage \| None` | 类型数据成员 | 1934, 1946 |

## Content Block Types

### ContentBlock

文本、thinking、工具调用及结果联合。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#contentblock)；快照 `pages/agent-sdk__python.md` 第 1954 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ContentBlock` | `ContentBlock = ( TextBlock \| ThinkingBlock \| ToolUseBlock \| ToolResultBlock \| ServerToolUseBlock \| ServerToolResultBlock )` | 类型联合/枚举 | 1959 |

### TextBlock

文本内容块。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#textblock)；快照 `pages/agent-sdk__python.md` 第 1969 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `TextBlock` | `class TextBlock:` | 类型声明 | 1975 |
| `TextBlock.text` | `str` | 类型数据成员 | 1976 |

### ThinkingBlock

推理文本与签名。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#thinkingblock)；快照 `pages/agent-sdk__python.md` 第 1979 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ThinkingBlock` | `class ThinkingBlock:` | 类型声明 | 1985 |
| `ThinkingBlock.thinking` | `str` | 思考模式 | 1986 |
| `ThinkingBlock.signature` | `str` | 类型数据成员 | 1987 |

### ToolUseBlock

工具调用ID、名称和输入。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#tooluseblock)；快照 `pages/agent-sdk__python.md` 第 1990 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ToolUseBlock` | `class ToolUseBlock:` | 类型声明 | 1996 |
| `ToolUseBlock.id` | `str` | 类型数据成员 | 1997 |
| `ToolUseBlock.name` | `str` | 类型数据成员 | 1998 |
| `ToolUseBlock.input` | `dict[str, Any]` | 类型数据成员 | 1999 |

### ToolResultBlock

工具调用结果或错误。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#toolresultblock)；快照 `pages/agent-sdk__python.md` 第 2002 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ToolResultBlock` | `class ToolResultBlock:` | 类型声明 | 2008 |
| `ToolResultBlock.tool_use_id` | `str` | 类型数据成员 | 2009 |
| `ToolResultBlock.content` | `str \| list[dict[str, Any]] \| None = None` | 类型数据成员 | 2010 |
| `ToolResultBlock.is_error` | `bool \| None = None` | 类型数据成员 | 2011 |

## Error Types

### ClaudeSDKError

SDK异常基类。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#claudesdkerror)；快照 `pages/agent-sdk__python.md` 第 2018 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ClaudeSDKError` | `class ClaudeSDKError(Exception):` | 类型声明 | 2023 |

### CLINotFoundError

找不到CLI。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#clinotfounderror)；快照 `pages/agent-sdk__python.md` 第 2029 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `CLINotFoundError` | `class CLINotFoundError(CLIConnectionError):` | 类型声明 | 2034 |
| `CLINotFoundError.__init__` | `def __init__( self, message: str = "Claude Code not found", cli_path: str \| None = None ):` | 可调用成员 | 2035 |
| `CLINotFoundError.message` | `Error message (default: "Claude Code not found")` | 类型数据成员 | 2040 |
| `CLINotFoundError.cli_path` | `Optional path to the CLI that was not found` | CLI可执行文件 | 2041 |

### CLIConnectionError

连接建立或通信错误。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#cliconnectionerror)；快照 `pages/agent-sdk__python.md` 第 2045 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `CLIConnectionError` | `class CLIConnectionError(ClaudeSDKError):` | 类型声明 | 2050 |

### ProcessError

子进程退出错误。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#processerror)；快照 `pages/agent-sdk__python.md` 第 2054 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ProcessError` | `class ProcessError(ClaudeSDKError):` | 类型声明 | 2059 |
| `ProcessError.__init__` | `def __init__( self, message: str, exit_code: int \| None = None, stderr: str \| None = None ):` | 可调用成员 | 2060 |

### ResultError

执行结果错误。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#resulterror)；快照 `pages/agent-sdk__python.md` 第 2067 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ResultError` | `class ResultError(ProcessError):` | 类型声明 | 2072 |
| `ResultError.subtype` | `str \| None` | 类型数据成员 | 2073 |
| `ResultError.errors` | `list[str]` | 类型数据成员 | 2074 |
| `ResultError.result` | `str \| None` | 类型数据成员 | 2075 |
| `ResultError.api_error_status` | `int \| None` | 类型数据成员 | 2076 |
| `ResultError.terminal_reason` | `str \| None` | 类型数据成员 | 2077 |
| `ResultError.session_id` | `str \| None` | 指定新UUID，与恢复组合受fork限制 | 2078 |
| `ResultError.data` | `dict[str, Any]` | 类型数据成员 | 2079 |

### CLIJSONDecodeError

输出JSON解析错误。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#clijsondecodeerror)；快照 `pages/agent-sdk__python.md` 第 2084 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `CLIJSONDecodeError` | `class CLIJSONDecodeError(ClaudeSDKError):` | 类型声明 | 2089 |
| `CLIJSONDecodeError.__init__` | `def __init__(self, line: str, original_error: Exception):` | 可调用成员 | 2090 |
| `CLIJSONDecodeError.line` | `The line that failed to parse` | 类型数据成员 | 2093 |
| `CLIJSONDecodeError.original_error` | `The original JSON decode exception` | 类型数据成员 | 2094 |

## Hook Types

### HookEvent

Python文档支持的Hook名集合，不等同CLI/TypeScript全集。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#hookevent)；快照 `pages/agent-sdk__python.md` 第 2104 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `HookEvent` | `HookEvent = Literal[ "PreToolUse", "PostToolUse", "PostToolUseFailure", "UserPromptSubmit", "Stop", "SubagentStop", "PreCompact", "Notification", "SubagentStart", "PermissionRequest", ]` | 类型联合/枚举 | 2109 |

### HookCallback

异步Hook回调。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#hookcallback)；快照 `pages/agent-sdk__python.md` 第 2127 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `HookCallback` | `HookCallback = Callable[[HookInput, str \| None, HookContext], Awaitable[HookJSONOutput]]` | 类型联合/枚举 | 2132 |

### HookContext

Hook上下文。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#hookcontext)；快照 `pages/agent-sdk__python.md` 第 2143 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `HookContext` | `class HookContext(TypedDict):` | 类型声明 | 2148 |
| `HookContext.signal` | `Any \| None` | 类型数据成员 | 2149 |

### HookMatcher

匹配器、回调与超时。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#hookmatcher)；快照 `pages/agent-sdk__python.md` 第 2152 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `HookMatcher` | `class HookMatcher:` | 类型声明 | 2158 |
| `HookMatcher.matcher` | `str \| None = ( None )` | 类型数据成员 | 2159 |
| `HookMatcher.hooks` | `list[HookCallback] = field( default_factory=list )` | Hook配置 | 2162 |
| `HookMatcher.timeout` | `float \| None = ( None  )` | 类型数据成员 | 2165 |
| `HookMatcher.on_failure` | `Literal["continue", "block"] \| None = ( None )` | 类型数据成员 | 2169 |

### HookInput

按事件名分派的输入联合。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#hookinput)；快照 `pages/agent-sdk__python.md` 第 2176 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `HookInput` | `HookInput = ( PreToolUseHookInput \| PostToolUseHookInput \| PostToolUseFailureHookInput \| UserPromptSubmitHookInput \| StopHookInput \| SubagentStopHookInput \| PreCompactHookInput \| NotificationHookInput \| SubagentStartHookInput \| PermissionRequestHookInput )` | 类型联合/枚举 | 2181 |

### BaseHookInput

Hook公共字段。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#basehookinput)；快照 `pages/agent-sdk__python.md` 第 2195 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `BaseHookInput` | `class BaseHookInput(TypedDict):` | 类型声明 | 2200 |
| `BaseHookInput.session_id` | `str` | 指定新UUID，与恢复组合受fork限制 | 2201, 2209 |
| `BaseHookInput.transcript_path` | `str` | 类型数据成员 | 2202, 2210 |
| `BaseHookInput.cwd` | `str` | 工作目录 | 2203, 2211 |
| `BaseHookInput.permission_mode` | `NotRequired[str]`<br>`str (optional)` | 原生权限模式 | 2204, 2212 |

### PreToolUseHookInput

事件专用Hook结构；公共字段从基类继承。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#pretoolusehookinput)；快照 `pages/agent-sdk__python.md` 第 2214 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `PreToolUseHookInput` | `class PreToolUseHookInput(BaseHookInput):` | 类型声明 | 2219 |
| `PreToolUseHookInput.hook_event_name` | `Literal["PreToolUse"]` | 类型数据成员 | 2220, 2230 |
| `PreToolUseHookInput.tool_name` | `str` | 类型数据成员 | 2221, 2231 |
| `PreToolUseHookInput.tool_input` | `dict[str, Any]` | 类型数据成员 | 2222, 2232 |
| `PreToolUseHookInput.tool_use_id` | `str` | 类型数据成员 | 2223, 2233 |
| `PreToolUseHookInput.agent_id` | `NotRequired[str]`<br>`str (optional)` | 类型数据成员 | 2224, 2234 |
| `PreToolUseHookInput.agent_type` | `NotRequired[str]`<br>`str (optional)` | 类型数据成员 | 2225, 2235 |

### PostToolUseHookInput

事件专用Hook结构；公共字段从基类继承。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#posttoolusehookinput)；快照 `pages/agent-sdk__python.md` 第 2237 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `PostToolUseHookInput` | `class PostToolUseHookInput(BaseHookInput):` | 类型声明 | 2242 |
| `PostToolUseHookInput.hook_event_name` | `Literal["PostToolUse"]` | 类型数据成员 | 2243, 2254 |
| `PostToolUseHookInput.tool_name` | `str` | 类型数据成员 | 2244, 2255 |
| `PostToolUseHookInput.tool_input` | `dict[str, Any]` | 类型数据成员 | 2245, 2256 |
| `PostToolUseHookInput.tool_response` | `Any` | 类型数据成员 | 2246, 2257 |
| `PostToolUseHookInput.tool_use_id` | `str` | 类型数据成员 | 2247, 2258 |
| `PostToolUseHookInput.agent_id` | `NotRequired[str]`<br>`str (optional)` | 类型数据成员 | 2248, 2259 |
| `PostToolUseHookInput.agent_type` | `NotRequired[str]`<br>`str (optional)` | 类型数据成员 | 2249, 2260 |

### PostToolUseFailureHookInput

事件专用Hook结构；公共字段从基类继承。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#posttoolusefailurehookinput)；快照 `pages/agent-sdk__python.md` 第 2262 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `PostToolUseFailureHookInput` | `class PostToolUseFailureHookInput(BaseHookInput):` | 类型声明 | 2267 |
| `PostToolUseFailureHookInput.hook_event_name` | `Literal["PostToolUseFailure"]` | 类型数据成员 | 2268, 2280 |
| `PostToolUseFailureHookInput.tool_name` | `str` | 类型数据成员 | 2269, 2281 |
| `PostToolUseFailureHookInput.tool_input` | `dict[str, Any]` | 类型数据成员 | 2270, 2282 |
| `PostToolUseFailureHookInput.tool_use_id` | `str` | 类型数据成员 | 2271, 2283 |
| `PostToolUseFailureHookInput.error` | `str` | 类型数据成员 | 2272, 2284 |
| `PostToolUseFailureHookInput.is_interrupt` | `NotRequired[bool]`<br>`bool (optional)` | 类型数据成员 | 2273, 2285 |
| `PostToolUseFailureHookInput.agent_id` | `NotRequired[str]`<br>`str (optional)` | 类型数据成员 | 2274, 2286 |
| `PostToolUseFailureHookInput.agent_type` | `NotRequired[str]`<br>`str (optional)` | 类型数据成员 | 2275, 2287 |

### UserPromptSubmitHookInput

事件专用Hook结构；公共字段从基类继承。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#userpromptsubmithookinput)；快照 `pages/agent-sdk__python.md` 第 2289 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `UserPromptSubmitHookInput` | `class UserPromptSubmitHookInput(BaseHookInput):` | 类型声明 | 2294 |
| `UserPromptSubmitHookInput.hook_event_name` | `Literal["UserPromptSubmit"]` | 类型数据成员 | 2295, 2301 |
| `UserPromptSubmitHookInput.prompt` | `str` | 类型数据成员 | 2296, 2302 |

### StopHookInput

事件专用Hook结构；公共字段从基类继承。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#stophookinput)；快照 `pages/agent-sdk__python.md` 第 2304 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `StopHookInput` | `class StopHookInput(BaseHookInput):` | 类型声明 | 2309 |
| `StopHookInput.hook_event_name` | `Literal["Stop"]` | 类型数据成员 | 2310, 2316 |
| `StopHookInput.stop_hook_active` | `bool` | 类型数据成员 | 2311, 2317 |

### SubagentStopHookInput

事件专用Hook结构；公共字段从基类继承。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#subagentstophookinput)；快照 `pages/agent-sdk__python.md` 第 2319 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `SubagentStopHookInput` | `class SubagentStopHookInput(BaseHookInput):` | 类型声明 | 2324 |
| `SubagentStopHookInput.hook_event_name` | `Literal["SubagentStop"]` | 类型数据成员 | 2325, 2334 |
| `SubagentStopHookInput.stop_hook_active` | `bool` | 类型数据成员 | 2326, 2335 |
| `SubagentStopHookInput.agent_id` | `str` | 类型数据成员 | 2327, 2336 |
| `SubagentStopHookInput.agent_transcript_path` | `str` | 类型数据成员 | 2328, 2337 |
| `SubagentStopHookInput.agent_type` | `str` | 类型数据成员 | 2329, 2338 |

### PreCompactHookInput

事件专用Hook结构；公共字段从基类继承。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#precompacthookinput)；快照 `pages/agent-sdk__python.md` 第 2340 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `PreCompactHookInput` | `class PreCompactHookInput(BaseHookInput):` | 类型声明 | 2345 |
| `PreCompactHookInput.hook_event_name` | `Literal["PreCompact"]` | 类型数据成员 | 2346, 2353 |
| `PreCompactHookInput.trigger` | `Literal["manual", "auto"]` | 类型数据成员 | 2347, 2354 |
| `PreCompactHookInput.custom_instructions` | `str \| None` | 类型数据成员 | 2348, 2355 |

### NotificationHookInput

事件专用Hook结构；公共字段从基类继承。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#notificationhookinput)；快照 `pages/agent-sdk__python.md` 第 2357 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `NotificationHookInput` | `class NotificationHookInput(BaseHookInput):` | 类型声明 | 2362 |
| `NotificationHookInput.hook_event_name` | `Literal["Notification"]` | 类型数据成员 | 2363, 2371 |
| `NotificationHookInput.message` | `str` | 类型数据成员 | 2364, 2372 |
| `NotificationHookInput.title` | `NotRequired[str]`<br>`str (optional)` | 类型数据成员 | 2365, 2373 |
| `NotificationHookInput.notification_type` | `str` | 类型数据成员 | 2366, 2374 |

### SubagentStartHookInput

事件专用Hook结构；公共字段从基类继承。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#subagentstarthookinput)；快照 `pages/agent-sdk__python.md` 第 2376 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `SubagentStartHookInput` | `class SubagentStartHookInput(BaseHookInput):` | 类型声明 | 2381 |
| `SubagentStartHookInput.hook_event_name` | `Literal["SubagentStart"]` | 类型数据成员 | 2382, 2389 |
| `SubagentStartHookInput.agent_id` | `str` | 类型数据成员 | 2383, 2390 |
| `SubagentStartHookInput.agent_type` | `str` | 类型数据成员 | 2384, 2391 |

### PermissionRequestHookInput

事件专用Hook结构；公共字段从基类继承。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#permissionrequesthookinput)；快照 `pages/agent-sdk__python.md` 第 2393 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `PermissionRequestHookInput` | `class PermissionRequestHookInput(BaseHookInput):` | 类型声明 | 2398 |
| `PermissionRequestHookInput.hook_event_name` | `Literal["PermissionRequest"]` | 类型数据成员 | 2399, 2409 |
| `PermissionRequestHookInput.tool_name` | `str` | 类型数据成员 | 2400, 2410 |
| `PermissionRequestHookInput.tool_input` | `dict[str, Any]` | 类型数据成员 | 2401, 2411 |
| `PermissionRequestHookInput.permission_suggestions` | `NotRequired[list[Any]]`<br>`list[Any] (optional)` | 类型数据成员 | 2402, 2412 |
| `PermissionRequestHookInput.agent_id` | `NotRequired[str]`<br>`str (optional)` | 类型数据成员 | 2403, 2413 |
| `PermissionRequestHookInput.agent_type` | `NotRequired[str]`<br>`str (optional)` | 类型数据成员 | 2404, 2414 |

### HookJSONOutput

同步与异步结果联合。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#hookjsonoutput)；快照 `pages/agent-sdk__python.md` 第 2416 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `HookJSONOutput` | `HookJSONOutput = AsyncHookJSONOutput \| SyncHookJSONOutput` | 类型联合/枚举 | 2421 |

### SyncHookJSONOutput

继续、阻止、反馈和专属输出。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#synchookjsonoutput)；快照 `pages/agent-sdk__python.md` 第 2424 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `SyncHookJSONOutput` | `class SyncHookJSONOutput(TypedDict):` | 类型声明 | 2429 |
| `SyncHookJSONOutput.continue_` | `NotRequired[bool]` | 类型数据成员 | 2431 |
| `SyncHookJSONOutput.suppressOutput` | `NotRequired[bool]` | 类型数据成员 | 2432 |
| `SyncHookJSONOutput.stopReason` | `NotRequired[str]` | 类型数据成员 | 2433 |
| `SyncHookJSONOutput.decision` | `NotRequired[Literal["block"]]` | 类型数据成员 | 2436 |
| `SyncHookJSONOutput.systemMessage` | `NotRequired[str]` | 类型数据成员 | 2437 |
| `SyncHookJSONOutput.reason` | `NotRequired[str]` | 类型数据成员 | 2438 |
| `SyncHookJSONOutput.hookSpecificOutput` | `NotRequired[HookSpecificOutput]` | 类型数据成员 | 2441 |

### HookSpecificOutput

各事件专属输出联合。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#hookspecificoutput)；快照 `pages/agent-sdk__python.md` 第 2448 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `PreToolUseHookSpecificOutput` | `class PreToolUseHookSpecificOutput(TypedDict):` | 类型声明 | 2453 |
| `PreToolUseHookSpecificOutput.hookEventName` | `Literal["PreToolUse"]` | 类型数据成员 | 2454 |
| `PreToolUseHookSpecificOutput.permissionDecision` | `NotRequired[Literal["allow", "deny", "ask", "defer"]]` | 类型数据成员 | 2455 |
| `PreToolUseHookSpecificOutput.permissionDecisionReason` | `NotRequired[str]` | 类型数据成员 | 2456 |
| `PreToolUseHookSpecificOutput.updatedInput` | `NotRequired[dict[str, Any]]` | 类型数据成员 | 2457 |
| `PreToolUseHookSpecificOutput.additionalContext` | `NotRequired[str]` | 类型数据成员 | 2458 |
| `PostToolUseHookSpecificOutput` | `class PostToolUseHookSpecificOutput(TypedDict):` | 类型声明 | 2461 |
| `PostToolUseHookSpecificOutput.hookEventName` | `Literal["PostToolUse"]` | 类型数据成员 | 2462 |
| `PostToolUseHookSpecificOutput.additionalContext` | `NotRequired[str]` | 类型数据成员 | 2463 |
| `PostToolUseHookSpecificOutput.updatedToolOutput` | `NotRequired[Any]` | 类型数据成员 | 2464 |
| `PostToolUseHookSpecificOutput.updatedMCPToolOutput` | `NotRequired[Any]` | 类型数据成员 | 2465 |
| `PostToolUseFailureHookSpecificOutput` | `class PostToolUseFailureHookSpecificOutput(TypedDict):` | 类型声明 | 2468 |
| `PostToolUseFailureHookSpecificOutput.hookEventName` | `Literal["PostToolUseFailure"]` | 类型数据成员 | 2469 |
| `PostToolUseFailureHookSpecificOutput.additionalContext` | `NotRequired[str]` | 类型数据成员 | 2470 |
| `UserPromptSubmitHookSpecificOutput` | `class UserPromptSubmitHookSpecificOutput(TypedDict):` | 类型声明 | 2473 |
| `UserPromptSubmitHookSpecificOutput.hookEventName` | `Literal["UserPromptSubmit"]` | 类型数据成员 | 2474 |
| `UserPromptSubmitHookSpecificOutput.additionalContext` | `NotRequired[str]` | 类型数据成员 | 2475 |
| `NotificationHookSpecificOutput` | `class NotificationHookSpecificOutput(TypedDict):` | 类型声明 | 2478 |
| `NotificationHookSpecificOutput.hookEventName` | `Literal["Notification"]` | 类型数据成员 | 2479 |
| `NotificationHookSpecificOutput.additionalContext` | `NotRequired[str]` | 类型数据成员 | 2480 |
| `SubagentStartHookSpecificOutput` | `class SubagentStartHookSpecificOutput(TypedDict):` | 类型声明 | 2483 |
| `SubagentStartHookSpecificOutput.hookEventName` | `Literal["SubagentStart"]` | 类型数据成员 | 2484 |
| `SubagentStartHookSpecificOutput.additionalContext` | `NotRequired[str]` | 类型数据成员 | 2485 |
| `PermissionRequestHookSpecificOutput` | `class PermissionRequestHookSpecificOutput(TypedDict):` | 类型声明 | 2488 |
| `PermissionRequestHookSpecificOutput.hookEventName` | `Literal["PermissionRequest"]` | 类型数据成员 | 2489 |
| `PermissionRequestHookSpecificOutput.decision` | `dict[str, Any]` | 类型数据成员 | 2490 |
| `HookSpecificOutput` | `HookSpecificOutput = ( PreToolUseHookSpecificOutput \| PostToolUseHookSpecificOutput \| PostToolUseFailureHookSpecificOutput \| UserPromptSubmitHookSpecificOutput \| NotificationHookSpecificOutput \| SubagentStartHookSpecificOutput \| PermissionRequestHookSpecificOutput )` | 类型联合/枚举 | 2493 |

### AsyncHookJSONOutput

异步Hook回执。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#asynchookjsonoutput)；快照 `pages/agent-sdk__python.md` 第 2504 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `AsyncHookJSONOutput` | `class AsyncHookJSONOutput(TypedDict):` | 类型声明 | 2509 |
| `AsyncHookJSONOutput.async_` | `Literal[True]` | 类型数据成员 | 2510 |
| `AsyncHookJSONOutput.asyncTimeout` | `NotRequired[int]` | 类型数据成员 | 2511 |

## Tool Input/Output Types

### Agent

原生 Agent 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#agent)；快照 `pages/agent-sdk__python.md` 第 2581 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `Agent.Input.description` | `str` | 工具消息结构字段 | 2591 |
| `Agent.Input.prompt` | `str` | 工具消息结构字段 | 2592 |
| `Agent.Input.subagent_type` | `str \| None` | 工具消息结构字段 | 2593 |
| `Agent.Input.model` | `"sonnet" \| "opus" \| "haiku" \| "fable" \| None` | 主模型 | 2594 |
| `Agent.Input.effort` | `"low" \| "medium" \| "high" \| "xhigh" \| "max" \| None` | 思考强度 | 2595 |
| `Agent.Input.run_in_background` | `bool \| None` | 工具消息结构字段 | 2596 |
| `Agent.Input.name` | `str \| None` | 工具消息结构字段 | 2597 |
| `Agent.Input.team_name` | `str \| None` | 工具消息结构字段 | 2598 |
| `Agent.Input.mode` | `"acceptEdits" \| "auto" \| "bypassPermissions" \| "default" \| "dontAsk" \| "plan" \| None` | 工具消息结构字段 | 2599 |
| `Agent.Input.isolation` | `"worktree" \| "remote" \| None` | 工具消息结构字段 | 2600 |
| `Agent.Output_status_completed.status` | `"completed"` | 工具消息结构字段 | 2617 |
| `Agent.Output_status_completed.agentId` | `str` | 工具消息结构字段 | 2618 |
| `Agent.Output_status_completed.agentType` | `str \| None` | 工具消息结构字段 | 2619 |
| `Agent.Output_status_completed.content` | `[` | 工具消息结构字段 | 2620 |
| `Agent.Output_status_completed.content.type` | `"text"` | 工具消息结构字段 | 2622 |
| `Agent.Output_status_completed.content.text` | `str` | 工具消息结构字段 | 2623 |
| `Agent.Output_status_completed.content.citations` | `list \| None` | 工具消息结构字段 | 2624 |
| `Agent.Output_status_completed.resolvedModel` | `str \| None` | 工具消息结构字段 | 2627 |
| `Agent.Output_status_completed.modelsUsed` | `list[str] \| None` | 工具消息结构字段 | 2628 |
| `Agent.Output_status_completed.totalToolUseCount` | `int` | 工具消息结构字段 | 2629 |
| `Agent.Output_status_completed.totalDurationMs` | `int` | 工具消息结构字段 | 2630 |
| `Agent.Output_status_completed.totalTokens` | `int` | 工具消息结构字段 | 2631 |
| `Agent.Output_status_completed.usage` | `{` | 工具消息结构字段 | 2632 |
| `Agent.Output_status_completed.usage.input_tokens` | `int` | 工具消息结构字段 | 2633 |
| `Agent.Output_status_completed.usage.output_tokens` | `int` | 工具消息结构字段 | 2634 |
| `Agent.Output_status_completed.usage.cache_creation_input_tokens` | `int \| None` | 工具消息结构字段 | 2635 |
| `Agent.Output_status_completed.usage.cache_read_input_tokens` | `int \| None` | 工具消息结构字段 | 2636 |
| `Agent.Output_status_completed.usage.server_tool_use` | `{"web_search_requests": int, "web_fetch_requests": int} \| None` | 工具消息结构字段 | 2637 |
| `Agent.Output_status_completed.usage.service_tier` | `str \| None` | 工具消息结构字段 | 2638 |
| `Agent.Output_status_completed.usage.cache_creation` | `{"ephemeral_1h_input_tokens": int, "ephemeral_5m_input_tokens": int} \| None` | 工具消息结构字段 | 2639 |
| `Agent.Output_status_completed.usage.inference_geo` | `str \| None` | 工具消息结构字段 | 2640 |
| `Agent.Output_status_completed.usage.speed` | `str \| None` | 工具消息结构字段 | 2641 |
| `Agent.Output_status_completed.usage.iterations` | `Any \| None` | 工具消息结构字段 | 2642 |
| `Agent.Output_status_completed.usage.output_tokens_details` | `{"thinking_tokens": int \| None} \| None` | 工具消息结构字段 | 2643 |
| `Agent.Output_status_completed.usage.fallback_credit` | `Any \| None` | 工具消息结构字段 | 2644 |
| `Agent.Output_status_completed.toolStats` | `{` | 工具消息结构字段 | 2646 |
| `Agent.Output_status_completed.toolStats.readCount` | `int` | 工具消息结构字段 | 2647 |
| `Agent.Output_status_completed.toolStats.searchCount` | `int` | 工具消息结构字段 | 2648 |
| `Agent.Output_status_completed.toolStats.bashCount` | `int` | 工具消息结构字段 | 2649 |
| `Agent.Output_status_completed.toolStats.editFileCount` | `int` | 工具消息结构字段 | 2650 |
| `Agent.Output_status_completed.toolStats.linesAdded` | `int` | 工具消息结构字段 | 2651 |
| `Agent.Output_status_completed.toolStats.linesRemoved` | `int` | 工具消息结构字段 | 2652 |
| `Agent.Output_status_completed.toolStats.otherToolCount` | `int` | 工具消息结构字段 | 2653 |
| `Agent.Output_status_completed.toolStats.frameCount` | `int \| None` | 工具消息结构字段 | 2654 |
| `Agent.Output_status_completed.prompt` | `str` | 工具消息结构字段 | 2656 |
| `Agent.Output_status_completed.worktreePath` | `str \| None` | 工具消息结构字段 | 2657 |
| `Agent.Output_status_completed.worktreeBranch` | `str \| None` | 工具消息结构字段 | 2658 |
| `Agent.Output_status_async_launched.status` | `"async_launched"` | 工具消息结构字段 | 2666 |
| `Agent.Output_status_async_launched.isAsync` | `bool \| None` | 工具消息结构字段 | 2667 |
| `Agent.Output_status_async_launched.agentId` | `str` | 工具消息结构字段 | 2668 |
| `Agent.Output_status_async_launched.description` | `str` | 工具消息结构字段 | 2669 |
| `Agent.Output_status_async_launched.resolvedModel` | `str \| None` | 工具消息结构字段 | 2670 |
| `Agent.Output_status_async_launched.modelsUsed` | `list[str] \| None` | 工具消息结构字段 | 2671 |
| `Agent.Output_status_async_launched.prompt` | `str` | 工具消息结构字段 | 2672 |
| `Agent.Output_status_async_launched.outputFile` | `str` | 工具消息结构字段 | 2673 |
| `Agent.Output_status_async_launched.canReadOutputFile` | `bool \| None` | 工具消息结构字段 | 2674 |
| `Agent.Output_status_remote_launched.status` | `"remote_launched"` | 工具消息结构字段 | 2682 |
| `Agent.Output_status_remote_launched.taskId` | `str` | 工具消息结构字段 | 2683 |
| `Agent.Output_status_remote_launched.sessionUrl` | `str` | 工具消息结构字段 | 2684 |
| `Agent.Output_status_remote_launched.description` | `str` | 工具消息结构字段 | 2685 |
| `Agent.Output_status_remote_launched.prompt` | `str` | 工具消息结构字段 | 2686 |
| `Agent.Output_status_remote_launched.outputFile` | `str` | 工具消息结构字段 | 2687 |

### AskUserQuestion

原生 AskUserQuestion 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#askuserquestion)；快照 `pages/agent-sdk__python.md` 第 2697 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `AskUserQuestion.Input.questions` | `[` | 工具消息结构字段 | 2707 |
| `AskUserQuestion.Input.questions.question` | `str` | 工具消息结构字段 | 2709 |
| `AskUserQuestion.Input.questions.header` | `str` | 工具消息结构字段 | 2710 |
| `AskUserQuestion.Input.questions.options` | `[` | 工具消息结构字段 | 2711 |
| `AskUserQuestion.Input.questions.options.label` | `str` | 工具消息结构字段 | 2713 |
| `AskUserQuestion.Input.questions.options.description` | `str` | 工具消息结构字段 | 2714 |
| `AskUserQuestion.Input.questions.options.preview` | `str \| None` | 工具消息结构字段 | 2715 |
| `AskUserQuestion.Input.questions.multiSelect` | `bool` | 工具消息结构字段 | 2718 |
| `AskUserQuestion.Input.answers` | `dict[str, str] \| None` | 工具消息结构字段 | 2721 |
| `AskUserQuestion.Input.annotations` | `dict[str, dict] \| None` | 工具消息结构字段 | 2725 |
| `AskUserQuestion.Input.metadata` | `dict \| None` | 工具消息结构字段 | 2729 |
| `AskUserQuestion.Output.questions` | `[` | 工具消息结构字段 | 2737 |
| `AskUserQuestion.Output.questions.question` | `str` | 工具消息结构字段 | 2739 |
| `AskUserQuestion.Output.questions.header` | `str` | 工具消息结构字段 | 2740 |
| `AskUserQuestion.Output.questions.options` | `[{"label": str, "description": str, "preview": str \| None}]` | 工具消息结构字段 | 2741 |
| `AskUserQuestion.Output.questions.multiSelect` | `bool` | 工具消息结构字段 | 2742 |
| `AskUserQuestion.Output.answers` | `dict[str, str]` | 工具消息结构字段 | 2745 |
| `AskUserQuestion.Output.response` | `str \| None` | 工具消息结构字段 | 2747 |
| `AskUserQuestion.Output.annotations` | `dict[str, dict] \| None` | 工具消息结构字段 | 2750 |
| `AskUserQuestion.Output.afkTimeoutMs` | `int \| None` | 工具消息结构字段 | 2751 |

### Bash

原生 Bash 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#bash)；快照 `pages/agent-sdk__python.md` 第 2755 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `Bash.Input.command` | `str` | 工具消息结构字段 | 2765 |
| `Bash.Input.timeout` | `int \| None` | 工具消息结构字段 | 2766 |
| `Bash.Input.description` | `str \| None` | 工具消息结构字段 | 2767 |
| `Bash.Input.run_in_background` | `bool \| None` | 工具消息结构字段 | 2768 |
| `Bash.Output.stdout` | `str` | 工具消息结构字段 | 2776 |
| `Bash.Output.stderr` | `str` | 错误输出回调 | 2777 |
| `Bash.Output.interrupted` | `bool` | 工具消息结构字段 | 2778 |
| `Bash.Output.isImage` | `bool \| None` | 工具消息结构字段 | 2779 |
| `Bash.Output.backgroundTaskId` | `str \| None` | 工具消息结构字段 | 2780 |

### Monitor

原生 Monitor 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#monitor)；快照 `pages/agent-sdk__python.md` 第 2784 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `Monitor.Input.command` | `str \| None` | 工具消息结构字段 | 2796 |
| `Monitor.Input.ws` | `dict \| None` | 工具消息结构字段 | 2797 |
| `Monitor.Input.description` | `str` | 工具消息结构字段 | 2798 |
| `Monitor.Input.timeout_ms` | `int \| None` | 工具消息结构字段 | 2799 |
| `Monitor.Output.taskId` | `str` | 工具消息结构字段 | 2807 |
| `Monitor.Output.timeoutMs` | `int` | 工具消息结构字段 | 2808 |
| `Monitor.Output.persistent` | `bool \| None` | 工具消息结构字段 | 2809 |

### Edit

原生 Edit 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#edit)；快照 `pages/agent-sdk__python.md` 第 2813 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `Edit.Input.file_path` | `str` | 工具消息结构字段 | 2821 |
| `Edit.Input.old_string` | `str` | 工具消息结构字段 | 2822 |
| `Edit.Input.new_string` | `str` | 工具消息结构字段 | 2823 |
| `Edit.Input.replace_all` | `bool \| None` | 工具消息结构字段 | 2824 |
| `Edit.Output.filePath` | `str` | 工具消息结构字段 | 2832 |
| `Edit.Output.oldString` | `str` | 工具消息结构字段 | 2833 |
| `Edit.Output.newString` | `str` | 工具消息结构字段 | 2834 |
| `Edit.Output.originalFile` | `str \| None` | 工具消息结构字段 | 2835 |
| `Edit.Output.structuredPatch` | `[` | 工具消息结构字段 | 2836 |
| `Edit.Output.structuredPatch.oldStart` | `int` | 工具消息结构字段 | 2838 |
| `Edit.Output.structuredPatch.oldLines` | `int` | 工具消息结构字段 | 2839 |
| `Edit.Output.structuredPatch.newStart` | `int` | 工具消息结构字段 | 2840 |
| `Edit.Output.structuredPatch.newLines` | `int` | 工具消息结构字段 | 2841 |
| `Edit.Output.structuredPatch.lines` | `list[str]` | 工具消息结构字段 | 2842 |
| `Edit.Output.userModified` | `bool` | 工具消息结构字段 | 2845 |
| `Edit.Output.replaceAll` | `bool` | 工具消息结构字段 | 2846 |
| `Edit.Output.gitDiff` | `{` | 工具消息结构字段 | 2847 |
| `Edit.Output.gitDiff.filename` | `str` | 工具消息结构字段 | 2848 |
| `Edit.Output.gitDiff.status` | `"modified" \| "added"` | 工具消息结构字段 | 2849 |
| `Edit.Output.gitDiff.additions` | `int` | 工具消息结构字段 | 2850 |
| `Edit.Output.gitDiff.deletions` | `int` | 工具消息结构字段 | 2851 |
| `Edit.Output.gitDiff.changes` | `int` | 工具消息结构字段 | 2852 |
| `Edit.Output.gitDiff.patch` | `str` | 工具消息结构字段 | 2853 |
| `Edit.Output.gitDiff.repository` | `str \| None` | 工具消息结构字段 | 2854 |

### Read

原生 Read 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#read)；快照 `pages/agent-sdk__python.md` 第 2859 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `Read.Input.file_path` | `str` | 工具消息结构字段 | 2867 |
| `Read.Input.offset` | `int \| None` | 工具消息结构字段 | 2868 |
| `Read.Input.limit` | `int \| None` | 工具消息结构字段 | 2869 |
| `Read.Output_type_text.type` | `"text"` | 工具消息结构字段 | 2879 |
| `Read.Output_type_text.file` | `{` | 工具消息结构字段 | 2880 |
| `Read.Output_type_text.file.filePath` | `str` | 工具消息结构字段 | 2881 |
| `Read.Output_type_text.file.content` | `str` | 工具消息结构字段 | 2882 |
| `Read.Output_type_text.file.numLines` | `int` | 工具消息结构字段 | 2883 |
| `Read.Output_type_text.file.startLine` | `int` | 工具消息结构字段 | 2884 |
| `Read.Output_type_text.file.totalLines` | `int` | 工具消息结构字段 | 2885 |
| `Read.Output_type_text.file.truncatedByTokenCap` | `bool \| None` | 工具消息结构字段 | 2886 |
| `Read.Output_type_image.type` | `"image"` | 工具消息结构字段 | 2895 |
| `Read.Output_type_image.file` | `{` | 工具消息结构字段 | 2896 |
| `Read.Output_type_image.file.base64` | `str` | 工具消息结构字段 | 2897 |
| `Read.Output_type_image.file.type` | `"image/jpeg" \| "image/png" \| "image/gif" \| "image/webp"` | 工具消息结构字段 | 2898 |
| `Read.Output_type_image.file.originalSize` | `int` | 工具消息结构字段 | 2899 |
| `Read.Output_type_image.file.dimensions` | `{` | 工具消息结构字段 | 2900 |
| `Read.Output_type_image.file.dimensions.originalWidth` | `int \| None` | 工具消息结构字段 | 2901 |
| `Read.Output_type_image.file.dimensions.originalHeight` | `int \| None` | 工具消息结构字段 | 2902 |
| `Read.Output_type_image.file.dimensions.displayWidth` | `int \| None` | 工具消息结构字段 | 2903 |
| `Read.Output_type_image.file.dimensions.displayHeight` | `int \| None` | 工具消息结构字段 | 2904 |
| `Read.Output_type_notebook.type` | `"notebook"` | 工具消息结构字段 | 2914 |
| `Read.Output_type_notebook.file` | `{` | 工具消息结构字段 | 2915 |
| `Read.Output_type_notebook.file.filePath` | `str` | 工具消息结构字段 | 2916 |
| `Read.Output_type_notebook.file.cells` | `list` | 工具消息结构字段 | 2917 |
| `Read.Output_type_pdf.type` | `"pdf"` | 工具消息结构字段 | 2926 |
| `Read.Output_type_pdf.file` | `{` | 工具消息结构字段 | 2927 |
| `Read.Output_type_pdf.file.filePath` | `str` | 工具消息结构字段 | 2928 |
| `Read.Output_type_pdf.file.base64` | `str` | 工具消息结构字段 | 2929 |
| `Read.Output_type_pdf.file.originalSize` | `int` | 工具消息结构字段 | 2930 |
| `Read.Output_type_parts.type` | `"parts"` | 工具消息结构字段 | 2939 |
| `Read.Output_type_parts.file` | `{` | 工具消息结构字段 | 2940 |
| `Read.Output_type_parts.file.filePath` | `str` | 工具消息结构字段 | 2941 |
| `Read.Output_type_parts.file.originalSize` | `int` | 工具消息结构字段 | 2942 |
| `Read.Output_type_parts.file.count` | `int` | 工具消息结构字段 | 2943 |
| `Read.Output_type_parts.file.outputDir` | `str` | 工具消息结构字段 | 2944 |
| `Read.Output_type_parts.firstPage` | `int \| None` | 工具消息结构字段 | 2946 |
| `Read.Output_type_file_unchanged.type` | `"file_unchanged"` | 工具消息结构字段 | 2954 |
| `Read.Output_type_file_unchanged.file` | `{` | 工具消息结构字段 | 2955 |
| `Read.Output_type_file_unchanged.file.filePath` | `str` | 工具消息结构字段 | 2956 |
| `Read.Output_type_file_unchanged.source` | `"seeded" \| None` | 工具消息结构字段 | 2958 |

### Write

原生 Write 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#write)；快照 `pages/agent-sdk__python.md` 第 2962 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `Write.Input.file_path` | `str` | 工具消息结构字段 | 2970 |
| `Write.Input.content` | `str` | 工具消息结构字段 | 2971 |
| `Write.Output.type` | `"create" \| "update"` | 工具消息结构字段 | 2979 |
| `Write.Output.filePath` | `str` | 工具消息结构字段 | 2980 |
| `Write.Output.content` | `str` | 工具消息结构字段 | 2981 |
| `Write.Output.structuredPatch` | `[` | 工具消息结构字段 | 2982 |
| `Write.Output.structuredPatch.oldStart` | `int` | 工具消息结构字段 | 2984 |
| `Write.Output.structuredPatch.oldLines` | `int` | 工具消息结构字段 | 2985 |
| `Write.Output.structuredPatch.newStart` | `int` | 工具消息结构字段 | 2986 |
| `Write.Output.structuredPatch.newLines` | `int` | 工具消息结构字段 | 2987 |
| `Write.Output.structuredPatch.lines` | `list[str]` | 工具消息结构字段 | 2988 |
| `Write.Output.originalFile` | `str \| None` | 工具消息结构字段 | 2991 |
| `Write.Output.gitDiff` | `{` | 工具消息结构字段 | 2992 |
| `Write.Output.gitDiff.filename` | `str` | 工具消息结构字段 | 2993 |
| `Write.Output.gitDiff.status` | `"modified" \| "added"` | 工具消息结构字段 | 2994 |
| `Write.Output.gitDiff.additions` | `int` | 工具消息结构字段 | 2995 |
| `Write.Output.gitDiff.deletions` | `int` | 工具消息结构字段 | 2996 |
| `Write.Output.gitDiff.changes` | `int` | 工具消息结构字段 | 2997 |
| `Write.Output.gitDiff.patch` | `str` | 工具消息结构字段 | 2998 |
| `Write.Output.gitDiff.repository` | `str \| None` | 工具消息结构字段 | 2999 |
| `Write.Output.userModified` | `bool \| None` | 工具消息结构字段 | 3001 |

### Glob

原生 Glob 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#glob)；快照 `pages/agent-sdk__python.md` 第 3005 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `Glob.Input.pattern` | `str` | 工具消息结构字段 | 3013 |
| `Glob.Input.path` | `str \| None` | 工具消息结构字段 | 3014 |
| `Glob.Output.durationMs` | `int` | 工具消息结构字段 | 3022 |
| `Glob.Output.numFiles` | `int` | 工具消息结构字段 | 3023 |
| `Glob.Output.filenames` | `list[str]` | 工具消息结构字段 | 3024 |
| `Glob.Output.truncated` | `bool` | 工具消息结构字段 | 3025 |
| `Glob.Output.totalMatches` | `int \| None` | 工具消息结构字段 | 3026 |
| `Glob.Output.countIsComplete` | `bool \| None` | 工具消息结构字段 | 3027 |

### Grep

原生 Grep 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#grep)；快照 `pages/agent-sdk__python.md` 第 3033 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `Grep.Input.pattern` | `str` | 工具消息结构字段 | 3041 |
| `Grep.Input.path` | `str \| None` | 工具消息结构字段 | 3042 |
| `Grep.Input.glob` | `str \| None` | 工具消息结构字段 | 3043 |
| `Grep.Input.type` | `str \| None` | 工具消息结构字段 | 3044 |
| `Grep.Input.output_mode` | `str \| None` | 工具消息结构字段 | 3045 |
| `Grep.Input.-i` | `bool \| None` | 工具消息结构字段 | 3046 |
| `Grep.Input.-n` | `bool \| None` | 工具消息结构字段 | 3047 |
| `Grep.Input.-B` | `int \| None` | 工具消息结构字段 | 3048 |
| `Grep.Input.-A` | `int \| None` | 工具消息结构字段 | 3049 |
| `Grep.Input.-C` | `int \| None` | 工具消息结构字段 | 3050 |
| `Grep.Input.context` | `int \| None` | 工具消息结构字段 | 3051 |
| `Grep.Input.-o` | `bool \| None` | 工具消息结构字段 | 3052 |
| `Grep.Input.head_limit` | `int \| None` | 工具消息结构字段 | 3053 |
| `Grep.Input.offset` | `int \| None` | 工具消息结构字段 | 3054 |
| `Grep.Input.multiline` | `bool \| None` | 工具消息结构字段 | 3055 |
| `Grep.Output.mode` | `"content" \| "files_with_matches" \| "count" \| None` | 工具消息结构字段 | 3063 |
| `Grep.Output.numFiles` | `int` | 工具消息结构字段 | 3064 |
| `Grep.Output.filenames` | `list[str]` | 工具消息结构字段 | 3065 |
| `Grep.Output.content` | `str \| None` | 工具消息结构字段 | 3066 |
| `Grep.Output.numLines` | `int \| None` | 工具消息结构字段 | 3067 |
| `Grep.Output.numMatches` | `int \| None` | 工具消息结构字段 | 3068 |
| `Grep.Output.totalFiles` | `int \| None` | 工具消息结构字段 | 3069 |
| `Grep.Output.totalLines` | `int \| None` | 工具消息结构字段 | 3070 |
| `Grep.Output.appliedLimit` | `int \| None` | 工具消息结构字段 | 3071 |
| `Grep.Output.appliedOffset` | `int \| None` | 工具消息结构字段 | 3072 |

### NotebookEdit

原生 NotebookEdit 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#notebookedit)；快照 `pages/agent-sdk__python.md` 第 3080 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `NotebookEdit.Input.notebook_path` | `str` | 工具消息结构字段 | 3088 |
| `NotebookEdit.Input.cell_id` | `str \| None` | 工具消息结构字段 | 3089 |
| `NotebookEdit.Input.new_source` | `str` | 工具消息结构字段 | 3090 |
| `NotebookEdit.Input.cell_type` | `"code" \| "markdown" \| None` | 工具消息结构字段 | 3091 |
| `NotebookEdit.Input.edit_mode` | `"replace" \| "insert" \| "delete" \| None` | 工具消息结构字段 | 3092 |
| `NotebookEdit.Output.new_source` | `str` | 工具消息结构字段 | 3100 |
| `NotebookEdit.Output.old_source` | `str \| None` | 工具消息结构字段 | 3101 |
| `NotebookEdit.Output.cell_id` | `str \| None` | 工具消息结构字段 | 3102 |
| `NotebookEdit.Output.cell_type` | `"code" \| "markdown"` | 工具消息结构字段 | 3103 |
| `NotebookEdit.Output.language` | `str` | 工具消息结构字段 | 3104 |
| `NotebookEdit.Output.edit_mode` | `str` | 工具消息结构字段 | 3105 |
| `NotebookEdit.Output.error` | `str \| None` | 工具消息结构字段 | 3106 |
| `NotebookEdit.Output.notebook_path` | `str` | 工具消息结构字段 | 3107 |
| `NotebookEdit.Output.original_file` | `str` | 工具消息结构字段 | 3108 |
| `NotebookEdit.Output.updated_file` | `str` | 工具消息结构字段 | 3109 |

### WebFetch

原生 WebFetch 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#webfetch)；快照 `pages/agent-sdk__python.md` 第 3113 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `WebFetch.Input.url` | `str` | 工具消息结构字段 | 3121 |
| `WebFetch.Input.prompt` | `str` | 工具消息结构字段 | 3122 |
| `WebFetch.Input.offset` | `int \| None` | 工具消息结构字段 | 3123 |
| `WebFetch.Output.bytes` | `int` | 工具消息结构字段 | 3131 |
| `WebFetch.Output.code` | `int` | 工具消息结构字段 | 3132 |
| `WebFetch.Output.codeText` | `str` | 工具消息结构字段 | 3133 |
| `WebFetch.Output.result` | `str` | 工具消息结构字段 | 3134 |
| `WebFetch.Output.durationMs` | `int` | 工具消息结构字段 | 3135 |
| `WebFetch.Output.url` | `str` | 工具消息结构字段 | 3136 |

### WebSearch

原生 WebSearch 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#websearch)；快照 `pages/agent-sdk__python.md` 第 3140 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `WebSearch.Input.query` | `str` | 提交输入 | 3148 |
| `WebSearch.Input.allowed_domains` | `list[str] \| None` | 工具消息结构字段 | 3149 |
| `WebSearch.Input.blocked_domains` | `list[str] \| None` | 工具消息结构字段 | 3150 |
| `WebSearch.Output.query` | `str` | 提交输入 | 3158 |
| `WebSearch.Output.results` | `list[str \| {"tool_use_id": str, "content": list[{"title": str, "url": str}]}]` | 工具消息结构字段 | 3159 |
| `WebSearch.Output.durationSeconds` | `float` | 工具消息结构字段 | 3160 |

### TodoWrite

原生 TodoWrite 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#todowrite)；快照 `pages/agent-sdk__python.md` 第 3164 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `TodoWrite.Input.todos` | `[` | 工具消息结构字段 | 3188 |
| `TodoWrite.Input.todos.content` | `str` | 工具消息结构字段 | 3190 |
| `TodoWrite.Input.todos.status` | `"pending" \| "in_progress" \| "completed"` | 工具消息结构字段 | 3191 |
| `TodoWrite.Input.todos.activeForm` | `str` | 工具消息结构字段 | 3192 |
| `TodoWrite.Output.oldTodos` | `[` | 工具消息结构字段 | 3202 |
| `TodoWrite.Output.oldTodos.content` | `str` | 工具消息结构字段 | 3204 |
| `TodoWrite.Output.oldTodos.status` | `"pending" \| "in_progress" \| "completed"` | 工具消息结构字段 | 3205 |
| `TodoWrite.Output.oldTodos.activeForm` | `str` | 工具消息结构字段 | 3206 |
| `TodoWrite.Output.newTodos` | `[` | 工具消息结构字段 | 3209 |
| `TodoWrite.Output.newTodos.content` | `str` | 工具消息结构字段 | 3211 |
| `TodoWrite.Output.newTodos.status` | `"pending" \| "in_progress" \| "completed"` | 工具消息结构字段 | 3212 |
| `TodoWrite.Output.newTodos.activeForm` | `str` | 工具消息结构字段 | 3213 |

### TaskCreate

原生 TaskCreate 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#taskcreate)；快照 `pages/agent-sdk__python.md` 第 3219 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `TaskCreate.Input.subject` | `str` | 工具消息结构字段 | 3227 |
| `TaskCreate.Input.description` | `str` | 工具消息结构字段 | 3228 |
| `TaskCreate.Input.activeForm` | `str \| None` | 工具消息结构字段 | 3229 |
| `TaskCreate.Input.metadata` | `dict \| None` | 工具消息结构字段 | 3230 |
| `TaskCreate.Output.task` | `{"id": str, "subject": str}` | 工具消息结构字段 | 3238 |

### TaskUpdate

原生 TaskUpdate 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#taskupdate)；快照 `pages/agent-sdk__python.md` 第 3242 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `TaskUpdate.Input.taskId` | `str` | 工具消息结构字段 | 3250 |
| `TaskUpdate.Input.status` | `Literal["pending", "in_progress", "completed", "deleted"] \| None` | 工具消息结构字段 | 3251 |
| `TaskUpdate.Input.subject` | `str \| None` | 工具消息结构字段 | 3252 |
| `TaskUpdate.Input.description` | `str \| None` | 工具消息结构字段 | 3253 |
| `TaskUpdate.Input.activeForm` | `str \| None` | 工具消息结构字段 | 3254 |
| `TaskUpdate.Input.addBlocks` | `list[str] \| None` | 工具消息结构字段 | 3255 |
| `TaskUpdate.Input.addBlockedBy` | `list[str] \| None` | 工具消息结构字段 | 3256 |
| `TaskUpdate.Input.owner` | `str \| None` | 工具消息结构字段 | 3257 |
| `TaskUpdate.Input.metadata` | `dict \| None` | 工具消息结构字段 | 3258 |
| `TaskUpdate.Output.success` | `bool` | 工具消息结构字段 | 3266 |
| `TaskUpdate.Output.taskId` | `str` | 工具消息结构字段 | 3267 |
| `TaskUpdate.Output.updatedFields` | `list[str]` | 工具消息结构字段 | 3268 |
| `TaskUpdate.Output.error` | `str \| None` | 工具消息结构字段 | 3269 |
| `TaskUpdate.Output.statusChange` | `{"from": str, "to": str} \| None` | 工具消息结构字段 | 3270 |

### TaskGet

原生 TaskGet 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#taskget)；快照 `pages/agent-sdk__python.md` 第 3274 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `TaskGet.Input.taskId` | `str` | 工具消息结构字段 | 3282 |
| `TaskGet.Output.task` | `{` | 工具消息结构字段 | 3290 |
| `TaskGet.Output.task.id` | `str` | 工具消息结构字段 | 3291 |
| `TaskGet.Output.task.subject` | `str` | 工具消息结构字段 | 3292 |
| `TaskGet.Output.task.description` | `str` | 工具消息结构字段 | 3293 |
| `TaskGet.Output.task.status` | `Literal["pending", "in_progress", "completed"]` | 工具消息结构字段 | 3294 |
| `TaskGet.Output.task.blocks` | `list[str]` | 工具消息结构字段 | 3295 |
| `TaskGet.Output.task.blockedBy` | `list[str]` | 工具消息结构字段 | 3296 |

### TaskList

原生 TaskList 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#tasklist)；快照 `pages/agent-sdk__python.md` 第 3301 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `TaskList.Output.tasks` | `[` | 工具消息结构字段 | 3315 |
| `TaskList.Output.tasks.id` | `str` | 工具消息结构字段 | 3317 |
| `TaskList.Output.tasks.subject` | `str` | 工具消息结构字段 | 3318 |
| `TaskList.Output.tasks.status` | `Literal["pending", "in_progress", "completed"]` | 工具消息结构字段 | 3319 |
| `TaskList.Output.tasks.owner` | `str \| None` | 工具消息结构字段 | 3320 |
| `TaskList.Output.tasks.blockedBy` | `list[str]` | 工具消息结构字段 | 3321 |

### TaskOutput

已在 CLI 2.1.277 移除；旧别名 BashOutput 也不再有效。使用 Read 读取后台任务输出文件；不要把旧 deny 条目视作仍然有效的限制。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#taskoutput)；快照 `pages/agent-sdk__python.md` 第 3327 行。

本节以联合/跨页契约描述为主，没有独立字段表。按官方章节查成员关联。

### TaskStop

原生 TaskStop 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#taskstop)；快照 `pages/agent-sdk__python.md` 第 3333 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `TaskStop.Input.task_id` | `str \| None` | 工具消息结构字段 | 3341 |
| `TaskStop.Input.shell_id` | `str \| None` | 工具消息结构字段 | 3342 |
| `TaskStop.Output.message` | `str` | 工具消息结构字段 | 3350 |
| `TaskStop.Output.task_id` | `str` | 工具消息结构字段 | 3351 |
| `TaskStop.Output.task_type` | `str` | 工具消息结构字段 | 3352 |
| `TaskStop.Output.command` | `str \| None` | 工具消息结构字段 | 3353 |

### ExitPlanMode

原生 ExitPlanMode 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#exitplanmode)；快照 `pages/agent-sdk__python.md` 第 3357 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ExitPlanMode.Input.plan` | `str` | 工具消息结构字段 | 3365 |
| `ExitPlanMode.Output.plan` | `str \| None` | 工具消息结构字段 | 3373 |
| `ExitPlanMode.Output.isAgent` | `bool` | 工具消息结构字段 | 3374 |
| `ExitPlanMode.Output.filePath` | `str \| None` | 工具消息结构字段 | 3375 |
| `ExitPlanMode.Output.hasTaskTool` | `bool \| None` | 工具消息结构字段 | 3376 |
| `ExitPlanMode.Output.planWasEdited` | `bool \| None` | 工具消息结构字段 | 3377 |
| `ExitPlanMode.Output.awaitingLeaderApproval` | `bool \| None` | 工具消息结构字段 | 3378 |
| `ExitPlanMode.Output.requestId` | `str \| None` | 工具消息结构字段 | 3379 |

### ListMcpResources

原生 ListMcpResources 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#listmcpresources)；快照 `pages/agent-sdk__python.md` 第 3383 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ListMcpResources.Input.server` | `str \| None` | 工具消息结构字段 | 3391 |
| `ListMcpResources.Output.uri` | `str` | 工具消息结构字段 | 3402 |
| `ListMcpResources.Output.name` | `str` | 工具消息结构字段 | 3403 |
| `ListMcpResources.Output.mimeType` | `str \| None` | 工具消息结构字段 | 3404 |
| `ListMcpResources.Output.description` | `str \| None` | 工具消息结构字段 | 3405 |
| `ListMcpResources.Output.server` | `str` | 工具消息结构字段 | 3406 |

### ReadMcpResource

原生 ReadMcpResource 工具消息输入/输出约定。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#readmcpresource)；快照 `pages/agent-sdk__python.md` 第 3411 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `ReadMcpResource.Input.server` | `str` | 工具消息结构字段 | 3419 |
| `ReadMcpResource.Input.uri` | `str` | 工具消息结构字段 | 3420 |
| `ReadMcpResource.Output.contents` | `[` | 工具消息结构字段 | 3428 |
| `ReadMcpResource.Output.contents.uri` | `str` | 工具消息结构字段 | 3430 |
| `ReadMcpResource.Output.contents.mimeType` | `str \| None` | 工具消息结构字段 | 3431 |
| `ReadMcpResource.Output.contents.text` | `str \| None` | 工具消息结构字段 | 3432 |
| `ReadMcpResource.Output.contents.blobSavedTo` | `str \| None` | 工具消息结构字段 | 3433 |
| `ReadMcpResource.Output.error` | `str \| None` | 工具消息结构字段 | 3436 |

## Sandbox Configuration

### SandboxSettings

沙箱总配置。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#sandboxsettings)；快照 `pages/agent-sdk__python.md` 第 3568 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `SandboxSettings` | `class SandboxSettings(TypedDict, total=False):` | 类型声明 | 3573 |
| `SandboxSettings.enabled` | `bool` | 默认：False | 3574, 3585 |
| `SandboxSettings.autoAllowBashIfSandboxed` | `bool` | 默认：True | 3575, 3586 |
| `SandboxSettings.excludedCommands` | `list[str]` | 默认：[] | 3576, 3587 |
| `SandboxSettings.allowUnsandboxedCommands` | `bool` | 默认：True | 3577, 3588 |
| `SandboxSettings.network` | `SandboxNetworkConfig` | 默认：None | 3578, 3589 |
| `SandboxSettings.ignoreViolations` | `SandboxIgnoreViolations` | 默认：None | 3579, 3590 |
| `SandboxSettings.enableWeakerNestedSandbox` | `bool` | 默认：False | 3580, 3591 |

### SandboxNetworkConfig

沙箱网络配置。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#sandboxnetworkconfig)；快照 `pages/agent-sdk__python.md` 第 3636 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `SandboxNetworkConfig` | `class SandboxNetworkConfig(TypedDict, total=False):` | 类型声明 | 3641 |
| `SandboxNetworkConfig.allowedDomains` | `list[str]` | 默认：[] | 3642, 3655 |
| `SandboxNetworkConfig.deniedDomains` | `list[str]` | 默认：[] | 3643, 3656 |
| `SandboxNetworkConfig.allowManagedDomainsOnly` | `bool` | 默认：False | 3644, 3657 |
| `SandboxNetworkConfig.allowUnixSockets` | `list[str]` | 默认：[] | 3645, 3658 |
| `SandboxNetworkConfig.allowAllUnixSockets` | `bool` | 默认：False | 3646, 3659 |
| `SandboxNetworkConfig.allowLocalBinding` | `bool` | 默认：False | 3647, 3660 |
| `SandboxNetworkConfig.allowMachLookup` | `list[str]` | 默认：[] | 3648, 3661 |
| `SandboxNetworkConfig.httpProxyPort` | `int` | 默认：None | 3649, 3662 |
| `SandboxNetworkConfig.socksProxyPort` | `int` | 默认：None | 3650, 3663 |

### SandboxIgnoreViolations

过滤违规报告；匹配后仍然阻止相应访问，不是解除限制。

[官方章节](https://code.claude.com/docs/en/agent-sdk/python#sandboxignoreviolations)；快照 `pages/agent-sdk__python.md` 第 3669 行。

| 规范项 | 类型 / 签名 | 默认 / 用途 | 快照行 |
| --- | --- | --- | --- |
| `SandboxIgnoreViolations` | `SandboxIgnoreViolations = dict[str, list[str]]` | 类型联合/枚举 | 3674 |

## 外部存储跨页补充

下列名称来自独立官方存储页；该页未提供每个函数完整 Python 签名，本档案不虚构签名或本地验收。

| 名称 | 用途 |
| --- | --- |
| `list_sessions_from_store` | 枚举会话 |
| `get_session_info_from_store` | 读会话元数据 |
| `get_session_messages_from_store` | 读有效消息链 |
| `list_subagents_from_store` | 枚举子Agent |
| `get_subagent_messages_from_store` | 读子Agent消息 |
| `rename_session_via_store` | 改标题 |
| `tag_session_via_store` | 改标签 |
| `delete_session_via_store` | 删除历史 |
| `fork_session_via_store` | 新建分支 |

来源：[官方存储支持范围](https://code.claude.com/docs/en/agent-sdk/session-storage#supported-on)。`SessionStore` 必需方法为 `append/load`，可选方法为 `list_sessions/list_session_summaries/delete/list_subkeys`。`fold_session_summary`用于摘要折叠，`claude_agent_sdk.testing.run_session_store_conformance`用于适配器契约检查。TypeScript `startup()`没有 Python 等价入口。

| 存储成员 | 签名 / 类型 | 用途 |
| --- | --- | --- |
| `SessionKey.project_key` | `str` | 项目目录的稳定编码 |
| `SessionKey.session_id` | `str` | 原生会话ID |
| `SessionKey.subpath` | `NotRequired[str]` | 子Agent或侧车记录的路径后缀 |
| `SessionStore.append` | `async append(self, key: SessionKey, entries: list[SessionStoreEntry]) -> None` | 必需：按顺序追加记录 |
| `SessionStore.load` | `async load(self, key: SessionKey) -> list[SessionStoreEntry] \| None` | 必需：返回完整记录，未知会话返回None |
| `SessionStore.list_sessions` | `async list_sessions(self, project_key: str) -> list[SessionStoreListEntry]` | 可选：枚举项目会话 |
| `SessionStore.list_session_summaries` | `async list_session_summaries(self, project_key: str) -> list[SessionSummaryEntry]` | 可选：批量会话摘要 |
| `SessionStore.delete` | `async delete(self, key: SessionKey) -> None` | 可选：删除历史及关联子记录 |
| `SessionStore.list_subkeys` | `async list_subkeys(self, key: SessionListSubkeysKey) -> list[str]` | 可选：发现子Agent及侧车记录 |
| `SessionSummaryEntry.session_id` | `str` | 会话ID |
| `SessionSummaryEntry.mtime` | `int` | 摘要持久化时间 |
| `SessionSummaryEntry.data` | `dict[str, Any]` | SDK管理的不透明摘要 |

来源：[官方存储接口](https://code.claude.com/docs/en/agent-sdk/session-storage#the-sessionstore-interface)。`SessionStoreEntry`是SDK所有的原生JSON记录，不按界面消息自行裁剪；文档没有在本页穷举其全部CLI内部联合变体。

## 完整性与复现

- 命名 API/类型章节：115；合并后规范项：850。
- 结构化表格：50；字段/参数/方法行：303；声明/结构代码块：139。
- 所有已识别表格行已映射：true；重复规范ID：0。
- 运行 `node scripts/claude-reference-python.mjs` 从相同快照重建；升级先刷新来源再比较 [python-inventory.json](python-inventory.json)。
- 快照SHA-256：`9f3b472f55331fb37ca576943b9a3d3a0ab10754e5bc5f5d15cd6a34bf02d26e`。
