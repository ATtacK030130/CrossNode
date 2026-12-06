# Claude 完成后的只读回执与旧运行退休

## 实际问题

2026-11-12，“视频中的控件效果”会话的新消息在模型启动前失败，错误 `RUNTIME_IDLE_UNCONFIRMED`。本地已保存上一轮 `crossnode.runtime.done`（completed、reusable），真实美5区 journal 在该游标之后只有一次 dashboard 和一次 `crossnode.runtime.native_metadata`。后者是标题/账号元数据查询的回执，不是新用户输入。旧退休校验只接受 dashboard，因此误判仍有执行活动。

## 修复

`remote-durable-retirement.ts` 在已有完成游标之后，容许同一控制 lease、同一 session_id、带查询关联 ID 的三类只读回执：native_metadata、model_catalog、mcp_status。查询关联 ID 与执行轮 ID 分开校验。继续核验所有帧的日志序号、字节位置、归属和最终文件稳定性。

新输入、模型/工具输出、MCP 重连等有状态操作、不同会话或 lease 的回执仍拒绝退休。没有新增模型调用、自动重发、授权或会话切换。本次只修改 Crossnode 自有日志分类，没有改 Claude SDK 接口。

## 来源与版本

- 官方查询方法语义：[Agent SDK TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript)。2026-11-12 查阅；`accountInfo()`、`supportedModels()`、`mcpServerStatus()` 与发送用户输入为不同能力。
- 本项目固定 SDK 0.3.312；实际美5 CLI 查询为 2.1.311。版本实测只证明该节点。
- `RuntimeControlInbox` 已将上述查询回执写入同一 durable journal，这是 Crossnode 实现细节，并非 Claude 官方协议帧。

## 验证与当前会话

本地退休守卫 21 项通过，包含新增只读回执与跨会话/lease、后续模型输出、新输入等拒绝条件。退休、原生控制、模型元数据、持久会话恢复共 6 个测试文件 90 项全部通过。真实美5 Linux、dev 身份隔离夹具验证三类只读后续可退休，MCP 重连和模型事件不可退休；没有模型调用、没有生产目录写入，夹具目录已清理。

当前会话另行使用生产守卫退休已确认闲置的旧 worker，独立退出验证返回 `OWNED_RUNTIME_STOPPED`，然后通过 `Sessions.markDurableRuntimeRetired()` 保存结果。原 native ID、会话目录与历史保持不变，失败消息未自动重发。操作前备份了本地数据库。

只读观察、隔离验证和恢复报告位于 `.scratch/claude-idle-20261112/`，其中本地诊断证据不随源码包发布。源码修复仍需新版 Host 构建加载；当前会话的旧运行标记修复已经生效。
