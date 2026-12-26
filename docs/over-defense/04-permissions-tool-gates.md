# 04 权限、审批与工具闸门

> 适用范围：grant 和权限模式，原生审批通道，按工具名 allow/deny，工具重定向，子代理策略，以及团队和 Swarm 的权限。主要文件：
> - `packages/agent-host/src/`：`native-approval.ts`、`codex-permission-approval.ts`、`codex-native-permissions.ts`、`codex-permission-profiles.ts`、`swarm-controls.ts`、`native-tool-redirects.ts`、`subagent-policy.ts`、`runtime-bridge-gate.ts`，以及各 `*-runtime.ts` 里的权限回调
> - `packages/coordinator/src/`：`team-permissions.ts`、`codex-permission-state.ts`、`approval-clock.ts`
>
> 通用原则见 [README](README.md) 第 3 节。本模块最容易违反的是 G2（对自由文本做正则）、G4（在用户已授权的范围内重复确认）和 G6（deny 之后没有出路）。

## 1. 本模块的判据

- **用户选定的权限范围就是用户的决定。** grant、沙箱、profile、只读范围一旦选定，范围内的操作直接执行。拦截只用来守住这个范围的边界，不用来把用户的决定再问一遍。
- **判断依据只看结构化的标识。** 可以用的有：工具标识符、`kind`、已知的显示名、`TypeName`。标题里的参数、路径、用户输入里出现 `workflow`、`schedule`、`swarm`、`worktree` 这类词很正常，不能作为拦截依据。
- **没有副作用的工具不进授权通道。** 例如 `TodoWrite`。

## 2. 规则

### PM-1 在用户已选的范围内，不再二次确认
- 要求：在当前有效的授权范围内直接执行。仍然保留的是：只读范围、沙箱和 profile、规划模式、撤权。不再保留的是：确认弹窗和每次操作的审批。
- 反例：
  - ask/auto 模式下，文件修改、命令、浏览器、第三方 MCP、技能安装每次都要人工批准。
  - full_access 还要额外勾选 `full_access_confirmed`。
  - 会话页每 3 秒轮询一次审批状态。
- 兼容处理：
  - 旧字段 `full_access_confirmed`、`ask`、`approval_tools` 仍然能读。
  - 旧的审批账本和回执不删。
  - 旧的审批链接只打开记录页，不执行任何操作。
- 出处：`docs/EXECUTION_APPROVAL_REMOVAL_20261113.md`、`docs/NATIVE_AUTOMATIC_EXECUTION_20261113.md`。

### PM-2 按工具标识符匹配，不匹配标题和参数
- 要求：先取出工具标识符，再拿它去查集合。需要用正则匹配分隔段时，只对标识符本身做，分隔符里不含空白。
- 反例：`/(?:^|[\s_./:-])workflow(?:$|[\s_./:-])/` 对整个标题做匹配，结果 `Read /docs/workflow.md` 被 deny。
- 正例：`swarm-controls.ts` 的 `isNativeSwarmOrchestrationTool`。
  - 取标题的第一个词作为 identifier。
  - 先对全名和 identifier 做归一化，再查集合。
  - 只对 identifier 做分隔段正则。
  - 以 `mcp__` 或 `crossnode__` 开头的名字一律不当作原生工具。
- 残留风险见第 5 节第 1 条。

### PM-3 没有副作用的工具直接放行；有副作用的工具只认明确的 allow
- 正例：`native-approval.ts` 里：
  - `TodoWrite` 直接 allow，它没有文件、命令或网络副作用。
  - 其他工具带幂等键调用 `agent_native_approval`。只有 `status==='succeeded'` 且 `decision==='allow'` 才放行。回执缺失或未完成一律 deny。这属于安全钩子的 fail-closed，是正确的。
- `ExitPlanMode` 和 `AskUserQuestion` 也会被 deny，但 deny 的理由是“改走 Crossnode 的结构化通道”，不是“不允许”。消息里要写明该走哪条通道。

### PM-4 授权只给请求的那一部分，不顺手扩大
- 正例：`codex-permission-approval.ts` 在 allow 时原样返回请求的子集，`scope:'turn'`，忽略 `updatedInput`，不提升到 session。deny 时返回 `{permissions:{}}`。
- 反过来也一样：不要为了省事把策略统一设成最严。见 [03](03-provider-adapters.md) 的 PV-1。

### PM-5 力度跟着权限等级和变化方向走
- 权限提升只对后续任务生效，当前任务保留原来的 grant。权限收窄时，才停止受影响的活动任务。
- 判断“是否收窄”要比较执行权限本身（modes、`permission_mode` 的排序、命令 profile），不比较 job 标签。正例：`team-permissions.ts` 的 `teamPermissionNarrows`。`pending_effect` 只用于提示。
- 反例：旧版 `narrowTeamScope` 在执行型任务里把 full_access 降成 auto，导致完全访问的团队执行临时 `commands_exec` 时仍然产生审批。详见 `docs/TEAM_PERMISSION_EXECUTION.md`。

### PM-6 deny 必须给出路
- 要求：拦截消息要指向一个能用的替代方案，如替代工具及精确用法、上报通道、参数开关等。
- 正例：
  - `native-tool-redirects.ts`：原生工具被禁用，或模型幻觉出了别家的工具名时，返回对应的 Crossnode MCP 工具及用法，比如 `changes_apply` 要带 `expected_hash`。
  - Swarm worker 的交互提问被拒时，消息引导它“上报给 @coordinator”。

### PM-7 交互类拦截只作用于无人值守的角色
- 要求：只有 `unattended` 的 worker 会被拦下提问和规划模式工具。协调者和普通会话不受影响。
- Swarm 运行时的判定顺序（以 `grok-runtime.ts` 为例，minimax 和 zcode 结构相同）：
  1. 只读模式
  2. Swarm 编排工具
  3. unattended 角色的交互工具
  4. 子代理工具（仅当有效 `subagentPolicy==='off'`；2026-12-23 用户决定 Swarm worker 与 coordinator 一样遵循用户设置的 `subagent_policy`）
  5. `full_access` 放行
  6. unattended 角色默认 deny

  新增一层判定时先想清楚它应该插在哪里，并保证各 provider 的顺序一致。

### PM-8 清理历史上的错误授权，只撤销证据完整的那些
- 要求：只处理证据链完整的情况，即同时满足：
  - 用户先选过 full_access。
  - 任务和会话都已结束。
  - grant 是 auto。
  - 待批的都是未开始的 `commands_exec`。
  - 来源是 `agent_request`。
- 处理方式只是标记 `cancelled/permission_changed`。不批准、不执行、不重新派工，并记一条管理事件。
- 不处理的情况：状态未知、部分已执行、用户重新确认过。这些保持原状。

### PM-9 fail-closed 只用于安全钩子
- 下列情况应当 fail-closed，这是对的：
  - Antigravity 沙箱的策略文件读取异常。
  - 权限回执缺失。
  - grant 校验异常。
- 不要把这个口径套到兼容性判断上（摘要、版本、格式）。兼容性判断解析不了时，保持原来的判断。见 README 的 G7。
- 正例：Antigravity 的 `invoke_subagent` 整类拦截，但按 `TypeName` 精确放行 `image-generator`。详见 `docs/SWARM_COLLABORATION_DESIGN_20261201.md`。

### PM-10 限制撤掉以后，契约字段和文案要一起处理
- 审批底层已经失效后，`approval_tools`、强制勾选的 `acknowledge_p0_limits`、工具描述里“可能需要审批”之类的说法，都要改成兼容可读，但不再要求必填。
- 2026-12-13 核实：`acknowledge_p0_limits` 已经是 `z.boolean().optional()`。规则详见 [10-prompts-and-copy.md](10-prompts-and-copy.md)。

## 3. 必须保留的防线

- grant 绑定 workspace、session、token hash 和模式。`read_only` 不能被原生请求升级。出处：`docs/RESTRICTIONS_REVIEW.md` §1.1。
- 跨节点的项目操作必须走 Crossnode MCP。没有证据表明原生沙箱能隔离另一台机器上的命令。出处：`docs/RESTRICTIONS_REVIEW.md` §1.2、`docs/AGENT_NATIVE_CONTROLS.md`。
- 旧操作只能只读。可读范围限于：同一项目、同一会话、当前分支的祖先、`context_reset` 之后的操作。用户主动撤销的操作不可读。只读钩子不能转成 restore 或 approve。
- 扩展和 MCP 规则：deny 优先。规则引用了不存在的 ID 属于配置错误，不能静默忽略。遇到 `VERSION_CONFLICT` 时不能自动拿最新哈希重试。出处：`docs/EXTENSION_BACKEND.md`。
- Swarm 里只有协调者能向用户提问，worker 一律 `unattended:true`。Host 和厂商适配器两层都会硬拒。
- Swarm 成员禁用原生的编排、worktree、cron、schedule、内置 swarm 与自定义子代理工具（`define_subagent`），由 Crossnode Swarm MCP 作为唯一的跨成员控制面；用户 2026-12-23 决定：Swarm worker 的原生轻量 subagent 改为与 coordinator 一样遵循用户设置的 `subagent_policy`（`off` 禁、`balanced`/`aggressive` 放行），且 subagent 必须继承所属成员的只读、worktree 限写与 `unattended` 约束，不得越权。
- 用户 2026-12-24 决定：Swarm 成员可以继续指挥自己派生的 subagent。Claude 的 `SendMessage`、Antigravity 的 `send_message`/`manage_subagents` 只核对收件人是不是自己派生的，不再整类禁用；发给其他会话仍拒绝（会话串线保护）。Grok、MiniMax、ZCode、Pi 无法核对收件人，保持禁用。双向用例见 `tests/swarm-subagent-messages.test.ts` 和 `tests/swarm-host-mcp-guards.test.ts`。
- 用户 2026-12-24 决定：只有 `@coordinator` 能增减 Swarm 成员，worker 需要加人时用 `swarm_post` 提出拆分建议。
- Swarm 成员沿用主会话的扩展选择：用户在主会话关掉的 MCP/Skill，worker 也不能用（2026-12-24 修复，此前 worker 会绕过这个选择；2026-12-27 补齐禁用扩展时对 `swarm_member_sessions` 空闲进程的清理，且禁止 worker 调用 `skills_install`/`skills_install_cancel`）。
- 原生审批回执不完整时一律 deny（PM-3）。
- Swarm 权限收窄同步生效（2026-12-27）：所有成员（含 worker）的有效权限取 `min(成员权限, 主会话实时权限)`；主会话降权时立即撤销超权活跃成员的 grant 并停止其当前轮次，升权不打断当前任务；非 `full_access` 写 worker 关闭绕过型原生工具、统一走 Crossnode MCP；仅 `@coordinator`/Host 发的 `kind="brief"` 豁免防循环与唤醒预算。

## 4. 已修复案例

| 现象 | 原写法 | 修复 | 来源 |
|---|---|---|---|
| 运行中禁用项目 Skill 导致 MiniMax 整轮被停（2026-12-14） | `revokeInvalidExtensions`、运行检查和工具调用把整份快照失效当作执行权限丢失 | 只拒绝撤下的资源，下一轮刷新。继续验证快照完整性和拒绝规则，撤销已选 MCP 权限仍停止受影响轮次 | [扩展后端 §9](../EXTENSION_BACKEND.md)、`tests/extension-turn-fixes.test.ts` |
| 已选 ask/auto/full_access，每次操作仍要点批准 | 人工审批，外加 `full_access_confirmed` | 在授权范围内直接执行（PM-1） | `docs/EXECUTION_APPROVAL_REMOVAL_20261113.md` |
| 完全访问的团队执行命令时仍产生审批 | `narrowTeamScope` 把 full_access 降成 auto | 保留原审批模式，并清理历史错误授权（PM-5、PM-8） | `docs/TEAM_PERMISSION_EXECUTION.md` |
| `Read /docs/workflow.md` 被当成启动工作流而拦下 | 正则把空白当分隔符，匹配整个标题 | 只匹配标识符（PM-2） | 提交 `82c76e9`，`tests/step1-minimax-grok-zcode-gates.test.ts` |
| 纯路径标题（如 `/tmp/worktree/file.ts`）可能被判成编排工具（2026-12-27） | `isNativeSwarmOrchestrationTool` 对所有标识符跑分段正则 | 标识符像文件路径时跳过分段正则，保留 `native/workflow/run` 等真实编排工具拦截 | `tests/swarm-permission-boundaries.test.ts` |
| `ask`/`auto` 下 Swarm worker 在 Windows 跑不了单测、且只读编队无法切项目内可写（2026-12-27） | 权限硬压成 `full_access`/`read_only` 两档并给 `ask`/`auto` worker 强加 `workspace_jailed`（Windows 切 `workspace_sandbox`） | 成员直接继承主会话实时 `permission_mode`（`ask`/`auto`/`full_access`/`read_only`），非 `full_access` 写 worker 收紧原生工具走 MCP、外部文件写入硬拒并提示找 `@coordinator`、Windows 对齐主会话 `host_contained`；只读 worker 支持显式 `allow_external_read` 开关（默认关）；对 worker 隐藏不可用的 `browser_*` 与 `skills_install` | `tests/swarm-permission-boundaries.test.ts` |

## 5. 现存疑点和待决策

1. **标题只有路径、没有动词时，可能仍被误判（已修复，2026-12-27）。**
   - `isNativeSwarmOrchestrationTool` 现通过 `looksLikeFilePath(identifier)` 对文件路径形态跳过 `NATIVE_SWARM_ORCHESTRATION_SEGMENT_PATTERN`，同时保持 `native/workflow/run`、`workflow.run`、`cron.create`、`EnterWorktree` 等真实编排工具的拦截，双向用例见 `tests/swarm-permission-boundaries.test.ts`。
2. **重定向别名偏短。** `native-tool-redirects.ts` 里有 `task`、`search`、`patch` 这样的短别名。如果某个 provider 的真实工具恰好叫这个名字，就会被重定向。目前只是从别名表推断出来的，没有实测。新增别名时先查各家的工具清单。
3. **Swarm worker 的 `workspace_jailed` 与实时权限继承（2026-12-27 更新）。** 用户 2026-12-27 决定在安全前提下放宽：`workspace_full` 成员在主会话为 `ask`/`auto`/`full_access` 时直接继承主会话实时 `permission_mode` 且不再强加 `workspace_jailed`（Windows 随之与主会话一致走 `host_contained`，避免受限令牌破坏 `node --test`/管道/Git Bash；非 `full_access` 写 worker 通过 `mcp_only_native_tools` 关闭绕过型原生工具，外部文件写入在 Host 侧直接拒绝并提示找 `@coordinator`）。`read_only` 成员与主会话为 `read_only`/未知时仍保持 `workspace_jailed: true`；`read_only` worker 可在主会话允许外部读时通过 `swarm_spawn(allow_external_read: true)` 显式开启非敏感外部只读（默认关）。判断统一收口至 `isSwarmWorkerWorkspaceJailed` / `deriveSwarmMemberAccessScope`。

## 6. 测试要求

- 每条工具名规则都要有两组用例。
  - 放行组：参数或路径里含关键词。例如 `Read /docs/workflow.md`、`Read schedule.txt`、`Read /tmp/worktree/file.ts`，以及补上纯路径标题的情况。
  - 拦截组：真实的编排工具。例如 `workflow.run`、`cron.create daily`、`native/workflow/run`、`EnterWorktree example`。
  - 参考 `tests/step1-minimax-grok-zcode-gates.test.ts`。
- 权限变化要测两个方向：升权不打断当前任务，降权会停止受影响的任务。
- 审批相关的测试参考：`tests/no-execution-approval.test.ts`、`tests/native-automatic-approval.test.ts`、`tests/codex-permission-approval.test.ts`、`tests/multi-provider-subagent-policy.test.ts`。

## 7. 评审自查（本模块特有）

- [ ] 这个 deny 的依据是工具标识符或 `kind`，还是标题和参数文本？
- [ ] 用户已经选了这个权限范围，我是不是又问了一遍？
- [ ] deny 消息里有没有给出替代工具或上报通道？
- [ ] 这条拦截会不会影响到协调者或普通会话（本应只作用于 unattended worker）？
- [ ] 各 provider 的判定顺序是否一致？
- [ ] 这是安全钩子（应当 fail-closed），还是兼容性判断（应当保持原判断）？
