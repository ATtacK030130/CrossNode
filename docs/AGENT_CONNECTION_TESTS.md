# 未保存 Agent 配置的连接与模型测试

2026-10-25。后端新增 Owner 接口，前端由 Claude 接入。目标是让登记/编辑表单使用当前草稿测试，不必先保存档案，也不把 SSH 已连接或 CLI 版本可读当成模型调用成功。

## 使用流程

可执行文件留空时，远端沿用节点登记的 `remote_claude/remote_codex/remote_dsh`。结果明确返回 `resolved_executable`、`executable_source:'node'|'profile'` 和 `execution_user`；SSH 登录用户可能是 root，但实际 Agent 按节点配置在 dev 用户下执行。若节点也没有对应路径，返回配置错误，不能显示可用。本机未指定路径时先用自动发现或让用户手填。

支持两个层次：

| 模式 | 执行 | 可作出的结论 |
| --- | --- | --- |
| configuration | 草稿校验、解析实际路径、受控 `--version` 检查 | 只能说明 CLI 检查通过；`model_response_verified:false` |
| inference | 上述检查后使用当前产品、模型、推理强度、环境变量引用和原生配置发起固定最小响应测试 | 仅正常完成且随机响应校验通过时，证明此时这个配置能获得模型响应 |

真实调用需界面明确提示会使用目标 Agent 的账号/API，可能消耗额度，并显式提交 `confirm_model_call:true`。这属于用户点击测试的确认语义，保存档案和普通配置检查仍不调用模型。CLI 自身可能写正常运行所需的会话/日志或刷新登录；工作台不替用户登录、不复制密钥、不把用户项目挂给测试进程。

## API

```ts
const testId = crypto.randomUUID();
const test = await client.call('agent_profiles.test.start', {
  id: testId,
  profile: {
    node_id: selectedNodeId,
    provider: 'claude',
    // 可省略 executable，使用节点上的 Claude 路径。
    // 传当前表单的 model/reasoning_effort/environment_keys/native_config 等。
  },
  mode: 'inference',
  confirm_model_call: true,
  timeout_ms: 300000 // null 表示不限推理等待时间,
});
const state = await client.call('agent_profiles.test.get', {id: testId});
await client.call('agent_profiles.test.cancel', {id: testId});
```

默认模式为 configuration。草稿 id/name 可不填；表单为空时省略这两个字段，不传空字符串。实际登记仍遵守原档案必填规则。严格保留产品、环境变量黑名单、DSH 和原生配置交叉校验，不接受任意 Shell 命令、自由测试提示或新权限。

start 很快返回 accepted/checking 记录，随后 get 查询最终状态；无需为测试创建 Agent 档案、生产任务、会话、项目权限或 SSH 新连接。远端须已通过节点页面连接，断开时明确返回 DISCONNECTED/NODE_DISCONNECTED，不静默尝试其他账号或节点。

等待默认 5 分钟，显式毫秒值为 1 秒至 30 分钟，或传 `null` 取消总等待上限。CLI 预检、SSH/SFTP 建连/上传和协议握手仍分别有 60 秒的阶段保护；收到请求回执后的推理等待受总时限控制。桌面端提供 2、5、10、30 分钟及不限时，取消始终可用，记录中的 `timeout_ms` 保留本次选择，修改下次等待时间不改变已有测试结果。已提交后超时/断线/取消但未确认最终结果，保留 unknown，不能称模型不可用，也不自动重放。

### 结果字段

- `state`：accepted/checking/running/cancelling/succeeded/failed/unknown/cancelled。
- `mode`、`cli_check.available/version/reason`：预检结果。
- `model_call_attempted`：已观察到调用尝试为 true，尚未发起为 false，断线/重启无法确定时可为 null；不是供应商已计费的证明。
- `model_response_verified`：通过本次随机响应校验，且进程/协议正常结束、无工具调用。
- `response_diagnostics`（可选）：响应来源 `result/assistant/none`、字符数、是否为空、是否包含校验串、是否完全相等、正常结束标记，以及原文 SHA-256；不返回正文或校验串。`match_format` 为 `exact/labeled/quoted/code_fence/unmatched/empty`。旧记录不回填这些字段。
- `resolved_executable/executable_source/execution_user/model/model_source`：实际使用的路径、用户及模型选择；model 为 null 表示沿用原生默认，不能凭空填入模型名。
- `draft_hash/node_revision/stale`：结果绑定当前草稿和节点配置；节点变更会标 stale。前端编辑表单后必须使此前结果失效，并按新配置重新测试，不能沿用旧勾号。
- `reason`：固定错误码，例如 AUTHENTICATION_REQUIRED、RATE_LIMITED、MODEL_UNAVAILABLE、NETWORK_UNAVAILABLE、CLI_ARGUMENTS_UNSUPPORTED、NATIVE_CONFIG_UNPINNED 或 TEST_TIMEOUT。未能判断时保留通用失败，不猜测为账号封禁。
- `configuration_saved:false/project_access:false/tools_enabled:false`：测试不会顺带保存档案或获得生产项目工具。

只有 `mode==='inference' && state==='succeeded' && model_response_verified && !stale` 才可显示“模型调用测试通过”。configuration 的 succeeded 应显示“CLI 检查通过，模型尚未测试”。通过只是当前时点的最小调用证据，不代表额度长期有效，也不代表项目读写、MCP、截图或整个开发任务已验收。

## 隔离、成本和恢复

- 固定短提示要求返回随机 nonce，校验最终模型响应摘要。CLI 回显提示、只输出版本、退出码为0、只打开流都不能冒充成功。
- 2026-10-27 修复：Claude 测试使用专用提示；空/空白的最终 `result` 回退到已收到的 assistant 文本，非空最终结果仍优先。校验允许完整的固定标签 `CROSSNODE_CONNECTION_TEST_NONCE=`、成对引号和完整代码块包装，最多三层；解包后必须只剩本次 nonce，额外说明、重复值和错误值均失败。空回复返回 `RESPONSE_EMPTY`，不匹配返回 `RESPONSE_MISMATCH`。Controller 仍验证解包后的 nonce 摘要、正常退出和零工具调用。
- 禁止本次项目工具和联网搜索；不连接生产 MCP Host，不分发项目 capability，不读取用户项目。Codex/DSH 复用现有受控适配器，任何项目工具请求统一拒绝。
- `test_overrides` 说明测试禁用搜索并请求最小回合。Claude 强制最多1轮；Codex 只发一个 turn，DSH 只发一个 prompt，后两者不宣称内部单轮预算已由适配器强制，也不承诺一次 prompt 等于一笔计费请求。
- 在真实 Agent 运行用户下解析原生登录和环境变量引用。原生配置版本固定仍生效，缺失或未固定时给出原因，不悄悄换账号、模型或空配置后声称原配置可用。DSH 仍遵守原专用 home/profile 和租约约束。
- 测试文件在 Owner 私有临时目录，远端仅上传固定 runner 和不含密钥值的输入；不返回原始 CLI 输出、stderr、模型原文或认证信息。清理仅针对本次已知文件，失败时明确 `cleanup_complete:false`，不删除用户目录。
- 最多2个测试并行；同产品/节点已有生产会话时拒绝，测试期间也阻止该运行环境启动生产会话或编辑节点身份。
- 同一个测试 id、相同草稿重复提交返回原记录，不重复调用模型；不同草稿使用同 id 返回 IDEMPOTENCY_CONFLICT。超时、断线或重启后结果不确定则 unknown，不自动重放；先按原 id 查结果，用户明确重新测试才生成新 id。
- 取消会先请求本次进程退出，再按有界宽限关闭本次 channel/Job Object，不关闭共享 SSH 连接。无法确认已经提交的模型调用取消结果时保持 unknown。

## 前端接入与验证

`system.capabilities.features.agent_draft_connection_tests` 表示新后端支持。新增按钮和结果展示由 Claude 实现，旧 probe/diagnose 保持非推理语义。本次不会自动重启已有桌面端、连接服务或远端 Claude；源码同步后需载入新后端和测试 runner bundle。

自动化使用本机合成 Claude/Codex/DSH CLI、真实 Windows 执行器、Owner HTTP 与专用 SSH/SFTP fixture，不调用用户真实模型或美国服务器。真实账号/API 是否可用，须用户在接好按钮后对当前配置发起 inference 测试，不能把合成测试通过写成已验证用户账号。

### 本轮验证记录

- 全量 `npm run verify`：333/333通过，0失败、0跳过；原生/工作台/远端构建、契约导出、类型检查及本地MCP demo均通过。报告：`.crossnode/verification-1792910666202/report.json`。
- 本功能新增22项，覆盖草稿交叉校验、三类合成CLI、真实Windows执行器、Owner HTTP及本地SSH/SFTP；取消、幂等、重启unknown和响应校验均有自动化证据。最终占用统计/备份保护修改后，类型检查及HTTP/远端用例另行3/3通过；格式检查通过。
- 管理方法154个，Agent工具35个。后端、SDK、契约、runner bundle及本说明同步至Claude独立工作区；38个前端文件哈希保持不变，独立工作区类型检查通过。同步清单：`.crossnode/agent-test-contract-sync-1792910740312/`。
- 本轮未新增前端按钮、未整合前端、未重启活动服务，未使用用户真实模型账号或连接用户美国服务器。
