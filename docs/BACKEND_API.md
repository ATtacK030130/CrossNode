# Crossnode 后端接口 v1

2026-11-01 新增普通会话归档、两类会话归档分页，以及统一 `trash.list/count/clear`。普通主列表默认排除归档项；恢复删除保留归档状态；批量清空返回真实删除数、剩余数及跳过原因。已同步 SDK 与生成 Schema，前端接入参数、游标、通知和预览语义见 [归档与回收站接口](ARCHIVE_TRASH_API.md)。

2026-10-28 新增会话回收站：`conversations.list_deleted/restore` 与 `team_conversations.list_deleted/restore`。按删除时间分页，恢复只更新会话元数据，保留小队归档状态，并持久阻止历史审批触发自动续作，不重新启动 Agent 或任务。能力标记为 `features.conversation_recycle_bin`；完整版本、游标与幂等边界见 [会话与执行分离](CONVERSATIONS.md)。

2026-10-26 新增 7 个 `conversations.*` Owner 接口：空会话创建、消息发送、多轮执行归属、标题和设置、分页与取消。创建不签发授权或调用模型；发送时逐轮签发并继续使用 `sessions.*` 执行机制。完整契约与恢复边界见 [会话与执行分离](CONVERSATIONS.md)。

更新：2026-10-25（Asia/Shanghai）。这是**当前可运行实现**的接口说明；完整产品的未完成项见 `IMPLEMENTATION_STATUS.md`。UI 可以独立替换，不应直接操作 SQLite、SSH、令牌文件或 Agent 子进程。

## 1. 入口、鉴权与版本

本地 CLI 自动发现及 SSH 认证保存的新增 Owner 接口：`agent_profiles.discover`、`nodes.credentials.status/forget`、`connections.credentials.status/forget`；连接请求可显式选择 `remember_credentials`，后续无认证参数时复用匹配的本机密文。详见 [AGENT_DISCOVERY_AND_SSH_AUTH.md](AGENT_DISCOVERY_AND_SSH_AUTH.md)。Agent 账号/API 设置仍由原生环境维护。

管理入口为本机随机端口的 `http://127.0.0.1:<port>`，与 Agent 工具服务的端口分开。

- `POST /api/v1/rpc`：版本化管理调用。
- `GET /api/v1/schema`：运行时生成的参数 Schema。
- `GET /api/v1/events?project_id=<id>&after=<sequence>`：项目事件 SSE。
- `GET /api/v1/session-events?session_id=<id>&after=<sequence>`：会话事件 SSE，支持游标重连。
- `GET /api/v1/team-events?team_id=<id>&after=<sequence>`：团队事件 SSE，支持游标重连；同样要求 Owner 认证。
- 静态 OpenAPI：`packages/contracts/generated/openapi.json`。
- 参数契约：`packages/coordinator/src/contracts.ts`。
- 浏览器 SDK：`packages/client/src/index.ts`；返回类型：同目录 `types.ts`。

应用启动时写入私有 `state/workbench-launch.json`。其中一次性启动链接交换 `HttpOnly; SameSite=Strict` Cookie，然后重定向 `/`。Tauri 壳通过管道获得链接并自动完成交换。重启后旧 Cookie 失效。**前端不读取、存储或传递 Agent capability。**

默认桌面数据保存在 `%LOCALAPPDATA%/CrossnodeWorkstation/workbenches/<源码目录标识>`；旧 `.crossnode/workbench` 在完全退出旧实例后的默认启动中迁移。显式 `--config` 不受影响。应用数据与可注册的源码项目分离，SSH 凭据、原生 Agent 存储和 Host 状态的路径保护仍然生效。

所有 API 请求携带 `X-Crossnode-Control: 1`。写请求必须是同源 `Origin` 和 `Content-Type: application/json`。不开放跨域 CORS；开发前端应由同一个本地服务提供。管理 API 不可通过 Agent 隧道转发。

```json
{
  "api_version": "1",
  "request_id": "req_example_1",
  "method": "projects.list",
  "params": {}
}
```

成功响应：`{api_version, request_id, ok:true, data}`。错误响应：`{api_version, request_id, ok:false, error:{code,message}}`；鉴权和请求解析前的错误可能只有 `error`。调用 HTTP 200 不表示命令或模型任务成功，必须继续检查相应领域对象的 `status` 与退出码。

`request_id` 为 ASCII 字母、数字、`_`、`-`，长度 1–100。项目注册、命令注册、授权签发/撤销、审批、节点注册、任务变更、产物登记持久化去重。重复 ID 同内容返回原结果；不同内容返回 `IDEMPOTENCY_CONFLICT`。未记录最终结果的管理请求返回 `STATE_UNKNOWN`，应读取实际状态核对。SSH 连接是瞬态操作，不保存密码，也不做持久化自动重放。

`projects.register` 在创建或恢复项目 Host 之前的目录、存储边界与身份校验失败返回 `outcome: rejected`，前端可修改后提交新请求。开始创建或恢复之后的失败仍按实际结果处理，不能仅凭错误码判为未执行；旧版未确认记录也不自动改判或重放。

工具副作用使用 `arguments.idempotency_key`；模型会话使用 `idempotency_key` 和 `id`。同一次用户意图在网络失败后保留原键。SDK 不自动重试副作用，并在 `TRANSPORT_UNKNOWN` 异常中保留 `requestId`。

## 2. 管理方法（288 个）

2026-10-25 反馈修复新增：`verifications.run/get/list`、`characters.import/get/list/archive`、`events.state`、`teams.reviews`。同时补齐团队/会话事件尾页、操作筛选、审批关联、活动时间、验收说明、SDK HTTP 错误及事件纪元。完整字段和接入示例见 [BACKEND_FEEDBACK_FIXES](BACKEND_FEEDBACK_FIXES.md)。Owner 固定命令不再次进入 Agent 待审批队列，Agent 仍按其授权策略审批。

新增 24 个 `teams.*` 和 4 个 `appearances.*` 方法，支持任务团队、手动主管、依赖队列、消息/报告、用户验收、未知恢复和角色绑定。完整参数、状态与 SDK 示例见 [TASK_TEAMS_BACKEND](TASK_TEAMS_BACKEND.md) 与 [TEAM_PRESENTATION](TEAM_PRESENTATION.md)。角色引用不加载素材或改变 Agent 运行配置；创建团队不启动模型。

新增原生配置与非推理诊断见 [NATIVE_AGENT_CONFIGURATION](NATIVE_AGENT_CONFIGURATION.md)；新增 14 个扩展/绑定/探测接口、版本化 Skill 资源与 MCP 调用流程见 [EXTENSION_BACKEND](EXTENSION_BACKEND.md)。这些接口不要求接管模型账号，也不代表前端配置页面已经实现。

新增事件入口：`GET /api/v1/system-events?after=<seq>`、`GET /api/v1/connection-events?after=<seq>&connection_id=<可选>`。两者与项目/会话事件相同，要求 Owner Cookie 和 `X-Crossnode-Control: 1`；SDK 对应 `managementEvents`、`connectionEvents`。连接事件历史被淘汰时，`reset` 帧会告知 `history.truncated`、推进游标，随后续接保留事件。OpenAPI 已包含这两条路径。

下表为字段概览，严格字段、默认值、长度及上限以生成 Schema 为准。

| 方法                       | 主要参数                                                                                                                                        | 返回/行为                                                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `system.capabilities`      | 无                                                                                                                                              | 接口 Schema、已实现能力、验收范围和限制                                                                                 |
| `agent_profiles.create`    | `id,name,node_id,provider,executable?,executable_args?,model?,reasoning_effort?,web_search?,max_turns?,environment_keys?,dsh?`                  | 持久运行档案，provider 为 claude/codex/dsh；不包含凭据值，不签发项目授权                                                |
| `agent_profiles.list/get`  | `include_archived?` / `id`                                                                                                                      | 查询档案及 revision；归档默认不列出                                                                                     |
| `agent_profiles.update`    | `id,expected_revision,profile`                                                                                                                  | 全量配置更新，历史不可变；不重启或修改现有会话                                                                          |
| `agent_profiles.archive`   | `id,expected_revision`                                                                                                                          | 归档并保留身份和历史；不撤销运行中任务                                                                                  |
| `agent_profiles.delete`    | `id,expected_revision`                                                                                                                          | 永久删除已归档档案（未归档报 `AGENT_PROFILE_NOT_ARCHIVED`）；ID 不可复用，历史会话仍可读取其冻结配置                     |
| `agent_profiles.history`   | `id,limit?`                                                                                                                                     | 最近配置版本，最多 100 项                                                                                               |
| `agent_profiles.preview`   | `id`                                                                                                                                            | 纯配置展开、runtime_hash 和来源；不启动模型，不读取凭据                                                                 |
| `agent_profiles.probe`     | `id`                                                                                                                                            | 有界 `--version` 检查，返回版本及 stale；不证明登录/工具/图片可用；远端环境变量未检查会明确标记                         |
| `agent_profiles.diagnose`  | `id`                                                                                                                                            | 实际执行用户、HOME 来源、环境变量存在性、原生配置摘要与认证状态；不创建模型回合、不导出凭据，原生账号存在不等于模型可用 |
| `system.events`            | `after, limit, latest`                                                                                                                          | 最近一页或按游标前进；返回始终按序号递增                                                                                |
| `pending.summary`          | 无                                                                                                                                              | 跨项目审批及待对账计数；只读关闭项目的数据库，不启动 Host；不可读项目返回 null、error，complete=false                   |
| `operations.lookup`        | `project_id, grant_id, idempotency_key, request_hash?`                                                                                          | 所有者查指定项目/凭证的原操作；项目须已打开，不重放；Agent 工具仍只查本凭证                                             |
| `connection_service.start` | 无                                                                                                                                              | 用当前系统用户启动内置本机服务，并验证命名管道已就绪；复用在运行实例                                                    |
| `connections.update`       | `id, expected_revision, profile, confirm_identity_change?`                                                                                      | 仅停止状态可改；固定 Host/凭证/协调锁绑定；身份改变须显式确认；Owner request_id 持久化去重                              |
| `connections.archive`      | `id, expected_revision`                                                                                                                         | 停止后归档，列表不再显示，历史及 ID 保留；不能启动/续期，不自动吊销凭证                                                 |
| `projects.list`            | 无                                                                                                                                              | 当前登记项目的 ID、名称、真实目录、节点和打开状态；已移除项目不列出                                                     |
| `projects.get`             | `project_id`                                                                                                                                    | 项目详情元数据；不会打开 Host                                                                                           |
| `projects.register`        | `id, name, root`                                                                                                                                | 注册现有绝对目录；不修改项目内容                                                                                        |
| `projects.open`            | `project_id`                                                                                                                                    | 打开独立 Host，返回项目快照                                                                                             |
| `projects.remove`          | `project_id`                                                                                                                                    | 从项目列表移除并清理运行时；保留文件和历史，再次登记同一文件夹恢复原项目；有运行任务时拒绝                               |
| `projects.inspect`         | `project_id`                                                                                                                                    | 已打开项目的状态快照；关闭时返回 PROJECT_CLOSED，不隐式打开                                                             |
| `projects.rules`           | `project_id, path?`                                                                                                                             | 根目录到目标父目录的 AGENTS/CLAUDE 规则及来源                                                                           |
| `commands.list`            | `project_id`                                                                                                                                    | 登记的固定执行文件/参数/超时/输出上限                                                                                   |
| `commands.register`        | `project_id, profile`                                                                                                                           | 新 ID 登记，不就地改变已授权配置                                                                                        |
| `grants.list`              | `project_id`                                                                                                                                    | 会话范围、到期、撤销状态；不返回令牌                                                                                    |
| `grants.issue`             | `project_id, session_id, modes, command_profiles?, browser_ids?, artifact_ids?, visual_origins?, approval_tools?, ttl_seconds?`                 | 短期授权和私有 Bridge 配置文件引用；图片/浏览器/网站分别授权                                                            |
| `grants.revoke`            | `project_id, grant_id`                                                                                                                          | 即时拒绝后续工具请求                                                                                                    |
| `approvals.list`           | `project_id`                                                                                                                                    | 遮罩摘要、session_id、execution_node_id、agent_node_id、时间与策略指纹                                                  |
| `approvals.get`            | `project_id, operation_id, reveal_content?`                                                                                                     | 默认遮罩；显式 reveal_content:true 返回原始待执行内容并记录访问事件                                                     |
| `approvals.decide`         | `project_id, operation_id, approved, note`                                                                                                      | 批准/拒绝已存在请求；批准前复核授权和文件版本                                                                           |
| `tools.invoke`             | `project_id, request`                                                                                                                           | 本地用户调用受控工具；写操作仍受冲突和未知状态约束                                                                      |
| `operations.list`          | `project_id, limit?`                                                                                                                            | 优先返回未决项，再按时间返回记录；默认 100，最大 1000                                                                   |
| `operations.get`           | `project_id, operation_id`                                                                                                                      | 按 ID 获取完整操作及核对信息，不受列表窗口限制                                                                          |
| `operations.page`          | `project_id, before?, limit?`                                                                                                                   | 按稳定游标降序分页，返回 operations 和 next_cursor；无 1000 条总上限                                                    |
| `nodes.remove`             | `node_id`                                                                                                                                       | 移除已断开且无活动会话的本地登记；保留历史，不删远端文件，旧 ID 退休                                                    |
| `operations.inspect`       | `project_id, operation_id`                                                                                                                      | 前/后/当前 hash、差异、核对指纹                                                                                         |
| `operations.reconcile`     | `project_id, operation_id, inspection_hash, note?, acknowledge_external_effects:true, decision:"keep_current"`                                  | 保留当前文件，记录人工核对，解除该项写入封锁                                                                            |
| `events.list`              | `project_id, after?, limit?`                                                                                                                    | 项目事件，序号单调递增                                                                                                  |
| `git.status`               | `project_id`                                                                                                                                    | 过滤敏感路径的 Git 状态；保留 staged/unstaged 标志                                                                      |
| `git.diff`                 | `project_id, path?, staged?`                                                                                                                    | 禁止外部 diff/textconv；仅项目内允许的路径                                                                              |
| `nodes.list`               | 无                                                                                                                                              | 节点资料和当前 SSH 连接状态                                                                                             |
| `nodes.register`           | `id, name, host, port?, username, host_key_sha256, remote_root, remote_node?, remote_claude, remote_codex?, private_key_file?, execution_user?` | 固定主机密钥；登记本地私钥引用或临时密码认证方式                                                                        |
| `nodes.update`             | `node_id, expected_revision, confirm_identity_change?,` 及完整节点配置（不含 `id`）                                                             | 同 ID 编辑；名称可在线修改，连接配置要求断开且无活动会话；身份变化需确认                                                |
| `nodes.history`            | `node_id, limit?`                                                                                                                               | 最近配置版本与变更字段，默认 20、最多 100 条；不返回私钥路径或内容                                                      |
| `nodes.connect`            | `node_id, credentials?`                                                                                                                         | `credentials.password/passphrase` 仅本次连接使用                                                                        |
| `nodes.disconnect`         | `node_id`                                                                                                                                       | 断开；受影响运行会话变 unknown，并撤销本地授权                                                                          |
| `sessions.create`          | 见下一节                                                                                                                                        | 异步模型会话，重复意图不重跑                                                                                            |
| `sessions.list`            | `project_id?`                                                                                                                                   | 最近会话，不回传完整原始提示词                                                                                          |
| `sessions.get`             | `session_id`                                                                                                                                    | 会话状态、原生会话 ID、实际执行位置与操作收据                                                                           |
| `sessions.cancel`          | `session_id`                                                                                                                                    | 仅取消持有活跃句柄的会话，立即撤销工具授权                                                                              |
| `sessions.events`          | `session_id, after?, limit?, latest?, exclude_kinds?, stream_events?, exclude_subagents?`                                                                                                                    | 原生事件及归一化事件，按游标分页                                                                                        |
| `tasks.create`             | `id, project_id, title, description?`                                                                                                           | 创建任务，revision=1                                                                                                    |
| `tasks.list`               | `project_id`                                                                                                                                    | 项目任务                                                                                                                |
| `tasks.get`                | `task_id`                                                                                                                                       | 任务、关联会话、交接包                                                                                                  |
| `tasks.link_session`       | `task_id, session_id, role`                                                                                                                     | 角色 builder/reviewer/tester，必须同项目                                                                                |
| `tasks.handoff`            | `id, project_id, task_id, source_session_id, summary, operation_ids, risks?`                                                                    | 验证来源会话和操作归属，冻结操作证据副本                                                                                |
| `tasks.review`             | `task_id, expected_revision, accepted, note`                                                                                                    | 用户验收；拒绝过期 revision；模型不能自行验收                                                                           |
| `artifacts.register`       | `project_id, path`                                                                                                                              | 保存允许的 UTF-8 项目文件快照（≤2 MiB）                                                                                 |
| `artifacts.import_image`   | `project_id,label,mime_type:"image/png",image_base64`                                                                                           | 旧视觉工具入口；Owner 显式导入完整 PNG，每张≤1 MiB；校验编码、PNG/CRC、hash，不自动授权给 Agent                         |
| `artifacts.import_file`    | `project_id,name,mime_type,data_base64`                                                                                                           | 普通文件和对话图片入口；单文件≤20 MiB，保留 PNG/JPEG/WebP/GIF 类型，不自动授权给 Agent                                  |
| `artifacts.list`           | `project_id`                                                                                                                                    | 产物元数据和 hash                                                                                                       |
| `artifacts.read`           | `project_id, artifact_id, offset?, limit?`                                                                                                      | 校验 hash，返回 base64 字节片段；单次≤256 KiB                                                                           |

### 开发服务、工作树、浏览器与维护接口

| 方法                   | 主要参数                                                            | 返回/行为                                                                            |
| ---------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `services.register`    | `project_id, id, profile_id, url, max_duration_ms?`                 | 固定命令登记为开发服务，URL 仅允许显式端口的 127.0.0.1 HTTP                          |
| `services.list`        | `project_id`                                                        | 服务、关联操作、实时输出                                                             |
| `services.start`       | `project_id, service_id, idempotency_key`                           | 新建可取消操作，最长 24 小时；同键不重复启动                                         |
| `services.stop`        | `project_id, service_id`                                            | 取消持有的服务进程树，返回更新状态                                                   |
| `services.health`      | `project_id, service_id`                                            | 3 秒内请求回环服务，不跟随重定向                                                     |
| `workspaces.list`      | `project_id`                                                        | 托管工作树记录                                                                       |
| `workspaces.create`    | `project_id, id, root, ref?`                                        | 在新独立目录创建 detached worktree，默认 HEAD；不包含原目录未提交改动                |
| `workspaces.compare`   | `project_id, workspace_id, paths`                                   | 比较 base/current/source，最多 10 个 UTF-8 文件；返回冲突与 inspection_hash          |
| `workspaces.integrate` | 上述 ID/paths + `inspection_hash, idempotency_key`                  | 通过既有条件写入通道整合已审阅版本，保留前版本；拒绝独立改动冲突                     |
| `browsers.create`      | `project_id, id, service_id, channel?, width?, height?`             | 新建独立无头 Edge/Chrome，不连接日常登录浏览器                                       |
| `browsers.list`        | `project_id`                                                        | 当前活跃浏览器，不从旧 PID 恢复                                                      |
| `browsers.snapshot`    | `project_id, browser_id`                                            | 页面标题、文本、控件信息和执行节点                                                   |
| `browsers.navigate`    | `project_id, browser_id, url, idempotency_key`                      | 仅服务同源导航，返回 operation 收据                                                  |
| `browsers.action`      | `project_id, browser_id, action, selector, value?, idempotency_key` | 单元素 click/fill/select/press，返回 operation 收据                                  |
| `browsers.screenshot`  | `project_id, browser_id`                                            | viewport PNG 产物，最大 8 MiB                                                        |
| `browsers.events`      | `project_id, browser_id, after?`                                    | 请求状态、页面错误、操作记录；保留最近 300 项并标明丢失                              |
| `browsers.close`       | `project_id, browser_id`                                            | 关闭所属临时浏览器                                                                   |
| `system.diagnostics`   | 无                                                                  | 运行时版本、SQLite quick_check、计数与未决项目，不含日志内容和凭据                   |
| `backups.list`         | 无                                                                  | 状态备份清单和指纹                                                                   |
| `backups.create`       | 无                                                                  | 暂停副作用并备份全部项目状态数据库及产物；要求无会话/服务/浏览器运行                 |
| `backups.restore`      | `backup_id, destination`                                            | 校验 manifest 与每个文件，恢复到全新目录，返回 host.json；不自动启动，旧授权全部撤销 |

开发服务与短命令使用独立执行槽，因此服务运行时可编辑/测试项目；它仍以当前 OS 用户权限执行。工作树创建要求登记的是 Git 根目录，当前拒绝自定义 checkout filter。整合是按已审阅文本文件的条件写入，不是 Git commit/cherry-pick，也不自动处理删除、二进制和三方冲突。

浏览器仅接受已登记服务的同源网络请求，阻止服务工作线程、下载和弹窗；这属于应用路由限制，不是完整网络沙箱。动作超时可能已经生效，记录为 unknown 并封锁重试，必须先检查页面和核对操作。

状态备份包含原始提示/事件、文件前版本和产物等私有历史；**不备份当前项目目录、不包含 capability token 或模型登录**。恢复后仍引用原项目位置，启动前先停掉旧 Host；它不是项目源码备份或跨机器自动迁移。未验证备份加密、磁盘满和断电矩阵。

## 3. 一次完整会话

1. `projects.register/open`，记录 `project_id`。
2. `commands.register`，登记用户选定的绝对执行文件、固定 argv、超时和输出上限。
3. 为即将创建的**同名会话**调用 `grants.issue`。默认所有修改/恢复/命令启动都需要本地用户审批；无 UI 审批处理器时不要启用此类任务。
4. 远端运行先 `nodes.register/connect`。主机指纹必须来自已验证来源；不支持跳过校验。
5. 调用 `sessions.create`，订阅 `sessions.events` 并查询状态。
6. 审批列表先展示遮罩摘要。用户主动展开时调用 `approvals.get(reveal_content:true)`，文件正文再交给 `changes_preview` 检查。界面要求展开文件差异后才能批准写入。Bridge 会保持调用等待本地决定（默认最多 5 分钟），不把审批权交给模型。
7. 收到终态后核对 `project_operations`。模型会话成功只表示原生 turn 完成，不能代替测试退出码或用户验收。

```ts
import { CrossnodeClient } from './packages/client/src/index';
const api = new CrossnodeClient();
const sessionId = crypto.randomUUID();
const grant = await api.call('grants.issue', {
  project_id: 'my-project',
  session_id: sessionId,
  modes: ['read', 'edit', 'execute'],
  command_profiles: ['test'],
});
const session = await api.call('sessions.create', {
  id: sessionId,
  project_id: 'my-project',
  node_id: 'us-server',
  grant_id: grant.id,
  provider: 'claude',
  prompt: '实现需求并调用本地 test 配置，返回操作证据。',
  timeout_ms: null,
  auto_renew_grant: true,
  idle_warning_ms: 900000,
  idempotency_key: crypto.randomUUID(),
});
```

旧显式启动分支的 `node_id:"local"` 要求绝对 `local_executable`；Windows npm 包装器可以指定真正的 Node executable 和固定 `local_executable_args`。该分支支持 `claude | codex`；`dsh` 必须选用上述 Agent 档案分支，不能绕过受控配置。`model` 省略时使用现有运行节点配置，后端不宣称某个模型必然可用。模型登录留在运行节点原工具中，工作站不复制它。

### 长任务运行策略

- 新委派页默认显式发送 `timeout_ms:null`，不设会话总时长，完成或手动取消结束。可以自定义正整数毫秒上限（至少1000），不再限制60分钟；计时器分段等待，超大数值不会溢出为立即终止。旧调用省略该字段仍按600000毫秒处理，保留历史幂等键的规范化哈希。
- `idle_warning_ms` 默认900000（15分钟），`null`关闭。它只发出 `session.inactivity_warning` 并在详情提醒，不自动终止。模型输出/工具事件计为活动；等待审批和正在运行的工具暂停提醒计时。最近活动时间不会因为持续等待而伪造新进展。
- `auto_renew_grant:true` 由 Owner 显式选择，只维持本次托管会话的原权限。Host 使用内存中的5分钟滚动租约，剩余不超过150秒时由活动会话刷新。原 grant、原期限及审批策略哈希不变，已有待审批请求仍可执行。固定期限的独立授权不自动延长。
- 有效租约过期不回退原期限、不自动复活。结束、取消、断线、Host关闭均撤销；无敏感内容的持久托管标记保证 Host 异常重启后也先撤销遗留托管凭证。授权范围或命令定义变化会阻止续期。
- `grants.list` 返回有效 `expires_at`、`original_expires_at`、`session_managed`；`sessions.get` 返回 `run_policy`、`runtime`（最近活动、无活动提醒、待审批、工具运行、有效授权到期）。结束结果以 `stop_reason` 区分 timeout/cancelled/grant_expired/grant_revoked/disconnected/host_closed 等原因。
- 本策略针对会话总时长。单次命令、网络请求、审批等待和事件输出预算仍遵循各自限制；不等于无限资源。运行中的旧会话不会被静默修改策略。

浏览器和产物必须在 `grants.issue` 中显式指定 `browser_ids`、`artifact_ids`。公开网站视觉研究需要额外的 `visual_origins`（最多 8 个公开 HTTPS 来源）；默认空列表。浏览器观察要求 read，动作/导航要求 execute；默认审批工具集包括浏览器动作和导航。Agent 无权创建浏览器、授予资源、签发授权或验收任务。

`resume_from` 必须是同项目、同节点、同厂商且结果已知的旧会话。复用原运行目录，使用新的会话 ID、授权和输入文件，防止覆盖其他回合。旧版没有记录运行目录的会话拒绝自动恢复。

远端会话在独立 0700 目录运行，动态创建回环反向转发，SFTP 传输打包程序与短期工具配置；需要跨用户执行时使用登记的普通用户。正常结束删除本次远端 token/input，关闭转发，撤销并删除本地会话 token。断网时**不能保证远端文件已删除**，事件记录清理失败，本地授权立即失效。重连不会自动重放模型任务。

## 4. 状态与事件

| 对象      | 状态                                                                                                 |
| --------- | ---------------------------------------------------------------------------------------------------- |
| Operation | accepted → awaiting_approval / running → succeeded / failed / denied / cancelled / partial / unknown |
| Session   | accepted → preparing → running → succeeded / failed / cancelled / unknown；取消中为 cancelling       |
| Task      | open → in_progress → review_required → accepted / changes_requested                                  |

`partial/unknown` 会封锁工作区新写入和命令；读取仍可用。人工核对不会把历史结果改为成功，也不会重放命令。文件变化后旧 `inspection_hash` 被拒绝。只有 `keep_current` 已实现；自动三方合并恢复未实现。

项目 SSE 使用 `id:<sequence>`、`event:operation`、`data:<JSON>`，事件含 grant_id。会话 SSE 使用 `event:session`，由 `client.sessionEvents(sessionId, after, signal, onOpen?)` 读取。请用 SDK 的 Fetch 流携带自定义请求头。重连时以 `after` 续读；前端在断流时通过 `sessions.events` 补查后重连。服务端每 250ms 检查持久事件，处理断开与背压。

### 2026-10-24 契约修复补充

- 授权列表和快照包含 command_profiles、approval_tools、browser_ids、artifact_ids，不含令牌。
- 管理端 tools.invoke 的 commands_output、commands_status、changes_get、operations_get 可查询当前项目所有会话操作；Agent HTTP/MCP 仍限制到自身 grant。commands_output 返回 UTF-16 游标分页。
- 快照及操作列表省略 stdout/stderr，提供 output_omitted；快照还提供 operations_has_more。完整输出用 commands_output，完整结果用 operations.get。
- 状态/列表/快照/输出查询绕过耗时管理写队列；变更和生命周期仍串行。关闭项目的运行时接口返回 PROJECT_CLOSED，须显式 projects.open。备份仍可能为采集状态打开登记项目。
- Git 管理与 Agent 接口返回实际节点 ID；SDK 补齐 entries、omitted_paths、format；工作树/备份列表转为明确 DTO，所有管理方法均有返回类型。
- 审批遮罩不是加密存储：执行所需原始请求仍在本地状态库，备份可能包含请求及文件前版本。浏览器动作结果遮罩与输入值完全相同的字符串，不保证页面变换、截图、模型或命令输出自动脱敏。
- 静态服务器支持构建目录内受限类型的字体/图片，拒绝穿越、源码映射和越界链接；构建器可输出 assets。CSP 允许同源字体及 data/blob 图片，脚本和连接仍限同源。

关键错误：`AUTH_REQUIRED`、`SCOPE_DENIED`、`GRANT_REVOKED`、`GRANT_EXPIRED`、`VERSION_CONFLICT`、`IDEMPOTENCY_CONFLICT`、`BUSY`、`STATE_UNKNOWN`、`TRANSPORT_UNKNOWN`、`APPROVAL_TIMEOUT`、`PATH_UNSUPPORTED`、`OUTPUT_LIMIT`。

## 5. Agent 工具（35 个）

新增团队工具：`team_status`、`team_assign`、`team_messages`、`team_message`、`team_report`、`team_request_review`、`team_cancel_job`、`team_job_evidence`。工具只在已绑定团队 Job 的活动会话中可用，主管控制操作额外核验当前任期；工具不能扩大 Owner 已给的权限。证据接口只提供有界操作元数据，不返回其他 Job 的原始日志和提示。

工具 HTTP 协议仍为 `0.1`，通过 MCP 或 Codex dynamic tools 提供：

`workspace_info`、`files_list`、`files_read`、`files_search`、`changes_preview`、`changes_apply`、`changes_restore`、`changes_get`、`commands_start`、`commands_cancel`、`commands_status`、`commands_output`、`operations_get`、`operations_lookup`、`events_list`、`git_status`、`git_diff`、`rules_read`。

新增 `extensions_list`、`skills_read`、`mcp_call`。三者只访问当前会话绑定的扩展；第三方 MCP 始终要求 execute 权限、工具白名单与策略规定的审批，使用原有操作记录和幂等键。Skill 资源不会自动执行。MCP 返回的 PNG 图片通过已验证的图像块交付，其他媒体类型不保证原生渲染。

`operations_lookup({idempotency_key})` 只查询当前 grant 的持久化操作，返回 found、operation、automatic_replay:false，不会重放副作用。用于断线发生在“请求发出但未收到 operation_id”的窗口；未知/部分结果仍需人工核对。

## 托管连接接口

新增 `connection_service.status/stop` 与 `connections.register/list/get/start/retry/stop/revoke/renew/lookup/events`，均为本地 Owner 管理权限，不注册成 Agent 工具。前端通过现有 CrossnodeClient 调用，有完整 RpcData、Schema 和 OpenAPI；服务使用独立本地命名管道，不增加公网 HTTP 入口。

`connection_service.status` 未启动时返回 unavailable；其他操作返回 SERVICE_UNAVAILABLE。连接状态包括 Host、SSH、隧道、MCP、grant 分层健康、worker_pid、heartbeat_stale、available、重试计划、期限提醒与未决操作数。`connections.renew` 必须显式提交修订号、到期时间及请求 ID；`connections.revoke` 将原 grant 永久撤销。

具体字段、状态机、启动管理与故障恢复见 [连接服务说明](CONNECTION_SERVICE.md)。现有节点 connect/disconnect 及会话流程保留原语义；托管入口显式取得独立 Host/项目连接所有权，不会自动接管正在运行的 Host。

资源工具：`browser_snapshot`、`browser_navigate`、`browser_action`、`browser_screenshot`、`artifacts_read`。浏览器动作/导航有独立幂等键；截图只读取本次授权浏览器刚生成的完整 PNG（≤1 MiB），转换为真正图片块，不扩大任意 `artifacts_read` 权限。大图明确拒绝并要求减小视口，不再把首段 base64 当作完整图像。

`visual_capture` 是独立的公开网页视觉工具，按 `url,width,height,scroll_y,color_scheme,hover_selector?,frame_offsets_ms` 调用。只有授权 `visual_origins` 中的 HTTPS 来源可访问；使用本机隔离 Edge、无用户登录态、不允许未授权来源请求与 WebSocket、限制视口/帧数/单帧大小。MCP `content` 返回真正的 `image/png` 块，Codex 动态工具返回 `inputImage/imageUrl`；文字/结构化结果仅保留页面标题、视口、计算后的字体/颜色样本与帧 hash，不重复包含 base64。它用于参考网站视觉研究；现有 `browsers.*` 仍负责已登记本地服务的交互验收。短时间帧可观察局部动效，但不是视频或完整动效验收。

`sessions.create` 现在同时接受旧的显式 provider/node 参数，或新的 `agent_profile_id + expected_profile_revision` 分支；档案分支不能再覆盖节点、程序或模型。两种分支均可附带 `attachments:[{artifact_id}]`（最多1500项），每项必须属于当前项目并位于本次 grant 的 `artifact_ids`。图片限制按 Agent profile 返回：DSH 原生最多20张，Codex最多1500张，Claude API按保守的100张、单张10 MiB、标准请求32 MiB处理；实际还受Crossnode单文件20 MiB、消息图片合计50 MiB和附件总数1500的传输上限约束。图像在启动前校验，以 Agent 原生图片格式发送，私有临时输入文件在运行后清理；会话 API 和事件不保存图片正文。原图作为显式产物保存在本机，原生 Agent 自身可能保留图片历史，不等于图像从未发送到模型服务。详见 [Agent 配置说明](AGENT_CONFIGURATION.md)。

工具授权在 Host 强制执行。命令输出游标单位是 UTF-16 code units，产物分页单位是 bytes；不能混用。文件工具目前只支持有限大小 UTF-8 文本。Git 结果会报告省略路径，diff 单次最多 64 个允许路径，不能将省略当成没有改动。

## 6. 当前边界

此前已通过真实远端 Claude → Windows 闭环。Codex app-server 握手、动态工具注册、图片输入/结果和模拟工具回调通过；上次真实模型请求遇到通道额度限制，本轮未重测模型。DSH 此前通过真实本机 SDK/MCP 无模型启动，真实模型及远端 DSH 仍未验收。当前已提供原生配置引用、非推理诊断、统一扩展库、Skills 资源与本机托管 MCP 后端及 SDK；原生 Skill 安装器、远端 MCP 连接器托管、目录级授权、OS 沙箱和统一人工提问仍未实现。前端配置页面由 Claude 单独接入。

发现/搜索已支持根目录与嵌套 `.gitignore`、`.crossnodeignore`、否定模式和父目录排除。忽略规则用于发现过滤，不是读取权限：显式读取仍由独立敏感路径/工作区策略决定。当前不读取用户全局 Git excludes 或 `.git/info/exclude`，跟踪文件仍按发现规则过滤。

当前 Host/Coordinator 仍是 TypeScript + SQLite；Windows 进程和状态锁用 Rust 原生辅助程序。Job Object 管理进程树，不是文件/网络权限沙箱。文件原生句柄替换、mTLS、自动三方合并、日志保留/脱敏策略、备份故障矩阵和安装更新仍待实施。不得用前端假状态掩盖这些缺口。

协议来源：[Codex app-server](https://learn.chatgpt.com/docs/app-server)、[Codex 配置](https://learn.chatgpt.com/docs/config-file/config-reference)、[Windows Job Object](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)。运行时 Schema 与固定版本实测结果共同构成当前兼容范围。

2026-10-27：新增 `teams.interject/interjections`，成员确认、处理报告和主管确认工具；`teams.messages` 支持成员过滤和历史分页，`teams.send` 原子保存用户消息。见 [TEAM_INTERJECTIONS](TEAM_INTERJECTIONS.md)。
