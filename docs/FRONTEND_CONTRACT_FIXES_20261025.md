# 新版前端四项后端契约修复

2026-10-25。仅修改后端、SDK、契约及测试，不修改前端源码或设计。

> 本文为 2026-10-25 的历史实现与验证记录，文中的“本次”“当前”“最终”均指当日状态。历史本地证据未随源码分发，不代表当前版本验证结果。

## 1. 错误结果：采用执行证据

匹配原请求的 RPC 错误 envelope 新增 `error.outcome:'rejected'|'unknown'`，Schema/OpenAPI 同步声明。SDK 只有在 `api_version:'1'`、`request_id`、`ok:false` 和错误码合法时才信任该字段。

- `rejected`：请求在进入业务执行前被 Schema/验收权限拒绝，或执行层明确证明未产生效果。例如成员档案的只读预检、纯数据库事务回滚；新版持久拒绝记录保留这个证据。
- `unknown`：请求已进入业务执行但缺乏无效果证据、原请求未写入最终结果、网络/响应损坏，或读取旧版仅凭错误码记录的拒绝。相同错误码也可能出现在副作用之后，不能用错误码白名单覆盖此分类。
- 旧服务未返回显式 outcome 时继续保守处理；401/403 保留鉴权拒绝语义。
- `unknown` 不会触发 SDK 自动重试。保留原 requestId，先核对；持久管理请求的同编号重试不会重新执行未确认的动作。

前端可直接使用 `CrossnodeApiError.outcome`，无需维护“拒绝错误码”白名单。`rejected` 也不表示先前其他请求没有产生效果。

## 2. 连接事件流纪元与重置

旧四位置参数兼容，第五参数新增 `StreamOptions`：

```ts
const stream = client.connectionEvents(after, signal, metadata => {
  // 保存 metadata.epoch；不要把 last_sequence 当作已消费的位置。
}, connectionId, {
  epoch: savedEpoch,
  onReset(reset) {
    // 保存 reset.epoch、清空旧游标/缓存、刷新快照；不重放任何写操作。
  },
});
```

连接服务的 `connections.events` 返回持久 `epoch` 和全局 `last_sequence`，筛选连接时仍使用同一个全局序号源。普通服务重启保留纪元，数据库重建产生新纪元。SSE 返回 `X-Crossnode-Event-Epoch` / `X-Crossnode-Event-Last`；纪元不同或游标超前发送 `kind:'stream.reset'` 后从新序号源读取，丢弃旧游标获得的页。

原有保留区间缺口仍作为普通 `history.truncated` 事件返回，客户端收到后应刷新快照；它与数据库纪元变化不同。未接入 onReset 的旧 SDK 调用遇到 `stream.reset` 仍抛 `EVENT_STREAM_RESET`。

旧后台服务没有纪元字段时，新 SSE 入口明确返回 `SERVICE_UPGRADE_REQUIRED`，避免假装已支持可靠续接。服务升级需要在现有 Agent 工作结束后重启加载；本次修复不自动打断活动连接。

## 3. 会话分页

```ts
const page = await client.call('sessions.list', {
  project_id, limit: 100, before: previousLastSessionId,
});
```

返回仍是数组。默认 100，范围 1–200；按 `created_at DESC,id DESC` 排序。下一页 `before` 使用上一页最后一项的 `id`，不足 limit 时结束。省略 project_id 查询全部项目。非法或不属于指定项目的游标返回 `INVALID_REQUEST`。分页不是数据库快照；期间新增的更晚记录需刷新首屏获取。

## 4. 浏览器历史

```ts
const page = await client.call('browsers.list', {
  project_id, include_closed: true, limit: 100, before: previousLastBrowserId,
});
```

默认 `include_closed:false` 仍只返回活跃浏览器，保持现有权限判断。历史按 `created_at DESC,id DESC` 分页，默认 100、上限 200，下一页传末项 id。查询严格限定项目。

新增字段：`status`、`active`、`created_at`、`updated_at`、`closed_at`、`last_url`。状态为 `creating/running/closed/closed_after_restart/closed_unexpected/failed`；重启遗留记录不能显示为运行中。旧表自动迁移，未知历史关闭时间保持 null。

历史 URL 去除查询、片段、用户信息及一次性启动码；没有旧 URL 时 `last_url:null`，兼容字段 `url` 回退 origin。关闭、异常断开和启动失败保留终态。历史可查询不代表浏览器仍可操作：snapshot/action/screenshot/events 仍要求真实活跃实例，旧 ID 不得重新创建。

## 5. 前端旧问题与验证范围

系统页把能力数据中的全部布尔值计为能力项，属于前端统计问题。能力项来自 `system.capabilities.features`；`schema` 是接口定义，`limits` 是边界与验收条件，不应把它们里面的 boolean 累加进能力总数。本次仅交接此问题，不改前端。

SDK、生成契约和纯后端依赖已同步到 Claude 当前独立工作区，备份与清单见 `.crossnode/backend-contract-sync-1792903111847/`。同步前后 38 个前端文件 SHA-256 相同，独立工作区类型检查通过。运行中的 Owner API、托管服务与验收浏览器未重启；源代码更新不会让既有进程自动载入新版接口。

当时测试使用临时 SQLite、真实 Owner HTTP/SSE 和本地 Edge；不启动真实模型，不调用用户远端服务器或修改生产数据。实际验收浏览器、生产服务及 Claude 的截图结论与自动化通过分别记录。当前源码的构建与验证步骤见 [README](../README.md#development-and-validation)，该说明不作为历史验收或当前测试通过的证明。

当日最终验证：全量 283/284，唯一失败为既有 Windows parent-death 测试启动等待超时；本轮契约测试全部通过。随后本轮针对性测试与完整 Windows 执行器测试组合复测 19/19，通过类型检查与 MCP demo，格式检查通过。当时的本地记录为 `.crossnode/backend-fixes-final-1792904779607/report.json`；保留全量原始失败报告 `.crossnode/verification-1792904259814/report.json`，不将单项复测改写为全量全绿。
