# 托管连接服务

更新：2026-10-24（Asia/Shanghai）。本模块将远端 MCP → SSH 反向隧道 → Windows Host 的生命周期交给当前用户后台服务管理。前端通过同源 Owner API 控制服务，Agent 不能管理、续期或扩大自己的权限。

## 已实现

- 独立主管与每连接工作进程；关闭启动终端不结束服务。主管对工作进程做心跳检测、退出记录与有界重启；主管失联时工作进程关闭隧道和 Host，避免孤儿连接。
- Windows 当前用户登录启动任务，隐藏运行、单实例、异常退出退避拉起；可查询及卸载。安装不保存 Windows/SSH 密码，不以 LocalSystem 运行。
- SQLite 持久保存连接资料、期望启停状态、授权期限、修订号、原远端端口、状态和事件。原 Host 数据库保存操作、审批、版本和恢复证据。
- 分别检测 Host、SSH、反向隧道、真实远端 MCP 调用和授权。`available` 结合工作进程、心跳与有效期判断；SSH 连通不等同于整条链路可用。
- 短暂网络失败按指数退避和抖动重试，默认最多十次。认证错误、主机密钥变化、能力令牌/工作区不匹配或远端端口改变会停机，等待用户处理。
- 自动恢复沿用远端端口、令牌、工作区及操作库；不新建 Claude 对话，也不自动重放修改或命令。
- 按原幂等键核对操作：Owner `connections.lookup`，Agent `operations_lookup`。`unknown/partial` 保持封锁，由原有核对流程处理。
- 授权到期前十五分钟设置提醒状态并记录事件；到期/撤销停止连接。续期必须由本机 Owner 显式提交，带修订号和请求 ID，最多延长到当前时间之后24小时，保持原权限范围。
- SSH 密码/私钥口令经本地受认证管道进入服务内存。显式选择 remember_credentials 后，认证成功再以 Windows DPAPI 保存，下次重启复用；不保存时保留主管重启后 auth_required 的行为。私钥仍为文件引用。详见 [认证保存契约](AGENT_DISCOVERY_AND_SSH_AUTH.md)。

## 使用入口

```powershell
npm run connection:service -- start
npm run connection:service -- status
npm run connection:service -- autostart-install
npm run connection:service -- autostart-status
```

新前端远控使用托管入口：

```powershell
npm run frontend:managed -- --workspace <独立前端目录>
```

输入一次隐藏的 SSH 密码。它先准备远端运行目录，随后将原 capability、端口和操作数据库交给服务。看到 `managed-ready` 后本地终端可关闭；按打印的 `launch_command` 在远端启动或继续该项目自己的 Claude 会话。不得把其他项目历史带进独立重构。

现有 `frontend:connect`/`frontend:redesign` 的前台连接方式保留兼容；需要托管时使用 `frontend:managed`，或添加 `--managed`。新入口不会接管另一个仍持有项目锁/Host 状态锁的连接。

## 通用连接登记

先由现有部署流程准备一个远端 MCP 目录（`crossnode-mcp.mjs`、`capability.token`、`bridge.json`，以及采用间接端点时的 `endpoint.json`），再登记无明文凭据的 JSON：

```json
{
  "version": 1,
  "id": "my-project-connection",
  "host_config_file": "D:/Crossnode/connections/my-project/host.json",
  "grant_id": "project-agent",
  "node": {
    "id": "us-development",
    "name": "US development node",
    "host": "your-server.example",
    "port": 22,
    "username": "dev",
    "host_key_sha256": "SHA256:replace-with-the-verified-43-character-hash",
    "private_key_file": "C:/Users/your-user/.ssh/crossnode",
    "remote_root": "/home/dev/crossnode",
    "remote_claude": "/home/dev/.local/bin/claude"
  },
  "remote_directory": "/home/dev/crossnode/project-runtime"
}
```

示例路径、用户名和指纹均需替换。Host 配置已有 grant 和固定命令范围，不接受配置内密码。服务状态目录必须在 Agent 工作区之外；同一 Host 状态不能被两个登记项或进程同时拥有。

```powershell
npm run connection:service -- register --profile D:/Crossnode/connection.json
npm run connection:service -- connect --id my-project-connection
# 密码认证时加 --password，隐藏输入，禁止把密码作为参数
npm run connection:service -- retry --id my-project-connection --password
npm run connection:service -- lookup --id my-project-connection --key original-intent-key
npm run connection:service -- events --after 0
npm run connection:service -- disconnect --id my-project-connection
npm run connection:service -- revoke --id my-project-connection
```

`disconnect` 停止自动连接并清除内存密码，保留操作历史；`revoke` 额外将 grant 写入原 Host 的永久撤销表，同一 grant 不能通过续期复活。

续期使用实际查到的 revision 与明确时间，同一请求重试须保留相同请求 ID：

```powershell
npm run connection:service -- renew --id my-project-connection --revision 1 --until <ISO-8601-UTC-time> --request-id owner-renewal-001
```

响应中的 `durable` 与 `runtime_applied` 分开：持久化成功但工作进程未确认时，应查询状态或重试连接，不能只看 HTTP 200。自动重连不会自行延长期限。

## Owner API / SDK

使用现有 `CrossnodeClient.call`，请求鉴权和同源边界与其他管理方法相同。Schema/OpenAPI 自动导出以下方法：

| 方法 | 用途 |
|---|---|
| `connection_service.status` | 后台进程及连接全览；未启动时返回 unavailable |
| `connection_service.start` | 从 Owner 页面启动固定的内置服务，复用当前用户实例，验证 IPC 就绪 |
| `connection_service.stop` | 关闭主管与工作进程，保留期望运行状态供下次服务启动恢复 |
| `connections.register` | 登记连接资料与 Host 身份/权限绑定 |
| `connections.list/get` | 查询真实健康、重试计划、有效期、版本和工作进程 |
| `connections.update/archive` | 停止后按修订号修改或归档；修改固定 Host/授权/协调锁，身份改变需确认；归档保留历史并禁止启动续期 |
| `connections.start/retry` | 启动或显式重试，可附带 credentials、remember_credentials、use_saved_credentials |
| `connections.credentials.status/forget` | 查询安全元数据或删除本机保存的认证，无明文读取接口 |
| `connections.stop/revoke` | 停连接或永久撤销 grant |
| `connections.renew` | 显式续期，expected_revision、expires_at、request_id |
| `connections.lookup` | 通过原 idempotency_key 查接受/执行状态，不执行重放 |
| `connections.events` | after/limit，latest=true 取最近一页，connection_id 可筛选；始终递增，报告已淘汰历史 |

所有返回类型已接入 `RpcData`。Owner SSE `/api/v1/connection-events?after=<seq>&connection_id=<可选>` 与 `/api/v1/system-events?after=<seq>` 支持同源认证、游标续接、心跳、背压与断开清理；连接事件发生保留区间缺口时推送 history.truncated。浏览器 SDK 提供 connectionEvents/managementEvents。前端先取最近100条，再按游标接流，避免从零翻页。

主管状态版本已升至2；现有服务进程需安排停止并重新启动才会加载新方法。有活动连接时先完成交接。归档只移除列表项，不删除状态、事件或凭证；吊销需单独执行。

确认修改服务器地址、端口、用户名、指纹或桥接目录时，会在同一事务中清除旧桥接端口绑定，并记录 `binding.reset_by_owner`；重试参数或名称修改保留旧绑定。新连接仍需通过固定主机指纹、能力和 Host 范围校验。

## 运行与维护

- 默认状态：`%LOCALAPPDATA%/CrossnodeWorkstation/service`；桌面打包环境可能映射至自己的 LocalCache，入口会记录实际路径。所有命令支持 `--state-dir <绝对目录>`。
- Windows 本地命名管道；其他平台使用状态目录内 Unix socket。请求需要当前用户私有目录的 owner token，非 HTTP 公网端口。启动单实例锁与状态目录 ACL 生效。
- `connections.sqlite`：连接/事件/续期；`service-state.json`：最后观察到的主管心跳；`scheduler-state.json`：隐藏启动器最后退出结果。服务不可达时，旧状态文件只作为历史，不将旧的 running 标记当作当前在线。
- 事件仅记录固定原因码、时间、退出码及连接标识，不记录 SSH 原始错误、凭据、项目内容或模型提示。保留最近10000条，超出时 API 返回历史截断标记。
- 主管每2秒检查工作进程，工作进程每秒心跳；默认每10秒执行一次整条链路只读探测。探测会启动短命 MCP 进程，不调用模型。
- 计划任务的单实例与重启参数依据 [Microsoft ScheduledTasks 文档](https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/new-scheduledtasksettingsset?view=windowsserver2025-ps)；本机实测另加隐藏启动器中的退出码检查与退避，不能只凭任务配置声称恢复已验证。
- 网络重试默认1秒起、上限30秒、最多10次；连续工作进程崩溃每分钟最多5次，之后 blocked。系统隐藏启动器最多5次退避重启，再由计划任务的重试设置处理，避免无界快速循环。
- 同时最多16个连接工作进程，超出返回 CONNECTION_CAPACITY；连接停止后可显式重试。
- 应用代码升级后需要重启服务才能加载新版代码；有活动连接时应先结束或安排交接，不能覆盖它正在使用的执行器文件。相同原生执行器构建已跳过覆盖，避免 Windows EBUSY。
- `autostart-remove` 只卸载本任务，不删除状态或停止当前服务；完整停止用 `stop`。登录启动任务是当前用户级服务，不提供用户未登录时的 Windows 系统服务或 LocalSystem 权限。

## 验证与交付边界

### 本地前端浏览器通道（2026-10-25）

`npm run frontend:managed -- --workspace <独立工作区> --browser` 可同时托管隔离预览后端、桌面及窄屏浏览器。启动器要求服务能力 `frontend_browser_preview:1`，交接前后均验证远端 MCP 收到 PNG；服务管理浏览器关闭及故障重建。详细权限与操作见 [FRONTEND_BROWSER_SESSION.md](FRONTEND_BROWSER_SESSION.md)。本地截图通过已有 SSH/MCP 传输，不需要批准公网网站；公网 `visual_capture` 仍单独授权 HTTPS 来源。

部署记录：连接 `frontend-5f05afe4-709f-4fbc-bc06-086100a1089e`，创建时远端 MCP 和两个浏览器 PNG 自检通过，公网来源为空，授权截止北京时间 2026-10-25 15:23:08。此为部署时观察，实时状态以服务查询为准。证据：`.crossnode/frontend-browser-connection-1792898299508/report.json`。两张截图已打开确认实际呈现新版前端；未调用 Claude 模型，不等同完整联调或用户验收。以下早期验证记录保留为历史证据。

自动化覆盖真实 SSH 反向隧道和真实 MCP 子进程（SSH服务器为本地专用 fixture）：网络断线恢复、worker 崩溃恢复、主管被强制终止后的孤儿退出/重新启动恢复、私钥无人值守恢复、密码丢失后的 auth_required、身份/认证错误停机、重试耗尽、授权到期/撤销、续期去重、原操作不重放与 Agent grant 隔离。

Windows 隐藏登录任务已实际安装并通过强制结束主管后的新 PID 拉起验证。新托管入口已在独立测试目录通过已授权美国服务器的真实 MCP → SSH → Windows 自检；未调用模型、未修改用户当前重构目录。

这些结果确认本模块的连接生命周期，不代表整个工作站已完成生产验收。当前仍依赖本机 Node 24 和项目源码；完整分发安装/升级、密码加密托管、用户未登录的系统服务、mTLS、任意代码沙箱、完整日志脱敏与所有厂商真实模型验收仍属于各自工作包。缺少凭据时明确等待本机 Owner 认证，不自动降低主机指纹或权限校验。

### 本轮证据

- 全量验证：`.crossnode/verification-1792833975637/report.json`，**69/69 通过**；原生构建、工作台构建、API 导出、远端包构建、类型检查、测试与 MCP 演示均通过。
- 专用服务测试：`tests/connection-service.test.ts`；Owner HTTP 代理与错误码验证：`tests/api.test.ts`。
- 连接/部署观察汇总：`.crossnode/connection-service-20261024/report.json`。真实服务器自检不等于模型验收；本轮没有模型调用。
- 主管崩溃恢复观察：17:20:57（Asia/Shanghai），原 PID 33056 异常结束后新 PID 31520 恢复。仅在没有活动连接时验证计划任务主管恢复。
- 实际托管链路于17:24:23观察到五层健康均正常，随后测试 grant 已撤销、worker 已退出；本轮服务重启后主管正常运行。未通过注销/重启整台电脑做破坏性验收，用户真实 Claude 会话未自动迁移或续期。
