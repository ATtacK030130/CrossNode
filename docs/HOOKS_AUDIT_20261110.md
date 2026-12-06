# Hooks 93 项逐项核实（2026-11-10）

本轮以 `.scratch/hooks-audit-20261110/baseline.json` 的 93 条原始诊断为基准。每条按原文件、原行号及原告警全文唯一匹配，核对无遗漏、无重复。行号是修改前快照位置。

## 结论

- 3 条对应确认的功能缺陷并已修复。
- 15 条做保持业务行为不变的依赖表达/缓存整理。
- 75 条保留有意的生命周期触发条件，没有为清零而添加禁用规则。
- ESLint 当前 0 错误、77 警告；模型读取的生命周期修复仍保留语义 key 依赖告警，因此剩余警告数不等于未核实项数。

## 已修复的功能缺陷

1. **模型菜单关闭时丢弃已发起读取的结果**：再次打开可能一直等待。已发起的元数据读取允许在关闭菜单后完成；身份变化、卸载与新请求仍使旧结果失效。隔离测试验证只读取一次。
2. **配置改回原值不重新通知测试结果**：保留的成功测试结果恢复有效时，现在通知最新回调；不会重复启动连接测试或模型任务。
3. **同一团队任务从嵌入模式切到独立页面时漏同步项目**：显式纳入模式变化，按项目 ID 导航；无关重渲染不会重复导航。

前两项及团队导航均使用相同隔离浏览器场景对照修改前快照：旧版失败、修复版通过。未操作真实用户会话、云服务器或模型，没有改后端权限、原生会话和断线恢复协议。

## 有意保留的主要边界

- 会话/分支身份变化才重置历史分页与插话状态；新消息数量不是重置条件。
- 发送确认按回执触发，避免旧回执在用户重新输入时再次清空草稿。
- 审批检查按服务器摘要/修订号失效，表单草稿按记录身份变化重置。
- 终端按完整标量作用域和显式打开意图管理，避免新对象导致重连或重复创建。
- 头像转场不订阅自己更新的播放槽位；弹窗捕获原焦点，翻页不重新打开。
- 缓存与网络状态使用稳定 reload、ref 或完整语义 key；不将整个资源对象加入依赖造成重复请求。

## 逐项记录

| # | 修改前位置 | 分类 | 核实依据 | 处理 |
| --- | --- | --- | --- | --- |
| 1 | form-agent-load.tsx:177 | 有意保留 | key serializes execution identity (provider/node/location) plus explicit refresh; profile is initial editor snapshot. Whole profile/display objects would repeat load and clear model verification during editing. | None |
| 2 | form-profile-tests.tsx:203 | 有意保留 | autoRun is initial scan admission preference; node/provider/capability scope recreates controller. Parent render must not restart an explicit cancelled/completed scan. | None |
| 3 | form-profile-tests.tsx:585 | 确认缺陷已修复 | Returning edited configuration to the exact tested configuration did not reproject the retained result, because formChanged was absent. Callback identities must not re-trigger parent state loops. | Split record and activity projections; derive eligible record/active state and read latest callback refs. |
| 4 | form-squad-run.tsx:104 | 等价整理 | profileMap is an ID-to-record Map; no translated strings are computed. Locale subscription on the component still updates labels. | Removed getLocale() from pure Map memo. |
| 5 | form-squad.tsx:86 | 等价整理 | Member identity map uses profile/member IDs and history, not locale. | Removed redundant locale dependency; member drafts unchanged. |
| 6 | lib-browser-dock.ts:173 | 有意保留 | key 编码完整 project_id/kind/id；open/requestWidth/viewer 为实际原生请求输入。target 仅是这些字段的新对象，不应因父组件重新创建对象而重复移动窗口。 | 保留完整标量身份与已存在的队列/序号隔离。 |
| 7 | lib-hooks.ts:283 | 等价整理 | 工厂函数只闭包 query，原行为正确；改为内联 useCallback，使依赖可静态检查，订阅与卸载行为不变。 | 订阅回调改为内联 useCallback |
| 8 | lib-navigation-memory.ts:91 | 有意保留 | 此 effect 仅在新的项目目录返回后确认 tombstone 已消失，使用该次 render 的 route/removed。路由变化不是重新核实删除结果的证据；lifecycle 回调已处理移除后的立即导航。 | 保留目录到达触发边界。 |
| 9 | lib-stream-text.ts:50 | 等价整理 | 原 flush/cancel 仅访问稳定 setter 和 refs，旧闭包不携带过期文本；已有 latest.current。 | 将 ref-only flush/cancel 稳定化并显式列依赖，语义不变。 |
| 10 | lib-stream-text.ts:61 | 等价整理 | visibility handler 读取 latest.current；清理取消当前已排队帧和 deadline，原版没有 stale text bug。 | 稳定化 flush/cancel；监听器不随每个文字片段重新绑定。 |
| 11 | lib-terminal-selection.ts:102 | 有意保留 | 订阅按 projectId/target.kind/target.id 隔离；注册 scope 固定，accept 通过 current ref 读取最新草稿/输入/回调。真实聊天以会话 key 重建。 | 保留标量订阅身份，未添加推测性的跨作用域路径。 |
| 12 | ui-agent-provider-select.tsx:107 | 有意保留 | Outside-click handler calls hide(false), which only uses stable setOpen. The disabled value is only read by hide(true), never this effect. Keep listener scoped to open. | Retained existing source and dependencies; no blanket suppression. |
| 13 | ui-agent-provider-select.tsx:122 | 有意保留 | optionId uses component-stable useId only. Active index, query and layout dimensions are already dependencies. No stale option data is captured. | Retained existing source and dependencies; no blanket suppression. |
| 14 | ui-animation-editor.tsx:131 | 有意保留 | readers is a useRef Map that is never reassigned. Cleanup must abort the live Map contents (readers added after mount); not a DOM ref. No source change. | Retained existing source and dependencies; no blanket suppression. |
| 15 | ui-animation-editor.tsx:303 | 有意保留 | Effect only calls catalogue.reload, whose useResource implementation is useCallback([], tick setter). Existing dependency is exactly that stable method, not changing resource snapshot. | Retained existing source and dependencies; no blanket suppression. |
| 16 | ui-assistant-images.tsx:68 | 有意保留 | Validated URL includes project_id and immutable artifact identity. Request replacement is deliberately URL/retry based, not asset object identity on each projection refresh; real dimensions come from decoded pixels. Hide keeps already-activated decode alive. | Retained existing source and dependencies; no blanket suppression. |
| 17 | ui-assistant-images.tsx:99 | 有意保留 | Decode lifetime belongs to request. Result URL is a guard against re-decoding an already-completed request, not a new trigger. Pending async decode fenced by active flag and cleanup; adding result would run cleanup after its own completion. | Retained existing source and dependencies; no blanket suppression. |
| 18 | ui-avatar.tsx:194 | 有意保留 | state/actionId intentionally trigger a fresh 50/50 working-clip choice on semantic transitions. Removing dependencies would freeze choice for entire mount; this is not an unnecessary computation dependency. | Retained existing source and dependencies; no blanket suppression. |
| 19 | ui-avatar.tsx:233 | 有意保留 | Source-transition effect owns slots/active and timers. It intentionally triggers only on requested source/visibility/animation changes. Adding slots would cancel its own prepared incoming slot; adding active would cancel delayed transition cleanup. | Retained existing source and dependencies; no blanket suppression. |
| 20 | ui-avatar.tsx:249 | 有意保留 | ready reacts to incoming-slot preparation and already-buffered video availability. onCanPlay uses latest render callback. Visibility/animation changes are already handled by source-transition effect. Adding newly-created ready callback would retrigger every render without new readiness. | Retained existing source and dependencies; no blanket suppression. |
| 21 | ui-avatar.tsx:312 | 有意保留 | Same source-transition ownership as Deepseek: slots/active are outputs of this transition and excluded to avoid self-cancellation of queued switch/pause timers. source/visible/animated are all external inputs. | Retained existing source and dependencies; no blanket suppression. |
| 22 | ui-avatar.tsx:327 | 有意保留 | Same buffered readiness check as Deepseek. latestSource ref guards delayed play resolution, transitioning ref prevents repeated entry; event callback receives latest state. | Retained existing source and dependencies; no blanket suppression. |
| 23 | ui-avatar.tsx:439 | 有意保留 | Listener only needs whether imported binding exists, represented by binding?.pack.id. Pack revision/data changes do not change subscription eligibility; interruptRef is updated each render for current lifecycle restrictions. | Retained existing source and dependencies; no blanket suppression. |
| 24 | ui-browser-live.tsx:105 | 有意保留 | frameSession 是递增的异步帧 generation，而非 DOM ref。卸载必须递增当前值以失效所有旧帧；捕获初始值会削弱隔离。 | 保留 current generation 清理。 |
| 25 | ui-changes-card.tsx:36 | 有意保留 | 实际调用 summary.reload 为 useResource 的稳定函数，依赖已含它；loading 使用实时 ref。加入整个 summary 会每次请求重新启停轮询。 | 保留原行为；未添加抑制 |
| 26 | ui-composer-controls.tsx:197 | 有意保留 | tr reads locale outside lexical scope; locale must invalidate translated default-item labels. | None |
| 27 | ui-composer-controls.tsx:261 | 有意保留 | efforts is exactly current.reasoning_efforts or empty; existing dependency tracks the canonical array, locale explicitly invalidates effort labels. | None |
| 28 | ui-conversation-actions.tsx:64 | 有意保留 | effect 由 saved 与 action.error 驱动，clear 稳定且已列入；不依赖 action.busy/run。 | 保留原行为；未添加抑制 |
| 29 | ui-conversation-edit.tsx:76 | 有意保留 | 原请求核对以 saved/error 驱动，clear/reload 均稳定且已依赖；preview.data 变化不能触发重复核对。 | 保留原行为；未添加抑制 |
| 30 | ui-conversation-edit.tsx:179 | 有意保留 | 分支核对只读 saved/error，clear/reload 稳定且已依赖，整个 versions 对象不构成新的核对事件。 | 保留原行为；未添加抑制 |
| 31 | ui-conversation.tsx:110 | 有意保留 | 按档案 id/revision/service 读取最新连接，回调只消费 id；避免每次目录轮询的新对象取消重启读取。提交另行读取档案闭合竞态。 | 保留原行为；未添加抑制 |
| 32 | ui-conversation.tsx:869 | 有意保留 | acknowledgedSubmission 是一次确认回执触发器；只清除该回执对应文字/附件。若将用户草稿或整个 attachments 加入依赖，后续重新输入相同文字会被旧回执再次清掉。 | 保留原行为；未添加抑制 |
| 33 | ui-dashboard.tsx:126 | 有意保留 | contextRequest is an explicit open event. Depending on enabled would re-open immediately after a user closes the dashboard while request number remains positive. | None |
| 34 | ui-dashboard.tsx:186 | 有意保留 | Cleanup must increment the current generation to fence late quota replies, not a captured original generation. This is not a DOM-ref cleanup. | None |
| 35 | ui-dashboard.tsx:447 | 有意保留 | now is Date.now() evaluated each render; updated quota rendering already re-arms timer. Window reset schedule is refreshed on each visible render and retry tick. | None |
| 36 | ui-dashboard.tsx:1093 | 有意保留 | openRequest is explicit one-shot opening; show accesses current refs and stable useId. Adding recreated show would pin/reopen each render. | None |
| 37 | ui-dashboard.tsx:1135 | 有意保留 | close reads refs/setters and stable useId only. Open lifetime owns global close listeners; content refresh must not recreate popover state. | None |
| 38 | ui-elicitation.tsx:61 | 有意保留 | 草稿由身份/pending/values/mode 驱动；终态只清除本问题未决意图。当前未决意图清理同步更新 store，数量发生变化后再次核对；不重发工具答复。 | 保留原行为；未添加抑制 |
| 39 | ui-imported-character.tsx:203 | 有意保留 | Effect reads only media existence, represented by frame.media?.id, not mutable media fields. isStill/problem and playback/visibility controls are separately listed. Milestone completion must not restart on catalogue object refresh. | Retained existing source and dependencies; no blanket suppression. |
| 40 | ui-member-detail.tsx:86 | 等价整理 | Modal open/close is controlled by open and whether a member exists, not every polled member object. Reset key independently scopes history requests and tabs. | Named hasMember boolean replaces !!member and effect reads that same boolean; both diagnostics addressed. |
| 41 | ui-member-detail.tsx:86 | 等价整理 | Modal open/close is controlled by open and whether a member exists, not every polled member object. Reset key independently scopes history requests and tabs. | Named hasMember boolean replaces !!member and effect reads that same boolean; both diagnostics addressed. |
| 42 | ui-menu.tsx:154 | 有意保留 | focusSelection reads current menu DOM via stable ref and no sections snapshot. Opening owns first focus; separate existing per-render recovery handles focused item removal. Adding sections/function would steal focus on updates. | Retained existing source and dependencies; no blanket suppression. |
| 43 | ui-model-options.tsx:148 | 有意保留 | key serializes complete lookup profile, including executable/node; dependency on separate fields is redundant, objects would re-read unnecessarily. | None |
| 44 | ui-model-options.tsx:181 | 确认缺陷已修复 | Menu closing invalidated in-flight completion while requested key remained set; reopen could retain loading forever (especially cache:false). | Collection epoch spans menu visibility, invalidated by key/cache/version/unmount or newer collection. No duplicate collection on close/reopen. Preserve local-first and identity invalidation. |
| 45 | ui-native-controls.tsx:129 | 有意保留 | focusSelection reads current DOM refs and initialFocus ref, not selected-option closure; focus once on menu opening prevents later rerender stealing focus. | None |
| 46 | ui-native-controls.tsx:132 | 有意保留 | show refuses disabled state; effect reacts to permission becoming disabled and closes existing menu. open-only rerender cannot open while disabled through supported handlers. | None |
| 47 | ui-native-subagents.tsx:116 | 有意保留 | scroll 为同一 view 的滚动快照；仅打开/切筛选/搜索时恢复，不应普通 scroll 保存时反复强制设置 scrollTop。NativeSubagentScope 已按 scope key 重建。 | 保留导航触发的滚动恢复。 |
| 48 | ui-session-controls.tsx:73 | 有意保留 | 核对由 saved/error 的变化触发；pending 派生自 saved 与当前会话，控件随会话详情按 id 挂载；reload/clear 稳定，onChanged 使用该次核对渲染的回调。 | 保留原行为；未添加抑制 |
| 49 | ui-squad-feedback.tsx:194 | 等价整理 | Grouping/sorting only uses member IDs and coordination kind; rendering translates separately. | Removed redundant locale dependency. |
| 50 | ui-squad-feedback.tsx:357 | 有意保留 | Feedback drafts reload only when persisted record ID/revision changes. Polling equivalent objects must not overwrite user edits; rows are contribution-keyed. | Retained ID/revision reset boundary. |
| 51 | ui-step-image-viewer.tsx:38 | 有意保留 | Modal lifetime deliberately captures original invoking element for focus return. Parent maintains same viewer while paging images, inside the same gallery component. Adding returnFocus would close/reopen modal and restore body overflow during same viewer session. | Retained existing source and dependencies; no blanket suppression. |
| 52 | ui-step-images.tsx:94 | 有意保留 | dismiss uses stable setters and current timer/anchor/focus refs only; event subscription identity is gallery useId. No stale selected item captured. | Retained existing source and dependencies; no blanket suppression. |
| 53 | ui-step-images.tsx:95 | 有意保留 | dismiss uses refs/stable setters only. Effect triggers on hover index and selected image availability, exactly the values it reads for the invalid selection check. | Retained existing source and dependencies; no blanket suppression. |
| 54 | ui-step-images.tsx:132 | 有意保留 | Outside/focus/Escape handler uses refs and dismiss stable semantics. It is scoped to selected preview; no captured project/image identity used in dismissal. | Retained existing source and dependencies; no blanket suppression. |
| 55 | ui-steps.tsx:236 | 有意保留 | getLocale() 是刻意加入的翻译缓存失效值，组件已有 useLocale 订阅；buildSteps 内部读取全局翻译，删除此依赖会保留旧语言。 | 保留原行为；未添加抑制 |
| 56 | ui-task-browser.tsx:126 | 有意保留 | 快捷键注册依赖 open/viewer/preferenceKey，selectTool/collapsePanel 只用这些身份、稳定 setter 和 current refs。scope 父级按会话 key 重建。 | 保留事件注册边界，避免每个轮询响应重新绑快捷键。 |
| 57 | ui-task-browser.tsx:201 | 有意保留 | preferenceKey 完全由 projectId/target.kind/target.id 派生；target 的这两个字段即 API 完整目标；其余动态开关通过 refs 读取。 | 保留精确作用域依赖与 in-flight/abort 防护。 |
| 58 | ui-task-browser.tsx:224 | 有意保留 | mergeRevealed 只合并当前 ref 与按 preferenceKey 获取的存储；viewer 为单独入口/挂载模式，在实际调用路径中不原地切换。 | 保留持久化触发项，不引入对象变化导致的写循环。 |
| 59 | ui-team-approvals.tsx:35 | 有意保留 | Only a new server summary may invalidate previously inspected request_hash. Adding revealed would clear a newly inspected request against the still-old summary. Revalidation and decision keep current request hash and existing authority checks. | Retained summary.data trigger and existing explanation. |
| 60 | ui-team-approvals.tsx:112 | 等价整理 | diffLines compares file text; locale does not change diff evidence or readiness. | Removed redundant locale dependency; hash/truncation/readiness gates retained. |
| 61 | ui-team-chat.tsx:150 | 等价整理 | While history belongs to the old feed, literal [] changed identity every render and retriggered receipt/scroll effects. No user-visible corruption established; this is avoidable effect work. | Memoized empty current-feed projection by history and feedKey; both warnings addressed. |
| 62 | ui-team-chat.tsx:150 | 等价整理 | While history belongs to the old feed, literal [] changed identity every render and retriggered receipt/scroll effects. No user-visible corruption established; this is avoidable effect work. | Memoized empty current-feed projection by history and feedKey; both warnings addressed. |
| 63 | ui-team-strip.tsx:133 | 有意保留 | membershipKey encodes ordered member IDs. Announcements describe only newly observed messages; renaming a member or recreating nameFor must not replay historical announcements/flights. Current render values are read when fresh message dependencies change. | Retained event/membership boundary and cursor dedup. |
| 64 | ui-team-strip.tsx:261 | 有意保留 | FlightPoint geometry is fully keyed by x/y/radius values plus height/returning. Depending on fresh point objects would restart identical paths; locale dependency is harmless redundant recalculation, not a functional bug. | Retained numeric geometry dependencies; no speculative animation rewrite. |
| 65 | ui-team-strip.tsx:261 | 有意保留 | FlightPoint geometry is fully keyed by x/y/radius values plus height/returning. Depending on fresh point objects would restart identical paths; locale dependency is harmless redundant recalculation, not a functional bug. | Retained numeric geometry dependencies; no speculative animation rewrite. |
| 66 | ui-terminal.tsx:110 | 有意保留 | xterm emulator 按 terminal.id 构造一次；node_id 是终端不可变身份，运行状态变化从 current ref 与渲染分支消费。增加 terminal 对象会每次输出/状态响应都销毁重建终端。 | 保留 emulator 生命周期。 |
| 67 | ui-terminal.tsx:197 | 有意保留 | base 的完整 project_id/target.kind/target.id 已列依赖；终端 id/retry 控制 attachment。whole base 每 render 新建会反复断开 WebSocket 并丢输入。 | 保留 socket 生命周期及不重放未确认输入。 |
| 68 | ui-terminal.tsx:240 | 有意保留 | list 请求只用 base 三个标量；这些已列全。 | 保留按完整 scope 稳定的 reload。 |
| 69 | ui-terminal.tsx:242 | 有意保留 | 这是用户重新激活工具面板时重新读取的动作；目标身份改变由外层会话 key 重建，reload/targets.reload 方法在该 scope 稳定。将 targets 数据对象加入会形成刷新回路。 | 保留 active 边沿触发。 |
| 70 | ui-terminal.tsx:243 | 有意保留 | save 只依赖 preference key；key/node/selected 已精确覆盖写入的全部变化。 | 保留相同参数才写偏好的行为。 |
| 71 | ui-terminal.tsx:272 | 有意保留 | sessions 派生自 terminals/node，已覆盖；create 的 available 来自 targets.data/node，已覆盖。autoStarted 与 working/pending refs 防重复；scope 改变外层重建。 | 保留 explicit-open-only ensure 和原幂等请求键；没有加 whole functions 触发重复创建。 |
| 72 | ui-user-questions.tsx:151 | 有意保留 | 回答草稿按问题身份与步骤保存，终态同步清除该问题未决意图；数量驱动重新核对，不能把它变成自动重放回答。 | 保留原行为；未添加抑制 |
| 73 | view-approvals.tsx:296 | 等价整理 | Approval diff is pure file text; labels render with locale subscription independently. | Removed redundant locale dependency; evidence and approval checks unchanged. |
| 74 | view-board.tsx:594 | 等价整理 | Flavor filtering uses configured state list and state only; displayed lines are user-provided strings. | Removed redundant locale dependency; state suppression remains. |
| 75 | view-inspector.tsx:132 | 等价整理 | Operation ID extraction contains no translation. | Removed redundant locale dependency; operation query scope unchanged. |
| 76 | view-inspector.tsx:708 | 有意保留 | toTimeline creates translated descriptions via current locale. Component subscribes with useLocale; getLocale() deliberately invalidates computed labels. | Retained locale-triggered timeline projection. |
| 77 | view-sessions.tsx:590 | 有意保留 | entries/currentId/windowActive 变化触发标记已读，inFlight 按 id 防重复；then 的 reload 为当次列表快照，分页 epoch 已阻挡旧项目结果，周期/事件补读持续。 | 保留原行为；未添加抑制 |
| 78 | view-sessions.tsx:732 | 有意保留 | 仅列表打开时管理焦点与 Escape；closeList 只设置稳定状态/ref，选择会话路径同时关闭列表。不能每次渲染重复抢焦点。 | 保留原行为；未添加抑制 |
| 79 | view-sessions.tsx:1232 | 有意保留 | messageScope 是分支/纪元重置边界；turns.length 只采样重置时值，后续独立 effect 处理新轮次。添加它会每条新消息清空分页与插话状态。clear 方法稳定。 | 保留原行为；未添加抑制 |
| 80 | view-sessions.tsx:1310 | 有意保留 | quick 错误核对由 savedIntents/error 触发；clear 稳定、refresh 使用当次状态。加入每次新建的 refresh 会制造重复读取。 | 保留原行为；未添加抑制 |
| 81 | view-sessions.tsx:1320 | 有意保留 | 版本操作核对以意图变化/错误变化触发，稳定 clear 与当次 refresh 无需作为新核对事件。 | 保留原行为；未添加抑制 |
| 82 | view-sessions.tsx:1390 | 有意保留 | 插话记录、savedIntents、messageScope 与 error 已覆盖数据触发；uncertain 派生自 savedIntents，reload/clear 稳定。observedDeliveries 去重，pending scope 校验防旧分支串入。 | 保留原行为；未添加抑制 |
| 83 | view-sessions.tsx:1444 | 有意保留 | 可见性/焦点监听仅使用 messages.reload 和 conversation.reload，均稳定且已依赖。整个 resource 更新不应重绑监听。 | 保留原行为；未添加抑制 |
| 84 | view-sessions.tsx:1507 | 有意保留 | 收到消息记录是发送确认事实；action.clear 稳定。不能将 UI busy/error 变成送达确认，pending 只有记录匹配时清理。 | 保留原行为；未添加抑制 |
| 85 | view-sessions.tsx:1523 | 有意保留 | 以新会话/消息快照确认运行停止；保留该服务端观察边界，不能因刚收到 uncertain 错误就使用旧 idle 快照自动清除待核对状态。 | 保留原行为；未添加抑制 |
| 86 | view-shell.tsx:304 | 等价整理 | useResource.reload 是 useCallback([]) 的稳定方法，原监听器不捕获过期数据。 | 单独提取两个 reload 方法再显式列依赖，避免资源对象每次变化重新注册事件。 |
| 87 | view-shell.tsx:630 | 有意保留 | project.name 只用于首次请求描述，实际打开请求身份仅 project.id；rename 不能自动重试打开或改变 pending operation。open/attempt/reloadProjects 已控制生命周期。 | 保留项目打开按 ID 和明确重试触发。 |
| 88 | view-squad-experience.tsx:617 | 有意保留 | key is JSON of memberId/kind/domain/projectId; changing project already changes key and scoped resource. Adding polled objects or setters would reset preference drafts. | Retained exact semantic slot key and matching resource. |
| 89 | view-squad-experience.tsx:641 | 有意保留 | unknown/uncertain transitions trigger reconciliation once. useAction.clear and useResource.reload are stable callbacks; whole objects change each render. | Retained transition trigger and original-intent reconciliation, no replay. |
| 90 | view-squad-experience.tsx:873 | 有意保留 | Same reconciliation transition; stable action.clear and existing.reload, sawUnknown is consumed once. | Retained transition trigger and verifySaved reread. |
| 91 | view-squad-run.tsx:68 | 确认缺陷已修复 | Same run switching embedded=true to false failed to sync project because embedded was absent. Baseline browser reproduction routes stayed []; fixed version routes once and unrelated rerender does not repeat. | Added embedded and explicit project/go scalar dependencies; no job execution or authority changes. |
| 92 | view-system.tsx:320 | 有意保留 | 备份核对用 busy/error/intents，clear 与 list.reload 稳定且已依赖；避免整个 list 的请求状态触发循环。 | 保留原行为；未添加抑制 |
| 93 | view-system.tsx:379 | 有意保留 | 恢复核对用 busy/error/intents，clear 稳定且已依赖；不触发任何自动恢复或重新提交。 | 保留原行为；未添加抑制 |

原告警全文与每项验证对应关系见 `.scratch/hooks-audit-20261110/all-items.json`；修改前文件保存在 `before/`。

## 回归验证结果

| 组别 | 结果 | 日志 |
| --- | --- | --- |
| 会话、草稿、插话、问题与断线恢复 | 24 通过 | root-regression.log |
| 图片、头像与菜单 | 29 通过 | media-tests.log |
| 终端、浏览器、导航、流式输出 | 25 通过 | transport-tests.log |
| 团队、审批及交互 | 27 通过 | team-regression.log |
| 模型/配置问题专项复现 | 1 通过 | focused-final.log |
| 模型、发现、仪表盘相关回归 | 13 通过，1 失败 | forms-regression.log |

各组含复用的相关测试，上表是分组执行结果，不宣称全是去重后的不同用例。

**已知验证例外**：`workbench-dashboard-retention-browser.test.ts` 在等待第二次额度读数显示 60% 时超时。当前源码单独重跑与注入本轮修改前全部 workbench 源码的基线均在同一步失败（`forms-final.log`、`dashboard-before.log`）；该问题在本轮前已存在。没有把它忽略、提高超时或将总回归标为全通过，也没有在 Hooks 排查里顺带修改额度逻辑。是否为测试夹具问题或实际额度保持问题仍需独立排查。

`npm run check` 通过；ESLint 0 错误、77 个已审查警告；`npm run build:workbench` 通过。新版产物写入 `dist/workbench`，没有刷新生产窗口或重启用户会话；重新打开窗口后加载。本轮没有更改 ESLint 规则或新增告警屏蔽。

仪表盘测试另做过选择器诊断：将“首个额度窗口”改为检查全部窗口后，推进到后续同类断言仍失败（`dashboard-final.log`）。这提示测试依赖窗口顺序，尚不足以证明全部额度保持行为正常。诊断改动已全部撤回，原测试与生产仪表盘均保持原样。

## 后续验证例外已解决

额度保持测试已定位为首个窗口选择器错误：日80%排在周60%之前。修正测试后连续3次通过，相关40项回归通过；见 [额度测试与构建产物修复](FRONTEND_BUILD_AND_DASHBOARD_FIX_20261110.md)。上文失败记录保留为当时证据。
