# Crossnode Git Worktree 与多会话隔离后端架构规范（V2 增强版）

> 日期：2026-11-24  
> 定位：基于 Astra 初版产品与系统设计（[`docs/PROJECT_GIT_WORKTREE_DESIGN_20261124.md`](PROJECT_GIT_WORKTREE_DESIGN_20261124.md)），对标 **Claude Code、OpenAI Codex App、Google Antigravity、T3 Code** 四大成熟产品，并结合 Crossnode 真实源码链路深度审计后输出的**专属后端完整实施方案**。  
> 适用范围：本地项目 + 本机 Agent、本地项目 + 远端 Linux Agent（SSH/CNS 桥接）、单会话 / 分叉 / Team / Squad 多 Agent 并发开发与独立验证。

---

## 0. 结论先行：为什么要在 Astra 方案上做后端深度升级？

Astra 的初版方案抓住了正确的产品北极星——**「把工作目录（Checkout）提升为会话的一等公民，坚持每项目单 Host + `checkout_id` 贯穿授权与恢复」**，并成功定位了子目录仓库授权边界与 Windows CRLF 误报两个高价值问题。

但逐行审计 Crossnode 当前真实代码（`packages/p0-host`、`packages/coordinator`、`packages/contracts`、`packages/agent-host`）后，我们发现 **12 个如果直接按初版施工必然踩坑的硬核后端缺口**：

| # | 源码实证位置 | 现有实现 / 初版遗漏 | 不修复的后果 | 本方案的根治设计 |
|---|---|---|---|---|
| **1** | `p0-host/src/host.ts:66,77,387-439,1757` | `this.busy`、`runningCommandEffects`、`Services` 全是**项目级全局单例** | 会话 A 在 Worktree A 跑测试或写文件时，会话 B 在 Worktree B 全部报 `BUSY` / 命令写冲突，并行隔离直接失效 | 改为**按物理 Checkout 分区**的 `checkoutBusy` 与带 `checkout_id + scope_escapes_checkout` 标记的命令冲突隔离 |
| **2** | `p0-host/src/host.ts:187-238,440-478,1525` + `store.ts:102` | `Grant`、`leaseScope()`、`ApprovalEnvelope`、`file_changes`、`changes_restore` 全部硬编码 `this.files` 主目录 | 审批、分块回执（`DurableToolReceipts`）、文件回滚（`changes_restore`）在多树并发或重绑时可能错位或打回主目录 | 引入不可变 `ExecutionContext`，升级 `Grant.checkout` / `ApprovalEnvelope v2` / `operations.checkout_id`，保留 v1 历史指纹 100% 字节兼容 |
| **3** | `coordinator.sqlite` vs `p0-host/operations.sqlite` | 双库架构的**事实所有权与崩溃裂脑**未定义 | P0 Host 独立安全边界无法在本地校验 `grant.checkout`；Coordinator 与 Host 之间建树/清理中断会产生幽灵目录与死锁 | **双库权责分离 + 2PC 意图账本**：Host 独占物理 Checkout 登记与 Git/文件真值；Coordinator 独占会话绑定、写租约、UI 投影与 Saga 编排 |
| **4** | `p0-host/src/files.ts:111-113` | `identity(stat)` 用非 BigInt `dev:ino`，且仅校验目录本身，未做 Git worktree 双向锚定 | Windows NTFS/ReFS 64 位 FileIndex 精度丢失；Junction/短路径/大小写别名可绕过写租约唯一约束 | **四元组物理标识 (`PhysicalIdentity`)**：`bigint` `dev:ino` + 规范 realpath + `gitdir <-> commondir` 双向校验，派生全局 `physical_checkout_key` |
| **5** | `coordinator/src/workspaces.ts:27-28,157-180` + `p0-host/src/git.ts:12-13` | `GIT_CONFIG_NOSYSTEM=1` + `GIT_CONFIG_GLOBAL=NUL` 会屏蔽 Windows 系统/全局 `core.autocrlf=true` 与 `core.longpaths=true`；同时 `compare()` 每文件起 2 个 Git 进程并用 ODB 原始字节比磁盘字节 | 不仅 `compare()` 误报 CRLF 冲突，连 `git worktree add` 检出的换行规则也会与用户主目录不一致；百文件仓库对比产生数百进程风暴 | **安全配置白名单透传 + 三层比对分离**：(1) 批量 Git-canonical 语义对比判变更；(2) 磁盘原始 `sha256` 做 TOCTOU 乐观锁；(3) 写回保留目标 EOL/BOM；全流程恒定 O(1) Git 进程 |
| **6** | `coordinator/src/workspaces.ts:114-118` | 子目录项目（如 `work` 位于父仓内）直接硬拒建树；若全仓检出则大父仓拖慢磁盘且可能暴露兄弟目录 | 像当前 `D:/PythonCode/Agent/work` 这样的大父仓场景要么完全不能用，要么建树复制几十 GB 无关兄弟目录 | 支持**双策略子目录工作树**：(A) `sparse_subproject_only`（cone 模式稀疏检出，磁盘物理零暴露兄弟目录）与 (B) `repo_full_with_subproject_jail`（全量检出但 Agent/Sandbox 仍硬锁子目录前缀）；提交强制校验索引前缀边界 |
| **7** | `coordinator/src/execution-scheduler.ts:86-130` | 缺少 Checkout 写租约约束与 `draining` 排空态；历史 `legacy_project_limit` 可能误卡双树并行 | 等待同树的写任务占住全局并发槽位导致优先级反转；断线/取消瞬间释放租约会导致旧远端 worker 与新写者双写同一棵树 | 将写租约原生嵌入 `ExecutionScheduler.pump()` 原子选票阶段；租约引入 `lease_epoch` 与 `active -> draining -> released` 三态排空证明 |
| **8** | `coordinator/src/conversation-runtimes.ts:339,1807-1814` + `agent-host/src/claude-startup.ts:12` | 常驻 Worker 复用哈希 `runtimeBinding` **未包含 `native_cwd` 与 `checkout_id/generation`**；本地启动未明确禁止透传 Claude 原生 `--worktree` | 切树/重绑/分叉后错误复用旧 cwd 的常驻 CLI；若误传 `--worktree` 会引发嵌套 worktree 灾难 | `runtimeBinding` 纳入 `{ checkout_id, checkout_generation, native_cwd }`；本地 Agent 统一由 Crossnode 管树并传入 `native_cwd`，严禁 Provider 自建嵌套 worktree |
| **9** | `p0-host/src/host.ts:430` + `p0-host/src/sandbox.ts:222-297` | OS 沙箱（Windows Restricted Token/AppContainer、Seatbelt、bwrap）硬编码 `workspaceRoot: this.files.root`，且未考虑 linked worktree 的 `.git` 指针文件 | `ask/auto` 模式下命令在 Worktree 中无写权限（被沙箱拦在主目录）；同时 `.git` 指向主仓 `.git/worktrees/*`，若放开写权限又存在 `.git/config` Hook 逃逸风险 | OS 沙箱 `workspaceRoot` 切至 `ctx.files.root`；沙箱命令自动注入 `GIT_OPTIONAL_LOCKS=0` 保证只读 `git status/diff` 可跑，但**绝不放开主仓 `.git` 写权限**，彻底杜绝 Hook/Filter 注入逃逸 |
| **10** | 全仓缺失 | 缺少**环境冷启动引导（Bootstrap）** | 新建 Worktree 没有 `node_modules` / `.venv` / `.env.local`，Agent 跑测试必然先报错再重装依赖，体验远逊 Claude Code / Codex | 引入 **Owner 注册的 Checkout Bootstrap Policy**（受控本地文件种子 + 复用 `command_profiles` 的离线安装引导 + 可选 CoW/Reflink），绝不自动执行仓库内不可信脚本 |
| **11** | `conversation-changes.ts:137` / `verifications.ts:35-72` / `services.ts:12,71` / `project-file-preview.ts:32` / `terminal-targets.ts:29` | 周边 7 大子系统全部写死项目主目录单根 | 变更卡片串根、独立验证被另一棵树阻塞、Worktree 内 HTML 预览 403、终端打开落主目录、开发服务无法按树启动 | 全链路上下文路由表：全部迁移至 `CheckoutContext` 并实现按树粒度的 `quiescent(checkout_id)` 与端口/资源冲突隔离 |
| **12** | `workspaces.ts:196-238` + 分支合并/清理 | 缺少 `merge-tree` 未跟踪/忽略文件覆盖预检、Windows 大小写重命名两步跳、Squash 合入选项、带入脏快照的净增量剥离与引用计数 GC | 合并静默覆盖目标未跟踪文件；Windows 重命名 `Foo.ts -> foo.ts` 失败；带入的未改草稿污染 Agent 交付列表；并发清理与新会话挂载竞争 | 完整的 **Delivery Engine + CAS Branch Merge + Seed Manifest + 2-Stage Ref-Counted GC** 状态机，每一步可中断、可幂等查询、可单键回滚 |

---

## 1. 四大成熟产品的后端范式对标与 Crossnode 专属取舍

Crossnode 的核心壁垒是**「控制面与执行面分离 + 跨机器本地工具桥接 + 强审计不可重放（No Silent Replay）安全模型」**。对标四个产品时，我们只吸收经过验证的工程精髓，并坚决改写不符合 Crossnode 跨节点信任边界的做法：

| 维度 | Claude Code CLI | OpenAI Codex App | Google Antigravity App/CLI | T3 Code (`pingdotgg/t3code`) | **Crossnode V2 专属后端设计** |
|---|---|---|---|---|---|
| **隔离原语与创建入口** | `--worktree [name]` 一键建树+启动；支持子 Agent `isolation: "worktree"` | Composer 内 `Local / Worktree` 切换；默认 detached HEAD，需要时再建分支 | 新建对话选 `Local / New worktree`；子 Agent 三模 `inherit / share / branch` | Thread 持久化绑定 `(projectId, branch, worktreePath)` + 独立 `ProviderRef` | **单 Host 多 Checkout 模型**：普通对话默认 `primary` checkout；并行按需创建具名分支 `crossnode/<slug>-<shortid>`；Team/Squad 显式支持 `inherit`（共享只读/串行）、`isolated_worktree`（等价 `branch`）、`verification_worktree` |
| **写边界强制机制** | 应用层拦截 `Edit/Write` 越出 worktree | App 管理路径绑定 + 本地沙箱 | 按对话/子 Agent 独立目录隔离 | Server 编排层 `thread.meta.cwd` 锁定 + 共享目录禁切分支 | **三层纵深防御**：(1) `Grant.checkout` 加密签名绑定；(2) P0 Host 不可变 `ExecutionContext.files` 路径监狱；(3) OS 内核级 `workspace_sandbox`（Windows Restricted Token / Seatbelt / bwrap）绑定到 `checkout.root` 且封锁 `.git` 写逃逸 |
| **环境冷启动（依赖/配置）** | `WorktreeCreate` / `WorktreeRemove` 生命周期 Hook 脚本（**替换**默认建树） | 项目级 Setup Script（传 `CODEX_ROOT_PATH` / `CODEX_WORKTREE_PATH`） | 自动携带未提交现场 | 终端跟随 worktree | **Owner-Registered Bootstrap Policy（零隐式仓库脚本执行）**：(1) 显式勾选未提交/忽略文件本地种子复制 + `SeedManifest` 追踪；(2) Owner 注册的 `command_profile` 作为异步 Bootstrap 阶段；(3) 可选 CoW Reflink 加速 |
| **跨会话交接 / Handoff** | 会话与 worktree 同生共死 | Local <-> Worktree 双向 Handoff（带分支锁和状态迁移） | `/fork --worktree` 分叉对话上下文到新工作树 | `thread.merge_back` 交接对话上下文；GitHub PR 合入完全解耦 | **四动作严格正交**：(1) 对话分叉/交接（传递 `CodeArtifactAnchor`）；(2) 受审阅文件带回（3-way + `changes_apply` 可回滚）；(3) 分支合入（FF / 3-way Merge / Squash + CAS）；(4) 远端 Push / PR |
| **清理与垃圾回收** | 退出前检查未提交/未跟踪/新提交，干净则自动删或询问 | 自动清理开关 + 保留未合并/脏树保护 | 修复过删除对话/终止子 Agent 遗留孤立 worktree 的缺陷 | 删 Thread 前检查其他共享 Thread 引用，校验失败则保守保留 | **2-Stage 引用计数 + 排空锁 GC**：先占 `draining` 租约防竞态，再跨 Conversation / Team / Squad / Terminal / Service / Approval / Unknown-Op 全域查引用 + Git 7 项未交付证明；外部树默认只解绑不删盘；分支删除走 CAS 独立确认 |
| **列表与投影性能** | CLI 单会话无列表压力 | 桌面本地缓存 | 应用内项目管理 | `ThreadShell` 轻投影 + 单事务 `EventSink` + Snapshot+Cursor | 复用 `ProjectionStore` 扩展 `ThreadShell.checkout_summary`，**项目列表/会话列表/流式输出热路径 0 Git 进程**；Git 状态仅在代码页按可见 Checkout 合并刷新（Single-Flight） |

---

## 2. 总体架构：双库权责分离与不可变执行上下文

### 2.1 核心拓扑与信任边界

```mermaid
flowchart TB
    UI["Workbench / Native Desktop"]
    COORD["Coordinator Control Plane<br/>(coordinator.sqlite)"]
    SCHED["ExecutionScheduler<br/>(Global / Node / Checkout Lease)"]
    HOST["Project P0 Host (1 per Project)<br/>(operations.sqlite)"]
    CTX["Immutable ExecutionContext<br/>{checkout_id, generation, physical_key, Files, Grant}"]
    GIT["Git Engine (O(1) Batch + Safe Config)"]
    SANDBOX["OS Sandbox (Job Object / Seatbelt / bwrap)"]
    BRIDGE["MCP Bridge / Local CLI / CNS Remote Agent"]

    UI --> COORD
    COORD --> SCHED
    COORD -->|"2PC Control API (provision/adopt/deliver/cleanup)"| HOST
    SCHED -->|"Atomic Lease Claim (physical_checkout_key, lease_epoch)"| COORD
    COORD -->|"Issue Grant (with checkout binding)"| HOST
    BRIDGE -->|"Bearer Token + Request-ID"| HOST
    HOST -->|"1. Auth Grant -> 2. Lookup host_checkouts -> 3. Build"| CTX
    CTX --> GIT
    CTX --> SANDBOX
```

### 2.2 双库权责黄金分割（杜绝 Split-Brain）

Crossnode 的核心架构约束是：**P0 Host 是本地执行安全边界（可独立测试与运行），Coordinator 是全局编排与读模型层。** 两者严禁互相猜测状态：

1. **P0 Host (`<state_dir>/operations.sqlite`) 拥有物理真值与执行安全：**
   - **`host_checkouts`**：所有已登记 Checkout（包括主目录 `primary`、Crossnode 托管树 `managed_worktree`、Owner 核验采纳的外部树 `external_worktree`）的权威物理记录。
   - **`host_git_intents`**：所有 Git 写操作（建树、提交、合并、删树、删分支）的本地 WAL 意图账本与幂等表。
   - **`operations` / `file_changes` / `approvals` / `approval_intents` / `tool_transport_receipts`**：扩展 `checkout_id` 与 `checkout_generation` 绑定。
   - **硬规则**：Host **绝不信任**外部调用方（Agent 或客户端）传入的绝对工作树路径；每次工具请求只能通过 `grant.checkout.id`（或 `local-owner` 显式传入的 `checkout_id`）从 `host_checkouts` 解析出可信物理根目录。

2. **Coordinator (`coordinator.sqlite`) 拥有逻辑编排、写租约与轻投影：**
   - **`checkout_bindings`**：Conversation、Conversation Turn、Task、Team Job、Squad Run、Service、Terminal、Verification 与 `checkout_id` 的绑定关系。
   - **`checkout_write_leases`**：全局物理 Checkout 写租约表（`PRIMARY KEY (physical_checkout_key)`），跨项目防护别目录冲突。
   - **`checkout_seed_manifests`**：建树时带入未提交/忽略文件的来源清单与基线摘要。
   - **`checkout_delivery_previews`**：交付/合并/清理预演快照表（带 TTL 与两端 generation/OID 预期值）。
   - **`checkout_status_cache`**：面向 `projects.list` 与 `ThreadShell` 的轻量只读投影缓存（允许 `stale`，永不在列表热路径触发 Git）。

---

## 3. 核心物理标识与子目录仓库安全模型

### 3.1 四元组物理标识（修复 Windows 64-bit FileIndex 与别名绕过）

当前 `packages/p0-host/src/files.ts:111-113` 使用普通 `fs.lstat()` 的 `number` 类型 `dev:ino`。在 Windows NTFS/ReFS 上 64 位 FileIndex 超过 `2^53-1` 会截断失真，且无法防止同一物理目录经由不同路径大小写/短路径/Junction 被注册成两个租约键。

**V2 规范：**
```ts
export interface PhysicalCheckoutIdentity {
  version: 2;
  /** 规范化 realpath（Windows 统一盘符大写 + 路径小写用于 key 派生，保留原始显示路径） */
  canonical_root: string;
  /** fs.lstat(root, { bigint: true }) -> `${dev.toString()}:${ino.toString()}` */
  root_fs_id: string;
  /** 若为 Git 仓库：解析后的 git common dir 的 bigint dev:ino；非 Git 为 null */
  git_common_dir_fs_id: string | null;
  /** 若为 Git 仓库：当前 checkout 专属 git admin dir（主树为 .git，linked 树为 .git/worktrees/<name>）的 bigint dev:ino */
  git_worktree_dir_fs_id: string | null;
  /** 相对 Git 顶层的子目录 POSIX 前缀，如 "" 或 "work"（无前后斜杠） */
  subproject_prefix: string;
}
```
- **`physical_checkout_key = hash(canonical(PhysicalCheckoutIdentity))`**（用于 `checkout_write_leases` 主键与 Host 内 `checkoutBusy` 锁键）。
- **Linked Worktree 双向锚定校验（登记 / 重新打开 / 敏感写前执行）：**
  1. 读取 `<wt_toplevel>/.git` 文件，解析 `gitdir: <admin_dir>`；
  2. 验证 `<admin_dir>/commondir` 解析后的真实目录 `dev:ino === project.git_common_dir_fs_id`；
  3. 验证 `<admin_dir>/gitdir` 文件内容反指回 `<wt_toplevel>/.git`；
  4. 验证 `<wt_toplevel>/<subproject_prefix>` 为真实目录（非 symlink/junction），其 `bigint dev:ino === root_fs_id`。
- **向后兼容**：主目录的 `metadata.root` 继续保留 v1 `Files.rootIdentity` 字符串校验，不破坏已有 `operations.sqlite` 升级！新字段写入 `host_checkouts` 表。

### 3.2 子目录项目（如 `work` 位于外层父仓）的双模安全策略

当登记项目目录位于外层 Git 仓库子目录（`prefix = "work"`，`repository_root_outside_workspace = true`）时：

1. **权限显式分层（两把独立钥匙）：**
   - **子目录文件权（默认拥有）**：主目录内的 `files_*`、`changes_*`、`git_status`（仅限 `prefix`）、`git_diff`（仅限 `prefix`）、普通聊天编辑完全照常可用。
   - **仓库级工作树管理权（`repo_worktree_authorized: boolean`）**：必须由本地 Owner 在 UI 中看到父仓库真实路径（如 `D:/PythonCode/Agent`）与子目录前缀（`work`）后**显式一次性确认**并持久化到 `host_repo_authorizations(common_dir_fs_id, project_id, scope, granted_at)`。未授权时，建树/切分支/整仓合并明确返回 `REPO_SCOPE_REQUIRED` 并说明原因，绝不暗中越权。
2. **授权后提供两种检出模式（默认优先模式 A，按项目可切换）：**
   - **模式 A：`sparse_subproject_only`（推荐默认，极致隔离 + 零兄弟暴露）**
     ```text
     1. git -C <repo_root> worktree add --no-checkout -b <branch> -- <wt_root> <base_oid>
     2. git -C <wt_root> sparse-checkout init --cone
     3. git -C <wt_root> sparse-checkout set -- <subproject_prefix>
     4. git -C <wt_root> checkout -- <branch>
     ```
     - **优势**：像 `D:/PythonCode/Agent/work` 这样外层有大量无关目录/大媒体文件的仓库，建树耗时从分钟级降至**亚秒级**；且磁盘上物理不存在兄弟项目目录，即使 `full_access` 命令也碰不到兄弟代码！
     - **前置探测**：先检查 `git --version >= 2.25` 且启用 worktree 独立配置（`git config extensions.worktreeConfig true` 仅在 Owner 授权后设置，防止稀疏配置污染主目录！若仓库已有不支持的 filter 或老版本 Git，自动降级提示切换到模式 B）。
   - **模式 B：`repo_full_with_subproject_jail`（Monorepo 依赖根目录配置时使用）**
     - 完整检出仓库到 `<wt_root>`，但 `ExecutionContext.files = Files.open(<wt_root>/<subproject_prefix>)`，OS 沙箱 `workspaceRoot = <wt_root>/<subproject_prefix>`。Agent 读写/命令默认根严格锁死在子目录内。
3. **子目录提交护栏**：执行 `git.commit` 时，若 `subproject_prefix` 非空，必须先扫描 `git diff --cached --name-only -z`，若发现**任何**位于 `subproject_prefix` 之外的已暂存路径，直接拒绝并返回 `OUT_OF_SUBPROJECT_STAGED_FILES` 列表，绝不悄悄把兄弟目录的暂存内容一起提交！

---

## 4. P0 Host 并发重构：不可变 `ExecutionContext` 与分区锁

这是让「单 Host 并行跑 2~N 个 Worktree」真正成立的核心后端手术。

### 4.1 不可变 `ExecutionContext`（禁止修改 `this.files`）

在 `packages/p0-host/src/host.ts` 中，`this.files` 仅保留作为 **`primary` checkout 的默认只读别名**；所有工具入口（`invoke()`、`invokeLocalOwner()`、`revalidateApproval()`、`executeApproval()`）第一步统一解析：

```ts
export interface CheckoutExecutionContext {
  readonly project_id: string;
  readonly checkout_id: string;           // 主目录固定为 'primary'（或稳定生成 ID + is_primary=1）
  readonly checkout_generation: number;   // 仅在核实迁移/重绑目录身份时递增
  readonly physical_key: string;          // 四元组哈希
  readonly kind: 'primary' | 'managed_worktree' | 'external_worktree';
  readonly worktree_root: string;         // Git worktree 顶层（非 Git 时等于 root）
  readonly root: string;                  // 实际代码根（含 subproject_prefix）
  readonly root_identity: string;         // bigint dev:ino
  readonly subproject_prefix: string;
  readonly files: Files;                  // 不可变 Files 实例（按 checkout_id+generation 缓存，用完即校）
  readonly grant: Grant;
}
```

### 4.2 解除 4 处项目级假互斥瓶颈

| 原项目级瓶颈 | 源码现状 | V2 按 Checkout 分区改造 |
|---|---|---|
| **写互斥锁** | `host.busy: boolean` (`host.ts:66,1782`) | 改为 `checkoutBusy = new Map<string, string>()`（key=`physical_key`, value=`operation_id`）。Worktree A 的 `changes_apply` 与 Worktree B 的 `changes_apply` **100% 真并行**！ |
| **命令冲突检测** | `runningCommandEffects = new Map<opId, CommandEffect>()` (`host.ts:77,387-439`) | 改为 `Map<opId, { checkout_id: string; physical_key: string; effect: CommandEffect; sandbox_contained: boolean; declared_shared_resources: string[] }>`。`commandConflicts(ctx, ...)` 规则：<br>• 同 `physical_key`：沿用现有 `commandWriteConflict()` 精确规则；<br>• 跨 `physical_key` 且运行中命令 `sandbox_contained === true`（`workspace_sandbox`/`strict_offline`）：**零冲突**；<br>• 跨 `physical_key` 且 `sandbox_contained === false`（`host_contained` / `full_access`）：对另一树控制写标记为 `optimistic`（记录审计事件、依靠 `expected_hash` 检测意外越界写），**不再无故 `BUSY` 阻塞**；仅当声明了相同外部共享资源（端口/共享构建目录）时阻止。 |
| **OS 命令沙箱根** | `host.ts:430`: `workspaceRoot: this.files.root` | 改为 `workspaceRoot: ctx.root`！且当 `ctx.kind !== 'primary'` 且 `sandboxMode !== 'host_contained'` 时：<br>1. **绝不**将主仓 `.git` 或 `.git/worktrees/<name>` 加入 `extraWritableRoots`（阻断 `.git/config` Hook/Filter 注入逃逸）；<br>2. 在命令环境变量中自动注入 `GIT_OPTIONAL_LOCKS=0`（让 `git status`/`git diff` 在只读 `.git` 下无锁运行成功）；<br>3. `sandboxTempDir` 按 `workspaceSandboxId(ctx.root)` 独立隔离。 |
| **媒体/文档/预览** | `this.media = new Media(files)` (`host.ts:120`)；`project-file-preview.ts:32` | `Media` 拆分为**全局有界解码队列（控内存/CPU）** + **每次请求传入 `ctx.files`**；`documents_read`、`project-file-preview`、`files.preview/list/locate/open_external`、`artifacts.register`、`terminals`、`services`、`verifications` 全部接收 `ctx`！ |

### 4.3 Grant、回执、审批、回滚的完整向后兼容协议

1. **`Grant` 扩展（`packages/contracts/src/index.ts:569`）**：
   ```ts
   checkout: z.object({
     id: id,
     generation: z.number().int().positive(),
     root_identity: z.string().min(1).max(128),
   }).strict().optional()
   ```
   - **关键兼容性设计**：当 `grant.checkout === undefined`（老版本或绑定主目录的 v1 兼容 Grant）：
     - `bindFast('grant:' + grant.id, ...)` 与 `leaseScope(grant)` 保持**与现有代码逐字节完全一致**！已有 `operations.sqlite` 中的历史 Grant、历史 `tool_transport_receipts`、待处理审批无须迁移即可继续校验通过。
   - 当 `grant.checkout` 存在（v2 隔离树或显式绑定主目录）：
     - `bindFast` 使用新 key 前缀 `grant-v2:`，哈希纳入 `{ token_hash, workspace_id, session_id, checkout }`；
     - `leaseScope(grant)` 哈希纳入 `{ ..., checkout: { id, generation, root_identity, root: ctx.root } }`；
     - `DurableToolReceipts` 自动因 `scopeHash` 包含 checkout 维度而隔离不同工作树的传输回执！
2. **`ApprovalEnvelope v2` 与 `operations` 表扩展**：
   - `operations` 新增可空列 `checkout_id TEXT`、`checkout_generation INTEGER`（老记录为 `NULL`，读取时视为 `primary`）。
   - `ApprovalEnvelope` 支持 `version: 1 | 2`：`version: 2` 强制记录 `checkout: { id, generation, root, root_identity, subproject_prefix }`。
   - 审批通过执行时（`executeApproval`）：不仅校验 `envelope.project`，还校验当前 `host_checkouts` 中对应 `checkout_id` 的 `generation` 与 `root_identity` 未变；若工作树已被移动/重建/切换，直接拒绝并要求重新预演审批，**物理上杜绝「批准 A 树 `src/app.ts` 却落盘到 B 树」**。
3. **`changes_restore` 隔离修复**：
   - 执行 `changes_restore(operation_id)` 时，强制从原操作读取 `(op.checkout_id, op.checkout_generation)`：
     - Agent 调用时校验 `op.checkout_id === ctx.checkout_id && op.checkout_generation === ctx.checkout_generation`，否则 `SCOPE_DENIED`；
     - `local-owner` 调用时自动解析原操作的 `CheckoutExecutionContext` 并校验其 `generation` 与 `root_identity` 仍匹配，绝不误恢复到主目录！

---

## 5. 调度器、写租约与跨节点（CNS）断线恢复闭环

### 5.1 物理 Checkout 写租约状态机（杜绝双写与断线空窗）

在 `coordinator.sqlite` 新增 `checkout_write_leases` 表：

```sql
CREATE TABLE IF NOT EXISTS checkout_write_leases (
  physical_checkout_key TEXT PRIMARY KEY,
  project_id            TEXT NOT NULL,
  checkout_id           TEXT NOT NULL,
  checkout_generation   INTEGER NOT NULL,
  lease_epoch           INTEGER NOT NULL,
  owner_kind            TEXT NOT NULL CHECK (owner_kind IN ('session','team_job','delivery','git_op','cleanup','bootstrap')),
  owner_id              TEXT NOT NULL,
  state                 TEXT NOT NULL CHECK (state IN ('active','draining')),
  drain_reason          TEXT,
  acquired_at           TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS checkout_leases_project ON checkout_write_leases(project_id, checkout_id);
```

- **读/写分离**：
  - `read_only` 会话、审查（Reviewer）Team Job、UI 只读状态/Diff 查询**不获取写租约**，可任意并发，仅在 `cleanup` 阶段受 `draining` 屏障拦截。
  - `edit`/`execute` 会话、开发/构建 Team Job、Git 写操作、Delivery Apply、Cleanup 必须获取 `physical_checkout_key` 的独占写租约。
- **单调 Fencing Token (`lease_epoch`)**：
  - 每次成功认领租约，从 `checkout_lease_epochs(physical_checkout_key PRIMARY KEY, last_epoch INTEGER)` 原子递增 `lease_epoch`。
  - Host 侧记录每个 `checkout_id` 已知最高 `lease_epoch`（通过 Grant / Control API 传入），任何携带过时 `lease_epoch` 的延迟请求（网络重传/僵死进程）在产生副作用前直接被 Host 拒之门外（`LEASE_FENCED`）！
- **为什么必须有 `draining` 排空态（而非断线即删租约）？**
  - 当 SSH 断线、用户关窗、超时取消或 Coordinator 重启时，远端 Linux Agent 或本地子进程可能仍有一瞬间的在途写入或未确认退出。
  - **正确转换**：`active -> draining (drain_reason = 'session_lost' | 'cancelling' | 'host_restart')`。
  - **释放条件（三证齐全才 `DELETE` 租约行）**：
    1. Host 中对应 `grant_id` 已吊销；
    2. Host 中该 `checkout_id` 下 `checkoutBusy` 空闲且无 `running` 命令/待执行已批操作；
    3. 会话/Worker 终止已核实（本机 Job Object / 进程组关闭确认，或远端 CNS `verifiesStop` 确认，或 `session-recovery.ts` 判定 `worker === 'stopped'`，或 Owner 显式对账解除）。
  - 排空期间，**允许**原会话继续观察日志/查看历史/发送停止，但**严格拒绝**第二个写者进入同一物理目录！

### 5.2 与 `ExecutionScheduler` 的零死锁融合

改动点：`packages/coordinator/src/execution-scheduler.ts`

1. 扩展 `ConstraintSource`：增加 `'checkout_preparing' | 'checkout_write_lease' | 'checkout_fenced'`。
2. 扩展 `Ticket`：`checkout_physical_key?: string`、`checkout_access: 'read' | 'write'`、`tryClaimLease?: () => { ok: true; epoch: number; release: () => void } | { ok: false; reason: string; source: ConstraintSource }`。
3. **原子选票（Zero Hold-and-Wait）**：
   - 在 `pump()` 遍历 `waiting` 队列时，先校验全部轻约束（`user_limit`、`node_cpu`、`node_window`、`runtime_exclusive`、是否 `checkout_preparing`）；
   - 全部通过后，**同步**执行 `ticket.tryClaimLease()`（短 `BEGIN IMMEDIATE` 写入 `checkout_write_leases`）；
   - 若租约被占，立即跳过该 Ticket 并更新其阻塞原因为 `checkout_write_lease`（附当前占用者摘要），**不占用全局或节点名额**，继续调度队列中指向其他工作树的可执行任务！
4. **重启恢复顺序（强制先占坑再接新客）**：
   - Coordinator 启动阶段：
     1. 恢复所有未终结 `session_durable_turns` 与 `checkout_write_leases`（将存活远端写会话对应的租约保持 `active`/`draining`，并调用 `scheduler.trackRecovered(...)`）；
     2. 恢复未完成的 `host_git_intents` / `checkout_workflows` 对账；
     3. 最后才打开 Management HTTP/SSE 监听接收新任务！
5. **跨 Checkout 操作的规范锁序（防 AB-BA 死锁）**：
   - 涉及源、目标双树的交付/合并操作，**严格按 `physical_checkout_key` 字典序升序**在同一个 SQLite `BEGIN IMMEDIATE` 事务内一次性原子认领两把租约；若任一把被占，**整体回滚不持有一半锁等待另一半**，直接返回 `CHECKOUT_BUSY` 及占用者信息（或进入等待队列）。

### 5.3 本地与跨节点 Agent 的统一绑定闭环

| 链路环节 | 本地 Agent（同机） | 云端 Agent（Linux -> Windows 本地项目） |
|---|---|---|
| **`native_cwd`** | `ctx.root`（即 `<wt_root>/<subproject_prefix>`） | 保持远端节点上的会话运行目录 `current.directory`（绝不把代码仓库或 `.git` 复制到云端） |
| **常驻 Worker 复用键** (`conversation-runtimes.ts:1807`) | `runtimeBinding` 新增 `{ checkout_id, checkout_generation, native_cwd: ctx.root }` | `runtimeBinding` 新增 `{ checkout_id, checkout_generation, checkout_root_identity: ctx.root_identity }` |
| **工具访问路径** | Crossnode MCP 工具经 `grant.checkout` -> `ctx.files`；原生工具 cwd 在 `ctx.root` | 全部工具经 SSH 反向隧道 / CNS Tool Tunnel -> `P0 Host` -> `grant.checkout` -> `ctx.files` |
| **原生 Provider Worktree 防冲突** | **禁止**向 Claude/Codex/Antigravity CLI 透传原生 `--worktree` 标志（防止套娃建树）；`claude-startup.ts` 的 `CLAUDE_STARTUP_WORKTREE` 仅作原生异常诊断保留 | 同左；远端 CLI 无本地仓库，所有代码操作 100% 走 Crossnode MCP |
| **CNS `durableBinding` v2** (`sessions.ts:474`) | N/A（本机进程） | `binding_json` 增加 `version: 2` 与 `{ checkout_id, checkout_generation, checkout_root_identity }`。断线重连后若原目录失踪/被外部篡改：允许继续回放 CNS Journal 日志和停止远端任务，但 Host 拦截一切新代码写入并报错 `CHECKOUT_UNAVAILABLE` / `CHECKOUT_MOVED`，**永不静默降级写入主目录** |
| **DSH 独占锁保留** | 共享同一本地 `dsh_home` 的多树会话仍受 `runtime_exclusive` 串行保护，UI 明确区分「等 DSH 运行时」vs「等工作树写租约」 | 按远端运行目录独立隔离 |

---

## 6. 高性能、Windows 零误报的 Git 引擎与交付状态机

### 6.1 安全 Git 调用器（修复 `GIT_CONFIG_NOSYSTEM` 引起的 Windows CRLF 失真）

当前 `workspaces.ts:27-28` 和 `p0-host/src/git.ts:12-13` 同时设置了 `GIT_CONFIG_NOSYSTEM=1` 与 `GIT_CONFIG_GLOBAL=NUL`，虽然阻断了恶意配置，但**顺带把 Windows Git 安装自带的 `core.autocrlf=true`、`core.longpaths=true` 也抹掉了**，导致 Crossnode 检出的工作树与用户本地 Git 行为割裂！

**V2 安全配置白名单透传方案：**
1. 维护只读配置探针（按项目启动时缓存在内存，可手动刷新）：允许在不执行任何钩子/过滤器的前提下，用 `git config --show-scope --get` 读取**严格白名单内的安全显示/编码/身份键**：
   - **检出/比对安全白名单**：`core.autocrlf`, `core.eol`, `core.safecrlf`, `core.longpaths`, `core.precomposeUnicode`, `core.quotepath`, `core.fileMode`, `core.symlinks`, `i18n.commitEncoding`, `i18n.logOutputEncoding`
   - **提交身份安全白名单（仅写操作且经用户确认时）**：`user.name`, `user.email`, `commit.gpgsign`, `user.signingkey`, `gpg.format`
2. 实际执行任意 Git 子进程时：
   - 保持 `GIT_CONFIG_NOSYSTEM=1`、`GIT_CONFIG_GLOBAL=<null>`、`GIT_TERMINAL_PROMPT=0`；
   - 强行覆盖危险项：`-c core.hooksPath=/dev/null`、`-c core.fsmonitor=false`、`-c core.untrackedCache=false`、`-c diff.external=`、`-c protocol.ext.allow=never`、`-c core.pager=cat`；
   - 仅将上述**白名单中合法正则校验过的键值**以 `-c key=value` 显式注入！
   - 额外检测自定义过滤器（`filter.*.smudge|clean|process`、`diff.*.textconv`、`merge.*.driver`）：发现后降级为受限能力并清晰告知用户，不静默运行未知二进制。

### 6.2 恒定 O(1) 进程的三层比对与 Windows CRLF 根治

彻底替换 `packages/coordinator/src/workspaces.ts:148-195` 的 `2*N` 子进程循环与原始字节比对：

1. **步骤 1 — 单进程状态扫描（Single-Flight 合并）**：
   - `git -C <wt_root> status --porcelain=v2 --branch -z --untracked-files=normal --ignore-submodules=dirty -- <subproject_prefix || '.'>`
   - 一次拿到：`branch.oid`、`branch.head`、`branch.upstream`、`branch.ab`（ahead/behind）、所有 staged/unstaged/unmerged/untracked 条目与文件模式。
   - **性能保护**：大仓（10 万文件）默认 `--untracked-files=normal`（不递归展开未跟踪大目录），用户点开具体未跟踪目录时再分页展开；同 Checkout 并发状态请求经 Single-Flight 合并为单次执行。
2. **步骤 2 — Git-Canonical 语义差异（彻底消灭 Windows CRLF 误报）**：
   - 判断**「相对基线 `base_oid`，源树和目标树各自是否真的改了内容」**，绝不用 `sha256(odb_blob)` 直接比 `sha256(disk_bytes)`！
   - 改为利用 Git 自身的内建文本属性（已验证无自定义 filter）：
     - 对源树、目标树各跑 1 次 `git -C <dir> diff --raw -z --no-renames <base_oid> -- <scoped_paths>`（注意：先用 `git diff` 判定 tracked 文件相对 `base_oid` 的实际差异，Git 自动按 `.gitattributes` + 白名单 `core.autocrlf` 做 LF/CRLF 双向归约！）；
     - 同步处理未跟踪文件与删除文件，得到每个路径的三元组语义状态：`(base_blob_oid, source_semantic_state, target_semantic_state)`。
   - **判断矩阵**：
     - `source_changed = (source_semantic_oid !== base_blob_oid) || (source_mode !== base_mode)`
     - `target_changed = (target_semantic_oid !== base_blob_oid) || (target_mode !== base_mode)`
     - 在 Windows CRLF 复现夹具中：主目录干净 -> `target_changed === false`，源树修改 -> `source_changed === true` -> **零冲突，直接可带回！**
3. **步骤 3 — 批量基线读取 + 磁盘原始字节 TOCTOU 锚定**：
   - 需要生成 3-way 合并或 Diff 预览时，通过 **1 个 `git cat-file --batch` 管道进程**一次性拉取所有涉及文件的基线内容；
   - 通过 `Files.statOne()`（并发度 16）读取源、目标磁盘原始字节 `sha256`（`source_disk_sha256`, `target_disk_sha256`）固化进 `preview_id`；
   - `delivery.apply` 落地时直接交给 Host `changes_apply(expected_hash = target_disk_sha256)`，保留**完整逐文件备份与 `changes_restore` 原子撤销能力**！
4. **Windows / macOS 特殊边界处理**：
   - **EOL 与 BOM 保留**：若目标文件原为 `crlf`（或 UTF-8 BOM）而源改动经 3-way 合并产出文本，写回目标时保持目标原有换行符与 BOM 策略，避免整文件 diff 污染。
   - **大小写仅变重命名（`Foo.ts -> foo.ts`）**：交付引擎识别 `case_insensitive_fs && lower(old) === lower(new) && old !== new`，在 Host 原子变更器中执行两步临时名中转（`Foo.ts -> .crossnode-rn-<uuid> -> foo.ts`），同时记录完整回滚备份。

### 6.3 脏现场带入（Carry-Over）与净增量剥离（`SeedManifest`）

当用户主目录有未提交改动并勾选「带入选中的本地改动」创建工作树时：
1. **严格只读源目录**：永不修改源目录磁盘文件或源目录 Git index；
2. **显式处理「同文件既有 staged 又有 unstaged」**：预览清单同时标示该文件的 `staged` 与 `unstaged` 存在状态，默认按磁盘当前内容带入（若文件仅存在于 index 而工作区已删，提示显式勾选「带入暂存版」）；忽略文件（如 `.env.local`）必须二次知情勾选，且默认标记 `excluded_from_default_commit = true`；
3. **持久化 `checkout_seed_manifests` + 轻量快照**：
   - 种子文件原始哈希与（受大小上限控制的）基准内容存放在 Crossnode 私有目录 `<state_dir>/checkout-seeds/<checkout_id>/`（绝不污染用户 `.git/objects`！）；
   - **交付收益**：
     - 交付预览天然支持双视图：**「相对带入现场的 Agent 净增量（默认）」** 与 **「相对 Git `base_oid` 的全部改动」**；
     - Agent 未动过的带入草稿自动标 `carried_over_unchanged` 不重复写回主目录；
     - 若 Agent 修改了用户带入的文件，三方合并自动以 **`seed` 版本作为共同祖先**而非过旧的 `base_oid`！

### 6.4 两种代码交付通道的完整状态机

#### 通道 A：带回选中文件（File Bring-Back）
- **适用场景**：只采纳 Agent 的部分改动、不想引入提交记录、或者主目录当前分支还有其他未提交草稿。
- **流程**：`workspaces.delivery.preview(mode: 'files')` -> 计算三方结果（双方均改文本时，用隔离临时文件调用 `git merge-file -p --diff3` 生成三方合并预览，绝不触碰仓库状态） -> 用户逐文件确认策略（`take_source | take_merged | keep_target | skip`） -> `workspaces.delivery.apply(preview_id, idempotency_key)` -> 按规范锁序认领双树租约 -> 二次核验两端 `generation` + `disk_sha256` -> 委托目标 Checkout 的 `changes_apply` 落盘（不改动目标 Git index！）-> 返回 Host `operation_id`（支持一键 `changes_restore` 撤销）。

#### 通道 B：合入已提交分支（Branch Integration：FF / Merge / Squash）
- **适用场景**：保留清晰 Git 提交历史，或将多次 WIP 提交压缩为 1 个干净提交（`squash`）。
- **Pre-Flight（零副作用预检）**：
  1. 校验源树若有未提交改动则明确列出提示（不偷偷丢弃，也不自动提交）；
  2. 校验目标 Checkout 已检出目标分支、无未决冲突、工作区与 index 干净；
  3. 用 `git merge-tree --write-tree --messages <target_oid> <source_oid>`（Git >= 2.38 探测支持，低版本优雅降级提示）在内存中预演合并结果与冲突文件列表；
  4. **关键补漏 — 未跟踪 / 忽略文件覆盖检查**：运行 `git diff-tree -r --diff-filter=AR --name-only -z <merge_base> <source_oid>`，批量 `fs.lstat` 检查目标 Checkout 磁盘上是否存在同名未跟踪或被忽略的文件，存在即拦截并列出路径！
- **Apply（WAL 意图 + CAS 防重放）**：
  1. 在 `host_git_intents` 写入 `state='pending'` 及 `{ expected_source_oid, expected_target_oid, expected_target_ref, expected_tree_oid, strategy }`；
  2. 认领规范序双树租约 + 按 `git_common_dir_fs_id` 串行化仓库级 Ref 锁；
  3. 执行前二次核验 `HEAD` 与 `target_ref` OID；
  4. 执行：
     - `ff_only`：`git -C <target_wt> merge --ff-only -- <source_oid>`；
     - `merge_commit`：`git -C <target_wt> merge --no-ff --no-edit -- <source_oid>`；
     - `squash_commit`：`git -C <target_wt> merge --squash -- <source_oid>` + 验证结果树后用用户提交信息创建单提交；
  5. **冲突持久态**：若发生真实合并冲突，将 `host_git_intents` 标记为 `conflicted`（记录冲突文件清单、源/目标 OID），前端展示冲突解决卡片，并提供受控的 `git.merge.continue` 与 `git.merge.abort`（均带 `expected_intent_id` 与幂等键）；
  6. **崩溃对账**：进程在步骤 4 中断后重启，通过核查目标 `HEAD`、父提交关系（`git rev-list --parents -n 1 HEAD`）、树 OID 与 `MERGE_HEAD` 精确收敛为 `succeeded` / `conflicted` / `failed` / `unknown`，**绝不重复提交**。

---

## 7. Checkout 生命周期与环境冷启动（Bootstrap）引擎

### 7.1 完整状态机

```mermaid
stateDiagram-v2
    [*] --> preparing : create intent (WAL committed)
    preparing --> bootstrapping : git worktree add ok & host_checkouts recorded
    preparing --> failed : pre-effect error / cancelled before add
    preparing --> unknown : crash mid-git-add (needs reconcile)
    bootstrapping --> ready : seed files + optional bootstrap profile succeeded
    bootstrapping --> ready_degraded : worktree ok, bootstrap script failed/cancelled (user can retry or proceed)
    bootstrapping --> failed : fatal rollback requested
    ready --> missing : directory removed / drive offline
    ready --> drifted : external branch switch / dir identity changed
    missing --> ready : drive reconnected & 4-tuple identity verified
    drifted --> ready : owner confirms rebind (checkout_generation++)
    ready --> removing : cleanup intent + draining lease acquired
    ready_degraded --> removing
    missing --> removing : detach metadata only / safe prune
    drifted --> removing
    removing --> removed : worktree removed (+ optional CAS branch delete)
    removing --> partial : worktree removed, branch delete failed (reconcilable)
    removing --> unknown : crash mid-remove (needs reconcile)
```

### 7.2 安全环境引导（Owner-Registered Bootstrap Policy）

借鉴 Claude Code `WorktreeCreate` 与 Codex Setup Script 的工程价值，但遵循 Crossnode **「仓库内容不可自授权」** 铁律：

```ts
export interface ProjectWorktreeBootstrapPolicy {
  version: 1;
  /** 默认托管工作树存放根目录（在主目录与 state_dir 之外） */
  default_base_dir: string | null;
  /** 子目录项目默认检出策略 */
  subproject_checkout_mode: 'sparse_subproject_only' | 'repo_full_with_subproject_jail';
  /** Owner 显式声明自动复制的本地忽略文件（相对路径，禁止通配符扫敏感根目录） */
  auto_seed_ignored_paths: string[]; // 例如 ['.env.local', '.env.test']
  /** 可选：Owner 已注册的 command_profile_id（如 pnpm-offline-install），绝不自动执行仓库脚本 */
  bootstrap_command_profile_id: string | null;
  /** 可选：Owner 在项目设置里填写的准备命令（如 npm ci），设置后优先于上面的 profile；在新工作树根目录用默认 Shell 执行 */
  bootstrap_command: string | null;
  /** 失败策略：引导命令失败时保留工作树为 ready_degraded（可重试或继续），不浪费已建好的树 */
  on_bootstrap_failure: 'degrade_and_keep' | 'abort_and_cleanup';
  /** 保守回收提示策略（仅提示，永不静默删除脏树或未合并分支） */
  retention_hint: { suggest_cleanup_after_merged: boolean; max_idle_days: number | null };
}
```
- **异步无阻塞体验**：建树 + Bootstrap 在后台可观测任务执行（SSE 实时推送阶段：`resolving_ref -> creating_worktree -> copying_seeds -> running_bootstrap -> ready`），**期间不占用模型并发名额**，用户可随时取消！
- **Bootstrap 命令环境变量**：仅注入 `CROSSNODE_PRIMARY_ROOT`、`CROSSNODE_CHECKOUT_ROOT`、`CROSSNODE_CHECKOUT_BRANCH`、`CROSSNODE_BASE_OID` 与安全最小系统环境。
- **准备命令 `bootstrap_command`**：最长运行 30 分钟；失败时工作树保留为 `ready_degraded`，`bootstrap_error` 带命令和输出末尾。移除工作树会先停止还在运行的命令；Crossnode 在命令运行中关闭时，下次启动把它记为中断，不自动重跑。

### 7.3 2-Stage 引用计数与保守清理（零误删保证）

执行 `workspaces.cleanup.preview(checkout_id)` 返回结构化 **Safety Proof**：
1. **所有权检查**：`kind === 'external_worktree'` 时默认操作为 `detach_only`（只解除 Crossnode 登记，不触碰用户外部目录）。
2. **全域活跃引用扫描**（聚合 Coordinator + Host）：
   - `active_conversations`（未归档/未删除且绑定的会话数，含当前会话列表）
   - `active_turns_or_jobs`（运行中/排队中/待恢复的 Session、Team Job、Squad Run）
   - `active_resources`（绑定此树的运行中 Terminal、Dev Service、Verification、Pending Approval、Unknown Operation）
   - 若存在任意活跃运行资源或待对账操作 -> **硬阻止清理**（`CLEANUP_BLOCKED_BY_ACTIVE_REFS`）。
3. **Git 7 项未交付证明**：
   - Staged 改动、Unstaged 改动、Untracked 文件、用户修改过的 Ignored 文件、未合入目标分支的独立提交（`git rev-list --count <base_or_target>..HEAD`）、无分支指向的 Detached 提交、脏 Submodule。
4. **2-Stage 原子执行**：
   - **Stage 1**：在 `checkout_write_leases` 原子认领 `owner_kind = 'cleanup', state = 'draining'` 租约（立刻阻断任何新会话/任务挂载到正在删除的目录！）。
   - **Stage 2**：二次核验预览哈希 -> 执行受保护的 `git worktree remove -- <wt_root>`（除非用户显式确认 `force_dirty: true` 且匹配 `preview_id`，否则不传 `--force`；**严禁调用全仓 `git worktree prune`**）。Windows 上先解除树内的目录联接（junction）：Git for Windows 的 `worktree remove --force` 会沿联接删除目标目录里的文件，例如链接到主目录的 `node_modules`。
   - **Stage 3（独立确认项）**：若用户勾选 `delete_managed_branch: true` 且分支确属 `managed_branch_ref`，使用 **`git update-ref -d <branch_ref> <expected_branch_oid>`（CAS 删除）**！若目录已删但分支因期间出现新提交而 CAS 失败，精准落账为 `partial`（`worktree_removed: true, branch_deleted: false`），绝不静默丢提交。

---

## 8. 周边子系统全链路收口清单

所有历史代码中直接访问 `host.files` / `host.files.root` 的模块统一改造如下：

| 模块 | 当前硬编码源码位置 | V2 改造规范 |
|---|---|---|
| **变更卡片** | `coordinator/src/conversation-changes.ts:137` (`conversation_change_roots(project_id PK)`) | 表主键改为 `(project_id, checkout_id)`；每条 `conversation_file_changes` 写入 `checkout_id` 与 `checkout_generation`；历史旧行默认回填 `primary` |
| **独立验证** | `coordinator/src/verifications.ts:35-72` (`quiescent()` 锁全项目) | `verifications.run` 增加可选 `checkout_id`（默认从关联 `job_id` 或主目录解析）；`quiescent(host, checkoutId)` **仅校验目标 Checkout 无活跃写者/命令**；`manifest` 与验证结果锚定 `{ checkout_id, checkout_generation, head_oid, tree_fingerprint }`，目标变化即标 `stale` |
| **开发服务** | `coordinator/src/services.ts:12,71,95` | `services` 表增加 `checkout_id TEXT NOT NULL DEFAULT 'primary'`；启动时检查目标 Checkout 空闲及端口唯一性，并以 `ctx.root` 为 `cwd` 启动 |
| **本地文件预览 & 浏览器** | `coordinator/src/project-file-preview.ts:32-36`, `task-browsers.ts` | `file:///` 预览按调用 Grant / 会话绑定的 `ctx.files` 解析与校验，支持双 Worktree 各自预览独立前端构建产物 |
| **用户终端** | `coordinator/src/terminals.ts`, `terminal-targets.ts:29` | 终端归属解析会话/Team Job 绑定的 `checkout_id`，本地终端默认 `cwd = ctx.root`；活跃终端计入 Checkout 清理引用计数 |
| **制品（Artifacts）** | `coordinator/src/artifacts.ts:87` | `artifacts.register` 支持 `checkout_id` 并记录来源 `{ checkout_id, checkout_generation }`；跨会话读取仍受 `grant.artifact_ids` 严格授权 |
| **任务交接（Tasks）** | `coordinator/src/tasks.ts:23-26,87` | `handoffs` 载荷新增可选 `code_anchor: { checkout_id, base_oid, candidate_oid, candidate_tree_oid, seed_manifest_id?, verification_ids[] }` |
| **Team / Squad 调度** | `coordinator/src/team-service.ts:339,706-775`, `squad-service.ts` | `team_jobs` 新增 `checkout_policy: 'inherit' | 'isolated_worktree' | 'pinned_checkout'` 与固化 `checkout_id`；发 Grant 时自动带上 `grant.checkout`；审查 Job 可只读绑定开发 Job 的 `checkout_id` 并行审查；测试 Job 可串行接管同树写租约或从 `candidate_oid` 另开验证树 |
| **列表投影** | `coordinator/src/projection-store.ts:125-165` | `ThreadShell` 增加 `checkout: { id, kind, branch_label, status }`（纯 SQLite 批量 JOIN，**0 Git 进程**） |

---

## 9. 核心数据库 DDL 与管理 API 契约

### 9.1 P0 Host SQLite 新增表（`operations.sqlite`）

```sql
CREATE TABLE IF NOT EXISTS host_checkouts (
  checkout_id           TEXT PRIMARY KEY,
  kind                  TEXT NOT NULL CHECK (kind IN ('primary','managed_worktree','external_worktree')),
  worktree_root         TEXT NOT NULL,
  code_root             TEXT NOT NULL,
  subproject_prefix     TEXT NOT NULL DEFAULT '',
  root_fs_id            TEXT NOT NULL,
  git_common_dir_fs_id  TEXT,
  git_worktree_dir_fs_id TEXT,
  physical_key          TEXT NOT NULL,
  generation            INTEGER NOT NULL DEFAULT 1,
  base_oid              TEXT,
  managed_branch_ref    TEXT,
  checkout_mode         TEXT NOT NULL DEFAULT 'full' CHECK (checkout_mode IN ('full','sparse_subproject')),
  status                TEXT NOT NULL CHECK (status IN ('preparing','bootstrapping','ready','ready_degraded','missing','drifted','removing','removed','unknown')),
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS host_checkouts_active_physical
  ON host_checkouts(physical_key) WHERE status NOT IN ('removed');

CREATE TABLE IF NOT EXISTS host_repo_authorizations (
  git_common_dir_fs_id  TEXT PRIMARY KEY,
  repo_root             TEXT NOT NULL,
  subproject_prefix     TEXT NOT NULL,
  scope                 TEXT NOT NULL CHECK (scope IN ('subproject_only','repo_worktree_managed')),
  granted_at            TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS host_git_intents (
  operation_id          TEXT PRIMARY KEY,
  idempotency_key       TEXT NOT NULL UNIQUE,
  request_hash          TEXT NOT NULL,
  op_kind               TEXT NOT NULL,
  source_checkout_id    TEXT,
  target_checkout_id    TEXT,
  expected_json         TEXT NOT NULL,
  state                 TEXT NOT NULL CHECK (state IN ('pending','running','succeeded','conflicted','failed','partial','unknown')),
  result_json           TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);
-- operations 表平滑增量列（保留老数据 NULL -> 视为 primary）
-- ALTER TABLE operations ADD COLUMN checkout_id TEXT;
-- ALTER TABLE operations ADD COLUMN checkout_generation INTEGER;
```

### 9.2 Coordinator SQLite 新增/扩展表（`coordinator.sqlite`）

```sql
-- 1. 物理写租约 + 单调 epoch（防跨项目别名与旧请求重入）
CREATE TABLE IF NOT EXISTS checkout_lease_epochs (
  physical_checkout_key TEXT PRIMARY KEY,
  last_epoch            INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS checkout_write_leases (
  physical_checkout_key TEXT PRIMARY KEY,
  project_id            TEXT NOT NULL,
  checkout_id           TEXT NOT NULL,
  checkout_generation   INTEGER NOT NULL,
  lease_epoch           INTEGER NOT NULL,
  owner_kind            TEXT NOT NULL,
  owner_id              TEXT NOT NULL,
  state                 TEXT NOT NULL CHECK (state IN ('active','draining')),
  drain_reason          TEXT,
  acquired_at           TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);

-- 2. 会话 / 回合 / 团队任务绑定（conversations/conversation_turns/team_jobs 增加 checkout_id / checkout_generation 列）
-- 3. 脏现场带入种子清单
CREATE TABLE IF NOT EXISTS checkout_seed_manifests (
  checkout_id                 TEXT NOT NULL,
  rel_path                    TEXT NOT NULL,
  seed_kind                   TEXT NOT NULL CHECK (seed_kind IN ('working_tree','index_only','deleted','ignored_copy')),
  source_disk_sha256          TEXT,
  seed_disk_sha256            TEXT,
  seed_blob_relpath           TEXT,
  mode                        TEXT,
  line_endings                TEXT,
  excluded_from_default_commit INTEGER NOT NULL DEFAULT 0,
  created_at                  TEXT NOT NULL,
  PRIMARY KEY (checkout_id, rel_path)
);

-- 4. 交付 / 合并 / 清理预演快照（绑定两端 generation + OID + 过期时间）
CREATE TABLE IF NOT EXISTS checkout_action_previews (
  preview_id            TEXT PRIMARY KEY,
  project_id            TEXT NOT NULL,
  action_kind           TEXT NOT NULL CHECK (action_kind IN ('delivery_files','delivery_merge','cleanup','commit')),
  source_checkout_id    TEXT,
  target_checkout_id    TEXT,
  inspection_hash       TEXT NOT NULL,
  plan_json             TEXT NOT NULL,
  expires_at            TEXT NOT NULL,
  created_at            TEXT NOT NULL
);

-- 5. 轻投影缓存（projects.list / ThreadShell 热路径 0 Git 进程）
CREATE TABLE IF NOT EXISTS checkout_status_cache (
  project_id            TEXT NOT NULL,
  checkout_id           TEXT NOT NULL,
  head_ref              TEXT,
  head_oid              TEXT,
  detached              INTEGER NOT NULL DEFAULT 0,
  ahead                 INTEGER,
  behind                INTEGER,
  dirty_staged          INTEGER NOT NULL DEFAULT 0,
  dirty_unstaged        INTEGER NOT NULL DEFAULT 0,
  dirty_untracked       INTEGER NOT NULL DEFAULT 0,
  conflicted            INTEGER NOT NULL DEFAULT 0,
  status                TEXT NOT NULL,
  observed_at           TEXT NOT NULL,
  PRIMARY KEY (project_id, checkout_id)
);
```

### 9.3 分级能力声明（`backend-capabilities.ts`）

严禁沿用旧的 `features.workspaces: true` 笼统代表全部能力，按阶段精确暴露细粒度能力标志，保证新旧客户端/Host 优雅降级：

```ts
checkout_read_summary: true,        // Batch A: 项目/会话只读 Git 摘要、发现外部树、分页历史
checkout_session_binding: true,     // Batch B: 会话/Team/Grant/Host/OS 沙箱/CNS 完整 Checkout 绑定与写租约
checkout_bootstrap: true,           // Batch B+: Owner 注册的环境引导策略与可取消异步建树
checkout_git_delivery: true,        // Batch C: 三方文件带回（CRLF 修复）、分支合并（FF/Merge/Squash）、Seed 净增量、安全 GC
checkout_remote_delivery: false,    // Batch D: Fetch / Push / PR（独立开关）
```

---

## 10. 分批落地路线与硬性验收门禁

### Batch A：只读可观测层 + Windows CRLF 根治（零风险先行）
- **核心改动**：
  - `p0-host/src/git.ts`：引入安全配置白名单透传、porcelain v2 `-z` 解析器、Single-Flight 并发合并、批量 `cat-file --batch`；
  - `coordinator/src/workspaces.ts`：修复 Windows CRLF 假冲突缺陷（纳入回归测试 `tests/workspaces-services.test.ts`）；
  - `coordinator/src/projection-store.ts`：新增 `checkout_status_cache` 与 `ThreadShell.checkout`，验证 **20 项目加载列表 Git 子进程数 = 0**；
  - 新增 `git.worktrees.discover`（解析 `worktree list --porcelain -z` 与子目录授权探测）。
- **放行门槛**：非 Git、无首次提交、子目录仓库、detached HEAD、冲突态、离线盘全部分辨准确；Windows CRLF 专项测试通过；项目列表热路径 P95 退化 ≤ `max(10%, 5ms)`。

### Batch B：单 Host 多 Checkout 隔离引擎（最核心里程碑）
- **核心改动**：
  - `p0-host/src/host.ts` + `store.ts` + `files.ts` + `sandbox.ts` + `media.ts`：落地 `host_checkouts`、`PhysicalCheckoutIdentity`（`bigint` + 双向锚定）、`CheckoutExecutionContext`、分区 `checkoutBusy` & `runningCommandEffects`、`Grant.checkout`（保留 v1 字节兼容）、`ApprovalEnvelope v2`、OS 沙箱按树隔离 + `GIT_OPTIONAL_LOCKS=0`、`changes_restore` 按树校验；
  - `coordinator/src/execution-scheduler.ts`：集成 `checkout_write_leases`（`lease_epoch` + `draining` 排空态）与原子选票；
  - `coordinator/src/conversations.ts` + `sessions.ts` + `conversation-runtimes.ts` + `team-service.ts`：接入 `work_location`、扩展 `runtimeBinding` 与 `durableBinding v2`、禁止本地 CLI 透传原生 `--worktree`；
  - 周边 7 大子系统（`conversation-changes`、`verifications`、`services`、`project-file-preview`、`terminals`、`artifacts`、`tasks`）全部切入 `checkout_id`；
  - 子目录仓库双模建树（优先 `sparse_subproject_only`）与 Owner Bootstrap Policy。
- **放行门槛**：
  1. **双树同名文件真并行**：两会话（含至少一组 **Linux 远端 Agent + Windows 本地项目**）同时改同名 `src/app.ts`、各自跑测试、断网重连、恢复观察，断言主目录与另一树的内容、index、HEAD 零污染；
  2. **跨树审批防御**：在树 A 触发审批，尝试重放/错绑到树 B，必须被 Host 拦截；
  3. **沙箱越界防御**：`workspace_sandbox` 下命令可写树 A，写主目录或主仓 `.git/config` 被 OS 内核拦截；
  4. **老会话/老回执 100% 回归通过**。

### Batch C：安全交付、分支合并与引用计数回收
- **核心改动**：
  - 落地 `checkout_seed_manifests`（带入未提交/忽略文件 + Agent 净增量剥离）；
  - 落地 `workspaces.delivery.preview / apply`（3-way `merge-file`、EOL/BOM 保留、Windows 大小写重命名两步跳、委托目标树 `changes_apply` 可回滚）；
  - 落地 `git.commit`（子目录索引前缀校验 + CAS）与分支合入（`ff_only` / `merge_commit` / `squash_commit` + `merge-tree` 预演 + 未跟踪/忽略文件覆盖预检 + 冲突持久态继续/中止 + 崩溃对账）；
  - 落地 2-Stage 引用计数 `workspaces.cleanup.preview / apply`（`draining` 锁 + 7 项未交付证明 + CAS 分支删除）。
- **放行门槛**：故障注入测试覆盖建树/提交/合并/带回/清理**副作用前后强制杀进程**，以原 `idempotency_key` 恢复均收敛到唯一确定状态，零丢草稿、零重复提交、零误删分支。

### Batch D：对外协作（Fetch / Push / PR）
- 复用项目机原有 Git/托管凭据，独立确认远程目标 ref 与待发布提交，PR 创建带幂等防重；离线开发与本地闭环零依赖。
