# Claude 执行用户与 root 权限模式修复

日期：2026-11-10。唯一源码目录：`D:/PythonCode/Agent/work`。

## 原因与修复

美9区的失败轮 `session-b92222576acf4f5b` 在初始化阶段退出，`model_started=false`、`native_session_id=null`。节点以 root 登录且执行用户也是 root，当前模式是 `bypassPermissions`。CLI 2.1.322 在真实服务器上拒绝这种组合；普通模式附带 `--allow-dangerously-skip-permissions` 同样被拒绝。

启动规格现在接收执行端实际 UID。普通模式且 UID=0 时不传 allow-bypass 参数；root 显式请求 Bypass 时在 fork、启动或提交用户输入之前明确拒绝，不偷偷改权限模式。非 root 保留原有运行中切换能力。SDK 预热的 `allowDangerouslySkipPermissions` 同样从统一启动规格派生，不再硬编码开启。执行身份在实际启动进程上取得，不用 Windows Coordinator 的身份推断云端 UID。

错误分别为 `CLAUDE_STARTUP_ROOT_BYPASS` 和 `CLAUDE_STARTUP_SANDBOX_UNAVAILABLE`；历史 `CLAUDE_STARTUP_PERMISSIONS` 保留兼容。普通身份检查与沙箱要求不能混为一条修复建议。

官方契约：[CLI 参数](https://code.claude.com/docs/en/cli-reference)、[Agent SDK TypeScript](https://code.claude.com/docs/en/agent-sdk/typescript)。固定 SDK 为 0.3.312；目标 CLI 真实版本为 2.1.322。文档契约、模拟协议测试和真实 CLI initialize 分别记录，不替代模型推理验收。

## 美9区迁移边界

- SSH 登录保持 root；执行用户为用户明确指定的 dev，UID/GID 1001，无新增 sudo 组成员资格。
- `/home/dev` 及私有配置目录为 0700，凭据配置为 0600。
- root 原有 Claude 配置先私有备份，复制到 dev 独立 HOME；原配置、旧 CNS 目录、旧会话记录不删除、不重写。
- Claude 原版可执行文件与完整 Node 运行环境复制到 dev 可访问目录，避免通过开放 `/root` 遍历权限使其可用。
- root 与 dev 的 `auth status` 都显示登录，邮箱摘要相同、套餐 Pro。凭据文件摘要相同；原始邮箱、令牌和密码不写入报告。
- 最初核查只有一条失败且没有 native ID 的运行记录；云端源配置的 projects 目录也无历史。正式切换前用户又进行了一次启动，第二条同样在模型启动前失败、没有 native ID。两条原记录均原样保留，此次无需迁移已建立的原生聊天上下文。不能将这次结论推广为有 native ID 的历史会话可任意跨用户恢复。
- 本机节点身份改变仍遵循 revision、凭据绑定和旧 grant 撤销机制，不放宽 `nodeRuntimeHash` 或恢复兼容性检查。保留原会话 ID、失败轮和权限设置，只接受新成员档案修订供后续主动发送。

## 已完成的验证

本地类型检查通过。针对权限模式、SDK、初始化错误、原生交互、运行目录、会话兼容性、持久事件与观察的联合回归 104 项全部通过。

另一次额外运行的 `runtime-failure.test.ts` 中，DSH persistent 缺失程序夹具期望 `AGENT_UNAVAILABLE`，实际得到 `INVALID_CONFIG`；独立重跑一致，未修改 DSH 代码，也未据此宣称完整仓库回归通过。

真实服务器隔离验收：

| 场景 | 结果 |
| --- | --- |
| dev + Bypass，修后生产启动规格 | CLI initialize ACK，约 1799 ms |
| root + default，不带 allow-bypass | CLI initialize ACK，约 1601 ms |
| root 显式 Bypass | 启动规格明确报 root 专属错误 |
| dev CNS 正常准备 | ready，目录为新 runtime-dev |
| 关闭测试自有控制连接 | 旧 ready 变 unchecked，重新准备约 1185 ms，连接同一服务 epoch |

只发送 initialize 控制消息，未发送 user 消息、未调用模型。仅结束自有隔离 CLI；临时目录已清理。真实控制连接重连与本地持久运行回归均有证据，但本次没有用真实用户任务制造网络断线。

证据：`.scratch/us9-root-dev-20261110/` 下的 `dev-auth.json`、`dev-node.json`、`smoke-startup.json`、`smoke-cns.json`、`smoke-cns-reconnect.json`、`regression.log`。

## 新注册节点的默认执行用户

新 Linux 节点以 root 登录、未指定执行用户时，默认使用 `crossnode`。检查阶段只查询账户，不创建；确认准备后才创建普通用户、私有 HOME 与 CNS/Node。用户的 root Claude 程序和登录配置不作为 crossnode 的可用程序或认证结果，Claude 需在该执行用户环境下安装、登录。

未登记的同名 crossnode 用户会核验非零 UID、`/home/crossnode` 所有者及非符号链接、无 root/sudo/wheel/admin 组成员关系；不通过则给出错误，不覆盖其原配置或撤销原权限。组检查不等于对任意自定义 sudoers 的完整证明。新注册显式以 root 执行也会拒绝。

已有节点重登记时保持原执行身份及 HOME，包括既有 dev 或 legacy root；多个身份匹配时要求明确选择，不默默新建第三个节点。其他非 root SSH 用户沿用原执行身份。

新增注册逻辑的本机 SSH/SFTP 隔离夹具与帮助函数回归 53 项全部通过；与上述 104 项为不同测试文件。尚未为测试在真实服务器另建 crossnode 用户，美9区按此前用户明确要求迁移为 dev。前端、Host 与远端组件已构建。

## 当前交接状态

用户正常退出后，已确认桌面及 Host 均停止，并于北京时间 2026-11-10 22:35 完成正式配置切换。节点 revision 1→2，成员 revision 2→3，原会话 revision 4→5 并接受成员 revision 3；会话 ID、设置和权限不变。

切换前保存 SQLite 一致性备份和原 DPAPI 加密凭据封装。通过生产 Nodes.update 和 AgentProfiles.update 修改身份与程序路径；离线只更新原会话接受的成员修订。旧授权撤销队列按原机制保留，root SSH 密码在内存中重新绑定至新节点身份并由 DPAPI 加密保存，没有输出明文。

最终用正式持久配置（无路径覆盖）及重新绑定的保存凭据完成真实 SSH 连接，dev CNS ready，完整组件目标与安装摘要一致，独立账号读取与原邮箱摘要匹配、套餐 Pro。所有 agent_sessions、session_events、conversation_turns、session_durable_turns 在本次离线配置切换前后逐行摘要一致，两个旧 runtime 路径未改动。未发送用户消息或模型任务。

最终证据：`migration-result.json`、`final-binding-verification.json`。此时用户可以重新打开 Crossnode 加载正式配置；本记录不声称已观察重新打开后的桌面画面。
