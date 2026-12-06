# Antigravity ACP 隔离验收

验收日期：2026-11-11（北京时间；测试目录沿用任务开始日期 `20261110`）。本轮仅 Antigravity，Gemini 接入暂缓。

## 结论

**后续状态更新**：本文保留初次 ACP 原生通道的 10/12 结果。MCP 审批和图片展示随后通过 Crossnode 现有工具桥补齐；限本机 Windows 1.5.4 的实际接入及权限边界见 [桥接验收报告](ANTIGRAVITY_BRIDGE_ACCEPTANCE_20261111.md)。下段结论描述初次测试当时的状态。

Antigravity CLI 1.5.4 的 ACP v1 可完成真实认证、原生会话恢复、原生写操作审批、取消与图片识别，但**尚未满足 Crossnode 完整接入条件**：客户端提供的 MCP 工具没有触发 ACP 审批回调，工具图片也未通过 ACP 传回可展示载荷。因此保持 Crossnode 原运行链路，不启用新 provider。

## 环境与隔离

- 官方 Windows x64 CLI 单独下载到 `.scratch/antigravity-acp-20261110/bin/agy.exe`，SHA-512 与官方 updater manifest 匹配，原安装 1.3.2 未替换、PATH 未改。Authenticode 信任未确立，不将 manifest 摘要验证表述为签名验收。
- 使用真实客户端名 `crossnode-isolated-probe`，不伪装成受特殊支持的编辑器。
- HOME、APPDATA 等使用独立测试目录；原生数据使用新的 `crossnode-acp-*` 应用子目录，关闭默认自定义加载。工具和图片只使用合成夹具。原生写权限三态最终在系统 Temp 的独立 workspace 测试，避开项目祖先的 AGENTS/技能加载。
- 认证使用官方 `authenticate(oauth-personal)`。直接访问 Google token 接口曾超时；为测试子进程设置本机已有 `127.0.0.1:16411` 代理后成功。不改变系统代理，不退出或换掉现有账号。local tier 元数据为 Google AI Pro。
- 测试未启动 Crossnode Host、未向 Crossnode 原会话发送消息、未修改 grant/恢复记录/节点配置。它证明新入口的行为，不替代现有 CNS 的断线恢复测试。

## 已通过项目

| 项目 | 实际证据 |
| --- | --- |
| 未登录行为 | 空白配置 initialize 成功；session/new 返回 -32000 Authentication required |
| 认证 | 代理修正后 authenticate 成功，session/new 成功，并完成真实模型回复 |
| 恢复准确会话 | 首轮保存随机 nonce；关闭 ACP 进程，启动新进程，用准确 sessionId 执行 session/load，模型正确返回 nonce |
| 拒绝写文件 | 实际收到 edit 写请求，回 reject_once；目标文件不存在 |
| 允许写文件 | 选择实际返回的 allow_once optionId，目标测试文件生成 |
| 审批等待中取消 | 回 cancelled 并发 session/cancel，原 prompt 返回 stopReason=cancelled，目标文件不存在 |
| 输出中停止 | 收到首段输出后取消，原 prompt 返回 cancelled |
| 停止后复用 | 同一进程、同一会话下一轮正确返回此前 nonce |
| 运行中工具取消 | MCP gate 已开始、尚未提交 marker 时取消；MCP AbortSignal 生效，marker 不存在，同一进程可继续 |
| 直接图片输入 | 未在文本中提供答案，模型正确读取随机三格图的形状、颜色和数字 |
| MCP 图片入模 | 使用新会话，图片只由 fixture_read_image 返回；模型正确读取图中信息，排除前一轮直接图片的上下文提示 |

颜色分类允许 amber 与图中黄橙色相应表述，形状和数字逐格匹配。不能把“ACP 接受 image 参数”单独当作模型看到图片；本轮核对实际模型回答。

## 两项接入缺口

### MCP 工具审批不能只依赖 ACP 回调

默认测试中，fixture_gate 实际写入测试 marker，但没有 `session/request_permission`。随后在独立 settings 写入 `toolPermission: strict` 与显式 `mcp(*)` ask 规则，再以新会话验证，仍未收到该回调。

原生 write_file 的允许、拒绝和取消回调都可用，因此不是客户端完全不支持审批。当前不能宣称所有 MCP 调用都会经过同一原生审批路径，也未找到官方对客户端传入 MCP 的通用豁免承诺。官方文档说明 MCP 默认 Ask；官方仓库存在类似独立用户报告，但不是厂商已确认根因。

后续接入时，Crossnode 的 MCP bridge 必须保留本机 grant、审批、作用域和幂等账本，不能以“ACP 已负责审批”为由移除。还需用真实 bridge 的拒绝/允许/取消闭环做隔离验收。

来源：[MCP 权限](https://antigravity.google/docs/mcp/#mcp-permissions-and-access-control)、[相似独立报告 #1450](https://github.com/google-antigravity/antigravity-cli/issues/1450)。

### 工具图片的客户端展示载荷缺失

保存完整 ACP 通知后递归检查，测试工具的 `tool_call` / `tool_call_update` 只包含状态等信息，没有 type=image 对象，没有 PNG base64，没有资源 URI；与此同时模型能够准确识别同一 MCP 图片。

因此“工具图片进入模型”通过，“从 ACP 原样取得图片给 Crossnode 前端显示”未通过。可行候选是复用 Crossnode 工具桥自己的图片/产物记录提供前端展示，再按实际 tool call 关联去重；这只是待验证方案，尚未实现，不能伪造 ACP 返回了图片。

## 证据与未覆盖范围

主目录：`.scratch/antigravity-acp-20261110/`。

- `binary-report.json`：版本、官方来源和文件摘要。
- `probe-result.json`：空白目录认证拒绝与握手。
- `authentication-result.json`：认证和新会话。
- `acceptance-result.json`：首轮、跨进程恢复、原始 MCP 审批缺口、停止与图片回答。
- `native-permissions-clean-result.json`：最终干净 workspace 的原生 edit 三态；较早拒绝技能读取的结果不冒充写拒绝证据。
- `running-tool-cancel-result.json`：运行中 MCP 取消与无副作用确认。
- `image-trace-result.json`、`image-notifications.json`：新会话图片识别与完整通知载荷。
- `mcp-strict-result.json`：strict/显式 ask 配置后的 MCP 回调观测。
- `SUMMARY.json`：逐项判断与接入 gate。

未覆盖 Linux/macOS、真实云端 Antigravity、在途网络中断、Host 崩溃后准确投递对账、未完成输入的 exactly-once、任意历史分支，以及所有模型的能力差异。跨 ACP 进程加载已完成会话，不等于网络断线时任意任务都可自动重试。

已退出测试自有 ACP/MCP 进程；保留独立测试历史和合成夹具用于复核。原始 native 日志只留在工作区 scratch，不随文档复制 OAuth 链接或凭据。
