# 独立前端重构连接

2026-10-24：用户要求 Claude 完全重新设计，不读取旧前端与旧设计规划。

设计书第 15 章原有信息架构、布局、页面/组件、权限交互、配色与动效方案已移除。交付计划 WP-04/WP-15 的指定导航和面板方案也已移除；保留接口、功能与权限语义。

## 运行

首次独立重设计可执行 `npm run frontend:redesign`，输入隐藏的 SSH 密码并在新工作区开启全新会话。持续开发时必须复用同一个 `--workspace`，连接会复用其固定服务器目录，允许恢复该工作区自己的会话。当前固定目录和续接方式见 [FRONTEND_CONTINUITY.md](./FRONTEND_CONTINUITY.md)。

需要先检查本地内容时，执行 `npm run frontend:redesign -- --prepare`，得到隔离目录。之后用 `npm run frontend:redesign -- --workspace <打印的目录>` 连接同一目录。`--check` 仅验证本地 Host/文档与固定主机指纹、远端包清单，不连接 SSH。

## 提供给 Claude 的内容

只复制 SDK、后端类型依赖、生成的接口 Schema/OpenAPI、依赖清单、构建脚本和 TypeScript 配置。前端只有无组件、无样式的空入口和 HTML。新的 FRONTEND_HANDOFF.md 仅包含产品目的、用户明确审美偏好、后端语义及交付边界，不指定布局/页面列表/组件/配色。

不复制现有 workbench 源码、图标、截图、dist、Git 历史、设计书、旧交接和实现报告。文件工具根目录限制在此独立项目内；原项目、整合基线与连接状态在根目录之外。node_modules 作为依赖链接供固定命令使用，文件接口不允许穿越链接访问其他项目文件。

后端类型依赖供读接口；只允许任务修改 packages/workbench/src/**。保留原 API、授权与执行语义。只有 build_frontend/check 两个固定 Windows 命令，无浏览器资源，不能把构建通过当作视觉验收。

Claude 启动器另外开放 WebSearch 和 WebFetch 检索公开网页；它们不读取本地项目，不提供工作台浏览器截图验收。已有后台连接可通过 `npm run frontend:web -- --id <连接ID> --plan` 核对目标，再去掉 `--plan` 在本机隐藏输入 SSH 密码，只更新远端启动脚本并备份旧脚本。当前 Claude 进程要退出后用新脚本 `--resume <原会话ID>` 才能得到新增工具，连接服务及操作状态不因此重启。

网站视觉研究需要单独授权来源：`npm run frontend:visual -- --id <连接ID> --origin https://belay.coldsmirk.com --plan` 核对后，去掉 `--plan` 运行。它复用同一 Claude 目录，但会在本机隐藏输入 SSH 密码后停止旧桥接并建立新授权。新工具 `visual_capture` 通过隔离 Edge 取得截图，MCP 直接返回 PNG 图片帧和计算样式；这与本地开发服务的浏览器验收仍是两项能力。

新版输出保存在独立目录。整合前按根目录外 integration.json 记录的原文件 hash 核对并备份，防止覆盖用户同时修改的内容；本连接不会自动替换原项目。用户在新会话让 Claude 完成整版设计后再进行集成和真实浏览器验收。

这是一份防止旧设计进入上下文的工程隔离方案，不是运行任意恶意代码的操作系统沙箱；固定构建脚本和类型依赖仍需按任务约束保持原样。

## 本次已建立的连接

远端启动命令：

```sh
sh '/home/dev/crossnode-backend-20261024/frontend-dd283eb4-ecfc-4ae2-be1f-09909573ed80/start-claude.sh'
```

本地新版目录：`<LOCALAPPDATA>\Packages\OpenAI.Codex_2p2nqsd0c76g0\LocalCache\Local\CrossnodeWorkstation\connections\redesign-ee5784db-491c-44c9-b987-4da4fec05692\project`。

连接已完成真实远端 MCP 自检，后台桥接保持运行，授权从建立时起 4 小时有效；远端 Claude 尚未由本启动器调用。先在 Remote Console `/exit`，再运行以上命令，新会话读取新的 FRONTEND_HANDOFF.md 即可开始。

本轮检查：三项 frontend-connection 测试通过（含原桥接撤销、新会话约束、独立目录文件排除/越界拒绝/类型检查/构建）；项目 check 与 format:check 通过。未重跑上一轮后端全量测试，未对新前端做视觉验收（尚未生成）。

## 2026-10-24 13:55 恢复

原临时桥接进程消失后，已恢复同一独立项目、同一操作数据库、原 capability 和远端回环端口。`scripts/restore-frontend.ts` 使用隐藏输入，经 IPC 将密码交给独立后台 worker，密码不写入参数或磁盘；父启动器已退出，worker 继续运行。恢复未重新启动模型或新建 Claude 对话。

真实远端 MCP probe 以 dev 用户通过原桥接配置自检成功；当前 Claude 可直接重试 workspace_info 并核对文件。恢复时 `wb-tasks-v1` 无操作记录，`packages/workbench/src/tasks.tsx` 不存在，可由 Claude 用原内容、原幂等键重试。原有成功操作和文件保留。

状态与日志保存在原连接目录的 `recovery-ready.json`、`recovery.log`。原授权到期时间仍为北京时间 16:43:24；恢复未扩大权限或延长授权。worker 在 SSH 断开时关闭 Host 并记状态，不主动重放操作；原授权仍受到期约束，方便在到期前恢复原会话。当前不提供自动重连或系统重启后自启动。

验证：类型检查通过；两项现有 SSH 构建/主机密钥/凭据测试通过；独立 worker 在父进程退出后仍运行，实际原端口远端自检通过。
