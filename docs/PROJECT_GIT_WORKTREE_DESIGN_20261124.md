# Crossnode 项目、Git 与会话工作树设计

2026-11-24 · 产品与后端实施方案 · 适用于本地项目、同机 Agent，以及云端 Agent 操作本地项目。

**核心决定是把工作目录变成会话的一部分。** 日常聊天默认在当前目录继续。需要两个 Agent 独立写代码时，从会话旁边选择「在独立工作树开发」，Crossnode 在项目所在机器上分配目录、生成分支并绑定授权。结束时，用户能看到相对起点的完整变化，选择带回文件、合并分支或保留现场。每一步都可以从断线和应用重启中恢复。

这解决了当前产品中间断开的一步。今天在「环境 → 工作区」已经能创建真 worktree，但创建对话和任务时没有工作树参数。对话里看见的变更卡片记录本轮操作，仓库状态还要覆盖用户在编辑器、终端及其他会话里做的改动。这两份信息都应保留。[现有工作区](../packages/coordinator/src/workspaces.ts) · [对话契约](../packages/coordinator/src/conversation-contracts.ts) · [任务契约](../packages/coordinator/src/contracts.ts) · [变更卡片](../packages/workbench/src/ui-changes-card.tsx)

## 1. 用户实际怎样使用

| 用户操作 | Crossnode 应有的行为 |
|---|---|
| 打开已有项目，发一条普通消息 | 项目标题显示当前分支或 detached 状态。默认使用原目录，首次展示仓库状态可异步完成。普通文件夹和还没有首个提交的仓库都能直接聊天和编辑。 |
| 从当前会话并行处理另一个功能 | 「新建会话」旁提供「在独立工作树开发」。默认从发起位置的本地 `HEAD` 创建可辨识的任务分支，自动选目录。父会话仍指向原工作树。创建动作不需要输入路径、分支前缀或并发数。 |
| 同一团队派两个开发任务 | 由任务的显式开发角色及可写授权决定。可隔离的独立开发任务各用一个工作树。审查角色可只读查看指定工作树；可能写入构建产物的测试任务取得同树写租约，或从已固定的候选提交另开验证树。角色本身不能增加权限。 |
| 当前目录已有未提交改动 | 创建面板直接显示「从已提交版本开始」和「带入选中的本地改动」，列出可能缺失的文件。默认从提交开始。跨会话交接若明确依赖未提交内容，必须选择快照或继续在原树上串行工作。 |
| 云端 Linux Agent 操作 Windows 项目 | 会话标题同时显示 `代码 · Windows / feature/login` 与 `Agent · Linux 节点`。文件、Git 和项目验证在获授权的项目机器及工作树运行；远端运行目录继续存放原生会话和 worker 所需内容。 |
| 已有外部 worktree 或功能分支 | 从本仓库发现的工作树列表选取，经本地所有者确认后绑定。分支已在别处检出时直接显示对应目录和占用者。可选择已有树、只读加入或从同一提交新开分支。 |
| 完成工作或关闭聊天 | 会话结果页展示改动文件、提交、目标分支、冲突和验证证据。提供「带回选中文件」「合并已提交分支」「保留工作树」。归档只改变会话可见性。清理拥有独立条件与回执。 |

项目页只展示每个项目的路径、当前分支、修改摘要、活动工作树数。进入项目后，「代码」页签提供变更、工作树、分支和最近提交。会话顶部常驻工作位置，点击可查看真实路径、基线提交、已有写入者和打开目录入口。首次创建只展示有意义的选项；路径、高级基线、旧环境页的管理入口继续可用。对话历史分叉和代码工作树分别命名；回退一轮聊天不会移动 Git HEAD。[现有项目页](../packages/workbench/src/view-projects.tsx) · [现有工作区界面](../packages/workbench/src/view-lab.tsx) · [对话分支入口](../packages/coordinator/src/conversation-contracts.ts)

## 2. 四个产品中值得采用的设计

| 产品与证据 | 可核对的做法 | Crossnode 的取舍 |
|---|---|---|
| Claude Code CLI · 官方文档 | `--worktree` 同时完成检出和启动，可给子 Agent 隔离工作树。交互退出时检查未跟踪文件、未提交内容、新提交及其他使用者，再决定保留或清理。[Claude Code 工作树](https://code.claude.com/docs/en/worktrees) | 把隔离放在发起会话的位置。由项目 Host 验证清理条件，覆盖会话之外的终端、服务和远端待恢复任务。 |
| Codex 应用 · 官方文档 | Worktree 模式从选定分支的提交开始，初始为 detached HEAD，可在当地建分支。Local/Worktree 的 Handoff 同时处理会话和代码；应用也有托管树回收与恢复机制。[Codex 工作树](https://learn.chatgpt.com/docs/environments/git-worktrees) | 借用清晰的工作位置和交接动作。Crossnode 的新开发树默认有具名分支，让跨节点中断后的提交仍有稳定引用。首版通过新会话交接工作，已有原生会话始终保留原目录身份。 |
| Google Antigravity App / CLI · 官方文档 | App 的新对话可选 Local 或 New worktree，在项目内各个活动 Git checkout 建独立树。非 Git 目录沿用原目录；部分布局不显示选择器。CLI 的 `/fork` 复制对话历史并保留原工作区。Google 也公开修复过删除对话或终止子 Agent 后留下孤立 worktree 的问题。[App 项目](https://antigravity.google/docs/projects#worktree-selection-local-vs-new-worktree) · [CLI 对话](https://antigravity.google/docs/cli/conversations/#branching-with-fork) · [CLI 发布记录](https://antigravity.google/docs/changelog?tab=cli#rel-cli-1.1.26) | 在新对话处选择工作位置。凡目录无法隔离，界面标出它的实际写入位置。Crossnode 目前一个项目登记一个根，首版只给这个根建树；团队成员退出时按仍在使用的资源核对归属。 |
| T3 Code · 固定提交公开源码 | Thread 记录 `projectId`、`branch`、`worktreePath`，另存原生 provider thread 身份。`thread.merge_back` 转移对话上下文；GitHub PR 合入走独立操作。删除 thread 前检查其他 thread 是否共享该树，核对失败时保留。[Thread 建立](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/apps/server/src/orchestration-v2/Orchestrator.ts#L4060-L4073) · [上下文交接](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/apps/server/src/orchestration-v2/Orchestrator.ts#L6252-L6301) · [共享树清理](https://github.com/pingdotgg/t3code/blob/f1e390665a119c59ca01492713fa161a5e07200b/apps/web/src/hooks/useThreadActions.ts#L530-L685) | 将代码位置持久绑定到会话。分别操作上下文交接、本地代码合入、远端 PR 和工作树清理，向用户返回各自的结果。共享树由活跃引用共同保护。 |

前三行取自各产品公开文档，T3 取自固定提交的静态实现。Crossnode 的特殊约束在于，工作树归项目机器所有，原生会话可能归另一台机器所有。产品参考决定交互，授权与恢复必须遵守本地 Host 和 CNS 已有协议。

## 3. 后端沿用现有 Host，补上 checkout 身份

继续使用一个项目 Host、一个监听端点、一套操作库和审批流。把每次需要路径的请求解析成不可变的执行上下文，内含 `project_id`、`checkout_id`、`checkout_generation`、已校验的 `Files` 和该次授权。项目级资源继续由现有 Host 持有，同一 Host 上可以并行处理工作树 A 和 B。**禁止为了执行一次请求临时改写 `host.files`**；这是异步并发时最容易把 B 的操作发往 A 的地方。已有 Host 打开时会把主目录身份绑定到状态库，并验证 `grant.workspace_id === config.workspace.id`，这个约束可继续使用。[Host 初始化](../packages/p0-host/src/host.ts) · [目录身份检查](../packages/p0-host/src/files.ts) · [项目分发与授权签发](../packages/coordinator/src/backend-dispatch-project.ts)

| 身份 | 存储与约束 |
|---|---|
| `project_id` | 沿用项目、会话目录、审批和授权的归属。旧协议里的 `grant.workspace_id` 继续表示项目 ID，新增 `checkout_id` 明确表示一次检出的目录。 |
| 仓库与 checkout | 扩展现有 `workspaces` 表。给主目录也提供稳定 checkout 身份。记录项目归属、`kind`（主目录、托管树、外部树）、基线 OID、创建时完整分支 ref、路径、目录身份、每个 worktree 的 Git 管理目录身份及共享 common-dir 身份。引用名和路径可变，用它们显示和核对，单独一项都不足以证明所有权。非 Git 项目只有主目录绑定。 |
| 对话、任务和回合 | 对话保存选定 checkout；任务在派发前固定目标。每个已接受回合保存不可变的 checkout ID 和代次。团队、协作胶囊、个人对话、手动 `sessions.start` 都走同一解析入口。允许多个审查回合指向同一 checkout。跨树交接生成新绑定并记录来源会话、任务、提交和验证证据。 |
| `checkout_generation` | 只在核实迁移或重新绑定目录身份时改变。普通文件编辑、Git 提交和刷新只更新状态快照。外部换分支单独更新 HEAD/ref 状态，暂停对旧目标的待执行写入并提示核对。 |
| 准入与写租约 | 全局调度器管理模型执行名额；本地写租约管理一个 checkout 的修改权。写租约键使用项目机器上的物理 checkout 身份，防止不同项目登记别名后各发一个写租约。一个独立开发任务在其活动写入期间持有租约，读者可并行。 |

**绑定进入每个真正会影响代码的位置。** 文件读写、Git 状态、命令 `cwd` 与沙箱根、终端、服务、验证、制品导入、规则发现、浏览器文件预览都从同一上下文拿根目录。制品和历史操作的归属落到源 checkout；项目所有者可以聚合查看，Agent 只能通过原授权引用。注册命令的绝对参数、外部构建目录、端口和写入范围要保留其已有冲突检查，工作树分开也不能假定共享资源独立。未知写入范围或 full-access 原生命令明确标注其真实能力，工作树提供目录隔离，OS 权限由现有模式决定。[命令冲突和沙箱根](../packages/p0-host/src/host.ts) · [服务](../packages/coordinator/src/services.ts) · [终端与文件预览](../packages/coordinator/src/task-browsers.ts) · [验证](../packages/coordinator/src/verifications.ts)

**授权必须在项目机闭合。** Coordinator 以已选对话和已登记工作树生成 grant。P0 Host 依据认证后的 grant 从可信本地目录登记中解析 checkout，调用方只能传相对路径。管理界面的本地所有者操作也显式选择目标。grant、预览后的审批、文件版本条件、工具回执 scope、备份和恢复操作都包含 checkout 身份。批准 A 下的 `src/app.ts` 无法写到 B 的同名文件。读历史回执按原 scope 找回。只在登记、重新打开和实际敏感操作时校验必要的物理身份，无需每次文件读取启动 Git。[Host 操作与批准](../packages/p0-host/src/host.ts) · [分块回执身份](../packages/p0-host/src/durable-tool-receipts.ts) · [既有工具契约](../packages/contracts/src/index.ts)

**本地与跨节点走同一套代码绑定。** 本地 Agent 的一次性启动和常驻 worker 都要取得选定 checkout 作为 `native_cwd`；常驻复用键、恢复及权限比较加入绑定身份。云端 Agent 的 `native_cwd` 继续是该用户在 Linux 上的运行目录，本地工具走原桥接和 grant。SSH、CNS、运行时独占、DSH home、账号与工具凭据沿用各自归属。两个 Windows 工作树无需两套 CNS，也无需把仓库、`.git` 或 Git 凭据复制到云端。[一次性本地启动](../packages/coordinator/src/sessions.ts) · [常驻运行目录](../packages/coordinator/src/conversation-runtimes.ts) · [团队启动](../packages/coordinator/src/team-service.ts)

### 写租约、取消与重连

- 创建聊天本身不占执行名额，也不占写租约。发起可写任务时记录预期 checkout；排队期间不签发可用写凭证。准入器在同一次调度选择中检查节点资源及 checkout 可用性，以短 SQLite 事务认领租约，失败就让出候选位置，继续挑选其他可运行任务。工作树未准备好、等同树写入者、等节点 CPU 分别展示原因。不要让等待目录的任务拿着全局最后一个名额。
- 所有 Crossnode 受控写入在开始产生副作用时验证租约的 owner 和代次。租约覆盖仍在执行的命令、待执行批准和后台可能写入的子进程。用户关闭窗口、SSH 断开或等待超时不能证明写入停止。先撤销旧授权并核对原操作、worker 和进程，确定终止后释放，或按现行恢复协议继续观察。编辑器等外部写入仍以文件版本与 Git 重新检查发现。
- 独立创建工作树属于本地准备，按仓库串行执行会更改 worktree 注册信息的短操作；大仓库检出放入可观测的后台任务。准备中的任务可取消且不占模型名额。取消发生在 Git 已经创建目录之后，认领回原意图，标出可保留或可清理的树。CNS 恢复时将 checkout 绑定加入本地 `durableBinding`，按原 owner、lease、cursor、原生会话观察。工具授权仍按现行生命周期重新获得；旧目录失踪时允许查看历史与停止，在重新核对前暂停代码写入。[调度器](../packages/coordinator/src/execution-scheduler.ts) · [持久回合与绑定](../packages/coordinator/src/sessions.ts)

## 4. Git 操作和脏工作区的具体语义

### 建树与仓库范围

从用户选中的本地 ref 解析到确定的 commit OID，没选时用发起 checkout 的当前 HEAD。将其作为 `base_oid` 写入意图。托管树默认放在与项目和私有状态目录互不包含、通过平台路径校验的目录内；第一次可选位置，之后自动分配。分支采用 `crossnode/<可读任务名>-<短唯一标识>`，以 Git 自身的 ref 校验及互斥为准。分支名碰撞时不覆盖，外部分支已检出时不强占。显示外部 worktree 来自 Git 的 `worktree list --porcelain -z`；登记外部树需要本地所有者核实路径。外部树默认只供使用，由原所有者负责删除。[现有建树实现](../packages/coordinator/src/workspaces.ts) · [Git worktree 文档](https://git-scm.com/docs/git-worktree)

登记仓库子目录时保留相对前缀，文件工具和状态展示都限定在授权子树。完整 checkout、操作共享 refs、提交整个 index 或合并可能触及同仓库其他项目，需要单独的仓库所有者授权。未获得授权时，子目录已有的状态、差异、当前目录工作继续可用；界面说明为什么无法建树。即使获得仓库管理权，新树给 Agent 开放的代码根仍为该树中的同一子目录。工作站自身是实例如此：本次核对的项目在 `D:/PythonCode/Agent/work`，Git 顶层在上一层。其唯一开发目录约定继续有效，实施与压测使用临时仓库。[项目范围规则](../AGENTS.md) · [现有受限 Git 查询](../packages/p0-host/src/git.ts)

无 Git、无初始提交、仓库离线、外置盘移除等均有可理解的状态。创建工作树只使用本地已具备的对象，部分克隆缺对象时明确请求获取；没有隐式 fetch。LFS、自定义 filters、子模块、稀疏检出、嵌套仓库和平台不支持的链接按动作检测能力。首版保留现有自动检出的 filter 限制，列出手工准备并登记已有树的路径。仓库里的 hooks、过滤器和合并驱动可能运行程序；受托管路径沿用现有受限执行设置，确实需要项目自定义行为时由所有者显式信任。在不支持的情况下给出操作级原因，不替用户静默换工作位置。

### 从当前未提交内容开始

建树默认只用 `base_oid`。若选择带入改动，本地预览区分别展示 staged、unstaged、untracked、删除，ignored 默认不选。首版定义为「带入选中文件此刻在磁盘上的版本」；同一文件既有暂存又有未暂存内容时展示这个规则。只存在于 index 的独立版本须显式选择该版本或保留在原目录。记录源文件原始哈希、编码/模式或不存在，以及目标建立时的基线。前后不一致就重读相关文件，永不修改源目录的文件或 index。所选 `.env` 等忽略文件若产品允许带入，只在单独知情选择后本地复制，并从默认提交清单排除。

保存与 checkout 关联的初始覆盖清单。把「相对 Git 起点的总改动」和「相对带入现场的后续改动」都可查，默认交付后者。只带入但未被 Agent 修改的用户草稿不算 Agent 成果。带入后又修改同一行时，以被带入的版本为三方比较基线。若用户选择按 Git 分支提交全部内容，预览应指出其中包含初始带入的文件。运行中的任务依赖另一工作树的未提交成果时，用选定快照或任务交接传递，避免参与者看到不同的基线。

### 日常 Git 与交付

| 动作 | 行为与数据完整性条件 |
|---|---|
| 状态、差异、历史 | 工作树状态区分 staged/unstaged/untracked/conflicted。按需显示分支、detached、相对本地已知 upstream 的 ahead/behind，附最近获取时间。支持查看工作树与 index、index 与 HEAD、当前与任务基线三种差异。文件列表与按页历史先返回，点开再读补丁和二进制元信息。 |
| 暂存、撤销暂存、提交 | 默认展示选中的路径和两侧状态。暂存/撤销只操作明确选择的 index 项；已有用户暂存项始终可见。提交使用预览过的 index tree 和预期 HEAD，二次核验二者；显示将纳入的全部路径。已有其他人的 staged 内容时允许回到选择界面，不暗中提交全仓库。子目录项目受前述仓库级授权约束。提交身份与签名来自项目机用户认可的 Git 配置，不使用模型或节点账户冒名提交。 |
| **带回文件** | 从基线、源、目标计算三方结果。源相对基线未变就跳过；两边相同视为已带回；目标未变采用源结果；双方都改时，普通文本可生成三方合并预览，无法自动合并则保留双方。可单独选文件。新增、修改和删除走 Host 既有条件写入/删除与备份恢复；重命名绑定旧、新两端的预期状态，首版不支持的二进制、模式或特殊项逐项显示，并提供分支合并通路。执行前核对显示过的计划。不会替用户更新目标 index。 |
| **合并已提交分支** | 展示源、目标完整 ref 和对应 OID、工作区未提交清单、目标 index 与工作树状态。未提交的源文件保留并提示。目标为当前已检出的干净分支，ahead 时优先快进，分叉时采用 Git 三方合并。可用 `merge-tree --write-tree` 预演冲突，它可能写入 Git objects，但不移动 ref、index 和工作树。确认后在目标 checkout 通过正常 Git 操作推进，重新校验源和目标 OID、index、未跟踪及忽略文件覆盖风险。发现并发修改则重新预览。出现真实合并冲突时持久记录 merge 状态，提供打开冲突、继续或经确认中止。目标在其他 checkout 时定位那一处，禁止绕过其工作树直接推进已检出 ref。[Git merge-tree](https://git-scm.com/docs/git-merge-tree) |
| 切换或创建分支 | 可在空闲且状态核实的 checkout 执行。活跃写回合和待核对操作存在时，可选择另建树。分支切换导致编辑器或 Agent 上下文过期时，历史仍可审查，继续开发须确认新的代码起点。 |
| Fetch、推送、PR | 单独动作。项目机复用用户已有 Git/托管服务认证，明确显示 remote、目标 ref、将发布的提交；创建 PR 另行确认。无凭据时保留所有本地能力。首轮覆盖本地闭环，后续发布普通 fetch/push，并对已支持的托管服务接 PR。界面不默认强推、改写历史、自动合并远端或上传工作区快照。 |

**Windows 已复现的整合问题。** 在临时仓库提交 `demo.txt text eol=crlf`，主目录保持 Git 干净，只在真实隔离树修改该文件。调用当前 `Workspaces.compare` 得到 `targetGitClean=true, sourceChanged=true, reportedConflict=true`。当前路径用 Git blob 的原始字节比较检出后的文件字节，LF 与 CRLF 会让同一基线有两个哈希。实现需分开两个问题：用 Git 属性感知的内容/模式判断谁相对基线改了；用磁盘原始字节哈希确认审阅后文件是否又变。对支持的内建文本属性测试双向转换、编码和 BOM，外部 filter 继续受能力检查约束。不能简单把所有文件的换行统一后写回。[工作区比较](../packages/coordinator/src/workspaces.ts:148) · [Host 原始字节哈希](../packages/p0-host/src/files.ts:820)

## 5. 持久化、幂等与收尾

沿用 Coordinator SQLite 的工作树和整合记录，以及 Host 操作回执。新增列/表限于四类事实：checkout 身份和归属、会话/任务绑定、活动写租约、Git 变更意图。对 `project_id + checkout_id`、活动 lease、项目内操作幂等键建索引；列表一次批量读取。Git 本身保存提交图、refs 和 index，SQLite 仅保存 Crossnode 的所有权、预期值、回执与轻量快照。

| 故障时刻 | 可恢复行为 |
|---|---|
| 同时点两次创建，或 `worktree add` 成功后 Host 崩溃 | 事务先登记 `operation_id`、幂等键、目标路径、预期基线和专用分支，再运行 Git。重启后检查 Git 注册信息、目录身份、分支和原意图，有唯一对应才补记成功。只见同名目录或状态不完整时保留现场，显示待核对。 |
| 点击提交、合并、带回文件后丢回复 | 相同键和参数返回同一操作。先查询 Git 源/目标 OID、预期 tree、父提交关系或 Host 已有文件操作 ID，能证明才确认。观察到其他提交或多文件部分写入时保留 `unknown/partial` 和具体文件结果，继续核对原操作；不会再提交一次。绑定过期的预览返回版本冲突。 |
| 重启时已有远端写任务 | 先恢复调度占位与写租约，再接收可能争同一目的地的新写任务。旧授权按既有规则失效。原 worker 的观察和停止保持可用，核对期间不签发第二个写者。原生上下文、聊天分支、checkout 和 Git 分支身份分别留存。 |
| 工作树被外部移动、删除、换分支，或盘符暂时不可用 | 列表显示失联、被外部修改或需要重新绑定。重新采用目录必须核对项目、common-dir、worktree 管理目录和物理身份。外部状态改变只使相关缓存及待执行计划失效，保留已有聊天、审阅和操作证据。 |
| 归档及清理 | 归档释放空闲 UI 资源。清理只自动处理确由 Crossnode 创建、已无人引用或受保留策略允许、无活跃/待核对操作且能证明无未交付内容的树。检查 staged/unstaged/untracked、忽略文件里的用户内容、子模块、detached 独有提交、额外 refs、终端和服务。未知或外部树保留并说明原因。目录移除与分支删除分两项确认；即使目录干净，分支仍可能有独有提交。使用 Git 的受保护移除，不做全仓 `prune` 或强制目录递归删除。 |

回滚与兼容必须从首批设计。既有对话、grant、运行中回合只映射到原项目主目录；保留旧 grant 指纹和历史回执的编码，新版绑定才使用新版指纹。对旧 `binding_json` 做明确版本判断，旧回合仅在原项目/目录和全部原身份匹配时继续观察。旧 detached 工作区继承现有 ID、路径及 `base_commit`，重新发现 Git 元数据后显示，不自动改名、建分支或认领清理所有权。启用能力按项目读、会话工作树绑定、Git 写分阶段声明，不能沿用现有 `features.workspaces: true` 代表全部新能力。新客户端连旧 Host 只展示其真实功能；旧客户端访问已有隔离会话的写入口必须成功在服务端按既存绑定解析，或明确拒绝。降级前排空或保持新绑定项目只读，保留工作目录、数据库备份与新操作日志；不可让旧程序把新会话当主目录续写。[现有能力声明](../packages/coordinator/src/backend-capabilities.ts) · [历史绑定核对](../packages/coordinator/src/sessions.ts)

## 6. 接口、性能与实施顺序

**管理 API 建议。** 继承 `workspaces.list/create/compare/integrate` 旧输入及返回；新客户端通过独立能力使用新参数或新方法。`conversations.create` 和 `tasks.create` 增加可选工作位置（主目录、已有 `checkout_id`、从选定基线新建）。若建树异步，返回持久化操作 ID，待 ready 才允许模型启动。内部派发携带服务端冻结的绑定。`projects.list` 增加可空的 Git 摘要和新鲜度；`git.status/diff` 支持 checkout 与视图；分支/提交记录分页；`workspaces` 增加发现、采用、交付预览及清理。新增 Git 写方法按操作定义参数和响应，统一复用 `idempotency_key`、操作状态、预览 ID 和必要的预期版本，避免接受任意 Git 命令字符串。管理界面写权限和模型工具范围单独声明。同步 Coordinator 契约、client 类型、生成的 management schema/OpenAPI、Workbench 及 Host 构建。[管理契约](../packages/coordinator/src/contracts.ts) · [客户端类型](../packages/client/src/types.ts)

**三条接口样例。** 下面是拟议请求中的关键字段，省略既有 envelope、profile revision 等必填字段。工作位置在服务端解析，Agent 无法通过构造客户端字段获得仓库所有者权限。

| 操作 | 请求关键字段 | 成功或可恢复结果 |
|---|---|---|
| 从主目录派发独立任务 | `conversations.create` 带 `work_location: { kind: "new_worktree", from_checkout_id, base: "HEAD" }` 和创建意图的 `idempotency_key` | 返回同一个 `conversation_id`、`checkout_id`、`operation_id` 及 `preparing/ready`。源 ref 在接受创建意图时冻结为 OID；重试不重新解析已经移动的 `HEAD`。 |
| 审查并带回文件 | 新版 `workspaces.delivery.preview` 带源与目标 checkout、交付方式、选择的文件；确认时 `workspaces.delivery.apply` 只引用 `preview_id` 和 `idempotency_key` | 预览绑定两端代次、基线、ref/OID、文件选择、原始版本和所需权限。目标被改过则返回 `VERSION_CONFLICT` 和待刷新项目，部分完成则返回原操作及逐项结果。 |
| 预览并回收 | 新版 `workspaces.cleanup.preview` 带 `checkout_id`；确认时提交该预览、是否同时删除托管分支及操作键 | 返回仍在引用者、未交付内容、能证明已合入的目标及实际删除项。目录删除成功、分支删除失败时分别记账，用户可按原操作继续核对。 |

**数据库边界。** `workspaces` 保留原主键和已有 `workspaces.list` 的隔离树语义；主目录由稳定的保留标识或单独标记行表示，并在旧列表中过滤。在新表或兼容列保存 `(conversation_id, checkout_id)` 及每回合的冻结值，任务调度端为写租约设置物理 checkout 键唯一约束。变更操作在短事务内以 `(project_id, idempotency_key)` 插入，保存请求摘要、两端 checkout、预期版本、状态和结果引用；同键不同参数拒绝。Git 子进程、网络和审批等待均放在事务外。跨 checkout 的交付按固定 checkout ID 顺序认领源、目标，再按共享仓库协调 ref/index 操作；抢不到即排队或返回占用者，不持有一半资源等待另一半。外部 Git 和编辑器不受应用锁控制，执行时还须让 Git 使用自己的 index/ref 锁及预期状态校验，事后核对真正落盘的结果。

**刷新成本。** 项目列表从现有投影/本地缓存批量读取，打开历史和流式 token 到达时新增 Git 子进程数为 **0**。切到代码页后只刷新可见 checkout；同一 checkout 的同时请求合并。使用 Git porcelain v2 `-z` 一次获取分支和文件状态，分支历史、未跟踪目录展开、精确 diff、网络更新各自按需加载。按仓库复用 worktree 清单，按 checkout 区分 index、工作文件和 HEAD。受控写入完成后主动失效；外部变化靠聚焦刷新、可见页短期缓存及手动刷新，实际执行 Git 写操作前始终重新核验。列表明确陈旧或未知状态。批量基线读取使用 Git 批处理，避免每个文件起两个进程。限制返回数据量并给出截断/续读位置。没有打开 Git 页的仓库无需常驻 watcher 或 SSH 查询。[现有投影入口](../packages/coordinator/src/projection-store.ts) · [现有逐文件比较](../packages/coordinator/src/workspaces.ts:148)

| 批次 | 交付与代码入口 | 独立放行条件 |
|---|---|---|
| A · 能看清仓库 | 在 `view-projects`、会话头部及环境页共用状态摘要；后端从 `git.ts`、`workspaces.ts` 提供有范围的状态、发现与分页。先纳入 CRLF 缺陷用例。 | 非 Git、无提交、子目录、detached、冲突和离线状态可区分；20 个项目加载列表无逐仓 Git 查询。 |
| B · 一次真正隔离的会话 | 扩展 checkout 登记、grant、Host 文件和命令上下文、会话/团队/胶囊派发、租约与 durable 恢复；打通本机和跨节点。先对已验证的工具/Provider 组合亮能力。 | 双工作树同时操作同名文件，各自的实际文件、命令 cwd、审批、回执和恢复精确对应；默认旧会话完整回归。仅有 UI 选择器不足以放行。 |
| C · 可以交付并回收 | 带入脏快照、自动发现变更、分支与提交、受审阅的文件带回、分支合并、冲突、归档和保守清理。关联验证证据与具体候选 tree/OID，目标变化即过期。 | 从新建任务到合回及清理完整走通，覆盖失败、中断和重试；无静默遗失草稿、漏文件、重复提交或误删分支。 |
| D · 对外交付 | 依托项目机原有凭据和受支持托管服务接 fetch/push/PR；补齐已测通过的复杂仓库能力，按平台报告。 | 推送目标、远端拒绝、鉴权、丢回复核对及 PR 重复点击都有独立证据；离线开发和本地交付仍可运行。 |

### 发布验收矩阵

1. **真实路径。** Windows、macOS、Linux 各用临时 Git 仓库，两个开发会话修改同名文件，断言主目录及另一树的内容、index、HEAD 均保持预期。至少一次 Windows 项目 + Linux Agent 真实桥接，在两棵树分别写、执行验证、断网、重连、恢复观察。只给只读权限的审查会话测试写入被拒。会话分叉、任务交接、团队取消、协作胶囊重试各走正式入口。
2. **授权范围。** 仓库根、仓库子目录、同仓库登记多个项目、嵌套仓库、外部 worktree、项目移除再恢复；验证主目录能用时不自动取得兄弟目录或父仓库写权限。覆盖本机与远端常驻复用、一次性启动、终端、浏览器预览、制品、命令沙箱根及待批操作，清单中任一路径无法定位正确根就关闭该项能力。
3. **Git 语义。** 同一文件 staged 与 unstaged 内容不同、未跟踪草稿、忽略文件、大小写重命名、删除/新增、文件模式、空文件、二进制、LF/CRLF、UTF-8 BOM、非 ASCII 路径、子模块/LFS。直接比对 Git 与磁盘实际结果；不支持项必须可见。模拟两边改同一行和不同行，用户已有暂存及目标未跟踪文件均不得丢失。
4. **失败与回滚。** 在建树、发 grant、限额准入、提交、合并、文件写回、清理的副作用前后分别停止进程。以原键查询或重试，验证同一目录、同一提交、同一操作回执；未知时能停、能核对。老客户端、新 Host 和旧版回滚分别验证，归档与恢复不得重放模型输入。
5. **性能。** 在同硬件固定冷/热缓存，使用 20 个项目、10 棵关联树、一万及十万文件仓库。每种热路径至少 100 次，记录 Git 进程数、SQLite 查询数、首屏、首次状态、按文件 diff、任务准入至可写、断线恢复的 P50/P95/P99。目标为项目列表和聊天热路径零额外 Git 调用，同树并发首次状态只做一次扫描，已知变更只失效相关树。热路径相对现有版本 P95 退化超过 `max(10%, 5 ms)` 须定位；新能力单列冷启动耗时、字节和文件数量，不把模型响应计入 Git 耗时。指标只记计数、耗时、状态，不记录代码内容、prompt、凭据或完整环境。

**本次验证范围。** 这是设计交付。Windows 临时仓库的现有工作树整合测试 1/1 通过，验证了保留用户未跟踪草稿、已审阅文本写回、幂等重试及冲突拒绝。独立 CRLF 夹具复现了上文误报。新接口、跨节点双树、三平台耗时、合并与回滚矩阵属于后续工程验收。涉及厂商启动参数或恢复协议的改动须按项目各自原生档案检验目标版本；工作树绑定本身不要求重新发明 Provider 协议。[工作树回归测试](../tests/workspaces-services.test.ts:15) · [原始设计的三种工作方式与所有权](../PROJECT_DESIGN.md:621) · [开发与厂商接口入口](../AGENTS.md)
