# 普通会话：编辑并重发

2026-10-29。统一入口是用户消息旁的铅笔，覆盖修改后重发和保持原文再次发送。小队会话暂不接入。

## 操作与历史

- 编辑器使用独立草稿，可改文字、移除原附件或添加附件；Enter 发送，Shift+Enter 换行。
- 每次明确重发建立新消息编号和执行尝试，旧消息、回复、工具记录仍保留在原始版本。
- 会话标题旁的“会话版本”可以切回旧路径；版本切换本身不会启动模型，也不会清空底部输入框草稿。
- 已执行的文件修改、命令和其他外部操作不会因聊天分支自动撤销。
- 运行、收尾、待审批和结果未确认期间禁止重发。网络响应不明时保留原请求编号核对，不自动生成新键。

## Owner API

| 方法 | 作用 |
| --- | --- |
| `conversations.edit_preview` | 检查指定消息能否重发，返回 `allowed/reason/message/strategy/branch_id` |
| `conversations.resend` | 使用新 `id`、新 `idempotency_key` 和 `expected_revision` 编辑重发 |
| `conversations.branches` | 列出所有版本，原始版本固定在首位 |
| `conversations.branch.select` | 按 `branch_id` 与 `expected_revision` 切换版本 |

`conversations.get/list` 返回 `branch_id` 与 `branch_count`；`conversations.messages` 只返回当前版本路径，分页游标不能访问被排除的消息。

分支路径引用不可变 turn ID。`conversation_turns.context_json` 在调用 Agent 前保存实际的 resume/fork/new_context 意图，即使启动前失败也能保留截断边界。重复提交原请求只返回已有结果；使用原编号修改内容会触发幂等冲突。

## 原生上下文

- Codex：确认已安装 App Server 支持精确截断后，调用 `thread/fork` 的 `beforeTurnId`。禁止退化为恢复原 thread 后追加。
- Claude：执行节点上的打包 SDK helper 依据消息 UUID 创建原生分支。旧记录仅允许唯一的完整提示词哈希匹配；重复匹配会拒绝。附件或扩展上下文会让重建的提示词哈希与发送时不同，因此当本会话只有一个明确记录的原生 anchor 时，回退到该 anchor 的消息 UUID；存在多个无哈希匹配的 anchor 时仍拒绝。
- DSH：要求 SDK 明确声明 `sessionFork` 并支持 `session/fork`。旧 SDK 或原生拒绝会在提示词提交前返回明确错误。
- 替换上下文中的首条消息可以直接建立空上下文；保留 context_reset 和附件授权边界。
- 原生会话可能已经追加后续消息，因此重试未提交的旧消息时仍须检查全部版本中的同一 native ID，从第一个不应保留的执行之前截断。
- 切换版本和编辑重发先释放旧的闲置 runtime；保留的附件授权只来自有效上下文的前缀及本次附件。

## 新建独立会话分支（2026-11-01）

`conversations.fork` 保留所选消息及其回复；第一次发送时创建独立的原生会话，之后恢复子会话自己的 native ID。源会话后续新增的消息不会进入这个分支。创建分支本身不调用模型。

- 内部 `fork_from: { session_id, boundary: 'after' }` 表示保留所选整轮；省略 `boundary` 的编辑重发仍从所选输入之前切分。
- Codex 映射为 `thread/fork.lastTurnId`；Claude SDK 映射为 `forkSession.upToMessageId`，保留选中输入之后的回复及工具结果，截在下一个独立用户输入之前。
- DSH 映射为 `session/fork.afterTurn`，要求 SDK 声明 `sessionForkAfterTurn`。旧版 SDK 会明确报错，不会偷偷创建空上下文。本机 deepseek-harness SDK 已补齐该能力；远端需使用包含此能力的 SDK。
- `Conversation.native_fork_pending` 表示仍待创建原生子会话；永久的 `forked` 标记只描述来源，不再强制发送 `new_context: true`。已保存的分支意图在启动失败和重启后继续使用。
- 独立会话使用独立运行目录，后续续聊复用子会话目录。原 provider home/config 保持不变；来源只能是该分支实际继承的祖先历史。
- 只有用户明确选择新上下文才放弃继承。旧实现下已经成功创建空白原生上下文的分支继续使用其自身历史，不自动改写；需要原上下文时从源会话重新建立分支。

此轮验证使用合成会话及本地 SDK transcript，不向用户会话发送测试消息；各远端 CLI 的真实模型续聊未在本轮验证。

### 分支编号与会话树

`Conversation` 返回 `fork_parent_id`、`fork_root_id`；普通会话两个字段均为 `null`。列表按根会话归组，所有后代显示在根会话下的同一层；立即父会话仍独立保存，供原生上下文追溯使用。分组不从标题猜测。

默认命名遵循已核对的 Claude 本机发布代码：源标题没有 ` (fork)` 或 ` (fork N)` 后缀时追加 ` (fork)`；` (fork)` 变为 ` (fork 2)`；` (fork N)` 变为 ` (fork N+1)`。同源多次创建可以同名；数字不是全局唯一序号，也不是单独记录的树深度。用户改名后，下次按新的源标题派生；显式指定新分支标题则原样保留。

根会话标识持久保存在 `conversation_forks`，归档、删除及永久删除不改变已有分组身份。旧分支按祖先链迁移：只有精确匹配旧自动 `· 分支` 命名规则的标题才转换，已有自定义标题不改。主列表原有分页和归档/删除过滤保持不变。

## 验证记录

- 分支与重发用例 17 项、原生分支适配用例 9 项通过；补充的 3 项 anchor 回退用例通过（唯一 anchor、精确哈希优先、多个未匹配 anchor 拒绝）。
- 相邻会话、附件、审批续聊、回收站及常驻进程回归通过。
- Claude SDK 使用合成 transcript 验证精确截断和原记录不变，打包 helper 在无 node_modules 的隔离目录可运行。
- 隔离工作台已实际操作编辑、重发、切回原版本，并确认底部草稿保留；该环境主动阻断真实模型启动。
- 桌面端已打开编辑器并读取真实后端预检查。未用用户历史消息进行真实模型重发，远端各 CLI 的实机分支仍取决于其已安装版本。
