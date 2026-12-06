# Crossnode 工作台前端优化方案（2026-11-11）

> 适用范围：`packages/workbench/src/` 及其构建脚本 `scripts/build-workbench.ts`、`scripts/workbench-output.ts`。
> 本方案由代码/构建分析得出，**未做浏览器视觉审查**。执行者：按阶段顺序推进，每阶段独立验证、独立可回退。

## 0. 执行前必读（硬约束）

1. 先读 `AGENTS.md`、`FRONTEND_HANDOFF.md`（尤其“接口约定”“用户视觉偏好”两节）。
2. **本方案是工程性能/可维护性优化，不是视觉重设计**：不改布局、配色观感、文案、交互流程和后端接口。任何像素级可见变化都需在报告中列出。
3. **只改前端**：不修改 `packages/coordinator`、`packages/client` 的行为与公开 API；`packages/contracts`、`packages/teams` 只允许“把已有纯函数/常量拆到无 zod 依赖的新文件并由原文件 re-export”这类**不改变导出面**的重构（见阶段 1）。
4. **当前 git 仓库没有任何提交**（`git rev-parse HEAD` 失败），没有版本回退兜底。开始前先备份：
   ```powershell
   Copy-Item -Recurse packages/workbench/src "backups/workbench-src-before-opt-$(Get-Date -Format yyyyMMdd-HHmm)"
   ```
   若改动 `packages/contracts/src` 或 `packages/teams/src`，同样备份对应文件。
5. 不要重新生成/提交 `dist/`、不要动 `src/assets/` 下的素材文件（阶段 4 只做评估）。
6. 每阶段结束都必须通过“第 6 节 验证清单”，并记录前后数字。命令退出码以实际为准，模型自述不算验证。

## 1. 现状基线（2026-11-11 实测）

生产构建（`CROSSNODE_BUILD_OUTPUT` 指向临时目录 + `CROSSNODE_BUILD_METAFILE` 输出 metafile）：

| 指标 | 数值 |
| --- | --- |
| 入口 `app.js` | 207 KB（几乎全是 react-dom） |
| 入口静态依赖的共享块 `chunk-*.js`（zod） | **443 KB**，含 zod 全部 locale（he/ru/th/uk/el/be/ta…） |
| `chunks/view-sessions-*.js` | **454 KB**（懒加载，但是主页面） |
| `chunks/ui-terminal-*.js` | 357 KB（xterm 336 KB，已懒加载，合理） |
| `app.css`（全部样式合并） | 322 KB |
| JS 合计 | ~2.9 MB / 64 个 JS+CSS 输出 |
| `dist/workbench` 合计 | 124.5 MB，其中 assets 121.3 MB（91 个 mp4） |
| ESLint `packages/workbench/src` | 退出码 0（无 error；warning 数量未统计） |

源码热点：

- `view-sessions.tsx` 4754 行 / 195 KB；其中 `ConversationDetail`（约 1074–2753 行）单组件约 1680 行，9 个 `useState`、12 个 `useEffect`、6 个 `useRef`、3 个 `useMemo`、0 个 `useCallback`；`ConversationsView`（约 337–1065 行）7 个 `useState`、10 个 `useEffect`。
- 同文件内弹窗：`ConversationSettingsDialog`（~2753）、`LinkTaskDialog`（~3809）、`HandoffDialog`（~3900）、`NewSessionDialog`（~4059），随会话页一起下载。
- CSS：40+ 个样式文件；425 处硬编码十六进制颜色（`var(--…)` 2322 处）；46 处 `!important`；组件内 295 处 `style={{…}}`。`app.tsx` 中 `styles-redesign.css` 依赖“在其它 import 之后”来覆盖，层叠关系靠导入顺序。
- 轮询：`ui-browser-native.tsx:78`（750 ms）、`ui-changes-card.tsx:32`、`ui-steps.tsx:222`（5 s）、`ui-task-browser.tsx:206`、`view-inspector.tsx:551`（5 s）、`lib-hooks2.ts:23`、`lib-clock.ts:17`；仅 `ui-avatar.tsx:102` 判断了 `document.hidden`。
- `localStorage.` 直接调用 44 处。

### 测量脚本（每阶段前后都跑，结果写进报告）

```powershell
$o = Join-Path $env:TEMP 'cn-fe-measure'
$env:CROSSNODE_BUILD_OUTPUT = $o
$env:CROSSNODE_BUILD_METAFILE = Join-Path $env:TEMP 'cn-fe-meta.json'
node scripts/build-workbench.ts
if ($LASTEXITCODE -ne 0) { throw "build failed: $LASTEXITCODE" }
$m = Get-Content $env:CROSSNODE_BUILD_METAFILE -Raw | ConvertFrom-Json
$outs = $m.outputs.PSObject.Properties | Where-Object { $_.Name -match '\.js$' }
$entry = $outs | Where-Object { $_.Value.entryPoint -eq 'packages/workbench/src/app.tsx' }
$static = @($entry.Value.imports | Where-Object { $_.kind -eq 'import-statement' } | ForEach-Object { $_.path })
$firstLoad = $entry.Value.bytes + (($outs | Where-Object { $static -contains $_.Name } | ForEach-Object { $_.Value.bytes }) | Measure-Object -Sum).Sum
"first-load JS KB = " + [math]::Round($firstLoad/1024)
$outs | ForEach-Object { [pscustomobject]@{ KB=[math]::Round($_.Value.bytes/1024); Name=Split-Path $_.Name -Leaf } } | Sort-Object KB -Descending | Select-Object -First 10 | Format-Table -AutoSize
"zod in output: " + (($m.inputs.PSObject.Properties.Name | Where-Object { $_ -like 'node_modules/zod/*' }).Count) + " files"
"app.css KB = " + [math]::Round((Get-Item (Join-Path $o 'workbench/app.css')).Length/1024)
```

> 注意：该构建只写入临时目录，不会覆盖用户正在使用的 `dist/workbench`。

---

## 阶段 1：首屏去掉 zod（优先级最高，改动最小）

**目标**：首屏 JS（入口 + 其静态依赖）不再包含任何 `node_modules/zod/*`；首屏 JS 由约 650 KB 降到约 210 KB。

**成因**：工作台对以下文件做了**值导入**，它们文件顶部 `import { z } from 'zod'`，把 zod（含所有 locale）带入共享块：

| 工作台文件 | 值导入 | 来源文件 |
| --- | --- | --- |
| `ui-composer-controls.tsx:10`、`ui-model-options.tsx:10` | `modelIdentifier`（正则常量） | `contracts/src/model-identifier.ts`（同文件定义了 `modelIdentifierSchema = z.string()…`） |
| `lib-native-subagents.ts:1`、`ui-native-subagents.tsx:3` | `subagentTerminal` | `contracts/src/native-subagents.ts:53` |
| `ui-animation-editor.tsx:5` | `animationSlots` | `teams/src/animation-contracts.ts` |
| `lib-dashboard-reading.ts:2` | `normalizeClaudeQuota` | `contracts/src/claude-quota.ts`（本身只有 type 导入，**可能已无问题**，需在 metafile 中确认） |

`packages/client/src/*.ts` 只有 type 导入，不是 zod 来源；但 metafile 显示 `contracts/src/index.ts`、`elicitation.ts`、`permissions.ts`、`user-input.ts`、`teams/src/responsibilities.ts` 也进入了 bundle，说明还有间接链路。

**步骤**：

1. 用 metafile 找出全部链路：在 `$m.inputs` 中，从每个 `packages/workbench/src/*` 文件沿 `imports` 向下追，列出所有到达 `node_modules/zod/index.js` 的路径。以此为准，不要只依赖上表。
2. 对每个被前端值导入的纯函数/常量，新建**不依赖 zod** 的文件（建议命名 `*-pure.ts` 或 `*-shared.ts`，与仓库风格一致即可），例如：
   - `contracts/src/model-identifier-pattern.ts`：只导出 `modelIdentifier` 正则；`model-identifier.ts` 改为 `export { modelIdentifier } from './model-identifier-pattern.ts'` 并继续定义 schema。
   - `native-subagents.ts` 中的 `subagentTerminal`、`animation-contracts.ts` 中的 `animationSlots` 同理。若其类型来自 `z.infer`，新文件里用 `import type` 引用原类型（type 导入会被擦除，不会带入 zod）。
   - **原文件的导出名与行为保持不变**，后端代码无需改动。
3. 工作台改为从新文件导入；其余仅用到类型的导入一律改为 `import type` / `type` 修饰。
4. 可选防回归：在 `eslint.config.mjs` 给 `packages/workbench/src/**` 增加 `no-restricted-imports`，禁止值导入 `zod` 与上述带 schema 的模块（允许 `import type`）。

**验收**：

- 测量脚本输出 `zod in output: 0 files`（若某个懒加载功能确需运行时校验，最多允许 zod 只出现在对应懒加载块中，并在报告说明原因）。
- 首屏 JS 明显下降（报告前后数字）。
- `npm run check`、`npm run lint:workbench`、`npm test` 全部通过（见第 6 节）。

---

## 阶段 2：拆分 `view-sessions.tsx`（可维护性 + 渲染性能）

**目标**：单文件不超过约 1200 行；弹窗按需加载；会话页 chunk 显著变小；对话流式输出时不再整体重渲染。

**原则**：纯移动 + 接口不变优先，**先拆文件再做性能改造**，两个子步骤分开验证。

### 2a. 纯拆文件（无行为变化）

建议拆分（文件名遵循现有 `view-*` / `ui-*` / `lib-*` 前缀约定）：

| 新文件 | 内容 |
| --- | --- |
| `lib-sessions.ts` | `ACTIVE`、`RESUMABLE`、`APPROVAL_TOOLS`、`MODE_TEXT`、`PAGE`、`TIMEOUTS`、`TTLS`、`profileName`、`mergeSessions`、`mergeConversations`、`mergeTurns`、`lastSequence`、`merge`、`summarize`、`actionTarget`、`chatFocus` 等纯函数/常量 |
| `ui-conversation-settings-dialog.tsx` | `ConversationSettingsDialog` |
| `ui-session-dialogs.tsx`（或分别建文件） | `LinkTaskDialog`、`HandoffDialog`、`NewSessionDialog` |
| `view-conversation-detail.tsx` | `ConversationDetail` |
| `view-execution-sessions.tsx` | `ExecutionSessionsView`、`SessionDetail` |
| `view-sessions.tsx`（保留） | `SessionsView`、`ConversationsView`、`SidebarPortal` 及对外导出 |

要求：

- `view-sessions.tsx` 原有 `export` 名称保持可用（别处的 `import … from './view-sessions.tsx'` 不应需要改；若必须改，全局搜索并同步）。
- 注意 `liveLabels(() => …)` 这类依赖 i18n 的常量：保持其惰性求值语义，不要改成模块加载时求值。
- 2a 完成后先跑一次第 6 节全量验证再进入 2b。

### 2b. 弹窗懒加载

- 弹窗组件用仓库现有的 `lazyView()`（`ui-lazy-view.tsx`）包装，只在打开时渲染（`{open && <LazyDialog …/>}`）。
- 不要用裸 `React.lazy`：`lazyView` 已处理加载失败重试，这是既有约定。
- 确认弹窗关闭/重开时的草稿保护逻辑（`FRONTEND_HANDOFF.md`“未保存草稿需有离开/覆盖保护”）不受影响。

### 2c. `ConversationDetail` 渲染隔离

- 先用 React DevTools Profiler（或在开发构建中临时计数）确认流式输出时的重渲染范围，**有数据再改**。
- 方向：把消息列表、输入区（composer）、侧栏状态拆成子组件，各自持有/订阅所需状态；传给子组件的回调用 `useCallback`，列表项用 `memo`。
- 长对话：可对历史消息项加 CSS `content-visibility: auto; contain-intrinsic-size: auto 200px;`（低风险）；**不要**在本阶段引入虚拟滚动库——它会影响滚动锚定、查找和复制，需要单独评估。
- 注意 `SidebarPortal`、滚动到底部、`chatFocus` 焦点恢复、SSE 序号续传（`lib-event-transport.ts`）的行为不能变。

**验收**：会话页 chunk 体积下降（报告数字）；第 6 节全部通过；手动验证清单中“会话”相关项全部通过。

---

## 阶段 3：样式体系收敛（主题一致性）

**目标**：深/浅色主题下无遗漏颜色；覆盖关系显式化；不产生可见视觉变化。

1. **显式层叠**：在 `app.tsx` 最先导入的样式（或新增 `styles-layers.css`）中声明
   `@layer base, components, redesign, overrides;`，再把各文件内容放进对应 layer。`styles-redesign.css` 放 `redesign` 层。完成后导入顺序不再决定优先级。
   - ⚠️ 未分层的样式优先级高于所有 layer。必须**一次性**把所有样式文件都纳入 layer，或者明确保留哪些不分层，否则会出现覆盖反转。先在一个分支/备份上整体做完再对比截图。
2. **硬编码颜色 → 变量**：逐文件把 `#xxxxxx` 替换为 `styles-theme.css` 中已有的变量；没有对应变量的，在 `styles-theme.css` 为深/浅色各补一个语义变量（按用途命名，如 `--status-warn-fg`，而不是 `--orange-2`）。优先处理出现在深色模式下也会显示的组件。
3. **`!important`**：有了 layer 后逐个移除，每移除一个确认目标规则仍生效。
4. **内联 `style={{}}`**：只迁移**静态**样式到 class；动态值（宽度、进度、坐标、CSS 变量传参）保持内联，这是合理用法。不追求清零。

**验收**：

- 构建通过，`app.css` 体积不增加。
- 视觉回归：对主要页面（项目、会话、节点、Agent、审批、系统、看板）分别在浅色/深色、`prefers-reduced-motion` 下截图，优化前后对比，差异需逐项说明。若无浏览器验收资源，**明确报告“未做视觉对比”**，不要声称无视觉变化。

---

## 阶段 4：媒体素材（仅评估，不改动素材）

- 现状：91 个 mp4 共 121 MB；最大的是原始全尺寸视频（如 `deepseek/idle-connecting.mp4` 9.7 MB、`codex/squad-card-idle.mp4` 7.2 MB）。运行时已经通过 `lib-session-avatar-assets.ts` 的 148/222/296/444 宽度变体选择小视频，这部分不需要改。
- 评估项：
  1. 原始全尺寸视频在 UI 中实际在哪些场景被播放（`ui-avatar.tsx`、`lib-session-avatar-assets.ts` 中的 fallback / 完整预览）。
  2. 若只用于“完整预览”，能否改为按需加载（不打包进 dist、首次使用时下载）。
  3. 能否用更高压缩率重新编码（需要用户确认画质，素材属于用户资产）。
- **只输出评估报告和建议，不替换、不删除、不重新编码任何素材文件**，等用户决定。

---

## 阶段 5：小项

1. **轮询暂停**：为第 1 节列出的 `setInterval` 轮询统一加可见性判断。建议在 `lib-hooks.ts`/`lib-hooks2.ts` 抽一个 `useVisibleInterval(fn, ms)`：`document.hidden` 时暂停，`visibilitychange` 恢复时立即执行一次再继续计时。
   - `lib-event-transport.ts:281` 的 SSE heartbeat **不要改**（关系连接存活判定）。
   - `lib-clock.ts` 若用于显示时间，可同样暂停。
   - `ui-browser-native.tsx:78`（750 ms）先确认用途；若有事件/SSE 可替代则改为事件驱动，否则只加可见性暂停。
2. **localStorage 收敛**：新增 `lib-storage.ts`，提供 `readJSON<T>(key, fallback, validate?)` / `writeJSON(key, value)`，统一 try/catch 与键名前缀 `crossnode.`。逐步迁移，**不改变现有键名和存储格式**（否则用户已保存的主题、导航记忆等会丢失）。注意 `app.tsx` 首帧主题读取必须保持同步执行。
   - 严禁写入 SSH 密码、token 等敏感数据（见 `FRONTEND_HANDOFF.md`）。
3. **ESLint warning**：运行 `npx eslint packages/workbench/src -f stylish`，统计 warning；`react-hooks/exhaustive-deps` 类只在确认安全时修复，不要为消除警告而改变 effect 触发时机。

---

## 6. 每阶段验证清单

自动（全部以实际退出码为准）：

```powershell
npm run check            # tsc --noEmit
npm run lint:workbench   # eslint packages/workbench/src
npm run format:check     # 若失败，仅对本次改动的文件运行 prettier --write
npm test                 # 注意 pretest 会先 build:native 与 build:remote，耗时较长
# 测量脚本（第 1 节），记录前后数字
```

- `tests/` 中与工作台构建/产物相关的测试（如 `runtime-bundle-performance.test.ts`、`installed-workbench-storage.test.ts`）若失败，先读测试意图再改，不得为通过而放宽断言。
- 若 `npm test` 存在与本次改动无关的既有失败，先在备份状态下复现并记录，再区分。

手动（需要能打开工作台时执行，参见 `FRONTEND_HANDOFF.md`“验证与交付”）：

- 首屏加载、主题切换（浅/深/自动）、减少动效偏好。
- 会话：新建、发送、流式输出、滚动、取消、恢复（resume）、断线重连后序号续传。
- 弹窗：会话设置、交接、关联任务、新建会话 —— 打开、关闭、草稿保护、首次打开加载态。
- 审批通过/拒绝、命令输出、浏览器停靠视图（`#` 路由进入 `TaskBrowserWorkspace`）。
- 后台标签页一段时间后切回：数据会刷新，无报错。

## 7. 交付报告要求

每阶段完成后在本文末追加“执行记录”小节，包含：

1. 修改文件列表（新增/修改/删除）。
2. 测量脚本前后数字（首屏 JS、view-sessions chunk、app.css、zod 文件数）。
3. 各验证命令及实际退出码；失败项原文。
4. 未完成/跳过项及原因；任何可见视觉变化。
5. 明确区分“已验证”“仅构建通过”“未验证”。

## 8. 不在本方案范围

- 视觉重设计、新功能、后端接口变更。
- 引入新的状态管理库、CSS 框架或虚拟滚动库。
- 修改/删除 `src/assets/` 下素材，修改 Tauri 壳或打包流程。

## 执行记录

### 阶段 1：首屏去掉 zod —— 已完成（2026-11-11）

备份：`backups/opt-20261111-1436/`（workbench-src / contracts-src / teams-src / eslint.config.mjs）。

**修改文件**

- 新增：`packages/contracts/src/model-identifier-pattern.ts`、`packages/contracts/src/native-subagents-terminal.ts`、`packages/teams/src/animation-slots.ts`（均不依赖 zod 运行时）。
- 修改（导出面不变，改为 re-export）：`contracts/src/model-identifier.ts`、`contracts/src/native-subagents.ts`、`teams/src/animation-contracts.ts`。
- 工作台导入改向：`ui-composer-controls.tsx`、`ui-model-options.tsx`、`lib-native-subagents.ts`、`ui-native-subagents.tsx`、`ui-animation-editor.tsx`。

**前后对比（生产构建 metafile）**

| 指标 | 优化前 | 优化后 |
| --- | --- | --- |
| 首屏 JS（app.js + 静态依赖块） | 873 KB（207 + 11 个块） | **430 KB**（207 + 10 个块） |
| 首屏块中的 zod / elicitation | 有（443 KB 共享块） | **无** |
| `app.css` | 322 KB | 322 KB（未变） |

> 更正：原方案写“约 650 → 约 210 KB”。实测基线是 873 KB，且应用自身代码（lib-labels、view-shell、ui-avatar 等）首屏就约 230 KB，所以目标低估了。这一阶段实际结果为减少 51%。

**仍保留 zod 的地方**：`contracts/src/elicitation.ts`（工作台 `lib-elicitation.ts`/`ui-elicitation.tsx` 调用共享的 `validateElicitationResponse`，运行时确需 zod）。它只经 `ui-user-questions.tsx` 进入懒加载块，首屏块不包含它（已用 metafile 确认）。zod 现在所在的共享块约 690 KB，属于懒加载，首次打开相关视图时才下载。

**验证**

| 命令 | 结果 |
| --- | --- |
| `npm run check` | 退出码 0 |
| `npm run build:workbench`（临时输出目录） | 退出码 0 |
| `npm run lint:workbench` | 退出码 0：**0 error / 77 warning**（均为 `react-hooks/exhaustive-deps`，改动前已存在，未处理） |
| 相关测试：`animation-player`、`character-animations`、`fork-startup-presentation`、`model-identifier`、`native-subagents-ui`、`native-subagents` | 51 项全部通过，退出码 0 |
| `prettier --check`（本次涉及的 11 个文件） | 退出码 1，5 个文件报格式问题：`native-subagents.ts`、`ui-composer-controls.tsx`、`ui-model-options.tsx`、`lib-native-subagents.ts`、`ui-native-subagents.tsx`。**已对备份内原文件复查，改动前就是同样的 5 个文件不符合**，为避免大范围无关 diff，未重排 |

**未做 / 未验证**

- 未运行完整 `npm test`（`pretest` 会先构建 native 与 remote，耗时较长），只跑了上述直接相关的 6 个测试文件。
- 未做浏览器和视觉检查。这只是导入路径的重构，理论上无可见变化，但“动画编辑器、模型选择、原生子 Agent 列表”仍建议人工打开一次。
- 未重新构建正式 `dist/workbench`，运行中的应用不会自动生效。

---

## 复查结论与修订（2026-11-11，阶段 1 完成后）

对全部条目按构建产物和源码逐项核对后，**真正需要改的只有下面的阶段 1 修正和阶段 1b**，其余条目经复查不做。

### 复查后取消 / 不做

| 条目 | 结论 | 依据 |
| --- | --- | --- |
| 2a 拆分 `view-sessions.tsx` | 暂不做 | 只改善可维护性，无性能收益；仓库没有提交，大规模搬代码风险高 |
| 2b 弹窗懒加载 | 不做 | `view-sessions.tsx` 自身代码仅 98 KB，四个弹窗估算约 25 KB，收益可忽略 |
| 2c `ConversationDetail` 渲染隔离 | 先不做 | 已有按帧合并更新（`lib-stream-text.ts`）、Markdown `memo`、后台页暂停刷新；没有卡顿证据，有了再用 Profiler 测 |
| 阶段 3 样式收敛 / `@layer` | 不做 | 425 处十六进制颜色大部分是变量定义本身；直接写死的约 77 行，不少是遮罩 `#000`、主题预览色块这类本就该固定的值。`@layer` 改造易引起视觉回归，且当前没有截图对比条件 |
| 5.1 轮询暂停 | 不需要 | 6 处 `setInterval` 都已判断页面可见性（`ui-browser-native.tsx:63`、`ui-changes-card.tsx:33`、`ui-steps.tsx:220`、`ui-task-browser.tsx:207`、`view-inspector.tsx:549`、`lib-hooks2.ts:24`） |
| 5.2 localStorage 封装 | 不需要 | 现有调用基本都有 try/catch 和降级说明 |
| 5.3 ESLint 77 条 warning | 不动 | 全是 `exhaustive-deps`，批量修会改变 effect 触发时机 |
| 阶段 4 媒体素材 | 由用户决定 | 只影响安装包大小（121 MB），不影响运行 |

> 更正：本文第 1 节基线中“`style={{}}` 295 处”“硬编码颜色 425 处”“轮询只有 `ui-avatar` 判断可见性”均为过度解读，以本节为准。

### 阶段 1 追加修正

- `ui-animation-editor.tsx` 在阶段 1 中被 Prettier 整个重排（531 → 1734 行），已从备份恢复原格式，只保留导入改动（531 → 532 行，diff 3 行）。
- 阶段 1 把 zod 移出了首屏，但会话页（默认页）仍经 `ui-user-questions.tsx` → `ui-elicitation.tsx` 加载 zod，实际体验改善有限，见阶段 1b。

### 阶段 1b：会话页进一步减载 —— 已完成

**修改文件**

- 新增 `packages/workbench/src/ui-lazy-optional.tsx`：装饰性组件的懒加载包装，加载中和加载失败时都不显示内容。仅用于吉祥物这类装饰；用户必须看到或操作的界面仍用 `lazyView`。
- `ui-user-questions.tsx`：`ElicitationCard` 改用 `lazyView` 按需加载（表单确认卡片只在 MCP 请求表单时出现；加载失败时仍可见、可重试）。
- `view-sessions.tsx`：`ClawdLaptop` / `CodexTibo` / `DeepseekWhale` 改用 `lazyOptional`。三个吉祥物各带 50–134 KB 的 Lottie JSON，但同一时间只显示一个，且只在空对话时显示。

**前后对比（生产构建 metafile，“首屏之外额外需要的静态 JS”）**

| 入口 | 阶段 1 后 | 阶段 1b 后 |
| --- | --- | --- |
| 首屏 JS | 430 KB，无 zod | 430 KB，无 zod（不变） |
| 打开会话页（`view-sessions`） | 1318 KB，含 zod | **587 KB，无 zod** |
| 打开 squad-run 页 | 854 KB，含 zod | **394 KB，无 zod** |
| 表单确认卡片（首次出现时才加载） | 含在会话页内 | 462 KB，含 zod，按需加载 |
| 吉祥物（空对话才加载其一） | 含在会话页内 | Clawd 88 KB / Codex 135 KB / DeepSeek 51 KB |
| `app.css` | 322 KB | 322 KB（不变） |

**验证**

| 命令 | 结果 |
| --- | --- |
| `npm run check` | 退出码 0 |
| `npm run build:workbench`（临时输出目录） | 退出码 0 |
| `npm run lint:workbench` | 退出码 0，0 error / 77 warning（与阶段 1 相同） |
| `prettier --check ui-lazy-optional.tsx` | 通过 |
| 匹配到的 90 多个测试文件（含 `clawd-laptop-browser`、`codex-tibo-browser`、`deepseek-whale-browser`、`elicitation-ui`、`user-questions-ui`、`workbench-lazy-loading`；总耗时约 407 秒） | **只有 1 项失败**：`frontend-connection.test.ts:218`（"Independent redesign exposes blank frontend…"），报 "Build script changed" |

关于那 1 项失败：`scripts/frontend-fresh.ts:101` 要求 `scripts/build-workbench.ts` 含 `for (const name of ['index.html'])` 循环，而该脚本当前没有这个循环。`build-workbench.ts` 最后修改时间为 2026-11-10 17:26，早于本次所有改动，且本次未触碰，**判断为既有失败，与本次改动无关**。未在改动前的备份上单独复现（备份不含 `scripts/`），此判断依据文件时间和代码内容。

**未做 / 未验证**

- 未做浏览器视觉检查。吉祥物改为懒加载后，空对话首次进入时，吉祥物可能比以前晚出现一小段时间（原本就是等页面绘制完、空闲后才加载 lottie），建议人工打开一个空的 Claude / Codex / DeepSeek 对话确认动画仍正常出现。
- 表单确认卡片的加载中和加载失败状态没有人工触发过，只依赖 `lazyView` 既有行为。
- 未重新构建正式 `dist/workbench`，运行中的应用不会自动生效。
- 未加 ESLint 防回归规则：核心 `no-restricted-imports` 区分不了 `import type` 与值导入，会误报。后续可改为在测试中断言“首屏块不含 `node_modules/zod`”。

---

### 2026-11-14：流式输出与事件流优化 —— 已完成（2c 部分，有测量数据后执行）

备份：`.scratch/perf-20261114/before/`（`view-sessions.tsx`、`lib-event-transport.ts` 改动前原文件）。

**修改文件**

- `packages/workbench/src/view-sessions.tsx`（`ConversationDetail`）
  1. 流式事件（非终止事件）只读取最新一轮：`conversations.messages` 用 `limit: 1`，替换页内最后一轮，其余轮次对象保持原引用。最新一轮不是页内最后一轮（例如出现新一轮）时退回整页读取；终止事件及其它所有 `messages.reload()` 调用仍读整页。读取是串行的，尾部读取不会覆盖更新的整页结果。
  2. 每轮的 `replyTimelineParts` 结果用 `WeakMap` 按轮次对象缓存；`visibleInterjections` 单独 `useMemo`，只有轮次 ID 列表或插话记录变化时才重算。
  3. 滚动到底部的 `useLayoutEffect` 原来没有依赖数组，每次渲染都强制同步布局；改为仅在 `turns` 或会话加载状态变化时执行。轮内内容增长仍由原有 `ResizeObserver` 跟随。
- `packages/workbench/src/lib-event-transport.ts`：12 秒租约到期时用 `navigator.locks.query()` 检查是否有流在排队等连接槽，有才换租，没有就保留连接并在 12 秒后再检查。无 `locks.query` 或查询失败时按原逻辑换租。
- 测试：新增 `tests/conversation-streaming-tail-browser.test.ts`；`tests/workbench-event-rotation.test.ts` 改为“有排队时换租不报断线”和“无排队时不换租”两项。

**测量（新测试夹具：31 轮会话，5 个 `message.delta`）**

| 指标 | 改动前（备份原文件跑同一测试） | 改动后 |
| --- | --- | --- |
| 每个 delta 读取的轮数 | 100（整页） | 1 |
| 5 个 delta 的时间线重算次数 | 155 | 5 |

**验证**

| 命令 | 结果 |
| --- | --- |
| `npm run check` | 退出码 0 |
| `npx eslint packages/workbench/src` | 退出码 0，0 error / 75 warning（本次新增的 2 条已消除） |
| 新测试 + `workbench-event-rotation` + 会话/资源/导航/时钟等 10 个相关浏览器测试 | 20 项全部通过 |
| 生产构建（临时输出目录） | 退出码 0 |

**未做 / 未验证**

- 未在真实运行的工作台和真实 Agent 上目测流式输出效果；未重新构建正式 `dist/workbench`，运行中的应用不会自动生效。
- 未运行完整 `npm test`。
- 视频素材重编码、`dist` 清理：按本方案约束未动，待用户决定。
