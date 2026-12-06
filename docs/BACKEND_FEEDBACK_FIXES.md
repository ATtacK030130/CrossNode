# Claude 后端反馈修复与接入契约

更新：2026-10-25。仅后端、SDK、契约及测试；未修改前端源码或重新整合前端。管理方法为 146 个，Agent 工具仍为 35 个。

## 1. 独立核验记录

Owner API：

| 方法 | 参数与行为 |
| --- | --- |
| `verifications.run` | `{id,project_id,team_id,job_id?,expected_team_revision,profile_id,paths}`；持久登记意图、捕获指定文件哈希和项目身份，再以 Owner 身份执行已登记命令 |
| `verifications.get` | `{project_id,id}`；查询真实操作状态与当前适用性 |
| `verifications.list` | `{project_id,team_id?,job_id?,limit?:100}`；limit≤200，最新在前 |

示例：

```ts
const check = await client.call('verifications.run', {
  id: crypto.randomUUID(), project_id, team_id, job_id,
  expected_team_revision: team.revision,
  profile_id: 'check', paths: ['src/example.ts', 'package.json'],
}, {requestId: crypto.randomUUID()});
// 保存原 requestId/id；状态未确认时查询 get，不换编号重跑。
```

- 只有 Owner 管理面能创建；不新增可让 Agent 自证通过的工具。
- Team、Job、Project 必须匹配。paths 必须是项目内可读文件，1–100 项。命令来自项目已登记 profile；没有任意 Shell 字符串。
- 有活动项目写入 Agent/团队 writer、命令或未知操作时拒绝启动。外部编辑器及原生命令仍没有 OS 文件系统沙箱。
- `source:'owner_command'`、`operation_id`、`execution_node_id`、`status`、`exit_code` 来自 Owner 命令记录，不接受前端提交成功状态。
- `command_passed` 仅指该命令确定成功且退出码为 0。`inputs_unchanged` 比较明确列出的文件与启动前哈希；读不到时为 null。`team_revision_unchanged` 和 `project_binding_unchanged` 分别检查团队修订与执行项目身份。任一不匹配都应提示核验已不适用于当前上下文。
- `coverage:'explicit_paths_only'`：不是整个仓库快照，不保证未列出的依赖、环境或外部服务没有变化，也不构成文件系统隔离。不要把记录显示成整个项目已证明正确。
- `user_accepted:false`：不会自动完成 Team/Task 验收；Team revision 不因查询或核验记录而改变。
- 意图先入库再提交命令；中断、未知及原键重放不会自动重新执行命令。未知记录需要人工检查真实操作，不通过换 ID“修复”。
- 原先直接 `tools.invoke` 执行的历史命令依旧可查，但没有执行前输入快照；不能追溯伪造其覆盖版本。需要完整关联证据时使用 `verifications.run`。

## 2. 活动时间、审批关联与验收说明

- `teams.get` 的 roster 及 `teams.presence.members` 增加 `last_activity_at:string|null`。会话活动按秒持久保存，结束时保存最终已观察时间；旧历史没有证据则为 null，不用 updated_at 猜测。
- `member.presence_changed` 带活动时间，持续活动按约 5 秒分桶发更新，避免逐 token 推送。角色素材导入/归档也会通知受影响团队。
- `approvals.list/get` 增加 `team_id/job_id/member_id/task_id`，非团队请求为 null。遮罩规则不变：写入正文/浏览器值在主动 reveal 前不返回；固定命令 ID 本来就是可展示元数据。
- `teams.get.latest_review` 返回 `{team_id,reviewed_revision,accepted,note,created_at}` 或 null；`reviewed_revision` 是验收针对的旧修订，不是验收产生的新修订。
- `teams.reviews {team_id,limit?:100}` 返回倒序验收历史，limit≤200。原说明已经落库，本次补齐读取；不会修改历史内容。

## 3. 尾页与操作筛选

- `teams.events/sessions.events` 新增 `latest?:false`。true 时先取符合 after 的最新 limit 条，再按序号升序返回；原 after 升序语义不变，limit≤200。
- `operations.page` 增加 `grant_id?`、`session_id?`，筛选发生在数据库 LIMIT 之前，继续使用 before/next_cursor 查询更早匹配记录。两者同时提供取交集；跨项目 Session 拒绝，未知筛选为空。
- `session_id:'local-workbench'` 可筛选 Owner 操作。原键查询 `operations.lookup` 不变。

## 4. 事件纪元与重置

`events.state`：`{source:'project'|'team'|'session'|'system',project_id?|team_id?|session_id?}`，恰好提供对应来源的 ID；system 不传 ID。返回 `{source,target,epoch,first_sequence,last_sequence}`。

项目、团队、会话、系统 SSE 增加：

- 请求：原 after，加可选 `epoch=<上次保存的来源纪元>`。
- 响应头：`X-Crossnode-Event-Epoch`、`X-Crossnode-Event-Last`。
- 数据库正常重启保留纪元；重建会新建纪元，状态备份恢复会旋转纪元。
- 纪元不匹配或 after 超过当前来源最大序号时，发 `event: reset`，data 为 `{sequence:0,kind:'stream.reset',epoch,payload:{reason,previous_cursor},created_at}`，然后从新来源继续。
- connection-events 原有 history.truncated reset 保留；本次数据库纪元覆盖的是上述四类 Coordinator/Host 事件源。

新 SDK 调用示例：

```ts
for await (const event of client.teamEvents(team_id, saved.sequence, signal,
  meta => { /* 保存来源 epoch；last_sequence 是水位，不是已处理游标 */ },
  {
    epoch: saved.epoch,
    onReset: reset => {
      saved = {epoch: reset.epoch, sequence: 0};
      // 清除旧视图缓存，重新读取团队/操作状态；不要重放写请求。
    },
  })) {
  // 实际处理完成后才推进已处理游标。
  saved.sequence = event.sequence;
}
```

`events/managementEvents/sessionEvents` 同样支持最后一个 StreamOptions 参数。旧参数签名兼容；未提供 onReset 的客户端遇到重置会抛 `EVENT_STREAM_RESET`，避免把控制帧当普通成功事件。前端需要实际接入回调并清除持久游标；仅更新后端不会替旧前端完成此操作。

## 5. SDK 错误

2026-10-25 补充：匹配请求的错误响应已增加明确 outcome 及执行证据分类，连接流已补纪元，会话与浏览器历史增加分页。新契约以 [四项后续修复](FRONTEND_CONTRACT_FIXES_20261025.md) 为准。

`CrossnodeApiError` 保留 `code/requestId`，新增 `httpStatus:number|null` 和 `outcome:'unknown'|'rejected'`。非 JSON 的 401/403 分别映射 AUTH_REQUIRED/SCOPE_DENIED；代理错误保留 HTTP 状态，格式损坏或错请求回包为 INVALID_RESPONSE。错误消息不直接拼接 HTML/代理正文。

网络失败、无法解析的成功回包及一般服务器错误，结果保持 unknown；请求可能已执行，先按原编号查询。SDK 不自动重放写请求。SSE 也区分鉴权、HTTP、格式错误，暴露纪元元数据和重置回调。

前端的“结果未确认”托盘应识别这些错误的 outcome，而不只判断 TRANSPORT_UNKNOWN 一个 code。INVALID_RESPONSE 或 HTTP_ERROR 的 unknown 同样保留原 requestId；鉴权失败应提示重新登录，不能自动重新提交原写请求。

## 6. 角色素材登记与托管

| 方法 | 参数/结果 |
| --- | --- |
| `characters.import` | `{id,label,mime_type:'image/png',image_base64,clips?:{[actionId]:{frames:[{x,y,width,height,duration_ms}],loop?:true}}}` |
| `characters.get` | `{id}`；返回尺寸、hash、clips、available、asset_url 等元数据，不返回图片正文 |
| `characters.list` | `{include_archived?:false}` |
| `characters.archive` | `{id,expected_hash}`；保留原数据及历史引用，available 变为 false |

- 图像限制 1 MiB；验证完整 PNG 结构/CRC/尺寸，拒绝 SVG、HTML、任意文件路径或外部 URL。每 clip 最多 120 帧、每帧 16–10000 ms、总时长≤120 秒，帧矩形不得越界。可登记静态 PNG 或 PNG 精灵图；不宣称已支持 Live2D、Lottie、GIF、WebP 或任意资源压缩包。
- ID 内容不可变，同 ID 同内容返回原记录，不同内容冲突。改素材使用新 ID，再修改 appearance 绑定。归档不删除历史。
- `asset_url` 为 `/api/v1/character-assets/<id>`，GET 要求本机 Owner Cookie，同源图片可直接加载，不需要前端读取 token 或给 img 加控制请求头。返回前校验内容完整性；未知/已归档返回 404。
- 资源保存在 Coordinator SQLite BLOB，随状态备份/恢复保存；不从项目目录或服务器任意读取文件。
- `character_ref` 绑定仍允许预留未来 ID；以 roster.character_asset 是否为 null、available 和实际资源响应判断可用性。动作 ID 对应 clips 的键，渲染及动画调度由前端实现。
- 改素材不会修改 Agent 运行配置、账号、会话或权限。素材元数据和装饰内容不进入 team_status 的模型协调上下文。

## 7. Owner 命令审批语义

Owner 经同源管理面 `tools.invoke` 或 `verifications.run` 明确发起的固定命令，以 local-owner 身份执行，不再次建立 Agent 待审批项。命令白名单、项目身份、并发占用与未知结果围栏仍生效。前端是否在用户点击执行前展示确认，是交互层的决定，不能冒充后台待审批记录。

Agent 请求独立遵循其 grant.approval_tools 与既有策略。Agent 无权使用 Owner Cookie/API，不能通过自称主管绕过审批。独立核验并不自动批准任何 Agent 请求。

## 8. 接入与验证边界

原前端源码未修改。前端需更新 SDK/契约副本，接入新字段、核验与素材接口、持久纪元和 reset 回调；旧运行服务需在适当时机重启才会载入新代码。本轮未自动重启用户正在看的验收页。

针对性测试使用临时状态、本机固定命令、合成 CLI 及真实 Owner HTTP/SSE；没有真实模型或远端费用。下文保留当时的验证记录，历史本地证据未随源码分发，不代表当前版本验证结果。前端系统页将整个 schema 内布尔值误计为能力的错误属于前端问题，本次未改动。

历史验证结果：新增针对性测试 11/11、全量 273/273、最后 SDK 错误结构复测 4/4 均通过，类型与格式检查通过。全量报告标识为 `verification-1792873289741`，历史本地证据未随源码分发。涵盖大于 200 条的筛选分页、真实 HTTP 鉴权与 SSE 重置、Owner 命令成功/失败/未知不重放、文件漂移、执行占用、跨项目隔离、角色素材归档和备份恢复，以及会话结束后的活动时间。

SDK 和纯后端依赖已同步到当前独立前端工作区，原版在 `.crossnode/backend-contract-sync-1792873527318/` 留存备份与清单；同步前后 30 个前端源码文件哈希一致，独立工作区类型检查通过。前端尚需消费这些接口，当前运行验收页仍保留原进程。
