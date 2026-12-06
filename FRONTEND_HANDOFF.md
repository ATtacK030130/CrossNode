# Crossnode 前端接入说明

> 2026-11-01 统一入口：用户要求将 Codex 与 DSH 的开发结果融合到 `D:/PythonCode/Agent/work`。日常前后端开发、构建和桌面启动都使用 work。`crossnode-dev` 和 AppData 托管前端仅保留为历史副本。下方独立重设计流程属于历史工作流，仅在用户另行要求新的独立重设计时使用。

> 2026-10-24 新要求：独立重做前端时使用 `npm run frontend:redesign`。它提供单独目录中的后端契约和空入口，不提供本文历史方案、旧前端、截图或设计书。必须开全新 Claude 会话，不使用 resume/continue。新版先在独立目录完成，保留原前端供之后按版本核对整合。

用户已决定：**前端由 Claude 设计，Codex 负责后端与接口修复。Claude 的多页面工作台已落盘。** 本文件是接入说明，不代表已经向另一个 Agent 发送任务。2026-10-24 的契约修复见 [修复记录](docs/CLAUDE_FEEDBACK_FIXES.md)。

最新后端增量（2026-10-25）：管理 API 共 146 个方法、Agent 工具 35 个。团队选择、手动主管、队列、消息/报告、用户验收和团队 SSE 见 [任务团队后端契约](docs/TASK_TEAMS_BACKEND.md)；人物绑定、状态来源及装饰短语见 [角色与状态数据契约](docs/TEAM_PRESENTATION.md)。这两份文档只规定接口与事实语义，人物素材和前端渲染由用户/Claude 后续实现。Agent 原生配置引用与 `agent_profiles.diagnose` 见 [原生配置契约](docs/NATIVE_AGENT_CONFIGURATION.md)；Skill/MCP 的 14 个管理接口、绑定范围、有效配置预览、审批与生命周期见 [扩展接入契约](docs/EXTENSION_BACKEND.md)。TypeScript SDK 和生成 OpenAPI 已同步。本轮未修改 `packages/workbench/src`。运行中的旧后端不会因源码更新自动获得新接口，接入前先核对 `system.capabilities`。

## 从这里开始

2026-10-25 后端反馈的十项修复见 [BACKEND_FEEDBACK_FIXES.md](docs/BACKEND_FEEDBACK_FIXES.md)。新 SDK 提供 httpStatus/requestId/outcome、事件 epoch/reset；新 DTO 包括核验、素材可用性、审批关联和验收说明。前端应更新对应 SDK/契约后接入。后端修复不代表现有独立前端已经接好新接口，也没有自动替换用户正在看的版本。

### 远端 Claude 必须先接入本地项目

文档和源码位于 Windows 的 `D:\PythonCode\Agent\work`。服务器的 `/home/dev/crossnode-backend-20261024` 是运行根目录，不是源码副本；直接在该目录启动 `claude` 看不到本文档。旧 `session-remote-api-smoke-*` 目录只用于历史验证，不要复用其中已经撤销的授权。

1. 在本地 PowerShell 进入项目目录，运行 `npm run frontend:connect`，按提示输入 SSH root 密码（隐藏输入，仅本次内存使用）。可先运行 `npm run frontend:connect -- --check` 验证实际本地 Host 启动和文档读取，不连接服务器；`-- --plan` 仅查看计划。状态保存在 `%LOCALAPPDATA%\CrossnodeWorkstation\connections`，与项目目录分离。
2. 保持本地终端打开。连接程序准备独立的 `frontend-<随机 ID>` 目录，并打印服务器启动命令。
   打印命令前会以 `dev` 用户完成远端 MCP → SSH 隧道 → Windows 项目的自检，验证工具发现与两份文档读取；不调用模型。服务器启动脚本还会再次自检，成功时输出 `CROSSNODE_MCP_CHECK_PASSED`，才启动 Claude。若没有看到自检输出，不能认为当前 Claude 已使用该脚本配置。
3. 在 Remote Console 中用 `/exit` 退出 Claude，在服务器 shell 执行打印出的 `sh '.../start-claude.sh'`。这是重新启动进程以加载本次工具配置，不要求新建对话：需要保留上下文时，在命令后追加 `--resume <原会话ID>`（提前在原会话用 `/status` 查看并记录 ID）。同一个 `dev` 用户下恢复；不要用 `--continue` 猜测最近会话，因为运行目录已经改变。不能把 shell 命令输入 Claude 的对话框。
4. 启动或恢复后的 Claude 首先调用 `mcp__crossnode__workspace_info`，确认 Windows 项目路径；然后用 `mcp__crossnode__files_read` 读取本文档和 `docs/BACKEND_API.md`。工具缺失则停止，不能以服务器文件搜索或上传项目替代。
5. 当前入口提供整个项目范围的读写，以及 `build_frontend` 和 `check` 两个固定 Windows 命令配置；这些操作属于本次前端工作授权，不逐次弹出审批。它不是严格限定前端目录的写入沙箱，Claude 应按任务要求仅修改前端。命令执行器也不是完整的文件系统/网络沙箱。
6. 本入口不附加浏览器资源，不代表浏览器验收已经接通。完成后本地 Ctrl+C 撤销授权并删除本次远端连接文件；4 小时自动失效。断网时不能保证远端文件清理完成，但本地授权被撤销。

启动器仅开放 Claude 内置的 `WebSearch`、`WebFetch` 供公开网页检索，以及 `mcp__crossnode__*` 供本地项目文件和命令操作。网页工具不等于工作台浏览器验收，也不具备本地项目文件访问权。修改启动器源码不会改变正在运行的 Claude 或已上传的 `start-claude.sh`；新连接会自动使用新配置，已有连接按下一段更新脚本，再在远端 shell 用 `start-claude.sh --resume <原会话ID>` 恢复原会话。网页工具最终是否可用还取决于当前 Claude CLI 版本、账号和服务端网络，须在新进程里做实际工具调用核验。

对已经由后台服务托管的独立前端连接，可用 `npm run frontend:web -- --id <连接ID> --plan` 核对目标，再在本机交互终端运行同一命令去掉 `--plan`，隐藏输入 SSH 密码。它只替换远端 `start-claude.sh` 的两组工具参数并保留带时间戳的备份，不重启连接或当前 Claude。脚本会继承原文件的所有者/权限并复核；已更新但误变为 root 所有的脚本再次运行时会依据备份修复，返回 `permissions-repaired`。完成后退出当前 Claude，在同一远端目录用新脚本 `--resume <原会话ID>` 恢复，实际尝试一次公开网页 WebSearch/WebFetch 以核验可用性。不要在 Claude 对话框输入 shell 命令。

公开网站视觉研究是单独的授权：新连接可重复提供 `--visual-origin https://belay.coldsmirk.com`，并非只支持 Belay，最多八个明确的公开 HTTPS 来源。Claude 在 `workspace_info.visual_origins` 中看到明确范围后调用 `visual_capture`。返回的是浏览器渲染后的 PNG 图像块和字体/配色样本，`frame_offsets_ms:[0,300,1000]` 可取不同时刻，每次最多三帧；可以再次调用查看不同位置，但不是连续录屏。检查 `blocked_origins` 和 `fonts_ready`，不要将缺失资源的画面误认为完整设计。

现有托管连接可先运行 `npm run frontend:visual -- --id <连接ID> --origin https://belay.coldsmirk.com --plan` 核对，再去掉 `--plan`，在本机隐藏输入 SSH 密码。可重复传入 `--origin`，保留原范围并合并新增来源；该迁移会先检查运行中主管的兼容性，然后停止旧桥接、创建新短期授权并复用原 Claude 项目目录，远端配置保留回滚副本。确认返回 `visual-ready` 后，在远端 shell 用返回的启动命令和 `--resume <原会话ID>` 恢复。当前旧 Claude 进程不会自动获得新工具。2026-10-24 已在当前托管连接完成迁移和独立 Claude 真实看图验证，状态及命令见 [视觉浏览说明](docs/VISUAL_BROWSER.md)。公开参考网页与本地开发页面使用不同浏览器范围，不能以视觉参考截图充当本地前端验收。

此方式不上传项目、不在服务器安装 npm、不自动调用模型；读取的项目内容会经工具接口传给远端 Claude。首次交互式远端启动仍需实际验证，不能以历史批处理验证代替。

1. 阅读 `docs/BACKEND_API.md` 和 `IMPLEMENTATION_STATUS.md`。
2. 参数真源：`packages/coordinator/src/contracts.ts`；导出文件：`packages/contracts/generated/management-api.schema.json`、`openapi.json`。
3. 使用 `packages/client/src/index.ts` 的 `CrossnodeClient`，返回类型在 `types.ts`。
4. 当前工作台在 `packages/workbench/src/`。保留 Claude 的布局/组件/样式；旧 `/api/snapshot`、`/api/invoke` 只为旧版兼容，新界面使用 `/api/v1`。
5. `npm run build:workbench` 构建静态文件；`npm run workbench` 启动独立测试项目。启动日志给出 `launch_file`，打开里面的一次性链接。`Start-Crossnode.cmd` 启动已构建的 Tauri 开发壳。

## 页面所需接口

Agent 配置与看图输入新增接入见 [AGENT_CONFIGURATION.md](docs/AGENT_CONFIGURATION.md)：8 个 `agent_profiles.*` Owner API、配置快照/恢复、环境引用、`artifacts.import_image` 和三种 Agent 的原生图片输入已有后端与 SDK。配置 GUI 尚未完成；请按文档接入表单和附件选择，不能把 `--version` 探测显示成登录或真实模型验收。

| 页面          | 接口                                                                                                      |
| ------------- | --------------------------------------------------------------------------------------------------------- |
| 项目选择/添加 | projects.list / register / open / close                                                                   |
| 文件浏览编辑  | tools.invoke（files_*、changes_preview/apply/restore）、projects.rules                                    |
| Git 面板      | git.status / git.diff，显示省略/截断，不更改 staged 状态                                                  |
| 节点连接      | nodes.list / register / connect / disconnect；主机指纹和运行用户明确展示                                  |
| Agent 会话    | grants.issue → sessions.create；sessions.events/get/cancel；resume_from                                   |
| 待审批        | approvals.list 返回遮罩摘要与执行节点；approvals.get(reveal_content:true) 主动展开原文，decide 批准或拒绝 |
| 命令输出      | commands.list/register，tools.invoke（commands_*），输出游标和退出码                                      |
| 异常核对      | operations.inspect → 人工说明/确认 → operations.reconcile                                                 |
| 任务交接      | tasks.*，区分模型完成、测试通过和用户验收                                                                 |
| 产物          | artifacts.register/list/read，base64 字节分页和 hash                                                      |
| 开发服务      | services.register/list/start/stop/health；与短命令分开显示                                                |
| 隔离工作树    | workspaces.create/list/compare/integrate；显式标注不含原目录未提交修改                                    |
| 浏览器验收    | browsers.create/snapshot/action/navigate/screenshot/events/close；动作使用幂等键                          |
| 备份诊断      | backups.create/list/restore、system.diagnostics；恢复到新目录并撤销旧授权                                 |

## 接口约定

新手节点接入请使用 `nodes.onboarding.host_key/start/get/prepare/finish/cancel`：自动获取身份、识别已有环境、自动初始化基础依赖和组件、验证并登记。用户不再手填指纹和运行路径；缺失环境由软件配置。见 [NODE_ONBOARDING.md](docs/NODE_ONBOARDING.md)。

节点硬件与占用：`nodes.telemetry.get/history`，字段、采样/断线语义及桌面主题桥接见 [NODE_TELEMETRY.md](docs/NODE_TELEMETRY.md)。用户四张截图及前端待办见 [FRONTEND_REVIEW_20261025.md](docs/FRONTEND_REVIEW_20261025.md)。

登记/编辑草稿可在保存前测试：`agent_profiles.test.start/get/cancel`，远端空路径显式显示节点继承来源，区分CLI检查与真实模型响应。协议和结果判定见 [AGENT_CONNECTION_TESTS.md](docs/AGENT_CONNECTION_TESTS.md)，保存和旧诊断接口不自动调用模型。

本地Agent先自动发现，未发现才手填路径；节点认证支持显式本机加密保存及下次复用。前端接入和安全返回见 [AGENT_DISCOVERY_AND_SSH_AUTH.md](docs/AGENT_DISCOVERY_AND_SSH_AUTH.md)。现有表单未自动修改。

Agent 精简回执、范围读取、条件局部替换和浏览器增量快照见 [CONTEXT_EFFICIENCY.md](docs/CONTEXT_EFFICIENCY.md)。旧 Owner 调用保持完整返回，前端无需为模型上下文优化改动视觉或已有业务流程。

新版前端四项后端反馈修复见 [FRONTEND_CONTRACT_FIXES_20261025.md](docs/FRONTEND_CONTRACT_FIXES_20261025.md)：错误 outcome、连接 SSE 纪元、会话分页和浏览器历史。前端保持独立，由 Claude 接入这些可选字段和参数。

远端 Claude 的本地截图接入见 [FRONTEND_BROWSER_SESSION.md](docs/FRONTEND_BROWSER_SESSION.md)。连接时添加 `--browser`，从 `workspace_info` 发现实际浏览器资源；本地截图无需公网来源授权，PNG 经 MCP 返回。预览使用隔离验收数据，不复用生产 Owner 登录态。

托管连接服务新增接口与状态见 [CONNECTION_SERVICE.md](docs/CONNECTION_SERVICE.md)。管理方法可通过现有 CrossnodeClient 调用；用户可用 `npm run frontend:managed -- --workspace <独立目录>` 建立终端关闭后仍运行的连接。状态查询、显式续期和按幂等键核对均已有接口，未给前端指定任何视觉方案。

- Cookie 由本地服务设为 HttpOnly。前端不要读取磁盘凭据、复制 CLI 登录、暴露 Agent token 或直接连 SSH。
- 使用同源服务；不要为开发方便放宽 Origin/Host 校验。SSE 用 SDK Fetch 流并保存序号。
- 每次新用户意图生成 ID；网络未知后保留原 ID，先查询状态，不自动生成新键重试。
- `succeeded` 不能替代本地测试退出码。显示 runtime_node 与 execution_node。
- pending approval 不是已经执行。unknown/partial 不能显示成失败后可随意重试。
- 用户的未保存草稿需有离开/覆盖保护；后端 `VERSION_CONFLICT` 时保留草稿并展示当前内容。
- `system.capabilities` 中未实现或未实测的能力应明确隐藏/禁用/标注，不能填模拟在线状态。
- SSH 密码只提交本次 `nodes.connect`，不要写 localStorage、分析日志或错误上报。

## 用户视觉偏好

禁止蓝白默认配色、低对比灰白和无意义空旷。精确对齐、网格间距、清晰层级和可读密度；保留有意义的反馈与动效，适配深浅色和减少动效偏好。当前样式仅作占位参考，用户已授权 Claude 重新设计。

## 验证与交付

`npm run check`、`npm run verify`。实际 UI 验证至少覆盖：本地读取、预览不落盘、确认写入、版本冲突保留草稿、审批拒绝/通过、命令取消、unknown 核对、断线恢复、主题与键盘操作。使用新建测试项目，不能以修改用户业务数据作为验收起点。

原生壳目前依赖本机 Node 与源码，不是可分发安装包。构建和页面加载已验证，原生桌面完整交互验收仍需继续。
