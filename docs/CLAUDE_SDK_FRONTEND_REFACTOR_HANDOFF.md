# Claude SDK 适配相关前端：重构交接档案

记录范围：2026-11-09 至 2026-11-10，Asia/Shanghai。源码唯一入口为 `D:/PythonCode/Agent/work`。本文供后续 Claude 优化和重构前端时使用，记录当前功能、接口语义、状态边界、文件及验收证据；不是要求保持现有组件结构或视觉设计不变。

先阅读 [Claude 原生接口档案](CLAUDE_NATIVE_INTERFACES.md)。该档案解释 CLI/SDK 能力，本文解释这些能力在 Crossnode 前端如何被使用。锁定 SDK 为 `0.3.312`；此前真实 Linux 服务器 CLI 为 `2.1.311`，本机 CLI 为 `2.1.316`。版本与源码、构建、运行中的 Host 分开记录。

## 1. 范围和证据口径

- 下表同时包含本次新增/修改的前端，以及后端优化所复用的既有前端。**接入新的后端能力不代表对应 UI 是这两天新写的。**
- 模型信息常驻读取、运行中模型/effort 切换、MCP 连接复用和原生停止，主要改变后端；已有选择器、停止按钮承接结果。
- 前端不能直接操作 Claude stdin、SDK Query、云端进程或凭据。全部通过 Owner RPC、受控事件与持久记录。
- `.scratch` 中的验收记录可能不随公开源码分发；未获得记录时不得把本文的历史验收结论当成当前版本验收。
- 2026-11-10 P1-2 已补真实 Windows 桌面外壳、完整 Workbench 页面点击验收。账号/MCP 状态使用明确标注的隔离替身；问题提交、取消、完成、数据库和 UI 是生产实现。并未通过这项 UI 测试重新验证真实账号登录或云端模型。

## 2. 功能和文件地图

所有路径相对于 `D:/PythonCode/Agent/work`。

| 功能 | 前端入口 | 后端/契约入口 | 本次变更归属 |
| --- | --- | --- | --- |
| 会话主页面、头部工具、消息和状态 | `packages/workbench/src/view-sessions.tsx` | `coordinator/src/conversations.ts`、`conversation-runtimes.ts`、`sessions.ts` | 新功能汇入已有页面 |
| 模型/思考强度选择、目录缓存 | `ui-model-options.tsx`、`lib-model-catalog-cache.ts`、`lib-model-catalog-profile.ts` | `agent_profiles.models`；`conversations.update`；`agent-host/src/resident-model-catalog.ts` | 复用原前端，后端减少独立探测和冷启动 |
| 权限和计划模式 | `ui-native-controls.tsx`、`lib-native-controls.ts` | `agent-host/src/native-controls.ts`、`agent-host/src/native-permissions.ts` | 保留原权限 UI 和语义 |
| 工具连接、定向重连、账号概况 | `ui-native-mcp.tsx`、`styles-native-mcp.css` | `contracts/src/native-mcp.ts`；`conversations.mcp.*`、`conversations.metadata` | 新增面板及账号显示 |
| MCP 表单/网页补充信息 | `ui-elicitation.tsx`、`lib-elicitation.ts`、`styles-elicitation.css` | `contracts/src/elicitation.ts`、`user-input.ts`；Host `agent_user_input` | 新增类型化交互卡 |
| 普通问题与交互卡统一入口 | `ui-user-questions.tsx`、`lib-user-questions.ts`、`lib-question-timeline.ts`、`styles-user-questions.css` | `questions.list/respond` | 扩展原问题卡和时间线 |
| 启动、停止、恢复、图片回传状态 | `lib-agent-activity.ts`、`ui-agent-activity.tsx`、`lib-chat-i18n.ts` | `session.activity`、startup diagnostics、turn timing | 消费准确阶段，不能用 UI 计时猜状态 |
| 请求、未知结果和事件恢复 | `lib-api.ts`、`lib-hooks.ts`、`lib-event-transport.ts`、`lib-store.ts` | Owner RPC 幂等、SSE cursor/epoch | 复用原机制 |
| 工具记录与图片预览 | `view-sessions.tsx`、`ui-interleaved-reply.tsx`、`ui-chat-attachments.tsx`、`lib-media-tools.ts`、`lib-native-subagents.ts` | 工具事件、图片引用、原生 subagent 信息 | 新独立工具不能破坏原事件展示 |
| Agent 认证诊断 | `view-agents.tsx` | Agent 诊断/认证类别 | 沿用诊断入口，账号描述不等于登录有效 |
| 原生标题 | 会话列表、`view-sessions.tsx` 中标题编辑 | `coordinator/src/conversations.ts`、原生 metadata helper | 沿用标题 UI，仅同步原生标题；智能标题设置已删除 |

`packages/` 下未写前缀的契约和后端路径均在对应 package 内。重构前应用 `rg --files` 核实文件名称；不要把表格视为可删除所有其它依赖的清单。

## 3. 模型与思考强度

### 3.1 读取

`useAgentModelCatalog` 使用 `agent_profiles.models`。查询 profile 会剔除用户当前选择的 model/effort，以免每次切换造成同一目录重复查询。缓存为 UI 内存中的有界集合，默认 5 分钟、128 项；共享进行中的请求。刷新失败保留上次成功结果，同时显式显示过期/失败；不能把旧结果伪装成最新。

单个视图退出不取消另一个视图共享的读取。50 秒读取上限避免共享槽永远被挂起的传输占用，它不是模型请求超时。允许手动模型值并保留目录未包含的当前值。effort 选项来自当前模型能力，不凭名称自行猜测。

后端优先从匹配配置与原生身份的常驻实例读取初始化模型列表；没有可用实例才回退独立探测。读取模型列表不会发送聊天提示。认证类别、模型列表、账号描述分别处理。

### 3.2 变更生效

UI 保存会话选项，后端决定能否对空闲实例使用 `setModel` / `applyFlagSettings`。有活动回复、待答问题、未结算工具、维护或身份不符时不得为了视觉即时反馈强行变更。

显式 model/effort 切回“跟随 Agent/模型默认”可能需要冷恢复：`null` 不一定等价于启动前配置。前端不得显示“切换成功”来代替后端确认，也不得自动重发当前消息。冷恢复继续原 native ID。

## 4. 工具连接与账号面板

入口为当前 Claude 会话头部“工具连接”。非 Claude、归档和已删除会话不显示。只有打开面板才请求状态和账号，关闭后不持续轮询。

| Owner RPC | 作用 | 不应发生的副作用 |
| --- | --- | --- |
| `conversations.mcp.status` | 当前原生 MCP 状态 | 不新开会话、不调用模型、不自动重连 |
| `conversations.metadata` | 当前常驻实例的允许账号字段/同 ID 标题 | 不返回 token、密码或完整初始化原文 |
| `conversations.mcp.reconnect` | 指定失败服务，带 revision/session/native ID 与操作 ID | 不重连所有服务、不扩大授权、不重复发原调用 |
| `conversations.mcp.reconnect.get` | 核对上次维护结果 | 不再次执行重连 |

服务状态：connected、failed、needs-auth、pending、disabled。只有明确 failed 且后端允许维护才提供可用的“重连此服务”。needs-auth 应提示使用原服务登录入口，不能当成网络故障自动重连。

重连结果区分 connected/not_connected/rejected/unknown。unknown 保留原请求 ID，允许只读核对；界面切换和关闭面板不得遗忘该请求并生成新重连。`unconfirmed` 内存表按 conversation ID 隔离，持久意图继续使用 `lib-api` 的规则。

显示“Claude 侧”和“本机托管工具”两层。前者显示工具桥连接成功，不能推断所有 Windows 托管扩展均正常。

账号概况只展示允许字段，来源是当前实例初始化描述；**不是认证有效性或套餐可用额度证明**。读取失败不显示上一会话账号，切换会话通过 `key={conversation.id}` 和按 key 的资源加载隔离旧响应。

### P1-2 实际发现的布局问题

1. 通用 `.chat-header-tool` 宽度为 28px，新文字按钮继承后变成竖排。`.chat-header-tool.native-mcp-open` 现按内容布局、不换行，图标不缩小；≤540px 隐藏文字并恢复图标宽度。
2. `.native-mcp-note` 在横向服务行与纵向面板共用，原 `flex-basis:100%` 把列表压至约 15px 并被 overflow 裁切。现在仅 `li > .native-mcp-note` 占满行，面板说明自然高度。
3. 长账号文字使用换行规则。重构必须用完整应用 CSS 层叠验收，独立组件样式不能覆盖跨文件冲突。

## 5. 补充信息卡：三类交互不能混淆

1. `can_use_tool`：权限审批。
2. `AskUserQuestion`：普通问题/选项。
3. MCP elicitation：form 或 url，回复 `accept / decline / cancel`。

原生 `request_user_dialog` 是第四种协议。本文件初始快照尚未声明支持，新增时必须单列其 kind、结果类型及取消语义，不把它直接转换成权限 allow/deny。

### 5.1 Form

保留 number/integer/boolean/string、枚举、多选、required、默认值、顺序及约束。0、false、空字符串、空数组和省略值不等价。可选字段通过显式勾选决定是否包含。默认值不会自动提交。

输入 Enter 和中文输入法确认不应意外提交。客户端校验基本类型和取值；服务方正则由 Host 有时限的 worker 校验。异步校验后 Host 重新核对授权和请求状态。

草稿按 project/question ID 放在内存，切换会话可保留；解决后删除。草稿、签名 URL、答案不进入 localStorage。原请求与必要回执在私有数据库持久保存，不可在重构时随意去掉恢复能力。

### 5.2 URL

显示服务来源和真实目标域名，主动“打开”才导航，`noopener noreferrer` 和无 referrer 保留。仅允许现有目标检查认可的链接；无效链接允许拒绝或取消。不要展示签名路径/凭据作为普通标题。

状态必须区分：

| 事件 | 卡片状态 |
| --- | --- |
| 收到 URL 请求 | 待处理，允许打开/继续/拒绝/取消 |
| 仅打开页面 | 仍待处理，不发 accept |
| 点击“已处理网页，继续”并保存成功 | 已提交回复，等待网页完成通知 |
| 匹配原请求的 completion | 网页操作已完成 |
| 用户拒绝 | 已拒绝提供 |
| 用户取消/原生撤销 | 已取消，不被迟到 completion 恢复 |

accept 不是网页流程完成。重复或迟到通知必须落到原卡片，不能新增问题，不能进入另一个会话。使用 `questions.list` 的 `include_resolved:true` 才能显示已提交和已完成卡片。

### 5.3 提交未知与恢复

通过 `questions.respond` 提交类型化答案；同时禁用更改和重复点击。若响应丢失，保留原 request ID 和原答案，只允许“刷新状态”或“核对原提交”，不能新造 ID 重发副作用。原问题已取消，晚到答案应拒绝；不能把上轮回答送给下一轮。

`currentQuestionRecord` 合并本地提交结果与最新持久记录。不要让较旧的本地 answered 状态覆盖后来到达的 completion。UI 关掉不等于任务取消；Owner 取消、原生撤销和 Host 退出各有后端规则。

## 6. 停止、恢复和启动状态

- 用户“停止回复”走 Owner 取消入口，后端尝试带证明的原生 interrupt。按钮点击或收到 ACK 不等于停止完成。
- 能证明本轮已退休、工具/队列已排空和权限已撤销时才允许下轮热复用。SDK 有排队插话时可关闭进程兜底，前端不得保证总能保留进程。
- 授权撤销、内部取消、Host 退出等不与用户 Stop 混为一谈；不要为了重构复用错误的取消方法。
- `recovering_runtime` 显示“正在重连云端”，`syncing_runtime` 显示“正在补齐云端输出”，`transferring_images` 显示“正在回传图片”。这些是不同后端证据，不能循环轮播。
- 准备分支、恢复会话、启动 CLI、初始化 Agent、应用权限、发送消息、复用已有进程分别显示；本地计时仅解释耗时，不能改变真实状态。
- 云端组件确需更新才显示对应端组件更新；不能把每次 MCP 握手都说成重新安装或重新配置。
- 进程准备没有用户输入或项目 grant，不显示成“模型正在回复”。2026-11-11 起，空会话会提前绑定正式原生上下文，读取其初始用量；已有真实会话的上下文不被空闲准备进程替换。

## 7. 分支、重发、工具和标题

编辑重发保留旧输入之前的原生边界，成功后使用已确认子上下文。后续轮可热复用，不在每轮再次 fork。较早多轮范围仍可走 SDK fallback，前端只展示阶段，不自行拼接历史。

第三方工具可拥有独立名称与 JSON schema，但所有调用仍经过原 Host `mcp_call` 授权、幂等和账本。工具卡渲染不能因 ext 别名就误认成云端无限权限工具；未知结果不当作失败后自动重做。

自动标题仅同步可靠原生标题；智能标题开关和额外生成任务已删除。新会话在没有原生标题时保持“新会话”，不再从首条消息截取。旧标题记录兼容保留，可被后续原生标题替换。手动改名、revision 更新、归档、删除和新轮次必须优先，异步标题不能覆盖用户操作。账号和标题数据不作为恢复/权限身份凭据。

## 8. 前端重构建议边界

可以拆分 `view-sessions.tsx`、抽取资源/交互状态和重排面板；保留现有 RPC/持久身份语义。建议先把会话容器、工具维护面板、问题卡、模型选择器和活动状态分别建立验收入口，再调整内部组织。

必须保留：原生分支、上下文/额度缓存、归档回收站、插话时间线位置、项目恢复、头像/互动胶囊、图片缩略图与悬浮/点击预览、主题和双语。它们不是本次 SDK 优化可以删掉的外围功能。

视觉遵守用户偏好：清晰对齐、间距、层级和反馈；不以蓝白、低对比或删掉必要内容为默认方案。技术细节仅在诊断需要时展示。

## 9. 验收入口和历史证据

| 检查 | 文件/记录 | 当前证据范围 |
| --- | --- | --- |
| 模型缓存/选择器 | `tests/model-catalog-cache.test.ts` 及 model/catalog 相关测试 | 缓存、并发、失败回退；实际文件见项目测试列表 |
| Native MCP 状态与未知结果 | `tests/native-mcp-ui.test.ts` | 打开读取、失败限定重连、同操作核对、刷新失败 |
| 完整 CSS 布局 | `tests/native-mcp-layout.test.ts` | 1280/768/541/540/360；多服务滚动、长账号、说明不压列表 |
| Form/URL 卡 | `tests/elicitation-ui.test.ts`、`elicitation-browser.test.ts` | 类型、显式提交、打开不代替提交、主题/宽度 |
| Host 丢回执和崩溃 | `tests/elicitation-recovery-browser.test.ts` | 同问题核对、不重复回答、重开已取消 |
| 原生中断、权限、问答 | `tests/claude-native-interrupt.test.ts`、`claude-elicitation.test.ts`、`conversation-native-interrupt.test.ts` | 后端契约，不能代替视觉 |
| 模型/热切换/MCP | `.scratch/claude-p1-20261109/REPAIR_REPORT.md`、`claude-hot-mcp-20261109/REPAIR_REPORT.md` | 真实 Linux CLI+合成 provider，含上下文和断线边界 |
| 中断/交互恢复 | `.scratch/claude-interrupt-20261110/REPAIR_REPORT.md`、`claude-elicitation-20261110/REPAIR_REPORT.md`、`claude-mcp-recovery-20261110/REPAIR_REPORT.md` | 各报告限定真实服务器范围 |
| SDK 预热/五项整合 | `.scratch/claude-sdk-prewarm-integration-20261110/REPAIR_REPORT.md`、`claude-five-optimizations-20261110/REPAIR_REPORT.md` | 实际路径、回归、发布和加载分开 |
| P1-2 原生桌面 | `.scratch/claude-desktop-acceptance-20261110/` | 已看到 A 提交、切 B、A 迟到完成、B 取消、重复忽略、原生窗口重开后保留、账号 A/B 切换 |

P1-2 最终相关重跑为 10/10；另有此前已通过且未受 CSS 改动影响的表单/Host 恢复测试。最后为日常窗口重开加载修复时用户按 Escape 停止操作，因此该轮仅确认前端构建和隔离桌面加载，**不宣称日常窗口已经加载**。原生运行核心没有因此改动。

## 10. 本轮后续更新区

用户已授权继续 P1-1、P2-1/2/3、P3-1/2。后续实际实施涉及前端的增量应追加到本节，注明实现/验证/加载的分别状态；不要追溯把未来改动写成上述两天已完成的历史。

### 2026-11-10：选中已有空会话时准备进程

- 新文件 `packages/workbench/src/lib-conversation-preparation.ts`，由 `view-sessions.tsx` 的 ConversationDetail 使用。
- 数据加载完且当前选择确为空 Claude 原生会话时，至多发送一次 `conversations.prepare({conversation_id, expected_revision})`。一次选择只提示一次，刷新/轮询/管理事件不重复触发；离开再选中可重新提示。
- 排除有历史、已有活动 session、fork/native_fork_pending、归档/删除、其它 provider、未启用原生控制的会话。
- 前端不创建 durable intent、不自动重试、不阻止输入。`requested` 仅表示 Owner 接受准备提示，不等于 CLI ready。真正发消息时独立校验全部身份和权限。
- 后端沿用每节点一个空会话、五分钟释放，无用户输入和项目 grant。2026-11-11 起原生 Query 可提前 claim；真实 `worker/claimed` 仍表示交给首轮输入，目录预留或初始用量读数不冒充首轮复用命中。
- 类型检查、StrictMode/真实 HTTP 组件测试与后端空会话测试通过。完整服务器、构建与日常加载状态以本轮总报告为准。

### 2026-11-10：统计与其它适配改动的前端边界

- 配置变更统一检查、工具目录轻量校验均在运行器/Host 层实现；不新增前端“绕过检查”或“强制复用”按钮。
- 标题统计在本机管理事件记录原生读取类别/耗时；不把提示内容、标题文本和账号资料复制到统计。无需新增用户操作。`scripts/claude-optimization-stats.ts` 只读输出汇总。
- P3-1 未启用未知原生 dialog；不要在重构时因为 SDK 有一个回调就显示无契约的通用确认框。
- [平台兼容档案](CLAUDE_NATIVE_COMPATIBILITY.md) 区分 Windows/Linux 已验证、macOS 工作流待运行和未启用的快路径。

### 本轮加载结果

2026-11-10 13:43:51 日常 Crossnode 已从唯一工作目录加载新版前端和 Host，原生窗口中“工具连接”横向布局正常。64 轮原会话、session 和事件摘要校验未变化，没有发送原会话输入。此前 P1-2 的日常加载未确认边界已在本轮补齐；历史测试的账号来源仍是隔离替身，不改写其证据等级。完整结果与剩余项见 [本轮总报告](../.scratch/claude-remaining-20261110/REPAIR_REPORT.md)。

### 2026-11-10 后续：原生模型选择对话框

已在两个实际 CLI 版本核实 `refusal_fallback_prompt`，详见 [对话框契约](CLAUDE_NATIVE_DIALOG_CONTRACT.md)。此节是后续新增，不能用前一轮“不声明任何 dialog”的描述覆盖当前实现。

- `packages/agent-host/src/native-user-dialog.ts` 将唯一已支持的 kind 转为原 grant 绑定的持久问题，`native_tool` 为 `claude_dialog:refusal_fallback_prompt`。没有新增工具授权或把选择改成聊天提示。
- 前端继续使用 `UserQuestionCard`，两个固定选项分别为“切换为目标模型并继续”和“结束本次回复，修改提示后再试”。不提供自定义选项；原来的“跳过”在该 kind 上显示为“取消”。默认不替用户选择，不自动提交。
- 选择切换由 CLI 自身继续当前请求，后续会话也沿用该模型，界面说明提示可从模型选择器切回。选择编辑不会自动重发原输入；结束后由用户走既有编辑/分支入口。
- `questions.answer` / `questions.cancel` 的持久请求和核对机制不变。原生撤销、权限撤销、传输异常不冒充用户选择。晚答不进入下一轮。
- CLI 的编辑结果虽然可能写 `success`，但有 `aborted_streaming` 和对应 cancelled lifecycle；实现须等待两者核对后显示本轮取消，不能先显示任务完成。
- `retractedMessageUuids` 关联的是 Claude 记录 UUID。待选择时不清空草稿，只有实际模型回退、已确认的编辑/取消退休或 CLI 撤销请求才撤回对应显示；其它进度保留。`assistant-output.ts` 保存私有 UUID 映射，缓存版本为 7，原始事件和历史不删改；迟到内容和 legacy fallback 不得让已撤回草稿复活。
- macOS 验收已由用户暂缓；该功能的本轮真实平台证据为 Windows/Linux，不能从共用前端或类型检查推断 Mac 已验证。

本轮最终验收：原生协议 22 项、真实服务器完整链 6 场景及各自的下一轮原上下文恢复通过；答复通过 Owner RPC 提交，未用真实用户会话制造或点选此卡片。卡片复用既有问答组件验收，专有取消文字已构建。本机 2026-11-10 14:21:14 CST 加载新版 Host，桌面原会话已正常显示，64 轮及 session/events 摘要未改变。发布/加载/真实点选的证据等级分别保留，详见 [对话框接入报告](../.scratch/claude-dialog-macos-20261110/REPAIR_REPORT.md)。

### 2026-11-10 后续：模型目录本地优先与后台检查

- 用户确定的规则是每次启动 Host 后自动后台检查一次，此后每 5 小时检查；前端不实现第二套定时器，也不等待检查完成才能加载。
- `useModelCatalog` 挂载时请求 `agent_profiles.models({cached_only:true})`，只读取 Host 的持久目录；菜单未打开也可获得该本地快照。完全没有对应身份的目录时，首次打开才请求普通读取。用户点击刷新才发送 `refresh:true`。
- `model_catalog.updated` 管理事件只在目录内容变化时产生，payload 为 node_id/provider。前端按范围读取新的本地快照，不再次触发云端采集。相同内容保留模型数组和选项身份，更新检查时间不会重建菜单或丢失焦点。
- `nodes.update` 的 `connection_changed:false` 表示只改名称，不失效；执行身份改变、移除节点按对应节点重新核对。Agent 的模型选择、思考强度、名称和头像不再清空所有目录。事件流重置只软失效并读取本地状态。
- 刷新慢或失败时旧模型和强度保持可选；刷新失败不改会话选择、不自动退回默认、不提交用户消息。新增 `cache.identity/content_version/last_checked_at/changed_at` 属于展示元数据，不是权限或认证凭据。
- Host 使用 `agent_model_catalogs` 保存脱敏能力信息，目录身份不按单一“Claude”名称共享。重构时保留本地读取与远端检查两条路径；不要重新把远端操作挂到菜单加载的前置条件。
- 初次云端读取器上传已压缩并保留完整性校验。真实服务器测试与最终日常加载状态见 [本次报告](../.scratch/model-catalog-background-20261110/REPAIR_REPORT.md)，不要把后台网络检查耗时和本地菜单读取耗时混成同一个指标。

最终加载确认：用户于 2026-11-10 正常重开后，最终 Host 在 15:29:50 CST 启动。重启后的 Codex、DSH、Claude 目录均已自动检查成功，Claude 为 14 个模型，检查于 15:30:08 CST 完成；原会话 64 轮及 session/events 摘要未变。该结论来自实际进程和本机持久记录，菜单交互验收仍沿用本轮独立浏览器测试，不增加未执行的真实桌面点选结论。

## 型号描述与扩展上下文选择（2026-11-10）

复用 lib-model-display.ts 展示原生具体型号、选择标识、description。菜单长说明可换行；手动输入共用 modelIdentifier。不要用 resolved_model 覆盖选择 value，尤其保留 [1m]。旧目录缺少说明应兼容。详见 [适配记录](CLAUDE_MODEL_METADATA_FIX_20261110.md)。

## CNS 节点就绪显示（2026-11-10）

`ui-cns-readiness.tsx` 由 `view-nodes.tsx` 使用，区分 SSH 已连接与 CNS 已就绪，并展示检查、更新、校验、连接及失败阶段。版本与目录详情折叠显示；非就绪时的控制服务信息标为上次连接，不能把历史事实写成当前可用。

`desired_version/installed_version` 为完整组件摘要，`running_version` 为控制服务摘要，不能直接比较两类摘要判断是否最新。就绪真实性由 Host 校验实际连接和服务实例，前端不要自行根据时间、SSH 状态或历史 ready 推断。CNS 就绪也不代表 Claude 账号已认证或模型可用。

独立浏览器组件测试已通过；用户重开后已验证新版 Host 加载，内部节点卡片的真实桌面读取因最小化窗口受阻，未宣称可见验收通过。完整实现及两台服务器的测量边界见 [CNS 准备报告](CNS_PREPARATION_20261110.md)。

## 工具结果显示（2026-11-10）

账号展示补充（2026-11-11）：`lib-claude-account-cache.ts` 保存前端账号展示快照，`ui-claude-account.tsx` 重挂载不再无条件发起读取；Host 持久缓存负责五小时后台更新。沿用 `view-shell.tsx` 管理事件的 `agent_account.updated` 通知，普通请求只读本地快照；手动刷新按钮保留。邮箱、套餐不变不触发徽章动画；身份变化和 401/403 清理对应旧读数。重构应保留 scope 隔离、迟到响应处理与无新增轮询的行为。见 [账号缓存记录](ACCOUNT_SNAPSHOT_CACHE_20261111.md)。

`lib-steps.ts` 应保留每次调用与 Host 回执的对应关系，不能用同一 operation 的任意成功读取覆盖后续权限拒绝；并发读身份不明时也不猜测。原生单条工具回执优先结构化内容，损坏 JSON 无确认回执时仍显示错误但不展示原始 JSON。截图原会话只读重算由 4 项失败还原为 2 项真实失败；详见 [工具结果修复记录](TOOL_RESULT_ERRORS_20261110.md)。

### 错误原因呈现（2026-11-11）

`lib-failure-presentation.ts` 提供纯展示分类，步骤的失败原因与原始 status/input/result/operation ID 分开保存；`ui-steps.tsx` 在收起行显示类别和具体原因，展开保留原回执。原生参数解析拒绝才明确标注“参数格式错误 · 未执行”；命令失败显示退出码和 stderr；权限拒绝与等待审批、取消分开；连接中断的 unknown/partial 继续显示结果未确认。`ui-kit.tsx` 的通用错误卡不再把连接错误一律称为后端拒绝。

原生 API 认证错误由 Host 绑定原输入 UUID 和原生会话后传递脱敏原因，旧的通用 `SESSION_FAILED` 记录可在读取时从保存的原生失败证据补足原因，不回写历史或触发请求。重构须保留该区分，不改变错误分类之外的权限、恢复、重试和执行流程。实现与验收见 [错误提示记录](ERROR_PRESENTATION_20261111.md)。

## 旧运行核对与关闭阶段（2026-11-10）

启动阶段新增 checking_previous_runtime/previous_runtime_checked；现代记录核对和关闭分开计时，远端只确认发布关闭后才显示关闭阶段。旧历史无新标记时使用中性核对/清理文案。不要凭旧 replacing_runtime 推断真的停止了进程；失败、审批及后续启动状态优先级保持。详见 [记录](RUNTIME_RETIREMENT_20261110.md)。

## 原生标题晚到同步（2026-11-10）

Host对尚无原生标题的完成轮次最多追加三次后台读取，不增加前端轮询或loading。读到后沿用conversation.updated事件刷新列表和标题；前端重构须保留该事件，不自行发起标题模型请求。见 [有限重读记录](NATIVE_TITLE_RETRY_20261110.md)。

## Fable与额外付费用量（2026-11-11）

前端旧缓存和incoming快照在Claude范围先归一额度身份，不凭百分比或reset时间去重。extra_usage用used主币支出+月上限展示，enabled:false显示未启用，未知上限不当作无限，币种未知只显示百分比。普通余额语义保留；未来重构应保留账号/源隔离、零读数和显式null上限覆盖。详见 [记录](CLAUDE_QUOTA_IDENTITY_20261111.md)。

## 首条消息前的初始上下文（2026-11-11）

- `DashboardSnapshot.context_phase` 新增可选的 `initializing/initial/unavailable`。`ui-dashboard.tsx` 分别显示“初始化中”“初始上下文”“待初始化”，初始数字保留“估算”标记；不会填入固定 0% 或猜测模型窗口。
- 后端在显式创建或选中空会话时绑定正式原生 Query，读取 summary 并缓存在当前准备资源内。前端只调用原 `dashboard.get`，不新增准备 RPC、定时器、聊天消息或模型请求。初始化不阻塞首次发送。
- `lib-dashboard-reading.ts` 遇到初始绑定失效的不可用快照，立即丢弃旧初始数值；独立的账号额度仍按原范围合并。配置、节点身份、实例租约变化及首轮输入开始后的迟到样本不能复活旧读数。
- 同节点只保留一个未交给真实回合的空会话；2026-11-11 内存策略按节点余量调整保留时间，自动到期遇到初始化或后台工作仍忙时延后。首轮沿用同一 Query、原生 ID 及现有授权流程。
- 独立浏览器已验证初始化、数值呈现、配置失效及无写请求。美9区完整 CNS 验收没有真实用户输入或项目授权；数值与部署加载状态见 [记录](CLAUDE_INITIAL_CONTEXT_20261111.md)。

## 等待服务器内存（2026-11-11）

`lib-agent-activity.ts` 识别既有 session.preparation 通道中的 `waiting_server_memory`，显示“等待服务器释放内存”。此时输入尚未交给云端模型，用户可按原停止入口取消。不得把它显示成模型回复中，也不得从该状态自动重发消息。准备和执行权限仍由 Host/CNS 判断，前端不自行启动进程或根据百分比猜测可执行数量。初始上下文随对应进程失效，已有对话历史和额度保持原范围规则。完整实现与验证边界见 [内存管理记录](CNS_MEMORY_MANAGEMENT_20261111.md)。
