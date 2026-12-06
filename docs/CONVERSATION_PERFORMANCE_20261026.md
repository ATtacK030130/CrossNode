# 会话流式显示与桌面启动优化

## 本轮变更

- DSH 适配器接入原生 `agent/assistant-stream` 的正文增量。按会话、attempt、revision 处理，最终落盘消息替换临时内容，避免重复；失败或放弃的尝试会回滚。思考内容和工具参数不作为正文显示。
- 会话 SSE 在事件及聊天正文保存后立即唤醒读取；满页继续读取，保留定时兜底、游标、纪元、断连和背压控制。
- 聊天详情通过事件驱动读取代替固定两秒刷新。每个资源同时最多一个请求，读取期间收到事件会保留一次后续读取。断线时恢复轮询，恢复可见时补读。
- 文本只在下一次绘制时合并更新，最长 100 ms 兜底；首段、历史记录、修正、结束、页面隐藏和减少动态效果模式立即显示。没有逐字回放或人为限速。
- 记录受理、开始、首段正文、模型回复结束和进程清理结束。助手消息旁显示用时，收到真实终态时冻结，刷新后保留。未知结果不会根据文字停止增长来判定完成。
- 回复完成后显示“回复完成 · 收尾中”；列表显示“收尾中”。进程、授权和扩展仍在清理时，继续保留本轮占用。
- 排队时根据真实调度原因显示等待内存等状态。
- 桌面服务恢复在后台进行；关闭会取消未完成的恢复，同时关闭本地服务并等待连接租约释放确认。桌面 Host 使用构建后的模块减少启动时的 TypeScript 导入开销。

## 接口补充

`conversations.messages` / `conversations.send.turn` 返回 `timing`：

```ts
{
  accepted_at: string;
  started_at: string | null;
  first_response_at: string | null;
  response_completed_at: string | null;
  response_status: 'completed' | 'failed' | 'cancelled' | null;
  finished_at: string | null;
  elapsed_ms: number | null;
  queue_ms: number | null;
  first_response_ms: number | null;
  cleanup_pending: boolean;
}
```

`conversations.get/list/create/update` 返回 `response_completed_at` 和 `cleanup_pending`，供会话列表展示。`session.cleaned_up` 表示本地会话生命周期清理结束，不代表测试或用户验收通过。

计时储存在独立表 `conversation_turn_timing`。旧记录按已有事件一次性补全；缺少可靠事件的历史字段保持为空。`elapsed_ms` 从受理到模型回复终态，包含排队和审批等待；`finished_at` 单独记录进程生命周期结束。

## 已确认的延迟来源

- 既有 Codex 记录曾因 `NODE_MEMORY_PRESSURE` 等待约 58 秒，DSH 曾等待约 68 秒。该等待发生在启动模型前。
- 既有两条 Codex 记录在模型终态后约 8.7–9 秒才完成整个进程生命周期。本轮使界面及时停止“回复中”和计时；尚无证据证明这段原生进程退出延迟已被消除。
- DSH 原生 SDK 冷启动仍有约 6–12 秒的本机样例开销。本轮保留每次执行的权限与进程归属，没有跨授权复用模型进程。
- 内存阈值和用户选择的模型、推理强度保持其真实含义；本轮优化不代表提供商推理速度提高。

## 验证证据

- 主项目及实际前端工作区的类型检查、前端构建、远端 runner 构建通过。
- 定向回归覆盖会话、计时、正文投影、DSH、Codex、桌面生命周期、游标与接口权限。
- 真实 Edge 浏览器使用本地模拟 CLI 验证：连续 16 次正文绘制；最新一轮首段正文从保存到可见为 **85 ms**；每类聊天读取最多 **1** 个并发请求。回复结束后计时冻结，收尾期间维持占用，刷新后时间和正文不变，无页面异常。
- 浏览器证据：`.crossnode/stream-ui-TFeR3b/report.json`，及同目录 `streaming.png`、`cleanup.png`、`finished.png`。
- DSH 原生运行时使用本地 SSE 假模型验证正文先于落盘、exact resume 和最终去重：`.crossnode/dsh-latency-native-JJcga9/report.json`。
- 桌面隔离原生 smoke：`.crossnode/desktop-lifecycle-native-smoke.json`。真实重新打开时启动地址约 **2009 ms** 生成；该值不等于远端恢复全部完成或屏幕首次绘制时间。
- 验证没有调用外部模型。真实模型推理时间及实际用户长会话体验仍需在正常使用中观察。

## 构建与运行位置

- 后端及桌面源码：`D:/PythonCode/Agent/work`。
- 当前桌面前端仍来自原有独立重设计工作区：`.../CrossnodeWorkstation/connections/redesign-043065ff-a74a-44e4-92bb-7d4db487de66/project`，本轮只修改会话刷新、计时与相关状态。
- `Start-Crossnode.vbs` 继续指向该工作区的 `dist/workbench`。
- `npm run build:desktop` 会先构建 `dist/native/workbench-host.mjs`。后端源码更改后，发布桌面版本时需重新生成此 bundle；仅修改源码不会更新已运行的 Host。

## 关闭卡顿的后续修复

用户再次反馈“正在关闭”长时间停留后，在真实桌面和现有桥接服务中复现：关闭约 **9698 ms**，其中本地后端仅 **12 ms**，`application.release` 等待 **8601 ms**。此前只用无真实桥接的隔离 smoke 验证，未覆盖这条初始化链路。

本次修复：

- 桥接 worker 在初始化 Host / 预览环境时也接收停止信号；停止后不再继续启动下一视口。
- 共享 SSH 的连接、读取、转发和探测请求传播取消信号，取消原请求并释放计时器，不再等待其 25 秒超时。释放租约仍等待管理进程确认。
- 预览浏览器登记“正在创建”的任务，关闭先取消，再等待已经拿到的浏览器句柄回收；同时关闭多个独立浏览器。
- 正在关闭的单个浏览器与整体关闭共享同一清理承诺，整体关闭会等待所有已发起的清理完成。
- 后端先取消采样及自身的 IPC，再等待这些任务结束，消除采样等自身超时和旧状态读取拖慢关闭的问题。
- 独立桥接并行停止，保留每条连接内部串行执行，以及全部 worker 确认退出后才返回释放成功。
- 新增安全的阶段诊断，仅记录阶段、耗时和资源类型，不记录密码、令牌或消息内容。

真实环境验收（未调用模型）：

| 场景 | 关闭请求至桌面进程退出 | 桥接 worker 清理 | 结果 |
| --- | ---: | ---: | --- |
| 刚打开、桥接仍在初始化 | 2917 ms | 1489 ms | 退出码 0，无强制终止，worker 与启动记录均已清理 |
| 连接已 ready 后关闭 | 1872 ms | 995 ms | 退出码 0，无强制终止，worker 与启动记录均已清理 |

证据保存在 `.crossnode/shutdown-before.json`、`.crossnode/shutdown-early-1793020168219.json` 和 `.crossnode/shutdown-ready-1793020250637.json`。两项真实测试都确认 `APPLICATION_CLOSED`、`worker_alive:false`，没有 `worker.stop_timeout`。这些耗时是当前机器上的测量值，不是任意长任务或操作系统负载下的固定保证。

回归覆盖：悬挂的 IPC 取消、后台采样取消、多个桥接同时停止、创建中浏览器取消、正在关闭浏览器的并发清理、浏览器历史、真实本地双视口预览及恢复。预览测试同时修正了新隔离验收环境中三个占位 Agent 因运行路径相同被去重的问题。

剩余边界：Playwright 的公开浏览器启动接口不接受取消信号，若系统本身卡在启动浏览器，需要等当前这一只浏览器返回句柄后回收，仍受原有 15 秒启动上界影响。另有已知的未完整 HTTP 请求体可能拖延底层 Host 关闭的独立边缘场景；它不在本次 8.6 秒真实卡顿链路中。最终桌面 Host 构建及运行状态记录见 `.crossnode/shutdown-deployment-20261026.json`。

## 会话输入与活动阶段

- 输入框使用 Enter 发送、Shift+Enter 换行，兼容 Ctrl/Meta+Enter。中文输入法确认候选词不发送；长按、连续回车及同一事件循环中的重复提交均受保护。发送失败保留草稿。
- `sessions.get.runtime.activity` 返回 `phase`、`source`、`updated_at`、`tool`、`command_profile`；阶段变化通过 `session.activity` 推送。相同阶段的文本增量不重复发送状态事件。
- 状态覆盖启动、等待模型、思考、回答、读取、搜索、修改、执行命令、测试、构建、浏览、审批、停止、收尾及终态。Host 中实际的审批/操作优先于模型事件；思考只依据原生结构化信号，静默期间不推测思考，测试和构建依据所有者配置的命令。DSH 思考信号只传阶段，不传推理正文。
- Host 按授权通知已提交的操作变化，短时修改无需等下一秒轮询。回滚不会形成实际活动，取消/终态优先，清理完成后撤销订阅。
- 界面保留短状态标签，并在等待正文时显示“理一理思路…”、“翻翻项目文件…”、“跑一遍测试…”等短句。失败或结果未确认不会被“收尾中”覆盖。
- Codex 工具结果新增 `callId`、`request_id`；执行步骤兼容历史的结果先到和现在的请求先到，并支持同名并发工具乱序返回。缺失结果显示进行中/未确认，不当成失败。

验证：主项目定向测试 40/40，前端步骤测试 5/5，键盘 helper 10 项及真实 Edge 组件场景 8 项通过（IME 使用组合事件模拟）。主项目和实际前端类型检查、runner、桌面 Host 与前端构建通过。

完整浏览器联调使用本地模拟 Codex CLI 和真实 Host 工具，逐一验证思考、读取、修改、审批、运行测试、回答六个状态，并确认最终文件写入及测试步骤完成、无错误步骤。没有调用外部模型。证据为 `.crossnode/chat-interaction-VkYVoI/report.json` 及同目录截图；键盘证据为 `.scratch/composer-keys-20261026/report.json`。
