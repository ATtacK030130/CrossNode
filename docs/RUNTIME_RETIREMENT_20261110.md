# 已确认退出持久化与旧运行阶段显示

日期：2026-11-10。修复正常退出 Crossnode 后续聊重复检查旧会话进程，以及检查尚未完成就显示“关闭上一运行进程”的问题。

## 实现

`ConversationRuntimes.drop` 在空闲 durable transport 通过 `verifiesStop` 确认停止后，核对 conversation/node/project/directory/session/lease，提交准确的旧运行记录。`Sessions.markOwnedDurableRuntimeStopped` 仅将最新、终态、仍为 settled 且记录完全相同的 owner 改为 retired。

关闭失败、只关闭通道、没有进程停止证明、活跃或不确定轮次、迟到回执面对新 owner，均不能写 retired。非手动网络断线的 preserve 路径仍保留进程和归属。此更新不改原生会话 ID、授权、消息或输出游标，也不把旧消息重新提交给模型。

已持久化 retired 的记录在重启后不再作为清理候选。旧版本已关闭但没有退出标记的历史记录仍需一次核对，不批量推断或回填其状态。

## 阶段与耗时

- `checking_previous_runtime`：核对上次运行状态。
- `previous_runtime_checked`：核对完成及核对耗时。
- `replacing_runtime`：当前已知运行的关闭请求，或远端归属/空闲检查通过并确认发布关闭请求后，显示关闭上一运行进程。
- `previous_runtime_stopped`：完成停止确认及关闭耗时。

远端已经停止的 owner 不会触发关闭阶段；仍进行独立停止证明。远端检查和关闭发布沿用同一请求，没有为 UI 新增一次串行网络往返。前端分别记录核对、关闭耗时，完成后计时冻结。没有新阶段标识的旧历史使用“核对/清理上次运行”，不推断它确实关闭过活跃进程。

## 验证与范围

11 个相关文件共 113 项全部通过、无跳过。覆盖退出状态重启持久化、关闭失败后重试、仅通道关闭不算退出、迟到 close 不影响新 owner、异常断线保留、原生上下文/授权保持以及阶段显示。最后拆开内存替换计时起点后，对受影响 3 文件 39 项再次通过。类型检查通过。

证据目录：`.scratch/runtime-retirement-20261110/`（`regression.log`、`final-timing.log`）。测试使用隔离数据库、工具及受控传输，没有停止真实用户 worker 或改写生产会话。本轮没有实现跨 Host 重启复用空闲 Claude 进程；仍通过原生 resume 恢复上下文。

新版前端和 Host 需要正常重开后加载。首次从旧 Host 退出留下的历史记录可能仍核对一次，之后新版确认关闭的记录才享受跳过检查。
