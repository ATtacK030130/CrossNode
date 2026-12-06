> 2026-11-01 融合说明：本文保留 DSH 在 crossnode-dev 开发期间的设计与验收记录；其中目录基线、完成状态和旧接口描述属于记录当时。后续统一在 `D:/PythonCode/Agent/work` 开发，当前行为以融合后的源码及回归验证为准。

# 会话页验收修正（第二轮）

2026-10-31。针对第一轮重构的验收问题，共 7 项。本文是给实施者的修正单，与以下文档冲突时以本文为准：

- [WORKBENCH_LAYOUT_REDESIGN.md](./WORKBENCH_LAYOUT_REDESIGN.md)
- [WORKBENCH_DESIGN_DETAILS.md](./WORKBENCH_DESIGN_DETAILS.md)

## 0. 开工前必读

### 0.1 先确认代码基线

2026-10-31 21:54 核对磁盘时，两棵目录各有对方没有的改动：

| 目录 | 有 | 没有 |
| --- | --- | --- |
| `D:\PythonCode\Agent\crossnode-dev` | `styles-redesign.css`、`.chat-attach-inside`、`.conversation-title-button`、`.chat-jump`（第一轮重构） | 10-31 下午的头像清晰度、额度组件和 `session-fork.ts` 锚点回退改动 |
| `D:\PythonCode\Agent\work` | `ui-avatar.tsx`、`ui-daily-avatar.tsx`（17:55），`ui-dashboard.tsx`、`styles-dashboard.css`、`lib-quota-presentation.ts`（20:10–20:17），`session-fork.ts`（20:44） | 第一轮重构的全部类名 |

`crossnode-dev/.scratch/sync-from-live-20261031-2150/` 是这次同步前的备份。核对期间 `crossnode-dev` 的 `view-sessions.tsx` 仍在变化。

**动手前先把两边合并到一棵目录，再在那棵目录上改。** 不要在两边各改一部分，否则第 4 节的头像和第 6 节的分支都会基于旧代码。本文的文件名和类名以 `crossnode-dev` 为准，行号会变，所以只写符号。

### 0.2 统一规则

- 布局问题改根因，不再叠加 `!important` 或 `display:none` 式覆盖。`styles-redesign.css` 里因本文失效的规则要删除。
- 所有图标按钮用同一个 Tip（6.3 节），不用浏览器原生 `title`。
- 不引入新的强调色。交互状态只用 `--hover`、`--paper-3`、`--ink-2`、`--ink-3`。

---

## 1. 输入框：加号与文字不对齐

**根因：** 输入框内容区高 46px。文字 `padding-top:11px` + 行高 22px，单行中心在 22px；`.chat-attach-inside` `bottom:8px` + 高 28px，中心在 24px。加号比文字低 2px，20px 粗线图标让偏差更明显。

**修正（`styles-redesign.css`）：**

```css
.chat-composer-split .chat-input {
  min-height: 46px;
  padding: 12px 52px 12px 44px;   /* 12 + 22 + 12 = 46，中心 23 */
  line-height: 22px;
}
.chat-attach-inside { left: 8px; bottom: 9px; width: 28px; height: 28px; } /* 中心 23 */
.chat-composer-actions { right: 8px; bottom: 8px; }                        /* 30px 按钮，中心 23 */
```

`ChatComposer` 里的图标改为 `<Icon name="plus" size={16} strokeWidth={1.6} />`。

多行时加号和发送键继续贴底，与最后一行对齐，这与截图二的行为一致。

**验收：** 单行时文字行中心、加号中心、发送键中心的 Y 值相差不超过 0.5px。这组数值已在 Edge 中渲染测量，文字和加号都是 23px；中文字形的视觉重心还要用真实字体放大看一次。

---

## 2. 顶部：空白过多，控件凌乱

**现状：** 截图二从上到下堆了三行：`新建会话`（y≈53）、`Terminal / 浏览器`（y≈88）、标题和`会话版本`（y≈124），之后才是头像（y≈168）。三组控件分属三行，右边界也不一致。

**目标：** 只保留一行控件。

```
┌─ 正文列（760px）────────────────────────────────────────────┐
│ 标题 ⌄                                   [◷ 5] [>_] [◉]     │  44px
│ ┌────┐                                                      │
│ │头像│ Claude Code  opus                                    │  88px
│ └────┘ ● 回复完成                                           │
└─────────────────────────────────────────────────────────────┘
```

| 项目 | 规格 |
| --- | --- |
| 控件行 | 高 44px，紧贴窗口标题栏，上方不留额外空白 |
| 右侧控件 | 仅图标，28×28，图标 16px，间距 2px，颜色 `--ink-3`，hover 用 `--hover` |
| 开启状态 | 工具面板打开时对应按钮用 `--paper-3` 底 |
| 右边界 | 与正文列右边界对齐，不贴窗口右侧 |
| 会话版本 | `history` 图标，`branch_count > 1` 才显示，旁边 11px 数字。不再用 `records` 图标，也不写“会话版本 ·”文字 |
| Terminal | `terminal` 图标，Tip“终端” |
| 浏览器 | 现有 `eye` 图标，Tip“浏览器”，保留未读圆点 |

**代码改动：**

1. 会话页不再渲染 `.sessions-toolbar`（`SessionsView`）。执行记录页保留它，并确认执行记录的入口仍然可达。
2. `新建会话` 移到会话列表列顶部；列表折叠时，在 `listToggle` 旁显示一个 28×28 的 `plus` 图标按钮。
3. `TaskBrowserWorkspace` 的 Terminal、浏览器入口用 Portal 渲染到 `solo-chat-header` 右侧的插槽，不再独占一行。打开面板、未读提示等状态逻辑不动。
4. 版本按钮、Terminal、浏览器放在同一容器 `.chat-header-tools` 里。

**小队会话：** 同样不能出现多余的工具行。它的标题区结构不同，至少要做到控件收进同一行、图标规格一致。

---

## 3. 滚动条：加上下三角

这项撤销 `WORKBENCH_DESIGN_DETAILS.md` 第 2 节的“静止时隐藏”，改为对标 Claude Code。

**参考值（从截图三按像素测量）：**

| 部件 | 测量值 |
| --- | --- |
| 滑块 | 宽 6px，全圆角，纯色约 `#AEAEAD`，距窗口右侧 3px |
| 上下三角 | 各宽 6px、高 4px，同色，分别位于滚动区域两端 |
| 轨道 | 透明，无边框 |
| 显示 | 截图中滑块可见，但看不出当时鼠标位置。决定：内容溢出时始终显示 |

**实现：** 只有主消息区（`.chat-log`、`.tc-log`）带三角。代码块、表格、侧栏和浮层等内部滚动区保持无三角的细滚动条。

先从 `styles-redesign.css` 的安静滚动条选择器列表里移除 `.chat-log`，再加入：

```css
:root { --scroll-thumb: #aeaead; --scroll-thumb-hover: #8e8e8c; }
:root[data-theme='dark'] { --scroll-thumb: #5f5f5c; --scroll-thumb-hover: #7a7a76; }
@media (prefers-color-scheme: dark) {
  :root[data-theme='auto'] { --scroll-thumb: #5f5f5c; --scroll-thumb-hover: #7a7a76; }
}

.chat-log, .tc-log { scrollbar-gutter: stable; overscroll-behavior: contain; }
.chat-log::-webkit-scrollbar, .tc-log::-webkit-scrollbar { width: 12px; height: 12px; }
.chat-log::-webkit-scrollbar-track, .tc-log::-webkit-scrollbar-track { background: transparent; }
.chat-log::-webkit-scrollbar-thumb, .tc-log::-webkit-scrollbar-thumb {
  min-height: 32px;
  border: 3px solid transparent;
  border-radius: 999px;
  background: var(--scroll-thumb);
  background-clip: padding-box;
}
.chat-log::-webkit-scrollbar-thumb:hover, .tc-log::-webkit-scrollbar-thumb:hover {
  background-color: var(--scroll-thumb-hover);
}
.chat-log::-webkit-scrollbar-button:single-button,
.tc-log::-webkit-scrollbar-button:single-button {
  display: block; width: 12px; height: 16px;
  background-repeat: no-repeat; background-position: center;
}
.chat-log::-webkit-scrollbar-button:vertical:start:increment,
.chat-log::-webkit-scrollbar-button:vertical:end:decrement,
.tc-log::-webkit-scrollbar-button:vertical:start:increment,
.tc-log::-webkit-scrollbar-button:vertical:end:decrement { display: none; }
.chat-log::-webkit-scrollbar-button:vertical:start:decrement,
.tc-log::-webkit-scrollbar-button:vertical:start:decrement {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='6' height='4'%3E%3Cpath d='M3 0 6 4H0z' fill='%23aeaead'/%3E%3C/svg%3E");
}
.chat-log::-webkit-scrollbar-button:vertical:end:increment,
.tc-log::-webkit-scrollbar-button:vertical:end:increment {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='6' height='4'%3E%3Cpath d='M0 0h6L3 4z' fill='%23aeaead'/%3E%3C/svg%3E");
}
```

注意事项：

- 不要给这两个元素设置 `scrollbar-width` 或 `scrollbar-color`，否则 Chromium 会忽略上面所有规则。
- data URI 不能读 CSS 变量。深色主题要另写一份 `fill='%235f5f5c'` 的三角，放在 `[data-theme='dark']` 和 `prefers-color-scheme` 分支里。
- `forced-colors` 模式下回退为系统滚动条。

**已验证：** 这段 CSS 在 headless Edge 中渲染过（2 倍缩放）：滑块宽 6px，上下三角高 4px；内容不溢出时滑块和三角都不显示，但 12px 占位保留，内容宽度相同。

**与 Claude Code 的差异：** 它的滚动区一直延伸到输入框底部，所以下三角在输入框右侧；我们的消息区止于输入框上方，下三角也在那里。这项保持现状，不为此调整结构。

---

## 4. 角色：放大、变清晰、对齐

### 4.1 尺寸

第一轮用 CSS 把头像压到 36px，这是这次“小且糊”的直接原因：`SoloAgentStrip` 仍传 `size={74}`，所以按 74px 选视频，却显示在 36px，缩小倍数超过约 2 倍，细线就会产生锯齿。

恢复布局方案的规格：

| 项目 | 规格 |
| --- | --- |
| 头像 | 74px，容器宽度小于 560px 时 64px（`styles-team-strip.css` 已有这条规则） |
| 所在层 | 高 88px，不随消息滚动 |
| 文字 | 第一行名称（14px，500）+ 模型（12px，`--ink-3`）；第二行状态（12px） |

删除 `styles-redesign.css` 里所有把头像改成 36px 的规则，包括 `--ts-avatar-size: 36px` 和 `.ts-members` 的 `min-height:44px`。头像的 CSS 尺寸必须等于传给 `Avatar` 的 `size`，不能再用 CSS 缩放。

### 4.2 清晰度

先合并 `work` 里 17:55 的 `ui-avatar.tsx` 和 `ui-daily-avatar.tsx`（见 0.1），合并后再验证：

- 74px 在 1 倍和 2 倍屏下，实际加载的视频宽度不超过显示宽度 × dpr × 2。
- 头发、双角和翅膀边缘没有断续毛刺。
- 工作中、等待、完成等状态在 74px 下能看出差别。

### 4.3 左边界对齐

**根因有三个：**

1. 头部用 `padding-inline:max(0px, calc((100% - 760px) / 2))`，消息区是 `padding:14px 24px` 加 10px 滚动条占位，两者的正文列相差约 5px；窗口变窄后，头部内边距归零而消息区还有 24px，偏差更大。
2. `.ts-seat` 自带 `padding:0 5px`，所以头像比标题再往右。
3. 输入框所在的 `.chat-foot` 没有滚动条占位。

**修正：** 三个区域用同一套几何。

```css
.chat-pane { --chat-pad: 24px; --chat-scrollbar: 12px; }

.chat-log,
.chat-foot { padding-inline: var(--chat-pad); scrollbar-gutter: stable; }
.chat-foot::-webkit-scrollbar { width: var(--chat-scrollbar); }

/* 头部的标题菜单要溢出，不能用 overflow，所以用内边距补上占位 */
.chat-page .solo-chat-header {
  padding-inline: var(--chat-pad) calc(var(--chat-pad) + var(--chat-scrollbar));
}
.solo-chat-header > .panel-head,
.solo-chat-header > .solo-agent-strip {
  width: 100%; max-width: 760px; margin-inline: auto;
}
.chat-page .solo-agent-strip .solo-agent-seat { padding: 0; }
```

`820px` 以下把 `--chat-pad` 改成 14px，不再单独写各区域的内边距。

标题按钮保留 `padding:2px 6px; margin-left:-6px`，这样 hover 底色向外扩，文字仍在列边界上。

**验收（窗口宽 1380、909、780 各测一次）：** 以下元素的 `getBoundingClientRect().left` 相差不超过 0.5px：标题文字、头像框、回复正文段落、表格、输入框外框。右侧控件的右边界、输入框右边界、正文列右边界也要相等。

如果头像框已对齐，但透明留边让人物看起来仍偏右，先记录，不要用负 margin 硬凑。

---

## 5. 用时和执行记录

**决定：** 回复上方不再放任何东西。`.msg-agent-head` 在单人会话中不渲染；用时和执行记录放到回复下方的操作行（6.1 节）。

| 信息 | 回复完成后 | 生成中 |
| --- | --- | --- |
| 用时 | 操作行末尾，灰字“5 分 10 秒”；Tip 显示“从消息受理到回复结束，包含排队和等待审批” | 顶部状态后追加“· 1 分 20 秒”，每秒更新 |
| 执行记录 | 操作行的 `records` 图标按钮 | 不显示 |
| 异常状态 | 现有 `AgentActivityPill` 放在操作行最前 | 由顶部状态展示 |
| 步骤详情中的链接 | 保留“完整内容见执行记录” | 同左 |

代码改动：

- `ChatMessage` 增加 `footer` 属性，单人会话传入操作行，不再传 `timing` 和 `meta`。小队会话的头部有发言者信息，继续保留 `msg-agent-head`。
- 删除 `styles-redesign.css` 里靠 `display:none` 隐藏 `.msg-agent-head` 子元素的规则。
- 顶部用时复用 `responseTiming()`，数据来自 `currentTurn.timing`，保留 `role="timer"` 和 `aria-live="off"`。
- `CompactTurn`（“上下文已压缩”）的执行记录链接改为鼠标移入该行才显示，并保留键盘焦点可达。

---

## 6. 复制与分支

### 6.1 操作行

**助手回复下方：**

```
[复制] [分支] [执行记录]  5 分 10 秒
```

| 项目 | 规格 |
| --- | --- |
| 按钮 | 24×24，图标 14px，间距 2px，颜色 `--ink-3` |
| 位置 | 回复下方 6px，`margin-left:-5px`，让图标视觉上贴齐正文左边界 |
| 显示 | 鼠标移入该回复或焦点进入时淡入（120ms）；最后一条已完成回复常驻；触屏常驻 |
| 占位 | 行高常驻，显示和隐藏都不引起布局跳动 |
| 生成中 | 不渲染 |

**用户消息下方（右对齐）：** `时间 [复制] [编辑并重发]`，沿用现有的 hover 显示逻辑。

### 6.2 复制

| 消息 | 复制内容 |
| --- | --- |
| 用户消息 | 原文。目标续接消息复制界面上显示的文字 |
| 助手回复 | Markdown 原文（`assistant_text`）；目标回复用 `goalReplyText` 处理后的文字；只有结构化输出时，拼接其中的文本块 |
| 附件和图片 | 不复制 |

反馈：图标变成对勾 1.5 秒，屏幕阅读器播报“已复制”，不弹 toast。失败时才弹 toast。现有 `copyText` 成功也弹 toast，所以另写一个返回 `Promise<boolean>` 的函数。

小队会话也要加复制，但不加分支。

### 6.3 Tip 组件

工作台目前没有 Tooltip，需要新增 `ui-tip.tsx`：

- 用 `position:fixed` 配合 Portal，不被 `.chat-log` 裁切；靠近视口边缘时自动换边。
- 深色底 `#1a1a19`，白字，圆角 6px，内边距 6px 8px，最大宽 240px。
- 标题 12px、500；说明 11.5px、75% 不透明度（对应截图五）。
- 延迟 300ms 出现，移开立即消失；键盘聚焦时也显示；同时设置 `aria-label`。

### 6.4 分支：产品定义

**入口：** 助手回复操作行的分支图标。Tip：

> **从这里分支**
> 以此处为起点新建会话，当前会话保持不变。文件不会回退。

“文件不会回退”是 Crossnode 需要多说的一句：所有分支共用同一个工作目录，Agent 已做的修改不会因分支撤销。

**点击后：** 不弹确认、不调用模型、不消耗额度。立即创建新会话并跳转，光标进入输入框，视图停在底部。

**新会话的样子：**

- 标题“原标题（分支）”，再次分支为“原标题（分支 2）”，可重命名。
- 显示截止到该回复的全部历史。
- 历史末尾有一条与“上下文已压缩”同样样式的分隔：“从这里分支 · 查看原会话”。原会话已删除时，只显示文字，不显示链接。
- Agent、模型、推理强度和权限设置与原会话相同；不继承授权票据，每次发送仍走现有授权流程。

**与“会话版本”的区别：**

| | 编辑并重发 | 从这里分支 |
| --- | --- | --- |
| 入口 | 用户消息 | 助手回复 |
| 结果 | 同一会话的新版本 | 独立的新会话 |
| 是否立刻运行 | 是 | 否，等用户发第一条消息 |
| 列表 | 不增加 | 增加一条 |

**不可用（图标禁用，Tip 说明原因）：** 回复生成中、结果未确认（`unknown`）、这条回复没有原生会话（模型未启动）、压缩记录、审批或后台续接记录。

**本轮不做：** 小队会话分支（编辑重发也未接入小队）、跨 Agent 分支（原生上下文不能跨 CLI 迁移）、图钉功能。

### 6.5 分支：后端设计

编辑重发已有的 `session-fork.ts`、`nativeFork`、`fork_from` 和 `ConversationBranches` 都能复用。缺的是“另开一个会话”和“切在回复之后”。

#### 接口

```ts
'conversations.fork': z.object({
  id,                                 // 新会话 ID，由前端生成
  conversation_id: id,
  turn_id: id,                        // 被分支的回复所在 turn
  expected_branch_id: id.nullable(),  // 防止切换版本后点到旧路径
}).strict(),
```

- 幂等方式同 `conversations.create`：相同 `id` + 相同指纹返回已有会话；指纹不同返回 `IDEMPOTENCY_CONFLICT`。
- 必须加入 `backend.ts` 里的方法清单和前端 API 类型。
- `Conversation` 增加 `forked_from: { conversation_id, turn_id, title, available } | null`。
- `conversations.messages` 的 turn 增加 `inherited: boolean`。

#### 数据

```sql
CREATE TABLE IF NOT EXISTS conversation_forks(
  conversation_id TEXT PRIMARY KEY,
  source_conversation_id TEXT NOT NULL,
  source_branch_id TEXT,
  source_turn_id TEXT NOT NULL,
  source_title TEXT NOT NULL,
  inherited_json TEXT NOT NULL,   -- 继承的 turn ID，按路径顺序
  native_fork_json TEXT,          -- 第 7.3 节固化的边界
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS conversation_forks_source ON conversation_forks(source_conversation_id);
```

**历史用引用，不复制。** `conversation-branches.ts` 的约定是“路径引用不可变 turn，不复制历史”，而且 `agent_sessions.id` 等于 turn ID，复制行会让执行记录和步骤对不上。新会话的分支路径 = 继承的 turn ID + 自己的 turn ID。

创建在一个事务里完成：写 `conversations`（复制 Agent、`expected_profile_revision`、`runtime_options`、`settings`）、写 `conversation_forks`、建立路径。`branchStore.ensure` 只读自己的 turn，需要新增一个带初始路径的创建方法。

#### 必须修改的读取逻辑

| 位置 | 改动 |
| --- | --- |
| `pathRows` | 同时读取 `inherited_json` 中的行 |
| `messages` 分页游标 | 允许继承的 turn 作为游标 |
| `get()` 的 `status`、`active_session_id`、`last_session_id`、`timing` | 只看自己的 turn；还没有时为空闲 |
| `hasUnknownBoundary` | 只看自己的 turn，否则原会话的状态会锁住分支 |
| `editPlan` | 继承的 turn 返回 `SCOPE_DENIED`；前端隐藏铅笔，Tip“这条消息来自原会话” |

#### 上下文：最危险的一点

**`latestNativeContext` 倒序遍历路径。如果不改，分支的第一条消息会 `resume` 原会话的原生 session，把内容写进原会话的上下文。** 这违反“当前会话保持不变”，所以必须有专门的测试。

规则：还没有自己的 turn 时，第一次发送走分支路径。以被分支的回复 T 为基准，在原会话的**所有版本**中查找同一 `native_session_id`、`sequence` 大于 T 且 `model_started !== false` 的第一个 turn：

| 情况 | 处理 |
| --- | --- |
| 找到 T+1 | `fork_from: { session_id: T+1 }`，复用“切在 T+1 之前”的现有逻辑 |
| 找不到（T 是末尾） | 需要新能力“整段分支”，见下 |
| T 或 T+1 正在运行 | `CONVERSATION_BUSY`，不排队、不猜测 |
| 找不到可靠锚点 | `CONVERSATION_FORK_UNAVAILABLE`，禁止退化为 resume |

边界在发送时计算，不在创建时计算，因为创建后原会话可能继续对话。

**整段分支：** `nativeForkSchema` 目前要求“恰好一个边界”，而 T 是末尾时没有边界。增加 `at_tail: z.literal(true)` 作为第五种取值，并更新 refine：

| Provider | 做法 | 状态 |
| --- | --- | --- |
| Codex | `thread/fork` 不传 `beforeTurnId` | 需实机确认 |
| Claude | helper 复制完整 transcript 并生成新 session ID | 需实机确认 |
| DSH | `session/fork` 不传 sequence | 需实机确认 |

不支持时返回 `NATIVE_FORK_UNSUPPORTED`，输入框上方提示“当前 Agent 版本无法接续这段上下文”，并提供按钮“以新上下文发送”（走现有 `new_context: true`）。**用户点了才用，绝不静默丢失上下文。**

第一次发送的意图写入 `context_json`，这样启动失败后重试仍保留同一边界，与编辑重发一致。第一条消息成功后，后续发送走普通 resume。

#### 必须新增的测试

1. 分支第一次发送不会 resume 原 session，原 session 的 transcript 不变。
2. T 在中间时，分支不包含 T+1 及之后的内容。
3. 创建分支后原会话继续对话，分支第一次发送仍切在 T 之后。
4. 原会话有多个版本时，其他版本追加的 turn 也被排除。
5. 分支和原会话各自继续，互不影响 `status` 和 `revision`。
6. 相同 `id` 重放返回同一会话；不同指纹返回冲突。
7. 继承的附件在分支中仍可读取；不会授权原会话之外的附件。
8. 原会话移入回收站或被永久删除后，分支历史和步骤仍可读。
9. `unknown`、运行中、无原生会话时被拒绝。
10. Agent 不支持时返回明确错误，不启动模型。

前端不确定结果时走现有 intent 机制，按原 `id` 核对，不生成新 ID。

完成后更新 `docs/CONVERSATIONS.md` 和 `docs/CONVERSATION_EDIT_RESEND.md`。

---

## 7. 回收站

### 7.1 交互：不再用弹窗

手头没有 Claude Code 回收站界面的截图，它也未必有完全对应的功能。这里学的是它的交互语言：内容在主区域原地展示，不盖遮罩，操作平时收起，鼠标移入才出现。

点击列表底部的“回收站”后，右侧主区域换成回收站（替换 `ConversationDetail` 的位置），列表保持可见，点任意会话即退出。

```
回收站                                            清空回收站
删除的会话保留在这里，直到你恢复或永久删除。

hello，你可以读取到 crossnode-dev 的文件么
Claude Code · 1 天前                       [恢复] [🗑]

新会话
Codex · 24 小时前
```

| 项目 | 规格 |
| --- | --- |
| 宽度 | 与正文列相同，760px 居中，边界规则同 4.3 |
| 标题 | 16px，500，与会话标题同一位置和字号 |
| 说明 | 13px，`--ink-2` |
| 行 | 高 52px，无分隔线，圆角 8px，hover 用 `--hover` |
| 第一行 | 会话标题 13px，500，单行省略 |
| 第二行 | `Agent · 删除于多久前` 12px，`--ink-3`；小队会话加“已归档” |
| 头像 | 去掉，避免一屏重复的头像 |
| 恢复 | 文字按钮，quiet 样式，鼠标移入该行时出现 |
| 永久删除 | 24×24 图标按钮，Tip“永久删除”，hover 时图标和底色转为 `--brick` |
| 触屏 | 操作常驻 |
| 清空回收站 | 右上角 quiet 文字按钮，列表为空时隐藏 |
| 空状态 | 一行居中灰字“回收站是空的”，不用大图标 |
| 分页 | 滚动到底部自动加载，不用按钮 |
| 刷新 | 去掉按钮，保留现有的 15 秒轮询和操作后刷新 |

**同时修掉的 bug：** 截图六里出现了横向滚动条，第一行的“恢复”按钮也贴近边缘。新布局要求任何窗口宽度下都没有横向滚动条；长标题必须省略，`min-width:0` 要加到行内每一层 flex 子项。

`ConversationTrash` 里已有的恢复、未确认结果核对、`VERSION_CONFLICT` 和分页合并逻辑全部保留，只是把外层的 `Dialog` 换成页面容器。

### 7.2 永久删除确认

这是不可逆操作，单条和清空都要确认。这里继续用小弹窗，默认焦点在“取消”。

> **永久删除“hello”？**
> 这个会话的消息和执行记录会被删除，无法恢复。项目文件、Agent 已执行的操作不受影响，基于它创建的分支也会保留。
> Agent 自身保存的原生会话文件不会被删除。
>
> [取消] [永久删除]

清空：标题改为“永久删除 12 个会话？”，正文相同。逐条调用，界面显示进度；遇到失败或结果未确认就停下，告诉用户“已删除 7 / 12”并保留剩余项，不自动重试。

### 7.3 后端

```ts
'conversations.purge': z.object({ conversation_id: id, expected_revision: z.number().int().positive() }).strict(),
'team_conversations.purge': z.object({ conversation_id: id, expected_revision: z.number().int().positive() }).strict(),
```

两个方法都加入 `backend.ts` 的方法清单和前端 API 类型，返回 `{ id, purged: true }`。

**前置条件：**

| 条件 | 错误 |
| --- | --- |
| 会话必须已在回收站（`deleted_at` 非空） | `CONVERSATION_NOT_DELETED`，不能绕过回收站直接永久删除 |
| 修订号一致 | `VERSION_CONFLICT` |
| 无运行、清理中、结果未知、待审批或未对账的操作 | `CONVERSATION_BUSY`，不隐式取消 |

**删除范围（单个事务内）：** `conversations`、`conversation_turns`、`conversation_branches`、`conversation_branch_heads`、`conversation_resends`、`conversation_goals`、`conversation_goal_turns`、`conversation_interjections`、`conversation_turn_timing`、`conversation_background_continuations`、`conversation_approval_continuations`、`conversation_auto_resume_boundaries`、`AssistantOutputStore` 的记录、它自身的 `conversation_forks` 行，以及这些 turn 对应的 `agent_sessions` 和 `session_events`。

实施前要 grep 全部引用 `session_id` 和 `conversation_id` 的表，上面的清单不一定完整。

**保留：**

- 项目文件。
- 审批、授权和操作回执等审计数据。如果其中含有消息原文，要在实施时指出来，不能悄悄保留。
- 被其他分支 `inherited_json` 引用的 turn 及其 session。这部分已属于那个分支的历史。
- 其他会话也在使用的附件。

**与分支的交互：** 如果某个分支还没发第一条消息，且其 T+1 属于待删除的 turn，删除后就找不到切分边界了。所以删除前先对这种分支计算 `NativeForkSpec`，写入 `native_fork_json`，第一次发送时优先使用。计算失败时分支标记为只能用新上下文。

**幂等：** 新增 `conversation_purges(conversation_id PRIMARY KEY, project_id, purged_at)`。重放返回相同结果；`conversations.get` 返回 `NOT_FOUND`；使用已删除 ID 再 `create` 返回 `IDEMPOTENCY_CONFLICT`。

**小队会话：** 删除 `team_conversations`、`team_conversation_sends` 和恢复边界。任务运行（run、job）记录属于任务历史，默认保留，弹窗文案相应改为“任务运行记录会保留”。运行仍可调度时拒绝。

**必须新增的测试：** 未进回收站被拒；旧修订号被拒；运行中被拒；所有相关表确实清空；重放不报错；被分支引用的 turn 保留且分支可读；未发消息的分支仍能切在正确位置；删除一个会话不影响同项目其他会话。

完成后更新 `docs/CONVERSATIONS.md` 的回收站章节。

---

## 8. 实施顺序

| 批次 | 内容 | 依赖 |
| --- | --- | --- |
| 0 | 合并两棵目录（0.1） | 无 |
| 1 | 对齐和样式：第 1、3 节，4.3 | 批次 0 |
| 2 | 头部结构：第 2 节，4.1、4.2 | 批次 1 |
| 3 | Tip、操作行、复制、用时迁移：第 5 节，6.1–6.3 | 批次 2 |
| 4 | 回收站界面和永久删除：第 7 节 | 批次 3（Tip） |
| 5 | 分支后端和前端：6.4、6.5 | 批次 3；与批次 4 的交互放最后接 |

每批结束都运行 `npm run check` 和相关测试。`tests/clawd-laptop-browser.test.ts` 查找旧选择器 `.clawd-laptop`，在第一轮之前就失败了，不要算作本轮回归，但也不要报告成通过。

## 9. 总验收

**尺寸：** 在 1380×920、909×920、780×640 三种窗口下，浅色和深色各截图一次。

1. 单行输入框中，加号、文字、发送键三者垂直居中对齐。
2. 窗口标题栏和标题之间没有空行；工具控件和版本按钮在同一行；页面上没有“新建会话”按钮独占一行。
3. 主消息区滚动条有上下三角和 6px 滑块；内容不溢出时都不显示，且内容不跳动。
4. 头像 74px 且清晰，状态可辨认；标题、头像、正文、输入框左边界相差不超过 0.5px。
5. 回复上方没有用时和执行记录；回复下方的操作行符合 6.1；生成中顶部显示实时用时。
6. 用户消息和回复都能复制，粘贴结果与 6.2 一致。桌面端（Tauri）也要实测，因为 `navigator.clipboard` 依赖安全上下文。
7. 用真实的 Claude、Codex、DSH 各做一次分支：T 在中间和 T 在末尾都测；分支后发消息，再回原会话发消息，两边上下文都正确。不能用模拟数据代替这一项。
8. 回收站在主区域原地打开，没有遮罩和横向滚动条；能恢复、永久删除、清空；重启后已删除的不再出现。
9. 普通会话和小队会话都没有回归。

没有实机验证的项目，要明确写“未验证”，不要写“通过”。

## 10. 尚未确认

| 事项 | 影响 | 由谁确认 |
| --- | --- | --- |
| 三个 CLI 的“整段分支”能力 | 不支持时，末尾回复的分支只能用新上下文，体验会打折 | 实施者实机测试 |
| 审计表中是否存有消息原文 | 决定“永久删除”的文案是否完全属实 | 实施者 grep 后报告 |
| 附件文件的引用计数 | 无法可靠判断时先不删文件，并把“附件”加入弹窗的保留说明 | 实施者 |
| Claude Code 回收站的实际设计 | 只影响参照来源，不影响本节方案 | 产品负责人如有截图可再对照 |
