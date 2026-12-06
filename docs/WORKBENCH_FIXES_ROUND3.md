> 2026-11-01 融合说明：本文保留 DSH 在 crossnode-dev 开发期间的设计与验收记录；其中目录基线、完成状态和旧接口描述属于记录当时。后续统一在 `D:/PythonCode/Agent/work` 开发，当前行为以融合后的源码及回归验证为准。

# 工作台第三轮验收修正方案

状态：待实现。本文档与 `WORKBENCH_DETAIL_FIXES.md`、`WORKBENCH_DESIGN_DETAILS.md`、`WORKBENCH_LAYOUT_REDESIGN.md` 冲突时，以本文档为准。

## 0. 开工前必读

- **基线：** 改 `crossnode-dev`。核对时这里最新（`view-system.tsx` 为 11-01 00:29），`../work` 停在 10-31 21:31。
- **只改在用的文件：** 当前界面走 `view-*.tsx`、`ui-*.tsx`。`shell.tsx`、`system.tsx`、`pending.tsx`、`dispatch.tsx` 是旧文件，不要在里面修。`view-tasks.tsx` 的 `TasksView` 也没有被任何路由引用。
- **顺序：** 按 §8 分批。§3、§4、§7 都要动 `.chat-foot`，必须先做 §7。
- **安全边界不能放松：** 审批仍由后端重校验；结果未知的投递绝不自动重发；`approvals.decide` 的 `note` 必填规则不改。
- **验证：** 每批跑相关测试并在真实应用里操作一遍。`tests/clawd-laptop-browser.test.ts` 此前就失败，不算本轮引入。

证据标记：**已复现**＝我实际跑过；**读码**＝只读了代码；**未验证**＝需要你实测确认。

---

## 1. 打开工作区不应再要用户确认

### 根因（读码）
- `Host` 只保存在内存的 `this.hosts` 里（`packages/coordinator/src/backend.ts:190`）。重启后只有主项目 p0 被打开，其他项目都是 `open:false`，且没有持久化“上次打开过”。
- 前端 `ProjectGate`（`view-shell.tsx:449`）遇到未打开的项目就显示“这个项目当前已关闭”，等用户点按钮。
- 上次使用的项目 ID 存在 `localStorage`，所以重启后如果上次不在 p0，第一屏就是这个拦截页。

### 方案
用户选中一个已登记的项目，这个动作本身就是“打开”的意图。信任在 `projects.register` 选目录时已经确认过一次，不必再问。

**后端规则不变：** 读接口仍不会隐式打开项目（`PROJECT_CLOSED` 保留），只是由前端在进入项目时调用一次 `projects.open`。

改 `ProjectGate`：

```tsx
const opening = new Map<string, Promise<unknown>>(); // 模块级，防 StrictMode 和重复渲染重复请求

export function ProjectGate({ project, children }) {
  const { reloadProjects } = useApp();
  const [error, setError] = useState<ApiError | null>(null);
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (project.open) return;
    let live = true;
    setError(null);
    const timer = setTimeout(() => setSlow(true), 300);
    let task = opening.get(project.id);
    if (!task) {
      task = mutate('projects.open', { project_id: project.id }, t('打开项目 ', 'Open project ') + project.name)
        .finally(() => opening.delete(project.id));
      opening.set(project.id, task);
    }
    task.then(() => { if (live) reloadProjects(); })
        .catch((e) => { if (live) setError(e); })
        .finally(() => clearTimeout(timer));
    return () => { live = false; clearTimeout(timer); };
  }, [project.id, project.open, attempt]);
  if (project.open) return <>{children}</>;
  if (error) /* 见下方失败态 */;
  return <div className="page">{slow ? <Loading label={t('正在打开 ', 'Opening ') + project.name} /> : null}</div>;
}
```

三种状态：
- **打开中，前 300ms：** 空白，不闪加载文字。
- **打开中，超过 300ms：** 显示“正在打开 项目名…”。
- **失败：** 显示错误原因和“重试”（`setAttempt(n => n + 1)`）。目录不存在时再给一个“管理项目”链接。这是唯一还需要用户动手的情况。

连带修改：
- `ui-project-switcher.tsx:177,228`：去掉“已打开 / 已关闭”文字，只保留路径。未打开的项目不再显示暂停小人（`state` 一律 `standby`）。
- `view-projects.tsx:26,46`：`enter` 不再区分打开和进入，按钮统一为“进入”。
- 现有界面里没有可用的“关闭项目”入口（`TasksView` 已无路由），所以不需要“用户主动关闭后不自动打开”的额外状态。以后如果加回关闭入口，关闭后必须跳离该项目。

**顺带必修（读码）：** `App` 里 `useState(!workspace)`（`view-shell.tsx:241`）写在 `if (!projects.data && projects.error) return <BootError/>` 之后，违反 Hook 顺序。启动时连接失败、之后恢复，会触发 “Rendered more hooks” 崩溃。把这两个 Hook 挪到 early return 之前。

### 验收
1. 重启后，上次停在非 p0 项目：直接进入该项目会话页，不出现拦截页。
2. 切换到任意未打开的项目：不需要任何点击。
3. 目录被改名或删除后切过去：显示错误和“重试”，其他项目不受影响。
4. 连续快速切换多个项目：`projects.open` 对每个项目只发一次，不报错。

---

## 2. 左下角状态破坏布局（严重）

### 根因（已复现）
这不是真的断线。用原始 `lib-event-transport.ts` 跑模拟流，连接完全正常，状态却周期性掉出 `live`：

```text
 0.02s connecting -> live
12.03s live -> retrying
12.84s retrying -> connecting -> live
24.85s live -> retrying
25.66s retrying -> connecting -> live
```

问题链：
1. `LEASE_MS = 12_000`（`lib-event-transport.ts:16`）：每条事件流每 12 秒主动断开一次，把连接槽让给其他流。这是设计内行为。
2. 这次主动断开被上报成 `retrying`，`useEventStream` 还把它当失败处理：`attempt += 1` 并退避 800ms（`lib-hooks.ts:211`）。
3. `styles-redesign.css:663` 只在 `live` 时隐藏 `.beacon`。于是每约 12.8 秒出现约 0.8 秒的“管理事件 / 项目事件 · 重连中”。
4. `.rail-foot` 在左栏的正常布局流里，出现时把导航整体顶上去，这就是你看到的跳动。

**还有一个没被注意到的代价：** 每次重连成功都会执行 `onOpen`（模拟里 40 秒打开了 4 次），进而触发 `refreshSystem` 和 `bumpProject`。也就是每条流大约每 13 秒让项目列表、待办汇总、成员档案以及所有依赖 `projectTick` 的视图重新拉取一次。

### 方案：两层都要修

**第一层：计划内换租不算断线。** 保留 12 秒换租（它解决的是连接槽公平），只改语义。

`lib-event-transport.ts`：
```ts
// StreamOptions 增加 onRotate?: () => void
let rotating = false;
const notify = (state) => { if (!signal.aborted && !rotating) onState?.(state); };
// readOnce 的租约定时器：
const timer = setTimeout(() => { rotating = true; lease.abort(); }, LEASE_MS);
// 生成器结束前：if (rotating) options.onRotate?.();
```
- 跨标签页同步：`post({ type: 'end', reset, rotated: rotating })`。订阅方收到 `rotated:true` 时同样置 `rotating = true`，不上报 `retrying`。

`lib-hooks.ts` 的 `useEventStream`：
```ts
let rotated = false;
while (!controller.signal.aborted) {
  if (!rotated) setStatus(attempt ? 'retrying' : 'connecting');
  // 打开时：
  //   const resumed = rotated; rotated = false; attempt = 0; setStatus('live');
  //   if (!resumed) refs.current.onOpen?.();   // 换租续传由游标保证不丢事件，不需要重新拉取
  // onState：if (!rotated) setStatus(state)
  // onRotate：rotated = true
  // for-await 结束后：
  if (rotated && !controller.signal.aborted) continue; // 不计失败、不退避
  // catch 分支：rotated = false，走原有退避
}
```
`view-inspector.tsx:575` 也直接使用这个传输层，要做同样处理。这一层修好后，`view-board.tsx`、`view-connections.tsx` 等其他 `Beacon` 的闪烁也会一起消失。

**第二层：状态显示不能再占布局。**
- 从 `view-shell.tsx:317-321` 的 `.rail-foot` 删除两个 `Beacon`。`Beacon` 组件本身保留，其他页面还在用。
- 新增 `ConnectionNotice`：把系统流和项目流合并判断，任一条**连续** 10 秒不是 `live` 才显示，恢复后立刻消失，不弹“已恢复”。
- 文案只有一句：“连接中断，正在重连…”，琥珀色圆点。不暴露“管理事件”“项目事件”这些内部概念。
- 定位脱离文档流：

```css
.rail { position: relative; }
.connection-notice {
  position: absolute; left: 12px; right: 12px; bottom: 52px; z-index: 5;
  display: flex; align-items: center; gap: 6px;
  padding: 6px 10px; border: 1px solid var(--line); border-radius: 8px;
  background: var(--paper); box-shadow: var(--shadow-lift);
  color: var(--ink-2); font-size: 12px;
}
```

### 验收
1. 模拟测试：60 秒内状态始终是 `live`，`onOpen` 只触发 1 次，事件不丢不重。新增 `tests/workbench-event-rotation.test.ts`，可用 Node 24 的 `navigator.locks` 直接跑。
2. 静置 5 分钟：左下角不出现任何内容，左栏元素的 `getBoundingClientRect` 始终不变。
3. 关掉后端：约 10 秒后出现提示，左栏其他元素位置不变；恢复后提示消失。
4. 打开 6 个标签页：事件仍能到达每个标签页，不饿死，也不闪状态。
5. 网络面板：空闲时不再有约 13 秒一轮的 `projects.list`、`pending.summary`。

---

## 3. 审批回到会话里

### 参照
Claude Code 和 Codex 都把审批提示放在对话当前位置、靠近输入框，展示要执行的命令或差异，用户就地决定，不跳页面。（这是我对两者交互的了解，没有在本轮逐一截图核对。）

### 现状（读码）
会话里只有一条 `Notice` 和“去审批”链接（`view-sessions.tsx:2095`），另有 `ui-steps.tsx:343`、`view-sessions.tsx:3325`、`view-review.tsx:324` 同样跳走。真正的内容和操作都锁在 `view-approvals.tsx`。

### 方案

**位置：** 卡片放在 `.chat-foot` 里、输入框正上方，不放在消息流中。这样用户滚到任何位置都能看到，生成中也不会被新内容推走。

```text
┌──────────────────────────────────────────────┐
│ 运行命令                               1 / 2  │
│ ┌──────────────────────────────────────────┐ │
│ │ npm run build                            │ │
│ └──────────────────────────────────────────┘ │
│ 在 windows-local 上 · 超时 120 秒            │
│ [给 Agent 的说明（可选）]        拒绝   批准  │
└──────────────────────────────────────────────┘
┌──────────────────────────────────────────────┐
│ + 描述任务或提出问题…                        │
```

**内容规格：**
| 工具 | 标题 | 主体 |
|---|---|---|
| `commands_start` / `commands_exec` | 运行命令 | 完整命令行，等宽字体 |
| `changes_apply` | 修改 N 个文件 | 文件列表 + `+x −y`，点开看 `DiffView`；文件已变化时保留红色提示 |
| `changes_restore` | 恢复文件 | 操作说明 |
| `browser_navigate` | 打开网页 | 完整 URL |
| `browser_action` | 操作浏览器 | 动作 + 选择器 |
| `agent_native_approval` | Agent 请求操作 | 原生工具名 + 参数 |

把内容渲染从 `view-approvals.tsx` 抽成 `ui-approval-content.tsx`，卡片和管理页共用，不要复制一份。

**样式：** 外框与输入框同款（`1px solid var(--line-2)`、圆角 16px、`--paper` 底），不用警告色大面积铺底，只有“批准”用主按钮。主体区域 `max-height: 40vh` 内部滚动。

**交互决策：**
1. **遮蔽内容：** 卡片出现时自动调用 `approvals.get({ reveal_content:true })`，查看动作仍写审计。读取完成前“批准”不可点。原规则“没看过不能批”不变，只是省掉一次点击。
2. **说明变为可选：** 后端仍要求非空，由前端补默认值：批准为“在会话中批准”，拒绝为“在会话中拒绝”。用户填了就用用户的。拒绝时说明框自动获得焦点。
3. **多个审批：** 一次显示最早的一个，右上角显示 `1 / 2`，决定后切换下一个。
4. **防误触：** 卡片不抢焦点，不绑定全局回车。用户可能正在输入，一个回车不能变成批准。
5. **决定后：** 卡片立即消失，失败时在原位显示 `ErrorNote`。结果未知时走现有 `IntentTray`，不重发。执行结果由已有的 `TurnSteps` 记录。
6. **输入框：** 等待审批时保持可用，用户可以继续补充消息。

**归属：** `approvals.list` 增加 `conversation_id`（用 `session_id` 查 `conversation_turns`）；`team_id` 已有（`approvalTeamContext`）。

| 审批来源 | 显示位置 |
|---|---|
| 当前单人会话 | 该会话的卡片 |
| 小队会话 | `view-team-conversation.tsx` 的卡片，按 `team_id` 过滤 |
| 同项目其他会话 | 左栏该会话标题右侧琥珀色圆点 + 可点击 Toast“某会话等你审批” |
| 无归属（`session_id` 为空、外部授权等） | 管理菜单里的“待处理审批” |

**导航：**
- 从 `WORKSPACE_NAV` 删除“审批”，释放 Alt+2。
- `MANAGEMENT_NAV` 增加“待处理审批”，**只在无归属审批数大于 0 时出现**，继续渲染 `ApprovalsView` 作兜底，否则这类请求没有地方处理。
- `#/approvals` 深链保留：能定位到会话的跳转到会话，否则显示兜底页。
- 把四处“去审批”链接改为跳到所属会话。
- 审批数据放进 `AppState`（复用 `projectTick` 刷新），避免每个组件各拉一次。

**本轮不做：** “本会话始终允许”。这要改授权模型，等卡片稳定后单独设计。

### 验收
1. 用 `ask` 权限让 Agent 跑命令：卡片出现在输入框上方，命令可见，批准后 Agent 继续，全程不离开会话页。
2. 修改文件：能看到差异；文件被改动后批准，后端拒绝并显示“文件已经变化”。
3. 拒绝并附说明：Agent 收到说明。
4. 在会话 A 时会话 B 请求审批：B 有圆点和 Toast，点击跳到 B 并看到卡片。
5. 输入框有内容时卡片出现：焦点不变，回车只发送消息，不会批准。
6. 无归属审批：只在管理菜单出现入口，处理完入口消失。
7. 工作区导航不再有“审批”，`tests/approval-lifecycle.test.ts`、`tests/conversation-approval-resume.test.ts` 通过。

---

## 4. 回复中插入的消息要按真实顺序显示

### 根因
1. **没有位置信息（读码）：** `assistant_text` 是整段文本，插入消息只记录 `target_session_id`。`view-sessions.tsx:2114` 把它渲染在**整条回复之后**，所以回复继续增长时，它之后生成的内容全都显示在它上面。截图 3 就是这样。
2. **Claude 插话前的回复会被覆盖（已复现函数行为）：** `conversation-output.ts` 收到最终 `result` 时用 `replace(state, native.result)` 替换全文，而 `claude-runtime.ts:452` 对中途的 result 只发 `crossnode/nativeResult`，最后才发一次 `result`。用实际函数模拟：

```text
assistant m1               "FIRST reply."
assistant m2 after tool    "FIRST reply.Second para."
result #1                  "Second para."
assistant m3（插话后）     "Second para.Reply to interjection."
result #2                  "Reply to interjection."
```

  也就是说，插话之前已显示的内容在回合结束时会消失。不处理这点，排序做对了也没有意义。
3. **状态信号已有但没人用（读码）：** `claude-runtime.ts:383` 发出 `crossnode/interjectionProgress`（`queued/started/completed`），coordinator 没有消费。

### 目标行为
参照 Claude Code 和 Codex：**消息在 Agent 真正读到之前不进入对话流**，而是显示在输入框上方的排队区；读到的那一刻进入对话流，此后的回复显示在它下面。

```text
回复前半段……
                              ┌─ 是的，改动在 ../work ─┐   ← 真正被读到的位置
回复后半段……
```

### 状态与位置
| 状态 | 显示位置 | 文案 / 操作 |
|---|---|---|
| `queued` / `dispatching` | 排队区 | “排队中” + 取消（`dispatching` 不可取消） |
| `accepted` + `native_queue` + 无锚点 | 排队区 | “Agent 读取后生效”，不可取消 |
| `accepted` + 有锚点 | 对话流锚点处 | 普通用户气泡，无状态标签 |
| `accepted` + `next_turn` | 自己的回合 | 现有逻辑；对应回合加载前不显示 |
| `paused` / `rejected` / `unknown` | 排队区 | 错误说明 + 继续发送 / 核对状态 |
| 回合已结束但无锚点（旧数据或事件丢失） | 该回合回复之后 | 普通气泡（兜底） |

“已加入 Agent 队列”这类绿色标签去掉：气泡位置本身就说明已送达。

**排队区样式：** 在 `.chat-foot` 内、审批卡片之上，右对齐，用户气泡同形但 `opacity: .6`，最多显示 3 条，超出部分可在内部滚动。

### 后端

**`conversation-output.ts`：**
```ts
export interface ConversationOutputProjection {
  // ...
  /** 插入消息被 Agent 读取时，回复文本的 UTF-16 偏移，升序。 */
  input_anchors?: Array<{ id: string; offset: number }>;
}
```
- `initial()` 是逐字段重建状态的，**必须显式保留新字段**，否则下一个事件就丢失。
- 每次使用时把 `offset` 钳制到 `text.length`，因为 DSH 的 `assistant/attempt` 和 Claude 快照可能回退文本。
- 去重依据 `id`，最多保留 64 个。
- 修 Claude 的 result 覆盖，只替换最后一个锚点之后的部分：
```ts
const last = state.input_anchors?.at(-1);
const prefix = last ? state.text.slice(0, Math.min(last.offset, state.text.length)) : '';
replace(state, prefix + native.result);
```
无锚点时 `prefix` 为空，普通回合行为不变。

**写入锚点：**
- **Claude：** 事件和文本在同一条流里，顺序准确。在 `projectConversationOutput` 开头处理 `crossnode/interjectionProgress` 的 `state === 'started'`。`claude-runtime.ts:393` 收到回显的 `user` 消息时也发一次，作为 `started` 缺失时的兜底。`queued` 不算读到，不写锚点。
- **Codex / DSH：** 没有带内事件，在 `ConversationInterjections.deliver()` 收到 `accepted` 时通过新 port `anchor(sessionId, id)` 写入当前文本长度。
- **落地时确认三点：** ① `crossnode/*` 事件确实以 `payload.native.method` 形式到达 `conversations.ts:1931` 的 `projectOutput`，否则要加分支；② Claude 的 `nativeId` 能否映射回插入消息 ID（Codex 的 `native_message_id` 是 turnId，多条相同，不能作为键）；③ Codex 的 `turn/steer` 实际在下一次模型请求时才生效，所以锚点可能比真实读取略早，这是可接受的误差，如果 `item/started` 能提供用户消息事件则优先用它。

**接口：** 回合视图增加 `input_anchors`，来自 `projection_json`。

### 前端
新增纯函数并单测：
```ts
// lib-reply-segments.ts
export function splitReply(text: string, anchors: Anchor[]): Array<{ text: string; anchor?: string }>;
```
规则：
- 偏移落在代码围栏内时，移到围栏结束后，否则下半段 Markdown 会错乱。
- `turn.output_truncated`、目标任务回合（`goalReplyText`）不切分，走兜底。

渲染（`view-sessions.tsx` 回合循环）：
```text
ChatMessage(第 1 段, before=TurnSteps, 无 footer)
UserBubble(插入消息)
ChatMessage(第 2 段, streaming, footer=AssistantActions)
```
- 复制按钮复制**完整**回复，用时显示在最后一段。
- 流式光标只在最后一段。
- 发送消息时 `stayAtBottom` 置为 true。

### 验收
1. **单测（projection）：** 上面的序列加入锚点后，最终文本为 `"FIRST reply.Second para.Reply to interjection."`，锚点偏移正确；无锚点的普通回合结果与现在一致。
2. **单测（`splitReply`）：** 围栏内偏移、偏移超长、多个锚点、emoji 边界。
3. **实机，三种 Agent 各一遍：** 长回复中插入消息：先进排队区；被读取后进入对话流；之后的回复在它下面；回合结束后顺序和内容都不变。
4. 刷新页面后顺序一致（证明来自持久化数据，不是前端内存）。
5. 取消排队中的消息：Agent 收不到。
6. 投递结果未知时：不重发，显示“核对状态”。

---

## 5. 分支图标

**决定：** 用我画的图标，不搬 Claude Code 的。那个图标不是我们的资产，而且只有截图可参考，复制出来也不会精确。下面这个沿用同样的形态（一条主干分成两支），我在 Chrome 中按 14 / 16 / 24 / 64px 渲染确认过，比现在的“旗子”形状清楚得多。

`ui-icons.tsx:9`：
```ts
branch: 'M3.5 12h5.2c1.6 0 2.9-.8 3.8-2.2l1.2-1.9c.7-1.1 1.8-1.9 3.3-1.9M8.7 12c1.6 0 2.9.8 3.8 2.2l1.2 1.9c.7 1.1 1.8 1.9 3.3 1.9M17 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0ZM17 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0Z',
```

`ui-conversation.tsx` 里操作行的复制、分支、执行记录三个图标统一改为 `size={16}`（现为 14，分支图标的小圆环在 14px 下偏糊）。按钮仍是 24×24，其他不变。

### 验收
操作行放大截图：三个图标视觉重量一致，浅色和深色主题都清晰，悬浮提示不变。

---

## 6. 左栏长标题

### 根因（已复现）
`.chat-list-body` 和 `.chat-list .list` 都是 `display:grid`，隐式列宽是 `auto`，会被不换行的标题撑大。最小复现：容器 222px，内容撑到 549px。再加上 `overflow-y:auto` 使横向也变成可滚动。

### 方案
先堵住溢出（复现中修复后 222 / 222）：
```css
.chat-list-body { grid-template-columns: minmax(0, 1fr); overflow-x: hidden; }
.chat-list .list { grid-template-columns: minmax(0, 1fr); }
```

**长标题选 Codex 方式：** 末尾渐隐，悬浮时缓慢滚动。中文标题靠前几个字常常分辨不出来，这种方式能看全。

```tsx
// ui-scrolling-title.tsx：用 ResizeObserver 测量
const distance = inner.scrollWidth - outer.clientWidth;
outer.dataset.overflow = distance > 1 ? '1' : '0';
outer.style.setProperty('--dist', distance + 'px');
outer.style.setProperty('--dur', Math.max(1.2, distance / 40) + 's'); // 40px/s
```
```css
.chat-title { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; }
.chat-title > span { display: inline-block; transition: transform .2s ease; }
.chat-title[data-overflow='1'] {
  mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent);
}
.li:is(:hover, :focus-visible) .chat-title[data-overflow='1'] {
  mask-image: linear-gradient(to right, transparent, #000 16px, #000 calc(100% - 16px), transparent);
}
.li:is(:hover, :focus-visible) .chat-title[data-overflow='1'] > span {
  transform: translateX(calc(-1 * var(--dist)));
  transition: transform var(--dur) linear .35s;
}
@media (prefers-reduced-motion: reduce) {
  .chat-title > span { transform: none !important; transition: none !important; }
}
```
- 延迟 350ms，鼠标划过列表时不会全部乱动。
- 滚到末尾后停住，移开 200ms 回到开头。
- 标题不超长时没有任何效果。
- `reduced-motion` 下用 `title` 属性显示全文。
- 替换 `view-sessions.tsx` 中两处 `<b className="grow ellipsis">`。回复中的小圆点放在标题外，不跟着滚动。

这段 CSS 我在原型里验证过：距离 222px 时时长 5.55 秒，延迟结束位移 0，中点 -111px，终点约 -222px，左栏无横向溢出。

### 验收
1. 任意长标题下左栏都没有横向滚动条，触控板横滑也不动。
2. 超长标题末尾渐隐；悬浮后缓慢滚到末尾，移开回到开头。
3. 短标题完全静止。
4. 拖动左栏宽度或窗口时，渐隐随实际溢出变化。

---

## 7. 滚动轨道撑满页面

### 根因（读码）
- `.chat-pane` 是三行网格（头部 / 消息 / 输入框），`.chat-log` 只占中间，轨道自然被输入框顶上去（`styles-chat.css:77`）。
- `.sessions-workspace[data-records='0']` 的 `padding: 0 16px 12px`（`styles-redesign.css`）让轨道离窗口右边和下边还有间距。
- `.chat-log[data-fade-*]` 的 `mask-image` 作用在滚动容器上，滚动条也会被一起渐隐，下三角可能看不清。

### 方案
输入框改为浮在消息上方，消息区延伸到窗口底部，用底部内边距保证最后一条不被遮挡。

```css
.sessions-workspace[data-records='0'] { padding: 0; }

.chat-pane { position: relative; grid-template-rows: auto minmax(0, 1fr); }

.chat-log { padding-bottom: calc(var(--chat-foot-h, 0px) + 16px); }

/* 去掉全部 .chat-log[data-fade-*] 的 mask，并删除 fade 状态和 data 属性 */

.chat-foot {
  position: absolute; left: 0; right: var(--chat-scrollbar); bottom: 0; z-index: 3;
  max-height: none; overflow: visible; scrollbar-gutter: auto;
  padding: 24px var(--chat-pad) 12px;
  background: linear-gradient(to top, var(--bg) calc(100% - 24px), transparent);
  pointer-events: none; /* 渐变区滚轮和点击穿透到消息区 */
}
.chat-foot > * { pointer-events: auto; }

/* 排队区、审批卡片、错误提示放进这里，内容再多输入框也不被顶出屏幕 */
.chat-foot-stack { max-height: 45vh; overflow-y: auto; }

.chat-jump { bottom: calc(var(--chat-foot-h, 0px) + 12px); }
```

要点：
- `right: var(--chat-scrollbar)`：浮层不盖住轨道，滚动条全程可点。
- 删除 `.chat-foot::-webkit-scrollbar` 和 `scrollbar-gutter`，宽度由 `right` 保证，输入框和正文左右边界仍然对齐。
- 吉祥物依赖 `overflow` 留白（`styles-composer-mascot.css`、`styles-clawd-laptop.css`），改后要确认没有被裁切，并删掉不再需要的 `padding-top`。
- 吉祥物和输入框不要放进 `.chat-foot-stack`。

高度同步，放在 `messageLog` 相关逻辑旁（`view-sessions.tsx:1200` 附近）：
```ts
useLayoutEffect(() => {
  const foot = footRef.current, pane = paneRef.current, log = messageLog.current;
  if (!foot || !pane) return;
  const sync = () => {
    pane.style.setProperty('--chat-foot-h', foot.offsetHeight + 'px');
    if (stayAtBottom.current && log) log.scrollTop = log.scrollHeight; // 输入框变高时保持贴底
  };
  sync();
  const observer = new ResizeObserver(sync);
  observer.observe(foot);
  return () => observer.disconnect();
}, [logReady]);
```

`.tc-log` 小队会话按同样方式处理（`styles-team-run.css:48`）。

**顶部：** 轨道从头部下方开始，与我之前从 Claude Code 截图量到的一致（上三角约在 y=44）。Crossnode 的头部多一层角色条，所以轨道起点更低。如果你希望轨道从 44px 就开始，角色条也得浮到消息上方，那是另一个布局决定，本轮不动。

这套布局我用原型在 1380×833 视口验证过：消息区底边 833（与视口相等），滚动条 12px，最后一条在输入框上方不被遮挡，正文与输入框左右边界完全一致（428 / 1188）。回到底部按钮的高度要在真实界面微调。

### 验收
1. 无论输入框多高，轨道下端都到窗口底部，下三角可见。
2. 拖动滑块到底，最后一条消息完整显示在输入框上方。
3. 输入多行时，输入框向上长，消息区保持贴底；轨道长度不变。
4. 鼠标在输入框两侧的渐变区滚轮可滚动消息；可以点到轨道的任意位置。
5. 浅色、深色主题下，内容滚到输入框后面都不穿帮。
6. 空会话时欢迎语仍在可视区域居中。
7. 三种窗口宽度下，正文、输入框左边界差不超过 0.5px（沿用上一轮标准）。

---

## 8. 实施分批

| 批次 | 内容 | 涉及后端 | 风险 |
|---|---|---|---|
| 1 | §2 状态与事件流、§5 图标、§6 左栏 | 否 | 低（§2 要跑多标签页） |
| 2 | §7 布局 | 否 | 中（影响所有会话页） |
| 3 | §1 自动打开 + Hook 顺序 | 否 | 低 |
| 4 | §3 审批卡片 + 导航 | 少量 | 中 |
| 5 | §4 消息顺序 | 是 | 高（三种 Agent 都要实机） |

每批单独提交，方便回滚。

## 9. 未验证 / 需实现时确认

- **Claude Code 和 Codex 的审批、排队交互：** 来自我对产品的了解，不是本轮对照截图。你如果有具体截图，以截图为准。
- **原型不等于真实界面：** §5、§6、§7 的 CSS 只在独立 HTML 里验证过，没有在 Crossnode 真实页面运行。
- **`projects.open` 的耗时：** 没有测，所以设计了加载态。如果某些项目明显很慢，要单独看 `Host.open` 和 `refreshBridges`。
- **§4 的三个落地确认项**（事件到达形式、Claude `nativeId` 映射、Codex 锚点精度）只读了代码，Codex、DSH 的实际读取时机没有实机测过。
- **§2 模拟测试：** 用的是真实传输层代码和假的后端流，能证明周期性断开及其状态变化，未在运行中的应用里抓包。
