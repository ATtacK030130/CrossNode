# P0 真实远端 Claude 验证报告

日期：2026-10-24（Asia/Shanghai）。结论：**远端 Claude → MCP → SSH → Windows 本地文件/命令的受控闭环已验证。P0 的全部安全与恢复门禁仍未完成，不能作为生产工作站验收。**

## 1. 实际环境

| 项目 | 实测 |
|---|---|
| 服务器 | 用户本轮明确提供的美国服务器 |
| SSH 身份校验 | 与本机已有 known_hosts 中的主机密钥匹配 |
| 管理连接 | 用户提供的管理账户，仅用于检查、独立目录部署和通道 |
| Agent 执行用户 | 已有普通用户 `dev`，未以 root 运行 Claude |
| Claude Code | 2.1.308，已有 claude.ai 登录，Pro |
| 实际模型 | `claude-opus-5-5`，由现有 Claude 默认选择，非本工具另行指定 |
| 远端 Node | 18.19.1，无 npm；系统 Node 未升级 |
| 本地 Host | Windows / Node 24.19.0 / NTFS |
| 远端目录 | `/home/dev/crossnode-p0-20261024-65ab5b99` |
| 本地测试目录 | `.crossnode/remote-1792772392352/project` |

连接凭据只用于内存中的 SSH 认证，没有写入项目文件、命令行参数或报告。远端运行沿用官方 Claude 现有登录，没有复制模型凭据。

依据历史记录定位 `dev` 安装后，本轮重新验证了用户、版本、登录和 SSH 转发能力；以上表格为本次实测，不是历史状态推断。

## 2. 本轮代码改动

- 增加 `build:remote`：将 Bridge 和 Claude 运行器打包为 Node 18 可执行的独立文件，附 SHA256 清单。
- 远端程序以 ASCII 形式打包并校验，测试提示使用英文。用户真实项目未上传；选定测试文件内容仍通过工具返回给远端 Agent。
- Claude 启动规格增加 `--restricted`、`--permission-prompts none`，继续限制内置工具和 MCP 来源。
- 运行器支持 `--bridge-entry` 指定打包文件，保存受限大小的 stderr 诊断。
- 本地 Host 增加受父进程 IPC 控制的正常关闭入口，以便结束专用测试进程。
- 增加随机执行标记测试目录、打包后的独立 MCP 测试；自动化检查从 24 项增加为 25 项。

打包 Bridge 不使用 Node SQLite 或 Host 的 Node 24 特性。远端已通过 Node 18 语法检查和真实 MCP 运行；Host 仍要求 Node 24。这一结果不是“整个项目支持 Node 18”。

## 3. 真实调用过程

远端未放置本地测试项目副本。Claude 在独立远端运行目录中，通过下列 7 次项目工具调用完成任务：

1. `workspace_info`
2. `files_read`
3. `changes_apply`
4. `commands_start`：本地 test 配置
5. `operations_get`：核对测试结果
6. `commands_start`：本地 probe 配置
7. `operations_get`：核对执行位置与随机标记

原生会话共 8 个 turn，结果 `success`、`is_error=false`，耗时约 24.5 秒，记录到的权限拒绝为 0。所有上述项目工具调用名都以 `mcp__crossnode__` 开头，没有 Read/Edit/Bash 等原生项目工具调用。

这项工具路由结论仅适用于本次 Claude 版本、启动参数和任务，不覆盖所有潜在子 Agent、插件、外部资源或未来 CLI 版本。

## 4. 本地独立证据

| 检查 | 结果 |
|---|---|
| 文件修改 | 本地 `arithmetic.mjs` 从 `a - b` 改为 `a + b` |
| 测试操作 | 本地 Node 测试退出码 0 |
| 独立复核 | 在本地另外重跑两个测试，2/2 通过 |
| 执行节点 | `windows-local-p0` |
| 操作系统 | 工具结果为 `win32` |
| 随机标记 | 与本地生成并保留的期望标记完全一致 |
| 操作记录 | 1 次文件修改 + 2 次命令，共 3 条持久化 operation |
| 原生回合成功与本地通过 | 分别核对，没有仅依据模型回复判定 |

操作 ID：

- 修改：`op_fecb5636-3800-4048-b9ff-92ba2ffe5f8b`
- 测试：`op_792490ae-b2a9-4364-a260-faaf0f33f2f2`
- 执行探针：`op_c05483cd-031d-4c54-a9b6-1208c04c01b7`

## 5. 断线与撤销验证

### 已执行

- 实际关闭 SSH 连接，确认原回环监听已消失。
- 使用已保存主机密钥重新验证身份，并恢复相同远端回环端口。
- 从远端再次提交完全相同的文件修改请求和幂等键。
- 返回的 operation ID 与原修改一致，操作总数仍为 3；没有重复创建修改操作。
- 本地撤销 `p0-developer` 能力后，从远端调用 `workspace_info`，得到 `GRANT_REVOKED`。

### 未覆盖

本轮是任务完成后的实际断线重连与重放，不是“写入进行到每个指令窗口时断电”的完整故障注入，也未证明任意外部命令 exactly-once。SSH 主机密钥匹配为正向验证，没有修改真实服务器密钥进行负向实验。

## 6. 收尾状态

- 远端临时反向监听已关闭。
- 本次能力已撤销，远端 `capability.token` 已删除。
- 本地 Host 正常退出，退出码 0，`host.lock` 和 `ready.json` 已移除。
- `/proc` 核对未发现命令参数引用本次目录的 Node/Claude 进程。
- 测试代码、改动后的本地示例和执行证据保留，未修改已有业务项目或升级系统 Node。
- 远端独立目录及 Claude 自身会话记录保留供核查，不自动删除用户历史。

## 7. 证据文件

本地证据目录：[本轮真实结果](../.crossnode/remote-1792772392352/live-result.json)。

| 内容 | 文件 |
|---|---|
| 环境与身份检查 | [remote-environment.json](../.crossnode/remote-1792772392352/remote-environment.json) |
| 部署哈希和监听范围 | [remote-metadata.json](../.crossnode/remote-1792772392352/remote-metadata.json) |
| 远端 MCP 初检 | [remote-mcp-preflight.json](../.crossnode/remote-1792772392352/remote-mcp-preflight.json) |
| Claude 事件摘要 | [remote-agent-evidence.json](../.crossnode/remote-1792772392352/remote-agent-evidence.json) |
| 原生运行器报告 | [remote-run-report.json](../.crossnode/remote-1792772392352/remote-run-report.json) |
| 本地操作记录 | [operation-evidence.json](../.crossnode/remote-1792772392352/operation-evidence.json) |
| 断线重放 | [reconnect-evidence.json](../.crossnode/remote-1792772392352/reconnect-evidence.json) |
| 授权撤销 | [revocation-evidence.json](../.crossnode/remote-1792772392352/revocation-evidence.json) |
| 收尾检查 | [cleanup-evidence.json](../.crossnode/remote-1792772392352/cleanup-evidence.json) |
| 25/25 自动化回归 | [report.json](../.crossnode/verification-1792772834674/report.json) |

`npm run verify` 本身不调用模型，其报告中的 `remote_verified=false` 表示那次自动化运行未执行远端步骤；真实远端结果由本报告单独记录。

## 8. 后续门禁

仍需完成 Windows 原生执行器与 Job Object、文件竞争边界、节点配对/mTLS、完整审批与恢复流程、多厂商真实回合，以及 Rust/Tauri 桌面应用。当前结果证明了核心跨机器链路可行，不代表完整产品已交付。
