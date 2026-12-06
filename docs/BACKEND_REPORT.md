# 后端实施与验证报告

> 本文保留早期后端交付的历史证据。当前能力与最新验证以 [实施状态](../IMPLEMENTATION_STATUS.md) 为准；2026-10-25 的团队/角色增量见 [任务团队后端](TASK_TEAMS_BACKEND.md) 和 [展示数据契约](TEAM_PRESENTATION.md)。

日期：2026-10-24（Asia/Shanghai）。本轮按用户要求优先后端，前端保留毛坯，交给 Claude 接手。

## 1. 已交付

| 模块 | 本轮实现 |
|---|---|
| Windows 原生执行 | Rust Job Object；进程在创建时绑定 Job；输出二进制帧区分用户 stdout/stderr 与控制事件；取消只用拥有的句柄/管道 |
| Host 恢复 | 原生独占文件句柄锁，Host 异常退出后释放；未确认操作保持 unknown，禁止盲目重放 |
| 控制平面 | 独立 HttpOnly 用户身份、严格 Origin/Host、61 个管理 RPC、SSE、游标、持久化管理请求去重 |
| 项目/工具 | 多项目注册、重开、文件条件写入/恢复、Git 状态/diff、规则来源、嵌套 ignore、22 个 Agent 工具 |
| 授权/审批 | 会话/项目/有效期、命令/浏览器/产物范围、精确请求审批、策略/文件版本复核、撤销、Bridge 等待本地决定 |
| 会话 | 本地/远端 Claude 与 Codex 入口、事件、结果、取消、幂等、原生会话恢复目录绑定 |
| 任务/产物 | 会话角色、证据交接、revision 用户验收、UTF-8 快照、浏览器 PNG 和有界读取 |
| 开发服务 | 固定命令服务、独立执行槽、回环健康检查、拥有进程树的停止 |
| 工作目录 | Git detached worktree、保留源项目未提交状态、三版本比较、已审阅文本条件整合、冲突拒绝 |
| 浏览器 | 独立非持久无头 Edge/Chrome、同源路由、表单/点击/导航、截图、事件、显式 Agent scope、超时未知状态 |
| 备份/诊断 | SQLite 在线备份、状态/产物 hash 清单、独立目录恢复、旧授权全部撤销、无凭据内容的诊断摘要 |
| 前端边界 | TypeScript SDK、25 份工具/配置 Schema、管理 Schema、OpenAPI 3.1、前端交接说明 |

代码入口：`packages/coordinator/src`、`packages/p0-host/src`、`packages/agent-host/src`、`native/windows-executor`。接口见 [BACKEND_API.md](BACKEND_API.md)，Claude 接入见 [FRONTEND_HANDOFF.md](../FRONTEND_HANDOFF.md)。

## 2. 最终自动化检查

`npm run verify`：**通过**。

- Rust 执行器构建、React 毛坯构建、管理契约导出、Node 18 远端包构建均退出 0。
- TypeScript 检查退出 0。
- **46/46 测试通过**，0 失败、0 跳过；约 40.7 秒。
- 独立 MCP 客户端 → Bridge → Host → 本地文件/命令演示通过。
- `npm run format:check` 通过。

证据：`.crossnode/verification-1792782014189/report.json`，详细 TAP：同目录 `tests.log`。本组检查 `model_called:false`，不能作为真实模型回合证据。

覆盖重点包括：权限隔离、路径/链接/敏感文件、版本冲突、部分失败、审批等待与撤销、未知状态封锁、原生进程树、无关进程保护、Host 崩溃恢复、管理 HTTP/SSE、SSH 主机密钥改变拒绝、模拟 Claude/Codex 协议、工作树整合冲突、真实浏览器交互/截图/外源拒绝、备份恢复及篡改拒绝。

回归中修复了两项旧测试误判（工具数量固定为 11、把提示文字中的 “bypass” 当成命令行绕过参数），以及 Git porcelain 在子项目下仍返回仓库根相对路径的真实缺陷。最终测试包含这些修复，没有跳过失败用例。

## 3. 新后端的真实远端 Claude 验证

- 用户授权服务器，SSH 管理身份用于独立目录和转发；模型仍运行在已有 `dev` 用户。
- 主机 ed25519 key 与本地已有 known_hosts 相符；没有关闭身份校验、升级远端 Node 或修改 sshd。
- Claude Code 2.1.308，沿用远端已有模型登录。
- 本地通过 `nodes.register/connect`、`grants.issue`、`sessions.create/get/events` 执行。
- 重复同一 `sessions.create` 返回原会话，没有启动第二个模型任务。
- 7 次项目调用全部为 `mcp__crossnode__*`：workspace、read、apply、test、查询、probe、查询。
- 本地三项操作（修改、test、probe）均 succeeded；测试 **2/2 通过，退出码 0**；platform 为 win32，命令使用 windows-job-object。
- 会话 succeeded；工具授权已撤销；拥有的 SSH/Host 已关闭。远端短期 token/input 通过清理流程删除，不能由此推断任意网络故障下也必然删除。

证据：`.crossnode/backend-remote-1792778359144/report.json`。本次测试项目为同目录 `project/`；未使用用户业务项目。原始操作收据和会话事件保留在该目录私有数据库。

此证据限定于本次核心回合；后来新增的工作树、备份、浏览器 scope 等由本地测试验证，没有宣称全部经过远端模型使用。

## 4. Codex：协议已验证，真实模型受额度限制

本机 Codex `0.163.0-alpha.11.2`：

- 真实 app-server initialize、config/read、临时 thread/start 和 **22 个 dynamic tools 注册**通过；未调用模型。
- 协议夹具验证：动态工具转发到真实本地 Host、拒绝原生命令审批、终态解析、同源作用域。
- 真实只读模型请求已尝试，配置返回 model `gpt-6.1-sol`、provider `codex_local_access`、readOnly sandbox。
- 上游返回 Subscription Sharing 用量达到上限；会话 failed，**0 次工具调用**；失败记录和授权撤销正确。

工具注册证据：`.crossnode/codex-tools-probe-1792782038831/report.json`。
真实失败证据：`.crossnode/codex-live-1792778859550/report.json`。

没有切换用户模型提供商、修改现有登录或为了通过测试移除权限边界。额度恢复后的真实回合、远端 Codex、复杂恢复仍待验收。[官方 app-server 协议](https://learn.chatgpt.com/docs/app-server)

## 5. 毛坯与桌面壳

在用户要求前端交给 Claude 之前，已完成工作总览/项目文件/操作/节点毛坯。在真实浏览器中执行：读取错误函数 → 编辑 → diff 预览（独立确认未落盘）→ 确认写入 → Windows 测试 2/2 通过。浏览器录制 10 个操作，记录中 errors=0；任务浏览器会话已关闭。

证据：`.crossnode/workbench-browser-evidence.json`、`workbench-command.png`、`workbench-overview-dark.png`、`workbench-overview-light.png`。该毛坯只接入早期兼容端点，不代表 61 个管理接口都有正式页面。

Tauri 2.12.5 开发 EXE 构建成功，原生 WebView 页面加载和退出时 Host 锁/启动文件清理通过。最新证据 `.crossnode/desktop-smoke.json`，`interactive_acceptance:false`。关闭时存在 WebView2 “Failed to unregister class … Error=1412” 非致命诊断，进程退出码 0；未宣称原生完整交互无问题。

EXE 为开发壳，依赖本机 Node 和源码路径，不能作为独立安装包分发。

## 6. 明确未完成

完整项目设计仍包含未完成项：生产 Rust Host、原生文件句柄安全替换与完整竞争矩阵、节点证书/mTLS、自动三方冲突合并、日志脱敏/保留、备份断电/磁盘满、签名安装更新、性能矩阵和真实用户项目验收。

Job Object、浏览器同源路由和命令配置不是完整权限沙箱；当前代码以可信 OS 用户与已授权节点为信任边界。状态备份包含私有历史，但不备份当前项目源码或模型登录。不要将本报告概括为“全部后端完成”或“生产可用”。
