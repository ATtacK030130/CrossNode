# Agent 文件选择、模型目录与会话参数

2026-10-25。对应本轮用户截图中的 Agent 档案表单反馈，以及连接页仍报 SERVICE_UNAVAILABLE 的问题。

## 已实现

- 档案中的 Agent 文件、Node 入口脚本增加 Windows 原生文件选择器。使用随 `build:native` 构建的 `crossnode-file-picker.exe`，窗口可独立切换；不依赖隐藏的 PowerShell 对话框。选入口脚本时自动填入本机 Node 路径；已识别的 npm 包装器沿用已有发现逻辑，未识别的批处理不会作为任意 Shell 命令执行。取消选择保留原草稿。
- 切换 Agent 产品时清除上一种产品的路径、模型与原生配置选择，避免“DeepseekHarness 使用 Codex.exe”这种草稿组合。
- 模型与强度显示为选择项，来自目标 Agent 的目录或配置。保留“手动指定”作为没有目录能力/自定义路由时的补充入口。
- 档案值是默认值。手动会话可在开始或续接时选模型与强度；运行中的会话可保存下一轮设置；团队可为每个成员保存后续任务的设置。
- 已发起回合的运行快照不可修改；下一轮的模型变化不影响节点、可执行文件、原生配置和工具权限的校验。
- 测试面板优先显示结果。实际程序、执行用户、原因码与权限范围收进“测试详情”；删去表单底部重复解释，保留真实模型调用的费用确认。
- 连接服务位置写入当前用户私有的 `~/.crossnode/service-location.json`。普通桌面启动、打包环境和后台服务共享同一位置；文件只保存路径，不保存认证。IPC 在通信入口统一解析真实路径。

## Owner 接口

| 方法 | 参数要点 | 结果/用途 |
| --- | --- | --- |
| `system.select_file` | `kind:agent|script|configuration` | `cancelled,path,node_executable,executable,executable_args`；只有用户选中文件才返回路径 |
| `agent_profiles.models` | `profile`：未保存的 Agent 选择；`refresh` 可选 | `models,current_model,current_reasoning_effort,source,reason,model_called:false,checked_at` |
| `sessions.create` | 档案调用新增 `runtime_options:{model?,reasoning_effort?}` | 为该回合指定推理参数；未传时沿用会话选择或档案默认值 |
| `sessions.options.set` | `session_id,expected_revision,options` | 保存下一轮选择，返回会话及 `next_options`；不重启当前模型回合 |
| `teams.member_options.get` | `team_id,member_id` | 读取成员在该团队中的选择及修订 |
| `teams.member_options.set` | `team_id,member_id,expected_revision,options` | 仅影响之后派发的任务，不更新 Agent 档案或正在运行的任务 |

`model:null` / `reasoning_effort:null` 表示取消对应显式覆盖，跟随原生默认；DSH 开始运行时仍要求明确、有效的模型。`expected_revision` 防止并发覆盖。更改模型不会放宽项目授权。

上述接口只在已认证的 Owner 入口开放，Agent MCP 与隔离前端验收环境不能调用本机选择器或启动模型目录 CLI。

## 目录来源

- **Codex**：启动被选中的 app-server，只调用 `initialize`、`config/read`、`model/list`；提取返回的模型、推理强度和当前选择，也补充配置中明确指定的自定义模型。不创建 thread，不发送 turn。
- **Claude**：启动禁用项目工具、MCP 与 Hooks 的元数据进程，只发送 SDK 初始化控制请求；提取返回的 `models` 与 `supportedEffortLevels`。不发送用户 prompt。
- **DSH**：选择了数据型 provider 引用时读取该引用；否则运行 CLI 的 `--dump-config`，只解析配置数据中的模型与 `reasoningEfforts`，不执行 YAML 标签或挂载插件。没有声明能力时返回空项及原因，不编造推理强度。
- **远端节点**：在已连接节点的实际执行用户下，从 stdin 运行随软件构建的目录读取器。不会上传认证数据或改写用户 Agent 的配置。

目录是选择依据，不保证账号额度或每个模型的真实调用都有效。实际模型测试保持独立。

官方协议依据：[Codex app-server 模型目录](https://learn.chatgpt.com/docs/app-server#list-models-modellist)、[Claude Agent SDK TypeScript](https://code.claude.com/docs/en/agent-sdk/typescript)。DSH 依据本机对应版本的 `apps/cli/src/dump-config.ts`、`packages/llm/llm-pi-ai/src/config.ts`。

## 本轮验证

- 实际本机 Codex 目录：8 个模型，当前模型 `gpt-6.1-sol`，读取没有发起推理。证据 `.crossnode/agent-models/local-codex-catalog.json`。
- 实际后台服务：修复共享服务路径后，桌面端已能读取原来的 7 条连接。现场发现旧 supervisor 尚未加载事件纪元协议；确认没有执行中、待审批或未对账操作后，已将本地服务从 PID 53804 升级到 PID 59752，并恢复 Claude 连接（ready，worker PID 10816）。连接 ID、修订、期望状态、绑定及授权期限保持原值。Host/SSH/隧道/MCP/授权均健康；没有重启远端 Claude、调用模型或持久保存密码。证据 `.crossnode/agent-models/service-upgrade.json`。
- 最终专项测试：54/54 通过，0 失败、0 跳过。覆盖：Codex/Claude 目录协议、输出脱敏、逐模型强度、Owner/验收隔离、会话续接参数传递、后续回合继承、节点/权限边界、团队后续参数、服务路径与共享位置。
- 前端独立工作区类型检查、构建通过；前端原文件已备份到 `.crossnode/agent-models/frontend-before/`。没有将独立前端覆盖到原项目的旧源码。
- Windows 解锁后已完成桌面现场验收：实际自动发现 Codex；从原生文件框选取现有 `codex.exe` 并回填路径；读取 8 个模型；选择 GPT-6.1 Sol 与“极高”；脚本文件框按 Node 入口脚本过滤；取消选择保留原路径与模型目录；关闭草稿后没有新建 Agent 档案。
- 实际连接页显示“运行中”、“视觉来源已支持”、“认证保存已支持”及“连接事件·实时”；活动 Claude 连接显示“可用”，原 `SERVICE_UNAVAILABLE` 与 `SERVICE_UPGRADE_REQUIRED` 不再出现。桌面、窄屏两个隔离视觉浏览器已恢复，预览服务拒绝未认证请求（401）。
- 原生选择器更换后复测 8/8 通过（目录、Owner 权限与隔离、服务路径相关测试）；最终 TypeScript 检查通过，原生文件选择器构建通过。截图：`.crossnode/agent-models/native-evidence/models-and-effort.png`、`selected-agent-and-catalog.png`、`connection-restored.png`。完整结果在 `.crossnode/agent-models/validation.json`。
- 真实 Claude/DSH 模型目录未在本轮连接用户远端账号验证；两者已有协议或配置夹具验证。会话和团队参数传递通过自动化验证，本轮没有在真实项目中发起模型任务或执行服务器安装。

前一份 `FRONTEND_ONBOARDING_ACCEPTANCE_20261025.md` 中两处节点向导取消/续接问题属于另外的修复事项；本轮没有声称已修复它们。
