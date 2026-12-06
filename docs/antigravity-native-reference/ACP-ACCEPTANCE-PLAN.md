# Antigravity ACP 隔离验收协议备忘

核实日期：2026-11-11。此文件是官方协议与可执行请求形状的备忘，不是实际验收结果。Antigravity 使用 **ACP v1**；不要套用 v2 Draft，也不要套用 Claude 控制帧。

后续实际结果见[工具桥与本机运行验收](../ANTIGRAVITY_BRIDGE_ACCEPTANCE_20261111.md)。原生 MCP 不触发审批及工具图片观察载荷缺失，由 Crossnode Host 桥处理，不伪造 ACP 能力。

## 官方来源与适用范围

| 来源 | 用途 |
| --- | --- |
| [Antigravity ACP](https://antigravity.google/docs/ide/extensions/acp) | agy 入口、认证方法、CLI 侧行为与参数 |
| [ACP v1 initialization](https://agentclientprotocol.com/protocol/v1/initialization) | 协商、能力、版本与客户端身份 |
| [session setup](https://agentclientprotocol.com/protocol/v1/session-setup) | new/load/resume 与 MCP 配置 |
| [prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn) | prompt、update、stopReason 与取消 |
| [tool calls](https://agentclientprotocol.com/protocol/v1/tool-calls) | 工具状态与权限请求、答复 |
| [content](https://agentclientprotocol.com/protocol/v1/content) | 文本、图片、资源内容 |
| [filesystem](https://agentclientprotocol.com/protocol/v1/file-system) | 客户端文本文件读写 |
| [terminals](https://agentclientprotocol.com/protocol/v1/terminals) | 客户端命令的创建、输出、等待、停止和释放 |
| [cancellation](https://agentclientprotocol.com/protocol/v1/cancellation) | 对请求的可选级联取消；与 prompt 取消的区别 |

网页是滚动规范。只调用本次真实 initialize 已协商支持的能力；本机 CLI 1.3.2 的根帮助未列 ACP，本文件不据此推断该安装一定支持或一定不支持。

## 线协议

启动独立 `agy acp` 子进程，工作目录为专用测试目录；stdio 为双向 JSON-RPC。一个 JSON 对象一行，无 Claude `control_request` 外壳。stdout 只供协议解析，stderr 独立收集并脱敏。不要把一块网络数据当作一个完整 JSON；跨行、跨 UTF-8 分片均需缓冲。

请求带唯一 `id`；通知不带 `id`。Agent 可同时向客户端发请求，不能只实现客户端 request→response 后忽略服务端请求，否则权限等待会形成死锁。

## 1. 初始化与认证

最低风险的协议探测先不声明尚未实现的文件和终端能力：

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"crossnode-isolated-probe","version":"0.1.0"}}}
```

若测试客户端确实实现并限制到夹具目录，可改用：

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":true,"writeTextFile":true},"terminal":true},"clientInfo":{"name":"crossnode-isolated-probe","version":"0.1.0"}}}
```

核对返回的 `protocolVersion`、`agentInfo`、`agentCapabilities` 和 `authMethods`。如版本不匹配即停止。客户端使用真实名称，不伪装 Zed/JetBrains 等编辑器以获取额外模型资格。

Antigravity 官方列出的认证方法 ID 有 `oauth-personal`、`oauth-business`、`gemini-api-key`、`agent-platform`、`terminal-login`；实际使用服务端返回的 ID。认证请求形状为：

```json
{"jsonrpc":"2.0","id":2,"method":"authenticate","params":{"methodId":"<advertised-method-id>"}}
```

不可仅凭 initialize 成功判定认证可用。未认证的 session/new 或 prompt 可能返回 `-32000` / Authentication required。优先确认 CLI 已有登录可在新隔离会话中复用；没有时报告需要登录，不自行刷新/退出用户账号。`clientCapabilities.auth.terminal` 只在客户端真能承担终端授权交互时声明，不为越过认证错误而虚报。

## 2. 创建与准确恢复

```json
{"jsonrpc":"2.0","id":3,"method":"session/new","params":{"cwd":"<absolute-fixture-directory>","mcpServers":[]}}
```

保存返回的 `sessionId`，以及 modes/configOptions 等实际返回项。目录必须是绝对路径，不用项目名称代替 cwd。

服务端 `agentCapabilities.loadSession === true` 才允许：

```json
{"jsonrpc":"2.0","id":4,"method":"session/load","params":{"sessionId":"<exact-native-id>","cwd":"<same-absolute-fixture-directory>","mcpServers":[]}}
```

load 会通过 `session/update` 回放历史，在回放结束后才答复原请求。回放是展示/状态同步，不是客户端重发旧 prompt；回放消息 ID 若存在则是不透明 ID，不能按字符串语义猜分支位置。

仅当 `agentCapabilities.sessionCapabilities.resume` 存在时，允许使用同形状的 `session/resume`。resume 应恢复上下文而不先重放完整历史。`session/close`、list 等也按对应能力协商，不凭文档描述预先假定可用。

恢复测试：第一轮生成仅存在于隔离提示中的随机短码；结束自有 ACP 客户端连接，重启自有进程，用准确 sessionId 恢复，再询问短码。第二轮不重新提供短码，不把记忆提示补进上下文。只有模型正确回忆才证明模型上下文恢复；单独 load 成功只证明加载请求被接受。

## 3. 提示、工具审批及回包

```json
{"jsonrpc":"2.0","id":5,"method":"session/prompt","params":{"sessionId":"<exact-native-id>","prompt":[{"type":"text","text":"<synthetic prompt>"}]}}
```

Agent 的 `session/update` 是通知，`params.update.sessionUpdate` 分派消息/工具状态。工具初次更新可能为 `tool_call`，后续为 `tool_call_update`；以 sessionId+toolCallId 合并。后续仅带变化字段，不能因缺少旧字段清空原工具信息。

斜杠命令按 [ACP 规范](https://agentclientprotocol.com/protocol/slash-commands)使用 `available_commands_update` 通告；清单可以异步到达或更新。`agy 1.5.14` 实机在 `session/load` 答复之后才发送清单。冷恢复验收应让 `/compact` 是首条 `session/prompt`，先确认同一原生会话通告了 `compact`，随后只发送 `[{"type":"text","text":"/compact"}]`，等待 `end_turn` 并验证实际生成检查点及相同会话继续对话。不要将无通告当作明确不支持，也不要向无通告的实例盲发普通文本。

Agent 发来的权限请求：

```json
{"jsonrpc":"2.0","id":91,"method":"session/request_permission","params":{"sessionId":"<exact-native-id>","toolCall":{"toolCallId":"<tool-id>"},"options":[{"optionId":"<id-from-agent>","name":"Allow once","kind":"allow_once"}]}}
```

答复必须选取这次请求实际提供的 `optionId`：

```json
{"jsonrpc":"2.0","id":91,"result":{"outcome":{"outcome":"selected","optionId":"<id-from-agent>"}}}
```

拒绝时同样选择实际 `reject_once` 对应 ID。隔离测试不选 allow_always，不写持久放行规则。验收分别覆盖允许、拒绝、取消，实际检查夹具文件/操作账本；不能把“收到了卡片”或自然语言回复视为执行证明。

文件方法只在声明相应 fs 能力后可由 Agent 调用：

```json
{"jsonrpc":"2.0","id":92,"method":"fs/read_text_file","params":{"sessionId":"<exact-native-id>","path":"<absolute-fixture-file>","line":1,"limit":20}}
{"jsonrpc":"2.0","id":92,"result":{"content":"<UTF-8 text>"}}
{"jsonrpc":"2.0","id":93,"method":"fs/write_text_file","params":{"sessionId":"<exact-native-id>","path":"<absolute-fixture-file>","content":"<UTF-8 text>"}}
{"jsonrpc":"2.0","id":93,"result":{}}
```

`terminal/create` 接受 sessionId、command、args、env（name/value数组）、绝对 cwd、outputByteLimit，立即返回 `terminalId`，不等待命令结束。后续方法为 `terminal/output`、`terminal/wait_for_exit`、`terminal/kill`、`terminal/release`，均绑定 sessionId/terminalId。不要将 release 当成 prompt cancellation。

**声明 fs/terminal 能力不保证 Agent 的全部原生工具自动改走客户端。** 对 Crossnode 必须实测实际执行地点，未经过本地 grant 的原生远端项目写入不应算兼容成功。

## 4. 原生停止

```json
{"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"<exact-native-id>"}}
```

这是通知，没有单独取消 ACK。客户端发送后应立即把当前轮未完成工具投影为取消中，并对所有仍待答的 `session/request_permission` 返回：

```json
{"jsonrpc":"2.0","id":91,"result":{"outcome":{"outcome":"cancelled"}}}
```

不等待可选的 `$/cancel_request`。Agent 应停止当前模型和工具工作；最后用原 session/prompt 请求的 ID 返回 `{"stopReason":"cancelled"}`。取消后仍可能先收到剩余工具状态更新，应消费到最终 prompt response。返回普通错误不应自动记为规范取消成功。

停止验收必须覆盖输出中、工具运行中、审批待答中。再向同 sessionId 发送无副作用提示，确认进程可复用及旧短码仍在上下文中；若进程关闭/换 native ID则单独标记，不冒充“停止后原进程复用”。

## 5. 图片往返分成三项

### A. 客户端图片输入模型

仅在 `agentCapabilities.promptCapabilities.image === true` 时：

```json
{"jsonrpc":"2.0","id":6,"method":"session/prompt","params":{"sessionId":"<exact-native-id>","prompt":[{"type":"text","text":"Describe the visible layout."},{"type":"image","mimeType":"image/png","data":"<base64>"}]}}
```

用本次生成的无敏感随机几何图，文件名、提示和替代文本不提供答案。ACP 接受请求不足以证明模型看到图，要求模型正确识别不可从文本推得的图中信息。

### B. MCP 工具图片回到模型

标准 MCP `tools/call` 的 result.content 返回 `{"type":"image","data":"<base64>","mimeType":"image/png"}`。图片由 Agent/MCP runtime 作为工具结果接入模型，不是 ACP `fs/read_text_file` 返回二进制。MCP transport需符合协商的 `mcpCapabilities`；Antigravity CLI官方远程仅承诺 Streamable HTTP，不能套用Python SDK的SSE能力。

本地 Streamable HTTP 测试服务器可通过 session/new 提供：

```json
{"type":"http","name":"isolated-images","url":"http://127.0.0.1:<fixture-port>/mcp","headers":[]}
```

该对象放在 `mcpServers` 数组中。只返回合成图片，无真实项目数据。模型最终须识别仅在图片里的随机信息；不要附上答案文本或以工具名暗示答案。

### C. 工具图片展示给客户端

ACP tool call content 的形状是外层工具内容包装：

```json
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"<exact-native-id>","update":{"sessionUpdate":"tool_call_update","toolCallId":"<tool-id>","status":"completed","content":[{"type":"content","content":{"type":"image","mimeType":"image/png","data":"<base64>"}}]}}}
```

协议能表示这种内容，并不证明 Antigravity 一定回传完整图片块。验收记录实际类型、字节数和图片摘要：模型看图成功但 ACP 只返回文本摘要时，B通过、C受限；只收到C而模型不能识别时，不能称B通过。

## 结果判定

| 项目 | 最低成功证据 | 不足以证明成功 |
| --- | --- | --- |
| 认证 | 隔离会话模型调用成功且路径符合预期认证 | initialize 返回 authMethods |
| 恢复 | 准确ID恢复后模型回忆隔离短码 | load/resume返回空对象 |
| 审批 | allow/reject/cancel分别有实际执行/拒绝账本 | 收到request_permission |
| 停止 | cancelled终态、工具停止证据、下一轮仍可用 | 只写出cancel通知或杀掉进程 |
| 图片 | A/B/C独立证据，盲图识别、摘要/字节数 | schema image能力或只有文本截图路径 |

本备忘不修改任何现有 Claude/Crossnode 会话、权限、目录或恢复状态。真正接入前还需把这些结果与 CNS 持久任务、工具幂等对账和原有授权边界一起验收。
