# Claude 反馈修复记录

日期：2026-10-24，Asia/Shanghai。保留 Claude 前端布局，修复后端契约与相关交互；未连接远端服务器、未调用付费模型。

## 逐项处理

| 原反馈 | 本轮处理 |
|---|---|
| 1 输入值/正文暴露 | 审批列表遮罩正文和浏览器 value；本机用户通过 approvals.get 主动展开，记录访问事件；写文件先展开审阅。浏览器填写框默认 password；操作结果回显遮罩。原始请求仍保存于状态库，不声称完整日志脱敏或加密保险箱。 |
| 2 管理端查询 Agent 操作 | 仅在 LocalControl 允许查询当前项目各会话状态、操作和输出；Agent 之间仍按 grant 隔离。前端按游标增量加载命令/服务输出。 |
| 3 全部 RPC 串行 | 状态、列表、快照和命令输出独立读取；管理变更仍保持串行，避免备份与生命周期竞争。 |
| 4 会话无 SSE | 新增 session-events SSE、SDK、游标续读、断线补查/重连、背压与断开清理；会话页面已接入。 |
| 5 未实现能力 | 保留 mtls=false、native_safe_file_replace=false、codex_tool_scope_live_verified=false。这些独立生产能力和真实模型验收仍未完成。 |
| 6 审批/授权上下文 | 审批返回 session_id、workspace_id、execution_node_id、agent_node_id；授权返回 command_profiles、approval_tools 并显示。 |
| 7 Git 类型/节点 | SDK 补齐 entries/omitted_paths/format；管理及 Agent Git 返回实际 node_id。 |
| 8 SQL/unknown 类型 | 工作树/备份返回明确 DTO；全部 66 个管理方法有返回类型，项目流含 grant_id。异构工具 data 仍为 unknown，调用方按 tool 收窄。 |
| 9 缺详情/注销 | projects.get 不启动 Host；nodes.remove 只移除断开的登记、保留历史、不删远端文件，旧 ID 退休；主项目和 can_close 已标识，前端禁用主项目关闭。 |
| 10 查询重开/大快照 | 关闭项目查询返回 PROJECT_CLOSED，显式 open 才重开；快照/列表省略 stdout/stderr；operations.get 按 ID 获取，operations.page 游标分页。 |
| 11 静态资源 | 同源构建目录内允许常见字体/图片，构建器输出 assets；CSP 允许同源字体和 data/blob 图片；保留 Origin/Host、脚本/连接同源与路径边界。 |
| 其他收尾 | 移除闲置再导出；format/format:check 覆盖 TS、TSX、CSS，修复格式问题。未回滚 Claude 文件。 |

## 验证

- 新增 `tests/frontend-contracts.test.ts` 五项集成测试，覆盖遮罩与精确执行、Owner/Agent 隔离、输出分页、慢操作不阻塞查询、关闭语义、节点移除、SSE 鉴权/续读/新事件、静态资源边界。
- `npm run verify` 全通过，**54/54 测试**。最终报告：`.crossnode/verification-1792814082598/report.json`。构建、类型检查、契约导出、远端包构建和 MCP 演示均通过。
- `npm run format:check` 通过，覆盖此前未检查的 TSX/CSS。
- 真实 Edge 浏览器使用独立 fixture：默认不显示正文 → 展开 diff → 批准 → 文件实际写入并读盘核对；Agent stdout/退出码展示；合成会话显示实时事件流；主项目关闭禁用；授权范围展示。
- 浏览器证据：`.crossnode/frontend-fix-ui-1792813768401/browser-evidence.json`；截图同目录 `nodes.png`。捕获 14 次操作、284 个请求，无页面错误。会话数据为合成 fixture，不代表真实模型运行；节点移除由自动化验证，未做真实远端删除/连接。
- 第一轮全量回归 53/54，旧测试依赖隐式打开，更新为显式打开并验证关闭语义后通过。中途构建遇到测试 Host 占用 Windows EXE，关闭本轮测试 Host 后成功重跑。

## 接入与剩余边界

前端须随新版后端一起构建：审批列表不再返回正文；关闭项目不再被运行时查询自动打开；快照不再携带命令大段输出。SDK、Schema、OpenAPI 和 BACKEND_API.md 已同步。

请求原文、文件前版本、命令/模型输出仍可能含敏感数据，备份会携带部分数据。完整加密、日志保留/自动脱敏、mTLS、原生安全文件替换、真实 Codex 模型验收、所有页面完整用户验收仍未完成。测试 Host 和浏览器会话已关闭，证据保留。
