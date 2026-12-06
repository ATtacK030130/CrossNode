# Claude 原生对话框：已核实的单类型契约

核对日期：2026-11-10（Asia/Shanghai）。固定 SDK `0.3.312`；真实 Windows CLI `2.1.316`、Linux CLI `2.1.311`。

本档案只覆盖 `refusal_fallback_prompt`，不声明支持其它 `request_user_dialog`。公开 SDK 提供通用传输，具体 payload/result 在公开 TypeScript 网页中仍没有完整 schema。下面的具体格式来自 **官方已安装 CLI 的类型描述和两个实际版本的隔离协议观察**，不是所有未来版本的永久契约。

## 1. 公开能力与先前探针没有触发的原因

固定 SDK 公开 `Options.onUserDialog`、`Options.supportedDialogKinds`、`Query.reinitialize()`、`UserDialogRequest` 和 `UserDialogResult`。只有声明能够渲染的 kind 才应接入。回调签名为 `(request, {signal, requestId})`，结果为 completed/result 或 cancelled；`result` 的公共类型是 unknown。

官方模型配置说明：`switchModelsOnFlag:false` 表示在有可用回退模型时询问。拒绝类别和模型组合必须存在回退路径；没有路径时不会弹出该选择。例如本轮合成实验使用 Opus 5.5、`cyber` 类别及 Opus 4.8 目标。

先前测试构造的 `other` 类别没有该明确回退路径。`fallbackModel` 配置用于模型不可用/过载的回退链，不能代替内容分类回退。新实验使用官方模型 ID 和公开环境变量 `ANTHROPIC_DEFAULT_OPUS_MODEL=claude-opus-4-8`，不伪造账号、不加入隐藏 feature flag、不改变生产设置。

官方来源：

- [模型分类回退与询问](https://code.claude.com/docs/en/model-config#ask-before-switching)
- [目标模型解析条件](https://code.claude.com/docs/en/model-config#enable-fallback-on-bedrock-agent-platform-and-foundry)
- [switchModelsOnFlag](https://code.claude.com/docs/en/settings-reference#switchmodelsonflag)
- [SDK 公共参考](https://code.claude.com/docs/en/agent-sdk/typescript)
- [官方 SDK 更新记录](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/CHANGELOG.md)

## 2. 请求和返回值

原始 CLI 请求：

```json
{
  "type": "control_request",
  "request_id": "<原请求 ID>",
  "request": {
    "subtype": "request_user_dialog",
    "dialog_kind": "refusal_fallback_prompt",
    "payload": {
      "originalModel": "claude-opus-5-5",
      "fallbackModel": "claude-opus-4-8",
      "apiRefusalCategory": "cyber",
      "retractedMessageUuids": ["<本次被撤回的输出 UUID>"]
    }
  }
}
```

| 字段 | 该 CLI 类型描述 | 本轮实际观察 |
| --- | --- | --- |
| originalModel | 必需 string | 有 |
| fallbackModel | 必需 string | 有 |
| apiRefusalCategory | 可选 string/null | cyber |
| guidanceText | 可选 string | 本次未出现，不冒称已测其生成条件 |
| retractedMessageUuids | 可选 string[] | 有，指向已流出的输出 |
| tool_use_id | 通用外层可选关联 ID | 本次没有，不当作权限凭据 |

SDK 会将 `dialog_kind` 映射为 `dialogKind`，`tool_use_id` 映射为 `toolUseID`；`requestId` 仍是请求外壳 ID。

答复外壳必须回送原 `request_id`，其 `response.response` 值仅有以下可接受形式：

```json
{"behavior":"completed","result":"retry_fallback"}
```

或 `result:"edit_prompt"`、`result:"cancelled"`，或者 `{"behavior":"cancelled"}`。三种结果值是字符串，不能包装成 `{choice:...}` 或转为权限 allow/deny。具体 CLI 的默认行为为 cancelled；实验中的未知字符串被当作默认取消，不能据此允许任意答案进入生产。

## 3. 真实结果语义

| 场景 | 模型请求/结果 | 必须保留的含义 |
| --- | --- | --- |
| 不声明 kind | 不发 dialog，以 refusal 错误结束 | 未支持不等于自动同意或假取消 |
| retry_fallback | CLI 继续向目标 Opus 4.8 请求，最终成功 | 是用户明确同意后的原生继续，不重发一个新的 Crossnode 用户轮 |
| edit_prompt | 空 result，`is_error:false`、`subtype:success`，但 `terminal_reason:aborted_streaming`；随后当前 command 的 lifecycle cancelled | 不能只看 success 就显示任务完成；停止本轮后由用户明确编辑/发送 |
| cancelled | refusal 错误；当前 command lifecycle cancelled | 用户关闭选择，不启动目标模型 |
| malformed result | 该版本按默认取消处理 | Host 应提前拒绝无效输入，不依赖 CLI 宽容 |
| pending 时 interrupt | 同 dialog ID 的 control_cancel_request，然后本轮取消终态 | 原请求已撤销，晚答不能被发送给下一轮 |
| pending 时重新 initialize | 回执 `response.pending_user_dialog_requests` 中含同一请求 ID/内容 | 需要按原 ID 对账，不新建问题或重发用户输入 |

本次 edit、取消、interrupt 的结果都带精确当前 `user_message_uuid`、相同值的 `user_message_uuids`、`queued_turn_count:0`。其匹配 cancelled lifecycle 在结果之后出现。缺少上述证明的其它版本不能被推测为可热复用。

四种已声明选择/中断后继续实验中，CLI 进程和原生会话 ID 保持不变，下一条显式输入成功；实际模型输入仍包含先前 marker。retry 后会话继续用目标模型，其他情况保持原模型。edit 不会替应用自动重发原提示或完成 Crossnode 的编辑分支。

## 4. 输出撤回、未知请求与恢复

`retractedMessageUuids` 在 **本请求解决/退休时** 才生效，不能一收到 dialog 就清空已经显示的内容。CLI 描述明确区分响应解决、control_cancel_request 退休和途中进程被拆掉；后者不代表可伪造解决。

retry 还会发出 `system/model_refusal_fallback.retracted_message_uuids`。本次 edit/cancel 没有该独立系统事件，不能只依赖 retry 的系统事件完成撤回。撤回属于消息投影，不能删除原操作审计或篡改用户历史来伪装任务成功。

已声明 kind 的用户取消是一份真实答复。**未声明的 kind 不应擅自回答 cancelled**：固定 SDK 的某些泛型注释与更具体的控制请求注释不一致，采用具体的多客户端约束——未知请求留给已声明的客户端或 CLI 的撤销/截止逻辑。

reinitialize 是公开对账能力，但本实验没有挂起 Hook；该调用也有重新注册/取消 Hook 回调的语义。不要为恢复一个 dialog 随意向运行中的任意 CLI 重发 initialize。Crossnode 的持久观察、原 grant 与原请求恢复链应继续按自身完整验收确认。

## 5. 验证范围

本次原生协议证据共 **22 个场景检查通过**：Windows/Linux 各 7 种协议结果，另各 4 种在原上下文的后续轮。

- Windows 使用独立临时 HOME/config/cwd 和回环合成 provider；Linux 使用真实 dev 用户、独立 HOME/config/cwd，且网络 namespace 仅启用 loopback。
- 原提示与响应均为合成标记，正式模型调用 0，没有使用用户原会话输入或真实凭据。
- 每个基础场景只发 1 条用户帧；后续轮场景只发 2 条明确用户帧。源模型可能因其自身逻辑连续请求两次，本轮保留该事实，不把它误记为 Crossnode 重发。
- Linux 两轮测试前后生产保护数据一致；本次专属远端目录清理完毕，遗留测试进程 0。
- 本段只验证 **真实原生协议**。Crossnode 的问题持久化、授权撤销、未知回执、完整 SSH 断线和桌面卡片仍须由其实现阶段的集成验收证明。

工作区证据：`.scratch/claude-dialog-macos-20261110/dialog-contract/verification.json`、`local-all.json`、`local-followup.json`、`linux-all.json`、`linux-followup.json`。重现脚本为 `probe-local.mjs`、`run-linux.mjs`、`verify.mjs`。CLI 的二进制 SHA-256 保存在原始观察中；用于查明类型的有界片段属于安装包观察，不标成官方网页的公开 schema。

## 6. Crossnode 接入和完整服务链验收

同日已完成生产适配：CLI 与 SDK 共用回合状态机，SDK 使用公开 `supportedDialogKinds` / `onUserDialog`；唯一声明的类型为本文的 `refusal_fallback_prompt`。`native-user-dialog.ts` 复用原 grant 绑定的持久问题和 Owner 答复，不新增权限、不把选择改成用户聊天消息。待认领的预热进程不获得项目 grant。

- 显示两个固定选项：切换到请求指定模型并继续；结束本次回复，修改提示后再试。取消按钮明确显示“取消”，不允许任意自定义答案。目标模型沿用范围在问题说明中提示。
- 编辑/取消必须匹配当前输入和上下文的真实结果及 cancelled lifecycle，再记录本轮取消。不能将空的 `subtype:success` 标成任务完成；没有足够队列清理收据时关闭已拥有的进程，下一条明确输入冷恢复同一上下文。
- 未知类型不回答；无效的已知请求/答复不能假装取消或永远挂起。权限撤销、链路错误与用户取消分别处理。
- 仅在 CLI 的实际模型回退，或已核实的编辑/取消/原生请求撤销后，按原生记录 UUID 撤回对应显示。不同记录即使文本相同也不能一起删除。原始事件及会话历史不修改，缓存版本 7 防止迟到流和旧文本回退重新显示已撤回草稿。

真实 Linux 服务器使用 root 登录、dev 执行，走 Backend → Sessions → 常驻控制服务 → 持久 worker → SDK → 工具网关 → 本机 Host 的完整链路。配置、HOME、目录、数据库独立，模型为回环合成服务；完整链验收不是内核网络 namespace 隔离。正式模型调用为 0。

| 完整链场景 | 验证结果 |
| --- | --- |
| 选择模型回退 | 同一原生上下文完成；不增加 Crossnode 用户轮 |
| 选择编辑 | 本轮取消，无 session.succeeded；不自动重发 |
| 取消选择 | 本轮取消，不发送目标模型请求 |
| 待答时真实 SSH TCP 断线 | 恢复同一问题，继续后完成 |
| 答复回执丢失 | 用相同 Owner 请求 ID 对账，只保留原答复 |
| 待答时停止 | 原生撤销生效，晚到答复被拒绝 |

六个场景均只有一个原始输入锚点和一个问题；结束后的 grant 已撤销。每个场景的下一条明确输入均成功，原生 ID 不变，实际模型输入仍含前文标记。所有场景核实了原生指名的撤回记录不再显示。

回归证据分批为集成 151 项、最终运行/撤销 67 项、投影 57 项、问题 broker 6 项，均通过；存在重叠，不相加成独立总数。类型检查及远端/前端/桌面 Host 构建通过。完整记录见 [本轮报告](../.scratch/claude-dialog-macos-20261110/REPAIR_REPORT.md)。

云端通过验收的不可变组件已发布并回读校验 5 个文件；本机 2026-11-10 14:21:14 CST 已加载新版 Host，原会话在桌面正常显示。原会话 64 轮及对应 session/events 摘要未改变。本轮没有在真实用户会话触发或点击该对话框；卡片沿用既有问答组件的自动验收，真实服务链答案通过 Owner RPC 提交，不冒称新增桌面点选验收。

macOS 实际验收经用户明确暂缓，尚未通过；本次没有为此修改/执行工作流或上传项目。未核实的其它 dialog 类型和未来 CLI 版本仍在支持范围之外。
