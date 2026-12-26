# ZCode 原生接口档案与适配现状

> 更新日期：2026-12-24  
> 上游标的：`zai-org/ZCode`（本机验证版本：CLI `0.18.4` / source `v4.2.0`，位于 `D:/zcode/repo`）  
> Crossnode 适配入口：[zcode-runtime.ts](../packages/agent-host/src/zcode-runtime.ts)、[zcode-events.ts](../packages/agent-host/src/zcode-events.ts)、[zcode-credentials.ts](../packages/agent-host/src/zcode-credentials.ts)、[zcode-account.ts](../packages/agent-host/src/zcode-account.ts)、[zcode-model-catalog.ts](../packages/agent-host/src/zcode-model-catalog.ts)、[zcode-diagnostics.ts](../packages/agent-host/src/zcode-diagnostics.ts)、[dashboard-zcode.ts](../packages/agent-host/src/dashboard-zcode.ts)、[provider-capabilities.ts](../packages/coordinator/src/provider-capabilities.ts)

---

## 1. 传输协议与入口（非 ACP）

- **启动方式**：`zcode app-server --stdio --surface terminal --cwd <workspace>`（别名 `agent-server --stdio`）。Windows 下通过 `resolveZcodeLaunchExecutable()` 解包 `.cmd`/`.bat`/`.cjs`，以 `shell: false` 直接启动 `node.exe <zcode.cjs>`。
- **帧格式**：严格 NDJSON（每行一个 JSON 对象，LF 分隔），**严禁包含 `"jsonrpc": "2.0"` 字段**；`stdout` 仅承载协议帧，`console.*` 与依赖日志写入 `stderr`。
- **存储边界（已实机核验）**：
  - `ZCODE_DATA_BASE_DIR` 控制 `.zcode/v2/`（凭据、provider 配置、`zcode-builtin.json` 缓存）；
  - SQLite 会话库路径默认为 `~/.zcode/cli/db/db.sqlite`（按 `os.homedir()` / `USERPROFILE` 解析），且空会话在 `session/create` 阶段不会立即写入 SQLite `session` 表（仅首轮持久化后才可跨进程 `session/resume`，否则报 `project.session-lineage-invalid`）。

---

## 2. 方法清单与证据分级

> 按仓库规范区分四类证据：**上游 schema/源码**、**隔离单测（mock）**、**本机 CLI 0.18.4 实机验证**、**未验证/不支持**。

| 方法 / 能力 | 方向 | 协议现状（0.18.4 源码） | Crossnode 状态 | 证据级别 |
|---|---|---|---|---|
| `runtime/capabilities` | C → S | 返回扁平能力布尔集（`sessionLifecycleWorkspace`、`worktreeCwd`、`historyFirst` 等） | 已接入预热握手 | 实机 CLI 0.18.4 已验 |
| `provider/updateAccountConfig` | C → S | 注入账号/内置 provider 覆盖配置 | 已接入（失败降级忽略） | 源码 + mock 单测 |
| `session/create` | C → S | 接受 `workspace`、`mode`、`model`、`thoughtLevel`、`mcpServers`、`toolDenylist` | 已接入 | 实机 CLI 0.18.4 已验 |
| `session/resume` | C → S | 接受 `sessionId`、`workspace`、`thoughtLevel`、`mcpServers`、`toolDenylist`；**不接受 `mode`/`model`** | 已接入；恢复后按真实快照比对补发 `session/setMode` / `session/setModel` | 源码 + mock 双向单测 + 实机 CLI 0.18.4 冷恢复降权已验 |
| `session/subscribe` | C → S | `deliveryKind: 'desktop-continuous'` | 已接入 | 实机 CLI 0.18.4 已验 |
| `session/send` | C → S | **真实 `.strict()` 返回 `{ sessionId, accepted: true, stateRevision }`（不回传 `inputId`）**；图片附件要求 `{ kind: 'image', filename, mimeType, sizeBytes, dataBase64 }` | 已接入；以 pending `requestId` + `sessionId` + `accepted: true`（及可选 `inputId`）关联 `turn_accepted` 与 `crossnode/promptAnchor` | 源码 + mock 双向单测（线上模型待验） |
| `session/setMode` / `session/setModel` / `session/setThoughtLevel` | C → S | 实时切换模式（`plan`/`build`/`edit`/`yolo`/`guarded`）、模型、思考深度 | 已接入（`configureTurn` 与冷恢复同步） | 源码 + mock 单测 |
| `session/compact` | C → S | 会话上下文压缩 | 已接入（`native_compact: true`） | 源码 + mock 单测 |
| `session/stop` / `session/close` | C → S | 中断当前轮 / 关闭驻留会话 | 已接入 | 实机 `session/close` 已验 |
| `interaction/requestPermission` | S → C | 工具权限审批回调 | 已接入 7 步权限门控（桥接工具优先放行、`read_only`/Swarm 拒绝） | 源码 + 门控单测 |
| `interaction/requestUserInput` | S → C | `AskUserQuestion` / `ExitPlanMode` / MCP elicitation | 已接入 | 源码 + mock 单测 |
| `interaction/requestProviderRuntimeHeaders` / `interaction/requestCredentialCipher` | S → C | 运行时 API Key 与凭据加解密 | 已接入 | 源码 + mock 单测 |
| `session/fork` | C → S | 服务端仍保留（旧 client 链已删，供 V4 `forkSessionAtMessage` 消费） | **暂禁用**（`native_fork: false`，`sessions.ts` / `session-fork.ts` 拒绝） | 未做实机重绑验收 |
| `session/goal` | C → S | 服务端存在 | **未开放**（`native_goal: false`） | 未验证 |
| 自带 subagent（`Agent` 工具） | — | 默认总在后台运行 | 已可用；改为前台运行，见 §5。显示与单独停止未接入 | 实机 CLI 0.18.4 + 本地假模型已验 |
| `session/subagents` / `session/cancelBackgroundTask` | C → S | 服务端存在 | 未接入 | 未验证 |
| `session/steer` / `session/rewind` | — | **上游 0.18.4 已连根删除** | `native_interjection: false`（`ZCODE_INTERJECTION_UNSUPPORTED`） | 上游源码确认不支持 |
| 账号与额度（`account` / `quota`） | 本地/接口 | 凭据文件可读账号状态；`session/usage` & `usage/stats` 为本地累计用量，无套餐余量接口 | `account` 已接（`zcode_cli`）；`quota` 明确返回 `unsupported_provider` | 源码确认 |
| Swarm / Team / UI 角色卡 | Crossnode | Swarm 已入白名单；Team 仍被 `team-service.ts` 显式拒绝；Workbench 无独立角色与收藏卡 | Swarm 遵循 7 步门控；UI 降级为品牌名+图标（不借用他家角色） | 源码确认 |

---

## 3. 上游 V4 协议迁移风险边界

`D:/zcode/repo/packages/shared/src/zcode-protocol/index.ts` 已明确标注：
- 当前旧 `session/*` 协议仅作为存量旧桌面栈兼容层存在，待旧栈清理后将整文件删除；
- `app-server --stdio` 的 `server.ts` 已同时提供 **V4 通道**（`V4_METHODS.conversationSubscribe`、`V4_METHODS.command`、`V4_METHODS.usageStats`、`V4_METHODS.conversationUsage` 等）。
- **演进策略**：Phase 0 保持现有 `session/*` 稳定运行并补齐真机兼容性；后续若 ZCode 升级移除旧 `session/*`，优先在 `zcode-runtime.ts` 内按 `runtime/capabilities` 特征探测切分 V4 transport 适配层，不将协议细节泄漏到 Coordinator / Workbench。

---

## 4. Phase 0 验证记录（2026-12-14）

- **已修复缺陷**：
  1. `session/send` 接受判定兼容真机 0.18.4（不回传 `inputId`），要求至少匹配 `sessionId` 或 `inputId` 之一且所有已提供身份一致（拒绝裸 `{ accepted: true }`、错误 `inputId`/`sessionId`、空回执或拒单）；`sendRaw` 改为先 `stdin.write` 再回调 `onWrite`；`crossnode/promptAnchor` 仅由 `zcode-runtime.ts` 在确认 `turn_accepted` 后单一发出（同步移除 `persistent-runner.ts` 二次合成），避免未接单误写回执或双写。
  2. 冷恢复 `session/resume` 不再无条件覆写 `currentMode`，改为读取真实快照后解析裸模型名（保留 BYOK 原供应商），仅在 `mode` 或 `model` 漂移时补发 `session/setMode` / `session/setModel`（本机 CLI `0.18.4` 隔离 SQLite 实测验证：`yolo` 会话以 `read_only` 冷恢复后 `settings.mode.current` 与 `settings.permission.mode` 均由 `yolo` 降为 `build`；工具门控与写拦截目前由单测覆盖，实机拒写待线上验收）。
  3. 图片附件格式对齐 ZCode 0.18.4 `mapProtocolPromptAttachment`（`kind: 'image'`、`filename`、`mimeType`、`sizeBytes`、`dataBase64`，目前由单测与源码核验，实机带图往返待线上验收），并兼容真实通知名 `state.updated`（点号，附带 `sessionId` 归属校验，避免 `{ status: 'running' }` 覆盖 `nativeSession.settings`）。
- **待补充验收**：线上带真实 API Key / 登录态的 `session/send` 端到端模型对话、实机 `read_only` 拒写、带图往返，以及真实 `session/fork` + `session/subagents` 验收。

---

## 5. 自带 subagent（2026-12-24）

- **默认行为会丢结果**：ZCode 默认把 `Agent` 工具派出的 subagent 放到后台，父会话随即 `turn.completed`，Crossnode 结束本轮；之后才到的 subagent 结果没有投递。
- **处理**：回答 `session/requestRuntimePreferences` 时带上 `agentAlwaysBackgroundEnabled: false`，subagent 在前台运行，结果在本轮内返回。
- **旧版本**：这份回答按严格 schema 校验，不认识该字段的版本会让打开会话失败，错误信息里带字段名。此时去掉该字段重试一次；那些版本的 subagent 行为没有验证。
- **策略为 `off`**：`toolDenylist` 去掉 `Agent`，模型看不到该工具。
- **证据**：真实 CLI 0.18.4 经 `zcode-runtime.ts` 启动，模型端用本机假服务（本机账号返回 `[1113]` 余额不足，没有用真实模型验证）。改动前 5.8 秒结束本轮，subagent 结果 8.9 秒才到；改动后结果先到，再结束本轮。

---

## 6. 用量事件（2026-12-24）

- **一次请求报两次**：每次模型请求完成时，线上先后到达两条 `session.updated`，`usage` 相同。第一条是请求状态，`payload.type` 为 `model_request_completed`，带 `requestId`、`durationMs`；第二条是模型步骤完成，没有 `type`，带 `stopReason`、`contextWindow`。
- **处理**：只按第一条计用量，第二条只取 `contextWindow`。如果 CLI 的状态事件不带用量，才按第二条计。此前两条都计，ZCode 的用量统计因此翻倍，改动前已写入的记录没有修正。
- **实时 token**：每计一次请求，发一条 `crossnode/zcode` 的 `message_usage`，工作台运行行累加输出；标题生成的请求只进用量统计，不进运行行。请求进行中没有用量，所以数字按请求跳动，不随每个字增长。
- **输入含缓存**：ZCode 的 `inputTokens` 已包含缓存读写，`message_usage` 里的输入是扣除缓存后的值。
- **缺口**：自带 subagent 的用量没有出现在父会话的任何事件里，也不在 `turn.completed` 的用量里，目前没有统计。
- **证据**：真实 CLI 0.18.4 加本机假模型。3 次主请求，官方合计 6077；改动前记成 12154。没有用真实模型验证。

---

## 7. 原生任务清单（`TodoWrite` / `TodoRead`，2026-12-26）

- **上游源码核验**（`D:/zcode/repo/packages/shared/src/tool-plan-adapter.ts`、`packages/services/src/zcode-agent/zcodeTaskServiceAdapter.ts`）：ZCode 内置常驻工具 `TodoWrite` 与延迟发现工具 `TodoRead`，采用整表快照替换（`{ todos: [{ id?, content, activeForm?, status }] }`，状态为 `pending | in_progress | completed`），历史 `TodoWrite` 投影按会话维度持久展示。
- **Crossnode 接入**：
  - `zcode-runtime.ts` 已将 `tool.updated`（`scheduled` / `started` / `result` / `error`）转为 ACP 形状的 `session/update`（`tool_call` / `tool_call_update`）。
  - `packages/contracts/src/plan.ts` 从 `TodoWrite`（及 `TodoRead` 完成结果）提取会话级任务清单（`scope: 'session'`、`mutations: [{ op: 'sync', items }]`），自动过滤 `source: 'subagent'` / `parentToolCallId` / 失败调用与 `replay: true`；`conversations.ts` 支持跨轮折叠并透传 `carried_session_plan`。
  - `zcode-runtime.ts`（`evaluateZcodePermissionGate`，受 `disableTools` 约束）与 `native-approval.ts` 对 `TodoWrite` / `TodoRead` 自动放行；`lib-steps.ts` 将其从折叠步骤隐藏；`session-recovery.ts` 与 `session-live-work.ts` 将其标为只读与非独立工作。
  - `assistant-output-store.ts` 为 ZCode 使用 `EXTENDED_PLAN_CACHE_VERSION = 14`，旧缓存自动重建。
- **证据级别**：上游源码静态核验 + 隔离单测（`tests/session-task-list.test.ts`、`tests/assistant-output-plan.test.ts`）；真实 ZCode 模型端到端对话尚未线上验收。
