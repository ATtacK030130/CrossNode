# 本地 Agent 发现与 SSH 认证保存

2026-10-25。仅实现后端、SDK 类型和接口文档；现有前端由 Claude 接入，不改视觉方案。以下都是本机 Owner API，不增加 Agent MCP 权限。

## 1. 先发现，未发现再手动输入

登记本地 Agent 时先调用：

```ts
const result = await client.call('agent_profiles.discover', {});
// 可选：{providers:['codex'], additional_directories:['C:/Tools']}
```

只扫描 PATH 和常见安装位置，最多128个目录/候选；可额外给最多16个绝对本地目录。不会全盘扫描，不访问网络共享，不执行候选、不运行模型、不读账号、API Key、原生会话或插件配置，也不自动登记档案。

每个 provider 返回 `found/candidate_ids/manual_input_required/manual_reason/configuration_required`：

1. 有可识别候选：让用户选择，使用 `candidate.profile_draft` 填入产品、名称、本机节点、executable/executable_args；用户确认后沿用 `agent_profiles.create` 登记。
2. `manual_input_required:true`：才提示用户手填 Agent 启动地址；原因可能是扫描范围内未找到或只发现不支持的 wrapper。允许用户指定额外目录重扫。
3. 已找到但需要其他配置时，只补缺少的设置。例如 DSH 仍须隔离 home、profile、provider、model，不能把找到程序等同于可以启动任务。

Windows npm CMD/PowerShell shim 仅作为数据解析。识别已知 package 名及 bin 后使用 Node 可执行文件+固定入口，不把任意 shell 脚本拿去执行。未知 wrapper 不猜测启动参数。原生 exe 的 `confidence:'filename'` 只表明名称/格式符合，不表示账号、版本或模型已验证；选中后可走已有 probe/diagnose。

本机只读扫描结果：发现 Codex；Claude/DSH 在当前扫描范围未找到，应展示手动输入。以后安装/移动 CLI 后可重新发现。扫描不会替用户管理 Agent 的登录或 API 设置。

## 2. 节点保存认证与下次复用

```ts
await client.call('nodes.connect', {
  node_id,
  credentials: {password: userInput},
  remember_credentials: true,
});
const saved = await client.call('nodes.credentials.status', {node_id});
// 下次：凭据只由本机后端解密，不回传浏览器
await client.call('nodes.connect', {node_id});
await client.call('nodes.credentials.forget', {node_id});
```

首次新界面可以默认选择“在此电脑保存认证”；提交时必须显式传 `remember_credentials:true`。为兼容旧表单原本“仅用于本次连接”的承诺，旧调用省略此字段仍不保存。前端需同步更新截图中“凭据只用于这一次连接”的提示：选择保存时说明本机加密保存；未选择时维持瞬时认证。

显式传入的认证优先；没有显式认证时默认尝试已保存的认证。可传 `use_saved_credentials:false` 禁止本次从本地库读取。支持 SSH password 和加密私钥 passphrase；私钥仍是原文件引用，不把私钥正文复制入库。

保存仅在固定主机指纹校验且 SSH 握手成功之后进行。连接成功但保存失败，返回 `connected:true` 和 `credential_save:{saved:false,reason}`，不能当连接失败或显示已保存。已有连接上重新提交密码不能证明新密码有效，会提示 RECONNECT_REQUIRED；须用户显式断开后重新验证。

状态接口只返回 `available/saved/protection/reason/updated_at/fields`。saved 表示有匹配密文，不证明服务器密码仍有效或当前一定可解密。密码已变更时输入新密码，成功并选择保存后更新；错误密码不会覆盖旧认证。没有密码明文读取接口。

## 3. 托管连接服务

`connections.start/retry` 同样支持 `remember_credentials/use_saved_credentials`，另有：

```ts
await client.call('connections.credentials.status', {id});
await client.call('connections.credentials.forget', {id});
```

start 返回 starting 仅表示受理，尚未保存认证。等 worker 确认 ready/degraded 且 SSH 健康，再加密保存；`connections.get.credential_save.state` 为 pending/saved/failed。状态里只给固定原因码，不回传认证。

```powershell
# 交互式隐藏输入，密码不能放命令参数
npm run connection:service -- connect --id <id> --password --remember
npm run connection:service -- credential-status --id <id>
npm run connection:service -- connect --id <id>
npm run connection:service -- forget-credentials --id <id>
```

保存后可在同一用户下重启主管自动恢复；不保存则保留原 auth_required 行为。忘记认证取消待保存操作，不能被已排队的旧保存恢复。停止连接保留密文，删除节点/归档连接删除该登记项密文。忘记认证不强制断开已有 SSH 会话；停止后再次连接才会要求新认证。

## 4. 保存范围和权限

- 使用 Windows DPAPI CurrentUser，不支持的平台明确提示，绝不降级明文。保护边界是此 Windows 用户；不能防范已经以同一用户身份运行的恶意程序。
- 密码/口令只通过本机私有管道传递，在内存使用；不写 CLI 参数、环境变量、浏览器 localStorage、节点配置/修订、操作数据库或日志。JS/PowerShell 字符串无法保证彻底内存擦除，不作这种承诺。
- 密文位于各 Owner 主状态目录/服务目录的 `ssh-credentials/`，私有ACL、原子写入；Coordinator 节点和托管连接分开命名空间，不因同 ID 自动串用认证。
- 绑定 host、port、username、host key、execution_user 和私钥路径；身份/密钥引用修改后旧认证不可复用，需重新验证。改名称不丢认证。保持原主机指纹校验，不为免输入密码放宽校验。
- 状态备份不包含凭据密文，恢复至新目录不会自动恢复登录。项目注册禁止覆盖凭据库目录；Agent MCP 不能调用保存/删除接口，隔离前端验收环境也不能访问真实认证或自动发现本机 Agent。

## 5. 升级和验证边界

新 API/SDK 已提供，当前表单需要 Claude 接入；源码同步不会热加载现有 Owner API/连接服务。`system.capabilities.features.local_agent_discovery`、`saved_ssh_credentials` 和服务 `capabilities.saved_ssh_credentials` 可用于判断是否支持。服务端旧版本不识别参数时需安排重启，不能反复提交密码。

使用临时项目、真实本地 ssh2 服务和 Windows DPAPI 验证：重启免输入密码、私钥口令、忘记/身份变化/错误密码、加密失败仍保留连接、密文与备份不含明文、Owner HTTP 安全返回与验收范围拒绝。本轮不连接用户美国服务器，不调用真实模型，不自动保存历史聊天中出现过的密码。

全量311/311通过，构建/契约导出/类型检查/MCP演示通过，最终托管重启保存专项1/1复测通过，格式检查通过。报告：`.crossnode/verification-1792908507954/report.json`。SDK/纯后端依赖已同步到Claude独立工作区，38个前端文件哈希不变，独立类型检查通过；备份和清单：`.crossnode/agent-discovery-auth-sync-1792908683383/`。界面接入与运行服务重启仍需分别完成，不能把源码同步称为当前表单已具备这些入口。
