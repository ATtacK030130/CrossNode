# Crossnode 实施状态

更新日期：2026-10-25（Asia/Shanghai）。设计基线为 2026-10-23 v1.0。

## 当前交付

远端节点新手接入与自动环境初始化后端已完成：Owner `nodes.onboarding.host_key/start/get/prepare/finish/cancel` 自动获取并固定服务器身份、认证后检查环境与已有安装、识别同一节点；兼容组件直接复用，缺失/不可用Node自动准备私有Node24并上传校验，旧版/不完整安装采用新目录修复并保留原文件。官方归档在本地按固定成员与ELF架构解析，服务器无需tar/gzip；不替换系统Node、不要求修改Shell或手动运行安装命令。节点ID和运行路径由软件提供，Agent尚未安装时也可登记，不把环境就绪当作模型可用。支持同身份已保存认证复用、原ID/修订更新、下载重试、取消和重启unknown，禁止撤销主机密钥绕过。接入契约见 [NODE_ONBOARDING.md](docs/NODE_ONBOARDING.md)。

最终全量 **373/373通过**，0失败、0跳过，原生/工作台/远端构建、契约导出、类型检查及本地MCP demo全部通过：[报告](.crossnode/verification-1792927405794/report.json)。新增26项涵盖真实本地SSH/SFTP协议与合成Linux命令/文件系统、自动初始化/复用/修复、身份与权限、下载与归档校验、取消后迟到结果、保存认证和缺Agent启动拒绝。中间一轮372/373的Owner测试调用错误已修复，原失败报告 `.crossnode/verification-1792927008898/report.json` 保留；早期366/366是历史基线。SDK/纯后端/契约/bundle/文档等24项同步到Claude独立工作区，44个前端文件保持不变，独立类型检查通过；同步/最终审计见 `.crossnode/node-onboarding-sync-1792924359870/`。管理方法增至162，Agent工具仍35。未修改前端，未连接截图中的新服务器或在用户服务器安装组件，未调用模型或重启活动桌面/连接服务；自动向导需Claude接入，新接口需载入新后端，模拟安装通过不等于真实Linux服务器安装验收。

节点硬件/实时占用后端及桌面壳主题同步已完成。Owner `nodes.telemetry.get/history` 使用现有SSH按配置运行用户执行固定只读采集器，返回CPU、Linux内存/交换空间、非临时文件系统容量/占用、采样时间、缓存与失败状态；5秒合并采样、最多4项并行、8秒channel超时、120项内存历史、epoch/reset、断线清理，不增加Agent工具或调用模型。真实美国服务器连续两次采集通过，确认4个逻辑处理器、8327102464字节内存；缺失CPU频率返回null，bpf/configfs不作为硬盘。桌面壳只向精确Owner回环来源/主窗口开放主题设置，观察data-theme同步原生标题栏；新EXE构建及独立暗/浅主题窗口集成检查通过。详见 [NODE_TELEMETRY.md](docs/NODE_TELEMETRY.md)。

本轮全量 **347/347通过**，0失败、0跳过，构建/契约导出/类型检查/MCP demo通过：[报告](.crossnode/verification-1792912284745/report.json)。实测发现的频率缺失与伪文件系统过滤调整后，专项14/14和类型检查通过；格式检查通过。管理方法156，Agent工具35。后端/SDK/契约/bundle与反馈文档等15项同步到Claude独立工作区，38个前端文件哈希不变，独立类型检查通过。用户四张截图、前端问题与技术契约共9项已上传 `/home/dev/crossnode-feedback-20261025-895c47d8/`，每项已回读SHA-256校验，dev可读；未上传源码/凭据。入口 [FRONTEND_REVIEW_20261025.md](docs/FRONTEND_REVIEW_20261025.md)，本轮采集/上传/同步证据 `.crossnode/node-feedback-1792912284745/`。未重启用户活动窗口、连接服务或Claude；新窗口主题需使用新EXE，监控/发现/保存认证/测试交互仍由Claude接入，新接口需载入新后端。

未保存 Agent 配置的测试后端已完成：Owner `agent_profiles.test.start/get/cancel` 使用当前草稿，区分 CLI 配置检查与真实模型响应测试；远端路径留空时明确展示节点继承的可执行路径和实际运行用户。真实调用要求显式确认，使用固定最小提示与随机响应校验，不挂载用户项目；稳定测试编号去重、取消、超时、断线/重启 unknown、并发与运行环境互斥、原生配置固定和脱敏结果均已实现。接入说明见 [AGENT_CONNECTION_TESTS.md](docs/AGENT_CONNECTION_TESTS.md)。

本轮全量 **333/333 通过**，0失败、0跳过，原生/工作台/远端构建、契约导出、类型检查及真实本地MCP demo通过：[报告](.crossnode/verification-1792910666202/report.json)。新增22项覆盖草稿、CLI适配器、Owner HTTP和本地SSH/SFTP；最终运行环境占用统计/备份保护修改后，类型检查及HTTP/远端用例另行3/3通过，格式检查通过。所有模型使用合成CLI，所有SSH使用临时本地服务，未验证用户真实账号或美国服务器。管理方法增至154，Agent工具仍35。后端/SDK/契约/runner及接入文档已同步到Claude独立工作区，38个前端文件哈希不变；同步备份见 `.crossnode/agent-test-contract-sync-1792910740312/`。前端按钮仍需Claude接入，当前桌面端、连接服务和远端Claude未重启，新接口需载入新后端后生效。

本地Agent自动发现与SSH认证保存后端已完成。Owner `agent_profiles.discover`只读扫描PATH/常见目录，返回候选与 `manual_input_required`，先选择候选、未发现再手填；不执行候选、不读Agent认证或自动登记。本机扫描发现Codex，Claude/DSH在当前范围未发现。节点和托管连接可显式 `remember_credentials:true`，认证成功后使用Windows DPAPI CurrentUser保存密码/私钥口令，下次空认证请求复用；有安全状态/忘记接口、完整SSH身份绑定、重启恢复、并发忘记不复活、删除/归档清理、备份排除及隔离验收拒绝。详见 [AGENT_DISCOVERY_AND_SSH_AUTH.md](docs/AGENT_DISCOVERY_AND_SSH_AUTH.md)。

本轮全量 **311/311通过**，0失败、0跳过，构建、契约导出、类型检查与真实本地MCP demo通过：[报告](.crossnode/verification-1792908507954/report.json)。另在最终清理修改后复测托管连接DPAPI重启恢复1/1和类型检查通过；格式检查通过。所有SSH使用临时本地服务，未连接用户远端或调用模型，未自动保存历史聊天密码。管理方法增至151，Agent工具仍35。SDK/纯后端与契约等13项同步到Claude独立工作区，38个前端文件哈希不变，独立类型检查通过；备份见 `.crossnode/agent-discovery-auth-sync-1792908683383/`。现有前端、Owner进程与服务未重启，界面须Claude接入，新接口需载入新后端后生效。

Agent 上下文优化已完成：模型默认精简写入/命令/操作回执、文件范围读取、带完整 hash 的唯一片段替换、浏览器精简/区域快照与增量事件；Owner 旧调用保持完整返回，错误/unknown/partial/审批与幂等证据不删。详见 [CONTEXT_EFFICIENCY.md](docs/CONTEXT_EFFICIENCY.md)。工具数仍为35，管理方法仍为146。原文件 diff 与命令日志保留本地，模型按需取全文；浏览器保留当次请求的有界快照，不能还原未捕获的历史正文。

本轮全量测试 **295/295 通过**，0失败、0跳过，原生/工作台/远端构建、契约导出及类型检查通过：[运行报告](.crossnode/verification-1792906749438/report.json)。该次 verify 在最后 MCP demo 因脚本仍从状态摘要读取 stdout 而失败；demo 已改用 commands_output，真实 MCP 演示和类型检查复测通过，格式检查通过：[最终验证](.crossnode/context-optimization-1792906794943/validation-final.json)。原始 verify 失败报告保留，不改写历史。

旧连接26次写入结果只读投影：UTF-8 JSON 307864 → 19546字节，减少93.65%；真实Edge样例快照68141 → 8614字节，减少87.36%。这是回包数据量，未测真实模型token或费用。SDK/纯后端与契约等32项已同步到Claude独立工作区，38个前端文件哈希不变，独立工作区类型检查通过；备份/核对见 `.crossnode/context-backend-sync-1792906877211/`。本轮未调用真实模型/用户远端，未重启活动服务或改前端；已有进程不会热加载，重建使用新构建的连接后通过workspace_info的 `agent_context_protocol:1` 确认生效。

新版前端后续反馈的四项后端契约已修复：基于执行证据的 RPC 错误 outcome、连接事件流纪元/reset、会话稳定分页、浏览器持久历史查询。接入说明见 [FRONTEND_CONTRACT_FIXES_20261025.md](docs/FRONTEND_CONTRACT_FIXES_20261025.md)。SDK、Schema/OpenAPI 和纯后端依赖已同步到 Claude 独立工作区，38 个前端文件哈希保持不变，独立工作区类型检查通过；备份、同步清单及最终核对见 `.crossnode/backend-contract-sync-1792903111847/`。系统页能力统计是前端待修项，明确仅统计 `features`。

最新全量结果 **283/284**：[报告](.crossnode/verification-1792904259814/report.json)。唯一失败为旧 Windows parent-death 测试等待 READY 超时；本轮四项契约测试均通过。随后本轮针对性测试及完整 Windows 执行器测试组合复测 **19/19** 通过，类型检查和 MCP demo 通过：[最终复测](.crossnode/backend-fixes-final-1792904779607/report.json)；格式检查通过。全量报告保留失败状态，不视为全量全绿。此前一轮 283/284 中的扩展拒绝幂等兼容问题已修复，另将旧撤权测试改为等待 MCP handler 实际接收信号，复测通过。原报告 `.crossnode/verification-1792902684618/report.json` 保留。

本次未调用真实模型或用户远端服务器，未重启活动 Owner API、连接服务或验收浏览器；新代码需要在当前 Agent 工作结束后重启相关进程才会生效。未修改前端源码或整合前端。

本地前端浏览器验收通道已补齐，使用 `--browser` 将独立前端构建、隔离验收后端及桌面/窄屏浏览器交给托管连接管理。公网 `visual_origins:[]` 不影响本地 `browser_*` 工具，无需公网图片地址或逐张批准。使用方法见 [浏览器验收通道](docs/FRONTEND_BROWSER_SESSION.md)。

本轮全量自动化 **275/275 通过**，0 失败、0 跳过：[报告](.crossnode/verification-1792898223537/report.json)。2026-10-25 另在已授权远端服务器完成 MCP 自检及两个视口的 PNG 传输，实际打开截图确认显示新版界面：[部署证据](.crossnode/frontend-browser-connection-1792898299508/report.json)。未调用真实模型；预览使用独立验收数据，不能代替生产流程和用户视觉验收。30 个独立前端源码文件哈希保持不变，未整合前端。

本轮 Claude 十项后端反馈已处理：SDK HTTP/格式错误保留上下文、事件纪元/reset、独立 Owner 核验记录、活动时间持久化、审批团队关联、事件尾页、操作筛选、PNG/精灵图素材托管、验收说明读取和 Owner 审批语义文档。详见 [后端反馈修复与接入契约](docs/BACKEND_FEEDBACK_FIXES.md)。

全量自动化 **273/273 通过**：[最新报告](.crossnode/verification-1792873289741/report.json)，0 失败、0 跳过；构建、契约导出、远端 bundle、类型检查与 MCP demo 均通过。最终 SDK 错误结构校验另行 **4/4 复测通过**。未调用真实模型或远端服务，用户验收页未自动重启。初轮 OpenAPI 脚本的参数联合类型检查失败已修复，原报告保留于 `.crossnode/verification-1792873217075/report.json`。

新版 SDK/纯后端依赖及接口文档共 18 项已同步到 Claude 当前独立工作区；30 个前端源码文件同步前后 SHA-256 相同，独立工作区类型检查通过。同步前版本备份及清单位于 `.crossnode/backend-contract-sync-1792873527318/`。未修改前端布局/组件/样式、未整合回原项目；新功能仍需 Claude 在前端接入。

**核心开发后端已可运行；完整后端与生产门禁仍未全部完成。前端页面由 Claude 维护；本轮只实现后端、接口契约和测试。** 本轮新增任务团队、手动主管、有界依赖队列、成员消息与报告、团队验收、角色绑定和执行状态事件。此前原生配置与扩展能力保留；Claude 契约问题见 [修复记录](docs/CLAUDE_FEEDBACK_FIXES.md)。

当前有 162 个管理方法、35 个 Agent 工具、38 份工具/配置 Schema、管理 API Schema、OpenAPI、浏览器 TypeScript SDK，以及 Rust Windows 执行器。`visual_capture` 的历史真实远端 Claude 验证仍保留于 [视觉浏览说明](docs/VISUAL_BROWSER.md)；不能据此宣称本轮团队功能已经通过真实模型或远端验收。本轮没有重启既有服务或远端 Claude，新接口需要运行更新后的后端。

任务团队支持选择已配置 Agent、Owner 指定/更换主管、只读主管规划与有限复盘、分工依赖、全局/团队并发预算、同 profile 和项目写入串行、暂停/取消、持久消息和来源可区分的报告。异步授权/校验结束后重新检查写占用；手工会话和团队写入双向互斥。重启将未确认工作标为 unknown，必须人工核对，不自动重放模型调用或副作用。团队验收不自动接受父 Task。详情：[任务团队后端](docs/TASK_TEAMS_BACKEND.md)。

角色绑定与 Agent 运行配置独立；提供不透明素材引用、动作语义映射、明确标为 flavor 的装饰短语、成员真实状态和可续接团队 SSE。未实现协商选举主管、运行中扩员或导入人物的动画渲染。PNG/精灵图素材导入与托管已补齐，见 [后端反馈修复](docs/BACKEND_FEEDBACK_FIXES.md)。详情：[角色与状态数据契约](docs/TEAM_PRESENTATION.md)。

上一轮团队全量自动化 **262/262 通过**：[验证报告](.crossnode/verification-1792862693228/report.json)，覆盖原生/工作台/远端包构建、契约导出、类型检查和 MCP demo。最后补充的启动前 Agent profile 占用复核，通过 `node --test tests/team-api.test.ts` 再次验证 **13/13**。新增团队测试共 69 项，使用临时 SQLite 和本机合成 CLI/MCP；`model_called:false`、`remote_verified:false`。未改前端源码，未调用真实模型或重启用户既有服务。细项见 [任务团队契约的验证记录](docs/TASK_TEAMS_BACKEND.md#14-接入验收边界)。

Agent 配置已支持可选原生引用：Codex 的配置目录/profile、Claude 认证目录、DSH 无秘密 provider JSON。Codex 与 DSH 的引用内容会固定摘要并在启动前复核；Codex 诊断只读原生账号状态，不创建模型回合。DSH 保留受控执行器，不导入任意个人插件或凭据库。详情：[原生配置契约](docs/NATIVE_AGENT_CONFIGURATION.md)。

扩展后端已支持全局/Agent/项目/会话绑定、deny 优先、依赖预检、固定 Skill 资源和 MCP 工具目录、默认审批、原键去重、未知结果对账、禁用不复活及在飞调用取消。MCP 连接器目前在本机托管 STDIO/HTTP；远端 Agent 可通过 Crossnode 使用它，但远端 MCP 连接器进程托管、原生 Skill 安装器、Skill 脚本自动执行、OS 沙箱仍未实现。前端接入契约：[EXTENSION_BACKEND](docs/EXTENSION_BACKEND.md)。

连接服务使用说明与真实/模拟验证范围：[CONNECTION_SERVICE.md](docs/CONNECTION_SERVICE.md)。连接模块的交付不代表整个工作站生产门禁已全部完成。

上一轮原生配置/扩展全量自动化 **193/193 通过**：[历史报告](.crossnode/verification-1792855212480/report.json)，包含原生构建、工作台构建、接口导出、远端 bundle 构建、类型检查及 MCP demo。覆盖本机合成 CLI → MCP 桥 → Host → 独立 MCP 子进程、审批/去重/版本固定/撤权、自然到期与关闭服务、目录漂移及凭据回显脱敏。该轮前端源码 20 个文件的实施前后 SHA-256 一致。

首轮 192/193 的唯一失败是独立前端交接目录遗漏新增 `packages/extensions` 类型依赖，已修复 allowlist，并加入两份纯后端契约文档；第二轮全量通过。失败记录保留于 `.crossnode/verification-1792854808455/report.json`。上一轮 131 项报告仅作历史基线。

长任务会话已支持不设总时长、可选总时长上限、仅提醒的无活动监测及显式会话授权续期。旧固定授权和旧请求幂等语义保留；异常重启先撤销遗留托管凭证。验证与运行边界见 [长任务策略](docs/LONG_RUNNING_SESSIONS.md)。

2026-10-24 版前端曾完成核心操作的独立浏览器联调，并在零文件冲突的检查结果下整合回原项目。2026-10-25 用户正在验收的“接力编队”版本仍在独立工作区，尚未整合。Claude 提出的服务启动、连接编辑/归档、事件尾页与 SSE、跨项目待办、Owner 按凭证和幂等键查询五项缺口已补齐；旧前端完整备份可恢复。详见 [前端验收与整合记录](docs/FRONTEND_ACCEPTANCE_20261024.md)。视觉满意度、暗色和完整无障碍验收仍保留为未验收。

节点编辑已经实现：同 ID 修改认证、名称和路径；身份变化确认、版本冲突、会话历史快照与恢复绑定。全量自动化 58/58 通过，浏览器完成独立节点编辑流程。详情：[节点编辑说明](docs/NODE_EDIT.md)。此前 54 项报告保留为历史验证。

接口：[BACKEND_API](docs/BACKEND_API.md) · 前端接入：[FRONTEND_HANDOFF](FRONTEND_HANDOFF.md) · 本轮证据：[BACKEND_REPORT](docs/BACKEND_REPORT.md)。历史证据：[首轮本地报告](docs/P0_REPORT.md) · [P0 远端报告](docs/REMOTE_P0_REPORT.md)。

## 工作包状态

| 任务包         | 当前状态                            | 已完成部分                                                                                                                                 | 剩余条件                                                                                       |
| -------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| WP-01          | live_verified（本次受控任务）       | 远端 Claude 2.1.308 通过 MCP 修改 Windows 示例并运行测试，结果独立核对                                                                     | 更广的原生工具/故障场景与版本支持矩阵                                                          |
| WP-02          | managed_service_verified            | 固定主机密钥、托管回环隧道、真实 MCP 健康检测、重连/崩溃恢复、持久状态、按键核对、续期/撤销和登录启动                                      | 自动配对、mTLS、安装包分发与更多故障/兼容矩阵                                                  |
| WP-03          | in_progress                         | 创建时加入 Job Object、取消/崩溃清理后代、无关进程保护、原生独占状态锁、Host 崩溃后重开                                                    | 原生文件句柄竞争、强隔离、进程逃逸完整矩阵                                                     |
| WP-05          | in_progress                         | 项目/节点/会话/任务/产物/托管连接/Agent 档案/扩展/团队/角色绑定领域表、162 个管理方法、Schema/OpenAPI/SDK、管理与工具幂等、事件                    | Rust 类型生成、完整迁移与生产存储恢复                                                          |
| WP-06          | in_progress                         | 独立用户控制身份、授权签发/撤销、到期/范围/策略复核、私有凭据文件                                                                          | 节点证书、mTLS、生产凭据存储                                                                   |
| WP-07          | in_progress                         | 多项目注册/重开、文件工具、敏感路径、AGENTS/CLAUDE 规则来源、嵌套 ignore 与否定规则                                                        | 全局 Git excludes、大项目支持                                                                  |
| WP-08/09       | in_progress                         | 条件替换/恢复、Git 状态与差异、partial/unknown 人工核对和审计                                                                              | 原生安全替换、三方恢复、完整 Git 归属分析                                                      |
| WP-10/11       | in_progress                         | 固定命令、开发服务、Job Object、输出游标、精确请求审批、Bridge 等待本地决定                                                                | 强隔离、完整长期等待恢复                                                                       |
| WP-12          | live_verified（受控任务）           | 新管理 API 真实远端 Claude 回合、7 次项目调用全部走 Crossnode；取消/恢复目录绑定/事件后端                                                  | 复杂审批和原生恢复真实验收、版本支持矩阵                                                       |
| WP-13          | protocol_verified / live_unverified | 真实动态工具注册、模拟工具回调与原生审批拒绝、会话/取消/恢复适配；已按本机 app-server Schema 核对输入和工具图片格式                        | 上次真实请求遇到 Subscription Sharing 用量上限；本轮未重新调用模型，图片理解和更多版本仍需实测 |
| WP-04/15       | foundation_verified                 | Tauri 开发壳、Claude 多页前端、受控浏览器审批写入/Agent 输出/会话 SSE 验证                                                                 | 所有页面完整交互、原生完整交互与安装包未验收                                                   |
| WP-14/16/17/20 | in_progress                         | 未知结果封锁、任务团队与手动主管、持久队列、成员消息/报告、证据交接、revision 用户验收、角色绑定与状态 SSE                                                     | 跨厂商真实协作、完整日志脱敏/保留/审计导出                                                     |
| WP-18/19       | foundation_verified                 | 独立工作树创建、文本条件整合、冲突拒绝；独立浏览器真实操作/截图/同源限制、Agent 资源 scope；公开网站显式来源授权与远端 Claude 真实图像消费 | 自动三方合并、二进制/删除整合、复杂浏览器验收矩阵、完整动效与持久交互                          |
| WP-22          | foundation_verified                 | 状态数据库/产物备份、hash 校验、新目录恢复、旧授权撤销                                                                                     | 项目源码备份、加密、断电/磁盘满矩阵、跨机器迁移                                                |
| 其他工作包     | not_started                         | 保留设计与验收依据                                                                                                                         | 按 P0/P1 门禁逐步推进                                                                          |

历史真实模型代码修改验收限定于专用算术项目；连接服务自检使用另一独立测试目录，无模型调用。此前真实模型视觉验收仅允许公开 Belay 截图，未在该诊断回合进行文件或命令操作。本轮团队验证使用本机合成服务，不调用模型。旧报告为历史基线；连接服务验证报告见 [CONNECTION_SERVICE.md](docs/CONNECTION_SERVICE.md)。不能把模拟通过、模型完成、本地测试通过和用户验收合并成一个完成标记。

## 下一步输入与工作

新后端远端验收沿用已授权服务器和普通 `dev` 用户，专用通道与 Host 已关闭、授权撤销、证据保留。后续补齐：原生文件竞争边界、节点身份/mTLS、日志保留/脱敏、安装更新和故障矩阵，最终跨厂商及真实项目验收。

Rust 1.99.1 已安装到项目目录，MSVC/WebView2 已有；Tauri EXE 构建及启动检查通过。Coordinator/Host 仍为 TypeScript，生产 Rust Host 迁移尚未完成，见 [ADR-0002](docs/adr/0002-backend-control-plane.md)。
