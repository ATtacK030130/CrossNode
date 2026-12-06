# 编队插话与主管知情

更新：2026-11-02

## 用户入口

`teams.interject` 输入：

```json
{
  "team_id": "team-id",
  "expected_revision": 12,
  "idempotency_key": "one-intent-id",
  "interjection": {
    "id": "interjection-id",
    "member_id": "worker-id",
    "job_id": "current-job-id",
    "mode": "append",
    "text": "请先说明这次修改的影响。"
  }
}
```

- `mode`：`append`（默认，补充）或 `interrupt`（打断）。`job_id` 在补充时可省略；打断必须指定该成员尚未结束的任务单。
- 可以向 running / paused / needs_attention / changes_requested 团队发送；paused 不会因插话自动继续，unknown 也不会自动重试。
- append 先持久登记，再尝试向目标成员正在执行的原生回合投递。原生通道不支持或明确拒绝时，登记后续回复回合；原生结果 unknown 时保留未知收据，不另起回复回合重复投递。
- interrupt 在登记取消后安排回复回合。用户插话回复不消耗自动任务预算，预算耗尽也不能阻止用户打断；回复仍受节点状态、当前成员授权和同成员串行规则约束。
- 打断在同一事务记录原任务取消请求，然后立即唤醒单任务取消流程。`stop_status=requested` 只表示已发出停止请求；执行节点确认结束后才显示 stopped，无法确认时显示 unknown。
- 回复回合使用成员当前已授权的 read/execute/write 范围，处理用户补充，不自动重跑被打断或结果未知的写入、命令。
- 如果被用户打断的是当前主管，原协调回合确认取消、回复工作完成后，可生成新的主管协调回合处理结果，权限取当前成员授权。仅精确关联的用户 interrupt 可以走此路径；普通取消、失败和未知结果仍需人工处理。回复回合本身是 work，不具有主管委派权限。
- 结果不确定时重放原完整请求、原 expected_revision 与原幂等键；不要换新键再次执行。收据保留首次结果，最新进展从 `teams.interjections` 读取。

## 记录与事实

`teams.interjections`：`{team_id, member_id?, job_id?, include_resolved?:true, limit?:100, before_id?}`，最多 200 条，取最新窗口并按创建顺序返回。job_id 同时匹配原任务和回复任务。

记录包含 `id/team_id/member_id/job_id|null/mode/text/delivery_job_id|null`、`status` 和以下字段：

| 字段 | 含义 |
| --- | --- |
| `status=pending` | 已保存，尚无确定投递结果 |
| `status=confirmed/rejected/unknown/cancelled` | 投递或成员处理状态；confirmed 不表示工作完成 |
| `delivery.status` | pending / accepted / rejected / unknown；以真实原生回执或回复回合启动记录为依据 |
| `delivery.delivery` | current_turn / native_queue / next_turn，区分当前回合、原生队列和后续回复 |
| `delivery.reason` | 投递状态的原因码；unknown 不可解释为未发送 |
| `confirmed_at` / `confirmation_note` | 投递确认或成员显式确认的时间；说明由成员提供时保存 |
| `reported_at` / `report_id` | 队员已提交处理报告，仍是模型自述 |
| `supervisor_notified_at` | 已向主管邮箱写入系统通知，不能显示成主管已读 |
| `notification_seen_at` | 主管通过工具显式确认看到了通知 |
| `supervisor_acknowledged_at` | 主管显式确认看到了队员处理报告 |
| `acknowledged_by_member_id` | 执行最后一次确认的主管身份 |
| `stop_status` | not_requested / requested / stopped / unknown |

`include_resolved:false` 返回仍待投递确认的 pending/unknown 记录。原生 accepted 只说明已受理输入，不代表模型已完成处理；是否完成应看实际回复、任务和执行证据。

主管更换后，历史记录保留原任期及通知对象；当前主管可读取和处理仍未关闭的事项。后续同一成员的活动回合可以确认和报告旧插话，不会永远锁死在已被取消的会话中。

## Agent 工具

- `team_interjections({include_resolved?:false, limit?:10, before_id?, interjection_id?})`：队员只读自己的插话；当前主管协调回合读取全队插话。默认每条只带 2000 字符摘要和 text_truncated，按 interjection_id 单独读取全文；next_before_id 非空时可读取更早记录。Owner 接口仍返回完整正文。
- `team_interjection_confirm({interjection_id,status,note?,idempotency_key})`：只有目标成员可确认；不可替其他成员确认。
- `team_report` 可带 `interjection_id?`：提交本人成员报告并与 report_id 持久关联，不要求先额外调用 confirm。
- `team_interjection_acknowledge({interjection_id,phase:'notification'|'report',idempotency_key})`：仅当前主管协调回合。报告尚不存在时不能确认报告。
- confirm、报告关联、主管 notification/report ACK 可用于记录处理过程，但不是普通 append 的强制串行门槛。仍有 pending/unknown 投递、活动任务或未决操作时，`team_request_review` 继续拒绝提前交付。

运行中的原生通道按实际能力接收输入；能力和投递结果均与具体 Session 绑定。队员也可在工具边界读取插话。UI 必须区分已保存、后续回复排队、原生已受理、未知结果、处理报告和主管知情，不能把 mailbox 写入或系统通知写入显示成模型已读。

## 消息和历史

`teams.messages` 新增 `member_id?`、`before?`、`latest?:false`。成员筛选包括发送给该成员、由该成员发出和全队广播。`before` 为排他序号；加载更早记录使用 `latest:true,before:当前最早序号`。所有响应保持正序。

`TeamMessage.source` 新增 `system`，用于取消/插话通知；显示为系统，不能冒充成员发言。`teams.send` 会在同一事务持久保存用户发给主管的消息与主管回合，其访问级别取主管成员当前授权；仍沿用既有幂等收据，不需前端另行双写。

`teams.post_message` / `team_message` 保存 mailbox 后，也会尝试向运行中的收件成员原生投递，返回每个收件人的 `delivery_receipts`。收件人空闲或不支持时明确返回 `next_turn` / `mailbox_saved`，不会为普通成员消息自动启动模型；需要新工作时由主管派单。unknown 回执不会自动重发。注入 prompt 的消息摘要标明消息 ID、sequence、截断状态及全文读取方式。

## 回归覆盖（历史说明）

新增 `tests/team-interjections.test.ts` 验证事务、幂等、范围隔离、后续回合汇报、取消未知恢复和消息分页。`tests/fixtures/interjection-agent.mjs` 是本地合成 CLI，通过真实 MCP/Host 协议验证补充与打断的完整链路，不调用模型或云服务。对应测试在 `tests/team-api.test.ts`。
