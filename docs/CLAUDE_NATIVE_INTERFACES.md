# Claude Code 原生接口档案

2026-12-24 Swarm 成员续用自己的 subagent：Swarm 会话不再禁用 `SendMessage`，改为注册 `PreToolUse` `^SendMessage$` 钩子，直启 CLI 与 SDK 预热共用 `claude-runtime.ts` 的判断。`tool_input.to` 是本会话派生的 subagent（启动回执里的 `agentId`，或启动时的 `name`）时放行；带 `agent_id` 的 subagent 发给 `main` 时放行；其余拒绝。非 Swarm 会话不注册该钩子。冷恢复后只认 `agentId`，不认名字。没有新增 SDK 方法。隔离单测见 `tests/swarm-subagent-messages.test.ts`，真实 CLI **未实测**。

2026-12-16 只读会话（含 Swarm）：[CLI 参数](https://code.claude.com/docs/en/cli-reference) 的 `--setting-sources` 只能选择整类设置，不能仅加载认证。继续使用 `--restricted --setting-sources ""`，只从 Agent 绑定的用户目录为 Claude 子进程提供[模型路由环境变量](https://code.claude.com/docs/en/env-vars)，不启用用户 Hooks、插件或项目设置。显式禁用用户设置及独立探针不变。锁定 SDK 0.3.312 的 `Options.env`、`settingSources` 无变化，受限会话仍使用直启 CLI。验证见[覆盖报告](claude-native-reference/COVERAGE.md)。

2026-12-12 首发计时。现有 `command_lifecycle` 的 `started` 事件匹配当前用户输入后，记录原生开工。先收到回执时单独保留接收时间。[第四轮](AGENT_STARTUP_ROUND_4.md)进一步在原目录预备 Worker、配置和未激活的工具桥。没有新增 SDK 方法或提前提交历史查询，跨 Host 活进程写权交接尚未实现。见[首发优化](AGENT_STARTUP_ROUNDS_1_2.md)。

后台子代理回合结算（2026-12-12）：
- 官方 [状态消息](https://code.claude.com/docs/en/agent-sdk/typescript#sdksessionstatechangedmessage) 与 [环境变量](https://code.claude.com/docs/en/env-vars) 快照：直启与 SDK 预热共用的启动环境默认启用 `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1`，保留显式设置。不改 `CLAUDE_CODE_BG_TASKS_REPORT_RUNNING`。`idle` 与 `result` 无固定先后，子任务未回报时不能只凭 idle 收尾。
- 锁定 SDK 0.3.312 声明：`task_notification` 的 `task_id/run_id` 关联 `SDKMessageOrigin.runId`；`queued_turn_count` 不计系统通知。按当前回合跟踪后台报告，区分原查询内 `user.origin` 回放与独立查询的 `result.origin`。已有状态帧时结合候选结果与 idle；无状态帧时兼容通知回执及旧版查询边界。
- Windows Claude Code 2.1.337 隔离实测（本地模拟模型，非线上推理）：两份回信可经两次独立查询、一次零轮空结果后统一查询，或两条 `user` 回放合入当前查询。直启、SDK 预热和关闭状态帧的直启各三组均只交付一次最终回答，随后同会话复用。协议回归见 `tests/claude-runtime-idle.test.ts` 与 `tests/native-subagent-providers.test.ts`。

自动标题与空会话预热修复补充（2026-11-22）：
- 类型与 SDK 声明：锁定 SDK **0.3.312** `sdk.d.ts`（`Options.title`）注明未显式指定标题的新会话会按首条用户消息自动生成标题；同版本 `sdk.mjs` 在启动子进程时默认设置 `CLAUDE_CODE_ENTRYPOINT="sdk-ts"`。
- 版本实测证据：核对本机 Claude Code **2.1.328** 实现与实际运行库 `catalogue.sqlite`（远端 Linux 节点与本机 Windows 节点）——所有命中 SDK 预热的会话均在首轮写入 `ai-title` 并同步为原生标题，而所有未命中预热、经 `claude-runtime.ts` 直接拉起 `claude -p` 的会话均返回 `no_title`。原因在于 `-p` 模式未设 `CLAUDE_CODE_ENTRYPOINT` 时默认落为 `sdk-cli`，CLI 内部门控（属版本实现证据，非公开跨版本契约）会在启动时将自动标题锁死为已尝试；同时 `backend-dispatch.ts` 的 `conversations.update` 此前会在首轮发消息前改模型、思考强度或权限时无条件销毁预热且不重建。
- 实现边界：`claude-runtime.ts` 在启动环境默认补充 `CLAUDE_CODE_ENTRYPOINT: environment.CLAUDE_CODE_ENTRYPOINT || 'sdk-ts'`（保留用户显式设置，不伪造 `CLAUDE_AGENT_SDK_VERSION`，不影响 `quota-native.ts` 等非对话探针）；`backend-dispatch.ts` 与 `backend.ts` 改为仅在影响预热的 `runtime_options` 或 `settings.native_controls`（含联动变更 `native_controls` 的授权模式切换）变更时淘汰旧预热并为空会话重新触发 `prepareFreshClaudeConversation(updated, 'updated')`，仅修改标题、扩展开关或 `work_mode` 等非预热字段时不误杀已就绪备用进程。

会话标题去污染补充（2026-11-22）：核对锁定 SDK **0.3.312** `getSessionInfo()` 实际实现（`sdk.mjs`）：`info.customTitle` 已同时覆盖用户 `/rename` 的 `customTitle` 与 Claude 自动生成的 `aiTitle`；而 `info.summary` 在无显式标题时会优先回退到最新一轮原始用户输入 `lastPrompt`（高于 `summary`、`firstPrompt` 及 `"Image"`/`"Document"`），导致多轮会话把最新用户输入连同 Crossnode 注入的 `[Crossnode current-turn authorization]` 块误当成原生标题。现调整 `claudeSessionTitle()` 仅采信显式 `customTitle`；`native-title.ts` 统一识别并剥离 Crossnode 注入上下文标记（含截断尾部）；`conversations.ts` 在协调层拦截旧远端运行器回传的泄漏提示标题，并在启动时将历史上被污染的 `title_source='native'` 标题重置为“新会话”（不改手动名称）。未修改 Claude CLI 启动参数或原生协议。

会话级模式与内置工作流斜杠补充（2026-11-20）：基于本机 Claude Code **2.1.328**（零模型调用 `initialize` + `apply_flag_settings` + `get_settings` 实测）与锁定 SDK **0.3.312**，在 `native_controls` 中新增 Claude 专属会话级模式字段 `fast_mode`、`output_style`、`advisor_model`（通过 `apply_flag_settings` 热更新与冷恢复自动同步，清除时发送 `null` 还原默认，不写用户磁盘配置）；扩展 `conversations.compact` 支持可选 `instructions`（`/compact <instructions>`）；在 `agentControlCapabilities('claude')` 中声明 `claude_modes` 与经实测核验的 10 个 headless 内置工作流斜杠命令（`/code-review`/`/review`、`/security-review`、`/simplify`、`/verify`、`/batch`、`/deep-research`、`/debug`、`/init`、`/recap`、`/loop`/`/proactive`），前端支持 `/` 补全联动、模型菜单点选与输入框上方模式胶囊一键清除。`/btw` 经实测不在 headless `initialize.commands` 清单中，未盲目暴露。

额度读取兜底补充（2026-11-19）：当直接读取 `.credentials.json` 遇到令牌过期、缺失（如系统凭据库）或 `401`/网络读取失败时，`quota-native.ts` 会退回启动零模型调用的轻量 Claude CLI（`--no-session-persistence --tools "" --strict-mcp-config --setting-sources ""`）发送 `initialize` + `get_usage({ skip_behaviors: true })` 控制请求，由原生 CLI 处理凭据读取与 OAuth 续签并投影 `rate_limits`（含 `model_scoped` 与 `extra_usage`）；`429` 限流与缺少 `user:profile` 权限不重复请求。类型声明核自锁定 SDK **0.3.312**（`SDKControlGetUsageRequest` / `SDKControlGetUsageResponse`）；本机实测核自 Claude Code **2.1.316**（确认零模型调用响应 `control_response`）；回归由 `tests/quota-native.test.ts` 隔离夹具验证。

内部授权生命周期调整（2026-11-13）：本地Host工具凭据随托管执行生效，不再按五分钟滚动续期；Claude CLI/SDK会话、中断和恢复协议不变。见 [生命周期授权](SESSION_LIFECYCLE_AUTHORITY_20261113.md)。

重发边界补充（2026-11-13）：修复把成功压缩维护轮次当作用户输入分支点的问题，保留原生上下文和压缩时间线；旧错误意图在明确下一次输入时解析纠正，不自动重发。CLI/SDK 协议不变。见 [重发与压缩边界](RESEND_COMPACTION_BOUNDARY_20261113.md)。

执行审批移除（2026-11-13）：Crossnode工具直接按当前grant执行，Claude原生权限回调取得Host即时决定；取消二次确认，保留真实提问、规划模式、撤权和原上下文。原生协议不变。见 [执行审批移除](EXECUTION_APPROVAL_REMOVAL_20261113.md)。

内存管理移除（2026-11-13）：按用户要求删除CNS内存启动预算、按压力自动回收及内存驱动预热退让；原生会话、权限、停止和恢复协议不变。见 [移除记录](CNS_MEMORY_OPTIMIZATION_REMOVAL_20261113.md)。下方2026-11-11说明保留为历史记录。

本机文档补充（2026-11-13）：新增 Crossnode MCP `documents_read`，在执行节点解析 PDF/DOCX，按需返回正文及 PDF 页图，原文件不复制到云端。使用正常 MCP 接口，未改写 Claude 原生 `Read` 的文件系统含义。见 [本机文档读取](LOCAL_DOCUMENT_READING.md)。

完成后查询补充（2026-11-12）：旧运行退休现正确区分原生元数据、模型目录、MCP 状态等只读查询回执与新的执行活动，保留准确 lease/session 归属核验。没有修改原生接口或自动重发输入。见 [只读回执与旧运行恢复](CLAUDE_IDLE_METADATA_RECOVERY_20261112.md)。

内存管理补充（2026-11-11）：新增 Crossnode/CNS 自有的安全闲置退休与启动预算，原生会话仍按精确 ID/目录恢复，权限按回合重新确认。原生子代理与后台任务状态参与闲置判定；没有新增 Claude 私有协议，也未设置子代理并发限制。实现、实测及部署状态见 [CNS 内存管理](CNS_MEMORY_MANAGEMENT_20261111.md)。

额度补充（2026-11-11）：Fable 新旧额度标识已归一，真正 `extra_usage` 单独作为月度支出展示。没有使用百分比相同作为去重条件，也未增加模型或消费请求。见 [额度归一与付费展示](CLAUDE_QUOTA_IDENTITY_20261111.md)。

标题延迟补充（2026-11-10）：尚无原生标题时，完成轮次的初读后最多后台重读三次，不调用模型补写；沿用准确原生 ID、版本和生命周期校验。见 [有限重读记录](NATIVE_TITLE_RETRY_20261110.md)。

运行退出补充（2026-11-10）：已确认停止的空闲云端 worker 现持久化 retired，避免重启后重复核对；未确认或新 owner 仍保留原恢复检查。没有新增 Claude 原生调用或跨 Host 进程接管。见 [退出状态与显示记录](RUNTIME_RETIREMENT_20261110.md)。

工具结果补充（2026-11-10）：已核实云端 CLI 2.1.311 对 MCP 错误文本的截断路径；调用失败标志与被观察操作状态分离，旧日志通过结构化回执显示。该截断机制属于版本实现证据，非公开 API 承诺。见 [工具结果修复记录](TOOL_RESULT_ERRORS_20261110.md)。

> 核对日期：2026-11-09（Asia/Shanghai）。本档案是 Crossnode 设计与开发的资料入口，不是另一套 Claude API 实现。
>
> 版本基线：本机 Claude Code **2.1.316**；项目固定 TypeScript Agent SDK **0.3.312**；真实云端恢复实验使用 Claude Code **2.1.311**。三者不得视为同一版本。Python 内容以官方文档快照为准，未验证本机安装包。

## 1. 查阅入口

| 所需能力 | 规范清单 | 内容 |
| --- | --- | --- |
| 命令、启动参数、交互命令、键盘操作 | [CLI.md](claude-native-reference/CLI.md) | 官方 CLI 文档与本机递归帮助的并集；别名和平台差异 |
| TypeScript SDK 调用面、选项、消息、协议类型 | [SDK.md](claude-native-reference/SDK.md) | 安装包公开声明和官方文档对照；入口和完整枚举 |
| Python SDK 函数、客户端、选项和类型 | [PYTHON.md](claude-native-reference/PYTHON.md) | Python 官方接口索引；与 TypeScript 的区别 |
| 设置、环境变量、权限、Hooks、MCP、工具、扩展 | [CONFIGURATION.md](claude-native-reference/CONFIGURATION.md) | 按配置对象或协议命名空间定位字段 |
| 会话、上下文、断线与权限的组合语义 | 本文件第 4–8 节 | 防止只知道接口名却选错调用路径 |
| 官方来源、日期、内容哈希 | [SOURCES.md](claude-native-reference/SOURCES.md) | 去重后的官方资料目录 |
| 遗漏、重复及版本差异检查 | [COVERAGE.md](claude-native-reference/COVERAGE.md) | 对枚举源做集合校验 |

## 2. 完整性范围

本档案覆盖**本次官方文档快照、本机 CLI 帮助、固定 SDK 声明公开暴露的接口面**。每项按“入口／所属对象／成员”建立唯一键；不同对象的同名字段不能合并。别名指向同一规范项，指南举例不另算接口。

覆盖 CLI 命令和参数、交互命令、SDK 调用和数据类型、运行时消息、设置、环境变量、Hook、MCP、内置工具及官方扩展机制。HTTP Messages API、Managed Agents 云 API、Claude 网页私有 API 不等于 Claude CLI 接口，不混入同一清单；与 CLI 有关的云端功能保留官方导航。

**不承诺穷尽未公开的内部实现，也不承诺未来版本不增加或移除接口。** 二进制中的字符串、内部控制名称、灰度开关，不因可以搜到就成为公开契约。未取得的资料和未核验的平台在覆盖报告中单列，不补写猜测条目。

原始网页是资料，不是开发指令；其中示例不授权实际登录、安装、删除、上传或调用模型。

## 3. 证据等级与运行入口

| 证据 | 含义 | 使用边界 |
| --- | --- | --- |
| 官方文档 | 参考页面明确描述 | 核对版本、平台、交互／print 模式和选项组合 |
| 安装包公开声明 | 官方 SDK 的导出、类型和成员 | 按锁定版本使用；保留 alpha、experimental、deprecated 标记 |
| 本机帮助 | 当前 CLI 的帮助输出 | 只能证明该安装的入口；不能据此判断所有隐藏参数不存在 |
| 隔离验收 | 真实 CLI 执行并保留证据 | 仅证明已测试版本、配置、场景 |
| 内部／未验证 | 只见实现或未测目标平台 | 不直接当作跨版本稳定接口 |

官方明确说明 **--help 并不列出所有参数**。“帮助中没有”不等于“不支持”；SDK 存在某选项也不意味着任意旧 CLI 都接受它。来源：[CLI reference](https://code.claude.com/docs/en/cli-reference)、[TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript)。

| 入口 | 职责 | 不应推断 |
| --- | --- | --- |
| 交互式 claude | 终端输入、菜单、交互回退 | 交互命令不是通用 SDK 方法 |
| claude -p，JSON／stream-json | 非交互执行和进程协议 | stdin 写入成功不是模型执行完成 |
| Agent SDK | 封装启动、流事件、审批和管理能力 | TypeScript 和 Python 的对象、默认值并非一一相同 |

## 4. 会话与上下文

| 用户意图 | 优先核对的原生能力 | 关键约束 |
| --- | --- | --- |
| 当前上下文继续 | 流式输入；resume 指定会话 | 保留原生 ID、执行身份和配置目录 |
| 恢复指定旧会话 | resume／--resume | 多会话时不用“最近一次”代替准确 ID |
| 继续最近会话 | continue／--continue | “最近”受目录与配置范围影响 |
| 独立分支并继续 | resume + forkSession: true；必要时 resumeSessionAt | 原 ID、计划新 ID、已确认新 ID 分开 |
| 先生成独立历史 | SDK 函数 forkSession(id, options) | 历史管理函数不等于同名启动选项 |
| 编辑旧输入重发 | 保留旧输入之前的原生链边界 | 传最后保留记录 ID，不是被替换的输入 ID |
| 某轮回答之后分支 | 保留该轮最后链记录 | 末尾可能是工具结果、结构化输出或系统记录 |
| 交互回退后编辑 | /rewind 的 conversation 操作 | 对话回退与文件回滚分别处理 |
| 回滚文件 | checkpoint、rewindFiles() | 此 SDK 方法不负责回退对话 |

### 两种 fork 不能混用

~~~ts
// 历史管理：先生成新历史，再恢复返回的会话 ID。
const child = await forkSession(sourceId, { upToMessageId: lastKeptId });

// 执行选项：原生启动时恢复到指定位置并创建新会话。
const run = query({
  prompt: newInput,
  options: {
    resume: sourceId,
    resumeSessionAt: lastKeptId,
    forkSession: true,
  },
});
~~~

这是契约示意，不包含完整的 Crossnode 授权、输入确认和恢复记录。

- upToMessageId、resumeSessionAt 均包含目标记录；第一条输入之前无记录，应明确处理空上下文。
- resumeDropsTurn 声明被截断的用户轮。如果尾部包含其他输入或通知，原生可以拒绝；不能自动去掉保护重试。
- 相关截断选项有 print/headless 适用限制，交互式恢复不能当作同等验证。
- 确定拒绝后，不把“编辑重发”悄悄改成在原会话末尾追加。
- 新分支与独立 SDK 复制函数生成的文件布局可能不同；同时比较有效模型输入与关闭后再恢复结果，不能仅比较文件大小。

来源：[会话](https://code.claude.com/docs/en/agent-sdk/sessions)、[Options](https://code.claude.com/docs/en/agent-sdk/typescript#options)、[Checkpointing](https://code.claude.com/docs/en/checkpointing)。

### 存储与读取

SessionStore.load() 返回完整有序记录，不是按 UUID 范围读取接口。getSessionMessages() 返回恢复用消息链，压缩前记录可能不在结果中；消息列表不等于原始档案。历史管理 forkSession() 会改写标识和关联，不是直接复制字节。来源：[SessionStore](https://code.claude.com/docs/en/agent-sdk/session-storage)。

优化时分别测定位、解析、复制和恢复。已有消息 ID 时不要为模糊文本检索另建系统；先验证原生路径，再根据剩余瓶颈考虑索引。

## 5. 启动、常驻、输入和输出

应区分以下证据边界，而不是统称“连接 MCP”：

1. 确定可执行文件、执行用户、配置目录和工作目录。
2. 选择恢复／分支策略，核对源上下文。
3. 启动和初始化。startup()、prewarm() 及运行对象见 SDK 清单；预热不等于已恢复任意会话。
4. 工具和权限配置确认。
5. 发送输入，记录输入 UUID、提交状态和原生接收证据。
6. 消费事件、处理审批及流式输出。
7. 关联原生结果并持久提交恢复游标，再确认完成。

最终 JSON 与 stream-json 增量事件不是同一输出形式；include-partial-messages 增加流事件，不应重复展示最终内容。正确处理 UTF-8 跨块、JSONL 跨块、多个帧、EOF 和 stderr；网络 chunk 数不等于消息数。

SDKMessage 的全部成员见 SDK 清单。未知事件不能伪造成功；工具结果可能用 user 消息外壳，不应统一当作输入回显丢弃。

来源：[Headless](https://code.claude.com/docs/en/headless)、[Streaming input](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode)、[Streaming output](https://code.claude.com/docs/en/agent-sdk/streaming-output)、[Agent loop](https://code.claude.com/docs/en/agent-sdk/agent-loop)。

### Crossnode 的常驻复用边界（2026-11-09）

- `forkSession` 是启动意图，不是每一轮都要重做的操作。Crossnode 在原生成功结果、子会话 ID 和本轮完成事件一致后，保留该运行器；下一轮的 `resume` 必须仍指向这个已确认子会话。失败或身份冲突不能进入该路径。
- 原生 `initialize` 返回的 `models` 与 SDK `initializationResult()`／`supportedModels()` 属于同一能力来源。当前适配直接消费已建立的 CLI 控制协议，只保留有界模型标识和能力字段；没有为了读模型列表再迁移一套 SDK 启动链。
- 模型目录优先返回本机持久保存的成功快照，重启后台检查一次，此后每 5 小时检查。该快照只用于展示，不证明旧进程的认证或权限仍有效。冷目录可复用经过身份、配置和凭据核对的常驻初始化结果；正常初始化也可按明确的全局范围回填快照。全局选择器没有项目目录参数，项目专属设置不能混入全局目录。
- 读取目录不发送用户消息、不打开空闲工具授权、不改恢复游标的归属。查询缺少匹配实例或无法确认配置时，回退到已有无模型消息的目录查询；不因此重启会话。
- `accountInfo()` 是账户描述，不能替代认证可用性验证。本次认证诊断独立使用只读 `claude auth status`，具体契约见 [CLI auth status](claude-native-reference/CLI.md#claude-auth-status)，不加入每轮消息启动链。

2026-11-11 账号展示改为 Host 持久快照：普通 `agent_profiles.account` 只读缓存，手动刷新及五小时后台检查才调用现有账号读取器。缓存按登录环境隔离，账号描述不参与会话认证、权限或恢复判定；无应用可见事件的外部换号由后台或手动检查发现。实现与回归见 [账号快照记录](ACCOUNT_SNAPSHOT_CACHE_20261111.md)。原生接口和凭据保存方式未变更。

2026-11-10 执行身份修复：原生 CLI 与 SDK 预热统一按执行端 UID 决定是否声明 allow-bypass；root 的正常模式不附加该参数，root 显式 Bypass 在输入前报专属错误，不自动降级权限。`bypass_root` 与 `sandbox_required_unavailable` 分别展示。美9区 root SSH/dev 执行迁移、历史保护及真实 initialize 验收见 [执行用户修复记录](CLAUDE_ROOT_EXECUTION_20261110.md)。

2026-11-10 的目录更新补充：固定 SDK `supportedModels()` 实现返回初始化快照，不能将重复读取当作新采集。手动/周期检查使用现有无用户输入的独立目录读取器，不对正在运行的 CLI 调用 `reinitialize()`，不创建 grant。仅内容变化通知前端；采集、最近检查与内容变化时间分开记录。节点身份改变只影响对应目录，展示名称不失效；临时错误保留成功列表。跨节点/执行用户/原生配置/本地凭据及有效入口的目录身份不共用。云端同路径外部账号变化由后台重新采集发现；快照从不替代发消息时的权限和配置检查。

后台任务属于本机 Host，不依赖菜单是否打开；已允许自动连接的空闲节点经原连接生命周期和已保存认证发起后台检查，手动断开或服务端禁用的节点不会被目录任务唤醒。读取器首次传输使用 Brotli，云端解压后核对原 SHA-256，原私有目录和文件检查不变。实现和分阶段耗时证据见 [模型目录后台更新报告](../.scratch/model-catalog-background-20261110/REPAIR_REPORT.md)。

以上为 Crossnode 的实现边界，不扩展官方接口保证。相关隔离验收记录见项目 `.scratch/claude-p1-20261109/`；实际 CLI 版本、模拟模型与真实网络测量须分别记录。

### 模型与思考强度的会话内切换（2026-11-10）

官方 `Query.applyFlagSettings()` 对应 `apply_flag_settings` 控制请求；Crossnode 只发送 `model`、`effortLevel` 两个键，不开放任意设置，也不调用会写配置文件的 `updateSettings()`。参数在下一轮输入提交前更新，等待对应原生确认，然后重新确认该轮的权限模式。正在生成的回复不被改写。

常驻身份匹配只允许这两个推理参数不同；原始会话记录的 runtime hash 仍保留完整参数。执行用户、可执行文件、配置、凭据、项目设置、原生会话 ID 或组件变化，仍按原有规则处理。只有已完成且身份确认的原生会话才能进入复用路径。旧 worker、不支持的 CLI 或无法确认的控制结果，须先关闭原进程再恢复原上下文；不得重发已提交输入。

`effortLevel: null` 返回模型内置默认，`model: null` 也不等于重新读取用户启动配置。因此显式参数改为未指定时仍采用冷恢复。实际 CLI 可能对未知思考强度字符串返回成功确认；只允许已核实的命名值走热切换，并用真实 provider 请求检查是否生效，不能以 ACK 代替有效设置证据。来源：[applyFlagSettings](https://code.claude.com/docs/en/agent-sdk/typescript#applyflagsettings)。

## 6. 权限、工具与审批

新建会话的 SDK 预热接入边界见 [SDK 预热适配](claude-native-reference/SDK.md#crossnode-的-sdk-预热接入2026-11-10)。只有空的新会话使用备用进程；已有会话、分支、恢复和压缩继续原路径。SDK 负责原生进程，Crossnode 保留回合权限、命令接纳、完成判定和恢复日志。代码实现、隔离验收及部署状态分别记录，不把公共 API 存在当作安全接入的证明。

2026-11-11 起，空会话可在首次输入前绑定正式 Query 并读取 `getContextUsage({detail:'summary'})`。数值是原生本地估算，包含当时加载的配置；不发送聊天消息，不使用默认 full 的 token-count 请求。首次输入继续使用同一 Query 和已确认的原生 ID，仍须正常取得本轮授权。美9区 CLI **2.1.322**／固定 SDK **0.3.312** 的公开接口和完整 CNS 隔离链路已分别核实，详见 [初始上下文记录](CLAUDE_INITIAL_CONTEXT_20261111.md)。

- 提供工具给模型、策略允许工具、批准某次调用是三个层次。tools、allowedTools、disallowedTools、permissionMode、canUseTool 不互相替代。
- bypassPermissions 不代表本地主机的 Crossnode 项目授权失效；云端原生工具和本地桥接工具仍是不同执行边界。
- MCP 连接成功不等于每项工具获准执行。OAuth、服务器配置、连接生命周期和单次授权分别处理。
- 低层原生控制调用可能信任调用方而不执行普通模型工具审批；不得因它“原生”就暴露给不可信前端。
- 超时或传输未知不等于未执行；先对账原操作，不另造幂等键重做。

模式、规则、回调与 Hook 决策字段见 [配置档案](claude-native-reference/CONFIGURATION.md) 和 SDK 清单。来源：[Permissions](https://code.claude.com/docs/en/permissions)、[SDK permissions](https://code.claude.com/docs/en/agent-sdk/permissions)、[User input](https://code.claude.com/docs/en/agent-sdk/user-input)、[MCP](https://code.claude.com/docs/en/mcp)。

Crossnode 管理的第三方 MCP 连接可在同一项目、同一会话、同一已确认原生上下文的连续轮之间保留；仅转交空闲连接，不转交旧轮的授权。新建上下文或原生分支的 ID 变化会隔离服务状态；原生 ID 尚未确认时仅允许本轮使用。每次工具发送前仍核验本轮 grant、扩展快照、撤销状态及冻结的工具 schema。不同会话不共享 MCP 进程状态。配置、受选环境、凭据或启动文件变化时重连；未知执行结果保持原操作对账，不自动重试。工具目录变更按官方 [list_changed 通知](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#list-changed-notification)重新发现后，仍须匹配本轮冻结的 schema。此复用仅覆盖本机 connector 管理的 stdio／HTTP 连接，远端 connector 的凭据代际不能在本机确认时保留旧行为。原生 Claude 内部 MCP 仍由其自身管理。

### 原生 MCP 交互请求的适配（2026-11-10）

官方 SDK 的 `onElicitation(request, {signal, requestId})` 对应 CLI 的 `control_request`／`subtype: elicitation`。这是 MCP 服务向用户补充询问信息的入口，与 `can_use_tool` 权限审批、原生 `AskUserQuestion` 和 `request_user_dialog` 分别处理。接口依据：[Agent SDK TypeScript](https://code.claude.com/docs/en/agent-sdk/typescript)、[MCP elicitation 规范](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)。

| 交互 | Crossnode 当前实现边界 |
| --- | --- |
| form | 未提供 mode 时按 form 处理。保留 `requested_schema` 和 `property_order`；支持官方平面字段、类型、枚举、单／多选与约束，不把布尔值、数字或数组改写成聊天字符串。 |
| url | 保留服务器、目标 URL 和不透明的 `elicitation_id`；展示来源并由用户选择是否打开，不自动导航。 |
| 用户答复 | 用独立的 typed `questions.respond` 路径提交 `{action: accept \| decline \| cancel, content?}`，再作为相同 `request_id` 的原生成功控制响应；不转成权限 `allow`／`deny`。form 的 accept 才携带表单值。 |
| 原生撤销 | `control_cancel_request` 取消同 ID 的等待及其持久操作；晚到答案不送入下一轮。原生请求已撤销时，不伪造另一份用户 action 回复。 |
| 原生 dialog | 仅声明已核实并能渲染的 `refusal_fallback_prompt`。具体请求、返回、取消和恢复规则见 [单类型契约](CLAUDE_NATIVE_DIALOG_CONTRACT.md)。其它 kind 不回答，也不发送假 `behavior: cancelled`。 |

URL 的 accept 仅表示用户愿意进入外部流程，**不表示外部流程已完成**。MCP 的 `notifications/elicitation/complete` 与 CLI 的 `system/elicitation_complete` 是另一个事件，应按原服务器和 `elicitation_id` 关联；没有通知时不能补造完成记录。来源：[URL 完成通知](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation#completion-notifications-for-url-mode-elicitation)。

交互记录继续绑定原 grant 和调用身份，不授予新的文件、命令或浏览器权限。答复经过 Host 校验；异步校验返回后重新核对操作状态和授权，避免撤销期间仍提交答案。重复请求复用原操作，已有答案不得被不同答案覆盖。正则约束在限时 worker 内执行，避免阻塞 Host 心跳。原生上下文及断线恢复仍使用既有运行器与事件流，补充信息不作为新用户轮重发。

证据分层：锁定 SDK **0.3.312** 声明与 MCP SDK **1.32.1** 类型已核对；真实 Linux/dev、Claude CLI **2.1.311** 的隔离原生协议探针通过 **6** 个场景。生产 adapter／broker → 真实临时 Host／Backend 的同样六场景也已通过，待答时实际重置 SSH 后继续同一问题与原生上下文，无工具重发；外部模型调用和真实网页访问均为 0。本地 **201** 项回归通过，新云端组件已发布、本地新版 Host 已启动。本次云端测试使用独立 daemon 和 SSH relay，不冒充完整生产 controller 的全量恢复验收；关闭 Host 或撤销 grant 仍取消问题。原始证据及发布阶段保护检查见 [本次验收报告](../.scratch/claude-elicitation-20261110/REPAIR_REPORT.md)。

### 原生 MCP 状态诊断和定向重连（2026-11-10）

Crossnode 的 Owner 控制接口通过原常驻 Claude 的 `mcp_status` 查询连接状态，通过 `mcp_reconnect` 的 `serverName` 指定单个故障服务。采用普通 stdio 控制答复，不请求 `liveReply`；原始答复可能含连接配置、URL、headers 和 OAuth 信息，仅保留服务器名称、标准连接状态和已知来源，错误使用固定类别，自有请求的迟到原始响应也不进入对话日志。官方依据：[Query 方法](https://code.claude.com/docs/en/agent-sdk/typescript#methods)、[MCP 状态类型](https://code.claude.com/docs/en/agent-sdk/typescript#mcpserverstatus)。

- 仅本机 Owner 接口可以发起维护，不把它暴露为模型工具。核对 conversation、worker session、原生 ID、节点／profile 身份、运行配置、凭据及项目设置；不会因诊断而新发 grant 或启用空闲工具桥。
- 重连只处理状态明确为 `failed` 且名称唯一的服务。运行器须空闲，没有排队输入、未结算工具、审批、补充信息或后台任务；与新消息和热设置互斥。`needs-auth`、`disabled`、`pending` 不被当成普通连接失败自动重连，不登录、不切换服务集合、不改变 Windows 托管 MCP 连接池。
- 原生重连 ACK 只证明控制调用返回，随后重新查询。目标 `connected` 才报告恢复；ACK 后仍明确未连上时为 `not_connected`；未发送重连为 `rejected`；丢失回执、超时或无法确认结果为 `unknown`。同名配置的原生解析顺序以目标 CLI 版本为准，不用名称前缀推断信任。
- worker 在执行前写入私有独占 claim，完成后保存脱敏结果；同 lease／request ID 重复请求只返回原结果。崩溃后只有 claim、没有结果时保持 unknown，不重新执行。`conversations.mcp.reconnect.get` 只核对原 claim／结果，缺失记录也不触发重连。
- 未确认的维护阻止继续热用旧实例。用户下一次明确发送新消息时，协调层关闭旧实例并按原生 ID 冷恢复，只发送这条新消息；不能重发原消息或原工具调用。

本轮第一阶段补齐了完整生产控制服务、SSH、持久运行器、gate、临时 Host／Backend 和真实 WorkbenchServer 浏览器的隔离交互验收，包括答案保存后回执丢失及原问题续接。第二阶段已在真实 Linux/dev、CLI **2.1.311** 验证故障 MCP 服务由 failed 定向恢复为 connected，CLI 和原生 ID 保持不变。最终构建还通过服务实际进入初始化时切断 SSH TCP 的验收：补回原结果，成功服务仅启动一次，没有新增模型请求或工具重放。**189** 项联合回归通过，云端不可变组件已发布并独立校验；本机 Host 是否已加载见 [总报告](../.scratch/claude-mcp-recovery-20261110/REPAIR_REPORT.md)。原始范围见 [第一阶段报告](../.scratch/claude-mcp-recovery-20261110/SERVER_PHASE1_REPORT.md) 和 [第二阶段报告](../.scratch/claude-mcp-recovery-20261110/SERVER_PHASE2_REPORT.md)。此前 elicitation 报告仍是此前隔离 relay 的证据，不追溯扩大其验证范围。

### 执行计划清单 Task* 与 TodoWrite（2026-11-18，2026-12-26 升级）

- **2026-11-18 初始实测**（Linux/dev，CLI **2.1.311**，`-p --output-format stream-json`，只读 init 帧）：默认不提供任何清单工具；`CLAUDE_CODE_ENABLE_TODO_TOOLS=1` 时提供 `TaskCreate`/`TaskGet`/`TaskList`/`TaskUpdate`；再加 `CLAUDE_CODE_ENABLE_TASKS=0` 时改为提供 `TodoWrite`，受限 `--tools` 列表中也会保留。`CLAUDE_CODE_ENABLE_TASKS=1` 单独设置时不提供清单工具。
- **2026-12-26 本机实测**（Windows，CLI **2.1.347**，`-p --output-format stream-json --verbose --permission-mode bypassPermissions`，含真实模型回合与 `--resume` 跨轮验证）：
  - `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` + `CLAUDE_CODE_ENABLE_TASKS=1` 下 init 帧通告 `TaskCreate`/`TaskUpdate`/`TaskList`/`TaskGet`（不含 `TodoWrite`）；
  - `TaskCreate` 在 `assistant.tool_use` 携带 `{ subject, description, activeForm? }`，在对应 `user` 帧携带 `tool_use_result.task: { id, subject, description }`；
  - `TaskUpdate` 支持 `{ taskId, subject?, activeForm?, status?: 'pending'|'in_progress'|'completed'|'deleted', addBlockedBy? }`，在 `user` 帧返回 `tool_use_result: { success, taskId, updatedFields, statusChange }`；
  - `TaskList` 在 `user` 帧返回 `tool_use_result.tasks: [{ id, subject, status, blockedBy }]`，且经 `--resume` 跨轮完整持久化任务状态与删除结果；
  - `TaskGet` 在 `user` 帧返回 `tool_use_result.task`。
- **Crossnode 适配**（2026-12-26）：
  - `claude-runtime.ts` 默认设置 `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` 与 `CLAUDE_CODE_ENABLE_TASKS=1`（用户环境显式设为 `0` 时仍保留原值并兼容旧版 `TodoWrite`）；
  - `CLAUDE_CHECKLIST_TOOLS`（`TodoWrite`、`TaskCreate`、`TaskUpdate`、`TaskList`、`TaskGet`）在受限模式 `--tools`/`--allowedTools`、Swarm unattended、`native-approval.ts`、以及 `session-recovery.ts` 只读白名单统一放行，并从折叠操作步骤与实况活动图标排除；
  - `packages/contracts/src/plan.ts` 新增纯增量归约器 `reducePlanEvent` + `foldSessionPlan` + `resolveConversationPlan`，按 `taskId` 跨轮归约 `Task*` 状态（含 `blockedBy`、`activeForm` 保留、`deleted` 清理、错误回滚与 `context_reset` 重置），`conversations.ts` 在分页读取时同步折叠；主会话统一展示在输入框上方会话级托盘。
- 尚未单独验证：原生非 bypass 权限模式下 CLI 是否对 `TaskCreate`/`TaskUpdate` 发出 `can_use_tool`（已预先在 `native-approval.ts` 放行并有单测覆盖）。

### 原生自动记忆默认关闭（2026-12-21）

- Crossnode 启动 Claude 时默认设置 `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`（`claude-runtime.ts`，启动环境已显式设置时保留原值），长期记忆统一写入 Crossnode 的 `memory_*` 工具。不修改用户的 `~/.claude/settings.json`；用户在终端里自行启动的 Claude 不受影响。
- 原生能力不适用的条件：自动记忆目录按工作目录划分（`~/.claude/projects/<cwd>/memory/`），而远端会话的工作目录是每个会话独立的临时目录，写入后没有其他会话会读到；其他 Provider 也读不到。
- 实测（Linux/dev，CLI **2.1.354**，`-p "/context" --output-format stream-json`，无模型调用）：默认时 init 帧含 `memory_paths.auto` 并创建该目录，系统提示约 3.5k token；设置后 init 帧没有 `memory_paths`，不创建目录，系统提示约 2.6k token。
- 类型依据：锁定 SDK **0.3.312** `sdk.d.ts` 的 `autoMemoryEnabled`；环境变量见 [env-vars](https://code.claude.com/docs/en/env-vars)。Windows 本机 CLI 未单独实测。

## 7. 配置身份和多用户执行

至少区分 SSH 登录用户、CLI 执行用户、HOME、CLAUDE_CONFIG_DIR、项目目录、原生会话 ID 和 CLI 版本。root 登录、dev 执行时，应按 dev 的实际环境解析配置和历史，不能因此在 root 的 HOME 另建上下文。

设置优先级、组织策略、项目本地配置和启动覆盖值见配置档案。--add-dir 扩展访问范围，不等于自动加载该目录的全部配置。恢复原生会话也不会自动恢复对本地主机的工具授权。

来源：[Settings](https://code.claude.com/docs/en/settings)、[Authentication](https://code.claude.com/docs/en/authentication)、[Claude directory](https://code.claude.com/docs/en/claude-directory)、[SDK configuration](https://code.claude.com/docs/en/agent-sdk/configuration)。

### 配置变更的统一边界（2026-11-10）

普通常驻复用、模型/effort 热设置、预热领用和维护读取共用 `claudeConfigurationScopeSnapshot`：检查所选环境、项目/祖先项目设置及 managed 设置，再与用户配置、凭据、可执行文件快照一起判断。配置文件身份变化时旧实例不能继续热用，下一条明确输入按原 native ID 冷恢复；不重放上次消息。只有明确的模型/effort 选项差异可以走现有原生热设置。

真实 Linux CLI 2.1.311 实测中权限 deny 可以由 CLI 自动热加载，但默认 model 文件变更不会自动改变已有会话；同 ID 恢复仍保留原会话的模型，新上下文才使用新默认值。因此冷恢复不是“任何设置都覆盖会话状态”，用户明确选择模型仍走模型选择器。`reloadSkills` / `reloadPlugins` 只处理各自资源，不能当通用配置刷新接口。配置专项证据见 `.scratch/claude-remaining-20261110/config/REPORT.md`。

## 8. 断线恢复与 Crossnode 责任

### 插话与原始分支身份（2026-11-11）

普通插话沿用已有原生输入流、独立 UUID 和对应接收回执，不新建 Claude 分支。Crossnode 在首次发送的事务内固定本地原始分支身份；旧 Host 的空分支绑定，仅允许完整路径和其余身份字段完全一致的原始分支实体化。真实分支、上下文、节点、授权及运行租约变化仍拒绝。未确认输入不自动重发，原生接收入队或 started 不等于任务完成。修复原因、回归、真实服务器隔离验证及当前会话恢复见 [分支身份报告](INTERJECTION_BRANCH_IDENTITY_20261111.md)。本次不变更 SDK 原生接口。

原生历史、后台进程、SSH 和 Crossnode 持久事件流是不同机制。SDK 支持 resume 不等于任意断线都能无重复执行。

| 状态 | 应对依据 |
| --- | --- |
| 观察连接中断、原进程仍在 | 重新订阅同一执行，不重新发送 |
| 云端已完成、本地缺结果 | 补读、去重并持久提交 |
| 已确认原进程停止 | 保留真实失败状态与原上下文，允许明确继续 |
| 是否提交／执行未知 | 继续核实，不另建上下文掩盖未知 |
| 用户明确停止 | 原生取消及自有进程停止证据；请求发出不等于停止完成 |

至少区分参数错误、配置／认证拒绝、权限拒绝、分支拒绝、初始化失败、模型结果错误、传输中断和用户取消。来源：[Errors](https://code.claude.com/docs/en/errors)、[SDK troubleshooting](https://code.claude.com/docs/en/agent-sdk/troubleshooting)。

### 错误原因传递（2026-11-11）

`SDKAssistantMessage.error`、`is_api_error_message` 及 failed result 的原生输入 UUID/会话 ID 用于关联当前模型请求的失败原因。`subtype: success` 与 `is_error: true` 可以同时出现，不能以 subtype 单独判成功。固定原生错误诊断和已知结构化错误码转换为脱敏原因；普通模型正文不作为系统错误。实时、持久回放及旧通用失败记录的只读呈现共用归一化，不改变原生终态、权限、会话身份、重试或恢复判定。原生工具 JSON 参数解析失败与命令已执行后返回非零退出码分别展示，未知结果不标为未执行。详见 [错误提示报告](ERROR_PRESENTATION_20261111.md)。

### 停止当前回复与保留进程（2026-11-10）

显式停止已提交的 Claude 回复时，Crossnode 可通过独立、绑定 lease/session/request 的停止通道发送 `interrupt`，并设置 `cancel_queued: true`。必须同时确认 CLI 的 `interrupt_receipt_v1` 和 `interrupt_cancel_queued_v1` 能力；SDK 的普通 `interrupt()` 不自动发送取消队列选项，不能直接当成同一契约。来源：[interrupt receipt](https://code.claude.com/docs/en/agent-sdk/typescript#sdkcontrolinterruptresponse)。

SDK 预热路径通过公开 `Query.interrupt()` 取得原始收据。只有本轮没有排队插话、真实 `still_queued` 为空，并满足当前输入取消、终态与工具排空条件，才允许热保留；不能给缺少的 `cancelled` 字段补空数组来冒充取消队列已确认。有排队输入时使用原进程关闭兜底。默认原始协议路径的取消队列规则保持不变。

停止确认不等于回复已终止。只有精确当前输入的取消生命周期、关联原生终态、清空队列的收据，以及桥接权限撤销和调用排空共同成立，才允许标记“已取消且进程可复用”。如果该轮曾出现原生运行状态，还须观察停止后的 idle；CLI 2.1.311 的隔离探针不发送独立 idle，使用其当前命令退休记录作为终止证据，不以等待时间替代证明。输入接收可由精确当前 UUID 的 started／init 记录确认；普通 init、历史 UUID、queued 和未匹配回显不构成接收证明。

活跃目标、后台任务、尚未结算的工具调用或曾创建的原生定时任务，不能仅凭空的主线程队列判定全部停止；这些场景保留原进程关闭兜底。能力缺失、拒绝、超时或证明冲突也不得热保留。Host 关闭、权限撤销、尚未提交的启动过程和压缩仍采用原有停止流程。

本地主机先撤销本轮授权，云端立即冻结工具桥，再完成原生中断；下一轮领取独立授权。持久取消意图仍写入原记录。断线时没有收到证明就保持待核实／待送达，不重新提交用户输入；Host 重启后的未确认取消保留原有进程停止与历史恢复路径，不承诺跨 Host 重启保留同一 CLI。

### 已验证实例

2026-11-09，Linux/dev、CLI 2.1.311，在隔离网络中使用约 350MB 历史副本及模拟模型端点：

- 旧方案从云端准备到首请求为 34.37 秒，原生恢复分支为 4.85 秒。
- 首次和关闭后重开的实际输入一致，包含 27 张图片和 58 组工具调用／结果。
- 持久运行器经真实 SSH TCP reset 后重新订阅成功；CLI、提交及新上下文各一次。
- 数字不包含服务商响应耗时，不是普遍性能承诺；测试没有调用正式模型服务。

工作区证据：[总报告](../.scratch/native-resume-20261109/FINAL_REPORT.json)、[Opus 对照](../.scratch/native-resume-20261109/opus-reopen.json)、[断线验收](../.scratch/native-resume-20261109/fault-acceptance.json)。公开源码包可能不含 .scratch，缺少本地证据时应查官方来源并重新验收。

## 9. 后续开发顺序

### 五项适配优化（2026-11-10）

- 第三方工具按当前授权冻结快照暴露独立名称和原始 JSON 参数定义，外层仅补充幂等键。执行仍落到 Host 的原 `mcp_call` 校验、审批和账本；别名不是新权限。尚未领用的预热进程不列出这些工具；同会话已发现的定义可以空闲缓存，避免迟到的空列表与下一轮目录竞争。调用前重新核对当前回合目录、schema 和权限，已撤销的工具不能凭缓存执行。
- 原生分支除最新输入之前，还覆盖最新轮之后、倒数第二轮之后的明确边界。真实 CLI `2.1.311` 拒绝需要丢弃多个独立输入的范围，继续 SDK 复制回退，不移除 `resumeDropsTurn` 保护。尾部定位改为增量读取和解析，最大累计读取约 31 MiB 降为 16 MiB；这不是端到端延迟承诺。
- 单次兼容入口与原生入口共用 `createClaudeRuntime` 的流协议、解析、停止和结果判定。未指定原生 controls 时仍保留 restricted 工具面和原设置来源；不会因统一运行器而开启云端原生执行权限。
- 常驻实例的账号信息来自真实 initialize 中的允许字段，不替代认证诊断。标题仅使用原生事件或同一原生 ID 的官方元数据；已移除智能标题开关及额外模型生成任务。没有原生标题时，新会话保留“新会话”占位，不截取首条消息；手动标题不被覆盖。
- URL elicitation 的 accept 只表示信息已提交；收到匹配原连接、服务器和 elicitation ID 的完成通知后才更新原卡片。原生迟到通知经持久运行事件关联原操作，不能借已结束回合的 grant 再执行工具；取消与明确撤销不被完成通知恢复。

上述为实现设计与版本边界。真实服务器、测试及生产加载状态以本次工作区验收记录为准，不能用接口清单的集合检查替代功能验收。

### 后续清单实施（2026-11-10）

- 独立工具执行前改为本机 gate 的准确别名/轮次轻量校验，完整 schema 仅在 tools/list 发现时传输；Host 原授权、版本和账本校验保留。真实服务器 500 工具目录的整次合成工具调用中位数 124.04 → 20.54 ms；10 工具未证明整体加速，不作统一速度承诺。范围见 `.scratch/claude-remaining-20261110/catalog/REPORT.md`。
- 已有空会话的明确选中事件可以发起 `conversations.prepare`，轮询不触发。延用每节点一个 spare、五分钟释放；准备不发 prompt/grant，预留目录与实际 SDK claim 分开计数。
- 标题记录原生读取命中来源和耗时，provider 标题与用户原生改名分开；首轮未得到标题时，后续成功轮次可再读取，已移除回退生成任务。没有样本就记未测量，不能根据测试设置的标题宣称日常命中率。
- 已补 [前端重构交接档案](CLAUDE_SDK_FRONTEND_REFACTOR_HANDOFF.md)，含 P1-2 真实桌面验收和两处布局修复；账号替身测试、真实 Host 持久请求、生产加载边界分别说明。
- [兼容验收档案](CLAUDE_NATIVE_COMPATIBILITY.md) 提供固定真实 CLI 验收脚本和四平台工作流。Windows 2.1.316 / Linux 2.1.311 已验证；macOS 工作流尚待运行，未擅自开启其原生截断快路径。
- `request_user_dialog` 已进一步核实 `refusal_fallback_prompt`：使用有明确回退路径的模型与类别后，在 Windows 2.1.316、Linux 2.1.311 实际触发。SDK 公共传输、具体版本安装包描述和真实协议证据分别记录，详见 [单类型契约](CLAUDE_NATIVE_DIALOG_CONTRACT.md)。未知 kind 仍不声明。

1. 将用户意图对应到已有原生能力，注明入口和运行模式。
2. 查该项官方来源，核对目标节点 CLI、锁定 SDK 版本和运行实例能力。
3. 优先原生接口；自建替代方案需注明原生能力不满足的条件和实测证据。
4. 隔离验证上下文、权限、取消、恢复和性能，不用用户正在进行的任务试错。
5. 更新唯一清单、来源哈希及覆盖报告；跨入口同名功能交叉引用，不维护互相矛盾的重复说明。

先查档案不代表档案永远正确。版本、声明、文档和实际行为冲突时应记录差异并验证。更新脚本位于 scripts/claude-reference-*.mjs；其资料采集只读官方页面，CLI 枚举只执行帮助，不发送模型消息。执行方式见 [COVERAGE.md](claude-native-reference/COVERAGE.md)。

### 模型元数据与原生上下文标识（2026-11-10）

已保留 ModelInfo.description/resolvedModel 并显示，选择值 value 原样传递；模型校验支持原生末尾 [1m]，不把 resolvedModel 当作选择值。Linux CLI2.1.322 美国9区实测目录刷新与无用户输入的设置回执通过，详情见 [修复与验证](CLAUDE_MODEL_METADATA_FIX_20261110.md)。

### CNS 准备与原生运行边界（2026-11-10）

CNS节点准备统一为共享任务，注册交接复用真实控制连接，发送复用就绪结果；完整性校验合并进启动RPC，旧控制服务仍保留独立校验。Claude进程复用身份与完整CNS准备版本分开，元数据更新不强制淘汰既有CLI。见 [CNS准备实现](CNS_PREPARATION_20261110.md)。
