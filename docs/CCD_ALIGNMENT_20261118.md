# 对标 CCD 的会话体验改动（2026-11-18）

本文记录本轮参照 CCD（Claude Code 桌面端）对会话界面所做的改动，按完成顺序排列。

> 生效方式：纯前端改动执行 `npm run build:workbench` 后刷新即可；涉及后端（回退）的改动需要 `npm run build:desktop` 并重启 Crossnode；新增协议方法后需 `npm run contracts` 重新生成契约。

---

## 1. 回到底部按钮的运行中动效

**问题**：回复运行时，回到底部按钮只是一个静态向下箭头。

**改动**
- 按钮增加 `data-running` 状态。运行中显示三个依次跳动的小圆点，并带陶土色（#d97757）呼吸光晕；悬停时圆点换成向下箭头。
- 运行中不再显示“新内容”字样；空闲时保持原样。
- 支持 `prefers-reduced-motion`，关闭动画时只保留静态样式。

**文件**：`packages/workbench/src/view-sessions.tsx`、`styles-redesign.css`

## 2. 编辑并重发（与 CCD 一致）

**问题**：重发只是把文字放回输入框，上方对话不变，附件也不会原样恢复。

**改动**
- 进入编辑时，对话只显示被编辑消息之前的内容（`visibleTurns`），即回到这条消息发送前的状态；取消编辑后恢复完整对话。
- 原消息的文件和图片以附件卡片形式原样放回输入框（`seedAttachmentDraft`、`conversationEditSeedAttachments`），图片能按文件名推断类型并显示预览。
- 编辑横幅去掉了重复的文件列表，附件统一由输入框管理；发送时附件 ID 去重。
- 进入或退出编辑时自动滚到底部，并隐藏回到底部按钮。

**文件**：`view-sessions.tsx`、`ui-chat-attachments.tsx`、`ui-conversation-edit.tsx`

## 3. 回退到此消息（Rewind）

**改动（后端）**
- 新增协议方法：
  - `conversations.rewind_preview`（只读）：返回能否回退、将被移除的轮次、会话 ID、文件改动汇总（含 +/− 行数），以及可恢复的操作 ID。
  - `conversations.rewind`（写入，需要 `expected_revision`）：在被选消息之前创建一个确定性分支，并隔断原生上下文。重复提交是幂等的；原版本仍可在“版本”中找回。
- `ConversationChanges.restorableOperations` 列出可恢复的 Crossnode 写入操作（从新到旧）。
- Antigravity（原地编辑策略）不支持回退，会给出明确原因。
- 新增 3 个测试：回退后截断、幂等、下次发送从分支继续、原版本可选；回退到第一条得到空版本；Antigravity 不可回退。`tests/conversation-resend.test.ts` 共 34 项全部通过。

**改动（前端）**
- 用户消息悬停时出现“回退到此处”按钮（`rewind` 图标）。
- 确认对话框“回退到此消息？”包含：
  - 消息引用；
  - 恢复范围：代码和对话、仅对话、仅代码；
  - 改动文件数和 +/− 行数；
  - 提示：Shell 命令造成的改动不会撤销，已有提交会保留；原生工具（Claude Edit/Write）的改动无法通过这里恢复。
- 执行顺序：先逐个恢复代码（失败即停止），再回退对话；回退后把原消息（文字和附件）放回空的主输入框。
- 修复 `INVALID_REQUEST`：原因是桌面端运行的是旧的 host 包，已用 `npm run build:desktop` 重新构建。
- 修复对话框弹出时尺寸跳动：数据到达或 260ms 后才打开；加载期间用同高骨架屏占位；内容包在 `SmoothHeight` 中；加入入场动画和背景淡入。

**文件**：`packages/coordinator/src/conversation-contracts.ts`、`backend.ts`、`conversations.ts`、`conversation-changes.ts`、`packages/client/src/types.ts`、`packages/contracts/generated/*`、`packages/workbench/src/ui-conversation-rewind.tsx`（新增）、`styles-conversation-rewind.css`（新增）、`view-sessions.tsx`、`ui-conversation.tsx`、`ui-icons.tsx`、`styles-conversation-edit.css`、`tests/conversation-resend.test.ts`

## 4. 运行中任务的动画（仅 Claude 会话）

**改动**
- 子 Agent 列表中正在运行的行，左侧显示 CCD 风格的 2×3 点阵动画：6 个圆点依次闪烁，周期 0.9s，陶土色。
- 只在 provider 为 `claude` 且状态为运行中时启用；列表行和详情头部都生效。
- 支持 `prefers-reduced-motion`。
- 已知限制：窗口宽度 ≤960px 时子 Agent 栏本身是隐藏的（原有行为）。

**文件**：`ui-native-subagents.tsx`、`styles-native-subagents.css`

## 5. 操作组标题：运行中显示当前操作

> 会话已改为第 8 节的运行行（所有 Agent）；本节只适用于仍使用 `StepGroup` 的地方，如 Swarm 成员抽屉。

**问题**：回复运行时，操作组标题显示的就是汇总，如“运行 1 条命令，1 个其他操作，1项失败”。CCD 运行中只显示当前正在执行的操作，汇总等完成后才出现。

**改动**
- 运行中的操作组标题只显示当前操作：正在运行的那一步，没有则显示最近一步。
  - 格式为“动词 + 目标”，例如“运行命令 `npm test`”“读取 `src/app.tsx`”；命令带 description 时显示 description。
  - 命令、路径、搜索词使用等宽字体，单行显示，过长时以省略号截断；悬停可看完整内容。
  - 保留转圈图标；切换步骤时文字交叉淡入。
  - 运行中隐藏失败数、未完成数和 +/− 行数。
- 以下任一情况下，操作组视为完成并切回汇总：整轮回复结束，或该组之后已经出现回复文字（`ui-turn-timeline.tsx` 中的 `groupDone`）。

**文件**：`ui-steps.tsx`（`currentStep`、`CurrentStepLabel`）、`ui-turn-timeline.tsx`、`styles-conversation-motion.css`

## 6. 回复里的链接和文件路径

**CCD 的做法（解包 6.6395 版 `ion-dist.asar` 核对）**
- 行内代码先做路径识别：至少含一个 `/`、以 `.扩展名` 结尾，可带 `:行号`、`:起-止`；Windows 下也识别盘符路径。识别成功就渲染成“文件芯片”（类型图标 + 文件名，悬停显示完整路径），点击在右侧 Files 面板打开并定位到对应行。
- Markdown 链接的地址如果是相对路径、`file:///` 或带 `#L10-L20`，按同一规则处理。
- 网页链接点击后交给系统默认浏览器（设置里也可以改为内置浏览器）；右键菜单有“在默认浏览器打开”“复制链接”。

**改动**
- 桌面壳：新增 `native/desktop/src/external_links.rs`，主窗口、工具窗口和 macOS 窗口都通过 `on_new_window` 拦截“新开窗口”的请求。http、https、mailto 交给系统默认浏览器（Windows 用 `ShellExecuteW`，macOS 用 `/usr/bin/open`）；同源弹窗（附件、blob 预览）保持原行为；URL 里带账号密码的不外发。
- 链接：对话里的链接改用强调色，悬停加深下划线；右键菜单提供“在默认浏览器中打开”“复制链接”（`ReplyLink`）。
- 文件芯片：`lib-file-refs.ts` 按 CCD 的规则识别路径；`ui-markdown.tsx` 把识别出的行内代码和文件链接渲染成 `FileChip`，右键可“打开文件”“复制路径”。不在会话工具栏范围内（没有打开文件的入口）时，仍然显示为普通代码。
- 文件面板：右侧工具栏在打开文件后多出 “Files” 页签（`ui-file-viewer.tsx`）：
  - 代码文件：语法高亮、行号、跳到并高亮指定行；超过 256 KB 不做高亮。
  - Markdown：默认渲染显示，可切换为源码；文档里 `./`、`../` 开头的链接按该文件所在目录解析，其他路径按项目根目录解析。
  - 图片：直接显示。
  - HTML、PDF、音视频：自动在浏览器页签中打开（复用现有项目文件预览服务，补上了 PDF 的 MIME 类型）。
  - 二进制文件或超过 2 MB 的文件：给出说明，不预览。
- 后端：新增只读接口 `files.preview`（`packages/coordinator/src/file-preview-read.ts`）。接受相对路径、项目内的绝对路径和 `file://` URL；项目以外的路径、敏感文件和链接文件一律拒绝（沿用 `Files` 的策略）。文件统一从执行节点读取，已加入非阻塞读取列表。

**文件**：`native/desktop/src/external_links.rs`（新增）、`main.rs`、`browser_dock.rs`、`macos_main.rs`、`Cargo.toml`；`packages/coordinator/src/file-preview-read.ts`（新增）、`contracts.ts`、`backend.ts`、`frontend-preview.ts`、`project-file-preview.ts`；`packages/client/src/types.ts`；`packages/workbench/src/lib-file-refs.ts`、`ui-file-refs.tsx`、`ui-file-viewer.tsx`、`styles-file-viewer.css`（均为新增）、`ui-markdown.tsx`、`ui-task-browser.tsx`、`ui-icons.tsx`、`styles-redesign.css`；`tests/reply-file-refs.test.ts`（新增）

### 6.1 补齐剩余的 CCD 行为

- 链接：
  - 右键菜单增加“在侧边浏览器中打开”，以及勾选项“链接默认在侧边浏览器中打开”（对应 CCD 的 “Open links in built-in browser”，记在本机）。
  - 默认点击用系统默认浏览器；Ctrl/⌘+点击使用另一种方式，和 CCD 一致；悬停提示会说明。
  - 没有会话工具栏的地方（如队员详情以外的独立页面）只保留默认浏览器和复制链接。
- 文件芯片右键菜单（顺序同 CCD）：打开文件、在 VS Code/Cursor 中打开（跳到行）、用默认应用打开、在资源管理器中显示（macOS 为“在访达中显示”）、复制路径、添加到输入框（CCD 的 Attach as context，把路径以行内代码追加到当前会话输入框并聚焦）。Ctrl/⌘+点击芯片用默认应用打开，被拒绝时退回到文件面板。
- 文件面板：
  - Files 始终是工具栏的第三个页签，对话标题栏也多了 Files 按钮；没有打开文件时显示 CCD 的空状态“打开的文件会显示在这里”。
  - 支持同时打开多个文件（最多 8 个），以标签形式切换和关闭；重复打开同一文件会重新读取并跳到新的行。
  - 顶栏增加“在 VS Code 中打开”“用默认应用打开”“在资源管理器中显示”三个按钮。
- 后端：新增 `files.external_capabilities`（平台、是否可用、检测到的编辑器）和 `files.open_external`（`default` / `reveal` / `editor`），实现在 `packages/coordinator/src/file-open-external.ts`。
  - 只处理项目内的普通文件，路径规则与 `files.preview` 相同。
  - “用默认应用打开”拒绝会被当成程序运行的类型（exe、bat、ps1、js、py、sh、lnk、url、msi、reg、hta 等）和没有扩展名的文件，这类文件请用编辑器或在文件夹中显示。
  - 全程不经过 shell：Windows 用 `explorer.exe`（`/select,` 定位），macOS 用 `open` / `open -R`，Linux 用 `xdg-open`。编辑器在 Windows 上直接启动 `Code.exe` / `Cursor.exe`（不走 `.cmd`），参数为 `--goto 文件:行`。
  - 这些动作发生在运行 Crossnode 的这台电脑上。

**文件**：`packages/coordinator/src/file-open-external.ts`（新增）、`contracts.ts`、`backend.ts`、`frontend-preview.ts`；`packages/client/src/types.ts`；`packages/workbench/src/ui-file-refs.tsx`、`ui-file-viewer.tsx`、`ui-task-browser.tsx`、`ui-context-menu.tsx`（勾选菜单项）、`ui-icons.tsx`、`styles-file-viewer.css`；`tests/reply-file-refs.test.ts`

### 6.2 视觉对齐：芯片、图片、链接

- 强调色：链接和文件芯片改用 CCD 的蓝色（浅色 `hsl(213.6 72.3% 33.9%)`，深色 `hsl(212.6 77% 71%)`），变量 `--reply-accent*` 定义在 `styles-file-viewer.css` 顶部。
- 链接：平时不带下划线，悬停或键盘聚焦时显示。
- 文件芯片：采用 CCD 的“链接式芯片”样式：彩色类型图标加蓝色文件名，没有底色；悬停或右键菜单打开时只显示下划线，不加底色。芯片是普通行内元素，行高沿用正文。不用 `inline-flex`，因为行内 flex 盒子以第一个子元素（图标底边）作为基线，会把芯片整体抬高。标签只显示文件名（`<bdi>`），完整路径另放一段只给读屏器读的文字。
- 类型图标：`ui-file-icons.tsx`，全部自绘，没有使用 CCD 的图标资源；类型判断是 `lib-file-refs.ts` 的 `fileKind`。Files 标签页和 Files 面板标题栏也使用这套图标。没有专属颜色的类型（txt、无扩展名等）显示为灰色，不再跟随芯片的蓝色；ts 蓝、js 金、py 青、md 紫、css 品红、rs/html 红、json 琥珀、yaml 灰蓝、sql 橙、图片绿。芯片里的文件名也用同一种颜色：浅色模式混入 30% 黑色、深色模式混入 35% 白色，保证文字可读（`--file-text-mix`）；悬停时只显示下划线。没有专属颜色的文件名仍用链接蓝。
- Files 面板标题栏：文件名过长时用省略号截断，所在目录先收缩；面板宽度不足 480px 时改为两行，文件名在上，预览/源码切换和按钮在下。文件标签名也会用省略号截断。
- 回复里的图片（`ui-reply-image.tsx`）：
  - `data:` 图片和项目内图片都直接显示。项目内图片通过 `files.preview` 读取，同一路径只读一次。
  - 缩略图最宽 `min(100%, 480px)`，放大镜光标；加载中显示占位块；点击打开大图（复用 `StepImageViewer`，单张时隐藏翻页）。
  - 悬停显示下载按钮。右键菜单：查看大图、打开文件、复制图片（PNG）、复制路径、添加到输入框。
  - 读取失败时退回成文件芯片。
  - 网络图片仍显示为卡片：工作台 CSP 是 `img-src 'self' data: blob:`，放开它会让远程服务器知道回复被打开过。
- Files 面板里的图片可点击放大；Markdown 预览中的相对路径图片按文档所在目录解析。
- 不带目录的文件名：行内代码里只有文件名、没有目录（如 `ui-file-refs.tsx`、`main.rs:40`）时也会识别。条件是扩展名属于已知文件类型（`bareFileRefFromCode`），并且新增的只读接口 `files.locate` 能在项目里找到同名文件。找到后才显示芯片，同名有多个时取目录层级最浅的那个；找不到时保持普通代码（所以 `Node.js` 不会变成芯片）。没加反引号、直接写在正文或列表里的文件名（如“- 封面-16x9.jpg”）按同样的条件识别（`splitProseFileNames`），找不到时保持普通文字；链接文字里不识别。`files.locate` 在后端保留 30 秒的文件名索引，最多 5 万个文件，跳过以 `.` 开头的目录和 node_modules、dist、build、target、out、coverage、vendor 等生成目录，匹配结果同样经过 `Files` 的敏感路径策略。

**文件**：`packages/coordinator/src/file-preview-read.ts`（`locateProjectFile`）、`contracts.ts`、`backend.ts`、`frontend-preview.ts`、`packages/client/src/types.ts`；`packages/workbench/src/ui-file-icons.tsx`、`ui-reply-image.tsx`（均为新增）、`lib-file-refs.ts`、`ui-file-refs.tsx`、`ui-file-viewer.tsx`、`ui-markdown.tsx`、`ui-task-browser.tsx`、`ui-step-image-viewer.tsx`、`ui-icons.tsx`、`styles-file-viewer.css`、`styles-chat.css`、`styles-redesign.css`；`tests/reply-file-refs.test.ts`

### 6.3 项目文件预览中的跳转不再锁住整个项目

- 原来只有公网页面的跳转在结果未知时可以豁免；在 Crossnode 自己的项目文件预览（用 `browser_open` 打开 `file:///`）里跳转，结果未知时会挡住整个项目的写入和命令，必须人工核对。
- 现在这类跳转只锁住发生跳转的那个标签。豁免条件由 `TaskBrowsers.isProjectFilePreviewScope` 判断：标签属于本项目、处于 service 模式、绑定了 `local_file_url`、源站与浏览器记录一致，并且没有关联注册服务、命令监听或 Owner 预览。
- 用 localhost 打开的开发服务器页面不在豁免范围内，因为请求它们可能改动本地状态。
- 结果未知的操作记录不会被改写，在该标签上继续跳转或点击仍需核对。

**文件**：`packages/p0-host/src/store.ts`、`packages/coordinator/src/task-browsers.ts`、`backend.ts`；`tests/browser-navigation-fence-scope.test.ts`

### 6.4 修复：Claude 回复在会话里显示两份

- 现象：同一段回复先以较小字号显示一遍（被当成“进度”消息），接着又作为最终答复显示一遍。
- 原因：新版 Claude CLI 对同一条消息的每个内容块单独发送快照：先发只含思考块的快照，再流式输出文字，最后发只含文字的快照，两次快照的消息 ID 相同。对应投影（`assistant-output.ts` 的 `projectClaude`）在第一次快照后把文字流放进了一条新的匿名消息；第二次快照到达时，又按消息 ID 优先写进了第一次快照对应的那条（只有思考、没有可见文字），于是同一段文字出现在两条消息里。在实际数据库中核对过：两条消息文字完全相同（709 字）。
- 修复：快照属于正在进行的流时，写入这条流；那条只含不可见内容的旧条目被合并后移除，它的记录 UUID 转到流上，撤回仍然有效。同一条消息里有两个文字块时，两段各保留一份（修复前第一段会被第二段覆盖）。Claude 等非 Codex 的显示缓存版本从 7 升到 9，已有会话在下次读取时会从原始事件重建，历史里的重复也会消失。

**文件**：`packages/coordinator/src/assistant-output.ts`、`assistant-output-store.ts`；`tests/assistant-output.test.ts`（新增 2 项）及 4 个断言缓存版本的测试

## 7. 会话消息排版（2026-12-22）

- **一条左边线、一种字号**：过程说明和最终回答同为 15px / 1.65，去掉过程说明前的圆点和操作行的缩进；思考和操作行为 14px，只用较浅的墨色区分。各段间距统一由 `.turn-timeline` 的间隙决定，正文首尾不再自带外边距。
- **标题**：一、二级为正文加 2px，三至六级与正文同字号，只靠字重区分。
- **用户气泡**：最宽 85%，圆角 12px，底色按墨色 7% 与纸色混合。时间、复制、编辑、回退在气泡下方一行（24px），悬停或聚焦时出现（2026-12-23 从气泡左侧移回下方，所有 Agent 一致）。
- **回复操作**：历史轮次的操作放进与下一条消息之间的空隙（该轮自己的下内边距），不占高度；有变更卡时位于卡片下方。最后一轮保持常显。
- **运行圆点**：放在正文左侧的页边，出现和消失都不推动文字（会话中已由第 8 节的运行行取代）。
- **字体**：回复正文默认改为无衬线，已明确保存过衬线体的用户不受影响。默认值由 Host 返回，更新 Host 并重启后生效。
- **顺带修复**：会话标题少 6px 被提前截断；150% 缩放时顶部和底部边缘漏出一行文字；表格横线右侧短 12px；只有 1 个文件时变更卡底部的重复统计。
- **未改**：头像条、右键菜单、轮次导航、输入框。

**文件**：`styles-redesign.css`、`styles-conversation-motion.css`、`styles-conversation-edit.css`、`styles-step-detail.css`、`styles-chat.css`、`styles-theme.css` 等；`ui-conversation.tsx`、`ui-turn-timeline.tsx`、`ui-changes-card.tsx`、`lib-typography.ts`；`packages/coordinator/src/preferences.ts`

## 8. 运行行（2026-12-23，所有 Agent）

**问题**：运行中的操作标题和底部状态行是两行，图标与文字不对齐，说的又是同一件事。

**改动**
- **一行**：每轮只有一行运行状态，固定在最下面：图标 + 正在执行的操作 + 用时 · token。图标和文字取自同一个步骤，优先取正在运行的那一步。空间不够时只截断操作文字。
- **收尾**：正文开始输出时，运行行留在最下面不动，汇总和正文插在它上面（见 8.1 节）。
- **汇总**：先写改动的文件名，再写命令和搜索次数，并显示增删行数。改过的文件不再重复列为“读取”。
- **展开列表**：细线分隔的卡片，不带图标和竖线。
- **图标**：各 Agent 沿用自己的图标，没有专属图标的显示圆点；形态随当前操作变化，每种至少停留 0.6 秒。等待审批时文字不闪光；系统开启“减少动态效果”时图标静止。
- **Claude 专属**：思考、读取、搜索网页、编辑、写文档、运行命令、等待审批各有一种形态的图标动画，只用于 Claude。图形为自行绘制，没有使用 Anthropic 的素材。
- **Antigravity 专属**：沿用原来的像素水晶，思考、回复、读取、搜索网页、编辑、写文档、运行命令、等待审批各有一种形态。水晶的像素不重画，各形态由它的碎片移动或分开得到；新增部件用同一套色阶、像素大小和棱面。
- **ZCode 专属**（2026-12-24）：沿用 ZCode 自己加载动画里“点阵球聚成点阵 Z”的形象，始终是同样的 40 颗点，按操作排成不同形状：思考是自转的球，读取是带折角的文件，搜索网页是放大镜，编辑和写文档是代码行，运行命令是沿 Z 斜笔飞驰的光点，回复是飘动的布，等待审批是静止的 Z。换状态时点直接流向新位置（约 0.4 秒）。颜色取 ZCode 默认主题的天蓝。
- **文字**：状态词（动词、思考和等待文字）用各 Agent 的品牌色（`--live-tone`；Codex 和没有专属配色的 Agent 为灰色），操作对象用正文色，“用时 · token”为灰色；思考时仍用各自的动词。Claude 和 Antigravity 动词后的三个点依次跳动，其他 Agent 为静止的“…”。
- **未改**：Swarm 成员抽屉、执行记录里的操作列表。

**文件**：共用部分 `lib-live-row.ts`、`ui-live-row.tsx`、`ui-turn-work.tsx`、`styles-live-row.css`、`ui-thinking.tsx`；Claude 图标 `lib-claude-mark.ts`、`ui-claude-mark.tsx`；Antigravity 图标 `lib-antigravity-crystal.ts`、`ui-antigravity-crystal.tsx`；ZCode 图标 `lib-zcode-dots.ts`、`ui-zcode-dots.tsx`（三者共用 `lib-motion.ts`）；其他 Agent 图标 `ui-provider-spinner.tsx` 及其样式（只保留图标）；修改 `ui-turn-timeline.tsx`、`ui-steps.tsx`（仅导出）、`lib-steps.ts`、`lib-step-presentation.ts`、`ui-conversation.tsx`、`ui-assistant-output.tsx`、`styles-conversation-edit.css`；测试 `tests/live-row.test.ts`、`tests/turn-timeline-claude-flow-browser.test.ts`、`tests/pi-live-ui-browser.test.ts`

### 8.1 衔接过渡（2026-12-24）

**问题**：命令结束、Agent 说一句话再继续时，运行行被拆掉重建，上方内容同一帧跳约 70px，看起来像刷新了一下。发送消息时也是直接出现。

**改动**
- **运行行全程是同一个元素**：从发送后的 Connecting 到回合结束，图标、位置和不透明度都不重置，只换文字。
- **插入新行**：滚动仍一步到位；原有内容从原位置平滑移到新位置（240ms，`cubic-bezier(0.165, 0.84, 0.44, 1)`，不回弹），新行只淡入。前一次没走完又来新行时，从当前位置接着走。
- **发送消息**：气泡从输入框（或上方的排队托盘）升到对话里，带轻微回弹（450ms，`cubic-bezier(0.34, 1.3, 0.64, 1)`，从 0.92 倍放大，最多升 140px）。服务端确认后沿用同一个气泡，不再入场第二次。
- **不做动画的情况**：加载历史、翻到更早的消息、页面在后台、系统开启“减少动态效果”；正在往上看的人位置不动。
- **回合高度**：最后一个回合也记住自己的高度（`contain-intrinsic-size`），否则下一回合出现时它会先按 240px 计算，滚动位置被压掉。

曲线取自 Claude Code 桌面版：行间滑动沿用其曲线，时长由 200ms 调为 240ms；发送气泡沿用其时长、曲线和缩放，升起的距离是本项目加的。

**文件**：新增 `lib-transcript-motion.ts`；修改 `sessions/ConversationDetail.tsx`、`ui-turn-timeline.tsx`、`ui-turn-work.tsx`、`ui-steps.tsx`、`ui-subagent-chat.tsx`、`styles-chat.css`、`styles-live-row.css`、`styles-conversation-motion.css`；测试 `tests/transcript-motion-browser.test.ts`、`tests/conversation-optimistic-send-browser.test.ts`

### 8.2 打开正在执行的会话（2026-12-24）

**问题**：很久没点开的会话正在执行时，点开后回复先堆在一起，操作记录再一页一页插进来，把回复慢慢挤开。

**原因**：回复和操作分两次读取。操作每 200 条一页从头串行读，每读一页就重画一次。运行中的 Claude 回合还连同逐字的流事件一起读：实测一轮 14,419 条里有 12,209 条是流事件，要读 70 页，而读取上限是 25 页，后面的操作根本加载不到。

**改动**
- **一次到位**：打开时，回复不越过已经加载的操作。以前看过的先显示上次离开时的样子，第一次打开的先只显示运行行；回复和操作都更新后，一次补齐，不播放插入动画。最多等 3 秒，读取失败或超时就先显示回复。
- **不读噪声**：`sessions.events` 新增可选参数 `stream_events: 'usage'`，只保留统计 token 用的流事件，上面那一轮降到 10 页。旧 Host 不认识这个参数时改为完全排除流事件，此时运行中的 token 数会偏低，重启 Crossnode 后恢复。
- **不处理子代理的内部事件**：`crossnode/subagent` 和 `crossnode/subagentEvent` 记在主回合名下，但主时间线不显示它们。`sessions.events` 新增可选参数 `exclude_subagents`，读取时跳过；实时到达的也不再重算时间线、不再重读回复。实测一轮里这类事件最多 2,276 条；跳过后，两个用了子代理的回合打开时分别从 6.9 MB / 389 ms 降到 1.2 MB / 198 ms、从 7.1 MB / 349 ms 降到 3.1 MB / 273 ms。子代理面板和 Swarm 成员视图跟随项目事件流，不受影响。旧 Host 不认识这个参数时仍会读到这些记录，由前端丢弃。
- **不留缺口**：补读时实时事件可能先到；缓存记录的续读位置停在缺口处，中途离开再回来不会漏掉中间的操作。
- **密集事件合并刷新**：每次更新都要重算整轮操作，最长的 Codex 回合一次 20–34 ms，事件成串到来时会排队，显示最多落后约 0.75 秒。现在第一条立即显示，之后最多每 100 ms 更新一次。回合结束或正文更新时，先补上等待中的操作再绘制，避免闪现“未完成”或把正文挤开；缓存只记到已显示的最后一条，切走再回来会接着读。没有改成增量计算：后到的事件会改写前面的结果，风险大，而实测主线程占用本来只有 5%–9%。

**文件**：`ui-steps.tsx`、`ui-turn-timeline.tsx`、`lib-turn-timeline.ts`、`lib-live-stream.ts`、`sessions/ConversationDetail.tsx`；`packages/coordinator/src/sessions.ts`、`contracts.ts`、`backend-dispatch.ts`；测试 `tests/turn-opening-browser.test.ts`、`tests/session-pagination.test.ts`

---

## 验证情况

- 每次改动后都通过 `npx tsc -p tsconfig.workbench.json --noEmit`；`npm run build:workbench` 构建成功。
- 后端回退相关测试 34/34 通过。
- 以上改动均未在浏览器中做过视觉验收，需要人工确认。
- 第 6 节：`tests/reply-file-refs.test.ts` 和 `tests/project-file-preview.test.ts` 共 10 项全部通过；桌面壳的 `cargo test external_links` 通过，`npm run build:desktop` 构建成功，新版本已暂存，重启 Crossnode 后生效；`npm run contracts` 已重新生成契约。相关回归测试 48 项中有 1 项失败：`sessions.test.ts` 的会话生命周期测试超时。这项测试走真实会话启动链路，与本节改动没有交集；当前环境下 `build:native` 又因 `crossnode-executor.exe` 被运行中的 Crossnode 占用而无法完成，所以暂时无法确认它在改动前是否也会失败。
- 第 6.1 节：类型检查和 lint 通过；`tests/reply-file-refs.test.ts` 与 `tests/project-file-preview.test.ts` 11/11 通过；不含上述会话测试的契约与后端回归 45/45 通过；本机检测到 VS Code。“在编辑器中打开”“用默认应用打开”“在资源管理器中显示”会在桌面上弹出窗口，没有在自动化中实际触发，需要人工验收。
- 第 6.2 节：两套 tsconfig 类型检查、eslint 和 `npm run build:workbench` 都通过；`tests/reply-file-refs.test.ts` 5/5 通过。在测试页上用真实 `Markdown` 组件做了截图检查（浅色、深色、大图查看器、改版后的芯片），在真实界面里还需要人工确认。下载、复制图片两个动作没有手动试过。
- 第 6.3 节：`tests/browser-navigation-fence-scope.test.ts` 22/22 通过（新增 8 项）。改动在后端，重启 Crossnode 后生效。

## 后续可选项（尚未实施）

1. 运行中按 Esc 停止回复（复用 `conversations.cancel`）。
2. 输入框旁显示上下文用量（需要后端先采集 token usage）。
3. 输入 `@` 引用项目文件（目前 `@` 用于呼叫 Agent，需要确定交互方式）。
4. 输入框为空时按 ↑ 调出上一条发送内容。
5. 对话内搜索（Ctrl+F）。
6. 回退按钮改用 CCD 风格的悬停提示；窄窗口和对话流中也显示子 Agent 运行动画。
