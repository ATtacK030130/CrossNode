# 会话与执行分离（2026-10-26）

## 使用行为

- 工作台以会话为主入口；主导航不再单独展示任务页，旧任务页链接回到会话列表。底层任务、执行和审计记录继续保留。
- 新建会话可以选择一个 Agent 或一个已经配置的编队，不填写任务内容，不签发项目授权、不调用模型。
- 创建后显示“新会话”和空消息列表。用户首次发送时才由后端签发该轮专属授权并启动 Agent。
- 编队会话使用 `team_conversations.create` 保存成员快照，创建时 `task_id`、`run_id` 均为空，首次发送消息才建立对应的执行上下文。
- 同一 conversation 保存多轮用户消息与助手正文；每轮沿用现有 sessions 执行记录、审批、调度、事件与证据能力。旧 sessions API、旧链接及团队调度保持兼容，旧执行不批量迁移为聊天。
- 默认项目范围仅可读，修改/命令/浏览器/附件/扩展可在发送设置中显式调整；设置用于后续发送，不改变正在执行的轮。
- 应用重启或运行时断线导致的回合中断，不等同于原生上下文丢失。`context_recovery` 标识可尝试原上下文恢复；用户下一条显式消息先核对旧运行进程、工具操作与投递状态，再沿用原 native ID 续聊，不重发旧提示。无法确认停止或仍有不确定操作时保留历史并提示核对，不伪装为成功。真正缺少原生上下文或配置不兼容仍需处理对应原因。
- 窗口关闭会停止所属执行，历史仍保存在本机状态库。备份包含聊天与消息，不包含原生运行目录；恢复后须显式建立新的原生上下文。

## Owner API

| 方法 | 参数要点 | 返回 |
| --- | --- | --- |
| conversations.create | id, project_id, agent_profile_id, expected_profile_revision, runtime_options?, settings? | Conversation |
| conversations.list | project_id?, limit?, before? | Conversation[] |
| conversations.list_deleted | project_id?, limit?, before? | Conversation[]，按删除时间降序的回收站记录 |
| conversations.get | conversation_id | Conversation |
| conversations.update | conversation_id, expected_revision, title?, runtime_options?, settings?, expected_profile_revision? | Conversation |
| conversations.delete | conversation_id, expected_revision | Conversation，`deleted: true`、`deleted_at` 为删除时间 |
| conversations.restore | conversation_id, expected_revision | Conversation，`deleted: false`；仅恢复会话可见性 |
| conversations.messages | conversation_id, limit?, before? | ConversationTurn[]，最新窗口按持久化序号正序 |
| conversations.send | conversation_id, id（本轮执行编号）, expected_revision, text, idempotency_key, runtime_options?, settings?, attachments?, new_context? | { conversation, turn } |
| conversations.cancel | conversation_id | Conversation |

### 会话删除

普通会话通过 `conversations.delete` 删除，编队会话通过 `team_conversations.delete` 删除，均无须先创建任务或先归档。删除会将会话从正常列表及后续分页中移入回收站，保留消息、执行记录、授权/操作回执及审计数据；已删除会话不再发送消息或自动审批续聊。编队会话的“归档/恢复”仍是独立能力。

删除按修订号检查冲突；相同请求重放返回原回执，旧的创建或发送收据也不会重新激活会话。`conversations.get/messages` 仍可按原编号读取已删除记录，`conversations.list` 始终过滤 `deleted_at`；旧分页游标依然可以使用。

执行中、准备中、资源尚未清理、当前结果未知，以及本会话尚有待审批或未对账操作时返回 `CONVERSATION_BUSY`，不会隐式取消工作。普通会话删除成功后回收其空闲常驻 CLI；删除无需等待或移除无关会话、其他任务和历史审计记录。小队如果仍处于可调度的运行状态，须先停止后再删除。

### 回收站（2026-10-28）

`system.capabilities.features.conversation_recycle_bin` 为 `true` 时，以下 Owner 接口可用；不向 Agent MCP 提供相同工具。

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| conversations.list_deleted | `project_id?`, `limit?`（默认 100，最大 200）, `before?` | 完整 `Conversation[]` |
| conversations.restore | `conversation_id`, `expected_revision` | 完整 `Conversation` |
| team_conversations.list_deleted | `project_id`, `limit?`（默认 100，最大 100）, `before?` | 完整小队会话数组，包含 `run`、`archived`、`deleted_at` |
| team_conversations.restore | `conversation_id`, `expected_revision` | 完整小队会话 |

- 回收站列表只查询已删除记录，按 `deleted_at DESC, id DESC` 排序，使用上一页最后一个会话 ID 作为 `before`。它与正常会话列表的创建时间游标不能混用。
- 指定项目时，游标必须属于同一项目，否则返回 `SCOPE_DENIED`；游标记录不存在返回 `NOT_FOUND`；游标已被恢复返回 `INVALID_CURSOR`，客户端应丢弃本地回收站分页并从第一页重新读取。普通会话不传 `project_id` 时保持全项目查询约定。
- 恢复必须使用删除记录当前的精确 `revision`，仅清除 `deleted_at`、增加修订号并更新 `updated_at`。紧接成功恢复后，以同一个 `expected_revision` 重复请求允许返回当前记录且不再增加修订号；之后发生其他修改，旧修订号恢复请求返回 `VERSION_CONFLICT`。对已经处于正常状态、且传入其当前修订号的恢复请求同样为无副作用返回。
- 恢复保留原编号、标题、消息、成员快照、模型和权限设置、运行关联及归档状态，不创建新会话、启动 Agent、签发授权或恢复任务执行。若小队删除前已归档，回收站恢复后仍在归档列表，需另行调用 `team_conversations.archive {archived:false}` 才可续聊。
- 普通会话恢复会同时保存当前轮次的自动续聊边界，协调器重启后也不会根据恢复前的历史审批结果自动启动新轮。用户之后主动发送的新轮不受该边界限制；历史审批和回执保持原样。
- 编队会话删除或归档期间，不会自动接续历史审批作业。回收站恢复还会持久记录关联团队已有的作业编号，防止恢复后或重启后旧审批触发执行；用户明确发送产生的新作业照常处理。未绑定会话的团队保持原有审批续作行为。
- 恢复写入使用 Owner 请求日志幂等回执。客户端遇到结果未知时只能按原请求编号核对，不能自动更换修订号并重试。数据库中已有的历史删除标记无需转换即可进入回收站。

参数完整契约在 `packages/coordinator/src/conversation-contracts.ts`，SDK 类型在 `packages/client/src/types.ts`。本功能仅供 Owner API；不向 Agent MCP 暴露自我授权或代替用户发送的入口。

`Conversation` 包含标题来源、版本、Agent 引用、后续轮配置、轮数、活跃/最后执行编号。每条 turn 包含用户文本、助手正文、执行状态、执行引用及明确失败原因；正文是受限投影，原始事件仍在执行日志中。

### 过程与答复分离（2026-10-28）

`ConversationTurn.assistant_output` 和 `TeamChatItem.assistant_output` 提供相同的可选结构化展示字段，当前适配 DSH、Codex 和 Claude。旧字段 `assistant_text` / `text` 保留兼容；支持新字段的界面应优先展示结构化字段，不能同时重复渲染旧正文。

- `version: 1`、`messages[]`、`final_message_id`、`status`、`truncated`。
- 每条消息有稳定 `id`、`text`、`channel: progress | answer | unclassified`、`status: streaming | complete | partial`、分类依据 `basis: protocol | sequence | legacy` 和可选 `step`。
- `final_message_id` 只有在可靠的原生终止证据齐备时才填写；它不代表工具验证通过、任务验收或业务成功。进程退出、单个工具结束和助手消息落盘均不单独证明存在最终答复。
- DSH 按 step/attempt/revision 对齐流式正文和完整快照，带工具调用的正文归入过程；Codex 使用原生消息阶段及 item 边界；Claude 使用文本块、工具边界及成功 result。reasoning、工具参数、诊断和子代理正文不进入此展示字段。
- 界面将过程默认折叠，运行中显示最新进度；答复逐步显示。未归类内容、中断正文、审批及错误提示保留可见。缺少新字段时继续展示旧正文。
- `assistant_output_views` 是可重建缓存，不修改原始事件或旧正文；每次最多回放 4096 个事件，尚有事件时返回 `rebuilding: true` 并保留旧正文。客户端只在页面可见时继续刷新，已加载旧页需要按原游标定向重读。事件缺失或损坏时保留 `unclassified/legacy` 原文，不能猜测删除。

公开类型见 `packages/contracts/src/assistant-output.ts`。输出回放不调用模型、不执行工具、不重放任务。

`settings.authorization` 复用项目授权字段；每轮生成新的授权，不能复用上一轮 grant。`expected_extensions_hash` 只绑定本轮预览，不持久化给下一轮。前端每次发送前重新预览扩展并提交该轮摘要；服务端冻结时再校验。

## 标题

优先级为用户手动标题 > 明确的原生标题事件 > 首条消息的简短标题 > “新会话”。

- Codex：读取已确证的 `thread/name/updated` 的 `threadName`；恢复/创建返回的原生 name 同步到相同事件。
- DSH：读取 `session/title`，保留来源 `user/provider/fallback`。默认受控配置的 fallback 是确定性备用标题，不能称为模型概括。
- Claude：当前无已确证标题通知适配，使用首条消息标题。不扫描个人对话文件，不额外调用模型起名。
- 只接受当前原生 ID 与最新执行轮的标题；旧轮晚到事件不能覆盖。控制字符/终端转义会清理。用户手动改名后自动事件不覆盖；API title:null 可恢复自动来源。

## 幂等、并发和恢复

- create 同 ID 同意图返回已有会话；send 同编号/键同内容返回原轮，冲突拒绝。
- 同一聊天只允许一轮准备/执行，签 grant 的异步阶段也有占用标记；取消接口在响应通道执行。
- 校验、签授权、执行接纳分开记录。未被 sessions 接受时，失败或取消撤销并清理本轮授权；已接受时保留执行事实，不因响应丢失重复启动。
- 重启将尚无最终结果的准备/执行保持 unknown，不自动重新提交。下一条显式消息可在完成中断核验后将旧轮记为 failed/interrupted，再恢复原生上下文；原未知结果保存在恢复审计内。失败的新上下文尝试不能清掉未核实的 unknown 屏障。
- 尚未启动的失败轮可沿明确 resume_from 链继续最后已知原生上下文；不得无声切换到新上下文。
- 备份恢复清除 runtime_directory 引用，避免恢复副本回到原状态目录运行。
- 发送前的明确拒绝标记 outcome:rejected；已记录但结果未确认的意图保持可按原编号核对。

## 验证边界

自动化采用本机合成 CLI、真实 Windows 执行器、临时项目与状态库，覆盖空创建零副作用、多轮续接、正文投影/去重、标题优先级、幂等、授权清理、取消、unknown 恢复、推理参数变更与备份恢复。浏览器联调使用独立验收服务和本地模拟 Agent；不代表用户真实模型、账号或远端推理已验证。

## 小队连续会话（2026-10-27）

小队主界面沿用普通会话：用户持续与主管对话，顶部小队条显示成员状态和通信，工作记录按需展开。主聊天与会话列表不再用任务取消、任务失败或强制验收步骤封闭会话。历史执行事实仍保留，不把界面简化当作执行成功。

- `teams.stop {team_id, expected_revision}` 只停止当前回复批次。撤销本批次及历史未决工具授权，取消排队工作，并等待 CLI、命令与已脱离源 CLI 的托管 MCP 清理完成；对话历史不删除。
- 下一条显式用户消息通过 `teams.send` 或 `team_conversations.send` 开启新一轮。停止、普通暂停、关机暂停、旧取消及已知主管失败均可续聊；仅发送新主管回合，不重放旧作业。定时器和旧审批结果不能代替这条用户消息恢复主动暂停。
- 清理期间发送返回 `BUSY`。未确认的作业或工具副作用仍需核对，不能通过继续聊天重复执行。
- 需要批准时，在消息内查看实际改动并选择允许或不允许；完全访问遵守对应权限策略。界面不再要求用户进入独立验收台才能继续。
- `teams.chat` 的助手条目可包含 `notice {kind, code, message}`，区分停止、连接中断、权限、超时与结果未确认。提示只采用固定安全文案，不复制原始 stderr 或账号内容；部分已输出正文继续保留。



## 后台续聊的界面刷新（2026-11-03）

后台命令等待期间没有活动模型回合，详情页不能只依赖该轮的 SSE。详情现在接收现有项目/管理通知刷新会话摘要；摘要出现新执行编号、轮数或更新时间后重读正文。等待/准备后台续聊时保留每两秒一次的可见页面轮询，返回窗口时补读，覆盖通知丢失及后台回合在两次读取之间完成的情况。历史正文和每个后台回合独立保留，不用旧回复覆盖后续进度。

## 插话展示位置（2026-11-02）

普通会话的即时插话在提交入库时记录 `display_anchor`：所属执行、结构化消息 ID、UTF-16 偏移和事件序号。它表示用户提交时的展示位置，不表示模型已读。投递回执、已接受状态和原生消费事件各自保留；重复请求不重新计算展示位置。

前端优先使用该固定展示锚，后续生成不能把已提交的用户消息继续推向底部。长表格在提交时最后完整行后插入；后半段仅展示补充表头，原正文和完整复制内容不变。旧记录没有展示锚时，以原生实际消费事件恢复位置；DSH 使用 `user/message`，不把 `agent/inbox/spliced` 入队当作消费。输出缓存版本升级后从已有事件重建，不修改原始会话事件。
