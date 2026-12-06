# 任务团队后端接入契约

更新：2026-11-02。交付对象：负责前端接入的 Claude。本文仅描述当前后端能力、数据结构、权限、状态及验收路径，不提供人物造型、布局、配色、动作或其他前端设计建议。

## 1. 本版实现范围

已实现任务团队持久化、Owner 手动指定主管、受授权约束的主管分工工具、依赖队列、按新结果触发的主管复盘、真实 Session 结果汇总、消息/报告、用户验收、未知结果围栏，以及基于运行证据的成员 presence。

没有实现 Agent 协商选举主管或运行中增删成员。Owner 可通过 `teams.permissions.update` 调整权限；Agent 消息与派工不能扩大授权。用户补充和成员消息已按运行时能力接入原生投递，详见 [TEAM_INTERJECTIONS.md](TEAM_INTERJECTIONS.md)。人物展示契约单独见 [TEAM_PRESENTATION.md](TEAM_PRESENTATION.md)，扩展能力见 [EXTENSION_BACKEND.md](EXTENSION_BACKEND.md)。PNG/精灵图素材登记与托管、独立核验、事件纪元等新增接口见 [后端反馈修复](BACKEND_FEEDBACK_FIXES.md)。素材引用保存成功不代表素材已经存在，应检查 roster.character_asset 的 available 和资源响应。

模型账号/API 设置仍在 Agent 原生环境。团队只使用已经登记、Owner 确认的 Agent 档案、项目和权限。创建团队不会登录账号、调用模型或立即启动所有成员。

## 2. Task、Team、Member、Job、Session 的关系

| 对象    | 含义与身份                                                                         |
| ------- | ---------------------------------------------------------------------------------- |
| Project | 本地项目、Host 和执行权限边界                                                      |
| Task    | 项目级目标和原有交接/验收记录；一个 Task 可以关联多个 Team                         |
| Team    | 一次获 Owner 授权的成员名单、主管、权限上限和可选运行预算，固定关联一个 Task / Project |
| Member  | 团队内部成员 ID，引用一个 Agent profile；角色为 builder / reviewer / tester        |
| Job     | 某成员的一次有界工作或主管回合，具有独立依赖、访问等级、结果和取消状态             |
| Session | Job 实际启动后拥有的原生 Agent 会话及独立 grant；启动前可以不存在                  |

主管身份与成员角色分开：`supervisor_member_id` 指定现任主管，不新增 administrator 角色，也不把主管变成 Owner。相同 Agent profile 可以参与多个团队，但成员/Job/Session 的状态必须分别保存，不能互相覆盖。独立 Codex/Claude 会话可以共用档案并行运行；同一成员、同一运行实例和 DSH 共享 home 仍分别保持互斥。

原有 Task 状态与 Team 状态是两套记录：

- 团队 Job 启动后，Session 会关联到父 Task 的现有 `task_sessions`。
- Team 的 `review_required` / `accepted` 不自动建立旧 Task 的 handoff，也不自动把父 Task 改成 accepted。
- 旧 Task 的 handoff 仍要求终态 Session 和真实操作引用；旧 Task 的 review 仍有自己的流程和修订号。
- 父 Task 验收还会检查其 Team：未 accepted / cancelled 的团队会阻止提前验收。不能将某一团队 accepted 显示成整个项目或所有 Task 已验收。

## 3. 入口、类型和事件流

沿用 Owner API：`POST /api/v1/rpc`、同源 HttpOnly Cookie、`X-Crossnode-Control: 1`。SDK 使用 `CrossnodeClient.call`，前端不读取数据库、Agent token、CLI 凭据或 SSH 密钥。

参数与返回类型真源：

- `packages/teams/src/contracts.ts`：团队领域及基础管理接口。
- `packages/coordinator/src/contracts.ts`：完整接口，以及 `teams.presence/reports/history/send`。
- `packages/coordinator/src/team-service.ts`：运行档案/扩展绑定校验、Owner/Agent 边界和 presence。
- `packages/coordinator/src/team-scheduler.ts`：实际派发、并发、主管回合和取消。
- `packages/client/src/types.ts`：SDK 返回类型；`/api/v1/schema` 为当前服务生成的参数契约。

Owner 事件入口：

```text
GET /api/v1/team-events?team_id=<team-id>&after=<sequence>
```

SDK 对应 `client.teamEvents(teamId, after, signal, onOpen)`。历史补读可用 `teams.events`。事件有稳定递增的 `sequence`，重连保留最后已处理序号，不从零反复累计。事件流是 Owner 通道，不能把它当作 Agent 读取全部成员私信的入口。

```json
{
  "api_version": "1",
  "request_id": "team-get-01",
  "method": "teams.get",
  "params": { "team_id": "team-example" }
}
```

成功封套为 `{api_version,request_id,ok:true,data}`；SDK 直接返回 data。HTTP 成功仅代表请求已处理，必须继续检查 Team / Job / Session 的实际状态。

## 4. 创建定义与冻结授权

以下是 `teams.create` 参数示例；项目、Task、Agent 档案和命令配置必须事先存在。示例 ID 不是运行环境的已验证配置。

```json
{
  "id": "team-example",
  "project_id": "project-example",
  "task_id": "task-example",
  "name": "项目实现与验证",
  "goal": "完成指定模块，实现后提交独立检查结果和风险说明。",
  "members": [
    {
      "id": "coordinator",
      "agent_profile_id": "claude-us",
      "expected_profile_revision": 1,
      "role": "reviewer",
      "scope": { "modes": ["read"] },
      "extension_ids": [],
      "disabled_extension_ids": []
    },
    {
      "id": "implementer",
      "agent_profile_id": "codex-local",
      "expected_profile_revision": 1,
      "role": "builder",
      "scope": {
        "modes": ["read", "edit", "execute"],
        "command_profiles": ["check"],
        "browser_ids": [],
        "artifact_ids": [],
        "visual_origins": [],
        "approval_tools": ["changes_apply", "changes_restore", "commands_start"]
      },
      "extension_ids": [],
      "disabled_extension_ids": []
    }
  ],
  "supervisor_member_id": "coordinator",
  "limits": {
    "max_concurrent": null,
    "max_jobs": null,
    "max_supervisor_rounds": null
  }
}
```

规则：

- 团队 1–32 个成员；成员 ID 在团队内唯一。主管必须是已选成员。
- 每个成员 scope 必须含 `read`，因为团队协调工具需要读取能力。`edit/execute` 只能由 Owner 预先给予。
- command profile、浏览器、制品必须属于指定项目且满足各自现有检查；不是任意路径或 PID。
- 三个 limits 字段均接受正安全整数或 null，省略时默认 null。`max_concurrent:null` 表示服从执行池可用容量，不另设团队上限；`max_jobs/max_supervisor_rounds:null` 表示未设置自动任务预算。显式预算内，排队、失败和取消的自动 Job 仍消耗当前工作 epoch 的创建数量，不因完成而返还；用户插话回复与技术性审批续执行不计入自动预算。
- `extension_ids` 省略使用当时已授权的默认集合，空数组表示不加载。Skill/MCP 本身的依赖、探测、授权规则仍适用。
- 创建时冻结实际 Agent runtime hash、所选扩展定义哈希/撤销 epoch、MCP 工具目录哈希和项目身份。创建不进行模型调用。
- 派发时重新检查这些冻结引用。运行配置、扩展版本/权限、MCP 工具目录或项目绑定变化，不能静默使用新配置继续执行。
- appearance 使用独立表和修订号；改角色不改变 Agent runtime hash、Job/Session 身份或团队授权。
- `teams.update` 只允许 draft，且已有规划 Job 时也不能改名单。运行中的 Owner 权限调整使用 `teams.permissions.update`：同值幂等，升权用于后续任务，收权只停止受影响的活动任务。未设置统一权限覆盖时保留成员各自 scope，详见 [TEAM_PERMISSION_EXECUTION.md](TEAM_PERMISSION_EXECUTION.md)。

## 5. 正常运行链路

```text
创建团队 draft（只登记）
  → Owner start
  → 当前主管在成员授权内规划或直接工作
  → 主管分配有界 work Jobs
  → 队列按依赖、权限及容量启动成员 Sessions
  → 已知结果与报告汇总
  → 新工作结果触发必要的主管复盘（遵守显式预算）
  → 主管 request_review（仅声明，不是验收）
  → 主管真实终止且没有待运行/运行中/未知工作
  → review_required
  → Owner review：accepted 或 changes_requested
```

主管回合是普通受管理 Session，`kind:"supervisor"`，access 根据主管成员当前有效授权选择 read、execute 或 write。主管可直接做授权内的工作，但不能批准敏感操作、修改 grant、扩大名单/权限或替用户验收。规划/复盘完成后结束当前回合；后端在出现尚未观察的新终态结果时安排后续回合，不必等所有成员整批结束，也不会在没有新结果时反复唤醒。项目有未知操作时，诊断回合收窄为 read。

只有成员已经获得对应 scope 时，主管才可分配写能力 Job。`access:"read"` 会收窄为 `modes:["read"]` 并清空可执行 command profiles；不会因成员原来有 execute 而让只读任务继续执行命令。外部 MCP 调用仍要求 execute，因此只读主管不能绕过它调用外部业务工具。

依赖要求同团队有效交付 Job 为 succeeded、最新报告为 completed，且没有未决操作或审批；failed、cancelled、unknown 不等于依赖成功。`supersedes_job_id` 可显式替代已失败/取消且副作用已确定的同类 Job，依赖和提交条件跟随替代链；原历史保留。不能替代活动或 unknown 工作，也不能建立跨团队或循环依赖。succeeded 来源是 Session 确定终态，不自动等于项目测试通过。

调度限制：

- 全工作台活动 Agent Session 共享执行池容量，包含手工启动和其他团队的会话；团队调度不额外写死 4 个并发。
- 每团队仅在显式设置时额外受 `max_concurrent` 限制；同一成员不能同时执行两个 Job。
- 独立 Codex/Claude 会话不因共用 Agent profile 而跨团队串行；DSH 共享 home 等真实独占资源仍串行。
- 同项目的独立成员、团队和手工会话不再持有覆盖整段模型回合的写排他锁。实际 Host 变更仍检查操作冲突、文件 expected_hash、命令容量和未知结果；并行启动不承诺原生工具同时编辑同一文件时自动合并。
- 未决变更围栏继续阻止 write/execute 派发，但允许只读诊断；单纯存在另一个活动 Session 不构成项目写占用。
- 读取与写入可在不同成员间并行；这不是给任意原生插件发放文件系统权限。
- 队伍成员“已选中”和 Job“已排队”均不等于模型已经启动或已经产生调用费用。

## 6. Owner 管理接口

下表中的 `V` 表示 `{team_id,expected_revision}`。返回对象以 SDK 类型为准；列表及查询不要自己拼接数据库字段。

| 方法                   | 主要参数                               | 行为                                                                     |
| ---------------------- | -------------------------------------- | ------------------------------------------------------------------------ |
| `teams.create`         | 完整 TeamDefinition                    | draft，不启动                                                            |
| `teams.get`            | `{team_id}`                            | TeamRecord 加 roster / appearance / presence                             |
| `teams.list`           | `{project_id?,task_id?}`               | 团队列表与当前 roster                                                    |
| `teams.update`         | `V + {definition}`                     | draft 全量配置替换、重新核验绑定                                         |
| `teams.start`          | `V`                                    | draft → running；唤醒调度器                                              |
| `teams.pause`          | `V + {interrupt_running?:false}`       | 暂停新派发；可显式取消已经拥有的会话                                     |
| `teams.resume`         | `V`                                    | paused / needs_attention / changes_requested → running，未知结果须先核对 |
| `teams.cancel`         | `V`                                    | 取消 queued，申请停止 owned active；外部副作用不自动回滚                 |
| `teams.set_supervisor` | `V + {member_id}`                      | 手动换主管、任期递增、旧主管指令失效                                     |
| `teams.enqueue`        | `V + {job,idempotency_key}`            | Owner 显式登记一个有界 Job                                               |
| `teams.send`           | `V + {id,text,idempotency_key}`        | 用户 follow-up 编译为当前主管授权范围内的排队 Job                        |
| `teams.jobs`           | `{team_id}`                            | 全部持久 Job，包含依赖和会话关联                                         |
| `teams.get_job`        | `{job_id}`                             | 单 Job 详情                                                              |
| `teams.cancel_job`     | `V + {job_id,idempotency_key,reason?}` | queued 可立即取消；active 等待真实终止确认                               |
| `teams.post_message`   | `V + {message,idempotency_key}`        | 保存 mailbox，尝试原生投递并返回各收件人真实回执                         |
| `teams.messages`       | `{team_id,after?:0,limit?:100}`        | Owner 全团队消息，序号升序；limit ≤200                                   |
| `teams.report`         | `V + {report,idempotency_key}`         | Owner 代填报告，`submitted_by:"owner"`，不是 Agent 发言                  |
| `teams.reports`        | `{team_id,job_id?}`                    | 持久报告，带来源、证据引用及风险                                         |
| `teams.request_review` | `V + {idempotency_key}`                | 请求提交，仍需真实主管结果和队列收束                                     |
| `teams.review`         | `V + {accepted,note}`                  | 仅 Owner，独立用户验收记录                                               |
| `teams.reconcile_job`  | 见第 11 节                             | 明确核对 unknown，保持历史未知                                           |
| `teams.presence`       | `{team_id}`                            | 当前成员语义状态和证据                                                   |
| `teams.events`         | `{team_id,after?:0,limit?:100}`        | 事件补读，limit ≤200                                                     |
| `teams.history`        | `{team_id,limit?:20}`                  | 团队修订快照，最新在前，limit ≤100                                       |

`teams.enqueue.job` 包含 `id/member_id/title/prompt/access/kind/depends_on`，可选 `supersedes_job_id`。`kind` 为 supervisor 或 work，`access` 为 read、execute 或 write；主管 Job 只能指向现任主管，访问范围不得超过该成员当前授权。内部调度器保存的 `observed_job_ids` 不是 Owner/Agent enqueue 可注入字段。

### 发送 follow-up 与 mailbox 的区别

- `teams.send` 明确创建主管回合并开启新的 Owner 工作预算 epoch，仍按同成员串行且不扩大权限。
- 新 Owner send 可继续 paused、cancelled、review_required、accepted、changes_requested 以及特定可恢复 needs_attention 状态；尚未核对的 unknown 仍阻止自动执行。draft 中只排队。重放原请求不会再次恢复或创建回合。
- `teams.post_message` 保存消息后尝试原生投递；`delivery_receipts` 分别记录每个收件人的 current_turn/native_queue/next_turn 和 accepted/rejected/unknown。空闲成员的消息留在 mailbox，不自动唤醒；Agent 可通过 `team_messages` 读取，下一 Job prompt 的摘要会标明截断和全文读取方式。
- 没有“发送成功就保证当前模型立即看到”的保证。需要新执行回合时使用 send，而不是无限轮询或重复发送 mailbox。

### 暂停与换主管

默认 pause 只挡新派发，已经运行的 Job 仍可能完成、继续报告或等待审批；不能将它们显示成已经停止。`interrupt_running:true` 才请求取消本团队拥有的会话，并保留真实取消/未知结果。

换主管会增加 `supervisor_term`，退役旧任期 queued 主管 Jobs，并请求结束旧主管活动回合；普通 worker 的排队和活动任务保留，仍可按原 Job 任期报告，不因换主管被取消或抹去结果。旧主管不能再派单、取消其他 Job 或请求验收。新主管仍来自已选名单，没有协商选举。

## 7. Team / Job 状态不可混用

Team 状态：`draft`、`running`、`paused`、`cancelled`、`needs_attention`、`review_required`、`accepted`、`changes_requested`。

Job 状态：`queued`、`starting`、`running`、`succeeded`、`failed`、`cancelled`、`unknown`。

- `review_requested:true` 是提交意图，不是 `review_required`，更不是 accepted。
- active Job 的 `cancel_requested:true` 表示请求停止，不代表已经终止。
- Session 的 accepted 只是已受理；Team 的 accepted 才是该 Team 的 Owner 验收，二者含义不同。
- Job 的 `result.session_result` 是有限摘要；完整操作、测试退出码和 unknown 副作用要从对应 Session/operations 查询。
- Job 会同时观察自己 grant 下的 Host 操作：任何 unknown/partial 副作用使 Job 为 unknown，不因模型进程退出成功而覆盖。原生 Session 已结束、但自己提交的命令/操作仍为 accepted/running 时，Job 继续保持 running，等工具收束后才判定终态。
- 显式 max_jobs / max_supervisor_rounds 耗尽、配置漂移、无法确认 Session 等会进入 needs_attention；null 不触发预算耗尽。未知结果不会自动重试。

## 8. Agent 的团队工具

工具通过现有 Crossnode 通道提供。Actor 由真实 grant → Session → Job → Member 关系确定，Agent 不提交任意 team_id、身份或 Owner token。非团队会话不能借用这些工具接管队伍。

| 工具                  | 参数                                                                                              | 能力边界                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `team_status`         | `{}`                                                                                              | 当前团队 revision、主管任期、成员/Job 摘要与报告                              |
| `team_job_evidence`   | `job_id,offset?:0,limit?:50`                                                                      | 读取自己的 Job，或由当前主管读取同团队其他 Job 的 Host 操作元数据；limit ≤100 |
| `team_assign`         | `id,member_id,expected_revision,supervisor_term,title,prompt,access?,depends_on?,supersedes_job_id?,idempotency_key` | 仅当前主管回合；创建 kind=work，不扩权                                        |
| `team_messages`       | `after?:0,limit?:50`                                                                              | 仅广播、发给自己或由自己发送的消息；limit ≤100                                |
| `team_message`        | `to_member_id?,text,idempotency_key`                                                              | 身份由会话导出，消息只是任务数据                                              |
| `team_report`         | `summary,reported_status?,operation_ids?,risks?,idempotency_key`                                  | 只能报告自己的 Job；证据 ID 必须属于自己的 grant                              |
| `team_request_review` | `expected_revision,supervisor_term,idempotency_key`                                               | 仅主管提出提交请求；不能验收                                                  |
| `team_cancel_job`     | `job_id,expected_revision,supervisor_term,reason,idempotency_key`                                 | 仅主管申请取消本团队 Job；不能取消当前正在处理 RPC 的主管回合本身             |

`reported_status` 为 progress/completed/blocked/failed。报告保存 `submitted_by`、`model_self_report:true` 和 `grants_authority:false`，不会直接修改真实 Job 状态。正文、风险和消息均当作普通文本及不可信任务数据，不执行为 HTML、脚本或权限指令。

插话查询、可选确认/ACK 和报告关联工具见 [TEAM_INTERJECTIONS.md](TEAM_INTERJECTIONS.md)。普通 append 不要求 confirm → report → supervisor ACK 的固定链路；真实未投递/未知投递和未决任务仍阻止提前提交。

`team_job_evidence` 是独立于模型自述的有限证据接口。返回 `source:"host_operation_records"`、Job/Session ID、`operations/total/next_offset/complete`。操作项包含 ID、tool、status、时间、执行节点，以及命令操作的 `exit_code/command_profile_id` 和 `timed_out/cancelled/reconciled`。缺少确定退出码时为 null，不补造 0。

此接口只分享元数据，`raw_content_omitted:true`；不分享其他 Job 的 stdout/stderr、原始参数、文件正文或私有原生日志。普通成员不能读取同团队其他人的证据；只有持有当前任期的主管回合可以读同团队其他 Job，仍然不能跨团队读取。reconciled 表示 Owner 留过对账记录，不把 unknown 原历史改成成功。

主管先用 team_status 获得最新 revision/term，再发控制请求。旧任期请求在 Store 层也会被拒绝。普通 worker 的消息/报告保持其原 Job 任期；换主管后仍可上报。消息收件人过滤发生在 LIMIT 之前，不能用分页越过私信边界。

## 9. 修订、幂等与持久事件

两层标识都要保存：

- Owner 管理调用的 `request_id`：SDK 的 `{requestId}` 参数。相同 ID 必须保留原 method/params；不同内容返回 IDEMPOTENCY_CONFLICT。
- enqueue/send/message/report/request_review/cancel_job 的 `idempotency_key`：领域意图键；一次新用户意图生成一次，网络未知不换键。

Owner 和主管控制请求的显式 `expected_revision` 属于意图指纹。发生 VERSION_CONFLICT，读取最新状态并让用户/主管确认后产生新的意图；不能拿同一键修改 revision 冒充重放。

Agent `team_message/team_report` 没有显式 revision，服务内部取得当前 revision 做首次 CAS。其幂等指纹不包含这个内部 revision，因此第一次响应丢失后，即使团队已变化，原键原内容重放也不会写两次。新内容仍需新键。

Team 状态、Job、意图回执、事件和相关修订在事务内写入。`sequence` 是事件/消息游标；`revision` 是团队 CAS 版本，不能互换。presence 事件可以变化而团队 revision 不变。team_events 不保证包含报告/私信全文，详情从对应授权查询获取。

常见事件：team.created/started/paused/resumed/cancelled/supervisor_changed/needs_attention/recovered/review_requested/review_required/owner_reviewed，job.queued/starting/running/succeeded/failed/cancelled/unknown/reported/cancellation_requested/owner_reconciled，team.message 和 member.presence_changed。

## 10. 标准 SDK 调用示例

示例假设已准备 TeamDefinition `definition`，以及当前已登录的同源 `client`。API 会在创建/派发时检查真实档案及项目，不应使用假在线状态跳过。

```ts
const createRequestId = crypto.randomUUID();
const created = await client.call('teams.create', definition, {
  requestId: createRequestId,
});
// 此时 draft，未启动任何模型。可以查看 roster/presence。
let team = await client.call('teams.get', { team_id: created.definition.id });

const startRequestId = crypto.randomUUID();
await client.call(
  'teams.start',
  {
    team_id: team.definition.id,
    expected_revision: team.revision,
  },
  { requestId: startRequestId },
);

// 所有者追加跟进：生成并持久保存完整新意图，再提交。
team = await client.call('teams.get', { team_id: team.definition.id });
const sendRequestId = crypto.randomUUID();
const sendIntentKey = crypto.randomUUID();
const followupJobId = crypto.randomUUID();
const followup = {
  team_id: team.definition.id,
  expected_revision: team.revision,
  id: followupJobId,
  text: '请把未验证的外部依赖单独列出，不要把模型自述当作测试通过。',
  idempotency_key: sendIntentKey,
};
await client.call('teams.send', followup, { requestId: sendRequestId });
// 如果响应未知，先查 teams.get_job({job_id:followupJobId})；
// 必要时仅以原 requestId + 原 followup 重放，不生成新 Job/键。
```

事件消费示例：

```ts
const abort = new AbortController();
let after = restoredTeamEventCursor;
for await (const event of client.teamEvents(teamId, after, abort.signal)) {
  if (event.sequence <= after) continue;
  applyTeamEvent(event);
  after = event.sequence;
  saveTeamEventCursor(teamId, after);
}
// 断线后用保存的 after 重连，并按需重新读取 teams.get/teams.presence。
```

Owner 验收示例：

```ts
const ready = await client.call('teams.get', { team_id: teamId });
if (ready.status !== 'review_required') throw new Error('团队尚未满足提交条件');
// 用户检查真实操作/测试证据后，明确作出决定。
await client.call(
  'teams.review',
  {
    team_id: teamId,
    expected_revision: ready.revision,
    accepted: true,
    note: '已独立检查本团队交付与测试证据，接受这次团队结果。',
  },
  { requestId: crypto.randomUUID() },
);
// 不因此调用旧 tasks.review，不把父Task或整个项目自动标为已验收。
```

## 11. 未知结果、恢复和取消

服务重启时：starting/running Jobs 变为 unknown；原 running 团队进入 needs_attention；queued Jobs 保留但不自动重放。单纯重新打开页面或连上 SSH 不恢复派发。

Owner 恢复流程：

1. 读取 teams.get/jobs、关联 Session 和 operations，核对原 session/grant 的真实结果。
2. 若项目有 unknown/partial 操作，先沿用 `operations.inspect → operations.reconcile` 处理外部副作用；空文件 diff 不证明外部服务没执行。
3. 对未知 Job 调用 `teams.reconcile_job`，明确确认外部副作用，可选填 `note`。核对会标记 `owner_reviewed`，原 Job 仍为 unknown。
4. 重新读取 team.revision，Owner 显式 resume 才允许其他独立 queued 工作继续。
5. unknown Job 不重试、不改成 succeeded；依赖它的 Job 仍被阻断。本版也不允许包含未知 work 的团队进入验收，不能用“已对账”掩盖未知历史。必要时取消该团队并新建明确授权的新计划。

```json
{
  "job_id": "job-with-unknown-outcome",
  "expected_team_revision": 12,
  "note": "已核查原会话和外部操作，保留未知结果，不重放该任务。",
  "acknowledge_external_effects": true,
  "decision": "keep_unknown"
}
```

取消不会承诺回滚文件、API 请求或其他外部副作用。queued 可以确定未提交并取消；starting/running 必须等 owned Session/进程终止确认。确认丢失会保留 unknown。仅取消本团队实际拥有的会话，不能按任意 PID 或 Agent 自述关闭其他进程。

## 12. 前端消费 presence 与 appearance

`teams.get` 返回 roster，`teams.presence` 返回 `{team_id,revision,observed_at,members,...}`。每项包含成员身份、是否主管、独立 appearance 与 presence；事件 `member.presence_changed` 用于提示数据发生变化。

presence 的 task_key 按 `[team_id,member_id,job_id或null]` 隔离。它是执行证据的语义投影，优先处理 unknown、断联、审批、依赖和取消确认，而不是盲目以 running 字段显示工作。

- `source:"execution_evidence"` 与 `evidence` 表明状态来自哪些运行事实。
- `semantic_action` 只是语义状态，不包含某个具体人物动作或动画资源。
- completed 不等于测试通过；`session_exit_code` 是 Agent 进程退出码，不是项目测试命令退出码。
- `team_user_acceptance` 仅反映本 Team 的 Owner 验收。
- flavor 是用户配置的装饰词库，不是真实思考、心情、推理链或运行证据；不得覆盖错误、等待审批、未知状态等事实。
- PNG/精灵图素材导入与托管已提供，见 [后端反馈修复](BACKEND_FEEDBACK_FIXES.md)；人物制作、动作制作及导入素材的前端渲染仍待完成，保存引用不证明已经可播放。

详细字段、来源标记、允许的资源引用及状态优先级以 [TEAM_PRESENTATION.md](TEAM_PRESENTATION.md) 为准。

## 13. 错误与处理

| 代码 / 状态                           | 含义与处理                                                      |
| ------------------------------------- | --------------------------------------------------------------- |
| `VERSION_CONFLICT`                    | 团队、Agent 档案或预览修订已变；保留草稿，重读后确认新意图      |
| `IDEMPOTENCY_CONFLICT`                | 同键内容不一致；不要覆盖原回执或换键偷偷重复                    |
| `SCOPE_DENIED`                        | 成员、项目、grant、依赖、报告证据或权限不匹配；不能放宽权限绕过 |
| `TEAM_NOT_DRAFT`                      | 已启动或已有规划 Job，不能用 teams.update 重配；权限用专用接口 |
| `TEAM_NOT_RUNNING`                    | 非运行状态不接受主管控制或派发                                  |
| `TEAM_CLOSED`                         | 已结束团队拒绝普通新指令；新 Owner send 有明确继续语义          |
| `STALE_SUPERVISOR_TERM`               | 旧任期控制请求失效；重新读取主管身份，不能复用旧权限            |
| `TEAM_BUDGET_EXHAUSTED`               | 显式自动 Job/主管预算用尽；新 Owner 消息可开启新 epoch，仍可停止/插话 |
| `TEAM_UNRESOLVED`                     | 未知 Job 尚未核对，不能恢复或验收                               |
| `TEAM_PROFILE_CHANGED`                | 创建后运行档案发生实质变化；新建经确认的团队配置                |
| `TEAM_EXTENSIONS_CHANGED`             | 冻结扩展/目录与当前不一致；不能静默更新正在授权的计划           |
| `TEAM_BINDING_INVALID`                | 缺少有效运行快照；不要伪造或补默认“在线”                        |
| `TEAM_REVIEW_REQUIRED`                | 父 Task 仍有未验收/未取消团队，不能提前验收                     |
| `BUSY`                                | 容量、成员或实际操作冲突；排队等待，不复制同意图 Job            |
| `STATE_UNKNOWN` / `TRANSPORT_UNKNOWN` | 结果未确认；先按原 ID 查询，不自动重放模型/副作用               |

needs_attention 的 `attention_reason` 还可能包含 VALIDATION_REJECTED、LAUNCH_REJECTED、PROJECT_RECONCILIATION_REQUIRED、SUPERVISOR_ROUND_NEEDS_OWNER_REVIEW、TEAM_COORDINATION_BUDGET_EXHAUSTED 等原因。它不是新的成功结果；Owner 应检查对应 Job/Session/配置再决定。

## 14. 接入验收边界

至少覆盖：创建不调用、主管按成员授权执行、显式 read 收窄、跨成员派单、有效交付依赖和替代链、同成员/共享 DSH home 串行、跨团队及单 Agent 并发、实际 Host 操作冲突、显式并发/预算与 null 默认、升降权差异、主管换届旧指令拒绝且 worker 保留、暂停与 interrupt 区别、满预算仍可打断、原生投递与未知回执、空闲 mailbox 不自动唤醒、消息私有范围与来源、同键响应未知重放、真实审批、未知恢复不重放、独立 Owner 验收及父 Task 状态不被误改。

后端 fixture/SQLite/模拟 CLI 测试证明协议和状态机，不证明真实模型会正确协作，也不证明人物素材、视觉或动画已验收。真实 Agent、真实远端连接、真实本地项目操作、浏览器前端展示应分别留下验证证据。

### 2026-10-25 后端验证记录（历史版本）

以下记录对应当日实现，包含已被本轮替代的整段会话写排他策略，不作为 2026-11-02 改动的验证结果。

- 当日全量 `npm run verify`：262/262 通过，0 失败、0 跳过；原生构建、工作台构建、API 导出、远端包、类型检查、MCP demo 均通过。报告标识为 `verification-1792862693228`；历史本地证据未随源码分发，不代表当前版本验证结果。
- 团队新增 69 项：Store 25、Scheduler 16、Presentation 14、API 13、Owner HTTP/SSE 1。API 测试运行真实本机合成 CLI → MCP → Host，包含主管分派、成员报告、主管复盘和 Owner 验收。
- 明确注入两种异步写占用竞争，确认无第二个 Session、未使用 grant 撤销与凭证删除、原 Session ID 保留且解除占用后只启动一次。
- 全量运行后补充启动前 profile 占用复核，团队 API 13/13 复测通过；`npm run format:check` 通过。
- 本轮未调用真实模型、未连接真实服务器、未重启既有运行服务、未修改前端源码；角色素材与浏览器交互未验收。
