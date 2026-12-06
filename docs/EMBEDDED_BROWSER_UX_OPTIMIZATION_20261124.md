# Crossnode 内嵌浏览器体验优化实施方案

2026-11-24 · 实施交接给 Neon · 适用源码目录 `D:/PythonCode/Agent/work`

**建议先交付导航反馈和网页新标签，再做跨节点预览与最近访问，最后接入页面元素标注。** Windows 桌面已有原生 WebView2，用户和 Agent 可以操作同一个 Page。现阶段最值得投入的，是让用户知道点按是否生效、打开的是哪台机器上的服务，以及怎样把眼前的问题准确交给 Agent。三批可以分别交付，均可沿用现有桌面壳、浏览器实例和任务权限模型。

本文区分当前源码行为、T3 的参考做法和建议实现的行为。验收表是 Neon 实施后的验证目标。此次对比依据源码，没有两款桌面应用的并排实测或延迟基准。T3 引用固定在与前次对比相同的版本。[T3 源码快照](https://github.com/pingdotgg/t3code/tree/f1e390665a119c59ca01492713fa161a5e07200b)

## 1. 用户应当能完成的三件事

| 批次 | 日常场景 | 交付时用户能看到什么 |
| --- | --- | --- |
| 一 · 浏览和恢复 | 在会话中检查刚生成的页面，打开文档，再回到仍在编辑的表单 | 有历史才能后退；慢页面可停止；新窗口请求有去向；打开失败后有对应动作；切换标签保留原页 |
| 二 · 找到正确的开发服务 | Windows 项目和云端 Linux 终端各有一个 `localhost:5173` | 看到节点名和原始端口；终端点开直达正确服务；在会话里能再次找到它；转发失效时知道回哪个终端 |
| 三 · 把页面问题带回对话 | 指出“这个按钮和上面的输入框没有对齐” | 点选元素、预览引用、一键加入当前草稿；可附局部截图；用户补充要求后自行发送 |

## 2. 可以直接复用的实现

| 用户看到的部分 | 当前实现与实施含义 |
| --- | --- |
| 原生页与流式页 | Coordinator 有原生运行时时创建任务 WebView；另一条路径创建独立 Playwright 页面，将画面传给 Workbench。前端按 `presentation` 选组件。Windows 原生页直接接收键鼠，流式页有画面纪元、坐标映射和输入队列。工具栏应给两条路径一致的用户语义，允许底层能力不同。[创建 Page](../packages/coordinator/src/browsers.ts#L324) · [选择展示组件](../packages/workbench/src/ui-task-browser.tsx#L507) · [流式坐标映射](../packages/workbench/src/lib-browser-input.ts#L30) |
| 标签和面板 | 页面属于后台任务；React 挂载只拥有展示附件。宽屏使用会话内分栏，窄屏使用覆盖面板。首次 Agent 页面就绪、用户主动收起、后续页面未读提示已有实现。较早使用文档还描述了自动分离窗口，实施以当前调用方和测试为准。[当前面板](../packages/workbench/src/ui-task-browser.tsx#L398) · [页就绪与未读](../packages/workbench/src/ui-task-browser.tsx#L438) · [面板行为测试](../tests/workbench-tools-explicit-open-browser.test.ts) |
| 浏览与管理权限 | 普通会话和小队均用 `project_id + target.kind + target.id` 确定归属。公网、登记服务、直接本地预览和项目文件各有打开规则。用户对原生页取得焦点后拥有输入优先权。保留已有任务归属、来源和操作版本核对。[任务入口](../packages/coordinator/src/task-browsers.ts#L228) · [原生焦点处理](../packages/coordinator/src/browser-live.ts#L235) |
| 终端链接和聊天链接 | 终端已有按 `terminal_id` 打开预览的入口和远端转发。聊天回复已有默认浏览器／侧栏偏好、修饰键点击和复制链接。可复用这些操作与文案。[终端入口](../packages/workbench/src/ui-terminal.tsx#L288) · [远端转发](../packages/coordinator/src/terminal-previews.ts#L80) · [聊天链接菜单](../packages/workbench/src/ui-file-refs.tsx#L76) |
| 已关闭页面与会话草稿 | 任务标签查询已经返回当前任务的历史记录。浏览器目录保存脱敏的 `last_url`。普通会话和小队输入框也都支持将终端选区追加到正确的草稿，可作为元素标注的接入范例。[任务历史](../packages/coordinator/src/task-browsers.ts#L148) · [历史地址处理](../packages/coordinator/src/browsers.ts#L236) · [普通会话](../packages/workbench/src/ui-conversation.tsx#L984) · [小队会话](../packages/workbench/src/ui-team-chat.tsx#L113) |

T3 的桌面页面宿主保持已有 webview 的渲染顺序，面板提供展示位置。服务端页面另有画面和输入组件。Crossnode 已经具备相近的分工。本方案借鉴 T3 的操作、状态反馈与会话衔接，保留 Crossnode 当前让人和 Agent 共用同一 Page 的实现。[T3 桌面宿主](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/apps/web/src/browser/ElectronBrowserHost.tsx) · [T3 服务端展示](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/apps/web/src/browser/ServerBrowserSurface.tsx)

## 3. 第一批 · 导航反馈、新标签和失败恢复

### 3.1 让按钮反映页面真实状态

**当前问题。** 原生工具栏用同一个 `disabled` 判断后退、前进和刷新，流式工具栏也统一按 `interactive` 判断。原生视图挂载成功可以显示“就绪”，流式页收到首帧可以显示“已连接”；这两个信号各自说明展示通道可用。它们不足以证明本次主文档导航成功。首次创建还要等待 `goto` 和首个快照，用户从聊天点开网址时，面板可能一直等到创建返回才展开。[原生工具栏](../packages/workbench/src/ui-browser-native.tsx#L144) · [流式工具栏](../packages/workbench/src/ui-browser-live.tsx#L422) · [创建与首次快照](../packages/coordinator/src/browsers.ts#L426) · [打开入口](../packages/workbench/src/ui-task-browser.tsx#L517)

**目标交互。** 用户在聊天中选择“在侧边浏览器中打开”时，面板立即显示目的地和“正在打开”；旧页在后台保留。用户主动收起或切去别处后，较晚返回的打开结果归入原标签，不抢回焦点。打开第一页时后退和前进置灰，导航到第二页后可以后退；重定向、网页内部链接、同文档历史变化也要反映引擎状态。地址栏获得焦点时全选；`Esc` 恢复当前网址；中文输入法确认候选词时留在编辑态，结束组合后的下一次回车才导航。可用能力下支持 `Ctrl/Cmd+L`，在预览区域生效，保留聊天、终端和宿主原有快捷键。[T3 导航栏](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/apps/web/src/components/preview/PreviewChromeRow.tsx#L101)

**实现建议。** 在已有 `BrowserLiveState` 中增加可选的导航状态，包括能否后退／前进、当前主文档加载阶段及安全的失败原因。优先从当前页面引擎通过 CDP `Page.getNavigationHistory` 读取历史位置，通过现有页面事件更新；单凭地址字符串或手工记录点击次数会漏掉网页内部导航。注意原生和流式页均从 `about:blank` 创建再执行首次 `goto`，须记录首次提交条目作为历史下界，避免首屏误亮后退或退回空白页；`Page.getNavigationHistory` 不在原生输入租约拦截列表内，双端可共用同一读取逻辑。将工具栏视觉和键盘行为共享（中文输入法确认键可沿用 `createComposerKeys` 逻辑），具体导航仍走各自的控制路径。旧 Host 缺字段时沿用可工作的基本导航，缺少停止能力时保留刷新。现状核对：`native_browser.rs` 当前仅派发 `reason: 'geometry'` 的 `crossnode:browser-view-state`（前端已忽略），线上原生页实际完全依赖 750 ms 轮询；第一批须把原生侧已收到的导航／加载／焦点变化真正桥回前端失效通知，而不是靠提高轮询频率。[现有状态与事件](../packages/coordinator/src/browser-live.ts#L183) · [任务浏览器接口](../packages/coordinator/src/task-browser-contracts.ts) · [原生状态读取](../packages/workbench/src/ui-browser-native.tsx#L58) · [原生几何事件](../native/desktop/src/native_browser.rs#L186) · [输入法键控](../packages/workbench/src/lib-composer-keys.ts#L11)

**停止必须能在加载中生效。** 工具栏发起导航后，原生前端会等待它返回，后端也会串行等待当前输入结束。如果停止按钮继续排在这次导航后面，按钮即使能点也不会中断慢页。应允许持有该标签操作权的用户通过带外通道调用 `Page.stopLoading` 中断当前导航，校验标签和导航身份，忽略上一次导航迟到的完成事件。后端必须按活动导航令牌标记“用户主动停止”，将随之触发的 `ERR_ABORTED` 正常收敛为 `stopped` 状态，避免落入 `BROWSER_EFFECT_UNKNOWN` 触发流式端 `inputFault` 断流报错，并确保原生工具栏正确归还控制租约。停止只影响加载，保留同一 Page、表单和任务；界面显示“已停止”，随后允许用户决定是否刷新。首次创建慢页时，`openUrlInPanel` 当前以 `show=false` 延迟展开面板且 `run()` 用全局单 `busy` 锁住全栏；应改为点击即展开并按请求维度显示打开进度（支持取消且不阻塞切换／关闭其他标签）。[原生等待路径](../packages/workbench/src/ui-browser-native.tsx#L144) · [输入队列](../packages/coordinator/src/browser-live.ts#L516) · [历史导航执行](../packages/coordinator/src/browser-live.ts#L654) · [面板打开锁](../packages/workbench/src/ui-task-browser.tsx#L510)

### 3.2 让网页里的新窗口请求有明确去向

**当前问题。** 原生页统一拒绝 `on_new_window`，流式页关闭额外创建的 Page。用户点击文档站点的“在新标签打开”可能看不到任何反馈。T3 根据打开方式区分普通新标签、需要原窗口关系的弹窗和当前页导航，这个区分尤其影响登录流程。[原生策略](../native/desktop/src/native_browser.rs#L117) · [流式策略](../packages/coordinator/src/browsers.ts#L393) · [T3 新窗口决策](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/apps/desktop/src/preview/Manager.ts#L491)

| 操作 | 第一批行为 |
| --- | --- |
| 用户点开允许访问的普通 HTTP(S) 文档链接，请求新标签 | 在当前任务创建一个受管标签。前台打开时选中它，明确的后台打开保持当前页。原页的输入和滚动位置保留 |
| 当前会话已有四个活动标签 | 保留原页，显示“此会话已打开 4 个页面，关闭一个后可再打开”；由后端沿用现有容量判定，前端同步给出反馈 |
| 需要原窗口回调的登录弹窗、带提交内容的导航，或无法可靠判定类型 | 显示“此流程需要独立窗口”。对可外开的公共站点，提供在系统浏览器打开原站的动作，让用户在那里从头继续。保留独立标签的登录态隔离；不复制提交内容或登录回调地址 |
| 站点自动弹窗、来源不明，或新目标超出当前页允许的范围 | 维持当前页范围；对明确的用户操作显示受限原因。**本地／服务预览页（`service` 模式）中用户主动点击外部普通 HTTP(S) 公共链接**时，不得扩大原页同源范围，显示明确提示并提供“在公网新标签打开（仅受 `web_enabled` 允许时）／在系统浏览器打开”动作；公网网页请求本地回环或私有地址一律拒绝。后台自动请求不连续抢焦点或反复弹提示 |

两个展示端均将受管标签的创建交给专用内部入口（继承父页作用域）。**网页发出的请求不能直接调用 Owner 地址栏 `taskBrowsers.open()` 分支**，否则会命中 `localPreviewUrl` 并写入 `local_owner_authorized = 1`，使网页自行替 Agent 开启本地预览权限。普通链接须继承父页已获准的范围；子页创建以及后续导航都落实该范围。双端机制存在不对称：原生侧 Tauri `on_new_window` 拿不到 `IsUserInitiated`／POST 证据，且 WebView2 会同时上报 CDP `Page.windowOpen`，须在原生侧设单一仲裁点（如 COM `NewWindowRequested` 或单源去重）避免双开；流式侧 `context.on('page')` 触发时请求往往已发出，须借助已有 `context.route('**/*', ...)` 按 `frame.page() !== page` 提前截断并核对 `method === 'GET'`，再结合 `popup.opener()` 区分普通新标签与回调弹窗。若当前引擎拿不到区分普通链接和提交的证据，退回有解释的提示。系统浏览器入口只接受此动作适用的地址，外开不转移隔离标签的 Cookie。[任务创建与限额](../packages/coordinator/src/task-browsers.ts#L253) · [流式路由拦截](../packages/coordinator/src/browsers.ts#L368) · [Owner 外开处理](../native/desktop/src/external_links.rs) · [现有隔离约定](TASK_BROWSER_PANEL.md)

### 3.3 错误提示应让用户知道下一步点哪里

| 能确认的事实 | 用户动作与文案示例 |
| --- | --- |
| 已知本地来源，端口拒绝连接 | “项目 Windows · 5173 拒绝连接”。有来源终端时给“查看终端”；用户确认服务就绪后可重新打开 |
| 节点或其转发已断开 | 显示节点名，提供回到来源终端或节点的入口；重新连接后，由用户重开该来源 |
| 主文档遇到 DNS、代理或证书错误 | 显示已有安全诊断，技术细节可展开。证据只有“连接失败”时不推断服务已停止。子资源失败不覆盖正常工作的整页 |
| 页面仍存活，观看端断流或原生视图挂载失败 | “重新连接画面”或“重新显示页面”重连同一个 `browser_id`。保留当前网页的表单内容 |
| 首次打开失败，后台已经清理实例；或导航结果未知 | 前者由用户显式重新打开；后者先核对已有状态，保留不确定结果。查看状态、重连画面、发送新导航是三个不同动作 |

已有 `browserOpenFailureMessage` 可区分导航与首次快照，并归类 DNS、代理、证书和网络失败；沿用其脱敏规则。首次导航已发出、快照失败时已有 `BROWSER_EFFECT_UNKNOWN` 语义。注意当前两处缺口：一是 `browser-live.ts` 对创建后的后续导航直接吞掉了异常信息，未复用 `browserOpenFailureMessage` 分类，第一批需补齐结构化失败分类（保留 `BROWSER_EFFECT_UNKNOWN` 账本语义）；二是切换标签或切换工具栏会卸载 `<BrowserContents>`，因此页面级加载、失败和待处理弹窗提示须保存在 Coordinator `BrowserLiveState` 或 `ui-task-browser` 按 `browser_id` 持有的状态中。错误卡可把已知原因翻译成人话，详情保留原错误分类。T3 的失败页值得借的是“目的地＋原因＋可执行动作”的结构。[现有打开诊断测试](../tests/browser-open-diagnostics.test.ts) · [后续导航异常吞没](../packages/coordinator/src/browser-live.ts#L673) · [现有流式重连](../packages/workbench/src/ui-browser-live.tsx#L227) · [标签卸载边界](../packages/workbench/src/ui-task-browser.tsx#L815) · [T3 错误页](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/apps/web/src/components/preview/PreviewUnreachable.tsx#L59)

## 4. 第二批 · 让 localhost 指向清楚，让服务容易再打开

**真实工作流。** 本地 Windows 项目和 SSH 连接的 Linux 节点都可能监听 `5173`。在任务地址栏直接输入回环地址，沿用项目执行节点语义；点击远端终端输出的链接时，`TerminalPreviews.open()` 按匹配的终端节点建立转发，然后用分配的本机端口打开页面。已经有转发实现，体验缺口在于来源信息进入标签后容易丢失，而且再次打开时不能把旧的临时端口当作稳定地址。[本地预览说明](TASK_BROWSER_PANEL.md) · [终端查找与转发](../packages/coordinator/src/terminal-previews.ts#L55) · [T3 目标与外开地址解析](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/apps/web/src/browser/browserTargetResolver.ts#L66)

1. **显示服务来源。** 对回环预览，在地址栏旁显示真实节点名和原始端口，例如 `项目 Windows · 5173`、`云端 Linux · 5173（已转发）`。节点名来自终端或项目配置；网页标题只用来命名页面。普通公网网页无需占用宽度显示节点标记。窄屏保留来源入口，完整节点名放入可键盘访问的详情。
2. **保留原始地址与当前路由的区别。** `TerminalPreviews.open()` 当前在调用 `taskBrowsers.open()` 前直接将 URL 改写为 `127.0.0.1:<localPort>`，导致前端地址栏与 `last_url` 都看到临时端口。应在 `task_browser_tabs` 记录脱敏来源（节点、终端、原始 origin）并维护“逻辑地址（展示与复制）↔ 运行时转发地址（引擎访问）”映射：本次浏览保留原始协议、路径、查询和片段；地址栏对当前来源进行相对导航或刷新时沿用同一转发路由；用户主动输入新目标时才走对应的地址解析。展示“云端 Linux”不产生新的授权。公网和已登记服务继续服从各自的来源限制。
3. **对齐终端前后端识别。** 终端当前仅把带 HTTP(S) 的 `localhost`、`127.0.0.1`、`[::1]` 识别为可点链接，后端还支持常见监听地址 `0.0.0.0`、`[::]`。把后两种接入同一终端预览路径，同时修复现有正则的两处边界缺陷：补充完整主机边界（避免把 `http://localhost.evil.com` 截成 `http://localhost`），允许无 `/` 直接跟 `?`/`#` 并剥离末尾标点（如 `)`、`,`、`.`）。地址栏 `browserAddress()` 同步补齐无协议 `0.0.0.0`、`[::]` 默认走 `http://`。两端相同的输入样例可同时覆盖链接识别和转发。[前端识别](../packages/workbench/src/ui-terminal.tsx#L103) · [地址栏解析](../packages/workbench/src/lib-browser-input.ts#L18) · [通配地址和 IPv6 测试](../tests/terminal-previews.test.ts#L66)
4. **让新标签页优先显示能打开的内容。** 保留一个可直接输入的网址框。列出已有的运行服务，点击服务行即打开，保留行内或菜单中的 Agent 授权设置；其下展示本会话最近预览，带来源和端口。先复用任务记录、登记服务和本会话实际打开过的终端来源，避免为这一版另建系统级端口扫描。已打开同一来源和目标时，“最近预览”优先激活已有标签，显式“新标签”继续创建独立页。[当前新标签页](../packages/workbench/src/ui-task-browser.tsx#L777) · [T3 新标签页](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/apps/web/src/components/preview/PreviewEmptyState.tsx)
5. **重开按来源恢复。** 远端预览记录最少需要能追溯到原任务、终端、节点和原始服务。当前转发表主要在内存，持久化只补展示与重新定位所需的脱敏来源。会话历史按同一 `project_id + target` 查询，直接复用已有 `last_url` 脱敏规则；禁止把活动标签的完整运行时 URL 倒灌到历史。旧条目缺来源、原终端已关闭、地址含 `/launch/[redacted]` 等情况，展示为历史并解释如何从服务或终端重开。不要猜节点或访问旧转发端口。系统浏览器只在其所在机器确实能到达且允许外开的地址上提供此动作；不会把两台机器上的同名 `localhost` 互换。[转发归属与清理](../packages/coordinator/src/terminal-previews.ts#L116) · [历史兼容与脱敏测试](../tests/browser-history.test.ts)

**双机验收的关键证据**是两台机器的 `5173` 分别返回不同的页面标识，例如 `Windows 项目` 和 `Linux 终端`。记录用户从哪个入口打开、界面显示什么节点、实际响应由哪台机器给出。仅凭地址栏或按钮文案相同，无法证明路由正确。

## 5. 第三批 · 点选网页元素并加入会话草稿

**一次完整交互。** 用户在当前页面点“选取元素”，移动指针看到边界，点一下目标后得到可删除的引用预览。例如 `button「保存更改」 · 项目 Windows · /settings`。用户选“加入当前对话”，原草稿后出现引用，可附一张局部截图；用户继续输入“和上面的输入框左对齐”，最后自行发送。`Esc`、切换标签或收起面板均可退出选取。选中的按钮本身不会被点击，也不会提交表单。

**建议的数据范围。** 引用包含页面来源、脱敏路径、短标签或角色、可见名称；有可靠定位信息时可附简短选择器。`browser_id`、页面修订号、视口和选框属于采集时的校验信息；发送给 Agent 的文字应便于理解，选框也不能成为稍后自动点击的指令。页面内容变化后，Agent 若要操作，仍需重新观察。默认避开密码、表单输入值和整页 HTML；局部截图由用户预览和移除。T3 的元素数据还包含样式、可选组件和源码信息，Crossnode 第一版无需把框架组件映射纳入交付条件。[T3 选区结构](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/apps/desktop/src/preview/PickedElementPayload.ts#L22) · [T3 标注与可选截图](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/apps/web/src/components/preview/PreviewView.tsx#L877)

| 落点 | 实施要点 |
| --- | --- |
| Windows 原生页 | 子 WebView2 硬件层必然盖在 Owner HTML 之上，无法靠外层 React 透明层覆盖。优先评估 Chromium CDP `Overlay.setInspectMode`／`Overlay.inspectNodeRequested`（引擎级高亮与点击拦截、零 DOM 污染、天然对齐缩放与滚动；将 `Overlay.*` 事件加入 `CDP_EVENTS` 并在真实 WebView2 上先验证 `SetAreDevToolsEnabled(false)` 下是否可用），仅在 WebView2 受限时回退到页内隔离遮罩。选取状态下沿用用户优先原则，结束时释放该次控制并恢复焦点。[原生展示和遮挡处理](../packages/workbench/src/lib-browser-native.ts#L62) · [原生 CDP 事件表](../native/desktop/src/native_browser.rs#L308) |
| 流式页 | 使用当前画面的坐标换算和页面／视口版本。可通过已有页面宿主命中元素并按需取局部截图；选择时若页面已经导航或尺寸变化，提示重新选取。显示的高亮、实际元素和截图范围都要在缩放与留白条件下对得上。[坐标映射](../packages/workbench/src/lib-browser-input.ts#L30) · [流式页控制](../packages/workbench/src/ui-browser-live.tsx#L258) |
| 草稿和图片 | 复用普通会话、小队现有的按目标选择输入框及追加草稿逻辑。用户选取后切到另一会话，迟到的结果不得写入另一个草稿。复用现有图片附件上传、大小限制和移除操作。现状核对：`useChatAttachments` 当前仅接入普通会话与通话席位，**小队会话（`ui-team-chat.tsx`）仅支持纯文本草稿**，第三批对小队先默认降级为文字引用并明确提示不支持附图（除非另行补齐小队附件能力）。截图失败或当前输入框仅支持文字时保留文字标注；没有匹配的草稿时保留可复制文字并解释原因。[选区投递到指定草稿](../packages/workbench/src/lib-terminal-selection.ts#L57) · [附件能力与限制](../packages/workbench/src/lib-chat-attachments.ts#L53) · [小队输入框](../packages/workbench/src/ui-team-chat.tsx#L113) |

优先打通指定任务下“选一个元素 → 追加文字引用 → 用户发送”的完整路径，再接局部截图。对于无法可靠命中的跨域子页面或不具备选择能力的旧桌面壳，按实际能力提供退路，例如保留当前页面引用或手动附图。不要伪造选择器、源码行号或已添加附件。

## 6. 实施后的验收与交付

| 编号 | 操作与环境 | 可判定的通过条件 |
| --- | --- | --- |
| A1 | Windows 原生和流式分别打开首页 → 第二页 → 后退 → 前进 | 两个方向按钮准确；跨标签返回后原表单和滚动位置保留；重新挂载仍对应原 `browser_id` |
| A2 | 用慢响应页面触发导航，加载未结束时点停止，再打开另一个页面 | 停止先于慢响应自然完成；旧导航迟到的完成／失败事件不会覆盖新页；每次明确动作最多触发一次目标导航 |
| A3 | 从聊天链接打开慢页后继续输入；从地址栏用中文输入法确认候选词，再按回车 | 面板先给打开反馈，异步完成不抢聊天焦点；候选确认不导航，后续回车只导航一次 |
| A4 | 在表单页打开普通新标签、后台标签、需登录弹窗；填满四个标签再试 | 原页输入保留，普通新标签仅出现一次，后台不抢焦点，限额或不支持流程有可见说明；公网网页不能由此取得本地预览权限 |
| A5 | 分别制造文档导航失败、非主文档资源失败、观看端断流，以及首次导航后快照失败 | 四者反馈可区分；只有画面断流时重连原页；普通网页仍可使用时保留内容；未知结果不自动重发 |
| B1 | Windows 项目和 Linux 终端使用同一端口；另试终端输出 `0.0.0.0` 和 `[::]` | 地址栏入口到项目节点，终端入口到该终端节点；标签显示原端口；活跃预览的路径、查询和片段正确。IPv6 以环境确实提供相应监听为前提 |
| B2 | 同一服务从“最近预览”重开；关闭终端、断开节点、重启工作台后分别再试 | 活动页优先复用；需要时取得当前有效转发；无有效来源时给正确入口；跨任务看不到历史、落盘无临时令牌且不会访问已回收转发 |
| C1 | 原生和流式各选一次按钮，含滚动、缩放；在普通会话与小队已有草稿时加入引用 | 引用和截图对应选中的元素（小队在未接入图片附件前仅追加文字引用并提示），底层按钮未执行；原文保留，只追加到当前草稿一次；取消无新增，用户发送前没有模型消息 |
| C2 | 选择与截图之间切页、切会话或改变视口；模拟截图失败或图片能力不足 | 旧目标不会写入新会话，不用陈旧坐标；用户可重选；截图失败仍可保留已确认的文字标注 |

### 复用哪些检查

- **第一批**以现有浏览器控制、原生事件、面板焦点和失败诊断用例为基础，补足慢导航可中断、普通开新标签与后台标签回归。用真实 WebView2 验证子窗口和焦点；前端模拟 RPC 适合验证按钮文案与状态切换。[浏览器控制](../tests/browser-live.test.ts) · [原生失效通知](../tests/native-browser-invalidation-browser.test.ts) · [失败诊断](../tests/browser-open-diagnostics.test.ts) · [面板行为](../tests/workbench-tools-explicit-open-browser.test.ts)
- **第二批**沿用已有地址栏与转发测试。`terminal-previews.test.ts` 使用可控的转发替身，适合验证归属、并发清理和地址保留；另外跑一次真正的 Windows 项目＋Linux SSH 终端同端口场景。保留断开后资源释放、历史脱敏和项目隔离断言。[工作台本地预览](../tests/workbench-local-preview-browser.test.ts) · [终端预览](../tests/terminal-previews.test.ts) · [浏览器历史](../tests/browser-history.test.ts)
- **第三批**在现有草稿及图片附件覆盖上增加选取→草稿的完整用例。原生 Windows 和实际流式工作台各验一次。Linux／macOS 记录实际走的 `presentation`，只把真实跑过的路径标为已验收。[草稿持久化](../tests/chat-draft-persistence-browser.test.ts) · [图片附件预览](../tests/attachment-image-preview-browser.test.ts) · [真实页面与流式画面测试](../tests/browser-live-quality.test.ts)

功能改动后运行 `npm run check` 和受影响的定向测试。前端用 `npm run build:workbench`；改动 Coordinator、桌面 Host 或原生壳时构建相应桌面产物，`npm run build:desktop` 会先构建 Host 再编译桌面壳。管理接口变动时同步项目生成的 contracts。交接时分别记录源码、构建产物和本次启动验证的应用版本，以及实测平台／展示路径；列明仍需真机验证的项目。[构建与检查入口](../package.json#L15) · [桌面构建](../scripts/build-desktop.ts#L8)

**交付顺序。** 先用 A1–A5 证明它作为一个浏览器好用，再用 B1–B2 证明跨节点时打开了正确服务，最后用 C1–C2 证明它比单独的浏览器更方便交代修改。页内查找、设备尺寸预设、录屏和浮窗可以在这些路径稳定后按实际使用频率排期。
