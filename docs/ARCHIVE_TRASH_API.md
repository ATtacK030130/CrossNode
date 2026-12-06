# 归档与回收站接口

以下接口均为现有同源 Owner RPC；不会启动模型。前端页面尚未改动。

## 普通 Agent 归档

`Conversation` 新增 `archived: boolean`、`archived_at: string | null`。旧数据通过增量迁移得到空归档时间。

| RPC | 请求 | 返回 |
| --- | --- | --- |
| `conversations.archive` | `{ conversation_id, expected_revision, archived }` | 完整 `Conversation` |
| `conversations.list` | 原参数加 `include_archived?: boolean`，默认 `false` | `Conversation[]` |
| `conversations.list_archived` | `{ project_id?: string, limit?: number, before?: string }` | `Conversation[]` |
| `team_conversations.list_archived` | `{ project_id?: string, limit?: number, before?: string }` | 编队会话对象数组 |

- 主列表始终排除已删除项；`include_archived: true` 同时包含归档和未归档项，原 `before` 分页保持不变。
- 两个独立归档列表只含未删除的归档项，按 `archived_at DESC, id DESC` 排序。`before` 传上一页最后一条会话的 `id`，服务端读取其归档时间组成时间/id键集游标；该会话不存在、取消归档或已删除时返回 `INVALID_CURSOR`。指定其他项目的游标返回 `SCOPE_DENIED`。
- 普通归档接口要求当前 revision；不匹配返回 `VERSION_CONFLICT`。状态已一致时返回当前对象，不增加 revision。实际变更记录当前归档时间或清空时间，并增加一次 revision。
- 已删除项返回 `CONVERSATION_DELETED`；实际回复、准备、清理、所属后台操作运行中返回 `CONVERSATION_BUSY`。历史待审批或待核对记录本身不阻止归档。
- 归档后，新发送、插话、恢复插话、编辑重发、上下文维护、原生会话续接、批准执行和重新验证审批均受后端保护，返回 `CONVERSATION_ARCHIVED`。已完成且同 ID/同参数的历史请求仍可按原幂等约定返回回执，不会重新执行。
- 取消、拒绝审批、读取历史及人工核对仍可用。归档暂停目标、排队输入和自动续作；取消归档不会自行恢复旧任务。智能标题和原生标题不会回写归档会话。

## 统一列表（推荐前端使用）

`trash.list({ project_id, tab: 'archived' | 'deleted', limit?: number, before?: string })`

返回：

```ts
{
  items: Array<{
    kind: 'agent' | 'team';
    id: string;
    project_id: string;
    title: string;
    agent_name: string;
    status: string;
    archived_at: string | null;
    deleted_at: string | null;
    revision: number;
  }>;
  next_cursor: string | null;
}
```

`limit` 默认 100、上限 100。将返回的 `next_cursor` 原样传入下一次 `before`，无需在前端合并两个分页源。排序为所选时间倒序、kind 倒序、id 倒序；游标绑定项目、tab、kind、id和时间。锚点离开列表或时间变化后返回 `INVALID_CURSOR`，前端应重新读取第一页。

归档 tab 排除已删除项；回收站 tab 包含所有已删除项，包括删除前已归档的会话。`status` 是持久化的执行状态摘要，不是可操作权限；该接口不展开消息或授予执行能力。

## 数量与批量清空

`trash.count({ project_id })` 返回 `{ archived: number, deleted: number }`，与两个 tab 的筛选一致。

`trash.clear({ project_id })` 返回：

```ts
{
  deleted: number;
  remaining: number;
  skipped: Array<{
    kind: 'agent' | 'team';
    conversation_id: string;
    reason: string; // 稳定错误 code，例如 CONVERSATION_BUSY
  }>;
}
```

服务端分页遍历整个项目回收站，每条读取当前 revision 并调用现有 `purge()`。一条失败后继续处理其他记录，最后重新计算真实 `remaining`。清空只处理已删除项，正常归档项不受影响；清理范围沿用各类会话的原 purge 逻辑。前端只在 `remaining === 0` 时显示“已清空”，否则显示删除数量和剩余/跳过项。

此 RPC 使用现有持久请求审计机制；重试同一个 `request_id` 返回同一份已完成结果，不再次清理后来新增的回收站记录。要再次清理剩余项应发送新的请求 ID。

## 恢复与预览

- `conversations.restore` / `team_conversations.restore` 只清空 `deleted_at`，保留 `archived_at`。根据返回的 `archived` 决定显示“已恢复到归档”还是“已恢复”。
- `conversations.archive({ archived: false })` / `team_conversations.archive` 不会恢复已删除项。
- 普通会话 `conversations.get`、`conversations.messages` 对已删除项保持只读可用，消息包含原附件引用和时间信息。
- 编队 `team_conversations.get` 对已删除项可读；其会话消息与关联 run/team 的 `teams.chat` 历史保持可读。无需增加另一套 `trash.preview`。
- `projects.remove` 仍保留项目及其归档/回收站历史，重新打开同一目录后恢复。它不等同于清空回收站。

## 通知与待处理计数

- 普通归档状态变化发 `conversation.archived` / `conversation.unarchived` 管理事件；项目打开时也写入对应项目事件流。幂等无变更不重复发状态事件。
- 编队沿用 `team_conversation.updated`、`team_conversation.archived`；取消归档沿用已有 `team_conversation.restored` 通知名，恢复删除项也有该通知。前端用返回对象的归档/删除字段区分状态，不根据通知名改写状态。现在也转发到已打开项目的事件流。
- 批量清空记录 `trash.clear` 管理事件，包含请求 ID、项目 ID及返回汇总；已打开项目同时发 `trash.cleared`。项目未打开时不为发送通知启动 Host。
- `pending.summary` 排除归档会话关联的待审批计数；真实 `unknown` / `partial` 且尚未核对的操作继续计入 reconciliation，不因归档隐藏。

能力标记：`conversation_archive`、`conversation_archived_pages`、`unified_conversation_trash`、`conversation_trash_clear`。
