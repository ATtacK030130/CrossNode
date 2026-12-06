# 团队角色绑定与执行状态投影

2026-10-25 增量：独立的 `characters.*` 已提供 PNG/精灵图导入、剪辑元数据、Owner 鉴权资源托管和归档。`teams.get/presence` 的 roster 返回 `character_asset`（无登记时 null，已归档时 available:false）。本文件描述的 AppearanceStore 本身仍只保存引用，不执行素材。详细接口见 [BACKEND_FEEDBACK_FIXES.md](BACKEND_FEEDBACK_FIXES.md)。

此模块只提供后端的展示数据和语义状态，不设计人物、具体动作、颜色、布局或动效，不生成图片，也不读取或下载角色资产。

## 1. 角色绑定独立于 Agent 运行配置

`AppearanceStore` 使用独立 SQLite 表：

- `agent_appearance_bindings`：每个 `agent_profile_id` 的当前展示配置。
- `agent_appearance_revisions`：不可变的展示修订历史。

它不更新 `AgentProfile`、原生认证配置、会话、权限或 `runtime_hash`。更换角色资源不重启 Agent、不替换会话 ID、不改变模型设置或执行授权。角色绑定不是 Agent 身份和权限的来源。

初始化时必须提供仅读的存在性检查，例如：

```ts
const appearances = new AppearanceStore(db, {
  assertAgentProfile: (id) => {
    agentProfiles.get(id);
  },
});
```

`appearanceProcedures` 导出以下 Owner API 请求 schema，供协调器合并；本模块不建立 HTTP 服务器，不绕过 Owner API 的认证和幂等机制。

| 接口                  | 输入                                              | 结果                             |
| --------------------- | ------------------------------------------------- | -------------------------------- |
| `appearances.get`     | `agent_profile_id`                                | 当前记录或 `null`                |
| `appearances.list`    | `{}`                                              | 所有当前记录，稳定排序           |
| `appearances.set`     | `agent_profile_id, expected_revision, appearance` | CAS 后的记录                     |
| `appearances.history` | `agent_profile_id, limit?`                        | 修订号倒序历史；无记录时为空数组 |

`expected_revision:0` 仅用于首次创建。后续保存必须提供当前展示修订号；即使内容相同，旧修订号仍被拒绝。正确修订号下的相同内容是 no-op，不制造新历史。`set` 是完整替换，不是部分合并；保存 `appearance:{}` 清除当前外观设置，同时保留历史。当前记录和历史写入同一事务，任何一步失败都回滚。

返回记录结构：

```ts
{
  agent_profile_id,
  appearance: {
    character_ref?,
    label?,
    actions?,
    flavor?
  },
  revision,
  created_at,
  updated_at,
  source: 'presentation',
  affects_runtime: false
}
```

`character_ref` 和动作 ID 是未来资产导入器/资源注册表的**不透明资源 ID**，只允许字母、数字、下划线和连字符。URL、文件路径、data URL、脚本协议和命令参数均不作为资源引用接受；此模块没有资产解析、文件读取或代码执行入口。资源尚未导入也可以保存引用，但不据此声称资源已经存在或可以渲染。

`actions` 的键只允许语义状态 enum，值仍是不透明动作资源 ID。后端不预置具体动作。

## 2. 装饰词库不属于事实或心理证据

可选 `flavor` 的格式：

```ts
{
  enabled: boolean,
  lines: [
    { id: 'user-line-id', text: '用户提供的装饰文案', states?: ['standby'], source: 'flavor' }
  ]
}
```

每条记录强制 `source:'flavor'`。未指定时由 schema 补齐，其他来源值拒绝。词库是静态纯文本，不调用模型、不随机生成，也不是 Agent 的真实思考、情绪、意图或执行报告。

`flavorLinesForState` 只按明确状态过滤并按原始顺序返回词条，不把内容送入 Agent prompt，不参与调度、权限、完成判定或验收。消费端应把 `label` 和 `text` 当普通文本显示，不能当 HTML、脚本或模板执行；装饰文案必须与实际执行证据区分。

## 3. 每个成员/任务独立的 presence

`deriveMemberPresence(input)` 是纯函数，结构化输入与现有团队和会话快照兼容：

```ts
{
  team, member,
  job?, session?,
  dependency_jobs?,
  connection?: { connected: boolean | null, observed_at?: string | null },
  now?: string | number,
  stale_after_ms?: number
}
```

状态限定为：`standby`、`queued`、`starting`、`working`、`waiting_dependency`、`waiting_approval`、`blocked`、`stale`、`disconnected`、`completed`、`failed`、`cancelled`、`unknown`、`paused`。

稳定 `task_key` 使用 `[team_id, member_id, job_id或null]` 的 JSON 元组，不使用全局 Agent 状态。相同 Agent 可以同时属于不同队伍、成员和任务，每项分别归约，互不覆盖。更换/恢复同一任务的底层 session 不改变任务键。

返回的 `semantic_action` 只是对应状态标签；具体动作资源由独立 appearance 映射决定。输出 `source:'execution_evidence'`，每项 `evidence` 只标记所用绑定/团队/任务/会话/依赖/连接事实，不包含 flavor。

### 证据优先与边界

1. 成员、任务、项目、Agent profile 或 session 关联错误，返回 `unknown`，不会借用同一 Agent 在别处的活动。
2. 明确的 `stop_reason:'disconnected'` 返回 `disconnected`；未知结果保持 `unknown`，不能画成持续工作或已完成。
3. 已终止任务却附带仍活动的会话是矛盾快照，返回 `unknown`。运行失败/取消不被成功标签掩盖。单纯取消请求返回 `blocked / cancellation_pending`，不提前宣称进程已取消。
4. 对仍活动/排队的绑定，当前断联优先于工作；本地审批等待优先于工作和活动告警。之后发生的节点断联不改写已经结束的历史任务。
5. 会话的 `accepted`、`preparing` 表示 `starting`，不是用户验收；`running` 才可映射为 `working`。任务标 running 却缺少关联会话证据时为 `unknown`。
6. 排队任务的依赖必须提供同队伍、明确成功的快照才可视为就绪。未完成/缺少快照为 `waiting_dependency`；失败、取消、未知依赖为 `blocked`。已经运行的会话不会因历史依赖快照未随查询返回而被伪装成停止。
7. 无任务的成员是 `standby`；团队暂停的待命/排队成员是 `paused`。团队暂停不会把仍然运行的会话伪装成已暂停或取消。

### 长任务与 stale

归约器不读隐式墙钟、不设置超时、不取消任务，也不根据旧 `updated_at` 把长任务误判为失活。

- 原生运行监控的 `inactivity_warning` 可投影为 `stale`，但不等于断联或失败。
- 只有调用方显式提供 `now` 和 `stale_after_ms` 时，才按已知活动时间或连接观察时间计算新鲜度。
- 审批等待和真实 `active_tool` 不因长时间没有模型输出被当作活动停滞。
- 连接观察本身过期与工具执行时间长是两件事；过期的连接观察可以显示 `stale`，但仍不证明任务失败。

## 4. 四类完成证据不互相推导

presence 单独返回：

- `model_reported_complete`：关联 session 成功或可信终止事件明确报告模型完成；未提供关联 session 时为 `null`。
- `session_exit_code`：仅关联 Agent 会话进程的退出码，不是项目测试命令的退出码。
- `test_verification:'not_inferred'`：presence 不从模型文字、任务状态或退出码推导项目测试结果；测试证据必须通过相应执行记录单独展示。
- `team_user_acceptance`：只反映队伍的用户验收状态，不能转义为每项任务或模型输出被验收。

`completed` 只表示有执行结束证据，不自动意味着测试通过、项目交付成功或用户验收。模型说已完成但进程失败时，可以同时返回 `state:'failed'` 与 `model_reported_complete:true`。

## 5. 验证范围

`tests/team-presentation.test.ts` 只使用合成快照、临时 SQLite 和无推理的配置对象：覆盖资源引用限制、CAS/事务/历史/数据库重开、Agent runtime hash 与会话 ID 不变、同 Agent 多任务隔离、断联/审批/依赖优先级、长任务新鲜度及完成证据分离。

没有真实 Agent 调用、远端连接、模型请求、角色资产读取或前端修改。该模块完成不等于角色素材已导入、动作已制作或前端展示已验收。
