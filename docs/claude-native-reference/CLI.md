# Claude CLI 命令与交互接口档案

核验日期：2026-11-09（Asia/Shanghai）。本机 CLI：**2.1.316**；SDK 声明：**0.3.312**。

本文件按“命令路径＋选项名”去重；同名选项在不同子命令中具有独立作用域。别名指向规范定义。范围是官方当前公开文档与本机帮助所声明的接口，不涵盖未公开或未来接口。机器清单见 [cli-inventory.json](cli-inventory.json)。

## 如何选入口

- Shell 启动与运维用 `claude ...`；会话中的 `/...` 不是同一种协议。
- 无界面调用使用 `-p` 和流式输入输出；审批和生命周期优先使用 [SDK 公开接口](SDK.md)，不要把界面按键当作稳定远程 API。
- 参数在文档存在、根帮助没列出，不能推导为不支持；须按运行环境和版本验证。
- 本次只执行帮助查询，没有登录、改配置、删除、发布、云任务或模型操作。

## 覆盖统计

- help_commands: 58
- canonical_commands: 65
- root_flags: 84
- scoped_subcommand_flags: 248
- slash_commands: 117
- slash_aliases: 26
- keybinding_actions: 144
- keybinding_contexts: 27
- interactive_key_rows: 120

## 根启动参数

参数值、可用模式和默认值以对应版本来源为准；本机根帮助表示该版本明确显示，不等于所有模式都可用。

| 规范参数 / 语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--add-dir <directories...>` | — | 增加文件访问目录 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--advisor <model>` | — | 选择顾问模型 | [官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--agent <agent>` | — | 选择本轮 Agent | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--agents <json-or-file>` | — | 定义自定义 Agent 集合 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--allow-dangerously-skip-permissions` | — | 允许后续选择 bypass，不立即启用 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--allowedTools, --allowed-tools <tools...>` | `--allowed-tools` | 配置工具允许规则 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--append-subagent-system-prompt` | — | 向子 Agent 追加系统指令 | [官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--append-subagent-system-prompt-file` | — | 从文件追加子 Agent 系统指令 | [官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--append-system-prompt <prompt>` | — | 追加系统指令 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--append-system-prompt-file` | — | 从文件追加系统指令 | [官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--autocompact <auto\|tokens>` | — | 设置自动压缩窗口 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--ax-screen-reader` | — | 启用读屏输出 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--bare` | — | 最小加载模式 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--betas <betas...>` | — | 选择 API beta 功能 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--bg, --background` | `--background` | 后台启动会话 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--brief` | — | 启用简短通信方式 | 本机根 --help |
| `--channels` | — | 选择事件输入通道 | [官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--chrome` | — | 启用 Chrome 集成 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--cloud [description\|session_id\|url]` | `--remote`（弃用） | 创建或连接云会话 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `-c, --continue` | `-c` | 恢复当前目录最近会话 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--dangerously-load-development-channels` | — | 允许开发通道 | [官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--dangerously-skip-permissions` | — | 直接启用权限绕过 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `-d, --debug [filter]` | `-d` | 调试类别过滤 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--debug-file <path>` | — | 指定调试日志 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--desktop` | — | 转到桌面应用 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--disable-slash-commands` | — | 禁用技能和会话命令 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--disallowedTools, --disallowed-tools <tools...>` | `--disallowed-tools` | 配置工具禁止规则 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--effort <level>` | — | 选择思考强度 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--enable-auto-mode` | — | 已于 2.1.111 移除，改用 --permission-mode auto | [官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--environment <environment_id>` | — | 选择自托管云环境 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--exclude-dynamic-system-prompt-sections` | — | 动态环境移入用户上下文；默认：`false` | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--exec` | — | 以 PTY 后台任务运行 Shell 命令；与 --bg 联用 | [官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--fallback-model <model>` | — | 配置模型回退顺序 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--file <specs...>` | — | 下载启动资源 | 本机根 --help |
| `--fork-session` | — | 恢复时生成独立会话 ID | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--forward-subagent-text` | — | 输出子 Agent 文本及思考；仅 print | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--from-pr [value]` | — | 按 PR 恢复会话 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `-h, --help` | `-h` | 查看帮助 | 本机根 --help |
| `--ide` | — | 自动连接唯一 IDE | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--include-hook-events` | — | 输出 Hook 生命周期 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--include-partial-messages` | — | 输出流式增量；仅 print | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--init` | — | 会话前运行 Setup:init（print 模式）；仅 print | [官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--init-only` | — | 运行 Setup/SessionStart 后退出 | [官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--input-format <format>` | — | 设置输入编码格式；值：`text`/`stream-json`；仅 print | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--json-schema <schema>` | — | 约束结构化输出；仅 print | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--maintenance` | — | 会话前运行 Setup:maintenance（print 模式）；仅 print | [官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--max-budget-usd <amount>` | — | 限制请求预算；仅 print | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--max-turns` | — | 限制交互轮数；仅 print | [官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--mcp-config <configs...>` | — | 指定 MCP 配置 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--model <model>` | — | 选择模型或别名 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `-n, --name <name>` | `-n` | 设置会话显示名 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--no-chrome` | — | 禁用 Chrome 集成 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--no-session-persistence` | — | 不持久化本次会话；仅 print | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--output-format <format>` | — | 设置结果输出格式；值：`text`/`json`/`stream-json`；仅 print | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--permission-mode <mode>` | — | 设置权限模式；值：`acceptEdits`/`auto`/`bypassPermissions`/`manual`/`dontAsk`/`plan` | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--permission-prompt-tool` | — | 指定权限审批工具 | [官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--permission-prompts <target>` | — | 指定权限审批接收方；值：`host`/`none`/`host` | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--plugin-dir <path>` | — | 加载本地插件；默认：`[]` | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--plugin-url <url>` | — | 加载 URL 插件包；默认：`[]` | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `-p, --print` | `-p` | 无交互运行并输出 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--prompt-suggestions [value]` | — | 控制建议输入事件；值：`true`/`false`/`1`/`0`/`yes`/`no`/`on`/`off`/`true` | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--ref <branch>` | — | 选择云会话代码分支 | [官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--remote-control [name]` | `--rc` | 启动远程控制 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--remote-control-session-name-prefix <prefix>` | — | 远控会话名称前缀；默认：`hostname` | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--replay-user-messages` | — | 回显已接收的流式用户消息 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--restricted` | — | 限制原生工具及配置加载 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `-r, --resume [value]` | `-r` | 按指定 ID 或名称恢复 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--resume-drops-turn <uuid>` | — | 声明拟丢弃轮次并执行截断校验；SDK `resumeDropsTurn` | [官方](https://code.claude.com/docs/en/agent-sdk/typescript#options) |
| `--resume-session-at <uuid>` | — | 恢复到最后保留记录 UUID（包含）；SDK `resumeSessionAt` | [官方](https://code.claude.com/docs/en/agent-sdk/typescript#options) |
| `--safe-mode` | — | 故障排查时禁用自定义扩展 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--session-id <uuid>` | — | 指定目标会话 UUID | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--setting-sources <sources>` | — | 选择配置来源 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--settings <file-or-json>` | — | 叠加配置文件或 JSON | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--strict-mcp-config` | — | 仅使用明确提供的 MCP | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--system-prompt <prompt>` | — | 替换系统指令 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--system-prompt-file` | — | 从文件替换系统指令 | [官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--system-prompt-snapshot <on\|off>` | — | 控制系统指令快照；值：`on`/`off` | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--teammate-mode` | — | 设置团队成员运行方式 | [官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--teleport [session]` | — | 拉取远端会话 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--tmux` | — | 工作树使用 tmux | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--tools <tools...>` | — | 设置原生工具集合 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `--verbose` | — | 增加输出细节 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `-v, --version` | `-v` | 打印版本 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |
| `-w, --worktree [name]` | `-w` | 创建隔离 git 工作树 | 本机根 --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-flags) |

### 联合约束

- `--fork-session` 是启动选项；SDK `forkSession()` 是独立历史复制函数，两者不是同一性能路径。
- `--resume-session-at` 包含目标 UUID；编辑重发需要旧输入之前的最后保留记录。
- `--resume-drops-turn` 校验截断范围；确定性拒绝不能通过删除保护或重发绕过。
- 以上两项属于 SDK / print 启动；交互式恢复不保证执行同样截断逻辑。
- 输入回显、模型结果与进程退出是不同证据；流式确认需要输入和输出双方 `stream-json`。
- 权限模式、审批接收方、allow/deny 规则、工具集合分别起作用；隔离配置也不取消管理员策略。
- 本机权限帮助出现 `manual`，固定 SDK 可能保留 `default` 等枚举，应按运行版本核验。
- 系统提示快照会影响恢复后的参数生效；新建、恢复和压缩应分开验证。

## Shell 命令与专属选项

带登录、创建、安装、更新、删除、停止、发布或执行任务的入口会改变状态。下表只描述接口；本次未执行这些动作。

### `claude`

用途：启动会话。语法：`claude [options] [command] [prompt]`。

来源：本机 claude --help。

根选项统一见上表。

### `claude agents`

用途：列出或管理后台会话。语法：`claude agents [options]`。

来源：本机 claude agents --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--add-dir <directory>` | — | 增加文件访问目录 | 本机 claude agents --help |
| `--agent <agent>` | — | 选择本轮 Agent | 本机 claude agents --help |
| `--all` | — | 作用于全部条目 | 本机 claude agents --help |
| `--allow-dangerously-skip-permissions` | — | 允许后续选择 bypass，不立即启用 | 本机 claude agents --help |
| `--cwd <path>` | — | 按工作目录筛选 | 本机 claude agents --help |
| `--dangerously-skip-permissions` | — | 直接启用权限绕过 | 本机 claude agents --help |
| `--effort <level>` | — | 选择思考强度 | 本机 claude agents --help |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude agents --help |
| `--json` | — | 输出机器可读 JSON | 本机 claude agents --help |
| `--mcp-config <config>` | — | 指定 MCP 配置 | 本机 claude agents --help |
| `--model <model>` | — | 选择模型或别名 | 本机 claude agents --help |
| `--permission-mode <mode>` | — | 设置权限模式 | 本机 claude agents --help |
| `--plugin-dir <path>` | — | 加载本地插件 | 本机 claude agents --help |
| `--restricted` | — | 限制原生工具及配置加载 | 本机 claude agents --help |
| `--setting-sources <sources>` | — | 选择配置来源 | 本机 claude agents --help |
| `--settings <file-or-json>` | — | 叠加配置文件或 JSON | 本机 claude agents --help |
| `--strict-mcp-config` | — | 仅使用明确提供的 MCP | 本机 claude agents --help |

### `claude attach`

用途：连接后台会话终端。语法：`claude attach <id\|name>`。

来源：本机 claude attach --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

已核对来源未提供独立选项表；不据此推定根参数可任意继承。

### `claude auth`

用途：身份认证命令组。语法：`claude auth [options] [command]`。

来源：本机 claude auth --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude auth --help |

### `claude auth login`

用途：登录。语法：`claude auth login [options]`。

来源：本机 claude auth login --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--claudeai` | — | 使用 Claude 订阅登录 | 本机 claude auth login --help |
| `--console` | — | 使用 Console 身份 | 本机 claude auth login --help |
| `--email <email>` | — | 指定登录邮箱 | 本机 claude auth login --help |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude auth login --help |
| `--sso` | — | 使用 SSO 登录 | 本机 claude auth login --help |

### `claude auth logout`

用途：退出登录。语法：`claude auth logout [options]`。

来源：本机 claude auth logout --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude auth logout --help |

### `claude auth status`

用途：读取登录状态。语法：`claude auth status [options]`。

来源：本机 claude auth status --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

官方契约：默认输出 JSON；已登录退出码为 `0`，未登录为 `1`，因此不能将所有非零退出都视作探测失败。`authMethod` 的公开值为 `none`、`claude.ai`、`oauth_token`、`api_key`、`api_key_helper`、`third_party`。`configDirectory` 自 CLI 2.1.268 起指明实际配置目录。

Crossnode 适配：显式认证诊断在实际执行用户及选定的 `CLAUDE_CONFIG_DIR` 下调用该命令；只投影认证类别、发现状态和失败原因，不返回邮箱、组织、令牌或原始输出。若返回配置目录则与选定目录核对，旧版缺少该字段不误判成未登录。此状态不证明凭据可向服务商发起请求、额度可用或模型可用，也不放入每轮发消息路径。相关本地隔离夹具覆盖见 `tests/claude-auth-diagnostics.test.ts`；夹具结果不替代目标服务器版本实测。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude auth status --help |
| `--json` | — | 输出机器可读 JSON | 本机 claude auth status --help |
| `--text` | — | 输出文本 | 本机 claude auth status --help |

### `claude auto-mode`

用途：自动审批配置命令组。语法：`claude auto-mode [options] [command]`。

来源：本机 claude auto-mode --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude auto-mode --help |

### `claude auto-mode config`

用途：读取生效配置。语法：`claude auto-mode config [options]`。

来源：本机 claude auto-mode config --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude auto-mode config --help |

### `claude auto-mode critique`

用途：检查自动审批配置。语法：`claude auto-mode critique [options]`。

来源：本机 claude auto-mode critique --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude auto-mode critique --help |
| `--model <model>` | — | 选择模型或别名 | 本机 claude auto-mode critique --help |

### `claude auto-mode defaults`

用途：读取默认规则。语法：`claude auto-mode defaults [options]`。

来源：本机 claude auto-mode defaults --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude auto-mode defaults --help |
| `--label <prefix>` | — | 按标签筛选 | 本机 claude auto-mode defaults --help |

### `claude auto-mode reset`

用途：恢复默认配置。语法：`claude auto-mode reset [options]`。

来源：本机 claude auto-mode reset --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude auto-mode reset --help |
| `-y, --yes` | `-y` | 跳过该命令的确认 | 本机 claude auto-mode reset --help |

### `claude daemon`

用途：后台 supervisor 管理。语法：`claude daemon [subcommand] [options]`。

来源：本机 claude daemon --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--json-path <p>` | — | 守护进程配置路径 | 本机 claude daemon --help |
| `--log-file <p>` | — | 日志路径 | 本机 claude daemon --help |
| `--help, -h` | `-h` | 查看帮助 | 本机 claude daemon --help |

### `claude daemon logs`

用途：订阅 supervisor 日志。语法：`claude daemon logs`。

来源：[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)；本机 claude daemon --help。

已核对来源未提供独立选项表；不据此推定根参数可任意继承。

### `claude daemon run`

用途：前台运行 supervisor。语法：`claude daemon run`。

来源：[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)；本机 claude daemon --help。

已核对来源未提供独立选项表；不据此推定根参数可任意继承。

### `claude daemon status`

用途：读取 supervisor 状态。语法：`claude daemon status`。

来源：[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)；本机 claude daemon --help。

已核对来源未提供独立选项表；不据此推定根参数可任意继承。

### `claude daemon stop`

用途：停止 supervisor。语法：`claude daemon stop --any`。

来源：[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)；本机 claude daemon --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--any` | — | 允许停止按需 supervisor | [官方](https://code.claude.com/docs/en/cli-reference#cli-commands) |
| `--keep-workers` | — | 关闭 supervisor 时保留 workers | [官方](https://code.claude.com/docs/en/cli-reference#cli-commands) |

### `claude daemon uninstall`

用途：卸载后台服务。语法：`claude daemon uninstall`。

来源：本机 claude daemon --help。

已核对来源未提供独立选项表；不据此推定根参数可任意继承。

### `claude doctor`

用途：读取安装与配置诊断。语法：`claude doctor [options]`。

来源：本机 claude doctor --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude doctor --help |

### `claude gateway`

用途：启动企业认证/遥测网关。语法：`claude gateway [options]`。

来源：本机 claude gateway --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--config <path>` | — | 指定配置文件或设置值 | 本机 claude gateway --help |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude gateway --help |

### `claude import`

用途：导入其他 Agent 配置。语法：`claude import [options] [source]`。

来源：本机 claude import --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--dry-run` | — | 预览而不应用 | 本机 claude import --help |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude import --help |
| `--yes` | — | 跳过该命令的确认 | 本机 claude import --help |

### `claude install`

用途：安装指定版本。语法：`claude install [options] [target]`。

来源：本机 claude install --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--force` | — | 强制执行允许的覆盖 | 本机 claude install --help |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude install --help |

### `claude logs`

用途：读取后台输出。语法：`claude logs <id\|name>`。

来源：本机 claude logs --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

已核对来源未提供独立选项表；不据此推定根参数可任意继承。

### `claude mcp`

用途：MCP 命令组。语法：`claude mcp [options] [command]`。

来源：本机 claude mcp --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude mcp --help |

### `claude mcp add`

用途：登记 MCP 服务。语法：`claude mcp add [options] <name> <commandOrUrl> [args...]`。

来源：本机 claude mcp add --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--callback-port <port>` | — | 指定 OAuth 回调端口 | 本机 claude mcp add --help |
| `--client-id <clientId>` | — | 设置 OAuth client ID | 本机 claude mcp add --help |
| `--client-secret` | — | 设置 OAuth client secret | 本机 claude mcp add --help |
| `-e, --env <env...>` | `-e` | 设置子进程环境项 | 本机 claude mcp add --help |
| `-H, --header <header...>` | `-H` | 配置 HTTP 头 | 本机 claude mcp add --help |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude mcp add --help |
| `-s, --scope <scope>` | `-s` | 指定配置作用域 | 本机 claude mcp add --help |
| `-t, --transport <transport>` | `-t` | 选择 MCP 传输 | 本机 claude mcp add --help |

### `claude mcp add-from-claude-desktop`

用途：从桌面配置导入 MCP。语法：`claude mcp add-from-claude-desktop [options]`。

来源：本机 claude mcp add-from-claude-desktop --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude mcp add-from-claude-desktop --help |
| `-s, --scope <scope>` | `-s` | 指定配置作用域 | 本机 claude mcp add-from-claude-desktop --help |

### `claude mcp add-json`

用途：按 JSON 登记 MCP。语法：`claude mcp add-json [options] <name> <json>`。

来源：本机 claude mcp add-json --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--client-secret` | — | 设置 OAuth client secret | 本机 claude mcp add-json --help |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude mcp add-json --help |
| `-s, --scope <scope>` | `-s` | 指定配置作用域 | 本机 claude mcp add-json --help |

### `claude mcp get`

用途：读取服务配置。语法：`claude mcp get [options] <name>`。

来源：本机 claude mcp get --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude mcp get --help |

### `claude mcp list`

用途：列出 MCP 服务。语法：`claude mcp list [options]`。

来源：本机 claude mcp list --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude mcp list --help |

### `claude mcp login`

用途：执行 MCP OAuth 登录。语法：`claude mcp login [options] <name>`。

来源：本机 claude mcp login --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude mcp login --help |
| `--no-browser` | — | 不自动打开浏览器 | 本机 claude mcp login --help |

### `claude mcp logout`

用途：清除 MCP OAuth 登录。语法：`claude mcp logout [options] <name>`。

来源：本机 claude mcp logout --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude mcp logout --help |

### `claude mcp remove`

用途：移除 MCP 服务。语法：`claude mcp remove [options] <name>`。

来源：本机 claude mcp remove --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude mcp remove --help |
| `-s, --scope <scope>` | `-s` | 指定配置作用域 | 本机 claude mcp remove --help |

### `claude mcp reset-project-choices`

用途：清除项目 MCP 选择。语法：`claude mcp reset-project-choices [options]`。

来源：本机 claude mcp reset-project-choices --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude mcp reset-project-choices --help |

### `claude mcp serve`

用途：以 MCP 服务方式暴露 Claude。语法：`claude mcp serve [options]`。

来源：本机 claude mcp serve --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-d, --debug` | `-d` | 调试类别过滤 | 本机 claude mcp serve --help |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude mcp serve --help |
| `--verbose` | — | 增加输出细节 | 本机 claude mcp serve --help |

### `claude plugin`

用途：插件命令组。语法：`claude plugin\|plugins [options] [command]`。

来源：本机 claude plugin --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。别名：`claude plugins`。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin --help |

### `claude plugin configure`

用途：配置插件选项。语法：`claude plugin configure [options] <plugin>`。

来源：本机 claude plugin configure --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin configure --help |
| `--json` | — | 输出机器可读 JSON | 本机 claude plugin configure --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--values-stdin` | — | 从标准输入读取配置值 | 本机 claude plugin configure --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |

### `claude plugin details`

用途：查询插件详情。语法：`claude plugin details [options] <name>`。

来源：本机 claude plugin details --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin details --help |

### `claude plugin disable`

用途：禁用插件。语法：`claude plugin disable [options] [plugin]`。

来源：本机 claude plugin disable --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-a, --all` | `-a` | 作用于全部条目 | 本机 claude plugin disable --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin disable --help |
| `--json` | — | 输出机器可读 JSON | 本机 claude plugin disable --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-s, --scope <scope>` | `-s` | 指定配置作用域 | 本机 claude plugin disable --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |

### `claude plugin enable`

用途：启用插件。语法：`claude plugin enable [options] <plugin>`。

来源：本机 claude plugin enable --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin enable --help |
| `--json` | — | 输出机器可读 JSON | 本机 claude plugin enable --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-s, --scope <scope>` | `-s` | 指定配置作用域 | 本机 claude plugin enable --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |

### `claude plugin eval`

用途：运行插件评测。语法：`claude plugin eval [options] [command] [target]`。

来源：本机 claude plugin eval --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--ablation <mode>` | — | 对照/消融模式 | 本机 claude plugin eval --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--allow-real-servers` | — | 允许评测访问真实 MCP | 本机 claude plugin eval --help |
| `--allow-tools <tools...>` | — | 允许评测工具 | 本机 claude plugin eval --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--case <glob>` | — | 选择评测用例 | 本机 claude plugin eval --help |
| `-j, --concurrency <n>` | `-j` | 并行数量 | 本机 claude plugin eval --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--disallow-tools <tools...>` | — | 禁止评测工具 | 本机 claude plugin eval --help |
| `--eval-dir <dir>` | — | 选择评测目录 | 本机 claude plugin eval --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin eval --help |
| `--json [path]` | — | 输出机器可读 JSON | 本机 claude plugin eval --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--judge-model <model>` | — | 选择评审模型 | 本机 claude plugin eval --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--keep-temp` | — | 保留临时目录 | 本机 claude plugin eval --help |
| `--max-cost-usd <usd>` | — | 评测费用上限 | 本机 claude plugin eval --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--mocks <mode>` | — | 指定模拟依赖 | 本机 claude plugin eval --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--model <model>` | — | 选择模型或别名 | 本机 claude plugin eval --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--no-publish` | — | 不发布 | 本机 claude plugin eval --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--no-scaffold` | — | 不创建模板 | 本机 claude plugin eval --help |
| `--output-dir <dir>` | — | 输出目录 | 本机 claude plugin eval --help |
| `--publish-report` | — | 发布评测报告 | 本机 claude plugin eval --help |
| `--report <path>` | — | 报告输出形式 | 本机 claude plugin eval --help |
| `--runs <n>` | — | 每用例运行次数 | 本机 claude plugin eval --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--scaffold` | — | 创建模板文件 | 本机 claude plugin eval --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--tag <tag...>` | — | 插件发布标签 | 本机 claude plugin eval --help |
| `--threshold <0..1>` | — | 通过阈值 | 本机 claude plugin eval --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--trust-plugin` | — | 声明信任插件 | 本机 claude plugin eval --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--verbose` | — | 增加输出细节 | 本机 claude plugin eval --help |

### `claude plugin eval init`

用途：初始化评测目录。语法：`claude plugin eval init [options] [name]`。

来源：本机 claude plugin eval init --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--bare` | — | 最小加载模式 | 本机 claude plugin eval init --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--eval-dir <dir>` | — | 选择评测目录 | 本机 claude plugin eval init --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin eval init --help |
| `-i, --interactive` | `-i` | 逐项交互确认 | 本机 claude plugin eval init --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |

### `claude plugin init`

用途：创建插件项目。语法：`claude plugin init\|new [options] <name>`。

来源：本机 claude plugin init --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。别名：`claude plugin new`。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--author <name>` | — | 设置作者 | 本机 claude plugin init --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--author-email <email>` | — | 设置作者邮箱 | 本机 claude plugin init --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--description <text>` | — | 设置说明 | 本机 claude plugin init --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-f, --force` | `-f` | 强制执行允许的覆盖 | 本机 claude plugin init --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin init --help |
| `--with <components...>` | — | 选择模板组件 | 本机 claude plugin init --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |

### `claude plugin install`

用途：安装插件。语法：`claude plugin install\|i [options] <plugin>`。

来源：本机 claude plugin install --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。别名：`claude plugin i`。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--accept-command <sha256>` | — | 按命令摘要确认安装 | 本机 claude plugin install --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--config <key=value>` | — | 指定配置文件或设置值 | 本机 claude plugin install --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin install --help |
| `--json` | — | 输出机器可读 JSON | 本机 claude plugin install --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--marketplace <source>` | — | 指定插件市场 | 本机 claude plugin install --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--registry <url>` | — | 插件注册目标 | 本机 claude plugin install --help |
| `-s, --scope <scope>` | `-s` | 指定配置作用域 | 本机 claude plugin install --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-y, --yes` | `-y` | 跳过该命令的确认 | 本机 claude plugin install --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |

### `claude plugin list`

用途：列出插件。语法：`claude plugin list [options]`。

来源：本机 claude plugin list --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--available` | — | 包含可用但未安装条目 | 本机 claude plugin list --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--data-size [plugin]` | — | 统计数据大小 | 本机 claude plugin list --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin list --help |
| `--json` | — | 输出机器可读 JSON | 本机 claude plugin list --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |

### `claude plugin marketplace`

用途：市场命令组。语法：`claude plugin marketplace [options] [command]`。

来源：本机 claude plugin marketplace --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin marketplace --help |

### `claude plugin marketplace add`

用途：登记市场。语法：`claude plugin marketplace add [options] <source>`。

来源：本机 claude plugin marketplace add --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--claudeai` | — | 使用 Claude 订阅登录 | 本机 claude plugin marketplace add --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin marketplace add --help |
| `--json` | — | 输出机器可读 JSON | 本机 claude plugin marketplace add --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--scope <scope>` | — | 指定配置作用域 | 本机 claude plugin marketplace add --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--sparse <paths...>` | — | 选择稀疏检出路径 | 本机 claude plugin marketplace add --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |

### `claude plugin marketplace list`

用途：列出市场。语法：`claude plugin marketplace list [options]`。

来源：本机 claude plugin marketplace list --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin marketplace list --help |
| `--json` | — | 输出机器可读 JSON | 本机 claude plugin marketplace list --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |

### `claude plugin marketplace remove`

用途：移除市场。语法：`claude plugin marketplace remove\|rm [options] <name>`。

来源：本机 claude plugin marketplace remove --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。别名：`claude plugin marketplace rm`。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin marketplace remove --help |
| `--json` | — | 输出机器可读 JSON | 本机 claude plugin marketplace remove --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--scope <scope>` | — | 指定配置作用域 | 本机 claude plugin marketplace remove --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |

### `claude plugin marketplace update`

用途：更新市场索引。语法：`claude plugin marketplace update [options] [name]`。

来源：本机 claude plugin marketplace update --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin marketplace update --help |
| `--json` | — | 输出机器可读 JSON | 本机 claude plugin marketplace update --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |

### `claude plugin prune`

用途：移除无引用依赖。语法：`claude plugin prune\|autoremove [options]`。

来源：本机 claude plugin prune --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。别名：`claude plugin autoremove`。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--dry-run` | — | 预览而不应用 | 本机 claude plugin prune --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin prune --help |
| `-s, --scope <scope>` | `-s` | 指定配置作用域 | 本机 claude plugin prune --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-y, --yes` | `-y` | 跳过该命令的确认 | 本机 claude plugin prune --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |

### `claude plugin tag`

用途：创建发布标签。语法：`claude plugin tag [options] [path]`。

来源：本机 claude plugin tag --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--dry-run` | — | 预览而不应用 | 本机 claude plugin tag --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-f, --force` | `-f` | 强制执行允许的覆盖 | 本机 claude plugin tag --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin tag --help |
| `-m, --message <msg>` | `-m` | 标签说明 | 本机 claude plugin tag --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--push` | — | 推送发布结果 | 本机 claude plugin tag --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--remote <name>` | — | 远程会话入口 | 本机 claude plugin tag --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |

### `claude plugin test`

用途：运行插件测试。语法：`claude plugin test [dir]`。

来源：本机 claude plugin test --help。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin test --help |

### `claude plugin uninstall`

用途：卸载插件。语法：`claude plugin uninstall\|remove [options] <plugin>`。

来源：本机 claude plugin uninstall --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。别名：`claude plugin remove`。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin uninstall --help |
| `--json` | — | 输出机器可读 JSON | 本机 claude plugin uninstall --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--keep-data` | — | 保留持久数据 | 本机 claude plugin uninstall --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--prune` | — | 清理无引用依赖 | 本机 claude plugin uninstall --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-s, --scope <scope>` | `-s` | 指定配置作用域 | 本机 claude plugin uninstall --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-y, --yes` | `-y` | 跳过该命令的确认 | 本机 claude plugin uninstall --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |

### `claude plugin update`

用途：更新插件。语法：`claude plugin update [options] <plugin>`。

来源：本机 claude plugin update --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--accept-command <sha256>` | — | 按命令摘要确认安装 | 本机 claude plugin update --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin update --help |
| `--json` | — | 输出机器可读 JSON | 本机 claude plugin update --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-s, --scope <scope>` | `-s` | 指定配置作用域 | 本机 claude plugin update --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `-y, --yes` | `-y` | 跳过该命令的确认 | 本机 claude plugin update --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |

### `claude plugin validate`

用途：验证插件配置。语法：`claude plugin validate [options] <path>`。

来源：本机 claude plugin validate --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude plugin validate --help |
| `--json` | — | 输出机器可读 JSON | 本机 claude plugin validate --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |
| `--profile <name>` | — | 选择配置 Profile | 本机 claude plugin validate --help |
| `--strict` | — | 严格检查 | 本机 claude plugin validate --help；[官方](https://code.claude.com/docs/en/plugins/cli-reference) |

### `claude purge`

用途：删除本机项目会话数据。语法：`claude purge [options] [path]`。

来源：本机 claude purge --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--all` | — | 作用于全部条目 | 本机 claude purge --help |
| `--dry-run` | — | 预览而不应用 | 本机 claude purge --help |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude purge --help |
| `-i, --interactive` | `-i` | 逐项交互确认 | 本机 claude purge --help |
| `-y, --yes` | `-y` | 跳过该命令的确认 | 本机 claude purge --help |

### `claude remote-control`

用途：启动远程控制服务。语法：`claude remote-control`。

来源：[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--name "My Project"` | — | 设置会话显示名 | [官方](https://code.claude.com/docs/en/remote-control) |
| `--remote-control-session-name-prefix <prefix>` | — | 远控会话名称前缀 | [官方](https://code.claude.com/docs/en/remote-control) |
| `-c, --continue` | `-c` | 恢复当前目录最近会话 | [官方](https://code.claude.com/docs/en/remote-control) |
| `--session-id <id>` | — | 指定目标会话 UUID | [官方](https://code.claude.com/docs/en/remote-control) |
| `--spawn <mode>` | — | 远控创建会话的方式 | [官方](https://code.claude.com/docs/en/remote-control) |
| `--capacity <N>` | — | 并发会话容量 | [官方](https://code.claude.com/docs/en/remote-control) |
| `--permission-mode <mode>` | — | 设置权限模式 | [官方](https://code.claude.com/docs/en/remote-control) |
| `--chrome / --no-chrome` | `--no-chrome` | 启用 Chrome 集成 | [官方](https://code.claude.com/docs/en/remote-control) |
| `-d, --debug[=<filter>]` | `-d` | 调试类别过滤 | [官方](https://code.claude.com/docs/en/remote-control) |
| `--debug-file <path>` | — | 指定调试日志 | [官方](https://code.claude.com/docs/en/remote-control) |
| `--verbose` | — | 增加输出细节 | [官方](https://code.claude.com/docs/en/remote-control) |
| `--sandbox, --no-sandbox` | `--no-sandbox` | 远控入口已于 2.1.300 移除；传入会报错 | [官方](https://code.claude.com/docs/en/remote-control) |

### `claude respawn`

用途：重启后台会话。语法：`claude respawn <id>\|--all`。

来源：本机 claude respawn --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

已核对来源未提供独立选项表；不据此推定根参数可任意继承。

### `claude rm`

用途：删除已停止后台会话。语法：`claude rm <id> [--discard-unpushed <commit>@<worktree-id>] [--force-remove-worktree <worktree-id>]`。

来源：本机 claude rm --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

已核对来源未提供独立选项表；不据此推定根参数可任意继承。

### `claude self-hosted-runner`

用途：承接自托管云会话。语法：`claude self-hosted-runner [options]`。

来源：本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--api-url <url>` | — | 服务 API 地址 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--environment-secret-file <path>` | `--pool-secret-file` | 环境密钥文件 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--lock-to-account <id>` | — | 锁定运行账号 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--client-label <label>` | — | 注册观察标签 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--proxy-authorization-command <shell command>` | — | 动态代理认证命令 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--proxy-authorization-file <path>` | — | 代理认证文件 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--agent-proxy-url <url>` | — | 会话代理地址 | 本机 claude self-hosted-runner --help |
| `--capacity <n>` | — | 并发会话容量 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--base-dir <path>` | — | 工作目录根 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--exec-path <path>` | — | 会话 CLI 可执行文件 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--hooks-dir <path>` | — | 生命周期脚本目录 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--session-stop-grace-sec <n>` | — | CLI 优雅停止等待 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--post-session-hook-timeout-sec <n>` | — | 结束 Hook 超时 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--checkout-hook-timeout-min <n>` | — | 检出 Hook 超时 | 本机 claude self-hosted-runner --help |
| `--drain-wait-sec <n>` | — | 退出前等待在途任务 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--drain-marker-file <path>` | — | 标注宿主计划排空 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--git-ssh-rewrite <host>` | — | 改写 git SSH 地址 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--git-host-rewrite <f>=<t>` | — | 改写 git 主机地址 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--use-anthropic-git-proxy` | — | 使用 Anthropic git 代理 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--configure-git` | — | 配置 git 身份与提交规则 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--push-outcome-on-release` | — | 释放前推送会话结果 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--trust-workspace [bool]` | — | 声明信任工作区 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--remove-session-state [bool]` | — | 清理已结束会话状态 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--diff-finds-nested-repository [bool]` | — | 差异检测嵌套仓库 | 本机 claude self-hosted-runner --help |
| `--confine-repo-settings <mode>` | — | 约束仓库设置作用域 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--server-auto-mode-lists <mode>` | — | 使用服务端自动审批列表 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--host-config-snapshot <disk\|memory>` | — | 宿主配置快照 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--health-port <port>` | — | 健康检查端口 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--log-level <level>` | — | 日志等级 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--log-file <path>` | — | 日志路径 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--exit-if-unused-min <n>` | — | 未分配任务时退出 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--drain-grace-sec <n>` | — | 空闲后的继续等待期 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--retire-at <epoch-seconds> Retire the runner at the given wall-clock time (absolute Unix timestamp, in` | — | 计划退役时间 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--defer-shutdown-max-min <m>` | — | 延迟排空的最长时间 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--release-idle-session-min <n>` | — | 用户空闲后释放会话 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--hold-idle-file <path>` | — | 保持空闲会话的标记文件 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--max-hold-min <n>` | — | 最长空闲保持时间 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--startup-timeout-min <n>` | — | 会话启动超时 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--kill-session-after-min <n>` | — | 会话生命周期上限 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--debug-token-dir <path>` | — | 调试令牌输出目录 | 本机 claude self-hosted-runner --help；[官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--help, -h` | `-h` | 查看帮助 | 本机 claude self-hosted-runner --help |

### `claude self-hosted-runner orchestrator`

用途：按队列派生 Runner。语法：`claude self-hosted-runner orchestrator`。

来源：[官方](https://code.claude.com/docs/en/self-hosted-environments-reference)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `--hook-concurrency <n>` | — | 派生 Hook 并发数 | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--hook-timeout <sec>` | — | 派生 Hook 超时 | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--expected-spawn-seconds <sec>` | — | 预计派生耗时 | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--min-idle <n>` | — | 保持最少空闲 Runner | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--shutdown-drain-sec <n>` | — | 关闭时排空等待 | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--debug-dir <path>` | — | 诊断输出目录 | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--scm-connector-host <host[:port]>` | — | SCM 连接目标 | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--scm-connector-id <n>` | — | SCM 连接标识 | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--scm-connector-provider <slug>` | — | SCM 服务提供方 | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--scm-connector-ca-file <path>` | — | SCM 证书文件 | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |
| `--scm-connector-host-rewrite <from>=<to_host:to_port>` | — | SCM 主机改写 | [官方](https://code.claude.com/docs/en/self-hosted-environments-reference) |

### `claude setup-token`

用途：创建长期登录凭证。语法：`claude setup-token [options]`。

来源：本机 claude setup-token --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude setup-token --help |

### `claude stop`

用途：停止后台会话。语法：`claude stop <id>`。

来源：本机 claude stop --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。别名：`claude kill`。

已核对来源未提供独立选项表；不据此推定根参数可任意继承。

### `claude ultrareview`

用途：运行云端代码审查。语法：`claude ultrareview [target] [options]`。

来源：本机 claude ultrareview --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude ultrareview --help |
| `--json` | — | 输出机器可读 JSON | 本机 claude ultrareview --help |
| `--no-post` | — | 不发布审查结果 | 本机 claude ultrareview --help |
| `--post` | — | 发布审查结果 | 本机 claude ultrareview --help |
| `--timeout <minutes>` | — | 配置超时 | 本机 claude ultrareview --help |
| `--trust-workspace` | — | 声明信任工作区 | 本机 claude ultrareview --help |

### `claude update`

用途：更新 CLI。语法：`claude update\|upgrade [options]`。

来源：本机 claude update --help；[官方](https://code.claude.com/docs/en/cli-reference#cli-commands)。别名：`claude upgrade`。

| 选项语法 | 别名 | 用途 | 来源 |
| --- | --- | --- | --- |
| `-h, --help` | `-h` | 查看帮助 | 本机 claude update --help |

## 会话命令与内置技能

来自官方完整目录。内置技能会执行 Agent 任务，不是确定性管理 RPC；账号、平台、策略和功能开关可能影响显示。移除项保留作迁移记录。

| 规范命令 / 语法 | 别名 | 类型 | 用途 |
| --- | --- | --- | --- |
| `/add-dir <path>` | — | 会话命令 | 增加文件访问目录 |
| `/advisor [model\|off]` | — | 会话命令 | 设置顾问模型 |
| `/agents` | — | 会话命令 | 管理子 Agent 入口 |
| `/artifact-capabilities` | — | 内置技能 | 加载制品能力资料 |
| `/artifact-diagramming` | — | 内置技能 | 加载图解指导 |
| `/artifacts` | — | 会话命令 | 查找和附加制品 |
| `/auto-mode-setup` | — | 会话命令 | 生成自动审批配置 |
| `/autocompact [auto\|<tokens>]` | — | 会话命令 | 设置自动压缩窗口 |
| `/autofix-pr [prompt]` | — | 会话命令 | 启动 PR 自动修复 |
| `/background [prompt]` | `/bg` | 会话命令 | 当前会话转后台 |
| `/batch <instruction>` | — | 内置技能 | 批量并行代码修改 |
| `/branch [name]` | — | 会话命令 | 切换到独立会话副本 |
| `/btw [question]` | — | 会话命令 | 会话外旁支提问 |
| `/bug [report]` | `/share` | 会话命令 | 提交问题报告 |
| `/cd <path>` | — | 会话命令 | 切换工作目录 |
| `/chrome` | — | 会话命令 | 配置浏览器集成 |
| `/claude-api [migrate\|upgrade\|api-version\|managed-agents-onboard\|managed-agents-secure\|prompt-audit\|cost-optimize\|build-eval\|hillclimb\|preserved-thinking-migration]` | — | 内置技能 | 加载 API 开发资料 |
| `/claude-in-chrome [task]` | — | 内置技能 | 执行浏览器任务 |
| `/clear [name]` | `/reset`、`/new` | 会话命令 | 清空当前上下文 |
| `/code-review [low\|medium\|high\|xhigh\|max\|ultra] [--fix] [--comment] [--max-findings n\|all\|default] [pr#\|branch\|path]` | `/review`、`/ultrareview` → `/code-review ultra` | 内置技能 | 执行代码审查 |
| `/color [color\|default]` | — | 会话命令 | 会话提示条颜色 |
| `/compact [instructions]` | — | 会话命令 | 压缩会话上下文 |
| `/config [key=value ...]` | `/settings` | 会话命令 | 查看或修改设置 |
| `/context [all]` | — | 会话命令 | 查看上下文占用 |
| `/copy [N]` | — | 会话命令 | 复制回答 |
| `/dataviz [request]` | — | 内置技能 | 创建数据可视化 |
| `/debug [description]` | — | 内置技能 | 诊断当前故障 |
| `/deep-research <question>` | — | 会话命令 | 开展深度研究 |
| `/design [brief]` | — | 内置技能 | 执行设计任务 |
| `/design consent, /design revoke` | — | 会话命令 | 管理设计资料同意 |
| `/design-login` | — | 会话命令 | 登录设计服务 |
| `/design-sync [hint]` | — | 内置技能 | 同步设计状态 |
| `/desktop` | `/app` | 会话命令 | 转入桌面端 |
| `/diff` | — | 会话命令 | 查看文件差异 |
| `/doctor [prompt-audit [path]]` | `/checkup` | 内置技能 | 配置检查和修复 |
| `/effort [level\|auto\|status\|ultracode [on\|off]]` | — | 会话命令 | 选择思考强度 |
| `/exit` | `/quit` | 会话命令 | 退出会话 |
| `/export [filename]` | — | 会话命令 | 导出对话 |
| `/fast [on\|off]` | — | 会话命令 | 切换快速模式 |
| `/feedback [report]` | — | 会话命令 | 反馈入口 |
| `/fewer-permission-prompts` | — | 内置技能 | 减少重复权限提示 |
| `/focus` | — | 会话命令 | 切换专注界面 |
| `/fork [prompt]` | — | 会话命令 | 复制到后台会话 |
| `/goal [condition\|clear]` | — | 会话命令 | 设置持续目标 |
| `/heapdump` | — | 会话命令 | 输出内存诊断 |
| `/help` | — | 会话命令 | 显示帮助 |
| `/hooks` | — | 会话命令 | 检查 Hook |
| `/ide` | — | 会话命令 | 连接 IDE |
| `/import [codex\|gemini\|cursor] [--dry-run] [--yes]` | — | 会话命令 | 导入其他工具配置 |
| `/init` | — | 会话命令 | 初始化项目说明 |
| `/insights` | — | 会话命令 | 分析使用习惯 |
| `/install-github-app` | — | 会话命令 | 安装 GitHub 集成 |
| `/install-slack-app` | — | 会话命令 | 安装 Slack 集成 |
| `/keybindings` | — | 会话命令 | 编辑键位 |
| `/list-agents` | `/peers` | 会话命令 | 列出会话 Agent |
| `/login` | — | 会话命令 | 登录 |
| `/logout` | — | 会话命令 | 退出登录 |
| `/loop [interval] [prompt]` | `/proactive` | 内置技能 | 会话内周期任务 |
| `/mcp [reconnect (<server>\|all)\|enable\|disable [<server>\|all]]` | — | 会话命令 | 管理 MCP 连接 |
| `/memory` | — | 会话命令 | 管理记忆 |
| `/mobile` | `/ios`、`/android` | 会话命令 | 移动端入口 |
| `/model [model]` | — | 会话命令 | 切换模型 |
| `/output-style [style]` | — | 会话命令 | 设置输出风格 |
| `/passes` | — | 会话命令 | 分享通行资格 |
| `/permissions` | `/allowed-tools` | 会话命令 | 管理权限规则 |
| `/plan [description]` | — | 会话命令 | 进入计划模式 |
| `/plugin [subcommand]` | — | 会话命令 | 插件管理入口 |
| `/plugin-authoring` | — | 会话命令 | 插件创作指导 |
| `/powerup` | — | 会话命令 | 扩展使用能力 |
| `/pr-comments [PR]` | — | 会话命令 | 获取 PR 评论 |
| `/privacy-settings` | — | 会话命令 | 隐私选项 |
| `/radio` | — | 会话命令 | 语音播报控制 |
| `/rate-limit-options` | — | 会话命令 | 限额等待策略 |
| `/recap` | — | 会话命令 | 回顾当前会话 |
| `/release-notes` | — | 会话命令 | 查看更新说明 |
| `/reload-plugins [--force]` | — | 会话命令 | 重载插件 |
| `/reload-skills` | — | 会话命令 | 重载技能 |
| `/remote-control` | `/rc` | 会话命令 | 远程控制入口 |
| `/remote-env` | — | 会话命令 | 云端环境选择 |
| `/rename [name]` | — | 会话命令 | 重命名会话 |
| `/restart` | `/update` | 会话命令 | 重启并保留会话 |
| `/resume [session]` | `/continue` | 会话命令 | 恢复历史会话 |
| `/rewind` | `/checkpoint`、`/undo` | 会话命令 | 回退对话或文件 |
| `/run` | — | 内置技能 | 运行项目任务 |
| `/run-skill-generator` | — | 内置技能 | 生成运行技能 |
| `/sandbox` | — | 会话命令 | 沙箱设置 |
| `/schedule [description]` | `/routines` | 会话命令 | 定时任务入口 |
| `/scroll-speed` | — | 会话命令 | 滚动速度 |
| `/security-review` | — | 会话命令 | 安全审查 |
| `/setup-bedrock` | — | 会话命令 | 配置 Bedrock |
| `/setup-vertex` | — | 会话命令 | 配置 Vertex |
| `/simplify [target]` | — | 内置技能 | 简化当前代码 |
| `/skill-doctor` | — | 会话命令 | 诊断技能 |
| `/skills` | — | 会话命令 | 列出技能 |
| `/slides [brief]` | — | 内置技能 | 制作演示文稿 |
| `/status` | — | 会话命令 | 当前运行状态 |
| `/statusline` | — | 会话命令 | 配置状态栏 |
| `/stickers` | — | 会话命令 | 贴纸入口 |
| `/stop` | — | 会话命令 | 停止持续目标等工作 |
| `/subtask <task>` | — | 会话命令 | 派生会话内子任务 |
| `/tasks` | `/bashes` | 会话命令 | 管理后台任务 |
| `/team-onboarding` | — | 会话命令 | 生成团队上手说明 |
| `/teleport` | `/tp` | 会话命令 | 拉取云会话 |
| `/terminal-setup` | — | 会话命令 | 配置终端键位 |
| `/theme` | — | 会话命令 | 选择主题 |
| `/tui [default\|fullscreen]` | — | 会话命令 | 切换终端渲染器 |
| `/ultraplan <prompt>` | — | 已移除 | 已移除的云计划入口 |
| `/update-config [request]` | — | 内置技能 | 按描述修改配置 |
| `/upgrade` | — | 会话命令 | 套餐升级入口 |
| `/usage` | `/cost`、`/stats` | 会话命令 | 用量和额度 |
| `/usage-credits` | `/extra-usage` | 会话命令 | 额外额度入口 |
| `/verify` | — | 内置技能 | 运行并验证应用 |
| `/vim` | — | 会话命令 | 切换 Vim 输入 |
| `/voice [hold\|tap\|off]` | — | 会话命令 | 语音输入模式 |
| `/web-setup` | — | 会话命令 | 配置网页运行环境 |
| `/workflow-authoring` | — | 内置技能 | 工作流编写指导 |
| `/workflows` | — | 会话命令 | 工作流管理 |

来源：[官方命令目录](https://code.claude.com/docs/en/commands#all-commands)。

### 回退、分支与重发

`/rewind` 回退对话或文件并恢复草稿；`/branch` 切换到副本；`/fork` 通常复制到后台，其行为受 Agent view 影响；`/subtask` 派生会话内子任务。不能统一等价于复制 JSONL。
文件回退不撤销所有外部副作用；`Query.rewindFiles()` 不是对话回退。来源：[checkpointing](https://code.claude.com/docs/en/checkpointing)、[sessions](https://code.claude.com/docs/en/sessions)。

## 键盘与快捷输入

终端交互不等于无界面协议；按“上下文＋按键”去重。动作前提见 [interactive-mode](https://code.claude.com/docs/en/interactive-mode)。

| 上下文 | 按键/语法 | 动作索引 |
| --- | --- | --- |
| General controls | `Ctrl+C` | `中断或清空输入` |
| General controls | `Ctrl+X Ctrl+K` | `停止本会话后台子任务；需再次确认` |
| General controls | `Ctrl+D` | `退出会话` |
| General controls | `Ctrl+G or Ctrl+X Ctrl+E` | `在外部编辑器编辑草稿` |
| General controls | `Ctrl+L` | `重绘终端` |
| General controls | `Ctrl+O` | `切换完整对话查看器` |
| General controls | `Ctrl+R` | `搜索历史输入` |
| General controls | `Ctrl+V or Cmd+V (iTerm2) or Alt+V (Windows and WSL)` | `粘贴剪贴板图片` |
| General controls | `Ctrl+B` | `任务转入后台` |
| General controls | `Ctrl+T` | `切换任务清单` |
| General controls | `Ctrl+S` | `暂存/恢复草稿` |
| General controls | `Ctrl+Z` | `挂起进程` |
| General controls | `Left/Right arrows` | `切换对话框标签` |
| General controls | `Tab` | `接受补全或填写审批意见` |
| General controls | `Up/Down arrows or Ctrl+P/Ctrl+N` | `移动光标或浏览历史` |
| General controls | `Esc` | `中断任务或关闭对话框` |
| General controls | `Esc + Esc` | `清空草稿；空输入时打开回退` |
| General controls | `Ctrl+Enter or Ctrl+X Ctrl+S` | `立即发送队列消息` |
| General controls | `Shift+Tab, or Alt+M on Windows when the Node or Bun runtime doesn't enable VT input mode` | `循环权限模式` |
| General controls | `Option+P (macOS) or Alt+P (Windows/Linux)` | `选择模型` |
| General controls | `Option+T (macOS) or Alt+T (Windows/Linux)` | `切换扩展思考` |
| General controls | `Option+O (macOS) or Alt+O (Windows/Linux)` | `切换快速模式` |
| Text editing | `Ctrl+A` | `移动到行首` |
| Text editing | `Ctrl+E` | `移动到行尾` |
| Text editing | `Ctrl+K` | `删除至行尾` |
| Text editing | `Ctrl+U` | `删除至行首` |
| Text editing | `Ctrl+W` | `删除前一个空白分隔词` |
| Text editing | `Ctrl+Y` | `粘贴已删除文本` |
| Text editing | `Alt+Y (after Ctrl+Y)` | `轮换粘贴历史` |
| Text editing | `Alt+B` | `向前移动一词` |
| Text editing | `Alt+F` | `向后移动一词` |
| Text editing | `Alt+D` | `删除至词尾` |
| Text editing | `Ctrl+_ or Ctrl+Shift+-` | `撤销输入修改` |
| Theme and display | `Ctrl+T` | `切换代码高亮` |
| Multiline input | `Quick escape` | `插入多行文本：反斜线后回车` |
| Multiline input | `Option key` | `插入多行文本：Option+Enter` |
| Multiline input | `Shift+Enter` | `插入多行文本：Shift+Enter` |
| Multiline input | `Control sequence` | `插入多行文本：Ctrl+J` |
| Multiline input | `Paste mode` | `插入多行文本：直接粘贴` |
| Quick commands | `/ at start` | `打开命令/技能输入` |
| Quick commands | `! at start` | `Shell 输入模式` |
| Quick commands | `@` | `引用路径` |
| Quick commands | `:` | `表情短码` |
| Quick commands | `? on empty input` | `快捷键帮助` |
| Transcript viewer | `?` | `快捷键帮助` |
| Transcript viewer | `{ / }` | `跳转相邻用户输入` |
| Transcript viewer | `Ctrl+E` | `展开全部内容（传统渲染器）` |
| Transcript viewer | `[` | `输出对话到终端滚动缓冲` |
| Transcript viewer | `v` | `将对话临时文件交外部编辑器打开` |
| Transcript viewer | `q, Ctrl+C, Esc` | `离开完整对话查看器` |
| Voice input | `Hold or tap Space` | `语音输入` |
| Mode switching | `Esc or Ctrl+[` | `进入 Vim NORMAL 模式` |
| Mode switching | `i` | `光标前插入` |
| Mode switching | `I` | `行首插入` |
| Mode switching | `a` | `光标后插入` |
| Mode switching | `A` | `行尾插入` |
| Mode switching | `o` | `下方新行` |
| Mode switching | `O` | `上方新行` |
| Mode switching | `v` | `字符选择模式` |
| Mode switching | `V` | `整行选择模式` |
| Navigation (NORMAL mode) | `h/j/k/l` | `左/下/上/右移动` |
| Navigation (NORMAL mode) | `Space` | `右移` |
| Navigation (NORMAL mode) | `w` | `下一词` |
| Navigation (NORMAL mode) | `e` | `词尾` |
| Navigation (NORMAL mode) | `b` | `前一词` |
| Navigation (NORMAL mode) | `0` | `行首` |
| Navigation (NORMAL mode) | `$` | `行尾` |
| Navigation (NORMAL mode) | `^` | `首个非空白字符` |
| Navigation (NORMAL mode) | `gg` | `输入开头` |
| Navigation (NORMAL mode) | `G` | `最后一行开头` |
| Navigation (NORMAL mode) | `f{char}` | `跳到本行后续字符` |
| Navigation (NORMAL mode) | `F{char}` | `跳到本行前方字符` |
| Navigation (NORMAL mode) | `t{char}` | `跳到后续字符前` |
| Navigation (NORMAL mode) | `T{char}` | `跳到前方字符后` |
| Navigation (NORMAL mode) | `;` | `重复字符定位` |
| Navigation (NORMAL mode) | `,` | `反向重复字符定位` |
| Navigation (NORMAL mode) | `%` | `跳到配对括号` |
| Navigation (NORMAL mode) | `/` | `反向历史搜索` |
| Editing (NORMAL mode) | `x` | `删除字符` |
| Editing (NORMAL mode) | `r{char}` | `替换字符` |
| Editing (NORMAL mode) | `dd` | `删除整行` |
| Editing (NORMAL mode) | `D` | `删除至行尾` |
| Editing (NORMAL mode) | `dw/de/db` | `按词删除` |
| Editing (NORMAL mode) | `df{char}/dt{char}` | `删除到指定字符` |
| Editing (NORMAL mode) | `dj/dk` | `删除当前与相邻行` |
| Editing (NORMAL mode) | `dgg/dG` | `删除至开头/末尾` |
| Editing (NORMAL mode) | `d0/c0/y0` | `删除/修改/复制至行首` |
| Editing (NORMAL mode) | `d%/c%/y%` | `删除/修改/复制至配对括号` |
| Editing (NORMAL mode) | `cc` | `修改整行` |
| Editing (NORMAL mode) | `C` | `修改至行尾` |
| Editing (NORMAL mode) | `cw/ce/cb` | `按词修改` |
| Editing (NORMAL mode) | `s` | `删除当前字符后插入` |
| Editing (NORMAL mode) | `S` | `清空当前行后插入` |
| Editing (NORMAL mode) | `yy/Y` | `复制整行` |
| Editing (NORMAL mode) | `yw/ye/yb` | `按词复制` |
| Editing (NORMAL mode) | `p` | `光标后粘贴` |
| Editing (NORMAL mode) | `P` | `光标前粘贴` |
| Editing (NORMAL mode) | `>>` | `增加缩进` |
| Editing (NORMAL mode) | `<<` | `减少缩进` |
| Editing (NORMAL mode) | `J` | `合并行` |
| Editing (NORMAL mode) | `u` | `撤销` |
| Editing (NORMAL mode) | `.` | `重复上次修改` |
| Text objects (NORMAL mode) | `iw/aw` | `词内部/含边界` |
| Text objects (NORMAL mode) | `iW/aW` | `空白分隔词内部/含边界` |
| Text objects (NORMAL mode) | `i"/a"` | `双引号内部/含边界` |
| Text objects (NORMAL mode) | `i'/a'` | `单引号内部/含边界` |
| Text objects (NORMAL mode) | `i(/a(` | `圆括号内部/含边界` |
| Text objects (NORMAL mode) | `i[/a[` | `方括号内部/含边界` |
| Text objects (NORMAL mode) | `i{/a{` | `花括号内部/含边界` |
| Visual mode | `d/x` | `删除所选` |
| Visual mode | `y` | `复制所选` |
| Visual mode | `c/s` | `修改所选` |
| Visual mode | `p` | `寄存器内容替换选区` |
| Visual mode | `r{char}` | `替换所选每个字符` |
| Visual mode | `~/u/U` | `切换/转小写/转大写` |
| Visual mode | `>/<` | `调整所选行缩进` |
| Visual mode | `J` | `合并行` |
| Visual mode | `o` | `交换选区光标与锚点` |
| Visual mode | `iw/aw/i"/…` | `选择文本对象` |
| Visual mode | `v/V` | `切换选区方式或退出` |

## 可配置键位接口

文件 `~/.claude/keybindings.json`；顶层 `$schema/$docs/bindings`；绑定区块使用 `context` 和 `bindings`。`null` 解除绑定，未配置项继承默认。来源：[keybindings](https://code.claude.com/docs/en/keybindings)。

### 上下文枚举

- `Global`
- `Chat`
- `Autocomplete`
- `Settings`
- `Confirmation`
- `Tabs`
- `Help`
- `Transcript`
- `HistorySearch`
- `Task`
- `ThemePicker`
- `Attachments`
- `Footer`
- `MessageSelector`
- `DiffDialog`
- `DiffPanel`
- `ModelPicker`
- `EffortSlider`
- `Select`
- `Plugin`
- `AbovePrompt`
- `AbovePromptInput`
- `AbovePromptSelect`
- `Pane`
- `PaneField`
- `Agents`
- `Scroll`

### 动作枚举

同一动作可在多个上下文复用；旧别名单独标明。

| 动作 | 上下文/类别 | 文档默认键 |
| --- | --- | --- |
| `app:interrupt` | App actions | `Ctrl+C` |
| `app:exit` | App actions | `Ctrl+D` |
| `app:redraw` | App actions | `(unbound)` |
| `app:toggleTodos` | App actions | `Ctrl+T` |
| `app:toggleTranscript` | App actions | `Ctrl+O` |
| `history:search` | History actions | `Ctrl+R` |
| `history:previous` | History actions | `Up` |
| `history:next` | History actions | `Down` |
| `chat:cancel` | Chat actions | `Escape` |
| `chat:clearInput` | Chat actions | `Ctrl+L` |
| `chat:clearScreen` | Chat actions | `Cmd+K` |
| `chat:killAgents` | Chat actions | `Ctrl+X Ctrl+K` |
| `chat:cycleMode` | Chat actions | `Shift+Tab\*` |
| `chat:modelPicker` | Chat actions | `Meta+P` |
| `chat:fastMode` | Chat actions | `Meta+O` |
| `chat:thinkingToggle` | Chat actions | `Meta+T` |
| `chat:submit` | Chat actions | `Enter` |
| `chat:queueSubmit` | Chat actions | `Ctrl+X Enter` |
| `chat:sendNow` | Chat actions | `Ctrl+Enter, Ctrl+X Ctrl+S` |
| `chat:newline` | Chat actions | `Ctrl+J` |
| `chat:undo` | Chat actions | `Ctrl+\_, Ctrl+Shift+-` |
| `chat:externalEditor` | Chat actions | `Ctrl+G, Ctrl+X Ctrl+E` |
| `chat:stash` | Chat actions | `Ctrl+S` |
| `chat:imagePaste` | Chat actions | `Ctrl+V (Alt+V on Windows and WSL)` |
| `command:<name>` | Chat actions | `(unbound)` |
| `autocomplete:accept` | Autocomplete actions | `Tab` |
| `autocomplete:dismiss` | Autocomplete actions | `Escape` |
| `autocomplete:previous` | Autocomplete actions | `Up` |
| `autocomplete:next` | Autocomplete actions | `Down` |
| `confirm:yes` | Confirmation actions | `Enter` |
| `confirm:no` | Confirmation actions；Settings actions | `Escape` |
| `confirm:previous` | Confirmation actions | `Up` |
| `confirm:next` | Confirmation actions | `Down` |
| `confirm:nextField` | Confirmation actions | `Tab` |
| `confirm:previousField` | Confirmation actions | `(unbound)` |
| `confirm:toggle` | Confirmation actions | `Space` |
| `confirm:cycleMode` | Confirmation actions | `Shift+Tab\*` |
| `permission:toggleDebug` | Permission actions | `(unbound)` |
| `transcript:toggleShowAll` | Transcript actions | `Ctrl+E` |
| `transcript:exit` | Transcript actions | `q, Ctrl+C, Escape` |
| `historySearch:next` | History search actions | `Ctrl+R` |
| `historySearch:accept` | History search actions | `Escape, Tab` |
| `historySearch:cancel` | History search actions | `Ctrl+C` |
| `historySearch:execute` | History search actions | `Enter` |
| `historySearch:cycleScope` | History search actions | `Ctrl+S` |
| `task:background` | Task actions | `Ctrl+B, Ctrl+X Ctrl+B` |
| `theme:toggleSyntaxHighlighting` | Theme actions | `Ctrl+T` |
| `help:dismiss` | Help actions | `Escape` |
| `tabs:next` | Tabs actions | `Tab, Right` |
| `tabs:previous` | Tabs actions | `Shift+Tab, Left` |
| `attachments:next` | Attachments actions | `Right` |
| `attachments:previous` | Attachments actions | `Left` |
| `attachments:remove` | Attachments actions | `Backspace, Delete` |
| `attachments:exit` | Attachments actions | `Down, Escape` |
| `footer:next` | Footer actions | `Right` |
| `footer:previous` | Footer actions | `Left` |
| `footer:up` | Footer actions | `Up, Ctrl+P` |
| `footer:down` | Footer actions | `Down, Ctrl+N` |
| `footer:openSelected` | Footer actions | `Enter` |
| `footer:clearSelection` | Footer actions | `Escape` |
| `footer:close` | Footer actions | `x` |
| `footer:dismiss` | Footer actions | `(unbound)` |
| `diff:dismiss` | Diff actions | `Escape` |
| `diff:previousSource` | Diff actions | `Left` |
| `diff:nextSource` | Diff actions | `Right` |
| `diff:previousFile` | Diff actions | `Up, K` |
| `diff:nextFile` | Diff actions | `Down, J` |
| `diff:back` | Diff actions | `(unbound)` |
| `scroll:pageUp` | Diff actions；Scroll actions | `PageUp` |
| `scroll:pageDown` | Diff actions；Scroll actions | `PageDown` |
| `scroll:fullPageUp` | Diff actions；Scroll actions | `Shift+Space, B`；`(unbound)` |
| `scroll:fullPageDown` | Diff actions；Scroll actions | `Space`；`(unbound)` |
| `scroll:top` | Diff actions；Scroll actions | `G, Home`；`Ctrl+Home` |
| `scroll:bottom` | Diff actions；Scroll actions | `Shift+G, End`；`Ctrl+End` |
| `app:toggleReplTab` | Diff panel actions | `(unbound)` |
| `app:cycleDiffBase` | Diff panel actions | `Ctrl+X B` |
| `app:diffFileListUp` | Diff panel actions | `Ctrl+Up, Meta+Up` |
| `app:diffFileListDown` | Diff panel actions | `Ctrl+Down, Meta+Down` |
| `app:toggleDiffNoiseFilter` | Diff panel actions | `(unbound)` |
| `app:toggleDiffPreSession` | Diff panel actions | `(unbound)` |
| `modelPicker:decreaseEffort` | Model picker actions | `Left` |
| `modelPicker:increaseEffort` | Model picker actions | `Right` |
| `modelPicker:thisSessionOnly` | Model picker actions | `s` |
| `effortSlider:decreaseEffort` | Effort slider actions | `Left` |
| `effortSlider:increaseEffort` | Effort slider actions | `Right` |
| `effortSlider:toggleUltracode` | Effort slider actions | `Tab` |
| `effortSlider:thisSessionOnly` | Effort slider actions | `s` |
| `select:next` | Select actions | `Down, J, Ctrl+N` |
| `select:previous` | Select actions | `Up, K, Ctrl+P` |
| `select:pageUp` | Select actions | `PageUp` |
| `select:pageDown` | Select actions | `PageDown` |
| `select:first` | Select actions | `Home` |
| `select:last` | Select actions | `End` |
| `select:accept` | Select actions；Settings actions | `Enter`；`Enter, Space` |
| `select:cancel` | Select actions | `Escape` |
| `plugin:toggle` | Plugin actions | `Space` |
| `plugin:install` | Plugin actions | `I` |
| `plugin:favorite` | Plugin actions | `F` |
| `abovePrompt:toggle` | Above-prompt actions | `Ctrl+X Ctrl+A` |
| `abovePrompt:focus` | Above-prompt actions | `Ctrl+X Tab` |
| `abovePrompt:next` | Above-prompt actions | `Tab` |
| `abovePrompt:previous` | Above-prompt actions | `Shift+Tab` |
| `abovePrompt:press` | Above-prompt actions | `Enter` |
| `abovePrompt:leave` | Above-prompt actions | `Escape` |
| `abovePrompt:highlightNext` | Above-prompt actions | `Down` |
| `abovePrompt:highlightPrevious` | Above-prompt actions | `Up` |
| `pane:scrollUp` | Pane actions | `Up` |
| `pane:scrollDown` | Pane actions | `Down` |
| `pane:pageUp` | Pane actions | `PageUp` |
| `pane:pageDown` | Pane actions | `PageDown` |
| `pane:top` | Pane actions | `Home` |
| `pane:bottom` | Pane actions | `End` |
| `pane:grow` | Pane actions | `Ctrl+X Left, Ctrl+X Up` |
| `pane:shrink` | Pane actions | `Ctrl+X Right, Ctrl+X Down` |
| `pane:close` | Pane actions | `Ctrl+X X` |
| `pane:next` | Pane actions | `(unbound)` |
| `pane:previous` | Pane actions | `(unbound)` |
| `settings:search` | Settings actions | `/` |
| `settings:retry` | Settings actions | `R` |
| `settings:fixUsage` | Settings actions | `F` |
| `agents:switchView` | Agents actions | `Ctrl+S` |
| `agents:togglePin` | Agents actions | `Ctrl+T` |
| `agents:find` | Agents actions | `Ctrl+F` |
| `agents:rename` | Agents actions | `Ctrl+R` |
| `agents:previousGroup` | Agents actions | `Ctrl+Up, Meta+Up` |
| `agents:nextGroup` | Agents actions | `Ctrl+Down, Meta+Down` |
| `voice:pushToTalk` | Voice actions | `Space` |
| `scroll:lineUp` | Scroll actions | `wheelup` |
| `scroll:lineDown` | Scroll actions | `wheeldown` |
| `scroll:halfPageUp` | Scroll actions | `(unbound)` |
| `scroll:halfPageDown` | Scroll actions | `(unbound)` |
| `selection:copy` | Scroll actions | `Ctrl+Shift+C / Cmd+C` |
| `selection:clear` | Scroll actions | `(unbound)` |
| `selection:extendLeft` | Scroll actions | `Shift+Left` |
| `selection:extendRight` | Scroll actions | `Shift+Right` |
| `selection:extendUp` | Scroll actions | `Shift+Up` |
| `selection:extendDown` | Scroll actions | `Shift+Down` |
| `selection:extendLineStart` | Scroll actions | `Shift+Home` |
| `selection:extendLineEnd` | Scroll actions | `Shift+End` |
| `messageSelector:up` | 旧 MessageSelector 兼容名（2.1.283 前） | — |
| `messageSelector:down` | 旧 MessageSelector 兼容名（2.1.283 前） | — |
| `messageSelector:top` | 旧 MessageSelector 兼容名（2.1.283 前） | — |
| `messageSelector:bottom` | 旧 MessageSelector 兼容名（2.1.283 前） | — |
| `messageSelector:select` | 旧 MessageSelector 兼容名（2.1.283 前） | — |

## 版本与发现差异

- 官方公开 `daemon/remote-control/self-hosted-runner`，本机根帮助未逐项列出，已补读 daemon、runner 自身帮助。
- 本机 Windows 的 `remote-control --help` 未返回标准 Usage；按官方接口收录，不宣称本机可运行。
- daemon 生命周期帮助为自定义版式，未执行 stop/uninstall 等动作探测能力。
- 移除项、兼容别名与版本门槛不能视为所有旧版本的共同契约。

## 来源与更新

- [https://code.claude.com/docs/en/cli-reference](https://code.claude.com/docs/en/cli-reference)；快照 SHA-256：`1d7b735d97fa016124d3fd336223c8c17d463ea4a7dd1dfda48a772d8ae0073a`
- [https://code.claude.com/docs/en/commands](https://code.claude.com/docs/en/commands)；快照 SHA-256：`de2453f1ab84d75480ccaff768eb4a4511735d4efd3b0ce079b62d0d1ea182cf`
- [https://code.claude.com/docs/en/interactive-mode](https://code.claude.com/docs/en/interactive-mode)；快照 SHA-256：`a65ae049ed86648acb993fcf1810b7c71f15e1c20f3187200c17e104735689f4`
- [https://code.claude.com/docs/en/keybindings](https://code.claude.com/docs/en/keybindings)；快照 SHA-256：`7619c12e48223c41e5a0175043dfda4c91669ed1e1251b0589f79217394c7a78`
- [https://code.claude.com/docs/en/plugins/cli-reference](https://code.claude.com/docs/en/plugins/cli-reference)；快照 SHA-256：`0575eb3daa92d2292e2d026d69dd935aee6c4242b0ac9984f8bb89c427ace414`
- [https://code.claude.com/docs/en/self-hosted-environments-reference](https://code.claude.com/docs/en/self-hosted-environments-reference)；快照 SHA-256：`094a12dd1585674b4bad7f70f2351951a35e9b7115b8c2c84e9791fa2e43e8ca`
- [https://code.claude.com/docs/en/remote-control](https://code.claude.com/docs/en/remote-control)；快照 SHA-256：`1b63db7c8f6256f660000ebee2a7a9abcd01453ee917aaba9a7cf7c091f1fd63`
- [https://code.claude.com/docs/en/headless](https://code.claude.com/docs/en/headless)；快照 SHA-256：`62359e4f8585a4044b217fb56416cbc3d27fdf9bc0c9963410b04fb0a416c886`
- [https://code.claude.com/docs/en/checkpointing](https://code.claude.com/docs/en/checkpointing)；快照 SHA-256：`e12d88404a36511c0fac5e9aaf1def707e4465b559aacbe258f854749dcffc32`
- [https://code.claude.com/docs/en/sessions](https://code.claude.com/docs/en/sessions)；快照 SHA-256：`a1883e35d26fc7bd8b0f0e76a92d9e5a3dfa32b80426ee9d6a5adc58aaf9d04c`

更新：先刷新官方快照；运行 `node scripts/claude-reference-cli.mjs --capture --capture-only`、`node scripts/claude-reference-cli.mjs --capture --capture-only --supplement` 读取帮助，再运行 `node scripts/claude-reference-cli.mjs` 生成文档。审阅接口增删和 `help_failures`；未说明的新项必须人工补充用途与兼容范围。
