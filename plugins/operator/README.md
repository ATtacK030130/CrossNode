# Crossnode 外部接管插件（`plugins/operator`）

`operator` 是 Crossnode 官方本机外部接管插件（Operator Bridge），以完全非侵入的插件形态向 `127.0.0.1` 暴露受 Bearer 令牌保护的控制面，供本机 Grok Bot（连微信 / Telegram / 飞书等手机消息网关）或其他外部自动化智能体全权驾驶 Crossnode。

面向终端用户的图文功能介绍请查阅 [`PREVIEW.md`](./PREVIEW.md)。

---

## 1. 目录结构

```text
plugins/operator/
  plugin.json       插件清单与市场元数据
  PREVIEW.md        插件市场用户详情页介绍
  README.md         架构与接口契约说明（本文件）
  client.js         顶栏浮层（开关、复制配置、最近操作）+ 侧栏页面（接入、Webhook、令牌、记录）
  client.css        界面样式，颜色全部取自宿主主题变量
  host.mjs          Node 24 后台服务（127.0.0.1 HTTP 网关、令牌哈希库、自动发现与 Webhook）
  mcp-stdio.mjs     预打包单文件 stdio MCP Server（零 npm install，含自愈重连客户端）
  cn.mjs            零第三方依赖命令行控制入口
  SKILL.md          供外部智能体直接阅读的驾驶与编排手册
  lib/              插件后端子模块与离线压缩 Schema（rpc-schema.json.gz）
```

---

## 2. 本机 `127.0.0.1` HTTP 桥接端点

插件启用且开关打开（`enabled: true`）时，仅在 `127.0.0.1` 上监听首选端口，所有接口均要求 `Authorization: Bearer <token>`（`timingSafeEqual` 校验 SHA-256 令牌摘要）；开关关闭（`enabled: false`）时统一返回 `403 OPERATOR_PAUSED`：

| 端点 | 说明 |
| --- | --- |
| `POST /api/v1/operator/mcp`（及 `/mcp`） | Streamable HTTP MCP 入口，暴露 11 个 `cn_*` 高层驾驶工具与宿主事件流等待 |
| `POST /api/v1/rpc`（及 `/rpc`） | 标准 Owner RPC 网关（`{ api_version: "1", request_id, method, params }`），保留外部 `request_id` 幂等去重并直通 Crossnode 全部管理接口，对变更类调用记录写流水账本 |
| `GET /api/v1/schema`（及 `/schema`） | 返回实时（及离线压缩回退）Owner RPC JSON Schema 目录，供 `cn_rpc_schema` 检索 |
| `GET /api/v1/events`（及 `/events`） | 项目级 Bearer SSE 实时事件流（支持 `?project_id=...&after=...` 断点追赶与 `reset` 帧） |
| `GET /api/v1/system-events`（及 `/system-events`） | 系统级 Bearer SSE 实时事件流 |
| `GET /api/v1/session-events`（及 `/session-events`） | 会话级 Bearer SSE 完整事件流（支持 `?session_id=...&after=...`） |

---

## 3. 零配置自动发现与凭据隔离

- **端点发现文件（`operator-endpoint.json`）**：监听成功后写入插件数据目录 `<dataDir>/operator-endpoint.json` 与工作台状态目录 `<stateDir>/operator-endpoint.json`（当运行在宿主真实 `CrossnodeWorkstation` 目录内时同步写入根发现文件，内含 `node_command` 供无全局 Node 环境直接调用），停用或退出时自动清理。
- **默认本机凭据（`credentials.operator.json`）**：以 `0600` 权限保存在 `<dataDir>/credentials.operator.json`。因命中 `credentials.*` 命名规则，Crossnode `p0-host` 文件工具天然拦截工作区内编码 Agent 读取该文件，防止受控子 Agent 越权提取外部控制面令牌。
- **`mcp-stdio.mjs` 与 `cn.mjs` 惰性自愈寻址**：基于惰性缓存按显式参数/`--endpoint-file` → `CROSSNODE_OPERATOR_*` 环境变量 → `operator-endpoint.json` → 同源 `credentials.operator.json` 解析，遇到端口变更或 `401` 令牌轮换时自动重发现并重试。

---

## 4. 前后端通信契约（`cn.host` / `cn.onHost`）

`client.js` 通过 `cn.host(method, params)` 与 `host.mjs` 交互，并订阅 `cn.onHost('updated', ...)` 实时同步状态。浮层和页面共用一份状态，打开时读取一次，之后每 30 秒刷新，所以界面上没有手动刷新按钮：

- `status`: `{} -> OperatorPluginStatus`
- `set_enabled`: `{ enabled: boolean } -> OperatorPluginStatus`
- `rotate_local_token`: `{} -> { token: string, status: OperatorPluginStatus }`
- `create_token`: `{ name: string } -> { id, name, prefix, token, status: OperatorPluginStatus }`
- `revoke_token`: `{ id: string } -> OperatorPluginStatus`
- `configure_webhook`: `{ enabled?, url?, secret?, clear_secret?, auth_header_name?, auth_header_value?, clear_auth_header_value?, events? } -> OperatorPluginStatus`
- `test_webhook`: `{} -> { ok: boolean, status_code: number | null, error: string | null, status: OperatorPluginStatus }`
- `clear_activity`: `{} -> OperatorPluginStatus`
- `reveal_local_token`: `{} -> { token: string | null }`

### Automation Webhook 6 类反向唤醒事件

`turn_finished`、`question_asked`、`approval_requested`、`swarm_attention`、`swarm_settled`、`usage_limit`。配置 HMAC 签名密钥后，每次 POST 请求自动携带 `X-Crossnode-Signature: sha256=<hmac_hex>` 请求头，并在 5 秒窗口内跨事件流自动去重。

---

## 5. 本地调试与校验

1. 在 Crossnode「设置 → 插件 → 已安装」填入本机 `plugins/operator` 目录路径即可原地加载；修改 `client.js`、`client.css` 或 `host.mjs` 后点击「重新加载」立即生效。
2. 语法自检：

```bash
node --check plugins/operator/client.js
```
