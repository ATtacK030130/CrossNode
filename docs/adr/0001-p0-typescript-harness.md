# ADR-0001：先以独立 TypeScript 程序验证 P0

- 日期：2026-10-24（Asia/Shanghai）
- 状态：P0 临时实施决策；生产技术栈未冻结。
- 对应任务：WP-01、WP-02、WP-03，以及必要的协议/存储基础。

## 当前证据

工作区最初只有三份设计文档，没有应用代码。本机检测到 Node.js 24.19.0、Git、OpenSSH 和 Codex CLI 0.163.0-alpha.11.2；未找到 cargo、rustc、Claude CLI。C/D 盘本次查询均为 NTFS。现有 SSH 别名中没有明确标识的美国测试服务器。

## 决策

在 `packages/p0-host` 实现独立的 TypeScript + Node SQLite 验证 Host；MCP Bridge 使用官方 TypeScript SDK。以受控测试目录验证工具链、权限、文件条件写入、幂等与恢复记录。没有将生产设计永久改成 Node，没有安装全局 Rust/Visual Studio，也没有先建设桌面 UI。

这一选择允许立即产生真实的本地文件和命令执行证据。它不消除 Rust 原生执行器所需的 Windows 文件句柄、Job Object 和系统权限验证。

## 约束

- 必须标记 P0，拒绝以此宣称完整的项目隔离或远端 Agent 成功。
- `protocol_version=0.1` 为实验契约，不等于设计书最终的 1.0。
- Host 只在回环地址提供 bearer 会话能力接口。节点证书、mTLS 和配对仍未实现。
- 不修改用户现有 Agent 配置，不迁移 RemoteConsole 数据。
- 真实模型调用默认不执行；远端主机必须明确指定。
- 当前 API 是单工作区、固定命令配置和完整 UTF-8 内容替换；未来 Rust 实现保持语义与验收目标，必要时显式升级协议。

## 当前协议文档修正

本轮官方 CLI 参考将 Codex app-server 标为实验性。P0 采用 stdio 作为已验证到初始化层的接入方式，固定当前 CLI 版本；不将它描述为稳定生产 API。[官方 CLI 参考](https://learn.chatgpt.com/docs/cli/reference) · [app-server 文档](https://learn.chatgpt.com/docs/app-server)

Claude 启动规格采用文档中的 `--tools ""` 禁用内置工具、`--strict-mcp-config` 限定 MCP 配置，并通过本地执行 Host 判定实际操作权限。尚未在真实 Claude 上验证，参数和继承行为仍属于 P0 待测项。[Claude CLI 文档](https://code.claude.com/docs/en/cli-reference)

## 下一决策点

完成真实 SSH/Claude 验收，确认工具路由和所用鉴权路径后，选择并配置 Rust/MSVC 构建环境，实施生产 Node Host 和 Tauri 壳。若原生工具约束不满足，先调整适配路线；不得用 UI 掩盖底层缺口。
