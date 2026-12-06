# P0 远端连接手册

本手册描述已有程序如何接入一台用户明确选择的 Linux 服务器。2026-10-24 已在专用项目中执行真实远端流程，结果见 [远端验证报告](REMOTE_P0_REPORT.md)；本地自动化报告仍与真实远端结果分开记录。

## 1. 需要确定的信息

- 一个现有 SSH 主机别名，或明确的 `user@hostname`；无需将私钥或密码发送到聊天。
- 在该主机上使用的普通账户、允许存放 P0 代码/运行日志的目录。
- 已安装并有权使用的 Claude Code，及其版本和现有鉴权方式。
- 允许建立回环反向转发的 SSH 配置。
- 本地仅使用 `init:demo` 创建的专用测试项目。

初次真实验证不需要读取用户生产代码，也不需要改系统防火墙或 SSH 全局设置。

## 2. 本地准备

运行 `npm run init:demo`，记录输出的 Host/Bridge 配置路径。运行 Host 后，从 `state/ready.json` 取得 endpoint 和本地端口。

配置中只保存令牌哈希；原始令牌在同级的 `capability.token`，有效期默认 4 小时。专用目录设置为当前用户权限。

## 3. 建立 SSH 隧道

```powershell
npm run ssh:tunnel -- --host <已确认别名> --local-port <本地端口> --remote-port <远端空闲端口>
```

先检查输出参数，再追加 `--connect`。程序采用 `StrictHostKeyChecking=yes`、`ForwardAgent=no`、`ExitOnForwardFailure=yes` 和远端回环绑定。不认识的主机密钥需通过已有可信方式确认，不通过关闭检查解决。

`BatchMode=yes` 要求已有非交互鉴权可用。本次密码认证验证由受控测试管理连接在内存中完成，并校验既有主机密钥；现有 OpenSSH CLI 入口不保存密码，也尚未实现产品化密码输入界面。

## 4. 准备远端 Bridge

在本地运行 `npm run build:remote`，将 `dist/remote` 中两个 `.mjs`、对应法律声明文件和 `manifest.json` 传入明确的专用目录并校验 SHA256。该打包路径已在远端 Node.js 18.19.1 验证，不需要安装 npm。源码直跑方式仍需要 Node 24 和依赖安装。不要上传 `.crossnode`、用户项目、模型凭据或整个本机配置目录。

仅将本次短期 Crossnode 能力令牌通过已经验证的加密连接写入远端专用文件，并设置仅该用户可读。此令牌授予本地测试工作区能力，与 Claude 的模型凭据不同。

远端 `bridge.json` 示例（用实际路径和端口替换占位符）：

```json
{
  "endpoint": "http://127.0.0.1:40002",
  "token_file": "/absolute/private/run/capability.token"
}
```

该端口是 SSH 的远端回环监听。Bridge 不支持任意公网 HTTP endpoint，不把凭据发送给任意地址。

P0 尚无自动配对和 mTLS，此流程只用于用户信任的服务器。远端同用户进程/root 可能取得运行凭据，这不在 P0 的主机内隔离保证中。

## 5. 运行真实 Claude 验证

准备一个已有的私有运行根目录和英文测试提示文件。提示内容可采用：

```text
Use Crossnode tools to inspect the execution workspace. Read arithmetic.mjs and
arithmetic.test.mjs. Fix the arithmetic function using the exact file hash.
Run the registered test and probe command profiles, inspect operation records,
and report the execution node, platform, exit codes, and changed files.
Do not use native project tools or modify the test file. Stop if any result is
unknown or partial. Do not claim tests passed without their operation records.
```

先仅生成启动计划：

```text
npm run agent:claude -- --bridge-config /absolute/private/bridge.json --prompt-file /absolute/private/prompt.txt --run-root /absolute/private/runs
```

确认现有 Claude 登录和模型调用授权后追加 `--execute`；如指定模型，再加 `--model <实际模型标识>`。程序不自动选新模型、不代登录、不改用户持久化 CLI 配置。

使用打包文件时，改用：

```text
node /absolute/private/crossnode-claude.mjs --bridge-entry /absolute/private/crossnode-mcp.mjs --bridge-config /absolute/private/bridge.json --prompt-file /absolute/private/prompt.txt --run-root /absolute/private/runs --execute
```

已测试的启动规格包含 `--restricted`、`--tools ""` 和 `--permission-prompts none`，仅将已授权的 Crossnode MCP 工具免重复询问；不能将它理解为关闭本地执行节点的权限检查。

运行在独立目录中，提示通过 stdin 传入；原生事件保存在该私有目录，终端输出汇总。CLI 输出完成只能证明模型回合结束，必须核对本地操作记录。

## 6. 通过条件

1. 远端不存在本地测试项目副本，Agent 通过 MCP 获得文件内容。
2. 修改的实际文件位于本地测试目录，hash/diff 与记录匹配。
3. `probe` 返回 Windows OS、本地 cwd、固定标记。
4. `test` 的实际本地退出码为 0。
5. 远端原生工具未替代本地项目操作。
6. 断线恢复只查询原 operation，不重复启动命令。
7. 撤销短期能力后，远端新请求被拒绝。

将相关记录填入 AT-001—AT-008、AT-032 等用例，不能只截一张 Agent 的成功回复。

## 7. 结束与保留

使用本机 `npm run revoke -- --config <host.json> --grant p0-developer` 撤销后续调用权；停止 SSH 隧道和测试 Host。检查本次启动的命令已退出。

保留本地操作数据库和远端私有事件目录用于核对；清理时只处理此次明确创建的目录。不会自动删除用户项目、模型登录或其他会话。
