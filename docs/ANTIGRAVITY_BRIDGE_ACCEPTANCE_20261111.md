# Antigravity 工具桥接入与隔离验收

核对日期：2026-11-11。本文补充并取代初次 ACP 验收中的“两项接入缺口待解决”状态，不修改初次测试的历史结果。

## 交付范围

已为独立 provider `antigravity` 实现本机 Windows、官方 CLI 1.5.4、ACP v1 的普通会话入口。没有替换系统中原有 1.3.2，没有修改 PATH，也没有替用户创建生产会话。运行时核对准确 Agent 名称及版本，不把发现到程序等同于已验证兼容。

Gemini、远端 CNS、macOS、任意历史分支、compact、团队、技能安装和第三方扩展导入保持未开放。已有 Claude/Codex/DSH 的账号、会话目录和恢复机制继续各自使用原路径。

## MCP 审批：复用 Host 的执行权限

真实 CLI 仍未为客户端提供的 MCP 调用发出 ACP `session/request_permission`。Crossnode 不依赖该回调授权：MCP 调用通过现有 stdio bridge、RuntimeBridgeGate 和 Host，继续检查当前 turn grant、作用域、审批、撤权及操作幂等账本。

- 生产 MCP bridge + 独立 Host 直接验证 6/6：允许、拒绝、越界拒绝、审批中撤权、迟到批准拒绝、相同 grant/key 不重复执行。
- 真实 ACP → 生产 bridge → 独立 Host 验证 3/3：批准前不写入，批准后执行；拒绝不执行；取消并撤权后不执行。
- 停止先使当前 Host grant 失效，再尝试原生取消；不把仅发送 `session/cancel` 当作取消本机待审批操作的证明。

证据：`.scratch/antigravity-bridge-20261111/permission-{direct,acp}-result.json`。所有任务均为独立临时目录内的合成操作。

## 图片：保留真正送给模型的字节

ACP tool updates 没有回传完整 MCP 图片载荷。为此没有构造假的 ACP image 事件，也没有在前端再次读取当前路径来代替旧图片。

Host 为一次真实执行提供稳定的 request ID；HTTP 重试复用原 transport receipt。异步图片观察器在工具 ACK 前完成，将已授权的 `images_read` 结果按原字节存入现有 Artifacts。会话事件只记录图片 asset ID、hash、MIME、字节数和原路径，不保存 base64，不增加新的文件执行权限。

前端通过已有项目范围的附件端点显示，复用缩略图、悬浮预览和点击放大。按 `grant/request` 去重 Host 图片步骤；按 artifact 身份区分图片。ACP toolCallId 与 Host request ID 没有确定映射时分别显示，不按工具名、路径或顺序猜测关联。

真实模型识别、MCP 图片字节和存储 hash 一致；原图随后改写仍展示旧 asset；序列化事件回放不重复图片。真实浏览器验证了缩略图、hover、放大与重新读取。证据为 `image-acp-result.json`、`image-*-browser.png` 和图片投影测试。

## 原生工具与启动隔离

官方[CLI 权限规则](https://antigravity.google/docs/permissions/#cli-fine-grained-permissions)说明 deny 优先于 ask/allow。但本机实测：正确路径的独立 strict/deny 配置仍让原生 read_file 发来审批。没有证据确认内部根因，因此不把“写入配置成功”当作权限保证。

此接入明确采用 `crossnode_only`：所有原生 ACP 权限请求直接选择 `reject_once`，没有该选项就取消。即使提供可批准的 handler 或 Host 权限，也不放行原生工具。项目操作统一通过 Host MCP。

修正后真实验证 6/6：工作区内外的 read_file、write_file、run_command 均实际请求后失败；测试 secret 未返回，写入/命令目标文件均未生成。证据为 `runtime-acceptance-native-policy-result.json`。这证明客户端的拒绝边界，**不证明 CLI 自身 deny 配置生效或操作系统沙箱成立**。

Antigravity 的 cwd 固定为独立运行目录，不能使用 Host 项目根；子进程 HOME、USERPROFILE、APPDATA、LOCALAPPDATA 独立，账号目录通过明确的原生参数引用，不复制凭据。专用 `crossnode` namespace 的已有冲突设置不会被覆盖。

社区 [#1449](https://github.com/google-antigravity/antigravity-cli/issues/1449) 报告 macOS 1.5.2 存在 Hook/trust 问题。本机 Windows 1.5.4 没有复现其 Hook 正对照，因此保留“未覆盖”，不宣称该漏洞已修复。独立 cwd/HOME 下的认证、MCP 图片和准确会话恢复已真实通过；相关报告将此事实与 Hook 覆盖不足分开记录。

## 会话、停止与恢复证据

`runtime-acceptance-bridge-result.json` 7/7：真实默认模式、Host 批准与拒绝、图片入模及不可变回传、原生取消回执、停止后同进程同上下文续聊、关闭进程后准确 session/load、历史回放与当前输出分离。

只有原 `session/prompt` 返回 `stopReason=cancelled` 才确认原生停止。未知终态、失联或取消未确认时不复用，不重发旧输入。输出、工具步骤和恢复分析按独立 ACP 协议处理，不伪装 Claude 事件；未核实的工具效果继续阻止自动恢复。

本机运行目录与当前 grant 继续由现有常驻 worker 管理。新 worker 集成测试检查了同一进程复用、准确上下文、过期停止请求隔离和旧 capability 文件释放。远端断网继续执行、Linux/CNS 补读和 macOS 行为没有用本机结果替代验收，因而尚未启用。

## 回归与构建状态

本轮检查记录保存在 `.scratch/antigravity-bridge-20261111/`。以最终 `FINAL-VERIFICATION.md` 中的命令、退出码、用例数和产物时间为准；初次失败记录保留，不混入通过统计。

源码、构建产物和运行中的应用分开判断。仅构建不会热更新旧 Host。测试没有向用户现有会话发送提示、重放任务、迁移上下文或更换账号。
