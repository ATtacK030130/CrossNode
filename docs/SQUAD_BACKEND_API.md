# 专属编队后端接入说明

日期：2026-10-26。本文描述本轮实现的接口。验证证据和运行限制见 `SQUAD_IMPLEMENTATION_STATUS.md`。不包含前端布局、主题或人物动画方案。

## 1. 已确定的行为

- Squad 是长期编队。保存只需要成员和用户指定的主管，不要求任务、项目或目标，不调用模型、不签发执行授权。
- 用户提交具体任务后创建 Run。Run 冻结本次参与者、主管、权限、模型选择、编队修订，并关联一个已有的 Project/Task。
- `squads.runs.create` 校验配置与范围，只保存待启动记录。`squads.runs.start` 才启动主管规划；此调用会实际使用 Agent。
- 主管安排具体任务，一人可多职、多人可承担同类职责；主管也可以给自己安排普通工作任务，协调与工作回合按现有串行规则执行。
- 主管只能由用户通过 Owner 接口更换，不自动推荐、选举或故障转移。
- 用户验收与个人反馈分开。反馈仅接受能够关联到实际终态 Job/Session 的职责；未执行的认领不能评价。

## 2. 调用方式与真源

沿用 `POST /api/v1/rpc`，同源 Owner Cookie、`X-Crossnode-Control: 1`、`Content-Type: application/json`。请求：

```json
{
  "api_version": "1",
  "request_id": "one-owner-intent-id",
  "method": "squads.get",
  "params": { "squad_id": "my-squad" }
}
```

SDK：`CrossnodeClient.call(method, params)`，所有新增接口均有返回类型。

真源：

- `packages/squads/src/contracts.ts`：编队与 Run。
- `packages/squads/src/feedback-contracts.ts`：反馈、属性、偏好和约定。
- `packages/teams/src/responsibilities.ts`：职责结构。
- `packages/coordinator/src/squad-service.ts`：启动、贡献归因与调度接入。
- `packages/coordinator/src/contracts.ts` 和 `/api/v1/schema`：完整参数契约。

Owner 请求结果未知时使用原 request_id 查询/重放；反馈另有领域幂等键。新意图使用新编号。Run 的 id 同时约束其执行 Team 唯一性。

## 3. 编队接口

| 方法 | 参数/行为 |
| --- | --- |
| `squads.create` | 完整 definition，返回 SquadRecord |
| `squads.get` | `{squad_id}` |
| `squads.list` | `{include_archived?:false}` |
| `squads.update` | `{squad_id,expected_revision,definition}` |
| `squads.archive` | `{squad_id,expected_revision}`，保留历史，禁止新任务 |
| `squads.history` | `{squad_id,limit?:20}`，最多100 |

创建示例：

```ts
const squad = await client.call('squads.create', {
  id: 'my-squad',
  name: '项目开发队',
  supervisor_member_id: 'lead',
  members: [
    { id: 'lead', agent_profile_id: 'codex-local' },
    { id: 'worker', agent_profile_id: 'dsh-local' },
  ],
});
```

成员可选 `runtime_options:{model?,model_provider?,reasoning_effort?}`。省略则跟随目标 Agent/档案已有设置，不涉及账号/API管理。

每队1..32名成员；成员ID和agent_profile_id分别唯一，主管必须来自成员列表。移除后同一档案重新加入必须使用原成员ID，避免冒领历史。更新编队不改写已经提交的 Run；任务内用户换主管使用现有 `teams.set_supervisor`，影响当前执行而非默默修改长期编队。

## 4. 提交与启动任务

| 方法 | 参数/行为 |
| --- | --- |
| `squads.runs.create` | 下述输入，校验并保存，未启动模型 |
| `squads.runs.get` | `{run_id}`，返回状态、team_revision和实际现任主管 |
| `squads.runs.list` | `{squad_id?,project_id?,task_id?}` |
| `squads.runs.start` | `{run_id,expected_team_revision?:1}`，实际启动主管 |
| `squads.runs.contributions` | `{run_id}`，实际职责贡献与可评价项 |

提交示例，Project/Task及Agent档案修订来自实际查询：

```ts
const run = await client.call('squads.runs.create', {
  id: 'task-round-1',
  squad_id: squad.definition.id,
  expected_squad_revision: squad.revision,
  project_id: project.id,
  task_id: task.id,
  goal: '实现告警阈值，并提供边界验证结果。',
  members: [
    {
      member_id: 'lead', expected_profile_revision: leadProfile.revision,
      scope: { modes: ['read', 'edit'] },
    },
    {
      member_id: 'worker', expected_profile_revision: workerProfile.revision,
      scope: { modes: ['read', 'edit'] },
    },
  ],
  limits: { max_concurrent: 2, max_jobs: 40, max_supervisor_rounds: 8 },
});

// 这是启动模型的操作。
const started = await client.call('squads.runs.start', { run_id: run.id });
```

Run可选择合法成员子集，但必须包含用户指定主管。任务目标只在此时要求填写。权限是本次任务授权上限；read/edit/execute、命令、浏览器、制品、扩展沿用既有 TeamScope 校验。

Run id最长90字符，执行Team固定为 `squad-run-<run_id>`。原id/原内容重放返回原快照，不受后续编队修改影响；不同内容重用id返回 `IDEMPOTENCY_CONFLICT`。

`binding_state:pending` 表示尚未物化执行Team，不等于启动中。启动时原子保存Team及绑定；启动完成后复用现有Team调度。重复start不生成第二个Team；已暂停/已结束的Run不会因start静默恢复，需使用对应显式Team控制。

暂停、继续、取消、事件、任务单、换主管、验收沿用返回的team_id：

```text
teams.pause / resume / cancel / set_supervisor
teams.get / jobs / events / reports / reviews / review
teams.member_options.get / set
```

模型调整作用于尚未启动的后续派单；运行中回合保持原设置。已绑定的执行Team定义不可通过 `teams.update` 改写稳定成员或授权快照；需建立新Run。现有用户换主管、成员模型调整仍可用。

## 5. 多职责派单

`teams.enqueue.job` 和主管MCP `team_assign` 新增：

```ts
{
  responsibilities: [
    { kind: 'implementation', domain: 'back-end' },
    { kind: 'review', domain: 'back-end' },
  ],
  allocation_reason: '结合本次接口改动范围和相关经历安排，完成后由另一成员验证。',
}
```

职责kind：`analysis/design/implementation/review/verification/delivery/coordination`。domain为稳定ID，建议使用taxonomy返回的初始领域；可按项目约定扩展。同Job1..12项、不允许重复组合。

新Squad Run的work必须显式传responsibilities；旧Team未传时保留原行为，不伪造实际职责。主管协调Job自动保存 `coordination/general`，主管普通work按自己的真实职责记录。

`allocation_reason`可选；主管prompt要求提供简短安排依据、具体交付和验证要求。kind/domain是声明的职责，Job/Session记录证明发生了执行，不证明成果优质或测试通过。

`teams.get_job`、`teams.jobs`、Agent `team_status.jobs` 和roster包含职责/安排信息。旧member.role只做兼容显示，实际Task会话关联按本次Job职责投影。

主管协调回合按该成员当前有效授权使用 read、execute 或 write，可以直接完成授权内工作；显式 read 任务仍只读。只有现任、当前任期的协调回合能派单或请求用户验收；主管普通工作回合不具备这些额外控制权。无新增Agent“改主管/给成员评分”工具。

## 6. 实际贡献与用户反馈

先读：

```ts
const contributions = await client.call('squads.runs.contributions', {run_id: run.id});
```

每项有member_id、kind/domain、job_ids、session_ids、configurations。必须存在匹配成员档案和grant的已知终态Session；排除明确 `model_started:false` 的启动前失败。真实启动后失败的工作仍可评价；终态不等于成功，不自动验收。

未启动的认领、结果未知或伪造的profile/grant关联不能生成评价经历。主管实际协调与其实现贡献是分开的项。

反馈：

```ts
const feedback = await client.call('squads.feedback.record', {
  id: 'feedback-backend-1',
  squad_id: squad.definition.id,
  run_id: run.id,
  member_id: 'lead',
  kind: 'implementation', domain: 'back-end',
  rating: 'positive',
  comment: '',
  idempotency_key: 'feedback-intent-1',
});
```

rating为 `positive`（这次做得好）或 `needs_improvement`（这次不太合适）。不提交就是未评价。reason可选：correctness/requirements/style/verification/efficiency/collaboration/environment/other。comment可选，最多2000字符。

| 方法 | 参数/行为 |
| --- | --- |
| `squads.feedback.record` | 记录一项实际贡献，Owner only |
| `squads.feedback.revise` | `{id,expected_revision,rating,reason?:null,comment?,idempotency_key}` |
| `squads.feedback.withdraw` | `{id,expected_revision,idempotency_key}`，立即从经验统计移除 |
| `squads.feedback.get` | `{id}` |
| `squads.feedback.history` | `{id,limit?:100}` |
| `squads.feedback.list` | `{squad_id,member_id?,project_id?,kind?,domain?,include_withdrawn?,before?,limit?}` |

一个 `Project/Task` 构成一个episode，同队同成员同职责同领域只有一条有效评价。重试、返工、跨Run或拆Job不增加样本；同一职责在前后端领域可以分别评价。修改走revise，撤回后可以新记录，仍不累计重复有效样本。

配置快照从Session取得，不允许请求者提交evidence或伪造实际模型。保存安全配置变体；实际模型无回执时明确未知，多模型混合经历不伪称某个单模型已验证。经验比较使用模型、路由、强度及扩展定义/目录的稳定指纹，不使用包含session_id的执行授权快照哈希，因此相同配置的新回合不会被误当成配置变更。

本轮提供撤回而非彻底隐私删除。管理请求收据、修订历史等都含反馈副本；彻底删除需要统一清理策略，接口尚未声明可用。

## 7. 经验、偏好和工作约定

### 经验

- `squads.taxonomy {}`：职责、初始领域、反馈选项。
- `squads.attributes.get {squad_id,member_id?,project_id?,kind?,domain?,current_configuration_hash?}`：Owner统计。
- `squads.allocation_context.get {squad_id,project_id,member_id?,kind?,domain?,current_configuration_hash?}`：仅当前项目的精简分工上下文。

未知状态不返回虚构能力分。已有评价按最近20次独立经历计算平滑参考分：`50+50*(P-N)/(4+P+N)`；环境原因不转成职责负评。该数值为启发排序，不代表成功率或模型训练结果。不同配置的记录降低参考权重并限制旧记录影响。

属性响应保留样本、正负分歧、当前配置确认次数和历史引用。主管收到全队相关摘要，普通成员收到自己的；不注入原始评价comment、其他项目证据或认证信息。汇总有大小限制并标明省略量。

### 明确分工偏好

```text
squads.preferences.get
  {squad_id,member_id?,project_id?,kind?,domain?}

squads.preferences.set
  {squad_id,member_id,kind,domain,project_id?,expected_revision,
   preference:'prefer'|'avoid'|'forbid'|'develop'|null,note?,idempotency_key}
```

首次expected_revision=0，清除使用null。prefer/avoid/develop为主管参考；forbid由后端在首次入队和实际发起Session前两次检查，不能靠主管解释绕过。这里检查的是任务声明的职责/领域，不是对代码内容的自动语义证明；实际文件和命令权限仍由Host授权执行。新禁止不改写已经接受的原幂等收据，也不自动杀死已经运行的任务。

project_id省略表示本编队范围；指定时仅对应项目生效。禁止coordination/general不会自动换主管，会阻止该协调工作，需要用户调整。

### 用户保存的工作约定

```text
squads.conventions.list
  {squad_id,member_id?,project_id?,kind?,domain?}
squads.conventions.save
  {id,squad_id,member_id?,project_id?,kind?,domain?,expected_revision,text,idempotency_key}
squads.conventions.archive
  {id,expected_revision,idempotency_key}
```

首次revision=0。约定由Owner明确保存；Agent不能将自己的总结冒充用户要求。适用约定进入后续任务prompt，撤回评价不静默删除独立保存的约定。归档约定后不再注入。

## 8. 事件、错误与接入边界

### 8.1 用户插话、队员确认与主管汇报（后端契约）

用户可以把一条短指令插入某个**正在运行的成员 Job**，但插话不会启动新模型回合，也不会改变该成员已经保存的 `TeamScope`。Owner 使用：

```ts
const interjection = await client.call('teams.interject', {
  team_id: team.definition.id,
  expected_revision: team.revision,
  interjection: {
    id: 'interjection-1',
    member_id: 'worker',
    job_id: 'worker-job-1',
    text: '请先列出失败路径，再继续修改。',
  },
  idempotency_key: 'interjection-intent-1',
});
```

后端会同时校验 `team_id`、`member_id`、`job_id`、当前 `supervisor_term`、运行状态和已绑定 Session；跨队伍或非该成员的 Job 会返回 `SCOPE_DENIED`。记录初始状态为 `pending`，并写入 `team_events`。`teams.interjections` 可由 Owner 按 team/member/job 查回记录，详情中保留 `supervisor_member_id` 和原 `supervisor_term`。

成员的 MCP 工具只看到自己当前 Job 的插话：

```text
team_interjections { include_resolved?: boolean }
team_interjection_confirm {
  interjection_id, status: 'confirmed' | 'rejected' | 'unknown',
  note?, idempotency_key
}
```

确认再次校验 `team → member → job` 绑定和当前主管任期；确认是任务数据回执，不是新增授权。`unknown` 是终态，保留原 `interjection_id`、原 `idempotency_key` 和原因，不自动重放，也不能用同一编号改成另一个结论。

确认后，成员在已有 `team_report/team_report` 中带 `interjection_id` 汇报；Store 只接受同一 team/member/job、同一主管任期且状态为 `confirmed` 的插话。该关联报告会保存 `reported_at`，随后按原有报告上下文交给当前主管。未确认、`rejected`、`unknown`、跨 Job 或旧任期的报告均被拒绝；主管或 Owner 不能伪造成员确认绕过这一步。

插话、确认和关联报告都使用现有的 Owner `request_id` 加领域 `idempotency_key`。管理请求收到未知结果时必须用原编号查回，不生成第二条插话；重复相同输入返回原持久化记录，不同内容复用编号返回 `IDEMPOTENCY_CONFLICT`。上述接口只做本地持久化和权限/绑定校验，不调用真实模型或远程服务。

编队/反馈写入产生现有管理事件，执行阶段继续使用Team事件流；不另建绕过纪元/游标的推送连接。事件只表达事实，动画不得生成第二次反馈或经验。

常见错误：VERSION_CONFLICT（修订过期）、IDEMPOTENCY_CONFLICT（原编号换内容）、SQUAD_ARCHIVED、NOT_FOUND、SCOPE_DENIED（范围、禁止或无实际贡献）、INVALID_REQUEST（参数或职责缺失）。错误outcome沿用Owner API既有契约。

本轮没有自动主管选举、自动模型路由、属性机器学习、跨项目原文经验迁移或默认全员讨论。没有修改现有前端，也没有重启Claude正在使用的桌面/远控服务。
