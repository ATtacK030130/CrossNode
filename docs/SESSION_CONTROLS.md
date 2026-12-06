# 会话控制

适用于 Codex、Claude Code 与 DeepSeek Harness 的独立会话。工作方式与文件权限分开保存；目标调度复用普通会话执行，不创建另一套授权。

## 规划模式

在 `conversations.create/update/send` 的 `settings.work_mode` 中选择 `default` 或 `plan`。缺省为普通执行方式。

- Codex 使用 app-server 的 `collaborationMode`，保留所选模型、推理强度及 Crossnode 开发者指令。
- Claude Code 使用原生 `set_permission_mode` 的 `plan/default`。
- DSH 在受控 SDK 中设置独立规划指令，不将指令混进用户消息，不安装允许模型自行退出规划的工具。
- 规划轮次签发只读授权，运行时工具入口再次按只读白名单检查；不能改文件、执行命令、调用有副作用的 MCP 或调度其他成员写入。
- 用户原有授权设置保留。切回普通执行后，下一轮使用原设置。切换不会追溯改变正在执行的轮次。

## 压缩上下文

`conversations.compact({conversation_id,id,expected_revision,idempotency_key})`

返回 `{conversation,turn}`；`turn.kind === 'compact'`。使用原生上下文进行维护，不清空会话或重新拼接聊天记录；可按该轮执行编号查询进度，取消沿用 `conversations.cancel`。只有已存在原生上下文且无进行中任务、未确认结果或未处理审批时才允许提交。相同编号及幂等键重放返回同一条记录。

- Codex：`thread/compact/start` 的确认仅代表已安排，收到对应轮次的压缩记录及完成通知才算成功。
- Claude Code：发现内置 `compact` 后调用原生命令，必须同时收到本轮手动压缩边界与成功结果。
- DSH：受控 SDK 扩展调用原生 `compactNow`，等待维护事务和持久化完成；不启用额外的自动压缩。
- 压缩期间禁止所有项目工具。缺少原生能力会明确失败，不改用普通模型提示词假装压缩。缺少完成证据时显示结果未确认。
- 原始对话、执行日志与审核证据仍保存；压缩后的原生上下文用于后续轮次。

## 目标与持续执行

接口：

| 方法 | 参数要点 | 返回 |
|---|---|---|
| `conversations.goal.get` | `conversation_id` | 当前目标或 `null` |
| `conversations.goal.set` | `conversation_id,id,expected_revision,objective,max_rounds` | 目标记录；版本是会话版本 |
| `conversations.goal.update` | `conversation_id,goal_id,expected_revision,action,interrupt` | 目标记录；版本是目标版本 |

`action` 为 `pause/resume/stop`；暂停和停止默认中断当前目标轮次，`interrupt:false` 可让本轮结束后停止续接。`max_rounds:null` 不限制轮数，没有额外固定执行时限，仍遵守用户现有会话时限及权限。目标状态为 `active/paused/blocked/completed/stopped`。

每轮单独登记执行意图、签发授权、经同一调度器启动。不开启 Codex 或 DSH 的独立原生目标循环。模型只能报告继续、完成或受阻；完成时 `completion_source:'agent_report'`，不代表用户验收或独立核验。

自动继续在以下情况停下：用户消息或插话、设置或分支变化、失败或未知结果、缺少完整进度报告、连续无进展、达到可选轮数上限。等待审批时不发另一轮，审批续接通过已记录的归属链处理。

关闭工作台会暂停目标并取消其运行中的执行；重启只恢复记录，不重放旧请求、不自动调用模型。用户可以显式继续。准备阶段的暂停/停止也持久保存，避免异步准备结束后晚启动。

目标轮次额外返回 `turn.goal`（目标编号、目标内容、轮数、报告标签），前端用它显示简短的目标消息并隐藏专用报告格式；原始指令和报告保留在后端执行记录中。该标签仅用于关联展示，不提供授权。

## 验证边界

合成 CLI 验证原生协议确认、幂等、上下文续接、模式复位与真实授权范围；目标调度使用持久化数据库和模拟执行验证生命周期、审批和竞态。DSH 安装版另外验证不发送模型消息的启动握手。以上不代替使用真实账户调用三个模型的验收。
