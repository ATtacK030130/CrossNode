# 工具与会话错误提示

日期：2026-11-11。范围：错误原因的传递和呈现。

## 真实问题

本次写入调用的原生参数共有 1137 字节，末尾多出 `]}`；Claude CLI 在 JSON 解析阶段拒绝，原失败幂等键未进入 Host 操作账本。Agent 后续更正的写入、两次退出码为 0 的验证命令及最终会话均成功。原生接收、执行、操作失败和会话失败不是同一个事实。

另一条真实记录是 `authentication_failed` 和 `OAuth session expired and could not be refreshed`。原生结果同时有 `subtype: success` 与 `is_error: true`；原实现虽正确判失败，却丢失具体原因，前端最终显示通用 `SESSION_FAILED`。

## 呈现规则

| 类型 | 展示要求 |
| --- | --- |
| 工具参数格式错误且未执行 | 仅在原生工具入参校验拒绝或明确拒绝证据成立时说明“未执行”；显示 JSON 语法位置或字段原因。 |
| 命令执行失败 | 显示实际退出码和可用的 stderr 原因；仍可展开原输入、输出与执行回执。 |
| 权限拒绝 | 显示实际拒绝原因；待审批、用户取消和权限拒绝分别处理。 |
| 连接中断 | 显示连接原因。操作结果 unknown/partial 时继续说明结果未确认，不能声称未执行，也不能自动重试。 |
| 认证失败 | 保留相关当前原生输入的结构化认证错误，显示需重新登录或实际服务拒绝原因。不能把普通模型正文当作系统错误。 |

## 保持的行为

沿用原执行、参数校验、授权、审批、幂等、会话身份及断线恢复逻辑。分类是展示信息，不增加限制、审批或重试，不修剪错误 JSON 后执行。历史回放使用同样呈现规则，保留原始状态、输入、结果和审计事件。

官方依据：[Claude 错误档案](https://code.claude.com/docs/en/errors)、[Agent SDK 类型](https://code.claude.com/docs/en/agent-sdk/typescript)。锁定 SDK **0.3.312**；本次真实失败记录来自 CLI **2.1.311**。接口能力未变更。

## 验证和生效状态

实现、回归和构建已完成。

- 前端新增 `lib-failure-presentation.ts`，`lib-steps.ts` 仅补充展示 metadata；保留原 status、detail、input、result、operation ID 和失败计数。`ui-steps.tsx` 收起显示类别和原因，展开保留原始证据；`ErrorNote` 不再把网络错误统称后端拒绝，也不重复显示原因。
- Claude 实时和持久回放共用原生错误归一化，按原生上下文及输入 UUID 关联已保存的结构化失败。使用独立 `CLAUDE_*` 展示码，不把服务账号拒绝当作 Host 授权撤销。普通模型正文、其他输入和子 Agent 的错误不参与当前失败判断；整体成功时不附带前序过时原因。
- 旧 `SESSION_FAILED` 会话在读取时可补足原生原因，不迁移或回写历史。
- 真实失败会话的 **575** 条事件只读重算后，提示为“参数格式错误 · 未执行 · JSON 末尾有多余内容（第 1136 个字符）”；原事件摘要、步骤状态、输入、结果、操作 ID 和失败计数完全一致。旧 OAuth 失败的只读原因投影也通过，原数据库记录保持不变。
- `npm run check` 通过，前端 lint **0 错误、77 条原有 Hooks 告警**。20 个相关文件覆盖 **193 个用例**，包括实际浏览器、参数解析、命令回执、权限、原生输入、会话恢复和持久回放。首轮 192 通过、1 个 DSH 启动用例失败；定位为 DSH 漏认工具桥既有 `CROSSNODE_TOOL_CATALOG_SIGNAL` 字段，补齐该单字段兼容后，4 个受影响文件的 **29 项全部通过**，其余 164 项复用未受影响的通过证据。没有修改测试期望来掩盖失败。
- 浏览器验证加载现役样式，覆盖四类收起提示、展开原始详情、待审批、取消、未知/partial 结果、认证错误和无新增操作按钮。截图：`error-presentation-browser.png`、`error-presentation-browser-expanded.png`。
- 前端、桌面 Host 和远端组件已构建：北京时间 **13:43:09**、**13:43:00**、**13:43:22**。正常重开应用的桌面操作被用户按物理 **Escape** 停止，随后未继续桌面操作；运行中加载状态不当作已更新。用户稍后正常重开即可加载新版 Host 和前端，远端组件仍沿用已有 CNS 准备更新流程，不强制替换活跃 worker。

回归日志：`regression.log`、`dsh-compat-regression.log`；类型检查和 lint：`check.log`、`lint.log`；真实历史投影：`projection-before.json`、`projection-after.json`、`legacy-auth-projection.json`。

证据目录：`.scratch/tool-failure-audit-20261111/`。
