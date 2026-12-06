# 新会话的初始上下文

后续更新：2026-11-11 的 [CNS 内存管理](CNS_MEMORY_MANAGEMENT_20261111.md) 使准备与保留时间受节点资源预算约束；内存不足时延后初始化，自动到期必须确认闲置。本文初始接口与隔离读数证据继续有效，五分钟不再表示无条件停止正在初始化的任务。

用户于 2026-11-11 选择：新建会话时提前绑定正式 Claude 会话，在第一条消息前读取初始用量，并将同一会话交给首次发送。

## 原生接口依据

固定 SDK `0.3.312` 的 `Query.getContextUsage({ detail: 'summary' })` 可以在开放但尚未产生 user 消息的输入流上调用。`summary` 使用已有用量及本地估算，不调用 token-count API。默认 `full` 会进行按类别的 token-count 网络请求，本功能不使用它。

`SpareProcess` 没有公开的上下文读取方法；应先通过公开 `claim()` 绑定实际 cwd、配置和权限模式，保持输入流开放且不发送消息，再对返回的 Query 查询。停车目录里的上下文不能当作正式会话上下文。claim 会执行原生会话初始化和 SessionStart 等步骤，零用户消息不等于没有初始化行为。

来源：[TypeScript Query](https://code.claude.com/docs/en/agent-sdk/typescript#query)、[上下文返回类型](https://code.claude.com/docs/en/agent-sdk/typescript#sdkcontrolgetcontextusageresponse)、[SpareProcess](https://code.claude.com/docs/en/agent-sdk/typescript#spareprocess)。

真实隔离验证（美9区 dev，CLI 2.1.322、SDK 0.3.312）：原生 initialize 后、SDK query 开放输入流、SDK spare 公开 claim 后，三条路径均可在零用户消息时读取 summary。默认原生夹具返回 12181 / 1000000 tokens；关闭配置来源、钩子、工具且没有系统 preset 的 SDK 夹具返回 0 / 1000000。这些是各自夹具的真实值，不能复用为生产会话的固定初值。

## 展示与边界

- 尚在建立正式会话时显示“初始化中”。
- 成功读取后显示“初始上下文”，带 token 数、原生窗口容量和“估算”标记；数值来自当前实际已加载的配置。
- 查询不可用、初始化尚未完成或准备资源已失效时，不编造 0% 或模型容量；发送能力不依赖一次用量读取成功。
- 初始资源归属 conversation、实际节点身份、成员及配置、模型、权限模式、worker 租约；配置变更或切换空会话后旧读数失效。
- 首次实际输入仍按正常路径取得项目权限和 grant；初始化本身不颁发项目操作权限。第一条消息和工具目录进入后，正常用量采样继续更新。
- 空会话沿用单节点数量上限和五分钟有效期；只有显式创建或选中空会话触发准备，本机 dashboard 轮询不启动 CLI。
- 这不是任意原生历史 ID 的离线精确计数服务。仍以已绑定进程的上下文为准。

## 前端交接

`DashboardSnapshot.context_phase` 区分 `initializing/initial/unavailable`。`ui-dashboard.tsx` 负责状态、估算说明和数值呈现；`lib-dashboard-reading.ts` 在初始绑定失效时清除旧上下文，同时保留独立账号额度的合并策略。不能因为模型名称相同就跨账户或配置保留初始读数。

## 验证结果

2026-11-11 美9区完整链路使用实际保存的节点与成员配置，经生产 `ConversationRuntimes.prepareFreshConversation`、CNS 和 SDK 建立独立测试会话。读数为 **14118 / 1000000 tokens，1.4118%，estimated**，模型为 `claude-opus-5-5`；从准备开始到读数出现为 **6169.54 ms**，包含连接和组件准备。这是一条实测记录，不是固定初值或延迟保证。

- 没有发送 user 消息或模型推理任务，没有新建真实会话轮次或颁发项目 grant；测试 Host 收到的项目工具请求为 0。
- 本机反复读取复用同一进程和数值；配置失效后旧读数立即不可用。测试结束已确认停止自有 worker，并删除其隔离目录；未改实际用户会话或生产 catalogue。
- 完整链路实测发现启动早期 observer 未同步会短暂显示不可用。随后修正为：从未收到样本的启动阶段显示初始化中；已有样本后断线必须隐藏旧值。该修正由协调器隔离用例验证，未为文案变化重复运行服务器实验。
- 最终 16 个相关测试文件共 **187 项：186 通过，1 跳过，0 失败**。跳过的是需要独立真实 DSH 环境的加载用例。覆盖原生权限、SDK 交互/停止、准备领用、首轮原生 ID 一致性、租约、持久日志/观察恢复、初始用量浏览器呈现和原有额度保留。
- `npm run check` 通过。前端两处相关文件 lint 为 0 错误，仍有 5 个原有 Hooks 告警，本任务未机械修改其生命周期。

证据目录：`.scratch/initial-context-20261111/`。`host-flow.json` 记录完整真实链路；`probe-native.json`、`probe-sdk.json`、`probe-production-method.json` 分别记录公开接口与运行器验证；`final-tests.log`、`final-check.log` 记录最终回归。

## 构建与加载

远端组件已构建，真实隔离链路使用该构建。最终前端 `dist/workbench` 与 Host `dist/native/workbench-host.mjs` 于 2026-11-11 15:37 CST 构建完成。结束时未检测到运行中的 Crossnode 桌面或 workbench Host；下次正常打开时加载新版。这里没有宣称日常桌面已加载或实际用户会话已点选验收。已有会话、历史、上下文 ID、授权和恢复数据未迁移。
