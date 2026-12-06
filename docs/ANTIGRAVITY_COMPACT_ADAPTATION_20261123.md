# Crossnode × agy CLI：原生 `/compact` 故障分析与适配

日期：2026-11-23。范围：Crossnode 的 Antigravity ACP 会话，重点是远端 Windows 冷恢复（重启后用新的 Worker 加载原有会话）。

**结论：可以适配。** `/compact` 由 agy 原生压缩当前会话，Crossnode 不生成摘要，也不新建会话替代压缩。更新后的持久 Worker 已在学校主机 `agy 1.5.14` 上通过隔离实测：冷恢复后第一条操作就是 `/compact`，原生存储新增检查点，并能在同一个会话中继续对话。

## 1. 为什么之前修完仍然报错

[上一轮兼容修复](ANTIGRAVITY_SESSION_COMPAT_REVIEW_20261123.md)解决的是持久轮次的入口：此前 `durableBinding()` 会拒绝带 `control` 的远端请求，报 `Durable turn context is invalid.`。修复后，合法的 `/compact` 可以继承同节点、同 Provider 的已落定父轮次及原生会话 ID。截图里的两次失败都已通过这一步，并启动了与当时构建哈希一致的远端 Worker；两次都没有向 agy 发送 `session/prompt`。

| 时间（北京时间） | 现场证据 | 判断 |
| --- | --- | --- |
| 01:59 | `session/load` 启动；agy 通过 Windows 凭据管理器认证，但 Google `loadCodeAssist` 多次返回 `EOF`，无法取得模型配置。 | `NETWORK_UNREACHABLE` 是当时的上游连接故障。日志不能确定是哪段网络或代理断开；不是账号掉线，也不是 `/compact` 执行失败。 |
| 02:02 | agy 成功找到原会话，并通告 27 个模型；Worker 随后在能力预检时报 `SESSION_CONTROL_UNSUPPORTED`。 | Crossnode 把“新进程尚未收到命令通告”当成了“这个版本不支持”。命令还没发出去。 |

这条会话此前也在 01:17 冷恢复过。普通消息开始后约 22 ms，Crossnode 才记录到包含 `compact` 的命令通告。进一步在独立会话抓线：`session/load` 的返回体没有命令清单，约 **13 ms** 后才收到 `available_commands_update`。这个数值是一次实测，不是协议规定；[ACP 规范](https://agentclientprotocol.com/protocol/slash-commands)允许命令清单异步到达或更新。

普通消息不需要等这份清单，晚到不影响发送。旧 Worker 却在调用 Antigravity 的 `control()` 之前立即读取 `capabilities.compact`，把 `undefined` 算成 `false`，随后关闭 Worker。页面之所以还能列出 `/compact`，是因为它可以读到之前的命令通告；历史显示数据不等于刚重启的 agy 实例已经完成通告。

## 2. 解决思路

1. **由适配器在执行前判断能力。** [持久 Worker](../packages/agent-host/src/persistent-runner.ts#L931)不再用同步布尔值提前拒绝 Antigravity 控制轮；[适配器](../packages/agent-host/src/antigravity-runtime.ts#L601)在当前会话尚无清单时等待最多 **1.5 秒**，收到即继续。已有清单的常驻会话和普通消息不受等待影响。
2. **区分未知与明确不支持。** 当前清单包含 `compact` 才发送；明确缺少（包括空列表）时报 `SESSION_CONTROL_UNSUPPORTED`，等待超时则报 `ANTIGRAVITY_COMMANDS_UNAVAILABLE`。等待时取消或进程关闭也不提交请求。不靠 CLI 版本、历史缓存或重试来猜测执行能力。
3. **只发送原生裸命令。** 向已恢复的同一个 `sessionId` 发出一次 `session/prompt`，内容为 `[{"type":"text","text":"/compact"}]`。不附加 Crossnode 授权文本或自定义指令，不自动重发。虽然 agy 官方文档描述了 `/compact <message>`，它还会继续处理那条消息，因此不作为这里的纯维护操作。[发送实现](../packages/agent-host/src/antigravity-runtime.ts#L949) · [官方 `/compact` 文档](https://antigravity.google/docs/commands/compact/)
4. **让菜单和执行各用正确的证据。** Coordinator 可以接收 Antigravity 常驻 Worker 的命令目录，缓存保留经过校验的 `slash_commands`，包括明确空列表。历史通告仍可用于显示回退，但不能授权新进程执行。原有会话血缘、工具权限和网络诊断不放宽。[目录缓存](../packages/coordinator/src/model-catalog-cache.ts#L44) · [菜单能力读取](../packages/coordinator/src/backend.ts#L155)

## 3. 验证、构建与生效状态

- **为什么旧测试漏过：** 旧的常驻测试先跑了两轮普通消息，第三轮才 `/compact`，并断言从未调用 `session/load`。目录探针对迟到通知的等待也没有覆盖真正执行 `/compact` 的 Worker。[旧测试](../tests/antigravity-session-compatibility.test.ts#L713)
- **新增回归：** 用生产持久 Worker，在模拟远端 Windows 环境把 `/compact` 作为 `session/load` 后第一条指令。通告延迟时，只向原会话发送一次裸命令；明确空列表、沉默超时及等候中取消时，均不发送。[Worker 回归](../tests/antigravity-slash-commands.test.ts#L235) · [沉默与取消](../tests/antigravity-slash-commands.test.ts#L210) · [目录缓存回归](../tests/model-catalog-cache.test.ts#L27)
- **学校主机真实验证：** 新构建 `crossnode-persistent-session.mjs` 的哈希与构建清单一致。在隔离会话中，持久 Worker 冷恢复后提交原生 `/compact` 并收到 `end_turn`；独立核实原生存储新增检查点；下一条消息仍在相同原生会话，正确回忆压缩前的合成短码。没有对原故障会话执行压缩。
- **静态与构建：** `npm run check`、修改文件的 ESLint、远端 Worker、工作台及桌面 Host 构建通过。扩展回归 **196/197**；唯一失败的是一项 [Claude 压缩前的操作状态检查](../tests/conversation-controls.test.ts#L116)，其 `unknown-command` 用例期待拒绝，但现有存储规则仅拦截 `accepted` 和 `running`；本次未修改该规则。
- **桌面状态：** 构建后暂存了桌面更新；随后核实桌面和 `workbench-host.mjs` 已于 02:45 从 `D:/PythonCode/Agent/work/dist/native` 重新启动。已确认当前进程加载新 Host；未在原故障会话里代用户重发 `/compact`，也不把隔离 Worker 验收视为已实测原桌面会话。

相关档案：[Antigravity 原生接口与验收记录](ANTIGRAVITY_NATIVE_INTERFACES.md#2026-11-23-补充冷恢复后的原生-compact-实测)。
