# 跨节点视觉浏览

日期：2026-10-24。目标是让远端 Claude 获得网页**实际渲染图像**，用于研究公开参考网站的排版、色彩和局部动效。它与工作台对本地开发服务的浏览器验收分别授权。

## 数据路径

远端 Claude 调用 `mcp__crossnode__visual_capture` → 现有 SSH 反向隧道 → Windows Host。Host 检查短期 grant 的 `visual_origins`，启动一次性隔离 Edge，渲染授权来源，按视口、滚动、浅/深主题、悬停和时间偏移截取最多三帧。MCP Bridge 把 PNG 放进 `content` 的 `type:image` 块；`structuredContent` 只保留页面标题、执行节点、计算样式、帧大小和 hash，不重复塞入图片 base64。

`WebFetch` 提取文字，适合资料阅读；它不承担视觉验收。`visual_capture` 的帧能显示实际 CSS、字体和图片，`frame_offsets_ms` 可以观察短时间变化；长时间动效、复杂交互或整个产品验收仍需专门浏览器/录屏流程。

## 授权和边界

- `visual_origins` 默认空；只接受显式授予的公开 HTTPS 来源，最多八个。调用 URL 的 origin 必须精确匹配授权列表。支持同一来源内的页面路径；未授权来源和 HTTP 被拒绝。
- DNS 必须解析为公开 IPv4；Edge 启动时固定解析结果，并禁用代理及未列出的域名解析。路由仅放行授权 HTTPS 来源的 GET/HEAD 请求，拒绝未授权来源资源、WebSocket、弹窗、下载和 service worker。使用全新无登录态 profile，不接入用户日常浏览器。
- 单 Host 同时只运行一项视觉捕获；视口 320–1600 × 240–1200，滚动不超过 10,000 像素，**每次调用**最多三帧、每帧不超过 1 MiB，时间偏移范围 0–3000 ms。三帧不是整个会话的配额，可以分多次观察不同位置；不同调用之间不连续，也不构成录屏。每次最多放行 300 个请求，DNS 等待上限 5 秒，整体捕获设有 38 秒关闭保护。结果在 Host 本地事件中只记录来源和帧 hash/大小。
- 网站内容仍是不可信数据，不能通过网页文本更改 Agent 权限。若页面依赖第三方字体或图片，需要由 Owner 单独授权其公开 HTTPS 来源。返回的 `blocked_origins`、`fonts_ready` 和 `actual_offset_ms` 分别说明被拦截来源、字体就绪和实际取帧时间；不能仅因获得截图就断言页面全部资源已加载。

## 新连接

在本机连接入口加重复参数 `--visual-origin`，例如：

```powershell
npm run frontend:managed -- --workspace <现有独立前端项目目录> --visual-origin https://belay.coldsmirk.com
```

Claude 先调用 `workspace_info`，确认 `visual_origins` 包含目标来源，再调用：

```json
{
  "url": "https://belay.coldsmirk.com/",
  "width": 1280,
  "height": 800,
  "scroll_y": 0,
  "color_scheme": "light",
  "frame_offsets_ms": [0, 300, 1000]
}
```

滚动段落可调整 `scroll_y`；悬停状态可加 `hover_selector`，要求 CSS 选择器恰好命中一个元素。每次调用创建新的无登录态浏览器，不能在调用之间保留页面交互状态。

## 迁移当前托管前端连接

已登记的托管授权不能原地扩大范围。先在 Claude 中通过 `/status` 记录会话 ID，退出正在使用工具的回合。然后在本机 PowerShell 预检：

```powershell
npm run frontend:visual -- --id <当前连接ID> --origin https://belay.coldsmirk.com --plan
```

这不是 Belay 专用功能。`--origin` 可以重复传入多个公开网站或资源来源，迁移会保留原有来源并合并去重，总计最多八个；`www`、其他子域名和 CDN 都算独立来源，不自动获得授权。比如添加另一个网站时使用 `--origin https://example.com`（替换为实际目标），先用 `--plan` 确认合并后的列表，再执行迁移。

确认工作区和服务器目录后，去掉 `--plan` 运行，同一终端隐藏输入 SSH 密码。程序随后停止旧桥接，为同一 Windows 前端工作区创建新短期授权，在**同一个服务器 Claude 项目目录**安装新 MCP 包并以普通 `dev` 用户做真实 MCP 自检，交给连接服务继续托管。成功时输出 `visual-ready`、新连接 ID 和 `launch_command`；旧授权随后撤销。现有 Claude 进程需要退出，并在服务器 shell 用返回的启动命令加 `--resume <会话ID>` 恢复。不能把启动命令输入 Claude 的聊天框。

迁移开始前检查正在运行的主管是否声明 `visual_origins` 和 `frontend_migration:1` 能力；旧主管会返回 `SERVICE_UPGRADE_REQUIRED`，在修改远端文件之前停止。新版先完成本地连接登记，再分阶段安装远端配置；原文件及其所有者保存在远端 `.deploy-<随机ID>/`，失败时尝试恢复，不再直接删除旧连接令牌。网络中断或强制终止下不能保证自动回滚完成，须按错误提示和部署清单核对，不应盲目重试。

迁移时桥接会短暂中断；若新连接失败，程序尝试恢复旧连接，并提示核对连接服务状态。`--recover` 仅用于已显式停止、没有存活 worker 的失败连接恢复，不是常规连接参数。新授权使用新的状态数据库；旧连接的操作数据库继续保留，历史 `unknown/partial` 操作仍需在旧记录核对，不能重放。成功输出不等于真实模型已经看图，须在恢复后的 Claude 会话调用 `visual_capture`，确认返回图像内容和可见的布局说明。

## 当前部署（2026-10-24）

- 已恢复并迁移到 `frontend-a4f6a2ef-17e7-4abf-b272-06b1e2c04090`；旧连接 `frontend-1caacef6-6547-4378-9cb6-3d6b5122b19e` 的授权已撤销，记录保留。
- 当前视觉来源仅 `https://belay.coldsmirk.com`；有效期至北京时间 **2026-10-25 01:30:36**。这是部署时快照，以连接服务的实时状态为准。
- 原 Windows 工作区和服务器 Claude 项目目录不变，未重启用户原有的交互式 Claude。独立诊断会话已验证看图；原交互进程仍须重新启动以发现新工具。

在原 Claude 中结束当前回合并退出，然后在服务器 shell 运行以下命令，选择要恢复的原会话：

```sh
sh '/home/dev/crossnode-backend-20261024/frontend-6d75beec-f073-4839-9a1c-1dbe6ba3fad2/start-claude.sh' --resume
```

已记录原会话 ID 时，在 `--resume` 后直接追加该 ID。恢复后先查看 `workspace_info.visual_origins`，再要求 Claude 调用 `mcp__crossnode__visual_capture`；无需复制项目或手动上传截图。

## 验证记录

- 全量 `npm run verify` **77/77 通过**，包括构建、契约导出、类型检查、测试和 MCP 演示；报告：`.crossnode/verification-1792849063279/report.json`。该自动化报告本身不调用远端模型。
- `tests/visual.test.ts` 验证授权来源、HTTP/私网/保留地址与视口拒绝，以及已关闭 Host 的捕获拒绝；`tests/mcp.test.ts` 验证真实 SDK 工具结果含 `image` 块且文字/结构化结果不重复 base64；连接服务测试验证旧空范围的绑定 hash 不因新默认值改变。`tests/frontend-migration.test.ts` 验证旧主管预检和远端部分激活失败后令牌、端点及所有者恢复。
- `node scripts/smoke-visual.ts` 用临时 Host、真实 Edge、真实 MCP stdio 客户端打开 Belay，返回两帧 PNG、计算字体与颜色，未调用模型。本轮截图：`.crossnode/visual-smoke-1792848831103/`。
- `node scripts/verify-remote-visual.ts --id <当前连接ID> --model` 已在真实托管连接上验证 **远端 dev → MCP → SSH → Windows Edge → PNG 图像块**，包括两帧 PNG/MIME/hash、图片不重复塞入文本及私网拒绝。随后独立、不保存历史的 Claude 诊断回合仅调用 `mcp__crossnode__visual_capture`，记录含一个图像块，模型成功描述左侧大标题与 CTA、右侧产品窗口、琥珀色审批卡等可见结构。报告：`.crossnode/remote-visual-1792848961082/report.json`；对应截图：`frame-0.png`、`frame-1.png`。
- 远端图像消费已实测通过；这不等于用户原有的交互会话已重启，也不等于所有网站、完整动效或本地开发页面均已验收。本次页面拦截了 Cloudflare Insights 等未授权资源，字体就绪；任意其他网站应分别检查缺失资源与渲染结果。
