# P0 首轮实施与验证报告

完成日期：2026-10-24（Asia/Shanghai）。本轮自 2026-10-23 开始。状态：本地验证通过，真实远端/Agent 门禁未通过验收。

后续进展：本报告保留首轮本地验证的历史状态；同日完成的真实远端 Claude 闭环见 [REMOTE_P0_REPORT.md](REMOTE_P0_REPORT.md)，当前总状态以 [实施状态](../IMPLEMENTATION_STATUS.md) 为准。

## 1. 交付内容

- TypeScript 本地 Host：授权校验、文件工具、固定命令执行、恢复记录。
- 独立 stdio MCP Bridge：使用官方 SDK，转发到回环 HTTP Host。
- SQLite：操作、前版本、事件、幂等键、授权撤销和工作区身份绑定。
- 24 项自动化检查；独立 MCP 演示；环境检测和结构化证据生成。
- SSH 反向通道参数构造与显式连接命令。
- Claude 启动规格和显式运行入口；本机 Codex 初始化探针。
- 运行说明、远端接入手册、ADR 和实施状态。

## 2. 环境

| 项目 | 实测值 |
|---|---|
| 本地系统 | Windows，Node 报告 `win32` |
| 工作目录 | `D:\PythonCode\Agent\work` |
| Node | 24.19.0 |
| SQLite | Node 内置 `node:sqlite` 可用 |
| 文件系统 | 本轮检查 C/D 盘为 NTFS |
| Git | 2.39.1.windows.1 |
| SSH | OpenSSH_for_Windows_9.5p2 |
| Codex | 0.163.0-alpha.11.2 |
| Rust / cargo | 当前 PATH 和常见安装位置未发现 |
| Claude CLI | 当前本机 PATH 未发现 |
| 美国服务器 | 尚未明确目标，没有建立连接 |

依赖锁定在 package-lock.json。安装使用 `--ignore-scripts`，本次 npm 审计报告 0 个已知漏洞；这不等于软件没有安全问题。

## 3. 已执行的检查

| 检查 | 结果 | 证据 |
|---|---|---|
| TypeScript | 通过，退出码 0 | [typecheck.log](../.crossnode/verification-1792771290537/typecheck.log) |
| 自动化检查 | 24/24 通过，退出码 0 | [tests.log](../.crossnode/verification-1792771290537/tests.log) |
| 独立 MCP 端到端演示 | 通过，退出码 0 | [mcp-demo.log](../.crossnode/verification-1792771290537/mcp-demo.log) |
| 综合验证报告 | passed | [report.json](../.crossnode/verification-1792771290537/report.json) |
| Codex app-server 初始化 | passed，仅 initialize/initialized | [codex-probe.json](../.crossnode/codex-probe.json) |
| 环境检测 | 已完成 | [environment.json](../.crossnode/environment.json) |

日志与本地运行数据位于 Git 忽略目录，仓库复制后可通过 `npm run verify` 重新生成。报告链接对应本次工作区，不保证其他机器存在这些文件。

### 真实执行链

```text
SDK MCP Client（测试程序）
  → 独立 Node stdio MCP Bridge
  → 带会话授权的 HTTP 请求
  → Windows Host
  → 测试项目文件 / Windows Node 测试进程
  → SQLite 操作记录
  → MCP 结果
```

这条链真实读写了本地专用项目，并真实运行了两个加法测试。它使用真实 MCP 协议，但没有模型参与，所以不能记为远端 Claude/Codex 完整任务通过。

### 当前检查覆盖

- UTF-8/BOM/CRLF 读取、中文和空格路径、搜索/分页。
- 修改预览、条件写入、仅不存在时创建、正常恢复。
- 旧 hash 冲突、恢复时保留用户后续编辑。
- 注入第二个文件写入失败后的 partial 状态与前版本记录。
- 路径穿越、Windows 设备名/ADS、敏感文件限制。
- Windows junction/hardlink 读取拒绝，工作区根身份变更拒绝。
- 只读授权、令牌到期/撤销、跨会话操作隔离、持久化身份绑定。
- 固定 argv、最小环境继承、真实本地 cwd/OS、失败退出码、超时和输出上限。
- 活跃命令取消、重复命令共享原 operation。
- 重启时未完成操作转为 unknown；unknown/partial 后新副作用被封锁。
- 丢失响应后按同一幂等键查询已有结果。
- Origin/Host/鉴权检查；Bridge 拒绝非回环 HTTP 目的地。
- 单 Host 状态锁，状态目录与项目目录分离。
- SSH 参数边界、Claude 启动规格及保守事件状态映射。
- 独立 MCP 进程发现 11 个工具，完成读取、修改、恢复和越界拒绝。

这些是验收矩阵部分场景的实现证据，不能将整个对应 AT 编号标为完整通过。例如 AT-024 包含更广泛的进程树/无关进程场景，本轮只测了当前活跃进程取消。

## 4. 本轮发现并处理的问题

1. 初始测试把 Node 测试输出固定当作 TAP，实际默认报告格式不同。已改为检查真实失败状态、非零退出码和输出存在，不从终端文字推断成功。
2. 增加状态目录的独占 Host 锁，避免第二个 Host 对仍运行的操作执行恢复标记。
3. 增加持久化 grant 身份绑定，避免同一 grant ID 被重用于另一会话而读取历史操作。
4. 增加 unknown/partial 工作区封锁，防止 Agent 通过换新幂等键绕过未确认结果。
5. 将 Node 类型依赖固定到 24.x，与实际运行环境匹配。

## 5. 未完成与限制

### P0 门禁尚未满足

- AT-001/002 的真实 SSH 通道和主机身份变化实验未执行。
- AT-003/004/005/032 的真实远端 Claude 与工具位置约束未执行。
- 节点配对、双向 TLS 尚未实现；当前是私有测试凭据 + 回环接口。
- 原生 Windows 文件句柄竞争、Job Object、完整进程树/PID 复用实验未完成。
- 没有桌面 UI、真实用户项目或完整安装包验收。

### 实现边界

- TypeScript Host 是 P0 临时程序，不是已完成的 Rust 生产执行器。
- 完整内容替换需要调用方保留编码/BOM/换行；尚无通用 patch、三方合并和 partial 解除封锁流程。
- 普通 lstat/realpath/hash 校验仍存在系统级竞争窗口；命令具有 OS 用户权限。
- Windows `taskkill` 的活跃 PID 取消不是 Job Object，也没有完整安全隔离保证。
- 当前不支持多个项目/用户/Node Host 协同，没有完整 `.gitignore` 语义、Git worktree 或浏览器功能。
- 故障恢复检查包括持久化未决记录和注入写入失败，并非覆盖所有崩溃指令窗口、磁盘断电或网络故障。
- Codex 探针未创建 thread、未启动 turn、未验证模型权限或额度。
- Claude 运行入口按官方参数编写，真实参数组合和账号环境仍待验证。

## 6. 下一步

明确美国服务器 SSH 目标与专用部署目录后，先检测已有 Node/Claude 和转发能力，再用本地专用测试项目执行 [远端 P0 手册](REMOTE_P0.md)。保留原有 CLI 配置和数据。

随后补齐原生 Windows 执行器与真实恢复实验，再通过 P0 决策门进入 Rust/Tauri 基础骨架和工作站 UI。当前不将任何未执行项目计入 passed。
