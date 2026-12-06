# 小队会话布局与管理

本轮调整实际桌面前端工作区 `redesign-043065ff-a74a-44e4-92bb-7d4db487de66/project`；后端实现位于原项目。

## 页面

- 小队与单 Agent 列表采用一致宽度，避免切换时布局跳变。
- 小队聊天统一使用面板边框与背景，压缩标题和成员区。成员栏约 61px，消息区独立滚动，输入框保持可见。
- 输入提示和圆形发送按钮与单 Agent 页面一致；Enter 发送和 Shift+Enter 换行行为沿用原实现。
- 标题栏增加“会话”菜单，可归档、恢复或删除小队会话。列表提供“显示已归档小队”。
- 记录、审批、成员详情、工作记录和其他原有小队操作继续可访问。

## 接口

| RPC | 参数 | 行为 |
| --- | --- | --- |
| `team_conversations.from_run` | `run_id` | 幂等登记现有小队执行的会话外壳，不启动模型 |
| `team_conversations.archive` | `conversation_id`, `expected_revision`, `archived` | 归档或恢复，返回会话 |
| `team_conversations.delete` | `conversation_id`, `expected_revision` | 删除会话入口，返回 `deleted: true` 的墓碑记录 |
| `team_conversations.list` | 原分页参数及 `include_archived` | 默认隐藏归档，始终隐藏删除记录 |

`get` 返回 `archived_at`、`deleted_at`、`archived`、`deleted`。

`squads.runs.get/list` 另外返回 `conversation_id`、`conversation_archived`、`conversation_deleted`。聊天列表排除具有 `conversation_id` 的旧执行，即使外壳已经归档、删除或不在当前分页，也不会以旧执行的形式再次出现。

## 删除含义与约束

删除会从会话列表移除且不提供恢复入口；底层任务、团队、消息和执行审计保留。此操作不删除项目文件、成员档案或长期编队。

归档或删除不隐式停止执行。未确认发送、排队、运行、结果未知、正在回收执行资源时返回 `CONVERSATION_BUSY`。未开始的旧草稿可以直接归档。归档或删除后的会话禁止继续发送，归档可以先恢复。

## 验证

真实 Edge 使用隔离 Host、真实 RPC 与合成回复验证：桌面及 390px 无横向溢出、长回复独立滚动、输入框可见；运行时归档被拒绝；停止隔离小队后归档、列表恢复、删除均成功，旧执行不回流。没有调用外部模型或改动用户会话。

证据：`.scratch/squad-chat-layout/report.json`、`desktop.png`、`medium.png`、`narrow.png`。对应脚本保存在同目录 `verify.mjs`。后端回归见 `tests/team-conversation-lifecycle.test.ts` 和会话恢复测试。
