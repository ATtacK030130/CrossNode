# 会话浏览器

更新：2026-11-03。

普通会话与小队会话可以在聊天右侧打开浏览器标签页。Windows 桌面端直接嵌入原生 WebView2 网页容器，用户与 Agent 使用同一个 Page。文字绘制、滚动、输入、选择和缩放由网页容器处理，正常展示不经过截图流。普通网页工作台和旧桌面壳保留图像流路径；原生容器创建失败会明确报错，不会偷偷新建另一个网页。

## 使用

进入会话，点右上角“浏览器”，再点“新标签”输入网站地址即可打开网页。已启动的本地预览也可以直接输入 `http://localhost:5173` 或 `http://127.0.0.1:5173`，不需要先登记服务；省略协议的 `localhost:5173`、`127.0.0.1:5173`、`[::1]:5173` 默认使用 HTTP，显式输入的 HTTPS 保持不变。新标签中也保留已登记服务入口。公网标签可以跨网站导航，本地预览和服务标签限定精确同源。可以调整浏览器宽度、切换标签、前进/后退/刷新。

“本地”指项目的**执行节点**，不是 Agent 运行进程所在的远端服务器。远端 DSH、Claude 或 Codex 调用 `browser_open` 打开 `127.0.0.1` 时，访问的是执行节点的服务。远端服务器的开发服务需要先通过相应服务预览或端口转发接入，再使用实际可访问的预览地址。打开标签本身不启动开发服务器。

Agent 创建的标签加载完成后会自动展开；创建中或加载失败不算完成。用户主动收起后，同一个标签不会因轮询或刷新再次弹出，新标签仍会自动展开。这个记录按项目与会话隔离，只保存标签编号。

桌面窗口有足够空间时，浏览器占用向右扩展出的区域，保留原工作区宽度；屏幕放不下或窗口已最大化时，使用独立浏览器窗口显示同一个 Page。收起时恢复之前的窗口尺寸；若用户已经移动或调整窗口，保留用户调整。普通网页及旧桌面壳使用覆盖面板，不改变聊天区宽度。

历史编队入口在首次点击“浏览器”时通过已有 `team_conversations.from_run` 接口关联原任务，不重新创建任务、签发权限或启动模型。

用户可以直接点击、输入、滚动、使用中文输入或粘贴，不需要“我来操作／交还 Agent”切换。原生网页获得键盘焦点后，用户优先，Agent 写操作暂停；用户返回聊天或其他工作台控件后释放，Agent 必须重新读取页面再继续。后台新建标签不抢焦点。工作台弹窗或重叠菜单打开时，原生页面暂时停放到客户区外，关闭后恢复同一页面；停车前按实际前台键盘焦点决定是否交还同窗口 Owner，避免隐藏网页继续接收输入。不同应用或其他窗口的焦点不会被抢走。

原生视图按面板 CSS 坐标、Owner 像素比例和 Windows DPI 放置；不通过模拟视口覆盖真实尺寸。主窗口与独立浏览器窗口之间迁移原生视图，保留同一页面和输入内容。Agent 截图仍是按需读取，不持续发送给模型。

图像流后备路径按面板 CSS 尺寸与屏幕像素比例绘制。交互时使用高质量 JPEG，标准缩放下传递浏览器合成帧（上限 30fps），高像素采集上限 15fps；停手约 300ms 后补无损 PNG，只保留最新变化。该路径的用户输入取得短期优先权，空闲后自动归还；旧显式接管接口仍需显式释放。

切换会话只切换观看的标签，不重建后台 Page。关闭标签、移除项目或退出 Crossnode 会关闭对应资源。重启后保留关闭历史，页面不会自动重放操作或登录。

## 当前范围

- 支持直接打开公共 HTTP/HTTPS 网站及其 CDN、重定向和跨站导航；支持按 URL 打开 localhost/IPv4 回环/IPv6 回环本地预览。本地预览保留精确同源模式。公网交互独立于只读截图 `visual_origins`，无需逐站登记。
- 普通 Agent 会话和小队会话都有独立标签绑定。单任务最多四个活跃标签，工作台最多十二个实例，单页面最多四个观看端。
- 原生标签使用独立 UUID WebView2 profile，图像流标签使用隔离 Context；均不继承日常 Chrome/Edge 登录态，不同标签当前也不共享登录态。同一任务内的项目本地文件预览（`project_file`）复用同一个任务级本地 HTTP 预览端口，因此同一任务内不同本地文件预览页共享同源存储，但与其他任务、其他项目和外部网站保持严格隔离；最后一个文件预览页关闭、任务关闭或项目关闭时释放该端口。
- 支持输入、滚动、常见快捷键、中文输入以及页面历史导航；暂不支持下载、文件上传、新网页弹窗、浏览器扩展或通用桌面操作。原生页面自身的文本选择与右键行为由 WebView2 处理。
- 页面版本覆盖 Crossnode 控制动作、导航与视口改变。网站自身的异步 DOM/AJAX 更新不构成完整页面快照锁；操作后仍需检查实际页面结果。

## Agent 工具

- `browser_tabs {}`：发现当前任务标签、`public_web` 可用性、已登记服务和 `local_preview`。`local_preview.execution_node_id` 标明回环地址所属的执行节点，`origins` 列出已绑定当前任务的本地来源，`requires_service_registration:false` 表示 URL-only 入口可用；是否允许当前 Agent 使用以 `available` 和当前权限为准。空服务列表不代表无法打开网页或已授权的本地预览。
- `browser_open {url,idempotency_key}`：在会话旁打开公共网页或已授权的回环本地预览。URL 会自动匹配同源的已登记服务；没有匹配服务时，Agent 可使用当前项目活跃命令拥有的监听端口，或 Owner 已为当前任务打开并授权的精确本地来源。仍支持 `{service_id,url?,idempotency_key}`；不启动服务进程。
- `browser_snapshot` / `browser_screenshot`：读取同一页面，返回 `page_revision`、控制状态及 `page_changed`。
- `browser_action` / `browser_navigate`：任务标签必须提供 `expected_revision`。旧画面、其他成员占用或用户接管时拒绝执行。
- `browser_release {browser_id}`：只释放自己的观察租约，方便其他成员继续；不会解除用户接管。

任务身份从执行记录解析，Agent 不能自行指定另一个会话。公共网页打开/操作需要当前执行的 execute 权限；完全访问不逐站审批，ask 模式遵守原操作审批，只读模式不能打开或操作网页。任务的 `web_enabled` 默认开启，关闭后 Agent 不能再访问该任务的公网标签，Owner 仍能操作。该设置不会给模型账号或现有浏览器登录态增加权限。

本地服务自动打开仍限于当前执行已授权命令配置对应的服务；完全访问可使用该项目已登记服务。Owner 的任务服务选择进一步收窄范围。`enabled` 控制 Agent 自动新开标签，关闭后不影响已有标签的既有范围。

Owner 在地址栏显式打开本地 URL，会把该精确来源授权给当前任务。Agent 不会仅凭一个任意回环 URL 获得整个本机网络访问权：未登记且未由 Owner 授权的来源，需要核实监听者属于当前 Host 管理的项目活跃命令。授权不跨任务共享，也不跨协议、主机或端口扩展。`localhost` 与 `127.0.0.1` 是不同来源；导航和子资源都沿用该标签的同源边界。Crossnode Owner API、Host 等控制端口不在本地预览授权范围内。

标签 DTO 的 `source` 为 `web`、`service` 或 `local`。URL 自动匹配已登记服务时仍为 `service`；直接本地预览为 `local`，可携带 `local_preview:{origin,authorization:'owner'|'project_command',operation_id?}`。界面优先显示网页标题；无标题的直接本地标签显示“本地预览”，不将空 `service_id` 当作公网标签。`web_enabled` 的公网开关不会把已授权本地标签误显示为 Agent 禁用。

旧原生会话若仍要求 `service_id`，可使用 `browser_tabs.public_web.legacy_service_id`（保留值 `__crossnode_public_web__`）加 URL，后台与 URL-only 使用同一策略。这个 ID 不能登记成真实本地服务。常驻进程将工具目录和运行包内容版本纳入复用条件，升级仅重建空闲进程；Codex 原生恢复不支持更新 dynamicTools，因此保留历史并提供上述兼容形态，不假称原生目录已刷新。更早完全没有浏览器工具的原生线程不在该兼容形态覆盖范围内。

公网浏览器通过每实例临时本机代理校验目标并连接固定公网 IP，公网模式仍拒绝私网、localhost、保留地址和非网页导航协议。本地 URL 使用单独的本地预览同源路径，不放宽公网模式的网络限制。公网代理自动沿用环境代理或 Windows 静态 HTTP/SOCKS 上游，关闭时回收。PAC/WPAD 和 VPN fake-IP DNS 暂不支持，会明确报错，不静默绕过代理直连。该机制不等于操作系统沙箱。

浏览器动作使用独立的有界输入队列，不与文件写入或命令执行争用一个繁忙标志。真正出队执行时重验权限、任务范围和未决操作围栏。开始导航后的不确定失败保留为 unknown，不换请求编号自动重放。

## Owner 接口

桌面内部另有 `window.crossnodeDesktop.nativeBrowser` 能力标识和 `setBrowserView`、`releaseBrowserView`、`focusBrowserView`。挂载请求包含项目、任务、浏览器、`mount_id`、序号、CSS 矩形和 `device_pixel_ratio`；释放和聚焦带 `attachment_epoch`，拒绝旧挂载和其他窗口请求。只有本机 Owner WebView 拥有这些 IPC 权限，外站网页不能调用。状态的 `presentation` 区分 `native` 与 `stream`；原生视图不订阅 `browser-stream`、不转发逐次鼠标键盘 RPC。

Host 与桌面父进程通过继承的 stdin/stdout JSONL 管道交换有界消息，Playwright 自定义 CDP transport 只暴露指定任务 Page 和其子目标，不开放调试端口。公网代理认证只响应本页精确代理来源，不能把代理凭据交给网站认证。原生焦点纪元在动作真正进入 WebView2 前复核，防止先取得租约后用户又开始输入的竞态。

`target` 为 `{kind:'conversation'|'team_conversation',id}`，所有接口同时要求 `project_id`。

| 接口                      | 作用                                     |
| ------------------------- | ---------------------------------------- |
| `task_browsers.list`      | 标签、已登记服务、自动打开设置           |
| `task_browsers.open`      | 按公共/本地 URL 或 service_id 创建标签；Owner 本地 URL 授权仅绑定当前任务，支持可选视口与 `initial_snapshot` |
| `task_browsers.open_file` | 单次请求解析项目文件、按规范文件身份复用活动页并打开本地预览（支持 `initial_snapshot`） |
| `task_browsers.prewarm`   | 为当前任务的项目文件预览预热一个全局唯一的屏外备用页（空闲 5 分钟回收，`CROSSNODE_BROWSER_PREWARM=0` 可关闭） |
| `task_browsers.configure` | 设置允许服务、自动打开及 web_enabled 策略 |
| `task_browsers.close`     | 关闭标签并保留历史                       |
| `task_browsers.state`     | 当前页面和控制状态                       |
| `task_browsers.viewport`  | 按观看端尺寸和像素比例适配画面，不接管控制 |
| `task_browsers.control`   | 输入时自动接管；兼容显式接管、归还和断开 |
| `task_browsers.input`     | 带控制纪元、视口纪元和输入序号的用户输入 |

`task_browsers.viewport` 接受 `viewer_id`、`width`（320–1600）、`height`（240–1200）及 `device_scale_factor`（1–3）。用户正在拖动、按键或其他观看端正在操作时返回 `BROWSER_BUSY`，调用方等待空闲后再适配，不能改动操作中的坐标系。实际视口改变会更新页面修订号和视口纪元，旧坐标与旧 Agent 页面操作不能继续执行。

`task_browsers.control` 的 `take` 可传 `automatic:true`。状态中的 `owner_control_mode` 区分 `automatic`、`explicit` 与无接管的 `null`；输入序号与控制纪元仍用于拒绝重复或过期操作，不自动重放未确认的鼠标、键盘或导航。

`GET /api/v1/browser-stream` 使用同源 Owner Cookie 和 `X-Crossnode-Control:1`，参数包含项目、目标类型/ID、浏览器 ID 和 viewer ID。NDJSON 传输 PNG/JPEG 帧及状态，`mime_type` 标明格式、`quality` 标明无损或压缩，`width/height` 是实际图像像素，`viewport_width/viewport_height` 是输入坐标使用的 CSS 像素。慢消费者仅保留最新帧，最后观看者离开后停止画面流。没有公开 CDP 端口，也不把 Owner Cookie 注入目标网页。

连续画面和键盘正文不写入事件数据库或浏览器本地存储，不送入模型上下文。Agent 截图仍使用单独的按需 PNG 图像工具。

## 验证与部署

本地 URL 增量应分开核对：地址栏 URL-only 请求与无标题“本地预览”标签；公网开关关闭时本地标签的展示；已登记服务的 URL 自动匹配；当前项目命令监听端口归属；Owner 精确来源的任务隔离；控制端口、跨来源导航和子资源拒绝。界面合成 RPC 回归只能验证前端接入，不能代替真实监听归属、后端策略或远端 Agent 的端到端验收。

`tests/workbench-local-preview-browser.test.ts` 使用临时本机页面和真实 Edge 验证地址栏、标签及本地/公网展示状态；API 为合成回执，测试不连接用户开发服务、不调用模型。省略协议的回环地址、显式 HTTPS，以及原有非网页协议和凭据 URL 拒绝也在该回归内。

自动化覆盖真实 Edge、真实 Owner API 和 Agent Host 工具路径，包括同实例输入/截图、中文、控制切换、输入序号去重、旧纪元拒绝、任务隔离、历史和关闭回收。实际前端还通过隔离后端进行宽屏/窄屏操作验证；测试不调用真实模型。

原生容器证据在 `.crossnode/native-browser-20261028/`：真实 WebView2、完整 Host 和实际前端验证了直接输入、Agent 在同一网页继续填充、用户焦点围栏、弹窗停车/恢复、独立窗口迁移/关闭迁回、隐藏截图与公网 GitHub 读取。正常原生展示的图像流订阅数为零。这些测试没有调用真实模型，也不替代不同显示器和全部缩放比例的用户验收。

历史本地浏览器证据：`.crossnode/task-browser-20261028/`。公共网页增量证据：`.crossnode/browser-web-20261028/`。2026-10-28 的独立前端工作区中保留 `.crossnode/browser-panel-backup-20261028/public-web/public-web-ui-report.json`，对应当时真实 GitHub、跨站导航及零本地服务的界面验证；当前源码与桌面构建统一位于 `D:/PythonCode/Agent/work`。这些历史报告不代表本次本地 URL 功能已经通过真实模型或各远端节点的完整端到端验收。
