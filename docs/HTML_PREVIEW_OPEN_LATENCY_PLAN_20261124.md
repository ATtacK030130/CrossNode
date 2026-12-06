# 聊天 HTML 预览打开耗时优化方案

**结论：先补分段计时，再去掉打开路径上的串行等待，然后为项目文件预览预热一个原生页。** 当前每次单击 HTML 都会新建一套 WebView2 进程和一个空白 profile，导航完成后还要先抓一次页面快照，侧栏才显示画面。页面内容本身几乎不耗时。预热命中后，打开耗时预计从约 2 秒降到 0.5 秒以内。不改变现有隔离模型的部分可以先交付；共享 WebView2 环境放到决策门之后再决定。

本文和 [内嵌浏览器返修单 R6](EMBEDDED_BROWSER_UX_REWORK_20261124.md) 分工不同：R6 负责“点一次只开一页、再点复用原页”的正确性，本文只处理“从点击到看见画面”的耗时。凡涉及复用和去重的改动，都必须继续满足 R6 的关闭条件。

## 1. 现状与证据

### 1.1 已测到的数据（2026-11-24，Windows 桌面、原生 WebView2 展示）

| 编号 | 观察 | 数据 |
|---|---|---|
| E1 | 打开 `pelican-saltwind-ride.html`（9,311 字节，无外部请求），走 Agent `browser_open` → `task_browsers.open` 原生路径 | 后端约 **1,953 ms**：`task_browser_tabs.created_at 08:32:36.942` → `browser_instances` 变为 `running` 的时间 `08:32:38.896` |
| E2 | 每套 WebView2 环境的进程数（按 `--user-data-dir` 分组统计） | 每套 **6–7 个** `msedgewebview2.exe` |
| E3 | `%LOCALAPPDATA%\CrossnodeWorkstation\native-browsers` 下的 profile | 单个 profile 首次使用后约 150–194 个文件、5–10 MB；目前残留 **10 个**未清理目录；Defender 实时防护处于开启状态 |
| E4 | 状态库大小 | `catalogue.sqlite` **733 MB**，项目 `operations.sqlite` **306 MB**。`session_events` 中 `native.event` 124,914 行、`session.activity` 47,682 行、`stream.event` 33,832 行。用独立进程做一次带过滤的只读扫描耗时约 3.1 s |
| E5 | 历史记录 | `pelican-bike.html` 于 06:21:47 打开，14.9 s 后被关闭，06:22:03 又重新打开。推测是用户等待过久后重点了一次 |

**尚未测到的数据**：1,953 ms 在各阶段的分布、前端从点击到可见的总时间，以及打开期间 Host 事件循环的延迟。E4 的扫描在独立进程中运行，不能直接说明 Host 被阻塞。第 3 节的 P0 就是用来补这些数据的。

### 1.3 P0 进展（2026-11-24）

**已接入的计时。**

- 后端：`task_browsers.open` 与 Agent `browser_open` 都返回 `timing`（`total_ms`、`stages`、`native`、`event_loop`），并写入浏览器事件 `browser.open_timing`。实现见 [browser-open-timing.ts](../packages/coordinator/src/browser-open-timing.ts)。
- 桌面端：`native.create` 回执带 `native_timing`，包括 `profile_dir`、`add_child`、`bind_com`、`cdp_identity` 和 `total`。Host 补充 `bridge_ready`、`native_create`、`cdp_connect`、`proxy_auth` 四项。
- 前端：从点击到原生视图可见，记录 `preview`、`list`、`open_sent`、`open_returned`、`visible`。最近 20 次放在 `window.__crossnodeBrowserOpenTimings`，实现见 [lib-browser-open-timing.ts](../packages/workbench/src/lib-browser-open-timing.ts)。
- 以上计时都只记录阶段名和毫秒数，不含 URL 或路径。

**基准脚本。** 运行 `node scripts/bench-html-preview.ts --runs 10 --html <文件>`。脚本在临时 fixture 上启动独立 Host，调用真实 Owner RPC。因为没有桌面壳，走的是流式展示路径（无头 Edge）。

**第一次实测**：流式路径，`pelican-saltwind-ride.html`（9,311 字节），10 次。下表 p50/p95 统计第 2–10 次，单位 ms。

| 阶段 | 首次 | p50 | p95 |
|---|---|---|---|
| `stream_launch`（启动浏览器） | 729 | 447 | 526 |
| `stream_page`（上下文与页面） | 405 | 389 | 450 |
| `route_setup` | 87 | 73 | 101 |
| `goto` | 131 | 150 | 224 |
| `commit` | 20 | 22 | 35 |
| `snapshot` | 127 | 71 | 145 |
| 其余各阶段合计（文件服务、代理、数据库等） | 11 | < 10 | < 12 |
| **Host 总计** | 1,511 | **1,158** | 1,291 |
| RPC 往返 | 1,525 | 1,178 | 1,307 |

结论：创建浏览器占 **约 72%**，是主要耗时，对应文件中的 P2 预热。快照和路由设置各占约 6%，对应 P1.1、P1.2。文件服务、代理和数据库合计不到 1%，按本测量结果，P1.4 只作为 P2 的前提保留，单独没有延迟收益。空闲隔离 Host 的事件循环 p99 中位数为 23 ms。

**真实 WebView2 首次实测**：部署并重启后，用 Agent `browser_open` 打开同一文件一次（09:07Z，仅 1 个样本），单位 ms。

| 阶段 | 耗时 | 占比 |
|---|---|---|
| `native_surface` | 914 | 73% |
| 其中桌面端 `add_child`（创建 WebView2） | 883 | 71% |
| 其中 `bind_com`、CDP 身份、建 profile 目录、`cdp_connect`、代理鉴权 | 合计 29 | 2% |
| `snapshot` | 174 | 14% |
| `goto` + `commit` | 97 | 8% |
| `file_server`（含首次启动端口） | 38 | 3% |
| `route_setup` 及其余 | 23 | 2% |
| **总计** | **1,246** | |

Host 事件循环在这次打开期间 p99 为 51 ms，max 147 ms，高于隔离 Host 的 23 ms，已超过 P4 的 50 ms 门槛。但只有一个样本，需要更多数据才能下结论。另有两点说明：桌面 `--smoke` 在当前环境中，即使用未改动的 `dist` 构建也会在 90 s 内超时；界面点击路径的前端计时尚未采集。

### 1.4 P1 + P2 进展与实测（2026-11-24）

**已实施的优化项（P1.1–P1.6、P2）。**

- **P1.1**：`task_browsers.open` 与 `task_browsers.open_file` 支持可选 `initial_snapshot`（默认 `true`，保留 Agent `browser_open` 兼容），Owner UI 传入 `false`，跳过 `snapshot` 阶段并保留导航失败 `BROWSER_EFFECT_UNKNOWN` 语义。
- **P1.2**：`Browsers.snapshot` 将逐控件 `locator.evaluate` 改为 `Promise.all([region.innerText(), region.evaluate(...), page.title()])` 一次批量求值；110 按钮用例 `browser-compact.test.ts` 总耗时从 ~10.6 s 降至 ~2.9–3.6 s。
- **P1.3**：新增单接口 `task_browsers.open_file`（后端一次完成 `previewProjectFile`、按 R6 规范身份复用活动页、检查 4 页限额并打开），并通过 `task_browsers.list.capabilities` 向前端通告；旧版 Host 回退为 `Promise.all([files.preview, task_browsers.list])` 并行请求。
- **P1.4**：`ProjectFilePreviews` 改为按 `(project, target)` 引用计数复用同一预览端口，支持 `ensureServer`、`retainHolder`、`transferHolder`，并将请求时鉴权收紧为要求存在活动/打开中的 `project_file` 标签；最后标签关闭或项目/Host 关闭时释放端口；已同步更新 [TASK_BROWSER_PANEL.md](TASK_BROWSER_PANEL.md)。
- **P1.5**：`NativeBrowser` 首次挂载已有对应 `initialState` 时不再立即并发冗余的 `task_browsers.state` RPC。
- **P1.6**：桌面端 `NativeBrowsers::new` 启动时对 `profile_root` 异步清扫不属于活动 surface 的 32 位十六进制 UUID 残留目录，并补充单测。
- **P2**：Rust 侧将 `Surface.id` 改为内部可变并新增原子 `native.claim {standby_id, browser_id}`；Host 侧 `NativeBrowserRuntime.claim`、`Browsers` 全局单备用页预热池（支持原生 WebView2 与流式 Chromium、空闲 5 分钟自动回收、`CROSSNODE_BROWSER_PREWARM=0` 开关、认领前重验全部作用域/开关、不计入 4 页用户限额与列表、命中后约 1 s 后台补页）及 `task_browsers.prewarm` 均已接入；前端在回复出现 `.html`/`.htm` 引用或打开浏览器侧栏时防抖触发预热。`timing.prewarm` 记录 `hit | miss | stale`。

**优化后基准实测**（`node scripts/bench-html-preview.ts --runs 10`，流式无头 Edge，p50/p95 为第 2–10 次，单位 ms）：

| 组别 | 命中率 | Host 总计 p50 | Host 总计 p95 | RPC 往返 p50 | RPC 往返 p95 | 事件循环 p99 中位数 |
|---|---|---|---|---|---|---|
| 改动前（P0 基线） | — | 1,158.0 | 1,291.0 | 1,178.0 | 1,307.0 | 23.0 |
| `cold`（`open_file` + `initial_snapshot=false`，无预热） | 0% (0/10) | 1,106.9 | 1,266.8 | 1,125.1 | 1,278.8 | 23.7 |
| `prewarm`（预热命中） | **100% (10/10)** | **144.0** | **197.7** | **157.9** | **204.7** | 17.9 |
| `streaming_prewarm`（模拟写入负载 + 预热命中） | **100% (10/10)** | **173.8** | **281.1** | **186.0** | **302.9** | 18.5 |

**构建与生效状态**：前端 `dist/workbench`、Host `dist/native/workbench-host.mjs` 已重新构建；因桌面端正在运行，新的 Rust 原生外壳已暂存为 `dist/native/crossnode-desktop.pending.exe`，关闭并重开 Crossnode 桌面应用后生效（真实 WebView2 预热命中实机耗时需重启后采集）。

### 1.2 打开链路（全部串行）

| 步骤 | 位置 | 说明 |
|---|---|---|
| 1 | [前端 `files.preview`](../packages/workbench/src/ui-task-browser.tsx#L1072) | 后端只做一次 `lstat` 就返回 `file_url`，计算开销很小，但要多一次 RPC 往返 |
| 2 | [前端 `task_browsers.list`](../packages/workbench/src/ui-task-browser.tsx#L744) | 为复用匹配和 4 页限额重新读取列表，又一次往返 |
| 3 | [前端 `task_browsers.open`](../packages/workbench/src/ui-task-browser.tsx#L805) | 进入后端 |
| 4 | [按标签页 id 启动 HTTP 服务](../packages/coordinator/src/task-browsers.ts#L502) | `filePreviews.open(..., p.id)` 每页都新开一个 `127.0.0.1` 端口，来源每次都不同（[实现](../packages/coordinator/src/project-file-preview.ts#L45)） |
| 5 | [每页一个代理](../packages/coordinator/src/browsers.ts#L312) | `PublicBrowserProxy.openService`，带随机 Basic 凭据（[实现](../packages/coordinator/src/browser-network.ts#L423)） |
| 6 | **[新建 WebView2](../native/desktop/src/native_browser.rs#L101)（主要耗时）** | 每页使用新的 UUID `data_directory`，再加上含本页代理端口的 `--proxy-server` 参数（[第 116 行](../native/desktop/src/native_browser.rs#L116)）。用户目录和启动参数都不同，所以无法复用已有的浏览器进程，每次都要冷启动一整套进程并初始化 profile |
| 7 | [CDP 接入](../packages/coordinator/src/native-browser-runtime.ts#L675) | `native.create` 往返 → `connectOverCDP` → [代理鉴权初始化](../packages/coordinator/src/native-browser-runtime.ts#L687) |
| 8 | [导航前准备](../packages/coordinator/src/browsers.ts#L505) | 安装新窗口意图探针 |
| 9 | [`goto(domcontentloaded)`](../packages/coordinator/src/browsers.ts#L508) → [`markInitialCommitted`](../packages/coordinator/src/browser-live.ts#L370) | 读取历史和标题 |
| 10 | **[首个快照](../packages/coordinator/src/browsers.ts#L513)** | `innerText`，并[对每个控件单独发一次 `evaluate`](../packages/coordinator/src/browsers.ts#L560)。控件越多往返越多。Owner 点开预览用不到这份快照 |
| 11 | 前端挂载 [`NativeBrowser`](../packages/workbench/src/ui-browser-native.tsx#L310) | 先读一次 `task_browsers.state`，再 `apply_view`（reparent、set_bounds、show），之后画面才可见 |

## 2. 目标

| 场景 | 现状 | 目标 |
|---|---|---|
| 单击 → 侧栏出现占位 | 已有 Frame-1 占位 | ≤ 100 ms，保持不退化 |
| 单击 → 画面可见（预热命中） | 后端约 1.95 s，加上前端时间未测 | P50 ≤ 400 ms，P95 ≤ 800 ms |
| 单击 → 画面可见（冷启动，未命中） | 同上 | P50 ≤ 1.2 s |
| 再次单击同一文件 | 由 R6 负责 | ≤ 150 ms，不新建页面 |
| 打开期间 Host 事件循环延迟 | 未测 | p99 < 50 ms |

以上目标都以 P0 测出的基线为准。基线与估计偏差较大时，先修订本表再继续实施。

## 3. 分阶段方案

### P0 · 分段计时（0.5–1 天，必须最先做）

- **后端分段。** 在 [`task-browsers.open`](../packages/coordinator/src/task-browsers.ts#L491) 和 [`createOwned`](../packages/coordinator/src/browsers.ts#L266) 中按阶段记录 `performance.now()` 差值，阶段包括 `file_server`、`proxy`、`native_create`、`cdp_connect`、`proxy_auth`、`route`、`nav_probe`、`goto`、`commit`、`snapshot`、`db`。结果作为 `timing` 字段随 `open` 返回，同时写一条浏览器事件 `browser.open_timing`。事件只记录阶段名、毫秒数和 `prewarm: hit|miss|stale`，不记录 URL 或路径，沿用现有的脱敏规则。
- **原生分段。** 在 Rust 的 [`create`](../native/desktop/src/native_browser.rs#L80) 中分别计时 `create_dir_all`、`add_child`、`bind_com` 和两次 CDP 调用，随回执返回 `native_timing`。
- **前端分段。** 用 `performance.mark` 记录点击、`files.preview` 返回、`open` 发出、`open` 返回、驱动回调 `attachment.visible === true`（[位置](../packages/workbench/src/ui-browser-native.tsx#L340)）这几个时间点，写入内存环形缓冲（保留最近 20 次），并在开发者面板中显示。
- **Host 事件循环。** 打开期间用 `perf_hooks.monitorEventLoopDelay` 采样，把 p50 和 p99 一并放进 `timing`。
- **基准脚本。** 新增 `scripts/bench-html-preview.ts`：连接 Owner RPC，对一个固定的 fixture HTML 依次执行冷启动 10 次、连续 10 次、Agent 流式输出期间 10 次，输出各阶段的 P50 和 P95。

**出口条件**：得到第 2 节各项的基线表，并能回答 1,953 ms 里 `native_create` 和 `snapshot` 各占多少，以及流式输出期间事件循环延迟是否超过 50 ms。

### P1 · 不改隔离模型的快速项（1–2 天）

预计节省 200–600 ms（以 P0 实测为准）。

1. **Owner 打开时不等首个快照。** 给 `task_browsers.open` 增加可选参数 `initial_snapshot`（默认 `true`，保持 Agent 路径兼容），Owner UI 传入 `false`。`createOwned` 在 `markInitialCommitted` 之后直接把状态写为 `running` 并返回状态，不执行 `snapshot`。Agent 的 `browser_open` 继续返回快照。`BROWSER_EFFECT_UNKNOWN`（导航已发出但快照失败）的语义只适用于有快照的路径，测试要分别覆盖两条路径。
2. **快照改为一次批量求值。** 把 [逐控件 `evaluate`](../packages/coordinator/src/browsers.ts#L560) 改成一次 `region.evaluate`，在页面内一并收集前 `maxElements` 个控件。字段、截断长度和 `elements_truncated` 保持不变。这项让 Agent 的 `browser_open` 和 `browser_snapshot` 都受益。
3. **合并前端的两次前置请求。** 新增 `task_browsers.open_file {path}`（或在 `open` 上增加 `path` 参数），由后端一次完成：`previewProjectFile` → 按 R6 规则用规范文件身份匹配活动页 → 检查 4 页限额 → 打开。前端仍然先显示同一个占位。Host 不支持新接口时，前端回退为 `Promise.all([files.preview, task_browsers.list])` 并行请求。这样能省两次往返，也让 R6 的复用判断以后端为准。
4. **预览 HTTP 服务按 (project, target) 复用。** [`ProjectFilePreviews`](../packages/coordinator/src/project-file-preview.ts#L42) 改为引用计数，最后一个文件页关闭、任务关闭或项目关闭时才释放端口。目前每个页面有一个 `authorize` 闭包，改为每个请求都检查 `settings(host, target).enabled`，并确认该任务仍有活动的 `project_file` 标签。副作用是同一任务内不同文件共享同源存储，需要在 [TASK_BROWSER_PANEL.md](TASK_BROWSER_PANEL.md#L31) 中写明。这一项也是 P2 预绑定来源的前提。
5. **复用 `open` 返回的初始状态。** `open` 已经返回 `tab.state`，`NativeBrowser` 首次挂载时直接用它作为初始状态，挂载和 `apply_view` 不必等第一次 `task_browsers.state` 读取。
6. **profile 清理兜底。** [`cleanup_profile`](../native/desktop/src/native_browser.rs#L332) 只重试 12 × 500 ms。桌面启动时补一次清扫：删除不属于任何活动 surface、且满足同样 32 位十六进制 UUID 叶子名检查的目录。这一项不直接降低延迟，但能减少磁盘残留和杀毒软件扫描的干扰（E3）。

### P2 · 预热原生页（2–3 天）

命中时预计节省 1.0–1.5 s。

**思路。** 冷启动 WebView2 无法避免，就把这部分时间挪到用户点击之前完成。P1.4 之后，同一任务的文件预览来源固定，所以备用页可以提前绑定好全部安全约束，点击时只剩认领和导航两步。

- **备用页内容。** 针对 `(project, target, kind=project_file)` 预先完成：预览服务来源 → `openService(来源)` 代理 → `native.create`（使用同样的 binding、同样的 `navigation_origin`）→ `connectOverCDP` → 代理鉴权 → 路由和导航探针。页面停在 `about:blank`，已经通过 [`park_page`](../native/desktop/src/native_browser.rs#L323) 移到屏外。备用页不写入 `task_browser_tabs`，也不出现在任何列表里。
- **认领。** 打开文件时，如果有匹配且未过期的备用页，则重新执行 `assertTarget`、任务浏览器开关检查和 `beforeNavigate`，全部通过后写入数据库，然后 `goto`。任何一项不一致都丢弃备用页，回到冷启动路径。
- **id 绑定。** 前端为幂等性生成的 `browser_id` 在请求时才知道，而原生 surface 在创建时就按 id 建索引。建议由 Rust 新增 `native.claim {standby_id, browser_id}`：在 `lifecycle` 锁内把 surface 的键和 `Surface.id` 原子改名（`id` 改为可内部修改的字段），之后的事件都使用新 id；Host 的 `NativePage` 同步更新。不建议在前端引入第二个 surface id，因为 `apply_view` 等桥接调用都直接使用 `browser_id`，改动面会扩散。
- **触发时机。** (a) 会话最新回复里出现 `.html`/`.htm` 项目文件链接，或侧栏浏览器面板打开时，前端以防抖方式调用 `task_browsers.prewarm {target}`；(b) 一次认领成功后，延迟约 1 s 在后台补一个新的备用页，避免和刚打开的页面争资源。
- **资源上限。** 全局最多 1 个备用页（约 6–7 个进程），空闲 5 分钟后关闭；备用页计入原生 16 页上限，不计入用户的 4 页限额；Host 关闭和项目关闭时经 `shutdownHooks` 回收；环境变量 `CROSSNODE_BROWSER_PREWARM=0` 可以整体关闭。
- **观测。** `timing.prewarm` 记录命中、未命中和过期三种结果，基准脚本同时输出命中率。

### P3 · 共享 WebView2 环境（设决策门，3–5 天）

只有当 P2 之后未命中率仍然较高，或者多标签内存成为问题时才做。

- **前提一：多路复用代理。** WebView2 同一用户目录下的环境参数必须完全一致，而 `--proxy-server` 是环境级参数。因此需要把“每页一个代理”改为“每个环境一个代理入口”，在入口处按每页独立的 Basic 凭据分发策略。现有代理已经是每页随机凭据（[第 381 行](../packages/coordinator/src/browser-network.ts#L381)），可以在此基础上改造。
- **前提二：标签间存储隔离。** 用 WebView2 多 profile（`ICoreWebView2ControllerOptions.ProfileName`，可选 InPrivate）让多个标签共用一组浏览器进程，同时保持各自的存储，以维持“不同标签不共享登录态”。需要先确认 Tauri `=2.12.5` 和 wry 是否暴露这项能力；如果不暴露，就要绕过 `add_child`，直接用 `webview2-com =0.39.1` 创建 controller，改动明显更大。
- **收益。** 未命中路径预计也能降到约 300 ms；多标签时内存显著下降。

### P4 · Host 响应能力（由证据决定是否实施，可与 P1–P2 并行）

只有在 P0 测出 Agent 流式输出期间事件循环延迟 p99 超过 50 ms，或者打开耗时明显高于空闲时，才实施以下项目：

1. 确认 `session_events` 的写入在每个 tick 内合并为一个事务；
2. 评估在一轮结束后，对可以由 `native.event` 重建的 `stream.event`、`reasoning.delta` 设置保留期；
3. 提供手动压缩工具：先 `VACUUM INTO` 备份，再压缩。不做自动删除；
4. 为按时间范围查询的路径补上索引。

现有的 [性能路线图](CROSSNODE_PERFORMANCE_OPTIMIZATION_ROADMAP_20261123.md) 没有覆盖状态库保留策略，本项需要单独立项。

## 4. 实施顺序与预期

| 阶段 | 工作量 | 依赖 | 预期效果（以 P0 实测修正） |
|---|---|---|---|
| P0 计时 | 0.5–1 天 | — | 得到基线 |
| P1 快速项 | 1–2 天 | P0；P1.3 与 R6 一起做 | −200～600 ms |
| P2 预热 | 2–3 天 | P1.4 | 命中时 −1.0～1.5 s，总计约 0.3–0.5 s |
| P3 共享环境 | 3–5 天 | 决策门 | 未命中路径约 0.3 s，内存下降 |
| P4 Host | 视证据而定 | P0 | 消除高负载时的排队 |

## 5. 验收

| 编号 | 操作 | 通过条件 |
|---|---|---|
| L1 | 冷启动后从聊天回复单击 fixture HTML，重复 10 次（每次关闭后再开） | 每次都有 `browser.open_timing`；P50 和 P95 与第 2 节目标对照记录 |
| L2 | 开启预热，打开会话后等待 2 s，再单击 HTML | `prewarm=hit`；单击到可见 P50 ≤ 400 ms；画面可交互（按钮计数变为 1） |
| L3 | 预热页存在时关闭任务浏览器开关，或切到另一个任务后单击 | 备用页被丢弃（`stale`），走冷启动路径，不跨任务复用 |
| L4 | Owner 打开（`initial_snapshot=false`）与 Agent `browser_open` 各一次 | Owner 路径的 timing 中没有 `snapshot` 段；Agent 路径仍返回快照，且字段与改动前一致 |
| L5 | 含 100 个按钮的页面执行 `browser_snapshot` | 返回结果与改动前逐字段一致；快照耗时下降 |
| L6 | 同一任务内依次打开两个 HTML，然后全部关闭 | 两页共用一个预览端口；最后一页关闭后端口释放；另一任务无法访问该端口 |
| L7 | Agent 流式输出期间单击 HTML | 记录事件循环 p99；如超过 50 ms，触发 P4 |
| L8 | 空闲 5 分钟、退出项目、关闭应用 | 备用页和对应进程全部回收；`native-browsers` 下没有新增残留目录 |
| L9 | 重跑 R6 的全部关闭条件 | 全部通过，`task_browsers.open` 的调用次数断言不变 |

## 6. 测试与回交证据

- **复用现有用例。** [`browser-open-diagnostics`](../tests/browser-open-diagnostics.test.ts)（快照失败语义）、[`browser-compact`](../tests/browser-compact.test.ts)（快照字段）、[`project-file-preview`](../tests/project-file-preview.test.ts)（预览服务复用与授权）、[`native-browser-runtime`](../tests/native-browser-runtime.test.ts)（认领和改名）、[`task-browsers`](../tests/task-browsers.test.ts)（限额和备用页不计入）、[`chat-html-preview-browser`](../tests/chat-html-preview-browser.test.ts)（R6 与单接口回退）、[`browser-close-lifecycle`](../tests/browser-close-lifecycle.test.ts)（回收）。Rust 部分补充 `native.claim` 和启动清扫的单测。
- **构建与生效。** 运行 `npm run check` 和受影响的套件。Rust 改动按 [桌面构建环境](../scripts/build-desktop.ts#L17) 设置 `CROSSNODE_NODE` 后执行。回交时注明实际加载的桌面可执行文件、Host 构建和展示路径（原生或流式）。
- **实测证据。** 附上基准脚本在改动前后的输出（冷启动、连续打开、流式期间三组，含各阶段的 P50 和 P95 以及命中率），以及 L2、L8 的实机记录。

## 7. 风险与回滚

| 风险 | 处理 |
|---|---|
| 备用页常驻，占用约 6–7 个进程的内存 | 全局只保留 1 个，空闲 5 分钟回收，可用 `CROSSNODE_BROWSER_PREWARM=0` 关闭 |
| 认领时的作用域或开关状态与创建时不同 | 认领时重新执行全部检查，不一致就丢弃，绝不放宽 |
| 同一任务内文件页共享同源存储 | 只影响 `project_file`；在文档中写明；P3 用多 profile 恢复隔离 |
| `initial_snapshot=false` 影响依赖首个快照的调用方 | 默认值保持 `true`，只有 Owner UI 显式传入 `false` |
| 单接口打开与旧版 Host 不兼容 | 前端检测接口是否存在，不存在时回退为并行的两次请求 |

每个阶段都可以单独回滚：P1.1 和 P1.3 由参数或接口是否存在决定是否生效；P2 由环境变量控制；P3 只有过了决策门才会合入。
