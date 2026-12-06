# SDK 0.1.23 静态声明清单

本清单从官方 PyPI wheel 的 Apache-2.0 Python 源码静态提取；未导入 SDK、未执行编译运行时。签名/字段属于声明证据，不构成运行验收或长期稳定承诺。详见 [SDK 接入档案](SDK.md)。

共 43 个源码文件、865 个唯一键。按 module/owner/name/kind 去重，同名不同所属对象保留；函数重载合并记录。排除测试、生成 protobuf、私有名称；继承字段需沿 bases 查看，Pydantic 自动生成方法不展开。

源码 Copyright 2026 Google LLC，Apache-2.0。来源及许可证见 [SDK-LICENSE.txt](SDK-LICENSE.txt)。

## google.antigravity.agent

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `Agent` | class | google/antigravity/agent.py:153 |
| Agent | `beta: ClassVar[beta_lib.BetaNamespace] = beta_lib.BetaNamespace()` | field | google/antigravity/agent.py:156 |
| Agent | `__init__(self, config: connection_module.AgentConfig)` | method | google/antigravity/agent.py:158 |
| Agent | `async __aenter__(self) -> 'Agent'` | method | google/antigravity/agent.py:183 |
| Agent | `async __aexit__(self, exc_type, exc_val, exc_tb)` | method | google/antigravity/agent.py:254 |
| Agent | `async chat(self, prompt: types.Content) -> types.ChatResponse` | method | google/antigravity/agent.py:268 |
| Agent | `async run_workflow(self, workflow: Callable[[], Any] \| workflow_lib.WorkflowDefinition \| None=None, script_path: str \| os.PathLike[str] \| None=None, description: str='', args: Mapping[str, Any] \| None=None) -> types.WorkflowResult` | method / beta | google/antigravity/agent.py:299 |
| Agent | `is_started(self) -> bool` | property | google/antigravity/agent.py:438 |
| Agent | `conversation(self) -> conversation_lib.Conversation` | property | google/antigravity/agent.py:443 |
| Agent | `conversation_id(self) -> str \| None` | property | google/antigravity/agent.py:460 |
| Agent | `sandbox_status(self) -> types.SandboxStatus \| None` | property | google/antigravity/agent.py:472 |

## google.antigravity.beta

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `T = TypeVar('T')` | alias_or_constant | google/antigravity/beta/__init__.py:39 |
| module | `is_beta(obj: Any) -> bool` | function | google/antigravity/beta/__init__.py:52 |
| module | `BetaNamespace` | class | google/antigravity/beta/__init__.py:128 |
| BetaNamespace | `is_beta = staticmethod(is_beta)` | value | google/antigravity/beta/__init__.py:131 |
| module | `beta(obj_or_name: Any=None, /) -> Any` | function | google/antigravity/beta/__init__.py:225 |

## google.antigravity.connections.connection

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `normalize_wire_path(path: str) -> str` | function | google/antigravity/connections/connection.py:47 |
| module | `normalize_workspace_path(path: str \| os.PathLike[str]) -> str` | function | google/antigravity/connections/connection.py:72 |
| module | `normalize_workspace_paths(workspaces: Sequence[str \| os.PathLike[str]] \| str \| os.PathLike[str] \| None, *, default_to_cwd: bool=False) -> list[str]` | function | google/antigravity/connections/connection.py:86 |
| module | `make_step_id(trajectory_id: str, step_index: int) -> str` | function | google/antigravity/connections/connection.py:107 |
| module | `resolve_active_tools(cfg: types.CapabilitiesConfig \| types.SubagentCapabilities \| None, *, defaults: list[types.BuiltinTools] \| None=None) -> set[types.BuiltinTools]` | function | google/antigravity/connections/connection.py:112 |
| module | `AgentConfig` | class | google/antigravity/connections/connection.py:138 |
| AgentConfig | `model_config = pydantic.ConfigDict(arbitrary_types_allowed=True)` | value | google/antigravity/connections/connection.py:146 |
| AgentConfig | `system_instructions: str \| types.SystemInstructions \| None = None` | field | google/antigravity/connections/connection.py:148 |
| AgentConfig | `capabilities: types.CapabilitiesConfig = pydantic.Field(default_factory=lambda: types.CapabilitiesConfig(enabled_tools=types.BuiltinTools.read_only()))` | field | google/antigravity/connections/connection.py:149 |
| AgentConfig | `tools: list[Callable[..., Any] \| str] = pydantic.Field(default_factory=list)` | field | google/antigravity/connections/connection.py:154 |
| AgentConfig | `policies: list[policy.Policy] = pydantic.Field(default_factory=list)` | field | google/antigravity/connections/connection.py:155 |
| AgentConfig | `hooks: list[hooks_mod.Hook] = pydantic.Field(default_factory=list)` | field | google/antigravity/connections/connection.py:156 |
| AgentConfig | `triggers: list[triggers_mod.Trigger] = pydantic.Field(default_factory=list)` | field | google/antigravity/connections/connection.py:157 |
| AgentConfig | `mcp_servers: list[types.McpServerConfig] = pydantic.Field(default_factory=list)` | field | google/antigravity/connections/connection.py:158 |
| AgentConfig | `workspaces: list[str] = pydantic.Field(default_factory=list)` | field | google/antigravity/connections/connection.py:161 |
| AgentConfig | `conversation_id: str \| None = None` | field | google/antigravity/connections/connection.py:162 |
| AgentConfig | `session_continuation_mode: types.SessionContinuationMode \| None = None` | field | google/antigravity/connections/connection.py:163 |
| AgentConfig | `save_dir: str \| None = None` | field | google/antigravity/connections/connection.py:164 |
| AgentConfig | `app_data_dir: str \| None = None` | field | google/antigravity/connections/connection.py:165 |
| AgentConfig | `response_schema: dict[str, Any] \| type[pydantic.BaseModel] \| str \| None = None` | field | google/antigravity/connections/connection.py:166 |
| AgentConfig | `skills_paths: list[str] = pydantic.Field(default_factory=list)` | field | google/antigravity/connections/connection.py:167 |
| AgentConfig | `inline_skills: list[types.InlineSkill] = pydantic.Field(default_factory=list)` | field | google/antigravity/connections/connection.py:168 |
| AgentConfig | `subagents: list[types.SubagentConfig] = pydantic.Field(default_factory=list)` | field | google/antigravity/connections/connection.py:169 |
| AgentConfig | `debug_config: DebugConfig \| None = None` | field | google/antigravity/connections/connection.py:170 |
| AgentConfig | `retry_config: types.RetryConfig \| None = None` | field | google/antigravity/connections/connection.py:173 |
| AgentConfig | `budget_config: types.BudgetConfig \| None = None` | field | google/antigravity/connections/connection.py:174 |
| AgentConfig | `compaction_config: types.CompactionConfig \| None = None` | field | google/antigravity/connections/connection.py:175 |
| AgentConfig | `model_copy(self, *, update: Mapping[str, Any] \| None=None, deep: bool=False) -> 'AgentConfig'` | method | google/antigravity/connections/connection.py:284 |
| AgentConfig | `lightweight(self: Self) -> Self` | method | google/antigravity/connections/connection.py:400 |
| AgentConfig | `eval(self: Self, thinking_level: types.ThinkingLevel \| None=types.ThinkingLevel.HIGH) -> Self` | method | google/antigravity/connections/connection.py:410 |
| AgentConfig | `create_strategy(self, *, tool_runner: Any, hook_runner: Any) -> 'ConnectionStrategy'` | method | google/antigravity/connections/connection.py:534 |
| module | `Connection` | class | google/antigravity/connections/connection.py:558 |
| Connection | `is_idle(self) -> bool` | property | google/antigravity/connections/connection.py:566 |
| Connection | `conversation_id(self) -> str` | property | google/antigravity/connections/connection.py:576 |
| Connection | `debug_config(self) -> DebugConfig \| None` | property | google/antigravity/connections/connection.py:581 |
| Connection | `cumulative_usage(self) -> types.UsageMetadata` | property | google/antigravity/connections/connection.py:586 |
| Connection | `trajectory_usages(self) -> dict[str, types.UsageMetadata]` | property | google/antigravity/connections/connection.py:595 |
| Connection | `sandbox_status(self) -> types.SandboxStatus \| None` | property | google/antigravity/connections/connection.py:604 |
| Connection | `async send(self, prompt: types.Content \| None, **kwargs: Any) -> None` | method | google/antigravity/connections/connection.py:622 |
| Connection | `receive_steps(self) -> AsyncIterator[types.Step]` | method | google/antigravity/connections/connection.py:632 |
| Connection | `async disconnect(self) -> None` | method | google/antigravity/connections/connection.py:643 |
| Connection | `async cancel(self) -> None` | method | google/antigravity/connections/connection.py:647 |
| Connection | `async wait_for_idle(self) -> None` | method | google/antigravity/connections/connection.py:651 |
| Connection | `async wait_for_wakeup(self, timeout: float=300.0) -> bool` | method | google/antigravity/connections/connection.py:655 |
| Connection | `async send_trigger_notification(self, content: str) -> None` | method | google/antigravity/connections/connection.py:678 |
| module | `ConnectionStrategy` | class | google/antigravity/connections/connection.py:687 |
| ConnectionStrategy | `connect(self) -> Connection` | method | google/antigravity/connections/connection.py:696 |
| ConnectionStrategy | `async __aenter__(self) -> None` | method | google/antigravity/connections/connection.py:711 |
| ConnectionStrategy | `async __aexit__(self, exc_type, exc_val, exc_tb) -> None` | method | google/antigravity/connections/connection.py:716 |
| ConnectionStrategy | `debug_config(self) -> DebugConfig \| None` | property | google/antigravity/connections/connection.py:727 |
| module | `DebugConfig` | class | google/antigravity/connections/connection.py:732 |
| DebugConfig | `model_config = pydantic.ConfigDict(arbitrary_types_allowed=True)` | value | google/antigravity/connections/connection.py:739 |
| DebugConfig | `enable_server_side_tracing: bool = True` | field | google/antigravity/connections/connection.py:742 |
| DebugConfig | `logging_level: int \| str \| None = logging.DEBUG` | field | google/antigravity/connections/connection.py:744 |
| DebugConfig | `apply_logging(self) -> None` | method | google/antigravity/connections/connection.py:746 |

## google.antigravity.connections.local.event_processor

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `IDLE_SENTINEL = object()` | alias_or_constant | google/antigravity/connections/local/event_processor.py:44 |
| module | `CLOSE_SENTINEL = None` | alias_or_constant | google/antigravity/connections/local/event_processor.py:45 |
| module | `parse_usage_metadata(usage_metadata: localharness_pb2.UsageMetadata) -> types.UsageMetadata` | function | google/antigravity/connections/local/event_processor.py:197 |
| module | `LocalConnectionStep` | class | google/antigravity/connections/local/event_processor.py:307 |
| LocalConnectionStep | `http_code: int = 0` | field | google/antigravity/connections/local/event_processor.py:310 |
| LocalConnectionStep | `from_dict(cls, step_dict: dict[str, Any]) -> 'LocalConnectionStep'` | method | google/antigravity/connections/local/event_processor.py:313 |
| module | `InitializeResult` | class | google/antigravity/connections/local/event_processor.py:479 |
| InitializeResult | `history: list[types.Step]` | field | google/antigravity/connections/local/event_processor.py:482 |
| InitializeResult | `cumulative_usage: types.UsageMetadata \| None` | field | google/antigravity/connections/local/event_processor.py:483 |
| InitializeResult | `trajectory_usages: dict[str, types.UsageMetadata]` | field | google/antigravity/connections/local/event_processor.py:484 |
| InitializeResult | `sandbox_status: types.SandboxStatus \| None` | field | google/antigravity/connections/local/event_processor.py:485 |
| module | `parse_initialize_response(init_resp: localharness_pb2.InitializeConversationResponse) -> InitializeResult` | function | google/antigravity/connections/local/event_processor.py:488 |
| module | `BaseLocalEventProcessor` | class | google/antigravity/connections/local/event_processor.py:531 |
| BaseLocalEventProcessor | `__init__(self, *, hook_runner: h_runner.HookRunner \| None=None, tool_runner: t_runner.ToolRunner \| None=None, dynamic_policy_map: dict[str, policy_lib.Policy] \| None=None, initial_usage: types.UsageMetadata \| None=None, initial_trajectory_usages: dict[str, types.UsageMetadata] \| None=None)` | method | google/antigravity/connections/local/event_processor.py:534 |
| BaseLocalEventProcessor | `reset_for_turn(self) -> None` | method | google/antigravity/connections/local/event_processor.py:567 |
| BaseLocalEventProcessor | `cumulative_usage(self) -> types.UsageMetadata` | property | google/antigravity/connections/local/event_processor.py:578 |
| BaseLocalEventProcessor | `trajectory_usages(self) -> dict[str, types.UsageMetadata]` | property | google/antigravity/connections/local/event_processor.py:583 |
| BaseLocalEventProcessor | `async cancel_background_tasks(self) -> None` | method | google/antigravity/connections/local/event_processor.py:592 |
| BaseLocalEventProcessor | `async process_event(self, event: Any) -> None` | method | google/antigravity/connections/local/event_processor.py:610 |
| BaseLocalEventProcessor | `tool_result_to_dict(self, result: types.ToolResult) -> dict[str, Any]` | method | google/antigravity/connections/local/event_processor.py:683 |
| module | `LocalHarnessEventProcessor` | class | google/antigravity/connections/local/event_processor.py:807 |
| LocalHarnessEventProcessor | `__init__(self, *, send_input_event_fn: Callable[[localharness_pb2.InputEvent], Coroutine[Any, Any, None]], hook_runner: h_runner.HookRunner \| None=None, tool_runner: t_runner.ToolRunner \| None=None, dynamic_policy_map: dict[str, policy_lib.Policy] \| None=None, initial_usage: types.UsageMetadata \| None=None, initial_trajectory_usages: dict[str, types.UsageMetadata] \| None=None)` | method | google/antigravity/connections/local/event_processor.py:810 |
| LocalHarnessEventProcessor | `async process_event(self, event: localharness_pb2.OutputEvent) -> None` | method | google/antigravity/connections/local/event_processor.py:843 |
| LocalHarnessEventProcessor | `async handle_question_request(self, step_update: localharness_pb2.StepUpdate) -> None` | method | google/antigravity/connections/local/event_processor.py:989 |
| LocalHarnessEventProcessor | `async handle_tool_confirmation_request(self, step_update: localharness_pb2.StepUpdate) -> None` | method | google/antigravity/connections/local/event_processor.py:1074 |
| LocalHarnessEventProcessor | `async handle_tool_call(self, tool_call: localharness_pb2.ToolCall) -> None` | method | google/antigravity/connections/local/event_processor.py:1099 |

## google.antigravity.connections.local.hook_router

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `HookRouter` | class | google/antigravity/connections/local/hook_router.py:65 |
| HookRouter | `__init__(self, hook_runner: hook_runner_lib.HookRunner, event_sender: Callable[[localharness_pb2.InputEvent], Coroutine[Any, Any, None]], result_extractor: Callable[[str, str], Any] \| None=None)` | method | google/antigravity/connections/local/hook_router.py:68 |
| HookRouter | `current_turn_context(self) -> Any` | property | google/antigravity/connections/local/hook_router.py:111 |
| HookRouter | `async handle(self, req: localharness_pb2.CallHookRequest) -> None` | method | google/antigravity/connections/local/hook_router.py:361 |

## google.antigravity.connections.local.interactions_config_converter

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `callable_to_function_tool_dict(fn: Callable[..., Any], tool_runner: t_runner.ToolRunner \| None=None) -> dict[str, Any]` | function | google/antigravity/connections/local/interactions_config_converter.py:60 |
| module | `build_create_interaction_event(*, models: Sequence[types.ModelTarget] \| None=None, system_instructions: str \| types.SystemInstructions \| None=None, capabilities_config: types.CapabilitiesConfig \| None=None, compaction_config: types.CompactionConfig \| None=None, conversation_id: str \| None=None, session_continuation_mode: types.SessionContinuationMode \| None=None, workspaces: Sequence[str] \| None=None, skills_paths: Sequence[str] \| None=None, app_data_dir: str \| None=None, mcp_servers: Sequence[types.McpServerConfig] \| None=None, subagents: Sequence[types.SubagentConfig] \| None=None, retry_config: types.RetryConfig \| None=None, budget_config: types.BudgetConfig \| None=None, policies: Sequence[policy.Policy \| Sequence[policy.Policy]] \| None=None, tools: Sequence[Callable[..., Any] \| str] \| None=None, tool_runner: t_runner.ToolRunner \| None=None, hook_runner: h_runner.HookRunner \| None=None, initial_trajectory: bytes \| None=None) -> dict[str, Any]` | function | google/antigravity/connections/local/interactions_config_converter.py:606 |
| module | `content_to_user_input_event(content: types.Content) -> dict[str, Any]` | function | google/antigravity/connections/local/interactions_config_converter.py:840 |
| module | `tool_result_to_function_result_event(call_id: str, tool_name: str, result_dict: dict[str, Any] \| None=None, error_message: str \| None=None) -> dict[str, Any]` | function | google/antigravity/connections/local/interactions_config_converter.py:862 |
| module | `question_responses_to_elicitation_result_events(elicitation_ids: Sequence[str], responses: Sequence[types.QuestionResponse] \| None=None, *, cancelled: bool=False) -> list[dict[str, Any]]` | function | google/antigravity/connections/local/interactions_config_converter.py:883 |
| module | `build_cancel_interaction_event() -> dict[str, Any]` | function | google/antigravity/connections/local/interactions_config_converter.py:918 |
| module | `build_complete_interaction_event() -> dict[str, Any]` | function | google/antigravity/connections/local/interactions_config_converter.py:923 |

## google.antigravity.connections.local.interactions_connection

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `InteractionsConnection` | class | google/antigravity/connections/local/interactions_connection.py:34 |
| InteractionsConnection | `__init__(self, process: subprocess.Popen[bytes] \| None, ws: Any, root_interaction_id: str='', tool_runner: t_runner.ToolRunner \| None=None, hook_runner: h_runner.HookRunner \| None=None, initial_history: Sequence[types.Step] \| None=None, env: dict[str, str] \| None=None, debug_config: connection.DebugConfig \| None=None, dynamic_policy_map: dict[str, policy.Policy] \| None=None, initial_usage: types.UsageMetadata \| None=None, initial_trajectory_usages: dict[str, types.UsageMetadata] \| None=None, sandbox_status: types.SandboxStatus \| None=None)` | method | google/antigravity/connections/local/interactions_connection.py:37 |
| InteractionsConnection | `async send(self, prompt: types.Content \| None, **kwargs: Any) -> None` | method | google/antigravity/connections/local/interactions_connection.py:93 |
| InteractionsConnection | `async cancel(self) -> None` | method | google/antigravity/connections/local/interactions_connection.py:104 |
| InteractionsConnection | `async send_trigger_notification(self, content: str) -> None` | method | google/antigravity/connections/local/interactions_connection.py:112 |
| module | `InteractionsConnectionStrategy` | class | google/antigravity/connections/local/interactions_connection.py:137 |
| InteractionsConnectionStrategy | `async __aenter__(self) -> None` | method | google/antigravity/connections/local/interactions_connection.py:163 |

## google.antigravity.connections.local.interactions_event_processor

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `InteractionsEventProcessor` | class | google/antigravity/connections/local/interactions_event_processor.py:102 |
| InteractionsEventProcessor | `__init__(self, *, send_json_event_fn: Callable[[dict[str, Any]], Coroutine[Any, Any, None]], root_interaction_id: str='', hook_runner: h_runner.HookRunner \| None=None, tool_runner: t_runner.ToolRunner \| None=None, dynamic_policy_map: dict[str, policy_lib.Policy] \| None=None, initial_usage: types.UsageMetadata \| None=None, initial_trajectory_usages: dict[str, types.UsageMetadata] \| None=None)` | method | google/antigravity/connections/local/interactions_event_processor.py:105 |
| InteractionsEventProcessor | `reset_for_turn(self) -> None` | method | google/antigravity/connections/local/interactions_event_processor.py:136 |
| InteractionsEventProcessor | `async process_event(self, event: dict[str, Any]) -> None` | method | google/antigravity/connections/local/interactions_event_processor.py:142 |
| InteractionsEventProcessor | `async handle_function_invocation(self, event: dict[str, Any]) -> None` | method | google/antigravity/connections/local/interactions_event_processor.py:603 |

## google.antigravity.connections.local.interactions_step_assembler

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `ParsedElicitation` | class | google/antigravity/connections/local/interactions_step_assembler.py:99 |
| ParsedElicitation | `elicitation_id: str` | field | google/antigravity/connections/local/interactions_step_assembler.py:102 |
| ParsedElicitation | `group_key: str` | field | google/antigravity/connections/local/interactions_step_assembler.py:103 |
| ParsedElicitation | `trajectory_id: str` | field | google/antigravity/connections/local/interactions_step_assembler.py:104 |
| ParsedElicitation | `step_index: int` | field | google/antigravity/connections/local/interactions_step_assembler.py:105 |
| ParsedElicitation | `question: types.AskQuestionEntry` | field | google/antigravity/connections/local/interactions_step_assembler.py:106 |
| module | `StepAssemblyResult` | class | google/antigravity/connections/local/interactions_step_assembler.py:110 |
| StepAssemblyResult | `step: event_processor.LocalConnectionStep \| None = None` | field | google/antigravity/connections/local/interactions_step_assembler.py:113 |
| StepAssemblyResult | `dispatch_pre: bool = False` | field | google/antigravity/connections/local/interactions_step_assembler.py:114 |
| StepAssemblyResult | `dispatch_post: bool = False` | field | google/antigravity/connections/local/interactions_step_assembler.py:115 |
| StepAssemblyResult | `step_usage: types.UsageMetadata \| None = None` | field | google/antigravity/connections/local/interactions_step_assembler.py:116 |
| StepAssemblyResult | `trajectory_id: str = ''` | field | google/antigravity/connections/local/interactions_step_assembler.py:117 |
| StepAssemblyResult | `elicitation: ParsedElicitation \| None = None` | field | google/antigravity/connections/local/interactions_step_assembler.py:118 |
| module | `parse_interaction_usage(usage_dict: dict[str, Any] \| None) -> types.UsageMetadata \| None` | function | google/antigravity/connections/local/interactions_step_assembler.py:143 |
| module | `InteractionsStepAssembler` | class | google/antigravity/connections/local/interactions_step_assembler.py:276 |
| InteractionsStepAssembler | `__init__(self, root_interaction_id: str='')` | method | google/antigravity/connections/local/interactions_step_assembler.py:279 |
| InteractionsStepAssembler | `root_interaction_id(self) -> str` | property | google/antigravity/connections/local/interactions_step_assembler.py:289 |
| InteractionsStepAssembler | `set_root_interaction_id(self, interaction_id: str) -> None` | method | google/antigravity/connections/local/interactions_step_assembler.py:292 |
| InteractionsStepAssembler | `record_parent_trajectory(self, sub_interaction_id: str, parent_interaction_id: str) -> None` | method | google/antigravity/connections/local/interactions_step_assembler.py:296 |
| InteractionsStepAssembler | `handle_step_start(self, event: dict[str, Any]) -> StepAssemblyResult` | method | google/antigravity/connections/local/interactions_step_assembler.py:324 |
| InteractionsStepAssembler | `handle_step_delta(self, event: dict[str, Any]) -> StepAssemblyResult` | method | google/antigravity/connections/local/interactions_step_assembler.py:594 |
| InteractionsStepAssembler | `handle_step_stop(self, event: dict[str, Any]) -> StepAssemblyResult` | method | google/antigravity/connections/local/interactions_step_assembler.py:656 |

## google.antigravity.connections.local.litert_connection

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `LiteRTConnectionStrategy` | class | google/antigravity/connections/local/litert_connection.py:47 |
| LiteRTConnectionStrategy | `__init__(self, *, model_path: str, backend: litert_connection_config.LiteRTBackend, enable_speculative_decoding: bool=False, cache_dir: str \| None=None, audio_backend: litert_connection_config.LiteRTBackend \| None=None, vision_backend: litert_connection_config.LiteRTBackend \| None=None, port: int=0, download_if_missing: bool=False, compaction_config: types.CompactionConfig \| None=None, **kwargs: Any)` | method | google/antigravity/connections/local/litert_connection.py:52 |
| LiteRTConnectionStrategy | `async __aenter__(self) -> None` | method | google/antigravity/connections/local/litert_connection.py:173 |
| LiteRTConnectionStrategy | `async __aexit__(self, exc_type, exc_val, exc_tb) -> None` | method | google/antigravity/connections/local/litert_connection.py:405 |

## google.antigravity.connections.local.litert_connection_config

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `derive_litert_compaction_config(max_kv_cache_tokens: int=_DEFAULT_MAX_KV_CACHE_TOKENS, max_output_tokens: int=_DEFAULT_MAX_OUTPUT_TOKENS) -> types.CompactionConfig` | function | google/antigravity/connections/local/litert_connection_config.py:39 |
| module | `LiteRTBackend` | class | google/antigravity/connections/local/litert_connection_config.py:80 |
| LiteRTBackend | `CPU = 'cpu'` | value | google/antigravity/connections/local/litert_connection_config.py:81 |
| LiteRTBackend | `GPU = 'gpu'` | value | google/antigravity/connections/local/litert_connection_config.py:82 |
| LiteRTBackend | `NPU = 'npu'` | value | google/antigravity/connections/local/litert_connection_config.py:83 |
| module | `LiteRTAgentConfig` | class | google/antigravity/connections/local/litert_connection_config.py:86 |
| LiteRTAgentConfig | `model_path: str = pydantic.Field(..., description='Path to the .litertlm model file.')` | field | google/antigravity/connections/local/litert_connection_config.py:89 |
| LiteRTAgentConfig | `backend: LiteRTBackend = pydantic.Field(default=LiteRTBackend.GPU, description='Hardware backend (cpu, gpu, npu).')` | field | google/antigravity/connections/local/litert_connection_config.py:92 |
| LiteRTAgentConfig | `enable_speculative_decoding: bool = pydantic.Field(default=False, description='Enable speculative decoding (Multi-Token Prediction).')` | field | google/antigravity/connections/local/litert_connection_config.py:96 |
| LiteRTAgentConfig | `cache_dir: str \| None = pydantic.Field(default=None, description='Path to a writable directory for compilation caching.')` | field | google/antigravity/connections/local/litert_connection_config.py:100 |
| LiteRTAgentConfig | `audio_backend: LiteRTBackend \| None = pydantic.Field(default=None, description='Backend override for audio processing.')` | field | google/antigravity/connections/local/litert_connection_config.py:104 |
| LiteRTAgentConfig | `vision_backend: LiteRTBackend \| None = pydantic.Field(default=None, description='Backend override for vision/image processing.')` | field | google/antigravity/connections/local/litert_connection_config.py:108 |
| LiteRTAgentConfig | `port: int = pydantic.Field(default=0, description='The port to bind the local server to. 0 picks a random port.')` | field | google/antigravity/connections/local/litert_connection_config.py:112 |
| LiteRTAgentConfig | `download_if_missing: bool = pydantic.Field(default=False, description='Automatically download weights. Defaults to False.')` | field | google/antigravity/connections/local/litert_connection_config.py:118 |
| LiteRTAgentConfig | `__init__(self, *, model_path: str, backend: LiteRTBackend \| str=LiteRTBackend.GPU, enable_speculative_decoding: bool=False, cache_dir: str \| None=None, audio_backend: LiteRTBackend \| str \| None=None, vision_backend: LiteRTBackend \| str \| None=None, port: int=0, download_if_missing: bool=False, system_instructions: str \| types.SystemInstructions \| None=None, capabilities: types.CapabilitiesConfig \| None=None, tools: list[Callable[..., Any]] \| None=None, policies: list[policy.Policy] \| None=None, hooks: list[hooks_mod.Hook] \| None=None, triggers: list[triggers_mod.Trigger] \| None=None, mcp_servers: list[types.McpServerConfig] \| None=None, subagents: list[types.SubagentConfig] \| None=None, workspaces: list[str] \| None=None, conversation_id: str \| None=None, save_dir: str \| None=None, app_data_dir: str \| None=None, response_schema: dict[str, Any] \| type[pydantic.BaseModel] \| str \| None=None, skills_paths: list[str] \| None=None, inline_skills: list[types.InlineSkill] \| None=None, compaction_config: types.CompactionConfig \| None=None, **kwargs: Any)` | method | google/antigravity/connections/local/litert_connection_config.py:123 |
| LiteRTAgentConfig | `create_strategy(self, *, tool_runner: Any, hook_runner: Any) -> 'connection.ConnectionStrategy'` | method | google/antigravity/connections/local/litert_connection_config.py:172 |

## google.antigravity.connections.local.litert_server

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `OpenAITool` | class | google/antigravity/connections/local/litert_server.py:43 |
| OpenAITool | `__init__(self, description: dict[str, Any])` | method | google/antigravity/connections/local/litert_server.py:46 |
| OpenAITool | `get_tool_description(self) -> dict[str, Any]` | method | google/antigravity/connections/local/litert_server.py:49 |
| OpenAITool | `execute(self, param: Any) -> Any` | method | google/antigravity/connections/local/litert_server.py:52 |
| module | `LiteRTOpenAIServer` | class | google/antigravity/connections/local/litert_server.py:89 |
| LiteRTOpenAIServer | `__init__(self, server_address: tuple[str, int], RequestHandlerClass: type[http.server.BaseHTTPRequestHandler], engine: Any, model_name: str, max_output_tokens: int=16384, thinking_token_budget: int \| None=8192)` | method | google/antigravity/connections/local/litert_server.py:106 |
| LiteRTOpenAIServer | `close_conversation(self) -> None` | method | google/antigravity/connections/local/litert_server.py:124 |
| LiteRTOpenAIServer | `handle_error(self, request: Any, client_address: tuple[str, int] \| str) -> None` | method | google/antigravity/connections/local/litert_server.py:135 |
| module | `LiteRTOpenAIHandler` | class | google/antigravity/connections/local/litert_server.py:320 |
| LiteRTOpenAIHandler | `log_message(self, format_str: str, *args: Any) -> None` | method | google/antigravity/connections/local/litert_server.py:323 |
| LiteRTOpenAIHandler | `address_string(self) -> str` | method | google/antigravity/connections/local/litert_server.py:326 |
| LiteRTOpenAIHandler | `handle(self) -> None` | method | google/antigravity/connections/local/litert_server.py:330 |
| LiteRTOpenAIHandler | `do_GET(self) -> None` | method | google/antigravity/connections/local/litert_server.py:346 |
| LiteRTOpenAIHandler | `do_POST(self) -> None` | method | google/antigravity/connections/local/litert_server.py:367 |

## google.antigravity.connections.local.local_connection

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `LocalConnectionStep = event_processor.LocalConnectionStep` | alias_or_constant | google/antigravity/connections/local/local_connection.py:48 |
| module | `IDLE_SENTINEL = event_processor.IDLE_SENTINEL` | alias_or_constant | google/antigravity/connections/local/local_connection.py:49 |
| module | `CLOSE_SENTINEL = event_processor.CLOSE_SENTINEL` | alias_or_constant | google/antigravity/connections/local/local_connection.py:50 |
| module | `to_proto_session_continuation_mode(mode: types.SessionContinuationMode \| None) -> localharness_pb2.HarnessConfig.SessionContinuationMode` | function | google/antigravity/connections/local/local_connection.py:69 |
| module | `to_proto_agent_behavior(behavior: types.AgentBehavior \| None) -> localharness_pb2.AgentBehavior` | function | google/antigravity/connections/local/local_connection.py:86 |
| module | `to_proto_model_type(model_type: types.ModelType) -> localharness_pb2.ModelType` | function | google/antigravity/connections/local/local_connection.py:94 |
| module | `to_proto_compaction_config(compaction_config: types.CompactionConfig \| None, capabilities: types.CapabilitiesConfig \| None) -> tuple[localharness_pb2.CompactionConfig \| None, int]` | function | google/antigravity/connections/local/local_connection.py:104 |
| module | `build_gemini_options_proto(options: types.GeminiModelOptions \| None) -> localharness_pb2.GeminiModelOptions` | function | google/antigravity/connections/local/local_connection.py:127 |
| module | `build_retry_config_proto(config: types.RetryConfig \| None) -> localharness_pb2.RetryConfig \| None` | function | google/antigravity/connections/local/local_connection.py:145 |
| module | `build_budget_config_proto(config: types.BudgetConfig \| None) -> localharness_pb2.BudgetConfig \| None` | function | google/antigravity/connections/local/local_connection.py:172 |
| module | `build_tool_output_truncation_proto(config: types.ToolOutputTruncationConfig \| None) -> localharness_pb2.ToolOutputTruncation \| None` | function | google/antigravity/connections/local/local_connection.py:207 |
| module | `build_models_proto(models: list[types.ModelTarget]) -> list[localharness_pb2.ModelConfig]` | function | google/antigravity/connections/local/local_connection.py:218 |
| module | `callable_to_tool_proto(fn: Callable[..., Any], tool_runner: t_runner.ToolRunner \| None=None) -> localharness_pb2.Tool` | function | google/antigravity/connections/local/local_connection.py:262 |
| module | `warn_if_sandbox_unavailable(run_command_cfg: localharness_pb2.RunCommandToolConfig, sandbox_status: types.SandboxStatus \| None) -> None` | function | google/antigravity/connections/local/local_connection.py:319 |
| module | `LocalConnection` | class | google/antigravity/connections/local/local_connection.py:344 |
| LocalConnection | `__init__(self, process: subprocess.Popen[bytes] \| None, ws: Any, tool_runner: t_runner.ToolRunner \| None=None, hook_runner: h_runner.HookRunner \| None=None, initial_history: Sequence[types.Step] \| None=None, env: dict[str, str] \| None=None, debug_config: connection.DebugConfig \| None=None, dynamic_policy_map: dict[str, 'policy.Policy'] \| None=None, initial_usage: types.UsageMetadata \| None=None, initial_trajectory_usages: dict[str, types.UsageMetadata] \| None=None, sandbox_status: types.SandboxStatus \| None=None)` | method | google/antigravity/connections/local/local_connection.py:347 |
| LocalConnection | `is_idle(self) -> bool` | property | google/antigravity/connections/local/local_connection.py:414 |
| LocalConnection | `debug_config(self) -> connection.DebugConfig \| None` | property | google/antigravity/connections/local/local_connection.py:425 |
| LocalConnection | `conversation_id(self) -> str` | property | google/antigravity/connections/local/local_connection.py:430 |
| LocalConnection | `cumulative_usage(self) -> types.UsageMetadata` | property | google/antigravity/connections/local/local_connection.py:435 |
| LocalConnection | `trajectory_usages(self) -> dict[str, types.UsageMetadata]` | property | google/antigravity/connections/local/local_connection.py:440 |
| LocalConnection | `sandbox_status(self) -> types.SandboxStatus \| None` | property | google/antigravity/connections/local/local_connection.py:446 |
| LocalConnection | `async send(self, prompt: types.Content \| None, **kwargs: Any) -> None` | method | google/antigravity/connections/local/local_connection.py:455 |
| LocalConnection | `async receive_steps(self) -> AsyncIterator[event_processor.LocalConnectionStep]` | method | google/antigravity/connections/local/local_connection.py:480 |
| LocalConnection | `async wait_for_idle(self) -> None` | method | google/antigravity/connections/local/local_connection.py:536 |
| LocalConnection | `async disconnect(self) -> None` | method | google/antigravity/connections/local/local_connection.py:571 |
| LocalConnection | `async cancel(self) -> None` | method | google/antigravity/connections/local/local_connection.py:632 |
| LocalConnection | `async send_trigger_notification(self, content: str) -> None` | method | google/antigravity/connections/local/local_connection.py:679 |
| module | `to_proto_input_content(content: types.ContentPrimitive) -> localharness_pb2.UserInput.Part` | function | google/antigravity/connections/local/local_connection.py:733 |
| module | `to_system_instructions_proto(instructions: str \| types.SystemInstructions \| None) -> localharness_pb2.SystemInstructions \| None` | function | google/antigravity/connections/local/local_connection.py:867 |
| module | `LocalConnectionStrategy` | class | google/antigravity/connections/local/local_connection.py:910 |
| LocalConnectionStrategy | `__init__(self, *, tool_runner: t_runner.ToolRunner \| None=None, hook_runner: h_runner.HookRunner \| None=None, models: list[types.ModelTarget] \| None=None, skills_paths: list[str] \| None=None, inline_skills: Sequence[types.InlineSkill] \| None=None, system_instructions: str \| types.SystemInstructions \| None=None, capabilities_config: types.CapabilitiesConfig \| None=None, compaction_config: types.CompactionConfig \| None=None, conversation_id: str \| None=None, session_continuation_mode: types.SessionContinuationMode \| None=None, save_dir: str \| None=None, workspaces: list[str] \| None=None, app_data_dir: str \| None=None, mcp_servers: Sequence[types.McpServerConfig] \| None=None, env: dict[str, str] \| None=None, subagents: list[types.SubagentConfig] \| None=None, debug_config: connection.DebugConfig \| None=None, retry_config: types.RetryConfig \| None=None, budget_config: types.BudgetConfig \| None=None, policies: list[policy.Policy] \| None=None, tools: Sequence[Callable[..., Any] \| str] \| None=None)` | method | google/antigravity/connections/local/local_connection.py:917 |
| LocalConnectionStrategy | `debug_config(self) -> connection.DebugConfig \| None` | property | google/antigravity/connections/local/local_connection.py:1439 |
| LocalConnectionStrategy | `connect(self) -> connection.Connection` | method | google/antigravity/connections/local/local_connection.py:1443 |
| LocalConnectionStrategy | `async __aenter__(self) -> None` | method | google/antigravity/connections/local/local_connection.py:1552 |
| LocalConnectionStrategy | `async __aexit__(self, exc_type, exc_val, exc_tb) -> None` | method | google/antigravity/connections/local/local_connection.py:1604 |

## google.antigravity.connections.local.local_connection_config

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `DEFAULT_APP_DATA_DIR = (pathlib.Path('~') / '.gemini' / 'antigravity').expanduser().resolve()` | alias_or_constant | google/antigravity/connections/local/local_connection_config.py:33 |
| module | `BUILTIN_TOOL_PROTO_FIELDS: dict[types.BuiltinTools, str] = {types.BuiltinTools.CREATE_FILE: 'create_file', types.BuiltinTools.EDIT_FILE: 'edit_file', types.BuiltinTools.FIND_FILE: 'find_file', types.BuiltinTools.LIST_DIR: 'list_directory', types.BuiltinTools.RUN_COMMAND: 'run_command', types.BuiltinTools.SEARCH_DIR: 'search_directory', types.BuiltinTools.VIEW_FILE: 'view_file', types.BuiltinTools.INVOKE_SUBAGENT: 'invoke_subagent', types.BuiltinTools.RUN_WORKFLOW: 'run_workflow', types.BuiltinTools.GENERATE_IMAGE: 'generate_image', types.BuiltinTools.SEARCH_WEB: 'search_web', types.BuiltinTools.READ_URL_CONTENT: 'read_url_content', types.BuiltinTools.FINISH: 'finish'}` | alias_or_constant | google/antigravity/connections/local/local_connection_config.py:38 |
| module | `PROTO_FIELD_TO_SDK_NAME: dict[str, str] = {**{v: k.value for k, v in BUILTIN_TOOL_PROTO_FIELDS.items()}, 'skill_lookup': 'skill_lookup'}` | alias_or_constant | google/antigravity/connections/local/local_connection_config.py:57 |
| module | `WIRE_PATH_ARGUMENT_KEYS: tuple[str, ...] = ('path', 'file_path', 'directory_path', 'TargetFile', 'output_path', 'script_path', 'ScriptPath')` | alias_or_constant | google/antigravity/connections/local/local_connection_config.py:66 |
| module | `normalize_wire_path = connection.normalize_wire_path` | alias_or_constant | google/antigravity/connections/local/local_connection_config.py:76 |
| module | `normalize_workspace_path = connection.normalize_workspace_path` | alias_or_constant | google/antigravity/connections/local/local_connection_config.py:77 |
| module | `normalize_workspace_paths = connection.normalize_workspace_paths` | alias_or_constant | google/antigravity/connections/local/local_connection_config.py:78 |
| module | `make_step_id = connection.make_step_id` | alias_or_constant | google/antigravity/connections/local/local_connection_config.py:79 |
| module | `normalize_path_arguments(args: dict[str, Any]) -> str \| None` | function | google/antigravity/connections/local/local_connection_config.py:82 |
| module | `BaseLocalAgentConfig` | class | google/antigravity/connections/local/local_connection_config.py:106 |
| BaseLocalAgentConfig | `model_config = pydantic.ConfigDict(arbitrary_types_allowed=True, validate_assignment=True)` | value | google/antigravity/connections/local/local_connection_config.py:109 |
| BaseLocalAgentConfig | `capabilities: types.CapabilitiesConfig = pydantic.Field(default_factory=types.CapabilitiesConfig)` | field | google/antigravity/connections/local/local_connection_config.py:113 |
| BaseLocalAgentConfig | `policies: list[policy.Policy] = pydantic.Field(default_factory=policy.confirm_run_command)` | field | google/antigravity/connections/local/local_connection_config.py:116 |
| BaseLocalAgentConfig | `env: dict[str, str] \| None = pydantic.Field(default=None, description='Optional custom environment variables for the localharness subprocess.')` | field | google/antigravity/connections/local/local_connection_config.py:119 |
| BaseLocalAgentConfig | `workspaces: list[str] = pydantic.Field(default_factory=lambda: [os.getcwd()])` | field | google/antigravity/connections/local/local_connection_config.py:126 |
| module | `LocalAgentConfig` | class | google/antigravity/connections/local/local_connection_config.py:193 |
| LocalAgentConfig | `model: str \| types.ModelTarget \| None = None` | field | google/antigravity/connections/local/local_connection_config.py:208 |
| LocalAgentConfig | `models: list[types.ModelTarget] \| None = None` | field | google/antigravity/connections/local/local_connection_config.py:209 |
| LocalAgentConfig | `api_key: str \| None = None` | field | google/antigravity/connections/local/local_connection_config.py:210 |
| LocalAgentConfig | `vertex: bool \| None = None` | field | google/antigravity/connections/local/local_connection_config.py:211 |
| LocalAgentConfig | `project: str \| None = None` | field | google/antigravity/connections/local/local_connection_config.py:212 |
| LocalAgentConfig | `location: str \| None = None` | field | google/antigravity/connections/local/local_connection_config.py:213 |
| LocalAgentConfig | `__init__(self, *, system_instructions: str \| types.SystemInstructions \| None=None, capabilities: types.CapabilitiesConfig \| None=None, tools: list[Callable[..., Any]] \| None=None, policies: Sequence[policy.Policy \| Sequence[policy.Policy]] \| None=None, hooks: list[hooks_mod.Hook] \| None=None, triggers: list[triggers_mod.Trigger] \| None=None, mcp_servers: list[types.McpServerConfig] \| None=None, subagents: list[types.SubagentConfig] \| None=None, workspaces: list[str] \| None=None, env: dict[str, str] \| None=None, conversation_id: str \| None=None, session_continuation_mode: types.SessionContinuationMode \| None=None, save_dir: str \| None=None, app_data_dir: str \| None=None, response_schema: dict[str, Any] \| type[pydantic.BaseModel] \| str \| None=None, skills_paths: list[str] \| None=None, inline_skills: list[types.InlineSkill] \| None=None, retry_config: types.RetryConfig \| None=None, budget_config: types.BudgetConfig \| None=None, compaction_config: types.CompactionConfig \| None=None, model: str \| types.ModelTarget \| None=None, models: list[types.ModelTarget] \| None=None, api_key: str \| None=None, vertex: bool \| None=None, project: str \| None=None, location: str \| None=None, **kwargs: Any)` | method | google/antigravity/connections/local/local_connection_config.py:215 |
| LocalAgentConfig | `create_strategy(self, *, tool_runner: Any, hook_runner: Any) -> 'connection.ConnectionStrategy'` | method | google/antigravity/connections/local/local_connection_config.py:346 |
| module | `InteractionsAgentConfig` | class | google/antigravity/connections/local/local_connection_config.py:381 |
| InteractionsAgentConfig | `create_strategy(self, *, tool_runner: Any, hook_runner: Any) -> 'connection.ConnectionStrategy'` | method | google/antigravity/connections/local/local_connection_config.py:400 |

## google.antigravity.connections.local.local_openai_connection

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `LocalOpenAIConnectionStrategy` | class | google/antigravity/connections/local/local_openai_connection.py:24 |
| LocalOpenAIConnectionStrategy | `__init__(self, *, base_url: str, model_name: str, **kwargs: Any)` | method | google/antigravity/connections/local/local_openai_connection.py:27 |

## google.antigravity.connections.local.local_openai_connection_config

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `LocalOpenAIAgentConfig` | class | google/antigravity/connections/local/local_openai_connection_config.py:29 |
| LocalOpenAIAgentConfig | `model: str \| types.ModelTarget \| None = pydantic.Field(default=None, description='Model identifier or target registered in the local server.')` | field | google/antigravity/connections/local/local_openai_connection_config.py:32 |
| LocalOpenAIAgentConfig | `base_url: str \| None = pydantic.Field(default=None, description='Base URL of external server (e.g. http://localhost:11434/v1).')` | field | google/antigravity/connections/local/local_openai_connection_config.py:36 |
| LocalOpenAIAgentConfig | `__init__(self, *, model: str \| types.ModelTarget \| None=None, base_url: str \| None=None, system_instructions: str \| types.SystemInstructions \| None=None, capabilities: types.CapabilitiesConfig \| None=None, tools: list[Callable[..., Any]] \| None=None, policies: list[policy.Policy] \| None=None, hooks: list[hooks_mod.Hook] \| None=None, triggers: list[triggers_mod.Trigger] \| None=None, mcp_servers: list[types.McpServerConfig] \| None=None, subagents: list[types.SubagentConfig] \| None=None, workspaces: list[str] \| None=None, conversation_id: str \| None=None, save_dir: str \| None=None, app_data_dir: str \| None=None, response_schema: dict[str, Any] \| type[pydantic.BaseModel] \| str \| None=None, skills_paths: list[str] \| None=None, inline_skills: list[types.InlineSkill] \| None=None, compaction_config: types.CompactionConfig \| None=None, **kwargs: Any)` | method | google/antigravity/connections/local/local_openai_connection_config.py:43 |
| LocalOpenAIAgentConfig | `create_strategy(self, *, tool_runner: Any, hook_runner: Any) -> 'connection.ConnectionStrategy'` | method | google/antigravity/connections/local/local_openai_connection_config.py:86 |

## google.antigravity.connections.local.types

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `RunCommandResult` | class | google/antigravity/connections/local/types.py:21 |
| RunCommandResult | `output: str = pydantic.Field(default='', validation_alias=pydantic.AliasChoices('output', 'combined_output'))` | field | google/antigravity/connections/local/types.py:24 |
| module | `ListDirectoryEntry` | class | google/antigravity/connections/local/types.py:33 |
| ListDirectoryEntry | `name: str = ''` | field | google/antigravity/connections/local/types.py:36 |
| ListDirectoryEntry | `is_directory: bool = False` | field | google/antigravity/connections/local/types.py:37 |
| ListDirectoryEntry | `file_size: int = 0` | field | google/antigravity/connections/local/types.py:38 |
| module | `ListDirectoryResult` | class | google/antigravity/connections/local/types.py:41 |
| ListDirectoryResult | `entries: list[ListDirectoryEntry] = pydantic.Field(default_factory=list, validation_alias=pydantic.AliasChoices('entries', 'results'))` | field | google/antigravity/connections/local/types.py:44 |
| module | `SearchDirectoryResult` | class | google/antigravity/connections/local/types.py:59 |
| SearchDirectoryResult | `num_results: int = 0` | field | google/antigravity/connections/local/types.py:62 |
| module | `FindFileResult` | class | google/antigravity/connections/local/types.py:68 |
| FindFileResult | `output: str = ''` | field | google/antigravity/connections/local/types.py:71 |
| module | `EditFileResult` | class | google/antigravity/connections/local/types.py:77 |
| EditFileResult | `summary: str = ''` | field | google/antigravity/connections/local/types.py:80 |
| module | `GenerateImageResult` | class | google/antigravity/connections/local/types.py:86 |
| GenerateImageResult | `image_name: str = pydantic.Field(default='', description='Base requested filename prefix for the image artifact.')` | field | google/antigravity/connections/local/types.py:89 |
| GenerateImageResult | `aspect_ratio: str = pydantic.Field(default='', description="Requested aspect ratio for the generated image (e.g. '16:9', '1:1').")` | field | google/antigravity/connections/local/types.py:93 |
| GenerateImageResult | `output_path: str = pydantic.Field(default='', description='Platform-native local filesystem path where the generated output image artifact was saved on disk. Empty if generation failed or no file output was written.')` | field | google/antigravity/connections/local/types.py:99 |
| module | `SearchWebResult` | class | google/antigravity/connections/local/types.py:112 |
| SearchWebResult | `summary: str = ''` | field | google/antigravity/connections/local/types.py:115 |
| module | `ReadUrlContentResult` | class | google/antigravity/connections/local/types.py:121 |
| ReadUrlContentResult | `title: str = ''` | field | google/antigravity/connections/local/types.py:124 |
| ReadUrlContentResult | `summary: str = ''` | field | google/antigravity/connections/local/types.py:125 |
| ReadUrlContentResult | `content_path: str = ''` | field | google/antigravity/connections/local/types.py:126 |
| module | `TextResult` | class | google/antigravity/connections/local/types.py:132 |
| TextResult | `text: str = ''` | field | google/antigravity/connections/local/types.py:135 |
| module | `ToolOutput = RunCommandResult \| ListDirectoryResult \| SearchDirectoryResult \| FindFileResult \| EditFileResult \| GenerateImageResult \| SearchWebResult \| ReadUrlContentResult \| TextResult` | alias_or_constant | google/antigravity/connections/local/types.py:142 |

## google.antigravity.connections.struct_converter

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `is_structured(obj: Any) -> bool` | function | google/antigravity/connections/struct_converter.py:101 |
| module | `has_proto_extensions(obj: Any) -> bool` | function | google/antigravity/connections/struct_converter.py:106 |
| module | `to_struct(obj: Any) -> content_pb2.Struct` | function | google/antigravity/connections/struct_converter.py:126 |
| module | `dict_to_struct(d: abc.Mapping[str, Any]) -> content_pb2.Struct` | function | google/antigravity/connections/struct_converter.py:153 |
| module | `value_to_proto(val: Any) -> content_pb2.Value` | function | google/antigravity/connections/struct_converter.py:171 |
| module | `to_json_fallback(obj: Any) -> Any` | function | google/antigravity/connections/struct_converter.py:273 |
| module | `unwrap_wire_value(val: Any) -> Any` | function | google/antigravity/connections/struct_converter.py:339 |
| module | `unwrap_wire_struct(val: Any) -> dict[str, Any]` | function | google/antigravity/connections/struct_converter.py:382 |
| module | `format_diff_blocks(diff_blocks: abc.Sequence[abc.Mapping[str, Any]]) -> str` | function | google/antigravity/connections/struct_converter.py:411 |

## google.antigravity.conversation.conversation

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `Conversation` | class | google/antigravity/conversation/conversation.py:36 |
| Conversation | `__init__(self, conn: connection_lib.Connection, *, max_history_size: int=_DEFAULT_MAX_HISTORY_SIZE, history: Sequence[types.Step] \| None=None)` | method | google/antigravity/conversation/conversation.py:43 |
| Conversation | `async create(cls, strategy: connection_lib.ConnectionStrategy) -> AsyncIterator['Conversation']` | method | google/antigravity/conversation/conversation.py:74 |
| Conversation | `async send(self, prompt: types.Content \| None, **kwargs: Any) -> None` | method | google/antigravity/conversation/conversation.py:94 |
| Conversation | `async receive_steps(self) -> AsyncIterator[types.Step]` | method | google/antigravity/conversation/conversation.py:124 |
| Conversation | `async receive_chunks(self) -> AsyncIterator[types.StreamChunk \| types.ToolCall]` | method | google/antigravity/conversation/conversation.py:143 |
| Conversation | `get_last_structured_output(self) -> Any \| None` | method | google/antigravity/conversation/conversation.py:185 |
| Conversation | `async chat(self, prompt: types.Content \| None=None, **kwargs: Any) -> types.ChatResponse` | method | google/antigravity/conversation/conversation.py:196 |
| Conversation | `history(self) -> list[types.Step]` | property | google/antigravity/conversation/conversation.py:219 |
| Conversation | `last_response(self) -> str` | property | google/antigravity/conversation/conversation.py:228 |
| Conversation | `turn_count(self) -> int` | property | google/antigravity/conversation/conversation.py:236 |
| Conversation | `compaction_indices(self) -> list[int]` | property | google/antigravity/conversation/conversation.py:241 |
| Conversation | `clear_history(self) -> None` | method | google/antigravity/conversation/conversation.py:251 |
| Conversation | `connection(self) -> connection_lib.Connection` | property | google/antigravity/conversation/conversation.py:280 |
| Conversation | `is_idle(self) -> bool` | property | google/antigravity/conversation/conversation.py:291 |
| Conversation | `conversation_id(self) -> str` | property | google/antigravity/conversation/conversation.py:296 |
| Conversation | `sandbox_status(self) -> types.SandboxStatus \| None` | property | google/antigravity/conversation/conversation.py:301 |
| Conversation | `total_usage(self) -> types.UsageMetadata` | property | google/antigravity/conversation/conversation.py:306 |
| Conversation | `trajectory_usages(self) -> dict[str, types.UsageMetadata]` | property | google/antigravity/conversation/conversation.py:311 |
| Conversation | `last_turn_usage(self) -> types.UsageMetadata \| None` | property | google/antigravity/conversation/conversation.py:322 |
| Conversation | `async cancel(self) -> None` | method | google/antigravity/conversation/conversation.py:345 |
| Conversation | `async wait_for_idle(self) -> None` | method | google/antigravity/conversation/conversation.py:349 |
| Conversation | `async wait_for_wakeup(self, timeout: float=300.0) -> bool` | method | google/antigravity/conversation/conversation.py:353 |
| Conversation | `async disconnect(self) -> None` | method | google/antigravity/conversation/conversation.py:364 |

## google.antigravity.hooks.hook_runner

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `HookRunner` | class | google/antigravity/hooks/hook_runner.py:44 |
| HookRunner | `__init__(self, hooks: Sequence[Any] \| None=None, *, on_session_start_hooks: list[hooks_base.OnSessionStartHook] \| None=None, on_session_end_hooks: list[hooks_base.OnSessionEndHook] \| None=None, pre_turn_hooks: list[hooks_base.PreTurnHook] \| None=None, post_turn_hooks: list[hooks_base.PostTurnHook] \| None=None, pre_tool_call_decide_hooks: list[hooks_base.PreToolCallDecideHook] \| None=None, post_tool_call_hooks: list[hooks_base.PostToolCallHook] \| None=None, on_tool_error_hooks: list[hooks_base.OnToolErrorHook] \| None=None, on_interaction_hooks: list[hooks_base.OnInteractionHook] \| None=None, on_compaction_hooks: list[hooks_base.OnCompactionHook] \| None=None, stop_hooks: list[hooks_base.StopHook] \| None=None, _pre_step_hooks: list[hooks_base._PreStepHook] \| None=None, _post_step_hooks: list[hooks_base._PostStepHook] \| None=None)` | method | google/antigravity/hooks/hook_runner.py:47 |
| HookRunner | `has_hooks(self) -> bool` | property | google/antigravity/hooks/hook_runner.py:86 |
| HookRunner | `on_session_start_hooks(self) -> tuple[hooks_base.OnSessionStartHook, ...]` | property | google/antigravity/hooks/hook_runner.py:104 |
| HookRunner | `on_session_end_hooks(self) -> tuple[hooks_base.OnSessionEndHook, ...]` | property | google/antigravity/hooks/hook_runner.py:108 |
| HookRunner | `pre_turn_hooks(self) -> tuple[hooks_base.PreTurnHook, ...]` | property | google/antigravity/hooks/hook_runner.py:112 |
| HookRunner | `post_turn_hooks(self) -> tuple[hooks_base.PostTurnHook, ...]` | property | google/antigravity/hooks/hook_runner.py:116 |
| HookRunner | `pre_tool_call_decide_hooks(self) -> tuple[hooks_base.PreToolCallDecideHook, ...]` | property | google/antigravity/hooks/hook_runner.py:120 |
| HookRunner | `post_tool_call_hooks(self) -> tuple[hooks_base.PostToolCallHook, ...]` | property | google/antigravity/hooks/hook_runner.py:126 |
| HookRunner | `on_tool_error_hooks(self) -> tuple[hooks_base.OnToolErrorHook, ...]` | property | google/antigravity/hooks/hook_runner.py:130 |
| HookRunner | `on_interaction_hooks(self) -> tuple[hooks_base.OnInteractionHook, ...]` | property | google/antigravity/hooks/hook_runner.py:134 |
| HookRunner | `on_compaction_hooks(self) -> tuple[hooks_base.OnCompactionHook, ...]` | property | google/antigravity/hooks/hook_runner.py:138 |
| HookRunner | `stop_hooks(self) -> tuple[hooks_base.StopHook, ...]` | property | google/antigravity/hooks/hook_runner.py:142 |
| HookRunner | `register_hook(self, hook: Any) -> None` | method | google/antigravity/hooks/hook_runner.py:153 |
| HookRunner | `async dispatch_session_start(self) -> None` | method | google/antigravity/hooks/hook_runner.py:171 |
| HookRunner | `async dispatch_session_end(self) -> None` | method | google/antigravity/hooks/hook_runner.py:176 |
| HookRunner | `async dispatch_pre_turn(self, prompt: types.Content \| None) -> tuple[hooks_base.HookResult, hooks_base.TurnContext]` | method | google/antigravity/hooks/hook_runner.py:182 |
| HookRunner | `async dispatch_post_turn(self, turn_context: hooks_base.TurnContext, response: str) -> None` | method | google/antigravity/hooks/hook_runner.py:201 |
| HookRunner | `async dispatch_pre_tool_call(self, turn_context: hooks_base.TurnContext, tool_call: types.ToolCall) -> tuple[hooks_base.HookResult, types.ToolCall, hooks_base.OperationContext]` | method | google/antigravity/hooks/hook_runner.py:214 |
| HookRunner | `async dispatch_post_tool_call(self, op_context: hooks_base.OperationContext, result: Any) -> None` | method | google/antigravity/hooks/hook_runner.py:256 |
| HookRunner | `async dispatch_on_tool_error(self, op_context: hooks_base.OperationContext, error: Exception) -> tuple[hooks_base.HookResult, Any]` | method | google/antigravity/hooks/hook_runner.py:268 |
| HookRunner | `async dispatch_interaction(self, turn_context: hooks_base.TurnContext, interaction_spec: Any) -> tuple[hooks_base.HookResult, Any, hooks_base.OperationContext]` | method | google/antigravity/hooks/hook_runner.py:296 |
| HookRunner | `async dispatch_compaction(self, turn_context: hooks_base.TurnContext, data: types.Step) -> None` | method | google/antigravity/hooks/hook_runner.py:322 |
| HookRunner | `async dispatch_stop(self, turn_context: hooks_base.TurnContext, args: types.StopArgs) -> types.StopHookResult` | method | google/antigravity/hooks/hook_runner.py:335 |
| HookRunner | `async dispatch_pre_step(self, turn_context: hooks_base.TurnContext, step: types.Step) -> None` | method | google/antigravity/hooks/hook_runner.py:360 |
| HookRunner | `async dispatch_post_step(self, turn_context: hooks_base.TurnContext, step: types.Step) -> None` | method | google/antigravity/hooks/hook_runner.py:367 |

## google.antigravity.hooks.hooks

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `HookContext` | class | google/antigravity/hooks/hooks.py:48 |
| HookContext | `__init__(self, parent: HookContext \| None=None)` | method | google/antigravity/hooks/hooks.py:51 |
| module | `SessionContext` | class | google/antigravity/hooks/hooks.py:55 |
| SessionContext | `__init__(self)` | method | google/antigravity/hooks/hooks.py:58 |
| module | `TurnContext` | class | google/antigravity/hooks/hooks.py:62 |
| TurnContext | `__init__(self, session_context: SessionContext)` | method | google/antigravity/hooks/hooks.py:65 |
| module | `OperationContext` | class | google/antigravity/hooks/hooks.py:69 |
| OperationContext | `__init__(self, turn_context: TurnContext)` | method | google/antigravity/hooks/hooks.py:72 |
| module | `T = TypeVar('T')` | alias_or_constant | google/antigravity/hooks/hooks.py:79 |
| module | `R = TypeVar('R')` | alias_or_constant | google/antigravity/hooks/hooks.py:80 |
| module | `InspectHook` | class | google/antigravity/hooks/hooks.py:83 |
| InspectHook | `async run(self, context: HookContext, data: T) -> None` | method | google/antigravity/hooks/hooks.py:87 |
| module | `DecideHook` | class | google/antigravity/hooks/hooks.py:97 |
| DecideHook | `async run(self, context: HookContext, data: T) -> HookResult` | method | google/antigravity/hooks/hooks.py:101 |
| module | `TransformHook` | class | google/antigravity/hooks/hooks.py:114 |
| TransformHook | `async run(self, context: HookContext, data: T) -> R` | method | google/antigravity/hooks/hooks.py:118 |
| module | `Hook = InspectHook \| DecideHook \| TransformHook` | alias_or_constant | google/antigravity/hooks/hooks.py:131 |
| module | `OnSessionStartHook` | class | google/antigravity/hooks/hooks.py:138 |
| module | `OnSessionEndHook` | class | google/antigravity/hooks/hooks.py:144 |
| module | `PreTurnHook` | class | google/antigravity/hooks/hooks.py:151 |
| module | `PostTurnHook` | class | google/antigravity/hooks/hooks.py:161 |
| module | `PreToolCallDecideHook` | class | google/antigravity/hooks/hooks.py:172 |
| module | `PostToolCallHook` | class | google/antigravity/hooks/hooks.py:186 |
| module | `OnToolErrorHook` | class | google/antigravity/hooks/hooks.py:196 |
| module | `OnInteractionHook` | class | google/antigravity/hooks/hooks.py:216 |
| module | `OnCompactionHook` | class | google/antigravity/hooks/hooks.py:228 |
| module | `StopHook` | class | google/antigravity/hooks/hooks.py:239 |
| module | `pre_turn = _make_hook_decorator(PreTurnHook)` | alias_or_constant | google/antigravity/hooks/hooks.py:404 |
| module | `pre_tool_call_decide = _make_hook_decorator(PreToolCallDecideHook)` | alias_or_constant | google/antigravity/hooks/hooks.py:405 |
| module | `on_interaction = _make_hook_decorator(OnInteractionHook)` | alias_or_constant | google/antigravity/hooks/hooks.py:406 |
| module | `on_compaction = _make_hook_decorator(OnCompactionHook)` | alias_or_constant | google/antigravity/hooks/hooks.py:407 |
| module | `on_session_start = _make_hook_decorator(OnSessionStartHook, pass_data=False)` | alias_or_constant | google/antigravity/hooks/hooks.py:408 |
| module | `on_session_end = _make_hook_decorator(OnSessionEndHook, pass_data=False)` | alias_or_constant | google/antigravity/hooks/hooks.py:409 |
| module | `post_turn = _make_hook_decorator(PostTurnHook)` | alias_or_constant | google/antigravity/hooks/hooks.py:410 |
| module | `post_tool_call = _make_hook_decorator(PostToolCallHook)` | alias_or_constant | google/antigravity/hooks/hooks.py:411 |
| module | `on_tool_error = _make_hook_decorator(OnToolErrorHook)` | alias_or_constant | google/antigravity/hooks/hooks.py:412 |
| module | `stop = _make_hook_decorator(StopHook)` | alias_or_constant | google/antigravity/hooks/hooks.py:413 |

## google.antigravity.hooks.policy

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `Predicate = Callable[..., bool \| Awaitable[bool]]` | alias_or_constant | google/antigravity/hooks/policy.py:90 |
| module | `AskUserHandler = Union[Callable[[types.ToolCall], Union[bool, Awaitable[bool]]], Callable[[types.ToolCall, Optional[str]], Union[bool, Awaitable[bool]]]]` | alias_or_constant | google/antigravity/hooks/policy.py:100 |
| module | `WORKSPACE_ONLY_POLICY_NAME = 'workspace_only'` | alias_or_constant | google/antigravity/hooks/policy.py:106 |
| module | `Decision` | class | google/antigravity/hooks/policy.py:110 |
| Decision | `APPROVE = 'APPROVE'` | value | google/antigravity/hooks/policy.py:113 |
| Decision | `DENY = 'DENY'` | value | google/antigravity/hooks/policy.py:114 |
| Decision | `ASK_USER = 'ASK_USER'` | value | google/antigravity/hooks/policy.py:115 |
| module | `Policy` | class | google/antigravity/hooks/policy.py:119 |
| Policy | `tool: str` | field | google/antigravity/hooks/policy.py:134 |
| Policy | `decision: Decision` | field | google/antigravity/hooks/policy.py:135 |
| Policy | `when: Predicate \| None = None` | field | google/antigravity/hooks/policy.py:136 |
| Policy | `ask_user: AskUserHandler \| None = None` | field | google/antigravity/hooks/policy.py:137 |
| Policy | `name: str = ''` | field | google/antigravity/hooks/policy.py:138 |
| Policy | `reason: str = ''` | field | google/antigravity/hooks/policy.py:139 |
| Policy | `auto(self) -> bool` | property | google/antigravity/hooks/policy.py:147 |
| module | `AutoPolicy` | class | google/antigravity/hooks/policy.py:153 |
| AutoPolicy | `tool: str = dataclasses.field(default='*', init=False, repr=False)` | field | google/antigravity/hooks/policy.py:179 |
| AutoPolicy | `decision: Decision = dataclasses.field(default=Decision.DENY, init=False, repr=False)` | field | google/antigravity/hooks/policy.py:180 |
| AutoPolicy | `when: Predicate \| None = dataclasses.field(default=None, init=False, repr=False)` | field | google/antigravity/hooks/policy.py:183 |
| AutoPolicy | `reason: str = dataclasses.field(default='', init=False, repr=False)` | field | google/antigravity/hooks/policy.py:186 |
| AutoPolicy | `name: str = 'auto'` | field | google/antigravity/hooks/policy.py:187 |
| AutoPolicy | `ask_user: AskUserHandler \| None = None` | field | google/antigravity/hooks/policy.py:188 |
| AutoPolicy | `model: str \| None = None` | field | google/antigravity/hooks/policy.py:189 |
| AutoPolicy | `auto(self) -> bool` | property | google/antigravity/hooks/policy.py:192 |
| module | `allow(tool: str \| types.BaseMcpServerConfig, mcp_tools: Sequence[str] \| None=None, *, when: Predicate \| None=None, name: str='') -> Any` | function | google/antigravity/hooks/policy.py:297 |
| module | `deny(tool: str \| types.BaseMcpServerConfig, mcp_tools: Sequence[str] \| None=None, *, when: Predicate \| None=None, name: str='', reason: str='') -> Any` | function | google/antigravity/hooks/policy.py:346 |
| module | `ask_user(tool: str \| types.BaseMcpServerConfig, mcp_tools: Sequence[str] \| None=None, *, handler: AskUserHandler \| None=None, when: Predicate \| None=None, name: str='', reason: str='') -> Any` | function | google/antigravity/hooks/policy.py:404 |
| module | `allow_all() -> Policy` | function | google/antigravity/hooks/policy.py:454 |
| module | `safe_defaults(handler: AskUserHandler) -> list[Policy]` | function | google/antigravity/hooks/policy.py:466 |
| module | `deny_all() -> Policy` | function | google/antigravity/hooks/policy.py:485 |
| module | `confirm_run_command(handler: AskUserHandler \| None=None) -> list[Policy]` | function | google/antigravity/hooks/policy.py:499 |
| module | `PathOrStr = Union[str, os.PathLike[str]]` | alias_or_constant | google/antigravity/hooks/policy.py:536 |
| module | `workspace_only(workspaces: Sequence[PathOrStr]) -> list[Policy]` | function | google/antigravity/hooks/policy.py:539 |
| module | `auto(*, name: str='auto', handler: AskUserHandler \| None=None, model: str \| None=None) -> AutoPolicy` | function | google/antigravity/hooks/policy.py:556 |
| module | `flatten_policies(policies: Sequence[Policy \| Sequence[Policy]]) -> list[Policy]` | function | google/antigravity/hooks/policy.py:776 |
| module | `enforce(policies: Sequence[Policy \| Sequence[Policy]], *, mcp_servers: Sequence[types.BaseMcpServerConfig] \| None=None) -> hooks.PreToolCallDecideHook` | function | google/antigravity/hooks/policy.py:946 |

## google.antigravity.models

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `DEFAULT_MODEL = 'gemini-3.8-flash'` | alias_or_constant | google/antigravity/models.py:35 |
| module | `DEFAULT_IMAGE_GENERATION_MODEL = 'gemini-3.1-flash-lite-image'` | alias_or_constant | google/antigravity/models.py:36 |
| module | `ThinkingLevel` | class | google/antigravity/models.py:44 |
| ThinkingLevel | `MINIMAL = 'minimal'` | value | google/antigravity/models.py:59 |
| ThinkingLevel | `LOW = 'low'` | value | google/antigravity/models.py:60 |
| ThinkingLevel | `MEDIUM = 'medium'` | value | google/antigravity/models.py:61 |
| ThinkingLevel | `HIGH = 'high'` | value | google/antigravity/models.py:62 |
| ThinkingLevel | `EXTRA_HIGH = 'extra_high'` | value | google/antigravity/models.py:63 |
| module | `ServiceTier` | class | google/antigravity/models.py:66 |
| ServiceTier | `STANDARD = 'standard'` | value | google/antigravity/models.py:78 |
| ServiceTier | `PRIORITY = 'priority'` | value | google/antigravity/models.py:79 |
| ServiceTier | `FLEX = 'flex'` | value | google/antigravity/models.py:80 |
| module | `ModelType` | class | google/antigravity/models.py:83 |
| ModelType | `TEXT = 'text'` | value | google/antigravity/models.py:86 |
| ModelType | `IMAGE = 'image'` | value | google/antigravity/models.py:87 |
| module | `ModelEndpoint` | class | google/antigravity/models.py:90 |
| ModelEndpoint | `base_url: str \| None = None` | field | google/antigravity/models.py:93 |
| ModelEndpoint | `http_headers: dict[str, str] \| None = None` | field | google/antigravity/models.py:94 |
| ModelEndpoint | `validate_endpoint(self) -> None` | method | google/antigravity/models.py:97 |
| module | `GeminiModelOptions` | class | google/antigravity/models.py:102 |
| GeminiModelOptions | `thinking_level: ThinkingLevel \| None = None` | field | google/antigravity/models.py:105 |
| GeminiModelOptions | `service_tier: ServiceTier \| None = None` | field | google/antigravity/models.py:106 |
| GeminiModelOptions | `max_output_tokens: int \| None = pydantic.Field(default=None, gt=0, le=2 ** 31 - 1)` | field | google/antigravity/models.py:107 |
| module | `GeminiAPIEndpoint` | class | google/antigravity/models.py:112 |
| GeminiAPIEndpoint | `api_key: str \| None = None` | field | google/antigravity/models.py:115 |
| GeminiAPIEndpoint | `options: GeminiModelOptions \| None = None` | field | google/antigravity/models.py:116 |
| GeminiAPIEndpoint | `validate_endpoint(self) -> None` | method | google/antigravity/models.py:118 |
| module | `VertexEndpoint` | class | google/antigravity/models.py:130 |
| VertexEndpoint | `project: str \| None = None` | field | google/antigravity/models.py:133 |
| VertexEndpoint | `location: str \| None = None` | field | google/antigravity/models.py:134 |
| VertexEndpoint | `api_key: str \| None = None` | field | google/antigravity/models.py:135 |
| VertexEndpoint | `options: GeminiModelOptions \| None = None` | field | google/antigravity/models.py:136 |
| VertexEndpoint | `validate_endpoint(self) -> None` | method | google/antigravity/models.py:153 |
| module | `ModelTarget` | class | google/antigravity/models.py:173 |
| ModelTarget | `name: str \| None = None` | field | google/antigravity/models.py:176 |
| ModelTarget | `types: list[ModelType] = pydantic.Field(default_factory=lambda: [ModelType.TEXT])` | field | google/antigravity/models.py:177 |
| ModelTarget | `endpoint: ModelEndpoint \| None = None` | field | google/antigravity/models.py:180 |

## google.antigravity.tools.schema_utils

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `normalize_schema(schema: Any) -> Any` | function | google/antigravity/tools/schema_utils.py:81 |

## google.antigravity.tools.tool_context

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `ToolContext` | class | google/antigravity/tools/tool_context.py:41 |
| ToolContext | `__init__(self, conversation: conversation_module.Conversation) -> None` | method | google/antigravity/tools/tool_context.py:54 |
| ToolContext | `conversation_id(self) -> str` | property | google/antigravity/tools/tool_context.py:67 |

## google.antigravity.tools.tool_runner

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `ToolWithSchema` | class | google/antigravity/tools/tool_runner.py:252 |
| ToolWithSchema | `__init__(self, fn: Callable[..., Any], input_schema: dict[str, Any])` | method | google/antigravity/tools/tool_runner.py:255 |
| module | `ToolRunner` | class | google/antigravity/tools/tool_runner.py:288 |
| ToolRunner | `__init__(self, tools: Sequence[types.PythonTool] \| None=None)` | method | google/antigravity/tools/tool_runner.py:296 |
| ToolRunner | `set_context(self, ctx: tool_context_module.ToolContext) -> None` | method | google/antigravity/tools/tool_runner.py:306 |
| ToolRunner | `register(self, tool: types.PythonTool, name: str \| None=None) -> None` | method | google/antigravity/tools/tool_runner.py:314 |
| ToolRunner | `unregister(self, name: str) -> None` | method | google/antigravity/tools/tool_runner.py:338 |
| ToolRunner | `tool_names(self) -> list[str]` | property | google/antigravity/tools/tool_runner.py:353 |
| ToolRunner | `tools(self) -> dict[str, types.PythonTool]` | property | google/antigravity/tools/tool_runner.py:358 |
| ToolRunner | `get_public_callable(self, tool_name: str) -> Callable[..., Any]` | method | google/antigravity/tools/tool_runner.py:362 |
| ToolRunner | `async execute(self, tool_name: str, **kwargs: Any) -> Any` | method | google/antigravity/tools/tool_runner.py:465 |
| ToolRunner | `async process_tool_calls(self, tool_calls: Sequence[types.ToolCall]) -> list[types.ToolResult]` | method | google/antigravity/tools/tool_runner.py:489 |

## google.antigravity.triggers.helpers

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `every(interval_seconds: float, callback: Callable[[triggers_module.TriggerContext], Awaitable[None]]) -> triggers_module.Trigger` | function | google/antigravity/triggers/helpers.py:39 |
| module | `on_file_change(path: str \| pathlib.Path, callback: Callable[[triggers_module.TriggerContext, Sequence[triggers_module.FileChange]], Awaitable[None]]) -> triggers_module.Trigger` | function | google/antigravity/triggers/helpers.py:75 |

## google.antigravity.triggers.trigger_runner

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `TriggerRunner` | class | google/antigravity/triggers/trigger_runner.py:30 |
| TriggerRunner | `__init__(self, triggers: Sequence[triggers_module.Trigger], connection: connection_module.Connection) -> None` | method | google/antigravity/triggers/trigger_runner.py:33 |
| TriggerRunner | `async start(self) -> None` | method | google/antigravity/triggers/trigger_runner.py:48 |
| TriggerRunner | `async stop(self) -> None` | method | google/antigravity/triggers/trigger_runner.py:74 |
| TriggerRunner | `async __aenter__(self) -> 'TriggerRunner'` | method | google/antigravity/triggers/trigger_runner.py:91 |
| TriggerRunner | `async __aexit__(self, exc_type, exc_val, exc_tb) -> None` | method | google/antigravity/triggers/trigger_runner.py:100 |
| TriggerRunner | `is_running(self) -> bool` | property | google/antigravity/triggers/trigger_runner.py:111 |

## google.antigravity.triggers.triggers

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `TriggerConnection` | class | google/antigravity/triggers/triggers.py:31 |
| TriggerConnection | `async send_trigger_notification(self, content: str) -> None` | method | google/antigravity/triggers/triggers.py:33 |
| module | `TriggerContext` | class | google/antigravity/triggers/triggers.py:37 |
| TriggerContext | `__init__(self, connection: TriggerConnection) -> None` | method | google/antigravity/triggers/triggers.py:44 |
| TriggerContext | `async send(self, content: str) -> None` | method | google/antigravity/triggers/triggers.py:50 |
| module | `Trigger = Callable[[TriggerContext], Awaitable[None]]` | alias_or_constant | google/antigravity/triggers/triggers.py:63 |
| module | `trigger(func: Callable[[TriggerContext], Awaitable[None]])` | function | google/antigravity/triggers/triggers.py:66 |
| module | `FileChangeKind` | class | google/antigravity/triggers/triggers.py:90 |
| FileChangeKind | `ADDED = 'added'` | value | google/antigravity/triggers/triggers.py:93 |
| FileChangeKind | `MODIFIED = 'modified'` | value | google/antigravity/triggers/triggers.py:94 |
| FileChangeKind | `DELETED = 'deleted'` | value | google/antigravity/triggers/triggers.py:95 |
| module | `FileChange` | class | google/antigravity/triggers/triggers.py:98 |
| FileChange | `model_config = pydantic.ConfigDict(frozen=True)` | value | google/antigravity/triggers/triggers.py:106 |
| FileChange | `kind: FileChangeKind` | field | google/antigravity/triggers/triggers.py:108 |
| FileChange | `path: str` | field | google/antigravity/triggers/triggers.py:109 |

## google.antigravity.types

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `DEPRECATED_START_SUBAGENT = 'start_subagent'` | alias_or_constant | google/antigravity/types.py:49 |
| module | `SystemInstructionSection` | class | google/antigravity/types.py:143 |
| SystemInstructionSection | `content: str` | field | google/antigravity/types.py:146 |
| SystemInstructionSection | `title: str = 'user_system_instructions'` | field | google/antigravity/types.py:147 |
| module | `CustomSystemInstructions` | class | google/antigravity/types.py:150 |
| CustomSystemInstructions | `text: str` | field | google/antigravity/types.py:163 |
| CustomSystemInstructions | `title: str \| None = None` | field | google/antigravity/types.py:166 |
| module | `TemplatedSystemInstructions` | class | google/antigravity/types.py:169 |
| TemplatedSystemInstructions | `identity: str \| None = None` | field | google/antigravity/types.py:176 |
| TemplatedSystemInstructions | `sections: list[SystemInstructionSection] = pydantic.Field(default_factory=list)` | field | google/antigravity/types.py:177 |
| module | `SystemInstructions = CustomSystemInstructions \| TemplatedSystemInstructions` | alias_or_constant | google/antigravity/types.py:185 |
| module | `AgentBehavior` | class | google/antigravity/types.py:188 |
| AgentBehavior | `AUTONOMOUS = 'autonomous'` | value | google/antigravity/types.py:202 |
| AgentBehavior | `INTERACTIVE = 'interactive'` | value | google/antigravity/types.py:203 |
| AgentBehavior | `MINIMAL = 'minimal'` | value | google/antigravity/types.py:204 |
| module | `ToolOutputTruncationConfig` | class | google/antigravity/types.py:212 |
| ToolOutputTruncationConfig | `max_tokens: int = pydantic.Field(ge=0, le=_MAX_INT32)` | field | google/antigravity/types.py:226 |
| module | `RunCommandConfig` | class | google/antigravity/types.py:229 |
| RunCommandConfig | `enable_daemons: bool = False` | field | google/antigravity/types.py:247 |
| RunCommandConfig | `timeout_seconds: float \| None = pydantic.Field(default=None, gt=0)` | field | google/antigravity/types.py:248 |
| RunCommandConfig | `enable_sandbox: bool = False` | field | google/antigravity/types.py:249 |
| module | `SubagentCapabilities` | class | google/antigravity/types.py:252 |
| SubagentCapabilities | `agent_behavior: AgentBehavior = AgentBehavior.AUTONOMOUS` | field | google/antigravity/types.py:271 |
| SubagentCapabilities | `allowed_subagents: list[str] \| None = None` | field | google/antigravity/types.py:272 |
| SubagentCapabilities | `enabled_tools: list[BuiltinTools] \| None = None` | field | google/antigravity/types.py:273 |
| SubagentCapabilities | `disabled_tools: list[BuiltinTools] \| None = None` | field | google/antigravity/types.py:274 |
| SubagentCapabilities | `run_command_config: RunCommandConfig \| None = None` | field | google/antigravity/types.py:275 |
| module | `InlineSkill` | class | google/antigravity/types.py:319 |
| InlineSkill | `name: str` | field | google/antigravity/types.py:334 |
| InlineSkill | `description: str` | field | google/antigravity/types.py:335 |
| InlineSkill | `content: str` | field | google/antigravity/types.py:336 |
| InlineSkill | `allowed_tools: list[str] = pydantic.Field(default_factory=list)` | field | google/antigravity/types.py:337 |
| InlineSkill | `dependent_tools: list[str] = pydantic.Field(default_factory=list)` | field | google/antigravity/types.py:338 |
| InlineSkill | `dependent_skills: list[str] = pydantic.Field(default_factory=list)` | field | google/antigravity/types.py:339 |
| InlineSkill | `metadata: dict[str, str] = pydantic.Field(default_factory=dict)` | field | google/antigravity/types.py:340 |
| module | `SubagentInheritSkillsConfig` | class | google/antigravity/types.py:343 |
| SubagentInheritSkillsConfig | `skill_names: list[str] = pydantic.Field(default_factory=list)` | field | google/antigravity/types.py:353 |
| SubagentInheritSkillsConfig | `extra_skills_paths: list[str] = pydantic.Field(default_factory=list)` | field | google/antigravity/types.py:354 |
| module | `SubagentNoneSkillsConfig` | class | google/antigravity/types.py:357 |
| module | `SubagentOverrideSkillsConfig` | class | google/antigravity/types.py:361 |
| SubagentOverrideSkillsConfig | `skills_paths: list[str] = pydantic.Field(default_factory=list)` | field | google/antigravity/types.py:370 |
| SubagentOverrideSkillsConfig | `inline_skills: list[InlineSkill] = pydantic.Field(default_factory=list)` | field | google/antigravity/types.py:371 |
| module | `SubagentSkillsConfig` | class | google/antigravity/types.py:384 |
| SubagentSkillsConfig | `inherit_config: SubagentInheritSkillsConfig \| None = None` | field | google/antigravity/types.py:396 |
| SubagentSkillsConfig | `none_config: SubagentNoneSkillsConfig \| None = None` | field | google/antigravity/types.py:397 |
| SubagentSkillsConfig | `override_config: SubagentOverrideSkillsConfig \| None = None` | field | google/antigravity/types.py:398 |
| module | `SubagentConfig` | class | google/antigravity/types.py:415 |
| SubagentConfig | `name: str` | field | google/antigravity/types.py:438 |
| SubagentConfig | `description: str` | field | google/antigravity/types.py:439 |
| SubagentConfig | `system_instructions: str \| SystemInstructions \| None = None` | field | google/antigravity/types.py:440 |
| SubagentConfig | `capabilities: SubagentCapabilities \| None = None` | field | google/antigravity/types.py:441 |
| SubagentConfig | `tools: list[Callable[..., Any] \| str] \| None = pydantic.Field(default_factory=list)` | field | google/antigravity/types.py:442 |
| SubagentConfig | `model: str \| None = None` | field | google/antigravity/types.py:445 |
| SubagentConfig | `skills_config: SubagentSkillsConfig \| SubagentInheritSkillsConfig \| SubagentNoneSkillsConfig \| SubagentOverrideSkillsConfig \| None = None` | field | google/antigravity/types.py:446 |
| module | `BuiltinTools` | class | google/antigravity/types.py:501 |
| BuiltinTools | `LIST_DIR = 'list_directory'` | value | google/antigravity/types.py:523 |
| BuiltinTools | `SEARCH_DIR = 'search_directory'` | value | google/antigravity/types.py:524 |
| BuiltinTools | `FIND_FILE = 'find_file'` | value | google/antigravity/types.py:525 |
| BuiltinTools | `VIEW_FILE = 'view_file'` | value | google/antigravity/types.py:526 |
| BuiltinTools | `CREATE_FILE = 'create_file'` | value | google/antigravity/types.py:527 |
| BuiltinTools | `EDIT_FILE = 'edit_file'` | value | google/antigravity/types.py:528 |
| BuiltinTools | `RUN_COMMAND = 'run_command'` | value | google/antigravity/types.py:529 |
| BuiltinTools | `ASK_QUESTION = 'ask_question'` | value | google/antigravity/types.py:530 |
| BuiltinTools | `INVOKE_SUBAGENT = 'invoke_subagent'` | value | google/antigravity/types.py:531 |
| BuiltinTools | `RUN_WORKFLOW = 'run_workflow'` | value | google/antigravity/types.py:532 |
| BuiltinTools | `GENERATE_IMAGE = 'generate_image'` | value | google/antigravity/types.py:533 |
| BuiltinTools | `SEARCH_WEB = 'search_web'` | value | google/antigravity/types.py:534 |
| BuiltinTools | `READ_URL_CONTENT = 'read_url_content'` | value | google/antigravity/types.py:535 |
| BuiltinTools | `SCHEDULE = 'schedule'` | value | google/antigravity/types.py:536 |
| BuiltinTools | `FINISH = 'finish'` | value | google/antigravity/types.py:537 |
| BuiltinTools | `START_SUBAGENT(cls) -> 'BuiltinTools'` | method | google/antigravity/types.py:548 |
| BuiltinTools | `read_only(cls) -> list['BuiltinTools']` | method | google/antigravity/types.py:564 |
| BuiltinTools | `nondestructive(cls) -> list['BuiltinTools']` | method | google/antigravity/types.py:580 |
| BuiltinTools | `all_tools(cls) -> list['BuiltinTools']` | method | google/antigravity/types.py:603 |
| BuiltinTools | `file_tools(cls) -> list['BuiltinTools']` | method | google/antigravity/types.py:612 |
| BuiltinTools | `none(cls) -> list['BuiltinTools']` | method | google/antigravity/types.py:628 |
| BuiltinTools | `minimal(cls) -> list['BuiltinTools']` | method | google/antigravity/types.py:637 |
| BuiltinTools | `deprecated(cls) -> list['BuiltinTools']` | method | google/antigravity/types.py:653 |
| BuiltinTools | `default(cls) -> list['BuiltinTools']` | method | google/antigravity/types.py:670 |
| module | `normalize_builtin_tool_name(name: BuiltinTools \| str, *, server_name: str \| None=None) -> BuiltinTools \| str` | function | google/antigravity/types.py:687 |
| module | `CapabilitiesConfig` | class | google/antigravity/types.py:696 |
| CapabilitiesConfig | `enable_subagents: bool = True` | field | google/antigravity/types.py:755 |
| CapabilitiesConfig | `agent_behavior: AgentBehavior = AgentBehavior.AUTONOMOUS` | field | google/antigravity/types.py:756 |
| CapabilitiesConfig | `enabled_tools: list[BuiltinTools] \| None = None` | field | google/antigravity/types.py:757 |
| CapabilitiesConfig | `disabled_tools: list[BuiltinTools] \| None = None` | field | google/antigravity/types.py:758 |
| CapabilitiesConfig | `compaction_threshold: int \| None = pydantic.Field(default=None, gt=0, deprecated='CapabilitiesConfig.compaction_threshold is deprecated. Configure CompactionConfig(token_threshold=...) directly on AgentConfig instead.')` | field | google/antigravity/types.py:759 |
| CapabilitiesConfig | `finish_tool_schema_json: str \| None = None` | field | google/antigravity/types.py:768 |
| CapabilitiesConfig | `max_subagent_depth: int \| None = pydantic.Field(default=None, ge=1)` | field | google/antigravity/types.py:769 |
| CapabilitiesConfig | `allowed_subagents: list[str] \| None = None` | field | google/antigravity/types.py:770 |
| CapabilitiesConfig | `run_command_config: RunCommandConfig \| None = None` | field | google/antigravity/types.py:771 |
| CapabilitiesConfig | `tool_output_truncation_config: ToolOutputTruncationConfig \| None = None` | field | google/antigravity/types.py:772 |
| CapabilitiesConfig | `mcp_max_output_bytes: int \| None = pydantic.Field(default=None, gt=0, le=_MAX_INT32)` | field | google/antigravity/types.py:773 |
| module | `CompactionConfig` | class | google/antigravity/types.py:864 |
| CompactionConfig | `token_threshold: int \| None = pydantic.Field(default=None, gt=0)` | field | google/antigravity/types.py:875 |
| module | `ModelAPIRetryConfig` | class | google/antigravity/types.py:878 |
| ModelAPIRetryConfig | `max_retries: int \| None = pydantic.Field(default=None, ge=0, le=_MAX_UINT32)` | field | google/antigravity/types.py:888 |
| ModelAPIRetryConfig | `initial_sleep_duration_ms: int \| None = pydantic.Field(default=None, ge=0, le=_MAX_UINT32)` | field | google/antigravity/types.py:889 |
| ModelAPIRetryConfig | `exponential_multiplier: float \| None = pydantic.Field(default=None, ge=0.0)` | field | google/antigravity/types.py:892 |
| ModelAPIRetryConfig | `jitter_range: float \| None = pydantic.Field(default=None, ge=0.0)` | field | google/antigravity/types.py:893 |
| module | `ModelOutputRetryConfig` | class | google/antigravity/types.py:896 |
| ModelOutputRetryConfig | `max_retries: int \| None = pydantic.Field(default=None, ge=0, le=_MAX_UINT32)` | field | google/antigravity/types.py:903 |
| module | `RetryConfig` | class | google/antigravity/types.py:906 |
| RetryConfig | `api_retry: ModelAPIRetryConfig \| None = None` | field | google/antigravity/types.py:920 |
| RetryConfig | `model_output_retry: ModelOutputRetryConfig \| None = None` | field | google/antigravity/types.py:921 |
| RetryConfig | `benchmark(cls) -> 'RetryConfig'` | method | google/antigravity/types.py:924 |
| module | `BaseMcpServerConfig` | class | google/antigravity/types.py:943 |
| BaseMcpServerConfig | `name: Annotated[str, pydantic.Field(pattern='^[a-zA-Z0-9_-]+$')]` | field | google/antigravity/types.py:965 |
| BaseMcpServerConfig | `timeout_seconds: int \| None = None` | field | google/antigravity/types.py:966 |
| BaseMcpServerConfig | `enabled_tools: list[str] \| None = None` | field | google/antigravity/types.py:967 |
| BaseMcpServerConfig | `disabled_tools: list[str] \| None = None` | field | google/antigravity/types.py:968 |
| BaseMcpServerConfig | `force_all_tools_eager: bool = False` | field | google/antigravity/types.py:969 |
| module | `McpStdioServer` | class | google/antigravity/types.py:980 |
| McpStdioServer | `command: str` | field | google/antigravity/types.py:992 |
| McpStdioServer | `type: Literal['stdio'] = 'stdio'` | field | google/antigravity/types.py:993 |
| McpStdioServer | `args: list[str] = pydantic.Field(default_factory=list)` | field | google/antigravity/types.py:994 |
| McpStdioServer | `env: dict[str, str] \| None = None` | field | google/antigravity/types.py:995 |
| module | `McpStreamableHttpServer` | class | google/antigravity/types.py:998 |
| McpStreamableHttpServer | `url: str` | field | google/antigravity/types.py:1011 |
| McpStreamableHttpServer | `type: Literal['http'] = 'http'` | field | google/antigravity/types.py:1012 |
| McpStreamableHttpServer | `headers: dict[str, str] \| None = None` | field | google/antigravity/types.py:1013 |
| McpStreamableHttpServer | `timeout: float = 30.0` | field | google/antigravity/types.py:1014 |
| McpStreamableHttpServer | `sse_read_timeout: float = 300.0` | field | google/antigravity/types.py:1015 |
| McpStreamableHttpServer | `terminate_on_close: bool = True` | field | google/antigravity/types.py:1016 |
| module | `McpServerConfig = McpStdioServer \| McpStreamableHttpServer` | alias_or_constant | google/antigravity/types.py:1019 |
| module | `ToolCall` | class | google/antigravity/types.py:1027 |
| ToolCall | `name: BuiltinTools \| str` | field | google/antigravity/types.py:1042 |
| ToolCall | `args: dict[str, Any] = pydantic.Field(default_factory=dict)` | field | google/antigravity/types.py:1043 |
| ToolCall | `id: str \| None = None` | field | google/antigravity/types.py:1044 |
| ToolCall | `step_id: str \| None = None` | field | google/antigravity/types.py:1045 |
| ToolCall | `canonical_path: str \| None = None` | field | google/antigravity/types.py:1046 |
| ToolCall | `server_name: str \| None = None` | field | google/antigravity/types.py:1047 |
| module | `ToolResult` | class | google/antigravity/types.py:1057 |
| ToolResult | `model_config = pydantic.ConfigDict(extra='ignore', arbitrary_types_allowed=True)` | value | google/antigravity/types.py:1071 |
| ToolResult | `name: BuiltinTools \| str` | field | google/antigravity/types.py:1075 |
| ToolResult | `id: str \| None = None` | field | google/antigravity/types.py:1076 |
| ToolResult | `step_id: str \| None = None` | field | google/antigravity/types.py:1077 |
| ToolResult | `result: Any = None` | field | google/antigravity/types.py:1078 |
| ToolResult | `error: str \| None = None` | field | google/antigravity/types.py:1079 |
| ToolResult | `exception: Exception \| None = pydantic.Field(default=None, exclude=True)` | field | google/antigravity/types.py:1080 |
| ToolResult | `server_name: str \| None = None` | field | google/antigravity/types.py:1081 |
| module | `PythonTool = Callable[..., Any]` | alias_or_constant | google/antigravity/types.py:1091 |
| module | `SandboxStatus` | class | google/antigravity/types.py:1099 |
| SandboxStatus | `available: bool` | field | google/antigravity/types.py:1109 |
| SandboxStatus | `unavailable_reason: str \| None = None` | field | google/antigravity/types.py:1110 |
| module | `UsageMetadata` | class | google/antigravity/types.py:1113 |
| UsageMetadata | `prompt_token_count: int \| None = None` | field | google/antigravity/types.py:1132 |
| UsageMetadata | `cached_content_token_count: int \| None = None` | field | google/antigravity/types.py:1133 |
| UsageMetadata | `candidates_token_count: int \| None = None` | field | google/antigravity/types.py:1136 |
| UsageMetadata | `thoughts_token_count: int \| None = None` | field | google/antigravity/types.py:1137 |
| UsageMetadata | `total_token_count: int \| None = None` | field | google/antigravity/types.py:1140 |
| UsageMetadata | `service_tier: ServiceTier \| None = None` | field | google/antigravity/types.py:1143 |
| module | `StepType` | class | google/antigravity/types.py:1274 |
| StepType | `TEXT_RESPONSE = 'TEXT_RESPONSE'` | value | google/antigravity/types.py:1277 |
| StepType | `TOOL_CALL = 'TOOL_CALL'` | value | google/antigravity/types.py:1278 |
| StepType | `SYSTEM_MESSAGE = 'SYSTEM_MESSAGE'` | value | google/antigravity/types.py:1279 |
| StepType | `COMPACTION = 'COMPACTION'` | value | google/antigravity/types.py:1280 |
| StepType | `FINISH = 'FINISH'` | value | google/antigravity/types.py:1281 |
| StepType | `THINKING = 'THINKING'` | value | google/antigravity/types.py:1282 |
| StepType | `UNKNOWN = 'UNKNOWN'` | value | google/antigravity/types.py:1283 |
| module | `StepSource` | class | google/antigravity/types.py:1286 |
| StepSource | `SYSTEM = 'SYSTEM'` | value | google/antigravity/types.py:1289 |
| StepSource | `USER = 'USER'` | value | google/antigravity/types.py:1290 |
| StepSource | `MODEL = 'MODEL'` | value | google/antigravity/types.py:1291 |
| StepSource | `UNKNOWN = 'UNKNOWN'` | value | google/antigravity/types.py:1292 |
| module | `StepTarget` | class | google/antigravity/types.py:1295 |
| StepTarget | `USER = 'TARGET_USER'` | value | google/antigravity/types.py:1298 |
| StepTarget | `ENVIRONMENT = 'TARGET_ENVIRONMENT'` | value | google/antigravity/types.py:1299 |
| StepTarget | `UNSPECIFIED = 'TARGET_UNSPECIFIED'` | value | google/antigravity/types.py:1300 |
| StepTarget | `UNKNOWN = 'UNKNOWN'` | value | google/antigravity/types.py:1301 |
| module | `StepStatus` | class | google/antigravity/types.py:1304 |
| StepStatus | `ACTIVE = 'ACTIVE'` | value | google/antigravity/types.py:1307 |
| StepStatus | `DONE = 'DONE'` | value | google/antigravity/types.py:1308 |
| StepStatus | `WAITING_FOR_USER = 'WAITING_FOR_USER'` | value | google/antigravity/types.py:1309 |
| StepStatus | `ERROR = 'ERROR'` | value | google/antigravity/types.py:1310 |
| StepStatus | `CANCELED = 'CANCELED'` | value | google/antigravity/types.py:1311 |
| StepStatus | `UNKNOWN = 'UNKNOWN'` | value | google/antigravity/types.py:1312 |
| module | `SessionContinuationMode` | class | google/antigravity/types.py:1315 |
| SessionContinuationMode | `RESUME = 'resume'` | value | google/antigravity/types.py:1324 |
| SessionContinuationMode | `CREATE_OR_RESUME = 'create_or_resume'` | value | google/antigravity/types.py:1325 |
| SessionContinuationMode | `CREATE_ONLY = 'create_only'` | value | google/antigravity/types.py:1326 |
| module | `BudgetScope` | class | google/antigravity/types.py:1329 |
| BudgetScope | `LIFETIME = 'LIFETIME'` | value | google/antigravity/types.py:1339 |
| BudgetScope | `FORWARD_LOOKING = 'FORWARD_LOOKING'` | value | google/antigravity/types.py:1340 |
| module | `BudgetConfig` | class | google/antigravity/types.py:1343 |
| BudgetConfig | `max_model_calls: int \| None = pydantic.Field(default=None, ge=1, le=_MAX_INT32)` | field | google/antigravity/types.py:1363 |
| BudgetConfig | `max_tool_calls: int \| None = pydantic.Field(default=None, ge=1, le=_MAX_INT32)` | field | google/antigravity/types.py:1366 |
| BudgetConfig | `max_input_tokens: int \| None = pydantic.Field(default=None, ge=1, le=_MAX_INT64)` | field | google/antigravity/types.py:1367 |
| BudgetConfig | `max_output_tokens: int \| None = pydantic.Field(default=None, ge=1, le=_MAX_INT64)` | field | google/antigravity/types.py:1370 |
| BudgetConfig | `max_total_tokens: int \| None = pydantic.Field(default=None, ge=1, le=_MAX_INT64)` | field | google/antigravity/types.py:1373 |
| BudgetConfig | `scope: BudgetScope = BudgetScope.LIFETIME` | field | google/antigravity/types.py:1376 |
| module | `StopReason` | class | google/antigravity/types.py:1379 |
| StopReason | `UNSPECIFIED = 'UNSPECIFIED'` | value | google/antigravity/types.py:1397 |
| StopReason | `MAX_MODEL_CALLS_EXCEEDED = 'MAX_MODEL_CALLS_EXCEEDED'` | value | google/antigravity/types.py:1398 |
| StopReason | `MAX_TOOL_CALLS_EXCEEDED = 'MAX_TOOL_CALLS_EXCEEDED'` | value | google/antigravity/types.py:1399 |
| StopReason | `MAX_INPUT_TOKENS_EXCEEDED = 'MAX_INPUT_TOKENS_EXCEEDED'` | value | google/antigravity/types.py:1400 |
| StopReason | `MAX_OUTPUT_TOKENS_EXCEEDED = 'MAX_OUTPUT_TOKENS_EXCEEDED'` | value | google/antigravity/types.py:1401 |
| StopReason | `MAX_TOTAL_TOKENS_EXCEEDED = 'MAX_TOTAL_TOKENS_EXCEEDED'` | value | google/antigravity/types.py:1402 |
| StopReason | `QUOTA_EXHAUSTED = 'QUOTA_EXHAUSTED'` | value | google/antigravity/types.py:1403 |
| module | `WorkflowProgress` | class / beta | google/antigravity/types.py:1407 |
| WorkflowProgress | `script_path: str = ''` | field | google/antigravity/types.py:1421 |
| WorkflowProgress | `script: str = ''` | field | google/antigravity/types.py:1422 |
| WorkflowProgress | `description: str = ''` | field | google/antigravity/types.py:1423 |
| WorkflowProgress | `output: str = ''` | field | google/antigravity/types.py:1424 |
| module | `Step` | class | google/antigravity/types.py:1427 |
| Step | `id: str = ''` | field | google/antigravity/types.py:1459 |
| Step | `step_index: int = 0` | field | google/antigravity/types.py:1460 |
| Step | `trajectory_id: str = ''` | field | google/antigravity/types.py:1461 |
| Step | `parent_trajectory_id: str = ''` | field | google/antigravity/types.py:1462 |
| Step | `depth: int = 0` | field | google/antigravity/types.py:1463 |
| Step | `type: StepType = StepType.UNKNOWN` | field | google/antigravity/types.py:1464 |
| Step | `source: StepSource = StepSource.UNKNOWN` | field | google/antigravity/types.py:1465 |
| Step | `target: StepTarget = StepTarget.UNKNOWN` | field | google/antigravity/types.py:1466 |
| Step | `status: StepStatus = StepStatus.UNKNOWN` | field | google/antigravity/types.py:1467 |
| Step | `content: str = ''` | field | google/antigravity/types.py:1468 |
| Step | `content_delta: str = ''` | field | google/antigravity/types.py:1469 |
| Step | `thinking: str = ''` | field | google/antigravity/types.py:1470 |
| Step | `thinking_delta: str = ''` | field | google/antigravity/types.py:1471 |
| Step | `tool_calls: list[ToolCall] = pydantic.Field(default_factory=list)` | field | google/antigravity/types.py:1472 |
| Step | `error: str = ''` | field | google/antigravity/types.py:1473 |
| Step | `is_complete_response: bool \| None = None` | field | google/antigravity/types.py:1474 |
| Step | `structured_output: Any \| None = None` | field | google/antigravity/types.py:1475 |
| Step | `workflow_progress: WorkflowProgress \| None = None` | field | google/antigravity/types.py:1476 |
| Step | `usage_metadata: UsageMetadata \| None = pydantic.Field(default=None, deprecated='Step.usage_metadata is deprecated and will be removed in a future release. Token usage is emitted per model invocation and does not map 1:1 to individual execution steps. Use ChatResponse.usage_metadata for turn-level usage or agent.conversation.total_usage for cumulative session usage.')` | field | google/antigravity/types.py:1477 |
| Step | `model_config = pydantic.ConfigDict(extra='allow')` | value | google/antigravity/types.py:1488 |
| module | `HookResult` | class | google/antigravity/types.py:1494 |
| HookResult | `model_config = pydantic.ConfigDict(extra='ignore')` | value | google/antigravity/types.py:1505 |
| HookResult | `allow: bool = True` | field | google/antigravity/types.py:1507 |
| HookResult | `message: str = ''` | field | google/antigravity/types.py:1508 |
| HookResult | `modified_args: dict[str, Any] \| None = None` | field | google/antigravity/types.py:1509 |
| module | `QuestionResponse` | class | google/antigravity/types.py:1512 |
| QuestionResponse | `model_config = pydantic.ConfigDict(extra='ignore')` | value | google/antigravity/types.py:1521 |
| QuestionResponse | `selected_option_ids: list[str] \| None = None` | field | google/antigravity/types.py:1523 |
| QuestionResponse | `freeform_response: str = ''` | field | google/antigravity/types.py:1524 |
| QuestionResponse | `skipped: bool = False` | field | google/antigravity/types.py:1525 |
| module | `QuestionHookResult` | class | google/antigravity/types.py:1528 |
| QuestionHookResult | `model_config = pydantic.ConfigDict(extra='ignore')` | value | google/antigravity/types.py:1536 |
| QuestionHookResult | `responses: list[QuestionResponse]` | field | google/antigravity/types.py:1538 |
| QuestionHookResult | `cancelled: bool = False` | field | google/antigravity/types.py:1539 |
| module | `AskQuestionOption` | class | google/antigravity/types.py:1542 |
| AskQuestionOption | `model_config = pydantic.ConfigDict(frozen=True, extra='ignore')` | value | google/antigravity/types.py:1545 |
| AskQuestionOption | `id: str` | field | google/antigravity/types.py:1547 |
| AskQuestionOption | `text: str` | field | google/antigravity/types.py:1548 |
| module | `AskQuestionEntry` | class | google/antigravity/types.py:1551 |
| AskQuestionEntry | `model_config = pydantic.ConfigDict(frozen=True, extra='ignore')` | value | google/antigravity/types.py:1554 |
| AskQuestionEntry | `question: str` | field | google/antigravity/types.py:1556 |
| AskQuestionEntry | `options: list[AskQuestionOption]` | field | google/antigravity/types.py:1557 |
| AskQuestionEntry | `is_multi_select: bool = False` | field | google/antigravity/types.py:1558 |
| module | `AskQuestionInteractionSpec` | class | google/antigravity/types.py:1561 |
| AskQuestionInteractionSpec | `model_config = pydantic.ConfigDict(frozen=True, extra='ignore')` | value | google/antigravity/types.py:1564 |
| AskQuestionInteractionSpec | `questions: list[AskQuestionEntry]` | field | google/antigravity/types.py:1566 |
| module | `StopDecision` | class | google/antigravity/types.py:1569 |
| StopDecision | `ALLOW_STOP = 'ALLOW_STOP'` | value | google/antigravity/types.py:1579 |
| StopDecision | `CONTINUE = 'CONTINUE'` | value | google/antigravity/types.py:1580 |
| module | `StopHookResult` | class | google/antigravity/types.py:1583 |
| StopHookResult | `model_config = pydantic.ConfigDict(extra='ignore')` | value | google/antigravity/types.py:1593 |
| StopHookResult | `decision: StopDecision = StopDecision.ALLOW_STOP` | field | google/antigravity/types.py:1595 |
| StopHookResult | `reason: str = ''` | field | google/antigravity/types.py:1596 |
| module | `StopArgs` | class | google/antigravity/types.py:1609 |
| StopArgs | `model_config = pydantic.ConfigDict(extra='ignore')` | value | google/antigravity/types.py:1622 |
| StopArgs | `response_text: str = ''` | field | google/antigravity/types.py:1624 |
| StopArgs | `trajectory_id: str = ''` | field | google/antigravity/types.py:1625 |
| StopArgs | `continuation_count: int = 0` | field | google/antigravity/types.py:1626 |
| StopArgs | `stop_reason: StopReason = StopReason.UNSPECIFIED` | field | google/antigravity/types.py:1627 |
| StopArgs | `error_message: str = ''` | field | google/antigravity/types.py:1628 |
| module | `AntigravityConnectionError` | class | google/antigravity/types.py:1636 |
| module | `AntigravityCancelledError` | class | google/antigravity/types.py:1644 |
| AntigravityCancelledError | `__init__(self, message: str='The request was cancelled by the client.')` | method | google/antigravity/types.py:1647 |
| module | `AntigravityExecutionError` | class | google/antigravity/types.py:1652 |
| module | `ToolExecutionError` | class | google/antigravity/types.py:1660 |
| ToolExecutionError | `tool_name: str` | field | google/antigravity/types.py:1663 |
| ToolExecutionError | `server_name: str \| None` | field | google/antigravity/types.py:1664 |
| ToolExecutionError | `call_id: str \| None` | field | google/antigravity/types.py:1665 |
| ToolExecutionError | `step_id: str \| None` | field | google/antigravity/types.py:1666 |
| ToolExecutionError | `__init__(self, message: str, tool_name: str, server_name: str \| None=None, call_id: str \| None=None, step_id: str \| None=None)` | method | google/antigravity/types.py:1668 |
| module | `AntigravityValidationError` | class | google/antigravity/types.py:1683 |
| AntigravityValidationError | `__init__(self, message: str, errors: list[dict[str, Any]] \| None=None)` | method | google/antigravity/types.py:1694 |
| module | `StreamChunk` | class | google/antigravity/types.py:1723 |
| StreamChunk | `step_index: int` | field | google/antigravity/types.py:1726 |
| StreamChunk | `model_config = pydantic.ConfigDict(frozen=True)` | value | google/antigravity/types.py:1727 |
| module | `Thought` | class | google/antigravity/types.py:1730 |
| Thought | `text: str` | field | google/antigravity/types.py:1733 |
| Thought | `signature: bytes \| None = None` | field | google/antigravity/types.py:1734 |
| module | `Text` | class | google/antigravity/types.py:1737 |
| Text | `text: str` | field | google/antigravity/types.py:1740 |
| module | `ChatResponse` | class | google/antigravity/types.py:1743 |
| ChatResponse | `__init__(self, chunk_stream: AsyncIterator[StreamChunk \| ToolCall \| ToolResult], conversation: Any)` | method | google/antigravity/types.py:1756 |
| ChatResponse | `chunks(self) -> AsyncIterator[StreamChunk \| ToolCall \| ToolResult]` | property | google/antigravity/types.py:1769 |
| ChatResponse | `async __aiter__(self) -> AsyncIterator[str]` | method | google/antigravity/types.py:1815 |
| ChatResponse | `thoughts(self) -> AsyncIterator[str]` | property | google/antigravity/types.py:1822 |
| ChatResponse | `tool_calls(self) -> AsyncIterator[ToolCall]` | property | google/antigravity/types.py:1833 |
| ChatResponse | `async resolve(self) -> list[StreamChunk \| ToolCall \| ToolResult]` | method | google/antigravity/types.py:1843 |
| ChatResponse | `async text(self) -> str` | method | google/antigravity/types.py:1851 |
| ChatResponse | `async structured_output(self) -> Any \| None` | method | google/antigravity/types.py:1860 |
| ChatResponse | `usage_metadata(self) -> UsageMetadata \| None` | property | google/antigravity/types.py:1871 |
| ChatResponse | `stop_reason(self) -> StopReason` | property | google/antigravity/types.py:1876 |
| ChatResponse | `async cancel(self) -> None` | method | google/antigravity/types.py:1880 |
| module | `WorkflowResult` | class / beta | google/antigravity/types.py:1898 |
| WorkflowResult | `script_path: str` | field | google/antigravity/types.py:1918 |
| WorkflowResult | `script: str` | field | google/antigravity/types.py:1919 |
| WorkflowResult | `description: str` | field | google/antigravity/types.py:1920 |
| WorkflowResult | `output: str` | field | google/antigravity/types.py:1921 |
| WorkflowResult | `response_text: str` | field | google/antigravity/types.py:1922 |
| WorkflowResult | `__init__(self, chunk_stream: AsyncIterator[StreamChunk \| ToolCall \| ToolResult] \| None=None, conversation: Any=None, *, script_path: str='', script: str='', description: str='', output: str='', response_text: str='')` | method | google/antigravity/types.py:1924 |
| module | `SUPPORTED_IMAGE_MIMES = frozenset({'image/bmp', 'image/jpeg', 'image/png', 'image/webp'})` | alias_or_constant | google/antigravity/types.py:1986 |
| module | `SUPPORTED_DOCUMENT_MIMES = frozenset({'application/pdf', 'application/json', 'text/css', 'text/csv', 'text/html', 'text/javascript', 'text/plain', 'text/rtf', 'text/xml'})` | alias_or_constant | google/antigravity/types.py:1993 |
| module | `SUPPORTED_AUDIO_MIMES = frozenset({'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave', 'audio/mp3', 'audio/mp4', 'audio/webm', 'audio/aac', 'audio/ogg', 'audio/flac', 'audio/opus', 'audio/mpeg', 'audio/m4a', 'audio/l16'})` | alias_or_constant | google/antigravity/types.py:2005 |
| module | `SUPPORTED_VIDEO_MIMES = frozenset({'video/3gpp', 'video/avi', 'video/mp4', 'video/mpeg', 'video/mpg', 'video/quicktime', 'video/webm', 'video/wmv', 'video/x-flv'})` | alias_or_constant | google/antigravity/types.py:2022 |
| module | `Image` | class | google/antigravity/types.py:2137 |
| module | `Document` | class | google/antigravity/types.py:2143 |
| module | `Audio` | class | google/antigravity/types.py:2149 |
| module | `Video` | class | google/antigravity/types.py:2155 |
| module | `BuiltinSlashCommandName` | class | google/antigravity/types.py:2161 |
| BuiltinSlashCommandName | `PLAN = 'plan'` | value | google/antigravity/types.py:2169 |
| module | `SlashCommand` | class | google/antigravity/types.py:2172 |
| SlashCommand | `model_config = pydantic.ConfigDict(frozen=True)` | value | google/antigravity/types.py:2179 |
| SlashCommand | `name: BuiltinSlashCommandName` | field | google/antigravity/types.py:2181 |
| module | `ContentPrimitive = str \| Image \| Document \| Audio \| Video \| SlashCommand` | alias_or_constant | google/antigravity/types.py:2184 |
| module | `Content = ContentPrimitive \| Sequence[ContentPrimitive]` | alias_or_constant | google/antigravity/types.py:2185 |
| module | `from_file(path: str \| pathlib.Path, description: str \| None=None) -> Image \| Document \| Audio \| Video` | function | google/antigravity/types.py:2201 |
| module | `from_bytes(data: bytes, mime_type: str, description: str \| None=None) -> Image \| Document \| Audio \| Video` | function | google/antigravity/types.py:2221 |

## google.antigravity.utils.interactive

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `async async_input(prompt: str='') -> str` | function | google/antigravity/utils/interactive.py:55 |
| module | `Spinner` | class | google/antigravity/utils/interactive.py:96 |
| Spinner | `__init__(self, message: str='Thinking...')` | method | google/antigravity/utils/interactive.py:99 |
| Spinner | `is_running(self) -> bool` | property | google/antigravity/utils/interactive.py:112 |
| Spinner | `update(self, message: str) -> None` | method | google/antigravity/utils/interactive.py:116 |
| Spinner | `pause(self) -> None` | method | google/antigravity/utils/interactive.py:120 |
| Spinner | `resume(self) -> None` | method | google/antigravity/utils/interactive.py:131 |
| Spinner | `get_active(cls) -> Spinner \| None` | method | google/antigravity/utils/interactive.py:139 |
| Spinner | `pause_active(cls) -> None` | method | google/antigravity/utils/interactive.py:144 |
| Spinner | `resume_active(cls) -> None` | method | google/antigravity/utils/interactive.py:151 |
| Spinner | `async __aenter__(self) -> 'Spinner'` | method | google/antigravity/utils/interactive.py:168 |
| Spinner | `async __aexit__(self, exc_type, exc_val, exc_tb) -> None` | method | google/antigravity/utils/interactive.py:177 |
| module | `ToolConfirmationHook` | class | google/antigravity/utils/interactive.py:210 |
| ToolConfirmationHook | `async run(self, context: hooks.HookContext, data: types.ToolCall) -> hooks.HookResult` | method | google/antigravity/utils/interactive.py:213 |
| module | `async ask_user_handler(tc: types.ToolCall, reason: str='') -> bool` | function | google/antigravity/utils/interactive.py:247 |
| module | `AskQuestionHook` | class | google/antigravity/utils/interactive.py:293 |
| AskQuestionHook | `async run(self, context: hooks.HookContext, data: types.AskQuestionInteractionSpec) -> hooks.QuestionHookResult` | method | google/antigravity/utils/interactive.py:296 |
| module | `async run_interactive_loop(config: connection_module.AgentConfig, agent_class: type[agent_module.Agent]=agent_module.Agent) -> None` | function | google/antigravity/utils/interactive.py:407 |

## google.antigravity.utils.otel

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `OTelSessionStartHook` | class | google/antigravity/utils/otel.py:87 |
| OTelSessionStartHook | `async run(self, context: hooks.HookContext, data: None) -> None` | method | google/antigravity/utils/otel.py:90 |
| module | `OTelSessionEndHook` | class | google/antigravity/utils/otel.py:97 |
| OTelSessionEndHook | `async run(self, context: hooks.HookContext, data: None) -> None` | method | google/antigravity/utils/otel.py:100 |
| module | `OTelPreTurnHook` | class | google/antigravity/utils/otel.py:108 |
| OTelPreTurnHook | `__init__(self, agent_name: str='Antigravity')` | method | google/antigravity/utils/otel.py:111 |
| OTelPreTurnHook | `async run(self, context: hooks.HookContext, data: types.Content) -> hooks.HookResult` | method | google/antigravity/utils/otel.py:114 |
| module | `OTelPostTurnHook` | class | google/antigravity/utils/otel.py:132 |
| OTelPostTurnHook | `async run(self, context: hooks.HookContext, data: str) -> None` | method | google/antigravity/utils/otel.py:135 |
| module | `OTelPreStepHook` | class | google/antigravity/utils/otel.py:165 |
| OTelPreStepHook | `async run(self, context: hooks.HookContext, data: types.Step) -> None` | method | google/antigravity/utils/otel.py:168 |
| module | `OTelPostStepHook` | class | google/antigravity/utils/otel.py:250 |
| OTelPostStepHook | `async run(self, context: hooks.HookContext, data: types.Step) -> None` | method | google/antigravity/utils/otel.py:253 |
| module | `OTelPreToolCallHook` | class | google/antigravity/utils/otel.py:290 |
| OTelPreToolCallHook | `async run(self, context: hooks.HookContext, data: types.ToolCall) -> hooks.HookResult` | method | google/antigravity/utils/otel.py:293 |
| module | `OTelPostToolCallHook` | class | google/antigravity/utils/otel.py:358 |
| OTelPostToolCallHook | `async run(self, context: hooks.HookContext, data: types.ToolResult) -> None` | method | google/antigravity/utils/otel.py:361 |
| module | `OTelOnToolErrorHook` | class | google/antigravity/utils/otel.py:410 |
| OTelOnToolErrorHook | `async run(self, context: hooks.HookContext, data: Exception) -> Any` | method | google/antigravity/utils/otel.py:413 |
| module | `get_otel_hooks(agent_name: str='Antigravity') -> list[hooks.Hook]` | function | google/antigravity/utils/otel.py:447 |

## google.antigravity.utils.state

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `StateStore` | class | google/antigravity/utils/state.py:23 |
| StateStore | `__init__(self, parent: StateStore \| None=None) -> None` | method | google/antigravity/utils/state.py:32 |
| StateStore | `get_state(self, key: str, default: Any=None) -> Any` | method | google/antigravity/utils/state.py:43 |
| StateStore | `set_state(self, key: str, value: Any) -> None` | method | google/antigravity/utils/state.py:61 |
| StateStore | `update_state(self, key: str, updater_fn: Callable[[Any], Any], default: Any=None) -> Any` | method | google/antigravity/utils/state.py:71 |
| StateStore | `lock(self) -> threading.RLock` | method | google/antigravity/utils/state.py:104 |

## google.antigravity.workflows

| 所属对象 | 声明 | 分类 | 定位 |
| --- | --- | --- | --- |
| module | `WorkspaceMode = Literal['inherit', 'branch', 'share']` | alias_or_constant | google/antigravity/workflows.py:35 |
| module | `WorkflowError` | class | google/antigravity/workflows.py:54 |
| module | `ToolError` | class | google/antigravity/workflows.py:58 |
| ToolError | `__init__(self, tool: str, message: str) -> None` | method | google/antigravity/workflows.py:66 |
| module | `args: dict[str, Any] = {}` | alias_or_constant | google/antigravity/workflows.py:87 |
| module | `WorkflowAgent` | class | google/antigravity/workflows.py:99 |
| module | `log(*values: Any) -> None` | function | google/antigravity/workflows.py:124 |
| module | `phase(name: str) -> str` | function | google/antigravity/workflows.py:131 |
| module | `agent(prompt: str \| None=None, schema: Any=None, role: str \| None=None, type_name: str='self', workspace: WorkspaceMode='inherit') -> WorkflowAgent` | function | google/antigravity/workflows.py:137 |
| module | `call_tool(name: str, **tool_args: Any) -> Coroutine[Any, Any, str]` | function | google/antigravity/workflows.py:182 |
| module | `parallel(items: Iterable[Any], fn: Callable[[Any], Awaitable[Any]]) -> Coroutine[Any, Any, list[Any]]` | function | google/antigravity/workflows.py:190 |
| module | `pipeline(items: Iterable[Any], fn: Callable[[Any], Awaitable[Any]]) -> Coroutine[Any, Any, list[Any]]` | function | google/antigravity/workflows.py:199 |
| module | `validate_workflow_source(source: str) -> None` | function | google/antigravity/workflows.py:308 |
| module | `extract_workflow_source(fn_or_def: Callable[[], Any] \| WorkflowDefinition) -> str` | function | google/antigravity/workflows.py:335 |
| module | `WorkflowDefinition` | class | google/antigravity/workflows.py:436 |
| WorkflowDefinition | `name: str` | field | google/antigravity/workflows.py:446 |
| WorkflowDefinition | `description: str` | field | google/antigravity/workflows.py:447 |
| WorkflowDefinition | `source: str` | field | google/antigravity/workflows.py:448 |
| WorkflowDefinition | `fn: Callable[[], Any]` | field | google/antigravity/workflows.py:449 |
| module | `define(fn: Callable[[], Any]) -> WorkflowDefinition` | function | google/antigravity/workflows.py:455 |

