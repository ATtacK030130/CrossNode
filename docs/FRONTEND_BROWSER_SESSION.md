# Claude 本地前端浏览器验收通道

本地浏览器截图和公网视觉捕获是两种授权。本连接只启用本地浏览器，`visual_origins:[]` 是预期状态，不影响本地截图。

## 连接与资源

已有独立工作区使用：

```powershell
npm run frontend:managed -- --workspace <独立前端工作区> --browser
```

启动器构建该工作区的前端，绑定桌面 1280×800 和窄屏 390×844 两个隔离浏览器。托管服务持有浏览器、预览后端及 SSH/MCP 通道；关闭启动终端不停止它们。授权到期、撤销或停止连接会关闭浏览器；浏览器异常退出后下次健康检查或读取会重建资源，不重放页面操作。

Claude 首先调用 `mcp__crossnode__workspace_info`，读取 `data.browser_ids` 和 `data.browser_resources`。使用返回的实际 ID，不沿用历史连接的 ID。每项包含视口、Windows 执行节点、当前本地 URL 和 `acceptance_fixture:true`。

## 读取、操作和截图

```text
browser_snapshot {browser_id}
browser_action {browser_id, action:'click'|'fill'|'select'|'press', selector, value?, idempotency_key}
browser_navigate {browser_id, url, idempotency_key}
browser_screenshot {browser_id}
```

- 页面是 Windows 本机的预览，远端服务器不需要直接访问这个 localhost 地址。所有操作通过已有 MCP/SSH 通道执行。
- 截图返回真实 PNG `content[type=image]`，可直接作为 Claude 的图像输入。无需上传公网、复制图片或逐张审批；授权范围由本机 Owner 建立连接时确定。
- `browser_snapshot` 返回可见正文、控件和最近的页面错误、控制台警告/错误、响应状态；不返回 Cookie 或生产 Owner 登录态。
- 选择器需要恰好命中一个元素。操作结果不确定时先重新读取，不换键盲目重做；成功返回操作记录也不代表异步页面已经完成更新。
- 构建后用 `browser_navigate` 重新打开返回的本地同源 URL，再读取和截图。页面不会强制热刷新，避免丢失正在编辑的表单。
- 只能导航到绑定的本地预览来源；其他端口、站点、弹窗、下载、service worker 和跨来源请求不因此获得授权。
- 要检查其他公网网站时，必须由用户另外指定 HTTPS 来源并通过视觉授权迁移；不要把 localhost 加入公网 `visual_capture` 白名单。

## 验收数据与权限

页面加载独立工作区最新构建，使用真实后端代码和单独的验收数据库。初始包含三个标明“验收占位”的 Agent、草稿团队和任务票根。它不复制生产项目、账号、SSH 凭据或审批数据。

可以测试样例任务、组队、留言、形象、队列、可用的样例审批与核验等交互。页面 API 禁止登记任意项目/命令、签发权限、连接服务器、恢复备份或启动真实 Agent；文件写入与原生配置修改入口也被限制。这是验收范围，不代表相关生产功能失效。

`check` 与 `build_frontend` 仍在真实的独立前端工作区执行；浏览器中的业务操作落在隔离验收数据中。Agent 项目文件访问仍由原工作区 grant 管理，浏览器资源不扩大文件权限。

## 使用说明

在当前 Claude 结束回合并退出后，在远端 Shell 执行本次连接输出的 `launch_command`；需要继续同一工作区历史时加 `--resume` 选择该工作区自己的会话。不要把 Shell 命令发进 Claude 聊天框。

恢复后先重新读取 workspace_info 和本文，再实际调用两个视口的 browser_snapshot / browser_screenshot。发现 `visual_origins` 为空时继续使用本地 browser_* 工具，不要报告“无法截图”。

连接建立时会以远端 dev 用户完成真实 MCP 自检，分别验证两个本地浏览器返回 PNG；它证明传输链路正常，不代表模型已经看过图，也不代表视觉满意度或所有交互已验收。
