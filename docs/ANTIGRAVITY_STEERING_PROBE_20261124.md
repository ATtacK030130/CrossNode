# Antigravity ACP 运行中插话隔离验证（2026-11-24）

证据级别：**隔离运行证据**（真实 `agy acp` + 真实模型，独立 app 命名空间与临时工作目录）。不是 Crossnode 生产链路验收。

- 版本：`agy 1.5.15`（`Antigravity ACP Server`），模型 `gemini-4-neon`，thought_level `high`。
- 启动方式与生产一致：`acp --gemini-dir ~/.gemini --app-data-dir crossnode-steer-probe --include-default-customizations=false --disable-telemetry`，子进程环境取自 `prepareAntigravityChildEnvironment`（隔离 HOME/APPDATA、显式代理、禁自动更新）。命名空间策略拒绝 `write_file/command/unsandboxed`；读权限请求仅对 `kind=read` 选 `allow_once`。
- `initialize` 未通告任何 steering/queue 能力标志（`agentCapabilities._meta.antigravity` 仅 `tier`、`systemPrompt.append`）。能力只能靠行为验证，不能靠协商判断。
- 脚本与逐帧记录：`.scratch/agy-steer-probe-20261124/`（`probe.mjs`、`out/frames-*.jsonl`、`out/summary-*.json`）。

## 方法

同一 `sessionId` 上，P1 运行中再发 P2 = `session/prompt`（内容要求立即只回复随机口令）。随后 P3 询问口令，确认 P2 是否进入模型上下文。

## 结果

| 场景 | P2 发出时机 | P1 返回 | 后续行为 | P2 返回 | P3 回忆口令 |
| --- | --- | --- | --- | --- | --- |
| text：纯文本长输出 | 首段输出后 1.5 s | **26 ms 后 `end_turn`，无 usage** | 正在生成的内容未被打断，继续输出到 120，然后追加口令 | `end_turn`，usage 覆盖整段生成 | 是 |
| tools：逐个读 6 个文件 | 第 1 次读取进行中 | **16 ms 后 `end_turn`，带 usage** | 又读了 a2，然后放弃 a3–a6，直接回复口令 | `end_turn` | 是 |
| cancel：插话后 3 s 发 `session/cancel` | 首段输出后 1.5 s | `end_turn`，无 usage；P2 发出后、P1 返回前仍有 1 个输出块 | 输出继续，直到取消 | **9 ms 后 `cancelled`** | 是（被取消的插话仍留在上下文） |
| permission：审批待答时插话 | a1 读取的 `request_permission` 未答复时 | 未受影响；6 s 后答复 `allow_once`，继续读完 a1–a6，最后 `end_turn` | P1 按原任务完整执行 | **1 ms 内拒绝**：`-32603` “Can't add this prompt to session …: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again” | 否（`NONE`），插话未进入上下文 |

## 结论

1. `agy acp` 1.5.15 支持运行中插话：同一会话第二个 `session/prompt` 不被拒绝、不排到下一轮，而是并入当前工作。
2. 生效粒度是**步骤边界**：正在生成的文本不会被截断；有工具时最多再执行一个已规划的步骤。
3. **旧请求以 `end_turn` 立即结算，但这只是交接回执，不是工作结束。** 后续输出、工具调用和最终 stopReason 都归入新请求。是否带 usage 不稳定，不能用来区分交接与真实结束；只能依据“本客户端已发出后继 prompt”判断。
4. `session/cancel` 作用于合并后的整段工作，由最新请求返回 `cancelled`。插话即使在被处理前就被取消，也已写入会话上下文。
5. 插话内容不会以 `user_message_chunk` 回显；在 cancel 场景中，**下一条**普通 prompt 出现了 `user_message_chunk` 回显（其余场景没有），原因未查明。
6. **审批或提问待答时，插话被明确拒绝**（`-32603`，错误文本点名 permission 或 question）。拒绝不影响运行中的任务，待答请求仍有效，插话也不进入上下文。question 分支只有错误文本作证，未单独实测。
7. 附带发现：上游 `loadCodeAssist` 失败、无可用模型时，`session/new` 约 30–55 s 才返回，且缺少 model/thought_level 配置；随后的 `session/prompt` 无任何输出却返回 `end_turn`（服务日志为 `plan model not specified`）。客户端不能把这种 `end_turn` 当成功。

## 对 Crossnode 接入的约束（未实现）

- 插话期间旧 prompt 的 `end_turn` 不得结算 Crossnode 回合、子任务或图片等待；回合状态应跟随最新的未完成请求。
- 每次插话 `session/prompt` 都附带授权文本块时，必须仍属于当前回合的同一授权，不能因此开启新授权。
- 回执：P2 请求写出且旧请求按上述方式交接后，可标为 `current_turn`。写出后进程失联则为 `unknown`，不自动重发。
- 停止：一次 `session/cancel` 覆盖整段，确认依据为最新请求的 `cancelled`。
- 审批/提问待答：Crossnode 应在发送前就暂缓插话（待答状态本地已知），答复后再送。如仍收到该 `-32603`，记为未送达（`rejected`）并保留在队列，不能记为 `unknown`，也不能为了送达而代用户答复审批。
- 待验证：`ask_question` 等待中插话（仅有错误文本作证）；等图阶段插话；连续多次插话；插话与 `/compact`。
