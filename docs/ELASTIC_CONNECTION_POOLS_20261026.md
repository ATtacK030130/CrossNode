# 弹性连接池与多项目执行调度

## 已实现

- 任务选择已登记节点后，服务自动复用连接；未连接时使用本机已保存的认证建立 SSH。手动断开的节点不会被后台任务自动重连，该意图跨重启保留。认证失效、指纹变化仍返回明确错误。
- 同一 Owner 后端内，同一节点的多个项目与会话共用 SSH 池；连接服务的多个桥接 worker 则通过 supervisor 共享服务器池，不再各自持有一套 SSH 登录。
- 池在通道不足时增加连接，空闲后缩减；握手计入上限。降低上限时等待已有操作结束，不杀正在执行的命令。
- 控制和文件传输优先使用各自的连接；达到总上限后允许借用空闲通道。所有通道均受限，遥测也不例外。
- 任务执行独立受全局、节点、节点内 provider、项目及 Agent 运行实例限额约束。按项目轮转，支持多个团队；项目写入串行和未决操作围栏继续生效。
- 本机与远端 CPU、内存采样用于暂停新任务启动；运行中的任务继续。新启动且尚未体现在采样中的会话预留估算内存。过期或缺失采样回退到配置的并发限制。
- 排队期间继续检查授权有效性；取消、撤销和关闭项目后不启动模型。断线或进程重启不自动重放 prompt、文件写入或命令。

## 默认值

| 项目 | 默认 |
| --- | --- |
| 每个池 SSH 上限 | 3，可配置 1–8 |
| 每条连接租用通道上限 | 8，可配置 1–32 |
| 空闲保留连接数 | 1；仅保留，不主动预热 |
| 空闲缩容时间 | 60 秒 |
| 传输请求等待上限 | 30 秒；超时不重放操作 |
| Agent 全局并发 | 4 |
| 每节点 / 节点内 provider / 每项目并发 | 各 2 |
| 单个 Agent 档案运行实例 | 1 |
| Agent 等待队列上限 | 256；无固定排队时长，仍受授权约束 |
| 启动暂停阈值 | CPU ≥ 95%；保留 256 MiB，加每个未采样启动 512 MiB 估算 |

SSH 数量与 Agent 数量是两项独立配置。3 条连接不是只能运行 3 个 Agent，也不代表模型提供商允许对应的请求量。

## Owner API / SDK

调用 `client.call(method, params)`；采用既有 Owner Cookie、请求编号和错误结果分类。配置时先读取当前策略，修改后连同 `expected_revision` 提交。省略的策略字段会使用默认值，不能把部分对象当作 patch。

| 方法 | 参数 / 用途 |
| --- | --- |
| `nodes.ensure` | `{node_id}`，复用或自动连接已登记节点 |
| `nodes.pool.get` | `{node_id}`，策略、修订号、连接/握手/通道/排队数量及手动停止状态 |
| `nodes.pool.configure` | `{node_id, expected_revision, policy}`，Owner 节点池策略 |
| `connection_service.pools` | `{}`，服务池、服务器身份和桥接租约编号；不返回认证 |
| `connection_service.pool.configure` | `{server_id, expected_revision, policy}`，supervisor 池策略 |
| `scheduler.status` | `{}`，执行策略、活动任务、等待任务和资源样本 |
| `scheduler.configure` | `{expected_revision, policy}`，执行限额与压力阈值 |
| `sessions.get` | 新增 `scheduling`：`queued`、`admitted` 或 `null` |

三个策略修改接口使用已有请求编号持久幂等；重放返回原响应，之后可重新读取实时状态。修订冲突返回 `VERSION_CONFLICT`。验收浏览器不能调用这些配置接口或连接真实服务器；Agent MCP 不暴露 Owner 的认证与池管理方法。

会话增加 `connection.preparing` 和 `session.queued` 事件。等待原因通过 `scheduler.status` / `sessions.get.scheduling` 读取：

| 原因 | 前端可用文案 |
| --- | --- |
| `GLOBAL_CAPACITY` | 等待工作台执行名额 |
| `NODE_CAPACITY` | 等待此节点执行名额 |
| `PROVIDER_CAPACITY` | 等待此节点的 Agent 类型名额 |
| `PROJECT_CAPACITY` | 等待此项目执行名额 |
| `AGENT_RUNTIME_BUSY` | 等待此 Agent 实例 |
| `NODE_MEMORY_PRESSURE` | 节点内存紧张，等待恢复 |
| `NODE_CPU_PRESSURE` | 节点繁忙，等待恢复 |
| `WAITING_TURN` | 等待调度 |

等待队列上限只约束确实需要等待的请求。某个节点或运行目录阻塞并占满队列时，其他资源允许立即执行的任务仍按既有公平顺序准入；全局、节点、项目、provider、内存及实际运行目录的约束保持不变。

队列状态不是“模型正在思考”。只有实际启动事件才能作为 CLI 已启动的证据，模型自述依然不等于核验或用户验收。

## 边界

- Owner 任务池与独立连接服务的 supervisor 池属于两个进程所有权域，策略分别生效；没有承诺整台电脑所有 Crossnode 进程合计只开 3 条 SSH。
- provider 限额按节点与 Agent 类型分组，不读取或推断供应商账户额度。CPU/内存门槛是启动保护，不是预知模型资源需求的自动调优器。
- 自动连接使用已有节点与已确认身份；新服务器安装沿用节点初始化流程。由工作台启动的任务自动创建各自的 MCP、目录和授权。给外部独立 Claude 会话签发通道的统一 `connections.ensure` API 不属于本轮新增接口。
- 未修改 Claude 的前端源码；新增策略及排队交互留有上述接口。
- 测试包含本机真实 SSH、反向转发、真实 MCP 子进程和合成 Agent CLI；不调用真实模型，不声称完成生产负载压测。

## 验证记录

自动化测试、独立前端契约同步、本机更新和桥接恢复结果保存于 `.crossnode/elastic-pools/`。部署后的实际结果以该目录的验证报告为准。
