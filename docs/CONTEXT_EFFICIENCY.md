# Crossnode Agent 上下文与传输优化

2026-10-25。工具数保持 35，Owner 管理方法保持 146；不改前端。完整文件差异、命令日志和操作状态保留本地，默认只减少模型收到的重复正文。

## 默认行为与兼容

Claude/DSH MCP 和 Codex dynamic tools 共用 `BridgeClient`。写入、恢复、命令启动/取消/状态、操作状态/按键查询默认请求 `response_detail:'compact'`。文件写入回执保留操作编号、状态、文件名、前后 hash、diff 字符数；命令状态保留退出码（未确认时 null）、错误、超时/取消、输出截断及可读末尾偏移，不带 stdout/stderr 正文。浏览器动作返回操作后的精简页面；单纯查询操作状态不重复携带页面正文。

```text
changes_get {operation_id}                   # 明确索取文件 diff，默认完整
operations_get {operation_id,response_detail:'full'}
commands_status {operation_id}               # 精简状态
commands_output {operation_id,stdout_offset,stderr_offset,limit:4096}
```

`commands_status.result.output.stdout_end_offset/stderr_end_offset` 表示目前可读到哪里，不表示调用方已读过。只有 `commands_output.next_stdout_offset/next_stderr_offset` 才应推进自己的消费游标，偏移单位仍为 UTF-16 code units。不要从状态的末尾偏移开始首次读取，从而漏掉输出。

直接 Host 和 Owner API 的旧调用未指定 response_detail 时保持完整返回，审批界面和独立核验继续使用本地完整记录。工具请求传 `response_detail:'full'` 可显式获取原结果。展示字段不参与持久操作身份：同一 key 切换 full/compact 不会重新写文件或点击。重放原请求仍须保留实际动作、内容、版本和 key，不得借展示切换改变真实意图。

`unknown/partial/failed/denied` 不会因精简变成成功；错误、逐文件 partial 状态、操作 hash 和执行节点保留。第三方 `mcp_call` 结果及真正 PNG 图片块不做通用裁剪。兼容的 `content` 文本与 `structuredContent` 暂保留，未假设 Claude 会把两者都作为模型输入。

## 范围读取

不传 range 的旧 files_read 保持完整文件读取。需要局部内容时：

```json
{"paths":["packages/workbench/src/app.tsx"],"range":{"start_line":20,"end_line":80,"max_chars":8000}}
```

range 只支持一个 path。行号从 1 开始，包含两端；保留 BOM、CRLF 和 LF，不标准化内容。返回 hash 是整个文件的字节 hash，另有 total_lines/total_chars、range 起止位置、truncated、next_offset。

读取被截断时，以同一行范围、`range.start_offset=next_offset`、`range.expected_hash=hash` 续页。start_offset 是全文件 UTF-16 绝对偏移，续读必须带 hash；文件变动返回 VERSION_CONFLICT。长行也会推进偏移，避免反复读取同一行。max_chars 默认 16384、上限 65536。范围已经完整返回时，truncated=false 不表示读取了整个文件；须结合返回的范围和总行数理解。

## 条件局部替换

changes_preview 与 changes_apply 共用两种文件条目，允许一个批次混合：

```json
{
  "files":[{
    "path":"packages/workbench/src/app.tsx",
    "expected_hash":"sha256:<完整文件hash>",
    "replacements":[{"old_text":"原有的唯一片段","new_text":"新的片段"}]
  }],
  "idempotency_key":"本次意图的编号"
}
```

先 changes_preview（去掉 idempotency_key），审阅后用原 hash 与相同 replacements 调 changes_apply。每步 old_text 必须非空并在该步恰好匹配一次，包括重叠匹配检查；依次替换，不模糊匹配，不自动扩大范围，不凭行号盲写。原文件 hash 必须匹配；局部替换不创建不存在文件。创建仍使用 `content` 和 `expected_hash:null`。单个条目不能同时含 content/replacements。

范围读取和局部替换沿用现有路径、敏感文件、权限、大小限制、审批、写入围栏和恢复流程。默认审批摘要只提供替换条数、长度/hash，不暴露 old_text/new_text；显式展开后才读取原文。

## 浏览器精简和事件增量

```json
{"browser_id":"运行时返回的ID","detail":"compact","selector":"main","max_text_chars":4000,"max_elements":20}
```

Agent 默认 compact，正文上限 6000、控件 30；full 默认正文上限 60000、控件 100。Owner 未指定选项时仍为 full。返回 text_truncated/elements_truncated 明确提示截断，选择器必须匹配一个区域。必要时扩大范围或请求 full，不能把局部快照当完整页面证据。

默认不附带最近 50 条重复浏览器事件。需要诊断时传 `events_after` 与 `event_limit`（默认20，上限50），按返回 `next_event_sequence` 续读；同时返回历史截断和是否还有更多。不要用 last_event_sequence 跳过尚未消费的事件。浏览器修复后游标超前明确报 INVALID_REQUEST，重新从零读取。

browser_action/browser_navigate 的可选 `snapshot:{...上述选项}` 控制操作后快照，审批恢复也保留原选项。它们只改变读取范围，不改变动作 selector/url。默认 compact 操作保留的是该次有界快照，事后不能用 full 还原当时未捕获的页面正文；可重新读取当前页面。截图仍为真实 PNG，不缓存旧图冒充新截图。

## 升级与验证

新版 Host 的 workspace_info 包含 `data.agent_context_protocol:1`。已运行的 Host/MCP 进程不会热加载；需要在当前 Agent 工作完成后重新建立使用新构建的连接，同时更新两端。旧上下文中的大段正文不会因后端升级消失；本次不自动 compact、清空或替换用户的 Claude 对话。

历史本地只读测算记录为 `projection-report.json`；历史本地证据未随源码分发，不代表当前版本验证结果。旧连接26次写入的完整回包投影为新格式，UTF-8 JSON 字节数 307864 → 19546（减少93.65%）；8条命令结果 9838 → 7229。历史结果未修改。真实 Edge 合成页面 full/compact 样例 68141 → 8614 字节（减少87.36%）。这些不是 token 计数，不代表整个任务上下文或费用同比减少。

针对性测试覆盖完整证据保留、旧 Owner 兼容、幂等/审批重放、局部读写/漂移/遮罩、命令输出游标、真实浏览器和图片链路。全量测试295/295通过，构建/类型/格式检查通过。首次verify的最后MCP demo仍从摘要读取stdout而失败，更新为commands_output后真实MCP演示复测通过；原报告保留。最终证据见 `.crossnode/context-optimization-1792906794943/validation-final.json`。

SDK、纯后端/生成契约和本文已同步至Claude独立工作区，38个前端文件哈希不变，独立类型检查通过，备份见 `.crossnode/context-backend-sync-1792906877211/`。本轮未调用真实模型或用户远端，未重启当前连接；新会话或重建连接才会使用新版运行时。
