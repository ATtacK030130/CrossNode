# 插话与持久运行的分支身份修复

日期：2026-11-11。

## 已证实的原因

旧实现允许普通会话在尚未建立 `conversation_branches` 记录时启动持久运行，保存的 `owner.branch_id` 为 `null`。运行中第一次插话调用 `ensureBranch()`，将同一条隐式原始路径实体化为确定的 `branch-original-*`。下一条云端事件提交时，协调器将这次记录补全误判为运行所有者变化，报 `VERSION_CONFLICT: Durable turn owner changed.`，退出清理又把尚未结算的插话标记为 `CONTROL_INTERRUPTED`。

这不是 Claude 缺少插话能力，也不是 MCP 连接故障。插话继续使用原生输入流及独立 UUID；`priority: now` 的消息仍以对应原生回执确认接收，不把写入管道、排队或本地显示当作模型已读取。

## 修复约束

- 新运行在持久身份登记之前，事务内固定原始分支身份。
- 兼容旧的空分支身份，只允许确定的原始分支实体化：无父分支和来源轮次、没有其他分支、完整路径与原隐式路径一致，且最后一轮仍是当前持久运行；其他绑定字段必须完全相同。
- 绑定迁移与持久游标、事件和投影提交保持原子性。真实分支切换、新轮次、上下文、节点、授权、配置及运行租约变化仍拒绝。
- 未确认插话不得自动重发；恢复原会话不能伪造送达、成功或模型完成。
- 不更改原生会话 ID、历史目录或工具权限，不引入新插话协议。

## 接口依据

- 官方：[Streaming input](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode)。
- 锁定 SDK：`@anthropic-ai/claude-agent-sdk` **0.3.312**，`SDKUserMessage`、`Query.streamInput()` 与现有原生输入适配。
- 本次修改的是 Crossnode 协调器的分支身份，不变更 Claude 原生接口。真实目标 CLI 版本、隔离验收和当前会话修复证据见下方结果。

## 验证与运行状态

已完成源码、当前会话恢复、回归、真实服务器隔离验收及新版 Host 构建与重启。

- `npm run check` 通过。17 个相关测试文件共 **255 项通过、0 失败、0 跳过**，其中新增 19 项持久身份回归；覆盖原始分支固定、旧绑定兼容、事务回滚、重复帧、重启重附加、停止/恢复，以及真实分支、路径、新轮次、grant、profile、request、context、node、lease、native ID 变化拒绝。日志：`regression.log`（177 项）和 `regression-context.log`（78 项）。
- 真实服务器为美5区，root 登录、dev 执行、Claude CLI **2.1.311**。使用独立临时 Host/Backend/CNS/持久 worker/gate/配置/原生历史和回环模拟模型，正式模型调用为 0。新会话和旧空绑定实体化两场景均通过；原生接收回执、UUID、`now` 优先级、started/completed 生命周期匹配。每场景主输入、插话、明确续话各提交一次，由同一个实际输入进程处理；另有一个未承载用户输入的预热进程，不能将它计为第二次执行。
- 新会话场景实际重置隔离控制连接的 SSH TCP，原轮完成、明确下一轮保持同一原生上下文。插话前后原 grant 内容一致，终态后撤销；没有项目操作。所有隔离进程已停止，云端临时根已删除。完整边界及早期测试构造失败记录保留在 `SERVER_REPORT.md` / `SERVER_FINAL_REPORT.json`，不能把模拟模型结论扩大为真实模型质量或延迟结论。
- 目标生产会话已先在一致性备份上演练，再从原游标补回 **17** 帧真实云端日志。原插话确有 `accepted/native_queue` 回执并已 started；随后整个运行有实际 `cancelled` 终态。按这些事实核对本地状态，不把插话标为完成。原生 ID、历史目录、原输入和 grant 均保留，原 grant 保持撤销。保留最初 `VERSION_CONFLICT` 和未确认错误的审计来源，不重新发送任何主输入或插话，不新增模型调用。
- 当前会话的 `deriveNativeRecoveryEffects` 仍保守返回 `unconfirmed`：一个流式工具草稿被原生 `abandoned_blocks` 明确撤弃，该分析函数尚未解释它。本次使用实际持久终态补读路径，不伪造工具结果或将该函数结论改成 settled。
- 本地 `dist/native/workbench-host.mjs` 于 **12:38:58 CST** 构建；确认无运行中任务后正常退出并重开 Crossnode，新 Host 于 **12:41:10 CST** 启动，已加载构建后的版本。此次未改 Claude 原生适配或 CNS 代码，因此不需要为本次身份修复替换生产云端组件。

当前会话恢复结果：`current-session-restored.json`。恢复前一致性数据库备份：`catalogue-before-repair-2026-11-11T04-37-42-108Z.sqlite`。恢复脚本有固定目标、旧状态、版本、最新轮次、游标、日志哈希、原生身份、已关闭进程及授权核对，已恢复后不能盲目重复执行。

证据目录：`.scratch/interjection-branch-20261111/`。
