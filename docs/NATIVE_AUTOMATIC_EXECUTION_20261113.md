# 原生执行请求的自动授权衔接

2026-11-13，配合 Crossnode 移除手动执行审批。

原生执行请求继续经过 `agent_native_approval`，取得 Host 对当前 grant 的即时决定与单次操作回执。适配器只把明确成功的 `allow` 回执交回 CLI；撤权、缺失或未完成回执继续按原错误/拒绝语义处理。没有新增会话身份、重发原输入或扩大已选 sandbox/profile 的流程。

`native-controls.ts` 的可选模式取消第二次人工确认元数据，并更新描述。Claude、Codex、DSH 的模型提示不再要求从用户取得每次执行批准。既有 native mode、Codex permission profile、工作模式及权限生效回执保持原格式。

## 必须分别处理的原生通道

- Claude 的 `canUseTool` 能回传 allow/deny；bypass 模式仍可能将 ask rule 和需要用户交互的工具交给回调。`AskUserQuestion`、MCP elicitation、已接入原生 dialog 保留真实问答/网页交互通道。显式 Plan 工作模式的退出继续走原模式转换，不能以普通执行回执代替切换。[Claude Agent SDK 权限文档](https://code.claude.com/docs/en/agent-sdk/permissions)
- Codex command/file/permissions 请求继续经 App Server 回应。permissions 响应仍只含请求子集，scope 为 turn，不改成 session；`tool/requestUserInput` 和 `mcpServer/elicitation/request` 是不同交互，不能按标题猜答案。[Codex App Server](https://learn.chatgpt.com/docs/app-server)
- 不把全部 Codex 选择强制改为 `never`：已有真实 CLI 隔离验收中，该策略会拒绝 MCP elicitation，见 `CODEX_ADAPTATION_PROGRESS.md` 第一组。该结论是已验版本行为，不宣称为所有未来版本通用承诺。
- DSH 官方 SDK 的 `approval/request` 回传 `allowed-once`、`rejected` 或 `cancelled`；原生 `never` 在派发前生效。现有 SDK 所有权和取消校验继续使用，提问走 `user-question/ask`。[DSH SDK server](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/server/README.md)
- Antigravity 已验的 `crossnode_only` 项目操作沿 Host MCP 自动授权；原生 file/shell 工具的既有支持边界不因移除人工审批而改变。本轮未新增原生访问能力，也未宣称远端或 macOS 已验收。

上面三个官方页面于本轮只读核对；没有改写用户的 CLI 配置、账号或历史。

## 回归证据

- 最终原生请求、Codex权限子集、Claude/Codex elicitation、Codex/DSH权限组合49项全部通过，日志 `.scratch/native-automatic-approval-interaction-tests.log`。
- 真实Host隔离用例不再调用人工批准API：当前grant下的原生请求立即取得成功回执，相同key复用原操作ID，下一个请求有独立回执，撤权后新请求拒绝；grant未被原生权限子集请求改写。
- 缺少或未完成的Host回执不能伪造允许；AskUserQuestion、requires_user_interaction和显式Plan退出不被当作普通执行请求作答。
- 先前7文件组合中，未改动的Antigravity运行/档案、DSH SDK审批及Claude控制用例通过；新增缺失回执用例暴露了空结果解引用，修正为明确拒绝后受影响16项通过。各组合重叠，不相加。
- TypeScript检查通过，日志 `.scratch/native-automatic-approval-check.log`。构建和真实服务器验收由根线程统一完成。
