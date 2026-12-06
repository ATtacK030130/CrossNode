# 原生 Agent 配置引用与非推理诊断

2026-10-26 增量：新增 [DSH 原生 home/profile 自动加载](AGENT_PATH_LOADING.md)，与下文手工 provider JSON 二选一。加载只读取非秘密配置；执行时支持在明确引用的原生 home 中解析一个选定的版本 1 凭据引用，不导入整个凭据库。下文关于禁止直接导入 settings/credentials 的说明仍适用于 JSON 文件引用和全量导入。

本工作台管理执行节点、Agent 档案、会话、权限和执行证据；登录、API 购买、provider 配置和密钥轮换仍由用户在 Agent 原生环境中完成。工作台不保存 API 密钥，不接管原生登录，也不自动刷新凭据。

## 档案引用

`native_config` 是可选字段；不提供时保留旧档案及旧 `runtime_hash` 的字段集合与行为。新字段不向历史档案自动填默认值。环境变量继续只保存 `environment_keys` 中的名称，值仅在实际运行节点的执行用户环境中解析。

### Codex

```json
{
  "provider": "codex",
  "native_config": {
    "kind": "codex",
    "home": "/home/agent/.codex",
    "profile": "work",
    "config_sha256": "sha256:<诊断返回的64位摘要>"
  }
}
```

- `home`、`profile` 至少指定一个。`home` 必须是已存在的绝对目录；工作台不创建原生目录。
- 未指定 `home` 时按执行用户环境的 HOME（Windows 为 USERPROFILE），再回退操作系统 home，解析 `.codex`。不继承随意指定的 `CODEX_HOME` 环境变量。
- `profile` 只接受名称，不接受路径、命令或额外参数，启动时编译为原生 `--profile`。
- 当前支持 Codex 0.134 及之后的独立 `<profile>.config.toml` 格式。旧版 `[profiles]` 配置不自动转换或回退；版本不支持时拒绝启动。
- `config_sha256` 是 `sha256(JSON.stringify(composite))`；`composite` 的固定键顺序是 `format, base, profile, overlay`，内容为 `{format:"codex-native-config-v1",base:<config.toml原始字节SHA256或null>,profile:<所选名称或null>,overlay:<所选profile文件原始字节SHA256或null>}`。选择了 profile 时，其配置文件必须存在。即使配置为空，也要显式固定空配置的复合摘要。
- 工作台只读取上述非凭据配置文件以计算摘要；从不读取 `auth.json`。原生 CLI 自己使用其认证设施。
- 原生目录不是导入全部权限的入口：仍禁用已实现的原生 shell、hooks、apps、多 Agent 等能力，并在建立会话前禁用已发现的原生 MCP/plugin；项目操作仍通过 Crossnode 工具。这里不宣称实现了通用原生 Skills 隔离或操作系统沙箱。

### Claude Code

```json
{ "provider": "claude", "native_config": { "kind": "claude", "config_dir": "/home/agent/.claude" } }
```

该引用只设置明确的 `CLAUDE_CONFIG_DIR`，用于定位原生认证目录。仍保留 `--setting-sources ''`、`--strict-mcp-config` 和受控工具清单。因此不会继承 `settings.json` 中的 provider 参数、hooks、工具权限或任意 MCP。需要的 provider/API 环境变量由用户配置，再通过 `environment_keys` 显式引用。不能把这一能力描述为“任意 Claude 配置自动完整复用”。

### DeepseekHarness

DSH 的执行 guard 与 provider 配置分开。模型目录按原生 profile 的根配置、声明的 bundle、profile 与 home 补丁读取有效数据；支持按 id 覆盖和禁用，历史备份不参与读取。官方 API 插件可以由 bundle 提供，不要求重复写入用户补丁。

`deepseek-official` 使用已安装 DSH 的官方 API 插件模型元数据，运行时保留 `@deepseek-ai/dsh-llm-deepseek-api-key` 及其原生 Messages 配置；其他路由继续使用 `@deepseek-ai/dsh-llm-pi-ai`。目录读取只解析数据和静态常量，不执行用户插件、不读取密钥。选择官方 API 后按其凭据引用读取官方余额，DeepSeek 账号登录不能被当作 API Key 路由。已有档案重新加载并保存后，新的目录摘要和凭据引用才能用于跨路由选择。

```json
{
  "provider": "dsh",
  "model": "configured-model",
  "environment_keys": ["MY_PROVIDER_API_KEY"],
  "dsh": {
    "home": "/home/agent/crossnode-dsh",
    "profile": "crossnode",
    "provider": "my-route",
    "patches": []
  },
  "native_config": {
    "kind": "dsh",
    "provider_file": "/home/agent/provider-reference.json",
    "provider": "my-route",
    "provider_sha256": "sha256:<摘要>"
  }
}
```

用户在节点上准备的 `provider-reference.json` 是既有 provider 设置的**无秘密数据导出**，不是 DSH 原生 settings/credentials 数据库的直接引用：

```json
{
  "providers": {
    "my-route": {
      "apiKeyEnv": "MY_PROVIDER_API_KEY",
      "api": "openai-responses",
      "baseURL": "https://gateway.example/v1",
      "models": [{ "id": "configured-model", "input": ["text", "image"] }]
    }
  }
}
```

支持 `openai-completions`、`openai-responses`、`anthropic-messages`；可选显示名称及模型上下文/输出容量。HTTPS 端点不得含 userinfo、query 或 fragment；HTTP 仅允许 loopback。`apiKeyEnv` 必须显式列入档案环境引用且在节点上存在。provider 文件必须是受限 JSON，最多 1 MiB，摘要覆盖原始文件字节。

内联 API key、headers、可执行配置、额外插件、任意 patches、原生 OAuth/凭据库都明确拒绝，不做看似成功的降级。执行 profile 仍在工作台拥有的专用目录中生成；不导入 shell/文件工具，SDK 启动依赖 executor guard，guard 在每次执行中只允许 `mcp__crossnode__` 工具。生成的 profile 只含 provider 的非秘密配置和环境变量名称，不复制密钥值。

## 固定配置与启动流程

1. 用户先在实际执行节点/执行用户下完成原生 Agent 配置。
2. 创建引用档案，不填摘要也可保存，但 Codex/DSH 显式引用不能立即启动。
3. 调用非推理诊断，检查执行用户、HOME 来源、环境变量存在性和 `native_configuration.content_hash`。
4. 用户确认后，使用档案修订号更新 `config_sha256` 或 `provider_sha256`。诊断不会自动修改或批准档案。
5. 启动前重新读取并匹配摘要；不匹配返回 `NATIVE_CONFIG_CHANGED`，未固定返回 `NATIVE_CONFIG_UNPINNED`。再次诊断会返回 `binding_status:changed` 和当前摘要，供重新确认。

摘要属于 runtime，影响续作的 `runtime_hash`。原生配置路径还应通过 Owner API 的项目目录重叠保护，避免项目写权限能修改认证路由配置。DSH 使用读取并校验后的数据快照构建执行 profile；Codex 仍由其 CLI 读取原生配置，启动前摘要核查不是对另一并发管理员修改配置的文件系统锁。系统级托管配置和 Agent 外部安装内容也不因此变成冻结快照。

## 非推理诊断接口

协调器导出 `diagnoseAgentProfile(profile, nodes): Promise<AgentDiagnosticReport>`。原 `probeAgentProfile` 仍是版本探测，保持旧语义。

新诊断分开报告：

- `executable`：`--version` 是否成功及版本；不是认证结果。
- `execution`：实际操作系统用户/UID、HOME 来源、HOME 是否与 OS 用户 home 匹配；不输出 HOME 值或环境变量值。
- `requested_execution_user`、`execution_user_matches_request`：节点选定用户与实际用户是否一致。
- `environment`：被引用的变量名、是否有非空值、是否显式选中；缺少变量或遗漏选中不推断认证成功。
- `native_configuration`：引用路径、内容摘要、`pinned/unpinned/changed` 和支持范围；路径存在不等于配置已验证、配置通过不等于 provider 可用。
- `authentication`：Codex 使用 `initialize` + `account/read({refreshToken:false})`，不创建 thread/turn、不调用 login、不刷新令牌；仅保留认证类别，不返回邮箱、套餐、令牌、原始协议帧或 stderr。

Codex 的 `native_account_present` 只证明 CLI 报告了本地认证记录，不证明记录有效。`requiresOpenaiAuth:false` 报告为 `external_provider`，明确仍未验证自定义 provider 的 API 配置。Claude/DSH 暂无接入的无副作用认证状态接口，返回 `unknown / AUTH_STATUS_UNSUPPORTED`。所有报告固定 `model_called:false`、`model_verified:false`、`tool_roundtrip_verified:false`。

远端诊断通过已认证节点连接及与会话相同的 `remoteCommand/runuser` 用户选择执行：把已构建的诊断 bundle 经 stdin 交给 Node，参数只含无秘密档案引用；不在远端落配置/凭据文件，不触发项目工具。节点未连接、执行失败或 bundle 缺失均返回“未验证”，不使用本机环境冒充远端状态。

## 验证边界

`tests/native-agent-config.test.ts` 使用临时目录、合成 CLI/SDK 和 SSH 流 fixture 覆盖配置摘要、环境隔离、认证脱敏、错误/输出预算、DSH 路由与 guard、远端命令封装及 stdin bundle 执行。fixture 通过不等于真实 Agent、真实账号、真实远端或模型调用验收；本次开发没有调用真实模型，没有连接远端，也没有改动用户原生配置或凭据。
