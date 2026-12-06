# Gemini CLI：现状、接口与 Antigravity 迁移边界

采集日期：2026-11-10。这里只归档公开资料及固定版本源码，没有安装 CLI、登录账户、运行模型或验证服务器兼容性。

## 1. 先确定接入的是哪条产品线

| 名称 | 官方入口 | 能力边界 |
| --- | --- | --- |
| Gemini CLI | `gemini`；npm `@google/gemini-cli` | 开源终端 Agent，含自己的工具、策略、历史和 ACP 实现 |
| Antigravity CLI | `agy` | 新 Agent 平台的终端入口；不是 Gemini CLI 的同参数重命名 |
| Gemini CLI Core | `@google/gemini-cli-core` | CLI 的底层实现包，有导出不等于具备独立、跨版本稳定的 Agent SDK 契约 |
| Google Gen AI SDK | JS `@google/genai`、Python `google-genai` | 模型 API、流式生成、Chat 对象和多模态能力；不自动提供 CLI 的历史、授权、操作幂等和恢复 |
| Antigravity SDK | `google-antigravity` | Antigravity Agent SDK；独立档案见本目录 SDK 分册 |

Google 于 2026-05-19 宣布整合个人用户产品路线；免费个人账户及 Google AI Pro/Ultra 的 Gemini CLI 服务于 2026-06-18 转向 Antigravity。企业 Code Assist Standard/Enterprise、Google Cloud 上的 Code Assist for GitHub，以及受支持付费 API/Vertex 路径仍需单独判断。**不能因为用户拥有 Pro/Ultra 就为其选择旧 Gemini CLI 的个人登录通道。** 官方同时说明初始迁移并非功能逐项相同。[服务迁移公告](https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/)、[当前官方仓库](https://github.com/google-gemini/gemini-cli)。

Antigravity 的迁移向导会检测旧配置，供用户选择导入扩展、全局设置和 MCP，并处理认证存储；这是配置导入能力，不证明两个 Agent 的原生会话 ID、事件、断线重放或审批协议可互换。[官方迁移指南](https://antigravity.google/docs/cli/gcli-migration/)。

## 2. 版本与证据

| 项目 | 本次事实 |
| --- | --- |
| Gemini CLI npm latest | `0.67.0`；npm 元数据声明 Node `>=20` |
| 固定源码 | `1930f25394c4b6338b64ffdb43083fca41614798`，commit 时间 `2026-11-09T22:27:15Z` |
| 固定源码 package 版本 | `0.69.0-nightly.20261104.g89e9d25d6`；不能等同 npm stable |
| 页面与源码 | 官方站点可变页面 + 上述固定 commit 的文档、ACP dispatcher/session manager 源码 |
| 运行验收 | 未做；平台、认证、模型、权限往返和断线恢复均待隔离测试 |

版本元数据为采集时事实，未来更新需重新获取，不能把文档主分支当成已安装版本。机器清单为 [gemini-inventory.json](gemini-inventory.json)，每项有唯一 ID、源文件、行号及固定 commit 链接。原始摘档位于 `.scratch/antigravity-reference-20261110/gemini-*`，JSON 清单记录摘要。

## 3. 两种程序接入方式

### Headless 一次执行

`gemini -p <prompt> --output-format json` 提供最终对象；`stream-json` 提供逐行事件，便于过程展示。管道输入也可能触发非交互运行。适合脚本和单次调用，但不能由“输出可流式”推断 stdin 还支持持续多轮控制。[Headless 文档](https://geminicli.com/docs/cli/headless/)。

| 输出/事件 | 含义 | Crossnode 必须处理 |
| --- | --- | --- |
| `json.response/stats/error` | 最终回答、统计和可选错误 | 退出状态与对象共同确认，不把非空 stdout 当成功 |
| `init` | 原生会话、模型元数据 | 绑定实际原生 ID，区别本地 turn ID |
| `message` | 用户/助手内容 | 按角色和增量语义合并，避免最终内容重复 |
| `tool_use` / `tool_result` | 工具调用与结果 | 关联调用 ID，保留错误和未知结果 |
| `error` | 警告或错误事件 | 不能一律视为整个会话终结 |
| `result` | 本次执行结局与统计 | 等待最终结局，结合进程关闭确认 |

文档列出的退出码为 `0` 成功、`1` 一般/API 错误、`42` 输入错误、`53` 超过轮数限制。EOF 或管道退出不是原生中断回执。输入写入成功也不是服务商已执行的证据。

### ACP 长连接

官方文档以 `gemini --acp` 为程序接入入口，通信采用 stdio 上的 JSON-RPC；当前实现为 NDJSON。前期某些页面仍列 `--experimental-acp`，必须按目标二进制能力探测，不把旧别名当唯一入口。[ACP 文档](https://geminicli.com/docs/cli/acp-mode/)、[固定实现目录](https://github.com/google-gemini/gemini-cli/tree/1930f25394c4b6338b64ffdb43083fca41614798/packages/cli/src/acp)。

| SDK/实现方法名 | 职责 | 接入约束 |
| --- | --- | --- |
| `initialize` | 协议版本、客户端/Agent 能力与认证方式协商 | 协商结果决定能力，不硬编码所有扩展 |
| `authenticate` | 选择认证方法 | 不向聊天发送密码；不能用模型首轮代替认证检查 |
| `newSession` | 新建会话 | 绑定 cwd、MCP 和运行身份 |
| `loadSession` | 读取已有会话 | 必须传确切会话 ID 与原项目 cwd |
| `prompt` | 发起本轮输入 | 记录提交状态，传输未知时不自动重复 |
| `cancel` | 取消当前输入 | 等待停止结果；不能从 socket 关闭推断取消成功 |
| `setSessionMode` | 更新审批模式 | 保留独立的 Crossnode 工具授权，不把模式映射为无限权限 |
| `unstable_setSessionModel` | 修改当前模型 | 名称明确 unstable；按协商和版本提供，不承诺跨版本稳定 |

表中是 TypeScript 方法名，不是可不加转换直接发送的 JSON-RPC wire 名称。开发时应使用对应固定 ACP SDK 的映射，不能照搬 Claude 的控制帧。[固定 dispatcher](https://github.com/google-gemini/gemini-cli/blob/1930f25394c4b6338b64ffdb43083fca41614798/packages/cli/src/acp/acpRpcDispatcher.ts)。

当前 `newSession` 接收 `{cwd,mcpServers}`；`loadSession` 接收 `{sessionId,cwd,mcpServers}`。ACP 文档正文仍声称在 initialize 提供 MCP；此处存在文档漂移，开发须核对固定声明、实现与握手实测。`session/request_permission` 中 MCP 工具的 `toolCall._meta['gemini-cli'].mcp.server_name/tool_name` 可用于明确来源，字段本身不构成授权。[固定 session manager](https://github.com/google-gemini/gemini-cli/blob/1930f25394c4b6338b64ffdb43083fca41614798/packages/cli/src/acp/acpSessionManager.ts)。

ACP 支持客户端文件代理，但它不自动证明所有 Shell、MCP、浏览器操作都在 Windows 本地执行；需要逐类检查实际调用路径和策略。不能以实现了 MCP 就宣称重定向了所有原生工具。

## 4. 历史、分支与恢复

- `--resume <UUID>` 是确切恢复候选；不要在多会话环境用 `latest` 或列表序号替代永久标识。
- `--list-sessions`、`--delete-session` 的范围依项目工作目录；不能在另一个 cwd 中误判历史丢失。
- 自动历史存储在 HOME 下 `.gemini/tmp/<project_hash>/chats/`。执行用户、HOME、cwd 改变都可能改变查找范围。
- `/resume save/list/resume` 和兼容 `/chat` 是交互命令。命名检查点可作人工分支点，但不是已确认的 Claude 式 `forkSession/upToMessageId` SDK。
- `/restore` 属于文件检查点功能，会影响工作树；不能拿它直接实现“只编辑重发一条消息”。旧 `--checkpointing` 已在 0.11.0 删除，设置改用 `general.checkpointing.enabled`。
- 自动保留策略会清理历史；Crossnode 需要感知用户设定的 `general.sessionRetention`，不能假设磁盘历史永久存在。

来源：[会话管理](https://geminicli.com/docs/cli/session-management/)、[检查点](https://geminicli.com/docs/cli/checkpointing/)、[交互命令](https://geminicli.com/docs/reference/commands/)。SSH 断开保活、事件 ACK 游标、持久 worker 和本地工具未知结果对账仍属于 Crossnode 的服务责任，不能由“CLI 自动保存会话”推导为已经具备这些保证。

## 5. 权限、配置及工具

审批模式包括 `default/auto_edit/yolo/plan`；yolo/auto-edit 不能分别简单等同于 Crossnode 全权限/仅允许编辑。策略引擎允许 `allow/deny/ask_user` 并按规则优先级评估；MCP 来源、参数、交互环境也可进入匹配。`--allowed-tools` 在部分参考中已标记 deprecated，应优先核对 Policy Engine。[策略引擎](https://geminicli.com/docs/reference/policy-engine/)。

配置有用户、工作区、系统/管理范围，外加环境和命令行覆盖；`GEMINI_CLI_HOME` 的准确含义需按目标版本核验。模型、代理、认证、工具、扩展和沙箱的变化都应进入实例复用条件，不能只比较模型名称。安全相关关键配置族包括 `security`、`tools`、`mcpServers`、`policyPaths`、`hooks`、`extensions` 以及实验功能。[完整配置参考](https://geminicli.com/docs/reference/configuration/)。机器清单已枚举该固定配置文档中识别到的 215 个点路径配置键和 33 个环境变量名，但不是从可执行程序生成的完整设置 schema。

沙箱与审批分开；不能因为 yolo 免审批就关闭沙箱，也不能直接套用 Claude 的 root/BYPASS 行为。平台运行和 root 限制仍待实际测试。[沙箱文档](https://geminicli.com/docs/cli/sandbox/)。

MCP 参数/Schema、可见工具列表与实际执行权限分别核验。扩展、Hook 和技能能引入执行代码，不能在目录查询或账号展示时顺带加载用户未授权扩展。[MCP 文档](https://geminicli.com/docs/tools/mcp-server/)。

## 6. SDK 边界

Google Gen AI SDK 提供 `GoogleGenAI`、`models.generateContent/generateContentStream`、`chats.create`、`Chat.sendMessage/sendMessageStream` 等模型 API 封装。Chat 维护的是 SDK 本地对象的历史，不等于 CLI 磁盘会话；不能用它恢复 `gemini --resume` 产生的原生 ID，也不能宣称它拥有 CLI 的审批或工具执行器。[官方 JS SDK](https://github.com/googleapis/js-genai)、[官方类型参考](https://googleapis.github.io/js-genai/release_docs/)。

`@google/gemini-cli-core` 在固定仓库中有 `dist/index.js` 入口且被 CLI 使用。可以作为理解事件、配置和工具实现的来源，但本次未建立完整发布包声明档案，也未发现可据此直接承诺为 Claude Agent SDK 等价稳定层的证据。接入优先对比公开 ACP 与 CLI Headless，而不是依赖内部类绕过原生流程。[Core 包元数据](https://github.com/google-gemini/gemini-cli/blob/1930f25394c4b6338b64ffdb43083fca41614798/packages/core/package.json)。

## 7. 文档漂移与待验证项

| 观察到的差异/缺口 | 开发前处理 |
| --- | --- |
| auth 指南仍推荐个人 Pro/Ultra 登录，而当前 README/服务迁移公告已改变适用范围 | 以当前服务迁移公告和实际账号资格为准，保留旧指南来源但不照旧承诺 |
| ACP 文档仍指向已移除 `acpClient.ts` | 固定实现已拆分 dispatcher/session manager；不要按旧路径开发 |
| ACP MCP 所在请求存在 prose 与源码差异 | 使用固定 SDK 声明并做 initialize/new/load 隔离测试 |
| cheatsheet 仍有 experimental ACP 名称 | 不根据单页否定 `--acp`，核对目标版本 |
| npm stable 与 repo nightly 不同 | 接入前锁定实际安装版本、包摘要和声明 |
| 原生 fork、编辑指定历史输入、运行中思考强度修改、订阅/邮箱读取 | 本次未建立跨版本公开契约；不抄 Claude 参数名补齐 |
| 断线时模型是否继续、cancel 是否可复用、工具批准后的未知状态 | 真实服务器隔离验收，覆盖请求发送前/后、工具结果前/后断线 |

下阶段建议：先确定账号类型与选择 Antigravity/Gemini 的路由，再锁版本；先验证公开控制接口和授权往返，再设计常驻复用、准确 native ID、事件去重和恢复对账。未经上述验证不把 Gemini 和 Antigravity 合成同一个适配器。
