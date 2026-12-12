# 第四轮 · 云端连接与历史启动

2026-12-12。延续[第三轮](AGENT_STARTUP_ROUND_3.md)的口径，分别观察点击发送到原生接收、点击到原生开工。正文、推理和工具输出另计。

## Codex 的节点策略

档案概况按执行位置显示连接选项。诊断沿用 [Codex 0.177.1 的 doctor](https://github.com/openai/codex/blob/rust-v0.177.1/codex-rs/cli/src/doctor.rs#L2236-L2363) 与[系统代理开关](https://github.com/openai/codex/blob/rust-v0.177.1/codex-rs/features/src/lib.rs#L1797-L1810)。本机实验 schema 重新导出并核对了 `ConfigReadParams`、`WarningNotification.threadId`、`ErrorNotification.turnId` 和 `willRetry`。没有新增 App Server 方法。

- 自动诊断在已连接的 Windows 执行节点后台运行，使用该节点执行用户自己的环境和系统设置。只有原生程序、无额外启动参数、无显式代理、系统代理为回环地址、默认 WebSocket 未成功且替代路径 HTTPS 与 WebSocket 握手均成功时才自动切换。Worker 启动原生进程时再次核对代理与可执行文件指纹。当前用户正在使用的进程不被主动中断。
- Linux 诊断使用节点原生设置。自动模式下，当前主线程明确给出 HTTPS 回退通知、原生回合完成且进程可复用时，在同等条件下优先保留它十分钟。不会延长空闲期限、增加节点容量或抢占前台任务。子任务、历史回放、未完成和身份不符的事件不参与判断。切回默认设置会清除留存加分。
- 显式偏好按档案和节点绑定存储。检测结果只在当前连接使用，自动结果最多复用 30 分钟，重连、换节点或配置变更后重新核验。远端不会接收桌面的代理地址、环境变量值或原始诊断日志。检测不发送 prompt。
- [路由测试](../tests/remote-codex-network.test.ts)验证节点切换、断线、手动模式优先、失败降级和真实打包诊断入口的无探测分支。浏览器覆盖本机、Windows 节点、Linux 节点和窄面板。没有真实云端 Codex 档案，未做跨地域握手或在线模型验收。

## Claude 历史预热和重启

前台选中远端已完成的主会话时，检查上次持久记录是否已退役，核对项目、节点、档案、原生会话、当前分支末尾和检出目录代次。在原目录预备 Worker、运行配置、Claude 适配器和未激活的工具桥。不覆盖旧模板，不发授权、不初始化新会话、不执行模型请求。只有同一来源回合、原生 ID 和目录均匹配的正式续接能领取。Worker 在领取时再次核对本轮配置、工具与权限，正式执行仍通过原生 `--resume` 完成。

- 本机 Claude CLI 2.1.337，SDK 0.3.312。`prewarm().claim()` 的锁定声明没有历史恢复参数。[SDK 的 startup](https://code.claude.com/docs/en/agent-sdk/typescript#startup) 可以启动原生进程，但初始化期间可能执行 SessionStart 或 Setup 钩子，因此在仅选中会话时不运行它。
- `prewarmed_history_bridge` 表示已领取备用工具桥。CLI 冷启动仍记作冷启动。只有实际原生接收或开工证据才能推进对应计时。
- 正常退出会关闭已拥有的空闲 Worker。重启后在已确认的原目录用新租约准备替代 Worker。异常退出留下的活 Worker 保持原有观察、停止确认与恢复协议。只读挂接不授予新回合写权。**未实现跨 Host 直接复用仍存活的旧 CLI**。需要旧 Worker 在空闲状态主动交出写权、原子更新代次，并拒绝旧连接迟到的发布与停止请求。
- 准备期间异常退出可能留下尚未领取的备用进程，重新进入时必须继续检查实际所有权，必要时等备用进程到期。未确认的运行不会被重复提交。

## ZCode

按独立 app-server 协议在选中空闲历史或新建会话时准备子进程，只预先发送 `runtime/capabilities`。正式领取后才解析本轮工具、读取账号与配置、创建或恢复会话并订阅。只有一个请求能领取。配置或程序变化、取消和过期会丢弃备用进程。恢复返回的原生 ID 必须与请求吻合，其他会话的状态通知不能覆盖已确认 ID。

`session/send` 写入保留为提交标记。只有对应 RPC 返回 `accepted: true` 并且回显同一输入 ID，才显示原生确认。缺少独立开工证据时，不以接收时间或输出时间代替。模拟 CLI 覆盖新建、恢复、取消、异主通知及错误回执。本机未发现可用的 ZCode 档案，尚未完成真实 ZCode CLI 验收。

## 验证

`npm run check` 通过。45 个测试文件共 512 项，全部通过、无跳过。Workbench、远端组件和桌面 Host 已构建。22 个远端构件的文件长度与 SHA-256 均符合清单。隔离启动新版桌面 Host，浏览器返回 HTTP 200，加载的 app.js 与构建产物逐字节一致，无页面异常，隔离 Host 正常退出。未重启正在工作的桌面 Host。

[打包 Worker 测试](../tests/history-standby-worker.test.ts)使用两个模拟 CLI。Claude 选中时原生启动次数为零，ZCode 在接管前只有一次能力握手。领取后两者均沿用原会话，各自只提交一次。相关[重启测试](../tests/idle-runtime-restart.test.ts)与[预热测试](../tests/conversation-prewarm.test.ts)另外检查旧进程状态、目录和来源回合。以上数据仅说明行为，不能据此估算真实云端节省秒数。

正式使用时按节点、Provider、新建或历史、冷启动或常驻分组，分别统计原生接收和开工的 P50、P95、证据覆盖率与失败次数。目标仍为常驻 0.5 秒、预热新会话 0.8 秒、切历史 1 秒、重启首次 1.5 秒。
